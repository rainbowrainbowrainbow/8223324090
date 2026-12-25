'use strict';

// Real sidebar DOM/clicks at 414x896 with synthetic task permissions. Fixture only:
// it proves where the tasks widget and nav lead, not live data or server access.
const assert = require('node:assert/strict');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');
const { getPermissions } = require('../../config/roles');
const { createStaticServer, requirePlaywright } = require('./timeline-room-summary-browser-smoke');

function fixture(user, snapshot) {
    return `<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Task entry</title><link rel="stylesheet" href="/css/base.css"><link rel="stylesheet" href="/css/layout.css">
    <link rel="stylesheet" href="/css/sidebar-aurora.css"></head><body class="shell-ready" data-page-group="crm">
    <button id="sidebarToggle" type="button" aria-label="Робоче меню">Меню</button>
    <div id="sidebarOverlay" class="sidebar-overlay hidden"></div>
    <aside id="sidebarNav" class="sidebar-nav"><div class="sidebar-header"><div class="sidebar-brand">CRM</div></div>
    <nav id="sidebarLinks" class="sidebar-links" aria-label="Робочі розділи"></nav></aside>
    <main id="main-content"><h1>Task entry</h1></main>
    <script>localStorage.setItem('pzp_token','synthetic');localStorage.setItem('pzp_current_user',${JSON.stringify(JSON.stringify(user))});
    window.AppState={currentUser:${JSON.stringify(user)}};
    window.RolePreview={getPreviewRole:()=>null,getEffectiveRole:()=>AppState.currentUser.role};
    window.CrmBusinessContext={current:()=> 'event_genix',hasModule:()=>true,activeProfile:()=>null};
    window.canAccessPage=page=>(${JSON.stringify(snapshot.pages)})[page.split('?')[0]]===true;
    window.canUseAction=action=>(${JSON.stringify(snapshot.actions)})[action]===true;
    </script><script src="/js/components/sidebar.js"></script>
    <script>Sidebar.render('#sidebarLinks',{refreshOperational:false});Sidebar.initToggle();Sidebar.initUserCard();Sidebar.refreshTaskMiniWidget({force:true});</script></body></html>`;
}

async function main() {
    const { server, baseUrl } = await createStaticServer();
    const browser = await requirePlaywright().chromium.launch({ headless: true,
        ...(process.env.EVENTGENIX_BROWSER_CHANNEL ? { channel: process.env.EVENTGENIX_BROWSER_CHANNEL } : {}) });
    try {
        for (const { role, expected } of [{ role: 'instructor', expected: '/profile?tab=myday' }, { role: 'director', expected: '/tasks?view=my' }]) {
            const user = { id: 801, name: 'Тестовий працівник', username: `task_entry_${role}`, role, roles: [role] };
            const context = await browser.newContext({ viewport: { width: 414, height: 896 }, serviceWorkers: 'block' });
            const page = await context.newPage();
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.route('**/api/**', route => route.fulfill({ json: {} }));
            await page.route('**/api/tasks/permissions', route => route.fulfill({ json: { success: true, permissions: getPermissions({ role }) } }));
            for (const url of ['/__task-entry', '/profile?tab=myday', '/tasks?view=my']) {
                await page.route(`${baseUrl}${url}`, route => route.fulfill({ contentType: 'text/html', body: fixture(user, buildCapabilitySnapshot(user)) }));
            }
            // Counters are off by default; this person switched the task one on.
            await page.addInitScript(() => localStorage.setItem('eg_sidebar_tiles_v1:801', '["tasks"]'));
            await page.goto(`${baseUrl}/__task-entry`);
            await page.locator('#sidebarToggle').click();
            const widget = page.locator('#focusChipTasks');
            await widget.waitFor({ state: 'attached' });
            await page.waitForFunction(expectedHref => document.getElementById('focusChipTasks')?.getAttribute('href') === expectedHref, expected);
            await widget.scrollIntoViewIfNeeded();
            await widget.click();
            await page.waitForURL(`${baseUrl}${expected}`);
            assert.deepEqual(errors, [], `${role}: browser errors`);
            await context.close();
        }
        console.log('Sidebar task-entry browser smoke passed (non-manager -> My Day, manager -> Task Center).');
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
