'use strict';

// Real app, disposable database: the switch «Надсилати сюди рішення по задачах» in the chat settings,
// the closed test chat of the owner and the decisions that arrive in it.
// Run: npm run test:browser:task-outcome-chat:isolated

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.TASK_OUTCOME_CHAT_SHOT_DIR || path.resolve(__dirname, '../../output/task-outcome-chat');
const MIGRATION = path.resolve(__dirname, '../../db/migrations/517_chat_task_outcomes.sql');
const SIZES = [
    { name: 'phone-390', viewport: { width: 390, height: 844 }, mobile: true },
    { name: 'desktop-1280', viewport: { width: 1280, height: 800 }, mobile: false }
];

async function openChat(browser, f, actor, channelId, { viewport, mobile }) {
    const context = await browser.newContext({ locale: 'uk-UA', viewport, hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block', deviceScaleFactor: 2 });
    await context.addInitScript(({ token, user, id }) => {
        localStorage.setItem('pzp_token', token);
        localStorage.setItem('pzp_access_token', token);
        localStorage.setItem('pzp_current_user', JSON.stringify(user));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_crm_business_context_user', String(user.id));
        localStorage.setItem('chatLastActiveChannelId', String(id));
    }, { token: actor.token, user: actor.user, id: channelId });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.errors = [];
    page.on('pageerror', error => page.errors.push(error.message));
    await page.goto(f.origin + '/chat', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector(`.chat-channel-item.active[data-channel-id="${channelId}"]`, { state: 'attached' });
    await page.waitForSelector('#chatInput:not([disabled])');
    await declineNotifications(page);
    return page;
}

async function openSettings(page) {
    const info = page.locator('#chatInfoBtn');
    if (!await info.isVisible()) await page.getByRole('button', { name: /Ще|Дії|Меню чату/ }).first().click();
    await info.click();
    await page.waitForSelector('#chatInfoPanelBody .chat-info-member');
}

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createParkWorkFixture(['waiter', 'admin']);
    const [worker, admin] = f.actors;
    const call = async (actor, method, route, body) => {
        const response = await f.api(actor, method, route, body);
        assert.ok(response.status < 300, `${method} ${route}: ${response.status} ${JSON.stringify(response.data)}`);
        return response.data;
    };
    const channelsOf = async actor => (await call(actor, 'GET', '/api/chat/channels')).map(channel => Number(channel.id));
    const posts = async id => (await f.db.query("SELECT content FROM chat_messages WHERE channel_id = $1 AND content_type = 'system' ORDER BY seq", [id])).rows.map(row => row.content);
    const total = async () => Number((await f.db.query('SELECT COUNT(*) FROM chat_messages')).rows[0].count);
    const task = async title => {
        const { rows: [row] } = await f.db.query(
            `INSERT INTO tasks (title, status, workflow_state, owner_user_id, assigned_to, visibility, deadline, business_context, created_by)
             VALUES ($1, 'todo', 'todo', $2, 'Synthetic work waiter', 'team', NOW() - INTERVAL '1 hour', 'event_genix', 'browser_fixture') RETURNING id`, [title, worker.id]);
        return row.id;
    };
    const browser = await requirePlaywright().chromium.launch({ headless: true });
    try {
        // Off by default: a decision writes nothing to any chat, personal ones included.
        const before = await total();
        const silent = await task('Перевірити стіл 1');
        await call(worker, 'POST', `/api/tasks/${silent}/excuse`, { reason: 'не було світла' });
        await call(f.root, 'POST', `/api/tasks/${silent}/excuse-decision`, { decision: 'rejected' });
        assert.equal(await total(), before);
        console.log('PASS nothing is sent while every switch is off');

        // Schema upgrade is inert. Create a separate synthetic owner channel through the app.
        await f.db.query(fs.readFileSync(MIGRATION, 'utf8'));
        assert.equal((await f.db.query("SELECT id FROM chat_channels WHERE slug = 'task-outcomes-test'")).rowCount, 0);
        const ownerChannel = await call(f.root, 'POST', '/api/chat/channels', { name: 'Рішення по задачах (тест) ' + f.suffix });
        await call(f.root, 'PATCH', '/api/chat/channels/' + ownerChannel.id, { taskOutcomesEnabled: true });
        const { rows: chats } = await f.db.query('SELECT id FROM chat_channels WHERE id=$1 AND NOT is_default', [ownerChannel.id]);
        assert.deepEqual((await f.db.query('SELECT user_id FROM chat_channel_members WHERE channel_id=$1', [ownerChannel.id])).rows,
            [{ user_id: f.root.id }]);
        assert.equal(chats.length, 1);
        const testChat = chats[0].id;
        assert.ok((await channelsOf(f.root)).includes(testChat));
        for (const actor of [worker, admin]) {
            assert.equal((await channelsOf(actor)).includes(testChat), false);
            assert.equal((await f.api(actor, 'GET', `/api/chat/channels/${testChat}/messages`)).status, 403);
            assert.notEqual((await f.api(actor, 'POST', `/api/chat/channels/${testChat}/join`)).status, 200);
            assert.equal((await f.api(actor, 'PATCH', `/api/chat/channels/${testChat}`, { taskOutcomesEnabled: false })).status, 403);
        }
        console.log('PASS the test chat is visible to its owner only');

        const other = (await call(f.root, 'POST', '/api/chat/channels', { name: 'Зміна ' + f.suffix })).id;
        const first = await task('Підготувати кімнату «Динозавр»');
        await call(worker, 'POST', `/api/tasks/${first}/excuse`, { reason: 'затримали доставку кульок' });
        await call(f.root, 'POST', `/api/tasks/${first}/excuse-decision`, { decision: 'excused', reason: 'погоджено' });
        await call(worker, 'POST', `/api/tasks/${await task('Помити стіл у залі')}/outcome`, { outcome: 'missed', reason: 'не встигли до закриття' });
        assert.equal((await posts(testChat)).length, 3);
        assert.deepEqual(await posts(other), []);
        console.log('PASS decisions reach the test chat and no other');

        for (const size of SIZES) {
            const page = await openChat(browser, f, f.root, testChat, size);
            await page.locator('#chatMessages').getByText('Причину прийнято').waitFor();
            assert.equal(await page.locator('#chatMessages').getByText('Відкрити задачу').count(), (await posts(testChat)).length);
            await page.screenshot({ path: path.join(OUTPUT, `${size.name}-test-chat.png`) });
            await openSettings(page);
            assert.equal(await page.locator('#_infoPanelTaskOutcomes').isChecked(), true);
            await page.screenshot({ path: path.join(OUTPUT, `${size.name}-test-chat-settings.png`) });
            assert.deepEqual(page.errors, []);
            await page.goto(new URL(await page.locator('#chatMessages a', { hasText: 'Відкрити задачу' }).first().getAttribute('href'), f.origin).href);
            await page.locator('dialog[open]').getByText('Підготувати кімнату «Динозавр»').first().waitFor();
            await page.screenshot({ path: path.join(OUTPUT, `${size.name}-task.png`) });
            await page.context().close();

            const ordinary = await openChat(browser, f, f.root, other, size);
            await openSettings(ordinary);
            const input = ordinary.locator('#_infoPanelTaskOutcomes');
            assert.equal(await input.isChecked(), false);
            await ordinary.screenshot({ path: path.join(OUTPUT, `${size.name}-off.png`) });
            const saved = enabled => ordinary.waitForResponse(response => response.request().method() === 'PATCH'
                && response.request().postDataJSON().taskOutcomesEnabled === enabled && response.ok());
            const label = ordinary.getByText('Надсилати сюди рішення по задачах', { exact: true });
            await Promise.all([saved(true), label.click()]);
            const count = (await posts(other)).length;
            await call(worker, 'POST', `/api/tasks/${await task('Винести сміття')}/outcome`, { outcome: 'missed' });
            assert.equal((await posts(other)).length, count + 1);
            await ordinary.screenshot({ path: path.join(OUTPUT, `${size.name}-on.png`) });
            await Promise.all([saved(false), label.click()]);
            await call(worker, 'POST', `/api/tasks/${await task('Закрити вікна')}/outcome`, { outcome: 'missed' });
            assert.equal((await posts(other)).length, count + 1);
            assert.deepEqual(ordinary.errors, []);
            await ordinary.context().close();
            console.log('PASS the switch works on ' + size.name);
        }
    } finally {
        await browser.close();
        await f.db.end();
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
