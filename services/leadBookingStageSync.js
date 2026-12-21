'use strict';

/**
 * Lead stage rules driven by booking events (X-07, Red block LEAD-STAGE-SYNC).
 *
 * The lead follows the booking linked through `leads.booking_id`:
 * - verified partial payment      -> «Завдаток» (deposit_received);
 * - other future bookings         -> «В очікуванні» (waiting);
 * - confirmed booking, date past -> «Проведено» (completed);
 * - booking cancelled            -> back to «Угода» (deal) with a history note;
 * - booking row deleted          -> back to «Угода» and the dangling link is cleared.
 *
 * Closed stages (completed, closed, lost) are never moved. Every move goes
 * through the canonical transitionLeadStage dispatcher, so it is logged in the
 * lead history and only applies while the lead is still on the planned stage.
 *
 * Live callers: booking routes (cancel/delete/confirm/status edit) and the
 * hourly checkLeadBookingStageSync sweep. The sweep looks only at recent
 * bookings (a few days back), so it never realigns old leads; that one-time
 * realignment is scripts/lead-stage-sync.js behind its own approval.
 */

const { collectedMinorSql, bookingPaymentState } = require('./leadBookingPayment');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { transitionLeadStage } = require('./leadStageTransition');
const { linkBusinessContext, positiveRecordId } = require('./leadReferenceIntegrity');

const PRE_BOOKING_STAGES = Object.freeze(['new', 'contacted', 'info_sent', 'deal']);
const BOOKED_STAGES = Object.freeze(['deposit_received', 'waiting']);
const CLOSED_STAGES = Object.freeze(['completed', 'closed', 'lost']);
const SYNCABLE_STAGES = Object.freeze([...PRE_BOOKING_STAGES, ...BOOKED_STAGES]);

const LEAD_BOOKING_STAGE_RULES = Object.freeze({
    BOOKING_CONFIRMED: 'booking_confirmed',
    BOOKING_PRELIMINARY: 'booking_preliminary',
    EVENT_PASSED: 'event_passed',
    BOOKING_CANCELLED: 'booking_cancelled',
    BOOKING_MISSING: 'booking_missing'
});

const DEFAULT_SWEEP_WINDOW_DAYS = 3;
const DEFAULT_SWEEP_LIMIT = 500;

function cleanStage(value) {
    const stage = String(value ?? '').trim();
    return stage || 'new';
}

function bookingStatusKey(status) {
    const key = String(status ?? '').trim().toLowerCase();
    return key || 'confirmed';
}

function pad2(value) {
    return String(value).padStart(2, '0');
}

function dateOnly(value) {
    if (!value) return '';
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) return '';
        return `${value.getFullYear()}-${pad2(value.getMonth() + 1)}-${pad2(value.getDate())}`;
    }
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value).trim());
    return match ? match[1] : '';
}

function shiftDate(dateKey, days) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey || '');
    if (!match) return '';
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
}

function kyivToday() {
    // Lazy: services/booking is large and pulls the DB pool.
    const { getKyivDateStr } = require('./booking');
    return getKyivDateStr();
}

/**
 * Pure rule: which stage the lead should have for its linked booking.
 * Returns { targetStage, rule, clearBooking } or null when nothing changes.
 * `booking` is null when the linked booking row does not exist.
 */
function planLeadStageForBooking({ leadStage, booking, today } = {}) {
    const stage = cleanStage(leadStage);
    if (CLOSED_STAGES.includes(stage) || !SYNCABLE_STAGES.includes(stage)) return null;

    if (!booking) {
        return BOOKED_STAGES.includes(stage)
            ? { targetStage: 'deal', rule: LEAD_BOOKING_STAGE_RULES.BOOKING_MISSING, clearBooking: true }
            : null;
    }

    const status = bookingStatusKey(booking.status);
    if (status === 'cancelled') {
        return BOOKED_STAGES.includes(stage)
            ? { targetStage: 'deal', rule: LEAD_BOOKING_STAGE_RULES.BOOKING_CANCELLED, clearBooking: false }
            : null;
    }

    const eventDate = dateOnly(booking.date);
    const todayKey = dateOnly(today);
    const eventPassed = Boolean(eventDate && todayKey && eventDate < todayKey);

    if (status === 'preliminary' && eventPassed) return null;
    if (!['preliminary', 'confirmed'].includes(status)) return null;
    if (eventPassed) {
        return { targetStage: 'completed', rule: LEAD_BOOKING_STAGE_RULES.EVENT_PASSED, clearBooking: false };
    }
    const targetStage = bookingPaymentState(booking) === 'partial' ? 'deposit_received' : 'waiting';
    const rule = status === 'confirmed' ? LEAD_BOOKING_STAGE_RULES.BOOKING_CONFIRMED : LEAD_BOOKING_STAGE_RULES.BOOKING_PRELIMINARY;
    return stage === targetStage ? null : { targetStage, rule, clearBooking: false };
}

