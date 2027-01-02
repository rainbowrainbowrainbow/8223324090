'use strict';

/**
 * From a chosen offer to the goods on the shelf: draft → approval → order → receipt. A purchase is a row of `procurement_lists`.
 * Whether it may go out is decided by comparing the facts a person approved with the facts of this moment, so it does not matter
 * which screen changed them. Nothing here writes to a supplier or pays: «Замовлено» is a mark of a person who has ordered.
 * Spec: docs/specs/suppliers.md, stage 4
 */
const { createLogger } = require('../../utils/logger');
const { getKyivDateStr } = require('../booking');
const approval = require('./approval');
const compare = require('./compare');
const { SupplierError, badField } = require('./errors');
const input = require('./input');
const journal = require('./journal');
const money = require('./money');
const needs = require('./needs');
const offers = require('./offers');
const { ofPark } = require('./parkWarehouse');
const { departmentOf } = require('./policy');
const { STATES, stateOf } = require('./purchaseState');
const { recalcTotals, receivedParts } = require('./purchaseTotals');

const log = createLogger('PurchaseOrders');

// ---------- The purchase with everything that decides about it ----------

const LIST = `SELECT pl.id, pl.title, pl.status, pl.planned_date, pl.contractor_id, pl.target_location_id, pl.requires_approval, pl.choice_reason, pl.approval_id,
        pl.ordered_at, pl.external_ref, pl.created_by, pl.created_at, wl.name AS place_name, COALESCE(NULLIF(u.name, ''), u.username) AS ordered_by_name
    FROM procurement_lists pl
    LEFT JOIN warehouse_locations wl ON wl.id = pl.target_location_id AND ${ofPark('wl')}
    LEFT JOIN users u ON u.id = pl.ordered_by_user_id
   WHERE pl.id = $1`;
const ITEMS = `SELECT pi.id, pi.name, pi.quantity, pi.unit, COALESCE(pi.unit_price, pi.estimated_price) AS price, pi.offer_id, pi.contractor_id, pi.is_purchased,
        COALESCE(pi.warehouse_stock_id, pi.stock_id) AS stock_item_id, COALESCE(pi.received_quantity, 0)::int AS received
    FROM procurement_items pi WHERE pi.list_id = $1 ORDER BY pi.id`;
const NEED = `SELECT n.id, n.title, n.kind, n.budget_amount, to_char(n.needed_on, 'YYYY-MM-DD') AS needed_on, n.status
    FROM procurement_needs n WHERE n.procurement_list_id = $1 ORDER BY (n.status = 'open') DESC, n.id DESC LIMIT 1`;
const SUPPLIERS = `SELECT c.id, c.name, c.is_active, COALESCE(p.verification_status, 'candidate') AS status, p.min_order_amount, c.lead_time_days
    FROM contractors c LEFT JOIN contractor_supplier_profiles p ON p.contractor_id = c.id WHERE c.id = ANY($1::int[])`;

const notFound = () => new SupplierError(404, 'purchase_not_found', 'Закупівлю не знайдено.');

/** The need first and the purchase second, everywhere: otherwise two people could wait for each other forever. */
async function lockPurchase(client, listId) {
    const id = input.id(listId) || 0;
    await client.query('SELECT id FROM procurement_needs WHERE procurement_list_id = $1 ORDER BY id FOR UPDATE', [id]);
    const { rows } = await client.query('SELECT id, title, status, requires_approval, ordered_at, contractor_id FROM procurement_lists WHERE id = $1 FOR UPDATE', [id]);
    if (!rows.length) throw notFound();
    return rows[0];
}

/** Goods, and once per purchase what its offer adds: delivery, commission, tax, other payments. Exact kopecks. */
function priceOf(items, offer) {
    const goods = items.reduce((sum, item) => sum + (item.price === null ? 0n : money.lineAmount(item.price, item.quantity)), 0n);
    const parts = {
        goods, delivery: money.kopecks(offer?.deliveryPrice ?? '0'), commission: money.percentOf(goods, offer?.commissionPercent ?? '0'),
        tax: money.percentOf(goods, offer?.taxPercent ?? '0'), extra: money.kopecks(offer?.extraAmount ?? '0')
    };
    return { ...parts, total: Object.values(parts).reduce((sum, part) => sum + part, 0n) };
}

