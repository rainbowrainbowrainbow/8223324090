'use strict';

const { normalizeBusinessContext } = require('./businessContext');
const { canUseAction } = require('../middleware/auth');
const { travelFee, withoutTravelFee } = require('../js/booking-form-parts');
const { uahDecimalToMinorUnits } = require('./payments/money');
const { paymentsMinorSql } = require('./leadBookingPayment');

// Stored in the offer of a booking priced to the kopeck. Without it the booking keeps whole hryvnias.
const EXACT_POLICY = 'net-half-up-v1';

function fail(code, message, status = 422) {
    throw Object.assign(new Error(message), { code: 'promo_' + code, status });
}

const todayKyiv = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date());
const cleanCode = value => String(value ?? '').trim().toUpperCase();
const group = value => {
    const key = String(value || '').toLowerCase();
    if (/^(workshop|masterclass|master_class|mk)$/.test(key)) return 'workshop';
    if (/ticket|admission/.test(key)) return 'tickets';
    if (/^(party|animation|quest|show|banquet|activity|custom|pinata|holiday)$/.test(key)) return 'party';
    return key;
};
const activeUses = "(state='paid' OR (state='reserved' AND (expires_at IS NULL OR expires_at>clock_timestamp())))";

function money(value) {
    const cents = Math.round(Number(value) * 100);
    // The tolerance forgives binary noise of a kopeck sum, never a third decimal typed by a person.
    if (!Number.isSafeInteger(cents) || cents < 0 || cents > 214748364700
        || Math.abs(Number(value) * 100 - cents) > 1e-4) fail('amount', 'Перевірте вартість послуг.');
    return cents;
}

// 12,5 | "12.50" | 12.55 → hundredths of a percent, from the written digits and not from a binary product.
function percentBps(value) {
    let bps = -1;
    if (typeof value === 'number' || typeof value === 'string') {
        try { bps = Number(uahDecimalToMinorUnits(String(value).replace(',', '.'))); } catch { /* not a decimal */ }
    }
    if (bps < 0 || bps > 10000) fail('value', 'Введіть від 0 до 100%, не більше двох знаків після коми.');
    return bps;
}

// The one formula of an exact percentage. Kopecks and hundredths of a percent stay whole numbers,
// so the only rounding is this division: the sum to pay, half a kopeck up.
function payableAfterPercent(gross, eligible, bps) {
    return Number((BigInt(gross) * 10000n - BigInt(eligible) * BigInt(bps) + 5000n) / 10000n);
}

// exactDiscounts is null while the database keeps whole hryvnias: its column arrives after the exact money columns.
async function loadSettings(client, context) {
    const { rows: [row] } = await client.query(`SELECT max(cap_percent) AS cap_percent,
            bool_or((to_jsonb(s)->>'exact_discounts')::boolean) AS exact_discounts,
            EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='promotion_settings'::regclass
                AND attname='exact_discounts' AND NOT attisdropped) AS has_switch
        FROM promotion_settings s WHERE business_context=$1`, [context]);
    return { capPercent: row?.cap_percent || 20, exactDiscounts: row?.has_switch ? row.exact_discounts === true : null };
}

function checkApply(user) {
    if (!canUseAction(user, 'promos.apply')) fail('forbidden', 'Немає права застосовувати промокоди.', 403);
}

// The code of a discount that a booking already has. Its end, a pause or another name do not take the discount away.
async function loadHeldRule(client, context, ruleId, lock) {
    if (lock) await client.query('SELECT id FROM discount_codes WHERE business_context=$1 AND id=$2 FOR UPDATE', [context,ruleId]);
    const { rows: [rule] } = await client.query('SELECT * FROM promotion_rules WHERE business_context=$1 AND rule_id=$2', [context,ruleId]);
    return rule;
}

// What was promised with the discount. An older offer kept only the amount: today's rule explains it when it gives the
// same amount, otherwise its share of the price does.
function heldTerms(previous, rule, percentOff, exact) {
    if (previous.terms) return { type: previous.terms.type, value: previous.terms.discount, min_order: previous.terms.minAmount };
    const base = money(previous.eligiblePrice), given = money(previous.discountAmount);
    if (rule.type==='fixed') return previous.capped ? {} : { value: previous.discountAmount };
    return percentOff(rule.value, base, base)===given ? {}
        : { value: exact ? Math.round(given / base * 10000) / 100 : given / base * 100 };
}

