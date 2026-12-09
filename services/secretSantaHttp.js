'use strict';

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
        registration_closes: event.registration_closes,
        draw_date: event.draw_date,
        gift_date: event.gift_date,
        registration_open: event.registration_open && event.guest_registration,
        drawn: !!event.drawn_at
    };
}

async function organizerDetails(client, event, mine = null) {
    const { rows: roster } = await client.query(
        `SELECT id, full_name, delivery_contact, (SELECT CASE WHEN d.sent_at IS NOT NULL THEN 'sent' WHEN d.failed_at IS NOT NULL THEN 'failed' ELSE 'pending' END
                    FROM secret_santa_bot_delivery d WHERE d.participant_id=secret_santa_participants.id) AS telegram_status, guest_key_hash IS NULL AS crm_user, revealed_at IS NOT NULL AS opened
           FROM secret_santa_participants WHERE event_id = $1 ORDER BY full_name, id`, [event.id]
    );
    return { ...publicDetails(event), id: event.id, mine, organizing: true, roster,
        registration_open: event.registration_open,
        guestRegistration: event.guest_registration,
        invite: event.invite_token };
}

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    next();
}

module.exports = { handler, noStore, publicDetails, organizerDetails };
