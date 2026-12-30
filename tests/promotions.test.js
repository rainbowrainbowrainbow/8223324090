'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {canUseAction,pageCapabilityDecision} = require('../middleware/auth');
const {quoteBooking,syncBookingPromo,cancelBookingPromo,payableAfterPercent,percentBps} = require('../services/promotions');
const {syncOffer} = require('../services/bookingPromotion');
const {tickets,allocate} = require('../services/payments/promotionQuote');

const leader={role:'senior_manager'};
const context='event_genix';
function mock(fields={}, loyalty=0, counts={}) {
    const rule={rule_id:7,code:'SVIATO10',value:10,type:'percent',category:'workshop',eligibility_mode:'code',is_active:true,...fields};
    return { query:async sql=>{
        if (sql.includes('FROM promotion_rules')) return {rows:[rule]};
        if (sql.includes('FROM customers')) return {rows:[{discount_percent:loyalty}]};
        if (sql.includes('promotion_settings')) return {rows:[{cap_percent:20}]};
        if (sql.includes('discount_usage')) return {rows:[counts]};
        throw new Error('Unexpected query: '+sql);
    }};
}
const input={businessContext:context,customerId:9,category:'workshop',originalPrice:4320,code:'SVIATO10'};
test('promos.manage, promos.report and promos.apply separate leadership, accountant, cashier and manager',()=>{
    for (const [role,manage,report,apply] of [
        ['senior_manager',true,true,true],['director',true,true,true],['accountant',false,true,false],
        ['manager',false,false,true],['reception',false,false,true],['animator',false,false,false]
    ]) {
        assert.equal(pageCapabilityDecision({role},'/promos').allowed,report,role);
        if (role==='accountant') {
            assert.equal(pageCapabilityDecision({role,page_denylist:['/center']},'/promos').allowed,true);
            assert.equal(pageCapabilityDecision({role,page_denylist:['/promos']},'/promos').allowed,false);
        }
        assert.equal(canUseAction({role},'promos.manage'),manage,role);
        assert.equal(canUseAction({role},'promos.report'),report,role);
        assert.equal(canUseAction({role},'promos.apply'),apply,role);
    }
    assert.equal(canUseAction({...leader,action_denylist:['promos.manage']},'promos.manage'),false);
});
test('one best price wins, including loyalty. The eligible subtotal sets the fixed-amount cap',async()=>{
    assert.equal((await quoteBooking(mock({},5),input)).finalPrice,3888);
    const better=await quoteBooking(mock({},15),input);
    assert.equal(better.finalPrice,3672);
    assert.equal(better.ruleId,null);
    const capped=await quoteBooking(mock({value:1500,type:'fixed'}),{...input,eligiblePrice:3000});
    assert.equal(capped.finalPrice,3720);
    assert.equal(capped.capped,true);
});
test('closed, exhausted and ineligible offers are rejected without a write',async()=>{
    for (const [fields,error,counts] of [[{ends:'2001-01-01'},'expired'],[{starts:'2099-01-01'},'early'],
        [{category:'party'},'category'],[{is_active:false},'paused'],[{per_customer:1},'used',{personal:1}],
        [{max_uses:2},'limit',{n:2}],[{min_order:4321},'minimum']]) {
        await assert.rejects(quoteBooking(mock(fields,0,counts),input),{code:'promo_'+error});
    }
});
test('the fiscal line split preserves an exact fixed discount. Concession tickets keep the original tariff',async()=>{
    const split=allocate([{amount:30000,original:10000,millis:3000,eligible:30000}],{applicable:[true],discountAmount:50});
    assert.equal(split.reduce((n,x)=>n+x.amount,0),25000);
    assert.ok(split.every(x=>x.unit*x.millis===x.amount*1000));
    const output=await tickets(mock({category:'tickets'}),input,{ticketLines:[
        {ticketTypeCode:'adult',unitPriceUah:300,quantity:2,subtotalUah:600},
        {ticketTypeCode:'discounted_child',unitPriceUah:200,quantity:1,subtotalUah:200}
    ]});
    assert.equal(output.quote.finalPrice,740);
    assert.equal(output.lines[1].unitPriceUah,200);
});
test('legacy booking with no promotion does not trigger new queries',async()=>{
    const row={id:'existing',price:500};
    assert.equal(await syncBookingPromo({}, {row}),row);
    await cancelBookingPromo({},{row});
});

