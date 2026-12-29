/* Panels, menus and windows of the chat as one stack: Escape and the phone's Back
 * button close the one opened last, and only that one.
 * While something is open the browser history holds one spare entry, so Back lands on it
 * instead of leaving the page. With nothing open there is no spare entry and Back leaves
 * as usual. The code that opens and closes panels does not have to know about this. */
(function (root, factory) {
    'use strict';
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatLayers = api;
}(typeof window === 'undefined' ? globalThis : window, function () {
    'use strict';

    const MARK = 'chatLayer';

    /**
     * @param {object} options
     * @param {Window} options.window
     * @param {Array<{name: string, isOpen: () => boolean, close: () => void}>} options.layers
     *   Lowest first: the order only matters for layers noticed at the same moment.
     */
    function create({ window: win, layers }) {
        const history = win.history;
        let order = [];
        let leaving = false;
        // A reload keeps the spare entry of the page before it.
        let armed = Boolean(history.state && history.state[MARK]);
        let disarming = false;
        // A layer that refuses to close must not keep the person on the page.
        let refused = null;

        function refresh() {
            const open = layers.filter((layer) => layer.isOpen());
            order = order.filter((layer) => open.includes(layer));
            open.forEach((layer) => { if (!order.includes(layer)) order.push(layer); });
            if (refused && !order.includes(refused)) refused = null;
            return order[order.length - 1] || null;
        }

        function sync() {
            const top = refresh();
            if (leaving || disarming) return;
            if (top && !armed && top !== refused) {
                armed = true;
                history.pushState({ ...(history.state || {}), [MARK]: true }, '', win.location.href);
            } else if (!top && armed) {
                disarming = true;
                history.back();
            }
        }

        function closeTop() {
            const top = refresh();
            if (!top) return false;
            top.close();
            if (refresh() === top) refused = top;
            sync();
            return true;
        }

        win.addEventListener('popstate', () => {
            const ours = armed;
            armed = false;
            if (disarming) {
                disarming = false;
                sync();
            } else if (ours) {
                closeTop();
            }
        });

        // history.back() during a move to another page would cancel that move. A download or
        // a declined "leave the page?" also fires beforeunload, so the next touch or key,
        // which proves the page is still here, lifts the mark.
        const staying = () => { if (leaving) { leaving = false; sync(); } };
        win.addEventListener('beforeunload', () => { leaving = true; });
        win.addEventListener('pageshow', staying);
        win.addEventListener('pointerdown', staying, true);
        win.addEventListener('keydown', staying, true);

        const openNames = () => layers.filter((layer) => layer.isOpen()).map((layer) => layer.name);

        return Object.freeze({ sync, closeTop, openNames });
    }

    return Object.freeze({ create });
}));
