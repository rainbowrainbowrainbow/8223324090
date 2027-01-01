'use strict';

// LOG-08: index.html loads only the login shell modules until this browser holds a stored session.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
// As the browser gets it, with the release number.
const INDEX_HTML = require('../middleware/versionedHtml').renderVersionedHtml(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'));
const APP_JS = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');

const SHELL_MODULES = [
    'js/timeline-context.js',
    'js/config.js',
    'js/api.js',
    'js/ui.js',
    'js/auth.js',
    'js/login-scene.js',
    'js/app.js'
];

function templateScripts() {
    const dom = new JSDOM(INDEX_HTML);
    const template = dom.window.document.getElementById('appModuleScripts');
    assert.ok(template, 'index.html keeps its module list in #appModuleScripts');
    return [...template.content.querySelectorAll('script')].map(script => ({
        src: (script.getAttribute('src') || '').split('?')[0],
        version: (script.getAttribute('src') || '').split('?v=')[1] || '',
        crm: script.hasAttribute('data-crm'),
        inline: script.textContent.trim()
    }));
}

function inlineScriptContaining(needle) {
    const match = [...INDEX_HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)]
        .map(found => found[1])
        .find(code => code.includes(needle));
    assert.ok(match, `inline script with ${needle}`);
    return match;
}

function runHeadBoot(storage) {
    const dom = new JSDOM(INDEX_HTML.replace(/<script[\s\S]*?<\/script>/g, match => (
        match.startsWith('<script>') ? '' : match
    )));
    const { window } = dom;
    const context = {
        window,
        document: window.document,
        localStorage: { getItem: key => (Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : null) }
    };
    vm.runInNewContext(inlineScriptContaining('window.EventGenixBoot = Object.freeze'), context);
    const preloads = [...window.document.head.querySelectorAll('link[rel="preload"]')]
        .map(link => link.getAttribute('href').split('?')[0]);
    return { boot: window.EventGenixBoot, preloads };
}

function runBodyWriter(crmDeferred) {
    const dom = new JSDOM(INDEX_HTML.replace(/<script[\s\S]*?<\/script>/g, match => (
        match.startsWith('<script>') ? '' : match
    )));
    let written = '';
    const document = dom.window.document;
    document.write = markup => { written += markup; };
    dom.window.EventGenixBoot = { crmDeferred };
    vm.runInNewContext(inlineScriptContaining('document.write(markup)'), { window: dom.window, document });
    return [...written.matchAll(/<script(?: src="([^"]+)")?[^>]*>/g)].map(match => (match[1] || 'inline').split('?')[0]);
}

test('module list keeps every script in its original order with one version marker', () => {
    const scripts = templateScripts();
    const sources = scripts.map(script => script.src || 'inline');
    assert.equal(sources.length, 62);
    assert.equal(sources[sources.indexOf('js/booking.js') - 1], 'js/booking-price-controls.js');
    assert.ok(sources.indexOf('js/afisha-month-workspace.js') < sources.indexOf('js/timeline-promotions.js'));
    assert.ok(sources.indexOf('js/kitchen-menu-images.js') < sources.indexOf('js/config.js'));
    assert.ok(sources.indexOf('js/crm-create-handoff.js') < sources.indexOf('js/booking.js'));
    assert.ok(sources.indexOf('js/booking-banquet-detail.js') < sources.indexOf('js/booking.js'));
    assert.ok(sources.indexOf('js/booking-form-parts.js') < sources.indexOf('js/booking-price-controls.js'));
    assert.ok(sources.indexOf('js/components/sidebar.js') < sources.indexOf('inline'));
    assert.ok(sources.includes('js/agency-visits.js'));
    assert.ok(sources.indexOf('js/timeline.js') < sources.indexOf('js/timeline-board.js'));
    assert.ok(sources.indexOf('js/category-look.js') < sources.indexOf('js/timeline.js'));
    assert.ok(sources.indexOf('inline') < sources.indexOf('js/alerts.js'));
    const versions = new Set(scripts.filter(script => script.src).map(script => script.version));
    assert.equal(versions.size, 1);
    assert.match([...versions][0], /^\d+\.\d+\.\d+$/);
    assert.doesNotMatch(INDEX_HTML.replace(/<template id="appModuleScripts">[\s\S]*?<\/template>/, ''), /<script src="js\//,
        'no module script tag outside the template');
});

test('only the login shell modules are unmarked; the rest of the CRM is data-crm', () => {
    const scripts = templateScripts();
    assert.deepEqual(scripts.filter(script => !script.crm).map(script => script.src), SHELL_MODULES);
    for (const crmOnly of ['js/booking.js', 'js/timeline.js', 'js/settings.js', 'js/components/sidebar.js', 'js/ws.js', 'js/search.js']) {
        assert.ok(scripts.find(script => script.src === crmOnly)?.crm, `${crmOnly} waits for a stored session`);
    }
    assert.ok(scripts.find(script => script.inline.includes('Sidebar.init'))?.crm);
});

test('head boot defers CRM modules only when no stored session exists', () => {
    const loggedOut = runHeadBoot({});
    assert.equal(loggedOut.boot.crmDeferred, true);
    assert.deepEqual(loggedOut.preloads, SHELL_MODULES);
    for (const key of ['pzp_token', 'pzp_access_token', 'pzp_refresh_token']) {
        const stored = runHeadBoot({ [key]: 'x' });
        assert.equal(stored.boot.crmDeferred, false, `${key} loads the full CRM`);
        assert.equal(stored.preloads.length, 61);
    }
});

test('body writer emits the shell set or the full ordered set', () => {
    assert.deepEqual(runBodyWriter(true), SHELL_MODULES);
    const full = runBodyWriter(false);
    assert.deepEqual(full, templateScripts().map(script => script.src || 'inline'));
});

test('app.js runs only the login shell before a session and reloads into the CRM after login', () => {
    const shellInit = APP_JS.slice(APP_JS.indexOf('function initializeLoginShell'), APP_JS.indexOf('function initializeApp'));
    assert.match(shellInit, /window\.showMainApp = reloadIntoCrmRuntime;/);
    assert.ok(shellInit.indexOf('window.showMainApp = reloadIntoCrmRuntime') < shellInit.indexOf('checkSession()'));
    assert.match(shellInit, /initAuthListeners\(\);/);
    assert.doesNotMatch(shellInit, /initializeEventListeners|BookingForm|initTimelineSearch|nowLineInterval/);
    const appInit = APP_JS.slice(APP_JS.indexOf('function initializeApp'), APP_JS.indexOf('function _checkAutoOpen'));
    assert.match(appInit, /if \(isCrmRuntimeDeferred\(\)\) \{\s*initializeLoginShell\(\);\s*return;\s*\}/);
    assert.match(APP_JS, /function reloadIntoCrmRuntime\(\) \{[\s\S]*?window\.location\.reload\(\);/);
});
