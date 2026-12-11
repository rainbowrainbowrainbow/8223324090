'use strict';

// Staff card save model (TEAM-001, 002, 004, 005, 009): the real
// js/hr-team/card-save.js runs in a VM with only its collaborators stubbed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n?/g, '\n');
const SAVE_SOURCE = read('js/hr-team/card-save.js');

const BAR_MARKUP = ['main', 'work', 'payroll'].map(tab => {
    const id = { main: 'editSave', work: 'editSaveWork', payroll: 'editPayrollSchemeSave' }[tab];
    return `<div data-staff-save-bar="${tab}" data-save-state="idle">
        <strong data-save-bar-status></strong>
        <button type="button" data-save-bar-cancel disabled>Скасувати</button>
        <button type="button" id="${id}" disabled>Зберегти зміни</button>
    </div>`;
}).join('');

function createHarness({ responses = [] } = {}) {
    const dom = new JSDOM(`<!doctype html><body>
        <div id="staffEditModal" data-catalog-state="ready">
            <input id="editStaffName" value="Іван Тест">
            <input id="editPhotoUrl" value="">
            <small id="editPhotoClearHint" hidden></small>
            ${BAR_MARKUP}
        </div></body>`);
    const requests = [];
    const counters = { loadTeam: 0, refreshedCards: [], operationalRefreshes: 0 };
    const baselines = new Map();
    const snapshots = new Map();
    const context = vm.createContext({
        console,
        document: dom.window.document,
        window: dom.window,
        Map,
        Set,
        Promise,
        JSON,
        Date,
        setTimeout,
        teamStaff: [{ id: 7, name: 'Іван Тест', position: 'Аніматор' }],
        staffProfileScopeBaselines: baselines,
        staffProfileScopeFieldSnapshot: scope => snapshots.get(scope) || new Map(),
        parkStaffProfileEditableFields: null,
        hrFetch: async (url, options) => {
            requests.push({
                url,
                method: options.method,
                revision: options.headers['X-Staff-Profile-Revision'],
                body: JSON.parse(options.body)
            });
            // Let the next queued write start only after this response landed.
            await new Promise(resolve => setTimeout(resolve, 5));
            const next = responses.shift();
            return typeof next === 'function' ? next(requests.at(-1)) : next;
        },
        mergeFreshStaffProfile: data => data,
        refreshStaffTeamCard: staffId => { counters.refreshedCards.push(Number(staffId)); return true; },
        loadTeam: async () => { counters.loadTeam += 1; },
        refreshHrOperationalViews: async () => { counters.operationalRefreshes += 1; },
        activeEditStaffId: () => 7,
        staffProfileSaveIsCurrent: () => () => true,
        isActiveStaffEditLoad: () => true,
        canUseHrCapability: () => true,
        showNotification: () => {},
        announceStaffProfileStatus: () => {},
        syncStaffProfileHeaderName: () => {},
        markStaffProfileScopeFieldsClean: () => {},
        staffProfileDirtyScopes: () => [],
        runStaffProfileAction: async (_button, _labels, action) => action(),
        staffProfileHasNameParts: () => false
    });
    vm.runInContext('var staffProfileRevision = 1;', context);
    vm.runInContext(SAVE_SOURCE, context, { filename: 'js/hr-team/card-save.js' });
    // Function declarations win over the stub above; restore the stub after load.
    context.staffProfileHasNameParts = () => false;
    return { context, dom, requests, counters, baselines, snapshots };
}

test('two quick saves are sent one after another with the revision from the first response', async () => {
    const harness = createHarness({
        responses: [
            request => ({ success: true, data: { id: 7, notes: request.body.notes, profile_revision: 2 } }),
            request => ({ success: true, data: { id: 7, phone: request.body.phone, profile_revision: 3 } })
        ]
    });
    const { context, requests, counters } = harness;
    const first = context.updateStaffProfileFields(7, { notes: 'перша' });
    const second = context.updateStaffProfileFields(7, { phone: '+380501112233' });
    const [a, b] = await Promise.all([first, second]);

    assert.equal(a.success, true);
    assert.equal(b.success, true);
    assert.deepEqual(requests.map(item => item.revision), ['1', '2'],
        'the second PUT must carry the revision the first response returned');
    assert.equal(vm.runInContext('staffProfileRevision', context), 3);
    assert.deepEqual(counters.refreshedCards, [7, 7], 'each write patches only the one list card');
    assert.equal(counters.loadTeam, 0, 'a write never reloads the whole team');
});

test('a failed write does not stall the queue for the next one', async () => {
    const harness = createHarness({
        responses: [
            () => { throw new Error('offline'); },
            () => ({ success: true, data: { id: 7, notes: 'ok', profile_revision: 5 } })
        ]
    });
    const { context, requests } = harness;
    const failed = await context.updateStaffProfileFields(7, { notes: 'x' });
    const next = await context.updateStaffProfileFields(7, { notes: 'ok' });
    assert.equal(failed.success, false);
    assert.match(failed.error, /звʼязку/);
    assert.equal(next.success, true);
    assert.equal(requests.length, 2);
});

test('an empty body never sends PUT {}', async () => {
    const { context, requests } = createHarness();
    const result = await context.updateStaffProfileFields(7, {});
    assert.equal(result.success, true);
    assert.equal(result.noChanges, true);
    assert.equal(requests.length, 0);

    // saveStaffEdit on an untouched card builds an empty diff and stops there.
    context.buildStaffMainPayload = () => ({ name: 'Іван Тест' });
    context.buildChangedStaffPayload = () => ({ body: {}, submittedFields: [] });
    const saved = await context.saveStaffEdit({ scope: 'main' });
    assert.equal(saved.noChanges, true);
    assert.equal(requests.length, 0);
});

