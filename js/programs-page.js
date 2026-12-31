/**
 * programs-page.js — Products IA: business-aware products hub, catalogs, and source documents
 */

// ==========================================
// HELPERS
// ==========================================

function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeJsString(str) {
    return String(str || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' ');
}

function productBusinessScope() {
    return window.CrmBusinessContext?.scope?.() || { mode: 'single', activeContext: activeBusinessContext || 'event_genix' };
}

function isProductBusinessReadOnly() {
    return Boolean(window.CrmBusinessContext?.isReadOnly?.(productBusinessScope()));
}

function productReadOnlyMessage(actionLabel = 'редагувати продукти') {
    return window.CrmBusinessContext?.readOnlyMessage?.(productBusinessScope(), actionLabel)
        || 'Огляд кількох бізнесів працює тільки для перегляду. Оберіть один бізнес, щоб редагувати продукти.';
}

function guardProductWrite(actionLabel = 'редагувати продукти') {
    return window.CrmBusinessContext?.guardWrite
        ? window.CrmBusinessContext.guardWrite(actionLabel, productBusinessScope())
        : !isProductBusinessReadOnly();
}

function canManageProducts() {
    // AC-22: same registry right as routes/products.js (requireAction('products.manage')).
    return !isProductBusinessReadOnly() && !AppState.embedded && Boolean(AppState.currentUser)
        && typeof canAccess === 'function' && canAccess('products.manage') === true;
}

function canManageProgramIconSettings() {
    const lifecycle = typeof getPermissionLifecycle === 'function' ? getPermissionLifecycle() : null;
    return lifecycle?.status === 'ready'
        && typeof canAccess === 'function'
        && canAccess('manage_settings');
}

function syncProgramIconSettingsAccess() {
    const button = document.getElementById('programIconSettingsBtn');
    if (!button) return;
    const allowed = canManageProgramIconSettings();
    // The icons belong to park programs; other tabs have nothing to configure here.
    button.hidden = !allowed || !isParkProductsContext() || activeProductTab !== 'programs';
    button.disabled = !allowed;
    button.setAttribute('aria-disabled', allowed ? 'false' : 'true');
}

function getDocumentKindLabel(kind) {
    const labels = {
        google_doc: 'Google Doc',
        pdf: 'PDF',
        link: 'URL'
    };
    return labels[kind] || 'Документ';
}

function getCatalogStatusLabel(status) {
    const labels = {
        ready: 'готовий',
        draft: 'чернетка',
        archived: 'архів'
    };
    return labels[status] || status || 'чернетка';
}

function updateProductInState(product) {
    const idx = allProducts.findIndex(item => item.id === product.id);
    if (idx >= 0) {
        allProducts[idx] = product;
    } else {
        allProducts.unshift(product);
    }
}

function normalizeProductIdentity(value) {
    return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function normalizeTimelineCodeInput(value) {
    return String(value || '').trim().replace(/[\t ]+/g, ' ');
}

function updateTimelineCodeCounter() {
    const input = document.getElementById('pf-timeline-code');
    const counter = document.getElementById('pf-timeline-code-count');
    if (!input || !counter) return;
    counter.textContent = String(Array.from(normalizeTimelineCodeInput(input.value)).length);
}

function isActiveProduct(product = {}) {
    return product.isActive !== false && product.availabilityStatus !== 'hidden';
}

function findActiveProductDuplicateInState(product, excludeId = '') {
    const nameKey = normalizeProductIdentity(product.name);
    if (!nameKey || product.isActive === false) return null;
    const businessContext = product.businessContext || getProductApiBusinessContext();
    const domain = getProductDomain(product);
    const category = product.category || '';
    return allProducts.find(item => (
        item.id !== excludeId
        && isActiveProduct(item)
        && (item.businessContext || getProductApiBusinessContext()) === businessContext
        && getProductDomain(item) === domain
        && (item.category || '') === category
        && normalizeProductIdentity(item.name) === nameKey
    )) || null;
}

function findActiveTimelineCodeConflictInState(product, excludeId = '') {
    const timelineCode = normalizeTimelineCodeInput(product.timelineCode).toLocaleLowerCase('uk-UA');
    if (!timelineCode || product.isActive === false) return null;
    const businessContext = product.businessContext || getProductApiBusinessContext();
    const domain = getProductDomain(product);
    return allProducts.find(item => (
        item.id !== excludeId
        && isActiveProduct(item)
        && (item.businessContext || getProductApiBusinessContext()) === businessContext
        && getProductDomain(item) === domain
        && normalizeTimelineCodeInput(item.timelineCode).toLocaleLowerCase('uk-UA') === timelineCode
    )) || null;
}

function duplicateProductMessage(duplicate) {
    return `У цій категорії вже є активний продукт "${duplicate.name}". Відкрийте існуючу картку або деактивуйте дубль перед створенням нового.`;
}

function setProductSavingState(isSaving) {
    const saveBtn = document.getElementById('saveProductBtn');
    const saveNextBtn = document.getElementById('saveProductNextBtn');
    if (saveBtn) saveBtn.disabled = Boolean(isSaving);
    if (saveNextBtn) saveNextBtn.disabled = Boolean(isSaving);
}

// ==========================================
// PAGE AUTH & INIT
// ==========================================

async function initPage() {
    initDarkMode();

    const isEmbeddedEarly = new URLSearchParams(window.location.search).get('embedded') === '1'
        || window.self !== window.top;
    if (isEmbeddedEarly) {
        document.documentElement.classList.add('embed-mode');
        document.body.classList.add('embed-mode');
        window.location.href = '/';
        return;
    }

    const hasStoredSession = typeof apiHasStoredAuthSession === 'function'
        ? apiHasStoredAuthSession()
        : Boolean(localStorage.getItem('pzp_token'));
    if (!hasStoredSession) {
        if (isEmbeddedEarly) {
            renderProductIaTabs();
            renderCategoryTabs();
            await loadProducts();
            return;
        }
        window.location.href = '/';
        return;
    }

    const user = await apiVerifyToken();
    if (!user) {
        if (typeof handleTransientAuthSessionBootstrap === 'function'
            && handleTransientAuthSessionBootstrap({ retry: () => window.location.reload(), containerId: 'main-content' })) {
            return;
        }
        if (isEmbeddedEarly) {
            renderProductIaTabs();
            renderCategoryTabs();
            await loadProducts();
            return;
        }
        window.location.href = '/';
        return;
    }

    AppState.currentUser = user;
    if (!await requireActionPermissions(user)) return;
    syncProgramIconSettingsAccess();
    if (isEmbeddedEarly) AppState.embedded = true;
    const userEl = document.getElementById('currentUser');
    if (userEl) userEl.textContent = user.name;
    if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
    else if (typeof Sidebar !== 'undefined' && Sidebar.initUserCard) Sidebar.initUserCard();

    if (typeof bindLogoutButton === 'function') bindLogoutButton();

    initProductBusinessContext(user);
    renderProductBusinessSelector();
    renderProductIaTabs();
    renderCategoryTabs();
    renderKitchenSubtabs();
    renderMenuSectionFilter();
    bindProductToolbar();
    bindProductRouteNavigation();
    // A fast product error must be visible while categories are still loading.
    updateProductTabPanels();
    const initialCatalogRequest = productCatalogRequest;
    await Promise.all([loadProducts(), loadProductCategories()]);
    // An early navigation to catalogs already started its own request.
    if (activeProductTab === 'catalogs' && productCatalogRequest === initialCatalogRequest) {
        await loadCatalogEntries();
    }
    updateProductTabPanels();
    openLinkedProduct();

    document.getElementById('addProductBtn')?.addEventListener('click', () => openProductForm());
    document.getElementById('saveProductBtn')?.addEventListener('click', () => saveProduct());
    document.getElementById('saveProductNextBtn')?.addEventListener('click', () => saveProduct({ addNext: true }));
    document.getElementById('cancelProductBtn')?.addEventListener('click', () => closeProductForm());
    document.getElementById('pf-category')?.addEventListener('change', syncKitchenSubtypeFromForm);
    document.getElementById('pf-timeline-code')?.addEventListener('input', updateTimelineCodeCounter);
    for (const id of ['pf-price', 'pf-portion-step']) document.getElementById(id)?.addEventListener('input', updateProductPortionHint);
    document.getElementById('pf-portion-step')?.addEventListener('input', () => { productPortionChosen = true; });
    document.getElementById('pf-serving-unit')?.addEventListener('input', syncProductPortionWithUnit);
    document.getElementById('pf-tech-card-detailed')?.addEventListener('change', syncTechCardModePanel);
    document.getElementById('pf-allergens')?.addEventListener('input', renderAllergenChipsFromForm);
    document.getElementById('addTechCardIngredientBtn')?.addEventListener('click', () => addTechCardIngredientRow());
    document.getElementById('pf-tech-writeoff-btn')?.addEventListener('click', submitTechCardWriteOff);
    document.getElementById('productAiAutofillBtn')?.addEventListener('click', openMenuAiReviewWizard);
    document.getElementById('productAiReviewCloseBtn')?.addEventListener('click', closeMenuAiReviewWizard);
    document.getElementById('productAiReviewCancelBtn')?.addEventListener('click', closeMenuAiReviewWizard);
    document.getElementById('productAiApproveBlockBtn')?.addEventListener('click', approveMenuAiBlock);
    document.getElementById('productAiRegenerateBlockBtn')?.addEventListener('click', regenerateMenuAiBlock);
    document.getElementById('productAiApplyBtn')?.addEventListener('click', applyMenuAiReviewFinal);
    document.getElementById('programIconSettingsBtn')?.addEventListener('click', openProgramIconSettingsModal);
    document.getElementById('programIconSettingsCloseBtn')?.addEventListener('click', closeProgramIconSettingsModal);
    document.getElementById('programIconSettingsCancelBtn')?.addEventListener('click', closeProgramIconSettingsModal);
    document.getElementById('programIconSettingsSaveBtn')?.addEventListener('click', saveProgramIconSettingsFromModal);
    document.getElementById('programIconSettingsResetBtn')?.addEventListener('click', resetProgramIconSettingsModal);
    document.getElementById('programIconSettingsModal')?.addEventListener('click', (event) => {
        if (event.target?.id === 'programIconSettingsModal' && !productIconSettingsSaving) {
            closeProgramIconSettingsModal();
        }
    });
    document.getElementById('productAiReviewModal')?.addEventListener('click', (event) => {
        if (event.target?.id === 'productAiReviewModal') {
            setMenuAiReviewStatus('Завершіть або скасуйте AI-review перед закриттям.', 'warning');
        }
    });
    document.getElementById('productDocSaveBtn')?.addEventListener('click', saveProductDocument);
    document.getElementById('productDocCancelBtn')?.addEventListener('click', closeProductDocumentModal);
    document.getElementById('productDocCloseBtn')?.addEventListener('click', closeProductDocumentModal);
    document.getElementById('productDocKind')?.addEventListener('change', syncProductDocumentKindHint);
    document.getElementById('productDocUnlinkBtn')?.addEventListener('click', unlinkProductDocument);
    document.getElementById('productDocumentModal')?.addEventListener('click', (event) => {
        if (event.target?.id === 'productDocumentModal') {
            setProductDocumentFeedback('Щоб закрити без змін, натисніть «Скасувати».', 'error');
        }
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !menuAiReviewSaving && !document.getElementById('productAiReviewModal')?.classList.contains('hidden')) {
            closeMenuAiReviewWizard();
            return;
        }
        if (event.key === 'Escape' && !event.defaultPrevented && productFormSession && document.getElementById('productForm')?.contains(event.target)) {
            event.preventDefault();
            void closeProductForm();
            return;
        }
        if (event.key === 'Escape' && !productIconSettingsSaving && !document.getElementById('programIconSettingsModal')?.classList.contains('hidden')) {
            closeProgramIconSettingsModal();
            return;
        }
        if (event.key === 'Escape' && !productDocumentSaving && !document.getElementById('productDocumentModal')?.classList.contains('hidden')) {
            closeProductDocumentModal();
        }
    });
}

// ==========================================
// PRODUCT IA TABS
// ==========================================

const PRODUCT_TAB_STORAGE_KEY = 'pzp_products_active_tab_park_zakrevsky';

const PRODUCT_BUSINESS_CONTEXTS = {
    event_genix: {
        id: 'event_genix',
        label: window.CrmCompany?.name || 'Компанія',
        title: window.CrmCompany?.productsTitle || 'Продукти',
        subtitle: window.CrmCompany?.productsSubtitle || 'Операційний продуктовий блок: послуги, кухня та каталоги.',
        tabs: [
            { id: 'programs', route: '#programs', name: 'Програми' },
            { id: 'cake', route: '#kitchen-cakes', name: 'Торти' },
            { id: 'menu', route: '#kitchen-menu', name: 'Меню' },
            { id: 'catalogs', route: '#catalogs', name: 'Каталоги' }
        ]
    },
    maysternya_doli: {
        id: 'maysternya_doli',
        label: 'Майстерня долі',
        title: 'Продукти · Майстерня долі',
        subtitle: 'Окремий продуктовий контекст для консультаційного напрямку.',
        tabs: [
            { id: 'consultations', name: 'Консультації' }
        ]
    }
};

function normalizeProductBusinessContext(value) {
    if (window.CrmBusinessContext?.normalize) return window.CrmBusinessContext.normalize(value);
    if (value === 'park_zakrevsky') return 'event_genix';
    return PRODUCT_BUSINESS_CONTEXTS[value] ? value : 'event_genix';
}

function safeReadProductPreference(key, fallback = '') {
    try {
        return localStorage.getItem(key) || fallback;
    } catch (err) {
        return fallback;
    }
}

function safeWriteProductPreference(key, value) {
    try {
        localStorage.setItem(key, value);
    } catch (err) {
        // Ignore storage failures; the selector still works for the current page session.
    }
}

const PRODUCT_CATEGORY_HASH_TO_ID = {
    '#programs': 'all',
    '#quest': 'quest',
    '#animation': 'animation',
    '#animations': 'animation',
    '#show': 'show',
    '#photo': 'photo',
    '#masterclass': 'masterclass',
    '#pinata': 'pinata',
    '#custom': 'custom'
};

function productCategoryIdFromHash(hash) {
    if (Object.prototype.hasOwnProperty.call(PRODUCT_CATEGORY_HASH_TO_ID, hash)) return PRODUCT_CATEGORY_HASH_TO_ID[hash];
    let key = '';
    try { key = decodeURIComponent(String(hash || '').replace(/^#/, '')); } catch (_) { return null; }
    // Owner-made categories have no fixed hash: they are known only once the list has loaded.
    return key && getProductCategories().some(category => category.key === key) ? key : null;
}

function readInitialBusinessContext() {
    const hash = window.location.hash || '';
    if (Object.prototype.hasOwnProperty.call(PRODUCT_CATEGORY_HASH_TO_ID, hash)) return 'event_genix';
    if (hash === '#maysternya' || hash === '#business-maysternya') return 'maysternya_doli';
    if (hash === '#catalogs' || hash === '#kitchen' || hash === '#kitchen-cakes' || hash === '#kitchen-menu') return 'event_genix';
    return normalizeProductBusinessContext(window.CrmBusinessContext?.current?.() || safeReadProductPreference('pzp_products_business_context', 'event_genix'));
}

function readInitialProductTab() {
    const hash = window.location.hash || '';
    if (Object.prototype.hasOwnProperty.call(PRODUCT_CATEGORY_HASH_TO_ID, hash)) return 'programs';
    if (hash === '#catalogs') return 'catalogs';
    if (hash === '#kitchen' || hash === '#kitchen-cakes' || hash === '#kitchen-menu') return 'kitchen';
    return 'programs';
}

function readInitialCategory() {
    const hash = window.location.hash || '';
    return PRODUCT_CATEGORY_HASH_TO_ID[hash] || 'all';
}

function readInitialKitchenTab() {
    return window.location.hash === '#kitchen-menu' ? 'menu' : 'cake';
}

let activeBusinessContext = readInitialBusinessContext();
let activeProductTab = readInitialProductTab();
let activeKitchenTab = readInitialKitchenTab();
let activeMenuSection = 'all';
let currentCategory = readInitialCategory();
let allProducts = [];
let productCategories = null;
let productCategorySaving = false;
// The look being chosen in «Категорії»: { key, icon, color, group } or null.
let productCategoryLookDraft = null;
let showInactiveProducts = false;
let productSearchQuery = '';
let productSearchTimer = null;
let productFormSession = null;
const productRestoreInFlight = new Set();
const menuImageGenerationState = new Map();
const menuImageManualDraftInFlight = new Set();
const menuImageGeneratorSelection = new Map();
const burgerMenuImageBlueprints = new Map();
const burgerMenuImageBlueprintLoads = new Map();
const BURGER_BLUEPRINT_TIMEOUT_MS = 8000;
let burgerMenuImageBlueprintRequest = null;
let productBlueprintLifecycleBound = false;
let productsPageActive = true;
let productsLoadGeneration = 0;
let productsLoadState = 'ready';
const kitchenProductCards = new Map();
let kitchenProductCardsContext = null;
let productRouteNavigationBound = false;
let productCatalogs = [];
let graduationCatalogPackageCount = null;
let catalogEntriesLoaded = false;
let productCatalogRequest = 0;
let productCatalogContext = null;
let productLegacyCatalogAvailability = null;
let editingDocumentProductId = null;
let productDocumentSaving = false;
let productDocumentLastFocus = null;
let productWarehouseItems = [];
let productWarehouseItemsLoaded = false;
let productWarehouseLoadFailed = false;
let techCardIngredientDrafts = [];
let techCardLoadedProductId = null;
let productFormFocusWriteOff = false;
let productSaveInFlight = false;
let menuAiReviewState = null;
let menuAiReviewSaving = false;
const productDeleteInFlight = new Set();
const productIconGenerationInFlight = new Set();
let productIconSettingsCache = null;
let productIconSettingsSaving = false;

const SOURCE_DOCUMENT_KIND_VALUES = new Set(['google_doc', 'pdf', 'link']);
const PRODUCT_MENU_FALLBACK_IMAGE = '/images/kitchen-menu/fallback-burger-wide.jpg';

const MENU_SECTION_ORDER = [
    'Холодні закуски',
    'Салати',
    'Гарячі закуски',
    'Бургери',
    'Піца',
    'Додатки до піци',
    'Мангальне меню',
    'Основні страви',
    'Перші страви',
    'Гарніри',
    'Гарячі напої',
    'Коктейлі та холодні напої',
    'Оформлення торта'
];

const MENU_AVAILABILITY_LABELS = {
    active: 'Активна',
    draft: 'Чернетка',
    seasonal: 'Сезонна',
    sold_out: 'Стоп',
    hidden: 'Прихована'
};

const MENU_ALLERGEN_OPTIONS = [
    { key: 'gluten', label: 'Глютен' },
    { key: 'milk', label: 'Молоко' },
    { key: 'eggs', label: 'Яйця' },
    { key: 'fish', label: 'Риба' },
    { key: 'crustaceans', label: 'Ракоподібні' },
    { key: 'molluscs', label: 'Молюски' },
    { key: 'peanuts', label: 'Арахіс' },
    { key: 'tree_nuts', label: 'Горіхи' },
    { key: 'soy', label: 'Соя' },
    { key: 'sesame', label: 'Кунжут' },
    { key: 'mustard', label: 'Гірчиця' },
    { key: 'celery', label: 'Селера' },
    { key: 'sulphites', label: 'Сульфіти' },
    { key: 'lupin', label: 'Люпин' }
];

const MENU_AI_BLOCKS = [
    { key: 'nameDescription', label: 'Назва й опис' },
    { key: 'allergens', label: 'Алергени' },
    { key: 'ingredients', label: 'Інгредієнти/грами' },
    { key: 'priceCost', label: 'Ціна/собівартість' }
];

const MENU_IMAGE_SIZE_OPTIONS = [
    { value: '1536x1024', label: '1536×1024 · wide' },
    { value: '1024x1024', label: '1024×1024 · square' },
    { value: '1024x1536', label: '1024×1536 · vertical' }
];

const MENU_IMAGE_STYLE_OPTIONS = [
    { value: 'catalog', label: 'Каталог' },
    { value: 'realistic', label: 'Реалістично' },
    { value: 'clean-dark', label: 'Dark CRM' }
];

const MENU_IMAGE_GENERATOR_OPTIONS = [
    { value: 'kie/nano-banana-2-1', label: 'Kie · Nano Banana 2.1' },
    { value: 'kie/nano-banana-2', label: 'Kie · Nano Banana 2' },
    { value: 'kie/nano-banana-pro', label: 'Kie · Nano Banana Pro' },
    { value: 'openai', label: 'OpenAI · GPT Image' }
];

const MENU_IMAGE_MANUAL_MAX_FILE_BYTES = 12 * 1024 * 1024;
const MENU_IMAGE_MANUAL_ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);

function normalizeAllergenKey(value) {
    return String(value || '').trim().toLowerCase();
}

function knownMenuAllergen(value) {
    const raw = normalizeAllergenKey(value);
    if (!raw) return null;
    return MENU_ALLERGEN_OPTIONS.find(item => item.key === raw || normalizeProductIdentity(item.label) === normalizeProductIdentity(raw)) || null;
}

function normalizeAllergenItems(value) {
    const rawItems = Array.isArray(value)
        ? value
        : String(value || '').split(/[,;\n]/).map(item => item.trim()).filter(Boolean);
    const seen = new Set();
    return rawItems
        .map(item => {
            const source = item && typeof item === 'object' && !Array.isArray(item) ? item : {};
            const rawLabel = source.label || source.name || source.value || source.key || item;
            const label = String(rawLabel || '').trim();
            if (!label) return null;
            const known = knownMenuAllergen(source.key || label);
            const key = known?.key || `custom:${normalizeProductIdentity(label)}`;
            if (seen.has(key)) return null;
            seen.add(key);
            return { key, label: known?.label || label };
        })
        .filter(Boolean)
        .slice(0, 20);
}

function getAllergensFromForm() {
    return normalizeAllergenItems(document.getElementById('pf-allergens')?.value || '');
}

function setAllergensFormValue(allergens = []) {
    const input = document.getElementById('pf-allergens');
    if (input) {
        input.value = normalizeAllergenItems(allergens).map(item => item.label).join(', ');
    }
    renderAllergenChipsFromForm();
}

function getProductAllergenLabels(product = {}) {
    return normalizeAllergenItems(product.allergens || []).map(item => item.label);
}

function renderAllergenChipsFromForm() {
    const container = document.getElementById('pf-allergen-chips');
    if (!container) return;
    const selected = normalizeAllergenItems(document.getElementById('pf-allergens')?.value || '');
    const selectedKeys = new Set(selected.map(item => item.key));
    container.innerHTML = MENU_ALLERGEN_OPTIONS.map(item => `
        <button type="button" class="menu-allergen-chip${selectedKeys.has(item.key) ? ' active' : ''}" data-allergen-key="${escapeHtml(item.key)}">
            ${escapeHtml(item.label)}
        </button>
    `).join('');
    container.querySelectorAll('[data-allergen-key]').forEach(button => {
        button.addEventListener('click', () => {
            const key = button.dataset.allergenKey;
            const option = MENU_ALLERGEN_OPTIONS.find(item => item.key === key);
            if (!option) return;
            const current = normalizeAllergenItems(document.getElementById('pf-allergens')?.value || '');
            const next = current.some(item => item.key === key)
                ? current.filter(item => item.key !== key)
                : [...current, option];
            setAllergensFormValue(next);
        });
    });
}

function getActiveBusinessContext() {
    const legacy = PRODUCT_BUSINESS_CONTEXTS[activeBusinessContext];
    const profile = window.CrmBusinessContext?.profileFor?.(activeBusinessContext);
    const label = profile?.label || legacy?.label || activeBusinessContext;
    return {
        id: activeBusinessContext,
        label,
        title: profile?.label ? `Продукти · ${label}` : (legacy?.title || `Продукти · ${label}`),
        subtitle: legacy?.subtitle || 'Продукти та послуги обраного бізнесу.',
        tabs: legacy?.tabs || [{ id: 'programs', name: 'Продукти' }]
    };
}

function isParkProductsContext() {
    return activeBusinessContext === 'event_genix';
}

function getProductApiBusinessContext(context = activeBusinessContext) {
    return normalizeProductBusinessContext(context);
}

if (typeof window !== 'undefined') {
    window.ProductBusinessContext = {
        getApiContext: () => getProductApiBusinessContext()
    };
}

function getBusinessHash() {
    if (!isParkProductsContext()) return activeBusinessContext === 'maysternya_doli' ? '#maysternya' : '';
    if (activeProductTab === 'catalogs') return '#catalogs';
    if (activeProductTab === 'kitchen') return `#kitchen-${activeKitchenTab === 'menu' ? 'menu' : 'cakes'}`;
    if (activeProductTab === 'programs' && currentCategory !== 'all') return `#${encodeURIComponent(currentCategory)}`;
    return '';
}

function syncProductsRouteState(mode = 'push') {
    const hash = getBusinessHash();
    const url = window.location.pathname + window.location.search + hash;
    if (url !== window.location.pathname + window.location.search + window.location.hash) {
        window.history[mode === 'replace' ? 'replaceState' : 'pushState'](null, '', url);
    }
    renderProductOverviewState();
}

function renderProductOverviewState() {
    document.querySelectorAll('[data-product-route]').forEach(link => {
        const hash = link.dataset.productRoute;
        const active = hash === '#programs'
            ? isParkProductsContext() && activeProductTab === 'programs'
            : hash === getBusinessHash();
        link.classList.toggle('active', active);
        if (active) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    });
}

function bindProductRouteNavigation() {
    if (productRouteNavigationBound) return;
    productRouteNavigationBound = true;
    let pendingCatalogRoute = null;
    const restore = async () => {
        // Business context remains owned by the shared context lifecycle.
        if (!isParkProductsContext()) return;
        const hash = window.location.hash;
        const categoryFromHash = productCategoryIdFromHash(hash);
        if (hash && !categoryFromHash
            && !['#catalogs', '#kitchen', '#kitchen-cakes', '#kitchen-menu'].includes(hash)) return;
        if (productFormNeedsDiscard() && !(await closeProductForm())) {
            syncProductsRouteState('replace'); return;
        }
        activeProductTab = readInitialProductTab();
        currentCategory = categoryFromHash || 'all';
        clearProductSearch();
        activeKitchenTab = readInitialKitchenTab();
        closeProductForm();
        renderProductIaTabs();
        renderCategoryTabs();
        renderKitchenSubtabs();
        renderMenuSectionFilter();
        updateProductTabPanels();
        renderProducts();
        if (activeProductTab !== 'catalogs' || catalogEntriesLoaded) return;
        // One hash navigation can dispatch both popstate and hashchange.
        const context = window.getLegacyBusinessSurfaceContextKey?.('catalogs');
        if (pendingCatalogRoute?.generation === productCatalogRequest && pendingCatalogRoute.context === context) return;
        const loading = loadCatalogEntries();
        const request = { generation: productCatalogRequest, context };
        pendingCatalogRoute = request;
        try {
            await loading;
        } finally {
            if (pendingCatalogRoute === request) pendingCatalogRoute = null;
        }
    };
    window.addEventListener('popstate', restore);
    window.addEventListener('hashchange', restore);
    const refreshCatalogAccess = () => {
        if (productCatalogContext !== window.getLegacyBusinessSurfaceContextKey?.('catalogs')) {
            ++productCatalogRequest;
            productCatalogs = [];
            graduationCatalogPackageCount = null;
            catalogEntriesLoaded = false;
            productLegacyCatalogAvailability = null;
            renderCatalogEntries();
            if (activeProductTab === 'catalogs') void loadCatalogEntries();
        } else if (catalogEntriesLoaded) renderCatalogEntries();
    };
    window.addEventListener('permissions:lifecycle', refreshCatalogAccess);
    window.addEventListener('roleSwitched', refreshCatalogAccess);
    window.addEventListener('crmBusinessContextChanged', refreshCatalogAccess);
    window.addEventListener('crmBusinessScopeChanged', refreshCatalogAccess);
    window.addEventListener('crmBusinessProfileChanged', refreshCatalogAccess);
    window.addEventListener('legacyBusinessSurfaceUnavailable', event => {
        if (event.detail?.surface !== 'catalogs') return;
        productLegacyCatalogAvailability = { available: false, code: event.detail.code, message: event.detail.message };
        productCatalogs = productCatalogs.filter(catalog => catalog.id === 'graduation');
        renderCatalogEntries();
    });
}

function renderProductBusinessSelector() {
    if (document.body) {
        document.body.dataset.productsBusiness = activeBusinessContext;
    }
    window.CrmBusinessContext?.renderShell?.(AppState.currentUser);
    syncProductReadOnlyUi();
}

function syncProductReadOnlyUi() {
    const readOnly = isProductBusinessReadOnly();
    if (document.body) document.body.dataset.crmBusinessReadOnly = readOnly ? 'true' : 'false';
    let notice = document.getElementById('productBusinessReadOnlyNotice');
    if (readOnly && !notice) {
        notice = document.createElement('div');
        notice.id = 'productBusinessReadOnlyNotice';
        notice.className = 'crm-business-readonly-banner';
        notice.setAttribute('role', 'status');
        document.querySelector('.products-page-header')?.insertAdjacentElement('afterend', notice);
    }
    if (notice) {
        notice.textContent = productReadOnlyMessage('редагувати продукти');
        notice.hidden = !readOnly;
    }
    [
        'addProductBtn',
        'saveProductBtn',
        'saveProductNextBtn',
        'pf-tech-writeoff-btn',
        'productAiAutofillBtn',
        'productAiApproveBlockBtn',
        'productAiRegenerateBlockBtn',
        'productAiApplyBtn',
        'productCategoriesBtn',
        'programIconSettingsBtn',
        'programIconSettingsSaveBtn',
        'programIconSettingsResetBtn',
        'productDocSaveBtn',
        'productDocUnlinkBtn'
    ].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.disabled = readOnly;
        el.setAttribute('aria-disabled', readOnly ? 'true' : 'false');
        if (readOnly) el.title = productReadOnlyMessage('редагувати продукти');
        else el.removeAttribute('title');
    });
    document.querySelectorAll('[onclick^="openProductForm"], [onclick^="deleteProduct"], [onclick^="toggleProductDocumentFlag"], .program-icon-generate-btn').forEach(el => {
        el.disabled = readOnly;
        el.setAttribute('aria-disabled', readOnly ? 'true' : 'false');
        el.classList.toggle('crm-business-readonly-control', readOnly);
        if (readOnly) el.title = productReadOnlyMessage('редагувати продукти');
        else el.removeAttribute('title');
    });
}

function isProductFormOpen() {
    return document.getElementById('productForm')?.style.display !== 'none';
}

function isProductDocumentModalOpen() {
    return !document.getElementById('productDocumentModal')?.classList.contains('hidden');
}

function isProductAiReviewModalOpen() {
    return !document.getElementById('productAiReviewModal')?.classList.contains('hidden');
}

async function guardProductBusinessSwitch() {
    if (productSaveInFlight || productDocumentSaving || menuAiReviewSaving) {
        if (typeof showNotification === 'function') showNotification('Дочекайтесь збереження перед перемиканням бізнесу', 'warning');
        return false;
    }
    if (menuProductEditorSession) return closeProductForm();
    // An untouched form holds nothing to lose, so it closes without a question.
    if (isProductFormOpen() && !productFormNeedsDiscard() && !isProductDocumentModalOpen() && !isProductAiReviewModalOpen()) return closeProductForm({ force: true });
    if (!isProductFormOpen() && !isProductDocumentModalOpen() && !isProductAiReviewModalOpen()) return true;
    const message = 'Є відкрита картка продукту або документа. Перемкнути бізнес і закрити поточну роботу?';
    const ok = typeof confirmModal === 'function'
        ? await confirmModal(message, { type: 'warning', okText: 'Перемкнути', cancelText: 'Залишитись' })
        : false;
    if (!ok) return false;
    if (isProductDocumentModalOpen()) closeProductDocumentModal();
    if (isProductAiReviewModalOpen()) closeMenuAiReviewWizard();
    closeProductForm({ force: true });
    return true;
}

function initProductBusinessContext(user) {
    const api = window.CrmBusinessContext;
    activeBusinessContext = api?.initPage?.({
        pageId: 'products',
        user,
        beforeChange: guardProductBusinessSwitch,
        onChange: async ({ current }) => {
            await applyProductBusinessContext(current);
        }
    }) || normalizeProductBusinessContext(activeBusinessContext);
}

async function applyProductBusinessContext(context) {
    if (productFormNeedsDiscard() && !(await closeProductForm())) return activeBusinessContext;
    const nextContext = normalizeProductBusinessContext(context);
    if (nextContext === activeBusinessContext) return;
    activeBusinessContext = nextContext;
    productCategories = null;
    currentCategory = 'all';
    clearProductSearch();
    closeProductForm();
    syncProductsRouteState('replace');
    renderProductBusinessSelector();
    renderProductIaTabs();
    renderKitchenSubtabs();
    renderMenuSectionFilter();
    renderCategoryTabs();
    updateProductTabPanels();
    await Promise.all([loadProducts(), loadProductCategories()]);
    if (isParkProductsContext() && activeProductTab === 'catalogs' && !catalogEntriesLoaded) {
        await loadCatalogEntries();
    }
    return activeBusinessContext;
}

function renderProductIaTabs() {
    const container = document.getElementById('productIaTabs');
    if (!container) return;
    const focusedRoute = container.contains(document.activeElement) ? document.activeElement.dataset.productRoute : '';
    container.innerHTML = getActiveBusinessContext().tabs.map(tab => (isParkProductsContext()
        ? `<a class="product-ia-tab" href="${tab.route}" data-product-route="${tab.route}">${escapeHtml(tab.name)}</a>`
        : `<span class="product-ia-tab active">${escapeHtml(tab.name)}</span>`)).join('');
    renderProductOverviewState();
    if (focusedRoute) container.querySelector(`[data-product-route="${focusedRoute}"]`)?.focus({ preventScroll: true });
}

async function setProductTab(tab) {
    if (productFormNeedsDiscard() && !(await closeProductForm())) return false;
    clearProductSearch();
    activeProductTab = ['programs', 'kitchen', 'catalogs'].includes(tab) ? tab : 'programs';
    safeWriteProductPreference(PRODUCT_TAB_STORAGE_KEY, activeProductTab);
    syncProductsRouteState();
    closeProductForm();
    renderProductIaTabs();
    renderKitchenSubtabs();
    renderMenuSectionFilter();
    updateProductTabPanels();
    renderProducts();
    if (activeProductTab === 'catalogs' && !catalogEntriesLoaded) {
        await loadCatalogEntries();
    }
}

