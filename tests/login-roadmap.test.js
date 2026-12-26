'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const INDEX_HTML = read('index.html').replace(/<script[\s\S]*?<\/script>/g, '');
const ORDER = ['.login-gear-icon path', '.login-brand h1', '.login-footer'];

function loginPage(t) {
    const dom = new JSDOM(INDEX_HTML, { url: 'http://localhost/', runScripts: 'outside-only' });
    const { window } = dom;
    const { document } = window;
    t.after(() => window.close());
    document.getElementById('loginScreen').classList.remove('hidden');
    const marker = document.createElement('script');
    marker.setAttribute('src', 'js/login-secret.js?v=1.2.3');
    document.body.appendChild(marker);
    const loaded = [];
    const network = { online: true };
    const append = document.head.appendChild.bind(document.head);
    document.head.appendChild = node => {
        const address = node.getAttribute('src') || node.getAttribute('href');
        loaded.push(address);
        if (!network.online) {
            queueMicrotask(() => node.onerror());
            return node;
        }
        // The small data file arrives last: the view must still wait for it.
        setTimeout(() => {
            if (node.tagName === 'SCRIPT') window.eval(read(address.split('?')[0]));
            else append(node);
            node.onload();
        }, address.includes('roadmap-data') ? 40 : 0);
        return node;
    };
    window.eval(read('js/login-secret.js'));
    const press = (selector, options = {}) => {
        const target = document.querySelector(selector);
        assert.ok(target, `${selector} is on the login screen`);
        target.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, button: 0, ...options }));
    };
    const overlay = () => document.getElementById('roadmap');
    return { window, document, loaded, network, press, overlay };
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function openRoadmap(page) {
    ORDER.forEach(selector => page.press(selector));
    await wait(260);
    assert.ok(page.overlay(), 'roadmap is open');
}

test('three presses in order load and open the roadmap once', async t => {
    const page = loginPage(t);
    page.press(ORDER[0]);
    page.press(ORDER[1]);
    assert.deepEqual(page.loaded, [], 'nothing is requested before the last press');
    page.press(ORDER[2]);
    await wait(230);
    assert.deepEqual(page.loaded.sort(), [
        'css/roadmap.css?v=1.2.3', 'js/roadmap-data.js?v=1.2.3', 'js/roadmap.js?v=1.2.3'
    ]);
    assert.equal(page.overlay().getAttribute('role'), 'dialog');
    assert.equal(page.overlay().getAttribute('aria-modal'), 'true');
    assert.equal(page.document.activeElement.id, 'rmTitle');
    assert.equal(page.document.getElementById('loginScreen').inert, true);
});

test('wrong order, a wrong press and a second mouse button do not open it', async t => {
    const page = loginPage(t);
    [ORDER[1], ORDER[0], ORDER[2]].forEach(selector => page.press(selector));
    [ORDER[0], ORDER[1], '#username', ORDER[2]].forEach(selector => page.press(selector));
    page.press(ORDER[0]);
    page.press(ORDER[1]);
    page.press(ORDER[2], { button: 2 });
    page.press('.login-tagline, .tagline');
    await wait(230);
    assert.equal(page.overlay(), null);
    assert.deepEqual(page.loaded, []);
});

test('a pause of a few seconds resets the sequence', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const page = loginPage(t);
    page.window.setTimeout = setTimeout;
    page.window.clearTimeout = clearTimeout;
    page.press(ORDER[0]);
    page.press(ORDER[1]);
    t.mock.timers.tick(4001);
    page.press(ORDER[2]);
    t.mock.timers.tick(1000);
    assert.deepEqual(page.loaded, []);
});

test('a failed load leaves the page alone and the same presses work again', async t => {
    const page = loginPage(t);
    page.network.online = false;
    ORDER.forEach(selector => page.press(selector));
    await wait(230);
    assert.equal(page.overlay(), null);
    page.network.online = true;
    await openRoadmap(page);
});

test('login fields and submit are untouched by the presses', async t => {
    const page = loginPage(t);
    const form = page.document.getElementById('loginForm');
    let submitted = 0;
    form.addEventListener('submit', event => {
        assert.equal(event.defaultPrevented, false);
        event.preventDefault();
        submitted += 1;
    });
    page.document.getElementById('username').value = 'demo';
    page.document.getElementById('password').value = 'demo';
    page.press(ORDER[0]);
    page.press('.btn-login');
    page.document.querySelector('.btn-login').click();
    assert.equal(submitted, 1);
    assert.equal(page.document.getElementById('username').value, 'demo');
});

test('Escape, the close button and browser Back close it and return focus', async t => {
    const page = loginPage(t);
    const { document, window } = page;
    const username = document.getElementById('username');
    const ways = [
        () => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
        () => document.querySelector('.rm-close').click(),
        () => window.history.back()
    ];
    for (const closeIt of ways) {
        username.focus();
        await openRoadmap(page);
        closeIt();
        await wait(60);
        assert.equal(page.overlay(), null);
        assert.equal(document.activeElement, username);
        assert.equal(document.getElementById('loginScreen').inert, false);
        assert.ok(!window.history.state?.eventGenixRoadmap, 'no spare history entry');
    }
});

test('status and section filters narrow the list and an empty result can be reset', async t => {
    const page = loginPage(t);
    const { document, window } = page;
    await openRoadmap(page);
    const { sections, statuses } = window.EventGenixRoadmap;
    const all = sections.flatMap(section => section.items);
    const rows = () => document.querySelectorAll('.rm-item').length;
    const press = selector => document.querySelector(selector).click();
    assert.equal(rows(), all.length);
    press('[data-status="ahead"]');
    assert.equal(rows(), all.filter(item => !statuses[item.status].ready).length);
    assert.equal(document.querySelectorAll('.rm-item.rm-s-done').length, 0);
    press('[data-status="planned"]');
    assert.equal(rows(), all.filter(item => item.status === 'planned').length);
    const select = document.getElementById('rmSection');
    select.value = sections.find(section => !section.items.some(item => item.status === 'planned')).id;
    select.dispatchEvent(new window.Event('change'));
    assert.equal(rows(), 0);
    press('.rm-reset');
    assert.equal(rows(), all.length);
    assert.equal(select.value, 'all');
});

test('roadmap data is well formed and holds nothing that must not be public', () => {
    const { window } = new JSDOM('', { runScripts: 'outside-only' });
    window.eval(read('js/roadmap-data.js'));
    const { updated, version, statuses, sections } = window.EventGenixRoadmap;
    assert.match(updated, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(version, /^\d+\.\d+\.\d+$/);
    assert.equal(new Set(sections.map(section => section.id)).size, sections.length);
    for (const section of sections) {
        assert.ok(section.title && section.items.length, section.id);
        for (const item of section.items) {
            assert.ok(statuses[item.status], `${item.title}: unknown status ${item.status}`);
            assert.ok(item.title && item.text, `${section.id}: title and text`);
            if (item.version) {
                assert.match(item.version, /^\d+\.\d+\.\d+$/);
                assert.equal(statuses[item.status].ready, true, `${item.title}: only a live item has a version`);
            }
            assert.doesNotMatch(`${item.title} ${item.text}`, /@|https?:|[A-Z]:\\|\/api\/|\d{6,}|грн|₴/i, item.title);
        }
    }
});
