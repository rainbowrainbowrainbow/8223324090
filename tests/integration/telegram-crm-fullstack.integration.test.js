'use strict';

// Covers the bot switched on: the runner starts the server with TELEGRAM_WORK=on.
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { before, after, test } = require('node:test');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const { BASE_URL, getToken, request } = require('../helpers');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { runInNewContext } = require('node:vm');
const { applyPilot } = require('../../scripts/telegram-crm-pilot');
const enabled = process.env.RUN_TELEGRAM_CRM_FULLSTACK === 'true';
const check = (name, fn) => test(name, { skip: !enabled }, fn);
let pool, jwt, owner, peer, business, voiceCreator, secondCo, coAssigneePilots;
let syntheticTelegramSequence = 0;
const nextSyntheticTelegram = () => String(++syntheticTelegramSequence);
const telegram = nextSyntheticTelegram();
let peerTelegram = nextSyntheticTelegram();
let epoch;
let nextUpdate = 100;

async function bot(path, body, sender = telegram, extraHeaders = {}) {
    const response = await fetch(BASE_URL + '/api/telegram-crm/bot' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer isolated-telegram-crm-fixture-only',
            'Content-Type': 'application/json', 'x-telegram-user-id': sender,
            'x-telegram-chat-id': sender, 'x-telegram-chat-type': 'private', ...extraHeaders },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, data: await response.json() };
}

before(async () => {
    if (!enabled) return;
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, process.env);
    assert.equal(target.isLocal, true);
    epoch = process.env.TEST_TELEGRAM_QUEUE_EPOCH;
    assert.match(epoch || '', /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    pool = new Pool({ connectionString: target.url.toString(), ssl: false, options: '-c eventgenix.queue_epoch=' + epoch });
    await pool.query(`INSERT INTO telegram_queue_grants (company,generation,decision_ref,drained_at)
        VALUES ('event_genix',$1,'synthetic full-stack delivery',clock_timestamp())`, [epoch]);
    jwt = await getToken();
    owner = (await pool.query('SELECT * FROM users WHERE username=$1', [process.env.TEST_USER])).rows[0];
    peer = (await pool.query(`INSERT INTO users(username,name,role,password_hash,business_contexts,default_business_context)
        VALUES ('telegram.fixture.peer','Fixture Peer','animator',$1,ARRAY['event_genix'],'event_genix') RETURNING *`,
    [await bcrypt.hash('fixture-only-peer-password',4)])).rows[0];
    const org = (await pool.query("INSERT INTO organizations(slug,name) VALUES ('telegram-fixture','Disposable Telegram CRM') RETURNING id")).rows[0];
    business = (await pool.query(`INSERT INTO businesses(organization_id,context_key,label,short_label,access_mode,modules)
        VALUES ($1,'event_genix','Fixture Business','Fixture','membership','["tasks"]')
        ON CONFLICT(context_key) DO UPDATE SET access_mode='membership',modules='["tasks"]' RETURNING *`, [org.id])).rows[0];
    for (const user of [owner, peer]) {
        await pool.query(`INSERT INTO organization_memberships(organization_id,user_id,role) VALUES($1,$2,'member')
            ON CONFLICT(organization_id,user_id) DO UPDATE SET is_active=true`, [business.organization_id,user.id]);
        await pool.query(`INSERT INTO business_memberships(business_id,organization_id,user_id,role,is_default)
            VALUES($1,$2,$3,$4,true) ON CONFLICT(business_id,user_id) DO UPDATE SET is_active=true,role=excluded.role`,
        [business.id,business.organization_id,user.id,user.role]);
    }
    await pool.query("INSERT INTO telegram_crm_settings(singleton,mode,bot_username) VALUES(true,'write','FixtureCrmBot')");
    await pool.query('INSERT INTO telegram_crm_bindings(user_id,pilot_enabled,proposed_telegram_id) VALUES($1,true,$2),($3,true,$4)', [owner.id,telegram,peer.id,peerTelegram]);
});
after(async () => {
    if (!pool) return;
    try {
        await pool.query(`UPDATE telegram_queue_grants SET revoked_at=clock_timestamp()
            WHERE company='event_genix' AND generation=$1 AND revoked_at IS NULL`, [epoch]);
    } finally { await pool.end(); }
});

async function preview(title = 'Disposable Telegram full-stack task') {
    return bot('/tasks/preview', { title, ownerUserId: peer.id, businessContext: 'event_genix', sourceUpdateId: String(nextUpdate++) });
}

const notifications = (path, body, headers = {}) => bot('/notifications' + path, body, telegram, {
    'x-telegram-user-id': '', 'x-telegram-chat-id': '', 'x-telegram-chat-type': '',
    'x-telegram-queue-epoch': epoch, ...headers
});

check('real JWT -> one-time Telegram claim -> same authenticated account confirmation', async () => {
    assert.equal((await bot('/me')).status,403);
    const started = await request('POST', '/api/auth/telegram-crm/link', {}, jwt);
    assert.equal(started.status,201,JSON.stringify(started.data));
    const token = new URL(started.data.url).searchParams.get('start').slice(4);
    assert.equal((await bot('/link/claim', { token, senderId: peerTelegram })).status,200);
    assert.equal((await bot('/me')).status,403);
    const confirmed = await request('POST','/api/auth/telegram-crm/link/confirm',started.data,jwt);
    assert.equal(confirmed.status,200,JSON.stringify(confirmed.data));
    const actual = await bot('/me');
    assert.equal(actual.status,200,JSON.stringify(actual.data));
    assert.equal(actual.data.user.id,owner.id);
    assert.equal(actual.data.canCreateTasks,true);
    const peerLogin = await request('POST', '/api/auth/login', {
        username: peer.username, password: 'fixture-only-peer-password'
    });
    assert.equal(peerLogin.status, 200);
    const peerLink = await request('POST', '/api/auth/telegram-crm/link', {}, peerLogin.data.token);
    assert.equal(peerLink.status, 201);
    const peerStart = new URL(peerLink.data.url).searchParams.get('start').slice(4);
    assert.equal((await bot('/link/claim', { token: peerStart }, peerTelegram)).status, 200);
    assert.equal((await request('POST', '/api/auth/telegram-crm/link/confirm', peerLink.data, peerLogin.data.token)).status, 200);
    // No incoming peer /me, /start, or other message after browser confirmation.
    assert.equal((await notifications('/recipients', undefined, { Authorization: '' })).status, 401);
    // The recipient roster only includes verified users with pending work in this generation.
    const rosterTaskIds = [];
    for (const recipient of [owner, peer]) {
        const created = await request('POST', '/api/tasks', {
            title: 'Disposable recipient roster task', businessContext: 'event_genix', ownerUserId: recipient.id
        }, jwt);
        assert.ok([200, 201].includes(created.status), JSON.stringify(created.data));
        rosterTaskIds.push(created.data.task.id);
    }
    const roster = (await notifications('/recipients')).data.recipients;
    assert.deepEqual(roster.find(row => row.userId === peer.id), {
        userId: peer.id, telegramId: peerTelegram, bindingVersion: '2'
    });
    assert.ok((await notifications('/health')).data.missing.some(row => row.userId === peer.id));
    assert.equal((await notifications('/heartbeat', { recipients: roster })).status, 200);
    assert.deepEqual((await notifications('/health')).data.missing, []);
    const drained = [];
    for (const _ of rosterTaskIds) {
        const claim = await notifications('/claim', { leaseId: randomUUID() });
        assert.equal(claim.status, 200, JSON.stringify(claim.data));
        const { event } = claim.data;
        assert.ok(rosterTaskIds.includes(event?.taskId));
        drained.push(event.taskId);
        assert.equal((await notifications(`/${event.id}/result`, {
            leaseId: event.leaseId, status: 'sent', messageId: nextUpdate++
        })).data.status, 'sent');
    }
    assert.deepEqual(drained.sort(), rosterTaskIds.sort());
});

check('canonical task writer, actual membership checks and concurrent confirms share one receipt', async () => {
    const owners = await bot('/owners?businessContext=event_genix');
    assert.equal(owners.status,200,JSON.stringify(owners.data));
    assert.ok(owners.data.owners.some(row=>row.id===peer.id));
    const draft = await bot('/tasks/preview', {
        title: 'Disposable Telegram full-stack task', ownerUserId: peer.id, businessContext: 'event_genix',
        date: '2099-11-05', deadline: '2099-11-05T12:00:00.000Z', sourceUpdateId: String(nextUpdate++)
    });
    assert.equal(draft.status,201,JSON.stringify(draft.data));
    const id = draft.data.operationId;
    const results = await Promise.all([bot(`/operations/${id}/confirm`,{confirmed:true}),bot(`/operations/${id}/confirm`,{confirmed:true})]);
    for (const result of results) assert.equal(result.status,200,JSON.stringify(result.data));
    assert.equal(results[0].data.receipt.task.id,results[1].data.receipt.task.id);
    const task = (await pool.query('SELECT * FROM tasks WHERE id=$1',[results[0].data.receipt.task.id])).rows[0];
    assert.equal(task.owner_user_id,peer.id);
    assert.equal(task.created_by_user_id,owner.id);
    assert.equal(task.created_by,owner.username);
    assert.equal(task.business_context,'event_genix');
    assert.equal(task.source_module,'telegram_crm');
    assert.equal(task.control_meta.operationId,id);
    assert.equal((await pool.query('SELECT 1 FROM notification_outbox WHERE task_id=$1', [task.id])).rowCount, 0);
    const leaseId = randomUUID();
    const claimed = await notifications('/claim', { leaseId });
    assert.equal(claimed.status, 200, JSON.stringify(claimed.data));
    const { event } = claimed.data;
    assert.equal(event.taskId, task.id);
    assert.equal(event.task.id, task.id);
    assert.equal(event.task.title, task.title);
    assert.equal(event.task.description, task.description || null);
    assert.equal(event.kind, 'assignment');
    assert.equal(event.task.creatorName, owner.name || owner.username);
    assert.equal(event.task.assignerName, owner.name || owner.username);
    assert.equal(event.task.deadline, '2099-11-05T12:00:00.000Z');
    assert.equal(event.telegramId, peerTelegram);
    assert.equal(event.bindingVersion, '2');
    assert.deepEqual((await notifications('/claim', { leaseId })).data.event, event);
    // Represent the canonical CRM calendar slot while the lease can still be retried.
    await pool.query(`UPDATE tasks SET schedule_status='scheduled',
        scheduled_start_at=$2, scheduled_end_at=$3 WHERE id=$1`,
    [task.id, '2099-11-05T09:15:00.000Z', '2099-11-05T10:15:00.000Z']);
    assert.equal((await notifications('/claim', { leaseId })).data.event.task.deadline, '2099-11-05T10:15:00.000Z');
    assert.equal((await notifications('/claim', { leaseId: randomUUID() })).data.event, null);
    const accepted = { leaseId, status: 'sent', messageId: 123456 };
    for (let i = 0; i < 2; i++) {
        assert.equal((await notifications(`/${event.id}/result`, accepted)).data.status, 'sent');
    }
    const delivery = (await pool.query('SELECT status, telegram_message_id FROM telegram_crm_delivery_outbox WHERE id=$1', [event.id])).rows[0];
    assert.deepEqual(delivery, { status: 'sent', telegram_message_id: '123456' });
    const diagnostic = await bot(`/tasks?notificationTaskId=${task.id}&businessContext=event_genix`, undefined, peerTelegram);
    assert.equal(diagnostic.status, 200, JSON.stringify(diagnostic.data));
    assert.deepEqual(diagnostic.data, { success: true, taskId: task.id, status: 'sent' });
    assert.equal((await bot(`/tasks?notificationTaskId=${task.id}`, undefined, nextSyntheticTelegram())).status, 403);
    const mine = await bot('/tasks?businessContext=event_genix');
    assert.equal(mine.status,200,JSON.stringify(mine.data));
    assert.deepEqual(mine.data.tasks.find(row=>row.id===task.id).viewerRoles,['author']);
    const peers = await bot('/tasks?businessContext=event_genix',undefined,peerTelegram);
    assert.equal(peers.status,200,JSON.stringify(peers.data));
    assert.deepEqual(peers.data.tasks.find(row=>row.id===task.id).viewerRoles,['executor']);
    const recovered = await bot(`/operations/${id}`);
    assert.equal(recovered.data.receipt.task.id,task.id);
    const completion = await bot('/tasks/preview', { taskId: task.id, action: 'complete',
        businessContext: 'event_genix', sourceUpdateId: String(nextUpdate++) }, peerTelegram);
    assert.equal(completion.status, 201, JSON.stringify(completion.data));
    const done = await bot(`/operations/${completion.data.operationId}/confirm`, { confirmed: true }, peerTelegram);
    assert.equal(done.status, 200, JSON.stringify(done.data));
    const inbox = await request('GET', '/api/tasks/control-completions?businessContext=event_genix', undefined, jwt);
    assert.equal(inbox.status, 200);
    assert.equal(inbox.data.alerts.filter(alert => alert.eventKey.startsWith(`${task.id}:`)).length, 1);
    assert.equal(inbox.data.alerts.find(alert => alert.eventKey.startsWith(`${task.id}:`)).message,
        `Виконав(ла): ${peer.name}`);
    const oldWorker = await notifications('/claim', { leaseId: randomUUID() });
    assert.equal(oldWorker.data.event, null, 'old workers must not claim completion events');
    const completedLease = randomUUID();
    const completionNotice = (await notifications('/claim', {
        leaseId: completedLease, completionEvents: true
    })).data.event;
    assert.equal(completionNotice.kind, 'completion');
    assert.equal(completionNotice.taskId, task.id);
    assert.equal(completionNotice.telegramId, telegram);
    assert.equal(completionNotice.task.executorName, peer.name);
    assert.deepEqual((await notifications('/claim', {
        leaseId: completedLease, completionEvents: true
    })).data.event, completionNotice);
    assert.equal((await notifications(`/${completionNotice.id}/result`, {
        leaseId: completedLease, status: 'sent', messageId: 123457
    })).data.status, 'sent');
    // A reopened task must not generate a stale completion, and rolled-back
    // writes must not leave an event behind.
    await pool.query("UPDATE tasks SET status='todo', completed_at=NULL WHERE id=$1", [task.id]);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query("UPDATE tasks SET status='done', completed_at=NOW() AT TIME ZONE 'UTC' WHERE id=$1", [task.id]);
        await client.query('ROLLBACK');
    } finally { client.release(); }
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM telegram_crm_delivery_outbox WHERE task_id=$1 AND event_kind='completion'", [task.id])).rows[0].n, 1);
    await pool.query("UPDATE tasks SET status='done', completed_at=NOW() AT TIME ZONE 'UTC' WHERE id=$1", [task.id]);
    await pool.query("UPDATE tasks SET status='todo', completed_at=NULL WHERE id=$1", [task.id]);
    assert.equal((await notifications('/claim', { leaseId: randomUUID(), completionEvents: true })).data.processed, true);
    assert.equal((await pool.query("SELECT reason FROM telegram_crm_delivery_outbox WHERE task_id=$1 AND event_kind='completion' ORDER BY id DESC LIMIT 1", [task.id])).rows[0].reason, 'completion_inactive');
});

