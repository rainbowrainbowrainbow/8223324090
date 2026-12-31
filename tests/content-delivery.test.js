'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const delivery = require('../lib/content-delivery');
const sanitize = require('../utils/sanitize');
const BasePublisher = require('../lib/social-publishers/base');
const Facebook = require('../lib/social-publishers/facebook');
const at = '2026-12-25T08:30:00.000Z';

// Execute the real modules with an allowlist of in-memory dependencies only.
function isolated(file, dependencies, fetch = () => assert.fail('unexpected network call')) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const mod = {};
    const localRequire = name => {
        assert.ok(Object.hasOwn(dependencies, name), 'unexpected module ' + name);
        return dependencies[name];
    };
    new Function('module', 'require', 'process', 'fetch', 'setTimeout', source)(
        mod, localRequire, { env: {} }, fetch, fn => fn());
    return mod.exports;
}

const logger = { createLogger: () => ({ info() {}, warn() {}, error() {} }) };
function fixture(platforms = ['instagram']) {
    const f = {
        post: { id: 7, revision: '100', title: 'Fixture', body: 'First', media_urls: ['fixture'],
            platforms, hashtags: [], status: 'draft', platform_post_ids: {}, platform_urls: {} },
        calls: [], results: {}, accounts: {}, due: true
    };
    for (const platform of [...platforms, 'telegram', 'facebook']) {
        f.accounts[platform] = { platform, is_connected: true, account_id: platform + '-test' };
    }
    const rows = (...items) => ({ rows: structuredClone(items) });
    const pool = { async query(sql, args) {
        sql = sql.trim();
        const post = f.post;
        if (sql.includes('FROM chat_channels')) return rows();
        if (sql.includes('FROM social_accounts')) return rows(...Object.values(f.accounts));
        if (/FROM (business_cards|social_platform_rules)/.test(sql)) return rows();
        if (sql.startsWith('SELECT id, xmin')) {
            const selected = rows(post);
            f.afterSelection?.();
            return selected;
        }
        if (sql.startsWith('SELECT *, xmin') || sql.startsWith('SELECT cp.*')) return rows(post);
        if (sql.startsWith('INSERT INTO content_posts')) {
            assert.equal(args[6], 'draft');
            return rows(post);
        }
        assert.match(sql, /^UPDATE content_posts SET/);
        assert.match(sql, /WHERE id = \$1 AND xmin::text = \$2/);
        if (post.id !== args[0] || post.revision !== args[1]) return rows();
        if (sql.includes('scheduled_at <= NOW()') && (!f.due || post.status !== 'scheduled')) return rows();
        if (post.status === 'publishing' && f.failReceipt) throw new Error('simulated lost write');
        const fields = sql.split(' SET ')[1].split(' WHERE ')[0];
        for (const [, key, num] of fields.matchAll(/(\w+) = \$(\d+)/g)) {
            const value = args[Number(num) - 1];
            post[key] = ['platform_post_ids', 'platform_urls'].includes(key) ? JSON.parse(value) : structuredClone(value);
        }
        if (fields.includes('approved_at = NOW()')) post.approved_at = at;
        if (fields.includes('published_at = NOW()')) post.published_at = at;
        post.revision = String(Number(post.revision) + 1);
        return rows(post);
    } };
    const deps = {
        '../services/chatService': {}, '../services/websocket': {},
        '../db': { pool }, '../utils/logger': logger, '../utils/sanitize': sanitize,
        '../services/companyCard': { companyTexts: () => ({}) },
        './content-delivery': delivery, '../lib/content-delivery': delivery,
        './social-publishers': { getPublisher: name => ({
            async publish(post) {
                f.calls.push([name, post.body]);
                const result = f.results[name];
                if (typeof result === 'function') return result();
                return result === undefined ? { postId: name + '-receipt' } : result;
            }
        }) },
        '../middleware/auth': { requireAction: name => name, authenticateToken: 'auth' },
        '../middleware/businessScopeGuard': { requireParkRecords: () => 'park' }
    };
    f.agent = deps['../lib/marketing-agent'] = isolated('lib/marketing-agent.js', deps);
    f.routes = {};
    for (const file of ['routes/content.js', 'routes/marketing-agent.js']) {
        const router = { use() {}, param() {} };
        for (const method of ['get', 'post', 'put', 'delete']) {
            router[method] = (url, ...handlers) => { f.routes[method + ' ' + url] = handlers; };
        }
        isolated(file, { ...deps, express: { Router: () => router } });
    }
    f.request = async (endpoint, body = {}) => {
        const res = { code: 200, json(data) { this.data = data; }, status(code) { this.code = code; return this; } };
        await f.routes[endpoint].at(-1)({ body: { revision: f.post.revision, ...body },
            user: { id: 12 }, params: { id: '7' } }, res);
        return res;
    };
    f.approve = () => f.request('put /posts/:id/approve');
    f.schedule = () => f.request('put /posts/:id/schedule', { scheduled_at: at });
    f.publish = () => f.request('post /publish/:id');
    f.edit = body => f.request('put /posts/:id', body);
    return f;
}

