'use strict';

// S6 (clients/leads audit): lead workspace, lead dialogs, loss report and the
// lead links from Omni/Center. Synthetic fixtures only; no real database.
require('./helpers/forbid-real-db');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
// Values created inside the page VM have other-realm prototypes.
const plain = value => JSON.parse(JSON.stringify(value));
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const source = read('js/leads-page.js');
const html = read('leads.html');

function workspace(id, overrides = {}) {
    return {
        lead: {
            id, clientName: `Fixture lead ${id}`, businessContext: 'event_genix',
            pipelineStage: 'new', status: 'new', leadType: 'quality', phone: '+380000000001',
            ...(overrides.lead || {})
        },
        customer: null,
        tasks: [], bookings: [], interactions: [], conversations: [],
        conversationContext: { confirmedLinks: [], suggestions: [], resolution: { action: 'empty' } },
        ...Object.fromEntries(Object.entries(overrides).filter(([key]) => key !== 'lead'))
    };
}

function jsonResponse(body, ok = true) {
    return { ok, json: async () => body };
}

function harness(t, options = {}) {
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', error => {
        if (!error.message.includes('Not implemented')) throw error;
    });
    const dom = new JSDOM(html, {
        runScripts: 'outside-only', pretendToBeVisual: true,
        url: 'https://crm.example/sales-funnel', virtualConsole
    });
    t.after(() => dom.window.close());
    const { window } = dom;
    const requests = [];
    const notifications = [];
    let handler = request => {
        const id = Number(request.url.match(/\/leads\/(\d+)/)?.[1]);
        return jsonResponse({ success: true, workspace: workspace(id) });
    };
    window.HTMLElement.prototype.scrollIntoView = function () {};
    window.canAccess = options.canAccess || (() => true);
    window.__s6Request = (url, init = {}) => {
        const request = { url, method: init.method || 'GET', body: init.body };
        requests.push(request);
        return Promise.resolve(handler(request));
    };
    const addEventListener = window.document.addEventListener.bind(window.document);
    window.document.addEventListener = (event, listener, opts) => {
        if (event !== 'DOMContentLoaded') addEventListener(event, listener, opts);
    };
    if (options.ui) {
        vm.runInContext(read('js/ui.js'), dom.getInternalVMContext(), { filename: 'js/ui.js' });
    }
    window.showNotification = (...args) => notifications.push(args);
    vm.runInContext(read('js/lead-dictionary.js'), dom.getInternalVMContext(), { filename: 'js/lead-dictionary.js' });
    vm.runInContext(source, dom.getInternalVMContext(), { filename: 'js/leads-page.js' });
    window.document.addEventListener = addEventListener;
    vm.runInContext(`
        apiFetch = (url, init) => window.__s6Request(url, init);
        loadLeads = async () => {};
        window.__s6 = {
            openLeadWorkspace, formatLeadHistoryEntry, splitLeadWorkspaceBookings, leadNextActionState,
            leadWsEventCueText, leadLostReasonReportRows, validateLeadEditorContacts, renderLeadLossReport,
            checkLeadContactMatches, saveLeadNextAction, completeLeadNextAction, saveLeadQuickNote,
            updateLeadStage, createLeadCustomerCard, editLead, saveLead, showLostReasonModal, saveLostReason, closeLostReasonModal, openAddModal, openLeadLossReport,
            prefillFromCustomer: (...args) => prefillLeadModalFromCustomer(...args),
            setup: () => setupEvents(),
            state: () => ({ leadId: workspaceLeadId })
        };
    `, dom.getInternalVMContext());
    return {
        window, document: window.document, app: window.__s6, requests, notifications,
        setHandler(next) { handler = next; },
        mutations: () => requests.filter(r => !['GET', 'HEAD'].includes(r.method)),
        async flush() {
            await new Promise(resolve => setImmediate(resolve));
            await new Promise(resolve => window.requestAnimationFrame(resolve));
        }
    };
}

// ---------------------------------------------------------------------------
// Pure formatters (G6/G7)
// ---------------------------------------------------------------------------

test('history rows are plain Ukrainian text: stage names, no [object Object], no technical summaries (L-01)', t => {
    const h = harness(t);
    const now = new Date('2099-11-20T10:00:00Z');
    const stage = h.app.formatLeadHistoryEntry({
        type: 'status_change', summary: 'Pipeline: new -> deal',
        details: { oldStage: 'new', newStage: 'deal', source: 'leads.kanban' },
        manager_name: 'Оператор Тест', created_at: '2099-11-16T12:12:00Z'
    }, { now });
    assert.equal(stage.title, 'Етап: Новий лід → Угода');
    assert.equal(stage.meta, '16.11, 14:12 · Оператор Тест');
    assert.ok(!JSON.stringify(stage).includes('[object Object]'));
    assert.ok(!/Pipeline|leads\.kanban|->/.test(JSON.stringify(stage)));

    const type = h.app.formatLeadHistoryEntry({
        type: 'status_change', summary: 'Lead type workflow: quality -> collaboration',
        details: JSON.stringify({ oldLeadType: 'quality', newLeadType: 'collaboration' }),
        created_at: '2098-01-02T08:00:00Z'
    }, { now });
    assert.match(type.title, /^Тип: .+ → .+$/);
    assert.ok(!/workflow|quality|collaboration/.test(type.title));
    assert.match(type.meta, /\.2098, /, 'a different year is shown');

    const note = h.app.formatLeadHistoryEntry({ type: 'note', summary: 'Клієнт просить передзвонити', details: { source: 'x' } }, { now });
    assert.ok(note.title.includes('Клієнт просить передзвонити'));
    assert.ok(note.details.every(line => !line.includes('[object Object]')));
});

test('workspace bookings split into this lead and other customer bookings (X-06)', t => {
    const h = harness(t);
    const split = plain(h.app.splitLeadWorkspaceBookings([
        { id: 'BK-1', isLeadBooking: true },
        { id: 'BK-2', isLeadBooking: false },
        { id: 'BK-3' }
    ], 'BK-3'));
    assert.deepEqual(split.own.map(b => b.id), ['BK-1', 'BK-3']);
    assert.deepEqual(split.other.map(b => b.id), ['BK-2']);
});

test('next step state and the event cue use the lead own date (L-08, X-06)', t => {
    const h = harness(t);
    const now = new Date('2099-05-10T09:00:00Z');
    assert.equal(h.app.leadNextActionState(null, now), 'none');
    assert.equal(h.app.leadNextActionState('2099-05-10T08:00:00Z', now), 'overdue');
    assert.equal(h.app.leadNextActionState('2099-05-10T15:00:00Z', now), 'today');
    assert.equal(h.app.leadNextActionState('2099-05-12T15:00:00Z', now), 'upcoming');
    assert.equal(h.app.leadWsEventCueText(1), 'Свято завтра');
    assert.equal(h.app.leadWsEventCueText(5), 'До свята 5 днів');
    assert.equal(h.app.leadWsEventCueText(22), 'До свята 22 дні');
    assert.equal(h.app.leadWsEventCueText(-3), 'Свято минуло 3 дні тому');
    assert.equal(h.app.leadWsEventCueText(null), '');
});

