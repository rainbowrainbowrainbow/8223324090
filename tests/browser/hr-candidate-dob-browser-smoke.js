'use strict';
// Run on Linux with Playwright, PGQA pointing to PostgreSQL tools, and the repo's npm dependencies.
// The fixture owns a fresh loopback-only cluster. Never reads production credentials.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');
const express = require('express');
const { Pool } = require('pg');
const pw = require('playwright');
const root = path.resolve(__dirname, '../..');
const out = process.env.DOB_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'dob-proof-'));
const before = process.argv.includes('before');
const phase = before ? 'before' : 'after';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dob-'));
const data = path.join(tmp, 'pg');
const pg = (name,...args) => execFileSync(path.join(process.env.PGQA, name),args,{stdio:'pipe'});
const port = 49000+Math.floor(Math.random()*12000);
const pool = new Pool({host:'127.0.0.1',port, user:'fixture',database:'postgres',ssl:false});
let server, base, pgStarted=false;
const rows=[], writes=[];
const summary={phase,checks:rows,writes};
const check=(name,ok,details='')=>{
    console.log(ok?'PASS':'FAIL',name,details);
    rows.push({name,ok,details});
    assert.ok(ok,name);
};
async function setup() {
    pg('initdb','-U','fixture','-D',data,'-A','trust','--no-locale','-E','UTF8');
    pg('pg_ctl','-D',data,'-l',path.join(tmp,'pg.log'),'-o',"-h 127.0.0.1 -p "+port+" -c unix_socket_directories= -F -c dynamic_shared_memory_type=mmap",'-w','start');
    pgStarted=true;
    const id=(await pool.query("select current_setting('data_directory') dir,current_setting('server_version') ver")).rows[0];
    assert.equal(id.dir,data);
    summary.pg=id.ver;
    await pool.query(`
        CREATE TABLE job_vacancies (id int primary key, role_type text,title text, department text,target_hires int);
        INSERT INTO job_vacancies VALUES (7,'animator','Аніматор','Аніматори',3);
        CREATE TABLE job_applications(id serial primary key,vacancy_id int,name text,phone text,telegram_username text,telegram_id text,source text,notes text,salary_expectation int,cv_url text,added_by text,birth_date date,address text,availability text,experience text,interview_notes text,raw_application_text text,parsed_payload jsonb,created_at timestamptz default now(),updated_at timestamptz,interview_date date,status text default 'new',staff_id int);
        INSERT INTO job_applications(vacancy_id,name,birth_date,notes) VALUES(7,'Тестова картка','2099-05-01','Залишити');
        CREATE TABLE job_application_resume_files(id serial,application_id int, original_name text,mime_type text,file_ext text,file_size int,extracted_text text,extraction_status text,extraction_note text,uploaded_by text,created_at timestamp);
        CREATE TABLE integration_idempotency_keys(id serial,integration_id text,idempotency_key text,request_hash text,expires_at timestamptz,response_body jsonb,response_status int,created_at timestamptz default now(),unique(integration_id,idempotency_key));
    `);
    require.cache[require.resolve('../../db')]={exports:{pool},loaded:true};
    const router=require('../../routes/hr');
    const app=express();
    app.use(express.json());
    app.use((req,res,next)=>{
        req.user={id:7,username:'fixture',role:'creator',business_contexts:['event_genix']};
        if(req.method!=='GET') writes.push([req.method,req.path,req.body.birth_date]);
        next();
    });
    for(const [method,route] of [['get','/vacancies/:id/applications'],['post','/vacancies/:id/applications'],['patch','/applications/:id']]){
        const layer=router.stack.find(l=>l.route?.path===route&&l.route.methods[method]);
        app[method]('/api/hr'+route,...layer.route.stack.map(l=>l.handle));
    }
    const html=fs.readFileSync(path.join(root,'hr.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
    app.get('/hr',(req,res)=>res.type('html').send(html));
    if(before) app.get('/js/hr-page.js',(req,res)=>res.sendFile(process.env.DOB_BASE));
    for(const d of ['js','css','fonts','images']) app.use('/'+d,express.static(path.join(root,d)));
    server=app.listen(0,'127.0.0.1');await once(server,'listening');
    base='http://127.0.0.1:'+server.address().port;
}
async function open(page) {
    if (page.url().startsWith(base+'/hr')) await page.reload({waitUntil:'domcontentloaded'});
    else await page.goto(base+'/hr#vacancies',{waitUntil:'domcontentloaded'});
    await page.evaluate(()=>{
        window.AppState={currentUser:{id:7,role:'creator',username:'fixture'}};
        document.body.replaceChildren(document.querySelector('#candidatesSection'));
        document.documentElement.setAttribute('data-theme','light');
    });
    for(const file of ['ui','hr-page','hr-team/list']) await page.addScriptTag({url:base+'/js/'+file+'.js'});
    await page.evaluate(async()=>{canManage=true;await openCandidates(7,'Аніматор')});
}
async function exercise(engine,width,height){
    const b=await pw[engine].launch({headless:true,...(engine==='chromium'&&process.env.HR_BROWSER_EXECUTABLE?{executablePath:process.env.HR_BROWSER_EXECUTABLE}:{})});
    const label=engine+'-'+width, name=width===390?'Марія Тестова':'Софія Приклад';
    summary[engine]=b.version();
    const page=await b.newPage({timezoneId:engine==='webkit'?'America/Los_Angeles':'Europe/Kyiv',locale:'uk-UA',viewport:{width,height},hasTouch:width<1000,isMobile:width<1000});
    const errors=[];
    page.setDefaultTimeout(6000);
    page.on('pageerror',e=>{console.error(e.message);errors.push(e.message)});
    page.on('response',r=>{if(r.status()>=400&&r.url().includes('/api/'))console.error(r.status(),r.url())});
    await page.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
    const shot=async tag=>{await page.waitForTimeout(250);await page.screenshot({path:path.join(out,[phase,label,tag].join('-')+'.png'),animations:'disabled'})};
    const test=(n,o,d)=>check(label+' '+n,o,d);
    try{
        await open(page);
        const add=page.locator('#btnAddCandidate'),form=page.locator('#candidateIntakeForm'),dob=form.locator('[name=birth_date]'),save=form.locator('[type=submit]');
        await add.click();
        await form.locator('[name=name]').fill(name);
        await form.locator('[name=address]').fill('Київ');
        await dob.focus();
        if(before){
            test('calendar',await dob.getAttribute('type')==='date');
            await shot('empty');
            await dob.fill('2000-02-29');
            await shot('create');
            return;
        }
        const field=page.locator('#fm_birth_date'),ok=page.locator('.form-modal-overlay .confirm-ok');
        const detail=page.locator('#candidateDetailModal');
        const edit=async text=>{
            await page.locator('#candidatesKanban .kanban-card').filter({hasText:text}).getByRole('button',{name:'Резюме'}).click();
            await detail.getByRole('button',{name:'Змінити дату народження'}).click();
            await field.waitFor();
        };
        const typed=async(el,digits)=>{await el.fill('');await el.pressSequentially(digits)};
        const paste=async(el,value)=>{
            const source=form.locator('[name=phone]');
            await source.fill(value);
            await source.selectText();
            await page.keyboard.press('Control+c');
            await el.fill('');
            await el.focus();
            await page.keyboard.press('Control+v');
            await source.fill('');
        };
        const inspect=async el=>el.evaluate(i=>i.type==='text'&&i.inputMode==='numeric'&&i.placeholder==='ДД.ММ.РРРР');
        const checkDb=async(user,expected)=>{
            const {rows:r}=await pool.query('SELECT birth_date::text AS day,address,notes FROM job_applications WHERE name=$1',[user]);
            test('database '+user+' '+expected,r.length===1&&r[0].day===expected&&(user===name?r[0].address==='Київ':r[0].notes==='Залишити'),r);
        };
        test('one numeric text field',await dob.count()===1&&await inspect(dob));
        const boundary = await page.evaluate(() => {
            const original = hrTodayKyivDate;
            try {
                const validate = instant => {
                    hrTodayKyivDate = () => original(new Date(instant));
                    return candidateBirthError({ value: '01.01.2026' });
                };
                return [validate('2025-12-31T21:59:59Z'), validate('2025-12-31T22:00:00Z')];
            } finally { hrTodayKyivDate = original; }
        });
        test('Kyiv midnight',boundary[0].includes('майбутньому') && !boundary[1],boundary);
        await shot('empty');
        await dob.pressSequentially('29022000');
        test('manual digits',await dob.inputValue()==='29.02.2000',await dob.inputValue());
        await shot('create');
        await dob.press('Tab');
        test('tab to address',await form.locator('[name=address]').evaluate(i=>i===document.activeElement));
        await page.keyboard.press('Shift+Tab');
        test('shift tab back',await dob.evaluate(i=>i===document.activeElement));
        await dob.press('End');await dob.press('Backspace');
        test('backspace year',await dob.inputValue()==='29.02.200');
        await dob.evaluate(i=>i.setSelectionRange(6,6));await dob.press('Backspace');
        test('backspace after separator',await dob.inputValue()==='29.02.00'&&await dob.evaluate(i=>i.selectionStart)===4,await dob.inputValue());
        await typed(dob,'29022000');
        await dob.evaluate(i=>i.setSelectionRange(2,2));await dob.press('Delete');
        test('delete before separator',await dob.inputValue()==='29.22.000'&&await dob.evaluate(i=>i.selectionStart)===2,await dob.inputValue());
        await typed(dob,'29022000');
        await dob.evaluate(i=>i.setSelectionRange(3,5));await page.keyboard.type('12');
        test('replace selected month',await dob.inputValue()==='29.12.2000',await dob.inputValue());
        for(const value of ['29022000','29.02.2000','2000-02-29']){
            await paste(dob,value);
            test('paste '+value,await dob.inputValue()==='29.02.2000',await dob.inputValue());
        }
        await paste(dob,'1.01.20001');
        await save.click();
        test('malformed paste not reinterpreted',await dob.inputValue()==='1.01.20001'&&await page.locator('#candidateBirthError').isVisible());
        for(const value of ['29.02.1900','31.04.2000','00.00.0000','12.05.20','01.01.2099']){
            const n=writes.length;
            await dob.fill(value);
            await save.click();
            const alert=page.locator('#candidateBirthError');
            test('block '+value,n===writes.length&&await alert.isVisible()&&await dob.evaluate(i=>i===document.activeElement));
        }
        await shot('error');
        if(width===390){
            await page.setViewportSize({width:844,height:390});
            await dob.scrollIntoViewIfNeeded();await dob.focus();
            const rect=await dob.boundingBox();
            test('landscape field reachable',rect.x>=0&&rect.x+rect.width<=844&&rect.y>=0&&rect.y+rect.height<=390,rect);
            await shot('landscape');
        }
        await typed(dob,'29022000');
        await save.focus();await save.press('Enter');
        await form.waitFor({state:'detached'});
        await checkDb(name,'2000-02-29');
        await page.setViewportSize({width,height});
        await open(page);
        await edit(name);
        test('after reload',await inspect(field)&&await field.inputValue()==='29.02.2000');
        await shot('edit');
        const n=writes.length;
        await field.fill('30.02.2000');await ok.click();
        test('invalid edit blocked',n===writes.length&&await page.locator('.form-modal-validation-error').isVisible());
        await field.fill('01.05.2099');await ok.click();
        test('future edit blocked',n===writes.length&&await page.locator('.form-modal-validation-error').isVisible());
        await typed(field,'31121999');
        await ok.focus();await ok.press('Enter');
        await field.waitFor({state:'detached'});
        await checkDb(name,'1999-12-31');
        await open(page);await edit(name);
        test('change persisted',await field.inputValue()==='31.12.1999');
        await field.fill('');await ok.click();
        await field.waitFor({state:'detached'});
        await checkDb(name,null);
        await open(page);await edit(name);
        test('empty persisted',await field.inputValue()==='');
        await open(page);
        const legacy='Тестова картка';
        test('legacy warning',(await page.locator('#candidatesKanban').innerText()).includes('01.05.2099 · Потрібно уточнити'));
        await edit(legacy);
        test('old value retained',await field.inputValue()==='01.05.2099');
        await shot('review');
        await ok.click();
        await checkDb(legacy,'2099-05-01');
        if(engine==='webkit'){
            await typed(field,'01051990');await ok.click();await field.waitFor({state:'detached'});
            await checkDb(legacy,'1990-05-01');
            await open(page);
            test('review removed after correction',!(await page.locator('#candidatesKanban').innerText()).includes('Потрібно уточнити'));
        }
        test('no page exceptions',!errors.length,errors);
    }catch(e){await shot('debug');throw e}
    finally{await b.close()}
}
(async()=>{
    try{
        await setup();
        if (!before) {
            for (const [method, route] of [['POST','/vacancies/7/applications'],['PATCH','/applications/1']]) {
                for (const birth_date of ['2099-01-01','1900-02-29']) {
                    const response = await fetch(base+'/api/hr'+route, {
                        method, headers: {'Content-Type':'application/json'},
                        body:JSON.stringify({name:'Перевірка',birth_date})
                    });
                    const body = await response.json();
                    check(method+' blocked '+birth_date,response.status===400 && body.field==='birth_date',body.code);
                }
            }
        }
        await exercise('chromium',1366,900);
        await exercise('webkit',390,844);
    }catch(e){console.error(e.stack?.slice(0,600),e.stderr?.toString(),fs.existsSync(tmp+'/pg.log')?fs.readFileSync(tmp+'/pg.log','utf8').slice(-680):'');summary.error=e.stack;process.exitCode=1}
    finally{
        server?.close();await pool.end();
        if(pgStarted)pg('pg_ctl','-D',data,'-m','fast','-w','stop');
        summary.pgStopped=!fs.existsSync(path.join(data,'postmaster.pid'));
        fs.writeFileSync(path.join(out,phase+'.json'),JSON.stringify(summary,null,2));
        if(summary.pgStopped)fs.rmSync(tmp,{recursive:true,force:true});
        console.log('PG stopped',summary.pgStopped,rows.length);
    }
})();
