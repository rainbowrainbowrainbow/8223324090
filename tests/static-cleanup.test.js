const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { staticDocGuard, landingNotFound } = require('../middleware/staticDocGuard');

const ROOT = path.join(__dirname, '..');
const LANDING = path.join(ROOT, 'landing');

const DUPLICATE_MEDIA = [
    ['banner-designs-v2.png', 'images/banners/banner-designs-v2.png'],
    ['banner-invite-v2.png', 'images/banners/banner-invite-v2.png'],
    ['banner-programs-v2.png', 'images/banners/banner-programs-v2.png'],
    ['banner-staff-v2.png', 'images/banners/banner-staff-v2.png'],
    ['banner-tasks-v2.png', 'images/banners/banner-tasks-v2.png'],
    ['slide10-partnership.png', 'images/branding/slide10-partnership.png'],
    ['slide1-baton.png', 'images/branding/slide1-baton.png'],
    ['slide1-hero.png', 'images/branding/slide1-hero.png'],
    ['slide3-train.png', 'images/branding/slide3-train.png'],
    ['slide4-human-robot.png', 'images/branding/slide4-human-robot.png'],
    ['slide5-dashboard.png', 'images/branding/slide5-dashboard.png'],
    ['slide8-shield.png', 'images/branding/slide8-shield.png'],
    ['slide9-rocket.png', 'images/branding/slide9-rocket.png'],
    ['style-reference.png', 'images/branding/style-reference.png']
];

let servers = [];

function listen(app) {
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => {
            servers.push(server);
            resolve(`http://127.0.0.1:${server.address().port}`);
        });
    });
}

function close(server) {
    return new Promise((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
    });
}

function createStaticApp() {
    const app = express();
    app.use(staticDocGuard);
    app.use(express.static(ROOT));
    app.use('/landing', express.static(LANDING));
    app.get('/landing', (req, res) => {
        res.sendFile(path.join(LANDING, 'index.html'));
    });
    app.use('/landing', landingNotFound);
    // Same SPA fallback as server.js: proves landing misses never reach the CRM shell.
    app.get('*', (req, res) => res.sendFile(path.join(ROOT, 'index.html')));
    return app;
}

describe('static cleanup routing', () => {
    after(async () => {
        await Promise.all(servers.map(close));
        servers = [];
    });

    it('keeps canonical media and removes exact duplicate root copies', () => {
        for (const [rootFile, canonicalFile] of DUPLICATE_MEDIA) {
            assert.equal(fs.existsSync(path.join(ROOT, canonicalFile)), true, `${canonicalFile} should remain canonical`);
            assert.equal(fs.existsSync(path.join(ROOT, rootFile)), false, `${rootFile} should not remain at repo root`);
        }
    });

    it('keeps the internal manager guide and sales deck off the site', () => {
        for (const file of ['manager-guide.html', 'sales-deck.html']) {
            assert.equal(fs.existsSync(path.join(ROOT, file)), false, `${file} must not be at repo root`);
            assert.equal(fs.existsSync(path.join(LANDING, file)), false, `landing/${file} must stay deleted`);
        }
        for (const file of fs.readdirSync(LANDING).filter(name => /\.(html|js|css)$/.test(name))) {
            const text = fs.readFileSync(path.join(LANDING, file), 'utf8');
            assert.doesNotMatch(text, /manager-guide|sales-deck/, `landing/${file} must not link to removed pages`);
        }
    });

    it('answers 404 for the removed guide and deck URLs', async () => {
        const baseUrl = await listen(createStaticApp());

        for (const retiredPath of [
            '/manager-guide',
            '/manager-guide.html',
            '/sales-deck',
            '/sales-deck.html',
            '/landing/manager-guide.html',
            '/landing/sales-deck.html',
            '/landing/sales-deck',
            '/Landing/Manager-Guide.html'
        ]) {
            const response = await fetch(`${baseUrl}${retiredPath}`, { redirect: 'manual' });
            assert.equal(response.status, 404, `${retiredPath} should be gone`);
            assert.doesNotMatch(await response.text(), /Конфіденційно/);
        }
    });

    it('answers 404 for unknown landing paths instead of the CRM shell', async () => {
        const baseUrl = await listen(createStaticApp());

        for (const missingPath of ['/landing/nope', '/landing/nope.html', '/landing/images/nope.jpg', '/landing/images/favicon.ico']) {
            const response = await fetch(`${baseUrl}${missingPath}`);
            assert.equal(response.status, 404, `${missingPath} should be 404`);
            assert.equal(response.headers.get('cache-control'), 'no-store');
            const body = await response.text();
            assert.match(body, /Сторінку не знайдено/);
            assert.doesNotMatch(body, /id="loginScreen"|app-shell/);
        }

        for (const okPath of ['/landing/', '/landing/index.html', '/landing/script.js', '/landing/style' + '.css', '/landing/images/og-cover.jpg']) {
            const response = await fetch(`${baseUrl}${okPath}`);
            assert.equal(response.status, 200, `${okPath} should be served`);
        }
    });

    it('mounts the landing 404 in server.js after the landing static and before the SPA fallback', () => {
        const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
        const staticMount = server.indexOf("app.use('/landing', express.static(");
        const notFound = server.indexOf("app.use('/landing', landingNotFound)");
        const spaFallback = server.indexOf("app.get('*'");
        assert.ok(staticMount > -1 && notFound > staticMount, 'landing 404 must follow the landing static mount');
        assert.ok(spaFallback > notFound, 'landing 404 must precede the SPA fallback');
        assert.doesNotMatch(server, /manager-guide|sales-deck/);
    });

    it('keeps the landing demo form contract and self-hosted fonts', () => {
        const html = fs.readFileSync(path.join(LANDING, 'index.html'), 'utf8');
        const script = fs.readFileSync(path.join(LANDING, 'script.js'), 'utf8');
        const css = fs.readFileSync(path.join(LANDING, 'style' + '.css'), 'utf8');

        assert.match(html, /<input type="checkbox" id="formConsent" name="consent" required/);
        assert.match(html, /<div class="modal__trap" aria-hidden="true">[\s\S]*?name="website" tabindex="-1" autocomplete="off"/);
        assert.match(html, /id="formName"[^>]*maxlength="80"/);
        assert.doesNotMatch(html, /id="formPackage"/);
        assert.doesNotMatch(html, /src=""/);
        assert.match(script, /website: websiteInput \? websiteInput\.value : ''/);
        assert.match(script, /consent: true/);
        assert.match(script, /\/\^\[\+\\d \(\)-\]\{5,20\}\$\//);

        for (const text of [html, css]) assert.doesNotMatch(text, /fonts\.(googleapis|gstatic)\.com/);
        for (const file of ['Unbounded-cyrillic.woff2', 'Unbounded-latin.woff2', 'OFL-Unbounded.txt']) {
            assert.equal(fs.existsSync(path.join(LANDING, 'fonts', file)), true, `landing/fonts/${file} should ship with the landing`);
        }
        assert.equal(fs.existsSync(path.join(ROOT, 'assets', 'fonts', 'Nunito.ttf')), true);
    });
});
