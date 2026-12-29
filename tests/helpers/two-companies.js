'use strict';

const { createParkWorkFixture } = require('./park-work-app-fixture');
const { insertSyntheticRows } = require('./synthetic-rows');

// Moves an account of the fixture from Park to the other company, or gives it both.
async function placeActors(f, { foreign = [], both = [] }) {
    await f.db.query('UPDATE business_memberships SET business_id = $1 WHERE user_id = ANY($2)', [f.dar.id, foreign.map(a => a.id)]);
    await f.db.query("UPDATE users SET business_contexts = '{dar}', default_business_context = 'dar' WHERE id = ANY($1)", [foreign.map(a => a.id)]);
    await f.db.query('DELETE FROM employee_profiles WHERE user_id = ANY($1)', [foreign.map(a => a.id)]);
    for (const actor of both) {
        await f.db.query(`INSERT INTO business_memberships (organization_id, business_id, user_id, role)
            SELECT organization_id, $1, user_id, role FROM business_memberships WHERE user_id = $2 AND business_id = $3`,
        [f.dar.id, actor.id, f.park.id]);
    }
}

const MARK = 'SYNTHPARK';
const DAY = '2027-03-10';
const DAR_MODULES = ['chat', 'training', 'timeline', 'tasks', 'dashboard', 'warehouse', 'customers', 'leads', 'finance', 'programs', 'settings', 'omni', 'graduation', 'afisha', 'hr'];
const PARK_TABLES = {
    afisha: { date: DAY, time: '12:00' }, afisha_templates: {}, announcements: {}, business_cards: { slug: 'synthetic-card' }, content_posts: {},
    content_post_templates: {}, costumes: {}, decisions: { status: 'pending' }, demo_sessions: {}, guardian_rules: {},
    meeting_notes: {}, packages: { code: 'synthetic-package' }, page_statuses: { page_path: '/synthetic' }, pinata_designs: { is_active: true },
    print_jobs: { printed_by: `${MARK} printer` }, print_templates: {}, sales_scripts: {}, sla_rules: {}, sounds: {}, status_incidents: {},
    support_tickets: {}, system_components: { code: 'synthetic-part' }, worker_roles: {}, price_rules: { code: 'synthetic-price', product_id: null },
    rule_definitions: { code: 'synthetic-rule', trigger_event: 'review.created', business_context: null }
};

// Two companies: directors and managers of Park, of the other one and of both, and rows of Park.
async function createTwoCompanies() {
    const f = await createParkWorkFixture(['director', 'director', 'director', 'manager', 'manager']);
    const [parkDirector, foreignDirector, bothDirector, parkManager, foreignManager] = f.actors;
    await placeActors(f, { foreign: [foreignDirector, foreignManager], both: [bothDirector] });
    await f.db.query('UPDATE businesses SET modules = $1::jsonb WHERE id = ANY($2)', [JSON.stringify(DAR_MODULES), [f.park.id, f.dar.id]]);
    const rows = await insertSyntheticRows(f.db, PARK_TABLES, MARK);
    const records = await insertSyntheticRows(f.db, {
        customers: { name: `${MARK} customer`, business_context: 'event_genix' },
        conversations: { customer_name: `${MARK} customer`, reply_expected: true, awaiting_reply_since: new Date(), reply_expected_message_id: 1, business_context: 'event_genix' },
        tasks: { title: `${MARK} task`, status: 'todo', business_context: 'event_genix', created_by: parkDirector.username, owner_user_id: parkManager.id },
        quick_notes: { text: `${MARK} note`, user_id: parkManager.id, is_shared: true, channel_id: null },
        bookings: { id: 'BK-SYNTH-1', date: DAY, time: '12:00', status: 'confirmed', room: 'Synthetic room', room_resource_id: 'synthetic-room', duration: 60, program_name: `${MARK} program`, business_context: 'event_genix' }
    }, MARK);
    return { ...f, rows: { ...rows, ...records }, parkDirector, foreignDirector, bothDirector, parkManager, foreignManager };
}

module.exports = { DAY, MARK, createTwoCompanies, placeActors };