test('review, publishing and batch triggering keep the registered guards', () => {
    const { routes } = fixture();
    // As on the base versions, scheduling has only the shared auth + Park gates.
    assert.equal(routes['put /posts/:id/schedule'].length, 1);
    assert.equal(typeof routes['put /posts/:id/schedule'][0], 'function');
    for (const [key, guard] of Object.entries({
        'put /posts/:id/approve': 'content.posts.review', 'put /posts/:id/reject': 'content.posts.review',
        'post /publish/:id': 'marketing.publish',
        'post /publish-scheduled': 'marketing.publish_scheduled', 'post /regenerate/:id': 'marketing.ai.generate'
    })) assert.equal(routes[key][0], guard);
});

test('draft allowed, status injection rejected, pending and draft cannot go out', async () => {
    const f = fixture();
    assert.equal((await f.request('post /posts', { title: 'Demo' })).code, 201);
    for (const status of ['scheduled', 'approved', 'published', 'partial']) {
        assert.equal((await f.request('post /posts', { title: 'Demo', status })).code, 400);
        assert.equal((await f.edit({ status })).code, 409);
    }
    for (const status of ['draft', 'pending_approval']) {
        await f.edit({ status });
        assert.equal((await f.schedule()).code, 409);
        assert.equal((await f.publish()).code, 409);
    }
    assert.deepEqual(f.calls, []);
});

test('empty target list never publishes, even from a legacy scheduled row', async () => {
    const f = fixture([]);
    assert.equal((await f.approve()).code, 409);
    Object.assign(f.post, { status: 'scheduled', approved_at: at, approved_by: 12 });
    assert.equal((await f.publish()).code, 409);
    assert.equal((await f.agent.publishScheduled())[0].success, false);
    assert.equal(f.calls.length, 0);
});

for (const changes of [{ title: 'New' }, { body: 'Changed' }, { body: '' }, { media_urls: ['new'] },
    { hashtags: ['#new'] }, { platforms: ['telegram'] }]) {
    test('material edits revoke approval and schedule: ' + JSON.stringify(changes), async () => {
        const f = fixture();
        assert.equal((await f.approve()).code, 200);
        assert.equal((await f.schedule()).code, 200);
        assert.equal((await f.edit(changes)).code, 200);
        assert.equal(f.post.status, 'draft');
        assert.equal(f.post.approved_by, null);
        assert.equal(f.post.approved_at, null);
        assert.equal(f.post.scheduled_at, null);
        assert.equal((await f.publish()).code, 409);
        assert.equal(f.calls.length, 0);
        await f.approve();
        assert.equal((await f.publish()).data.success, true);
    });
}

test('notes and channel order preserve approval, metadata is private', async () => {
    const f = fixture(['instagram', 'telegram']);
    await f.approve();
    const response = await f.edit({ platforms: ['telegram', 'instagram'], notes: 'note' });
    assert.equal(response.data.data.approvalCurrent, true);
    assert.deepEqual(response.data.data.platform_post_ids, {});
    assert.equal((await f.schedule()).code, 200);
    assert.equal((await f.edit({ scheduled_at: '2027-01-01' })).code, 409);
    assert.equal((await f.agent.publishScheduled())[0].success, true);
});

test('both regeneration handlers return approved material to draft', async () => {
    for (const key of ['put /posts/:id/regenerate', 'post /regenerate/:id']) {
        const f = fixture();
        await f.approve();
        await f.schedule();
        assert.equal((await f.request(key)).code, 200);
        assert.equal(f.post.status, 'draft');
        assert.equal((await f.publish()).code, 409);
    }
});

