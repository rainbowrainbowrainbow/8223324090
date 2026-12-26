'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ChatComposer = require('../js/chat-composer.js');
const chatPage = fs.readFileSync(path.join(ROOT, 'js/chat-page.js'), 'utf8');
const chatHtml = fs.readFileSync(path.join(ROOT, 'chat.html'), 'utf8');

function memoryStorage() {
    const data = new Map();
    return {
        getItem: key => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => { data.set(key, String(value)); },
        removeItem: key => { data.delete(key); },
        dump: () => Object.fromEntries(data)
    };
}

function makeStore(userRef = { id: 7 }, storage = memoryStorage(), clock = { now: 1000 }) {
    const store = ChatComposer.createStore({
        storage,
        getUserId: () => userRef.id,
        now: () => clock.now
    });
    return { store, storage, userRef, clock };
}

describe('ChatComposer store: one state per conversation', () => {
    it('keeps text, file, reply, edit mode and self-destruct apart per channel', () => {
        const { store } = makeStore();
        const fileX = { name: 'x.png' };
        store.save(store.channelKey(1), {
            text: 'draft in X', file: fileX, reply: { id: 5 },
            edit: { id: 99, channelId: 1 }, preEditText: 'older draft', selfDestruct: 10
        });

        const y = store.load(store.channelKey(2));
        assert.deepEqual(
            { text: y.text, file: y.file, reply: y.reply, edit: y.edit, selfDestruct: y.selfDestruct },
            { text: '', file: null, reply: null, edit: null, selfDestruct: null },
            'a chat that was never touched starts clean'
        );

        const x = store.load(store.channelKey(1));
        assert.equal(x.text, 'draft in X');
        assert.equal(x.file, fileX);
        assert.deepEqual(x.reply, { id: 5 });
        assert.deepEqual(x.edit, { id: 99, channelId: 1 });
        assert.equal(x.preEditText, 'older draft');
        assert.equal(x.selfDestruct, 10);
    });

    it('keeps a thread draft separate from its channel draft', () => {
        const { store } = makeStore();
        store.save(store.channelKey(3), { text: 'channel text' });
        store.save(store.threadKey(3), { text: 'thread text' });
        assert.equal(store.load(store.channelKey(3)).text, 'channel text');
        assert.equal(store.load(store.threadKey(3)).text, 'thread text');
    });

    it('drops the entry when the state becomes empty', () => {
        const { store, storage } = makeStore();
        store.save('c:1', { text: 'hello' });
        assert.deepEqual(store.keys(), ['c:1']);
        store.save('c:1', { text: '' });
        assert.deepEqual(store.keys(), []);
        assert.equal(storage.dump()[ChatComposer.STORAGE_PREFIX + '7'], undefined);
    });

    it('ignores an empty key instead of storing under "undefined"', () => {
        const { store } = makeStore();
        store.save(store.channelKey(null), { text: 'lost' });
        assert.deepEqual(store.keys(), []);
        assert.equal(store.load('').text, '');
    });
});

