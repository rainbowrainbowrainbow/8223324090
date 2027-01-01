'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const {
    bookingFinanceEligibility, buildBookingFinanceRecord,
    syncBookingFinanceInTransaction: sync
} = require('../services/bookingFinanceSync');

const item = { id:'BK-GUARD', date:'2025-01-14', program_name:'Group', status:'confirmed',
    business_context:'event_genix', payment_method:'cash' };
const manual = { id:7, booking_id:item.id, business_context:item.business_context, type:'income',
    amount:1250, date:'2025-01-15', payment_method:'card', description:'Manual correction' };
const logger = { warn() {}, error() {} };
const errorCode = {code:'BOOKING_FINANCE_AMOUNT_INVALID'};

// In-memory SQL client, including the row state after a rollback. No application database.
function ledger(rows=[manual], booking=item) {
    const state = { rows:structuredClone(rows), commands:[], booking:{...booking} };
    const snapshot = () => structuredClone({rows:state.rows,booking:state.booking});
    let initial, point;
    const result = rows => ({rows:structuredClone(rows),rowCount:rows.length});
    const matches = (r,id,business) => r.booking_id===id && r.type==='income'
        && r.certificate_id==null && r.business_context===business;
    const client = { release() {}, async query(text,args=[]) {
        const q = text.trim().replace(/\s+/g,' ');
        state.commands.push([q,args]);
        if (q==='BEGIN') initial=snapshot();
        else if (q==='ROLLBACK') Object.assign(state,initial);
        else if (q==='COMMIT') initial=undefined;
        else if (q.startsWith('SAVEPOINT ')) point=snapshot();
        else if (q.startsWith('ROLLBACK TO SAVEPOINT ')) Object.assign(state,point);
        else if (q.startsWith('RELEASE SAVEPOINT ')) point=undefined;
        else if (q.includes('FROM banquet_group_bookings')) return result([]);
        else if (q.startsWith('SELECT * FROM bookings')) return result([state.booking]);
        else if (q.startsWith('UPDATE bookings SET')) {
            assert.deepEqual(args,['card',item.id,'event_genix']);
            state.booking.payment_method=args[0];
            return result([state.booking]);
        } else if (q.startsWith('SELECT pg_advisory_xact_lock')) return result([{}]);
        else if (q.includes('FROM finance_categories')) return result([{id:17}]);
        else if (q.startsWith('SELECT id, amount')) {
            assert.match(q,/ORDER BY id ASC FOR UPDATE$/);
            return result(state.rows.filter(r=>matches(r,...args)));
        } else if (q.startsWith('DELETE FROM finance_transactions')) {
            const removed=state.rows.filter(r=>r.id===args[0] && matches(r,args[1],args[2]));
            state.rows=state.rows.filter(r=>!removed.includes(r));
            return result(removed);
        } else if (q.startsWith('UPDATE finance_transactions')) {
            const [amount,description,date,method,id,key,scope]=args;
            const row=state.rows.find(r=>r.id===id && matches(r,key,scope));
            if (!row) return result([]);
            Object.assign(row,{amount,description,date,payment_method:method});
            if (state.failUpdate) throw Object.assign(new Error('synthetic fault'),{code:'FIXTURE'});
            return result([row]);
        } else if (q.startsWith('INSERT INTO finance_transactions')) {
            const [business_context,,amount,description,date,payment_method,booking_id]=args;
            const row={id:19,type:'income',business_context,amount,description,date,payment_method,booking_id};
            state.rows.push(row);
            return result([row]);
        } else throw new Error('Unexpected fixture statement: '+q);
        return result([]);
    }};
    return {client,state};
}

