#!/usr/bin/env node
'use strict';

/**
 * One-time realignment of OLD leads with their linked bookings (X-07,
 * Red block LEAD-STAGE-SYNC). Uses the same rules as the live booking hooks
 * (services/leadBookingStageSync.js).
 *
 * Default mode is a read-only dry-run: it prints lead ids, booking ids, the
 * current and target stage and counts per transition. No names, phones or
 * other customer data are printed.
 *
 *   node scripts/lead-stage-sync.js [--business event_genix] [--today YYYY-MM-DD]
 *                                   [--limit N] [--json] [--out plan.json]
 *
 * Apply (only inside the approved LEAD-STAGE-SYNC block):
 *
 *   node scripts/lead-stage-sync.js --apply --plan plan.json
 *
 * Apply moves one lead per transaction, only when the lead is still on the
 * stage recorded in the dry-run plan and the rule still gives the same target.
 * Each move is written to the lead history. Bookings and customers are not
 * changed; a link to a booking row that no longer exists is cleared.
 *
 * Customer-link rule (opt-in, --include-customer-bookings, X-07 part b):
 * an open lead (not closed, lost or archived) with no booking_id follows the
 * main bookings of its linked customer(s). Linked means lead_customer_links
 * (the single source since X-05) plus the legacy customers.lead_id column.
 * Archived customers are ignored.
 * - future bookings -> waiting unless the primary has a verified partial payment;
 * - only preliminary bookings today or later  -> «В очікуванні» (waiting);
 * - only past confirmed bookings              -> «Проведено» (completed);
 * - only cancelled bookings                   -> no change.
 * A past preliminary booking is not treated as held (same as the S7 rule).
 * These moves are listed separately in the dry-run and stored as
 * `customerItems` in the plan; apply re-reads the lead and the customer
 * bookings and moves the lead only if the same rule still gives the same target.
 */

const fs = require('fs');
const { collectedMinorSql } = require('../services/leadBookingPayment');
const path = require('path');

const {
    PRE_BOOKING_STAGES,
    SYNCABLE_STAGES,
    applyLeadStagePlan,
    dateOnly,
    planLeadStageForBooking
} = require('../services/leadBookingStageSync');

const DEFAULT_BUSINESS = 'event_genix';
const PLAN_VERSION = 1;
const CUSTOMER_RULES = Object.freeze({
    CUSTOMER_BOOKING_CONFIRMED: 'customer_booking_confirmed',
    CUSTOMER_BOOKING_PRELIMINARY: 'customer_booking_preliminary',
    CUSTOMER_EVENT_PASSED: 'customer_event_passed'
});

function loadEnvFile() {
    const envPath = path.join(__dirname, '..', '.env');
    if (!fs.existsSync(envPath)) return;
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
        if (!match || Object.prototype.hasOwnProperty.call(process.env, match[1])) continue;
        let value = match[2].trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
        }
        process.env[match[1]] = value;
    }
}

function parseArgs(argv) {
    const args = argv.slice(2);
    const value = name => {
        const exact = args.find(arg => arg.startsWith(`${name}=`));
        if (exact) return exact.slice(name.length + 1);
        const index = args.indexOf(name);
        return index >= 0 && args[index + 1] && !args[index + 1].startsWith('--') ? args[index + 1] : null;
    };
    const limit = Number.parseInt(value('--limit') || '', 10);
    return {
        apply: args.includes('--apply'),
        json: args.includes('--json'),
        includeCustomerBookings: args.includes('--include-customer-bookings'),
        business: value('--business') || DEFAULT_BUSINESS,
        today: value('--today'),
        limit: Number.isInteger(limit) && limit > 0 ? limit : null,
        out: value('--out'),
        plan: value('--plan')
    };
}

/**
 * Pure: turns lead+booking rows into the dry-run plan.
 * Row shape: { lead_id, pipeline_stage, booking_id, booking_found, booking_status, booking_date }.
 */
function buildLeadStageSyncPlan(rows = [], { today, businessContext = DEFAULT_BUSINESS } = {}) {
    const items = [];
    const transitions = {};
    for (const row of rows) {
        const fromStage = String(row.pipeline_stage || 'new').trim() || 'new';
        const booking = row.booking_found
            ? { status: row.booking_status, date: row.booking_date, price: row.price, collected_minor: row.collected_minor }
            : null;
        const plan = planLeadStageForBooking({ leadStage: fromStage, booking, today });
        if (!plan) continue;
        items.push({
            leadId: Number(row.lead_id),
            bookingId: row.booking_id ? String(row.booking_id) : null,
            fromStage,
            toStage: plan.targetStage,
            rule: plan.rule
        });
        const key = `${fromStage} -> ${plan.targetStage}`;
        transitions[key] = (transitions[key] || 0) + 1;
    }
    return {
        version: PLAN_VERSION,
        businessContext,
        today,
        scanned: rows.length,
        planned: items.length,
        transitions,
        items
    };
}