// ---------------------------------------------------------------------------
// Workspace render (G8, X-08)
// ---------------------------------------------------------------------------

test('EG-L29 reminder outcomes distinguish active, cancelled, moved, done and unknown legacy actions', t => {
    const h = harness(t);
    for (const [done, outcome, label] of [[false, null, 'очікує'], [true, 'cancelled', 'скасовано'],
        [true, 'rescheduled', 'перенесено'], [true, 'completed', 'виконано'], [true, null, 'закрито']]) {
        const entry = h.app.formatLeadHistoryEntry({ type: 'return_later', follow_up_date: '2030-01-15',
            follow_up_done: done, details: { reminderOutcome: outcome } });
        assert.ok(entry.details.some(line => line.endsWith(label)), label);
    }
});

function richWorkspace(id) {
    return workspace(id, {
        lead: {
            pipelineStage: 'deal', status: 'booked', bookingId: 'BK-OWN', eventDate: '2099-05-12',
            childrenCount: 8, potentialValue: 6500, programName: 'Квест «Тест»',
            nextAction: 'Надіслати меню', nextActionAt: '2000-01-01T10:00:00Z'
        },
        bookings: [
            { id: 'BK-OWN', isLeadBooking: true, date: '2099-05-12', time: '14:00', status: 'preliminary', programName: 'Квест', room: 'Зала 1', price: 6500 },
            { id: 'BK-OLD', isLeadBooking: false, date: '2098-01-10', time: '12:00', status: 'confirmed', programName: 'Шоу', room: 'Зала 2', price: 4000 }
        ],
        tasks: [{ id: 81, title: 'Передзвонити', status: 'in_progress', priority: 'high', deadline: '2099-05-09T12:00:00Z' }],
        interactions: [
            { id: 1, type: 'status_change', summary: 'Pipeline: new -> deal', details: { oldStage: 'new', newStage: 'deal' }, created_at: '2099-05-02T10:00:00Z' },
            { id: 2, type: 'call', summary: 'Уточнили дату', details: { source: 'leads.workspace_quick_note' }, created_at: '2099-05-03T10:00:00Z' }
        ]
    });
}

test('workspace overview shows party summary, next step, own vs other bookings and Ukrainian statuses without a status badge', async t => {
    const h = harness(t);
    h.setHandler(() => jsonResponse({ success: true, workspace: richWorkspace(601) }));
    await h.app.openLeadWorkspace(601);
    await h.flush();
    const body = h.document.getElementById('leadWorkspaceBody');
    const text = body.textContent;

    assert.ok(!text.includes('[object Object]'));
    assert.ok(!/\b(booked|preliminary|confirmed|in_progress|high)\b/.test(text), 'no raw status keys');
    assert.equal(h.document.querySelector('#leadWorkspace .workspace-status-badge'), null, 'X-08: no second status badge');
    assert.match(text, /Попереднє/);
    assert.match(text, /Бронювання цього ліда/);
    const other = body.querySelector('details.workspace-other-bookings');
    assert.ok(other, 'other customer bookings are collapsed');
    assert.match(other.querySelector('summary').textContent, /Інші бронювання клієнта \(1\)/);
    assert.match(text, /Бюджет/);

    const nextStep = body.querySelector('.workspace-next-step');
    assert.ok(nextStep.classList.contains('is-overdue'));
    assert.match(nextStep.textContent, /Надіслати меню/);
    for (const id of ['leadNextActionText', 'leadNextActionAt', 'leadQuickNoteText', 'leadQuickNoteType']) {
        const field = body.querySelector(`#${id}`);
        assert.ok(field, `${id} exists`);
        assert.ok(body.querySelector(`label[for="${id}"]`), `${id} has a label`);
    }
    assert.match(text, /Етап: Новий лід → Угода/);
});

test('workspace hides the budget without view_revenue', async t => {
    const h = harness(t, { canAccess: permission => permission !== 'view_revenue' });
    h.setHandler(() => jsonResponse({ success: true, workspace: richWorkspace(602) }));
    await h.app.openLeadWorkspace(602);
    await h.flush();
    const text = h.document.getElementById('leadWorkspaceBody').textContent;
    assert.ok(!text.includes('Бюджет'));
    assert.ok(!text.includes('6500') && !text.includes('6 500'));
});

test('next step save sends text and ISO deadline; a failed save keeps typed text (L-08)', async t => {
    const h = harness(t);
    h.setHandler(request => request.method === 'PATCH'
        ? jsonResponse({ success: false, error: 'Сервер недоступний' }, false)
        : jsonResponse({ success: true, workspace: richWorkspace(603) }));
    await h.app.openLeadWorkspace(603);
    await h.flush();
    h.document.getElementById('leadNextActionText').value = 'Передзвонити після 18:00';
    h.document.getElementById('leadNextActionAt').value = '2099-05-11T18:00';
    assert.equal(await h.app.saveLeadNextAction(603), false);
    const patch = h.mutations().at(-1);
    assert.equal(patch.method, 'PATCH');
    assert.match(patch.url, /\/api\/leads\/603$/);
    const payload = JSON.parse(patch.body);
    assert.equal(payload.next_action, 'Передзвонити після 18:00');
    assert.ok(!Number.isNaN(Date.parse(payload.next_action_at)));
    assert.equal(h.document.getElementById('leadNextActionText').value, 'Передзвонити після 18:00');
    assert.ok(h.notifications.some(args => args[1] === 'error'));

    h.setHandler(request => request.method === 'PATCH'
        ? jsonResponse({ success: true })
        : jsonResponse({ success: true, workspace: richWorkspace(603) }));
    assert.equal(await h.app.completeLeadNextAction(603), true);
    assert.deepEqual(
        (({ next_action, next_action_at }) => ({ next_action, next_action_at }))(JSON.parse(h.mutations().at(-1).body)),
        { next_action: null, next_action_at: null }
    );
});

test('quick note posts to the lead history and keeps the text when saving fails (L-08)', async t => {
    const h = harness(t);
    h.setHandler(request => request.method === 'POST'
        ? jsonResponse({ success: false }, false)
        : jsonResponse({ success: true, workspace: richWorkspace(604) }));
    await h.app.openLeadWorkspace(604);
    await h.flush();
    h.document.getElementById('leadQuickNoteType').value = 'call';
    h.document.getElementById('leadQuickNoteText').value = 'Клієнт думає до пʼятниці';
    assert.equal(await h.app.saveLeadQuickNote(604), false);
    const post = h.mutations().at(-1);
    assert.match(post.url, /\/api\/leads\/604\/interactions$/);
    assert.equal(JSON.parse(post.body).type, 'call');
    assert.equal(JSON.parse(post.body).text, 'Клієнт думає до пʼятниці');
    assert.equal(h.document.getElementById('leadQuickNoteText').value, 'Клієнт думає до пʼятниці');

    h.setHandler(request => request.method === 'POST'
        ? jsonResponse({ success: true, interaction: { id: 9 } })
        : jsonResponse({ success: true, workspace: richWorkspace(604) }));
    const key = JSON.parse(post.body).requestId;
    assert.match(key, /^[\w-]{8,100}$/);
    assert.equal(await h.app.saveLeadQuickNote(604), true);
    assert.equal(JSON.parse(h.mutations().at(-1).body).requestId, key);
    await h.flush();
    h.document.getElementById('leadQuickNoteType').value = 'call';
    h.document.getElementById('leadQuickNoteText').value = JSON.parse(post.body).text;
    assert.equal(await h.app.saveLeadQuickNote(604), true);
    assert.notEqual(JSON.parse(h.mutations().at(-1).body).requestId, key, 'new intent after acknowledgement');
});

