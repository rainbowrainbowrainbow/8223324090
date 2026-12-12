'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');

// Team list signals on GET /api/hr/staff: next_shift and document_alert_count are
// additive fields computed in two batched read-only queries; a failing signal query
// must not break the list.

const STAFF = [
    { id: 11, name: 'Synthetic Worker A', is_active: true, role_type: 'animator', secondary_professions: [] },
    { id: 12, name: 'Synthetic Worker B', is_active: true, role_type: 'barista', secondary_professions: [] },
    { id: 13, name: 'Synthetic Worker C', is_active: false, role_type: 'host', secondary_professions: [] }
];
let failSignals = false;
const signalCalls = [];

function answer(normalized, params) {
    if (normalized.startsWith('SELECT id, name, department, position, phone') && normalized.includes('FROM staff')) return STAFF;
    if (normalized.includes('FROM staff_schedule') && normalized.includes('DISTINCT ON (staff_id)')) {
        signalCalls.push({ kind: 'shift', params });
        if (failSignals) throw new Error('synthetic schedule failure');
        assert.deepEqual([...params[0]].sort(), [11, 12, 13]);
        assert.match(normalized, /LEFT\(date::text, 10\) >= to_char\(now\(\) AT TIME ZONE 'Europe\/Kyiv', 'YYYY-MM-DD'\)/, 'today in Kyiv bounds the next shift');
        assert.deepEqual(params[1], ['dayoff', 'day_off', 'vacation', 'sick', 'absent']);
        return [{ staff_id: 11, date: '2026-12-14', shift_start: '11:00', shift_end: '19:00' }];
    }
    if (normalized.includes('FROM staff_documents sd') && normalized.includes('GROUP BY staff_id')) {
        signalCalls.push({ kind: 'alerts', params });
        if (failSignals) throw new Error('synthetic alerts failure');
        assert.match(normalized, /INTERVAL '30 days'/);
        return [{ staff_id: 12, count: 2 }];
    }
    return [];
}