test('a first code or loyalty discount cannot reprice a paid or partially paid booking', async () => {
    const db = { query: async () => assert.fail('No price lookup or ledger change after payment') };
    const product = { productId: 'mk', productCategory: 'masterclass' };
    for (const payment of [{ payment_status: 'paid' }, { payment_status: 'partial' }, { paid_amount: 100 }]) {
        const row = { id: 'A', status: 'confirmed', customer_id: 9, price: 1000, program_id: 'mk', ...payment };
        for (const promoCode of [input.code, '']) {
            await assert.rejects(syncOffer(db, row, leader,
                { promoCode, programBasePrice: 1000 }, product, context),
            { code: 'promo_paid', statusCode: 409 });
        }
        await syncOffer(db, row, leader, {}, product, context);
        assert.equal(row.price, 1000);
    }
});

test('a paid edit restores the original ledger offer without recalculating or discounting host and menu', async () => {
    const offer = await quoteBooking(mock(), { ...input, originalPrice: 2200, eligiblePrice: 1000 });
    const row = {
        id: 'P', status: 'confirmed', payment_status: 'paid', price: 2200, customer_id: 9,
        extra_data: {
            promotion: { code: input.code }, bookingPackage: { programBasePrice: 1000, extraHostSubtotal: 700,
                positionsSubtotal: 500, finalTotal: 2200 }, priceSnapshot: { price: 100, finalPrice: 2200 }
        }
    };
    const db = { query: async (sql, values) => {
        if (sql.includes('FROM promotion_uses')) return { rows: [{ customer_id: 9, offer }] };
        assert.match(sql, /UPDATE bookings SET/);
        const patch = JSON.parse(values[4]);
        assert.equal(patch.promotion.sourceName, undefined);
        assert.equal(patch.promotion.applicable, undefined);
        return { rows: [{ ...row, price: values[0], extra_data: patch }] };
    } };
    const options = { ...input, originalPrice: 2200, eligiblePrice: 1000, row };
    const saved = await syncBookingPromo(db, options);
    assert.equal(saved.price, 2100);
    assert.deepEqual(saved.extra_data.bookingPackage, { ...row.extra_data.bookingPackage, finalTotal: 2100 });
    assert.deepEqual(saved.extra_data.priceSnapshot, { price: 100, finalPrice: 2100 });
    for (const change of [{ code: '' }, { originalPrice: 2300 }, { eligiblePrice: 1100 }]) {
        await assert.rejects(syncBookingPromo(db, { ...options, ...change }), { code: 'promo_paid', status: 409 });
    }
});

test('editing an existing draft without resending a code refreshes its quote but holds no use', async () => {
    const row = {
        id: 'D', status: 'preliminary', price: 2200, program_id: 'mk',
        extra_data: {
            promotion: { code: input.code, originalPrice: 1700, eligiblePrice: 1000 },
            bookingPackage: { programBasePrice: 1500, extraHostSubtotal: 700, finalTotal: 2200 },
            priceSnapshot: { price: 100, finalPrice: 2200 }
        }
    };
    const db = { query: async (sql, values) => {
        if (sql.includes('FROM discount_codes') || sql.includes('UPDATE promotion_uses')) return { rows: [] };
        if (sql.includes('UPDATE bookings SET')) {
            return { rows: [{ ...row, price: values[0], extra_data: JSON.parse(values[4]) }] };
        }
        return mock({ value: 20 }).query(sql);
    } };
    const payload = { programBasePrice: 1500 };
    await syncOffer(db, row, leader, payload, { productId: 'mk', productCategory: 'masterclass' }, context);
    assert.equal(row.price, 1900);
    assert.equal(row.extra_data.promotion.originalPrice, 2200);
    assert.equal(row.extra_data.promotion.eligiblePrice, 1500);
    assert.equal(row.extra_data.bookingPackage.finalTotal, 1900);
    assert.equal(payload.extraData.priceSnapshot.finalPrice, 1900);
    assert.equal(payload.price, row.price);
});

// net-half-up-v1: the switch is a column that arrives with the exact money columns.
function exactMock(fields={}, {cap=20,on=true,loyalty=0,offer}={}) {
    const db = mock(fields, loyalty);
    return { query:async sql=>{
        if (sql.includes('promotion_settings')) return {rows:[{cap_percent:cap,exact_discounts:on,has_switch:true}]};
        if (sql.includes("extra_data->'promotion' AS offer")) return {rows:offer===undefined?[]:[{offer}]};
        if (sql.includes('FROM payment_orders')) return {rows:[{received:false}]};
        return db.query(sql);
    }};
}

