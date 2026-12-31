'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM, VirtualConsole } = require('jsdom');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const plain = x => JSON.parse(JSON.stringify(x));
const totals = { completed: 8, closed: 0, lost: 3 };

function board(t, query, oldServer = false, realRender = false) {
    const dom = new JSDOM(read('leads.html').replace(/<script\b[\s\S]*?<\/script>/gi, ''), {
        runScripts: 'outside-only', url: 'https://crm.test/sales-funnel?' + query, virtualConsole: new VirtualConsole()
    });
    t.after(() => dom.window.close());
    const { window } = dom;
    const run = src => vm.runInContext(src, dom.getInternalVMContext());
    let start;
    const add = window.document.addEventListener.bind(window.document);
    window.document.addEventListener = (type, fn, opts) => {
        if (type === 'DOMContentLoaded') start = fn;
        else add(type, fn, opts);
    };
    const calls = [];
    window.canAccess = () => true;
    window.AppState = { currentUser: { id: 48, username: 'fixture' } };
    window.getAuthHeaders = () => ({});
    window.apiFetchWithAuthRetry = async url => {
        const u = new URL(url, window.location.origin);
        calls.push(u);
        const q = u.searchParams;
        const stage = q.get('pipeline_stage') || 'new';
        const total = totals[stage] ?? (realRender ? 1 : 400);
        const limit = +q.get('limit'), offset = +q.get('offset');
        const leads = Array.from({ length: Math.min(total, limit) }, (_, i) =>
            ({ id: calls.length * 1000 + i, pipeline_stage: stage, client_name: 'Fixture' }));
        const data = !oldServer && q.get('summary') === 'finished' ? { success: true, finishedCounts: totals }
            : { success: true, users: [], leads, pagination: { total, offset, nextOffset: offset + limit, hasMore: offset + limit < total } };
        return { ok: true, json: async () => data };
    };
    run(read('js/lead-dictionary.js'));
    run(read('js/leads-page.js'));
    run('resolveLeadAuthenticatedUser = async () => AppState.currentUser;');
    if (!realRender) run('renderKanban = renderTable = () => {};');
    return { run, calls, dom, start };
}

test('direct views only request the summary for a collapsed Kanban', async t => {
    for (const [query, expected, rows] of [
        ['view=kanban', 9, 600], ['view=table', 3, 100], ['view=kanban&archived=1', 3, 100],
        ['view=kanban&lifecycle=active', 8, 600], ['view=kanban&attention=stale_contact_48h', 8, 600],
        ['view=kanban&pipeline_stage=lost', 3, 3], ['view=kanban&lifecycle=finished', 5, 11]
    ]) {
        const h = board(t, query);
        await h.start();
        const n = h.calls.length;
        console.log('COUNTER', query, n, h.run('leadsData.length'));
        assert.equal(h.run('leadsData.length'), rows);
        assert.equal(n, expected, query);
        assert.equal(h.calls.filter(u => u.searchParams.has('summary')).length, expected === 9 ? 1 : 0);
        if (expected === 9) {
            assert.deepEqual(plain(h.run('leadFinishedCounts')), totals);
            assert.match(h.run('renderKanbanFinishedGroupColumn()'), /class="kanban-count">11</);
            h.calls.length = 0;
            await h.run('leadsData = [].concat(leadsData, leadsData, leadsData); loadLeads({preservePosition: true})');
            console.log('COUNTER preserve', h.calls.length, h.run('leadsData.length'));
            assert.equal(h.calls.length, 20);
            assert.equal(h.run('leadsData.length'), 1800);
            h.calls.length = 0;
            await h.run('leadFinishedExpanded = true; loadLeads()');
            assert.equal(h.calls.length, 10);
            assert.equal(h.run('leadsData.length'), 611);
        }
        h.dom.window.close();
    }
});

