'use strict';
const {chromium}=require('playwright'),fs=require('node:fs'),assert=require('node:assert/strict');
const read=f=>fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
const part=(s,x,y)=>{let i=s.indexOf(x),j=s.indexOf(y,i+x.length);assert(i>=0&&j>i,x);return s.slice(i,j)};
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME||undefined,headless:true,args:['--disable-background-networking','--disable-component-update']});
 try{
 const p=await b.newPage({offline:true,serviceWorkers:'block'}),errors=[];
 p.setDefaultTimeout(2500);
 p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',r=>{errors.push('request');return r.abort()});
 const r=read('js/reports-page.js'),h=read('reports.html'),ui=read('js/ui.js');
 await p.setContent('<style>.hidden{display:none}</style>'+h.match(/<button[^>]*id="addReportBtn"[^>]*>[^<]*<\/button>/)[0]+part(h,'<div id="reportModal"','<!-- Profile modal'));
 await p.addScriptTag({content:part(ui,'const FOCUSABLE_SELECTOR','var _customConfirmActiveClose')});
 await p.addScriptTag({content:'window.ReportsPage=(()=>{let _editingId=null,_modalHashtags=[],_reportSaving=false;const guardReportsWrite=()=>window.allowed,esc=s=>s;'+part(r,'    function openModal(report)','    function setReportSaving(')+
 part(r,"document.getElementById('addReportBtn')?.addEventListener('click', () => openModal());","document.getElementById('reportApprovalSaveBtn')")+
 part(r,"document.getElementById('reportModal')?.addEventListener('click'",'const reportIdParam')+
 'return {openModal,closeModal,addHashtagCustom,inspect:()=>[_editingId,_modalHashtags.length]}})();'});
 await p.click('#addReportBtn');
 assert.equal(await p.locator('#reportModal').isVisible(),false);
 await p.evaluate(()=>window.allowed=true);
 await p.click('#addReportBtn');
 await p.waitForTimeout(90);
 const opened=await p.evaluate(()=>[document.activeElement.id,_focusTrapStack.length]);
 await p.click('.modal-close');
 const closed=await p.evaluate(()=>[document.activeElement.id,reportModal.classList.contains('active'),_focusTrapStack.length]);
 console.log('open focus/stack',opened,'after X focus/active/stack',closed);

 assert.deepEqual(opened,['reportType',1]);assert.deepEqual(closed,['addReportBtn',false,0]);
 await p.click('#addReportBtn');
 await p.waitForTimeout(80);
 await p.keyboard.press('Shift+Tab');
 assert.equal(await p.evaluate(()=>document.activeElement.type),'submit');
 await p.keyboard.press('Tab');
 assert.equal(await p.evaluate(()=>document.activeElement.id),'reportType');
 await p.keyboard.press('Escape');
 assert.equal(await p.locator('#reportModal').isVisible(),false);
 await p.click('#addReportBtn');
 await p.fill('#reportDescription','draft');
 await p.keyboard.press('Escape');
 assert.equal(await p.locator('#reportModal').isVisible(),true);
 await p.getByText('Скасувати',{exact:true}).click();
 await p.evaluate(()=>ReportsPage.openModal({id:7,hashtags:['A']}));
 await p.fill('#reportHashtagNew','B');
 await p.evaluate(()=>ReportsPage.addHashtagCustom());
 await p.keyboard.press('Escape');
 assert.deepEqual(await p.evaluate(()=>ReportsPage.inspect()),[7,2]);
 await p.evaluate(()=>reportModal.click());
 assert.deepEqual(await p.evaluate(()=>ReportsPage.inspect()),[null,0]);
 assert.equal(await p.evaluate(()=>_focusTrapStack.length),0);
 assert.deepEqual(errors,[]);
 console.log('PASS write guard, Tab, Shift+Tab, Esc clean/dirty/tag-only, cancel, backdrop and reset');
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
