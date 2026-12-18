'use strict';

// Package 3, items 18 and 19 on a real database and the real signed-in app.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const CHAT = '/api/chat/channels';

test('channel notes and channel archive follow current channel membership', async t => {
    const f = await createParkWorkFixture();
    const { db, root, actors: [member, outsider, foreign], api, park, dar, org } = f;
    const id = {};
    const ids = response => {
        assert.equal(response.status, 200, JSON.stringify(response.data));
        return response.data.map(row => row.id);
    };
    const channelNotes = actor => api(actor, 'GET', `/api/notes?channelId=${id.channel}`);
    const createNote = (actor, body) => api(actor, 'POST', '/api/notes', body);
    const setMember = async (user, on) => db.query(on
        ? 'INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING'
        : 'DELETE FROM chat_channel_members WHERE channel_id = $1 AND user_id = $2', [id.channel, user.id]);
    try {
        const created = await api(root, 'POST', CHAT, { name: 'Synthetic-notes-' + f.suffix });
        assert.equal(created.status, 201, JSON.stringify(created.data));
        id.channel = created.data.id;
        await setMember(member, true);

        await t.test('a channel note is for members, a private note for its author', async () => {
            const shared = await createNote(root, { content: 'SHARED', is_shared: true, channel_id: id.channel });
            const hidden = await createNote(root, { content: 'PRIVATE', is_shared: false, channel_id: id.channel });
            assert.equal(shared.status, 200, JSON.stringify(shared.data));
            assert.equal(shared.data.visibility, 'channel');
            assert.equal(hidden.data.visibility, 'private');
            id.shared = shared.data.id; id.hidden = hidden.data.id;
            assert.deepEqual(ids(await channelNotes(root)).sort(), [id.shared, id.hidden].sort());
            assert.deepEqual(ids(await channelNotes(member)), [id.shared]);
            for (const path of ['/api/notes', '/api/board/notes']) {
                const list = await api(member, 'GET', path);
                assert.equal(JSON.stringify(list.data).includes('SHARED'), true, path);
                assert.equal(JSON.stringify(list.data).includes('PRIVATE'), false, path);
            }
        });

        await t.test('a non-member reads nothing and cannot write by sending the channel id', async () => {
            const denied = await channelNotes(outsider);
            assert.deepEqual([denied.status, denied.data.code], [403, 'note_channel_forbidden']);
            assert.equal((await api(outsider, 'GET', '/api/notes?channelId=abc')).status, 400);
            for (const path of ['/api/notes', '/api/board/notes']) {
                assert.equal(JSON.stringify((await api(outsider, 'GET', path)).data).includes('SHARED'), false, path);
            }
            for (const is_shared of [true, false]) {
                assert.equal((await createNote(outsider, { content: 'INTRUDER', is_shared, channel_id: id.channel })).status, 403);
            }
            assert.equal((await db.query("SELECT 1 FROM quick_notes WHERE text = 'INTRUDER'")).rowCount, 0);
        });

        await t.test('only the author changes a note, on both APIs, even next to the creator role', async () => {
            const own = await createNote(member, { content: 'MEMBER NOTE', is_shared: true, channel_id: id.channel });
            id.memberNote = own.data.id;
            for (const actor of [root, outsider]) {
                assert.equal((await api(actor, 'PUT', `/api/notes/${id.memberNote}`, { content: 'X' })).status, 404);
                assert.equal((await api(actor, 'DELETE', `/api/notes/${id.memberNote}`)).status, 404);
                assert.notEqual((await api(actor, 'PATCH', `/api/board/notes/${id.memberNote}`, { text: 'X' })).status, 200);
                assert.notEqual((await api(actor, 'DELETE', `/api/board/notes/${id.memberNote}`)).status, 200);
            }
            const { rows: [row] } = await db.query('SELECT text FROM quick_notes WHERE id = $1', [id.memberNote]);
            assert.equal(row.text, 'MEMBER NOTE');
        });

        await t.test('editing works, long text is whole, text over the limit is refused', async () => {
            const long = 'Довга нотатка 👍 '.repeat(100).trim();
            const edited = await api(root, 'PUT', `/api/notes/${id.shared}`, { content: long, is_shared: true });
            assert.equal(edited.status, 200, JSON.stringify(edited.data));
            assert.equal(edited.data.note.text, long);
            const seen = (await channelNotes(member)).data.find(note => note.id === id.shared);
            assert.equal(seen.text, long);
            const tooLong = await api(root, 'PUT', `/api/notes/${id.shared}`, { content: 'я'.repeat(4001) });
            assert.deepEqual([tooLong.status, tooLong.data.code], [400, 'note_too_long']);
            assert.equal((await createNote(root, { content: 'я'.repeat(4001), channel_id: id.channel })).status, 400);
            // Code from before migration 487 writes only the short column: its text must win.
            await db.query("UPDATE quick_notes SET text = 'OLD CODE EDIT' WHERE id = $1", [id.shared]);
            assert.equal((await channelNotes(member)).data.find(note => note.id === id.shared).text, 'OLD CODE EDIT');
        });

        await t.test('the author can move a note between private and channel', async () => {
            assert.equal((await api(root, 'PUT', `/api/notes/${id.hidden}`, { is_shared: true })).status, 200);
            assert.equal(ids(await channelNotes(member)).includes(id.hidden), true);
            assert.equal((await api(root, 'PUT', `/api/notes/${id.hidden}`, { is_shared: false })).status, 200);
            assert.equal(ids(await channelNotes(member)).includes(id.hidden), false);
        });

        await t.test('a board note without a channel stays a board note', async () => {
            const { rows: [note] } = await db.query(
                "INSERT INTO quick_notes (user_id, text, is_shared) VALUES ($1, 'BOARD NOTE', true) RETURNING id", [root.id]);
            assert.equal(ids(await channelNotes(root)).includes(note.id), false);
            assert.equal(JSON.stringify((await api(outsider, 'GET', '/api/board/notes')).data).includes('BOARD NOTE'), true);
            assert.equal((await api(outsider, 'GET', '/api/notes')).data.find(row => row.id === note.id).visibility, 'board');
            await db.query('DELETE FROM quick_notes WHERE id = $1', [note.id]);
        });

        await t.test('a former member loses the notes, including the one they wrote', async () => {
            await setMember(member, false);
            assert.equal((await channelNotes(member)).status, 403);
            assert.equal(JSON.stringify((await api(member, 'GET', '/api/notes')).data).includes('MEMBER NOTE'), false);
            assert.equal(JSON.stringify((await api(member, 'GET', '/api/board/notes')).data).includes('MEMBER NOTE'), false);
            assert.equal((await api(member, 'PUT', `/api/notes/${id.memberNote}`, { content: 'X' })).status, 404);
            assert.equal((await api(member, 'DELETE', `/api/notes/${id.memberNote}`)).status, 404);
            await setMember(member, true);
            assert.equal((await channelNotes(member)).status, 200);
        });

        await t.test('a person who now works in another business gets nothing', async () => {
            await setMember(foreign, true);
            assert.equal((await channelNotes(foreign)).status, 200);
            await db.query(`INSERT INTO business_memberships (organization_id, business_id, user_id, role) VALUES ($1, $2, $3, 'hr')`,
                [org.id, dar.id, foreign.id]);
            await db.query('UPDATE business_memberships SET is_active = false WHERE business_id = $1 AND user_id = $2', [park.id, foreign.id]);
            for (const context of ['dar', 'event_genix']) {
                const list = await api(foreign, 'GET', `/api/notes?channelId=${id.channel}`, undefined, context);
                assert.notEqual(list.status, 200, context);
                const all = await api(foreign, 'GET', '/api/notes', undefined, context);
                assert.equal(JSON.stringify(all.data).includes('OLD CODE EDIT'), false, context);
                assert.notEqual((await api(foreign, 'GET', '/api/chat/archived-channels', undefined, context)).status, 200, context);
            }
        });

        await t.test('an archived channel leaves every list, refuses messages and closes its notes', async () => {
            const sent = await api(root, 'POST', `${CHAT}/${id.channel}/messages`, { content: 'HISTORY-' + f.suffix });
            assert.equal(sent.status < 300, true, JSON.stringify(sent.data));
            id.members = (await db.query('SELECT user_id FROM chat_channel_members WHERE channel_id = $1 ORDER BY user_id', [id.channel])).rows;
            assert.equal((await api(root, 'PATCH', `${CHAT}/${id.channel}`, { isArchived: true })).status, 200);
            for (const actor of [root, member]) {
                assert.equal(ids(await api(actor, 'GET', CHAT)).includes(id.channel), false);
                assert.equal((await api(actor, 'POST', `${CHAT}/${id.channel}/messages`, { content: 'LATE' })).status >= 400, true);
                assert.equal((await channelNotes(actor)).status, 403);
            }
            const found = await api(root, 'GET', '/api/chat/search?q=' + encodeURIComponent('HISTORY-' + f.suffix));
            assert.equal(JSON.stringify(found.data).includes('"content":"HISTORY-'), false);
            assert.equal((await db.query("SELECT 1 FROM chat_messages WHERE channel_id = $1 AND content = 'LATE'", [id.channel])).rowCount, 0);
        });

        await t.test('members find it in the archive, others do not learn that it exists', async () => {
            const find = async actor => (await api(actor, 'GET', '/api/chat/archived-channels')).data.find(row => row.id === id.channel);
            assert.equal((await find(root)).canRestore, true);
            assert.equal((await find(member)).canRestore, false);
            assert.equal(await find(outsider), undefined);
            assert.equal((await api(outsider, 'POST', `${CHAT}/${id.channel}/restore`)).status, 404);
            assert.equal((await api(member, 'POST', `${CHAT}/${id.channel}/restore`)).status, 403);
            assert.equal((await db.query('SELECT is_archived FROM chat_channels WHERE id = $1', [id.channel])).rows[0].is_archived, true);
        });

        await t.test('restore returns the same channel with history and members, twice is harmless', async () => {
            const first = await api(root, 'POST', `${CHAT}/${id.channel}/restore`);
            assert.deepEqual([first.status, first.data.restored], [200, true]);
            const second = await api(root, 'POST', `${CHAT}/${id.channel}/restore`);
            assert.deepEqual([second.status, second.data.restored], [200, false]);
            assert.equal(ids(await api(member, 'GET', CHAT)).filter(row => row === id.channel).length, 1);
            const history = await api(member, 'GET', `${CHAT}/${id.channel}/messages`);
            assert.equal(JSON.stringify(history.data).includes('HISTORY-' + f.suffix), true);
            const after = (await db.query('SELECT user_id FROM chat_channel_members WHERE channel_id = $1 ORDER BY user_id', [id.channel])).rows;
            assert.deepEqual(after, id.members);
            assert.equal((await channelNotes(member)).status, 200);
        });

        await t.test('a newer active channel with the same unique key gives a clear conflict', async () => {
            const { rows: [index] } = await db.query("SELECT indexdef FROM pg_indexes WHERE indexname = 'uniq_chat_channels_booking_active'");
            assert.ok(index, 'the partial unique index exists');
            const twin = await api(root, 'POST', CHAT, { name: 'Synthetic-twin-' + f.suffix });
            id.twin = twin.data.id;
            const link = "UPDATE chat_channels SET linked_entity_type = 'booking', linked_entity_id = $2 WHERE id = $1";
            const key = 'BK-SYNTH-' + f.suffix;
            await db.query(link, [id.channel, key]);
            assert.equal((await api(root, 'DELETE', `${CHAT}/${id.channel}`)).status, 200);
            await db.query(link, [id.twin, key]);
            const refused = await api(root, 'POST', `${CHAT}/${id.channel}/restore`);
            assert.deepEqual([refused.status, refused.data.code], [409, 'channel_restore_conflict'], JSON.stringify([refused, index]));
            assert.equal((await db.query('SELECT is_archived FROM chat_channels WHERE id = $1', [id.channel])).rows[0].is_archived, true);
        });
    } finally {
        await db.end();
    }
});
