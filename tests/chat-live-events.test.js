'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wsSource = fs.readFileSync(path.join(ROOT, 'js/ws.js'), 'utf8');
const chatPageSource = fs.readFileSync(path.join(ROOT, 'js/chat-page.js'), 'utf8');
const chatNotesSource = fs.readFileSync(path.join(ROOT, 'js/chat-notes.js'), 'utf8');
const accessSource = fs.readFileSync(path.join(ROOT, 'services/websocketEventAccess.js'), 'utf8');

function allowedChatEvents() {
    const match = accessSource.match(/const CHAT_EVENTS = new Set\(\[([\s\S]*?)\]\)/);
    assert.ok(match, 'CHAT_EVENTS set not found');
    return [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
}

describe('chat live events reach the chat page', () => {
    it('ws.js forwards every chat event the server may deliver', () => {
        const missing = allowedChatEvents().filter(type => !wsSource.includes(`case '${type}':`));
        assert.deepEqual(missing, []);
    });

    it('ws.js forwards user status to the chat page and publishes the parkws bus', () => {
        assert.match(wsSource, /case 'user:status':/);
        assert.match(wsSource, /document\.dispatchEvent\(new CustomEvent\('parkws'/);
    });

    it('own read position does not mark own messages as read', () => {
        assert.match(chatPageSource, /String\(r\.userId\) !== String\(currentUserId\)/);
        assert.match(chatPageSource, /function _onReadReceipt\(payload\) \{[\s\S]{0,300}String\(payload\.userId\) === String\(_currentUserId\)\) return;/);
    });

    it('notes and moderation commands call their real APIs', () => {
        assert.doesNotMatch(chatPageSource, /\.\.\/\.\.\/api\/notes/);
        assert.match(chatNotesSource, /deps\.api\(draft\.noteId \? 'PUT' : 'POST', '\/api\/notes'/);
        assert.doesNotMatch(chatNotesSource, /\.\.\/\.\.\/api\/notes/);
        assert.match(chatPageSource, /_api\('POST', '\/api\/guardian\/command'/);
        assert.match(chatPageSource, /var url = \/\^\\\/api\\\/\/\.test\(path\) \? path : API_BASE \+ path;/);
    });
});