/** The full price of each of these purchases, as in its window: Map(number → «2520.00»). */
async function totalsOf(db, listIds) {
    const { rows } = await db.query(
        `SELECT pi.list_id, pi.quantity, COALESCE(pi.unit_price, pi.estimated_price) AS price, pi.offer_id, so.delivery_price AS "deliveryPrice",
                so.commission_percent AS "commissionPercent", so.tax_percent AS "taxPercent", so.extra_amount AS "extraAmount"
           FROM procurement_items pi LEFT JOIN supplier_offers so ON so.id = pi.offer_id WHERE pi.list_id = ANY($1::int[]) ORDER BY pi.id`, [listIds]);
    const purchases = new Map();
    for (const row of rows) purchases.set(row.list_id, [...purchases.get(row.list_id) || [], row]);
    return new Map([...purchases].map(([id, items]) => [id, money.text(priceOf(items, items.find(item => item.offer_id !== null)).total)]));
}

async function loadPurchase(db, listId) {
    const id = input.id(listId) || 0;
    const { rows: [list] } = await db.query(LIST, [id]);
    if (!list) throw notFound();
    const { rows: items } = await db.query(ITEMS, [id]);
    const { rows: [need = null] } = await db.query(NEED, [id]);
    const line = items.find(item => item.offer_id !== null) || null;
    const { rows: [offerRow] } = line ? await db.query(`SELECT ${offers.SELECT} ${offers.FROM} WHERE o.id = $1`, [line.offer_id]) : { rows: [] };
    const offer = offerRow ? offers.shapeOffer(offerRow) : null;
    const { rows } = await db.query(SUPPLIERS, [[...new Set([list.contractor_id, ...items.map(item => item.contractor_id)].filter(Boolean))]]);
    const suppliers = new Map(rows.map(row => [row.id, row]));
    const price = priceOf(items, offer);
    const sums = Object.fromEntries(Object.entries(price).map(([part, value]) => [part, money.text(value)]));
    const given = value => value ?? undefined;
    const paid = part => (price[part] ? sums[part] : undefined);
    // Whatever stands here is what the person reads and approves, in the words of FACT_LABELS (services/agentWork/views.js). Another value
    // here means another approval. The numbers of records say nothing to a person, so they are folded into `version`.
    const facts = {
        supplierName: given(suppliers.get(list.contractor_id)?.name),
        items: items.map(item => ({
            name: item.name, quantity: item.quantity, unit: item.unit, unitPrice: item.price, amount: item.price === null ? null : money.text(money.lineAmount(item.price, item.quantity)),
            supplierName: item.contractor_id && item.contractor_id !== list.contractor_id ? given(suppliers.get(item.contractor_id)?.name) : undefined
        })),
        deliveryPrice: offer ? sums.delivery : undefined, commission: paid('commission'), tax: paid('tax'), otherPayments: paid('extra'), totalPrice: sums.total, currency: 'UAH',
        budget: given(need?.budget_amount), neededBy: given(need?.needed_on), expectedOn: given(list.planned_date), place: given(list.place_name), reason: given(list.choice_reason),
        version: approval.hashOf([list.id, list.contractor_id, list.target_location_id, offer?.id ?? null, items.map(item => [item.id, item.stock_item_id, item.contractor_id])]).slice(0, 8)
    };
    return { list, items, need, offer, line, suppliers, price, sums, facts, hash: approval.hashOf(facts) };
}

// ---------- What stands in the way ----------

/** Other purchases that already carry the same goods: the second order of one shortage. */
async function otherPurchases(db, purchase) {
    const stock = purchase.items.map(item => item.stock_item_id).filter(Boolean);
    if (!stock.length) return [];
    const { rows } = await db.query(
        `SELECT pl.id, pl.title FROM procurement_items pi JOIN procurement_lists pl ON pl.id = pi.list_id
          WHERE COALESCE(pi.warehouse_stock_id, pi.stock_id) = ANY($1::int[]) AND pl.id <> $2 AND pl.status IN ('draft', 'approved', 'in_progress', 'purchased')
            AND COALESCE(pi.received_quantity, 0) < pi.quantity
          GROUP BY pl.id ORDER BY pl.id DESC LIMIT 3`, [stock, purchase.list.id]);
    return rows;
}

