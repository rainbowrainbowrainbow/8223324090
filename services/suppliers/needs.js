'use strict';

/**
 * What has to be bought or ordered, before anybody decides from whom. One open need per item and place: the second report of
 * the same shortage joins the first one and never adds its quantity. The order itself lives in `procurement_lists`.
 */
const { getKyivDateStr } = require('../booking');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const approval = require('./approval');
const chatCard = require('./chatCard');
const { GOODS_SQL, SERVICES_SQL } = require('./cards');
const compare = require('./compare');
const { SupplierError, badField } = require('./errors');
const input = require('./input');
const journal = require('./journal');
const money = require('./money');
const offers = require('./offers');
const { assertParkNumbers, ofPark } = require('./parkWarehouse');
const { CATEGORIES } = require('./policy');
const { STATES, stateOf } = require('./purchaseState');
const { stockFacts } = require('./stockFacts');

const SELECT = `n.id, n.kind, n.title, n.category, n.warehouse_stock_id, n.location_id, n.quantity, n.unit, to_char(n.needed_on, 'YYYY-MM-DD') AS needed_on,
    n.budget_amount, n.is_urgent, n.reported_quantity, n.requirements, n.status, n.close_reason, n.procurement_list_id, n.task_id, n.delegation_id,
    n.owner_user_id, n.version, n.created_at, n.updated_at, wl.name AS location_name, pl.title AS list_title, pl.status AS list_status,
    pl.planned_date AS list_planned_on, pl.requires_approval, pl.ordered_at, ${approval.latestSql('pl.id')} AS list_approval,
    EXISTS (SELECT 1 FROM procurement_items got WHERE got.list_id = pl.id AND got.received_quantity > 0) AS list_received,
    COALESCE(NULLIF(author.name, ''), author.username) AS author_name, COALESCE(NULLIF(owner.name, ''), owner.username) AS owner_name`;
const FROM = `FROM procurement_needs n
    LEFT JOIN warehouse_locations wl ON wl.id = n.location_id AND ${ofPark('wl')}
    LEFT JOIN procurement_lists pl ON pl.id = n.procurement_list_id
    LEFT JOIN users author ON author.id = n.created_by_user_id
    LEFT JOIN users owner ON owner.id = n.owner_user_id`;

const person = (id, name) => (id ? { id, name: name || null } : null);

function shapePurchase(row) {
    if (!row.procurement_list_id) return null;
    const state = stateOf({ status: row.list_status, requires_approval: row.requires_approval, ordered_at: row.ordered_at }, row.list_approval, { received: row.list_received });
    return { id: row.procurement_list_id, title: row.list_title, status: row.list_status, state, stateLabel: STATES[state], expectedOn: row.list_planned_on || null };
}

function shapeNeed(row) {
    return {
        id: Number(row.id), kind: row.kind, title: row.title, category: row.category, categoryLabel: CATEGORIES[row.category] || row.category,
        stockItemId: row.warehouse_stock_id, locationId: row.location_id, locationName: row.location_name || null, quantity: row.quantity, unit: row.unit,
        neededOn: row.needed_on, budgetAmount: row.budget_amount, isUrgent: row.is_urgent, reportedQuantity: row.reported_quantity, requirements: row.requirements,
        status: row.status, closeReason: row.close_reason, taskId: row.task_id, delegationId: row.delegation_id === null ? null : Number(row.delegation_id),
        purchase: shapePurchase(row),
        owner: person(row.owner_user_id, row.owner_name), createdBy: row.author_name || null, version: row.version, createdAt: row.created_at, updatedAt: row.updated_at
    };
}