test('quick note retains its key across a lost or unreadable acknowledgement and a workspace reopen', async t => {
    const h = harness(t);
    h.setHandler(request => request.method === 'POST'
        ? { ok: true, json: async () => { throw new Error('truncated'); } }
        : jsonResponse({ success: true, workspace: richWorkspace(608) }));
    await h.app.openLeadWorkspace(608);
    await h.flush();
    function type(text) {
        const field = h.document.getElementById('leadQuickNoteText');
        field.value = text;
        field.dispatchEvent(new h.document.defaultView.Event('input', { bubbles: true }));
    }
    const submit = async () => {
        assert.equal(await h.app.saveLeadQuickNote(608), false);
        return JSON.parse(h.mutations().at(-1).body).requestId;
    };
    type('Draft');
    const first = await submit();
    await h.app.openLeadWorkspace(608);
    await h.flush();
    assert.equal(h.document.getElementById('leadQuickNoteText').value, 'Draft');
    assert.equal(await submit(), first);
    type('Edited');
    const edited = await submit();
    assert.notEqual(edited, first);
    h.document.getElementById('leadQuickNoteType').value = 'call';
    assert.notEqual(await submit(), edited);
});

test('quick note button is active only when the note has text (EG-L59)', async t => {
    const h = harness(t);
    h.setHandler(request => request.method === 'POST'
        ? jsonResponse({ success: true, interaction: { id: 9 } })
        : jsonResponse({ success: true, workspace: richWorkspace(606) }));
    const button = () => h.document.querySelector('[onclick^="saveLeadQuickNote"]');
    const type = value => {
        const field = h.document.getElementById('leadQuickNoteText');
        field.value = value;
        field.dispatchEvent(new h.document.defaultView.Event('input', { bubbles: true }));
    };
    await h.app.openLeadWorkspace(606);
    await h.flush();
    assert.equal(button().disabled, true);
    type('  \n ');
    assert.equal(button().disabled, true);
    assert.equal(button().getAttribute('aria-disabled'), 'true');
    type('Текст');
    assert.equal(button().disabled, false);
    assert.equal(button().getAttribute('aria-disabled'), 'false');
    await h.app.openLeadWorkspace(606);
    await h.flush();
    assert.equal(h.document.getElementById('leadQuickNoteText').value, 'Текст');
    assert.equal(button().disabled, false, 'a restored draft can be saved');
    assert.equal(await h.app.saveLeadQuickNote(606), true);
    await h.flush();
    assert.equal(button().disabled, true, 'the button is off again after saving');
});

// ---------------------------------------------------------------------------
// Lost reason (L-09) and dialogs (L-16, L-15)
// ---------------------------------------------------------------------------

test('editor stage-only loss and kanban both require a selected reason, even with details', async t => {
    const h = harness(t, { ui: true });
    h.setHandler(r => r.method === 'PATCH' ? jsonResponse({ success: true, lead: { id: 605 } })
        : jsonResponse({ success: true, workspace: workspace(605, { lead: { pipelineStage: 'deal' } }) }));
    await h.app.editLead(605);
    const field = id => h.document.getElementById(id);
    field('leadPipelineStage').value = 'lost';
    await h.app.saveLead();
    assert.ok(field('lostReasonModal').classList.contains('active'));
    field('lostReasonNotes').value = 'QA';
    await h.app.saveLostReason();
    assert.equal(h.mutations().length, 0);
    field('lostReasonSelect').value = 'Дорого';
    await Promise.all([h.app.saveLostReason(), h.app.saveLostReason()]);
    assert.equal(h.mutations().length, 1);
    const [patch] = h.mutations();
    assert.equal(patch.method, 'PATCH');
    assert.equal(patch.url.split('?')[0], '/api/leads/605');
    assert.deepEqual(JSON.parse(patch.body), {
        pipeline_stage: 'lost', lost_reason: 'Дорого: QA', businessContext: 'event_genix'
    });
    assert.ok(!field('lostReasonModal').classList.contains('active'));
    h.app.showLostReasonModal(605, 'lost', { updated_at: '2099-01-01T00:00:00Z' });
    field('lostReasonNotes').value = 'QA';
    await h.app.saveLostReason();
    assert.equal(h.mutations().length, 1, 'notes alone cannot close from the board either');
});

test('editor loss keeps edits through cancellation and a rejected PATCH, then retries just once', async t => {
    const h = harness(t, { ui: true });
    let ok = false;
    h.setHandler(r => r.method === 'PATCH' ? jsonResponse({ success: ok, error: ok ? undefined : 'Конфлікт' }, ok)
        : jsonResponse({ success: true, workspace: workspace(605, { lead: { pipelineStage: 'deal' } }) }));
    await h.app.editLead(605);
    const field = id => h.document.getElementById(id);
    field('leadNotes').value = 'QA note';
    field('leadPipelineStage').value = 'lost';
    await h.app.saveLead();
    await h.app.closeLostReasonModal(false);
    assert.equal(h.mutations().length, 0);
    assert.equal(field('leadNotes').value, 'QA note');
    assert.equal(field('leadPipelineStage').value, 'lost');
    await h.app.saveLead();
    field('lostReasonSelect').value = 'Інше';
    field('lostReasonNotes').value = 'QA detail';
    await h.app.saveLostReason();
    assert.ok(field('lostReasonModal').classList.contains('active'));
    assert.equal(field('leadNotes').value, 'QA note');
    assert.equal(field('lostReasonNotes').value, 'QA detail');
    assert.equal(field('lostReasonSelect').value, 'Інше');
    ok = true;
    await h.app.saveLostReason();
    assert.equal(h.mutations().length, 2);
    for (const request of h.mutations()) {
        assert.equal(request.url.split('?')[0], '/api/leads/605');
        assert.deepEqual(JSON.parse(request.body), {
            notes: 'QA note', pipeline_stage: 'lost', lost_reason: 'Інше: QA detail', businessContext: 'event_genix'
        });
    }
    assert.ok(!field('lostReasonModal').classList.contains('active'));
});

test('editing a note on an already lost lead sends no new transition or reason', async t => {
    const h = harness(t, { ui: true });
    h.setHandler(r => r.method === 'PATCH' ? jsonResponse({ success: true })
        : jsonResponse({ success: true, workspace: workspace(605, { lead: { pipelineStage: 'lost', lostReason: 'Дорого' } }) }));
    await h.app.editLead(605);
    h.document.getElementById('leadNotes').value = 'QA correction';
    await h.app.saveLead();
    assert.equal(h.mutations().length, 1);
    assert.deepEqual(JSON.parse(h.mutations()[0].body), { notes: 'QA correction', businessContext: 'event_genix' });
});

