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
        registration_closes: event.registration_closes,
        draw_date: event.draw_date,
        gift_date: event.gift_date,
        registration_open: event.registration_open && event.guest_registration,
        drawn: !!event.drawn_at
    };
}

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    next();
}

module.exports = { handler, noStore, publicDetails };
