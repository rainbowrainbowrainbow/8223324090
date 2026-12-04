'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const express = require('express');
const QRCode = require('qrcode');

function requirePlaywright() {
    try { return require('playwright'); } catch (error) {
        const entry = String(process.env.PATH || '').split(path.delimiter)
            .find(item => /node_modules[\\/]\.bin[\\/]?$/i.test(item));
        if (entry) return require(path.join(path.dirname(entry), 'playwright'));
        throw error;
    }
}

const { chromium } = requirePlaywright();
const ROOT = path.resolve(__dirname, '../..');
const OUTPUT = process.env.CERTIFICATE_LAYOUT_OUTPUT || path.join(ROOT, 'output/playwright/certificate-check');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const api = read('js/api.js');
const certificateApi = api.slice(api.indexOf('function certificateApiFailure('), api.indexOf('// v11.0: Kleshnya API'));
const html = read('certificates.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace('</body>', `<script src="/js/ui.js"></script><script src="/fixture-bootstrap.js"></script>
        <script src="/js/certificate-preview.js"></script><script src="/js/certificate-image-export.js"></script>
        <script src="/js/certificates-page.js"></script></body>`);
const prelude = `
const API_BASE = '/api';
window.apiVerifyToken = async () => ({id: 1, username: 'synthetic-admin', role: 'admin'});
window.clearAuthStorage = () => {};
window.hydrateBusinessOperatingProfile = async () => {};
window.hydrateActionPermissions = async () => ({});
window.canAccessPage = () => true;
window.getLegacyBusinessSurfaceAvailability = () => ({available: true});
window.getLegacyBusinessSurfaceContextKey = () => 'event_genix';
window.noteLegacyBusinessSurfaceUnavailable = () => {};
window.getAuthHeaders = () => ({'Content-Type':'application/json'});
window.apiFetchWithAuthRetry = (url, options) => fetch(url, options);
window.apiErrorFromResponse = async response => Object.assign(new Error((await response.json()).error), {status:response.status});
window.showAuthenticatedPageShell = () => document.getElementById('mainApp').classList.remove('hidden');
window.Sidebar = { markShellReady: () => document.body.classList.add('shell-ready') };
window.showNotification = () => {};
window.initDarkMode = () => {};
`;

async function assertFits(page, selector, label) {
    const bounds = await page.locator(selector).evaluate(node => {
        const rect = node.getBoundingClientRect();
        return { left: rect.left, right: rect.right, width: rect.width, viewport: innerWidth };
    });
    assert.ok(bounds.width > 0 && bounds.left >= -1 && bounds.right <= bounds.viewport + 1,
        `${label}: ${selector} fits viewport (${JSON.stringify(bounds)})`);
}

async function main() {
    const app = express();
    app.use(express.json());
    const issued = [{ id: 1, certCode: 'SYNTHETIC-LAYOUT-1', status: 'active', typeText: 'на одноразовий вхід',
        displayMode: 'fio', displayValue: 'Тестовий отримувач', validUntil: '2026-11-09',
        issuedAt: '2026-09-27T10:00:00Z', issueSource: 'single' }];
    app.get(/^\/certificates(?:\/(?:check|new|batch))?$/, (_req, res) => res.type('html').send(html));
    app.get('/fixture-bootstrap.js', (_req, res) => res.type('js').send(prelude + certificateApi));
    app.get('/api/certificates/qr/:code', async (req, res) => res.json({
        dataUrl: await QRCode.toDataURL(`https://example.test/certificates/check?code=${encodeURIComponent(req.params.code)}`)
    }));
    app.get('/api/certificates', (_req, res) => res.json({ items: issued, total: issued.length }));
    const printOrders = new Map();
    let adminStationsVisible = false;
    let lastPrintLocation = null;
    const fixtureStations = [
        { deviceId: 'fixture-north', locationId: 'north-location', label: 'Північна локація', enabled: true },
        { deviceId: 'fixture-south', locationId: 'south-location', label: 'Південна локація', enabled: true }
    ];
    app.get('/api/certificates/batch-print', (_req, res) => res.json({ enabled: true, canManageStations: adminStationsVisible,
        defaultLocationId: 'north-location', locations: fixtureStations.filter(item => item.enabled)
            .map(({ locationId, label }) => ({ locationId, label }))
    }));
    app.get('/api/certificates/batch-print/stations', (_req, res) => res.json({ items: fixtureStations }));
    app.post('/api/certificates/batch-print/stations', (req, res) => {
        const station = { ...req.body, enabled: true };
        fixtureStations.push(station);
        res.status(201).json({ station, enrollment: { deviceId: station.deviceId, locationId: station.locationId,
            publicOrigin: 'https://fixture.invalid', token: 'synthetic-once' } });
    });
    let reprintCalls = 0;
    const station = { state: 'ready', queueName: 'Тестова черга Windows', lastSeenAt: '2026-12-03T10:00:00Z',
        appVersion: '1.0.0', buildId: 'abcdef01' };
    app.post('/api/certificates/batch-print/stations/:deviceId/disable', (req, res) => {
        const station = fixtureStations.find(item => item.deviceId === req.params.deviceId);
        if (!station) return res.sendStatus(404);
        station.enabled = false;
        return res.sendStatus(204);
    });
    app.get('/api/certificates/batch-print/history', (_req, res) => res.json({ station, items: [...printOrders.values()].reverse().map(order => ({
        ...order, canReprint: ['submitted', 'unknown', 'failed'].includes(order.status) && !order.hasReprint
    })) }));
    app.post('/api/certificates/batch-print/:id/reprint', (req, res) => {
        const source = printOrders.get(req.params.id);
        if (!source || req.body.confirmed !== true) return res.sendStatus(400);
        reprintCalls++;
        source.hasReprint = true;
        const id = randomUUID();
        const attempt = { ...source, id, reprintOf: source.id, status: 'queued', hasReprint: false };
        printOrders.set(id, attempt);
        return res.status(201).json(attempt);
    });
    app.get('/api/certificates/batch-print/:id', (req, res) => {
        const order = printOrders.get(req.params.id);
        if (!order) return res.sendStatus(404);
        order.status = 'submitted';
        return res.json({ ...order, deviceId: 'fixture-device',
            claimRequestId: '3bae2dde-1784-42d9-a964-256a948d2033',
            claimedAt: '2026-12-03T10:00:08Z', finishedAt: '2026-12-03T10:00:11Z' });
    });
    app.get('/api/certificates/:id', (req, res) => {
        const cert = issued.find(item => String(item.id) === req.params.id);
        if (!cert) return res.sendStatus(404);
        res.json(cert);
    });
    app.post('/api/certificates', (req, res) => {
        const cert = { ...req.body, id: issued.length + 1, certCode: `SYNTHETIC-LAYOUT-${issued.length + 1}`,
            status: 'active', issuedAt: '2026-09-27T10:00:00Z', issueSource: 'single' };
        issued.push(cert);
        res.status(201).json(cert);
    });
    app.post('/api/certificates/batch', (req, res) => {
        const id = req.body.printRequest ? randomUUID() : null;
        if (id) lastPrintLocation = req.body.printerLocationId;
        if (id) printOrders.set(id, { id, status: 'queued', locationId: req.body.printerLocationId,
            eventName: req.body.eventName || '', quantity: req.body.quantity, createdAt: '2026-12-03T10:00:00Z' });
        return res.json({ success: true,
            certificates: Array.from({ length: Number(req.body.quantity) }, (_, index) => ({
                certCode: `SYNTHETIC-BATCH-${index + 1}`, typeText: 'на одноразовий вхід'
            })),
            ...(id && { printOrder: { id, status: 'queued' } })
        });
    });
    for (const dir of ['css', 'js', 'images']) app.use('/' + dir, express.static(path.join(ROOT, dir)));
    const server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    let browser;
    try {
        browser = await chromium.launch({ headless: true });
        for (const viewport of [
            { width: 360, height: 780 }, { width: 390, height: 844 },
            { width: 412, height: 915 }, { width: 812, height: 375 },
            { width: 1280, height: 900 }
        ]) {
            const context = await browser.newContext({ viewport, isMobile: viewport.width <= 412,
                hasTouch: viewport.width <= 412, reducedMotion: 'reduce' });
            const page = await context.newPage();
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort());
            for (const dark of [false, true]) {
                for (const [route, mode, view, action] of [
                    ['/certificates', 'list', '#certificatesListView', '#certPageRefreshBtn'],
                    ['/certificates/new', 'new', '#certificatesNewView', '#certPageSubmitBtn'],
                    ['/certificates/batch', 'batch', '#certificatesBatchView', '#certBatchPageSubmitBtn'],
                    ['/certificates/check', 'check', '#certificatesCheckView', '#certificateCheckSubmit']
                ]) {
                    await page.goto(base + route);
                    await page.locator(`${view}:not(.hidden)`).waitFor();
                    await page.evaluate(isDark => {
                        document.body.classList.toggle('dark-mode', isDark);
                        document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
                    }, dark);
                    assert.equal(await page.locator(`.cert-page-actions [data-cert-mode="${mode}"]`).getAttribute('aria-current'), 'page');
                    if (mode === 'batch') {
                        await page.getByRole('checkbox', { name: 'Надрукувати QR через Windows' }).waitFor();
                        await assertFits(page, '#certBatchPrintOption', 'Windows print option');
                    }
                    await assertFits(page, action, `${viewport.width}x${viewport.height} ${mode} ${dark ? 'dark' : 'light'}`);
                    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
                        `${viewport.width}x${viewport.height} ${mode}: no document horizontal overflow`);
                    if (viewport.width === 390 && dark) {
                        fs.mkdirSync(OUTPUT, { recursive: true });
                        await page.screenshot({ path: path.join(OUTPUT, `layout-${mode}-390-dark.png`) });
                    }
                    if (mode === 'list') {
                        const opener = page.locator('#certPageList [data-cert-open]').first();
                        await opener.waitFor();
                        await opener.click();
                        const modal = page.locator('#certificatePageDetailModal:not(.hidden)');
                        await modal.waitFor();
                        await modal.locator('#certificatePagePreview canvas').waitFor();
                        await assertFits(page, '#certificatePageDetailModal .cert-detail-modal-content', 'detail');
                        if (viewport.width === 390 && dark) {
                            await page.screenshot({ path: path.join(OUTPUT, 'layout-detail-390-dark.png') });
                        }
                        const geometry = await modal.evaluate(node => {
                            const content = node.querySelector('.cert-detail-modal-content');
                            const preview = node.querySelector('#certificatePagePreview canvas');
                            const label = node.querySelector('.cert-detail-row .cert-detail-label');
                            const value = node.querySelector('.cert-detail-row .cert-detail-val');
                            const c = content.getBoundingClientRect();
                            const p = preview.getBoundingClientRect();
                            const l = label.getBoundingClientRect();
                            const v = value.getBoundingClientRect();
                            return { width: c.width, previewRight: p.right, contentRight: c.right,
                                maxHeight: c.height, viewportHeight: innerHeight,
                                detailGap: v.left - l.right,
                                columns: getComputedStyle(node.querySelector('.cert-detail-shell')).gridTemplateColumns.split(' ').length };
                        });
                        assert.ok(geometry.previewRight <= geometry.contentRight + 1, `preview not clipped: ${JSON.stringify(geometry)}`);
                        assert.ok(geometry.detailGap >= 6, `detail labels remain distinct from values: ${JSON.stringify(geometry)}`);
                        assert.ok(geometry.maxHeight <= geometry.viewportHeight + 1, `detail scrolls inside viewport: ${JSON.stringify(geometry)}`);
                        if (viewport.width >= 1000) assert.ok(geometry.width >= 676 && geometry.columns === 2,
                            `desktop detail has two complete columns: ${JSON.stringify(geometry)}`);
                        await modal.getByRole('button', { name: 'Закрити' }).focus();
                        await page.keyboard.press('Shift+Tab');
                        assert.equal(await modal.locator('#certificatePageDetailActions button:last-child')
                            .evaluate(node => document.activeElement === node), true, 'Shift+Tab stays in detail');
                        await page.keyboard.press('Escape');
                        await modal.waitFor({ state: 'hidden' });
                        assert.equal(await opener.evaluate(node => document.activeElement === node), true,
                            'closing detail restores focus');
                    }
                }
            }
            await page.goto(`${base}/certificates/new`);
            await page.locator('#certPageDisplayValue').fill('Тестовий отримувач');
            await page.locator('#certPageSubmitBtn').click();
            await page.locator('#certCreateResult h3').filter({ hasText: 'SYNTHETIC-LAYOUT-' }).waitFor();
            await page.waitForFunction(() => document.activeElement === document.querySelector('#certCreateResult h3'));
            await assertFits(page, '#certCreateResult [data-cert-download]', 'issued image action');
            if (viewport.width === 390) {
                await page.evaluate(() => document.body.classList.add('dark-mode'));
                await page.screenshot({ path: path.join(OUTPUT, 'layout-issued-390-dark.png') });
            }
            await page.locator('#certCreateResult [data-cert-download]').click();
            const imageDialog = page.locator('.cert-image-export-dialog');
            await imageDialog.locator('img:not([hidden])').waitFor();
            await imageDialog.getByRole('button', { name: 'Повернутися до сертифіката' }).click();
            await imageDialog.waitFor({ state: 'detached' });
            await page.goto(`${base}/certificates/batch`);
            const quantities = page.getByRole('radiogroup', { name: 'Кількість сертифікатів' }).getByRole('radio');
            assert.deepEqual(await quantities.evaluateAll(radios => radios.map(radio => radio.value)), ['4', '8', '16']);
            assert.equal(await quantities.nth(1).isChecked(), true);
            await quantities.nth(1).focus();
            await page.keyboard.press('ArrowRight');
            assert.equal(await quantities.nth(2).isChecked(), true);
            const printOption = page.getByRole('checkbox', { name: 'Надрукувати QR через Windows' });
            await printOption.waitFor();
            assert.equal(await printOption.isChecked(), false);
            await printOption.focus();
            await page.keyboard.press('Space');
            assert.equal(await printOption.isChecked(), true);
            const printLocation = page.getByLabel('Локація друку', { exact: true });
            assert.equal(await printLocation.inputValue(), 'north-location');
            await printLocation.selectOption({ label: 'Південна локація' });
            await page.locator('#certPageBatchEventName').fill('Тестова подія QR');
            if (viewport.width === 390) {
                await page.route(/\/batch-print\/[a-f0-9-]{36}$/, route => route.fulfill({
                    status: 503, json: { error: 'Synthetic temporary disconnect' }
                }), { times: 1 });
            }
            await page.locator('#certBatchPageSubmitBtn').click();
            await page.locator('#certBatchResultTitle').waitFor();
            assert.equal(lastPrintLocation, 'south-location');
            assert.equal(await page.locator('#certPrinterAdmin').isVisible(), false);
            await page.waitForFunction(() => document.activeElement === document.querySelector('#certBatchResultTitle'));
            await assertFits(page, '#certBatchCopyBtn', 'batch copy action');
            const batchStatus = page.locator('#certBatchResult').getByRole('status');
            await batchStatus.filter({ hasText: 'У черзі CRM' }).waitFor();
            if (viewport.width === 390) {
                await batchStatus.filter({ hasText: 'CRM перевірить його ще раз' }).waitFor();
            }
            await batchStatus.filter({ hasText: 'Передано в чергу Windows' }).waitFor();
            assert.equal(await page.locator('#certBatchResultTitle').evaluate(node => node === document.activeElement), true);
            await assertFits(page, '#certBatchPrintStatus', 'batch print status');
            if (viewport.width === 390) {
                await page.locator('#certPrintHistory tbody tr').first()
                    .getByRole('cell', { name: /^Передано у Windows/ }).waitFor({ timeout: 25000 });
                await page.screenshot({ path: path.join(OUTPUT, 'batch-windows-print-390.png') });
            }
            await page.reload();
            const history = page.locator('#certPrintHistory');
            await history.getByRole('heading', { name: 'Історія QR-друку' }).waitFor();
            const latest = history.locator('tbody tr').first();
            await latest.getByRole('cell', { name: /^Передано у Windows/ }).waitFor();
            assert.equal(await latest.getByRole('cell', { name: '16', exact: true }).count(), 1);
            assert.match(await latest.getByRole('rowheader').innerText(), /Тестова подія QR/);
            assert.equal(await page.locator('#certBatchResult').isVisible(), false);
            await assertFits(page, '#certPrintHistory', 'print history');
            if (viewport.width === 390) {
                await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true,
                    value: { writeText: async value => { window.fixtureCopiedPrintId = value; } }
                }));
                const orderId = [...printOrders.values()].at(-1).id;
                const detailsButton = latest.getByRole('button', { name: 'Деталі друку' });
                await detailsButton.focus();
                await page.keyboard.press('Enter');
                const details = page.getByRole('dialog', { name: 'Деталі друку' });
                await details.waitFor();
                assert.equal(await details.getByRole('button', { name: 'Закрити' }).evaluate(node => node === document.activeElement), true);
                await details.getByText(orderId, { exact: true }).waitFor();
                await details.getByText('fixture-device', { exact: true }).waitFor();
                assert.match(await details.innerText(), /12:00:08/);
                assert.match(await details.innerText(), /12:00:11/);
                await details.getByRole('button', { name: 'Скопіювати ID завдання' }).click();
                assert.equal(await page.evaluate(() => window.fixtureCopiedPrintId), orderId);
                await details.getByRole('status').filter({ hasText: 'ID завдання скопійовано' }).waitFor();
                await assertFits(page, '#certPrintDetails', 'print details');
                await details.screenshot({ path: path.join(OUTPUT, 'print-details-390.png') });
                await page.evaluate(() => document.body.classList.add('dark-mode'));
                await details.screenshot({ path: path.join(OUTPUT, 'print-details-390-dark.png') });
                await page.evaluate(() => document.body.classList.remove('dark-mode'));
                await page.keyboard.press('Escape');
                await details.waitFor({ state: 'hidden' });
                await page.waitForFunction(expected => document.activeElement?.dataset.printDetailsOrder === expected, orderId);
                const action = latest.getByRole('button', { name: 'Повторити друк' });
                const before = reprintCalls;
                await action.focus();
                await page.keyboard.press('Enter');
                const confirm = page.getByRole('dialog').filter({ hasText: 'Повторити друк цього пакета' });
                await confirm.waitFor();
                await page.keyboard.press('Escape');
                await confirm.waitFor({ state: 'hidden' });
                assert.equal(reprintCalls, before);
                await action.click();
                await confirm.getByRole('button', { name: 'Повторити друк' }).click();
                await latest.getByRole('rowheader').filter({ hasText: 'Повторний друк' }).waitFor();
                assert.equal(reprintCalls, before + 1);
                assert.equal(await history.locator('tbody tr').nth(1).getByRole('button', { name: 'Повторити друк' }).count(), 0);
                await history.screenshot({ path: path.join(OUTPUT, 'print-reprint-390.png') });
                const stationPanel = page.locator('#certPrinterStation');
                await stationPanel.getByRole('status').filter({ hasText: 'Принтер готовий' }).waitFor();
                station.state = 'blocked';
                station.reason = 'PrinterPaperOut';
                await history.getByRole('button', { name: 'Оновити історію' }).click();
                await stationPanel.getByRole('status').filter({ hasText: 'Принтер потребує перевірки' }).waitFor();
                assert.match(await stationPanel.innerText(), /Закінчилися етикетки/);
                await history.screenshot({ path: path.join(OUTPUT, 'printer-station-390.png') });
                [...printOrders.values()].at(-1).status = 'unknown';
                await history.getByRole('button', { name: 'Оновити історію' }).click();
                await latest.getByRole('cell', { name: /^Потрібна перевірка/ }).waitFor();
                await latest.getByRole('button', { name: 'Повторити друк' }).click();
                const uncertain = page.getByRole('dialog').filter({ hasText: 'Перевірте чергу Windows і фізичний відбиток' });
                await uncertain.waitFor();
                assert.equal(await uncertain.locator('button:focus').textContent(), 'Скасувати');
                await uncertain.screenshot({ path: path.join(OUTPUT, 'print-reprint-confirm-390.png') });
                await page.keyboard.press('Escape');
                await uncertain.waitFor({ state: 'hidden' });
                await page.waitForFunction(() => document.activeElement?.dataset.reprintOrder);
                assert.equal(reprintCalls, before + 1);
                adminStationsVisible = true;
                await page.reload();
                const admin = page.locator('#certPrinterAdmin');
                await admin.locator('summary').click();
                await admin.getByLabel('ID локації').fill('fixture-west');
                await admin.getByLabel('ID станції').fill('fixture-west-pc');
                await admin.getByLabel('Назва для оператора').fill('Західна тестова станція');
                await admin.getByRole('button', { name: 'Зареєструвати станцію' }).click();
                await admin.getByRole('listitem').filter({ hasText: 'Західна тестова станція' }).waitFor();
                const download = admin.getByRole('button', { name: 'Завантажити параметри для Windows' });
                await download.waitFor();
                const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
                assert.equal(file.suggestedFilename(), 'event-genix-printer-fixture-west-pc.json');
                assert.deepEqual(JSON.parse(fs.readFileSync(await file.path(), 'utf8')), {
                    deviceId: 'fixture-west-pc', locationId: 'fixture-west', publicOrigin: 'https://fixture.invalid', token: 'synthetic-once'
                });
                await download.waitFor({ state: 'hidden' });
                await admin.screenshot({ path: path.join(OUTPUT, 'printer-admin-390.png') });
                await admin.getByRole('button', { name: 'Вимкнути станцію Західна тестова станція' }).click();
                const disable = page.getByRole('dialog').filter({ hasText: 'Вимкнути станцію' });
                await disable.getByRole('button', { name: 'Вимкнути', exact: true }).click();
                await admin.getByRole('listitem').filter({ hasText: /Західна тестова станція.*Вимкнена/ }).waitFor();
                await page.waitForFunction(() => ![...document.getElementById('certBatchPrintLocation').options]
                    .some(option => option.value === 'fixture-west'));
                adminStationsVisible = false;
            }
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            if (viewport.width === 360) {
                await page.route(/[/]api[/]certificates[/]batch-print[/]history(?:[?].*)?$/, route => route.fulfill({ status: 503 }), { times: 1 });
                const refresh = history.getByRole('button', { name: 'Оновити історію' });
                await refresh.focus();
                await page.keyboard.press('Enter');
                await history.getByRole('status').filter({ hasText: 'Не вдалося завантажити історію' }).waitFor();
                assert.equal(await refresh.evaluate(node => node === document.activeElement), true);
                await page.keyboard.press('Enter');
                await page.waitForFunction(() => document.getElementById('certPrintHistoryNote').textContent === '');
            }
            assert.deepEqual(errors, [], `${viewport.width}x${viewport.height}: no browser errors`);
            await context.close();
        }
        assert.ok(!/maximum-scale|user-scalable=no/i.test(html), 'certificate page allows browser zoom');
        assert.ok(!/iPhone-safe|важкий canvas|той самий API|panel-flow|Standalone сторінка/i.test(html + read('js/certificates-page.js')),
            'certificate UI has no implementation explanations');
        console.log('Certificate layout browser smoke passed: four routes, light/dark, 360/390/412/landscape/desktop, detail focus, issue result and batch result.');
    } finally {
        await browser?.close();
        await new Promise(resolve => server.close(resolve));
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