check('reassignment identifies the actor rather than the original task author', async () => {
    const payload = { title: 'Disposable reassignment actor', businessContext: 'event_genix' };
    const created = await request('POST', '/api/tasks', { ...payload, ownerUserId: owner.id }, jwt);
    assert.ok([200, 201].includes(created.status), JSON.stringify(created.data));
    const taskId = created.data.task.id;
    // Model an existing task whose author is a different confirmed person.
    await pool.query('UPDATE tasks SET created_by_user_id=$2, created_by=$3 WHERE id=$1', [taskId, peer.id, peer.username]);
    const direct = await request('PUT', `/api/tasks/${taskId}`, { ...payload, ownerUserId: peer.id }, jwt);
    assert.equal(direct.status, 200, JSON.stringify(direct.data));
    const directEvent = (await notifications('/claim', { leaseId: randomUUID() })).data.event;
    assert.equal(directEvent.taskId, taskId);
    assert.equal(directEvent.task.creatorName, peer.name);
    assert.equal(directEvent.task.assignerName, owner.name || owner.username);
    assert.equal((await notifications(`/${directEvent.id}/result`, {
        leaseId: directEvent.leaseId, status: 'sent', messageId: 123458
    })).data.status, 'sent');
    const canonical = await request('POST', `/api/tasks/${taskId}/reassign`, { ownerUserId: owner.id }, jwt);
    assert.equal(canonical.status, 200, JSON.stringify(canonical.data));
    const canonicalEvent = (await notifications('/claim', { leaseId: randomUUID() })).data.event;
    assert.equal(canonicalEvent.taskId, taskId);
    assert.equal(canonicalEvent.task.assignerName, owner.name || owner.username);
    assert.equal((await notifications(`/${canonicalEvent.id}/result`, {
        leaseId: canonicalEvent.leaseId, status: 'sent', messageId: 123459
    })).data.status, 'sent');
});

async function createPilotTaskCreator() {
    const username = 'tg.fixture.' + randomUUID();
    const password = 'isolated-assignment-fixture-password';
    const user = (await pool.query(`INSERT INTO users(username,name,role,password_hash,business_contexts,default_business_context)
        VALUES($1,'Assignment Fixture','animator',$2,ARRAY['event_genix'],'event_genix') RETURNING *`,
    [username, await bcrypt.hash(password, 4)])).rows[0];
    await pool.query(`INSERT INTO organization_memberships(organization_id,user_id,role)
        VALUES($1,$2,'member')`, [business.organization_id, user.id]);
    await pool.query(`INSERT INTO business_memberships(business_id,organization_id,user_id,role,is_default,action_allowlist)
        VALUES($1,$2,$3,'animator',true,ARRAY['tasks.create'])`, [business.id,business.organization_id,user.id]);
    const sender = nextSyntheticTelegram();
    await pool.query('INSERT INTO telegram_crm_bindings(user_id,pilot_enabled,proposed_telegram_id) VALUES($1,true,$2)', [user.id,sender]);
    const session = await request('POST','/api/auth/login',{ username,password });
    assert.equal(session.status,200);
    const link = await request('POST','/api/auth/telegram-crm/link',{},session.data.token);
    assert.equal(link.status,201);
    const start = new URL(link.data.url).searchParams.get('start').slice(4);
    assert.equal((await bot('/link/claim',{token:start},sender)).status,200);
    assert.equal((await request('POST','/api/auth/telegram-crm/link/confirm',link.data,session.data.token)).status,200);
    return { user, telegram:sender, token:session.data.token, password };
}

check('four confirmed participants can create for every peer with current business and identity checks', async () => {
    const participants = [];
    for (let index = 0; index < 4; index++) participants.push(await createPilotTaskCreator());
    const original = (await pool.query('SELECT action_allowlist FROM business_memberships WHERE business_id=$1 AND user_id=$2',
        [business.id,peer.id])).rows[0].action_allowlist;
    await pool.query("UPDATE business_memberships SET action_allowlist=ARRAY['tasks.create'] WHERE business_id=$1 AND user_id=$2",
        [business.id,peer.id]);
    try {
        const expected = [...participants.map(person => person.user.id), owner.id, peer.id].sort((a,b) => a-b);
        for (const sender of participants) {
            const me = await bot('/me',undefined,sender.telegram);
            assert.equal(me.data.canCreateTasks,true);
            const list = await bot('/owners?businessContext=event_genix',undefined,sender.telegram);
            assert.equal(list.status,200,JSON.stringify(list.data));
            assert.deepEqual(list.data.owners.map(person=>person.id).sort((a,b)=>a-b),expected);
            for (const recipient of participants.filter(person=>person.user.id!==sender.user.id)) {
                const draft = await bot('/tasks/preview',{
                    title: 'Disposable peer assignment ' + randomUUID(), ownerUserId:recipient.user.id,
                    businessContext:'event_genix',sourceUpdateId:String(nextUpdate++)
                },sender.telegram);
                assert.equal(draft.status,201,JSON.stringify(draft.data));
                const committed = await bot(`/operations/${draft.data.operationId}/confirm`,{confirmed:true},sender.telegram);
                assert.equal(committed.status,200,JSON.stringify(committed.data));
                assert.equal(committed.data.receipt.task.ownerUserId,recipient.user.id);
                const claimed = (await notifications('/claim',{leaseId:randomUUID()})).data.event;
                assert.ok(claimed);
                assert.equal(claimed.taskId,committed.data.receipt.task.id);
                assert.equal(claimed.telegramId,recipient.telegram);
                assert.equal((await notifications(`/${claimed.id}/result`,{
                    leaseId:claimed.leaseId,status:'sent',messageId:100000+nextUpdate
                })).data.status,'sent');
            }
        }
        const { defaultActorContext } = require('../../services/telegramCrmTasks');
        const { listTaskOwnerCandidates } = require('../../services/taskExecution');
        const { actor,scope } = await defaultActorContext(peer,pool,'event_genix');
        assert.deepEqual((await listTaskOwnerCandidates({pool,actor,businessScope:scope})).map(person=>person.id),[peer.id]);
        const outsider = participants[2];
        await pool.query('UPDATE business_memberships SET is_active=false WHERE business_id=$1 AND user_id=$2',[business.id,outsider.user.id]);
        const list = await bot('/owners?businessContext=event_genix',undefined,participants[0].telegram);
        assert.equal(list.data.owners.some(person=>person.id===outsider.user.id),false);
        const forbidden = await bot('/tasks/preview',{
            title:'Disposable unavailable peer',ownerUserId:outsider.user.id,businessContext:'event_genix',sourceUpdateId:String(nextUpdate++)
        },participants[0].telegram);
        assert.equal(forbidden.status,400,JSON.stringify(forbidden.data));
        await pool.query('UPDATE business_memberships SET is_active=true WHERE business_id=$1 AND user_id=$2',[business.id,outsider.user.id]);
        const disconnected = await request('POST', '/api/auth/telegram-crm/disconnect',
            { password: outsider.password }, outsider.token);
        assert.equal(disconnected.status, 200, JSON.stringify(disconnected.data));
        assert.equal((await bot('/me', undefined, outsider.telegram)).status, 403);
        assert.equal((await notifications('/recipients')).data.recipients.some(person => person.userId === outsider.user.id), false);
        const revoked = await bot('/owners?businessContext=event_genix',undefined,participants[0].telegram);
        assert.equal(revoked.data.owners.some(person=>person.id===outsider.user.id),true);
        const assignToPeer = title => bot('/tasks/preview', {
            title, ownerUserId: outsider.user.id, businessContext: 'event_genix', sourceUpdateId: String(nextUpdate++)
        }, participants[0].telegram);
        const confirmPeer = draft => bot(`/operations/${draft.data.operationId}/confirm`,
            { confirmed: true }, participants[0].telegram);
        const withoutTelegram = await assignToPeer('Disposable assignment without Telegram');
        assert.equal(withoutTelegram.status, 201, JSON.stringify(withoutTelegram.data));
        const assigned = await confirmPeer(withoutTelegram);
        assert.equal(assigned.status, 200, JSON.stringify(assigned.data));
        const unlinkedTask = assigned.data.receipt.task.id;
        assert.equal(assigned.data.receipt.task.ownerUserId, outsider.user.id);
        assert.equal((await request('GET', `/api/tasks/${unlinkedTask}?businessContext=event_genix`,
            undefined, outsider.token)).status, 200);
        assert.equal((await bot(`/tasks?notificationTaskId=${unlinkedTask}&businessContext=event_genix`,
            undefined, participants[0].telegram)).data.status, 'binding_unavailable');
        const expectNoHistoricalEvent = async () => {
            const { rowCount } = await pool.query('SELECT 1 FROM telegram_crm_delivery_outbox WHERE task_id=$1', [unlinkedTask]);
            assert.equal(rowCount, 0);
        };
        await expectNoHistoricalEvent();
        const unlinkedCo = await bot('/tasks/preview', {
            title: 'Disposable unlinked co-assignee guard', ownerUserId: participants[0].user.id,
            coAssigneeUserIds: [outsider.user.id], businessContext: 'event_genix',
            sourceUpdateId: String(nextUpdate++)
        }, participants[0].telegram);
        assert.equal(unlinkedCo.data.code, 'TASK_REASSIGN_FORBIDDEN');

        const pending = await assignToPeer('Disposable draft before pilot access removal');
        assert.equal(pending.status, 201, JSON.stringify(pending.data));
        await pool.query('UPDATE telegram_crm_bindings SET pilot_enabled=false WHERE user_id=$1', [outsider.user.id]);
        assert.equal((await confirmPeer(pending)).data.code, 'TELEGRAM_OWNER_OUTSIDE_PILOT');
        const excluded = await bot('/owners?businessContext=event_genix', undefined, participants[0].telegram);
        assert.equal(excluded.data.owners.some(person => person.id === outsider.user.id), false);
        const stale = await bot('/tasks/preview',{
            title:'Disposable excluded pilot peer',ownerUserId:outsider.user.id,businessContext:'event_genix',sourceUpdateId:String(nextUpdate++)
        },participants[0].telegram);
        assert.equal(stale.data.code, 'TELEGRAM_OWNER_OUTSIDE_PILOT');
        await pool.query('UPDATE telegram_crm_bindings SET pilot_enabled=true WHERE user_id=$1', [outsider.user.id]);

        const newTelegram = nextSyntheticTelegram();
        const relink = await request('POST', '/api/auth/telegram-crm/link',
            { password: outsider.password }, outsider.token);
        assert.equal(relink.status, 201, JSON.stringify(relink.data));
        const token = new URL(relink.data.url).searchParams.get('start').slice(4);
        assert.equal((await bot('/link/claim', { token }, newTelegram)).status, 200);
        assert.equal((await request('POST', '/api/auth/telegram-crm/link/confirm', relink.data, outsider.token)).status, 200);
        outsider.telegram = newTelegram;
        await expectNoHistoricalEvent();
        const next = await assignToPeer('Disposable assignment after Telegram confirmation');
        assert.equal(next.status, 201, JSON.stringify(next.data));
        const afterRelink = await confirmPeer(next);
        assert.equal(afterRelink.status, 200, JSON.stringify(afterRelink.data));
        const event = (await notifications('/claim', { leaseId: randomUUID() })).data.event;
        assert.equal(event.taskId, afterRelink.data.receipt.task.id);
        assert.equal(event.telegramId, newTelegram);
        assert.equal((await notifications(`/${event.id}/result`, {
            leaseId: event.leaseId, status: 'sent', messageId: 100000 + nextUpdate
        })).data.status, 'sent');
    } finally {
        await pool.query('UPDATE business_memberships SET action_allowlist=$3::text[] WHERE business_id=$1 AND user_id=$2',
            [business.id,peer.id,original]);
    }
    voiceCreator = participants[1];
    secondCo = participants[3];
    coAssigneePilots = participants;
});

