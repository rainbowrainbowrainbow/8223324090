'use strict';

// Pages of the dashboard «Пазл» on one device, against a small copy of the server's rules.
// The same store against the real server: tests/integration/dashboard-pages.integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../js/dashboard-pages-model');
const { createDashboardPages, pageRequest, rememberedView } = require('../js/dashboard-pages-store');

const card = type => ({ type, size: 's' });
const page = (id, ...types) => ({ id, cards: types.map(card) });
const START = [page('overview', 'tasks', 'weather'), page('team', 'team_online')];
const typesOf = pages => pages[0].cards.map(item => item.type).join(' ');
const add = type => pages => model.addCard(pages, 'overview', card(type));

function memory() {
    const items = new Map();
    return { getItem: key => items.get(key) ?? null, setItem: (key, value) => { items.set(key, value); }, items };
}

/** One saved set with revisions, like /api/dashboard/pages. `down` answers instead of it (`downFor`: one method only); `hold` keeps answers back. */
function fakeServer() {
    const server = { saved: null, view: 'classic', cards: ['tasks', 'weather', 'funnel', 'team_online'], calls: [], down: null, downFor: null, hold: null };
    server.request = async (method, path, body, options) => {
        server.calls.push(method);
        server.last = { path, body, options };
        if (server.hold) await server.hold;
        const down = !server.downFor || server.downFor === method ? server.down : null;
        if (down === 'offline') throw new TypeError('Failed to fetch');
        if (down) return { status: down, body: { error: 'Причина' } };
        if (path.endsWith('/view')) { server.view = body.view; return { status: 200, body: {} }; }
        if (path.endsWith('/versions')) return { status: 200, body: { versions: [server.saved] } };
        if (method === 'GET') {
            return { status: 200, body: {
                view: server.view, source: server.saved ? 'saved' : 'template', revision: 0, savedAt: null, device: null, pages: START, ...server.saved,
                template: START, cards: server.cards.map(type => ({ type, title: type, available: true })), limits: model.LIMITS
            } };
        }
        if (server.saved && model.samePages(server.saved.pages, body.pages)) return { status: 200, body: server.saved };
        if ((server.saved?.revision || 0) !== body.baseRevision) return { status: 409, body: { current: server.saved } };
        server.saved = { revision: body.baseRevision + 1, savedAt: 'now', device: body.device, pages: body.pages };
        return { status: 200, body: server.saved };
    };
    return server;
}

function deviceOf(server, { name = 'phone', storage = memory(), business = 'event_genix' } = {}) {
    const states = [];
    const store = createDashboardPages({ request: server.request, storage, userId: 7, business, device: () => name, onChange: state => states.push(state) });
    return Object.assign(store, { storage, states, shown: () => typesOf(store.getState().pages) });
}

test('a finished change is saved once and stands on another device', async () => {
    const server = fakeServer();
    const phone = deviceOf(server);
    assert.equal(phone.getState().status, 'loading');
    await phone.sync();
    assert.deepEqual([phone.getState().status, phone.getState().source, phone.shown()], ['ready', 'template', 'tasks weather']);

    phone.edit(add('funnel'));
    phone.edit(pages => model.moveCard(pages, 'overview', 'funnel', 0));
    assert.equal(server.calls.join(), 'GET', 'nothing is sent while the person is still arranging');
    assert.equal(await phone.finish(), true);
    assert.deepEqual([server.calls.join(), server.saved.revision, server.saved.device], ['GET,PUT', 1, 'phone']);
    assert.deepEqual([phone.getState().dirty, phone.getState().canUndo, phone.getState().source], [false, false, 'saved']);
    await phone.finish();
    assert.equal(server.calls.length, 2, 'without a change there is nothing to save');

    const desktop = deviceOf(server, { name: 'desktop' });
    await desktop.sync();
    assert.equal(desktop.shown(), 'funnel tasks weather');
});

