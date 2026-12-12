'use strict';

// Dashboard П-5 = C / D-06: internal team announcements (owner + HR publish, audience by role).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const ROOT = path.resolve(__dirname, '..');
// Routes read the real clock, so fixtures are relative to it.
const NOW = new Date(Math.floor(Date.now() / 1000) * 1000);
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const at = offsetMs => new Date(NOW.getTime() + offsetMs).toISOString();

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules(paths) {
    paths.forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

function listen(app) {
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
    });
}

/**
 * In-memory `team_announcements` that evaluates the WHERE clauses the service builds
 * (business scope, live window, audience overlap), so tests check behaviour, not SQL text.
 */
function createFakeDb(seed = []) {
    const rows = seed.map((row, index) => ({
        id: index + 1, business_context: 'event_genix', body: '', audience_roles: [], pinned: false,
        starts_at: new Date(NOW.getTime() - HOUR), ends_at: null, created_by: 1, created_at: new Date(NOW.getTime() - HOUR),
        archived_at: null, archived_by: null, ...row
    }));
    const queries = [];
    const users = new Map([[1, { name: 'Власник', username: 'owner' }], [2, { name: 'Олена HR', username: 'hr' }]]);

    function param(text, params, pattern) {
        const match = text.match(pattern);
        return match ? params[Number(match[1]) - 1] : undefined;
    }
    function businessFilter(text, params) {
        const many = param(text, params, /COALESCE\(ta\.business_context, 'event_genix'\) = ANY\(\$(\d+)::text\[\]\)/);
        if (many) return row => many.includes(row.business_context || 'event_genix');
        const one = param(text, params, /COALESCE\(ta\.business_context, 'event_genix'\) = \$(\d+)/);
        return row => (row.business_context || 'event_genix') === one;
    }

    async function query(sql, params = []) {
        const text = String(sql).replace(/\s+/g, ' ').trim();
        queries.push({ text, params });
        if (/^SELECT .* FROM team_announcements ta LEFT JOIN users u/.test(text)) {
            const inBusiness = businessFilter(text, params);
            const nowParam = param(text, params, /ta\.starts_at <= \$(\d+)/);
            const roles = param(text, params, /ta\.audience_roles && \$(\d+)::text\[\]/);
            const limit = params[params.length - 1];
            const matched = rows
                .filter(row => !row.archived_at && inBusiness(row))
                .filter(row => !nowParam || (row.starts_at <= nowParam && (!row.ends_at || row.ends_at > nowParam)))
                .filter(row => !roles || row.audience_roles.length === 0 || row.audience_roles.some(role => roles.includes(role)))
                .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (b.starts_at - a.starts_at) || (b.id - a.id));
            return {
                rows: matched.slice(0, limit).map(row => ({
                    ...row,
                    author_name: users.get(row.created_by)?.name || null,
                    author_username: users.get(row.created_by)?.username || null,
                    total_count: String(matched.length)
                }))
            };
        }
        if (/^INSERT INTO team_announcements/.test(text)) {
            const [businessContext, title, body, audienceRoles, pinned, startsAt, endsAt, createdBy] = params;
            const row = { id: rows.length + 1, business_context: businessContext, title, body, audience_roles: audienceRoles, pinned,
                starts_at: startsAt, ends_at: endsAt, created_by: createdBy, created_at: NOW, archived_at: null, archived_by: null };
            rows.push(row);
            return { rows: [row] };
        }
        if (/^UPDATE team_announcements ta SET archived_at = now\(\), archived_by = \$2/.test(text)) {
            const inBusiness = businessFilter(text, params);
            const row = rows.find(item => item.id === params[0] && !item.archived_at && inBusiness(item));
            if (!row) return { rows: [] };
            row.archived_at = NOW;
            row.archived_by = params[1];
            return { rows: [row] };
        }
        throw new Error(`Unexpected query: ${text}`);
    }
    return { rows, queries, query };
}

const ROUTE_MODULES = ['../routes/team-announcements', '../routes/dashboard', '../middleware/auth', '../db'];

