'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
    parseScheduledContent, parseScheduledTime, rescheduleScheduledChatMessage, cancelScheduledChatMessage
} = require('../services/chatScheduledAccess');

const NOW = Date.parse('2026-12-18T10:00:00Z');
const codeOf = fn => { try { fn(); return null; } catch (err) { return err.scheduledCode; } };

// Answers the conditional UPDATE first, then the follow-up read.
function fakeDb(updated, current) {
    const queries = [];
    return {
        queries,
        query: async (sql, params) => {
            queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
            return { rows: queries.length === 1 ? updated : current };
        }
    };
}

describe('scheduled chat messages', () => {
    it('accepts only a real future instant with an explicit zone', () => {
        assert.equal(new Date(parseScheduledTime('2026-12-18T12:01:00+02:00', NOW)).toISOString(), '2026-12-18T10:01:00.000Z');
        for (const value of [undefined, null, 5, '', 'tomorrow', '2026-12-19', '2026-12-19T10:00', '2027-02-30T10:00:00Z', '2027-13-01T10:00:00Z', '2027-01-01T25:00:00Z']) {
            assert.equal(codeOf(() => parseScheduledTime(value, NOW)), 'schedule_time_invalid', String(value));
        }
        assert.equal(codeOf(() => parseScheduledTime('2026-12-18T10:00:00Z', NOW)), 'schedule_time_past');
        assert.equal(codeOf(() => parseScheduledTime('2026-12-18T11:59:00+02:00', NOW)), 'schedule_time_past');
    });

    it('accepts text within the limits of a normal message', () => {
        assert.equal(parseScheduledContent('  Привіт \n'), 'Привіт');
        assert.equal(parseScheduledContent('x'.repeat(4000)).length, 4000);
        assert.equal(codeOf(() => parseScheduledContent('x'.repeat(4001))), 'content_too_long');
        for (const value of ['   ', undefined, {}, ['a']]) assert.equal(codeOf(() => parseScheduledContent(value)), 'content_invalid');
    });

    it('changes only the own message that still waits, in one conditional update', async () => {
        const row = { id: 5, channel_id: 2, content: 'a', scheduled_at: 't' };
        for (const [run, set] of [
            [db => rescheduleScheduledChatMessage(db, { messageId: 5, userId: 7, scheduledAt: 'T2' }), /SET scheduled_at = \$/],
            [db => cancelScheduledChatMessage(db, { messageId: 5, userId: 7 }), /SET deleted_at = NOW\(\)/]
        ]) {
            const db = fakeDb([row]);
            const changed = await run(db);
            assert.deepEqual([changed.id, changed.channelId], [5, 2]);
            assert.equal(db.queries.length, 1);
            assert.match(db.queries[0].sql, set);
            for (const guard of [/\bid = \$/, /user_id = \$/, /is_scheduled (IS TRUE|= true)/, /deleted_at IS NULL/]) {
                assert.match(db.queries[0].sql.split('WHERE')[1], guard);
            }
        }
    });

    it('tells a sent message from a cancelled or foreign one', async () => {
        const cancel = current => cancelScheduledChatMessage(fakeDb([], current), { messageId: 5, userId: 7 });
        await assert.rejects(cancel([{ is_scheduled: false, deleted_at: null }]), { scheduledCode: 'already_sent' });
        await assert.rejects(cancel([{ is_scheduled: true, deleted_at: 'x' }]), { scheduledCode: 'scheduled_not_found' });
        await assert.rejects(cancel([]), { scheduledCode: 'scheduled_not_found' });
    });
});