check('all five verified pilot authors can add one another as co-assignees only in writable Event Genix Telegram tasks', async () => {
    const pilots = [...coAssigneePilots, await createPilotTaskCreator()];
    const draftFor = (sender, recipient) => ({
        title: 'Disposable pilot co-assignment', ownerUserId: sender.user.id,
        coAssigneeUserIds: [recipient.user.id], businessContext: 'event_genix',
        sourceUpdateId: String(nextUpdate++)
    });
    for (const sender of pilots) {
        for (const recipient of pilots.filter(person => person !== sender)) {
            const preview = await bot('/tasks/preview', draftFor(sender, recipient), sender.telegram);
            assert.equal(preview.status, 201, JSON.stringify(preview.data));
            assert.deepEqual(preview.data.draft.coAssignees.map(person => person.id), [recipient.user.id]);
        }
    }
    const draft = draftFor(voiceCreator, secondCo);
    const web = await request('POST', '/api/tasks', draft, voiceCreator.token);
    assert.equal(web.status, 403, JSON.stringify(web.data));
    assert.equal(web.data.code, 'TASK_REASSIGN_FORBIDDEN');
    const personal = await bot('/tasks/preview', { ...draft, taskMode: 'personal' }, voiceCreator.telegram);
    assert.equal(personal.data.code, 'TELEGRAM_PERSONAL_TASK_SELF_ONLY');
    const pending = await bot('/tasks/preview', draft, voiceCreator.telegram);
    assert.equal(pending.status, 201, JSON.stringify(pending.data));
    const confirm = () => bot(`/operations/${pending.data.operationId}/confirm`, { confirmed: true }, voiceCreator.telegram);
    try {
        await pool.query('UPDATE business_memberships SET is_active=false WHERE business_id=$1 AND user_id=$2',
            [business.id, secondCo.user.id]);
        const outside = await confirm();
        assert.equal(outside.data.code, 'TASK_OWNER_NOT_ASSIGNABLE');
        await pool.query('UPDATE business_memberships SET is_active=true WHERE business_id=$1 AND user_id=$2',
            [business.id, secondCo.user.id]);
        await pool.query('UPDATE telegram_crm_bindings SET pilot_enabled=false WHERE user_id=$1', [secondCo.user.id]);
        const revoked = await confirm();
        assert.equal(revoked.data.code, 'TELEGRAM_OWNER_OUTSIDE_PILOT');
        const { rows: [operation] } = await pool.query('SELECT task_id FROM telegram_crm_task_operations WHERE id=$1',
            [pending.data.operationId]);
        assert.equal(operation.task_id, null);
    } finally {
        await pool.query('UPDATE business_memberships SET is_active=true WHERE business_id=$1 AND user_id=$2',
            [business.id, secondCo.user.id]);
        await pool.query('UPDATE telegram_crm_bindings SET pilot_enabled=true WHERE user_id=$1', [secondCo.user.id]);
    }
});

check('Telegram preview and commit preserve separate observer and co-assignee roles', async () => {
    const title = 'Disposable Telegram observer roles ' + randomUUID();
    const creation = {
        title, businessContext: 'event_genix', ownerUserId: voiceCreator.user.id,
        coAssigneeUserIds: [secondCo.user.id], observerUserIds: [peer.id],
        sourceUpdateId: String(nextUpdate++)
    };
    const preview = await bot('/tasks/preview', creation, voiceCreator.telegram);
    assert.equal(preview.status, 201, JSON.stringify(preview.data));
    assert.deepEqual(preview.data.draft.observers.map(({ id }) => id), [peer.id]);
    assert.deepEqual(preview.data.draft.coAssignees.map(({ id }) => id), [secondCo.user.id]);
    assert.equal((await pool.query('SELECT id FROM tasks WHERE title=$1', [title])).rowCount, 0);
    const confirm = () => bot(`/operations/${preview.data.operationId}/confirm`, { confirmed: true }, voiceCreator.telegram);
    await pool.query('ALTER TABLE task_observers ADD CONSTRAINT fixture_reject_observer CHECK (false) NOT VALID');
    try {
        const failed = await confirm();
        assert.equal(failed.status, 503);
        assert.equal((await pool.query('SELECT id FROM tasks WHERE title=$1', [title])).rowCount, 0);
        const { rows: [operation] } = await pool.query(
            'SELECT state, task_id FROM telegram_crm_task_operations WHERE id=$1', [preview.data.operationId]);
        assert.deepEqual(operation, { state: 'draft', task_id: null });
    } finally {
        await pool.query('ALTER TABLE task_observers DROP CONSTRAINT fixture_reject_observer');
    }
    const attempts = await Promise.all([confirm(), confirm()]);
    for (const { status, data } of attempts) {
        assert.equal(status, 200, JSON.stringify(data));
        assert.deepEqual(data.receipt.task.observerUserIds, [peer.id]);
        assert.deepEqual(data.receipt.task.coAssignees.map(({ id }) => id), [secondCo.user.id]);
    }
    const { rows: [task], rowCount } = await pool.query('SELECT id FROM tasks WHERE title=$1', [title]);
    assert.equal(rowCount, 1);
    assert.deepEqual((await pool.query('SELECT user_id, access_level FROM task_observers WHERE task_id=$1', [task.id])).rows,
        [{ user_id: peer.id, access_level: 'materials' }]);
    const { rows: deliveries } = await pool.query(
        "SELECT owner_user_id FROM telegram_crm_delivery_outbox WHERE task_id=$1 AND event_kind='assignment'", [task.id]);
    assert.ok(deliveries.some(row => row.owner_user_id === secondCo.user.id));
    assert.ok(!deliveries.some(row => row.owner_user_id === peer.id));
    for (const _ of deliveries) {
        const event = (await notifications('/claim', { leaseId: randomUUID() })).data.event;
        assert.equal(event.taskId, task.id);
        assert.deepEqual(event.task.observers.map(({ id }) => id), [peer.id]);
        assert.deepEqual(event.task.coAssignees.map(({ id }) => id), [secondCo.user.id]);
        assert.equal((await notifications(`/${event.id}/result`, {
            leaseId: event.leaseId, status: 'sent', messageId: 200000 + nextUpdate++
        })).data.status, 'sent');
    }
    const duplicateRole = await bot('/tasks/preview', {
        ...creation, sourceUpdateId: String(nextUpdate++), observerUserIds: [secondCo.user.id]
    }, voiceCreator.telegram);
    assert.equal(duplicateRole.data.code, 'TASK_OBSERVER_ROLE_CONFLICT');
});

