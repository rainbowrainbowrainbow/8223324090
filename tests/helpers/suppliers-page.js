'use strict';

// «Склад» without a browser for the tests of suppliers, prices, needs and orders: the real markup and scripts, a fake server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, '../../warehouse.html'), 'utf8');
const SCRIPTS = Array.from(html.matchAll(/<script src="js\/((?:suppliers-page|supplier-form|stock-picker|supplier-offers|procurement-[a-z]+)\.js)/g), match => match[1]);
const scripts = SCRIPTS.map(name => fs.readFileSync(path.join(__dirname, '../../js', name), 'utf8'));

const NOBODY = { canEdit: false, canVerify: false, canSeePrices: false };
const BOSS = { canEdit: true, canVerify: true, canSeePrices: true };
const EVIL = '<img src=x onerror=alert(1)>"\'';

function supplier(extra = {}) {
    return {
        id: 7, name: 'Лінія догляду', categoryLabel: 'Витратні матеріали', goods: true, services: false, isActive: true, isPreferred: false, status: 'candidate',
        statusLabel: 'Не перевірено', phone: '+380 00 000 02 01', telegramUsername: 'synthetic_care', responsible: null, verification: {}, contacts: [], documents: [],
        stockItems: [], purchases: [], ratings: [], history: [], revision: 'r1', ...extra
    };
}

/** What people typed stays a text: no tag and no handler of an event comes out of it. */
function assertNoMarkup(markup) {
    const { document } = new JSDOM(markup).window;
    assert.equal(document.querySelectorAll('img, script').length, 0);
    assert.equal(Array.from(document.querySelectorAll('*')).filter(item => Array.from(item.attributes).some(attribute => attribute.name.startsWith('on'))).length, 0);
}

/** The page with a fake server: `answers(url, options)` returns `{ status, body }` or a promise of it. */
function openPage(t, answers, { available = true } = {}) {
    const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/g, ''), { url: 'https://crm.test/warehouse#contractors', runScripts: 'outside-only' });
    const w = dom.window;
    t.after(() => w.close());
    const state = { available, context: 'park', calls: [], notices: [] };
    w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    w.HTMLDialogElement.prototype.close = function () { this.open = false; };
    Object.assign(w, {
        getAuthHeaders: () => ({}), handleAuthError: () => false, canAccess: () => true, loadWarehouseContractors: async () => {}, openProcDetail: () => {},
        showNotification: (text, kind) => state.notices.push([kind, text]), customConfirm: async () => true,
        getLegacyBusinessSurfaceAvailability: () => ({ available: state.available, message: state.available ? null : 'Доступ ще перевіряємо.' }),
        getLegacyBusinessSurfaceContextKey: () => state.context + state.available,
        syncWarehouseLegacyActions: () => ({ available: state.available }),
        apiNetworkFetch: async (url, options = {}) => {
            state.calls.push([options.method || 'GET', url, options.body ? JSON.parse(options.body) : null]);
            const answer = await answers(url, options);
            return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
        }
    });
    for (const script of scripts) w.eval(script);
    w.document.getElementById('contractorsTab').style.display = '';
    const settle = () => new Promise(done => setTimeout(done, 20));
    return { w, state, settle, el: id => w.document.getElementById(id) };
}

module.exports = { BOSS, EVIL, NOBODY, SCRIPTS, assertNoMarkup, openPage, supplier };