function leadStageNoteText(rule, bookingId) {
    const booking = bookingId ? `Бронювання ${bookingId}` : 'Бронювання';
    if (rule === LEAD_BOOKING_STAGE_RULES.BOOKING_CANCELLED) {
        return `${booking} скасовано — лід повернуто в «Угоду».`;
    }
    if (rule === LEAD_BOOKING_STAGE_RULES.BOOKING_MISSING) {
        return `${booking} видалено — лід повернуто в «Угоду».`;
    }
    return '';
}

/**
 * Applies one planned move. The lead changes only if it is still on
 * `fromStage` (drift guard); otherwise the call is a no-op.
 */
async function applyLeadStagePlan(client, {
    leadId,
    fromStage,
    plan,
    bookingId = null,
    businessContext = DEFAULT_BUSINESS_CONTEXT,
    userId = null,
    source = 'leadBookingStageSync'
}) {
    const parsedLeadId = positiveRecordId(leadId);
    if (!parsedLeadId || !plan?.targetStage) return { applied: false, reason: 'invalid_plan' };
    const context = linkBusinessContext(businessContext);
    const transition = await transitionLeadStage(client, {
        leadId: parsedLeadId,
        businessContext: context,
        targetStage: plan.targetStage,
        allowedFromStages: [cleanStage(fromStage)],
        clearBooking: plan.clearBooking === true,
        skipArchived: true,
        userId,
        source,
        transitionDetails: { rule: plan.rule, bookingId: bookingId ? String(bookingId) : null }
    });
    if (transition.skipped || !transition.changed) {
        return { applied: false, reason: transition.skipReason || 'unchanged', leadId: parsedLeadId };
    }
    const note = leadStageNoteText(plan.rule, bookingId);
    if (note) {
        await client.query(
            `INSERT INTO lead_interactions (lead_id, user_id, type, summary, details, created_at)
             VALUES ($1, $2, 'note', $3, $4::jsonb, NOW())`,
            [parsedLeadId, userId || null, note, JSON.stringify({
                source,
                rule: plan.rule,
                bookingId: bookingId ? String(bookingId) : null
            })]
        );
    }
    return {
        applied: true,
        leadId: parsedLeadId,
        fromStage: transition.oldStage,
        toStage: transition.newStage,
        rule: plan.rule
    };
}

/**
 * Re-checks every open lead linked to one booking. Call inside the booking
 * transaction after the booking row changed (cancel, delete, confirm, edit).
 */
async function syncLeadStagesForBooking(client, {
    bookingId,
    businessContext = DEFAULT_BUSINESS_CONTEXT,
    userId = null,
    source = 'booking_event',
    today = null
} = {}) {
    const id = String(bookingId ?? '').trim();
    if (!id) return { checked: 0, moved: [] };
    const context = linkBusinessContext(businessContext);
    // X-11: archived leads are not moved by booking events.
    const leads = await client.query(
        `SELECT id, pipeline_stage
         FROM leads
         WHERE booking_id = $1
           AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
           AND COALESCE(NULLIF(pipeline_stage, ''), 'new') = ANY($3::text[])
           AND archived_at IS NULL
         ORDER BY id
         FOR UPDATE`,
        [id, context, SYNCABLE_STAGES]
    );
    if (!leads.rows.length) return { checked: 0, moved: [] };

    const bookingResult = await client.query(
        `SELECT b.id, b.status, b.date, b.price, ${collectedMinorSql} AS collected_minor
         FROM bookings b WHERE b.id = $1 AND COALESCE(b.business_context, 'event_genix') = $2`,
        [id, context]
    );
    const booking = bookingResult.rows[0] || null;
    const todayKey = dateOnly(today) || kyivToday();
    const moved = [];
    for (const lead of leads.rows) {
        const fromStage = cleanStage(lead.pipeline_stage);
        let primary = booking;
        if (!primary || bookingStatusKey(primary.status) === 'cancelled') {
            const replacement = await client.query(
                `SELECT b.id, b.status, b.date, b.price, ${collectedMinorSql} AS collected_minor
                 FROM lead_interactions i JOIN bookings b ON b.id = i.details->>'bookingId'
                 WHERE i.lead_id = $1 AND i.type = 'booking_handoff'
                   AND i.details->>'businessContext' = $2 AND COALESCE(b.business_context, 'event_genix') = $2
                   AND b.id <> $3 AND COALESCE(b.status, 'confirmed') <> 'cancelled'
                   AND NULLIF(b.linked_to, '') IS NULL
                 ORDER BY i.id LIMIT 1`, [lead.id, context, id]);
            if (replacement.rows.length) {
                primary = replacement.rows[0];
                await client.query(
                    `UPDATE leads SET booking_id = $1, updated_at = NOW()
                     WHERE id = $2 AND booking_id = $3 AND COALESCE(business_context, 'event_genix') = $4`,
                    [primary.id, lead.id, id, context]);
            }
        }
        const plan = planLeadStageForBooking({ leadStage: fromStage, booking: primary, today: todayKey });
        if (!plan) continue;
        const result = await applyLeadStagePlan(client, {
            leadId: lead.id,
            fromStage,
            plan,
            bookingId: primary?.id || id,
            businessContext: context,
            userId,
            source
        });
        if (result.applied) moved.push(result);
    }
    return { checked: leads.rows.length, moved };
}

