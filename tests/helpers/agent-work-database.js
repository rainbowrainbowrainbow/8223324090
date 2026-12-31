'use strict';

// A small company for the tests of AI agents that need PostgreSQL but not the app: nobody else takes runs from the queue.
// Every name and every number is invented.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');

const MODULES = ['chat', 'training', 'timeline', 'hr', 'tasks', 'dashboard', 'warehouse', 'afisha'];
const PEOPLE = Object.freeze({
    director: 'director', manager: 'manager', otherManager: 'manager', accountant: 'accountant', artDirector: 'art_director', waiter: 'waiter', animator: 'animator', technician: 'maintenance'
});

async function createAgentWorkDatabase() {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    assert.equal(target.isLocal, true);
    process.env.JWT_SECRET ||= crypto.randomBytes(48).toString('base64url');
    const db = new Pool({ connectionString: target.url.toString() });
    const suffix = crypto.randomBytes(6).toString('hex');
    const one = async (sql, values) => (await db.query(sql, values)).rows[0];

    const org = await one("INSERT INTO organizations (slug, name) VALUES ($1, 'Synthetic agents QA') RETURNING id", [`agents-${suffix}`]);
    const business = (key, label, modules) => one(
        `INSERT INTO businesses (organization_id, context_key, label, short_label, access_mode, modules) VALUES ($1, $2, $3, $3, 'membership', $4::jsonb) RETURNING id`,
        [org.id, key, label, JSON.stringify(modules)]);
    const park = await business('event_genix', 'Synthetic Park', MODULES);
    const dar = await business('dar', 'Synthetic other', MODULES);

    const addPerson = async (key, role, places = [park]) => {
        const contexts = places.map(place => (place === park ? 'event_genix' : 'dar'));
        const row = await one(
            `INSERT INTO users (username, password_hash, role, name, business_contexts, default_business_context) VALUES ($1, 'x', $2, $3, $4, $5) RETURNING id, username, name, role`,
            [`agents.${key}.${suffix}`, role, `Synthetic ${key}`, contexts, contexts[0]]);
        await db.query("INSERT INTO organization_memberships (organization_id, user_id, role) VALUES ($1, $2, 'member')", [org.id, row.id]);
        for (const [index, place] of places.entries()) {
            await db.query('INSERT INTO business_memberships (organization_id, business_id, user_id, role, is_default) VALUES ($1, $2, $3, $4, $5)', [org.id, place.id, row.id, role, index === 0]);
        }
        return { ...row, key };
    };
    const people = {};
    for (const [key, role] of Object.entries(PEOPLE)) people[key] = await addPerson(key, role);
    people.foreignDirector = await addPerson('foreignDirector', 'director', [dar]);
    people.bothDirector = await addPerson('bothDirector', 'director', [park, dar]);

    const setRole = (person, role, place = park) => db.query('UPDATE business_memberships SET role = $3 WHERE user_id = $1 AND business_id = $2', [person.id, place.id, role]);
    /** One department: its manager may give tasks to these people and close them. */
    const oneDepartment = async (...members) => {
        for (const person of members) {
            const staff = await one(`INSERT INTO staff (name, department, position, is_active, company_structure_node_id) VALUES ($1, 'other', 'Synthetic', true, $2) RETURNING id`, [person.name, `node-${members[0].id}`]);
            await db.query('INSERT INTO employee_profiles (user_id, staff_id, full_name, is_active) VALUES ($1, $2, $3, true)', [person.id, staff.id, person.name]);
        }
    };
    let number = 0;
    /** `open` = a chat of the whole team, like «#команда»; any other one is read only by its members. */
    const addChat = async (members, name = 'Synthetic chat', { open = false } = {}) => {
        const channel = await one("INSERT INTO chat_channels (slug, name, is_default, type) VALUES ($1, $2, $3, 'general') RETURNING id, name", [`agents-${suffix}-${++number}`, name, open]);
        for (const person of members) await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [channel.id, person.id]);
        return channel;
    };
    const say = async (person, channel, content) => {
        const { inChatTransaction, nextChatSeq } = require('../../services/chatSeq');
        return inChatTransaction(db, async client => (await client.query(
            'INSERT INTO chat_messages (channel_id, user_id, seq, content) VALUES ($1, $2, $3, $4) RETURNING *', [channel.id, person.id, await nextChatSeq(client, channel.id), content])).rows[0]);
    };
    const addTask = async (owner, { title = `Synthetic task ${++number}`, author = owner, context = 'event_genix', visibility = 'team', description = null, date = null, priority = 'normal' } = {}) => one(
        `INSERT INTO tasks (title, description, status, business_context, owner_user_id, created_by, created_by_user_id, visibility, date, priority, category, task_mode)
         VALUES ($1, $2, 'todo', $3, $4, $5, $6, $7, $8, $9, 'operational', 'work') RETURNING *`,
        [title, description, context, owner?.id || null, author?.username || null, author?.id || null, visibility, date, priority]);
    const addStock = (name, quantity, { unit = 'пар', context = 'event_genix' } = {}) => one(
        'INSERT INTO warehouse_stock (name, quantity, unit, business_context) VALUES ($1, $2, $3, $4) RETURNING *', [name, quantity, unit, context]);
    const addPurchase = async (stock, quantity, { status = 'approved', plannedDate = null } = {}) => {
        const list = await one("INSERT INTO procurement_lists (title, status, planned_date) VALUES ('Synthetic purchase', $1, $2) RETURNING id", [status, plannedDate]);
        return one('INSERT INTO procurement_items (list_id, warehouse_stock_id, name, quantity, unit) VALUES ($1, $2, $3, $4, $5) RETURNING *', [list.id, stock.id, stock.name, quantity, stock.unit]);
    };
    const close = async () => { await db.end(); await require('../../db').pool.end(); };
    return { db, one, org, park, dar, people, suffix, addPerson, setRole, oneDepartment, addChat, say, addTask, addStock, addPurchase, close };
}

module.exports = { createAgentWorkDatabase };
