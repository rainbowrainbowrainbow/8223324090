'use strict';

// Tabs of the "Genix Чат" app by role (js/chat-app-mode.js): the owner's sets of 2026-12-24.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { PAGE_ACCESS } = require('../middleware/auth');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const MODE = read('js/chat-app-mode.js');
const { TABS, ROLE_TABS, tabsForRole } = require('../js/chat-app-mode');
const pathOf = (key) => TABS[key][1].split('?')[0];

test('every tab of a role is a page the role already has', () => {
    for (const [role, keys] of Object.entries(ROLE_TABS)) {
        for (const key of keys.split(' ')) {
            const roles = PAGE_ACCESS[pathOf(key)];
            assert.ok(roles, `${pathOf(key)} is a known page`);
            assert.ok(roles.includes(role) || roles.includes('*'), `${role} may open ${pathOf(key)}`);
        }
    }
});

test('every role starts with the chats and My Day; an unknown role gets just them', () => {
    for (const role of Object.keys(ROLE_TABS)) {
        const keys = tabsForRole(role);
        assert.deepEqual(keys.slice(0, 2), ['chat', 'day'], role);
        assert.equal(new Set(keys).size, keys.length, `${role}: no repeats`);
        assert.ok(keys.includes('schedule') && keys.includes('salary'), role);
    }
    assert.deepEqual(tabsForRole('constructor'), ['chat', 'day']);
    assert.deepEqual(tabsForRole(undefined), ['chat', 'day']);
});

async function openApp(t, { url = '/chat?source=chat-app', role = 'animator', user = {}, allowed = () => true, saved = null, header = null } = {}) {
    const dom = new JSDOM(`<!doctype html><body>${header || `<header class="header"><div class="header-content">
        <button id="sidebarToggle"></button><div class="user-panel"><button id="logoutBtn"></button></div></div></header>`}</body>`, {
        url: `https://eventgenix.test${url}`, runScripts: 'outside-only'
    });
    t.after(() => dom.window.close());
    const { window } = dom;
    const context = dom.getInternalVMContext();
    window.matchMedia = () => ({ matches: true });
    window.state = { role, status: 'ready', allowed };
    window.AppState = { currentUser: { id: 5, name: 'Оля Тест', ...user } };
    window.getUserRole = () => window.state.role;
    window.canAccessPage = (page) => window.state.allowed(page);
    window.getPermissionLifecycle = () => ({ status: window.state.status });
    if (saved) window.sessionStorage.setItem('crm:chat-app-tabs', saved);
    if (window.document.readyState === 'loading') await new Promise((resolve) => window.document.addEventListener('DOMContentLoaded', resolve));
    vm.runInContext(MODE, context);
    return window;
}
const tabs = (window) => [...window.document.querySelectorAll('.chat-app-tabs-row > *')].map((el) => el.textContent);
const current = (window) => [...window.document.querySelectorAll('#chatAppTabs [aria-current]')].map((el) => el.textContent);

test('the row shows the tabs of the role with the open page marked', async (t) => {
    assert.deepEqual(tabs(await openApp(t)), ['Чати', 'Мій день', 'Таймлайн', 'Графік', 'Зарплата']);
    for (const [url, name] of [['/chat', 'Чати'], ['/profile', 'Мій день'], ['/profile?tab=salary', 'Зарплата'], ['/staff.html', 'Графік'], ['/', 'Таймлайн']]) {
        assert.deepEqual(current(await openApp(t, { url: url + (url.includes('?') ? '&' : '?') + 'source=chat-app' })), [name], url);
    }
    assert.deepEqual(current(await openApp(t, { url: '/profile?tab=settings&source=chat-app' })), [], 'the profile is not a tab');
});

test('a page closed for this person has no tab', async (t) => {
    const window = await openApp(t, { allowed: (page) => page !== '/' });
    assert.deepEqual(tabs(window), ['Чати', 'Мій день', 'Графік', 'Зарплата']);
    assert.equal(window.CrmChatApp.hasPage(), true);
    assert.equal((await openApp(t, { url: '/warehouse?source=chat-app' })).CrmChatApp.hasPage(), false);
});

