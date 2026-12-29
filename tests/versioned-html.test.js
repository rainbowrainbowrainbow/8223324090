'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const compression = require('compression');
const { cacheControl } = require('../middleware/security');
const { guestChatPage } = require('../middleware/guestChatPage');
const { APP_VERSION, VERSION_TOKEN, createVersionedHtml } = require('../middleware/versionedHtml');

const ROOT = path.join(__dirname, '..');
const PAGES = [...fs.readdirSync(ROOT).filter(name => name.endsWith('.html')), 'landing/index.html'];

function fixtureRoot(t, files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'versioned-html-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), text);
    }
    return root;
}

// The same order as server.js: compression, cache headers, version step, static files, routes.
async function serve(t, root, { version, routes = () => {} } = {}) {
    const app = express();
    const versionedHtml = createVersionedHtml({ version });
    versionedHtml.extendSendFile(app);
    app.use(compression());
    app.use(cacheControl);
    app.use(versionedHtml.serveVersionedHtml(root));
    app.use(express.static(root));
    routes(app);
    app.use((err, _req, res, _next) => res.status(err.status || 500).send(err.code || 'error'));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    const origin = `http://127.0.0.1:${server.address().port}`;
    return (url, options) => fetch(origin + url, options);
}

const asset = version => `<script src="js/a.js?v=${version}"></script>`;

test('every page of the project leaves the server with the release number, by file and by route', async t => {
    const get = await serve(t, ROOT, {
        routes: app => PAGES.forEach((page, index) =>
            app.get(`/route-${index}`, (_req, res) => res.sendFile(path.join(ROOT, page))))
    });
    let tags = 0;
    for (const [index, page] of PAGES.entries()) {
        for (const url of [`/${page}`, `/route-${index}`]) {
            const response = await get(url);
            const html = await response.text();
            assert.equal(response.status, 200, url);
            assert.match(response.headers.get('content-type'), /^text\/html; charset=utf-8$/i, url);
            assert.ok(!html.includes(VERSION_TOKEN), `${url} still has the token`);
            for (const [, version] of html.matchAll(/\?v=(\d+\.\d+\.\d+)/g)) {
                tags += 1;
                assert.equal(version, APP_VERSION, url);
            }
        }
    }
    assert.ok(tags > 1500, `only ${tags} versioned addresses were served`);
    assert.equal(await (await get('/')).text(), await (await get('/index.html')).text());
    assert.equal(await (await get('/landing/')).text(), await (await get('/landing/index.html')).text());
});

test('unusual addresses of a page cannot get around the version step', async t => {
    const root = fixtureRoot(t, { 'a.html': asset(VERSION_TOKEN), 'deep/index.html': asset(VERSION_TOKEN) });
    const get = await serve(t, root, { version: '9.9.9' });
    for (const url of ['/a.html', '/a%2Ehtml', '//a.html', '/deep//index.html', '/deep/', '/deep', '/%61.html?x=1']) {
        assert.equal(await (await get(url)).text(), asset('9.9.9'), url);
    }
    const head = await get('/a.html', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
});

test('a new release is a new ETag even when file time and size stay the same', async t => {
    const root = fixtureRoot(t, { 'a.html': asset(VERSION_TOKEN) });
    const routes = app => app.get('/page', (_req, res) => res.sendFile(path.join(root, 'a.html')));
    const before = await serve(t, root, { version: '1.0.1', routes });
    const after = await serve(t, root, { version: '1.0.2', routes });

    for (const url of ['/a.html', '/page']) {
        const first = await before(url);
        const headers = { 'If-None-Match': first.headers.get('etag'), 'Cache-Control': 'max-age=0' };
        // A file date would let a browser keep the previous release's page.
        assert.equal(first.headers.get('last-modified'), null);
        assert.equal((await before(url, { headers })).status, 304);
        const next = await after(url, { headers });
        assert.equal(next.status, 200);
        assert.equal(await next.text(), asset('1.0.2'));
    }
});

test('cache headers stay as they were for named pages, plain routes and the guest chat', async t => {
    const root = fixtureRoot(t, { 'a.html': asset(VERSION_TOKEN) });
    const get = await serve(t, root, {
        routes: app => {
            app.get('/page', (_req, res) => res.sendFile(path.join(root, 'a.html')));
            app.get('/guest', guestChatPage('guest-chat.html'));
        }
    });
    assert.equal((await get('/a.html')).headers.get('cache-control'), 'no-cache, no-store, must-revalidate');
    assert.equal((await get('/page')).headers.get('cache-control'), 'public, max-age=0');
    const guest = await get('/guest');
    assert.equal(guest.headers.get('cache-control'), null);
    assert.match(guest.headers.get('content-security-policy'), /default-src 'none'/);
});

test('user files, pages without the token and missing files are served as before', async t => {
    const root = fixtureRoot(t, {
        'uploads/user.html': asset(VERSION_TOKEN),
        'plain.html': '<p>plain</p>',
        '.hidden/a.html': asset(VERSION_TOKEN),
        'b.txt': VERSION_TOKEN
    });
    const get = await serve(t, root, {
        routes: app => app.get('/gone', (_req, res) => res.sendFile(path.join(root, 'gone.html')))
    });
    assert.equal(await (await get('/uploads/user.html')).text(), asset(VERSION_TOKEN));
    assert.equal(await (await get('/b.txt')).text(), VERSION_TOKEN);
    const plain = await get('/plain.html');
    assert.equal(await plain.text(), '<p>plain</p>');
    assert.ok(plain.headers.get('last-modified'));
    for (const url of ['/.hidden/a.html', '/gone', '/none.html', '/..%2f..%2fetc.html']) {
        assert.equal((await get(url)).status, 404, url);
    }
});

test('a page that cannot be read is an error, never a page with the token', async t => {
    const root = fixtureRoot(t, { 'a.html': asset(VERSION_TOKEN) });
    const readFile = fs.promises.readFile;
    fs.promises.readFile = async () => { throw Object.assign(new Error('busy'), { code: 'EMFILE' }); };
    t.after(() => { fs.promises.readFile = readFile; });
    const get = await serve(t, root, {
        routes: app => app.get('/page', (_req, res) => res.sendFile(path.join(root, 'a.html')))
    });
    for (const url of ['/a.html', '/page']) {
        const response = await get(url);
        assert.equal(response.status, 500, url);
        assert.ok(!(await response.text()).includes(VERSION_TOKEN));
    }
});

test('an edited page is served without a restart, and sendFile callbacks still run', async t => {
    const root = fixtureRoot(t, { 'a.html': asset(VERSION_TOKEN) });
    let calls = 0;
    const get = await serve(t, root, {
        version: '9.9.9',
        routes: app => app.get('/page', (_req, res) =>
            res.sendFile('a.html', { root, headers: { 'X-Page': 'a' } }, error => { if (!error) calls += 1; }))
    });
    const response = await get('/page');
    assert.equal(await response.text(), asset('9.9.9'));
    assert.equal(response.headers.get('x-page'), 'a');
    assert.equal(calls, 1);
    fs.writeFileSync(path.join(root, 'a.html'), `<b>new</b>${asset(VERSION_TOKEN)}`);
    assert.equal(await (await get('/a.html')).text(), `<b>new</b>${asset('9.9.9')}`);
});
