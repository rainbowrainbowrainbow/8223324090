const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'js', 'designs-page.js'), 'utf8');

function extractFunction(name) {
    const functionStart = SOURCE.indexOf(`function ${name}`);
    const asyncStart = SOURCE.indexOf(`async function ${name}`);
    const starts = [functionStart, asyncStart].filter(index => index >= 0);
    assert.ok(starts.length > 0, `${name} must exist`);
    const start = Math.min(...starts);
    let bodyStart = -1;
    let parenDepth = 0;
    for (let index = start; index < SOURCE.length; index += 1) {
        const char = SOURCE[index];
        if (char === '(') parenDepth += 1;
        else if (char === ')') parenDepth -= 1;
        else if (char === '{' && parenDepth === 0) {
            bodyStart = index;
            break;
        }
    }
    assert.ok(bodyStart >= 0, `${name} must have a body`);
    let depth = 0;
    for (let index = bodyStart; index < SOURCE.length; index += 1) {
        const char = SOURCE[index];
        if (char === '{') depth += 1;
        if (char === '}') depth -= 1;
        if (depth === 0) return SOURCE.slice(start, index + 1);
    }
    throw new Error(`Could not extract ${name}`);
}

function createHarness(fetchImpl = async () => new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 })) {
    const dom = new JSDOM(`<!doctype html><html><body>
        <input id="searchInput">
        <select id="collectionFilter"><option value=""></option></select>
        <button id="pinFilter"></button>
        <div id="tagChips"></div>
        <section id="designGuideEntry" class="design-guide-entry hidden"></section>
        <div id="designGrid"></div>
        <span id="countDesigns"></span>
        <div id="loadMore"></div>
        <div id="lightbox" aria-hidden="true">
            <button class="lightbox-close"></button>
            <img id="lightboxImg" hidden>
            <iframe id="lightboxPdf" hidden></iframe>
            <div id="lightboxError" hidden></div>
            <button id="lightboxDownload" hidden></button>
            <div id="lightboxInfo"></div>
        </div>
    </body></html>`, { url: 'https://crm.test/designs', runScripts: 'outside-only' });
    const calls = [];
    let objectUrlCounter = 0;
    const context = vm.createContext({
        ...dom.window,
        window: dom.window,
        document: dom.window.document,
        localStorage: {
            getItem: key => {
                if (key === 'pzp_token') return 'test-token';
                if (key === 'pzp_crm_business_context') return 'dar';
                return null;
            },
            removeItem: () => {}
        },
        fetch: async (url, options) => {
            calls.push({ url: String(url), options: options || {} });
            return fetchImpl(url, options || {});
        },
        Response,
        Blob,
        URLSearchParams,
        Number,
        setTimeout,
        console
    });
    context.URL = {
        createObjectURL: () => `blob:test-${++objectUrlCounter}`,
        revokeObjectURL: () => {}
    };
    context.finishBlobDownload = (blob, filename) => {
        calls.push({ type: 'download', blob, filename });
    };
    context.showNotification = (message, type) => {
        calls.push({ type: 'notification', message, tone: type });
    };
    vm.runInContext(`
        const API = '/api/designs';
        let designs = [];
        let allTags = [];
        let totalDesigns = 0;
        let currentOffset = 0;
        const PAGE_SIZE = 50;
        let activeTagFilter = null;
        let activePinFilter = false;
        let designLoadSequence = 0;
        let activeLightboxObjectUrl = null;
        let lastLightboxTrigger = null;
        let lightboxRequestSequence = 0;
        const designThumbnailUrls = new Map();
        ${[
            'activeDesignBusinessContext',
            'isDesignApiUrl',
            'designApiUrl',
            'designApiHeaders',
            'authHeaders',
            'apiFetch',
            'syncDesignGuideEntry',
            'loadDesigns',
            'renderDesignLoading',
            'renderDesignError',
            'renderDesignGrid',
            'esc',
            'designFileKind',
            'designImagePlaceholderDataUrl',
            'designCardPreviewContent',
            'setupDesignGridActions',
            'designDownloadUrl',
            'designFilenameFromDisposition',
            'fetchDesignBlob',
            'reconcileDesignThumbnailUrls',
            'hydrateDesignThumbnails',
            'downloadDesign',
            'clearLightboxPreview',
            'setLightboxError',
            'openLightbox',
            'renderTagChips',
            'filterByTag'
        ].map(extractFunction).join('\n')}
        window.__setDesigns = value => { designs = value; };
        window.__setTags = value => { allTags = value; };
        window.__getState = () => ({ designs, allTags, activeTagFilter, totalDesigns, currentOffset });
    `, context, { filename: 'js/designs-page.js' });
    return { dom, context, calls };
}