check('co-assignees receive assignments and the author sees the person who completed the task', async () => {
    const creation = {
        title: 'Disposable co-assignee notification', businessContext: 'event_genix', ownerUserId: peer.id,
        coAssigneeUserIds: [peer.id, voiceCreator.user.id, secondCo.user.id, voiceCreator.user.id],
        idempotencyKey: 'co-assignee-create-' + randomUUID()
    };
    const created = await request('POST', '/api/tasks', creation, jwt);
    assert.ok([200, 201].includes(created.status), JSON.stringify(created.data));
    const taskId = created.data.task.id;
    assert.equal((await request('GET', `/api/tasks/${taskId}`, undefined, voiceCreator.token)).status, 200);
    const replay = await request('POST', '/api/tasks', { ...creation, coAssigneeUserIds: [secondCo.user.id, voiceCreator.user.id] }, jwt);
    assert.equal(replay.status, 200, JSON.stringify(replay.data));
    assert.equal(replay.data.replayed, true);
    assert.equal(replay.data.task.id, taskId);
    assert.equal((await request('POST', '/api/tasks', { ...creation, coAssigneeUserIds: [secondCo.user.id] }, jwt)).status, 409);
    // The 419 API reads this relation without an event-kind predicate.
    const legacyRows = await pool.query(`SELECT id, owner_user_id FROM telegram_crm_assignment_outbox
        WHERE task_id=$1 ORDER BY id FOR UPDATE SKIP LOCKED`, [taskId]);
    assert.deepEqual(legacyRows.rows.map(row => row.owner_user_id), [peer.id]);
    assert.equal((await request('PUT', `/api/tasks/${taskId}/co-assignees`, {
        userIds: [voiceCreator.user.id, secondCo.user.id], businessContext: 'event_genix'
    }, jwt)).status, 200);
    const notificationStatus = async sender => (await bot(
        `/tasks?notificationTaskId=${taskId}&businessContext=event_genix`, undefined, sender
    )).data.status;
    assert.equal(await notificationStatus(voiceCreator.telegram), 'pending');
    const destinations = [];
    for (let index = 0; index < 3; index++) {
        const event = (await notifications('/claim', { leaseId: randomUUID(), completionEvents: true })).data.event;
        assert.equal(event.taskId, taskId);
        assert.equal(event.kind, 'assignment');
        destinations.push(event.telegramId);
        assert.equal(event.task.assignerName, owner.name || owner.username);
        assert.equal((await notifications(`/${event.id}/result`, {
            leaseId: event.leaseId,
            ...(event.telegramId === secondCo.telegram
                ? { status: 'blocked', reason: 'bot_blocked' }
                : { status: 'sent', messageId: 500000 + nextUpdate++ })
        })).data.status, event.telegramId === secondCo.telegram ? 'blocked' : 'sent');
    }
    assert.deepEqual(destinations.sort(), [peerTelegram, voiceCreator.telegram, secondCo.telegram].sort());
    assert.equal(await notificationStatus(peerTelegram), 'sent');
    assert.equal(await notificationStatus(voiceCreator.telegram), 'sent');
    assert.equal(await notificationStatus(secondCo.telegram), 'blocked');
    assert.equal((await notifications('/claim', { leaseId: randomUUID(), completionEvents: true })).data.event, null);

    const command = { taskId, businessContext: 'event_genix' };
    const previewAction = (action, sender, fields = {}) => bot('/tasks/preview', {
        ...command, action, ...fields, sourceUpdateId: String(nextUpdate++)
    }, sender);
    assert.equal((await previewAction('reschedule', voiceCreator.telegram, { date: '2099-12-14' })).status, 403);
    assert.equal((await previewAction('reassign', voiceCreator.telegram, { ownerUserId: secondCo.user.id })).status, 403);
    assert.equal((await previewAction('complete', voiceCreator.telegram, { businessContext: 'dar' })).status, 403);
    assert.equal((await request('PUT', `/api/tasks/${taskId}`, { title: 'Forbidden fixture edit' }, voiceCreator.token)).status, 403);

    const staged = await previewAction('complete', voiceCreator.telegram);
    assert.equal(staged.status, 201, JSON.stringify(staged.data));
    assert.ok(staged.data.task.viewerRoles.includes('executor'));
    const confirms = await Promise.all(Array.from({ length: 2 }, () => bot(
        `/operations/${staged.data.operationId}/confirm`, { confirmed: true }, voiceCreator.telegram
    )));
    assert.deepEqual(confirms.map(reply => reply.status), [200, 200]);
    for (const reply of confirms) assert.deepEqual(reply.data.receipt, { changeAction: 'complete', taskId });
    assert.deepEqual(confirms.map(reply => reply.data.replay).sort(), [false, true]);
    assert.equal((await previewAction('complete', voiceCreator.telegram)).status, 409);
    const completed = await pool.query(`SELECT actor_user_id, source_surface FROM task_action_history
        WHERE task_id=$1 AND action_type='task_completed'`, [taskId]);
    assert.deepEqual(completed.rows, [{ actor_user_id: voiceCreator.user.id, source_surface: 'hermes' }]);
    const durable = await pool.query(`SELECT owner_user_id, status FROM tasks WHERE id=$1`, [taskId]);
    assert.deepEqual(durable.rows, [{ owner_user_id: peer.id, status: 'done' }]);
    assert.equal((await pool.query(`SELECT id FROM telegram_crm_assignment_outbox
        WHERE task_id=$1 AND status IN ('pending', 'retry')`, [taskId])).rowCount, 0);
    assert.equal((await pool.query(`SELECT id FROM telegram_crm_delivery_outbox
        WHERE task_id=$1 AND event_kind='completion'`, [taskId])).rowCount, 1);
    const report = (await notifications('/claim', { leaseId: randomUUID(), completionEvents: true })).data.event;
    assert.equal(report.kind, 'completion');
    assert.equal(report.taskId, taskId);
    assert.equal(report.telegramId, telegram);
    assert.equal(report.task.executorName, voiceCreator.user.name);
    assert.equal((await notifications(`/${report.id}/result`, {
        leaseId: report.leaseId, status: 'sent', messageId: 500000 + nextUpdate++
    })).data.status, 'sent');

    const another = await request('POST', '/api/tasks', {
        title: 'Disposable revoked co-assignee', businessContext: 'event_genix', ownerUserId: owner.id
    }, jwt);
    assert.ok([200, 201].includes(another.status), JSON.stringify(another.data));
    const anotherId = another.data.task.id;
    const primary = (await notifications('/claim', { leaseId: randomUUID(), completionEvents: true })).data.event;
    assert.equal(primary.taskId, anotherId);
    assert.equal((await notifications(`/${primary.id}/result`, {
        leaseId: primary.leaseId, status: 'sent', messageId: 500000 + nextUpdate++
    })).data.status, 'sent');
    assert.equal((await request('PUT', `/api/tasks/${anotherId}/co-assignees`, {
        userIds: [voiceCreator.user.id], businessContext: 'event_genix'
    }, jwt)).status, 200);
    const revocable = await previewAction('complete', voiceCreator.telegram, { taskId: anotherId });
    assert.equal(revocable.status, 201, JSON.stringify(revocable.data));
    assert.equal((await request('PUT', `/api/tasks/${anotherId}/co-assignees`, {
        userIds: [], businessContext: 'event_genix'
    }, jwt)).status, 200);
    assert.ok([403, 404].includes((await bot(`/operations/${revocable.data.operationId}/confirm`,
        { confirmed: true }, voiceCreator.telegram)).status));
    const revoked = await pool.query(`SELECT status, reason FROM telegram_crm_delivery_outbox
        WHERE task_id=$1 AND owner_user_id=$2 AND assignment_role='co'`, [anotherId, voiceCreator.user.id]);
    assert.deepEqual(revoked.rows, [{ status: 'cancelled', reason: 'assignment_changed' }]);
    assert.equal((await request('PUT', `/api/tasks/${anotherId}/co-assignees`, {
        userIds: [voiceCreator.user.id], businessContext: 'event_genix'
    }, jwt)).status, 200);
    const readded = (await notifications('/claim', { leaseId: randomUUID(), completionEvents: true })).data.event;
    assert.equal(readded.taskId, anotherId);
    assert.equal(readded.telegramId, voiceCreator.telegram);
    assert.equal((await notifications(`/${readded.id}/result`, {
        leaseId: readded.leaseId, status: 'sent', messageId: 500000 + nextUpdate++
    })).data.status, 'sent');
});

check('an own-scope author gets one Telegram completion notice, but none for their own completion', async () => {
    const author = voiceCreator;
    const pendingEvents = async () => {
        const events = [];
        for (let attempt = 0; attempt < 10; attempt++) {
            const reply = (await notifications('/claim', { leaseId: randomUUID(), completionEvents: true })).data;
            if (reply.event) {
                events.push(reply.event);
                assert.equal((await notifications(`/${reply.event.id}/result`, {
                    leaseId: reply.event.leaseId, status: 'sent', messageId: 500000 + nextUpdate++
                })).data.status, 'sent');
            } else if (!reply.processed) return events;
        }
        assert.fail('the delivery queue did not drain');
    };
    const delegate = async title => (await pool.query(`INSERT INTO tasks
        (title, status, visibility, task_mode, owner_user_id, created_by_user_id, business_context)
        VALUES ($1, 'todo', 'team', 'work', $2, $3, 'event_genix') RETURNING id`,
    [title, peer.id, author.user.id])).rows[0].id;
    const completions = async taskId => (await pool.query(`SELECT owner_user_id, status, reason
        FROM telegram_crm_delivery_outbox WHERE task_id=$1 AND event_kind='completion'`, [taskId])).rows;

    const delegated = await delegate('Disposable delegated completion');
    await pool.query('INSERT INTO task_co_assignees(task_id,user_id) VALUES($1,$2)', [delegated, secondCo.user.id]);
    await pendingEvents();
    assert.equal((await request('POST', `/api/tasks/${delegated}/complete`,
        { businessContext: 'event_genix' }, secondCo.token)).status, 200);
    const reports = (await pendingEvents()).filter(event => event.kind === 'completion' && event.taskId === delegated);
    assert.deepEqual(reports.map(event => event.telegramId), [author.telegram]);
    assert.ok(!JSON.stringify(reports[0].task.coAssignees || []).includes(String(secondCo.user.id)),
        'the author notice follows the read-only card and hides participants');
    assert.deepEqual((await completions(delegated)).map(row => [row.owner_user_id, row.status]), [[author.user.id, 'sent']]);

    const selfClosed = await delegate('Disposable author completion');
    await pool.query('INSERT INTO task_co_assignees(task_id,user_id) VALUES($1,$2)', [selfClosed, author.user.id]);
    await pendingEvents();
    assert.equal((await request('POST', `/api/tasks/${selfClosed}/complete`,
        { businessContext: 'event_genix' }, author.token)).status, 200);
    assert.ok(!(await pendingEvents()).some(event => event.kind === 'completion' && event.taskId === selfClosed));
    assert.deepEqual(await completions(selfClosed), [
        { owner_user_id: author.user.id, status: 'cancelled', reason: 'completed_by_recipient' }
    ]);
});

check('CRM task writes persist a distinct assignment on A to B to A, retry and cancel stale work', async () => {
    const payload = { title: 'Disposable CRM notification fixture', businessContext: 'event_genix' };
    const create = await request('POST', '/api/tasks', { ...payload, ownerUserId: peer.id }, jwt);
    assert.ok([200, 201].includes(create.status), JSON.stringify(create.data));
    const taskId = create.data.task.id;
    const events = async () => (await pool.query(
        'SELECT id, owner_user_id, status, attempts, reason FROM telegram_crm_delivery_outbox WHERE task_id=$1 ORDER BY id',
        [taskId]
    )).rows;
    assert.deepEqual((await events()).map(row => row.owner_user_id), [peer.id]);
    for (const ownerUserId of [owner.id, peer.id]) {
        const update = await request('PUT', `/api/tasks/${taskId}`, { ...payload, ownerUserId }, jwt);
        assert.equal(update.status, 200, JSON.stringify(update.data));
    }
    assert.deepEqual((await events()).map(row => [row.owner_user_id, row.status]), [
        [peer.id, 'cancelled'], [owner.id, 'cancelled'], [peer.id, 'pending']
    ]);
    const start = async () => {
        const claimed = await notifications('/claim', { leaseId: randomUUID() });
        assert.equal(claimed.status, 200, JSON.stringify(claimed.data));
        return claimed.data;
    };
    const { event } = await start();
    assert.equal(event.taskId, taskId);
    assert.equal(event.telegramId, peerTelegram);
    assert.equal((await notifications(`/${event.id}/result`, {
        status: 'retry', reason: 'rate_limited', retryAfterSeconds: 1, leaseId: event.leaseId
    })).data.status, 'retry');
    assert.equal((await start()).event, null);
    await pool.query('UPDATE telegram_crm_delivery_outbox SET available_at=NOW() WHERE id=$1', [event.id]);
    const { event: retry } = await start();
    assert.equal(retry.id, event.id);
    assert.notEqual(retry.leaseId, event.leaseId);
    assert.equal((await notifications(`/${retry.id}/result`, {
        status: 'uncertain', reason: 'telegram_result_unknown', leaseId: retry.leaseId
    })).data.status, 'uncertain');
    assert.equal((await start()).event, null);
    assert.deepEqual((await events()).at(-1), {
        id: retry.id, owner_user_id: peer.id, status: 'uncertain', attempts: 2, reason: 'telegram_result_unknown'
    });
    const another = await request('POST', '/api/tasks', { ...payload, title: payload.title + ' completed', ownerUserId: peer.id }, jwt);
    assert.ok([200, 201].includes(another.status), JSON.stringify(another.data));
    const completed = await request('PUT', `/api/tasks/${another.data.task.id}`, { ...payload, ownerUserId: peer.id, status: 'done' }, jwt);
    assert.equal(completed.status, 200, JSON.stringify(completed.data));
    assert.equal((await start()).processed, true);
    const result = (await pool.query("SELECT status, reason FROM telegram_crm_delivery_outbox WHERE task_id=$1 AND event_kind='assignment'",
        [another.data.task.id])).rows[0];
    assert.deepEqual(result, { status: 'cancelled', reason: 'assignment_inactive' });

    // The author completed this task, so its completion leaves the queue without a message.
    const report = (await notifications('/claim', { leaseId: randomUUID(), completionEvents: true })).data;
    assert.equal(report.processed, true);
    assert.equal(report.event, null);
    assert.deepEqual((await pool.query(`SELECT status, reason FROM telegram_crm_delivery_outbox
        WHERE task_id=$1 AND event_kind='completion'`, [another.data.task.id])).rows,
    [{ status: 'cancelled', reason: 'completed_by_recipient' }]);
});