function formatLeadStageSyncPlan(plan) {
    const lines = [
        'Lead stage sync (dry-run, read-only)',
        `Business context: ${plan.businessContext}`,
        `Today: ${plan.today}`,
        `Scanned leads with a booking link: ${plan.scanned}`,
        `Planned moves: ${plan.planned}`
    ];
    for (const [key, count] of Object.entries(plan.transitions).sort()) lines.push(`  ${key}: ${count}`);
    for (const item of plan.items) {
        lines.push(`lead=${item.leadId} booking=${item.bookingId || '-'} ${item.fromStage} -> ${item.toStage} rule=${item.rule}`);
    }
    if (plan.includeCustomerBookings) {
        const customer = plan.customer || {};
        lines.push('');
        lines.push('Customer-link rule (--include-customer-bookings): open leads without booking_id');
        lines.push(`Scanned leads with linked customer bookings: ${customer.scanned || 0}`);
        lines.push(`Planned moves: ${customer.planned || 0}`);
        for (const [key, count] of Object.entries(customer.rules || {}).sort()) lines.push(`  rule ${key}: ${count}`);
        for (const [key, count] of Object.entries(customer.transitions || {}).sort()) lines.push(`  ${key}: ${count}`);
        if (customer.unchanged) {
            for (const [key, count] of Object.entries(customer.unchanged).sort()) lines.push(`  unchanged ${key}: ${count}`);
        }
        for (const item of plan.customerItems || []) {
            lines.push(`lead=${item.leadId} customers=${item.customerIds.join('+') || '-'} bookings=${item.bookingIds.join(',') || '-'} ${item.fromStage} -> ${item.toStage} rule=${item.rule}`);
        }
    }
    return lines.join('\n');
}

/**
 * Pure customer-link rule. `bookings` are the main (linked_to IS NULL)
 * bookings of the lead's linked customers: `[{ id, status, date }]`.
 * Returns { targetStage, rule, bookingIds } or { targetStage: null, reason }.
 */
function planLeadStageForCustomerBookings({ leadStage, bookings = [], today } = {}) {
    const stage = String(leadStage || 'new').trim() || 'new';
    if (!SYNCABLE_STAGES.includes(stage)) return { targetStage: null, reason: 'closed_stage' };
    const todayKey = dateOnly(today);
    const live = [];
    const pastConfirmed = [];
    const futureConfirmed = [];
    const futurePreliminary = [];
    for (const booking of bookings) {
        const status = String(booking?.status ?? '').trim().toLowerCase() || 'confirmed';
        if (status === 'cancelled') continue;
        live.push(booking);
        const date = dateOnly(booking.date);
        const future = Boolean(date && todayKey && date >= todayKey);
        if (status === 'confirmed') (future ? futureConfirmed : pastConfirmed).push(booking);
        else if (status === 'preliminary' && future) futurePreliminary.push(booking);
    }
    const ids = list => list.map(booking => String(booking.id)).sort();
    if (!live.length) return { targetStage: null, reason: bookings.length ? 'only_cancelled' : 'no_bookings' };
    if (futureConfirmed.length) {
        return PRE_BOOKING_STAGES.includes(stage)
            ? { targetStage: 'waiting', rule: CUSTOMER_RULES.CUSTOMER_BOOKING_CONFIRMED, bookingIds: ids(futureConfirmed) }
            : { targetStage: null, reason: 'already_booked' };
    }
    if (futurePreliminary.length) {
        return PRE_BOOKING_STAGES.includes(stage)
            ? { targetStage: 'waiting', rule: CUSTOMER_RULES.CUSTOMER_BOOKING_PRELIMINARY, bookingIds: ids(futurePreliminary) }
            : { targetStage: null, reason: 'already_booked' };
    }
    if (pastConfirmed.length) {
        return { targetStage: 'completed', rule: CUSTOMER_RULES.CUSTOMER_EVENT_PASSED, bookingIds: ids(pastConfirmed) };
    }
    return { targetStage: null, reason: 'only_unconfirmed_past' };
}

