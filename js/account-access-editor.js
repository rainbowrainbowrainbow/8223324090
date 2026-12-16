/* Account access editor. Access-specific UI; intentionally independent from formModal.
 *
 * Access audit 2026-12-11 (stream S8): the server "explain" result
 * (GET /api/users/:id/effective-access) is the only truth shown as "Зараз". The client resolver
 * is used only as a labelled forecast for unsaved changes. Membership businesses open by default
 * and say that the account level does not apply there (AC-28). */
(function accountAccessEditorModule(global) {
    'use strict';

    const TAB_DEFINITIONS = [
        ['overview', 'Огляд'],
        ['access', 'Доступи'],
        ['roles', 'Ролі'],
        ['businesses', 'Бізнеси'],
        ['history', 'Історія']
    ];
    const FILTER_DEFINITIONS = [
        ['all', 'Усі доступи'],
        ['custom', 'Налаштовані окремо'],
        ['changed', 'Змінені в чернетці'],
        ['critical', 'Лише критичні'],
        ['denied', 'Немає доступу'],
        ['warnings', 'З попередженнями']
    ];
    const HISTORY_DIRECTIONS = [
        ['target', 'Зміни цієї людини'],
        ['actor', 'Що змінювала ця людина'],
        ['all', 'Усе']
    ];
    const ORGANIZATION_ROLE_LABELS = { member: 'Учасник', admin: 'Адміністратор організації', owner: 'Власник' };
    const MODE_LABELS = { inherited: 'Успадковано', allow: 'Дозволено окремо', deny: 'Заборонено окремо' };
    const REASON_TEXT = {
        granted_by_role_preset: 'Є за роллю',
        listed_in_explicit_allow: 'Дозволено окремо',
        listed_in_explicit_deny: 'Заборонено окремо',
        no_matching_grant: 'Роль цього не дає, окремого дозволу немає',
        explicit_allow_disabled: 'Окремий дозвіл не діє: цей доступ дає лише роль',
        non_delegable_explicit_allow_ignored: 'Окремий дозвіл не діє: право дає лише основна роль',
        implied_by_action: 'Входить у ширше право',
        unknown_capability: 'Невідомий або застарілий ключ доступу',
        active_business_membership_required: 'Немає активного членства в цьому бізнесі',
        business_context_required: 'Доступно лише в іншому бізнесі',
        business_context_unavailable: 'Цей бізнес недоступний користувачу',
        account_inactive: 'Акаунт деактивовано'
    };
    const SOURCE_TEXT = {
        explicit_deny: 'Заборонено окремо',
        explicit_allow: 'Дозволено окремо',
        role_preset: 'Є за роллю',
        implied: 'Входить у ширше право',
        default_deny: 'Роль цього не дає, окремого дозволу немає'
    };
    const RISK_LABELS = { critical: 'Критично', high: 'Важливо' };
    const FOCUSABLE_SELECTOR = [
        'a[href]', 'button:not([disabled])', 'input:not([disabled])',
        'select:not([disabled])', 'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])'
    ].join(',');

    function uniqueStrings(value) {
        const list = Array.isArray(value) ? value : [];
        return Array.from(new Set(list.map(item => String(item || '').trim()).filter(Boolean)));
    }

    function pageCanonicalMap(pages = []) {
        const mapping = Object.create(null);
        pages.forEach(page => {
            const canonical = String(page?.canonicalPath || page?.key || '').trim();
            if (!canonical) return;
            [page.key, canonical, ...(Array.isArray(page.aliases) ? page.aliases : [])].forEach(value => {
                const raw = String(value || '').trim();
                if (!raw) return;
                mapping[raw] = canonical;
                const withoutHash = raw.split('#')[0].split('?')[0].replace(/\/$/, '') || '/';
                mapping[withoutHash] = canonical;
            });
        });
        return mapping;
    }

    function canonicalPageList(value, mapping = {}) {
        return uniqueStrings(value).map(item => {
            const withoutHash = item.split('#')[0].split('?')[0].replace(/\/$/, '') || '/';
            return mapping[item] || mapping[withoutHash] || item;
        }).filter(Boolean).filter((item, index, list) => list.indexOf(item) === index);
    }

    function normalizeState(value = {}, config = {}) {
        const pageMapping = config.pageCanonicalMap || config;
        const businesses = uniqueStrings(value.businessContexts || value.business_contexts);
        const fallbackBusiness = businesses[0] || 'event_genix';
        const pageDenylist = canonicalPageList(value.pageDenylist || value.page_denylist, pageMapping);
        const actionDenylist = uniqueStrings(value.actionDenylist || value.action_denylist);
        return {
            role: String(value.role || (config.membershipScope ? '' : 'animator')),
            extraRoles: uniqueStrings(value.extraRoles || value.extra_roles).filter(role => role !== value.role),
            pageAllowlist: canonicalPageList(value.pageAllowlist || value.page_allowlist, pageMapping).filter(key => !pageDenylist.includes(key)),
            pageDenylist,
            actionAllowlist: uniqueStrings(value.actionAllowlist || value.action_allowlist).filter(key => !actionDenylist.includes(key)),
            actionDenylist,
            businessContexts: businesses.length ? businesses : [fallbackBusiness],
            defaultBusinessContext: String(value.defaultBusinessContext || value.default_business_context || fallbackBusiness),
            ...(config.membershipScope ? {
                isDefault: value.isDefault === true,
                isActive: value.isActive === true,
                organizationRole: String(value.organizationRole || '')
            } : {})
        };
    }

    function cloneState(value, config = {}) {
        return normalizeState(JSON.parse(JSON.stringify(value || {})), config);
    }

    function stableState(value, config = {}) {
        const state = normalizeState(value, config);
        return JSON.stringify({
            role: state.role,
            extraRoles: state.extraRoles.slice().sort(),
            pageAllowlist: state.pageAllowlist.slice().sort(),
            pageDenylist: state.pageDenylist.slice().sort(),
            actionAllowlist: state.actionAllowlist.slice().sort(),
            actionDenylist: state.actionDenylist.slice().sort(),
            businessContexts: state.businessContexts.slice().sort(),
            defaultBusinessContext: state.defaultBusinessContext,
            ...(config.membershipScope ? { isDefault: state.isDefault, isActive: state.isActive, organizationRole: state.organizationRole } : {})
        });
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function capabilityId(definition) {
        return `${definition.type}:${definition.key}`;
    }

    function domId(value) {
        return String(value || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    }

    function allowSupported(definition) {
        return definition.explicitAllow !== false && (definition.type === 'page' || definition.delegable !== false);
    }

    function capabilityMode(state, definition) {
        const key = definition.key;
        if (definition.type === 'page') {
            if (state.pageDenylist.includes(key)) return 'deny';
            return state.pageAllowlist.includes(key) ? 'allow' : 'inherited';
        }
        if (state.actionDenylist.includes(key)) return 'deny';
        if (state.actionAllowlist.includes(key)) return 'allow';
        return 'inherited';
    }

    function setCapabilityMode(state, definition, mode, config = {}) {
        const next = cloneState(state, config);
        const key = definition.key;
        if (definition.type === 'page') {
            next.pageAllowlist = next.pageAllowlist.filter(item => item !== key);
            next.pageDenylist = next.pageDenylist.filter(item => item !== key);
            if (mode === 'allow' && definition.explicitAllow !== false) next.pageAllowlist.push(key);
            if (mode === 'deny') next.pageDenylist.push(key);
            return normalizeState(next, config);
        }
        next.actionAllowlist = next.actionAllowlist.filter(item => item !== key);
        next.actionDenylist = next.actionDenylist.filter(item => item !== key);
        if (mode === 'allow' && definition.delegable !== false && definition.explicitAllow !== false) next.actionAllowlist.push(key);
        if (mode === 'deny') next.actionDenylist.push(key);
        return normalizeState(next, config);
    }

    function effectiveUser(baseUser, state) {
        return {
            ...(baseUser || {}),
            role: state.role,
            roles: [state.role, ...state.extraRoles],
            extraRoles: state.extraRoles,
            extra_roles: state.extraRoles,
            pageAllowlist: state.pageAllowlist,
            page_allowlist: state.pageAllowlist,
            pageDenylist: state.pageDenylist,
            page_denylist: state.pageDenylist,
            actionAllowlist: state.actionAllowlist,
            action_allowlist: state.actionAllowlist,
            actionDenylist: state.actionDenylist,
            action_denylist: state.actionDenylist
        };
    }

    function fallbackDecision(state, definition) {
        const roles = [state.role, ...state.extraRoles];
        const allowedRoles = Array.isArray(definition.defaultRoles) ? definition.defaultRoles : [];
        const mode = capabilityMode(state, definition);
        if (mode === 'deny') return { allowed: false, source: 'explicit_deny', sourceRole: null, reason: 'listed_in_explicit_deny' };
        if (mode === 'allow' && definition.delegable !== false && definition.explicitAllow !== false) return { allowed: true, source: 'explicit_allow', sourceRole: null, reason: 'listed_in_explicit_allow' };
        const candidates = definition.type === 'action' && definition.delegable === false ? [state.role] : roles;
        const sourceRole = candidates.find(role => allowedRoles.includes(role));
        if (sourceRole) return { allowed: true, source: 'role_preset', sourceRole, reason: 'granted_by_role_preset' };
        if (mode === 'allow') return { allowed: false, source: 'default_deny', sourceRole: null, reason: definition.delegable === false ? 'non_delegable_explicit_allow_ignored' : 'explicit_allow_disabled' };
        return { allowed: false, source: 'default_deny', sourceRole: null, reason: 'no_matching_grant' };
    }

    function decisionFor(config, state, definition) {
        if (typeof config.resolveCapability !== 'function') return fallbackDecision(state, definition);
        return config.resolveCapability(effectiveUser(config.user, state), definition.key, {
            type: definition.type,
            ignoreServer: true,
            primaryRole: state.role,
            roles: [state.role, ...state.extraRoles]
        });
    }

    function roleLabel(role, labels = {}) {
        return labels[role] || role;
    }

    // One Ukrainian sentence for a decision (server explain item or client forecast).
    function reasonSentence(decision, labels = {}) {
        if (!decision) return '';
        const role = decision.sourceRole ? `«${roleLabel(decision.sourceRole, labels)}»` : '';
        if (decision.source === 'role_preset' && role) return `Є за роллю ${role}`;
        if (decision.source === 'implied') {
            const parent = decision.impliedBy?.label || decision.impliedBy?.key || decision.impliedBy;
            return parent ? `Входить у «${parent}»${role ? ` (роль ${role})` : ''}` : SOURCE_TEXT.implied;
        }
        return decision.reasonLabel || REASON_TEXT[decision.reason] || SOURCE_TEXT[decision.source] || 'Причина невідома';
    }

    function decisionSummary(decision, labels) {
        return `${decision?.allowed ? 'Доступ є' : 'Доступу немає'} · ${reasonSentence(decision, labels)}`;
    }

    function modeLabel(mode) {
        return MODE_LABELS[mode] || MODE_LABELS.inherited;
    }

    function renderEffectiveDiff(model, changes) {
        if (!changes.length) return '';
        return '<h4>Що зміниться у фактичному доступі</h4><ul class="aae-effective-diff" data-effective-diff>'
            + changes.slice(0, 30).map(change => `<li><strong>${escapeHtml(change.definition.label || change.definition.key)}</strong>${riskBadge(change.definition)}`
                + `<span>Налаштування: ${escapeHtml(modeLabel(change.previousMode))} → ${escapeHtml(modeLabel(change.nextMode))}</span>`
                + `<span>Результат: ${escapeHtml(decisionSummary(change.previous, model.config.roleLabels))} → ${escapeHtml(decisionSummary(change.next, model.config.roleLabels))}</span>`
                + '</li>').join('')
            + (changes.length > 30 ? `<li>Ще ${changes.length - 30} змін — дивіться вкладку «Доступи», фільтр «Змінені в чернетці».</li>` : '')
            + '</ul>';
    }

    function renderGroupPreview(model, items) {
        const pending = model.pendingGroupAction;
        const token = items.map(item => item.type + ':' + item.key).join('|');
        if (!pending || pending.token !== token) return '';
        const critical = pending.effectiveChanges.filter(change => change.definition.risk === 'critical').length;
        return `<div class="aae-group-preview" data-group-preview role="status" aria-live="polite"><span><strong>Попередній перегляд:</strong> «${escapeHtml(modeLabel(pending.mode))}» для ${pending.changedCount} доступів; фактичний результат зміниться для ${pending.effectiveChanges.length}.${critical ? ` Серед них критичних: ${critical} — їх треба буде підтвердити під час збереження.` : ''}</span><div><button type="button" data-action="cancel-group-action">Скасувати</button><button type="button" class="aae-primary" data-action="apply-group-action">Застосувати до чернетки</button></div></div>`;
    }

    function fieldDiff(before, after) {
        const fields = [
            ['role', 'Основна роль'], ['extraRoles', 'Додаткові ролі'],
            ['pageAllowlist', 'Окремо дозволені розділи'], ['pageDenylist', 'Окремо заборонені розділи'], ['actionAllowlist', 'Окремо дозволені дії'],
            ['actionDenylist', 'Окремо заборонені дії'], ['businessContexts', 'Бізнеси'],
            ['defaultBusinessContext', 'Бізнес за замовчуванням'], ['isDefault', 'Основний бізнес організації'],
            ['isActive', 'Членство активне'], ['organizationRole', 'Роль в організації']
        ];
        const valueForDiff = value => Array.isArray(value)
            ? uniqueStrings(value).slice().sort().join(', ') || '—'
            : value === true ? 'так' : value === false ? 'ні' : value == null || value === '' ? '—' : String(value);
        return fields.map(([key, label]) => {
            const previous = valueForDiff(before[key]);
            const next = valueForDiff(after[key]);
            return previous === next ? null : { key, label, before: previous, after: next };
        }).filter(Boolean);
    }

    function effectiveDiff(config, before, after) {
        // Speed: an untouched draft cannot change any decision; skip ~2 resolves per right on every render.
        if (before === after || JSON.stringify(before) === JSON.stringify(after)) return [];
        return config.capabilities.map(definition => {
            const previous = decisionFor(config, before, definition);
            const next = decisionFor(config, after, definition);
            const previousMode = capabilityMode(before, definition);
            const nextMode = capabilityMode(after, definition);
            const decisionChanged = previous.allowed !== next.allowed
                || previous.source !== next.source
                || previous.sourceRole !== next.sourceRole;
            return previousMode === nextMode && !decisionChanged
                ? null
                : { definition, previous, next, previousMode, nextMode };
        }).filter(Boolean);
    }

    function previewGroupAction(config, state, definitions, mode, group = '') {
        let nextState = cloneState(state, config);
        let changedCount = 0;
        definitions.forEach(definition => {
            const beforeMode = capabilityMode(nextState, definition);
            nextState = setCapabilityMode(nextState, definition, mode, config);
            if (beforeMode !== capabilityMode(nextState, definition)) changedCount += 1;
        });
        const effectiveChanges = effectiveDiff(config, state, nextState);
        return {
            group,
            mode,
            token: definitions.map(item => item.type + ':' + item.key).join('|'),
            definitions: definitions.map(item => ({ key: item.key, type: item.type })),
            nextState,
            changedCount,
            effectiveChanges
        };
    }

    function catalogCapabilities(options) {
        const items = Array.isArray(options.catalog?.items) ? options.catalog.items : null;
        if (items) {
            return {
                pages: items.filter(item => item.type === 'page'),
                actions: items.filter(item => item.type === 'action')
            };
        }
        return { pages: options.pages || [], actions: options.actions || [] };
    }

    function createModel(options = {}) {
        const source = catalogCapabilities(options);
        const pages = source.pages.map(item => ({ ...item, type: 'page', group: item.group || 'Розділи' }));
        const actions = source.actions.map(item => ({ ...item, type: 'action', group: item.group || 'Інші дії' }));
        const config = { ...options, capabilities: [...pages, ...actions], pageCanonicalMap: pageCanonicalMap(pages) };
        config.capabilityByKey = new Map(config.capabilities.map(definition => [capabilityId(definition), definition]));
        const initial = normalizeState(options.initial || options.user || {}, config);
        const model = {
            config,
            initial,
            accountInitial: cloneState(initial, config),
            draft: cloneState(initial, config),
            scope: 'account',
            accessProfile: null,
            businessRows: [],
            profileLoading: false,
            profileError: '',
            pendingScope: null,
            activeTab: 'overview',
            search: '',
            filter: 'all',
            pendingPreset: null,
            pendingGroupAction: null,
            confirmClose: false,
            review: null,
            saving: false,
            saveError: '',
            explain: null,
            explainKey: '',
            explainIndex: new Map(),
            explainLoading: false,
            explainError: '',
            explainBusiness: '',
            history: { direction: 'target', items: null, loading: false, error: '' },
            isDirty() { return stableState(this.initial, config) !== stableState(this.draft, config); },
            decision(definition, state = this.draft) { return decisionFor(config, state, definition); },
            setMode(definition, mode) { this.draft = setCapabilityMode(this.draft, definition, mode, config); },
            diff(state = this.draft) { return fieldDiff(this.initial, state); },
            effectiveDiff(state = this.draft) { return effectiveDiff(config, this.initial, state); },
            previewGroup(definitions, mode, group) { return previewGroupAction(config, this.draft, definitions, mode, group); },
            serverItem(definition) { return serverItem(this, definition); }
        };
        if (options.accessProfile) applyAccessProfile(model, options.accessProfile);
        return model;
    }

    function selectedBusiness(model) {
        return model.businessRows.find(row => row.scope === model.scope) || null;
    }

    function canEditDraft(model) {
        if (model.profileLoading || model.saving) return false;
        const business = selectedBusiness(model);
        return business
            ? business.canEdit === true && business.status === 'active' && model.draft.isActive === true
            : model.accessProfile?.canEditAccount !== false && model.config.canEditAccount !== false;
    }

    function explainBusinessFor(model) {
        const business = selectedBusiness(model);
        return business ? business.contextKey : (model.explainBusiness || '');
    }

    function currentExplainKey(model) {
        return `${model.scope}|${explainBusinessFor(model)}`;
    }

    function serverItem(model, definition) {
        if (!model.explain || model.explainKey !== currentExplainKey(model)) return null;
        return model.explainIndex.get(capabilityId(definition)) || null;
    }

    function applyExplain(model, key, explain) {
        model.explain = explain;
        model.explainKey = key;
        model.explainIndex = new Map((explain?.items || []).map(item => [item.id, item]));
        model.explainLoading = false;
        model.explainError = '';
    }

    function switchScope(model, scope) {
        const business = model.businessRows.find(row => row.scope === scope);
        if (scope !== 'account' && !business) return false;
        if (scope === 'account' && (model.accessProfile?.canEditAccount === false || model.config.canEditAccount === false)) return false;
        model.scope = scope;
        model.config.membershipScope = Boolean(business);
        model.initial = business ? normalizeState({
            ...(business.membership || {}),
            role: business.membership?.role || '',
            businessContexts: [business.contextKey],
            defaultBusinessContext: business.contextKey
        }, model.config) : cloneState(model.accountInitial, model.config);
        model.draft = cloneState(model.initial, model.config);
        model.pendingPreset = null;
        model.pendingGroupAction = null;
        model.confirmClose = false;
        model.review = null;
        model.pendingScope = null;
        model.saveError = '';
        model.search = '';
        model.filter = 'all';
        return true;
    }

    function requestScope(model, scope) {
        if (scope === model.scope) return true;
        if (model.isDirty()) {
            model.pendingScope = scope;
            model.confirmClose = true;
            return false;
        }
        return switchScope(model, scope);
    }

    function preferredBusinessRow(model) {
        const preferred = uniqueStrings(model.config.preferBusinessContexts || []);
        for (const contextKey of preferred) {
            const row = model.businessRows.find(item => item.contextKey === contextKey && item.status === 'active');
            if (row) return row;
        }
        return null;
    }

    function applyAccessProfile(model, profile) {
        const targetId = Number(model.config.user?.id || 0);
        if (!profile || !Array.isArray(profile.organizations) || (targetId && Number(profile.userId) !== targetId)) {
            throw new Error('Профіль доступу не відповідає вибраному акаунту');
        }
        model.accessProfile = profile;
        model.businessRows = profile.organizations.flatMap(organization => (organization.businesses || [])
            .filter(business => business.accessMode === 'membership')
            .map(business => ({ ...business, organizationId: organization.id, organizationName: organization.name,
                scope: `business:${organization.id}:${business.id}` })));
        model.profileLoading = false;
        model.profileError = '';
        if (profile.canEditAccount === false || model.config.canEditAccount === false) {
            const first = preferredBusinessRow(model)
                || model.businessRows.find(row => row.canEdit && row.status === 'active') || model.businessRows[0];
            if (first) switchScope(model, first.scope);
            else model.activeTab = 'businesses';
            return;
        }
        // AC-28: open the business the owner is working in when membership applies there.
        const preferred = preferredBusinessRow(model);
        if (preferred && model.scope === 'account' && !model.isDirty()) switchScope(model, preferred.scope);
    }

    async function accessRequest(model, url, method = 'GET', body) {
        const headers = typeof global.getAuthHeaders === 'function' ? global.getAuthHeaders(true) : { 'Content-Type': 'application/json' };
        Object.keys(headers).forEach(key => {
            if (['x-business-context', 'x-business-scope', 'x-business-contexts'].includes(key.toLowerCase())) delete headers[key];
        });
        const request = { method, headers, authBusinessScope: false, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
        const fetcher = global.apiFetchWithAuthRetry || global.fetch;
        if (typeof fetcher !== 'function') throw new Error('API доступу недоступне. Оновіть сторінку.');
        const response = await fetcher.call(global, url, request);
        if (!response) throw new Error('Сесію змінено. Оновіть профіль доступу.');
        const result = await response.json().catch(() => ({}));
        if (!response.ok || result.success === false) {
            const error = new Error(result.error || `Не вдалося оновити доступ (HTTP ${response.status})`);
            error.status = response.status;
            error.code = result.code || null;
            throw error;
        }
        return result;
    }

    /**
     * Speed (live QA 2026-12-16): start the business-access profile and the server explain together,
     * while the caller still loads the account workspace, instead of three sequential waves.
     * The explain is fetched for the business the editor most likely opens (the first preferred
     * context); the editor uses it only when it asks for exactly that business, otherwise it fetches.
     * Same endpoints and headers as the editor itself, so the results are identical.
     */
    function prefetch(options = {}) {
        const userId = options.userId ?? options.user?.id;
        if (!userId || options.explain === false) return null;
        const explainBusiness = uniqueStrings(options.preferBusinessContexts || [])[0] || '';
        const settle = promise => {
            const entry = { settled: false, result: null };
            entry.promise = promise.then(value => ({ value }), error => ({ error }))
                .then(result => { entry.settled = true; entry.result = result; return result; });
            return entry;
        };
        const query = explainBusiness ? `?business=${encodeURIComponent(explainBusiness)}` : '';
        return {
            userId: String(userId),
            explainBusiness,
            profile: settle(accessRequest(null, `/api/organizations/members/${encodeURIComponent(userId)}/access-profile`)),
            explain: settle(accessRequest(null, `/api/users/${encodeURIComponent(userId)}/effective-access${query}`))
        };
    }

    function globalSaveState(model) {
        const draft = cloneState(model.draft, model.config);
        const locked = new Set(model.accessProfile?.membershipContextKeys || []);
        const initial = model.accountInitial;
        if (model.config.canEditBusinesses === false || (model.config.user?.id && !model.accessProfile)) {
            draft.businessContexts = initial.businessContexts.slice();
            draft.defaultBusinessContext = initial.defaultBusinessContext;
        } else {
            draft.businessContexts = uniqueStrings([
                ...draft.businessContexts.filter(key => !locked.has(key)),
                ...initial.businessContexts.filter(key => locked.has(key))
            ]);
            if (locked.has(draft.defaultBusinessContext) && draft.defaultBusinessContext !== initial.defaultBusinessContext) {
                draft.defaultBusinessContext = initial.defaultBusinessContext;
            }
        }
        return draft;
    }

    async function saveDraft(model) {
        if (model.profileLoading) throw new Error('Дочекайтеся завантаження профілю доступу.');
        const business = selectedBusiness(model);
        if (!business) {
            if (model.accessProfile?.canEditAccount === false || model.config.canEditAccount === false) throw new Error('Зміна глобального доступу недоступна.');
            if (typeof model.config.onSave !== 'function') throw new Error('Збереження доступу акаунта недоступне.');
            const state = globalSaveState(model);
            const response = await model.config.onSave(state);
            if (response === false || response?.success === false) throw new Error(response?.error || 'Не вдалося зберегти доступ');
            return { saved: true, scope: 'account', state, response };
        }
        const path = `/api/organizations/${encodeURIComponent(business.organizationId)}/members/${encodeURIComponent(model.config.user.id)}`;
        if (!model.draft.isActive) {
            if (!business.membership?.isActive || !business.canDeactivate) throw new Error('Деактивація цього членства недоступна.');
            const response = await accessRequest(model, `${path}/${encodeURIComponent(business.id)}`, 'DELETE');
            return { saved: true, scope: 'business', businessId: business.id, businessLabel: business.label || business.contextKey, deactivated: true, response };
        }
        if (!business.canEdit || business.status !== 'active') throw new Error('Зміна доступу до цього бізнесу недоступна.');
        const draft = model.draft;
        const inheritedCreatorRole = draft.role === 'creator' && model.initial.role === 'creator';
        const inheritedCreatorExtras = draft.extraRoles.includes('creator')
            && JSON.stringify(draft.extraRoles.slice().sort()) === JSON.stringify(model.initial.extraRoles.slice().sort());
        if (!draft.role || (draft.role === 'creator' && !inheritedCreatorRole)
            || (draft.extraRoles.includes('creator') && !inheritedCreatorExtras)) throw new Error('Оберіть бізнес-роль без платформного creator-доступу.');
        const body = { businessId: business.id, ...(!inheritedCreatorRole ? { role: draft.role } : {}),
            ...(!inheritedCreatorExtras ? { extraRoles: draft.extraRoles } : {}),
            pageAllowlist: draft.pageAllowlist, pageDenylist: draft.pageDenylist,
            actionAllowlist: draft.actionAllowlist, actionDenylist: draft.actionDenylist, isDefault: draft.isDefault };
        if (business.canManageOrganizationRole && draft.organizationRole && draft.organizationRole !== model.initial.organizationRole) {
            body.organizationRole = draft.organizationRole;
        }
        if (business.membership) {
            const compare = value => JSON.stringify(Array.isArray(value) ? value.slice().sort() : value);
            Object.keys(body).forEach(key => {
                if (key !== 'businessId' && compare(body[key]) === compare(model.initial[key])) delete body[key];
            });
        }
        const response = await accessRequest(model, path, 'PUT', body);
        return { saved: true, scope: 'business', businessId: business.id, businessLabel: business.label || business.contextKey, state: cloneState(draft, model.config), response };
    }

    function rolesChanged(model) {
        return model.initial.role !== model.draft.role
            || JSON.stringify(model.initial.extraRoles.slice().sort()) !== JSON.stringify(model.draft.extraRoles.slice().sort());
    }

    function cardChanged(model, definition) {
        return capabilityMode(model.initial, definition) !== capabilityMode(model.draft, definition) || rolesChanged(model);
    }

    function forecastDiffers(model, definition) {
        if (!cardChanged(model, definition)) return false;
        const before = model.decision(definition, model.initial);
        const after = model.decision(definition);
        return capabilityMode(model.initial, definition) !== capabilityMode(model.draft, definition)
            || before.allowed !== after.allowed || before.source !== after.source || before.sourceRole !== after.sourceRole;
    }

    // Draft-only warnings for changed cards; saved state uses the server's warnings.
    function draftWarnings(model, definition, decision) {
        const warnings = [];
        const mode = capabilityMode(model.draft, definition);
        if (mode === 'allow' && !allowSupported(definition)) {
            warnings.push('Збережений окремий дозвіл не діє: цей доступ дає лише роль.');
        }
        if (mode === 'allow' && allowSupported(definition)) {
            const roleOnly = fallbackDecision({ ...model.draft, pageAllowlist: [], actionAllowlist: [] }, definition);
            if (roleOnly.allowed) warnings.push('Окремий дозвіл зайвий: роль уже дає цей доступ.');
        }
        if (decision.allowed && Array.isArray(definition.dependsOn)) {
            const missing = definition.dependsOn.filter(ref => {
                const dependency = model.config.capabilityByKey.get(`action:${ref.key}`);
                return dependency && !model.decision(dependency).allowed;
            });
            if (missing.length) warnings.push(`Не працюватиме без: ${missing.map(ref => `«${ref.label || ref.key}»`).join(', ')}.`);
        }
        return warnings;
    }

    function cardWarnings(model, definition) {
        const server = model.serverItem(definition);
        if (forecastDiffers(model, definition) || !server) return draftWarnings(model, definition, model.decision(definition));
        return (server.warnings || []).map(warning => warning.text);
    }

    function effectiveAllowed(model, definition) {
        const server = model.serverItem(definition);
        if (server && !forecastDiffers(model, definition)) return server.allowed;
        return model.decision(definition).allowed;
    }

    function capabilityMatches(model, definition) {
        const query = model.search.trim().toLocaleLowerCase('uk');
        const filter = model.filter;
        if (filter === 'custom' && capabilityMode(model.draft, definition) === 'inherited') return false;
        if (filter === 'changed' && capabilityMode(model.initial, definition) === capabilityMode(model.draft, definition)
            && !forecastDiffers(model, definition)) return false;
        if (filter === 'critical' && definition.risk !== 'critical') return false;
        if (filter === 'denied' && effectiveAllowed(model, definition)) return false;
        if (filter === 'warnings' && !cardWarnings(model, definition).length) return false;
        if (!query) return true;
        const server = model.serverItem(definition);
        return [definition.key, definition.label, definition.group, ...(definition.hrTabs || []),
            ...(server?.narrowing || []).map(entry => entry.text)]
            .some(value => String(value || '').toLocaleLowerCase('uk').includes(query));
    }

    function riskBadge(definition) {
        return definition.risk === 'critical' ? `<span class="aae-risk is-critical">${RISK_LABELS.critical}</span>` : '';
    }

    function refList(refs) {
        return refs.map(ref => `«${escapeHtml(ref.label || ref.key)}»`).join(', ');
    }

    function renderCapabilityHints(model, definition, server) {
        const hints = [];
        if (Array.isArray(definition.impliedBy) && definition.impliedBy.length) hints.push(`Входить у ширше право ${refList(definition.impliedBy)}: хто має його, має й цей доступ.`);
        if (Array.isArray(definition.implies) && definition.implies.length) hints.push(`Разом із цим доступом людина отримує ${refList(definition.implies)}.`);
        if (Array.isArray(definition.dependsOn) && definition.dependsOn.length) hints.push(`Працює лише разом з ${refList(definition.dependsOn)}.`);
        if (Array.isArray(definition.hrTabs) && definition.hrTabs.length) hints.push(`Вкладки HR: ${definition.hrTabs.map(escapeHtml).join(', ')}.`);
        if (Array.isArray(definition.narrowedBy) && definition.narrowedBy.length && !(server?.narrowing || []).length) {
            hints.push(`Сервер може звузити: ${definition.narrowedBy.map(ref => escapeHtml(ref.label || ref.key)).join(', ')}.`);
        }
        if (definition.narrowingNote) hints.push(escapeHtml(definition.narrowingNote));
        const narrowing = (server?.narrowing || []).map(entry => `<li class="${entry.narrowed ? 'is-narrowed' : ''}">${escapeHtml(entry.text)}</li>`);
        if (!hints.length && !narrowing.length) return '';
        return `<ul class="aae-hints">${narrowing.join('')}${hints.map(hint => `<li>${hint}</li>`).join('')}</ul>`;
    }

    function renderCapabilityStatus(model, definition, server) {
        const labels = model.config.roleLabels;
        const changed = forecastDiffers(model, definition);
        if (server) {
            const origin = server.origin === 'business_membership' ? ' · за членством у бізнесі' : '';
            const current = `<div class="aae-effective ${server.allowed ? 'is-allowed' : 'is-denied'}" data-effective-source="server">
                <span>Зараз: ${server.allowed ? 'доступ є' : 'доступу немає'}</span><small>${escapeHtml(reasonSentence(server, labels))}${origin}</small></div>`;
            if (!changed) return current;
            const forecast = model.decision(definition);
            return `${current}<div class="aae-effective is-forecast ${forecast.allowed ? 'is-allowed' : 'is-denied'}" data-effective-source="forecast">
                <span>Після збереження (прогноз): ${forecast.allowed ? 'доступ є' : 'доступу немає'}</span><small>${escapeHtml(reasonSentence(forecast, labels))}</small></div>`;
        }
        const decision = model.decision(definition);
        return `<div class="aae-effective is-forecast ${decision.allowed ? 'is-allowed' : 'is-denied'}" data-effective-source="forecast">
            <span>${changed ? 'Після збереження (прогноз)' : 'За налаштуваннями'}: ${decision.allowed ? 'доступ є' : 'доступу немає'}</span><small>${escapeHtml(reasonSentence(decision, labels))}</small></div>`;
    }

    function renderCapabilityCard(model, definition) {
        const mode = capabilityMode(model.draft, definition);
        const server = model.serverItem(definition);
        const denySupported = definition.type === 'page' || definition.type === 'action';
        const editable = canEditDraft(model);
        const canAllow = allowSupported(definition);
        const id = domId(capabilityId(definition));
        const lockId = `aaeLock-${id}`;
        const warnings = cardWarnings(model, definition);
        const notes = server && !forecastDiffers(model, definition) ? (server.notes || []) : [];
        const lockReason = !editable ? editLockReason(model) : '';
        const describedBy = [!canAllow ? lockId : '', lockReason ? 'aaeEditLock' : ''].filter(Boolean).join(' ');
        const roleOnlyReason = definition.roleOnlyReason || (definition.type === 'action' && definition.delegable === false
            ? 'Дає лише основна роль: окремо делегувати це право не можна.'
            : 'Дає лише роль: окремий дозвіл для цього доступу не діє.');
        return `<article class="aae-capability ${definition.risk === 'critical' ? 'is-critical' : ''}" data-capability="${escapeHtml(definition.key)}" data-type="${definition.type}" aria-labelledby="aaeCap-${id}">
            <div class="aae-capability-copy">
                <div class="aae-capability-title"><strong id="aaeCap-${id}">${escapeHtml(definition.label || definition.key)}</strong>${riskBadge(definition)}<code>${escapeHtml(definition.key)}</code></div>
                ${renderCapabilityStatus(model, definition, server)}
                ${warnings.length ? `<ul class="aae-warnings">${warnings.map(text => `<li>${escapeHtml(text)}</li>`).join('')}</ul>` : ''}
                ${notes.length ? `<ul class="aae-notes">${notes.map(note => `<li>${escapeHtml(note.text)}</li>`).join('')}</ul>` : ''}
                ${renderCapabilityHints(model, definition, server)}
            </div>
            <div class="aae-control">
                <div class="aae-segmented ${canAllow ? '' : 'is-role-only'}" role="group" aria-label="Налаштування: ${escapeHtml(definition.label || definition.key)}" ${describedBy ? `aria-describedby="${describedBy}"` : ''}>
                    <button type="button" data-mode="inherited" aria-pressed="${mode === 'inherited'}" ${editable ? '' : 'disabled'}>Успадковано</button>
                    ${canAllow ? `<button type="button" data-mode="allow" aria-pressed="${mode === 'allow'}" ${editable ? '' : 'disabled'}>Дозволити</button>` : ''}
                    <button type="button" data-mode="deny" aria-pressed="${mode === 'deny'}" ${denySupported && editable ? '' : 'disabled'}>Заборонити</button>
                </div>
                ${canAllow ? '' : `<p class="aae-role-only" id="${lockId}"><strong>Лише через роль.</strong> ${escapeHtml(roleOnlyReason)}</p>`}
            </div>
        </article>`;
    }

    function editLockReason(model) {
        if (model.saving) return 'Збереження триває.';
        if (model.profileLoading) return 'Дочекайтеся завантаження профілю доступу.';
        const business = selectedBusiness(model);
        if (business && !business.canEdit) return 'Вам доступний лише перегляд цього членства.';
        if (business && business.status !== 'active') return 'Бізнес деактивований.';
        if (business && !model.draft.isActive) return 'Членство не активне: увімкніть його у вкладці «Бізнеси».';
        if (!business) return 'Зміна доступу акаунта вам недоступна.';
        return '';
    }

    function groupedDefinitions(model, definitions) {
        const groups = new Map();
        definitions.forEach(definition => {
            const group = definition.group || (definition.type === 'page' ? 'Розділи' : 'Інші дії');
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push(definition);
        });
        return groups;
    }

    function renderCapabilityWorkspace(model) {
        const definitions = model.config.capabilities.filter(definition => capabilityMatches(model, definition));
        if (!definitions.length) return '<div class="aae-empty" role="status">Нічого не знайдено. Змініть пошук або фільтр.</div>';
        const editable = canEditDraft(model);
        return `<p class="aae-result-count" role="status" aria-live="polite">Показано ${definitions.length} із ${model.config.capabilities.length} доступів.</p>`
            + Array.from(groupedDefinitions(model, definitions).entries()).map(([group, items]) => {
                const critical = items.filter(item => item.risk === 'critical').length;
                const groupId = domId(`group-${group}`);
                return `<section class="aae-group" data-group="${escapeHtml(group)}" aria-labelledby="aae-${groupId}">
            <header><div><h3 id="aae-${groupId}">${escapeHtml(group)}</h3><span>${items.length} ${pluralUk(items.length, 'доступ', 'доступи', 'доступів')}${critical ? ` · критичних: ${critical}` : ''}</span></div>
                <div class="aae-group-actions" role="group" aria-label="Для всієї групи: ${escapeHtml(group)}">
                    <button type="button" data-group-mode="allow" ${editable ? '' : 'disabled'}>Дозволити все</button>
                    <button type="button" data-group-mode="deny" ${editable ? '' : 'disabled'}>Заборонити все</button>
                    <button type="button" data-group-mode="inherited" ${editable ? '' : 'disabled'}>Скинути</button>
                </div>
            </header>
            ${renderGroupPreview(model, items)}
            <div class="aae-capability-list">${items.map(item => renderCapabilityCard(model, item)).join('')}</div>
        </section>`;
            }).join('');
    }

    function businessOptionLabel(option) {
        return `${option.label}${option.accessMode === 'membership' ? ' · членство' : ''}`;
    }

    function renderMembershipBanner(model) {
        const business = selectedBusiness(model);
        const explain = model.explain && model.explainKey === currentExplainKey(model) ? model.explain : null;
        const options = explain?.businessOptions || [];
        if (business) {
            return `<div class="aae-banner is-membership" role="note" data-membership-banner><strong>Тут діє членство в бізнесі «${escapeHtml(business.label || business.contextKey)}».</strong>
                <p>Роль і винятки акаунта в цьому бізнесі не застосовуються. Зміни збережуться в членство цього бізнесу.</p></div>`;
        }
        const membershipBusinesses = options.filter(option => option.accessMode === 'membership');
        const rows = model.businessRows.filter(row => membershipBusinesses.some(option => option.key === row.contextKey) || !options.length);
        if (!membershipBusinesses.length && !model.businessRows.length) return '';
        const names = membershipBusinesses.length
            ? membershipBusinesses.map(option => `«${escapeHtml(option.label)}»`).join(', ')
            : model.businessRows.map(row => `«${escapeHtml(row.label || row.contextKey)}»`).join(', ');
        const viewingMembership = explain?.membershipOverridesAccount === true;
        return `<div class="aae-banner is-warning" role="note" data-membership-banner><strong>${viewingMembership
            ? 'У вибраному бізнесі налаштування акаунта не діють — там діє членство.'
            : `У бізнесах ${names} діє членство: налаштування акаунта там не застосовуються.`}</strong>
            <p>Щоб змінити доступ у такому бізнесі, відкрийте його членство.</p>
            ${rows.length ? `<div class="aae-banner-actions">${rows.map(row => `<button type="button" data-business-scope="${escapeHtml(row.scope)}" ${model.saving ? 'disabled' : ''}>Відкрити «${escapeHtml(row.label || row.contextKey)}»</button>`).join('')}</div>` : ''}</div>`;
    }

    function renderExplainState(model) {
        if (!model.config.user?.id || model.config.explain === false) {
            return '<p class="aae-explain-note">Фактичний доступ з сервера тут недоступний. Нижче — прогноз за налаштуваннями.</p>';
        }
        if (model.explainLoading) return '<p class="aae-explain-note" role="status">Перевіряю фактичний доступ на сервері…</p>';
        if (model.explainError) {
            return `<p class="aae-explain-note is-error" role="alert">${escapeHtml(model.explainError)} <button type="button" data-action="retry-explain">Повторити</button></p>`;
        }
        return '';
    }

    function renderExplainBusinessPicker(model) {
        const explain = model.explain && model.explainKey === currentExplainKey(model) ? model.explain : null;
        if (selectedBusiness(model) || !explain || (explain.businessOptions || []).length < 2) return '';
        return `<label class="aae-field aae-explain-business"><span>Перевірити фактичний доступ у бізнесі</span><select data-explain-business ${model.explainLoading ? 'disabled' : ''}>${explain.businessOptions.map(option => `<option value="${escapeHtml(option.key)}" ${option.key === explain.requestedBusinessContext ? 'selected' : ''}>${escapeHtml(businessOptionLabel(option))}</option>`).join('')}</select></label>`;
    }

    function renderExplainOverview(model) {
        const explain = model.explain && model.explainKey === currentExplainKey(model) ? model.explain : null;
        if (!explain) return '';
        const labels = model.config.roleLabels || {};
        const status = explain.status?.state !== 'ready'
            ? `<div class="aae-banner is-danger" role="note"><strong>У цьому бізнесі людина зараз не має доступу.</strong><p>${escapeHtml(explain.status?.label || 'Причина невідома')}</p></div>` : '';
        const role = explain.effective?.role ? roleLabel(explain.effective.role, labels) : '—';
        const extra = (explain.effective?.extraRoles || []).map(item => roleLabel(item, labels));
        const scopes = Object.values(explain.scopes || {}).filter(Boolean);
        const hidden = (explain.hrTabs || []).filter(tab => !tab.visible);
        const visible = (explain.hrTabs || []).filter(tab => tab.visible);
        const warningItems = (explain.items || []).filter(item => item.warnings?.length);
        return `${status}<section class="aae-explain" aria-labelledby="aaeExplainTitle">
            <h3 id="aaeExplainTitle">Що людина може зараз і чому</h3>
            <p>Діюча роль: <strong>${escapeHtml(role)}</strong>${extra.length ? ` · додаткові: ${escapeHtml(extra.join(', '))}` : ''}${explain.membershipOverridesAccount ? ' · за членством у бізнесі' : ' · за налаштуваннями акаунта'}.</p>
            ${scopes.length ? `<h4>Обсяг роботи</h4><ul class="aae-scope-list">${scopes.map(scope => `<li>${escapeHtml(scope.text)}</li>`).join('')}</ul>` : ''}
            ${explain.hrTabs?.length ? `<h4>Вкладки HR</h4><p>Бачить: ${visible.length ? escapeHtml(visible.map(tab => tab.label).join(', ')) : 'жодної'}.</p>${hidden.length ? `<ul class="aae-hr-tabs">${hidden.map(tab => `<li>Не бачить «${escapeHtml(tab.label)}»: немає ${tab.missing.map(ref => `«${escapeHtml(ref.label)}»`).join(', ')}.</li>`).join('')}</ul>` : ''}` : ''}
            ${warningItems.length ? `<h4>Попередження</h4><ul class="aae-warnings">${warningItems.slice(0, 12).map(item => {
                const definition = model.config.capabilityByKey.get(item.id);
                return `<li><strong>${escapeHtml(definition?.label || item.id)}:</strong> ${escapeHtml(item.warnings.map(warning => warning.text).join(' '))}</li>`;
            }).join('')}</ul>${warningItems.length > 12 ? `<p>Ще ${warningItems.length - 12} — фільтр «З попередженнями» у вкладці «Доступи».</p>` : ''}` : ''}
        </section>`;
    }

    function renderOverview(model) {
        const explainReady = Boolean(model.explain && model.explainKey === currentExplainKey(model));
        const decisions = model.config.capabilities.map(definition => ({ definition, allowed: effectiveAllowed(model, definition) }));
        const allowed = decisions.filter(item => item.allowed).length;
        const denied = decisions.length - allowed;
        const explicitAllow = model.draft.pageAllowlist.length + model.draft.actionAllowlist.length;
        const explicitDeny = model.draft.pageDenylist.length + model.draft.actionDenylist.length;
        const changes = model.diff();
        const effectiveChanges = model.effectiveDiff();
        const pending = model.pendingPreset;
        const warnings = explainReady ? model.explain.counts?.warnings || 0 : 0;
        return `${renderMembershipBanner(model)}${renderExplainState(model)}${renderExplainBusinessPicker(model)}
        <div class="aae-overview-grid">
            <section class="aae-summary-card"><span>${explainReady ? 'Фактично дозволено' : 'Дозволено за налаштуваннями'}</span><strong>${allowed}</strong><small>із ${decisions.length} доступів</small></section>
            <section class="aae-summary-card is-denied"><span>Немає доступу</span><strong>${denied}</strong><small>разом із тим, чого не дає роль</small></section>
            <section class="aae-summary-card"><span>Окремі винятки</span><strong>${explicitAllow + explicitDeny}</strong><small>${explicitAllow} дозволів · ${explicitDeny} заборон</small></section>
            <section class="aae-summary-card ${warnings ? 'is-warning' : ''}"><span>Попередження</span><strong>${warnings}</strong><small>${changes.length ? `${changes.length} змін у чернетці` : 'чернетка без змін'}</small></section>
        </div>
        ${renderExplainOverview(model)}
        ${pending ? `<section class="aae-preset-preview" aria-labelledby="aaePresetPreviewTitle">
            <div><h3 id="aaePresetPreviewTitle">Шаблон: ${escapeHtml(pending.label)}</h3><p>${escapeHtml(pending.hint || 'Перевірте зміни перед застосуванням до чернетки.')}</p></div>
            <div class="aae-preset-actions"><button type="button" data-action="cancel-preset">Скасувати</button><button class="aae-primary" type="button" data-action="apply-preset">Застосувати до чернетки</button></div>
        </section>` : ''}
        <section class="aae-diff" aria-labelledby="aaeDiffTitle"><h3 id="aaeDiffTitle">Незбережені зміни</h3>
            ${changes.length ? `<div class="aae-diff-list">${changes.map(change => `<div><strong>${escapeHtml(change.label)}</strong><span>${escapeHtml(change.before)}</span><b aria-label="стане">→</b><span>${escapeHtml(change.after)}</span></div>`).join('')}</div>` : '<p class="aae-empty">Чернетка не відрізняється від збереженого доступу.</p>'}
            ${renderEffectiveDiff(model, effectiveChanges)}
        </section>`;
    }

    function renderRoles(model) {
        const business = selectedBusiness(model);
        const roleOptions = (model.config.roles || []).filter(role => !business || role.value !== 'creator');
        const disabled = canEditDraft(model) ? '' : 'disabled';
        const selected = new Set(model.draft.extraRoles);
        const extraLimit = model.draft.extraRoles.length >= 3;
        return `<section class="aae-form-section"><h3>Основна роль</h3><label class="aae-field"><span>${business ? 'Роль у вибраному бізнесі' : 'Роль акаунта'}</span><select data-field="role" ${disabled}>${business && !model.draft.role ? '<option value="" selected>Оберіть роль</option>' : ''}${business && model.draft.role === 'creator' ? '<option value="creator" selected disabled>Creator · успадкований доступ</option>' : ''}${roleOptions.map(role => `<option value="${escapeHtml(role.value)}" ${role.value === model.draft.role ? 'selected' : ''}>${escapeHtml(role.label)}</option>`).join('')}</select></label></section>
        <section class="aae-form-section"><h3>Додаткові ролі</h3><p id="aaeExtraRolesHint">Не більше трьох.${extraLimit ? ' Ліміт досягнуто: щоб додати іншу роль, спершу зніміть одну з вибраних.' : ''}</p><div class="aae-choice-grid" role="group" aria-describedby="aaeExtraRolesHint">${roleOptions.filter(role => role.value !== model.draft.role).map(role => `<label><input type="checkbox" data-extra-role value="${escapeHtml(role.value)}" ${selected.has(role.value) ? 'checked' : ''} ${disabled || (extraLimit && !selected.has(role.value)) ? 'disabled' : ''}><span>${escapeHtml(role.label)}</span></label>`).join('')}</div></section>
        ${business ? '<p>Роль і винятки застосовуються лише до вибраного бізнесу.</p>' : `<section class="aae-form-section"><h3>Шаблони ролей</h3><p>Шаблон спершу відкривається в «Огляді» як попередній перегляд і не змінює чернетку без окремого підтвердження.</p><div class="aae-preset-grid">${(model.config.presets || []).map((preset, index) => `<button type="button" data-preset="${index}" ${disabled}><strong>${escapeHtml(preset.label)}</strong><span>${escapeHtml(preset.hint || '')}</span></button>`).join('')}</div></section>`}`;
    }

    function renderBusinesses(model) {
        const business = selectedBusiness(model);
        if (model.profileLoading) return '<div class="aae-empty" role="status">Завантаження членств у бізнесах…</div>';
        const membershipList = model.accessProfile ? `<section class="aae-form-section"><h3>Членства в бізнесах</h3>${model.businessRows.length ? `<div class="aae-business-grid">${model.businessRows.map(row => `<article><strong>${escapeHtml(row.organizationName)} · ${escapeHtml(row.label || row.contextKey)}</strong><p>${row.status !== 'active' ? 'Бізнес деактивований' : row.membership?.isActive ? 'Членство активне' : row.membership ? 'Членство вимкнено' : 'Членства немає'}</p><button type="button" data-business-scope="${escapeHtml(row.scope)}" ${model.saving ? 'disabled' : ''} ${model.scope === row.scope ? 'aria-current="true"' : ''}>${model.scope === row.scope ? 'Відкрито зараз' : 'Відкрити доступ у цьому бізнесі'}</button></article>`).join('')}</div>` : '<p>Немає бізнесів із членством, якими ви можете керувати для цього акаунта.</p>'}</section>` : '';
        if (business) {
            const canToggle = business.membership?.isActive ? business.canDeactivate : business.canEdit && business.status === 'active';
            return `<section class="aae-form-section"><h3>${escapeHtml(business.label || business.contextKey)}</h3><p>${escapeHtml(business.organizationName)} · ${escapeHtml(business.contextKey)}</p>
                <div class="aae-choice-grid"><label><input type="checkbox" data-membership-active ${model.draft.isActive ? 'checked' : ''} ${canToggle && !model.saving ? '' : 'disabled'}><span>Членство активне</span></label>
                <label><input type="checkbox" data-membership-default ${model.draft.isDefault ? 'checked' : ''} ${canEditDraft(model) ? '' : 'disabled'}><span>Основний бізнес у цій організації</span></label></div>
                ${business.canManageOrganizationRole ? `<label class="aae-field"><span>Роль в організації</span><select data-organization-role ${canEditDraft(model) ? '' : 'disabled'}><option value="">Без зміни</option>${['member', 'admin', 'owner'].map(role => `<option value="${role}" ${model.draft.organizationRole === role ? 'selected' : ''}>${ORGANIZATION_ROLE_LABELS[role]}</option>`).join('')}</select></label>` : ''}
                <p>${!business.canEdit ? 'Вам доступний лише перегляд цього членства.' : !model.draft.isActive ? 'Увімкніть членство й оберіть роль у вкладці «Ролі». Вимкнення буде застосоване після збереження.' : 'Ролі й доступи в інших вкладках належать лише цьому бізнесу. Основний бізнес змінюється лише в межах цієї організації.'}</p></section>${membershipList}`;
        }
        if (model.config.canEditBusinesses === false) return `${membershipList}<div class="aae-empty">Ви не можете змінювати бізнеси цього акаунта.</div>`;
        const selected = new Set(model.draft.businessContexts);
        const locked = new Set(model.accessProfile?.membershipContextKeys || []);
        const unavailable = Boolean(model.config.user?.id && !model.accessProfile);
        return `${model.profileError ? `<p role="alert">${escapeHtml(model.profileError)} Бізнес-доступ тимчасово недоступний.</p>` : ''}${membershipList}<section class="aae-form-section"><h3>${model.accessProfile ? 'Бізнеси без членства (рівень акаунта)' : 'Доступні бізнеси'}</h3><p>${model.accessProfile ? 'Бізнеси з членством керуються окремо вище. Тут — бізнеси, де діють роль і винятки акаунта.' : 'Принаймні один бізнес має лишитися вибраним.'}</p><div class="aae-business-grid">${(model.config.businesses || []).map(item => {
            const disabled = unavailable || locked.has(item.key) || !canEditDraft(model);
            return `<article><label><input type="checkbox" data-business value="${escapeHtml(item.key)}" ${selected.has(item.key) ? 'checked' : ''} ${disabled ? 'disabled' : ''}><strong>${escapeHtml(item.label || item.key)}</strong></label>${locked.has(item.key) ? '<p>Доступ визначає членство</p>' : ''}<label class="aae-default-business"><input type="radio" name="aae-default-business" data-default-business value="${escapeHtml(item.key)}" ${model.draft.defaultBusinessContext === item.key ? 'checked' : ''} ${selected.has(item.key) && !disabled ? '' : 'disabled'}><span>За замовчуванням</span></label></article>`;
        }).join('')}</div></section>`;
    }

    function formatTime(value) {
        if (!value) return '';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return String(value);
        try {
            return date.toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
        } catch {
            return date.toISOString();
        }
    }

    function historyValue(model, change, value) {
        if (value == null || value === '') return '—';
        if (change.kind === 'role') return roleLabel(value, model.config.roleLabels);
        if (change.kind === 'flag') return value ? 'так' : 'ні';
        if (change.kind === 'text') return ORGANIZATION_ROLE_LABELS[value] || String(value);
        return String(value);
    }

    function historyItemLabel(model, change, item) {
        if (change.kind === 'roles') return roleLabel(item.key, model.config.roleLabels);
        return item.label || item.key;
    }

    function renderHistoryChange(model, change) {
        if (Array.isArray(change.added) || Array.isArray(change.removed)) {
            const added = (change.added || []).map(item => `<li class="is-added">+ ${escapeHtml(historyItemLabel(model, change, item))}</li>`);
            const removed = (change.removed || []).map(item => `<li class="is-removed">− ${escapeHtml(historyItemLabel(model, change, item))}</li>`);
            return `<li><strong>${escapeHtml(change.label)}</strong><ul>${added.join('')}${removed.join('')}</ul></li>`;
        }
        return `<li><strong>${escapeHtml(change.label)}:</strong> ${escapeHtml(historyValue(model, change, change.before))} → ${escapeHtml(historyValue(model, change, change.after))}</li>`;
    }

    function legacyHistoryItems(model) {
        return (model.config.history || []).map(event => ({
            title: event.title || event.event_type || event.eventType || 'Подія',
            at: event.created_at || event.createdAt || event.at,
            actor: event.actor_username || event.actorUsername || 'система',
            direction: null,
            changes: []
        }));
    }

    function renderHistory(model) {
        const history = model.history;
        const remote = Boolean(model.config.user?.id) && model.config.explain !== false;
        const items = history.items || (remote && !history.error ? null : legacyHistoryItems(model));
        const filter = remote ? `<div class="aae-history-filter" role="radiogroup" aria-label="Фільтр історії">${HISTORY_DIRECTIONS.map(([key, label]) => `<button type="button" role="radio" data-history-direction="${key}" aria-checked="${history.direction === key}" ${history.loading ? 'disabled' : ''}>${label}</button>`).join('')}</div>` : '';
        if (history.loading || (remote && !items)) return `${filter}<div class="aae-empty" role="status">Завантаження історії…</div>`;
        const error = history.error ? `<p role="alert">${escapeHtml(history.error)} <button type="button" data-action="retry-history">Повторити</button></p>` : '';
        if (!items.length) return `${filter}${error}<div class="aae-empty">Подій за цим фільтром немає.</div>`;
        const directionText = { target: 'змінили цю людину', actor: 'зробила ця людина', self: 'змінила сама собі' };
        return `${filter}${error}<ol class="aae-history">${items.map(event => `<li>
            <div><strong>${escapeHtml(event.title)}</strong><time ${event.at ? `datetime="${escapeHtml(event.at)}"` : ''}>${escapeHtml(formatTime(event.at))}</time></div>
            <p>Хто: ${escapeHtml(event.actor || 'система')}${event.target && event.direction === 'actor' ? ` · над акаунтом ${escapeHtml(event.target)}` : ''}${event.direction ? ` · ${escapeHtml(directionText[event.direction] || '')}` : ''}${event.sessionsRevoked ? ' · сесії завершено' : ''}</p>
            ${event.changes?.length ? `<ul class="aae-history-changes">${event.changes.map(change => renderHistoryChange(model, change)).join('')}</ul>` : ''}
        </li>`).join('')}</ol>`;
    }

    function renderMain(model) {
        if (model.activeTab === 'overview') return renderOverview(model);
        if (model.activeTab === 'access') return renderCapabilityWorkspace(model);
        if (model.activeTab === 'roles') return renderRoles(model);
        if (model.activeTab === 'businesses') return renderBusinesses(model);
        return renderHistory(model);
    }

    function renderScopePicker(model) {
        if (!model.config.user?.id && !model.accessProfile) return '';
        const multipleOrganizations = new Set(model.businessRows.map(row => row.organizationId)).size > 1;
        const accountAllowed = model.accessProfile?.canEditAccount !== false && model.config.canEditAccount !== false;
        return `<label class="aae-field aae-scope-field"><span>Що налаштовуєте</span><select data-access-scope ${model.profileLoading || model.saving ? 'disabled' : ''}>
            ${accountAllowed ? `<option value="account" ${model.scope === 'account' ? 'selected' : ''}>Рівень акаунта (бізнеси без членства)</option>` : ''}
            ${model.businessRows.map(row => `<option value="${escapeHtml(row.scope)}" ${model.scope === row.scope ? 'selected' : ''}>Членство в «${escapeHtml(row.label || row.contextKey)}»${multipleOrganizations ? ` · ${escapeHtml(row.organizationName)}` : ''}</option>`).join('')}
            ${!accountAllowed && !model.businessRows.length ? '<option value="" selected>Немає доступних бізнесів</option>' : ''}</select></label>
            ${model.profileLoading ? '<p role="status">Завантаження бізнес-доступу…</p>' : model.profileError ? `<p role="alert">${escapeHtml(model.profileError)} <button type="button" data-action="retry-profile">Повторити</button></p>` : ''}`;
    }

    function saveTargetText(model) {
        const business = selectedBusiness(model);
        if (business) return `членство в бізнесі «${business.label || business.contextKey}»`;
        const options = (model.explain?.businessOptions || []).filter(option => option.accessMode !== 'membership');
        return options.length ? `рівень акаунта (діє в: ${options.map(option => option.label).join(', ')})` : 'рівень акаунта';
    }

    function reviewSummary(model) {
        const changes = model.effectiveDiff();
        const critical = changes.filter(change => change.definition.risk === 'critical');
        const other = changes.filter(change => change.definition.risk !== 'critical');
        const criticalGrants = critical.filter(change => change.next.allowed && !change.previous.allowed);
        return { changes, critical, other, criticalGrants, fields: model.diff() };
    }

    const LIST_FIELDS = new Set(['pageAllowlist', 'pageDenylist', 'actionAllowlist', 'actionDenylist']);

    function pluralUk(count, one, few, many) {
        const n = Math.abs(Number(count)) % 100;
        const last = n % 10;
        if (n > 10 && n < 20) return many;
        if (last === 1) return one;
        if (last >= 2 && last <= 4) return few;
        return many;
    }

    function capabilityLabel(model, key) {
        const found = (model.config.capabilities || []).find(definition => definition.key === key);
        return found?.label || key;
    }

    function fieldChangeText(model, change) {
        if (!LIST_FIELDS.has(change.key)) return `${change.before} → ${change.after}`;
        const split = value => value === '—' ? [] : value.split(', ').filter(Boolean);
        const before = split(change.before);
        const after = split(change.after);
        const added = after.filter(key => !before.includes(key)).map(key => '+ ' + capabilityLabel(model, key));
        const removed = before.filter(key => !after.includes(key)).map(key => '− ' + capabilityLabel(model, key));
        return [...added, ...removed].join('; ') || '—';
    }

    function renderReviewList(model, title, changes) {
        if (!changes.length) return '';
        return `<h4>${escapeHtml(title)} (${changes.length})</h4><ul class="aae-review-list">${changes.slice(0, 40).map(change => `<li><strong>${escapeHtml(change.definition.label || change.definition.key)}</strong><span>${change.previous.allowed ? 'доступ є' : 'доступу немає'} → ${change.next.allowed ? 'доступ є' : 'доступу немає'}</span><small>${escapeHtml(reasonSentence(change.next, model.config.roleLabels))}</small></li>`).join('')}${changes.length > 40 ? `<li>…і ще ${changes.length - 40}</li>` : ''}</ul>`;
    }

    function renderReview(model) {
        if (!model.review) return '';
        const summary = reviewSummary(model);
        const needsAck = summary.criticalGrants.length > 0;
        const username = model.config.user?.username || model.config.user?.name || 'людини';
        const deactivate = selectedBusiness(model) && !model.draft.isActive;
        return `<div class="aae-confirm-layer"><div class="aae-confirm aae-review" role="alertdialog" aria-modal="true" aria-labelledby="aaeReviewTitle" aria-describedby="aaeReviewText">
            <h3 id="aaeReviewTitle">Перевірте зміни перед збереженням</h3>
            <p id="aaeReviewText">Збереження в: <strong>${escapeHtml(saveTargetText(model))}</strong>. ${deactivate ? 'Членство буде вимкнено: у цьому бізнесі людина втратить доступ.' : ''}</p>
            <div class="aae-banner is-warning" role="note"><strong>Усі активні сесії «${escapeHtml(username)}» буде завершено.</strong><p>Людині доведеться увійти знову; новий доступ діятиме після входу.</p></div>
            <div class="aae-review-body">
                ${summary.fields.length ? `<h4>Налаштування</h4><ul class="aae-review-list">${summary.fields.map(change => `<li><strong>${escapeHtml(change.label)}</strong><span>${escapeHtml(fieldChangeText(model, change))}</span></li>`).join('')}</ul>` : ''}
                ${renderReviewList(model, 'Критичні зміни доступу', summary.critical)}
                ${renderReviewList(model, 'Інші зміни доступу', summary.other)}
                ${!summary.changes.length && !summary.fields.length ? '<p>Фактичний доступ не зміниться.</p>' : ''}
            </div>
            ${needsAck ? `<label class="aae-review-ack"><input type="checkbox" data-review-ack ${model.review.acknowledged ? 'checked' : ''}><span>Розумію наслідки: людина отримає критичні доступи (${summary.criticalGrants.length}).</span></label>` : ''}
            <div><button type="button" data-action="cancel-review">Повернутися до редагування</button><button type="button" class="aae-primary" data-action="confirm-save" ${needsAck && !model.review.acknowledged ? 'disabled' : ''}>Підтвердити й зберегти</button></div>
        </div></div>`;
    }

    function renderTools(model) {
        if (model.activeTab !== 'access') return '<div aria-hidden="true"></div>';
        return `<div class="aae-tools"><label class="aae-search"><span class="sr-only">Пошук доступів</span><input type="search" data-search value="${escapeHtml(model.search)}" placeholder="Пошук: графік, зарплата, задачі…" autocomplete="off"></label>
            <label class="aae-filter"><span class="sr-only">Фільтр доступів</span><select data-filter>${FILTER_DEFINITIONS.map(([key, label]) => `<option value="${key}" ${model.filter === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label></div>`;
    }

    function renderEditor(model, root) {
        const dirty = model.isDirty();
        const business = selectedBusiness(model);
        const lockReason = canEditDraft(model) ? '' : editLockReason(model);
        root.innerHTML = `<div class="aae-backdrop" aria-hidden="true"></div>
            <section class="aae-sheet" role="dialog" aria-modal="true" aria-labelledby="aaeTitle" aria-describedby="aaeDescription">
                <header class="aae-header">
                    <div><span class="aae-eyebrow">Редактор доступу</span><h2 id="aaeTitle">Доступ · ${escapeHtml(model.config.user?.username || model.config.user?.name || '')}</h2><p id="aaeDescription">${business ? `Зміни стосуються лише членства в бізнесі «${escapeHtml(business.label || business.contextKey)}».` : 'Що людина може робити і чому. Зміни стосуються рівня акаунта.'}</p>${renderScopePicker(model)}</div>
                    <div class="aae-header-actions"><span class="aae-dirty ${dirty ? 'is-dirty' : ''}">${dirty ? 'Є незбережені зміни' : 'Змін немає'}</span><button type="button" class="aae-close" data-action="close" aria-label="Закрити редактор доступу">×</button></div>
                </header>
                <nav class="aae-tabs" aria-label="Розділи редактора" role="tablist">${TAB_DEFINITIONS.map(([key, label]) => `<button type="button" role="tab" id="aaeTab-${key}" aria-controls="aaePanel" aria-selected="${model.activeTab === key}" tabindex="${model.activeTab === key ? '0' : '-1'}" data-tab="${key}">${label}</button>`).join('')}</nav>
                ${renderTools(model)}
                <main class="aae-content" id="aaePanel" role="tabpanel" aria-labelledby="aaeTab-${model.activeTab}" tabindex="0">${lockReason ? `<p class="aae-lock-note" id="aaeEditLock">${escapeHtml(lockReason)}</p>` : ''}${renderMain(model)}</main>
                <footer class="aae-footer"><div class="aae-save-state" ${model.saveError ? 'role="alert"' : 'role="status" aria-live="polite"'} tabindex="-1">${model.saveError ? escapeHtml(model.saveError) : dirty ? `Збереження в: ${escapeHtml(saveTargetText(model))}. Перед збереженням покажемо всі зміни.` : 'Збережений стан актуальний.'}</div><div><button type="button" data-action="close">Закрити</button><button type="button" class="aae-primary" data-action="save" ${!dirty || model.saving || model.profileLoading ? 'disabled' : ''}>${model.saving ? 'Збереження…' : 'Зберегти доступ'}</button></div></footer>
                ${renderReview(model)}
                ${model.confirmClose ? `<div class="aae-confirm-layer"><div class="aae-confirm" role="alertdialog" aria-modal="true" aria-labelledby="aaeConfirmTitle" aria-describedby="aaeConfirmText"><h3 id="aaeConfirmTitle">${model.pendingScope ? 'Перейти без збереження змін?' : 'Відкинути незбережені зміни?'}</h3><p id="aaeConfirmText">Чернетку буде втрачено. Збережений доступ не зміниться.</p><div><button type="button" data-action="continue-editing">Продовжити редагування</button><button type="button" class="aae-danger" data-action="discard">${model.pendingScope ? 'Відкинути й перейти' : 'Відкинути зміни'}</button></div></div></div>` : ''}
            </section>`;
    }

    function open(options = {}) {
        if (!global.document) throw new Error('AccountAccessEditor requires a browser document');
        const existing = global.document.getElementById('accountAccessEditorRoot');
        if (existing) existing.remove();
        const model = createModel(options);
        model.profileLoading = Boolean(options.user?.id && !options.accessProfile);
        const root = global.document.createElement('div');
        root.id = 'accountAccessEditorRoot';
        root.className = 'account-access-editor-root';
        const opener = options.opener || global.document.activeElement;
        const inertRecords = [];
        Array.from(global.document.body.children).forEach(element => {
            if (element === root || element.tagName === 'SCRIPT') return;
            inertRecords.push({ element, inert: element.inert, ariaHidden: element.getAttribute('aria-hidden') });
            element.inert = true;
            element.setAttribute('aria-hidden', 'true');
        });
        global.document.body.appendChild(root);
        global.document.body.classList.add('account-access-editor-open');
        const previousOverflow = global.document.body.style.overflow;
        global.document.body.style.overflow = 'hidden';
        let closed = false;
        let explainSequence = 0;
        let historySequence = 0;
        let resolveResult;
        const resultPromise = new Promise(resolve => { resolveResult = resolve; });

        function cleanup(result) {
            if (closed) return;
            closed = true;
            root.removeEventListener('click', onClick);
            root.removeEventListener('change', onChange);
            root.removeEventListener('input', onInput);
            global.document.removeEventListener('keydown', onKeydown, true);
            root.remove();
            inertRecords.forEach(record => {
                record.element.inert = record.inert;
                if (record.ariaHidden === null) record.element.removeAttribute('aria-hidden');
                else record.element.setAttribute('aria-hidden', record.ariaHidden);
            });
            global.document.body.classList.remove('account-access-editor-open');
            global.document.body.style.overflow = previousOverflow;
            if (opener && typeof opener.focus === 'function' && opener.isConnected) opener.focus();
            resolveResult(result);
        }

        function focusPrimary() {
            global.requestAnimationFrame(() => {
                const target = model.confirmClose
                    ? root.querySelector('[data-action="continue-editing"]')
                    : model.review
                        ? root.querySelector('[data-review-ack]') || root.querySelector('[data-action="confirm-save"]:not([disabled])') || root.querySelector('[data-action="cancel-review"]')
                        : root.querySelector('[role="tab"][aria-selected="true"]');
                target?.focus();
            });
        }

        function rerender({ preserveFocus = true } = {}) {
            const active = preserveFocus ? global.document.activeElement : null;
            const card = active?.closest?.('[data-capability]');
            const group = active?.closest?.('[data-group]');
            const focusToken = active ? {
                action: active.dataset?.action || '',
                tab: active.dataset?.tab || '',
                mode: active.dataset?.mode || '',
                groupMode: active.dataset?.groupMode || '',
                capability: card?.dataset?.capability || '',
                capabilityType: card?.dataset?.type || '',
                group: group?.dataset?.group || '',
                preset: active.dataset?.preset ?? '',
                field: active.dataset?.field || '',
                historyDirection: active.dataset?.historyDirection || '',
                businessScope: active.dataset?.businessScope || '',
                extraRole: active.matches?.('[data-extra-role]') ? active.value : '',
                scope: active.matches?.('[data-access-scope]'),
                filter: active.matches?.('[data-filter]'),
                explainBusiness: active.matches?.('[data-explain-business]'),
                reviewAck: active.matches?.('[data-review-ack]'),
                membershipActive: active.matches?.('[data-membership-active]'),
                membershipDefault: active.matches?.('[data-membership-default]'),
                organizationRole: active.matches?.('[data-organization-role]')
            } : null;
            const searchSelection = active?.matches?.('[data-search]') ? [active.selectionStart, active.selectionEnd] : null;
            renderEditor(model, root);
            let nextFocus = null;
            if (focusToken?.action) nextFocus = root.querySelector(`[data-action="${focusToken.action}"]`);
            else if (focusToken?.tab) nextFocus = root.querySelector(`[data-tab="${focusToken.tab}"]`);
            else if (focusToken?.mode) {
                nextFocus = Array.from(root.querySelectorAll(`[data-mode="${focusToken.mode}"]`)).find(button => {
                    const nextCard = button.closest('[data-capability]');
                    return nextCard?.dataset.capability === focusToken.capability && nextCard?.dataset.type === focusToken.capabilityType;
                });
            } else if (focusToken?.groupMode) {
                nextFocus = Array.from(root.querySelectorAll(`[data-group-mode="${focusToken.groupMode}"]`)).find(button => button.closest('[data-group]')?.dataset.group === focusToken.group);
            } else if (focusToken && focusToken.preset !== '') nextFocus = root.querySelector(`[data-preset="${focusToken.preset}"]`);
            else if (focusToken?.field) nextFocus = root.querySelector(`[data-field="${focusToken.field}"]`);
            else if (focusToken?.historyDirection) nextFocus = root.querySelector(`[data-history-direction="${focusToken.historyDirection}"]`);
            else if (focusToken?.businessScope) nextFocus = root.querySelector(`[data-business-scope="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(focusToken.businessScope) : focusToken.businessScope}"]`);
            else if (focusToken?.extraRole) nextFocus = Array.from(root.querySelectorAll('[data-extra-role]')).find(input => input.value === focusToken.extraRole);
            else if (focusToken?.scope) nextFocus = root.querySelector('[data-access-scope]');
            else if (focusToken?.filter) nextFocus = root.querySelector('[data-filter]');
            else if (focusToken?.explainBusiness) nextFocus = root.querySelector('[data-explain-business]');
            else if (focusToken?.reviewAck) nextFocus = root.querySelector('[data-review-ack]');
            else if (focusToken?.membershipActive) nextFocus = root.querySelector('[data-membership-active]');
            else if (focusToken?.membershipDefault) nextFocus = root.querySelector('[data-membership-default]');
            else if (focusToken?.organizationRole) nextFocus = root.querySelector('[data-organization-role]');
            if (nextFocus && !nextFocus.disabled) nextFocus.focus();
            else if (searchSelection) {
                const search = root.querySelector('[data-search]');
                search?.focus();
                search?.setSelectionRange(searchSelection[0], searchSelection[1]);
            } else if (nextFocus?.disabled || (focusToken && !nextFocus && card)) {
                // The focused control disappeared or got disabled: keep focus inside the same card or panel.
                const fallback = Array.from(root.querySelectorAll('[data-capability]')).find(element => element.dataset.capability === focusToken?.capability
                    && element.dataset.type === focusToken?.capabilityType)?.querySelector('button:not([disabled])');
                (fallback || root.querySelector('#aaePanel'))?.focus();
            }
        }

        function explainEnabled() {
            return Boolean(options.user?.id) && options.explain !== false;
        }

        // A prefetched request is used once and only for the same account; retries always fetch again.
        const prefetched = options.prefetch && options.prefetch.userId === String(options.user?.id || '') ? { ...options.prefetch } : null;

        function takePrefetched(kind, business) {
            const entry = prefetched?.[kind];
            if (!entry || (kind === 'explain' && prefetched.explainBusiness !== business)) return null;
            prefetched[kind] = null;
            return entry;
        }

        async function prefetchedResponse(entry) {
            const { value, error } = await entry.promise;
            if (error) throw error;
            return value;
        }

        async function loadExplain() {
            if (!explainEnabled() || closed) return;
            const business = explainBusinessFor(model);
            const key = currentExplainKey(model);
            const sequence = ++explainSequence;
            const early = takePrefetched('explain', business);
            model.explainLoading = true;
            model.explainError = '';
            // An already finished prefetch renders once with the result, without a loading frame.
            if (!early?.settled) rerender();
            try {
                const query = business ? `?business=${encodeURIComponent(business)}` : '';
                const response = early
                    ? await prefetchedResponse(early)
                    : await accessRequest(model, `/api/users/${encodeURIComponent(options.user.id)}/effective-access${query}`);
                if (closed || sequence !== explainSequence) return;
                const explain = response.effectiveAccess;
                if (!business && !selectedBusiness(model) && explain?.requestedBusinessContext) model.explainBusiness = explain.requestedBusinessContext;
                applyExplain(model, business ? key : currentExplainKey(model), explain);
            } catch (error) {
                if (closed || sequence !== explainSequence) return;
                model.explainLoading = false;
                model.explainError = error?.status === 403
                    ? 'Фактичний доступ показує лише той, хто має право «Керувати акаунтами». Нижче — прогноз за налаштуваннями.'
                    : `${error?.message || 'Не вдалося перевірити фактичний доступ.'} Нижче — прогноз за налаштуваннями.`;
            }
            rerender();
        }

        async function loadHistory() {
            if (!explainEnabled() || closed) return;
            const sequence = ++historySequence;
            model.history = { ...model.history, loading: true, error: '' };
            rerender();
            try {
                const response = await accessRequest(model, `/api/users/${encodeURIComponent(options.user.id)}/access-history?direction=${encodeURIComponent(model.history.direction)}`);
                if (closed || sequence !== historySequence) return;
                model.history = { ...model.history, loading: false, items: Array.isArray(response.history) ? response.history : [] };
            } catch (error) {
                if (closed || sequence !== historySequence) return;
                model.history = { ...model.history, loading: false, items: null, error: error?.message || 'Не вдалося завантажити історію.' };
            }
            rerender();
        }

        function requestClose() {
            if (model.saving) return;
            if (model.review) { model.review = null; rerender({ preserveFocus: false }); focusSaveButton(); return; }
            if (model.isDirty()) {
                model.pendingScope = null;
                model.confirmClose = true;
                rerender({ preserveFocus: false });
                focusPrimary();
                return;
            }
            cleanup({ saved: false });
        }

        function focusSaveButton() {
            global.requestAnimationFrame(() => root.querySelector('[data-action="save"]')?.focus());
        }

        function openReview() {
            if (!model.isDirty() || model.saving) return;
            model.review = { acknowledged: false };
            model.saveError = '';
            rerender({ preserveFocus: false });
            focusPrimary();
        }

        async function save() {
            if (!model.isDirty() || model.saving) return;
            const summary = reviewSummary(model);
            if (summary.criticalGrants.length && !model.review?.acknowledged) return;
            model.review = null;
            model.saving = true;
            model.saveError = '';
            rerender({ preserveFocus: false });
            try {
                cleanup(await saveDraft(model));
            } catch (error) {
                model.saving = false;
                model.saveError = error?.message || 'Не вдалося зберегти доступ. Чернетку збережено в редакторі.';
                rerender();
                root.querySelector('.aae-save-state')?.focus?.();
            }
        }

        async function loadProfile({ initial = false } = {}) {
            const early = takePrefetched('profile');
            model.profileLoading = true;
            model.profileError = '';
            // The first open already rendered the loading state; a retry shows it again.
            if (!initial) rerender();
            try {
                const response = early
                    ? await prefetchedResponse(early)
                    : await accessRequest(model, `/api/organizations/members/${encodeURIComponent(options.user.id)}/access-profile`);
                if (closed) return;
                applyAccessProfile(model, response.accessProfile);
            } catch (error) {
                if (closed) return;
                model.profileError = error?.message || 'Не вдалося завантажити членства';
                model.profileLoading = false;
            }
            // One frame for profile + explain when the prefetched explain for this business is ready.
            const explainReady = explainEnabled() && prefetched?.explain?.settled
                && prefetched.explainBusiness === explainBusinessFor(model);
            if (!explainReady) rerender();
            void loadExplain();
        }

        function selectScope(scope) {
            const before = model.scope;
            requestScope(model, scope);
            rerender({ preserveFocus: false });
            if (model.confirmClose) focusPrimary();
            else root.querySelector('[data-access-scope]')?.focus();
            if (model.scope !== before) void loadExplain();
        }

        function capabilityFromElement(element) {
            const card = element.closest('[data-capability]');
            return model.config.capabilities.find(item => item.key === card?.dataset.capability && item.type === card?.dataset.type);
        }

        function onClick(event) {
            const button = event.target.closest('button');
            if (!button || !root.contains(button) || button.disabled || model.saving) return;
            if (button.dataset.businessScope) { selectScope(button.dataset.businessScope); return; }
            if (button.dataset.tab) {
                model.activeTab = button.dataset.tab;
                model.confirmClose = false;
                model.pendingGroupAction = null;
                rerender({ preserveFocus: false });
                root.querySelector(`[data-tab="${model.activeTab}"]`)?.focus();
                if (model.activeTab === 'history' && !model.history.items && !model.history.loading) void loadHistory();
                return;
            }
            if (button.dataset.historyDirection) {
                model.history = { ...model.history, direction: button.dataset.historyDirection, items: null };
                void loadHistory();
                return;
            }
            if (button.dataset.mode) {
                if (!canEditDraft(model)) return;
                const definition = capabilityFromElement(button);
                if (definition) model.setMode(definition, button.dataset.mode);
                model.pendingGroupAction = null;
                rerender();
                return;
            }
            if (button.dataset.groupMode) {
                if (!canEditDraft(model)) return;
                const group = button.closest('[data-group]');
                const definitions = Array.from(group?.querySelectorAll('[data-capability]') || []).map(card => (
                    model.config.capabilities.find(item => item.key === card.dataset.capability && item.type === card.dataset.type)
                )).filter(Boolean);
                model.pendingGroupAction = model.previewGroup(definitions, button.dataset.groupMode, group?.dataset.group || '');
                rerender({ preserveFocus: false });
                root.querySelector('[data-action="apply-group-action"]')?.focus();
                return;
            }
            if (button.dataset.preset !== undefined) {
                if (!canEditDraft(model) || selectedBusiness(model)) return;
                model.pendingPreset = model.config.presets?.[Number(button.dataset.preset)] || null;
                model.activeTab = 'overview';
                rerender({ preserveFocus: false });
                root.querySelector('[data-action="apply-preset"]')?.focus();
                return;
            }
            const action = button.dataset.action;
            if (action === 'close') requestClose();
            if (action === 'save') openReview();
            if (action === 'confirm-save') void save();
            if (action === 'cancel-review') { model.review = null; rerender({ preserveFocus: false }); focusSaveButton(); }
            if (action === 'retry-profile') void loadProfile();
            if (action === 'retry-explain') void loadExplain();
            if (action === 'retry-history') void loadHistory();
            if (action === 'cancel-group-action') { model.pendingGroupAction = null; rerender(); }
            if (action === 'apply-group-action' && model.pendingGroupAction) {
                model.draft = cloneState(model.pendingGroupAction.nextState, model.config);
                model.pendingGroupAction = null;
                rerender({ preserveFocus: false });
                root.querySelector('#aaePanel')?.focus();
            }
            if (action === 'continue-editing') { model.confirmClose = false; model.pendingScope = null; rerender({ preserveFocus: false }); focusPrimary(); }
            if (action === 'discard') {
                if (model.pendingScope) {
                    switchScope(model, model.pendingScope);
                    rerender({ preserveFocus: false });
                    root.querySelector('[data-access-scope]')?.focus();
                    void loadExplain();
                } else cleanup({ saved: false, discarded: true });
            }
            if (action === 'cancel-preset') { model.pendingPreset = null; rerender(); }
            if (action === 'apply-preset' && model.pendingPreset) {
                model.draft = normalizeState({ ...model.draft, ...model.pendingPreset.values }, model.config);
                model.pendingPreset = null;
                model.pendingGroupAction = null;
                rerender();
            }
        }

        function onChange(event) {
            const target = event.target;
            if (model.saving || target.disabled) return;
            if (target.matches('[data-access-scope]')) { selectScope(target.value); return; }
            if (target.matches('[data-review-ack]')) { if (model.review) model.review.acknowledged = target.checked; rerender(); return; }
            if (target.matches('[data-filter]')) { model.filter = target.value; model.pendingGroupAction = null; rerender(); return; }
            if (target.matches('[data-explain-business]')) { model.explainBusiness = target.value; void loadExplain(); return; }
            model.pendingGroupAction = null;
            const business = selectedBusiness(model);
            if (target.matches('[data-membership-active]') && business) {
                const allowed = business.membership?.isActive ? business.canDeactivate : business.canEdit && business.status === 'active';
                if (allowed) model.draft.isActive = target.checked;
                rerender();
                return;
            }
            if (!canEditDraft(model)) return;
            if (target.matches('[data-membership-default]') && business) model.draft.isDefault = target.checked;
            if (target.matches('[data-organization-role]') && business?.canManageOrganizationRole) model.draft.organizationRole = target.value;
            if (target.matches('[data-field="role"]')) {
                model.draft.role = target.value;
                model.draft.extraRoles = model.draft.extraRoles.filter(role => role !== target.value);
            }
            if (target.matches('[data-extra-role]')) {
                model.draft.extraRoles = target.checked
                    ? uniqueStrings([...model.draft.extraRoles, target.value]).slice(0, 3)
                    : model.draft.extraRoles.filter(role => role !== target.value);
            }
            if (target.matches('[data-business]')) {
                if (model.accessProfile?.membershipContextKeys?.includes(target.value)) return;
                const next = target.checked
                    ? uniqueStrings([...model.draft.businessContexts, target.value])
                    : model.draft.businessContexts.filter(key => key !== target.value);
                if (!next.length) { target.checked = true; return; }
                model.draft.businessContexts = next;
                if (!next.includes(model.draft.defaultBusinessContext)) model.draft.defaultBusinessContext = next[0];
            }
            if (target.matches('[data-default-business]') && !model.accessProfile?.membershipContextKeys?.includes(target.value)) model.draft.defaultBusinessContext = target.value;
            model.saveError = '';
            rerender();
        }

        function onInput(event) {
            if (!event.target.matches('[data-search]')) return;
            model.search = event.target.value;
            model.pendingGroupAction = null;
            rerender();
        }

        function onKeydown(event) {
            if (!root.isConnected) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                if (model.confirmClose) { model.confirmClose = false; model.pendingScope = null; rerender({ preserveFocus: false }); focusPrimary(); }
                else requestClose();
                return;
            }
            const tabs = Array.from(root.querySelectorAll('[role="tab"]'));
            if (tabs.includes(event.target) && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                event.preventDefault();
                const current = tabs.indexOf(event.target);
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
                tabs[next].click();
                return;
            }
            const radios = Array.from(root.querySelectorAll('[data-history-direction]'));
            if (radios.includes(event.target) && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
                event.preventDefault();
                const current = radios.indexOf(event.target);
                const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
                const next = radios[(current + step + radios.length) % radios.length];
                next.focus();
                next.click();
                return;
            }
            if (event.key !== 'Tab') return;
            const scope = model.confirmClose ? root.querySelector('.aae-confirm:not(.aae-review)')
                : model.review ? root.querySelector('.aae-review') : root.querySelector('.aae-sheet');
            const focusable = Array.from(scope?.querySelectorAll(FOCUSABLE_SELECTOR) || []).filter(element => element.offsetParent !== null || element === global.document.activeElement);
            if (!focusable.length) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (!scope.contains(global.document.activeElement)) { event.preventDefault(); first.focus(); }
            else if (event.shiftKey && global.document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && global.document.activeElement === last) { event.preventDefault(); first.focus(); }
        }

        root.addEventListener('click', onClick);
        root.addEventListener('change', onChange);
        root.addEventListener('input', onInput);
        global.document.addEventListener('keydown', onKeydown, true);
        renderEditor(model, root);
        focusPrimary();
        if (model.profileLoading) void loadProfile({ initial: true });
        else void loadExplain();
        return resultPromise;
    }

    global.AccountAccessEditor = {
        open, prefetch, createModel, normalizeState, setCapabilityMode, applyAccessProfile, requestScope, switchScope, saveDraft,
        applyExplain, reasonSentence, reviewSummary, renderCapabilityCard
    };
})(typeof window !== 'undefined' ? window : globalThis);
