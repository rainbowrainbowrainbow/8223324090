#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const OUTPUT_DIR = path.join(ROOT, 'output', 'playwright', 'my-day-task-timer-polish');
const HEADLESS = process.env.MY_DAY_INTERACTIONS_BROWSER_SMOKE_HEADLESS !== 'false';
const MIME = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8'
};

function requirePlaywright() {
    try {
        return require('playwright');
    } catch (error) {
        for (const entry of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
            const normalized = entry.replace(/[\\/]+$/, '');
            if (!/node_modules[\\/]?\.bin$/i.test(normalized)) continue;
            const packageDir = path.join(path.dirname(normalized), 'playwright');
            if (fs.existsSync(packageDir)) return require(packageDir);
        }
        throw error;
    }
}

function harnessHtml() {
    return `<!doctype html>
<html lang="uk">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="/css/pages-cabinet.css">
  <link rel="stylesheet" href="/css/pages-profile.css">
  <link rel="stylesheet" href="/css/pages-tasks.css">
  <style>
    body { margin: 0; padding: 24px; background: #f8fafc; color: #0f172a; font-family: system-ui, sans-serif; }
    body.dark-mode { background: #020617; color: #e2e8f0; }
    .harness-grid { display: grid; gap: 16px; max-width: 980px; }
    .harness-card { border: 1px solid rgba(148, 163, 184, .35); border-radius: 18px; padding: 16px; background: rgba(255,255,255,.9); }
    .harness-card.cabinet-task-card, .harness-card.cabinet-overdue-triage-row { display: grid; grid-template-columns: 1fr; gap: 10px; margin-inline: 0; }
    body.dark-mode .harness-card { background: rgba(15,23,42,.94); }
    .harness-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .harness-card .cabinet-task-zone--header { display: flex; justify-content: space-between; gap: 12px; }
    .harness-detail-drawer { position: fixed; inset: auto 16px 16px auto; min-width: 220px; padding: 14px 16px; border-radius: 16px; border: 1px solid rgba(20,184,166,.45); background: rgba(15,23,42,.96); color: #f8fafc; box-shadow: 0 18px 45px rgba(15,23,42,.35); }
    .task-ui-action-panel { z-index: 1; }
  </style>
</head>
<body class="profile-page profile-work-mode">
  <main class="harness-grid profile-page profile-work-mode">
    <section class="cabinet-completion-pulse" data-cabinet-completion-pulse aria-label="Виконано">
      <div class="cabinet-completion-summary">
        <div class="cabinet-completion-head">
          <div class="cabinet-completion-title">
            <span class="cabinet-kicker">Completed today</span>
            <h3>3 total</h3>
            <p>2 tasks · 1 subtask · 4 min</p>
          </div>
        </div>
        <div class="cabinet-completion-metrics">
          <span><b>2</b><small>tasks</small></span>
          <span><b>1</b><small>points</small></span>
          <span><b>4 min</b><small>time</small></span>
        </div>
        <div class="cabinet-completion-actions"><button type="button" class="cabinet-completion-toggle" data-cabinet-completion-toggle aria-expanded="false" aria-controls="cabinetCompletionDetails">Details</button></div>
      </div>
      <div class="cabinet-completion-tabs" role="tablist" aria-label="Completion period" hidden>
        <button type="button" class="active" data-cabinet-completion-tab="today" role="tab" aria-selected="true" aria-controls="cabinetCompletionDetails">Today <b>3</b></button>
        <button type="button" data-cabinet-completion-tab="history" role="tab" aria-selected="false" aria-controls="cabinetCompletionDetails">History <b>2</b></button>
      </div>
      <div id="cabinetCompletionDetails" class="cabinet-completion-details" data-cabinet-completion-details hidden>
        <div class="cabinet-completion-list">
          <div class="cabinet-completion-list-head"><h4>Recent</h4><span>1 of 1</span></div>
          <button type="button" class="cabinet-completion-row" data-cabinet-task-action="open" data-task-id="777">
            <span class="cabinet-completion-row-mark" aria-hidden="true">1</span>
            <span class="cabinet-completion-row-main"><b>Completed row QA</b><small>Задача виконана · 12:00 · 2 min · 1/2 points</small></span>
          </button>
          <button type="button" class="cabinet-completion-row" data-cabinet-completion-extra hidden data-cabinet-task-action="open" data-task-id="778">
            <span class="cabinet-completion-row-mark" aria-hidden="true">2</span>
            <span class="cabinet-completion-row-main"><b>Subtask-only row QA</b><small>Виконано 2 підпунктів · 11:50 · 1 min · 2/3 points</small></span>
          </button>
          <button type="button" class="cabinet-completion-all" data-cabinet-completion-all="true">Показати ще · +3</button>
        </div>
      </div>
    </section>
  </main>
  <aside class="harness-detail-drawer" data-task-detail-drawer hidden tabindex="-1" aria-label="Task detail drawer"></aside>
  <script>
  (() => {
    const state = {};
    state.completedProjectionReads = 0;
    state.completedDashboardExpanded = false;
    state.completedActiveTab = 'today';
    state.completedHistoryApiReads = 0;
    state.completedHistoryFetchMode = 'success';
    state.completedHistory = {
      visible: 1,
      total: 5,
      hasMore: true,
      nextCursor: 'browser-history-page-2',
      loading: false,
      error: '',
      loaded: [
        { id: 777, title: 'Completed row QA', meta: 'Задача виконана · 12:00 · 2 min · 1/2 points', impacts: 'row' },
        { id: 778, title: 'Subtask-only row QA', meta: 'Виконано 2 підпунктів · 11:50 · 1 min · 2/3 points', impacts: 'none' },
        { id: 779, title: 'Local history row QA', meta: 'Задача виконана · 11:40 · 0 min', impacts: 'none' }
      ],
      apiRows: [
        { id: 779, title: 'Local history row QA duplicate', meta: 'Задача виконана · 11:40 · 0 min', impacts: 'none' },
        { id: 780, title: 'API history row QA', meta: 'Задача виконана · 11:30 · 4 min', impacts: 'row' },
        { id: 781, title: 'API tail history row QA', meta: 'Задача виконана · 11:20 · 0 min', impacts: 'none' }
      ]
    };
    state.openedTaskId = null;
    window.__MY_DAY_INTERACTIONS__ = { state };
    const completionList = () => document.querySelector('[data-cabinet-completion-details] .cabinet-completion-list');
    const completionTab = name => document.querySelector('[data-cabinet-completion-tab="' + name + '"]');
    const renderHistoryRows = () => {
      const history = state.completedHistory;
      const visibleRows = history.loaded.slice(0, history.visible);
      const rows = visibleRows.map((row, index) => '<button type="button" class="cabinet-completion-row" data-cabinet-task-action="open" data-task-id="' + row.id + '">' +
        '<span class="cabinet-completion-row-mark" aria-hidden="true">' + (index + 1) + '</span>' +
        '<span class="cabinet-completion-row-main"><b>' + row.title + '</b><small>' + row.meta + '</small></span>' +
        '</button>').join('');
      const canShowMore = history.visible < history.loaded.length || history.hasMore || history.error;
      const footer = canShowMore
        ? '<button type="button" class="cabinet-completion-all" data-cabinet-completion-all="true"' + (history.loading ? ' disabled aria-busy="true"' : '') + '>' + (history.error ? 'Повторити' : (history.visible < history.loaded.length ? 'Показати ще · +' + (history.loaded.length - history.visible) : 'Завантажити ще')) + '</button>'
        : '';
      completionList().innerHTML =
        '<div class="cabinet-completion-list-head"><h4>Історія</h4><span>Завантажено ' + history.loaded.length + ' із ' + history.total + '</span></div>' +
        rows +
        (history.loading ? '<div class="cabinet-completion-loading" role="status">Завантажуємо історію…</div>' : '') +
        (history.error ? '<div class="cabinet-completion-error" role="status">' + history.error + '</div>' : '') +
        footer;
    };
    const renderTodayRows = () => {
      completionList().innerHTML =
        '<div class="cabinet-completion-list-head"><h4>Recent</h4><span>1 of 1</span></div>' +
        '<button type="button" class="cabinet-completion-row" data-cabinet-task-action="open" data-task-id="777"><span class="cabinet-completion-row-mark" aria-hidden="true">1</span><span class="cabinet-completion-row-main"><b>Completed row QA</b><small>Задача виконана · 12:00 · 2 min · 1/2 points</small></span></button>' +
        '<button type="button" class="cabinet-completion-row" data-cabinet-completion-extra hidden data-cabinet-task-action="open" data-task-id="778"><span class="cabinet-completion-row-mark" aria-hidden="true">2</span><span class="cabinet-completion-row-main"><b>Subtask-only row QA</b><small>Виконано 2 підпунктів · 11:50 · 1 min · 2/3 points</small></span></button>' +
        '<button type="button" class="cabinet-completion-all" data-cabinet-completion-all="true">Показати ще · +3</button>';
    };
    const setCompletionTab = tab => {
      state.completedActiveTab = tab === 'history' ? 'history' : 'today';
      for (const name of ['today', 'history']) {
        const button = completionTab(name);
        if (!button) continue;
        const active = name === state.completedActiveTab;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
      }
      if (state.completedActiveTab === 'history') renderHistoryRows();
      else renderTodayRows();
    };
    const loadCompletionHistoryPage = async () => {
      const history = state.completedHistory;
      if (history.loading || !history.hasMore) return;
      history.loading = true;
      history.error = '';
      renderHistoryRows();
      await new Promise(resolve => { state.resolveCompletionHistoryRequest = resolve; });
      delete state.resolveCompletionHistoryRequest;
      state.completedHistoryApiReads += 1;
      history.loading = false;
      if (state.completedHistoryFetchMode === 'fail') {
        history.error = 'History API down';
        renderHistoryRows();
        return;
      }
      const seen = new Set(history.loaded.map(row => Number(row.id)));
      for (const row of history.apiRows) {
        if (seen.has(Number(row.id))) continue;
        seen.add(Number(row.id));
        history.loaded.push(row);
      }
      history.visible = Math.min(history.loaded.length, history.visible + 2);
      history.hasMore = false;
      history.nextCursor = '';
      history.error = '';
      renderHistoryRows();
    };
    window.__MY_DAY_INTERACTIONS__.simulateCompletionProjectionRefresh = () => {
      state.completedProjectionReads += 1;
      setCompletionTab(state.completedActiveTab);
    };
    document.addEventListener('click', async event => {
      const completedToggle = event.target.closest('[data-cabinet-completion-toggle]');
      if (completedToggle) {
        event.preventDefault();
        state.completedDashboardExpanded = !state.completedDashboardExpanded;
        completedToggle.setAttribute('aria-expanded', state.completedDashboardExpanded ? 'true' : 'false');
        const panel = document.querySelector('[data-cabinet-completion-details]');
        if (panel) panel.hidden = !state.completedDashboardExpanded;
        document.querySelectorAll('.cabinet-completion-tabs').forEach(node => { node.hidden = !state.completedDashboardExpanded; });
        return;
      }
      const completedShowMore = event.target.closest('[data-cabinet-completion-all]');
      if (completedShowMore) {
        event.preventDefault();
        if (state.completedActiveTab === 'history') {
          const history = state.completedHistory;
          if (history.visible < history.loaded.length) {
            history.visible = Math.min(history.loaded.length, history.visible + 2);
            renderHistoryRows();
            return;
          }
          await loadCompletionHistoryPage();
          return;
        }
        state.completedRowsVisible = (state.completedRowsVisible || 1) + 1;
        document.querySelectorAll('[data-cabinet-completion-extra]').forEach(node => { node.hidden = false; });
        completedShowMore.remove();
        return;
      }
      const completedTab = event.target.closest('[data-cabinet-completion-tab]');
      if (completedTab) {
        event.preventDefault();
        setCompletionTab(completedTab.dataset.cabinetCompletionTab);
        return;
      }
      const actionButton = event.target.closest('[data-cabinet-task-action]');
      if (!actionButton) return;
      const action = actionButton.dataset.cabinetTaskAction;
      if (action === 'open') {
        event.preventDefault();
        state.openedTaskId = Number(actionButton.dataset.taskId || 0);
        const drawer = document.querySelector('[data-task-detail-drawer]');
        if (drawer) {
          drawer.hidden = false;
          drawer.dataset.openTaskId = String(state.openedTaskId);
          drawer.textContent = 'Task detail drawer opened for task ' + state.openedTaskId;
          drawer.focus();
        }
        return;
      }
    });
  })();
  </script>
</body>
</html>`;
}

