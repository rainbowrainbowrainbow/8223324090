/**
 * login-secret.js - Opens the hidden product roadmap from #loginScreen.
 *
 * Three decorative elements pressed in a fixed order load and open js/roadmap.js. This only keeps
 * the roadmap out of casual sight; it is not access control. The login form, auth state and the
 * API are never touched, and nothing is announced or styled until the roadmap opens.
 */
(function () {
    'use strict';

    const SEQUENCE = ['.login-gear-icon', '.login-brand h1', '.login-footer'];
    const STEP_TIMEOUT_MS = 4000;
    // Lets the click that follows the last pointerup land on the page, not on the overlay.
    const OPEN_DELAY_MS = 180;

    const screenEl = document.getElementById('loginScreen');
    if (!screenEl) return;

    const ownSrc = document.querySelector('script[src*="js/login-secret.js"]')?.getAttribute('src') || '';
    const version = ownSrc.includes('?') ? ownSrc.slice(ownSrc.indexOf('?')) : '';

    let step = 0;
    let resetTimer = 0;
    let loading = null;

    function reset() {
        step = 0;
        clearTimeout(resetTimer);
    }

    function load(tag, attributes) {
        return new Promise((resolve, reject) => {
            const node = document.createElement(tag);
            node.onload = resolve;
            node.onerror = () => { node.remove(); reject(new Error('Roadmap asset did not load')); };
            Object.assign(node, attributes);
            document.head.appendChild(node);
        });
    }

    function loadRoadmap() {
        loading = loading || Promise.all([
            load('link', { rel: 'stylesheet', href: 'css/roadmap.css' + version }),
            // Injected scripts run in arrival order, and the view reads the data while it starts.
            load('script', { src: 'js/roadmap-data.js' + version })
                .then(() => load('script', { src: 'js/roadmap.js' + version }))
        ]).catch(error => { loading = null; throw error; });
        return loading;
    }

    function open() {
        const pause = new Promise(resolve => setTimeout(resolve, OPEN_DELAY_MS));
        Promise.all([loadRoadmap(), pause]).then(() => {
            if (!screenEl.classList.contains('hidden')) window.EventGenixRoadmapView.open();
        }).catch(() => { /* Offline: the same three presses try again. */ });
    }

    screenEl.addEventListener('pointerup', event => {
        if (event.isPrimary === false || event.button > 0) return;
        const index = SEQUENCE.findIndex(selector => event.target.closest?.(selector));
        const expected = step;
        reset();
        if (index !== expected && index !== 0) return;
        step = index + 1;
        if (step === SEQUENCE.length) {
            reset();
            open();
            return;
        }
        resetTimer = setTimeout(reset, STEP_TIMEOUT_MS);
    });
})();
