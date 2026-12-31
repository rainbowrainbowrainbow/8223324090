'use strict';

/** AI agents for the rest of the CRM. Other sections use only these four; the contract is in docs/specs/agent-work.md. */
const { eligibleAgents } = require('./agents');
const { delegate, statesForSource } = require('./delegations');
const { isEnabled } = require('./settings');

module.exports = { delegate, eligibleAgents, isEnabled, statesForSource };
