/*
 * ChatDoubleTap - two quick taps on one message put a like.
 *
 * Touch only: a double click of a mouse keeps selecting a word. A tap is one finger that neither
 * moved nor stayed. The second tap counts by its place, not by what lies there: the message buttons
 * may have appeared under the finger meanwhile. Its click is cancelled so that they are not pressed.
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatDoubleTap = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var GAP_MS = 300;
    var HOLD_MS = 300;
    var MOVE_PX = 10;
    var NEAR_PX = 24;
    // These have their own answer to a tap. A tap on them never starts a like.
    var OWN_TAP = 'a,button,input,label,textarea,img,video,audio,summary,.chat-avatar,.chat-bubble-username,' +
        '.chat-voice-player,.chat-poll,.chat-emoji-picker,.chat-msg-actions,[data-chat-media-gif]';

    function near(a, b, px) { return Math.abs(a.x - b.x) <= px && Math.abs(a.y - b.y) <= px; }

    /** `messageAt(target)` gives the message under a finger; `onDouble(message)` is called once per pair. */
    function watch(container, messageAt, onDouble) {
        var last = null;
        var now = null;

        function point(e) {
            var touch = e.changedTouches && e.changedTouches[0];
            return touch ? { x: touch.clientX, y: touch.clientY, at: e.timeStamp } : null;
        }
        function forget() { last = now = null; }

        container.addEventListener('touchstart', function (e) {
            now = null;
            if (e.touches.length !== 1) return forget();
            var place = point(e);
            var message = messageAt(e.target);
            var second = Boolean(last && message === last.message && place.at - last.at <= GAP_MS && near(place, last, NEAR_PX));
            if (!second) last = null;
            if (!message || (!second && e.target.closest(OWN_TAP))) return;
            now = { x: place.x, y: place.y, at: place.at, message: message, second: second };
        }, { passive: true });

        container.addEventListener('touchend', function (e) {
            var tap = now;
            now = null;
            var place = point(e);
            if (!tap || !place || e.touches.length || e.defaultPrevented ||
                place.at - tap.at > HOLD_MS || !near(place, tap, MOVE_PX)) return forget();
            if (!tap.second) {
                last = { x: place.x, y: place.y, at: place.at, message: tap.message };
                return;
            }
            last = null;
            if (e.cancelable) e.preventDefault();
            onDouble(tap.message);
        }, { passive: false });

        container.addEventListener('touchcancel', forget, { passive: true });
    }

    return { watch: watch, GAP_MS: GAP_MS };
}));
