'use strict';

// "Беру": two managers press at once -> the database picks one owner, the other gets the name.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { takeLead, takeLoserMessage, TAKE_RESULT } = require('../services/leadTake');
const { DEFAULT_BUSINESS_CONTEXT } = require('../services/businessContext');

// Fake Postgres: every statement runs atomically (row lock), but callers interleave freely.
function createFakeDb(leads, users) {
    const calls = [];
    return {
        calls,
        async query(sql, params) {
            calls.push(sql);
            await new Promise((resolve) => setImmediate(resolve));
            if (/^\s*UPDATE leads/i.test(sql)) {
                const [actor, id, context] = params;
                const row = leads.get(id);
                const ok = row && (row.business_context || DEFAULT_BUSINESS_CONTEXT) === context
                    && !row.archived_at && row.assigned_to === null;
                if (!ok) return { rows: [] };
                row.assigned_to = actor;
                return { rows: [{ id, assigned_to: actor }] };
            }
            const [id, context] = params;
            const row = leads.get(id);
            if (!row || (row.business_context || DEFAULT_BUSINESS_CONTEXT) !== context || row.archived_at) return { rows: [] };
            return { rows: [{ id, assigned_to: row.assigned_to, owner_name: users.get(row.assigned_to) || null }] };
        }
    };
}

describe('takeLead', () => {
    const users = new Map([[10, 'Anna'], [11, 'Sergey']]);

    it('gives one winner when two managers take the same lead at once', async () => {
        const leads = new Map([[1, { id: 1, assigned_to: null }]]);
        const db = createFakeDb(leads, users);
        const [a, b] = await Promise.all([
            takeLead(db, { leadId: 1, userId: 10 }),
            takeLead(db, { leadId: 1, userId: 11 })
        ]);
        const results = [a.result, b.result].sort();
        assert.deepEqual(results, [TAKE_RESULT.TAKEN, TAKE_RESULT.TAKEN_BY_OTHER].sort());
        const winner = a.result === TAKE_RESULT.TAKEN ? 10 : 11;
        assert.equal(leads.get(1).assigned_to, winner);
        const loser = a.result === TAKE_RESULT.TAKEN_BY_OTHER ? a : b;
        assert.equal(loser.ownerId, winner);
        assert.equal(takeLoserMessage(loser), `Уже взяв(ла) ${users.get(winner)}`);
    });

    it('stays one owner with ten simultaneous presses', async () => {
        const leads = new Map([[5, { id: 5, assigned_to: null }]]);
        const db = createFakeDb(leads, users);
        const outcomes = await Promise.all(Array.from({ length: 10 }, (_, i) => takeLead(db, { leadId: 5, userId: 100 + i })));
        assert.equal(outcomes.filter((o) => o.result === TAKE_RESULT.TAKEN).length, 1);
        assert.equal(outcomes.filter((o) => o.result === TAKE_RESULT.TAKEN_BY_OTHER).length, 9);
    });

    it('answers a repeated press by the owner as already mine', async () => {
        const leads = new Map([[2, { id: 2, assigned_to: null }]]);
        const db = createFakeDb(leads, users);
        assert.equal((await takeLead(db, { leadId: 2, userId: 10 })).result, TAKE_RESULT.TAKEN);
        assert.equal((await takeLead(db, { leadId: 2, userId: 10 })).result, TAKE_RESULT.ALREADY_MINE);
    });

    it('does not touch another business, archived or missing leads', async () => {
        const leads = new Map([
            [3, { id: 3, assigned_to: null, business_context: 'other' }],
            [4, { id: 4, assigned_to: null, archived_at: '2026-12-01' }]
        ]);
        const db = createFakeDb(leads, users);
        assert.equal((await takeLead(db, { leadId: 3, userId: 10 })).result, TAKE_RESULT.NOT_FOUND);
        assert.equal((await takeLead(db, { leadId: 4, userId: 10 })).result, TAKE_RESULT.NOT_FOUND);
        assert.equal((await takeLead(db, { leadId: 99, userId: 10 })).result, TAKE_RESULT.NOT_FOUND);
        assert.equal(leads.get(3).assigned_to, null);
    });

    it('decides the winner in one conditional UPDATE, not read-then-write', async () => {
        const leads = new Map([[1, { id: 1, assigned_to: null }]]);
        const db = createFakeDb(leads, users);
        await takeLead(db, { leadId: 1, userId: 10 });
        assert.match(db.calls[0], /UPDATE leads[\s\S]*assigned_to IS NULL[\s\S]*RETURNING/);
        assert.equal(db.calls.length, 1);
    });
});