test('lost reason keeps the lead type and leaves the dialog open when the move fails (L-09)', async t => {
    const h = harness(t, { ui: true });
    let patchOk = false;
    h.setHandler(request => request.method === 'PATCH'
        ? jsonResponse(patchOk ? { success: true, lead: { id: 605, pipeline_stage: 'lost' } } : { success: false, error: 'Конфлікт' }, patchOk)
        : jsonResponse({ success: true, workspace: workspace(605) }));
    h.app.showLostReasonModal(605, 'lost', { updated_at: '2099-01-01T00:00:00Z' });
    const overlay = h.document.getElementById('lostReasonModal');
    assert.ok(overlay.classList.contains('active'));
    assert.equal(overlay.getAttribute('role'), 'dialog');
    assert.ok(h.document.getElementById(overlay.getAttribute('aria-labelledby')));
    h.document.getElementById('lostReasonSelect').value = 'Дорого';
    h.document.getElementById('lostReasonNotes').value = 'Порівнює з іншим центром';
    await h.app.saveLostReason();
    const patch = h.mutations().at(-1);
    const payload = JSON.parse(patch.body);
    assert.equal(payload.pipeline_stage, 'lost');
    assert.match(payload.lost_reason, /^Дорого/);
    assert.equal(payload.lead_type, undefined, 'a sales loss never relabels the lead as low quality');
    assert.ok(overlay.classList.contains('active'), 'failed move keeps the dialog and the typed reason');
    assert.equal(h.document.getElementById('lostReasonNotes').value, 'Порівнює з іншим центром');
    assert.equal(overlay.querySelector('[data-lost-reason-save]').disabled, false);

    patchOk = true;
    await h.app.saveLostReason();
    assert.ok(!overlay.classList.contains('active'), 'confirmed move closes the dialog');
});

test('lead dialogs are named, close on Escape and the legacy customer card is gone (L-15, L-16)', async t => {
    const h = harness(t, { ui: true });
    assert.equal(h.document.getElementById('customerCardModal'), null);
    for (const id of ['qualityCategoryModal', 'lostReasonModal', 'leadLossReportModal', 'leadModal']) {
        const modal = h.document.getElementById(id);
        assert.ok(modal, `${id} exists`);
        const dialog = modal.getAttribute('role') === 'dialog' ? modal : modal.querySelector('[role="dialog"]');
        assert.ok(dialog, `${id} has a dialog role`);
        const labelledBy = dialog.getAttribute('aria-labelledby');
        assert.ok(labelledBy && h.document.getElementById(labelledBy), `${id} is named`);
        assert.equal(modal.querySelectorAll('[role="dialog"] [role="dialog"]').length, 0, `${id} has no nested dialog role`);
    }
    h.setHandler(() => jsonResponse({ success: true, month: '2099-05', total: 0, reasons: [], nonSalesTotal: 0 }));
    await h.app.openLeadLossReport('2099-05');
    await h.flush();
    const report = h.document.getElementById('leadLossReportModal');
    assert.ok(report.classList.contains('active'));
    h.document.getElementById('leadLossReportMonth').dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await h.flush();
    assert.ok(!report.classList.contains('active'), 'Escape closes the dialog');
});

test('loss report renders reasons with shares and requests the selected month (L-09 report)', async t => {
    const h = harness(t);
    const rows = plain(h.app.leadLostReasonReportRows([{ reason: 'Дорого', count: 3 }, { reason: 'Інше', count: 1 }, { reason: '', count: 0 }]));
    assert.deepEqual(rows, [{ reason: 'Дорого', count: 3, share: 75 }, { reason: 'Інше', count: 1, share: 25 }]);
    const markup = h.app.renderLeadLossReport({ reasons: [{ reason: '<b>Дорого</b>', count: 2 }], nonSalesTotal: 4 });
    assert.ok(markup.includes('&lt;b&gt;'), 'reasons are escaped');
    assert.match(markup, /Усього втрачено продажів: 2/);
    assert.match(markup, /відсіяно неякісних звернень: 4/);
    assert.match(h.app.renderLeadLossReport({ reasons: [] }), /втрачених продажів немає/);

    h.setHandler(() => jsonResponse({ success: true, month: '2099-04', total: 1, reasons: [{ reason: 'Дорого', count: 1 }], nonSalesTotal: 0 }));
    await h.app.openLeadLossReport('2099-04');
    await h.flush();
    assert.ok(h.requests.some(r => r.url === '/api/leads/lost-reasons?month=2099-04'));
    assert.match(h.document.getElementById('leadLossReportBody').textContent, /Дорого/);
});

// ---------------------------------------------------------------------------
// Lead form validation and duplicate hint (L-10)
// ---------------------------------------------------------------------------

test('a new lead needs a phone or Instagram and a source; legacy edits stay possible (L-10)', t => {
    const h = harness(t);
    const check = (values, opts) => {
        try { h.app.validateLeadEditorContacts(values, opts); return null; } catch (err) { return { message: err.message, fieldId: err.fieldId }; }
    };
    assert.deepEqual(check({ leadPhone: '', leadInstagram: '', leadSource: 'phone' }), { message: 'Вкажіть телефон або Instagram', fieldId: 'leadPhone' });
    assert.deepEqual(check({ leadPhone: '12345', leadInstagram: '', leadSource: 'phone' }), { message: 'Перевірте номер телефону: потрібно щонайменше 9 цифр', fieldId: 'leadPhone' });
    assert.deepEqual(check({ leadPhone: '', leadInstagram: '@fixture', leadSource: '' }), { message: 'Оберіть, звідки прийшов клієнт', fieldId: 'leadSource' });
    assert.equal(check({ leadPhone: '+38 (000) 000-00-01', leadInstagram: '', leadSource: 'phone' }), null);
    assert.equal(check({ leadPhone: '', leadInstagram: '', leadSource: '' }, { editing: true, changed: () => false }), null,
        'an old lead without contacts can still be edited when contacts are untouched');
    assert.match(html, /<label for="leadSource">Джерело \*<\/label>/);
    assert.match(html, /id="leadContactHint"/);
});

test('a lead created from a customer card carries over a known source (L-10)', t => {
    const h = harness(t);
    const source = h.document.getElementById('leadSource');
    source.value = '';
    h.app.prefillFromCustomer({ id: 5, name: 'Клієнт Тест', phone: '+380000000005', source: 'recommendation' });
    assert.equal(source.value, 'recommendation');
    assert.equal(source.hasAttribute('required'), false, 'no native English validation bubble; the form explains in Ukrainian');
    source.value = '';
    h.app.prefillFromCustomer({ id: 6, name: 'Клієнт Тест', source: 'unknown_channel' });
    assert.equal(source.value, '', 'an unknown source still has to be chosen');
});

