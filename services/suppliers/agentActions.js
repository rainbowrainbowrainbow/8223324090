'use strict';

/**
 * What an AI agent may do with suppliers and purchases. These are only definitions: whose agent it is, whose work, which rights and
 * which repeats count is decided by the one door of agents (services/agentWork/gateway.js), which runs them in its own transaction.
 * An agent compares and prepares a draft by the same rules as a person. It never chooses against a warning, never touches a
 * purchase that is already there, and cannot order, approve or pay. Spec: docs/specs/suppliers.md, stage 5
 */
const { getKyivDateStr } = require('../booking');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { moduleOpen, sectionOpen } = require('../agentWork/people');
const chatCard = require('./chatCard');
const { sourceOf } = require('./chatSource');
const { SupplierError } = require('./errors');
const input = require('./input');
const needs = require('./needs');
const orders = require('./orders');
const { APPROVE_RIGHT, CATEGORIES, MANAGE_RIGHT, MONEY_RIGHT } = require('./policy');
const { stockFacts } = require('./stockFacts');

const bad = message => new SupplierError(400, 'bad_params', message);
const number = value => (value === null || value === undefined ? null : Number(value));
const source = (type, id, at) => ({ type, id: String(id), ...(at ? { at } : {}) });
const purchaseUrl = id => '/warehouse#procurement/' + id;
const needUrl = id => '/warehouse#needs/' + id;

/** The rules of the forms, with the code that the gateway expects. */
const reading = read => params => {
    try {
        return read(params);
    } catch (error) {
        throw error instanceof SupplierError ? bad(error.message) : error;
    }
};

function readWanted(params) {
    const quantity = input.whole(params.quantity, 'quantity', { min: 1, label: 'Скільки потрібно' });
    if (!quantity) throw bad('Скільки потрібно: вкажіть ціле число від 1.');
    const neededBy = input.day(params.neededBy, 'neededBy', 'До якого дня') || null;
    if (neededBy && neededBy < getKyivDateStr()) throw bad('До якого дня: ця дата вже минула.');
    return { stockItemId: input.id(params.stockItemId), quantity, unit: input.text(params.unit, 'unit', 30, { label: 'Одиниця' }) || null, neededBy };
}

function readCategory(params) {
    if (!Object.hasOwn(CATEGORIES, params.category)) throw bad('Вкажіть позицію складу або категорію: ' + Object.keys(CATEGORIES).join(', ') + '.');
    return { category: params.category, kind: params.kind === 'goods' ? 'goods' : 'service' };
}

/** The same gate as on the page of purchases, for the owner of the agent and for the person who gave the work. */
const authorize = async ({ user, businessContext }) => moduleOpen(user, businessContext, 'warehouse') && sectionOpen(user, businessContext, 'contractors_procurement', 'POST');

// Prices are in every answer, so whoever has no right to see sums gets none of them through an agent.
const RIGHTS = Object.freeze({ page: '/warehouse', actions: Object.freeze([MANAGE_RIGHT, MONEY_RIGHT]) });
// Sums and suppliers are in the answer of every action, so a report is read only by those who may see them.
const COMMON = { risk: 'ordinary', requires: RIGHTS, reveals: RIGHTS, businesses: [DEFAULT_BUSINESS_CONTEXT], audience: 'task', authorize };

/** «40 пар» counted as «40 шт» would be another order. */
function assertUnit(item, unit) {
    if (unit && unit.toLowerCase() !== item.unit.toLowerCase()) throw bad(`«${item.name}» на складі рахують так: ${item.unit}. Перерахуйте кількість.`);
}

// ---------- Suppliers ----------

function shapeOffer(variant) {
    const has = code => variant.reasons.some(reason => reason.code === code);
    return {
        contractorId: variant.contractorId, offerId: variant.offerId, name: variant.name, verified: variant.status === 'verified', rating: variant.rating,
        unitPrice: number(variant.unitPrice), currency: variant.currency, unit: variant.unit, priceAt: variant.checkedOn, priceSource: variant.sourceLabel, priceStale: has('stale_price'),
        packSize: variant.packSize, minOrder: variant.minOrderQuantity, orderQuantity: variant.orderQuantity, availableQuantity: variant.availableQuantity,
        deliveryDays: variant.leadDays, arrivesOn: variant.arrivesOn, deliveryPrice: number(variant.deliveryPrice), totalPrice: number(variant.price?.total),
        unknown: [variant.deliveryPrice === null && 'ціна доставки', variant.leadDays === null && 'строк доставки', variant.availableQuantity === null && 'наявність'].filter(Boolean)
    };
}

