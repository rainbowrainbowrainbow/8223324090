'use strict';

// The isolated runner starts the application once on TEST_DATABASE_URL: that is the ordinary,
// already filled database. The clean copies are disposable databases created next to it.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { CLEAR } = require('../../config/cleanInstallTables');
const { dropTestDatabase } = require('../helpers/drop-test-database');

const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'prepare-clean-install.js');
const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const COMPANY = 'Clean Copy Test Company';
const OWNER = {
    BOOTSTRAP_CREATOR_USERNAME: 'clean_owner',
    BOOTSTRAP_CREATOR_PASSWORD: crypto.randomBytes(16).toString('hex'),
    BOOTSTRAP_CREATOR_NAME: 'Clean Copy Owner'
};
// Runs the same steps as initializeDatabaseWithSchemaFence in server.js.
const STARTUP = `
    const { pool, initDatabase } = require('./db');
    const { runMigrations } = require('./db/migrate');
    (async () => { await initDatabase(); await runMigrations(pool); await initDatabase(); })()
        .then(() => pool.end(), error => { console.error(error.message); process.exit(1); });`;

// Reviewed: ordinary words that a cleared row and a neutral reference row happen to share.
const COMMON_WORDS = new Set([
    'kleshnya', 'guardian', 'system', 'Ігроман', 'Картопля фрі', 'Інструктор батутів', 'Шеф-повар', 'Бармен',
    'Офіціант', 'Охорона', 'Новачок', 'Спеціаліст', 'Анімація', 'Інше', 'Ціни', 'Офіс'
]);

const quote = name => `"${name.replace(/"/g, '""')}"`;