/** The price of the purchase with its latest check: the same terms confirmed on a later day, for example by an invoice, are not another price. */
const priceNow = async (db, { offer }) => (offer && await offers.confirmedBy(db, offer)) || offer;

/** `hard`: not until it is fixed. The others a person may accept, with a written reason. */
async function problemsOf(db, purchase, today = getKyivDateStr()) {
    const { list, items, need, line, suppliers, price } = purchase;
    const offer = await priceNow(db, purchase);
    const found = new Map();
    const add = (code, hard, text) => { if (!found.has(code)) found.set(code, { code, hard, text }); };
    if (!items.length) add('empty', true, 'Додайте, що саме купуємо');
    const priceless = items.filter(item => !(Number(item.price) > 0)).map(item => item.name);
    if (priceless.length) add('no_price', true, 'Вкажіть очікувану ціну: ' + priceless.join(', '));
    const supplier = suppliers.get(list.contractor_id);
    if (offer?.closedAt) add('offer_closed', true, 'Постачальник уже має іншу ціну. Оберіть пропозицію ще раз');
    if (offer && supplier) {
        const leadDays = offer.leadTimeDays ?? supplier.lead_time_days ?? null;
        const about = { ...offer, supplier: { isActive: supplier.is_active !== false, status: supplier.status, minOrderAmount: supplier.min_order_amount } };
        for (const reason of compare.reasonsOf(about, { unit: line.unit, neededOn: need?.needed_on || null, budgetAmount: need?.budget_amount || null },
            { today, quantity: line.quantity, price, arrivesOn: leadDays === null ? null : compare.addDays(today, leadDays) })) add(reason.code, reason.hard, reason.text);
    } else {
        if (need?.budget_amount && price.total > money.kopecks(need.budget_amount)) add('over_budget', false, compare.REASONS.over_budget.text);
        if (need?.needed_on && list.planned_date && list.planned_date > need.needed_on) add('late', false, compare.REASONS.late.text);
    }
    for (const one of suppliers.values()) {
        const code = one.is_active === false ? 'archived' : one.status === 'suspended' ? 'suspended' : one.status === 'candidate' ? 'not_verified' : null;
        if (code) add(code, true, `${compare.REASONS[code].text}: ${one.name}`);
    }
    const others = await otherPurchases(db, purchase);
    if (others.length) add('second_order', false, 'Цей товар уже є в інших закупівлях: ' + others.map(item => `№${item.id} «${item.title}»`).join(', '));
    return [...found.values()];
}

const words = problems => problems.map(problem => problem.text).join('. ');

function assertReady(problems) {
    const hard = problems.filter(problem => problem.hard);
    if (hard.length) throw new SupplierError(409, 'purchase_not_ready', words(hard) + '.', { problems: hard });
}

function assertSeen(purchase, factsHash) {
    if (factsHash !== purchase.hash) throw new SupplierError(409, 'purchase_changed', 'Закупівлю вже змінили в іншій вкладці чи інша людина. Перегляньте її ще раз.');
}

function assertBeforeOrder(list) {
    if (list.status === 'cancelled') throw new SupplierError(409, 'purchase_cancelled', 'Цю закупівлю скасовано.');
    if (!list.requires_approval || list.status === 'delivered') throw new SupplierError(409, 'approval_not_needed', 'Цю закупівлю створено за старими правилами, погодження їй не потрібне.');
    if (list.ordered_at) throw new SupplierError(409, 'purchase_ordered', 'Це вже замовлено.');
}

// ---------- Draft ----------

const CREATED_BY = 'SELECT username FROM users WHERE id = $1';

/**
 * «Підготувати замовлення»: the chosen offer becomes a draft of the need. One need has one live purchase: a repeated press returns the
 * same draft, another offer replaces the terms inside it after a question.
 * → { listId, result: 'created' | 'same' | 'updated', approvalVoided? }
 */