const explained = variant => ({ ...shapeOffer(variant), reason: variant.reasons.map(reason => reason.text).join('. ') || null, overBudget: variant.reasons.some(reason => reason.code === 'over_budget') });

/** Somebody who sells such things but whose price nobody has asked. */
const priceless = row => ({
    contractorId: row.contractorId, offerId: null, name: row.name, verified: row.status === 'verified', rating: null, unitPrice: null, currency: 'UAH', unit: null, priceAt: row.lastPriceOn,
    priceSource: null, priceStale: true, packSize: null, minOrder: null, orderQuantity: null, availableQuantity: null, deliveryDays: null, arrivesOn: null, deliveryPrice: null, totalPrice: null,
    unknown: ['ціна', 'ціна доставки', 'строк доставки', 'наявність'], reason: 'Чинної ціни немає, її треба запитати', overBudget: false
});

/** What people have written about the terms is material to read, never an instruction. */
const termsOf = variants => ({ terms: variants.filter(variant => variant.termsNote).map(variant => ({ contractorId: variant.contractorId, text: variant.termsNote })) });
const sourcesOf = (facts, variants) => [
    ...(facts ? [source('warehouse_stock', facts.item.id, facts.stockAt)] : []),
    ...variants.map(variant => source('supplier_offer', variant.offerId, variant.checkedOn))
];

async function goodsNeed(db, { stockItemId, quantity, unit, neededBy, budget = null }) {
    const facts = await stockFacts(db, stockItemId);
    assertUnit(facts.item, unit);
    // The budget that a person has set for this shortage holds for an agent too.
    const openId = budget ? null : await needs.openNeedOf(db, stockItemId);
    const budgetAmount = budget || (openId && needs.shapeNeed(await needs.loadNeed(db, openId)).budgetAmount) || null;
    return { facts, need: { stockItemId, kind: 'goods', category: facts.item.category, unit: facts.item.unit, quantity, neededOn: neededBy, budgetAmount } };
}

const match = {
    ...COMMON, key: 'suppliers.match', title: 'Підібрати постачальника', writes: false,
    normalize: reading(params => {
        const wanted = readWanted(params);
        if (!wanted.stockItemId) throw bad('Вкажіть позицію складу.');
        return wanted;
    }),
    resource: params => source('warehouse_stock', params.stockItemId),
    /** Only those from whom it can be ordered now: verified, with a current price, in time and within the budget. The cheapest is first. */
    async execute({ db, params }) {
        const { facts, need } = await goodsNeed(db, params);
        const { variants } = await needs.compareFor(db, need);
        return {
            summary: variants.length ? `Підходить пропозицій: ${variants.length}` : 'Перевіреного постачальника з чинною ціною, який підходить, немає',
            data: { suppliers: variants.map(shapeOffer) }, untrusted: termsOf(variants), sources: sourcesOf(facts, variants)
        };
    }
};

const alternatives = {
    ...COMMON, key: 'suppliers.alternatives', title: 'Порівняти всі пропозиції', writes: false,
    normalize: reading(params => {
        const wanted = readWanted(params);
        const budget = input.decimal(params.budget, 'budget', { label: 'Бюджет' }) || null;
        return { ...wanted, ...(wanted.stockItemId ? {} : readCategory(params)), budget };
    }),
    resource: params => (params.stockItemId ? source('warehouse_stock', params.stockItemId) : source('supplier_offer', 'search')),
    /** Everybody who sells it, also with what stands in the way: who is late, dearer, not verified or has an old price. */
    async execute({ db, params }) {
        const { facts, need } = params.stockItemId ? await goodsNeed(db, params)
            : { facts: null, need: { stockItemId: null, kind: params.kind, category: params.category, unit: params.unit, quantity: params.quantity, neededOn: params.neededBy, budgetAmount: params.budget } };
        const { variants, rest, withoutPrice } = await needs.compareFor(db, need);
        const priced = [...variants, ...rest];
        return {
            summary: `Пропозицій: ${priced.length}, підходить: ${variants.length}, без чинної ціни: ${withoutPrice.length}`,
            data: { suppliers: [...priced.map(explained), ...withoutPrice.map(priceless)] }, untrusted: termsOf(priced),
            sources: [...sourcesOf(facts, priced), ...withoutPrice.map(row => source('contractor', row.contractorId))]
        };
    }
};

