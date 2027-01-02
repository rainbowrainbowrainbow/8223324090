'use strict';

// No DB or provider. Exercise the real consumers against an explicit model of
// grants and stored rows. SQL shape assertions are not PostgreSQL execution.
require('./helpers/forbid-real-db');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const result = (...rows) => ({ rows, rowCount: rows.length });
const clean = sql => sql.replace(/\s+/g,' ').trim();
const db = require.resolve('../db');
const pool = { connect: async () => pool, release() {} };
require.cache[db] = { id: db, filename: db, loaded: true, exports: { pool } };
function boot(on = true) {
    process.env.TELEGRAM_WORK = on ? 'on' : 'off';
    for (const name of ['telegramWork','telegram','notificationDigest','notificationOutbox','telegramCrmNotifications']) {
        delete require.cache[require.resolve('../services/' + name)];
    }
    delete require.cache[require.resolve('../routes/telegram-crm')];
    const work = require('../services/telegramWork');
    return { work, epoch: work.telegramQueueEpoch(), out: require('../services/notificationOutbox') };
}

test('575 is schema-only, no automatic grant, no mutable stamp, cancellation cannot resurrect an old receipt', () => {
    const sql = fs.readFileSync(path.join(__dirname,'../db/migrations/575_telegram_queue_generation.sql'),'utf8');
    assert.doesNotMatch(sql,/\b(?:INSERT INTO|DELETE FROM|UPDATE\s+\w+\s+SET|DROP|TRUNCATE)\b/i);
    assert.match(sql,/current_setting\('eventgenix.queue_epoch',true\)/);
    assert.match(sql,/opened_at <= transaction_timestamp/);
    assert.match(sql,/drained_at TIMESTAMPTZ NOT NULL/);
    assert.match(sql,/OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL/);
    assert.match(sql,/NEW.queue_epoch IS DISTINCT FROM OLD.queue_epoch/);
    assert.match(sql,/o.id=NEW.original_delivery_id[\s\S]*o.queue_epoch=epoch/);
    for (const table of ['notification_queue','notification_outbox','telegram_crm_delivery_outbox','telegram_booking_retries']) {
        assert.ok(sql.includes('BEFORE INSERT OR UPDATE ON '+table+'\n'));
    }
});