test('stale editor, legacy approval, changed destination and stale cron selection fail closed', async () => {
    const f = fixture();
    const old = f.post.revision;
    await f.edit({ body: 'edited' });
    assert.equal((await f.request('put /posts/:id/approve', { revision: old })).code, 409);
    assert.equal((await f.request('put /posts/:id/approve', { revision: null })).code, 409);
    f.post.status = 'approved';
    assert.equal((await f.schedule()).code, 409);
    f.post.status = 'draft';
    await f.approve();
    assert.equal((await f.request('put /posts/:id/schedule', { revision: old, scheduled_at: at })).code, 409);
    await f.schedule();
    f.accounts.instagram.account_id = 'other';
    assert.equal((await f.publish()).code, 409);
    f.accounts.instagram.account_id = 'instagram-test';
    f.afterSelection = () => { f.post.revision = '777'; };
    assert.equal((await f.agent.publishScheduled())[0].success, false);
    f.afterSelection = null;
    f.due = false;
    assert.equal((await f.agent.publishScheduled())[0].success, false);
    f.due = true;
    f.post.scheduled_at = '2027-01-01';
    assert.equal((await f.agent.publishScheduled())[0].success, false);
    assert.equal(f.post.status, 'draft');
    await f.approve();
    await f.schedule();
    f.post.body = 'unsanctioned edit';
    assert.equal((await f.agent.publishScheduled())[0].success, false);
    assert.equal(f.calls.length, 0);
    assert.equal(f.post.status, 'draft');
});

test('all delivered once, duplicates in selection and manual/cron race cannot replay', async () => {
    const f = fixture(['instagram', 'facebook', 'telegram', 'telegram']);
    await f.approve();
    await f.schedule();
    await Promise.all([f.agent.publishScheduled(), f.publish()]);
    assert.equal(f.post.status, 'published');
    assert.equal(f.post.published_at, at);
    assert.equal((await f.publish()).code, 409);
    assert.equal((await f.edit({ body: 'overwrite' })).code, 409);
    assert.deepEqual(f.calls.map(([name]) => name), ['facebook', 'instagram', 'telegram']);
});

test('partial is not success, retry targets only explicit failures and persists individual receipts', async () => {
    const f = fixture(['instagram', 'facebook', 'telegram']);
    f.results.facebook = { status: 'failed' };
    f.results.telegram = { postId: 'fake', status: 'pending' };
    await f.approve();
    const first = await f.publish();
    assert.equal(first.data.success, false);
    assert.equal(first.data.status, 'partial');
    assert.deepEqual(first.data.channels, { facebook: 'failed', instagram: 'published', telegram: 'pending' });
    assert.ok(!f.post.published_at);
    delete f.results.facebook;
    const second = await f.publish();
    assert.equal(second.data.status, 'partial');
    assert.equal((await f.publish()).code, 409);
    assert.deepEqual(f.calls.map(([name]) => name), ['facebook', 'instagram', 'telegram', 'facebook']);
    const read = (await f.request('get /posts/:id')).data.data;
    assert.deepEqual(read.delivery, second.data.channels);
    assert.deepEqual(Object.keys(read.platform_post_ids).sort(), ['facebook', 'instagram']);
});

test('partial can become published when the failed channel succeeds', async () => {
    const f = fixture(['telegram', 'instagram']);
    f.accounts.telegram.is_connected = false;
    await f.approve();
    assert.equal((await f.publish()).data.status, 'partial');
    f.accounts.telegram.is_connected = true;
    assert.equal((await f.publish()).data.status, 'published');
    assert.equal(f.calls.length, 2);
});

test('all rejected never sets published_at, bounded retries for definite transient rejection only', async () => {
    const f = fixture();
    f.results.instagram = () => { throw Object.assign(new Error('429'), { deliveryRejected: true, retryable: true }); };
    await f.approve();
    const { data } = await f.publish();
    assert.equal(data.success, false);
    assert.equal(data.status, 'failed');
    assert.equal(f.calls.length, 3);
    assert.ok(!f.post.published_at);
});

test('timeouts, incomplete receipts, unknown and pending do not trigger blind retries', async () => {
    for (const result of [() => { throw Error('response lost'); }, {}, { postId: 'undefined' },
        { status: 'unknown', postId: 'id' }, { status: 'failed', postId: 'conflicting' }, { status: 'pending', postId: 'id' }]) {
        const f = fixture();
        f.results.instagram = result;
        await f.approve();
        const { data } = await f.publish();
        assert.equal(data.status, result.status === 'pending' ? 'pending' : 'unknown');
        assert.equal(data.success, false);
        assert.equal((await f.publish()).code, 409);
        assert.equal(f.calls.length, 1);
        assert.ok(!f.post.published_at);
    }
});

test('receipt persistence failure leaves a claim that cannot be replayed', async () => {
    const f = fixture();
    await f.approve();
    f.failReceipt = true;
    assert.equal((await f.publish()).code, 500);
    assert.equal(f.post.status, 'publishing');
    assert.equal((await f.publish()).code, 409);
    assert.equal(f.calls.length, 1);
});

