'use strict';

/**
 * Sections give agents their actions in files of their own. This guards the places where branches meet:
 * a file with actions that nobody has put into the registry would leave agents without them, silently.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { registry } = require('../services/agentWork/actions');
const { ROLES } = require('../services/agentWork/constants');

const SERVICES = path.join(__dirname, '../services');
const files = fs.readdirSync(SERVICES, { recursive: true }).map(String).filter(file => /(^|[\\/])agentActions\.js$/.test(file));

test('every file agentActions.js is in the registry of agent work', () => {
    for (const file of files) {
        const definitions = require(path.join(SERVICES, file));
        assert.ok(Array.isArray(definitions) && definitions.length, `${file} exports a list of actions`);
        for (const { key } of definitions) assert.ok(registry.get(key), `${file}: add «${key}» to the registry in services/agentWork/actions/index.js (or see the log for what is wrong in it)`);
    }
});

// The CRM has no key for these: it decides by the task itself (taskPolicy.canRescheduleTask), and so does the action.
const DECIDED_BY_THE_RECORD = new Set(['tasks.move_due']);

test('an action that changes the CRM names the right of a person to do the same', () => {
    for (const action of registry.list().filter(one => one.writes && !DECIDED_BY_THE_RECORD.has(one.key))) {
        assert.ok(action.requires.actions?.length, `${action.key}: opening a page is not a right to change it`);
    }
});

test('the purchase actions of the role «Закупівлі» are named as in the shared contract', () => {
    const suppliers = files.some(file => /suppliers/.test(file));
    const later = ['suppliers.match', 'suppliers.alternatives', 'procurement.prepare_draft'];
    for (const key of later) {
        assert.ok(ROLES.procurement.actions.includes(key), key);
        if (suppliers) assert.ok(registry.get(key), key);
    }
    if (!suppliers) return;
    // A draft is within the role; what is ordered and paid is decided by a person on the page of purchases.
    assert.equal(registry.get('procurement.prepare_draft').risk, 'ordinary');
    assert.ok(registry.get('procurement.place_order')?.personOnly, 'procurement.place_order: add personOnly with the words of the refusal, so that nobody is offered to give it to an agent');
});
