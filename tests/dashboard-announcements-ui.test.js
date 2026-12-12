'use strict';

// Dashboard П-5 = C / D-06: «Оголошення» widget renderer, publish modal and archive (client).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { evalDashboardWidgetScripts } = require('./helpers/dashboard-widget-scripts');

const ROOT = path.join(__dirname, '..');

function createWindow({ routes = {} } = {}) {
    const dom = new JSDOM('<!doctype html><body><button id="opener">x</button><div id="w"></div></body>', {
        url: 'https://crm.test/dashboard',
        runScripts: 'outside-only',
        pretendToBeVisual: true
    });
    const win = dom.window;
    const calls = [];
    const notices = [];
    const refreshed = [];
    win.AppState = { currentUser: { id: 7, role: 'hr' } };
    win.getRealUserRole = user => user.role;
    win.getUserRole = () => win.AppState.currentUser.role;
    win.resolveCapability = () => ({ allowed: false });
    win.localStorage.setItem('pzp_token', 't');
    win.showNotification = (message, type) => notices.push({ message, type: type || 'success' });
    win.DashboardPage = { refreshWidget: type => { refreshed.push(type); return Promise.resolve([]); } };
    win.fetch = async (url, options = {}) => {
        const method = options.method || 'GET';
        const pathOnly = String(url).replace(/^https:\/\/crm\.test/, '');
        calls.push({ method, url: pathOnly, body: options.body ? JSON.parse(options.body) : null });
        const handler = routes[`${method} ${pathOnly.split('?')[0]}`];
        const result = handler ? handler({ url: pathOnly, body: options.body ? JSON.parse(options.body) : null }) : { status: 404, body: { success: false, error: 'nope' } };
        return { ok: result.status < 400, status: result.status, json: async () => result.body };
    };
    evalDashboardWidgetScripts(win);
    return { win, calls, notices, refreshed, container: win.document.getElementById('w') };
}

const flush = win => new Promise(resolve => win.setTimeout(resolve, 0));

function item(overrides = {}) {
    return {
        id: 1, title: 'Збори о 18:00', body: 'Зала 2', audienceRoles: [], audienceAll: true, audienceLabels: [],
        pinned: false, startsAt: '2026-12-12T08:00:00Z', endsAt: null, createdAt: '2026-12-12T08:00:00Z',
        authorName: 'Олена HR', state: 'live', ...overrides
    };
}

