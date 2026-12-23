'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { assertSafeIsolatedTestUrl, assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const base = process.env.TEST_URL;
const output = path.resolve(__dirname,'../../output/playwright/hr-pay-actual-app');
function playwright() {
    try { return require('playwright'); } catch {}
    for (const entry of String(process.env.PATH || '').split(path.delimiter)) {
        if (/node_modules[\\/]\.bin[\\/]?$/.test(entry)) {
            const pkg=path.join(path.dirname(entry.replace(/[\\/]$/,'')),'playwright');
            if (fs.existsSync(pkg)) return require(pkg);
        }
    }
    throw Error('Playwright unavailable');
}
async function request(route,token,body,method='GET',businessContext='event_genix') {
    const response=await fetch(new URL(route,base),{method,headers:{Accept:'application/json','X-Business-Context':businessContext,...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
    return {status:response.status,body:await response.json()};
}
async function login(username,password) {
    const result=await request('/api/auth/login',null,{username,password},'POST');
    assert.equal(result.status,200); return result.body;
}
async function revealScheduleSearch(page) {
    // Г2: on /staff phones the search row is folded behind the header search button.
    const toggle = page.locator('#scheduleSearchToggle');
    if (await toggle.isVisible() && !await page.locator('#scheduleStaffSearch').isVisible()) await toggle.dispatchEvent('click');
}

async function browserContext(browser,auth,viewport={width:1440,height:1000}) {
    const context=await browser.newContext({viewport,serviceWorkers:'block'});
    // Keep third-party telemetry out of synthetic payroll scenarios. Application
    // requests and uncaught-page-error assertions remain real and unchanged.
    await context.route('https://www.clarity.ms/**',route=>route.fulfill({status:200,contentType:'application/javascript',body:''}));
    await context.addInitScript(auth=>{
        localStorage.setItem('pzp_token',auth.accessToken||auth.token);
        localStorage.setItem('pzp_access_token',auth.accessToken||auth.token);
        localStorage.setItem('pzp_current_user',JSON.stringify(auth.user));
        if(auth.refreshToken)localStorage.setItem('pzp_refresh_token',auth.refreshToken);
        localStorage.setItem('pzp_staff_schedule_expanded_groups',JSON.stringify(['animators','reception']));
    },auth);
    return context;
}
async function openPage(page,date,next) {
    await page.goto(base+'/staff',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.StaffSchedulePage?.isInitialized());
    if (page.viewportSize().width <= 700) await openMobileScheduleControls(page);
    await showScheduleTable(page);
    if (await page.locator('#weekLabel').getAttribute('aria-expanded') === 'false') await page.locator('#weekLabel').click();
    await page.locator('#scheduleDateFrom').fill(date);
    await page.locator('#scheduleDateTo').fill(next);
    await page.locator('#applyScheduleRangeBtn').click();
    await selectScheduleDepartment(page, 'animators');
    const toggle=page.locator('[data-schedule-group-toggle="animators"]');
    await toggle.waitFor(); if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
}

// Wide screens have only the table, so there is no «Список / Таблиця» switch to press.
async function showScheduleTable(page) {
    const table = page.locator('#scheduleDisplayMode [data-layout="week"]');
    if (await table.isVisible()) await table.click();
}

async function openMobileScheduleControls(page) {
    await page.waitForFunction(() => document.querySelector('#staffScheduleShell')?.hasAttribute('data-mobile-schedule'));
    const week = page.locator('#scheduleDisplayMode [data-layout="week"]');
    if (await week.getAttribute('aria-pressed') !== 'true') await week.click();
    await page.locator('#scheduleWrapper table').waitFor({ state: 'visible' });
}

// Toolbar (K-5 A / K-2 A): rare actions live in «Ще»; on the phone «До сьогодні» and the chips move too.
async function openScheduleMoreMenu(page) {
    const more = page.locator('#scheduleMoreBtn');
    if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
    await page.locator('#scheduleMoreMenu').waitFor({ state: 'visible' });
}

async function closeScheduleMoreMenu(page) {
    // Escape closes the menu only while focus is inside it; the trigger always toggles.
    if (await page.locator('#scheduleMoreBtn').getAttribute('aria-expanded') === 'true') await page.locator('#scheduleMoreBtn').click();
    await page.locator('#scheduleMoreMenu').waitFor({ state: 'hidden' });
}

async function clickScheduleToday(page) {
    const today = page.locator('#todayWeekBtn');
    if (await today.isVisible()) return today.click();
    await openScheduleMoreMenu(page);
    await page.locator('#scheduleMoreMenu [data-schedule-more-proxy="todayWeekBtn"]').click();
}

async function selectScheduleDepartment(page, department) {
    const chip = page.locator(`#deptFilter [data-dept="${department}"]`);
    const inSheet = !await chip.isVisible();
    if (inSheet) await page.locator('#scheduleFiltersBtn').click();
    await chip.click();
    if (inSheet) {
        await page.locator('#scheduleFiltersPanel [data-schedule-popover-close]').click();
        await page.locator('#scheduleFiltersPanel').waitFor({ state: 'hidden' });
    }
}

async function expandDayPeriod(page, index = 0) {
    const period = page.locator('#schSegmentsList > details').nth(index);
    if (!await period.evaluate(element => element.open)) await period.locator(':scope > summary').click();
    const more = period.locator('[data-segment-more]');
    if (await more.count() && !await more.evaluate(element => element.open)) await more.locator(':scope > summary').click();
}

async function openCell(page,id,date) {
    // Open the editor from the cell corner.
    await page.locator(`.sch-cell[data-staff="${id}"][data-date="${date}"]`).first().click({ position: { x: 4, y: 4 } });
    const dayPlan = page.locator('#schModalOverlay.visible');
    const addShift = page.locator('#scheduleFreelanceStaffDialog[open] [data-full-day-editor]');
    await dayPlan.or(addShift).waitFor();
    if (await addShift.isVisible()) await addShift.click();
    await dayPlan.waitFor();
    await expandDayPeriod(page);
    await page.locator('[data-day-pay-panel][data-pay-purpose="base_replacement"] .sch-day-pay-current').first().waitFor();
}
async function closeCell(page) {
    await page.locator('#schCancelBtn').click();
    const confirm=page.locator('.confirm-overlay[data-confirm-kind="confirm"]');
    if(await confirm.isVisible().catch(()=>false))await confirm.locator('.confirm-ok').click();
    await page.locator('#schModalOverlay.visible').waitFor({state:'hidden'});
}
async function savePay(page,panel,status=200) {
    const response=page.waitForResponse(r=>r.url().includes('/payroll-day-exception')&&r.request().method()==='PUT');
    await panel.locator('[data-day-pay-save]').click();
    assert.equal((await response).status(),status);
    await page.waitForFunction(()=>document.querySelector('#schModalOverlay')?.getAttribute('aria-busy')!=='true');
    if(status===200)await panel.locator('[data-day-pay-field="choice"]').waitFor();
}
async function run() {
    assert.equal(process.env.RUN_HR_PAY_ACTUAL_APP_BROWSER,'true');
    assert.equal(process.env.REQUIRE_ISOLATED_TEST_TARGET,'true');
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER,'true');
    assertSafeIsolatedTestUrl(base);
    const target=assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL,{...process.env,DATABASE_URL:''});
    const db=new Pool({connectionString:target.url.toString(),ssl:target.isLocal?false:{rejectUnauthorized:false}});
    fs.mkdirSync(output,{recursive:true});
    const testActor=(await db.query('SELECT id FROM users WHERE username=$1',[process.env.TEST_USER])).rows[0];
    assert.ok(testActor);
    const organization=Number((await db.query("INSERT INTO organizations(slug,name) VALUES('isolated-hr-pay','Synthetic HR pay') RETURNING id")).rows[0].id);
    const businessIds={};
    for(const context of ['event_genix','dar']) {
        businessIds[context]=Number((await db.query(`INSERT INTO businesses(organization_id,context_key,label,short_label,access_mode)
            VALUES($1,$2,$2,$2,'membership') RETURNING id`,[organization,context])).rows[0].id);
    }
    async function member(userId,role,deny=[]) {
        await db.query("INSERT INTO organization_memberships(organization_id,user_id,role) VALUES($1,$2,'owner')",[organization,userId]);
        for(const context of ['event_genix','dar']) await db.query(`INSERT INTO business_memberships
            (business_id,organization_id,user_id,role,is_default,action_denylist) VALUES($1,$2,$3,$4,$5,$6)`,
            [businessIds[context],organization,userId,role,context==='event_genix',deny]);
    }
    await member(testActor.id,'creator');
    const auth=await login(process.env.TEST_USER,process.env.TEST_PASS),token=auth.accessToken||auth.token;
    assert.equal(auth.user.membershipMode,'membership');
    const stamp=crypto.randomBytes(5).toString('hex');
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const next=new Date(new Date(date+'T12:00:00Z').getTime()+86400000).toISOString().slice(0,10);
    const evidence={schemaVersion:2,membershipMode:true,commitSha:process.env.GITHUB_SHA||null,syntheticOnly:true,productionWrites:0,stages:{}};
    const {chromium}=playwright();
    const browser=await chromium.launch({headless:true,...(fs.existsSync(chromium.executablePath())?{}:{channel:'msedge'})});
    let page;
    try {
        const staffId=Number((await db.query(`INSERT INTO staff(name,department,position,role_type,secondary_professions,hourly_rate,rate_unit,is_active)
            VALUES($1,'animators','QA','animator','["reception"]',100,'hour',true) RETURNING id`,['Synthetic pay '+stamp])).rows[0].id);
        await db.query(`INSERT INTO staff_role_assignments(staff_id,profession_key,is_primary,status,admission_status,internship_status,created_by,updated_by)
            VALUES($1,'animator',true,'active','approved','none','isolated_pay','isolated_pay'),($1,'reception',false,'active','approved','none','isolated_pay','isolated_pay')`,[staffId]);
        async function profile(title,profession,unit,rate) {
            const id=Number((await db.query(`INSERT INTO payroll_profiles(title,profession_key,profile_kind,owner_staff_id,status,created_by)
                VALUES($1,$2,'personal',$3,'active','isolated_pay') RETURNING id`,[title,profession,staffId])).rows[0].id);
            const version=Number((await db.query(`INSERT INTO payroll_profile_versions(profile_id,version_number,rate_unit,default_rate,effective_from,created_by)
                VALUES($1,1,$2,$3,'2020-01-01','isolated_pay') RETURNING id`,[id,unit,rate])).rows[0].id);
            return {id,version};
        }
        const primary=await profile('QA base','animator','hour',100),alternative=await profile('QA alternative','animator','hour',240);
        const extra=await profile('QA daily extra','reception','day',500),monthly=await profile('QA monthly','animator','month',30000);
        await db.query(`INSERT INTO staff_payroll_profile_assignments(staff_id,profession_key,profile_id,assignment_kind,effective_from,created_by,updated_by)
            VALUES($1,'animator',$2,'explicit','2020-01-01','isolated_pay','isolated_pay'),($1,'reception',$3,'explicit','2020-01-01','isolated_pay','isolated_pay')`,[staffId,primary.id,extra.id]);
        await db.query("UPDATE hr_compensation_policies SET status='active',effective_from='2020-01-01' WHERE policy_version='simultaneous-profession-pay-v1'");
        const context=await browserContext(browser,auth);
        page=await context.newPage(); page.setDefaultTimeout(30000);
        const errors=[];page.on('pageerror',error=>{errors.push(error.message);console.error('[hr-pay-browser] '+error.stack);});
        await openPage(page,date,next);
        const assertIsolatedVisibleScope=async({expandReception=false}={})=>{
            assert.equal(await page.locator('#scheduleStaffSearch').inputValue(),'Synthetic pay '+stamp);
            assert.equal(await page.locator('#deptFilter [data-dept="reception"]').getAttribute('aria-pressed'),'true');
            const receptionToggle=page.locator('[data-schedule-group-toggle="reception"]');
            await receptionToggle.waitFor();
            if(expandReception&&await receptionToggle.getAttribute('aria-expanded')!=='true')await receptionToggle.click();
            assert.equal(await receptionToggle.getAttribute('aria-expanded'),'true','synthetic staff group remains expanded in the schedule');
            const visibleIds=await page.locator('.sch-cell[data-staff]').evaluateAll(cells=>[...new Set(cells.map(cell=>Number(cell.dataset.staff)))].sort((a,b)=>a-b));
            assert.deepEqual(visibleIds,[staffId],'supported UI filter and search retain only the synthetic staff fixture');
        };
        await openCell(page,staffId,date);
        const card=()=>page.locator('#schSegmentsList .sch-segment-card').first();
        const panel=()=>card().locator('[data-day-pay-panel][data-pay-purpose="base_replacement"]');
        await card().locator('[data-segment-field="start"]').fill('10:00');
        await card().locator('[data-segment-field="end"]').fill('18:00');
        await card().locator('[data-segment-field="break"]').fill('30');
        await page.locator('#schNote').fill('Keep this shift draft');
        assert.match(await panel().innerText(),/450 хв[\s\S]*750 грн/);
        await card().getByText('Джерело ставки та налаштування HR', { exact: true }).click();
        const [hrResponse] = await Promise.all([
            page.waitForResponse(response=>new URL(response.url()).pathname==='/api/hr/staff/'+staffId),
            page.waitForURL(/\/hr\?/),
            card().locator('[data-schedule-pay-conditions]').click()
        ]);
        const hrResult=await hrResponse.json();
        assert.equal(hrResponse.status(),200,JSON.stringify(hrResult));
        await page.locator('#staffEditModal').waitFor({state:'visible'});
        await page.waitForFunction(()=>document.querySelector('#staffEditModal')?.dataset.catalogState==='ready');
        // Stream C: old fallback rates live under the closed «Додатково (старі ставки)» disclosure.
        await page.locator('[data-staff-payroll-legacy] > summary').click();
        await page.locator('#editHourlyRate').fill('101');
        const ratesSaved=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/hr/staff/'+staffId&&r.request().method()==='PUT');
        await page.locator('#editPayrollSchemeSave').click();
        assert.equal((await ratesSaved).status(),200);
        assert.equal(Number((await db.query('SELECT hourly_rate FROM staff WHERE id=$1',[staffId])).rows[0].hourly_rate),101);
        await page.locator('.hr-staff-payroll-profile-card').first().screenshot({path:path.join(output,'hr-payroll-card-dark.png')});
        evidence.stages.hrCard={status:'PASS',salarySettingsSaved:true};
        await page.locator('#staffScheduleReturnLink').waitFor();
        const draft=await page.evaluate(()=>sessionStorage.getItem('pzp_schedule_hr_draft_v1'));
        assert.doesNotMatch(draft,/selectedProfile|defaultRate|profileVersionId|dayPay/);
        await page.locator('#staffScheduleReturnLink').click();
        await page.locator('#schModalOverlay.visible').waitFor();
        await expandDayPeriod(page);
        await panel().locator('[data-day-pay-field="choice"]').waitFor();
        assert.equal(await card().locator('[data-segment-field="start"]').inputValue(),'10:00');
        assert.equal(await card().locator('[data-segment-field="break"]').inputValue(),'30');
        assert.equal(await page.locator('#schNote').inputValue(),'Keep this shift draft');
        await panel().locator('[data-day-pay-field="choice"]').selectOption(`profile:${alternative.id}:${alternative.version}`);
        await panel().locator('[data-day-pay-field="reason"]').fill('Synthetic alternative profile');
        await savePay(page,panel());
        await page.waitForFunction(()=>document.querySelector('.sch-day-pay-current')?.textContent.includes('QA alternative'));
        assert.equal(await card().locator('[data-segment-field="start"]').inputValue(),'10:00');
        let journal=(await db.query('SELECT * FROM payroll_day_exceptions WHERE staff_id=$1 AND work_date=$2 ORDER BY version DESC',[staffId,date])).rows;
        assert.equal(journal.length,1);assert.equal(journal[0].selected_profile_snapshot.profileId,alternative.id);
        assert.equal(Number((await db.query('SELECT default_rate FROM payroll_profile_versions WHERE id=$1',[primary.version])).rows[0].default_rate),100);
        await panel().locator('[data-day-pay-field="choice"]').selectOption('custom');
        await panel().locator('[data-day-pay-field="rate"]').fill('260');
        await panel().locator('[data-day-pay-field="reason"]').fill('Synthetic custom day');
        await savePay(page,panel());
        await page.waitForFunction(()=>document.querySelector('.sch-day-pay-current')?.textContent.includes('260'));
        assert.match(await panel().innerText(),/1.?950 грн/);
        await page.screenshot({path:path.join(output,'hourly-desktop.png'),fullPage:true});
        await card().locator('[data-segment-field="end"]').fill('');
        assert.doesNotMatch(await panel().locator('[data-day-pay-preview]').innerText(),/≈/);
        await card().locator('[data-segment-field="end"]').fill('18:00');
        // New combinations start in the small window; here the existing structure is set directly.
        await card().locator('[data-segment-field="paid-profession"]').selectOption('reception', { force: true });
        await page.waitForFunction(()=>document.querySelector('[data-pay-purpose="additional"] .sch-day-pay-current')?.textContent.includes('500'));
        assert.match(await card().locator('[data-day-pay-panel][data-pay-purpose="additional"]').innerText(),/один раз за професію/);
        const saveShift=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/staff/schedule'&&r.request().method()==='PUT');
        await page.locator('#schSaveBtn').click();assert.equal((await saveShift).status(),200);
        await page.locator('#schModalOverlay.visible').waitFor({state:'hidden'});
        const monday=new Date(date+'T12:00:00Z');monday.setUTCDate(monday.getUTCDate()-((monday.getUTCDay()+6)%7));
        const nextMonday=new Date(monday);nextMonday.setUTCDate(nextMonday.getUTCDate()+7);
        const copiedDate=new Date(date+'T12:00:00Z');copiedDate.setUTCDate(copiedDate.getUTCDate()+7);
        const copiedDay=copiedDate.toISOString().slice(0,10);
        await clickScheduleToday(page);
        await page.waitForFunction(()=>document.querySelector('#scheduleDataRegion')?.dataset.scheduleState==='ready');
        await selectScheduleDepartment(page, 'reception');
        await revealScheduleSearch(page);
        await page.locator('#scheduleStaffSearch').fill('Synthetic pay '+stamp);
        await page.waitForFunction(()=>document.querySelector('#scheduleStaffFilterInfo')?.textContent?.startsWith('Показано 1 з '));
        await assertIsolatedVisibleScope({expandReception:true});
        const copyButton=page.locator('#copyWeekBtn');
        await openScheduleMoreMenu(page);
        await copyButton.waitFor({state:'visible'});
        assert.equal(await copyButton.isDisabled(),false,'weekly copy action is available on a canonical week');
        const copyApiTrace=[];
        const copyApiPath='/api/staff/schedule/copy-week';
        page.on('request',request=>{
            if(new URL(request.url()).pathname!==copyApiPath||request.method()!=='POST')return;
            const body=request.postDataJSON()||{};
            copyApiTrace.push({event:'request',dryRun:body.dryRun===true,rejectConflicts:body.rejectConflicts===true});
        });
        page.on('response',response=>{
            if(new URL(response.url()).pathname===copyApiPath)copyApiTrace.push({event:'response',status:response.status()});
        });
        page.on('requestfailed',request=>{
            if(new URL(request.url()).pathname===copyApiPath)copyApiTrace.push({event:'requestfailed'});
        });
        const copyPreview=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/staff/schedule/copy-week'
            && r.request().method()==='POST' && r.request().postDataJSON()?.dryRun===true);
        await copyButton.click();
        const previewResponse=await copyPreview;
        assert.equal(previewResponse.status(),200,`copy-week preview returned HTTP ${previewResponse.status()}`);
        const previewBody=await previewResponse.json();
        assert.equal(previewBody.success,true,`copy-week preview reported success=${previewBody.success}`);
        assert.equal(previewBody.conflicts,0,`copy-week preview reported ${previewBody.conflicts} target conflicts`);
        assert.ok(previewBody.count>0,'copy-week preview contains source entries');
        assert.equal(previewBody.copyMode,'explicit_staff_ids');
        assert.equal(previewBody.staffCount,1,'preview reports one staff member in the exact UI-selected scope');
        const previewRequest=previewResponse.request().postDataJSON();
        assert.equal(previewRequest.displayGroup,'reception');
        assert.equal(previewRequest.staffIds.length,1,'copy-week uses only the staff row retained by the UI search');
        assert.equal(Number(previewRequest.staffIds[0]),staffId);
        // A-13: the copy dialog names source and target weeks; confirm unlocks after a clean preview.
        const copyConfirm=page.locator('#scheduleCopyWeekDialog');
        await copyConfirm.waitFor({state:'visible'});
        await page.waitForFunction(()=>document.querySelector('#scheduleCopyWeekDialog [data-copy-week-confirm]')?.disabled===false);
        assert.match(await copyConfirm.innerText(),/Разова ставка не копіюється\. Для нової дати застосовуються чинні умови оплати\./);
        assert.doesNotMatch(await copyConfirm.innerText(),/staffIds|raw department|copyMode|department:/i);
        const copyWrite=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/staff/schedule/copy-week'
            && r.request().method()==='POST' && r.request().postDataJSON()?.dryRun!==true);
        let copiedResponse;
        try {
            [copiedResponse]=await Promise.all([copyWrite,copyConfirm.locator('[data-copy-week-confirm]').click()]);
        } catch(error) {
            throw new Error(`${error.message}; copy API trace=${JSON.stringify(copyApiTrace)}`);
        }
        assert.equal(copiedResponse.status(),200,`confirmed copy-week returned HTTP ${copiedResponse.status()}`);
        const copiedBody=await copiedResponse.json();assert.equal(copiedBody.success,true);assert.ok(copiedBody.count>0);
        assert.equal(copiedBody.copyMode,'explicit_staff_ids');
        assert.equal(copiedBody.staffCount,1,'write result reports one staff member in the reviewed scope');
        const writeRequest=copiedResponse.request().postDataJSON();
        assert.deepEqual(writeRequest.staffIds,[staffId],'confirmed copy keeps the exact reviewed UI scope');
        assert.equal(writeRequest.rejectConflicts,true,'write rejects targets that changed after preview');
        await page.waitForFunction(expectedStart=>{
            const region=document.querySelector('#scheduleDataRegion');
            return document.querySelector('#scheduleDateFrom')?.value===expectedStart
                && region?.dataset.hasCommittedRange==='true'
                && region?.dataset.scheduleState==='ready';
        },writeRequest.toMonday);
        await openScheduleMoreMenu(page);
        const desktopCopyBox=await copyButton.boundingBox();
        assert.ok(desktopCopyBox&&desktopCopyBox.width>=34&&desktopCopyBox.height>=34,'copy action keeps a usable desktop target');
        await closeScheduleMoreMenu(page);
        await page.setViewportSize({width:390,height:844});
        const scheduleActions=page.locator('#scheduleMoreBtn');
        await scheduleActions.waitFor({state:'visible'});
        assert.equal(await scheduleActions.getAttribute('aria-expanded'),'false');
        assert.equal(await copyButton.isVisible(),false,'copy is behind the «⋯» menu');
        await scheduleActions.click();
        await copyButton.waitFor({state:'visible'});
        const mobileCopyBox=await copyButton.boundingBox();
        assert.ok(mobileCopyBox&&mobileCopyBox.width>=43.5&&mobileCopyBox.height>=43.5,'copy action keeps a usable mobile target');
        await closeScheduleMoreMenu(page);
        await page.setViewportSize({width:1440,height:1000});
        assert.equal((await db.query('SELECT id FROM payroll_day_exceptions WHERE staff_id=$1 AND work_date=$2',[staffId,copiedDay])).rows.length,0);
        assert.ok((await db.query('SELECT id FROM hr_shifts WHERE staff_id=$1 AND shift_date=$2',[staffId,copiedDay])).rows.length>0,'copied schedule has a canonical HR shift');
        const copiedPay=(await request('/api/hr/staff/'+staffId+'/payroll-conditions?professionKey=animator&date='+copiedDay,token)).body.data;
        assert.equal(copiedPay.conditions.rate,100);assert.equal(copiedPay.conditions.exception,null);
        const targetPlanCount=Number((await db.query('SELECT COUNT(*)::int AS count FROM hr_shifts WHERE staff_id=$1 AND shift_date=$2',[staffId,copiedDay])).rows[0].count);
        await db.query('DELETE FROM staff_schedule WHERE staff_id=$1 AND date=$2',[staffId,copiedDay]);
        const missingMirrorConflict=await request('/api/staff/schedule/copy-week',token,{fromMonday:monday.toISOString().slice(0,10),toMonday:nextMonday.toISOString().slice(0,10),staffIds:[staffId],rejectConflicts:true},'POST');
        assert.equal(missingMirrorConflict.status,409);assert.equal(missingMirrorConflict.body.code,'SCHEDULE_COPY_WEEK_TARGET_CONFLICT');
        assert.equal(Number((await db.query('SELECT COUNT(*)::int AS count FROM hr_shifts WHERE staff_id=$1 AND shift_date=$2',[staffId,copiedDay])).rows[0].count),targetPlanCount,'canonical target plan is preserved when its legacy mirror is absent');
        assert.equal((await db.query('SELECT id FROM staff_schedule WHERE staff_id=$1 AND date=$2',[staffId,copiedDay])).rows.length,0,'conflict guard does not recreate the missing mirror');
        const returnToSource=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/staff/schedule'&&r.request().method()==='GET');
        await clickScheduleToday(page);assert.equal((await returnToSource).status(),200);
        await page.waitForFunction(()=>document.querySelector('#scheduleDataRegion')?.dataset.scheduleState==='ready');
        await selectScheduleDepartment(page, 'animators');
        await revealScheduleSearch(page);
        await page.locator('#scheduleStaffSearch').fill('');
        await openCell(page,staffId,date);assert.match(await panel().innerText(),/260 грн/);
        // Keep a stale modal while a second authorized editor changes the same journal revision.
        const applied=(await request(`/api/hr/staff/${staffId}/payroll-conditions?professionKey=animator&date=${date}`,token)).body.data;
        const changed=await request(`/api/hr/staff/${staffId}/payroll-day-exception`,token,{professionKey:'animator',workDate:date,purpose:'base_replacement',expectedVersion:applied.exceptionVersion,rate:270,rateUnit:'hour',reason:'Second editor',idempotencyKey:crypto.randomUUID()},'PUT');
        assert.equal(changed.status,200);
        await panel().locator('[data-day-pay-field="choice"]').selectOption('custom');
        await panel().locator('[data-day-pay-field="rate"]').fill('280');
        await panel().locator('[data-day-pay-field="reason"]').fill('Stale editor');
        await savePay(page,panel(),409);assert.match(await panel().innerText(),/Умови вже змінено/);
        assert.equal(await card().locator('[data-segment-field="start"]').inputValue(),'10:00');
        await panel().locator('[data-day-pay-cancel]').click();
        await closeCell(page);await openCell(page,staffId,next);
        assert.match(await panel().innerText(),/100 грн/);assert.doesNotMatch(await panel().innerText(),/Разова ставка на цю дату/);
        await closeCell(page);
        // Monthly terms are supplied through the same real API; daily top-up remains a separate purpose.
        await db.query(`INSERT INTO staff_payroll_profile_assignments(staff_id,profession_key,profile_id,assignment_kind,effective_from,effective_to,created_by,updated_by)
            VALUES($1,'animator',$2,'temporary',$3,$3,'isolated_pay','isolated_pay')`,[staffId,monthly.id,next]);
        await page.setViewportSize({width:390,height:844});
        await openMobileScheduleControls(page);
        await openCell(page,staffId,next);
        // Monthly base stays read-only; the top-up has its own choice and purpose.
        assert.match(await panel().innerText(),/30.?000 грн\/місяць/);
        const topup=card().locator('[data-day-pay-panel][data-pay-purpose="additional"][data-pay-profession="animator"]');
        await topup.locator('[data-day-pay-field="choice"]').selectOption('custom');
        await topup.locator('[data-day-pay-field="rateUnit"]').selectOption('day');
        await topup.locator('[data-day-pay-field="rate"]').fill('400');
        await topup.locator('[data-day-pay-field="reason"]').fill('Daily top-up above monthly base');
        await savePay(page,topup);
        await page.waitForFunction(()=>document.querySelector('[data-pay-purpose="additional"] .sch-day-pay-current')?.textContent.includes('400'));
        // Capture actual mobile viewport after transient save notifications expire naturally.
        await page.waitForFunction(()=>document.querySelectorAll('#toastContainer .toast').length===0);
        await panel().locator('.sch-day-pay-current').scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(output,'monthly-mobile.png')});
        await topup.locator('.sch-day-pay-current').scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(output,'monthly-topup-mobile.png')});
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
        await closeCell(page);
        for (const [entry, width] of [['/staff', 390], ['/hr#schedule', 1440], ['/hr#schedule', 390]]) {
            await page.setViewportSize({ width, height: 844 });
            await page.goto(base + entry, { waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => document.querySelector('#scheduleDataRegion')?.dataset.scheduleState === 'ready');
            if (entry === '/staff' && width === 390) await openMobileScheduleControls(page);
            await showScheduleTable(page);
            await clickScheduleToday(page);
            await page.waitForFunction(() => document.querySelector('#scheduleDataRegion')?.dataset.scheduleState === 'ready');
            await selectScheduleDepartment(page, 'reception');
            await revealScheduleSearch(page);
            await page.locator('#scheduleStaffSearch').fill('Synthetic pay ' + stamp);
            await page.waitForFunction(() => document.querySelector('#scheduleStaffFilterInfo')?.textContent?.startsWith('Показано 1 з '));
            await openScheduleMoreMenu(page);
            const preview = page.waitForResponse(response => new URL(response.url()).pathname === copyApiPath
                && response.request().method() === 'POST' && response.request().postDataJSON()?.dryRun === true);
            await page.locator('#copyWeekBtn').click();
            const response = await preview;
            assert.equal(response.status(), 200);
            const request = response.request().postDataJSON();
            assert.equal(request.fromMonday, previewRequest.fromMonday);
            assert.deepEqual(request.staffIds, [staffId]);
            assert.ok((await response.json()).conflicts > 0, 'the canonical target conflict is shown in either schedule entry');
            const copyDialog = page.locator('#scheduleCopyWeekDialog');
            await page.waitForFunction(() => /вже є записів/.test(document.querySelector('#scheduleCopyWeekDialog [data-copy-week-summary]')?.textContent || ''));
            assert.equal(await copyDialog.locator('[data-copy-week-confirm]').isDisabled(), true, 'a target with entries cannot be confirmed');
            await page.screenshot({ path: path.join(output, `copy-week-${entry === '/staff' ? 'staff' : 'hr'}-${width}.png`) });
            await copyDialog.locator('[data-copy-week-cancel]').click();
            await copyDialog.waitFor({ state: 'hidden' });
        }
        await context.close();
        // Existing role plus explicit salary deny: API is 403 and UI never requests or stores amounts.
        const username='pay_reader_'+stamp,password=crypto.randomBytes(24).toString('base64url')+'!';
        const created=await request('/api/users',token,{username,password,name:'Synthetic salary restricted',role:'hr',staffId},'POST');
        assert.equal(created.status,200);
        const readerId=created.body.user.id;
        const denied=await request('/api/users/'+readerId+'/access',token,{role:'hr',extraRoles:[],actionDenylist:['hr.payroll.view'],actionAllowlist:[],pageAllowlist:[],pageDenylist:[],businessContexts:['event_genix'],defaultBusinessContext:'event_genix'},'PATCH');
        assert.equal(denied.status,200);
        await member(readerId,'hr',['hr.payroll.view']);
        const reader=await login(username,password),readerToken=reader.accessToken||reader.token;
        const blocked=await request(`/api/hr/staff/${staffId}/payroll-conditions?professionKey=animator&date=${date}`,readerToken);
        assert.equal(blocked.status,403);assert.doesNotMatch(JSON.stringify(blocked.body),/defaultRate|selectedProfile|30000|270/);
        assert.equal((await request(`/api/hr/staff/${staffId}/payroll-day-exception`,readerToken,{},'PUT')).status,403);
        const restricted=await browserContext(browser,reader,{width:390,height:844});page=await restricted.newPage();
        const salaryReads=[];page.on('request',r=>{if(r.url().includes('/payroll-conditions'))salaryReads.push(r.url());});
        await openPage(page,date,next);
        await page.locator(`.sch-cell[data-staff="${staffId}"][data-date="${date}"]`).first().click();
        await expandDayPeriod(page);
        await page.locator('[data-day-pay-slot]').first().waitFor();
        assert.deepEqual(salaryReads,[]);assert.match(await page.locator('[data-day-pay-slot]').first().innerText(),/Немає доступу/);
        assert.equal(await page.locator('[data-day-pay-field]').count(),0);
        await page.locator('#schNote').fill('Restricted salary view can edit schedule notes');
        const restrictedSave=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/staff/schedule'&&response.request().method()==='PUT');
        await page.locator('#schSaveBtn').click();
        const savedRestricted=await restrictedSave;assert.equal(savedRestricted.status(),200);
        assert.doesNotMatch(JSON.stringify(await savedRestricted.json()),/"(?:rate|hourly_rate|default_rate)":(?:270|500|30000)\b/);
        await page.locator('#schModalOverlay.visible').waitFor({state:'hidden'});
        await page.locator(`.sch-cell[data-staff="${staffId}"][data-date="${date}"]`).first().click();
        await expandDayPeriod(page);
        await page.locator('[data-day-pay-slot]').first().waitFor();
        const storage=await page.evaluate(()=>JSON.stringify({...sessionStorage}));assert.doesNotMatch(storage,/defaultRate|selectedProfile|30000/);
        await page.waitForFunction(()=>document.querySelectorAll('#toastContainer .toast').length===0);
        await page.locator('[data-day-pay-slot]').first().scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(output,'restricted-mobile.png')});
        await restricted.close();assert.deepEqual(errors,[]);
        evidence.stages.schedule={status:'PASS',dateReload:true,exceptionConflict:true,draftReturn:true,salaryRestricted:true,copyApi:true,copyButton:'VISIBLE_AND_CONFIRMED',missingMirrorConflict:true};
        // Continue through actual HR controls and real API/database writes. No response stubs.
        const attendanceContext=await browserContext(browser,auth);
        page=await attendanceContext.newPage();page.setDefaultTimeout(30000);
        await page.goto(base+'/hr?tab=today',{waitUntil:'domcontentloaded'});
        const todayRow=page.locator(`#todayList [data-staff-id="${staffId}"]`);
        await todayRow.waitFor();
        const clockButton=todayRow.locator('.hr-clock-btn');
        assert.equal(await clockButton.isDisabled(),false,'Park attendance must be writable with existing capability');
        {
            const clockIn=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/hr/clock-in'&&r.request().method()==='POST');
            await clockButton.click();const clockResponse=await clockIn;assert.equal(clockResponse.status(),200);
            const clockBody=await clockResponse.json();assert.equal(clockBody.data.compensation_snapshot.schemaVersion,2);
            await page.waitForFunction(id=>document.querySelector(`#todayList [data-staff-id="${id}"] .clock-out`),staffId);
            await todayRow.locator('.hr-today-more').click();
            await page.getByRole('menuitem',{name:'Виправити час',exact:true}).click();
            await page.locator('#correctionModal').waitFor({state:'visible'});
            await page.locator('#corrClockIn').fill('11:00');
            await page.locator('#corrClockOut').fill('17:00');
            await page.locator('#corrNotes').fill('Synthetic actual arrival and departure');
            const corrected=page.waitForResponse(r=>/\/api\/hr\/records\/\d+\/correct$/.test(new URL(r.url()).pathname)&&r.request().method()==='PUT');
            await page.locator('#corrSave').click();assert.equal((await corrected).status(),200);
            await page.locator('#correctionModal').waitFor({state:'hidden'});
            const record=(await db.query('SELECT compensation_snapshot,total_worked_minutes FROM hr_time_records WHERE staff_id=$1 AND record_date=$2',[staffId,date])).rows[0];
            assert.equal(record.total_worked_minutes,330);
            assert.equal(record.compensation_snapshot.totals.physicalMinutes,330);
            const baseTerms=record.compensation_snapshot.compensationAllocations.find(row=>row.allocationType==='base').conditions;
            assert.equal(baseTerms.rate,270);assert.equal(baseTerms.exception.reason,'Second editor');
            evidence.stages.attendance={status:'PASS',physicalMinutes:330,breakMinutes:30};
            // Later catalog edits must not alter the frozen conditions or the final snapshot.
            await db.query('UPDATE payroll_profile_versions SET default_rate=999 WHERE id=$1',[primary.version]);
            const snapshotBefore=record.compensation_snapshot;
            const salaryResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/hr/salary');
            await page.goto(base+'/hr?tab=salary',{waitUntil:'domcontentloaded'});
            const salaryRead=await salaryResponse;
            {
                assert.equal(salaryRead.status(),200);
                const salaryBody=await salaryRead.json(), salary=salaryBody.data.find(row=>Number(row.staff_id)===staffId);
                assert.equal(salaryBody.payroll_activation.readOnly,true);
                assert.ok(salary);assert.equal(salary.base_salary,1485);assert.equal(salary.additional_pay,500);
                assert.equal(salary.physical_hours,5.5);
                await page.waitForFunction(()=>document.querySelector('#salaryList .hr-payroll-salary-item')||document.querySelector('[data-salary-retry]'));
                const retry=page.locator('[data-salary-retry]');
                if(await retry.isVisible()){
                    // Initial access hydration legitimately invalidates the pending read. Use the real retry control.
                    const reloaded=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/hr/salary');
                    await retry.click();assert.equal((await reloaded).status(),200);
                    evidence.salaryAccessHydrationRetry=true;
                }
                await page.locator('#salarySearch').fill(salary.staff_name);
                const salaryCard=page.locator('.hr-payroll-salary-item').filter({hasText:salary.staff_name});
                await salaryCard.locator('[data-payroll-detail-toggle]').click();
                await salaryCard.locator('.hr-payroll-details').waitFor({state:'visible'});
                assert.match(await salaryCard.innerText(),/270/);
                assert.match(await salaryCard.innerText(),/500/);
                const additionalText=await salaryCard.locator('.hr-payroll-additional-role').innerText();
                assert.match(additionalText,/500\s*₴\/день/);assert.doesNotMatch(additionalText,/₴\/год/);
                assert.match(await salaryCard.locator('.hr-payroll-rate-summary').innerText(),/Разова ставка на цю дату/);
                assert.match(await salaryCard.locator('.hr-payroll-rate-summary').innerText(),/Second editor/);
                assert.match(await salaryCard.locator('.hr-payroll-rate-summary').innerText(),/330 \/ 60/);
                await salaryCard.screenshot({path:path.join(output,'salary-breakdown.png')});
                evidence.stages.salaryBreakdown={status:'PASS',physicalHours:5.5,additionalLines:1};
            }
            const after=(await db.query('SELECT compensation_snapshot FROM hr_time_records WHERE staff_id=$1 AND record_date=$2',[staffId,date])).rows[0];
            assert.deepEqual(after.compensation_snapshot,snapshotBefore);
        }
        await attendanceContext.close();
        // The same tokens are revalidated against fresh membership on every request.
        const profilesRead=await request('/api/hr/payroll-profiles',token);
        assert.equal(profilesRead.status,200);
        assert.equal((await request('/api/payroll/preview?staffId='+staffId+'&month='+date.slice(0,7),token)).status,200);
        for(const route of ['/api/hr/payroll-profiles','/api/hr/staff/'+staffId+'/payroll-conditions?professionKey=animator&date='+date,'/api/payroll/preview?staffId='+staffId+'&month='+date.slice(0,7)]) {
            const foreign=await request(route,token,undefined,'GET','dar');
            assert.equal(foreign.status,403,route);assert.doesNotMatch(JSON.stringify(foreign.body),/defaultRate|30000|Synthetic pay/);
        }
        for(const route of ['/api/payroll/installments/1/payments/confirm','/api/payroll/payments/1/reverse',
            '/api/payroll/period/close','/api/payroll/installments/calculate','/api/hr/payroll-profiles/bulk/apply']) {
            assert.equal((await request(route,token,{},'POST')).status,403,route);
        }
        assert.equal((await request('/api/hr/staff/'+staffId,token,{hourly_rate:101,hr_pool_status:'terminated'},'PUT')).status,403);
        for(const badContext of ['dar','']) {
            await db.query('UPDATE hr_time_records SET business_context=$3 WHERE staff_id=$1 AND record_date=$2',[staffId,date,badContext]);
            const ownership=await request('/api/hr/payroll-profiles',token);
            assert.equal(ownership.status,409);assert.equal(ownership.body.code,'PARK_HR_PAYROLL_OWNERSHIP_UNVERIFIED');
        }
        await db.query("UPDATE hr_time_records SET business_context='event_genix' WHERE staff_id=$1 AND record_date=$2",[staffId,date]);
        await db.query('UPDATE business_memberships SET is_active=false WHERE business_id=$1 AND user_id=$2',[businessIds.event_genix,testActor.id]);
        assert.equal((await request('/api/hr/payroll-profiles',token)).status,403);
        await db.query('UPDATE business_memberships SET is_active=true WHERE business_id=$1 AND user_id=$2',[businessIds.event_genix,testActor.id]);
        assert.equal((await request('/api/hr/payroll-profiles',token)).status,200);
        evidence.stages.membershipBoundary={status:'PASS',foreignBusinessDenied:true,revokedTokenDenied:true,
            unknownOwnershipDenied:true,paymentsDenied:true,unrelatedStaffMutationDenied:true};
        assert.ok(Object.values(evidence.stages).every(stage=>stage.status==='PASS'));
        evidence.journeyStatus='PASS';
        evidence.regressionStatus='PASS';
        fs.writeFileSync(path.join(output,'journey-evidence.json'),JSON.stringify(evidence,null,2)+'\n');
        console.log(JSON.stringify(evidence));

    } catch(error) {
        await page?.screenshot({path:path.join(output,'failure.png'),fullPage:true}).catch(()=>{});
        throw error;
    } finally {await browser.close();await db.end();}
}
run().catch(error=>{console.error(error.stack);process.exitCode=1;});
