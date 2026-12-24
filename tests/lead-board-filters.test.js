'use strict';

// Clients/leads audit S5: L-02, L-03, L-04, L-05, L-06, L-11, L-17, X-10.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const filters = require('../services/leadBoardFilters');

const repoRoot = path.resolve(__dirname, '..');
const leadsSource = fs.readFileSync(path.join(repoRoot, 'js', 'leads-page.js'), 'utf8');
const leadsHtml = fs.readFileSync(path.join(repoRoot, 'leads.html'), 'utf8');
const leadsCss = fs.readFileSync(path.join(repoRoot, 'css', 'pages-leads.css'), 'utf8');

function sliceSource(start, end) {
    const a = leadsSource.indexOf(start);
    const b = leadsSource.indexOf(end, a);
    assert.ok(a >= 0 && b > a, `production code exists: ${start}`);
    return leadsSource.slice(a, b);
}

function routeHandler(router, method, routePath) {
    const layer = router.stack.find(item => item.route?.path === routePath && item.route.methods[method]);
    assert.ok(layer, `${method.toUpperCase()} ${routePath} handler exists`);
    return layer.route.stack.at(-1).handle;
}

function responseCapture() {
    return {
        statusCode: 200,
        body: undefined,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
    };
}

function request({ query = {}, body = {} } = {}) {
    return {
        query,
        body,
        headers: { 'x-business-context': 'event_genix' },
        user: {
            id: 48,
            userId: 48,
            username: 'board-qa',
            role: 'creator',
            business_contexts: ['event_genix'],
            default_business_context: 'event_genix'
        }
    };
}

function kyivToday(offsetDays = 0) {
    const date = new Date(Date.now() + offsetDays * 86400000);
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(date);
}

test('X-10: QA lead sources are tagged by token, real sources are not', () => {
    for (const source of ['codex_live_qa', 'maysternya_site_test', 'smoke-e2e', 'QA', 'sandbox:form']) {
        assert.equal(filters.isQaLeadSource(source), true, source);
    }
    for (const source of ['contest', 'latest_promo', 'instagram', 'testimonial_page', 'site', '']) {
        assert.equal(filters.isQaLeadSource(source), false, source);
    }
    assert.equal(filters.isQaLeadSource('instagram', 'codex_live_qa'), true, 'source_channel is checked too');
    const sql = filters.qaLeadSql('l');
    assert.match(sql, /l\.source/);
    assert.match(sql, /l\.source_channel/);
    assert.doesNotMatch(sql, /DELETE|UPDATE/i, 'test leads are only filtered, never removed');
});

test('X-10: service accounts are hidden from the assignee list', () => {
    for (const user of [
        { username: 'codex_verifier', name: 'Codex Verifier' },
        { username: 'hermes', name: 'Hermes Integration Bot' },
        { username: 'manager2', name: 'Test Manager' },
        { username: 'codexqa', name: 'Codex QA' },
        { username: 'admin_test', name: 'Test Admin' }
    ]) assert.equal(filters.isServiceAccount(user), true, user.name);
    for (const user of [
        { username: 'olena', name: 'Олена Коваль' },
        { username: 'anya.park', name: 'Аня' },
        { username: 'botanik', name: 'Ботанік' },
        { username: 'contest_manager', name: 'Марія' }
    ]) assert.equal(filters.isServiceAccount(user), false, user.username);
    assert.match(filters.serviceAccountSql('users'), /users\.username/);
});

test('L-06: list sorting is whitelisted and L-05 conversion is a bounded percent', () => {
    assert.equal(filters.normalizeLeadListSort('event_asc'), 'event_asc');
    assert.equal(filters.normalizeLeadListSort('id; DROP TABLE leads'), '');
    assert.equal(filters.leadListSortSql('bogus'), filters.LEAD_LIST_SORTS.created_desc);
    assert.match(filters.leadListSortSql('return_asc'), /return_at ASC NULLS LAST/);
    assert.equal(filters.leadConversionRate(0, 0), null);
    assert.equal(filters.leadConversionRate(40, 10), 25);
    assert.equal(filters.leadConversionRate(3, 9), 100, 'booked never exceeds created');
    assert.equal(filters.leadOpenStageTotal({ new: 3, deal: 2, completed: 50, lost: 9, waiting: 1 }), 6);
    assert.deepEqual(filters.normalizeLeadBulkIds([3, '3', 0, -1, 'x', 7.5, 9]), [3, 9]);
    assert.equal(filters.normalizeIsoDate('2026-02-29'), null);
    assert.equal(filters.normalizeIsoDate('2028-02-29'), '2028-02-29');
    assert.equal(filters.isTruthyFlag('1'), true);
    assert.equal(filters.isTruthyFlag('0'), false);
});

