'use strict';

// WebKit writes "Fetch API cannot load <url> due to access control checks." to the
// console when a navigation cancels an in-flight fetch. Playwright turns that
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
 * Collects page errors, but sets aside WebKit's diagnostic for a same-origin API
 * request that the page started and that never finished: the request was cancelled
 * by a navigation, which is not an application error. Any other page error, and this
 * diagnostic for a request that finished or was never sent, stays reported.
 */
function trackPageErrors(page, { origin }) {
    const errors = [];
    const unfinished = new Map();
    page.on('pageerror', error => errors.push(error));
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.origin !== origin || !url.pathname.startsWith('/api/')) return;
        unfinished.set(request.url(), (unfinished.get(request.url()) || 0) + 1);
    });
    page.on('requestfinished', request => {
        const count = unfinished.get(request.url());
        if (count) unfinished.set(request.url(), count - 1);
    });
    function classify() {
        const left = new Map(unfinished);
        const unexpected = [], tolerated = [];
        for (const error of errors) {
            const url = cancelledFetchUrl(error);
            if (url && new URL(url).origin === origin && left.get(url) > 0) {
                left.set(url, left.get(url) - 1);
                tolerated.push(url);
            } else unexpected.push(error.message);
        }
        return { unexpected, tolerated };
    }
    return {
        get messages() { return errors.map(error => error.message); },
        unexpected: () => classify().unexpected,
        tolerated: () => classify().tolerated
    };
}

module.exports = { trackPageErrors, cancelledFetchUrl };