test('a page switched off for the business has no tab, also when it is outside the CRM menu', async (t) => {
    const window = await openApp(t, { role: 'creator' });
    const asked = [];
    window.Sidebar = {
        NAV_ITEMS: [{ href: '/game', access: 'all' }],
        allowsBusinessNavigation: (item) => { asked.push(item); return !['/game', '/shop', '/quiz', '/room'].includes(item.href); }
    };
    window.CrmChatApp.syncTabs();
    const shown = [...window.document.querySelectorAll('#chatAppTabs [data-tab]')].map((el) => el.dataset.tab);
    assert.deepEqual(shown, tabsForRole('creator').filter((key) => !['game', 'shop', 'quiz', 'room'].includes(key)));
    assert.equal(asked.find((item) => item.href === '/game').access, 'all', 'the menu item itself is asked about');
});

function resize(window, width) {
    const row = window.document.querySelector('.chat-app-tabs-row');
    Object.defineProperty(row, 'clientWidth', { configurable: true, value: width });
    window.dispatchEvent(new window.Event('resize'));
}

test('only the permitted tabs are split at the available width, in role order', async (t) => {
    for (const n of [4, 10, 11, 26]) {
        const keys = n === 4 ? tabsForRole('waiter') : tabsForRole('creator').slice(0, n);
        const window = await openApp(t, { role: 'creator', allowed: page => keys.some(key => pathOf(key) === page) });
        for (const [width, slots] of [[390, 5], [820, 9], [1392, 16], [2000, 23], [195, 2], [390, 5]]) {
            resize(window, width);
            assert.deepEqual(tabs(window), n > slots
                ? [...keys.slice(0, slots - 1).map(key => TABS[key][0]), 'Ще']
                : keys.map(key => TABS[key][0]));
            const links = window.document.querySelectorAll('#chatAppTabs a');
            assert.deepEqual([...links].map(link => link.dataset.tab), keys);
            assert.equal(Boolean(window.document.getElementById('chatAppMore')), n > slots);
        }
    }
});

test('the active route and keyboard focus follow a tab into and out of More', async (t) => {
    const window = await openApp(t, { role: 'manager', url: '/profile?tab=salary&source=chat-app' });
    const { document } = window;
    resize(window, 820);
    const salary = document.querySelector('[data-tab="salary"]');
    salary.focus();
    resize(window, 819);
    assert.equal(document.activeElement, salary, 'no rebuild for an unchanged split');
    resize(window, 321);
    assert.equal(document.activeElement.dataset.tab, 'salary');
    assert.equal(document.querySelector('#chatAppMore').hidden, false);
    assert.ok(document.querySelector('.chat-app-tabs-row button.has-current'));
    assert.deepEqual(current(window), ['Зарплата']);
    resize(window, 820);
    assert.equal(document.activeElement.dataset.tab, 'salary');
    assert.deepEqual(current(window), ['Зарплата']);
    assert.equal(document.getElementById('chatAppMore'), null);
    resize(window, 390);
    document.querySelector('.chat-app-tabs-row button').focus();
    resize(window, 820);
    assert.equal(document.activeElement.dataset.tab, 'omni');
    document.getElementById('logoutBtn').focus();
    resize(window, 390);
    assert.equal(document.activeElement.id, 'logoutBtn');
});

test('More stays inside the viewport when height changes or the dock opens', async (t) => {
    const window = await openApp(t, { role: 'creator' });
    const tabs = window.document.getElementById('chatAppTabs');
    resize(window, 422);
    const panel = tabs.querySelector('#chatAppMore');
    window.innerHeight = 195;
    tabs.getBoundingClientRect = () => ({ top: 48, bottom: 105 });
    panel.getBoundingClientRect = () => ({ top: 105 });
    tabs.querySelector('button').click();
    const room = () => panel.style.getPropertyValue('--chat-more-room');
    assert.equal(room(), '90px');
    window.innerHeight = 220;
    resize(window, 422);
    assert.equal(room(), '115px');
    tabs.getBoundingClientRect = () => ({ top: 163, bottom: 220 });
    panel.getBoundingClientRect = () => ({ top: 31 });
    resize(window, 422);
    assert.equal(room(), '163px');
});