test('CRM service routes require a new worker, fresh scoped assignment and grant. Late retry stays with the old lease', async t => {
    const { epoch,work } = boot();
    const grants = new Map();
    const members = ['event_genix','dar'].map((context_key,i)=>({context_key,business_id:i+1,organization_id:1,role:'director',business_modules:['tasks'],access_mode:'membership',is_default:!i}));
    const rows = [];
    function add(company, status, stamp = grants.get(company) || null) {
        const id = rows.length+1;
        rows.push({ id, task_id: id, queue_company: company, queue_epoch: stamp, owner_user_id: 5,
            binding_version: 1, status, event_kind:'assignment', assignment_role:'primary', attempts:0 });
    }
    for (const company of ['dar','event_genix']) {
        add(company,'pending'); add(company,'retry'); add(company,'retry',randomUUID());
    }
    const held = structuredClone(rows);
    let calls = 0, missing = true;
    const allowed = r => r.queue_epoch === epoch && grants.get(r.queue_company) === epoch;
    pool.query = async (sql,a=[]) => {
        calls++;
        const q=clean(sql);
        if (missing) throw Object.assign(Error('schema missing'),{ code:'42703' });
        if (/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL|SELECT pg_advisory)/.test(q)) return result();
        if (q.startsWith('SELECT o.id FROM telegram_crm_delivery_outbox')) {
            assert.match(q,/telegram_queue_open/);
            assert.match(q,/lease_expires_at > clock_timestamp/);
            assert.match(q,/FOR SHARE OF o/);
            const row=rows[a[0]-1];
            return allowed(row)&&row.lease===a[1]&&row.queue_company===a[2]&&a[3]===epoch
                &&row.status==='sending'?result({id:row.id}):result();
        }
        if (q.includes("SET status='uncertain'")) {
            assert.match(q,/telegram_queue_open/);assert.equal(a[0],epoch);return result();
        }
        if (q.startsWith('SELECT id, status, lease_expires_at')) {
            const r=rows.find(r=>r.lease===a[0]);return r?result({...r,valid:true}):result();
        }
        if (q.startsWith('SELECT *, created_at')) {
            assert.match(q,/queue_epoch=\$5 AND telegram_queue_open/);
            assert.match(q,/scope.business_context=telegram_crm_delivery_outbox.queue_company/);
            assert.equal(a[4],epoch);
            const r=rows.find(r=>allowed(r)&&(a[0]?r.id===a[0]&&r.lease===a[1]:['pending','retry'].includes(r.status)));
            return r ? result({...r}) : result();
        }
        if (q.includes('FROM organization_memberships') || q.includes('FROM businesses b JOIN organizations')) return result(...members);
        if (q.startsWith('SELECT t.*')) return result({id:a[0],business_context:rows[a[0]-1].queue_company,
            owner_user_id:5,title:'Synthetic',status:'todo',co_assignees:[],observers:[]});
        if (q.startsWith('SELECT b.telegram_user_id')) return result({destination:'12345'});
        if (q.includes("SET status='sending'")) {
            const r=rows[a[0]-1];assert.ok(allowed(r));assert.equal(a[2],epoch);
            Object.assign(r,{status:'sending',lease:a[1],attempts:r.attempts+1});return result({id:r.id});
        }
        if (q.includes('SET status=CASE')) {
            const r=rows[a[0]-1];
            if (r.lease!==a[1]||r.status!=='sending') return result();
            Object.assign(r,{status:a[2],reason:a[3]});return result({status:r.status});
        }
        if (q.startsWith('SELECT status, reason, telegram_message_id')) {
            const r=rows[a[0]-1];return r.lease===a[1]?result(r):result();
        }
        if (q.includes('SET status=$2, reason=$3')) {
            assert.equal(a[2],'task_access_revoked');
            rows[a[0]-1].status=a[1]; return result();
        }
        throw Error(q);
    };
    const { bot }=require('../routes/telegram-crm').createTelegramCrmRouters({
        pool, identity:{resolve:async()=>({user:{id:5,username:'qa',role:'director',business_contexts:['event_genix','dar']}})},tasks:{},authenticate:()=>assert.fail(),env:{HERMES_API_KEY:'fixture'}
    });
    const app=express();app.use(express.json());app.use('/bot',bot);
    const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
    t.after(()=>server.close());
    async function call(action,body,gen=epoch,token='fixture') {
        const response=await fetch('http://127.0.0.1:'+server.address().port+'/bot/notifications/'+action,{
            method:'POST',body:JSON.stringify(body),headers:{authorization:'Bearer '+token,'content-type':'application/json',
                ...(gen?{'x-telegram-queue-epoch':gen}:{})}
        });
        return {status:response.status,data:await response.json()};
    }
    const claim=(id=randomUUID(),gen=epoch)=>call('claim',{leaseId:id},gen);
    assert.equal((await call('claim',{leaseId:randomUUID()},null,'wrong')).status,401);
    assert.equal(calls,0);assert.equal(work.telegramQueueEpoch(),epoch);
    assert.equal((await claim()).status,503);
    missing=false;
    assert.equal((await claim()).data.event,null);
    grants.set('event_genix',epoch);add('dar','retry');add('event_genix','pending');
    const lease=randomUUID();
    const first=await claim(lease);
    assert.equal(first.status,200,JSON.stringify(first.data));
    assert.equal(first.data.event.task.businessContext,'event_genix');
    assert.equal(first.data.event.id,'8');
    assert.deepEqual((await claim(lease)).data.event,first.data.event);
    assert.equal(rows[7].attempts,1);
    assert.equal((await claim()).data.event,null);
    grants.set('dar',epoch);add('dar','pending');
    assert.equal((await claim()).data.event.id,'9');
    assert.equal(rows[6].status,'retry');
    members[1].business_modules=[];
    add('dar','pending');
    assert.equal((await claim()).data.event,null);
    assert.equal(rows[9].status,'cancelled'); // existing stale-permission rule for a new event
    grants.delete('event_genix');
    assert.equal((await claim(lease)).data.event,null);
    const atFence=calls;
    assert.equal((await claim(randomUUID(),null)).data.event,null);
    assert.equal(work.telegramQueueEpoch(),null);
    assert.equal((await claim()).data.event,null);
    assert.equal(calls,atFence);
    const receipt={leaseId:lease,status:'retry',reason:'rate_limited'};
    assert.equal((await call('8/result',{...receipt,leaseId:randomUUID()})).status,409);
    process.env.TELEGRAM_WORK='off';
    for (let n=0;n<2;n++) assert.equal((await call('8/result',receipt,null)).data.status,'retry');
    assert.equal((await claim()).data.event,null);
    process.env.TELEGRAM_WORK='on';
    assert.equal((await claim()).data.event,null);
    assert.equal(rows[7].status,'retry');
    assert.deepEqual(rows.slice(0,6),held);
});

