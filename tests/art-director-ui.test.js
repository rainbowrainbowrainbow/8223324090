'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

async function harness(t) {
    const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
    const { window: w } = new JSDOM(read('art-director.html'), { runScripts: 'outside-only' });
    t.after(() => w.close());
    await new Promise(resolve => w.document.addEventListener('DOMContentLoaded', resolve, { once: true }));
    w.eval(read('js/art-director-page.js'));
    return w;
}

test('pipeline ignores late success or error, paginates with filters and shows rejection reasons', async t => {
    const w = await harness(t);
    const filter = w.document.getElementById('pipelineCategoryFilter');
    const kanban = w.document.getElementById('pipelineKanban');
    for (const stale of [{ success: true, total: 0, items: [] }, { success: false, error: 'late' }]) {
        const pending = Promise.withResolvers();
        w.apiGet = url => url.includes('category=poster') ? pending.promise : {
            success: true, total: 51, items: [{ id: 1, title: 'Social', status: 'rejected', review_comment: 'Retouch' }]
        };
        filter.value = 'poster';
        const earlier = w.loadPipeline();
        filter.value = 'social';
        await w.loadPipeline();
        pending.resolve(stale);
        await earlier;
        assert.match(kanban.textContent, /Retouch/);
        assert.equal(w.document.getElementById('pipelineNext').disabled, false);
        let request;
        w.apiGet = url => {
            request = url;
            return { success: true, total: 51, items: [{ id: 51, status: 'draft', title: 'Last' }] };
        };
        await w.loadPipeline(50);
        assert.match(request, /category=social/);
        assert.match(request, /offset=50/);
        assert.match(kanban.textContent, /Last/);
        assert.equal(w.document.getElementById('pipelineNext').disabled, true);
    }
});

test('cold recent item opens by id and edit only submits changed controls', async t => {
    const w = await harness(t);
    const item = { id: 201, title: 'Recent', status: 'draft', priority: 'normal', category: 'poster',
        template_id: 7, template_name: 'Old', field_values: { internal: 'keep' }, notes: 'Some notes' };
    const requests = [];
    w.apiGet = url => {
        requests.push(url);
        return url.endsWith('/history') ? { success: true, history: [] } : { success: true, item };
    };
    const trigger = w.document.getElementById('btnCreateContent');
    w.openModal = (modal, source) => {
        assert.equal(source, trigger);
        modal.classList.remove('hidden');
    };
    await w.openContentDetail(item.id, trigger);
    assert.deepEqual(requests, ['/content/201', '/content/201/history']);
    assert.equal(w.document.getElementById('detailModalTitle').textContent, item.title);

    w.openEditContent(item.id, item);
    const title = w.document.getElementById('contentTitle');
    const event = { preventDefault() {}, currentTarget: w.document.getElementById('contentForm') };
    const puts = [];
    w.apiPut = (url, data) => {
        puts.push({ url, data });
        return { success: false, error: 'retry' };
    };
    w.showNotification = () => {};
    title.value = '   ';
    await w.handleContentSubmit(event);
    assert.equal(puts.length, 0);
    assert.equal(title.getAttribute('aria-invalid'), 'true');
    title.value = 'New';
    await w.handleContentSubmit(event);
    assert.equal(puts[0].url, '/content/201');
    assert.deepEqual({ ...puts[0].data }, { title: 'New' });
    assert.equal(title.value, 'New');
    w.document.getElementById('contentNotes').value = '';
    w.document.getElementById('contentTemplate').value = '';
    await w.handleContentSubmit(event);
    assert.deepEqual(JSON.parse(JSON.stringify(puts[1].data)), { title: 'New', notes: null, template_id: null, field_values: {} });
});
