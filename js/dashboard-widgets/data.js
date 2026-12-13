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
 * - `stateMarkup(type, state, options)` draws loading / error / denied / stale states.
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

    function request(type, context = requestContext(type)) {
        const pending = requests.get(context.key);
        if (pending) return pending;
        const headers = { 'Authorization': 'Bearer ' + global.localStorage.getItem('pzp_token') };
        const transport = type === 'funnel'
            ? global.fetch(util().scopedApiUrl('/api/dashboard/widgets/funnel'), { headers })
            : global.fetch(context.url, { headers });
        const source = DW.registry.source?.(type);
        const pendingRequest = transport.then(async response => {
            let result = response.ok ? await response.json().catch(() => ({ success: false, error: 'Invalid JSON' })) : null;
            // Source widgets read another API as is; wrap its answer in the widget envelope.
            if (source && result && result.success !== false) {
                try {
                    result = { success: true, data: source.parse(result) || {} };
                } catch (err) {
                    result = { success: false, error: err?.message || 'Невідомий формат відповіді' };
                }
            }
            return { ok: response.ok, status: response.status, result, requestKey: context.key };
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
     * Resolves to { skipped } | { cached, data } | { stale } | { denied } | { error } | { success, data }.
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
                return { denied: true };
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
        if (!time || !container) return;
        const staleText = options.stale ? ' · показано останні успішні дані' : '';
        container.insertAdjacentHTML('beforeend', `<div class="widget-refresh-meta">Оновлено ${util().escapeHtml(time)}${staleText}</div>`);
    }

    function stateMarkup(type, state, options = {}) {
        const { escapeHtml, escapeJsString } = util();
        const safeType = escapeJsString(type);
        const actions = options.actions || 'DashboardPage';
        const labels = {
            loading: ['Завантаження…', 'Отримую актуальні дані.'],
            error: ['Не вдалося оновити', 'Повторіть оновлення, щоб отримати актуальні показники.'],
            denied: ['Недоступно для ролі', 'Цей віджет не відкривається з поточними правами.'],
            stale: ['Дані можуть бути застарілими', 'Показано останній успішний результат.']
        };
        const [title, fallback] = labels[state] || labels.error;
        const retry = state === 'loading' ? '' : `<button type="button" class="dashboard-btn widget-retry-btn" onclick="${actions}.refreshWidget('${safeType}')">Спробувати ще</button>`;
        const compactClass = options.compact ? ' is-compact' : '';
        return `
            <div class="widget-state widget-state-${escapeHtml(state)}${compactClass}" role="${state === 'loading' ? 'status' : 'alert'}">
                <strong>${escapeHtml(options.title || title)}</strong>
                <span>${escapeHtml(options.message || fallback)}</span>
                ${retry}
            </div>
        `;
    }

    function renderData(type, payload, container, options = {}) {
        const sourceStates = payload?.meta?.sourceStates || {};
        const unavailable = Object.entries(sourceStates).filter(([, state]) => state !== 'ready' && state !== 'ok');
        const knownPartialEvent = type === 'nearest_event' && payload?.event && sourceStates.bookings === 'ready';
        const stateOptions = { actions: options.actions };
        if (unavailable.length && !knownPartialEvent && !['funnel', 'finance_today', 'director_pnl'].includes(type)) {
            container.innerHTML = stateMarkup(type, 'error', {
                ...stateOptions,
                message: 'Частина джерел недоступна. Показники не можна підтвердити — повторіть оновлення.',
                compact: true
            });
            return;
        }
        DW.registry.render(type, container, payload || {}, { density: options.density, actions: options.actions });
        // Legacy widget renderers use inline styles; keep their text on the scoped theme scale.
        container.querySelectorAll('[style]').forEach(element => {
            if (element.style.fontSize && Number.parseFloat(element.style.fontSize) < 12) element.style.fontSize = '12px';
            if (element.style.color === 'rgb(245, 158, 11)') element.style.color = 'var(--dash-warning)';
            if (element.style.color === 'rgb(239, 68, 68)') element.style.color = 'var(--dash-danger)';
        });
        container.querySelectorAll('.stat-value, .personal-tasker-metric strong, .finance-stat-value').forEach(value => {
            if (/^0(?:[.,]0+)?(?:\s*₴)?$/.test(value.textContent.trim())) value.style.color = 'var(--dash-text)';
        });
        if (unavailable.length) {
            container.insertAdjacentHTML('afterbegin', stateMarkup(type, 'error', {
                ...stateOptions,
                message: 'Показано доступну частину даних. Деякі джерела недоступні.',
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
        renderData
    });
})(typeof window !== 'undefined' ? window : globalThis);
