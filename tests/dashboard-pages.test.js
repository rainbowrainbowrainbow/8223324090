'use strict';

// Pages of the dashboard «Пазл» without a database. Storage: tests/integration/dashboard-pages.integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const model = require('../js/dashboard-pages-model');
const { arrange } = require('../js/dashboard-mosaic');
const { DEFAULT_WIDGETS } = require('../config/roles');
const { isKeptIn, isKnownCard, mayOpenCard, startingPages } = require('../services/dashboardPages');
const { classifyMigration } = require('../scripts/production-block-policy');

const page = (id, ...types) => ({ id, cards: types.map(type => ({ type, size: 's' })) });
const own = (id, name, ...types) => ({ ...page(id, ...types), name });
const typesOf = (pages, id) => pages.find(item => item.id === id).cards.map(card => card.type);

test('a set is always written in one way', () => {
    const { pages, problems } = model.normalizePages([
        { cards: [{ size: 'l', type: 'tasks', left: 4 }], name: '  Огляд ', id: 'overview', hidden: true },
        { id: 'own-k3f9', name: 'Свята\n на   вихідні', cards: [] }
    ]);
    assert.deepEqual(problems, []);
    assert.equal(JSON.stringify(pages), '[{"id":"overview","cards":[{"type":"tasks","size":"l"}]},{"id":"own-k3f9","name":"Свята на вихідні","cards":[]}]');
    assert.ok(model.samePages(pages, [{ cards: [{ type: 'tasks', size: 'l' }], id: 'overview' }, { cards: [], name: 'Свята на вихідні', id: 'own-k3f9' }]));
    assert.ok(!model.samePages(pages, pages.slice().reverse()), 'the order of pages matters');
});

test('what cannot be read is left out and named', () => {
    const codes = (input, options) => model.normalizePages(input, options).problems;
    for (const nothing of [undefined, null, [], {}, 'overview']) assert.deepEqual(codes(nothing), ['no_pages']);
    assert.deepEqual(codes([null, page('constructor'), page('own-AB'), { id: 'overview' }]), Array(4).fill('bad_page'));
    assert.deepEqual(codes([page('team'), page('team')]), ['repeated_page']);
    assert.deepEqual(codes([page('own-abcd')]), ['no_name']);
    assert.deepEqual(codes([page('team', 'tasks', 'tasks')]), ['repeated_card']);
    assert.deepEqual(codes([page('team', 'tasks', 'gone')], { isKnownCard: type => type !== 'gone' }), ['unknown_card']);
    const many = Array.from({ length: 14 }, (_, index) => own('own-abc' + index.toString(36), 'Сторінка'));
    const limited = model.normalizePages(many);
    assert.deepEqual([limited.pages.length, limited.problems], [12, ['too_many_pages']]);
    const crowded = model.normalizePages([page('team', ...Array.from({ length: 32 }, (_, index) => 'card_' + index))]);
    assert.deepEqual([crowded.pages[0].cards.length, crowded.problems], [30, ['too_many_cards']]);
});

test('a name never breaks the page or the database', () => {
    const name = value => model.normalizePages([own('own-abcd', value)]).pages[0]?.name;
    assert.equal(name('Свята 🎂'), 'Свята 🎂');
    assert.equal(name('Свята \ud83c'), 'Свята');
    assert.equal(name('я\u0000к'), 'я к');
    assert.equal([...name('🎂'.repeat(60))].length, 40);
    assert.equal(name('   '), undefined);
    assert.equal(name(42), undefined);
});

test('pages can be added, renamed, moved and removed', () => {
    const start = [page('overview', 'tasks'), page('team', 'weather')];
    const id = model.ownPageId();
    const added = model.addPage(start, { id, name: 'Мої справи' });
    assert.deepEqual(added.map(model.pageName), ['Огляд', 'Команда', 'Мої справи']);
    assert.equal(model.addPage(added, { id, name: 'Ще одна' }), added);
    assert.equal(model.addPage(start, { id: 'own-abcd', name: ' ' }), start);
    assert.deepEqual(model.addPage([page('team')], page('overview', 'tasks'))[1], page('overview', 'tasks'), 'a starting page comes back with its cards');
    assert.equal(model.pageName(model.renamePage(added, 'team', 'Люди')[1]), 'Люди');
    assert.equal(model.pageName(model.renamePage(model.renamePage(added, 'team', 'Люди'), 'team', '')[1]), 'Команда');
    assert.equal(model.renamePage(added, id, '  '), added);
    assert.deepEqual(model.movePage(added, id, 0).map(item => item.id), [id, 'overview', 'team']);
    assert.equal(model.movePage(added, id, 3), added);
    assert.deepEqual(model.removePage(added, 'overview').map(item => item.id), ['team', id]);
    assert.equal(model.removePage([page('team')], 'team').length, 1, 'the last page stays');
    assert.deepEqual(start, [page('overview', 'tasks'), page('team', 'weather')], 'the first set is untouched');
    const ids = new Set(Array.from({ length: 300 }, () => model.ownPageId()));
    assert.ok([...ids].every(value => /^own-[a-z0-9]{8}$/.test(value)) && ids.size > 295);
});

