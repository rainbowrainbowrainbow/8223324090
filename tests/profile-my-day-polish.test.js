'use strict';

// Regressions from the «Мій день» polish: false zeroes, double saves, time zones, device names.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const flush = () => new Promise(resolve => setImmediate(resolve));

function loadProfile() {
    const storage = () => {
        const state = new Map();
        return {
            getItem: key => (state.has(key) ? state.get(key) : null),
            setItem: (key, value) => state.set(key, String(value)),
            removeItem: key => state.delete(key)
        };
    };
    const sandbox = {
        console, URL, URLSearchParams, setTimeout, clearTimeout, queueMicrotask,
        fetch: async () => { throw new Error('unexpected fetch'); },
        getAuthHeaders: () => ({}),
        handleAuthError: () => false,
        document: { addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
        localStorage: storage(),
        sessionStorage: storage(),
        navigator: {},
        window: null
    };
    sandbox.window = sandbox;
    sandbox.addEventListener = () => {};
    sandbox.TaskModePolicy = require('../js/task-mode-policy');
    vm.createContext(sandbox);
    for (const file of ['task-ui-shared.js', 'profile-my-day.js', 'profile-page.js']) {
        vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', file), 'utf8'), sandbox);
    }
    return sandbox;
}

test('an answer for a business that is no longer open is replaced by a fresh load, not by an empty day', async () => {
    const ctx = loadProfile();
    const calls = [];
    ctx.__request = () => new Promise(resolve => calls.push(resolve));
    ctx.__scope = 'before';
    vm.runInContext(`
        isOwnProfile = true;
        activeTab = 'myday';
        apiGetScopedJson = () => __request();
        cabinetHrReminderScope = () => __scope;
    `, ctx);
    const result = vm.runInContext('loadMyCabinetProjection()', ctx);
    ctx.__scope = 'after';
    const answer = id => ({ planning: { today: [{ id, title: `Task ${id}` }], overdue: [], future: [] }, meta: {} });
    calls[0](answer(1));
    await flush();
    assert.equal(calls.length, 2, 'the day is asked for again in the business that is open now');
    calls[1](answer(2));
    const projection = await result;
    assert.equal(projection.planning.today[0].id, 2);
    assert.equal(vm.runInContext('myCabinetData.planning.today[0].id', ctx), 2);
});

test('a success answer cut off while its body is read is an error with a retry, not a day with zero tasks', async () => {
    const abort = () => Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
    const cases = [
        [() => Promise.reject(abort()), /Час очікування задач вичерпано/],
        [() => Promise.reject(new TypeError('network error')), /надійшла не повністю/],
        [async () => JSON.parse('{"planning":{"today":[{"id":1'), /надійшла не повністю/]
    ];
    for (const [readBody, message] of cases) {
        const ctx = loadProfile();
        ctx.fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: readBody });
        vm.runInContext("isOwnProfile = true; activeTab = 'myday';", ctx);
        assert.equal(await vm.runInContext('loadMyCabinetProjection()', ctx), null);
        assert.equal(vm.runInContext('myCabinetLoadState', ctx), 'error');
        const notice = vm.runInContext('renderCabinetLoadNotice()', ctx);
        assert.match(notice, message);
        assert.match(notice, /Спробувати знову/);
    }
});

test('a failed answer without a readable body still reports its status', async () => {
    const ctx = loadProfile();
    ctx.fetch = async () => ({
        ok: false, status: 502, headers: { get: () => null }, json: async () => JSON.parse('<html>')
    });
    await assert.rejects(vm.runInContext("apiGetScopedJson('/tasks/1')", ctx), { message: 'HTTP 502', status: 502 });
});

test('without data and without an error My Day shows loading instead of an empty list', () => {
    const ctx = loadProfile();
    const html = vm.runInContext(`
        isOwnProfile = true;
        myCabinetData = null;
        myCabinetLoadState = 'idle';
        myCabinetLoadError = '';
        renderParkMyDayWorkspace() + renderCabinetLoadNotice();
    `, ctx);
    assert.match(html, /cabinet-task-card--skeleton/);
    assert.match(html, /Завантажую Мій день/);
});

test('the control badge says the count failed instead of staying on an endless ellipsis', async () => {
    const ctx = loadProfile();
    let requests = 0;
    ctx.__request = async () => { requests += 1; throw new Error('offline'); };
    vm.runInContext(`
        isOwnProfile = true;
        activeTab = 'myday';
        apiGetScopedJson = () => __request();
    `, ctx);
    await vm.runInContext('loadProfileControlCount()', ctx);
    assert.equal(requests, 2, 'one automatic retry');
    assert.match(vm.runInContext('renderProfileSecondaryTabs()', ctx), /Кількість не завантажилась/);
});

