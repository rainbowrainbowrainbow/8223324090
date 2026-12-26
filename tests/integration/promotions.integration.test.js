'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const fs = require('node:fs');
const path = require('node:path');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { syncBookingPromo, quoteBooking, recordUse } = require('../../services/promotions');

// No real customers, business records or payment providers. All fixture objects
// live in a transaction-local schema and are discarded even on assertion failure.
test('promotion hold, confirmation, expiry and refund settlement in PostgreSQL', {
    skip: !process.env.TEST_DATABASE_URL
}, async () => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    assert.equal(target.isLocal,true);
    const client = new Client({ connectionString:target.url.toString(),ssl:false });
    await client.connect();
    try {
        await client.query(`
          BEGIN;
          CREATE SCHEMA promo_ledger_test;
          SET LOCAL search_path TO promo_ledger_test;
          CREATE TABLE bookings(id TEXT PRIMARY KEY, price INT, business_context TEXT, status TEXT,
              payment_status TEXT, paid_amount INT DEFAULT 0, original_price INT, discount_code_id INT, discount_amount INT, extra_data JSONB);
          CREATE TABLE payment_orders(id BIGINT PRIMARY KEY,status TEXT,payment_status TEXT,source_snapshot JSONB);
          CREATE TABLE payment_refunds(id BIGINT, payment_order_id BIGINT,amount_minor BIGINT,
              money_refund_status TEXT,fiscal_refund_status TEXT);
          CREATE TABLE discount_codes(id SERIAL PRIMARY KEY,code TEXT,name TEXT,type TEXT,value INT,category TEXT,
              is_active BOOLEAN,valid_from DATE,valid_until DATE,min_order INT,max_uses INT);
          CREATE TABLE discount_proposals(id SERIAL PRIMARY KEY);
          CREATE TABLE discount_usage(discount_code_id INT,customer_id INT);
          CREATE TABLE sales_discount_rules(business_context TEXT,code TEXT,name TEXT,
              rate_bps INT,is_active BOOLEAN,eligibility_mode TEXT);
        `);
        const sql=fs.readFileSync(path.join(__dirname,'../../db/migrations/514_promotion_rules.sql'),'utf8');
        await client.query(sql);
        await client.query(sql);
        const get=async query=>(await client.query(query)).rows[0];
        await client.query(`
          INSERT INTO discount_codes (code,name,type,value,category,is_active,min_order,max_uses)
               VALUES ('TEST10','Test','percent',10,'workshop',true,0,1);
          INSERT INTO bookings(id,price,business_context,status,payment_status)
               VALUES ('A',4320,'event_genix','confirmed','unpaid');
          INSERT INTO payment_orders VALUES(1,'draft','unpaid','{"promotion":{}}'),(2,'draft','unpaid','{"promotion":{}}');
        `);
        const row=await get("SELECT * FROM bookings WHERE id='A'");
        const options={code:'TEST10',businessContext:'event_genix',user:{role:'manager'},
            originalPrice:4320,category:'workshop',expectedPrice:3888};
        const quote=await quoteBooking(client,options);
        const last=()=>get('SELECT * FROM promotion_uses ORDER BY id DESC LIMIT 1');
        assert.equal(await last(),undefined);
        const active=await syncBookingPromo(client,{row,...options});
        assert.equal(active.price,3888);
        assert.equal((await last()).state,'reserved');
        await syncBookingPromo(client,{row:active,...options});
        assert.equal(Number((await get('SELECT count(*) FROM promotion_uses')).count),1);
        await assert.rejects(quoteBooking(client,options),{code:'promo_limit'});
        await client.query('UPDATE discount_codes SET is_active=false');
        const draft=await get("UPDATE bookings SET status='preliminary' RETURNING *");
        await syncBookingPromo(client,{row:draft,user:options.user});
        assert.equal((await last()).state,'cancelled');
        await client.query('UPDATE discount_codes SET is_active=true');

        // Edit a draft without a code field, then confirm without a payload.
        // The original 4320 UAH quote cannot replace the new 1500 + 700 UAH package.
        const edit = await get(`UPDATE bookings SET price=2200, extra_data=extra_data ||
            '{"partyId":"party-A","bookingPackage":{"programBasePrice":1500,"extraHostSubtotal":700,"finalTotal":2200},
              "priceSnapshot":{"price":100,"finalPrice":2200}}'::jsonb WHERE id='A' RETURNING *`);
        const revised = await syncBookingPromo(client, { row: edit, user: options.user,
            originalPrice: 2200, eligiblePrice: 1500, category: 'workshop' });
        assert.equal(revised.price, 2050);
        assert.equal(revised.extra_data.promotion.originalPrice, 2200);
        assert.equal((await last()).state, 'cancelled');
        const confirmed = await get("UPDATE bookings SET status='confirmed' WHERE id='A' RETURNING *");
        const repriced = await syncBookingPromo(client, { row: confirmed, user: options.user });
        assert.equal(repriced.price, 2050);
        assert.equal(repriced.extra_data.bookingPackage.finalTotal, 2050);
        assert.equal(repriced.extra_data.priceSnapshot.finalPrice, 2050);
        assert.equal((await last()).state, 'reserved');
        await client.query("UPDATE bookings SET payment_status='paid',paid_amount=2050 WHERE id='A'");
        assert.equal((await last()).state,'paid');
        await client.query("UPDATE bookings SET payment_status='partial',paid_amount=500 WHERE id='A'");
        assert.equal((await last()).state,'paid');
        await client.query("UPDATE bookings SET paid_amount=0 WHERE id='A'");
        const reversed = await get("UPDATE bookings SET payment_status='pending' WHERE id='A' RETURNING *");
        assert.equal((await last()).state,'reserved');
        await assert.rejects(quoteBooking(client,options),{code:'promo_limit'});
        const edited = await syncBookingPromo(client, { row: reversed, user: options.user });
        assert.equal(edited.price,2050);
        await client.query('SAVEPOINT before_cancel');
        await client.query("UPDATE bookings SET status='cancelled' WHERE id='A'");
        assert.equal((await last()).state,'cancelled');
        await quoteBooking(client,options);
        await client.query('ROLLBACK TO before_cancel');
        const removed = await syncBookingPromo(client, { row: edited, user: options.user, code: '' });
        assert.equal(removed.price, 2200);
        assert.equal(removed.discount_amount, 0);
        assert.equal(removed.extra_data.promotion, undefined);
        assert.equal(removed.extra_data.partyId, 'party-A');
        assert.deepEqual(removed.extra_data.bookingPackage, edit.extra_data.bookingPackage);
        assert.deepEqual(removed.extra_data.priceSnapshot, edit.extra_data.priceSnapshot);
        assert.equal((await last()).state, 'cancelled');
        const paid = await get("UPDATE bookings SET payment_status='paid' WHERE id='A' RETURNING *");
        await assert.rejects(syncBookingPromo(client, { row: paid, ...options }), { code: 'promo_paid' });
        assert.equal((await get("SELECT price FROM bookings WHERE id='A'")).price, 2200);

        await recordUse(client,{...options,reference:1,kind:'order',quote});
        await client.query("UPDATE payment_orders SET payment_status='confirmed' WHERE id=1");
        assert.equal((await last()).state,'paid');
        await client.query("INSERT INTO payment_refunds VALUES (1,1,50000,'refunded','returned')");
        assert.equal((await last()).state,'paid');
        await client.query("INSERT INTO payment_refunds VALUES (2,1,338800,'refunded','pending')");
        assert.equal((await last()).state,'paid');
        await client.query("UPDATE payment_refunds SET fiscal_refund_status='returned' WHERE id=2");
        assert.equal((await last()).state,'refunded');
        await recordUse(client,{...options,reference:2,kind:'order',quote});
        await client.query("UPDATE promotion_uses SET expires_at=now()-interval '1 minute' WHERE reference='2'");
        assert.equal((await quoteBooking(client,options)).finalPrice,3888);
        await assert.rejects(client.query("UPDATE payment_orders SET payment_status='confirmed' WHERE id=2"),/promo_hold_expired/);
    } finally {
        await client.query('ROLLBACK');
        await client.end();
    }
});