test('dashboard.html loads the announcements module after ambient.js and its stylesheet', () => {
    const html = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
    const ambient = html.indexOf('<script src="js/dashboard-widgets/ambient.js?v=');
    const own = html.indexOf('<script src="js/dashboard-widgets/announcements.js?v=');
    assert.ok(ambient > 0 && own > ambient, 'replaces the legacy ambient renderer');
    assert.ok(own < html.indexOf('<script src="js/dashboard-page.js?v='));
    assert.match(html, /<link rel="stylesheet" href="css\/dashboard-announcements\.css\?v=/);
});

test('reader view: escaped posts, pinned badge, audience chip, no publish controls, "Ще N"', () => {
    const { win, container } = createWindow();
    win.DashboardWidgets.registry.render('announcements', container, {
        announcements: [
            item({ id: 2, title: '<img src=x onerror=alert(1)>', pinned: true }),
            item({ id: 3, audienceAll: false, audienceRoles: ['animator', 'admin'], audienceLabels: ['Аніматор', 'Адміністратор'], endsAt: '2026-12-20T10:00:00Z' })
        ],
        moreCount: 4,
        canPublish: false
    });
    assert.equal(container.querySelectorAll('.ta-item').length, 2);
    assert.equal(container.querySelector('img'), null, 'title is escaped');
    assert.match(container.querySelector('.ta-item .announcement-title').textContent, /<img/);
    assert.ok(container.querySelector('.ta-item.ta-pinned .ta-badge-pinned'));
    assert.equal(container.querySelectorAll('.ta-audience')[0].textContent, 'Усім');
    assert.equal(container.querySelectorAll('.ta-audience')[1].textContent, 'Аніматор, Адміністратор');
    assert.match(container.querySelector('.ta-until').textContent, /^до /);
    assert.equal(container.querySelector('[data-ta-action="new"]'), null);
    assert.equal(container.querySelector('[data-ta-action="archive"]'), null);
    assert.equal(container.querySelector('[data-ta-action="all"]').textContent, 'Ще 4 →');
});

test('empty states differ for readers and publishers', () => {
    const { win, container } = createWindow();
    win.DashboardWidgets.registry.render('announcements', container, { announcements: [], moreCount: 0, canPublish: false });
    assert.equal(container.querySelector('.widget-empty').textContent, 'Немає оголошень');
    win.DashboardWidgets.registry.render('announcements', container, { announcements: [], moreCount: 0, canPublish: true });
    assert.match(container.querySelector('.widget-empty').textContent, /Напишіть перше/);
    assert.ok(container.querySelector('[data-ta-action="new"]'));
});

test('long text is clamped and expands in place', async () => {
    const { win, container } = createWindow();
    const long = 'а'.repeat(400);
    win.DashboardWidgets.data.storeSuccess?.('announcements', { announcements: [item({ body: long })] });
    win.DashboardWidgets.registry.render('announcements', container, { announcements: [item({ body: long })], canPublish: false });
    assert.ok(container.querySelector('.ta-body').textContent.length < 400);
    container.querySelector('[data-ta-action="expand"]').click();
    await flush(win);
    assert.equal(container.querySelector('.ta-body').textContent.length, 400);
    assert.equal(container.querySelector('[data-ta-action="expand"]'), null);
});

test('publish: modal loads audience options once, sends roles and dates, refreshes the widget', async () => {
    let audienceLoads = 0;
    const { win, container, calls, notices, refreshed } = createWindow({
        routes: {
            'GET /api/team-announcements': () => {
                audienceLoads += 1;
                return { status: 200, body: { success: true, items: [], audienceOptions: [{ role: 'admin', label: 'Адміністратор' }, { role: 'animator', label: 'Аніматор' }], limits: { titleMax: 160, bodyMax: 4000 } } };
            },
            'POST /api/team-announcements': ({ body }) => ({ status: 201, body: { success: true, announcement: { id: 9, ...body, audienceAll: false, audienceLabels: ['Аніматор'] } } })
        }
    });
    win.DashboardWidgets.registry.render('announcements', container, { announcements: [], canPublish: true });
    container.querySelector('[data-ta-action="new"]').click();
    await flush(win); await flush(win);
    const modal = win.document.getElementById('teamAnnouncementModal');
    assert.ok(modal && !modal.classList.contains('hidden'));
    assert.equal(modal.getAttribute('role'), 'dialog');
    assert.equal(modal.getAttribute('aria-modal'), 'true');
    assert.equal(modal.querySelectorAll('input[name="audienceRoles"]').length, 2);

    const form = modal.querySelector('form');
    form.elements.title.value = '  Корпоратив  ';
    form.elements.body.value = 'У суботу';
    modal.querySelector('input[name="audienceMode"][value="roles"]').checked = true;
    modal.querySelector('input[name="audienceRoles"][value="animator"]').checked = true;
    form.elements.endsAt.value = '2030-01-10T18:00';
    form.elements.pinned.checked = true;
    form.dispatchEvent(new win.Event('submit', { cancelable: true }));
    await flush(win); await flush(win);

    const post = calls.find(call => call.method === 'POST');
    assert.deepEqual(post.body.audienceRoles, ['animator']);
    assert.equal(post.body.title, '  Корпоратив  ');
    assert.equal(post.body.pinned, true);
    assert.equal(post.body.startsAt, null, 'empty start = now on the server');
    assert.match(post.body.endsAt, /^2030-01-10T\d{2}:00:00\.000Z$/);
    assert.ok(modal.classList.contains('hidden'));
    assert.deepEqual(notices.at(-1), { message: 'Оголошення опубліковано для: Аніматор', type: 'success' });
    assert.deepEqual(refreshed, ['announcements']);

    container.querySelector('[data-ta-action="new"]').click();
    await flush(win);
    assert.equal(audienceLoads, 1, 'audience options are cached for the page');
    assert.equal(modal.querySelector('form').elements.title.value, '', 'form resets on reopen');
});

test('publish: local and server validation errors stay in the modal', async () => {
    const { win, container, calls } = createWindow({
        routes: {
            'GET /api/team-announcements': () => ({ status: 200, body: { success: true, items: [], audienceOptions: [{ role: 'admin', label: 'Адміністратор' }] } }),
            'POST /api/team-announcements': () => ({ status: 400, body: { success: false, error: 'Перевірте поля', code: 'TEAM_ANNOUNCEMENT_INVALID', details: [{ field: 'endsAt', code: 'in_past', message: 'Кінець уже минув' }] } })
        }
    });
    win.DashboardWidgets.registry.render('announcements', container, { announcements: [], canPublish: true });
    container.querySelector('[data-ta-action="new"]').click();
    await flush(win); await flush(win);
    const modal = win.document.getElementById('teamAnnouncementModal');
    const form = modal.querySelector('form');

    form.dispatchEvent(new win.Event('submit', { cancelable: true }));
    await flush(win);
    assert.equal(modal.querySelector('#taTitleError').textContent, 'Вкажіть заголовок');
    assert.equal(form.elements.title.getAttribute('aria-invalid'), 'true');
    assert.equal(calls.filter(call => call.method === 'POST').length, 0, 'no request with an empty title');

    modal.querySelector('input[name="audienceMode"][value="roles"]').checked = true;
    form.elements.title.value = 'x';
    form.dispatchEvent(new win.Event('submit', { cancelable: true }));
    await flush(win);
    assert.match(modal.querySelector('#taAudienceError').textContent, /хоча б одну роль/);

    modal.querySelector('input[name="audienceMode"][value="all"]').checked = true;
    form.dispatchEvent(new win.Event('submit', { cancelable: true }));
    await flush(win); await flush(win);
    assert.equal(modal.querySelector('#taEndsError').textContent, 'Кінець уже минув');
    assert.ok(!modal.classList.contains('hidden'));
});

test('Escape closes the modal and returns focus to the opener', async () => {
    const { win, container } = createWindow({
        routes: { 'GET /api/team-announcements': () => ({ status: 200, body: { success: true, items: [], audienceOptions: [] } }) }
    });
    win.DashboardWidgets.registry.render('announcements', container, { announcements: [], canPublish: true });
    const opener = container.querySelector('[data-ta-action="new"]');
    opener.focus();
    opener.click();
    await flush(win); await flush(win);
    const modal = win.document.getElementById('teamAnnouncementModal');
    modal.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.ok(modal.classList.contains('hidden'));
    assert.equal(win.document.activeElement, opener);
});

test('archive needs a second click, then posts and refreshes; 403 shows an error', async () => {
    let archiveStatus = 200;
    const { win, container, calls, refreshed, notices } = createWindow({
        routes: { 'POST /api/team-announcements/5/archive': () => ({ status: archiveStatus, body: archiveStatus === 200 ? { success: true, announcement: { id: 5, state: 'archived' } } : { success: false, error: 'Insufficient permissions' } }) }
    });
    win.DashboardWidgets.registry.render('announcements', container, { announcements: [item({ id: 5 })], canPublish: true });
    const button = container.querySelector('[data-ta-action="archive"]');
    button.click();
    await flush(win);
    assert.equal(calls.length, 0, 'first click only asks');
    assert.equal(button.textContent, 'Точно в архів?');
    button.click();
    await flush(win); await flush(win);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, '/api/team-announcements/5/archive');
    assert.equal(container.querySelector('.ta-item'), null);
    assert.deepEqual(refreshed, ['announcements']);

    archiveStatus = 403;
    win.DashboardWidgets.registry.render('announcements', container, { announcements: [item({ id: 5 })], canPublish: true });
    const again = container.querySelector('[data-ta-action="archive"]');
    again.click(); again.click();
    await flush(win); await flush(win);
    assert.equal(notices.at(-1).type, 'error');
    assert.ok(container.querySelector('.ta-item'), 'post stays when the server refuses');
});