test('Hermes two businesses, revoked and missing grants, old direct claim, skip, duplicate and old worker', async () => {
    const {epoch,out,work}=boot();
    const open=new Set(['dar']);
    const rows=[null,randomUUID(),epoch,epoch,epoch].map((queue_epoch,i)=>({
        queue_epoch,queue_company:i===3?'event_genix':'dar',event_id:'e'+i,id:i+1,status:i===1?'failed':'pending',
        actualCompany:i===4?'event_genix':i===3?'event_genix':'dar'
    }));
    const unchanged=structuredClone(rows);
    let calls=0;
    const eligible=r=>r.queue_epoch===epoch&&open.has(r.queue_company)&&r.actualCompany===r.queue_company;
    pool.query=async (sql,a=[])=>{
        calls++;
        const q=clean(sql),r=rows.find(x=>x.event_id===a[0]);
        if (/^(BEGIN|SET LOCAL|ROLLBACK)/.test(q)) return result();
        if (q.includes('event_id = ANY')) {
            assert.match(q,/telegram_queue_open/);
            assert.match(q,/FOR SHARE/);
            assert.equal(a[1],epoch);
            return result(...rows.filter(x=>a[0].includes(x.event_id)&&eligible(x)));
        }
        if(q.includes('WHERE event_id = $1')&&q.startsWith('SELECT')&&a.length===1)return result(r);
        assert.match(q,/telegram_queue_open/);
        assert.match(q,/scope.business_context=notification_outbox.queue_company/);
        if(q.includes('ORDER BY id ASC'))return result(...rows.filter(x=>x.status===a[0]&&eligible(x)));
        if(!eligible(r))return result();
        if(q.includes("SET status = 'claimed'")&&r.status==='pending'){
            r.status='claimed';r.claimed_by=a[1];return result(r);
        }
        return result();
    };
    const options={pool,workerEpoch:epoch},worker={workerId:'qa-worker'};
    const list=async()=> (await out.listNotificationOutboxEvents({status:'pending'},options)).events.map(r=>r.event_id);
    assert.deepEqual(await list(),['e2']);
    for(const id of ['e0','e1','e3','e4']){
        await assert.rejects(out.claimNotificationOutboxEvent(id,worker,options),e=>e.statusCode===409);
        await assert.rejects(out.skipNotificationOutboxEvent(id,{...worker,reasonCode:'MISSING_TELEGRAM_ROUTE',reasonMessage:'no route'},options),{code:'OUTBOX_DELIVERY_OFF'});
    }
    assert.deepEqual(rows,unchanged);
    assert.equal((await out.claimNotificationOutboxEvent('e2',worker,options)).claimed,true);
    await assert.rejects(out.claimNotificationOutboxEvent('e2',worker,options),{code:'OUTBOX_EVENT_ALREADY_CLAIMED'});
    open.clear();assert.deepEqual(await list(),[]);
    const before=calls;
    work.observeQueueWorker(randomUUID());
    await assert.rejects(out.claimNotificationOutboxEvent('e2',worker,options),{code:'OUTBOX_DELIVERY_OFF'});
    assert.deepEqual(await list(),[]);assert.equal(calls,before);
});

