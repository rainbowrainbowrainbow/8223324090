'use strict';

// The "Genix Чат" home-screen app: its manifest, the public /install page, and
// which app sees the short menu.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const QRCode = require('qrcode');
const sharp = require('sharp');

const ROOT = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const install = require('../js/install.js');
const chatApp = require('../js/chat-app-mode.js');
const installHint = require('../js/install-hint.js');
const { STATIC_PAGE_EXPOSURE } = require('../config/staticSurface');

const chatManifest = JSON.parse(read('chat-manifest.json'));
const crmManifest = JSON.parse(read('manifest.json'));

describe('chat manifest', () => {
    it('is its own standalone app next to the CRM app', () => {
        assert.equal(chatManifest.id, '/chat');
        assert.equal(chatManifest.name, 'Genix Чат');
        assert.equal(chatManifest.scope, '/');
        assert.equal(chatManifest.display, 'standalone');
        assert.equal(chatManifest.start_url, '/chat?source=chat-app');
        assert.notEqual(chatManifest.id, crmManifest.id);
    });

    it('has real icons of the declared size, different from the CRM icons', async () => {
        const crmIcons = crmManifest.icons.map(({ src }) => src.split('?')[0]);
        for (const icon of chatManifest.icons) {
            const file = icon.src.split('?')[0];
            assert.ok(!crmIcons.includes(file), `${file} must not be a CRM icon`);
            const { width, height } = await sharp(path.join(ROOT, file)).metadata();
            assert.equal(`${width}x${height}`, icon.sizes);
        }
        assert.ok(chatManifest.icons.some(({ purpose }) => purpose === 'maskable'));
    });

    it('is linked by the chat, tasks and install pages with the iPhone tags', () => {
        for (const page of ['chat.html', 'tasks.html', 'install.html']) {
            const html = read(page);
            assert.equal((html.match(/rel="manifest"/g) || []).length, 1, page);
            assert.match(html, /<link rel="manifest" href="\/chat-manifest\.json">/, page);
            assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/, page);
            assert.match(html, /name="apple-mobile-web-app-title" content="Genix Чат"/, page);
            assert.match(html, /name="apple-mobile-web-app-status-bar-style"/, page);
            assert.match(html, /rel="apple-touch-icon" href="\/images\/brand\/genix-chat-180\.png/, page);
        }
        assert.match(read('index.html'), /href="\/?manifest\.json/);
    });

    it('is the only app offered, and the installed CRM icon keeps its identity', () => {
        // Changing any of these would make phones treat the installed icon as another app.
        assert.deepEqual([crmManifest.id, crmManifest.scope, crmManifest.start_url], ['/', '/', '/?source=crm-app']);
        for (const file of ['install.html', 'js/mobile-navigation.js', 'js/install-hint.js']) {
            assert.doesNotMatch(read(file), /встановити CRM|Встановіть CRM|\/profile\?install=crm/i, file);
        }
        assert.match(installHint.ANDROID_TEXT, /Genix Чат/);
    });

    it('is in the service worker shell and cache allowlist', () => {
        const sw = read('sw.js');
        const shell = sw.match(/const APP_SHELL = \[([\s\S]*?)\];/)[1];
        const allowlist = sw.match(/const STATIC_RUNTIME_CACHE_ALLOWLIST = \[([\s\S]*?)\];/)[1];
        assert.match(shell, /'\/chat-manifest\.json'/);
        assert.match(allowlist, /path: '\/chat-manifest\.json'/);
    });
});

describe('/install page', () => {
    it('is routed without any auth middleware and declared public', () => {
        assert.match(read('server.js'), /app\.get\(\['\/install', '\/install\.html'\], \(req, res\) => \{\n\s+res\.sendFile\(path\.join\(__dirname, 'install\.html'\)\);/);
        assert.ok(STATIC_PAGE_EXPOSURE.publicRootFiles.includes('install.html'));
    });

    it('loads only its own script and calls no API', () => {
        const html = read('install.html');
        // Besides the inline theme line that every root page has.
        const scripts = [...html.matchAll(/<script\b[^>]*src=[^>]*>/g)].map(([tag]) => tag);
        assert.equal(scripts.length, 1);
        assert.match(scripts[0], /src="js\/install\.js/);
        assert.doesNotMatch(read('js/install.js'), /fetch\(|XMLHttpRequest|\/api\/|localStorage|sessionStorage/);
    });

    it('has a QR code of the public address', async () => {
        const expected = await QRCode.toString(install.INSTALL_URL, { type: 'svg', margin: 4, errorCorrectionLevel: 'M' });
        assert.equal(install.INSTALL_URL, 'https://eventgenix.app/install');
        assert.equal(read('images/install-qr.svg').trim(), expected.trim());
    });

    it('recognises the device', () => {
        const ios = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
        const cases = [
            [`${ios} Version/17.2 Mobile/15E148 Safari/604.1`, 'ios-safari'],
            [`${ios} CriOS/131.0 Mobile/15E148 Safari/604.1`, 'ios-other'],
            [`${ios} Mobile/15E148`, 'ios-other'],
            ['Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile Safari/537.36', 'android'],
            ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36', 'desktop']
        ];
        for (const [userAgent, expected] of cases) assert.equal(install.detectDevice({ userAgent }), expected);
        const ipad = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.2 Safari/605.1.15';
        assert.equal(install.detectDevice({ userAgent: ipad, platform: 'MacIntel', maxTouchPoints: 5 }), 'ios-safari');
        assert.equal(install.detectDevice({ userAgent: ipad, platform: 'MacIntel', maxTouchPoints: 0 }), 'desktop');
    });
});

describe('chat app window', () => {
    const base = { search: '', standalone: false, iosStandalone: false, sessionMarker: null, localMarker: null };
    const resolve = (extra) => chatApp.resolveChatApp({ ...base, ...extra });

    it('starts from the manifest start_url', () => {
        const search = new URL(chatManifest.start_url, 'https://eventgenix.app').search;
        assert.deepEqual(resolve({ search, standalone: true }), { active: true, persist: false });
        assert.deepEqual(resolve({ standalone: true, sessionMarker: '1' }), { active: true, persist: false });
    });

    it('never applies to the installed CRM app or a browser tab', () => {
        assert.equal(resolve({ standalone: true }).active, false);
        assert.equal(resolve({ iosStandalone: true }).active, false);
        assert.equal(resolve({ search: '?source=chat-app' }).active, false);
    });

    it('a browser tab stores no marker, even on the app address', () => {
        const stored = [];
        const storage = { getItem: () => '1', setItem: (key) => stored.push(key) };
        const run = (standalone) => {
            const window = {
                location: { search: '?source=chat-app', pathname: '/chat' },
                matchMedia: () => ({ matches: standalone }),
                sessionStorage: storage, localStorage: storage, addEventListener() {}
            };
            const document = { readyState: 'loading', addEventListener() {}, documentElement: { classList: { add() {} } } };
            vm.runInNewContext(read('js/chat-app-mode.js'), { window, document, navigator: {}, URLSearchParams });
            return window.CrmChatApp.active;
        };
        assert.equal(run(false), false);
        assert.deepEqual(stored, []);
        assert.equal(run(true), true);
        assert.deepEqual(stored, [chatApp.MARKER_KEY], 'the installed app does store it');
    });

    it('survives a cold start from a push only on iOS, where each icon has its own storage', () => {
        assert.deepEqual(resolve({ iosStandalone: true, localMarker: '1' }), { active: true, persist: true });
        assert.equal(resolve({ standalone: true, localMarker: '1' }).active, false);
    });

    it('is loaded by chat, tasks and profile pages', () => {
        for (const page of ['chat.html', 'tasks.html', 'profile.html']) {
            assert.match(read(page), /js\/chat-app-mode\.js\?v=/, page);
            assert.match(read(page), /css\/pwa-hints\.css\?v=/, page);
        }
    });
});

describe('iPhone hint in the chat', () => {
    it('comes back 14 days after dismissal', () => {
        const day = 24 * 60 * 60 * 1000;
        const state = { userAgent: 'iPhone', now: 1e12 };
        assert.equal(installHint.installHintKind({ ...state, dismissedAt: 1e12 - 13 * day }), null);
        assert.equal(installHint.installHintKind({ ...state, dismissedAt: 1e12 - 15 * day }), 'ios');
    });
});