test('newly confirmed recipient receives CRM and bot voice assignments without another inbound message', {
    skip: !enabled || !process.env.NOTIFICATION_E2E_PYTHON
}, async () => {
    const newTelegram = nextSyntheticTelegram();
    const title = 'Disposable notification lifecycle';
    const login = await request('POST', '/api/auth/login', {
        username: peer.username, password: 'fixture-only-peer-password'
    });
    assert.equal(login.status, 200);
    const token = login.data.token;
    const invalidated = await request('POST', '/api/tasks',
        { title: title + ' old binding', ownerUserId: peer.id, businessContext: 'event_genix' }, jwt);
    assert.ok([200, 201].includes(invalidated.status), JSON.stringify(invalidated.data));
    const replace = await request('POST', '/api/auth/telegram-crm/link', { password: 'fixture-only-peer-password' }, token);
    assert.equal(replace.status, 201);
    const start = new URL(replace.data.url).searchParams.get('start').slice(4);
    assert.equal((await bot('/link/claim', { token: start }, newTelegram)).status, 200);
    assert.equal((await request('POST', '/api/auth/telegram-crm/link/confirm', replace.data, token)).status, 200);
    peerTelegram = newTelegram;
    const task = await request('POST', '/api/tasks', {
        title, date: '2099-11-05', deadline: '2099-11-05T08:00:00.000Z',
        ownerUserId: peer.id, businessContext: 'event_genix'
    }, jwt);
    assert.ok([200, 201].includes(task.status), JSON.stringify(task.data));
    const id = task.data.task.id;
    const { stdout } = await promisify(execFile)(process.env.NOTIFICATION_E2E_PYTHON, [
        join(__dirname, '../fixtures/telegram-crm-notification-probe.py'), BASE_URL, String(peer.id), newTelegram,
        String(id), voiceCreator.telegram
    ]);
    const { voiceTaskId, voiceMessageId, ...outcome } = JSON.parse(stdout.trim());
    assert.ok(Number.isSafeInteger(voiceTaskId) && voiceTaskId > 0 && voiceTaskId !== id);
    assert.ok(Number.isSafeInteger(voiceMessageId) && voiceMessageId > 0);
    assert.deepEqual(outcome, {
        sent: 1, messageId: 50001, restarted: true,
        deliveryCommandConfirmed: process.env.NOTIFICATION_E2E_EXPECT_DELIVERY_COMMAND !== '0',
        morningWithTasks: true, emptyMorningSilent: true, editedOriginalAssignment: true
    });
    const { rows } = await pool.query(`SELECT task_id, status, reason, telegram_message_id
        FROM telegram_crm_delivery_outbox WHERE task_id=ANY($1::int[]) AND event_kind='assignment' ORDER BY id`,
    [[invalidated.data.task.id, id, voiceTaskId]]);
    assert.deepEqual(rows, [
        { task_id: invalidated.data.task.id, status: 'cancelled', reason: 'binding_unavailable', telegram_message_id: null },
        { task_id: id, status: 'sent', reason: null, telegram_message_id: '50001' },
        { task_id: voiceTaskId, status: 'sent', reason: null, telegram_message_id: String(voiceMessageId) }
    ]);
    const edited = await pool.query(`SELECT status, telegram_message_id FROM telegram_crm_delivery_outbox
        WHERE task_id=$1 AND event_kind='cancellation'`, [voiceTaskId]);
    assert.deepEqual(edited.rows, [{ status: 'sent', telegram_message_id: String(voiceMessageId) }]);
    const voiceTasks = await pool.query(`SELECT id, source_module, owner_user_id, created_by_user_id, status
        FROM tasks WHERE title=$1`, ['Disposable voice assignment lifecycle']);
    assert.deepEqual(voiceTasks.rows, [{
        id: voiceTaskId, source_module: 'telegram_crm', owner_user_id: peer.id, created_by_user_id: voiceCreator.user.id,
        status: 'cancelled'
    }]);
});

test('text and voice create one task each and deliver to the primary and co-assignee', {
    skip: !enabled || !process.env.NOTIFICATION_E2E_PYTHON
}, async () => {
    const { user: author, telegram: sender } = await createPilotTaskCreator();
    const draft = {
        title: 'Disposable co-assignee guard', ownerUserId: peer.id, coAssigneeUserIds: [secondCo.user.id],
        businessContext: 'event_genix', sourceUpdateId: String(nextUpdate++)
    };
    const privateTask = await bot('/tasks/preview', { ...draft, ownerUserId: author.id, taskMode: 'personal' }, sender);
    assert.equal(privateTask.data.code, 'TELEGRAM_PERSONAL_TASK_SELF_ONLY');

    const { stdout } = await promisify(execFile)(process.env.NOTIFICATION_E2E_PYTHON, [
        join(__dirname, '../fixtures/telegram-crm-notification-probe.py'), '--multi', BASE_URL,
        sender, peerTelegram, String(peer.id), secondCo.telegram, String(secondCo.user.id)
    ]);
    const { tasks } = JSON.parse(stdout.trim());
    assert.deepEqual(tasks.map(t => t.accepted), [2, 2]);
    const ids = tasks.map(t => t.id);
    const saved = await pool.query(`SELECT t.id,t.owner_user_id,ca.user_id AS co_assignee
        FROM tasks t JOIN task_co_assignees ca ON ca.task_id=t.id
        WHERE t.created_by_user_id=$1 ORDER BY t.id`, [author.id]);
    assert.deepEqual(saved.rows, ids.map(id => ({ id, owner_user_id: peer.id, co_assignee: secondCo.user.id })));
    const sent = await pool.query(`SELECT task_id,owner_user_id,assignment_role,status,(telegram_message_id>0) AS accepted
        FROM telegram_crm_delivery_outbox WHERE task_id=ANY($1::int[]) AND event_kind='assignment'
        ORDER BY task_id,assignment_role`, [ids]);
    assert.deepEqual(sent.rows, ids.flatMap(task_id => [
        { task_id, owner_user_id: secondCo.user.id, assignment_role: 'co', status: 'sent', accepted: true },
        { task_id, owner_user_id: peer.id, assignment_role: 'primary', status: 'sent', accepted: true }
    ]));
});

check('Telegram personal creation stays self-only and team tasks remain team-visible', async () => {
    const draft = (taskMode, ownerUserId) => bot('/tasks/preview', {
        title: 'Disposable visibility fixture ' + taskMode, ownerUserId, taskMode,
        businessContext: 'event_genix', sourceUpdateId: String(nextUpdate++)
    });
    const rejected = await draft('personal', peer.id);
    assert.equal(rejected.data.code, 'TELEGRAM_PERSONAL_TASK_SELF_ONLY');
    // The pilot animator has own-task scope. A director is a stronger privacy
    // check: working tasks are visible, but the personal task must stay hidden.
    const username = 'telegram.fixture.director';
    const password = 'fixture-only-director-password';
    const viewer = (await pool.query(`INSERT INTO users(username,name,role,password_hash,business_contexts,default_business_context)
        VALUES ($1,'Fixture Director','director',$2,ARRAY['event_genix'],'event_genix') RETURNING id`,
    [username, await bcrypt.hash(password, 4)])).rows[0];
    await pool.query("INSERT INTO organization_memberships(organization_id,user_id,role) VALUES($1,$2,'member')",
        [business.organization_id, viewer.id]);
    await pool.query("INSERT INTO business_memberships(business_id,organization_id,user_id,role,is_default) VALUES($1,$2,$3,'director',true)",
        [business.id, business.organization_id, viewer.id]);
    const peerSession = await request('POST', '/api/auth/login', {
        username, password
    });
    assert.equal(peerSession.status, 200, JSON.stringify(peerSession.data));
    for (const [taskMode, visibility] of [['personal', 'me_only'], ['work', 'team']]) {
        const preview = await draft(taskMode, owner.id);
        assert.equal(preview.status, 201, JSON.stringify(preview.data));
        assert.equal(preview.data.draft.taskMode, taskMode);
        const result = await bot(`/operations/${preview.data.operationId}/confirm`, {confirmed:true});
        assert.equal(result.status, 200, JSON.stringify(result.data));
        const id = result.data.receipt.task.id;
        const { rows: [stored] } = await pool.query('SELECT visibility, task_mode FROM tasks WHERE id=$1',[id]);
        assert.deepEqual(stored, { visibility, task_mode: taskMode });
        const ownerView = await request('GET', `/api/tasks/${id}?businessContext=event_genix`, undefined, jwt);
        assert.equal(ownerView.status, 200);
        const peerView = await request('GET', `/api/tasks/${id}?businessContext=event_genix`, undefined, peerSession.data.token);
        assert.equal(peerView.status, taskMode === 'work' ? 200 : 404, JSON.stringify(peerView.data));
    }
});

check('cancellation is author-controlled, idempotent, and appears in performer history', async () => {
    const created = await request('POST', '/api/tasks', {
        title: 'Disposable cancelled task',
        businessContext: 'event_genix',
        ownerUserId: peer.id,
        coAssigneeUserIds: [voiceCreator.user.id]
    }, jwt);
    assert.ok([200, 201].includes(created.status), JSON.stringify(created.data));
    const taskId = created.data.task.id;
    const path = `/api/tasks/${taskId}/cancel`;
    const payload = { businessContext: 'event_genix', sourceSurface: 'task_page' };
    assert.equal((await request('POST', path, payload, voiceCreator.token)).status, 403);
    const deliveries = new Map();
    const acknowledge = (event, messageId) => notifications(`/${event.id}/result`, {
        leaseId: event.leaseId, status: 'sent', messageId
    });
    for (let i = 0; i < 20 && deliveries.size < 2; i += 1) {
        const claim = await notifications('/claim', { leaseId: randomUUID() });
        assert.equal(claim.status, 200, JSON.stringify(claim.data));
        const event = claim.data.event;
        if (!event && claim.data.processed) continue;
        assert.ok(event, 'expected two assignment deliveries');
        if (event.taskId === taskId) deliveries.set(event.telegramId, event);
        else assert.equal((await acknowledge(event, 800 + i)).data.status, 'sent');
    }
    assert.equal(deliveries.size, 2);
    assert.equal((await acknowledge(deliveries.get(peerTelegram), 901)).data.status, 'sent');
    await pool.query(`INSERT INTO my_day_time_entries (user_id, task_id, started_at, source)
        VALUES ($1, $2, NOW() - INTERVAL '10 minutes', 'timer')`, [peer.id, taskId]);
    const cancelled = await Promise.all([request('POST', path, payload, jwt), request('POST', path, payload, jwt)]);
    assert.deepEqual(cancelled.map(result => result.status), [200, 200], JSON.stringify(cancelled));
    assert.deepEqual(cancelled.map(result => Boolean(result.data.unchanged)).sort(), [false, true]);
    assert.equal((await acknowledge(deliveries.get(voiceCreator.telegram), 902)).data.status, 'sent');
    assert.equal((await notifications('/claim', { leaseId: randomUUID() })).data.event, null);
    const editedMessageIds = [];
    for (let i = 0; i < 2; i += 1) {
        const claim = await notifications('/claim', { leaseId: randomUUID(), cancellationEvents: true });
        assert.equal(claim.status, 200, JSON.stringify(claim.data));
        const event = claim.data.event;
        assert.equal(event.kind, 'cancellation');
        assert.equal(event.taskId, taskId);
        editedMessageIds.push(event.messageId);
        assert.equal((await acknowledge(event, event.messageId)).data.status, 'sent');
    }
    assert.deepEqual(editedMessageIds.sort(), [901, 902]);
    assert.equal((await notifications('/claim', { leaseId: randomUUID(), cancellationEvents: true })).data.event, null);
    const { rows: [record] } = await pool.query(`SELECT
        (SELECT COUNT(*)::int FROM task_action_history WHERE task_id = $1 AND action_type = 'task_cancelled') AS events,
        (SELECT ended_at FROM my_day_time_entries WHERE task_id = $1) AS ended_at`, [taskId]);
    assert.equal(record.events, 1);
    assert.ok(record.ended_at);
    const cabinet = await request('GET', '/api/tasks/my-cabinet', undefined, voiceCreator.token);
    assert.equal(cabinet.status, 200, JSON.stringify(cabinet.data));
    assert.ok(cabinet.data.cancelledHistory.some(task => task.id === taskId && task.status === 'cancelled'));
    assert.ok(!cabinet.data.completedHistory.some(task => task.id === taskId));
    assert.equal((await request('PUT', `/api/tasks/${taskId}`, { ...payload, status: 'todo' }, jwt)).status, 409);
});

