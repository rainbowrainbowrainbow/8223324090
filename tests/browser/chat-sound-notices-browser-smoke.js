#!/usr/bin/env node
'use strict';

// Browser smoke for sounds and notices: the chat menu keeps only the per-chat mute with its
// crossed-out bell, sound settings live in the profile, «Вийти» moves to the profile on phones,
// and neither the update banner nor a toast covers the message field.
// All API calls are answered from fixtures: nothing here talks to a real chat or person.

const assert = require('node:assert/strict');
const { PHONE, UA, createStaticServer, openContext, requirePlaywright, shot } = require('./chat-app-install-browser-smoke');

const SIZES = [1920, 1280, 1024, 820, 390, 320];
const CHANNEL = { id: 1, name: 'Загальний', type: 'group', unreadCount: 0, memberCount: 3, isDm: false, muted: false };
const json = (route, payload) => route.fulfill({
    status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(payload)
});

async function openAt(browser, baseUrl, width, extra = {}) {
    const view = width < 700
        ? { ...PHONE, viewport: { width, height: 800 }, userAgent: UA.android }
        : { viewport: { width, height: 900 } };
    const opened = await openContext(browser, baseUrl, { ...view, ...extra });
    const channel = { ...CHANNEL };
    await opened.context.route('**/api/chat/channels', (route) => json(route, [channel]));
    await opened.context.route('**/api/chat/mute-times', (route) => json(route, { hour: null, tomorrow: null, shift: null }));
    await opened.context.route('**/api/chat/channels/1/mute', (route) => {
        channel.muted = !!JSON.parse(route.request().postData() || '{}').muted;
        return json(route, { success: true, muted: channel.muted, mutedUntil: null });
    });
    return opened;
}

const shown = (page, selector) => page.locator(selector).first().isVisible();

// Everything a person touches to write a message, and whether a tap would really reach it.
function coveredControls(page) {
    return page.evaluate(() => ['#chatInput', '#chatVoiceBtn', '#chatPlusBtn', '#chatSendBtn', '#chatMoreBtn', '#chatProfileBtn', '#chatStickerBtn']
        .map((selector) => document.querySelector(selector))
        .filter((el) => el && el.getClientRects().length)
        .filter((el) => {
            const box = el.getBoundingClientRect();
            if (!box.width) return false;
            const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return !(top && (top === el || el.contains(top) || top.contains(el)));
        })
        .map((el) => el.id));
}

async function openChannel(page, baseUrl) {
    await page.goto(`${baseUrl}/chat`, { waitUntil: 'load' });
    await page.reload({ waitUntil: 'load' });
    await page.locator('[data-channel-id="1"]').first().waitFor();
    if (!(await shown(page, '#chatInput'))) await page.locator('[data-channel-id="1"]').first().click();
    await page.locator('#chatInput').waitFor({ state: 'visible' });
}

async function checkChat(browser, baseUrl, width) {
    const { context, page, state } = await openAt(browser, baseUrl, width);
    await openChannel(page, baseUrl);
    const name = `chat-${width}`;
    // A tablet with the CRM menu open once left the field one word wide.
    const field = await page.$eval('#chatInput', (el) => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }));
    assert.ok(field.width >= 190 && field.height <= 48, `${name}: room to write, ${JSON.stringify(field)}`);
    await shot(page, name);

    // Items 3 and 4: nothing about sounds or the push check is left in the chat menu.
    await page.click('#chatMoreBtn');
    const items = await page.$$eval('#chatMoreMenu button, #chatMoreMenu a', (els) => els.filter((el) => el.offsetParent).map((el) => el.textContent.trim()));
    assert.ok(items.some((text) => /Вимкнути сповіщення для цього чату/.test(text)), `${name}: mute entry, got ${items.join(' | ')}`);
    assert.deepEqual(items.filter((text) => /звук|Перевірити сповіщення|Налаштування/i.test(text)), [], `${name}: no sound or settings entries`);
    assert.equal(await page.locator('#chatSettingsBtn, #chatSoundBtn').count(), 0, `${name}: no gear or sound button`);
    await shot(page, `${name}-more`);
    await page.locator('#chatMoreMute').click();
    await page.locator('.chat-mute-popup [data-period="always"]').click();

    await page.waitForFunction(() => document.querySelector('#chatMuteBtn')?.classList.contains('muted-bell'));
    await page.keyboard.press('Escape');
    assert.ok(await shown(page, '#chatMuteBtn'), `${name}: crossed-out bell in the header`);
    assert.notEqual(await page.$eval('#chatMuteBtn', (el) => getComputedStyle(el, '::after').content), 'none', `${name}: bell is crossed out`);
    const title = await page.$eval('#chatHeaderName', (el) => el.getBoundingClientRect().width);
    assert.ok(title >= 40, `${name}: the bell leaves room for the chat name, ${title}px`);
    await shot(page, `${name}-muted`);
    await openChannel(page, baseUrl);
    assert.ok(await shown(page, '#chatMuteBtn'), `${name}: the bell survives a reload`);
    assert.equal(await page.locator('.chat-channel-muted-icon').count(), 1, `${name}: bell in the list`);

    // Items 44 and 45: the update banner and the "connection restored" toast stay off the field.
    await page.evaluate(() => {
        renderAuthenticatedServiceWorkerUpdatePrompt('smoke');
        showNotification('Синхронізовано', 'success');
    });
    await page.locator('[data-auth-sw-update-later]').waitFor();
    await page.locator('.toast').first().waitFor();
    await page.waitForTimeout(500);
    await shot(page, `${name}-notices`);
    assert.deepEqual(await coveredControls(page), [], `${name}: controls under a notice`);
    const boxes = await page.evaluate(() => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
        return { banner: rect('#authServiceWorkerUpdatePrompt'), input: rect('#chatInput'), toast: rect('.toast'), width: window.innerWidth };
    });
    assert.ok(boxes.banner.height <= 120, `${name}: compact banner, ${boxes.banner.height}px`);
    assert.ok(boxes.banner.bottom < boxes.input.top, `${name}: banner above the field`);
    assert.ok(boxes.toast.top >= boxes.banner.bottom, `${name}: the toast does not cover the banner`);
    assert.ok(boxes.banner.left >= 0 && boxes.banner.right <= boxes.width, `${name}: banner inside the screen`);
    await page.locator('#chatInput').click();
    await page.keyboard.type('Привіт');
    assert.match(await page.$eval('#chatInput', (el) => el.value ?? el.textContent), /Привіт/, `${name}: typing works`);
    await page.locator('[data-auth-sw-update-later]').click();
    assert.equal(await page.locator('#authServiceWorkerUpdatePrompt').count(), 0, `${name}: banner closes`);

    // Item 26.
    assert.equal(await shown(page, '#logoutBtn'), false, `${name}: «Вийти» waits in the profile menu`);
    assert.deepEqual(state.errors, [], `${name}: no page errors`);
    await context.close();
}

