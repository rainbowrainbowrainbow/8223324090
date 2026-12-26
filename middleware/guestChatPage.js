'use strict';

const path = require('node:path');

// The page shows one guest chat and nothing else: own files only, no inline code, no
// analytics, no framing, and no address (it carries the invitation) sent to other sites.
const POLICY = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'"
].join('; ');

function mountGuestChatPage(app) {
    app.get(['/guest-chat', '/guest-chat.html'], (_req, res) => {
        res.set('Content-Security-Policy', POLICY);
        res.set('Referrer-Policy', 'no-referrer');
        res.set('X-Frame-Options', 'DENY');
        res.set('X-Robots-Tag', 'noindex, nofollow');
        res.sendFile(path.join(__dirname, '..', 'guest-chat.html'), { cacheControl: false });
    });
}

module.exports = { mountGuestChatPage, POLICY };
