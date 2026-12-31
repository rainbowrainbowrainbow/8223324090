const assert = require('node:assert/strict');
const path = require('node:path');

async function assertNoOverflow(page) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
}

// While any route is installed, Playwright's WebKit re-sends every request itself and now and then
// drops a Blob from a multipart body: about 3 of 100 uploads arrived empty with a route installed,
// none of 4800 without one. No page route may be left here, and the block on remote hosts is put back.
async function withoutInterception(page, action) {
    const remote = 'https://**/*';
    await page.unrouteAll({ behavior: 'wait' });
    await page.context().unroute(remote);
    try {
        return await action();
    } finally {
        await page.context().route(remote, route => route.abort());
    }
}

async function verifySettings(page, origin, evidence) {
    let size = 0;
    let connected = false;
    const timestamp = i => new Date(Date.UTC(2026, 0, i)).toISOString();
    await page.route('**/api/auth/security', route => {
        const devices = Array.from({ length: size }, (_, i) => ({
            device_info: `QA device ${i + 1}`, ip_address: '192.0.2.10',
            created_at: timestamp(i + 1), expires_at: timestamp(30)
        }));
        if (size) devices.push({ ...devices[size - 1], created_at: timestamp(27) });
        return route.fulfill({ json: { success: true, sessions: devices,
            events: Array.from({ length: size }, (_, i) => ({ event_type: 'login_success', actor_username: `QA event ${i + 1}`, created_at: timestamp(i + 1) })) } });
    });
    await page.route('**/api/auth/telegram-crm', route => route.fulfill({
        json: { success: true, status: connected ? 'connected' : 'disconnected', mode: 'enabled', pilotEnabled: true,
            ...(connected ? { telegramId: '123456789', username: 'qa_profile', botUsername: 'QA_Profile_Bot' } : {}) }
    }));
    const account = page.locator('.profile-settings-account');
    const preview = page.locator('#profileAvatarPreview');
    const headerAvatar = page.locator('.profile-work-avatar').first();
    // The Telegram panel is covered switched on: the switch is off on the site (js/config.js).
    await page.addInitScript(() => { window.TELEGRAM_WORK_ENABLED = true; });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(origin + '/profile?tab=settings');
    await account.getByRole('heading', { name: 'Telegram' }).waitFor();
    await account.getByText('Не підключено', { exact: true }).waitFor();
    await account.getByText('Активних пристроїв не знайдено.', { exact: true }).waitFor();
    await account.getByText('Подій безпеки акаунта ще немає.', { exact: true }).waitFor();
    assert.equal(await account.getByRole('button', { name: 'Вийти', exact: true }).count(), 0);
    assert.equal(await page.locator('.header #logoutBtn').count(), 0, 'sign out left the header');
    assert.equal(await page.locator('#logoutBtn').count(), 1, 'one sign out, in the profile menu');
    assert.equal(await preview.locator('img').count(), 0);
    for (const avatar of [preview, headerAvatar]) {
        assert.equal(await avatar.evaluate(el => getComputedStyle(el).borderRadius), '50%');
    }

    size = 5;
    await page.reload();
    const lists = account.locator('.profile-security-card');
    await lists.first().getByText('QA device 5', { exact: true }).waitFor();
    for (const list of [lists.first(), lists.last()]) {
        assert.equal(await list.locator('.profile-security-row:visible').count(), 5);
        assert.equal(await list.locator('summary').count(), 0);
    }
    size = 7;
    connected = true;
    await page.route('**/api/auth/profile', async route => {
        const response = await route.fetch();
        const json = await response.json();
        json.user.username = 'qa_'.repeat(34);
        await route.fulfill({ response, json });
    });
    await page.reload();
    await account.getByText('Підтверджено', { exact: true }).waitFor();
    await account.getByText('qa_'.repeat(34), { exact: true }).waitFor();
    await lists.first().getByText('QA device 7', { exact: true }).waitFor();
    assert.match(await lists.first().locator('.profile-security-row').first().innerText(), /QA device 7/);
    assert.match(await lists.last().locator('.profile-security-row').first().innerText(), /QA event 7/);
    for (const [index, list] of [lists.first(), lists.last()].entries()) {
        const summary = list.locator('summary');
        const disclosure = list.locator('details');
        assert.equal(await list.locator('.profile-security-row:visible').count(), 5);
        await summary.press(index ? 'Space' : 'Enter');
        assert.notEqual(await disclosure.getAttribute('open'), null);
        assert.equal(await list.locator('.profile-security-row:visible').count(), 7);
        await summary.press('Enter');
        assert.equal(await disclosure.getAttribute('open'), null);
        assert.equal(await list.locator('.profile-security-row:visible').count(), 5);
    }
    await page.evaluate(() => window.applyCrmThemeMode(false));
    for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: path.join(evidence, `profile-settings-${width}.png`), fullPage: true, animations: 'disabled' });
        await assertNoOverflow(page);
        assert.ok(await page.locator('.profile-identity-meta-row').evaluate(row =>
            row.scrollWidth <= row.clientWidth + 1), 'the profile header wraps a long login');
        const [a, b] = await page.locator('.profile-settings-shell > section').evaluateAll(panels =>
            panels.map(panel => panel.getBoundingClientRect().toJSON()));
        if (width === 1440) {
            assert.ok(b.x > a.x && Math.abs(a.y - b.y) <= 1 && Math.abs(a.height - b.height) <= 1, JSON.stringify({ a, b }));
        } else {
            assert.ok(Math.abs(a.x - b.x) <= 1 && b.y >= a.bottom, JSON.stringify({ a, b }));
        }
    }
    await page.unroute('**/api/auth/profile');
    await page.unroute('**/api/auth/security');
    await page.unroute('**/api/auth/telegram-crm');

    for (const height of [64, 112]) {
        const png = await page.evaluate(height => {
            const canvas = document.createElement('canvas');
            canvas.width = 64;
            canvas.height = height;
            const context = canvas.getContext('2d');
            context.fillStyle = '#f0b44d';
            context.fillRect(0, 0, 64, height);
            context.fillStyle = '#315f94';
            context.fillRect(8, 16, 48, height / 2);
            return canvas.toDataURL('image/png').split(',')[1];
        }, height);
        await page.locator('#profileAvatarFile').setInputFiles({
            name: 'qa-avatar.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64')
        });
        // The avatar is re-encoded on the device; the preview shows the prepared blob (blob: URL, allowed by CSP img-src).
        const previewImage = preview.locator('img[src^="blob:"]');
        await previewImage.waitFor();
        await page.waitForFunction(node => node.complete && node.naturalWidth > 0 && node.naturalHeight > 0,
            await previewImage.elementHandle());
        const previewBox = await previewImage.boundingBox();
        assert.ok(previewBox && previewBox.width > 0 && previewBox.height > 0, JSON.stringify(previewBox));
        assert.equal(await page.locator('#profileAvatarZoom, #profileAvatarPositionX, #profileAvatarPositionY').count(), 0);
        const save = page.locator('#profileAvatarUploadBtn:enabled');
        await save.scrollIntoViewIfNeeded();
        const prepared = await page.locator('#profileAvatarFileMeta').innerText();
        const [uploaded] = await withoutInterception(page, () => Promise.all([
            page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/profile/avatar/upload'
                && response.request().method() === 'POST'),
            save.click()
        ]));
        // Say what was prepared and what was sent, in case the file ever arrives empty again.
        assert.ok(uploaded.ok(), uploaded.ok() ? '' : `avatar upload ${uploaded.status()}: ${await uploaded.text().catch(() => '')}; prepared: ${prepared}; sent: ${JSON.stringify(await uploaded.request().allHeaders().then(headers => headers['content-length'] || null).catch(() => null))}`);
        await headerAvatar.locator('img').waitFor();
        await page.reload();
        for (const avatar of [preview, headerAvatar]) {
            await avatar.locator('img').waitFor();
            assert.equal(await avatar.evaluate(node => getComputedStyle(node).borderRadius), '50%');
            assert.equal(await avatar.locator('img').evaluate(node => getComputedStyle(node).objectFit), 'cover');
        }
        await preview.screenshot({ path: path.join(evidence, `profile-avatar-${height === 64 ? 'square' : 'portrait'}-390.png`) });
    }
}

