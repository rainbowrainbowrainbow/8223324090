'use strict';

/**
 * Prices of suppliers: every price is a version with a date and a source, `supplier_offers`. A new price closes the old one
 * and points at it; nothing is rewritten, so an order can always show the price it was made with.
 */
const { getKyivDateStr } = require('../booking');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const compare = require('./compare');
const { SupplierError, badField } = require('./errors');
const input = require('./input');
const journal = require('./journal');
const { twoDigits } = require('./money');
const { ofPark, stockNotFound } = require('./parkWarehouse');
const { CATEGORIES } = require('./policy');

const SOURCES = Object.freeze({
    price_list: 'Прайс', website: 'Сайт', call: 'Дзвінок', chat: 'Переписка', invoice: 'Рахунок або накладна', agent_search: 'Пошук агента', other: 'Інше'
});
const CURRENCIES = ['UAH', 'EUR', 'USD'];
const day = column => `to_char(${column}, 'YYYY-MM-DD')`;
const SELECT = `o.id, o.contractor_id, o.warehouse_stock_id, o.kind, o.title, o.category, o.unit, o.unit_price, o.currency, o.pack_size, o.min_order_quantity,
    o.delivery_price, o.commission_percent, o.extra_amount, o.tax_percent, o.lead_time_days, o.available_quantity, o.terms_note, o.source_kind, o.source_url,
    o.source_note, ${day('o.checked_on')} AS checked_on, ${day('o.valid_until')} AS valid_until, o.previous_offer_id, o.closed_at, o.closed_reason, o.created_at,
    o.created_by_agent_id, COALESCE(NULLIF(author.name, ''), author.username) AS author_name`;
const FROM = 'FROM supplier_offers o LEFT JOIN users author ON author.id = o.created_by_user_id';

function shapeOffer(row, today = getKyivDateStr()) {
    const offer = {
        id: Number(row.id), contractorId: row.contractor_id, stockItemId: row.warehouse_stock_id, kind: row.kind, title: row.title, category: row.category,
        unit: row.unit, unitPrice: row.unit_price, currency: row.currency, packSize: row.pack_size, minOrderQuantity: row.min_order_quantity,
        deliveryPrice: row.delivery_price, commissionPercent: row.commission_percent, extraAmount: row.extra_amount, taxPercent: row.tax_percent,
        leadTimeDays: row.lead_time_days, availableQuantity: row.available_quantity, termsNote: row.terms_note,
        sourceKind: row.source_kind, sourceLabel: SOURCES[row.source_kind], sourceUrl: row.source_url, sourceNote: row.source_note,
        checkedOn: row.checked_on, validUntil: row.valid_until, previousOfferId: row.previous_offer_id === null ? null : Number(row.previous_offer_id),
        closedAt: row.closed_at, closedReason: row.closed_reason, createdAt: row.created_at,
        createdBy: row.author_name || (row.created_by_agent_id ? 'Агент' : null)
    };
    offer.freshUntil = compare.freshUntil(offer);
    offer.isStale = today > offer.freshUntil;
    return offer;
}

