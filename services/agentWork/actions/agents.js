'use strict';

/** One agent asks another. The person who started the work stays the same, so passing it on never adds a right. */
const { moduleOpen } = require('../people');
const params = require('./params');

const delegate = {
    key: 'agents.delegate', title: 'Просити іншого агента', risk: 'ordinary', writes: true,
    requires: { page: '/tasks', actions: ['agents.use', 'tasks.create'] }, businesses: null, audience: 'task',
    normalize: input => ({
        agentId: params.id(input.agentId, { name: 'агент' }), roleKey: params.text(input.roleKey, 32, { name: 'роль агента' }),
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
