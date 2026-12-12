'use strict';

// Owner decision (stage 3): the literal admin role views and uploads in the sound library
// so it can pin announcements from the sound cards. No other role gains access.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { PAGE_ACCESS, resolveCapability, buildCapabilityCatalog } = require('../services/accountAccessPolicy');

// The accountant page preset includes /sound (read-only review) by owner decision AC-17 B,
// docs/access-decisions/AC-17.md; music writes stay with the sound roles.
const BEFORE = ['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'art_director', 'accountant'];
const WITHOUT = ['hr', 'marketer', 'it_specialist', 'animator', 'instructor', 'reception', 'waiter'];

test('the /sound page grants exactly the previous roles plus admin (and the AC-17 accountant preset)', () => {
    assert.deepEqual([...PAGE_ACCESS['/sound']].sort(), [...BEFORE, 'admin'].sort());
    assert.deepEqual([...buildCapabilityCatalog().pageRoles['/sound']].sort(), [...BEFORE, 'admin'].sort(),
        'js/auth.js PAGE_ACCESS comes from this catalog');
    assert.equal(resolveCapability({ role: 'admin', roles: ['admin'] }, '/sound', { type: 'page' }).allowed, true);
    for (const role of WITHOUT)
        assert.equal(resolveCapability({ role, roles: [role] }, '/sound', { type: 'page' }).allowed, false, role);
});

async function startMusic(t, role, queries) {
    const routePath = require.resolve('../routes/music');
    const dbPath = require.resolve('../db');
    const authPath = require.resolve('../middleware/auth');
    const previous = [routePath, dbPath, authPath].map(key => require.cache[key]);
    t.after(() => [routePath, dbPath, authPath].forEach((key, index) => {
        if (previous[index]) require.cache[key] = previous[index]; else delete require.cache[key];
    }));
    const realAuth = require('../middleware/auth');
    const query = async sql => {
        queries.push(String(sql).replace(/\s+/g, ' ').trim());
        return { rows: [], rowCount: 0 };
    };
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true,
        exports: { pool: { query, connect: async () => ({ query, release() {} }) } } };
    require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: {
        ...realAuth,
        authenticateToken: (req, _res, next) => { req.user = { id: 5, username: 'sound-access', role, roles: [role] }; next(); },
    } };
    delete require.cache[routePath];
    const app = express();
    app.use('/api/music', require('../routes/music'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    return 'http://127.0.0.1:' + server.address().port + '/api/music/';
}

test('admin lists the sound library and reaches the upload handler; other roles get 403', async t => {
    const queries = [];
    const admin = await startMusic(t, 'admin', queries);
    const listed = await fetch(admin + 'library');
    assert.equal(listed.status, 200);
    assert.ok(queries.some(text => /FROM sounds/.test(text)), 'the real library query ran');
    const upload = await fetch(admin + 'library/upload', { method: 'POST', body: new FormData() });
    assert.equal(upload.status, 400, 'past the role guard, the handler rejects the empty upload');

    for (const role of ['hr', 'marketer', 'animator']) {
        const seen = [];
        const origin = await startMusic(t, role, seen);
        assert.equal((await fetch(origin + 'library')).status, 403, role);
        assert.equal((await fetch(origin + 'library/upload', { method: 'POST', body: new FormData() })).status, 403, role);
        assert.deepEqual(seen, [], role);
    }
});