/** The body of the form → the columns of a new version. */
function readOffer(body, stock, today) {
    const service = stock ? false : body.kind === 'service';
    const category = stock?.category || body.category || 'general';
    if (!CATEGORIES[category] && !stock) throw badField('category', 'Оберіть категорію зі списку.');
    const number = (field, fallback, options) => input.whole(body[field], field, options) ?? fallback;
    const unitPrice = input.decimal(body.unitPrice ?? null, 'unitPrice', { scale: 4, digits: 10, label: 'Ціна' });
    if (!unitPrice || Number(unitPrice) <= 0) throw badField('unitPrice', 'Ціна: вкажіть число, більше за нуль.');
    const percent = (field, label) => {
        const value = input.decimal(body[field], field, { scale: 3, digits: 3, label }) || '0';
        if (Number(value) > 100) throw badField(field, `${label}: не більше 100.`);
        return value;
    };
    const currency = body.currency || 'UAH';
    if (!CURRENCIES.includes(currency)) throw badField('currency', 'Оберіть валюту зі списку.');
    if (!SOURCES[body.sourceKind]) throw badField('sourceKind', 'Вкажіть, звідки ця ціна.');
    const checkedOn = input.day(body.checkedOn, 'checkedOn', 'Коли перевірено');
    if (!checkedOn) throw badField('checkedOn', 'Коли перевірено: вкажіть день.');
    if (checkedOn > today) throw badField('checkedOn', 'Коли перевірено: ця дата ще не настала.');
    const validUntil = input.day(body.validUntil, 'validUntil', 'Діє до') || null;
    if (validUntil && validUntil < checkedOn) throw badField('validUntil', 'Діє до: дата раніша за день перевірки.');
    if (validUntil && validUntil > compare.lastTrustedDay(checkedOn)) throw badField('validUntil', 'Діє до: не далі ніж рік від дня перевірки. Потім ціну треба перевірити знову.');
    const row = {
        warehouse_stock_id: stock?.id || null, kind: service ? 'service' : 'goods',
        title: input.text(body.title ?? stock?.name, 'title', 255, { required: true, label: 'Що продають' }), category,
        unit: stock?.unit || input.text(body.unit, 'unit', 30, { required: true, label: 'Одиниця' }), unit_price: unitPrice, currency,
        pack_size: number('packSize', 1, { min: 1, label: 'В упаковці' }), min_order_quantity: number('minOrderQuantity', 1, { min: 1, label: 'Мінімальне замовлення' }),
        delivery_price: input.decimal(body.deliveryPrice, 'deliveryPrice', { label: 'Доставка' }) ?? null,
        commission_percent: percent('commissionPercent', 'Комісія'), tax_percent: percent('taxPercent', 'Податок зверху'),
        extra_amount: input.decimal(body.extraAmount, 'extraAmount', { label: 'Інші обовʼязкові платежі' }) || '0',
        lead_time_days: number('leadTimeDays', null, { max: 3650, label: 'Строк доставки' }),
        available_quantity: number('availableQuantity', null, { label: 'Є в наявності' }),
        terms_note: input.text(body.termsNote, 'termsNote', 1000, { label: 'Умови й якість' }) ?? null,
        source_kind: body.sourceKind, source_url: input.link(body.sourceUrl, 'sourceUrl', 'Посилання на ціну') ?? null,
        source_note: input.text(body.sourceNote, 'sourceNote', 500, { label: 'Хто або що підтверджує ціну' }) ?? null,
        checked_on: checkedOn, valid_until: validUntil
    };
    if (!row.source_url && !row.source_note) throw badField('sourceNote', 'Вкажіть посилання або хто назвав ціну: без цього її не перевірити.');
    return row;
}

async function loadStock(db, stockItemId) {
    if (stockItemId === undefined || stockItemId === null || stockItemId === '') return null;
    const { rows } = await db.query(
        `SELECT ws.id, ws.name, ws.unit, ws.category FROM warehouse_stock ws WHERE ws.id = $1 AND ws.is_active AND ${ofPark('ws')}`, [input.id(stockItemId) || 0]);
    if (!rows.length) throw stockNotFound();
    return rows[0];
}

async function loadOffer(db, contractorId, offerId, { lock = false } = {}) {
    const { rows } = await db.query(`SELECT ${SELECT} ${FROM} WHERE o.id = $1 AND o.contractor_id = $2 AND o.business_context = $3${lock ? ' FOR UPDATE OF o' : ''}`,
        [input.id(offerId) || 0, contractorId, DEFAULT_BUSINESS_CONTEXT]);
    if (!rows.length) throw new SupplierError(404, 'offer_not_found', 'Ціну не знайдено. Оновіть картку.');
    return rows[0];
}

const requestKeyOf = body => (typeof body.requestKey === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(body.requestKey) ? body.requestKey : null);
const NUMBERS = new Set(['unit_price', 'delivery_price', 'commission_percent', 'tax_percent', 'extra_amount']);
const sameValue = (column, saved, sent) => (NUMBERS.has(column) && saved !== null && sent !== null ? Number(saved) === Number(sent) : (saved ?? null) === (sent ?? null));

