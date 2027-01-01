'use strict';

// Company card (docs/specs/company-card.md): one settings record feeds every page, print and message.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const express = require('express');
const { JSDOM } = require('jsdom');
const card = require('../services/companyCard');
const FIRST = require('../config/firstCompanyTexts');
const { businessContextCatalog } = require('../services/businessContext');
const { buildBanquetSummary } = require('../services/banquetSummary');
const { setSeparateCopy } = require('../services/separateCopy');
const { companyPageData } = require('../services/companyPage');
const { renderPublicCatalogPages } = require('../services/publicCatalogPage');
const { createVersionedHtml, renderVersionedHtml } = require('../middleware/versionedHtml');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const PAGES = fs.readdirSync(ROOT).filter(name => name.endsWith('.html'));
const PNG = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a00', 'hex').toString('base64')}`;
// Any letter case, and «_» or «-» where a hashtag or an address has no space. «\b» does not know Cyrillic letters.
const FIRST_COMPANY = /закревськ|zakrevsk|(?<!\p{L})парк(?!\p{L})|w841e2emn0|nattussi|753.?553|75.35.53|EGen_Park|banquet-logo|logo_element/iu;
// The plain word also names a kind of business here, or belongs to the cash desk: listed in docs/specs/company-card.md.
const WORD_STAYS = new Set(['cashier-payments.html', 'index.html', 'reports.html']);
const firstCompanyIn = (name, html) => FIRST_COMPANY.exec(WORD_STAYS.has(name) ? html.replace(/(?<![\p{L}])парк(?![\p{L}_ ]*закревськ)(?!\p{L})/giu, '') : html)?.[0];
const OTHER = { name: 'Агенція <Веселка>', address: 'вул. Прикладна 1', phone: '000 111', website: 'veselka.example', email: 'a@veselka.example', clarityId: 'abc123xyz' };

function settings(initial = {}) {
    const rows = new Map(Object.entries(initial));
    return {
        rows,
        async query(sql, params) {
            if (/^SELECT key, value/.test(sql)) {
                return { rows: params[0].filter(key => rows.has(key)).map(key => ({ key, value: rows.get(key) })) };
            }
            if (/^SELECT value/.test(sql)) return { rows: rows.has(params[0]) ? [{ value: rows.get(params[0]) }] : [] };
            assert.match(sql, /^INSERT INTO settings/);
            for (let i = 0; i < params.length; i += 2) rows.set(params[i], params[i + 1]);
            return { rows: [] };
        }
    };
}

test.beforeEach(() => card.loadCompanyCard(settings()));

const venue = () => buildBanquetSummary({ mainBooking: { id: 'BK-1', date: '2026-12-30', time: '12:00', status: 'confirmed' }, businessContext: 'event_genix' }).venue;
const catalogPages = () => renderPublicCatalogPages([{ page_number: 0, title: 'Т' }, { page_number: 1, title: 'П' }]);
function inviteConfig() {
    const root = { CrmCompany: companyPageData() };
    vm.runInNewContext(read('js/invite-config.js'), { window: root });
    return JSON.parse(JSON.stringify(root.InviteConfig));
}

test('without a saved card everything keeps the present wording', () => {
    const [park] = businessContextCatalog();
    assert.deepEqual([park.label, park.shortLabel], ['Парк Закревського', 'Парк']);
    assert.deepEqual(venue(), {
        name: 'Розважальний центр "Парк Закревського Періоду"', addressLine1: 'м.Київ вул. Закревського 61/2',
        addressLine2: 'ТРЦ "Закревський", 3й поверх', phone: '0 800 753 553'
    });
    assert.match(catalogPages(), /<p>📞 0800 75 35 53<\/p><p>📍 вул\. Закревського 61\/2, Київ<\/p>/);
    assert.match(catalogPages(), /<span>📍 Парк Закревського · Київ<\/span><span>📞 0800 75 35 53<\/span>/);
    const invite = inviteConfig();
    assert.equal(invite.shareTitle, 'Парк Закревського Періоду');
    assert.deepEqual(invite.location.rows.map(row => row.value), ['вул. Закревського 61/2, 3 поверх', 'м. Лісова / м. Чернігівська']);
    assert.equal(invite.location.mapUrl, 'https://maps.google.com/?q=вул.+Закревського+61/2+Київ');
    assert.deepEqual(invite.contact.rows.map(row => row.value), ["Зв'яжіться з нами"]);
    const pages = PAGES.map(name => renderVersionedHtml(read(name)));
    assert.equal(pages.filter(html => html.includes('"clarity","script","w841e2emn0"')).length, 35);
    assert.match(renderVersionedHtml(read('terms-of-service.html')), /«Парк Розваг» \/ «Парк Закревського Періоду»/);
});

