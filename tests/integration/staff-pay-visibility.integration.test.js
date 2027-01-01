'use strict';

// Pay data about staff leaves the server only with the payroll-view right.
// Every pay value below is a recognisable number (never a row version or a part of a second), so any answer carrying one is caught
// whatever the field is called.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const ROOT = path.resolve(__dirname, '../..');
const PAY_VALUE = /(?<![0-9.])91477[0-9](?![0-9])/;
const PAY_KEY = /^(rate|hourly_?rate|explicit_?rate|fallback_?rate|compensation_?(snapshot|allocations))$/i;
const TARGET = 777;
const SECOND = 778;
const WITHOUT_PAY = ['admin', 'senior_manager', 'manager', 'security', 'waiter'];

function payPaths(value, at = '') {
    if (Array.isArray(value)) return value.flatMap(item => payPaths(item, `${at}[]`));
    if (!value || typeof value !== 'object') return PAY_VALUE.test(String(value)) ? [at] : [];
    return Object.entries(value).flatMap(([key, nested]) => [
        ...(PAY_KEY.test(key) && nested !== null ? [`${at}.${key}`] : []), ...payPaths(nested, `${at}.${key}`)
    ]);
}

// Every plain read of the CRM, with the synthetic person and today's date filled in.
function crmReads(today) {
    const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    const query = `?date=${today}&from=${today}&to=${today}&month=${today.slice(0, 7)}&staff_id=${TARGET}&staffId=${TARGET}&q=Synthetic`;
    const reads = new Set();
    for (const [, mount, file] of server.matchAll(/app\.use\('(\/api[^']*)',\s*require\('\.\/routes\/([^']+)'\)\)/g)) {
        // Outside services and machine clients are not staff screens.
        if (/hermes|agent|telegram|music|payments|backup/.test(file)) continue;
        const source = fs.readFileSync(path.join(ROOT, 'routes', `${file}.js`), 'utf8');
        for (const [, route] of source.matchAll(/router\.get\(\s*'([^']+)'/g)) {
            if (/stream|logout/.test(route)) continue;
            const filled = route.replace(/:(date|from|to)\b/g, today).replace(/:month\b/g, today.slice(0, 7))
                .replace(/:(key|professionKey|identity)\b/g, 'waiter').replace(/:\w+(\([^)]*\))?/g, String(TARGET));
            reads.add(mount + (filled === '/' ? '' : filled) + query);
        }
    }
    // A person's own pay in their own profile is theirs to see.
    return [...reads].filter(read => !read.startsWith('/api/auth/profile/me/salary'));
}