test('activation after restart never revives pending rows or a stale local retry, even on repeated OFF and ON', async () => {
    const cold=boot(false);
    assert.equal(cold.epoch,null);
    process.env.TELEGRAM_WORK='on';
    assert.equal(cold.work.telegramQueueEpoch(),null);
    const first=boot();
    const tele=require('../services/telegram');
    const store=[];
    let approved=true,sends=0;
    pool.query=async(sql,a=[])=>{
        const q=clean(sql);
        if(q.startsWith('INSERT INTO telegram_booking_retries')){
            const row={id:a[0],queue_epoch:approved&&a[1]==='event_genix'?first.epoch:null,company:a[1],body:a[3]};
            store.push(row);return result(row);
        }
        if(q.startsWith('UPDATE telegram_booking_retries SET claimed_at')){
            assert.match(q,/telegram_queue_open/);
            const row=store.find(r=>r.id===a[0]&&r.company===a[1]&&r.queue_epoch===a[2]);
            if(!approved||!row||row.claimed)return result();
            row.claimed=true;return result({id:row.id});
        }
        throw Error('Receipt store unavailable');
    };
    const hooks=tele.__retryQueueTestHooks;
    await hooks.enqueue('1','park','b1','event_genix');
    await hooks.enqueue('2','other','b2','dar');
    assert.equal(store.length,2);assert.equal(store[1].queue_epoch,null);
    const [old]=hooks.getSnapshot();assert.equal(old.epoch,first.epoch);
    const deps={now:Date.now()+90000,sendTelegramMessage:async()=>{sends++;return {ok:true}}};
    approved=false;await tele.processRetryQueue(deps);assert.equal(sends,0);
    approved=true;
    await assert.rejects(tele.processRetryQueue(deps),/Receipt store/);
    await tele.processRetryQueue(deps);assert.equal(sends,1);
    const before=structuredClone(store);
    for(const mode of ['off','on','off','on']){
        process.env.TELEGRAM_WORK=mode;
        assert.equal((await tele.processRetryQueue(deps)).skipped,true);
    }
    const next=boot();assert.notEqual(first.epoch,next.epoch);
    const fresh=require('../services/telegram');
    fresh.__retryQueueTestHooks.reset([old]);
    assert.equal((await fresh.processRetryQueue(deps)).processed,0);
    assert.equal(sends,1);assert.deepEqual(store,before);
});