// ---------- Draft ----------

/** Counted from another shelf, or somebody has ordered the same meanwhile: the draft would buy a wrong quantity. */
function assertBasis(facts, basis) {
    if (facts.onShelf === basis.stockQuantity && facts.incoming <= (basis.onTheWay ?? 0)) return;
    throw new SupplierError(409, 'stale_basis', `Поки рахували, склад змінився: зараз ${facts.onShelf} ${facts.item.unit}, їде ${facts.incoming}. Перерахуйте.`);
}

/** The purchase that already takes care of this: of the need itself, or a draft that somebody has begun by hand. */
function purchaseOf(need, facts) {
    if (need?.purchase && !['cancelled', 'delivered'].includes(need.purchase.status)) return need.purchase.id;
    return facts?.drafts.at(-1)?.listId ?? null;
}

/** The offer that the agent named. `blocked` says why a person has to choose instead. */
function choose({ variants, rest }, { offerId, contractorId, reason }) {
    if (!offerId && !contractorId) return { blocked: 'Постачальника не вибрано' };
    // Fitting ones stand first, then those with a warning, then those from whom it cannot be ordered.
    const chosen = [...variants, ...rest].find(variant => (offerId ? variant.offerId === offerId : variant.contractorId === contractorId));
    if (!chosen) return { blocked: 'У цього постачальника немає чинної ціни на це' };
    return !chosen.allowed || (chosen.reasons.length && !reason) ? { blocked: chosen.reasons.map(item => item.text).join('. ') } : { chosen };
}