async function startApp({ db, user }) {
    clearModules(ROUTE_MODULES);
    installMock('../db', { pool: db, query: db.query });
    const realAuth = require('../middleware/auth');
    installMock('../middleware/auth', {
        ...realAuth,
        authenticateToken: (req, res, next) => { req.user = user; next(); }
    });
    const app = express();
    app.use(express.json());
    app.use('/api/team-announcements', require('../routes/team-announcements'));
    app.use('/api/dashboard', require('../routes/dashboard'));
    const { server, baseUrl } = await listen(app);
    return {
        baseUrl,
        close: () => new Promise(resolve => server.close(resolve)),
        request: async (method, url, body) => {
            const res = await fetch(`${baseUrl}${url}`, {
                method,
                headers: body ? { 'content-type': 'application/json' } : {},
                body: body ? JSON.stringify(body) : undefined
            });
            return { status: res.status, body: await res.json() };
        }
    };
}

function user(role, overrides = {}) {
    return { id: role === 'hr' ? 2 : 1, username: role, name: role, role, ...overrides };
}

test.after(() => clearModules(ROUTE_MODULES));

// ── validation ──────────────────────────────────────────────

test('input: title is required and trimmed, audience "all" is an empty list, roles are known roles only', () => {
    const svc = require('../services/teamAnnouncements');
    const ok = svc.normalizeAnnouncementInput({ title: '  Збори   о 18:00 ', body: ' Зала 2 ', audienceRoles: 'all' }, { now: NOW });
    assert.deepEqual(ok.errors, []);
    assert.equal(ok.value.title, 'Збори о 18:00');
    assert.equal(ok.value.body, 'Зала 2');
    assert.deepEqual(ok.value.audienceRoles, []);
    assert.equal(ok.value.startsAt.toISOString(), NOW.toISOString());

    const bad = svc.normalizeAnnouncementInput({ title: ' ', audienceRoles: ['animator', 'pirate'] }, { now: NOW });
    assert.deepEqual(bad.errors.map(e => `${e.field}:${e.code}`).sort(), ['audienceRoles:unknown_role', 'title:required']);

    const empty = svc.normalizeAnnouncementInput({ title: 'x', audienceRoles: [] }, { now: NOW });
    assert.deepEqual(empty.errors.map(e => e.code), ['required'], 'an explicit empty role list is a mistake, not "all"');

    const tooLong = svc.normalizeAnnouncementInput({ title: 'x'.repeat(svc.TITLE_MAX + 1), body: 'y'.repeat(svc.BODY_MAX + 1) }, { now: NOW });
    assert.deepEqual(tooLong.errors.map(e => `${e.field}:${e.code}`).sort(), ['body:too_long', 'title:too_long']);
});

test('input: the window must end after its start and in the future', () => {
    const svc = require('../services/teamAnnouncements');
    const before = svc.normalizeAnnouncementInput({ title: 'x', startsAt: at(2 * DAY), endsAt: at(DAY) }, { now: NOW });
    assert.ok(before.errors.some(e => e.code === 'before_start'));
    const past = svc.normalizeAnnouncementInput({ title: 'x', startsAt: at(-10 * DAY), endsAt: at(-DAY) }, { now: NOW });
    assert.ok(past.errors.some(e => e.code === 'in_past'));
    const garbage = svc.normalizeAnnouncementInput({ title: 'x', startsAt: 'soon' }, { now: NOW });
    assert.ok(garbage.errors.some(e => e.field === 'startsAt' && e.code === 'invalid_date'));
    const fine = svc.normalizeAnnouncementInput({ title: 'x', audienceRoles: ['animator', 'creator'], endsAt: at(8 * DAY), pinned: true }, { now: NOW });
    assert.deepEqual(fine.errors, []);
    assert.deepEqual(fine.value.audienceRoles, ['creator', 'animator'], 'stored highest role first');
    assert.equal(fine.value.pinned, true);
});

// ── reading: audience, window, business ─────────────────────

