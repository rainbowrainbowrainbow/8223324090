'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const chatPage = fs.readFileSync(path.join(ROOT, 'js/chat-page.js'), 'utf8');
const wsSource = fs.readFileSync(path.join(ROOT, 'js/ws.js'), 'utf8');
const chatRoute = fs.readFileSync(path.join(ROOT, 'routes/chat.js'), 'utf8');
const chatService = fs.readFileSync(path.join(ROOT, 'services/chatService.js'), 'utf8');
// Push delivery moved out of routes/chat.js into services/chatPush.js (d30f3594d).
const chatPush = fs.readFileSync(path.join(ROOT, 'services/chatPush.js'), 'utf8');

describe('own messages reach the author\'s other devices', () => {
    it('text, upload and ephemeral chat:message broadcasts no longer exclude the author', () => {
        assert.doesNotMatch(chatRoute, /'chat:message', \{ channelId, message \}, String\(userId\)\)/);
        // Every sending path goes through the one fanout; only a poll skips its author.
        const { SENDING_PATHS } = require('../services/chatMessageFanout');
        const skipping = Object.keys(SENDING_PATHS).filter(via => SENDING_PATHS[via].skipsAuthor);
        assert.deepEqual(skipping, ['poll']);
    });

    it('own echoes never raise unread counts, badges or sounds', () => {
        assert.match(chatPage, /if \(!isOwnMsg && !_isQuietMessage\(msg\)\) ch\.unreadCount/);
        assert.match(wsSource, /!isOwnChatMsg\) \{\s*_incrementChatBadge\(/);
    });
});

describe('channel mute', () => {
    it('sets an explicit state when the client sends one', () => {
        assert.match(chatService, /async function toggleMute\(channelId, userId, muted, until/);
        assert.match(chatService, /SET muted = COALESCE\(\$3::boolean, /);
        assert.match(chatRoute, /typeof req\.body\.muted === 'boolean'/);
    });

    it('silences sounds and push for muted channels', () => {
        assert.match(chatPage, /if \(target && target\.muted\) return false;/);
        assert.match(chatPush, /NOT \$\{mutedSql\('ccm'\)\}/);
        assert.equal(require('../services/chatMute').mutedSql('ccm'), '(COALESCE(ccm.muted, false) OR COALESCE(ccm.muted_until > NOW(), false))');
        assert.match(chatRoute, /require\('\.\.\/services\/chatPush'\)/);
    });
});

describe('message menu on touch screens', () => {
    it('opens the context menu on long press and from a "more" button', () => {
        assert.match(chatPage, /function _openMessageContextMenu\(msgEl, e\)/);
        assert.match(chatPage, /_watchMessageLongPress/);
        assert.match(chatPage, /data-action="more"/);
    });

    it('shows delete and mark-important to chat moderators like the server allows', () => {
        assert.match(chatPage, /canAccess\('chat\.messages\.moderate'\)/);
        assert.match(chatPage, /ChatUiHelpers\.messageMenuActions\(/);
        assert.doesNotMatch(chatPage, /_chatUserRole === 'admin'/);
    });
});

describe('failed sends', () => {
    it('keeps failed messages with a retry instead of losing them', () => {
        assert.match(chatPage, /function _markMessageFailed\(el, entry\)/);
        assert.match(chatPage, /Не надіслано/);
        assert.match(chatPage, /_markMessageFailed\(el, entry\)/);
        assert.match(chatPage, /_retryOutboxEntry\(clientMessageId\)/);
    });
});
