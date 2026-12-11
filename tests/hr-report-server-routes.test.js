'use strict';

// R-04 / R-09 / N-06 / N-08: Event Genix monthly report and CSV export handlers,
// executed directly against a synthetic read-only pool.

const assert = require('node:assert/strict');
const test = require('node:test');

const STAFF = [{ id: 501, name: 'Synthetic Animator', role_type: 'animator', hourly_rate: 100, rate_unit: 'hour' }];

function createPool({ delayMs = 15 } = {}) {
    const calls = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const pool = {
        async connect() { throw new Error('Unexpected write connection'); },
        async query(sql, params = []) {
            const normalized = String(sql).replace(/\s+/g, ' ').trim();
            assert.match(normalized, /^SELECT\b/i);
            calls.push({ sql: normalized, params });
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise(resolve => setTimeout(resolve, delayMs));
            inFlight -= 1;
            let rows = [];
            if (/FROM staff_profession_rates/.test(normalized)) rows = [];
            else if (/^SELECT key, title FROM hr_professions/.test(normalized)) rows = [{ key: 'animator', title: 'Аніматор' }];
            else if (/FROM staff s?\s*WHERE|FROM staff WHERE/.test(normalized) && !/hr_time_records/.test(normalized)) rows = STAFF;
            else if (/FROM hr_shifts/.test(normalized) && !/hr_time_records/.test(normalized)) {
                rows = [{ id: 1, staff_id: 501, shift_date: params[0], planned_start: '10:00', planned_end: '18:00' }];
            } else if (/FROM hr_time_records tr/.test(normalized)) {
                assert.match(normalized, /tr\.business_context = 'event_genix'/);
                rows = params[0] === '2026-11-01' ? [] : [{
                    id: 9, staff_id: 501, name: 'Synthetic Animator', role_type: 'animator', hourly_rate: 100,
                    rate_unit: 'hour', profession_key: 'animator', record_date: params[0],
                    clock_in: `${params[0]}T08:00:00Z`, clock_out: null, status: 'manual_review',
                    planned_start: '10:00', planned_end: '18:00', total_worked_minutes: 0,
                    late_minutes: 0, early_leave_minutes: 0, overtime_minutes: 0, plan_source: 'profession_card'
                }];
            }
            return { rows: structuredClone(rows), rowCount: rows.length };
        }
    };
    return { pool, calls, maxInFlight: () => maxInFlight };
}

function loadRouter(pool) {
    const savedCache = new Map(Object.entries(require.cache));
    const installMock = (modulePath, exports) => {
        const id = require.resolve(modulePath);
        require.cache[id] = { id, filename: id, loaded: true, exports };
    };
    delete require.cache[require.resolve('../routes/hr')];
    installMock('../db', { pool });
    installMock('../utils/logger', { createLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) });
    for (const name of [
        'websocket', 'accountSecurity', 'accountOnboarding', 'costumeInventory', 'taskExecution',
        'staffLifecycle', 'hrVacancyPlatformFormatter', 'hrPayrollPeriod', 'payrollSettlement',
        'hrPayrollSchemes', 'hrPayrollProfiles', 'liveMultiSegmentQa', 'hrStaffDocuments',
        'hrStaffMedicalBook', 'hrStaffResources', 'hrAttendanceDocuments', 'hrAttendanceDocumentsPdf'
    ]) {
        installMock(`../services/${name}`, new Proxy({}, { get(_target, key) {
            return () => { throw new Error(`Unexpected ${name}.${String(key)}`); };
        } }));
    }
    installMock('../services/payroll', new Proxy({
        loadActivePayrollSchemeMap: async () => new Map(),
        loadPayrollAttendanceMetrics: async () => {
            await new Promise(resolve => setTimeout(resolve, 15));
            return new Map();
        },
        calculateProfessionPay: () => ({ totalAmount: 1234, rateUnit: 'hour', professionRateSummary: [],
            allocationIssues: [], reconciliation: { days: [], warnings: [] } })
    }, { get(target, key) {
        if (key in target) return target[key];
        return () => { throw new Error(`Unexpected payroll.${String(key)}`); };
    } }));
    installMock('../services/booking', { getKyivDate: () => new Date(2026, 11, 11, 12, 0, 0) });
    installMock('../services/hrOnboarding', { attachOnboardingAssignments: async rows => rows });
    installMock('../services/professionChecklists', { loadProfessionChecklistProgressBatch: async () => ({ byAssignment: {} }) });
    const router = require('../routes/hr');
    const restore = () => {
        for (const id of Object.keys(require.cache)) if (!savedCache.has(id)) delete require.cache[id];
        for (const [id, cached] of savedCache) require.cache[id] = cached;
    };
    return { router, restore };
}

function handlerFor(router, path) {
    const layer = router.stack.find(item => item.route?.path === path && item.route.methods.get);
    assert.ok(layer, path);
    return layer.route.stack.at(-1).handle;
}

async function call(handler, query, user = { id: 1, username: 'synthetic_director', role: 'director' }) {
    const response = { statusCode: 200, headers: {}, body: undefined };
    const res = {
        setHeader(name, value) { response.headers[name.toLowerCase()] = value; },
        status(code) { response.statusCode = code; return res; },
        json(payload) { response.body = payload; return res; },
        send(payload) { response.body = payload; return res; }
    };
    await handler({ method: 'GET', query, user, headers: {} }, res);
    return response;
}

