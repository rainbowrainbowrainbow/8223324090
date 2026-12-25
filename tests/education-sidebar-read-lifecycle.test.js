'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../js/components/sidebar.js'), 'utf8');
function deferred() { let resolve, reject; const promise = new Promise((a,b) => {resolve=a;reject=b;}); return {promise,resolve,reject}; }
function fixture(kind, { timelineAccess = true } = {}) {
    const reads=[],writes=[],timers=[],warnings=[];
    let scope='dar/operator-a/session-1',exiting=false;
    const widget={hidden:false,classList:{toggle:()=>writes.push('class')},getAttribute:()=>null,setAttribute:()=>{}};
    const values=new Map();
    const document={hidden:false,body:{classList:{contains:()=>exiting}},getElementById(id){
        if(id==='focusChipTasks')return widget;
        if(!values.has(id))values.set(id,{set textContent(value){writes.push({id,value});}});
        return values.get(id);
    }};
    const state={taskWidgetSeq:0,taskWidgetLoaded:false,operationalPolls:new Map(),timelineSummaryRequestSeq:0,timelineSummaryPromises:new Map(),timelineSummaryCache:new Map()};
    const context=vm.createContext({document,_state:state,_commandState:{},window:{location:{pathname:'/'},CrmBusinessContext:{apiUrl:url=>url}},localStorage:{getItem:()=> 'synthetic'},
        fetch:(url,options)=>{const read=deferred();reads.push({url,options,...read});return read.promise;},
        _isAuthenticatedSidebarRuntimeReady:()=>true,_sidebarRequestScopeKey:()=>scope,
        hasAccess:({href})=>href==='/' && timelineAccess,
        _sidebarNormalizeTimelineMode:mode=>mode,_sidebarTimelineBuildSummary:record=>record,
        _sidebarTimelineSummaryCacheKey:()=> scope,SIDEBAR_TIMELINE_SUMMARY_CACHE_TTL:60000,SIDEBAR_OPERATIONAL_POLL_MS:300000,
        _setSidebarTimelineSummary:record=>{writes.push(record);return record;},_sidebarTimelineSummaryModeUrl:()=>'/api/bookings/2026-10-03',_sidebarAuthHeaders:()=>({}),_sidebarTimelineCountBookings:rows=>rows.length,
        _canSeeSidebarTaskSurface:()=>true,_ensureTaskEntryScope:()=>{},_syncTaskEntryAnchors:()=>{},_taskEntryHref:href=>href,_taskEntryScope:()=>'manager',getAuthHeaders:()=>({}),_coalesceSidebarRequest:(_kind,_url,request)=>request(),
        _getCurrentSidebarUser:()=>({id:1,username:'synthetic'}),_sidebarTaskQuickCountsFromCabinet:cabinet=>({open:cabinet.open,overdue:0}),
        _sidebarKyivToday:()=> '2026-10-03',_isSidebarTaskOpen:()=>true,_sidebarScopedApiUrl:url=>url,_toSidebarCounterValue:Number,_formatTaskWidgetCount:String,
        _setCommandDescription:()=>writes.push('description'),_setFocusChipOperationalState:()=>writes.push('operational'),_syncFocusDeckAccess:()=>{},
        setTimeout:()=>{timers.push('timer');return 1;},clearTimeout:()=>{},console:{warn:(...args)=>warnings.push(args)},Date,Map,Number,Set,Promise});
    const start=source.indexOf(kind==='summary'?'    async function _fetchSidebarTimelineSummaryMode(':'    async function _readSidebarTaskCounts(');
    const end=source.indexOf(kind==='summary'?'    async function _fetchSidebarTimelineSummary(':'    async function _refreshFunnelWidget(',start);
    assert.ok(start>=0&&end>start);
    if(kind==='tasks'){
        const pollStart=source.indexOf('    function _cancelOperationalPoll(');
        const pollEnd=source.indexOf('    function _resumeOperationalPolls(',pollStart);
        assert.ok(pollStart>=0&&pollEnd>pollStart);
        vm.runInContext(source.slice(pollStart,pollEnd),context);
    }
    vm.runInContext(source.slice(start,end),context);
    return {context,state,document,reads,writes,timers,warnings,setScope:value=>{scope=value;},exit:()=>{exiting=true;},
        start:(options)=>kind==='summary'?context._fetchSidebarTimelineSummaryMode({date:'2026-10-03',businessContext:'dar'},'rooms',options):context._refreshTaskMiniWidget(),
        answer:(index,value)=>reads[index].resolve({ok:true,json:async()=>value})};
}
async function reachFallback(f) {
    const pending=f.start();assert.equal(f.reads[0].options.keepalive,true);
    assert.equal(f.reads[0].url,'/api/tasks/my-counters');
    f.answer(0,null);
    for(let i=0;i<8&&!f.reads[1];i++)await Promise.resolve();
    assert.ok(f.reads[1],'Actual task fallback reached');assert.equal(f.reads[1].url,'/api/tasks/my-cabinet');assert.equal(f.reads[1].options.keepalive,true);
    return {pending};
}
test('sidebar does not request timeline summaries without timeline access', async () => {
    const f = fixture('summary', { timelineAccess: false });
    assert.equal(await f.start(), null);
    assert.equal(f.reads.length, 0);
    assert.equal(f.writes.length, 0);
});

