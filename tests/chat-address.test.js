const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadChat, channel } = require('./helpers/chat-page-harness');

async function boot(url, channels) {
    const chat = loadChat({ url });
    await chat.ready;
    channels.forEach((ch) => chat.serve(ch));
    chat.route('GET', /\/api\/chat\/channels$/, channels);
    chat.route('GET', /\/api\/chat\/users$/, []);
    await chat.feed.init();
    await chat.flush();
    return chat;
}

describe('chat address', () => {
    it('follows the open conversation, so a reload returns to it', async () => {
        const list = [channel(1), channel(2)];
        const chat = await boot('https://event-genix.test/chat?panel=x', list);
        assert.equal(chat.window.location.search, '?panel=x&channelId=1');
        const entries = chat.window.history.length;

        await chat.receive.selectChannel(chat.receive.channels()[1]);
        assert.equal(chat.window.location.search, '?panel=x&channelId=2');
        assert.equal(chat.window.history.length, entries, 'switching adds no extra Back step');

        const again = await boot(chat.window.location.href, list);
        assert.equal(again.receive.currentChannel().id, 2);
    });

    it('is put right after a closed panel steps back to an older entry', async () => {
        const chat = await boot('https://event-genix.test/chat?channelId=1', [channel(1), channel(2)]);
        const { window } = chat;
        window.history.pushState({ spare: true }, '', window.location.href);
        await chat.receive.selectChannel(chat.receive.channels()[1]);
        const back = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
        window.history.back();
        await back;
        assert.equal(window.location.search, '?channelId=2');
    });

    it('refuses a conversation that is not in the list and names nothing', async () => {
        const chat = await boot('https://event-genix.test/chat?channelId=99', [channel(1)]);
        assert.equal(chat.receive.currentChannel(), null);
        assert.equal(chat.window.location.search, '?channelId=99');
        const text = chat.doc.getElementById('chatMessagesArea').textContent;
        assert.match(text, /Діалог не знайдено/);
        assert.doesNotMatch(text, /99|Канал/);
        assert.equal(chat.sent('GET', /\/channels\/99/).length, 0);
    });

    it('does not hold a refreshed list on the old conversation', async () => {
        const chat = await boot('https://event-genix.test/chat?channelId=1', [channel(1), channel(2)]);
        const created = channel(3);
        chat.serve(created);
        chat.route('GET', /\/api\/chat\/channels$/, [channel(1), channel(2), created]);
        chat.feed.rememberPendingOpen(3);
        await chat.feed.loadChannels();
        await chat.flush();
        assert.equal(chat.receive.currentChannel().id, 3);
        assert.equal(chat.window.location.search, '?channelId=3');

        // The open conversation is gone (archived): the first one in the list opens instead of an error.
        chat.route('GET', /\/api\/chat\/channels$/, [channel(1), channel(2)]);
        await chat.feed.loadChannels();
        await chat.flush();
        assert.equal(chat.receive.currentChannel().id, 1);
    });
});
