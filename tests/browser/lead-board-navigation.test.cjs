'use strict';

// Run from the repository root with Playwright. All data and responses are local.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium, webkit } = require('playwright');
const home = 'https://fixture.test/sales-funnel';

async function openBoard(browser, width) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block',
        hasTouch: width < 720, timezoneId: 'Europe/Kyiv' });
    page.setDefaultTimeout(4500);
    const user = { id: 901, username: 'qa', role: 'creator' };
    await page.addInitScript(account => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copied = value; } } });
        localStorage.setItem('pzp_token', 'synthetic');
        localStorage.setItem('pzp_current_user', JSON.stringify(account));
        document.addEventListener('DOMContentLoaded', () => {
            window.apiVerifyToken = async () => ({ ...account, businessContext: 'event_genix' });
            window.hydrateBusinessOperatingProfile = window.hydrateActionPermissions = async () => ({});
            window.enforceCurrentPageAccess = window.canAccess = window.canAccessPage = () => true;
            window.resolveCapability = () => ({ allowed: true });
        });
    }, user);
    const leads = ['Альфа', 'Бета'].map((name, i) => ({
        id: 901 + i, client_name: 'QA ' + name, lead_type: 'quality', pipeline_stage: 'new',
        return_at: i ? null : '2030-03-05',
        source: 'instagram', created_at: '2025-04-01T10:00:00.000Z', event_date: '2026-02-03'
    }));
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        const q = url.searchParams;
        if (url.origin !== new URL(home).origin) return route.abort();
        if (url.pathname.startsWith('/api/')) {
            const rows = leads.filter(l => !q.has('archived') && (!q.has('pipeline_stage') || l.pipeline_stage === q.get('pipeline_stage'))
                && l.client_name.includes(q.get('search') || ''));
            const json = { success: true, user, users: [], stats: {}, leads: rows, pagination: { total: rows.length, hasMore: false } };
            if (url.pathname === '/api/leads/bulk') {
                const req = route.request().postDataJSON();
                leads[0].return_at = req.date || null;
                json.updated = 1;
            }
            if (url.pathname.endsWith('/workspace')) {
                const row = leads.find(l => l.id === Number(url.pathname.split('/')[3]));
                json.workspace = { lead: { id: row.id, clientName: row.client_name, pipelineStage: 'new',
                    phone: row.id === 901 ? '123' : '+380501234567', instagram: 'qa_demo', returnAt: row.return_at,
                    lastContactAt: '2025-11-16T11:00:00Z', lastCallAt: row.id === 902 ? '2025-11-16T12:12:00Z' : null },
                    canonical: { stage: 'new' }, tasks: [], history: [], conversations: [], bookings: [], interactions: [] };
            }
            if (url.pathname === '/api/customers/search') {
                return route.fulfill({ json: q.get('q') === 'QA pick' ? [{ id: 74, name: 'Synthetic' }] : [] });
            }
            if (url.pathname === '/api/omni/conversations') {
                json.data = { conversations: q.get('search') === 'QA pick' ? [{ id: 74, name: 'Synthetic', channel: 'telegram' }] : [] };
            }
            return route.fulfill({ json });
        }
        const file = path.resolve(url.pathname === '/sales-funnel' ? 'leads.html' : url.pathname.slice(1));
        if (!file.startsWith(process.cwd() + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
        return route.fulfill({ path: file });
    });
    return page;
}

