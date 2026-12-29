'use strict';

// Real app, disposable database, two companies and synthetic rows of Park. Who may see or change what, and why:
// docs/access-decisions/ACCESS-2026-12-29-company-data-isolation.md

const test = require('node:test');
const assert = require('node:assert/strict');
const { DAY, MARK, createTwoCompanies } = require('../helpers/two-companies');

let f;
test.before(async () => { f = await createTwoCompanies(); });
test.after(() => f?.db.end());

test('records of Park are read only by people of Park', async t => {
    const { db, api, root, rows, parkDirector, foreignDirector, foreignManager, bothDirector } = f;
    const visible = [
        `/api/loyalty/customers?limit=100`, `/api/search?q=${MARK}`, '/api/notes', '/api/board/notes', `/api/notes/meeting/${rows.meeting_notes.id}`,
        '/api/notes/meetings', '/api/support/tickets', `/api/support/tickets/${rows.support_tickets.id}`, '/api/content/posts',
        `/api/content/posts/${rows.content_posts.id}`, '/api/content/templates', '/api/scripts', '/api/business-cards', '/api/workers', '/api/center/workers',
        '/api/center/overview', '/api/center/prices', '/api/center/prices/synthetic-price', '/api/decisions/pending', '/api/demo/sessions',
        `/api/afisha/${DAY}`, '/api/afisha', '/api/afisha/templates/list', '/api/warehouse/costumes', '/api/warehouse/pinata-designs', '/api/print/jobs',
        '/api/music/announcements', '/api/music/library', '/api/sound-library', '/api/guardian/rules', '/api/events/rules',
        `/api/sales/program-reviews/${MARK}%20program`
    ];
    for (const path of visible) {
        await t.test(`GET ${path.replace(/\d+/g, ':id')}`, async () => {
            const read = async (actor, business) => {
                const answer = await api(actor, 'GET', path, undefined, business);
                assert.ok(answer.status < 500, `${answer.status}`);
                return JSON.stringify(answer.data);
            };
            for (const actor of [foreignDirector, foreignManager]) {
                // The search repeats the question, so the question itself does not count.
                assert.ok(!(await read(actor, 'dar')).replaceAll(`"${MARK}"`, '').includes(MARK), `${actor.role} of the other company`);
            }
            for (const actor of [parkDirector, bothDirector, root]) {
                assert.ok((await read(actor, 'event_genix')).replaceAll(`"${MARK}"`, '').includes(MARK), `${actor.role} keeps the records`);
            }
        });
    }

    await t.test('totals of a period count the selected company', async () => {
        const total = async (actor, business) => (await api(actor, 'GET', `/api/stats/${DAY}/${DAY}`, undefined, business)).data;
        assert.ok(!JSON.stringify(await total(foreignDirector, 'dar')).includes(MARK));
        assert.notDeepEqual(await total(parkDirector, 'event_genix'), await total(foreignDirector, 'dar'));
    });

    await t.test('the history of a task and of a reply stays in the company', async () => {
        for (const path of [`/api/work-queue/tasks/${rows.tasks.id}/history`, `/api/work-queue/replies/${rows.conversations.id}/history`]) {
            assert.equal((await api(foreignDirector, 'GET', path, undefined, 'dar')).status, 404, path);
            for (const actor of [parkDirector, bothDirector, root]) assert.equal((await api(actor, 'GET', path)).status, 200, path);
        }
    });

    await t.test('people who answer in one company are not offered in the other', async () => {
        const owners = (await api(foreignDirector, 'GET', '/api/work-queue/reply-owners', undefined, 'dar')).data.users.map(user => user.id);
        assert.ok(!owners.includes(f.parkManager.id));
        assert.ok(owners.includes(foreignManager.id));
    });

    await t.test('the list of demonstrations opens without sign-in', async () => {
        assert.equal((await fetch(`${f.origin}/api/demo/scenarios`)).status, 200);
    });

    await t.test('screens shared by both companies still open in the other one', async () => {
        for (const path of ['/api/packages', '/api/loyalty/tiers', '/api/status/components', '/api/support/sla', '/api/print/templates',
            '/api/settings/language', '/api/reports/workflow-settings', '/api/omni/lead-assistant/settings', '/api/products/program-icon-settings',
            '/api/subscription/status', '/api/center/goals', '/api/center/report', '/api/reports/accountants']) {
            assert.equal((await api(foreignDirector, 'GET', path, undefined, 'dar')).status, 200, path);
        }
    });
});

