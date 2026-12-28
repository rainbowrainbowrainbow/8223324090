// Offline follow-up for the modal inventory. Run from the repository root.
'use strict';
const fs = require('node:fs');
const pw = require('playwright');
const phase = process.argv[2] || 'verify';
if (!/^[a-z0-9_-]+$/i.test(phase)) throw Error('Invalid run label');
const out = 'form-evidence/dialog-focus-57';
fs.mkdirSync(out, {recursive:true});

const cases = {
  8:['certificates/batch',['[data-reprint-order]'],'#certReprintDialog'],
  31:['finance',['[data-mode=operations]','[data-tab=transactions]','.fin-transaction-edit'],'#transEditModal'],
  32:['finance',['[data-mode=operations]','[data-tab=accounts]','#addFinanceAccountBtn'],'#addAccountModal'],
  35:['finance?currency=rates',[],'#currencyRatesModal'],
};
async function arrange(page, path, writes, gate) {

    await page.addInitScript(() => {
        localStorage.setItem('pzp_token', 'synthetic');
        localStorage.setItem('pzp_current_user', JSON.stringify({ id: 42, name: 'QA', role: 'admin', username: 'qa' }));
    });
    await page.route('**/*', async route => {
        const u = new URL(route.request().url());
        if (u.host !== 'qa.invalid') return route.abort();
        const file = u.pathname.slice(1);
        if (file==='certificates/batch')return route.fulfill({path:'certificates.html'});
        if (file === path.split(/[?#]/)[0]) return route.fulfill({ path: file + '.html' });
        if (file.startsWith('api/')) {
            gate.push(file);
            if (route.request().method() !== 'GET') {
                writes.push(file);
                await new Promise(resolve => setTimeout(resolve, 500));
                return route.fulfill({ status: 503, json: { success: false, error: 'Offline' } });
            }
            const item = { id: 9, name: 'QA item', title: 'QA', status: 'draft', items: [], itemCount: 0, category: 'poster', priority: 'normal', created_at: '2029-01-01' };

            const mocks = {
                'api/auth/profile':{success:true,user:{id:42,username:'qa',role:'director',name:'QA'},profile:{id:42,name:'QA',username:'qa',role:'director'}},
                'api/certificates/batch-print':{enabled:true},
                'api/certificates/batch-print/history':{items:[{id:3,canReprint:true,quantity:1,status:'printed'}]},
                'api/certificates/batch-print/station':{station:null},
                'api/finance/accounts':[item],
                'api/finance/transactions':{transactions:[{...item,type:'income',amount:2,date:'2030-01-01',source:'manual'}],total:1},
            };
            return route.fulfill({ json: mocks[file] || [] });
        }
        if (file === 'js/auth.js') return route.fulfill({
            contentType: 'application/javascript',
            body: fs.readFileSync(file, 'utf8') + `
                Object.assign(window, {
                    apiVerifyToken: async () => ({id:42, username:'qa', name:'QA', role:'director'}),
                    hydrateBusinessOperatingProfile: async () => true, hydrateActionPermissions: async () => true,
                    getPermissionLifecycle:()=>({status:"ready"}), resolveCapability: () => ({allowed:true}), canAccess: () => true, canUseAction: () => true,
                    getLegacyBusinessSurfaceAvailability: () => ({available:true}), canOpenWorkspacePage: () => true,
                    canAccessPage: () => true, enforceCurrentPageAccess: () => true
                });`
        });
        if (/^(js|css)\//.test(file) && fs.existsSync(file)) return route.fulfill({ path: file });
        return route.abort();
    });
    await page.goto('https://qa.invalid/' + path, { waitUntil: 'domcontentloaded', timeout: 40000 });
}

async function run(browser,n,w,h) {
    const [path,steps,root]=cases[n];
    const file=out+'/'+[phase,n,browser.browserType().name(),w].join('-');
    const p=await browser.newPage({viewport:{width:w,height:h},serviceWorkers:'block'});
    const gates=[], writes=[], errors=[], checks={};
    const result={n,checks,errors,writes,gates};
    const check=(id,v)=>checks[id]=v?'PASS':'FAIL';
    p.on('pageerror',e=>errors.push(e.message.slice(0,125)));
    p.setDefaultTimeout(10400);
    const modal=p.locator(root).first();
    const inside=()=>modal.evaluate(el=>el.contains(document.activeElement));
    const visible=sel=>p.locator(sel).filter({visible:true}).first();
    const press=async key=>{await p.keyboard.press(key);await p.waitForTimeout(220);};
    const click=async sel=>{const el=visible(sel);await el.click();return el};
    try {
        await arrange(p,path,writes,gates);

        let opener;
        for(const step of steps) opener=await click(step);
        await modal.waitFor();
        await p.waitForTimeout(480);
        check('focus',await inside());
        const controls=modal.locator('input:visible:enabled,textarea:visible:enabled,select:visible:enabled,button:visible:enabled,a[href]:visible,[tabindex="0"]:visible');
        if(!await controls.count()) throw Error('Missing dialog controls');
        {
            await controls.last().focus();
            await p.waitForTimeout(90);
            result.last=await p.evaluate(()=>document.activeElement.outerHTML.slice(0,100));
            await press('Tab');
            check('tab',await inside());
            if(checks.tab==='FAIL')result.outside=await p.evaluate(()=>document.activeElement.outerHTML.slice(0,120));
            await controls.first().focus();
            await p.waitForTimeout(90);
            await press('Shift+Tab');
            check('reverse',await inside());
            await controls.first().focus();
            if(n===8){
                await press('Tab');
                check('next',await controls.last().evaluate(el=>document.activeElement===el));
                await controls.last().focus();
                await press('Shift+Tab');
                check('previous',await controls.first().evaluate(el=>document.activeElement===el));
                await controls.first().focus();
            }
        }
        await press('Escape');
        check('escape',!await modal.isVisible());

        if (await modal.isVisible()) {
            await p.screenshot({path:file+'.png'});
            return;
        }
        const active = el => el===document.activeElement;
        if (n===35) {
            const summary=p.locator('.fa-tools > summary');
            check('fallback',await summary.evaluate(active));
            await summary.click();
            opener=await click('#openCurrencyRatesBtn');
            await modal.waitFor();
            await modal.locator('.modal-close').click();
            check('buttonReturn',await opener.evaluate(active) && !await modal.isVisible());
            await opener.click();
            await modal.waitFor();
            await modal.click({position:{x:2,y:2}});
            check('backdropReturn',await opener.evaluate(active) && !await modal.isVisible());
        } else {
            check('restore',await opener.evaluate(active));
            await opener.click();
            await modal.waitFor();
            await p.waitForTimeout(300);
            check('reopen',await inside());
            if(n===8){
                await modal.locator('[value=cancel]').click();
                await modal.waitFor({state:'hidden'});
                await p.waitForTimeout(180);
                check('cancelReturn',await opener.evaluate(active));
            }else{
                const field=modal.locator(n===31?'#editDescription':'#accName');
                await field.fill('QA retained');
                await press('Escape');
                const guard=p.locator('.confirm-overlay:visible');
                check('singleGuard',await modal.isVisible() && await guard.count()===1);
                if(await guard.count()===1){
                    await press('Escape');
                    check('cancelGuard',await guard.count()===0 && await inside() && await field.inputValue()==='QA retained');
                }
            }
        }
        await p.screenshot({path:file+'.png'});
    } catch(e) {
        result.blocked=e.message.slice(0,680);
        result.buttons=await p.locator('button:visible').evaluateAll(list=>list.map(x=>x.id||x.dataset.tab||x.dataset.action).filter(Boolean).slice(-35)).catch(()=>[]);
    } finally {
        check('noWrites',writes.length===0);
        fs.writeFileSync(file+'.json',JSON.stringify(result,null,2));
        console.log(n,w,browser.browserType().name(),JSON.stringify(checks),errors.slice(0,1),result.blocked?.split('\n')[0]||'');
        if(errors.length||result.blocked||Object.values(checks).some(x=>x!=='PASS'))process.exitCode=1;
        await p.close();
    }
}
(async()=>{
    const names=process.argv.slice(3).length ? process.argv.slice(3).map(Number) : Object.keys(cases).map(Number);
    if(names.some(n=>!cases[n])) throw Error('Unknown dialog');
    for(const engine of ['chromium','webkit']){
        if(process.env.QA_ENGINE&&process.env.QA_ENGINE!==engine)continue;
        const browser=await pw[engine].launch();
        try{
            for(const [w,h] of [[1440,900],[390,844],[844,390]]){
                if(process.env.QA_WIDTH&&Number(process.env.QA_WIDTH)!==w)continue;
                for(let i=0;i<names.length;i+=3) await Promise.all(names.slice(i,i+3).map(n=>run(browser,n,w,h)));
            }
        }finally{await browser.close()}
    }
})();