test('L-05/L-06/L-11/X-10: lead list binds open/finished, return-later and test filters before pagination', async () => {
    const { pool } = require('../db');
    const router = require('../routes/leads');
    const handler = routeHandler(router, 'get', '/');
    const original = pool.query;
    try {
        for (const query of [
            { lifecycle: 'finished' },
            { lifecycle: 'active', exclude_test: '1', sort: 'event_asc' },
            { return_later: '1', sort: 'return_asc' },
            { sort: 'id DESC; DROP TABLE leads' }
        ]) {
            const calls = [];
            pool.query = async (sql, params = []) => {
                calls.push({ sql: String(sql), params: [...params] });
                return /COUNT\(\*\)::int AS total/.test(sql) ? { rows: [{ total: 1 }] } : { rows: [{ id: 5, pipeline_stage: 'new' }] };
            };
            const res = responseCapture();
            await handler(request({ query: { ...query, limit: '10', offset: '0' } }), res);
            assert.equal(res.statusCode, 200, JSON.stringify(res.body));
            const listQueries = calls.filter(call => /FROM leads l/.test(call.sql));
            assert.equal(listQueries.length, 2, 'count and rows use the same filters');
            for (const call of listQueries) {
                if (query.lifecycle === 'finished') {
                    assert.ok(call.params.some(value => Array.isArray(value) && value.join() === 'completed,closed,lost'));
                    assert.match(call.sql, /= ANY\(\$\d+::text\[\]\)/);
                }
                if (query.lifecycle === 'active') assert.match(call.sql, /<> ALL\(\$\d+::text\[\]\)/);
                if (query.exclude_test) assert.match(call.sql, /NOT \(COALESCE\(l\.source, ''\) ~\*/);
                else assert.doesNotMatch(call.sql, /NOT \(COALESCE\(l\.source, ''\) ~\*/);
                if (query.return_later) {
                    assert.match(call.sql, /lead_interactions/);
                    assert.ok(call.params.includes(filters.LEAD_RETURN_LATER_TYPE));
                }
                assert.doesNotMatch(call.sql, /DROP TABLE/);
            }
            const rowsSql = listQueries.find(call => !/COUNT\(\*\)::int AS total/.test(call.sql)).sql;
            assert.match(rowsSql, /AS is_test/);
            assert.match(rowsSql, /AS stage_entered_at/);
            assert.match(rowsSql, /AS last_activity_at/);
            if (query.sort === 'event_asc') {
                // EG-L24: upcoming (Kyiv day) → past → without a date.
                assert.match(rowsSql, /ORDER BY CASE WHEN l\.event_date >= \(NOW\(\) AT TIME ZONE 'Europe\/Kyiv'\)::date THEN 0 WHEN l\.event_date IS NOT NULL THEN 1 ELSE 2 END/);
                assert.match(rowsSql, /THEN l\.event_date END ASC NULLS LAST, l\.event_date DESC NULLS LAST, l\.created_at DESC/);
            }
            if (query.sort === 'return_asc') assert.match(rowsSql, /ORDER BY lead_activity\.return_at ASC NULLS LAST/);
        }
    } finally {
        pool.query = original;
    }
});

test('X-10: assignee API excludes service accounts in SQL', async () => {
    const { pool } = require('../db');
    const router = require('../routes/leads');
    const handler = routeHandler(router, 'get', '/assignees');
    const original = pool.query;
    const calls = [];
    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql: String(sql), params });
            return { rows: [{ id: 1, username: 'olena', name: 'Олена', role: 'manager' }] };
        };
        const res = responseCapture();
        await handler(request(), res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body.users.map(user => user.id), [1]);
        assert.match(calls[0].sql, /NOT \(COALESCE\(users\.username, ''\) ~\*/);
        // The signed-in user stays assignable even when the login looks like a service account.
        assert.match(calls[0].sql, /OR id = \$\d+::int\)/);
        assert.ok(calls[0].params.includes(48));
    } finally {
        pool.query = original;
    }
});

