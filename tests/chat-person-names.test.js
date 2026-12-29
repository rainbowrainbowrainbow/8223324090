'use strict';

// Package 4, items 32 and 34: people are named «Сергій К.» with a job title and a photo, never by login.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadChat, message, channel } = require('./helpers/chat-page-harness');
const { shortPersonName, highlightMentions } = require('../js/chat-ui-helpers');
const { mapMessageRow } = require('../services/chatService');

const PEOPLE = [
    { id: 5, username: 'me', displayName: 'Бойко Анна', role: 'manager' },
    { id: 9, username: 'sergey', displayName: 'Коваль Сергій', shortName: 'Сергій К.', position: 'Старший аніматор', role: 'animator', avatarUrl: '/uploads/sergey.png' }
];

async function opened(messages, ch = channel(7)) {
    const chat = loadChat();
    await chat.ready;
    chat.receive.setUsers(PEOPLE);
    await chat.open(ch, messages);
    return chat;
}

describe('short person name', () => {
    it('puts the first name first, however the account stores it', () => {
        for (const [name, short] of [
            ['Коваль Сергій', 'Сергій К.'],
            ['Сергій Коваль', 'Сергій К.'],
            ['Коваль Сергій Петрович', 'Сергій К.'],
            ['Наталія Дарʼївна', 'Наталія Д.'],
            ['Іваненко Мар\'яна', 'Мар\'яна І.'],
            ['Ліза Дар', 'Ліза Д.'],
            ['Олександра-Вікторія Тестова', 'Олександра-Вікторія Т.'],
            ['Тестова Олександра-Вікторія', 'Олександра-Вікторія Т.'],
            ['Анна-Марія Тестова', 'Анна-Марія Т.'],
            ['Нечуй-Левицький Іван', 'Іван Н.'],
            ['Коваленко Іра', 'Іра К.'],
            ['Даша Коваленко', 'Даша К.'],
            ['Test Manager', 'Test M.'],
            ['Незвичне Імʼярідкісне', 'Імʼярідкісне Н.'],
            ['Chat Header QA', 'Chat Q.'],
            ['Guardian 🛡️', 'Guardian'],
            ['Сергій', 'Сергій'],
            ['', ''],
            [null, '']
        ]) assert.equal(shortPersonName(name), short, String(name));
    });

    it('trusts the name parts of the staff card over any guess', () => {
        assert.equal(shortPersonName('Роман Сергій', { givenName: 'Сергій', familyName: 'Роман' }), 'Сергій Р.');
    });
});

describe('the quote of a reply', () => {
    const quoted = {
        replyTo: 10, replyContent: 'Питання', replyUserId: 9, replyUsername: 'sergey',
        replyShortName: 'Сергій К.', replyPosition: 'Старший аніматор', replyAvatarUrl: '/uploads/sergey.png'
    };

    it('shows the photo, the short name and the job title instead of the login', async () => {
        const chat = await opened([message(11, 11, quoted)]);
        const block = chat.bubble(11).querySelector('.chat-reply-block');
        assert.equal(block.querySelector('.chat-reply-block-user').textContent, 'Сергій К. Старший аніматор');
        assert.equal(block.querySelector('.chat-reply-job').textContent, 'Старший аніматор');
        assert.match(block.querySelector('img').getAttribute('src'), /sergey\.png/);
        assert.doesNotMatch(block.textContent, /sergey/);
    });

    it('takes the missing parts from the list of people for messages kept by an older version', async () => {
        const chat = await opened([message(11, 11, { replyTo: 10, replyContent: 'Питання', replyUsername: 'sergey' })]);
        assert.equal(chat.bubble(11).querySelector('.chat-reply-block-user').textContent, 'Сергій К. Старший аніматор');
    });

    it('shows the same person above the message field and in the just sent reply', async () => {
        const chat = await opened([message(10, 10, { username: 'sergey', displayName: 'Коваль Сергій' })]);
        chat.feed.reply(10);
        assert.equal(chat.doc.getElementById('chatReplyUser').textContent, 'Сергій К. Старший аніматор');
        assert.ok(chat.doc.querySelector('#chatReplyAvatar img'));
        chat.doc.getElementById('chatInput').value = 'Відповідь';
        chat.route('POST', /\/messages$/, () => new Promise(() => {}));
        chat.send.sendMessage();
        await chat.flush();
        const own = [...chat.doc.querySelectorAll('.chat-message.own')].at(-1);
        assert.equal(own.querySelector('.chat-reply-block-user').textContent, 'Сергій К. Старший аніматор');
    });

    it('is not started by a swipe or the menu on a deleted message', async () => {
        const chat = await opened([message(10, 10, { deletedAt: '2026-12-17T10:00:00.000Z', content: '' })]);
        chat.feed.reply(10);
        assert.equal(chat.doc.getElementById('chatReplyPreview').classList.contains('visible'), false);
    });

    it('carries nothing about the author once the quoted message is deleted', () => {
        const row = {
            id: 2, reply_to: 1, reply_deleted: true, reply_username: 'sergey', reply_user_id: 9, reply_name: 'Коваль Сергій',
            reply_position: 'Аніматор', reply_avatar_url: '/a.png', reply_content: 'x'
        };
        const hidden = mapMessageRow(row);
        for (const key of ['replyUsername', 'replyUserId', 'replyShortName', 'replyPosition', 'replyAvatarUrl']) assert.equal(hidden[key], null, key);
        const shown = mapMessageRow({ ...row, reply_deleted: false });
        assert.equal(shown.replyShortName, 'Сергій К.');
        assert.equal(shown.replyUsername, 'sergey', 'the login stays for «this is my message» checks');
        assert.equal(shown.replyPosition, 'Аніматор');
    });
});

