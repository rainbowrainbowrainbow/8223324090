'use strict';

const { ROLE_HIERARCHY, resolveCapability } = require('./accountAccessPolicy');
const { randomUUID } = require('node:crypto');

const KEY = 'mobile-navigation:v1';
const owner = 'creator';
const roles = ROLE_HIERARCHY.filter(key => key !== owner);
const configurable = account => roles.includes(account.role);
const initial = { revision: 'initial', roles: ['director', 'vice_director', 'senior_manager', 'manager', 'admin'], users: {} };

function manages(user) {
    return user.platformRole === owner && !user.imp && !user.impBy
        && resolveCapability(user, 'manage_accounts', { type: 'action' }).allowed;
}

function decision(user, policy) {
    const manage = manages(user);
    const override = policy.users[user.id];
    const byRole = new Set(policy.roles);
    const enabled = user.platformRole === owner || (override === undefined ? byRole.has(user.role) : override === true);
    return { userId: user.id, enabled, manage };
}

function validPolicy(input, staff) {
    const ids = new Set(staff.filter(configurable).map(row => String(row.id)));
    return typeof input?.revision === 'string' && Array.isArray(input.roles)
        && input.roles.length <= roles.length && input.roles.every(role => roles.includes(role))
        && new Set(input.roles).size === input.roles.length
        && input.users && typeof input.users === 'object' && !Array.isArray(input.users)
        && Object.entries(input.users).every(([id, value]) => ids.has(id) && typeof value === 'boolean');
}

function register(router, pool, audit) {
    async function load() {
        const result = await pool.query('SELECT value FROM settings WHERE key = $1', [KEY]);
        return result.rows.length ? JSON.parse(result.rows[0].value) : initial;
    }

    async function employees() {
        return (await pool.query('SELECT id, name, role FROM users WHERE is_active = TRUE ORDER BY name, id')).rows;
    }

    function handle(admin, action) {
        return async (req, res, next) => {
            res.set('Cache-Control', 'private, no-store');
            if (admin && !manages(req.user)) return res.sendStatus(403);
            try { await action(req, res); } catch (error) { next(error); }
        };
    }

    router.get('/mobile-navigation', handle(false, async (req, res) => {
        res.json(decision(req.user, await load()));
    }));
    router.get('/mobile-navigation/policy', handle(true, async (req, res) => {
        const [policy, staff] = await Promise.all([load(), employees()]);
        res.json({ policy, roles, staff: staff.filter(configurable) });
    }));
    router.put('/mobile-navigation/policy', handle(true, async (req, res) => {
        const staff = await employees();
        if (!validPolicy(req.body, staff)) return res.sendStatus(400);
        const previous = await load();
        if (previous.revision !== req.body.revision) return res.sendStatus(409);
        // Keep overrides for temporarily inactive accounts.
        const users = { ...previous.users };
        for (const employee of staff) delete users[employee.id];
        Object.assign(users, req.body.users);
        const policy = { revision: randomUUID(), roles: req.body.roles, users };
        const result = await pool.query(
            `INSERT INTO settings (key, value) VALUES ($1, $2)
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
             WHERE settings.value::jsonb->>'revision' = $3 RETURNING key`,
            [KEY, JSON.stringify(policy), previous.revision]);
        if (!result.rowCount) return res.sendStatus(409);
        audit('settings_update', 'settings', { username: req.user.username, target: KEY,
            details: { roles: policy.roles, exceptions: Object.keys(users).length }, ip: req.ip });
        res.json({ revision: policy.revision });
    }));
}

module.exports = { KEY, initial, decision, validPolicy, register };