// The last claim of a booking on a discount: a draft or a cancelled booking has given it back. Only the server writes
// these rows and the code of a booking, so they prove what was given. The JSON of a booking alone does not.
async function givenOffer(client, context, bookingId, previous, code) {
    const { rows: [row] } = await client.query(`SELECT b.discount_code_id,u.customer_id,u.rule_id,u.offer,u.state IN ('reserved','paid') AS active
        FROM bookings b LEFT JOIN LATERAL (SELECT * FROM promotion_uses WHERE business_context=$1 AND kind='booking'
            AND reference=b.id ORDER BY id DESC LIMIT 1) u ON TRUE
        WHERE b.id=$2 AND COALESCE(b.business_context,'event_genix')=$1`, [context,String(bookingId)]);
    const proven = code ? Number(row?.discount_code_id)===Number(previous.ruleId) : row?.offer?.source==='loyalty';
    return { use: row, held: !proven ? null : code ? previous : row.offer };
}

async function loadRule(client, context, code, lock) {
    if (lock) {
        // Serialize claimants on the code, then read the count in a new statement.
        await client.query(`SELECT id FROM discount_codes WHERE business_context=$1
            AND upper(COALESCE(public_code,code))=$2 ORDER BY id FOR UPDATE`, [context,code]);
    }
    const { rows } = await client.query(`SELECT *,valid_from::text AS starts,valid_until::text AS ends
        FROM promotion_rules WHERE business_context=$1 AND upper(code)=$2`, [context, code]);
    if (rows.length > 1) fail('ambiguous', 'Знайдено кілька правил з таким кодом. Зверніться до керівника.', 409);
    const rule = rows[0];
    if (!rule || rule.eligibility_mode !== 'code') fail('unknown', 'Промокод не знайдено. Перевірте написання.');
    if (!rule.is_active) fail('paused', 'Цей промокод призупинено.');
    const day = todayKyiv();
    if (rule.starts && day < rule.starts) fail('early', 'Код діятиме з ' + rule.starts + '.');
    if (rule.ends && day > rule.ends) fail('expired', 'Строк дії минув. Код діяв до ' + rule.ends + ' включно.');
    return rule;
}

async function verifyLimits(client, rule, customerId, reference) {
    if (!rule.max_uses && !rule.per_customer) return;
    if (rule.per_customer && !customerId) fail('customer', 'Оберіть клієнта для перевірки особистого ліміту.');
    const { rows: [counts] } = await client.query(`SELECT count(*) AS n, count(*) FILTER(WHERE customer_id=$2) AS personal FROM (
        SELECT customer_id FROM promotion_uses WHERE rule_id=$1 AND ${activeUses}
        AND NOT (kind='booking' AND reference=COALESCE($3,''))
        UNION ALL SELECT customer_id FROM discount_usage WHERE discount_code_id=$1
    ) u`, [rule.rule_id, customerId || null, reference || null]);
    if (rule.per_customer && +counts.personal >= rule.per_customer) fail('used', 'Ви вже використали код. Ліміт на клієнта вичерпано.', 409);
    if (rule.max_uses && +counts.n >= rule.max_uses) fail('limit', 'Вільних використань цього коду немає.', 409);
}