test('R-04/N-06: monthly report reads in parallel, exposes Server-Timing and a comparison', async () => {
    const db = createPool();
    const { router, restore } = loadRouter(db.pool);
    try {
        const response = await call(handlerFor(router, '/report/monthly'), { month: '2026-12' });
        assert.equal(response.statusCode, 200, JSON.stringify(response.body));
        assert.equal(response.body.success, true);
        assert.deepEqual([response.body.dateFrom, response.body.dateTo], ['2026-12-01', '2026-12-31']);
        assert.equal(response.body.data.length, 1);
        assert.equal(response.body.data[0].staff_name, 'Synthetic Animator');
        // Staff list first, then rates, shifts, records, payroll, comparison and tasks together.
        assert.ok(db.maxInFlight() >= 4, `max in flight ${db.maxInFlight()}`);
        assert.match(response.headers['server-timing'], /staff;dur=\d+/);
        assert.match(response.headers['server-timing'], /tasks;dur=\d+/);
        assert.match(response.headers['server-timing'], /total;dur=\d+/);
        const comparison = response.body.comparison;
        assert.equal(comparison.window, 'month_to_date');
        assert.deepEqual([comparison.current.dateFrom, comparison.current.dateTo], ['2026-12-01', '2026-12-10']);
        assert.deepEqual([comparison.previous.dateFrom, comparison.previous.dateTo], ['2026-11-01', '2026-11-10']);
        assert.equal(comparison.current.totals.pending_review, 1);
        assert.equal(comparison.previous.totals.pending_review, 0);
        assert.equal(comparison.change.pending_review, null);
        assert.equal(comparison.change.days_scheduled, 0);
    } finally { restore(); }
});

test('R-04: a failing comparison does not fail the monthly report', async () => {
    const db = createPool({ delayMs: 1 });
    const query = db.pool.query;
    db.pool.query = async (sql, params) => (/SELECT s\.id, s\.name, s\.role_type FROM staff s|BETWEEN \$1::date AND \$2::date AND staff_id/
        .test(String(sql).replace(/\s+/g, ' ')) ? Promise.reject(new Error('synthetic comparison failure')) : query(sql, params));
    const { router, restore } = loadRouter(db.pool);
    try {
        const response = await call(handlerFor(router, '/report/monthly'), { month: '2026-12' });
        assert.equal(response.statusCode, 200);
        assert.equal(response.body.comparison, null);
        assert.equal(response.body.data.length, 1);
    } finally { restore(); }
});

test('R-09: journal CSV has Ukrainian headers, labels, dates, BOM and file name', async () => {
    const db = createPool({ delayMs: 1 });
    const { router, restore } = loadRouter(db.pool);
    try {
        const response = await call(handlerFor(router, '/report/export'), { from: '2026-12-01', to: '2026-12-31' });
        assert.equal(response.statusCode, 200, String(response.body));
        assert.match(response.headers['content-disposition'], /filename="zvit-personal-2026-12\.csv"/);
        assert.ok(response.body.startsWith('﻿'));
        const [header, row] = response.body.slice(1).split('\n');
        assert.doesNotMatch(header, /Overtime|[A-Za-z]/);
        assert.match(header, /Понаднормово, хв/);
        assert.match(row, /^Synthetic Animator;01\.12\.2026;/);
        assert.match(row, /;Картка професії;/);
        assert.doesNotMatch(row, /profession_card|GMT/);
        const journalSql = db.calls.find(item => /FROM hr_time_records tr JOIN staff s/.test(item.sql)).sql;
        assert.match(journalSql, /s\.is_active = true/);
        assert.match(journalSql, /tr\.record_date::text AS record_date/);
    } finally { restore(); }
});

test('N-08: table CSV has one row per person like the screen', async () => {
    const db = createPool({ delayMs: 1 });
    const { router, restore } = loadRouter(db.pool);
    try {
        const response = await call(handlerFor(router, '/report/export'),
            { from: '2026-12-01', to: '2026-12-31', format: 'table' });
        assert.equal(response.statusCode, 200, String(response.body));
        assert.match(response.headers['content-disposition'], /filename="zvit-personal-tablytsia-2026-12\.csv"/);
        const lines = response.body.slice(1).split('\n');
        assert.equal(lines.length, 2);
        assert.match(lines[0], /^Працівник;Професія;Змін за графіком;/);
        assert.match(lines[1], /^Synthetic Animator;Аніматор;1;/);
    } finally { restore(); }
});

test('R-09: invalid export periods are rejected before SQL', async () => {
    const db = createPool({ delayMs: 1 });
    const { router, restore } = loadRouter(db.pool);
    try {
        for (const query of [{}, { from: 'bad', to: '2026-12-31' }, { from: '2026-12-01', to: '2026-12-31', format: 'xlsx' }]) {
            const response = await call(handlerFor(router, '/report/export'), query);
            assert.equal(response.statusCode, 400, JSON.stringify(query));
            assert.match(response.body.error, /[А-Яа-яІіЇїЄє]/);
        }
        assert.equal(db.calls.length, 0);
    } finally { restore(); }
});
