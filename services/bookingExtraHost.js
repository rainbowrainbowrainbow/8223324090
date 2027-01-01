'use strict';

const { hostParticipation } = require('../js/booking-activity-schedule');
const { checkServerConflicts, lockBookingConflictResources } = require('./booking');
const { generateBookingNumber } = require('../db');
const { priceDay, priceRuleValueSql } = require('./priceRuleDates');

function fail(message, statusCode = 422) {
    throw Object.assign(new Error(message), { statusCode, publicMessage: message, code: 'EXTRA_HOST_INVALID' });
}

async function hourlyRate(client, date = null) {
    const { rows } = await client.query(
        `SELECT ${priceRuleValueSql('$1')} FROM price_rules WHERE code='second_host'`,
        [priceDay(date)]
    );
    const rate = Number(rows[0]?.value ?? 700);
    if (!Number.isSafeInteger(rate) || rate < 1) fail('Перевірте погодинний тариф ведучого в Центрі керування.');
    return rate;
}

function assertSeparateHost(owner, host) {
    if (String(host.lineId) === String(owner.lineId) || String(host.lineId) === String(owner.secondAnimatorLineId)) {
        fail('Додатковим ведучим має бути інший аніматор.', 409);
    }
}

// Before paid hosts existed, anim_extra only reserved an animator's time.
// Keep the zero-priced reservation on a move without creating a tariff snapshot.
function legacyHost(owner, previous) {
    const host = {
        lineId: previous.line_id, lineName: previous.extra_data?.timelineIdentity?.lineName,
        date: owner.date, time: owner.time, duration: owner.duration, price: 0
    };
    assertSeparateHost(owner, host);
    return host;
}

function applyCharge(owner, host, rate, part) {
    assertSeparateHost(owner, host);
    const extra = owner.extraData ||= {};
    const price = Number(owner.price || 0);
    if (!Number.isFinite(price) || price < 0) fail('Перевірте ціну програми.');
    extra.extraHost = {
        lineId: host.lineId, name: host.lineName, hourlyRate: rate,
        minutes: part.duration, amount: part.price, time: part.time
    };
    owner.price = price + part.price;
    // The linked row occupies the line. Only the root participates in income and customer totals.
    if (extra.bookingPackage) {
        extra.bookingPackage.extraHostSubtotal = part.price;
        extra.bookingPackage.finalTotal = owner.price;
    }
    if (extra.priceSnapshot) extra.priceSnapshot.finalPrice = owner.price;
    Object.assign(host, { time: part.time, duration: part.duration, price: part.price, date: owner.date,
        room: owner.room, roomResourceId: owner.roomResourceId, status: owner.status });
}

async function prepareHosts(client, owners, links, context) {
    const requested = links.filter(item => item.programId === 'anim_extra');
    const byOwner = new Map();
    for (const owner of owners) {
        if (owner.extraData) delete owner.extraData.extraHost;
        if (owner.extraData?.bookingPackage) delete owner.extraData.bookingPackage.extraHostSubtotal;
    }
    if (!requested.length && owners[0]?.extraHost) fail('Додатковий ведучий не вибраний. Перевірте програму й ведучого.');
    if (!requested.length) return byOwner;
    if (context !== 'event_genix') fail('Додатковий ведучий недоступний для цього бізнесу.');
    const rate = await hourlyRate(client, owners[0].date);
    const selected = requested.map(host => {
        const index = host.activityIndex ?? 0;
        const owner = owners[index];
        if (!Number.isInteger(index) || !owner || byOwner.has(owner) || !owner.programId
            || owner.date !== owners[0].date || !host.lineId || host.lineId !== requested[0].lineId) {
            fail('Перевірте вибір програм для додаткового ведучого.');
        }
        // Validate the requested full activity before trimming overlapping host intervals.
        // A clipped interval is a result of pricing, never a substitute for the requested slot.
        if ((host.date != null && host.date !== owner.date)
            || (host.time != null && host.time !== owner.time)
            || (host.duration != null && Number(host.duration) !== Number(owner.duration))
            || (host.status != null && host.status !== owner.status)) {
            fail('Час, тривалість і статус додаткового ведучого мають збігатися з обраною програмою.');
        }
        if (host.hourlyRate != null && Number(host.hourlyRate) !== rate) fail('Тариф ведучого змінився. Оновіть форму.', 409);
        byOwner.set(owner, host);
        return owner;
    });
    const { parts } = hostParticipation(selected, rate);
    if (parts.length !== selected.length) fail('Перевірте час і тривалість обраних програм.');
    for (const part of parts) {
        const owner = selected[part.index];
        applyCharge(owner, byOwner.get(owner), rate, part);
    }
    return byOwner;
}