test('an older catalog record still changes only the auto catalogs', async () => {
    const db = settings({ [card.COMPANY_KEY]: JSON.stringify({ name: 'Інша назва', address: '', phone: '1' }) });
    await card.loadCompanyCard(db);
    assert.equal(card.companyCardSaved(), false);
    assert.equal(card.companyTexts().name, FIRST.CARD.name);
    assert.deepEqual(await card.readCatalogCompany(db), { name: 'Інша назва', address: '', phone: '1' });
    const form = await card.readCompanyCardForm(db);
    assert.deepEqual([form.name, form.phone, form.saved], ['Інша назва', '1', false], 'the form starts from what is printed');
});

test('another company sees nothing of the first one on pages, prints and messages', async () => {
    const db = settings();
    await card.saveCompanyCard(db, { ...OTHER, logo: PNG });
    for (const name of PAGES) {
        const html = renderVersionedHtml(read(name));
        assert.equal(firstCompanyIn(name, html), undefined, name);
        assert.doesNotMatch(html, /<!-- company:/, name);
    }
    assert.doesNotMatch(JSON.stringify([businessContextCatalog(), venue(), catalogPages(), inviteConfig(), card.companyTexts()]), FIRST_COMPANY);
    assert.match(catalogPages(), /Агенція &lt;Веселка&gt;/);
    assert.deepEqual(inviteConfig().contact.rows.map(row => row.value), ['000 111', 'https://veselka.example']);

    const dom = new JSDOM(renderVersionedHtml(read('programs.html')).replace(/<script[^>]+src=[^>]+><\/script>/g, ''));
    assert.equal(dom.window.document.getElementById('productsPageTitle').textContent, 'Продукти «Агенція <Веселка>»');
    const [, json] = /window\.CrmCompany=(.*?);<\/script>/.exec(renderVersionedHtml(read('designs.html')));
    assert.ok(!json.includes('<'), 'the card cannot close the script');
    assert.equal(JSON.parse(json).logoSrc, PNG);
    assert.ok(!renderVersionedHtml(read('index.html')).includes(PNG), 'only printed pages carry the sign');
});

test('empty fields are left out and Clarity needs an own code', async () => {
    await card.loadCompanyCard(settings({ [card.COMPANY_KEY]: card.newCompanyCardValue('  Свято   Поруч ') }));
    assert.equal(card.companyCardSaved(), true);
    assert.equal(card.companyTexts().name, 'Свято Поруч');
    for (const name of PAGES) {
        const html = renderVersionedHtml(read(name));
        assert.ok(!html.includes('clarity.ms'), name);
        assert.equal(firstCompanyIn(name, html), undefined, name);
    }
    assert.doesNotMatch(catalogPages(), /📞/);
    assert.deepEqual(inviteConfig().location.rows, []);
    assert.equal(inviteConfig().location.mapUrl, '');
    assert.equal(companyPageData(true).logo, 'none');
    assert.equal(companyPageData().seasonArt, false, 'the pictures carry the sign of the first business');
});

test('a changed phone changes only the wording made of the phone', async () => {
    const db = settings();
    const { logo, logoData, saved, ...form } = await card.readCompanyCardForm(db);
    await card.saveCompanyCard(db, form);
    assert.equal(venue().phone, '0 800 753 553', 'saving the same data changes nothing');
    assert.equal(companyPageData(true).logo, 'first');
    await card.saveCompanyCard(db, { ...form, phone: '000' });
    assert.deepEqual([venue().name, venue().phone], ['Розважальний центр "Парк Закревського Періоду"', '000']);
});

test('the form rejects bad values, keeps the sign unless told and the catalog panel keeps the rest', async () => {
    const db = settings();
    for (const bad of [undefined, {}, { ...OTHER, name: ' ' }, { ...OTHER, name: 'А'.repeat(61) }, { ...OTHER, phone: 5 },
        { ...OTHER, website: 'javascript:alert(1)' }, { ...OTHER, website: 'ftp://a.example' }, { ...OTHER, email: 'a@b' },
        { ...OTHER, clarityId: 'x");alert(1);("' }, { ...OTHER, logo: 'data:image/svg+xml;base64,PHN2Zz4=' },
        { ...OTHER, logo: PNG.replace('png', 'jpeg') }, { ...OTHER, logo: 7 }]) {
        await assert.rejects(card.saveCompanyCard(db, bad), { statusCode: 400 });
    }
    assert.equal(db.rows.size, 0);

    assert.equal((await card.saveCompanyCard(db, { ...OTHER, logo: PNG })).logoData, PNG);
    assert.equal((await card.saveCompanyCard(db, OTHER)).logoData, PNG);
    await card.saveCatalogCompany(db, { name: 'Нова', address: '', phone: '2' });
    assert.deepEqual([card.companyTexts().name, card.companyCard().clarityId, card.companyCard().logo], ['Нова', 'abc123xyz', 'custom']);
    assert.equal((await card.saveCompanyCard(db, { ...OTHER, logo: '' })).logo, 'none');
    assert.equal(card.companyLogoBytes(), null);
});