// Inputs here are cents. The caller supplies trusted server prices for all durable writes.
async function selectPromotion(client, options) {
    const { businessContext, customerId, lines, bookingId, lock = false, catalog = false, previous } = options;
    const code = cleanCode(options.code);
    // A discount that was given stays: with its code, or as the loyalty of the same client.
    let { held, use } = previous && cleanCode(previous.code)===code && (code ? previous.ruleId : previous.source==='loyalty')
        ? await givenOffer(client, businessContext, bookingId, previous, code) : { held: null, use: null };
    const sameCustomer = Number(customerId || 0)===Number(use?.customer_id ?? 0);
    if (!code && !sameCustomer) held = null;
    let rule = null;
    if (code) rule = held ? await loadHeldRule(client, businessContext, held.ruleId, lock) : await loadRule(client, businessContext, code, lock);
    const settings = await loadSettings(client, businessContext);
    const capPercent = held?.capPercent || settings.capPercent;
    const quantum = options.quantum || 100;
    const clamp = (raw, base) => Math.min(Math.round(raw / quantum) * quantum, Math.floor(base * capPercent / (100 * quantum)) * quantum);
    // A booking keeps the rounding it was priced with, whatever the switch says today.
    const exactPercent = previous && cleanCode(previous.code)===code ? previous.roundingPolicy === EXACT_POLICY : settings.exactDiscounts === true;
    const appliedBps = value => Math.min(percentBps(value), capPercent * 100);
    const percentOff = (value, whole, base) => exactPercent ? whole - payableAfterPercent(whole, base, appliedBps(value)) : clamp(base * Number(value) / 100, base);
    if (rule && held) rule = { ...rule, ...heldTerms(held, rule, percentOff, exactPercent) };
    const exact = rule?.type === 'percent' && exactPercent;
    let customer;
    if (customerId) {
        if (!Number.isSafeInteger(Number(customerId)) || Number(customerId)<1) fail('customer', 'Оберіть клієнта зі списку.');
        const { rows } = await client.query(`SELECT c.source,lt.discount_percent FROM customers c
            LEFT JOIN loyalty_tiers lt ON lt.id=c.loyalty_tier_id
            WHERE c.id=$1 AND c.archived_at IS NULL AND COALESCE(c.business_context,'event_genix')=$2`, [customerId, businessContext]);
        customer = rows[0];
        if (!customer) fail('customer', 'Клієнта не знайдено для цього бізнесу.');
    }
    const loyaltyPercent = Math.max(0,Number(held && sameCustomer ? held.loyaltyPercent : customer?.discount_percent) || 0);
    const ruleGroup = group(rule?.category);
    const applicable = lines.map(line => line.eligible > 0 &&
        (!ruleGroup || ruleGroup==='all' || (held && group(line.category)===group(held.category)) || group(line.category)===ruleGroup || (ruleGroup==='catalog' && catalog)));
    const subtotal = lines.reduce((sum,line,i) => sum+(applicable[i] ? line.eligible : 0),0);
    const eligible = lines.reduce((sum,line) => sum+line.eligible,0);
    const gross = lines.reduce((sum,line) => sum+line.amount,0);
    if (rule && !subtotal) fail('category', 'Код не діє на обрані послуги. Пільгові квитки не беруть участі.');
    if (rule && subtotal < money(rule.min_order || 0) && !(held && subtotal >= money(held.eligiblePrice))) fail('minimum', 'Мінімум для відповідних послуг — ' + rule.min_order + ' ₴.');
    if (rule && !(held && use?.active && sameCustomer)) await verifyLimits(client, rule, customerId, bookingId);
    const desired = rule ? rule.type==='fixed' ? money(rule.value) : subtotal * Number(rule.value) / 100 : 0;
    const discount = exact ? percentOff(rule.value, gross, subtotal) : clamp(desired, subtotal);
    const loyalty = clamp(eligible * loyaltyPercent/100, eligible);
    const existing = options.existing || 0;
    const savings = Math.max(discount, loyalty, existing);
    const source = !savings ? 'none' : savings===existing ? 'catalog' : savings===loyalty ? 'loyalty' : 'code';
    if (rule && !savings && !exact) fail('small','Сума надто мала для знижки в межах установленого обмеження.');
    const reason = {code:'Промокод застосовано.', loyalty:'Лояльність вигідніша. Промокод не списано.',
        catalog:'Вигідніше чинне правило каси. Промокод не списано.', none:'Знижок немає.'}[source];
    const capped = source==='code' && exact ? percentBps(rule.value) > appliedBps(rule.value)
        : (source==='code' ? desired : source==='loyalty' ? eligible*loyaltyPercent/100 : savings) > savings + quantum/2;
    return {
        ...(source==='code' ? { terms: { type: rule.type, discount: Number(rule.value), minAmount: Number(rule.min_order) || 0 } } : {}),
        ...(source==='code' && exact ? { roundingPolicy: EXACT_POLICY } : {}),
        ruleId: source==='code' ? Number(rule.rule_id) : null,
        code: source==='code' ? code : '', source, reason: reason+(capped ? ' Застосовано межу '+capPercent+'%.' : ''),
        originalPrice:gross/100, discountAmount:savings/100, finalPrice:(gross-savings)/100,
        capPercent, capped, loyaltyPercent, applicable:lines.map((line,i)=>source==='code' ? applicable[i] : line.eligible>0),
        sourceName:String(customer?.source || 'Невідомо').slice(0,120)
    };
}

