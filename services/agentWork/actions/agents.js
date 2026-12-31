'use strict';

/** One agent asks another. The person who started the work stays the same, so passing it on never adds a right. */
const { ROLES } = require('../constants');
const { refuse } = require('../errors');
const { moduleOpen } = require('../people');
const params = require('./params');

function roleOf(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || !Object.hasOwn(ROLES, value)) throw refuse('bad_params', 400, 'Невідома роль агента.');
    return value;
}

const delegate = {
    key: 'agents.delegate', title: 'Просити іншого агента', risk: 'ordinary', writes: true,
    // What the other agent has read keeps its own closed doors; here is only that somebody was asked.
    requires: { page: '/tasks', actions: ['agents.use', 'tasks.create'] }, reveals: { page: '/tasks' }, businesses: null, audience: 'task',
    normalize: input => ({
        agentId: params.id(input.agentId, { name: 'агент' }), roleKey: roleOf(input.roleKey),
        // The same step inside one piece of work is done once, whoever asks for it.
        step: params.text(input.step, 120, { required: true, name: 'крок' }),
        goal: params.text(input.goal, 600, { required: true, name: 'що зробити' }),
        input: input.input && typeof input.input === 'object' && !Array.isArray(input.input) && JSON.stringify(input.input).length <= 2000 ? input.input : {}
    }),
    resource: input => ({ type: 'agent', id: String(input.agentId || input.roleKey || '') }),
    authorize: async ({ user, businessContext }) => moduleOpen(user, businessContext, 'tasks'),
    execute: context => require('../delegations').createChild(context)
};

module.exports = [delegate];
