'use strict';

// Card 13: the leads board tells the truth about search, counters and bulk actions.
// Synthetic data only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

function board(t) {
    const dom = new JSDOM(read('leads.html').replace(/<script\b[\s\S]*?<\/script>/gi, ''), {
        runScripts: 'outside-only', url: 'https://crm.test/sales-funnel', virtualConsole: new VirtualConsole()
    });
    t.after(() => dom.window.close());
    const { window } = dom;
    const context = dom.getInternalVMContext();
    const notices = [];
    const add = window.document.addEventListener.bind(window.document);
    window.document.addEventListener = (type, listener, options) => {
        if (type !== 'DOMContentLoaded') add(type, listener, options);
    };
    window.canAccess = () => true;
    window.showNotification = (...args) => notices.push(args);
    vm.runInContext(read('js/lead-dictionary.js'), context);
    vm.runInContext(read('js/leads-page.js'), context, { filename: 'js/leads-page.js' });
    window.document.addEventListener = add;
    vm.runInContext('loadLeads = async () => {}; loadStats = async () => {}; guardLeadWrite = () => true;', context);
    return { window, document: window.document, notices, run: code => vm.runInContext(code, context) };
}

test('a search covers every queue and stage of the table, and the filter line says so (П7-18)', t => {
    const h = board(t);
    h.run("currentView = 'table'; currentLeadQueue = 'active'; currentTypeFilter = 'quality'; currentPipelineStage = '';");
    assert.equal(h.run('leadListParams().get("lead_type")'), 'quality');
    h.document.getElementById('leadsSearch').value = 'Тест';
    const params = h.run('leadListParams()');
    assert.equal(params.get('search'), 'Тест');
    assert.equal(params.get('lead_type'), null);
    assert.equal(h.run('shouldScopeQueueToOpenStages(false)'), false);
    assert.ok(JSON.stringify(plain(h.run('getLeadFilterSummary()'))).includes('у всіх чергах'));
    // The empty result names the whole search, not one queue.
    assert.match(h.run('leadEmptyHtml()'), /у жодній черзі нічого немає/);
});

test('the archive keeps the stage and date filters (П7-22)', t => {
    const h = board(t);
    h.run("currentLeadArchived = true; currentPipelineStage = 'lost'; currentDateFilter = '2099-05-10';");
    const params = h.run('leadListParams()');
    assert.equal(params.get('pipeline_stage'), 'lost');
    assert.equal(params.get('event_date'), '2099-05-10');
});

test('reset also returns the default sorting (П7-30)', t => {
    const h = board(t);
    h.run("currentLeadSort = 'something-else'; resetLeadFilters();");
    assert.equal(h.run('currentLeadSort === DEFAULT_LEAD_SORT'), true);
});

test('queue counters show a dash when the statistics did not load (Т7-36)', t => {
    const h = board(t);
    assert.equal(h.run("leadQueueCount('active', null)"), '—');
    assert.equal(h.run("leadQueueCount('active', { active: 7 })"), 7);
});

test('a failed count of finished leads is shown as a failure, not zero (П7-29)', t => {
    const h = board(t);
    h.run('leadFinishedCounts = {}; leadFinishedCountsFailed = true;');
    const failed = h.run('renderKanbanFinishedGroupColumn()');
    assert.match(failed, /Не вдалося завантажити/);
    assert.match(failed, /data-lead-retry/);
    h.run('leadFinishedCountsFailed = false;');
    assert.doesNotMatch(h.run('renderKanbanFinishedGroupColumn()'), /Не вдалося завантажити/);
});

test('sorting is switched off on the board, where the order is set by dragging (П7-19)', t => {
    const h = board(t);
    h.run("currentView = 'kanban'; syncLeadSortAvailability();");
    assert.equal(h.document.getElementById('leadsSortSelect').disabled, true);
    h.run("currentView = 'table'; syncLeadSortAvailability();");
    assert.equal(h.document.getElementById('leadsSortSelect').disabled, false);
});