async function withActualHrRouter(run) {
    const savedCache = new Map(Object.entries(require.cache));
    const state = { actor: {} };
    const calls = [];
    const sideEffects = [];
    const pool = {
        async connect() { sideEffects.push('connect'); throw new Error('Unexpected write connection'); },
        async query(sql, params = []) {
            const normalized = String(sql).replace(/\s+/g, ' ').trim();
            calls.push({ sql: normalized, params });
            assert.match(normalized, /^(SELECT|WITH)\b/i, 'list may only read');
            const rows = answer(normalized, params);
            return { rows: structuredClone(rows), rowCount: rows.length };
        }
    };
    let server;
    function installMock(modulePath, exports) {
        const id = require.resolve(modulePath);
        require.cache[id] = { id, filename: id, loaded: true, exports };
    }
    try {
        for (const modulePath of ['../middleware/auth', '../routes/hr']) delete require.cache[require.resolve(modulePath)];
        installMock('../db', { pool });
        installMock('../utils/logger', { createLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) });
        for (const name of [
            'websocket', 'accountSecurity', 'accountOnboarding', 'costumeInventory', 'taskExecution',
            'taskPerformancePolicy', 'staffLifecycle', 'hrVacancyPlatformFormatter',
            'hrPayrollPeriod', 'payroll', 'payrollSettlement', 'hrPayrollSchemes', 'hrPayrollProfiles',
            'liveMultiSegmentQa', 'hrStaffDocuments', 'hrStaffMedicalBook', 'hrStaffResources',
            'hrAttendanceDocuments', 'hrAttendanceDocumentsPdf', 'booking'
        ]) {
            installMock(`../services/${name}`, new Proxy({}, {
                get(_target, key) {
                    return () => {
                        sideEffects.push(`${name}.${String(key)}`);
                        throw new Error(`Unexpected service call: ${name}.${String(key)}`);
                    };
                }
            }));
        }
        installMock('../services/hrOnboarding', {
            attachOnboardingAssignments: async rows => rows
        });
        installMock('../services/professionChecklists', {
            loadProfessionChecklistProgressBatch: async () => ({ byAssignment: {} })
        });
        const { applyMembershipAccess, buildMembershipAccess } = require('../services/businessMembership');
        const actualAuth = require('../middleware/auth');
        const authenticateFixture = (req, res, next) => {
            if (state.actor.unauthenticated) return res.status(401).json({ success: false, code: 'auth_required' });
            const context = req.headers['x-business-context'] || 'event_genix';
            const principal = { id: 9101, username: 'synthetic_staff_reader', role: state.actor.role || 'director',
                business_contexts: ['event_genix', 'dar', 'crm'], default_business_context: 'event_genix' };
            const registry = ['event_genix', 'dar', 'crm'].map((key, index) => ({
                business_id: index + 1,
                organization_id: key === 'dar' || state.actor.otherOrganization && key === 'event_genix' ? 2 : 1,
                context_key: key, access_mode: state.actor.compatibility && key === 'event_genix'
                    ? 'compatibility' : 'membership',
                business_status: state.actor.inactive && key === 'event_genix' ? 'inactive' : 'active',
                organization_status: state.actor.inactiveOrganization && key === 'event_genix' ? 'inactive' : 'active'
            }));
            const memberships = registry.filter(row => !(state.actor.revoked && row.context_key === 'event_genix')
                && !(state.actor.compatibility && row.context_key === 'event_genix'))
                .map(row => ({ ...row, organization_id: state.actor.otherOrganization && row.context_key === 'event_genix'
                    ? 1 : row.organization_id, role: principal.role, organization_role: 'member', business_modules: [],
                    is_default: row.context_key === 'event_genix', action_allowlist: state.actor.allow || [],
                    action_denylist: state.actor.deny || [] }));
            req.user = applyMembershipAccess(principal, buildMembershipAccess(principal, memberships, context, registry));
            if (state.actor.staleActiveBusinessId && req.user.activeBusinessMembership) {
                req.user.activeBusinessMembership = { ...req.user.activeBusinessMembership, businessId: 999 };
            }
            return next();
        };
        installMock('../middleware/auth', { ...actualAuth, authenticateToken: authenticateFixture });
        const app = express();
        app.use(express.json());
        const { requireLegacyBusinessSurface } = require('../services/legacyBusinessSurface');
        app.use('/api/staff', authenticateFixture, requireLegacyBusinessSurface('staff', { parkScheduleRouter: 'staff' }));
        app.post('/api/staff', (_req, res) => res.json({ reached: true }));
        app.use('/api/hr', authenticateFixture, require('../routes/hr'));
        server = await new Promise(resolve => {
            const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
        });
        const origin = `http://127.0.0.1:${server.address().port}`;
        async function request(path, options = {}) {
            const response = await fetch(origin + path, {
                method: options.method || 'GET',
                body: options.body === undefined ? undefined : JSON.stringify(options.body),
                headers: { 'X-Business-Context': options.context || 'event_genix', 'Content-Type': 'application/json' }
            });
            const text = await response.text();
            return { status: response.status, body: text ? JSON.parse(text) : null, text };
        }
        await run({ state, calls, request });
        assert.deepEqual(sideEffects, [], 'no write, payroll, account or document service was called');
    } finally {
        if (server) {
            server.closeAllConnections();
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        for (const id of Object.keys(require.cache)) if (!savedCache.has(id)) delete require.cache[id];
        for (const [id, cached] of savedCache) require.cache[id] = cached;
    }
}

test('GET /api/hr/staff adds next_shift and document_alert_count without breaking the list', async t => {
    await withActualHrRouter(async ({ state, request }) => {
        state.actor = { role: 'creator' };
        await t.test('signals are attached per person', async () => {
            failSignals = false;
            const response = await request('/api/hr/staff');
            assert.equal(response.status, 200, response.text);
            const byId = new Map(response.body.data.map(row => [row.id, row]));
            assert.deepEqual(byId.get(11).next_shift, { date: '2026-12-14', start: '11:00', end: '19:00' });
            assert.equal(byId.get(12).next_shift, null);
            assert.equal(byId.get(11).document_alert_count, 0);
            assert.equal(byId.get(12).document_alert_count, 2);
            assert.deepEqual(signalCalls.map(call => call.kind), ['shift', 'alerts']);
        });
        await t.test('a failing signal query leaves the list intact', async () => {
            failSignals = true;
            const response = await request('/api/hr/staff');
            assert.equal(response.status, 200, response.text);
            assert.equal(response.body.data.length, 3);
            assert.equal(Object.hasOwn(response.body.data[0], 'next_shift'), false);
            assert.equal(Object.hasOwn(response.body.data[0], 'document_alert_count'), false);
        });
    });
});