test('"Ще N" opens the full list; publishers ask for the manage view with state badges', async () => {
    const { win, container, calls } = createWindow({
        routes: {
            'GET /api/team-announcements': ({ url }) => ({ status: 200, body: { success: true, canPublish: url.includes('manage=1'), items: [item({ id: 7, state: 'scheduled' }), item({ id: 8 })] } })
        }
    });
    win.DashboardWidgets.data.storeSuccess?.('announcements', { canPublish: true });
    win.DashboardWidgets.registry.render('announcements', container, { announcements: [item()], moreCount: 1, canPublish: true });
    container.querySelector('[data-ta-action="all"]').click();
    await flush(win); await flush(win);
    const modal = win.document.getElementById('teamAnnouncementListModal');
    assert.ok(!modal.classList.contains('hidden'));
    assert.equal(modal.querySelectorAll('.ta-item').length, 2);
    assert.ok(modal.querySelector('.ta-badge-scheduled'));
    assert.match(calls.at(-1).url, /manage=1/);
});

test('extension point: read-only sections render only when the server sends them (Q-A)', () => {
    const { win, container } = createWindow();
    win.DashboardWidgets.registry.render('announcements', container, { announcements: [], sections: [], canPublish: false });
    assert.equal(container.querySelector('.ta-section'), null);
    win.DashboardWidgets.registry.render('announcements', container, {
        announcements: [], canPublish: false,
        sections: [{ title: 'У парку', items: [{ title: 'Слот 1', meta: 'грає' }], href: '/sound', hrefLabel: 'Відкрити пульт' }]
    });
    assert.equal(container.querySelector('.ta-section h4').textContent, 'У парку');
    assert.equal(container.querySelector('.ta-section a').getAttribute('href'), '/sound');
    assert.equal(container.querySelector('.ta-section button'), null, 'no play actions on the dashboard');
});

test('stylesheet keeps touch targets and 16px inputs, and uses dashboard theme tokens', () => {
    const css = fs.readFileSync(path.join(ROOT, 'css/dashboard-announcements.css'), 'utf8');
    assert.match(css, /font-size: 16px/);
    assert.ok((css.match(/min-height: 44px/g) || []).length >= 4);
    assert.match(css, /var\(--dash-surface/);
    assert.match(css, /@media \(max-width: 520px\)/);
});