test('saving the avatar letter blocks a second click and restores the button after a failure', async () => {
    const ctx = loadProfile();
    const pending = [];
    const notices = [];
    ctx.__patch = () => new Promise(resolve => pending.push(resolve));
    ctx.showNotification = (message, type) => notices.push({ message, type });
    ctx.__button = { disabled: false, textContent: 'Зберегти літеру' };
    vm.runInContext('apiPatch = () => __patch(); profileData = { user: {} };', ctx);
    const first = vm.runInContext("saveProfileAvatar('initials', __button)", ctx);
    void vm.runInContext("saveProfileAvatar('initials', __button)", ctx);
    assert.equal(pending.length, 1);
    assert.equal(ctx.__button.disabled, true);
    assert.equal(ctx.__button.textContent, 'Зберігаємо...');
    pending[0]({ error: 'Немає зв’язку' });
    await first;
    assert.equal(ctx.__button.disabled, false);
    assert.equal(ctx.__button.textContent, 'Зберегти літеру');
    assert.equal(notices[0].type, 'error');
});

test('device names cover Linux browsers and program logins', () => {
    const ctx = loadProfile();
    const label = device => ctx.sessionDeviceLabel({ device_info: device });
    assert.equal(label('Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0'), 'Linux браузер');
    assert.equal(label('Mozilla/5.0 (Linux; Android 15) Chrome/140.0'), 'Мобільний браузер');
    assert.equal(label('node'), 'Програмний вхід');
    assert.equal(label('Mozilla/5.0 (Windows NT 10.0)'), 'Windows браузер');
});

test('deadline and reminder fields are Kyiv time on any device', () => {
    const { ProfileMyDay } = loadProfile();
    assert.equal(ProfileMyDay.kyivDateTimeToIso('2026-12-11T20:00'), '2026-12-11T18:00:00.000Z');
    assert.equal(ProfileMyDay.kyivDateTimeToIso('2026-07-11T20:00'), '2026-07-11T17:00:00.000Z');
    // The clock goes back at 04:00 on 25 October and forward at 03:00 on 29 March.
    assert.equal(ProfileMyDay.kyivDateTimeToIso('2026-10-25T05:00'), '2026-10-25T03:00:00.000Z');
    assert.equal(ProfileMyDay.kyivDateTimeToIso('2026-03-29T04:30'), '2026-03-29T01:30:00.000Z');
    const source = fs.readFileSync(path.join(ROOT, 'js', 'profile-my-day.js'), 'utf8');
    assert.doesNotMatch(source, /місцевий час/);
});

test('moving a task that has only a date does not give it a time of day, and a timed one keeps its hour', async () => {
    const ctx = loadProfile();
    const sent = [];
    const shown = [];
    ctx.__post = async (_path, body) => { sent.push(JSON.parse(JSON.stringify(body))); return { success: true }; };
    ctx.__show = message => shown.push(message);
    vm.runInContext(`
        apiPost = __post;
        showNotification = __show;
        notifyTaskWidgetsChanged = () => {};
        findCabinetTask = id => id === 1 ? { id, date: '2030-05-01' } : { id, date: '2030-05-01', deadline: '2030-05-01T07:00:00Z' };
    `, ctx);
    await ctx.rescheduleCabinetTask(1, 'custom', { date: '2030-05-02', refresh: false });
    await ctx.rescheduleCabinetTask(2, 'custom', { date: '2030-05-02', refresh: false });
    assert.equal(sent[0].dateOnly, '2030-05-02');
    assert.equal('deadline' in sent[0], false);
    assert.equal(sent[1].deadline, '2030-05-02T10:00:00+03:00');
    assert.equal(shown[0], 'Задачу перенесено на 02.05.2030');
});

test('choosing a new owner tells a failed load apart from an empty list', async () => {
    const ctx = loadProfile();
    ctx.formModal = async () => { throw new Error('unexpected form'); };
    vm.runInContext('apiGet = async () => null;', ctx);
    await assert.rejects(ctx.reassignCabinetPostponementTask(1), /Не вдалося завантажити список виконавців/);
    vm.runInContext('apiGet = async () => ({ users: [] });', ctx);
    await assert.rejects(ctx.reassignCabinetPostponementTask(1), /Немає доступних виконавців/);
});

test('closing a task by going back drops its linked date without waiting for the board', async () => {
    const ctx = loadProfile();
    const listeners = {};
    ctx.addEventListener = (name, handler) => { listeners[name] = handler; };
    ctx.location = { search: '?tab=myday', pathname: '/profile', hash: '', href: 'https://crm.test/profile?tab=myday', origin: 'https://crm.test' };
    ctx.history = { state: {}, replaceState() {}, pushState() {} };
    ctx.localStorage.setItem('pzp_dark_mode', 'false');
    await vm.runInContext(`
        apiVerifyToken = async () => ({ id: 1 });
        syncProfileTabToUrl = applyProfileControlViewFromUrl = applyProfilePeriodFromUrl = () => {};
        loadProfileData = async () => {};
        renderProfile = loadProfileControlCount = () => {};
        initProfilePage();
    `, ctx);
    assert.equal(typeof listeners.popstate, 'function');
    vm.runInContext(`
        activeTab = 'myday';
        myDayLinkedDate = '2026-12-28';
        switchTab = () => new Promise(() => {}); // the board is still on its way
        syncMyDayTaskDialog = () => { myDayLinkedDate = null; };
    `, ctx);
    void listeners.popstate();
    await flush();
    assert.equal(vm.runInContext('myDayLinkedDate', ctx), null);
});

