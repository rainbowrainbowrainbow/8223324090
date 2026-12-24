'use strict';

// Lead contact fields arrive from public forms. These tests pin the two places
// where they are turned into markup: the "hot leads" block on /center and the
// Telegram notifications sent with parse_mode HTML.
require('./helpers/forbid-real-db');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const repoRoot = path.resolve(__dirname, '..');
const centerPageSource = fs.readFileSync(path.join(repoRoot, 'js', 'center-page.js'), 'utf8');
const schedulerSource = fs.readFileSync(path.join(repoRoot, 'services', 'scheduler.js'), 'utf8');

function sliceSource(source, startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    const end = source.indexOf(endMarker, start);
    assert.ok(start >= 0 && end > start, `source between "${startMarker}" and "${endMarker}" exists`);
    return source.slice(start, end);
}

function loadHotLeadCardHtml() {
    const context = vm.createContext({});
    vm.runInContext([
        sliceSource(centerPageSource, 'function escapeHtml(str)', 'function formatDateShort'),
        sliceSource(centerPageSource, 'function centerPlural(', 'function timeAgo('),
        sliceSource(centerPageSource, 'function hotLeadWaitingText(', 'async function loadHotLeads()'),
        'this.hotLeadCardHtml = hotLeadCardHtml;'
    ].join('\n'), context);
    return context.hotLeadCardHtml;
}

function renderCard(lead) {
    const html = loadHotLeadCardHtml()(lead);
    const dom = new JSDOM(`<!doctype html><html><body><div id="list">${html}</div></body></html>`);
    return { html, list: dom.window.document.getElementById('list') };
}

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function loadLeadNotifier({ managers = [{ telegram_chat_id: 111 }], sends = [] } = {}) {
    delete require.cache[require.resolve('../services/leadNotifier')];
    installMock('../db', { pool: { query: async () => ({ rows: managers }) } });
    installMock('../services/telegram', {
        sendTelegramMessage: async (chatId, text, options) => {
            sends.push({ chatId, text, options });
            return { ok: true };
        }
    });
    return require('../services/leadNotifier');
}

const baseLead = {
    id: 7,
    client_name: 'Олена',
    program_name: 'Квест',
    children_count: 8,
    created_at: '2026-12-08T10:00:00Z',
    hours_waiting: 26.4
};

test('hot lead card does not turn a phone value with a tag into markup', () => {
    const { html, list } = renderCard({
        ...baseLead,
        phone: '"><img src=x onerror=alert(1)><a href="'
    });

    assert.equal(list.querySelectorAll('img').length, 0);
    assert.equal(list.querySelectorAll('[onerror]').length, 0);
    assert.ok(!html.includes('<img'), 'raw tag from the phone must not reach the markup');
    assert.ok(!html.includes('onerror'), 'handler text from the phone must not reach the markup');

    const links = list.querySelectorAll('a');
    assert.equal(links.length, 1);
    assert.match(links[0].getAttribute('href'), /^tel:\+?\d*$/);
    assert.deepEqual(
        Array.from(links[0].attributes, attribute => attribute.name).sort(),
        ['aria-label', 'class', 'href', 'title']
    );
});

test('hot lead card keeps a normal phone callable and drops an empty one', () => {
    const withPhone = renderCard({ ...baseLead, phone: '+38 (067) 123-45-67' });
    assert.equal(withPhone.list.querySelector('a').getAttribute('href'), 'tel:+380671234567');

    assert.equal(renderCard({ ...baseLead, phone: null }).list.querySelectorAll('a').length, 0);
    assert.equal(renderCard({ ...baseLead, phone: 'call me' }).list.querySelectorAll('a').length, 0);
});

test('hot lead card coerces ids and counters and escapes text fields', () => {
    const { html, list } = renderCard({
        ...baseLead,
        id: '7); alert(1); //',
        client_name: '<script>alert(1)</script>',
        program_name: '<b onmouseover=alert(1)>Квест</b>',
        children_count: '8<img src=x onerror=alert(1)>',
        hours_waiting: '<svg onload=alert(1)>',
        phone: '+380671234567'
    });

    assert.equal(list.querySelectorAll('script, img, svg, b').length, 0);
    assert.ok(!html.includes('alert(1);'), 'id payload must not reach inline handlers');

    const card = list.querySelector('.hot-lead-card');
    assert.equal(card.getAttribute('data-id'), '0');
    const handlers = Array.from(list.querySelectorAll('button'), button => button.getAttribute('onclick'));
    assert.deepEqual(handlers, ["updateLeadStatus(0, 'contacted')", 'closeHotLeadAsLost(0)']);
    assert.equal(list.querySelector('strong').textContent, '<script>alert(1)</script>');
    assert.ok(list.querySelector('.hot-lead-meta').textContent.includes('Без відповіді менше години'));
});

