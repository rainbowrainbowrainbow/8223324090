'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { keepUrgentMention } = require('../services/chatUrgentMentionAccess');
const { pickClientMetadata } = require('../services/chatMessageMetadata');

const person = (role, extra = {}) => ({ id: 1, username: 'user-1', role, extra_roles: [], page_allowlist: [], page_denylist: [],
    action_allowlist: [], action_denylist: [], business_contexts: ['event_genix'], default_business_context: 'event_genix', is_active: true, ...extra });

test('only a person with the right keeps «Терміново»; for others the message becomes an ordinary one', () => {
    for (const role of ['creator', 'director', 'admin', 'senior_manager']) {
        assert.deepEqual(keepUrgentMention(person(role), { urgentMention: true }), { urgentMention: true }, role);
    }
    for (const role of ['manager', 'animator', 'accountant']) {
        assert.equal(keepUrgentMention(person(role), { urgentMention: true }), null, role);
        assert.deepEqual(keepUrgentMention(person(role), { urgentMention: true, keepExpanded: true }), { keepExpanded: true }, role);
    }
    assert.equal(keepUrgentMention(person('animator'), null), null);
});

test('the client flag is a plain true and the send route checks the right', () => {
    assert.deepEqual(pickClientMetadata({ urgentMention: true }), { urgentMention: true });
    assert.equal(pickClientMetadata({ urgentMention: 'yes' }), null);
    const routes = fs.readFileSync(path.join(__dirname, '../routes/chat.js'), 'utf8');
    assert.ok(routes.includes('metadata = keepUrgentMention(req.user, pickClientMetadata(metadata));'));
});