test('an exact percentage rounds the sum to pay once, half a kopeck up', async () => {
    for (const [price, percent, pay, saved] of [
        [101, 10, 90.90, 10.10], [101, 12.5, 88.38, 12.62], [101, '12.50', 88.38, 12.62], [4320, 12.55, 3777.84, 542.16],
        [101.01, 12.5, 88.38, 12.63], [101.02, 12.5, 88.39, 12.63], [0.10, 5, 0.10, 0], [0.11, 5, 0.10, 0.01], [100, 10, 90, 10]
    ]) {
        const quote = await quoteBooking(exactMock({ value: percent }), { ...input, originalPrice: price });
        assert.equal(quote.finalPrice, pay, `${price} - ${percent}%`);
        assert.equal(quote.discountAmount, saved, `${price} - ${percent}%`);
        assert.equal(quote.roundingPolicy, saved ? 'net-half-up-v1' : undefined);
        assert.equal(Math.round(quote.finalPrice * 100) + Math.round(quote.discountAmount * 100), Math.round(price * 100));
    }
    // The product only: host and menu keep their price, the total is still rounded once.
    const party = await quoteBooking(exactMock({ value: 12.5 }), { ...input, originalPrice: 1201, eligiblePrice: 101 });
    assert.equal(party.finalPrice, 1188.38);
});

test('0% and 100% are exact rates, and the discount limit is a rate too', async () => {
    assert.equal(payableAfterPercent(10100, 10100, 0), 10100);
    assert.equal(payableAfterPercent(10100, 10100, 10000), 0);
    assert.equal(payableAfterPercent(214748364700, 214748364700, 1), 214726889864);
    const free = await quoteBooking(exactMock({ value: 0 }), { ...input, originalPrice: 101 });
    assert.deepEqual([free.finalPrice, free.source, free.code, free.ruleId], [101, 'none', '', null]);
    for (const [cap, percent, pay, capped] of [[20, 100, 80.80, true], [99, 100, 1.01, true], [20, 20, 80.80, false], [20, 20.01, 80.80, true]]) {
        const quote = await quoteBooking(exactMock({ value: percent }, { cap }), { ...input, originalPrice: 101 });
        assert.deepEqual([quote.finalPrice, quote.capped], [pay, capped], `${percent}% within ${cap}%`);
    }
    // A code equal to the limit follows the same single rounding and is not reported as limited.
    const edge = await quoteBooking(exactMock({ value: 20 }), { ...input, originalPrice: 101.03 });
    assert.deepEqual([edge.finalPrice, edge.capped], [80.82, false]);
});

test('a size or a price that is not a two-digit decimal is refused, never rounded', async () => {
    assert.deepEqual([12.5, '12.50', '12,55', 0, 100, '0,01'].map(percentBps), [1250, 1250, 1255, 0, 10000, 1]);
    for (const value of [12.555, '12,555', 100.01, 101, -1, -0.01, NaN, Infinity, '1e1', '', ' ', null, undefined, false, [10], {}]) {
        assert.throws(() => percentBps(value), { code: 'promo_value' }, String(value));
    }
    for (const originalPrice of [101.005, '88.375', -0.01, NaN, Infinity, 'abc']) {
        await assert.rejects(quoteBooking(exactMock({ value: 12.5 }), { ...input, originalPrice }), { code: 'promo_amount' }, String(originalPrice));
    }
    // Binary noise of an exact kopeck sum is not a third decimal.
    assert.equal((await quoteBooking(exactMock({ value: 10 }), { ...input, originalPrice: 0.1 + 0.2 })).originalPrice, 0.3);
});

test('without the switch a percentage is still rounded to whole hryvnias', async () => {
    for (const db of [mock({ value: 12.5 }), exactMock({ value: 12.5 }, { on: false })]) {
        const quote = await quoteBooking(db, { ...input, originalPrice: 101 });
        assert.deepEqual([quote.finalPrice, quote.discountAmount, quote.roundingPolicy], [88, 13, undefined]);
    }
    await assert.rejects(quoteBooking(mock({ value: 1 }), { ...input, originalPrice: 40 }), { code: 'promo_small' });
});

test('the switch leaves loyalty and fixed sums in whole hryvnias', async () => {
    const loyal = await quoteBooking(exactMock({ value: 1 }, { loyalty: 13 }), { ...input, originalPrice: 101 });
    assert.deepEqual([loyal.source, loyal.finalPrice, loyal.roundingPolicy], ['loyalty', 88, undefined]);
    const fixed = await quoteBooking(exactMock({ type: 'fixed', value: 15 }), { ...input, originalPrice: 101 });
    assert.deepEqual([fixed.source, fixed.finalPrice, fixed.roundingPolicy], ['code', 86, undefined]);
});