function updateProductTabPanels() {
    const programsPanel = document.getElementById('programsPanel');
    const kitchenPanel = document.getElementById('kitchenPanel');
    const catalogsPanel = document.getElementById('catalogsPanel');
    const maysternyaPanel = document.getElementById('maysternyaPanel');
    const addBtn = document.getElementById('addProductBtn');
    const pageTitle = document.getElementById('productsPageTitle');
    const pageSubtitle = document.getElementById('productsPageSubtitle');
    const parkContext = isParkProductsContext();
    const consultationContext = activeBusinessContext === 'maysternya_doli';
    const context = getActiveBusinessContext();
    if (programsPanel) programsPanel.classList.toggle('hidden', !parkContext || activeProductTab !== 'programs');
    if (kitchenPanel) kitchenPanel.classList.toggle('hidden', !parkContext || activeProductTab !== 'kitchen');
    if (catalogsPanel) catalogsPanel.classList.toggle('hidden', !parkContext || activeProductTab !== 'catalogs');
    if (maysternyaPanel) {
        maysternyaPanel.classList.toggle('hidden', parkContext);
        maysternyaPanel.setAttribute('aria-label', `Продукти · ${context.label}`);
        const head = maysternyaPanel.querySelector('.business-variant-head');
        if (head) {
            head.querySelector('.business-variant-eyebrow').textContent = context.label;
            head.querySelector('h3').textContent = consultationContext ? 'Консультаційні продукти' : 'Продукти та послуги';
            head.querySelector('p:last-child').textContent = consultationContext
                ? 'Перший робочий набір для консультаційного напрямку. Повний каталог буде розширюватися окремо від продуктів парку.'
                : context.subtitle;
        }
        const consultationActions = maysternyaPanel.querySelector('.business-variant-actions');
        if (consultationActions) {
            consultationActions.hidden = !consultationContext;
            consultationActions.style.display = consultationContext ? '' : 'none';
        }
    }
    if (addBtn) {
        const canAddInCurrentContext = canManageProducts() && (!parkContext || ['programs', 'kitchen'].includes(activeProductTab));
        addBtn.style.display = canAddInCurrentContext ? '' : 'none';
        addBtn.textContent = parkContext && activeProductTab === 'kitchen'
            ? (activeKitchenTab === 'cake' ? '+ Додати торт' : '+ Додати меню')
            : (consultationContext ? '+ Додати консультацію' : '+ Додати продукт');
    }
    if (pageTitle) {
        if (parkContext && activeProductTab === 'catalogs') pageTitle.textContent = `${context.title} · Каталоги`;
        else if (parkContext && activeProductTab === 'kitchen') pageTitle.textContent = `${context.title} · ${activeKitchenTab === 'cake' ? 'Торти' : 'Меню'}`;
        else pageTitle.textContent = context.title;
    }
    if (pageSubtitle) {
        pageSubtitle.textContent = context.subtitle;
    }
    if (parkContext && activeProductTab === 'catalogs' && catalogEntriesLoaded) renderCatalogEntries();
    syncProgramIconSettingsAccess();
    updateProductToolbar();
}

function renderKitchenSubtabs() {
    // «Торти» and «Меню» are main tabs now; the second row stays empty.
    const container = document.getElementById('kitchenSubtabs');
    if (container) container.hidden = true;
}

function setKitchenTab(tab) {
    if (productFormNeedsDiscard()) return Promise.resolve(closeProductForm()).then(allowed => allowed ? setKitchenTab(tab) : false);
    clearProductSearch();
    activeKitchenTab = tab === 'menu' ? 'menu' : 'cake';
    if (activeProductTab === 'kitchen') {
        syncProductsRouteState();
    }
    closeProductForm();
    renderKitchenSubtabs();
    renderMenuSectionFilter();
    updateProductTabPanels();
    renderProducts();
}

function normalizeMenuSection(section) {
    return String(section || '').trim();
}

function getKnownMenuSections() {
    const fromProducts = allProducts
        .filter(p => getProductDomain(p) === 'kitchen' && getKitchenType(p) === 'menu')
        .map(p => normalizeMenuSection(p.menuSection))
        .filter(Boolean);
    return [...new Set([...MENU_SECTION_ORDER, ...fromProducts])];
}

function renderMenuSectionFilter() {
    const container = document.getElementById('menuSectionFilter');
    if (!container) return;
    const visible = isParkProductsContext() && activeProductTab === 'kitchen' && activeKitchenTab === 'menu';
    container.classList.toggle('hidden', !visible);
    document.getElementById('kitchenPanel')?.classList.toggle('kitchen-menu-active', visible);
    document.body.classList.toggle('menu-catalog-active', visible);
    if (!visible) {
        container.innerHTML = '';
        return;
    }

    const sections = getKnownMenuSections();
    if (activeMenuSection !== 'all' && !sections.includes(activeMenuSection)) {
        activeMenuSection = 'all';
    }

    container.innerHTML = [
        `<label class="menu-section-select-label" for="menuSectionSelect"><span>Розділ меню</span><select id="menuSectionSelect">
            <option value="all"${activeMenuSection === 'all' ? ' selected' : ''}>Усі розділи</option>
            ${sections.map(section => `<option value="${escapeHtml(section)}"${activeMenuSection === section ? ' selected' : ''}>${escapeHtml(section)}</option>`).join('')}
        </select></label>`,
        `<button type="button" class="menu-section-chip${activeMenuSection === 'all' ? ' active' : ''}" data-menu-section="all" aria-pressed="${activeMenuSection === 'all'}">Усі розділи</button>`,
        ...sections.map(section => `
            <button type="button" class="menu-section-chip${activeMenuSection === section ? ' active' : ''}" data-menu-section="${escapeHtml(section)}" aria-pressed="${activeMenuSection === section}">
                ${escapeHtml(section)}
            </button>
        `)
    ].join('');

    container.querySelector('#menuSectionSelect').addEventListener('change', event => {
        activeMenuSection = event.target.value || 'all';
        renderMenuSectionFilter();
        renderProducts();
        document.getElementById('menuSectionSelect')?.focus({ preventScroll: true });
    });
    container.querySelectorAll('[data-menu-section]').forEach(button => {
        button.addEventListener('click', () => {
            activeMenuSection = button.dataset.menuSection || 'all';
            renderMenuSectionFilter();
            renderProducts();
            Array.from(container.querySelectorAll('[data-menu-section]')).find(chip => chip.dataset.menuSection === activeMenuSection)?.focus({ preventScroll: true });
        });
    });
}

// ==========================================
// CATEGORY TABS
// ==========================================

const BUILT_IN_PRODUCT_CATEGORIES = [
    { key: 'quest', name: 'Квести' },
    { key: 'animation', name: 'Анімація' },
    { key: 'show', name: 'Шоу' },
    { key: 'photo', name: 'Фото' },
    { key: 'masterclass', name: 'Майстер-класи' },
    { key: 'pinata', name: 'Піньяти' },
    { key: 'custom', name: 'Інше' }
];

function getProductCategories() {
    const list = (productCategories || BUILT_IN_PRODUCT_CATEGORIES.map(category => ({
        ...category, isActive: true, isBuiltIn: true, isKnown: true
    }))).slice();
    const known = new Set(list.map(category => category.key));
    // A product must never disappear because its category is missing from the list.
    for (const product of allProducts) {
        const key = getProductDomain(product) === 'program' ? String(product.category || '') : '';
        if (!key || known.has(key)) continue;
        known.add(key);
        list.push({ key, name: key, isActive: true, isBuiltIn: false, isKnown: false });
    }
    return list;
}

function productCategoriesUrl(path = '') {
    return `/products/categories${path}?businessContext=${encodeURIComponent(getProductApiBusinessContext())}`;
}

function applyProductCategories(categories) {
    productCategories = categories;
    renderProductCategoryOptions();
    renderCategoryTabs();
}

async function loadProductCategories() {
    if (!isParkProductsContext() || typeof apiCall !== 'function') return false;
    const businessContext = getProductApiBusinessContext();
    const result = await apiCall('GET', productCategoriesUrl());
    if (businessContext !== getProductApiBusinessContext()) return false;
    // The built-in list stays on screen when the server cannot answer.
    if (!result?.success || !Array.isArray(result.categories)) return false;
    applyProductCategories(result.categories);
    const fromHash = activeProductTab === 'programs' ? productCategoryIdFromHash(window.location.hash) : null;
    if (fromHash && fromHash !== currentCategory) {
        currentCategory = fromHash;
        renderCategoryTabs();
        renderProducts();
    }
    return true;
}

function renderProductCategoryOptions(selected) {
    const select = document.getElementById('pf-category');
    if (!select) return;
    const current = selected === undefined ? select.value : String(selected || '');
    const options = getProductCategories()
        .filter(category => category.isActive || category.key === current)
        .map(category => ({ key: category.key, name: category.isActive ? category.name : `${category.name} (вимкнена)` }));
    options.push({ key: 'cake', name: 'Торт' }, { key: 'menu', name: 'Меню' });
    if (current && !options.some(option => option.key === current)) options.push({ key: current, name: current });
    select.innerHTML = options.map(option => `<option value="${escapeHtml(option.key)}">${escapeHtml(option.name)}</option>`).join('');
    if (current) select.value = current;
}

function setProductCategoryStatus(message = '', isError = false) {
    const status = document.getElementById('productCategoriesStatus');
    if (!status) return;
    status.textContent = message;
    status.classList.toggle('is-error', isError);
}

function renderProductCategoryManager() {
    const list = document.getElementById('productCategoriesList');
    if (!list) return;
    const categories = getProductCategories();
    const locked = productCategorySaving || !productCategories || !canManageProducts();
    list.innerHTML = categories.map((category, index) => {
        const count = Number(category.productCount || 0);
        const name = escapeHtml(category.name);
        return `
            <li class="product-category-row${category.isActive ? '' : ' inactive'}" data-category-key="${escapeHtml(category.key)}">
                <button type="button" class="product-category-look" data-category-action="look" aria-expanded="false" aria-label="Змінити значок і колір «${name}»" title="Змінити значок і колір" ${locked ? 'disabled' : ''}>${window.CategoryLook?.chipOf(category.key, category) || ''}</button>
                <div class="product-category-main">
                    <input type="text" class="product-category-name" maxlength="60" value="${name}" aria-label="Назва категорії «${name}»" ${locked ? 'disabled' : ''}>
                    <span class="product-category-meta">Продуктів: ${count}${category.isActive ? '' : ' · вимкнена'}${category.isBuiltIn ? '' : ' · своя'}</span>
                </div>
                <div class="product-category-actions">
                    <button type="button" class="btn-page-primary" data-category-action="rename" ${locked ? 'disabled' : ''} hidden>Зберегти назву</button>
                    <button type="button" class="btn-page-secondary" data-category-action="up" aria-label="Підняти «${name}» вище" ${locked || index === 0 ? 'disabled' : ''}>↑</button>
                    <button type="button" class="btn-page-secondary" data-category-action="down" aria-label="Опустити «${name}» нижче" ${locked || index === categories.length - 1 ? 'disabled' : ''}>↓</button>
                    <button type="button" class="btn-page-secondary" data-category-action="toggle" ${locked ? 'disabled' : ''}>${category.isActive ? 'Вимкнути' : 'Увімкнути'}</button>
                    ${!category.isBuiltIn && count === 0 ? `<button type="button" class="btn-page-danger" data-category-action="delete" ${locked ? 'disabled' : ''}>Видалити</button>` : ''}
                </div>
            </li>`;
    }).join('');
    const add = document.getElementById('productCategoryAddBtn');
    if (add) add.disabled = locked;
    syncProductCategoryLookEditor();
}

// Puts the look editor under the row being changed, without touching the other rows.
function syncProductCategoryLookEditor() {
    const list = document.getElementById('productCategoriesList');
    if (!list) return;
    list.querySelector('.category-look-editor')?.remove();
    const category = getProductCategories().find(item => item.key === productCategoryLookDraft?.key);
    list.querySelectorAll('[data-category-key]').forEach(row => {
        const isOpen = Boolean(category) && row.dataset.categoryKey === category.key;
        row.querySelector('[data-category-action="look"]').setAttribute('aria-expanded', String(isOpen));
        if (isOpen) row.append(window.CategoryLookPicker.create(category, productCategoryLookDraft, { locked: productCategorySaving }));
    });
}

function closeProductCategoryLook(key) {
    productCategoryLookDraft = null;
    syncProductCategoryLookEditor();
    focusProductCategoryRow(key, '[data-category-action="look"]');
}

function focusProductCategoryRow(key, selector) {
    const row = [...document.querySelectorAll('#productCategoriesList [data-category-key]')].find(item => item.dataset.categoryKey === key);
    row?.querySelector(selector)?.focus();
}

async function saveProductCategoryChange(method, path, body, successMessage, focusKey = '', focusSelector = '.product-category-name') {
    if (productCategorySaving || !guardProductWrite('змінювати категорії')) return false;
    productCategorySaving = true;
    const businessContext = getProductApiBusinessContext();
    renderProductCategoryManager();
    setProductCategoryStatus('Зберігаємо…');
    try {
        const result = await apiCall(method, productCategoriesUrl(path), body);
        if (businessContext !== getProductApiBusinessContext()) return false;
        if (!result?.success || !Array.isArray(result.categories)) {
            setProductCategoryStatus(result?.error || 'Не вдалося зберегти. Перевірте зв’язок і повторіть.', true);
            return false;
        }
        applyProductCategories(result.categories);
        if (currentCategory !== 'all' && !getProductCategories().some(category => category.key === currentCategory)) {
            currentCategory = 'all';
            syncProductsRouteState('replace');
            renderCategoryTabs();
            renderProducts();
        }
        setProductCategoryStatus(successMessage);
        return true;
    } finally {
        productCategorySaving = false;
        renderProductCategoryManager();
        focusProductCategoryRow(focusKey, focusSelector);
    }
}

async function handleProductCategoryAction(button) {
    const key = button.closest('[data-category-key]')?.dataset.categoryKey;
    const categories = getProductCategories();
    const index = categories.findIndex(category => category.key === key);
    if (index < 0) return false;
    const category = categories[index];
    const path = `/${encodeURIComponent(key)}`;
    const action = button.dataset.categoryAction;
    if (action === 'rename') {
        const name = button.closest('[data-category-key]').querySelector('.product-category-name').value.trim();
        if (!name) { setProductCategoryStatus('Введіть назву категорії.', true); return false; }
        return saveProductCategoryChange('PUT', path, { name }, 'Назву збережено.', key);
    }
    if (action === 'look') {
        if (productCategoryLookDraft?.key === key) { closeProductCategoryLook(key); return true; }
        productCategoryLookDraft = { key, icon: category.icon || null, color: category.color || null, group: '' };
        syncProductCategoryLookEditor();
        document.querySelector('#productCategoriesList .category-look-editor').scrollIntoView({ block: 'nearest' });
        return true;
    }
    if (action === 'look-cancel') { closeProductCategoryLook(key); return true; }
    if (action === 'look-save') {
        const { icon, color } = productCategoryLookDraft;
        const saved = await saveProductCategoryChange('PUT', path, { icon, color }, 'Вигляд збережено. Таймлайн покаже його після оновлення сторінки.', key, '[data-category-action="look"]');
        if (saved) closeProductCategoryLook(key);
        return saved;
    }
    if (action === 'toggle') {
        return saveProductCategoryChange('PUT', path, { isActive: !category.isActive },
            category.isActive ? 'Категорію вимкнено. Її продукти лишились у «Всі».' : 'Категорію увімкнено.', key);
    }
    if (action === 'up' || action === 'down') {
        const target = index + (action === 'up' ? -1 : 1);
        if (target < 0 || target >= categories.length) return false;
        const keys = categories.map(item => item.key);
        [keys[index], keys[target]] = [keys[target], keys[index]];
        return saveProductCategoryChange('PUT', '/order', { keys }, 'Порядок збережено.', key);
    }
    if (action === 'delete') {
        if (!await confirmModal(`Видалити порожню категорію «${category.name}»?`, { type: 'warning', okText: 'Видалити' })) return false;
        return saveProductCategoryChange('DELETE', path, null, 'Категорію видалено.');
    }
    return false;
}

async function addProductCategory() {
    const input = document.getElementById('productCategoryNewName');
    const name = input?.value.trim();
    if (!name) {
        setProductCategoryStatus('Введіть назву нової категорії.', true);
        input?.focus();
        return false;
    }
    const added = await saveProductCategoryChange('POST', '', { name }, `Категорію «${name}» додано.`);
    if (added) input.value = '';
    input?.focus();
    return added;
}

async function openProductCategoryManager(trigger = document.activeElement) {
    if (!canManageProducts()) return false;
    const modal = document.getElementById('productCategoriesModal');
    if (!modal) return false;
    productCategoryLookDraft = null;
    setProductCategoryStatus('');
    renderProductCategoryManager();
    if (typeof openModal === 'function') openModal(modal, trigger, { initialFocus: '#productCategoryNewName', onRequestClose: () => closeProductCategoryManager() });
    else modal.classList.remove('hidden');
    setProductCategoryStatus('Завантажуємо категорії…');
    const loaded = await loadProductCategories();
    renderProductCategoryManager();
    setProductCategoryStatus(loaded ? '' : 'Не вдалося завантажити категорії. Закрийте вікно й відкрийте ще раз.', !loaded);
    return loaded;
}

function closeProductCategoryManager() {
    if (productCategorySaving) return false;
    const modal = document.getElementById('productCategoriesModal');
    if (!modal) return true;
    if (typeof closeModal === 'function') closeModal(modal, { force: true });
    else modal.classList.add('hidden');
    return true;
}

// ==========================================
// SEARCH AND VISIBILITY
// ==========================================