test('adapter fixtures distinguish unsupported, incomplete and confirmed outcomes', async () => {
    const connected = { is_connected: true, account_id: 'fixture', access_token: 'fixture', config: { bot_token: 'fixture' } };
    await assert.rejects(new Facebook().publish({}, connected), { deliveryRejected: true });
    const deps = { './base': BasePublisher, '../../utils/logger': logger };
    for (const name of ['instagram', 'telegram']) {
        for (const ok of [true, false]) {
            const entries = name === 'instagram' ? [{ id: 'container' }, ok ? { id: '178920001' } : {}]
                : [{ ok: true, result: ok ? { message_id: 981 } : {} }];
            const Publisher = isolated('lib/social-publishers/' + name + '.js', deps,
                async () => ({ ok: true, status: 200, json: async () => entries.shift() }));
            const result = await new Publisher().publish({ body: 'fixture', media_urls: ['fixture'] }, connected);
            if (ok) assert.equal(result.postId, name === 'telegram' ? '981' : '178920001');
            else assert.equal(result.status, name === 'telegram' ? 'pending' : 'unknown');
        }
    }
});

test('scheduler excludes legacy approvals before the batch limit, blocks stale targets and reports failure', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'marketing-agent.js'), 'utf8');
    assert.match(source, /approved_by IS NOT NULL AND approved_at IS NOT NULL\s+AND platform_post_ids \? '_deliveryV1'\s+ORDER BY scheduled_at LIMIT/);
    const f = fixture();
    await f.approve();
    await f.schedule();
    f.accounts.instagram.account_id = 'changed';
    assert.equal((await f.request('post /publish-scheduled')).data.success, false);
    assert.equal(f.post.status, 'draft');
    assert.equal(f.calls.length, 0);
});

test('cron matches the original instant even when the driver returns Date objects with milliseconds', async () => {
    const f = fixture();
    await f.approve();
    await f.request('put /posts/:id/schedule', { scheduled_at: '2026-12-25T10:30:00.123+02:00' });
    f.post.scheduled_at = new Date(f.post.scheduled_at);
    assert.equal((await f.agent.publishScheduled())[0].success, true);
});

test('failure retry never sends again to a channel with a lost response', async () => {
    const f = fixture(['telegram', 'instagram']);
    f.results.telegram = () => { throw Error('lost response'); };
    f.results.instagram = { status: 'failed' };
    await f.approve();
    assert.equal((await f.publish()).data.status, 'unknown');
    delete f.results.instagram;
    assert.equal((await f.publish()).data.status, 'partial');
    assert.deepEqual(f.calls.map(([name]) => name), ['instagram', 'telegram', 'instagram']);
});

test('cached revision cannot race a newer approval or inject server-owned delivery fields', async () => {
    const f = fixture();
    await f.approve();
    const old = f.post.revision;
    await f.edit({ body: 'changed', approved_by: 43, platform_post_ids: { instagram: 'invented' } });
    assert.equal(f.post.approved_by, null);
    assert.deepEqual(f.post.platform_post_ids, {});
    await f.approve();
    const stale = await f.request('post /publish/:id', { revision: old });
    assert.equal(stale.code, 409);
    assert.equal(f.calls.length, 0);
    assert.equal((await f.publish()).data.success, true);
    assert.deepEqual(f.calls, [['instagram', 'changed']]);
});

test('two final failures and a pending result are counted separately without a publication date', async () => {
    const f = fixture(['telegram', 'facebook']);
    f.results.telegram = { status: 'failed' };
    f.results.facebook = { status: 'failed' };
    await f.approve();
    const first = await f.publish();
    assert.equal(first.data.status, 'failed');
    assert.deepEqual(first.data.channels, { facebook: 'failed', telegram: 'failed' });
    f.results.facebook = { status: 'pending' };
    assert.equal((await f.publish()).data.status, 'pending');
    assert.ok(!f.post.published_at);
});

test('a scheduler can use the reviewed revision without any new action grant', async () => {
    const f = fixture();
    assert.equal((await f.schedule()).code, 409);
    assert.equal((await f.approve()).code, 200);
    const revision = f.post.revision;
    assert.equal((await f.schedule()).code, 200);
    assert.equal(f.post.status, 'scheduled');
    assert.equal((await f.edit({ body: 'Changed after scheduling' })).code, 200);
    assert.equal(f.post.status, 'draft');
    assert.equal((await f.request('put /posts/:id/schedule', { revision, scheduled_at: at })).code, 409);
    assert.equal((await f.schedule()).code, 409);
    assert.equal((await f.publish()).code, 409);
    assert.deepEqual(f.calls, []);
});

