'use strict';

const { BANNER_DISMISSED_KEY } = require('../../js/push-client');

// The «Увімкніть сповіщення» banner slides over the bottom of a page 1.5 s after it is ready.
// Only WebKit shows it in a headless run (Chromium reports notifications as denied), and when it
// appears between the press and the release of a click, the click is lost. Checks of other
// features start as a person who already answered it; the banner has its own check in
// tests/browser/chat-app-install-browser-smoke.js.
async function dismissPushBanner(context) {
    await context.addInitScript(key => {
        try { localStorage.setItem(key, String(Date.now())); } catch { /* about:blank has no storage */ }
    }, BANNER_DISMISSED_KEY);
}

module.exports = { dismissPushBanner };