/** The fields that people edit. `known` is the saved need; a field that was not sent keeps its value. */
function readNeed(body, known, stock) {
    const pick = (value, saved) => (value === undefined ? saved ?? null : value);
    const kind = stock ? 'goods' : pick(body.kind, known?.kind) === 'service' ? 'service' : 'goods';
    const category = stock?.category || pick(body.category, known?.category) || 'general';
    if (!stock && !CATEGORIES[category]) throw badField('category', 'Оберіть категорію зі списку.');
    const quantity = pick(input.whole(body.quantity, 'quantity', { min: 1, label: 'Скільки потрібно' }), known?.quantity);
    if (!quantity) throw badField('quantity', 'Скільки потрібно: вкажіть ціле число від 1.');
    const budget = pick(input.decimal(body.budgetAmount, 'budgetAmount', { label: 'Бюджет' }), known?.budget_amount);
    if (budget !== null && Number(budget) <= 0) throw badField('budgetAmount', 'Бюджет: вкажіть суму, більшу за нуль, або лишіть порожнім.');
    return {
        kind, category, title: stock?.name || input.text(pick(body.title, known?.title), 'title', 255, { required: true, label: 'Що потрібно' }),
        warehouse_stock_id: stock?.id || null, location_id: stock ? stock.locationId : pick(body.locationId === undefined ? undefined : input.id(body.locationId), known?.location_id),
        quantity, unit: stock?.unit || input.text(pick(body.unit, known?.unit) || (kind === 'service' ? 'послуга' : 'шт'), 'unit', 30, { label: 'Одиниця' }),
        needed_on: pick(input.day(body.neededOn, 'neededOn', 'До якого дня'), known?.needed_on), budget_amount: budget,
        is_urgent: pick(body.isUrgent === undefined ? undefined : body.isUrgent === true, known?.is_urgent) === true,
        reported_quantity: pick(input.whole(body.reportedQuantity, 'reportedQuantity', { label: 'Залишилось' }), known?.reported_quantity),
        requirements: pick(input.text(body.requirements, 'requirements', 1000, { label: 'Вимоги' }), known?.requirements)
    };
}

async function loadNeed(db, needId, { lock = false } = {}) {
    const { rows } = await db.query(`SELECT ${SELECT} ${FROM} WHERE n.id = $1 AND n.business_context = $2${lock ? ' FOR UPDATE OF n' : ''}`,
        [input.id(needId) || 0, DEFAULT_BUSINESS_CONTEXT]);
    if (!rows.length) throw new SupplierError(404, 'need_not_found', 'Потребу не знайдено. Можливо, її вже закрили.');
    return rows[0];
}

const SOURCES = ['manual', 'chat', 'low_stock', 'agent'];
/** Who answers for it: the person, also when an agent does it in their name. The journal says which of the two it was. */
const personOf = actor => actor.userId || actor.onBehalfOfUserId || null;

