'use strict';

// A link in a message must not make the server open its own machine, the private network
// or the hosting provider's metadata service, whether directly, through DNS or through a redirect.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createPublicLookup, isPublicAddress, parsePublicUrl } = require('../services/publicUrlGuard');
const { fetchOgData } = require('../services/linkPreview');

let server;
let port;
let hits = [];
let pages = {};

before(async () => {
    server = http.createServer((req, res) => {
        hits.push(req.headers.host + req.url);
        const page = pages[req.url] || {};
        res.writeHead(page.status || 200, { 'Content-Type': 'text/html', ...page.headers });
        res.end(page.body || '');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
});
after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));

// Public names are served by the local page server; the guard itself stays real.
function localRequest(url, options, onResponse) {
    return http.get(`http://127.0.0.1:${port}${url.pathname}`, {
        agent: false, signal: options.signal, headers: { ...options.headers, Host: url.hostname }
    }, onResponse);
}

describe('public addresses', () => {
    it('rejects every private, local and reserved address', () => {
        for (const address of [
            '127.0.0.1', '0.0.0.0', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
            '100.64.0.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
            '::', '::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', 'fd12:3456::1', 'fe80::1', 'ff02::1', '64:ff9b::7f00:1',
            '2002:7f00:1::', '2001:db8::1', 'localhost', ''
        ]) assert.equal(isPublicAddress(address), false, address);
        for (const address of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '2a00:1450:4001::200e']) {
            assert.equal(isPublicAddress(address), true, address);
        }
    });

    it('accepts only plain web addresses', () => {
        for (const url of [
            'ftp://example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'http://user:pass@example.com/', 'http://example.com:5432/',
            'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://0177.0.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'nonsense'
        ]) assert.equal(parsePublicUrl(url), null, url);
        assert.equal(parsePublicUrl('https://example.com:443/a').href, 'https://example.com/a');
        assert.equal(parsePublicUrl('/b', 'https://example.com/a').href, 'https://example.com/b');
    });

    it('checks the addresses the name resolves to', async () => {
        const look = (addresses, options) => new Promise(resolve => {
            createPublicLookup((host, opts, done) => done(null, addresses))('site.example', options, (err, ...rest) => resolve(err ? err.code : rest));
        });
        const good = { address: '8.8.8.8', family: 4 };
        const bad = { address: '10.0.0.5', family: 4 };
        assert.equal(await look([bad], {}), 'ADDRESS_NOT_PUBLIC');
        assert.equal(await look([good, bad], { all: true }), 'ADDRESS_NOT_PUBLIC');
        assert.equal(await look([], {}), 'ADDRESS_NOT_PUBLIC');
        assert.deepEqual(await look([good], { all: true }), [[good]]);
        assert.deepEqual(await look([good], {}), ['8.8.8.8', 4]);
    });
});

describe('link preview', () => {
    it('does not open a local name or address with the real request', async () => {
        hits = [];
        let asked = 0;
        assert.equal(await fetchOgData(`http://127.0.0.1:${port}/a`), null);
        assert.equal(await fetchOgData('http://127.0.0.1/a', { request: () => { asked += 1; } }), null);
        // localhost passes the text check and is stopped by the address check at connection time.
        let code;
        const request = (url, options, done) => {
            const req = http.get(`http://localhost:${port}/a`, options, done);
            req.on('error', err => { code = err.code; });
            return req;
        };
        assert.equal(await fetchOgData('http://localhost/a', { request }), null);
        assert.equal(code, 'ADDRESS_NOT_PUBLIC');
        assert.deepEqual([hits, asked], [[], 0]);
    });

    it('stops a redirect to a private address', async () => {
        const targets = ['http://169.254.169.254/latest/meta-data/', `http://127.0.0.1:${port}/secret`, 'file:///etc/passwd', '//10.0.0.1/'];
        for (const [index, location] of targets.entries()) {
            hits = [];
            pages = { [`/r${index}`]: { status: 302, headers: { Location: location } } };
            assert.equal(await fetchOgData(`http://redirect.example/r${index}`, { request: localRequest }), null);
            assert.deepEqual(hits, [`redirect.example/r${index}`]);
        }
    });

    it('follows a few public redirects, also relative ones, and not a loop', async () => {
        hits = [];
        pages = {
            '/start': { status: 301, headers: { Location: '/next' } }, '/next': { status: 302, headers: { Location: 'http://other.example/end' } },
            '/end': { body: '<title>Кінець</title>' }, '/loop': { status: 302, headers: { Location: '/loop' } }
        };
        assert.equal((await fetchOgData('http://first.example/start', { request: localRequest })).title, 'Кінець');
        assert.deepEqual(hits, ['first.example/start', 'first.example/next', 'other.example/end']);
        hits = [];
        assert.equal(await fetchOgData('http://first.example/loop', { request: localRequest }), null);
        assert.equal(hits.length, 4);
    });

    it('reads the tags in any order and keeps only a web image', async () => {
        pages = {
            '/ok': { body: `<meta content="Парк «Д'Арт» &amp; друзі" property="og:title"><meta name='description' content='Опис'><meta property="og:image" content="/pic.png">` },
            '/js': { body: '<meta property="og:title" content="x"><meta property="og:image" content="javascript:alert(1)">' },
            '/lan': { body: '<meta property="og:title" content="x"><meta property="og:image" content="http://192.168.0.1/logout">' },
            '/pdf': { headers: { 'Content-Type': 'application/pdf' }, body: '<title>x</title>' }
        };
        assert.deepEqual(await fetchOgData('http://site.example/ok', { request: localRequest }), {
            title: "Парк «Д'Арт» & друзі", description: 'Опис', image: 'http://site.example/pic.png', siteName: 'site.example', url: 'http://site.example/ok'
        });
        assert.equal((await fetchOgData('http://site.example/js', { request: localRequest })).image, null);
        assert.equal((await fetchOgData('http://site.example/lan', { request: localRequest })).image, null);
        assert.equal(await fetchOgData('http://site.example/pdf', { request: localRequest }), null);
    });

    it('finishes on a huge page and on one built to slow the parser', async () => {
        pages = {
            '/huge': { body: '<title>Велика</title>' + 'x'.repeat(300000) },
            '/slow': { body: '<meta property="og:x" '.repeat(3000) }
        };
        assert.equal((await fetchOgData('http://site.example/huge', { request: localRequest })).title, 'Велика');
        const started = Date.now();
        assert.equal(await fetchOgData('http://site.example/slow', { request: localRequest }), null);
        assert.ok(Date.now() - started < 2000);
    });
});
