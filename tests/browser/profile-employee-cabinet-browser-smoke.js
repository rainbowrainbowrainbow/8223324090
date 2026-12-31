'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../../package.json');

const root = path.resolve(__dirname, '../..');
const evidence = path.join(root, 'output', 'profile-proof');
const origin = 'http://profile-fixture.test';
const fixtureToday = '2024-05-14';

function salary(month, gross) {
    const march = month === '2024-03';
    return { month, gross, net: gross - 100, state: 'ready', status: 'approved', deductions: 100, paid: 500,
        payTermsSource: 'recorded', payTerms: [{ profession: 'host', kind: 'additional', unit: 'hour', rate: 200 }],
        balance: gross - 600, detail: { physicalHours: 10, additionalRoleHours: 2,
            lines: [{ label: 'Оплата за одиницю', kind: 'piece', quantity: 3, rate: 200, amount: 600 }], rates: [
            { profession: 'host', rate: 200, amount: 400, date: month + '-08', unit: 'hour', kind: 'additional' }
        ] }, adjustments: [{ date: month + '-08', type: 'penalty', amount: 100, reason: 'Запізнення', status: 'applied' }],
        late: [{ date: month + '-08', minutes: 12, planned: '10:00', actual: month + '-08T08:12:00Z',
            adjustments: [{ amount: 100, status: 'applied' }] }],
        installments: [{ kind: 'advance', status: 'paid', approved: 500, scheduled: month + '-15',
            movements: [{ kind: 'payment', date: month + (march ? '-15' : '-16'), amount: 500 }] }] };
}

function results(month) {
    const period = { attendance: { daysRecorded: 2, measuredArrivals: 2, onTime: 1, present: 2,
        absent: 0, late: 1, lateMinutes: 12 }, tasks: { completed: 3, overdue: 1 },
        checklistCompleted: 2, coursesCompleted: [], ratings: [{ score: 4, date: month + '-08', explanation: 'Тестова оцінка' }] };
    const previous = new Date(month + '-01T00:00:00Z');
    previous.setUTCDate(0);
    const previousMonth = previous.toISOString().slice(0, 7);
    const last = new Date(month + '-01T00:00:00Z');
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    const credited = ['2024-04', '2024-05'].includes(month);
    const assigned = Number(credited || month === '2024-03');
    return { month, state: 'ready',
        current: { ...period, month, from: month + '-01', through: last.toISOString().slice(0, 10) },
        previous: { ...period, month: previousMonth, from: previousMonth + '-01', through: previous.toISOString().slice(0, 10) },
        dailyTasks: { overdue: 1, days: Array.from({ length: 7 }, (_, index) => ({
            date: `2024-05-${String(index + 8).padStart(2, '0')}`, work: index % 3, personal: index % 2
        })), monthDays: Array.from({ length: last.getUTCDate() }, (_, index) => {
            const date = `${month}-${String(index + 1).padStart(2, '0')}`;
            const work = index === 2 && date <= fixtureToday
                ? ({ '2024-03': 4, '2024-04': 9, '2024-05': 7 }[month] || 0) : 0;
            return { date, work, personal: work ? 2 : 0 };
        }) },
        taskKpi: { assigned, done: Number(credited), rate: assigned ? Number(credited) * 100 : null,
            from: month + '-01', through: last.toISOString().slice(0, 10), details: credited
                ? [{ id: 9, date: month + '-03', title: 'Тестова завершена задача',
                    link: '/profile?tab=myday&open=9', completedByYou: false }] : [] },
        substitutions: month === '2024-04' ? [
            { id:'91', date:'2024-04-08', role:'replacement', state:'active', partial:true, professionKey:'animator', simultaneousProfessionKeys:['host'] },
            { id:'89', date:'2024-04-01', role:'original', state:'cancelled', partial:false, professionKey:'host' }
        ] : []
    };
}

