const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'js', 'content-page.js'), 'utf8');

// Friday 2026-12-25, noon in Kyiv
const NOW = Date.UTC(2026, 11, 25, 10, 0);

const POSTS = [
    { id: 6, title: 'Approved', revision: '101', approvalCurrent: true, status: 'approved', platforms: ['telegram'] },
    { id: 7, title: 'Partial', revision: '102', approvalCurrent: true, status: 'partial',
        delivery: { telegram: 'published', facebook: 'failed', instagram: 'unknown' } },
    { id: 1, title: 'First week', status: 'draft', platforms: ['telegram'], week_number: 49, year: 2026, day_of_week: 2 },
    { id: 2, title: 'Christmas', status: 'scheduled', platforms: ['instagram'], week_number: 52, year: 2026, day_of_week: 5,
        scheduled_at: '2026-12-25T08:30:00.000Z' },
    { id: 3, title: 'Last day', status: 'scheduled', platforms: ['telegram'], week_number: 53, year: 2026, day_of_week: 4 },
    { id: 4, title: 'November day', status: 'draft', platforms: ['telegram'], week_number: 49, year: 2026, day_of_week: 1 },
    { id: 5, title: 'Summer', status: 'scheduled', platforms: [], week_number: 28, year: 2026, day_of_week: 3,
        scheduled_at: '2026-07-08T07:00:00.000Z' }
];

async function settle() {
    for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve));
}

async function createPage() {
    const fields = ['postTitle', 'postBody', 'postTopic', 'postHashtags', 'postSchedule', 'postNotes', 'postId']
        .map(id => `<input id="${id}">`).join('');
    const dom = new JSDOM(`<!doctype html><body>
        <span id="weekLabel"></span>
        <button class="content-view-btn active" data-view="week"></button>
        <button class="content-view-btn" data-view="month"></button>
        <div id="weekStats"></div><div id="calendarGrid"></div>
        <div id="postModal">${fields}<h2 id="modalTitle"></h2><div id="postStatusDisplay"></div>
            <span id="postCurrentStatus"></span><div id="modalPlatforms"></div><div id="modalActions"></div></div>
    </body>`, { url: 'https://crm.test/content', runScripts: 'outside-only' });
    const { window } = dom;
    const requests = [];
    window.localStorage.setItem('pzp_token', 'test');
    window.fetch = async (url, opts = {}) => {
        const parsed = new URL(url, 'https://crm.test');
        requests.push({ path: parsed.pathname, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
        const id = /\/posts\/(\d+)$/.exec(parsed.pathname)?.[1];
        let data = {};
        if (id) data = POSTS.find(post => post.id === Number(id));
        else if (parsed.pathname.endsWith('/posts')) {
            data = POSTS.filter(post => post.week_number === Number(parsed.searchParams.get('week'))
                && post.year === Number(parsed.searchParams.get('year')));
        }
        return { ok: true, status: 200, json: async () => ({ success: true, data }) };
    };
    window.eval(`{
        const RealDate = Date;
        window.Date = class extends RealDate {
            constructor(...args) { if (args.length) super(...args); else super(${NOW}); }
            static now() { return ${NOW}; }
        };
    }`);
    window.eval(`${SOURCE}\nwindow.ContentPage = ContentPage;`);
    await settle();
    const document = window.document;
    return {
        page: window.ContentPage,
        document,
        requests,
        days: () => [...document.querySelectorAll('.content-day')],
        titles: () => [...document.querySelectorAll('.content-card-title')].map(el => el.textContent.trim()),
        label: () => document.getElementById('weekLabel').textContent
    };
}

test('CT-01: the month view shows every day of the month and its posts', async () => {
    const view = await createPage();
    assert.equal(view.days().length, 7);
    assert.equal(view.titles().length, 1);

    view.page.setView('month');
    await settle();

    const inMonth = view.days().filter(day => !day.classList.contains('outside'));
    assert.deepEqual(inMonth.map(day => Number(day.querySelector('.day-num').textContent)),
        Array.from({ length: 31 }, (_, index) => index + 1));
    assert.equal(view.days().length % 7, 0);
    assert.equal(view.label(), 'Грудень 2026');
    for (const title of ['First week', 'Christmas', 'Last day']) {
        assert.ok(view.titles().some(text => text.includes(title)), `${title} is missing`);
    }
    const day25 = inMonth[24];
    assert.ok(day25.classList.contains('today'));
    assert.match(day25.textContent, /Christmas/);
    // The November day of the edge week is shown, but not counted as December
    assert.equal(view.document.querySelector('.content-stat-value').textContent, '3');
});

test('CT-01: arrows move by month in the month view and by week in the week view', async () => {
    const view = await createPage();
    view.page.setView('month');
    await settle();
    view.page.nextWeek();
    await settle();
    assert.equal(view.label(), 'Січень 2027');
    view.page.prevWeek();
    view.page.prevWeek();
    await settle();
    assert.equal(view.label(), 'Листопад 2026');
    view.page.goToday();
    await settle();
    assert.equal(view.label(), 'Грудень 2026');

    view.page.setView('week');
    await settle();
    assert.equal(view.days().length, 7);
    assert.match(view.label(), /Тиждень 52/);
    view.page.nextWeek();
    await settle();
    assert.match(view.label(), /Тиждень 53/);
});

test('CT-05: the schedule field shows Kyiv time and saves the same instant back', async () => {
    const view = await createPage();
    for (const [id, wallClock, instant] of [
        [2, '2026-12-25T10:30', '2026-12-25T08:30:00.000Z'],
        [5, '2026-07-08T10:00', '2026-07-08T07:00:00.000Z']
    ]) {
        await view.page.openPost(id);
        assert.equal(view.document.getElementById('postSchedule').value, wallClock);
        await view.page.savePost();
        assert.equal(view.requests.findLast(request => request.method === 'PUT').body.scheduled_at, instant);
    }
});

test('CT-05: scheduling sends the typed Kyiv time as an exact instant', async () => {
    const view = await createPage();
    await view.page.openPost(6);
    view.document.getElementById('postSchedule').value = '2026-12-28T00:30';
    await view.page.schedulePost(6);
    const request = view.requests.findLast(item => item.path.endsWith('/schedule'));
    assert.equal(request.body.revision, '101');
    assert.equal(request.body.scheduled_at, '2026-12-27T22:30:00.000Z');
});

test('draft cannot schedule and dirty editor cannot approve, publish or schedule a stale revision', async () => {
    const view = await createPage();
    await view.page.openPost(1);
    const controls = view.document.getElementById('modalActions');
    assert.doesNotMatch(controls.innerHTML, /schedulePost|publishPostNow/);
    await view.page.openPost(6);
    assert.match(controls.innerHTML, /schedulePost/);
    view.document.getElementById('postBody').value = 'unsaved';
    view.document.getElementById('postSchedule').value = '2026-12-28T10:00';
    await view.page.approvePost(6);
    await view.page.schedulePost(6);
    await view.page.publishPostNow(6);
    assert.ok(view.requests.every(request => request.method === 'GET'));
});

test('partial post displays each destination with only a failed-channel retry action', async () => {
    const view = await createPage();
    await view.page.openPost(7);
    const controls = view.document.getElementById('modalActions').textContent;
    assert.match(controls, /Повторити лише невдалі/);
    assert.doesNotMatch(controls, /Зберегти|Перегенерувати/);
    const text = view.document.getElementById('postCurrentStatus').textContent;
    assert.match(text, /telegram — Опубліковано/);
    assert.match(text, /facebook — Помилка/);
    assert.match(text, /instagram — Потрібна звірка/);
});
