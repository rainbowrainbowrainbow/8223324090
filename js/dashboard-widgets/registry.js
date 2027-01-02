/**
 * js/dashboard-widgets/registry.js — shared dashboard widget registry (D-18, D-36).
 *
 * The one global of the widget layer is `window.DashboardWidgets`. This file creates it and holds:
 * - the widget catalog served by GET /api/dashboard/config (`widgetCatalog`): titles, sizes, retired flags,
 *   per-user availability and role defaults. The client keeps no role data of its own;
 * - renderer registration (`register`) and the render entry point (`render`) used by the dashboard and
 *   by any other surface (the future «Мій день» drawer);
 * - access helpers (effective role, capability checks) and small formatting helpers shared by renderers.
 *
 * Renderer contract: `render(container, data, { density: 'full' | 'compact', actions })`.
 * `actions` is the global object that inline handlers call (default `DashboardPage`).
 */
(function initDashboardWidgetRegistry(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};

    const WIDGET_SIZES = Object.freeze(['standard', 'wide', 'full']);
    const DENSITIES = Object.freeze(['full', 'compact']);
    // Widgets that show booking value; they also need the real `view_revenue` capability.
    const REVENUE_TYPES = Object.freeze(['finance_today', 'reports_today', 'director_pnl']);
    const SCHEDULE_TYPES = Object.freeze(['my_schedule', 'staff_today']);

    const renderers = new Map();
    let catalog = null;

    // ── Catalog (server-owned) ─────────────────────────────────────────────

    function setCatalog(widgetCatalog) {
        if (!widgetCatalog || typeof widgetCatalog !== 'object' || !Array.isArray(widgetCatalog.registry)) {
            catalog = null;
            return null;
        }
        const entries = new Map();
        widgetCatalog.registry.forEach(item => {
            const type = String(item?.type || '').trim();
            if (!type) return;
            entries.set(type, Object.freeze({
                type,
                title: String(item.title || type),
                icon: item.icon || '',
                defaultSize: WIDGET_SIZES.includes(item.defaultSize) ? item.defaultSize : 'standard',
                sizes: Array.isArray(item.sizes) ? item.sizes.filter(size => WIDGET_SIZES.includes(size)) : [...WIDGET_SIZES],
                retired: item.retired === true,
                available: item.available !== false
            }));
        });
        const roleDefaults = {};
        Object.entries(widgetCatalog.roleDefaults || {}).forEach(([role, widgets]) => {
            if (Array.isArray(widgets)) roleDefaults[role] = widgets.map(String);
        });
        const retired = new Set([
            ...(Array.isArray(widgetCatalog.retired) ? widgetCatalog.retired.map(String) : []),
            ...[...entries.values()].filter(entry => entry.retired).map(entry => entry.type)
        ]);
        catalog = {
            entries,
            roleDefaults,
            defaults: Array.isArray(widgetCatalog.defaults) ? widgetCatalog.defaults.map(String) : [],
            retired
        };
        return catalog;
    }

    function hasCatalog() {
        return catalog !== null;
    }

    function catalogEntry(type) {
        return catalog?.entries.get(type) || null;
    }

    // A type is known when this client can render it and the server catalog (if loaded) does not retire it.
    function isKnown(type) {
        if (!type || !renderers.has(type)) return false;
        if (!catalog) return true;
        if (catalog.retired.has(type)) return false;
        return catalog.entries.size === 0 || catalog.entries.has(type);
    }

    function types() {
        const ordered = catalog && catalog.entries.size
            ? [...catalog.entries.keys(), ...renderers.keys()]
            : [...renderers.keys()];
        return [...new Set(ordered)].filter(isKnown);
    }

    function title(type) {
        return catalogEntry(type)?.title || renderers.get(type)?.title || type;
    }

    function defaultSize(type) {
        return catalogEntry(type)?.defaultSize || 'standard';
    }

    function filterKnown(widgets) {
        return Array.isArray(widgets) ? widgets.map(String).filter(isKnown) : [];
    }

    function roleDefaults(role) {
        if (!catalog) return [];
        const list = catalog.roleDefaults[role] || catalog.roleDefaults._default || catalog.defaults;
        return [...new Set(filterKnown(list))];
    }

    function defaults() {
        return catalog ? [...new Set(filterKnown(catalog.defaults))] : [];
    }

    // ── Access ─────────────────────────────────────────────────────────────

    // The account role: the one the server computed `available` for.
    function realRole() {
        const user = global.AppState?.currentUser || {};
        return (typeof global.getRealUserRole === 'function' ? global.getRealUserRole(user) : '') || user.role || '';
    }

    function effectiveRole() {
        const shellRole = global.RolePreview?.getEffectiveRole?.() || (typeof global.getUserRole === 'function' ? global.getUserRole() : '');
        return shellRole || global.AppState?.currentUser?.role || 'manager';
    }

    function canUseAction(action, type = 'action') {
        const resolver = global.resolveCapability;
        const user = global.AppState?.currentUser;
        if (typeof resolver !== 'function' || !user) return false;

        try {
            const realDecision = resolver(user, action, {
                type,
                previewRole: ''
            });
            if (realDecision?.allowed !== true) return false;

            const previewRole = String(global.RolePreview?.getPreviewRole?.() || '').trim();
            if (!previewRole) return true;
            return resolver(user, action, {
                type,
                previewRole,
                ignoreServer: true
            })?.allowed === true;
        } catch (err) {
            console.warn(`[dashboard] Capability resolution failed for ${action}:`, err);
            return false;
        }
    }

    function canViewRevenue() {
        return canUseAction('view_revenue');
    }

    function canReadSchedule() {
        const resolver = global.resolveCapability;
        if (typeof resolver !== 'function') return true;
        const user = global.AppState?.currentUser;
        return resolver(user, 'hr.schedule.view', { type: 'action' }).allowed
            && resolver(user, '/staff', { type: 'page' }).source !== 'explicit_deny';
    }

    // Widget -> registry capability (AC-24/AC-26), mirroring services/dashboardWidgetAccess.js.
    // The dashboard page registers its DASHBOARD_WIDGET_CAPABILITIES map; null means open to everyone.
    let capabilities = null;

    function setCapabilities(map) {
        capabilities = map && typeof map === 'object' ? map : null;
    }

    // Server answer from GET /api/dashboard/config (`widgetAccess`); null until it is loaded.
    let widgetAccess = null;

    function setWidgetAccess(list) {
        widgetAccess = Array.isArray(list) ? new Set(list.map(String)) : null;
    }

    // The registry capability for a widget: a string, null (open to everyone) or undefined (unknown).
    function capability(type) {
        return capabilities && Object.prototype.hasOwnProperty.call(capabilities, type) ? capabilities[type] : undefined;
    }

    /**
     * Whether the widget may be shown. The server decides for the account: `widgetAccess` and
     * `widgetCatalog.registry[].available` both come from services/dashboardWidgetAccess.js.
     * Without a server answer, or while a role preview is active, the widget's registry capability
     * is resolved on the client. Schedule read and revenue capabilities are checked on top.
     * `role` is kept for callers; access follows rights, not role names.
     */
    function isAvailable(type, role = effectiveRole()) {
        if (!isKnown(type)) return false;
        if (SCHEDULE_TYPES.includes(type) && !canReadSchedule()) return false;
        if (REVENUE_TYPES.includes(type) && !canViewRevenue()) return false;
        const entry = catalogEntry(type);
        if (entry && entry.available === false) return false;
        if (widgetAccess && !widgetAccess.has(type)) return false;
        const required = capability(type);
        // Without a client capability map the server answer (or its 403) decides.
        if (required === undefined) return !capabilities;
        if (!required) return true;
        const previewRole = String(global.RolePreview?.getPreviewRole?.() || '').trim();
        if ((widgetAccess || catalog) && !previewRole) return true;
        return canUseAction(required, required.startsWith('/') ? 'page' : 'action');
    }

    // ── Renderers ──────────────────────────────────────────────────────────

    function register(type, render, meta = {}) {
        if (!type || typeof render !== 'function') return;
        const source = meta.source && typeof meta.source.path === 'function' ? Object.freeze({
            path: meta.source.path,
            business: meta.source.business || '',
            parse: typeof meta.source.parse === 'function' ? meta.source.parse : (json => json?.data || {})
        }) : null;
        renderers.set(type, { render, title: meta.title || '', family: meta.family || '', source });
    }

    // A widget may read an existing API as is instead of /api/dashboard/widgets/:type:
    // source.path() returns the API path, source.parse(json) maps the raw answer to the widget payload,
    // source.business names the only business this address knows.
    function source(type) {
        return renderers.get(type)?.source || null;
    }

    function normalizeOptions(options = {}) {
        return {
            ...options,
            density: DENSITIES.includes(options.density) ? options.density : 'full',
            actions: options.actions || 'DashboardPage'
        };
    }

    function render(type, container, data, options = {}) {
        if (!container) return;
        const renderer = renderers.get(type);
        const opts = normalizeOptions(options);
        // `dw` scopes the widget design tokens (css/dashboard-widgets.css) on any surface.
        container.classList?.add('dw');
        if (opts.density === 'compact') container.classList?.add('live-compact');
        if (!renderer) {
            container.innerHTML = '<div class="widget-empty">Невідомий віджет</div>';
            return;
        }
        renderer.render(container, data || {}, opts);
    }

    // ── Shared helpers ─────────────────────────────────────────────────────

    // Safe in text and in quoted attribute values (D-27): quotes are escaped too.
    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function escapeJsString(str) {
        return String(str || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '');
    }

    function formatCurrency(amount) {
        if (amount == null || !Number.isFinite(Number(amount))) return '—';
        return new Intl.NumberFormat('uk-UA', { minimumFractionDigits: Number.isInteger(Number(amount)) ? 0 : 2, maximumFractionDigits: 2 }).format(Number(amount));
    }

    function formatUkrainianCount(count, forms) {
        const value = Math.abs(Number(count || 0));
        const mod10 = value % 10;
        const mod100 = value % 100;
        if (mod10 === 1 && mod100 !== 11) return `${count} ${forms[0]}`;
        if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} ${forms[1]}`;
        return `${count} ${forms[2]}`;
    }

    function getKyivDateKey(date = new Date()) {
        try {
            return new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Europe/Kyiv',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            }).format(date);
        } catch {
            return new Date(date).toISOString().slice(0, 10);
        }
    }

    function scopedApiUrl(path) {
        const apiUrl = global.CrmBusinessContext?.apiUrl;
        return typeof apiUrl === 'function' ? apiUrl(path) : path;
    }

    function hrefWithParams(href, params = {}) {
        try {
            const url = new URL(String(href || '/sales-funnel'), global.location.origin);
            Object.entries(params || {}).forEach(([key, value]) => {
                const clean = String(value || '').trim();
                if (clean) url.searchParams.set(key, clean);
                else url.searchParams.delete(key);
            });
            return `${url.pathname}${url.search}${url.hash}`;
        } catch {
            return href || '/sales-funnel';
        }
    }

    function businessScopeKey() {
        const context = global.CrmBusinessContext;
        let current = '';
        let scope = {};
        try {
            current = typeof context?.current === 'function' ? context.current() : '';
            scope = typeof context?.scope === 'function' ? (context.scope() || {}) : {};
        } catch {}
        return {
            current: String(current || ''),
            mode: String(scope.mode || ''),
            activeContext: String(scope.activeContext || ''),
            selectedContexts: Array.isArray(scope.selectedContexts)
                ? scope.selectedContexts.map(value => String(value || '')).filter(Boolean)
                : []
        };
    }

    function formatBusinessScopeLabel(meta = {}) {
        const scope = meta.businessScope || businessScopeKey();
        const selected = Array.isArray(scope.selectedContexts)
            ? scope.selectedContexts.map(value => String(value || '').trim()).filter(Boolean)
            : [];
        if (scope.mode === 'all') return 'усі бізнеси';
        if (scope.mode === 'multi' && selected.length > 1) return `${selected.length} бізнеси`;
        const raw = String(scope.activeContext || selected[0] || '').trim();
        const labels = {
            event_genix: 'Event Genix',
            eventgenix: 'Event Genix',
            dar: 'DAR',
            park: 'Парк'
        };
        if (raw && labels[raw.toLowerCase()]) return labels[raw.toLowerCase()];
        return raw ? raw.replace(/[_-]+/g, ' ') : 'поточний бізнес';
    }

    function formatPeriodLabel(period = {}) {
        const key = String(period.date || '').slice(0, 10);
        if (!key) return 'Поточний період';
        if (key === getKyivDateKey()) return 'Сьогодні';
        try {
            return new Date(`${key}T12:00:00`).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' });
        } catch {
            return key;
        }
    }

    // D-27: only same-origin relative paths ("/x", not "//host", no backslashes or control characters).
    function safeHref(href, fallback = '/') {
        const raw = String(href ?? '').trim();
        if (/^\/(?![\/\\])/.test(raw) && !/[\\\u0000-\u001f\u007f]/.test(raw)) return raw;
        return fallback;
    }

    // One small stroke icon set for widget rows and states (D-24: no emoji in renderers).
    const ICON_PATHS = Object.freeze({
        alert: '<path d="m12 3 10 18H2z"/><path d="M12 10v4m0 3v.5"/>',
        info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-9v.5"/>',
        check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
        clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
        calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4m8-4v4M3 10h18"/>',
        task: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="m9 12 2 2 4-4"/>',
        user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1"/>',
        users: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-2a6 6 0 0 1 12 0v2m1-16a3 3 0 0 1 0 6m5 10v-2a6 6 0 0 0-3-5"/>',
        box: '<path d="m3 7 9-4 9 4v10l-9 4-9-4z"/><path d="m3 7 9 4 9-4M12 11v10"/>',
        cash: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="3"/>',
        funnel: '<path d="M3 4h18l-7 8v7l-4 2v-9z"/>',
        doc: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7m-7 4h5"/>',
        cake: '<path d="M4 21h16v-8H4z"/><path d="M4 16c2 1 4 1 6 0s4-1 6 0 3 1 4 0M12 13V9m0-3v.5"/>',
        medical: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 8v8M8 12h8"/>',
        vacation: '<path d="M12 3a9 9 0 0 1 9 9H3a9 9 0 0 1 9-9z"/><path d="M12 12v7a2 2 0 0 0 4 0"/>',
        message: '<path d="M21 12a8 8 0 0 1-12 7l-5 2 2-5a8 8 0 1 1 15-4z"/>',
        camera: '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><path d="M17 7v.5"/>',
        globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18"/>',
        phone: '<path d="M5 4h4l2 5-3 2a11 11 0 0 0 5 5l2-3 5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
        broom: '<path d="m14 4-4 10M6 14h8l2 6H4z"/>',
        frown: '<circle cx="12" cy="12" r="9"/><path d="M8 16c2-2 6-2 8 0M9 10h.01M15 10h.01"/>',
        play: '<circle cx="12" cy="12" r="9"/><path d="m10 8 6 4-6 4z"/>',
        leaf: '<path d="M5 19c0-8 6-14 15-14 0 9-6 15-14 15H5z"/><path d="m5 19 7-7"/>',
        chevron: '<path d="m9 6 6 6-6 6"/>',
        sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
        cloud: '<path d="M6 18a4 4 0 1 1 1-8 6 6 0 0 1 11 1 4 4 0 0 1 0 7H6z"/>',
        rain: '<path d="M6 15a4 4 0 1 1 1-8 6 6 0 0 1 11 1 4 4 0 0 1 0 7H6z"/><path d="M8 18v3m4-3v3m4-3v3"/>',
        snow: '<path d="M6 15a4 4 0 1 1 1-8 6 6 0 0 1 11 1 4 4 0 0 1 0 7H6z"/><path d="M8 19h.01M12 21h.01M16 19h.01"/>',
        storm: '<path d="M6 15a4 4 0 1 1 1-8 6 6 0 0 1 11 1 4 4 0 0 1 0 7H6z"/><path d="m13 16-2 3h3l-2 3"/>',
        fog: '<path d="M4 9h16M4 13h16M6 17h12"/>',
        wind: '<path d="M3 8h10a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h7"/>',
        megaphone: '<path d="m3 9 15-5v16L3 15z"/><path d="m6 16 2 6m13-12v4"/>'
    });

    function icon(name, options = {}) {
        const size = Number(options.size) || 16;
        const label = options.label ? ` role="img" aria-label="${escapeHtml(options.label)}"` : ' aria-hidden="true"';
        return `<svg class="dw-icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" focusable="false"${label}>${ICON_PATHS[name] || ICON_PATHS.info}</svg>`;
    }

    // ── Shared markup primitives (D-24) ────────────────────────────────────
    // Every text argument is escaped here; *Html arguments are trusted markup built by renderers.

    function attrs(map = {}) {
        return Object.entries(map)
            .filter(([, value]) => value !== undefined && value !== null && value !== false)
            .map(([key, value]) => (value === true ? ` ${key}` : ` ${key}="${escapeHtml(String(value))}"`))
            .join('');
    }

    function tone(value) {
        return ['danger', 'warning', 'info', 'ok'].includes(value) ? value : '';
    }

    function uiRow(options = {}) {
        const leading = options.avatar
            ? `<span class="dw-avatar" aria-hidden="true">${escapeHtml(options.avatar)}</span>`
            : (options.icon ? `<span class="dw-row__icon">${icon(options.icon)}</span>` : (options.leadingHtml || ''));
        const titleHtml = options.titleHtml || `<span class="dw-row__title">${escapeHtml(options.title || '')}</span>`;
        const meta = Array.isArray(options.meta) ? options.meta.filter(Boolean) : [];
        const metaHtml = options.metaHtml || (meta.length ? `<span class="dw-row__meta">${meta.map(item => `<span>${escapeHtml(item)}</span>`).join('')}</span>` : '');
        const asideHtml = options.asideHtml || (options.aside ? `<span class="dw-row__aside">${escapeHtml(options.aside)}</span>` : '');
        const className = ['dw-row', options.className || '', options.muted ? 'is-muted' : ''].filter(Boolean).join(' ');
        const common = { class: className, 'data-tone': tone(options.tone) || null, ...(options.attrs || {}) };
        // `besideHtml` is a second action of the row; it stands next to the link, never inside it.
        const item = options.besideHtml ? '<li class="dw-with-write">' : '<li>';
        const end = `${options.besideHtml || ''}</li>`;
        const inner = `${leading}<span class="dw-row__main">${titleHtml}${metaHtml}${options.extraHtml || ''}</span>${asideHtml}`;
        if (options.href) {
            return `${item}<a${attrs({ ...common, href: safeHref(options.href, options.fallbackHref || '/'), 'aria-label': options.label || null })}>${inner}<span class="dw-row__chevron">${icon('chevron')}</span></a>${end}`;
        }
        if (options.onclick) {
            return `${item}<button type="button"${attrs({ ...common, onclick: options.onclick, 'aria-label': options.label || null })}>${inner}</button>${end}`;
        }
        return `${item}<div${attrs(common)}>${inner}</div>${end}`;
    }

    function uiList(rows = [], options = {}) {
        return `<ul${attrs({ class: ['dw-list', options.className || ''].filter(Boolean).join(' '), 'aria-label': options.label || null })}>${rows.join('')}</ul>`;
    }

    function uiStat(options = {}) {
        const inner = `<span class="dw-stat__value">${options.valueHtml || escapeHtml(String(options.value ?? '—'))}</span><span class="dw-stat__label">${escapeHtml(options.label || '')}</span>`;
        const common = { class: ['dw-stat', options.className || ''].filter(Boolean).join(' '), 'data-tone': tone(options.tone) || null, title: options.title || null };
        return options.href
            ? `<a${attrs({ ...common, href: safeHref(options.href) })}>${inner}</a>`
            : `<div${attrs(common)}>${inner}</div>`;
    }

    function uiBadge(text, toneName = '') {
        return `<span${attrs({ class: 'dw-badge', 'data-tone': tone(toneName) || null })}>${escapeHtml(text)}</span>`;
    }

    function uiFooter(options = {}) {
        const more = Number(options.moreCount || 0);
        const label = more > 0 ? `Ще ${more} →` : (options.label || 'Відкрити →');
        const link = options.href ? `<a class="dw-link dw-link--more" href="${escapeHtml(safeHref(options.href))}">${escapeHtml(label)}</a>` : '';
        const note = options.noteHtml || (options.note ? `<span>${escapeHtml(options.note)}</span>` : '');
        return note || link ? `<div class="dw-footer">${note}${link}</div>` : '';
    }

    function uiEmpty(text, options = {}) {
        const title = options.title ? `<strong>${escapeHtml(options.title)}</strong>` : '';
        return `<div class="dw-empty widget-empty">${icon(options.icon || 'check')}<span>${title}${escapeHtml(text || '')}</span></div>`;
    }

    function initials(name) {
        return String(name || '?').trim().split(/\s+/).map(part => part[0] || '').join('').slice(0, 2) || '?';
    }

    function iconSvg(key) {
        const paths = {
            my_focus: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M17 7l4-4M17 3v4h4"/>',
            nearest_event: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 11h18m-13 5h4"/>',
            quick_stats: '<path d="M4 20V10m8 10V4m8 16v-7"/>',
            funnel: '<path d="M3 4h18l-7 8v7l-4 2v-9z"/>',
            tasks: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 3h6v4H9m0 6 2 2 4-4"/>',
            staff_today: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3m1-16a3 3 0 0 1 0 6m3 10v-3a6 6 0 0 0-3-5"/>',
            event_risk_summary: '<path d="m12 3 10 18H2zM12 9v5m0 3v1"/>',
            weather: '<path d="M6 19a4 4 0 1 1 1-8 6 6 0 0 1 11 1 4 4 0 0 1 0 8H6z"/>',
            currency: '<path d="M16 6H9a4 4 0 0 0 0 8h6a4 4 0 0 1 0 8H6M12 2v20"/>',
            announcements: '<path d="m3 9 15-5v16L3 15zm3 7 2 6m13-12v4"/>'
        };
        const aliases = { day_timeline: 'nearest_event', afisha_today: 'announcements', bookings_today: 'nearest_event', my_schedule: 'nearest_event', team_tasks: 'tasks', team_online: 'staff_today', hr_overview: 'staff_today', leads_new: 'funnel', alerts: 'event_risk_summary', exceptions: 'event_risk_summary', finance_today: 'quick_stats', director_pnl: 'quick_stats' };
        return '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (paths[key] || paths[aliases[key]] || '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>') + '</svg>';
    }

    DW.registry = Object.freeze({
        WIDGET_SIZES,
        DENSITIES,
        REVENUE_TYPES,
        setCatalog,
        hasCatalog,
        isKnown,
        isAvailable,
        setWidgetAccess,
        setCapabilities,
        capability,
        types,
        title,
        defaultSize,
        roleDefaults,
        defaults,
        filterKnown,
        register,
        source,
        render
    });

    DW.access = Object.freeze({
        realRole,
        effectiveRole,
        canUseAction,
        canViewRevenue,
        canReadSchedule
    });

    DW.ui = Object.freeze({
        attrs,
        tone,
        row: uiRow,
        list: uiList,
        stat: uiStat,
        badge: uiBadge,
        footer: uiFooter,
        empty: uiEmpty,
        initials
    });

    DW.util = Object.freeze({
        escapeHtml,
        escapeJsString,
        formatCurrency,
        formatUkrainianCount,
        getKyivDateKey,
        scopedApiUrl,
        hrefWithParams,
        businessScopeKey,
        formatBusinessScopeLabel,
        formatPeriodLabel,
        iconSvg,
        icon,
        ICON_NAMES: Object.freeze(Object.keys(ICON_PATHS)),
        safeHref
    });
})(typeof window !== 'undefined' ? window : globalThis);