async function prepareDraft(client, { needId, body = {}, actor }) {
    const row = await needs.loadNeed(client, needId, { lock: true });
    needs.assertOpen(row);
    const need = needs.shapeNeed(row);
    const today = getKyivDateStr();
    const offer = (await needs.offersFor(client, need)).find(item => String(item.id) === String(body.offerId));
    if (!offer) throw new SupplierError(409, 'offer_changed', 'Цю ціну вже змінили або вона не для цієї потреби. Оновіть порівняння.');
    const chosen = compare.evaluate(offer, need, today);
    const reason = input.text(body.reason, 'reason', 500, { label: 'Чому саме ця пропозиція' }) || null;

    const known = row.procurement_list_id ? await lockPurchase(client, row.procurement_list_id) : null;
    const draft = known && known.status !== 'cancelled' ? await loadPurchase(client, known.id) : null;
    if (draft && (draft.list.ordered_at || !draft.list.requires_approval || draft.list.status === 'delivered')) {
        throw new SupplierError(409, 'need_ordered', `За цією потребою вже є закупівля №${draft.list.id}.`, { purchaseId: draft.list.id });
    }
    const main = draft?.line;
    // A repeated press, also one whose first answer was lost on the way: the draft is already there.
    if (main && Number(main.offer_id) === offer.id && main.quantity === chosen.quantity && (draft.list.choice_reason || null) === reason) return { listId: draft.list.id, result: 'same' };
    needs.assertVersion(row, body.expectedVersion);
    assertReady(chosen.reasons);
    if (chosen.reasons.length && !reason) throw badField('reason', `Напишіть, чому обираєте саме цю пропозицію. ${words(chosen.reasons)}.`);

    const line = {
        name: need.title, quantity: chosen.quantity, unit: need.unit, unit_price: offer.unitPrice, estimated_price: String((money.lineAmount(offer.unitPrice, 1) + 50n) / 100n),
        offer_id: offer.id, contractor_id: offer.supplier.id, stock_id: need.stockItemId, warehouse_stock_id: need.stockItemId,
        // The old «завершити» marks a manual line as done instead of making a stock row out of a service.
        trigger_source: need.kind === 'service' ? 'manual' : 'need'
    };
    const listed = { contractor_id: offer.supplier.id, choice_reason: reason, planned_date: chosen.arrivesOn || need.neededOn, target_location_id: need.locationId };
    const price = Object.fromEntries(Object.entries(chosen.price).map(([part, value]) => [part, money.text(value)]));
    const story = { supplier: offer.supplier.name, title: need.title, quantity: chosen.quantity, unit: need.unit, price, reason };

    if (draft) {
        // A newer price of the same supplier is not a question: the earlier one is closed anyway.
        if (main && draft.list.contractor_id !== offer.supplier.id && body.replace !== true) {
            throw new SupplierError(409, 'draft_exists', `Чернетку вже підготовлено: ${draft.suppliers.get(draft.list.contractor_id)?.name || 'інший постачальник'}. Замінити її на «${offer.supplier.name}»?`,
                { purchaseId: draft.list.id });
        }
        await client.query('UPDATE procurement_lists SET contractor_id = $2, choice_reason = $3, planned_date = $4, target_location_id = $5, updated_at = NOW() WHERE id = $1',
            [draft.list.id, ...Object.values(listed)]);
        const columns = Object.keys(line);
        if (main) {
            await client.query(`UPDATE procurement_items SET ${columns.map((column, index) => `${column} = $${index + 2}`).join(', ')} WHERE id = $1`, [main.id, ...Object.values(line)]);
        } else await addLine(client, draft.list.id, line);
        await recalcTotals(draft.list.id, client);
        await journal.record(client, 'order.terms_changed', { actor, needId: need.id, listId: draft.list.id, contractorId: offer.supplier.id, offerId: offer.id, taskId: need.taskId, details: story });
        return { listId: draft.list.id, result: 'updated', approvalVoided: await changed(client, draft.list.id, actor) };
    }

    const { rows: [author] } = await client.query(CREATED_BY, [actor.userId || actor.onBehalfOfUserId || 0]);
    const { rows: [added] } = await client.query(
        `INSERT INTO procurement_lists (title, department, created_by, source, requires_approval, ${Object.keys(listed).join(', ')})
         VALUES ($1, $2, $3, 'need', true, $4, $5, $6, $7) RETURNING id`,
        [need.title, departmentOf(need.category), author?.username || null, ...Object.values(listed)]);
    await addLine(client, added.id, line);
    await recalcTotals(added.id, client);
    await client.query('UPDATE procurement_needs SET procurement_list_id = $2, version = version + 1, updated_at = NOW() WHERE id = $1', [need.id, added.id]);
    await journal.record(client, 'order.drafted', { actor, needId: need.id, listId: added.id, contractorId: offer.supplier.id, offerId: offer.id, taskId: need.taskId, details: story });
    return { listId: added.id, result: 'created' };
}

