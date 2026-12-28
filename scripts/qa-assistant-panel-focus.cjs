// Offline /content regression for the opt-in expanded assistant. Run from repo root.
'use strict';
const fs = require('node:fs');
const { chromium, webkit } = require('playwright');

const phase = process.argv[2] || 'verify';
if (!/^[a-z0-9_-]+$/i.test(phase)) throw Error('Invalid run name');
const output = 'form-evidence/assistant-83';
fs.mkdirSync(output, { recursive: true });

async function arrange(page, result) {
    const user = { id: 42, name: 'QA', username: 'qa', role: 'director' };
    await page.addInitScript(actor => {
        localStorage.setItem('pzp_token', 'synthetic');
        localStorage.setItem('pzp_current_user', JSON.stringify(actor));
        localStorage.setItem('eg_crm_assistant_rail_enabled', 'on');
        localStorage.setItem('eg_crm_assistant_voice', 'off');
        localStorage.setItem('eg_crm_assistant_proactive_help', 'off');
    }, user);
    await page.route('**/*', route => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== 'https://qa.invalid') return route.abort();
        const file = url.pathname.slice(1);
        if (req.method() !== 'GET') {
            result.writes.push(file);
            return route.abort();
        }
        if (file === 'content') return route.fulfill({ path: 'content.html' });
        if (file.startsWith('api/')) {
            result.requests.push(file);
            if (/^api\/auth\/(profile|verify)$/.test(file)) {
                return route.fulfill({ json: { success: true, valid: true, user, profile: user } });
            }
            return route.fulfill({ json: /^api\/(content|business-cards)/.test(file) ? { success: true, data: [] } : [] });
        }
        if (/^(js|css)\//.test(file) && fs.existsSync(file)) return route.fulfill({ path: file });
        return route.abort();
    });
    await page.goto('https://qa.invalid/content', { waitUntil: 'domcontentloaded', timeout: 40000 });
}

async function run(browser, width, height) {
    const file = output + '/' + [phase, browser.browserType().name(), width].join('-');
    const result = { width, height, checks: {}, requests: [], writes: [], errors: [] };
    const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: 'block' });
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => result.errors.push(e.message.slice(0, 140)));
    const check = (name, value) => { result.checks[name] = value ? 'PASS' : 'FAIL'; };
    const launch = page.locator('#crmAssistantExpandBtn');
    const panel = page.locator('.crm-assistant-panel');
    const close = page.locator('#crmAssistantPanelClose');
    const input = page.locator('#crmAssistantPromptInput');
    const guard = page.locator('.confirm-overlay:visible');
    const active = locator => locator.evaluate(el => document.activeElement === el);
    const inside = () => panel.evaluate(el => el.contains(document.activeElement));
    const press = async key => {
        await page.keyboard.press(key);
        await page.waitForTimeout(190);
    };
    const open = async () => {
        await launch.click();
        await panel.waitFor();
        await page.waitForTimeout(360);
    };
    try {
        await arrange(page, result);
        await open();
        check('initial', await inside());
        result.initial = await page.evaluate(() => document.activeElement.id);
        check('initialControl', await active(width <= 940 ? close : input));
        result.panelBounds = await panel.boundingBox();
        const actions = panel.locator('button:visible:enabled, textarea:visible:enabled, a[href]:visible, [tabindex="0"]:visible');
        await actions.last().focus();
        await press('Tab');
        check('forward', await active(actions.first()));
        await actions.first().focus();
        await press('Shift+Tab');
        check('reverse', await active(actions.last()));
        await input.focus();
        await input.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
        check('composition', await panel.isVisible());
        await press('Escape');
        check('escape', !await panel.isVisible());
        check('return', await active(launch));
        if (await panel.isVisible()) await close.click();
        await open();
        const text = 'QA unsent prompt';
        await input.fill(text);
        await press('Shift+Enter');
        check('multiline', await input.inputValue() === text + '\n');
        await input.fill(text);
        await press('Escape');
        check('oneGuard', await panel.isVisible() && await guard.count() === 1);
        await page.screenshot({ path: file + '.png' });
        if (await guard.count() === 1) {
            check('safeFocus', await active(guard.locator('.confirm-cancel')));
            await press('Shift+Tab');
            check('guardReverse', await active(guard.locator('.confirm-ok')));
            await press('Tab');
            check('guardForward', await active(guard.locator('.confirm-cancel')));
            await press('Escape');
            check('cancelGuard', await guard.count() === 0 && await input.inputValue() === text && await inside());
        }
        if (await panel.isVisible()) {
            await close.click();
            await page.waitForTimeout(180);
            check('dirtyClose', await guard.count() === 1 && await input.inputValue() === text);
            if (await guard.count() === 1) {
                await guard.locator('.confirm-cancel').click();
                await page.waitForTimeout(200);
                check('cancelClick', await input.inputValue() === text && await inside());
                for (const id of ['crmAssistantOpenChatBtn', 'crmAssistantOpenChatInline']) {
                    await page.locator('#' + id).click();
                    await guard.locator('.confirm-cancel').waitFor();
                    await press('Escape');
                    check(id, !await guard.count() && new URL(page.url()).pathname === '/content' && await input.inputValue() === text
                        && await inside() && !result.writes.length);
                }
                await page.locator('#crmAssistantPanelOverlay').click({ position: { x: 2, y: 2 } });
                await page.waitForTimeout(180);
                check('backdropGuard', await guard.count() === 1);
                await guard.locator('.confirm-ok').click();
                await page.waitForTimeout(200);
                check('discardReturn', !await panel.isVisible() && await active(launch));
            }
        }
        await open();
        await page.screenshot({ path: file + '-reopen.png' });
        check('deliberateDiscard', await input.inputValue() === '');
        await close.click();
        check('closeReturn', !await panel.isVisible() && await active(launch));
        const subtitles = page.locator('#crmAssistantRailSubtitlesWrap');
        result.subtitlesVisible = await subtitles.isVisible();
        if (result.subtitlesVisible) {
            await subtitles.focus();
            await press('Enter');
            await panel.waitFor();
            check('subtitleFocus', await inside());
            await press('Escape');
            check('subtitleReturn', !await panel.isVisible() && await active(subtitles));
        }
    } catch (e) {
        result.blocked = e.message.slice(0, 900);
        await page.screenshot({ path: file + '-block.png' }).catch(() => {});
    } finally {
        check('noWrites', result.writes.length === 0);
        await page.close();
        fs.writeFileSync(file + '.json', JSON.stringify(result, null, 2));
        const failed = Object.keys(result.checks).filter(key => result.checks[key] !== 'PASS');
        console.log(file, result.blocked || '', failed, result.errors, result.writes);
        if (result.errors.length || failed.length || result.blocked) process.exitCode = 1;
    }
}

(async () => {
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch();
        try {
            for (const [w, h] of [[1440, 900], [390, 844], [844, 390]]) await run(browser, w, h);
        } finally { await browser.close(); }
    }
})();
