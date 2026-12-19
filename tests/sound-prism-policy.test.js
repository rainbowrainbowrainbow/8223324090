'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { SoundPolicy: P } = require('../js/sound-engine');
const root = path.join(__dirname, '..');

const ev = (kind, extra) => Object.assign({ kind }, extra || {});
const play = (prefs, e, state, now) => P.decide(prefs, e, state || P.newState(), now === undefined ? 1000 : now);

test('Prism is the default theme with the approved on/off split and full volume', () => {
    const d = P.defaultPrefs();
    assert.equal(d.theme, 'prism');
    assert.equal(d.volume, 1);
    assert.equal(d.enabled, true);
    for (const k of ['message-dm', 'mention', 'task-new', 'reminder', 'urgent', 'error']) assert.equal(d.kinds[k], true, k);
    for (const k of ['message-sent', 'message-group', 'task-complete']) assert.equal(d.kinds[k], false, k);
    assert.equal(P.KINDS.length, 9);
    assert.deepEqual(P.THEMES.slice().sort(), ['classic', 'prism', 'rock', 'subtle']);
});

test('the louder default reaches people who never moved the slider; a chosen volume stays', () => {
    assert.equal(P.normalizePrefs({ volume: 0.6 }).volume, 1, 'the old default is replaced');
    assert.equal(P.normalizePrefs({ volume: 0.6, volumeSet: true }).volume, 0.6, 'a chosen 60% stays');
    assert.equal(P.normalizePrefs({ volume: 0.3 }).volume, 0.3, 'any other saved volume was chosen');
    assert.equal(P.normalizePrefs({ volume: 0 }).volume, 0);
});

test('every Prism sound plays louder at full volume and never clips', () => {
    for (const kind of P.KINDS) {
        const wav = fs.readFileSync(path.join(root, 'sounds', 'prism', `${kind}.wav`));
        const start = wav.indexOf('data') + 8;
        let peak = 0;
        for (let i = start; i + 1 < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)) / 32768);
        assert.ok(P.outputGain(1, peak) * peak > 0.6 * peak * 3, `${kind}: at least three times the old default`);
        for (const v of [0.05, 0.3, 0.6, 0.9, 1]) assert.ok(P.outputGain(v, peak) * peak <= 1, `${kind} at ${v}`);
        assert.ok(P.outputGain(0.3, peak) < P.outputGain(0.6, peak) && P.outputGain(0.6, peak) < P.outputGain(1, peak));
    }
    assert.equal(P.outputGain(0, 0.3), 0);
    assert.equal(P.outputGain(1, 0), 1, 'an unknown peak is not boosted');
});

test('«Звуки чату» and «Інші звуки CRM» are independent', () => {
    const chatOff = P.normalizePrefs({ groups: { chat: false } });
    for (const kind of ['message-dm', 'mention', 'error']) assert.deepEqual(play(chatOff, ev(kind)).reason, 'group-off', kind);
    for (const kind of ['task-new', 'urgent', 'reminder']) assert.equal(play(chatOff, ev(kind)).play, true, kind);
    const otherOff = P.normalizePrefs({ groups: { other: false } });
    assert.equal(play(otherOff, ev('message-dm')).play, true);
    for (const kind of ['task-new', 'urgent', 'reminder']) assert.equal(play(otherOff, ev(kind)).reason, 'group-off', kind);
    assert.deepEqual(P.normalizePrefs({}).groups, { chat: true, other: true });
});

test('the server mute of a chat wins over a local «all messages»', () => {
    const prefs = P.normalizePrefs({ channels: { 7: 'all', 8: 'none' } });
    assert.equal(play(prefs, ev('message-dm', { channelId: 7, channelMuted: true })).reason, 'channel-mentions-only');
    assert.equal(play(prefs, ev('message-dm', { channelId: 7 })).play, true);
    assert.equal(play(prefs, ev('mention', { channelId: 8, channelMuted: true })).reason, 'channel-none');
});

test('every kind has a WAV file in sounds/prism', () => {
    for (const k of P.KINDS) assert.ok(fs.existsSync(path.join(root, 'sounds', 'prism', `${k}.wav`)), k);
});