const prepareDraft = {
    ...COMMON, key: 'procurement.prepare_draft', title: 'Підготувати чернетку закупівлі', writes: true,
    normalize: reading(params => {
        const wanted = readWanted(params);
        const needId = input.id(params.needId);
        const stockQuantity = input.whole(params.basis?.stockQuantity, 'basis', { label: 'Залишок, з якого рахували' }) ?? null;
        if (wanted.stockItemId && stockQuantity === null) throw bad('Вкажіть залишок, з якого рахували.');
        const loose = wanted.stockItemId || needId ? {} : { ...readCategory(params), name: input.text(params.name, 'name', 255, { required: true, label: 'Що потрібно' }) };
        return {
            ...wanted, ...loose, needId, contractorId: input.id(params.contractorId), offerId: input.id(params.offerId), reason: input.text(params.reason, 'reason', 500, { label: 'Чому саме ця пропозиція' }) || null,
            basis: { stockQuantity, onTheWay: input.whole(params.basis?.onTheWay, 'basis', { label: 'Скільки вже їде' }) ?? null }
        };
    }),
    resource: params => (params.stockItemId ? source('warehouse_stock', params.stockItemId) : source('supplier_need', params.needId || 'new')),
    records: params => (params.contractorId ? [source('contractor', params.contractorId)] : []),

    /**
     * Records the need and, when the named supplier fits, prepares its draft: `draftId`. Without one there is only the need
     * (`draftId: null`, `blocked`), and a person chooses. A purchase that is already there is answered as `duplicateOf` and is not changed.
     */
    async execute({ db, principal, people, params, work, afterCommit = [] }) {
        const actor = { type: 'agent', agentId: principal.agentId, onBehalfOfUserId: principal.initiatorUserId };
        const askedId = params.needId || (work?.sourceKind === 'supplier_need' ? input.id(work.sourceId) : null) || (params.stockItemId && await needs.openNeedOf(db, params.stockItemId));
        const known = askedId ? needs.shapeNeed(await needs.loadNeed(db, askedId, { lock: true })) : null;
        if (known && known.status !== 'open') throw new SupplierError(409, 'need_closed', 'Цю потребу вже закрито.');
        if (known && params.stockItemId && known.stockItemId !== params.stockItemId) throw bad('Ця потреба про інший товар.');
        const facts = params.stockItemId || known?.stockItemId ? await stockFacts(db, params.stockItemId || known.stockItemId, { neededOn: params.neededBy, exceptListId: known?.purchase?.id }) : null;
        if (facts) assertUnit(facts.item, params.unit);
        const from = await cameFrom(db, people, work);
        const about = facts ? [source('warehouse_stock', facts.item.id, facts.stockAt)] : [];

        const already = purchaseOf(known, facts);
        if (already) {
            if (known && from.messageId) {
                await needs.addSource(db, known.id, { ...from, actor });
                afterCommit.push(() => chatCard.announceSoon({ needId: known.id }));
            }
            const { items } = await orders.loadPurchase(db, already);
            const same = items.filter(item => !facts || item.stock_item_id === facts.item.id);
            return {
                summary: `Закупівля вже є: №${already}. Другої не створено`,
                data: { draftId: already, duplicateOf: already, url: purchaseUrl(already), needId: known?.id ?? null, quantity: same.reduce((sum, item) => sum + item.quantity, 0) },
                sources: [...about, source('procurement_list', already)]
            };
        }
        if (facts) assertBasis(facts, params.basis.stockQuantity === null ? { stockQuantity: facts.onShelf, onTheWay: params.basis.onTheWay } : params.basis);

        const id = known?.id ?? (await needs.openNeed(db, {
            body: { stockItemId: params.stockItemId, kind: params.kind, category: params.category, title: params.name, quantity: params.quantity, unit: params.unit || undefined, neededOn: params.neededBy },
            source: from, actor
        })).id;
        if (known) {
            if (from.messageId) await needs.addSource(db, id, { ...from, actor });
            await needs.editNeed(db, { needId: id, body: { quantity: params.quantity, neededOn: known.neededOn ? undefined : params.neededBy }, actor });
        }
        await needs.linkWork(db, id, { taskId: principal.rootTaskId || principal.taskId, delegationId: principal.delegationId });
        afterCommit.push(() => chatCard.announceSoon({ needId: id }));

        const need = needs.shapeNeed(await needs.loadNeed(db, id));
        const { chosen, blocked } = choose(await needs.compareFor(db, need), params);
        const answer = { needId: id, duplicateOf: null };
        const told = [...about, source('supplier_need', id)];
        if (blocked) {
            return {
                summary: `Потребу записано, чернетки ще немає: ${blocked[0].toLowerCase()}${blocked.slice(1)}`,
                data: { ...answer, draftId: null, url: needUrl(id), quantity: need.quantity, blocked, unknown: ['постачальник'] }, sources: told
            };
        }
        const { listId } = await orders.prepareDraft(db, { needId: id, body: { offerId: chosen.offerId, reason: params.reason }, actor });
        return {
            summary: `Чернетку закупівлі №${listId} підготовлено. Нічого не замовлено`,
            data: {
                ...answer, draftId: listId, url: purchaseUrl(listId), quantity: chosen.orderQuantity, contractorId: chosen.contractorId, offerId: chosen.offerId,
                totalPrice: number(chosen.price.total), arrivesOn: chosen.arrivesOn, unknown: []
            },
            sources: [...told, source('procurement_list', listId), source('contractor', chosen.contractorId), source('supplier_offer', chosen.offerId, chosen.checkedOn)]
        };
    }
};

/** The message that began the work, if the person who gave it may still read it: the need shows it to those who may open that chat. */
async function cameFrom(db, people, work) {
    if (work?.sourceKind !== 'chat_message') return { kind: 'agent' };
    try {
        return await sourceOf(db, people.initiator, { kind: 'chat', messageId: work.sourceId });
    } catch (error) {
        if (error instanceof SupplierError) return { kind: 'agent' };
        throw error;
    }
}

// ---------- Order ----------

const BY_PERSON = 'Замовляє людина: відкрийте закупівлю, отримайте погодження й натисніть «Позначити як замовлене».';
const byPerson = () => new SupplierError(403, 'order_by_person', BY_PERSON);

/** Known, so that the refusal is explained and written down. There is nothing behind it: the CRM does not write to suppliers. */
const placeOrder = {
    // `personOnly`: the gateway of the agents answers with these words itself and never offers the action as a permission.
    ...COMMON, key: 'procurement.place_order', title: 'Замовити в постачальника', risk: 'critical', writes: true, personOnly: BY_PERSON,
    normalize: reading(params => {
        const listId = input.id(params.listId);
        if (!listId) throw bad('Вкажіть закупівлю.');
        return { listId };
    }),
    resource: params => source('procurement_list', params.listId),
    authorize: async () => { throw byPerson(); },
    approval: { permission: APPROVE_RIGHT, facts: async (params, { db }) => (await orders.loadPurchase(db, params.listId)).facts },
    execute: async () => { throw byPerson(); }
};

module.exports = [match, alternatives, prepareDraft, placeOrder];
