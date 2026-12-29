'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { resolveClientMessageContentType } = require('../services/chatMessageContentType');
const { loadChat, message, channel } = require('./helpers/chat-page-harness');

const ROOT = path.join(__dirname, '..');
const chatPageSource = fs.readFileSync(path.join(ROOT, 'js/chat-page.js'), 'utf8');
const chatRouteSource = fs.readFileSync(path.join(ROOT, 'routes/chat.js'), 'utf8');

describe('chat GIF and sticker message types', () => {
    it('stores plain text by default and for unknown types', () => {
        assert.equal(resolveClientMessageContentType(undefined, 'hello'), 'text');
        assert.equal(resolveClientMessageContentType('image', 'hello'), 'text');
    });

    it('accepts only GIPHY media links as GIFs', () => {
        assert.equal(resolveClientMessageContentType('gif', 'https://media2.giphy.com/media/abc/giphy.gif'), 'gif');
        assert.equal(resolveClientMessageContentType('gif', 'https://media.giphy.com/media/abc/200w.gif'), 'gif');
        assert.equal(resolveClientMessageContentType('gif', 'https://evil.example/track.gif'), null);
        assert.equal(resolveClientMessageContentType('gif', 'http://media.giphy.com/media/abc/giphy.gif'), null);
        assert.equal(resolveClientMessageContentType('gif', '🦕💃'), null);
    });

    it('accepts short emoji or https images as stickers', () => {
        assert.equal(resolveClientMessageContentType('sticker', '👍'), 'sticker');
        assert.equal(resolveClientMessageContentType('sticker', '❤️'), 'sticker');
        assert.equal(resolveClientMessageContentType('sticker', 'https://cdn.example/s/1.png'), 'sticker');
        assert.equal(resolveClientMessageContentType('sticker', 'a long sentence that is not a sticker'), null);
    });

    it('passes the resolved content type to the message service', () => {
        assert.match(chatRouteSource, /resolveClientMessageContentType\(req\.body\.contentType/);
        assert.match(chatRouteSource, /metadata: metadata \|\| null,\s*contentType\s*\}/);
    });

    it('no longer serves emoji placeholders as GIFs and reports a missing provider', () => {
        assert.doesNotMatch(chatRouteSource, /builtinGifs/);
        assert.match(chatRouteSource, /GIPHY_API_KEY/);
        assert.match(chatRouteSource, /provider: null, results: \[\]/);
    });
});

describe('chat page media behaviour', () => {
    it('sends files through the outbox and shows the upload response without a reload', () => {
        assert.match(chatPageSource, /kind: 'upload'/);
        assert.match(chatPageSource, /function _xhrUpload\(channelId, form, onProgress, path\)/);
        assert.match(chatPageSource, /ChatOutbox\.multipartBody\(fields,/);
        assert.match(chatPageSource, /_settleOutboxEntry\(entry, sent\)/);
    });

    it('keeps message appends idempotent by id', async () => {
        const chat = loadChat();
        await chat.ready;
        const ch = channel(1);
        await chat.open(ch, [message(10, 10)]);
        chat.send.appendMessage(message(11, 11));
        chat.send.appendMessage(message(11, 11));
        assert.equal(chat.doc.querySelectorAll('.chat-message[data-message-id="11"]').length, 1);
    });

    it('keeps only one composer picker open at a time', () => {
        assert.match(chatPageSource, /function _closeComposerPickers\(except\)/);
        assert.match(chatPageSource, /_closeComposerPickers\('gif'\)/);
        assert.match(chatPageSource, /_closeComposerPickers\('sticker'\)/);
        assert.match(chatPageSource, /_closeComposerPickers\('emoji'\)/);
    });

    it('defines the offline optimistic message helper it calls', () => {
        assert.match(chatPageSource, /function _appendOptimisticMessage\(content, clientMessageId, options\)/);
    });
});