check('Telegram creation undo is single-use, author-only, time-bounded and version-checked', async () => {
    const author = (path, body) => bot(path, body, secondCo.telegram);
    async function create(title, ownerUserId = secondCo.user.id) {
        const draft = await bot('/tasks/preview', {
            title, ownerUserId, taskMode: ownerUserId === secondCo.user.id ? 'personal' : 'work',
            businessContext: 'event_genix', sourceUpdateId: String(nextUpdate++)
        }, secondCo.telegram);
        assert.equal(draft.status, 201, JSON.stringify(draft.data));
        const id = draft.data.operationId;
        const created = await author(`/operations/${id}/confirm`, { confirmed: true });
        assert.equal(created.status, 200, JSON.stringify(created.data));
        assert.ok(Date.parse(created.data.receipt.undoUntil) > Date.now());
        return { id, taskId: created.data.receipt.task.id, path: `/operations/${id}/cancel` };
    }

    const candidate = await create('Disposable Telegram undo candidate', voiceCreator.user.id);
    const undo = { undoCreate: true };
    assert.equal((await bot(candidate.path, undo, voiceCreator.telegram)).status, 404);
    assert.equal((await author(candidate.path, {})).status, 409);
    const assignment = (await notifications('/claim', { leaseId: randomUUID() })).data.event;
    assert.equal(assignment.taskId, candidate.taskId);
    assert.equal(assignment.telegramId, voiceCreator.telegram);
    const outcomes = await Promise.all([author(candidate.path, undo), author(candidate.path, undo)]);
    assert.deepEqual(outcomes.map(result => result.status), [200, 200], JSON.stringify(outcomes));
    assert.ok(outcomes.every(result => result.data.receipt.createUndone === true));
    const replay = await author(`/operations/${candidate.id}/confirm`, { confirmed: true });
    assert.equal(replay.data.receipt.task.id, candidate.taskId);
    assert.equal(replay.data.receipt.task.status, 'cancelled');
    assert.equal(replay.data.receipt.createUndone, true);
    const { rows: [audit] } = await pool.query(`SELECT COUNT(*)::int AS count FROM task_action_history
        WHERE task_id=$1 AND action_type='task_cancelled'`, [candidate.taskId]);
    assert.equal(audit.count, 1);
    assert.equal((await notifications(`/${assignment.id}/result`, {
        leaseId: assignment.leaseId, status: 'sent', messageId: 903
    })).data.status, 'sent');
    const edit = (await notifications('/claim', { leaseId: randomUUID(), cancellationEvents: true })).data.event;
    assert.equal(edit.kind, 'cancellation');
    assert.equal(edit.messageId, 903);
    assert.equal((await notifications(`/${edit.id}/result`, {
        leaseId: edit.leaseId, status: 'sent', messageId: edit.messageId
    })).data.status, 'sent');

    const edited = await create('Disposable Telegram undo edited');
    await pool.query('UPDATE tasks SET version=version+1 WHERE id=$1', [edited.taskId]);
    const stale = await author(edited.path, undo);
    assert.equal(stale.status, 409, JSON.stringify(stale.data));
    assert.equal(stale.data.code, 'TASK_STALE_WRITE');

    const expired = await create('Disposable Telegram undo expired');
    await pool.query(`UPDATE telegram_crm_task_operations SET receipt = receipt ||
        jsonb_build_object('undoUntil', clock_timestamp()-INTERVAL '1 second') WHERE id=$1`, [expired.id]);
    const late = await author(expired.path, undo);
    assert.equal(late.status, 410, JSON.stringify(late.data));
    assert.equal(late.data.code, 'TELEGRAM_UNDO_EXPIRED');
    const { rows } = await pool.query('SELECT status FROM tasks WHERE id=ANY($1) ORDER BY id', [[edited.taskId, expired.taskId]]);
    assert.deepEqual(rows, [{ status: 'todo' }, { status: 'todo' }]);
});

check('KPI credits the completion-time primary owner and separately counts the actual finisher in Kyiv', async () => {
    const actor = voiceCreator.user;
    const staffIds = new Map();
    for (const user of [peer, actor, secondCo.user]) {
        const { rows: [staff] } = await pool.query(`INSERT INTO staff
            (name, department, position) VALUES ($1, 'fixture', 'fixture') RETURNING id`, [user.name]);
        await pool.query(`INSERT INTO employee_profiles (user_id, staff_id, full_name)
            VALUES ($1, $2, $3)`, [user.id, staff.id, user.name]);
        staffIds.set(user.id, staff.id);
    }
    for (const context of ['event_genix', 'dar']) {
        const { rows: [task] } = await pool.query(`INSERT INTO tasks
            (title, business_context, status, workflow_state, created_by, created_by_user_id,
             owner_user_id, created_at, completed_at, suppress_initial_telegram_assignment)
            VALUES ('Isolated KPI boundary fixture', $1, 'done', 'done', $2, $3, $4,
                '2098-02-20 09:00:00', '2098-02-28 22:05:00', TRUE) RETURNING id`,
        [context, owner.username, owner.id, peer.id]);
        await pool.query(`INSERT INTO task_action_history
            (task_id, action_type, actor_user_id, actor_name_snapshot, new_value_json, created_at)
            VALUES ($1, 'task_completed', $2, $3, jsonb_build_object('status', 'done', 'ownerUserId', $4::int),
                '2098-02-28T22:05:00Z')`, [task.id, actor.id, actor.name, peer.id]);
        await pool.query('UPDATE tasks SET owner_user_id = $2 WHERE id = $1', [task.id, secondCo.user.id]);
    }
    const kpi = await request('GET', '/api/hr/report/monthly?month=2098-03&businessContext=event_genix', undefined, jwt);
    assert.equal(kpi.status, 200, JSON.stringify(kpi.data));
    const kpiFor = user => kpi.data.data.find(row => row.staff_id === staffIds.get(user.id)).task_kpi;
    assert.equal(kpiFor(peer).tasks_done, 1);
    assert.equal(kpiFor(peer).tasks_actually_completed, 0);
    assert.equal(kpiFor(actor).tasks_done, 0);
    assert.equal(kpiFor(actor).tasks_actually_completed, 1);
    assert.equal(kpiFor(secondCo.user).tasks_done, 0);
    const profile = await request('GET', '/api/auth/profile/me/results?month=2098-03&businessContext=event_genix',
        undefined, voiceCreator.token);
    assert.equal(profile.status, 200, JSON.stringify(profile.data));
    assert.equal(profile.data.current.tasks.completed, 0);
    assert.equal(profile.data.current.tasks.actuallyCompleted, 1);
});

check('date-focused bot list matches My Day dates, snoozing and paginated personal scope', async () => {
    const today = (await pool.query("SELECT (NOW() AT TIME ZONE 'Europe/Kyiv')::date::text AS day")).rows[0].day;
    const ids = [];
    for (let index = 0; index < 7; index++) {
        const row = (await pool.query(`INSERT INTO tasks(title,owner_user_id,created_by_user_id,created_by,business_context,date,status,visibility)
            VALUES($1,$2,$2,$3,'event_genix',$4,'todo','team') RETURNING id`,
        ['Disposable day task '+index,owner.id,owner.username,today])).rows[0];
        ids.push(row.id);
    }
    // Scheduling overrides stale legacy dates; future snoozes are not actionable.
    await pool.query("UPDATE tasks SET date='2026-03-27',scheduled_start_at=($2::date+TIME '12:00') AT TIME ZONE 'Europe/Kyiv' WHERE id=$1",[ids[0],today]);
    await pool.query("UPDATE tasks SET snoozed_until=NOW()+INTERVAL '1 hour' WHERE id=$1",[ids[6]]);
    const path = `/tasks?businessContext=event_genix&view=day&dateFrom=${today}&dateTo=${today}&limit=5`;
    const first = await bot(path);
    assert.equal(first.status,200,JSON.stringify(first.data));
    assert.equal(first.data.pagination.hasMore,true);
    const second = await bot(path+'&offset='+first.data.pagination.nextOffset);
    const listed = [...first.data.tasks,...second.data.tasks];
    assert.equal(new Set(listed.map(t=>t.id)).size,listed.length);
    assert.deepEqual(listed.map(t=>t.id).sort((a,b)=>a-b),ids.slice(0,6).sort((a,b)=>a-b));
    assert.ok(listed.every(t=>t.workDate===today));
    const cabinet = await request('GET','/api/tasks/my-cabinet?businessContext=event_genix',undefined,jwt);
    assert.equal(cabinet.status,200,JSON.stringify(cabinet.data));
    assert.deepEqual(cabinet.data.planning.today.map(t=>t.id).sort((a,b)=>a-b),listed.map(t=>t.id).sort((a,b)=>a-b));
    assert.equal((await bot(path,undefined,peerTelegram)).data.tasks.length,0);
});

check('undated My Day is additive and scoped to active visible executor and author tasks', async () => {
    const add = async (assignee, author, date, status, visibility, snoozedUntil = null) =>
        (await pool.query(`INSERT INTO tasks(title,owner_user_id,created_by_user_id,business_context,
            date,status,visibility,snoozed_until,suppress_initial_telegram_assignment)
            VALUES('Disposable undated My Day', $1,$2,'event_genix',$3,$4,$5,$6,true) RETURNING id`,
        [assignee, author, date, status, visibility, snoozedUntil])).rows[0].id;
    const execute = await add(peer.id, peer.id, null, 'todo', 'team');
    const control = await add(owner.id, peer.id, null, 'todo', 'team');
    const dated = await add(peer.id, peer.id, '2099-11-05', 'todo', 'team');
    const done = await add(peer.id, peer.id, null, 'done', 'team');
    const hidden = await add(owner.id, owner.id, null, 'todo', 'me_only');
    const snoozed = await add(peer.id, peer.id, null, 'todo', 'team', '2099-11-05T12:00:00Z');
    assert.equal((await bot('/me', undefined, peerTelegram)).data.taskViews.undated, true);
    const view = await bot('/tasks?businessContext=event_genix&view=undated&limit=20', undefined, peerTelegram);
    assert.equal(view.status, 200, JSON.stringify(view.data));
    const tasks = new Map(view.data.tasks.map(task => [task.id, task]));
    assert.deepEqual(tasks.get(execute).viewerRoles, ['executor', 'author']);
    assert.deepEqual(tasks.get(control).viewerRoles, ['author']);
    for (const id of [dated, done, hidden, snoozed]) assert.equal(tasks.has(id), false);
    assert.equal((await bot(`/tasks?notificationTaskId=${hidden}&businessContext=event_genix`, undefined, peerTelegram)).status, 404);
});

