'use strict';

// Pages of the dashboard «Пазл» against the running app and real PostgreSQL. Spec: docs/specs/dashboard-puzzle.md
const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../../js/dashboard-pages-model');
const { createDashboardPages } = require('../../js/dashboard-pages-store');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const PAGES = '/api/dashboard/pages';
const own = (id, ...types) => ({ id, name: 'Мої справи', cards: types.map(type => ({ type, size: 's' })) });

test('pages of the dashboard', { skip: !enabled }, async t => {
    const f = await createParkWorkFixture(['director', 'manager', 'animator', 'animator']);
    const { db, api, root } = f;
    const [director, manager, animator, second] = f.actors;
    t.after(() => db.end());
    // The second business of the owner of both.
    await db.query('UPDATE businesses SET modules = $2::jsonb WHERE id = $1', [f.dar.id, JSON.stringify(['dashboard', 'chat', 'training', 'timeline'])]);
    await db.query(`INSERT INTO business_memberships (organization_id, business_id, user_id, role) VALUES ($1, $2, $3, 'creator')`, [f.org.id, f.dar.id, root.id]);

    const read = async (person, context) => (await api(person, 'GET', PAGES, undefined, context)).data;
    const save = (person, baseRevision, pages, device = 'desktop', context) => api(person, 'PUT', PAGES, { baseRevision, pages, device }, context);
    const versions = async person => (await api(person, 'GET', PAGES + '/versions')).data.versions;
    const rows = async person => (await db.query('SELECT * FROM dashboard_page_versions WHERE user_id = $1 ORDER BY id', [person.id])).rows;
    const oldSettings = async () => (await db.query('SELECT * FROM dashboard_configs ORDER BY user_id')).rows;
    const types = page => page.cards.map(card => card.type);

    await t.test('a person starts with pages of their own rights and with the old dashboard', async () => {
        const [boss, lead, worker] = await Promise.all([director, manager, animator].map(person => read(person)));
        assert.deepEqual([boss, lead, worker].map(item => [item.view, item.source, item.revision]), Array(3).fill(['classic', 'template', 0]));
        assert.deepEqual(boss.pages.map(page => page.id), ['overview', 'team', 'business']);
        assert.deepEqual(worker.pages.map(page => page.id), ['overview']);
        assert.ok(types(boss.pages[2]).includes('finance_today') && types(boss.pages[2]).includes('director_pnl'));
        for (const person of [lead, worker]) {
            const offered = person.cards.filter(card => card.available).map(card => card.type);
            for (const card of person.pages.flatMap(types)) assert.ok(offered.includes(card), card);
            assert.ok(!offered.includes('finance_today') && !offered.includes('director_pnl'));
        }
        assert.ok(!boss.cards.some(card => card.type === 'announcements'), 'announcements come in the chat');
    });

    await t.test('the saved set comes back on every device and the old settings stay as they were', async () => {
        const classic = await api(manager, 'GET', '/api/dashboard/config');
        assert.equal((await api(manager, 'PUT', '/api/dashboard/config', { widgets: ['tasks', 'weather'], layout: classic.data.config.layout })).status, 200);
        const before = await oldSettings();
        const saved = await save(manager, 0, [own('own-abcd', 'tasks', 'leads_new'), { id: 'overview', name: 'Ранок', cards: [{ type: 'exceptions', size: 'l' }] }]);
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        assert.equal(saved.data.revision, 1);
        const again = await read(manager);
        assert.deepEqual([again.source, again.revision, again.device], ['saved', 1, 'desktop']);
        assert.deepEqual(again.pages, [own('own-abcd', 'tasks', 'leads_new'), { id: 'overview', name: 'Ранок', cards: [{ type: 'exceptions', size: 'l' }] }]);
        assert.ok(again.template.length > 1, 'the starting pages are always at hand');
        assert.deepEqual(await oldSettings(), before);
        // The old dashboard saves on without any conflict with the pages.
        const config = (await api(manager, 'GET', '/api/dashboard/config')).data.config;
        assert.equal((await api(manager, 'PUT', '/api/dashboard/config', { widgets: ['weather'], layout: config.layout, baseRevision: config.serverRevision })).status, 200);
        assert.deepEqual((await read(manager)).pages, again.pages);
    });

    await t.test('two devices: the later save is not lost and does not erase the earlier one', async () => {
        const phone = [own('own-abcd', 'tasks')];
        const computer = [own('own-abcd', 'weather', 'tasks')];
        assert.equal((await save(manager, 1, computer)).data.revision, 2);
        const refused = await save(manager, 1, phone, 'phone');
        assert.equal(refused.status, 409);
        assert.deepEqual([refused.data.conflict, refused.data.current.revision, refused.data.current.device], [true, 2, 'desktop']);
        assert.deepEqual(refused.data.current.pages, computer);
        assert.deepEqual((await read(manager)).pages, computer);
        const aside = (await versions(manager)).filter(item => item.revision === null);
        assert.deepEqual(aside.map(item => [item.device, item.pages]), [['phone', phone]]);

        // «Лишити мій»: the phone saves over the revision it has now seen, the other variant stays in the history.
        const kept = await save(manager, refused.data.current.revision, phone, 'phone');
        assert.deepEqual([kept.status, kept.data.revision], [200, 3]);
        const history = await versions(manager);
        assert.deepEqual(history.map(item => item.revision), [3, 2, 1], 'the copy put aside is no longer needed');
        assert.deepEqual(history[1].pages, computer);
    });

    await t.test('the same set sent twice is one version', async () => {
        const pages = [own('own-abcd', 'weather')];
        assert.equal((await save(manager, 3, pages)).data.revision, 4);
        const repeated = await save(manager, 3, pages);
        assert.deepEqual([repeated.status, repeated.data.revision], [200, 4]);
        assert.equal((await versions(manager))[0].revision, 4);
    });

    await t.test('of many saves at the same moment exactly one wins, the others are kept aside', async () => {
        const answers = await Promise.all(['tasks', 'weather', 'alerts', 'my_focus'].map(type => save(animator, 0, [own('own-abcd', type)])));
        assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 409, 409, 409]);
        const stored = await rows(animator);
        assert.deepEqual(stored.filter(row => row.revision !== null).map(row => row.revision), [1]);
        assert.equal(stored.length, 4);
    });

    await t.test('nobody sees or changes the set of another person or another business', async () => {
        assert.equal((await read(second)).source, 'template');
        assert.deepEqual(await versions(second), []);
        assert.equal((await save(root, 0, [own('own-park', 'tasks')])).status, 200);
        assert.equal((await read(root, 'dar')).source, 'template');
        assert.equal((await save(root, 0, [own('own-dar1', 'weather')], 'desktop', 'dar')).status, 200);
        assert.deepEqual((await read(root)).pages, [own('own-park', 'tasks')]);
        assert.deepEqual((await read(root, 'dar')).pages, [own('own-dar1', 'weather')]);
        // The animator works only in the park: a foreign business is refused.
        assert.equal((await api(animator, 'GET', PAGES, undefined, 'dar')).status, 403);
        assert.equal((await save(animator, 1, [own('own-abcd', 'tasks')], 'phone', 'dar')).status, 403);
        assert.equal((await fetch(f.origin + PAGES)).status, 401);
    });

    await t.test('a card in the set opens no money: the numbers have their own right', async () => {
        const saved = await save(second, 0, [own('own-abcd', 'finance_today', 'director_pnl', 'tasks')]);
        assert.equal(saved.status, 200);
        const shown = await read(second);
        assert.deepEqual(shown.cards.filter(card => ['finance_today', 'director_pnl'].includes(card.type)).map(card => card.available), [false, false]);
        assert.ok(!/₴|bookingValue|revenue/i.test(JSON.stringify(shown)));
        for (const type of ['finance_today', 'director_pnl']) assert.equal((await api(second, 'GET', '/api/dashboard/widgets/' + type)).status, 403, type);
    });

    await t.test('a broken set is refused and changes nothing', async () => {
        const before = await rows(manager);
        const good = [own('own-abcd', 'tasks')];
        for (const [name, body] of Object.entries({
            nothing: {}, 'no pages': { baseRevision: 4, pages: [] }, 'not a list': { baseRevision: 4, pages: { id: 'overview' } },
            'no revision': { pages: good }, 'text revision': { baseRevision: '4', pages: good }, 'negative revision': { baseRevision: -1, pages: good },
            'foreign id': { baseRevision: 4, pages: [{ id: '__proto__', cards: [] }] },
            'no name': { baseRevision: 4, pages: [{ id: 'own-abcd', cards: [] }] },
            'unknown card': { baseRevision: 4, pages: [own('own-abcd', 'payroll_secret')] },
            'retired card': { baseRevision: 4, pages: [own('own-abcd', 'announcements')] },
            'the same card twice': { baseRevision: 4, pages: [own('own-abcd', 'tasks', 'tasks')] },
            'too many pages': { baseRevision: 4, pages: Array.from({ length: 13 }, (_, index) => own('own-abc' + index.toString(36), 'tasks')) }
        })) assert.equal((await api(manager, 'PUT', PAGES, body)).status, 400, name);
        assert.deepEqual(await rows(manager), before);
        const odd = await save(manager, 4, [{ id: 'own-abcd', name: 'Мій\u0000 день \ud83c <b>', cards: [{ type: 'tasks', size: 'huge', extra: 1 }], extra: 1 }], 'fridge');
        assert.deepEqual([odd.status, odd.data.device, odd.data.pages], [200, null, [{ id: 'own-abcd', name: 'Мій день <b>', cards: [{ type: 'tasks' }] }]]);
    });

    await t.test('the history keeps thirty versions and five variants of this person only', async () => {
        const others = await rows(animator);
        let revision = (await read(manager)).revision;
        for (let step = 0; step < 34; step += 1) {
            revision = (await save(manager, revision, [own('own-abcd', step % 2 ? 'tasks' : 'weather')])).data.revision;
        }
        for (const type of ['alerts', 'my_focus', 'nearest_event', 'my_schedule', 'bookings_today', 'exceptions', 'leads_new']) {
            assert.equal((await save(manager, 0, [own('own-abcd', type)])).status, 409);
        }
        const history = await versions(manager);
        const numbers = history.map(item => item.revision).filter(Boolean);
        assert.deepEqual([numbers.length, numbers[0]], [30, revision]);
        assert.equal(history.length, 35);
        assert.deepEqual(await rows(animator), others);
    });

    await t.test('the choice of the dashboard follows the person and can be taken back', async () => {
        assert.equal((await api(animator, 'PUT', PAGES + '/view', { view: 'pages' })).status, 200);
        assert.equal((await read(animator)).view, 'pages');
        assert.equal((await read(second)).view, 'classic');
        assert.equal((await api(animator, 'PUT', PAGES + '/view', { view: 'other' })).status, 400);
        assert.equal((await api(animator, 'PUT', PAGES + '/view', { view: 'classic' })).status, 200);
        assert.equal((await read(animator)).view, 'classic');
    });

    await t.test('the pages of the browser agree with the server on two devices', async () => {
        const memory = () => { const items = new Map(); return { getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) }; };
        const deviceOf = name => createDashboardPages({
            request: async (method, path, body) => { const answer = await api(director, method, path, body); return { status: answer.status, body: answer.data }; },
            storage: memory(), userId: director.id, business: 'event_genix', device: () => name
        });
        const [phone, desktop] = [deviceOf('phone'), deviceOf('desktop')];
        const shown = store => types(store.getState().pages[0]);
        await Promise.all([phone.sync(), desktop.sync()]);
        assert.deepEqual([phone.getState().status, phone.getState().source, phone.getState().view], ['ready', 'template', 'classic']);
        const start = shown(phone);

        desktop.edit(pages => model.removeCard(pages, 'overview', start[0]));
        assert.equal(await desktop.finish(), true);
        phone.edit(pages => model.moveCard(pages, 'overview', start[1], 0));
        assert.equal(await phone.finish(), false);
        assert.deepEqual([phone.getState().conflict.revision, phone.getState().conflict.device], [1, 'desktop']);
        assert.equal(await phone.resolve('mine'), true);
        assert.deepEqual(await desktop.sync(), { replaced: true });
        assert.deepEqual([shown(desktop), desktop.getState().device, desktop.getState().revision], [[start[1], start[0], ...start.slice(2)], 'phone', 2]);

        // The variant of the computer is among the earlier ones and can be returned.
        const earlier = (await desktop.versions()).find(version => version.revision === 1);
        desktop.edit(() => earlier.pages);
        assert.equal(await desktop.finish(), true);
        await phone.sync();
        assert.deepEqual([shown(phone), phone.getState().revision], [start.slice(1), 3]);

        assert.equal(await phone.setView('pages'), true);
        await desktop.sync();
        assert.equal(desktop.getState().view, 'pages');
    });

    await t.test('a missing table is a failure, not an empty dashboard', async () => {
        await db.query('ALTER TABLE dashboard_page_versions RENAME TO dashboard_page_versions_away');
        try {
            assert.equal((await api(manager, 'GET', PAGES)).status, 503);
            assert.equal((await save(manager, 0, [own('own-abcd', 'tasks')])).status, 503);
            assert.equal((await api(manager, 'GET', '/api/dashboard/config')).status, 200, 'the old dashboard goes on');
        } finally {
            await db.query('ALTER TABLE dashboard_page_versions_away RENAME TO dashboard_page_versions');
        }
    });
});