test('More closes on Escape or an outside click', async (t) => {
    const window = await openApp(t, { role: 'creator' });
    resize(window, 390);
    const { document } = window;
    assert.deepEqual(tabs(window), ['Чати', 'Мій день', 'Таймлайн', 'Графік', 'Ще']);
    const more = document.getElementById('chatAppMore');
    const button = document.querySelector('.chat-app-tabs button');
    assert.equal(more.hidden, true);
    button.click();
    assert.equal(more.hidden, false);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(more.children.length, tabsForRole('creator').length - 4);
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(more.hidden, true);
    button.click();
    document.getElementById('logoutBtn').click();
    assert.equal(more.hidden, true, 'a tap elsewhere closes it');
});

test('tabs wait for confirmed access, then follow a change of role', async (t) => {
    const window = await openApp(t, { saved: 'chat day schedule' });
    assert.equal(tabs(window).length, 5);
    window.state.status = 'loading';
    window.state.role = 'cook';
    window.dispatchEvent(new window.Event('permissions:lifecycle'));
    assert.equal(tabs(window).length, 5, 'nothing changes while access is being checked');
    window.state.status = 'ready';
    window.dispatchEvent(new window.Event('permissions:lifecycle'));
    assert.deepEqual(tabs(window), ['Чати', 'Мій день', 'Свята', 'Графік', 'Зарплата']);
    window.sessionStorage.setItem('crm:chat-app-tabs', 'chat broken');
    window.state.status = 'loading';
    window.CrmChatApp.syncTabs();
    assert.deepEqual(tabs(window), ['Чати', 'Мій день'], 'a damaged note is ignored');
});

test('the profile link names the person as text', async (t) => {
    const window = await openApp(t, { user: { name: '<b>Оля</b>' } });
    const link = window.document.querySelector('.chat-app-profile');
    assert.equal(link.textContent, '<b>Оля</b>');
    assert.equal(link.getAttribute('aria-label'), 'Профіль: <b>Оля</b>');
    assert.equal(link.getAttribute('href'), '/profile?tab=settings');
});

test('a page without the CRM menu gets the bar in its own header', async (t) => {
    const window = await openApp(t, { url: '/checkin?source=chat-app', role: 'admin', header: '<div class="header"><h1>Check-in</h1></div>' });
    assert.deepEqual(current(window), ['Check-in']);
    assert.ok(window.document.querySelector('.header > #chatAppNav + #chatAppTabs'));
});

test('every role that may open the chats has its own set', () => {
    assert.deepEqual(PAGE_ACCESS['/chat'].filter((role) => !Object.hasOwn(ROLE_TABS, role)), []);
});

test('CRM profile menu returns the same bound sign-out button to the chat header', async (t) => {
    const window = await openApp(t, { header: `<aside id="sidebarNav" class="sidebar-nav">
        <button id="sidebarIdentityCard"><span id="sidebarIdentityAvatar"></span><span id="sidebarIdentityName"></span><span id="sidebarIdentityRole"></span></button></aside>
        <header class="header"><div class="header-content"><button id="sidebarToggle"></button>
        <div class="user-panel"><button type="button" id="logoutBtn" class="btn-logout"><span>Вийти</span></button>
        <i id="tail"></i></div></div></header>` });
    const { document, CrmChatApp } = window;
    const button = document.getElementById('logoutBtn');
    const label = button.firstElementChild;
    let clicks = 0;
    button.addEventListener('click', () => clicks++);
    window.eval(read('js/components/sidebar.js') + '\nwindow.Sidebar = Sidebar;');
    for (let i = 0; i < 2; i++) {
        CrmChatApp.setMenuEnabled(true);
        window.Sidebar.initUserCard();
        assert.equal(document.querySelector('#sidebarProfileMenu #logoutBtn[role="menuitem"]'), button);
        assert.equal(document.querySelectorAll('#logoutBtn').length, 1);
        CrmChatApp.setMenuEnabled(false);
        assert.equal(document.querySelector('.user-panel .btn-logout'), button);
        assert.equal(button.nextElementSibling.id, 'tail');
        assert.equal(button.hasAttribute('role'), false);
        assert.equal(button.firstElementChild, label);
        button.click();
    }
    assert.equal(clicks, 2);
});