async function verifySalary(page, origin, evidence) {
    let state = 'empty';
    let failNext = false;
    await page.route('**/api/auth/profile/me/salary?*', route => {
        if (failNext) {
            failNext = false;
            return route.fulfill({ status: 503, json: { error: 'QA retry' } });
        }
        const month = new URL(route.request().url()).searchParams.get('month');
        return route.fulfill({ json: { success: true, month, state: state === 'empty' ? state : 'ready',
            status: state === 'empty' ? null : state, locked: state === 'approved',
            gross: state === 'empty' ? null : 3450, paid: state === 'empty' ? null : 500 } });
    });
    const month = page.locator('.profile-employee-month');
    const panel = month.locator('[data-profile-month-section="salary"]');
    await page.goto(origin + '/profile?tab=salary&month=2025-12');
    await panel.getByText('За цей місяць розрахунку ще немає.', { exact: true }).waitFor();
    assert.equal(await panel.getByText('Нараховано', { exact: true }).count(), 0);
    const period = page.locator('#profileEmployeePeriodSummary');
    const choice = page.locator('#profileEmployeeMonthChoice');
    const monthInput = page.getByLabel('Місяць', { exact: true });
    assert.equal(await period.innerText(), 'грудень 2025');
    assert.equal(await page.locator('#profileEmployeeYearSelect, #profileEmployeeMonthSelect').count(), 0);
    state = 'preview';
    await page.getByRole('button', { name: 'Наступний місяць', exact: true }).press('Enter');
    await page.waitForURL('**/profile?tab=salary&month=2026-01');
    assert.equal(await period.innerText(), 'січень 2026');
    await panel.getByText('Попередньо нараховано', { exact: true }).waitFor();
    // The month window closes on Escape and on a click outside it.
    await period.click();
    await monthInput.waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await choice.getAttribute('open'), null);
    assert.equal(await period.evaluate(node => node === document.activeElement), true);
    await period.click();
    // Click the panel padding (the heading is visually hidden; the tab names the panel).
    await month.click({ position: { x: 4, y: 4 } });
    assert.equal(await choice.getAttribute('open'), null);
    state = 'approved';
    failNext = true;
    await period.click();
    await monthInput.evaluate(input => {
        input.value = '2026-02';
        input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    assert.equal(await choice.getAttribute('open'), null, 'choosing a month closes the window');
    await panel.getByRole('alert').waitFor();
    await panel.getByRole('button', { name: 'Спробувати знову' }).press('Enter');
    await panel.locator('.profile-pay-status').filter({ hasText: /Погоджено[\s\S]*Період закрито/ }).waitFor();
    await panel.getByText('Нараховано', { exact: true }).waitFor();
    await panel.getByText('Виплачено', { exact: true }).waitFor();
    for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 1000 });
        await assertNoOverflow(page);
        await month.screenshot({ path: path.join(evidence, `profile-salary-${width}.png`) });
    }
    state = 'empty';
    await page.getByRole('button', { name: 'Попередній місяць', exact: true }).click();
    await panel.getByText('За цей місяць розрахунку ще немає.', { exact: true }).waitFor();
    await panel.screenshot({ path: path.join(evidence, 'profile-salary-empty-1440.png') });
    // Future months are not offered: a future month in the URL opens the current one.
    await page.goto(origin + '/profile?tab=salary&month=2099-12');
    const current = await page.evaluate(() => profileEmployeeCurrentMonth());
    await page.waitForURL(url => url.searchParams.get('month') === '2099-12' || url.searchParams.get('month') === current);
    await panel.getByText('За цей місяць розрахунку ще немає.', { exact: true }).waitFor();
    assert.equal(await monthInput.getAttribute('max'), current);
    assert.equal(await page.getByRole('button', { name: 'Наступний місяць', exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: 'Поточний', exact: true }).isDisabled(), true);
    // A dropped business profile request must not send a signed-in person to the login page.
    let drops = 1;
    await page.route('**/api/auth/business-profile?*', route => (drops-- > 0 ? route.abort() : route.continue()));
    await page.goto(origin + '/profile?tab=salary&month=2025-12');
    await panel.getByText('За цей місяць розрахунку ще немає.', { exact: true }).waitFor();
    drops = Infinity;
    await page.reload();
    await page.locator('.auth-session-bootstrap-error').waitFor();
    assert.equal(new URL(page.url()).pathname, '/profile');
    await page.unroute('**/api/auth/business-profile?*');
    // A server fault is an outage too: the page stays, and one click brings it back.
    await page.route('**/api/auth/business-profile?*', route => route.fulfill({ status: 500, json: { error: 'Internal server error' } }));
    await page.reload();
    await page.locator('.auth-session-bootstrap-error').waitFor();
    assert.equal(new URL(page.url()).pathname, '/profile');
    await page.unroute('**/api/auth/business-profile?*');
    await page.locator('[data-auth-session-retry]').click();
    await panel.getByText('За цей місяць розрахунку ще немає.', { exact: true }).waitFor();
    await page.unroute('**/api/auth/profile/me/salary?*');
}