async function addLine(client, listId, line) {
    const columns = Object.keys(line);
    await client.query(`INSERT INTO procurement_items (list_id, ${columns.join(', ')}) VALUES ($1, ${columns.map((_, index) => `$${index + 2}`).join(', ')})`, [listId, ...Object.values(line)]);
}

// ---------- Approval ----------

/** Called after every edit of a purchase, its lines or its need. An approval is for the facts a person saw, so other facts take it back. */
async function changed(client, listId, actor) {
    const purchase = await loadPurchase(client, listId);
    const { list, need } = purchase;
    if (!list.requires_approval || list.ordered_at) return false;
    const last = await approval.latest(client, list.id);
    if (!last || !['open', 'approved'].includes(last.state) || last.factsHash === purchase.hash) return false;
    await withdraw(client, list.id, 'Умови закупівлі змінили.');
    await journal.record(client, 'approval.voided', { actor, listId: list.id, needId: need?.id, details: { wasApproved: last.state === 'approved' } });
    return true;
}

async function withdraw(client, listId, why) {
    await approval.cancel(client, listId, why);
    await client.query("UPDATE procurement_lists SET status = 'draft', updated_at = NOW() WHERE id = $1 AND status = 'approved'", [listId]);
}

const titleOf = ({ list, items, suppliers, price }) => {
    const [first] = items;
    const what = items.length === 1 ? `${first.name}, ${first.quantity} ${first.unit}` : `${list.title}: позицій ${items.length}`;
    return `Замовити: ${what}${list.contractor_id ? `, ${suppliers.get(list.contractor_id)?.name}` : ''}, ${money.words(money.text(price.total))}`;
};

/** «Надіслати на погодження». `factsHash` is what the person has on the screen. → whether it is a new request */
async function requestApproval(client, { listId, body = {}, actor }) {
    assertBeforeOrder(await lockPurchase(client, listId));
    let purchase = await loadPurchase(client, listId);
    assertSeen(purchase, body.factsHash);
    const problems = await problemsOf(client, purchase);
    assertReady(problems);
    const reason = input.text(body.reason, 'reason', 500, { label: 'Пояснення' });
    if (reason !== undefined && (reason || null) !== (purchase.list.choice_reason || null)) {
        await client.query('UPDATE procurement_lists SET choice_reason = $2, updated_at = NOW() WHERE id = $1', [purchase.list.id, reason]);
        purchase = await loadPurchase(client, listId);
    }
    if (problems.length && !purchase.list.choice_reason) throw badField('reason', `Поясніть тому, хто погоджує. ${words(problems)}.`);
    const last = await approval.latest(client, purchase.list.id);
    if (last?.state === 'rejected' && last.factsHash === purchase.hash) {
        throw new SupplierError(409, 'already_rejected', 'Саме такі умови вже відхилили. Змініть їх або поясніть, чому просите ще раз.');
    }
    const asked = await approval.request(client, {
        listId: purchase.list.id, title: titleOf(purchase), facts: purchase.facts, actor, validUntil: (await priceNow(client, purchase))?.freshUntil || null
    });
    if (asked.duplicate) return false;
    await client.query("UPDATE procurement_lists SET status = 'draft', updated_at = NOW() WHERE id = $1 AND status = 'approved'", [purchase.list.id]);
    await journal.record(client, 'approval.requested', { actor, listId: purchase.list.id, needId: purchase.need?.id, details: { price: purchase.sums, reason: purchase.list.choice_reason } });
    return true;
}