async function checkProfile(browser, baseUrl, width) {
    const { context, page, state } = await openAt(browser, baseUrl, width);
    const name = `profile-${width}`;
    await page.goto(`${baseUrl}/profile#sound-settings`, { waitUntil: 'load' });
    await page.reload({ waitUntil: 'load' });
    await page.locator('[data-snd-master]').waitFor({ state: 'attached' });
    await page.locator('#soundSettingsHeading').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).searchParams.get('tab'), 'settings', `${name}: the sound link opens «Налаштування»`);
    const group = (id) => page.locator(`[data-snd-group="${id}"]`);
    const toggle = (selector) => page.locator(selector).evaluate((el) => el.click());
    assert.equal(await group('chat').isChecked(), true, `${name}: chat sounds on by default`);
    assert.equal(await group('other').isChecked(), true, `${name}: other sounds on by default`);
    await page.locator('#sound-settings').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await shot(page, `${name}-on`);

    await toggle('[data-snd-group="chat"]');
    assert.equal(await page.locator('[data-snd-kind="message-dm"]').isDisabled(), true, `${name}: chat kinds dimmed`);
    assert.equal(await page.locator('[data-snd-kind="task-new"]').isDisabled(), false, `${name}: task sounds stay`);
    assert.equal(await group('other').isChecked(), true, `${name}: other switch untouched`);

    await toggle('[data-snd-master]');
    for (const selector of ['[data-snd-volume="master"]', '[data-snd-theme]', '.snd-actions [data-snd-preview]']) {
        assert.equal(await page.locator(selector).first().isDisabled(), true, `${name}: ${selector} is off`);
    }
    assert.ok(await shown(page, '[data-snd-state]'), `${name}: says why`);
    await shot(page, `${name}-off`);
    await page.evaluate(() => document.body.classList.remove('dark-mode'));
    await shot(page, `${name}-off-light`);
    await page.evaluate(() => document.body.classList.add('dark-mode'));

    await page.locator('[data-snd-push-check]').click();
    await page.locator('#pushCheckDialog').waitFor();
    await shot(page, `${name}-push-check`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `${name}: no horizontal scroll`);
    assert.equal(await page.locator('.profile-security-actions').getByRole('button', { name: 'Вийти', exact: true }).count(), width <= 768 ? 1 : 0,
        `${name}: one «Вийти» among the account actions, on phones only`);
    assert.deepEqual(state.errors, [], `${name}: no page errors`);
    await context.close();
}

async function checkChatSettings(browser, baseUrl, width) {
    const { context, page } = await openAt(browser, baseUrl, width);
    await page.goto(`${baseUrl}/chat-settings`, { waitUntil: 'load' });
    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(800);
    assert.equal(await page.locator('#crmDayPanel, #crmDayPanelDrawer').count(), 0, `chat-settings-${width}: no «Мій день»`);
    await shot(page, `chat-settings-${width}`);
    await context.close();
}

async function main() {
    const { chromium } = requirePlaywright();
    const { server, baseUrl } = await createStaticServer();
    const browser = await chromium.launch();
    const failures = [];
    try {
        for (const width of SIZES) {
            await Promise.all([checkChat, checkProfile, checkChatSettings].map(async (check) => {
                try {
                    await check(browser, baseUrl, width);
                    console.log(`ok ${check.name} ${width}`);
                } catch (error) {
                    failures.push(`${check.name} ${width}: ${error.message.split('\n').slice(0, 6).join('\n')}`);
                }
            }));
        }
    } finally {
        await browser.close();
        server.close();
    }
    if (failures.length) throw new Error(`\n${failures.join('\n\n')}`);
    console.log('Chat sound and notices browser smoke passed.');
}

main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
