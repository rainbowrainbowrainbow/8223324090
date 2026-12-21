'use strict';

// Fixed order also defines the dependency order of exact cleanup.
const limits = Object.freeze({
    lead_interactions: 16, lead_customer_links: 12, lead_event_preferences: 12,
    user_action_log: 36, history: 3, booking_banquet_links: 1, outbox_events: 0, bookings: 2, customers: 12,
    leads: 12, lines_by_date: 1, booking_counter: 1
});
const tables = Object.freeze(Object.keys(limits));
const budget = Object.values(limits).reduce((a, b) => a + b);
const date = '2027-02-16';
const source = 'isolated_lead_qa_v1';
const endpoints = Object.freeze(['GET /leads', 'GET /leads/:id/workspace', 'GET /lines/' + date,
    'GET /bookings/' + date, 'GET /timeline/resources', 'POST /leads', 'POST /leads/:id/link-customer',
    'GET /leads/:id/booking-context', 'DELETE /leads/:id', 'POST /bookings']);

// Both admission and cleanup must fail if a guard was lost, including guards
// against cascades and side effects outside of the exact inventory.
async function guardsPresent(client) {
    const result = await client.query(`
        SELECT 1 FROM qa6_control c WHERE c.guarded_tables=$1::text[]
        AND NOT EXISTS (
            SELECT FROM unnest(c.guarded_tables) AS g(name)
            WHERE NOT EXISTS (
                SELECT FROM pg_trigger t WHERE t.tgrelid=to_regclass('public.' || g.name)
                AND t.tgenabled='O' AND t.tgname='qa6_guard' AND t.tgfoid='public.qa6_capture()'::regprocedure
            )
        ) AND NOT EXISTS (
            SELECT FROM pg_class p WHERE p.relnamespace='public'::regnamespace AND p.relkind='r'
            AND p.relname<>ALL(c.guarded_tables)
            AND p.relname NOT IN ('trusted_qa_runs','trusted_qa_run_entities','trusted_qa_run_token_uses')
            AND NOT EXISTS (
                SELECT FROM pg_trigger t WHERE t.tgrelid=p.oid AND t.tgenabled='O'
                AND t.tgname='qa6_block' AND t.tgfoid='public.qa6_refuse()'::regprocedure
            )
        )`, [tables]);
    return result.rowCount === 1;
}

module.exports = { budget, date, endpoints, guardsPresent, limits, source, tables };
