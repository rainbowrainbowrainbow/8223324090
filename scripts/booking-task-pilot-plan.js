'use strict';

const { Pool } = require('pg');
const { readBookingTaskRules, conflictingLegacyTableRule } = require('../services/bookingTaskRuleStore');
const { loadCanonicalRuleBooking, evaluateRuleBooking } = require('../services/bookingTaskRulePreview');
const { describeBookingRulePlan } = require('../services/bookingTaskOccurrence');
const { readBookingTaskPilot, pilotContainsBooking, pilotAllowsBookingTask, pilotHoldsLegacy } = require('../services/bookingTaskPilot');

function readArguments(args) {
    const [businessContext, ...bookingIds] = args;
    if (!/^[a-z0-9_-]{1,64}$/.test(businessContext || '') || !bookingIds.length || bookingIds.length > 100
        || bookingIds.some(id => !id || id.length > 50)) {
        throw new Error('Usage: node scripts/booking-task-pilot-plan.js <business-context> <booking-id> [booking-id ...]');
    }
    return { businessContext, bookingIds: [...new Set(bookingIds)] };
}

function taskSnapshot(task) {
    if (!task) return null;
    const { id, source, status, version, ownerUserId, deadline } = task;
    return { id, source, status, version, ownerUserId, deadline };
}

async function buildBookingPilotPlan(db, { businessContext, bookingIds }) {
    const client = await db.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const { revision, rules } = await readBookingTaskRules(client, businessContext);
        const pilot = await readBookingTaskPilot(client, businessContext);
        const checkedAt = new Date();
        const plannedRules = rules.filter(rule => rule.state !== 'paused');
        const entries = [];
        const conflicts = new Map();
        for (const rule of plannedRules) {
            conflicts.set(rule.id, await conflictingLegacyTableRule(client, rule));
        }
        for (const bookingId of bookingIds) {
            for (const rule of plannedRules) {
                const booking = await loadCanonicalRuleBooking(client, rule.operation, { businessContext, bookingId });
                if (!booking) {
                    entries.push({ bookingId, operation: rule.operation, ruleId: rule.id, reason: 'missing_booking' });
                    continue;
                }
                const decision = await evaluateRuleBooking(client, rule, booking, { now: checkedAt.getTime() });
                const plan = await describeBookingRulePlan(client, rule, booking, decision);
                const conflict = conflicts.get(rule.id);
                const scoped = pilot?.ruleIds.includes(rule.id);
                entries.push({
                    bookingId, primaryBookingId: plan.bookingId, operation: rule.operation, ruleId: rule.id, ruleState: rule.state,
                    identity: plan.identity, disposition: plan.disposition, reason: decision.reason,
                    dueAt: decision.dueAt || null, proposedOwnerId: decision.assignment.owner?.id || null,
                    assignmentReason: decision.assignment.reason, existing: taskSnapshot(plan.existing),
                    candidates: plan.candidates.map(taskSnapshot),
                    deliveryStatus: plan.delivery?.status || null,
                    conflict: conflict ? { id: conflict.id, source: conflict.source } : null,
                    pilot: scoped || rule.requiresScopedPilot ? {
                        includesBooking: Boolean(scoped && pilotContainsBooking(pilot, rule, booking)),
                        allowsNewRule: rule.state === 'enabled' && pilotAllowsBookingTask(pilot, rule, booking, checkedAt.getTime()),
                        holdsLegacy: pilotHoldsLegacy(pilot, rule, booking, checkedAt.getTime())
                    } : null
                });
            }
        }
        await client.query('ROLLBACK');
        return {
            businessContext, checkedAt, revision, readOnly: true,
            pilot: pilot ? { ruleIds: pilot.ruleIds, bookingIds: pilot.bookingIds, groupIds: pilot.groupIds,
                tableGroupIds: pilot.tableGroupIds, startsAt: pilot.startsAt, endsAt: pilot.endsAt, state: pilot.state } : null,
            rules: rules.map(rule => ({ id: rule.id, operation: rule.operation, state: rule.state,
                requiresScopedPilot: rule.requiresScopedPilot === true })), entries
        };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function main() {
    const input = readArguments(process.argv.slice(2));
    const connectionString = process.env.BOOKING_TASK_PLAN_DATABASE_URL;
    if (!connectionString) throw new Error('BOOKING_TASK_PLAN_DATABASE_URL is required');
    const db = new Pool({ connectionString, connectionTimeoutMillis: 8000, statement_timeout: 30000 });
    try {
        const result = await buildBookingPilotPlan(db, input);
        process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } finally {
        await db.end();
    }
}

if (require.main === module) main().catch(error => {
    process.stderr.write(`Booking task pilot plan failed (${error.code || error.name}): ${error.message}\n`);
    process.exitCode = 1;
});

module.exports = { buildBookingPilotPlan };
