/**
 * Timeline business context.
 *
 * The root timeline keeps the legacy Event Genix context. /maysternya-doli
 * reuses the same timeline UI with isolated API/storage namespaces and a
 * smaller role-aware action surface.
 */
(function () {
    const TIMELINE_NAME = window.CrmCompany?.timelineName || 'Таймлайн';
    const CONTEXTS = {
        event_genix: {
            key: 'event_genix',
            path: '/',
            pageAccessPath: '/',
            title: `${TIMELINE_NAME} | Бронювання`,
            navLabel: 'Таймлайн',
            switchLabel: TIMELINE_NAME,
            productName: TIMELINE_NAME,
            brandName: window.CrmCompany?.brand || 'Компанія',
            subtitle: 'AI First CRM',
            storagePrefix: 'pzp',
            apiValue: 'event_genix',
            isPrivateSurface: false,
            showAfisha: true,
            defaultHiddenElements: [],
            actionRoles: {
                create: ['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'admin', 'reception'],
                edit: ['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'admin', 'reception'],
                delete: ['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'admin'],
                export: ['creator', 'director', 'vice_director', 'senior_manager', 'manager'],
                sales: ['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'accountant'],
                settings: ['creator', 'director']
            }
        },
        maysternya_doli: {
            key: 'maysternya_doli',
            path: '/maysternya-doli',
            pageAccessPath: '/maysternya-doli',
            title: 'Таймлайн МД | Записи',
            navLabel: 'Таймлайн МД',
            switchLabel: 'Таймлайн МД',
            productName: 'Таймлайн МД',
            brandName: 'Майстерня долі',
            subtitle: 'Записи психолога',
            storagePrefix: 'md',
            apiValue: 'maysternya_doli',
            defaultBookingRoom: '\u041E\u043D\u043B\u0430\u0439\u043D',
            isPrivateSurface: true,
            showAfisha: false,
            defaultHiddenElements: ['productSales', 'costume', 'extraHost', 'secondAnimator', 'hostsWarning', 'pinata', 'kidsCount', 'tshirtSizes'],
            actionRoles: {
                create: ['creator'],
                edit: ['creator'],
                delete: ['creator'],
                export: ['creator'],
                sales: [],
                settings: ['creator']
            }
        }
    };

    const DISPLAY_STORAGE_NAME = 'timeline_display_settings';
    const TIMELINE_OVERRUN_LEGEND_HTML = `
                <span class="legend-item legend-item--time-overrun" title="Червоний блок: бронювання завершується після кінця зміни або робочого дня."><span class="dot overrun"></span>Вихід за зміну</span>
            `.trim();
    const DISPLAY_MODES = {
        disabled: {
            key: 'disabled',
            label: 'Без таймлайну',
            shortLabel: 'Вимкнено',
            bodyClass: 'timeline-mode-disabled',
            resourceType: null,
            showAfisha: false,
            showProductSales: false,
            addLineLabel: 'Ресурс',
            addLineTitle: 'Таймлайн вимкнено для цього бізнесу',
            selectedLineLabel: 'Ресурс:',
            lineTypeLabel: 'ресурс',
            bookingTitle: 'Запис',
            createButtonLabel: 'Створити запис',
            submitLabel: 'Зберегти',
            programLabel: 'Послуга',
            programSearchPlaceholder: 'Пошук послуги...',
            roomLabel: 'Ресурс',
            roomOptionLabel: 'Ресурс',
            groupLabel: 'Група / тема',
            notesLabel: 'Коментар',
            customerNameLabel: 'Імʼя клієнта',
            phoneLabel: 'Телефон',
            emptyLineName: 'Ресурс',
            legendHtml: '<span class="legend-item"><span class="dot custom"></span>Таймлайн вимкнено</span>',
            defaultHiddenElements: ['productSales', 'costume', 'extraHost', 'secondAnimator', 'hostsWarning', 'pinata', 'kidsCount', 'tshirtSizes', 'bookingPackageSummary']
        },
        simple: {
            key: 'simple',
            label: 'Простий режим',
            shortLabel: 'Простий',
            bodyClass: 'timeline-mode-simple',
            resourceType: 'specialist',
            showAfisha: false,
            showProductSales: false,
            addLineLabel: 'Додати спеціаліста',
            addLineTitle: 'Додати лінію спеціаліста',
            selectedLineLabel: 'Спеціаліст:',
            lineTypeLabel: 'спеціаліст',
            bookingTitle: 'Новий запис',
            createButtonLabel: 'Створити запис',
            submitLabel: 'Записати',
            programLabel: 'Послуга',
            programSearchPlaceholder: 'Пошук послуги...',
            roomLabel: 'Кабінет / канал',
            roomOptionLabel: 'Кабінет',
            groupLabel: 'Тема запиту (опційно)',
            notesLabel: 'Коментар (опційно)',
            customerNameLabel: 'Імʼя клієнта',
            phoneLabel: 'Телефон / WhatsApp',
            emptyLineName: 'Спеціаліст',
            legendHtml: `
                <span class="legend-item"><span class="dot custom"></span>Записи</span>
                <span class="legend-item"><span class="dot preliminary-dot"></span>Попередній запис</span>
                ${TIMELINE_OVERRUN_LEGEND_HTML}
            `,
            defaultHiddenElements: ['productSales', 'costume', 'extraHost', 'secondAnimator', 'hostsWarning', 'pinata', 'kidsCount', 'tshirtSizes']
        },
        specialist: {
            key: 'specialist',
            label: 'Спеціаліст',
            shortLabel: 'Спеціаліст',
            bodyClass: 'timeline-mode-specialist',
            resourceType: 'specialist',
            showAfisha: false,
            showProductSales: false,
            addLineLabel: 'Додати спеціаліста',
            addLineTitle: 'Додати лінію спеціаліста',
            selectedLineLabel: 'Спеціаліст:',
            lineTypeLabel: 'спеціаліст',
            bookingTitle: 'Новий запис',
            createButtonLabel: 'Створити запис',
            submitLabel: 'Записати',
            programLabel: 'Послуга',
            programSearchPlaceholder: 'Пошук послуги...',
            roomLabel: 'Кабінет / канал',
            roomOptionLabel: 'Кабінет',
            groupLabel: 'Тема / послуга',
            notesLabel: 'Коментар',
            customerNameLabel: 'Імʼя клієнта',
            phoneLabel: 'Телефон',
            emptyLineName: 'Спеціаліст',
            legendHtml: `
                <span class="legend-item"><span class="dot custom"></span>Послуги</span>
                <span class="legend-item"><span class="dot preliminary-dot"></span>Попередній запис</span>
                ${TIMELINE_OVERRUN_LEGEND_HTML}
            `,
            defaultHiddenElements: ['productSales', 'costume', 'extraHost', 'secondAnimator', 'hostsWarning', 'pinata', 'kidsCount', 'tshirtSizes']
        },
        park: {
            key: 'park',
            label: 'Дитячий розважальний парк',
            shortLabel: 'Парк',
            bodyClass: 'timeline-mode-park',
            resourceType: 'animator',
            showAfisha: true,
            showProductSales: true,
            addLineLabel: 'Додати аніматора',
            addLineTitle: 'Одразу додати нову лінію аніматора',
            selectedLineLabel: 'Лінія:',
            lineTypeLabel: 'аніматор',
            bookingTitle: 'Нове бронювання',
            createButtonLabel: 'Створити бронювання',
            submitLabel: 'Додати бронювання',
            programLabel: 'Програма',
            programSearchPlaceholder: 'Пошук програми...',
            roomLabel: 'Кімната',
            roomOptionLabel: 'Кімната',
            groupLabel: 'Назва заявки / група (legacy)',
            notesLabel: 'Внутрішній коментар',
            customerNameLabel: 'Імʼя клієнта',
            phoneLabel: 'Телефон',
            emptyLineName: 'Аніматор',
            legendHtml: `
                <span class="legend-item"><span class="dot quest"></span>Квести</span>
                <span class="legend-item"><span class="dot animation"></span>Анімація</span>
                <span class="legend-item"><span class="dot show"></span>Шоу</span>
                <span class="legend-item"><span class="dot photo"></span>Фото</span>
                <span class="legend-item"><span class="dot masterclass"></span>МК</span>
                <span class="legend-item"><span class="dot pinata"></span>Піньята</span>
                <span class="legend-item"><span class="dot custom"></span>Інше</span>
                <span class="legend-item"><span class="dot preliminary-dot"></span>Попереднє</span>
                ${TIMELINE_OVERRUN_LEGEND_HTML}
            `,
            defaultHiddenElements: []
        },
        education: {
            key: 'education',
            label: 'Навчальний заклад',
            shortLabel: 'Навчання',
            bodyClass: 'timeline-mode-education',
            resourceType: 'cabinet',
            showAfisha: false,
            showProductSales: false,
            addLineLabel: 'Додати кабінет',
            addLineTitle: 'Додати кабінет / аудиторію',
            selectedLineLabel: 'Кабінет:',
            lineTypeLabel: 'кабінет',
            bookingTitle: 'Нове заняття',
            createButtonLabel: 'Створити заняття',
            submitLabel: 'Запланувати заняття',
            programLabel: 'Заняття',
            programSearchPlaceholder: 'Пошук заняття...',
            roomLabel: 'Кабінет',
            roomOptionLabel: 'Кабінет',
            groupLabel: 'Група / клас',
            notesLabel: 'Тема заняття / примітки',
            customerNameLabel: 'Контакт / відповідальний',
            phoneLabel: 'Телефон контакту',
            emptyLineName: 'Кабінет',
            legendHtml: `
                <span class="legend-item"><span class="dot custom"></span>Заняття</span>
                <span class="legend-item"><span class="dot preliminary-dot"></span>Попереднє</span>
            `,
            defaultHiddenElements: ['productSales', 'costume', 'extraHost', 'secondAnimator', 'hostsWarning', 'pinata', 'kidsCount', 'tshirtSizes']
        }
    };
    const VALID_DISPLAY_MODES = new Set(Object.keys(DISPLAY_MODES));
    const VALID_PARK_KITCHEN_MODES = new Set(['with_kitchen', 'without_kitchen']);
    const VALID_START_PAGES = new Set(['timeline', 'dashboard', 'leads', 'customers', 'omni', 'tasks']);
    const VALID_RESOURCE_MODELS = new Set(['auto', 'none', 'animator', 'specialist', 'cabinet', 'room', 'online']);
    const VALID_TIMELINE_VIEW_MODES = new Set(['rooms', 'animators']);
    const RESOURCE_TYPES = new Set(['animator', 'specialist', 'cabinet', 'room', 'online']);
    const MODULE_KEYS = ['timeline', 'bookings', 'leads', 'customers', 'omni', 'tasks', 'products', 'afisha', 'kitchen', 'resources', 'teachers', 'lessonSeries'];
    const FEATURE_KEYS = ['quickCloseSlot', 'freeResources', 'series', 'afisha', 'kitchen', 'compactBlocks', 'seriesBadge', 'teacherConflict', 'resourceCapacity'];
    const POLICY_KEYS = ['allowLessonsWithoutTeacher', 'allowLessonsWithoutGroup', 'enforceTeacherConflict', 'enforceResourceCapacity', 'notifyFirstOccurrenceOnly'];
    const STATIC_CONTEXT_KEYS = new Set(Object.keys(CONTEXTS));
    const KNOWN_CRM_CONTEXT_KEYS = new Set([...STATIC_CONTEXT_KEYS, 'dar', 'crm']);
    const displaySettingsCache = new Map();

    function defaultTimelineViewForContext(ctx, mode, roomTimelineEnabled) {
        return mode === 'park' && roomTimelineEnabled && ctx?.key === 'event_genix'
            ? 'rooms'
            : 'animators';
    }

    function normalizedPath() {
        return (window.location.pathname || '/').replace(/\.html$/, '').replace(/\/$/, '') || '/';
    }

    function rawContextKey(value) {
        return String(value || '').trim().toLowerCase();
    }

    function normalizeContextKey(value) {
        const key = rawContextKey(value);
        return CONTEXTS[key] ? key : 'event_genix';
    }

    function storagePrefixForContext(key) {
        const safe = rawContextKey(key).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
        return `crm_${safe || 'business'}`;
    }

    function profileForContext(key) {
        try {
            return window.CrmBusinessContext?.profileFor?.(key) || null;
        } catch {
            return null;
        }
    }

    function fallbackContextForBusinessKey(key) {
        if (key !== 'dar') return null;
        const existing = CONTEXTS[key] || {};
        CONTEXTS[key] = {
            ...existing,
            key: 'dar',
            path: '/?businessContext=dar',
            pageAccessPath: '/',
            title: existing.title || 'Таймлайн Dar | Бронювання',
            navLabel: existing.navLabel || 'Dar',
            switchLabel: existing.switchLabel || 'Dar',
            productName: existing.productName || 'Dar',
            brandName: existing.brandName || 'Dar',
            subtitle: existing.subtitle || 'CRM',
            storagePrefix: existing.storagePrefix || storagePrefixForContext(key),
            apiValue: 'dar',
            isPrivateSurface: false,
            showAfisha: false,
            defaultDisplayMode: 'simple',
            defaultHiddenElements: Array.isArray(existing.defaultHiddenElements) ? existing.defaultHiddenElements : [],
            actionRoles: existing.actionRoles || CONTEXTS.event_genix.actionRoles
        };
        return CONTEXTS[key];
    }

    function displayModeFromBusinessProfile(profile) {
        const timeline = profile?.timeline || {};
        const rawMode = String(timeline.mode || profile?.shell?.timelineMode || '').trim();
        if (profile && (timeline.timelineEnabled === false || profile?.shell?.timelineEnabled === false || rawMode === 'disabled')) {
            return 'disabled';
        }
        return VALID_DISPLAY_MODES.has(rawMode) ? rawMode : (profile ? (profile.key === 'event_genix' ? 'park' : 'simple') : 'disabled');
    }

    function contextForBusiness(profileOrKey) {
        const profile = profileOrKey && typeof profileOrKey === 'object' ? profileOrKey : null;
        const key = rawContextKey(profile?.key || profile?.id || profile?.businessContext || profileOrKey);
        if (!key) return null;
        const businessProfile = profile || profileForContext(key);
        if (!businessProfile && !KNOWN_CRM_CONTEXT_KEYS.has(key)) return null;
        const fallbackContext = !businessProfile ? fallbackContextForBusinessKey(key) : null;
        if (fallbackContext) return fallbackContext;
        if (CONTEXTS[key] && (!businessProfile || (STATIC_CONTEXT_KEYS.has(key) && businessProfile.accessMode !== 'membership'))) return CONTEXTS[key];

        const label = businessProfile?.label || businessProfile?.brandName || businessProfile?.name || key;
        const shortLabel = businessProfile?.shortLabel || businessProfile?.switchLabel || label;
        const timeline = businessProfile?.timeline || {};
        const mode = displayModeFromBusinessProfile(businessProfile);
        const route = businessProfile?.timelineRoute || businessProfile?.startPagePath || '/dashboard';
        const existing = CONTEXTS[key] || {};
        CONTEXTS[key] = {
            ...existing,
            key,
            path: route,
            pageAccessPath: existing.pageAccessPath || '/',
            title: businessProfile?.title || `Таймлайн ${label} | Бронювання`,
            navLabel: shortLabel,
            switchLabel: shortLabel,
            productName: shortLabel,
            brandName: label,
            subtitle: businessProfile?.subtitle || 'CRM',
            storagePrefix: existing.storagePrefix || storagePrefixForContext(key),
            apiValue: key,
            isPrivateSurface: existing.isPrivateSurface === true,
            showAfisha: timeline.timelineFeatures?.afisha === true || businessProfile?.modules?.enabled?.afisha === true,
            defaultDisplayMode: mode,
            defaultHiddenElements: Array.isArray(timeline.defaultHiddenElements) ? timeline.defaultHiddenElements : [],
            actionRoles: existing.actionRoles || CONTEXTS.event_genix.actionRoles
        };
        return CONTEXTS[key];
    }

    function currentRouteContext() {
        const path = normalizedPath();
        if (path === CONTEXTS.maysternya_doli.path) return CONTEXTS.maysternya_doli;
        return null;
    }

    function currentPinnedRootContext() {
        return normalizedPath() === CONTEXTS.event_genix.path ? CONTEXTS.event_genix : null;
    }

    function currentUrlContext() {
        try {
            const params = new URLSearchParams(window.location.search || '');
            const requested = params.get('businessContext') || params.get('business_context');
            return requested ? contextForBusiness(requested) : null;
        } catch {
            return null;
        }
    }

    function currentCrmContext() {
        try {
            return contextForBusiness(window.CrmBusinessContext?.current?.()) || null;
        } catch {
            return null;
        }
    }

    function currentMembershipContext() {
        const profile = window.CrmBusinessContext?.profile?.();
        if (profile?.membershipMode !== 'membership' || profile.accessContext?.status !== 'ready') return null;
        const key = window.CrmBusinessContext?.current?.();
        if (!key || key !== profile.activeBusinessId) return null;
        return contextForBusiness(key);
    }

    function currentContext() {
        return currentRouteContext()
            || currentUrlContext()
            || currentMembershipContext()
            || currentPinnedRootContext()
            || currentCrmContext()
            || CONTEXTS.event_genix;
    }

    function contextState() {
        const ctx = currentContext();
        const explicitRouteCtx = currentRouteContext();
        const rootRouteCtx = currentMembershipContext() ? null : currentPinnedRootContext();
        const routeCtx = explicitRouteCtx || rootRouteCtx;
        const urlCtx = currentUrlContext();
        const crmState = window.CrmBusinessContext?.state?.();
        return {
            activeBusinessId: ctx.key,
            activeBusinessContext: ctx.apiValue,
            source: explicitRouteCtx ? 'route' : (urlCtx ? 'url' : (rootRouteCtx ? 'route' : (crmState?.source || 'timeline_default'))),
            routeBusinessId: routeCtx?.key || null,
            crmBusinessId: crmState?.activeBusinessId || null,
            lastExplicitBusinessId: crmState?.lastExplicitBusinessId || null,
            availableBusinesses: Array.isArray(crmState?.availableBusinesses)
                ? crmState.availableBusinesses.map(item => {
                    const business = contextForBusiness(item?.id || item?.key || item);
                    if (!business) return null;
                    return {
                        id: business.key,
                        key: business.key,
                        label: business.brandName,
                        shortLabel: business.switchLabel,
                        route: business.path
                    };
                }).filter(Boolean)
                : Object.values(CONTEXTS).map(item => ({
                    id: item.key,
                    key: item.key,
                    label: item.brandName,
                    shortLabel: item.switchLabel,
                    route: item.path
                }))
        };
    }

    function userRoles(user) {
        const roles = [];
        if (user && user.role) roles.push(user.role);
        if (Array.isArray(user?.roles)) roles.push(...user.roles);
        if (Array.isArray(user?.extraRoles)) roles.push(...user.extraRoles);
        if (Array.isArray(user?.extra_roles)) roles.push(...user.extra_roles);
        return Array.from(new Set(roles.filter(Boolean).map(String)));
    }

    function userPageAllowlist(user) {
        const values = [];
        if (Array.isArray(user?.pageAllowlist)) values.push(...user.pageAllowlist);
        if (Array.isArray(user?.page_allowlist)) values.push(...user.page_allowlist);
        return Array.from(new Set(values.filter(Boolean).map(String)));
    }

    function hasAnyRole(user, allowedRoles) {
        if (!Array.isArray(allowedRoles) || allowedRoles.length === 0) return false;
        const roles = userRoles(user);
        return roles.includes('creator') || roles.some(role => allowedRoles.includes(role));
    }

    function hasActiveMembershipContextAccess(ctx = currentContext()) {
        const profile = window.CrmBusinessContext?.profileFor?.(ctx?.key)
            || (window.CrmBusinessContext?.activeProfile?.()?.key === ctx?.key
                ? window.CrmBusinessContext.activeProfile()
                : null);
        return profile?.accessMode === 'membership'
            && profile?.membership
            && profile.membership.isActive !== false
            && profile.modules?.enabled?.timeline === true;
    }

    function canAccessContext(user, ctx = currentContext()) {
        if (!ctx?.isPrivateSurface) return Boolean(user);
        if (!user) return false;
        if (hasActiveMembershipContextAccess(ctx)) return true;
        return userRoles(user).includes('creator');
    }

    function canUseAction(action, user, ctx = currentContext()) {
        if (!canAccessContext(user, ctx)) return false;
        const capability = { create: 'create_booking', edit: 'edit_booking', delete: 'delete_booking',
            export: 'export_data', sales: 'view_revenue', settings: 'manage_settings' }[action];
        if (capability && typeof window.resolveCapability === 'function') {
            return window.resolveCapability(user, capability, { type: 'action' }).allowed;
        }
        return hasAnyRole(user, ctx.actionRoles?.[action] || []);
    }

    // AC-22: mirrors routes/timeline-resources.js authorizeTimelineResourceCreate:
    // timeline settings, or create + timeline.resources.manage.
    function canManageResources(user = window.AppState?.currentUser, ctx = currentContext()) {
        if (canUseAction('settings', user, ctx)) return true;
        if (!canUseAction('create', user, ctx)) return false;
        return typeof window.resolveCapability === 'function'
            && window.resolveCapability(user, 'timeline.resources.manage', { type: 'action' }).allowed === true;
    }

    function storageKey(name) {
        const ctx = currentContext();
        return `${ctx.storagePrefix}_${name}`;
    }

    function displayStorageKey(ctx = currentContext()) {
        return `${ctx.storagePrefix}_${DISPLAY_STORAGE_NAME}`;
    }

    function displayCacheKey(ctx = currentContext()) {
        return ctx?.key || currentContext().key;
    }

    function defaultDisplayMode(ctx = currentContext()) {
        if (ctx?.defaultDisplayMode && VALID_DISPLAY_MODES.has(ctx.defaultDisplayMode)) return ctx.defaultDisplayMode;
        return ctx.key === 'maysternya_doli' ? 'simple' : 'park';
    }

    function safeJson(raw) {
        try {
            return raw ? JSON.parse(raw) : null;
        } catch {
            return null;
        }
    }

    function defaultResourceModelForMode(mode) {
        if (mode === 'disabled') return 'none';
        if (mode === 'education') return 'cabinet';
        if (mode === 'simple' || mode === 'specialist') return 'specialist';
        return 'auto';
    }

    function defaultModulesForMode(mode, parkKitchenMode = 'with_kitchen') {
        const base = Object.fromEntries(MODULE_KEYS.map(key => [key, false]));
        if (mode === 'disabled') {
            return { ...base, leads: true, customers: true, omni: true, tasks: true };
        }
        const common = {
            ...base,
            timeline: true,
            bookings: true,
            leads: true,
            customers: true,
            omni: true,
            tasks: true,
            resources: mode !== 'park'
        };
        if (mode === 'park') {
            return {
                ...common,
                products: true,
                afisha: true,
                kitchen: parkKitchenMode !== 'without_kitchen',
                resources: false
            };
        }
        if (mode === 'education') {
            return {
                ...common,
                teachers: true,
                lessonSeries: true
            };
        }
        return common;
    }

    function defaultFeaturesForMode(mode, parkKitchenMode = 'with_kitchen') {
        const base = Object.fromEntries(FEATURE_KEYS.map(key => [key, false]));
        if (mode === 'disabled') return base;
        const common = {
            ...base,
            quickCloseSlot: true,
            freeResources: mode !== 'park',
            compactBlocks: mode !== 'park'
        };
        if (mode === 'park') {
            return { ...common, afisha: true, kitchen: parkKitchenMode !== 'without_kitchen' };
        }
        if (mode === 'education') {
            return {
                ...common,
                series: true,
                seriesBadge: true,
                teacherConflict: true,
                resourceCapacity: true
            };
        }
        return common;
    }

    function defaultBookingPolicyForMode(mode) {
        return {
            allowLessonsWithoutTeacher: mode === 'education',
            allowLessonsWithoutGroup: true,
            enforceTeacherConflict: mode === 'education',
            enforceResourceCapacity: mode === 'education',
            notifyFirstOccurrenceOnly: mode === 'education'
        };
    }

    function normalizeToggleRecord(value, defaults, keys) {
        const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
        const normalized = { ...defaults };
        keys.forEach(key => {
            if (Object.prototype.hasOwnProperty.call(source, key)) {
                normalized[key] = Boolean(source[key]);
            }
        });
        return normalized;
    }

    // The same rule as agencyTimelineDisplay in services/operatingProfile.js.
    function agencyDisplay(value, ctx) {
        const profile = window.CrmOperatingProfile;
        if (profile?.kind !== 'agency' || ctx?.key !== 'event_genix') return value;
        const afisha = profile.sections.includes('afisha');
        return {
            ...value,
            roomTimelineEnabled: false,
            parkKitchenMode: profile.sections.includes('kitchen') ? value?.parkKitchenMode : 'without_kitchen',
            enabledModules: { ...value?.enabledModules, afisha },
            timelineFeatures: { ...value?.timelineFeatures, afisha }
        };
    }

    function normalizeDisplaySettings(input, ctx = currentContext()) {
        const value = agencyDisplay(input, ctx);
        const fallbackMode = defaultDisplayMode(ctx);
        const rawMode = String(value?.mode || '');
        const mode = value?.timelineEnabled === false || rawMode === 'disabled'
            ? 'disabled'
            : VALID_DISPLAY_MODES.has(rawMode)
            ? String(value.mode)
            : fallbackMode;
        const parkKitchenMode = VALID_PARK_KITCHEN_MODES.has(String(value?.parkKitchenMode || ''))
            ? String(value.parkKitchenMode)
            : 'with_kitchen';
        const startPage = VALID_START_PAGES.has(String(value?.startPage || ''))
            ? String(value.startPage)
            : (mode === 'disabled' ? 'dashboard' : 'timeline');
        let resourceModel = VALID_RESOURCE_MODELS.has(String(value?.resourceModel || ''))
            ? String(value.resourceModel)
            : defaultResourceModelForMode(mode);
        if (mode === 'park') resourceModel = 'auto';
        const roomTimelineEnabled = mode === 'park'
            && (Object.prototype.hasOwnProperty.call(value || {}, 'roomTimelineEnabled')
                ? value.roomTimelineEnabled !== false
                : ctx.key === 'event_genix');
        const defaultTimelineView = roomTimelineEnabled && VALID_TIMELINE_VIEW_MODES.has(String(value?.defaultTimelineView || ''))
            ? String(value.defaultTimelineView)
            : defaultTimelineViewForContext(ctx, mode, roomTimelineEnabled);
        const enabledModules = normalizeToggleRecord(value?.enabledModules, defaultModulesForMode(mode, parkKitchenMode), MODULE_KEYS);
        const timelineFeatures = normalizeToggleRecord(value?.timelineFeatures, defaultFeaturesForMode(mode, parkKitchenMode), FEATURE_KEYS);
        const bookingPolicy = normalizeToggleRecord(value?.bookingPolicy, defaultBookingPolicyForMode(mode), POLICY_KEYS);
        if (mode === 'park' && parkKitchenMode === 'without_kitchen') {
            enabledModules.kitchen = false;
            timelineFeatures.kitchen = false;
        }
        if (mode === 'disabled') {
            enabledModules.timeline = false;
            enabledModules.bookings = false;
        }
        return {
            version: 2,
            timelineEnabled: mode !== 'disabled',
            mode,
            parkKitchenMode,
            startPage,
            resourceModel,
            roomTimelineEnabled,
            defaultTimelineView,
            enabledModules,
            timelineFeatures,
            bookingPolicy,
            updatedAt: value?.updatedAt || null,
            updatedBy: value?.updatedBy || null
        };
    }

    function readStoredDisplaySettings(ctx = currentContext()) {
        try {
            return safeJson(localStorage.getItem(displayStorageKey(ctx)));
        } catch {
            return null;
        }
    }

    function writeStoredDisplaySettings(ctx, settings) {
        try {
            localStorage.setItem(displayStorageKey(ctx), JSON.stringify(settings));
        } catch {}
    }

    function readDisplaySettings(ctx = currentContext()) {
        const key = displayCacheKey(ctx);
        if (displaySettingsCache.has(key)) {
            return normalizeDisplaySettings(displaySettingsCache.get(key), ctx);
        }
        return normalizeDisplaySettings(readStoredDisplaySettings(ctx), ctx);
    }

    function saveDisplaySettings(next, options = {}) {
        const ctx = options.context || currentContext();
        const incoming = next && typeof next === 'object' ? next : {};
        const base = options.merge === false ? {} : readDisplaySettings(ctx);
        const normalized = normalizeDisplaySettings({
            ...base,
            ...incoming,
            updatedAt: incoming.updatedAt || new Date().toISOString()
        }, ctx);
        displaySettingsCache.set(displayCacheKey(ctx), normalized);
        if (options.persistLocal !== false) {
            writeStoredDisplaySettings(ctx, normalized);
        }
        window.dispatchEvent(new CustomEvent('timeline:display-settings-changed', {
            detail: { context: ctx.key, settings: normalized, source: options.source || 'local' }
        }));
        return normalized;
    }

    function resourceControlLabels(mode, settings) {
        if (mode.key === 'disabled' || mode.key === 'park') return {};
        const resourceType = resourceTypeForMode(mode.key, settings);
        if (!resourceType || resourceType === mode.resourceType) return {};
        const labels = {
            animator: {
                addLineLabel: 'Додати аніматора',
                addLineTitle: 'Додати ресурс аніматора з каталогу',
                selectedLineLabel: 'Аніматор:'
            },
            specialist: DISPLAY_MODES.specialist,
            cabinet: DISPLAY_MODES.education,
            room: {
                addLineLabel: 'Додати кімнату',
                addLineTitle: 'Додати лінію кімнати',
                selectedLineLabel: 'Кімната:'
            },
            online: {
                addLineLabel: 'Додати онлайн-ресурс',
                addLineTitle: 'Додати лінію онлайн-ресурсу',
                selectedLineLabel: 'Онлайн-ресурс:'
            }
        }[resourceType];
        if (!labels) return {};
        // Control copy follows the selected resource model without changing booking identity.
        return {
            addLineLabel: labels.addLineLabel,
            addLineTitle: labels.addLineTitle,
            selectedLineLabel: labels.selectedLineLabel
        };
    }

    function presentation(ctx = currentContext()) {
        const settings = readDisplaySettings(ctx);
        const mode = DISPLAY_MODES[settings.mode] || DISPLAY_MODES[defaultDisplayMode(ctx)];
        const enabledModules = settings.enabledModules || defaultModulesForMode(mode.key, settings.parkKitchenMode);
        const timelineFeatures = settings.timelineFeatures || defaultFeaturesForMode(mode.key, settings.parkKitchenMode);
        const kitchenEnabled = mode.key === 'park'
            && settings.parkKitchenMode !== 'without_kitchen'
            && enabledModules.kitchen !== false
            && timelineFeatures.kitchen !== false;
        const hidden = new Set([
            ...(Array.isArray(ctx.defaultHiddenElements) ? ctx.defaultHiddenElements : []),
            ...(Array.isArray(mode.defaultHiddenElements) ? mode.defaultHiddenElements : [])
        ]);
        if (mode.key !== 'park' || !kitchenEnabled) {
            hidden.add('bookingPackageSummary');
        }
        if (mode.key === 'disabled' || enabledModules.bookings === false) {
            hidden.add('bookingPanel');
            hidden.add('bookingPackageSummary');
        }
        const result = {
            ...mode,
            ...resourceControlLabels(mode, settings),
            mode: mode.key,
            context: ctx.key,
            settings,
            parkKitchenEnabled: mode.key === 'park' && kitchenEnabled,
            timelineEnabled: settings.timelineEnabled !== false && mode.key !== 'disabled',
            startPage: settings.startPage || 'timeline',
            resourceModel: settings.resourceModel || defaultResourceModelForMode(mode.key),
            roomTimelineEnabled: mode.key === 'park' && settings.roomTimelineEnabled !== false,
            defaultTimelineView: settings.defaultTimelineView || defaultTimelineViewForContext(ctx, mode.key, settings.roomTimelineEnabled !== false),
            defaultBookingRoom: ctx.defaultBookingRoom || null,
            enabledModules,
            timelineFeatures,
            bookingPolicy: settings.bookingPolicy || defaultBookingPolicyForMode(mode.key),
            showAfisha: mode.showAfisha === true && ctx.showAfisha !== false && enabledModules.afisha !== false && timelineFeatures.afisha !== false,
            showProductSales: mode.showProductSales === true && enabledModules.products !== false,
            defaultHiddenElements: Array.from(hidden)
        };
        result.controls = controlVisibilityForView(result);
        return result;
    }

    function resourceTypeForMode(mode, settings = null) {
        const displayMode = DISPLAY_MODES[String(mode || '')] || DISPLAY_MODES[defaultDisplayMode(currentContext())];
        if (displayMode?.key === 'park') return null;
        const resourceModel = VALID_RESOURCE_MODELS.has(String(settings?.resourceModel || ''))
            ? String(settings.resourceModel)
            : defaultResourceModelForMode(displayMode.key);
        if (resourceModel === 'none') return null;
        if (RESOURCE_TYPES.has(resourceModel)) return resourceModel;
        return displayMode?.key === 'park' ? null : (displayMode?.resourceType || null);
    }

    function rowSource(settings = {}, context = currentContext().key) {
        const mode = settings.timelineEnabled === false ? 'disabled' : (settings.mode || 'park');
        if (mode === 'disabled') return { key: 'disabled', text: 'Таймлайн вимкнено: рядки не відображатимуться.' };
        const type = resourceTypeForMode(mode, settings);
        if (type) {
            const labels = { animator: 'аніматори', specialist: 'спеціалісти', cabinet: 'кабінети', room: 'кімнати', online: 'онлайн-ресурси' };
            const animatorHint = type === 'animator'
                ? ' Вибір «Аніматори» у простому режимі або режимі спеціаліста не повертає графік змін; для нього використовується режим парку.'
                : '';
            return { key: `catalog:${type}`, text: `Рядки: окремо налаштовані ресурси (${labels[type]}).${animatorHint}` };
        }
        if (context !== 'event_genix') return { key: 'date_lines', text: 'Рядки: лінії на вибрану дату для цього бізнесу.' };
        if (mode === 'park' && settings.roomTimelineEnabled === true) {
            const roomsFirst = settings.defaultTimelineView === 'rooms';
            return {
                key: `park:rooms:${roomsFirst ? 'rooms' : 'animators'}`,
                text: `Вигляд аніматорів: графік змін. Кімнатний вигляд: налаштовані кімнатні ресурси або наявні кімнати, без графіка аніматорів. Стартовий вигляд: ${roomsFirst ? 'кімнати' : 'аніматори'}.`
            };
        }
        return { key: 'staff_schedule', text: 'Рядки аніматорів: графік змін на вибрану дату.' };
    }

    async function confirmRowSourceChange(saved, draft, context = currentContext().key) {
        if (!saved) throw new Error('Спочатку завантажте збережені налаштування таймлайну.');
        const before = rowSource(saved, context);
        const after = rowSource(draft, context);
        if (before.key === after.key) return true;
        if (typeof window.confirmModal !== 'function') throw new Error('Вікно підтвердження ще не завантажилось. Спробуйте ще раз.');
        return window.confirmModal(`Змінити джерело рядків таймлайну? Зараз: ${before.text} Після збереження: ${after.text} Наявні записи не видаляються; у новому вигляді набір рядків може відрізнятися.`, {
            type: 'warning', okText: 'Зберегти зміну', cancelText: 'Скасувати'
        });
    }

    // Non-park server settings normalize room preferences away. Keep the last
    // park view locally in this browser so returning to park does not reset it.
    const parkViewPreferences = new Map();

    function rememberParkView(settings, context = currentContext().key) {
        if (settings?.mode !== 'park') return;
        const preferences = {
            roomTimelineEnabled: settings.roomTimelineEnabled === true,
            defaultTimelineView: settings.defaultTimelineView === 'rooms' ? 'rooms' : 'animators'
        };
        parkViewPreferences.set(context, preferences);
        try {
            localStorage.setItem(`timeline_park_view:${context}`, JSON.stringify(preferences));
        } catch {}
    }

    function restoreParkView(context = currentContext().key) {
        if (parkViewPreferences.has(context)) return { ...parkViewPreferences.get(context) };
        try { return safeJson(localStorage.getItem(`timeline_park_view:${context}`)) || {}; }
        catch { return {}; }
    }

    function appendApiContext(url) {
        const ctx = currentContext();
        if (/[?&](businessContext|business_context)=/.test(String(url || ''))) return url;
        const joiner = url.includes('?') ? '&' : '?';
        return `${url}${joiner}businessContext=${encodeURIComponent(ctx.apiValue)}`;
    }

    function withApiContext(payload) {
        const ctx = currentContext();
        return { ...(payload || {}), businessContext: ctx.apiValue };
    }

    function setFieldLabel(selector, text, html = false) {
        const label = document.querySelector(selector)?.closest('.form-section')?.querySelector('label');
        if (!label) return;
        if (html) label.innerHTML = text;
        else label.textContent = text;
    }

    function canShowAddLineControl(view) {
        if (!view || view.timelineEnabled === false || view.enabledModules?.bookings === false) return false;
        return view.enabledModules?.resources !== false || view.mode === 'park';
    }

    function controlVisibilityForView(view = presentation()) {
        const timelineEnabled = view?.timelineEnabled !== false && view?.mode !== 'disabled';
        return {
            addLine: canShowAddLineControl(view),
            productSales: timelineEnabled && view?.showProductSales === true,
            export: timelineEnabled
        };
    }

    function setTimelineControlHidden(el, hidden) {
        if (!el) return;
        el.toggleAttribute('data-timeline-context-hidden', hidden);
        if (hidden) el.classList.add('hidden');
        else if (!el.classList.contains('timeline-permission-hidden')) el.classList.remove('hidden');
    }

    function applyLabels() {
        const ctx = currentContext();
        const view = presentation(ctx);
        document.title = ctx.title;
        if (document.body) {
            document.body.classList.toggle('timeline-context-maysternya', ctx.key === 'maysternya_doli');
            Object.values(DISPLAY_MODES).forEach(mode => {
                document.body.classList.toggle(mode.bodyClass, mode.key === view.mode);
            });
            document.body.classList.toggle('timeline-park-with-kitchen', view.parkKitchenEnabled);
            document.body.classList.toggle('timeline-park-without-kitchen', view.mode === 'park' && !view.parkKitchenEnabled);
            document.body.classList.toggle('timeline-disabled', view.timelineEnabled === false);
            document.body.setAttribute('data-timeline-context', ctx.key);
            document.body.setAttribute('data-timeline-display-mode', view.mode);
            document.body.setAttribute('data-timeline-park-kitchen', view.parkKitchenEnabled ? 'with_kitchen' : 'without_kitchen');
            document.body.setAttribute('data-timeline-start-page', view.startPage || 'timeline');
            document.body.setAttribute('data-timeline-resource-model', view.resourceModel || 'auto');
            document.body.setAttribute('data-timeline-default-view', view.defaultTimelineView || defaultTimelineViewForContext(ctx, view.mode, view.roomTimelineEnabled !== false));
        }

        const salesBtn = document.getElementById('productSalesBtn');
        setTimelineControlHidden(salesBtn, !view.controls.productSales);
        const addLineBtn = document.getElementById('addLineBtn');
        if (addLineBtn) {
            const addLabel = addLineBtn.querySelector('span:last-child');
            if (addLabel) addLabel.textContent = view.addLineLabel;
            else addLineBtn.textContent = view.addLineLabel;
            addLineBtn.title = view.addLineTitle;
            setTimelineControlHidden(addLineBtn, !view.controls.addLine);
        }
        const selectedLineLabel = document.querySelector('#selectedLineDisplay')?.previousElementSibling;
        if (selectedLineLabel) selectedLineLabel.textContent = view.selectedLineLabel;
        setFieldLabel('#bookingNotes', view.notesLabel);
        setFieldLabel('#bookingGroupName', view.groupLabel);
        if (typeof window.syncBookingCommentFieldPresentation === 'function') {
            window.syncBookingCommentFieldPresentation();
        }
        setFieldLabel('#customerName', view.customerNameLabel, true);
        setFieldLabel('#customerPhone', view.phoneLabel);
        setFieldLabel('#programsIcons', view.programLabel);
        setFieldLabel('#roomSelect', view.roomLabel);
        const roomHeading = document.querySelector('.booking-room-first-heading strong');
        if (roomHeading) roomHeading.textContent = view.roomLabel;
        const roomHeadingHint = document.querySelector('.booking-room-first-heading small');
        if (roomHeadingHint) {
            roomHeadingHint.textContent = view.mode === 'education'
                ? 'Кабінет береться з лінії таймлайну, щоб було видно зайнятість аудиторій'
                : view.mode === 'park'
                    ? 'Оберіть кімнату перед клієнтом, програмою або кухнею'
                    : 'Ресурс запису заповнюється автоматично для простого режиму';
        }
        const roomHint = document.getElementById('bookingRoomHint');
        if (roomHint) roomHint.textContent = view.mode === 'education'
            ? 'Заняття зберігається у вибраному кабінеті.'
            : view.mode === 'park'
                ? 'Без кімнати бронювання не зберігається.'
                : 'Для простого запису ресурс можна не заповнювати вручну.';
        const roomSelect = document.getElementById('roomSelect');
        if (roomSelect?.options?.[0]) roomSelect.options[0].textContent = `Оберіть ${view.roomOptionLabel.toLowerCase()}`;
        const programSearch = document.getElementById('programSearch');
        if (programSearch) programSearch.placeholder = view.programSearchPlaceholder;
        const legend = document.querySelector('.legend');
        if (legend) legend.innerHTML = view.legendHtml;
        document.querySelector('.timeline-container')?.classList.toggle('timeline-container--disabled', view.timelineEnabled === false);
        document.querySelectorAll('[title*="Афіша"], a[href="/programs"]').forEach(el => {
            el.classList.toggle('hidden', !view.showAfisha);
        });
        document.querySelectorAll('[title*="програм"]').forEach(el => {
            el.classList.toggle('hidden', view.mode !== 'park');
        });
        if (typeof window !== 'undefined' && window.TimelineVisibility?.applyVisibility) {
            window.TimelineVisibility.applyVisibility();
        }
    }

    const api = {
        CONTEXTS,
        DISPLAY_MODES,
        current: currentContext,
        state: contextState,
        displaySettings: readDisplaySettings,
        saveDisplaySettings,
        presentation,
        controlVisibility: controlVisibilityForView,
        resourceTypeForMode,
        rowSource,
        confirmRowSourceChange,
        rememberParkView,
        restoreParkView,
        userRoles,
        userPageAllowlist,
        contextForBusiness,
        hasAnyRole,
        canAccessContext,
        canUseAction,
        canManageResources,
        storageKey,
        appendApiContext,
        withApiContext,
        applyLabels
    };

    window.TimelineBusinessContext = api;

    let lastAppliedContextKey = currentContext().key;
    function notifyContextBridge(source) {
        const previous = lastAppliedContextKey;
        const current = currentContext().key;
        lastAppliedContextKey = current;
        applyLabels();
        window.dispatchEvent(new CustomEvent('timeline:business-context-changed', {
            detail: {
                previous,
                current,
                source: source || 'unknown',
                state: contextState()
            }
        }));
    }

    window.addEventListener('crmBusinessContextChanged', () => notifyContextBridge('crmBusinessContextChanged'));
    window.addEventListener('crmBusinessContextHydrated', () => notifyContextBridge('crmBusinessContextHydrated'));
    window.addEventListener('crmBusinessProfileChanged', () => notifyContextBridge('crmBusinessProfileChanged'));

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', applyLabels, { once: true });
    } else {
        applyLabels();
    }
})();