test('Telegram text and photo require a confirmed positive integer before converting the ID', async () => {
    const account = { is_connected: true, account_id: 'fixture', config: { bot_token: 'fixture' } };
    const deps = { './base': BasePublisher, '../../utils/logger': logger };
    const receipt = message_id => ({ ok: true, result: { message_id } });
    for (const photo of [false, true]) {
        const post = { body: 'fixture', media_urls: photo ? ['fixture'] : [] };
        let calls = 0;
        async function attempt(data, status = 200) {
            const Telegram = isolated('lib/social-publishers/telegram.js', deps, async url => {
                calls++;
                assert.ok(url.endsWith(photo ? '/sendPhoto' : '/sendMessage'));
                return { ok: status >= 200 && status < 300, status, json: async () => data };
            });
            return new Telegram().publish(post, account);
        }
        const invalid = [{}, false, true, 0, -1, 1.5, 'N/A', null, '981', [981], Number.MAX_SAFE_INTEGER + 1];
        const cases = [
            ...invalid.map(id => [receipt(id)]), [null], [{}], [{ ok: 'true', result: { message_id: 981 } }],
            [receipt(981), 202], [receipt(981), 500], [{ ...receipt(981), error_code: 400 }],
            [{ ...receipt(981), ok: false }, 429]
        ];
        for (const args of cases) {
            const result = await attempt(...args);
            assert.equal(result.status, 'pending');
            assert.equal(result.postId, undefined);
        }
        for (const id of [1, 981, Number.MAX_SAFE_INTEGER]) assert.equal((await attempt(receipt(id))).postId, String(id));
        await assert.rejects(attempt({ ok: false, error_code: 400 }, 400), { deliveryRejected: true, retryable: false });
        assert.equal(calls, cases.length + 4);
    }
});

async function instagramReceipt(status, data) {
    const endpoints = [];
    const deps = { './base': BasePublisher, '../../utils/logger': logger };
    const Instagram = isolated('lib/social-publishers/instagram.js', deps, async url => {
        endpoints.push(url.split('/').pop());
        if (endpoints.length === 1) return { ok: true, status: 200, json: async () => ({ id: 'container' }) };
        return { ok: status >= 200 && status < 300, status, json: async () => data };
    });
    try {
        return await new Instagram().publish({ body: 'fixture', media_urls: ['fixture'] },
            { is_connected: true, account_id: 'fixture', access_token: 'fixture' });
    } finally {
        assert.deepEqual(endpoints, ['media', 'media_publish']);
    }
}

test('Instagram accepts confirmed media including documented attachment warnings', async () => {
    const id = '17920238422030506';
    for (const extra of [{}, { config_issue: 'CAPTION_NOT_ATTACHED' },
        { caption_add_on_attachment_status: 'POLL_CREATION_FAILURE' }]) {
        const result = await instagramReceipt(200, { id, ...extra });
        assert.equal(result.postId, id);
        assert.equal(result.postUrl, 'https://instagram.com/p/' + id);
    }
    for (const status of [400, 429]) {
        await assert.rejects(instagramReceipt(status, { error: { message: 'no' } }),
            { deliveryRejected: true, retryable: status === 429 });
    }
});

test('Instagram never confirms or retries a nonfinal or contradictory publish response', async () => {
    const id = '178999';
    const error = { message: 'contradiction' };
    for (const [status, data] of [
        [202, { id }], [200, { id, status: 'pending' }], [200, { id, success: false }],
        [200, { id, error }], [400, { id, error }], [429, { id, error }], [503, { id }],
        [200, { id, status_code: 'IN_PROGRESS' }], [200, { id, error_code: 100 }],
        [200, { id, ok: false }], [200, null], [200, {}], [200, { id: '0' }],
        [200, { id: 'receipt' }], [200, { id: 'N/A' }], [200, { id: 178999 }], [200, { id: '-1' }],
        [200, { id: '1.5' }], [200, { id: ' ' }], [200, { id: {} }], [200, { id: true }], [200, { id: [id] }]
    ]) {
        const f = fixture(['instagram']);
        f.results.instagram = () => instagramReceipt(status, data);
        await f.approve();
        const response = await f.publish();
        assert.equal(response.data.success, false);
        assert.equal(response.data.status, 'unknown');
        assert.deepEqual(response.data.errors, { instagram: 'unknown' });
        assert.equal(f.post.platform_post_ids.instagram, undefined);
        assert.equal(f.post.platform_urls.instagram, undefined);
        assert.ok(!f.post.published_at);
        assert.equal((await f.publish()).code, 409);
        assert.equal(f.calls.length, 1);
    }
});