test('Design calendar discards late responses and clears details on month changes', async () => {
    const requests = [];
    const { dom, context } = createHarness(() => new Promise(resolve => requests.push(resolve)));
    const doc = dom.window.document;
    doc.body.insertAdjacentHTML('beforeend', `
        <button id="calPrev"></button><button id="calNext"></button><button id="calToday"></button>
        <div id="calTitle"></div><div id="calendarGrid"></div><div id="calDetail">previous</div>`);
    vm.runInContext(`
        let calendarDate = new Date(2099, 0, 31);
        let calendarData = {};
        let calendarLoadSequence = 0;
        ${['setupCalendarNav', 'renderCalendar', 'showCalendarDetail'].map(extractFunction).join('\n')}
        setupCalendarNav();
    `, context);

    const old = context.renderCalendar();
    const detail = doc.getElementById('calDetail');
    assert.equal(detail.style.display, 'none');
    assert.equal(detail.textContent, '');
    doc.getElementById('calNext').click();
    assert.equal(doc.getElementById('calTitle').textContent, 'Лютий 2099');
    const grid = doc.getElementById('calendarGrid');
    requests[1](Response.json({ '2099-02-15': [{ id: 1, title: 'February', mimeType: 'application/pdf' }] }));
    await new Promise(resolve => setImmediate(resolve));
    context.showCalendarDetail('2099-02-15');
    assert.match(detail.textContent, /February/);
    requests[0](Response.json({}));
    await old;
    assert.match(detail.textContent, /February/);
    assert.ok(grid.querySelector('[onclick*="2099-02-15"]'));
    assert.equal(grid.querySelector('[onclick*="2099-01-15"]'), null);
    const failed = context.renderCalendar();
    requests[2](new Response('', { status: 503 }));
    await failed;
    assert.ok(grid.querySelector('[role="alert"] button'));
    assert.equal(detail.textContent, '');
    assert.equal(grid.querySelector('.calendar-day'), null);
});

test('Price summary and source badges count exactly the same active catalog cards', async () => {
    let products;
    const { context, dom } = createHarness(async () => Response.json(products));
    const content = dom.window.document.createElement('div');
    content.id = 'priceContent';
    dom.window.document.body.append(content);
    context.formatPrice = String;
    vm.runInContext(`
        const PRODUCTS_API = '/api/products';
        ${SOURCE.slice(SOURCE.indexOf('const PRICE_CATEGORY_ORDER'), SOURCE.indexOf('function setupCalendarNav'))}
    `, context);
    const linked = { priceSource: 'price_rules', priceCode: 'QA', category: 'menu', price: 0 };
    for (const [rows, count, expected] of [
        [[], 0, 0],
        [[linked], 1, 1],
        [[linked, { ...linked, isActive: false }, { ...linked, category: 'other', priceSource: 'booked' }], 2, 1],
        [[{ ...linked, priceCode: null }, { ...linked, isActive: false }], 1, 0]
    ]) {
        products = rows;
        await context.loadPriceList();
        assert.equal(content.querySelectorAll('.price-item-card').length, count);
        assert.equal(content.querySelectorAll('.is-linked').length, expected);
        assert.equal(content.querySelectorAll('.is-legacy').length, count - expected);
        assert.ok(content.querySelector('.price-sheet-summary em').textContent.startsWith(`${expected}/${count} `));
        assert.deepEqual([...content.querySelectorAll('.price-source-metrics b')].map(el => Number(el.textContent)),
            [expected, count - expected]);
    }
});

test('Design Board list shows a recoverable error instead of throwing on failed payloads', async () => {
    const { dom, context } = createHarness(async () => new Response(JSON.stringify({ error: 'boom' }), { status: 500 }));
    await context.loadDesigns();
    const alert = dom.window.document.querySelector('[role="alert"]');
    assert.ok(alert);
    assert.match(alert.textContent, /Не вдалося завантажити дизайни/);
    assert.ok(dom.window.document.querySelector('[data-design-retry]'));
});