async function verifyLocales(browser, origin, session) {
    for (const locale of ['uk-UA', 'en-US', 'ru-RU']) {
        const context = await browser.newContext({ locale, serviceWorkers: 'block' });
        try {
            await context.route('https://**/*', route => route.abort());
            await context.addInitScript(({ token, user }) => {
                localStorage.setItem('pzp_access_token', token);
                localStorage.setItem('pzp_token', token);
                localStorage.setItem('pzp_current_user', JSON.stringify(user));
                localStorage.setItem('pzp_crm_business_context', 'event_genix');
            }, session);
            const page = await context.newPage();
            for (const tab of ['salary', 'results']) {
                await page.goto(origin + `/profile?tab=${tab}&month=2025-12`);
                const period = page.locator('#profileEmployeePeriodSummary');
                await period.getByText('грудень 2025', { exact: true }).waitFor();
                await period.press('Enter');
                assert.equal(await page.getByLabel('Місяць', { exact: true }).inputValue(), '2025-12');
            }
            // A refused session still leads to the login page, whichever request finds out first.
            for (const pattern of ['**/api/auth/verify*', '**/api/auth/business-profile?*']) {
                await page.route(pattern, route => route.fulfill({ status: 401, json: { error: 'QA ended session', code: 'auth_session_revoked' } }));
                await page.goto(origin + '/profile?tab=salary&month=2025-12', { waitUntil: 'commit' });
                await page.locator('#loginForm').waitFor();
                assert.equal(new URL(page.url()).pathname, '/');
                await page.unroute(pattern);
            }
        } finally {
            await context.close();
        }
    }
}

module.exports = { verifyLocales, verifySalary, verifySettings };