for (const [engine, width] of [[chromium, 1440], [chromium, 390], [webkit, 320]]) {
    test(engine.name() + ' ' + width + ' lead board', async t => {
        const browser = await engine.launch();
        t.after(() => browser.close());
        const p = await openBoard(browser, width);
        const errors = [];
        p.on('pageerror', error => errors.push(error.message));
        const board = p.locator('[data-view="kanban"]');
        const table = p.locator('[data-view="table"]');
        const toggle = p.locator('[data-kanban-finished-toggle]');
        const filters = p.locator('#leadsFiltersToggle');
        const activate = target => width < 720 ? target.tap() : target.click();
        const goto = async query => {
            await p.goto(home + query);
            await p.locator('#leadsTableBody [data-lead-open]:visible, .kanban-card:visible, [data-exit-archive]:visible').first().waitFor();
        };
        await t.test('EG-L05 view preference and explicit table', async () => {
            await goto('');
            await activate(board);
            await toggle.waitFor();
            await goto('');
            assert.equal(await board.getAttribute('aria-pressed'), 'true');
            await activate(table);
            await goto('');
            assert.equal(await table.getAttribute('aria-pressed'), 'true');
            await p.evaluate(() => {
                const business = currentBusinessContext;
                preferredLeadView = 'kanban';
                saveLeadView();
                currentBusinessContext = 'maysternya_doli';
                restoreLeadView();
                if (currentView !== 'table') throw new Error('View leaked across businesses');
                currentBusinessContext = business;
                restoreLeadView();
                if (currentView !== 'kanban') throw new Error('Original business preference missing');
                preferredLeadView = 'table';
                saveLeadView();
            });
        });
        await t.test('EG-L11/26 archive back to board without losing query', async () => {
            await goto('?view=kanban&search=Альфа');
            await activate(filters);
            await activate(p.locator('#leadsShowArchived'));
            const leave = p.locator('[data-exit-archive]');
            await leave.waitFor();
            await p.locator('#leadsTableBody').getByText(/архіві/i).waitFor();
            assert.match(await p.locator('#leadsTableBody').innerText(), /архіві/i);
            await activate(leave);
            await toggle.waitFor();
            assert.equal(await p.locator('#leadsSearch').inputValue(), 'Альфа');
            assert.equal(await board.getAttribute('aria-pressed'), 'true');
        });
        await t.test('EG-L21/24/25 filters preserve order, dates include year', async () => {
            await goto('?view=table&lead_queue=all&sort=created_asc&search=Альфа');
            await p.evaluate(() => resetLeadFilters());
            await p.locator('[data-lead-open="902"]:visible').first().waitFor();
            const q = new URL(p.url()).searchParams;
            assert.equal(q.get('sort'), 'created_asc');
            assert.equal(q.get('lead_queue'), 'all');
            assert.match(await p.locator('#leadsSortSelect option[value="event_asc"]').textContent(), /найближчі/);
            assert.match(await p.locator('.lead-col-event').first().innerText(), /2026/);
            const name = p.locator('#leadsTableBody .lead-name-btn').first();
            await name.focus();
            assert.match(await name.evaluate(e => document.getElementById(e.getAttribute('aria-describedby')).textContent), /2026.*2025/);
        });
        await t.test('EG-L51/54 finished focus and reload', async () => {
            await goto('?view=kanban');
            await toggle.press('Enter');
            await p.locator('[data-kanban-finished-toggle][aria-expanded=true]:focus').waitFor();
            await p.reload();
            await p.locator('[data-kanban-finished-toggle][aria-expanded=true]').waitFor();
            await toggle.press('Enter');
            await p.locator('[data-kanban-finished-toggle][aria-expanded=false]:focus').waitFor();
            await p.reload();
            await p.locator('[data-kanban-finished-toggle][aria-expanded=false]').waitFor();
        });
        await t.test('EG-L52/53 keyboard and touch stage help', async () => {
            await goto('?view=kanban');
            const help = p.locator('.pipeline-stage-help');
            for (const button of [help.first(), help.last()]) {
                await button.scrollIntoViewIfNeeded();
                const box = await button.boundingBox();
                assert.ok(box.width >= 44 && box.height >= 44);
                if (width < 720) await button.tap({ position: { x: 3, y: 22 } });
                else await button.press('Enter');
                const tip = p.locator('#pipelineStageHint');
                await tip.waitFor();
                const pos = await tip.boundingBox();
                assert.ok(pos.x >= 0 && pos.x + pos.width <= width && pos.y >= 0 && pos.y + pos.height <= 900);
                await p.keyboard.press('Escape');
                await tip.waitFor({ state: 'hidden' });
            }
        });
        await t.test('EG-L60 final count without moving focus', async () => {
            await goto('?view=kanban&search=Альфа');
            if (width < 720) await activate(filters);
            const stage = p.locator('#leadsStageFilter');
            await stage.focus();
            for (const [value, count] of [['contacted', 0], ['new', 1]]) {
                await stage.selectOption(value);
                await p.locator('#leadResultCount[role=status]').filter({ hasText: String(count) }).waitFor({state: 'attached'});
                assert.ok(await stage.evaluate(e => document.activeElement === e));
            }
        });
        await t.test('EG-L62 type menu returns keyboard focus', async () => {
            await goto('?view=table');
            const toggle = p.locator('#leadsTableBody [data-lead-row-menu-toggle]').first();
            await toggle.press('Enter');
            const button = p.locator('#leadsTableBody button.btn-type[aria-haspopup=menu]').first();
            await button.press('Enter');
            const choice = p.locator('.lead-type-popover [role=menuitemradio]:focus');
            await choice.waitFor();
            const before = await choice.innerText();
            await p.keyboard.press('ArrowDown');
            assert.notEqual(await choice.innerText(), before);
            await p.keyboard.press('Escape');
            assert.ok(await button.evaluate(el => document.activeElement === el));
            await p.keyboard.press('Escape');
            assert.ok(await toggle.evaluate(el => document.activeElement === el));
        });
        await t.test('EG-L01/57/58/59 separate drafts and inline validation', async () => {
            await goto('?view=table');
            const writes = [];
            const record = req => { if (req.method() !== 'GET' && req.url().includes('/api/leads/')) writes.push(req.method()); };
            p.on('request', record);
            const note = p.locator('#leadQuickNoteText');
            const next = p.locator('#leadNextActionText');
            const due = p.locator('#leadNextActionAt');
            const open = async id => {
                await activate(p.locator('[data-lead-open="' + id + '"]:visible').first());
                await note.waitFor();
            };
            const close = async () => {
                await activate(p.locator('#leadWorkspaceClose'));
                await p.locator('#leadWorkspace').waitFor({ state: 'hidden' });
            };
            await open(901);
            for (const [field, action] of [[note, 'saveLeadQuickNote'], [next, 'saveLeadNextAction']]) {
                const save = p.locator('[onclick^="' + action + '"]');
                await field.fill('   ');
                if (field === note) {
                    // EG-L59: an empty note cannot be saved at all.
                    assert.equal(await save.isDisabled(), true);
                    await field.fill(action);
                    assert.equal(await save.isDisabled(), false);
                    continue;
                }
                await activate(save);
                assert.ok(await field.evaluate(el => el.required && el.getAttribute('aria-invalid') === 'true'
                    && document.getElementById(el.getAttribute('aria-describedby'))?.innerText && document.activeElement === el));
                await field.fill(action);
                assert.notEqual(await field.getAttribute('aria-invalid'), 'true');
            }
            await due.fill('2028-02-29T11:45');
            await close();
            await open(902);
            assert.equal(await note.inputValue(), '');
            assert.equal(await next.inputValue(), '');
            await note.fill('Second');
            await close();
            await open(901);
            assert.equal(await note.inputValue(), 'saveLeadQuickNote');
            assert.equal(await next.inputValue(), 'saveLeadNextAction');
            assert.equal(await due.inputValue(), '2028-02-29T11:45');
            await close();
            assert.deepEqual(writes, []);
            p.off('request', record);
        });
        await t.test('EG-L09/56 block empty or stale selections', async () => {
            await goto('?view=table');
            await activate(p.locator('[data-lead-open="901"]:visible').first());
            await p.locator('#leadQuickNoteText').waitFor();
            for (const kind of ['Customer', 'Conversation']) {
                if (kind === 'Customer') {
                    await activate(p.locator('#leadWorkspaceTab-details'));
                    await activate(p.locator('[onclick^="linkWorkspaceLeadCustomer"]:visible').first());
                } else await p.evaluate(() => openLeadConversationLinkDialog(901));
                const prefix = '#lead' + kind;
                const input = p.locator(prefix + 'Search');
                const submit = p.locator(prefix + 'LinkSubmit');
                await input.waitFor();
                assert.ok(await submit.isDisabled());
                await input.fill('QA pick');
                const select = p.locator(prefix + 'Select');
                await select.locator('option[value="74"]').waitFor({ state: 'attached' });
                await select.selectOption('74');
                assert.ok(await submit.isEnabled());
                await input.fill('QA none');
                assert.ok(await submit.isDisabled());
                await select.getByText(/не знайдено/i).waitFor({ state: 'attached' });
                assert.ok(await submit.isDisabled());
                await p.keyboard.press('Escape');
                await input.waitFor({ state: 'hidden' });
            }
        });
        if (width > 720) await t.test('EG-L08/30 require a stage and reset stale reminder date', async () => {
            await goto('?view=table');
            await p.locator('[data-lead-select="901"]').check();
            const submit = p.locator('#leadsBulkStageApply');
            assert.ok(await submit.isDisabled());
            await p.locator('#leadsBulkStage').selectOption('contacted');
            assert.ok(await submit.isEnabled());
            const date = p.locator('#leadsBulkReturnDate');
            await date.fill('2030-03-05');
            await p.locator('#leadsBulkClear').click();
            await p.locator('[data-lead-select="902"]').check();
            assert.equal(await date.inputValue(), '');
            assert.ok(await submit.isDisabled());
        });
        await t.test('EG-L02/03/07/22 accurate contacts and reminder', async () => {
            await goto('?view=table');
            await activate(p.locator('[data-lead-open="901"]:visible').first());
            const body = p.locator('#leadWorkspaceBody');
            await p.locator('#leadQuickNoteText').waitFor();
            assert.equal(await body.locator('a[href^="tel:"]').count(), 0);
            assert.doesNotMatch(await body.innerText(), /Подзвонити|Передзвонити/);
            assert.match(await body.innerText(), /Нагадування.*05.03.2030/);
            const copy = body.locator('[data-copy-instagram]');
            await copy.press('Enter');
            assert.equal(await p.evaluate(() => window.copied), 'qa_demo');
            await activate(p.locator('#leadWorkspaceTab-details'));
            assert.match(await body.innerText(), /Останній зафіксований дзвінок/);
            assert.doesNotMatch(await body.innerText(), /Останній контакт/);
            await activate(p.locator('#leadWorkspaceClose'));
            await p.locator('#leadWorkspace').waitFor({ state: 'hidden' });
            await activate(p.locator('[data-lead-open="902"]:visible').first());
            await p.locator('#leadQuickNoteText').waitFor();
            assert.equal(await body.locator('a[href^="tel:"]').count(), 1);
            await activate(p.locator('#leadWorkspaceTab-details'));
            assert.match(await body.innerText(), /14:12/);
        });
        await t.test('EG-L20 return to workflow help', async () => {
            await goto('?view=table');
            await activate(p.locator('#leadWorkflowInfoBtn'));
            for (const escape of [true, false]) {
                await activate(p.locator('#leadLossReportOpen'));
                await p.locator('#leadLossReportModal.active').waitFor();
                if (escape) await p.keyboard.press('Escape');
                else await activate(p.locator('#leadLossReportClose'));
                await p.locator('#leadWorkflowInfoModal.active #leadLossReportOpen:focus').waitFor();
            }
        });
        await t.test('EG-L23 change and remove exactly one board reminder', async () => {
            await goto('?view=kanban');
            const writes = [];
            p.on('request', req => {
                if (req.url().includes('/api/leads/bulk')) writes.push(req.postDataJSON());
            });
            const chip = p.locator('[data-lead-reminder="901"]');
            await chip.press('Enter');
            const due = p.locator('#boardReminderDate');
            await due.fill('2031-01-02');
            await p.locator('#boardReminderSave').press('Enter');
            await p.locator('#boardReminder').waitFor({state: 'hidden'});
            await chip.filter({hasText: '02.01.2031'}).waitFor();
            await activate(chip);
            await activate(p.locator('#boardReminderRemove'));
            await chip.waitFor({state:'hidden'});
            assert.deepEqual(writes.map(q => [q.action,q.ids,q.date]), [
                ['return_later', [901], '2031-01-02'], ['clear_return_later', [901], undefined]
            ]);
        });
        assert.deepEqual(errors, []);
    });
}