test('confirmed missing or malformed values cannot delete, update or create income',async () => {
    for (const optional of [true,false]) {
        for (const values of [{},{price:null,amount:0},{price:undefined,amount:0},{amount:null},
            ...[null,'',' ','\t',false,true,[],[0],{},'0x0','0e0','1e2','-1',-1,'12,90',
                '0.000','0.001','13.00000000000000001',NaN,Infinity,-Infinity].map(price=>({price}))]) {
            const {client,state}=ledger();
            const r=await sync(client,{...item,...values},{previousBooking:{...item,price:1400},optional,logger});
            assert.deepEqual([r.action,r.reason],['skipped','invalid_amount'],JSON.stringify(values));
            assert.deepEqual(state.rows,[manual]);
            assert.deepEqual(state.commands,[]);
        }
    }
});

test('explicit zero still removes only the scoped row, no duplicate deletion on retry',async () => {
    for (const values of [{price:0},{price:'0'},{price:'0.00'},{amount:0}]) {
        const others=[{...manual,id:8,certificate_id:5},{...manual,id:9,business_context:'dar'},
            {...manual,id:10,type:'payment'}];
        const {client,state}=ledger([manual,...others]);
        const r=await sync(client,{...item,...values},{optional:false});
        assert.deepEqual([r.action,r.reason],['deleted','zero_amount']);
        await sync(client,{...item,...values},{optional:false});
        assert.deepEqual(state.rows,others);
        assert.equal(state.commands.filter(([q])=>q.startsWith('DELETE')).length,1);
    }
});

test('status, business and link exclusions retain precedence over missing price',async () => {
    for(const status of ['preliminary','cancelled']) {
        const {client,state}=ledger();
        assert.equal((await sync(client,{...item,status},{optional:false})).action,'deleted');
        assert.equal(state.rows.length,0);
    }
    for(const fields of [{linked_to:'P'},{business_context:'dar'}]) {
        const {client,state}=ledger();
        assert.equal((await sync(client,{...item,...fields,price:0})).action,'skipped');
        assert.deepEqual(state.commands,[]);
    }
});

test('whole UAH and amount alias, int4 boundary and grammar',async () => {
    for(const values of [{amount:13},{price:'13.00'},{price:'13.0'},{price:13}]) {
        assert.equal(buildBookingFinanceRecord({...item,...values}).amount,13);
    }
    assert.equal(buildBookingFinanceRecord({...item,price:'2147483647.00'}).amount,2147483647);
    for(const price of [2147483648,'2147483648.00','9007199254740992','0.49','12.90','2147483647.01']) {
        const {client,state}=ledger();
        await assert.rejects(sync(client,{...item,price},{optional:false}),errorCode);
        assert.deepEqual(state.commands,[]);
        assert.deepEqual(state.rows,[manual]);
    }
    for(const price of ['25068.75','0.49','12.90','9999999999999.99']) {
        assert.throws(()=>buildBookingFinanceRecord({...item,price}),errorCode);
    }
    assert.equal(bookingFinanceEligibility({...item,price:0}).removeExisting,true);
    const {client,state}=ledger();
    const optional=await sync(client,{...item,price:'2147483648'},{logger});
    assert.equal(optional.errorCode,errorCode.code);
    assert.deepEqual(state.commands.map(([q])=>q.split(' ')[0]),['SAVEPOINT','ROLLBACK','RELEASE']);
});

test('compare in kopecks and preserve manual fields without Number coercion',async () => {
    for(const [prior,stored,expected] of [
        [13,'13.00',18],['13.00',13,18],['12.90','12.9',18],['12.90','12.91','12.91'],
        ['12.90',0,0],[null,0,0],[undefined,0,0],[false,0,0],['1e2',100,100],
        [13,'-0.49','-0.49'],['90071992547409.90','90071992547409.91','90071992547409.91']
    ]) {
        const {client,state}=ledger([{...manual,amount:stored}]);
        await sync(client,{...item,price:18,date:'2025-01-20',payment_method:'transfer'},
            {previousBooking:{...item,price:prior},optional:false});
        assert.deepEqual(state.rows,[{...manual,amount:expected}]);
    }
});

