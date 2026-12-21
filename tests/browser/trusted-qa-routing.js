'use strict';

const assert = require('node:assert/strict');
const { date } = require('../../services/leadQaContract');
const { randomUUID } = require('node:crypto');
const { mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');

// Install the network boundary before opening the application. The QA secret is
// used only in Node and is never placed in page state or a navigation URL.
async function verifyRouting({ base, login, qaToken, width, id, marker, diagnostic }) {
    assert.equal(assertSafeIsolatedTestUrl(base).origin, base);
    assert.equal(process.env.QA6_ISOLATED, 'true');
    const mobile = width === 390;
    const browser = await require('playwright').chromium.launch();
    const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 },
        isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
    const workspace = '/leads/' + id + '/workspace';
    const link = '/leads/' + id + '/link-customer';
    const audit = [];
    const blocked = [];
    let armed = false;
    let card;
    let page;
    const screenshot = async name => {
        if (!process.env.QA6_EVIDENCE) return;
        mkdirSync(process.env.QA6_EVIDENCE, { recursive: true });
        await page.screenshot({ path: join(process.env.QA6_EVIDENCE, width + '-' + name + '.png'),
            animations: 'disabled' });
    };
    try {
        await context.routeWebSocket('**/*', socket => socket.close());
        await context.route('**/*', async route => {
            const req = route.request();
            const url = new URL(req.url());
            const method = req.method();
            const read = method === 'GET';
            const refuse = () => route.fulfill({ status: 403, json: { code: 'qa6_browser_blocked' } });
            if (url.origin !== base || req.redirectedFrom()) return route.abort();
            if (!url.pathname.startsWith('/api/')) {
                if (!read || !['document','script','stylesheet','image','font','manifest'].includes(req.resourceType())) return refuse();
                if (req.resourceType() === 'document' && !['/leads','/'].includes(url.pathname)) return refuse();
                return route.continue();
            }
            const path = url.pathname.slice(4);
            const handoff = path === workspace && url.searchParams.get('handoff') === '1';
            const compact = '/leads/' + id + '/booking-context';
            if (read && ['/auth/verify','/auth/permissions','/auth/business-profile','/version'].includes(path)) return route.continue();
            const headers = { Authorization: 'Bearer ' + login.token, 'X-Lead-QA-Token': qaToken,
                'X-QA-Run-Request-Id': randomUUID(), 'Content-Type': 'application/json' };
            let data;
            if (method === 'POST' && path === link && armed) {
                armed = false;
                const input = req.postDataJSON();
                if (input?.createNew !== true || (input.businessContext && input.businessContext !== 'event_genix')
                    || Object.keys(input).some(k => !['createNew','businessContext'].includes(k))) return refuse();
                // Only the explicitly armed UI action may assert confirmation.
                data = { createNew: true, confirmed: true };
            } else if (!read || !['/leads', workspace, compact, '/lines/' + date, '/bookings/' + date, '/timeline/resources'].includes(path)) {
                if (read) return route.abort('blockedbyclient');
                if (!read) blocked.push(method + ' ' + path);
                return refuse();
            }
            const dest = base + '/api/trusted-lead-qa' + path + (handoff ? '?handoff=1' : '');
            const r = await context.request.fetch(dest, { method, data, headers, maxRedirects: 0, maxRetries: 0 });
            audit.push(method + ' ' + (handoff ? path + '?handoff=1' : path) + ' ' + r.status());
            if (r.status() !== 200) return refuse();
            const json = await r.json();
            if (data) card = { ...json, http: r.status() };
            return route.fulfill({ status: 200, json });
        });
        page = await context.newPage();

        page.setDefaultTimeout(12000);
        await page.addInitScript(session => {
            localStorage.setItem('pzp_token', session.token);
            localStorage.setItem('pzp_access_token', session.token);
            localStorage.setItem('pzp_current_user', JSON.stringify(session.user));
        }, login);
        await page.goto(base + '/leads', { waitUntil: 'domcontentloaded', timeout: 45000 });
        const activate = locator => mobile ? locator.tap() : locator.click();
        const row = page.locator('[data-lead-open="' + id + '"]:visible').first();
        await row.waitFor();
        assert.ok((await row.innerText()).includes(marker));
        await activate(row);
        const details = page.locator('#leadWorkspaceTab-details');
        await activate(details);
        const create = page.getByRole('button', { name: 'Створити клієнта', exact: true }).first();
        await create.waitFor();
        await create.scrollIntoViewIfNeeded();
        const box = await create.boundingBox();
        assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1 && box.height >= 24);
        await screenshot('before');

        assert.equal(card, undefined);
        armed = true;
        await Promise.all([
            page.waitForResponse(r => new URL(r.url()).pathname === '/api' + workspace && r.status() === 200),
            activate(create)
        ]);
        assert.equal(card?.success, true);
        await activate(details);
        const open = page.getByRole('button', { name: 'Відкрити клієнта', exact: true }).first();
        await open.waitFor();
        await open.scrollIntoViewIfNeeded();
        await screenshot('after');
        assert.equal(await page.evaluate(async () =>
            (await fetch('/api/customers', { method: 'POST', body: '{}' })).status), 403);
        assert.ok(blocked.includes('POST /customers'));
        await page.goto(base + '/?leadId=' + id, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await activate(page.getByRole('button', { name: 'Бронь з активністю' }));
        await page.locator('#bookingPanel:visible').waitFor();
        assert.equal(await page.locator('#selectedCustomerId').inputValue(), String(card.customer.id));
        assert.ok(audit.includes('GET ' + workspace + '?handoff=1 200'));
        assert.ok(audit.includes('GET /leads/' + id + '/booking-context 200'));
        assert.ok(audit.includes('GET /lines/' + date + ' 200'));
        await screenshot('handoff');
        assert.equal(audit.filter(s => s.startsWith('POST')).length, 1);
        assert.ok(audit.every(s => s.endsWith(' 200')));
        diagnostic(width + ' ' + (mobile ? 'touch' : 'mouse') + ' ' + audit.join(', ') + ', ordinary POST denied');
        return card;
    } catch (error) {
        diagnostic('Browser failure ' + width + ' ' + audit.join(', ') + ' blocked=' + blocked.length);
        if (page) await screenshot('failure').catch(() => {});
        throw error;
    } finally {
        await browser.close();
    }
}

module.exports = { verifyRouting };