test('steps back and a full cancel return what was there', async () => {
    const server = fakeServer();
    const phone = deviceOf(server);
    await phone.sync();
    assert.equal(phone.edit(pages => model.removeCard(pages, 'overview', 'not_here')), false, 'an impossible change is not a step');
    phone.edit(add('funnel'));
    phone.edit(pages => model.removeCard(pages, 'overview', 'tasks'));
    phone.undo();
    assert.equal(phone.shown(), 'tasks weather funnel');
    phone.undo();
    assert.deepEqual([phone.shown(), phone.getState().dirty, phone.getState().canUndo], ['tasks weather', false, false]);

    // The phone was locked in the middle: the change is already saved, and «Скасувати» returns the set all the same.
    phone.edit(add('funnel'));
    await phone.save({ leaving: true });
    assert.deepEqual([server.saved.revision, server.last.options.leaving], [1, true]);
    await phone.cancel();
    assert.deepEqual([phone.shown(), typesOf(server.saved.pages), server.saved.revision], ['tasks weather', 'tasks weather', 2]);
});

for (const [name, later, result] of [
    ['a step back', () => {}, 'tasks weather'],
    ['a step back and another card', phone => phone.edit(add('team_online')), 'tasks weather team_online']
]) {
    test(`${name} while a save is on its way is not lost`, async () => {
        const server = fakeServer();
        const phone = deviceOf(server);
        await phone.sync();
        phone.edit(add('funnel'));
        let answer;
        server.hold = new Promise(resolve => { answer = resolve; });
        const saving = phone.save();
        assert.equal(phone.getState().saving, 'saving');
        phone.undo();
        later(phone);
        server.hold = null;
        answer();
        await saving;
        assert.deepEqual([phone.shown(), phone.getState().dirty], [result, true]);
        await phone.finish();
        assert.deepEqual([typesOf(server.saved.pages), server.saved.revision], [result, 2]);
    });
}

test('saves asked for at the same time are one version', async () => {
    const server = fakeServer();
    const phone = deviceOf(server);
    await phone.sync();
    phone.edit(add('funnel'));
    await Promise.all([phone.save(), phone.save(), phone.finish()]);
    assert.equal(server.saved.revision, 1);
});

test('without a connection the set is kept on the device and goes later by itself', async () => {
    const server = fakeServer();
    const storage = memory();
    const phone = deviceOf(server, { storage });
    await phone.sync();
    server.down = 'offline';
    phone.edit(add('funnel'));
    assert.equal(await phone.finish(), false);
    assert.deepEqual([phone.getState().saving, phone.getState().dirty], ['waiting', true]);

    // The tab was closed. The next visit shows the arrangement at once, still without a connection.
    const again = deviceOf(server, { storage });
    assert.deepEqual([again.getState().status, again.getState().fresh, again.shown()], ['ready', false, 'tasks weather funnel']);
    await again.sync();
    assert.deepEqual([again.getState().status, again.getState().fresh], ['ready', false]);
    server.down = null;
    await again.sync();
    assert.deepEqual([server.saved.revision, again.getState().dirty, again.getState().saving, again.getState().fresh], [1, false, 'idle', true]);
});

for (const [choice, result] of [['theirs', 'tasks'], ['mine', 'tasks weather funnel']]) {
    test(`another device was faster and the person takes ${choice}`, async () => {
        const server = fakeServer();
        const [phone, desktop] = [deviceOf(server), deviceOf(server, { name: 'desktop' })];
        await Promise.all([phone.sync(), desktop.sync()]);
        desktop.edit(pages => model.removeCard(pages, 'overview', 'weather'));
        await desktop.finish();

        phone.edit(add('funnel'));
        await phone.finish();
        assert.deepEqual([phone.getState().conflict.device, typesOf(phone.getState().conflict.pages)], ['desktop', 'tasks']);
        const calls = server.calls.length;
        assert.equal(await phone.save(), false);
        assert.deepEqual([typesOf(server.saved.pages), server.calls.length], ['tasks', calls], 'nothing goes until the person has answered');

        assert.equal(await phone.resolve(choice), true);
        assert.deepEqual([phone.shown(), typesOf(server.saved.pages)], [result, result]);
        assert.deepEqual([phone.getState().conflict, phone.getState().dirty, phone.getState().canUndo], [null, false, false]);
    });
}

