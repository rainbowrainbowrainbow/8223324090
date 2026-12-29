'use strict';

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const {
    createChatPush,
    buildChatPushPayload,
    buildTaskPushPayload,
    messagePreview,
    CHAT_PUSH_BODY,
    TASK_PUSH_TITLE
} = require('../services/chatPush');

const SECRET_TEXT = 'Пароль від сейфу 4815 і адреса клієнта';

function fakePool({ subs = [], channel = null, avatar = null, hiders = [] } = {}) {
    const queries = [];
    return {
        queries,
        async query(sql, params) {
            queries.push({ sql, params });
            if (/push_hide_text/.test(sql)) {
                if (hiders instanceof Error) throw hiders;
                return { rows: hiders.filter((id) => params[0].includes(id)).map((id) => ({ user_id: id })) };
            }
            if (/FROM push_subscriptions ps/.test(sql)) return { rows: subs };
            if (/avatar_url/.test(sql)) {
                if (avatar instanceof Error) throw avatar;
                return { rows: avatar ? [{ avatar_url: avatar }] : [] };
            }
            if (/FROM chat_channels/.test(sql)) return { rows: channel ? [channel] : [] };
            if (/FROM push_subscriptions WHERE user_id/.test(sql)) return { rows: subs };
            return { rows: [] };
        }
    };
}

function fakeWebpush() {
    const sent = [];
    return {
        sent,
        generateVAPIDKeys: () => ({ publicKey: 'pub', privateKey: 'priv' }),
        setVapidDetails() {},
        async sendNotification(sub, payload, options) {
            sent.push({ sub, payload: JSON.parse(payload), options });
        }
    };
}

function silentLog() {
    return { warn() {}, error() {}, info() {} };
}

describe('chat push payload privacy', () => {
    it('says only that there is a message when no preview is given', () => {
        const payload = buildChatPushPayload({
            channelId: 12,
            channel: { id: 12, name: 'Адміни', is_dm: false },
            senderName: 'Олена'
        });
        assert.equal(payload.title, 'Олена в Адміни');
        assert.equal(payload.body, CHAT_PUSH_BODY);
        assert.equal(payload.tag, 'chat-12');
        assert.equal(payload.renotify, true);
        assert.equal(payload.url, '/chat.html?channelId=12');
        assert.equal(payload.v, 1);
        assert.ok(!('content' in payload));
        assert.ok(!('preview' in payload));
    });

    it('says only who wrote for a direct message', () => {
        const payload = buildChatPushPayload({ channelId: 7, channel: { id: 7, name: 'dm-1-2', is_dm: true }, senderName: 'Іван' });
        assert.equal(payload.title, 'Іван');
        assert.equal(payload.body, 'Особисте повідомлення');
        assert.equal(payload.tag, 'chat-7');
    });

    it('hides the name of a channel linked to a client record', () => {
        const payload = buildChatPushPayload({
            channelId: 9,
            channel: { id: 9, name: 'Бронь Петренко 12.01', is_dm: false, linked_entity_type: 'booking' },
            senderName: 'Олена'
        });
        assert.equal(payload.title, 'Олена в робочому чаті');
        assert.ok(!JSON.stringify(payload).includes('Петренко'));
    });

    it('names an unknown sender and shortens long names', () => {
        assert.equal(buildChatPushPayload({ channelId: 1, channel: { id: 1, name: 'Кухня' } }).title, 'Колега в Кухня');
        const long = buildChatPushPayload({ channelId: 1, channel: { id: 1, name: 'к'.repeat(90) }, senderName: 'О'.repeat(90) }).title;
        assert.equal(long.length, 60 + 3 + 40);
    });

    it('takes the photo only from our own uploads', () => {
        const icon = (senderAvatar) => buildChatPushPayload({ channelId: 1, senderName: 'А', senderAvatar }).icon;
        assert.equal(icon('/uploads/profile-avatars/olena-1.jpg'), '/uploads/profile-avatars/olena-1.jpg');
        for (const bad of ['https://evil.test/a.png', '//evil.test/a.png', '/uploads/profile-avatars/../chat/secret.png', '/uploads/chat/a.png', '', null]) {
            assert.equal(icon(bad), undefined, String(bad));
        }
    });

    it('gives every conversation its own tag', () => {
        const a = buildChatPushPayload({ channelId: 1, senderName: 'A' });
        const b = buildChatPushPayload({ channelId: 2, senderName: 'A' });
        assert.notEqual(a.tag, b.tag);
    });

    it('previews text in one short line, names media and never quotes a vanishing message', () => {
        assert.equal(messagePreview({ content: 'Привіт', contentType: 'text' }), 'Привіт');
        assert.ok([...messagePreview({ content: 'я'.repeat(500) })].length <= 141);
        assert.equal(messagePreview({ content: SECRET_TEXT, expiresAt: '2026-12-26T10:00:00Z' }), '');
        assert.equal(messagePreview({ content: SECRET_TEXT, metadata: { ephemeral: true } }), '');
        const voice = messagePreview({ content: '/uploads/chat/a.webm', contentType: 'voice' });
        assert.ok(voice && !voice.includes('/uploads'));
    });

    it('names the task when the title may be shown', () => {
        assert.equal(buildTaskPushPayload({ taskId: 55, taskTitle: 'Замовити торт', actorName: 'Марія' }).body, 'Замовити торт · від Марія');
    });

    it('builds a task push without the task title', () => {
        const payload = buildTaskPushPayload({ taskId: 55, actorName: 'Марія', businessContext: 'park' });
        assert.equal(payload.title, TASK_PUSH_TITLE);
        assert.equal(payload.body, 'Нова задача від Марія');
        assert.equal(payload.tag, 'task-55');
        assert.equal(payload.url, '/profile?tab=myday&pushTask=55&businessContext=park');
        assert.equal(payload.taskId, 55);
    });

    it('drops an unsafe business context from the task url', () => {
        const payload = buildTaskPushPayload({ taskId: 3, actorName: 'X', businessContext: 'park&evil=1' });
        assert.equal(payload.url, '/profile?tab=myday&pushTask=3');
    });
});