test('sidebar summary optional GET survives navigation and completes current state',async()=>{
    const f=fixture('summary'),pending=f.start();assert.equal(f.reads[0].options.keepalive,true);f.answer(0,[{}]);await pending;
    assert.equal(f.writes.at(-1).status,'ready');assert.equal(f.writes.at(-1).count,1);assert.equal(f.state.timelineSummaryPromises.size,0);
});
test('equivalent sidebar reads share one request and the newest caller can paint it', async () => {
    const f = fixture('summary');
    const first = f.start();
    const second = f.start();
    assert.equal(f.reads.length, 1);
    f.answer(0, [{}]);
    assert.equal(await first, null);
    assert.equal((await second).count, 1);
});

test('sidebar reads can retry after failure and a forced refresh supersedes a stale response', async () => {
    const f = fixture('summary');
    const initial = f.start();
    f.reads[0].reject(new Error('controlled failure'));
    assert.equal((await initial).status, 'error');
    const retry = f.start();
    const refreshed = f.start({ force: true });
    assert.equal(f.reads.length, 3);
    f.answer(2, [{}, {}]);
    f.answer(1, [{}]);
    assert.equal((await refreshed).count, 2);
    assert.equal(await retry, null);
});

for(const transition of ['business','operator','session','unload']){
    test(`sidebar optional summaries ignore ${transition} completion`,async()=>{
        const f=fixture('summary'),pending=f.start(),initial=f.writes.length;
        if(transition==='hidden')f.document.hidden=true;else if(transition==='unload')f.exit();else f.setScope(transition);
        f.answer(0,[{}]);assert.equal(await pending,null);assert.equal(f.writes.length,initial);assert.equal(f.state.timelineSummaryPromises.size,0);
    });
    test(`sidebar task fallback ignores ${transition} completion and does not restart timer`,async()=>{
        const f=fixture('tasks'),{pending}=await reachFallback(f);
        if(transition==='hidden')f.document.hidden=true;else if(transition==='unload')f.exit();else f.setScope(transition);
        f.answer(1,{success:true,open:1});await pending;assert.equal(f.writes.length,0);assert.equal(f.timers.length,0);
    });
}
test('sidebar ignores a summary response when the page has been torn down', async () => {
    const f = fixture('summary');
    const pending = f.start();
    const initial = f.writes.length;
    f.context.document = undefined;
    f.answer(0, [{}]);
    assert.equal(await pending, null);
    assert.equal(f.writes.length, initial);
});

test('sidebar stale failed summary neither warns nor renders an error for a new scope',async()=>{
    const f=fixture('summary'),pending=f.start(),initial=f.writes.length;f.setScope('other-business');f.reads[0].reject(new Error('controlled failure'));
    assert.equal(await pending,null);assert.equal(f.warnings.length,0);assert.equal(f.writes.length,initial);
});

