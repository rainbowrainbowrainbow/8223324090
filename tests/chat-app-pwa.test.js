'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const installPage = require('../js/install.js');

describe('chat app manifest', () => {
    const chat = JSON.parse(read('chat-manifest.json'));
    const crm = JSON.parse(read('manifest.json'));

    it('is a separate standalone app that starts in the chat', () => {
        assert.equal(chat.id, '/chat');
        assert.notEqual(chat.id, crm.id);
        assert.match(chat.start_url, /^\/chat\?app=chat$/);
        assert.equal(chat.scope, '/');
        assert.equal(chat.display, 'standalone');
        assert.notEqual(chat.short_name, crm.short_name);
    });

    it('points only at icons that exist', () => {
        assert.ok(chat.icons.some((icon) => icon.purpose === 'maskable'));
        for (const icon of chat.icons) {
            assert.ok(fs.existsSync(path.join(ROOT, icon.src.split('?')[0])), icon.src);
        }
    });

    it('is linked from chat and tasks pages, with the app-mode helper', () => {
        for (const page of ['chat.html', 'tasks.html']) {
            const html = read(page);
            assert.match(html, /<link rel="manifest" href="\/chat-manifest\.json">/, page);
            assert.match(html, /js\/chat-app-mode\.js/, page);
            assert.match(html, /css\/chat-app-mode\.css/, page);
            assert.match(html, /apple-mobile-web-app-capable/, page);
        }
        assert.doesNotMatch(read('chat.html'), /href="\/manifest\.json"/);
    });

    it('is allowed in the service worker shell and runtime cache', () => {
        const sw = read('sw.js');
        assert.match(sw, /'\/chat-manifest\.json',/);
        assert.match(sw, /path: '\/chat-manifest\.json'/);
    });
});

describe('install page', () => {
    it('is served by a public route that needs no login script', () => {
        assert.match(read('server.js'), /app\.get\(\['\/install'[\s\S]{0,120}install\.html/);
        const html = read('install.html');
        assert.doesNotMatch(html, /auth\.js/);
        assert.doesNotMatch(html, /rel="manifest"/);
        assert.match(html, /href="\/chat\?app=chat"/);
        assert.ok(fs.existsSync(path.join(ROOT, 'images/install-qr.svg')));
    });

    it('detects the device', () => {
        const iphoneSafari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
        const iphoneChrome = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/123.0 Mobile/15E148 Safari/604.1';
        assert.equal(installPage.detectDevice({ userAgent: iphoneSafari }), 'ios');
        assert.equal(installPage.detectDevice({ userAgent: iphoneChrome }), 'ios-other');
        assert.equal(installPage.detectDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/123 Mobile' }), 'android');
        assert.equal(installPage.detectDevice({ userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/123' }), 'desktop');
        assert.equal(installPage.detectDevice({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 }), 'ios');
    });
});

describe('chat app mode', () => {
    function run({ standalone, search, stored }) {
        const store = stored ? { 'crm:chat-app': '1' } : {};
        const classes = new Set();
        const win = {
            matchMedia: () => ({ matches: standalone }),
            navigator: {},
            location: { search },
            localStorage: { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; } }
        };
        const doc = { documentElement: { classList: { add: (c) => classes.add(c) } } };
        new Function('window', 'document', read('js/chat-app-mode.js'))(win, doc);
        return { classes, store };
    }

    it('turns on only in the installed app launched from the chat start_url', () => {
        assert.ok(run({ standalone: true, search: '?app=chat' }).classes.has('chat-app-mode'));
        assert.ok(run({ standalone: true, search: '', stored: true }).classes.has('chat-app-mode'));
        assert.equal(run({ standalone: true, search: '' }).classes.size, 0);
        const browserTab = run({ standalone: false, search: '?app=chat' });
        assert.equal(browserTab.classes.size, 0);
        assert.equal(browserTab.store['crm:chat-app'], undefined);
    });
});
