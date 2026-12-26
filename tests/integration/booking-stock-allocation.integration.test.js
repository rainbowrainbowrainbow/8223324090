'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Client } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');

test('booking stock movements use only actual allocations in the same transaction', {
    skip: !process.env.TEST_DATABASE_URL
}, async () => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    assert.equal(target.isLocal, true);
    const db = new Client({ connectionString: target.url.toString(), ssl: false });
    await db.connect();
    try {
        await db.query('BEGIN');
        // A private, rolled-back schema also exercises a second migration pass.
        await db.query(`
            CREATE SCHEMA booking_stock_test;
            SET LOCAL search_path TO booking_stock_test;
            CREATE TABLE bookings (id text PRIMARY KEY, business_context text DEFAULT 'event_genix',
                status text DEFAULT 'confirmed', program_id text DEFAULT 'A', linked_to text);
            CREATE TABLE products (id text PRIMARY KEY, business_context text);
            CREATE TABLE product_stock_requirements (product_id text, stock_id integer, quantity integer);
            CREATE TABLE warehouse_stock (id integer PRIMARY KEY, quantity integer, is_active boolean,
                location_id integer, business_context text, updated_by text, updated_at timestamp);
            CREATE TABLE warehouse_history (stock_id integer, change integer, reason text, created_by text, business_context text);
            CREATE TABLE warehouse_stock_movements (warehouse_stock_id integer, movement_type text,
                from_location_id integer, to_location_id integer, quantity integer, reason text, created_by text, business_context text);
            INSERT INTO products VALUES ('A','event_genix'),('B','event_genix');
            INSERT INTO warehouse_stock VALUES
                (1,2,true,7,'event_genix'), (2,6,true,7,'event_genix'), (3,9,false,7,'event_genix'), (4,8,true,7,'other');
            INSERT INTO product_stock_requirements VALUES ('A',1,5),('A',3,1),('A',4,1),('B',2,3);
            INSERT INTO bookings(id) VALUES ('legacy');
        `);
        const sql = readFileSync(join(__dirname, '../../db/migrations/513_booking_stock_allocation.sql'), 'utf8');
        await db.query(sql);
        const check = async (quantities, moves) => {
            const stocks = (await db.query('SELECT quantity FROM warehouse_stock ORDER BY id')).rows;
            assert.deepEqual(stocks.map(row => row.quantity), quantities);
            const ledger = (await db.query('SELECT change FROM warehouse_history ORDER BY ctid')).rows;
            assert.deepEqual(ledger.map(row => row.change), moves);
            const movements = (await db.query('SELECT quantity FROM warehouse_stock_movements ORDER BY ctid')).rows;
            assert.deepEqual(movements.map(row => row.quantity), moves.map(Math.abs));
        };
        await db.query(`
            UPDATE bookings SET status='cancelled' WHERE id='legacy';
            INSERT INTO bookings(id,business_context,stock_allocation) VALUES ('other','other','true');
            INSERT INTO bookings(id,linked_to,stock_allocation) VALUES ('technical','root','true');
            INSERT INTO bookings(id,status,stock_allocation) VALUES ('root','preliminary','true');
            INSERT INTO bookings(id,stock_allocation) VALUES ('qa',NULL),('restored','{}');
        `);
        await check([2, 6, 9, 8], []);
        await db.query("UPDATE bookings SET status='confirmed' WHERE id='root'");
        await db.query(sql);
        await db.query("UPDATE bookings SET status='confirmed' WHERE id='root'");
        await check([0, 6, 9, 8], [-2]);
        await db.query(`
            INSERT INTO bookings(id,stock_allocation) VALUES ('empty','true');
            UPDATE bookings SET status='cancelled' WHERE id='empty';
            DELETE FROM product_stock_requirements WHERE product_id='A';
            SAVEPOINT before_edit;
            UPDATE bookings SET program_id='B' WHERE id='root';
        `);
        await check([2, 3, 9, 8], [-2, 2, -3]);
        await db.query('ROLLBACK TO before_edit');
        await check([0, 6, 9, 8], [-2]);
        await db.query(`
            UPDATE bookings SET program_id='B' WHERE id='root';
            UPDATE bookings SET status='preliminary' WHERE id='root';
            UPDATE bookings SET status='confirmed' WHERE id='root';
            UPDATE bookings SET status='cancelled' WHERE id='root';
            UPDATE bookings SET status='cancelled' WHERE id='root';
        `);
        await check([2, 6, 9, 8], [-2, 2, -3, 3, -3, 3]);
    } finally {
        await db.query('ROLLBACK');
        await db.end();
    }
});