test('cards can be added, moved, resized and removed on one page only', () => {
    const start = [page('overview', 'tasks', 'weather', 'alerts'), page('team', 'tasks')];
    assert.deepEqual(typesOf(model.moveCard(start, 'overview', 'alerts', 0), 'overview'), ['alerts', 'tasks', 'weather']);
    assert.deepEqual(typesOf(model.moveCard(start, 'overview', 'tasks', 2), 'overview'), ['weather', 'alerts', 'tasks']);
    for (const wrong of [-1, 3]) assert.ok(model.samePages(model.moveCard(start, 'overview', 'tasks', wrong), start));
    assert.ok(model.samePages(model.moveCard(start, 'overview', 'nobody', 0), start));
    const added = model.addCard(start, 'team', { type: 'weather', size: 'm' });
    assert.deepEqual(typesOf(added, 'team'), ['tasks', 'weather']);
    assert.ok(model.samePages(model.addCard(added, 'team', { type: 'weather' }), added));
    const removed = model.removeCard(added, 'overview', 'tasks');
    assert.deepEqual([typesOf(removed, 'overview'), typesOf(removed, 'team')], [['weather', 'alerts'], ['tasks', 'weather']]);
    assert.deepEqual(model.resizeCard(start, 'team', 'tasks', 'x')[1].cards, [{ type: 'tasks', size: 'x' }]);
});

test('every role starts with cards it may open, and money only where it is allowed', () => {
    for (const role of Object.keys(DEFAULT_WIDGETS)) {
        const user = { id: 1, username: 'synthetic', role };
        const pages = startingPages(user);
        assert.deepEqual(model.normalizePages(pages, { isKnownCard }), { pages, problems: [] }, role);
        assert.equal(pages[0].id, 'overview');
        for (const item of pages) {
            assert.ok(item.cards.length > 1, `${role}: ${item.id} has ${item.cards.length}`);
            assert.equal(arrange(item.cards, { columns: 6, rows: 4 }).length, 1, `${role}: ${item.id} fits one screen of a big monitor`);
            for (const card of item.cards) {
                assert.equal(mayOpenCard(user, card.type), true, `${role}: ${card.type}`);
                assert.ok(model.SIZES.includes(card.size), card.type);
            }
        }
    }
    const pageIds = role => startingPages({ id: 1, username: 'synthetic', role }).map(item => item.id);
    assert.deepEqual(pageIds('director'), ['overview', 'team', 'business']);
    assert.deepEqual(pageIds('animator'), ['overview']);
    const denied = startingPages({ id: 1, username: 'synthetic', role: 'director', actionDenylist: ['dashboard.widget.finance_today'] });
    assert.ok(!denied.some(item => item.cards.some(card => card.type === 'finance_today')), 'a personal ban is respected');
});

test('a business starts without a card that has no source there', () => {
    const director = { id: 1, username: 'synthetic', role: 'director' };
    const team = business => startingPages(director, business).find(item => item.id === 'team').cards.map(card => card.type);
    assert.equal(team('event_genix')[0], 'attendance_today');
    assert.equal(team('dar')[0], 'staff_today', 'the journal of arrivals is kept for the park only');
    assert.ok(!startingPages(director, 'dar').some(item => item.cards.some(card => card.type === 'attendance_today')));

    // The modules of a business with its own members are chosen by its owner; a list that is switched off refuses to open.
    const member = businessModules => ({ ...director, businessMembershipAccess: { membershipEnabled: true, registry: [],
        memberships: [{ businessContext: 'event_genix', accessMode: 'membership', businessModules }] } });
    const kept = modules => ['leads_new', 'funnel', 'tasks', 'weather'].filter(type => isKeptIn(member(modules), 'event_genix', type));
    assert.deepEqual(kept(['dashboard', 'leads', 'tasks']), ['leads_new', 'funnel', 'tasks', 'weather']);
    assert.deepEqual(kept(['dashboard', 'tasks']), ['tasks', 'weather']);
});

test('the migration only adds empty tables', () => {
    const file = '564_dashboard_page_versions.sql';
    const sql = fs.readFileSync(path.join(__dirname, '../db/migrations', file), 'utf8');
    const verdict = classifyMigration('db/migrations/' + file, sql);
    assert.deepEqual([verdict.kind, verdict.red, verdict.destructive], ['schema', false, false]);
    assert.doesNotMatch(sql.replace(/^--.*$/gm, ''), /dashboard_configs|\b(INSERT|UPDATE|ALTER)\b/i);
});