check('Telegram changes use canonical task history and reject stale, foreign or repeated writes', async () => {
    const createdDraft = await preview('Disposable Telegram change task');
    const created = await bot(`/operations/${createdDraft.data.operationId}/confirm`, { confirmed: true });
    assert.equal(created.status, 200, JSON.stringify(created.data));
    const taskId = created.data.receipt.task.id;
    const change = async (action, extra = {}, sender = telegram) => bot('/tasks/preview', {
        taskId, action, businessContext: 'event_genix', sourceUpdateId: String(nextUpdate++), ...extra
    }, sender);
    const confirm = operationId => bot(`/operations/${operationId}/confirm`, { confirmed: true });

    const stale = await change('reschedule', { date: '2027-02-10' });
    assert.equal(stale.status, 201, JSON.stringify(stale.data));
    await pool.query('UPDATE tasks SET version=COALESCE(version,1)+1 WHERE id=$1', [taskId]);
    assert.equal((await confirm(stale.data.operationId)).data.code, 'TASK_STALE_WRITE');

    const move = await change('reschedule', { date: '2027-02-11' });
    assert.equal(move.status, 201, JSON.stringify(move.data));
    const moved = await Promise.all([confirm(move.data.operationId), confirm(move.data.operationId)]);
    for (const result of moved) {
        assert.equal(result.status, 200, JSON.stringify(result.data));
        assert.equal(result.data.receipt.changeAction, 'reschedule');
    }
    assert.equal(moved.filter(result => result.data.replay).length, 1);
    assert.equal((await pool.query('SELECT date::text AS date FROM tasks WHERE id=$1', [taskId])).rows[0].date, '2027-02-11');

    await pool.query("UPDATE business_memberships SET action_denylist=ARRAY['tasks.create'] WHERE business_id=$1 AND user_id=$2",
        [business.id,owner.id]);
    try {
        const handoff = await change('reassign', { ownerUserId: owner.id });
        assert.equal(handoff.status, 201, JSON.stringify(handoff.data));
        const confirmed = await confirm(handoff.data.operationId);
        assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
    } finally {
        await pool.query("UPDATE business_memberships SET action_denylist='{}' WHERE business_id=$1 AND user_id=$2",
            [business.id,owner.id]);
    }
    assert.equal((await pool.query('SELECT owner_user_id FROM tasks WHERE id=$1', [taskId])).rows[0].owner_user_id, owner.id);
    assert.equal((await change('complete', {}, peerTelegram)).status, 404);

    const done = await change('complete');
    assert.equal(done.status, 201, JSON.stringify(done.data));
    assert.equal((await confirm(done.data.operationId)).data.receipt.changeAction, 'complete');
    assert.equal((await pool.query('SELECT status FROM tasks WHERE id=$1', [taskId])).rows[0].status, 'done');
});

check('normal CRM deletion retains its committed receipt and never recreates the task', async () => {
    const draft = await preview('Disposable deleted Telegram task');
    assert.equal(draft.status,201,JSON.stringify(draft.data));
    const id = draft.data.operationId;
    const created = await bot(`/operations/${id}/confirm`,{confirmed:true});
    assert.equal(created.status,200,JSON.stringify(created.data));
    const taskId = created.data.receipt.task.id;
    const deleted = await request('DELETE',`/api/tasks/${taskId}?businessContext=event_genix`,undefined,jwt);
    assert.equal(deleted.status,200,JSON.stringify(deleted.data));
    const stored = (await pool.query('SELECT state,task_id,receipt FROM telegram_crm_task_operations WHERE id=$1',[id])).rows[0];
    assert.equal(stored.state,'committed');
    assert.equal(stored.task_id,null);
    assert.equal(stored.receipt.task.id,taskId);
    assert.equal((await bot(`/operations/${id}/confirm`,{confirmed:true})).status,403);
    assert.equal((await bot(`/operations/${id}`)).status,403);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM tasks WHERE id=$1',[taskId])).rows[0].count,0);
});

check('current membership revocation and human role changes deny writes, including prepared drafts', async () => {
    const peerAttempt = await bot('/tasks/preview',{title:'Denied peer write',ownerUserId:owner.id,businessContext:'event_genix',sourceUpdateId:String(nextUpdate++)},peerTelegram);
    assert.equal(peerAttempt.status,403,JSON.stringify(peerAttempt.data));
    const draft = await preview('Disposable revoked membership task');
    assert.equal(draft.status,201,JSON.stringify(draft.data));
    await pool.query("UPDATE business_memberships SET role='animator' WHERE business_id=$1 AND user_id=$2",[business.id,owner.id]);
    assert.equal((await bot(`/operations/${draft.data.operationId}/confirm`,{confirmed:true})).status,403);
    await pool.query("UPDATE business_memberships SET role='creator',is_active=false WHERE business_id=$1 AND user_id=$2",[business.id,owner.id]);
    assert.equal((await bot('/tasks?businessContext=event_genix')).status,403);
    await pool.query('UPDATE business_memberships SET is_active=true WHERE business_id=$1 AND user_id=$2',[business.id,owner.id]);
});

check('trusted update time prevents delayed requests from crossing a new identity binding', async () => {
    const stale = await bot('/tasks', undefined, telegram, {'x-telegram-event-at':'1700000000'});
    assert.equal(stale.status,403);
    const draft = await preview('Disposable stale generation task');
    assert.equal(draft.status,201,JSON.stringify(draft.data));
    const created = await request('POST', '/api/tasks', {
        title: 'Disposable assigned task before disconnect', ownerUserId: owner.id, businessContext: 'event_genix'
    }, jwt);
    assert.ok([200, 201].includes(created.status), JSON.stringify(created.data));
    const taskId = created.data.task.id;
    const priority = await pool.query(`UPDATE telegram_crm_delivery_outbox
        SET available_at='epoch' WHERE task_id=$1 AND status='pending'`, [taskId]);
    assert.equal(priority.rowCount, 1);
    assert.equal((await request('POST','/api/auth/telegram-crm/disconnect',{password:process.env.TEST_PASS},jwt)).status,200);
    assert.equal((await notifications('/recipients')).data.recipients.some(row => row.userId === owner.id), false);
    const next = await notifications('/claim', { leaseId: randomUUID() });
    assert.deepEqual(next.data, { success: true, event: null, processed: true });
    const event = (await pool.query('SELECT status, reason FROM telegram_crm_delivery_outbox WHERE task_id=$1', [taskId])).rows[0];
    assert.deepEqual(event, { status: 'cancelled', reason: 'binding_unavailable' });
    assert.equal((await bot(`/operations/${draft.data.operationId}/confirm`,{confirmed:true})).status,403);
    assert.equal((await bot('/tasks')).status,403);
});

check('bounded pilot seeding is repeatable, unverified and preserves notification destinations', async () => {
    const client=await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('DELETE FROM telegram_crm_settings');
        const pilot = [];
        const unrelatedDestination = nextSyntheticTelegram();
        for (let number = 1; number <= 3; number++) {
            const username = 'telegram.seed.fixture.' + number;
            const name = 'Seed Fixture ' + number;
            const { rows: [user] } = await client.query(`INSERT INTO users(username,name,role,password_hash,telegram_chat_id,is_active)
                VALUES($1,$2,'animator','fixture-disabled-login',$3,true) RETURNING id`, [username, name, unrelatedDestination]);
            pilot.push({ id: user.id, username, name, telegramId: nextSyntheticTelegram() });
        }
        const applySyntheticPilot = runInNewContext('(' + applyPilot.toString() + ')', { PILOT: pilot });
        for(let attempt=0;attempt<2;attempt++) {
            const result=await applySyntheticPilot(client,{action:'seed',botUsername:'FixtureCrmBot'});
            assert.equal(result.configuration.mode,'off');
            assert.equal(result.bindings.length,3);
            assert.ok(result.bindings.every(row=>row.pilot_enabled && !row.verified_at && !row.telegram_user_id));
        }
        await assert.rejects(applySyntheticPilot(client,{action:'write'}),/Read-only rollout/);
        await applySyntheticPilot(client,{action:'read'});
        assert.equal((await applySyntheticPilot(client,{action:'write'})).configuration.mode,'write');
        assert.equal((await applySyntheticPilot(client,{action:'off'})).configuration.mode,'off');
        const notifications=await client.query('SELECT telegram_chat_id FROM users WHERE id=ANY($1::int[])',[pilot.map(row=>row.id)]);
        assert.ok(notifications.rows.every(row=>String(row.telegram_chat_id)===unrelatedDestination));
    } finally {await client.query('ROLLBACK');client.release();}
});

check('signed AI commits keep selected co-assignees through single and bundle creation and retry', async () => {
    const { createProposalToken, draftFingerprint, proposalHash, activeImpactCatalogVersion }
        = require('../../services/taskAiDraftPreview');
    const draft = { title: 'Synthetic AI task for assignment' };
    const confidence = { overall: 0.95, title: 0.95, description: 0.95, impacts: 0.95, subtasks: 0.95, mode: 0.95 };
    const signed = (proposal, userId = owner.id) => ({
        proposalToken: createProposalToken({ userId, businessScope: { businessContext: 'event_genix' },
            fingerprint: draftFingerprint(draft), proposal, catalogVersion: activeImpactCatalogVersion([]),
            draftSnapshot: draft, secret: process.env.JWT_SECRET }),
        proposalHash: proposalHash(proposal), draftFingerprint: draftFingerprint(draft), proposal,
        idempotencyKey: randomUUID(), businessContext: 'event_genix', sourceSurface: 'profile_my_cabinet'
    });
    const single = { decision: 'single_task', action: 'apply', mode: 'simple', title: draft.title,
        description: '', impactIds: [], subtasks: [], priority: null, scheduleDate: null, confidence };
    const singlePath = '/api/tasks/ai-draft/commit';
    const sendSingle = (body, token = jwt) => request('POST', singlePath, body, token);
    const singleBody = { ...signed(single), finalDraft: draft, acceptedFieldMask: ['title'],
        coAssigneeUserIds: [peer.id, voiceCreator.user.id, owner.id, peer.id] };
    const one = await sendSingle(singleBody);
    assert.equal(one.status, 200, JSON.stringify(one.data));
    assert.deepEqual(one.data.task.co_assignee_user_ids, [peer.id, voiceCreator.user.id].sort((a, b) => a - b));
    const replay = await sendSingle({ ...singleBody, coAssigneeUserIds: [voiceCreator.user.id, peer.id] });
    assert.equal(replay.data.replayed, true, JSON.stringify(replay.data));
    assert.equal((await sendSingle({ ...singleBody, coAssigneeUserIds: [peer.id] })).status, 409);
    const restricted = await sendSingle({ ...singleBody, ...signed(single, voiceCreator.user.id) }, voiceCreator.token);
    assert.equal(restricted.status, 403, JSON.stringify(restricted.data));

    const proposedTask = title => ({ title, description: 'Synthetic bundle assignment', impactIds: [], subtasks: [],
        priority: null, scheduleDate: null, ownerSuggestion: null, confidence });
    const bundle = { decision: 'task_bundle', action: 'apply', mode: 'simple', bundleTitle: 'Synthetic assignment bundle',
        tasks: [proposedTask('Synthetic bundle assignment one'), proposedTask('Synthetic bundle assignment two')], confidence };
    const bundleBody = { ...signed(bundle), bundleTitle: bundle.bundleTitle,
        tasks: bundle.tasks.map((task, proposalIndex) => ({ proposalIndex, title: task.title, description: task.description })),
        acceptedTaskMask: [0, 1],
        acceptedFieldMasks: [0, 1].map(proposalIndex => ({ proposalIndex, fields: ['title', 'description'] })),
        coAssigneeUserIds: [peer.id] };
    const bundlePath = '/api/tasks/ai-draft/bundle/commit';
    const two = await request('POST', bundlePath, bundleBody, jwt);
    assert.equal(two.status, 200, JSON.stringify(two.data));
    assert.deepEqual(two.data.tasks.map(task => task.co_assignee_user_ids), [[peer.id], [peer.id]]);
    assert.equal((await request('POST', bundlePath, bundleBody, jwt)).data.replayed, true);
    const ids = [one.data.task.id, ...two.data.tasks.map(task => task.id)];
    const { rows } = await pool.query(`SELECT task_id, owner_user_id FROM telegram_crm_delivery_outbox
        WHERE task_id = ANY($1::int[]) AND event_kind = 'assignment' AND assignment_role = 'co'
        ORDER BY task_id, owner_user_id`, [ids]);
    assert.equal(rows.length, 4);
    assert.equal(rows.filter(row => row.owner_user_id === peer.id).length, 3);
});

