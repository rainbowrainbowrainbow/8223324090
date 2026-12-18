/*
 * ViewportFrame - the one place that knows how much of the page is really visible.
 *
 * `100dvh` does not follow the on-screen keyboard, and iOS pans the document
 * under it. When a voice recording starts, the keyboard closes and the system
 * microphone indicator appears at the same moment, so the pan can be left over.
 *
 * Every pass measures again; nothing is remembered between passes. While part of
 * the screen is covered, <html> has the class `eg-viewport-inset` and:
 *   --eg-visible-top     top of the visible area (layout viewport coordinates)
 *   --eg-visible-bottom  bottom of the visible area
 *   --eg-visible-height  the distance between them
 * When nothing is covered the class and the variables are removed, so the page
 * goes back to its own CSS (`100dvh`) and cannot keep a stale height.
 *
 * A page whose document must never scroll sets `data-viewport-lock` on <html>.
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else if (!root.ViewportFrame) root.ViewportFrame = api.create(root);
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var INSET_CLASS = 'eg-viewport-inset';
    var VARS = ['--eg-visible-top', '--eg-visible-bottom', '--eg-visible-height'];
    // The keyboard and the system indicator animate, and iOS can skip the last event.
    var SETTLE_MS = [120, 350, 800];
    // A horizontal scrollbar (6px from css/base.css, up to 17px from the system) also makes visualViewport shorter than innerHeight.
    // A keyboard, or its accessory bar alone, is taller than this.
    var MIN_INSET_PX = 24;

    function measure(win) {
        var viewport = win.visualViewport;
        var full = win.innerHeight;
        if (!viewport || !(viewport.height > 0)) {
            return { top: 0, bottom: full, height: full, covered: false, zoomed: false };
        }
        var scale = viewport.scale || 1;
        var zoomed = Math.abs(scale - 1) > 0.01;
        // Pinch zoom also shrinks visualViewport.height; scaling it back leaves only what is covered.
        var height = viewport.height * scale;
        var top = zoomed ? 0 : Math.max(0, viewport.offsetTop || 0);
        return {
            top: Math.round(top),
            bottom: Math.round(top + height),
            height: Math.round(height),
            covered: full - height >= MIN_INSET_PX,
            zoomed: zoomed
        };
    }

    function create(win) {
        var doc = win.document;
        var html = doc.documentElement;
        var listeners = [];
        var timers = [];
        var frame = 0;
        var nudged = false;

        function apply(state) {
            html.classList.toggle(INSET_CLASS, state.covered);
            [state.top, state.bottom, state.height].forEach(function (value, index) {
                if (state.covered) html.style.setProperty(VARS[index], value + 'px');
                else html.style.removeProperty(VARS[index]);
            });
        }

        // Undo a document pan that the closed keyboard left behind.
        function releaseStrayPan(state) {
            if (state.zoomed) return;
            if (html.hasAttribute('data-viewport-lock') && (win.scrollY > 0 || state.top > 0)) win.scrollTo(0, 0);
            if (state.covered || state.top === 0) {
                nudged = false;
                return;
            }
            // Nothing covers the page, yet it is still panned. A one pixel nudge makes the browser drop
            // the pan and keeps the reading position. Once per pan, so a stuck browser cannot loop.
            if (nudged) return;
            nudged = true;
            var x = win.scrollX || 0;
            var y = win.scrollY || 0;
            win.scrollTo(x, y > 0 ? y - 1 : 1);
            win.scrollTo(x, y);
        }

        function pass(settled) {
            var state = measure(win);
            apply(state);
            if (settled) {
                releaseStrayPan(state);
                state = measure(win);
                apply(state);
            }
            listeners.slice().forEach(function (listener) {
                try { listener(state); } catch (err) { win.console.error('[ViewportFrame] listener failed', err); }
            });
            return state;
        }

        /** Measure now and again while the system animation settles. */
        function refresh() {
            timers.forEach(function (id) { win.clearTimeout(id); });
            timers = SETTLE_MS.map(function (ms) {
                return win.setTimeout(function () { pass(true); }, ms);
            });
            if (!frame) {
                frame = win.requestAnimationFrame(function () {
                    frame = 0;
                    pass(false);
                });
            }
            return pass(false);
        }

        /** Call right before asking for the microphone: closes the keyboard in a controlled way. */
        function captureStarting() {
            var active = doc.activeElement;
            if (active && active.matches && active.matches('textarea, input, [contenteditable="true"]')) active.blur();
            return refresh();
        }

        /** Subscribe to every pass. Returns an unsubscribe function. */
        function onChange(listener) {
            listeners.push(listener);
            return function () {
                listeners = listeners.filter(function (item) { return item !== listener; });
            };
        }

        var passive = { passive: true };
        ['resize', 'orientationchange', 'pageshow', 'focus'].forEach(function (type) {
            win.addEventListener(type, refresh, passive);
        });
        ['visibilitychange', 'focusin', 'focusout'].forEach(function (type) {
            doc.addEventListener(type, refresh, passive);
        });
        if (win.visualViewport) {
            win.visualViewport.addEventListener('resize', refresh, passive);
            win.visualViewport.addEventListener('scroll', refresh, passive);
        }
        refresh();

        return {
            refresh: refresh,
            captureStarting: captureStarting,
            captureEnded: refresh,
            onChange: onChange,
            measure: function () { return measure(win); }
        };
    }

    return { create: create, measure: measure };
}));