async function tableNames(pool) {
    const { rows } = await pool.query(
        "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
    return rows.map(row => row.name);
}

async function fingerprint(pool) {
    const result = {};
    for (const name of await tableNames(pool)) {
        const { rows: [row] } = await pool.query(
            `SELECT COUNT(*)::int AS count, md5(COALESCE(string_agg(t::text, E'\\n' ORDER BY t::text), '')) AS hash
               FROM public.${quote(name)} t`);
        result[name] = `${row.count}:${row.hash}`;
    }
    return result;
}

async function readTables(pool, names) {
    const result = {};
    for (const name of names) {
        const { rows } = await pool.query(`SELECT to_jsonb(t) AS row FROM public.${quote(name)} t`);
        if (rows.length) result[name] = rows.map(({ row }) => row);
    }
    return result;
}

/** Every text value inside a row, including values nested in JSON. */
function textValues(value) {
    if (typeof value === 'string') return [value];
    if (value && typeof value === 'object') return Object.values(value).flatMap(textValues);
    return [];
}

describe('clean install on PostgreSQL', { skip: !enabled && 'Run through scripts/run-isolated-postgres-tests.js' }, () => {
    const suffix = crypto.randomBytes(6).toString('hex');
    const cleanName = `clean_install_test_${suffix}`;
    const brokenName = `clean_install_broken_test_${suffix}`;
    let ordinaryUrl;
    let ordinary;
    let clean;

    const urlFor = name => Object.assign(new URL(ordinaryUrl), { pathname: `/${name}` }).toString();
    const run = (args, database, env = {}) => spawnSync(process.execPath, args, {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 120_000,
        env: {
            // The runner describes a local server with PG* variables: DATABASE_URL always requires SSL.
            ...process.env, LOG_LEVEL: 'error',
            ...(process.env.DATABASE_URL ? { DATABASE_URL: urlFor(database) } : { PGDATABASE: database }),
            BOOTSTRAP_CREATOR_USERNAME: '', BOOTSTRAP_CREATOR_PASSWORD: '', BOOTSTRAP_CREATOR_NAME: '', ...env
        }
    });
    const prepare = (database, named = database) => run(
        [SCRIPT, `--database=${named}`, `--company=${COMPANY}`], database, OWNER);

    before(async () => {
        ordinaryUrl = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, {
            ...process.env, DATABASE_URL: ''
        }).url.toString();
        ordinary = new Pool({ connectionString: ordinaryUrl, max: 2 });
        for (const name of [cleanName, brokenName]) await ordinary.query(`CREATE DATABASE ${quote(name)}`);
        clean = new Pool({ connectionString: urlFor(cleanName), max: 2 });
        // DROP DATABASE ... WITH (FORCE) in after() can reach a connection that is still closing.
        clean.on('error', error => { if (error.code !== '57P01') throw error; });
        const result = prepare(cleanName);
        assert.equal(result.status, 0, result.stderr);
    });

    after(async () => {
        await clean?.end();
        if (!ordinary) return;
        for (const name of [cleanName, brokenName]) {
            await dropTestDatabase(ordinary, name);
        }
        await ordinary.end();
    });

    it('leaves none of the first business\'s data in any table', async () => {
        const source = await readTables(ordinary, CLEAR);
        for (const name of ['staff', 'products', 'price_rules', 'decisions', 'timeline_resources']) {
            assert.ok(source[name]?.length, `the ordinary database must have rows in ${name}, or this test proves nothing`);
        }
        const nameColumns = /(^|_)(name|title|label|username|phone|email|telegram|instagram|address|question|decision)s?($|_)/i;
        const forbidden = new Set();
        for (const rows of Object.values(source)) {
            for (const row of rows) {
                for (const [column, value] of Object.entries(row)) {
                    if (nameColumns.test(column)) textValues(value).forEach(text => text.trim().length > 3 && forbidden.add(text.trim()));
                }
            }
        }
        assert.ok(forbidden.size > 300, `only ${forbidden.size} source values were collected`);

        // People are searched word by word, so a name inside a longer text is found too.
        const people = new Set([...source.staff, ...source.contractors]
            .flatMap(row => [row.name, row.display_name])
            .flatMap(name => String(name || '').toLowerCase().split(/[^\p{L}']+/u))
            // One staff card is named after its department.
            .filter(word => word.length > 3 && word !== 'охорона'));
        assert.ok(people.size > 50, `only ${people.size} name parts were collected`);

        // The company card starts with the own name only, so pages and prints do not show the first business.
        const { rows: [card] } = await clean.query("SELECT value FROM settings WHERE key = 'catalog_company:event_genix'");
        assert.deepEqual(JSON.parse(card?.value ?? 'null'), { name: COMPANY, logo: 'none', full: true });

        // schema_migrations keeps the file names of released migrations.
        const target = await readTables(clean, (await tableNames(clean)).filter(name => name !== 'schema_migrations'));
        const found = [];
        for (const [table, rows] of Object.entries(target)) {
            for (const text of rows.flatMap(textValues)) {
                if (forbidden.has(text.trim()) && !COMMON_WORDS.has(text.trim())) found.push(`${table}: ${text}`);
                if (/закревськ|zakrev|майстерн|(?<![a-z0-9])(?:\+?38)?0\d{9}(?!\d)|@[a-z0-9-]+\.[a-z]{2,}/i.test(text)) found.push(`${table}: ${text}`);
                // Rates and prices also hide in captions, for example "Markup (+15%)".
                if (/\d\s*%|×\s*\d|\d\s*(?:грн|₴)/i.test(text)) found.push(`${table}: rate or price in "${text.slice(0, 120)}"`);
                for (const word of text.toLowerCase().split(/[^\p{L}']+/u)) {
                    if (people.has(word)) found.push(`${table}: person "${word}" in ${text.slice(0, 80)}`);
                }
            }
            for (const row of rows) {
                for (const [column, value] of Object.entries(row)) {
                    // price_coins are points of the in-app game, not money.
                    if (column !== 'price_coins' && /price|amount|cost|salary|rate($|_)|budget/i.test(column) && Number(value) > 0) {
                        found.push(`${table}.${column} = ${value}`);
                    }
                }
            }
        }
        assert.deepEqual([...new Set(found)], []);
    });

    it('creates one company whose owner has working access', async () => {
        const { rows } = await clean.query(`
            SELECT u.username, u.role, o.name AS company, om.role AS company_role, b.context_key, b.access_mode, bm.role AS business_role
              FROM users u
              JOIN organization_memberships om ON om.user_id = u.id
              JOIN organizations o ON o.id = om.organization_id
              JOIN business_memberships bm ON bm.user_id = u.id
              JOIN businesses b ON b.id = bm.business_id`);
        assert.deepEqual(rows, [{
            username: OWNER.BOOTSTRAP_CREATOR_USERNAME, role: 'creator', company: COMPANY, company_role: 'owner',
            context_key: 'event_genix', access_mode: 'membership', business_role: 'creator'
        }]);
        const { rows: people } = await clean.query(
            "SELECT username FROM users WHERE username NOT IN ('guardian', 'system') ORDER BY 1");
        assert.deepEqual(people.map(row => row.username), [OWNER.BOOTSTRAP_CREATOR_USERNAME]);
    });

    it('has every migration and does not refill after a restart', async () => {
        const migrations = 'SELECT version FROM schema_migrations ORDER BY 1';
        assert.deepEqual((await clean.query(migrations)).rows, (await ordinary.query(migrations)).rows);
        const before = await fingerprint(clean);
        const result = run(['-e', STARTUP], cleanName);
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(await fingerprint(clean), before);
    });

    it('stops on a database that has data and changes nothing', async () => {
        const name = new URL(ordinaryUrl).pathname.slice(1);
        for (const [pool, database, named, message] of [
            [ordinary, name, name, /not empty/],
            [clean, cleanName, cleanName, /not empty/],
            [ordinary, name, cleanName, /--database names/]
        ]) {
            const before = await fingerprint(pool);
            const result = prepare(database, named);
            assert.notEqual(result.status, 0);
            assert.match(result.stderr, message);
            assert.deepEqual(await fingerprint(pool), before);
        }
    });

    it('does not let the application start on a half-prepared database', async () => {
        const pool = new Pool({ connectionString: urlFor(brokenName), max: 1 });
        try {
            await pool.query('CREATE TABLE settings (key VARCHAR(100) PRIMARY KEY, value TEXT)');
            await pool.query("INSERT INTO settings VALUES ('installation_profile', 'clean:preparing')");
            const result = run(['-e', STARTUP], brokenName);
            assert.notEqual(result.status, 0);
            assert.match(result.stderr, /did not finish/);
            assert.ok(!(await tableNames(pool)).includes('staff'));
        } finally {
            await pool.end();
        }
    });

    it('opens the closed sections to its only company, never salary, and closes them with a second company', async () => {
        const port = await new Promise((resolve, reject) => {
            const probe = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
                const free = probe.address().port;
                probe.close(() => resolve(free));
            });
        });
        const server = spawn(process.execPath, ['server.js'], {
            cwd: ROOT, stdio: 'ignore',
            env: {
                ...process.env, LOG_LEVEL: 'error', PORT: String(port), BACKGROUND_SCHEDULERS: '0',
                ...(process.env.DATABASE_URL ? { DATABASE_URL: urlFor(cleanName) } : { PGDATABASE: cleanName })
            }
        });
        let token = '';
        const call = async (method, route, body) => {
            const response = await fetch(`http://127.0.0.1:${port}/api${route}`, {
                method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                body: body === undefined ? undefined : JSON.stringify(body)
            });
            const text = await response.text();
            let data = text;
            try { data = JSON.parse(text); } catch { /* the export is a CSV file */ }
            return { status: response.status, data };
        };
        try {
            for (let attempt = 0; ; attempt++) {
                if (await call('GET', '/version').then(answer => answer.status === 200, () => false)) break;
                assert.ok(attempt < 120 && server.exitCode === null, 'the application did not start');
                await new Promise(resolve => setTimeout(resolve, 500));
            }
            token = (await call('POST', '/auth/login', {
                username: OWNER.BOOTSTRAP_CREATOR_USERNAME, password: OWNER.BOOTSTRAP_CREATOR_PASSWORD
            })).data.token;
            assert.ok(token);
            const { rows: [person] } = await clean.query(
                "INSERT INTO staff (name, department, position, role_type) VALUES ('Copy Person', 'animators', 'Animator', 'animator') RETURNING id");

            const profession = await call('POST', '/hr/professions', { key: 'copy_guide', title: 'Copy guide', department: 'quests' });
            assert.equal(profession.status, 200, JSON.stringify(profession.data));
            const renamed = await call('PUT', `/hr/professions/${profession.data.data.id}`, { key: 'copy_guide', title: 'Guide', department: 'tours' });
            assert.equal(renamed.data.data.title, 'Guide');
            const card = await call('GET', '/hr/professions/workspace/copy_guide');
            assert.equal(card.data.data.profession.department, 'tours');
            assert.notEqual(card.data.data.profession.isReadonly, true);
            assert.equal(card.data.data.parkDepartmentEditable, undefined);
            assert.equal((await call('POST', '/hr/professions/copy_guide/checklist/items', { title: 'Check props' })).data.success, true);
            assert.equal((await call('POST', '/hr/professions/copy_guide/shift-templates',
                { name: 'Morning', start: '10:00', end: '15:00', weekdays: [1] })).data.success, true);

            assert.equal((await call('GET', '/hr/kpi')).data.success, true);
            const exported = await call('GET', '/hr/report/export?from=2027-01-01&to=2027-01-28');
            assert.equal(exported.status, 200);

            for (const [method, route, code] of [
                ['GET', '/finance/report/salary', 'finance_salary_not_migrated'], ['POST', '/payroll/generate', 'payroll_not_migrated'],
                ['POST', '/hr/salary/commit', 'staff_not_migrated'], ['POST', '/hr/salary/adjustment', 'staff_not_migrated'],
                ['GET', '/staff/payroll', 'staff_not_migrated'], ['GET', '/staff/face-descriptors', 'staff_not_migrated'],
                ['POST', '/staff/checkin', 'staff_not_migrated'], ['POST', `/staff/${person.id}/face-descriptor`, 'staff_not_migrated'], ['GET', '/recurring', 'recurring_not_migrated'],
                ['GET', '/booking-templates', 'booking_templates_not_migrated'],
                ['GET', '/warehouse/photo-intake', 'warehouse_photo_intake_not_migrated']
            ]) {
                const answer = await call(method, route, method === 'GET' ? undefined : {});
                assert.equal(answer.status, 403, route);
                assert.equal(answer.data.code, code, route);
            }
            assert.equal((await call('POST', '/settings', { key: 'installation_profile', value: 'x' })).status, 403);

            // Attendance marks carry the rate only for holders of the payroll right (services/staffPayFieldAccess.js).
            const today = (await clean.query("SELECT (NOW() AT TIME ZONE 'Europe/Kyiv')::date::text AS day")).rows[0].day;
            const { rows: [second] } = await clean.query(`INSERT INTO staff (name, department, position, role_type)
                VALUES ('Copy Second', 'animators', 'Animator', 'animator') RETURNING id`);
            await clean.query("UPDATE staff SET hourly_rate = 914771, rate_unit = 'hour' WHERE id = ANY($1)", [[person.id, second.id]]);
            const { rows: [admin] } = await clean.query(`INSERT INTO users (username, password_hash, role, name)
                SELECT 'copy_admin', password_hash, 'admin', 'Copy Admin' FROM users WHERE username = $1 RETURNING id`, [OWNER.BOOTSTRAP_CREATOR_USERNAME]);
            await clean.query(`INSERT INTO organization_memberships (organization_id, user_id, role)
                SELECT id, $1, 'member' FROM organizations`, [admin.id]);
            await clean.query(`INSERT INTO business_memberships (organization_id, business_id, user_id, role, is_default)
                SELECT organization_id, id, $1, 'admin', true FROM businesses`, [admin.id]);
            const ownerToken = token;
            const adminToken = (await call('POST', '/auth/login', { username: 'copy_admin', password: OWNER.BOOTSTRAP_CREATOR_PASSWORD })).data.token;
            assert.ok(adminToken);
            const marks = async who => {
                token = who;
                await clean.query('DELETE FROM hr_time_records');
                const answers = [
                    await call('PUT', '/staff/schedule', { staffId: person.id, date: today, status: 'working', shiftStart: '09:00', shiftEnd: '21:00' }),
                    await call('POST', '/hr/clock-in', { staff_id: person.id }),
                    await call('POST', '/hr/clock-out', { staff_id: person.id }),
                    await call('POST', '/hr/mark-absent', { staff_id: second.id, status: 'sick' })
                ];
                for (const answer of answers) assert.equal(answer.status, 200, JSON.stringify(answer.data));
                return JSON.stringify(answers.map(answer => answer.data));
            };
            assert.doesNotMatch(await marks(adminToken), /914771|hourly_?rate|compensation_?(snapshot|allocations)/i);
            assert.match(await marks(ownerToken), /914771/);
            token = ownerToken;

            // «Випускний» starts empty: its people fill the catalogue, and agreed quotes outlive every change of it.
            assert.deepEqual((await call('GET', '/graduation/services?active=false')).data, []);
            const typed = { name: ' Copy show ', description: 'Bubbles and light', durationMin: 30, pricePerChild: 250.5, category: 'show' };
            token = adminToken;
            assert.equal((await call('POST', '/graduation/services', typed)).status, 403);
            token = ownerToken;
            const added = await call('POST', '/graduation/services', typed);
            assert.equal(added.status, 201, JSON.stringify(added.data));
            assert.deepEqual([added.data.name, Number(added.data.pricePerChild), added.data.sortOrder, added.data.isActive], ['Copy show', 250.5, 1, true]);
            const twin = await call('POST', '/graduation/services', { ...typed, name: 'Copy show' });
            assert.deepEqual([twin.status, twin.data.code], [409, 'graduation_service_exists']);
            const game = await call('POST', '/graduation/services', { name: 'Copy game', pricePerChild: 0, category: 'game' });
            assert.deepEqual([game.status, game.data.sortOrder], [201, 2]);
            const service = `/graduation/services/${added.data.id}`;
            assert.equal((await call('PUT', `/graduation/services/${game.data.id}`, { name: 'Copy show' })).data.code, 'graduation_service_exists');
            const quoted = await call('POST', '/graduation/quotes', {
                kidsCount: 10, discountPercent: 0, selectedServices: [{ serviceId: added.data.id, name: 'Copy show', price: 250.5 }],
                totalPerChild: 250.5, totalAll: 2505
            });
            assert.equal(quoted.status, 201, JSON.stringify(quoted.data));
            const quoteNow = async () => (await clean.query('SELECT selected_services, total_all FROM graduation_quotes WHERE id = $1', [quoted.data.id])).rows[0];
            const printed = async () => (await call('GET', `/graduation/quotes/${quoted.data.id}/proposal`)).data;
            const agreed = await quoteNow();
            assert.match(await printed(), /Copy show[\s\S]*Bubbles and light/);
            assert.equal((await call('PUT', service, { name: 'Renamed show', pricePerChild: 900, durationMin: 200 })).status, 200);
            assert.equal((await call('PUT', service, { isActive: false })).status, 200);
            assert.deepEqual((await call('GET', '/graduation/services')).data.map(item => item.name), ['Copy game']);
            assert.deepEqual(await quoteNow(), agreed);
            assert.match(await printed(), /Copy show/);
            assert.doesNotMatch(await printed(), /Renamed show|9[\s\u00a0]?000/);

            // A hidden service does not get into a quote, but the quote that has it can still be saved.
            const hiddenItem = { serviceId: added.data.id, name: 'Copy show', price: 250.5 };
            const gameItem = { serviceId: game.data.id, name: 'Copy game', price: 0 };
            const quotes = async () => (await clean.query('SELECT COUNT(*)::int AS n FROM graduation_quotes')).rows[0].n;
            const made = (items, fields = {}) => call('POST', '/graduation/quotes', { kidsCount: 10, selectedServices: items, totalPerChild: 0, totalAll: 0, ...fields });
            const countBefore = await quotes();
            const refused = await made([gameItem, hiddenItem]);
            assert.deepEqual([refused.status, refused.data.code], [409, 'graduation_service_hidden']);
            assert.match(refused.data.error, /«Renamed show»/);
            assert.equal(await quotes(), countBefore);
            const dated = await made([gameItem], { eventDate: '2027-05-28', eventStartTime: '10:00' });
            assert.equal(dated.status, 201);
            const save = async (id, items) => {
                const { data: { updatedAt } } = await call('GET', `/graduation/quotes/${id}`);
                return call('PUT', `/graduation/quotes/${id}`, { updatedAt, kidsCount: 12, discountPercent: 0, packageId: null, selectedServices: items, totalPerChild: 0, totalAll: 0 });
            };
            assert.equal((await save(dated.data.id, [gameItem, hiddenItem])).data.code, 'graduation_service_hidden');
            const kept = await save(quoted.data.id, [hiddenItem, gameItem]);
            assert.equal(kept.status, 200, JSON.stringify(kept.data));
            assert.deepEqual(kept.data.selectedServices.map(item => item.savedMinutes), [30, 0], 'the length of the first save stays');

            // The service had no length when the quote was saved: a later one changes neither the print nor the programme.
            const secondPrint = async () => (await call('GET', `/graduation/quotes/${dated.data.id}/proposal`)).data;
            const printBefore = await secondPrint();
            assert.equal((await call('PUT', `/graduation/services/${game.data.id}`, { durationMin: 90 })).status, 200);
            assert.equal(await secondPrint(), printBefore);
            const fresh = await made([gameItem]);
            assert.equal(fresh.data.selectedServices[0].savedMinutes, 90, 'a new quote takes the new length');

            await clean.query("INSERT INTO organizations (slug, name) VALUES ('second', 'Second')");
            assert.equal((await call('GET', '/hr/kpi')).data.code, 'staff_not_migrated');
            assert.equal((await call('POST', '/hr/attendance/close-by-plan', {})).data.code, 'staff_not_migrated');
        } finally {
            const stopped = new Promise(resolve => server.once('exit', resolve));
            if (server.exitCode === null) { server.kill('SIGKILL'); await stopped; }
        }
    });
});