/**
 * Groups customer-booking rows per lead.
 * Row shape: { lead_id, pipeline_stage, customer_id, booking_id, booking_status, booking_date }.
 */
function groupCustomerBookingRows(rows = []) {
    const leads = new Map();
    for (const row of rows) {
        const leadId = Number(row.lead_id);
        if (!leads.has(leadId)) {
            leads.set(leadId, { leadId, stage: String(row.pipeline_stage || 'new').trim() || 'new', customerIds: new Set(), bookings: new Map() });
        }
        const lead = leads.get(leadId);
        if (row.customer_id !== null && row.customer_id !== undefined) lead.customerIds.add(Number(row.customer_id));
        if (row.booking_id) {
            lead.bookings.set(String(row.booking_id), { id: String(row.booking_id), status: row.booking_status, date: row.booking_date });
        }
    }
    return [...leads.values()].sort((a, b) => a.leadId - b.leadId);
}

function buildCustomerStageSyncPlan(rows = [], { today } = {}) {
    const items = [];
    const transitions = {};
    const rules = {};
    const unchanged = {};
    const grouped = groupCustomerBookingRows(rows);
    for (const lead of grouped) {
        const planned = planLeadStageForCustomerBookings({ leadStage: lead.stage, bookings: [...lead.bookings.values()], today });
        if (!planned.targetStage || planned.targetStage === lead.stage) {
            const reason = planned.reason || 'same_stage';
            unchanged[reason] = (unchanged[reason] || 0) + 1;
            continue;
        }
        items.push({
            leadId: lead.leadId,
            fromStage: lead.stage,
            toStage: planned.targetStage,
            rule: planned.rule,
            customerIds: [...lead.customerIds].sort((a, b) => a - b),
            bookingIds: planned.bookingIds
        });
        const key = `${lead.stage} -> ${planned.targetStage}`;
        transitions[key] = (transitions[key] || 0) + 1;
        rules[planned.rule] = (rules[planned.rule] || 0) + 1;
    }
    return { summary: { scanned: grouped.length, planned: items.length, transitions, rules, unchanged }, items };
}

// X-11: archived leads are left as they are.
async function readLeadBookingRows(db, { businessContext, limit }) {
    const params = [businessContext, SYNCABLE_STAGES];
    let limitSql = '';
    if (limit) {
        params.push(limit);
        limitSql = `LIMIT $${params.length}`;
    }
    const result = await db.query(
        `SELECT l.id AS lead_id,
                COALESCE(NULLIF(l.pipeline_stage, ''), 'new') AS pipeline_stage,
                l.booking_id,
                (b.id IS NOT NULL) AS booking_found,
                b.status AS booking_status,
                b.date AS booking_date, b.price, ${collectedMinorSql} AS collected_minor
         FROM leads l
         LEFT JOIN bookings b
           ON b.id = l.booking_id
          AND COALESCE(b.business_context, 'event_genix') = COALESCE(l.business_context, 'event_genix')
         WHERE COALESCE(l.business_context, 'event_genix') = $1
           AND NULLIF(l.booking_id, '') IS NOT NULL
           AND COALESCE(NULLIF(l.pipeline_stage, ''), 'new') = ANY($2::text[])
           AND l.archived_at IS NULL
         ORDER BY l.id
         ${limitSql}`,
        params
    );
    return result.rows;
}