test('normalizePrefs keeps valid values and drops garbage', () => {
    const n = P.normalizePrefs({ theme: 'nope', volume: 5, kinds: { error: false, bogus: true }, channels: { 7: 'none', 8: 'x' } });
    assert.equal(n.theme, 'prism');
    assert.equal(n.volume, 1);
    assert.equal(n.kinds.error, false);
    assert.equal(n.kinds.bogus, undefined);
    assert.equal(n.channels['7'], 'none');
    assert.equal(n.channels['8'], undefined);
    assert.equal(P.normalizePrefs(null).theme, 'prism');
});

test('message classification: own is silent, mention wins, dm vs group', () => {
    assert.equal(P.classifyMessage({ isOwn: true, mentioned: true }), null);
    assert.equal(P.classifyMessage({ mentioned: true, isDm: true }), 'mention');
    assert.equal(P.classifyMessage({ replyToMe: true }), 'mention');
    assert.equal(P.classifyMessage({ isDm: true }), 'message-dm');
    assert.equal(P.classifyMessage({ isDm: false }), 'message-group');
});

test('priority: urgent beats task-new, mention beats messages, sent is lowest', () => {
    assert.equal(P.resolveKind(['task-new', 'urgent']), 'urgent');
    assert.equal(P.resolveKind(['message-dm', 'mention']), 'mention');
    assert.equal(P.resolveKind(['message-group', 'message-dm']), 'message-dm');
    assert.equal(P.resolveKind(['message-sent', 'task-complete']), 'task-complete');
    assert.equal(P.resolveKind(['unknown']), null);
    assert.equal(P.isUrgentPriority('urgent'), true);
    assert.equal(P.isUrgentPriority('normal'), false);
});

test('default-on kinds play, default-off kinds are silent', () => {
    const d = P.defaultPrefs();
    assert.equal(play(d, ev('message-dm', { channelId: 1 })).play, true);
    assert.equal(play(d, ev('task-new')).play, true);
    assert.equal(play(d, ev('message-group', { channelId: 1 })).reason, 'kind-off');
    assert.equal(play(d, ev('message-sent')).reason, 'kind-off');
    assert.equal(play(d, ev('task-complete')).reason, 'kind-off');
    assert.equal(play(d, ev('nonsense')).reason, 'unknown-kind');
});

test('master off, do-not-disturb and important-only', () => {
    const d = P.defaultPrefs();
    assert.equal(play(Object.assign({}, d, { enabled: false }), ev('error')).reason, 'master-off');
    assert.equal(play(Object.assign({}, d, { dnd: true }), ev('urgent')).reason, 'dnd');
    const imp = Object.assign({}, d, { importantOnly: true });
    assert.equal(play(imp, ev('message-dm', { channelId: 1 })).reason, 'important-only');
    for (const k of ['mention', 'task-new', 'urgent', 'reminder', 'error']) assert.equal(play(imp, ev(k, { channelId: 1 })).play, true, k);
});

test('no incoming sound for own messages or the chat being viewed', () => {
    const d = P.defaultPrefs();
    assert.equal(play(d, ev('message-dm', { channelId: 1, isOwn: true })).reason, 'own-message');
    assert.equal(play(d, ev('mention', { channelId: 1, viewing: true })).reason, 'viewing');
});

test('per-chat modes: none, mentions-only, muted channel acts as mentions', () => {
    const d = P.defaultPrefs();
    d.channels = { 5: 'none', 6: 'mentions' };
    assert.equal(play(d, ev('mention', { channelId: 5 })).reason, 'channel-none');
    assert.equal(play(d, ev('message-dm', { channelId: 6 })).reason, 'channel-mentions-only');
    assert.equal(play(d, ev('mention', { channelId: 6 })).play, true);
    assert.equal(play(P.defaultPrefs(), ev('message-dm', { channelId: 9, channelMuted: true })).reason, 'channel-mentions-only');
});

test('dedupe: the same key plays once inside 8 s, again after', () => {
    const d = P.defaultPrefs();
    const state = P.newState();
    assert.equal(play(d, ev('task-new', { key: 'n1' }), state, 1000).play, true);
    assert.equal(play(d, ev('task-new', { key: 'n1' }), state, 5000).reason, 'duplicate');
    assert.equal(play(d, ev('task-new', { key: 'n1' }), state, 1000 + P.DEDUPE_WINDOW_MS + 1).play, true);
});

