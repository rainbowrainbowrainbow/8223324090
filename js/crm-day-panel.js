/**
 * js/crm-day-panel.js — «Мій день» drawer on every CRM page (D-37, П-1 = A).
 *
 * A collapsed edge tab on the right; a click opens a 360 px overlay drawer (a bottom sheet up to 600 px)
 * with the first widgets of the user's dashboard config in compact density and «Відкрити дашборд».
 *
 * Request budget:
 * - closed: no API request at all. The tab is plain DOM; the widget scripts and styles load on first open;
 * - first open: GET /api/dashboard/config + one GET per shown widget (at most MAX_WIDGETS),
 *   through the shared data layer (DashboardWidgets.data: dedupe, 90 s TTL);
 * - navigation: config and widget payloads stay in a session cache for CACHE_TTL_MS, keyed by user,
 *   business scope and auth session generation, so the next page reopens without refetching.
 *
 * D-32 / П-8: widgets come from the dashboard config store only. The panel is an overview: the only
 * mutation is «Виконати» on a focus task, through the same endpoint the dashboard my_focus card uses.
 * Focus/snooze and timers stay in profile «Мій день» (/profile#myday).
 *
 * Hidden on /dashboard. Never shown together with the timeline #bookingPanel: while that panel is open,
 * the tab is hidden and an open drawer closes.
 */