// X-07 part b: open leads without booking_id and the main bookings of their
// linked customers (lead_customer_links, then legacy customers.lead_id).
// Archived leads and archived customers are left out. Read-only.
async function readCustomerBookingRows(db, { businessContext, leadId = null }) {
    const params = [businessContext, SYNCABLE_STAGES];
    let leadSql = '';
    if (leadId) {
        params.push(leadId);
        leadSql = `AND l.id = $${params.length}`;
    }
    const result = await db.query(
        `WITH open_leads AS (
            SELECT l.id,
                   COALESCE(NULLIF(l.pipeline_stage, ''), 'new') AS pipeline_stage,
                   COALESCE(l.business_context, 'event_genix') AS business_context
            FROM leads l
            WHERE COALESCE(l.business_context, 'event_genix') = $1
              AND NULLIF(l.booking_id, '') IS NULL
              AND COALESCE(NULLIF(l.pipeline_stage, ''), 'new') = ANY($2::text[])
              AND l.archived_at IS NULL
              ${leadSql}
         ), linked AS (
            SELECT ol.id AS lead_id, lcl.customer_id
            FROM open_leads ol
            JOIN lead_customer_links lcl
              ON lcl.lead_id = ol.id
             AND COALESCE(lcl.business_context, 'event_genix') = ol.business_context
            UNION
            SELECT ol.id AS lead_id, c.id AS customer_id
            FROM open_leads ol
            JOIN customers c ON c.lead_id = ol.id
         )
         SELECT ol.id AS lead_id, ol.pipeline_stage, c.id AS customer_id,
                b.id AS booking_id, b.status AS booking_status, b.date AS booking_date
         FROM open_leads ol
         JOIN linked lk ON lk.lead_id = ol.id
         JOIN customers c
           ON c.id = lk.customer_id
          AND COALESCE(c.business_context, 'event_genix') = ol.business_context
          AND c.archived_at IS NULL
         JOIN bookings b
           ON b.customer_id = c.id
          AND COALESCE(b.business_context, 'event_genix') = ol.business_context
          AND b.linked_to IS NULL
         ORDER BY ol.id, b.date, b.id`,
        params
    );
    return result.rows;
}

async function applyLeadStageSyncPlan(db, plan, { today }) {
    const summary = { applied: 0, skipped: 0, failed: 0, skippedLeadIds: [], failedLeadIds: [] };
    for (const item of plan.items || []) {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const current = await client.query(
                `SELECT l.id, COALESCE(NULLIF(l.pipeline_stage, ''), 'new') AS pipeline_stage, l.booking_id,
                        (b.id IS NOT NULL) AS booking_found, b.status AS booking_status, b.date AS booking_date, b.price, ${collectedMinorSql} AS collected_minor
                 FROM leads l
                 LEFT JOIN bookings b
                   ON b.id = l.booking_id
                  AND COALESCE(b.business_context, 'event_genix') = COALESCE(l.business_context, 'event_genix')
                 WHERE l.id = $1
                   AND COALESCE(l.business_context, 'event_genix') = $2
                   AND l.archived_at IS NULL
                 FOR UPDATE OF l`,
                [item.leadId, plan.businessContext]
            );
            const row = current.rows[0];
            const stillPlanned = row
                && row.pipeline_stage === item.fromStage
                && String(row.booking_id || '') === String(item.bookingId || '');
            const replanned = stillPlanned
                ? planLeadStageForBooking({
                    leadStage: row.pipeline_stage,
                    booking: row.booking_found ? { status: row.booking_status, date: row.booking_date, price: row.price, collected_minor: row.collected_minor } : null,
                    today
                })
                : null;
            if (!replanned || replanned.targetStage !== item.toStage) {
                await client.query('ROLLBACK');
                summary.skipped += 1;
                summary.skippedLeadIds.push(item.leadId);
                continue;
            }
            const result = await applyLeadStagePlan(client, {
                leadId: item.leadId,
                fromStage: item.fromStage,
                plan: replanned,
                bookingId: item.bookingId,
                businessContext: plan.businessContext,
                source: 'scripts/lead-stage-sync'
            });
            await client.query('COMMIT');
            if (result.applied) summary.applied += 1;
            else {
                summary.skipped += 1;
                summary.skippedLeadIds.push(item.leadId);
            }
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            summary.failed += 1;
            summary.failedLeadIds.push(item.leadId);
            console.error(`lead=${item.leadId} failed: ${err?.code || 'error'}`);
        } finally {
            client.release();
        }
    }
    return summary;
}

function customerStageNoteText(item) {
    const bookings = (item.bookingIds || []).slice(0, 5).join(', ');
    return `Етап узгоджено з бронюваннями пов’язаного клієнта${bookings ? ` (${bookings})` : ''}.`;
}

