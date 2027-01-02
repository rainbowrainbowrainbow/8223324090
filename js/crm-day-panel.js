/**
 * js/crm-day-panel.js — «Мої віджети» drawer on every CRM page (D-37, П-1 = A; month card 41).
 *
 * A collapsed 20 px edge tab on the right; a click opens a 360 px overlay drawer (a bottom sheet up to
 * 600 px) with up to MAX_WIDGETS widgets in compact density and «Відкрити дашборд». A new user sees the
 * set of the role (config/roles.js DEFAULT_PANEL_WIDGETS); «Змінити» turns widgets on and off, reorders
 * them and returns the role set. The person's set is `layout.panelWidgets` of the dashboard config.
 *
 * On phones the tab is hidden by the bottom navigation: the menu calls `CrmDayPanel.open()`.
 *
 * Request budget:
 * - closed: no API request at all. The tab is plain DOM; the widget scripts and styles load on first open;
 * - first open: GET /api/dashboard/config + one GET per shown widget (at most MAX_WIDGETS),
 *   through the shared data layer (DashboardWidgets.data: dedupe, 90 s TTL);
 * - navigation: config and widget payloads stay in a session cache for CACHE_TTL_MS, keyed by user,
 *   business scope and auth session generation, so the next page reopens without refetching.
 *
 * D-32 / П-8: the set lives in the dashboard config store only. The panel is an overview: its mutations
 * are the set itself and «Виконати» on a focus task (the endpoint the dashboard my_focus card uses).
 * Focus/snooze and timers stay in profile «Мій день» (/profile#myday).
 *
 * Hidden on /dashboard. Never shown together with the timeline #bookingPanel: while that panel is open,
 * the tab is hidden and an open drawer closes.
 *
 * On a computer or a tablet of a person who has the chat the same drawer is the right column with two tabs,
 * «Чат» and «Мої віджети» (js/crm-side-chat.js, docs/specs/chat-side.md). There it can stand beside the page
 * and beside the booking panel; without the chat everything above holds.
 */
