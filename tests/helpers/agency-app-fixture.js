'use strict';

// A clean copy of the CRM in the agency mode with its own running server, next to the database of the runner.
// Every name, phone and address is invented.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { dropTestDatabase } = require('./drop-test-database');

const ROOT = path.resolve(__dirname, '..', '..');
const OWNER = 'agency_owner';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

const freePort = () => new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => { const { port } = socket.address(); socket.close(error => (error ? reject(error) : resolve(port))); });
});

async function startAgencyApp({ profile = 'agency' } = {}) {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const database = `agency_mode_test_${crypto.randomBytes(6).toString('hex')}`;
    const admin = new Pool({ connectionString: target.url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${database}"`);
    const url = Object.assign(new URL(target.url), { pathname: `/${database}` });
    const password = crypto.randomBytes(16).toString('hex');
    const port = await freePort();
    const env = {
        PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8', NODE_ENV: 'test', LOG_LEVEL: 'error', PORT: String(port),
        // DATABASE_URL always requires SSL, so a local server is described with PG* variables.
        PGHOST: url.hostname, PGPORT: url.port || '5432', PGUSER: decodeURIComponent(url.username),
        PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: database, JWT_SECRET: crypto.randomBytes(32).toString('hex'),
        BOOTSTRAP_CREATOR_USERNAME: OWNER, BOOTSTRAP_CREATOR_PASSWORD: password, BOOTSTRAP_CREATOR_NAME: 'Власник Агенції',
        BACKUP_OUTBOUND_HOLD: 'true', PAYMENT_OUTBOX_WAKEUP_DISABLED: 'true', RATE_LIMIT_MAX: '100000', LOGIN_RATE_LIMIT_MAX: '1000'
    };
    let child;
    let db;
    const stop = async () => {
        if (child && child.exitCode === null) {
            const closed = new Promise(resolve => child.once('exit', resolve));
            child.kill('SIGTERM');
            const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
            await closed;
            clearTimeout(timer);
        }
        await db?.end();
        await dropTestDatabase(admin, database);
        await admin.end();
    };
    try {
        const prepared = spawnSync(process.execPath, ['scripts/prepare-clean-install.js', `--database=${database}`, '--company=Свято поруч', `--profile=${profile}`],
            { cwd: ROOT, env, encoding: 'utf8', timeout: 120_000 });
        assert.equal(prepared.status, 0, prepared.stderr);
        db = new Pool({ connectionString: url.toString(), max: 4 });
        db.on('error', error => { if (error.code !== '57P01') throw error; });
        let output = '';
        child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
        for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-8000); });
        const origin = `http://127.0.0.1:${port}`;
        for (const end = Date.now() + 90_000; ;) {
            if (await fetch(origin + '/api/health').then(response => response.ok, () => false)) break;
            assert.ok(child.exitCode === null && Date.now() < end, `the agency copy did not start: ${output}`);
            await pause(250);
        }
        const api = async (person, method, route, body, context = 'event_genix') => {
            const response = await fetch(origin + route, {
                method, headers: { ...(person ? { authorization: `Bearer ${person.token}` } : {}), 'content-type': 'application/json', 'x-business-context': context },
                body: body === undefined ? undefined : JSON.stringify(body)
            });
            const text = await response.text();
            let data = null;
            try { data = JSON.parse(text); } catch { /* not JSON */ }
            return { status: response.status, data, text };
        };
        const login = async (username, secret) => {
            const { status, data } = await api(null, 'POST', '/api/auth/login', { username, password: secret });
            assert.equal(status, 200, JSON.stringify(data));
            return { token: data.token, user: data.user, id: Number(data.user.id) };
        };
        const owner = { ...(await login(OWNER, password)), role: 'creator' };

        /** An account with its staff card, in the company of the copy unless `context` says otherwise. */
        const addPerson = async (role, name, { context = 'event_genix' } = {}) => {
            const username = `${role}.${crypto.randomBytes(4).toString('hex')}`;
            const secret = crypto.randomBytes(16).toString('hex');
            const created = await api(owner, 'POST', '/api/users', {
                username, password: secret, name, role, businessContexts: [context], defaultBusinessContext: context, activateMembership: true
            });
            assert.equal(created.status, 200, `${role}: ${created.text}`);
            const id = Number(created.data.user.id);
            const { rows: [staff] } = await db.query(
                "INSERT INTO staff (name, department, position, role_type) VALUES ($1, 'animators', 'Аніматор', 'animator') RETURNING id", [name]);
            await db.query(`INSERT INTO employee_profiles (user_id, staff_id, full_name) VALUES ($1, $2, $3)
                ON CONFLICT (user_id) WHERE user_id IS NOT NULL DO UPDATE SET staff_id = EXCLUDED.staff_id`, [id, staff.id, name]);
            return { ...(await login(username, secret)), role, name, staffId: staff.id, lineId: String(staff.id) };
        };
        const workOn = async (date, people) => {
            for (const person of people) {
                await db.query("INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status) VALUES ($1, $2, '09:00', '21:00', 'working')",
                    [person.staffId, date]);
                const { rows: [shift] } = await db.query(
                    `INSERT INTO hr_shifts (staff_id, shift_date, planned_start, planned_end, break_minutes, shift_type, profession_key, created_by)
                     VALUES ($1, $2::date, '09:00', '21:00', 0, 'regular', 'animator', 'agency_test') RETURNING id`, [person.staffId, date]);
                await db.query(
                    `INSERT INTO hr_shift_segments (hr_shift_id, profession_key, planned_start, planned_end, break_minutes, sort_order, created_by, updated_by)
                     VALUES ($1, 'animator', '09:00', '21:00', 0, 0, 'agency_test', 'agency_test')`, [shift.id]);
            }
        };
        return { db, origin, api, owner, addPerson, workOn, stop };
    } catch (error) {
        await stop().catch(() => {});
        throw error;
    }
}

module.exports = { startAgencyApp };