/** The first try of the same form, if it reached the base. */
async function savedBefore(client, contractorId, requestKey) {
    if (!requestKey) return null;
    const { rows } = await client.query(`SELECT ${SELECT} ${FROM} WHERE o.contractor_id = $1 AND o.request_key = $2`, [contractorId, requestKey]);
    return rows[0] || null;
}

/**
 * Two current prices of one supplier for one thing would leave the old, cheaper one in the comparison. Only prices for another
 * minimum («від 20» and «від 50») live side by side, and a person has to say so.
 */
async function assertOnlyPrice(client, { contractorId, row, previous, allowSecond }) {
    const { rows } = await client.query(
        `SELECT ${SELECT} ${FROM} WHERE o.contractor_id = $1 AND o.business_context = $2 AND o.closed_at IS NULL AND o.id IS DISTINCT FROM $3
            AND CASE WHEN $4::int IS NOT NULL THEN o.warehouse_stock_id = $4
                ELSE o.warehouse_stock_id IS NULL AND o.kind = $5 AND lower(btrim(o.title)) = lower(btrim($6)) AND lower(o.unit) = lower($7) END
          ORDER BY o.id DESC`,
        [contractorId, DEFAULT_BUSINESS_CONTEXT, previous?.id || null, row.warehouse_stock_id, row.kind, row.title, row.unit]);
    const twin = rows.find(offer => offer.min_order_quantity === row.min_order_quantity);
    if (!twin && (!rows.length || previous || allowSecond)) return;
    const offer = shapeOffer(twin || rows[0]);
    throw new SupplierError(409, 'offer_exists', twin
        ? `У постачальника вже є чинна ціна на «${offer.title}». Оновіть її, щоб у порівнянні не лишилась стара.`
        : `У постачальника вже є чинна ціна на «${offer.title}» з іншим мінімальним замовленням. Оновіть її або лишіть обидві.`, { offer, canKeepBoth: !twin });
}

/**
 * Add a price, or replace the one in `previousOfferId`. The caller holds the contractor row (cards.lockContractor), so two
 * presses of one button come here one after another and the second one gets the row of the first.
 */
async function addOffer(client, { contractorId, body = {}, actor }) {
    const requestKey = requestKeyOf(body);
    const saved = await savedBefore(client, contractorId, requestKey);
    const previous = body.previousOfferId ? await loadOffer(client, contractorId, body.previousOfferId, { lock: true }) : null;
    if (previous?.closed_at && !saved) throw new SupplierError(409, 'offer_changed', 'Цю ціну вже замінили або прибрали. Оновіть картку, щоб побачити чинну.');
    // A new version is about the same thing as the old one: what was not sent stays as it was written there.
    const stock = await loadStock(client, previous ? previous.warehouse_stock_id : body.stockItemId);
    const row = readOffer(previous && !stock
        ? { ...body, kind: previous.kind, category: body.category || previous.category, title: body.title ?? previous.title, unit: body.unit ?? previous.unit } : body, stock, getKyivDateStr());
    if (saved) {
        // Other numbers under the same key are not swallowed: the person is told.
        if (Object.entries(row).every(([column, value]) => sameValue(column, saved[column], value))) return { id: Number(saved.id), repeated: true };
        throw new SupplierError(409, 'offer_saved', 'Ціну вже збережено з першої спроби. Закрийте вікно, перевірте її в картці й оновіть, якщо треба.');
    }
    await assertOnlyPrice(client, { contractorId, row, previous, allowSecond: body.allowSecond === true });
    if (previous) await client.query("UPDATE supplier_offers SET closed_at = NOW(), closed_reason = 'replaced' WHERE id = $1", [previous.id]);
    const columns = Object.keys(row);
    const { rows: [added] } = await client.query(
        `INSERT INTO supplier_offers (business_context, contractor_id, previous_offer_id, request_key, created_by_user_id, created_by_agent_id, ${columns.join(', ')})
         VALUES ($1, $2, $3, $4, $5, $6, ${columns.map((_, index) => `$${index + 7}`).join(', ')}) RETURNING id`,
        [DEFAULT_BUSINESS_CONTEXT, contractorId, previous?.id || null, requestKey, actor.userId || null, actor.agentId || null, ...Object.values(row)]
    );
    if (stock) {
        await client.query('INSERT INTO contractor_stock_links (contractor_id, warehouse_stock_id) VALUES ($1, $2) ON CONFLICT (contractor_id, warehouse_stock_id) DO NOTHING',
            [contractorId, stock.id]);
    }
    await journal.record(client, previous ? 'offer.replaced' : 'offer.added', {
        actor, contractorId, offerId: added.id,
        details: { title: row.title, unit: row.unit, price: row.unit_price, previousPrice: previous?.unit_price || null, currencyCode: row.currency }
    });
    return { id: Number(added.id), repeated: false };
}