describe('ChatComposer store: persistence per user', () => {
    it('restores the text, the quote and the file name after a reload but never the bytes or edit mode', () => {
        const storage = memoryStorage();
        const first = makeStore({ id: 7 }, storage).store;
        first.save('c:1', { text: 'unsent', file: { name: 'a.pdf' }, reply: { id: 2 } });
        first.save('c:2', { text: 'edited text', edit: { id: 4 }, preEditText: 'before edit' });

        const afterReload = makeStore({ id: 7 }, storage).store.load('c:1');
        assert.equal(afterReload.text, 'unsent');
        assert.equal(afterReload.file, null);
        assert.equal(afterReload.missingFile, 'a.pdf');
        assert.equal(afterReload.edit, null);
        assert.equal(afterReload.reply.id, 2);
        const editChat = makeStore({ id: 7 }, storage).store.load('c:2');
        assert.equal(editChat.edit, null);
        assert.equal(editChat.text, 'before edit');
    });

    it('persists the draft from before an edit, not the text of the edited message', () => {
        const storage = memoryStorage();
        const first = makeStore({ id: 7 }, storage).store;
        first.save('c:1', { text: 'old message text', edit: { id: 4 }, preEditText: 'my real draft' });

        assert.equal(first.load('c:1').text, 'old message text', 'memory keeps the edit text');
        assert.equal(makeStore({ id: 7 }, storage).store.load('c:1').text, 'my real draft');
    });

    it('does not show one user the draft of another user', () => {
        const storage = memoryStorage();
        const userRef = { id: 7 };
        const { store } = makeStore(userRef, storage);
        store.save('c:1', { text: 'secret for 7' });

        userRef.id = 8;
        assert.equal(store.load('c:1').text, '', 'in-memory state is dropped when the user changes');
        store.save('c:1', { text: 'for 8' });

        userRef.id = 7;
        assert.equal(store.load('c:1').text, 'secret for 7');
        const buckets = Object.keys(storage.dump()).sort();
        assert.deepEqual(buckets, [ChatComposer.STORAGE_PREFIX + '7', ChatComposer.STORAGE_PREFIX + '8']);
    });

    it('forgets drafts older than 30 days', () => {
        const storage = memoryStorage();
        const clock = { now: 1000 };
        makeStore({ id: 7 }, storage, clock).store.save('c:1', { text: 'old' });
        clock.now += ChatComposer.MAX_AGE_MS + 1;
        assert.equal(makeStore({ id: 7 }, storage, clock).store.load('c:1').text, '');
    });

    it('keeps at most MAX_DRAFTS conversations, newest first', () => {
        const { store, storage, clock } = makeStore();
        for (let i = 0; i < ChatComposer.MAX_DRAFTS + 5; i += 1) {
            clock.now += 1;
            store.save('c:' + i, { text: 'draft ' + i });
        }
        const bucket = JSON.parse(storage.dump()[ChatComposer.STORAGE_PREFIX + '7']);
        assert.equal(Object.keys(bucket).length, ChatComposer.MAX_DRAFTS);
        assert.ok(bucket['c:' + (ChatComposer.MAX_DRAFTS + 4)], 'the newest draft survives');
        assert.equal(bucket['c:0'], undefined, 'the oldest draft is dropped');
    });

    it('survives broken JSON in storage', () => {
        const storage = memoryStorage();
        storage.setItem(ChatComposer.STORAGE_PREFIX + '7', '{not json');
        const { store } = makeStore({ id: 7 }, storage);
        assert.equal(store.load('c:1').text, '');
        store.save('c:1', { text: 'ok' });
        assert.equal(store.load('c:1').text, 'ok');
    });

    it('works with no storage at all', () => {
        const store = ChatComposer.createStore({ storage: null, getUserId: () => 1 });
        store.save('c:1', { text: 'memory only' });
        assert.equal(store.load('c:1').text, 'memory only');
    });
});

describe('ChatComposer store: logout', () => {
    it('clearAll wipes memory and the persisted bucket of the user', () => {
        const { store, storage } = makeStore();
        store.save('c:1', { text: 'a' });
        store.save('t:9', { text: 'b' });
        store.clearAll();
        assert.deepEqual(store.keys(), []);
        assert.equal(store.load('c:1').text, '');
        assert.equal(storage.dump()[ChatComposer.STORAGE_PREFIX + '7'], undefined);
    });

    it('clear removes one conversation only', () => {
        const { store } = makeStore();
        store.save('c:1', { text: 'a' });
        store.save('c:2', { text: 'b' });
        store.clear('c:1');
        assert.equal(store.load('c:1').text, '');
        assert.equal(store.load('c:2').text, 'b');
    });
});