test('invalid stored amount cannot be rewritten as zero',async () => {
    for (const amount of [null,'',false,'13.001']) {
        const {client,state}=ledger([{...manual,amount}]);
        await assert.rejects(sync(client,{...item,price:14},{previousBooking:{...item,price:13},optional:false}),errorCode);
        assert.equal(state.commands.some(([q])=>q.startsWith('UPDATE')),false);
        assert.deepEqual(state.rows,[{...manual,amount}]);
    }
});

test('optional savepoint, strict caller rollback and retry restore the intended row',async () => {
    for (const optional of [true,false]) {
        const {client,state}=ledger();
        const opts={optional,previousBooking:{...item,price:1250},logger};
        state.failUpdate=true;
        await client.query('BEGIN');
        const request=sync(client,{...item,price:1400},opts);
        if (optional) {
            assert.equal((await request).reason,'optional_finance_failed');
            await client.query('COMMIT');
        } else {
            await assert.rejects(request,{code:'FIXTURE'});
            await client.query('ROLLBACK');
        }
        assert.deepEqual(state.rows,[manual]);
        state.failUpdate=false;
        await sync(client,{...item,price:1400},opts);
        assert.deepEqual(state.rows,[{...manual,amount:1400}]);
    }
});

test('a price with a stored rounding rule is never saved without its income row',async () => {
    const exact={...item,price:88.38,extra_data:{promotion:{source:'code',roundingPolicy:'net-half-up-v1'}}};
    const {client,state}=ledger([{...manual,amount:91}]);
    state.failUpdate=true;
    await assert.rejects(sync(client,exact,{previousBooking:{...exact,price:91},optional:true,logger}),{code:'FIXTURE'});
    const cancelled=ledger([manual,{...manual,id:8}]);
    await assert.rejects(sync(cancelled.client,{...exact,status:'cancelled'},{optional:true,logger}),
        {code:'BOOKING_FINANCE_DUPLICATE_ROWS'});
    for(const {commands} of [state,cancelled.state]) assert.ok(!commands.some(([q])=>q.includes('SAVEPOINT')));
});

test('lost response retry, lock identity, independent booking and duplicate guard',async () => {
    const {client,state}=ledger([]);
    const input={...item,price:19};
    await sync(client,input,{optional:false});
    await sync(client,input,{optional:false});
    assert.equal(state.rows.length,1);
    assert.equal(state.commands.filter(([q])=>q.startsWith('INSERT')).length,1);
    const lockKeys=state.commands.filter(([q])=>q.includes('advisory')).map(([,args])=>args[0]);
    assert.deepEqual(lockKeys,['booking-finance:event_genix:BK-GUARD','booking-finance:event_genix:BK-GUARD']);
    await sync(client,{...input,id:'BK-SECOND'},{optional:false});
    assert.equal(state.rows.length,2);
    state.rows.push({...manual});
    await assert.rejects(sync(client,input,{optional:false}),{code:'BOOKING_FINANCE_DUPLICATE_ROWS'});
    assert.equal(state.rows.length,3);
});