test('no more than 200 leads can be selected for one action (П7-26)', t => {
    const h = board(t);
    h.run('for (let id = 1; id <= 201; id += 1) toggleLeadSelection(id, true);');
    assert.equal(h.run('selectedLeadIds.size'), 200);
    assert.ok(h.notices.some(([text]) => text.includes('до 200 лідів')));
});

test('leads that failed in a bulk stage change stay selected (П7-27)', async t => {
    const h = board(t);
    h.run(`leadsData = [1, 2, 3].map(id => ({ id, pipeline_stage: 'new', updated_at: 'x' }));
        [1, 2, 3].forEach(id => selectedLeadIds.add(id));
        apiFetch = async url => ({ ok: !url.includes('/2/'), json: async () => ({ success: !url.includes('/2/') }) });
        const stageSelect = document.getElementById('leadsBulkStage');
        stageSelect.innerHTML = '<option value="contacted">x</option>';
        stageSelect.value = 'contacted';`);
    await h.run('applyLeadBulkStage()');
    assert.deepEqual(plain(h.run('[...selectedLeadIds]')), [2]);
});

function bulkLost(t) {
    const h = board(t);
    h.run(`leadsData = [1, 2, 3, 4].map(id => ({ id, pipeline_stage: id === 4 ? 'lost' : 'new', updated_at: 'v' + id }));
        [1, 2, 3, 4].forEach(id => selectedLeadIds.add(id));
        currentView = 'table';
        window.sent = [];
        apiFetch = async (url, options) => {
            window.sent.push({ url, body: JSON.parse(options.body) });
            const ok = !url.includes('/2/');
            return { ok, json: async () => ({ success: ok }) };
        };
        renderLeadBulkStageOptions();
        renderLeadBulkBar();
        document.getElementById('leadsBulkStage').value = 'lost';
        renderLeadBulkBar();`);
    return h;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('bulk loss asks for the count and a reason, then keeps failed leads selected (EG-L61)', async t => {
    const h = bulkLost(t);
    assert.equal(h.document.getElementById('leadsBulkStage').value, 'lost');
    assert.equal(h.document.getElementById('leadsBulkStageApply').disabled, false);
    const done = h.run('applyLeadBulkStage()');
    await settle();
    assert.equal(plain(h.run('window.sent')).length, 0);
    // One of the four is already lost, so three will change.
    assert.match(h.document.getElementById('lostReasonTitle').textContent, /: 3\?$/);
    await h.run('saveLostReason()');
    assert.equal(plain(h.run('window.sent')).length, 0, 'nothing is sent without a reason');
    h.document.getElementById('lostReasonSelect').value = 'Дорого';
    await h.run('saveLostReason()');
    await done;
    const sent = plain(h.run('window.sent'));
    assert.deepEqual(sent.map(item => item.url), [1, 2, 3].map(id => `/api/leads/${id}/stage`));
    assert.deepEqual(sent[0].body, { pipeline_stage: 'lost', updated_at: 'v1', lost_reason: 'Дорого' });
    assert.deepEqual(plain(h.run('[...selectedLeadIds]')), [2]);
    assert.ok(h.notices.some(([text, type]) => /3 з 4/.test(text) && type === 'warning'));
});

test('cancelling a bulk loss sends nothing and keeps the selection (EG-L61)', async t => {
    const h = bulkLost(t);
    const done = h.run('applyLeadBulkStage()');
    await settle();
    await h.run('closeLostReasonModal(true)');
    await done;
    assert.equal(plain(h.run('window.sent')).length, 0);
    assert.deepEqual(plain(h.run('[...selectedLeadIds]')), [1, 2, 3, 4]);
    // The next single-lead dialog gets its usual button back.
    h.run("showLostReasonModal(1, 'lost')");
    assert.equal(h.document.querySelector('[data-lost-reason-save]').textContent, 'Зберегти');
});

test('a second click does not save the quick note twice (П7-23)', async t => {
    const h = board(t);
    h.document.body.insertAdjacentHTML('beforeend', '<textarea id="leadQuickNoteText">Тест</textarea>');
    h.window.calls = 0;
    h.run(`apiFetch = () => { window.calls += 1; return new Promise(resolve => {
        window.release = () => resolve({ ok: true, json: async () => ({ success: true }) });
    }); };`);
    const first = h.run('saveLeadQuickNote(5)');
    assert.equal(await h.run('saveLeadQuickNote(5)'), false);
    h.window.release();
    assert.equal(await first, true);
    assert.equal(h.window.calls, 1);
});

test('phone styles expose the row menu and the selection mode (Т2-06, Т2-07)', () => {
    const css = read('css/pages-leads.css');
    assert.match(css, /not\(\.btn-type, \.btn-restore, \.lead-archived-chip, \.lead-row-more\)/);
    assert.match(css, /#tableView:not\(\.is-selecting\) \.leads-bulk-bar/);
    assert.match(read('leads.html'), /id="leadsSelectToggle"/);
});

const L10_LEADS = `[
    { id: 1, client_name: 'Test A', lead_type: 'quality', lead_type_unrated: true, pipeline_stage: 'new' },
    { id: 2, client_name: 'Test B', lead_type: 'quality', lead_type_unrated: false, pipeline_stage: 'new' },
    { id: 3, client_name: 'Test C', lead_type: 'spam', lead_type_unrated: true, pipeline_stage: 'new' }
]`;

test('an unrated lead is shown as «Не оцінено» on the board and in the table, old ratings stay (EG-L10)', t => {
    const h = board(t);
    h.run(`leadsData = ${L10_LEADS};`);
    const label = id => {
        const holder = h.document.createElement('div');
        holder.innerHTML = h.run(`renderLeadTypeSelect(leadsData.find(l => l.id === ${id}))`);
        return [holder.querySelector('.lead-type-select-label').textContent, holder.firstElementChild.className.match(/type-(?!select)\w+/)[0]];
    };
    assert.deepEqual([label(1), label(2), label(3)], [['Не оцінено', 'type-unrated'], ['Якісний', 'type-quality'], ['Спам', 'type-spam']]);
    h.run("currentView = 'table'; renderTable();");
    assert.deepEqual([...h.document.querySelectorAll('.lead-type-badge')].map(item => item.textContent), ['Не оцінено', 'Якісний', 'Спам']);
});

test('«Якісний» can be chosen for an unrated lead, and no menu offers to unrate one (EG-L10)', async t => {
    const h = board(t);
    h.run(`leadsData = ${L10_LEADS}; globalThis.asked = []; showQualityCategoryModal = id => asked.push(id);`);
    await h.run("setLeadType(1, 'quality')");
    await h.run("updateLeadTypeFromKanbanSelect(1, 'quality')");
    await h.run("updateLeadTypeFromKanbanSelect(2, 'quality')");
    assert.deepEqual(plain(h.run('asked')), [1, 1]);
    h.document.body.insertAdjacentHTML('beforeend', h.run('renderLeadTypeSelect(leadsData[0])'));
    h.run('showKanbanLeadTypeMenu(1)');
    const options = [...h.document.querySelectorAll('.lead-type-popover [role="menuitemradio"]')];
    assert.equal(options.length, 5);
    assert.ok(options.every(option => option.getAttribute('aria-checked') === 'false'));
});

test('the queue «Не оцінені» filters by the marker and counts open unrated leads (EG-L10)', t => {
    const h = board(t);
    h.run("currentView = 'table'; currentLeadQueue = 'unrated'; currentTypeFilter = leadTypeForCurrentQueue();");
    const params = h.run('leadListParams()');
    assert.equal(params.get('lead_type'), 'unrated');
    assert.equal(params.get('lifecycle'), 'active');
    assert.equal(h.run("leadQueueFromLeadType('unrated')"), 'unrated');
    const counts = plain(h.run('leadQueueCountsFromStats({ salesOpenTotal: 9, unratedOpenTotal: 4, classificationStats: { quality: 12 }, allTotal: 15 })'));
    assert.equal(counts.unrated, 4);
    assert.equal(counts.active, 9);
    assert.equal(counts.all, 15);
    assert.ok(plain(h.run('LEAD_QUEUE_SUMMARY_ORDER')).includes('unrated'));
});