test('Design Board renders cards and tag chips without inline data handlers', () => {
    const { dom, context } = createHarness();
    context.window.__setTags([{ tag: "O'Hara <b>", count: 2 }]);
    context.renderTagChips();
    const chip = dom.window.document.querySelector('.tag-chip');
    assert.equal(chip.getAttribute('onclick'), null);
    assert.equal(chip.textContent.trim(), "#O'Hara <b> 2");

    context.window.__setDesigns([{
        id: 42,
        title: '<Sale>',
        originalName: 'sale.png',
        filename: 'sale.png',
        mimeType: 'image/png',
        fileSize: 2048,
        createdAt: '2026-09-12T10:00:00.000Z',
        tags: ['x<script>'],
        isPinned: false
    }]);
    context.renderDesignGrid();
    assert.ok(dom.window.document.querySelector('[data-design-preview="42"]'));
    assert.equal(dom.window.document.querySelector('[data-design-preview="42"]').getAttribute('onclick'), null);
    assert.equal(dom.window.document.querySelector('[data-design-download="42"]').getAttribute('onclick'), null);
    assert.match(dom.window.document.querySelector('.design-card-tags').textContent, /#x<script>/);
    assert.doesNotMatch(dom.window.document.body.innerHTML, /\/uploads\/designs/);
    assert.doesNotMatch(dom.window.document.body.innerHTML, /favicon-512/);

    context.window.__setDesigns([{
        id: 43,
        title: 'Guide PDF',
        originalName: 'guide.pdf',
        filename: 'guide.pdf',
        mimeType: 'application/pdf',
        fileSize: 4096,
        createdAt: '2026-09-12T10:00:00.000Z',
        tags: [],
        isPinned: false
    }]);
    context.renderDesignGrid();
    assert.ok(dom.window.document.querySelector('.design-file-thumb-pdf'));
    assert.equal(dom.window.document.querySelector('.design-card-img'), null);
    assert.doesNotMatch(dom.window.document.body.innerHTML, /favicon-512/);
});


test('Design Board guidebook entry appears after authenticated Design Board bootstrap', () => {
    const { dom, context } = createHarness();
    const entry = dom.window.document.getElementById('designGuideEntry');
    assert.ok(entry.classList.contains('hidden'));

    context.AppState = { currentUser: { id: 48, role: 'senior_manager' } };
    context.syncDesignGuideEntry();
    assert.equal(entry.classList.contains('hidden'), false);

    context.AppState.currentUser = null;
    context.syncDesignGuideEntry();
    assert.equal(entry.classList.contains('hidden'), true);
});
test('Design Board API calls include active business context without touching non-design URLs', async () => {
    const { context, calls } = createHarness(async () => new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 }));
    await context.loadDesigns();
    assert.equal(calls[0].url, '/api/designs?limit=50&offset=0&businessContext=dar');
    assert.equal(calls[0].options.headers['x-business-context'], 'dar');
    assert.equal(context.designApiUrl('/api/catalogs/1/pages'), '/api/catalogs/1/pages');
    assert.equal(context.designApiUrl('/api/designs?businessContext=event_genix'), '/api/designs?businessContext=event_genix');
});

test('Design Board download uses the authenticated API response as a Blob', async () => {
    const { context, calls } = createHarness(async () => new Response(new Blob(['file'], { type: 'image/png' }), {
        status: 200,
        headers: { 'Content-Disposition': 'attachment; filename="poster.png"' }
    }));
    context.window.__setDesigns([{ id: 7, title: 'Poster', filename: 'poster.png', mimeType: 'image/png' }]);
    await context.downloadDesign(7);
    assert.equal(calls[0].url, '/api/designs/7/download?businessContext=dar');
    assert.equal(calls[0].options.headers.Authorization, 'Bearer test-token');
    assert.equal(calls[0].options.headers['x-business-context'], 'dar');
    assert.equal(calls.find(call => call.type === 'download')?.filename, 'poster.png');
});

test('Design Board lightbox previews PDF bytes and reports missing files honestly', async () => {
    const { dom, context } = createHarness(async () => new Response(new Blob(['%PDF'], { type: 'application/pdf' }), { status: 200 }));
    context.window.__setDesigns([{ id: 9, title: 'Guide', filename: 'guide.pdf', mimeType: 'application/pdf' }]);
    await context.openLightbox(9);
    assert.equal(dom.window.document.getElementById('lightbox').getAttribute('aria-hidden'), 'false');
    assert.equal(dom.window.document.getElementById('lightboxPdf').hidden, false);
    assert.equal(dom.window.document.getElementById('lightboxImg').hidden, true);
    assert.equal(dom.window.document.getElementById('lightboxDownload').hidden, false);

    const missing = createHarness(async () => new Response('missing', { status: 404 }));
    missing.context.window.__setDesigns([{ id: 10, title: 'Missing', filename: 'missing.jpg', mimeType: 'image/jpeg' }]);
    await missing.context.openLightbox(10);
    assert.equal(missing.dom.window.document.getElementById('lightboxError').hidden, false);
    assert.doesNotMatch(missing.dom.window.document.body.innerHTML, /favicon-512/);
});

