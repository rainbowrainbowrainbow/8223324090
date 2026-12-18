'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const profileSource = fs.readFileSync(path.join(ROOT, 'js/profile-page.js'), 'utf8');
const wsSource = fs.readFileSync(path.join(ROOT, 'js/ws.js'), 'utf8');

function extractFunction(source, name) {
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `${name} exists`);
    let depth = 0;
    for (let i = source.indexOf('{', start); i < source.length; i += 1) {
        if (source[i] === '{') depth += 1;
        if (source[i] === '}') {
            depth -= 1;
            if (depth === 0) return source.slice(start, i + 1);
        }
    }
    throw new Error(`${name} is not closed`);
}

describe('profile sign-out keeps the unsent chat warning', () => {
    it('the "no business" sign-out button goes through requestLogout', () => {
        assert.doesNotMatch(profileSource, /onclick="logout\(\)"/);
        const ctx = { calls: [], logout() { ctx.calls.push('logout'); } };
        vm.runInNewContext(`${extractFunction(profileSource, 'profileSignOut')}; profileSignOut();`, ctx);
        assert.deepEqual(ctx.calls, ['logout'], 'falls back to logout without requestLogout');
        const ctx2 = {
            calls: [],
            logout() { ctx2.calls.push('logout'); },
            requestLogout() { ctx2.calls.push('requestLogout'); }
        };
        vm.runInNewContext(`${extractFunction(profileSource, 'profileSignOut')}; profileSignOut();`, ctx2);
        assert.deepEqual(ctx2.calls, ['requestLogout']);
    });

    it('revoking all sessions names unsent chat messages before the sessions end', () => {
        const body = extractFunction(profileSource, 'revokeProfileSessions');
        assert.match(body, /readUnsentChatCount/);
        assert.ok(body.indexOf('readUnsentChatCount') < body.indexOf('confirmModal('), 'warning is part of the confirmation');
        assert.match(body, /невідправлених/);
    });
});

describe('ws.js recognises the chat page on both of its addresses', () => {
    it('treats /chat and /chat.html as the chat page', () => {
        const ctx = {};
        vm.runInNewContext(`${extractFunction(wsSource, '_isChatPagePath')}; this.f = _isChatPagePath;`, ctx);
        for (const p of ['/chat', '/chat/', '/chat.html', '/CHAT.html']) assert.equal(ctx.f(p), true, p);
        for (const p of ['/', '/chat-settings.html', '/chats', '/profile.html', '', undefined]) assert.equal(ctx.f(p), false, String(p));
        assert.doesNotMatch(wsSource, /pathname !== '\/chat'/);
    });
});