async function main() {
    const { chromium } = require('./timeline-room-summary-browser-smoke').requirePlaywright();
    fs.mkdirSync(evidence, { recursive: true });
    const browser = await chromium.launch({
        headless: true,
        ...(process.env.PROFILE_BROWSER_PATH ? { executablePath: process.env.PROFILE_BROWSER_PATH } : {})
    });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
        await page.clock.setFixedTime(new Date(fixtureToday + 'T12:00:00Z'));
        page.setDefaultTimeout(7000);
        page.on('pageerror', error => console.error(error));
        const requests = [];
        const employeeRendererVersions = [];
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const pending = [];
        let hold = true;
        let failedOnce = false;
        await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.origin !== origin) return route.abort();
            if (url.pathname === '/profile') {
                const html = fs.readFileSync(path.join(root, 'profile.html'), 'utf8')
                    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
                return route.fulfill({ contentType: 'text/html', body: html });
            }
            if (url.pathname.startsWith('/api/auth/profile/me/')) {
                const month = url.searchParams.get('month');
                requests.push(url.pathname + '?' + month);
                const isSalary = url.pathname.endsWith('/salary');
                if (isSalary && month === '2024-02' && hold) {
                    await new Promise(resolve => pending.push(resolve));
                }
                if (isSalary && month === '2024-04' && !failedOnce) {
                    failedOnce = true;
                    return route.fulfill({ status: 503, json: {} });
                }
                return route.fulfill({ json: isSalary ? salary(month, month === '2024-02' ? 2100 : 3450) : results(month) });
            }
            if (url.pathname === '/api/auth/telegram-crm') {
                return route.fulfill({ json: { success: true, status: 'disconnected', pilotEnabled: true, mode: 'on' } });
            }
            if (url.pathname === '/api/auth/security') return route.fulfill({ json: { success: true } });
            if (url.pathname === '/api/training/knowledge-base') {
                const title = url.searchParams.get('role') === 'manager' ? 'Гайд арт-директора' : 'Гайд ведучого';
                return route.fulfill({ json: { articles: [{ id: 7, title, summary: 'Тестовий навчальний матеріал' }] } });
            }
            if (url.pathname === '/api/training/materials') return route.fulfill({ json: { materials: [] } });
            const relative = url.pathname.slice(1);
            if (relative === 'js/profile-employee-views.js') employeeRendererVersions.push(url.searchParams.get('v'));
            if (!/^(css|images|fonts)\//.test(relative) && !['js/profile-page.js', 'js/profile-employee-views.js'].includes(relative)) return route.abort();
            const file = path.join(root, relative);
            return fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({ path: file }) : route.abort();
        });
        await page.addInitScript(() => { window.TELEGRAM_WORK_ENABLED = true; });
        async function open(url, own = true) {
            await page.goto(origin + url);
            // js/config.js is not served here, so the page needs the mark it sets.
            await page.evaluate(() => document.documentElement.setAttribute('data-telegram-work', 'on'));
            await page.addScriptTag({ path: path.join(root, 'js/telegram-crm-profile.js') });
            await page.addScriptTag({ url: `${origin}/js/profile-page.js?v=${version}` });
            await page.evaluate(ownProfile => {
                document.body.classList.add('shell-ready');
                document.getElementById('mainApp')?.classList.remove('hidden');
                document.getElementById('loginScreen')?.classList.add('hidden');
                window.escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char =>
                    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
                window.getAuthHeaders = () => ({});
                window.handleAuthError = () => false;
                window.apiGet = async path => (await fetch(`/api${path}`)).json();
                window.AppState = { currentUser: { id: 77 } };
                isOwnProfile = ownProfile;
                profileData = { user: { name: 'Тестовий працівник', username: 'fixture', role: 'admin' },
                    staffProfile: { id: 5, role_type: 'art_director', secondary_professions: ['host', 'art_director', 'host'],
                        professionAssignments: [{ key: 'art_director', admissionStatus: 'approved' }] },
                    professionCatalog: [
                        { key: 'art_director', title: 'Арт-директор', department: 'Креатив', checklist: ['Перевірити дизайни'] },
                        { key: 'host', title: 'Ведучий', checklist: [] }
                    ], myTasks: [{ id: 1, title: 'Загальна задача', category: 'checklist' }] };
                const query = new URLSearchParams(location.search);
                activeTab = ownProfile ? normalizeProfileTab(query.get('tab')) || 'workbase' : 'professions';
                window.addEventListener('popstate', () => switchTab(new URLSearchParams(location.search).get('tab') || 'workbase', { skipUrl: true }));
                renderProfile();
                if (ownProfile && activeTab === 'workbase') {
                    void loadProfileWorkMaterials();
                    focusProfileWorkBaseSection();
                }
                if (ownProfile && Object.hasOwn(PROFILE_EMPLOYEE_TABS, activeTab)) void loadProfileEmployeeMonth(activeTab);
            }, own);
        }
        await open('/profile?tab=workbase&month=2024-02');
        const profileNav = page.locator('.profile-park-nav .profile-primary-tab');
        assert.deepEqual(await profileNav.evaluateAll(tabs => tabs.map(tab => tab.dataset.profileTab)),
            ['myday', 'control', 'salary', 'workbase', 'settings']);
        assert.equal(await page.locator('.profile-park-nav').getByText(/^(Ще|Скоро)$/).count(), 0);
        assert.equal(await page.locator('.profile-work-base-roster').getByText('Арт-директор', { exact: true }).count(), 1);
        assert.equal(await page.locator('[data-profile-profession="art_director"]').innerText(), 'Арт-директор\nКреатив\nОсновна');
        await page.getByText('Перевірити дизайни', { exact: true }).waitFor();
        assert.equal(await page.locator('#work-base-checklists').getByText('Загальна задача', { exact: true }).count(), 0);
        await page.getByText('Гайд арт-директора', { exact: true }).waitFor();
        await page.locator('#tabContent').screenshot({ path: path.join(evidence, 'work-base-mobile.png') });
        const selected = page.locator('.profile-work-base-profession[data-profile-profession="host"]');
        await selected.focus();
        await selected.press('Enter');
        await page.locator('.profile-work-base-profession[data-profile-profession="host"][aria-pressed="true"]').waitFor();
        assert.equal(await selected.getAttribute('aria-pressed'), 'true');
        assert.equal(await selected.evaluate(node => node === document.activeElement), true);
        await page.getByText('Гайд ведучого', { exact: true }).waitFor();
        assert.match(await page.locator('#work-base-checklists').innerText(), /Чекліста для цієї професії ще немає/);
        assert.match(await page.locator('.profile-work-base-admissions').innerText(), /Арт-директор\s+Допущено/);
        assert.equal(await page.locator('.profile-profession-check-item span').count(), 0);
        assert.equal(await page.getByText('Редагувати в HR', { exact: true }).count(), 0);
        await page.getByRole('button', { name: 'Мій місяць', exact: true }).click();
        const salarySection = page.locator('[data-profile-month-section="salary"]');
        await salarySection.getByText('Завантаження…', { exact: true }).waitFor();
        const periodPicker = page.locator('#profileEmployeePeriodSummary');
        const month = page.getByLabel('Місяць', { exact: true });
        const chooseMonth = async value => {
            if (await page.locator('#profileEmployeeMonthChoice').getAttribute('open') === null) await periodPicker.click();
            await month.evaluate((input, next) => {
                input.value = next;
                input.dispatchEvent(new Event('change', { bubbles: true }));
            }, value);
        };
        await chooseMonth('2024-03');
        await page.getByText(/3\s450/).waitFor();
        const breakdown = page.locator('details.park-employee-disclosure').filter({ has: page.locator('summary', { hasText: 'Деталі нарахування' }) });
        assert.equal(await breakdown.getAttribute('open'), null);
        await breakdown.locator('summary').click();
        await page.getByText(/Оплата за одиницю · 3 од\..*за роботу/).waitFor();
        for (const label of ['Застосовані ставки', 'Премії та утримання']) {
            await page.locator('summary').filter({ hasText: label }).click();
        }
        await page.getByText(/−100,00/).waitFor();
        assert.equal(await page.getByRole('heading', { name: 'Умови оплати', exact: true }).count(), 0,
            'pay terms are shown only while the month has no calculation');
        assert.match(await page.locator('.profile-pay-net').innerText(), /До виплати\s+3\s350/);
        assert.match(await page.locator('.profile-pay-status').innerText(), /Погоджено/);
        const payout = page.getByRole('heading', { name: 'Виплати', exact: true }).locator('..');
        await payout.getByText(/500,00/).first().waitFor();
        for (const amount of [/3\s450/, /100,00/, /500,00/, /2\s850/]) {
            await page.locator('.profile-employee-summary').getByText(amount).first().waitFor();
        }
        const olderResponse = page.waitForResponse(response => response.url().includes('/salary?month=2024-02'));
        hold = false;
        pending.splice(0).forEach(resolve => resolve());
        await (await olderResponse).finished();
        assert.equal(await page.getByText(/2\s100/).count(), 0);
        await page.locator('#tabContent').screenshot({ path: path.join(evidence, 'salary-mobile.png') });
        await chooseMonth('2024-04');
        await salarySection.getByRole('alert').waitFor();
        await page.locator('[data-profile-month-section="results"] .profile-results-chart').waitFor();
        await salarySection.getByRole('button', { name: 'Спробувати знову' }).click();
        await page.getByText(/3\s450/).waitFor();
        await page.goBack();
        await page.waitForFunction(() => document.querySelector('#profileEmployeeMonthInput')?.value === '2024-03');
        await page.goForward();
        await page.waitForFunction(() => document.querySelector('#profileEmployeeMonthInput')?.value === '2024-04');
        const chart = page.locator('.profile-results-chart');
        const chartDays = chart.locator('.profile-results-chart-days > li');
        const chartTotal = chart.locator('.profile-results-chart-legend .profile-results-work strong');
        const kpi = page.getByRole('region', { name: 'Виконання задач' });
        await chart.waitFor();
        assert.equal(await page.getByRole('button', { name: 'Мій місяць', exact: true }).getAttribute('aria-current'), 'page');
        assert.equal(await chartDays.count(), 30);
        assert.equal(await chartTotal.innerText(), '9');
        assert.equal(await chart.locator('.profile-results-personal').count(), 0);
        await chart.locator('[data-results-day="2024-04-03"]').click();
        assert.match(await chart.locator('[data-results-day-detail]').innerText(), /Робочі задачі: 9$/);
        await chart.getByLabel('День', { exact: true }).selectOption('2024-04-04');
        assert.match(await chart.locator('[data-results-day-detail]').innerText(), /Робочі задачі: 0$/);
        assert.equal(await page.locator('.profile-results-highlights').count(), 0);
        async function step(name, value, total) {
            await page.getByRole('button', { name, exact: true }).click();
            await page.waitForURL(url => url.searchParams.get('month') === value);
            await chart.waitFor();
            assert.equal(await chartTotal.innerText(), total);
        }
        await step('Попередній місяць', '2024-03', '4');
        assert.match(await kpi.innerText(), /0 з 1 задач виконано/);
        assert.equal(await kpi.locator('details').count(), 0);
        assert.equal(await chartDays.count(), 31);
        await step('Попередній місяць', '2024-02', '0');
        assert.equal(await chartDays.count(), 29);
        await chart.getByText('За цей місяць немає завершених робочих задач.').waitFor();
        await step('Наступний місяць', '2024-03', '4');
        await step('Наступний місяць', '2024-04', '9');
        assert.match(await kpi.innerText(), /1 з 1 задач виконано/);
        await kpi.locator('summary').click();
        assert.match(await kpi.locator('li').innerText(), /Закрив інший користувач/);
        assert.equal(await kpi.getByRole('link').getAttribute('href'), '/profile?tab=myday&open=9');
        const comparison = page.locator('.profile-employee-comparison');
        await comparison.locator('summary').click();
        await page.getByText('1 із 2', { exact: true }).first().waitFor();
        assert.match(await comparison.locator('thead').innerText(), /01\.04\.24/);
        const substitutions = page.locator('.profile-employee-details').filter({ has: page.getByRole('heading', {name:'Мої підміни'}) });
        assert.match(await substitutions.innerText(), /Часткова підміна №91 · Аніматор · суміщення — Ведучий\s+Погоджено/);
        assert.match(await substitutions.innerText(), /Роботу передано №89 · Ведучий\s+Скасовано/);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await substitutions.screenshot({ path: path.join(evidence, 'substitutions-mobile.png') });
        await page.locator('#tabContent').screenshot({ path: path.join(evidence, 'results-mobile.png') });
        await page.getByRole('button', { name: 'Поточний', exact: true }).click();
        await page.waitForURL(url => url.searchParams.get('month') === '2024-05');
        await chart.waitFor();
        assert.equal(await chartDays.count(), 31);
        assert.equal(await chart.locator('.is-future').count(), 17);
        assert.equal(await page.getByRole('button', { name: 'Поточний', exact: true }).isDisabled(), true);
        assert.equal(await page.getByRole('button', { name: 'Наступний місяць', exact: true }).isDisabled(), true);
        assert.equal(await month.getAttribute('max'), '2024-05');
        await chooseMonth('2024-03');
        await substitutions.getByText('За цей місяць підмін немає.', { exact: true }).waitFor();
        await chart.waitFor();
        assert.equal(await chartTotal.innerText(), '4');
        assert.match(await periodPicker.innerText(), /березень/i);
        assert.equal(await page.locator('#profileEmployeeMonthChoice').getAttribute('open'), null);
        assert.equal(await page.getByLabel('Рік', { exact: true }).count(), 0);
        assert.equal(await substitutions.locator('li').count(), 0);
        await page.setViewportSize({width:320,height:790});
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await periodPicker.click();
        const fields = await page.locator('.profile-month-fields').boundingBox();
        assert.ok(fields && fields.x >= 0 && fields.x + fields.width <= 320);
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#profileEmployeeMonthChoice').getAttribute('open'), null);
        await page.locator('#tabContent').screenshot({ path: path.join(evidence, 'results-320.png') });
        await page.getByRole('button', { name: 'Мій день', exact: true }).click();
        await page.waitForURL(url => url.pathname === '/profile' && url.searchParams.get('tab') === 'myday');
        await open('/profile?tab=workbase#work-base-checklists');
        await page.waitForFunction(() => document.activeElement?.id === 'work-base-checklists');
        await page.getByRole('button', { name: 'Налаштування', exact: true }).click();
        await page.getByRole('heading', { name: 'Telegram', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Підключити Telegram', exact: true }).waitFor();
        await page.getByText('Логін для входу', { exact: true }).waitFor();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: path.join(evidence, 'settings-mobile.png'), timeout: 30000 });
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.evaluate(() => document.body.classList.add('dark-mode'));
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: path.join(evidence, 'settings-desktop-dark.png'), timeout: 30000 });
        for (const [tab, target, file] of [
            ['Робоча база', '#workBaseProfessionsTitle', 'work-base'],
            ['Мій місяць', '.profile-results-chart', 'month']
        ]) {
            await page.getByRole('button', { name: tab, exact: true }).click();
            await page.locator(target).waitFor();
            await page.waitForFunction(name => [...document.querySelectorAll('.profile-park-nav [aria-current="page"]')]
                .some(item => item.textContent.trim() === name), tab);
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.screenshot({ path: path.join(evidence, `${file}-desktop-dark.png`), timeout: 30000 });
        }
        await page.setViewportSize({ width: 320, height: 790 });
        await open('/profile?tab=salary&month=2024-03');
        await page.getByText(/3\s450/).waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        const requestCount = requests.length;
        await open('/profile?id=77&tab=salary', false);
        assert.equal(await page.getByRole('button', { name: 'Мій місяць', exact: true }).count(), 0);
        assert.equal(requests.length, requestCount);
        assert.ok(employeeRendererVersions.length > 0);
        assert.ok(employeeRendererVersions.every(requestedVersion => requestedVersion === version));
        assert.deepEqual(errors, []);
        console.log('Profile browser checks passed: calendar months, chart drilldown, Work Base, deep links, settings, salary and access.');
    } finally {
        await browser.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