test('a catalog picture address cannot leave its style or its attribute', () => {
    const { buildAutoPageHtml } = vm.runInNewContext(`
        const window = {}, PAGE_THEMES = { gold: {} }, _viewerCatalogType = 'graduation';
        ${['esc', 'cssUrl', 'catalogCompanyFooter', 'buildAutoPageHtml'].map(extractFunction).join('\n')}
        ({ buildAutoPageHtml });
    `);
    const render = page => new JSDOM(buildAutoPageHtml(page)).window.document;

    const plain = render({ page_number: 0, background_url: '/uploads/a b.jpg?x=1&y=2' }).querySelector('.cat-page-cover-bg');
    assert.equal(plain.getAttribute('style'), "background-image:url('/uploads/a%20b.jpg?x=1&y=2')");

    for (const address of ["x');position:fixed;inset:0;background:url('y", 'x"><img src=z onerror=alert(1)>', "x\\')"]) {
        const cover = render({ page_number: 0, background_url: address });
        assert.equal(cover.querySelectorAll('img').length, 0, address);
        assert.match(cover.querySelector('.cat-page-cover-bg').getAttribute('style'), /^background-image:url\('[^'"()\\\s]*'\)$/, address);
    }

    const hero = render({ page_number: 1, image_url: 'x" onload="alert(1)' }).querySelector('.cat-hero-img');
    assert.equal(hero.getAttribute('src'), 'x" onload="alert(1)');
    assert.equal(hero.hasAttribute('onload'), false);
});

test('catalog icons and numbers from the database are shown as text', () => {
    const { buildAutoPageHtml, renderPriceItem } = vm.runInNewContext(`
        const window = {}, PAGE_THEMES = { gold: {} }, _viewerCatalogType = 'graduation';
        const formatPrice = String, renderPriceSourceBadge = () => '', renderPriceReference = () => '';
        ${['esc', 'cssUrl', 'catalogCompanyFooter', 'buildAutoPageHtml', 'renderPriceItem'].map(extractFunction).join('\n')}
        ({ buildAutoPageHtml, renderPriceItem });
    `);
    const bad = '<img src=z onerror=alert(1)>';
    const render = html => new JSDOM(html).window.document;
    const texts = (root, selector) => [...root.querySelectorAll(selector)].map(node => node.textContent);

    const page = render(buildAutoPageHtml({
        page_number: 1, items: [{ icon: bad, name: 'a' }, { icon: '🎈', name: 'b' }, { name: 'c' }],
        details: { duration: bad, kids: 12, age: bad, price_note: bad }, price_label: bad
    }));
    assert.equal(page.querySelectorAll('img[src="z"]').length, 0);
    assert.deepEqual(texts(page, '.csvc-icon'), [bad, '🎈', '🎯']);
    assert.deepEqual(texts(page, '.cat-stat-val, .cat-price-val'), [bad, '12', bad, bad]);
    assert.equal(texts(page, '.cat-stat-lbl').at(-1), bad);

    const icon = product => texts(render(renderPriceItem(product)), '.price-item-icon')[0];
    assert.equal(icon({ name: 'a', price: 1, icon: bad }), bad);
    assert.equal(icon({ name: 'a', price: 1, icon: '🎈' }), '🎈');
    assert.equal(icon({ name: 'a', price: 1 }), '•');
});

test('A lost upload response keeps one key through reload, then permits another copy', async () => {
    const keys = [];
    const session = new Map();
    const file = new File(['bytes'], 'Тест файл.png');
    async function attempt() {
        const { context } = createHarness(async (url, options) => {
            keys.push(options.headers['Idempotency-Key']);
            if (keys.length === 1) throw new TypeError('Network error');
            return Response.json({ count: 1, items: [{ id: 1 }] });
        });
        Object.assign(context, {
            crypto: require('node:crypto').webcrypto, TextEncoder, FormData,
            sessionStorage: {
                getItem: key => session.get(key),
                setItem: (key, value) => session.set(key, value),
                removeItem: key => session.delete(key)
            }
        });
        vm.runInContext(`
            const pendingDesignUploads = new Map();
            let designUploading = false;
            ${extractFunction('designUploadReceipt')}
            ${extractFunction('uploadFiles')}
            loadDesigns = async () => {};
            function loadTags() {}
        `, context);
        await context.uploadFiles([file]);
    }
    await attempt();
    await attempt();
    await attempt();
    assert.equal(keys.length, 3);
    assert.ok(keys[0]);
    assert.equal(keys[0], keys[1]);
    assert.notEqual(keys[1], keys[2]);
});

test('Design deletion requires a confirmed response', async () => {
    for (const status of [403, 404, 409, 503, 200, 0]) {
        const { context } = createHarness(async () => {
            if (!status) throw new TypeError('Network error');
            return Response.json({ success: false }, { status });
        });
        const notices = [];
        context.showNotification = (text, type) => notices.push(type);
        context.confirmModal = async () => true;
        vm.runInContext(extractFunction('deleteDesign'), context);
        await context.deleteDesign(1);
        assert.deepEqual(notices, ['error']);
    }
});