test('a saved booking keeps the rounding it was priced with, in its preview and in its save', async () => {
    const old = { code: input.code, source: 'code', originalPrice: 101, discountAmount: 13, finalPrice: 88 };
    const exact = { ...old, discountAmount: 12.62, finalPrice: 88.38, roundingPolicy: 'net-half-up-v1' };
    for (const [on, offer, pay] of [[true, old, 88], [false, exact, 88.38], [true, exact, 88.38], [false, old, 88], [true, null, 88.38], [false, null, 88]]) {
        const preview = await quoteBooking(exactMock({ value: 12.5 }, { on, offer }), { ...input, bookingId: 'B', originalPrice: 101 });
        assert.equal(preview.finalPrice, pay, JSON.stringify([on, offer]));
        const db = { query: async (sql, values) => {
            if (sql.includes('FROM discount_codes') || sql.includes('UPDATE promotion_uses')) return { rows: [] };
            if (sql.includes('INSERT INTO promotion_uses')) return { rowCount: 1 };
            if (sql.includes('UPDATE bookings SET')) return { rows: [{ id: 'B', price: values[0], extra_data: JSON.parse(values[4]) }] };
            return exactMock({ value: 12.5 }, { on }).query(sql);
        } };
        const row = { id: 'B', status: 'confirmed', price: 101, customer_id: 9, extra_data: offer ? { promotion: offer } : {} };
        const saved = await syncBookingPromo(db, { ...input, row, user: leader, originalPrice: 101, expectedPrice: preview.finalPrice });
        assert.equal(saved.price, pay, JSON.stringify([on, offer]));
        assert.equal(saved.extra_data.promotion.roundingPolicy, pay === 88 ? undefined : 'net-half-up-v1');
    }
    // Another code is a new discount, so today's switch decides.
    const other = await quoteBooking(exactMock({ value: 12.5 }, { offer: { ...old, code: 'OTHER' } }), { ...input, bookingId: 'B', originalPrice: 101 });
    assert.equal(other.finalPrice, 88.38);
});

test('money taken by the register keeps the code of an exact booking, as an ordinary payment does', async () => {
    const promotion = { code: input.code, source: 'code', category: 'workshop', originalPrice: 101, eligiblePrice: 101,
        discountAmount: 12.62, finalPrice: 88.38, roundingPolicy: 'net-half-up-v1' };
    const row = { id: 'R', status: 'confirmed', price: 101, paid_amount: 0, customer_id: 9, extra_data: { promotion } };
    const db = { query: async (sql, values) => {
        if (sql.includes('FROM payment_orders')) return { rows: [{ received: true }] };
        if (sql.includes('FROM promotion_uses')) return { rows: [{ customer_id: 9, offer: promotion }] };
        assert.match(sql, /UPDATE bookings SET/, 'the rules of today are not asked');
        return { rows: [{ ...row, price: values[0] }] };
    } };
    const save = change => syncBookingPromo(db, { ...input, originalPrice: 101, eligiblePrice: 101, row, user: leader, ...change });
    assert.equal((await save({})).price, 88.38);
    for (const change of [{ code: '' }, { code: 'OTHER' }, { originalPrice: 120 }]) {
        await assert.rejects(save(change), { code: 'promo_paid', status: 409 });
    }
});

test('the cashier charges the same kopecks as the booking form, line by line', async () => {
    for (const [price, quantity, pay] of [[101, 1, 88.38], [101, 3, 265.13], [4320, 1, 3780]]) {
        const db = exactMock({ value: 12.5, category: 'all' });
        const sale = await tickets(db, input, { ticketLines: [
            { ticketTypeCode: 'adult', unitPriceUah: price, quantity, subtotalUah: price * quantity }] });
        assert.equal(sale.quote.finalPrice, pay);
        assert.equal((await quoteBooking(db, { ...input, originalPrice: price * quantity })).finalPrice, pay);
        assert.equal(sale.lines.reduce((sum, line) => sum + Math.round(line.subtotalUah * 100), 0), Math.round(pay * 100));
        assert.equal(sale.lines.reduce((sum, line) => sum + line.quantity, 0), quantity);
        assert.ok(sale.lines.every(line => Math.round(line.unitPriceUah * 100) * line.quantity === Math.round(line.subtotalUah * 100)));
    }
});