test('group throttle: one sound per 8 s per channel', () => {
    const d = P.defaultPrefs();
    d.kinds['message-group'] = true;
    const state = P.newState();
    assert.equal(play(d, ev('message-group', { channelId: 1, key: 'a' }), state, 1000).play, true);
    assert.equal(play(d, ev('message-group', { channelId: 1, key: 'b' }), state, 3000).reason, 'throttled');
    assert.equal(play(d, ev('message-group', { channelId: 2, key: 'c' }), state, 3000).play, true);
    assert.equal(play(d, ev('message-group', { channelId: 1, key: 'd' }), state, 1000 + P.GROUP_THROTTLE_MS).play, true);
});

test('volume = master x group volume', () => {
    const d = P.defaultPrefs();
    d.volume = 0.5;
    d.volumes.tasks = 0.5;
    assert.equal(play(d, ev('task-new')).volume, 0.25);
    assert.equal(play(d, ev('reminder')).volume, 0.5);
});

test('migration 484 is additive and carries the governance headers', () => {
    const sql = fs.readFileSync(path.join(root, 'db', 'migrations', '484_user_sound_settings.sql'), 'utf8');
    assert.match(sql, /^-- MIGRATION_KIND: schema/m);
    assert.match(sql, /^-- SAFETY:/m);
    assert.match(sql, /^-- ROLLBACK:/m);
    assert.doesNotMatch(sql.split('\n').filter((l) => !l.startsWith('--')).join('\n'), /\bDROP\b/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS user_sound_settings/);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS sound_reminded_for/);
});

test('task reminder signal claims due tasks and sends one event per task', async () => {
    const { checkTaskReminderSounds, CLAIM_SQL } = require('../services/taskReminderSound');
    assert.match(CLAIM_SQL, /sound_reminded_for IS DISTINCT FROM/);
    assert.match(CLAIM_SQL, /remind_at AT TIME ZONE 'UTC'\) <= NOW\(\)/);
    assert.match(CLAIM_SQL, /snoozed_until AT TIME ZONE 'UTC'\) <= NOW\(\)/);
    assert.doesNotMatch(CLAIM_SQL, /Europe\/Kyiv/);
    const calls = [];
    const fakePool = {
        query: async (sql, params) => {
            calls.push(params);
            return { rows: [{ id: 3, title: 'Call', priority: 'urgent', owner_user_id: 12, remind_key: '1797588000000' }] };
        }
    };
    const sent = [];
    await checkTaskReminderSounds({ dbPool: fakePool, send: async (uid, type, payload) => sent.push({ uid, type, payload }) });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].uid, '12');
    assert.equal(sent[0].type, 'task:reminder');
    assert.equal(sent[0].payload.meta.sound, 'reminder');
    assert.match(sent[0].payload.notificationId, /^reminder:3:1797588000000$/);
    assert.ok(calls[0][1].includes('done'));
});

test('sound settings route validates and stores a normalized copy', async () => {
    const db = require('../db');
    const queries = [];
    const original = db.pool.query;
    db.pool.query = async (sql, params) => { queries.push({ sql, params }); return { rowCount: 0, rows: [] }; };
    try {
        const router = require('../routes/soundSettings');
        const layer = (method) => router.stack.find((l) => l.route && l.route.methods[method]).route.stack[0].handle;
        const run = async (method, req) => {
            const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
            await layer(method)(req, res);
            return res;
        };
        let res = await run('get', { user: { id: 4 } });
        assert.equal(res.body.settings, null);
        res = await run('put', { user: { id: 4 }, body: { settings: { theme: 'bad', volume: 2, kinds: { error: false } } } });
        assert.equal(res.body.settings.theme, 'prism');
        assert.equal(res.body.settings.volume, 1);
        assert.equal(JSON.parse(queries.at(-1).params[1]).kinds.error, false);
        assert.equal((await run('put', { user: { id: 4 }, body: {} })).code, 400);
        assert.equal((await run('put', { body: { settings: {} } })).code, 401);
    } finally {
        db.pool.query = original;
    }
});
