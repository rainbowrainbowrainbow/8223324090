'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {canUseAction,pageCapabilityDecision} = require('../middleware/auth');
const {quoteBooking,syncBookingPromo,cancelBookingPromo} = require('../services/promotions');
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
