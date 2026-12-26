'use strict';
// Owner-reported chat problems (2026-12-11): list preview, message times, delete,
// split unread badges, video upload, input scrollbar, channel initials.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const storage = require('../services/chatUploadStorage');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const chatPage = read('js/chat-page.js');
const chatCss = read('css/chat.css');
const wsSource = read('js/ws.js');
const sidebar = read('js/components/sidebar.js');
const sidebarCss = read('css/sidebar-column.css');
const chatRoute = read('routes/chat.js');
const chatService = read('services/chatService.js');

function upload(name, mimetype, size) {
    return { originalname: name, mimetype, size, buffer: Buffer.alloc(Math.min(size, 16), 1) };
}

describe('conversation list preview', () => {
    it('updates the list for the open conversation and own sends, not only other channels', () => {
        assert.match(chatPage, /function _noteChannelLastMessage\(msg\)/);
        assert.match(chatPage, /_addLinkPreviews\(msgEl\);\s*_noteChannelLastMessage\(msg\);/);
    });

    it('server returns the latest visible message as one consistent row', () => {
        assert.match(chatService, /LEFT JOIN LATERAL \(/);
        assert.match(chatService, /lastMessageUserId: row\.last_message_user_id/);
        assert.match(chatService, /lastMessageContentType: row\.last_message_content_type/);
    });

    it('channel initials never split an emoji into a replacement character', () => {
        assert.doesNotMatch(chatPage, /ch\.name\.charAt\(1\)/);
        const fn = chatPage.slice(chatPage.indexOf('function _channelInitial'), chatPage.indexOf('function _channelPreviewText'));
        const channelInitial = new Function(fn + '; return _channelInitial;')();
        assert.equal(channelInitial('🎉 2026-06-16 Гра'), '2');
        assert.equal(channelInitial('# Помічник'), 'П');
        assert.equal(channelInitial('#команда'), 'К');
        assert.equal(channelInitial('🎉'), '#');
    });
});

describe('message times', () => {
    it('groups only within a few minutes and keeps the time on grouped messages', () => {
        assert.match(chatPage, /GROUP_WINDOW_MS = 5 \* 60 \* 1000/);
        assert.match(chatCss, /\.chat-message\.grouped \.chat-bubble-header > :not\(\.chat-bubble-time, \.chat-bubble-edited\)/);
        assert.doesNotMatch(chatCss, /\.chat-message\.grouped \.chat-bubble-header \{\s*display: none;/);
        assert.match(chatPage, /<time class="chat-bubble-time" datetime=/);
    });
});

describe('message delete', () => {
    it('offers delete on own messages in the hover bar and clears media too', () => {
        assert.match(chatPage, /data-action="delete" title="Видалити"/);
        assert.match(chatPage, /function _showMessageDeleted\(msgEl\)/);
        assert.match(chatPage, /String\(payload\.channelId\) !== String\(_currentChannel\.id\)/);
    });
});

describe('unread badges', () => {
    it('server splits unread into direct and group chats, muted excluded', () => {
        assert.match(chatRoute, /dmChannelIds,\s*mutedChannelIds/);
        assert.match(chatService, /kinds\[r\.channel_id\] = \{ dm: Boolean\(r\.is_dm\), muted: Boolean\(r\.muted\) \}/);
    });

    it('ws publishes ChatState even without the legacy badge element', () => {
        assert.match(wsSource, /window\.ChatState = \{/);
        assert.match(wsSource, /directUnread: _chatState\.direct/);
        assert.match(wsSource, /'chat:unread-changed'/);
        assert.match(wsSource, /addEventListener\('chat:unread-refresh'/);
    });

    it('sidebar renders two chat badges with different looks', () => {
        assert.match(sidebar, /data-badge-type="unread_direct"/);
        assert.match(sidebar, /data-badge-type="unread_groups"/);
        assert.match(sidebar, /addEventListener\('chat:unread-changed'/);
        assert.match(sidebar, /sbn-badge is-red" data-badge-type="unread_direct"/, 'direct messages use the red badge');
        assert.match(sidebarCss, /\.sbn-badge\.is-red\s*\{/);
    });
});

describe('video upload', () => {
    it('stores mp4 as video and refuses oversize uploads with a clear 413', () => {
        const mp4 = storage.prepareChatUploadBlob(upload('clip.mp4', 'video/mp4', 5 * 1024 * 1024), { channelId: 3 });
        assert.equal(mp4.kind, 'video');
        assert.throws(
            () => storage.prepareChatUploadBlob(upload('big.mp4', 'video/mp4', 17 * 1024 * 1024), { channelId: 3 }),
            err => err.statusCode === 413 && /10 МБ/.test(err.message)
        );
    });

    it('route answers size refusals with 413, not 500', () => {
        assert.match(chatRoute, /err\.statusCode === 400 \|\| err\.statusCode === 413/);
    });

    it('chat renders a tap-to-play video card', () => {
        assert.match(chatPage, /class="chat-video-attachment"/);
        // The player itself: tests/chat-media-playback.test.js.
        assert.match(read('chat.html'), /js\/chat-video\.js\?v=[^"]+" defer><\/script>[\s\S]*js\/chat-page\.js/);
    });
});

describe('composer', () => {
    it('one-line input shows no scrollbar until it reaches max height', () => {
        assert.match(chatCss, /\.chat-input \{[\s\S]*?overflow-y: hidden;/);
        assert.match(chatPage, /textarea\.style\.overflowY = wanted > 150 \? 'auto' : 'hidden';/);
    });
});

describe('CRM menu on a phone on its side', () => {
    it('keeps the page header, the only place of the ☰ button, in the chat', () => {
        const hidden = sidebarCss.match(/[^{}]*\.sidebar-nav ~ \.header:not\(:has\(\.assistant-rail-mounted\)\)\s*\{\s*display: none;/);
        assert.ok(hidden, 'the strip above the page is hidden on a computer');
        assert.match(hidden[0], /:not\(\.chat-phone-layout\)/);
    });
});
