'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { inChatTransaction, lockChatQueue, nextChatSeq } = require('../services/chatSeq');

const root = path.join(__dirname, '..');
const sources = ['services', 'routes'].flatMap(folder => fs.readdirSync(path.join(root, folder), { recursive: true })
    .filter(name => name.endsWith('.js')).map(name => path.join(folder, name).replaceAll('\\', '/')))
    .map(name => [name, fs.readFileSync(path.join(root, name), 'utf8')]);

test('every message takes its number in the queue of its chat', () => {
    const direct = sources.filter(([, text]) => /next_chat_seq\(/.test(text)).map(([name]) => name).sort();
    // The planned messages take the queues of all their chats first, then number them in one statement.
    assert.deepEqual(direct, ['services/chatScheduledAccess.js', 'services/chatSeq.js']);
    const planned = sources.find(([name]) => name === 'services/chatScheduledAccess.js')[1];
    assert.ok(planned.indexOf('await lockChatQueue(client, channelId)') < planned.indexOf('next_chat_seq('));
    for (const [name, text] of sources.filter(([, source]) => /INSERT INTO chat_messages\b/.test(source))) {
        assert.match(text, /nextChatSeq\(client, /, name);
    }
});

test('the number and the lock are one request, and one chat is one lock', async () => {
    const asked = [];
    const client = { query: async (sql, params) => { asked.push([sql, params]); return { rows: [{ seq: 5 }] }; } };
    assert.equal(await nextChatSeq(client, 12), 5);
    await lockChatQueue(client, 12);
    assert.equal(asked.length, 2);
    const lock = /pg_advisory_xact_lock\(.*?, 0\)\)/;
    assert.equal(asked[0][0].match(lock)[0], asked[1][0].match(lock)[0]);
    assert.deepEqual(asked.map(item => item[1]), [[12], [12]]);
});

test('a writer without a transaction gets one, and gives the connection back after a failure', async () => {
    const steps = [];
    const pool = { connect: async () => ({ query: async sql => { steps.push(sql); }, release: () => steps.push('release') }) };
    assert.equal(await inChatTransaction(pool, async () => 'done'), 'done');
    await assert.rejects(inChatTransaction(pool, async () => { throw new Error('synthetic'); }), /synthetic/);
    assert.deepEqual(steps, ['BEGIN', 'COMMIT', 'release', 'BEGIN', 'ROLLBACK', 'release']);
});
