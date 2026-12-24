'use strict';

// Manual animator rows ("Ручний аніматор N", approved in the ParkRozvag
// Telegram group, or added directly) are placeholders for a person who is not
// in the staff schedule yet. When real animators get shifts for that date, the
// placeholder bookings move onto them automatically:
//
// - only onto staff rows that had no active bookings of their own when the
//   roster was reconciled, so planned work of other animators never changes;
// - only when the booking fits the person's shift windows (half shifts are
//   respected) and does not overlap anything on that row;
// - bookings of one manual row stay together on one person when possible;
// - banquet, education and non-animator bookings are never moved;
// - every move runs in its own savepoint with the canonical conflict check,
//   so a failed move leaves that booking on its manual row and never breaks
//   the roster save that triggered it;
// - a manual row is removed only when this run emptied it.

const { createLogger } = require('../utils/logger');

const log = createLogger('ManualAnimatorAbsorb');

const PARK = 'event_genix';
const parkSql = alias => `COALESCE(${alias}.business_context, '${PARK}') = '${PARK}'`;
const activeSql = alias => `LOWER(COALESCE(NULLIF(BTRIM(${alias}.status), ''), 'confirmed')) <> 'cancelled'`;
const HISTORY_ACTION = 'booking_manual_animator_absorbed';
const HISTORY_USER = 'system:manual-animator-absorb';
const HISTORY_PLANNED_ACTION = 'booking_manual_animator_absorb_planned';
const HISTORY_LINE_REMOVED_ACTION = 'manual_animator_line_absorbed_removed';
// Owner switch in the settings table (POST /api/settings, creator/director):
// 'dry_run' (default) only records the plan in history and moves nothing,
// 'on' moves bookings and must be set explicitly, 'off' disables the step.
const MODE_SETTING_KEY = 'manual_animator_absorb_mode';
const MODES = new Set(['on', 'dry_run', 'off']);

async function readAbsorbMode(db) {
    const rows = await rowsOf(db.query('SELECT value FROM settings WHERE key = $1', [MODE_SETTING_KEY]));
    const value = String(rows[0]?.value || '').trim().toLowerCase();
    return MODES.has(value) ? value : 'dry_run';
}

// Only bookings that are still planned may move: booking statuses are
// confirmed / preliminary / cancelled (VALID_BOOKING_STATUSES); an empty
// status reads as confirmed, anything else stays where it is.
const PLANNED_STATUSES = new Set(['confirmed', 'preliminary']);

function isPlannedStatus(status) {
    const value = String(status ?? '').trim().toLowerCase();
    return value === '' || PLANNED_STATUSES.has(value);
}