describe('task assignment push', () => {
    it('asks chatPush for a task push to the new owner', () => {
        const chatPushPath = require.resolve('../services/chatPush');
        const websocketPath = require.resolve('../services/websocket');
        const notificationsPath = require.resolve('../services/taskNotifications');
        const saved = [chatPushPath, websocketPath, notificationsPath].map((p) => [p, require.cache[p]]);
        const pushes = [];
        try {
            require.cache[chatPushPath] = { id: chatPushPath, filename: chatPushPath, loaded: true, exports: {
                isPushReady: () => true,
                sendTaskAssignedPush: async (args) => { pushes.push(args); return { sent: 1 }; }
            } };
            require.cache[websocketPath] = { id: websocketPath, filename: websocketPath, loaded: true, exports: { sendToUser() {} } };
            delete require.cache[notificationsPath];
            const { emitTaskAssignedToOwner } = require('../services/taskNotifications');
            const result = emitTaskAssignedToOwner(
                { id: 41, title: 'Секретна задача', owner_user_id: 6, business_context: 'park' },
                { id: 2, displayName: 'Марія' }
            );
            assert.equal(result.sent, true);
            assert.deepEqual(pushes, [{ recipientUserId: 6, taskId: 41, taskTitle: 'Секретна задача', actorName: 'Марія', businessContext: 'park' }]);
        } finally {
            for (const [p, mod] of saved) {
                if (mod) require.cache[p] = mod; else delete require.cache[p];
            }
        }
    });
});

