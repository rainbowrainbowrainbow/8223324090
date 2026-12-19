/*
 * ChatPopups - keeps every chat pop-up (reactions, message actions, menus, pickers)
 * inside the area where it can really be seen.
 *
 * A pop-up is positioned by CSS next to its button. Near an edge it used to run under
 * the chat list, the header or off the phone screen. keepInView() measures it against the
 * visible viewport and every ancestor that clips it, then:
 *   1. flips it to the other side of `flip` (an element) when there is room there,
 *   2. with `shrink`, makes it shorter and scrollable instead of covering its button,
 *   3. narrows it when it is wider than the screen, then moves it by the missing pixels,
 *   4. slides it left of `avoid` (a floating button) when the two would overlap.
 * The move uses the CSS `translate` property, so open animations on `transform` still work.
 */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatPopups = api;
}(typeof self !== 'undefined' ? self : this, function (root) {
    'use strict';

    var GAP = 8;
    var MIN_SHRUNK_HEIGHT = 120;
    var tracked = new Map();

    /**
     * Pure geometry. Rects are {left, top, right, bottom} in viewport pixels.
     * Returns {dx, dy, maxHeight, maxWidth}; a maximum is null when that size may stay as it is.
     */
    function fit(rect, bounds, opts) {
        opts = opts || {};
        var height = rect.bottom - rect.top;
        var width = rect.right - rect.left;
        var room = bounds.bottom - bounds.top;
        var top = rect.top;
        var maxHeight = null;
        var maxWidth = null;

        if (opts.flip && top < bounds.top && opts.flip.bottom + GAP + height <= bounds.bottom) {
            top = opts.flip.bottom + GAP;
        } else if (opts.flip && top + height > bounds.bottom && opts.flip.top - GAP - height >= bounds.top) {
            top = opts.flip.top - GAP - height;
        }

        if (opts.shrink && !(top < bounds.top && top + height > bounds.bottom)) {
            var cut = Math.max(0, bounds.top - top) + Math.max(0, top + height - bounds.bottom);
            if (cut > 0 && height - cut >= MIN_SHRUNK_HEIGHT) {
                maxHeight = Math.floor(height - cut);
                top = Math.max(top, bounds.top);
                height = maxHeight;
            }
        }
        if (height > room) {
            maxHeight = Math.max(0, Math.floor(room));
            height = maxHeight;
        }

        if (width > bounds.right - bounds.left) {
            maxWidth = Math.max(0, Math.floor(bounds.right - bounds.left));
            width = maxWidth;
        }

        // The left and top edges win when the pop-up cannot fit at all.
        var left = Math.max(bounds.left, Math.min(rect.left, bounds.right - width));
        top = Math.max(bounds.top, Math.min(top, bounds.bottom - height));
        var dy = top - rect.top;
        var avoid = opts.avoid;
        // Hover buttons follow a scrolled-off message only a little, or they would cover what is inside it.
        if (typeof opts.maxDrop === 'number') dy = Math.min(dy, opts.maxDrop);
        if (avoid && left < avoid.right + GAP && left + width > avoid.left - GAP &&
            rect.top + dy < avoid.bottom && rect.top + dy + height > avoid.top &&
            avoid.left - GAP - width >= bounds.left) {
            left = avoid.left - GAP - width;
        }
        return { dx: Math.round(left - rect.left), dy: dy, maxHeight: maxHeight, maxWidth: maxWidth };
    }

    function visibleBounds(el, gap) {
        var vv = root.visualViewport;
        var doc = document.documentElement;
        var box = vv
            ? { left: vv.offsetLeft, top: vv.offsetTop, right: vv.offsetLeft + vv.width, bottom: vv.offsetTop + vv.height }
            : { left: 0, top: 0, right: doc.clientWidth, bottom: doc.clientHeight };
        box.right = Math.min(box.right, box.left + doc.clientWidth);
        // A fixed pop-up is clipped by the screen only; an absolute one also by its containing blocks.
        var node = root.getComputedStyle(el).position === 'fixed' ? null : el.offsetParent;
        for (; node && node !== document.body && node !== doc; node = node.parentElement) {
            var style = root.getComputedStyle(node);
            var clipsX = style.overflowX !== 'visible';
            var clipsY = style.overflowY !== 'visible';
            if (clipsX || clipsY) {
                var r = node.getBoundingClientRect();
                if (clipsX) {
                    box.left = Math.max(box.left, r.left + node.clientLeft);
                    box.right = Math.min(box.right, r.left + node.clientLeft + node.clientWidth);
                }
                if (clipsY) {
                    box.top = Math.max(box.top, r.top + node.clientTop);
                    box.bottom = Math.min(box.bottom, r.top + node.clientTop + node.clientHeight);
                }
            }
            if (style.position === 'fixed') break;
        }
        return { left: box.left + gap, top: box.top + GAP, right: box.right - gap, bottom: box.bottom - GAP };
    }

    function measure(el) {
        // An opening animation scales the box, so measure the final frame.
        var running = typeof el.getAnimations === 'function' && el.getAnimations().length > 0;
        if (running) el.style.animation = 'none';
        var rect = el.getBoundingClientRect();
        if (running) el.style.animation = '';
        return rect;
    }

    function keepInView(el, opts) {
        if (!el || typeof el.getBoundingClientRect !== 'function') return;
        opts = opts || {};
        var scrolled = el.scrollTop;
        el.style.translate = '';
        el.style.maxHeight = '';
        el.style.maxWidth = '';
        el.style.minWidth = '';
        if (opts.scroll !== false) el.style.overflowY = '';
        if (!el.getClientRects().length) { tracked.delete(el); return; }
        var rect = measure(el);
        // `docked` panels span the whole chat, so they may touch its side edges.
        var gap = opts.docked ? 0 : GAP;
        var flip = opts.flip ? opts.flip.getBoundingClientRect() : null;
        // A hidden floating button has no box to avoid.
        var avoid = opts.avoid && opts.avoid.getClientRects().length ? opts.avoid.getBoundingClientRect() : null;
        var move = fit(rect, visibleBounds(el, gap), { flip: flip, shrink: opts.shrink, maxDrop: opts.maxDrop, avoid: avoid });
        if (move.maxWidth !== null) {
            // Narrower means taller: size the width first, then look at the height again.
            el.style.boxSizing = 'border-box';
            el.style.minWidth = '0';
            el.style.maxWidth = move.maxWidth + 'px';
            move = fit(measure(el), visibleBounds(el, gap), { flip: flip, shrink: opts.shrink, avoid: avoid });
        }
        if (move.maxHeight !== null) {
            el.style.boxSizing = 'border-box';
            el.style.maxHeight = move.maxHeight + 'px';
            if (opts.scroll !== false) el.style.overflowY = 'auto';
            // Content decides where a shorter box ends up, so fit the new size again.
            move = fit(measure(el), visibleBounds(el, gap), { flip: flip, avoid: avoid });
        }
        if (move.dx || move.dy) el.style.translate = move.dx + 'px ' + move.dy + 'px';
        if (scrolled) el.scrollTop = scrolled;
        tracked.set(el, opts);
    }

    function refresh() {
        tracked.forEach(function (opts, el) {
            if (el.isConnected) keepInView(el, opts);
            else tracked.delete(el);
        });
    }

    if (root.document && typeof root.addEventListener === 'function') {
        root.addEventListener('resize', refresh);
        if (root.visualViewport) root.visualViewport.addEventListener('resize', refresh);
    }

    return { fit: fit, keepInView: keepInView };
}));