test('a page already served is rendered again after the card changes', async t => {
    const app = express();
    app.use(createVersionedHtml().serveVersionedHtml(ROOT));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    const get = async () => (await fetch(`http://127.0.0.1:${server.address().port}/warehouse.html`)).text();
    assert.match(await get(), /<option value="park">Парк Закревського<\/option>/);
    await card.saveCompanyCard(settings(), OTHER);
    assert.match(await get(), /<option value="park">Агенція &lt;Веселка&gt;<\/option>/);
});

test('company data lives only in the settings and in one server file', () => {
    // Named in docs/specs/company-card.md: chat is the next step, the rest needs the owner's approval.
    const later = new Set(['js/chat-page.js', 'js/graduation.js', 'routes/graduation.js', 'services/graduationDiplomas.js', 'services/graduationBusinessReadiness.js', 'routes/finance.js']);
    const files = [...PAGES, ...['js', 'js/components', 'services', 'routes', 'lib', 'middleware'].flatMap(dir =>
        fs.readdirSync(path.join(ROOT, dir)).filter(name => name.endsWith('.js')).map(name => `${dir}/${name}`)), 'server.js'];
    // Some files write Cyrillic as \\uXXXX.
    const decoded = file => read(file).replace(/\\u([0-9a-f]{4})/gi, (_match, code) => String.fromCharCode(parseInt(code, 16)));
    const found = files.filter(file => !later.has(file)
        && (decoded(file).includes('Таймлайн ПАРК') || /закревськ|zakrevskogo|Бізнес: Парк|\|\| 'Парк'|w841e2emn0|nattussi|0800 75 35 53|EGen_Park/iu.test(decoded(file))));
    assert.deepEqual(found, []);
    const readers = files.filter(file => read(file).includes('firstCompanyTexts'));
    assert.deepEqual(readers, ['services/companyCard.js']);
});