async function addSource(client, needId, { kind = 'manual', messageId = null, channelId = null, note = null, reportedQuantity = null, actor }) {
    await client.query(
        `INSERT INTO procurement_need_sources (need_id, source_kind, chat_channel_id, chat_message_id, reported_quantity, note, created_by_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
        [needId, SOURCES.includes(kind) ? kind : 'manual', channelId, messageId, reportedQuantity, note, personOf(actor)]
    );
    if (messageId) await chatCard.attach(client, messageId);
}

/**
 * Open a need, or join the one that is already open for this item. `source` is where it came from; the route has already
 * checked that the person may read the chat message.
 * → { id, joined }
 */
/** Two reports of one shortage at the same moment go one after another. Held till the end of the transaction. */
const lockSubject = (client, subject) => client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', ['procurement_need:' + subject]);
const lockShortage = (client, stockItemId) => lockSubject(client, 'stock:' + Number(stockItemId));

async function openNeed(client, { body = {}, source = {}, actor }) {
    const stockItemId = input.id(body.stockItemId);
    if (body.stockItemId && !stockItemId) throw badField('stockItemId', 'Оберіть товар зі списку.');
    const facts = stockItemId ? await stockFacts(client, stockItemId) : null;
    const row = readNeed(body, null, facts?.item);
    if (row.needed_on && row.needed_on < getKyivDateStr()) throw badField('neededOn', 'До якого дня: ця дата вже минула.');
    if (!facts) await assertParkNumbers(client, { locations: [row.location_id] });
    await (facts ? lockShortage(client, facts.item.id) : lockSubject(client, row.title.toLowerCase()));
    const open = facts ? await openNeedOf(client, facts.item.id) : (await client.query(
        `SELECT id FROM procurement_needs WHERE business_context = $1 AND status = 'open' AND warehouse_stock_id IS NULL AND kind = $2 AND category = $3
            AND lower(btrim(title)) = lower(btrim($4)) AND lower(unit) = lower($6) AND location_id IS NOT DISTINCT FROM $5 ORDER BY id LIMIT 1`,
        [DEFAULT_BUSINESS_CONTEXT, row.kind, row.category, row.title, row.location_id, row.unit])).rows[0]?.id;
    const said = { ...source, reportedQuantity: row.reported_quantity, note: input.text(body.note, 'note', 500, { label: 'Коментар' }) ?? null, actor };
    if (open) {
        await addSource(client, open, said);
        // The earlier day and the newer count win; the quantity to buy is decided by people, it is never added up.
        await client.query(
            `UPDATE procurement_needs SET reported_quantity = COALESCE($2, reported_quantity), is_urgent = is_urgent OR $3, needed_on = LEAST(needed_on, $4::date),
                    version = version + 1, updated_at = NOW() WHERE id = $1`, [open, row.reported_quantity, row.is_urgent, row.needed_on]);
        await journal.record(client, 'need.joined', { actor, needId: open, details: { reported: row.reported_quantity, asked: row.quantity, neededOn: row.needed_on } });
        return { id: Number(open), joined: true };
    }
    const columns = Object.keys(row);
    const { rows: [added] } = await client.query(
        `INSERT INTO procurement_needs (business_context, created_by_user_id, owner_user_id, ${columns.join(', ')})
         VALUES ($1, $2, $3, ${columns.map((_, index) => `$${index + 4}`).join(', ')}) RETURNING id`,
        [DEFAULT_BUSINESS_CONTEXT, personOf(actor), personOf(actor), ...Object.values(row)]
    );
    await addSource(client, added.id, said);
    await journal.record(client, 'need.opened', { actor, needId: added.id, details: { title: row.title, quantity: row.quantity, unit: row.unit, neededOn: row.needed_on } });
    return { id: Number(added.id), joined: false };
}

function assertOpen(need) {
    if (need.status !== 'open') throw new SupplierError(409, 'need_closed', 'Цю потребу вже закрито. Оновіть список.');
}

function assertVersion(need, expected) {
    if (expected === undefined || expected === null || expected === '') return;
    if (Number(expected) !== need.version) throw new SupplierError(409, 'need_changed', 'Потребу вже змінили в іншій вкладці чи інша людина. Оновіть її, щоб не стерти чужі зміни.');
}

async function editNeed(client, { needId, body = {}, actor }) {
    const current = await loadNeed(client, needId, { lock: true });
    assertOpen(current);
    assertVersion(current, body.expectedVersion);
    // The item itself does not change: another item is another need.
    const facts = current.warehouse_stock_id ? await stockFacts(client, current.warehouse_stock_id) : null;
    const row = readNeed(body, current, facts?.item);
    if (row.needed_on && row.needed_on !== current.needed_on && row.needed_on < getKyivDateStr()) throw badField('neededOn', 'До якого дня: ця дата вже минула.');
    if (!facts) await assertParkNumbers(client, { locations: [row.location_id] });
    const changed = Object.keys(row).filter(key => String(row[key] ?? '') !== String(current[key] ?? ''));
    if (!changed.length) return;
    await client.query(`UPDATE procurement_needs SET ${changed.map((key, index) => `${key} = $${index + 2}`).join(', ')}, version = version + 1, updated_at = NOW() WHERE id = $1`,
        [current.id, ...changed.map(key => row[key])]);
    await journal.record(client, 'need.edited', { actor, needId: current.id, details: { quantity: row.quantity, neededOn: row.needed_on, budget: row.budget_amount } });
}

async function closeNeed(client, { needId, body = {}, actor }) {
    const current = await loadNeed(client, needId, { lock: true });
    assertOpen(current);
    assertVersion(current, body.expectedVersion);
    if (current.procurement_list_id && !['cancelled', 'delivered'].includes(current.list_status)) {
        throw new SupplierError(409, 'need_has_purchase', `За цією потребою є закупівля №${current.procurement_list_id}. Спершу отримайте або скасуйте її.`, { purchaseId: current.procurement_list_id });
    }
    const status = body.status === 'closed' ? 'closed' : 'cancelled';
    const reason = input.text(body.reason, 'reason', 500, { required: true, label: 'Причина' });
    await client.query('UPDATE procurement_needs SET status = $2, close_reason = $3, version = version + 1, updated_at = NOW() WHERE id = $1', [current.id, status, reason]);
    await journal.record(client, 'need.' + status, { actor, needId: current.id, details: { reason } });
}

/** The task and the work of an agent this need belongs to. The first one stays. */
const linkWork = (client, needId, { taskId = null, delegationId = null }) => client.query(
    'UPDATE procurement_needs SET task_id = COALESCE(task_id, $2), delegation_id = COALESCE(delegation_id, $3) WHERE id = $1', [needId, taskId, delegationId]);

/** The open need of an item, so that a second button leads to it instead of a second need. */
async function openNeedOf(db, stockItemId) {
    const { rows } = await db.query("SELECT id FROM procurement_needs WHERE business_context = $1 AND status = 'open' AND warehouse_stock_id = $2 ORDER BY id LIMIT 1",
        [DEFAULT_BUSINESS_CONTEXT, stockItemId]);
    return rows.length ? Number(rows[0].id) : null;
}

/** Everything that one chat message has started, the present and the finished. */
async function needsOfMessage(db, messageId) {
    const { rows } = await db.query(
        `SELECT ${SELECT} ${FROM} WHERE n.business_context = $1 AND n.id IN (SELECT need_id FROM procurement_need_sources WHERE chat_message_id = $2) ORDER BY n.id DESC LIMIT 5`,
        [DEFAULT_BUSINESS_CONTEXT, messageId]);
    return rows.map(shapeNeed);
}

async function listNeeds(db, { status = 'open' } = {}) {
    const { rows } = await db.query(
        `SELECT ${SELECT} ${FROM} WHERE n.business_context = $1 AND ($2 = 'all' OR n.status = $2)
          ORDER BY (n.status = 'open') DESC, n.is_urgent DESC, n.needed_on NULLS LAST, n.id DESC LIMIT 200`,
        [DEFAULT_BUSINESS_CONTEXT, ['open', 'closed', 'cancelled', 'all'].includes(status) ? status : 'open']);
    return rows.map(shapeNeed);
}

/** One need with the facts of the warehouse and where it came from. The text of a chat message is added by the route. */
async function getNeed(db, needId) {
    const row = await loadNeed(db, needId);
    const { rows: sources } = await db.query(
        `SELECT s.source_kind, s.chat_channel_id, s.chat_message_id, s.reported_quantity, s.note, s.created_at, COALESCE(NULLIF(u.name, ''), u.username) AS person
           FROM procurement_need_sources s LEFT JOIN users u ON u.id = s.created_by_user_id WHERE s.need_id = $1 ORDER BY s.id LIMIT 50`, [row.id]);
    let stock = null;
    if (row.warehouse_stock_id) {
        stock = await stockFacts(db, row.warehouse_stock_id, { neededOn: row.needed_on, exceptListId: row.procurement_list_id }).catch(error => {
            if (error instanceof SupplierError) return null;
            throw error;
        });
    }
    return {
        ...shapeNeed(row), stock,
        sources: sources.map(item => ({
            kind: item.source_kind, channelId: item.chat_channel_id, messageId: item.chat_message_id === null ? null : Number(item.chat_message_id),
            reportedQuantity: item.reported_quantity, note: item.note, at: item.created_at, by: item.person || null
        })),
        history: await journal.read(db, 'needId', row.id, { limit: 30 })
    };
}

// ---------- Comparison ----------

const OFFER_ROW = `${offers.SELECT}, c.name AS supplier_name, c.is_active AS supplier_active, c.lead_time_days AS supplier_days, c.reliability_score, c.avg_quality,
    COALESCE(p.verification_status, 'candidate') AS supplier_status, p.min_order_amount, link.lead_time_days AS link_days,
    (SELECT COUNT(*) FROM contractor_ratings r WHERE r.contractor_id = c.id)::int AS ratings`;

/** Open prices for the need: of the same item or of the same article in another place; for a service or a loose thing, of its category. */
async function offersFor(db, need) {
    const { rows } = await db.query(
        `SELECT ${OFFER_ROW} ${offers.FROM}
           JOIN contractors c ON c.id = o.contractor_id
           LEFT JOIN contractor_supplier_profiles p ON p.contractor_id = c.id
           LEFT JOIN contractor_stock_links link ON link.contractor_id = c.id AND link.warehouse_stock_id = o.warehouse_stock_id
          WHERE o.closed_at IS NULL AND o.business_context = $1 AND CASE WHEN $2::int IS NOT NULL
                THEN o.warehouse_stock_id = $2 OR o.warehouse_stock_id IN (
                    SELECT same.id FROM warehouse_stock item JOIN warehouse_stock same
                        ON lower(btrim(same.sku)) = lower(btrim(item.sku)) AND same.unit = item.unit AND ${ofPark('same')}
                     WHERE item.id = $2 AND btrim(COALESCE(item.sku, '')) <> '')
                ELSE o.warehouse_stock_id IS NULL AND o.kind = $3 AND o.category = $4 END
          ORDER BY o.id LIMIT 200`, [DEFAULT_BUSINESS_CONTEXT, need.stockItemId, need.kind, need.category]);
    return rows.map(row => {
        const offer = offers.shapeOffer(row);
        const rating = row.ratings > 0 ? Number(row.avg_quality) : Number(row.reliability_score) || null;
        return {
            ...offer, leadTimeDays: offer.leadTimeDays ?? row.link_days ?? row.supplier_days ?? null,
            supplier: { id: row.contractor_id, name: row.supplier_name, status: row.supplier_status, isActive: row.supplier_active !== false, rating, minOrderAmount: row.min_order_amount }
        };
    });
}

/** Who else sells this, but has no current price: first those who have sold this item, then others of the category, verified ones first. */
async function withoutPrice(db, need, known) {
    const { rows } = await db.query(
        `SELECT c.id, c.name, COALESCE(p.verification_status, 'candidate') AS status, link.last_price, to_char(link.updated_at, 'YYYY-MM-DD') AS last_on,
                (link.contractor_id IS NOT NULL) AS sold_before
           FROM contractors c
           LEFT JOIN contractor_supplier_profiles p ON p.contractor_id = c.id
           LEFT JOIN contractor_stock_links link ON link.contractor_id = c.id AND link.warehouse_stock_id = $1
          WHERE c.is_active IS NOT FALSE AND c.id <> ALL($2::int[]) AND COALESCE(p.verification_status, 'candidate') <> 'suspended'
            AND (link.contractor_id IS NOT NULL OR (c.category = $3
                 AND CASE WHEN $4 = 'service' THEN ${SERVICES_SQL} ELSE ${GOODS_SQL} END))
          ORDER BY (link.contractor_id IS NOT NULL) DESC, (p.verification_status = 'verified') DESC NULLS LAST, lower(c.name) LIMIT 8`,
        [need.stockItemId, known, need.category, need.kind]);
    return rows.map(row => ({
        contractorId: row.id, name: row.name, status: row.status, soldBefore: row.sold_before, lastPrice: row.last_price, lastPriceOn: row.last_price === null ? null : row.last_on
    }));
}

function shapeVariant(item, need) {
    const { offer, price } = item;
    return {
        offerId: offer.id, contractorId: offer.supplier.id, name: offer.supplier.name, status: offer.supplier.status, rating: offer.supplier.rating,
        title: offer.title, unit: offer.unit, unitPrice: offer.unitPrice, currency: offer.currency, packSize: offer.packSize, minOrderQuantity: offer.minOrderQuantity,
        orderQuantity: item.quantity, surplus: item.surplus, leadDays: item.leadDays, arrivesOn: item.arrivesOn, availableQuantity: offer.availableQuantity,
        termsNote: offer.termsNote, sourceKind: offer.sourceKind, sourceLabel: offer.sourceLabel, sourceUrl: offer.sourceUrl, sourceNote: offer.sourceNote,
        checkedOn: offer.checkedOn, freshUntil: item.freshUntil, deliveryPrice: offer.deliveryPrice,
        price: price && Object.fromEntries(Object.entries(price).map(([part, value]) => [part, money.text(value)])),
        pricePerNeeded: price && money.text(money.perPiece(price.total, need.quantity)),
        allowed: item.allowed, fits: item.fits, reasons: item.reasons
    };
}

/** The answer for the window «Порівняння». Nothing is saved. `need` may carry other numbers than the saved ones: «а якщо 60 пар?». */
async function compareFor(db, need, { priority = 'price' } = {}) {
    const found = await offersFor(db, need);
    const today = getKyivDateStr();
    const result = compare.compareOffers(need, found, { today, priority: priority === 'speed' ? 'speed' : 'price' });
    const [best] = result.fitting;
    return {
        today, priority: result.priority, best: best ? best.offer.id : null,
        variants: result.fitting.map(item => ({ ...shapeVariant(item, need), priceMoreThanBest: money.text(item.price.total > best.price.total ? item.price.total - best.price.total : 0n) })),
        rest: result.rest.map(item => shapeVariant(item, need)),
        withoutPrice: await withoutPrice(db, need, [...new Set(found.map(offer => offer.supplier.id))])
    };
}

module.exports = { addSource, assertOpen, assertVersion, closeNeed, compareFor, editNeed, getNeed, linkWork, listNeeds, loadNeed, lockShortage, needsOfMessage, offersFor, openNeed, openNeedOf, shapeNeed, shapeVariant };