test('legacy list only fallback, explicit stages supersede status and errors stay visible', async t => {
    const h = board(t, 'view=kanban', true);
    const res = await h.run("fetchKanbanFinishedCounts(new URLSearchParams('search=x&event_date=2099-01-01&assigned_to=48&return_later=1&exclude_test=1&status=contact'))");
    assert.deepEqual(plain(res), totals);
    assert.equal(h.calls.length, 4);
    const q = h.calls[0].searchParams;
    assert.equal(q.get('lifecycle'), 'finished');
    assert.equal(q.has('status'), false);
    for (const u of h.calls) {
        for (const k of ['search', 'event_date', 'assigned_to', 'return_later', 'exclude_test']) {
            assert.ok(q.get(k));
            assert.equal(u.searchParams.get(k), q.get(k));
        }
    }
    for (const response of [{ok: false, status: 403}, {ok: true, json: async () => ({success:true, finishedCounts:{lost:1}})}]) {
        let requests = 0;
        h.dom.window.apiFetchWithAuthRetry = async () => { requests++; return response; };
        await assert.rejects(h.run('fetchKanbanFinishedCounts(new URLSearchParams())'));
        assert.equal(requests, 1);
    }
});

test('a late aggregate cannot overwrite the new board', async t => {
    const h = board(t, 'view=kanban');
    const old = h.dom.window.apiFetchWithAuthRetry;
    let release;
    h.dom.window.apiFetchWithAuthRetry = url => url.includes('summary=') ?
        new Promise(resolve => { release = resolve; }) : old(url);
    h.run('applyLeadQueryParams()');
    const late = h.run('loadLeads()');
    h.dom.window.apiFetchWithAuthRetry = old;
    await h.run("currentPipelineStage = 'lost'; loadLeads()");
    release({ok:true, json:async () => ({success:true, finishedCounts:totals})});
    await late;
    assert.deepEqual(plain(h.run('leadFinishedCounts')), {});
    assert.deepEqual(plain(h.run('Object.keys(leadKanbanPagination)')), ['lost']);
});