describe('the colleague card', () => {
    async function card(profile) {
        const chat = await opened([]);
        chat.route('GET', /\/users\/9\/profile/, { id: 9, username: 'sergey', displayName: 'Коваль Сергій', role: 'admin', joinedAt: '2026-01-01T00:00:00.000Z', ...profile });
        await chat.all.showUserProfile(9);
        return chat.doc.getElementById('chatInfoPanelBody');
    }

    it('shows the position and the department, not the access level', async () => {
        const body = await card({ position: 'Рецепція', department: 'Кафе' });
        assert.equal(body.querySelector('.chat-profile-role-badge').textContent, 'Рецепція');
        assert.match(body.textContent, /Кафе/);
        assert.doesNotMatch(body.textContent, /Адмін|admin/);
    });

    it('does not put the access level in place of a missing position', async () => {
        const body = await card({ position: null, department: null });
        assert.equal(body.querySelector('.chat-profile-role-badge').textContent, 'Користувач');
        assert.doesNotMatch(body.textContent, /Адмін|admin/);
    });
});

describe('logins elsewhere', () => {
    it('a mention shows the name, and the login stays in the text to edit or copy', async () => {
        const chat = await opened([message(12, 12, { userId: 5, username: 'me', content: 'Глянь, @sergey\nдякую' })]);
        assert.equal(chat.bubble(12).querySelector('.chat-mention').textContent, '@Сергій К.');
        chat.feed.edit(12);
        assert.equal(chat.doc.getElementById('chatInput').value, 'Глянь, @sergey\nдякую');
        assert.equal(highlightMentions('@nobody', () => ''), '<span class="chat-mention">@nobody</span>');
    });

    it('reactions, the chat list and the typing line name people', async () => {
        const ch = channel(7, { lastMessageAt: '2026-12-17T10:00:00.000Z', lastMessageContent: '@sergey, привіт', lastMessageContentType: 'text', lastMessageUserId: 5 });
        const chat = await opened([message(12, 12, { reactions: [{ emoji: '👍', userId: 9, username: 'sergey' }] })], ch);
        assert.equal(chat.bubble(12).querySelector('.chat-reaction-chip').title, 'Сергій К.');
        chat.receive.handleChatEvent({ eventType: 'chat:typing', payload: { channelId: 7, userId: 9, username: 'sergey' } });
        assert.equal(chat.doc.getElementById('chatHeaderDesc').textContent, 'Сергій К. друкує');
    });
});

describe('read ticks', () => {
    it('two ticks overlap instead of standing apart', () => {
        const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'chat.css'), 'utf8');
        const block = css.slice(css.indexOf('chat package 4, stream F'));
        assert.match(block, /\.chat-read-check\.read \{[^}]*letter-spacing: -\.5em/);
    });
});
