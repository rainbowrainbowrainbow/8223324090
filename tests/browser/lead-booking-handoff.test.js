'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl, assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

test('lead handoff against a disposable CRM', { skip: !enabled, timeout: 240000 }, async t => {
    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL).origin;
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString() });
    t.after(() => db.end());
    const query = async (text, params) => (await db.query(text, params)).rows;
    const run = randomUUID().slice(0, 8);
    const date = '2099-01-01';
    const lineId = 'qa_' + run;
    await query("INSERT INTO lines_by_date (business_context,date,line_id,name,color,from_sheet) VALUES ('event_genix',$1,$2,'QA','#008060',false)", [date, lineId]);
    const login = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: process.env.TEST_USER, password: process.env.TEST_PASS })
    }).then(r => r.json());
    assert.equal(login.user?.role, 'creator');
    async function api(path, data, method = data ? 'POST' : 'GET', headers = {}) {
        const request = async () => {
            const result = await fetch(base + '/api/' + path, {
                method, headers: { Authorization: 'Bearer ' + login.token, 'Content-Type': 'application/json', ...headers },
                body: JSON.stringify(data)
            });
            return { ...await result.json(), http: result.status };
        };
        const response = await request();
        // Browser navigation and API cases share one local business request budget.
        if (response.http !== 429 || response.code !== 'api_business_rate_limited' || !response.retryable) return response;
        const delay = Number(response.retryAfterSeconds);
        assert.ok(delay > 0 && delay <= 60);
        await new Promise(resolve => setTimeout(resolve, delay * 1000 + 100));
        return request();
    }
    async function lead(name, extra = {}) {
        const response = await api('leads', { client_name: 'QA ' + run + name, source: 'other', event_date: date, ...extra });
        assert.equal(response.http, 200);
        return response.lead.id;
    }
    const links = id => query('SELECT DISTINCT customer_id FROM lead_customer_links WHERE lead_id=$1', [id]);
    const link = id => api('leads/' + id + '/link-customer', { createNew: true, confirmed: true });
    const payload = (leadId, time, extra = {}) => ({
        leadId, time, date, lineId, room: 'Марвел', roomResourceId: 'room-marvel',
        programCode: 'КВ1', programName: 'Легендарний тренд', programId: 'kv1', label: 'КВ1',
        duration: 60, price: 2200, category: 'quest', hosts: 1, status: 'confirmed',
        skipNotification: true, leadRequestId: randomUUID(), ...extra
    });
    await t.test('EG-L65/L67/L69 opening, escape and a fresh calendar slot', async () => {
        const id = await lead('Open', { phone: '+380000000001' });
        const browser = await require('playwright').chromium.launch();
        // Wait for the controls below, not unrelated page assets on slower test hosts.
        const navigation = { waitUntil: 'domcontentloaded', timeout: 60000 };
        try {
            for (const width of [1440, 390]) {
                const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
                await page.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
                await page.addInitScript(session => {
                    localStorage.setItem('pzp_token', session.token);
                    localStorage.setItem('pzp_current_user', JSON.stringify(session.user));
                }, login);
                await page.goto(base + '/leads', navigation);
                if (width === 390) await page.locator('[data-lead-open="' + id + '"]:visible').first().click();
                await page.locator('[data-booking-lead-id="' + id + '"]:visible').first().click();
                await page.locator('[data-lead-booking-conversion-option]').first().click();
                await page.waitForURL(url => url.searchParams.has('leadId'), navigation);
                await page.waitForFunction(() => typeof BookingDrawerState !== 'undefined' && BookingDrawerState.leadHandoffContext?.leadId);
                await page.locator('#bookingPanel:visible').waitFor();
                if (process.env.LEAD_BOOKING_EVIDENCE_DIR) {
                    await page.screenshot({ path: process.env.LEAD_BOOKING_EVIDENCE_DIR + '/lead-' + width + '.png', animations: 'disabled' });
                }
                const keys = [...new URL(page.url()).searchParams.keys()];
                await page.keyboard.press('Escape');
                await page.waitForFunction(() => !BookingDrawerState.leadHandoffContext);
                await page.locator('[data-line="' + lineId + '"][data-time="15:00"]').click();
                const stale = await page.evaluate(() => AppState.leadConversionContext?.leadId || null);
                assert.deepEqual({ keys, stale, links: await links(id) }, { keys: ['leadId'], stale: null, links: [] });
                await page.locator('#bookingPanel:visible').waitFor();
                await page.keyboard.press('Escape');
                await page.locator('#bookingPanel').waitFor({ state: 'hidden' });
                await page.goto(base + '/?leadId=' + id + '&customerName=IgnoreMe', navigation);
                await page.getByRole('button', { name: 'Бронь з їжею та кімнатою' }).click();
                await page.locator('#bookingPanel:visible').waitFor();
                assert.equal(await page.evaluate(() => timelineCurrentView()), 'rooms');
                assert.equal(await page.locator('#customerName').inputValue(), 'QA ' + run + 'Open');
                assert.deepEqual([...new URL(page.url()).searchParams.keys()], ['leadId']);
                assert.deepEqual(await links(id), []);
                await page.keyboard.press('Escape');
                await page.locator('#bookingPanel').waitFor({ state: 'hidden' });
                if (width === 390) {
                    const handle = 'ig' + run;
                    const cards = await query("INSERT INTO customers(name,instagram,business_context) VALUES ('QA One',$1,'event_genix'),('QA Two',$1,'event_genix') RETURNING id, updated_at", [handle]);
                    const choiceId = await lead('Multiple', { instagram: handle });
                    const open = async () => {
                        await page.goto(base + '/?leadId=' + choiceId, navigation);
                        await page.getByRole('button', { name: 'Бронь з активністю' }).click();
                        await page.getByRole('dialog', { name: 'Оберіть клієнта' }).waitFor();
                    };
                    await open();
                    await page.keyboard.press('Escape');
                    await page.waitForFunction(() => !AppState.leadConversionContext);
                    assert.deepEqual(await links(choiceId), []);
                    await open();
                    const button = page.getByRole('button', { name: '#' + cards[1].id + ' · QA Two · Instagram' });
                    await button.focus();
                    await page.keyboard.press('Tab');
                    await page.keyboard.press('Tab');
                    await page.keyboard.press('Tab');
                    const dialog = page.getByRole('dialog', { name: 'Оберіть клієнта' });
                    assert.ok(await dialog.evaluate(d => d.contains(document.activeElement)));
                    await page.keyboard.press('Shift+Tab');
                    assert.ok(await dialog.evaluate(d => d.contains(document.activeElement)));
                    await button.focus();
                    if (process.env.LEAD_BOOKING_EVIDENCE_DIR) {
                        await page.screenshot({ path: process.env.LEAD_BOOKING_EVIDENCE_DIR + '/lead-choice.png' });
                    }
                    await page.keyboard.press('Enter');
                    await page.locator('#bookingPanel:visible').waitFor();
                    assert.equal(await page.locator('#selectedCustomerId').inputValue(), String(cards[1].id));
                    assert.deepEqual(await links(choiceId), []);
                    assert.deepEqual(await query('SELECT id,updated_at FROM customers WHERE instagram=$1 ORDER BY id', [handle]), cards);
                }
                await page.close();
            }
        } finally { await browser.close(); }
    });
    await t.test('EG-L66 conflicting Instagram matches need a choice before any write', async () => {
        await query("INSERT INTO customers(name,instagram,business_context) VALUES ('QA One',$1,'event_genix'),('QA Two',$1,'event_genix')", [run]);
        const id = await lead('Choose', { instagram: run });
        const response = await api('bookings', payload(id, '12:00'));
        assert.equal(response.code, 'lead_customer_choice_required');
        assert.deepEqual(await links(id), []);
        const compact = await api('leads/' + id + '/booking-context');
        assert.deepEqual(Object.keys(compact.leadContext).sort(), ['childrenCount', 'eventDate', 'leadId', 'source']);
        const context = await api('leads/' + id + '/workspace?handoff=1');
        const candidates = context.leadContext.choices;
        assert.equal(candidates.length, 2);
        const selected = await api('bookings', payload(id, '12:00', { customerId: candidates[1].id }));
        assert.equal(selected.http, 200);
        assert.deepEqual(await links(id), [{ customer_id: candidates[1].id }]);
        const conflict = await api('leads/' + id + '/link-customer', { customerId: candidates[0].id });
        assert.equal(conflict.code, 'lead_customer_changed');
    });
    await t.test('EG-L70 concurrent manual create returns the same customer', async () => {
        const id = await lead('Link');
        const result = await Promise.all([link(id), link(id)]);
        assert.deepEqual(result.map(r => r.http), [200, 200]);
        assert.equal(result[0].customer.id, result[1].customer.id);
        assert.equal((await links(id)).length, 1);
        const history = await query("SELECT id FROM lead_interactions WHERE lead_id=$1 AND type='customer_link'", [id]);
        assert.equal(history.length, 1);
    });
    await t.test('EG-L70 booking after a manual create reuses only the same draft', async () => {
        const id = await lead('Mixed', { phone: '0999001122' });
        const { customer } = await link(id);
        const draft = { name: 'QA ' + run + 'Mixed', phone: '+380999001122' };
        const request = payload(id, '19:00', { leadCustomerChoice: 'new', customer: draft });
        const stale = await api('bookings', { ...request, customer: { ...draft, name: 'Changed' } });
        assert.equal(stale.code, 'lead_customer_changed');
        const missingSelection = await api('bookings', { ...request, leadCustomerChoice: 'existing' });
        assert.equal(missingSelection.code, 'lead_customer_choice_required');
        const saved = await api('bookings', request);
        assert.equal(saved.http, 200);
        const [record] = await query('SELECT customer_id FROM bookings WHERE id=$1', [saved.booking.id]);
        assert.equal(record.customer_id, customer.id);
        assert.deepEqual(await links(id), [{ customer_id: customer.id }]);
    });
    await t.test('EG-L71 concurrent times conflict, additional operation is explicit and replayable', async () => {
        const id = await lead('Concurrent');
        const a = payload(id, '13:00');
        const b = payload(id, '14:00');
        const result = await Promise.all([api('bookings', a), api('bookings', b)]);
        assert.deepEqual(result.map(r => r.http).sort(), [200, 409]);
        const first = result.find(r => r.http === 200).booking.id;
        const rejected = result.find(r => r.http === 409);
        assert.equal(rejected.code, 'lead_booking_exists');
        const another = { ...(result[0].http === 409 ? a : b), leadRequestId: randomUUID(), additionalFor: [first] };
        const second = await api('bookings', another);
        assert.equal(second.http, 200);
        assert.notEqual(second.booking.id, first);
        const replay = await api('bookings', another);
        assert.equal(replay.replayed, true);
        assert.equal(replay.bookingId, second.booking.id);
        const { workspace } = await api('leads/' + id + '/workspace');
        assert.deepEqual(workspace.bookings.filter(r => r.isLeadBooking).map(r => r.id).sort(), [first, second.booking.id].sort());
        assert.equal((await links(id)).length, 1);
        const stale = await api('bookings', payload(id, '19:00', { additionalFor: [first] }));
        assert.equal(stale.code, 'lead_booking_exists');
        const changed = await api('bookings', { ...another, notes: 'new draft' });
        assert.equal(changed.code, 'lead_request_changed');
        assert.equal(workspace.lead.bookingId, first);
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            await client.query("UPDATE bookings SET status='cancelled' WHERE id=$1", [first]);
            await require('../../services/leadBookingStageSync').syncLeadStagesForBooking(client, { bookingId: first });
            await client.query('COMMIT');
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
        const [promoted] = await query('SELECT booking_id, pipeline_stage FROM leads WHERE id=$1', [id]);
        assert.equal(promoted.booking_id, second.booking.id);
        assert.equal(promoted.pipeline_stage, 'waiting');
    });
    await t.test('EG-L71 same booking under independent keys reopens instead of a slot conflict', async () => {
        const id = await lead('Same');
        const record = payload(id, '15:00', { createdAt: '2026-12-21T12:15:00Z' });
        const first = await api('bookings', record);
        assert.equal(first.http, 200);
        const lookup = (leadId, key) => api('leads/' + leadId + '/workspace?bookingResult=1', undefined, 'GET', {
            'X-Lead-Request-Id': key
        });
        const found = await lookup(id, record.leadRequestId);
        assert.equal(found.bookingId, first.booking.id);
        assert.equal((await lookup(id, randomUUID())).bookingId, null);
        assert.equal((await lookup(await lead('Unrelated'), record.leadRequestId)).bookingId, null);
        for (const data of [{ ...record, createdAt: '2026-12-21T12:15:45Z' }, { ...record, leadRequestId: randomUUID() }]) {
            const retry = await api('bookings', data);
            assert.equal(retry.bookingId, first.booking.id);
            assert.equal(retry.replayed, true);
        }
    });
    await t.test('EG-L71 a rejected slot rolls back the customer, history and lead link', async () => {
        const id = await lead('Busy');
        const rejected = await api('bookings', payload(id, '15:00'));
        assert.equal(rejected.http, 409);
        assert.notEqual(rejected.code, 'lead_booking_exists');
        assert.deepEqual(await links(id), []);
        assert.deepEqual(await query("SELECT id FROM lead_interactions WHERE lead_id=$1 AND type='booking_handoff'", [id]), []);
        assert.deepEqual(await query("SELECT id FROM customers WHERE name=$1", ['QA ' + run + 'Busy']), []);
    });
    await t.test('EG-L72 archive between open and save blocks both create paths', async () => {
        const id = await lead('Archive');
        assert.equal((await api('leads/' + id, undefined, 'DELETE')).http, 200);
        const single = await api('bookings', payload(id, '16:00'));
        const full = await api('bookings/full', { main: payload(id, '17:00'), linked: [] });
        assert.deepEqual([single.code, full.code], ['lead_archived', 'lead_archived']);
        assert.deepEqual(await query("SELECT id FROM bookings WHERE line_id=$1 AND time IN ('16:00','17:00')", [lineId]), []);
    });
    await t.test('EG-L71 full create, changed package and retry after archive', async () => {
        const id = await lead('Full');
        const body = { main: payload(id, '16:00'), linked: [] };
        const created = await api('bookings/full', body);
        assert.equal(created.http, 200);
        assert.equal((await api('leads/' + id, undefined, 'DELETE')).http, 200);
        const repeat = await api('bookings/full', body);
        assert.equal(repeat.replayed, true);
        assert.equal(repeat.bookingId, created.mainBooking.id);
        const changed = await api('bookings/full', { ...body, main: { ...body.main, duration: 30 } });
        assert.equal(changed.code, 'lead_request_changed');
        assert.equal((await links(id)).length, 1);
    });
    await t.test('EG-L66/L72 explicit detached booking creates no lead and preserves the selected card', async () => {
        const [customer] = await query("INSERT INTO customers(name,phone,notes,business_context) VALUES ('QA Detached','123','before','event_genix') RETURNING id");
        const before = await query('SELECT count(*) FROM leads');
        const detached = await api('bookings', payload(undefined, '17:00', { customerId: customer.id, leadAction: 'skip' }));
        assert.equal(detached.http, 200);
        assert.deepEqual(await query('SELECT count(*) FROM leads'), before);
        const [card] = await query('SELECT lead_id, notes, phone FROM customers WHERE id=$1', [customer.id]);
        assert.deepEqual(card, { lead_id: null, phone: '123', notes: 'before' });
    });
    await t.test('EG-L66/L72 detached new customer is never replaced with a phone match', async () => {
        const phone = '+380' + String(parseInt(run, 16)).padStart(9, '0').slice(-9);
        const [existing] = await query(
            "INSERT INTO customers(name,phone,business_context) VALUES ('QA Match', $1, 'event_genix') RETURNING id", [phone]);
        const before = await query('SELECT count(*) FROM leads');
        const created = [];
        const day = '2099-04-12';
        await query("INSERT INTO lines_by_date (business_context,date,line_id,name,color,from_sheet) VALUES ('event_genix',$1,$2,'QA','#008060',false)", [day, lineId]);
        for (const [route, time] of [['bookings', '13:00'], ['bookings/full', '15:00']]) {
            const draft = payload(undefined, time, {
                date: day, leadAction: 'skip', customer: { name: 'QA Separate ' + time, phone }
            });
            const result = await api(route, route === 'bookings' ? draft : { main: draft, linked: [] });
            assert.equal(result.http, 200, result.code);
            const [row] = await query(
                'SELECT c.id, c.name, c.lead_id FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE b.id = $1',
                [(result.booking || result.mainBooking).id]);
            assert.notEqual(row.id, existing.id);
            assert.equal(row.name, draft.customer.name);
            assert.equal(row.lead_id, null);
            created.push(row.id);
        }
        assert.notEqual(created[0], created[1]);
        assert.deepEqual(await query('SELECT count(*) FROM leads'), before);
    });
    await t.test('EG-L73 customer notes preserve the local SQL date', async () => {
        const id = await lead('Notes');
        const { customer } = await link(id);
        const [row] = await query('SELECT notes FROM customers WHERE id=$1', [customer.id]);
        assert.ok(row.notes.includes(date));
        for (const day of ['2028-02-29', '2028-03-26', '2028-10-29', '2028-12-31']) {
            const calendarLead = await lead(day, { event_date: day });
            const linked = await link(calendarLead);
            const [card] = await query('SELECT notes FROM customers WHERE id=$1', [linked.customer.id]);
            assert.ok(card.notes.includes(day), day);
        }
    });
    await t.test('EG-L68 signed cash ledger, permissions, retries and refunds', async () => {
        // Use the local CRM's own commands and distinct fixture accounts.
        async function actor(role) {
            const username = 'qa_' + run + '_' + role;
            const [user] = await query(
                `INSERT INTO users(username, password_hash, name, role, is_active, business_contexts, default_business_context)
                 SELECT $1, password_hash, $2, $3, true, ARRAY['event_genix'], 'event_genix'
                 FROM users WHERE username = $4 RETURNING id`,
                [username, 'QA ' + role, role, process.env.TEST_USER]);
            await query(
                `INSERT INTO organization_memberships(organization_id, user_id)
                 SELECT DISTINCT organization_id, $1::int FROM businesses WHERE context_key = 'event_genix'`, [user.id]);
            await query(
                `INSERT INTO business_memberships(organization_id, business_id, user_id, role)
                 SELECT organization_id, id, $1, $2 FROM businesses WHERE context_key = 'event_genix'`, [user.id, role]);
            const session = await api('auth/login', { username, password: process.env.TEST_PASS });
            assert.equal(session.user?.role, role);
            return { Authorization: 'Bearer ' + session.token };
        }
        const accountant = await actor('accountant');
        const manager = await actor('manager');
        const id = await lead('Ledger');
        const day = '2099-04-11';
        await query("INSERT INTO lines_by_date (business_context,date,line_id,name,color,from_sheet) VALUES ('event_genix',$1,$2,'QA','#008060',false)", [day, lineId]);
        const created = await api('bookings', payload(id, '13:00', { date: day }), 'POST', manager);
        assert.equal(created.http, 200);
        const bookingId = created.booking.id;
        const [account] = await query(
            `INSERT INTO finance_accounts(name, type, business_context, is_active, is_personal, created_by)
             VALUES ($1, 'cash', 'event_genix', true, false, $2) RETURNING id`, ['QA ' + run, process.env.TEST_USER]);
        const accountId = account.id;
        const command = (name, fields, headers = accountant) => api('finance/manual-money/commands',
            { command: name, idempotencyKey: randomUUID(), ...fields }, 'POST', headers);
        const { checkLeadBookingStageSync } = require('../../services/leadBookingStageSync');
        const verify = async (balance, state, stage) => {
            const summary = await api('finance/manual-money/bookings/' + bookingId, undefined, 'GET', accountant);
            assert.equal(summary.paidMinor, balance);
            assert.equal((await checkLeadBookingStageSync({ pool: db })).failed, 0);
            assert.equal((await checkLeadBookingStageSync({ pool: db })).moved, 0);
            const { workspace } = await api('leads/' + id + '/workspace', undefined, 'GET', manager);
            assert.equal(workspace.lead.pipelineStage, stage);
            assert.equal(workspace.bookings.find(b => b.id === bookingId).paymentState, state);
        };
        assert.ok((await command('enroll', { accountId, openingMinor: '0', reason: 'QA opening' })).success);
        assert.ok((await command('open_shift', { accountId })).success);
        const receipt = { accountId, bookingId, amountMinor: '70001', idempotencyKey: randomUUID() };
        assert.equal((await command('booking_receipt', receipt, manager)).http, 403);
        assert.equal((await command('booking_receipt', { accountId, bookingId, amountMinor: '230000' })).http, 409);
        await verify('0', 'unpaid', 'waiting');
        const first = await command('booking_receipt', receipt);
        assert.ok(first.operationId);
        assert.equal((await command('booking_receipt', receipt)).operationId, first.operationId);
        await verify('70001', 'partial', 'deposit_received');
        const second = await command('booking_receipt', { accountId, bookingId, amountMinor: '149999' });
        await verify('220000', 'paid', 'waiting');
        const refund = (originalId, amountMinor) => command('refund', { originalId, amountMinor, reason: 'QA refund' });
        assert.ok((await refund(second.operationId, '49999')).success);
        await verify('170001', 'partial', 'deposit_received');
        assert.ok((await refund(second.operationId, '100000')).success);
        assert.ok((await refund(first.operationId, '70001')).success);
        await verify('0', 'unpaid', 'waiting');
    });
    await t.test('EG-L68 a confirmed booking with zero collected is not a deposit', async () => {
        const id = await lead('Unpaid');
        const result = await api('bookings', payload(id, '18:00'));
        assert.equal(result.http, 200);
        const [row] = await query('SELECT pipeline_stage FROM leads WHERE id=$1', [id]);
        assert.equal(row.pipeline_stage, 'waiting');
        const bookingId = result.booking.id;
        const { syncLeadStagesForBooking } = require('../../services/leadBookingStageSync');
        const client = await db.connect();
        try {
            for (const [amount, status, state, stage] of [
                [0, 'pending', 'unpaid', 'waiting'],
                [200, 'partial', 'partial', 'deposit_received'],
                [2200, 'paid', 'paid', 'waiting'],
                [150, 'partial', 'partial', 'deposit_received'],
                [0, 'refunded', 'unpaid', 'waiting']
            ]) {
                await client.query('BEGIN');
                await client.query('UPDATE bookings SET paid_amount=$1,payment_status=$2 WHERE id=$3', [amount, status, bookingId]);
                await syncLeadStagesForBooking(client, { bookingId });
                const repeated = await syncLeadStagesForBooking(client, { bookingId });
                assert.deepEqual(repeated.moved, []);
                await client.query('COMMIT');
                const { workspace } = await api('leads/' + id + '/workspace');
                assert.equal(workspace.lead.pipelineStage, stage);
                assert.equal(workspace.bookings.find(b => b.id === bookingId).paymentState, state);
            }
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
    });
});
