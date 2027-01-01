/**
 * Pages of the dashboard «Пазл» on one device: what is shown, what is not sent yet, and what to do when another device
 * was faster. No DOM here: the request and the storage come from the page. Spec: docs/specs/dashboard-puzzle.md
 *
 * Every change is kept on the device at once as a draft with the revision it started from, so a lost connection or a closed
 * tab loses nothing. The server decides whether the draft may replace the saved set; this file never overwrites silently.
 */
(function exposeDashboardPagesStore(root, factory) {
    const isModule = typeof module === 'object' && module.exports;
    const api = factory(isModule ? require('./dashboard-pages-model') : root.DashboardPagesModel);
    if (isModule) module.exports = api;
    if (root) root.DashboardPagesStore = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, model => {
    'use strict';

    const ADDRESS = '/api/dashboard/pages';
    const VIEW_KEY = 'pzp_dashboard_view:';
    const PAGES_KEY = 'pzp_dashboard_pages:';
    const KNOWN = ['view', 'source', 'revision', 'savedAt', 'device', 'pages', 'template', 'cards', 'limits'];
    const { samePages } = model;

    const pick = (source, keys) => Object.fromEntries(keys.map(key => [key, source[key]]));

    // A private window or a full storage must not break the page: it only stops remembering.
    function readJson(storage, key) {
        try { return JSON.parse(storage.getItem(key)); } catch { return null; }
    }
    function writeJson(storage, key, value) {
        try { storage.setItem(key, JSON.stringify(value)); } catch {}
    }

    /** Which dashboard this person opened last on this device: known before the server answers. */
    const rememberedView = (storage, userId) => readJson(storage, VIEW_KEY + userId);

    /**
     * @param {(method, path, body, options) => Promise<{status, body}>} request status 0 or a throw means «no answer»
     * @param {() => 'phone'|'tablet'|'desktop'} device
     */
    function createDashboardPages({ request, storage, userId, business, device = () => null, onChange = () => {} }) {
        const key = `${PAGES_KEY}${userId}:${business}`;
        const kept = readJson(storage, key);
        let server = kept?.server?.pages?.length ? kept.server : null; // the last answer about the saved set
        let draft = server && kept.draft?.pages?.length ? kept.draft : null; // { pages, baseRevision }
        let status = server ? 'ready' : 'loading'; // loading | ready | refused | failed
        let fresh = false; // false: shown from the memory of this device, the server has not answered yet
        let saving = 'idle'; // idle | saving | waiting (no connection, goes by itself later) | failed
        let error = '';
        let conflict = null; // what another device has saved meanwhile
        let undoSteps = [];
        let sending = null;
        let saves = 0;

        const pages = () => (draft || server)?.pages || [];
        const getState = () => ({
            ...(server || {}), status, fresh, pages: pages(), dirty: Boolean(draft), saving, error, conflict, canUndo: undoSteps.length > 0
        });

        function changed() {
            if (server) writeJson(storage, key, { server, draft });
            // A refused account keeps the old dashboard; the next visit should open it at once.
            if (server || status === 'refused') writeJson(storage, VIEW_KEY + userId, status === 'refused' ? 'classic' : server.view);
            onChange(getState());
        }

        async function ask(...args) {
            try {
                return (await request(...args)) || { status: 0 };
            } catch {
                return { status: 0 };
            }
        }

        // --- Changes ---

        function show(next) {
            // While a save is on its way the server's set is about to change: only its answer tells what is left to send.
            draft = !sending && samePages(next, server.pages) ? null : { pages: next, baseRevision: (draft || { baseRevision: server.revision }).baseRevision };
            if (!draft) [saving, error] = ['idle', ''];
            changed();
        }

        /** `change` is a function of the model: pages => pages. */
        function edit(change) {
            const before = pages();
            const next = change(before);
            if (!server || samePages(next, before)) return false;
            undoSteps.push(before);
            show(next);
            return true;
        }

        function undo() {
            if (undoSteps.length) show(undoSteps.pop());
        }

        function finish() {
            undoSteps = [];
            return save();
        }

        function cancel() {
            if (undoSteps.length) show(undoSteps[0]);
            return finish();
        }

        // --- Agreement with the server ---

        function takeSaved(saved) {
            server = { ...server, ...pick(saved, ['revision', 'savedAt', 'device', 'pages']), source: 'saved' };
        }

        async function send(options) {
            saving = 'saving';
            changed();
            const { status: code, body } = await ask('PUT', ADDRESS, { baseRevision: draft.baseRevision, pages: draft.pages, device: device() }, options);
            saving = 'idle';
            error = '';
            if (code === 200) {
                saves += 1;
                takeSaved(body);
                // What was changed while the save was on its way stays on top of the new revision.
                draft = samePages(draft.pages, server.pages) ? null : { pages: draft.pages, baseRevision: server.revision };
            } else if (code === 409 && body?.current) {
                conflict = body.current;
            } else if (code === 409 && draft.baseRevision) {
                // Nothing is left on the server, for example the account was restored: there is nobody to disagree with.
                draft = { pages: draft.pages, baseRevision: 0 };
                await send(options);
            } else if (!code || code >= 500 || code === 429) {
                saving = 'waiting';
            } else {
                saving = 'failed';
                error = body?.error || '';
            }
        }

        /** Resolves to true when nothing is left to send. */
        async function save(options = {}) {
            while (sending) await sending;
            if (draft && !conflict) {
                sending = send(options).finally(() => { sending = null; });
                await sending;
                changed();
            }
            return !draft;
        }

        /** Asks the server for the saved set, then sends what is left. Called at the start, on return to the tab and on a new connection. */
        async function sync() {
            while (sending) await sending;
            const savesBefore = saves;
            const revisionBefore = server?.revision;
            const { status: code, body } = await ask('GET', ADDRESS);
            let replaced = false;
            if (code === 200) {
                // A save has finished while the answer was on its way: the answer may be older than what is known.
                const outdated = Boolean(sending) || savesBefore !== saves;
                server = outdated ? { ...server, ...pick(body, ['view', 'template', 'cards', 'limits']) } : pick(body, KNOWN);
                replaced = fresh && !draft && server.revision !== revisionBefore && !outdated;
                if (replaced) undoSteps = [];
                if (conflict && !outdated) conflict = pick(body, ['revision', 'savedAt', 'device', 'pages']);
                status = 'ready';
                fresh = true;
                if (draft) dropGoneCards();
            } else if (code === 403 || code === 404) {
                status = 'refused';
            } else {
                fresh = false;
                if (!server) status = 'failed';
            }
            changed();
            if (status === 'ready' && fresh) await save();
            return { replaced };
        }

        /** A card may leave the CRM while the draft waits; the server refuses a set that names it. */
        function dropGoneCards() {
            const known = new Set(server.cards.map(card => card.type));
            const cleaned = model.normalizePages(draft.pages, { isKnownCard: type => known.has(type) }).pages;
            draft = samePages(cleaned, server.pages) ? null : { ...draft, pages: cleaned };
        }

        /** The person's answer to a conflict. The other set stays among the earlier ones either way. */
        function resolve(choice) {
            if (!conflict) return Promise.resolve(true);
            const theirs = conflict;
            const mine = pages(); // what is on the screen: after a step back it may be no draft any more
            conflict = null;
            undoSteps = [];
            if (choice === 'mine' && !samePages(mine, theirs.pages)) {
                draft = { pages: mine, baseRevision: theirs.revision };
                return save();
            }
            takeSaved(theirs);
            draft = null;
            changed();
            return Promise.resolve(true);
        }

        async function setView(view) {
            const { status: code } = await ask('PUT', `${ADDRESS}/view`, { view });
            if (code !== 200 || !server) return false;
            server = { ...server, view };
            changed();
            return true;
        }

        /** Earlier sets, the newest first; null when they could not be loaded. */
        async function versions() {
            const { status: code, body } = await ask('GET', `${ADDRESS}/versions`);
            return code === 200 ? body.versions : null;
        }

        return { cancel, edit, finish, getState, resolve, save, setView, sync, undo, versions };
    }

    /**
     * The request of a signed-in page. The set belongs to a person, not to a business, so it is saved in «Усі бізнеси» too:
     * the address names one business, and js/api.js lets this address through.
     */
    const pageRequest = (business, send = (...args) => globalThis.apiFetchWithAuthRetry(...args)) => async (method, path, body, { leaving = false } = {}) => {
        const response = await send(`${path}?businessContext=${encodeURIComponent(business)}`, {
            method, keepalive: leaving, authBusinessScope: false,
            headers: { 'Content-Type': 'application/json' },
            ...(body ? { body: JSON.stringify(body) } : {})
        });
        return response ? { status: response.status, body: await response.json().catch(() => null) } : { status: 0 };
    };

    return { createDashboardPages, pageRequest, rememberedView };
}));