test('hot lead card keeps a numeric id in the status buttons', () => {
    const { list } = renderCard({ ...baseLead, id: '42', phone: '+380671234567' });

    assert.equal(list.querySelector('.hot-lead-card').getAttribute('data-id'), '42');
    assert.equal(list.querySelector('button').getAttribute('onclick'), "updateLeadStatus(42, 'contacted')");
    assert.ok(list.querySelector('.hot-lead-info').textContent.includes('8 дітей'));
    assert.ok(list.querySelector('.hot-lead-meta').textContent.includes('Без відповіді 26 годин'));
});

test('hot leads loader renders cards only through the escaping helper', () => {
    const loader = sliceSource(centerPageSource, 'async function loadHotLeads()', 'async function updateLeadStatus');

    assert.match(loader, /data\.leads\.map\(hotLeadCardHtml\)/);
    assert.ok(!centerPageSource.includes('href="tel:${l.phone}"'));
});

test('new lead notification escapes HTML in every lead field', async () => {
    const sends = [];
    const { notifyNewLead, buildNewLeadText } = loadLeadNotifier({ sends });
    const lead = {
        source_channel: 'landing<x>',
        client_name: 'Іван <Jump Park> & Co',
        phone: '<b>+380</b>',
        instagram: 'ivan<i>',
        notes: 'Парк: <Jump & Fly>'
    };

    const text = buildNewLeadText(lead);
    assert.ok(text.includes('👤 <b>Іван &lt;Jump Park&gt; &amp; Co</b>'));
    assert.ok(text.includes('📞 &lt;b&gt;+380&lt;/b&gt;'));
    assert.ok(text.includes('📸 @ivan&lt;i&gt;'));
    assert.ok(text.includes('💬 Парк: &lt;Jump &amp; Fly&gt;'));
    assert.ok(text.includes('[Інше]') && !text.includes('landing&lt;x&gt;'));
    assert.deepEqual(text.match(/<\/?[a-z]+/gi), ['<b', '</b', '<b', '</b', '<a', '</a']);

    await notifyNewLead(lead);
    assert.equal(sends.length, 1);
    assert.equal(sends[0].chatId, 111);
    assert.equal(sends[0].text, text);
    assert.equal(sends[0].options.parse_mode, 'HTML');
});

test('new lead notification keeps plain fields and known source labels readable', () => {
    const { buildNewLeadText } = loadLeadNotifier();

    const text = buildNewLeadText({ source_channel: 'telegram', client_name: 'Олена', phone: '+380671234567' });
    assert.ok(text.includes('[Telegram]'));
    assert.ok(text.includes('👤 <b>Олена</b>\n📞 +380671234567'));
    assert.ok(buildNewLeadText({}).includes('👤 <b>Без імені</b>'));
});

test('landing lead notification names the landing and carries park, contact method and source', () => {
    const { buildNewLeadText } = loadLeadNotifier();

    const text = buildNewLeadText({
        source_channel: 'landing',
        source: 'landing',
        client_name: 'Олена',
        phone: '+380671234567',
        notes: 'Пакет: Автоматизація парку · Парк: Fixture Park · Зв\'язок: Telegram · Джерело: utm-fixture'
    });
    assert.ok(text.startsWith('🔥 <b>Новий лід</b> [Форма на сайті]'));
    assert.ok(text.includes('💬 Пакет: Автоматизація парку · Парк: Fixture Park · Зв\'язок: Telegram · Джерело: utm-fixture'));
    assert.ok(!text.includes('📥 ?'));
    assert.ok(buildNewLeadText({ source_channel: 'bnderoga' }).includes('[Бендерога]'));
    assert.ok(buildNewLeadText({}).includes('[Не вказано]'));
});

test('hot leads alert escapes lead and program names', () => {
    const { buildHotLeadsAlertText } = loadLeadNotifier();
    const rows = [
        { client_name: 'Іван <Jump Park>', program_name: 'Квест & <шоу>' },
        { client_name: null, program_name: null },
        ...Array.from({ length: 5 }, (_, index) => ({ client_name: `Лід ${index}` }))
    ];

    const text = buildHotLeadsAlertText(rows);
    assert.ok(text.startsWith('🔥 <b>Гарячі ліди: 7</b>\n'));
    assert.ok(text.includes('• Іван &lt;Jump Park&gt; — Квест &amp; &lt;шоу&gt;'));
    assert.ok(text.includes('• Без імені'));
    assert.ok(text.endsWith('... та ще 2'));
    assert.deepEqual(text.match(/<\/?[a-z]+/gi), ['<b', '</b']);
});

test('scheduler builds the hot leads alert through the escaping builder', () => {
    const job = sliceSource(schedulerSource, 'async function checkHotLeads()', 'async function claimDueScheduledChatMessages');

    assert.match(schedulerSource, /const \{ buildHotLeadsAlertText \} = require\('\.\/leadNotifier'\);/);
    assert.match(job, /const text = buildHotLeadsAlertText\(hotLeads\.rows\);/);
    assert.ok(!job.includes('${l.client_name}'));
});
