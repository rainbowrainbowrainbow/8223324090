/**
 * js/dashboard-widgets/data.js — widget data layer shared by every widget surface (D-36).
 *
 * One request per widget type and request context: concurrent loads share the pending request (dedupe),
 * successful payloads stay fresh for TTL_MS, and every key includes user, effective role, auth session
 * generation, business scope and an invalidation version, so a context change never shows foreign data.
 *
 * - `loadWidget(type, { force })` loads data without touching the DOM (for headless consumers).
 * - `renderData(type, container, data, options)` draws a payload with the shared state handling
 *   (unavailable sources, stale banner, refresh time) through `DashboardWidgets.registry.render`.
 * - `stateMarkup(type, state, options)` draws loading / error / denied / unavailable / stale states.
 */
(function initDashboardWidgetData(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const util = () => DW.util;

    const TTL_MS = 90 * 1000;
    const TEAM_ONLINE_HISTORY_KEY = 'pzp_team_online_history';

    // Shared state. The objects are never replaced, so callers may keep references to them.
    const data = {};
    const meta = {};
    const requests = new Map();
    const contextKeys = new Map();
    const invalidations = new Map();

    function isTeamOnlineHistoryEnabled() {
        return global.localStorage.getItem(TEAM_ONLINE_HISTORY_KEY) === '1';
    }

    function setTeamOnlineHistory(enabled) {
        if (enabled) global.localStorage.setItem(TEAM_ONLINE_HISTORY_KEY, '1');
        else global.localStorage.removeItem(TEAM_ONLINE_HISTORY_KEY);
    }

    function buildUrl(type) {
        const source = DW.registry.source?.(type);
        if (source) return util().scopedApiUrl(String(source.path() || ''));
        const url = new URL(`/api/dashboard/widgets/${type}`, global.location.origin);
        if (type === 'team_online') {
            url.searchParams.set('scope', isTeamOnlineHistoryEnabled() ? 'history' : 'online');
            url.searchParams.set('limit', isTeamOnlineHistoryEnabled() ? '80' : '30');
        }
        const path = url.pathname + url.search;
        return util().scopedApiUrl(path);
    }

    function invalidationVersion(type) {
        return Number(invalidations.get(type) || 0);
    }

    function bumpInvalidation(type) {
        invalidations.set(type, invalidationVersion(type) + 1);
    }

    function requestContext(type) {
        const user = global.AppState?.currentUser || {};
        let sessionGeneration = '';
        try {
            sessionGeneration = global.localStorage.getItem('pzp_auth_session_generation') || '';
        } catch {}
        const url = buildUrl(type);
        return {
            url,
            invalidationVersion: invalidationVersion(type),
            key: JSON.stringify({
                type,
                url,
                user: String(user.id ?? user.userId ?? user.username ?? ''),
                role: DW.access.effectiveRole(),
                sessionGeneration,
                business: util().businessScopeKey(),
                invalidationVersion: invalidationVersion(type)
            })
        };
    }

    // An address of one business refuses everybody else with the code of a missing right, so there the open business decides.
    function isElsewhere(onlyBusiness) {
        const { mode, activeContext } = util().businessScopeKey();
        return Boolean(onlyBusiness && activeContext && (activeContext !== onlyBusiness || mode !== 'single'));
    }

    // «No right» and «this business does not keep such data» are different answers (D-04).
    async function refusalState(response) {
        let code = '';
        try {
            code = String((await response.json())?.code || '');
        } catch {}
        return /_not_migrated$|^business_module_/.test(code) ? 'unavailable' : 'denied';
    }

    function request(type, context = requestContext(type)) {
        const pending = requests.get(context.key);
        if (pending) return pending;
        const source = DW.registry.source?.(type);
        if (isElsewhere(source?.business)) return Promise.resolve({ ok: false, status: 403, refusal: 'unavailable', result: null, requestKey: context.key });
        const headers = { 'Authorization': 'Bearer ' + global.localStorage.getItem('pzp_token') };
        const transport = type === 'funnel'
            ? global.fetch(util().scopedApiUrl('/api/dashboard/widgets/funnel'), { headers })
            : global.fetch(context.url, { headers });
        const pendingRequest = transport.then(async response => {
            const refusal = response.status === 403 ? await refusalState(response) : null;
            let result = response.ok ? await response.json().catch(() => ({ success: false, error: 'Invalid JSON' })) : null;
            // Source widgets read another API as is; wrap its answer in the widget envelope.
            if (source && result && result.success !== false) {
                try {
                    result = { success: true, data: source.parse(result) || {} };
                } catch (err) {
                    result = { success: false, error: err?.message || 'Невідомий формат відповіді' };
                }
            }
            return { ok: response.ok, status: response.status, refusal, result, requestKey: context.key };
        }).finally(() => {
            if (requests.get(context.key) === pendingRequest) {
                requests.delete(context.key);
            }
        });
        requests.set(context.key, pendingRequest);
        return pendingRequest;
    }

    function hasCurrent(type, requestKey) {
        return contextKeys.get(type) === requestKey
            && Object.prototype.hasOwnProperty.call(data, type);
    }

    function isFresh(type, requestKey = requestContext(type).key) {
        if (!hasCurrent(type, requestKey) || meta[type]?.error) return false;
        const fetchedAt = Number(meta[type]?.fetchedAt || 0);
        return fetchedAt > 0 && (Date.now() - fetchedAt) <= TTL_MS;
    }

    function isCurrentRequest(type, requestKey) {
        return requestContext(type).key === requestKey;
    }

    function hasData(type) {
        return Object.prototype.hasOwnProperty.call(data, type);
    }

    function storeSuccess(type, payload, requestKey) {
        data[type] = payload || {};
        contextKeys.set(type, requestKey);
        meta[type] = { fetchedAt: Date.now(), error: null };
        return meta[type];
    }

    function storeFailure(type, message, options = {}) {
        if (options.denied) {
            delete data[type];
            contextKeys.delete(type);
        }
        const hasLastData = hasData(type);
        meta[type] = {
            ...(meta[type] || {}),
            error: message,
            failedAt: Date.now()
        };
        if (!hasLastData) contextKeys.delete(type);
        return { hasLastData };
    }

    function markError(type, message) {
        meta[type] = {
            ...(meta[type] || {}),
            error: message || 'Не вдалося отримати дані.',
            failedAt: Date.now()
        };
    }

    function clear(type) {
        delete data[type];
        delete meta[type];
        contextKeys.delete(type);
    }

    function invalidate(types) {
        const list = types === 'all'
            ? [...new Set([...DW.registry.types(), ...Object.keys(data)])]
            : (Array.isArray(types) ? types : [types]);
        list.filter(Boolean).forEach(type => {
            bumpInvalidation(type);
            clear(type);
        });
    }

    /**
     * Headless load: fetches (or reuses) the payload of one widget without rendering.
     * Resolves to { skipped } | { cached, data } | { stale } | { denied, state } | { error } | { success, data }.
     * `state` of a refusal is 'denied' (no right) or 'unavailable' (this business does not keep such data).
     */
    async function loadWidget(type, options = {}) {
        if (!type || !DW.registry.isKnown(type) || !DW.registry.isAvailable(type)) return { skipped: true };
        if (options.force === true) bumpInvalidation(type);
        const context = requestContext(type);
        if (options.force !== true && isFresh(type, context.key)) return { cached: true, data: data[type] };
        try {
            const response = await request(type, context);
            if (!isCurrentRequest(type, response.requestKey)) return { stale: true };
            if (response.status === 403 || response.status === 401) {
                storeFailure(type, 'Джерело недоступне з поточними правами', { denied: true });
                return { denied: true, state: response.refusal || 'denied' };
            }
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const result = response.result || {};
            if (result.success === false) throw new Error(result.error || 'API повернув помилку джерела');
            storeSuccess(type, result.data || {}, response.requestKey);
            return { success: true, data: data[type] };
        } catch (err) {
            if (!isCurrentRequest(type, context.key)) return { stale: true };
            const message = err?.message || 'Не вдалося отримати дані.';
            markError(type, message);
            return { error: message };
        }
    }

    // ── Shared state rendering ─────────────────────────────────────────────

    function formatRefreshTime(timestamp) {
        if (!timestamp) return '';
        try {
            return new Date(timestamp).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
        } catch {
            return '';
        }
    }

    function appendRefreshMeta(type, container, options = {}) {
        const timestamp = options.fetchedAt || meta[type]?.fetchedAt || null;
        const time = formatRefreshTime(timestamp);
        // Freshness is shown only when the data is stale (D-26); fresh data needs no timestamp.
        if (!options.stale || !time || !container) return;
        const staleText = options.stale ? ' · показано останні успішні дані' : '';
        container.insertAdjacentHTML('beforeend', `<div class="widget-refresh-meta">Оновлено ${util().escapeHtml(time)}${staleText}</div>`);
    }

    // Retry helps only when the next request can succeed: not for missing rights or a source
    // that this business does not have (D-04). States are polite status messages, not alerts (D-25).
    const RETRYABLE_STATES = new Set(['error', 'stale']);

    function stateMarkup(type, state, options = {}) {
        const { escapeHtml, escapeJsString, icon } = util();
        const safeType = escapeJsString(type);
        const actions = options.actions || 'DashboardPage';
        const labels = {
            loading: ['Завантаження…', 'Отримую актуальні дані.', 'clock'],
            error: ['Не вдалося оновити', 'Повторіть оновлення, щоб отримати актуальні показники.', 'alert'],
            denied: ['Недоступно для ролі', 'Цей віджет не відкривається з поточними правами.', 'info'],
            unavailable: ['Недоступно в цьому бізнесі', 'Цей бізнес ще не веде ці дані в CRM.', 'info'],
            stale: ['Дані можуть бути застарілими', 'Показано останній успішний результат.', 'clock']
        };
        const [title, fallback, iconName] = labels[state] || labels.error;
        const retry = RETRYABLE_STATES.has(state) || (!labels[state] && state !== 'loading')
            ? `<button type="button" class="dashboard-btn widget-retry-btn" onclick="${actions}.refreshWidget('${safeType}')">Спробувати ще</button>`
            : '';
        const compactClass = options.compact ? ' is-compact' : '';
        return `
            <div class="widget-state widget-state-${escapeHtml(state)}${compactClass}" role="status">
                <span class="widget-state-icon">${icon(iconName)}</span>
                <strong>${escapeHtml(options.title || title)}</strong>
                <span>${escapeHtml(options.message || fallback)}</span>
                ${retry}
            </div>
        `;
    }

    // Source states: 'ready'/'ok' = loaded, 'not_in_business' = this business has no such data (neutral),
    // anything else = the source failed.
    function sourceAvailability(payload) {
        // A source the server reports with a *_not_migrated warning is not kept in this business: neutral (D-04).
        const notMigrated = new Set((payload?.meta?.warnings || [])
            .filter(warning => /_not_migrated$/.test(String(warning?.code || '')))
            .map(warning => warning.source));
        const sourceStates = payload?.meta?.sourceStates || {};
        const entries = Object.entries(sourceStates)
            .map(([source, state]) => [source, notMigrated.has(source) ? 'not_in_business' : state]);
        const failed = entries.filter(([, state]) => !['ready', 'ok', 'not_in_business', 'not_applicable'].includes(state));
        const notInBusiness = entries.filter(([, state]) => state === 'not_in_business');
        const availability = String(payload?.meta?.availability || '');
        const wholeNotInBusiness = availability === 'not_in_business'
            || (entries.length > 0 && notInBusiness.length === entries.length);
        return {
            failed,
            notInBusiness,
            wholeNotInBusiness,
            partialNotInBusiness: !wholeNotInBusiness && (availability === 'partial_not_in_business' || notInBusiness.length > 0)
        };
    }

    // Renderers that mark each not-in-business section themselves, so no extra banner on top.
    const SECTION_NOTED_TYPES = new Set(['hr_overview']);

    function renderData(type, payload, container, options = {}) {
        const sources = sourceAvailability(payload);
        const knownPartialEvent = type === 'nearest_event' && payload?.event && payload?.meta?.sourceStates?.bookings === 'ready';
        const stateOptions = { actions: options.actions };
        if (sources.wholeNotInBusiness) {
            container.classList?.add('dw');
            container.innerHTML = stateMarkup(type, 'unavailable', stateOptions);
            return;
        }
        if (sources.failed.length && !knownPartialEvent && !['funnel', 'finance_today', 'director_pnl', 'alerts'].includes(type)) {
            container.innerHTML = stateMarkup(type, 'error', {
                ...stateOptions,
                message: 'Частина джерел недоступна. Показники не можна підтвердити — повторіть оновлення.',
                compact: true
            });
            return;
        }
        DW.registry.render(type, container, payload || {}, { density: options.density, actions: options.actions });
        if (sources.failed.length) {
            container.insertAdjacentHTML('afterbegin', stateMarkup(type, 'error', {
                ...stateOptions,
                message: 'Показано доступну частину даних. Деякі джерела недоступні.',
                compact: true
            }));
        } else if (sources.partialNotInBusiness && !SECTION_NOTED_TYPES.has(type)) {
            container.insertAdjacentHTML('afterbegin', stateMarkup(type, 'unavailable', {
                ...stateOptions,
                title: 'Частина даних недоступна в цьому бізнесі',
                message: 'Показано лише те, що цей бізнес веде в CRM.',
                compact: true
            }));
        }
        appendRefreshMeta(type, container, options);
        if (options.stale) {
            container.insertAdjacentHTML('afterbegin', stateMarkup(type, 'stale', {
                ...stateOptions,
                message: options.message || 'Не вдалося оновити. Показано останні успішні дані.',
                compact: true
            }));
        }
    }

    DW.data = Object.freeze({
        TTL_MS,
        state: Object.freeze({ data, meta, requests, contextKeys, invalidations }),
        isTeamOnlineHistoryEnabled,
        setTeamOnlineHistory,
        buildUrl,
        requestContext,
        request,
        hasCurrent,
        hasData,
        isFresh,
        isCurrentRequest,
        invalidationVersion,
        bumpInvalidation,
        storeSuccess,
        storeFailure,
        markError,
        clear,
        invalidate,
        loadWidget,
        get: type => data[type],
        getMeta: type => meta[type],
        stateMarkup,
        sourceAvailability,
        renderData
    });
})(typeof window !== 'undefined' ? window : globalThis);