/** The last version of a price, whatever became of it. `offerId` may be any of its versions. */
async function lastVersion(db, offerId) {
    const { rows: [last] } = await db.query(
        `WITH RECURSIVE newer AS (
            SELECT id FROM supplier_offers WHERE id = $1
            UNION SELECT n.id FROM supplier_offers n JOIN newer ON n.previous_offer_id = newer.id
         )
         SELECT ${SELECT} ${FROM} WHERE o.id = (SELECT MAX(id) FROM newer)`, [offerId]);
    return last || null;
}

// What the sum of an order depends on. The day of the check, its source and the stock of the supplier change nothing in it.
const TERMS = ['unitPrice', 'currency', 'packSize', 'minOrderQuantity', 'deliveryPrice', 'commissionPercent', 'extraAmount', 'taxPercent'];

/** The current version that only confirms the same terms on a later day, or null. A purchase made with the older one loses nothing by it. */
async function confirmedBy(db, offer) {
    if (offer.closedReason !== 'replaced') return null;
    const last = shapeOffer(await lastVersion(db, offer.id));
    return !last.closedAt && TERMS.every(term => last[term] === offer[term]) ? last : null;
}

/** The current price of a supplier for this thing in this quantity: of «від 20» and «від 50» an order of 30 has the first. */
async function currentOffer(db, { contractorId, stockItemId, quantity }) {
    const { rows: [offer] } = await db.query(
        `SELECT ${SELECT} ${FROM} WHERE o.contractor_id = $1 AND o.business_context = $2 AND o.warehouse_stock_id = $3 AND o.closed_at IS NULL
          ORDER BY o.min_order_quantity <= $4 DESC, CASE WHEN o.min_order_quantity <= $4 THEN -o.min_order_quantity ELSE o.min_order_quantity END, o.id DESC LIMIT 1`,
        [contractorId, DEFAULT_BUSINESS_CONTEXT, stockItemId, quantity]);
    return offer || null;
}

/**
 * The price on the invoice is the price of this supplier from today on; nobody has to type it twice. An invoice has two digits after the
 * point, so a more exact price that rounds to the same stays, only its day becomes newer. The caller holds the contractor row.
 * `quantity` is what the purchase counts as for «від 20» and «від 50». `agreedPrice` and `orderedAt` tell news from an old agreement.
 * → { unitPrice, previousPrice } when the price is another one, otherwise null
 */
