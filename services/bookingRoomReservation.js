'use strict';

const { getAnimatorTimelineLines, isRoomConflictBlockingRoom } = require('./booking');

const ROOM_CODES = { reserve: 'ROOM_RESERVE', rental: 'ROOM_RENTAL' };
const SERVICE_LINE = 'banquet-service';

function extra(booking) {
    return booking?.extraData || booking?.extra_data || {};
}

function code(booking) {
    return String(booking?.programCode || booking?.program_code || '').trim().toUpperCase();
}

function isStandaloneRoomBooking(booking) {
    return Object.values(ROOM_CODES).includes(code(booking)) || Boolean(extra(booking).roomReservation);
}

function reservationError(code, error) {
    return { success: false, code, error };
}

async function validateRoomReservation(client, booking, previous = null) {
    if (booking.status === 'cancelled') return null;
    const line = String(booking.lineId || booking.line_id || '').trim();
    const programId = booking.programId || booking.program_id;
    const details = extra(booking).roomReservation;
    const wasReserve = code(previous) === ROOM_CODES.reserve;
    const wasRental = code(previous) === ROOM_CODES.rental;
    const missingHost = reservationError('ROOM_ANIMATOR_REQUIRED', 'Для підтвердження резерву виберіть програму й доступного ведучого.');

    // A reserve can only become an event with a real host. A rental stays independent of the host roster.
    if (wasReserve && code(booking) !== ROOM_CODES.reserve) {
        if (!programId || !line || line === SERVICE_LINE || Object.values(ROOM_CODES).includes(code(booking))) return missingHost;
        const lines = await getAnimatorTimelineLines(booking.date, client);
        if (!lines.some(item => String(item.id) === line && item.assignmentAllowed !== false && !item.isUnavailable)) return missingHost;
        const active = await client.query(
            `SELECT 1 FROM products WHERE id = $1 AND COALESCE(business_context, 'event_genix') = 'event_genix'
                AND is_active IS TRUE AND domain = 'program' AND id <> 'anim_extra'`,
            [programId]
        );
        if (!active.rowCount) return missingHost;
        delete extra(booking).roomReservation;
        return null;
    }
    if (!isStandaloneRoomBooking(booking) && !wasRental) {
        if (line === SERVICE_LINE && extra(booking).bookingWorkspace?.scenario === 'event') return missingHost;
        if (!programId && line === SERVICE_LINE && (!code(booking) || code(booking) === 'LEAD')
            && isRoomConflictBlockingRoom(booking.room)) {
            return reservationError('ROOM_SCENARIO_REQUIRED', 'Виберіть свято, оренду кімнати або попереднє резервування.');
        }
        return null;
    }
    if (!details || !Object.hasOwn(ROOM_CODES, details.kind) || ROOM_CODES[details.kind] !== code(booking)
        || (wasRental && details.kind !== 'rental') || programId || line !== SERVICE_LINE || booking.linkedTo || booking.linked_to
        || !isRoomConflictBlockingRoom(booking.room)) {
        return reservationError('ROOM_SCENARIO_INVALID', 'Перевірте кімнату й тип бронювання.');
    }
    const duration = Number(booking.duration);
    if (!Number.isInteger(duration) || duration < 15 || duration > 1440 || duration % 15 !== 0 || duration !== details.duration) {
        return reservationError('ROOM_DURATION_INVALID', 'Укажіть тривалість резерву, кратну 15 хвилинам.');
    }
    if (details.kind === 'reserve' && booking.status !== 'preliminary') return missingHost;
    const price = details.kind === 'rental' ? details.price : 0;
    if (!Number.isSafeInteger(price) || price < 0 || price > 9999999
        || !/^\d+(\.0+)?$/.test(String(booking.price)) || Number(booking.price) !== price) {
        return reservationError('ROOM_PRICE_INVALID', 'Перевірте суму за весь час оренди.');
    }
    if (details.kind === 'rental' && price === 0 && (details.zeroConfirmed !== true
        || typeof details.zeroReason !== 'string' || !details.zeroReason.trim() || details.zeroReason.length > 250)) {
        return reservationError('ROOM_FREE_REASON_REQUIRED', 'Підтвердьте безоплатну оренду і вкажіть причину.');
    }
    return null;
}

async function syncRoomReminder(client, booking, previous, actor) {
    const reserve = code(booking) === ROOM_CODES.reserve && booking.status === 'preliminary';
    if (!reserve && code(previous) !== ROOM_CODES.reserve) return;
    const id = booking?.id || previous.id;
    const source = "business_context = 'event_genix' AND source_type = 'room_reservation' AND source_entity_type = 'booking' AND source_entity_id = $1";
    if (!reserve) {
        await client.query(`UPDATE tasks SET status = 'cancelled', workflow_state = 'archived',
            remind_at = NULL, next_notification_at = NULL, updated_at = NOW()
            WHERE ${source} AND status NOT IN ('done', 'cancelled')`, [id]);
        return;
    }
    if (previous?.status === 'preliminary' && previous.date === booking.date
        && previous.time === booking.time && previous.room === booking.room) return;

    // The reminder queue stores UTC timestamps. For late bookings notify on the next pass.
    const { rows: [due] } = await client.query(`
        WITH due AS (
            SELECT GREATEST((($1::date - 7) + TIME '10:00') AT TIME ZONE 'Europe/Kyiv',
                NOW() + INTERVAL '1 minute') AS due_time
        )
        SELECT to_char(due_time AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM-DD') AS date,
               to_char(due_time AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') AS remind_at FROM due`, [booking.date]);
    const title = `Призначити ведучого • ${booking.room} • ${booking.date} о ${booking.time} (${id})`;
    const updated = await client.query(`UPDATE tasks SET title = $2, date = $3, remind_at = $4,
        last_notified_at = NULL, snoozed_until = NULL, next_notification_at = NULL, updated_at = NOW()
        WHERE ${source} AND status NOT IN ('done', 'cancelled')`, [id, title, due.date, due.remind_at]);
    if (updated.rowCount) return;
    const { createTask } = require('./taskEngine');
    await createTask({
        title, date: due.date, remind_at: due.remind_at,
        description: 'У таймлайні кімнат відкрийте резерв, виберіть «Свято», програму й ведучого та підтвердьте бронювання.',
        businessContext: 'event_genix', source_module: 'bookings', source_type: 'room_reservation',
        source_entity_type: 'booking', source_entity_id: id,
        owner_user_id: actor.id, created_by_user_id: actor.id, created_by: actor.username,
        task_mode: 'personal', task_kind: 'reminder', visibility: 'private'
    }, { pool: client, skipNotifications: true, skipHermesOutbox: true, afterCommit: [] });
}

module.exports = { isStandaloneRoomBooking, validateRoomReservation, syncRoomReminder };