async function quoteBooking(client, params, lock=false, previous=null) {
    const amount=money(params.originalPrice);
    const eligible=Math.min(amount,money(params.eligiblePrice ?? params.originalPrice));
    if (!lock && params.bookingId) {
        // The preview of a saved booking must promise the same sum as its save.
        const { rows: [saved] } = await client.query(`SELECT extra_data->'promotion' AS offer FROM bookings
            WHERE id=$1 AND COALESCE(business_context,'event_genix')=$2`, [String(params.bookingId),params.businessContext]);
        previous=saved?.offer;
    }
    const result=await selectPromotion(client,{...params,previous,lock,lines:[{category:params.category,amount,eligible}],quantum:100});
    return {...result,eligiblePrice:eligible/100,category:params.category};
}

async function recordUse(client, {businessContext,kind,reference,customerId,quote,paid=false}) {
    if (!quote.discountAmount || quote.source==='catalog') return;
    const result = await client.query(`INSERT INTO promotion_uses
         (business_context,kind,reference,rule_id,customer_id,state,source_name,original_minor,discount_minor,offer,expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,CASE WHEN $2='order' THEN clock_timestamp()+interval '15 minutes' END)
         ON CONFLICT (business_context,kind,reference) WHERE state IN ('reserved','paid')
         DO UPDATE SET customer_id=EXCLUDED.customer_id, source_name=EXCLUDED.source_name,
             original_minor=EXCLUDED.original_minor, discount_minor=EXCLUDED.discount_minor,
             offer=EXCLUDED.offer, state=EXCLUDED.state, changed_at=now()
           WHERE promotion_uses.kind='booking' AND promotion_uses.state='reserved'
             AND promotion_uses.rule_id IS NOT DISTINCT FROM EXCLUDED.rule_id`,
        [businessContext,kind,String(reference),quote.ruleId,customerId || null,paid?'paid':'reserved',
            quote.sourceName,money(quote.originalPrice),money(quote.discountAmount),JSON.stringify(quote)]);
    if (!result.rowCount) fail('busy','Знижку вже зафіксовано. Оновіть замовлення.',409);
}

async function cancelBookingPromo(client,{row,businessContext}) {
    if (!row?.discount_code_id && !row?.extra_data?.promotion) return;
    await client.query(`UPDATE promotion_uses SET state='cancelled', changed_at=now()
        WHERE kind='booking' AND reference=$1 AND business_context=$2 AND state='reserved'`,
        [row.id,normalizeBusinessContext(businessContext || row.business_context)]);
}

// The package and the price snapshot describe the same booking as the top-level
// price. Only their totals are net of the offer. Preserve all component prices.
async function saveBookingQuote(client, row, context, quote) {
    const { sourceName, applicable, ...publicQuote } = quote;
    const patch = quote.discountAmount ? { promotion: publicQuote } : {};
    const { bookingPackage, priceSnapshot } = row.extra_data || {};
    // A discount never touches the travel fee of an agency that the price already holds.
    const finalPrice = Math.round((quote.finalPrice + travelFee(row)) * 100) / 100;
    if (bookingPackage && typeof bookingPackage === 'object' && !Array.isArray(bookingPackage)) {
        patch.bookingPackage = { ...bookingPackage, finalTotal: finalPrice };
    }
    if (priceSnapshot && typeof priceSnapshot === 'object' && !Array.isArray(priceSnapshot)) {
        patch.priceSnapshot = { ...priceSnapshot, finalPrice };
    }
    const { rows: [updated] } = await client.query(
        `UPDATE bookings SET price=$1, original_price=$2, discount_amount=$3, discount_code_id=$4,
            extra_data=(COALESCE(extra_data,'{}'::jsonb)-'promotion') || $5::jsonb
        WHERE id=$6 AND COALESCE(business_context,'event_genix')=$7 RETURNING *`,
        [finalPrice, quote.discountAmount ? quote.originalPrice : null, quote.discountAmount,
            quote.ruleId, JSON.stringify(patch), row.id, context]
    );
    if (!updated) fail('missing', 'Бронювання не знайдено.', 409);
    return { ...updated, promoCode: quote.code };
}