function staticFilePath(requestUrl) {
    const url = new URL(requestUrl, 'http://fixture');
    if (url.pathname === '/my-day-interactions-harness.html') return 'HARNESS';
    const file = path.resolve(ROOT, decodeURIComponent(url.pathname).replace(/^\/+/, ''));
    return file.startsWith(`${ROOT}${path.sep}`) ? file : null;
}

function createStaticServer() {
    const server = http.createServer((req, res) => {
        const file = staticFilePath(req.url || '/');
        if (file === 'HARNESS') {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
            res.end(harnessHtml());
            return;
        }
        if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            res.writeHead(file ? 404 : 403);
            res.end();
            return;
        }
        res.writeHead(200, {
            'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
            'cache-control': 'no-store'
        });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve({
            server,
            baseUrl: `http://127.0.0.1:${server.address().port}`
        }));
    });
}

async function assertNoOverflow(page) {
    const { overflow, offenders } = await page.evaluate(() => {
        const viewport = document.documentElement.clientWidth;
        const offenders = Array.from(document.querySelectorAll('body *'))
            .map(node => {
                const rect = node.getBoundingClientRect();
                return {
                    tag: node.tagName,
                    id: node.id || '',
                    className: String(node.className || ''),
                    text: String(node.textContent || '').trim().slice(0, 80),
                    left: Math.round(rect.left),
                    right: Math.round(rect.right),
                    width: Math.round(rect.width)
                };
            })
            .filter(item => item.right > viewport + 1 || item.left < -1)
            .sort((a, b) => Math.max(Math.abs(b.right - viewport), Math.abs(b.left)) - Math.max(Math.abs(a.right - viewport), Math.abs(a.left)))
            .slice(0, 5);
        return { overflow: document.documentElement.scrollWidth - viewport, offenders };
    });
    assert.ok(overflow <= 1, `page has horizontal overflow: ${overflow}px offenders=${JSON.stringify(offenders)}`);
}