async function saveHost(client, owner, host, context, existingId = null) {
    if (!host.duration) return null;
    const busy = await checkServerConflicts(client, host.date, host.lineId, host.time, host.duration, existingId, context);
    if (busy.overlap) fail('Додатковий ведучий зайнятий о ' + busy.conflictWith.time + '. Оберіть інший час або ведучого.', 409);
    const id = existingId || await generateBookingNumber(client);
    const values = [id, context, owner.id, host.date, host.time, host.duration, host.lineId, host.price,
        owner.room, owner.roomResourceId || null, owner.status, owner.createdBy, JSON.stringify({
            timelineIdentity: { businessContext: context, lineId: host.lineId, resourceId: host.lineId,
                resourceType: 'animator', lineName: host.lineName, resourceName: host.lineName }
        })];
    const result = await client.query(existingId
        ? `UPDATE bookings SET date=$4, time=$5, duration=$6, line_id=$7, price=$8, room=$9, room_resource_id=$10,
              status=$11, created_by=COALESCE(created_by,$12), extra_data=COALESCE(extra_data,'{}'::jsonb) || $13::jsonb,
              label='+Вед(' || $6::integer || ')', updated_at=NOW()
           WHERE id=$1 AND business_context=$2 AND linked_to=$3 AND program_id='anim_extra' RETURNING *`
        : `INSERT INTO bookings(id,business_context,linked_to,date,time,duration,line_id,price,room,room_resource_id,status,
             created_by,extra_data,program_id,program_code,label,program_name,hosts,category,skip_notification)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'anim_extra','+Вед','+Вед(' || $6::integer || ')',
             'Додатковий ведучий',1,'animation',true) RETURNING *`, values);
    if (!result.rows[0]) fail('Дані додаткового ведучого змінилися. Оновіть форму.', 409);
    return result.rows[0];
}

async function editHost(client, booking, old, context, ensureLine) {
    const { rows } = await client.query(
        `SELECT id, line_id, price, time, duration FROM bookings WHERE linked_to=$1 AND business_context=$2
            AND program_id='anim_extra' AND status <> 'cancelled' FOR UPDATE`, [old.id, context]);
    const saved = old.extra_data?.extraHost;
    const previous = rows[0];
    if (rows.length > 1) fail('Є кілька додаткових ведучих. Перевірте бронювання перед зміною.', 409);
    const unchanged = saved && old.time === booking.time && old.duration === booking.duration
        && (!booking.extraHost || String(booking.extraHost.lineId) === String(saved.lineId));
    const request = booking.extraHost === undefined
        ? (previous && { lineId: previous.line_id }) || (saved?.minutes === 0 && saved) : booking.extraHost;
    if (booking.extraData) delete booking.extraData.extraHost;
    if (booking.extraData?.bookingPackage) delete booking.extraData.bookingPackage.extraHostSubtotal;
    if (!request) {
        if (previous) await client.query("UPDATE bookings SET status='cancelled', updated_at=NOW() WHERE id=$1 AND business_context=$2", [previous.id, context]);
        return;
    }
    if (booking.extraHost === undefined && !saved && previous && Number(previous.price) === 0) {
        const host = legacyHost(booking, previous);
        if (old.date === booking.date && old.time === booking.time && old.duration === booking.duration
            && old.status === booking.status && old.room === booking.room
            && (old.room_resource_id ?? null) === (booking.roomResourceId ?? null)) return;
        const line = await ensureLine(client, { date: booking.date, lineId: host.lineId, businessContext: context });
        if (!line?.lineId) fail('Перевірте доступність додаткового ведучого.', 409);
        host.lineName = line.name;
        await lockBookingConflictResources(client, [host], context);
        await saveHost(client, { ...booking, id: old.id }, host, context, previous.id);
        return;
    }
    const line = await ensureLine(client, { date: booking.date, lineId: request.lineId, businessContext: context });
    if (!line?.lineId || !booking.programId || !booking.duration) fail('Оберіть додаткового ведучого й програму.');
    const host = { lineId: line.lineId, lineName: line.name };
    const same = previous && String(previous.line_id) === String(line.lineId) && old.duration === booking.duration;
    const rate = same && saved?.hourlyRate ? saved.hourlyRate : await hourlyRate(client, booking.date);
    const part = hostParticipation([booking], rate).parts[0];
    if (!part) fail('Перевірте час програми.');
    if (unchanged && saved.minutes < old.duration) {
        part.duration = saved.minutes;
        part.time = saved.time;
        part.price = saved.amount;
    } else if (same && saved && saved.minutes === old.duration) part.price = saved.amount;
    applyCharge(booking, host, rate, part);
    await lockBookingConflictResources(client, [host], context);
    await saveHost(client, { ...booking, id: old.id }, host, context, previous?.id);
}

module.exports = { applyCharge, hourlyRate, prepareHosts, editHost, saveHost, legacyHost };
