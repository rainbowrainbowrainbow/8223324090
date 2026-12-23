#!/usr/bin/env node
'use strict';

// Mobile smoke for the avatar flow (MOB-06/07/08): the editor is the first panel of the Settings
// tab, the header avatar has a camera badge (>= 44 px), a big landscape photo named like an iOS
// HEIC is re-encoded to a 512 px square JPEG before upload, the preview is round, and real server
// errors reach the screen.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADLESS = process.env.PROFILE_AVATAR_SMOKE_HEADLESS !== 'false';
const MIME = {
    '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.ico': 'image/x-icon',
    '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'
};
const DEVICES = [
    { name: 'iPhone 11', viewport: { width: 414, height: 896 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
    { name: 'Pixel 7', viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true }
];
const SERVER_ERROR = 'Не вдалося розпізнати зображення. Підтримуються JPG, PNG, WebP або GIF.';

const USER = {
    id: 906, username: 'profile.avatar.qa', name: 'Profile Avatar QA', role: 'admin',
    businessContexts: ['event_genix'], business_contexts: ['event_genix'], defaultBusinessContext: 'event_genix',
    activeBusinessContext: 'event_genix', default_business_context: 'event_genix',
    pageAllowlist: ['/profile'], page_allowlist: ['/profile']
};
const AUTH_PERMISSIONS = (() => {
    const snapshot = buildCapabilitySnapshot(USER);
    return {
        role: USER.role, roles: [USER.role], pageAllowlist: ['/profile'], actionAllowlist: [], actionDenylist: [],
        pages: snapshot.pages, actions: snapshot.actions, capabilities: snapshot.decisions, capabilityCatalog: snapshot.catalog
    };
})();
const BUSINESS_PROFILE = {
    activeBusinessId: 'event_genix', activeBusinessContext: 'event_genix',
    scope: { mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'], readOnly: false },
    businesses: [{ key: 'event_genix', id: 'event_genix', businessContext: 'event_genix', modules: { enabled: { tasks: true } } }]
};

function requirePlaywright() {
    try {
        return require('playwright');
    } catch (error) {
        for (const entry of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
            const normalized = entry.replace(/[\\/]+$/, '');
            if (!/node_modules[\\/]?\.bin$/i.test(normalized)) continue;
            const packageDir = path.join(path.dirname(normalized), 'playwright');
            if (fs.existsSync(packageDir)) return require(packageDir);
        }
        throw error;
    }
}

// Dependency-free PNG: left half red, right half blue, 1200x800 (landscape, like a phone photo).
function landscapePng(width = 1200, height = 800) {
    const crcTable = Array.from({ length: 256 }, (_, n) => {
        let c = n;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        return c >>> 0;
    });
    const crc = buffer => {
        let c = 0xffffffff;
        for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
        const head = Buffer.alloc(8);
        head.writeUInt32BE(data.length, 0);
        head.write(type, 4, 'latin1');
        const tail = Buffer.alloc(4);
        tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0);
        return Buffer.concat([head, data, tail]);
    };
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) {
        const o = 1 + x * 3;
        if (x < width / 2) row[o] = 220; else row[o + 2] = 220;
    }
    const raw = Buffer.concat(Array.from({ length: height }, () => row));
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; ihdr[9] = 2;
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
    ]);
}