describe('ChatComposer store: the same draft in two tabs', () => {
    // Both tabs opened the chat when the shared draft said "start".
    function twoTabs() {
        const storage = memoryStorage();
        makeStore({ id: 7 }, storage).store.save('c:1', { text: 'start' });
        const a = makeStore({ id: 7 }, storage).store;
        const b = makeStore({ id: 7 }, storage).store;
        a.load('c:1');
        b.load('c:1');
        return { storage, a, b, fresh: () => makeStore({ id: 7 }, storage).store.load('c:1') };
    }

    it('a tab without edits takes the newer draft instead of overwriting it', () => {
        const { a, b, fresh } = twoTabs();
        a.save('c:1', { text: 'newer' });
        assert.equal(b.save('c:1', { text: 'start' }).adopted.text, 'newer');
        assert.equal(fresh().text, 'newer');
    });

    it('a tab without edits also follows a draft that was sent', () => {
        const { a, b, fresh } = twoTabs();
        a.save('c:1', { text: '' });
        assert.equal(b.save('c:1', { text: 'start' }).adopted.text, '');
        assert.equal(fresh().text, '');
    });

    it('two edited drafts become a conflict and neither is lost', () => {
        for (const [choice, expected] of [['mine', 'from B'], ['other', 'from A']]) {
            const { a, b, fresh } = twoTabs();
            a.save('c:1', { text: 'from A' });
            assert.equal(b.save('c:1', { text: 'from B' }).conflict.text, 'from A');
            assert.equal(fresh().text, 'from A', 'nothing is written before the choice');
            assert.equal(b.load('c:1').text, 'from B');
            assert.equal(b.load('c:1').conflict.text, 'from A');
            assert.equal(b.resolve('c:1', choice, { text: 'from B' }).text, expected);
            assert.equal(fresh().text, expected);
            assert.equal(b.save('c:1', { text: expected }), null, 'the conflict is over');
        }
    });

    // localStorage of two browser processes: B writes before it sees what A has just written.
    function writeAtOnce() {
        const tabs = twoTabs();
        const bucket = ChatComposer.STORAGE_PREFIX + 7;
        const before = tabs.storage.getItem(bucket);
        tabs.a.save('c:1', { text: 'from A' });
        tabs.storage.setItem(bucket, before);
        tabs.b.save('c:1', { text: 'from B' });
        return tabs;
    }

    it('two drafts written at the same moment are a conflict, not a silent replacement', () => {
        const { a, b } = writeAtOnce();
        assert.equal(a.save('c:1', { text: 'from A' }).conflict.text, 'from B');
        assert.equal(a.save('c:1', { text: 'from A' }).conflict.text, 'from B', 'the conflict stays until the choice');
        assert.equal(a.load('c:1').text, 'from A');
        a.resolve('c:1', 'mine', { text: 'from A' });
        assert.equal(b.save('c:1', { text: 'from B' }).adopted.text, 'from A', 'B was asked for nothing: A chose with both in view');
    });

    it('such a conflict survives a reload of the tab', () => {
        const storage = memoryStorage();
        const session = memoryStorage();
        const open = own => ChatComposer.createStore({ storage, session: own, getUserId: () => 7 });
        const a = open(session);
        const b = open(memoryStorage());
        a.load('c:1');
        b.load('c:1');
        a.save('c:1', { text: 'from A' });
        storage.setItem(ChatComposer.STORAGE_PREFIX + 7, '{}');
        b.save('c:1', { text: 'from B' });
        assert.equal(a.save('c:1', { text: 'from A' }).conflict.text, 'from B');
        const reloaded = open(session).load('c:1');
        assert.equal(reloaded.text, 'from A');
        assert.equal(reloaded.conflict.text, 'from B');
    });

    it('a tab that slept through several saves and a reload of the other one is not asked', () => {
        const { storage, a, b } = twoTabs();
        a.save('c:1', { text: 'from A' });
        b.save('c:1', { text: 'start' });
        b.save('c:1', { text: 'from A, then B' });
        b.save('c:1', { text: 'from A, then B again' });
        const reloaded = makeStore({ id: 7 }, storage).store;
        reloaded.load('c:1');
        reloaded.save('c:1', { text: 'the newest' });
        assert.equal(a.save('c:1', { text: 'from A' }).adopted.text, 'the newest');
    });

    it('saving one chat does not bring back an old copy of another', () => {
        const { a, b, storage } = twoTabs();
        a.save('c:2', { text: 'second chat' });
        b.save('c:3', { text: 'third chat' });
        const reader = makeStore({ id: 7 }, storage).store;
        assert.equal(reader.load('c:2').text, 'second chat');
        assert.equal(reader.load('c:3').text, 'third chat');
    });

    it('an empty field that never loaded the draft does not delete it', () => {
        const { storage, fresh } = twoTabs();
        makeStore({ id: 7 }, storage).store.save('c:1', {});
        assert.equal(fresh().text, 'start');
    });
});

