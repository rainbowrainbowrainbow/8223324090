/* Web Push on the client: subscribe only from a user action, keep the
 * subscription tied to the signed-in user, drop it on logout, and route a
 * notification tap after checking access/state. Loaded on authenticated pages. */
(function (root, factory) {
    'use strict';
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.CrmPush = api;
}(typeof window === 'undefined' ? globalThis : window, function (global) {
    'use strict';

    const API = '/api';
    const VAPID_STORAGE_KEY = 'crm:push:vapid';
    const USER_STORAGE_KEY = 'crm:push:user';
    const REFUSED_STORAGE_KEY = 'crm:push:refused';
    const BANNER_DISMISSED_KEY = 'crm:push:banner-dismissed-at';
    const BANNER_SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;
    const CLOSED_TASK_STATUSES = ['done', 'archived', 'cancelled', 'canceled', 'closed'];
    const HINT_PAGES = ['/chat', '/profile'];

    // ---------- pure helpers (unit-tested) ----------

    function positiveId(value) {
        const raw = String(value ?? '');
        return /^[1-9]\d{0,15}$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
    }

    function isTaskClosed(task) {
        if (!task || typeof task !== 'object') return false;
        const status = String(task.status || '').toLowerCase();
        return CLOSED_TASK_STATUSES.includes(status);
    }

    function taskOpenUrl(taskId, businessContext) {
        const id = positiveId(taskId);
        if (global.TaskLinks && typeof global.TaskLinks.taskUrl === 'function') {
            return global.TaskLinks.taskUrl(id, { businessContext });
        }
        const query = new URLSearchParams({ tab: 'myday' });
        if (id) query.set('open', String(id));
        if (/^[a-z][a-z0-9_]{0,63}$/.test(businessContext || '')) query.set('businessContext', businessContext);
        return `/profile?${query}`;
    }

    function shouldOfferPushBanner({ supported, permission, dismissedAt, now, pagePath, signedIn }) {
        if (!supported || !signedIn) return false;
        if (permission !== 'default') return false;
        if (!isHintPage(pagePath)) return false;
        const dismissed = Number(dismissedAt || 0);
        return !(dismissed && now - dismissed < BANNER_SNOOZE_MS);
    }

    function isHintPage(pagePath) {
        const path = String(pagePath || '').replace(/\.html$/, '').replace(/\/$/, '');
        return HINT_PAGES.includes(path);
    }

    function urlBase64ToUint8Array(base64String) {
        const padding = '='.repeat((4 - base64String.length % 4) % 4);
        const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
        const raw = global.atob(base64);
        const out = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
        return out;
    }

    function bufferToBase64Url(buffer) {
        if (!buffer) return '';
        const bytes = new Uint8Array(buffer);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
        return global.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    /**
     * Logout: capture auth headers synchronously (storage is cleared right after
     * the event), then tell the server and drop the browser subscription.
     */
    function createLogoutUnsubscriber({ getHeaders, getSubscription, fetchImpl, storage }) {
        return function onAuthCleared() {
            let headers = null;
            try { headers = getHeaders ? getHeaders() : null; } catch (e) { headers = null; }
            return Promise.resolve()
                .then(() => getSubscription())
                .then(async (subscription) => {
                    try {
                        storage?.removeItem(VAPID_STORAGE_KEY);
                        storage?.removeItem(USER_STORAGE_KEY);
                    } catch (e) { /* storage blocked */ }
                    if (!subscription) return { unsubscribed: false };
                    const endpoint = subscription.endpoint;
                    if (headers && (headers.Authorization || headers.authorization)) {
                        try {
                            await fetchImpl(`${API}/chat/push/unsubscribe`, {
                                method: 'DELETE',
                                headers: { ...headers, 'Content-Type': 'application/json' },
                                body: JSON.stringify({ endpoint }),
                                keepalive: true
                            });
                        } catch (e) { /* the server drops a dead endpoint on the next send */ }
                    }
                    try { await subscription.unsubscribe(); } catch (e) { /* already gone */ }
                    return { unsubscribed: true, endpoint };
                })
                .catch(() => ({ unsubscribed: false }));
        };
    }

    const pure = {
        positiveId,
        isTaskClosed,
        taskOpenUrl,
        shouldOfferPushBanner,
        isHintPage,
        createLogoutUnsubscriber,
        VAPID_STORAGE_KEY,
        USER_STORAGE_KEY,
        BANNER_DISMISSED_KEY
    };

    if (typeof document === 'undefined' || typeof navigator === 'undefined') return pure;

    // ---------- browser runtime ----------

    function storageGet(key) {
        try { return global.localStorage.getItem(key); } catch (e) { return null; }
    }
    function storageSet(key, value) {
        try { global.localStorage.setItem(key, value); } catch (e) { /* storage blocked */ }
    }

    function isSupported() {
        return 'serviceWorker' in navigator && 'PushManager' in global && 'Notification' in global;
    }

    function isSignedIn() {
        return typeof global.isAuthenticatedRuntimeReady === 'function'
            ? Boolean(global.isAuthenticatedRuntimeReady())
            : Boolean(typeof global.getStoredAuthToken === 'function' && global.getStoredAuthToken());
    }

    function authHeaders(withJson) {
        if (typeof global.getAuthHeaders === 'function') return global.getAuthHeaders(withJson !== false);
        return withJson === false ? {} : { 'Content-Type': 'application/json' };
    }

    function currentUserId() {
        const user = global.AppState && global.AppState.currentUser;
        return user && (user.id || user.userId) ? String(user.id || user.userId) : '';
    }

    function notify(message, type) {
        if (typeof global.showNotification === 'function') global.showNotification(message, type || 'info');
    }

    async function apiJson(method, path, body) {
        const res = await fetch(`${API}${path}`, {
            method,
            headers: authHeaders(body !== undefined),
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
        return res.json();
    }

    const WORKER_WAIT_MS = 10000;
    const CHAT_BUSINESS_CONTEXT = 'event_genix';

    async function registration() {
        if (!('serviceWorker' in navigator)) return null;
        // "ready" never settles when the worker failed to register, so do not wait for ever.
        let timer;
        const giveUp = new Promise((resolve) => { timer = setTimeout(() => resolve(null), WORKER_WAIT_MS); });
        return Promise.race([navigator.serviceWorker.ready, giveUp]).finally(() => clearTimeout(timer));
    }

    /** renew: the push service refused the current subscription, so saving it again would not help. */
    async function subscribe({ fromUserAction, renew } = {}) {
        if (!isSupported() || !isSignedIn()) return false;
        if (Notification.permission === 'denied') return false;
        if (Notification.permission !== 'granted') {
            if (!fromUserAction) return false;
            const permission = await Notification.requestPermission();
            if (permission !== 'granted') return false;
        }
        const reg = await registration();
        if (!reg) return false;
        const { publicKey } = await apiJson('GET', '/chat/push/vapid-key');
        if (!publicKey) return false;

        const createSubscription = () => reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(publicKey)
        });
        const save = (current) => {
            const { endpoint, keys } = current.toJSON();
            return apiJson('POST', '/chat/push/subscribe', { endpoint, keys });
        };

        let subscription = await reg.pushManager.getSubscription();
        const userId = currentUserId();
        const keyChanged = subscription
            && bufferToBase64Url(subscription.options && subscription.options.applicationServerKey) !== publicKey;
        const userChanged = subscription && storageGet(USER_STORAGE_KEY) && userId
            && storageGet(USER_STORAGE_KEY) !== userId;
        if (subscription && (renew || keyChanged || userChanged)) {
            // A new endpoint makes the old server row dead, so a previous user stops getting this device's pushes.
            await subscription.unsubscribe().catch(() => {});
            subscription = null;
        }
        const reused = Boolean(subscription);
        if (!subscription) subscription = await createSubscription();
        try {
            await save(subscription);
        } catch (err) {
            // The server no longer takes this old address: get a fresh one, once. The mark stops a
            // browser whose addresses are never accepted from re-subscribing on every page.
            if (err.status !== 400 || !reused || (!fromUserAction && storageGet(REFUSED_STORAGE_KEY))) throw err;
            storageSet(REFUSED_STORAGE_KEY, '1');
            await subscription.unsubscribe().catch(() => {});
            await save(await createSubscription());
        }
        try { global.localStorage.removeItem(REFUSED_STORAGE_KEY); } catch (e) { /* storage blocked */ }
        storageSet(VAPID_STORAGE_KEY, publicKey);
        if (userId) storageSet(USER_STORAGE_KEY, userId);
        return true;
    }

    async function enable({ renew } = {}) {
        try {
            const ok = await subscribe({ fromUserAction: true, renew: renew === true });
            if (ok) notify('Сповіщення увімкнено', 'success');
            else if ('Notification' in global && Notification.permission === 'denied') {
                notify('Сповіщення заборонені в налаштуваннях браузера', 'error');
            }
            return ok;
        } catch (err) {
            notify('Не вдалося увімкнути сповіщення', 'error');
            return false;
        }
    }

    /** Chat works only in the main business; the server refuses its push key anywhere else. */
    function otherBusinessIsOpen() {
        const active = global.CrmBusinessContext?.scope?.()?.activeContext;
        return Boolean(active) && active !== CHAT_BUSINESS_CONTEXT;
    }

    function syncIfGranted() {
        if (!isSupported() || Notification.permission !== 'granted') return Promise.resolve(false);
        if (otherBusinessIsOpen()) return Promise.resolve(false);
        return subscribe({ fromUserAction: false }).catch(() => false);
    }

    // ---------- self-check (js/push-check.js) ----------

    function isStandalone() {
        try {
            if (global.matchMedia('(display-mode: standalone)').matches) return true;
        } catch (e) { /* old browser */ }
        return Boolean(navigator.standalone);
    }

    async function ownSubscription() {
        // Not serviceWorker.ready: it never settles when the worker failed to register.
        const reg = await navigator.serviceWorker.getRegistration();
        return reg && reg.pushManager ? reg.pushManager.getSubscription() : null;
    }

    /** Facts about push on this device. Throws when the server cannot be asked. */
    async function deviceModel() {
        try {
            const hints = await navigator.userAgentData.getHighEntropyValues(['model']);
            return String(hints.model || '');
        } catch (e) {
            return ''; // Firefox, Samsung Internet and old browsers do not name the phone this way.
        }
    }

    async function checkDevice() {
        const facts = {
            android: /Android/i.test(navigator.userAgent),
            userAgent: navigator.userAgent,
            model: await deviceModel(),
            supported: isSupported(),
            standalone: isStandalone(),
            ios: /iPhone|iPad|iPod/i.test(navigator.userAgent)
                || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
            host: global.location.host,
            permission: 'Notification' in global ? Notification.permission : 'unsupported',
            serverReady: false,
            subscribed: false,
            keyMatches: false,
            saved: false
        };
        const subscription = facts.supported ? await ownSubscription() : null;
        const server = await apiJson('POST', '/chat/push/check', { endpoint: subscription ? subscription.endpoint : '' });
        facts.serverReady = server.ready === true;
        if (subscription) {
            facts.subscribed = true;
            facts.saved = server.saved === true;
            facts.keyMatches = Boolean(server.publicKey)
                && bufferToBase64Url(subscription.options && subscription.options.applicationServerKey) === server.publicKey;
        }
        return facts;
    }

    /** Test push to this device only: { accepted } or { accepted: false, step }. */
    async function sendTest() {
        const subscription = await ownSubscription();
        if (!subscription) return { accepted: false, step: 'not_saved' };
        const res = await fetch(`${API}/chat/push/test`, {
            method: 'POST',
            headers: authHeaders(true),
            body: JSON.stringify({ endpoint: subscription.endpoint })
        });
        if (!res.ok && res.status !== 429) throw new Error(`HTTP ${res.status}`);
        return res.json();
    }

    // ---------- hint slot (shared with js/install-hint.js) ----------

    function hintSlot() {
        let slot = document.getElementById('pwaHintSlot');
        if (!slot) {
            slot = document.createElement('div');
            slot.id = 'pwaHintSlot';
            slot.className = 'pwa-hint-slot';
            document.body.appendChild(slot);
        }
        return slot;
    }

    function showHint({ id, text, actionLabel, onAction, onDismiss }) {
        if (!document.body) return null;
        const slot = hintSlot();
        if (slot.firstElementChild) return null;
        const card = document.createElement('div');
        card.className = 'pwa-hint';
        card.dataset.hint = id;
        card.setAttribute('role', 'status');
        const message = document.createElement('p');
        message.className = 'pwa-hint__text';
        message.textContent = text;
        const actions = document.createElement('div');
        actions.className = 'pwa-hint__actions';
        const close = () => card.remove();
        if (actionLabel) {
            const primary = document.createElement('button');
            primary.type = 'button';
            primary.className = 'pwa-hint__btn pwa-hint__btn--primary';
            primary.textContent = actionLabel;
            primary.addEventListener('click', () => { close(); onAction && onAction(); });
            actions.appendChild(primary);
        }
        const later = document.createElement('button');
        later.type = 'button';
        later.className = 'pwa-hint__btn';
        later.textContent = actionLabel ? 'Не зараз' : 'Зрозуміло';
        later.addEventListener('click', () => { close(); onDismiss && onDismiss(); });
        actions.appendChild(later);
        card.append(message, actions);
        slot.appendChild(card);
        return card;
    }

    function maybeShowPushBanner() {
        const offer = shouldOfferPushBanner({
            supported: isSupported(),
            permission: 'Notification' in global ? Notification.permission : 'unsupported',
            dismissedAt: storageGet(BANNER_DISMISSED_KEY),
            now: Date.now(),
            pagePath: global.location.pathname,
            signedIn: isSignedIn()
        });
        if (!offer) return;
        showHint({
            id: 'push',
            text: 'Увімкніть сповіщення, щоб не пропускати повідомлення і нові задачі.',
            actionLabel: 'Увімкнути',
            onAction: () => { void enable(); },
            onDismiss: () => storageSet(BANNER_DISMISSED_KEY, String(Date.now()))
        });
    }

    // ---------- notification tap ----------

    async function openTaskFromPush(taskId, businessContext) {
        const id = positiveId(taskId);
        if (!id) return;
        let response = null;
        try {
            // Ask in the business of the notification, which may differ from the one open on the page.
            const query = businessContext ? `?businessContext=${encodeURIComponent(businessContext)}` : '';
            response = await fetch(`${API}/tasks/${id}${query}`, { headers: authHeaders(false) });
        } catch (e) {
            response = null;
        }
        if (response && (response.status === 403 || response.status === 404)) {
            notify('Ця задача недоступна: її видалено або у вас немає до неї доступу', 'error');
            return;
        }
        if (response && response.ok) {
            let task = null;
            try { task = await response.json(); } catch (e) { task = null; }
            if (isTaskClosed(task)) {
                notify('Вже виконано', 'success');
                return;
            }
        }
        // Open, or the check itself failed: the task page shows the task or its own error state.
        global.location.assign(taskOpenUrl(id, businessContext));
    }

    function handlePushTarget(target, delivery) {
        if (!target || typeof target !== 'object') return;
        if (target.kind === 'chat') {
            const channelId = positiveId(target.channelId);
            if (otherBusinessIsOpen()) return;
            const unhandled = global.dispatchEvent(new CustomEvent('crm:push-open-chat', { cancelable: true, detail: { channelId, delivery } }));
            if (!unhandled || delivery) return;
            // During bootstrap the chat reads its initial target from the URL after loading
            // the authorized list. Replacing the document here loses the next worker message.
            if (channelId && /^\/chat(?:\.html)?\/?$/.test(global.location.pathname)) {
                const url = new URL(global.location.href);
                url.searchParams.set('channelId', String(channelId));
                for (const key of ['messageId', 'seq', 'threadRootId']) url.searchParams.delete(key);
                global.history.replaceState(global.history.state, '', url.pathname + url.search + url.hash);
                return;
            }
            // Elsewhere (My Day) go to the chat.
            global.location.assign(channelId ? `/chat?channelId=${channelId}` : '/chat');
            return;
        }
        if (target.kind === 'task') void openTaskFromPush(target.taskId, target.businessContext);
    }

    function consumePushTaskParam() {
        let params;
        try { params = new URLSearchParams(global.location.search || ''); } catch (e) { return; }
        const taskId = positiveId(params.get('pushTask'));
        if (!params.has('pushTask')) return;
        const businessContext = params.get('businessContext');
        params.delete('pushTask');
        const query = params.toString();
        try {
            global.history.replaceState(global.history.state, '', `${global.location.pathname}${query ? `?${query}` : ''}${global.location.hash}`);
        } catch (e) { /* ignore */ }
        if (taskId) void openTaskFromPush(taskId, businessContext);
    }

    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.addEventListener('message', (event) => {
            if (event.data && event.data.type === 'crm:push-open') handlePushTarget(event.data.target, event.data.delivery);
        });
    }

    global.addEventListener('crm:auth-cleared', createLogoutUnsubscriber({
        getHeaders: () => authHeaders(true),
        getSubscription: async () => {
            if (!('serviceWorker' in navigator)) return null;
            const reg = await navigator.serviceWorker.getRegistration();
            return reg && reg.pushManager ? reg.pushManager.getSubscription() : null;
        },
        fetchImpl: (...args) => fetch(...args),
        storage: global.localStorage
    }));

    function onRuntimeReady() {
        void syncIfGranted();
        consumePushTaskParam();
        setTimeout(maybeShowPushBanner, 1500);
    }

    if (isSignedIn()) onRuntimeReady();
    else global.addEventListener('crm:authenticated-runtime-ready', onRuntimeReady, { once: true });

    return Object.freeze({
        ...pure, isSupported, enable, syncIfGranted, showHint, handlePushTarget, checkDevice, sendTest,
        getAdminStatus: () => apiJson('GET', '/chat/push/status')
    });
}));