test('sidebar refreshes timeline counts once for each turn of authenticated business updates', async () => {
    const listenerStart = source.indexOf("    window.addEventListener('crm:authenticated-runtime-ready'");
    const listenerEnd = source.indexOf("    window.addEventListener('timeline:view-changed'", listenerStart);
    const renderStart = source.indexOf('        if (options.refreshOperational !== false)');
    const renderEnd = source.indexOf('\n    }\n', renderStart);
    const queueStart = source.indexOf('    function _queueSidebarTimelineScopeRefresh(');
    const queueEnd = source.indexOf('    function _handleTimelineSummaryChanged(', queueStart);
    assert.ok(listenerStart >= 0 && listenerEnd > listenerStart && renderStart >= 0 && renderEnd > renderStart);
    assert.ok(queueStart >= 0 && queueEnd > queueStart);
    const listeners = new Map();
    const refreshes = [];
    let scope = 'event_genix';
    const sandbox = vm.createContext({
        window: { addEventListener: (event, handler) => listeners.set(event, handler) },
        document: { querySelector: () => ({ id: 'sidebarLinks' }) },
        _state: { businessSwitching: true },
        queueMicrotask,
        initUserCard() {},
        _ensureSidebarBusinessProfile() {},
        _notifyGlobalTaskTimerShellChanged() {},
        _refreshSidebarOperationalWidgets() {},
        _refreshSidebarTimelineSummary: options => refreshes.push({ ...options, scope }),
        render(_selector, options = {}) {
            sandbox.options = options;
            vm.runInContext(source.slice(renderStart, renderEnd), sandbox);
        }
    });
    vm.runInContext(source.slice(queueStart, queueEnd), sandbox);
    vm.runInContext(source.slice(listenerStart, listenerEnd), sandbox);
    listeners.get('crm:authenticated-runtime-ready')();
    scope = 'dar';
    listeners.get('crmBusinessContextHydrated')();
    assert.deepEqual(refreshes, []);
    await Promise.resolve();
    assert.deepEqual(refreshes, [{ scope: 'dar' }]);
    assert.equal(sandbox._state.businessSwitching, false);

    scope = 'event_genix';
    listeners.get('crmBusinessContextChanged')();
    listeners.get('crmBusinessProfileChanged')();
    await Promise.resolve();
    assert.deepEqual(refreshes.slice(1), [{ scope: 'event_genix' }]);

    listeners.get('crmBusinessProfileChanged')();
    await Promise.resolve();
    assert.deepEqual(refreshes.slice(2), [{ scope: 'event_genix' }]);
});
test('sidebar current task fallback retains normal counts and refresh timer',async()=>{
    const f=fixture('tasks'),{pending}=await reachFallback(f);f.answer(1,{success:true,open:1});await pending;
    assert.ok(f.writes.length>0);assert.equal(f.context._commandState.tasksActive,1);assert.equal(f.timers.length,1);
});

test('the light counters answer alone, without the cabinet or the task list',async()=>{
    const f=fixture('tasks'),pending=f.start();f.answer(0,{success:true,counters:{open:7,overdue:2}});await pending;
    assert.equal(f.reads.length,1);
    assert.equal(f.context._commandState.tasksActive,7);assert.equal(f.context._commandState.tasksOverdue,2);
    assert.deepEqual(f.writes.filter(item=>item.id).map(item=>[item.id,item.value]),[['focusChipTasksValue','7'],['focusChipOverdueValue','2']]);
    assert.equal(f.timers.length,1);
});
test('no false zero is painted when both task sources fail',async()=>{
    const f=fixture('tasks'),{pending}=await reachFallback(f);f.answer(1,null);await pending;
    assert.equal(f.reads.length,2);assert.equal(f.writes.length,0);assert.equal(f.timers.length,1);
});

test('current summary completes in a background tab without retaining loading',async()=>{
 const f=fixture('summary'),pending=f.start();f.document.hidden=true;f.answer(0,[{}]);await pending;assert.equal(f.writes.at(-1).status,'ready');
});
test('current task counts complete in a background tab and retain polling',async()=>{
 const f=fixture('tasks'),{pending}=await reachFallback(f);f.document.hidden=true;f.answer(1,{success:true,open:1});await pending;assert.equal(f.context._commandState.tasksActive,1);assert.equal(f.timers.length,1);
});
test('failed optional task read after unload does not restart its timer',async()=>{
 const f=fixture('tasks'),pending=f.start();f.exit();f.reads[0].reject(new Error('controlled late failure'));await pending;assert.equal(f.writes.length,0);assert.equal(f.timers.length,0);
});