// Capture the actual read handler and SQL builder without loading Express, auth, providers or pg.
test('summary keeps the list scope and all predicates, including archived-only and multi-business', async () => {
    const src = read('routes/leads.js');
    const customer = read('services/customerSearchQuery.js');
    function section(a, b, text = src) {
        const start = text.indexOf(a), end = text.indexOf(b, start + 1);
        assert.ok(start >= 0 && end > start, a);
        return text.slice(start, end);
    }
    assert.ok(src.indexOf('router.use(authenticateToken)') > 0);
    assert.match(section('router.use(authenticateToken)', "router.get('/', shapeRevenueResponse"), /requirePageCapability\('\/sales-funnel'/);
    let handle;
    const calls = [];
    const context = vm.createContext({
        ...require('../services/leadBoardFilters'), ...require('../services/businessContext'),
        ...require('../services/recordArchive'), ...require('../services/phone'),
        router: { get: (name, middleware, fn) => { handle = fn; } }, shapeRevenueResponse() {},
        log: {error(...args) { throw args.at(-1); }},
        pool: {query: async (sql, params) => {
            calls.push({sql, params:plain(params)});
            return {rows:[{pipeline_stage:'completed',total:8},{pipeline_stage:'lost',total:3}]};
        }}
    });
    vm.runInContext([
        section('function customerPhoneSearchSql', 'function buildCustomerSearchQuery', customer),
        section('const STAGE_TO_STATUS =', 'const NON_SALES_LEAD_TYPES'),
        section('function ensureBusinessScope(', 'function bearerTokenFromHeader('),
        section('function cleanText(', 'function firstClean('),
        section('const LEAD_UNRATED_FILTER', 'function leadTypeWorkflowRule'),
        section('function buildLeadListFilters(', 'function leadListOrderSql('),
        section("router.get('/', shapeRevenueResponse", '// GET /api/leads/hot')
    ].join('\n'), context);
    const user = {id:48, role:'manager', business_contexts:['event_genix','dar'], default_business_context:'event_genix'};
    async function get(params) {
        const req = {query: {summary:'finished', lifecycle:'finished', ...params}, headers:{}, user};
        const res = {code:200,status(c){this.code=c;return this;},json(data){this.body=plain(data);}};
        calls.length = 0;
        await handle(req,res);
        return res;
    }
    for (const params of [{}, {archived:'only', lead_type:'unrated', source:'site', assigned_to:'48'},
        {businessContext:'dar', search:'Test 12345', return_later:'1', exclude_test:'1', event_date:'2099-01-01'},
        {businessScope:'all',lead_type:'quality'}, {businessScope:'multi',businessContexts:'event_genix,dar'}]) {
        const res = await get(params);
        assert.equal(res.code,200,JSON.stringify(res.body));
        assert.deepEqual(res.body,{success:true,finishedCounts:totals});
        assert.equal(calls.length,1);
        const { sql,params:values } = calls[0];
        assert.match(sql,/GROUP BY l.pipeline_stage/);
        assert.doesNotMatch(sql,/LATERAL|LIMIT |OFFSET |SELECT l\.\*/);
        const scope = context.resolveBusinessScope({user, headers:{},query:params});
        for (const stage of Object.keys(totals)) {
            const old = context.buildLeadListFilters({...params,pipeline_stage:stage},scope);
            const binds = plain(old.params);
            const pos = binds.indexOf(stage);
            assert.ok(pos >= 0);
            assert.ok(values.some(x => Array.isArray(x) && x.join() === 'completed,closed,lost'));
            const terms = sql.slice(sql.indexOf('WHERE '),sql.indexOf('GROUP BY l.pipeline_stage')).trim();
            // Compare predicates with bound values, independent of placeholder numbering and order.
            const canonical = (where, args) => where.replace(/\$(\d+)/g, (_,i)=>JSON.stringify(args[i-1]))
                .split(' AND ').filter(s => !s.includes("COALESCE(l.pipeline_stage, 'new')")).sort();
            assert.deepEqual(canonical(terms,values),canonical(old.where,binds));
        }
    }
    for (const [query,code] of [[{businessContext:'maysternya_doli'},403],[{lead_type:'invalid'},400],
        [{assigned_to:'invalid'},400],[{lifecycle:'active'},400],[{attention:'stale_contact_48h'},400]]) {
        assert.equal((await get(query)).code,code);
        assert.equal(calls.length,0);
    }
});

test('stats combines matching groups, keeps period, test, business and signal filters', async () => {
    const src = read('routes/leads.js');
    const section = (a,b) => {
        const start = src.indexOf(a), end = src.indexOf(b, start+1);
        assert.ok(start >= 0 && end > start,a);
        return src.slice(start,end);
    };
    const calls = [];
    let stats, empty = false;
    const context = vm.createContext({
        ...require('../services/leadBoardFilters'), ...require('../services/businessContext'),
        ...require('../services/recordArchive'), log: {error(...args){throw args.at(-1);}},
        router: { get: (name,fn) => { stats = fn; } },
        pool: {query: async (sql, args) => {
            calls.push({sql, args:plain(args)});
            if (empty) return {rows:[]};
            if (sql.includes(' AS created')) return {rows:[{created:9,booked:3}]};
            if (sql.includes(' AS due')) return {rows:[{total:4,due:2}]};
            if (sql.includes(' AS lead_type')) return {rows:[
                {lead_type:'quality',count:'3',unrated_open:'1'}, {lead_type:'spam',count:'2',unrated_open:'0'}]};
            const field = sql.includes(' AS status') ? 'status' : 'pipeline_stage';
            const rows = ['new','completed','lost'].map((name,i) =>
                ({[field]:name,count:['3','1','1'][i],sales_count:['2','1','0'][i]}));
            if (sql.includes("AND COALESCE(lead_type, 'quality') = 'quality' GROUP BY")) {
                return {rows:rows.filter(r=>+r.sales_count).map(r=>({[field]:r[field],count:r.sales_count}))};
            }
            return {rows};
        }}
    });
    vm.runInContext([
        section('const STAGE_TO_STATUS =', 'const LEAD_TYPE_WORKFLOW'),
        section('const LEAD_STATUS_FROM_STAGE_SQL', 'const LEAD_EVENT_PREFERENCE_JSON_SQL'),
        section('function emptyStatusStats()', 'const OPTIONAL_WORKSPACE_ERROR_CODES'),
        section('function ensureBusinessScope(', 'function bearerTokenFromHeader('),
        section('function todayKyivDateString(', 'const COLLABORATION_TASK_PRIORITIES'),
        section('const LEAD_OPEN_STAGES_SQL =', 'function parseLeadNextActionPatch'),
        section('async function fetchLeadBoardSignals(', '// GET /api/leads/path'),
        section("router.get('/stats',", '// POST /api/leads/bulk')
    ].join('\n'),context);
    const user = {id:48,role:'manager',business_contexts:['event_genix','dar'],default_business_context:'event_genix'};
    const legacy = src.includes('const salesStageScopeSql =');
    assert.equal(legacy,false);
    const results = [];
    for (const period of ['today','week','month','all']) {
        for (const exclude of [true,false]) {
            calls.length=0;
            const query = {period,exclude_test:exclude?'1':'0',businessScope:'multi',businessContexts:'event_genix,dar'};
            let data;
            await stats({user,query,headers:{}},{json(x){data=plain(x);}});
            assert.equal(calls.length, legacy?7:5);
            const groups = calls.slice(0,-2);
            const sales = groups.filter(c => c.sql.includes("COALESCE(lead_type, 'quality') = 'quality'"));
            assert.equal(sales.length,2);
            if (!legacy) for (const {sql} of sales) {
                assert.ok(sql.includes("COUNT(*) FILTER (WHERE COALESCE(lead_type, 'quality') = 'quality') AS sales_count"));
            }
            for (const {sql,args} of groups) {
                assert.deepEqual(args,groups[0].args);
                assert.ok(JSON.stringify(args).includes('dar'));
                assert.match(sql,/archived_at IS NULL/);
                assert.equal(sql.includes('CURRENT_DATE'),period!=='all');
            }
            for (const {sql} of calls) assert.equal(sql.includes('source_channel'),exclude);
            assert.equal(data.allTotal,empty?0:5);
            assert.equal(data.salesTotal,empty?0:3);
            assert.equal(data.salesOpenTotal,empty?0:2);
            assert.equal(data.unratedOpenTotal,empty?0:1);
            assert.equal(data.salesStageStats.lost,0);
            assert.equal(data.allStageStats.lost,empty?0:1);
            assert.equal(data.conversion30d.booked,empty?0:3);
            assert.equal(data.returnLater.due,empty?0:2);
            results.push(data);
            empty = !empty;
        }
    }
    console.log('COUNTER stats',calls.length,results.length,
        require('node:crypto').createHash('sha256').update(JSON.stringify(results)).digest('hex'));
});

test('clicking the finished group expands all three stages and collapses back', async t => {
    const h = board(t,'view=kanban',false,true);
    await h.start();
    const doc = h.dom.window.document;
    const toggle = () => doc.querySelector('#kanbanView [data-kanban-finished-toggle]');
    const counts = () => Array.from(doc.querySelectorAll('.kanban-finished-counts strong'),n=>+n.textContent);
    assert.deepEqual(counts(),[8,0,3]);
    for (const [expanded,expected] of [[true,10],[false,8]]) {
        h.calls.length = 0;
        toggle().click();
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(h.calls.length,expected);
        assert.equal(toggle().getAttribute('aria-expanded'),String(expanded));
        assert.deepEqual(counts(),expanded?[]:[8,0,3]);
        assert.equal(doc.querySelectorAll('#kanbanView .kanban-column').length,expanded?9:7);
    }
});
