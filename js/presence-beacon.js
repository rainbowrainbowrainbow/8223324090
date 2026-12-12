/**
 * presence-beacon.js — tells the server that a person is really using the CRM
 * (dashboard decision D-02 = B).
 *
 * A ping is sent only after a real interaction: pointer down, key press, or the
 * page opening / becoming visible. At most one ping per 60 seconds, and only while
 * the tab is visible. Background timers never ping, so polling does not count as
 * "online".
 */
(function initPresenceBeaconModule(global) {
    'use strict';

    if (!global || !global.document) return;
    if (global.CrmPresenceBeacon && global.CrmPresenceBeacon.__loaded) return;

    var PING_URL = '/api/presence/ping';
    var MIN_INTERVAL_MS = 60 * 1000;
    var doc = global.document;
    var state = {
        started: false,
        lastSentAt: 0,
        inFlight: false,
        pendingInteraction: false,
        trailingTimer: null,
        stopped: false
    };

    function now() {
        return Date.now();
    }

    function isVisible() {
        return doc.visibilityState === undefined || doc.visibilityState === 'visible';
    }

    function authToken() {
        try {
            if (typeof global.getStoredAuthToken === 'function') return global.getStoredAuthToken() || '';
        } catch (e) {
            return '';
        }
        return '';
    }

    function clearTrailing() {
        if (state.trailingTimer) {
            global.clearTimeout(state.trailingTimer);
            state.trailingTimer = null;
        }
    }

    function scheduleTrailing() {
        // An interaction inside the quiet window is sent once the window ends,
        // still only if the tab is visible then.
        if (state.trailingTimer) return;
        var wait = Math.max(0, MIN_INTERVAL_MS - (now() - state.lastSentAt));
        state.trailingTimer = global.setTimeout(function () {
            state.trailingTimer = null;
            if (state.pendingInteraction && isVisible()) send();
        }, wait);
    }

    function send() {
        if (state.stopped || state.inFlight || !isVisible()) return;
        var token = authToken();
        if (!token || typeof global.fetch !== 'function') return;
        state.inFlight = true;
        state.pendingInteraction = false;
        state.lastSentAt = now();
        clearTrailing();
        var request;
        try {
            request = global.fetch(PING_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
                body: '{}',
                credentials: 'same-origin',
                keepalive: true
            });
        } catch (e) {
            state.inFlight = false;
            return;
        }
        // A 401 is left to the app's own session refresh; the next interaction
        // (at most once per minute) simply tries again with the new token.
        Promise.resolve(request).catch(function () {
            // Presence is best-effort; never surface network errors to the user.
        }).then(function () {
            state.inFlight = false;
        });
    }

    function onInteraction() {
        if (state.stopped || !isVisible()) return;
        if (now() - state.lastSentAt >= MIN_INTERVAL_MS && !state.inFlight) {
            send();
            return;
        }
        state.pendingInteraction = true;
        scheduleTrailing();
    }

    function onVisibilityChange() {
        if (isVisible()) {
            onInteraction();
        } else {
            clearTrailing();
            state.pendingInteraction = false;
        }
    }

    function isAutomatedBrowser() {
        // Presence is a human signal: browser automation (WebDriver/Playwright sessions,
        // including the CI browser smokes) is never "online" and sends no pings.
        try {
            return Boolean(global.navigator && global.navigator.webdriver === true);
        } catch (e) {
            return false;
        }
    }

    function start() {
        if (state.started) return api;
        if (isAutomatedBrowser()) return api;
        state.started = true;
        state.stopped = false;
        doc.addEventListener('pointerdown', onInteraction, { capture: true, passive: true });
        doc.addEventListener('keydown', onInteraction, { capture: true, passive: true });
        doc.addEventListener('visibilitychange', onVisibilityChange);
        // Opening a page is an interaction.
        onInteraction();
        return api;
    }

    var api = {
        __loaded: true,
        init: start,
        MIN_INTERVAL_MS: MIN_INTERVAL_MS,
        _state: state
    };

    global.CrmPresenceBeacon = api;
})(typeof window !== 'undefined' ? window : null);
