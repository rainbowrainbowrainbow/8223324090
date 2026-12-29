const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const chatSource = fs.readFileSync(path.join(ROOT, 'js/chat-page.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'js/ui.js'), 'utf8');
const guardianSource = fs.readFileSync(path.join(ROOT, 'services/guardian.js'), 'utf8');
const chatRouteSource = fs.readFileSync(path.join(ROOT, 'routes/chat.js'), 'utf8');

function loadHooks(extraHtml = '') {
    const dom = new JSDOM(
        '<!doctype html><html><body>' +
            '<div id="mainApp"></div>' +
            '<button id="guardianDigestBtn" type="button"></button>' +
            '<div id="guardianDigestPanel"></div>' +
            '<div id="guardianDigestContent"></div>' +
            '<input id="guardianDigestDate">' +
            '<button id="guardianDigestClose" type="button"></button>' +
            '<button id="guardianDigestPrev" type="button"></button>' +
            '<button id="guardianDigestNext" type="button"></button>' +
        extraHtml + '</body></html>',
        {
        url: 'https://event-genix.test/chat.html',
        runScripts: 'outside-only',
        pretendToBeVisual: true
        }
    );

    const { window } = dom;
    window.__EVENT_GENIX_CHAT_RENDER_TEST__ = true;
    window.SoundEngine = { init() {}, play() {} };
    window.ParkWS = { connect() {}, disconnect() {}, sendChatTyping() {} };
    window.Audio = function AudioStub() {
        return {
            volume: 0,
            load() {},
            cloneNode() { return this; },
            play() { return Promise.resolve(); },
            pause() {}
        };
    };
    window.fetch = async () => new window.Response('[]', {
        status: 200,
        headers: { 'content-type': 'application/json' }
    });
    window.setTimeout = () => 0;
    window.clearTimeout = () => {};
    window.setInterval = () => 0;
    window.clearInterval = () => {};
    window.Notification = { requestPermission: async () => 'denied' };
    window.navigator.serviceWorker = { ready: Promise.resolve({}) };
    window.navigator.mediaDevices = { getUserMedia: async () => { throw new Error('not available'); } };

    const context = dom.getInternalVMContext();
    vm.runInContext(uiSource, context, { filename: 'js/ui.js' });
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/chat-ui-helpers.js'), 'utf8'), context, { filename: 'js/chat-ui-helpers.js' });
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/chat-album.js'), 'utf8'), context, { filename: 'js/chat-album.js' });
    vm.runInContext(chatSource, context, { filename: 'js/chat-page.js' });

    assert.ok(window.__chatRenderSafetyHooks, 'chat render test hooks should be exposed in test mode');
    return { dom, hooks: window.__chatRenderSafetyHooks };
}

function fragment(dom, html) {
    const template = dom.window.document.createElement('template');
    template.innerHTML = html;
    return template.content;
}

function assertNoExecutableNodes(root) {
    assert.equal(root.querySelector('script, iframe, object, embed'), null);
}

describe('chat render safety helpers', () => {
    it('keeps Guardian blocked-word details out of public chat responses', () => {
        // The automatic text moderation (and its blocked-word detail builders) is deleted for good.
        for (const removed of ['buildGuardianBlockedResponse', 'canSeeBlockedWordDetails', 'preCheckMessage', 'quickToxicityCheck', 'muteUser']) {
            assert.doesNotMatch(guardianSource, new RegExp('function ' + removed + '\\b'));
        }
        assert.doesNotMatch(guardianSource, /GUARDIAN_PROFANITY_PUBLIC_REASON/);
        assert.doesNotMatch(chatRouteSource, /canSeeBlockedWordDetails\(req\.user\)/);
        assert.doesNotMatch(chatRouteSource, /preCheck\.ownerMessage/);
        // Automatic moderation is off: the send route no longer runs guardian pre-checks.
        assert.doesNotMatch(chatRouteSource, /guardian\.preCheckMessage/);
        // The page no longer parses guardian error text; a block arrives as code chat_muted.
        assert.doesNotMatch(chatSource, /guardianErrMsg/);
        assert.match(chatSource, /kind === 'blocked'/);
    });

    it('escapes plain text while preserving safe http links', () => {
        const { dom, hooks } = loadHooks();
        try {
            const html = hooks.formatContent(
                'Hello <img src=x onerror=alert(1)> https://example.test/" onclick="alert(2)\n<script>alert(3)</script>'
            );
            const root = fragment(dom, html);

            assertNoExecutableNodes(root);
            assert.equal(root.querySelector('img'), null);

            const link = root.querySelector('a');
            assert.ok(link, 'http URL should render as a link');
            assert.match(link.getAttribute('href'), /^https:\/\/example\.test\//);
            assert.equal(link.getAttribute('target'), '_blank');
            assert.equal(link.getAttribute('rel'), 'noopener');
            assert.equal(link.getAttribute('onclick'), null);
            assert.equal(root.textContent.includes('<script>alert(3)</script>'), true);
        } finally {
            dom.window.close();
        }
    });

    it('allows only the intended bot formatting tags and escapes injected HTML', () => {
        const { dom, hooks } = loadHooks();
        try {
            const root = fragment(dom, hooks.formatBotContent(
                '<b>Bold</b><ul><li>Allowed</li></ul><img src=x onerror=alert(1)><script>alert(2)</script>'
            ));

            assertNoExecutableNodes(root);
            assert.equal(root.querySelector('b')?.textContent, 'Bold');
            assert.equal(root.querySelector('ul li')?.textContent, 'Allowed');
            assert.equal(root.querySelector('img'), null);
            assert.equal(root.textContent.includes('<img src=x onerror=alert(1)>'), true);
        } finally {
            dom.window.close();
        }
    });

    it('escapes file names and strips unsafe attachment URLs', () => {
        const { dom, hooks } = loadHooks();
        try {
            const imageRoot = fragment(dom, hooks.renderFileAttachment({
                metadata: {
                    file: {
                        type: 'image',
                        url: 'javascript:alert(1)',
                        name: 'photo" onerror="alert(1).png'
                    }
                }
            }));
            const image = imageRoot.querySelector('img');
            assert.ok(image);
            assert.equal(image.getAttribute('src'), '');
            assert.equal(image.getAttribute('alt'), 'photo" onerror="alert(1).png');
            assert.equal(image.getAttribute('onerror'), null);

            const fileRoot = fragment(dom, hooks.renderFileAttachment({
                id: 10,
                metadata: {
                    file: {
                        url: 'javascript:alert(1)',
                        name: 'invoice <script>alert(1)</script>.pdf',
                        size: 2048
                    }
                }
            }));
            const fileLink = fileRoot.querySelector('a.chat-file-attachment');
            assert.ok(fileLink);
            assert.equal(fileLink.getAttribute('href'), '');
            assert.equal(
                fileRoot.querySelector('.chat-file-name')?.textContent,
                'invoice <script>alert(1)</script>.pdf'
            );
            assertNoExecutableNodes(fileRoot);
        } finally {
            dom.window.close();
        }
    });

    it('keeps link previews safe and rejects non-http preview URLs', () => {
        const { dom, hooks } = loadHooks();
        try {
            const unsafePreview = hooks.renderLinkPreview({
                metadata: {
                    linkPreview: {
                        url: 'javascript:alert(1)',
                        title: 'Unsafe'
                    }
                }
            });
            assert.equal(unsafePreview, '');

            const safeRoot = fragment(dom, hooks.renderLinkPreview({
                metadata: {
                    linkPreview: {
                        url: 'https://preview.example/path',
                        image: 'javascript:alert(1)',
                        siteName: 'site <script>alert(1)</script>',
                        title: '<img src=x onerror=alert(2)>',
                        description: '<script>alert(3)</script>'
                    }
                }
            }));

            assertNoExecutableNodes(safeRoot);
            const previewLink = safeRoot.querySelector('a.chat-link-preview');
            assert.equal(previewLink?.getAttribute('href'), 'https://preview.example/path');
            assert.equal(previewLink?.getAttribute('target'), '_blank');
            assert.equal(previewLink?.getAttribute('rel'), 'noopener');
            assert.equal(safeRoot.querySelector('img'), null);
            assert.equal(safeRoot.querySelector('.chat-link-preview-title')?.textContent, '<img src=x onerror=alert(2)>');
            assert.equal(safeRoot.querySelector('.chat-link-preview-desc')?.textContent, '<script>alert(3)</script>');
        } finally {
            dom.window.close();
        }
    });

    it('renders full message bubbles without activating injected text, file, or preview markup', () => {
        const { dom, hooks } = loadHooks();
        try {
            const messageEl = hooks.createMessageEl({
                id: 501,
                seq: 9,
                userId: 42,
                username: 'attacker',
                displayName: 'Attacker <svg onload=alert(1)>',
                avatarUrl: 'javascript:alert(7)',
                role: 'animator',
                createdAt: '2026-05-11T12:00:00.000Z',
                content: 'Look <img src=x onerror=alert(1)> https://safe.example/" onclick="alert(2)',
                metadata: {
                    file: {
                        url: 'javascript:alert(3)',
                        name: 'payload <script>alert(4)</script>.pdf',
                        size: 1024
                    },
                    linkPreview: {
                        url: 'https://preview.example/safe',
                        title: '<script>alert(5)</script>',
                        description: '<img src=x onerror=alert(6)>'
                    }
                },
                reactions: []
            }, false);

            assertNoExecutableNodes(messageEl);
            assert.equal(messageEl.querySelector('.chat-bubble-content img'), null);
            assert.equal(messageEl.querySelector('.chat-avatar img'), null);
            assert.equal(messageEl.querySelector('.chat-avatar .crm-person-avatar-initials')?.textContent, 'A<');
            assert.equal(messageEl.querySelector('.chat-bubble-username')?.title, 'Attacker <svg onload=alert(1)>');
            assert.equal(messageEl.querySelector('a.chat-file-attachment')?.getAttribute('href'), '');
            assert.equal(messageEl.querySelector('.chat-file-name')?.textContent, 'payload <script>alert(4)</script>.pdf');
            assert.equal(messageEl.querySelector('.chat-link-preview-title')?.textContent, '<script>alert(5)</script>');
            assert.equal(messageEl.querySelector('.chat-link-preview-desc')?.textContent, '<img src=x onerror=alert(6)>');
        } finally {
            dom.window.close();
        }
    });
});

// Old rows may hold anything, whatever the server accepts now: the page shows it as text.
describe('chat shows stored values as text', () => {
    const EVIL = '"><img src=x onerror=alert(1)>';
    // One word: a name of several words is shortened to «Ім'я П.» before it is shown.
    const EVIL_NAME = '<img/src=x/onerror=alert(1)>';

    function assertTextOnly(root) {
        assertNoExecutableNodes(root);
        assert.equal(root.querySelector('img[src="x"]'), null);
        root.querySelectorAll('*').forEach((el) => {
            for (const attr of el.attributes) {
                if (/^on/i.test(attr.name)) assert.doesNotMatch(attr.value, /alert/, el.outerHTML);
            }
        });
    }

    it('in reactions, message ids, guardian buttons, names, quotes and files', () => {
        const { dom, hooks } = loadHooks();
        try {
            const el = hooks.createMessageEl({
                id: 5, seq: 5, userId: EVIL, username: EVIL, displayName: EVIL, role: EVIL,
                content: EVIL, createdAt: '2026-12-17T09:00:00.000Z',
                replyTo: 4, replyContent: EVIL, replyUsername: EVIL,
                reactions: [{ emoji: EVIL, userId: 1, username: EVIL }, { emoji: '__proto__', userId: 1, username: 'a' }],
                metadata: {
                    forwarded: { fromUser: EVIL, fromChannel: EVIL },
                    linkPreview: { url: 'https://example.test/', title: EVIL, siteName: EVIL, description: EVIL },
                    file: { name: EVIL + '.webm', url: '/api/chat/uploads/x' }
                }
            }, false);
            assertTextOnly(el);
            const chips = el.querySelectorAll('.chat-reaction-chip');
            assert.equal(chips.length, 2);
            assert.equal(chips[0].dataset.emoji, EVIL);
            assert.ok(chips[0].textContent.startsWith(EVIL));
            assert.equal(el.querySelector('.chat-online-dot').dataset.userId, EVIL);
        } finally {
            dom.window.close();
        }
    });

    it('in the typing line', () => {
        const { dom, hooks } = loadHooks();
        try {
            dom.window.document.body.insertAdjacentHTML('beforeend', '<div id="chatHeaderDesc"></div>');
            hooks.reliableSend.setSession(1, { id: 7, name: 'A', type: 'public' });
            hooks.receive.handleChatEvent({ eventType: 'chat:typing', payload: { channelId: 7, userId: 2, username: EVIL_NAME } });
            const line = dom.window.document.getElementById('chatHeaderDesc');
            assertTextOnly(line);
            assert.ok(line.textContent.includes(EVIL_NAME));
        } finally {
            dom.window.close();
        }
    });

    it('in a person profile, and only a hex colour reaches the style', async () => {
        const { dom, hooks } = loadHooks('<div id="chatInfoPanel"><h3 id="chatInfoPanelTitle"></h3><div id="chatInfoPanelBody"></div></div>');
        try {
            dom.window.fetch = async () => new Response(JSON.stringify({
                id: 9, username: EVIL, displayName: EVIL, role: EVIL, department: EVIL, position: EVIL, phone: EVIL, telegram: EVIL,
                avatarColor: 'red" onclick="alert(1)', joinedAt: '2026-01-01T00:00:00.000Z'
            }), { status: 200, headers: { 'content-type': 'application/json' } });
            await hooks.showUserProfile(9);
            const body = dom.window.document.getElementById('chatInfoPanelBody');
            assertTextOnly(body);
            assert.equal(body.querySelector('[data-tasks-user]').dataset.tasksUser, EVIL);
            assert.equal(body.querySelector('.chat-profile-avatar').getAttribute('style'), null);
            assert.equal(body.querySelector('.chat-profile-avatar').getAttribute('onclick'), null);
        } finally {
            dom.window.close();
        }
    });
});