(function initCrmDayPanelModule(global) {
    'use strict';

    const doc = global.document;
    const ROOT_ID = 'crmDayPanel';
    const DRAWER_ID = 'crmDayPanelDrawer';
    const TITLE_ID = 'crmDayPanelTitle';
    const MAX_WIDGETS = 4;
    const CACHE_TTL_MS = 90 * 1000;
    const CACHE_KEY = 'eg_crm_day_panel_v1';
    const ACTIONS_NAME = 'CrmDayPanelActions';
    const DASHBOARD_HREF = '/dashboard';
    const MY_DAY_HREF = '/profile#myday';
    const TASK_COMPLETE_SURFACE = 'manager_queue_task_execution_v2';
    const TASK_RELATED_TYPES = Object.freeze(['tasks', 'my_focus', 'team_tasks', 'nearest_event', 'quick_stats']);

    // Same order as dashboard.html (tests/helpers/dashboard-widget-scripts.js); a test keeps them equal.
    const WIDGET_SCRIPTS = Object.freeze([
        'js/dashboard-widgets/registry.js',
        'js/dashboard-widgets/data.js',
        'js/dashboard-widgets/tasks.js',
        'js/dashboard-widgets/people.js',
        'js/dashboard-widgets/bookings.js',
        'js/dashboard-widgets/signals.js',
        'js/dashboard-widgets/money.js',
        'js/dashboard-widgets/ambient.js',
        'js/dashboard-widgets/announcements.js',
        'js/dashboard-widgets/day.js',
        'js/dashboard-widgets/afisha.js'
    ]);
    // Globals the renderers read; loaded only when the host page does not have them.
    const RENDERER_DEPENDENCIES = Object.freeze([
        { path: 'js/task-links.js', ready: () => Boolean(global.TaskLinks) },
        { path: 'js/lead-dictionary.js', ready: () => Boolean(global.LeadDictionary) }
    ]);
    const STYLES = Object.freeze(['css/crm-day-panel.css']);
    // Only .dw-scoped CSS may load on other pages (dashboard-day.css is scoped under .dw).
    const WIDGET_STYLES = Object.freeze(['css/dashboard-widgets-primitives.css', 'css/dashboard-day.css']);

    const state = {
        mounted: false,
        open: false,
        assetsPromise: null,
        configPromise: null,
        config: null,
        renderToken: 0,
        returnFocus: null,
        bookingObserver: null,
        suppressed: false
    };

    // ── Small helpers ───────────────────────────────────────────────────────

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function assetVersion() {
        const authScript = Array.from(doc.scripts || []).find(script => /(^|\/)js\/auth\.js/.test(script.getAttribute('src') || ''));
        if (!authScript) return '';
        try {
            return new URL(authScript.src, global.location.href).searchParams.get('v') || '';
        } catch {
            return '';
        }
    }

    function assetUrl(path) {
        const version = assetVersion();
        return `/${path}${version ? `?v=${encodeURIComponent(version)}` : ''}`;
    }

    function isDashboardPage() {
        const page = doc.body?.dataset?.crmPage || '';
        const path = String(global.location?.pathname || '').replace(/\/+$/, '');
        return page === 'dashboard' || path === '/dashboard' || path === '/dashboard.html';
    }

    // Pages where the edge tab would sit on the page's own controls or repeat it: the conversation
    // composers (chat, omni) and the profile, which already holds «Мій день».
    const EXCLUDED_PATHS = Object.freeze(['/chat', '/chat-settings', '/omni', '/profile']);

    function isExcludedPage() {
        const path = String(global.location?.pathname || '').replace(/\/+$/, '').replace(/\.html$/, '');
        return EXCLUDED_PATHS.includes(path);
    }

    function authToken() {
        try {
            return global.localStorage.getItem('pzp_token') || '';
        } catch {
            return '';
        }
    }

    function sessionGeneration() {
        try {
            return global.localStorage.getItem('pzp_auth_session_generation') || '';
        } catch {
            return '';
        }
    }

    function scopedApiUrl(path) {
        const apiUrl = global.CrmBusinessContext?.apiUrl;
        return typeof apiUrl === 'function' ? apiUrl(path) : path;
    }

    function businessKey() {
        const context = global.CrmBusinessContext;
        let current = '';
        let scope = {};
        try {
            current = typeof context?.current === 'function' ? context.current() : '';
            scope = typeof context?.scope === 'function' ? (context.scope() || {}) : {};
        } catch {}
        return [current, scope.mode, scope.activeContext, ...(Array.isArray(scope.selectedContexts) ? scope.selectedContexts : [])]
            .map(value => String(value || '')).join('|');
    }

    function userKey() {
        const user = global.AppState?.currentUser || {};
        return String(user.id ?? user.userId ?? user.username ?? '');
    }

    function kyivDateLabel() {
        try {
            return new Date().toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv', weekday: 'long', day: 'numeric', month: 'long' });
        } catch {
            return '';
        }
    }

    // ── Session cache (survives navigation inside one tab) ─────────────────

    function cacheIdentity() {
        const previewRole = String(global.RolePreview?.getPreviewRole?.() || '');
        return JSON.stringify({ user: userKey(), business: businessKey(), session: sessionGeneration(), preview: previewRole });
    }

    function readCache() {
        try {
            const raw = global.sessionStorage.getItem(CACHE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || parsed.identity !== cacheIdentity()) {
                global.sessionStorage.removeItem(CACHE_KEY);
                return null;
            }
            return parsed;
        } catch {
            return null;
        }
    }

    function writeCache(mutate) {
        try {
            const current = readCache() || { identity: cacheIdentity(), config: null, widgets: {} };
            mutate(current);
            current.identity = cacheIdentity();
            global.sessionStorage.setItem(CACHE_KEY, JSON.stringify(current));
        } catch {}
    }

    function clearCache() {
        try {
            global.sessionStorage.removeItem(CACHE_KEY);
        } catch {}
    }

    function isFreshEntry(entry) {
        const at = Number(entry?.fetchedAt || 0);
        return at > 0 && (Date.now() - at) <= CACHE_TTL_MS;
    }

    function forgetCachedWidgets(types) {
        writeCache(cache => {
            types.forEach(type => { delete cache.widgets[type]; });
        });
    }

    // ── Assets (loaded on first open only) ─────────────────────────────────

    function ensureStylesheet(path) {
        const marker = `data-crm-day-panel-css-${path.replace(/[^a-z0-9]+/gi, '-')}`;
        const loadedByPage = Array.from(doc.querySelectorAll('link[rel="stylesheet"]'))
            .some(link => (link.getAttribute('href') || '').replace(/^\//, '').split('?')[0] === path);
        if (loadedByPage || doc.querySelector(`link[${marker}]`)) return;
        const link = doc.createElement('link');
        link.rel = 'stylesheet';
        link.href = assetUrl(path);
        link.setAttribute(marker, 'true');
        doc.head.appendChild(link);
    }

    function loadScript(path) {
        return new Promise((resolve, reject) => {
            const existing = Array.from(doc.scripts || [])
                .find(script => (script.getAttribute('src') || '').replace(/^\//, '').split('?')[0] === path);
            if (existing && existing.dataset.crmDayPanelLoading !== 'true') {
                resolve();
                return;
            }
            const script = existing || doc.createElement('script');
            script.addEventListener('load', () => {
                delete script.dataset.crmDayPanelLoading;
                resolve();
            }, { once: true });
            script.addEventListener('error', () => reject(new Error(`Не вдалося завантажити ${path}`)), { once: true });
            if (existing) return;
            script.src = assetUrl(path);
            script.async = false;
            script.dataset.crmDayPanelLoading = 'true';
            doc.body.appendChild(script);
        });
    }

    function widgetLayerReady() {
        const DW = global.DashboardWidgets;
        return Boolean(DW?.registry && DW?.data && DW?.tasks && DW?.ui);
    }

    function ensureWidgetAssets() {
        if (state.assetsPromise) return state.assetsPromise;
        WIDGET_STYLES.forEach(ensureStylesheet);
        state.assetsPromise = (async () => {
            for (const dependency of RENDERER_DEPENDENCIES) {
                if (!dependency.ready()) await loadScript(dependency.path);
            }
            if (!widgetLayerReady()) {
                for (const path of WIDGET_SCRIPTS) await loadScript(path);
            }
            if (!widgetLayerReady()) throw new Error('Модуль віджетів недоступний');
            return global.DashboardWidgets;
        })().catch(err => {
            state.assetsPromise = null;
            throw err;
        });
        return state.assetsPromise;
    }

    // ── Config (dashboard config store, D-32) ──────────────────────────────

    function applyCatalog(DW, config) {
        DW.registry.setCatalog(config.widgetCatalog || null);
        DW.registry.setWidgetAccess(Array.isArray(config.widgetAccess) ? config.widgetAccess : null);
    }

    async function fetchConfig() {
        const response = await global.fetch('/api/dashboard/config', {
            headers: { 'Authorization': 'Bearer ' + authToken() }
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const result = await response.json();
        if (!result || result.success === false) throw new Error(result?.error || 'Не вдалося завантажити налаштування дашборду');
        return {
            widgets: Array.isArray(result.config?.widgets) ? result.config.widgets.map(String) : [],
            isDefault: result.isDefault === true || result.config?.isDefault === true,
            widgetCatalog: result.widgetCatalog || null,
            widgetAccess: Array.isArray(result.widgetAccess) ? result.widgetAccess : null,
            fetchedAt: Date.now()
        };
    }

    function loadConfig(options = {}) {
        if (!options.force) {
            if (state.config && state.config.identity === cacheIdentity() && isFreshEntry(state.config)) {
                return Promise.resolve(state.config);
            }
            const cached = readCache();
            if (cached?.config && isFreshEntry(cached.config)) {
                state.config = { ...cached.config, identity: cached.identity };
                return Promise.resolve(state.config);
            }
            if (state.configPromise) return state.configPromise;
        }
        const identity = cacheIdentity();
        state.configPromise = fetchConfig().then(config => {
            state.config = { ...config, identity };
            writeCache(cache => { cache.config = config; });
            return state.config;
        }).finally(() => {
            state.configPromise = null;
        });
        return state.configPromise;
    }

    // The first widgets of the user's dashboard (or the server role defaults for a new user).
    function panelWidgetTypes(DW, config) {
        const source = config.isDefault || !config.widgets.length
            ? DW.registry.roleDefaults(DW.access.effectiveRole())
            : config.widgets;
        const seen = new Set();
        return source.filter(type => {
            if (seen.has(type) || !DW.registry.isKnown(type) || !DW.registry.isAvailable(type)) return false;
            seen.add(type);
            return true;
        }).slice(0, MAX_WIDGETS);
    }

    // ── DOM ─────────────────────────────────────────────────────────────────

    function root() {
        return doc.getElementById(ROOT_ID);
    }

    function drawer() {
        return doc.getElementById(DRAWER_ID);
    }

    function tabButton() {
        return root()?.querySelector('.crm-day-panel__tab') || null;
    }

    function contentEl() {
        return root()?.querySelector('.crm-day-panel__content') || null;
    }

    function shellMarkup() {
        return `
            <button type="button" class="crm-day-panel__tab" aria-expanded="false" aria-controls="${DRAWER_ID}"
                    aria-label="Панель «Мій день»" data-crm-day-panel-toggle>
                <span class="crm-day-panel__tab-label">Мій день</span>
            </button>
            <div class="crm-day-panel__backdrop" data-crm-day-panel-close hidden></div>
            <section id="${DRAWER_ID}" class="crm-day-panel__drawer" role="dialog" aria-modal="false"
                     aria-labelledby="${TITLE_ID}" hidden tabindex="-1">
                <header class="crm-day-panel__header">
                    <div class="crm-day-panel__heading">
                        <h2 id="${TITLE_ID}" class="crm-day-panel__title">Мій день</h2>
                        <p class="crm-day-panel__date"></p>
                    </div>
                    <button type="button" class="crm-day-panel__close" aria-label="Закрити «Мій день»" data-crm-day-panel-close>
                        <span aria-hidden="true">×</span>
                    </button>
                </header>
                <div class="crm-day-panel__content" aria-live="polite"></div>
                <footer class="crm-day-panel__footer">
                    <a class="crm-day-panel__primary" href="${DASHBOARD_HREF}">Відкрити дашборд</a>
                    <a class="crm-day-panel__secondary" href="${MY_DAY_HREF}">Задачі й таймер у «Мій день»</a>
                </footer>
            </section>
        `;
    }

    function stateBlock(kind, title, message, retryCall = '') {
        const retry = retryCall
            ? `<button type="button" class="dashboard-btn widget-retry-btn" onclick="${retryCall}">Спробувати ще</button>`
            : '';
        return `
            <div class="dw">
                <div class="widget-state widget-state-${escapeHtml(kind)}" role="status">
                    <strong>${escapeHtml(title)}</strong>
                    <span>${escapeHtml(message)}</span>
                    ${retry}
                </div>
            </div>
        `;
    }

    function widgetSection(DW, type) {
        const title = DW.registry.title(type);
        return `
            <section class="crm-day-panel__widget" data-crm-day-widget="${escapeHtml(type)}" aria-label="${escapeHtml(title)}">
                <h3 class="crm-day-panel__widget-title">${escapeHtml(title)}</h3>
                <div class="crm-day-panel__widget-body" data-crm-day-widget-body="${escapeHtml(type)}">
                    ${DW.data.stateMarkup(type, 'loading', { actions: ACTIONS_NAME, compact: true })}
                </div>
            </section>
        `;
    }

    function widgetBody(type) {
        const content = contentEl();
        if (!content) return null;
        return Array.from(content.querySelectorAll('[data-crm-day-widget-body]'))
            .find(element => element.dataset.crmDayWidgetBody === type) || null;
    }

    // ── Rendering ───────────────────────────────────────────────────────────

    function seedFromCache(DW, type) {
        const entry = readCache()?.widgets?.[type];
        if (!entry || !isFreshEntry(entry)) return;
        const context = DW.data.requestContext(type);
        if (DW.data.isFresh(type, context.key)) return;
        const meta = DW.data.storeSuccess(type, entry.data || {}, context.key);
        if (meta) meta.fetchedAt = Number(entry.fetchedAt);
    }

    async function renderWidget(DW, type, token, options = {}) {
        if (!options.force) seedFromCache(DW, type);
        const result = await DW.data.loadWidget(type, { force: options.force === true });
        if (token !== state.renderToken) return;
        const body = widgetBody(type);
        if (!body) return;
        const opts = { actions: ACTIONS_NAME, compact: true };
        if (result.success || result.cached) {
            if (result.success) {
                const meta = DW.data.getMeta(type) || {};
                writeCache(cache => { cache.widgets[type] = { data: result.data || {}, fetchedAt: meta.fetchedAt || Date.now() }; });
            }
            body.innerHTML = '';
            DW.data.renderData(type, result.data || {}, body, { density: 'compact', actions: ACTIONS_NAME });
            return;
        }
        if (result.denied) {
            body.innerHTML = DW.data.stateMarkup(type, 'denied', opts);
        } else if (result.error) {
            body.innerHTML = DW.data.stateMarkup(type, 'error', opts);
        } else if (result.skipped) {
            body.innerHTML = DW.data.stateMarkup(type, 'denied', opts);
        }
        // `stale` means a newer request owns the container: leave it alone.
    }

    async function renderContent(options = {}) {
        const content = contentEl();
        if (!content) return;
        const token = ++state.renderToken;
        const dateEl = root()?.querySelector('.crm-day-panel__date');
        if (dateEl) dateEl.textContent = kyivDateLabel();
        if (!content.childElementCount) {
            content.innerHTML = stateBlock('loading', 'Завантаження…', 'Отримую ваш день.');
        }
        let DW;
        let config;
        try {
            DW = await ensureWidgetAssets();
            config = await loadConfig({ force: options.forceConfig === true });
        } catch (err) {
            if (token !== state.renderToken) return;
            content.innerHTML = stateBlock('error', 'Не вдалося відкрити «Мій день»',
                err?.message || 'Повторіть спробу трохи пізніше.', `${ACTIONS_NAME}.reload()`);
            return;
        }
        if (token !== state.renderToken) return;
        applyCatalog(DW, config);
        const types = panelWidgetTypes(DW, config);
        if (!types.length) {
            content.innerHTML = `
                <div class="dw">
                    <div class="dw-empty" role="status">
                        <div><strong>На дашборді немає віджетів для цієї панелі.</strong>
                        Додайте їх у налаштуваннях дашборду.</div>
                    </div>
                </div>`;
            return;
        }
        content.innerHTML = types.map(type => widgetSection(DW, type)).join('');
        await Promise.allSettled(types.map(type => renderWidget(DW, type, token, { force: options.forceWidgets === true })));
    }

    // ── Open / close ────────────────────────────────────────────────────────

    function setOpen(open, options = {}) {
        const host = root();
        const panel = drawer();
        const tab = tabButton();
        if (!host || !panel || !tab) return;
        if (open && state.suppressed) return;
        if (open === state.open) {
            if (open) panel.focus();
            return;
        }
        state.open = open;
        host.classList.toggle('is-open', open);
        tab.setAttribute('aria-expanded', open ? 'true' : 'false');
        panel.hidden = !open;
        const backdrop = host.querySelector('.crm-day-panel__backdrop');
        if (backdrop) backdrop.hidden = !open;
        if (open) {
            state.returnFocus = options.returnFocus || doc.activeElement || tab;
            doc.addEventListener('keydown', onKeydown, true);
            doc.addEventListener('pointerdown', onOutsidePointer, true);
            panel.focus();
            renderContent().catch(err => console.warn('[crm-day-panel] render failed', err));
        } else {
            state.renderToken += 1;
            doc.removeEventListener('keydown', onKeydown, true);
            doc.removeEventListener('pointerdown', onOutsidePointer, true);
            const target = state.returnFocus;
            state.returnFocus = null;
            if (options.restoreFocus !== false) {
                const focusTarget = target && doc.contains(target) && !target.closest?.('[hidden]') ? target : tab;
                if (!state.suppressed) focusTarget?.focus?.();
            }
        }
    }

    function toggle() {
        setOpen(!state.open, { returnFocus: tabButton() });
    }

    function onKeydown(event) {
        if (!state.open) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            return;
        }
        if (event.key !== 'Tab') return;
        const panel = drawer();
        if (!panel) return;
        // Keep Tab inside the drawer while it is open (it overlays the page).
        const focusable = Array.from(panel.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'))
            .filter(element => !element.closest('[hidden]'));
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && (doc.activeElement === first || doc.activeElement === panel)) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && doc.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }

    function onOutsidePointer(event) {
        if (!state.open) return;
        const host = root();
        const target = event.target;
        if (!host || !target) return;
        if (drawer()?.contains(target) || tabButton()?.contains(target)) return;
        // The phone backdrop closes on its own click, so the tap never reaches the page underneath.
        if (target.closest?.('.crm-day-panel__backdrop')) return;
        setOpen(false, { restoreFocus: false });
    }

    // ── Timeline #bookingPanel: never on top of it ─────────────────────────

    function isBookingPanelOpen() {
        const panel = doc.getElementById('bookingPanel');
        return Boolean(panel && !panel.classList.contains('hidden') && !panel.hidden);
    }

    function syncBookingPanel() {
        const suppressed = isBookingPanelOpen();
        state.suppressed = suppressed;
        root()?.classList.toggle('is-suppressed', suppressed);
        if (suppressed && state.open) setOpen(false, { restoreFocus: false });
    }

    function watchBookingPanel() {
        const panel = doc.getElementById('bookingPanel');
        if (!panel || typeof global.MutationObserver !== 'function') return;
        state.bookingObserver = new global.MutationObserver(syncBookingPanel);
        state.bookingObserver.observe(panel, { attributes: true, attributeFilter: ['class', 'hidden'] });
        syncBookingPanel();
    }

    // ── Actions called by widget renderers (`actions: 'CrmDayPanelActions'`) ──

    function refreshWidget(type) {
        const DW = global.DashboardWidgets;
        if (!state.open || !DW?.data || !widgetBody(type)) return Promise.resolve();
        forgetCachedWidgets([type]);
        const body = widgetBody(type);
        body.innerHTML = DW.data.stateMarkup(type, 'loading', { actions: ACTIONS_NAME, compact: true });
        return renderWidget(DW, type, state.renderToken, { force: true });
    }

    function invalidateTaskWidgets() {
        forgetCachedWidgets(TASK_RELATED_TYPES);
        const DW = global.DashboardWidgets;
        if (DW?.data) DW.data.invalidate(TASK_RELATED_TYPES);
    }

    async function completeFocusTask(taskId, button, event) {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        const id = Number(taskId || 0);
        const DW = global.DashboardWidgets;
        if (!id || !DW?.tasks) return { success: false };
        const pending = DW.tasks.actionState.completionPending;
        if (pending.has(id)) return { success: false };
        pending.add(id);
        if (button) {
            button.disabled = true;
            button.setAttribute('aria-busy', 'true');
            button.textContent = 'Виконується…';
        }
        try {
            const response = await global.fetch(scopedApiUrl(`/api/tasks/${encodeURIComponent(id)}/status`), {
                method: 'PATCH',
                headers: { 'Authorization': 'Bearer ' + authToken(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'done', sourceSurface: TASK_COMPLETE_SURFACE })
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result?.success) throw new Error(result?.error || 'Не вдалося виконати задачу');
            if (String(result.task?.status || '').trim().toLowerCase() !== 'done') {
                throw new Error('Сервер не підтвердив виконання задачі');
            }
            if (typeof global.showNotification === 'function') global.showNotification('Задачу виконано', 'success');
            invalidateTaskWidgets();
            global.dispatchEvent(new CustomEvent('crm:tasks-updated', {
                detail: { source: 'crm_day_panel', action: 'task_status', taskId: id, status: 'done' }
            }));
            if (state.open) await renderContent();
            return result;
        } catch (err) {
            const message = err?.message || 'Не вдалося виконати задачу';
            if (typeof global.showNotification === 'function') global.showNotification(message, 'error');
            if (button && doc.contains(button)) {
                button.disabled = false;
                button.removeAttribute('aria-busy');
                button.textContent = 'Повторити';
            }
            return { success: false, error: message };
        } finally {
            pending.delete(id);
        }
    }

    // Focus and snooze live in profile «Мій день» (П-8): the panel does not duplicate them.
    function openMyDay(event) {
        event?.preventDefault?.();
        global.location.assign(MY_DAY_HREF);
    }

    function setTeamOnlineHistory(enabled) {
        global.DashboardWidgets?.data?.setTeamOnlineHistory(enabled);
        return refreshWidget('team_online');
    }

    function reload() {
        return renderContent({ forceConfig: true });
    }

    const actions = Object.freeze({
        refreshWidget,
        completeFocusTask,
        focusDashboardTask: (taskId, button, event) => openMyDay(event),
        snoozeDashboardTask: (taskId, button, event) => openMyDay(event),
        setTeamOnlineHistory,
        reload
    });

    // ── Lifecycle ───────────────────────────────────────────────────────────

    function onTasksUpdated(event) {
        if (event?.detail?.source === 'crm_day_panel') return;
        invalidateTaskWidgets();
        if (state.open) renderContent().catch(() => {});
    }

    function onContextChanged() {
        state.config = null;
        if (state.open) renderContent().catch(() => {});
    }

    function onAuthCleared() {
        clearCache();
        destroy();
    }

    function onClick(event) {
        const target = event.target;
        if (!target?.closest) return;
        if (target.closest('[data-crm-day-panel-toggle]')) {
            event.preventDefault();
            toggle();
        } else if (target.closest('[data-crm-day-panel-close]')) {
            event.preventDefault();
            setOpen(false);
        }
    }

    function init() {
        if (state.mounted || !doc?.body) return false;
        if (isDashboardPage() || isExcludedPage()) return false;
        if (doc.body.classList.contains('auth-screen')) return false;
        if (root()) return false;
        STYLES.forEach(ensureStylesheet);
        const host = doc.createElement('div');
        host.id = ROOT_ID;
        host.className = 'crm-day-panel';
        host.innerHTML = shellMarkup();
        host.addEventListener('click', onClick);
        doc.body.appendChild(host);
        state.mounted = true;
        global.addEventListener('crm:tasks-updated', onTasksUpdated);
        global.addEventListener('crm:auth-cleared', onAuthCleared);
        ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'roleSwitched']
            .forEach(name => global.addEventListener(name, onContextChanged));
        watchBookingPanel();
        return true;
    }

    function destroy() {
        if (state.open) setOpen(false, { restoreFocus: false });
        state.bookingObserver?.disconnect?.();
        state.bookingObserver = null;
        global.removeEventListener('crm:tasks-updated', onTasksUpdated);
        global.removeEventListener('crm:auth-cleared', onAuthCleared);
        ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'roleSwitched']
            .forEach(name => global.removeEventListener(name, onContextChanged));
        root()?.remove();
        state.mounted = false;
        state.config = null;
        state.renderToken += 1;
    }

    global[ACTIONS_NAME] = actions;
    global.CrmDayPanel = Object.freeze({
        init,
        destroy,
        open: () => setOpen(true, { returnFocus: tabButton() }),
        close: () => setOpen(false),
        toggle,
        isOpen: () => state.open,
        CACHE_KEY,
        CACHE_TTL_MS,
        MAX_WIDGETS,
        WIDGET_SCRIPTS,
        WIDGET_STYLES
    });
})(typeof window !== 'undefined' ? window : globalThis);
