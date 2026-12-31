'use strict';

/**
 * Everything an agent can do in the CRM. A key that is not here does not exist for an agent (`unknown_action`).
 * The shape of a definition and how another section adds its own: docs/specs/agent-work.md, «Actions».
 */
const { ACTION_PERMISSION_BY_KEY, PAGE_PERMISSION_BY_KEY } = require('../../../config/permissionRegistry');
const { createLogger } = require('../../../utils/logger');

const log = createLogger('AgentWorkActions');
const RISKS = Object.freeze(['ordinary', 'sensitive', 'critical']);
const AUDIENCES = Object.freeze(['group', 'task', 'private']);

/** What is wrong with a definition, or null. A wrong one is left out, so a mistake closes an action and never opens it. */
function problemWith(definition) {
    if (!/^[a-z][a-z_]*\.[a-z][a-z_]*$/.test(definition?.key || '')) return 'key';
    if (!String(definition.title || '').trim()) return 'title';
    if (!RISKS.includes(definition.risk)) return 'risk';
    if (typeof definition.writes !== 'boolean') return 'writes';
    if (!AUDIENCES.includes(definition.audience)) return 'audience';
    if (definition.businesses !== null && !(Array.isArray(definition.businesses) && definition.businesses.length)) return 'businesses';
    const { page, actions = [] } = definition.requires || {};
    if (!page && !actions.length) return 'requires';
    if (page && !PAGE_PERMISSION_BY_KEY[page]) return `requires.page ${page}`;
    const unknown = actions.find(action => !ACTION_PERMISSION_BY_KEY[action]);
    if (unknown) return `requires.actions ${unknown}`;
    if (['normalize', 'resource', 'authorize', 'execute'].some(name => typeof definition[name] !== 'function')) return 'functions';
    if (definition.records !== undefined && typeof definition.records !== 'function') return 'records';
    if (definition.risk !== 'ordinary' && typeof definition.approval?.facts !== 'function') return 'approval.facts';
    if (definition.approval?.permission && !ACTION_PERMISSION_BY_KEY[definition.approval.permission]) return 'approval.permission';
    if (definition.personOnly !== undefined && !(typeof definition.personOnly === 'string' && definition.personOnly.trim())) return 'personOnly';
    return null;
}

function createRegistry(definitions) {
    const actions = new Map();
    const problems = [];
    for (const definition of definitions) {
        const problem = problemWith(definition) || (actions.has(definition.key) ? 'duplicate' : null);
        if (problem) problems.push({ key: String(definition?.key || '?'), problem });
        else actions.set(definition.key, Object.freeze({ ...definition }));
    }
    for (const { key, problem } of problems) log.error(`Agent action ${key} is left out: ${problem}`);
    return Object.freeze({
        get: key => actions.get(String(key)) || null,
        list: businessContext => [...actions.values()].filter(action => !businessContext || worksIn(action, businessContext)),
        problems: Object.freeze(problems)
    });
}

const worksIn = (action, businessContext) => action.businesses === null || action.businesses.includes(businessContext);

const registry = createRegistry([
    ...require('./tasks'),
    ...require('./chat'),
    ...require('./stock'),
    ...require('./repairs'),
    ...require('./agents')
    // Suppliers and purchase drafts are written in services/suppliers/agentActions.js (branch claude/suppliers):
    // add `...require('../../suppliers/agentActions')` here when both branches are together. tests/agent-work-actions.test.js reminds.
]);

module.exports = { createRegistry, problemWith, registry, worksIn };