async function applyCustomerStageSyncItems(db, plan, { today }) {
    const summary = { applied: 0, skipped: 0, failed: 0, appliedLeadIds: [], skippedLeadIds: [], failedLeadIds: [] };
    for (const item of plan.customerItems || []) {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const lead = await client.query(
                `SELECT l.id, COALESCE(NULLIF(l.pipeline_stage, ''), 'new') AS pipeline_stage
                 FROM leads l
                 WHERE l.id = $1
                   AND COALESCE(l.business_context, 'event_genix') = $2
                   AND NULLIF(l.booking_id, '') IS NULL
                   AND l.archived_at IS NULL
                 FOR UPDATE OF l`,
                [item.leadId, plan.businessContext]
            );
            const row = lead.rows[0];
            let replanned = null;
            if (row && row.pipeline_stage === item.fromStage) {
                const rows = await readCustomerBookingRows(client, { businessContext: plan.businessContext, leadId: item.leadId });
                const grouped = groupCustomerBookingRows(rows)[0];
                replanned = grouped
                    ? planLeadStageForCustomerBookings({ leadStage: row.pipeline_stage, bookings: [...grouped.bookings.values()], today })
                    : null;
            }
            if (!replanned || replanned.targetStage !== item.toStage || replanned.rule !== item.rule) {
                await client.query('ROLLBACK');
                summary.skipped += 1;
                summary.skippedLeadIds.push(item.leadId);
                continue;
            }
            const result = await applyLeadStagePlan(client, {
                leadId: item.leadId,
                fromStage: item.fromStage,
                plan: { targetStage: replanned.targetStage, rule: replanned.rule, clearBooking: false },
                bookingId: replanned.bookingIds[0] || null,
                businessContext: plan.businessContext,
                source: 'scripts/lead-stage-sync'
            });
            if (result.applied) {
                await client.query(
                    `INSERT INTO lead_interactions (lead_id, user_id, type, summary, details, created_at)
                     VALUES ($1, NULL, 'note', $2, $3::jsonb, NOW())`,
                    [item.leadId, customerStageNoteText(replanned), JSON.stringify({
                        source: 'scripts/lead-stage-sync',
                        rule: replanned.rule,
                        bookingIds: replanned.bookingIds
                    })]
                );
            }
            await client.query('COMMIT');
            if (result.applied) {
                summary.applied += 1;
                summary.appliedLeadIds.push(item.leadId);
            } else {
                summary.skipped += 1;
                summary.skippedLeadIds.push(item.leadId);
            }
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            summary.failed += 1;
            summary.failedLeadIds.push(item.leadId);
            console.error(`lead=${item.leadId} failed: ${err?.code || 'error'}`);
        } finally {
            client.release();
        }
    }
    return summary;
}

async function main() {
    const options = parseArgs(process.argv);
    loadEnvFile();
    const { pool } = require('../db');
    try {
        if (options.apply) {
            if (!options.plan) throw new Error('--apply needs --plan <file> from an approved dry-run');
            const plan = JSON.parse(fs.readFileSync(options.plan, 'utf8'));
            if (plan.version !== PLAN_VERSION || !Array.isArray(plan.items)) throw new Error('Unsupported plan file');
            const today = dateOnly(plan.today);
            if (!today) throw new Error('Plan file has no valid "today"');
            const summary = await applyLeadStageSyncPlan(pool, plan, { today });
            if (Array.isArray(plan.customerItems) && plan.customerItems.length) {
                summary.customer = await applyCustomerStageSyncItems(pool, plan, { today });
            }
            console.log(JSON.stringify(summary, null, 2));
            if (summary.failed || summary.customer?.failed) process.exitCode = 1;
            return;
        }
        const today = dateOnly(options.today) || require('../services/booking').getKyivDateStr();
        const rows = await readLeadBookingRows(pool, { businessContext: options.business, limit: options.limit });
        const plan = buildLeadStageSyncPlan(rows, { today, businessContext: options.business });
        if (options.includeCustomerBookings) {
            const customerRows = await readCustomerBookingRows(pool, { businessContext: options.business });
            const customerPlan = buildCustomerStageSyncPlan(customerRows, { today });
            plan.includeCustomerBookings = true;
            plan.customer = customerPlan.summary;
            plan.customerItems = customerPlan.items;
        }
        if (options.out) fs.writeFileSync(options.out, `${JSON.stringify(plan, null, 2)}\n`);
        console.log(options.json ? JSON.stringify(plan, null, 2) : formatLeadStageSyncPlan(plan));
    } finally {
        await pool.end().catch(() => {});
    }
}

if (require.main === module) {
    main().catch(err => {
        console.error(err?.message || err);
        process.exitCode = 1;
    });
}

module.exports = {
    CUSTOMER_RULES,
    applyCustomerStageSyncItems,
    applyLeadStageSyncPlan,
    buildCustomerStageSyncPlan,
    buildLeadStageSyncPlan,
    formatLeadStageSyncPlan,
    groupCustomerBookingRows,
    parseArgs,
    planLeadStageForCustomerBookings,
    readCustomerBookingRows,
    readLeadBookingRows
};
