'use strict';

// One name per page: the menu label is also the page heading, the tab title and the search result.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const SCRIPTS = ['js/crm-feature-registry.js', 'js/components/sidebar.js', 'js/search.js'].map(file => [file, read(file)]);

function open(t, { denied = [] } = {}) {
    const user = { id: 7, username: 'names_fixture', role: 'creator', roles: ['creator'], extraRoles: [], pageDenylist: [] };
    const dom = new JSDOM('<!doctype html><aside id="sidebarNav"><div id="sidebarLinks"></div></aside>', {
        url: 'https://crm.test/dashboard', runScripts: 'outside-only'
    });
    t.after(() => dom.window.close());
    const { window } = dom;
    window.AppState = { currentUser: user };
    window.canAccessPage = page => !denied.includes(page.split(/[?#]/)[0]);
    window.resolveCapability = (_user, key) => ({ allowed: !denied.includes(key) });
    window.requestAnimationFrame = () => 0;
    window.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
    const context = dom.getInternalVMContext();
    for (const [filename, code] of SCRIPTS) vm.runInContext(code, context, { filename });
    const run = code => vm.runInContext(code, context);
    return {
        items: run('Sidebar.NAV_ITEMS').filter(item => item.href),
        index: () => run('getNavigationIndex()'),
        find: query => run(`getNavigationIndex().map(item => ({ href: item.href, title: item.title, score: scoreNavigationItem(item, ${JSON.stringify(query)}) }))
            .filter(item => item.score > 0).sort((a, b) => b.score - a.score)`)
    };
}

test('search shows a page under its menu label', t => {
    const crm = open(t);
    const titles = new Map(crm.index().map(item => [`${item.href}|${item.action}`, item.title]));
    let compared = 0;
    for (const item of crm.items) {
        const title = titles.get(`${item.href}|${item.action || ''}`);
        if (title === undefined) continue;
        compared += 1;
        assert.equal(title, item.label, item.href);
    }
    assert.ok(compared > 30, `compared ${compared}`);
});

test('a former name still finds the page', t => {
    const crm = open(t);
    for (const [query, href, title] of [
        ['Сьогодні', '/dashboard', 'Дашборд'],
        ['Сьогодні', '/hr', 'Пульс компанії'],
        ['Ліди та продажі', '/sales-funnel', 'Ліди'],
        ['Воронка', '/sales-funnel', 'Ліди'],
        ['Чат команди', '/chat', 'Чат'],
        ['Задачі', '/tasks', 'Центр задач'],
        ['Звіти', '/reports', 'Фінзвіти команди'],
        ['База клієнтів', '/customers', 'Клієнти'],
        ['Афіша місяця', '/afisha', 'Афіша'],
        ['Гайдбук і стайлгайд', '/designs', 'Дизайн-борд'],
        ['Звукові проєкти', '/sound#projects', 'Звук'],
        ['Products', '/programs', 'Продукти']
    ]) {
        const found = crm.find(query).find(item => item.href === href);
        assert.ok(found?.score >= 100, `${query} -> ${href}`);
        assert.equal(found.title, title);
    }
});

test('a page that became a tab is still the first answer of the search', t => {
    const crm = open(t);
    for (const [query, href] of [
        ['торти', '/programs#kitchen-cakes'],
        ['меню страв', '/programs#kitchen-menu'],
        ['каталоги продуктів', '/programs#catalogs'],
        ['бібліотека звуку', '/sound#library'],
        ['оголошення', '/sound#announcements'],
        ['підключення чатів', '/omni#accounts']
    ]) assert.equal(crm.find(query)[0]?.href, href, query);
});

test('search does not offer a menu page the person cannot open', t => {
    const crm = open(t, { denied: ['/finance', '/sound'] });
    const hrefs = crm.index().map(item => item.href);
    assert.ok(hrefs.includes('/customers'));
    // A creator still sees registry pages; menu-only pages follow the menu.
    assert.ok(!hrefs.some(href => href.startsWith('/sound')));
});

test('the feature registry uses the menu labels', t => {
    const labels = new Map(open(t).items.map(item => [item.href, item.label]));
    for (const feature of require('../js/crm-feature-registry').FEATURES) {
        if (labels.has(feature.href)) assert.equal(feature.title, labels.get(feature.href), feature.href);
    }
});

test('headings and tab titles repeat the menu label', t => {
    const labels = new Map(open(t).items.map(item => [item.href, item.label]));
    const heading = {
        '/dashboard': ['dashboard.html', '<h1>%</h1>'],
        '/hr': ['hr.html', '<h3 id="todayTitle">%</h3>'],
        '/customers': ['customers.html', '<h2 class="std-title">%</h2>'],
        '/afisha': ['afisha.html', '<h1>%</h1>'],
        '/graduation': ['graduation.html', '<h1 class="std-title">%</h1>'],
        '/demo': ['demo.html', '<h1>%</h1>'],
        '/center': ['center.html', '<h1 id="centerPageTitle" class="std-title">%</h1>'],
        '/tasks': ['tasks.html', '| %</title>'],
        '/chat': ['chat.html', '| %</title>'],
        '/game': ['game.html', '| %</title>'],
        '/guardian-ops': ['guardian-ops.html', '| %</title>'],
        '/center?tab=tickets': ['center.html', "'tickets' ? '%'"],
        '/hr#team': ['js/hr-page.js', "'Event Genix | %'"],
        '/sound#projects': ['js/sound-page.js', "projects: '%'"]
    };
    for (const [href, [file, template]] of Object.entries(heading)) {
        const expected = template.replace('%', labels.get(href));
        assert.ok(read(file).includes(expected), `${file}: ${expected}`);
    }
});

test('each Sound tab writes its own heading', () => {
    assert.match(read('js/sound-page.js'), /getElementById\('soundPageTitle'\)[\s\S]*textContent = titles\[tabName\]/);
});