test('mobile CRM creates co-assignees and cancels from My Day', {
    skip: !enabled || !process.env.CRM_PILOT_BROWSER_MODULE
}, async () => {
    const { chromium } = require(process.env.CRM_PILOT_BROWSER_MODULE);
    const login = await request('POST', '/api/auth/login', { username: process.env.TEST_USER, password: process.env.TEST_PASS });
    assert.equal(login.status, 200);
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
        await context.addInitScript(session => {
            localStorage.setItem('pzp_token', session.token);
            localStorage.setItem('pzp_access_token', session.token);
            localStorage.setItem('pzp_current_user', JSON.stringify(session.user));
            localStorage.setItem('pzp_refresh_token', session.refreshToken);
            localStorage.setItem('pzp_crm_business_context', 'event_genix');
            localStorage.setItem('pzp_dark_mode', 'false');
        }, login.data);
        await context.route('**/*', route => new URL(route.request().url()).origin === new URL(BASE_URL).origin
            ? route.continue() : route.abort());
        const page = await context.newPage();
        const createResponse = () => page.waitForResponse(response => new URL(response.url()).pathname === '/api/tasks'
            && response.request().method() === 'POST');
        async function createWithPeer(title) {
            await page.locator('#cabinetTaskTitle').fill(title);
            const picker = page.locator('[data-cabinet-assignment]');
            await picker.locator('summary').click();
            const self = picker.locator(`[data-assignment-user="${login.data.user.id}"]`);
            // Confirm self explicitly so the first colleague becomes a co-assignee.
            if (await self.getAttribute('aria-pressed') === 'true') await self.click();
            await self.click();
            await picker.getByRole('searchbox').fill(peer.name);
            await picker.locator(`[data-assignment-user="${peer.id}"]`).click();
            if (process.env.CRM_PILOT_SCREENSHOTS) {
                await picker.screenshot({ path: join(process.env.CRM_PILOT_SCREENSHOTS, 'task-create-co-assignee-390.png') });
            }
            const created = createResponse();
            await page.locator('[data-cabinet-create-action="plain"]').click();
            const response = await created;
            assert.ok(response.ok(), await response.text());
            const body = await response.json();
            assert.deepEqual(body.postCreateWarnings, []);
            assert.deepEqual(response.request().postDataJSON().coAssigneeUserIds, [peer.id]);
            return body.task.id;
        }
        await page.goto(BASE_URL + '/tasks');
        await page.getByRole('link', { name: '+ Нова задача', exact: true }).click();
        await createWithPeer('Synthetic browser task with co-assignee');
        await page.goto(BASE_URL + '/profile?tab=myday&create=1');
        const taskId = await createWithPeer('Synthetic My Day with co-assignee');
        await page.getByRole('button', { name: 'Synthetic My Day with co-assignee', exact: true }).click();
        await page.getByRole('dialog').getByText('Ще', { exact: true }).click();
        await page.locator('[data-dialog-cancel-task]').click();
        await page.locator('.confirm-overlay[data-confirm-kind="confirm"]')
            .getByRole('button', { name: 'Скасувати задачу', exact: true }).click();
        const dialog = page.locator('.park-task-dialog[open]');
        await dialog.getByText('Скасовано', { exact: true }).waitFor();
        const cancelled = await request('GET', `/api/tasks/${taskId}`, undefined, jwt);
        assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
        assert.equal(cancelled.data.status, 'cancelled');
        if (process.env.CRM_PILOT_SCREENSHOTS) {
            await page.screenshot({ path: join(process.env.CRM_PILOT_SCREENSHOTS, 'my-day-cancelled-390.png') });
        }
    } finally {
        await browser.close();
    }
});

test('actual profile browser reconnects Telegram with password and explicit account confirmation', {skip:!enabled || !process.env.CRM_PILOT_BROWSER_MODULE}, async()=>{
    const { chromium }=require(process.env.CRM_PILOT_BROWSER_MODULE);
    const session=await request('POST','/api/auth/login',{username:process.env.TEST_USER,password:process.env.TEST_PASS});
    assert.equal(session.status,200);
    const browser=await chromium.launch({headless:true});
    try {
        const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
        await context.addInitScript(session=>{
            localStorage.setItem('pzp_token',session.token);
            localStorage.setItem('pzp_access_token',session.token);
            localStorage.setItem('pzp_current_user',JSON.stringify(session.user));
            localStorage.setItem('pzp_refresh_token',session.refreshToken);
            localStorage.setItem('pzp_crm_business_context','event_genix');
            localStorage.setItem('pzp_dark_mode','false');
        },session.data);
        await context.route('**/*', route => new URL(route.request().url()).origin === new URL(BASE_URL).origin
            ? route.continue() : route.abort());
        await context.addInitScript(() => { window.TELEGRAM_WORK_ENABLED = true; });
        const page=await context.newPage();
        const errors=[];page.on('pageerror',error=>errors.push(error.message));
        await page.goto(BASE_URL+'/profile?tab=settings');
        await page.getByRole('button',{name:'Підключити Telegram',exact:true}).waitFor();
        assert.equal(await page.getByRole('button',{name:'Оновити стан',exact:true}).count(),0);
        await page.getByRole('button',{name:'Підключити Telegram',exact:true}).click();
        const password=page.getByLabel('Поточний пароль CRM (обов’язково)');
        assert.ok(await password.evaluate(input=>document.activeElement===input));
        await password.fill(process.env.TEST_PASS);
        await page.getByRole('button',{name:'Отримати посилання'}).click();
        const openTelegram=page.getByRole('link',{name:'Відкрити Telegram'});
        await openTelegram.waitFor();
        const link=new URL(await openTelegram.getAttribute('href'));
        assert.equal(link.origin,'https://t.me');
        const senderId=nextSyntheticTelegram();
        const claim=await bot('/link/claim',{token:link.searchParams.get('start').slice(4)},senderId);
        assert.equal(claim.status,200);
        assert.equal((await bot('/me',undefined,senderId)).status,403);
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
        const confirm=page.getByRole('button',{name:'Це мій Telegram — підключити',exact:true});
        await confirm.waitFor();
        await confirm.click();
        const openTasks=page.getByRole('link',{name:'Мої задачі в Telegram',exact:true});
        await openTasks.waitFor();
        const binding=await request('GET','/api/auth/telegram-crm',undefined,session.data.token);
        assert.equal(binding.status,200);
        assert.equal(binding.data.status,'connected');
        assert.equal(String(binding.data.telegramId),senderId);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
        assert.deepEqual(errors,[]);
    } finally {await browser.close();}
});

check('owner directory paginates more than 200 authorized confirmed participants', async () => {
    await pool.query(`UPDATE business_memberships SET action_allowlist=ARRAY['tasks.create']
        WHERE user_id=$1 AND business_id=$2`, [peer.id, business.id]);
    const fixture = await pool.query(`INSERT INTO users(username,name,role,password_hash,business_contexts,default_business_context)
        SELECT 'telegram.directory.'||n, 'Directory Fixture '||n, 'animator', 'fixture-disabled-login',
               ARRAY['event_genix'], 'event_genix' FROM generate_series(1,350) n RETURNING id`);
    const ids = fixture.rows.map(row => row.id);
    await pool.query(`INSERT INTO organization_memberships(organization_id,user_id,role)
        SELECT $1, id, 'member' FROM unnest($2::int[]) id`, [business.organization_id, ids]);
    await pool.query(`INSERT INTO business_memberships(business_id,organization_id,user_id,role,is_default)
        SELECT $1,$2,id,'animator',true FROM unnest($3::int[]) id`, [business.id,business.organization_id,ids]);
    await pool.query(`INSERT INTO telegram_crm_bindings(user_id,pilot_enabled,telegram_user_id,verified_at,version)
        SELECT id,true,sender,NOW(),2 FROM unnest($1::int[], $2::bigint[]) AS fixture(id,sender)`,
    [ids, ids.map(() => nextSyntheticTelegram())]);
    const found = [];
    let cursor = '0', pages = 0;
    do {
        const result = await bot('/owners?businessContext=event_genix&cursor='+cursor,undefined,peerTelegram);
        assert.equal(result.status,200,JSON.stringify(result.data));
        assert.ok(result.data.owners.length <= 200);
        found.push(...result.data.owners.map(row => row.id));
        cursor = result.data.pagination.nextCursor;
        pages++;
        assert.ok(pages <= 3);
    } while (cursor);
    assert.equal(pages,2);
    assert.equal(new Set(found).size,found.length);
    assert.ok(ids.every(id => found.includes(id)));
    for (const cursor of ['-1','abc','2147483648']) {
        assert.equal((await bot('/owners?businessContext=event_genix&cursor='+cursor,undefined,peerTelegram)).status,400);
    }
});

check('the delivery pause preserves the queue even when the bot is switched on again', async () => {
    const { createTelegramCrmNotifications } = require('../../services/telegramCrmNotifications');
    const { emitTaskCreatedNotificationOutboxEvent } = require('../../services/notificationOutbox');
    const { rows: [task] } = await pool.query(`INSERT INTO tasks(title,status,owner_user_id,assigned_to,created_by,date,business_context)
        VALUES('Disposable switched-off task','todo',$1,$2,$2,CURRENT_DATE,'event_genix') RETURNING *`, [peer.id, peer.username]);
    const state = async () => (await pool.query('SELECT status, reason FROM telegram_crm_delivery_outbox WHERE task_id=$1', [task.id])).rows;
    assert.deepEqual(await state(), [{ status: 'pending', reason: null }]);
    const snapshot = async () => (await pool.query('SELECT * FROM telegram_crm_delivery_outbox ORDER BY id')).rows;
    const before = await snapshot();
    const switchValue = process.env.TELEGRAM_WORK;
    try {
        for (const mode of ['off', 'off', 'on']) {
            process.env.TELEGRAM_WORK = mode;
            const notifications = createTelegramCrmNotifications({ pool, identity: {} });
            assert.deepEqual(await notifications.claim(randomUUID(), true, true), { event: null });
            assert.deepEqual(await state(), [{ status: 'pending', reason: null }]);
            assert.deepEqual(await snapshot(), before);
        }
        delete process.env.TELEGRAM_WORK;
        const result = await emitTaskCreatedNotificationOutboxEvent(task, { pool, hermesOutboxEnabled: true });
        assert.equal(result.reason, 'telegram_off');
    } finally { process.env.TELEGRAM_WORK = switchValue; }
    assert.equal((await pool.query('SELECT 1 FROM notification_outbox WHERE task_id=$1', [task.id])).rowCount, 0);
});