describe('chat page wiring: switching chats never carries composer state', () => {
    it('loads the composer module before chat-page.js', () => {
        const composerAt = chatHtml.indexOf('js/chat-composer.js');
        const pageAt = chatHtml.indexOf('js/chat-page.js');
        assert.ok(composerAt > 0, 'chat.html must include js/chat-composer.js');
        assert.ok(composerAt < pageAt, 'composer module must load first');
    });

    it('saves the old chat and restores the new one inside _selectChannel', () => {
        const body = chatPage.slice(chatPage.indexOf('async function _selectChannel('));
        const select = body.slice(0, body.indexOf('// MESSAGES RENDERING'));
        const saveAt = select.indexOf('_composerSaveCurrent(');
        const switchAt = select.indexOf('_currentChannel = channel;');
        const restoreAt = select.indexOf('_composerRestore(');
        assert.ok(saveAt > -1 && saveAt < switchAt, 'old chat state is saved before _currentChannel changes');
        assert.ok(restoreAt > switchAt, 'new chat state is restored after the switch');
        assert.doesNotMatch(select, /_replyTo = null;\s*_cancelReply\(\);/, 'reply is restored per chat, not wiped');
    });

    it('remembers which channel an edit belongs to', () => {
        assert.match(chatPage, /_editingMsg = \{ id: _contextMsg\.id, el: _contextMsg\.el, channelId: /);
    });

    it('refuses to PUT an edit that belongs to another chat', () => {
        const sendBody = chatPage.slice(chatPage.indexOf('async function _sendMessage()'));
        assert.match(sendBody, /_editingMsg\.channelId/);
    });

    it('gives a refused text back to the chat it was written in, not the open one', () => {
        const restore = functionBody(chatPage, '_restoreOutboxDraft');
        assert.match(restore, /_returnTextToChannel\(\{ id: entry\.channelId \}, otherText\)/);
        assert.match(chatPage, /_resumeFailedEdit\(editChannel, failedEdit, content, err\)/);
        assert.match(chatPage, /_returnTextToChannel\(sdChannel, content\)/);
    });

    it('keeps the outbox send path and clears only the chat the text was written in', () => {
        const send = functionBody(chatPage, '_sendMessage');
        assert.match(send, /_queueOutboxEntry\(/, 'reliable send still stores the entry first');
        assert.match(send, /clientMessageId: _newClientMessageId\('msg'\)/, 'stable client message id kept');
        assert.match(send, /_composerDropSentText\(sendChannel, content, sendReply\)/);
        const drop = functionBody(chatPage, '_composerDropSentText');
        assert.match(drop, /_composerStore\.save\(key, state\)/, 'another chat draft is edited in the store, not on screen');
        const upload = functionBody(chatPage, '_uploadFile');
        assert.match(upload, /_queueOutboxEntry\(/);
        assert.match(upload, /_composerDropSentText\(channel, [^;]*, reply, file\)/);
        assert.doesNotMatch(upload, /_composerStore\.clear/, 'a newer file or text of that chat stays');
    });

    it('clears drafts on the existing crm:auth-cleared event without touching auth.js', () => {
        assert.match(chatPage, /addEventListener\('crm:auth-cleared'[\s\S]{0,200}_composerStore\.clearAll\(\)/);
    });

    it('saves drafts per user, with the id taken from the verified chat user', () => {
        assert.match(chatPage, /createStore\(\{[\s\S]{0,200}getUserId: function \(\) \{ return _currentUserId; \}/);
    });

    it('keeps a draft for the thread panel as well', () => {
        assert.match(chatPage, /_composerThreadKey\(/);
        assert.match(chatPage, /_composerStore\.save\(_composerThreadKey\(/);
    });
});

function functionBody(source, name) {
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `${name} exists`);
    let depth = 0;
    let i = source.indexOf('{', start);
    const begin = i;
    for (; i < source.length; i += 1) {
        if (source[i] === '{') depth += 1;
        else if (source[i] === '}') {
            depth -= 1;
            if (depth === 0) return source.slice(begin, i + 1);
        }
    }
    throw new Error(`${name} body not closed`);
}

describe('Escape never erases typed text', () => {
    const cancelEdit = functionBody(chatPage, '_cancelEdit');

    it('_cancelEdit gives back the pre-edit draft and only touches the box while editing', () => {
        assert.match(cancelEdit, /var wasEditing = !!_editingMsg;/);
        assert.match(cancelEdit, /if \(wasEditing && input\) \{\s*input\.value = _preEditText;/);
        assert.doesNotMatch(cancelEdit, /input\.value = '';/);
    });

    it('_startEdit remembers the draft once, so a second edit cannot overwrite it', () => {
        assert.match(chatPage, /if \(!_editingMsg\) _preEditText = input \? input\.value : '';/);
    });

    it('the textarea handler closes one thing per press and stops the page handler', () => {
        assert.match(chatPage, /if \(e\.key === 'Escape'\) \{[\s\S]{0,900}else if \(_editingMsg\) _cancelEdit\(\);[\s\S]{0,200}else if \(_replyTo\) _cancelReply\(\);[\s\S]{0,300}e\.stopPropagation\(\);/);
        assert.doesNotMatch(chatPage, /_closeMentionPopup\(\);\s*_cancelReply\(\);\s*_cancelEdit\(\);/);
    });

    it('the composer reply close button and the cancel button never clear the text', () => {
        assert.doesNotMatch(functionBody(chatPage, '_cancelReply'), /chatInput/);
    });
});

describe('mention list: Enter and Tab pick the person (audit 73)', () => {
    it('Enter with the @ list open selects instead of sending', () => {
        assert.match(chatPage, /enterPopup\.classList\.contains\('visible'\)\) _selectMention\(\);\s*else if \(_slashOpen\(\)\) _pickSlash\(\);\s*else _sendMessage\(\);/);
    });

    it('with nothing highlighted the first person is taken', () => {
        assert.match(chatPage, /querySelector\('\.chat-mention-item\.active'\) \|\| document\.querySelector\('\.chat-mention-item'\)/);
    });

    it('an inserted mention resizes the box and is saved as part of the draft', () => {
        const insert = functionBody(chatPage, '_insertMention');
        assert.match(insert, /_autoGrow\(input\);/);
        assert.match(insert, /_composerSaveSoon\(\);/);
    });
});

describe('composer layout: one row and a «+» menu', () => {
    const css = fs.readFileSync(path.join(ROOT, 'css/chat.css'), 'utf8');

    it('keeps emoji, attach, voice and send in the row; stickers, GIF and delay move into the menu', () => {
        const menu = chatHtml.match(/<div class="chat-plus-menu"[\s\S]*?<\/div>\s*<\/div>/)[0];
        for (const id of ['chatStickerBtn', 'chatGifBtn', 'chatScheduleBtn', 'chatPollBtn']) {
            assert.ok(menu.includes(`id="${id}"`), `${id} is inside the «+» menu`);
        }
        const row = chatHtml.slice(chatHtml.indexOf('<div class="chat-input-row">'));
        for (const id of ['chatPlusBtn', 'chatFileBtn', 'chatEmojiToggle', 'chatInput', 'chatVoiceBtn', 'chatSendBtn']) {
            assert.ok(row.includes(`id="${id}"`), `${id} stays in the row`);
        }
        assert.match(menu, /role="menuitem"/);
        assert.match(chatHtml, /id="chatPlusBtn"[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"/);
    });

    it('shows the microphone for an empty field and «Надіслати» for a text or a file on every width', () => {
        const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
        const shared = [
            '.chat-input-row:has(#chatInput:placeholder-shown) .chat-send-btn',
            '.chat-input-row:has(#chatInput:not(:placeholder-shown)) .chat-voice-btn',
            '.chat-input-area:has(#chatFilePreview:not([style*="none"])) .chat-voice-btn'
        ];
        for (const selector of shared) {
            const at = plain.indexOf(selector);
            assert.ok(at > 0, selector);
            const before = plain.slice(0, at);
            assert.equal(before.split('{').length, before.split('}').length, `${selector} is not limited to narrow screens`);
            assert.match(plain.slice(at, plain.indexOf('}', at)), /display: none;/);
        }
    });

    it('a narrow phone keeps the attachment and emoji in the «+» menu', () => {
        const menu = chatHtml.match(/<div class="chat-plus-menu"[\s\S]*?<\/div>\s*<\/div>/)[0];
        for (const id of ['chatFileMenuBtn', 'chatEmojiMenuBtn']) {
            assert.match(menu, new RegExp(`role="menuitem"[^>]*chat-plus-narrow[^>]*id="${id}"`));
        }
        assert.match(functionBody(chatPage, '_plusItems'), /getClientRects\(\)\.length > 0/);
    });

    it('opening a chat does not open the keyboard on a touch screen', () => {
        assert.match(functionBody(chatPage, '_selectChannel'), /if \(inputEl && !_isTouchScreen\(\)\) inputEl\.focus\(\);/);
        assert.match(functionBody(chatPage, '_composerRestore'), /if \(state\.reply\) _showReply\(state\.reply\);/);
    });

    it('does not wrap the composer into two rows on a phone', () => {
        const mobile = css.slice(css.indexOf('/* One row on phones'));
        assert.match(mobile.slice(0, 400), /flex-wrap: nowrap;/);
        assert.doesNotMatch(css, /\.chat-input-row \.chat-input \{\s*order: 1;/);
    });

    it('the menu is keyboard-operable and returns focus', () => {
        assert.match(chatPage, /e\.key === 'ArrowDown'[\s\S]{0,200}items\[\(idx \+ 1\) % items\.length\]\.focus\(\)/);
        assert.match(chatPage, /e\.key === 'Escape'\) \{[\s\S]{0,120}_closePlusMenu\(true\)/);
        assert.match(functionBody(chatPage, '_closePlusMenu'), /if \(returnFocus && _plusBtn\) _plusBtn\.focus\(\);/);
        assert.match(chatPage, /#chatEmojiToggle, #chatPlusWrap'\)\) return;/);
    });

    it('one attachment per message: a new pick replaces the pending file', () => {
        assert.match(chatPage, /_composerAttach\(_fileInput\.files\[0\]\)/);
        assert.doesNotMatch(chatHtml, /id="chatFileInput"[^>]*multiple/);
    });
});

describe('moderation is manual only on the client', () => {
    it('removes the automatic 403 texts and the appeal button', () => {
        for (const text of ['Нецензурна', 'телефонний', 'російська', 'Подати апеляцію', 'chatMuteAppeal', 'editedByGuardian', 'Порушення правил чату']) {
            assert.ok(!chatPage.includes(text), `${text} is gone`);
        }
    });

    it('still shows the mute overlay for a manual block and keeps admin actions', () => {
        assert.match(chatPage, /_showMuteCountdown\(/);
        assert.match(chatPage, /'\/api\/guardian\/mutes\/active'/);
        assert.match(chatPage, /guardian-action-btn/);
        assert.match(chatPage, /Адміністратор тимчасово обмежив/);
    });

    it('a refused send keeps the text for the person', () => {
        // A manual block keeps the message in the outbox (text stays on screen with its reason)
        // and shows the overlay; nothing is erased.
        assert.match(chatPage, /if \(kind === 'blocked'\) \{[\s\S]{0,200}state: 'blocked'[\s\S]{0,300}_checkAndShowMuteOverlay\(\);/);
    });
});