test('the profile asks for rights only in a ready business and does not open without them', async () => {
    for (const [status, answer, asked, opened] of [['ready', {}, 1, 1], ['ready', null, 1, 0], ['no_membership', {}, 0, 0]]) {
        const ctx = loadProfile();
        ctx.addEventListener = () => {};
        ctx.location = { search: '?tab=myday', pathname: '/profile', hash: '', href: 'https://crm.test/profile?tab=myday', origin: 'https://crm.test' };
        ctx.history = { state: {}, replaceState() {}, pushState() {} };
        ctx.localStorage.setItem('pzp_dark_mode', 'false');
        ctx.AppState = {};
        const main = { appendChild() {} };
        ctx.document.getElementById = id => (id === 'main-content' ? main : null);
        ctx.document.createElement = () => ({});
        ctx.qa = { status, answer, asked: 0, opened: 0 };
        await vm.runInContext(`
            apiVerifyToken = async () => ({ id: 1, accessContext: { status: qa.status } });
            hydrateBusinessOperatingProfile = async () => {};
            requireActionPermissions = async () => { qa.asked += 1; return qa.answer; };
            showAuthenticatedPageShell = canOpenOrganizationSettings = () => false;
            syncProfileTabToUrl = applyProfileControlViewFromUrl = applyProfilePeriodFromUrl = () => {};
            loadProfileData = async () => { qa.opened += 1; };
            renderProfile = loadProfileControlCount = () => {};
            initProfilePage();
        `, ctx);
        assert.deepEqual([ctx.qa.asked, ctx.qa.opened], [asked, opened], `${status} ${answer ? 'with' : 'without'} rights`);
        assert.equal(/Вибрати бізнес/.test(main.innerHTML || ''), status !== 'ready');
    }
});

test('a lost connection during a security change says that the outcome is unknown', async () => {
    const ctx = loadProfile();
    ctx.fetch = async () => { throw new TypeError('Failed to fetch'); };
    const result = await ctx.profileSecurityFetch('/auth/password', { method: 'PUT' }, 'Невідомо, чи пароль змінено');
    assert.deepEqual({ ...result }, { success: false, error: 'Невідомо, чи пароль змінено' });
    const source = fs.readFileSync(path.join(ROOT, 'js', 'profile-page.js'), 'utf8');
    assert.match(source, /Невідомо, чи пароль змінено: спробуйте увійти з новим\./);
    assert.match(source, /Невідомо, чи сесії завершено: перевірте список пристроїв\./);
});

test('old links to the results open the month, which shows the pay first', () => {
    const ctx = loadProfile();
    assert.equal(ctx.normalizeProfileTaskTab('results'), 'salary');
    assert.equal(ctx.normalizeProfileTaskTab('mytasks'), 'myday');
    assert.deepEqual([...vm.runInContext('Object.keys(PROFILE_EMPLOYEE_SECTIONS)', ctx)], ['salary', 'results']);
});

test('the same HR question about several dates is one line', async () => {
    const source = fs.readFileSync(path.join(ROOT, 'js', 'profile-employee-views.js'), 'utf8');
    const { createEmployeeRenderers } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
    const { renderSalary } = createEmployeeRenderers({
        escapeHtml: String, profileEmployeeDateText: String, profileEmployeeMoney: String,
        profileEmployeeNumber: String, profileProfessionByKey: () => null, profileRoleLabel: String
    });
    const lines = issues => [...renderSalary({ month: '2026-12', state: 'ready', status: 'preview', issues })
        .matchAll(/<li>(HR має[^<]*)<\/li>/g)].map(match => match[1]);
    const day = (type, date) => ({ type, from: date, to: date });
    assert.deepEqual(lines([day('review', '2026-12-14'), day('review', '2026-12-03'), day('review', '2026-12-08'), day('review', '2026-12-03')]),
        ['HR має перевірити умови нарахування за 3, 8 і 14 грудня.']);
    assert.deepEqual(lines([day('attendance', '2026-12-05'), day('review', '2026-12-05'), { type: 'review' }]), [
        'HR має звірити дані табеля за 5 грудня.', 'HR має перевірити умови нарахування за 5 грудня.',
        'HR має перевірити умови нарахування за цей місяць.']);
    assert.deepEqual(lines([{ type: 'leave', from: '2026-12-01', to: '2026-12-04' }, { type: 'leave', from: '2026-12-30', to: '2027-01-02' }]),
        ['HR має погодити оплату днів відсутності за 1–4 грудня; 30 грудня – 2 січня.']);
    assert.deepEqual(lines([{ type: 'constructor' }]), ['HR має перевірити умови нарахування за цей місяць.']);
});