function kyivNowParts(now = new Date()) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(now).map(part => [part.type, part.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

// Past dates never change; on today only bookings that have not started yet.
function absorbTimeWindow(date, now = new Date()) {
    const kyiv = kyivNowParts(now);
    const day = String(date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < kyiv.date) return { allowed: false, minStartMinutes: null };
    return { allowed: true, minStartMinutes: day === kyiv.date ? kyiv.minutes : null };
}

function timeToMinutes(value) {
    const match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function lineWindows(line) {
    const raw = Array.isArray(line?.availabilityWindows) && line.availabilityWindows.length
        ? line.availabilityWindows
        : (line?.shiftStart && line?.shiftEnd ? [{ start: line.shiftStart, end: line.shiftEnd }] : []);
    return raw.map(window => {
        const start = timeToMinutes(window?.start);
        let end = timeToMinutes(window?.end);
        if (start === null || end === null || start === end) return null;
        if (end < start) end += 24 * 60;
        return { start, end };
    }).filter(Boolean);
}

function bookingRange(booking) {
    const start = timeToMinutes(booking?.time);
    const duration = Number(booking?.duration) || 0;
    if (start === null || duration <= 0) return null;
    return { start, end: start + duration };
}

function fitsWindows(range, windows) {
    return windows.some(window => {
        const start = window.end > 24 * 60 && range.start < window.start ? range.start + 24 * 60 : range.start;
        return start >= window.start && start + (range.end - range.start) <= window.end;
    });
}

function isManualLine(line) {
    return Boolean(line) && line.source === 'manual' && line.assignmentAllowed !== false && line.isUnavailable !== true;
}

function isScheduledStaffLine(line) {
    return Boolean(line) && Boolean(line.staffId) && line.source !== 'manual'
        && line.assignmentAllowed !== false && line.isUnavailable !== true && line.orphaned !== true;
}

function bookingExtras(booking) {
    const extra = booking?.extra_data ?? booking?.extraData;
    if (!extra) return {};
    if (typeof extra === 'string') {
        try { return JSON.parse(extra) || {}; } catch (_) { return {}; }
    }
    return typeof extra === 'object' ? extra : {};
}

function isMovableBookingShape(booking) {
    const extra = bookingExtras(booking);
    if (extra.educationLesson || extra.education_lesson || extra.bookingWorkspace?.lesson) return false;
    const identity = extra.timelineIdentity || extra.timeline_identity;
    const resourceType = identity?.resourceType ?? identity?.resource_type;
    return resourceType === undefined || resourceType === null || resourceType === 'animator';
}

/**
 * Pure planner. `lines` is the timeline roster (getAnimatorTimelineLines),
 * `bookings` the active Park bookings of the date (snake_case rows),
 * `lockedIds` bookings that must stay where they are (banquet links etc.).
 */
function planManualAnimatorAbsorb({ lines = [], bookings = [], lockedIds = [], minStartMinutes = null } = {}) {
    const locked = new Set(lockedIds.map(String));
    const manualLines = lines.filter(isManualLine);
    const staffLines = lines.filter(isScheduledStaffLine);
    const lineIdOf = booking => String(booking.line_id ?? booking.lineId ?? '');
    const busyStaff = new Set(bookings.map(lineIdOf));
    const candidates = staffLines
        .filter(line => !busyStaff.has(String(line.id)))
        .map((line, order) => ({ line, order, windows: lineWindows(line), occupied: [], assigned: 0 }))
        .filter(candidate => candidate.windows.length);

    const moves = [];
    const kept = [];
    for (const manual of manualLines) {
        const own = bookings
            .filter(booking => lineIdOf(booking) === String(manual.id))
            .sort((left, right) => (timeToMinutes(left.time) ?? 0) - (timeToMinutes(right.time) ?? 0)
                || String(left.id).localeCompare(String(right.id)));
        let preferred = null;
        for (const booking of own) {
            const range = bookingRange(booking);
            if (!range || locked.has(String(booking.id)) || !isMovableBookingShape(booking)) {
                kept.push({ bookingId: String(booking.id), lineId: String(manual.id), reason: 'unsupported' });
                continue;
            }
            if (!isPlannedStatus(booking.status)) {
                kept.push({ bookingId: String(booking.id), lineId: String(manual.id), reason: 'status' });
                continue;
            }
            if (minStartMinutes !== null && range.start < minStartMinutes) {
                kept.push({ bookingId: String(booking.id), lineId: String(manual.id), reason: 'started' });
                continue;
            }
            const fits = candidate => fitsWindows(range, candidate.windows)
                && !candidate.occupied.some(other => range.start < other.end && range.end > other.start);
            const ordered = [
                ...(preferred ? [preferred] : []),
                ...candidates.filter(candidate => candidate !== preferred)
                    .sort((left, right) => left.assigned - right.assigned || left.order - right.order)
            ];
            const target = ordered.find(fits);
            if (!target) {
                kept.push({ bookingId: String(booking.id), lineId: String(manual.id), reason: 'no_free_shift' });
                continue;
            }
            target.occupied.push(range);
            target.assigned += 1;
            preferred = target;
            moves.push({
                bookingId: String(booking.id),
                fromLineId: String(manual.id),
                fromLineName: manual.name,
                toLineId: String(target.line.id),
                toLineName: target.line.name
            });
        }
    }
    return { moves, kept };
}

function nextTimelineIdentityExtras(extra, line) {
    const key = extra.timelineIdentity ? 'timelineIdentity' : (extra.timeline_identity ? 'timeline_identity' : null);
    if (!key) return extra;
    const identity = extra[key] || {};
    const updated = { ...identity, resourceId: line.id, lineId: line.id, resourceName: line.name, lineName: line.name };
    for (const [snake, camel] of [['resource_id', 'resourceId'], ['line_id', 'lineId'],
        ['resource_name', 'resourceName'], ['line_name', 'lineName']]) {
        if (Object.hasOwn(identity, snake)) updated[snake] = updated[camel];
    }
    return { ...extra, [key]: updated };
}

function isPool(db) {
    return typeof db?.connect === 'function' && typeof db?.release !== 'function';
}

async function rowsOf(promise) {
    const result = await promise;
    return Array.isArray(result?.rows) ? result.rows : [];
}

async function manualLineIdsWithBookings(db, date) {
    const rows = await rowsOf(db.query(
        `SELECT l.line_id
           FROM lines_by_date l
          WHERE l.date = $1
            AND ${parkSql('l')}
            AND l.from_sheet IS DISTINCT FROM true
            AND EXISTS (
                SELECT 1 FROM bookings b
                 WHERE b.date = l.date AND b.line_id = l.line_id AND ${parkSql('b')} AND ${activeSql('b')}
            )`,
        [date]
    ));
    return rows.map(row => String(row.line_id)).filter(Boolean);
}

async function moveOneBooking(db, date, move, booking, minStartMinutes = null) {
    const { checkServerConflicts, lockBookingConflictResources } = require('./booking');
    const { insertHistory } = require('./historyLog');
    await lockBookingConflictResources(db, [
        { date, lineId: move.fromLineId },
        { date, lineId: move.toLineId }
    ], PARK);
    const current = (await rowsOf(db.query(
        `SELECT * FROM bookings b WHERE b.id = $1 AND ${parkSql('b')} AND ${activeSql('b')} FOR UPDATE`,
        [move.bookingId]
    )))[0];
    if (!current || String(current.line_id) !== move.fromLineId || String(current.date).slice(0, 10) !== date) {
        return { moved: false, reason: 'stale' };
    }
    if (!isPlannedStatus(current.status)) return { moved: false, reason: 'status' };
    const currentStart = timeToMinutes(current.time);
    if (minStartMinutes !== null && (currentStart === null || currentStart < minStartMinutes)) {
        return { moved: false, reason: 'started' };
    }
    const conflict = await checkServerConflicts(db, date, move.toLineId, current.time, current.duration, current.id, PARK);
    if (conflict?.overlap) return { moved: false, reason: conflict.unavailable ? 'outside_shift' : 'overlap' };

    const line = { id: move.toLineId, name: move.toLineName };
    const extra = bookingExtras(current);
    const nextSecond = current.linked_to && String(current.second_animator || '').trim() === String(move.fromLineName || '').trim()
        ? line.name
        : current.second_animator;
    const rollback = {
        previousSecondAnimator: current.second_animator ?? null,
        previousTimelineIdentity: extra.timelineIdentity || extra.timeline_identity || null
    };
    const updated = (await rowsOf(db.query(
        `UPDATE bookings SET line_id = $2, extra_data = $3, second_animator = $4, updated_at = NOW()
          WHERE id = $1 AND ${parkSql('bookings')} RETURNING *`,
        [current.id, line.id, Object.keys(extra).length ? nextTimelineIdentityExtras(extra, line) : current.extra_data, nextSecond]
    )))[0];
    const changed = [{ before: current, after: updated }];

    if (current.linked_to) {
        const root = (await rowsOf(db.query(
            `SELECT * FROM bookings b WHERE b.id = $1 AND ${parkSql('b')} FOR UPDATE`,
            [current.linked_to]
        )))[0];
        const rootExtra = bookingExtras(root);
        const workspace = rootExtra.bookingWorkspace || {};
        const pointsAtManual = root && (
            String(root.second_animator || '').trim() === String(move.fromLineName || '').trim()
            || String(workspace.secondAnimatorLineId || '') === move.fromLineId
        );
        if (pointsAtManual) {
            const nextRootExtra = Object.hasOwn(rootExtra, 'bookingWorkspace')
                ? { ...rootExtra, bookingWorkspace: { ...workspace, secondAnimatorLineId: line.id, secondAnimatorLineName: line.name } }
                : root.extra_data;
            const updatedRoot = (await rowsOf(db.query(
                `UPDATE bookings SET second_animator = $2, extra_data = $3, updated_at = NOW()
                  WHERE id = $1 AND ${parkSql('bookings')} RETURNING *`,
                [root.id, line.name, nextRootExtra]
            )))[0];
            changed.push({ before: root, after: updatedRoot });
            rollback.rootBookingId = String(root.id);
            rollback.rootPreviousSecondAnimator = root.second_animator ?? null;
            rollback.rootPreviousSecondAnimatorLineId = workspace.secondAnimatorLineId ?? null;
            rollback.rootPreviousSecondAnimatorLineName = workspace.secondAnimatorLineName ?? null;
        }
    }

    await insertHistory(db, {
        businessContext: PARK,
        action: HISTORY_ACTION,
        username: HISTORY_USER,
        data: {
            bookingId: String(current.id),
            date,
            fromLineId: move.fromLineId,
            fromLineName: move.fromLineName,
            toLineId: move.toLineId,
            toLineName: move.toLineName,
            rollback
        }
    });
    return { moved: true, changed };
}

async function absorbInTransaction(db, date, options = {}) {
    const window = absorbTimeWindow(date, options.now);
    if (!window.allowed) return { moves: [], kept: [], removedLineIds: [] };
    const manualIds = await manualLineIdsWithBookings(db, date);
    const { getAnimatorTimelineLines, isLegacyDefaultAnimatorLineId } = require('./booking');
    const candidateManualIds = manualIds.filter(id => !/^\d+$/.test(id) && !isLegacyDefaultAnimatorLineId(id, date));
    if (!candidateManualIds.length) return { moves: [], kept: [], removedLineIds: [] };
    const mode = await readAbsorbMode(db);
    if (mode === 'off') return { moves: [], kept: [], removedLineIds: [], mode };

    await db.query(
        'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
        [`timeline_manual_animator:${PARK}`, date]
    );
    const lines = await getAnimatorTimelineLines(date, db);
    const manualSet = new Set(candidateManualIds);
    const roster = lines.filter(line => !isManualLine(line) || manualSet.has(String(line.id)));
    if (!roster.some(isScheduledStaffLine)) return { moves: [], kept: [], removedLineIds: [] };

    const bookings = await rowsOf(db.query(
        `SELECT * FROM bookings b WHERE b.date = $1 AND ${parkSql('b')} AND ${activeSql('b')}`,
        [date]
    ));
    const manualBookingIds = bookings.filter(row => manualSet.has(String(row.line_id))).map(row => String(row.id));
    const lockedIds = new Set();
    if (manualBookingIds.length) {
        const banquet = await rowsOf(db.query(
            `SELECT booking_id AS id FROM banquet_group_bookings
              WHERE business_context = $1 AND booking_id = ANY($2::text[])
             UNION
             SELECT booking_a_id FROM booking_banquet_links
              WHERE business_context = $1 AND (booking_a_id = ANY($2::text[]) OR booking_b_id = ANY($2::text[]))
             UNION
             SELECT booking_b_id FROM booking_banquet_links
              WHERE business_context = $1 AND (booking_a_id = ANY($2::text[]) OR booking_b_id = ANY($2::text[]))`,
            [PARK, manualBookingIds]
        ));
        banquet.forEach(row => lockedIds.add(String(row.id)));
    }

    const plan = planManualAnimatorAbsorb({
        lines: roster, bookings, lockedIds: [...lockedIds], minStartMinutes: window.minStartMinutes
    });
    if (mode === 'dry_run') {
        if (plan.moves.length) {
            // Write the plan only when it differs from the last one recorded
            // for this date, so roster edits and daily reminders add no noise.
            const fingerprint = JSON.stringify(plan.moves.map(move => [move.bookingId, move.fromLineId, move.toLineId]));
            const last = (await rowsOf(db.query(
                `SELECT data->>'fingerprint' AS fingerprint FROM history
                  WHERE business_context = $1 AND action = $2 AND data->>'date' = $3
                  ORDER BY id DESC LIMIT 1`,
                [PARK, HISTORY_PLANNED_ACTION, date]
            )))[0];
            if (last?.fingerprint !== fingerprint) {
                const { insertHistory } = require('./historyLog');
                await insertHistory(db, {
                    businessContext: PARK,
                    action: HISTORY_PLANNED_ACTION,
                    username: HISTORY_USER,
                    data: { date, fingerprint, moves: plan.moves, kept: plan.kept }
                });
            }
        }
        return { moves: [], kept: plan.kept, removedLineIds: [], planned: plan.moves, mode };
    }
    const byId = new Map(bookings.map(row => [String(row.id), row]));
    const done = [];
    const kept = [...plan.kept];
    for (const move of plan.moves) {
        await db.query('SAVEPOINT manual_animator_absorb_move');
        try {
            const result = await moveOneBooking(db, date, move, byId.get(move.bookingId), window.minStartMinutes);
            if (result.moved) {
                await db.query('RELEASE SAVEPOINT manual_animator_absorb_move');
                done.push({ ...move, changed: result.changed });
            } else {
                await db.query('ROLLBACK TO SAVEPOINT manual_animator_absorb_move');
                kept.push({ bookingId: move.bookingId, lineId: move.fromLineId, reason: result.reason });
            }
        } catch (error) {
            await db.query('ROLLBACK TO SAVEPOINT manual_animator_absorb_move');
            log.warn('Manual animator booking move skipped', { date, bookingId: move.bookingId, message: error.message });
            kept.push({ bookingId: move.bookingId, lineId: move.fromLineId, reason: 'error' });
        }
    }

    const emptiedIds = [...new Set(done.map(move => move.fromLineId))];
    let removedLineIds = [];
    if (emptiedIds.length) {
        const removed = await rowsOf(db.query(
            `DELETE FROM lines_by_date l
              WHERE l.date = $1
                AND ${parkSql('l')}
                AND l.from_sheet IS DISTINCT FROM true
                AND l.line_id = ANY($2::text[])
                AND NOT EXISTS (
                    SELECT 1 FROM bookings b
                     WHERE b.date = l.date AND b.line_id = l.line_id AND ${parkSql('b')} AND ${activeSql('b')}
                )
                AND NOT EXISTS (
                    SELECT 1 FROM afisha a
                     WHERE a.date = l.date AND (a.line_id::text = l.line_id OR a.second_line_id::text = l.line_id)
                )
              RETURNING l.line_id, l.name, l.color`,
            [date, emptiedIds]
        ));
        removedLineIds = removed.map(row => String(row.line_id));
        if (removed.length) {
            const { insertHistory } = require('./historyLog');
            for (const row of removed) {
                await insertHistory(db, {
                    businessContext: PARK,
                    action: HISTORY_LINE_REMOVED_ACTION,
                    username: HISTORY_USER,
                    data: { date, lineId: String(row.line_id), name: row.name ?? null, color: row.color ?? null }
                });
            }
        }
    }
    if (done.length) {
        log.info('Manual animator bookings moved to scheduled staff', {
            date, moved: done.length, kept: kept.length, removedLineIds
        });
    }
    return { moves: done, kept, removedLineIds, mode };
}

function broadcastMoves(date, result) {
    if (!result.moves.length) return;
    try {
        const { broadcastBookingEvent, broadcastLineEvent } = require('./websocket');
        for (const move of result.moves) {
            for (const { before, after } of move.changed || []) {
                if (!after) continue;
                void Promise.resolve(broadcastBookingEvent('booking:updated', after, null, { businessContext: PARK, previousBooking: before }))
                    .catch(error => log.warn('Manual animator absorb booking broadcast failed', error.message));
            }
        }
        void Promise.resolve(broadcastLineEvent('timeline:roster-updated', { date, businessContext: PARK }, null))
            .catch(error => log.warn('Manual animator absorb roster broadcast failed', error.message));
    } catch (error) {
        log.warn('Manual animator absorb broadcast unavailable', error.message);
    }
}

function summarize(result) {
    return {
        absorbedBookingIds: result.moves.map(move => move.bookingId),
        absorbedMoves: result.moves.map(({ changed, ...move }) => move),
        absorbKept: result.kept,
        removedManualLineIds: result.removedLineIds,
        absorbPlanned: result.planned || [],
        absorbMode: result.mode || null
    };
}

/**
 * Moves manual-row bookings onto newly scheduled animators of `date`.
 * With a transaction client it joins the caller's transaction inside a
 * savepoint and leaves broadcasting to the caller, which already sends
 * `timeline:roster-updated` after commit (clients then re-read bookings);
 * with a pool it runs and broadcasts on its own. Never throws.
 */
async function absorbManualAnimatorLines(date, db, options = {}) {
    if (!db || typeof db.query !== 'function' || !date) return summarize({ moves: [], kept: [], removedLineIds: [] });
    if (isPool(db)) {
        let client;
        try {
            client = await db.connect();
            await client.query('BEGIN');
            const result = await absorbInTransaction(client, date, options);
            await client.query('COMMIT');
            broadcastMoves(date, result);
            return summarize(result);
        } catch (error) {
            if (client) await client.query('ROLLBACK').catch(() => {});
            log.warn('Manual animator absorb skipped', { date, message: error.message });
            return summarize({ moves: [], kept: [], removedLineIds: [] });
        } finally {
            client?.release?.();
        }
    }
    let savepoint = false;
    try {
        await db.query('SAVEPOINT manual_animator_absorb');
        savepoint = true;
        const result = await absorbInTransaction(db, date, options);
        await db.query('RELEASE SAVEPOINT manual_animator_absorb');
        return summarize(result);
    } catch (error) {
        if (savepoint) await db.query('ROLLBACK TO SAVEPOINT manual_animator_absorb').catch(() => {});
        log.warn('Manual animator absorb skipped', { date, message: error.message });
        return summarize({ moves: [], kept: [], removedLineIds: [] });
    }
}

module.exports = {
    absorbManualAnimatorLines,
    planManualAnimatorAbsorb,
    MODE_SETTING_KEY,
    __test: { absorbTimeWindow, isPlannedStatus, lineWindows, fitsWindows, isMovableBookingShape, nextTimelineIdentityExtras, isPool }
};
