'use strict';

/**
 * Who does the thinking. An executor gets { work, tools, signal } and answers with one outcome:
 *   { type: 'submit', summary, facts, actions, notDone, unknown, data } · { type: 'question', key, question, options, risk }
 *   { type: 'wait_agents' } · { type: 'wait_approval' } · { type: 'fail', code }; `costMinor` when the run cost money.
 * It has no database and no identity: `tools.call(action, params, { key })` is its only way into the CRM.
 *
 * Connected now: `script`, ready steps without a model and without payment. A personal agent (mcp_events) and a paid one (api)
 * plug in here after a separate decision of the owner: docs/specs/agent-work.md, «Executors».
 */
const script = require('./script');

const CONNECTED = Object.freeze({ script });

const executorFor = agent => (Object.hasOwn(CONNECTED, String(agent?.executor)) ? CONNECTED[agent.executor] : null);

module.exports = { executorFor };
