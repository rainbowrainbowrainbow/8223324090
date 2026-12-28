const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

// Dashboard stream «server-signals»: one attention model (D-10, D-11), truthful data widgets
// (D-04, D-13..D-17), server-owned widget registry (D-18) and assistant scope (D-34).

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    [
        '../db',
        '../middleware/auth',
        '../services/websocket',
        '../services/workQueue',
        '../services/omni-accounts',
        '../services/hrPersonalReminders',
        '../services/taskControlCompletionInbox',
        '../services/dashboardSignals',
        '../services/dashboardAssistant',
        '../routes/dashboard'
    ].forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

const ROLE_LEVEL = Object.fromEntries(require('../services/accountAccessPolicy').ROLE_HIERARCHY.map((role, index) => [role, index]));

function normalizedSql(sql) {
    return String(sql).replace(/\s+/g, ' ').trim();
}

async function withDashboardApp(fakePool, fn, options = {}) {
    clearModules();
    installMock('../db', { pool: fakePool, query: fakePool.query.bind(fakePool) });
    installMock('../middleware/auth', {
        authenticateToken: (req, res, next) => {
            req.user = { id: options.userId || 20, username: 'signals-user', name: 'Signals user', role: options.role || 'director', ...(options.user || {}) };
            next();
        },
        canUseAction: () => true,
        ROLE_LEVEL
    });
    installMock('../services/websocket', { getOnlineUserIds: () => new Set() });
    installMock('../services/omni-accounts', { getOmniAccountAlertsAsync: async () => [] });
    installMock('../services/hrPersonalReminders', { listHrPersonalReminders: async () => [] });
    installMock('../services/taskControlCompletionInbox', { listControlCompletions: async () => ({ alerts: [], unread: 0, nextCursor: null }) });
    if (options.workQueue) installMock('../services/workQueue', options.workQueue);

    const app = express();
    app.use(express.json());
    app.use('/api/dashboard', require('../routes/dashboard'));
    const server = await new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/dashboard`;
    const get = async (path, query = '') => {
        const response = await fetch(`${baseUrl}${path}${query}`);
        return { status: response.status, body: await response.json() };
    };
    try {
        await fn(get, require('../routes/dashboard'));
    } finally {
        await new Promise(resolve => server.close(resolve));
        clearModules();
    }
}

// One fake database that answers every attention query by SQL shape, so the same signal
// returns the same number wherever it is asked.
function attentionPool(queries = []) {
    return {
        query: async (sql, params = []) => {
            const text = normalizedSql(sql);
            queries.push({ text, params: [...params] });
            if (/FROM bookings b1/.test(text)) return { rows: [{ booking1: 101, booking2: 102, room: 'KB1', time1: '10:00', time2: '10:30', total_count: 1 }] };
            if (/= 'preliminary'/.test(text) && /BETWEEN 0 AND 120/.test(text)) return { rows: [{ id: 201, label: 'Late', time: '12:00', total_count: 1 }] };
            if (/= 'preliminary'/.test(text)) return { rows: [{ id: 211, label: 'Pending', time: '15:00', total_count: 4 }] };
            if (/JOIN bookings b ON t\.source_type = 'booking'/.test(text)) return { rows: [{ id: 301, title: 'Prep', booking_id: '211', booking_date: params[0], total_count: 2 }] };
            if (/FROM event_reviews er/.test(text)) return { rows: [{ id: 401, booking_id: 555, rating: 1, customer_name: 'Client', total_count: 1 }] };
            if (/FROM cleaning_tasks|cleaningSLA|LEFT JOIN LATERAL/.test(text)) return { rows: [] };
            if (/b\.line_id::text/.test(text)) return { rows: [{ id: 501, label: 'No animator', time: '11:00', total_count: 3 }] };
            if (/FROM warehouse_stock ws/.test(text) && /COUNT\(\*\)::int AS count FROM/.test(text)) return { rows: [{ count: 2 }] };
            if (/FROM warehouse_stock ws/.test(text)) return { rows: [{ id: 7, name: 'Cups', quantity: 1, min_quantity: 5, unit: 'pcs', total_count: 2 }] };
            if (/FROM leads l/.test(text)) {
                if (/AS c FROM leads/.test(text)) return { rows: [{ c: 5 }] };
                return { rows: [{ count: 5 }] };
            }
            if (/FROM cash_register_shifts/.test(text)) return { rows: [{ open_shifts: 1, today_bk: 3 }] };
            if (/t\.priority = 'urgent'/.test(text)) return { rows: [] };
            if (/booking_task_rules/.test(text)) return { rows: [] };
            if (/FROM tasks t/.test(text) && /AS overdue/.test(text)) return { rows: [{ active: 9, todo: 6, in_progress: 3, overdue: 6 }] };
            if (/FROM tasks t/.test(text) && /COUNT\(\*\) OVER\(\)/.test(text)) return { rows: [{ id: 601, title: 'Old task', total_count: 6 }] };
            if (/FROM bookings b/.test(text)) return { rows: [{ count: 8, revenue: 1000 }] };
            throw new Error(`Unexpected attention query: ${text}`);
        }
    };
}

test('attention widgets and the alert bell count unconfirmed, overdue and cold leads the same way (D-11)', async () => {
    const queries = [];
    await withDashboardApp(attentionPool(queries), async get => {
        const quick = (await get('/widgets/quick_stats')).body.data;
        const widget = (await get('/widgets/alerts')).body.data;
        const bell = (await get('/alerts')).body;
        const risk = (await get('/widgets/event_risk_summary')).body.data;

        assert.equal(quick.unconfirmedBookings, 4);
        assert.equal(widget.counts.unconfirmedBookings, 4);
        assert.equal(risk.eventRiskSummary.todayUnconfirmed, 4);
        assert.equal(quick.overdueTasks, 6);
        assert.equal(widget.counts.overdueTasks, 6);
        assert.equal(quick.coldLeads, 5);
        assert.equal(widget.counts.coldLeads, 5);
        assert.equal(quick.activeTasks, 9, 'active = to-do + in progress');

        // The widget is the bell: same builder, same items.
        assert.deepEqual(widget.alerts.map(item => item.id), bell.alerts.map(item => item.id));
        assert.deepEqual(widget.counts, bell.counts);
        assert.ok('controlCompletions' in bell);

        const overdue = bell.alerts.find(item => item.type === 'overdue_task');
        assert.equal(overdue.taskId, 601);
        assert.match(overdue.href, /601/);
        const unconfirmed = bell.alerts.find(item => item.type === 'unconfirmed_booking');
        assert.equal(unconfirmed.bookingId, 211);
        assert.match(unconfirmed.href, /^\/\?date=\d{4}-\d{2}-\d{2}&highlight=211&businessContext=event_genix$/);
        assert.match(unconfirmed.summaryHref, /^\/booking-summary\.html\?id=211/);
        const cold = bell.alerts.find(item => item.type === 'cold_leads');
        assert.match(cold.href, /^\/sales-funnel\?stage=new/);
        assert.match(bell.meta.definitions.coldLeads, /48 hours/);
    });

    // One SQL definition per signal: every unconfirmed query (bell, widget, quick stats, risk) has the same predicate.
    const predicate = text => text.match(/LOWER\(BTRIM\(COALESCE\(b\.status, ''\)\)\) = 'preliminary' AND NULLIF\(BTRIM\(COALESCE\(b\.linked_to::text, ''\)\), ''\) IS NULL AND NOT EXISTS/);
    const unconfirmedQueries = queries.filter(query => /= 'preliminary'/.test(query.text));
    assert.ok(unconfirmedQueries.length >= 5);
    assert.ok(unconfirmedQueries.every(query => predicate(query.text)), 'every unconfirmed count uses the shared predicate');
    const coldQueries = queries.filter(query => /FROM leads l/.test(query.text));
    const { qaLeadSql } = require('../services/leadBoardFilters');
    assert.ok(coldQueries.length >= 3);
    assert.ok(coldQueries.every(query => query.text.includes('AND NOT ' + qaLeadSql('l'))));
    assert.ok(coldQueries.every(query => query.text.includes("COALESCE(NULLIF(l.lead_type, ''), 'quality') = 'quality'")));
    assert.ok(coldQueries.every(query => /COALESCE\(l\.last_contact_at, l\.created_at\) < NOW\(\) - INTERVAL '48 hours'/.test(query.text)));
    assert.ok(coldQueries.every(query => /COALESCE\(l\.pipeline_stage, 'new'\) = 'new'/.test(query.text)));
    const overdueTaskQueries = queries.filter(query => /FROM tasks t/.test(query.text) && /AS overdue|AS effective_date/.test(query.text));
    assert.ok(overdueTaskQueries.length >= 2);
    assert.ok(overdueTaskQueries.every(query => /snoozed_until IS NOT NULL AND t\.snoozed_until > NOW\(\)/.test(query.text)), 'canonical overdue policy everywhere');
    assert.ok(queries.every(query => !/FROM tasks t/.test(query.text) || !/t\.deadline < NOW\(\) END/.test(query.text)), 'the old deadline-only overdue rule is gone');
});

test('one broken alert source leaves the others visible and is reported as partial', async () => {
    const healthy = attentionPool();
    const pool = {
        query: async (sql, params) => {
            if (/FROM warehouse_stock ws/.test(normalizedSql(sql))) throw Object.assign(new Error('stock is down'), { code: '57014' });
            return healthy.query(sql, params);
        }
    };
    await withDashboardApp(pool, async get => {
        const { status, body } = await get('/alerts');
        assert.equal(status, 200);
        assert.equal(body.meta.partial, true);
        assert.equal(body.meta.sourceStates.low_stock, 'error');
        assert.ok(body.meta.warnings.some(item => item.source === 'low_stock'));
        assert.ok(!JSON.stringify(body).includes('stock is down'), 'the internal error text stays on the server');
        assert.ok(body.alerts.some(item => item.type === 'overdue_task'));
        // 6 overdue tasks and 4 unconfirmed bookings exist, one of each is listed.
        assert.equal(body.total, body.alerts.length + 5 + 3);
    });
});

test('exceptions are bounded to today/upcoming with per-category windows and a 60 s cache per user and business (D-10)', async () => {
    const queries = [];
    await withDashboardApp(attentionPool(queries), async get => {
        const first = (await get('/widgets/exceptions')).body.data;
        const firstQueryCount = queries.length;
        assert.equal(firstQueryCount, 6);

        assert.deepEqual(first.categories, { conflicts: 1, noAnimator: 3, overduePrep: 2, detractors: 1, cleaningSLA: 0, unconfirmedLate: 1 });
        assert.equal(first.count, 8);
        assert.equal(first.windows.overduePrep.from, first.date);
        assert.ok(first.windows.overduePrep.to > first.date);
        assert.equal(first.windows.cleaningSLA.to, first.date);
        assert.equal(first.meta.cacheTtlSeconds, 60);

        const prepQuery = queries.find(query => /JOIN bookings b ON t\.source_type = 'booking'/.test(query.text));
        assert.match(prepQuery.text, /BETWEEN \$1::text AND \$2::text/, 'overdue prep is no longer unbounded');
        const cleaningQuery = queries.find(query => /cleaning_tasks/.test(query.text));
        assert.match(cleaningQuery.text, /LEFT\(COALESCE\(b\.date::text, ''\), 10\) BETWEEN \$1 AND \$2/);

        for (const item of first.exceptions) {
            assert.ok(item.href, `${item.type} has a canonical href`);
            assert.ok(item.bookingId || item.taskId, `${item.type} carries an id`);
        }
        const detractor = first.exceptions.find(item => item.type === 'detractor');
        assert.equal(detractor.bookingId, 555);
        assert.doesNotMatch(detractor.href, /^\/customers$/);

        const second = (await get('/widgets/exceptions')).body.data;
        assert.equal(queries.length, firstQueryCount, 'second read within 60 s is served from the cache');
        assert.deepEqual(second.categories, first.categories);

        await get('/widgets/exceptions', '?businessContext=dar');
        assert.equal(queries.length, firstQueryCount + 6, 'another business is a separate cache entry');
    }, { role: 'director', user: { business_contexts: ['event_genix', 'dar'], default_business_context: 'event_genix' } });
});

test('a partial exceptions answer is not cached', async () => {
    const queries = [];
    const base = attentionPool(queries);
    const pool = { query: async (sql, params) => {
        if (/FROM event_reviews/.test(sql)) { queries.push({ text: 'fail' }); throw new Error('planned'); }
        return base.query(sql, params);
    } };
    await withDashboardApp(pool, async get => {
        const first = (await get('/widgets/exceptions')).body.data;
        assert.equal(first.count, null);
        assert.equal(first.categories.detractors, null);
        assert.equal(first.meta.sourceStates.detractors, 'error');
        const before = queries.length;
        await get('/widgets/exceptions');
        assert.equal(queries.length, before + 6);
    });
});

test('leads_new carries age buckets and source channel but never a phone (D-17)', async () => {
    const now = Date.now();
    const iso = hoursAgo => new Date(now - hoursAgo * 3600 * 1000).toISOString();
    await withDashboardApp({ query: async sql => {
        const text = normalizedSql(sql);
        assert.doesNotMatch(text, /phone/i);
        assert.match(text, /COUNT\(\*\) FILTER \(WHERE COALESCE\(l\.pipeline_stage, 'new'\) = 'new'/);
        return { rows: [
            { id: 1, name: 'Fresh', source: 'telegram', source_channel: 'telegram', created_at: iso(0.1), total_count: 4, cold_count: 2, stale_count: 1 },
            { id: 2, name: 'Cold', source: 'site', created_at: iso(60), last_contact_at: null, total_count: 4 },
            { id: 3, name: 'Contacted', source: 'instagram', created_at: iso(70), last_contact_at: iso(2), total_count: 4 },
            { id: 4, name: 'Stale', source: 'site', created_at: iso(24 * 30), total_count: 4 }
        ] };
    } }, async get => {
        const { status, body } = await get('/widgets/leads_new');
        assert.equal(status, 200);
        const data = body.data;
        assert.equal(data.total, 4);
        assert.equal(data.coldCount, 2);
        assert.equal(data.staleCount, 1);
        assert.deepEqual(data.leads.map(lead => lead.ageBucket).slice(1), ['cold', 'fresh', 'stale']);
        assert.ok(['today', 'fresh'].includes(data.leads[0].ageBucket));
        assert.equal(data.leads[0].sourceChannel, 'telegram');
        assert.equal(data.leads[0].href, '/sales-funnel?lead=1');
        assert.ok(data.leads.every(lead => !('phone' in lead)));
        assert.match(data.meta.definitions.coldLead, /48 hours/);
    }, { role: 'manager' });
});

test('lead age buckets follow the Kyiv day and the shared cold definition', () => {
    const { leadAgeBucket } = require('../services/dashboardSignals');
    const now = new Date('2026-12-12T22:30:00Z'); // 00:30 on 13 Dec in Kyiv
    assert.equal(leadAgeBucket({ created_at: '2026-12-12T22:10:00Z' }, now), 'today');
    assert.equal(leadAgeBucket({ created_at: '2026-12-12T21:50:00Z' }, now), 'fresh', '23:50 Kyiv is yesterday');
    assert.equal(leadAgeBucket({ created_at: '2026-12-10T12:00:00Z' }, now), 'cold');
    assert.equal(leadAgeBucket({ created_at: '2026-12-10T12:00:00Z', last_contact_at: '2026-12-12T12:00:00Z' }, now), 'fresh');
    assert.equal(leadAgeBucket({ created_at: '2026-11-20T12:00:00Z' }, now), 'stale');
    assert.equal(leadAgeBucket({}, now), 'unknown');
});

test('bookings_today counts like quick stats: active parent bookings without QA rows, plus timeline fields and links (D-13)', async () => {
    await withDashboardApp({ query: async (sql, params) => {
        const text = normalizedSql(sql);
        assert.match(text, /LOWER\(COALESCE\(NULLIF\(BTRIM\(b\.status\), ''\), 'confirmed'\)\) != 'cancelled'/);
        assert.match(text, /NULLIF\(BTRIM\(COALESCE\(b\.linked_to::text, ''\)\), ''\) IS NULL/);
        assert.match(text, /trusted_qa_run_entities/);
        assert.match(text, /b\.duration, b\.line_id, b\.linked_to/);
        assert.match(params[0], /^\d{4}-\d{2}-\d{2}$/);
        return { rows: [{ id: 9, client_name: 'Party', start_time: '10:00', duration: 90, line_id: '3', linked_to: null, room: 'KB1', status: null }] };
    } }, async get => {
        const { body } = await get('/widgets/bookings_today');
        const booking = body.data.bookings[0];
        assert.equal(booking.duration, 90);
        assert.equal(booking.line_id, '3');
        assert.equal(booking.linked_to, null);
        assert.match(booking.href, /^\/\?date=\d{4}-\d{2}-\d{2}&highlight=9&businessContext=event_genix$/);
        assert.match(booking.summaryHref, /^\/booking-summary\.html\?id=9/);
        assert.equal(body.data.count, 1);
    }, { role: 'admin' });
});

test('/config serves the widget registry and role defaults without retired widgets (D-18)', async () => {
    await withDashboardApp({ query: async () => ({ rows: [] }) }, async get => {
        const { status, body } = await get('/config');
        assert.equal(status, 200);
        assert.equal(body.isDefault, true);
        const catalog = body.widgetCatalog;
        const byType = Object.fromEntries(catalog.registry.map(entry => [entry.type, entry]));
        assert.equal(byType.content_pipeline.retired, true);
        assert.equal(byType.content_pipeline.available, false);
        assert.equal(byType.quick_stats.retired, false);
        assert.equal(byType.quick_stats.title, 'Швидка статистика');
        assert.deepEqual(byType.quick_stats.sizes, ['standard', 'wide', 'full']);
        assert.equal(byType.quick_stats.defaultSize, 'full');
        for (const retired of ['personal_tasker', 'task_health', 'catalogs', 'operations', 'content_pipeline', 'account_stats', 'week_bookings']) {
            assert.equal(byType[retired].retired, true, retired);
            assert.equal(catalog.defaults.includes(retired), false, retired);
            assert.equal(body.config.widgets.some(widget => (widget.type || widget) === retired), false, retired);
            for (const widgets of Object.values(catalog.roleDefaults)) assert.equal(widgets.includes(retired), false);
        }
        assert.ok(catalog.defaults.includes('quick_stats'));
        assert.ok(catalog.roleDefaults.animator.includes('my_schedule'));
        assert.ok(catalog.roleDefaults._default);
    }, { role: 'creator' });
});

test('widget availability in the registry follows the existing server access check', async () => {
    await withDashboardApp({ query: async () => ({ rows: [] }) }, async get => {
        const { body } = await get('/config');
        const byType = Object.fromEntries(body.widgetCatalog.registry.map(entry => [entry.type, entry]));
        assert.equal(byType.my_focus.available, true);
        assert.equal(byType.quick_stats.available, false, 'cook cannot read quick_stats, so it is not offered');
    }, { role: 'cook' });
});

test('legacy sources that are not migrated for this business are neutral, not errors (D-04)', async () => {
    await withDashboardApp({ query: async () => ({ rows: [] }) }, async get => {
        const { status, body } = await get('/widgets/hr_overview', '?businessContext=dar');
        assert.equal(status, 200, JSON.stringify(body));
        const meta = body.data.meta;
        assert.equal(meta.sourceStates.absent, 'ready');
        assert.equal(meta.sourceStates.pendingLeaves, 'not_in_business');
        assert.equal(meta.sourceStates.birthdays, 'not_in_business');
        assert.equal(meta.partial, false, 'no retry: this can never succeed');
        assert.equal(meta.availability, 'partial_not_in_business');
        assert.deepEqual(meta.unavailableSources, ['pendingLeaves', 'birthdays']);
    }, { role: 'director', user: { business_contexts: ['event_genix', 'dar'], default_business_context: 'event_genix' } });
});

test('weather caches only successful payloads and passes a fetch timeout (D-15)', async () => {
    const originalFetch = global.fetch;
    const cacheWrites = [];
    const pool = { query: async (sql, params) => {
        if (/SELECT data FROM dashboard_cache/.test(sql)) return { rows: [] };
        if (/INSERT INTO dashboard_cache/.test(sql)) { cacheWrites.push(params); return { rows: [] }; }
        throw new Error('unexpected ' + sql);
    } };
    try {
        await withDashboardApp(pool, async (get, router) => {
            const signals = [];
            global.fetch = async (url, init = {}) => {
                signals.push(init.signal);
                return { ok: false, json: async () => ({}) };
            };
            const failed = await router.__boardTest.getCachedData('weather', 1800, router.__boardTest.fetchWeather, { shouldCache: payload => !payload?.error });
            assert.ok(failed.error);
            assert.equal(cacheWrites.length, 0, 'a failed weather answer is not cached');
            assert.ok(signals[0] instanceof AbortSignal, 'the weather request has a timeout signal');

            global.fetch = async () => ({ ok: true, json: async () => ({ current: { temperature_2m: 3, weather_code: 1, wind_speed_10m: 4, time: 'now' } }) });
            const ok = await router.__boardTest.getCachedData('weather', 1800, router.__boardTest.fetchWeather, { shouldCache: payload => !payload?.error });
            assert.equal(ok.temperature, 3);
            assert.equal(cacheWrites.length, 1);
        });
    } finally {
        global.fetch = originalFetch;
    }
    const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'routes', 'dashboard.js'), 'utf8');
    assert.match(source, /getCachedData\('weather', 1800, fetchWeather, \{ shouldCache: payload => !payload\?\.error \}\)/);
});

test('stub fields are dropped instead of sent as permanent nulls (D-16)', async () => {
    await withDashboardApp({ query: async sql => ({ rows: [/SUM/.test(sql) ? { total: 10 } : { count: 1 }] }) }, async get => {
        const pnl = (await get('/widgets/director_pnl')).body.data;
        for (const field of ['staffCount', 'dailyStaffCost']) assert.equal(field in pnl, false);
        assert.equal('profit' in pnl.week, false);
        assert.deepEqual(pnl.meta.notCalculated, ['profit', 'staffCount', 'dailyStaffCost']);
    }, { role: 'director' });
});

test('the dashboard assistant uses the Kyiv date and the server business scope for task context (D-34)', async () => {
    const queries = [];
    clearModules();
    installMock('../db', { pool: { query: async (sql, params) => { queries.push({ sql: normalizedSql(sql), params: [...params] }); return { rows: [] }; } } });
    process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test-openai-key';
    const originalFetch = global.fetch;
    global.fetch = async () => { throw new Error('no OpenAI call expected'); };
    try {
        const { getDashboardAssistantReply } = require('../services/dashboardAssistant');
        await getDashboardAssistantReply({ role: 'creator', userId: 1, username: 'creator', page: 'dashboard', userMessage: 'які саме задачі є?',
            businessScope: { mode: 'single', activeContext: 'from_request_body', selectedContexts: ['from_request_body'] } },
        { businessScope: { mode: 'single', activeContext: 'dar', selectedContexts: ['dar'] } }).catch(() => null);
        const taskQuery = queries.find(query => /FROM tasks t/.test(query.sql));
        assert.ok(taskQuery, 'task context query ran');
        assert.doesNotMatch(taskQuery.sql, /CURRENT_DATE/);
        assert.match(taskQuery.sql, /NOW\(\) AT TIME ZONE 'Europe\/Kyiv'\)::date/);
        assert.match(taskQuery.sql, /COALESCE\(t\.business_context, 'event_genix'\) = \$\d+/);
        assert.ok(taskQuery.params.includes('dar'), 'server scope is applied');
        assert.ok(!taskQuery.params.includes('from_request_body'), 'a scope in the request body is ignored');

        queries.length = 0;
        await getDashboardAssistantReply({ role: 'creator', userId: 1, username: 'creator', page: 'dashboard', userMessage: 'які саме задачі є?' }).catch(() => null);
        const fallback = queries.find(query => /FROM tasks t/.test(query.sql));
        assert.ok(fallback.params.includes('event_genix'), 'without a server scope the default business is used');
    } finally {
        global.fetch = originalFetch;
        clearModules();
    }
});