test('records and settings of Park are changed only by people of Park', async t => {
    const { db, api, root, rows, parkDirector, foreignDirector, bothDirector } = f;
    const title = { title: 'Synthetic', name: 'Synthetic', text: 'Synthetic', content: 'Synthetic' };
    // [table, method, path, body]; the table proves that nothing changed.
    const changes = [
        ['settings', 'POST', '/api/settings', { key: 'telegram_chat_id', value: '1' }],
        ['settings', 'PUT', '/api/settings/schedule-day-lock', { enabled: true }],
        ['settings', 'PUT', '/api/settings/language', { value: 'en' }],
        ['settings', 'PUT', '/api/settings/company-working-hours', { weekday: { start: '09:00', end: '19:00' }, weekend: { start: '09:00', end: '19:00' } }],
        ['settings', 'PUT', '/api/settings/chat', { enabled: false }],
        ['settings', 'PUT', '/api/reports/workflow-settings', { approvalAssigneeUserId: foreignDirector.id }],
        ['settings', 'PUT', '/api/omni/lead-assistant/settings', { enabled: false }],
        ['settings', 'POST', '/api/center/goals', { daily: 1, weekly: 1, monthly: 1 }],
        ['product_ai_settings', 'PUT', '/api/products/program-icon-settings', { settings: { style: 'Synthetic' } }],
        ['afisha', 'POST', '/api/afisha', { ...title, date: DAY, time: '13:00', duration: 60, type: 'event' }],
        ['afisha', 'PUT', `/api/afisha/${rows.afisha.id}`, { ...title, date: DAY, time: '13:00', duration: 60 }],
        ['afisha', 'PATCH', `/api/afisha/${rows.afisha.id}/time`, { time: '14:00' }],
        ['afisha_templates', 'DELETE', `/api/afisha/templates/${rows.afisha_templates.id}`],
        ['page_statuses', 'PATCH', '/api/page-statuses/synthetic', { status: 'ready' }],
        ['packages', 'PUT', '/api/packages/synthetic-package', title],
        ['loyalty_tiers', 'POST', '/api/loyalty/tiers', { name: 'synthetic', min_visits: 1, discount_percent: 1 }],
        ['system_components', 'PUT', '/api/status/components/synthetic-part', { status: 'operational' }],
        ['status_incidents', 'POST', '/api/status/incidents', title],
        ['print_templates', 'PUT', `/api/print/templates/${rows.print_templates.id}`, title],
        ['sla_rules', 'POST', '/api/support/sla', { name: 'Synthetic', priority: 'high', response_minutes: 5, resolution_minutes: 10 }],
        ['support_tickets', 'PUT', `/api/support/tickets/${rows.support_tickets.id}`, { status: 'resolved' }],
        ['demo_sessions', 'PUT', `/api/demo/sessions/${rows.demo_sessions.id}`, { status: 'completed' }],
        ['worker_roles', 'PUT', `/api/workers/${rows.worker_roles.id}`, title],
        ['decisions', 'PUT', `/api/decisions/${rows.decisions.id}/approve`, {}],
        ['guardian_rules', 'PUT', `/api/guardian/rules/${rows.guardian_rules.id}`, title],
        ['price_rules', 'PUT', '/api/center/prices/synthetic-price', { value: 5 }],
        ['price_rules', 'POST', '/api/center/prices', { code: 'synthetic-new', name: 'Synthetic', value: 5 }],
        ['rule_definitions', 'PUT', `/api/events/rules/${rows.rule_definitions.id}`, { name: 'Synthetic', trigger_event: 'review.created', conditions: {}, actions: [] }],
        ['tasks', 'PATCH', `/api/work-queue/tasks/${rows.tasks.id}/deadline`, { deadline: '2027-03-11T10:00:00Z' }],
        ['tasks', 'POST', `/api/work-queue/tasks/${rows.tasks.id}/done`, {}],
        ['conversations', 'POST', `/api/work-queue/replies/${rows.conversations.id}/clear`, {}],
        // Deletions go last.
        ['content_posts', 'DELETE', `/api/content/posts/${rows.content_posts.id}`],
        ['sales_scripts', 'DELETE', `/api/scripts/${rows.sales_scripts.id}`],
        ['sounds', 'DELETE', `/api/sound-library/${rows.sounds.id}`],
        ['announcements', 'DELETE', `/api/music/announcements/${rows.announcements.id}`],
        ['business_cards', 'DELETE', `/api/business-cards/${rows.business_cards.id}`],
        ['costumes', 'DELETE', `/api/warehouse/costumes/${rows.costumes.id}`],
        ['price_rules', 'DELETE', '/api/center/prices/synthetic-price'],
        ['rule_definitions', 'DELETE', `/api/events/rules/${rows.rule_definitions.id}`],
        ['quick_notes', 'DELETE', `/api/board/notes/${rows.quick_notes.id}`],
        ['afisha', 'DELETE', `/api/afisha/${rows.afisha.id}`]
    ];
    const stored = async table => (await db.query(`SELECT COALESCE(md5(string_agg(r::text, '|' ORDER BY r::text)), '') AS sum FROM ${table} r`)).rows[0].sum;

    for (const [table, method, path, body] of changes) {
        await t.test(`${method} ${path.replace(/\d+/g, ':id')} from the other company`, async () => {
            const before = await stored(table);
            const answer = await api(foreignDirector, method, path, body, 'dar');
            assert.equal(await stored(table), before, `${table} changed with ${answer.status}`);
            // Deleting a rule answers the same whether the rule exists or not.
            if (!(method === 'DELETE' && path.startsWith('/api/events/rules'))) assert.ok([403, 404].includes(answer.status), `${answer.status} ${JSON.stringify(answer.data)}`);
        });
    }

    await t.test('a bulk change of replies skips conversations of the other company', async () => {
        const before = await stored('conversations');
        const answer = await api(foreignDirector, 'POST', '/api/work-queue/replies/bulk/clear', { conversationIds: [rows.conversations.id] }, 'dar');
        assert.equal(answer.data.failed[0].code, 'CONVERSATION_NOT_FOUND');
        assert.equal(await stored('conversations'), before);
    });

    await t.test('backups and cleaning of old records need the right in every company', async () => {
        for (const [method, path] of [['GET', '/api/backup/tables'], ['POST', '/api/support/retention/run']]) {
            assert.equal((await api(foreignDirector, method, path, {}[method], 'dar')).status, 403, path);
            assert.equal((await api(parkDirector, method, path)).status, 403, path);
        }
        assert.equal((await api(root, 'GET', '/api/backup/tables')).status, 200);
    });

    await t.test('people of Park, of both companies and the owner are let through as before', async () => {
        for (const actor of [parkDirector, bothDirector, root]) {
            for (const [, method, path, body] of changes) {
                const answer = await api(actor, method, path, body);
                assert.notEqual(answer.data?.code, 'park_records_only', `${method} ${path}`);
                assert.notEqual(answer.status, 403, `${actor.role} ${method} ${path}: ${JSON.stringify(answer.data)}`);
            }
        }
    });
});
