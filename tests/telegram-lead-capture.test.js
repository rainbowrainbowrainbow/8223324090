'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const {
    captureTelegramLead,
    LEAD_EXTERNAL_ID_CONFLICT_TARGET,
} = require('../services/telegramLeadCapture');

const ROOT = path.join(__dirname, '..');

function normalizeSql(value) {
    return String(value).replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').trim().toLowerCase();
}

// Replays CREATE UNIQUE INDEX / DROP INDEX statements on `leads` in migration order.
function liveLeadUniqueIndexes() {
    const dir = path.join(ROOT, 'db', 'migrations');
    const files = fs.readdirSync(dir).filter(name => name.endsWith('.sql')).sort();
    const indexes = new Map();
    for (const file of files) {
        const sql = fs.readFileSync(path.join(dir, file), 'utf8').replace(/--[^\n]*/g, '');
        const statements = sql.split(';');
        for (const statement of statements) {
            const drop = statement.match(/drop\s+index\s+(?:if\s+exists\s+)?([a-z0-9_]+)/i);
            if (drop) indexes.delete(drop[1].toLowerCase());
            const create = statement.match(
                /create\s+unique\s+index\s+(?:if\s+not\s+exists\s+)?([a-z0-9_]+)\s+on\s+leads\s*\(([^)]*)\)\s*(where\s+[\s\S]*)?$/i
            );
            if (create) {
                indexes.set(create[1].toLowerCase(), {
                    columns: create[2].split(',').map(col => col.trim().toLowerCase()),
                    predicate: create[3] ? normalizeSql(create[3]) : null,
                    file,
                });
            }
        }
    }
    return [...indexes.values()];
}

function leadInsertConflictTargets() {
    const sources = [];
    for (const dir of ['routes', 'services']) {
        for (const name of fs.readdirSync(path.join(ROOT, dir))) {
            if (name.endsWith('.js')) sources.push(path.join(dir, name));
        }
    }
    const targets = [];
    for (const rel of sources) {
        const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        const pattern = /INSERT\s+INTO\s+leads\b[\s\S]*?`/g;
        let match;
        while ((match = pattern.exec(source))) {
            const conflict = match[0].match(/ON\s+CONFLICT\s*(\$\{[^}]+\}|\([^)]*\)(?:\s+WHERE\s+[^\n]*?)?)\s+DO\s/i);
            if (!conflict) continue;
            targets.push({ file: rel, raw: conflict[1] });
        }
    }
    return targets;
}

function parseConflictTarget(raw) {
    const text = raw.startsWith('${') ? LEAD_EXTERNAL_ID_CONFLICT_TARGET : raw;
    const parsed = text.match(/^\(([^)]*)\)\s*(where\s+[\s\S]*)?$/i);
    assert.ok(parsed, `Cannot parse ON CONFLICT target: ${raw}`);
    return {
        columns: parsed[1].split(',').map(col => col.trim().toLowerCase()),
        predicate: parsed[2] ? normalizeSql(parsed[2]) : null,
    };
}

test('every ON CONFLICT target of INSERT INTO leads matches a live unique index (X-02)', () => {
    const indexes = liveLeadUniqueIndexes();
    assert.ok(indexes.some(index => index.columns.join(',') === 'business_context,source_channel,external_id'),
        'migration 207 index must be present');
    assert.ok(!indexes.some(index => index.columns.join(',') === 'source_channel,external_id'),
        'legacy index without business_context is dropped by migration 207');

    const targets = leadInsertConflictTargets();
    assert.ok(targets.some(target => target.file === path.join('services', 'telegramLeadCapture.js')),
        'Telegram lead capture must be covered');
    for (const target of targets) {
        const parsed = parseConflictTarget(target.raw);
        const matchIndex = indexes.find(index =>
            index.columns.join(',') === parsed.columns.join(',')
            && (index.predicate === null || index.predicate === parsed.predicate));
        assert.ok(matchIndex, `${target.file}: ON CONFLICT ${target.raw} has no matching unique index on leads`);
    }
});

function fakeDb({ openLead = null, insertedRow = undefined } = {}) {
    const calls = [];
    return {
        calls,
        async query(sql, params) {
            calls.push({ sql: normalizeSql(sql), params });
            if (/^select id from leads/.test(normalizeSql(sql))) {
                return { rows: openLead ? [openLead] : [] };
            }
            if (/^update leads/.test(normalizeSql(sql))) return { rows: [], rowCount: 1 };
            if (/^insert into leads/.test(normalizeSql(sql))) {
                if (insertedRow === null) return { rows: [] };
                return { rows: [{ id: 501, business_context: params[0], client_name: params[1], telegram_id: params[2] }] };
            }
            throw new Error(`Unexpected SQL: ${sql}`);
        },
    };
}

function privateMessage(overrides = {}) {
    return {
        message_id: 7,
        chat: { id: 900001, type: 'private' },
        from: { id: 900001, first_name: 'Тест', last_name: 'Синтетичний' },
        text: 'Хочу свято',
        ...overrides,
    };
}

test('first Telegram contact creates a lead scoped to the business with the full conflict target', async () => {
    const db = fakeDb();
    const result = await captureTelegramLead(db, privateMessage(), { businessContext: 'event_genix' });

    assert.equal(result.status, 'created');
    assert.equal(result.lead.id, 501);
    const select = db.calls[0];
    assert.match(select.sql, /where business_context = \$1 and telegram_id = \$2/);
    assert.deepEqual(select.params.slice(0, 2), ['event_genix', '900001']);

    const insert = db.calls.find(call => call.sql.startsWith('insert into leads'));
    assert.ok(insert, 'lead is inserted');
    assert.match(insert.sql, /on conflict \(business_context, source_channel, external_id\) where external_id is not null do nothing/);
    assert.equal(insert.params[0], 'event_genix');
    assert.equal(insert.params[3], 'tg_900001');
});

test('repeat Telegram contact with an open lead appends the message instead of inserting', async () => {
    const db = fakeDb({ openLead: { id: 42 } });
    const result = await captureTelegramLead(db, privateMessage({ text: 'Ще питання' }), { businessContext: 'event_genix' });

    assert.equal(result.status, 'appended');
    assert.equal(result.lead.id, 42);
    assert.ok(!db.calls.some(call => call.sql.startsWith('insert into leads')));
    const update = db.calls.find(call => call.sql.startsWith('update leads'));
    assert.deepEqual(update.params, ['Ще питання', 42, 'event_genix']);
});

test('conflicting external id reports a duplicate without a second lead', async () => {
    const db = fakeDb({ insertedRow: null });
    const result = await captureTelegramLead(db, privateMessage(), { businessContext: 'event_genix' });
    assert.equal(result.status, 'duplicate');
});

test('commands, group chats and messages without a sender are ignored', async () => {
    const db = fakeDb();
    assert.equal((await captureTelegramLead(db, privateMessage({ text: '/start' }))).status, 'ignored');
    assert.equal((await captureTelegramLead(db, privateMessage({ chat: { id: 1, type: 'group' } }))).status, 'ignored');
    assert.equal((await captureTelegramLead(db, privateMessage({ from: {} }))).status, 'ignored');
    assert.equal(db.calls.length, 0);
});

test('routes/telegram.js delegates lead capture to the scoped service', () => {
    const source = fs.readFileSync(path.join(ROOT, 'routes', 'telegram.js'), 'utf8');
    assert.match(source, /captureTelegramLead\(pool, update\.message, \{ businessContext: DEFAULT_BUSINESS_CONTEXT \}\)/);
    assert.doesNotMatch(source, /ON CONFLICT \(source_channel, external_id\)/);
});