test('L-06/L-11: bulk actions validate input and write only scoped leads', async () => {
    const { pool } = require('../db');
    const router = require('../routes/leads');
    const handler = routeHandler(router, 'post', '/bulk');
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    try {
        pool.query = async () => { throw new Error('no query expected'); };
        for (const body of [
            { action: 'assign', ids: [] },
            { action: 'delete', ids: [1] },
            { action: 'assign', ids: Array.from({ length: filters.LEAD_BULK_MAX_IDS + 1 }, (_, i) => i + 1) },
            { action: 'return_later', ids: [1], date: kyivToday(-2) },
            { action: 'return_later', ids: [1], date: 'завтра' }
        ]) {
            const res = responseCapture();
            await handler(request({ body }), res);
            assert.equal(res.statusCode, 400, JSON.stringify(body).slice(0, 80));
            assert.equal(res.body.success, false);
            assert.match(res.body.error, /[А-Яа-яІіЇїЄє]/, 'error text is Ukrainian');
        }

        const assignCalls = [];
        pool.query = async (sql, params = []) => {
            assignCalls.push({ sql: String(sql), params });
            if (/FROM users/.test(sql)) return { rows: [{ id: 12, username: 'olena', name: 'Олена', role: 'manager' }] };
            return { rowCount: 2, rows: [{ id: 3, assigned_to: 12 }, { id: 4, assigned_to: 12 }] };
        };
        const assignRes = responseCapture();
        await handler(request({ body: { action: 'assign', ids: [3, 4, 4], assigned_to: 12 } }), assignRes);
        assert.equal(assignRes.statusCode, 200, JSON.stringify(assignRes.body));
        assert.equal(assignRes.body.updated, 2);
        assert.match(assignCalls[0].sql, /FROM users/, 'assignee is validated against the filtered assignee list');
        assert.match(assignCalls[0].sql, /NOT \(COALESCE\(users\.username/);
        const update = assignCalls.find(call => /UPDATE leads/.test(call.sql));
        assert.match(update.sql, /business_context/);
        assert.deepEqual(update.params, [12, [3, 4], 'event_genix']);

        pool.query = async sql => (/FROM users/.test(sql) ? { rows: [] } : { rowCount: 0, rows: [] });
        const badAssignee = responseCapture();
        await handler(request({ body: { action: 'assign', ids: [3], assigned_to: 99 } }), badAssignee);
        assert.equal(badAssignee.statusCode, 400);

        const clientCalls = [];
        let released = false;
        pool.connect = async () => ({
            query: async (sql, params = []) => {
                clientCalls.push({ sql: String(sql), params });
                if (/SELECT id\s+FROM leads/.test(sql)) return { rows: [{ id: 3 }] };
                return { rows: [], rowCount: 1 };
            },
            release() { released = true; }
        });
        const returnDate = kyivToday(3);
        const returnRes = responseCapture();
        await handler(request({ body: { action: 'return_later', ids: [3, 777], date: returnDate } }), returnRes);
        assert.equal(returnRes.statusCode, 200, JSON.stringify(returnRes.body));
        assert.equal(returnRes.body.updated, 1, 'leads from another business are skipped');
        assert.equal(returnRes.body.returnAt, returnDate);
        assert.ok(released);
        assert.deepEqual(clientCalls.map(call => call.sql.trim().split(/\s+/)[0]), ['BEGIN', 'SELECT', 'UPDATE', 'INSERT', 'COMMIT']);
        const insert = clientCalls.find(call => /INSERT INTO lead_interactions/.test(call.sql));
        assert.deepEqual(insert.params[0], [3]);
        assert.equal(insert.params[2], filters.LEAD_RETURN_LATER_TYPE);
        assert.equal(insert.params[4], returnDate);
        const replaced = clientCalls.find(call => /UPDATE lead_interactions/.test(call.sql));
        assert.match(replaced.sql, /reminderOutcome/);
        assert.equal(replaced.params[2], 'rescheduled');
        clientCalls.length = 0;
        await handler(request({ body: { action: 'clear_return_later', ids: [3, 777] } }), responseCapture());
        assert.deepEqual(clientCalls.find(call => /UPDATE lead_interactions/.test(call.sql)).params,
            [[3], filters.LEAD_RETURN_LATER_TYPE, 'cancelled']);
        assert.ok(!clientCalls.some(call => /INSERT INTO lead_interactions/.test(call.sql)));
        assert.ok(clientCalls.every(call => !/DELETE/i.test(call.sql)), 'bulk actions never delete');
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
});

test('L-02/L-09: stage age and idle highlight use Ukrainian plurals and only open stages', () => {
    const context = vm.createContext({ Date, Number, String, Math, Object, Set, Intl });
    vm.runInContext(`
        ${sliceSource('const LEAD_OPEN_STAGE_KEYS', 'function currentLeadAssigneeIdForFilter()')}
        this.qa = { ukrainianDaysLabel, leadNeedsAttention, isLeadOpenStage };
    `, context);
    const { ukrainianDaysLabel, leadNeedsAttention } = context.qa;
    assert.deepEqual([1, 2, 5, 11, 21, 22, 161, 0].map(ukrainianDaysLabel),
        ['1 день', '2 дні', '5 днів', '11 днів', '21 день', '22 дні', '161 день', '0 днів']);
    const now = Date.parse('2026-12-11T12:00:00Z');
    const old = '2026-12-01T12:00:00Z';
    const fresh = '2026-12-10T20:00:00Z';
    assert.equal(leadNeedsAttention({ pipeline_stage: 'contacted', created_at: old, last_activity_at: old }, now), true);
    assert.equal(leadNeedsAttention({ pipeline_stage: 'contacted', created_at: old, last_activity_at: fresh }, now), false);
    for (const stage of ['completed', 'closed', 'lost']) {
        assert.equal(leadNeedsAttention({ pipeline_stage: stage, created_at: old, last_activity_at: old }, now), false, stage);
    }
});

test('L-03/L-04/L-05/L-11/L-17: board markup and styles follow the approved decisions', () => {
    // L-11: the static mailing list is gone from the leads UI.
    assert.doesNotMatch(leadsHtml, /id="mailingView"/);
    assert.doesNotMatch(leadsHtml, /data-view="mailing"/);
    // L-05: no funnel percentages footer.
    assert.doesNotMatch(leadsHtml, /id="kanbanFunnel"/);
    assert.doesNotMatch(leadsSource, /function renderFunnelBar/);
    // L-06: stage filter, "mine", sort, bulk bar with a labelled select-all.
    for (const id of ['leadsStageFilter', 'leadsMineToggle', 'leadsSortSelect', 'leadsShowTest', 'leadsBulkBar', 'leadsSelectAll', 'leadsBulkReturnDate']) {
        assert.match(leadsHtml, new RegExp(`id="${id}"`), id);
    }
    // L-04: keyboard/touch move menu instead of drag-only.
    assert.match(leadsSource, /role", "menu"|role = 'menu'|setAttribute\('role', 'menu'\)/);
    assert.match(leadsSource, /Перемістити/);
    assert.match(leadsSource, /function refreshAfterLeadStageMove/);
    // L-03: own-scroll columns, collapsed finished group, WIP only on work stages.
    assert.match(leadsCss, /\.kanban-cards \{[^}]*overflow-y: auto/);
    assert.match(leadsSource, /LEAD_WIP_STAGE_KEYS = new Set\(\['contacted', 'info_sent', 'deal'\]\)/);
    assert.match(leadsSource, /Завершені/);
    // L-17: phones get one queue menu, a filter toggle and card rows.
    assert.match(leadsCss, /@media \(max-width: 720px\)[\s\S]*\.leads-filters-toggle \{\s*display: inline-flex;/);
    assert.match(leadsCss, /\.lead-move-item \{[^}]*min-height: 44px/);
    // Visible board controls stay human: no raw field names (the workflow help text is L-13, another stream).
    const toolbar = leadsHtml.slice(leadsHtml.indexOf('class="leads-toolbar'), leadsHtml.indexOf('leadsTableBody'));
    assert.ok(toolbar.length > 0);
    assert.doesNotMatch(toolbar, /pipeline_stage|lead_type|mailing/);
});