/** «Погодити» or «Відхилити». Only an account with the right gets here; an agent has none. */
async function decide(client, { listId, body = {}, user, actor }) {
    const yes = body.decision === 'approve';
    if (!yes && body.decision !== 'reject') throw badField('decision', 'Оберіть «Погодити» або «Відхилити».');
    assertBeforeOrder(await lockPurchase(client, listId));
    const purchase = await loadPurchase(client, listId);
    const last = await approval.latest(client, purchase.list.id);
    if (!last) throw new SupplierError(409, 'nothing_to_decide', 'Цю закупівлю ще не надіслали на погодження.');
    const comment = input.text(body.comment, 'comment', 500, { required: !yes, label: yes ? 'Коментар' : 'Чому відхиляєте' }) || null;
    if (yes) {
        assertSeen(purchase, body.factsHash);
        assertReady(await problemsOf(client, purchase));
    }
    const decided = await approval.decide(client, { user, approvalId: last.id, factsHash: body.factsHash, decision: body.decision, comment });
    if (decided.repeated) return;
    if (yes) await client.query("UPDATE procurement_lists SET status = 'approved', updated_at = NOW() WHERE id = $1", [purchase.list.id]);
    await journal.record(client, yes ? 'approval.given' : 'approval.refused', { actor, listId: purchase.list.id, needId: purchase.need?.id, details: { price: purchase.sums, comment } });
}

// ---------- Order and receipt ----------

/** «Позначити як замовлене»: spends the approval. A second press finds the order of the first one. → whether it was already ordered */
async function placeOrder(client, { listId, body = {}, actor }) {
    const locked = await lockPurchase(client, listId);
    if (locked.ordered_at && locked.status !== 'cancelled') return true;
    assertBeforeOrder(locked);
    const purchase = await loadPurchase(client, listId);
    assertSeen(purchase, body.factsHash);
    assertReady(await problemsOf(client, purchase));
    const externalRef = input.text(body.externalRef, 'externalRef', 120, { label: 'Номер замовлення' }) || null;
    const promisedOn = input.day(body.promisedOn, 'promisedOn', 'Коли привезуть') || null;
    if (promisedOn && promisedOn < getKyivDateStr()) throw badField('promisedOn', 'Коли привезуть: ця дата вже минула.');
    const last = await approval.latest(client, purchase.list.id);
    if (!last) throw approvalRequired();
    const used = await approval.consume(client, { approvalId: last.id, facts: purchase.facts });
    await client.query(
        `UPDATE procurement_lists SET status = 'purchased', approval_id = $2, ordered_at = NOW(), ordered_by_user_id = $3, external_ref = $4,
                planned_date = COALESCE($5, planned_date), updated_at = NOW() WHERE id = $1`,
        [purchase.list.id, used.id, actor.userId || null, externalRef, promisedOn]);
    await journal.record(client, 'order.placed', { actor, listId: purchase.list.id, needId: purchase.need?.id, details: { price: purchase.sums, externalRef, promisedOn } });
    return false;
}

const approvalRequired = () => new SupplierError(409, 'approval_required', 'Спершу закупівлю має погодити відповідальна людина, а потім її треба позначити як замовлену.');

/** What was received or cancelled is history, also when it was bought by the old rules: nobody adds to it, changes it or brings it back. */
const isClosed = list => ['delivered', 'cancelled'].includes(list.status);

function assertLive(list) {
    if (list.status === 'cancelled') throw new SupplierError(409, 'purchase_cancelled', 'Цю закупівлю скасовано, змінити її не можна. Щоб купити ще, створіть нову.');
    if (list.status === 'delivered') throw new SupplierError(409, 'purchase_delivered', 'Цю закупівлю вже отримано, змінити чи скасувати її не можна. Щоб докупити, створіть нову.');
}

/** Goods are taken only by an order that somebody has allowed. The suppliers are locked before the shelves, as when a price is saved in a card. */
async function beginReceipt(client, list) {
    assertLive(list);
    if (list.requires_approval && !list.ordered_at) throw approvalRequired();
    await client.query(
        `SELECT id FROM contractors WHERE id = $2 OR id IN (SELECT contractor_id FROM procurement_items WHERE list_id = $1) ORDER BY id FOR UPDATE`, [list.id, list.contractor_id]);
}

/** `spends`: marks a line as bought or paid. `material`: changes what was approved, except a smaller quantity. */
function assertMayEdit(list, { spends = false, material = false } = {}) {
    assertLive(list);
    if (!list.requires_approval) return;
    if (!list.ordered_at) {
        if (spends) throw approvalRequired();
        return;
    }
    if (material) throw new SupplierError(409, 'purchase_ordered', 'Це вже замовлено: змінити можна лише кількість у менший бік. Щоб докупити, створіть нову закупівлю.');
}

