'use strict';
// One mention rule for the server (who is notified) and the page (what is highlighted).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../js/chat-ui-helpers');
const chatService = require('../services/chatService');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

const CASES = [
    ['@test.manager глянь', ['test.manager']],
    ['Привіт, @test.manager.', ['test.manager']],
    ['@test.manager, @anna-maria! @ivan_99?', ['test.manager', 'anna-maria', 'ivan_99']],
    ['(@ivan) @ivan... @ivan- ок', ['ivan']],
    ['@ivan.Дякую', ['ivan']],
    ['пошта a.b@test.com та @', []],
    ['', []],
    [null, []]
];

describe('chat mentions', () => {
    for (const [text, logins] of CASES) {
        it('finds ' + JSON.stringify(logins) + ' in ' + JSON.stringify(text), () => {
            assert.deepEqual(H.mentionedLogins(text), logins);
        });
    }

    it('highlights the whole login and leaves the full stop outside', () => {
        assert.equal(
            H.highlightMentions('Дивись, @test.manager. &quot;@ivan&quot;'),
            'Дивись, <span class="chat-mention">@test.manager</span>. &quot;<span class="chat-mention">@ivan</span>&quot;'
        );
    });

    it('notifies the channel member whose login has a dot', async () => {
        const stored = [];
        const db = {
            async query(sql, params) {
                if (/INSERT INTO chat_mentions/.test(sql)) { stored.push(params); return { rows: [] }; }
                const users = [{ id: 3, username: 'test' }, { id: 4, username: 'test.manager' }, { id: 5, username: 'author' }];
                return { rows: users.filter((user) => params[0].includes(user.username)) };
            }
        };
        const ids = await chatService.storeMentions(db, { messageId: 9, channelId: 1, userId: 5, content: '@test.manager, @author глянь.' });
        assert.deepEqual(ids, [4], 'not "test", and not the author');
        assert.deepEqual(stored, [[9, 4, null]], 'an ordinary mention never enters the reminder ladder');
        stored.length = 0;
        await chatService.storeMentions(db, { messageId: 9, channelId: 1, userId: 5, content: '@test.manager глянь', urgent: true });
        assert.deepEqual(stored, [[9, 4, 0]], 'an urgent one starts at step 0');
    });

    it('has no second parser on either side', () => {
        for (const file of ['js/chat-page.js', 'services/chatService.js', 'routes/chat.js']) {
            assert.doesNotMatch(read(file), /\\B@\(/, file);
        }
        assert.equal(read('js/chat-page.js').match(/highlightMentions\(/g).length, 2);
        const html = read('chat.html');
        assert.ok(html.indexOf('js/chat-ui-helpers.js') < html.indexOf('js/chat-page.js'));
    });
});