for (const choice of ['mine', 'theirs']) {
    test(`a step back during the question leaves an answer to give: ${choice}`, async () => {
        const server = fakeServer();
        const [phone, desktop] = [deviceOf(server), deviceOf(server, { name: 'desktop' })];
        await Promise.all([phone.sync(), desktop.sync()]);
        desktop.edit(pages => model.removeCard(pages, 'overview', 'weather'));
        await desktop.finish();
        phone.edit(add('funnel'));
        await phone.save({ leaving: true });
        phone.undo();
        assert.deepEqual([phone.getState().dirty, phone.shown(), Boolean(phone.getState().conflict)], [false, 'tasks weather', true]);

        // «Mine» is what the person sees on this device.
        const kept = choice === 'mine' ? 'tasks weather' : 'tasks';
        assert.equal(await phone.resolve(choice), true);
        assert.deepEqual([phone.shown(), typesOf(server.saved.pages), phone.getState().conflict, phone.getState().dirty], [kept, kept, null, false]);
    });
}

test('the question is about the newest set, also when a third device has saved meanwhile', async () => {
    const server = fakeServer();
    const [phone, desktop] = [deviceOf(server), deviceOf(server, { name: 'desktop' })];
    await Promise.all([phone.sync(), desktop.sync()]);
    desktop.edit(add('team_online'));
    await desktop.finish();
    phone.edit(add('funnel'));
    await phone.finish();
    desktop.edit(pages => model.removeCard(pages, 'overview', 'weather'));
    await desktop.finish();
    await phone.sync();
    assert.deepEqual([phone.getState().conflict.revision, typesOf(phone.getState().conflict.pages)], [2, 'tasks team_online']);
    assert.equal(await phone.resolve('theirs'), true);
    assert.deepEqual([phone.shown(), phone.getState().revision], ['tasks team_online', 2]);
});

test('an unsent draft meets a newer set with a question, not with a silent win', async () => {
    const server = fakeServer();
    const storage = memory();
    const phone = deviceOf(server, { storage });
    await phone.sync();
    phone.edit(add('funnel'));
    const desktop = deviceOf(server, { name: 'desktop' });
    await desktop.sync();
    desktop.edit(add('team_online'));
    await desktop.finish();

    // The phone has already heard about the newer set, but could not send its own and went on arranging.
    Object.assign(server, { down: 'offline', downFor: 'PUT' });
    await phone.sync();
    assert.equal(phone.getState().revision, 1);
    phone.edit(pages => model.removeCard(pages, 'overview', 'weather'));
    server.down = null;

    const again = deviceOf(server, { storage });
    await again.sync();
    assert.deepEqual([again.shown(), typesOf(again.getState().conflict.pages)], ['tasks funnel', 'tasks weather team_online']);
});

test('a set changed elsewhere appears on return to the tab', async () => {
    const server = fakeServer();
    const [phone, desktop] = [deviceOf(server), deviceOf(server, { name: 'desktop' })];
    assert.deepEqual(await phone.sync(), { replaced: false }, 'the first answer of a visit is no news');
    phone.edit(add('team_online'));
    await phone.save({ leaving: true });
    await desktop.sync();
    desktop.edit(add('funnel'));
    await desktop.finish();
    assert.deepEqual(await phone.sync(), { replaced: true });
    assert.deepEqual([phone.shown(), phone.getState().device], ['tasks weather team_online funnel', 'desktop']);
    assert.equal(phone.getState().canUndo, false, 'a step back would remove the change of the other device');
    assert.deepEqual(await phone.sync(), { replaced: false });
});

test('an old answer does not replace what was saved meanwhile', async () => {
    const server = fakeServer();
    const phone = deviceOf(server);
    await phone.sync();
    const before = await server.request('GET', '/api/dashboard/pages');
    let answer;
    const slow = createDashboardPages({
        request: (method, ...rest) => (method === 'GET' ? new Promise(resolve => { answer = () => resolve(before); }) : server.request(method, ...rest)),
        storage: phone.storage, userId: 7, business: 'event_genix'
    });
    const syncing = slow.sync();
    await Promise.resolve();
    slow.edit(add('funnel'));
    await slow.finish();
    answer();
    await syncing;
    assert.deepEqual([typesOf(slow.getState().pages), slow.getState().revision], ['tasks weather funnel', 1]);
});

