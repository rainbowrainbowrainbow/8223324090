'use strict';
// Classification: mixed component/internal/API/PostgreSQL/browser fault-injection checks. Not a continuous UI journey.
const { before, after, test, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { initializeTimelineResources } = require('../../services/timelineResources');
function requirePlaywright() {
  if (process.env.EDU_QA_PLAYWRIGHT) return require(process.env.EDU_QA_PLAYWRIGHT);
  try { return require('playwright'); } catch {}
  for (const entry of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const normalized = entry.replace(/[\\/]+$/, '');
    if (!/node_modules[\\/]?\.bin$/i.test(normalized)) continue;
    const packageDir = path.join(path.dirname(normalized), 'playwright');
    if (fs.existsSync(packageDir)) return require(packageDir);
  }
  throw new Error('Playwright is unavailable; run through npm run test:integration:education-series:isolated');
}
const enabled = process.env.RUN_EDUCATION_SERIES_INTEGRATION === 'true';
const output = path.resolve(process.env.EDU_ACCEPTANCE_OUTPUT || 'output/edu-qa-01');
// The application clock can be frozen in CI while Chromium uses wall time.
const fixtureStart = new Date(Math.max(Date.now(), performance.timeOrigin));
let pool, token, groupId, childIds, teacherIds, lessonId, readerToken, readerCredentials;
function fixtureDate(daysAfterStart) {
  const date = new Date(fixtureStart);
  date.setUTCDate(date.getUTCDate() + daysAfterStart);
  return date.toISOString().slice(0, 10);
}
async function request(method, pathname, body, auth = token) {
  const r = await fetch(process.env.TEST_URL + pathname, { method, headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  const data = await r.json().catch(() => ({}));
  if (r.status >= 400) console.log(JSON.stringify({ method, path: pathname, status: r.status, error: data.error }));
  return { status: r.status, data };
}
function lesson(date, time = '09:00', cabinet = 1, teacher = teacherIds?.[0]) {
  return { date, time, duration: 45, lineId: `edu-cabinet-${cabinet}`, room: `Кабінет ${cabinet}`, label: 'Заняття', category: 'education', kidsCount: 3, skipNotification: true,
    extraData: { educationLesson: { mode: 'education_lesson', title: `QA Lesson ${date} ${time}`, groupId, teacherId: String(teacher), teacherName: `QA Teacher ${teacher}` } } };
}
const booking = b => request('POST', '/api/bookings?businessContext=dar', b);
describe('EDU-QA-01 extended real PostgreSQL and actual-app browser', { skip: !enabled, concurrency: 1 }, () => {
  before(async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    fs.mkdirSync(output, { recursive: true });
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    pool = new Pool({ connectionString: target.url.toString(), ssl: false });
    await pool.query(`INSERT INTO settings (key,value) VALUES ('timeline_display:dar', $1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify({ mode: 'education' })]);
    await initializeTimelineResources(pool, 'dar', { types: ['cabinet'] });
    const login = await request('POST', '/api/auth/login', { username: process.env.TEST_USER, password: process.env.TEST_PASS }, '');
    assert.equal(login.status, 200, 'synthetic login'); token = login.data.accessToken || login.data.token;
    const cabinet = await request('PUT','/api/business/cabinet?businessContext=dar',{businessType:'education',timelineMode:'education',resourceModel:'cabinet'});
    assert.equal(cabinet.status,200,'disposable business profile education setup');
    assert.equal(cabinet.data.cabinet.timeline.resourceModel,'cabinet','fixture matches the live cabinet model');
    teacherIds = (await pool.query(`INSERT INTO staff (name,department,position,is_active) VALUES ('QA Teacher A','education','teacher',true),('QA Teacher B','education','teacher',true) RETURNING id`)).rows.map(r => r.id);
    // Fixture prerequisite: staff is global; education selection projects existing business assignments.
    // This is setup, not a successful UI group creation or a repair of a failed UI step.
    await pool.query(`INSERT INTO education_groups(business_context,name,capacity,teacher_id)
      VALUES ('dar','QA teacher directory A',1,$1),('dar','QA teacher directory B',1,$2)`, teacherIds);
    const parent = (await pool.query(`INSERT INTO customers (business_context,name,source) VALUES ('dar','QA synthetic parent','education_test') RETURNING id`)).rows[0].id;
    childIds = (await pool.query(`INSERT INTO customer_children (business_context,customer_id,name,source_kind) VALUES ('dar',$1,'QA Child A','education_test'),('dar',$1,'QA Child B','education_test'),('dar',$1,'QA Child C','education_test') RETURNING id`, [parent])).rows.map(r => Number(r.id));
    const group = await request('POST','/api/education/groups?businessContext=dar',{name:'QA main group', capacity:4, teacherId:teacherIds[0]});
    assert.equal(group.status,201); groupId = Number(group.data.group.id);
    for (const childId of childIds) assert.equal((await request('POST',`/api/education/groups/${groupId}/members?businessContext=dar`,{childId,startDate:'2026-01-01'})).status,201);
  });
  after(async () => { await pool?.end(); });
  test('group edits, empty journal, full capacity and foreign lesson IDs', async () => {
    const edited = await request('PUT',`/api/education/groups/${groupId}?businessContext=dar`,{name:'QA main group edited',capacity:4,teacherId:teacherIds[1]});
    assert.equal(edited.status,200); assert.equal(edited.data.group.teacher_id,teacherIds[1]);
    const empty = await request('POST','/api/education/groups?businessContext=dar',{name:'QA empty group',capacity:2});
    const b = lesson(fixtureDate(14)); b.extraData.educationLesson.groupId=empty.data.group.id;
    const created = await booking(b); assert.equal(created.status,200);
    const endpoint = `/api/education/attendance/${created.data.booking.id}?businessContext=dar`;
    assert.equal((await request('GET',endpoint)).data.journal.members.length,0);
    assert.equal((await request('PUT',endpoint,{revision:(await request('GET',endpoint)).data.journal.revision,marks:[]})).status,409);
    const over = lesson(fixtureDate(15)); over.kidsCount=9;
    assert.equal((await booking(over)).status,409,'cabinet 1 capacity 8');
    const foreign = await request('GET',`/api/education/attendance/${created.data.booking.id}?businessContext=event_genix`);
    assert.ok([403,404].includes(foreign.status));
  });
  test('same-slot requests serialize; adjacent lessons remain valid', async () => {
    const b = lesson(fixtureDate(17));
    const results = await Promise.all([booking(b),booking(b)]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    assert.equal((await pool.query(`SELECT count(*)::int n FROM bookings WHERE business_context='dar' AND date=$1 AND time='09:00'`,[b.date])).rows[0].n,1);
    assert.equal((await booking(lesson(b.date,'09:45'))).status,200);
  });
  test('one teacher across concurrent different cabinets has one winner', async () => {
    const trials=[];
    for (let i=0;i<6;i++) {
      const date=fixtureDate(21+i);
      const results=await Promise.all([booking(lesson(date,'09:00',1)),booking(lesson(date,'09:00',2))]);
      const rows=(await pool.query(`SELECT count(*)::int n FROM bookings WHERE business_context='dar' AND date=$1 AND time='09:00'`,[date])).rows[0].n;
      trials.push({date,statuses:results.map(r=>r.status).sort(),rows});
    }
    const sequentialDate=fixtureDate(28);
    const first=await booking(lesson(sequentialDate,'09:00',1));
    const second=await booking(lesson(sequentialDate,'09:00',2));
    const evidence={trials,sequential:[first.status,second.status]};
    fs.writeFileSync(path.join(output,'teacher-concurrency.json'),JSON.stringify(evidence,null,2));
    assert.deepEqual(evidence.sequential,[200,409],'sequential conflict control');
    assert.ok(trials.every(r=>r.statuses.join(',')==='200,409'&&r.rows===1),'concurrent teacher conflicts: '+JSON.stringify(trials));
  });
  test('series retain wall clock across month/year and both Kyiv DST boundaries', async () => {
    const year = new Date().getUTCFullYear() + 1;
    const acrossLastSunday = month => {
      const boundary = new Date(Date.UTC(year, month, 0));
      boundary.setUTCDate(boundary.getUTCDate() - boundary.getUTCDay());
      return [-7, 0, 7].map(offset => {
        const date = new Date(boundary);
        date.setUTCDate(date.getUTCDate() + offset);
        return date.toISOString().slice(0, 10);
      });
    };
    const spring = acrossLastSunday(3);
    const autumn = acrossLastSunday(10);
    for (const [date,repeatEvery,expected] of [
      [`${year}-12-31`,'daily',[`${year}-12-31`,`${year + 1}-01-01`,`${year + 1}-01-02`]],
      [spring[0],'weekly',spring],
      [autumn[0],'weekly',autumn],
      [`${year}-12-25`,'biweekly',[`${year}-12-25`,`${year + 1}-01-08`,`${year + 1}-01-22`]]
    ]) {
      const b=lesson(date,'14:15',3); Object.assign(b.extraData.educationLesson,{seriesSize:3,repeatEvery});
      const created=await request('POST','/api/bookings/education-series?businessContext=dar',{booking:b});
      assert.equal(created.status,200); assert.deepEqual(created.data.bookings.map(b=>b.date),expected);
      assert.ok(created.data.bookings.every(b=>b.time==='14:15'));
    }
  });
  test('all marks, author/time, opposite concurrent corrections and manually calculated report', async () => {
    const created=await booking(lesson(fixtureDate(35),'11:00',2)); assert.equal(created.status,200); lessonId=created.data.booking.id;
    const ep=`/api/education/attendance/${lessonId}?businessContext=dar`;
    const marks=childIds.map((childId,i)=>({childId,status:['present','absent','excused'][i]}));
    let revision=(await request('GET',ep)).data.journal.revision;
    const saved=await request('PUT',ep,{revision,marks}); assert.equal(saved.status,200); assert.equal(saved.data.changes,3);
    assert.equal((await request('PUT',ep,{revision,marks})).status,409);
    revision=saved.data.journal.revision;
    assert.equal((await request('PUT',ep,{revision,marks})).data.changes,0);
    const race=await Promise.all(['absent','excused'].map(status=>request('PUT',ep,{revision,marks:[{childId:childIds[0],status}]})));
    assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
    const journal=(await request('GET',ep)).data.journal;
    const a=journal.members.find(m=>Number(m.child_id)===childIds[0]);
    assert.equal(a.history.length,2); assert.ok(a.history.every(h=>h.changed_by && h.changed_at));
    const dbHistory=await pool.query(`SELECT previous_status,new_status FROM education_attendance_history WHERE attendance_id=$1 ORDER BY id`,[a.id]);
    for(let i=1;i<dbHistory.rows.length;i++) assert.equal(dbHistory.rows[i].previous_status,dbHistory.rows[i-1].new_status);
    assert.equal((await request('PUT',ep,{revision:journal.revision,marks:[{childId:childIds[0],status:'present'}]})).status,200);
    // Disposable-only clock fixture: keep the frozen journal's date consistent.
    await pool.query(`UPDATE bookings SET date='2026-09-28' WHERE id=$1`,[lessonId]);
    await pool.query(`UPDATE education_attendance SET lesson_date='2026-09-28' WHERE booking_id=$1`,[lessonId]);
    const report=(await request('GET',`/api/education/reports?businessContext=dar&groupId=${groupId}&from=2026-09-28&to=2026-09-28`)).data.report;
    assert.deepEqual(report.summary,{held:1,cancelled:0,scheduled:0,journalsNotStarted:0,present:1,absent:1,excused:1,unmarked:0});
    assert.equal((await request('PUT',ep,{revision:(await request('GET',ep)).data.journal.revision,marks:[{childId:childIds[1],status:null}]})).status,200);
    const cleared=(await request('GET',ep)).data.journal.members.find(m=>Number(m.child_id)===childIds[1]);
    assert.equal(cleared.status,null); assert.equal(cleared.history.length,2);
  });
  test('reader cannot manage settings or mutate education through direct API', async () => {
    const username=`eduqa_reader_${Date.now()}`,password=crypto.randomBytes(24).toString('base64url');
    const created=await request('POST','/api/users',{username,password,name:'QA Education Reader',role:'director',pageAllowlist:['/timeline-settings'],businessContexts:['dar'],defaultBusinessContext:'dar',actionDenylist:['manage_settings','create_booking','edit_booking','delete_booking']});
    assert.equal(created.status,200,`disposable reader creation: ${created.data.error || ''}`);
    const login=await request('POST','/api/auth/login',{username,password},''); assert.equal(login.status,200); readerToken=login.data.accessToken||login.data.token; readerCredentials={username,password};
    for(const [method,url,body] of [
      ['PUT','/api/business/cabinet?businessContext=dar',{businessType:'simple'}],
      ['POST','/api/education/groups?businessContext=dar',{name:'QA denied',capacity:2}],
      ['PUT',`/api/education/attendance/${lessonId}?businessContext=dar`,{marks:[]}],
      ['GET','/api/education/groups?businessContext=event_genix',undefined]
    ]) assert.equal((await request(method,url,body,readerToken)).status,403,`${method} ${url}`);
    for(const url of ['/api/education/groups?businessContext=dar','/api/education/groups/teachers?businessContext=dar',`/api/education/reports?businessContext=dar&from=2026-09-28&to=2026-09-28`]) assert.equal((await request('GET',url,undefined,readerToken)).status,200,url);
    assert.equal((await request('GET','/api/education/groups/teachers?businessContext=event_genix',undefined,readerToken)).status,403);
    assert.equal((await request('GET','/api/staff?businessContext=dar',undefined,readerToken)).status,403);
  });
  test('two independent group POST requests follow the existing API contract', async () => {
    const body={name:'QA repeat same group',capacity:3};
    const results=await Promise.all([request('POST','/api/education/groups?businessContext=dar',body),request('POST','/api/education/groups?businessContext=dar',body)]);
    assert.ok(results.every(r=>r.status===201));
    const rows=await pool.query(`SELECT count(*)::int n FROM education_groups WHERE business_context='dar' AND name=$1`,[body.name]);
    assert.equal(rows.rows[0].n,2,'two independent POST requests create two groups under the current API contract');
  });
  test('actual-app UI groups/attendance/report and mobile/light/dark, errors preserve draft', async () => {
    const { chromium }=requirePlaywright();
    const browser=await chromium.launch({headless:true}); const evidence={checks:[],errors:[],failed:[]};
    const check=(name,pass,detail)=>{evidence.checks.push({name,status:pass?'PASS':'FAIL',detail}); fs.writeFileSync(path.join(output,'synthetic-browser.json'),JSON.stringify(evidence,null,2));};
    try {
      const context=await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:'block'});
      const appOrigin = new URL(process.env.TEST_URL).origin;
      await context.route(url => url.origin !== appOrigin, route => route.abort());
      const page=await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(30000); page.on('pageerror',e=>evidence.errors.push(e.message));
      page.on('response',r=>{if(r.status()>=400 && new URL(r.url()).pathname.startsWith('/api/education')) evidence.failed.push({path:new URL(r.url()).pathname,status:r.status()});});
      await page.goto(process.env.TEST_URL+'/',{waitUntil:'commit'});
      await page.locator('#username').fill(process.env.TEST_USER); await page.locator('#password').fill(process.env.TEST_PASS); await page.locator('#loginForm button[type="submit"]').click();
      await page.locator('#mainApp').waitFor({state:'visible',timeout:45000});
      await page.goto(process.env.TEST_URL+'/?businessContext=dar&educationSchedule=groups',{waitUntil:'commit'}); await page.locator('#educationGroupsPanel').waitFor({state:'visible'}); await page.waitForFunction(()=>window.EducationGroups.state.listStatus==='ready');
      check('direct groups route',await page.locator('#educationGroupsPanel').isVisible(),new URL(page.url()).search);
      await page.locator('[data-education-schedule-tab="groups"]').click(); await page.waitForFunction(()=>window.EducationGroups.state.listStatus==='ready');
      await page.locator('#educationGroupName').fill('QA UI synthetic group'); await page.locator('#educationGroupCapacity').fill('3');
      await page.locator('#educationGroupForm button[type="submit"]').click();
      await page.waitForFunction(()=>document.getElementById('educationGroupsStatus').textContent.includes('збережено'));
      const uiGroupId=await page.locator('#educationGroupsList').inputValue(); check('group created through UI',Number(uiGroupId)>0);
      await page.locator('#educationChildSearch').fill('QA Child A'); await page.locator('#educationChildFind').click();
      await page.waitForFunction(()=>document.getElementById('educationChildSelect').options.length>1);
      await page.locator('#educationChildSelect').selectOption(String(childIds[0])); await page.locator('#educationMemberStart').fill('2026-01-01');
      await page.locator('#educationGroupEnrollForm button[type="submit"]').click(); await page.waitForFunction(()=>document.getElementById('educationGroupsStatus').textContent==='Дитину зараховано.');
      check('child enrolled through UI',(await request('GET',`/api/education/groups/${uiGroupId}?businessContext=dar`)).data.group.members.length===1);
      const b=lesson(fixtureDate(42),'12:00',1,teacherIds[1]); b.extraData.educationLesson.groupId=Number(uiGroupId);
      const created=await booking(b); assert.equal(created.status,200); const id=created.data.booking.id;
      await page.goto(process.env.TEST_URL+`/?businessContext=dar&date=${b.date}`,{waitUntil:'commit'});
      await page.locator('[data-education-schedule-tab="today"]').click();
      await page.locator(`[data-education-booking-id="${id}"]`).waitFor({state:'visible',timeout:20000});
      const card=page.locator(`[data-education-booking-id="${id}"]`);
      check('Today lesson time and group match API',(await card.textContent()).includes('12:00') && (await card.textContent()).includes('QA UI synthetic group'));
      await card.click(); await page.locator('#bookingModal').waitFor({state:'visible'});
      const detail=await page.locator('#bookingDetails').textContent();
      check('canonical lesson details match API',detail.includes(b.extraData.educationLesson.title) && detail.includes('12:00') && detail.includes('45') && detail.includes('QA UI synthetic group') && detail.includes('Кабінет 1'),{title:true,time:detail.includes('12:00'),duration:detail.includes('45'),group:detail.includes('QA UI synthetic group'),cabinet:detail.includes('Кабінет 1')});
      await page.keyboard.press('Escape'); await page.locator('#bookingModal').waitFor({state:'hidden'});
      check('canonical modal Escape closes',!await page.locator('#bookingModal').isVisible());
      if(await page.locator('#bookingModal').isVisible()) await page.locator('#bookingModal .modal-close').click();
      await page.locator('[data-education-schedule-tab="schedule"]').click();
      check('day grid includes canonical lesson',await page.locator(`.booking-block[data-booking-id="${id}"]`).count()>0);
      try {
        await page.locator(`.booking-block[data-booking-id="${id}"]`).first().click({timeout:5000});
        await page.locator('#bookingModal').waitFor({state:'visible',timeout:5000});
        check('day grid click opens canonical details',(await page.locator('#bookingDetails').textContent()).includes(b.extraData.educationLesson.title));
        await page.locator('#bookingModal .modal-close').click();
        await page.locator('#timelineViewPanelToggle').click();
        await page.locator('[data-schedule-view-mode="week"]').click();
        await page.locator(`[data-booking-id="${id}"]`).filter({visible:true}).first().waitFor({state:'visible'});
        check('week mode selected',await page.locator('[data-schedule-view-mode="week"]').getAttribute('aria-pressed')==='true');
        const weekCard=page.locator(`[data-booking-id="${id}"]`).filter({visible:true}).first();
        await weekCard.click({timeout:5000});
        await page.locator('#bookingModal').waitFor({state:'visible',timeout:5000});
        check('week grid click opens canonical details',(await page.locator('#bookingDetails').textContent()).includes(b.extraData.educationLesson.title));
        await page.locator('#bookingModal .modal-close').click();
      } catch(e) { check('grid/week interaction completes',false,e.name); }
      if(await page.locator('#bookingModal').isVisible()) await page.locator('#bookingModal .modal-close').click();
      if(!await page.locator('[data-schedule-view-mode="day"]').isVisible()) await page.locator('#timelineViewPanelToggle').click();
      await page.locator('[data-schedule-view-mode="day"]').click();
      await page.locator('[data-education-schedule-tab="today"]').click();
      await page.locator('#educationScheduleGroupFilter').selectOption(String(uiGroupId));
      check('Today group filter keeps matching lesson',await card.isVisible());
      await page.locator('#educationScheduleGroupFilter').selectOption(String(groupId));
      check('Today group filter removes nonmatching lesson',await card.count()===0);
      await page.locator('#educationScheduleGroupFilter').selectOption('');
      await page.locator('#educationScheduleTeacherFilter').selectOption(String(teacherIds[1]));
      check('Today teacher filter keeps matching lesson',await card.isVisible());
      await page.locator('#educationScheduleTeacherFilter').selectOption('');
      await page.locator('#educationScheduleCabinetFilter').selectOption('Кабінет 1');
      check('Today cabinet filter keeps matching lesson',await card.isVisible());
      await page.locator('#educationScheduleCabinetFilter').selectOption('');
      await page.locator('[data-education-schedule-tab="attendance"]').click();
      await page.locator('#educationAttendanceDate').fill(b.date); await page.locator('#educationAttendanceDate').dispatchEvent('change');
      await page.waitForFunction(id=>[...document.getElementById('educationAttendanceLesson').options].some(o=>o.value===id),id);
      await page.locator('#educationAttendanceLesson').selectOption(id); await page.waitForSelector('[data-attendance-child-id]');
      await page.locator(`[data-attendance-child-id="${childIds[0]}"]`).selectOption('present'); await page.locator('#educationAttendanceSave').click();
      await page.waitForFunction(()=>document.getElementById('educationAttendanceStatus').textContent.includes('змінено'));
      check('journal saved through UI',(await request('GET',`/api/education/attendance/${id}?businessContext=dar`)).data.journal.members[0].status==='present');
      await page.locator('[data-education-schedule-tab="reports"]').click(); await page.locator('#educationReportFrom').fill('2026-09-28'); await page.locator('#educationReportTo').fill('2026-09-28'); await page.locator('#educationReportGroup').selectOption(String(groupId)); await page.locator('#educationReportRun').click(); await page.waitForFunction(()=>!window.EducationAttendance.state.reportLoading&&document.querySelector('.education-report-summary'));
      check('report API totals in UI',(await page.locator('#educationReportResult').textContent()).includes('Проведено: 1'));
      for(const [width,height] of [[1440,1000],[390,844]]) {
        await page.setViewportSize({width,height});
        for(const theme of ['light','dark']) {
          await page.evaluate(theme=>{document.documentElement.setAttribute('data-theme',theme);document.body.setAttribute('data-theme',theme);document.body.classList.toggle('dark-mode',theme==='dark');},theme);
          for(const tab of ['today','schedule','groups','attendance','reports']) {
            await page.locator(`[data-education-schedule-tab="${tab}"]`).click(); await page.waitForFunction(tab=>window.EducationScheduleWorkspace.state.activeView===tab,tab); await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
            check(`${width} ${theme} ${tab} width`,await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),await page.evaluate(()=>({width:document.documentElement.scrollWidth,viewport:innerWidth})));
          }
        }
      }
      await page.setViewportSize({width:1440,height:1000}); await page.locator('[data-education-schedule-tab="groups"]').click(); await page.locator('#educationGroupsList').selectOption('');
      await page.locator('#educationGroupName').fill('QA retained draft');
      evidence.formBeforeErrors=await page.evaluate(()=>({currentGroup:window.EducationGroups.state.current?.id,valid:document.getElementById('educationGroupForm').checkValidity(),invalid:[...document.getElementById('educationGroupForm').elements].filter(e=>e.willValidate&&!e.validity.valid).map(e=>({id:e.id,message:e.validationMessage})),status:document.getElementById('educationGroupsStatus').textContent}));
      // Fault injection at the browser fetch boundary; count every injected response.
      await page.evaluate(()=>{window.__eduQaNativeFetch=window.fetch;window.__eduQaFault={status:0,count:0};window.fetch=async function(input,init){const fault=window.__eduQaFault;const method=init?.method||'GET';if(['POST','PUT'].includes(method)&&new URL(String(input),location.origin).pathname.startsWith('/api/education/groups')){fault.count++;if(fault.status)return new Response(JSON.stringify({error:`QA ${fault.status}`}),{status:fault.status,headers:{'Content-Type':'application/json'}});}return window.__eduQaNativeFetch.call(window,input,init);};});
      for(const status of [403,409,500]) {
        await page.evaluate(status=>{window.__eduQaFault.status=status;window.__eduQaFault.count=0;},status);
        await page.locator('#educationGroupForm button[type="submit"]').click();
        await page.waitForFunction(status=>document.getElementById('educationGroupsStatus').textContent===`QA ${status}`,status);
        const intercepted=await page.evaluate(()=>window.__eduQaFault.count);
        check(`group form retains draft on ${status}`,intercepted===1 && await page.locator('#educationGroupName').inputValue()==='QA retained draft',{intercepted});
      }
      await page.evaluate(()=>{window.fetch=window.__eduQaNativeFetch;});
      await page.locator('#educationGroupForm button[type="submit"]').click(); await page.waitForFunction(()=>document.getElementById('educationGroupsStatus').textContent==='Групу збережено.'); check('group retry succeeds',await page.locator('#educationGroupsStatus').textContent()==='Групу збережено.');
      await page.reload({waitUntil:'commit'}); await page.locator('#educationGroupsPanel').waitFor({state:'visible'}); await page.waitForFunction(()=>window.EducationGroups.state.listStatus==='ready'); check('selected groups tab survives reload',await page.locator('#educationGroupsPanel').isVisible(),new URL(page.url()).search);
      // Capture only synthetic education panel, never credentials or the identity rail.
      await page.locator('[data-education-schedule-tab="groups"]').click(); await page.locator('#educationScheduleWorkspace').screenshot({path:path.join(output,'synthetic-groups-desktop.png')});
      await page.setViewportSize({width:390,height:844}); await page.locator('#educationScheduleWorkspace').screenshot({path:path.join(output,'synthetic-groups-mobile.png')});
      await page.keyboard.press('Tab'); check('keyboard reaches a control',await page.evaluate(()=>document.activeElement!==document.body));
      await page.setViewportSize({width:1440,height:1000});
      await page.locator('#educationGroupsList').selectOption(''); await page.locator('#educationGroupName').fill('QA actual double click');
      const doublePostPath=/\/api\/education\/groups\/?(?:\?|$)/;
      let reached,release,barrierTimer; const held=new Promise(resolve=>{reached=resolve;}),barrier=new Promise(resolve=>{release=resolve;});
      let submitCount=0;
      await page.route(doublePostPath,async route=>{if(route.request().method()!=='POST')return route.continue();submitCount++;reached();await barrier;await route.continue();});
      const saved=page.waitForResponse(r=>r.request().method()==='POST'&&/^\/api\/education\/groups\/?$/.test(new URL(r.url()).pathname));
      try {await page.locator('#educationGroupForm button[type="submit"]').dblclick();await Promise.race([held,new Promise((_,reject)=>{barrierTimer=setTimeout(()=>reject(new Error('Double-submit POST did not reach controlled barrier')),15000);})]);} finally {clearTimeout(barrierTimer);release();}
      assert.equal((await saved).status(),201);await page.waitForFunction(()=>document.getElementById('educationGroupsStatus').textContent==='Групу збережено.');
      await page.unroute(doublePostPath);

      const duplicates=(await pool.query(`SELECT count(*)::int n FROM education_groups WHERE business_context='dar' AND name='QA actual double click'`)).rows[0].n;
      check('double click under slow network creates one group',duplicates===1,{submitCount,rows:duplicates});
    } finally { await browser.close(); fs.writeFileSync(path.join(output,'synthetic-browser.json'),JSON.stringify(evidence,null,2)); }
    assert.equal(evidence.errors.length,0,'actual-app uncaught errors');
    assert.equal(evidence.checks.filter(c=>c.status==='FAIL').length,0,'see sanitized synthetic-browser.json for actual-app failures');
  });
  test('actual-app group child lesson create edit and cancel through the booking form', async () => {
    const { chromium } = requirePlaywright();
    const date = fixtureDate(49);
    const parent = await pool.query("SELECT id FROM customers WHERE business_context='dar' AND name='QA synthetic parent' ORDER BY id DESC LIMIT 1");
    assert.equal(parent.rows.length, 1);
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
      await context.route('**/*', route => new URL(route.request().url()).origin === new URL(process.env.TEST_URL).origin ? route.continue() : route.abort());
      const page = await context.newPage();
      await page.goto(process.env.TEST_URL + '/', { waitUntil: 'domcontentloaded' });
      await page.locator('#username').fill(process.env.TEST_USER);
      await page.locator('#password').fill(process.env.TEST_PASS);
      await page.locator('#loginForm button[type="submit"]').click();
      await page.locator('#mainApp').waitFor({ state: 'visible', timeout: 45000 });
      const scheduleUrl = `${process.env.TEST_URL}/?businessContext=dar&date=${date}&educationSchedule=schedule`;
      await page.goto(scheduleUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.CrmBusinessContext?.profileFor?.('dar')?.timeline?.mode === 'education');
      const slot = page.locator('.grid-cell[data-time="12:00"][data-line="edu-cabinet-1"]').first();
      await slot.waitFor({ state: 'visible', timeout: 20000 });
      await slot.click();
      await page.locator('#bookingPanel').waitFor({ state: 'visible', timeout: 20000 });
      await page.evaluate(async customerId => {
        await selectCustomerFromSearch({ id: customerId, name: 'QA synthetic parent', source: 'education_test' });
      }, parent.rows[0].id);
      assert.equal(await page.evaluate(() => isEducationTimelineBookingMode()), true);
      await page.locator('#educationLessonTitle').fill('QA UI lifecycle lesson');
      await page.locator('#educationLessonGroupId').selectOption(String(groupId));
      const validation = await page.evaluate(() => { updateBookingSubmitState(); return window.BookingForm.validate(); });
      assert.equal(validation.valid, true, JSON.stringify(validation));
      const createdResponse = page.waitForResponse(response => response.request().method() === 'POST' && /\/api\/bookings(?:\/full|\/education-series)?$/.test(new URL(response.url()).pathname), { timeout: 20000 });
      await page.locator('#bookingSubmitBtn').click();
      assert.equal((await createdResponse).status(), 200, 'UI create request succeeds');
      const found = await pool.query("SELECT id FROM bookings WHERE business_context='dar' AND date=$1 AND program_name='QA UI lifecycle lesson' ORDER BY id DESC LIMIT 1", [date]);
      assert.equal(found.rows.length, 1, 'UI created one durable lesson');
      const id = String(found.rows[0].id);
      const detail = await request('GET', `/api/bookings/detail/${id}?businessContext=dar`);
      assert.equal(detail.status, 200);
      assert.equal(Number(detail.data.booking.extraData.educationLesson.groupId), Number(groupId));
      await page.goto(scheduleUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.CrmBusinessContext?.profileFor?.('dar')?.timeline?.mode === 'education');
      await page.locator('.grid-cell[data-time="12:00"][data-line="edu-cabinet-1"]').first().waitFor({ state: 'visible', timeout: 20000 });
      await page.waitForFunction(async ({ bookingId, date }) => {
        if (timelineDateKey(AppState.selectedDate) !== date) return false;
        try {
          return (await getBookingsForDate(AppState.selectedDate)).some(booking => String(booking.id) === String(bookingId));
        } catch (error) {
          if (isTimelineStaleRequestError(error)) return false;
          throw error;
        }
      }, { bookingId: id, date }, { timeout: 20000 });
      assert.equal(await page.evaluate(() => timelineDateKey(AppState.selectedDate)), date, 'edit stays on the selected lesson date');
      await page.evaluate(bookingId => editBooking(bookingId), id);
      await page.locator('#educationLessonTitle').waitFor({ state: 'visible', timeout: 20000 });
      await page.locator('#educationLessonTitle').fill('QA UI lifecycle lesson edited');
      const editedResponse = page.waitForResponse(response => response.request().method() === 'PUT' && new URL(response.url()).pathname.includes(`/api/bookings/${id}`), { timeout: 20000 });
      await page.locator('#bookingSubmitBtn').click();
      assert.equal((await editedResponse).status(), 200, 'UI edit request succeeds');
      // The success toast follows the post-save timeline render. Cancelling earlier lets that
      // render supersede the cancel flow's bookings read, and no confirmation opens.
      await page.getByText('Бронювання оновлено!').first().waitFor({ timeout: 20000 });
      const edited = await request('GET', `/api/bookings/detail/${id}?businessContext=dar`);
      assert.equal(edited.data.booking.extraData.educationLesson.title, 'QA UI lifecycle lesson edited');
      await page.evaluate(bookingId => { void deleteBooking(bookingId); }, id);
      await page.locator('#confirmModal').waitFor({ state: 'visible', timeout: 20000 });
      const cancelledResponse = page.waitForResponse(response => response.request().method() === 'DELETE' && new URL(response.url()).pathname.includes(`/api/bookings/${id}`), { timeout: 20000 });
      await page.locator('#confirmYes').click();
      assert.equal((await cancelledResponse).status(), 200, 'UI cancel request succeeds');
      const cancelled = await pool.query('SELECT status FROM bookings WHERE id=$1', [id]);
      assert.equal(cancelled.rows[0].status, 'cancelled');
    } finally {
      await browser.close();
    }
  });
  test('Creator can stage settings while a reader cannot save via UI or API', async () => {
    const before = await request('GET', '/api/business/cabinet?businessContext=dar');
    assert.equal(before.status, 200);
    const { chromium } = requirePlaywright();
    const browser = await chromium.launch({ headless: true });
    try {
      for (const actor of [
        { username: process.env.TEST_USER, password: process.env.TEST_PASS, canManage: true },
        { ...readerCredentials, canManage: false }
      ]) {
        const context = await browser.newContext({ serviceWorkers: 'block' });
        await context.route('**/*', route => new URL(route.request().url()).origin === new URL(process.env.TEST_URL).origin ? route.continue() : route.abort());
        const page = await context.newPage();
        await page.goto(process.env.TEST_URL + '/', { waitUntil: 'domcontentloaded' });
        await page.locator('#username').fill(actor.username);
        await page.locator('#password').fill(actor.password);
        await page.locator('#loginForm button[type="submit"]').click();
        await page.locator('#mainApp').waitFor({ state: 'visible', timeout: 45000 });
        const documentResponse = await page.goto(process.env.TEST_URL + '/timeline-settings?businessContext=dar', { waitUntil: 'domcontentloaded' });
        if (!actor.canManage && documentResponse.status() === 403) {
          await context.close();
          continue;
        }
        assert.equal(documentResponse.status(), 200);
        const mode = page.locator('[data-timeline-settings-display="mode"]');
        // The authenticated shell can appear before settings hydration binds tabs.
        // This control is rendered only after that initialization has completed.
        await mode.waitFor({ state: 'attached', timeout: 20000 });
        await page.locator('[data-timeline-settings-tab="system"]').click();
        await mode.waitFor({ state: 'visible', timeout: 20000 });
        const current = await mode.inputValue();
        await mode.selectOption(current === 'education' ? 'simple' : 'education');
        assert.equal(await page.locator('#timelineSettingsSaveBtn').isDisabled(), !actor.canManage,
          `save affordance for ${actor.canManage ? 'Creator' : 'reader'}`);
        await context.close();
      }
    } finally {
      await browser.close();
    }
    const after = await request('GET', '/api/business/cabinet?businessContext=dar');
    assert.equal(after.status, 200);
    assert.deepEqual(after.data.cabinet, before.data.cabinet, 'UI staging did not save the profile');
    assert.equal((await request('PUT', '/api/business/cabinet?businessContext=dar', { businessType: 'simple' }, readerToken)).status, 403);
  });

  test('Park booking uses the canonical detail modal and Escape focus return', async () => {
    const date = fixtureDate(56);
    const availability = await request('GET', `/api/rooms/free/${date}/16:30/45?businessContext=event_genix`);
    assert.equal(availability.status, 200);
    const room = availability.data.rooms?.find(item => item.free && item.resourceId);
    assert.ok(room, 'an active free Park room exists');
    const lineId = 'qa-park-animator';
    await pool.query(`INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet)
      VALUES ('event_genix', $1, $2, 'QA Park Animator', '#14B8A6', false)
      ON CONFLICT (business_context, date, line_id) DO NOTHING`, [date, lineId]);
    const title = 'QA Park canonical detail';
    const created = await request('POST', '/api/bookings?businessContext=event_genix&timelineView=rooms', {
      date, time: '16:30', duration: 45, lineId, room: room.name, roomResourceId: room.resourceId,
      label: title, programName: title, category: 'animation', status: 'confirmed', skipNotification: true
    });
    assert.equal(created.status, 200, JSON.stringify(created.data));
    const id = String(created.data.booking.id);
    const { chromium } = requirePlaywright();
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
      await context.route('**/*', route => new URL(route.request().url()).origin === new URL(process.env.TEST_URL).origin ? route.continue() : route.abort());
      const page = await context.newPage();
      await page.goto(process.env.TEST_URL + '/', { waitUntil: 'domcontentloaded' });
      await page.locator('#username').fill(process.env.TEST_USER);
      await page.locator('#password').fill(process.env.TEST_PASS);
      await page.locator('#loginForm button[type="submit"]').click();
      await page.locator('#mainApp').waitFor({ state: 'visible', timeout: 45000 });
      await page.goto(process.env.TEST_URL + `/?businessContext=event_genix&date=${date}&timelineView=rooms`, { waitUntil: 'domcontentloaded' });
      const card = page.locator(`[data-booking-id="${id}"]`).filter({ visible: true }).first();
      await card.waitFor({ state: 'visible', timeout: 20000 });
      await card.click();
      await page.locator('#bookingModal').waitFor({ state: 'visible' });
      assert.match(await page.locator('#bookingDetails').textContent(), /QA Park canonical detail/);
      // Escape is handled inside the dialog, and focus moves into it one frame after it appears.
      await page.waitForFunction(() => document.getElementById('bookingModal').contains(document.activeElement));
      await page.keyboard.press('Escape');
      await page.locator('#bookingModal').waitFor({ state: 'hidden' });
      assert.equal(await card.evaluate(node => document.activeElement === node), true, 'Park focus returns to card');
      assert.equal(await page.locator('#sidebarDesignExtras a[href*="educationSchedule"]').count(), 0, 'Park has no education entry');
      const beforeEdit = (await pool.query('SELECT to_jsonb(b) row FROM bookings b WHERE id=$1', [id])).rows[0].row;
      await card.click();
      await page.locator('#bookingModal .btn-edit-booking').click();
      await page.locator('#bookingPanel').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#educationLessonDate').isVisible(), false, 'education date field is hidden in Park');
      assert.equal(await page.locator('#educationLessonDate').isDisabled(), true, 'hidden education date cannot block Park submission');
      assert.equal(await page.locator('#educationLessonDate').evaluate(el => el.required), false);
      assert.equal(await page.locator('#timelineDate').inputValue(), date, 'opening Park edit keeps its timeline date');
      assert.deepEqual((await pool.query('SELECT to_jsonb(b) row FROM bookings b WHERE id=$1', [id])).rows[0].row, beforeEdit);
    } finally {
      await browser.close();
    }
  });
});