test('staff pay leaves the server only with the payroll right', { timeout: 300000 }, async t => {
    const f = await createParkWorkFixture([...WITHOUT_PAY, 'hr']);
    t.after(() => f.db.end());
    const actor = role => f.actors.find(item => item.role === role);
    const today = (await f.db.query("SELECT (NOW() AT TIME ZONE 'Europe/Kyiv')::date::text AS day")).rows[0].day;
    for (const [id, rate] of [[TARGET, 914771], [SECOND, 914772]]) {
        await f.db.query(`INSERT INTO staff (id, name, department, position, role_type, is_active, hourly_rate, rate_unit)
            VALUES ($1, $3, 'cafe', 'QA', 'waiter', true, $2, 'hour')`, [id, rate, `Synthetic pay ${id}`]);
        await f.db.query(`INSERT INTO staff_role_assignments (staff_id, profession_key) VALUES ($1, 'waiter')
            ON CONFLICT DO NOTHING`, [id]);
        await f.db.query(`INSERT INTO staff_profession_rates (staff_id, profession_key, hourly_rate)
            VALUES ($1, 'waiter', 914773)`, [id]);
        await f.db.query(`INSERT INTO salary_adjustments (staff_id, month, type, amount, reason)
            VALUES ($1, $2, 'bonus', 914774, 'synthetic')`, [id, today.slice(0, 7)]);
    }

    const seen = [];
    async function call(role, method, route, body, { expected } = {}) {
        const answer = await f.api(actor(role), method, route, body);
        if (expected) assert.equal(answer.status, expected, `${role} ${method} ${route}: ${JSON.stringify(answer.data)?.slice(0, 200)}`);
        const paths = payPaths(answer.data);
        if (role !== 'hr') {
            const leaked = paths.filter(at => !/\.(has|is)[A-Z]/.test(at));
            if (answer.status < 300 && /^\/api\/(hr|staff)\//.test(route) ? leaked.length : PAY_VALUE.test(JSON.stringify(answer.data) || '')) {
                seen.push(`${role} ${method} ${route.split('?')[0]}: ${[...new Set(leaked)].slice(0, 4).join(', ')}`);
            }
        }
        return { ...answer, paths };
    }
    async function clearAttendance() {
        await f.db.query('DELETE FROM staff_checkins WHERE staff_id = ANY($1)', [[TARGET, SECOND]]);
        await f.db.query('DELETE FROM hr_time_records WHERE staff_id = ANY($1)', [[TARGET, SECOND]]);
    }
    async function attendanceRound(role) {
        await clearAttendance();
        await call(role, 'PUT', '/api/staff/schedule', { staffId: TARGET, date: today, status: 'working',
            shiftStart: '09:00', shiftEnd: '21:00' }, { expected: 200 });
        const arrived = await call(role, 'POST', '/api/hr/clock-in', { staff_id: TARGET }, { expected: 200 });
        const left = await call(role, 'POST', '/api/hr/clock-out', { staff_id: TARGET }, { expected: 200 });
        const absent = await call(role, 'POST', '/api/hr/mark-absent', { staff_id: SECOND, status: 'sick' }, { expected: 200 });
        const { rows: [record] } = await f.db.query(`SELECT id, updated_at::text AS version, compensation_snapshot
            FROM hr_time_records WHERE staff_id = $1`, [TARGET]);
        assert.match(JSON.stringify(record.compensation_snapshot), PAY_VALUE, 'the stored pay record stays complete');
        const corrected = await call(role, 'PUT', `/api/hr/records/${record.id}/correct`,
            { record_version: record.version, status: 'present', notes: 'synthetic correction' });
        return [arrived, left, absent, corrected];
    }

    await t.test('marks made by people without the payroll right', async () => {
        for (const role of ['admin', 'senior_manager']) {
            const answers = await attendanceRound(role);
            assert.ok(answers[0].data.data.clock_in, 'the mark itself is still answered');
            assert.equal(answers[0].data.data.staff_id, TARGET);
        }
        assert.deepEqual(seen.splice(0), []);
    });
    await t.test('payroll right still receives the rate with the mark', async () => {
        const [arrived] = await attendanceRound('hr');
        assert.ok(arrived.paths.some(at => at.endsWith('compensationAllocations[].rate')));
    });
    await t.test('every read of the CRM', async () => {
        const reads = crmReads(today);
        assert.ok(reads.length > 400, `reads found: ${reads.length}`);
        for (const role of ['admin', 'waiter']) for (const read of reads) await call(role, 'GET', read);
        assert.deepEqual(seen.splice(0), []);
    });

    // An installation that has not moved to memberships keeps the older, wider routes.
    await f.db.query("UPDATE businesses SET access_mode = 'compatibility'");
    await f.db.query('DELETE FROM business_memberships');
    await f.db.query('DELETE FROM organization_memberships');
    await t.test('compatibility mode: marks and the arrival journal', async () => {
        await attendanceRound('admin');
        for (const role of WITHOUT_PAY) {
            await clearAttendance();
            await call(role, 'POST', '/api/staff/checkin', { staffId: SECOND }, { expected: 200 });
            await call(role, 'POST', '/api/staff/checkout', { staffId: SECOND }, { expected: 200 });
        }
        assert.deepEqual(seen.splice(0), []);
    });
    await t.test('compatibility mode: reads for every role', async () => {
        await attendanceRound('hr');
        const reads = crmReads(today);
        for (const role of WITHOUT_PAY) {
            for (const read of reads.filter(item => role === 'admin' || /^\/api\/(hr|staff|users|employees|center)/.test(item))) {
                await call(role, 'GET', read);
            }
        }
        assert.deepEqual(seen.splice(0), []);
    });
    await t.test('hours are saved without touching the hidden rate', async () => {
        const saved = await call('admin', 'PUT', `/api/hr/professions/waiter/staff/${TARGET}/conditions`, {
            rateMode: 'unchanged', rate: null, shiftPreferences: [
                { dayType: 'weekday', startTime: '10:00', endTime: '19:00' }, { dayType: 'weekend', startTime: null, endTime: null }]
        }, { expected: 200 });
        assert.equal(saved.data.data.shiftPreferences.find(item => item.dayType === 'weekday').startTime, '10:00');
        const { rows } = await f.db.query('SELECT hourly_rate::int AS rate FROM staff_profession_rates WHERE staff_id = $1', [TARGET]);
        assert.deepEqual(rows, [{ rate: 914773 }]);
        assert.deepEqual(seen.splice(0), []);
    });
});