// Mount the unmodified handler with its real finance decisions and synthetic infrastructure.
// The price comes from the locked booking row, never from this PATCH request.
async function viaPaymentMethod(t,price) {
    const {state,client}=ledger([manual],{...item,price});
    const source=fs.readFileSync(path.join(__dirname,'../routes/bookings.js'),'utf8');
    const block=name=>{
        const start=source.search(new RegExp('^(?:async )?function '+name+'\\(','m'));
        assert.ok(start>=0,name);
        return source.slice(start,source.indexOf('\n}',start)+2);
    };
    const start=source.indexOf("router.patch('/:id/payment'");
    assert.ok(start>0);
    const handler=source.slice(start,source.indexOf('\n});',start)+4);
    const router=express.Router();
    const dependencies={router,pool:{connect:async()=>client},DEFAULT_TIMELINE_CONTEXT:'event_genix',
        requireAction:()=> (req,res,next)=>{req.user={username:'synthetic'};next();},
        validateId:id=>id===item.id,timelineContextFromRequest:()=>item.business_context,
        requireTimelineContext:()=>true,requireTimelineAction:()=>true,canEditBooking:()=>true,
        disposableQaMarkerFrom:()=>null,readAdmissionTicketSnapshot:()=>null,
        syncBookingFinanceInTransaction:sync,mapBookingRowWithVersion:x=>x,log:logger};
    const helpers=['bookingContextColumnSql','bookingContextSql','isMissingBanquetSchemaError',
        'getScopedBookingById','getBanquetMembershipForDelete','parkSideEffectsAllowedForContext',
        'hasTrustedQaBookingMarker','bookingRequiresStrictFinanceSync','financeFollowsBooking'];
    Function(...Object.keys(dependencies),helpers.map(block).join('\n')+'\n'+handler)(...Object.values(dependencies));
    const app=express();
    app.use(express.json());
    app.use('/api/bookings',router);
    const server=await new Promise(resolve=>{
        const local=app.listen(0,'127.0.0.1',()=>resolve(local));
    });
    t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeIdleConnections();}));
    const url='http://127.0.0.1:'+server.address().port+'/api/bookings/'+item.id+'/payment';
    for(let i=0;i<2;i++) {
        const response=await fetch(url,{method:'PATCH',headers:{'content-type':'application/json'},
            body:JSON.stringify({payment_method:'card'})});
        assert.equal(response.status,200);
        assert.equal((await response.json()).booking.payment_method,'card');
    }
    const deletes=state.commands.filter(([q])=>q.startsWith('DELETE FROM finance_transactions')).length;
    const commits=state.commands.filter(([q])=>q==='COMMIT').length;
    t.diagnostic(JSON.stringify({storedPrice:price,commits,deletes,remaining:state.rows.length}));
    assert.equal(commits,2);
    return {deletes,rows:state.rows};
}

test('HTTP PATCH method only, nullable price in RETURNING row cannot erase income',async t=>{
    const result=await viaPaymentMethod(t,null);
    assert.deepEqual(result,{deletes:0,rows:[manual]});
});

test('HTTP PATCH with stored explicit zero keeps the existing scoped cleanup',async t=>{
    const result=await viaPaymentMethod(t,0);
    assert.deepEqual(result,{deletes:1,rows:[]});
});

test('two concurrent intents with a simulated transaction lock cannot turn an omission into removal',async () => {
    const {client,state}=ledger([]);
    const queues=new Map();
    async function transaction(values) {
        let unlock;
        const session={async query(sql,args) {
            if (sql.includes('pg_advisory_xact_lock')) {
                const wait=queues.get(args[0]) || Promise.resolve();
                queues.set(args[0],new Promise(resolve=>{unlock=resolve;}));
                await wait;
            }
            return client.query(sql,args);
        }};
        try { return await sync(session,{...item,...values},{optional:false}); }
        finally { if (unlock) unlock(); }
    }
    const first=await Promise.all([transaction({price:19}),transaction({price:19})]);
    assert.deepEqual(first.map(x=>x.action),['inserted','updated']);
    await Promise.all([transaction({price:20}),transaction({}),transaction({id:'BK-SECOND',price:7})]);
    assert.equal(queues.size,2);
    assert.deepEqual(state.rows.map(x=>[x.booking_id,x.amount]),[[item.id,20],['BK-SECOND',7]]);
    assert.ok(!state.commands.some(([q])=>q.startsWith('DELETE')));
});

test('no inherited amount can authorize cleanup and strict handling cannot coerce missing input',()=>{
    assert.equal(bookingFinanceEligibility(null).reason,'invalid_amount');
    const inherited=Object.assign(Object.create({amount:0}),item);
    assert.equal(bookingFinanceEligibility(inherited).reason,'invalid_amount');
    assert.equal(buildBookingFinanceRecord({...item,price:null,amount:0}),null);
});
