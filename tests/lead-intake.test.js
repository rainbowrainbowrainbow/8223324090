'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function sliceBetween(source, start, end) {
    const from = source.indexOf(start);
    assert.ok(from >= 0, `missing ${start}`);
    const to = source.indexOf(end, from + start.length);
    assert.ok(to > from, `missing ${end}`);
    return source.slice(from, to);
}

test('inbound lead logs carry only the lead id and the source (X-13)', () => {
    const leads = read('routes/leads.js');
    const telegram = read('routes/telegram.js');
    const notifier = read('services/leadNotifier.js');
    const inbound = [
        sliceBetween(leads, 'async function handleUniversalWebhook', 'async function handleMaysternyaBookingWebhook'),
        sliceBetween(leads, "router.post('/landing'", "router.post('/webhook/universal'"),
        sliceBetween(telegram, 'async function handleLeadCapture', '\nmodule.exports'),
        notifier,
    ];
    const personal = /log\.(info|warn|error|debug)\([^;]*(client_name|clientName|\.phone|sender\?\.name|first_name|senderId|\.telegram_chat_id)/;
    for (const block of inbound) {
        for (const line of block.split('\n').filter(text => /log\.(info|warn|error|debug)\(/.test(text))) {
            assert.doesNotMatch(line, personal, `personal data in log: ${line.trim()}`);
        }
    }
    assert.match(telegram, /log\.info\(`New lead #\$\{lead\.id\} via telegram`\)/);
});

test('legacy Meta and Viber lead webhooks are removed; Omni owns these channels (L-18)', () => {
    const leads = read('routes/leads.js');
    assert.doesNotMatch(leads, /router\.(get|post)\('\/webhook\/(facebook|instagram|viber)'/);
    assert.doesNotMatch(leads, /FB_VERIFY_TOKEN|FB_PAGE_ACCESS_TOKEN|VIBER_AUTH_TOKEN|createLeadFromWebhook/);
    assert.doesNotMatch(leads, /function publicBusinessContext/);
    assert.match(leads, /router\.post\('\/webhook\/universal'/);
});

test('Omni keeps its own Meta and Viber webhooks registered (L-18)', () => {
    const router = require('../routes/omnichannel');
    const registered = new Set(router.stack
        .filter(layer => layer.route)
        .flatMap(layer => Object.keys(layer.route.methods).map(method => `${method.toUpperCase()} ${layer.route.path}`)));
    for (const route of ['GET /webhook/meta', 'POST /webhook/meta', 'POST /webhook/viber']) {
        assert.ok(registered.has(route), `${route} stays in routes/omnichannel.js`);
    }
    const boundary = read('config/authBoundary.js');
    assert.match(boundary, /path: '\/omni\/webhook\/meta'/);
    assert.match(boundary, /path: '\/omni\/webhook\/viber'/);
});

test('product request notification names the request and escapes contact fields (L-19)', () => {
    const notifierPath = require.resolve('../services/leadNotifier');
    const dbPath = require.resolve('../db');
    const telegramPath = require.resolve('../services/telegram');
    const saved = [notifierPath, dbPath, telegramPath].map(id => [id, require.cache[id]]);
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { pool: { query: async () => ({ rows: [] }) } } };
    require.cache[telegramPath] = { id: telegramPath, filename: telegramPath, loaded: true, exports: { sendTelegramMessage: async () => ({}) } };
    delete require.cache[notifierPath];
    try {
        const { buildProductRequestText } = require('../services/leadNotifier');
        const text = buildProductRequestText({
            id: 12,
            client_name: 'Парк <b>Тест</b>',
            phone: '+380000000001',
            notes: 'Пакет: Базовий · Парк: <i>Fixture</i>',
        });
        assert.match(text, /^<b>Запит на продукт<\/b> №12/);
        assert.match(text, /Парк &lt;b&gt;Тест&lt;\/b&gt;/);
        assert.match(text, /Телефон: \+380000000001/);
        assert.match(text, /Парк: &lt;i&gt;Fixture&lt;\/i&gt;/);
        assert.doesNotMatch(text, /Новий лід|\/leads/);
    } finally {
        for (const [id, entry] of saved) {
            if (entry) require.cache[id] = entry;
            else delete require.cache[id];
        }
    }
});

test('product request migration is additive and standalone (L-19)', () => {
    const dir = path.join(ROOT, 'db', 'migrations');
    const file = fs.readdirSync(dir).find(name => /^\d+_product_requests\.sql$/.test(name));
    assert.ok(file, 'product_requests migration exists');
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.match(sql, /^-- MIGRATION_KIND: schema/m);
    assert.match(sql, /^-- SAFETY: /m);
    assert.match(sql, /^-- ROLLBACK: /m);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS product_requests/);
    assert.doesNotMatch(sql.replace(/--[^\n]*/g, ''), /\b(UPDATE|DELETE|DROP|ALTER TABLE leads|INSERT INTO)\b/i);
    assert.doesNotMatch(sql.replace(/--[^\n]*/g, ''), /REFERENCES\s+leads/i, 'no link to the sales funnel');
});
