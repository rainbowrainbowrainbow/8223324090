'use strict';

// Departments for member selection come from the schedule groups and never offer a person
// who cannot use chat.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const MODULES = ['../services/parkWorkModuleAccess', '../services/chatDepartments'];
let listChatDepartments;

describe('chat departments', () => {
    before(() => {
        MODULES.forEach((name) => { delete require.cache[require.resolve(name)]; });
        const id = require.resolve('../services/parkWorkModuleAccess');
        require.cache[id] = { id, filename: id, loaded: true, exports: { loadParkWorkParticipants: async (db, moduleId) => (moduleId === 'chat' ? db.eligible : null) } };
        ({ listChatDepartments } = require('../services/chatDepartments'));
    });
    after(() => MODULES.forEach((name) => { delete require.cache[require.resolve(name)]; }));

    const database = (eligibleIds, staff) => {
        const queries = [];
        return {
            queries,
            eligible: new Map(eligibleIds.map((id) => [id, {}])),
            async query(sql, params) {
                queries.push({ sql: String(sql), params });
                if (!/FROM employee_profiles ep/.test(sql)) return { rows: [] };
                return { rows: staff.filter((row) => params[0].includes(row.user_id)) };
            }
        };
    };
    const staff = [
        { id: 1, user_id: 11, role_type: 'cook', department: 'cafe', secondary_professions: [] },
        { id: 2, user_id: 12, role_type: 'waiter', department: 'cafe', secondary_professions: ['cook'] },
        { id: 3, user_id: 13, role_type: 'cook', department: 'cafe', secondary_professions: [] },
        { id: 4, user_id: 14, role_type: 'animator', department: 'animators', secondary_professions: [] }
    ];

    it('«Кухня» holds every cook, also by a second profession, and only people with chat', async () => {
        const db = database([11, 12, 14], staff);
        const departments = await listChatDepartments(db);
        const find = (label) => departments.find((item) => item.label === label);
        assert.deepEqual(find('Кухня'), { key: 'cafe/kitchen', label: 'Кухня', parentKey: 'cafe', userIds: [11, 12] });
        assert.deepEqual(find('Кафе').userIds, [11, 12]);
        assert.deepEqual(find('Офіціанти').userIds, [12]);
        assert.deepEqual(departments.filter((item) => item.label === 'Аніматори').map((item) => item.key), ['animators'], 'no repeated name, no empty groups');
        assert.equal(departments.length, 4);
        const sql = db.queries.find((query) => /employee_profiles ep/.test(query.sql)).sql;
        assert.match(sql, /s\.is_active = true/);
        assert.match(sql, /ep\.is_active IS TRUE/);
    });

    it('asks for no staff when nobody can use chat', async () => {
        const db = database([], staff);
        assert.deepEqual(await listChatDepartments(db), []);
        assert.equal(db.queries.length, 0);
    });
});