test('only holders of the settings right manage the card', () => {
    const routes = read('routes/settings.js');
    assert.match(routes, /'\/settings\/company-card',[\s\S]{0,120}requireParkSettings\);/);
    assert.match(routes, /router\.get\('\/settings\/company-card', requireSettingsManagement,/);
    assert.match(routes, /router\.put\('\/settings\/company-card', requireSettingsManagement,/);
});

test('a saved card moves the catalog panel to holders of the settings right (docs/access-decisions/ACCESS-2026-12-29-company-card.md)', async t => {
    const db = settings();
    const ids = ['../db', '../middleware/auth', '../services/legacyBusinessSurface', '../routes/catalogs'].map(id => require.resolve(id));
    const auth = require('../middleware/auth');
    const saved = ids.map(id => require.cache[id]);
    const mock = (id, exports) => { require.cache[id] = { id, filename: id, loaded: true, exports }; };
    mock(ids[0], { pool: { query: (sql, params) => (/settings/.test(sql) ? db.query(sql, params) : { rows: [] }) } });
    mock(ids[1], { ...auth, authenticateToken: (req, _res, next) => { req.user = { id: 1, username: 'u', role: req.headers['x-role'] }; next(); } });
    mock(ids[2], { requireLegacyBusinessSurface: () => (_req, _res, next) => next() });
    delete require.cache[ids[3]];
    const app = express();
    app.use(express.json());
    app.use('/api/catalogs', require('../routes/catalogs'));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(async () => {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        ids.forEach((id, index) => { if (saved[index]) require.cache[id] = saved[index]; else delete require.cache[id]; });
    });
    const call = async (role, name) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/catalogs/auto/${name ? 'company' : 'menu'}`, {
            method: name ? 'PUT' : 'GET', headers: { 'x-role': role, 'content-type': 'application/json' }, body: name && JSON.stringify({ name })
        });
        return { status: response.status, ...await response.json() };
    };
    const view = async role => { const { canEditCompany, companyInSettings } = await call(role); return [canEditCompany, companyInSettings]; };

    assert.equal((await call('admin', 'Перша')).status, 200, 'as before while no card is saved');
    assert.deepEqual([await view('admin'), await view('viewer')], [[true, false], [false, false]]);

    await card.saveCompanyCard(db, OTHER);
    const refused = await call('admin', 'Друга');
    assert.deepEqual([refused.status, refused.code], [403, 'company_in_settings']);
    assert.deepEqual([await view('admin'), await view('director'), await view('viewer')], [[false, true], [true, false], [false, false]]);
    assert.equal((await call('director', 'Третя')).status, 200);
    assert.equal(card.companyTexts().name, 'Третя');
});

// A buyer's separate copy (services/separateCopy.js) also loses what the first owner's other businesses need.
const FIRST_OWNER = /Майстерн|(?<!\p{L})дар(?!\p{L})|СШ-|Женя|Анлі|Олександра|eventgenix\.app/iu;
const visible = html => html.replace(/<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script>/g, '');

test('pages of a separate copy carry nothing of the first owner, ordinary pages keep everything', t => {
    const ordinary = PAGES.map(name => renderVersionedHtml(read(name)));
    assert.match(ordinary[PAGES.indexOf('reports.html')], /<option value="СШ-Парк">СШ-Парк<\/option>/);
    assert.match(ordinary[PAGES.indexOf('index.html')], /data-timeline-preset="dar"/);
    assert.match(ordinary[PAGES.indexOf('index.html')], /placeholder="Женя&#10;Анлі&#10;Маша&#10;\.\.\."/);
    assert.match(ordinary[PAGES.indexOf('install.html')], /<body class="install-body">[\s\S]*>https:\/\/eventgenix\.app\/install</);
    assert.equal(companyPageData().separateCopy, undefined);

    t.after(() => setSeparateCopy(false));
    setSeparateCopy(true);
    assert.equal(companyPageData().separateCopy, true);
    for (const name of PAGES) {
        const html = renderVersionedHtml(read(name));
        assert.doesNotMatch(html, /<!-- company:/, name);
        assert.equal(FIRST_OWNER.exec(visible(html))?.[0], undefined, name);
    }
    assert.match(renderVersionedHtml(read('install.html')), /<body class="install-body" data-separate-copy>/);
    assert.deepEqual(businessContextCatalog().map(item => item.key), ['event_genix']);
    setSeparateCopy(false);
    assert.equal(businessContextCatalog().length, 4);
});

test('a separate copy never falls back to the first company\'s programmes, people or address', () => {
    const load = company => {
        const document = { body: { classList: { toggle() {} } }, documentElement: { setAttribute() {}, classList: { add() {}, toggle() {} }, style: {} }, addEventListener() {}, querySelector: () => null, getElementById: () => null };
        const window = { CrmCompany: company, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
        const context = vm.createContext({ window, document, localStorage: { getItem: () => null, setItem() {} }, console, setTimeout, clearTimeout });
        vm.runInContext(`${read('js/config.js')}
            ;globalThis.result = { programs: PROGRAMS.length, costumes: BOOKING_COSTUME_FALLBACK_OPTIONS.length,
                failed: emptyCatalogText(PROGRAMS), empty: emptyCatalogText([]), some: emptyCatalogText([{}]) };`, context);
        return JSON.parse(JSON.stringify(context.result));
    };
    const first = load({});
    assert.ok(first.programs > 30 && first.costumes > 20);
    assert.deepEqual([first.failed, first.empty, first.some], ['', '', '']);
    const copy = load({ separateCopy: true });
    assert.deepEqual([copy.programs, copy.costumes, copy.some], [0, 0, '']);
    assert.match(copy.failed, /не завантажилися/);
    assert.match(copy.empty, /Програм ще немає/);

    const install = require('../js/install');
    const location = { origin: 'https://crm.example' };
    assert.equal(install.installUrl({ hasAttribute: () => true }, location), 'https://crm.example/install');
    assert.equal(install.installUrl({ hasAttribute: () => false }, location), 'https://eventgenix.app/install');
});

test('the install code and the sales site follow the copy', async t => {
    const { separateCopyPages } = require('../middleware/separateCopyPages');
    const app = express();
    app.use(separateCopyPages, (_req, res) => res.send('first company'));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => { setSeparateCopy(false); server.close(); });
    await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = path => fetch(base + path, { redirect: 'manual' });
    assert.equal(await (await get('/images/install-qr.svg')).text(), 'first company');
    assert.equal(await (await get('/landing/')).text(), 'first company');
    setSeparateCopy(true);
    const code = await get('/images/install-qr.svg');
    assert.equal(code.headers.get('cache-control'), 'no-store');
    assert.equal(await code.text(), await require('qrcode').toString(`${base}/install`, { type: 'svg', margin: 4, errorCorrectionLevel: 'M' }));
    const landing = await get('/landing/');
    assert.deepEqual([landing.status, landing.headers.get('location')], [302, '/']);
    assert.equal(await (await get('/landing-x')).text(), 'first company');
    for (const path of ['/changelog', '/changelog/entries', '/changelog/markdown', '/maysternya-doli']) {
        const page = await get(path);
        assert.deepEqual([page.status, page.headers.get('location')], [302, '/'], path);
    }
    assert.equal(await (await get('/robots.txt')).text(), 'User-agent: *\nDisallow: /\n');
    assert.equal((await get('/sitemap.xml')).status, 404);
    setSeparateCopy(false);
    for (const path of ['/changelog', '/changelog/markdown', '/maysternya-doli', '/robots.txt', '/sitemap.xml']) {
        assert.equal(await (await get(path)).text(), 'first company', path);
    }
    const server_js = read('server.js');
    assert.ok(server_js.indexOf('separateCopyPages)') < server_js.indexOf('createChangelogRouter()'), 'the copy answers before the changelog');
});

test('account screens and Telegram settings of a separate copy do not name the first businesses', async t => {
    t.after(() => setSeparateCopy(false));
    const { ACTION_PERMISSION_BY_KEY, getPublicPagePermissionMetadata } = require('../config/permissionRegistry');
    const { buildAccessCatalog, installedPages, publicActionLabel } = require('../services/accessExplain');
    const { listCompanyGroups } = require('../services/outgoingCompany');
    const pages = () => installedPages(getPublicPagePermissionMetadata());
    const labels = () => Object.values(ACTION_PERMISSION_BY_KEY).map(publicActionLabel);
    assert.deepEqual(labels(), Object.values(ACTION_PERMISSION_BY_KEY).map(action => action.label), 'the first business keeps its labels');
    assert.deepEqual(pages(), getPublicPagePermissionMetadata());
    setSeparateCopy(true);
    for (const shown of [labels(), pages(), buildAccessCatalog()]) {
        assert.doesNotMatch(JSON.stringify(shown), /(?<!\p{L})ПАРК(?!\p{L})|МД|Майстерн|maysternya/u);
    }
    assert.deepEqual(await listCompanyGroups(), [], 'one company has no groups of other companies');
    assert.doesNotMatch(read('routes/users.js'), /(?<!installedPages\()getPublicPagePermissionMetadata\(|label: action\.label/);
});

test('search, the access list and the assistant of a separate copy do not know the other business', t => {
    t.after(() => setSeparateCopy(false));
    const { buildAccessCatalog } = require('../services/accessExplain');
    const ids = () => buildAccessCatalog().items.map(item => item.id);
    const ordinary = ids();
    assert.ok(ordinary.includes('page:/maysternya-doli'));
    setSeparateCopy(true);
    assert.deepEqual(ids(), ordinary.filter(id => id !== 'page:/maysternya-doli'));
    assert.doesNotMatch(JSON.stringify(buildAccessCatalog()), /maysternya|МД/);

    const registry = require('../js/crm-feature-registry');
    const found = options => registry.searchCrmFeatures('майстерня долі', options).map(item => item.id);
    assert.ok(found().includes('timeline.maysternya_doli'));
    assert.ok(!found({ exclude: ['timeline.maysternya_doli'] }).includes('timeline.maysternya_doli'));

    const index = company => {
        const window = { CrmCompany: company, CrmFeatureRegistry: registry, addEventListener() {} };
        const document = { addEventListener() {}, getElementById: () => null, querySelector: () => null, readyState: 'loading' };
        const context = vm.createContext({ window, document, console, URL, setTimeout, clearTimeout, localStorage: { getItem: () => null }, location: { href: 'http://x/', origin: 'http://x', pathname: '/' } });
        vm.runInContext(`${read('js/search.js')}
            ;globalThis.canAccessSearchNavItem = () => true;
            globalThis.result = getNavigationIndex().map(item => item.href).join(' ');`, context);
        return context.result;
    };
    assert.match(index({}), /maysternya-doli/);
    assert.doesNotMatch(index({ separateCopy: true }), /maysternya-doli/);

    const markup = company => {
        const window = { CrmCompany: company, escapeHtml: String, addEventListener() {} };
        const context = vm.createContext({ window, document: { addEventListener() {} }, console });
        vm.runInContext(read('js/task-inspection.js'), context);
        return Object.values(window).find(value => value?.composerMarkup).composerMarkup();
    };
    assert.match(markup({}), /data-inspection-pilot-label/);
    assert.doesNotMatch(markup({ separateCopy: true }), /pilot|Серг/);
});