function readerSeed() {
    return [
        { title: 'Усім: прибирання', audience_roles: [] },
        { title: 'Аніматорам: костюми', audience_roles: ['animator'] },
        { title: 'Кухні: меню', audience_roles: ['cook', 'head_chef'] },
        { title: 'Закріплене для всіх', pinned: true, starts_at: new Date(NOW.getTime() - 5 * HOUR) },
        { title: 'Ще не почалось', starts_at: new Date(NOW.getTime() + HOUR) },
        { title: 'Вже скінчилось', starts_at: new Date(NOW.getTime() - 5 * HOUR), ends_at: new Date(NOW.getTime() - HOUR) },
        { title: 'Архів', archived_at: new Date(NOW.getTime() - HOUR) },
        { title: 'Інший бізнес', business_context: 'maysternya_doli' }
    ];
}

test('reader sees live posts for any of their roles (primary + extra) in the active business, pinned first', async () => {
    const svc = require('../services/teamAnnouncements');
    const db = createFakeDb(readerSeed());
    const scope = { mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'] };

    const animator = await svc.listAnnouncements(db, { user: { role: 'animator' }, businessScope: scope, now: NOW, limit: 50 });
    assert.deepEqual(animator.items.map(i => i.title), ['Закріплене для всіх', 'Аніматорам: костюми', 'Усім: прибирання']);
    assert.equal(animator.items[0].priority, 'high', 'pinned keeps the old renderer highlight');
    assert.equal(animator.items[0].authorName, 'Власник');

    const cookAnimator = await svc.listAnnouncements(db, { user: { role: 'cook', extra_roles: ['animator'] }, businessScope: scope, now: NOW, limit: 50 });
    assert.deepEqual(cookAnimator.items.map(i => i.title).sort(),
        ['Аніматорам: костюми', 'Закріплене для всіх', 'Кухні: меню', 'Усім: прибирання'].sort());

    const otherBusiness = await svc.listAnnouncements(db, {
        user: { role: 'animator' }, businessScope: { mode: 'single', activeContext: 'maysternya_doli', selectedContexts: ['maysternya_doli'] }, now: NOW, limit: 50
    });
    assert.deepEqual(otherBusiness.items.map(i => i.title), ['Інший бізнес']);
});

test('dashboard payload: at most five posts, "Ще N" count, canPublish flag and no park speaker section yet (Q-A)', async () => {
    const svc = require('../services/teamAnnouncements');
    const seed = Array.from({ length: 8 }, (_, i) => ({ title: `Пост ${i + 1}`, starts_at: new Date(NOW.getTime() - (i + 1) * HOUR) }));
    const db = createFakeDb(seed);
    const data = await svc.loadDashboardWidget(db, {
        user: { role: 'admin' }, businessScope: { mode: 'single', selectedContexts: ['event_genix'] }, canPublish: false, now: NOW
    });
    assert.equal(data.announcements.length, svc.DASHBOARD_LIMIT);
    assert.equal(data.total, 8);
    assert.equal(data.moreCount, 3);
    assert.equal(data.canPublish, false);
    assert.deepEqual(data.sections, []);
    assert.equal(data.meta.source, 'team_announcements');
    assert.equal(data.meta.parkSpeaker, 'not_built_q_a');
});

test('GET /api/dashboard/widgets/announcements reads team_announcements, never the park speaker table', async () => {
    const db = createFakeDb(readerSeed());
    const app = await startApp({ db, user: user('animator') });
    try {
        const res = await app.request('GET', '/api/dashboard/widgets/announcements');
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.deepEqual(res.body.data.announcements.map(i => i.title), ['Закріплене для всіх', 'Аніматорам: костюми', 'Усім: прибирання']);
        assert.equal(res.body.data.canPublish, false);
        assert.ok(db.queries.length > 0);
        assert.ok(db.queries.every(q => !/FROM announcements\b/.test(q.text)), 'speaker promo table must not be read');
    } finally {
        await app.close();
    }
});

// ── publish rights ──────────────────────────────────────────

test('creator and hr publish by default; manager and animator get 403; an explicit allow grants it', async () => {
    const body = { title: 'Збори команди', body: 'У п\'ятницю', audienceRoles: ['animator', 'admin'] };
    for (const role of ['creator', 'hr']) {
        const db = createFakeDb();
        const app = await startApp({ db, user: user(role) });
        try {
            const res = await app.request('POST', '/api/team-announcements', body);
            assert.equal(res.status, 201, `${role}: ${JSON.stringify(res.body)}`);
            assert.equal(res.body.announcement.title, 'Збори команди');
            assert.deepEqual(res.body.announcement.audienceRoles, ['admin', 'animator']);
            assert.equal(res.body.announcement.businessContext, 'event_genix');
            assert.equal(db.rows.length, 1);
        } finally {
            await app.close();
        }
    }
    for (const role of ['manager', 'animator', 'director']) {
        const db = createFakeDb();
        const app = await startApp({ db, user: user(role) });
        try {
            const res = await app.request('POST', '/api/team-announcements', body);
            assert.equal(res.status, 403, role);
            assert.equal(db.rows.length, 0);
            const list = await app.request('GET', '/api/team-announcements?manage=1');
            assert.equal(list.status, 200);
            assert.equal(list.body.canPublish, false);
            assert.equal(list.body.manage, false, `${role}: manage view needs the publish action`);
            assert.deepEqual(list.body.audienceOptions, []);
        } finally {
            await app.close();
        }
    }
    const db = createFakeDb();
    const app = await startApp({ db, user: user('manager', { action_allowlist: ['team.announcements.publish'] }) });
    try {
        const res = await app.request('POST', '/api/team-announcements', body);
        assert.equal(res.status, 201, 'owner can grant the action to another account');
    } finally {
        await app.close();
    }
});

test('an explicit deny removes the default hr right', async () => {
    const db = createFakeDb();
    const app = await startApp({ db, user: user('hr', { action_denylist: ['team.announcements.publish'] }) });
    try {
        const res = await app.request('POST', '/api/team-announcements', { title: 'x' });
        assert.equal(res.status, 403);
    } finally {
        await app.close();
    }
});

test('invalid publish answers 400 with field errors and writes nothing', async () => {
    const db = createFakeDb();
    const app = await startApp({ db, user: user('hr') });
    try {
        const res = await app.request('POST', '/api/team-announcements', { title: '', audienceRoles: ['pirate'] });
        assert.equal(res.status, 400);
        assert.equal(res.body.code, 'TEAM_ANNOUNCEMENT_INVALID');
        assert.ok(Array.isArray(res.body.details) && res.body.details.length === 2);
        assert.equal(db.rows.length, 0);
    } finally {
        await app.close();
    }
});

test('publishing needs one writable business: the all-business scope is read-only', async () => {
    const db = createFakeDb();
    const owner = user('creator', { business_contexts: ['event_genix', 'maysternya_doli'] });
    const app = await startApp({ db, user: owner });
    try {
        const res = await app.request('POST', '/api/team-announcements?businessScope=all', { title: 'x' });
        assert.equal(res.status, 403);
        assert.equal(res.body.code, 'business_scope_read_only');
        assert.equal(db.rows.length, 0);

        const second = await app.request('POST', '/api/team-announcements?businessContext=maysternya_doli', { title: 'Для Майстерні' });
        assert.equal(second.status, 201, JSON.stringify(second.body));
        assert.equal(second.body.announcement.businessContext, 'maysternya_doli');
    } finally {
        await app.close();
    }
});

test('publisher manage view lists scheduled and ended posts of the business, any audience, with audience options', async () => {
    const db = createFakeDb(readerSeed());
    const app = await startApp({ db, user: user('hr') });
    try {
        const reader = await app.request('GET', '/api/team-announcements');
        assert.equal(reader.status, 200);
        assert.deepEqual(reader.body.items.map(i => i.title).sort(), ['Закріплене для всіх', 'Усім: прибирання'].sort(),
            'without ?manage the publisher reads like everyone else');
        const manage = await app.request('GET', '/api/team-announcements?manage=1');
        assert.equal(manage.body.manage, true);
        assert.equal(manage.body.canPublish, true);
        assert.deepEqual(manage.body.items.map(i => i.title).sort(),
            ['Аніматорам: костюми', 'Вже скінчилось', 'Закріплене для всіх', 'Кухні: меню', 'Усім: прибирання', 'Ще не почалось'].sort());
        assert.equal(manage.body.items.find(i => i.title === 'Ще не почалось').state, 'scheduled');
        assert.ok(manage.body.audienceOptions.some(o => o.role === 'animator' && o.label === 'Аніматор'));
    } finally {
        await app.close();
    }
});

// ── archive ─────────────────────────────────────────────────

test('archive: publisher archives in the active business; other business or repeated archive is 404; others 403', async () => {
    const db = createFakeDb(readerSeed());
    const otherBusinessId = db.rows.find(r => r.title === 'Інший бізнес').id;
    let app = await startApp({ db, user: user('hr') });
    try {
        const ok = await app.request('POST', '/api/team-announcements/1/archive');
        assert.equal(ok.status, 200, JSON.stringify(ok.body));
        assert.equal(ok.body.announcement.state, 'archived');
        assert.equal(db.rows[0].archived_by, 2);

        const again = await app.request('POST', '/api/team-announcements/1/archive');
        assert.equal(again.status, 404);
        const foreign = await app.request('POST', `/api/team-announcements/${otherBusinessId}/archive`);
        assert.equal(foreign.status, 404, 'a post of another business is invisible');
        const badId = await app.request('POST', '/api/team-announcements/abc/archive');
        assert.equal(badId.status, 400);

        const list = await app.request('GET', '/api/team-announcements');
        assert.ok(!list.body.items.some(i => i.id === 1), 'archived posts leave the feed');
    } finally {
        await app.close();
    }
    app = await startApp({ db, user: user('admin') });
    try {
        const denied = await app.request('POST', '/api/team-announcements/2/archive');
        assert.equal(denied.status, 403);
        assert.equal(db.rows[1].archived_at, null);
    } finally {
        await app.close();
    }
});

// ── static contracts ────────────────────────────────────────

test('migration is additive and idempotent with governance headers', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'db/migrations/469_team_announcements.sql'), 'utf8');
    assert.match(sql, /^-- MIGRATION_KIND: schema/m);
    assert.match(sql, /^-- SAFETY: /m);
    assert.match(sql, /^-- ROLLBACK: /m);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS team_announcements/);
    assert.match(sql, /CREATE INDEX IF NOT EXISTS team_announcements_live/);
    assert.doesNotMatch(sql, /^\s*(DROP|DELETE\s+FROM|UPDATE\s+\w+\s+SET|INSERT\s+INTO|TRUNCATE|ALTER)\b/im);
    for (const column of ['business_context', 'title', 'body', 'audience_roles', 'pinned', 'starts_at', 'ends_at', 'created_by', 'created_at', 'archived_at']) {
        assert.match(sql, new RegExp(`\\b${column}\\b`), column);
    }
});

