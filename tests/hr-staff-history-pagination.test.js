'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');

// TEAM-020: GET /api/hr/staff/:id/history pages with an additive `before` cursor.
// The pool below evaluates the route's real SQL shape against a synthetic
// hr_audit_log: WHERE staff_id, optional keyset cursor, ORDER BY created_at DESC,
// id DESC, LIMIT. Several events share one created_at so the id tie-break matters.

const STAFF_ID = 9701;
const OTHER_STAFF_ID = 9702;
const AUDIT = [];
for (let index = 1; index <= 250; index += 1) {
    const second = Math.floor(index / 3); // three events per second
    AUDIT.push({
        id: index,
        action: 'staff_update',
        staff_id: index % 10 === 0 ? OTHER_STAFF_ID : STAFF_ID,
        performed_by: 'synthetic_operator',
        details: { changed_fields: ['notes'] },
        ip_address: '127.0.0.1',
        created_at: new Date(Date.UTC(2026, 11, 1, 10, 0, second)).toISOString()
    });
}

function newestFirst(a, b) {
    return b.created_at.localeCompare(a.created_at) || b.id - a.id;
}

function selectAudit(normalized, params) {
    assert.match(normalized, /FROM hr_audit_log WHERE staff_id = \$1/);
    assert.match(normalized, /ORDER BY created_at DESC, id DESC LIMIT \$2$/);
    const staffId = Number(params[0]);
    const limit = Number(params[1]);
    let rows = AUDIT.filter(row => row.staff_id === staffId);
    if (normalized.includes('(created_at, id) < (')) {
        assert.match(normalized, /WHERE cursor_row\.id = \$3 AND cursor_row\.staff_id = \$1/);
        const cursor = AUDIT.find(row => row.id === Number(params[2]) && row.staff_id === staffId);
        rows = cursor ? rows.filter(row => newestFirst(row, cursor) > 0) : [];
    } else {
        assert.equal(params.length, 2, 'no cursor parameter without before');
    }
    return rows.sort(newestFirst).slice(0, limit);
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
            assert.match(normalized, /^(SELECT|WITH)\b/i, 'history may only read');
            const rows = normalized.includes('FROM hr_audit_log') ? selectAudit(normalized, params) : [];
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

const expectedIds = AUDIT.filter(row => row.staff_id === STAFF_ID).sort(newestFirst).map(row => row.id);

test('staff history pages past 100 events with the before cursor and keeps the old limit-only contract', async t => {
    await withActualHrRouter(async ({ state, calls, request }) => {
        state.actor = { role: 'creator' };

        await t.test('limit-only call returns the same newest rows and adds paging hints', async () => {
            const response = await request(`/api/hr/staff/${STAFF_ID}/history?limit=30`);
            assert.equal(response.status, 200, response.text);
            assert.equal(response.body.success, true);
            assert.deepEqual(response.body.data.map(row => row.id), expectedIds.slice(0, 30));
            assert.equal(response.body.hasMore, true);
            assert.equal(response.body.nextBefore, expectedIds[29]);
            const call = calls.at(-1);
            assert.deepEqual(call.params.map(String), [String(STAFF_ID), '31'], 'one extra row decides hasMore');
        });

        await t.test('default and clamped limits are unchanged', async () => {
            const byDefault = await request(`/api/hr/staff/${STAFF_ID}/history`);
            assert.equal(byDefault.body.data.length, 50);
            const clamped = await request(`/api/hr/staff/${STAFF_ID}/history?limit=500`);
            assert.equal(clamped.body.data.length, 100);
            assert.deepEqual(clamped.body.data.map(row => row.id), expectedIds.slice(0, 100));
        });

        await t.test('walking the cursor returns every event exactly once, beyond 100', async () => {
            const seen = [];
            let before = null;
            let pages = 0;
            do {
                const query = before ? `limit=30&before=${before}` : 'limit=30';
                const response = await request(`/api/hr/staff/${STAFF_ID}/history?${query}`);
                assert.equal(response.status, 200, response.text);
                seen.push(...response.body.data.map(row => row.id));
                before = response.body.hasMore ? response.body.nextBefore : null;
                pages += 1;
                assert.ok(pages < 20, 'paging terminates');
            } while (before);
            assert.ok(expectedIds.length > 100, 'fixture is larger than the old cap');
            assert.deepEqual(seen, expectedIds);
            assert.equal(new Set(seen).size, seen.length, 'no duplicates across pages with equal timestamps');
        });

        await t.test('last page reports no more rows', async () => {
            const tail = expectedIds[expectedIds.length - 3];
            const response = await request(`/api/hr/staff/${STAFF_ID}/history?limit=30&before=${tail}`);
            assert.deepEqual(response.body.data.map(row => row.id), expectedIds.slice(-2));
            assert.equal(response.body.hasMore, false);
            assert.equal(response.body.nextBefore, null);
        });

        await t.test('a cursor of another person yields nothing instead of leaking their timeline', async () => {
            const foreign = AUDIT.find(row => row.staff_id === OTHER_STAFF_ID).id;
            const response = await request(`/api/hr/staff/${STAFF_ID}/history?limit=30&before=${foreign}`);
            assert.equal(response.status, 200);
            assert.deepEqual(response.body.data, []);
            assert.equal(response.body.hasMore, false);
        });

        await t.test('malformed cursors are rejected before SQL', async () => {
            for (const value of ['abc', '0', '-5', '1.5']) {
                const count = calls.length;
                const response = await request(`/api/hr/staff/${STAFF_ID}/history?limit=30&before=${value}`);
                assert.equal(response.status, 400, value);
                assert.equal(response.body.field, 'before');
                assert.equal(calls.length, count, `${value}: no query`);
            }
        });
    });
});
