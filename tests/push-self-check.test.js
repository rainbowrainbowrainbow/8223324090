'use strict';

const assert = require('node:assert/strict');
const webPush = require('web-push');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { describe, it } = require('node:test');

const { createChatPush, buildTestPushPayload, normalizeVapidSubject } = require('../services/chatPush');
const { buildCapabilitySnapshot } = require('../services/accountAccessPolicy');
const pushCheck = require('../js/push-check.js');

const ENDPOINT = 'https://web.push.apple.com/secret-device-token';
const OWN = { endpoint: ENDPOINT, p256dh: 'p', auth: 'a', user_id: 2 };

function realKeys() {
    // Use the library's byte padding before base64url encoding, including for short keys.
    const { publicKey, privateKey } = webPush.generateVAPIDKeys();
    return { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey };
}

function providerError(statusCode, reason) {
    return Object.assign(new Error('Received unexpected response code'), {
        statusCode, endpoint: ENDPOINT, body: JSON.stringify({ reason })
    });
}

function setup({ env = { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' }, rows = [OWN], error = null } = {}) {
    const logs = [];
    const deleted = [];
    const sent = [];
    const details = [];
    const clock = { value: 1e12 };
    const write = (...args) => logs.push(args.map((arg) => (arg instanceof Error ? arg.stack : String(arg))).join(' '));
    const provider = { error };
    const push = createChatPush({
        env,
        now: () => clock.value,
        log: { info: write, warn: write, error: write },
        getWebpush: () => ({
            generateVAPIDKeys: () => ({ publicKey: 'temp-pub', privateKey: 'temp-priv' }),
            setVapidDetails: (...args) => details.push(args),
            async sendNotification(sub, payload, options) {
                sent.push({ sub, payload: JSON.parse(payload), options });
                if (provider.error) throw provider.error;
            }
        }),
        getPool: () => ({
            async query(sql, params) {
                if (/^DELETE/.test(sql)) { deleted.push(params[0]); return { rows: [] }; }
                if (/COUNT\(\*\)/.test(sql)) return { rows: [{ name: 'Олена', devices: 2, endpoint: ENDPOINT }] };
                if (/user_id = \$1 AND endpoint = \$2/.test(sql)) {
                    return { rows: rows.filter((row) => row.user_id === params[0] && row.endpoint === params[1]) };
                }
                return { rows: [] };
            }
        })
    });
    push.initChatPush();
    return { push, logs, deleted, sent, details, clock, provider };
}

describe('push failures', () => {
    for (const [status, reason, step, removed] of [
        [401, 'BadJwtToken', 'key_rejected', false],
        [403, 'BadJwtToken', 'key_rejected', false],
        [400, 'VapidPkHashMismatch', 'key_rejected', false],
        [404, 'NotFound', 'subscription_gone', true],
        [410, 'Unregistered', 'subscription_gone', true],
        [429, 'TooManyRequests', 'provider_busy', false],
        [503, 'ServiceUnavailable', 'provider_unavailable', false]
    ]) {
        it(`${status} ${reason}: ${removed ? 'removes' : 'keeps'} the subscription and logs no endpoint`, async () => {
            const { push, logs, deleted } = setup({ error: providerError(status, reason) });
            assert.deepEqual(await push.sendTestPush({ userId: 2, endpoint: ENDPOINT }), { accepted: false, step });
            assert.deepEqual(deleted, removed ? [ENDPOINT] : []);
            assert.equal(logs.length, 1);
            assert.match(logs[0], new RegExp(`status=${status} host=web\\.push\\.apple\\.com reason=${reason}`));
            assert.ok(!logs[0].includes('secret-device-token'));
        });
    }

    it('logs a repeated failure of one device once per interval', async () => {
        const { push, logs, clock } = setup({ error: providerError(403, 'BadJwtToken') });
        for (let i = 0; i < 3; i += 1) {
            await push.sendTestPush({ userId: 2, endpoint: ENDPOINT });
            clock.value += 11 * 60 * 1000;
        }
        assert.equal(logs.length, 1);
        clock.value += 6 * 60 * 60 * 1000;
        await push.sendTestPush({ userId: 2, endpoint: ENDPOINT });
        assert.equal(logs.length, 2);
    });

    it('never logs free text from the provider', async () => {
        const { push, logs } = setup({ error: providerError(400, `bad token ${ENDPOINT}`) });
        await push.sendTestPush({ userId: 2, endpoint: ENDPOINT });
        assert.match(logs[0], /reason=unknown$/);
    });
});

describe('VAPID settings', () => {
    it('makes one valid subject from what may be in the environment', () => {
        assert.equal(normalizeVapidSubject('me@crm.test'), 'mailto:me@crm.test');
        assert.equal(normalizeVapidSubject('mailto:me@crm.test'), 'mailto:me@crm.test');
        assert.equal(normalizeVapidSubject('  mailto: me@crm.test \n'), 'mailto:me@crm.test');
        assert.equal(normalizeVapidSubject('mailto:mailto:me@crm.test'), 'mailto:me@crm.test');
        assert.equal(normalizeVapidSubject('https://crm.test'), 'https://crm.test');
        for (const bad of [undefined, '', 'not an address', 'Name <me@crm.test>']) {
            assert.match(normalizeVapidSubject(bad), /^mailto:[^\s@]+@[^\s@]+$/);
        }
    });

    it('drops whitespace around the keys', async () => {
        const keys = realKeys();
        const { push, details } = setup({
            env: { VAPID_PUBLIC_KEY: ` ${keys.VAPID_PUBLIC_KEY}\n`, VAPID_PRIVATE_KEY: `${keys.VAPID_PRIVATE_KEY}\r\n` }
        });
        assert.equal(push.isPushReady(), true);
        assert.deepEqual(details[0].slice(1), [keys.VAPID_PUBLIC_KEY, keys.VAPID_PRIVATE_KEY]);
        assert.equal(push.getPublicVapidKey(), keys.VAPID_PUBLIC_KEY);
    });

    it('stays off and says so when the two keys are not a pair', async () => {
        const env = { VAPID_PUBLIC_KEY: realKeys().VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY: realKeys().VAPID_PRIVATE_KEY };
        const { push, logs } = setup({ env });
        assert.equal(push.isPushReady(), false);
        assert.equal(push.getPublicVapidKey(), '');
        assert.equal((await push.getPushStatus()).problem, 'key_pair_mismatch');
        assert.ok(!logs.join().includes(env.VAPID_PRIVATE_KEY));
        assert.deepEqual(await push.sendTestPush({ userId: 2, endpoint: ENDPOINT }), { accepted: false, step: 'server_not_ready' });
    });

    it('reports temporary keys and counts, never keys or endpoints', async () => {
        const status = await setup({ env: {} }).push.getPushStatus();
        assert.deepEqual(status, { ready: true, problem: null, temporaryKeys: true, users: [{ name: 'Олена', devices: 2 }] });
        assert.equal((await setup().push.getPushStatus()).temporaryKeys, false);
    });
});

describe('test push', () => {
    it('never posts to an address outside the browser push services, and keeps the row', async () => {
        const row = { ...OWN, endpoint: 'https://127.0.0.1/internal' };
        const { push, sent, deleted } = setup({ rows: [row] });
        assert.deepEqual(await push.sendTestPush({ userId: 2, endpoint: row.endpoint }), { accepted: false, step: 'rejected' });
        assert.deepEqual([sent, deleted], [[], []]);
    });

    it('goes only to a subscription saved for the signed-in user', async () => {
        const { push, sent } = setup();
        assert.deepEqual(await push.sendTestPush({ userId: 3, endpoint: ENDPOINT }), { accepted: false, step: 'not_saved' });
        assert.deepEqual(await push.sendTestPush({ userId: 2, endpoint: 'https://push.test/other' }), { accepted: false, step: 'not_saved' });
        assert.deepEqual(await push.sendTestPush({ userId: 2, endpoint: { toString: () => ENDPOINT } }), { accepted: false, step: 'not_saved' });
        assert.equal(sent.length, 0);
        assert.deepEqual(await push.sendTestPush({ userId: 2, endpoint: ENDPOINT }), { accepted: true });
        assert.equal(sent.length, 1);
        assert.deepEqual(sent[0].payload, buildTestPushPayload());
        assert.deepEqual({ ...sent[0].options }, { TTL: 86400, urgency: 'high', timeout: 10000 });
    });

    it('is limited to one in 10 seconds and five in 10 minutes', async () => {
        const { push, sent, clock } = setup();
        const run = () => push.sendTestPush({ userId: 2, endpoint: ENDPOINT });
        assert.equal((await run()).accepted, true);
        assert.deepEqual(await run(), { accepted: false, step: 'rate_limited', retryAfterSeconds: 10 });
        for (let i = 0; i < 4; i += 1) {
            clock.value += 10 * 1000;
            assert.equal((await run()).accepted, true);
        }
        clock.value += 10 * 1000;
        assert.deepEqual(await run(), { accepted: false, step: 'rate_limited', retryAfterSeconds: 550 });
        clock.value += 550 * 1000;
        assert.equal((await run()).accepted, true);
        assert.equal(sent.length, 6);
    });

    it('checks one device of the user', async () => {
        const { push } = setup();
        assert.deepEqual(await push.checkSubscription({ userId: 2, endpoint: ENDPOINT }), { ready: true, publicKey: 'pub', saved: true });
        assert.equal((await push.checkSubscription({ userId: 3, endpoint: ENDPOINT })).saved, false);
    });

    it('does not call an address saved when the server never sends to it', async () => {
        const endpoint = 'https://push.example.org/old';
        const { push } = setup({ rows: [{ ...OWN, endpoint }] });
        assert.equal((await push.checkSubscription({ userId: 2, endpoint })).saved, false);
    });

    it('keeps the status route behind the settings capability', () => {
        const routes = fs.readFileSync(path.join(__dirname, '../routes/chat.js'), 'utf8');
        assert.match(routes, /router\.get\('\/push\/status', requireAction\('manage_settings'\)/);
        const allowed = (role) => buildCapabilitySnapshot({ id: 1, username: 'qa', role }).actions.manage_settings === true;
        assert.equal(allowed('creator'), true);
        assert.equal(allowed('animator'), false);
    });
});

function loadPushClient({ deviceKey, serverKey, workerReady = true, refuse = () => false }) {
    const calls = [];
    const log = { unsubscribed: 0, subscribed: [] };
    const makeSubscription = (endpoint, key) => ({
        endpoint,
        options: { applicationServerKey: Uint8Array.from(key).buffer },
        toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
        unsubscribe: async () => { log.unsubscribed += 1; current = null; return true; }
    });
    let signedIn = false; // Signed out while loading, so the start-up sync does not run next to the calls below.
    let current = makeSubscription('https://push.test/old', deviceKey);
    const reg = {
        pushManager: {
            getSubscription: async () => current,
            subscribe: async ({ applicationServerKey }) => {
                log.subscribed.push([...applicationServerKey]);
                current = makeSubscription('https://push.test/new', [...applicationServerKey]);
                return current;
            }
        }
    };
    const storage = new Map();
    const window = {
        PushManager: class {},
        Notification: { permission: 'granted' },
        location: { host: 'eventgenix.app', pathname: '/leads.html', search: '' },
        localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) },
        AppState: { currentUser: { id: 2 } },
        getStoredAuthToken: () => (signedIn ? 'token' : ''),
        addEventListener() {},
        atob, btoa
    };
    const context = {
        window, atob, btoa, Uint8Array, URLSearchParams, URL, console, clearTimeout,
        setTimeout: workerReady ? setTimeout : (done) => setTimeout(done, 0), // no real 10 s wait
        Notification: window.Notification,
        document: { readyState: 'loading', addEventListener() {} },
        navigator: { userAgent: '', serviceWorker: { ready: workerReady ? Promise.resolve(reg) : new Promise(() => {}), getRegistration: async () => reg, addEventListener() {} } },
        fetch: async (url, init) => {
            const body = init.body ? JSON.parse(init.body) : null;
            calls.push({ url, body });
            if (url.endsWith('/push/subscribe') && refuse(body.endpoint)) return { ok: false, status: refuse(body.endpoint), json: async () => ({}) };
            return { ok: true, json: async () => (url.endsWith('/push/vapid-key') ? { publicKey: Buffer.from(serverKey).toString('base64url') } : {}) };
        }
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/push-client.js'), 'utf8'), context);
    signedIn = true;
    return { client: window.CrmPush, calls, log, window };
}

describe('client re-subscribe', () => {
    it('replaces a subscription made with an old server key when the app starts', async () => {
        const { client, calls, log } = loadPushClient({ deviceKey: [1, 2, 3], serverKey: [4, 5, 6] });
        assert.equal(await client.syncIfGranted(), true);
        assert.equal(log.unsubscribed, 1);
        assert.deepEqual(log.subscribed, [[4, 5, 6]]);
        assert.equal(calls.at(-1).body.endpoint, 'https://push.test/new');
        await client.syncIfGranted();
        assert.equal(log.unsubscribed, 1, 'and then settles');
    });

    it('keeps a good subscription, unless the push service refused it', async () => {
        const { client, calls, log } = loadPushClient({ deviceKey: [4, 5, 6], serverKey: [4, 5, 6] });
        assert.equal(await client.syncIfGranted(), true);
        assert.equal(log.unsubscribed, 0);
        assert.equal(calls.at(-1).body.endpoint, 'https://push.test/old');
        assert.equal(await client.enable({ renew: true }), true);
        assert.equal(log.unsubscribed, 1);
        assert.equal(calls.at(-1).body.endpoint, 'https://push.test/new');
    });

    it('gets a fresh address by itself when the server no longer takes the old one', async () => {
        const { client, calls, log } = loadPushClient({
            deviceKey: [4, 5, 6], serverKey: [4, 5, 6], refuse: (endpoint) => endpoint.endsWith('/old') && 400
        });
        assert.equal(await client.syncIfGranted(), true);
        assert.equal(log.unsubscribed, 1);
        assert.equal(calls.at(-1).body.endpoint, 'https://push.test/new');
        await client.syncIfGranted();
        assert.equal(log.unsubscribed, 1, 'and then settles');
    });

    it('leaves the key alone while another business is open', async () => {
        const { client, calls, window } = loadPushClient({ deviceKey: [4, 5, 6], serverKey: [4, 5, 6] });
        window.CrmBusinessContext = { scope: () => ({ activeContext: 'other_business' }) };
        assert.equal(await client.syncIfGranted(), false);
        assert.equal(calls.length, 0);
        window.CrmBusinessContext = { scope: () => ({ activeContext: 'event_genix' }) };
        assert.equal(await client.syncIfGranted(), true);
    });

    it('does not re-subscribe on every page when no address is taken, nor on a server fault', async () => {
        const never = loadPushClient({ deviceKey: [4, 5, 6], serverKey: [4, 5, 6], refuse: () => 400 });
        for (let page = 0; page < 3; page += 1) assert.equal(await never.client.syncIfGranted(), false);
        assert.equal(never.log.unsubscribed, 1);
        const fault = loadPushClient({ deviceKey: [4, 5, 6], serverKey: [4, 5, 6], refuse: () => 500 });
        assert.equal(await fault.client.syncIfGranted(), false);
        assert.equal(fault.log.unsubscribed, 0);
    });
});

describe('client without a service worker', () => {
    it('gives up instead of waiting for ever', async () => {
        const { client, calls } = loadPushClient({ deviceKey: [1], serverKey: [1], workerReady: false });
        assert.equal(await client.enable(), false);
        assert.equal(calls.length, 0);
    });
});

describe('self-check panel', () => {
    const good = {
        supported: true, standalone: true, ios: true, host: 'eventgenix.app', permission: 'granted',
        serverReady: true, subscribed: true, saved: true, keyMatches: true
    };

    it('names the one next step', () => {
        const next = (change) => pushCheck.describeDevice({ ...good, ...change }).next;
        assert.equal(next({}), 'test');
        assert.equal(next({ standalone: false, supported: false, permission: 'unsupported' }), 'icon');
        assert.equal(next({ ios: false, supported: false }), 'unsupported');
        assert.equal(next({ permission: 'denied' }), 'settings');
        assert.equal(next({ serverReady: false }), 'server');
        assert.equal(next({ permission: 'default', subscribed: false }), 'enable');
        assert.equal(next({ saved: false }), 'reconnect');
        assert.equal(next({ keyMatches: false }), 'reconnect');
    });

    it('warns about an icon from another address', () => {
        const address = (host) => pushCheck.describeDevice({ ...good, host }).rows.find((row) => row.label === 'Адреса');
        assert.equal(address('eventgenix.app').state, 'ok');
        assert.equal(address('old.up.railway.app').state, 'warn');
        assert.match(address('old.up.railway.app').note, /eventgenix\.app/);
    });

    it('tells administrators in plain words whether the keys are permanent', () => {
        const key = (status) => pushCheck.describeAdminStatus({ ready: true, problem: null, temporaryKeys: false, users: [], ...status }).rows[0];
        assert.equal(key({}).value, 'постійні');
        assert.equal(key({ temporaryKeys: true }).value, 'тимчасові, підписки зникають після перезапуску');
        assert.equal(key({ ready: false, problem: 'key_pair_mismatch' }).state, 'bad');
    });

    it('says when the next test is possible', () => {
        assert.match(pushCheck.testFailureText({ step: 'rate_limited', retryAfterSeconds: 9 }), /за 9 с/);
        assert.match(pushCheck.testFailureText({ step: 'rate_limited', retryAfterSeconds: 550 }), /за 10 хв/);
    });
});

describe('a push that is heard but not shown', () => {
    const android = { android: true, standalone: false, host: 'eventgenix.app', userAgent: 'Mozilla/5.0 (Linux; Android 10; K) Chrome/140.0 Mobile' };
    const text = (guides) => JSON.stringify(guides);

    it('tells the causes apart by the answer, without guessing «Не турбувати»', () => {
        const causes = Object.fromEntries(pushCheck.OUTCOMES.map((o) => [o.id, pushCheck.guideFor(o.id, android).map((g) => g.id)]));
        assert.deepEqual(causes, {
            'sound-no-popup': ['popup'],
            'silent-in-shade': ['category'],
            'hidden-on-lock': ['lock'],
            late: ['battery'],
            nothing: ['site', 'battery'],
            'all-apps-quiet': ['dnd']
        });
        for (const { id } of pushCheck.OUTCOMES.slice(0, -1)) {
            assert.doesNotMatch(text(pushCheck.guideFor(id, android)), /Не турбувати/, id);
        }
        assert.equal(pushCheck.OUTCOMES.at(-1).id, 'all-apps-quiet', 'and it is the last answer offered');
        for (const ios of [true, false]) {
            assert.doesNotMatch(pushCheck.simpleSteps({ ios })[0], /Не турбувати|Фокус/);
        }
    });

    it('leads to the site category of the browser, or to the installed app', () => {
        const [popup] = pushCheck.guideFor('sound-no-popup', android);
        assert.match(popup.steps[0], /Застосунки → Chrome → Сповіщення → категорія сайту eventgenix\.app/);
        assert.match(text(popup.steps), /Спливаючі сповіщення[\s\S]*Показувати на екрані[\s\S]*звук/);
        const [app] = pushCheck.guideFor('sound-no-popup', { ...android, standalone: true });
        assert.match(app.steps[0], /Event Genix[\s\S]*Genix Чат/);
        assert.match(text(pushCheck.guideFor('late', android)), /Без обмежень/);
        assert.match(text(pushCheck.guideFor('nothing', android)), /Дозволи → Сповіщення → «Дозволити»/);
    });

    it('names the settings of the phone in hand, and of all three brands when it is unknown', () => {
        const names = (facts) => pushCheck.guideFor('sound-no-popup', { ...android, ...facts })[0].brands.map((b) => b.name);
        assert.deepEqual(names({}), ['Samsung', 'Xiaomi, Redmi, POCO', 'Pixel']);
        assert.deepEqual(names({ model: 'SM-S921B' }), ['Samsung']);
        assert.deepEqual(names({ model: '23049PCD8G' }), ['Xiaomi, Redmi, POCO']);
        assert.deepEqual(names({ model: 'Redmi Note 12' }), ['Xiaomi, Redmi, POCO']);
        assert.deepEqual(names({ model: 'Pixel 8' }), ['Pixel']);
    });

    it('says what a page cannot know and who sets the push sound', () => {
        assert.match(pushCheck.LIMITS_TEXT, /Сторінка бачить лише[\s\S]*дізнатися не може/);
        assert.match(pushCheck.SOUND_TEXT, /задає сам телефон, CRM змінити їх не може/);
    });
});
