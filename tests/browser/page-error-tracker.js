'use strict';

// WebKit writes "Fetch API cannot load <url> due to access control checks." to the
// console when a fetch is cancelled: by a navigation, or by an AbortController when a
// dialog closes, sometimes before the request reaches the network. Playwright turns that
// javascript-level console error into a pageerror, split at the first colon:
// name "Fetch API cannot load http", message "/127.0.0.1:…/api/… due to access control checks."
const CANCELLED_FETCH = /^Fetch API cannot load (https?:\/\/\S+) due to access control checks\.$/;

function cancelledFetchUrl(error) {
    const candidates = [String(error.stack || '').split('\n', 1)[0], `${error.name}:/${error.message}`];
    for (const text of candidates) {
        const match = CANCELLED_FETCH.exec(text);
        if (match) return match[1];
    }
    return null;
}

/**
 * Collects page errors, but sets aside WebKit's diagnostic for a cancelled fetch to this
 * app's own API. A same-origin request never fails real access-control checks, so for
 * such a URL the message only means the request was cancelled, which is not an
 * application error. Any other page error, and this message for another origin or a
 * non-API path, stays reported.
 */
function trackPageErrors(page, { origin }) {
    const errors = [];
    page.on('pageerror', error => errors.push(error));
    function isCancelledOwnApiFetch(error) {
        const url = cancelledFetchUrl(error);
        if (!url) return false;
        const parsed = new URL(url);
        return parsed.origin === origin && parsed.pathname.startsWith('/api/');
    }
    return {
        get messages() { return errors.map(error => error.message); },
        unexpected: () => errors.filter(error => !isCancelledOwnApiFetch(error)).map(error => error.message),
        tolerated: () => errors.filter(isCancelledOwnApiFetch).map(cancelledFetchUrl)
    };
}

module.exports = { trackPageErrors, cancelledFetchUrl };