test('digest reserves once for Park and its actual chat, never marks an unconfirmed send or retries an ambiguous dispatch',async t=>{
    const {epoch,work}=boot();
    const telegram=require('../services/telegram');
    const rows=[null,randomUUID(),epoch,epoch,epoch].map((queue_epoch,i)=>({
        id:i+1,text:'synthetic-'+i,queue_epoch,company:i===3?'dar':'event_genix',chat:i===4?'200':'100'
    }));
    let approved=false,flush,success=false;
    const sent=[];
    t.mock.method(global,'setInterval',fn=>{flush=fn;return 1});
    t.mock.method(telegram,'getConfiguredChatId',async()=> '100');
    t.mock.method(telegram,'sendTelegramMessage',async(chat,text)=>{sent.push([chat,text]);return {ok:success}});
    pool.query=async(sql,a=[])=>{
        const q=clean(sql);
        if(q.includes('notification_digest_mode'))return result({value:'5min'});
        if(q.startsWith('INSERT INTO notification_queue')) {
            rows.push({id:rows.length+1,text:a[1],queue_epoch:approved?epoch:null,company:'event_genix',chat:a[0]});return result();
        }
        if(q.startsWith('WITH due AS')){
            assert.match(q,/telegram_queue_open/);assert.match(q,/dispatch_id IS NULL/);assert.match(q,/FOR UPDATE SKIP LOCKED/);
            const due=rows.filter(r=>approved&&!r.sent&&!r.dispatch&&r.chat===a[0]&&r.company===a[1]&&r.queue_epoch===a[2]);
            due.forEach(r=>r.dispatch=a[3]);return result(...due);
        }
        if(q.startsWith('UPDATE notification_queue SET sent_at')){
            assert.match(q,/dispatch_id=\$3/);
            rows.filter(r=>a[1].includes(r.id)&&r.dispatch===a[2]).forEach(r=>r.sent=true);return result();
        }
        throw Error(q);
    };
    const digest=require('../services/notificationDigest');
    await digest.queueNotification('prior','b','edit','event_genix');
    await flush();assert.equal(sent.length,0);
    approved=true;await flush();await flush();
    assert.equal(sent.length,1);assert.match(sent[0][1],/synthetic-2/);
    assert.doesNotMatch(sent[0][1],/prior|synthetic-[0134]/);assert.ok(rows.every(r=>!r.sent));
    success=true;await digest.queueNotification('current','b','edit','event_genix');await flush();
    assert.equal(sent.length,2);assert.equal(rows.filter(r=>r.sent).length,1);
    assert.equal(rows.at(-1).sent,true);
    work.observeQueueWorker(undefined);await flush();assert.equal(sent.length,2);
});

test('ambiguous provider response and an overflow cannot displace or replay waiting retries',async()=>{
    const {epoch}=boot();
    const tele=require('../services/telegram');
    const hooks=tele.__retryQueueTestHooks;
    const durable=new Map();
    pool.query=async(sql,a)=>{
        const q=clean(sql);
        if(q.startsWith('INSERT INTO telegram_booking_retries')){
            durable.set(a[0],{epoch,outcome:a[7],claimed:false});return result({queue_epoch:epoch});
        }
        const r=durable.get(a[0]);
        if(q.includes('SET claimed_at=')){
            if(!r||r.claimed||r.outcome)return result();
            r.claimed=true;return result({id:a[0]});
        }
        if(q.includes('SET outcome=')){r.outcome=a[1];return result({id:a[0]})}
        throw Error(q);
    };
    await hooks.enqueue('1','ambiguous','1','event_genix',Date.now(),true);
    assert.equal(hooks.getSnapshot().length,0);
    let sent=0;
    for(const response of [async()=>null,async()=>{throw Error('lost reply')}]){
        await hooks.enqueue('1','attempt','2');
        const deps={now:Date.now()+40000,sendTelegramMessage:async()=>{sent++;return response()}};
        await tele.processRetryQueue(deps);await tele.processRetryQueue(deps);
    }
    assert.equal(sent,2);assert.equal(hooks.getSnapshot().length,0);
    assert.deepEqual(Array.from(durable.values(),r=>r.outcome),Array(3).fill('uncertain'));
    for(let n=0;n<50;n++)await hooks.enqueue('1','synthetic '+n,'b'+n);
    const full=hooks.getSnapshot();
    assert.equal(full.length,50);
    await hooks.enqueue('1','one more','51');
    assert.deepEqual(hooks.getSnapshot(),full);assert.equal(durable.size,54);
});