(function initCrmDayPanelModule(global) {
    'use strict';

    const doc = global.document;
    const ROOT_ID = 'crmDayPanel';
    const DRAWER_ID = 'crmDayPanelDrawer';
    const TITLE_ID = 'crmDayPanelTitle';
    const MAX_WIDGETS = 4;
    const CACHE_TTL_MS = 90 * 1000;
    const CACHE_KEY = 'eg_crm_day_panel_v2';
    const ACTIONS_NAME = 'CrmDayPanelActions';
    const DASHBOARD_HREF = '/dashboard';
    const MY_DAY_HREF = '/profile#myday';
    const TASK_COMPLETE_SURFACE = 'manager_queue_task_execution_v2';
    const TASK_RELATED_TYPES = Object.freeze(['tasks', 'my_focus', 'team_tasks', 'nearest_event', 'quick_stats']);

    // Panel-only names: here «Мої задачі» is the list with «Виконати», so the plain list gets its own name.
    const SAVE_ERROR = 'Не вдалося зберегти віджети. Спробуйте ще раз.';
    const PANEL_TITLES = Object.freeze({ my_focus: 'Мої задачі', tasks: 'Список задач' });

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
        'js/dashboard-widgets/day.js',
        'js/dashboard-widgets/afisha.js'
    ]);
    // Globals the renderers read; loaded only when the host page does not have them.
    const RENDERER_DEPENDENCIES = Object.freeze([
        { path: 'js/task-links.js', ready: () => Boolean(global.TaskLinks) },
        { path: 'js/lead-dictionary.js', ready: () => Boolean(global.LeadDictionary) }
    ]);
    const STYLES = Object.freeze(['css/crm-day-panel.css']);
    // The chat beside the page: not loaded on a phone, there the chat is a page of its own.
    const SIDE_CHAT_SCRIPT = 'js/crm-side-chat.js';
    const SIDE_CHAT_STYLE = 'css/crm-side-chat.css';
    const SIDE_CHAT_MEDIA = '(min-width: 769px)';
    const CHAT_PATHS = Object.freeze(['/chat', '/chat-settings', '/omni']);
    // Only .dw-scoped CSS may load on other pages (dashboard-day.css is scoped under .dw).
    const WIDGET_STYLES = Object.freeze(['css/dashboard-widgets-primitives.css', 'css/dashboard-day.css']);

    const state = {
        mounted: false,
        open: false,
        assetsPromise: null,
        configPromise: null,
        config: null,
        renderToken: 0,
        // «Змінити»: { types, followsRole, initial, saving, error } while the editor is open.
        draft: null,
        returnFocus: null,
        bookingObserver: null,
        suppressed: false,
        // 'widgets' or 'chat'; the second one only while js/crm-side-chat.js allows it.
        tab: 'widgets',
        // Open before the booking panel took its place: comes back when that panel closes.
        steppedAside: false,
        sideMedia: null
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

    function isExcludedPage(paths = EXCLUDED_PATHS) {
        const path = String(global.location?.pathname || '').replace(/\/+$/, '').replace(/\.html$/, '');
        return paths.includes(path);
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

    // `panelWidgets: null` means the person has not changed the set of the role.
    function savedPanelConfig(config) {
        const saved = config?.layout?.panelWidgets;
        return {
            panelWidgets: Array.isArray(saved) ? saved.map(String) : null,
            serverRevision: config?.serverRevision || null
        };
    }

    async function fetchConfig() {
        const response = await global.fetch('/api/dashboard/config', {
            headers: { 'Authorization': 'Bearer ' + authToken() }
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const result = await response.json();
        if (!result || result.success === false) throw new Error(result?.error || 'Не вдалося завантажити налаштування дашборду');
        return {
            ...savedPanelConfig(result.config),
            panelRoleDefaults: result.panelRoleDefaults || {},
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

    function sendPanelWidgets(panelWidgets, baseRevision) {
        return global.fetch('/api/dashboard/config', {
            method: 'PUT',
            headers: { 'Authorization': 'Bearer ' + authToken(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ baseRevision, layout: { panelWidgets } })
        });
    }

    // Saves only the panel set: the server merges it into the stored layout and keeps the dashboard as it is.
    // `null` returns the panel to the set of the role.
    async function savePanelWidgets(panelWidgets) {
        const identity = cacheIdentity();
        let response = await sendPanelWidgets(panelWidgets, state.config?.serverRevision || null);
        let result = await response.json().catch(() => ({}));
        if (response.status === 409 && result?.conflict) {
            // The dashboard was saved elsewhere. The panel set does not overlap with it, so repeat once
            // on top of the current revision.
            response = await sendPanelWidgets(panelWidgets, result.currentRevision || null);
            result = await response.json().catch(() => ({}));
        }
        if (!response.ok || !result?.success) throw new Error(result?.error || 'HTTP ' + response.status);
        if (identity !== cacheIdentity() || !state.config) return;
        state.config = { ...state.config, ...savedPanelConfig(result.config) };
        const { identity: owner, ...config } = state.config;
        writeCache(cache => { cache.config = config; });
    }

    function isRolePreview() {
        return Boolean(global.RolePreview?.getPreviewRole?.());
    }

    function usableTypes(DW, source) {
        return [...new Set(source)]
            .filter(type => DW.registry.isKnown(type) && DW.registry.isAvailable(type))
            .slice(0, MAX_WIDGETS);
    }

    function rolePanelTypes(DW, config) {
        const sets = config.panelRoleDefaults || {};
        return usableTypes(DW, sets[DW.access.effectiveRole()] || sets._default || []);
    }

    // The person's own set, otherwise the set of the role. A role preview always shows the previewed role.
    function panelWidgetTypes(DW, config) {
        return Array.isArray(config.panelWidgets) && !isRolePreview()
            ? usableTypes(DW, config.panelWidgets)
            : rolePanelTypes(DW, config);
    }

    function panelTitle(DW, type) {
        return PANEL_TITLES[type] || DW.registry.title(type);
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
                    aria-label="Панель «Мої віджети»" data-crm-day-panel-toggle>
                <span class="crm-day-panel__tab-label">Мої віджети</span>
            </button>
            <div class="crm-day-panel__backdrop" data-crm-day-panel-close hidden></div>
            <section id="${DRAWER_ID}" class="crm-day-panel__drawer" role="dialog" aria-modal="false"
                     aria-labelledby="${TITLE_ID}" hidden tabindex="-1">
                <header class="crm-day-panel__header">
                    <div class="crm-day-panel__heading">
                        <h2 id="${TITLE_ID}" class="crm-day-panel__title">Мої віджети</h2>
                        <p class="crm-day-panel__date" aria-live="polite"></p>
                    </div>
                    <button type="button" class="crm-day-panel__edit" data-crm-day-panel-edit hidden>Змінити</button>
                    <button type="button" class="crm-day-panel__close" aria-label="Закрити «Мої віджети»" data-crm-day-panel-close>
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
        const title = panelTitle(DW, type);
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
            body.innerHTML = DW.data.stateMarkup(type, result.state || 'denied', opts);
        } else if (result.error) {
            body.innerHTML = DW.data.stateMarkup(type, 'error', opts);
        } else if (result.skipped) {
            body.innerHTML = DW.data.stateMarkup(type, 'denied', opts);
        }
        // `stale` means a newer request owns the container: leave it alone.
    }

    function setHeader(subtitle, canEdit) {
        const dateEl = root()?.querySelector('.crm-day-panel__date');
        if (dateEl && dateEl.textContent !== subtitle) dateEl.textContent = subtitle;
        const edit = editButton();
        if (edit) edit.hidden = !canEdit;
    }

    async function renderContent(options = {}) {
        const content = contentEl();
        if (!content) return;
        const token = ++state.renderToken;
        leaveEditor();
        setHeader(kyivDateLabel(), false);
        if (!content.childElementCount) {
            content.innerHTML = stateBlock('loading', 'Завантаження…', 'Отримую ваші віджети.');
        }
        let DW;
        let config;
        try {
            DW = await ensureWidgetAssets();
            config = await loadConfig({ force: options.forceConfig === true });
        } catch (err) {
            if (token !== state.renderToken) return;
            content.innerHTML = stateBlock('error', 'Не вдалося відкрити «Мої віджети»',
                err?.message || 'Повторіть спробу трохи пізніше.', `${ACTIONS_NAME}.reload()`);
            return;
        }
        if (token !== state.renderToken) return;
        applyCatalog(DW, config);
        setHeader(kyivDateLabel(), !isRolePreview());
        const types = panelWidgetTypes(DW, config);
        if (!types.length) {
            content.innerHTML = `
                <div class="dw">
                    <div class="dw-empty" role="status">
                        <div><strong>У панелі немає віджетів.</strong>
                        Натисніть «Змінити» й увімкніть до чотирьох.</div>
                    </div>
                </div>`;
            return;
        }
        content.innerHTML = types.map(type => widgetSection(DW, type)).join('');
        await Promise.allSettled(types.map(type => renderWidget(DW, type, token, { force: options.forceWidgets === true })));
    }

    // ── Editor («Змінити») ──────────────────────────────────────────────────

    function editButton() {
        return root()?.querySelector('[data-crm-day-panel-edit]') || null;
    }

    function setEditorMode(editing) {
        const footer = root()?.querySelector('.crm-day-panel__footer');
        if (footer) footer.hidden = editing;
        // In the editor only the counter in the header is announced, not the redrawn list.
        contentEl()?.setAttribute('aria-live', editing ? 'off' : 'polite');
    }

    function leaveEditor() {
        if (!state.draft) return;
        state.draft = null;
        const content = contentEl();
        if (content) {
            content.replaceChildren();
            // The widgets start from the top, not from where the long list was scrolled.
            content.scrollTop = 0;
        }
        setEditorMode(false);
    }

    function openEditor() {
        const DW = global.DashboardWidgets;
        if (state.draft || !state.config || !DW?.registry || isRolePreview()) return;
        // Widget answers still on their way must not land in the editor.
        state.renderToken += 1;
        const types = panelWidgetTypes(DW, state.config);
        const followsRole = !Array.isArray(state.config.panelWidgets);
        state.draft = { types, followsRole, initial: JSON.stringify([followsRole, types]), saving: false, error: '' };
        setEditorMode(true);
        renderEditor(DW);
        const content = contentEl();
        if (content) content.scrollTop = 0;
        content?.querySelector('[role="switch"]')?.focus();
    }

    function editorRow(DW, type, index) {
        const { types, saving } = state.draft;
        const shown = index >= 0;
        const title = escapeHtml(panelTitle(DW, type));
        const key = escapeHtml(type);
        const off = condition => (saving || condition ? ' disabled' : '');
        const order = shown ? `
                <button type="button" class="crm-day-panel__move" data-crm-day-panel-move="up" data-type="${key}"
                        aria-label="Підняти «${title}»"${off(index === 0)}><span aria-hidden="true">↑</span></button>
                <button type="button" class="crm-day-panel__move" data-crm-day-panel-move="down" data-type="${key}"
                        aria-label="Опустити «${title}»"${off(index === types.length - 1)}><span aria-hidden="true">↓</span></button>` : '';
        return `
            <li class="crm-day-panel__row">
                <span class="crm-day-panel__row-title">${title}</span>${order}
                <button type="button" class="crm-day-panel__switch" role="switch" aria-checked="${shown}" aria-label="${title}"
                        data-crm-day-panel-switch data-type="${key}"${off(!shown && types.length >= MAX_WIDGETS)}><span aria-hidden="true"></span></button>
            </li>`;
    }

    function renderEditor(DW = global.DashboardWidgets) {
        const content = contentEl();
        const draft = state.draft;
        if (!content || !draft) return;
        const rest = DW.registry.types().filter(type => !draft.types.includes(type) && DW.registry.isAvailable(type));
        const full = draft.types.length >= MAX_WIDGETS;
        setHeader(`Увімкнено ${draft.types.length} з ${MAX_WIDGETS}`, false);
        content.innerHTML = `
            <div class="crm-day-panel__editor" aria-busy="${draft.saving}">
                <h3 class="crm-day-panel__group">У панелі</h3>
                ${draft.types.length
                    ? `<ul class="crm-day-panel__rows">${draft.types.map((type, index) => editorRow(DW, type, index)).join('')}</ul>`
                    : '<p class="crm-day-panel__hint">Поки що нічого не увімкнено.</p>'}
                <h3 class="crm-day-panel__group">Можна додати</h3>
                ${full ? '<p class="crm-day-panel__hint">У панелі вже чотири віджети. Вимкніть один, щоб додати інший.</p>' : ''}
                <ul class="crm-day-panel__rows">${rest.map(type => editorRow(DW, type, -1)).join('')}</ul>
            </div>
            <div class="crm-day-panel__editor-actions">
                ${draft.error ? `<p class="crm-day-panel__error" role="alert">${escapeHtml(draft.error)}</p>` : ''}
                <button type="button" class="crm-day-panel__primary" data-crm-day-panel-done${draft.saving ? ' disabled' : ''}>${draft.saving ? 'Зберігаю…' : 'Готово'}</button>
                <button type="button" class="crm-day-panel__secondary" data-crm-day-panel-restore${draft.saving || draft.followsRole ? ' disabled' : ''}>Повернути набір моєї ролі</button>
            </div>`;
    }

    // The list is redrawn after every change: keep the keyboard on the same control of the same widget.
    function focusEditorControl(type, selector) {
        const controls = Array.from(contentEl()?.querySelectorAll('[data-type]') || []).filter(element => element.dataset.type === type);
        const target = controls.find(element => element.matches(selector) && !element.disabled)
            || controls.find(element => !element.disabled);
        target?.focus();
    }

    function changeDraft(change) {
        const draft = state.draft;
        if (!draft || draft.saving) return false;
        draft.types = change(draft.types);
        draft.followsRole = false;
        draft.error = '';
        renderEditor();
        return true;
    }

    function toggleDraftWidget(type) {
        const changed = changeDraft(types => (types.includes(type)
            ? types.filter(item => item !== type)
            : [...types, type].slice(0, MAX_WIDGETS)));
        if (changed) focusEditorControl(type, '[data-crm-day-panel-switch]');
    }

    function moveDraftWidget(type, direction) {
        const changed = changeDraft(types => {
            const next = [...types];
            const from = next.indexOf(type);
            const to = from + (direction === 'up' ? -1 : 1);
            if (from < 0 || to < 0 || to >= next.length) return next;
            [next[from], next[to]] = [next[to], next[from]];
            return next;
        });
        if (changed) focusEditorControl(type, `[data-crm-day-panel-move="${direction}"]`);
    }

    function restoreRoleSet() {
        const DW = global.DashboardWidgets;
        if (!state.draft || state.draft.saving || !DW?.registry) return;
        Object.assign(state.draft, { types: rolePanelTypes(DW, state.config), followsRole: true, error: '' });
        renderEditor(DW);
        contentEl()?.querySelector('[data-crm-day-panel-done]')?.focus();
    }

    function isDraftChanged() {
        const draft = state.draft;
        return Boolean(draft) && draft.initial !== JSON.stringify([draft.followsRole, draft.types]);
    }

    async function finishEditing() {
        const draft = state.draft;
        if (!draft || draft.saving) return;
        if (isDraftChanged()) {
            Object.assign(draft, { saving: true, error: '' });
            renderEditor();
            drawer()?.focus();
            try {
                await savePanelWidgets(draft.followsRole ? null : draft.types);
            } catch (err) {
                console.warn('[crm-day-panel] save failed', err);
                Object.assign(draft, { saving: false, error: SAVE_ERROR });
                if (state.draft !== draft) {
                    notifySaveError();
                    return;
                }
                renderEditor();
                contentEl()?.querySelector('[data-crm-day-panel-done]')?.focus();
                return;
            }
            if (state.draft !== draft) return;
        }
        await showWidgets();
    }

    // Back from the editor to the widgets, with the keyboard on «Змінити».
    function showWidgets() {
        const rendered = renderContent();
        drawer()?.focus();
        return Promise.resolve(rendered).then(() => {
            if (state.open && !state.draft && doc.activeElement === drawer()) editButton()?.focus();
        });
    }

    // Closing the panel keeps what was switched, the same as «Готово»; only Esc drops the changes.
    function saveDraftOnClose() {
        const draft = state.draft;
        if (draft && !draft.saving && isDraftChanged()) {
            savePanelWidgets(draft.followsRole ? null : draft.types).then(() => {
                // Opened again before the answer came: show the saved set.
                if (state.open && !state.draft) return renderContent();
                return undefined;
            }).catch(err => {
                console.warn('[crm-day-panel] save failed', err);
                notifySaveError();
            });
        }
        leaveEditor();
    }

    function notifySaveError() {
        if (typeof global.showNotification === 'function') global.showNotification(SAVE_ERROR, 'error');
    }

    // ── The column with the chat (js/crm-side-chat.js) ──────────────────────

    function sideChat() {
        return global.CrmSideChat?.isAllowed?.() ? global.CrmSideChat : null;
    }

    // The widgets over the page behave as a dialog. A column beside the page and the chat do not:
    // the person works in both places at once.
    function isOverlayDialog() {
        return state.tab === 'widgets' && !sideChat()?.canDock();
    }

    function setTab(tab) {
        if (state.tab === tab) return;
        if (state.open && state.tab === 'widgets') {
            state.renderToken += 1;
            saveDraftOnClose();
        }
        state.tab = tab;
        if (state.open && tab === 'widgets') renderContent().catch(err => console.warn('[crm-day-panel] render failed', err));
        global.CrmSideChat?.sync();
    }

    function attachSideChat() {
        if (!state.mounted || !state.sideMedia?.matches || root()?.dataset.sideChat) return;
        root().dataset.sideChat = 'loading';
        ensureStylesheet(SIDE_CHAT_STYLE);
        loadScript(SIDE_CHAT_SCRIPT).then(() => {
            if (!state.mounted) return;
            global.CrmSideChat.attach({
                host: root(),
                drawer: drawer(),
                hasWidgets: !isDashboardPage(),
                tab: () => state.tab,
                setTab,
                open: options => setOpen(true, options),
                close: () => setOpen(false, { restoreFocus: false }),
                isOpen: () => state.open,
                isWanted: () => state.open || state.steppedAside,
                sync: syncBookingPanel
            });
        }).catch(err => {
            delete root()?.dataset.sideChat;
            console.warn('[crm-day-panel] chat column is unavailable', err);
        });
    }

    // ── Open / close ────────────────────────────────────────────────────────

    function setOpen(open, options = {}) {
        const host = root();
        const panel = drawer();
        const tab = tabButton();
        if (!host || !panel || !tab) return;
        if (open && state.suppressed) {
            // The next section opens it; here it returns when the booking panel closes.
            if (options.focus === false && sideChat()) state.steppedAside = true;
            return;
        }
        if (open === state.open) {
            if (open) panel.focus();
            return;
        }
        state.open = open;
        state.steppedAside = !open && options.stepAside === true;
        host.classList.toggle('is-open', open);
        tab.setAttribute('aria-expanded', open ? 'true' : 'false');
        panel.hidden = !open;
        const backdrop = host.querySelector('.crm-day-panel__backdrop');
        if (backdrop) backdrop.hidden = !open;
        if (open) {
            state.returnFocus = options.returnFocus || doc.activeElement;
            doc.addEventListener('keydown', onKeydown, true);
            doc.addEventListener('pointerdown', onOutsidePointer, true);
            if (options.focus !== false) panel.focus();
            if (state.tab === 'widgets') renderContent().catch(err => console.warn('[crm-day-panel] render failed', err));
        } else {
            state.renderToken += 1;
            saveDraftOnClose();
            doc.removeEventListener('keydown', onKeydown, true);
            doc.removeEventListener('pointerdown', onOutsidePointer, true);
            const target = state.returnFocus;
            state.returnFocus = null;
            if (options.restoreFocus !== false && !state.suppressed) {
                const usable = target && target !== doc.body && doc.contains(target) && !target.closest?.('[hidden]');
                if (usable) target.focus?.();
                // A phone hides the tab and may have closed the menu the panel was opened from.
                if (!usable || doc.activeElement !== target) tab.focus();
            }
        }
        global.CrmSideChat?.sync();
    }

    function toggle() {
        setOpen(!state.open, { returnFocus: tabButton() });
    }

    function onKeydown(event) {
        if (!state.open) return;
        if (!isOverlayDialog() && (event.key !== 'Escape' || !drawer()?.contains(event.target))) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (state.draft && !state.draft.saving) showWidgets();
            else setOpen(false);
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
        if (!state.open || !isOverlayDialog()) return;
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
        const bookingOpen = isBookingPanelOpen();
        const beside = bookingOpen && Boolean(sideChat()?.fitsBeside(doc.getElementById('bookingPanel')));
        const suppressed = bookingOpen && !beside;
        const host = root();
        state.suppressed = suppressed;
        host?.classList.toggle('is-suppressed', suppressed);
        host?.classList.toggle('is-beside-booking', beside);
        if (beside) host.style.setProperty('--crm-side-tab-right', `${doc.getElementById('bookingPanel').offsetWidth}px`);
        if (suppressed && state.open) setOpen(false, { restoreFocus: false, stepAside: Boolean(sideChat()) });
        else if (!suppressed && state.steppedAside && sideChat()) setOpen(true, { focus: false });
        else global.CrmSideChat?.sync();
    }

    function watchBookingPanel() {
        const panel = doc.getElementById('bookingPanel');
        if (!panel || typeof global.MutationObserver !== 'function') return;
        state.bookingObserver = new global.MutationObserver(syncBookingPanel);
        state.bookingObserver.observe(panel, { attributes: true, attributeFilter: ['class', 'hidden'] });
        global.addEventListener('resize', syncBookingPanel);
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
        if (state.open && state.tab === 'widgets' && !state.draft) renderContent().catch(() => {});
    }

    function onContextChanged() {
        state.config = null;
        if (state.open && state.tab === 'widgets') renderContent().catch(() => {});
    }

    function onAuthCleared() {
        clearCache();
        destroy();
    }

    function onClick(event) {
        const target = event.target;
        if (!target?.closest) return;
        const control = target.closest('[data-type]');
        if (target.closest('[data-crm-day-panel-toggle]')) {
            event.preventDefault();
            toggle();
        } else if (target.closest('[data-crm-day-panel-edit]')) {
            openEditor();
        } else if (control?.matches('[data-crm-day-panel-switch]')) {
            toggleDraftWidget(control.dataset.type);
        } else if (control?.matches('[data-crm-day-panel-move]')) {
            moveDraftWidget(control.dataset.type, control.dataset.crmDayPanelMove);
        } else if (target.closest('[data-crm-day-panel-done]')) {
            finishEditing().catch(err => console.warn('[crm-day-panel] render failed', err));
        } else if (target.closest('[data-crm-day-panel-restore]')) {
            restoreRoleSet();
        } else if (target.closest('[data-crm-day-panel-close]')) {
            event.preventDefault();
            setOpen(false);
        }
    }

    function init() {
        if (isDashboardPage() || isExcludedPage()) {
            // No widgets here. The chat may still stand beside the page.
            return isExcludedPage(CHAT_PATHS) || !global.matchMedia?.(SIDE_CHAT_MEDIA).matches ? false : mount({ tab: false });
        }
        return mount();
    }

    // The menu opens the panel on every page but the dashboard. Pages without the edge tab
    // (EXCLUDED_PATHS) get the drawer alone.
    function open(options = {}) {
        if (isDashboardPage()) return false;
        if (!state.mounted) mount({ tab: false });
        setTab('widgets');
        setOpen(true, { returnFocus: options?.returnFocus || null });
        return state.open;
    }

    function mount({ tab = true } = {}) {
        if (state.mounted || !doc?.body) return false;
        if (doc.body.classList.contains('auth-screen')) return false;
        if (root()) return false;
        STYLES.forEach(ensureStylesheet);
        const host = doc.createElement('div');
        host.id = ROOT_ID;
        host.className = 'crm-day-panel';
        host.innerHTML = shellMarkup();
        host.classList.toggle('is-tabless', !tab);
        host.addEventListener('click', onClick);
        doc.body.appendChild(host);
        state.mounted = true;
        global.addEventListener('crm:tasks-updated', onTasksUpdated);
        global.addEventListener('crm:auth-cleared', onAuthCleared);
        ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'roleSwitched']
            .forEach(name => global.addEventListener(name, onContextChanged));
        watchBookingPanel();
        if (!isExcludedPage(CHAT_PATHS) && typeof global.matchMedia === 'function') {
            state.sideMedia = global.matchMedia(SIDE_CHAT_MEDIA);
            state.sideMedia.addEventListener?.('change', attachSideChat);
            attachSideChat();
        }
        return true;
    }

    function destroy() {
        leaveEditor();
        if (state.open) setOpen(false, { restoreFocus: false });
        global.CrmSideChat?.detach();
        state.sideMedia?.removeEventListener?.('change', attachSideChat);
        state.sideMedia = null;
        state.tab = 'widgets';
        state.steppedAside = false;
        global.removeEventListener('resize', syncBookingPanel);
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
        open,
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