describe('sendPushToChannel', () => {
    function setup({ subs, channel, avatar, hiders, canRead = () => true } = {}) {
        const webpush = fakeWebpush();
        const pool = fakePool({ subs, channel, avatar, hiders });
        const push = createChatPush({
            env: { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' },
            getWebpush: () => webpush,
            getPool: () => pool,
            log: silentLog(),
            loadRecipients: async () => new Map([[2, { id: 2 }], [3, { id: 3 }]]),
            canReadChannel: async (_pool, recipient) => canRead(recipient)
        });
        push.initChatPush();
        return { push, webpush, pool };
    }

    const twoPeople = {
        subs: [2, 3].map((id) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, p256dh: 'k', auth: 'a', user_id: id })),
        channel: { id: 5, name: 'Загальний', is_dm: false }
    };

    it('shows the message text, except to a person who switched it off', async () => {
        const { push, webpush } = setup({ ...twoPeople, hiders: [3] });
        assert.equal((await push.sendPushToChannel(5, 1, 'Олена', { content: SECRET_TEXT })).sent, 2);
        const [shown, hidden] = webpush.sent.map((s) => s.payload);
        assert.equal(shown.body, SECRET_TEXT);
        assert.equal(shown.title, 'Олена в Загальний');
        assert.equal(shown.tag, 'chat-5');
        assert.equal(hidden.body, CHAT_PUSH_BODY);
        assert.ok(!JSON.stringify(hidden).includes('4815'));
    });

    it('tells only the audience of a limited message', async () => {
        const { push, webpush } = setup(twoPeople);
        assert.equal((await push.sendPushToChannel(5, 1, 'CRM', { content: 'Зміна у святі' }, { onlyUserIds: [3] })).sent, 1);
        assert.match(webpush.sent[0].sub.endpoint, /3$/);
        assert.equal((await push.sendPushToChannel(5, 1, 'CRM', { content: 'Зміна у святі' }, { onlyUserIds: [] })).sent, 0);
    });

    it('names the author as the chat does, also when the card cannot be read', async () => {
        const named = async (name, options) => {
            const { push, webpush } = setup({ ...twoPeople, ...options });
            await push.sendPushToChannel(5, 1, name, { content: 'Глянь' });
            return webpush.sent[0].payload.title;
        };
        assert.equal(await named('Ліза Дар'), 'Ліза Д. в Загальний');
        assert.equal(await named('Коваль Сергій', { avatar: new Error('db') }), 'Сергій К. в Загальний');
    });

    it('hides the text from everybody when the choices cannot be read, and in a vanishing message', async () => {
        const broken = setup({ ...twoPeople, hiders: new Error('db') });
        assert.equal((await broken.push.sendPushToChannel(5, 1, 'Олена', { content: SECRET_TEXT })).sent, 2);
        const vanishing = setup(twoPeople);
        await vanishing.push.sendPushToChannel(5, 1, 'Олена', { content: SECRET_TEXT, expiresAt: '2026-12-26T10:00:00Z' });
        for (const { payload } of [...broken.webpush.sent, ...vanishing.webpush.sent]) assert.equal(payload.body, CHAT_PUSH_BODY);
    });

    it('marks an urgent mention in the title', async () => {
        const { push, webpush } = setup(twoPeople);
        await push.sendPushToChannel(5, 1, 'Олена', { content: 'Глянь' }, { mentionedUserIds: [2], urgent: true });
        assert.deepEqual(webpush.sent.map((s) => [s.payload.title, s.payload.body]), [
            ['Терміново: тебе згадали в Загальний', 'Олена: Глянь'], ['Олена в Загальний', 'Глянь']]);
    });

    it('carries the sender photo, and still goes out when the photo cannot be read', async () => {
        const base = {
            subs: [{ endpoint: 'https://fcm.googleapis.com/fcm/send/2', p256dh: 'k', auth: 'a', user_id: 2 }],
            channel: { id: 5, name: 'Загальний', is_dm: false }
        };
        const withPhoto = setup({ ...base, avatar: '/uploads/profile-avatars/olena-1.jpg' });
        await withPhoto.push.sendPushToChannel(5, 1, 'Олена', { content: 'hi' });
        assert.equal(withPhoto.webpush.sent[0].payload.icon, '/uploads/profile-avatars/olena-1.jpg');
        assert.deepEqual(withPhoto.pool.queries.find((q) => /avatar_url/.test(q.sql)).params, [1]);

        const broken = setup({ ...base, avatar: new Error('db') });
        assert.equal((await broken.push.sendPushToChannel(5, 1, 'Олена', { content: 'hi' })).sent, 1);
        assert.equal(broken.webpush.sent[0].payload.icon, undefined);
    });

    it('skips recipients who can no longer read the channel', async () => {
        const { push, webpush } = setup({
            subs: [
                { endpoint: 'https://fcm.googleapis.com/fcm/send/2', p256dh: 'k', auth: 'a', user_id: 2 },
                { endpoint: 'https://fcm.googleapis.com/fcm/send/3', p256dh: 'k', auth: 'a', user_id: 3 },
                { endpoint: 'https://fcm.googleapis.com/fcm/send/4', p256dh: 'k', auth: 'a', user_id: 4 }
            ],
            channel: { id: 5, name: 'Загальний', is_dm: false },
            canRead: (recipient) => recipient.id === 2
        });
        const result = await push.sendPushToChannel(5, 1, 'Олена', { content: 'hi' });
        assert.equal(result.sent, 1);
        assert.deepEqual(webpush.sent.map((s) => s.sub.endpoint), ['https://fcm.googleapis.com/fcm/send/2']);
    });

    it('tells a mentioned person about the mention, also in a muted chat', async () => {
        const { push, webpush, pool } = setup({
            subs: [2, 3].map((id) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, p256dh: 'k', auth: 'a', user_id: id })),
            channel: { id: 5, name: 'Кухня', is_dm: false, linked_entity_type: null }
        });
        await push.sendPushToChannel(5, 1, 'Олена', { content: 'Глянь' }, { mentionedUserIds: [2] });
        const titles = webpush.sent.map(({ payload }) => payload).map(({ title, body, tag }) => [title, body, tag]);
        assert.deepEqual(titles, [
            ['Тебе згадали в Кухня', 'Олена: Глянь', 'mention-5'],
            ['Олена в Кухня', 'Глянь', 'chat-5']
        ]);
        const { sql, params } = pool.queries.find((query) => /FROM push_subscriptions ps/.test(query.sql));
        assert.match(sql, /\(NOT \(COALESCE\(ccm\.muted, false\) OR COALESCE\(ccm\.muted_until > NOW\(\), false\)\) OR ps\.user_id = ANY\(\$3/);
        assert.deepEqual(params, [5, 1, [2]]);
    });

    it('carries «Без звуку», but an urgent mention is heard', async () => {
        const quiet = async (metadata) => {
            const { push, webpush } = setup({ subs: [{ endpoint: 'https://fcm.googleapis.com/fcm/send/2', p256dh: 'k', auth: 'a', user_id: 2 }], channel: { id: 5, name: 'Кухня', is_dm: false, linked_entity_type: null } });
            await push.sendPushToChannel(5, 1, 'Олена', { content: 'Глянь', metadata });
            return webpush.sent[0].payload.silent === true;
        };
        assert.deepEqual([await quiet({ silent: true }), await quiet(null), await quiet({ silent: true, urgentMention: true })], [true, false, false]);
    });

    it('repeats an urgent mention to one person', async () => {
        for (const [hiders, body] of [[[], 'Ще не прочитано · Олена: Глянь'], [[2], 'Ще не прочитано · Олена']]) {
        const { push, webpush } = setup({ hiders, subs: [{ endpoint: 'https://fcm.googleapis.com/fcm/send/2', p256dh: 'k', auth: 'a', user_id: 2 }] });
        const result = await push.sendMentionPush({
            userId: 2, channelId: 5, channel: { id: 5, name: 'Свято Марії', linked_entity_type: 'booking' },
            senderUserId: 1, senderName: 'Олена', message: { content: 'Глянь' }, repeat: true
        });
        assert.deepEqual(result, { sent: 1 });
        const payload = webpush.sent[0].payload;
        assert.equal(payload.title, 'Терміново: тебе згадали в робочому чаті');
        assert.equal(payload.body, body);
        assert.equal(payload.url, '/chat.html?channelId=5');
        }
    });

    it('does nothing before init', async () => {
        const push = createChatPush({ env: {}, getWebpush: fakeWebpush, getPool: fakePool, log: silentLog() });
        const result = await push.sendPushToChannel(5, 1, 'X', 'text');
        assert.equal(result.sent, 0);
    });

    it('reports ephemeral VAPID keys when env has none', () => {
        const env = {};
        const push = createChatPush({ env, getWebpush: fakeWebpush, getPool: fakePool, log: silentLog() });
        assert.equal(push.initChatPush(), true);
        assert.equal(push.usesEphemeralVapidKeys(), true);
    });

    it('sends a task push only to the assignee', async () => {
        const webpush = fakeWebpush();
        const pool = fakePool({ hiders: [9], subs: [{ endpoint: 'https://fcm.googleapis.com/fcm/send/9', p256dh: 'k', auth: 'a', user_id: 9 }] });
        const push = createChatPush({
            env: { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' },
            getWebpush: () => webpush,
            getPool: () => pool,
            log: silentLog()
        });
        push.initChatPush();
        const result = await push.sendTaskAssignedPush({ recipientUserId: 9, taskId: 77, taskTitle: 'Секретна задача', actorName: 'Марія' });
        assert.equal(result.sent, 1);
        assert.deepEqual(webpush.sent.map((s) => s.sub.endpoint), ['https://fcm.googleapis.com/fcm/send/9']);
        assert.equal(webpush.sent[0].payload.body, 'Нова задача від Марія');
        assert.equal(webpush.sent[0].payload.tag, 'task-77');
    });
});