async function runScenario(browser, fixture, { dark, viewport }) {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.setDefaultTimeout(20_000);
    try {
        await page.goto(`${fixture.baseUrl}/my-day-interactions-harness.html`, { waitUntil: 'domcontentloaded' });
        if (dark) await page.evaluate(() => document.body.classList.add('dark-mode'));
        await page.waitForFunction(() => window.__MY_DAY_INTERACTIONS__);
        assert.equal(await page.locator('[data-cabinet-completion-pulse]').count(), 1, 'command center must render exactly one completion component');
        assert.equal(await page.locator('[data-cabinet-completion-toggle]').count(), 1, 'completion component must expose exactly one disclosure action');
        assert.equal(await page.locator('[data-cabinet-completion-details]').isHidden(), true, 'completion details must be hidden by default');
        const completedPulseMetrics = await page.locator('[data-cabinet-completion-pulse]').evaluate(node => {
            const rect = node.getBoundingClientRect();
            return {
                height: rect.height,
                overflow: node.scrollWidth - node.clientWidth,
                detailHidden: node.querySelector('[data-cabinet-completion-details]')?.hidden,
                projectionReads: window.__MY_DAY_INTERACTIONS__.state.completedProjectionReads,
                visibleText: node.innerText
            };
        });
        assert.ok(completedPulseMetrics.height <= (viewport.width <= 640 ? 220 : 130), `completed pulse default is too tall: ${JSON.stringify(completedPulseMetrics)}`);
        assert.ok(completedPulseMetrics.overflow <= 1, `completed pulse default overflows horizontally: ${JSON.stringify(completedPulseMetrics)}`);
        assert.equal(completedPulseMetrics.detailHidden, true);
        assert.equal(completedPulseMetrics.projectionReads, 0);
        assert.doesNotMatch(completedPulseMetrics.visibleText, /\b(system|processes|learning|network)\b/i, 'raw impact icon keys must not appear as visible completion text');
        const completedToggle = page.locator('[data-cabinet-completion-toggle]');
        assert.equal(await completedToggle.getAttribute('aria-controls'), 'cabinetCompletionDetails');
        const completedToggleBounds = await completedToggle.boundingBox();
        assert.ok(completedToggleBounds && completedToggleBounds.height >= 34, `completed details toggle tap target is too small: ${JSON.stringify(completedToggleBounds)}`);
        await completedToggle.press('Enter');
        await page.waitForFunction(() => !document.querySelector('[data-cabinet-completion-details]')?.hidden);
        const completedExpandedMetrics = await page.locator('[data-cabinet-completion-pulse]').evaluate(node => ({
            overflow: node.scrollWidth - node.clientWidth,
            detailColumns: getComputedStyle(node.querySelector('[data-cabinet-completion-details]')).gridTemplateColumns,
            projectionReads: window.__MY_DAY_INTERACTIONS__.state.completedProjectionReads,
            buttonLeaks: Array.from(node.querySelectorAll('button')).filter(button => button.offsetParent !== null).map(button => {
                const container = node.getBoundingClientRect();
                const rect = button.getBoundingClientRect();
                return {
                    text: button.textContent.trim(),
                    left: Math.round(rect.left - container.left),
                    right: Math.round(rect.right - container.right),
                    top: Math.round(rect.top - container.top),
                    bottom: Math.round(rect.bottom - container.bottom)
                };
            }).filter(item => item.left < -1 || item.right > 1 || item.top < -1 || item.bottom > 1)
        }));
        assert.ok(completedExpandedMetrics.overflow <= 1, `completed pulse expanded overflows horizontally: ${JSON.stringify(completedExpandedMetrics)}`);
        assert.equal(completedExpandedMetrics.projectionReads, 0, 'completed details toggle must not reload projection');
        assert.deepEqual(completedExpandedMetrics.buttonLeaks, [], `completion buttons leak outside the container: ${JSON.stringify(completedExpandedMetrics)}`);
        assert.equal(await page.locator('[data-cabinet-completion-tab="today"]').getAttribute('aria-controls'), 'cabinetCompletionDetails');
        assert.equal(await page.locator('[data-cabinet-completion-tab="history"]').getAttribute('aria-controls'), 'cabinetCompletionDetails');
        if (viewport.width <= 640) {
            assert.ok(!completedExpandedMetrics.detailColumns.includes(' '), `mobile completed details should be one column: ${JSON.stringify(completedExpandedMetrics)}`);
        }
        assert.equal(await page.locator('[data-cabinet-completion-extra]').isHidden(), true, 'extra completion rows are hidden before Show more');
        await page.locator('[data-cabinet-completion-all]').click();
        await page.waitForFunction(() => !document.querySelector('[data-cabinet-completion-extra]')?.hidden);
        assert.equal(await page.evaluate(() => window.__MY_DAY_INTERACTIONS__.state.completedProjectionReads), 0, 'Show more must be local and not reload projection');
        assert.match(await page.locator('[data-cabinet-completion-extra]').innerText(), /Виконано 2 підпунктів/);
        await page.locator('[data-cabinet-completion-tab="history"]').click();
        await page.waitForFunction(() => window.__MY_DAY_INTERACTIONS__.state.completedActiveTab === 'history');
        assert.equal(await page.evaluate(() => window.__MY_DAY_INTERACTIONS__.state.completedProjectionReads), 0, 'History tab switch must not reload projection');
        assert.match(await page.locator('[data-cabinet-completion-details]').textContent(), /Завантажено 3 із 5/);
        assert.equal(await page.locator('[data-cabinet-completion-details] .cabinet-completion-row').count(), 1, 'History starts with compact visible rows');
        await page.locator('[data-cabinet-completion-all]').click();
        await page.waitForFunction(() => document.querySelectorAll('[data-cabinet-completion-details] .cabinet-completion-row').length === 3);
        assert.equal(await page.evaluate(() => window.__MY_DAY_INTERACTIONS__.state.completedHistoryApiReads), 0, 'local History rows expand before API pagination');
        await page.evaluate(() => { window.__MY_DAY_INTERACTIONS__.state.completedHistoryFetchMode = 'fail'; });
        await page.locator('[data-cabinet-completion-all]').click();
        await page.waitForSelector('.cabinet-completion-loading');
        await page.evaluate(() => window.__MY_DAY_INTERACTIONS__.state.resolveCompletionHistoryRequest());
        await page.waitForSelector('.cabinet-completion-error', { timeout: 5_000 });
        assert.match(await page.locator('.cabinet-completion-error').textContent(), /History API down/);
        assert.equal(await page.locator('[data-cabinet-completion-details] .cabinet-completion-row').count(), 3, 'failed API page must preserve loaded History rows');
        await page.evaluate(() => { window.__MY_DAY_INTERACTIONS__.state.completedHistoryFetchMode = 'success'; });
        await page.locator('[data-cabinet-completion-all]').click();
        await page.waitForSelector('.cabinet-completion-loading');
        await page.evaluate(() => window.__MY_DAY_INTERACTIONS__.state.resolveCompletionHistoryRequest());
        await page.waitForFunction(() => window.__MY_DAY_INTERACTIONS__.state.completedHistoryApiReads === 2);
        await page.waitForFunction(() => document.querySelectorAll('[data-cabinet-completion-details] .cabinet-completion-row').length === 5);
        const historyRows = await page.locator('[data-cabinet-completion-details] .cabinet-completion-row').evaluateAll(rows => rows.map(row => ({
            id: row.dataset.taskId,
            text: row.textContent.trim()
        })));
        assert.equal(new Set(historyRows.map(row => row.id)).size, historyRows.length, `History rows must be deduped by task id: ${JSON.stringify(historyRows)}`);
        assert.equal(historyRows.some(row => /duplicate/i.test(row.text)), false, `duplicate API row should not replace existing row: ${JSON.stringify(historyRows)}`);
        await page.evaluate(() => window.__MY_DAY_INTERACTIONS__.simulateCompletionProjectionRefresh());
        assert.equal(await page.evaluate(() => window.__MY_DAY_INTERACTIONS__.state.completedActiveTab), 'history', 'projection refresh should preserve History tab state');
        assert.equal(await page.locator('[data-cabinet-completion-details] .cabinet-completion-row').count(), 5, 'projection refresh should preserve loaded History rows');
        assert.equal(await page.locator('[data-cabinet-completion-all]').count(), 0, 'History hides Show more after all cursor pages are loaded');
        const firstCompletedRow = page.locator('[data-cabinet-completion-details] [data-cabinet-task-action="open"]').first();
        const completedRowBounds = await firstCompletedRow.boundingBox();
        assert.ok(completedRowBounds && completedRowBounds.height >= (viewport.width <= 640 ? 44 : 40), `completed row tap target is too small: ${JSON.stringify(completedRowBounds)}`);
        await firstCompletedRow.click();
        assert.equal(await page.evaluate(() => window.__MY_DAY_INTERACTIONS__.state.openedTaskId), 777);
        await page.waitForSelector('[data-task-detail-drawer][data-open-task-id="777"]', { state: 'visible' });
        assert.match(await page.locator('[data-task-detail-drawer]').textContent(), /task 777/);
        await completedToggle.click();
        await page.waitForFunction(() => document.querySelector('[data-cabinet-completion-details]')?.hidden);
        await assertNoOverflow(page);
        assert.deepEqual(pageErrors, [], `browser runtime errors: ${pageErrors.join('; ')}`);
    } finally {
        await page.close().catch(() => {});
        await context.close().catch(() => {});
    }
}

async function run() {
    const { chromium } = requirePlaywright();
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    const fixture = await createStaticServer();
    const browser = await chromium.launch({ headless: HEADLESS });
    try {
        await runScenario(browser, fixture, { dark: false, viewport: { width: 1440, height: 900 } });
        await runScenario(browser, fixture, { dark: true, viewport: { width: 1440, height: 900 } });
        await runScenario(browser, fixture, { dark: false, viewport: { width: 1280, height: 900 } });
        await runScenario(browser, fixture, { dark: true, viewport: { width: 1280, height: 900 } });
        await runScenario(browser, fixture, { dark: false, viewport: { width: 1280, height: 720 } });
        await runScenario(browser, fixture, { dark: true, viewport: { width: 1280, height: 720 } });
        await runScenario(browser, fixture, { dark: false, viewport: { width: 390, height: 844 } });
        await runScenario(browser, fixture, { dark: true, viewport: { width: 390, height: 844 } });
        console.log('My Day interactions browser smoke passed');
    } finally {
        await browser.close().catch(() => {});
        await new Promise(resolve => fixture.server.close(resolve));
    }
}

run().catch(error => {
    console.error(`My Day interactions browser smoke failed: ${error.stack || error.message}`);
    process.exitCode = 1;
});