test('duplicate hint posts the contact in the body, never in the URL, and offers the open lead (L-10)', async t => {
    const h = harness(t);
    h.setHandler(request => request.url === '/api/leads/contact-matches'
        ? jsonResponse({ success: true, customers: [{ id: 77, name: 'Клієнт Тест' }], leads: [{ id: 78, clientName: 'Лід Тест', pipelineStage: 'contacted' }] })
        : jsonResponse({ success: true, workspace: workspace(1) }));
    h.document.getElementById('leadPhone').value = '+380000000777';
    await h.app.checkLeadContactMatches();
    const request = h.requests.at(-1);
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/api/leads/contact-matches');
    assert.ok(!request.url.includes('380'));
    assert.equal(JSON.parse(request.body).phone, '+380000000777');
    const box = h.document.getElementById('leadContactMatches');
    assert.equal(box.hidden, false);
    assert.match(box.textContent, /Такий контакт уже є/);
    assert.match(box.textContent, /Відкритий лід: Лід Тест/);
    assert.ok(box.querySelector('[data-lead-contact-open-lead="78"]'));
    assert.ok(box.querySelector('a[href*="/customers"]'));

    h.document.getElementById('leadPhone').value = '123';
    const before = h.requests.length;
    await h.app.checkLeadContactMatches();
    assert.equal(h.requests.length, before, 'short input sends nothing');
    assert.equal(box.hidden, true);
});

// ---------------------------------------------------------------------------
// Center and Omni (L-16 Center ✖, X-15)
// ---------------------------------------------------------------------------