/**
 * Hourly sweep for events that have no request of their own: the event date
 * passing, and cancellations made through other paths (banquet set, lesson
 * series). Only bookings dated or cancelled within the last few days are read.
 */
async function checkLeadBookingStageSync(options = {}) {
    const db = options.pool || require('../db').pool;
    const log = options.log || require('../utils/logger').createLogger('LeadBookingStageSync');
    const todayKey = dateOnly(options.today) || kyivToday();
    const windowDays = Number.isInteger(options.windowDays) && options.windowDays > 0
        ? options.windowDays
        : DEFAULT_SWEEP_WINDOW_DAYS;
    const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : DEFAULT_SWEEP_LIMIT;
    const fromDate = shiftDate(todayKey, -windowDays);

    const candidates = await db.query(
        `SELECT DISTINCT l.booking_id, COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') AS business_context
         FROM leads l
         JOIN bookings b
           ON b.id = l.booking_id
          AND COALESCE(b.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
         WHERE COALESCE(NULLIF(l.pipeline_stage, ''), 'new') = ANY($1::text[])
           AND l.archived_at IS NULL
           AND (
             (b.date >= $2 AND b.date < $3)
             OR (b.date >= $3 AND l.pipeline_stage IN ('waiting', 'deposit_received')
                 AND COALESCE(b.status, 'confirmed') IN ('confirmed', 'preliminary')
                 AND (l.pipeline_stage = 'deposit_received') IS DISTINCT FROM
                     (b.price > 0 AND (${collectedMinorSql}) BETWEEN 1 AND b.price::numeric * 100 - 1))
             OR (
               LOWER(COALESCE(NULLIF(BTRIM(b.status), ''), 'confirmed')) = 'cancelled'
               AND b.updated_at >= NOW() - make_interval(days => $4::int)
             )
           )
         ORDER BY l.booking_id
         LIMIT $5`,
        [SYNCABLE_STAGES, fromDate, todayKey, windowDays, limit]
    );

    const summary = { checkedBookings: 0, moved: 0, failed: 0 };
    for (const row of candidates.rows) {
        summary.checkedBookings += 1;
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const result = await syncLeadStagesForBooking(client, {
                bookingId: row.booking_id,
                businessContext: row.business_context,
                source: 'checkLeadBookingStageSync',
                today: todayKey
            });
            await client.query('COMMIT');
            summary.moved += result.moved.length;
        } catch (err) {
            summary.failed += 1;
            await client.query('ROLLBACK').catch(() => {});
            log.warn('Lead stage sync failed for booking', {
                code: err?.code || null,
                error: err?.message || String(err)
            });
        } finally {
            client.release();
        }
    }
    if (summary.moved || summary.failed) log.info('Lead stage sync sweep finished', summary);
    return summary;
}

module.exports = {
    BOOKED_STAGES,
    CLOSED_STAGES,
    LEAD_BOOKING_STAGE_RULES,
    PRE_BOOKING_STAGES,
    SYNCABLE_STAGES,
    applyLeadStagePlan,
    checkLeadBookingStageSync,
    dateOnly,
    leadStageNoteText,
    planLeadStageForBooking,
    syncLeadStagesForBooking
};