// The register and the manual ledger leave paid_amount alone. Their kopecks fit only a price kept to the kopeck.
async function hasOtherPayments(client, id) {
    const { rows: [row] } = await client.query(`SELECT ${paymentsMinorSql} > 0 AS received FROM bookings b WHERE b.id=$1`, [id]);
    return row?.received === true;
}

async function syncBookingPromo(client, {row,user,code,businessContext,originalPrice,eligiblePrice,category,customerId,expectedPrice}) {
    const previous=row?.extra_data?.promotion;
    if (code===undefined && !previous && !row?.discount_code_id) return row;
    if (!row?.id || row.linked_to) fail('linked','Знижка доступна лише для основної броні.');
    const context=normalizeBusinessContext(businessContext || row.business_context);
    const gross=originalPrice ?? previous?.originalPrice ?? row.original_price ?? withoutTravelFee(row).price;
    const requested=cleanCode(code ?? previous?.code);
    if (!requested && !customerId && !row.customer_id && !previous && !row.discount_code_id) return row;
    if (['paid','partial'].includes(row.payment_status) || Number(row.paid_amount)>0
        || (previous?.roundingPolicy===EXACT_POLICY && await hasOtherPayments(client,row.id))) {
        if (!previous) fail('paid','Оплату вже внесено. Застосувати нову знижку не можна.',409);
        // The edit path has already populated price with a freshly calculated gross.
        // Recover the immutable paid snapshot instead of running today's rules on it.
        const { rows:[held] } = await client.query(`SELECT customer_id,offer FROM promotion_uses
            WHERE business_context=$1 AND kind='booking' AND reference=$2 AND state IN ('reserved','paid') FOR UPDATE`,[context,row.id]);
        const original=held?.offer;
        if (!original || requested!==original.code || +gross!==+original.originalPrice
            || Number(customerId ?? row.customer_id ?? 0)!==Number(held.customer_id || 0)
            || group(category || row.category)!==group(original.category)
            || (eligiblePrice!=null && Number(eligiblePrice)!==Number(original.eligiblePrice))
            || row.status!=='confirmed') {
            fail('paid','Змінювати умови оплаченої броні не можна.',409);
        }
        return saveBookingQuote(client, row, context, original);
    }
    if (previous && row.status==='preliminary' && code===undefined && originalPrice==null) {
        // A status-only release must work even with a paused rule. A draft edit
        // with a fresh gross must refresh the quote before later confirmation.
        await cancelBookingPromo(client,{row,businessContext:context});
        return {...row,promoCode:previous.code};
    }
    if (code!==undefined || previous) checkApply(user);
    if (requested && row.certificate_id) fail('certificate','Сертифікат і промокод не поєднуються.');
    const customer=customerId ?? row.customer_id;
    const quote=await quoteBooking(client,{businessContext:context,code:requested,customerId:customer,bookingId:row.id,
        originalPrice:gross,eligiblePrice:eligiblePrice ?? (originalPrice==null ? previous?.eligiblePrice : gross),
        category:category || previous?.category || row.category},true,previous);
    if (expectedPrice != null && money(expectedPrice)!==money(quote.finalPrice)) fail('changed','Ціна змінилася. Перевірте підсумок ще раз.',409);
    if (!previous && !row.discount_code_id && !quote.discountAmount) return row;
    if (row.status!=='confirmed' || !quote.discountAmount || row.discount_code_id!==quote.ruleId) {
        await cancelBookingPromo(client,{row,businessContext:context});
    }
    if (row.status==='confirmed') {
        await recordUse(client,{businessContext:context,kind:'booking',reference:row.id,customerId:customer,quote,paid:row.payment_status==='paid'});
    }
    return saveBookingQuote(client, row, context, quote);
}

module.exports = { syncBookingPromo, cancelBookingPromo, checkApply, quoteBooking, recordUse, selectPromotion,
    loadSettings, percentBps, payableAfterPercent, activeUses, group, cleanCode, money, fail, todayKyiv };