test('a card that has left the CRM leaves the draft too', async () => {
    const server = fakeServer();
    const storage = memory();
    const phone = deviceOf(server, { storage });
    await phone.sync();
    server.down = 'offline';
    phone.edit(add('funnel'));
    phone.edit(add('team_online'));
    server.down = null;
    server.cards = server.cards.filter(type => type !== 'funnel');
    const again = deviceOf(server, { storage });
    await again.sync();
    assert.equal(typesOf(server.saved.pages), 'tasks weather team_online');
});

test('when the server has lost the set, the device returns it without a question', async () => {
    const server = fakeServer();
    const phone = deviceOf(server);
    await phone.sync();
    phone.edit(add('funnel'));
    await phone.finish();
    server.saved = null;
    phone.edit(add('team_online'));
    await phone.finish();
    assert.deepEqual([server.saved.revision, phone.getState().conflict, phone.shown()], [1, null, 'tasks weather funnel team_online']);
});

test('no right, a failure and a refused set are different states', async () => {
    const server = fakeServer();
    for (const [down, status] of [[403, 'refused'], [404, 'refused'], [500, 'failed'], ['offline', 'failed']]) {
        server.down = down;
        const phone = deviceOf(server);
        await phone.sync();
        assert.equal(phone.getState().status, status, String(down));
        assert.equal(phone.edit(add('funnel')), false, 'there is nothing to change yet');
    }
    server.down = null;
    const phone = deviceOf(server);
    await phone.sync();
    for (const [down, saving, error] of [[400, 'failed', 'Причина'], [503, 'waiting', ''], [429, 'waiting', ''], ['offline', 'waiting', '']]) {
        phone.edit(add('funnel'));
        server.down = down;
        await phone.save();
        assert.deepEqual([phone.getState().saving, phone.getState().error, phone.getState().dirty], [saving, error, true], String(down));
        phone.undo();
        assert.deepEqual([phone.getState().saving, phone.getState().error, phone.getState().dirty], ['idle', '', false], 'nothing is left to send');
    }
});

test('the chosen dashboard is remembered for the person, the pages for the person and the business', async () => {
    const server = fakeServer();
    const storage = memory();
    const phone = deviceOf(server, { storage });
    await phone.sync();
    assert.equal(rememberedView(storage, 7), 'classic');
    assert.equal(await phone.setView('pages'), true);
    assert.deepEqual([rememberedView(storage, 7), rememberedView(storage, 8), phone.getState().view], ['pages', null, 'pages']);
    phone.edit(add('funnel'));
    assert.equal(deviceOf(server, { storage, business: 'dar' }).getState().status, 'loading', 'another business has a set of its own');
    server.down = 403;
    await phone.sync();
    assert.equal(rememberedView(storage, 7), 'classic', 'a refused account opens the old dashboard at once');
    server.down = 'offline';
    assert.equal(await phone.setView('pages'), false);
    assert.equal(await phone.versions(), null);
});

test('a storage that refuses does not stop the page', async () => {
    const refuse = () => { throw new Error('QuotaExceededError'); };
    const phone = deviceOf(fakeServer(), { storage: { getItem: refuse, setItem: refuse } });
    await phone.sync();
    phone.edit(add('funnel'));
    assert.equal(await phone.finish(), true);
});

test('the request names one business and leaves the scope of the page aside', async () => {
    const sent = [];
    const request = pageRequest('dar', async (...args) => { sent.push(args); return { status: 200, json: async () => ({ ok: 1 }) }; });
    assert.deepEqual(await request('PUT', '/api/dashboard/pages', { baseRevision: 0 }, { leaving: true }), { status: 200, body: { ok: 1 } });
    const [address, options] = sent[0];
    assert.equal(address, '/api/dashboard/pages?businessContext=dar');
    assert.deepEqual([options.method, options.keepalive, options.authBusinessScope, options.body], ['PUT', true, false, '{"baseRevision":0}']);
    assert.deepEqual(await pageRequest('dar', async () => null)('GET', '/api/dashboard/pages'), { status: 0 }, 'the account has changed meanwhile');
});