function createStaticServer() {
    const server = http.createServer((req, res) => {
        const url = new URL(req.url || '/', 'http://fixture');
        let relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
        if (relative === 'profile') relative = 'profile.html';
        const file = path.resolve(ROOT, relative);
        if (!file.startsWith(`${ROOT}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            res.writeHead(404); res.end(); return;
        }
        res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
    });
}

function json(route, payload, status = 200) {
    return route.fulfill({ status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(payload) });
}

async function installRoutes(context, baseUrl, state) {
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        if (request.method() === 'POST' && url.pathname === '/api/auth/profile/avatar/upload') {
            state.uploads.push({ body: request.postDataBuffer(), type: request.headers()['content-type'] || '' });
            if (state.uploadError) return json(route, { error: state.uploadError }, 400);
            return json(route, {
                success: true,
                user: { ...USER, avatar_url: '/uploads/profile-avatars/users/qa/avatar.jpg', avatarUrl: '/uploads/profile-avatars/users/qa/avatar.jpg' }
            });
        }
        if (request.method() !== 'GET') return json(route, { success: true });
        if (url.pathname === '/api/auth/verify') return json(route, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(route, AUTH_PERMISSIONS);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (url.pathname === '/api/auth/profile') return json(route, { user: USER, profilePreferences: { cockpitWidgets: [] }, stats: {}, activity: [] });
        if (url.pathname === '/api/business/live-counters') {
            return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        }
        if (url.pathname === '/api/tasks/my-cabinet') return json(route, { success: true, all: [], today: [], overdue: [], completedHistory: [], planning: {}, stats: {} });
        if (url.pathname === '/api/dashboard/alerts') return json(route, { alerts: [] });
        return json(route, { success: true });
    });
}

async function runDevice(chromium, fixture, device, photo) {
    const browser = await chromium.launch({ headless: HEADLESS });
    const state = { uploads: [], uploadError: '' };
    const pageErrors = [];
    const context = await browser.newContext({
        serviceWorkers: 'block', locale: 'en-US', viewport: device.viewport,
        deviceScaleFactor: device.deviceScaleFactor, isMobile: device.isMobile, hasTouch: device.hasTouch
    });
    await context.addInitScript(({ user, permissions }) => {
        localStorage.setItem('pzp_token', 'avatar-fixture');
        localStorage.setItem('pzp_access_token', 'avatar-fixture');
        localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_dark_mode', 'false');
        localStorage.setItem('pzp_sidebar_collapsed', 'true');
    }, { user: USER, permissions: AUTH_PERMISSIONS });
    await installRoutes(context, fixture.baseUrl, state);
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => pageErrors.push(error.message));
    try {
        await page.goto(`${fixture.baseUrl}/profile?tab=settings`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#profileAvatarSettings');
        const label = text => `${device.name}: ${text}`;

        // MOB-07: the avatar panel is the first one in the tab, above «Акаунт».
        const order = await page.evaluate(() => [...document.querySelectorAll('.profile-settings-shell > section')].map(node => node.id || node.className));
        assert.equal(order[0], 'profileAvatarSettings', label(`avatar panel is first: ${order.join(' | ')}`));

        if (process.env.PROFILE_AVATAR_SMOKE_SHOTS) await page.screenshot({ path: path.join(process.env.PROFILE_AVATAR_SMOKE_SHOTS, `avatar-${device.name.replace(/ /g, '-')}.png`) });
        // MOB-08: camera badge and swatches are at least 44x44 with Ukrainian color names.
        const camera = page.locator('.profile-avatar-camera');
        await camera.waitFor();
        const cameraBox = await camera.evaluate(node => { return { width: node.offsetWidth, height: node.offsetHeight }; });
        assert.ok(cameraBox.width >= 44 && cameraBox.height >= 44, label(`camera hit area ${cameraBox.width}x${cameraBox.height}`));
        const swatches = await page.locator('.profile-avatar-color-grid button').evaluateAll(buttons => buttons.map(button => {
            const rect = { width: button.offsetWidth, height: button.offsetHeight };
            return { w: rect.width, h: rect.height, label: button.getAttribute('aria-label') };
        }));
        assert.equal(swatches.length, 8);
        for (const swatch of swatches) {
            assert.ok(swatch.w >= 44 && swatch.h >= 44, label(`swatch ${swatch.label} is ${swatch.w}x${swatch.h}`));
            assert.match(swatch.label, /^Колір: [а-яіїєґ]+$/u, label(`swatch label ${swatch.label}`));
            assert.doesNotMatch(swatch.label, /#/);
        }
        for (const selector of ['.profile-avatar-file-pick']) {
            assert.ok(await page.locator(selector).first().evaluate(node => node.offsetHeight) >= 44, label(`${selector} height`));
        }
        await page.evaluate(() => window.scrollTo(0, 400));
        await camera.tap();
        // The avatar panel itself must reach the top; scrollY is also below 40 before the smooth scroll starts.
        await page.waitForFunction(() => Math.abs(document.getElementById('profileAvatarSettings').getBoundingClientRect().top) < 40);

        // MOB-06: a large landscape photo named like an iOS HEIC, with a mismatching MIME type.
        await page.locator('#profileAvatarFile').setInputFiles({ name: 'IMG_1234.HEIC', mimeType: 'image/jpeg', buffer: photo });
        const previewImage = page.locator('#profileAvatarPreview img');
        await previewImage.waitFor();
        const preview = await previewImage.evaluate(img => ({
            w: img.naturalWidth, h: img.naturalHeight, fit: getComputedStyle(img).objectFit,
            radius: getComputedStyle(img.parentElement).borderRadius, boxW: img.parentElement.offsetWidth, boxH: img.parentElement.offsetHeight
        }));
        assert.deepEqual([preview.w, preview.h], [512, 512], label('re-encoded to a 512 px square'));
        assert.equal(preview.fit, 'cover');
        assert.equal(preview.radius, '50%');
        assert.equal(preview.boxW, preview.boxH, label('preview box is square'));
        await page.locator('#profileAvatarUploadBtn').tap();
        await page.waitForFunction(() => !document.querySelector('#profileAvatarUploadBtn') || document.querySelector('#profileAvatarUploadBtn').disabled);
        assert.equal(state.uploads.length, 1, label('one upload request'));
        const upload = state.uploads[0];
        assert.ok(upload.body.length < 300 * 1024, label(`uploaded ${upload.body.length} bytes (original ${photo.length})`));
        assert.ok(upload.body.includes(Buffer.from('filename="avatar.jpg"')), label('uploaded as avatar.jpg'));
        assert.ok(upload.body.includes(Buffer.from([0xff, 0xd8, 0xff])), label('body is a JPEG'));
        assert.ok(!upload.body.includes(Buffer.from('IMG_1234')), label('the iOS name is not sent'));

        // The real server text is shown, never a generic message.
        await page.waitForSelector('#profileAvatarSettings');
        state.uploadError = SERVER_ERROR;
        await page.locator('#profileAvatarFile').setInputFiles({ name: 'second.png', mimeType: 'image/png', buffer: photo });
        await page.locator('#profileAvatarPreview img').waitFor();
        await page.locator('#profileAvatarUploadBtn').tap();
        await page.locator('#profileAvatarStatus').filter({ hasText: SERVER_ERROR }).waitFor();

        // A file the browser cannot decode gets a clear Ukrainian message and no upload.
        const before = state.uploads.length;
        await page.locator('#profileAvatarFile').setInputFiles({ name: 'broken.heic', mimeType: 'image/heic', buffer: Buffer.from('not really an image') });
        await page.locator('#profileAvatarStatus').filter({ hasText: /HEIC|прочитати/ }).waitFor();
        assert.equal(state.uploads.length, before, label('undecodable file is not uploaded'));
        assert.deepEqual(pageErrors, [], label(`no uncaught errors: ${pageErrors.join('; ')}`));
        console.log(`${device.name}: avatar flow ok (${photo.length} -> ${upload.body.length} bytes)`);
    } finally {
        await context.close().catch(() => {});
        await browser.close().catch(() => {});
    }
}

async function run() {
    const { chromium } = requirePlaywright();
    const fixture = await createStaticServer();
    const photo = landscapePng();
    try {
        for (const device of DEVICES) await runDevice(chromium, fixture, device, photo);
        console.log('Profile avatar mobile smoke passed');
    } finally {
        await new Promise(resolve => fixture.server.close(resolve));
    }
}

run().catch(error => {
    console.error(`Profile avatar mobile smoke failed: ${error.stack || error.message}`);
    process.exitCode = 1;
});