function arrayLiteral(text, name) {
    const match = text.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`));
    assert.ok(match, `${name} exists`);
    return plain(vm.runInNewContext(`[${match[1]}]`));
}

test('Center closes a hot lead as lost only through a reason dialog with the same reasons as the funnel', () => {
    const center = read('js/center-page.js');
    assert.deepEqual(arrayLiteral(center, 'CENTER_LEAD_LOSS_REASONS'), arrayLiteral(source, 'LOSS_REASONS'));
    assert.match(center, /onclick="closeHotLeadAsLost\(\$\{leadId\}\)"/);
    assert.doesNotMatch(center, /updateLeadStatus\(\$\{leadId\}, 'lost'\)/);
    assert.match(center, /aria-label="Закрити лід як втрачений"/);
});

test('Omni prefers the confirmed lead link over stale conversation meta and keeps the business in lead links (X-15)', () => {
    const omni = read('omni.html');
    const start = omni.indexOf('const confirmedCaseLeadByConversation = new Map();');
    const end = omni.indexOf('function openLeadUrl', start);
    assert.ok(start > 0 && end > start);
    const context = vm.createContext({ getOmniBusinessContext: () => 'maysternya_doli' });
    vm.runInContext(`${omni.slice(start, end)}
        this.api = { rememberConfirmedCaseLead, linkedLeadIdFromConversation, leadUrl };`, context);
    const { api } = context;
    const conv = { id: 31, meta: { lead_id: 5 } };
    assert.equal(api.linkedLeadIdFromConversation(conv), 5, 'legacy meta is the fallback');
    api.rememberConfirmedCaseLead(31, { confirmed: { leads: [
        { lead: { id: 9 }, link: { isPrimary: false } },
        { lead: { id: 12 }, link: { isPrimary: true } }
    ] } });
    assert.equal(api.linkedLeadIdFromConversation(conv), 12);
    api.rememberConfirmedCaseLead(31, { confirmed: { leads: [] } });
    assert.equal(api.linkedLeadIdFromConversation(conv), 5);
    assert.equal(api.leadUrl(12), '/sales-funnel?lead=12&businessContext=maysternya_doli');
});

// ---------------------------------------------------------------------------
// Server routes (L-08, L-09, L-10, X-06)
// ---------------------------------------------------------------------------

function routeHandler(router, method, routePath) {
    const layer = router.stack.find(item => item.route?.path === routePath && item.route.methods[method]);
    assert.ok(layer, `${method.toUpperCase()} ${routePath} exists`);
    return layer.route.stack.at(-1).handle;
}

function responseCapture() {
    return {
        statusCode: 200, body: undefined,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
    };
}

function routeRequest(method, { params = {}, query = {}, body = {} } = {}) {
    return {
        method, params, query: { businessContext: 'event_genix', ...query }, body,
        headers: { 'x-business-context': 'event_genix' },
        user: { id: 7, userId: 7, username: 'qa-user', name: 'QA User', role: 'creator', business_contexts: ['event_genix'] }
    };
}

test('server: an empty reason is refused and retrying the same loss records one stage change', async () => {
    const { transitionLeadStage } = require('../services/leadStageTransition');
    let lead = { id: 605, pipeline_stage: 'deal', status: 'proposal' };
    const history = [];
    const fake = { async query(sql, params) {
        if (/^(SAVEPOINT|RELEASE SAVEPOINT)/.test(sql)) return {};
        if (/SELECT \*\s+FROM leads/.test(sql)) return { rows: [lead] };
        if (/UPDATE leads/.test(sql)) {
            lead = { ...lead, pipeline_stage: params[2], status: params[3], lost_reason: params[4] };
            return { rows: [lead], rowCount: 1 };
        }
        if (/INSERT INTO lead_interactions/.test(sql)) {
            history.push(JSON.parse(params[3]));
            return { rowCount: 1 };
        }
        assert.fail('unexpected query');
    } };
    const loss = { leadId: 605, businessContext: 'event_genix', targetStage: 'lost', source: 'leads.patch' };
    await assert.rejects(transitionLeadStage(fake, { ...loss, lostReason: ' ' }), { code: 'lost_reason_required' });
    assert.equal(lead.pipeline_stage, 'deal');
    for (let attempt = 0; attempt < 2; attempt++) {
        await transitionLeadStage(fake, { ...loss, lostReason: 'Дорого' });
    }
    assert.equal(lead.lost_reason, 'Дорого');
    assert.deepEqual(history.map(item => [item.oldStage, item.newStage]), [['deal', 'lost']]);
});

test('server: lost-reasons groups sales losses by reason for one month', async () => {
    const { pool } = require('../db');
    const router = require('../routes/leads');
    const original = pool.query;
    const calls = [];
    pool.query = async (sql, params) => {
        calls.push({ sql: String(sql), params });
        return { rows: [
            { sales: true, reason: 'Дорого', count: 3 },
            { sales: true, reason: 'Інше', count: 1 },
            { sales: false, reason: 'Спам', count: 5 }
        ] };
    };
    try {
        const handler = routeHandler(router, 'get', '/lost-reasons');
        const res = responseCapture();
        await handler(routeRequest('GET', { query: { month: '2099-04' } }), res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body, {
            success: true, month: '2099-04', total: 4,
            reasons: [{ reason: 'Дорого', count: 3 }, { reason: 'Інше', count: 1 }], nonSalesTotal: 5
        });
        assert.deepEqual(calls[0].params, ['event_genix', '2099-04']);
        assert.match(calls[0].sql, /newStage' = 'lost'/);

        const bad = responseCapture();
        await handler(routeRequest('GET', { query: { month: '2099-13' } }), bad);
        assert.equal(bad.statusCode, 400);
    } finally {
        pool.query = original;
    }
});

test('server: contact-matches compares canonical phone digits inside one business', async () => {
    const { pool } = require('../db');
    const router = require('../routes/leads');
    const original = pool.query;
    const calls = [];
    pool.query = async (sql, params) => {
        calls.push({ sql: String(sql), params });
        return /FROM customers/.test(sql)
            ? { rows: [{ id: 1, name: 'Клієнт', phone: '+380000000777', instagram: null }] }
            : { rows: [{ id: 2, client_name: 'Лід', phone: '0000000777', instagram: null, pipeline_stage: 'contacted' }] };
    };
    try {
        const handler = routeHandler(router, 'post', '/contact-matches');
        const res = responseCapture();
        await handler(routeRequest('POST', { body: { phone: '+38 (000) 000-07-77', excludeLeadId: 5 } }), res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body.leads, [{ id: 2, clientName: 'Лід', phone: '0000000777', instagram: null, pipelineStage: 'contacted' }]);
        assert.equal(res.body.customers[0].id, 1);
        assert.equal(calls.length, 2);
        for (const call of calls) {
            assert.deepEqual(call.params.slice(0, 2), ['event_genix', '380000000777']);
            assert.ok(call.sql.includes("~ '^380[0-9]{9}$'"), 'stored phones are normalized with the shared SQL key');
            const placeholders = [...call.sql.matchAll(/\$(\d+)/g)].map(m => Number(m[1]));
            assert.equal(Math.max(...placeholders), call.params.length, 'every bound parameter is used (Postgres rejects extras)');
        }
        assert.equal(calls.find(call => /FROM leads/.test(call.sql)).params[3], 5);
        const leadsCall = calls.find(call => /FROM leads/.test(call.sql));
        assert.match(leadsCall.sql, /l\.id <> \$4/);
        assert.doesNotMatch(leadsCall.sql, /'lost'|'completed'/, 'only open leads are suggested');

        calls.length = 0;
        const empty = responseCapture();
        await handler(routeRequest('POST', { body: { phone: 'Нема' } }), empty);
        assert.deepEqual(empty.body, { success: true, customers: [], leads: [] });
        assert.equal(calls.length, 0);
    } finally {
        pool.query = original;
    }
});

test('server: quick note checks the lead business, records the note and logs no text', async () => {
    const { pool } = require('../db');
    const router = require('../routes/leads');
    const original = pool.connect;
    const calls = [];
    let failed = false;
    let existing;
    let released = 0;
    const query = async (sql, params) => {
        calls.push({ sql: String(sql), params });
        if (/SELECT id, archived_at FROM leads/.test(sql)) return { rows: params[0] === 404 ? [] : [{ id: params[0] }] };
        if (/FROM lead_interactions/.test(sql)) return { rows: existing ? [existing] : [] };
        if (failed && /UPDATE leads/.test(sql)) throw new Error('synthetic update failure');
        if (/INSERT INTO lead_interactions/.test(sql)) return { rows: [{ id: 51, lead_id: params[0], type: params[2], summary: params[3] }] };
        return { rows: [], rowCount: 1 };
    };
    pool.connect = async () => ({ query, release() { released++; } });
    try {
        const handler = routeHandler(router, 'post', '/:id/interactions');
        const res = responseCapture();
        await handler(routeRequest('POST', { params: { id: '606' }, body: { type: 'call', text: '  Передзвонити завтра  ' } }), res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.interaction.type, 'call');
        assert.equal(res.body.interaction.summary, 'Передзвонити завтра');
        assert.equal(res.body.interaction.manager_name, 'QA User');
        assert.equal(calls[0].sql, 'BEGIN');
        assert.equal(calls.at(-1).sql, 'COMMIT');
        const lock = calls.find(call => /FROM leads/.test(call.sql));
        assert.deepEqual(lock.params, [606, 'event_genix']);
        assert.match(lock.sql, /FOR UPDATE/);
        assert.ok(calls.some(call => /UPDATE leads SET last_contact_at = statement_timestamp\(\)/.test(call.sql)));

        calls.length = 0;
        const note = responseCapture();
        await handler(routeRequest('POST', { params: { id: '606' }, body: { type: 'note', text: 'Внутрішня' } }), note);
        assert.equal(note.statusCode, 200);
        assert.ok(calls.some(call => /INSERT INTO lead_interactions/.test(call.sql)), 'the note stays in the history');
        assert.equal(calls.some(call => /last_contact_at/.test(call.sql)), false, 'a note is not a contact (EG-L02)');

        const body = { type: 'call', text: 'Fixture', requestId: 'request-606' };
        const send = async payload => {
            calls.length = 0;
            const response = responseCapture();
            await handler(routeRequest('POST', { params: { id: '606' }, body: payload }), response);
            return response;
        };
        failed = true;
        assert.equal((await send(body)).statusCode, 500);
        assert.equal(calls.at(-1).sql, 'ROLLBACK');
        assert.ok(calls.some(call => /INSERT INTO lead_interactions/.test(call.sql)));
        assert.equal(released, 3);
        failed = false;
        const saved = await send(body);
        assert.equal(saved.statusCode, 200);
        assert.equal(JSON.parse(calls.find(c => /INSERT INTO lead_interactions/.test(c.sql)).params[4]).requestId, body.requestId);
        existing = saved.body.interaction;
        const retry = await send(body);
        assert.deepEqual(retry.body, saved.body);
        assert.equal(calls.some(call => /INSERT INTO|UPDATE leads/.test(call.sql)), false);
        assert.deepEqual(calls.find(call => /FROM lead_interactions/.test(call.sql)).params, [606, 7, 'event_genix', body.requestId]);
        assert.equal((await send({ ...body, text: 'Other' })).statusCode, 409);
        assert.equal(calls.some(call => /INSERT INTO|UPDATE leads/.test(call.sql)), false);
        assert.equal((await send({ ...body, requestId: [] })).statusCode, 400);
        assert.equal(calls.length, 0);
        const missing = responseCapture();
        await handler(routeRequest('POST', { params: { id: '404' }, body: { text: 'x' } }), missing);
        assert.equal(missing.statusCode, 404);
        const empty = responseCapture();
        await handler(routeRequest('POST', { params: { id: '606' }, body: { text: '   ' } }), empty);
        assert.equal(empty.statusCode, 400);
    } finally {
        pool.connect = original;
    }
    const route = read('routes/leads.js');
    assert.doesNotMatch(route, /last_contact_at = COALESCE\(last_contact_at, NOW\(\)\)/, 'stage and type changes do not touch the contact date (EG-L02)');
    assert.match(route, /log\.info\('Lead quick note saved', \{ leadId, type \}\)/);
    // X-13: manual lead creation logs only the lead id and source.
    assert.match(route, /log\.info\('Lead created', \{ leadId: lead\.id, source: lead\.source \|\| null \}\)/);
    assert.doesNotMatch(route, /Lead created: \$\{client_name\}/);
});

test('server: workspace tasks are linked to the lead or its own booking only; next step is part of PATCH (X-06, L-08)', () => {
    const route = read('routes/leads.js');
    const start = route.indexOf("router.get('/:id/workspace'");
    const end = route.indexOf('\nrouter.', start + 10);
    const block = route.slice(start, end);
    const tasksStart = block.indexOf('const taskConditions = []');
    const tasksBlock = block.slice(tasksStart, block.indexOf('const tasks = tasksResult', tasksStart));
    assert.ok(tasksStart > 0);
    assert.doesNotMatch(tasksBlock, /ILIKE/i, 'no fuzzy name/phone task matching');
    assert.match(tasksBlock, /t\.source_type = 'booking' AND t\.source_id = ANY/);
    assert.match(tasksBlock, /exactBookingIds/);
    assert.match(tasksBlock, /COALESCE\(t\.status, ''\) <> 'archived'/);
    assert.match(block, /LIMIT 50/);
    assert.match(block, /bookings\.filter\(b => b\.isLeadBooking\)\.map\(b => b\.date\)/);

    const patchStart = route.indexOf("router.patch('/:id',");
    const patchBlock = route.slice(patchStart, route.indexOf('\nrouter.', patchStart + 10));
    assert.match(patchBlock, /parseLeadNextActionPatch\(req\.body\)/);
    assert.match(patchBlock, /next_action_at/);

    const parseStart = route.indexOf('function parseLeadNextActionPatch');
    const parseEnd = route.indexOf('\nfunction leadLossReportMonth', parseStart);
    const ctx = vm.createContext({ cleanText: value => (value === null || value === undefined ? '' : String(value).trim()) });
    vm.runInContext(`const LEAD_NEXT_ACTION_MAX_LENGTH = 300;\n${route.slice(parseStart, parseEnd)}\nthis.parse = parseLeadNextActionPatch;`, ctx);
    const ok = ctx.parse({ next_action: ' Надіслати меню ', next_action_at: '2099-05-11T15:00:00.000Z' });
    assert.equal(ok.error, null);
    assert.equal(ok.text, 'Надіслати меню');
    assert.equal(ok.at, '2099-05-11T15:00:00.000Z');
    assert.equal(ctx.parse({ nextActionAt: 'not a date' }).error, 'Некоректна дата наступного кроку');
    assert.match(ctx.parse({ next_action: 'x'.repeat(301) }).error, /до 300 символів/);
    const cleared = ctx.parse({ next_action: null, next_action_at: null });
    assert.equal(cleared.textProvided && cleared.atProvided, true);
    assert.equal(cleared.text, null);
});

test('migration 463 only adds nullable next-step columns', () => {
    const sql = read('db/migrations/463_lead_next_action.sql');
    assert.match(sql, /MIGRATION_KIND: schema/);
    assert.match(sql, /SAFETY:/);
    assert.match(sql, /ROLLBACK:/);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS next_action TEXT/);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS next_action_at TIMESTAMPTZ/);
    assert.doesNotMatch(sql, /\b(DROP|DELETE|UPDATE|TRUNCATE)\b/i);
});

test('lead duplicate hint uses the shared S1 phone service', () => {
    const route = read('routes/leads.js');
    assert.match(route, /require\('\.\.\/services\/phone'\)/);
    assert.ok(!fs.existsSync(path.join(root, 'services/leadPhoneLookup.js')), 'no local phone wrapper');
    const { normalizePhone } = require('../services/phone');
    assert.equal(normalizePhone('+38 (000) 000-07-77').digits, '380000000777');
    assert.equal(normalizePhone('Нема').valid, false);
});

test('dead mailing view code and its dialog are gone from the funnel (L-11 follow-up)', () => {
    assert.doesNotMatch(source, /function loadMailing|function saveMailingEntry|function showAddMailingModal|function deleteMailingEntry|closeAddMailingModal/);
    assert.doesNotMatch(html, /id="addMailingModal"|btn-add-mailing/);
    assert.match(source, /const LEAD_VIEW_MODES = new Set\(\['table', 'kanban'\]\);/);
    assert.doesNotMatch(source, /Контакт додано до розсилки/);
});

test('deal picker lists both reasons, cancel saves only the stage, reopening allows a deliberate choice', async t => {
    const h = harness(t, { ui: true });
    const choices = [
        { id: 701, name: 'First', phone_match: true },
        { id: 702, name: 'Second', instagram_match: true }
    ];
    const dialogs = [];
    h.window.HTMLDialogElement.prototype.showModal = function () { dialogs.push(this); };
    h.window.HTMLDialogElement.prototype.close = function (value) {
        this.returnValue = value;
        this.dispatchEvent(new h.window.Event('close'));
    };
    h.setHandler(r => {
        if (r.method === 'PATCH') return jsonResponse({
            success: true, lead: { id: 605, pipeline_stage: 'deal' }, customerLinkMode: 'choice_required', customerChoices: choices
        });
        if (r.method === 'POST') return jsonResponse({ success: true, customer: { id: 702, name: 'Second' } });
        return jsonResponse({ success: true, workspace: workspace(605, { customerChoices: choices }) });
    });
    await h.app.editLead(605);
    h.document.getElementById('leadPipelineStage').value = 'deal';
    const pending = h.app.saveLead();
    await h.flush();
    const buttons = [...dialogs[0].querySelectorAll('button')];
    assert.match(buttons[0].textContent, /701.*First.*телефон/);
    assert.match(buttons[1].textContent, /702.*Second.*Instagram/);
    assert.deepEqual(h.mutations().map(r => r.method), ['PATCH']);
    buttons.at(-1).click();
    await pending;
    assert.equal(h.mutations().length, 1);
    await h.app.openLeadWorkspace(605);
    assert.match(h.document.body.textContent, /Уточніть клієнта/);
    const retry = h.app.createLeadCustomerCard(605);
    await h.flush();
    dialogs[1].querySelectorAll('button')[1].click();
    await retry;
    assert.deepEqual(h.mutations().map(r => r.method), ['PATCH', 'POST']);
    assert.match(h.mutations()[1].url, /605\/link-customer/);
    assert.deepEqual(JSON.parse(h.mutations()[1].body), { customerId: 702, fromLeadChoices: true, businessContext: 'event_genix' });
});

test('kanban uses the server choices and never falls back to a card after a rejected pick', async t => {
    const h = harness(t, { ui: true });
    h.window.HTMLDialogElement.prototype.showModal = function () {
        this.returnValue = '702';
        this.dispatchEvent(new h.window.Event('close'));
    };
    h.setHandler(r => r.method === 'PATCH' ? jsonResponse({
        success: true, lead: { id: 605, pipeline_stage: 'deal' }, customerLinkMode: 'choice_required',
        customerChoices: [{ id: 701, name: 'One' }, { id: 702, name: 'Two' }]
    }) : jsonResponse({ success: false, code: 'lead_customer_changed' }, false));
    assert.equal(await h.app.updateLeadStage(605, 'deal'), true);
    assert.deepEqual(h.mutations().map(r => r.method), ['PATCH', 'POST']);
    assert.equal(JSON.parse(h.mutations()[1].body).customerId, 702);
    assert.ok(h.notifications.some(([text]) => /Перевірте вибір/.test(text)));
});

test('linked conflict: both cards appear, cancel keeps the stage and a deliberate alternative includes seen links', async t => {
    const h = harness(t, { ui: true });
    const choices = [
        { id: 702, name: 'Prior', linked: true },
        { id: 701, name: 'Alternative', phone_match: true }
    ];
    const dialogs = [];
    h.window.HTMLDialogElement.prototype.showModal = function () { dialogs.push(this); };
    h.window.HTMLDialogElement.prototype.close = function (value) {
        this.returnValue = value;
        this.dispatchEvent(new h.window.Event('close'));
    };
    h.setHandler(r => {
        if (r.method === 'PATCH') return jsonResponse({
            success: true, lead: { id: 605, pipeline_stage: 'deal' }, customerLinkMode: 'choice_required', customerChoices: choices
        });
        if (r.method === 'POST') return jsonResponse({ success: true, customer: { id: 701 }, mode: 'linked_existing' });
        return jsonResponse({ success: true, workspace: workspace(605, { customerChoices: choices }) });
    });
    const move = h.app.updateLeadStage(605, 'deal');
    await h.flush();
    const buttons = [...dialogs[0].querySelectorAll('button')];
    assert.equal(buttons.length, 3);
    assert.match(buttons[0].textContent, /702.*Prior.*вже прив’язано/);
    assert.match(buttons[1].textContent, /701.*Alternative.*телефон/);
    buttons[2].click();
    assert.equal(await move, true);
    assert.deepEqual(h.mutations().map(r => r.method), ['PATCH']);
    assert.ok(h.notifications.some(([text]) => /прив’язки залишено без змін/.test(text)));
    await h.app.openLeadWorkspace(605);
    const choose = h.app.createLeadCustomerCard(605);
    await h.flush();
    dialogs[1].querySelectorAll('button')[1].click();
    assert.equal(await choose, true);
    assert.deepEqual(h.mutations().map(r => r.method), ['PATCH', 'POST']);
    assert.deepEqual(JSON.parse(h.mutations()[1].body), {
        customerId: 701, fromLeadChoices: true, confirmedLinkedIds: [702], businessContext: 'event_genix'
    });
    assert.equal((await h.window.chooseLeadBookingCustomer([choices[0]])).id, 702);
    assert.equal(dialogs.length, 2);
});

test('booking: a conflicting match needs the observed links and must still match the locked lead', async () => {
    const { prepareLeadWrite } = require('../services/leadBookingWrite');
    const choices = [{ id: 702, linked: true }, { id: 701, phone_match: true }];
    let phone = '0000000001';
    const fake = { async query(sql, params) {
        if (/SELECT l\.\*, l\.event_date/.test(sql)) return { rows: [{ id: 605, phone: '+380000000001' }] };
        if (/SELECT details FROM lead_interactions|SELECT b.id, b.status/.test(sql)) return { rows: [] };
        if (/WITH candidates AS/.test(sql)) return { rows: choices };
        if (/SELECT c.id, c.name, c.phone/.test(sql)) return { rows: [{ id: params[0], phone }], rowCount: 1 };
        assert.fail('unexpected query');
    } };
    const prepare = body => prepareLeadWrite(fake, { leadId: 605, ...body }, 'event_genix', { id: 12, role: 'manager' });
    await assert.rejects(prepare({}), { code: 'lead_customer_choice_required' });
    const prior = { customerId: 702, leadCustomerChoice: 'existing' };
    await assert.rejects(prepare(prior), { code: 'lead_customer_changed' });
    assert.equal((await prepare({ ...prior, confirmedLinkedIds: [702] })).leadId, 605);
    const draft = { customerId: 701, leadCustomerChoice: 'existing' };
    await assert.rejects(prepare(draft), { code: 'lead_customer_changed' });
    await assert.rejects(prepare({ ...draft, confirmedLinkedIds: [777] }), { code: 'lead_customer_changed' });
    const booking = read('js/booking.js');
    const start = booking.indexOf('const leadSession = AppState.leadConversionContext;', booking.indexOf('// v15.1+: CRM customer'));
    const end = booking.indexOf('// v33.8.0: Certificate code', start);
    assert.ok(start >= 0 && end > start);
    const obj = { customerId: 701 };
    vm.runInNewContext(booking.slice(start, end), { obj, AppState: {
        leadConversionContext: { leadId: 605, customerId: 701, choices }
    } });
    assert.deepEqual(plain(obj.confirmedLinkedIds), [702]);
    assert.equal((await prepare(obj)).leadId, 605);
    phone = '0000000003';
    await assert.rejects(prepare(obj), { code: 'lead_customer_changed' });
});

for (const ambiguous of [false, true]) {
    test('kanban refreshes both columns after dismissing ' + (ambiguous ? 'a required customer choice' : 'the card offer'), async t => {
        const h = harness(t, { ui: true });
        const find = selector => h.document.querySelector(selector);
        const column = stage => find(`.kanban-column[data-stage="${stage}"]`);
        const counts = () => ['contacted', 'deal'].map(stage => column(stage).querySelector('.kanban-count').textContent);
        h.window.eval(`
            currentView = 'kanban';
            currentFilter = '';
            leadsData = [
                { id: 605, client_name: 'Fixture', pipeline_stage: 'contacted', updated_at: '2099-01-01T00:00:00Z' },
                { id: 606, client_name: 'Other', pipeline_stage: 'deal' }
            ];
            leadKanbanPagination = { contacted: { total: 5 }, deal: { total: 8 } };
            renderKanban();
        `);
        const untouched = column('new');
        assert.ok(untouched);
        assert.deepEqual(counts(), ['1 / 5', '1 / 8']);
        h.window.HTMLDialogElement.prototype.showModal = function () {};
        h.window.HTMLDialogElement.prototype.close = function (value) {
            this.returnValue = value;
            this.dispatchEvent(new h.window.Event('close'));
        };
        const result = ambiguous ? {
            customerLinkMode: 'choice_required',
            customerChoices: [{ id: 701, name: 'Prior', linked: true }, { id: 702, name: 'Other', phone_match: true }]
        } : { customerLinkMode: 'already_linked', customer: { id: 701, name: 'Prior' } };
        h.setHandler(r => r.method === 'PATCH' ? jsonResponse({
            success: true, lead: { id: 605, pipeline_stage: 'deal', updated_at: '2099-01-02T00:00:00Z' }, ...result
        }) : jsonResponse({ returnLater: { due: 3 } }));
        const move = h.app.updateLeadStage(605, 'deal');
        await h.flush();
        const cancel = find(ambiguous ? 'dialog.confirm-dialog .confirm-cancel' : '.confirm-overlay .confirm-cancel');
        assert.equal(cancel?.textContent, ambiguous ? 'Повернутись' : 'Пізніше');
        if (ambiguous) {
            assert.match(find('dialog.confirm-dialog').textContent, /701.*Prior.*702.*Other/);
            assert.equal(find('.confirm-overlay'), null);
        }
        assert.equal(h.requests.length, 1);
        cancel.click();
        assert.equal(await move, true);
        await h.flush();
        assert.deepEqual(h.requests.map(r => [r.method, r.url.split('?')[0]]), [
            ['PATCH', '/api/leads/605/stage'], ['GET', '/api/leads/stats']
        ]);
        assert.deepEqual(counts(), ['0 / 4', '2 / 9']);
        assert.equal(column('new'), untouched);
        assert.equal(h.document.querySelectorAll('.kanban-card[data-id="605"]').length, 1);
        const card = column('deal').querySelector('.kanban-card[data-id="605"]');
        assert.equal(card.dataset.updatedAt, '2099-01-02T00:00:00Z');
        assert.equal(card.classList.contains('is-stage-pending'), false);
        assert.equal(find('#leadsStats .lead-queue-summary-due')?.textContent, 'сьогодні 3');
        assert.equal(find('dialog.confirm-dialog, .confirm-overlay:not(.confirm-exit)'), null);
    });
}