async function takeInvoicePrice(client, { contractorId, offerId, stockItemId, quantity, unit, invoicePrice, agreedPrice, orderedAt, listId, actor }) {
    if (!contractorId || !(Number(invoicePrice) > 0)) return null;
    const last = offerId ? await lastVersion(client, offerId) : null;
    // «Більше не продають» is a decision of a person: goods that were still on the way neither bring the price back nor change another one.
    if (last?.closed_at) return null;
    const current = last || await currentOffer(client, { contractorId, stockItemId, quantity });
    // The price «від 20» says nothing about five pieces, and five pieces say nothing about it.
    if (current ? current.min_order_quantity > quantity : !stockItemId) return null;
    const stock = await loadStock(client, current ? current.warehouse_stock_id : stockItemId);
    // A price per box is not a price per piece.
    if ((stock?.unit || current.unit) !== unit) return null;
    const today = getKyivDateStr();
    const sourceNote = `Закупівля №${listId}`;
    const same = current?.currency === 'UAH' && twoDigits(current.unit_price) === twoDigits(invoicePrice);
    // Paid as agreed, and since the order the supplier has named another price: the invoice is not news, the named price is.
    // A price that came with an earlier part of this very purchase was not named by anybody: the last invoice counts.
    const ownPart = current?.source_kind === 'invoice' && current.source_note === sourceNote;
    if (!same && current && !ownPart && twoDigits(agreedPrice) === twoDigits(invoicePrice) && current.created_at > orderedAt) return null;
    if (same && (current.checked_on === today || (current.valid_until && current.valid_until >= today))) return null;
    await addOffer(client, {
        contractorId, actor, body: {
            ...(current ? shapeOffer(current) : { stockItemId }), previousOfferId: current?.id,
            // Sums in another currency say nothing about hryvnias.
            ...(current && current.currency !== 'UAH' ? { deliveryPrice: null, extraAmount: '0' } : {}),
            unitPrice: same ? current.unit_price : twoDigits(invoicePrice), currency: 'UAH', availableQuantity: null, checkedOn: today, validUntil: null,
            sourceKind: 'invoice', sourceUrl: null, sourceNote
        }
    });
    return same ? null : { unitPrice: twoDigits(invoicePrice), previousPrice: current?.unit_price || null };
}

/** «Більше не продають»: the price stays in the history and leaves the comparison. */
async function withdrawOffer(client, { contractorId, offerId, actor }) {
    const offer = await loadOffer(client, contractorId, offerId, { lock: true });
    if (offer.closed_reason === 'withdrawn') return;
    if (offer.closed_at) throw new SupplierError(409, 'offer_changed', 'Цю ціну вже замінили новою. Оновіть картку.');
    await client.query("UPDATE supplier_offers SET closed_at = NOW(), closed_reason = 'withdrawn' WHERE id = $1", [offer.id]);
    await journal.record(client, 'offer.withdrawn', { actor, contractorId, offerId: offer.id, details: { title: offer.title, unit: offer.unit, price: offer.unit_price } });
}

/** Current prices of one supplier; fresh ones first. */
async function listOffers(db, contractorId) {
    const today = getKyivDateStr();
    const { rows } = await db.query(
        `SELECT ${SELECT} ${FROM} WHERE o.contractor_id = $1 AND o.business_context = $2 AND o.closed_at IS NULL ORDER BY lower(o.title), o.id LIMIT 300`, [contractorId, DEFAULT_BUSINESS_CONTEXT]);
    const offers = rows.map(row => shapeOffer(row, today));
    return offers.sort((a, b) => Number(a.isStale) - Number(b.isStale));
}

/** All versions of one price, the newest first. `offerId` may be any of them. */
async function offerHistory(db, contractorId, offerId) {
    const start = await loadOffer(db, contractorId, offerId);
    const { rows } = await db.query(
        `WITH RECURSIVE older AS (
            SELECT id, previous_offer_id FROM supplier_offers WHERE id = $1
            UNION SELECT p.id, p.previous_offer_id FROM supplier_offers p JOIN older ON older.previous_offer_id = p.id
         ), newer AS (
            SELECT id FROM supplier_offers WHERE id = $1
            UNION SELECT n.id FROM supplier_offers n JOIN newer ON n.previous_offer_id = newer.id
         )
         SELECT ${SELECT} ${FROM} WHERE o.id IN (SELECT id FROM older UNION SELECT id FROM newer) ORDER BY o.id DESC LIMIT 100`, [start.id]);
    const today = getKyivDateStr();
    return rows.map(row => shapeOffer(row, today));
}

module.exports = { SELECT, FROM, SOURCES, addOffer, confirmedBy, listOffers, loadOffer, offerHistory, shapeOffer, takeInvoicePrice, withdrawOffer };
