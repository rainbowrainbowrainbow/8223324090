'use strict';
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const src = read('js/chat-page.js');
const pick = name => src.match(new RegExp('^    (?:async )?function ' + name + '\\([\\s\\S]*?^    }', 'm'))[0];

test('chat and thread apply the same trimmed UTF-16 length before sending or clearing a draft', async () => {
    const serverMax = Number(read('routes/chat.js').match(/const CHAT_TEXT_MAX = (\d+)/)[1]);
    const noop = () => {};
    for (const action of ['_sendThreadReply', '_sendMessage']) {
        const input = { value: '' };
        const sent = [], notes = [];
        const ctx = vm.createContext({
            document: { getElementById: () => input, querySelector: () => null },
            showNotification: (s, type) => notes.push(type),
            _threadInput: input, _currentThreadId: 5, _currentChannel: { id: 7 },
            _stableSendKey: () => 'key', _forgetStableSendKey: noop, _composerSaveThread: noop,
            _appendThreadMessage: noop, _paintDraft: noop,
            _apiTimed: async (_, path, body) => { sent.push(body.content); return {}; },
            _pendingFile: null, _missingFile: false, _emojiPanelOpen: false, _editingMsg: null,
            _sendInFlight: false, _selfDestructMode: null, _replyTo: null,
            _isAssistantDialogChannel: () => false, _newClientMessageId: () => 'key',
            _composerKeepExpanded: () => false, _composerUrgentMention: () => false,
            _queueOutboxEntry: async entry => sent.push(entry.body.content), _replyPreview: () => ({}),
            _composerDropSentText: noop, _closeMentionPopup: noop, _sendOutboxEntry: noop
        });
        vm.runInContext(src.slice(src.indexOf('var MESSAGE_TEXT_MAX'), src.indexOf('var LONG_MESSAGE_CHARS'))
            + pick('_rejectOversizeMessage') + '\n' + pick(action), ctx);
        assert.equal(ctx.MESSAGE_TEXT_MAX, serverMax);
        for (const value of ['а'.repeat(serverMax + 1), '😀'.repeat(2001)]) {
            input.value = value;
            await ctx[action]();
            assert.equal(input.value, value);
            assert.equal(sent.length, 0);
        }
        assert.deepEqual(notes, ['error', 'error']);
        input.value = '   ';
        await ctx[action]();
        assert.equal(sent.length, 0);
        input.value = ' ' + '😀'.repeat(2000) + ' ';
        await ctx[action]();
        assert.deepEqual(sent, ['😀'.repeat(2000)]);
    }
});
