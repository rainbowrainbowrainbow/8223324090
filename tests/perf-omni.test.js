'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM, VirtualConsole } = require('jsdom');
const html = fs.readFileSync(path.join(__dirname, '..', 'omni.html'), 'utf8');
const msg = id => ({ id, conversationId: 1, direction: 'inbound', content: 'Fixture ' + id,
    createdAt: new Date(Date.UTC(2025, 0, 1, 0, id)).toISOString() });

function harness(t) {
    const dom = new JSDOM(html, { url:'https://fixture.invalid/omni', runScripts:'outside-only',
        pretendToBeVisual:true, virtualConsole:new VirtualConsole() });
    t.after(() => dom.window.close());
    const { window } = dom;
    window.apiVerifyToken = () => new Promise(() => {});
    window.CrmBusinessContext = { current: () => 'event_genix' };
    const callbacks = [];
    window.setInterval = (fn, ms) => { callbacks.push({fn,ms}); return 1; };
    const script = Array.from(window.document.scripts).find(s => s.textContent.includes('OmniClaw Page —')).textContent;
    const i = script.lastIndexOf('})();');
    vm.runInContext(script.slice(0,i) + 'window.h={init,selectConversation,loadMessages,refreshOmniWorkspace,setApi(fn){api=fn},rows(){return messageHistory}};' + script.slice(i),dom.getInternalVMContext());
    const records = [{id:1,channel:'facebook',customerName:'Fixture',meta:{},sendCapable:true}];
    let page = [], calls = [];
    const api = async url => {
        calls.push(url);
        if (url.startsWith('/conversations?')) return {success:true,data:{conversations:records,total:1}};
        if (url.includes('/messages?')) return {success:true,data:{messages:structuredClone(page),total:1000}};
        if (url === '/quick-replies') return {success:true,data:[]};
        if (url === '/accounts') return {success:true,accounts:[]};
        if (url.endsWith('/context')) return {success:true,data:null};
        return {success:true,data:{}};
    };
    window.h.setApi(api);
    return {app:window.h,window,api,calls,callbacks,host:window.document.getElementById('omniMessages'),
        setPage(p){page=p;}, async flush(){await new Promise(resolve=>setImmediate(resolve));}};
}

test('unchanged latest page, delivery change, append and poll recovery preserve unrelated bubbles', async t => {
    const h = harness(t);
    await h.app.init();
    const poll = h.callbacks.find(c => c.ms === 15000);
    assert.ok(poll);
    const full = Array.from({length:1000},(_,i)=>msg(i+1));
    full[998] = {...full[998],direction:'outbound',deliveryStatus:'accepted',meta:{channel:'facebook'}};
    h.setPage(full); // Seed the accumulated history in one synthetic response.
    h.window.document.querySelector('.omni-conv-item[data-id="1"]').click();
    await h.flush();
    const before = Array.from(h.host.children);
    assert.equal(before.length,1000);
    h.setPage(full.slice(-100));
    h.calls.length = 0;
    await poll.fn();
    assert.equal(h.calls.length,4);
    const replaced = () => before.filter((el,i)=>el!==h.host.children[i]).length;
    const same = replaced();
    full[998].deliveryStatus='delivered';
    h.setPage(full.slice(-100));
    await poll.fn();
    const edited = replaced();
    assert.match(h.host.children[998].textContent,/Доставлено/);
    const afterEdit = Array.from(h.host.children);
    h.setPage([...full.slice(-99),msg(1001)]);
    h.window.dispatchEvent(new h.window.Event('ws:reconnected'));
    await h.flush();
    const appendReplaced = afterEdit.filter((el,i)=>el!==h.host.children[i]).length;
    console.log('COUNTER omni', same, edited, appendReplaced, h.host.children.length);
    assert.equal(appendReplaced,0);
    assert.equal(same,0);
    assert.equal(edited,1);
    assert.equal(replaced(),1);
    assert.equal(h.host.children.length,1001);
    assert.equal(h.host.lastElementChild.querySelector('.omni-msg-content').textContent,'Fixture 1001');
    assert.deepEqual(Array.from(h.app.rows(),m=>m.id),Array.from({length:1001},(_,i)=>i+1));
});

test('edits, failures, manual-review focus, reordering and non-overlap stay correct', async t => {
    const h=harness(t);
    await h.app.init();
    const pending={...msg(1),direction:'outbound',deliveryStatus:'unknown'};
    h.setPage([pending,msg(2)]);
    h.window.document.querySelector('.omni-conv-item[data-id="1"]').click();
    await h.flush();
    const refresh = () => h.app.loadMessages(1,{refresh:true});
    const field=h.host.querySelector('[data-delivery-review-form] textarea');
    field.closest('details').open=true;
    field.value='draft'; field.focus();
    const n=h.calls.length;
    await refresh();
    assert.equal(h.calls.length,n);
    assert.equal(field.value,'draft');
    field.blur();
    h.setPage([pending,{...msg(2),content:'<em>changed</em>',meta:{attachmentError:'unavailable'}}]);
    await refresh();
    assert.equal(field.isConnected,true);
    assert.match(h.host.textContent,/<em>changed<\/em>.*unavailable/);
    assert.equal(h.host.querySelector('em'),null);
    h.setPage([{...pending,deliveryStatus:'later_failed'},msg(2)]);
    await refresh();
    assert.match(h.host.firstElementChild.textContent,/Не доставлено/);
    h.setPage([msg(2),{...msg(1),createdAt:msg(3).createdAt}]);
    await refresh();
    assert.match(h.host.firstElementChild.textContent,/Fixture 2/);
    h.setPage([msg(9)]);
    await refresh();
    assert.equal(h.host.children.length,1);
    assert.match(h.host.textContent,/Fixture 9/);
});
