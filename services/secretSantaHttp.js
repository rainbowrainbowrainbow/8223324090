'use strict';

const { santaPublicOrigin } = require('./secretSanta');

function handler(action) {
    return async (req, res, next) => {
        try {
            const result = await action(req, res);
            if (result !== undefined) res.json(result);
        } catch (err) {
            const status = err.status || err.statusCode;
            if (status >= 400 && status < 500) return res.status(status).json({ error: err.message });
            next(err);
        }
    };
}

function publicDetails(event) {
    return {
        title: event.title,
        budget: event.budget,
        postal: event.postal,
        groups: event.group_names,
        registration_closes: event.registration_closes,
        draw_date: event.draw_date,
        draw_time: event.draw_time,
        gift_date: event.gift_date,
        registration_open: event.registration_open && event.guest_registration,
        drawn: !!event.drawn_at
    };
}

async function organizerDetails(client, event, mine = null) {
    const { rows: roster } = await client.query(
        `SELECT id, full_name, group_name, delivery_contact, handed_over_at IS NOT NULL AS handed_over, (SELECT CASE WHEN d.sent_at IS NOT NULL THEN 'sent' WHEN d.failed_at IS NOT NULL THEN 'failed' ELSE 'pending' END
                    FROM secret_santa_bot_delivery d WHERE d.participant_id=secret_santa_participants.id) AS telegram_status, guest_key_hash IS NULL AS crm_user, revealed_at IS NOT NULL AS opened
           FROM secret_santa_participants WHERE event_id = $1 ORDER BY full_name, id`, [event.id]
    );
    return { ...publicDetails(event), id: event.id, mine, organizing: true, roster,
        registration_open: event.registration_open,
        guestRegistration: event.guest_registration,
        publicOrigin: santaPublicOrigin(),
        invite: event.invite_token };
}

async function markHandedOver(client, event, participant) {
    const { error } = require('./secretSanta');
    if (!event.drawn_at) throw error(409, 'Конверти ще не готові.');
    const result = await client.query(
        `UPDATE secret_santa_participants p SET handed_over_at=COALESCE(handed_over_at,now())
         WHERE p.event_id=$1 AND p.id=$2 AND p.guest_key_hash IS NOT NULL AND p.recipient_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM secret_santa_bot_delivery d WHERE d.participant_id=p.id AND d.failed_at IS NULL)`,
        [event.id, participant]);
    if (!result.rowCount) throw error(409, 'Цей конверт недоступний для ручної передачі.');
    return { handedOver: true };
}
function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    next();
}

module.exports = { handler, noStore, publicDetails, organizerDetails, markHandedOver };
