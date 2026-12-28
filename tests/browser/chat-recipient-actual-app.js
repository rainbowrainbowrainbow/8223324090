'use strict';

// Two people in two clean browser contexts against the real app and a disposable database:
// unread and reading, deleted messages and their quotes, forwarded files, threads on every size,
// typing, read marks, edits, reactions, mentions, the archive and work without the live connection.
// Run: npm run test:browser:chat-recipient:isolated

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { SIZES, checkThread, declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.CHAT_RECIPIENT_SHOT_DIR || path.resolve(__dirname, '../../output/chat-recipient-browser');
const SECRET = 'Таємний текст для видалення';
const DELETED = 'Повідомлення видалено';
// A whole 1x1 picture: the site decodes an upload and refuses a damaged one.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWP4//8/AAX+Av5Y8msOAAAAAElFTkSuQmCC', 'base64');

async function openAs(browser, f, actor, channelId, viewport, mobile = false, link = null) {
    const context = await browser.newContext({ locale: 'uk-UA', viewport, hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block' });
    // `link.down` plays a network that lets pages through but not the live connection.
    if (link) await context.routeWebSocket(/\/ws/, (ws) => (link.down ? ws.close() : ws.connectToServer()));
    await context.addInitScript(({ token, user, id }) => {
        localStorage.setItem('pzp_token', token);
        localStorage.setItem('pzp_access_token', token);
        localStorage.setItem('pzp_current_user', JSON.stringify(user));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_crm_business_context_user', String(user.id));
        localStorage.setItem('chatLastActiveChannelId', String(id));
        // A headless page always reports focus, so "in another window" is played here.
        window.__away = false;
        Object.defineProperty(document, 'visibilityState', { get: () => (window.__away ? 'hidden' : 'visible') });
        document.hasFocus = () => !window.__away;
    }, { token: actor.token, user: actor.user, id: channelId });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.errors = [];
    page.on('pageerror', (error) => page.errors.push(error.message));
    await page.goto(f.origin + '/chat', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector(`.chat-channel-item.active[data-channel-id="${channelId}"]`, { state: 'attached' });
    await page.waitForSelector('#chatInput:not([disabled])');
    await declineNotifications(page);
    return page;
}

const bubble = (page, id) => page.locator(`#chatMessages .chat-message[data-message-id="${id}"]`);
const item = (page, id) => page.locator(`.chat-channel-item[data-channel-id="${id}"]`);
const setAway = (page, away) => page.evaluate((value) => {
    window.__away = value;
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event(value ? 'blur' : 'focus'));
}, away);

async function menu(page, id, action) {
    await bubble(page, id).locator('.chat-bubble').click({ button: 'right' });
    await page.locator(`#chatContextMenu [data-action="${action}"]`).click();
}

async function poll(check, label) {
    const deadline = Date.now() + 15000;
    for (;;) {
        if (await check()) return;
        if (Date.now() > deadline) throw new Error('Timed out: ' + label);
        await new Promise((resolve) => setTimeout(resolve, 150));
    }
}

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createParkWorkFixture(['waiter', 'hr']);
    const sender = f.root;
    const reader = f.actors[0];
    const outsider = f.actors[1];
    const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, name + '.png') });
    const api = async (actor, method, route, body) => {
        const response = await f.api(actor, method, '/api/chat' + route, body);
        assert.ok(response.status < 300, `${method} ${route}: ${response.status} ${JSON.stringify(response.data)}`);
        await new Promise((resolve) => setTimeout(resolve, 600)); // one message per half a second is allowed
        return response.data;
    };
    const channel = async (name) => {
        const created = await api(sender, 'POST', '/channels', { name: name + '-' + f.suffix });
        await api(sender, 'POST', `/channels/${created.id}/members`, { userId: reader.id });
        return created.id;
    };
    const say = (actor, id, content, extra = {}) => api(actor, 'POST', `/channels/${id}/messages`, { content, ...extra });
    const serverUnread = async (id) => {
        const { data } = await f.api(reader, 'GET', '/api/chat/channels');
        return (Array.isArray(data) ? data : data.channels).find((ch) => String(ch.id) === String(id)).unreadCount;
    };
    const history = async (actor, id) => (await f.api(actor, 'GET', `/api/chat/channels/${id}/messages`)).data;
    const browser = await requirePlaywright().chromium.launch({ headless: true, ...(process.platform === 'win32' ? { channel: 'chrome' } : {}) });
    const passed = (name) => console.log('PASS ' + name);
    const failures = [];
    let a; let b;
    // A failed section does not hide the result of the next ones.
    const section = async (name, check) => {
        try {
            await check();
            passed(name);
        } catch (error) {
            failures.push(name);
            console.error('FAIL ' + name + '\n' + error.stack);
            for (const [who, page] of [['a', a], ['b', b]]) await shot(page, `failure-${name.split(':')[0]}-${failures.length}-${who}`).catch(() => {});
        }
    };
    try {
        const first = await channel('Перший');
        const second = await channel('Другий');
        for (let i = 0; i < 20; i++) await say(sender, first, 'Старе повідомлення ' + i);
        a = await openAs(browser, f, sender, first, { width: 1280, height: 800 });
        b = await openAs(browser, f, reader, first, { width: 1280, height: 800 });
        // Opened at the first unread message: the rest stays unread until it is scrolled to.
        await b.locator('#chatMessages').getByText('Старе повідомлення 0').waitFor();
        await b.waitForTimeout(1000);
        assert.equal(await serverUnread(first), 20);
        assert.equal(await item(b, first).locator('.chat-channel-badge').innerText(), '20');
        await b.locator('#chatMessages').hover();
        await b.mouse.wheel(0, 5000);
        await poll(async () => await serverUnread(first) === 0, 'read after scrolling down');
        await poll(async () => await item(b, first).locator('.chat-channel-badge').count() === 0, 'badge gone after scrolling down');
        passed('9: opened higher up is read only at the end');

        // 9. Another chat: preview and counter change, nothing is read.
        await section('9: other chat shows preview and unread', async () => {
            await item(a, second).click();
            await a.fill('#chatInput', 'Новина');
            await a.click('#chatSendBtn');
            await poll(async () => /Новина/.test(await item(b, second).locator('.chat-channel-preview:not([hidden])').innerText()), 'preview of the other chat');
            assert.equal(await item(b, second).locator('.chat-channel-badge').innerText(), '1');
            assert.equal(await serverUnread(second), 1);
            await shot(b, '09-other-chat-unread');
        });

        await section('9: reading on a phone clears only that account’s badge on desktop', async () => {
            const phone = await openAs(browser, f, reader, second, { width: 390, height: 844 }, true);
            try {
                await phone.locator('#chatMessages').getByText('Новина', { exact: true }).waitFor();
                await poll(async () => await serverUnread(second) === 0, 'phone read saved');
                await poll(async () => await item(b, second).locator('.chat-channel-badge').count() === 0,
                    'desktop updates without reloading or opening the other chat');
                assert.equal(await item(b, first).evaluate(el => el.classList.contains('active')), true);
                assert.deepEqual(phone.errors, []);
                await shot(b, '09-other-device-read');
            } finally {
                await phone.context().close();
            }
        });

        // 9. The same chat while the window is in the background: delivered, not read.
        await section('9: background window does not read', async () => {
            await item(a, first).click();
            await setAway(b, true);
            await a.fill('#chatInput', 'Поки вас не було');
            await a.click('#chatSendBtn');
            await b.locator('#chatMessages').getByText('Поки вас не було').waitFor();
            await poll(async () => await item(b, first).locator('.chat-channel-badge').count() === 1, 'badge while away');
            await b.waitForTimeout(1500);
            assert.equal(await serverUnread(first), 1);
            await setAway(b, false);
            await poll(async () => await serverUnread(first) === 0, 'read after coming back');
            await poll(async () => await item(b, first).locator('.chat-channel-badge').count() === 0, 'badge gone after coming back');
        });

        // 8. Deleting reaches the other person, the quote and the offline copy.
        await section('8: deletion reaches quotes, the other person and the offline copy', async () => {
            const original = await say(sender, first, SECRET);
            const quote = await say(reader, first, 'Відповідь на нього', { replyTo: original.id });
            await say(sender, second, 'Копія: ' + SECRET);
            await bubble(b, quote.id).locator('.chat-reply-block', { hasText: SECRET }).waitFor();
            await bubble(a, quote.id).waitFor();
            await menu(a, original.id, 'delete');
            await a.getByRole('button', { name: 'Видалити', exact: true }).last().click();
            for (const page of [a, b]) {
                await bubble(page, quote.id).locator('.chat-reply-block', { hasText: DELETED }).waitFor();
                await bubble(page, original.id).getByText(DELETED).waitFor();
                assert.doesNotMatch(await page.locator('#chatMessages').innerText(), new RegExp(SECRET));
            }
            await shot(b, '08-deleted-quote');
            assert.doesNotMatch(JSON.stringify(await history(reader, first)), new RegExp(SECRET));
            assert.match(JSON.stringify(await history(reader, second)), new RegExp(SECRET), 'an independent copy stays');
            await b.waitForTimeout(3000);
            const offline = await b.evaluate(async () => {
                const rows = [];
                for (const { name } of await indexedDB.databases()) {
                    const db = await new Promise((resolve, reject) => {
                        const open = indexedDB.open(name);
                        open.onsuccess = () => resolve(open.result);
                        open.onerror = () => reject(open.error);
                    });
                    for (const store of db.objectStoreNames) {
                        rows.push(await new Promise((resolve) => {
                            const all = db.transaction(store).objectStore(store).getAll();
                            all.onsuccess = () => resolve(all.result);
                        }));
                    }
                    db.close();
                }
                return JSON.stringify(rows);
            });
            assert.match(offline, /Відповідь на нього/, 'the history is kept offline');
            // The independent copy may be there as the preview of the other chat.
            assert.doesNotMatch(offline.replaceAll('Копія: ' + SECRET, ''), new RegExp(SECRET));
            await b.reload();
            await declineNotifications(b);
            await bubble(b, quote.id).locator('.chat-reply-block', { hasText: DELETED }).waitFor();
        });

        // 10. Forwarding a file moves the real file, with and without a caption.
        await section('10: TXT and PNG forwarded with name and bytes', async () => {
            const files = [['Меню на суботу.txt', Buffer.from('Піца 12\nСік 30\n'), 'text/plain'], ['Схема залу.png', PNG, 'image/png']];
            for (const [name, bytes, type] of files) {
                for (const caption of ['', 'Подивіться, будь ласка']) {
                    const form = new FormData();
                    form.append('file', new Blob([bytes], { type }), name);
                    if (caption) form.append('caption', caption);
                    const uploaded = await fetch(`${f.origin}/api/chat/channels/${first}/upload`, { method: 'POST', headers: f.headers(sender), body: form });
                    assert.equal(uploaded.status, 201);
                    const source = await uploaded.json();
                    await bubble(b, source.id).waitFor();
                    await menu(b, source.id, 'forward');
                    await b.locator('#chatForwardChannelList button', { hasText: 'Другий' }).first().click();
                    await b.locator('#chatForwardSend').click();
                    await b.locator('#chatForwardOverlay').waitFor({ state: 'hidden' });
                    const copy = (await history(sender, second)).filter((msg) => msg.metadata && msg.metadata.file).pop();
                    assert.ok(copy && copy.id !== source.id, name + ' arrived');
                    assert.equal(copy.metadata.file.name, name);
                    assert.notEqual(copy.metadata.file.url, source.metadata.file.url);
                    const got = await fetch(new URL(copy.metadata.file.url, f.origin), { headers: f.headers(sender) });
                    assert.equal(got.status, 200);
                    assert.deepEqual(Buffer.from(await got.arrayBuffer()), bytes, name + ' has the same bytes');
                    if (caption) assert.match(JSON.stringify(copy), /Подивіться/);
                    await b.waitForTimeout(700);
                }
            }
            await item(a, second).click();
            await a.locator('#chatMessages').getByText('Меню на суботу.txt').first().waitFor();
            await shot(a, '10-forwarded-files');
        });

        // 16. Threads: from the menu, then by the button, on every size.
        await item(a, first).click();
        const root = await say(sender, first, 'Хто зможе вийти в суботу?');
        await bubble(b, root.id).waitFor();
        await bubble(b, root.id).locator('.chat-bubble').click({ button: 'right' });
        assert.match(await b.locator('#chatContextMenu [data-action="thread"]').innerText(), /Почати тред/);
        await shot(b, '16-menu');
        await b.locator('#chatContextMenu [data-action="thread"]').click();
        await b.fill('#chatThreadInput', 'Я зможу');
        await b.click('#chatThreadSendBtn');
        await bubble(a, root.id).getByRole('button', { name: '1 відповідь' }).waitFor();
        await b.locator('.chat-thread-msg', { hasText: 'Я зможу' }).waitFor();
        await b.waitForTimeout(600);
        assert.equal(await b.locator('.chat-thread-msg').count(), 1, 'an own reply is shown once');
        await api(sender, 'POST', `/messages/${root.id}/thread`, { content: 'Чудово, дякую!' });
        await b.locator('.chat-thread-msg', { hasText: 'Чудово' }).waitFor();
        for (let i = 0; i < 12; i++) await say(sender, first, 'Нове повідомлення ' + i);

        for (const [name, width, height, mobile] of SIZES) {
            const page = await openAs(browser, f, reader, first, { width, height }, mobile);
            await checkThread(page, { name, width, mobile, rootId: root.id, shot: (step) => shot(page, `16-${name}-${step}`) });
            assert.deepEqual(page.errors, []);
            await page.context().close();
            passed('16: ' + name);
        }

        await b.click('.chat-thread-close');
        const typingIn = (page, id) => item(page, id).locator('.chat-channel-preview.is-typing');
        await section('typing: header and list of the other person, gone with the message', async () => {
            await a.locator('#chatInput').pressSequentially('Пишу', { delay: 60 });
            await b.locator('#chatHeaderDesc.is-typing', { hasText: 'друкує' }).waitFor();
            assert.equal(await a.locator('#chatHeaderDesc.is-typing').count(), 0, 'nobody sees own typing');
            await shot(b, 'typing-header');
            await a.click('#chatSendBtn');
            await b.locator('#chatHeaderDesc.is-typing').waitFor({ state: 'detached', timeout: 3000 });
            await item(a, second).click();
            // The client reports typing once in 3 seconds for all chats, so a person has to type a little longer here.
            await a.locator('#chatInput').pressSequentially('Ще одне повідомлення', { delay: 180 });
            await typingIn(b, second).filter({ hasText: 'друкує' }).waitFor();
            await shot(b, 'typing-list');
            await a.fill('#chatInput', '');
            await typingIn(b, second).waitFor({ state: 'detached', timeout: 8000 });
            await item(a, first).click();
        });

        await section('read mark: one tick until the other person reads', async () => {
            await item(b, second).click();
            await a.fill('#chatInput', 'Хто прочитає?');
            await a.click('#chatSendBtn');
            const mark = a.locator('#chatMessages .chat-message.own', { hasText: 'Хто прочитає?' }).locator('.chat-read-check');
            await a.waitForTimeout(1500);
            assert.equal(await mark.innerText(), '✓');
            await item(b, first).click();
            await poll(async () => await mark.innerText() === '✓✓', 'two ticks after reading');
            await shot(a, 'read-mark');
        });

        await section('7: an edit changes the bubble and the list of both', async () => {
            const last = await say(sender, first, 'Зустріч о 15:00');
            await bubble(b, last.id).waitFor();
            await item(b, second).click();
            await menu(a, last.id, 'edit');
            await a.fill('#chatInput', 'Зустріч о 16:00');
            await a.click('#chatSendBtn');
            for (const page of [a, b]) {
                await item(page, first).locator('.chat-channel-preview', { hasText: 'Зустріч о 16:00' }).waitFor();
            }
            await item(b, first).click();
            await bubble(b, last.id).locator('.chat-bubble-edited').waitFor();
            await shot(b, '07-edited');
        });

        await section('3: a reaction on a pinned message with a reminder', async () => {
            const msg = await say(sender, first, 'Не забути торт');
            await api(sender, 'POST', `/channels/${first}/pinned`, { messageId: msg.id });
            await api(sender, 'POST', `/messages/${msg.id}/remind`, { remindAt: new Date(Date.now() + 86400000).toISOString() });
            await a.reload();
            await declineNotifications(a);
            await bubble(a, msg.id).waitFor();
            await api(reader, 'POST', `/messages/${msg.id}/reactions`, { emoji: '👍' });
            for (const page of [a, b]) await bubble(page, msg.id).locator('.chat-reaction-chip').waitFor();
            await a.waitForTimeout(300);
            assert.ok(await a.locator('#chatMessages').evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight) < 2, 'the reaction on the last message is whole');
            await shot(a, '03-reaction');
            await bubble(a, msg.id).locator('.chat-reaction-chip').click();
            await poll(async () => /2/.test(await bubble(b, msg.id).locator('.chat-reaction-count').innerText()), 'second reaction');
        });

        await section('4: a mention outside the channel offers to add the person', async () => {
            const canSee = async () => (await f.api(outsider, 'GET', `/api/chat/channels/${first}/messages`)).status;
            await a.fill('#chatInput', '');
            await a.locator('#chatInput').pressSequentially('@' + outsider.username);
            await a.locator('.chat-mention-item.outside').waitFor();
            await shot(a, '04-outside');
            await a.locator('.chat-mention-item.outside').first().click();
            const dialog = a.getByRole('button', { name: 'Додати в канал', exact: true }).last();
            await dialog.waitFor();
            await shot(a, '04-dialog');
            assert.ok(await canSee() >= 400, 'nobody is added before the answer');
            await dialog.click();
            await poll(async () => await a.inputValue('#chatInput') === `@${outsider.username} `, 'mention inserted');
            assert.equal(await canSee(), 200);
            await a.fill('#chatInput', '');
        });

        await section('2: messages arrive without the live connection and after it is back', async () => {
            const link = { down: true };
            const c = await openAs(browser, f, reader, first, { width: 390, height: 844 }, true, link);
            try {
                await c.waitForTimeout(1000);
                assert.equal(await c.evaluate(() => ParkWS.isConnected()), false);
                await say(sender, first, 'Без живого звʼязку');
                await c.locator('#chatMessages').getByText('Без живого звʼязку').waitFor({ timeout: 40000 });
                await shot(c, '02-polled');
                link.down = false;
                await c.waitForFunction(() => ParkWS.isConnected(), null, { timeout: 60000 });
                await say(sender, first, 'Звʼязок повернувся');
                await c.locator('#chatMessages').getByText('Звʼязок повернувся').waitFor({ timeout: 5000 });
                assert.equal(await c.locator('#chatMessages').getByText('Без живого звʼязку').count(), 1);
                assert.deepEqual(c.errors, []);
            } finally {
                await c.context().close();
            }
        });

        await section('1: the archive removes the channel from both lists, restoring returns it', async () => {
            await api(sender, 'DELETE', `/channels/${second}`);
            for (const page of [a, b]) await poll(async () => await item(page, second).count() === 0, 'gone from the list');
            await api(sender, 'POST', `/channels/${second}/restore`);
            for (const page of [a, b]) await poll(async () => await item(page, second).count() === 1, 'back in the list');
        });
        assert.deepEqual([...a.errors, ...b.errors], []);
        assert.deepEqual(failures, []);
    } catch (error) {
        for (const [name, page] of [['a', a], ['b', b]]) if (page) await shot(page, 'failure-' + name).catch(() => {});
        throw error;
    } finally {
        await browser.close();
        await f.db.end();
    }
}

run().catch((error) => { console.error(error.stack); process.exitCode = 1; });