function normalizeProductSearch(value) {
    return String(value || '').toLocaleLowerCase('uk-UA').replace(/[’ʼ`‘]/g, "'").replace(/\s+/g, ' ').trim();
}

function productMatchesSearch(product) {
    const query = normalizeProductSearch(productSearchQuery);
    if (!query) return true;
    const text = normalizeProductSearch([product.name, product.code, product.timelineCode, product.label, product.menuSection].filter(Boolean).join(' '));
    return query.split(' ').every(word => text.includes(word));
}

function clearProductSearch() {
    clearTimeout(productSearchTimer);
    productSearchQuery = '';
    const input = document.getElementById('productSearchInput');
    if (input) input.value = '';
}

function resetProductSearchFromEmptyState(allGroups = false) {
    if (allGroups) {
        currentCategory = 'all';
        activeMenuSection = 'all';
        if (activeProductTab === 'programs') syncProductsRouteState();
        renderCategoryTabs();
        renderMenuSectionFilter();
    } else clearProductSearch();
    renderProducts();
    document.getElementById('productSearchInput')?.focus({ preventScroll: true });
}

function renderProductSearchEmpty(groupName = '') {
    return `<div class="empty-state product-search-empty"><div class="empty-state-text">Нічого не знайдено за «${escapeHtml(productSearchQuery.trim())}»${groupName ? ` у «${escapeHtml(groupName)}»` : ''}</div>
        <div class="product-search-empty-actions">${groupName ? '<button type="button" class="btn-page-primary" onclick="resetProductSearchFromEmptyState(true)">Шукати всюди</button>' : ''}
        <button type="button" class="btn-page-secondary" onclick="resetProductSearchFromEmptyState()">Очистити пошук</button></div></div>`;
}

function updateProductSearchCount(count) {
    const status = document.getElementById('productSearchCount');
    if (status) status.textContent = productSearchQuery.trim() ? `Знайдено: ${count}` : '';
}

function updateProductToolbar() {
    const toolbar = document.getElementById('productToolbar');
    if (!toolbar) return;
    const park = isParkProductsContext();
    toolbar.hidden = park && activeProductTab === 'catalogs';
    const canManage = canManageProducts();
    const inactive = document.getElementById('productInactiveToggle');
    if (inactive) inactive.closest('label').hidden = !canManage;
    const categories = document.getElementById('productCategoriesBtn');
    if (categories) categories.hidden = !canManage || !park || activeProductTab !== 'programs';
}

function bindProductToolbar() {
    document.getElementById('productSearchInput')?.addEventListener('input', event => {
        clearTimeout(productSearchTimer);
        const value = event.target.value;
        productSearchTimer = setTimeout(() => {
            productSearchQuery = value;
            renderProducts();
        }, 150);
    });
    document.getElementById('productInactiveToggle')?.addEventListener('change', event => {
        showInactiveProducts = event.target.checked;
        void loadProducts();
    });
    document.getElementById('productCategoriesBtn')?.addEventListener('click', event => openProductCategoryManager(event.currentTarget));
    document.getElementById('productCategoriesCloseBtn')?.addEventListener('click', closeProductCategoryManager);
    document.getElementById('productCategoryAddForm')?.addEventListener('submit', event => {
        event.preventDefault();
        void addProductCategory();
    });
    const list = document.getElementById('productCategoriesList');
    list?.addEventListener('click', event => {
        const button = event.target.closest('[data-category-action]');
        if (button && !button.disabled) void handleProductCategoryAction(button);
    });
    list?.addEventListener('input', event => {
        const input = event.target.closest('.product-category-name');
        if (input) input.closest('li').querySelector('[data-category-action="rename"]').hidden = input.value.trim() === input.defaultValue;
    });
    list?.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || !event.target.matches('.product-category-name')) return;
        event.preventDefault();
        const button = event.target.closest('li').querySelector('[data-category-action="rename"]');
        if (!button.hidden) void handleProductCategoryAction(button);
    });
}

function renderCategoryTabs() {
    const container = document.getElementById('categoryTabs');
    if (!container) return;
    const cats = [
        { key: 'all', name: 'Всі', isActive: true },
        ...getProductCategories().filter(category => category.isActive || category.key === currentCategory)
    ];
    container.innerHTML = cats.map(c =>
        `<button type="button" class="category-tab${c.key === currentCategory ? ' active' : ''}" data-cat="${escapeHtml(c.key)}" aria-pressed="${c.key === currentCategory}">${escapeHtml(c.name)}</button>`
    ).join('');

    container.querySelectorAll('.category-tab').forEach(btn => {
        btn.addEventListener('click', () => {
            currentCategory = btn.dataset.cat;
            container.querySelectorAll('.category-tab').forEach(b => {
                b.classList.toggle('active', b === btn);
                b.setAttribute('aria-pressed', String(b === btn));
            });
            syncProductsRouteState();
            renderProducts();
        });
    });
}

// ==========================================
// PRODUCTS LIST
// ==========================================

function cancelBurgerMenuImageBlueprintLoad() {
    const request = burgerMenuImageBlueprintRequest;
    if (!request) return;
    burgerMenuImageBlueprintRequest = null;
    clearTimeout(request.timer);
    request.cancel();
    request.controller.abort();
    if (burgerMenuImageBlueprintLoads.get(request.businessContext) === request.state) {
        burgerMenuImageBlueprintLoads.set(request.businessContext, { status: 'idle' });
    }
}

function bindProductBlueprintLifecycle() {
    if (productBlueprintLifecycleBound) return;
    productBlueprintLifecycleBound = true;
    window.addEventListener('pagehide', () => {
        productsPageActive = false;
        productsLoadGeneration++;
        cancelBurgerMenuImageBlueprintLoad();
        stopKitchenMenuImageTracking();
    });
    document.addEventListener("visibilitychange", () => {
        if (document.hidden) stopKitchenMenuImageTracking();
        else if (productsPageActive && productsLoadState === 'ready') renderProducts();
    });
    window.addEventListener('pageshow', event => {
        productsPageActive = true;
        if (!event.persisted) return;
        if (productsLoadState === 'loading') void loadProducts();
        else {
            void loadBurgerMenuImageBlueprint();
            if (productsLoadState === 'ready') {
                resumePendingKitchenMenuImageJobs();
                document.querySelectorAll('.kitchen-menu-image-studio').forEach(panel => {
                    syncKitchenMenuImageGenerationUi(panel.dataset.menuImageKey);
                });
            }
        }
    });
}

async function loadBurgerMenuImageBlueprint() {
    if (!productsPageActive) return;
    cancelBurgerMenuImageBlueprintLoad();
    const businessContext = getProductApiBusinessContext();
    const context = activeBusinessContext;
    const generation = productsLoadGeneration;
    const state = { status: 'loading' };
    const request = { businessContext, state, controller: new AbortController() };
    burgerMenuImageBlueprintRequest = request;
    burgerMenuImageBlueprintLoads.set(businessContext, state);
    const deadline = new Promise(resolve => {
        request.cancel = () => resolve({ cancelled: true });
        request.timer = setTimeout(() => {
            resolve({ success: false, timedOut: true });
            request.controller.abort();
        }, BURGER_BLUEPRINT_TIMEOUT_MS);
    });
    syncBurgerMenuImageBlueprintUi(businessContext);
    try {
        const result = await Promise.race([
            Promise.resolve().then(() => request.controller.signal.aborted ? { cancelled: true } : apiGetBurgerMenuImageBlueprint({
                businessContext, signal: request.controller.signal
            })).catch(() => ({ success: false })),
            deadline
        ]);
        if (result?.cancelled || !productsPageActive
            || burgerMenuImageBlueprintRequest !== request
            || generation !== productsLoadGeneration || context !== activeBusinessContext
            || businessContext !== getProductApiBusinessContext()
            || burgerMenuImageBlueprintLoads.get(businessContext) !== state) return;
        if (result?.success) {
            burgerMenuImageBlueprints.set(businessContext, result.blueprint || null);
            burgerMenuImageBlueprintLoads.set(businessContext, { status: 'ready' });
        } else {
            burgerMenuImageBlueprintLoads.set(businessContext, { status: 'error', timedOut: Boolean(result?.timedOut) });
        }
        syncBurgerMenuImageBlueprintUi(businessContext);
    } finally {
        clearTimeout(request.timer);
        if (burgerMenuImageBlueprintRequest === request) burgerMenuImageBlueprintRequest = null;
    }
}

function retryBurgerMenuImageBlueprint(businessContext) {
    if (!productsPageActive || businessContext !== getProductApiBusinessContext()
        || burgerMenuImageBlueprintRequest?.businessContext === businessContext) return;
    void loadBurgerMenuImageBlueprint();
}

async function loadProducts() {
    bindProductBlueprintLifecycle();
    if (!productsPageActive) return;
    const generation = ++productsLoadGeneration;
    const context = activeBusinessContext;
    const businessContext = getProductApiBusinessContext();
    allProducts = [];
    productsLoadState = 'loading';
    renderProducts();
    void loadBurgerMenuImageBlueprint();
    try {
        const products = await apiGetProducts(!showInactiveProducts, { businessContext });
        if (!productsPageActive || generation !== productsLoadGeneration || context !== activeBusinessContext) return;
        if (!Array.isArray(products)) throw new Error('Products unavailable');
        allProducts = products;
        productsLoadState = 'ready';
        renderCategoryTabs();
        renderMenuSectionFilter();
        renderProducts();
    } catch (err) {
        if (!productsPageActive || generation !== productsLoadGeneration || context !== activeBusinessContext) return;
        productsLoadState = 'error';
        console.error('loadProducts error:', err);
        showNotification('Помилка завантаження продуктів', 'error');
        renderProducts();
    }
}

function renderProducts() {
    ensureKitchenRenderContext();
    updateProductToolbar();
    if (productsLoadState !== 'ready') {
        stopKitchenMenuImageTracking();
        const message = productsLoadState === 'loading'
            ? 'Завантаження продуктів…' : 'Не вдалося завантажити продукти. Оновіть сторінку, щоб повторити.';
        for (const id of ['productsGrid', 'kitchenGrid', 'maysternyaProductsGrid']) {
            const host = document.getElementById(id);
            if (host) host.innerHTML = `<div class="product-load-state" role="status">${message}</div>`;
        }
        return;
    }
    if (!isParkProductsContext()) {
        stopKitchenMenuImageTracking();
        renderMaysternyaProducts();
        syncProductReadOnlyUi();
        return;
    }
    const grid = document.getElementById('productsGrid');
    const kitchenGrid = document.getElementById('kitchenGrid');
    const canManage = canManageProducts();

    if (activeProductTab !== 'kitchen' || activeKitchenTab !== 'menu') {
        closeKitchenMenuViewers();
        document.querySelectorAll('.kitchen-menu-image-dialog[open]').forEach(closeKitchenMenuImageStudio);
    }
    if (grid && activeProductTab === 'programs') renderProgramProducts(grid, canManage);
    if (kitchenGrid && activeProductTab === 'kitchen') renderKitchenProducts(kitchenGrid, canManage);
    syncProductReadOnlyUi();
    resumePendingKitchenMenuImageJobs();
}

function renderMaysternyaProducts() {
    const grid = document.getElementById('maysternyaProductsGrid');
    if (!grid) return;
    const canManage = canManageProducts();
    const products = allProducts.filter(p => getProductDomain(p) === 'program' && productMatchesSearch(p));
    updateProductSearchCount(products.length);

    if (products.length === 0 && productSearchQuery.trim()) {
        grid.innerHTML = renderProductSearchEmpty();
        return;
    }
    if (products.length === 0) {
        const message = activeBusinessContext === 'maysternya_doli' ? 'Продукти Майстерні долі ще не додано' : 'Продукти ще не додано';
        grid.innerHTML = `<div class="empty-state"><div class="empty-state-text">${message}</div></div>`;
        return;
    }

    grid.innerHTML = products.map(p => {
        const productId = escapeJsString(p.id);
        return `
            <article class="maysternya-product-card${p.isActive === false ? ' inactive' : ''}" data-id="${escapeHtml(p.id)}">
                <h4>${escapeHtml(p.name)}</h4>
                <div class="maysternya-product-meta">
                    <span>${Number(p.duration || 0)} хв</span>
                    <span>${escapeHtml(p.code || p.category || (activeBusinessContext === 'maysternya_doli' ? 'consultation' : 'product'))}</span>
                    ${Number(p.price || 0) > 0 ? `<span>${formatPrice(p.price)}</span>` : ''}
                    ${p.isActive === false ? '<span>неактивна</span>' : ''}
                </div>
                ${p.description ? `<p class="program-desc">${escapeHtml(p.description)}</p>` : ''}
                ${canManage ? `
                    <div class="card-actions">
                        <button type="button" class="btn-page-secondary" onclick="openProductForm('${productId}')">✏️ Редагувати</button>
                        ${renderProductActivityButton(p)}
                    </div>
                ` : ''}
            </article>
        `;
    }).join('');
}

function renderProductActivityButton(product) {
    const productId = escapeJsString(product.id);
    return product.isActive === false
        ? `<button type="button" class="btn-page-secondary product-restore-btn" onclick="restoreProduct('${productId}')">Повернути</button>`
        : `<button type="button" class="btn-page-danger" onclick="deleteProduct('${productId}')">Деактивувати</button>`;
}

function getProductDomain(product = {}) {
    if (product.domain) return product.domain;
    if (['cake', 'menu'].includes(product.kitchenType || product.category)) return 'kitchen';
    return 'program';
}

function getKitchenType(product = {}) {
    if (product.kitchenType === 'menu' || product.kitchen_type === 'menu') return 'menu';
    if (product.kitchenType === 'cake' || product.kitchen_type === 'cake') return 'cake';
    if (product.category === 'menu') return 'menu';
    if (product.category === 'cake') return 'cake';
    return null;
}

function getProgramIconStatusMeta(product = {}) {
    const status = product.iconGenerationStatus || 'idle';
    if (status === 'pending') return { label: 'Генерується', tone: 'pending' };
    if (status === 'succeeded') return { label: 'Збережено', tone: 'success' };
    if (status === 'failed') return { label: 'Помилка', tone: 'failed' };
    return { label: product.iconUrl ? 'Збережено' : 'Не згенеровано', tone: product.iconUrl ? 'success' : 'idle' };
}

function renderProgramIconVisual(product = {}) {
    const iconUrl = product.iconUrl || product.icon_url;
    if (iconUrl) {
        return `
            <span class="program-icon program-icon-ai-thumb" title="AI-іконка збережена">
                <img src="${escapeHtml(iconUrl)}" alt="">
            </span>
        `;
    }
    return `<span class="program-icon">${escapeHtml(product.icon || '🎯')}</span>`;
}

function renderProgramIconPanel(product = {}, canManage = false) {
    if (getProductDomain(product) !== 'program' || !canManage) return '';
    const status = product.iconGenerationStatus || 'idle';
    const meta = getProgramIconStatusMeta(product);
    const productId = escapeJsString(product.id);
    const inFlight = productIconGenerationInFlight.has(product.id) || status === 'pending';
    const buttonLabel = status === 'failed'
        ? 'Повторити AI-іконку'
        : (product.iconUrl ? 'Перегенерувати AI-іконку' : 'Згенерувати AI-іконку');

    return `
        <div class="program-icon-ai-panel" data-icon-product-id="${escapeHtml(product.id)}">
            <div class="program-icon-ai-head">
                <span class="program-icon-status ${escapeHtml(meta.tone)}">${escapeHtml(meta.label)}</span>
            </div>
            ${status === 'failed' ? '<p class="program-icon-error">Не вдалося створити іконку. Спробуйте ще раз.</p>' : ''}
            <button type="button"
                class="btn-page-secondary program-icon-generate-btn"
                onclick="startProductIconGeneration('${productId}')"
                ${inFlight ? 'disabled aria-disabled="true"' : ''}>
                ${inFlight ? 'Генерується…' : escapeHtml(buttonLabel)}
            </button>
        </div>
    `;
}

function productMenuSafeImageUrl(value) {
    const url = String(value || '').trim();
    if (!url) return '';
    return /^(https?:|data:image\/|\/|uploads\/|images\/)/i.test(url) ? url : '';
}

function productMenuTitle(product = {}) {
    return String(product.name || product.label || product.code || product.id || '').trim();
}

function productMenuImageManifestUrl(product = {}) {
    const manifest = (typeof window !== 'undefined' && window.KITCHEN_MENU_IMAGES) ? window.KITCHEN_MENU_IMAGES : null;
    if (!manifest) return '';
    const basePath = String(manifest.basePath || '/images/kitchen-menu/').replace(/\/?$/, '/');
    const byId = manifest.byId || {};
    const byCode = manifest.byCode || {};
    const byName = manifest.byName || {};
    const nameKey = productMenuTitle(product).trim().toLowerCase();
    const manifestValue = byId[String(product.id || '')]
        || byCode[String(product.code || '').trim().toUpperCase()]
        || byCode[String(product.code || '').trim()]
        || byName[nameKey]
        || '';
    if (!manifestValue) return '';
    const directUrl = productMenuSafeImageUrl(manifestValue);
    if (directUrl) return directUrl;
    return productMenuSafeImageUrl(`${basePath}${String(manifestValue).replace(/^\/+/, '')}`);
}

function productMenuImageUrl(product = {}) {
    return productMenuSafeImageUrl(
        product.imageUrl
        || product.image_url
        || product.photoUrl
        || product.photo_url
        || product.coverUrl
        || product.cover_url
        || product.thumbnailUrl
        || product.thumbnail_url
        || product.iconUrl
        || product.icon_url
        || ''
    );
}

function productMenuEmoji(product = {}) {
    const icon = String(product.icon || product.emoji || '').trim();
    if (icon) return Array.from(icon).slice(0, 4).join('');
    const text = [
        productMenuTitle(product),
        product.menuSection,
        product.menu_section,
        product.category,
        product.kitchenType,
        product.kitchen_type
    ].filter(Boolean).join(' ').toLowerCase();
    if (/торт|cake|нутел|наполеон|прага|медовик|естерхаз|орео|чіз|чиз|йогурт|десерт/.test(text)) return '🎂';
    if (/піца|пиц|pizza/.test(text)) return '🍕';
    if (/бургер|burger/.test(text)) return '🍔';
    if (/картоп|фрі|fri|fries|діпи|гарнір|пюре/.test(text)) return '🍟';
    if (/салат|цезар|salad/.test(text)) return '🥗';
    if (/кава|американо|еспресо|капуч|лате|чай|coffee|tea/.test(text)) return '☕';
    if (/сік|сок|лимонад|молочн|коктейл|вода|напій|напої|juice|drink|cola/.test(text)) return '🥤';
    return getKitchenType(product) === 'cake' ? '🎂' : '🍽️';
}

function renderKitchenCardVisual(product = {}, { thumbnail = true } = {}) {
    const imageUrl = productMenuImageUrl(product);
    const title = productMenuTitle(product) || 'Позиція меню';
    const visual = `<div class="kitchen-product-media${imageUrl ? ' has-image' : ''}" data-photo-state="${imageUrl ? 'loading' : 'absent'}" data-photo-url="${escapeHtml(imageUrl)}" title="${escapeHtml(title)}">
        ${renderMenuPhotoImage(imageUrl, getKitchenType(product) === 'menu' ? title : '', { thumbnail })}
        <span aria-hidden="true">${escapeHtml(productMenuEmoji(product))}</span>
        <small class="menu-photo-state" data-photo-status role="status">${imageUrl ? 'Фото завантажується…' : 'Фото не задане'}</small>
    </div>`;
    return getKitchenType(product) === 'menu' && imageUrl
        ? renderKitchenMenuPhotoButton(imageUrl, title, visual) : visual;
}

function renderKitchenMenuPhotoButton(imageUrl, title, content) {
    return `<button type="button" class="kitchen-menu-photo-open" data-menu-photo-url="${escapeHtml(imageUrl)}" data-menu-photo-title="${escapeHtml(title)}" aria-label="Відкрити фото: ${escapeHtml(title)}" onclick="openKitchenMenuPhoto(this)">${content}</button>`;
}

function productMenuCardThumbnailUrl(imageUrl, width = 384) {
    try {
        const location = new URL(window.location.href);
        const source = new URL(imageUrl, location);
        if (source.origin !== location.origin || ![384, 768].includes(width)) return '';
        const match = /^\/uploads\/catalog-images\/items\/([^/]+)$/.exec(source.pathname);
        const filename = match ? decodeURIComponent(match[1]) : '';
        if (!/^[a-zA-Z0-9_.-]+\.(?:png|jpe?g|webp)$/.test(filename) || filename.includes('..')) return '';
        return `/uploads/catalog-images/cards/${width}/${encodeURIComponent(filename)}`;
    } catch { return ''; }
}

function renderMenuPhotoImage(imageUrl, title = '', { thumbnail = false } = {}) {
    if (!imageUrl) return '';
    const small = thumbnail ? productMenuCardThumbnailUrl(imageUrl, 384) : '';
    const large = small ? productMenuCardThumbnailUrl(imageUrl, 768) : '';
    const variants = small ? ` srcset="${escapeHtml(small)} 384w, ${escapeHtml(large)} 768w" sizes="(max-width: 600px) 50vw, 320px" data-original-photo-src="${escapeHtml(imageUrl)}"` : '';
    return `<img loading="lazy" decoding="async" src="${escapeHtml(small || imageUrl)}"${variants} alt="${escapeHtml(title)}" onload="productMenuCardHandleImageLoad(this)" onerror="productMenuCardHandleImageError(this)">`;
}

function productMenuCardHandleImageLoad(img) {
    const media = img?.closest?.('[data-photo-state]');
    if (!media || media.dataset.photoState === 'error' || !img.getAttribute('src')) return;
    media.dataset.photoState = 'ready';
    media.querySelector('[data-photo-status]').textContent = '';
}

function productMenuCardHandleImageError(img) {
    const media = img?.closest?.('[data-photo-state]');
    if (!img || !media) return;
    const original = img.dataset.originalPhotoSrc;
    if (original && img.dataset.originalPhotoRetried !== 'true') {
        img.dataset.originalPhotoRetried = 'true';
        media.dataset.photoState = 'loading';
        media.classList.remove('is-image-missing');
        media.querySelector('[data-photo-status]').textContent = 'Фото завантажується…';
        img.hidden = false;
        img.removeAttribute('srcset');
        img.src = original;
        return;
    }
    media.dataset.photoState = 'error';
    media.classList.add('is-image-missing');
    media.querySelector('[data-photo-status]').textContent = 'Фото не вдалося завантажити';
    img.hidden = true;
    img.removeAttribute('src');
}

if (typeof window !== 'undefined') {
    window.productMenuCardHandleImageError = productMenuCardHandleImageError;
    window.productMenuCardHandleImageLoad = productMenuCardHandleImageLoad;
}

function getMenuImageStudioDraft(product = {}) {
    const raw = product.aiCardDraft?.imageStudio || product.ai_card_draft?.imageStudio || {};
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function reviewedMenuImageIdentity(product) {
    const studio = getMenuImageStudioDraft(product);
    return Object.fromEntries(['imageUrl', 'status', 'preparedAt', 'generatedAt', 'operationId', 'taskId']
        .map(key => [key, studio[key] ?? null]));
}

function menuImageGenerationKey(businessContext, productId) {
    return JSON.stringify([getProductApiBusinessContext(businessContext), String(productId || '')]);
}

function menuImageGenerationMessage(state) {
    if (state?.feedback?.code === 'MENU_PAID_OUTCOME_REQUIRES_REVIEW') {
        return 'Результат попередньої генерації потребує перевірки. Не запускайте її повторно: провайдер міг списати кошти. Зверніться до адміністратора.';
    }
    if (state?.inFlight && state.feedback?.code?.startsWith('menu_image_tracking_')) return menuImageGenerationMessage({ feedback: state.feedback });
    if (state?.inFlight && state.provider === 'kie' && state.tracking === false) return 'Kie обробляє фото. Перевірка автоматично продовжиться, коли сторінка знову стане активною.';
    if (state?.inFlight) return state.provider === 'kie'
        ? 'Kie обробляє фото. Чекаємо на готову чернетку; поточне фото не змінюється.'
        : 'Генеруємо AI-чернетку. Поточне фото не змінюється.';
    if (!state?.feedback) return '';
    if (state.feedback.code === 'menu_image_tracking_timeout') return 'Не вдалося підтвердити результат за відведений час. Перевірте вже замовлену генерацію ще раз.';
    if (state.feedback.code === 'menu_image_tracking_unavailable') return 'Не вдалося перевірити стан після кількох спроб. Можна повторити перевірку без нової генерації.';
    if (state.feedback.code === 'menu_image_tracking_retrying') return 'Перевірка статусу затрималась. Повторюємо без запуску нової генерації.';
    if (state.feedback.code === 'menu_image_tracking_changed') return 'Завдання змінилося. Запізнілий результат не застосовано; перевірте актуальну генерацію ще раз.';

    const code = state.feedback.code;
    if (code === 'MENU_PAID_DRAFT_CHANGED') {
        return 'Чернетка змінилася під час підготовки. Генерацію не запущено. Оновіть сторінку та перевірте актуальне фото.';
    }
    if (['MENU_PAID_GUARD_DISABLED', 'MENU_PAID_GUARD_TRANSITION', 'MENU_PAID_LEGACY_BUSY', 'MENU_PAID_LEGACY_PENDING'].includes(code)) {
        return 'Генерацію тимчасово зупинено для безпеки попередніх операцій. Зверніться до адміністратора. Фото можна завантажити вручну.';
    }
    if (code === 'MENU_PAID_OPERATION_REQUIRES_REVIEW') {
        return 'Результат попередньої генерації потребує перевірки. Не запускайте її повторно: провайдер міг списати кошти. Зверніться до адміністратора або завантажте фото вручну.';
    }
    if (code === 'CRM_PROVIDER_BUSY') {
        return 'Зараз виконується інша AI-операція. Дочекайтеся її завершення та спробуйте вручну. Фото можна завантажити вручну.';
    }
    if (code === 'MENU_PAID_OPERATION_BUDGET_FULL') {
        return 'Зараз є незавершені генерації фото. Дочекайтеся їх результату або зверніться до адміністратора. Фото можна завантажити вручну.';
    }
    if (code === 'menu_image_generation_quota_exceeded') {
        return 'Квота, кредити або ліміт витрат AI вичерпані. Зверніться до адміністратора. Фото можна завантажити вручну.';
    }
    if (code === 'menu_image_generation_unavailable' || code === 'openai_not_configured') {
        return 'Генерація AI недоступна через доступ або налаштування провайдера. Повідомте адміністратора. Фото можна завантажити вручну.';
    }
    if (code === 'menu_image_reference_unavailable') {
        return 'Еталонне фото недоступне провайдеру через публічну адресу CRM. Повідомте адміністратора або завантажте фото вручну.';
    }
    const temporarilyUnavailable = code === 'menu_image_generation_temporarily_unavailable';
    if (code === 'menu_image_generation_rate_limited'
        || code === 'product_menu_image_generation_rate_limited'
        || temporarilyUnavailable) {
        const reason = temporarilyUnavailable
            ? 'Сервіс генерації тимчасово недоступний.'
            : 'Генерацію тимчасово обмежено.';
        if (state.cooldownUntil > Date.now()) {
            const retryAt = new Date(state.cooldownUntil).toLocaleString('uk-UA', {
                day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
            });
            return `${reason} Повторіть вручну після ${retryAt}.`;
        }
        return state.cooldownUntil
            ? 'Час очікування минув. Можете повторити генерацію вручну.'
            : `${reason} Спробуйте повторити вручну пізніше.`;
    }
    if (code === 'menu_image_upload_failed') {
        return 'Згенероване фото не вдалося зберегти. Повідомте адміністратора або завантажте фото вручну.';
    }
    if (code === 'menu_image_generation_provider_rejected') {
        return 'Провайдер відхилив генерацію. Причина не підтверджена. Повідомте адміністратора або завантажте фото вручну.';
    }
    if (code === 'menu_image_generation_failed' && state.feedback.providerTaskId) {
        const providerCode = state.feedback.providerCode ? ` Код Kie: ${state.feedback.providerCode}.` : '';
        return `Kie не завершив створення чернетки.${providerCode} ID завдання: ${state.feedback.providerTaskId}. Передайте ці дані адміністратору або завантажте фото вручну.`;
    }
    return 'Не вдалося створити AI-чернетку. Причина невідома. Повідомте адміністратора або завантажте фото вручну.';
}

function syncKitchenMenuImageGenerationUi(key) {
    const [, productId] = JSON.parse(key);
    const product = allProducts.find(item => String(item.id) === productId);
    const state = product ? menuImageGenerationDisplayState(product) : menuImageGenerationState.get(key);
    document.querySelectorAll('.kitchen-menu-image-studio').forEach(panel => {
        if (panel.dataset.menuImageKey !== key) return;
        const inFlight = Boolean(state?.inFlight);
        const cooldown = Boolean(state?.cooldownUntil > Date.now());
        const otherActionBusy = !inFlight && panel.getAttribute('aria-busy') === 'true';
        const button = panel.querySelector('[data-menu-image-action="generate"]');
        const status = panel.querySelector('[data-menu-image-generation-status]');
        const badge = panel.querySelector('.kitchen-menu-image-status');
        const uncertain = state?.feedback?.code === 'MENU_PAID_OUTCOME_REQUIRES_REVIEW';
        if (!otherActionBusy) panel.setAttribute('aria-busy', inFlight ? 'true' : 'false');
        if (button) {
            button.disabled = inFlight || cooldown || otherActionBusy;
            button.textContent = state?.feedback?.code === 'MENU_PAID_OUTCOME_REQUIRES_REVIEW'
                ? 'Потрібна перевірка' : inFlight ? 'Генеруємо чернетку...' : button.dataset.menuImageDefaultLabel;
        }
        if (status) {
            status.textContent = menuImageGenerationMessage(state);
            status.dataset.type = uncertain ? 'error' : inFlight ? 'loading' : (state?.feedback ? 'error' : '');
        }
        const track = panel.querySelector('[data-menu-image-action="track"]');
        if (track) {
            track.disabled = Boolean(state?.tracking);
            track.textContent = state?.tracking ? 'Перевіряємо завдання…' : 'Перевірити завдання ще раз';
        }
        if (badge && (inFlight || state?.feedback)) {
            badge.textContent = uncertain ? 'Потрібна перевірка' : inFlight ? 'Генерується' : 'Помилка';
            badge.classList.toggle('generating', inFlight && !uncertain);
            badge.classList.toggle('failed', !inFlight || uncertain);
        }
    });
}

function clearMenuImageGenerationFeedback(businessContext, productId) {
    const key = menuImageGenerationKey(businessContext, productId);
    const state = menuImageGenerationState.get(key);
    if (!state || state.inFlight) return;
    if (state.cooldownTimer) clearTimeout(state.cooldownTimer);
    menuImageGenerationState.delete(key);
}

function rememberKitchenMenuImageGenerator(productId, select) {
    const key = menuImageGenerationKey(getProductApiBusinessContext(), productId);
    if (MENU_IMAGE_GENERATOR_OPTIONS.some(option => option.value === select?.value)) {
        menuImageGeneratorSelection.set(key, select.value);
    }
}

function menuImageOptionHtml(options = [], selected = '') {
    return options.map(option => `<option value="${escapeHtml(option.value)}"${option.value === selected ? ' selected' : ''}>${escapeHtml(option.label)}</option>`).join('');
}

function menuImageDraftStatusLabel(status = '') {
    const normalized = String(status || '').trim().toLowerCase();
    const labels = {
        draft: 'Чернетка',
        generating: 'Генерується',
        ready: 'Готово до перегляду',
        failed: 'Помилка',
        approved: 'Підтверджено',
        rejected: 'Відхилено',
        applied: 'Застосовано'
    };
    return labels[normalized] || 'Чернетка';
}

function menuImageDraftStatusClass(status = '') {
    const normalized = String(status || '').trim().toLowerCase();
    return ['generating', 'ready', 'failed', 'approved', 'rejected', 'applied'].includes(normalized)
        ? ` ${normalized}`
        : '';
}

function renderKitchenMenuImagePreview(label, imageUrl, meta, emptyText, productTitle = '') {
    const safeUrl = productMenuSafeImageUrl(imageUrl);
    const title = productTitle ? `${label}: ${productTitle}` : label;
    const frame = `<div class="kitchen-menu-image-frame" data-photo-state="${safeUrl ? 'loading' : 'absent'}" data-photo-url="${escapeHtml(safeUrl)}">
        ${renderMenuPhotoImage(safeUrl, title)}<span data-photo-status role="status">${escapeHtml(safeUrl ? 'Фото завантажується…' : (emptyText || 'Фото не задане'))}</span>
    </div>`;
    return `<div class="kitchen-menu-image-preview${safeUrl ? ' has-image' : ''}">
        <div class="kitchen-menu-image-preview-head"><strong>${escapeHtml(label)}</strong>${meta ? `<span>${escapeHtml(meta)}</span>` : ''}</div>
        ${safeUrl ? renderKitchenMenuPhotoButton(safeUrl, title, frame) : frame}</div>`;
}


function buildKitchenMenuImagePrompt(product = {}, settings = {}) {
    const allergens = getProductAllergenLabels(product).join(', ');
    const lines = [
        `Menu item: ${productMenuTitle(product) || 'Untitled menu item'}`,
        product.code ? `CRM code: ${product.code}` : '',
        product.menuSection ? `Menu section: ${product.menuSection}` : '',
        product.weightValue ? `Weight/output: ${product.weightValue}` : '',
        product.servingUnit ? `Serving unit: ${product.servingUnit}` : '',
        Number(product.price || 0) > 0 ? `Price in CRM: ${Number(product.price || 0)} UAH` : '',
        product.shortDescription ? `Short description: ${product.shortDescription}` : '',
        product.description ? `Description: ${product.description}` : '',
        product.ingredients ? `Ingredients: ${product.ingredients}` : '',
        allergens ? `Known allergens to avoid hiding visually: ${allergens}` : '',
        product.techCard ? `Kitchen tech notes: ${product.techCard}` : '',
        `Image size: ${settings.size || '1536x1024'}`,
        `Style preset: ${settings.style || 'catalog'}`,
        'Create an appetizing product catalog photo for a Ukrainian children entertainment center CRM.',
        'Show the real dish clearly, clean composition, no text, no logo, no watermark, no hands, no people.',
        'Keep it useful for a menu card: bright food, readable silhouette, natural colors, not overly dark.'
    ];
    return lines.filter(Boolean).join('\n');
}

const BURGER_IMAGE_BLUEPRINT_DEFAULT = 'Однакові тарілка, ракурс, масштаб бургера, світло й кадрування для всієї лінійки. Поруч порція картоплі фрі та кетчуп в окремій маленькій соусниці. Начинку змінювати тільки за складом конкретного товару.';

function isBurgerKitchenProduct(product = {}) {
    return /бургер|burger/i.test([productMenuTitle(product), product.menuSection, product.menu_section]
        .filter(Boolean).join(' '));
}

function burgerMenuImageBlueprintUi(businessContext) {
    const blueprint = burgerMenuImageBlueprints.get(businessContext);
    const state = burgerMenuImageBlueprintLoads.get(businessContext);
    const status = state?.status || (burgerMenuImageBlueprints.has(businessContext) ? 'ready' : 'idle');
    const messages = {
        idle: 'Еталон ще не завантажено.',
        loading: 'Завантажуємо еталон. Каталог уже доступний.',
        error: state?.timedOut
            ? 'Еталон не відповів вчасно. Можна повторити завантаження.'
            : 'Не вдалося завантажити еталон. Можна повторити завантаження.',
        ready: blueprint ? 'Еталон завантажено.' : 'Спільний еталон ще не задано.'
    };
    return {
        blueprint, status, message: messages[status],
        summary: 'Еталон для всіх бургерів цього бізнесу' + (blueprint ? ' · задано' : ' · не задано'),
        instructions: blueprint?.instructions || BURGER_IMAGE_BLUEPRINT_DEFAULT
    };
}

function syncBurgerMenuImageBlueprintUi(businessContext) {
    if (businessContext !== getProductApiBusinessContext()) return;
    const ui = burgerMenuImageBlueprintUi(businessContext);
    document.querySelectorAll('.kitchen-menu-image-blueprint[data-burger-blueprint-context]').forEach(panel => {
        if (panel.dataset.burgerBlueprintContext !== businessContext) return;
        panel.querySelector('summary').textContent = ui.summary;
        const status = panel.querySelector('[data-burger-blueprint-load-status]');
        status.textContent = ui.message;
        panel.setAttribute('aria-busy', String(ui.status === 'loading'));
        const retry = panel.querySelector('[data-burger-blueprint-retry]');
        retry.hidden = ui.status !== 'error' && ui.status !== 'idle';
        retry.disabled = ui.status === 'loading';
        const preview = panel.querySelector('[data-burger-blueprint-preview]');
        const imageUrl = ui.blueprint?.imageUrl || '';
        if (preview.dataset.imageUrl !== imageUrl) {
            preview.dataset.imageUrl = imageUrl;
            preview.innerHTML = imageUrl
                ? renderKitchenMenuImagePreview('Спільний еталон', imageUrl, 'для лінійки бургерів', 'Еталон недоступний') : '';
        }
        const instructions = panel.querySelector('[data-burger-blueprint-instructions]');
        if (instructions.dataset.edited !== 'true' && instructions.value === instructions.dataset.initialValue) {
            instructions.value = ui.instructions;
            instructions.dataset.initialValue = ui.instructions;
        }
    });
}

function renderBurgerMenuImageBlueprint(product, businessContext, draft) {
    if (!isBurgerKitchenProduct(product)) return '';
    const ui = burgerMenuImageBlueprintUi(businessContext);
    const blueprint = ui.blueprint;
    const draftSource = ['ready', 'approved', 'applied'].includes(draft.status)
        && /^\/uploads\/catalog-images\/items\//.test(draft.imageUrl || '');
    const currentSource = /^\/uploads\/catalog-images\/items\//.test(product.iconUrl || product.icon_url || '');
    const selectedSource = draftSource ? 'draft' : 'current';
    return `
        <details class="kitchen-menu-image-blueprint" data-burger-blueprint-context="${escapeHtml(businessContext)}" aria-busy="${ui.status === 'loading' ? 'true' : 'false'}">
            <summary>${ui.summary}</summary>
            <p data-burger-blueprint-load-status role="status" aria-live="polite">${ui.message}</p>
            <button type="button" class="btn-page-secondary" data-burger-blueprint-retry onclick="retryBurgerMenuImageBlueprint('${escapeJsString(businessContext)}')"${ui.status === 'error' || ui.status === 'idle' ? '' : ' hidden'}>Повторити завантаження еталона</button>
            <div data-burger-blueprint-preview data-image-url="${escapeHtml(blueprint?.imageUrl || '')}">${blueprint?.imageUrl ? renderKitchenMenuImagePreview('Спільний еталон', blueprint.imageUrl, 'для лінійки бургерів', 'Еталон недоступний') : ''}</div>
            <p>Виберіть вдале фото з цієї картки. Наступні генерації бургерів використають його як зразок тарілки, масштабу й ракурсу.</p>
            <label><span>Фото-еталон</span>
                <select data-burger-blueprint-source>
                    <option value="draft"${selectedSource === 'draft' ? ' selected' : ''}${draftSource ? '' : ' disabled'}>Готова чернетка цієї картки</option>
                    <option value="current"${selectedSource === 'current' ? ' selected' : ''}${currentSource ? '' : ' disabled'}>Поточне фото цієї картки</option>
                </select>
            </label>
            <label><span>Правила подачі для всієї лінійки</span>
                <textarea data-burger-blueprint-instructions data-initial-value="${escapeHtml(ui.instructions)}" oninput="this.dataset.edited='true'" maxlength="1000" rows="3">${escapeHtml(ui.instructions)}</textarea>
            </label>
            <button type="button" class="btn-page-secondary" onclick="saveBurgerMenuImageBlueprint('${escapeJsString(product.id)}', this)"${draftSource || currentSource ? '' : ' disabled'}>Зберегти еталон</button>
            <p data-burger-blueprint-status role="status" aria-live="polite"></p>
        </details>
    `;
}

function renderKitchenMenuAiActions(product = {}, canManage = false) {
    if (!canManage || getKitchenType(product) !== 'menu') return '';
    return `
        <div class="kitchen-menu-ai-actions" aria-label="AI дії для страви">
            <button type="button" class="kitchen-menu-ai-action" onclick="openMenuAiReviewWizard({ initialStep: 'nameDescription', feedback: menuAiFeedbackForMode('details') })">AI: опис</button>
            <button type="button" class="kitchen-menu-ai-action" onclick="openMenuAiReviewWizard({ initialStep: 'nameDescription', feedback: menuAiFeedbackForMode('promo') })">AI: промо</button>
            <button type="button" class="kitchen-menu-ai-action kitchen-menu-ai-action--allergens" onclick="openMenuAiReviewWizard({ initialStep: 'allergens', feedback: menuAiFeedbackForMode('allergens') })">AI: алергени</button>
            <button type="button" class="kitchen-menu-ai-action kitchen-menu-ai-action--pairings" onclick="openMenuAiReviewWizard({ initialStep: 'priceCost', feedback: menuAiFeedbackForMode('pairings') })">AI: комбо</button>
        </div>
    `;
}

function renderKitchenMenuImageStudio(product = {}, canManage = false) {
    if (!canManage || getKitchenType(product) !== 'menu') return '';
    const draft = getMenuImageStudioDraft(product);
    const businessContext = getProductApiBusinessContext(product.businessContext || product.business_context || activeBusinessContext);
    const generationKey = menuImageGenerationKey(businessContext, product.id);
    const generationState = menuImageGenerationDisplayState(product);
    const generationBusy = Boolean(generationState?.inFlight);
    const generationCoolingDown = Boolean(generationState?.cooldownUntil > Date.now());
    const draftGenerator = draft.provider === 'kie' && draft.model
        ? `kie/${draft.model}` : (draft.status === 'generating' && draft.provider === 'openai'
            ? 'openai' : 'kie/nano-banana-2');
    const generator = menuImageGeneratorSelection.get(generationKey) || draftGenerator;
    const size = MENU_IMAGE_SIZE_OPTIONS.some(item => item.value === draft.size) ? draft.size : '1536x1024';
    const style = MENU_IMAGE_STYLE_OPTIONS.some(item => item.value === draft.style) ? draft.style : 'catalog';
    const productId = escapeJsString(product.id);
    const appliedImage = product.iconUrl || product.icon_url || '';
    const currentImage = appliedImage || productMenuImageUrl(product);
    const draftStatus = String(draft.status || (draft.imageUrl ? 'ready' : 'draft')).trim().toLowerCase();
    const displayState = !generationBusy && !generationState?.feedback
        && draftStatus === 'failed' && draft.provider === 'kie'
        ? { feedback: { code: 'menu_image_generation_failed',
            providerCode: draft.providerCode, providerTaskId: draft.taskId } }
        : generationState;
    const uncertain = displayState?.feedback?.code === 'MENU_PAID_OUTCOME_REQUIRES_REVIEW';
    const status = generationBusy && !uncertain ? 'generating' : (displayState?.feedback ? 'failed' : draftStatus);
    const hasDraft = Boolean(draft.imageUrl || draft.prompt || draft.error || draft.generatedAt || draft.preparedAt);
    const hasDraftImage = Boolean(draft.imageUrl);
    const statusLabel = uncertain ? 'Потрібна перевірка' : menuImageDraftStatusLabel(status);
    const statusClass = menuImageDraftStatusClass(status);
    const canApply = hasDraftImage && ['ready', 'approved'].includes(draftStatus);
    const canReject = hasDraft && !['generating', 'rejected', 'applied'].includes(draftStatus);
    const sourceLabel = appliedImage
        ? 'Поточне фото застосовано в продукті'
        : (currentImage ? 'Поточне фото задане в продукті' : 'Поточне фото ще не задане');
    const appliedMeta = appliedImage ? 'iconUrl' : (currentImage ? 'URL продукту' : '');
    const draftMeta = hasDraftImage
        ? `${draft.provider || 'openai'} · ${draft.size || size} · ${draft.generatedAt || ''}`
        : (status === 'failed' ? 'AI-чернетку не створено' : 'AI-чернетку ще не створено');
    const generateLabel = hasDraft ? 'Перегенерувати чернетку' : 'Згенерувати чернетку';
    return `
        <div class="kitchen-menu-image-studio" data-menu-image-product="${escapeHtml(product.id)}" data-menu-image-key="${escapeHtml(generationKey)}" aria-busy="${generationBusy ? 'true' : 'false'}">
            <div class="kitchen-menu-image-head">
                <div>
                    <strong>Фото меню</strong>
                    <span>${escapeHtml(productMenuTitle(product))} · ${sourceLabel}</span>
                </div>
                <span class="kitchen-menu-image-status${statusClass}">${statusLabel}</span>
                <button type="button" class="kitchen-menu-image-close" aria-label="Закрити редактор фото меню" onclick="closeKitchenMenuImageStudio(this)">×</button>
            </div>
            <div class="kitchen-menu-image-previews">
                ${renderKitchenMenuImagePreview('Поточне фото', currentImage, appliedMeta, 'Немає поточного фото', productMenuTitle(product))}
                ${renderKitchenMenuImagePreview('AI draft', draft.imageUrl || '', draftMeta, status === 'failed' ? 'Генерація завершилася помилкою' : (status === 'generating' ? 'Генерація триває; фото ще немає' : 'Фото чернетки не задане'), productMenuTitle(product))}
            </div>
            <div class="kitchen-menu-image-tracking">${kitchenMenuImageTrackingButton(product)}</div>
            ${renderBurgerMenuImageBlueprint(product, businessContext, draft)}
            <div class="kitchen-menu-image-controls">
                <label>
                    <span>Генератор</span>
                    <select data-menu-image-generator onchange="rememberKitchenMenuImageGenerator('${productId}', this)"${generationBusy ? ' disabled' : ''}>${menuImageOptionHtml(MENU_IMAGE_GENERATOR_OPTIONS, generator)}</select>
                </label>
                <label>
                    <span>Розмір</span>
                    <select data-menu-image-size${generationBusy ? ' disabled' : ''}>${menuImageOptionHtml(MENU_IMAGE_SIZE_OPTIONS, size)}</select>
                </label>
                <label>
                    <span>Стиль</span>
                    <select data-menu-image-style${generationBusy ? ' disabled' : ''}>${menuImageOptionHtml(MENU_IMAGE_STYLE_OPTIONS, style)}</select>
                </label>
                <div class="kitchen-menu-image-actions">
                    <button type="button" class="btn-page-secondary kitchen-menu-image-generate-btn" data-menu-image-action="generate" data-menu-image-default-label="${generateLabel}" onclick="generateKitchenMenuImage('${productId}', this)"${generationBusy || generationCoolingDown ? ' disabled' : ''}>
                        ${generationState?.feedback?.code === 'MENU_PAID_OUTCOME_REQUIRES_REVIEW' ? 'Потрібна перевірка' : generationBusy ? 'Генеруємо чернетку...' : generateLabel}
                    </button>
                    <button type="button" class="btn-page-primary" data-menu-image-action="apply" onclick="applyKitchenMenuImageDraft('${productId}', this)"${canApply && !generationBusy ? '' : ' disabled'}>
                        Застосувати
                    </button>
                    <button type="button" class="btn-page-secondary" data-menu-image-action="reject" onclick="rejectKitchenMenuImageDraft('${productId}', this)"${canReject && !generationBusy ? '' : ' disabled'}>
                        Відхилити
                    </button>
                </div>
                <p class="kitchen-menu-image-generation-status" data-menu-image-generation-status data-type="${uncertain ? 'error' : generationBusy ? 'loading' : (displayState?.feedback ? 'error' : '')}" role="status" aria-live="polite" aria-atomic="true">${escapeHtml(menuImageGenerationMessage(displayState))}</p>
            </div>
            <div class="kitchen-menu-image-manual">
                <strong>Додати власне фото як чернетку</strong>
                <button type="button" class="btn-page-secondary" data-menu-image-action="inspect-paid-operation" onclick="inspectKitchenMenuPaidOperation('${productId}', this)">Перевірити попередню генерацію</button>
                <p data-menu-image-operation-status role="status" aria-live="polite"></p>
                <button type="button" class="btn-page-secondary" data-menu-image-action="show-recovered" onclick="showRecoveredMenuImages('${productId}', this)" hidden>Показати збережені результати</button>
                <div class="kitchen-menu-recovered" data-menu-image-recovered aria-live="polite"></div>
                <p>AI-результат зберігається автоматично. Файл збережеться після вибору, URL — після виходу з поля або Enter. Чинне фото зміниться тільки після «Застосувати».</p>
                <label>
                    <span>Файл</span>
                    <input type="file" accept="image/png,image/jpeg,image/webp" data-menu-image-file onchange="createKitchenMenuExternalDraft('${productId}', this, 'file')"${generationBusy ? ' disabled' : ''}>
                </label>
                <label>
                    <span>URL фото</span>
                    <input type="url" inputmode="url" placeholder="https://..." data-menu-image-url onchange="createKitchenMenuExternalDraft('${productId}', this, 'url')" onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur()}"${generationBusy ? ' disabled' : ''}>
                </label>
                <button type="button" class="btn-page-secondary" data-menu-image-action="external-draft" onclick="createKitchenMenuExternalDraft('${productId}', this)" hidden>Повторити збереження</button>
                <p class="kitchen-menu-image-manual-status" data-menu-image-manual-status aria-live="polite"></p>
            </div>
            ${hasDraft ? `
                <p class="kitchen-menu-image-meta">
                    ${escapeHtml(draft.error ? 'AI-чернетку не створено' : (draft.generatedAt ? `Згенеровано: ${draft.generatedAt}` : 'Чернетка підготовлена'))}
                </p>
            ` : ''}
            ${draft.prompt ? `
                <details class="kitchen-menu-image-prompt">
                    <summary>Промпт для фото</summary>
                    <textarea readonly>${escapeHtml(draft.prompt)}</textarea>
                </details>
            ` : ''}
        </div>
    `;
}

function menuAiFeedbackForMode(mode = '') {
    const map = {
        details: 'Сфокусуйся на короткому описі для операторської картки меню. Збережи факти з розділу, ваги, складу й техкарти.',
        promo: 'Сфокусуйся на promoDescription: теплий продажний опис без вигаданих властивостей, медичних тверджень або непідтвердженого складу.',
        allergens: 'Сфокусуйся на перевірці алергенів по складу, техкарті й складських рядках. Якщо даних бракує, покажи що треба підтвердити.',
        pairings: 'Сфокусуйся на комбінаціях, upsell і priceVariantNote для замовлення. Не змінюй реальну ціну без підтвердження оператора.'
    };
    return map[mode] || '';
}

function setKitchenMenuImageStudioBusy(panel, busy) {
    if (!panel) return;
    panel.setAttribute('aria-busy', busy ? 'true' : 'false');
    panel.querySelectorAll('button, select, input, textarea').forEach(control => {
        if (control.hasAttribute('data-menu-image-close') || control.hasAttribute('data-menu-photo-url')
            || ['inspect-paid-operation', 'check-paid-status', 'show-recovered', 'recover-paid'].includes(control.dataset.menuImageAction)) return;
        if (busy) {
            if (control.dataset.menuImageWasDisabled === undefined) control.dataset.menuImageWasDisabled = control.disabled ? '1' : '0';
            control.disabled = true;
        } else if (control.dataset.menuImageWasDisabled !== undefined) {
            control.disabled = control.dataset.menuImageWasDisabled === '1';
            delete control.dataset.menuImageWasDisabled;
        }
    });
}

function setKitchenMenuImageManualStatus(panel, message = '', type = '') {
    const status = panel?.querySelector?.('[data-menu-image-manual-status]');
    if (!status) return;
    status.textContent = message || '';
    status.dataset.type = type || '';
}

async function saveBurgerMenuImageBlueprint(productId, trigger = null) {
    if (!guardProductWrite('зберігати еталон фото меню')) return;
    const product = allProducts.find(item => String(item.id) === String(productId));
    const panel = trigger?.closest?.('.kitchen-menu-image-studio');
    if (!product || !panel || panel.getAttribute('aria-busy') === 'true') return;
    const businessContext = getProductApiBusinessContext(product.businessContext || product.business_context);
    const source = panel.querySelector('[data-burger-blueprint-source]')?.value;
    const instructions = panel.querySelector('[data-burger-blueprint-instructions]')?.value?.trim();
    const status = panel.querySelector('[data-burger-blueprint-status]');
    if (!source || !instructions) {
        if (status) status.textContent = 'Оберіть фото та додайте правила подачі.';
        return;
    }
    setKitchenMenuImageStudioBusy(panel, true);
    if (status) status.textContent = 'Зберігаємо еталон...';
    try {
        const result = await apiSaveBurgerMenuImageBlueprint({
            businessContext, productId, source, instructions
        });
        if (!result?.success) throw new Error(result?.error || 'Не вдалося зберегти еталон');
        burgerMenuImageBlueprints.set(businessContext, result.blueprint);
        burgerMenuImageBlueprintLoads.set(businessContext, { status: 'ready' });
        showNotification('Еталон бургерів збережено для цього бізнесу', 'success');
        syncBurgerMenuImageBlueprintUi(businessContext);
        if (status) status.textContent = 'Еталон збережено.';
    } catch (err) {
        if (status) status.textContent = err.message || 'Не вдалося зберегти еталон';
    } finally {
        if (panel.isConnected) setKitchenMenuImageStudioBusy(panel, false);
    }
}

function readMenuImageFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Не вдалося прочитати файл зображення'));
        reader.readAsDataURL(file);
    });
}

const pendingMenuFiles = new Map();

async function menuFileReceipt(key, file) {
    // Keep only the operation key and a digest across reloads, never the file or prompt.
    const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        byte => byte.toString(16).padStart(2, '0')).join('');
    const identity = [key, window.AppState?.currentUser?.id, file.name, await digest(await file.arrayBuffer())];
    const slot = 'menu-file:' + await digest(new TextEncoder().encode(JSON.stringify(identity)));
    let entry = pendingMenuFiles.get(slot);
    try { entry ||= JSON.parse(sessionStorage.getItem(slot)); } catch (_) {}
    if (!(entry?.expires > Date.now())) entry = { key: crypto.randomUUID(), expires: Date.now() + 86400000 };
    pendingMenuFiles.set(slot, entry);
    try { sessionStorage.setItem(slot, JSON.stringify(entry)); } catch (_) {}
    return {
        key: entry.key,
        clear() {
            pendingMenuFiles.delete(slot);
            try { sessionStorage.removeItem(slot); } catch (_) {}
        }
    };
}

async function createKitchenMenuExternalDraft(productId, trigger = null, source = '') {
    if (!guardProductWrite('зберегти ручний draft фото меню')) return;
    const businessContext = getProductApiBusinessContext();
    const key = menuImageGenerationKey(businessContext, productId);
    if (menuImageGenerationState.get(key)?.inFlight || menuImageManualDraftInFlight.has(key)) return;
    const product = allProducts.find(item => String(item.id || '') === String(productId || ''));
    if (!product || getKitchenType(product) !== 'menu') {
        showNotification('Image studio доступний тільки для меню-позицій', 'error');
        return;
    }

    const panel = trigger?.closest?.('.kitchen-menu-image-studio');
    if (!panel || panel.getAttribute('aria-busy') === 'true') return;
    const fileInput = panel?.querySelector?.('[data-menu-image-file]');
    const urlInput = panel?.querySelector?.('[data-menu-image-url]');
    if (source === 'file' && fileInput?.files?.length) urlInput.value = '';
    if (source === 'url' && String(urlInput?.value || '').trim()) fileInput.value = '';
    const file = fileInput?.files?.[0] || null;
    const imageUrl = String(urlInput?.value || '').trim();
    const size = panel?.querySelector?.('[data-menu-image-size]')?.value || '1536x1024';
    const style = panel?.querySelector?.('[data-menu-image-style]')?.value || 'catalog';
    const retry = panel.querySelector('[data-menu-image-action="external-draft"]');
    if (retry) retry.hidden = true;
    if ((source === 'file' || source === 'url') && !file && !imageUrl) {
        setKitchenMenuImageManualStatus(panel);
        return;
    }

    if (file && imageUrl) {
        const message = 'Оберіть або файл, або URL, не обидва одразу';
        setKitchenMenuImageManualStatus(panel, message, 'error');
        showNotification(message, 'error');
        return;
    }
    if (!file && !imageUrl) {
        const message = 'Додайте файл або вставте URL фото';
        setKitchenMenuImageManualStatus(panel, message, 'error');
        showNotification(message, 'error');
        return;
    }
    if (file) {
        if (!MENU_IMAGE_MANUAL_ALLOWED_TYPES.has(String(file.type || '').toLowerCase())) {
            const message = 'Підтримуються PNG, JPG або WebP';
            setKitchenMenuImageManualStatus(panel, message, 'error');
            showNotification(message, 'error');
            return;
        }
        if (!file.size) {
            const message = 'Файл порожній. Оберіть інше фото.';
            setKitchenMenuImageManualStatus(panel, message, 'error');
            showNotification(message, 'error');
            return;
        }
        if (file.size > MENU_IMAGE_MANUAL_MAX_FILE_BYTES) {
            const message = 'Файл завеликий. Максимум 12 МіБ';
            setKitchenMenuImageManualStatus(panel, message, 'error');
            showNotification(message, 'error');
            return;
        }
    }
    if (imageUrl && !/^https?:\/\//i.test(imageUrl)) {
        const message = 'URL має починатися з http:// або https://';
        setKitchenMenuImageManualStatus(panel, message, 'error');
        showNotification(message, 'error');
        return;
    }

    menuImageManualDraftInFlight.add(key);
    setKitchenMenuImageStudioBusy(panel, true);
    setKitchenMenuImageManualStatus(panel, 'Зберігаємо чернетку...', 'saving');

    try {
        if (typeof apiCreateProductMenuExternalDraft !== 'function') {
            throw new Error('Menu image external draft API is not available');
        }
        let receipt;
        const payload = {
            businessContext,
            prompt: buildKitchenMenuImagePrompt(product, { size, style }),
            provider: 'manual',
            model: file ? 'browser-file-upload' : 'pasted-image-url',
            size,
            style,
            source: 'manual'
        };
        if (file) {
            receipt = await menuFileReceipt(key, file);
            if (!panel.isConnected || businessContext !== getProductApiBusinessContext()
                || panel.dataset.menuImageProduct !== String(productId)) return;
            payload.file = file;
            payload.uploadKey = receipt.key;
        } else {
            payload.imageUrl = imageUrl;
        }

        const result = await apiCreateProductMenuExternalDraft(productId, payload);
        if (!result?.success) {
            if (result?.code === 'MENU_IMAGE_DRAFT_CHANGED') {
                receipt?.clear();
                if (result.product && String(result.product.id) === String(productId)
                    && businessContext === getProductApiBusinessContext()
                    && getProductApiBusinessContext(result.product.businessContext || result.product.business_context || businessContext) === businessContext) {
                    updateProductInState(result.product);
                    refreshProductCard(productId, businessContext);
                }
                if (fileInput) fileInput.value = '';
                if (urlInput) urlInput.value = '';
            }
            throw Object.assign(new Error(result?.error || 'Не вдалося зберегти manual draft фото меню'), { code: result?.code });
        }
        receipt?.clear();
        clearMenuImageGenerationFeedback(businessContext, productId);
        if (result.product && businessContext === getProductApiBusinessContext()) updateProductInState(result.product);
        if (fileInput) fileInput.value = '';
        if (urlInput) urlInput.value = '';
        setKitchenMenuImageManualStatus(panel, 'Чернетку збережено.', 'success');
        showNotification('Фото збережено як чернетку. Перевірте й застосуйте його вручну', 'success');
        refreshProductCard(productId, businessContext);
    } catch (err) {
        const message = err.message || 'Не вдалося зберегти manual draft фото меню';
        setKitchenMenuImageManualStatus(panel, message, 'error');
        if (err.code === 'MENU_IMAGE_DRAFT_CHANGED') {
            panel.querySelector('[data-menu-image-manual-status]')?.scrollIntoView?.({ block: 'nearest' });
        }
        if (retry) retry.hidden = err.code === 'MENU_IMAGE_DRAFT_CHANGED';
        showNotification(message, 'error');
    } finally {
        menuImageManualDraftInFlight.delete(key);
        if (panel.isConnected) {
            setKitchenMenuImageStudioBusy(panel, false);
            syncKitchenMenuImageGenerationUi(key);
        }
    }
}

function scheduleKitchenMenuImageCooldown(key, state) {
    if (state.cooldownTimer) clearTimeout(state.cooldownTimer);
    const delay = state.cooldownUntil - Date.now();
    if (delay <= 0) return;
    state.cooldownTimer = setTimeout(() => {
        state.cooldownTimer = null;
        if (menuImageGenerationState.get(key) === state) syncKitchenMenuImageGenerationUi(key);
    }, delay + 10);
}

function kitchenMenuImageJobIdentity(product) {
    const draft = getMenuImageStudioDraft(product);
    return JSON.stringify([draft.preparedAt || '', draft.taskId || '']);
}

function isKitchenMenuImageCardActive(productId, businessContext) {
    if (!productsPageActive || document.hidden || businessContext !== getProductApiBusinessContext()
        || activeProductTab !== 'kitchen' || activeKitchenTab !== 'menu' || !canManageProducts()) return false;
    const grid = document.getElementById('kitchenGrid');
    const card = [...(grid?.querySelectorAll('.kitchen-product-card') || [])]
        .find(item => item.dataset.id === String(productId));
    return Boolean(card?.isConnected && grid.contains(card));
}

function cancelKitchenMenuImageTracking(state) {
    state.tracking = false;
    state.pollRevision = (state.pollRevision || 0) + 1;
    for (const name of ['pollTimer', 'pollTimeoutTimer', 'cooldownTimer']) {
        if (state[name]) clearTimeout(state[name]);
        state[name] = null;
    }
    state.pollCancel?.();
    state.pollCancel = null;
    state.pollController?.abort();
    state.pollController = null;
}

function stopKitchenMenuImageTracking() {
    for (const state of menuImageGenerationState.values()) cancelKitchenMenuImageTracking(state);
}

function menuImageGenerationDisplayState(product) {
    const key = menuImageGenerationKey(getProductApiBusinessContext(), product.id);
    const state = menuImageGenerationState.get(key);
    const draft = getMenuImageStudioDraft(product);
    if (state?.feedback?.code === 'MENU_PAID_OUTCOME_REQUIRES_REVIEW') return { ...state, inFlight: true };
    if (draft.status === 'generating' && draft.outcomeUncertain === true) {
        return { ...state, inFlight: true, feedback: { code: 'MENU_PAID_OUTCOME_REQUIRES_REVIEW' } };
    }
    if (state?.inFlight || state?.feedback) return state;
    if (draft.status === 'generating') return { inFlight: true, provider: draft.provider, tracking: false };
    if (draft.status === 'failed') return { feedback: { code: 'menu_image_generation_failed',
        providerCode: draft.providerCode, providerTaskId: draft.taskId } };
    return state;
}

function kitchenMenuImageTrackingButton(product) {
    const draft = getMenuImageStudioDraft(product);
    const state = menuImageGenerationState.get(menuImageGenerationKey(getProductApiBusinessContext(), product.id));
    if (draft.status === 'generating' && draft.provider === 'openai' && draft.operationId) {
        return `<button type="button" class="btn-page-secondary" data-menu-image-action="check-paid-status" onclick="checkKitchenMenuImagePaidStatus('${escapeJsString(product.id)}')">Перевірити стан</button>
            <p>Це перевіряє стан без нової генерації.</p>`;
    }
    if (draft.status !== 'generating' || draft.provider !== 'kie' || !state?.autoResumeBlocked) return '';
    return `<button type="button" class="btn-page-secondary" data-menu-image-action="track" onclick="resumeKitchenMenuImageTracking('${escapeJsString(product.id)}', this)">Перевірити завдання ще раз</button>
        <p>Це перевірить уже замовлену генерацію без нової оплати.</p>`;
}

async function inspectKitchenMenuPaidOperation(productId, trigger) {
    const businessContext = getProductApiBusinessContext();
    if (!guardProductWrite('перевіряти попередню генерацію фото')) return;
    const panel = trigger?.closest?.('.kitchen-menu-image-studio');
    const output = panel?.querySelector?.('[data-menu-image-operation-status]');
    if (!output || typeof apiGetProductMenuImageOperation !== 'function') return;
    trigger.disabled = true;
    try {
        const result = await apiGetProductMenuImageOperation(productId, { businessContext });
        if (!panel.isConnected || businessContext !== getProductApiBusinessContext()) return;
        if (!result?.success) { output.textContent = 'Не вдалося перевірити стан. Нову генерацію не запущено.'; return; }
        const showRecovered = panel.querySelector('[data-menu-image-action="show-recovered"]');
        if (showRecovered) showRecovered.hidden = result.recoveryEnabled !== true;
        if (!result.operation) { output.textContent = 'Незавершених захищених генерацій для цієї страви не знайдено.'; return; }
        const task = result.operation.taskId ? ` ID завдання: ${result.operation.taskId}.` : '';
        output.textContent = `Є незавершена генерація (${result.operation.provider}).${task} Не запускайте нову без перевірки; зверніться до адміністратора.`;
        const current = allProducts.find(item => String(item.id) === String(productId));
        if (result.recoveryEnabled === true && result.operation.provider === 'kie' && result.operation.taskId
            && getMenuImageStudioDraft(current).operationId !== result.operation.operationId) {
            const recover = document.createElement('button');
            recover.type = 'button'; recover.className = 'btn-page-secondary';
            recover.dataset.menuImageAction = 'recover-paid';
            recover.textContent = 'Перевірити збережене завдання';
            recover.addEventListener('click', () => recoverDetachedMenuImageUi(productId, result.operation.operationId, recover));
            output.append(' ', recover);
        }
        if (typeof getUserRole === 'function' && getUserRole() === 'creator' && !result.operation.taskId
            && ['reserved', 'unknown'].includes(result.operation.status)) {
            const review = document.createElement('button');
            review.type = 'button'; review.className = 'btn-page-secondary';
            review.dataset.menuImageAction = 'review-paid-operation';
            review.textContent = 'Зафіксувати звірку';
            review.addEventListener('click', () => reconcileKitchenMenuPaidOperation(productId, result.operation.operationId, review));
            output.append(' ', review);
        }
    } catch {
        if (panel.isConnected && businessContext === getProductApiBusinessContext()) {
            output.textContent = 'Не вдалося перевірити стан. Нову генерацію не запущено.';
        }
    } finally { if (trigger.isConnected) trigger.disabled = false; }
}

async function recoverDetachedMenuImageUi(productId, operationId, trigger) {
    const context = getProductApiBusinessContext();
    if (!guardProductWrite('перевіряти завдання фото') || typeof apiChangeRecoveredMenuImage !== 'function') return;
    const panel = trigger?.closest?.('.kitchen-menu-image-studio');
    const output = panel?.querySelector('[data-menu-image-operation-status]');
    if (!output) return;
    trigger.disabled = true;
    try {
        const result = await apiChangeRecoveredMenuImage(productId, operationId, 'recover', { businessContext: context });
        if (!panel.isConnected || context !== getProductApiBusinessContext()) return;
        if (!result?.success) {
            output.textContent = 'Не вдалося перевірити завдання. Нову генерацію не запущено; зверніться до адміністратора.';
        } else if (result.status === 'provider_pending') {
            output.textContent = 'Завдання ще виконується. Можна перевірити пізніше без нової генерації.';
        } else if (result.status === 'failed') {
            output.textContent = 'Провайдер підтвердив помилку завдання. Нова генерація не запускалася.';
        } else {
            output.textContent = 'Результат збережено окремо. Перегляньте його перед вибором.';
            await showRecoveredMenuImages(productId, panel.querySelector('[data-menu-image-action="show-recovered"]'));
        }
    } catch { if (panel.isConnected) output.textContent = 'Стан завдання невідомий. Нова генерація не запускалася.'; }
    finally { if (trigger.isConnected) trigger.disabled = false; }
}

async function showRecoveredMenuImages(productId, trigger) {
    const context = getProductApiBusinessContext();
    if (!guardProductWrite('переглядати результати фото') || typeof apiGetRecoveredMenuImages !== 'function') return;
    const panel = trigger?.closest?.('.kitchen-menu-image-studio');
    const output = panel?.querySelector('[data-menu-image-recovered]');
    if (!output) return;
    trigger.disabled = true;
    try {
        const result = await apiGetRecoveredMenuImages(productId, { businessContext: context });
        if (!panel.isConnected || context !== getProductApiBusinessContext()) return;
        output.replaceChildren();
        if (!result?.success) { output.textContent = 'Збережені результати зараз недоступні.'; return; }
        if (!result.results?.length) { output.textContent = 'Збережених окремо результатів немає.'; return; }
        for (const item of result.results) {
            const url = productMenuSafeImageUrl(item.studio?.imageUrl);
            if (!url || !item.operationId) continue;
            const card = document.createElement('div'); card.className = 'kitchen-menu-recovered-card';
            const image = document.createElement('img'); image.src = url; image.alt = 'Збережений результат генерації';
            const choose = document.createElement('button'); choose.type = 'button'; choose.className = 'btn-page-secondary';
            choose.dataset.menuImageAction = 'use-recovered'; choose.textContent = 'Обрати як чернетку';
            choose.addEventListener('click', async () => {
                if (typeof confirmModal !== 'function' || choose.disabled) return;
                choose.disabled = true;
                const confirmed = await confirmModal('Замінити поточну чернетку цим результатом? Чинне фото страви не зміниться, доки ви окремо не натиснете «Застосувати».',
                    { type: 'warning', okText: 'Обрати чернетку', cancelText: 'Скасувати', container: panel.closest('dialog[open]') || document.body });
                if (!confirmed || context !== getProductApiBusinessContext()) { choose.disabled = false; return; }
                const chosen = await apiChangeRecoveredMenuImage(productId, item.operationId, 'use-recovered',
                    { businessContext: context, draftRevision: result.draftRevision, confirmed: true });
                if (!panel.isConnected || context !== getProductApiBusinessContext()) return;
                if (!chosen?.success || !chosen.product) {
                    output.textContent = 'Чернетка змінилася або є незавершене завдання. Перевірте стан і відкрийте результати знову.';
                    return;
                }
                updateProductInState(chosen.product); clearMenuImageGenerationFeedback(context, productId);
                refreshProductCard(productId, context);
                showNotification('Результат обрано як чернетку. Перевірте її перед застосуванням.', 'success');
            });
            card.append(image, choose); output.append(card);
        }
        output.querySelector('[data-menu-image-action="use-recovered"]')?.scrollIntoView?.({ block: 'nearest' });
    } catch { if (panel.isConnected) output.textContent = 'Не вдалося завантажити результати.'; }
    finally { if (trigger.isConnected) trigger.disabled = false; }
}

async function reconcileKitchenMenuPaidOperation(productId, operationId, trigger) {
    const businessContext = getProductApiBusinessContext();
    if (!guardProductWrite('звірити генерацію фото меню') || typeof apiReconcileProductMenuImageOperation !== 'function') return;
    if (typeof promptModal !== 'function' || typeof confirmModal !== 'function') {
        showNotification('Діалог звірки недоступний. Нову генерацію не запущено.', 'error');
        return;
    }
    const container = trigger?.closest?.('dialog[open]') || document.body;
    const note = await promptModal('Опишіть, як перевірили операцію у провайдера (щонайменше 20 символів). Не вказуйте ключі чи паролі.',
        { okText: 'Продовжити', cancelText: 'Скасувати', container });
    if (!note || note.trim().length < 20) return;
    if (!await confirmModal('Підтверджуєте, що перевірили операцію у провайдера і розумієте: кошти могли бути списані? Це лише фіксує звірку; нову генерацію не буде запущено.',
        { type: 'warning', okText: 'Підтвердити звірку', cancelText: 'Скасувати', container })) return;
    const result = await apiReconcileProductMenuImageOperation(productId, { businessContext, operationId,
        reviewNote: note.trim(), providerReviewed: true, acceptsPossibleCharge: true });
    if (businessContext !== getProductApiBusinessContext()) return;
    if (!result?.success) {
        showNotification('Не вдалося зафіксувати звірку. Перевірте доступ і стан операції; нову генерацію не запущено.', 'error');
        return;
    }
    if (result.product && String(result.product.id) === String(productId)) updateProductInState(result.product);
    clearMenuImageGenerationFeedback(businessContext, productId);
    refreshProductCard(productId, businessContext);
    showNotification('Звірку записано. Нову генерацію не запущено.', 'success');
}

async function checkKitchenMenuImagePaidStatus(productId) {
    const businessContext = getProductApiBusinessContext();
    if (!guardProductWrite('перевіряти стан фото меню')) return;
    const product = allProducts.find(item => String(item.id) === String(productId));
    const identity = getMenuImageStudioDraft(product).operationId;
    if (!identity) return;
    const result = await apiGetProductMenuImageStatus(productId, { businessContext });
    const current = allProducts.find(item => String(item.id) === String(productId));
    if (businessContext !== getProductApiBusinessContext() || getMenuImageStudioDraft(current).operationId !== identity) return;
    if (result?.success && result.product && String(result.product.id) === String(productId)
        && getProductApiBusinessContext(result.product.businessContext || result.product.business_context || businessContext) === businessContext
        && getMenuImageStudioDraft(result.product).operationId === identity) {
        updateProductInState(result.product);
        menuImageGenerationState.delete(menuImageGenerationKey(businessContext, productId));
        refreshProductCard(productId, businessContext);
    } else showNotification('Не вдалося перевірити стан. Повторну генерацію не запущено.', 'error');
}

async function resumeKitchenMenuImageTracking(productId) {
    const businessContext = getProductApiBusinessContext();
    if (!guardProductWrite('відстежувати вже замовлене фото меню')
        || !isKitchenMenuImageCardActive(productId, businessContext)) return;
    startKitchenMenuImageTracking(productId, businessContext);
}

function startKitchenMenuImageTracking(productId, businessContext) {
    const product = allProducts.find(item => String(item.id) === String(productId));
    const draft = getMenuImageStudioDraft(product);
    if (draft.status !== 'generating' || draft.provider !== 'kie') return;
    const key = menuImageGenerationKey(businessContext, productId);
    let state = menuImageGenerationState.get(key);
    if (state?.tracking || state?.polling) return;
    if (state) cancelKitchenMenuImageTracking(state);
    state = { inFlight: true, provider: 'kie', tracking: true, jobIdentity: kitchenMenuImageJobIdentity(product),
        loadGeneration: productsLoadGeneration, pollStartedAt: Date.now() };
    menuImageGenerationState.set(key, state);
    refreshProductCard(productId, businessContext);
    scheduleKitchenMenuImageStatusPoll(productId, businessContext, state, 0);
}

function scheduleKitchenMenuImageStatusPoll(productId, businessContext, state, delay = 3000) {
    const key = menuImageGenerationKey(businessContext, productId);
    const current = () => {
        const product = allProducts.find(item => String(item.id) === String(productId));
        return menuImageGenerationState.get(key) === state && state.inFlight && state.tracking
            && state.loadGeneration === productsLoadGeneration && product
            && state.jobIdentity === kitchenMenuImageJobIdentity(product)
            && isKitchenMenuImageCardActive(productId, businessContext);
    };
    if (!current()) { cancelKitchenMenuImageTracking(state); return; }
    bindProductBlueprintLifecycle();
    if (state.pollTimer || state.polling) return;
    state.pollStartedAt = state.pollStartedAt ?? Date.now();
    if (Date.now() - state.pollStartedAt >= 16 * 60 * 1000) {
        cancelKitchenMenuImageTracking(state);
        state.autoResumeBlocked = true;
        state.feedback = { code: 'menu_image_tracking_timeout' };
        refreshProductCard(productId, businessContext);
        return;
    }
    state.pollTimer = setTimeout(async () => {
        state.pollTimer = null;
        if (!current()) { cancelKitchenMenuImageTracking(state); return; }
        const revision = state.pollRevision || 0;
        state.polling = true;
        state.pollController = new AbortController();
        let result;
        try {
            const bounded = new Promise(resolve => {
                state.pollCancel = () => resolve({ cancelled: true });
                state.pollTimeoutTimer = setTimeout(() => {
                    state.pollController?.abort();
                    resolve({ timedOut: true });
                }, 15000);
            });
            result = await Promise.race([apiGetProductMenuImageStatus(productId, {
                businessContext, signal: state.pollController.signal
            }), bounded]);
        } catch { result = { success: false }; }
        finally {
            state.polling = false;
            clearTimeout(state.pollTimeoutTimer);
            state.pollTimeoutTimer = null;
            state.pollCancel = null;
            state.pollController = null;
        }
        if (!current() || revision !== (state.pollRevision || 0) || result?.cancelled) {
            cancelKitchenMenuImageTracking(state);
            return;
        }
        if (result?.timedOut || !result || (result.success === false && result.status !== 'failed')) {
            state.pollFailures = (state.pollFailures || 0) + 1;
            if (state.pollFailures <= 2) {
                state.feedback = { code: 'menu_image_tracking_retrying' };
                refreshProductCard(productId, businessContext);
                scheduleKitchenMenuImageStatusPoll(productId, businessContext, state, 4000 * state.pollFailures);
                return;
            }
            cancelKitchenMenuImageTracking(state);
            state.autoResumeBlocked = true;
            state.feedback = { code: 'menu_image_tracking_unavailable' };
            refreshProductCard(productId, businessContext);
            return;
        }
        state.pollFailures = 0;
        state.feedback = null;
        // Terminal responses clear taskId; preparedAt still identifies the originating job.
        const incoming = result.product && getMenuImageStudioDraft(result.product);
        const expected = allProducts.find(item => String(item.id) === String(productId));
        const expectedDraft = getMenuImageStudioDraft(expected);
        if (result.product && (String(result.product.id) !== String(productId)
            || getProductApiBusinessContext(result.product.businessContext || result.product.business_context || businessContext) !== businessContext
            || (incoming.preparedAt || '') !== (expectedDraft.preparedAt || '')
            || (incoming.taskId && incoming.taskId !== expectedDraft.taskId))) {
            cancelKitchenMenuImageTracking(state);
            state.feedback = { code: 'menu_image_tracking_changed' };
            state.autoResumeBlocked = true;
            refreshProductCard(productId, businessContext);
            return;
        }
        if (result.product) updateProductInState(result.product);
        if (result.status === 'ready' || result.status === 'failed') {
            cancelKitchenMenuImageTracking(state);
            state.inFlight = false;
            if (result.status === 'ready') {
                menuImageGenerationState.delete(key);
                showNotification('Фото згенеровано й автоматично збережено як чернетку. Поточне фото не змінено.', 'success');
            }
            else state.feedback = { code: result.code || 'menu_image_generation_failed',
                providerCode: result.providerCode || null, providerTaskId: result.providerTaskId || null };
            refreshProductCard(productId, businessContext);
            return;
        }
        if (result.status !== 'generating') {
            cancelKitchenMenuImageTracking(state);
            state.inFlight = false;
            menuImageGenerationState.delete(key);
            refreshProductCard(productId, businessContext);
            return;
        }
        refreshProductCard(productId, businessContext);
        scheduleKitchenMenuImageStatusPoll(productId, businessContext, state, 4000);
    }, delay);
}

function resumePendingKitchenMenuImageJobs() {
    for (const [key, state] of menuImageGenerationState) {
        const [businessContext, productId] = JSON.parse(key);
        const product = allProducts.find(item => String(item.id) === productId);
        if (businessContext !== getProductApiBusinessContext() || state.loadGeneration !== productsLoadGeneration
            || (state.jobIdentity && (!product || state.jobIdentity !== kitchenMenuImageJobIdentity(product)))) {
            cancelKitchenMenuImageTracking(state);
            menuImageGenerationState.delete(key);
            continue;
        }
        if (!isKitchenMenuImageCardActive(productId, businessContext)
            || state.loadGeneration !== productsLoadGeneration
            || (state.jobIdentity && (!product || state.jobIdentity !== kitchenMenuImageJobIdentity(product)))) {
            cancelKitchenMenuImageTracking(state);
        } else {
            if (state.cooldownUntil > Date.now() && !state.cooldownTimer) scheduleKitchenMenuImageCooldown(key, state);
            syncKitchenMenuImageGenerationUi(key);
        }
    }
    if (!canManageProducts()) return;
    for (const product of allProducts) {
        const draft = getMenuImageStudioDraft(product);
        if (draft.status !== 'generating' || draft.provider !== 'kie') continue;
        const businessContext = getProductApiBusinessContext(product.businessContext || product.business_context);
        const key = menuImageGenerationKey(businessContext, product.id);
        const state = menuImageGenerationState.get(key);
        if (state?.tracking || state?.polling || state?.autoResumeBlocked
            || !isKitchenMenuImageCardActive(product.id, businessContext)) continue;
        startKitchenMenuImageTracking(product.id, businessContext);
    }
}

async function generateKitchenMenuImage(productId, trigger = null) {
    if (!guardProductWrite('генерувати фото меню')) return;
    const businessContext = getProductApiBusinessContext();
    const key = menuImageGenerationKey(businessContext, productId);
    const previousState = menuImageGenerationState.get(key);
    const state = {};
    if (previousState?.inFlight || previousState?.cooldownUntil > Date.now()) return;
    const product = allProducts.find(item => String(item.id || '') === String(productId || ''));
    if (!product || getKitchenType(product) !== 'menu') {
        showNotification('Image studio доступний тільки для меню-позицій', 'error');
        return;
    }
    if (getMenuImageStudioDraft(product).status === 'generating') return;
    if (previousState) cancelKitchenMenuImageTracking(previousState);
    state.loadGeneration = productsLoadGeneration;
    state.tracking = true;
    const panel = trigger?.closest?.('.kitchen-menu-image-studio');
    const size = panel?.querySelector?.('[data-menu-image-size]')?.value || '1536x1024';
    const style = panel?.querySelector?.('[data-menu-image-style]')?.value || 'catalog';
    const generator = panel?.querySelector?.('[data-menu-image-generator]')?.value || 'kie/nano-banana-2';
    menuImageGeneratorSelection.set(key, generator);
    if (state.cooldownTimer) clearTimeout(state.cooldownTimer);
    state.inFlight = true;
    state.feedback = null;
    state.cooldownUntil = 0;
    state.cooldownTimer = null;
    state.provider = generator.startsWith('kie/') ? 'kie' : 'openai';
    menuImageGenerationState.set(key, state);
    if (panel) setKitchenMenuImageStudioBusy(panel, true);
    syncKitchenMenuImageGenerationUi(key);
    let notificationType = 'error';
    let pending = false;
    try {
        if (typeof apiGenerateProductMenuImage !== 'function') {
            throw new Error('Menu image generation API is not available');
        }
        const result = await apiGenerateProductMenuImage(productId, {
            businessContext,
            size,
            style,
            generator
        });
        if (menuImageGenerationState.get(key) !== state || businessContext !== getProductApiBusinessContext()
            || state.loadGeneration !== productsLoadGeneration || !productsPageActive) return;
        if (result?.product) updateProductInState(result.product);
        if (result?.success && result.status === 'generating') {
            pending = true;
            state.provider = 'kie';
            state.jobIdentity = kitchenMenuImageJobIdentity(allProducts.find(item => String(item.id) === String(productId)));
        } else if (result?.success) {
            notificationType = 'success';
            menuImageGenerationState.delete(key);
        } else {
            const seconds = Number.isInteger(result?.retryAfterSeconds)
                && result.retryAfterSeconds > 0 && result.retryAfterSeconds <= 86400
                ? result.retryAfterSeconds : 0;
            state.feedback = { code: result?.code || null };
            state.cooldownUntil = result?.retryable === true && seconds ? Date.now() + seconds * 1000 : 0;
        }
    } catch (err) {
        state.feedback = { code: null };
        state.cooldownUntil = 0;
    } finally {
        state.inFlight = pending;
        if (menuImageGenerationState.get(key) !== state && notificationType !== 'success') return;
        if (state.loadGeneration !== productsLoadGeneration || !productsPageActive || businessContext !== getProductApiBusinessContext()) return;
        if (isKitchenMenuImageCardActive(productId, businessContext)) {
            if (state.feedback && state.cooldownUntil) scheduleKitchenMenuImageCooldown(key, state);
            refreshProductCard(productId, businessContext);
            if (pending) scheduleKitchenMenuImageStatusPoll(productId, businessContext, state);
            else showNotification(notificationType === 'success'
                ? 'AI-чернетка фото меню готова до перегляду. Поточне фото не змінено.'
                : menuImageGenerationMessage(state), notificationType);
        }
    }
}

async function applyKitchenMenuImageDraft(productId, trigger = null) {
    if (!guardProductWrite('застосувати фото меню')) return;
    const businessContext = getProductApiBusinessContext();
    if (menuImageGenerationState.get(menuImageGenerationKey(businessContext, productId))?.inFlight) return;
    const product = allProducts.find(item => String(item.id || '') === String(productId || ''));
    if (!product || getKitchenType(product) !== 'menu') {
        showNotification('Image studio доступний тільки для меню-позицій', 'error');
        return;
    }
    const panel = trigger?.closest?.('.kitchen-menu-image-studio');
    const originalText = trigger?.textContent || '';
    if (trigger) {
        setKitchenMenuImageStudioBusy(panel, true);
        trigger.textContent = 'Застосовується...';
    }
    try {
        if (typeof apiApplyProductMenuImage !== 'function') {
            throw new Error('Menu image apply API is not available');
        }
        const result = await apiApplyProductMenuImage(productId, {
            businessContext, reviewedDraft: reviewedMenuImageIdentity(product)
        });
        if (!result?.success) throw new Error(result?.error || 'Не вдалося застосувати фото меню');
        clearMenuImageGenerationFeedback(businessContext, productId);
        if (result.product && businessContext === getProductApiBusinessContext()) updateProductInState(result.product);
        showNotification('Фото меню застосовано до продукту', 'success');
        refreshProductCard(productId, businessContext);
    } catch (err) {
        showNotification(err.message || 'Не вдалося застосувати фото меню', 'error');
    } finally {
        if (trigger?.isConnected) {
            setKitchenMenuImageStudioBusy(panel, false);
            trigger.textContent = originalText;
            syncKitchenMenuImageGenerationUi(menuImageGenerationKey(businessContext, productId));
        }
    }
}

async function rejectKitchenMenuImageDraft(productId, trigger = null) {
    if (!guardProductWrite('відхилити фото меню')) return;
    const businessContext = getProductApiBusinessContext();
    if (menuImageGenerationState.get(menuImageGenerationKey(businessContext, productId))?.inFlight) return;
    const product = allProducts.find(item => String(item.id || '') === String(productId || ''));
    if (!product || getKitchenType(product) !== 'menu') {
        showNotification('Image studio доступний тільки для меню-позицій', 'error');
        return;
    }
    const panel = trigger?.closest?.('.kitchen-menu-image-studio');
    const originalText = trigger?.textContent || '';
    if (trigger) {
        setKitchenMenuImageStudioBusy(panel, true);
        trigger.textContent = 'Відхиляється...';
    }
    try {
        if (typeof apiRejectProductMenuImage !== 'function') {
            throw new Error('Menu image reject API is not available');
        }
        const result = await apiRejectProductMenuImage(productId, {
            businessContext, reviewedDraft: reviewedMenuImageIdentity(product)
        });
        if (!result?.success) throw new Error(result?.error || 'Не вдалося відхилити фото меню');
        clearMenuImageGenerationFeedback(businessContext, productId);
        if (result.product && businessContext === getProductApiBusinessContext()) updateProductInState(result.product);
        showNotification('AI draft фото меню відхилено. Поточне фото не змінено', 'success');
        refreshProductCard(productId, businessContext);
    } catch (err) {
        showNotification(err.message || 'Не вдалося відхилити фото меню', 'error');
    } finally {
        if (trigger?.isConnected) {
            setKitchenMenuImageStudioBusy(panel, false);
            trigger.textContent = originalText;
            syncKitchenMenuImageGenerationUi(menuImageGenerationKey(businessContext, productId));
        }
    }
}

async function saveKitchenMenuImageDraft(productId, trigger = null) {
    return generateKitchenMenuImage(productId, trigger);
}

function renderProgramProducts(grid, canManage) {
    let filtered = allProducts.filter(p => getProductDomain(p) === 'program');
    if (currentCategory !== 'all') {
        filtered = filtered.filter(p => p.category === currentCategory);
    }
    filtered = filtered.filter(productMatchesSearch);
    updateProductSearchCount(filtered.length);
    if (filtered.length === 0 && productSearchQuery.trim()) {
        grid.innerHTML = renderProductSearchEmpty(currentCategory === 'all' ? ''
            : getProductCategories().find(category => category.key === currentCategory)?.name || currentCategory);
        return;
    }

    if (filtered.length === 0) {
        grid.innerHTML = '<div class="empty-state"><img src="images/branding/slide5-dashboard.png" alt="" class="empty-state-img"><div class="empty-state-text">Немає продуктів у цій категорії</div></div>';
        return;
    }

    grid.innerHTML = filtered.map(p => {
        const productId = escapeJsString(p.id);
        return `
            <div class="card program-card${p.isActive === false ? ' inactive' : ''}" data-id="${escapeHtml(p.id)}">
                <div class="product-line">
                    <div>
                        <strong class="card-title">${escapeHtml(p.name)}</strong>
                        ${p.isActive === false ? '<span class="badge badge-normal">неактивна</span>' : ''}
                        <div class="card-meta">
                            <span>${escapeHtml(p.code)}</span>
                            <span>${Number(p.duration || 0)} хв</span>
                            <span>${Number(p.hosts || 0)} вед.</span>
                            ${p.ageRange ? `<span>${escapeHtml(p.ageRange)}</span>` : ''}
                            ${p.kidsCapacity ? `<span>${escapeHtml(p.kidsCapacity)} діт</span>` : ''}
                            ${canManage && ['failed', 'pending'].includes(p.iconGenerationStatus)
                                ? `<span class="product-alert">AI · ${getProgramIconStatusMeta(p).label}</span>` : ''}
                        </div>
                    </div>
                    <span class="program-price">${renderProductPrice(p)}</span>
                </div>
                ${renderProductDetails(p)}
                <details class="product-tools">
                    <summary>${canManage ? 'Дії' : 'Документ'}</summary>
                    ${renderProgramIconPanel(p, canManage)}
                    ${renderDocumentPanel(p, canManage)}
                    ${canManage ? `
                        <div class="card-actions">
                            <button type="button" class="btn-page-secondary" onclick="openProductForm('${productId}')">✏️ Редагувати</button>
                            ${renderProductActivityButton(p)}
                        </div>
                    ` : ''}
                </details>
            </div>
        `;
    }).join('');
}

function getMenuCompleteness(product = {}) {
    const section = normalizeMenuSection(product.menuSection);
    const isMenu = getKitchenType(product) === 'menu';
    const isDrinkOrAddon = /напої|напiї|коктейл|чай|кава|додатки|соус|топінг|топiнг/i.test(section);
    const missing = [];
    if (!product.name) missing.push('назва');
    if (isMenu && !section) missing.push('розділ');
    if (!(Number(product.price || 0) > 0) && !product.priceVariantNote) missing.push('ціна');
    if (!product.shortDescription && !product.description) missing.push('короткий опис');
    if (!product.weightValue && !product.servingUnit) missing.push('вага/обʼєм');
    if (!product.ingredients && !isDrinkOrAddon) missing.push('склад');
    if (!getProductAllergenLabels(product).length && !isDrinkOrAddon) missing.push('алергени');
    return {
        status: missing.length === 0 ? 'complete' : 'partial',
        missing
    };
}

function renderMenuCompletenessBadge(product) {
    if (getKitchenType(product) !== 'menu') return '';
    const completeness = getMenuCompleteness(product);
    const label = completeness.status === 'complete'
        ? 'Заповнено'
        : `Бракує ${completeness.missing.length}`;
    const title = completeness.missing.length ? `Бракує: ${completeness.missing.join(', ')}` : 'Критичні поля заповнені';
    return `<span class="menu-completeness-badge ${completeness.status}" title="${escapeHtml(title)}">${escapeHtml(label)}</span>`;
}

function renderKitchenPrice(product) {
    return renderProductPrice(product, true);
}

function renderProductPrice(product, kitchen = false) {
    const hasPrice = product.price !== null && product.price !== undefined && product.price !== ''
        && Number.isFinite(Number(product.price));
    if (!hasPrice) return product.priceVariantNote ? 'Варіанти' : 'Ціну не вказано';
    // Preserve the existing variant-price label for zero-valued variants.
    if (Number(product.price) === 0 && product.priceVariantNote) return 'Варіанти';
    const unit = kitchen && product.servingUnit ? `/${escapeHtml(product.servingUnit)}`
        : (product.isPerChild ? '/дит' : '');
    return `${formatPrice(product.price)}${unit}`;
}

function productDetailImageError(img) {
    const media = img?.closest('.product-detail-media');
    if (media) media.textContent = 'Зображення недоступне';
}

function renderProductShareButton(product) {
    const button = typeof ChatShare === 'undefined' ? '' : ChatShare.buttonHtml({ kind: 'product', id: product.id, businessContext: product.businessContext, className: 'btn-page-secondary' });
    return button && product.isActive !== false ? `<p>${button}</p>` : '';
}

// Use only the current product image. A category illustration is never a photo.
function renderProductPortfolio(product) {
    const kitchen = getProductDomain(product) === 'kitchen';
    const imageUrl = kitchen ? productMenuImageUrl(product) : productMenuSafeImageUrl(product.iconUrl);
    const caption = kitchen
        ? (imageUrl ? 'Зображення продукту' : 'Умовна позначка')
        : (imageUrl ? 'Іконка програми' : 'Типова ілюстрація категорії');
    const visual = kitchen ? renderKitchenCardVisual(product, { thumbnail: getKitchenType(product) === 'menu' })
        : imageUrl
            ? `<img loading="lazy" src="${escapeHtml(imageUrl)}" alt="${escapeHtml(product.name || '')}" onerror="productDetailImageError(this)">`
            : window.EventCards.renderEventCardImage(product, { alt: caption });
    return `<section class="product-portfolio">
        <strong>Портфоліо</strong>
        <div class="product-detail-media">${visual}</div>
        <small>${caption}</small>
    </section>`;
}

function renderProductDetailsContent(product) {
    const kitchen = getProductDomain(product) === 'kitchen';
    if (kitchen && getKitchenType(product) === 'menu') {
        const descriptions = [...new Set([product.shortDescription, product.description].filter(Boolean))];
        return `<div class="product-details-content kitchen-menu-details-content">
            <header class="kitchen-menu-details-head"><div><h3>${escapeHtml(productMenuTitle(product))}</h3><p>${renderKitchenPrice(product)}</p></div>
                <button type="button" class="kitchen-menu-image-close" aria-label="Закрити перегляд страви" onclick="closeKitchenMenuViewer(this)">×</button></header>
            <div class="kitchen-menu-details-layout">${renderProductPortfolio(product)}
                <div class="product-detail-copy">${descriptions.map(value => `<p>${escapeHtml(value)}</p>`).join('') || '<p>Опис ще не додано</p>'}${renderKitchenDetailPanel(product, true)}${renderProductShareButton(product)}</div>
            </div></div>`;
    }
    const fields = [['Опис', product.description]];
    if (kitchen) fields.push(['Короткий опис', product.shortDescription]);
    const text = fields.filter(([, value]) => value).map(([label, value]) =>
        `<div><strong>${label}</strong><p>${escapeHtml(String(value))}</p></div>`).join('');
    return `<div class="product-details-content">
            ${renderProductPortfolio(product)}
            <div class="product-detail-copy">
                ${text || '<p>Опис ще не додано</p>'}
                ${kitchen ? renderKitchenDetailPanel(product, true) : ''}
                ${renderProductShareButton(product)}
            </div>
        </div>`;
}

function renderProductDetails(product) {
    if (getProductDomain(product) === 'kitchen' && getKitchenType(product) === 'menu') {
        return `<div class="kitchen-menu-details product-details" data-product-id="${escapeHtml(String(product.id))}" data-business-context="${escapeHtml(getProductApiBusinessContext(product.businessContext || product.business_context))}">
            <button type="button" class="kitchen-menu-details-open" data-menu-details-open onclick="openKitchenMenuDetails('${escapeJsString(product.id)}', this)">Переглянути</button>
            <dialog class="kitchen-menu-details-dialog kitchen-menu-readonly-dialog" aria-label="Страва: ${escapeHtml(productMenuTitle(product))}" onclose="kitchenMenuViewerClosed(this)"><div data-product-panel-content></div></dialog>
        </div>`;
    }
    return `<details class="product-details" data-product-id="${escapeHtml(String(product.id))}" data-business-context="${escapeHtml(getProductApiBusinessContext(product.businessContext || product.business_context))}" ontoggle="hydrateProductPanel(this)">
        <summary>Детальніше</summary><div data-product-panel-content></div>
    </details>`;
}


let kitchenMenuViewportBound = false;

function syncKitchenMenuViewport() {
    const viewport = window.visualViewport;
    const root = document.documentElement;
    // Follow the visible area when a keyboard opens; avoid interfering with pinch zoom.
    const followViewport = viewport && Math.abs(viewport.scale - 1) < 0.01;
    root.style.setProperty('--menu-viewport-height', followViewport ? `${viewport.height}px` : '100dvh');
    root.style.setProperty('--menu-viewport-top', followViewport ? `${viewport.offsetTop}px` : '0px');
}

function bindKitchenMenuViewport() {
    if (!kitchenMenuViewportBound) {
        kitchenMenuViewportBound = true;
        window.visualViewport?.addEventListener('resize', syncKitchenMenuViewport, { passive: true });
        window.visualViewport?.addEventListener('scroll', syncKitchenMenuViewport, { passive: true });
        window.addEventListener('resize', syncKitchenMenuViewport, { passive: true });
    }
    syncKitchenMenuViewport();
}

// /programs?open=<id>: a product card in the chat leads straight to its product.
function openLinkedProduct() {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('open');
    if (!id || productsLoadState !== 'ready') return;
    params.delete('open');
    const rest = params.toString();
    window.history.replaceState(null, '', window.location.pathname + (rest ? `?${rest}` : '') + window.location.hash);
    const product = isParkProductsContext() && allProducts.find(item => String(item.id) === id);
    if (!product) {
        showNotification('Товар не знайдено або його знято з продажу', 'error');
        return;
    }
    activeProductTab = getProductDomain(product) === 'kitchen' ? 'kitchen' : 'programs';
    if (activeProductTab === 'kitchen') activeKitchenTab = getKitchenType(product) === 'menu' ? 'menu' : 'cake';
    currentCategory = 'all';
    activeMenuSection = 'all';
    syncProductsRouteState('replace');
    renderProductIaTabs();
    renderCategoryTabs();
    renderKitchenSubtabs();
    renderMenuSectionFilter();
    updateProductTabPanels();
    renderProducts();
    const panel = [...document.querySelectorAll('.product-details')].find(item => item.dataset.productId === id);
    if (!panel) return;
    panel.scrollIntoView({ block: 'center' });
    if (panel.matches('details')) panel.open = true;
    else openKitchenMenuDetails(id, panel.querySelector('[data-menu-details-open]'));
}

function openKitchenMenuDetails(productId, trigger) {
    const panel = trigger?.closest('.kitchen-menu-details');
    const product = allProducts.find(item => String(item.id) === String(productId));
    if (!trigger?.isConnected || !panel || panel.dataset.businessContext !== getProductApiBusinessContext()
        || !product || getProductDomain(product) !== 'kitchen' || getKitchenType(product) !== 'menu') return;
    const dialog = panel.querySelector('.kitchen-menu-details-dialog');
    if (dialog.dataset.hydrated !== 'true') {
        dialog.querySelector('[data-product-panel-content]').innerHTML = renderProductDetailsContent(product);
        dialog.dataset.hydrated = 'true';
    }
    dialog.menuReturnFocus = trigger;
    openKitchenMenuViewer(dialog);
}

function openKitchenMenuPhoto(trigger) {
    const url = productMenuSafeImageUrl(trigger?.dataset.menuPhotoUrl);
    const context = getProductApiBusinessContext();
    const panel = trigger?.closest('[data-business-context]');
    if (!trigger?.isConnected || !url || (panel && panel.dataset.businessContext !== context)) return;
    let dialog = document.querySelector('.kitchen-menu-photo-dialog');
    if (!dialog) {
        dialog = document.createElement('dialog');
        dialog.className = 'kitchen-menu-photo-dialog kitchen-menu-readonly-dialog';
        dialog.addEventListener('close', () => kitchenMenuViewerClosed(dialog));
        document.body.append(dialog);
    }
    const title = trigger.dataset.menuPhotoTitle || 'Фото страви';
    dialog.setAttribute('aria-label', title);
    dialog.dataset.businessContext = context;
    dialog.dataset.productId = trigger.closest('.kitchen-product-card')?.dataset.id || '';
    dialog.innerHTML = `<header class="kitchen-menu-details-head"><h3>${escapeHtml(title)}</h3><button type="button" class="kitchen-menu-image-close" aria-label="Закрити перегляд фото" onclick="closeKitchenMenuViewer(this)">×</button></header>
        <div class="kitchen-menu-photo-full" data-photo-state="loading" data-photo-url="${escapeHtml(url)}">${renderMenuPhotoImage(url, title)}<span data-photo-status role="status">Фото завантажується…</span></div>`;
    dialog.menuReturnFocus = trigger;
    openKitchenMenuViewer(dialog);
}

function openKitchenMenuViewer(dialog) {
    bindKitchenMenuViewport();
    if (!dialog?.open) {
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
    }
    dialog.querySelector('button[aria-label^="Закрити"]')?.focus({ preventScroll: true });
}

function closeKitchenMenuViewer(trigger) {
    const dialog = trigger?.closest?.('.kitchen-menu-readonly-dialog');
    if (!dialog?.open) return;
    if (typeof dialog.close === 'function') dialog.close();
    else { dialog.removeAttribute('open'); kitchenMenuViewerClosed(dialog); }
}

function kitchenMenuViewerClosed(dialog) {
    const opener = dialog.menuReturnFocus;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
}

function closeKitchenMenuViewers(visibleIds) {
    document.querySelectorAll('.kitchen-menu-readonly-dialog[open]').forEach(dialog => {
        const id = dialog.dataset.productId || dialog.closest('[data-product-id]')?.dataset.productId;
        if (!visibleIds || !visibleIds.has(id)) closeKitchenMenuViewer(dialog);
    });
}

function ensureKitchenRenderContext() {
    const context = getProductApiBusinessContext();
    if (kitchenProductCardsContext === context) return;
    stopKitchenMenuImageTracking();
    document.querySelectorAll('.kitchen-menu-image-dialog[open]').forEach(closeKitchenMenuImageStudio);
    closeKitchenMenuViewers();
    kitchenProductCardsContext = context;
    kitchenProductCards.clear();
    for (const id of ['productsGrid', 'kitchenGrid', 'maysternyaProductsGrid']) {
        document.getElementById(id)?.replaceChildren();
    }
}

function hydrateProductPanel(details) {
    resumePendingKitchenMenuImageJobs();
    if (!details.open || details.dataset.hydrated === 'true'
        || details.dataset.businessContext !== getProductApiBusinessContext()) return;
    const product = allProducts.find(item => String(item.id) === details.dataset.productId);
    if (!product) return;
    const host = details.querySelector('[data-product-panel-content]');
    if (!host) return;
    host.innerHTML = renderProductDetailsContent(product);
    details.dataset.hydrated = 'true';
}

function renderKitchenMenuImageDisclosure(product, canManage) {
    if (!canManage || getKitchenType(product) !== 'menu') return '';
    const context = getProductApiBusinessContext();
    const state = menuImageGenerationDisplayState(product);
    const status = state?.inFlight ? 'generating' : state?.feedback ? 'failed' : getMenuImageStudioDraft(product).status;
    return `<div class="kitchen-menu-image-disclosure product-details" data-product-id="${escapeHtml(String(product.id))}" data-business-context="${escapeHtml(context)}">
        <button type="button" class="kitchen-menu-image-open" data-menu-image-open onclick="openKitchenMenuImageStudio('${escapeJsString(product.id)}', this)">Фото меню${status ? ` · ${escapeHtml(menuImageDraftStatusLabel(status))}` : ''}</button>
        <dialog class="kitchen-menu-image-dialog" aria-label="Редактор фото меню: ${escapeHtml(productMenuTitle(product))}" onclose="menuImageDialogClosed(this)">
            <div data-product-panel-content></div>
        </dialog>
    </div>`;
}

function openKitchenMenuImageStudio(productId, trigger) {
    bindKitchenMenuViewport();
    const disclosure = trigger?.closest('.kitchen-menu-image-disclosure');
    const dialog = disclosure?.querySelector('.kitchen-menu-image-dialog');
    const businessContext = getProductApiBusinessContext();
    if (!dialog || disclosure.dataset.businessContext !== businessContext) return;
    const product = allProducts.find(item => String(item.id) === String(productId));
    if (!product || !canManageProducts()) return;
    document.querySelectorAll('.kitchen-menu-image-dialog[open]').forEach(other => {
        if (other !== dialog) closeKitchenMenuImageStudio(other);
    });
    if (dialog.dataset.hydrated !== 'true') {
        dialog.querySelector('[data-product-panel-content]').innerHTML = renderKitchenMenuImageStudio(product, true);
        dialog.dataset.hydrated = 'true';
    }
    if (!dialog.open) {
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
    }
    dialog.querySelector('[data-menu-image-close]')?.focus();
    resumePendingKitchenMenuImageJobs();
}

function closeKitchenMenuImageStudio(trigger) {
    const dialog = trigger?.closest?.('.kitchen-menu-image-dialog');
    if (!dialog?.open) return;
    if (typeof dialog.close === 'function') dialog.close();
    else {
        dialog.removeAttribute('open');
        menuImageDialogClosed(dialog);
    }
}

function menuImageDialogClosed(dialog) {
    const opener = dialog.closest('.kitchen-menu-image-disclosure')?.querySelector('[data-menu-image-open]');
    if (opener?.isConnected) opener.focus({ preventScroll: true });
}

// Preserve existing nodes and focus while changing read-only card content.
function syncProductCardContent(current, next) {
    if (current.nodeType === 1 && next.nodeType === 1 && current.hasAttribute('data-photo-state')
        && next.hasAttribute('data-photo-state') && current.dataset.photoUrl === next.dataset.photoUrl) {
        if (next.hasAttribute('title')) current.setAttribute('title', next.getAttribute('title'));
        const image = current.querySelector('img'), nextImage = next.querySelector('img');
        if (image && nextImage) image.alt = nextImage.alt;
        return;
    }
    if (current.nodeType !== next.nodeType || current.nodeName !== next.nodeName) {
        current.replaceWith(next.cloneNode(true));
        return;
    }
    if (current.nodeType === 3) {
        if (current.data !== next.data) current.data = next.data;
        return;
    }
    if (current.nodeType !== 1) return;
    for (const attribute of [...current.attributes]) {
        if (!next.hasAttribute(attribute.name)) current.removeAttribute(attribute.name);
    }
    for (const attribute of next.attributes) {
        if (current.getAttribute(attribute.name) !== attribute.value) current.setAttribute(attribute.name, attribute.value);
    }
    for (let index = 0; index < next.childNodes.length; index++) {
        const child = current.childNodes[index], desired = next.childNodes[index];
        if (child) syncProductCardContent(child, desired);
        else current.append(desired.cloneNode(true));
    }
    while (current.childNodes.length > next.childNodes.length) current.lastChild.remove();
}

function syncKitchenMenuImageStudio(panel, product, canManage) {
    const template = document.createElement('template');
    template.innerHTML = renderKitchenMenuImageStudio(product, canManage);
    const fresh = template.content.firstElementChild;
    if (!fresh) return;
    const preserved = ['kitchen-menu-image-controls', 'kitchen-menu-image-manual', 'kitchen-menu-image-blueprint'];
    const desiredChildren = [...fresh.children].map(next => {
        const name = next.classList[0];
        const current = [...panel.children].find(child => child.classList.contains(name));
        if (!current) return next;
        if (!preserved.includes(name)) syncProductCardContent(current, next);
        return current;
    });
    reconcileProductNodes(panel, desiredChildren);
    for (const action of ['generate', 'apply', 'reject']) {
        const current = panel.querySelector(`[data-menu-image-action="${action}"]`);
        const next = fresh.querySelector(`[data-menu-image-action="${action}"]`);
        if (!current || !next) continue;
        current.textContent = next.textContent;
        if (next.dataset.menuImageDefaultLabel) current.dataset.menuImageDefaultLabel = next.dataset.menuImageDefaultLabel;
        if (current.dataset.menuImageWasDisabled !== undefined) current.dataset.menuImageWasDisabled = next.disabled ? '1' : '0';
        else current.disabled = next.disabled;
    }
    for (const source of ['draft', 'current']) {
        const current = panel.querySelector(`[data-burger-blueprint-source] option[value="${source}"]`);
        const next = fresh.querySelector(`[data-burger-blueprint-source] option[value="${source}"]`);
        if (current && next) current.disabled = next.disabled;
    }
    const blueprintSave = panel.querySelector('.kitchen-menu-image-blueprint button:not([data-burger-blueprint-retry])');
    const freshSave = fresh.querySelector('.kitchen-menu-image-blueprint button:not([data-burger-blueprint-retry])');
    if (blueprintSave && freshSave) {
        if (blueprintSave.dataset.menuImageWasDisabled !== undefined) blueprintSave.dataset.menuImageWasDisabled = freshSave.disabled ? '1' : '0';
        else blueprintSave.disabled = freshSave.disabled;
    }
    setKitchenMenuImageStudioBusy(panel, false);
    if (fresh.getAttribute('aria-busy') === 'true') setKitchenMenuImageStudioBusy(panel, true);
    syncKitchenMenuImageGenerationUi(panel.dataset.menuImageKey);
}

function reconcileProductNodes(host, nodes) {
    const focused = document.activeElement;
    const desired = new Set(nodes);
    for (const child of [...host.children]) if (!desired.has(child)) child.remove();
    nodes.forEach((node, index) => {
        if (host.children[index] !== node) host.insertBefore(node, host.children[index] || null);
    });
    if (focused?.isConnected && host.contains(focused) && document.activeElement !== focused) focused.focus({ preventScroll: true });
}

function kitchenProductCard(product, canManage) {
    const display = menuImageGenerationDisplayState(product);
    const id = String(product.id), signature = JSON.stringify([product, { inFlight: display?.inFlight, tracking: display?.tracking, feedback: display?.feedback }]);
    let record = kitchenProductCards.get(id);
    if (record && record.signature === signature && record.canManage === canManage) return record.element;
    const template = document.createElement('template');
    template.innerHTML = renderKitchenProductCard(product, canManage);
    const fresh = template.content.firstElementChild;
    if (!record || record.canManage !== canManage) {
        record = { element: fresh };
        kitchenProductCards.set(id, record);
    } else {
        record.element.className = fresh.className;
        const desired = [...fresh.children].map(next => {
            const name = next.classList[0];
            const current = [...record.element.children].find(child => child.classList.contains(name));
            if (!current) return next;
            if (name === 'product-details' || name === 'kitchen-menu-image-disclosure' || name === 'kitchen-menu-details') {
                if (name === 'kitchen-menu-image-disclosure') {
                    current.querySelector('[data-menu-image-open]').textContent = next.querySelector('[data-menu-image-open]').textContent;
                    const dialog = current.querySelector('.kitchen-menu-image-dialog');
                    if (dialog.dataset.hydrated === 'true') {
                        syncKitchenMenuImageStudio(dialog.querySelector('.kitchen-menu-image-studio'), product, canManage);
                    }
                } else if (name === 'kitchen-menu-details') {
                    const dialog = current.querySelector('.kitchen-menu-details-dialog');
                    dialog.setAttribute('aria-label', next.querySelector('dialog').getAttribute('aria-label'));
                    if (dialog.dataset.hydrated === 'true') {
                        const host = dialog.querySelector('[data-product-panel-content]');
                        const content = document.createElement('div');
                        content.innerHTML = renderProductDetailsContent(product);
                        syncProductCardContent(host, content);
                        host.setAttribute('data-product-panel-content', '');
                    }
                } else {
                    current.querySelector('summary').textContent = next.querySelector('summary').textContent;
                    if (current.dataset.hydrated === 'true') {
                        const host = current.querySelector('[data-product-panel-content]');
                        const content = document.createElement('div');
                        content.innerHTML = renderProductDetailsContent(product);
                        syncProductCardContent(host, content);
                        host.setAttribute('data-product-panel-content', '');
                    }
                }
            } else {
                if (name === 'product-tools') next.open = current.open;
                syncProductCardContent(current, next);
            }
            return current;
        });
        reconcileProductNodes(record.element, desired);
    }
    Object.assign(record, { signature, canManage });
    return record.element;
}

function refreshProductCard(productId, businessContext = getProductApiBusinessContext()) {
    if (businessContext !== getProductApiBusinessContext() || !productsPageActive) return;
    const scrollPosition = { left: window.scrollX, top: window.scrollY };
    ensureKitchenRenderContext();
    const product = allProducts.find(item => String(item.id) === String(productId));
    const record = kitchenProductCards.get(String(productId));
    if (product && getProductDomain(product) === 'kitchen' && record) {
        // Generation feedback may change without a new product payload.
        record.signature = null;
        kitchenProductCard(product, canManageProducts());
    }
    if (isParkProductsContext() && activeProductTab === 'kitchen') {
        renderKitchenProducts(document.getElementById('kitchenGrid'), canManageProducts());
        syncBurgerMenuImageBlueprintUi(businessContext);
    } else if (product && getProductDomain(product) === 'program') {
        if (isParkProductsContext() && activeProductTab === 'programs') renderProgramProducts(document.getElementById('productsGrid'), canManageProducts());
        else if (!isParkProductsContext()) renderMaysternyaProducts();
    }
    // Preserve the viewport when an open studio changes height above its focused field.
    if (window.scrollX !== scrollPosition.left || window.scrollY !== scrollPosition.top) {
        window.scrollTo({ ...scrollPosition, behavior: "instant" });
    }
}

function renderKitchenProductCard(p, canManage) {
        const productId = escapeJsString(p.id);
        const subtype = getKitchenType(p);
        return `
            <div class="card program-card kitchen-card kitchen-product-card${subtype === 'menu' ? ' kitchen-menu-product-card' : ''}${p.isActive === false ? ' inactive' : ''}" data-id="${escapeHtml(p.id)}">
                <div class="product-line">
                    <div>
                        <strong class="card-title">${escapeHtml(p.name)}</strong>
                        ${p.isActive === false ? '<span class="badge badge-normal">неактивна</span>' : ''}
                        <div class="card-meta">
                            ${subtype === 'menu' ? '' : `<span>${escapeHtml(p.code || '')}</span>`}
                            <span>${subtype === 'cake' ? 'Торт' : (p.menuSection ? escapeHtml(p.menuSection) : 'Меню')}</span>
                            ${p.weightValue ? `<span>${escapeHtml(p.weightValue)}</span>` : ''}
                            ${subtype !== 'menu' && p.priceUnit ? `<span>${escapeHtml(p.priceUnit)}</span>` : ''}
                            ${p.availabilityStatus ? `<span>${escapeHtml(MENU_AVAILABILITY_LABELS[p.availabilityStatus] || p.availabilityStatus)}</span>` : ''}
                            ${getProductAllergenLabels(p).length ? '<span>Алергени</span>' : ''}
                            ${p.priceVariantNote ? '<span>Варіанти ціни</span>' : ''}
                            ${renderMenuCompletenessBadge(p)}
                        </div>
                    </div>
                    <span class="program-price">${renderKitchenPrice(p)}</span>
                </div>
                <p class="kitchen-menu-job-summary" role="status">${escapeHtml(menuImageGenerationMessage(menuImageGenerationDisplayState(p)))}</p>
                ${renderProductDetails(p)}
                ${renderKitchenMenuImageDisclosure(p, canManage)}
                ${canManage ? `
                    <details class="product-tools"><summary>Дії</summary>
                        <div class="card-actions">
                            <button type="button" class="btn-page-secondary" onclick="openProductForm('${productId}')">✏️ Редагувати</button>
                            ${subtype === 'menu' && p.techCardMode === 'detailed' ? `<button type="button" class="btn-page-secondary" onclick="openProductForm('${productId}', { focusWriteOff: true })">Списати склад</button>` : ''}
                            ${renderProductActivityButton(p)}
                        </div>
                    </details>
                ` : ''}
            </div>
        `;

}

function renderKitchenProducts(grid, canManage) {
    if (!grid) return;
    ensureKitchenRenderContext();
    const ids = new Set(allProducts.filter(p => getProductDomain(p) === 'kitchen').map(p => String(p.id)));
    for (const [id, record] of kitchenProductCards) {
        if (!ids.has(id)) { record.element.remove(); kitchenProductCards.delete(id); }
    }
    let filtered = allProducts.filter(p => getProductDomain(p) === 'kitchen' && getKitchenType(p) === activeKitchenTab);
    if (activeKitchenTab === 'menu' && activeMenuSection !== 'all') {
        filtered = filtered.filter(p => normalizeMenuSection(p.menuSection) === activeMenuSection);
    }
    filtered = filtered.filter(productMatchesSearch);
    updateProductSearchCount(filtered.length);
    const visibleIds = new Set(filtered.map(product => String(product.id)));
    closeKitchenMenuViewers(visibleIds);
    grid.querySelectorAll('.kitchen-menu-image-dialog[open]').forEach(dialog => {
        const id = dialog.closest('.kitchen-product-card')?.dataset.id;
        if (!visibleIds.has(id)) closeKitchenMenuImageStudio(dialog);
    });
    const emptyText = activeKitchenTab === 'cake'
        ? 'Тортів ще немає. Додайте першу позицію з оформленням і техкартою.'
        : (activeMenuSection === 'all'
            ? 'Меню-позицій ще немає. Додайте першу кухонну позицію з розділом, вагою/обʼємом, складом і ціною.'
            : `У розділі "${activeMenuSection}" ще немає позицій. Додайте першу позицію без втрати поточного контексту.`);

    if (filtered.length === 0 && productSearchQuery.trim()) {
        grid.innerHTML = renderProductSearchEmpty(activeKitchenTab === 'menu' && activeMenuSection !== 'all' ? activeMenuSection : '');
        return;
    }
    if (filtered.length === 0) {
        grid.innerHTML = `<div class="empty-state"><img src="images/branding/slide5-dashboard.png" alt="" class="empty-state-img"><div class="empty-state-text">${emptyText}</div></div>`;
        return;
    }

    reconcileProductNodes(grid, filtered.map(p => kitchenProductCard(p, canManage)));
    syncBurgerMenuImageBlueprintUi(getProductApiBusinessContext());
}

const PRODUCT_PORTION_LABELS = { 1: 'лише цілі', 0.5: 'можна половинки', 0.25: 'можна чверті', 0.1: 'на вагу або обʼєм, крок 0,1' };

function renderKitchenDetailPanel(product, full = false) {
    const items = [
        ['Розділ', product.menuSection],
        ['Складська техкарта', product.techCardMode === 'detailed' ? `детальна · ${Number(product.techCardLinkedIngredientCount || 0)} з ${Number(product.techCardIngredientCount || 0)} позицій привʼязано до складу` : null],
        ['Вага / обʼєм / вихід', product.weightValue],
        ['Одиниця', product.servingUnit],
        ['Порції', PRODUCT_PORTION_LABELS[product.portionStep]],
        ['Варіанти / ціна', product.priceVariantNote],
        ['Статус', product.availabilityStatus ? (MENU_AVAILABILITY_LABELS[product.availabilityStatus] || product.availabilityStatus) : null],
        ['Promo', product.promoDescription],
        ['Алергени', getProductAllergenLabels(product).join(', ')],
        ['Інгредієнти', product.ingredients],
        ['Техкарта', product.techCard]
    ];
    if (full && getKitchenType(product) === 'menu') items.push(['Код', product.code], ['Короткий код таймлайна', product.timelineCode]);
    if (getKitchenType(product) === 'cake') items.push(['Оформлення', product.cakeDecoration]);
    const html = items
        .filter(([, value]) => Boolean(value))
        .map(([label, value]) => `
            <div class="kitchen-detail-item">
                <strong>${escapeHtml(label)}</strong>
                <span>${escapeHtml(full ? String(value) : String(value).substring(0, 180))}${!full && String(value).length > 180 ? '...' : ''}</span>
            </div>
        `)
        .join('');
    return html ? `<div class="kitchen-detail-panel">${html}</div>` : '';
}

function renderDocumentPanel(product, canManage) {
    const linked = Boolean(product.sourceDocumentUrl);
    const productId = escapeJsString(product.id);

    if (!linked) {
        return `
            <div class="product-doc-panel product-doc-empty">
                <div class="product-doc-main">
                    <span class="product-doc-label">Документ</span>
                    <span class="product-doc-status unlinked">Не прив'язано</span>
                </div>
                <div class="product-doc-actions">
                    ${canManage ? `<button type="button" class="btn-page-secondary btn-doc-link" onclick="openProductDocumentModal('${productId}')">Прив'язати документ</button>` : ''}
                </div>
            </div>
        `;
    }

    return `
        <div class="product-doc-panel">
            <div class="product-doc-main">
                <span class="product-doc-label">Документ</span>
                <span class="product-doc-title" title="${escapeHtml(product.sourceDocumentTitle)}">${escapeHtml(product.sourceDocumentTitle)}</span>
                <span class="product-doc-kind">${getDocumentKindLabel(product.sourceDocumentKind)}</span>
            </div>
            <div class="product-doc-checks">
                <label>
                    <input
                        type="checkbox"
                        ${product.sourceDocumentVerifiedManual ? 'checked' : ''}
                        ${canManage ? '' : 'disabled'}
                        onchange="toggleProductDocumentFlag('${productId}', 'sourceDocumentVerifiedManual', this.checked)">
                    Картку перевірено вручну
                </label>
                <label>
                    <input
                        type="checkbox"
                        ${product.sourceCardMatchesDocument ? 'checked' : ''}
                        ${canManage ? '' : 'disabled'}
                        onchange="toggleProductDocumentFlag('${productId}', 'sourceCardMatchesDocument', this.checked)">
                    Картка відповідає документу
                </label>
            </div>
            <div class="product-doc-actions">
                <a class="btn-page-secondary btn-doc-open" href="${escapeHtml(product.sourceDocumentUrl)}" target="_blank" rel="noopener">Відкрити документ</a>
                ${canManage ? `<button type="button" class="btn-page-secondary btn-doc-link" onclick="openProductDocumentModal('${productId}')">Змінити / відв'язати</button>` : ''}
            </div>
        </div>
    `;
}

// ==========================================
// PRODUCT DOCUMENT MODAL
// ==========================================

function getProductDocumentElements() {
    return {
        modal: document.getElementById('productDocumentModal'),
        title: document.getElementById('productDocModalTitle'),
        productName: document.getElementById('productDocProductName'),
        modeNote: document.getElementById('productDocModeNote'),
        url: document.getElementById('productDocUrl'),
        docTitle: document.getElementById('productDocTitle'),
        kind: document.getElementById('productDocKind'),
        verified: document.getElementById('productDocVerified'),
        matches: document.getElementById('productDocMatches'),
        unlink: document.getElementById('productDocUnlinkBtn'),
        save: document.getElementById('productDocSaveBtn'),
        cancel: document.getElementById('productDocCancelBtn'),
        close: document.getElementById('productDocCloseBtn'),
        feedback: document.getElementById('productDocFeedback')
    };
}

function setProductDocumentFeedback(message = '', type = '') {
    const feedback = document.getElementById('productDocFeedback');
    if (!feedback) return;
    feedback.textContent = message;
    feedback.classList.toggle('is-error', type === 'error');
    feedback.classList.toggle('is-saving', type === 'saving');
}

function setProductDocumentFieldError(fieldId, message = '') {
    const input = document.getElementById(fieldId);
    const errorEl = document.getElementById(`${fieldId}Error`);
    if (input) input.setAttribute('aria-invalid', message ? 'true' : 'false');
    if (errorEl) errorEl.textContent = message;
}

function clearProductDocumentValidation() {
    ['productDocUrl', 'productDocTitle', 'productDocKind'].forEach(id => setProductDocumentFieldError(id, ''));
    setProductDocumentFeedback('');
}

function syncProductDocumentKindHint() {
    const kind = document.getElementById('productDocKind')?.value || 'google_doc';
    const url = document.getElementById('productDocUrl');
    const hint = document.getElementById('productDocUrlHint');
    const hintText = {
        google_doc: 'Посилання на Google Doc з описом, умовами або техкартою програми.',
        pdf: 'Пряме http/https посилання на PDF-документ.',
        link: 'Будь-який робочий http/https URL, що є джерелом для картки.'
    };
    if (hint) hint.textContent = hintText[kind] || hintText.link;
    if (url && !url.value) {
        url.placeholder = kind === 'pdf'
            ? 'https://example.com/program.pdf'
            : kind === 'link'
                ? 'https://example.com/program-source'
                : 'https://docs.google.com/document/d/...';
    }
}

function setProductDocumentSaving(isSaving, action = 'save') {
    productDocumentSaving = isSaving;
    const elements = getProductDocumentElements();
    [elements.url, elements.docTitle, elements.kind, elements.verified, elements.matches, elements.cancel, elements.close].forEach(el => {
        if (el) el.disabled = isSaving;
    });
    if (elements.save) {
        elements.save.disabled = isSaving;
        elements.save.textContent = isSaving ? 'Зберігаю…' : 'Зберегти';
    }
    if (elements.unlink) {
        elements.unlink.disabled = isSaving;
        if (isSaving && action === 'unlink') elements.unlink.textContent = 'Відвʼязую…';
        else elements.unlink.textContent = 'Відвʼязати';
    }
    if (isSaving) {
        setProductDocumentFeedback(action === 'unlink' ? 'Відвʼязую документ…' : 'Зберігаю документ…', 'saving');
    }
}

function readProductDocumentPayload() {
    const elements = getProductDocumentElements();
    return {
        businessContext: getProductApiBusinessContext(),
        sourceDocumentUrl: elements.url?.value.trim() || '',
        sourceDocumentTitle: elements.docTitle?.value.trim() || '',
        sourceDocumentKind: elements.kind?.value || 'google_doc',
        sourceDocumentVerifiedManual: elements.verified?.checked === true,
        sourceCardMatchesDocument: elements.matches?.checked === true
    };
}

function validateProductDocumentPayload(payload) {
    const errors = {};
    if (!payload.sourceDocumentUrl) {
        errors.productDocUrl = 'Вставте URL документа.';
    } else {
        try {
            const parsed = new URL(payload.sourceDocumentUrl);
            if (!['http:', 'https:'].includes(parsed.protocol)) {
                errors.productDocUrl = 'URL має починатися з http або https.';
            }
        } catch {
            errors.productDocUrl = 'Вставте коректний URL документа.';
        }
    }
    if (!payload.sourceDocumentTitle) {
        errors.productDocTitle = 'Вкажіть назву документа.';
    }
    if (!SOURCE_DOCUMENT_KIND_VALUES.has(payload.sourceDocumentKind)) {
        errors.productDocKind = 'Оберіть тип документа.';
    }
    return errors;
}

function showProductDocumentValidation(errors) {
    clearProductDocumentValidation();
    Object.entries(errors).forEach(([fieldId, message]) => setProductDocumentFieldError(fieldId, message));
    const firstField = Object.keys(errors)[0];
    if (firstField) {
        document.getElementById(firstField)?.focus();
        setProductDocumentFeedback('Перевірте обовʼязкові поля перед збереженням.', 'error');
    }
}

function normalizeProductDocumentError(message) {
    if (!message) return 'Не вдалося зберегти документ.';
    if (message.includes('source_document_url must be a valid URL')) return 'Вставте коректний URL документа.';
    if (message.includes('source_document_url must be http(s)')) return 'URL має починатися з http або https.';
    if (message.includes('source_document_title is required')) return 'Вкажіть назву документа.';
    if (message.includes('source_document_kind must be')) return 'Оберіть тип документа.';
    return message;
}

function openProductDocumentModal(productId) {
    const product = allProducts.find(item => item.id === productId);
    if (!product) return;
    editingDocumentProductId = productId;
    productDocumentLastFocus = document.activeElement;
    const hasDocument = Boolean(product.sourceDocumentUrl);
    const elements = getProductDocumentElements();
    clearProductDocumentValidation();
    setProductDocumentSaving(false);
    if (elements.title) elements.title.textContent = hasDocument ? 'Редагувати документ програми' : 'Привʼязати документ програми';
    if (elements.productName) elements.productName.textContent = product.name || product.code || product.id;
    if (elements.modeNote) {
        elements.modeNote.textContent = hasDocument
            ? 'Оновіть URL, назву, тип або статус ручної перевірки. Після збереження картка продукту оновиться одразу.'
            : 'Додайте посилання на Google Doc, PDF або інший документ, який є джерелом правди для цієї картки продукту.';
    }
    if (elements.url) elements.url.value = product.sourceDocumentUrl || '';
    if (elements.docTitle) elements.docTitle.value = product.sourceDocumentTitle || '';
    if (elements.kind) elements.kind.value = SOURCE_DOCUMENT_KIND_VALUES.has(product.sourceDocumentKind) ? product.sourceDocumentKind : 'google_doc';
    if (elements.verified) elements.verified.checked = product.sourceDocumentVerifiedManual === true;
    if (elements.matches) elements.matches.checked = product.sourceCardMatchesDocument === true;
    if (elements.unlink) elements.unlink.hidden = !hasDocument;
    syncProductDocumentKindHint();
    elements.modal?.classList.remove('hidden');
    requestAnimationFrame(() => (hasDocument ? elements.docTitle : elements.url)?.focus());
}

function closeProductDocumentModal() {
    if (productDocumentSaving) return;
    editingDocumentProductId = null;
    clearProductDocumentValidation();
    document.getElementById('productDocumentModal')?.classList.add('hidden');
    if (productDocumentLastFocus && typeof productDocumentLastFocus.focus === 'function' && productDocumentLastFocus.isConnected) {
        productDocumentLastFocus.focus();
    }
    productDocumentLastFocus = null;
}

async function saveProductDocument() {
    if (!guardProductWrite('редагувати документи продуктів')) return;
    if (!editingDocumentProductId || productDocumentSaving) return;
    const payload = readProductDocumentPayload();
    const errors = validateProductDocumentPayload(payload);
    if (Object.keys(errors).length > 0) {
        showProductDocumentValidation(errors);
        return;
    }

    setProductDocumentSaving(true);
    try {
        const result = await apiUpdateProductDocument(editingDocumentProductId, payload);
        if (result?.success && result.product) {
            updateProductInState(result.product);
            renderProducts();
            setProductDocumentSaving(false);
            closeProductDocumentModal();
            showNotification('Документ збережено', 'success');
        } else {
            setProductDocumentSaving(false);
            const message = normalizeProductDocumentError(result?.error || 'Не вдалося зберегти документ');
            setProductDocumentFeedback(message, 'error');
            showNotification(message, 'error');
        }
    } catch (err) {
        setProductDocumentSaving(false);
        setProductDocumentFeedback('Не вдалося зберегти документ. Спробуйте ще раз.', 'error');
        showNotification(err?.message || 'Не вдалося зберегти документ', 'error');
    }
}

async function unlinkProductDocument() {
    if (!guardProductWrite('редагувати документи продуктів')) return;
    if (!editingDocumentProductId || productDocumentSaving) return;
    if (typeof confirmModal === 'function') {
        const confirmed = await confirmModal('Відвʼязати документ від цієї картки продукту?', {
            type: 'warning',
            okText: 'Відвʼязати',
            cancelText: 'Скасувати'
        });
        if (!confirmed) return;
    }
    setProductDocumentSaving(true, 'unlink');
    try {
        const result = await apiUpdateProductDocument(editingDocumentProductId, {
            businessContext: getProductApiBusinessContext(),
            sourceDocumentUrl: '',
            sourceDocumentTitle: '',
            sourceDocumentKind: null,
            sourceDocumentVerifiedManual: false,
            sourceCardMatchesDocument: false
        });
        if (result?.success && result.product) {
            updateProductInState(result.product);
            renderProducts();
            setProductDocumentSaving(false, 'unlink');
            closeProductDocumentModal();
            showNotification('Документ відвʼязано', 'success');
        } else {
            setProductDocumentSaving(false, 'unlink');
            const message = normalizeProductDocumentError(result?.error || 'Не вдалося відвʼязати документ');
            setProductDocumentFeedback(message, 'error');
            showNotification(message, 'error');
        }
    } catch (err) {
        setProductDocumentSaving(false, 'unlink');
        setProductDocumentFeedback('Не вдалося відвʼязати документ. Спробуйте ще раз.', 'error');
        showNotification(err?.message || 'Не вдалося відвʼязати документ', 'error');
    }
}

async function toggleProductDocumentFlag(productId, field, checked) {
    if (!guardProductWrite('редагувати документи продуктів')) {
        renderProducts();
        return;
    }
    const product = allProducts.find(item => item.id === productId);
    if (!product || !product.sourceDocumentUrl) return;
    const payload = {
        businessContext: getProductApiBusinessContext(),
        sourceDocumentUrl: product.sourceDocumentUrl,
        sourceDocumentTitle: product.sourceDocumentTitle,
        sourceDocumentKind: product.sourceDocumentKind,
        sourceDocumentVerifiedManual: field === 'sourceDocumentVerifiedManual' ? checked : product.sourceDocumentVerifiedManual,
        sourceCardMatchesDocument: field === 'sourceCardMatchesDocument' ? checked : product.sourceCardMatchesDocument
    };

    const result = await apiUpdateProductDocument(productId, payload);
    if (result?.success && result.product) {
        updateProductInState(result.product);
        renderProducts();
        showNotification('Статус документа оновлено', 'success');
    } else {
        showNotification(result?.error || 'Не вдалося оновити статус', 'error');
        renderProducts();
    }
}

// ==========================================
// CATALOGS
// ==========================================

async function loadCatalogEntries() {
    const generation = ++productCatalogRequest;
    const context = window.getLegacyBusinessSurfaceContextKey?.('catalogs');
    productCatalogs = [];
    graduationCatalogPackageCount = null;
    catalogEntriesLoaded = false;
    productLegacyCatalogAvailability = null;
    const grid = document.getElementById('catalogsGrid');
    if (grid) grid.innerHTML = '<div class="loading-spinner">Завантаження каталогів…</div>';
    try {
        const payload = await apiGetProductCatalogs({ includeAvailability: true });
        if (generation !== productCatalogRequest || context !== window.getLegacyBusinessSurfaceContextKey?.('catalogs')) return;
        const catalogs = Array.isArray(payload) ? payload : (payload.catalogs || []);
        let packageCount = null;
        if (catalogs.some(catalog => catalog.id === 'graduation')) {
            try {
                const packages = await apiCall('GET', '/graduation/packages');
                if (Array.isArray(packages)) packageCount = packages.length;
            } catch (err) {
                console.warn('Graduation catalog count unavailable');
            }
        }
        if (generation !== productCatalogRequest || context !== window.getLegacyBusinessSurfaceContextKey?.('catalogs')) return;
        const currentAvailability = window.getLegacyBusinessSurfaceAvailability?.('catalogs');
        productLegacyCatalogAvailability = currentAvailability?.available === false
            ? currentAvailability : (payload.legacyCatalogs || currentAvailability || null);
        productCatalogs = productLegacyCatalogAvailability?.available === false
            ? catalogs.filter(catalog => catalog.id === 'graduation') : catalogs;
        graduationCatalogPackageCount = packageCount;
        productCatalogContext = context;
        catalogEntriesLoaded = true;
        renderCatalogEntries();
    } catch (err) {
        if (generation !== productCatalogRequest || context !== window.getLegacyBusinessSurfaceContextKey?.('catalogs')) return;
        productCatalogs = [];
        productCatalogContext = null;
        console.error('loadCatalogEntries error:', err);
        if (grid) grid.innerHTML = '<div class="empty-state"><div class="empty-state-text">Не вдалося завантажити каталоги</div></div>';
    }
}

function renderCatalogEntries() {
    const grid = document.getElementById('catalogsGrid');
    if (!grid) return;

    const currentAvailability = window.getLegacyBusinessSurfaceAvailability?.('catalogs');
    const availability = currentAvailability?.available === false ? currentAvailability : productLegacyCatalogAvailability;
    if (availability?.available === false) productCatalogs = productCatalogs.filter(catalog => catalog.id === 'graduation');
    const notice = availability?.available === false
        ? `<div class="empty-state" role="status"><div class="empty-state-text">${escapeHtml(availability.message || 'Спільні каталоги тимчасово недоступні.')}</div></div>` : '';
    if (!productCatalogs.length) {
        grid.innerHTML = notice || '<div class="empty-state"><div class="empty-state-text">Готових каталогів поки немає</div></div>';
        return;
    }

    const canOpenGraduation = isParkProductsContext()
        && productBusinessScope().mode === 'single'
        && typeof getPermissionLifecycle === 'function'
        && getPermissionLifecycle()?.status === 'ready'
        && typeof canAccessPage === 'function'
        && canAccessPage('/graduation');
    const isEmptyCatalog = catalog => catalog.id !== 'graduation'
        && (!Number(catalog.pageCount || 0) || !Number(catalog.itemCount || 0));
    grid.innerHTML = notice + productCatalogs.map(catalog => `
        <article class="product-catalog-card${isEmptyCatalog(catalog) ? ' is-empty' : ''}">
            <div class="product-catalog-body">
                <div class="product-catalog-title">${escapeHtml(catalog.title)}</div>
                <div class="product-catalog-meta">
                    ${catalog.id === 'graduation'
                        ? `<span>${graduationCatalogPackageCount === null ? 'Кількість пакетів недоступна' : `Пакетів: ${graduationCatalogPackageCount}`}</span>`
                        : `<span>${Number(catalog.pageCount || 0)} стор.</span><span>${Number(catalog.itemCount || 0)} елементів</span>`}
                    <span class="product-catalog-status ${escapeHtml(catalog.status || 'draft')}">${escapeHtml(getCatalogStatusLabel(catalog.status))}</span>
                </div>
            </div>
            <div class="product-catalog-actions">
                ${isEmptyCatalog(catalog)
                    ? '<span class="product-catalog-empty">Ще не заповнено</span>'
                    : `<a class="btn-page-primary" href="${escapeHtml(catalog.href || '/designs#catalogs')}">${escapeHtml(catalog.actionLabel || 'Відкрити каталог')}</a>`}
            </div>
            <details class="product-tools">
                <summary>Деталі</summary>
                <p class="product-catalog-desc">${escapeHtml(catalog.description || 'Каталог продуктового блоку')}</p>
                ${catalog.secondaryHref ? `<a class="btn-page-secondary" href="${escapeHtml(catalog.secondaryHref)}">У «Дизайнах»</a>` : ''}
                ${catalog.id === 'graduation' && canOpenGraduation ? '<a class="btn-page-secondary" href="/graduation">Конструктор випускного</a>' : ''}
            </details>
        </article>
    `).join('');
}

// ==========================================
// PRODUCT FORM
// ==========================================

let menuProductEditorSession = null;
let productFormOpening = false;
let productFormOriginalChildren = null;

function menuProductEditorSnapshot() {
    const form = document.getElementById('productForm');
    return JSON.stringify([Array.from(form.querySelectorAll('input, select, textarea')).map(field =>
        [field.id || field.dataset.techCardField, field.type === 'checkbox' ? field.checked : field.value]), techCardIngredientDrafts]);
}

function groupMenuProductForm(enabled) {
    const form = document.getElementById('productForm');
    if (!productFormOriginalChildren) {
        productFormOriginalChildren = [...form.children];
        const name = document.getElementById('pf-name');
        form.menuNameAttributes = { label: name.getAttribute('aria-label'), placeholder: name.placeholder };
    }
    if (!enabled) {
        productFormOriginalChildren.forEach(node => form.append(node));
        form.querySelectorAll('[data-menu-form-group]').forEach(node => node.remove());
        form.querySelectorAll('.menu-program-only').forEach(node => node.classList.remove('menu-program-only'));
        form.classList.remove('menu-product-form');
        const name = document.getElementById('pf-name');
        name.setAttribute('aria-label', form.menuNameAttributes.label);
        name.placeholder = form.menuNameAttributes.placeholder;
        return;
    }
    if (form.classList.contains('menu-product-form')) return;
    form.classList.add('menu-product-form');
    const groups = [
        ['Основне', ['pf-name', 'pf-menu-section', 'pf-price', 'pf-weight-value', 'pf-serving-unit', 'pf-portion-step', 'pf-availability-status']],
        ['Опис і склад', ['pf-short-description', 'pf-ingredients', 'pf-allergens', 'productAiAutofillBtn']],
        ['Додаткове', ['pf-promo-description', 'pf-price-variant-note', 'pf-description', 'pf-code', 'pf-timeline-code', 'pf-label', 'pf-icon', 'pf-tech-card', 'pf-tech-card-detailed', 'pf-active']]
    ];
    for (const [index, [title, ids]] of groups.entries()) {
        const group = document.createElement(index === 2 ? 'details' : 'section');
        group.setAttribute('data-menu-form-group', index === 2 ? 'additional' : String(index));
        group.innerHTML = `${index === 2 ? '<summary>' : '<h3>'}${title}${index === 2 ? '</summary>' : '</h3>'}<div class="menu-product-form-grid"></div>`;
        const grid = group.lastElementChild;
        ids.forEach(id => { const field = document.getElementById(id)?.closest('.form-field'); if (field) grid.append(field); });
        form.append(group);
    }
    for (const id of ['pf-category', 'pf-duration', 'pf-hosts', 'pf-age', 'pf-kids']) document.getElementById(id)?.closest('.form-field')?.classList.add('menu-program-only');
    for (const id of ['pf-perchild', 'pf-filler']) document.getElementById(id)?.closest('label')?.classList.add('menu-program-only');
    document.querySelector('[data-menu-editor-actions-host]').append(document.getElementById('saveProductBtn').parentElement);
    document.getElementById('pf-name').setAttribute('aria-label', 'Назва страви');
    document.getElementById('pf-name').placeholder = 'Назва страви';
}

function setMenuProductEditorBusy(busy) {
    const session = menuProductEditorSession;
    if (!session) return;
    const form = document.getElementById('productForm');
    form.setAttribute('aria-busy', busy ? 'true' : 'false');
    if (busy && !session.disabledControls) {
        session.disabledControls = [...form.querySelectorAll('input, select, textarea, button'), document.getElementById('saveProductBtn'), document.getElementById('saveProductNextBtn')]
            .filter(control => control.id !== 'cancelProductBtn').map(control => [control, control.disabled]);
        session.disabledControls.forEach(([control]) => { control.disabled = true; });
    } else if (!busy && session.disabledControls) {
        session.disabledControls.forEach(([control, disabled]) => { control.disabled = disabled; });
        session.disabledControls = null;
    }
}

function setMenuProductEditorStatus(message = '', failed = false) {
    const status = document.getElementById('menuProductEditorStatus');
    if (status) { status.textContent = message; status.classList.toggle('is-error', failed); }
    const retry = document.querySelector('[data-menu-editor-retry]');
    if (retry) retry.hidden = !menuProductEditorSession?.loadError;
}

function restoreMenuProductEditorFocus(session) {
    const card = Array.from(document.querySelectorAll('.kitchen-menu-product-card[data-id]'))
        .find(node => node.dataset.id === String(session.productId));
    const target = session.trigger?.isConnected ? session.trigger : card?.querySelector('.product-tools:not([open]) > summary, .card-actions button');
    target?.focus({ preventScroll: true });
}

function beginMenuProductEditor(product, options = {}) {
    bindKitchenMenuViewport();
    const modal = document.getElementById('menuProductEditorModal');
    const trigger = options.trigger || document.activeElement;
    const session = {
        productId: product?.id || '', context: getProductApiBusinessContext(), source: product ? { ...product } : null,
        trigger, scroll: { left: window.scrollX, top: window.scrollY }, loading: true,
        bodyOverflow: document.body.style.overflow, bodyPadding: document.body.style.paddingRight,
        baseline: null, discardPromise: null
    };
    menuProductEditorSession = session;
    document.getElementById('menuProductEditorTitle').textContent = product ? 'Редагувати страву' : 'Нова страва';
    document.getElementById('productForm').style.display = '';
    groupMenuProductForm(true);
    if (typeof openModal === 'function') openModal(modal, trigger, {
        initialFocus: '#pf-name', onRequestClose: () => closeProductForm(),
        restoreFocus: () => ({ isConnected: true, focus: () => { restoreMenuProductEditorFocus(session); } })
    });
    else modal.classList.remove('hidden');
    window.ModalLayer?.ensureTopLayer(modal);
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    if (scrollbarWidth > 0 && scrollbarWidth < 100) document.body.style.paddingRight = `${scrollbarWidth}px`;
    document.body.style.overflow = 'hidden';
    if (!modal.dataset.menuEditorBound) {
        modal.dataset.menuEditorBound = 'true';
        modal.addEventListener('click', event => { if (event.target === modal) void closeProductForm(); });
        modal.addEventListener('keydown', event => {
            if (event.key === 'Escape' && typeof openModal !== 'function') { event.preventDefault(); void closeProductForm(); }
        });
        window.addEventListener('beforeunload', event => {
            if (menuProductEditorSession && (productSaveInFlight || menuAiReviewSaving || menuProductEditorDirty())) {
                event.preventDefault(); event.returnValue = '';
            }
        });
    }
    return session;
}

function menuProductEditorDirty() {
    const session = menuProductEditorSession;
    return Boolean(session?.baseline && session.baseline !== menuProductEditorSnapshot());
}

async function confirmMenuProductEditorDiscard() {
    const session = menuProductEditorSession;
    if (!session) return true;
    if (productSaveInFlight || menuAiReviewSaving) {
        showNotification('Дочекайтесь завершення збереження або AI review', 'warning');
        return false;
    }
    if (!menuProductEditorDirty()) return true;
    if (session.discardPromise) return session.discardPromise;
    session.discardPromise = (async () => {
        const message = 'Є незбережені зміни страви. Закрити без збереження?';
        if (window.UnsafeDismissGuard) return window.UnsafeDismissGuard.confirmDiscardIfDirty(document.getElementById('menuProductEditorModal'), {
            isDirty: menuProductEditorDirty, message
        });
        return typeof confirmModal === 'function' ? confirmModal(message, { type: 'warning', okText: 'Закрити без збереження', cancelText: 'Повернутись' }) : false;
    })();
    try { return await session.discardPromise; } finally { session.discardPromise = null; }
}

function finishMenuProductEditor() {
    const session = menuProductEditorSession;
    if (!session) return;
    setMenuProductEditorBusy(false);
    const modal = document.getElementById('menuProductEditorModal');
    if (typeof closeModal === 'function') closeModal(modal, { force: true });
    else { modal.classList.add('hidden'); restoreMenuProductEditorFocus(session); }
    document.body.style.overflow = session.bodyOverflow;
    document.body.style.paddingRight = session.bodyPadding;
    menuProductEditorSession = null;
    window.scrollTo({ ...session.scroll, behavior: 'instant' });
}

function focusMenuProductField(id) {
    if (!menuProductEditorSession) return;
    const field = document.getElementById(id);
    const additional = field?.closest('details');
    if (additional) additional.open = true;
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: 'nearest' });
}

async function retryMenuProductTechCard() {
    const session = menuProductEditorSession;
    if (!session || session.loading || productSaveInFlight || menuAiReviewSaving) return;
    const wasDirty = menuProductEditorDirty();
    session.loading = true;
    session.loadError = false;
    setMenuProductEditorBusy(true);
    setMenuProductEditorStatus('Завантажуємо техкарту…');
    try {
        await hydrateTechCardForm(session.productId, session.source, 'kitchen', 'menu', { isCurrent: () => menuProductEditorSession === session });
        if (menuProductEditorSession !== session) return;
        if (!wasDirty) session.baseline = menuProductEditorSnapshot();
        setMenuProductEditorStatus();
    } catch (error) {
        if (menuProductEditorSession !== session) return;
        session.loadError = true;
        setMenuProductEditorStatus('Не вдалося завантажити техкарту. Повторіть завантаження перед збереженням.', true);
    } finally {
        if (menuProductEditorSession === session) { session.loading = false; setMenuProductEditorBusy(false); }
    }
}


function placeProductForm() {
    const form = document.getElementById('productForm');
    if (!form) return null;
    if (menuProductEditorSession) {
        document.querySelector('[data-menu-product-form-host]').append(form);
        return form;
    }
    groupMenuProductForm(false);
    if (!isParkProductsContext()) {
        const maysternyaPanel = document.getElementById('maysternyaPanel');
        const maysternyaGrid = document.getElementById('maysternyaProductsGrid');
        const targetParent = maysternyaGrid?.parentElement || maysternyaPanel;
        if (targetParent && maysternyaGrid && form.parentElement !== targetParent) {
            targetParent.insertBefore(form, maysternyaGrid);
        }
        return form;
    }
    if (activeProductTab === 'kitchen') {
        const kitchenPanel = document.getElementById('kitchenPanel');
        const kitchenGrid = document.getElementById('kitchenGrid');
        if (kitchenPanel && kitchenGrid && form.parentElement !== kitchenPanel) {
            kitchenPanel.insertBefore(form, kitchenGrid);
        }
        return form;
    }
    const programsPanel = document.getElementById('programsPanel');
    const productsGrid = document.getElementById('productsGrid');
    if (programsPanel && productsGrid && form.parentElement !== programsPanel) {
        programsPanel.insertBefore(form, productsGrid);
    }
    return form;
}

function setKitchenFormVisibility(domain, kitchenType) {
    const isKitchen = domain === 'kitchen';
    document.getElementById('pf-domain').value = isKitchen ? 'kitchen' : 'program';
    document.getElementById('pf-kitchen-type').value = isKitchen ? (kitchenType === 'menu' ? 'menu' : 'cake') : '';
    document.querySelectorAll('.product-kitchen-fields').forEach(field => {
        field.classList.toggle('hidden', !isKitchen);
    });
    document.querySelectorAll('.product-menu-fields').forEach(field => {
        field.classList.toggle('hidden', !(isKitchen && kitchenType === 'menu'));
    });
    document.querySelectorAll('.cake-decoration-field').forEach(field => {
        field.classList.toggle('hidden', !(isKitchen && kitchenType === 'cake'));
    });
    const aiEntry = document.querySelector('#productForm .menu-ai-entry');
    if (aiEntry && isKitchen && kitchenType === 'menu') {
        let actions = aiEntry.querySelector('[data-menu-ai-editor-actions]');
        if (!actions) {
            actions = document.createElement('div');
            actions.setAttribute('data-menu-ai-editor-actions', '');
            aiEntry.append(actions);
        }
        actions.innerHTML = renderKitchenMenuAiActions({ kitchenType: 'menu' }, canManageProducts());
    }
    const saveNextBtn = document.getElementById('saveProductNextBtn');
    if (saveNextBtn) saveNextBtn.style.display = isKitchen ? '' : 'none';
    renderAllergenChipsFromForm();
    syncTechCardModePanel();
}

function syncKitchenSubtypeFromForm() {
    const domain = document.getElementById('pf-domain')?.value === 'kitchen' ? 'kitchen' : 'program';
    if (domain !== 'kitchen') return;
    const kitchenType = document.getElementById('pf-category')?.value === 'menu' ? 'menu' : 'cake';
    setKitchenFormVisibility('kitchen', kitchenType);
}

const PRODUCT_WAREHOUSE_UNAVAILABLE = 'Склад не завантажився, тому техкарту не збережено. Перевірте звʼязок і повторіть.';

// A linked stock item that is missing from the list stays visible and selected.
function missingWarehouseOptionHtml(row = {}) {
    const stockId = String(row.stockId || '');
    if (!stockId || productWarehouseItems.some(item => String(item.id) === stockId)) return '';
    const name = row.stockName || row.label || `Позиція №${stockId}`;
    const note = productWarehouseItemsLoaded ? 'недоступний' : 'склад не завантажено';
    return `<option value="${escapeHtml(stockId)}">${escapeHtml(name)} (${note})</option>`;
}

function requireProductWarehouse() {
    return loadProductWarehouseItems().catch(() => {
        throw new Error(PRODUCT_WAREHOUSE_UNAVAILABLE);
    });
}

async function retryProductWarehouseLoad() {
    syncTechCardDraftsFromDom();
    try {
        await loadProductWarehouseItems();
    } catch (error) {
        showNotification('Склад досі не завантажується. Спробуйте трохи пізніше.', 'error');
    }
    renderTechCardIngredientRows();
}

async function loadProductWarehouseItems() {
    if (productWarehouseItemsLoaded) return productWarehouseItems;
    const data = await apiGetWarehouse({ all: true });
    // apiGetWarehouse turns a failed request into an empty list without `success`.
    // Never cache that as "the warehouse is empty": it would erase saved links.
    if (data?.success !== true && !data?.items?.length) {
        productWarehouseLoadFailed = true;
        throw new Error(PRODUCT_WAREHOUSE_UNAVAILABLE);
    }
    productWarehouseLoadFailed = false;
    productWarehouseItems = (data.items || [])
        .filter(item => item.isActive !== false)
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'uk'));
    productWarehouseItemsLoaded = true;
    return productWarehouseItems;
}

function normalizeTechCardDraftRow(row = {}, index = 0) {
    const stockId = row.stockId || row.stock_id || row.warehouseStockId || row.warehouse_stock_id || '';
    const warehouseItem = stockId
        ? productWarehouseItems.find(item => String(item.id) === String(stockId))
        : null;
    const quantity = Number(row.quantityPerUnit || row.quantity_per_unit || row.quantity || 1);
    const wastePercent = Number(row.wastePercent ?? row.waste_percent ?? 0);
    return {
        stockId: stockId ? String(stockId) : '',
        label: row.label || row.ingredientLabel || row.ingredient_label || row.stockName || warehouseItem?.name || '',
        quantity: Number.isFinite(quantity) && quantity > 0 ? Math.round(quantity) : 1,
        unit: row.unit || row.stockUnit || row.stock_unit || warehouseItem?.unit || '',
        wastePercent: Number.isFinite(wastePercent) && wastePercent >= 0 ? wastePercent : 0,
        notes: row.notes || '',
        sortOrder: Number(row.sortOrder || row.sort_order || ((index + 1) * 10)),
        stockName: row.stockName || row.stock_name || ''
    };
}

function syncTechCardDraftsFromDom() {
    const rows = Array.from(document.querySelectorAll('#pf-tech-card-rows .tech-card-row'));
    if (!rows.length) return techCardIngredientDrafts;
    const knownStockNames = new Map(techCardIngredientDrafts
        .filter(draft => draft.stockId && draft.stockName)
        .map(draft => [String(draft.stockId), draft.stockName]));
    techCardIngredientDrafts = rows.map((row, index) => normalizeTechCardDraftRow({
        stockId: row.querySelector('[data-tech-card-field="stockId"]')?.value || '',
        stockName: knownStockNames.get(String(row.querySelector('[data-tech-card-field="stockId"]')?.value || '')) || '',
        label: row.querySelector('[data-tech-card-field="label"]')?.value.trim() || '',
        quantity: row.querySelector('[data-tech-card-field="quantity"]')?.value || 1,
        unit: row.querySelector('[data-tech-card-field="unit"]')?.value.trim() || '',
        wastePercent: row.querySelector('[data-tech-card-field="wastePercent"]')?.value || 0,
        notes: row.querySelector('[data-tech-card-field="notes"]')?.value.trim() || '',
        sortOrder: (index + 1) * 10
    }, index));
    return techCardIngredientDrafts;
}

function renderTechCardIngredientRows() {
    const container = document.getElementById('pf-tech-card-rows');
    if (!container) return;
    if (!techCardIngredientDrafts.length) {
        container.innerHTML = '<div class="tech-card-empty">Додайте інгредієнти, які витрачаються на одну порцію.</div>';
        return;
    }

    const warehouseOptions = ['<option value="">Без складської привʼязки</option>']
        .concat(productWarehouseItems.map(item => {
            const location = item.locationName ? ` · ${escapeHtml(item.locationName)}` : '';
            const stockInfo = ` · ${Number(item.quantity || 0)} ${escapeHtml(item.unit || '')}`;
            return `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}${stockInfo}${location}</option>`;
        }))
        .join('');

    const warehouseNotice = productWarehouseLoadFailed
        ? `<div class="tech-card-warehouse-notice" role="alert">
            <span>Склад не завантажився. Звʼязки збережено, але змінити їх і зберегти техкарту зараз не можна.</span>
            <button type="button" class="btn-page-secondary" onclick="retryProductWarehouseLoad()">Повторити</button>
        </div>`
        : '';
    container.innerHTML = warehouseNotice + techCardIngredientDrafts.map((row, index) => `
        <div class="tech-card-row" data-tech-card-row="${index}">
            <label>
                Склад
                <select data-tech-card-field="stockId" onchange="updateTechCardIngredientRow(${index}, 'stockId', this.value)">
                    ${warehouseOptions}${missingWarehouseOptionHtml(row)}
                </select>
            </label>
            <label>
                Назва
                <input type="text" data-tech-card-field="label" value="${escapeHtml(row.label)}" placeholder="Інгредієнт">
            </label>
            <label>
                На 1 порцію
                <input type="number" data-tech-card-field="quantity" value="${Number(row.quantity || 1)}" min="1" step="1">
            </label>
            <label>
                Од.
                <input type="text" data-tech-card-field="unit" value="${escapeHtml(row.unit)}" placeholder="г / мл / шт">
            </label>
            <label>
                Втрати %
                <input type="number" data-tech-card-field="wastePercent" value="${Number(row.wastePercent || 0)}" min="0" max="500" step="0.1">
            </label>
            <label>
                Нотатка
                <input type="text" data-tech-card-field="notes" value="${escapeHtml(row.notes)}" placeholder="підготовка / заміна">
            </label>
            <div class="tech-card-row-actions" aria-label="Дії інгредієнта">
                <button type="button" onclick="moveTechCardIngredientRow(${index}, -1)" title="Вище">↑</button>
                <button type="button" onclick="moveTechCardIngredientRow(${index}, 1)" title="Нижче">↓</button>
                <button type="button" onclick="removeTechCardIngredientRow(${index})" title="Видалити">✕</button>
            </div>
        </div>
    `).join('');

    container.querySelectorAll('.tech-card-row').forEach((rowEl, index) => {
        const select = rowEl.querySelector('[data-tech-card-field="stockId"]');
        if (select) select.value = techCardIngredientDrafts[index]?.stockId || '';
    });
}

function isDetailedTechCardEnabled() {
    return !!document.getElementById('pf-tech-card-detailed')?.checked;
}

function syncTechCardModePanel() {
    const isMenu = document.getElementById('pf-domain')?.value === 'kitchen'
        && document.getElementById('pf-kitchen-type')?.value === 'menu';
    const modePanel = document.getElementById('pf-tech-card-mode-panel');
    const structured = document.getElementById('pf-tech-card-structured');
    const writeOff = document.getElementById('pf-tech-card-writeoff');
    const detailed = isMenu && isDetailedTechCardEnabled();

    if (modePanel) modePanel.classList.toggle('hidden', !isMenu);
    if (structured) structured.classList.toggle('hidden', !detailed);
    if (writeOff) writeOff.classList.toggle('hidden', !(detailed && document.getElementById('pf-id')?.value));

    if (detailed && !productWarehouseItemsLoaded) {
        loadProductWarehouseItems().then(renderTechCardIngredientRows).catch(() => renderTechCardIngredientRows());
    } else if (detailed) {
        renderTechCardIngredientRows();
    }
}

function addTechCardIngredientRow(row = {}) {
    syncTechCardDraftsFromDom();
    techCardIngredientDrafts.push(normalizeTechCardDraftRow(row, techCardIngredientDrafts.length));
    renderTechCardIngredientRows();
}

function updateTechCardIngredientRow(index, field, value) {
    syncTechCardDraftsFromDom();
    const row = techCardIngredientDrafts[index];
    if (!row) return;
    row[field] = value;
    if (field === 'stockId') {
        const warehouseItem = productWarehouseItems.find(item => String(item.id) === String(value));
        if (warehouseItem) {
            row.label = warehouseItem.name || row.label;
            row.unit = warehouseItem.unit || row.unit;
        }
    }
    renderTechCardIngredientRows();
}

function moveTechCardIngredientRow(index, delta) {
    syncTechCardDraftsFromDom();
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= techCardIngredientDrafts.length) return;
    const [row] = techCardIngredientDrafts.splice(index, 1);
    techCardIngredientDrafts.splice(nextIndex, 0, row);
    renderTechCardIngredientRows();
}

function removeTechCardIngredientRow(index) {
    syncTechCardDraftsFromDom();
    techCardIngredientDrafts.splice(index, 1);
    renderTechCardIngredientRows();
}

function collectTechCardIngredientRows() {
    syncTechCardDraftsFromDom();
    return techCardIngredientDrafts
        .map((row, index) => ({
            stockId: row.stockId ? Number(row.stockId) : null,
            label: row.label || '',
            quantity: Number(row.quantity || 0),
            unit: row.unit || '',
            wastePercent: Number(row.wastePercent || 0),
            notes: row.notes || '',
            sortOrder: (index + 1) * 10
        }))
        .filter(row => row.stockId || row.label || row.quantity || row.notes);
}

function getMenuAiElements() {
    return {
        modal: document.getElementById('productAiReviewModal'),
        productName: document.getElementById('productAiReviewProductName'),
        steps: document.getElementById('productAiReviewSteps'),
        body: document.getElementById('productAiReviewBody'),
        feedback: document.getElementById('productAiReviewFeedback'),
        status: document.getElementById('productAiReviewStatus'),
        approve: document.getElementById('productAiApproveBlockBtn'),
        regenerate: document.getElementById('productAiRegenerateBlockBtn'),
        apply: document.getElementById('productAiApplyBtn')
    };
}

function setMenuAiReviewStatus(message = '', type = '') {
    const status = document.getElementById('productAiReviewStatus');
    if (!status) return;
    status.textContent = message;
    status.dataset.type = type || '';
}

function setMenuAiReviewSaving(isSaving, label = '') {
    menuAiReviewSaving = Boolean(isSaving);
    const elements = getMenuAiElements();
    [elements.approve, elements.regenerate, elements.apply, elements.feedback].forEach(el => {
        if (el) el.disabled = menuAiReviewSaving;
    });
    if (elements.apply) elements.apply.textContent = isSaving ? (label || 'Зберігаємо...') : 'Застосувати й зберегти картку';
}

function collectCurrentMenuCardForAi() {
    return {
        businessContext: getProductApiBusinessContext(),
        productId: document.getElementById('pf-id')?.value || null,
        code: document.getElementById('pf-code')?.value.trim() || '',
        name: document.getElementById('pf-name')?.value.trim() || '',
        description: document.getElementById('pf-description')?.value.trim() || '',
        shortDescription: document.getElementById('pf-short-description')?.value.trim() || '',
        promoDescription: document.getElementById('pf-promo-description')?.value.trim() || '',
        menuSection: document.getElementById('pf-menu-section')?.value.trim() || '',
        weightValue: document.getElementById('pf-weight-value')?.value.trim() || '',
        servingUnit: document.getElementById('pf-serving-unit')?.value.trim() || '',
        price: parseInt(document.getElementById('pf-price')?.value, 10) || 0,
        priceVariantNote: document.getElementById('pf-price-variant-note')?.value.trim() || '',
        ingredients: document.getElementById('pf-ingredients')?.value.trim() || '',
        techCard: document.getElementById('pf-tech-card')?.value.trim() || '',
        allergens: getAllergensFromForm(),
        techCardRows: collectTechCardIngredientRows()
    };
}

function getMenuAiBlock(key) {
    if (!menuAiReviewState?.draft?.blocks) return null;
    return menuAiReviewState.draft.blocks[key] || null;
}

function getMenuAiProposal(key) {
    return getMenuAiBlock(key)?.proposal || {};
}

function getWarehouseOptionHtml(selectedId = '', label = '') {
    return ['<option value="">Без складської привʼязки</option>']
        .concat(productWarehouseItems.map(item => {
            const selected = String(selectedId || '') === String(item.id) ? ' selected' : '';
            const stockInfo = ` · ${Number(item.quantity || 0)} ${escapeHtml(item.unit || '')}`;
            const location = item.locationName ? ` · ${escapeHtml(item.locationName)}` : '';
            return `<option value="${escapeHtml(item.id)}"${selected}>${escapeHtml(item.name)}${stockInfo}${location}</option>`;
        }))
        .join('') + missingWarehouseOptionHtml({ stockId: selectedId, label }).replace('<option ', '<option selected ');
}

async function openMenuAiReviewWizard(options = {}) {
    if (!guardProductWrite('створювати AI-чернетки меню')) return;
    const domain = document.getElementById('pf-domain')?.value;
    const kitchenType = document.getElementById('pf-kitchen-type')?.value;
    if (domain !== 'kitchen' || kitchenType !== 'menu') {
        showNotification('AI-заповнення доступне тільки для меню-карток', 'error');
        return;
    }
    await loadProductWarehouseItems().catch(() => {});
    const currentCard = collectCurrentMenuCardForAi();
    const elements = getMenuAiElements();
    if (elements.productName) elements.productName.textContent = currentCard.name || currentCard.code || 'Нова меню-картка';
    if (menuProductEditorSession && typeof openModal === 'function') {
        openModal(elements.modal, document.activeElement, { onRequestClose: closeMenuAiReviewWizard, initialFocus: '#productAiReviewCloseBtn' });
        window.ModalLayer?.ensureTopLayer(elements.modal);
    } else elements.modal?.classList.remove('hidden');
    const requestedStep = MENU_AI_BLOCKS.some(block => block.key === options.initialStep)
        ? options.initialStep
        : 'nameDescription';
    if (elements.feedback && options.feedback) elements.feedback.value = options.feedback;
    setMenuAiReviewSaving(true, 'Готуємо чернетку...');
    setMenuAiReviewStatus('Готуємо AI-чернетку картки меню...', 'saving');
    try {
        const response = await apiGenerateProductMenuAiDraft({
            businessContext: getProductApiBusinessContext(),
            currentCard,
            blockKey: 'all',
            feedback: options.feedback || ''
        });
        if (!response?.success) {
            throw new Error(response?.error || 'AI draft failed');
        }
        menuAiReviewState = {
            currentStep: requestedStep,
            draft: response.draft,
            approvedBlocks: {},
            aiAvailable: response.aiAvailable !== false,
            initialFeedback: options.feedback || ''
        };
        renderMenuAiReviewWizard();
        setMenuAiReviewStatus(response.aiAvailable === false
            ? `AI недоступний: ${response.reason || 'використано fallback-чернетку з форми.'}`
            : 'Чернетку створено. Перевірте та підтвердьте блоки.', response.aiAvailable === false ? 'warning' : 'ready');
    } catch (err) {
        setMenuAiReviewStatus(err.message || 'Не вдалося створити AI-чернетку', 'error');
        showNotification('Не вдалося створити AI-чернетку меню', 'error');
    } finally {
        setMenuAiReviewSaving(false);
    }
}

function closeMenuAiReviewWizard() {
    if (menuAiReviewSaving) return;
    const modal = document.getElementById('productAiReviewModal');
    if (modal?._focusTrapHandler && typeof closeModal === 'function') closeModal(modal, { force: true });
    else modal?.classList.add('hidden');
    menuAiReviewState = null;
    setMenuAiReviewStatus('');
}

function captureCurrentMenuAiBlockEdits() {
    if (!menuAiReviewState) return;
    const key = menuAiReviewState.currentStep;
    const block = getMenuAiBlock(key);
    if (!block) return;
    block.proposal = readMenuAiBlockFromDom(key);
}

function setMenuAiStep(key) {
    if (!MENU_AI_BLOCKS.some(block => block.key === key) || !menuAiReviewState) return;
    captureCurrentMenuAiBlockEdits();
    menuAiReviewState.currentStep = key;
    renderMenuAiReviewWizard();
}

function renderMenuAiReviewWizard() {
    if (!menuAiReviewState) return;
    const elements = getMenuAiElements();
    const currentKey = menuAiReviewState.currentStep;
    if (elements.steps) {
        elements.steps.innerHTML = MENU_AI_BLOCKS.map(block => {
            const approved = Boolean(menuAiReviewState.approvedBlocks[block.key]);
            return `<button type="button" class="menu-ai-step${block.key === currentKey ? ' active' : ''}${approved ? ' approved' : ''}" data-menu-ai-step="${escapeHtml(block.key)}">${escapeHtml(block.label)}${approved ? ' ✓' : ''}</button>`;
        }).join('');
        elements.steps.querySelectorAll('[data-menu-ai-step]').forEach(button => {
            button.addEventListener('click', () => setMenuAiStep(button.dataset.menuAiStep));
        });
    }
    if (elements.body) {
        elements.body.innerHTML = renderMenuAiBlockBody(currentKey);
        wireMenuAiBlockBody(currentKey);
    }
    if (elements.feedback) elements.feedback.value = getMenuAiBlock(currentKey)?.feedback || menuAiReviewState.initialFeedback || '';
}

function renderMenuAiBlockBody(key) {
    const proposal = getMenuAiProposal(key);
    if (key === 'nameDescription') {
        return `
            <div class="menu-ai-grid">
                <div class="menu-ai-field"><label for="menuAiName">Назва</label><input id="menuAiName" type="text" value="${escapeHtml(proposal.name || '')}"></div>
                <div class="menu-ai-field"><label for="menuAiShortDescription">Короткий опис</label><input id="menuAiShortDescription" type="text" value="${escapeHtml(proposal.shortDescription || '')}"></div>
                <div class="menu-ai-field"><label for="menuAiDescription">Опис</label><textarea id="menuAiDescription">${escapeHtml(proposal.description || '')}</textarea></div>
                <div class="menu-ai-field"><label for="menuAiPromoDescription">Promo опис</label><textarea id="menuAiPromoDescription">${escapeHtml(proposal.promoDescription || '')}</textarea></div>
            </div>
        `;
    }
    if (key === 'allergens') {
        const allergens = normalizeAllergenItems(proposal.allergens || []);
        const selectedKeys = new Set(allergens.map(item => item.key));
        const custom = allergens.filter(item => item.key.startsWith('custom:')).map(item => item.label).join(', ');
        return `
            <div class="menu-ai-allergen-list">
                ${MENU_ALLERGEN_OPTIONS.map(item => `
                    <label class="menu-ai-allergen-option">
                        <input type="checkbox" data-ai-allergen-key="${escapeHtml(item.key)}" ${selectedKeys.has(item.key) ? 'checked' : ''}>
                        <span>${escapeHtml(item.label)}</span>
                    </label>
                `).join('')}
            </div>
            <div class="menu-ai-field">
                <label for="menuAiCustomAllergens">Інші алергени</label>
                <input id="menuAiCustomAllergens" type="text" value="${escapeHtml(custom)}" placeholder="через кому">
            </div>
        `;
    }
    if (key === 'ingredients') {
        const rows = Array.isArray(proposal.ingredients) && proposal.ingredients.length
            ? proposal.ingredients
            : [{ stockId: '', label: '', quantity: 1, unit: 'г', notes: '' }];
        return `
            <p class="menu-ai-block-hint">Складська привʼязка лишається явною. Рядки без складу збережуться як підготовка, але не спишуться автоматично.</p>
            <div id="menuAiIngredientRows" class="menu-ai-ingredient-rows">
                ${rows.map((row, index) => renderMenuAiIngredientRow(row, index)).join('')}
            </div>
            <button type="button" id="menuAiAddIngredientBtn" class="menu-ai-inline-btn">+ Додати рядок</button>
        `;
    }
    return `
        <div class="menu-ai-grid">
            <div class="menu-ai-field"><label for="menuAiSuggestedPrice">Рекомендована ціна</label><input id="menuAiSuggestedPrice" type="number" min="0" step="1" value="${Number(proposal.suggestedPrice || 0)}"></div>
            <div class="menu-ai-field"><label for="menuAiEstimatedCost">Оцінка собівартості</label><input id="menuAiEstimatedCost" type="number" min="0" step="1" value="${proposal.estimatedCost === null || proposal.estimatedCost === undefined ? '' : Number(proposal.estimatedCost || 0)}"></div>
            <div class="menu-ai-field"><label for="menuAiPriceVariantNote">Варіанти / ціна</label><textarea id="menuAiPriceVariantNote">${escapeHtml(proposal.priceVariantNote || '')}</textarea></div>
            <div class="menu-ai-field"><label for="menuAiCostNote">Коментар до оцінки</label><textarea id="menuAiCostNote">${escapeHtml(proposal.note || '')}</textarea></div>
        </div>
    `;
}

function renderMenuAiIngredientRow(row = {}, index = 0) {
    return `
        <div class="menu-ai-ingredient-row" data-menu-ai-ingredient-row="${index}">
            <label>Склад<select data-ai-ingredient-field="stockId">${getWarehouseOptionHtml(row.stockId || row.warehouseStockId || '', row.label || row.name || '')}</select></label>
            <label>Назва<input type="text" data-ai-ingredient-field="label" value="${escapeHtml(row.label || row.ingredientLabel || '')}"></label>
            <label>Грами<input type="number" min="1" step="1" data-ai-ingredient-field="quantity" value="${Number(row.quantity || row.quantityPerUnit || 1)}"></label>
            <label>Од.<input type="text" data-ai-ingredient-field="unit" value="${escapeHtml(row.unit || 'г')}"></label>
            <label>Нотатка<input type="text" data-ai-ingredient-field="notes" value="${escapeHtml(row.notes || '')}"></label>
            <button type="button" class="menu-ai-inline-btn" data-ai-remove-ingredient="${index}">×</button>
        </div>
    `;
}

function wireMenuAiBlockBody(key) {
    if (key !== 'ingredients') return;
    document.getElementById('menuAiAddIngredientBtn')?.addEventListener('click', () => {
        const proposal = getMenuAiProposal('ingredients');
        proposal.ingredients = readMenuAiIngredientRows();
        proposal.ingredients.push({ stockId: '', label: '', quantity: 1, unit: 'г', notes: '' });
        renderMenuAiReviewWizard();
    });
    document.querySelectorAll('[data-ai-remove-ingredient]').forEach(button => {
        button.addEventListener('click', () => {
            const index = Number(button.dataset.aiRemoveIngredient);
            const proposal = getMenuAiProposal('ingredients');
            proposal.ingredients = readMenuAiIngredientRows().filter((_, rowIndex) => rowIndex !== index);
            renderMenuAiReviewWizard();
        });
    });
    document.querySelectorAll('[data-ai-ingredient-field="stockId"]').forEach(select => {
        select.addEventListener('change', () => {
            const row = select.closest('[data-menu-ai-ingredient-row]');
            const warehouseItem = productWarehouseItems.find(item => String(item.id) === String(select.value));
            if (!row || !warehouseItem) return;
            const label = row.querySelector('[data-ai-ingredient-field="label"]');
            const unit = row.querySelector('[data-ai-ingredient-field="unit"]');
            if (label && !label.value.trim()) label.value = warehouseItem.name || '';
            if (unit && !unit.value.trim()) unit.value = warehouseItem.unit || '';
        });
    });
}

function readMenuAiIngredientRows() {
    return Array.from(document.querySelectorAll('[data-menu-ai-ingredient-row]')).map((row, index) => ({
        stockId: row.querySelector('[data-ai-ingredient-field="stockId"]')?.value || '',
        label: row.querySelector('[data-ai-ingredient-field="label"]')?.value.trim() || '',
        quantity: parseInt(row.querySelector('[data-ai-ingredient-field="quantity"]')?.value, 10) || 1,
        unit: row.querySelector('[data-ai-ingredient-field="unit"]')?.value.trim() || 'г',
        notes: row.querySelector('[data-ai-ingredient-field="notes"]')?.value.trim() || '',
        sortOrder: (index + 1) * 10
    })).filter(row => row.stockId || row.label);
}

function readMenuAiBlockFromDom(key) {
    if (key === 'nameDescription') {
        return {
            name: document.getElementById('menuAiName')?.value.trim() || '',
            shortDescription: document.getElementById('menuAiShortDescription')?.value.trim() || '',
            description: document.getElementById('menuAiDescription')?.value.trim() || '',
            promoDescription: document.getElementById('menuAiPromoDescription')?.value.trim() || ''
        };
    }
    if (key === 'allergens') {
        const selected = Array.from(document.querySelectorAll('[data-ai-allergen-key]:checked'))
            .map(input => MENU_ALLERGEN_OPTIONS.find(item => item.key === input.dataset.aiAllergenKey))
            .filter(Boolean);
        const custom = normalizeAllergenItems(document.getElementById('menuAiCustomAllergens')?.value || '');
        return { allergens: normalizeAllergenItems([...selected, ...custom]) };
    }
    if (key === 'ingredients') {
        return { ingredients: readMenuAiIngredientRows() };
    }
    return {
        suggestedPrice: parseInt(document.getElementById('menuAiSuggestedPrice')?.value, 10) || 0,
        estimatedCost: parseInt(document.getElementById('menuAiEstimatedCost')?.value, 10) || null,
        priceVariantNote: document.getElementById('menuAiPriceVariantNote')?.value.trim() || '',
        note: document.getElementById('menuAiCostNote')?.value.trim() || ''
    };
}

function approveMenuAiBlock() {
    if (!guardProductWrite('редагувати AI-чернетки меню')) return;
    if (!menuAiReviewState) return;
    captureCurrentMenuAiBlockEdits();
    const key = menuAiReviewState.currentStep;
    menuAiReviewState.approvedBlocks[key] = {
        key,
        status: 'approved',
        approvedAt: new Date().toISOString(),
        data: getMenuAiProposal(key)
    };
    const block = getMenuAiBlock(key);
    if (block) block.status = 'approved';
    const next = MENU_AI_BLOCKS.find(item => !menuAiReviewState.approvedBlocks[item.key]);
    menuAiReviewState.currentStep = next?.key || key;
    renderMenuAiReviewWizard();
    setMenuAiReviewStatus(next ? 'Блок підтверджено. Перевірте наступний.' : 'Усі блоки підтверджено. Можна застосувати картку.', 'ready');
}

async function regenerateMenuAiBlock() {
    if (!guardProductWrite('редагувати AI-чернетки меню')) return;
    if (!menuAiReviewState || menuAiReviewSaving) return;
    captureCurrentMenuAiBlockEdits();
    const key = menuAiReviewState.currentStep;
    const feedback = document.getElementById('productAiReviewFeedback')?.value.trim() || '';
    setMenuAiReviewSaving(true, 'Перегенеровуємо...');
    setMenuAiReviewStatus('Оновлюємо поточний блок...', 'saving');
    try {
        const response = await apiGenerateProductMenuAiDraft({
            businessContext: getProductApiBusinessContext(),
            currentCard: collectCurrentMenuCardForAi(),
            blockKey: key,
            feedback,
            draft: menuAiReviewState.draft
        });
        if (!response?.success) throw new Error(response?.error || 'AI regeneration failed');
        menuAiReviewState.draft = response.draft;
        delete menuAiReviewState.approvedBlocks[key];
        renderMenuAiReviewWizard();
        setMenuAiReviewStatus(response.aiAvailable === false
            ? `Блок оновлено fallback-логікою: ${response.reason || 'AI недоступний.'}`
            : 'Блок оновлено. Перевірте його перед підтвердженням.', response.aiAvailable === false ? 'warning' : 'ready');
    } catch (err) {
        setMenuAiReviewStatus(err.message || 'Не вдалося перегенерувати блок', 'error');
    } finally {
        setMenuAiReviewSaving(false);
    }
}

function applyMenuAiApprovedBlocksToForm() {
    const blocks = menuAiReviewState?.approvedBlocks || {};
    const nameData = blocks.nameDescription?.data || {};
    if (nameData.name) document.getElementById('pf-name').value = nameData.name;
    if (nameData.description) document.getElementById('pf-description').value = nameData.description;
    if (nameData.shortDescription) document.getElementById('pf-short-description').value = nameData.shortDescription;
    if (nameData.promoDescription) document.getElementById('pf-promo-description').value = nameData.promoDescription;

    const allergenData = blocks.allergens?.data || {};
    setAllergensFormValue(allergenData.allergens || []);

    const ingredientData = blocks.ingredients?.data || {};
    const rows = Array.isArray(ingredientData.ingredients) ? ingredientData.ingredients : [];
    if (rows.length) {
        const detailedCheckbox = document.getElementById('pf-tech-card-detailed');
        if (detailedCheckbox) detailedCheckbox.checked = true;
        techCardIngredientDrafts = rows.map((row, index) => normalizeTechCardDraftRow({
            stockId: row.stockId,
            label: row.label,
            quantity: row.quantity,
            unit: row.unit || 'г',
            notes: row.notes,
            sortOrder: (index + 1) * 10
        }, index));
        document.getElementById('pf-ingredients').value = rows.map(row => row.label).filter(Boolean).join(', ');
        syncTechCardModePanel();
    }

    const priceData = blocks.priceCost?.data || {};
    if (Number(priceData.suggestedPrice || 0) > 0) document.getElementById('pf-price').value = Number(priceData.suggestedPrice || 0);
    if (priceData.priceVariantNote) document.getElementById('pf-price-variant-note').value = priceData.priceVariantNote;

    const codeInput = document.getElementById('pf-code');
    const nameValue = document.getElementById('pf-name')?.value.trim() || '';
    if (codeInput && !codeInput.value.trim() && nameValue) {
        codeInput.value = `MENU${String(Date.now()).slice(-6)}`;
    }
}

async function applyMenuAiReviewFinal() {
    if (!guardProductWrite('застосовувати AI-чернетки меню')) return;
    if (!menuAiReviewState || menuAiReviewSaving) return;
    captureCurrentMenuAiBlockEdits();
    const missing = MENU_AI_BLOCKS.filter(block => !menuAiReviewState.approvedBlocks[block.key]);
    if (missing.length) {
        setMenuAiReviewStatus(`Підтвердіть блоки перед збереженням: ${missing.map(item => item.label).join(', ')}`, 'error');
        return;
    }
    applyMenuAiApprovedBlocksToForm();
    setMenuAiReviewSaving(true, 'Зберігаємо картку...');
    setMenuAiReviewStatus('Застосовуємо підтверджені блоки до картки меню...', 'saving');
    try {
        const saved = await saveProduct({ keepOpen: true, silent: true });
        if (!saved?.success || !saved.savedProductId) {
            throw new Error(saved?.error || 'Не вдалося зберегти меню-картку');
        }
        const draft = {
            ...(menuAiReviewState.draft || {}),
            status: 'applied',
            appliedAt: new Date().toISOString()
        };
        const draftResult = await apiSaveProductMenuAiDraft(saved.savedProductId, {
            businessContext: getProductApiBusinessContext(),
            status: 'applied',
            draft,
            approvedBlocks: menuAiReviewState.approvedBlocks
        });
        if (!draftResult || draftResult.success === false) {
            throw new Error('Страву збережено, але AI-чернетку — ні. Повторіть підтвердження.');
        }
        showNotification('AI-картку меню підтверджено і збережено', 'success');
        setMenuAiReviewSaving(false);
        closeMenuAiReviewWizard();
        closeProductForm({ force: true });
        await loadProducts();
    } catch (err) {
        setMenuAiReviewStatus(err.message || 'Не вдалося застосувати AI-картку', 'error');
        showNotification(err.message || 'Не вдалося застосувати AI-картку', 'error');
    } finally {
        setMenuAiReviewSaving(false);
    }
}

async function hydrateTechCardForm(productId, product, domain, kitchenType, options = {}) {
    techCardLoadedProductId = productId || null;
    productFormFocusWriteOff = !!options.focusWriteOff;
    const isMenu = domain === 'kitchen' && kitchenType === 'menu';
    const checkbox = document.getElementById('pf-tech-card-detailed');
    const resultEl = document.getElementById('pf-tech-writeoff-result');
    if (resultEl) resultEl.innerHTML = '';

    if (!isMenu) {
        techCardIngredientDrafts = [];
        if (checkbox) checkbox.checked = false;
        syncTechCardModePanel();
        return;
    }

    const businessContext = getProductApiBusinessContext();
    await loadProductWarehouseItems().catch(() => {});
    if (options.isCurrent && !options.isCurrent()) return;
    let mode = product?.techCardMode || 'simple';
    let rows = [];
    if (productId) {
        const response = await apiGetProductTechCard(productId, { businessContext });
        if (options.isCurrent && !options.isCurrent()) return;
        if (menuProductEditorSession && !response?.success) throw new Error('Tech card unavailable');
        if (response?.success && response.techCard) {
            mode = response.techCard.mode || mode;
            rows = response.techCard.ingredients || [];
        }
    }
    techCardIngredientDrafts = rows.map(normalizeTechCardDraftRow);
    if (checkbox) checkbox.checked = mode === 'detailed';
    syncTechCardModePanel();

    if (productFormFocusWriteOff && checkbox?.checked) {
        document.getElementById('pf-tech-card-writeoff')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        document.getElementById('pf-tech-writeoff-units')?.focus();
    }
}

async function saveProductTechCardIfNeeded(productId, domain, kitchenType) {
    if (domain !== 'kitchen' || kitchenType !== 'menu') return { success: true };
    const detailed = isDetailedTechCardEnabled();
    const payload = {
        businessContext: getProductApiBusinessContext(),
        techCardMode: detailed ? 'detailed' : 'simple'
    };

    if (detailed) {
        const rows = collectTechCardIngredientRows();
        if (!rows.length) {
            showNotification('Детальна техкарта потребує хоча б один інгредієнт', 'error');
            return { success: false };
        }
        const invalid = rows.find(row => (!row.stockId && !row.label) || !Number.isInteger(row.quantity) || row.quantity <= 0 || row.wastePercent < 0 || row.wastePercent > 500);
        if (invalid) {
            showNotification('Перевірте склад, кількість і втрати у техкарті', 'error');
            return { success: false };
        }
        payload.ingredients = rows;
    }

    const result = await apiUpdateProductTechCard(productId, payload);
    if (!result?.success) {
        showNotification(result?.error || 'Не вдалося зберегти детальну техкарту', 'error');
        return { success: false };
    }
    return result;
}

async function submitTechCardWriteOff() {
    if (!guardProductWrite('списувати склад')) return;
    const id = document.getElementById('pf-id')?.value;
    if (!id) {
        showNotification('Спочатку збережіть меню-позицію', 'error');
        return;
    }
    const units = parseInt(document.getElementById('pf-tech-writeoff-units')?.value, 10);
    const reason = document.getElementById('pf-tech-writeoff-reason')?.value.trim() || 'Списання по детальній техкарті';
    const resultEl = document.getElementById('pf-tech-writeoff-result');
    if (!units || units <= 0) {
        showNotification('Вкажіть кількість порцій для списання', 'error');
        return;
    }

    const saved = await saveProductTechCardIfNeeded(id, 'kitchen', 'menu');
    if (!saved?.success) return;

    if (resultEl) resultEl.textContent = 'Списуємо склад...';
    const result = await apiWriteOffProductTechCard(id, {
        businessContext: getProductApiBusinessContext(),
        units,
        reason
    });

    if (!result?.success) {
        const details = (result?.insufficient || result?.incomplete || [])
            .map(item => item.name || item.label || item.stockName)
            .filter(Boolean)
            .join(', ');
        if (resultEl) resultEl.textContent = details ? `${result.error}: ${details}` : (result?.error || 'Помилка списання');
        showNotification(result?.error || 'Не вдалося списати склад', 'error');
        return;
    }

    const consumed = result.consumed || [];
    const lowStock = result.procurementSignals || [];
    const resultHtml = `
        <div class="kitchen-consumption-list">
            ${consumed.map(item => `
                <div class="kitchen-consumption-item">
                    <span>${escapeHtml(item.name)}</span>
                    <span>-${Number(item.quantity || 0)} ${escapeHtml(item.unit || '')} · залишок ${Number(item.remainingQuantity || 0)}</span>
                </div>
            `).join('')}
        </div>
        ${lowStock.length ? `<small>Є сигнал на закупку: ${lowStock.map(item => escapeHtml(item.name)).join(', ')}</small>` : ''}
    `;
    if (resultEl) {
        resultEl.innerHTML = resultHtml;
    }
    showNotification(`Списано склад для ${units} порц.`, 'success');
    await loadProducts();
    await hydrateTechCardForm(id, allProducts.find(item => item.id === id), 'kitchen', 'menu', { focusWriteOff: true });
    const freshResultEl = document.getElementById('pf-tech-writeoff-result');
    if (freshResultEl) freshResultEl.innerHTML = resultHtml;
}

function renderProductFormIconGeneration(product = null, domain = 'program') {
    const panel = document.getElementById('programIconGenerationPanel');
    if (!panel) return;
    const isProgram = domain === 'program' && product?.id;
    panel.classList.toggle('hidden', !isProgram);
    if (!isProgram) {
        panel.innerHTML = '';
        return;
    }
    panel.innerHTML = renderProgramIconPanel(product, canManageProducts());
}

async function startProductIconGeneration(productId) {
    if (!guardProductWrite('генерувати AI-іконку програми')) return;
    if (!productId || productIconGenerationInFlight.has(productId)) return;
    const product = allProducts.find(item => item.id === productId);
    if (!product) {
        showNotification('Програму не знайдено в поточному списку', 'error');
        return;
    }
    if (getProductDomain(product) !== 'program') {
        showNotification('AI-іконки доступні тільки для програм', 'error');
        return;
    }

    productIconGenerationInFlight.add(productId);
    renderProducts();
    renderProductFormIconGeneration(product, getProductDomain(product));
    try {
        const result = await apiGenerateProductProgramIcon(productId, { businessContext: getProductApiBusinessContext() });
        if (result?.product) updateProductInState(result.product);
        if (!result?.success) {
            showNotification(result?.error || 'Не вдалося запустити AI-іконку', 'error');
            productIconGenerationInFlight.delete(productId);
            renderProducts();
            renderProductFormIconGeneration(allProducts.find(item => item.id === productId), 'program');
            return;
        }
        if (result.done || result.status === 'succeeded') {
            productIconGenerationInFlight.delete(productId);
            showNotification('AI-іконку збережено у програмі', 'success');
            renderProducts();
            renderProductFormIconGeneration(allProducts.find(item => item.id === productId), 'program');
            return;
        }
        showNotification(result.deduped ? 'AI-іконка вже генерується' : 'Генерацію AI-іконки запущено', 'success');
        renderProducts();
        renderProductFormIconGeneration(allProducts.find(item => item.id === productId), 'program');
        pollProductIconGeneration(productId, 0);
    } catch (err) {
        productIconGenerationInFlight.delete(productId);
        showNotification(err.message || 'Не вдалося запустити AI-іконку', 'error');
        renderProducts();
        renderProductFormIconGeneration(allProducts.find(item => item.id === productId), 'program');
    }
}

async function pollProductIconGeneration(productId, attempt = 0) {
    const maxAttempts = 18;
    try {
        const result = await apiGetProductProgramIconStatus(productId, { businessContext: getProductApiBusinessContext() });
        if (result?.product) updateProductInState(result.product);
        const latest = allProducts.find(item => item.id === productId);
        renderProducts();
        renderProductFormIconGeneration(latest, 'program');

        const productStatus = result?.product?.iconGenerationStatus;
        const status = result?.status || productStatus;
        if (status === 'failed' || productStatus === 'failed' || (result?.done === true && result.success === false)) {
            productIconGenerationInFlight.delete(productId);
            showNotification('Генерація AI-іконки завершилась помилкою', 'error');
            renderProducts();
            renderProductFormIconGeneration(allProducts.find(item => item.id === productId), 'program');
            return;
        }
        if (result?.success === true && status === 'succeeded') {
            productIconGenerationInFlight.delete(productId);
            showNotification('AI-іконку збережено у програмі', 'success');
            renderProducts();
            renderProductFormIconGeneration(allProducts.find(item => item.id === productId), 'program');
            return;
        }
        if (attempt >= maxAttempts || result?.done === true) {
            productIconGenerationInFlight.delete(productId);
            const message = result?.success === true && status === 'pending'
                ? 'AI-іконка ще генерується.'
                : 'Не вдалося перевірити статус AI-іконки. Результат невідомий.';
            showNotification(message, 'warning');
            renderProducts();
            renderProductFormIconGeneration(allProducts.find(item => item.id === productId), 'program');
            return;
        }
        window.setTimeout(() => pollProductIconGeneration(productId, attempt + 1), 5000);
    } catch (err) {
        productIconGenerationInFlight.delete(productId);
        showNotification(err.message || 'Не вдалося перевірити статус AI-іконки', 'error');
        renderProducts();
        renderProductFormIconGeneration(allProducts.find(item => item.id === productId), 'program');
    }
}

async function openProgramIconSettingsModal() {
    if (!canManageProgramIconSettings()) {
        showNotification('Немає доступу до налаштувань AI-іконок програм', 'error');
        return false;
    }
    if (!guardProductWrite('налаштовувати AI-іконки програм')) return;
    const modal = document.getElementById('programIconSettingsModal');
    if (!modal) return;
    modal.classList.remove('hidden');
    setProgramIconSettingsStatus('Завантажуємо налаштування…', '');
    const result = await apiGetProgramIconSettings();
    if (!result?.success) {
        setProgramIconSettingsStatus(result?.error || 'Не вдалося завантажити налаштування', 'error');
        return;
    }
    productIconSettingsCache = result;
    fillProgramIconModelOptions(result.imageModelOptions || []);
    fillProgramIconSettingsForm(result.settings || {});
    const meta = document.getElementById('programIconSettingsMeta');
    if (meta) {
        const ready = result.providerReady ? 'сервіс підключено' : 'сервіс не підключено';
        meta.textContent = `${result.provider || 'openrouter'} · ${result.model || 'openai/gpt-5-image-mini'} · опис: ${result.promptModel || 'openai/gpt-5.4-nano'} · ${ready}`;
    }
    setProgramIconSettingsStatus('Налаштування готові до редагування.', 'success');
}

function closeProgramIconSettingsModal() {
    document.getElementById('programIconSettingsModal')?.classList.add('hidden');
}

function fillProgramIconSettingsForm(settings = {}) {
    const fields = {
        programIconImageProvider: settings.imageProvider || 'auto',
        programIconImageModel: settings.imageModel || '',
        programIconPromptModel: settings.promptModel || 'openai/gpt-5.4-nano',
        programIconSystemInstructions: settings.systemInstructions,
        programIconUserTemplate: settings.userTemplate,
        programIconStyleRules: settings.styleRules,
        programIconFallbackTemplate: settings.fallbackTemplate
    };
    Object.entries(fields).forEach(([id, value]) => {
        const el = document.getElementById(id);
        if (el) el.value = value || '';
    });
}

function fillProgramIconModelOptions(options = []) {
    const list = document.getElementById('programIconImageModelOptions');
    if (!list || !Array.isArray(options) || !options.length) return;
    list.innerHTML = options.map(option => `<option value="${escapeHtml(option.value || '')}">${escapeHtml(option.label || option.value || '')}</option>`).join('');
}

function readProgramIconSettingsForm() {
    return {
        imageProvider: document.getElementById('programIconImageProvider')?.value || 'auto',
        imageModel: document.getElementById('programIconImageModel')?.value || '',
        promptModel: document.getElementById('programIconPromptModel')?.value || '',
        systemInstructions: document.getElementById('programIconSystemInstructions')?.value || '',
        userTemplate: document.getElementById('programIconUserTemplate')?.value || '',
        styleRules: document.getElementById('programIconStyleRules')?.value || '',
        fallbackTemplate: document.getElementById('programIconFallbackTemplate')?.value || ''
    };
}

function resetProgramIconSettingsModal() {
    fillProgramIconSettingsForm(productIconSettingsCache?.defaults || productIconSettingsCache?.settings || {});
    setProgramIconSettingsStatus('Повернули безпечні дефолти. Натисніть «Зберегти», щоб застосувати.', 'warning');
}

function setProgramIconSettingsStatus(message, type = '') {
    const el = document.getElementById('programIconSettingsStatus');
    if (!el) return;
    el.textContent = message || '';
    el.dataset.status = type || '';
}

async function saveProgramIconSettingsFromModal() {
    if (!canManageProgramIconSettings()) {
        showNotification('Немає доступу до налаштувань AI-іконок програм', 'error');
        return false;
    }
    if (!guardProductWrite('налаштовувати AI-іконки програм')) return;
    if (productIconSettingsSaving) return;
    productIconSettingsSaving = true;
    const saveBtn = document.getElementById('programIconSettingsSaveBtn');
    if (saveBtn) saveBtn.disabled = true;
    setProgramIconSettingsStatus('Зберігаємо…', '');
    try {
        const result = await apiUpdateProgramIconSettings(readProgramIconSettingsForm());
        if (!result?.success) {
            const errors = Array.isArray(result?.errors) && result.errors.length ? result.errors.join('; ') : result?.error;
            setProgramIconSettingsStatus(errors || 'Налаштування не збережено', 'error');
            return;
        }
        productIconSettingsCache = { ...(productIconSettingsCache || {}), settings: result.settings };
        fillProgramIconSettingsForm(result.settings || {});
        setProgramIconSettingsStatus('Налаштування AI-іконок збережено.', 'success');
        showNotification('Налаштування AI-іконок збережено', 'success');
    } finally {
        productIconSettingsSaving = false;
        if (saveBtn) saveBtn.disabled = false;
    }
}

function plainProductFormSnapshot() {
    syncTechCardDraftsFromDom();
    const form = document.getElementById('productForm');
    return JSON.stringify([Array.from(form.querySelectorAll('input, select, textarea'))
        .filter(field => !field.closest('#programIconGenerationPanel'))
        .map(field => [field.id || field.dataset.techCardField, field.type === 'checkbox' ? field.checked : field.value]), techCardIngredientDrafts]);
}

function plainProductFormDirty() {
    return Boolean(productFormSession?.baseline) && productFormSession.baseline !== plainProductFormSnapshot();
}

function productFormNeedsDiscard() {
    return Boolean(menuProductEditorSession) || plainProductFormDirty();
}

function beginPlainProductForm(product, trigger) {
    productFormSession = { productId: product?.id || '', trigger, baseline: null, discardPromise: null };
    const form = document.getElementById('productForm');
    if (!form.dataset.plainFormBound) {
        form.dataset.plainFormBound = 'true';
        window.addEventListener('beforeunload', event => {
            if (!menuProductEditorSession && plainProductFormDirty()) { event.preventDefault(); event.returnValue = ''; }
        });
    }
    return productFormSession;
}

function confirmPlainProductFormDiscard() {
    const session = productFormSession;
    if (session.discardPromise) return session.discardPromise;
    session.discardPromise = (async () => {
        if (productSaveInFlight) {
            showNotification('Дочекайтесь завершення збереження', 'warning');
            return false;
        }
        const discard = typeof confirmModal === 'function' && await confirmModal('Є незбережені зміни. Закрити форму без збереження?', {
            type: 'warning', okText: 'Закрити без збереження', cancelText: 'Повернутись'
        });
        if (!discard) return false;
        if (productFormSession !== session) return true;
        return closeProductForm({ force: true });
    })().finally(() => { session.discardPromise = null; });
    return session.discardPromise;
}

function restorePlainProductFormFocus(session) {
    const card = [...document.querySelectorAll('.program-card[data-id], .maysternya-product-card[data-id]')]
        .find(item => item.dataset.id === String(session.productId));
    const target = session.trigger?.isConnected && session.trigger !== document.body
        ? session.trigger
        : card?.querySelector('.product-tools:not([open]) > summary, .card-actions button') || document.getElementById('addProductBtn');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'nearest' });
}

async function openProductForm(productId = null, options = {}) {
    if (!guardProductWrite(productId ? 'редагувати продукти' : 'створювати продукти')) return false;
    if (productSaveInFlight || menuAiReviewSaving || productFormOpening) return false;
    const product = productId ? allProducts.find(item => item.id === productId) : null;
    if (productId && !product) return false;
    const isMenu = product ? getProductDomain(product) === 'kitchen' && getKitchenType(product) === 'menu'
        : isParkProductsContext() && activeProductTab === 'kitchen' && activeKitchenTab === 'menu';
    if (menuProductEditorSession?.productId === (productId || '') && menuProductEditorSession.context === getProductApiBusinessContext()) {
        focusMenuProductField('pf-name'); return true;
    }
    if (productFormNeedsDiscard() && !(await closeProductForm())) return false;
    const opening = {};
    const trigger = options.trigger || document.activeElement;
    productFormOpening = opening;
    const session = isMenu ? beginMenuProductEditor(product, options) : null;
    const plain = isMenu ? null : beginPlainProductForm(product, trigger);
    const isCurrent = () => productFormOpening === opening && (!session || menuProductEditorSession === session);
    try {
        await populateProductForm(productId, { ...options, isCurrent });
        if (!isCurrent()) return false;
        if (session) {
            session.baseline = menuProductEditorSnapshot();
            setMenuProductEditorStatus();
        } else {
            plain.baseline = plainProductFormSnapshot();
            document.getElementById('pf-name')?.focus({ preventScroll: true });
        }
        return true;
    } catch (error) {
        if (!isCurrent()) return false;
        if (plain) plain.baseline = plainProductFormSnapshot();
        if (session) {
            session.loadError = true;
            session.baseline = menuProductEditorSnapshot();
            setMenuProductEditorStatus('Не вдалося завантажити техкарту. Повторіть завантаження перед збереженням.', true);
        } else showNotification('Не вдалося завантажити форму продукту', 'error');
        return false;
    } finally {
        if (isCurrent() && session) {
            session.loading = false;
            setMenuProductEditorBusy(false);
            if (options.focusWriteOff) {
                document.querySelector('[data-menu-form-group="additional"]').open = true;
                focusMenuProductField('pf-tech-writeoff-units');
            } else focusMenuProductField('pf-name');
        }
        if (productFormOpening === opening) productFormOpening = false;
    }
}

// The same line as in services/menuPortions.js: goods with such a unit are sold by tenths unless a person chooses otherwise.
const MEASURED_UNIT = /^(?:(?:грн|₴)\s*\/\s*|\/\s*|(?:ціна\s+)?за\s+)?(?:\d+(?:[,.]\d+)?\s*)?(?:кг|кіло|кілограм\p{L}*|г|гр|грам\p{L}*|мг|л|літр\p{L}*|мл|мілілітр\p{L}*)\.?$/iu;
let productPortionUnit = '';
let productPortionChosen = false;

function productPortionDefault(unit) {
    return MEASURED_UNIT.test(String(unit || '').trim()) ? '0.1' : '1';
}

// The form always sends what it shows, so a new unit brings its own default while nobody has touched the choice.
function syncProductPortionWithUnit() {
    const unit = document.getElementById('pf-serving-unit').value;
    const suggested = productPortionDefault(unit);
    if (!productPortionChosen && suggested !== productPortionDefault(productPortionUnit)) {
        document.getElementById('pf-portion-step').value = suggested;
        updateProductPortionHint();
    }
    productPortionUnit = unit;
}

// A part of the dish may cost kopecks, and a booking with such a sum is not saved: warn while the card is open.
function updateProductPortionHint() {
    const hint = document.getElementById('pf-portion-hint');
    if (!hint) return;
    const step = Number(document.getElementById('pf-portion-step').value) || 1;
    const price = Number(document.getElementById('pf-price').value) || 0;
    const part = Math.round(price * step * 100) / 100;
    const smallest = `Найменша кількість, ${String(step).replace('.', ',')}, коштує ${formatPrice(part)}.`;
    hint.textContent = step === 1 ? ''
        : Number.isInteger(part) ? smallest : `${smallest} Бронювання із сумою в копійках не збережеться, тож краще змінити ціну.`;
    hint.classList.toggle('product-portion-hint--warning', !Number.isInteger(part));
}

async function populateProductForm(productId = null, options = {}) {
    if (!guardProductWrite(productId ? 'редагувати продукти' : 'створювати продукти')) return;
    const form = placeProductForm();
    if (!form) return;
    form.style.display = '';

    if (productId) {
        const p = allProducts.find(x => x.id === productId);
        if (!p) return;
        const domain = getProductDomain(p);
        const kitchenType = getKitchenType(p);
        techCardIngredientDrafts = [];
        document.getElementById('pf-id').value = p.id;
        document.getElementById('pf-code').value = p.code || '';
        document.getElementById('pf-timeline-code').value = p.timelineCode || '';
        document.getElementById('pf-name').value = p.name || '';
        document.getElementById('pf-label').value = p.label || '';
        document.getElementById('pf-icon').value = p.icon || '';
        renderProductCategoryOptions(p.category || 'quest');
        document.getElementById('pf-duration').value = p.duration || 0;
        document.getElementById('pf-price').value = p.price || 0;
        document.getElementById('pf-hosts').value = p.hosts ?? 1;
        document.getElementById('pf-age').value = p.ageRange || '';
        document.getElementById('pf-kids').value = p.kidsCapacity || '';
        document.getElementById('pf-description').value = p.description || '';
        document.getElementById('pf-perchild').checked = !!p.isPerChild;
        document.getElementById('pf-filler').checked = !!p.hasFiller;
        document.getElementById('pf-active').checked = p.isActive !== false;
        document.getElementById('pf-sort').value = p.sortOrder || 0;
        document.getElementById('pf-short-description').value = p.shortDescription || '';
        document.getElementById('pf-promo-description').value = p.promoDescription || '';
        document.getElementById('pf-menu-section').value = p.menuSection || '';
        document.getElementById('pf-weight-value').value = p.weightValue || '';
        document.getElementById('pf-serving-unit').value = p.servingUnit || '';
        document.getElementById('pf-portion-step').value = String(p.portionStep || 1);
        document.getElementById('pf-price-variant-note').value = p.priceVariantNote || '';
        document.getElementById('pf-availability-status').value = p.availabilityStatus || (p.isActive === false ? 'hidden' : 'active');
        document.getElementById('pf-ingredients').value = p.ingredients || '';
        setAllergensFormValue(p.allergens || []);
        document.getElementById('pf-tech-card').value = p.techCard || '';
        document.getElementById('pf-cake-decoration').value = p.cakeDecoration || '';
        const detailedCheckbox = document.getElementById('pf-tech-card-detailed');
        if (detailedCheckbox) detailedCheckbox.checked = p.techCardMode === 'detailed';
        setKitchenFormVisibility(domain, kitchenType);
        setMenuProductEditorBusy(true);
        await hydrateTechCardForm(productId, p, domain, kitchenType, options);
        if (options.isCurrent && !options.isCurrent()) return;
        renderProductFormIconGeneration(p, domain);
    } else {
        const isMaysternya = !isParkProductsContext();
        const isKitchen = !isMaysternya && activeProductTab === 'kitchen';
        const kitchenType = isKitchen ? activeKitchenTab : '';
        techCardLoadedProductId = null;
        productFormFocusWriteOff = false;
        techCardIngredientDrafts = [];
        document.getElementById('pf-id').value = '';
        document.getElementById('pf-code').value = '';
        document.getElementById('pf-timeline-code').value = '';
        document.getElementById('pf-name').value = '';
        document.getElementById('pf-label').value = '';
        document.getElementById('pf-icon').value = isKitchen ? (kitchenType === 'cake' ? '🎂' : '🍽️') : '';
        document.getElementById('pf-category').value = isMaysternya ? 'custom' : (isKitchen ? kitchenType : (currentCategory !== 'all' ? currentCategory : 'quest'));
        if (isMaysternya) document.getElementById('pf-icon').value = '◆';
        document.getElementById('pf-duration').value = isMaysternya ? 90 : (isKitchen ? 0 : 60);
        document.getElementById('pf-price').value = 0;
        document.getElementById('pf-hosts').value = isKitchen ? 0 : 1;
        document.getElementById('pf-age').value = '';
        document.getElementById('pf-kids').value = '';
        document.getElementById('pf-description').value = '';
        document.getElementById('pf-perchild').checked = false;
        document.getElementById('pf-filler').checked = false;
        document.getElementById('pf-active').checked = true;
        document.getElementById('pf-sort').value = 0;
        document.getElementById('pf-short-description').value = '';
        document.getElementById('pf-promo-description').value = '';
        document.getElementById('pf-menu-section').value = isKitchen && kitchenType === 'menu' && activeMenuSection !== 'all'
            ? activeMenuSection
            : '';
        document.getElementById('pf-weight-value').value = '';
        document.getElementById('pf-serving-unit').value = isKitchen ? (kitchenType === 'cake' ? 'шт' : 'порція') : '';
        document.getElementById('pf-portion-step').value = '1';
        document.getElementById('pf-price-variant-note').value = '';
        document.getElementById('pf-availability-status').value = 'active';
        document.getElementById('pf-ingredients').value = '';
        setAllergensFormValue([]);
        document.getElementById('pf-tech-card').value = '';
        document.getElementById('pf-cake-decoration').value = '';
        const detailedCheckbox = document.getElementById('pf-tech-card-detailed');
        if (detailedCheckbox) detailedCheckbox.checked = false;
        setKitchenFormVisibility(isKitchen ? 'kitchen' : 'program', kitchenType);
        setMenuProductEditorBusy(true);
        await hydrateTechCardForm(null, null, isKitchen ? 'kitchen' : 'program', kitchenType, options);
        if (options.isCurrent && !options.isCurrent()) return;
        renderProductFormIconGeneration(null, isKitchen ? 'kitchen' : 'program');
    }

    updateTimelineCodeCounter();
    productPortionUnit = document.getElementById('pf-serving-unit').value;
    productPortionChosen = false;
    updateProductPortionHint();

    if (!menuProductEditorSession) form.scrollIntoView({ behavior: 'smooth' });
}

function closeProductForm(options = {}) {
    if (menuProductEditorSession && !options.force) {
        const session = menuProductEditorSession;
        return confirmMenuProductEditorDiscard().then(allowed => {
            if (!allowed || menuProductEditorSession !== session) return false;
            if (isProductAiReviewModalOpen()) closeMenuAiReviewWizard();
            return closeProductForm({ force: true });
        });
    }
    if (!options.force && plainProductFormDirty()) return confirmPlainProductFormDiscard();
    finishMenuProductEditor();
    const plain = productFormSession;
    productFormSession = null;
    const returnFocus = plain && (document.activeElement === document.body
        || document.getElementById('productForm').contains(document.activeElement));
    productFormOpening = false;
    document.getElementById('productForm').style.display = 'none';
    techCardLoadedProductId = null;
    productFormFocusWriteOff = false;
    renderProductFormIconGeneration(null, 'program');
    if (returnFocus) restorePlainProductFormFocus(plain);
    return true;
}

async function saveProduct(options = {}) {
    if (productSaveInFlight) return { success: false, error: 'save_in_flight' };
    if (menuProductEditorSession?.loading || menuProductEditorSession?.loadError) {
        showNotification('Спочатку дочекайтесь завантаження техкарти або повторіть його', 'warning');
        return { success: false, error: 'form_not_ready' };
    }
    if (menuProductEditorSession && menuProductEditorSession.context !== getProductApiBusinessContext()) {
        showNotification('Бізнес змінився. Повторно відкрийте редактор страви.', 'error');
        return { success: false, error: 'form_context_changed' };
    }
    if (!guardProductWrite('редагувати продукти')) return { success: false, error: 'business_scope_read_only' };
    const id = document.getElementById('pf-id')?.value;
    const domain = document.getElementById('pf-domain')?.value === 'kitchen' ? 'kitchen' : 'program';
    const kitchenType = document.getElementById('pf-kitchen-type')?.value === 'menu' ? 'menu' : (domain === 'kitchen' ? 'cake' : null);
    const hostsValue = parseInt(document.getElementById('pf-hosts')?.value);
    const priceInput = document.getElementById('pf-price');
    const priceText = priceInput?.value.trim() ?? '';
    if (priceInput?.validity?.badInput || !/^\d*$/.test(priceText) || Number(priceText) > 2147483647) {
        priceInput?.focus();
        showNotification('Вкажіть цілу ціну від 0 до 2147483647 грн.', 'error');
        return { success: false, error: 'invalid_price' };
    }
    const product = {
        businessContext: getProductApiBusinessContext(),
        code: document.getElementById('pf-code')?.value.trim(),
        timelineCode: normalizeTimelineCodeInput(document.getElementById('pf-timeline-code')?.value),
        name: document.getElementById('pf-name')?.value.trim(),
        label: document.getElementById('pf-label')?.value.trim(),
        icon: document.getElementById('pf-icon')?.value.trim(),
        category: domain === 'kitchen' ? kitchenType : document.getElementById('pf-category')?.value,
        domain,
        kitchenType,
        duration: parseInt(document.getElementById('pf-duration')?.value) || 0,
        price: Number(priceText),
        hosts: Number.isFinite(hostsValue) ? hostsValue : (domain === 'kitchen' ? 0 : 1),
        ageRange: document.getElementById('pf-age')?.value.trim(),
        kidsCapacity: document.getElementById('pf-kids')?.value.trim(),
        description: document.getElementById('pf-description')?.value.trim(),
        shortDescription: document.getElementById('pf-short-description')?.value.trim(),
        promoDescription: document.getElementById('pf-promo-description')?.value.trim(),
        menuSection: domain === 'kitchen' && kitchenType === 'menu'
            ? document.getElementById('pf-menu-section')?.value.trim()
            : '',
        weightValue: domain === 'kitchen' ? document.getElementById('pf-weight-value')?.value.trim() : '',
        servingUnit: domain === 'kitchen' ? document.getElementById('pf-serving-unit')?.value.trim() : '',
        portionStep: domain === 'kitchen' ? Number(document.getElementById('pf-portion-step')?.value) || 1 : 1,
        priceVariantNote: domain === 'kitchen' ? document.getElementById('pf-price-variant-note')?.value.trim() : '',
        availabilityStatus: domain === 'kitchen'
            ? (document.getElementById('pf-availability-status')?.value || 'active')
            : 'active',
        ingredients: document.getElementById('pf-ingredients')?.value.trim(),
        allergens: domain === 'kitchen' && kitchenType === 'menu' ? getAllergensFromForm() : [],
        techCard: document.getElementById('pf-tech-card')?.value.trim(),
        techCardMode: domain === 'kitchen' && kitchenType === 'menu' && isDetailedTechCardEnabled() ? 'detailed' : 'simple',
        cakeDecoration: domain === 'kitchen' && kitchenType === 'cake'
            ? document.getElementById('pf-cake-decoration')?.value.trim()
            : '',
        isPerChild: document.getElementById('pf-perchild')?.checked,
        hasFiller: document.getElementById('pf-filler')?.checked,
        isActive: document.getElementById('pf-active')?.checked,
        sortOrder: parseInt(document.getElementById('pf-sort')?.value) || 0
    };
    if (domain === 'kitchen' && kitchenType === 'menu' && menuProductEditorSession?.source) {
        const source = menuProductEditorSession.source;
        // Hidden program and legacy fields retain their original values, including 0/false.
        for (const key of ['duration', 'hosts', 'ageRange', 'kidsCapacity', 'isPerChild', 'hasFiller', 'isCustom', 'cakeDecoration']) {
            if (Object.prototype.hasOwnProperty.call(source, key)) product[key] = source[key];
        }
    }
    if (domain === 'kitchen') {
        if (!product.isActive) product.availabilityStatus = 'hidden';
        if (product.availabilityStatus === 'hidden') product.isActive = false;
    }

    if (!product.code || !product.name) {
        showNotification('Код та назва обовʼязкові', 'error');
        focusMenuProductField(!product.name ? 'pf-name' : 'pf-code');
        return { success: false, error: 'code_and_name_required' };
    }

    const timelineCodeLength = Array.from(product.timelineCode).length;
    if (timelineCodeLength < 2 || timelineCodeLength > 6 || /[\r\n]/.test(product.timelineCode)) {
        showNotification('Короткий код таймлайна має містити 2–6 символів в одному рядку', 'error');
        focusMenuProductField('pf-timeline-code');
        return { success: false, error: 'timeline_code_invalid' };
    }

    if (/\(\s*\d+\s*(?:хв\.?|min)?\s*\)/iu.test(product.timelineCode) || /\d+\s*(?:хв\.?|min)(?=\s|$)/iu.test(product.timelineCode)) {
        showNotification('Не додавайте тривалість до короткого коду таймлайна', 'error');
        focusMenuProductField('pf-timeline-code');
        return { success: false, error: 'timeline_code_duration' };
    }

    if (!product.label) {
        product.label = domain === 'kitchen' ? product.name : `${product.code}(${product.duration})`;
    }

    const duplicate = findActiveProductDuplicateInState(product, id);
    if (duplicate) {
        showNotification(duplicateProductMessage(duplicate), 'error');
        return { success: false, error: 'duplicate_product' };
    }

    const timelineCodeConflict = findActiveTimelineCodeConflictInState(product, id);
    if (timelineCodeConflict) {
        showNotification(`Короткий код вже використовує "${timelineCodeConflict.name}"`, 'error');
        return { success: false, error: 'timeline_code_conflict' };
    }

    if (productSaveInFlight) return { success: false, error: 'save_in_flight' };
    const previous = allProducts.find(item => item.id === id);
    const generation = productsLoadGeneration;
    productSaveInFlight = true;
    setMenuProductEditorBusy(true);
    setProductSavingState(true);
    try {
        // Check the warehouse before the first write, so a failure leaves nothing half-saved.
        if (product.techCardMode === 'detailed') await requireProductWarehouse();
        let result;
        if (id) {
            result = await apiUpdateProduct(id, product);
        } else {
            product.id = product.code.toLowerCase().replace(/[^a-zа-яіїє0-9]/gi, '') + '_' + Date.now();
            result = await apiCreateProduct(product);
        }

        if (result && result.success) {
            const savedProductId = id || result.product?.id || product.id;
            if (menuProductEditorSession) {
                // A partial tech-card failure must retry UPDATE, never create a second product.
                document.getElementById('pf-id').value = savedProductId;
                menuProductEditorSession.productId = savedProductId;
            }
            const techCardResult = await saveProductTechCardIfNeeded(savedProductId, domain, kitchenType);
            if (!techCardResult?.success) {
                return { success: false, error: techCardResult?.error || 'tech_card_save_failed' };
            }
            const noun = domain === 'kitchen' ? (kitchenType === 'cake' ? 'Торт' : 'Меню-позицію') : 'Програму';
            if (!options.silent) {
                showNotification(id ? `${noun} оновлено` : `${noun} додано`, 'success');
            }
            const businessContext = product.businessContext;
            const fresh = await apiGetProduct(savedProductId, { businessContext });
            if (businessContext !== getProductApiBusinessContext() || generation !== productsLoadGeneration) {
                return { success: true, savedProductId, product: result.product || product };
            }
            const saved = fresh || { ...previous, ...product, ...result.product, id: savedProductId };
            if (saved.isActive === false && !showInactiveProducts) allProducts = allProducts.filter(item => String(item.id) !== String(savedProductId));
            else updateProductInState(saved);
            // Only insertion or changed server ordering needs the canonical list again.
            const orderChanged = !previous || ['domain', 'category', 'menuSection', 'sortOrder'].some(key => previous[key] !== saved[key]);
            if (orderChanged) {
                const ordered = await apiGetProducts(!showInactiveProducts, { businessContext });
                if (businessContext !== getProductApiBusinessContext() || generation !== productsLoadGeneration) {
                    return { success: true, savedProductId, product: result.product || product };
                }
                if (Array.isArray(ordered)) allProducts = ordered;
                else showNotification('Збережено. Не вдалося оновити порядок каталогу; повторіть завантаження сторінки.', 'warning');
            }
            if (businessContext === getProductApiBusinessContext()) {
                if (!id) clearProductSearch();
                renderCategoryTabs();
                renderMenuSectionFilter();
                refreshProductCard(savedProductId, businessContext);
                if (!fresh) showNotification('Збережено. Не вдалося повторно отримати актуальні дані позиції.', 'warning');
            }
            if (menuProductEditorSession) {
                menuProductEditorSession.source = saved;
                menuProductEditorSession.baseline = menuProductEditorSnapshot();
            }
            if (productFormSession) productFormSession.baseline = plainProductFormSnapshot();
            if (options.keepOpen !== true) closeProductForm({ force: true });
            if (options.addNext === true && domain === 'kitchen') {
                productSaveInFlight = false;
                await openProductForm();
            }
            return { success: true, savedProductId, product: result.product || product };
        }

        const error = result?.error || 'Помилка збереження';
        if (!options.silent) showNotification(error, 'error');
        return { success: false, error };
    } catch (error) {
        if (!options.silent) showNotification(error.message || 'Помилка збереження', 'error');
        return { success: false, error: error.message || 'save_failed' };
    } finally {
        productSaveInFlight = false;
        setMenuProductEditorBusy(false);
        setProductSavingState(false);
    }
}

async function deleteProduct(productId) {
    if (!guardProductWrite('деактивувати продукти')) return;
    const product = allProducts.find(item => item.id === productId);
    if (!product) {
        showNotification('Продукт не знайдено в поточному списку', 'error');
        return;
    }
    if (productDeleteInFlight.has(productId)) return;
    const businessContext = getProductApiBusinessContext();
    const isKitchen = getProductDomain(product) === 'kitchen';
    const noun = isKitchen ? 'цю кухонну позицію' : 'цю програму';
    if (!await confirmModal(`Деактивувати ${noun}?`, { type: 'warning', okText: 'Деактивувати' })) return;
    productDeleteInFlight.add(productId);
    try {
        const result = await apiDeleteProduct(productId, { businessContext });
        if (result && result.success) {
            showNotification(isKitchen ? 'Кухонну позицію деактивовано' : 'Програму деактивовано', 'success');
            if (businessContext === getProductApiBusinessContext()) {
                if (showInactiveProducts) updateProductInState({ ...product, isActive: false, availabilityStatus: 'hidden' });
                else allProducts = allProducts.filter(item => String(item.id) !== String(productId));
                renderMenuSectionFilter();
                if (isKitchen) refreshProductCard(productId, businessContext);
                else renderProducts();
            }
        } else {
            showNotification(result?.error || 'Не вдалося деактивувати продукт', 'error');
        }
    } finally {
        productDeleteInFlight.delete(productId);
    }
}

async function restoreProduct(productId) {
    if (!guardProductWrite('повертати продукти')) return false;
    const product = allProducts.find(item => String(item.id) === String(productId));
    if (!product || productRestoreInFlight.has(productId)) return false;
    const businessContext = getProductApiBusinessContext();
    if (!await confirmModal(`Повернути «${product.name}»? Продукт знову з’явиться у списках і в бронюванні.`, { type: 'warning', okText: 'Повернути' })) return false;
    productRestoreInFlight.add(productId);
    try {
        const result = await apiCall('POST', `/products/${encodeURIComponent(productId)}/restore?businessContext=${encodeURIComponent(businessContext)}`, { businessContext });
        if (!result?.success) {
            showNotification(result?.error || 'Не вдалося повернути продукт', 'error');
            return false;
        }
        showNotification('Продукт повернуто', 'success');
        if (businessContext === getProductApiBusinessContext()) {
            updateProductInState(result.product || { ...product, isActive: true, availabilityStatus: 'active' });
            renderProducts();
        }
        return true;
    } finally {
        productRestoreInFlight.delete(productId);
    }
}

// ==========================================
// START
// ==========================================

document.addEventListener('DOMContentLoaded', initPage);