test('an authenticated stale worker during CRM COMMIT or recipient lookup prevents handoff', async () => {
    for (const boundary of ['COMMIT', 'SELECT b.user_id']) {
        const { epoch, work } = boot();
        const lease = randomUUID();
        let issued = false, revoked = false, handedOff = false;
        pool.query = async sql => {
            const q = clean(sql);
            if (q.startsWith(boundary)) {
                work.observeQueueWorker(undefined);
                revoked = true;
                return result({ userId: 5, telegramId: '999' });
            }
            if (/^(BEGIN|SET LOCAL|ROLLBACK|SELECT pg_advisory|SELECT id, status)/.test(q)) return result();
            if (q.includes("SET status='uncertain'")) return result();
            if (q.startsWith('SELECT *, created_at')) return result({
                id: 7, task_id: 9, queue_epoch: epoch, queue_company: 'dar', owner_user_id: 5,
                binding_version: 1, event_kind: 'cancellation'
            });
            if (q.startsWith('SELECT t.*')) return result({
                id: 9, business_context: 'dar', status: 'cancelled', edit_message_id: 12
            });
            if (q.startsWith('SELECT b.telegram_user_id')) return result({ destination: '999' });
            if (q.includes("SET status='sending'")) {
                issued = true;
                return result({ id: 7 });
            }
            assert.fail(q);
        };
        const api = require('../services/telegramCrmNotifications').createTelegramCrmNotifications({ pool });
        const handoff = () => { handedOff = true; };
        if (boundary === 'COMMIT') {
            assert.deepEqual(await api.claim(lease, false, true, epoch, handoff), { event: null });
            assert.equal(issued, true);
        } else {
            assert.deepEqual(await api.recipients(epoch, handoff), { recipients: [] });
        }
        assert.equal(revoked, true);
        assert.equal(handedOff, false);
    }
});

test('Hermes withholds stale details, changed company and replaced leases after asynchronous reads', async () => {
    for (const change of ['process', 'company', 'closed', 'worker', 'lease', 'unchanged']) {
        const { epoch, work, out } = boot();
        const event = {
            event_id: 'fixture', queue_company: 'dar', queue_epoch: epoch, status: 'claimed',
            claimed_by: 'one', locked_until: new Date(123456789)
        };
        let locked = false, delivered = false;
        pool.query = async sql => {
            const q = clean(sql);
            if (/^(BEGIN|SET LOCAL)/.test(q)) return result();
            if (q === 'ROLLBACK') { locked = false; return result(); }
            if (q.startsWith('SELECT *')) {
                if (change === 'process') work.observeQueueWorker(null);
                return result(event);
            }
            assert.match(q, /telegram_queue_open/);
            assert.match(q, /FOR SHARE/);
            locked = true;
            if (change === 'closed') return result();
            const row = { ...event };
            if (change === 'company') row.queue_company = 'event_genix';
            if (change === 'worker') row.claimed_by = 'two';
            if (change === 'lease') row.locked_until = new Date(123456790);
            return result(row);
        };
        const item = await out.findNotificationOutboxEventByEventId(event.event_id, {
            pool, workerEpoch: epoch, deliver() { assert.ok(locked); delivered = true; }
        });
        assert.equal(Boolean(item), change === 'unchanged');
        assert.equal(delivered, change === 'unchanged');
        assert.equal(locked, false);
    }
});

test('the last process check follows the async company grant and precedes transport initiation', async () => {
    for (const stage of ['process', 'company', 'in-flight']) {
        const { epoch, work } = boot();
        let active = false, released = false, started = 0;
        const store = { connect: async () => ({
            async query(sql) {
                if (sql === 'BEGIN') active = true;
                if (sql === 'ROLLBACK') active = false;
            },
            release() { assert.equal(active, false); released = true; }
        }) };
        const startedNow = await work.startQueueHandoff(store, epoch, async () => {
            await Promise.resolve();
            if (stage === 'process') work.observeQueueWorker(null);
            return stage !== 'company';
        }, () => {
            assert.equal(active, true);
            assert.equal(work.telegramQueueEpoch(), epoch);
            started++;
            work.observeQueueWorker(null);
        });
        assert.equal(released, true);
        assert.equal(startedNow, stage === 'in-flight');
        assert.equal(started, Number(stage === 'in-flight'));
    }
});