/** «Затверджено», «Закуплено» and «Доставлено» come from an approval, an order and a receipt, never from a list of statuses. */
function assertMaySetStatus(list, status) {
    if (!status || status === list.status) return;
    assertLive(list);
    if (!list.requires_approval || status === 'cancelled') return;
    if (list.ordered_at ? ['in_progress', 'purchased', 'delivered'].includes(status) : status === 'draft') return;
    if (list.ordered_at) throw new SupplierError(409, 'purchase_ordered', 'Це вже замовлено. Закупівлю можна отримати або скасувати.');
    throw approvalRequired();
}

/** After a cancel: the request leaves the approver, and the need may get a new draft. */
async function afterCancel(client, listId, actor) {
    const { rows: [list] } = await client.query('SELECT requires_approval, ordered_at FROM procurement_lists WHERE id = $1', [listId]);
    if (!list?.requires_approval) return;
    await approval.cancel(client, listId, 'Закупівлю скасовано.');
    const { rows: [need] } = await client.query(NEED, [listId]);
    await journal.record(client, 'order.cancelled', { actor, listId, needId: need?.id, details: { wasOrdered: Boolean(list.ordered_at) } });
}

/**
 * The story of a receipt with the price of every part, and the prices of the invoice for the cards of the suppliers. Before `recalcTotals`,
 * which counts the sums from the story. → the prices that are new for a supplier
 */
async function noteReceipt(client, list, { actor, received }) {
    if (!list.requires_approval || !received.length) return [];
    const { rows: [need] } = await client.query(NEED, [list.id]);
    await journal.record(client, 'order.received', { actor, listId: list.id, needId: need?.id, details: { lines: received } });
    const found = [];
    for (const part of received) {
        const price = await takePrice(client, list, part, actor);
        if (price) found.push({ name: part.name, ...price });
    }
    return found;
}

/** The goods are already on the shelf: a price that cannot be written down, for example of an archived item, does not send them back. */
async function takePrice(client, list, part, actor) {
    // The whole line counts, not the part that came: 60 pieces in two parts are still «від 50». So does the minimum that was met when it was ordered.
    const { rows: [item] } = await client.query(
        `SELECT i.contractor_id, i.offer_id, COALESCE(i.unit_price, i.estimated_price, 0) AS price, GREATEST(i.quantity, o.min_order_quantity) AS quantity
           FROM procurement_items i LEFT JOIN supplier_offers o ON o.id = i.offer_id WHERE i.id = $1`, [part.itemId]);
    await client.query('SAVEPOINT invoice_price');
    try {
        const price = await offers.takeInvoicePrice(client, {
            contractorId: item.contractor_id, offerId: item.offer_id, stockItemId: part.stockItemId, quantity: item.quantity, unit: part.unit,
            invoicePrice: part.price, agreedPrice: item.price, orderedAt: list.ordered_at, listId: list.id, actor
        });
        await client.query('RELEASE SAVEPOINT invoice_price');
        return price;
    } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT invoice_price');
        log.warn(`The invoice price of purchase ${list.id}, line ${part.itemId}, is not in the card of the supplier: ${error.message}`);
        return null;
    }
}

/** After goods were taken or the rest was given up: the need is closed when nothing more is expected. */
async function afterReceipt(client, listId, { actor }) {
    const { list, need } = await loadPurchase(client, listId);
    if (!list.requires_approval || list.status !== 'delivered' || need?.status !== 'open') return;
    const reason = `Отримано за закупівлею №${list.id}.`;
    await client.query("UPDATE procurement_needs SET status = 'closed', close_reason = $2, version = version + 1, updated_at = NOW() WHERE id = $1", [need.id, reason]);
    await journal.record(client, 'need.closed', { actor, needId: need.id, listId: list.id, details: { reason } });
}

// ---------- Reading ----------

const NAMES = "SELECT id, COALESCE(NULLIF(name, ''), username) AS name FROM users WHERE id = ANY($1::int[])";

/** Taken for more than was approved: nothing is blocked, those who approve are told. A receipt keeps two digits after the point. */
function dearerParts(items, parts) {
    const found = new Map();
    for (const part of parts) {
        const item = items.find(row => row.id === part.item_id);
        if (!item || Number(part.price) <= Number(money.twoDigits(item.price))) continue;
        const key = `${item.id}:${part.price}`;
        const same = found.get(key) || { name: item.name, unit: item.unit, quantity: 0, unitPrice: item.price, finalPrice: Number(part.price).toFixed(2) };
        found.set(key, { ...same, quantity: same.quantity + part.quantity });
    }
    return [...found.values()];
}