test('a main save patches the list card and never calls loadTeam', async () => {
    const harness = createHarness({
        responses: [request => ({ success: true, data: { id: 7, ...request.body, profile_revision: 2 } })]
    });
    const { context, requests, counters } = harness;
    context.buildChangedStaffPayload = () => ({ body: { position: 'Ведучий' }, submittedFields: ['position'] });
    const result = await context.saveStaffEdit({ scope: 'main' });
    await new Promise(resolve => setTimeout(resolve, 0));

    assert.equal(result.success, true);
    assert.deepEqual(requests.map(item => item.body), [{ position: 'Ведучий' }]);
    assert.equal(counters.loadTeam, 0);
    assert.deepEqual(counters.refreshedCards, [7, 7]);
    assert.equal(counters.operationalRefreshes, 1, 'other HR views refresh in the background');
    assert.equal(context.teamStaff.length, 1, 'teamStaff stays filled while the card is open');
});

test('client validation stops a too-long or empty name before the request', async () => {
    const { context, requests } = createHarness();
    const errors = [];
    context.setStaffProfileFieldError = (field, message) => errors.push([field, message]);
    context.buildChangedStaffPayload = () => ({ body: { name: 'я'.repeat(101) }, submittedFields: ['name'] });
    const tooLong = await context.saveStaffEdit({ scope: 'main' });
    assert.equal(tooLong.validation, true);
    assert.deepEqual(errors, [['name', 'Не більше 100 символів.']]);

    context.buildChangedStaffPayload = () => ({ body: { name: '  ' }, submittedFields: ['name'] });
    const empty = await context.saveStaffEdit({ scope: 'main' });
    assert.equal(empty.validation, true);
    assert.equal(errors.at(-1)[1], 'Заповніть це поле.');
    assert.equal(requests.length, 0);
});

test('the save bar is disabled when clean and counts changes when dirty', () => {
    const { context, dom, baselines, snapshots } = createHarness();
    const doc = dom.window.document;
    const button = doc.getElementById('editSaveWork');
    const bar = doc.querySelector('[data-staff-save-bar="work"]');
    const cancel = bar.querySelector('[data-save-bar-cancel]');
    const status = bar.querySelector('[data-save-bar-status]');

    baselines.set('work', new Map([['editStaffNotes', ''], ['editStaffPhone', '']]));
    snapshots.set('work', new Map([['editStaffNotes', ''], ['editStaffPhone', '']]));
    context.updateStaffProfileSaveBars();
    assert.equal(button.disabled, true);
    assert.equal(cancel.disabled, true);
    assert.equal(status.textContent, 'Змін немає');
    assert.equal(bar.dataset.saveState, 'clean');

    snapshots.set('work', new Map([['editStaffNotes', 'нове'], ['editStaffPhone', '+380']]));
    context.updateStaffProfileSaveBars();
    assert.equal(button.disabled, false);
    assert.equal(cancel.disabled, false);
    assert.equal(status.textContent, '2 зміни не збережено');
    assert.equal(bar.dataset.saveState, 'dirty');

    // Roles and shift preferences count towards the same Work bar.
    baselines.set('roles', new Map([['role:1', 'a']]));
    snapshots.set('roles', new Map([['role:1', 'b']]));
    context.updateStaffProfileSaveBars();
    assert.equal(status.textContent, '3 зміни не збережено');

    // The catalog blocks the Work bar even with a draft.
    doc.getElementById('staffEditModal').dataset.catalogState = 'error';
    context.updateStaffProfileSaveBars();
    assert.equal(button.disabled, true);
    assert.equal(cancel.disabled, false, 'cancel still works while saving is blocked');
});

test('a successful tab save shows the saved time and returns the bar to clean', async () => {
    const harness = createHarness({
        responses: [request => ({ success: true, data: { id: 7, ...request.body, profile_revision: 2 } })]
    });
    const { context, dom, baselines, snapshots } = harness;
    const doc = dom.window.document;
    baselines.set('main', new Map([['editStaffName', 'Іван Тест']]));
    snapshots.set('main', new Map([['editStaffName', 'Іван Новий']]));
    context.buildChangedStaffPayload = () => ({ body: { name: 'Іван Новий' }, submittedFields: ['name'] });
    context.markStaffProfileScopeFieldsClean = () => {
        baselines.set('main', new Map([['editStaffName', 'Іван Новий']]));
    };
    context.clearStaffProfileFieldErrors = () => {};
    context.staffProfileDirtyScopes = () => (context.staffProfileScopeChangeCount('main') ? ['main'] : []);
    await context.saveStaffProfileTab('main');
    context.updateStaffProfileSaveBars();

    const status = doc.querySelector('[data-staff-save-bar="main"] [data-save-bar-status]');
    assert.match(status.textContent, /^Збережено о \d{2}:\d{2}$/);
    assert.equal(doc.getElementById('editSave').disabled, true);
});

test('conflict messages name changed fields by human labels', () => {
    const { context } = createHarness();
    const external = context.staffProfileExternalChanges(
        { phone: '+380501', notes: 'a', hourly_rate: '120' },
        { phone: '+380999', notes: 'a', hourly_rate: 120 }
    );
    assert.deepEqual([...external], ['phone']);
    const message = context.staffProfileConflictMessage(['phone'], ['notes']);
    assert.match(message, /Телефон/i);
    assert.doesNotMatch(message, /\bphone\b/);
});
