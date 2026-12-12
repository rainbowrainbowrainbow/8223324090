/* Pure helpers that keep the My Day projection consistent while tasks are closed quickly
 * on slow mobile networks. No DOM, no network: unit-tested in tests/profile-projection-sync.test.js. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ProfileProjectionSync = Object.freeze(api);
}(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';

    // Remembers which tasks were closed locally and when (monotonic sequence), so a response
    // that was requested BEFORE a local mutation can be corrected instead of overwriting it.
    function createMutationLedger() {
        let seq = 0;
        const doneById = new Map();
        return {
            current() { return seq; },
            recordDone(id) {
                const key = String(id || '');
                if (!key) return seq;
                seq += 1;
                doneById.set(key, seq);
                return seq;
            },
            recordReopened(id) {
                const key = String(id || '');
                seq += 1;
                if (key) doneById.delete(key);
                return seq;
            },
            // Ids closed locally after `startSeq` (i.e. while a request was in flight).
            doneSince(startSeq) {
                const result = [];
                doneById.forEach((at, id) => { if (at > startSeq) result.push(id); });
                return result;
            },
            hasChangedSince(startSeq) { return seq > startSeq; },
            reset() { seq = 0; doneById.clear(); }
        };
    }

    // A forced refresh must never reuse an older request: its data may predate a local mutation.
    function shouldJoinInFlight(options = {}, hasInFlight = false) {
        return Boolean(hasInFlight) && options.force !== true;
    }

    // Counts completions that are between the tap and the local projection update.
    // The list is re-rendered once, when the last overlapping completion finishes, so
    // cards do not jump under the finger during a burst of taps.
    function createCompletionGate() {
        let pending = 0;
        let deferred = false;
        return {
            begin() { pending += 1; return pending; },
            // Returns true when the caller must re-render the list now.
            finish(options = {}) {
                pending = Math.max(0, pending - 1);
                if (options.rendered === false) return false;
                if (pending > 0) { deferred = true; return false; }
                deferred = false;
                return true;
            },
            // A completion failed: flush a render deferred by earlier successful ones.
            abort() {
                pending = Math.max(0, pending - 1);
                if (pending === 0 && deferred) { deferred = false; return true; }
                return false;
            },
            pending() { return pending; }
        };
    }

    return { createMutationLedger, shouldJoinInFlight, createCompletionGate };
}));