/** What came dearer on one day (Kyiv, YYYY-MM-DD), by how much and who took it. Null when nothing did. */
async function dearerOn(db, listId, day) {
    const { list, items, suppliers } = await loadPurchase(db, listId);
    const parts = (await receivedParts(db, list.id)).filter(part => part.day === day);
    const lines = dearerParts(items, parts);
    if (!lines.length) return null;
    const more = lines.reduce((sum, line) => sum + money.lineAmount(line.finalPrice, line.quantity) - money.lineAmount(line.unitPrice, line.quantity), 0n);
    const { rows } = await db.query(NAMES, [[...new Set(parts.map(part => part.actor_user_id).filter(Boolean))]]);
    return { id: list.id, title: list.title, supplier: suppliers.get(list.contractor_id)?.name || null, lines, more: money.text(more), receivedBy: rows.map(row => row.name) };
}

/** Everything the window of a purchase shows about its approval and order. Sums stay under names that the revenue rule hides. */
async function readOrder(db, listId) {
    const purchase = await loadPurchase(db, listId);
    const { list, items, need, offer, suppliers } = purchase;
    const parts = await receivedParts(db, list.id);
    const last = list.requires_approval ? await approval.latest(db, list.id) : null;
    const { rows } = last ? await db.query(NAMES, [[last.requestedByUserId, last.decidedByUserId].filter(Boolean)]) : { rows: [] };
    const nameOf = id => rows.find(row => row.id === id)?.name || null;
    const state = stateOf(list, last, { hash: purchase.hash, received: items.some(item => item.received > 0) });
    const open = !['free', 'ordered', 'partial', 'delivered', 'cancelled'].includes(state);
    // Before the order the latest check of the price matters, after it the one that was approved.
    const source = open ? await priceNow(db, purchase) : offer;
    const supplier = suppliers.get(list.contractor_id);
    return {
        id: list.id, state, stateLabel: STATES[state], requiresApproval: list.requires_approval, factsHash: purchase.hash,
        supplier: supplier ? { id: supplier.id, name: supplier.name, status: supplier.status } : null,
        need: need && { id: Number(need.id), title: need.title, budgetAmount: need.budget_amount, neededOn: need.needed_on, status: need.status },
        price: { ...purchase.sums, received: money.text(parts.reduce((sum, part) => sum + money.lineAmount(part.price, part.quantity), 0n)) },
        reason: list.choice_reason, expectedOn: list.planned_date || null, place: list.place_name || null,
        offer: source && { id: offer.id, sourceLabel: source.sourceLabel, sourceUrl: source.sourceUrl, sourceNote: source.sourceNote, checkedOn: source.checkedOn, freshUntil: source.freshUntil },
        problems: open ? await problemsOf(db, purchase) : [],
        approval: last && {
            state: last.state, requestedBy: nameOf(last.requestedByUserId) || (last.agentId ? 'Агент' : null), requestedAt: last.createdAt, expiresAt: last.expiresAt,
            decidedBy: nameOf(last.decidedByUserId), decidedAt: last.decidedAt, comment: last.comment
        },
        order: list.ordered_at && { at: list.ordered_at, by: list.ordered_by_name, externalRef: list.external_ref },
        service: offer?.kind === 'service',
        lines: items.map(item => ({
            id: item.id, name: item.name, quantity: item.quantity, unit: item.unit, received: item.received, isPurchased: item.is_purchased === true, stockItemId: item.stock_item_id,
            offerId: item.offer_id === null ? null : Number(item.offer_id), supplierName: item.contractor_id && item.contractor_id !== list.contractor_id ? suppliers.get(item.contractor_id)?.name || null : null,
            unitPrice: item.price, amount: item.price === null ? null : money.text(money.lineAmount(item.price, item.quantity))
        })),
        dearer: dearerParts(items, parts),
        history: await journal.read(db, 'listId', list.id, { limit: 30 })
    };
}

module.exports = {
    afterCancel, afterReceipt, assertMayEdit, assertMaySetStatus, beginReceipt, changed, dearerOn, decide, isClosed, loadPurchase, lockPurchase, noteReceipt, placeOrder, prepareDraft,
    readOrder, requestApproval, totalsOf, withdraw
};
