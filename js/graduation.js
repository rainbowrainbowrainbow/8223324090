/**
 * js/graduation.js — Graduation Event Builder (v30.3.0)
 * Конструктор випускного: вибір послуг, підрахунок, збереження, КП
 * Features: auto-entry, collapse, color-code, timeline, conflicts,
 *   customer bind, share link, analytics, FAB, comparison, recommendations
 */
(function () {
    'use strict';

    function _esc(str) {
        if (!str) return '';
        return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    let services = [];
    let hiddenServices = [];
    let packages = [];
    let quotes = [];
    let settings = {};
    let selectedServiceIds = new Set();
    let currentTab = 'constructor';
    let viewRevision = 0;
    let businessRevision = 0;
    let searchRevision = 0;
    let filterStatus = '';
    let draftFields = {};       // typed but not accepted yet: survives a redraw
    let quoteNotes = '';
    let linkedCustomer = null;  // { id, name, archived }
    let pendingCreate = null;   // a save whose answer never came: repeated with the same key, not as a second quote
    let savingQuote = false;
    let quoteProblem = null;    // { text, changed } why the last save did not happen
    let quoteTicket = 0;        // grows when the screen starts to show another quote

    function rememberQuoteFields(event) {
        const input = event.target;
        if (input.id === 'gradNotes') quoteNotes = input.value;
        else if (input.id === 'gradCustomerSearch') draftFields[input.id] = input.value;
        else if (!['gradKidsCount', 'gradDiscount'].includes(input.id)) return;
        else if (!input.validity.valid) draftFields[input.id] = input.value;
        else {
            delete draftFields[input.id];
            if (input.id === 'gradKidsCount') currentKidsCount = Number(input.value);
            else currentDiscount = Number(input.value);
        }
        recalc();
    }

    function restoreQuoteFields() {
        for (const [id, value] of Object.entries(draftFields)) {
            const field = document.getElementById(id);
            if (field && field.value !== value) field.value = value;
        }
    }

    function viewGuard() {
        const version = viewRevision;
        const business = graduationBusinessContext();
        return () => version === viewRevision && business === graduationBusinessContext();
    }
    let collapsedCategories = new Set();
    let comparePackageSlugs = new Set();
    let analyticsData = null;
    let currentKidsCount = 15;
    let currentDiscount = 0;
    let diplomaQuoteId = null;
    let diplomaRoster = [];
    let diplomaSummary = null;
    let diplomaTemplate = null;
    let diplomaPack = null;
    let childPacks = [];
    let graduationEventDate = '';
    let graduationStartTime = '10:00';
    let graduationEndTime = '';
    let graduationLength = null; // minutes between the start and the end set by a person

    const GRADUATION_DEFAULT_BUSINESS_CONTEXT = 'event_genix';
    const GRADUATION_CATALOG_EXPORT_TOKEN_PREFIX = '/api/graduation/catalog/export?token=';
    const GRADUATION_CONTEXT_UNAVAILABLE_CODES = new Set([
        'graduation_business_context_unavailable',
        'graduation_single_business_required',
        'business_context_unavailable',
        'business_scope_unavailable'
    ]);

    function storedGraduationUser() {
        try {
            const raw = localStorage.getItem('pzp_current_user');
            if (!raw) return null;
            const user = JSON.parse(raw);
            return user && typeof user === 'object' && !Array.isArray(user) ? user : null;
        } catch (err) {
            return null;
        }
    }

    function currentGraduationUser() {
        const appUser = window.AppState?.currentUser;
        if (appUser && typeof appUser === 'object' && !Array.isArray(appUser)) return appUser;
        return storedGraduationUser();
    }

    function canUseGraduationCapability(capability) {
        const user = currentGraduationUser();
        if (!user || typeof window.resolveCapability !== 'function') return false;
        try {
            return window.resolveCapability(user, capability, { type: 'action' }).allowed === true;
        } catch (err) {
            return false;
        }
    }

    function canViewGraduationRevenue() {
        return canUseGraduationCapability('view_revenue');
    }

    function guardGraduationRevenue() {
        if (canViewGraduationRevenue()) return true;
        showNotification('Недостатньо прав для перегляду фінансових даних випускного', 'error');
        return false;
    }

    function graduationBusinessContext() {
        const user = currentGraduationUser();
        try {
            const api = window.CrmBusinessContext;
            if (api?.current) return api.current(user) || GRADUATION_DEFAULT_BUSINESS_CONTEXT;
        } catch (err) {
            // Fall through to the static fallback below.
        }
        try {
            const params = new URLSearchParams(window.location.search);
            return params.get('businessContext')
                || document.body?.dataset?.crmBusinessContext
                || GRADUATION_DEFAULT_BUSINESS_CONTEXT;
        } catch (err) {
            return GRADUATION_DEFAULT_BUSINESS_CONTEXT;
        }
    }

    function graduationBusinessLabel() {
        const businessContext = graduationBusinessContext();
        const api = window.CrmBusinessContext;
        try {
            const normalized = api?.normalize ? api.normalize(businessContext) : businessContext;
            const profile = api?.profileFor?.(normalized);
            if (profile?.label) return profile.label;
            if (profile?.shortLabel) return profile.shortLabel;
            const activeProfile = api?.activeProfile?.();
            if (activeProfile && (activeProfile.key === normalized || activeProfile.businessContext === normalized)) {
                return activeProfile.label || activeProfile.shortLabel || normalized;
            }
            const catalogEntry = api?.contexts?.[normalized];
            return catalogEntry?.label || catalogEntry?.shortLabel || normalized || window.CrmCompany?.name || 'Компанія';
        } catch (err) {
            return businessContext === GRADUATION_DEFAULT_BUSINESS_CONTEXT ? window.CrmCompany?.name || 'Компанія' : businessContext;
        }
    }

    function graduationBusinessModuleAvailable() {
        const businessContext = graduationBusinessContext();
        const api = window.CrmBusinessContext;
        try {
            if (api?.hasModule) return api.hasModule(businessContext, 'graduation') === true;
            const normalized = api?.normalize ? api.normalize(businessContext) : businessContext;
            const entry = api?.contexts?.[normalized];
            if (Array.isArray(entry?.modules)) return entry.modules.includes('graduation');
        } catch (err) {
            return businessContext === GRADUATION_DEFAULT_BUSINESS_CONTEXT;
        }
        return businessContext === GRADUATION_DEFAULT_BUSINESS_CONTEXT;
    }

    function isGraduationContextUnavailableError(error) {
        return GRADUATION_CONTEXT_UNAVAILABLE_CODES.has(String(error?.code || '').trim());
    }

    function renderGraduationContextUnavailable(error = null) {
        const content = document.getElementById('gradContent');
        const businessLabel = graduationBusinessLabel();
        if (content) {
            content.innerHTML = `
                <div class="grad-empty" style="padding:40px;text-align:center">
                    <div style="font-size:40px;margin-bottom:12px">🔒</div>
                    <h3 style="margin:0 0 8px">Конструктор випускного не підключено</h3>
                    <p style="margin:0;color:var(--gray-500)">
                        Бізнес «${_esc(businessLabel)}» поки не має активного модуля випускних.
                    </p>
                </div>`;
        }
        if (error?.message) console.warn('[Graduation] business context unavailable:', error.message);
    }

    function graduationApiPath(path) {
        const businessContext = graduationBusinessContext();
        const api = window.CrmBusinessContext;
        if (api?.apiUrl) return api.apiUrl(path, businessContext);
        try {
            const target = new URL(String(path), window.location.origin);
            target.searchParams.set('businessContext', businessContext);
            target.searchParams.delete('businessScope');
            target.searchParams.delete('businessContexts');
            if (target.origin === window.location.origin) {
                return `${target.pathname}${target.search}${target.hash}`;
            }
            return target.toString();
        } catch (err) {
            const joiner = String(path).includes('?') ? '&' : '?';
            return `${path}${joiner}businessContext=${encodeURIComponent(businessContext)}`;
        }
    }

    function graduationApiUrl(path) {
        const scopedPath = graduationApiPath(path);
        if (/^https?:\/\//i.test(scopedPath)) return scopedPath;
        return `${API_BASE}${scopedPath.startsWith('/') ? scopedPath : `/${scopedPath}`}`;
    }

    function canManageGraduationSettings() {
        return canViewGraduationRevenue() && canUseGraduationCapability('manage_settings');
    }

    /** A buyer's separate copy starts with an empty catalogue, so its people fill it here. The first business keeps its fixed one. */
    function canFillCatalogue() {
        return canManageGraduationSettings() && window.CrmCompany?.separateCopy === true;
    }

    function guardGraduationSettings() {
        if (canManageGraduationSettings()) return true;
        showNotification('Недостатньо прав для зміни фінансових налаштувань випускного', 'error');
        return false;
    }

    function canExportGraduationData(includeRevenue = false) {
        return canUseGraduationCapability('export_data') && (!includeRevenue || canViewGraduationRevenue());
    }

    function guardGraduationExport(includeRevenue = false) {
        if (canExportGraduationData(includeRevenue)) return true;
        showNotification('Недостатньо прав для експорту даних випускного', 'error');
        return false;
    }

    // #14: Category colors
    const CATEGORY_COLORS = {
        main: { bg: 'rgba(201,168,76,0.12)', border: '#C9A84C', text: 'var(--grad-ink-main)' },
        show: { bg: 'rgba(139,92,246,0.12)', border: '#8B5CF6', text: 'var(--grad-ink-show)' },
        masterclass: { bg: 'rgba(16,185,129,0.12)', border: '#10B981', text: 'var(--grad-ink-masterclass)' },
        neon: { bg: 'rgba(236,72,153,0.12)', border: '#EC4899', text: 'var(--grad-ink-neon)' },
        game: { bg: 'rgba(59,130,246,0.12)', border: '#3B82F6', text: 'var(--grad-ink-game)' },
        extra: { bg: 'rgba(156,163,175,0.12)', border: '#9CA3AF', text: 'var(--grad-ink-extra)' }
    };

    // #11: Service icons (emoji per service name keyword)
    const SERVICE_ICONS = {
        'Анімація 2': '🎭🎭',
        'Анімація': '🎭',
        'Велком': '👋',
        'Капсула': '💌',
        'Видача': '🎓',
        'Вхід': '🎟️',
        'Бульбашок': '🫧',
        'Паперова дискотека': '🎉',
        'сухим льодом': '🧊',
        'Мафія': '🕵️',
        'Аквагрим': '🎨',
        'Тимчасові тату': '✨',
        'Розпис': '👕',
        'Слайм': '🧪',
        'Піца': '🍕',
        'Термомозаїка': '🧩',
        'Тематична': '🎪',
        'Солодка вата': '🍭',
        'Бармен': '🍹',
        'кальмара': '🦑',
        'Подарунки': '🎁',
        'Неонова паперова': '💜🎉',
        'Неонові мильні': '💜🫧',
        'Неоновий аквагрим': '💜🎨'
    };

    // #34: Conflict rules (mutually exclusive services)
    const CONFLICT_RULES = [
        { names: ['Анімація', 'Анімація 2 години'], message: 'Обирайте одну: Анімація 1 або 2 години' },
        { names: ['Аквагрим', 'Неоновий аквагрим'], message: 'Звичайний і неоновий аквагрим — одне з двох' },
        { names: ['Програма "Гра в кальмара" Ч.1'], requires: ['Програма "Гра в кальмара" Ч.2'], message: 'Рекомендуємо обидві частини Гри в кальмара' }
    ];

    // AC-22/AC-26: director-level views follow registry rights, not the JWT primary role.
    // Analytics, cost and margin: graduation.analytics.view (GET /api/graduation/analytics).
    function canViewGraduationAnalytics() {
        return canUseGraduationCapability('graduation.analytics.view');
    }

    // === PRICING FORMULAS ===

    function getCoefficient() { return settings.coefficient?.value || 6.0; }
    function getMarkup() { return settings.markup?.value || 1.15; }
    function getMinPricePerChild() { return settings.min_price_per_child?.value || 599; }
    function getKickbackRate() { return settings.kickback_rate?.value || 0.10; }
    function getMkExternalRate() { return settings.mk_external_rate?.value || 0.80; }

    function roundUpTen(x) { return Math.ceil(x / 10) * 10; }

    function calcFormulaPrice(pricePark) {
        if (!pricePark) return 0;
        return roundUpTen(pricePark / getCoefficient() * getMarkup());
    }

    function getEffectivePrice(svc) {
        if (svc.priceType === 'formula' && svc.pricePark) return calcFormulaPrice(svc.pricePark);
        // PostgreSQL decimal fields can arrive as strings; totals must add numbers.
        return Number(svc.pricePerChild || 0);
    }

    // The saved quote on the screen: { id, quoteNumber, updatedAt, status, booking, startTime, serviceTiming, content, composition, totals }.
    let openedQuote = null;
    let selectedPackageId = null;
    // Services of the opened quote that the catalogue no longer offers.
    let retiredServices = [];
    // Prices and minutes that were agreed. The catalogue changes them only when a manager asks for it.
    const agreedPrices = new Map();
    const agreedMinutes = new Map();
    // Positions exactly as the opened quote keeps them.
    const agreedItems = new Map();

    function chosenServices() {
        return services.concat(retiredServices).filter(svc => selectedServiceIds.has(svc.id));
    }

    function catalogPrice(svc) {
        const item = selectedPackageId === null ? null
            : packages.find(pkg => pkg.id === selectedPackageId)?.services.find(entry => entry.serviceId === svc.id);
        return Number(item?.overridePrice || getEffectivePrice(svc));
    }

    function quotePrice(svc) {
        return agreedPrices.has(svc.id) ? agreedPrices.get(svc.id) : catalogPrice(svc);
    }

    function serviceMinutes(svc) {
        return agreedMinutes.has(svc.id) ? agreedMinutes.get(svc.id) : (svc.durationMin || 0);
    }

    function quotedServices() {
        const buyerCopy = window.CrmCompany?.separateCopy === true;
        const items = chosenServices().map(svc => {
            const agreed = agreedItems.get(svc.id);
            const item = { ...agreed, serviceId: svc.id, name: agreed?.name || svc.name, price: quotePrice(svc) };
            return buyerCopy ? { ...item, savedMinutes: serviceMinutes(svc) } : item;
        });
        if (!buyerCopy) return items;
        // A separate copy changes its catalogue on the screen: a quote keeps the length it was agreed with, and the saved order,
        // so hiding a service does not look like a change of the quote.
        const saved = (openedQuote?.content?.selectedServices || []).map(item => item.serviceId);
        const place = item => (saved.includes(item.serviceId) ? saved.indexOf(item.serviceId) : saved.length);
        return items.sort((first, second) => place(first) - place(second));
    }

    function quoteComposition() {
        return JSON.stringify([currentKidsCount, currentDiscount, selectedPackageId, quotedServices()]);
    }

    /** An agreed sum stays as it was saved until the services, prices, children or discount change. */
    function agreedTotals() {
        return openedQuote && openedQuote.composition === quoteComposition() ? openedQuote.totals : null;
    }

    function getKidsCount() {
        const pkgEl = document.getElementById('gradPkgKids');
        if (currentTab === 'packages' && pkgEl) return Math.max(1, Math.min(99, parseInt(pkgEl.value) || 15));
        return currentKidsCount;
    }

    function getDiscount() {
        return currentDiscount / 100;
    }

    function calcEntryCount(kids, rule) {
        if (!rule) return kids;
        const thresholds = Object.keys(rule).map(Number).sort((a, b) => a - b);
        for (const t of thresholds) { if (kids <= t) return rule[String(t)]; }
        return rule[String(thresholds[thresholds.length - 1])] || kids;
    }

    function calcServiceCost(svc, kids) {
        if (svc.costType === 'mk_external') return null;
        let cost = Number(svc.costHost || 0) + Number(svc.costCostume || 0) +
            Number(svc.costDelivery || 0) + Number(svc.costIce || 0) +
            Number(svc.costOther || 0) + Number(svc.costBox || 0) +
            Number(svc.costMarkers || 0) + Number(svc.costSolution || 0) +
            Number(svc.costCleaning || 0);
        cost += (svc.costBalloonsPerKid || 0) * kids;
        cost += (svc.costAquagrimPerKid || 0) * kids;
        cost += (svc.costPrintPerKid || 0) * kids;
        cost += (svc.costDesignPerKid || 0) * kids;
        cost += (svc.costDrinksPerKid || 0) * kids;
        return cost;
    }

    // #35: Animator calculation
    function calcAnimators(kids) {
        if (kids <= 10) return 1;
        if (kids <= 20) return 2;
        return Math.ceil(kids / 10);
    }

    function calcTotals() {
        const kids = getKidsCount();
        const discount = getDiscount();
        const selected = chosenServices();

        let perChildSum = 0;
        let entryFlat = 0;
        let totalDuration = 0;
        let totalCost = 0;

        for (const svc of selected) {
            const price = quotePrice(svc);
            if (svc.entryRule) {
                entryFlat += price * calcEntryCount(kids, svc.entryRule);
            } else {
                perChildSum += price;
            }
            totalDuration += serviceMinutes(svc);
            if (svc.costType === 'mk_external') {
                totalCost += price * kids * (1 - discount) * getMkExternalRate();
            } else {
                const cost = calcServiceCost(svc, kids);
                if (cost !== null) totalCost += cost;
            }
        }

        const grossTotal = perChildSum * kids + entryFlat;
        const agreed = agreedTotals();
        const totalAll = agreed ? agreed.totalAll : grossTotal * (1 - discount);
        const totalPerChild = agreed ? agreed.totalPerChild : kids > 0 ? Math.round(grossTotal / kids) : 0;
        if (agreed) totalCost = agreed.totalCost;
        const profit = agreed ? agreed.totalProfit : totalAll - totalCost;
        const margin = agreed ? agreed.profitMargin : totalAll > 0 ? (profit / totalAll * 100) : 0;
        const kickback = totalAll * getKickbackRate();
        const animators = calcAnimators(kids);

        return { totalPerChild, totalAll, totalCost, profit, margin, kickback, totalDuration, kids, discount, animators, entryFlat, grossTotal };
    }

    function timeToMinutes(value) {
        const parts = String(value || '').split(':').map(Number);
        if (parts.length < 2 || parts.some(n => Number.isNaN(n))) return null;
        return parts[0] * 60 + parts[1];
    }

    function minutesToTime(minutes) {
        const normalized = ((minutes % 1440) + 1440) % 1440;
        const h = Math.floor(normalized / 60);
        const m = normalized % 60;
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }

    function renderEventTimingLabel(totalDuration) {
        const start = timeToMinutes(graduationStartTime);
        const length = eventLength(graduationStartTime, graduationEndTime);
        if (length) return `${graduationStartTime}–${graduationEndTime} · ${formatDuration(length)}`;
        if (graduationEndTime) return 'Перевірте початок і кінець';
        if (start !== null && totalDuration > 0) {
            return `${graduationStartTime}–${minutesToTime(start + totalDuration)} · ${formatDuration(totalDuration)}`;
        }
        return 'Вкажіть початок';
    }

    function updateEventTiming() {
        const read = id => document.getElementById(id)?.value || '';
        const start = read('gradStartTime');
        const end = read('gradEndTime');
        graduationEventDate = read('gradEventDate');
        if (end !== graduationEndTime) {
            graduationEndTime = end;
            graduationLength = eventLength(start, end);
        } else if (start !== graduationStartTime && start && graduationLength) {
            // The agreed length stays the same: the end moves together with the start.
            graduationEndTime = minutesToTime(timeToMinutes(start) + graduationLength);
        }
        graduationStartTime = start;
        recalc();
    }

    function eventLength(startTime, endTime) {
        const start = timeToMinutes(startTime);
        const end = timeToMinutes(endTime);
        return start !== null && end !== null && end > start ? end - start : null;
    }

    function getTimingWarnings(totalDuration) {
        if (!graduationStartTime || !graduationEndTime) return [];
        const length = eventLength(graduationStartTime, graduationEndTime);
        if (!length) return ['Кінець має бути пізніше за початок'];
        return totalDuration > length
            ? [`Програма триває ${formatDuration(totalDuration)}, а між початком і кінцем ${formatDuration(length)}`] : [];
    }

    function buildServiceTiming() {
        const start = timeToMinutes(graduationStartTime);
        const planned = chosenServices().filter(svc => serviceMinutes(svc) > 0);
        const agreed = openedQuote?.serviceTiming || [];
        const agreedStart = timeToMinutes(openedQuote?.startTime);
        if (agreed.length === planned.length && start !== null && agreedStart !== null
            && planned.every(svc => agreed.some(item => item.serviceId === svc.id))) {
            // The same programme: its order and pauses move together with the start.
            if (start === agreedStart) return agreed;
            const moved = value => (timeToMinutes(value) === null ? value : minutesToTime(timeToMinutes(value) + start - agreedStart));
            return agreed.map(item => ({ ...item, startTime: moved(item.startTime), endTime: moved(item.endTime) }));
        }
        let cursor = start;
        return planned.map(svc => {
            const minutes = serviceMinutes(svc);
            const itemStart = cursor !== null ? minutesToTime(cursor) : null;
            if (cursor !== null) cursor += minutes;
            return {
                serviceId: svc.id,
                name: svc.name,
                startTime: itemStart,
                endTime: cursor !== null ? minutesToTime(cursor) : null,
                durationMin: minutes,
                timeMode: 'manual'
            };
        });
    }

    // === API ===

    async function gradApi(method, path, body) {
        const result = await apiCall(method, graduationApiPath(path), body, { fallback: null });
        if (result === null || result === undefined) {
            const error = new Error('Немає відповіді від сервера. Перевірте зв’язок і повторіть.');
            error.unanswered = true;
            throw error;
        }
        if (result.success === false) {
            const error = new Error(result.error || 'Не вдалося виконати дію');
            error.code = result.code || null;
            error.status = result.status || null;
            error.details = result.details || {};
            error.businessContext = result.businessContext || null;
            // The server may have finished the work before it failed to answer.
            error.unanswered = Number(result.status) >= 500;
            if (Number(result.status) === 403) error.message = 'Для цієї дії бракує прав. Зверніться до адміністратора.';
            throw error;
        }
        return result;
    }

    async function loadAll() {
        const version = ++businessRevision;
        shownAccess = graduationAccessKey();
        const content = document.getElementById('gradContent');
        if (content) content.innerHTML = '<div class="grad-loading" style="padding:40px;text-align:center;color:var(--gray-500)">Завантаження...</div>';
        if (!graduationBusinessModuleAvailable()) {
            renderGraduationContextUnavailable();
            return;
        }
        try {
            const [svc, pkg, sett] = await Promise.all([
                gradApi('GET', '/graduation/services'),
                gradApi('GET', '/graduation/packages'),
                gradApi('GET', '/graduation/settings')
            ]);
            if (version !== businessRevision) return;
            services = Array.isArray(svc) ? svc : [];
            packages = Array.isArray(pkg) ? pkg : [];
            hiddenServices = canFillCatalogue() ? (await gradApi('GET', '/graduation/services?active=false')).filter(svc => svc.isActive === false) : [];
            if (version !== businessRevision) return;
            settings = (sett && typeof sett === 'object' && !Array.isArray(sett)) ? sett : {};

            // The unsaved work of this tab, a shared link (#23) or an empty quote with the entry ticket (#40).
            autoAddEntry();
            const shared = takeSharedSelection();
            const hasDraft = restoreQuoteDraft();
            const showsShared = Boolean(shared) && (!hasDraft || await confirmLeavingQuote('Відкрити замість них набір із посилання?'));
            if (version !== businessRevision) return;
            if (showsShared) showSharedSelection(shared);
            await keepHiddenSelection();
            if (version !== businessRevision) return;
            if (hasDraft && !showsShared) checkOpenedQuote();

            // Restore collapsed state
            try {
                const saved = localStorage.getItem('grad_collapsed');
                if (saved) collapsedCategories = new Set(JSON.parse(saved));
            } catch (e) { /* ignore */ }

            renderCurrentTab();

            if (services.length === 0) {
                console.warn('[Graduation] No services loaded — API may require auth');
            }
        } catch (err) {
            if (version !== businessRevision) return;
            if (isGraduationContextUnavailableError(err)) {
                renderGraduationContextUnavailable(err);
                return;
            }
            if (content) content.innerHTML = loadFailureHtml('Не вдалося завантажити послуги й пакети.', 'GradPage.reload()');
        }
    }

    function loadFailureHtml(text, action) {
        return `<div class="grad-empty" role="alert"><p>${_esc(text)}</p>
            <button type="button" class="grad-btn grad-btn-secondary" onclick="${action}">Повторити</button></div>`;
    }

    // #40: Auto-add entry service
    function autoAddEntry() {
        const entry = services.find(s => s.name === 'Вхід');
        if (entry && !selectedServiceIds.has(entry.id)) {
            selectedServiceIds.add(entry.id);
        }
    }

    /** The link is used once: a refresh must show what the manager changed after opening it. */
    function takeSharedSelection() {
        const url = new URL(window.location.href);
        const shared = Object.fromEntries(['svc', 'kids', 'disc'].map(name => [name, url.searchParams.get(name)]));
        if (!Object.values(shared).some(Boolean)) return null;
        Object.keys(shared).forEach(name => url.searchParams.delete(name));
        window.history?.replaceState?.(window.history.state, '', url);
        return shared;
    }

    // #23: Load selection from URL
    function showSharedSelection({ svc, kids, disc }) {
        clearQuoteState();
        (svc || '').split(',').map(Number).filter(id => id > 0).forEach(id => selectedServiceIds.add(id));
        autoAddEntry(); // Always ensure entry
        if (kids) currentKidsCount = Math.max(1, Math.min(99, parseInt(kids) || 15));
        if (disc) currentDiscount = Math.max(0, Math.min(100, parseFloat(disc) || 0));
        keepQuoteDraft();
    }

    // #23: Generate share URL
    function generateShareLink() {
        const ids = Array.from(selectedServiceIds).join(',');
        const kids = getKidsCount();
        const disc = currentDiscount;
        const base = window.location.origin + window.location.pathname;
        let url = `${base}?svc=${ids}&kids=${kids}`;
        if (disc > 0) url += `&disc=${disc}`;
        return url;
    }

    function copyShareLink() {
        if (selectedServiceIds.size === 0) {
            showNotification('Оберіть хоча б одну послугу', 'error');
            return;
        }
        const url = generateShareLink();
        navigator.clipboard.writeText(url).then(() => {
            showNotification('Посилання скопійовано', 'success');
        }).catch(() => {
            // Fallback
            const input = document.createElement('input');
            input.value = url;
            document.body.appendChild(input);
            input.select();
            document.execCommand('copy');
            document.body.removeChild(input);
            showNotification('Посилання скопійовано', 'success');
        });
    }

    async function loadQuotes(container, current) {
        try {
            const data = await gradApi('GET', '/graduation/quotes');
            if (!current()) return false;
            if (!Array.isArray(data)) throw new Error('Invalid quotes');
            quotes = data;
            return true;
        } catch (err) {
            if (current()) {
                container.innerHTML = loadFailureHtml(err.status === 403 ? 'Кошики випускних недоступні для вашої ролі.'
                    : 'Не вдалося завантажити кошики. Збережене не зникло, повторіть спробу.', 'GradPage.refresh()');
            }
            return false;
        }
    }

    // === RENDERING ===

    const CATEGORY_LABELS = {
        main: 'Основне',
        show: 'Шоу програми',
        masterclass: 'Майстер-класи',
        neon: 'Неонові програми',
        game: 'Ігрові програми',
        extra: 'Додатково'
    };

    const CATEGORY_ICONS = {
        main: '🎭',
        show: '✨',
        masterclass: '🎨',
        neon: '💜',
        game: '🎮',
        extra: '🎁'
    };

    function getServiceIcon(svc) {
        for (const [key, icon] of Object.entries(SERVICE_ICONS)) {
            if (svc.name.includes(key)) return icon;
        }
        return CATEGORY_ICONS[svc.category] || '📌';
    }

    // #34: Check conflicts
    function getConflicts() {
        const selectedNames = chosenServices().map(s => s.name);
        const warnings = [];
        for (const rule of CONFLICT_RULES) {
            if (rule.names) {
                const matched = rule.names.filter(n => selectedNames.includes(n));
                if (matched.length > 1) {
                    warnings.push(rule.message);
                }
            }
        }
        return warnings;
    }

    // #28: Min/max kids warnings
    function getKidsWarnings() {
        const kids = getKidsCount();
        const warnings = [];
        for (const svc of chosenServices()) {
            if (svc.minKids > 0 && kids < svc.minKids) {
                warnings.push(`"${_esc(svc.name)}" — мінімум ${childrenText(svc.minKids)}`);
            }
            if (svc.maxKids > 0 && kids > svc.maxKids) {
                warnings.push(`"${_esc(svc.name)}" — максимум ${childrenText(svc.maxKids)}`);
            }
        }
        return warnings;
    }

    // #30: Recommendations based on packages
    function getRecommendations() {
        const selectedIds = new Set(selectedServiceIds);
        if (selectedIds.size === 0) return [];

        const recs = new Map();
        for (const pkg of packages) {
            const pkgServiceIds = pkg.services.map(s => s.serviceId);
            const overlap = pkgServiceIds.filter(id => selectedIds.has(id));
            if (overlap.length > 0 && overlap.length < pkgServiceIds.length) {
                const missing = pkgServiceIds.filter(id => !selectedIds.has(id));
                for (const id of missing) {
                    const svc = services.find(s => s.id === id);
                    if (svc && svc.name !== 'Вхід') {
                        const count = (recs.get(id) || { svc, count: 0 }).count + 1;
                        recs.set(id, { svc, count });
                    }
                }
            }
        }

        return Array.from(recs.values())
            .sort((a, b) => b.count - a.count)
            .slice(0, 3)
            .map(r => r.svc);
    }

    // The same screen is redrawn in place: a pressed button and an edited field stay the same elements,
    // so a click right after typing is not lost and the keyboard keeps its place.
    function showMarkup(container, html) {
        const wanted = document.createElement('div');
        wanted.innerHTML = html;
        const screen = node => node.firstElementChild?.className;
        if (screen(container) === screen(wanted)) syncChildren(container, wanted);
        else container.replaceChildren(...wanted.childNodes);
    }

    function syncChildren(shown, wanted) {
        const items = [...wanted.childNodes];
        items.forEach((item, index) => {
            const node = shown.childNodes[index];
            if (!node) shown.append(item);
            else if (node.nodeName !== item.nodeName || node.id !== item.id) node.replaceWith(item);
            else if (node.nodeType === 1) syncElement(node, item);
            else if (node.data !== item.data) node.data = item.data;
        });
        while (shown.childNodes.length > items.length) shown.lastChild.remove();
    }

    function syncElement(node, item) {
        if (node.hasAttribute('data-live')) return; // has a life of its own: search results, a picture
        for (const { name } of [...node.attributes]) if (!item.hasAttribute(name) && name !== 'open') node.removeAttribute(name);
        for (const { name, value } of item.attributes) if (node.getAttribute(name) !== value) node.setAttribute(name, value);
        if (node.nodeName === 'INPUT') node.checked = item.checked;
        if (node.nodeName !== 'TEXTAREA') syncChildren(node, item);
        const typing = node === document.activeElement && node.nodeName !== 'SELECT';
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(node.nodeName) && !typing && node.value !== item.value) node.value = item.value;
    }

    function markCurrentTab() {
        document.querySelectorAll('.grad-tab').forEach(tab => {
            tab.classList.toggle('active', tab.dataset.tab === currentTab);
            if (tab.dataset.tab === currentTab) tab.setAttribute('aria-current', 'page');
            else tab.removeAttribute('aria-current');
        });
    }

    function renderCurrentTab() {
        viewRevision++;
        markCurrentTab();
        const content = document.getElementById('gradContent');
        if (!content) return;

        const detail = document.getElementById('gradMastDetail');
        if (detail) detail.textContent = ({
            packages: 'Порівняйте пакети й оберіть програму для класу',
            quotes: 'Збережені пропозиції та стан погодження',
            diplomas: 'Списки класів, побажання й друк',
            analytics: 'Результати сезону',
            settings: 'Параметри розрахунку й каталог послуг'
        })[currentTab] || 'Складіть програму та перевірте умови';
        switch (currentTab) {
            case 'constructor':
                renderConstructor(content);
                restoreQuoteFields();
                break;
            case 'packages':
                renderPackages(content);
                break;
            case 'quotes': renderQuotes(content); break;
            case 'diplomas': renderDiplomas(content); break;
            case 'settings':
                if (guardGraduationSettings()) renderSettings(content);
                break;
            case 'analytics': renderAnalytics(content); break;
        }

        // #43: FAB button for mobile
        renderFAB();
    }

    function renderConstructor(container) {
        const groups = {};
        const categoryOrder = ['main', 'show', 'masterclass', 'neon', 'game', 'extra'];
        for (const cat of categoryOrder) groups[cat] = [];
        for (const svc of services.concat(retiredServices)) {
            const cat = svc.category || 'main';
            if (!groups[cat]) groups[cat] = [];
            groups[cat].push(svc);
        }

        const totals = calcTotals();
        const canViewRevenue = canViewGraduationRevenue();
        const canManageSettings = canManageGraduationSettings();
        const minPrice = getMinPricePerChild();
        const belowMin = canViewRevenue && totals.totalPerChild > 0 && totals.totalPerChild < minPrice;
        const warnings = [...getConflicts(), ...getTimingWarnings(totals.totalDuration)];
        const kidsWarnings = getKidsWarnings();
        const recommendations = getRecommendations();
        const selectedCount = selectedServiceIds.size;
        const detail = document.getElementById('gradMastDetail');
        if (detail) detail.textContent = [openedQuote?.quoteNumber, graduationEventDate?.split('-').reverse().join('.') || 'Дата не вибрана',
            graduationStartTime, formatDuration(totals.totalDuration), 'Дітей\u00a0—\u00a0' + totals.kids].filter(Boolean).join(' · ');

        const html = `
        <div class="grad-workspace">
        <section class="grad-program">
        <div class="grad-controls">
            <h2 class="grad-section-title">Параметри події</h2>
            <div class="grad-control-row">
                <div class="grad-field">
                    <label for="gradKidsCount">Кількість дітей</label>
                    <div class="grad-stepper">
                        <button type="button" class="grad-stepper-btn" onclick="GradPage.adjustKids(-1)" aria-label="Менше дітей">−</button>
                        <input type="number" id="gradKidsCount" required value="${currentKidsCount}" min="1" max="99"
                            onchange="GradPage.updateKids(this.value)" style="font-size:16px">
                        <button type="button" class="grad-stepper-btn" onclick="GradPage.adjustKids(1)" aria-label="Більше дітей">+</button>
                    </div>
                </div>
                ${canViewRevenue ? `
                <div class="grad-field">
                    <label for="gradDiscount">Знижка %</label>
                    <input type="number" id="gradDiscount" required step="any" value="${currentDiscount}" min="0" max="100"
                        onchange="GradPage.updateDiscount(this.value)" style="font-size:16px">
                </div>` : ''}
                ${canManageSettings ? `
                <div class="grad-field director-only">
                    <label for="gradCoeff">Коефіцієнт</label>
                    <input type="number" id="gradCoeff" value="${getCoefficient()}" step="0.1" min="1"
                        onchange="GradPage.updateCoeff()" style="font-size:16px">
                </div>
                <div class="grad-field director-only">
                    <label for="gradMarkup">Надбавка</label>
                    <input type="number" id="gradMarkup" value="${getMarkup()}" step="0.01" min="1"
                        onchange="GradPage.updateMarkup()" style="font-size:16px">
                </div>
                ` : ''}
                <div class="grad-field grad-field-actions">
                    <button type="button" class="grad-btn grad-btn-sm grad-btn-clear" onclick="GradPage.clearAll()" title="Очистити все"
                        ${selectedCount <= 1 ? 'disabled' : ''}>
                        ✕ Очистити
                    </button>
                    <button type="button" class="grad-btn grad-btn-sm grad-btn-share" onclick="GradPage.copyShareLink()" title="Скопіювати посилання">
                        🔗 Поділитись
                    </button>
                </div>
            </div>
            <div class="grad-control-row grad-time-row">
                <div class="grad-field">
                    <label for="gradEventDate">Дата випускного</label>
                    <input type="date" id="gradEventDate" value="${_esc(graduationEventDate)}"
                        onchange="GradPage.updateEventTiming()" style="font-size:16px">
                </div>
                <div class="grad-field">
                    <label for="gradStartTime">Початок</label>
                    <input type="time" id="gradStartTime" value="${_esc(graduationStartTime)}"
                        onchange="GradPage.updateEventTiming()" style="font-size:16px">
                </div>
                <div class="grad-field">
                    <label for="gradEndTime">Кінець</label>
                    <input type="time" id="gradEndTime" value="${_esc(graduationEndTime)}"
                        onchange="GradPage.updateEventTiming()" style="font-size:16px">
                </div>
                <div class="grad-field grad-time-summary">
                    <label>Таймінг позицій</label>
                    <div class="grad-time-chip">${renderEventTimingLabel(totals.totalDuration)}</div>
                </div>
            </div>
        </div>

        <div class="grad-warnings grad-conflicts" role="status" ${warnings.length ? '' : 'hidden'}>
            ${warnings.map(w => `<div class="grad-warning-item">⚠️ ${_esc(w)}</div>`).join('')}
        </div>

        <div class="grad-warnings grad-kids-warnings" role="status" ${kidsWarnings.length ? '' : 'hidden'}>
            ${kidsWarnings.map(w => `<div class="grad-warning-item">👶 ${w}</div>`).join('')}
        </div>

        <h2 class="grad-section-title">Програма <span>Обрано · ${selectedCount}</span></h2>
        <div class="grad-services-grid">
        ${window.CrmCompany?.separateCopy === true && !services.length ? `
        <div class="grad-empty"><p>Послуг ще немає. ${canFillCatalogue() ? 'Додайте першу, і вона з’явиться тут.' : 'Їх додає керівник у налаштуваннях випускного.'}</p>
            ${canFillCatalogue() ? '<button type="button" class="grad-btn grad-btn-primary" onclick="GradPage.addService()">Додати послугу</button>' : ''}</div>` : ''}
        ${categoryOrder.map(cat => {
            const items = groups[cat];
            if (!items || items.length === 0) return '';
            const colors = CATEGORY_COLORS[cat] || CATEGORY_COLORS.main;
            const isCollapsed = collapsedCategories.has(cat);
            const selectedInCat = items.filter(s => selectedServiceIds.has(s.id)).length;
            return `
            <div class="grad-category" data-cat="${cat}">
                <h3 class="grad-category-heading"><button type="button" class="grad-category-title" style="color:${colors.text};border-left:3px solid ${colors.border};padding-left:8px"
                    aria-expanded="${!isCollapsed}" aria-controls="gradCategory-${cat}" onclick="GradPage.toggleCategory('${cat}')">
                    ${CATEGORY_ICONS[cat] || ''} ${CATEGORY_LABELS[cat] || cat}
                    ${selectedInCat > 0 ? `<span class="grad-cat-count" style="background:${colors.bg};color:${colors.text}">${selectedInCat}</span>` : ''}
                    <span class="grad-chevron ${isCollapsed ? 'collapsed' : ''}" aria-hidden="true">▼</span>
                </button></h3>
                <div class="grad-category-items ${isCollapsed ? 'grad-collapsed' : ''}" id="gradCategory-${cat}">
                ${items.map(svc => renderServiceCard(svc, colors)).join('')}
                </div>
            </div>`;
        }).join('')}
        </div>

        <div class="grad-recommendations" ${recommendations.length ? '' : 'hidden'}>
            <div class="grad-rec-title">💡 Часто додають</div>
            <div class="grad-rec-items">
                ${recommendations.map(svc => `
                <button type="button" class="grad-rec-btn" onclick="GradPage.toggleService(${svc.id})">
                    ${getServiceIcon(svc)} ${_esc(svc.name)} <span class="grad-rec-price">${formatPrice(quotePrice(svc))}</span>
                </button>`).join('')}
            </div>
        </div>

        ${renderTimeline(totals)}

        </section>
        <aside class="grad-summary ${belowMin ? 'grad-summary-error' : ''}">
            <h2 class="grad-section-title">Умови події</h2>
            ${renderQuoteState()}
            <div class="grad-error" ${belowMin ? '' : 'hidden'}>⚠️ Мінімум ${minPrice} ₴/дитина!</div>
            <div class="grad-summary-grid">
                ${canViewRevenue ? `
                <div class="grad-summary-item">
                    <span class="grad-summary-label">У середньому до знижки · 1 дитина</span>
                    <span class="grad-summary-value">${formatPrice(totals.grossTotal / totals.kids)}</span>
                </div>
                <div class="grad-summary-item">
                    <span class="grad-summary-label">У середньому після знижки · 1 дитина</span>
                    <span class="grad-summary-value">${formatPrice(totals.totalAll / totals.kids)}</span>
                </div>
                <div class="grad-summary-item">
                    <span class="grad-summary-label">Разом · ${totals.kids} діт.</span>
                    <span class="grad-summary-value grad-summary-main">${formatPrice(totals.totalAll)}</span>
                </div>` : ''}
                <div class="grad-summary-item">
                    <span class="grad-summary-label">⏱️ Тривалість</span>
                    <span class="grad-summary-value">${formatDuration(totals.totalDuration)}</span>
                </div>
                <div class="grad-summary-item">
                    <span class="grad-summary-label">🎭 Аніматорів</span>
                    <span class="grad-summary-value">${totals.animators}</span>
                </div>
                ${canViewGraduationAnalytics() && canViewRevenue ? `
                <div class="grad-summary-item director-only">
                    <span class="grad-summary-label">📊 Собівартість</span>
                    <span class="grad-summary-value">${formatPrice(totals.totalCost)}</span>
                </div>
                <div class="grad-summary-item director-only">
                    <span class="grad-summary-label">📈 Дохід</span>
                    <span class="grad-summary-value" style="color:var(--grad-good)">${formatPrice(totals.profit)}</span>
                </div>
                <div class="grad-summary-item director-only">
                    <span class="grad-summary-label">📉 Маржа</span>
                    <span class="grad-summary-value">${totals.margin.toFixed(1)}%</span>
                </div>
                ` : ''}
                ${canManageGraduationSettings() && canViewGraduationAnalytics() ? `
                <div class="grad-summary-item creator-only">
                    <span class="grad-summary-label">💸 Відкат (10%)</span>
                    <span class="grad-summary-value" style="color:var(--grad-bad)">${formatPrice(totals.kickback)}</span>
                </div>
                ` : ''}
            </div>
            ${canViewRevenue ? renderPriceNotice(totals) + renderQuoteCustomer() + renderQuoteActions() : ''}
        </aside>
        </div>`;

        showMarkup(container, html);
    }

    const QUOTE_STATUS_LABELS = { draft: 'Чернетка', sent: 'Відправлено', approved: 'Погоджено', booked: 'Заброньовано', cancelled: 'Скасовано' };

    function quoteStatusLabel(quote) {
        if (quote.status !== 'booked') return QUOTE_STATUS_LABELS[quote.status] || quote.status;
        if (quoteIsBooked(quote)) return QUOTE_STATUS_LABELS.booked;
        return quote.booking?.status === 'cancelled' ? 'Бронювання скасовано' : 'Бронювання не створено';
    }

    function renderQuoteState() {
        return `
            <div class="grad-quote-state" ${openedQuote ? '' : 'hidden'}>
                <strong>${_esc(openedQuote?.quoteNumber)}</strong>
                <span class="grad-quote-badge">${openedQuote ? _esc(quoteStatusLabel(openedQuote)) : ''}</span>
                <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.startNewQuote()">Новий кошик</button>
            </div>`;
    }

    /** Agreed prices and sums are never replaced silently; the difference is shown and the manager decides. */
    function renderPriceNotice(totals) {
        const changed = changedCatalogPrices();
        const positions = totals.grossTotal * (1 - totals.discount);
        const sumDiffers = Boolean(agreedTotals()) && Math.abs(positions - totals.totalAll) >= 1;
        return `
            <div class="grad-price-notice" ${changed.length || sumDiffers ? '' : 'hidden'}>
                <p ${sumDiffers ? '' : 'hidden'}>Погоджена сума ${formatPrice(totals.totalAll)}, а за позиціями виходить ${formatPrice(positions)}.
                    Вона зміниться, лише якщо ви зміните послуги, ціни, дітей або знижку.</p>
                <p ${changed.length ? '' : 'hidden'}>Ціни цього кошика відрізняються від каталогу: ${changed.map(svc =>
                    `${_esc(svc.name)} ${formatPrice(quotePrice(svc))}, у каталозі ${formatPrice(catalogPrice(svc))}`).join('; ')}.</p>
                <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.useCatalogPrices()" ${changed.length ? '' : 'hidden'}>Взяти ціни з каталогу</button>
            </div>`;
    }

    function renderQuoteCustomer() {
        return `
            <div class="grad-customer-row" id="gradCustomerRow">
                <label for="gradCustomerSearch">Клієнт</label>
                <div class="grad-customer-linked" ${linkedCustomer ? '' : 'hidden'}>
                    <strong>${_esc(linkedCustomer?.name)}${linkedCustomer?.archived ? ' (картку архівовано)' : ''}</strong>
                    <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.removeCustomer()" aria-label="Прибрати клієнта з кошика">Прибрати</button>
                </div>
                <div class="grad-customer-search">
                    <input type="text" id="gradCustomerSearch" placeholder="${linkedCustomer ? 'Змінити: ім’я або телефон' : "Пошук за ім'ям або телефоном..."}"
                        oninput="GradPage.searchCustomer(this.value)" autocomplete="off" style="font-size:16px">
                    <div class="grad-customer-results" id="gradCustomerResults" data-live style="display:none"></div>
                </div>
                <label for="gradNotes">Примітка</label>
                <textarea id="gradNotes" class="grad-notes" rows="2" maxlength="2000" placeholder="Побажання класу, алергії, домовленості">${_esc(quoteNotes)}</textarea>
            </div>`;
    }

    function renderQuoteActions() {
        const booked = quoteIsBooked();
        const unsaved = hasUnsavedQuote();
        const canExport = canExportGraduationData(true);
        const saved = Boolean(openedQuote) && !unsaved;
        const main = booked ? { text: 'Створити копію', action: 'copyQuote()' }
            : { text: !openedQuote ? 'Створити кошик' : saved ? 'Усе збережено' : 'Зберегти зміни', action: 'saveQuote()' };
        const message = quoteProblem?.text || (booked
            ? `Заброньовано: ${quoteBookingText(openedQuote.booking)}. Умови змінюють у бронюванні, інший варіант збережіть копією.`
            : openedQuote && unsaved ? 'Є незбережені зміни.' : '');
        return `
            <div class="grad-quote-message ${quoteProblem ? 'grad-quote-problem' : ''}" id="gradQuoteMessage" role="${quoteProblem ? 'alert' : 'status'}" ${message ? '' : 'hidden'}>
                <p>${_esc(message)}</p>
                <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.openCurrentVersion()" ${quoteProblem?.changed ? '' : 'hidden'}>Відкрити чинну версію</button>
                <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.discardQuoteChanges()" ${openedQuote && unsaved && !quoteProblem?.changed ? '' : 'hidden'}>Скасувати зміни</button>
            </div>
            <div class="grad-actions">
                <button type="button" class="grad-btn ${saved && !booked ? 'grad-btn-secondary' : 'grad-btn-primary'}" onclick="GradPage.${main.action}" ${savingQuote || (saved && !booked) ? 'disabled' : ''}>
                    ${savingQuote ? 'Зберігаємо…' : main.text}
                </button>
                <button type="button" class="grad-btn ${saved ? 'grad-btn-primary' : 'grad-btn-secondary'}" onclick="GradPage.bookOpenedQuote()" ${openedQuote && !booked && openedQuote.status !== 'cancelled' ? '' : 'hidden'} ${savingQuote ? 'disabled' : ''}>
                    📅 Забронювати
                </button>
                <a class="grad-btn grad-btn-secondary" href="${_esc(quoteBookingUrl(openedQuote?.booking))}" target="_top" ${booked ? '' : 'hidden'}>Відкрити бронювання</a>
                <button type="button" class="grad-btn grad-btn-secondary" onclick="GradPage.copyQuote()" ${openedQuote && !booked ? '' : 'hidden'} ${savingQuote ? 'disabled' : ''}>
                    Створити копію
                </button>
                <button type="button" class="grad-btn grad-btn-secondary" onclick="GradPage.generateProposal()" ${canExport ? '' : 'hidden'} ${savingQuote ? 'disabled' : ''}>
                    Пропозиція клієнту
                </button>
                <button type="button" class="grad-btn grad-btn-secondary" onclick="GradPage.printProposal()" ${canExport ? '' : 'hidden'} ${savingQuote ? 'disabled' : ''}>
                    🖨️ Друк
                </button>
            </div>`;
    }

    /** The timeline opens the card of a booking only on the day of that booking, so the link names the day. */
    function quoteBookingUrl(booking) {
        const day = String(booking?.date || '').slice(0, 10);
        return `/?${day ? `date=${day}&` : ''}open=booking-details&booking=${encodeURIComponent(booking?.id || '')}`;
    }

    function quoteBookingText(booking) {
        return [String(booking?.date || '').split('-').reverse().join('.'), booking?.time, booking?.room].filter(Boolean).join(', ');
    }

    // #13: Timeline progress bar
    function renderTimeline(totals) {
        const selected = chosenServices().filter(s => serviceMinutes(s) > 0);
        if (selected.length === 0) return '';

        const totalMin = totals.totalDuration;
        return `
        <div class="grad-timeline">
            <div class="grad-timeline-header">
                <span>⏱️ Програма: ${formatDuration(totalMin)}</span>
            </div>
            <div class="grad-timeline-bar">
                ${selected.map(svc => {
                    const pct = (serviceMinutes(svc) / totalMin * 100).toFixed(1);
                    const colors = CATEGORY_COLORS[svc.category] || CATEGORY_COLORS.main;
                    return `<div class="grad-timeline-segment" style="width:${pct}%;background:${colors.border}"
                        title="${_esc(svc.name)}: ${serviceMinutes(svc)} хв">
                        ${pct > 12 ? `<span class="grad-tl-label">${_esc(svc.name.split(' ')[0])}</span>` : ''}
                    </div>`;
                }).join('')}
            </div>
            <div class="grad-timeline-legend">
                ${selected.map(svc => {
                    const colors = CATEGORY_COLORS[svc.category] || CATEGORY_COLORS.main;
                    return `<span class="grad-tl-legend-item">
                        <span class="grad-tl-dot" style="background:${colors.border}"></span>
                        ${_esc(svc.name)} — ${serviceMinutes(svc)} хв
                    </span>`;
                }).join('')}
            </div>
        </div>`;
    }

    function renderServiceCard(svc, colors) {
        const checked = selectedServiceIds.has(svc.id);
        const price = quotePrice(svc);
        const kids = getKidsCount();
        const isFormula = svc.priceType === 'formula';
        const isEntry = !!svc.entryRule;
        const icon = getServiceIcon(svc);

        // #15: Popularity badge
        let badge = '';
        if (analyticsData?.popularity) {
            const pop = analyticsData.popularity.find(p => p.serviceId === svc.id);
            if (pop && pop.percentage >= 60) badge = '<span class="grad-badge grad-badge-hit">ХІТ</span>';
        }

        let entryNote = '';
        if (svc.entryRule) {
            const count = calcEntryCount(kids, svc.entryRule);
            entryNote = `<span class="grad-entry-note" style="color:${colors.text}">${count} вх. × ${price} ₴</span>`;
        }

        return `
        <label class="grad-service-card ${checked ? 'grad-service-selected' : ''}"
               style="${checked ? `border-color:${colors.border};background:${colors.bg}` : ''}"
               data-id="${svc.id}">
            <div class="grad-service-check">
                <input type="checkbox" ${checked ? 'checked' : ''} ${isEntry && checked ? 'disabled' : ''}
                    onchange="GradPage.toggleService(${svc.id})"
                    style="accent-color:${colors.border}">
            </div>
            <div class="grad-service-icon">${icon}</div>
            <div class="grad-service-info">
                <div class="grad-service-name">${_esc(svc.name)} ${badge}</div>
                <div class="grad-service-meta">
                    ${serviceMinutes(svc) ? `<span>${serviceMinutes(svc)} хв</span>` : ''}
                    ${svc.retired ? '<span>Уже немає в каталозі</span>' : ''}
                    ${canViewGraduationRevenue() ? `
                    <span class="grad-price-badge ${isFormula ? 'grad-formula' : 'grad-fixed'}">
                        ${isFormula ? 'формула' : 'фікс'}
                    </span>
                    ` : ''}
                    ${entryNote}
                </div>
            </div>
            <div class="grad-service-price" style="color:${colors.text}">
                ${formatPrice(price)}
                <span class="grad-price-unit">${isEntry ? '/вх' : '/дит'}</span>
            </div>
            <button type="button" class="grad-info-btn" onclick="event.preventDefault();event.stopPropagation();GradPage.showInfo(${svc.id})" title="Детальніше" aria-label="Детальніше: ${_esc(svc.name)}">i</button>
        </label>`;
    }

    // Package image path helper
    const PACKAGE_GRADIENTS = {
        'best-dj': 'linear-gradient(135deg, #8B5CF6, #6D28D9)',
        'super-party': 'linear-gradient(135deg, #C9A84C, #B8942F)',
        'science-party': 'linear-gradient(135deg, #3B82F6, #1D4ED8)',
        'handmade-party': 'linear-gradient(135deg, #10B981, #059669)',
        'pizza-party': 'linear-gradient(135deg, #F59E0B, #D97706)',
        'squid-game': 'linear-gradient(135deg, #EF4444, #DC2626)',
        'neon-party': 'linear-gradient(135deg, #EC4899, #DB2777)'
    };
    const PACKAGE_BORDER_COLORS = {
        'best-dj': '#8B5CF6', 'super-party': '#C9A84C', 'science-party': '#3B82F6',
        'handmade-party': '#10B981', 'pizza-party': '#F59E0B', 'squid-game': '#EF4444',
        'neon-party': '#EC4899'
    };

    function getPackageImageHtml(slug, name, cssClass, imageUrl) {
        const gradient = PACKAGE_GRADIENTS[slug] || 'linear-gradient(135deg, #C9A84C, #B8942F)';
        const src = imageUrl || `images/catalogs/graduation/${slug}-banner.png`;
        const safeName = name.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');
        return `<img class="${cssClass}" src="${src}" alt="${safeName}"
            onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">
            <div class="${cssClass}-fallback" style="background:${gradient};display:none"><span>${safeName}</span></div>`;
    }

    function calcPackageTotals(pkg) {
        const kids = getKidsCount();
        let perChildSubtotal = 0;
        let entryFlat = 0;
        let totalDuration = 0;
        const rows = [];
        for (const item of pkg.services) {
            const svc = services.find(s => s.id === item.serviceId);
            if (svc) {
                const price = Number(item.overridePrice || getEffectivePrice(svc));
                if (svc.entryRule) {
                    entryFlat += price * calcEntryCount(kids, svc.entryRule);
                } else {
                    perChildSubtotal += price;
                }
                totalDuration += svc.durationMin || 0;
                rows.push({ name: svc.name, price, duration: svc.durationMin || 0, icon: getServiceIcon(svc), description: svc.description || '' });
            }
        }
        const totalAll = perChildSubtotal * kids + entryFlat;
        return { totalPerChild: Math.round(totalAll / kids), totalAll, totalDuration, rows };
    }

    function renderPackages(container) {
        const kids = getKidsCount();
        let html = `
        <div class="grad-packages-kids-row">
            <label for="gradPkgKids">Кількість дітей:</label>
            <div class="grad-stepper">
                <button class="grad-stepper-btn" onclick="GradPage.adjustPkgKids(-1)" aria-label="Менше дітей">−</button>
                <input type="number" id="gradPkgKids" required value="${kids}" min="1" max="99"
                    onchange="GradPage.recalcPackages()" style="font-size:16px">
                <button class="grad-stepper-btn" onclick="GradPage.adjustPkgKids(1)" aria-label="Більше дітей">+</button>
            </div>
            <button class="grad-btn grad-btn-sm" onclick="GradPage.showComparison()" ${comparePackageSlugs.size < 2 ? 'disabled' : ''}>
                📊 Порівняти (${comparePackageSlugs.size})
            </button>
            <button class="grad-btn grad-btn-sm" onclick="GradPage.exportCatalog()" ${canExportGraduationData() ? '' : 'hidden disabled'} title="Експорт каталогу для друку">
                📤 Експорт каталогу
            </button>
        </div>
        <div class="grad-packages-grid">`;

        for (const pkg of packages) {
            const { totalPerChild, totalAll, totalDuration, rows } = calcPackageTotals(pkg);
            const isComparing = comparePackageSlugs.has(pkg.slug);
            const gradient = PACKAGE_GRADIENTS[pkg.slug] || 'linear-gradient(135deg, #C9A84C, #B8942F)';
            const borderColor = PACKAGE_BORDER_COLORS[pkg.slug] || '#C9A84C';
            const cardBg = gradient.replace(/,\s*#\w+\)/, ', rgba(255,255,255,0.02))').replace(/#\w+,/, 'rgba(' + hexToRgb(borderColor) + ',0.06),');

            html += `
            <div class="grad-package-card" style="border-top:3px solid ${borderColor}" onclick="GradPage.openCatalogViewer(${packages.indexOf(pkg)})" role="button" tabindex="0"
                onkeydown="if(event.target===this && (event.key==='Enter' || event.key===' ')){event.preventDefault();GradPage.openCatalogViewer(${packages.indexOf(pkg)});}">
                <div class="grad-pkg-image-wrap" data-live>
                    ${getPackageImageHtml(pkg.slug, pkg.name, 'grad-pkg-thumb', pkg.imageUrl)}
                </div>
                <div class="grad-package-header">
                    <div class="grad-package-name">${_esc(pkg.name)}</div>
                    <label class="grad-compare-check" title="Порівняти" onclick="event.stopPropagation()">
                        <input type="checkbox" ${isComparing ? 'checked' : ''}
                            onchange="GradPage.toggleCompare('${pkg.slug}')">
                        📊
                    </label>
                </div>
                <div class="grad-pkg-price-line">
                    <span class="grad-pkg-price-main">${formatPrice(totalPerChild)}</span>
                    <span class="grad-pkg-price-unit">/дитина</span>
                </div>
                <div class="grad-pkg-meta-line">
                    <span>⏱ ${formatDuration(totalDuration)}</span>
                    <span>👶 ${rows.length} активностей</span>
                </div>
                <div class="grad-pkg-total-line">Всього (${kids} діт.): <strong>${formatPrice(totalAll)}</strong></div>
                <div class="grad-pkg-actions" onclick="event.stopPropagation()">
                    <button class="grad-btn grad-btn-sm grad-pkg-select-btn" onclick="GradPage.selectPackage('${pkg.slug}')">Обрати пакет</button>
                    <button class="grad-btn grad-btn-sm" onclick="GradPage.openCatalogViewer(${packages.indexOf(pkg)})" title="Переглянути">👁</button>
                </div>
            </div>`;
        }
        html += '</div>';

        showMarkup(container, html);
    }

    // Hex to RGB helper
    function hexToRgb(hex) {
        const r = parseInt(hex.slice(1, 3), 16);
        const g = parseInt(hex.slice(3, 5), 16);
        const b = parseInt(hex.slice(5, 7), 16);
        return `${r},${g},${b}`;
    }

    // === PREMIUM CATALOG VIEWER v32.0 ===
    let catalogViewerIndex = 0;
    let touchStartX = 0;

    // Package color themes (geometric mosaic palettes per spec)
    const PACKAGE_THEMES = {
        'best-dj': {
            bg1: '#e8d0f0', bg2: '#d4b8e8', bg3: '#c0a0d8',
            accent: '#9333ea', accentLight: 'rgba(147,51,234,0.15)',
            heroGradient: 'linear-gradient(135deg, #8e24aa, #e040fb)',
            emoji: '🎧'
        },
        'super-party': {
            bg1: '#f0e0c0', bg2: '#e8d4a8', bg3: '#d8c490',
            accent: '#C9A84C', accentLight: 'rgba(201,168,76,0.15)',
            heroGradient: 'linear-gradient(135deg, #C9A84C, #e8c84c)',
            emoji: '🎉'
        },
        'science-party': {
            bg1: '#c8d8f0', bg2: '#b0c8e8', bg3: '#98b8d8',
            accent: '#3B82F6', accentLight: 'rgba(59,130,246,0.15)',
            heroGradient: 'linear-gradient(135deg, #3B82F6, #60a5fa)',
            emoji: '🧪'
        },
        'handmade-party': {
            bg1: '#b8e8d0', bg2: '#a0d8c0', bg3: '#88c8b0',
            accent: '#10B981', accentLight: 'rgba(16,185,129,0.15)',
            heroGradient: 'linear-gradient(135deg, #059669, #34d399)',
            emoji: '✂️'
        },
        'pizza-party': {
            bg1: '#f0e8c0', bg2: '#e8dca0', bg3: '#dcd088',
            accent: '#f59e0b', accentLight: 'rgba(245,158,11,0.15)',
            heroGradient: 'linear-gradient(135deg, #d97706, #fbbf24)',
            emoji: '🍕'
        },
        'squid-game': {
            bg1: '#f0c8c8', bg2: '#e8b0b0', bg3: '#d89898',
            accent: '#ef4444', accentLight: 'rgba(239,68,68,0.15)',
            heroGradient: 'linear-gradient(135deg, #dc2626, #f87171)',
            emoji: '🦑'
        },
        'neon-party': {
            bg1: '#e8c0e0', bg2: '#d8a8d0', bg3: '#c890c0',
            accent: '#ec4899', accentLight: 'rgba(236,72,153,0.15)',
            heroGradient: 'linear-gradient(135deg, #db2777, #f472b6)',
            emoji: '💜'
        }
    };

    function formatDurationHours(totalMin) {
        const hours = totalMin / 60;
        if (hours === Math.floor(hours)) return String(Math.floor(hours));
        return hours.toFixed(1).replace('.0', '');
    }

    function openCatalogViewer(index) {
        catalogViewerIndex = index;
        renderCatalogViewer();
    }

    function renderCatalogViewer() {
        const pkg = packages[catalogViewerIndex];
        if (!pkg) return;

        const { totalPerChild, totalDuration, rows } = calcPackageTotals(pkg);
        const theme = PACKAGE_THEMES[pkg.slug] || PACKAGE_THEMES['super-party'];
        const minKids = pkg.minKids || 7;
        const maxKids = pkg.maxKids || 50;

        // Hero image or placeholder
        const imgSrc = pkg.imageUrl || `images/catalogs/graduation/${pkg.slug}-banner.png`;
        const heroHtml = `
            <img class="catalog-hero-img" src="${imgSrc}" alt="${_esc(pkg.name)}"
                onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">
            <div class="catalog-hero-placeholder" style="background:${theme.heroGradient};display:none">
                <span class="catalog-hero-emoji">${theme.emoji}</span>
            </div>`;

        // Services list (uppercase names)
        const servicesHtml = rows.map(r =>
            `<li>${_esc(r.name.toUpperCase())}</li>`
        ).join('');

        // Service descriptions (catalog_description or fallback to description)
        const descsHtml = rows.filter(r => {
            const svc = services.find(s => s.name === r.name);
            return svc && (svc.catalogDescription || svc.description);
        }).map(r => {
            const svc = services.find(s => s.name === r.name);
            const desc = svc.catalogDescription || svc.description || '';
            return `<div class="catalog-desc-item"><strong>${_esc(r.name.toUpperCase())}</strong> — ${_esc(desc)}</div>`;
        }).join('');

        // Create or reuse viewer
        let viewer = document.getElementById('catalogViewer');
        if (!viewer) {
            viewer = document.createElement('div');
            viewer.id = 'catalogViewer';
            viewer.className = 'catalog-viewer';
        }
        const viewerHost = document.getElementById('gradContent') || document.querySelector('.grad-page') || document.body;
        if (viewer.parentElement !== viewerHost) viewerHost.appendChild(viewer);

        viewer.innerHTML = `
            <div class="catalog-viewer-topbar">
                <div class="catalog-topbar-actions">
                    <button onclick="GradPage.exportCatalog()" ${canExportGraduationData() ? '' : 'hidden disabled'}>📤 Експорт</button>
                    <button onclick="GradPage.printPackagePage(${catalogViewerIndex})" ${canExportGraduationData() ? '' : 'hidden disabled'}>🖨️ Друк</button>
                </div>
                <button class="catalog-nav-btn" onclick="GradPage.catalogNav(-1)" ${catalogViewerIndex === 0 ? 'disabled' : ''}>◀</button>
                <span class="catalog-page-counter">${catalogViewerIndex + 1} / ${packages.length}</span>
                <button class="catalog-nav-btn" onclick="GradPage.catalogNav(1)" ${catalogViewerIndex === packages.length - 1 ? 'disabled' : ''}>▶</button>
                <button class="catalog-close-btn" onclick="GradPage.closeCatalogViewer()" title="Закрити">✕</button>
            </div>
            <div class="catalog-page-wrapper">
                <div class="catalog-page-bg" id="catalogPage"
                    style="--catalog-bg-1:${theme.bg1};--catalog-bg-2:${theme.bg2};--catalog-bg-3:${theme.bg3}">

                    <!-- Hero -->
                    <div class="catalog-hero">${heroHtml}</div>

                    <!-- Info Card -->
                    <div class="catalog-info-card">
                        <div class="catalog-pkg-label">ВИПУСКНИЙ</div>
                        <div class="catalog-pkg-title">${_esc(pkg.name.toUpperCase())}</div>
                        <div class="catalog-info-row">
                            <div class="catalog-info-item">
                                <span class="catalog-info-icon">⏱</span>
                                <span class="catalog-info-value">${formatDurationHours(totalDuration)}</span>
                                <span class="catalog-info-unit">${totalDuration >= 120 ? 'ГОДИНИ' : totalDuration >= 60 ? 'ГОДИНА' : 'ХВ'}</span>
                            </div>
                            <div class="catalog-info-item">
                                <span class="catalog-info-icon">👥</span>
                                <span class="catalog-info-value">${minKids}-${maxKids}</span>
                                <span class="catalog-info-unit">ДІТЕЙ</span>
                            </div>
                            <div class="catalog-info-item">
                                <span class="catalog-info-icon">₴</span>
                                <span class="catalog-info-value">${Math.round(totalPerChild)}</span>
                                <span class="catalog-info-unit">/ДИТИНА</span>
                            </div>
                        </div>
                        <div class="catalog-info-disclaimer">
                            * В розважальному парку діти знаходяться увесь день. Це загальна тривалість заходів з нашими ведучими. В залежності від кількості учасників час може змінюватися.
                        </div>
                    </div>

                    <!-- Services Card -->
                    <div class="catalog-services-card" style="background:${theme.accentLight};border:2px solid ${theme.accent}40">
                        <ul class="catalog-services-list">${servicesHtml}</ul>
                    </div>

                    <!-- Descriptions Card -->
                    ${descsHtml ? `<div class="catalog-desc-card">${descsHtml}</div>` : ''}
                </div>
            </div>

            <div class="catalog-viewer-cta-bar">
                <button class="catalog-cta-primary" onclick="GradPage.closeCatalogViewer();GradPage.selectPackage('${pkg.slug}')">
                    Обрати цей пакет
                </button>
                <button class="catalog-cta-secondary" onclick="GradPage.shareCatalogPage(${catalogViewerIndex})">
                    📤 Поділитись
                </button>
            </div>`;

        viewer.style.display = 'block';
        document.body.classList.add('graduation-catalog-viewer-open');
        requestAnimationFrame(() => viewer.scrollIntoView({ block: 'start', behavior: 'smooth' }));

        // Touch swipe
        const page = document.getElementById('catalogPage');
        if (!page) return;
        viewer._touchStartHandler = (e) => { touchStartX = e.touches[0].clientX; };
        viewer._touchEndHandler = (e) => {
            const dx = e.changedTouches[0].clientX - touchStartX;
            if (Math.abs(dx) > 60) {
                if (dx > 0 && catalogViewerIndex > 0) catalogNav(-1);
                else if (dx < 0 && catalogViewerIndex < packages.length - 1) catalogNav(1);
            }
        };
        page.addEventListener('touchstart', viewer._touchStartHandler, { passive: true });
        page.addEventListener('touchend', viewer._touchEndHandler, { passive: true });

        // Keyboard nav
        viewer._keyHandler = (e) => {
            if (e.key === 'Escape') closeCatalogViewer();
            if (e.key === 'ArrowLeft') catalogNav(-1);
            if (e.key === 'ArrowRight') catalogNav(1);
        };
        document.addEventListener('keydown', viewer._keyHandler);
    }

    function catalogNav(dir) {
        const newIdx = catalogViewerIndex + dir;
        if (newIdx < 0 || newIdx >= packages.length) return;
        catalogViewerIndex = newIdx;
        renderCatalogViewer();
    }

    function closeCatalogViewer() {
        const viewer = document.getElementById('catalogViewer');
        if (viewer) {
            if (viewer._keyHandler) document.removeEventListener('keydown', viewer._keyHandler);
            const page = document.getElementById('catalogPage');
            if (page) {
                if (viewer._touchStartHandler) page.removeEventListener('touchstart', viewer._touchStartHandler);
                if (viewer._touchEndHandler) page.removeEventListener('touchend', viewer._touchEndHandler);
            }
            viewer.remove();
        }
        document.body.classList.remove('graduation-catalog-viewer-open');
        document.body.style.overflow = '';
    }

    function shareCatalogPage(index) {
        const pkg = packages[index];
        if (!pkg) return;
        const text = `Випускний "${pkg.name}" — ${formatPrice(calcPackageTotals(pkg).totalPerChild)}/дитина\n${graduationBusinessLabel()}`;
        if (navigator.share) {
            navigator.share({ title: `Випускний: ${pkg.name}`, text }).catch(() => {});
        } else {
            navigator.clipboard.writeText(text).then(() => {
                if (window.showNotification) showNotification('Скопійовано!', 'success');
            }).catch(() => {});
        }
    }

    function exportCatalog() {
        if (!guardGraduationExport()) return;
        const token = localStorage.getItem('pzp_token');
        const exportPath = GRADUATION_CATALOG_EXPORT_TOKEN_PREFIX.replace(/^\/api/, '') + encodeURIComponent(token || '');
        const url = graduationApiUrl(exportPath);
        if (typeof openSafeNewTab === 'function') openSafeNewTab(url);
        else window.open(url, '_blank', 'noopener,noreferrer');
    }

    function printPackagePage(index) {
        if (!guardGraduationExport()) return;
        const token = localStorage.getItem('pzp_token');
        const pkg = packages[index];
        if (!pkg) return;
        const exportPath = GRADUATION_CATALOG_EXPORT_TOKEN_PREFIX.replace(/^\/api/, '') + encodeURIComponent(token || '') + '#pkg-' + pkg.slug;
        const url = graduationApiUrl(exportPath);
        if (typeof openSafeNewTab === 'function') openSafeNewTab(url);
        else window.open(url, '_blank', 'noopener,noreferrer');
    }

    // #8: Package comparison modal
    function showComparison() {
        if (comparePackageSlugs.size < 2) {
            showNotification('Оберіть мінімум 2 пакети для порівняння', 'error');
            return;
        }

        const pkgs = packages.filter(p => comparePackageSlugs.has(p.slug));
        const kids = getKidsCount();

        // Collect all unique services across selected packages
        const allServiceIds = new Set();
        for (const pkg of pkgs) {
            for (const item of pkg.services) allServiceIds.add(item.serviceId);
        }

        const allSvcs = Array.from(allServiceIds).map(id => services.find(s => s.id === id)).filter(Boolean);
        allSvcs.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));

        let rows = allSvcs.map(svc => {
            const cells = pkgs.map(pkg => {
                const item = pkg.services.find(i => i.serviceId === svc.id);
                return item ? '✅' : '—';
            });
            return `<tr><td>${getServiceIcon(svc)} ${_esc(svc.name)}</td>${cells.map(c => `<td style="text-align:center">${c}</td>`).join('')}</tr>`;
        });

        // Totals row
        const totalCells = pkgs.map(pkg => {
            const total = calcPackageTotals(pkg).totalPerChild;
            return `<td style="text-align:center;font-weight:800;color:var(--grad-ink-main)">${formatPrice(total)}/дит</td>`;
        });

        const modal = document.getElementById('gradInfoModal');
        if (!modal) return;
        const modalContent = modal.querySelector('.grad-modal-content');
        if (!modalContent) return;
        modalContent.innerHTML = `
        <div class="grad-modal-header">
            <h3>📊 Порівняння пакетів</h3>
            <button type="button" class="grad-modal-close" aria-label="Закрити" onclick="GradPage.closeInfoModal()">&times;</button>
        </div>
        <div class="grad-modal-body" style="overflow-x:auto">
            <table class="grad-compare-table">
                <thead>
                    <tr><th>Послуга</th>${pkgs.map(p => `<th>${_esc(p.name)}</th>`).join('')}</tr>
                </thead>
                <tbody>
                    ${rows.join('')}
                </tbody>
                <tfoot>
                    <tr><td><strong>Разом</strong></td>${totalCells.join('')}</tr>
                </tfoot>
            </table>
        </div>`;
        openInfoModal('Порівняння пакетів');
    }

    function quoteOverview(q) {
        const time = [q.eventStartTime, q.eventEndTime].filter(Boolean).join('–');
        const date = value => dateText(value) || 'Дата не вказана';
        const list = Array.isArray(q.selectedServices) ? q.selectedServices : [];
        const timing = Array.isArray(q.serviceTiming) ? q.serviceTiming : [];
        const line = (key, value) => `<div><dt>${key}</dt><dd>${_esc(String(value ?? '—'))}</dd></div>`;
        const total = canViewGraduationRevenue() && q.totalAll != null
            ? Number(q.totalAll).toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₴' : '';
        return `<details class="grad-overview">
            <summary>Картка події · ${_esc(q.quoteNumber)} · ${_esc(date(q.eventDate))}</summary>
            <div class="grad-overview-grid">
                <section><h3>Програма</h3>
                    <p>${_esc(time) || 'Час ще не погоджено'}</p>
                    <ol>${(timing.length ? timing : list).map(item => `<li>${_esc([item?.startTime,
                        item?.name || item?.title || 'Послуга', item?.durationMin ? item.durationMin + ' хв' : '']
                        .filter(Boolean).join(' · '))}</li>`).join('')}</ol>
                    <p>Кімната, кухня та спосіб оплати перевіряються у бронюванні.</p>
                </section>
                <section><h3>Умови події</h3><dl>
                    ${line('Статус кошика', quoteStatusLabel(q))}
                    ${line('Бронювання', quoteIsBooked(q) ? `${q.booking.id} · ${quoteBookingText(q.booking)}` : 'Не створено')}
                    ${line('Клієнт', q.customer ? q.customer.name + (q.customer.archived ? ' (картку архівовано)' : '')
                        : q.customerId ? '№ ' + q.customerId : 'Не вибрано')}
                    ${line('Кількість дітей', q.kidsCount)}
                    ${q.notes ? line('Примітка', q.notes) : ''}
                    ${line('Список дипломів', q.diplomaContextText || q.childPack?.name || 'Не вказано')}
                    ${total ? line('Знижка', (q.discountPercent ?? 0) + '%') + line('Разом', total) : ''}
                    ${line('Створено', date(q.createdAt))}${line('Оновлено', date(q.updatedAt))}
                </dl></section>
            </div>
        </details>`;
    }


    async function renderQuotes(container) {
        const current = viewGuard();
        if (!container.querySelector('.grad-quotes-filter')) container.innerHTML = '<div class="grad-empty">Завантаження кошиків...</div>';
        if (!await loadQuotes(container, current) || !current()) return;
        const filters = [['', 'Всі'], ['draft', '📝 Чернетки'], ['sent', '📤 Відправлені'], ['approved', '✅ Погоджені'],
            ['booked', '📅 Заброньовані'], ['cancelled', '❌ Скасовані']];
        const html = `
        <div class="grad-quotes-filter">
            ${filters.map(([status, label]) => `<button type="button" class="grad-filter-btn ${status === filterStatus ? 'active' : ''}" data-status="${status}"
                aria-pressed="${status === filterStatus}" onclick="GradPage.filterQuotes('${status}')">${label}</button>`).join('')}
        </div>
        <div class="grad-quotes-list">
            ${quotes.map(q => `
                <article class="grad-quote-pair" id="gradQuote${q.id}" data-status="${_esc(q.status)}">
                <div class="grad-quote-row" data-status="${_esc(q.status)}">
                    <div class="grad-quote-number">${_esc(q.quoteNumber)}</div>
                    <div class="grad-quote-info">
                        <span>👶 ${childrenText(q.kidsCount)}</span>
                        ${canViewGraduationRevenue() ? `<span>💰 ${formatPrice(q.totalAll)}</span>` : ''}
                        ${q.customer ? `<span>${_esc(q.customer.name)}</span>` : ''}
                    </div>
                    ${renderQuoteStatus(q)}
                    <div class="grad-quote-date">Створено ${new Date(q.createdAt).toLocaleDateString('uk-UA')}</div>
                    <div class="grad-quote-actions">
                        ${canViewGraduationRevenue() ? `<button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.loadQuote(${q.id})">Відкрити</button>` : ''}
                        ${q.status !== 'booked' && canExportGraduationData(true) ? `<button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.viewProposal(${q.id})">Пропозиція</button>` : ''}
                        ${canViewGraduationRevenue() && q.status !== 'cancelled' && !quoteIsBooked(q) ? `<button type="button" class="grad-btn grad-btn-sm grad-btn-book" onclick="GradPage.convertToBooking(${q.id})">📅 Забронювати</button>` : ''}
                        ${quoteIsBooked(q) ? `<a class="grad-btn grad-btn-sm" href="${_esc(quoteBookingUrl(q.booking))}" target="_top">Відкрити бронювання</a>` : ''}
                    </div>
                </div>
                ${quoteOverview(q)}
                </article>`).join('')}
            <div class="grad-empty" id="gradQuotesEmpty" hidden></div>
        </div>`;
        showMarkup(container, html);
        filterQuotes(filterStatus);
    }

    const QUOTE_STATUS_COLORS = { draft: 'var(--grad-ink-extra)', sent: 'var(--grad-ink-game)', approved: 'var(--grad-good)', booked: 'var(--grad-ink-main)', cancelled: 'var(--grad-bad)' };

    /** «Заброньовано» comes only together with a booking; everything else a manager sets here. */
    function renderQuoteStatus(q) {
        const color = `color:${QUOTE_STATUS_COLORS[q.status] || 'inherit'}`;
        if (quoteIsBooked(q)) {
            return `<div class="grad-quote-status" style="${color}">${_esc(quoteStatusLabel(q))} · ${_esc(quoteBookingText(q.booking))}</div>`;
        }
        const own = ['draft', 'sent', 'approved', 'cancelled'];
        return `
            <div class="grad-quote-status">
                <select aria-label="Статус кошика ${_esc(q.quoteNumber)}" onchange="GradPage.changeQuoteStatus(${q.id}, this)">
                    ${own.includes(q.status) ? '' : `<option value="${_esc(q.status)}" selected disabled>${_esc(quoteStatusLabel(q))}</option>`}
                    ${own.map(status => `<option value="${status}" ${status === q.status ? 'selected' : ''}>${QUOTE_STATUS_LABELS[status]}</option>`).join('')}
                </select>
            </div>`;
    }

    async function changeQuoteStatus(id, select) {
        const quote = quotes.find(q => q.id === id);
        const status = select.value;
        if (!quote || status === quote.status) return;
        if (status === 'cancelled' && !await confirmModal(`Скасувати кошик ${quote.quoteNumber}? Згодом його можна повернути в роботу.`,
            { okText: 'Скасувати кошик', cancelText: 'Залишити', safeDefault: true })) {
            select.value = quote.status;
            return;
        }
        const current = viewGuard();
        select.disabled = true;
        try {
            const saved = await gradApi('PATCH', `/graduation/quotes/${id}/status`, { status, updatedAt: quote.updatedAt });
            // The same quote on the constructor screen follows, unless somebody else changed it before.
            if (openedQuote?.id === id && openedQuote.updatedAt === quote.updatedAt) {
                Object.assign(openedQuote, { status: saved.status, updatedAt: saved.updatedAt });
                keepQuoteDraft();
            }
            showNotification(`Кошик ${quote.quoteNumber}: ${QUOTE_STATUS_LABELS[status].toLowerCase()}`, 'success');
        } catch (err) {
            showNotification(err.unanswered ? 'Немає підтвердження від сервера. Перевірте статус у списку.' : err.message, 'error');
        }
        select.disabled = false;
        if (current()) renderCurrentTab();
    }

    // === DIPLOMAS ===

    function countText(count, [one, few, many]) {
        const last = count % 10;
        const word = count % 100 > 10 && count % 100 < 15 ? many : last === 1 ? one : last > 1 && last < 5 ? few : many;
        return `${count} ${word}`;
    }

    const childrenText = count => countText(Number(count) || 0, ['дитина', 'дитини', 'дітей']);

    function dateText(value) {
        return value && Number.isFinite(new Date(value).getTime())
            ? new Date(value).toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv' }) : '';
    }

    function genderLabel(gender) {
        return { girl: 'Дівчинка', boy: 'Хлопчик', neutral: 'Нейтрально', unspecified: 'Не вказано' }[gender] || 'Не вказано';
    }

    function genderSourceLabel(source) {
        return { manual: 'вказано вручну', suggested: 'підказка за іменем', imported: 'зі списку' }[source] || 'потрібно перевірити';
    }

    const DIPLOMA_STATUS_LABELS = { draft: 'Чернетка', generated: 'Готовий', exported: 'У PDF', printed: 'Надруковано' };

    function packContextText(pack = diplomaPack) {
        if (!pack) return '';
        return pack.diplomaContextText || pack.institutionLabel || [pack.schoolName, pack.classLabel, pack.groupLabel].filter(Boolean).join(' ') || packName(pack);
    }

    /** A list that was made together with the quote carries only the quote number: it has no name of its own yet. */
    function packName(pack) {
        return /GRAD-\d{4}-\d+$/.test(pack?.name || '') ? '' : pack?.name || '';
    }

    function packFormFields(pack = {}, options = {}) {
        const compact = options.compact === true;
        const coreFields = [
            { key: 'name', label: 'Назва списку', defaultValue: packName(pack) || packContextText(pack) || '', required: true, placeholder: 'НВК 146 · 4-Б клас' },
            { key: 'diplomaContextText', label: 'Рядок на дипломі', defaultValue: pack.diplomaContextText || packContextText(pack) || '', required: true, placeholder: '4-Б клас НВК 146' },
            { key: 'schoolName', label: 'Заклад', defaultValue: pack.schoolName || '', placeholder: 'НВК 146' },
            { key: 'classLabel', label: 'Клас / група', defaultValue: pack.classLabel || '', placeholder: '4-Б клас' },
            { key: 'wordingMode', label: 'Текст диплома', type: 'select', defaultValue: pack.wordingMode || 'standard', options: [
                { value: 'standard', label: 'Звичайний випускний' },
                { value: 'institution_graduate', label: 'Випускник закладу' }
            ] }
        ];
        if (compact) return coreFields;
        return [
            ...coreFields,
            { key: 'groupLabel', label: 'Додаткова група', defaultValue: pack.groupLabel || '', placeholder: 'за потреби' },
            { key: 'note', label: 'Нотатка', type: 'textarea', defaultValue: pack.note || '' }
        ];
    }

    async function loadDiplomaRoster(quoteId, current) {
        const data = await gradApi('GET', `/graduation/quotes/${quoteId}/children`);
        if (!current()) return;
        diplomaRoster = Array.isArray(data.children) ? data.children : [];
        diplomaSummary = data.summary || null;
        diplomaPack = data.pack || data.quote?.childPack || null;
    }

    /** What the event is: the same facts a manager checks before printing names. */
    function diplomaEventFacts(quote) {
        const time = [quote.eventStartTime, quote.eventEndTime].filter(Boolean).join('–');
        return [
            [dateText(quote.eventDate) || 'Дату не вказано', time].filter(Boolean).join(', '),
            quote.customer?.name || (quote.customerId ? `Клієнт № ${quote.customerId}` : 'Клієнта не вибрано'),
            childrenText(quote.kidsCount)
        ];
    }

    async function renderDiplomas(container) {
        const current = viewGuard();
        // Another event starts from an empty screen: a button never belongs to the previous list.
        if (container.querySelector('.grad-diplomas')?.dataset.quote !== String(diplomaQuoteId)) {
            container.innerHTML = '<div class="grad-empty" role="status">Завантаження дипломів...</div>';
        }
        if (!await loadQuotes(container, current) || !current()) return;
        if (!quotes.length) {
            container.innerHTML = `
            <div class="grad-diplomas">
                <div class="grad-diploma-empty">
                    <h3>Спочатку збережіть кошик випускного</h3>
                    <p>Список дітей на дипломи прив’язаний до одного кошика, тому діти й побажання різних випускних не змішуються.</p>
                    <button type="button" class="grad-btn grad-btn-primary" onclick="GradPage.switchTab('constructor')">Перейти в конструктор</button>
                </div>
            </div>`;
            return;
        }

        if (!quotes.some(q => String(q.id) === String(diplomaQuoteId))) {
            diplomaQuoteId = (quotes.find(q => q.status !== 'cancelled') || quotes[0]).id;
        }

        try {
            const [template, packs] = await Promise.all([
                gradApi('GET', '/graduation/diploma/template'),
                gradApi('GET', '/graduation/child-packs'),
                loadDiplomaRoster(diplomaQuoteId, current)
            ]);
            if (!current()) return;
            diplomaTemplate = template;
            childPacks = Array.isArray(packs) ? packs : [];
        } catch (err) {
            if (current()) container.innerHTML = loadFailureHtml(err.unanswered || err.status !== 403
                ? 'Не вдалося завантажити дипломи. Збережене не зникло, повторіть спробу.' : err.message, 'GradPage.refresh()');
            return;
        }

        const selectedQuote = quotes.find(q => String(q.id) === String(diplomaQuoteId));
        const summary = diplomaSummary || { total: 0, needsGenderReview: 0, customWishes: 0, generated: 0 };
        const pack = diplomaPack;
        const listName = packName(pack);
        const contextText = packContextText(pack);
        const wordingMode = pack?.wordingMode || summary.wordingMode || 'standard';
        const hasRoster = Number(summary.total || 0) > 0;
        const rosterDisabled = hasRoster ? '' : 'disabled';
        const exportHidden = canExportGraduationData() ? '' : 'hidden';
        const repeated = summary.repeatedNames || [];
        const quoteOptions = quotes.map(q => `
            <option value="${q.id}" ${String(q.id) === String(diplomaQuoteId) ? 'selected' : ''}>${_esc([
                q.quoteNumber, dateText(q.eventDate) || 'без дати', q.customer?.name || childrenText(q.kidsCount), q.status === 'cancelled' ? quoteStatusLabel(q) : ''
            ].filter(Boolean).join(' · '))}</option>`).join('');

        showMarkup(container, `
        <div class="grad-diplomas" data-quote="${diplomaQuoteId}">
            <div class="grad-diploma-hero">
                <div>
                    <div class="grad-diploma-kicker">${_esc(selectedQuote.quoteNumber)}</div>
                    <h2>Дипломи випускників</h2>
                    <p>Список дітей одного випускного, побажання для кожної дитини й готові до друку дипломи.</p>
                </div>
                <div class="grad-diploma-template-card">
                    <span>Шаблон</span>
                    <strong>${_esc(diplomaTemplate?.name || 'Класичний диплом')}</strong>
                    <small>Аркуш А4, одна дитина на сторінці</small>
                </div>
            </div>

            <div class="grad-diploma-workflow" aria-label="Робочий процес дипломів">
                <section class="grad-diploma-step grad-diploma-step-quote">
                    <div class="grad-diploma-step-head">
                        <span class="grad-diploma-step-index">1</span>
                        <div>
                            <strong>Обери випускний</strong>
                            <small>У кожного кошика свій список дітей.</small>
                        </div>
                    </div>
                    <label class="grad-diploma-quote-select">
                        <span>Кошик / випускний</span>
                        <select onchange="GradPage.selectDiplomaQuote(this.value)">${quoteOptions}</select>
                    </label>
                    <div class="grad-diploma-context">
                        ${diplomaEventFacts(selectedQuote).map(fact => `<span>${_esc(fact)}</span>`).join(' ')}
                        ${quoteIsBooked(selectedQuote) ? `<a class="grad-btn grad-btn-sm" href="${_esc(quoteBookingUrl(selectedQuote.booking))}" target="_top">Відкрити бронювання</a>`
                            : `<span>${_esc(quoteStatusLabel(selectedQuote))}</span>`}
                    </div>
                </section>

                <section class="grad-diploma-step grad-diploma-step-roster">
                    <div class="grad-diploma-step-head">
                        <span class="grad-diploma-step-index">2</span>
                        <div>
                            <strong>Список дітей</strong>
                            <small>Додай дітей по одній або встав готовий список класу.</small>
                        </div>
                    </div>
                    <div class="grad-diploma-step-actions">
                        <button type="button" class="grad-btn grad-btn-sm grad-btn-primary" onclick="GradPage.importDiplomaChildren()">Вставити списком</button>
                        <button type="button" class="grad-btn grad-btn-sm grad-btn-primary-soft" onclick="GradPage.addDiplomaChild()">Додати дитину</button>
                    </div>
                    <div class="grad-diploma-utility-actions" role="group" aria-label="Керування списком дітей">
                        <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.createDiplomaPack()">${listName ? 'Новий список' : 'Назвати список'}</button>
                        <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.selectDiplomaPack()">Вибрати інший</button>
                        <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.editDiplomaPack()" ${listName ? '' : 'hidden'}>Змінити назву й клас</button>
                    </div>
                </section>

                <section class="grad-diploma-step grad-diploma-step-output">
                    <div class="grad-diploma-step-head">
                        <span class="grad-diploma-step-index">3</span>
                        <div>
                            <strong>Перегляд і друк</strong>
                            <small>${hasRoster ? 'Перевір побажання й диплом, потім збережи всі одним файлом.' : 'Спочатку додай дітей.'}</small>
                        </div>
                    </div>
                    <div class="grad-diploma-step-actions grad-diploma-output-actions">
                        <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.generateDiplomaWishes()" ${rosterDisabled}>Автопобажання</button>
                        <button type="button" class="grad-btn grad-btn-sm grad-btn-primary" onclick="GradPage.previewDiploma()" ${rosterDisabled}>Переглянути диплом</button>
                        <button type="button" class="grad-btn grad-btn-sm grad-btn-primary-soft" onclick="GradPage.exportDiplomasPdf()" ${exportHidden} ${rosterDisabled}>Зберегти всі в PDF</button>
                    </div>
                    <div class="grad-diploma-utility-actions" role="group" aria-label="Список дітей у файлі" ${exportHidden}>
                        <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.printDiplomaSheet()" ${rosterDisabled}>Друк списку</button>
                        <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.exportDiplomaRoster('xlsx')" ${rosterDisabled}>Список Excel</button>
                        <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.exportDiplomaRoster('csv')" ${rosterDisabled}>Список CSV</button>
                    </div>
                </section>
            </div>

            <div class="grad-diploma-pack-card">
                <div class="grad-diploma-pack-main">
                    <span class="grad-diploma-pack-kicker">Рядок на дипломах</span>
                    <strong>${_esc(contextText || 'Клас ще не вказано')}</strong>
                    <small>${listName ? `Список «${_esc(listName)}»` : 'Назвіть список, щоб на дипломах був клас і заклад.'}</small>
                </div>
                <label class="grad-diploma-mode-toggle">
                    <input type="checkbox" ${wordingMode === 'institution_graduate' ? 'checked' : ''} onchange="GradPage.toggleDiplomaWordingMode(this.checked)" ${pack ? '' : 'disabled'}>
                    <span>Текст «звання випускника закладу»</span>
                </label>
            </div>

            <div class="grad-diploma-summary">
                <div><strong>${summary.total || 0} з ${selectedQuote.kidsCount || 0}</strong><span>дітей у списку</span></div>
                <div><strong>${summary.needsGenderReview || 0}</strong><span>стать перевірити</span></div>
                <div><strong>${summary.customWishes || 0}</strong><span>власних побажань</span></div>
                <div><strong>${summary.generated || 0}</strong><span>готові до друку</span></div>
            </div>

            <div class="grad-diploma-notice" role="status" ${repeated.length ? '' : 'hidden'}>Однакові імена у списку: ${
                _esc(repeated.map(item => `${item.fullName} (${item.count})`).join(', '))}. Перевірте, чи це різні діти. Зайвий запис можна видалити.</div>

            ${renderDiplomaRosterTable()}
        </div>`);
    }

    function renderDiplomaRosterTable() {
        if (!diplomaRoster.length) {
            return `
            <div class="grad-diploma-empty">
                <h3>Список дітей порожній</h3>
                <p>Скопіюйте список класу з повідомлення або з Excel: одна дитина в рядку. Перед збереженням програма покаже кожен рядок.</p>
                <div class="grad-diploma-empty-actions">
                    <button type="button" class="grad-btn grad-btn-primary" onclick="GradPage.importDiplomaChildren()">Вставити списком</button>
                    <button type="button" class="grad-btn grad-btn-secondary" onclick="GradPage.addDiplomaChild()">Додати дитину</button>
                </div>
            </div>`;
        }

        return `
        <div class="grad-diploma-table">
            <div class="grad-diploma-row grad-diploma-head">
                <span>ПІБ</span><span>Стать</span><span>Побажання</span><span>Диплом</span><span>Дії</span>
            </div>
            ${diplomaRoster.map(child => `
            <div class="grad-diploma-row">
                <div>
                    <strong>${_esc(child.fullName)}</strong>
                    ${child.classLabel ? `<small>${_esc(child.classLabel)}</small>` : ''}
                </div>
                <div>
                    <span class="grad-diploma-pill ${child.genderSource === 'manual' || child.genderSource === 'imported' ? 'ok' : 'warn'}">${genderLabel(child.gender)}</span>
                    <small>${genderSourceLabel(child.genderSource)}</small>
                </div>
                <div class="grad-diploma-wish-cell">${_esc(child.finalWish || child.autoWish || child.customWish || 'Підбере програма')}</div>
                <div><span class="grad-diploma-pill">${_esc(DIPLOMA_STATUS_LABELS[child.diplomaStatus] || DIPLOMA_STATUS_LABELS.draft)}</span></div>
                <div class="grad-diploma-actions">
                    <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.previewDiploma(${child.id})" aria-label="Переглянути диплом: ${_esc(child.fullName)}">Диплом</button>
                    <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.editDiplomaChild(${child.id})" aria-label="Редагувати: ${_esc(child.fullName)}">Редагувати</button>
                    <button type="button" class="grad-btn grad-btn-sm grad-btn-clear" onclick="GradPage.deleteDiplomaChild(${child.id})" aria-label="Видалити: ${_esc(child.fullName)}">Видалити</button>
                </div>
            </div>`).join('')}
        </div>`;
    }

    function diplomaGenderOptions(value) {
        return [
            { value: 'unspecified', label: 'Підказати за іменем' },
            { value: 'girl', label: 'Дівчинка' },
            { value: 'boy', label: 'Хлопчик' },
            { value: 'neutral', label: 'Нейтрально' }
        ].map(opt => ({ ...opt, selected: opt.value === value }));
    }

    function childFormFields(child = {}) {
        return [
            { key: 'fullName', label: 'ПІБ', defaultValue: child.fullName || '', required: true },
            { key: 'gender', label: 'Стать', type: 'select', defaultValue: child.gender || 'unspecified', options: diplomaGenderOptions(child.gender || 'unspecified') },
            { key: 'classLabel', label: 'Клас / група', defaultValue: child.classLabel || '', placeholder: packContextText() || '4-А, група Сонечко', hint: 'Лише якщо на цьому дипломі має бути інший рядок, ніж у всього списку.' },
            { key: 'customWish', label: 'Власне побажання', type: 'textarea', defaultValue: child.customWish || '', placeholder: 'Порожньо: побажання підбере програма' }
        ];
    }

    /** The form stays open with the typed text until the server has confirmed it. */
    function savedForm(title, fields, options, send) {
        return formModal(title, fields, {
            reviewUrl: '/graduation',
            ...options,
            save: async values => {
                try {
                    await send(values);
                    return { success: true };
                } catch (err) {
                    return { success: false, status: err.unanswered ? 0 : err.status, error: err.message, field: err.details?.field };
                }
            }
        });
    }

    /** One step of the diploma screen: what was done, or why not, and then the list as the server has it. */
    async function diplomaStep(send, doneText) {
        try {
            const result = await send();
            showNotification(typeof doneText === 'function' ? doneText(result) : doneText, 'success');
        } catch (err) {
            showNotification(err.unanswered ? 'Немає підтвердження від сервера. Перевірте список: зміна могла зберегтися.' : err.message, 'error');
        }
        if (currentTab === 'diplomas') renderCurrentTab();
    }

    function finishDiplomaForm(saved, text) {
        if (saved) showNotification(text, 'success');
        // A closed form may still have been saved: an answer can be lost on the way.
        if (currentTab === 'diplomas') renderCurrentTab();
    }

    async function createDiplomaPack() {
        const quoteId = diplomaQuoteId;
        if (!quoteId) return;
        const saved = await savedForm('Список дітей для дипломів', packFormFields({ name: packContextText() || '' }, { compact: true }), {
            icon: '📋',
            okText: 'Зберегти',
            compact: true,
            className: 'graduation-pack-form-modal'
        }, values => gradApi('POST', '/graduation/child-packs', { ...values, quoteId }));
        finishDiplomaForm(saved, 'Список дітей збережено');
    }

    async function editDiplomaPack() {
        const pack = diplomaPack;
        if (!pack) return;
        const saved = await savedForm('Назва списку й рядок на дипломі', packFormFields(pack), { icon: '✏️' },
            values => gradApi('PUT', `/graduation/child-packs/${pack.id}`, { ...values, updatedAt: pack.updatedAt }));
        finishDiplomaForm(saved, 'Список дітей змінено');
    }

    async function selectDiplomaPack() {
        const quoteId = diplomaQuoteId;
        if (!quoteId) return;
        const others = childPacks.filter(pack => pack.id !== diplomaPack?.id);
        if (!others.length) {
            showNotification('Інших списків дітей ще немає', 'info');
            return;
        }
        const saved = await savedForm('Вибрати список дітей', [
            { key: 'packId', label: 'Список', type: 'select', required: true, options: others.map(pack => ({
                value: pack.id,
                label: `${packName(pack) || packContextText(pack) || `Без назви, ${String(pack.name).match(/GRAD-\d{4}-\d+$/)?.[0] || pack.id}`} · ${childrenText(pack.childrenCount)}`
            })) }
        ], { icon: '📚', okText: 'Вибрати' },
        values => gradApi('POST', `/graduation/child-packs/${values.packId}/link-quote`, { quoteId, mode: 'merge' }));
        finishDiplomaForm(saved, 'Список приєднано до випускного');
    }

    function toggleDiplomaWordingMode(checked) {
        const pack = diplomaPack;
        if (!pack) return;
        return diplomaStep(() => gradApi('PUT', `/graduation/child-packs/${pack.id}`, {
            wordingMode: checked ? 'institution_graduate' : 'standard', updatedAt: pack.updatedAt
        }), checked ? 'На дипломах буде «звання випускника закладу»' : 'На дипломах звичайний текст');
    }

    async function addDiplomaChild() {
        const quoteId = diplomaQuoteId;
        if (!quoteId) return;
        const path = `/graduation/quotes/${quoteId}/children`;
        const saved = await savedForm('Додати дитину на диплом', childFormFields(), { icon: '🎓', okText: 'Додати' }, async values => {
            try {
                return await gradApi('POST', path, values);
            } catch (err) {
                if (err.code !== 'graduation_child_exists') throw err;
                const namesake = await confirmModal(`${err.message}\nЦе інша дитина з таким самим іменем?`,
                    { okText: 'Так, додати ще одну', cancelText: 'Ні, не додавати', safeDefault: true });
                if (!namesake) throw err;
                return gradApi('POST', path, { ...values, allowNamesake: true });
            }
        });
        finishDiplomaForm(saved, 'Дитину додано до списку');
    }

    async function editDiplomaChild(childId) {
        const quoteId = diplomaQuoteId;
        const child = diplomaRoster.find(c => String(c.id) === String(childId));
        if (!child) return;
        const saved = await savedForm('Редагувати дитину', childFormFields(child), { icon: '✏️' }, values => gradApi('PUT', `/graduation/quotes/${quoteId}/children/${childId}`, {
            ...child,
            ...values,
            genderSource: values.gender === 'unspecified' ? 'unknown' : values.gender === child.gender ? child.genderSource : 'manual'
        }));
        finishDiplomaForm(saved, 'Дані дитини змінено');
    }

    async function deleteDiplomaChild(childId) {
        const quoteId = diplomaQuoteId;
        const child = diplomaRoster.find(c => String(c.id) === String(childId));
        if (!child || !await confirmModal(`Видалити зі списку дипломів?\n${[child.fullName, child.classLabel].filter(Boolean).join(', ')}`, { type: 'danger', okText: 'Видалити' })) return;
        await diplomaStep(() => gradApi('DELETE', `/graduation/quotes/${quoteId}/children/${childId}`), `${child.fullName}: видалено зі списку`);
    }

    // === CLASS LIST FROM TEXT ===

    /** A pasted list waits in this tab until it is saved: neither a closed window nor a refresh erases it. */
    function rosterDraftKey(quoteId) {
        return quoteDraftKey().replace(QUOTE_DRAFT_PREFIX, `${QUOTE_DRAFT_PREFIX}children:${quoteId}:`);
    }

    function importDiplomaChildren() {
        const quote = quotes.find(q => String(q.id) === String(diplomaQuoteId));
        if (quote && !document.getElementById('gradRosterDialog')) openRosterDialog(quote);
    }

    function openRosterDialog(quote) {
        const draftKey = rosterDraftKey(quote.id);
        const path = `/graduation/quotes/${quote.id}/children/import`;
        const dialog = document.createElement('dialog');
        dialog.id = 'gradRosterDialog';
        dialog.className = 'grad-booking-dialog grad-roster-dialog';
        dialog.setAttribute('aria-labelledby', 'gradRosterTitle');
        dialog.innerHTML = `
            <form>
                <h2 id="gradRosterTitle">Список дітей <small>${_esc(quote.quoteNumber)}</small></h2>
                <div data-editor>
                    <label for="gradRosterText">Одна дитина в рядку</label>
                    <textarea id="gradRosterText" name="list" rows="9" spellcheck="false" autofocus aria-describedby="gradRosterHint"
                        placeholder="Марія Іваненко&#10;Артем Петренко; хлопчик; 4-А; власне побажання"></textarea>
                    <p id="gradRosterHint">Досить імені та прізвища. За потреби далі через крапку з комою: стать; клас; побажання.
                        Стовпці з Excel можна вставити як є. Спершу програма покаже кожен рядок і лише потім додасть дітей.</p>
                </div>
                <div data-result tabindex="-1"></div>
                <div class="grad-roster-foot">
                    <div data-issue role="alert"></div>
                    <div class="grad-booking-actions">
                        <button type="submit" class="grad-btn grad-btn-primary">Перевірити</button>
                        <button type="button" class="grad-btn grad-btn-secondary" data-edit hidden>Змінити список</button>
                        <button type="button" class="grad-btn grad-btn-secondary" data-close>Закрити</button>
                    </div>
                </div>
            </form>`;
        const part = name => dialog.querySelector(`[data-${name}]`);
        const form = dialog.querySelector('form');
        const list = form.elements.list;
        const submit = form.querySelector('[type=submit]');
        let rows = null;        // the checked rows; null while the text is being typed
        let pending = null;     // a save whose answer never came: only the same request is repeated
        let busy = false;

        const issue = text => { part('issue').textContent = text || ''; };
        const keepDraft = text => {
            try {
                if (text.trim()) sessionStorage.setItem(draftKey, text);
                else sessionStorage.removeItem(draftKey);
            } catch { /* private mode: the list lives as long as the window */ }
        };
        const allowed = () => [...dialog.querySelectorAll('[data-result] input:checked')].map(input => Number(input.value));
        const isKnown = row => Boolean(row.match || row.repeatOf);

        const showStage = () => {
            const wrong = (rows || []).filter(row => row.issues.length).length;
            const adding = (rows || []).filter(row => !row.issues.length && !isKnown(row)).length + allowed().length;
            const skipped = (rows || []).filter(row => !row.issues.length && isKnown(row)).length - allowed().length;
            part('editor').hidden = Boolean(rows);
            part('edit').hidden = !rows || Boolean(pending);
            submit.hidden = Boolean(rows) && (wrong > 0 || !adding);
            submit.textContent = busy ? (rows ? 'Додаємо…' : 'Перевіряємо…')
                : rows ? `Додати ${countText(adding, ['дитину', 'дитини', 'дітей'])}` : 'Перевірити';
            form.querySelectorAll('button, textarea, input').forEach(field => {
                field.disabled = busy || (pending !== null && field.type === 'checkbox');
            });
            const total = part('result').querySelector('[data-total]');
            if (total) {
                total.textContent = wrong ? `Поки нікого не додано. Виправте ${countText(wrong, ['рядок', 'рядки', 'рядків'])}.`
                    : [adding ? `Буде додано: ${adding}.` : 'Нових дітей немає.', skipped ? `Пропущено: ${skipped}.` : ''].filter(Boolean).join(' ');
            }
        };

        const rowText = row => _esc([row.fullName, row.gender && row.gender !== 'unspecified' ? genderLabel(row.gender).toLowerCase() : '', row.classLabel,
            row.customWish ? `«${row.customWish}»` : ''].filter(Boolean).join(' · '));

        const showRows = () => {
            const group = (kind, title, note, items) => (items.length ? `
                <section class="grad-roster-group" data-group="${kind}"><h3>${title}: ${items.length}</h3>${note ? `<p>${note}</p>` : ''}<ul>${items.join('')}</ul></section>` : '');
            const good = rows.filter(row => !row.issues.length);
            part('result').innerHTML = `
                <p data-total role="status"></p>
                ${group('wrong', 'Виправте', '', rows.filter(row => row.issues.length)
                    .map(row => `<li>Рядок ${row.line}. ${rowText(row) || 'Порожнє ім’я'}<small>${_esc(row.issues.join(' '))}</small></li>`))}
                ${group('known', 'Уже є у списку', 'Їх буде пропущено. Позначте, якщо це інша дитина з таким самим іменем.', good.filter(isKnown)
                    .map(row => `<li><label><input type="checkbox" value="${row.line}"><span>Рядок ${row.line}. ${rowText(row)}<small>${_esc([
                        row.match ? `У списку: ${[row.match.fullName, row.match.classLabel].filter(Boolean).join(', ')}` : '',
                        row.repeatOf ? `Повторює рядок ${row.repeatOf}` : ''].filter(Boolean).join('. '))}</small></span></label></li>`))}
                ${group('new', 'Нові діти', '', good.filter(row => !isKnown(row)).map(row => `<li>Рядок ${row.line}. ${rowText(row)}</li>`))}`;
            showStage();
            part('result').focus();
            dialog.scrollTop = 0;
        };

        const editText = () => {
            const wrong = rows?.find(row => row.issues.length)?.line;
            rows = null;
            issue('');
            part('result').innerHTML = '';
            showStage();
            list.focus();
            if (!wrong) return;
            const lines = list.value.split('\n');
            const start = lines.slice(0, wrong - 1).join('\n').length + (wrong > 1 ? 1 : 0);
            list.setSelectionRange(start, start + (lines[wrong - 1] || '').length);
        };

        const ask = async (body, explain) => {
            busy = true;
            issue('');
            showStage();
            try {
                return await gradApi('POST', path, body);
            } catch (err) {
                explain(err);
                return null;
            } finally {
                busy = false;
                if (dialog.isConnected) showStage();
            }
        };

        const check = async () => {
            if (!list.value.trim()) {
                issue('Вставте список: одна дитина в рядку.');
                list.focus();
                return;
            }
            // Longer than 300 full rows can be: the server would only answer that the request is too big.
            if (list.value.length > 200000) {
                issue('За один раз можна додати до 300 дітей. Розділіть список на частини.');
                list.focus();
                return;
            }
            const answer = await ask({ text: list.value, preview: true },
                err => issue(err.unanswered ? 'Немає відповіді від сервера. Список лишився тут, натисніть «Перевірити» ще раз.' : err.message));
            if (!answer || !dialog.isConnected) return;
            rows = answer.rows;
            showRows();
        };

        const save = async () => {
            pending = pending || { text: list.value, allow: allowed(), requestId: newRequestId() };
            const result = await ask(pending, err => {
                if (err.unanswered) {
                    issue('Немає підтвердження від сервера. Натисніть «Додати» ще раз: дітей не буде двічі.');
                    return;
                }
                pending = null;
                issue(err.message);
                if (Array.isArray(err.details.rows)) editText();
            });
            if (!result) return;
            pending = null;
            keepDraft('');
            showNotification([result.imported ? `Додано ${countText(result.imported, ['дитину', 'дитини', 'дітей'])}.` : 'Нових дітей немає.',
                result.skipped?.length ? `Пропущено: ${result.skipped.length}, вони вже є у списку.` : ''].filter(Boolean).join(' '), result.imported ? 'success' : 'info');
            if (dialog.isConnected) dialog.close();
            if (currentTab === 'diplomas') renderCurrentTab();
        };

        try {
            list.value = sessionStorage.getItem(draftKey) || '';
        } catch { /* private mode */ }
        list.oninput = () => keepDraft(list.value);
        part('result').onchange = showStage;
        part('edit').onclick = editText;
        part('close').onclick = () => dialog.close();
        dialog.oncancel = event => { if (busy) event.preventDefault(); };
        dialog.onclose = () => {
            dialog.remove();
            if (pending && currentTab === 'diplomas') renderCurrentTab(); // the children may be there although the answer was lost
        };
        form.onsubmit = event => {
            event.preventDefault();
            if (busy) return;
            if (rows) save();
            else check();
        };
        showStage();
        document.body.append(dialog);
        dialog.showModal();
    }

    function generateDiplomaWishes() {
        const quoteId = diplomaQuoteId;
        if (!quoteId) return;
        return diplomaStep(() => gradApi('POST', `/graduation/quotes/${quoteId}/children/wishes`, {}),
            result => (result.updated ? `Підібрано побажань: ${result.updated}` : 'Побажання вже є в усіх дітей'));
    }

    /** The server explains in JSON why there is no file. */
    async function fileRefusal(response) {
        const answer = await response.json().catch(() => null);
        return Object.assign(new Error('File is not ready'), { explanation: response.status < 500 ? answer?.error : '' });
    }

    const fileFailureText = (err, text) => err.explanation || `${text} Перевірте зв’язок і повторіть.`;

    async function openHtmlExport(path, loadingTitle) {
        const popup = window.open('', '_blank');
        if (!popup) {
            showNotification('Браузер не дав відкрити нове вікно. Дозвольте спливаючі вікна для CRM і повторіть.', 'error');
            return;
        }
        popup.opener = null;
        popup.document.write(`<html lang="uk"><body style="font-family:system-ui;padding:24px">${loadingTitle || 'Завантаження...'}</body></html>`);
        try {
            const response = await fetch(graduationApiUrl(path), { headers: getAuthHeaders(false) });
            if (handleAuthError(response)) {
                popup.close();
                return;
            }
            if (!response.ok) throw await fileRefusal(response);
            const html = await response.text();
            popup.document.open();
            popup.document.write(html);
            popup.document.close();
        } catch (err) {
            popup.close();
            throw err;
        }
    }

    async function previewDiploma(childId) {
        if (!diplomaQuoteId) return;
        const query = childId ? `?childId=${encodeURIComponent(childId)}` : '';
        try {
            await openHtmlExport(`/graduation/quotes/${diplomaQuoteId}/diplomas/preview${query}`, 'Готуємо диплом...');
        } catch (err) {
            showNotification(fileFailureText(err, 'Не вдалося відкрити диплом.'), 'error');
        }
    }

    async function exportDiplomasPdf() {
        if (!guardGraduationExport()) return;
        if (!diplomaQuoteId) return;
        const touchWindow = typeof openTouchDownloadWindow === 'function'
            ? openTouchDownloadWindow('PDF дипломів')
            : null;
        try {
            const response = await fetch(graduationApiUrl(`/graduation/quotes/${diplomaQuoteId}/diplomas/export/pdf`), { headers: getAuthHeaders(false) });
            if (handleAuthError(response)) {
                if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
                return;
            }
            if (!response.ok) throw await fileRefusal(response);
            const blob = await response.blob();
            const filename = (response.headers.get('content-disposition') || '').match(/filename="?([^";]+)"?/i)?.[1]
                || `graduation_diplomas_${diplomaQuoteId}.pdf`;
            if (typeof finishBlobDownload === 'function') {
                finishBlobDownload(blob, filename, { touchWindow, successMessage: 'PDF з усіма дипломами збережено одним файлом' });
            } else {
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                showNotification('PDF з усіма дипломами збережено одним файлом', 'success');
            }
            if (currentTab === 'diplomas') renderCurrentTab();
        } catch (err) {
            if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
            showNotification(fileFailureText(err, 'Не вдалося зберегти PDF.'), 'error');
        }
    }

    async function printDiplomaSheet() {
        if (!guardGraduationExport()) return;
        if (!diplomaQuoteId) return;
        try {
            await openHtmlExport(`/graduation/quotes/${diplomaQuoteId}/diplomas/print-sheet?print=1`, 'Готуємо список до друку...');
        } catch (err) {
            showNotification(fileFailureText(err, 'Не вдалося надрукувати список.'), 'error');
        }
    }

    async function exportDiplomaRoster(kind) {
        if (!guardGraduationExport()) return;
        if (!diplomaQuoteId) return;
        const ext = kind === 'xlsx' ? 'xlsx' : 'csv';
        const filename = `graduation_children_${diplomaQuoteId}.${ext}`;
        const touchWindow = typeof openTouchDownloadWindow === 'function'
            ? openTouchDownloadWindow(`Список дітей ${ext.toUpperCase()}`)
            : null;
        try {
            const response = await fetch(graduationApiUrl(`/graduation/quotes/${diplomaQuoteId}/diplomas/export/${ext}`), { headers: getAuthHeaders(false) });
            if (handleAuthError(response)) {
                if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
                return;
            }
            if (!response.ok) throw await fileRefusal(response);
            const blob = await response.blob();
            if (typeof finishBlobDownload === 'function') {
                finishBlobDownload(blob, filename, { touchWindow, successMessage: 'Список дітей підготовлено' });
            } else {
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            }
        } catch (err) {
            if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
            showNotification(fileFailureText(err, 'Не вдалося зберегти список.'), 'error');
        }
    }

    function selectDiplomaQuote(id) {
        diplomaQuoteId = id;
        renderCurrentTab();
    }

    // #46, #47, #48: Analytics tab
    async function renderAnalytics(container) {
        const current = viewGuard();
        container.innerHTML = '<div class="grad-empty">Завантаження аналітики...</div>';

        try {
            const data = await gradApi('GET', '/graduation/analytics');
            if (!current()) return;
            analyticsData = data;
        } catch (err) {
            if (!current()) return;
            container.innerHTML = loadFailureHtml(err.unanswered || err.status !== 403
                ? 'Не вдалося завантажити аналітику.' : err.message, 'GradPage.refresh()');
            return;
        }

        const d = analyticsData;
        const funnel = d.funnel || { total: 0, draft: 0, sent: 0, approved: 0, booked: 0, cancelled: 0, conversionRate: 0 };
        const avg = d.averageCheck || {};
        const popularity = Array.isArray(d.popularity) ? d.popularity : [];

        let html = `
        <div class="grad-analytics">
            <div class="grad-analytics-cards">
                ${canViewGraduationRevenue() ? `
                <div class="grad-analytics-card">
                    <div class="grad-analytics-icon">💰</div>
                    <div class="grad-analytics-num">${formatPrice(avg.perChild)}</div>
                    <div class="grad-analytics-label">Середній чек / дитина</div>
                </div>
                <div class="grad-analytics-card">
                    <div class="grad-analytics-icon">📊</div>
                    <div class="grad-analytics-num">${formatPrice(avg.total)}</div>
                    <div class="grad-analytics-label">Середній чек всього</div>
                </div>` : ''}
                <div class="grad-analytics-card">
                    <div class="grad-analytics-icon">👶</div>
                    <div class="grad-analytics-num">${avg.avgKids || 0}</div>
                    <div class="grad-analytics-label">Середня кількість дітей</div>
                </div>
                <div class="grad-analytics-card">
                    <div class="grad-analytics-icon">📈</div>
                    <div class="grad-analytics-num">${funnel.conversionRate || 0}%</div>
                    <div class="grad-analytics-label">Конверсія → бронювання</div>
                </div>
            </div>

            <h3 class="grad-section-title">Воронка конверсії</h3>
            <div class="grad-funnel">
                ${renderFunnelStep('Всього кошиків', funnel.total, funnel.total, '#9CA3AF')}
                ${renderFunnelStep('Чернетки', funnel.draft, funnel.total, '#9CA3AF')}
                ${renderFunnelStep('Відправлено', funnel.sent, funnel.total, '#3B82F6')}
                ${renderFunnelStep('Погоджено', funnel.approved, funnel.total, '#10B981')}
                ${renderFunnelStep('Заброньовано', funnel.booked, funnel.total, '#C9A84C')}
                ${funnel.cancelled > 0 ? renderFunnelStep('Скасовано', funnel.cancelled, funnel.total, '#EF4444') : ''}
            </div>

            <h3 class="grad-section-title">Популярність послуг</h3>
            <div class="grad-popularity">
                ${popularity.map(p => `
                <div class="grad-pop-row">
                    <span class="grad-pop-name">${_esc(p.serviceName)}</span>
                    <div class="grad-pop-bar-container">
                        <div class="grad-pop-bar" style="width:${p.percentage}%"></div>
                    </div>
                    <span class="grad-pop-pct">${p.percentage}% (${p.count})</span>
                </div>`).join('')}
            </div>
        </div>`;

        container.innerHTML = html;
    }

    function renderFunnelStep(label, value, total, color) {
        const pct = total > 0 ? (value / total * 100).toFixed(0) : 0;
        return `
        <div class="grad-funnel-step">
            <span class="grad-funnel-label">${label}</span>
            <div class="grad-funnel-bar-wrap">
                <div class="grad-funnel-bar" style="width:${pct}%;background:${color}"></div>
            </div>
            <span class="grad-funnel-val">${value} (${pct}%)</span>
        </div>`;
    }

    function serviceRowActions(svc) {
        if (!canFillCatalogue()) return '';
        return `<div class="grad-row-actions">
                        <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.editService(${svc.id})" aria-label="Змінити: ${_esc(svc.name)}">Змінити</button>
                        <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.hideService(${svc.id})" aria-label="Сховати: ${_esc(svc.name)}">Сховати</button>
                    </div>`;
    }

    function renderSettings(container) {
        // A buyer types the price itself: the price of the first business and its standard prices do not exist there.
        const buyerCopy = window.CrmCompany?.separateCopy === true;
        if (!canManageGraduationSettings()) {
            container.innerHTML = '<div class="grad-empty">Доступ лише для директора</div>';
            return;
        }

        let html = `
        <div class="grad-settings">
            <h3>Глобальні параметри</h3>
            <div class="grad-settings-grid">
                ${Object.entries(settings).map(([key, s]) => `
                <div class="grad-setting-item">
                    <label for="gradSetting-${_esc(key)}">${_esc(s.label || key)}</label>
                    <input type="number" id="gradSetting-${_esc(key)}" value="${s.value}" step="0.01"
                        data-key="${key}" onchange="GradPage.saveSetting(this)" style="font-size:16px">
                </div>`).join('')}
            </div>

            <h3 style="margin-top:24px">Каталог послуг</h3>
            ${canFillCatalogue() ? `
            <div class="grad-actions grad-catalogue-actions">
                <button type="button" class="grad-btn grad-btn-primary" onclick="GradPage.addService()">Додати послугу</button>
            </div>
            ${services.length ? '' : '<p class="grad-empty">Послуг ще немає. Додайте першу, і вона з’явиться в конструкторі.</p>'}` : ''}
            <div class="grad-services-table"${buyerCopy && !services.length ? ' hidden' : ''}>
                <div class="grad-table-header">
                    <span>Назва</span>
                    <span>Тип</span>
                    <span>${buyerCopy ? 'Тривалість' : 'Ціна парку'}</span>
                    <span>Ціна/дит</span>
                    <span>Категорія</span>
                </div>
                ${services.map(svc => `
                <div class="grad-table-row">
                    <span data-caption="Назва">${_esc(svc.name)}</span>
                    <span data-caption="Тип">${svc.priceType === 'formula' ? 'За формулою' : svc.priceType === 'fixed' ? 'Фіксована' : _esc(svc.priceType)}</span>
                    ${buyerCopy ? `<span data-caption="Тривалість">${svc.durationMin ? `${Number(svc.durationMin)} хв` : '—'}</span>` : `<span data-caption="Ціна парку">${_esc(String(svc.pricePark ?? '—'))}</span>`}
                    <span data-caption="За дитину"><strong>${getEffectivePrice(svc)} ₴</strong></span>
                    <span data-caption="Категорія">${_esc(CATEGORY_LABELS[svc.category] || svc.category)}</span>
                    ${serviceRowActions(svc)}
                </div>`).join('')}
            </div>
            ${hiddenServices.length ? `
            <h4 class="grad-hidden-title">Сховані послуги</h4>
            <p class="grad-hidden-hint">Їх не можна додати в новий кошик. У збережених кошиках вони лишаються.</p>
            <ul class="grad-hidden-services">
                ${hiddenServices.map(svc => `<li><span>${_esc(svc.name)}</span>
                    <button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.showService(${svc.id})" aria-label="Повернути: ${_esc(svc.name)}">Повернути</button></li>`).join('')}
            </ul>` : ''}

            ${buyerCopy ? '' : `<div class="grad-actions" style="margin-top:16px">
                <button class="grad-btn grad-btn-secondary" onclick="GradPage.resetPrices()">
                    Скинути до стандартних
                </button>
            </div>`}
        </div>`;

        container.innerHTML = html;
    }

    // #43: FAB button for mobile
    function renderFAB() {
        let fab = document.getElementById('gradFAB');
        if (!canViewGraduationRevenue()) {
            if (fab) fab.style.display = 'none';
            return;
        }
        if (currentTab !== 'constructor') {
            if (fab) fab.style.display = 'none';
            return;
        }
        if (!fab) {
            fab = document.createElement('button');
            fab.id = 'gradFAB';
            fab.className = 'grad-fab';
            fab.onclick = () => saveQuote();
            fab.innerHTML = '💾';
            document.body.appendChild(fab);
        }
        fab.title = openedQuote ? 'Зберегти зміни' : 'Створити кошик';
        fab.setAttribute('aria-label', fab.title);
        fab.disabled = savingQuote;
        const hasWork = openedQuote ? !quoteIsBooked() && hasUnsavedQuote() : selectedServiceIds.size > 1;
        fab.style.display = hasWork ? '' : 'none';
    }

    // === ACTIONS ===

    function toggleService(id) {
        // #40: Prevent unchecking entry
        const svc = services.find(s => s.id === id);
        if (svc && svc.entryRule && selectedServiceIds.has(id)) {
            showNotification('Вхід додається автоматично', 'info');
            return;
        }
        if (selectedServiceIds.has(id)) {
            selectedServiceIds.delete(id);
            // Without one of its services this is no longer the package; additions keep it.
            if (packages.find(pkg => pkg.id === selectedPackageId)?.services.some(item => item.serviceId === id)) selectedPackageId = null;
        } else {
            selectedServiceIds.add(id);
        }
        recalc();
    }

    // #10: Clear all
    async function clearAll() {
        if (!await confirmModal('Очистити всі обрані послуги?', { type: 'danger' })) return;
        selectedServiceIds.clear();
        selectedPackageId = null;
        autoAddEntry();
        recalc();
    }

    // #2: Toggle category collapse
    function toggleCategory(cat) {
        if (collapsedCategories.has(cat)) {
            collapsedCategories.delete(cat);
        } else {
            collapsedCategories.add(cat);
        }
        // Save to localStorage
        try {
            localStorage.setItem('grad_collapsed', JSON.stringify(Array.from(collapsedCategories)));
        } catch (e) { /* ignore */ }
        recalc();
    }

    function recalc() {
        keepQuoteDraft();
        if (currentTab !== 'constructor') return;
        const content = document.getElementById('gradContent');
        if (!content) return;
        renderConstructor(content);
        restoreQuoteFields();
        renderFAB();
    }

    function adjustKids(delta) {
        delete draftFields.gradKidsCount;
        currentKidsCount = Math.max(1, Math.min(99, currentKidsCount + delta));
        recalc();
    }

    function validQuoteFields() {
        for (const id of ['gradKidsCount', 'gradDiscount']) {
            const el = document.getElementById(id);
            if (el && !el.reportValidity()) return false;
        }
        return true;
    }

    function updateKids(val) {
        if (!validQuoteFields()) return;
        currentKidsCount = Math.max(1, Math.min(99, parseInt(val) || 15));
        const discount = document.getElementById('gradDiscount');
        if (discount) currentDiscount = Number(discount.value);
        recalc();
    }

    function updateDiscount(val) {
        if (!validQuoteFields()) return;
        currentDiscount = Math.max(0, Math.min(100, parseFloat(val) || 0));
        const count = document.getElementById('gradKidsCount');
        if (count) currentKidsCount = Number(count.value);
        recalc();
    }

    function adjustPkgKids(delta) {
        const el = document.getElementById('gradPkgKids');
        if (!el) return;
        el.value = Math.max(1, Math.min(99, (parseInt(el.value) || 15) + delta));
        recalcPackages();
    }

    /** The event has one number of children: the packages and the constructor show the same. */
    function recalcPackages() {
        const count = document.getElementById('gradPkgKids');
        if (count && !count.reportValidity()) return;
        if (count) {
            currentKidsCount = getKidsCount();
            delete draftFields.gradKidsCount;
            keepQuoteDraft();
        }
        if (currentTab === 'packages') renderCurrentTab();
    }

    function updateCoeff() {
        const el = document.getElementById('gradCoeff');
        if (!el) return;
        settings.coefficient = { ...settings.coefficient, value: parseFloat(el.value) || 6.0 };
        repriceFormulaServices();
    }

    function updateMarkup() {
        const el = document.getElementById('gradMarkup');
        if (!el) return;
        settings.markup = { ...settings.markup, value: parseFloat(el.value) || 1.15 };
        repriceFormulaServices();
    }

    /** A new coefficient or markup is a decision to count the formula prices again. */
    function repriceFormulaServices() {
        chosenServices().filter(svc => svc.priceType === 'formula').forEach(forgetAgreedPrice);
        recalc();
    }

    // #8: Toggle package comparison
    function toggleCompare(slug) {
        if (comparePackageSlugs.has(slug)) {
            comparePackageSlugs.delete(slug);
        } else {
            if (comparePackageSlugs.size >= 3) {
                showNotification('Максимум 3 пакети для порівняння', 'error');
                return;
            }
            comparePackageSlugs.add(slug);
        }
        renderCurrentTab();
    }

    async function selectPackage(slug) {
        const count = document.getElementById('gradPkgKids');
        if (count && !count.reportValidity()) return;
        const requestedCount = getKidsCount();
        viewRevision++;
        const current = viewGuard();
        try {
            const pkg = await gradApi('GET', `/graduation/packages/${slug}`);
            if (!current()) return;
            delete draftFields.gradKidsCount;
            currentKidsCount = requestedCount;
            selectedServiceIds.clear();
            agreedPrices.clear();
            agreedMinutes.clear();
            agreedItems.clear();
            selectedPackageId = pkg.id;
            for (const svc of pkg.services) {
                selectedServiceIds.add(svc.id);
                if (Number(svc.overridePrice)) agreedPrices.set(svc.id, Number(svc.overridePrice));
            }
            autoAddEntry();
            currentTab = 'constructor';
            keepQuoteDraft();
            renderCurrentTab();
            showNotification(openedQuote ? `Пакет «${pkg.name}» обрано для кошика ${openedQuote.quoteNumber}. Збережіть зміни.` : `Пакет «${pkg.name}» обрано`, 'success');
        } catch (err) {
            if (current()) showNotification('Помилка завантаження пакету', 'error');
        }
    }

    // #26: Customer search
    let customerSearchTimer = null;
    async function searchCustomer(query) {
        clearTimeout(customerSearchTimer);
        const request = ++searchRevision;
        const current = viewGuard();
        const results = document.getElementById('gradCustomerResults');
        if (!results) return;
        const isCurrent = () => current() && request === searchRevision && results.isConnected;
        const show = html => {
            results.innerHTML = html;
            results.style.display = 'block';
        };

        results.replaceChildren();
        results.style.display = 'none';
        if (!query || query.trim().length < 2) return;

        customerSearchTimer = setTimeout(async () => {
            try {
                const customers = await gradApi('GET', `/graduation/customers/search?q=${encodeURIComponent(query.trim())}`);
                if (!isCurrent()) return;
                if (!Array.isArray(customers)) throw new Error('Invalid customer search');
                if (!customers.length) {
                    show('<div class="grad-customer-empty">Нікого не знайдено. Перевірте прізвище або телефон.</div>');
                    return;
                }
                show(customers.map((c, index) => `
                    <button type="button" class="grad-customer-option" data-index="${index}">
                        <span class="grad-customer-name">${_esc(c.name) || 'Без імені'}</span>
                        <span class="grad-customer-phone">${_esc(c.phone)}</span>
                    </button>`).join(''));
                results.querySelectorAll('.grad-customer-option').forEach(el => {
                    el.addEventListener('click', () => {
                        const customer = customers[Number(el.dataset.index)];
                        selectCustomer(customer.id, customer.name, customer.phone);
                    });
                });
            } catch (err) {
                if (!isCurrent()) return;
                show(`<div class="grad-customer-empty" role="alert">${err.status === 403
                    ? 'Для вашої ролі пошук клієнтів закрито.'
                    : 'Пошук зараз не відповідає. Спробуйте ще раз за хвилину.'}</div>`);
            }
        }, 300);
    }

    function selectCustomer(id, name, phone) {
        searchRevision++;
        linkedCustomer = { id, name: [name || 'Без імені', phone].filter(Boolean).join(' · ') };
        delete draftFields.gradCustomerSearch;
        const input = document.getElementById('gradCustomerSearch');
        if (input) input.value = '';
        hideCustomerResults();
        recalc();
        input?.focus();
    }

    function removeCustomer() {
        linkedCustomer = null;
        recalc();
        document.getElementById('gradCustomerSearch')?.focus();
    }

    function hideCustomerResults() {
        const results = document.getElementById('gradCustomerResults');
        if (!results) return;
        results.replaceChildren();
        results.style.display = 'none';
    }

    // === ONE QUOTE FROM OPENING TO SAVING ===

    const QUOTE_DRAFT_PREFIX = 'grad_quote_draft:';
    const QUOTE_COMPOSITION_FIELDS = ['kidsCount', 'discountPercent', 'selectedServices', 'packageId'];
    const QUOTE_TOTAL_FIELDS = ['totalPerChild', 'totalAll', 'totalCost', 'totalProfit', 'profitMargin'];

    function quoteContent() {
        const totals = calcTotals();
        return {
            kidsCount: currentKidsCount,
            discountPercent: currentDiscount,
            selectedServices: quotedServices(),
            packageId: selectedPackageId,
            totalPerChild: totals.totalPerChild,
            totalAll: totals.totalAll,
            totalCost: totals.totalCost,
            totalProfit: totals.profit,
            profitMargin: totals.margin,
            customerId: linkedCustomer?.id || null,
            notes: quoteNotes.trim() || null,
            eventDate: graduationEventDate || null,
            eventStartTime: graduationStartTime || null,
            eventEndTime: graduationEndTime || null,
            eventTimeMode: graduationEndTime ? 'manual' : 'floating',
            serviceTiming: buildServiceTiming()
        };
    }

    /** Only what a person changed is sent: an edited note cannot touch the agreed services or the sum. */
    function quoteChanges(content, base) {
        const changed = Object.keys(content).filter(key => !QUOTE_TOTAL_FIELDS.includes(key)
            && JSON.stringify(content[key]) !== JSON.stringify(base[key]));
        const keys = changed.some(key => QUOTE_COMPOSITION_FIELDS.includes(key))
            ? [...new Set([...changed, ...QUOTE_COMPOSITION_FIELDS, ...QUOTE_TOTAL_FIELDS])] : changed;
        return Object.fromEntries(keys.map(key => [key, content[key]]));
    }

    function hasUnsavedQuote() {
        if (openedQuote) return Object.keys(quoteChanges(quoteContent(), openedQuote.content)).length > 0;
        return Boolean(pendingCreate || linkedCustomer || quoteNotes.trim() || graduationEventDate)
            || chosenServices().some(svc => !svc.entryRule);
    }

    function quoteIsBooked(quote = openedQuote) {
        return Boolean(quote?.booking) && !['cancelled', 'missing'].includes(quote.booking.status);
    }

    function rememberOpenedQuote(quote, content) {
        openedQuote = {
            id: quote.id,
            quoteNumber: quote.quoteNumber,
            updatedAt: quote.updatedAt,
            status: quote.status,
            booking: quote.booking || null,
            startTime: content.eventStartTime,
            serviceTiming: content.serviceTiming,
            composition: JSON.stringify([content.kidsCount, content.discountPercent, content.packageId, content.selectedServices]),
            totals: Object.fromEntries(QUOTE_TOTAL_FIELDS.map(key => [key, Number(content[key]) || 0])),
            content
        };
        for (const item of content.selectedServices) {
            agreedPrices.set(item.serviceId, item.price);
            agreedItems.set(item.serviceId, item);
            if (Number.isInteger(item.savedMinutes)) agreedMinutes.set(item.serviceId, item.savedMinutes);
        }
    }

    function clearQuoteState() {
        quoteTicket++;
        openedQuote = null;
        pendingCreate = null;
        quoteProblem = null;
        draftFields = {};
        quoteNotes = '';
        linkedCustomer = null;
        selectedPackageId = null;
        retiredServices = [];
        agreedPrices.clear();
        agreedMinutes.clear();
        agreedItems.clear();
        selectedServiceIds = new Set();
        currentKidsCount = 15;
        currentDiscount = 0;
        graduationEventDate = '';
        graduationStartTime = '10:00';
        graduationEndTime = '';
        graduationLength = null;
    }

    const savedServiceId = item => Number(item?.serviceId ?? item?.service_id ?? item?.id ?? item);

    /** Services of a saved quote that are switched off or gone from the catalogue stay in the quote. */
    async function findRetiredServices(quote) {
        const missing = (quote.selectedServices || []).filter(item => !services.some(svc => svc.id === savedServiceId(item)));
        if (!missing.length) return [];
        const all = await gradApi('GET', '/graduation/services?active=false');
        return missing.map(item => {
            const id = savedServiceId(item);
            const known = all.find(svc => svc.id === id);
            return { ...(known || { id, name: item.name || 'Послуга', priceType: 'fixed', pricePerChild: item.price, category: 'extra' }), retired: true };
        });
    }

    /**
     * The catalogue of a separate copy may have changed since the work of this tab was kept. A chosen service that is hidden now
     * stays with its agreed price, and one that came back is not counted twice.
     */
    async function keepHiddenSelection() {
        if (window.CrmCompany?.separateCopy !== true) return;
        const version = businessRevision;
        const shown = new Set(services.map(svc => svc.id));
        const missing = [...selectedServiceIds].filter(id => !shown.has(id)).map(id => agreedItems.get(id) || { serviceId: id });
        const found = await findRetiredServices({ selectedServices: missing });
        if (version !== businessRevision) return;
        // A number from a link that means no service here is dropped, not shown as a nameless position.
        retiredServices = found.filter(svc => svc.pricePerChild !== undefined);
        const known = new Set([...shown, ...retiredServices.map(svc => svc.id)]);
        selectedServiceIds = new Set([...selectedServiceIds].filter(id => known.has(id)));
        keepQuoteDraft();
    }

    function showSavedQuote(quote, retired) {
        clearQuoteState();
        retiredServices = retired;
        for (const item of quote.selectedServices || []) {
            const id = savedServiceId(item);
            const price = item?.overridePrice ?? item?.override_price ?? item?.price;
            selectedServiceIds.add(id);
            if (price !== undefined && price !== null) agreedPrices.set(id, Number(price));
            if (item && typeof item === 'object') agreedItems.set(id, item);
            if (Number.isInteger(item?.savedMinutes)) agreedMinutes.set(id, item.savedMinutes);
        }
        for (const item of quote.serviceTiming || []) {
            const minutes = Number(item?.durationMin) || eventLength(item?.startTime, item?.endTime);
            if (item?.serviceId && minutes) agreedMinutes.set(item.serviceId, minutes);
        }
        currentKidsCount = quote.kidsCount;
        currentDiscount = Number(quote.discountPercent) || 0;
        selectedPackageId = quote.packageId || null;
        graduationEventDate = String(quote.eventDate || '').slice(0, 10);
        graduationStartTime = quote.eventStartTime || '';
        graduationEndTime = quote.eventEndTime || '';
        graduationLength = eventLength(graduationStartTime, graduationEndTime);
        quoteNotes = quote.notes || '';
        linkedCustomer = quote.customer || (quote.customerId ? { id: quote.customerId, name: `Клієнт № ${quote.customerId}` } : null);
        openedQuote = { startTime: graduationStartTime, serviceTiming: quote.serviceTiming || [] };
        const content = quoteContent();
        for (const key of QUOTE_TOTAL_FIELDS) if (quote[key] !== undefined && quote[key] !== null) content[key] = quote[key];
        rememberOpenedQuote(quote, content);
    }

    async function confirmLeavingQuote(question) {
        return !hasUnsavedQuote() || confirmModal(
            `${openedQuote ? `У кошику ${openedQuote.quoteNumber}` : 'У конструкторі'} є незбережені зміни. ${question}`,
            { okText: 'Так, без збереження', cancelText: 'Залишитися', safeDefault: true }
        );
    }

    async function loadQuote(id) {
        if (!guardGraduationRevenue()) return;
        if (String(openedQuote?.id) === String(id)) {
            // It is already on the constructor screen, maybe with changes.
            currentTab = 'constructor';
            renderCurrentTab();
            checkOpenedQuote();
            return;
        }
        if (await confirmLeavingQuote('Відкрити інший кошик?')) await openSavedQuote(id);
    }

    async function openSavedQuote(id) {
        viewRevision++;
        const current = viewGuard();
        try {
            const quote = await gradApi('GET', `/graduation/quotes/${id}`);
            const retired = await findRetiredServices(quote);
            if (!current()) return;
            showSavedQuote(quote, retired);
            diplomaQuoteId = quote.id;
            currentTab = 'constructor';
            keepQuoteDraft();
            renderCurrentTab();
            window.scrollTo?.({ top: 0 });
        } catch (err) {
            if (current()) showNotification(err.unanswered ? 'Не вдалося відкрити кошик. Повторіть спробу.' : err.message, 'error');
        }
    }

    async function startNewQuote() {
        if (!await confirmLeavingQuote('Почати новий кошик?')) return;
        clearQuoteState();
        autoAddEntry();
        keepQuoteDraft();
        currentTab = 'constructor';
        renderCurrentTab();
    }

    async function discardQuoteChanges() {
        if (!openedQuote || !await confirmLeavingQuote('Повернути збережені умови?')) return;
        await openSavedQuote(openedQuote.id);
    }

    function forgetAgreedPrice(svc) {
        agreedPrices.delete(svc.id);
        agreedItems.delete(svc.id);
    }

    function useCatalogPrices() {
        chosenServices().filter(svc => !svc.retired).forEach(forgetAgreedPrice);
        recalc();
    }

    /** Agreed prices that differ from the catalogue: shown to the manager, never applied silently. */
    function changedCatalogPrices() {
        return chosenServices().filter(svc => !svc.retired && Math.abs(quotePrice(svc) - catalogPrice(svc)) >= 0.005);
    }

    function newRequestId() {
        return window.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    }

    async function createQuote(content) {
        pendingCreate = pendingCreate || { requestId: newRequestId(), content };
        keepQuoteDraft();
        const sent = pendingCreate;
        let quote;
        try {
            quote = await gradApi('POST', '/graduation/quotes', { ...sent.content, requestId: sent.requestId });
        } catch (err) {
            // Without an answer the quote may exist: the next attempt asks about the same one.
            if (!err.unanswered && pendingCreate === sent) pendingCreate = null;
            throw err;
        }
        if (pendingCreate === sent) pendingCreate = null;
        diplomaQuoteId = quote.id;
        return { quote, content: sent.content };
    }

    async function updateQuote(content) {
        const changes = quoteChanges(content, openedQuote.content);
        if (!Object.keys(changes).length) return openedQuote;
        return gradApi('PUT', `/graduation/quotes/${openedQuote.id}`, { ...changes, updatedAt: openedQuote.updatedAt });
    }

    function quoteIsReady() {
        if (!validQuoteFields()) return false;
        if (draftFields.gradCustomerSearch?.trim()) {
            showQuoteProblem('Виберіть клієнта зі списку або очистіть поле пошуку.');
            document.getElementById('gradCustomerSearch')?.focus();
            return false;
        }
        if (!chosenServices().length) {
            showQuoteProblem('Оберіть хоча б одну послугу.');
            return false;
        }
        return true;
    }

    function showQuoteProblem(text, changed = false) {
        quoteProblem = { text, changed };
        recalc();
        showNotification(text, 'error');
    }

    /** Saves the screen as one quote and returns its ID, or null when nothing was confirmed. */
    async function saveQuote({ copy = false } = {}) {
        if (savingQuote || !guardGraduationRevenue() || !quoteIsReady()) return null;
        if (openedQuote && !copy && !hasUnsavedQuote()) return openedQuote.id;
        if (quoteIsBooked() && !copy) {
            showQuoteProblem('Кошик уже заброньовано. Змінюйте умови в бронюванні або створіть копію.');
            return null;
        }
        const ticket = quoteTicket;
        const content = quoteContent();
        const isNew = copy || !openedQuote;
        savingQuote = true;
        quoteProblem = null;
        recalc();
        try {
            let quote;
            if (isNew) {
                const made = await createQuote(content);
                quote = made.quote;
                if (ticket === quoteTicket) {
                    rememberOpenedQuote(quote, made.content);
                    // The answer to an interrupted save: what was changed since then goes into the same quote.
                    if (Object.keys(quoteChanges(content, made.content)).length) {
                        quote = await updateQuote(content);
                        rememberOpenedQuote(quote, content);
                    }
                }
            } else {
                quote = await updateQuote(content);
                if (ticket === quoteTicket) rememberOpenedQuote(quote, content);
            }
            showNotification(isNew ? `Кошик ${quote.quoteNumber} створено` : `Зміни в кошику ${quote.quoteNumber} збережено`, 'success');
            return quote.id;
        } catch (err) {
            if (ticket !== quoteTicket) return null;
            if (['graduation_quote_changed', 'graduation_quote_already_booked', 'graduation_quote_not_found'].includes(err.code)) {
                await explainChangedQuote(err);
            } else if (err.unanswered) {
                showQuoteProblem('Немає підтвердження від сервера. Усе залишилося на екрані: збережіть ще раз, другого кошика не буде.');
            } else {
                showQuoteProblem(err.message);
            }
            return null;
        } finally {
            savingQuote = false;
            recalc();
        }
    }

    function copyQuote() {
        return saveQuote({ copy: true });
    }

    /** Somebody else changed, booked or removed the quote. The manager's own work stays on the screen. */
    async function explainChangedQuote(err) {
        const ticket = quoteTicket;
        const quote = await gradApi('GET', `/graduation/quotes/${openedQuote.id}`).catch(() => null);
        if (ticket !== quoteTicket || !openedQuote) return;
        if (err?.code === 'graduation_quote_not_found') {
            showQuoteProblem(`Кошик ${openedQuote.quoteNumber} вилучено. Його умови залишилися на екрані: збережіть їх як копію.`, true);
            return;
        }
        if (quote) Object.assign(openedQuote, { status: quote.status, booking: quote.booking || null });
        if (quoteIsBooked()) {
            showQuoteProblem(`Кошик ${openedQuote.quoteNumber} тим часом забронювали. Ваші зміни залишилися на екрані: їх можна зберегти копією.`);
            return;
        }
        const now = quote ? ` Чинна версія: ${childrenText(quote.kidsCount)}, ${formatPrice(quote.totalAll)}.` : '';
        showQuoteProblem(`Кошик ${openedQuote.quoteNumber} уже змінили в іншому вікні.${now} Ваші зміни залишилися на екрані.`, true);
    }

    async function openCurrentVersion() {
        if (openedQuote && await confirmLeavingQuote('Відкрити чинну версію?')) await openSavedQuote(openedQuote.id);
    }

    /** The screen may show an outdated quote after a refresh or a booking: tell before the manager works on it. */
    async function checkOpenedQuote() {
        if (!openedQuote) return;
        const ticket = quoteTicket;
        const isCurrent = () => ticket === quoteTicket && openedQuote && !savingQuote;
        try {
            const quote = await gradApi('GET', `/graduation/quotes/${openedQuote.id}`);
            const retired = await findRetiredServices(quote);
            if (!isCurrent()) return;
            const changed = new Date(quote.updatedAt).getTime() !== new Date(openedQuote.updatedAt).getTime();
            if (changed && hasUnsavedQuote()) {
                await explainChangedQuote();
                return;
            }
            if (changed) showSavedQuote(quote, retired);
            else Object.assign(openedQuote, { status: quote.status, booking: quote.booking || null });
            recalc();
        } catch (err) {
            if (isCurrent() && err.code === 'graduation_quote_not_found') await explainChangedQuote(err);
        }
    }

    // The unsaved work lives in this tab only and belongs to one person in one company.
    function quoteDraftKey() {
        const user = currentGraduationUser();
        return `${QUOTE_DRAFT_PREFIX}${graduationBusinessContext()}:${user?.id ?? user?.username ?? ''}`;
    }

    function keepQuoteDraft() {
        if (!canViewGraduationRevenue()) return;
        try {
            if (!openedQuote && !hasUnsavedQuote() && !Object.keys(draftFields).length) {
                sessionStorage.removeItem(quoteDraftKey());
                return;
            }
            sessionStorage.setItem(quoteDraftKey(), JSON.stringify({
                openedQuote, pendingCreate, draftFields, quoteNotes, linkedCustomer, retiredServices,
                packageId: selectedPackageId, services: [...selectedServiceIds], prices: [...agreedPrices], minutes: [...agreedMinutes], items: [...agreedItems],
                kidsCount: currentKidsCount, discount: currentDiscount,
                date: graduationEventDate, start: graduationStartTime, end: graduationEndTime
            }));
        } catch { /* private mode: the page works without a draft */ }
    }

    function restoreQuoteDraft() {
        try {
            const key = quoteDraftKey();
            // Work of another person who used this tab is not kept.
            const person = key.slice(key.lastIndexOf(':'));
            Object.keys(sessionStorage).filter(name => name.startsWith(QUOTE_DRAFT_PREFIX) && !name.endsWith(person))
                .forEach(name => sessionStorage.removeItem(name));
            if (!canViewGraduationRevenue()) return false;
            const draft = JSON.parse(sessionStorage.getItem(key));
            if (!draft || !Array.isArray(draft.services)) return false;
            clearQuoteState();
            ({ openedQuote, pendingCreate, draftFields, quoteNotes, linkedCustomer, retiredServices } = draft);
            selectedPackageId = draft.packageId;
            selectedServiceIds = new Set(draft.services);
            draft.prices.forEach(([id, price]) => agreedPrices.set(id, price));
            draft.minutes.forEach(([id, minutes]) => agreedMinutes.set(id, minutes));
            draft.items.forEach(([id, item]) => agreedItems.set(id, item));
            currentKidsCount = draft.kidsCount;
            currentDiscount = draft.discount;
            graduationEventDate = draft.date;
            graduationStartTime = draft.start;
            graduationEndTime = draft.end;
            graduationLength = eventLength(draft.start, draft.end);
            if (pendingCreate) {
                quoteProblem = { text: 'Попереднє збереження не підтвердилося. Збережіть ще раз: другого кошика не буде.', changed: false };
            }
            return true;
        } catch {
            clearQuoteState();
            autoAddEntry();
            return false;
        }
    }

    async function generateProposal() {
        if (!guardGraduationExport(true)) return;
        const id = await saveQuote();
        if (id) viewProposal(id);
    }

    // #24: Print proposal
    function printProposal() {
        return generateProposal(); // Opens in a new window which can be printed
    }

    function viewProposal(id) {
        if (!guardGraduationExport(true)) return;
        const token = localStorage.getItem('pzp_token');
        const url = graduationApiUrl(`/graduation/quotes/${encodeURIComponent(id)}/proposal?token=${encodeURIComponent(token || '')}`);
        if (typeof openSafeNewTab === 'function') openSafeNewTab(url);
        else window.open(url, '_blank', 'noopener,noreferrer');
    }

    // === BOOKING A QUOTE ===

    async function bookOpenedQuote() {
        const id = await saveQuote();
        if (id) await convertToBooking(id);
    }

    // #22: Convert quote to booking
    async function convertToBooking(id) {
        if (!guardGraduationRevenue() || document.getElementById('gradBookingDialog')) return;
        if (openedQuote?.id === id && hasUnsavedQuote()) {
            await loadQuote(id);
            showQuoteProblem('Спершу збережіть або скасуйте зміни в цьому кошику, потім бронюйте.');
            return;
        }
        const current = viewGuard();
        try {
            const quote = await gradApi('GET', `/graduation/quotes/${id}`);
            if (!current() || document.getElementById('gradBookingDialog')) return;
            if (!quoteIsBooked(quote)) {
                openBookingDialog(quote);
                return;
            }
            showNotification(`Кошик ${quote.quoteNumber} уже заброньовано: ${quoteBookingText(quote.booking)}`, 'info');
            showQuoteFromServer(id);
        } catch (err) {
            if (current()) showNotification(err.unanswered ? 'Немає відповіді від сервера. Повторіть спробу.' : err.message, 'error');
        }
    }

    function showQuoteFromServer(id) {
        if (openedQuote?.id === id) checkOpenedQuote();
        if (currentTab === 'quotes') renderCurrentTab();
    }

    function openBookingDialog(quote) {
        const dialog = document.createElement('dialog');
        dialog.id = 'gradBookingDialog';
        dialog.className = 'grad-booking-dialog';
        dialog.setAttribute('aria-labelledby', 'gradBookingTitle');
        dialog.innerHTML = `
            <form>
                <h2 id="gradBookingTitle">Забронювати ${_esc(quote.quoteNumber)}</h2>
                <div data-terms></div>
                <div class="grad-booking-when">
                    <label>Дата <input type="date" name="date" required></label>
                    <label>Початок <input type="time" name="time" required></label>
                    <label>Кінець <input type="time" name="endTime"></label>
                </div>
                <p data-program></p>
                <label class="grad-booking-past" data-past hidden><input type="checkbox" name="past"> Подія вже відбулася, записати заднім числом</label>
                <label>Кімната <select name="room" required></select></label>
                <label>Ведучий <select name="host" required></select></label>
                <div data-issue role="alert"></div>
                <div class="grad-booking-actions">
                    <button type="submit" class="grad-btn grad-btn-primary">Забронювати</button>
                    <a class="grad-btn grad-btn-primary" data-booked target="_top" hidden>Відкрити бронювання</a>
                    <button type="button" class="grad-btn grad-btn-secondary" data-retry hidden>Перевірити ще раз</button>
                    <button type="button" class="grad-btn grad-btn-secondary" data-close>Закрити</button>
                </div>
            </form>`;
        const part = name => dialog.querySelector(`[data-${name}]`);
        const form = dialog.querySelector('form');
        const { date, time, endTime, past, room, host } = form.elements;
        const submit = form.querySelector('[type=submit]');
        const HOST_LATER = 'later';
        let terms = quote;              // the conditions that are going to be booked
        let length = null;              // a length set by a person: the end moves together with the start
        let request = 0;
        let timer = null;
        let sending = false;
        let uncertain = false;          // a booking may exist although its answer never came

        const issue = text => { part('issue').textContent = text || ''; };

        const showTerms = () => {
            const total = Number(terms.totalAll) || 0;
            const client = terms.customer ? terms.customer.name : terms.customerId ? `Клієнт № ${terms.customerId}` : 'Клієнта не вибрано';
            part('terms').innerHTML = `
                <strong>${_esc([childrenText(terms.kidsCount), formatPrice(total), client].join(' · '))}</strong>
                ${Number.isInteger(total) ? '' : `<p>У бронюванні сума записується без копійок: ${formatPrice(Math.round(total))}.</p>`}`;
        };

        const fillSelect = (select, placeholder, items) => {
            const chosen = select.value;
            select.replaceChildren(new Option(placeholder, ''), ...items.map(item => {
                const option = new Option(item.text, item.value);
                option.disabled = item.busy;
                option.dataset.name = item.name || '';
                return option;
            }));
            const kept = items.find(item => item.value === chosen);
            select.value = kept && !kept.busy ? chosen : '';
            return kept?.busy ? kept : null;
        };

        const showOptions = (answer, note) => {
            const rooms = (answer?.rooms || []).map(item => ({
                value: item.id,
                name: item.name,
                busy: item.free === false,
                text: [item.name, item.capacity ? `місць: ${item.capacity}` : '',
                    item.free === false ? `зайнята ${item.busy.map(slot => `${slot.time}–${slot.endTime}`).join(', ')}` : '',
                    item.tooSmall ? `замала для ${terms.kidsCount} дітей` : ''].filter(Boolean).join(' · ')
            }));
            const hosts = (answer?.hosts || []).map(item => ({
                value: item.id,
                name: item.name,
                busy: item.free === false,
                text: [item.name, item.shift, item.free === false
                    ? (item.busyFrom ? `має подію о ${item.busyFrom}` : 'не працює весь цей час') : ''].filter(Boolean).join(' · ')
            }));
            const lostRoom = fillSelect(room, !answer ? 'Спершу виберіть дату' : rooms.length ? 'Виберіть кімнату' : 'Кімнат немає', rooms);
            const lostHost = fillSelect(host, !answer ? 'Спершу виберіть дату' : 'Виберіть ведучого',
                answer ? [{ value: HOST_LATER, text: hosts.length ? 'Призначити пізніше' : 'Призначити пізніше (у графіку нікого немає)', busy: false }, ...hosts] : []);
            if (answer && !hosts.length) host.value = HOST_LATER;
            room.disabled = host.disabled = !answer;
            part('program').textContent = answer?.program.duration
                ? `Програма триває ${formatDuration(answer.program.duration).replace('~', '')}${answer.program.endTime ? `, до ${answer.program.endTime}` : ''}.` : '';
            if (answer?.event && !length) endTime.value = answer.event.endTime;
            part('past').hidden = !past.checked && !answer?.issue?.details?.confirmable;
            const lost = lostRoom ? `Кімната «${lostRoom.name}» зайнята о цій порі. Виберіть іншу.`
                : lostHost ? `${lostHost.name} не може вести в цей час. Виберіть іншого ведучого.` : '';
            issue((time.value && answer?.issue?.error) || lost || note);
        };

        const checkOptions = ({ delay = 300, note = '' } = {}) => {
            clearTimeout(timer);
            const ticket = ++request;
            part('retry').hidden = true;
            if (!date.value) {
                showOptions(null, note);
                return;
            }
            timer = setTimeout(async () => {
                const query = new URLSearchParams({ date: date.value, time: time.value, endTime: length ? endTime.value : '',
                    confirmedPastDate: past.checked ? date.value : '' });
                try {
                    const answer = await gradApi('GET', `/graduation/quotes/${quote.id}/booking-options?${query}`);
                    if (ticket === request && dialog.isConnected) showOptions(answer, note);
                } catch (err) {
                    if (ticket !== request || !dialog.isConnected) return;
                    issue(err.unanswered ? 'Не вдалося перевірити кімнати й ведучих.' : err.message);
                    part('retry').hidden = !err.unanswered;
                }
            }, delay);
        };

        const setSending = value => {
            sending = value;
            form.querySelectorAll('input, select, button').forEach(field => { field.disabled = value; });
            submit.textContent = value ? 'Бронюємо…' : 'Забронювати';
        };

        const explainRefusal = async err => {
            if (err.unanswered) {
                uncertain = true;
                issue('Немає підтвердження від сервера. Натисніть «Забронювати» ще раз: другого бронювання не буде.');
            } else if (err.code === 'graduation_quote_already_booked') {
                uncertain = true;
                submit.hidden = true;
                part('booked').hidden = false;
                part('booked').href = quoteBookingUrl({ id: err.details.bookingId, date: err.details.date });
                issue(err.message);
            } else if (err.code === 'graduation_quote_changed') {
                const now = await gradApi('GET', `/graduation/quotes/${quote.id}`).catch(() => null);
                if (!now) return issue(err.message);
                terms = now;
                uncertain = true;
                showTerms();
                checkOptions({ delay: 0, note: 'Кошик щойно змінили. Тут уже чинні умови: перевірте дітей, суму й клієнта та натисніть «Забронювати» ще раз.' });
            } else {
                issue(err.message);
                checkOptions({ delay: 0, note: err.message });
            }
        };

        date.value = String(quote.eventDate || '').slice(0, 10);
        time.value = quote.eventStartTime || '';
        endTime.value = quote.eventEndTime || '';
        length = eventLength(time.value, endTime.value);

        date.onchange = () => {
            past.checked = false;
            checkOptions();
        };
        time.onchange = () => {
            endTime.value = length && time.value ? minutesToTime(timeToMinutes(time.value) + length) : '';
            checkOptions();
        };
        endTime.onchange = () => {
            length = eventLength(time.value, endTime.value);
            if (endTime.value && !length) issue('Кінець має бути пізніше за початок.');
            else checkOptions();
        };
        past.onchange = () => checkOptions({ delay: 0 });
        part('retry').onclick = () => checkOptions({ delay: 0 });
        part('close').onclick = () => dialog.close();
        dialog.oncancel = event => { if (sending) event.preventDefault(); };
        dialog.onclose = () => {
            clearTimeout(timer);
            request++;
            dialog.remove();
            if (uncertain) showQuoteFromServer(quote.id);
        };
        form.onsubmit = async event => {
            event.preventDefault();
            if (sending) return;
            if (endTime.value && !eventLength(time.value, endTime.value)) {
                issue('Кінець має бути пізніше за початок.');
                endTime.focus();
                return;
            }
            const body = {
                date: date.value, time: time.value, endTime: endTime.value,
                room: room.selectedOptions[0].dataset.name, roomResourceId: room.value,
                lineId: host.value === HOST_LATER ? null : host.value,
                confirmedPastDate: past.checked ? date.value : null,
                updatedAt: terms.updatedAt
            };
            issue('');
            setSending(true);
            try {
                const result = await gradApi('POST', `/graduation/quotes/${quote.id}/booking`, body);
                uncertain = true;
                dialog.close();
                showNotification(`Заброньовано: ${quoteBookingText(result.quote.booking)}`, 'success');
            } catch (err) {
                setSending(false);
                await explainRefusal(err);
            }
        };

        showTerms();
        showOptions(null);
        document.body.append(dialog);
        dialog.showModal();
        checkOptions({ delay: 0 });
    }

    function showInfo(id) {
        const svc = services.concat(retiredServices).find(s => s.id === id);
        if (!svc) return;

        const canViewRevenue = canViewGraduationRevenue();
        const kids = getKidsCount();
        const price = quotePrice(svc);
        const colors = CATEGORY_COLORS[svc.category] || CATEGORY_COLORS.main;
        const cost = canViewRevenue
            ? (svc.costType === 'mk_external' ? price * kids * getMkExternalRate() : calcServiceCost(svc, kids))
            : null;

        const modal = document.getElementById('gradInfoModal');
        if (!modal) return;
        const modalContent2 = modal.querySelector('.grad-modal-content');
        if (!modalContent2) return;

        modalContent2.innerHTML = `
        <div class="grad-modal-header">
            <h3 style="color:${colors.text}">${getServiceIcon(svc)} ${_esc(svc.name)}</h3>
            <button type="button" class="grad-modal-close" aria-label="Закрити" onclick="GradPage.closeInfoModal()">&times;</button>
        </div>
        <div class="grad-modal-body">
            <p class="grad-modal-desc">${_esc(svc.description) || 'Без опису'}</p>
            <div class="grad-modal-details">
                <div class="grad-modal-row"><span>⏱️ Тривалість:</span><span>${serviceMinutes(svc)} хв</span></div>
                <div class="grad-modal-row"><span>💰 Ціна за дитину:</span><span>${formatPrice(price)}</span></div>
                ${canViewRevenue ? `<div class="grad-modal-row"><span>📋 Тип ціни:</span><span>${svc.priceType === 'formula' ? 'Формула' : 'Фіксована'}</span></div>` : ''}
                ${canViewRevenue && svc.priceType === 'formula' ? `<div class="grad-modal-row"><span>🏢 Ціна парку:</span><span>${formatPrice(svc.pricePark)}</span></div>` : ''}
                ${svc.minKids > 0 ? `<div class="grad-modal-row"><span>👶 Мін. дітей:</span><span>${svc.minKids}</span></div>` : ''}
                ${svc.maxKids > 0 ? `<div class="grad-modal-row"><span>👶 Макс. дітей:</span><span>${svc.maxKids}</span></div>` : ''}
                ${canViewGraduationAnalytics() && canViewRevenue ? `
                <hr style="border-color:rgba(255,255,255,0.1);margin:12px 0">
                <div class="grad-modal-row"><span>📊 Собівартість (${kids} діт.):</span><span>${formatPrice(cost)}</span></div>
                <div class="grad-modal-row"><span>📋 Тип витрат:</span><span>${svc.costType === 'mk_external' ? 'МК зовнішній (80%)' : 'Стандарт'}</span></div>
                ` : ''}
            </div>
            ${canManageGraduationSettings() ? `
            <div class="grad-modal-edit">
                ${canFillCatalogue() ? (svc.retired ? '' : `<button type="button" class="grad-btn grad-btn-sm" onclick="GradPage.editService(${svc.id})">Змінити послугу</button>`)
                    : `<button class="grad-btn grad-btn-sm" onclick="GradPage.editServicePrice(${svc.id})">Редагувати ціну</button>`}
            </div>
            ` : ''}
        </div>`;

        openInfoModal(svc.name);
    }

    let infoModalTrigger = null;

    /** The window of a service or of a comparison: the focus goes in, stays in and returns to the button that opened it. */
    function openInfoModal(title) {
        const modal = document.getElementById('gradInfoModal');
        infoModalTrigger = document.activeElement;
        modal.setAttribute('aria-label', title);
        modal.style.display = 'flex';
        modal.querySelector('.grad-modal-close').focus();
    }

    function closeInfoModal() {
        const modal = document.getElementById('gradInfoModal');
        if (!modal || modal.style.display !== 'flex') return;
        modal.style.display = 'none';
        if (infoModalTrigger?.isConnected) infoModalTrigger.focus();
        infoModalTrigger = null;
    }

    function handleInfoModalKey(event) {
        if (event.key === 'Escape') return closeInfoModal();
        if (event.key !== 'Tab') return;
        const stops = [...document.querySelectorAll('#gradInfoModal button')];
        const [from, to] = event.shiftKey ? [stops[0], stops[stops.length - 1]] : [stops[stops.length - 1], stops[0]];
        if (!from || document.activeElement !== from) return;
        event.preventDefault();
        to.focus();
    }

    async function editServicePrice(id) {
        if (!guardGraduationSettings()) return;
        const svc = services.find(s => s.id === id);
        if (!svc) return;
        const newPrice = await promptModal(`Нова ціна за дитину для "${svc.name}":`, { defaultValue: String(getEffectivePrice(svc)), inputType: 'number' });
        if (newPrice === null) return;
        const val = parseFloat(newPrice);
        if (isNaN(val) || val < 0) return;

        try {
            await gradApi('PUT', `/graduation/services/${id}`, {
                pricePerChild: val,
                priceType: 'fixed'
            });
            services = await gradApi('GET', '/graduation/services');
            recalc();
            showNotification('Ціну оновлено', 'success');
            closeInfoModal();
        } catch (err) {
            showNotification('Помилка оновлення ціни', 'error');
        }
    }

    // === CATALOGUE OF A SEPARATE COPY ===

    function serviceFormFields(svc = {}) {
        return [
            { key: 'name', label: 'Назва', defaultValue: svc.name || '', required: true },
            { key: 'category', label: 'Категорія', type: 'select', defaultValue: svc.category || 'main',
                options: Object.entries(CATEGORY_LABELS).map(([value, label]) => ({ value, label })) },
            { key: 'pricePerChild', label: 'Ціна за одну дитину, ₴', type: 'number', min: 0, step: 0.01, defaultValue: svc.id ? String(Number(svc.pricePerChild)) : '', required: true },
            { key: 'durationMin', label: 'Тривалість, хвилин', type: 'number', min: 0, step: 1, defaultValue: svc.durationMin ? String(svc.durationMin) : '', hint: 'Порожньо: послуга не займає часу в програмі.' },
            { key: 'description', label: 'Опис для клієнта', type: 'textarea', defaultValue: svc.description || '', hint: 'Друкується в пропозиції під назвою.' }
        ];
    }

    function serviceFromForm(values) {
        const price = String(values.pricePerChild).trim().replace(',', '.');
        const minutes = String(values.durationMin).trim();
        return {
            name: values.name.trim(),
            category: values.category,
            pricePerChild: price === '' ? null : Number(price),
            durationMin: minutes === '' ? 0 : Number(minutes),
            description: values.description.trim()
        };
    }

    /** Reads the catalogue again. A hidden service that is already in the quote on the screen stays there. */
    async function reloadCatalogue() {
        const version = businessRevision;
        const all = await gradApi('GET', '/graduation/services?active=false');
        if (version !== businessRevision) return;
        services = all.filter(svc => svc.isActive !== false);
        hiddenServices = all.filter(svc => svc.isActive === false);
        const shown = new Set(services.map(svc => svc.id));
        const kept = retiredServices.filter(svc => !shown.has(svc.id));
        const added = hiddenServices.filter(svc => selectedServiceIds.has(svc.id) && !kept.some(item => item.id === svc.id));
        retiredServices = kept.concat(added.map(svc => ({ ...svc, retired: true })));
        keepQuoteDraft();
        renderCurrentTab();
    }

    async function catalogueStep(send, doneText) {
        try {
            await send();
            showNotification(doneText, 'success');
        } catch (err) {
            showNotification(err.unanswered ? 'Немає підтвердження від сервера. Перевірте каталог: зміна могла зберегтися.' : err.message, 'error');
        }
        await reloadCatalogue().catch(err => showNotification(err.message, 'error'));
    }

    async function serviceForm(title, svc, options, send) {
        const saved = await savedForm(title, serviceFormFields(svc), options, values => send(serviceFromForm(values)));
        if (saved) showNotification(svc ? 'Послугу змінено' : 'Послугу додано', 'success');
        // A closed form may still have been saved: an answer can be lost on the way.
        await reloadCatalogue().catch(err => showNotification(err.message, 'error'));
    }

    async function addService() {
        if (!canFillCatalogue()) return;
        await serviceForm('Нова послуга', undefined, { icon: '🎉', okText: 'Додати' }, body => gradApi('POST', '/graduation/services', body));
    }

    async function editService(id) {
        const svc = services.find(item => item.id === id);
        if (!canFillCatalogue() || !svc) return;
        closeInfoModal();
        await serviceForm('Змінити послугу', svc, { icon: '✏️' }, body => gradApi('PUT', `/graduation/services/${id}`, body));
    }

    async function hideService(id) {
        const svc = services.find(item => item.id === id);
        if (!canFillCatalogue() || !svc) return;
        if (!await confirmModal(`Сховати послугу «${svc.name}»?\nУ збережених кошиках вона лишиться. Повернути її можна будь-коли.`, { okText: 'Сховати' })) return;
        await catalogueStep(() => gradApi('PUT', `/graduation/services/${id}`, { isActive: false }), 'Послугу сховано');
    }

    async function showService(id) {
        if (!canFillCatalogue()) return;
        await catalogueStep(() => gradApi('PUT', `/graduation/services/${id}`, { isActive: true }), 'Послугу повернуто в каталог');
    }

    async function saveSetting(input) {
        if (!guardGraduationSettings()) return;
        const key = input.dataset.key;
        const value = parseFloat(input.value);
        if (isNaN(value)) return;

        try {
            settings = await gradApi('PUT', '/graduation/settings', { settings: { [key]: value } });
            recalc();
            showNotification('Параметр збережено', 'success');
        } catch (err) {
            showNotification('Помилка збереження', 'error');
        }
    }

    async function resetPrices() {
        if (!guardGraduationSettings()) return;
        if (!await confirmModal('Скинути всі ціни до стандартних?', { type: 'danger' })) return;
        try {
            services = await gradApi('GET', '/graduation/services');
            settings = await gradApi('GET', '/graduation/settings');
            recalc();
            renderCurrentTab();
            showNotification('Ціни скинуто', 'success');
        } catch (err) {
            showNotification('Помилка', 'error');
        }
    }

    function filterQuotes(status) {
        filterStatus = status;
        document.querySelectorAll('.grad-filter-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.status === status);
            b.setAttribute('aria-pressed', String(b.dataset.status === status));
        });
        let shown = 0;
        document.querySelectorAll('.grad-quote-pair').forEach(row => {
            const fits = !status || row.dataset.status === status;
            row.style.display = fits ? '' : 'none';
            if (fits) shown++;
        });
        const empty = document.getElementById('gradQuotesEmpty');
        if (!empty) return;
        empty.hidden = shown > 0;
        empty.textContent = quotes.length ? 'З таким статусом кошиків немає.' : 'Збережених кошиків ще немає. Складіть програму в конструкторі.';
    }

    function switchTab(tab) {
        if (tab === 'settings' && !canManageGraduationSettings()) {
            guardGraduationSettings();
            return;
        }
        currentTab = tab;
        if (tab === 'analytics' && !canViewGraduationAnalytics()) currentTab = 'constructor';
        renderCurrentTab();
    }

    // Kopecks are shown when there are any: the total on screen is the total that is saved.
    function formatPrice(val) {
        const amount = Math.round((Number(val) || 0) * 100) / 100;
        return amount.toLocaleString('uk-UA', {
            minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2
        }) + ' ₴';
    }

    function formatDuration(min) {
        if (!min) return '0 хв';
        const h = Math.floor(min / 60);
        const m = min % 60;
        if (h === 0) return `${m} хв`;
        if (m === 0) return `~${h} год`;
        return `~${h} год ${m} хв`;
    }

    function showNotification(msg, type) {
        if (window.CrmToast?.show) {
            window.CrmToast.show(msg, type || 'info');
            return;
        }
        const notif = document.getElementById('notification');
        if (!notif) return;
        notif.textContent = msg;
        notif.className = 'notification ' + (type || 'info');
        notif.style.display = 'block';
        setTimeout(() => { notif.style.display = 'none'; }, 3000);
    }

    // === INIT ===

    function syncGraduationAccessUi() {
        if ((currentTab === 'settings' && !canManageGraduationSettings())
            || (currentTab === 'analytics' && !canViewGraduationAnalytics())) {
            currentTab = 'constructor';
        }

        document.querySelector('.grad-tab[data-tab="settings"]')?.style.setProperty(
            'display',
            canManageGraduationSettings() ? '' : 'none'
        );
        document.querySelector('.grad-tab[data-tab="analytics"]')?.style.setProperty('display', canViewGraduationAnalytics() ? '' : 'none');
    }

    function resetGraduationStateForBusinessContext() {
        viewRevision++;
        searchRevision++;
        filterStatus = '';
        clearQuoteState();
        document.getElementById('gradBookingDialog')?.close();
        document.getElementById('gradRosterDialog')?.close();
        services = [];
        hiddenServices = [];
        packages = [];
        quotes = [];
        settings = {};
        comparePackageSlugs = new Set();
        analyticsData = null;
        diplomaQuoteId = null;
        diplomaRoster = [];
        diplomaSummary = null;
        diplomaTemplate = null;
        diplomaPack = null;
        childPacks = [];
        closeCatalogViewer();
    }

    function loadGraduationAnalyticsIfAllowed() {
        if (!canViewGraduationAnalytics()) {
            analyticsData = null;
            return;
        }
        const version = businessRevision;
        gradApi('GET', '/graduation/analytics').then(data => {
            if (version !== businessRevision) return;
            analyticsData = data;
        }).catch(() => {});
    }

    function reloadGraduationForBusinessContext() {
        resetGraduationStateForBusinessContext();
        syncGraduationAccessUi();
        loadAll();
        loadGraduationAnalyticsIfAllowed();
    }

    // Who the screen was loaded for.
    let shownAccess = '';

    function graduationAccessKey() {
        const user = currentGraduationUser();
        return JSON.stringify([user?.id ?? user?.username ?? null, graduationBusinessContext(), graduationBusinessModuleAvailable(),
            canViewGraduationRevenue(), canManageGraduationSettings(), canExportGraduationData(), canViewGraduationAnalytics()]);
    }

    /** The shared shell repeats who is signed in several times after a page opens. Only another person,
        company or set of rights loads the screen again: a repeated announcement must not erase typed work. */
    function followGraduationAccess() {
        if (window.getPermissionLifecycle?.().status === 'loading') return;
        if (graduationAccessKey() !== shownAccess) reloadGraduationForBusinessContext();
    }

    // The page signs in before it starts: a tab pressed meanwhile opens as soon as there is something to show.
    let started = false;
    document.addEventListener('click', event => {
        const tab = event.target.closest?.('.grad-tab')?.dataset.tab;
        if (!tab) return;
        if (started) {
            switchTab(tab);
            return;
        }
        currentTab = tab;
        markCurrentTab();
    });

    function init() {
        started = true;
        document.addEventListener('input', rememberQuoteFields);
        syncGraduationAccessUi();
        loadAll();

        // Load analytics in background for popularity badges
        loadGraduationAnalyticsIfAllowed();

        for (const event of ['app:user-changed', 'crmBusinessContextChanged', 'permissions:lifecycle']) {
            window.addEventListener(event, followGraduationAccess);
        }

        document.addEventListener('keydown', handleInfoModalKey);

        // Close customer dropdown on outside click
        document.addEventListener('click', (e) => {
            if (!e.target.closest?.('.grad-customer-search')) hideCustomerResults();
        });
    }

    // Public API
    window.GradPage = {
        init,
        reload: loadAll,
        refresh: renderCurrentTab,
        toggleService,
        recalc,
        adjustKids,
        updateKids,
        updateDiscount,
        updateEventTiming,
        adjustPkgKids,
        recalcPackages,
        updateCoeff,
        updateMarkup,
        selectPackage,
        saveQuote,
        copyQuote,
        loadQuote,
        startNewQuote,
        discardQuoteChanges,
        openCurrentVersion,
        useCatalogPrices,
        changeQuoteStatus,
        bookOpenedQuote,
        generateProposal,
        printProposal,
        viewProposal,
        showInfo,
        editServicePrice,
        addService,
        editService,
        hideService,
        showService,
        closeInfoModal,
        saveSetting,
        resetPrices,
        filterQuotes,
        switchTab,
        clearAll,
        toggleCategory,
        copyShareLink,
        searchCustomer,
        selectCustomer,
        removeCustomer,
        convertToBooking,
        toggleCompare,
        showComparison,
        openCatalogViewer,
        closeCatalogViewer,
        catalogNav,
        exportCatalog,
        printPackagePage,
        shareCatalogPage,
        selectDiplomaQuote,
        createDiplomaPack,
        editDiplomaPack,
        selectDiplomaPack,
        toggleDiplomaWordingMode,
        addDiplomaChild,
        editDiplomaChild,
        deleteDiplomaChild,
        importDiplomaChildren,
        generateDiplomaWishes,
        previewDiploma,
        exportDiplomasPdf,
        exportDiplomaRoster,
        printDiplomaSheet
    };
})();
