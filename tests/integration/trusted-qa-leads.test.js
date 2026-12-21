'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { Pool } = require('pg');
const { controller, target, limits } = require('../../scripts/trusted-qa-leads');

const enabled = process.env.QA6_ISOLATED === 'true';
test('QA6 registry and recovery on a dedicated CRM', { skip: !enabled, timeout: 180000 }, async t => {
    const qa = controller();
    const { runId, marker, date, base } = qa;
    const db = new Pool({ connectionString: target().url.href });
    t.after(async () => { await qa.close(); await db.end(); });
    const query = async (sql, args) => (await db.query(sql, args)).rows;
    const main = new Pool({ connectionString: target({ ...process.env, TEST_DATABASE_URL: process.env.QA6_CONTROL_DATABASE_URL }).url.href });
    t.after(() => main.end());
    const username = 'qa_' + runId;
    for (const instance of [main, db]) {
        const { rows: [actor] } = await instance.query(
            `INSERT INTO users(username,password_hash,name,role,is_active,business_contexts,default_business_context)
             SELECT $1,password_hash,'QA','senior_manager',true,ARRAY['event_genix'],'event_genix'
             FROM users WHERE username=$2 RETURNING id`, [username,process.env.TEST_USER]);
        await instance.query(`INSERT INTO organization_memberships(organization_id,user_id)
            SELECT DISTINCT organization_id,$1::int FROM businesses WHERE context_key='event_genix'`, [actor.id]);
        await instance.query(`INSERT INTO business_memberships(organization_id,business_id,user_id,role)
            SELECT organization_id,id,$1,'senior_manager' FROM businesses WHERE context_key='event_genix'`, [actor.id]);
    }
    const qaToken = randomBytes(32).toString('base64url');
    const endpoint = '/api/trusted-lead-qa/';
    let token;
    async function api(path, data, method = data ? 'POST' : 'GET') {
        const r = await fetch(base + (token ? endpoint : '/api/') + path, {
            method, redirect: 'error', headers: { 'Content-Type': 'application/json',
                ...(token ? { Authorization: 'Bearer ' + token, 'X-Lead-QA-Token': qaToken, 'X-QA-Run-Request-Id': randomUUID() } : {}) },
            body: data ? JSON.stringify(data) : undefined
        });
        const body = await r.json();
        if (r.status >= 500) throw Error('HTTP ' + r.status + ' on ' + path);
        return { ...body, http: r.status };
    }
    const creator = await api('auth/login', { username: process.env.TEST_USER, password: process.env.TEST_PASS });
    const login = await api('auth/login', { username, password: process.env.TEST_PASS });
    assert.equal(login.user?.role, 'senior_manager');
    token = login.token;
    const [sentinel] = await query("INSERT INTO customers (name,business_context) VALUES ($1,'event_genix') RETURNING id",
        [marker + ' outside']);
    const outside = () => query('SELECT md5(to_jsonb(c)::text) AS fingerprint FROM customers c WHERE id=$1', [sentinel.id]);
    const before = await outside();
    const capture = async () => (await main.query(`SELECT
        (SELECT count(*) FROM leads) leads, (SELECT count(*) FROM customers) customers,
        (SELECT count(*) FROM bookings) bookings, (SELECT count(*) FROM history) history,
        (SELECT count(*) FROM finance_transactions) finance, (SELECT count(*) FROM outbox_events) outbox,
        (SELECT count(*) FROM user_action_log WHERE username=$1) audit,
        (SELECT count(*) FROM trusted_qa_runs) runs`, [username])).rows;
    const baseline = await capture();
    const tool = require.resolve('../../scripts/trusted-qa-leads');
    const prepared = JSON.parse(execFileSync(process.execPath,
        [tool, 'prepare', runId, 'PREPARE-' + runId, String(login.user.id), process.env.RAILWAY_GIT_COMMIT_SHA],
        { input: qaToken, encoding: 'utf8', timeout: 30000, windowsHide: true }));
    assert.equal(prepared.runId, runId);
    assert.deepEqual(Object.keys(prepared).sort(), ['expiresAt','runId']);
    const headers = () => ({ Authorization: 'Bearer ' + token, 'X-Lead-QA-Token': qaToken,
        'X-QA-Run-Request-Id': randomUUID(), 'Content-Type': 'application/json' });
    const probe = async (path, h, data) => {
        const r = await fetch(base + path, { method: data ? 'POST' : 'GET', headers: h,
            redirect: 'error', body: data && JSON.stringify(data) });
        await r.arrayBuffer();
        return r.status;
    };
    const sample = { client_name: marker + ' 65-A', source: 'other', event_date: date };
    const plain = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
    await t.test('normal path, missing or invalid token, wrong role, SHA and guard drift fail closed', async () => {
        for (const [path, h] of [
            ['/api/leads', headers()], ['/api/leads', plain], [endpoint + 'leads', plain],
            [endpoint + 'leads', { ...headers(), 'X-Lead-QA-Token': randomBytes(32).toString('base64url') }],
            [endpoint + 'leads', { ...headers(), Authorization: 'Bearer ' + creator.token }],
            [endpoint + 'leads?context=event_genix', headers()], [endpoint + 'customers', headers()]
        ]) assert.equal(await probe(path, h, sample), 403, path);
        assert.equal(await probe(endpoint + 'leads', headers(), { ...sample, phone: '000' }), 403);
        await query("ALTER TABLE outbox_events DISABLE TRIGGER qa6_guard");
        assert.equal(await probe(endpoint + 'leads', headers(), sample), 403);
        await query("ALTER TABLE outbox_events ENABLE TRIGGER qa6_guard");
        await query("ALTER TABLE finance_transactions DISABLE TRIGGER qa6_block");
        assert.equal(await probe(endpoint + 'leads', headers(), sample), 403);
        await query("ALTER TABLE finance_transactions ENABLE TRIGGER qa6_block");
        await query("ALTER TABLE qa6_control DISABLE TRIGGER qa6_block");
        await query("UPDATE qa6_control SET release_sha=repeat('f',40)");
        await query("ALTER TABLE qa6_control ENABLE TRIGGER qa6_block");
        assert.equal(await probe(endpoint + 'leads', headers(), sample), 403);
        await query("ALTER TABLE qa6_control DISABLE TRIGGER qa6_block");
        await query("UPDATE qa6_control SET release_sha=$1", [process.env.RAILWAY_GIT_COMMIT_SHA]);
        await query("ALTER TABLE qa6_control ENABLE TRIGGER qa6_block");
        assert.equal(await probe(endpoint + 'leads/9999999/booking-context', headers()), 403);
        assert.deepEqual(await capture(), baseline);
    });
    const status = () => qa.inspect(runId);
    const lead = async (name, extra = {}) => {
        const r = await api('leads', { client_name: marker + ' ' + name, source: 'other', event_date: date, ...extra });
        assert.equal(r.http, 200);
        return r.lead.id;
    };
    const link = id => api('leads/' + id + '/link-customer', { createNew: true, confirmed: true });
    const links = id => query('SELECT customer_id FROM lead_customer_links WHERE lead_id=$1', [id]);
    const booking = (leadId, time) => ({
        leadId, time, date, lineId: runId, room: 'Марвел', roomResourceId: 'room-marvel',
        programCode: 'КВ1', programName: 'Легендарний тренд', programId: 'kv1', label: 'КВ1',
        duration: 60, price: 2200, category: 'quest', hosts: 1, status: 'preliminary',
        skipNotification: true, leadRequestId: randomUUID()
    });

    await t.test('wrong run, early recovery, unowned row and unmarked inserts are rejected', async () => {
        await assert.rejects(qa.inspect('wrong', 'finish'), /QA6_RUN_ID/);
        await assert.rejects(qa.inspect(runId, 'recover'), /QA6_NOT_EXPIRED/);
        await assert.rejects(qa.start(runId, login.user.id), /QA6_USED_DATABASE/);
        await assert.rejects(query('UPDATE customers SET name=name WHERE id=$1', [sentinel.id]), /QA6_UNOWNED/);
        await assert.rejects(query('DELETE FROM customers WHERE id=$1', [sentinel.id]), /QA6_DELETE/);
        await assert.rejects(query("INSERT INTO customers(name) VALUES ('outside')"), /QA6_SCOPE/);
        await assert.rejects(query("INSERT INTO customers(name) VALUES ($1), ('outside')", [marker + ' rollback']), /QA6_SCOPE/);
        assert.equal((await status()).manifest.customers.length, 2);
    });
    for (const name of ['65-A', '65-B']) {
        const id = await lead(name);
        const context = 'leads/' + id + '/booking-context';
        const h = headers();
        assert.deepEqual(await Promise.all([probe(endpoint + context, h), probe('/api/' + context, plain)]), [200, 404]);
        assert.equal(await probe(endpoint + context, h), 403);
        assert.deepEqual(await links(id), []);
        const viaBrowser = process.env.QA6_BROWSER === 'true'
            ? await require('../browser/trusted-qa-routing').verifyRouting({ base, login, qaToken,
                width: name === '65-A' ? 1440 : 390, id, marker, diagnostic: text => t.diagnostic(text) })
            : null;
        if (name === '65-A') {
            // A different client exits as soon as the server commits, without reading
            // the response body or passing the created ID back to the parent.
            const client = spawnSync(process.execPath, ['-e', `
                const { base, id, token, qaToken, endpoint } = JSON.parse(require('fs').readFileSync(0,'utf8'));
                fetch(base + endpoint + 'leads/' + id + '/link-customer', {
                    method: 'POST', redirect: 'error',
                    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Lead-QA-Token': qaToken, 'X-QA-Run-Request-Id': require('crypto').randomUUID() },
                    body: JSON.stringify({ createNew: true, confirmed: true })
                }).then(r => process.exit(r.status === 200 ? 86 : 2));
            `], { input: JSON.stringify({ base, id, token, qaToken, endpoint }), timeout: 15000, windowsHide: true });
            assert.equal(client.status, 86);
            const inventory = (await status()).manifest;
            assert.equal(inventory.customers.length, 3);
            assert.equal(inventory.lead_customer_links.length, 1);
            t.diagnostic('Client exited before consuming body, recovered committed IDs from registry');
        }
        const first = viaBrowser || await link(id);
        assert.equal(first.http, 200);
        assert.equal((await link(id)).customer.id, first.customer.id);
        assert.deepEqual(await links(id), [{ customer_id: first.customer.id }]);
    }
    t.diagnostic('EG-L65 explicit create and replay');
    const handle = runId.replace('-', '');
    const cards = await query("SELECT id FROM customers WHERE instagram=$1 ORDER BY id", [handle]);
    const choice = await lead('66', { instagram: handle });
    assert.equal((await api('bookings', booking(choice, '14:00'))).code, 'lead_customer_choice_required');
    assert.deepEqual(await links(choice), []);
    assert.equal((await api('leads/' + choice + '/link-customer', { customerId: cards[1].id, confirmed: true })).http, 200);
    assert.deepEqual(await links(choice), [{ customer_id: cards[1].id }]);
    t.diagnostic('EG-L66 ambiguous identity and explicit selection');
    const race = await lead('70');
    const both = await Promise.all([link(race), link(race)]);
    assert.deepEqual(both.map(r => r.http), [200, 200]);
    assert.equal(both[0].customer.id, both[1].customer.id);
    assert.equal((await links(race)).length, 1);
    t.diagnostic('EG-L70 racing creates');
    const id = await lead('71');
    const drafts = ['14:00', '16:00'].map(time => booking(id, time));
    for (const extra of [{ paymentMethod: 'card' }, { status: 'confirmed' }, { certificateCode: 'NONE' },
        { skipNotification: false }, { lineId: 'other' }, { additionalFor: ['BK-2000-1234'] }]) {
        assert.equal(await probe(endpoint + 'bookings', headers(), { ...drafts[0], ...extra }), 403);
    }
    const results = await Promise.all(drafts.map(d => api('bookings', d)));
    assert.deepEqual(results.map(r => r.http).sort(), [200, 409]);
    const first = results.find(r => r.http === 200).booking.id;
    const loser = results.findIndex(r => r.http === 409);
    assert.equal(results[loser].code, 'lead_booking_exists');
    const more = { ...drafts[loser], additionalFor: [first], leadRequestId: randomUUID() };
    const second = await api('bookings', more);
    assert.equal(second.http, 200);
    assert.equal((await api('bookings', more)).bookingId, second.booking.id);
    assert.equal((await links(id)).length, 1);
    t.diagnostic('EG-L71 conflict, explicit additional booking and replay');
    const archived = await lead('72');
    const draft = booking(archived, '18:00');
    assert.equal((await api('leads/' + archived, null, 'DELETE')).http, 200);
    assert.equal((await api('bookings', draft)).code, 'lead_archived');
    assert.deepEqual(await links(archived), []);
    t.diagnostic('EG-L72 archive before save');
    for (const day of ['2027-01-01', '2027-03-28', '2027-07-01', '2027-10-31', '2028-02-29', null]) {
        const card = await link(await lead('73', { event_date: day }));
        const [row] = await query('SELECT notes FROM customers WHERE id=$1', [card.customer.id]);
        assert.equal((row.notes || '').match(/\d{4}-\d\d-\d\d/)?.[0] || null, day);
    }
    t.diagnostic('EG-L73 date round trip');

    await assert.rejects(query('INSERT INTO customers(name) VALUES ($1)', [marker + ' excess']), /QA6_LIMIT/);
    const initial = await status();
    const counts = Object.fromEntries(Object.entries(initial.manifest).map(([k, v]) => [k, v.length]));
    t.diagnostic(JSON.stringify(counts));
    for (const table of ['leads', 'customers', 'bookings']) assert.equal(counts[table], limits[table]);
    assert.equal(counts.history, 3);
    assert.equal(counts.booking_banquet_links, 1);
    assert.ok(initial.manifest.leads.includes(String(archived)));
    assert.equal(counts.user_action_log, 33);
    assert.equal(counts.outbox_events, 0);
    assert.deepEqual(await capture(), baseline);
    assert.equal((await query("SELECT 1 FROM bookings WHERE NOT skip_notification")).length, 0);
    t.diagnostic('Primary inventory unchanged, no queued events or financial rows');
    assert.equal((await query('SELECT 1 FROM finance_transactions')).length, 0);
    assert.equal((await query('SELECT 1 FROM outbox_events WHERE published_at IS NOT NULL')).length, 0);
    const saved = initial.manifest.customers[0];
    const [entry] = await query("SELECT id,payload FROM trusted_qa_run_entities WHERE entity_type='customers' AND entity_id=$1", [saved]);
    await query("UPDATE trusted_qa_run_entities SET payload='{}' WHERE id=$1", [entry.id]);
    await assert.rejects(qa.inspect(runId, 'finish'), /QA6_INVENTORY_customers/);
    assert.deepEqual(await query('SELECT state FROM trusted_qa_runs'), [{ state: 'blocked' }]);
    await assert.rejects(qa.inspect(runId, 'finish'), /QA6_RUN_MISMATCH/);
    // Test fixture repair only. The operator tool cannot unblock a disputed run.
    await query('UPDATE trusted_qa_run_entities SET payload=$1 WHERE id=$2', [entry.payload, entry.id]);
    await query("UPDATE trusted_qa_runs SET state='active' WHERE run_id=$1", [runId]);
    assert.deepEqual(await status(), initial);
    t.diagnostic('Corrupt receipt blocks all deletion');
    await query(`CREATE FUNCTION qa6_fault() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'QA6_FAULT'; END $$;
        CREATE TRIGGER qa6_fail BEFORE DELETE ON customers FOR EACH ROW EXECUTE FUNCTION qa6_fault()`);
    await assert.rejects(qa.inspect(runId, 'finish'), /QA6_FAULT/);
    assert.deepEqual(await status(), initial);
    await query('DROP TRIGGER qa6_fail ON customers');
    t.diagnostic('Mid-cleanup fault rolled back all tables and registry state');
    await query("UPDATE trusted_qa_runs SET expires_at=now()-interval '1 second' WHERE run_id=$1", [runId]);
    await assert.rejects(query('INSERT INTO customers(name) VALUES ($1)', [marker + ' expired']), /QA6_CLOSED/);
    assert.equal(await probe(endpoint + 'leads', headers(), sample), 403);
    await qa.close();
    const recover = () => JSON.parse(execFileSync(process.execPath,
        [require.resolve('../../scripts/trusted-qa-leads'), 'recover', runId, 'CLEAN-' + runId],
        { encoding: 'utf8', timeout: 30000, windowsHide: true }));
    const result = recover();
    assert.equal(result.state, 'cleaned');
    assert.equal(result.deleted, Object.values(counts).reduce((a, b) => a + b));
    assert.equal(recover().deleted, 0);
    assert.deepEqual(await outside(), before);
    assert.deepEqual(await capture(), baseline);
    t.diagnostic('Recovered in a fresh process, deleted ' + result.deleted + ', replay deleted 0, sentinel unchanged');
});