test('registry: team.announcements.publish defaults to creator + hr in the dashboard marker block (Q-D open)', () => {
    const registry = require('../config/permissionRegistry');
    const entry = registry.ACTION_PERMISSIONS.find(item => item.key === 'team.announcements.publish');
    assert.ok(entry);
    assert.deepEqual([...entry.defaultRoles].sort(), ['creator', 'hr']);
    assert.equal(entry.configurable, true);
    assert.equal(entry.explicitAllow, true);
    const source = fs.readFileSync(path.join(ROOT, 'config/permissionRegistry.js'), 'utf8');
    const begin = source.indexOf('// access-fix:dashboard — begin');
    const end = source.indexOf('// access-fix:dashboard — end');
    assert.ok(begin > 0 && end > begin);
    assert.ok(source.slice(begin, end).includes("key: 'team.announcements.publish'"));
});

test('route and dashboard case use the capability, not hard-coded roles', () => {
    const route = fs.readFileSync(path.join(ROOT, 'routes/team-announcements.js'), 'utf8');
    const dashboard = fs.readFileSync(path.join(ROOT, 'routes/dashboard.js'), 'utf8');
    for (const text of [route]) {
        assert.doesNotMatch(text, /role\s*===|requireRole\(|includes\(req\.user\.role\)/);
    }
    assert.match(route, /requireWritableBusinessScope/);
    const caseBlock = dashboard.slice(dashboard.indexOf("case 'announcements':"), dashboard.indexOf("case 'weather':"));
    assert.match(caseBlock, /teamAnnouncements\.loadDashboardWidget/);
    assert.doesNotMatch(caseBlock, /FROM announcements/);
    const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    assert.match(server, /app\.use\('\/api\/team-announcements', require\('\.\/routes\/team-announcements'\)\)/);
});
