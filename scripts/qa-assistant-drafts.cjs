// Offline regression: unsaved task template + compact and expanded prompts.
// Run from the repository root with Playwright installed.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {chromium, webkit} = require('playwright');
const out = 'form-evidence/assistant-drafts';
fs.mkdirSync(out, {recursive:true});
const title = 'QA template 825';
const inlineText = 'QA inline 903';
const promptText = 'QA expanded 924';
const actor = {id:42, name:'QA', username:'qa', role:'director'};

async function arrange(page, log) {
    if (page.routeWebSocket) await page.routeWebSocket('**/*', socket => socket.close());
    await page.addInitScript(user => {
        if (location.origin !== 'https://qa.invalid') return;
        localStorage.setItem('pzp_token','synthetic');
        localStorage.setItem('pzp_current_user',JSON.stringify(user));
        localStorage.setItem('eg_crm_assistant_rail_enabled','on');
        localStorage.setItem('eg_crm_assistant_voice','off');
        localStorage.setItem('eg_crm_assistant_proactive_help','off');
    }, actor);
    const fixtures = {
        'api/auth/verify': {user:actor,valid:true,success:true},
        'api/auth/profile': {user:actor,profile:actor,success:true},
        'api/auth/permissions': {
            role:actor.role,roles:[actor.role],pageAllowlist:['/tasks'],pages:{'/tasks':true,tasks:true},
            actions:{},actionAllowlist:[],actionDenylist:[],capabilities:{'page.tasks':{allowed:true}}
        },
        'api/auth/business-profile': {businessProfile:{
            activeBusinessId:'event_genix',activeBusinessContext:'event_genix',
            scope:{mode:'single',activeContext:'event_genix',selectedContexts:['event_genix'],readOnly:false}
        }},
        'api/tasks/owners': {success:true,users:[actor]},
        'api/tasks/permissions': {permissions:{canCreateTasks:true},capabilities:{create:{allowed:true}}},
        'api/tasks': {success:true,tasks:[],items:[],pagination:{total:0}},
        'api/task-templates': [{id:1,title:'QA existing',priority:'high',category:'admin',recurrencePattern:'weekly',isActive:true}]
    };
    await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url()), file = url.pathname.slice(1);
        if (url.origin !== 'https://qa.invalid') return route.abort();
        if (req.method() !== 'GET') {
            const leak = [title, inlineText, promptText].some(text => (req.postData() || '').includes(text));
            log.writes.push({file, leak, stage:log.stage});
            if (file === 'api/chat/assistant/transcript') {
                return route.fulfill({json:{success:true,channel:{id:'synthetic'}}});
            }
            return route.abort();
        }
        if (file === 'tasks') return route.fulfill({path:'tasks.html'});
        if (file === 'chat') {
            log.chatRoutes.push(log.stage);
            return route.fulfill({contentType:'text/html',body:'<title>Mock chat</title>'});
        }
        if (file.startsWith('api/')) return route.fulfill({json:fixtures[file] || []});
        if (/^(js|css)\//.test(file) && fs.existsSync(file)) return route.fulfill({path:file});
        return route.abort();
    });
}

async function run(browser, width, height, mode) {
    const file = path.join(out,[browser.browserType().name(),width,mode].join('-'));
    const log = {width,height,mode,stage:'boot',checks:[],writes:[],chatRoutes:[],messages:[],errors:[]};
    const page = await browser.newPage({viewport:{width,height},serviceWorkers:'block'});
    page.setDefaultTimeout(8500);
    page.on('pageerror', error => log.errors.push(error.message.slice(0,140)));
    const form = page.locator('#tplTitle'), inline = page.locator('#crmAssistantInlineInput');
    const launch = page.locator('#crmAssistantExpandBtn'), panel = page.locator('.crm-assistant-panel');
    const input = page.locator('#crmAssistantPromptInput'), guard = page.locator('.confirm-overlay:visible');
    const header = page.locator('#crmAssistantOpenChatBtn'), link = page.locator('#crmAssistantOpenChatInline');
    const focus = el => el.evaluate(node => document.activeElement === node);
    const check = (key,value) => {
        if (!value) throw Error('Failed ' + key);
        log.checks.push(key);
    };
    const press = key => page.keyboard.press(key);
    const open = async () => {
        await launch.click();
        await panel.waitFor();
        await panel.locator(':focus').first().waitFor();
    };
    const warning = async (crm,compact,expanded=false) => {
        await guard.locator('.confirm-cancel:focus').waitFor();
        const message = await guard.locator('.confirm-message').innerText();
        log.messages.push(message);
        check('single safe confirmation', await guard.count() === 1 && await focus(guard.locator('.confirm-cancel')));
        check('names only affected drafts', message.includes('Буде втрачено')
            && message.includes('шаблону задачі') === crm && message.includes('в шапці') === compact
            && message.includes('у вікні помічника') === expanded
            && ![title,inlineText,promptText].some(t => message.includes(t)));
        check('no premature request', !log.writes.length && !log.chatRoutes.length);
    };
    const cancelled = async (button, expectedTitle, expectedInline, expectedPrompt='') => {
        await guard.waitFor({state:'hidden'});
        check('focus returned inside panel', await focus(button));
        check('all drafts intact', await form.inputValue() === expectedTitle && await inline.inputValue() === expectedInline
            && await input.inputValue() === expectedPrompt);
        check('no route or write', page.url() === log.entry && !log.writes.length && !log.chatRoutes.length);
        check('no draft storage', !await page.evaluate(texts => [...Object.values(localStorage),...Object.values(sessionStorage)]
            .some(value => texts.some(text => value.includes(text))), [title,inlineText,promptText]));
    };
    try {
        await arrange(page,log);
        await page.goto('https://qa.invalid/tasks?view=templates',{waitUntil:'domcontentloaded',timeout:35000});
        await launch.waitFor();
        if (!await form.isVisible()) await page.locator('[data-view=templates]').click();
        await form.waitFor();
        log.entry = page.url();
        log.stage = 'drafts';
        if (mode === 'dual') {
            const geometry = await inline.evaluate(field => {
                const box = field.getBoundingClientRect();
                const badge = document.getElementById('crmAssistantRailState').getBoundingClientRect();
                const expand = document.getElementById('crmAssistantExpandBtn').getBoundingClientRect();
                const style = getComputedStyle(field);
                return {
                    center: document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.id,
                    textWidth: field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
                    gap: badge.width ? badge.left - box.right : null,
                    expandRight: expand.right,
                    viewport: document.documentElement.clientWidth
                };
            });
            log.geometry = geometry;
            check('compact center unobstructed', geometry.center === 'crmAssistantInlineInput');
            check('compact typing space', geometry.textWidth >= 44);
            check('status clear of field', geometry.gap === null || geometry.gap >= 0);
            check('expand in viewport', geometry.expandRight <= geometry.viewport);
            await inline.click();
            check('compact reachable', await focus(inline));
            await page.keyboard.type(inlineText);
            await inline.click();
            check('repeat click while suggestions visible', await focus(inline) && await inline.inputValue() === inlineText);
            await form.click();
            check('form by mouse', await focus(form));
            await page.keyboard.type(title);
            await press('Tab');
            await press('Shift+Tab');
            check('form by keyboard', await focus(form));
            await page.screenshot({path:file+'-drafts.png'});
            await open();
            await press('Escape');
            await panel.waitFor({state:'detached'});
            check('only panel closed', await focus(launch) && !await guard.count());
            check('both retained', await form.inputValue() === title && await inline.inputValue() === inlineText);
            await open();
            log.stage = 'cancel-escape';
            await header.click();
            await warning(true,true);
            await page.screenshot({path:file+'-guard.png'});
            await press('Shift+Tab');
            check('reverse in guard', await focus(guard.locator('.confirm-ok')));
            await press('Tab');
            check('forward in guard', await focus(guard.locator('.confirm-cancel')));
            await press('Escape');
            await cancelled(header,title,inlineText);
            log.stage = 'cancel-click';
            await link.click();
            await warning(true,true);
            await guard.locator('.confirm-cancel').click();
            await cancelled(link,title,inlineText);
            await input.fill(promptText);
            await header.click();
            await warning(true,true,true);
            await press('Escape');
            await cancelled(header,title,inlineText,promptText);
            await input.fill('');
            await header.click();
            await warning(true,true);
            log.stage = 'accept';
            await guard.locator('.confirm-ok').click();
        } else {
            await form.fill(title);
            await open();
            await header.click();
            await warning(true,false);
            await press('Escape');
            await cancelled(header,title,'');
            await press('Escape');
            await panel.waitFor({state:'detached'});
            await form.fill('');
            await inline.fill(inlineText);
            await open();
            await header.click();
            await warning(false,true);
            await press('Escape');
            await cancelled(header,'',inlineText);
            await press('Escape');
            await panel.waitFor({state:'detached'});
            await inline.fill('');
            await page.locator('[data-template-action=edit]').first().click();
            check('existing template', await form.inputValue() === 'QA existing');
            await page.locator('#tplPriority').selectOption('urgent');
            await open();
            await header.click();
            await warning(true,false);
            await press('Escape');
            await cancelled(header,'QA existing','');
            await press('Escape');
            await panel.waitFor({state:'detached'});
            await page.locator('#tplPriority').selectOption('high');
            await open();
            log.stage = 'clean';
            await header.click();
        }
        await page.waitForURL('https://qa.invalid/chat?assistantReturn=1&channelId=synthetic');
        check('one intended navigation', log.chatRoutes.length === 1 && log.chatRoutes[0] === log.stage);
        check('one synthetic transfer without draft text', log.writes.length === 1
            && log.writes[0].stage === log.stage && !log.writes[0].leak && log.writes[0].file === 'api/chat/assistant/transcript');
        check('no page errors', !log.errors.length);
        log.status = 'PASS';
    } catch(e) {
        log.status = 'FAIL';
        log.failure = e.message.slice(0,650);
        await page.screenshot({path:file+'-failed.png'}).catch(()=>{});
        process.exitCode = 1;
    } finally {
        await page.close();
        fs.writeFileSync(file+'.json',JSON.stringify(log,null,2));
        console.log(file,log.status,log.checks.length,log.failure || '');
    }
}
(async()=>{
    for (const engine of [chromium,webkit]) {
        const browser = await engine.launch();
        try {
            for (const [w,h] of [[1440,900],[320,740],[360,800],[390,844],[844,390]]) {
                await run(browser,w,h,'dual');
                await run(browser,w,h,'single-and-reset');
            }
        } finally { await browser.close(); }
    }
})();
