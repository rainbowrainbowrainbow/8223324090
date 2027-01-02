/**
 * designs-page.js — Design board page logic
 * v12.0: Gallery, collections, price list, calendar, Telegram integration
 */

const API = '/api/designs';
const PRODUCTS_API = '/api/products';

// --- State ---
let designs = [];
let collections = [];
let collectionsLoadState = 'loading';
let collectionsLoadSequence = 0;
let allTags = [];
let totalDesigns = 0;
let currentOffset = 0;
const PAGE_SIZE = 50;
let activeTab = 'gallery';
let activeTagFilter = null;
let activePinFilter = false;
let calendarDate = new Date();
let calendarData = {};
let calendarLoadSequence = 0;
let editingDesignId = null;
let editTags = [];
let designLoadSequence = 0;
let activeLightboxObjectUrl = null;
let lastLightboxTrigger = null;
let lightboxRequestSequence = 0;
const designThumbnailUrls = new Map();

// ==========================================
// AUTH CHECK (same pattern as tasks-page)
// ==========================================
(async function initAuth() {
    // apiVerifyToken owns refresh-only session recovery and verification.
    try {
        const user = await apiVerifyToken();
        if (!user) throw Object.assign(new Error('Token invalid'), { status: 401 });
        if (typeof AppState !== 'undefined') AppState.currentUser = user;
        document.getElementById('currentUser').textContent = user.name || user.username;
    } catch (error) {
        if (typeof handleTransientAuthSessionBootstrap === 'function'
            && handleTransientAuthSessionBootstrap({ error: error, retry: () => window.location.reload(), containerId: 'main-content' })) {
            return;
        }
        document.getElementById('loginOverlay').classList.remove('hidden');
        document.getElementById('mainApp')?.classList.add('hidden');
        if (typeof clearAuthenticatedPageShell === 'function') clearAuthenticatedPageShell();
        return;
    }

    if (typeof bindLogoutButton === 'function') bindLogoutButton();
    try {
        await window.CrmBusinessContext?.hydrateProfile?.({ user: AppState.currentUser });
    } catch {
        // Unconfirmed business access leaves legacy controls unavailable without ending the session.
    }

    // v20.8.0: Embedded mode — hide chrome when inside Art page
    if (new URLSearchParams(window.location.search).get('embedded') === '1') {
        document.documentElement.classList.add('embed-mode');
        document.body.classList.add('embed-mode');
        const sidebar = document.getElementById('sidebarNav');
        const header = document.querySelector('.header');
        if (sidebar) sidebar.style.display = 'none';
        if (header) header.style.display = 'none';
        const main = document.querySelector('.page-container');
        if (main) {
            main.style.marginLeft = '0';
            main.style.width = '100%';
            main.style.maxWidth = 'none';
        }
    }

    initPage();
})();

// ==========================================
// INIT
// ==========================================
async function initPage() {
    initDarkMode();
    setupTabs();
    setupDropZone();
    setupFilters();
    setupLightbox();
    setupEditModal();
    setupCollections();
    setupCalendarNav();
    setupDesignGridActions();
    syncDesignGuideEntry();

    // The authenticated collections view can show its own loading and retry states.
    const showCollections = activeTab === 'collections';
    const revealPage = () => {
        if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
        else if (typeof Sidebar !== 'undefined' && Sidebar.markShellReady) Sidebar.markShellReady();
    };
    if (showCollections) revealPage();
    await Promise.allSettled([
        loadDesigns(),
        loadCollections(),
        loadTags()
    ]);

    renderTagChips();
    updateCollectionFilters();
    if (!showCollections) revealPage();
}

// ==========================================
// TABS
// ==========================================
function setupTabs() {
    const switchTab = (tabName) => {
        document.querySelectorAll('.design-tab').forEach(t => t.classList.remove('active'));
        const target = document.querySelector(`.design-tab[data-tab="${tabName}"]`);
        if (target) target.classList.add('active');
        activeTab = tabName;

        document.getElementById('tabGallery').style.display = activeTab === 'gallery' ? '' : 'none';
        document.getElementById('tabCollections').style.display = activeTab === 'collections' ? '' : 'none';
        document.getElementById('tabPrice').style.display = activeTab === 'price' ? '' : 'none';
        document.getElementById('tabCalendar').style.display = activeTab === 'calendar' ? '' : 'none';
        const tabCatalogs = document.getElementById('tabCatalogs');
        if (tabCatalogs) tabCatalogs.style.display = activeTab === 'catalogs' ? '' : 'none';

        if (activeTab === 'price') loadPriceList();
        if (activeTab === 'calendar') renderCalendar();
        if (activeTab === 'collections') renderCollections();
        if (activeTab === 'catalogs') { loadCatalogs(); if (typeof loadDynamicCatalogCards === 'function') loadDynamicCatalogCards(); }

        // Update tab count
        const countEl = document.getElementById('countCatalogs');
        if (countEl && activeTab === 'catalogs') {
            const cards = document.querySelectorAll('#catalogList .catalog-card[data-catalog]');
            countEl.textContent = cards.length;
        }
    };

    const openCatalogHash = (hash) => {
        if (!hash || !hash.startsWith('catalog-')) return false;
        const catalogId = hash.replace(/^catalog-/, '').trim();
        if (!catalogId) return false;
        switchTab('catalogs');
        setTimeout(() => {
            if (catalogId === 'graduation' && typeof openCatalog === 'function') {
                openCatalog('graduation');
                return;
            }
            if (typeof openCatalogPages === 'function') openCatalogPages(catalogId);
        }, 120);
        return true;
    };

    document.querySelectorAll('.design-tab').forEach(tab => {
        tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    });

    // Auto-switch tab from URL hash (#catalogs, #collections, etc.)
    const hash = window.location.hash.replace('#', '');
    const validTabs = ['gallery', 'collections', 'price', 'calendar', 'catalogs'];
    if (!openCatalogHash(hash)) {
        switchTab(hash && validTabs.includes(hash) ? hash : 'gallery');
    }

    // Listen for hash changes (sidebar navigation without page reload)
    window.addEventListener('hashchange', () => {
        const h = window.location.hash.replace('#', '');
        if (openCatalogHash(h)) return;
        if (h && ['gallery', 'collections', 'price', 'calendar', 'catalogs'].includes(h)) {
            switchTab(h);
        }
    });
}

// ==========================================
// API CALLS
// ==========================================
function activeDesignBusinessContext() {
    try {
        if (typeof getCrmBusinessContext === 'function') {
            const scoped = getCrmBusinessContext();
            if (scoped) return scoped;
        }
    } catch (_) {}

    try {
        const params = new URLSearchParams(window.location.search || '');
        const routed = params.get('businessContext') || params.get('business_context');
        if (routed) return routed;
    } catch (_) {}

    try {
        return localStorage.getItem('pzp_crm_business_context')
            || localStorage.getItem('pzp_crm_business_context_user')
            || '';
    } catch (_) {
        return '';
    }
}

function isDesignApiUrl(url) {
    const raw = String(url || '');
    try {
        const parsed = new URL(raw, window.location.origin);
        return parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/designs');
    } catch (_) {
        return raw.startsWith('/api/designs');
    }
}

function designApiUrl(url) {
    if (!isDesignApiUrl(url)) return url;
    const context = activeDesignBusinessContext();
    if (!context) return url;
    try {
        const parsed = new URL(String(url), window.location.origin);
        if (!parsed.searchParams.has('businessContext') && !parsed.searchParams.has('business_context')) {
            parsed.searchParams.set('businessContext', context);
        }
        return parsed.origin === window.location.origin
            ? `${parsed.pathname}${parsed.search}${parsed.hash}`
            : parsed.toString();
    } catch (_) {
        const raw = String(url || '');
        if (/[?&](businessContext|business_context)=/.test(raw)) return url;
        const joiner = raw.includes('?') ? '&' : '?';
        return `${raw}${joiner}businessContext=${encodeURIComponent(context)}`;
    }
}

function designApiHeaders(contentType = true, extraHeaders = {}, includeBusinessContext = true) {
    const token = localStorage.getItem('pzp_token');
    const h = {};
    if (contentType) h['Content-Type'] = 'application/json';
    if (token) h['Authorization'] = `Bearer ${token}`;
    const context = includeBusinessContext ? activeDesignBusinessContext() : '';
    if (context) h['x-business-context'] = context;
    return { ...h, ...extraHeaders };
}

function authHeaders(contentType = true) {
    if (typeof designApiHeaders === 'function') return designApiHeaders(contentType);
    if (typeof getAuthHeaders === 'function') return getAuthHeaders(contentType);
    const token = localStorage.getItem('pzp_token');
    const headers = {};
    if (contentType) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
}

async function apiFetch(url, options = {}) {
    const scopedDesignRequest = typeof isDesignApiUrl === 'function' && isDesignApiUrl(url);
    const requestUrl = scopedDesignRequest && typeof designApiUrl === 'function' ? designApiUrl(url) : url;
    const legacyCatalog = /^\/api\/catalogs(?:\/|$)/.test(String(url));
    const context = window.getLegacyBusinessSurfaceContextKey?.('catalogs');
    if (legacyCatalog) {
        const availability = window.getLegacyBusinessSurfaceAvailability?.('catalogs');
        if (!availability?.available) throw window.legacyBusinessSurfaceError?.('catalogs')
            || new Error('Спільні каталоги тимчасово недоступні.');
    }
    const requestHeaders = typeof designApiHeaders === 'function'
        ? designApiHeaders(!options.body || typeof options.body === 'string', options.headers, scopedDesignRequest)
        : { ...authHeaders(!options.body || typeof options.body === 'string'), ...options.headers };
    const request = { ...options, headers: requestHeaders };
    let res = await fetch(requestUrl, request);
    if (res.status === 401) {
        // Renews an expired key in place; opens the login form only for a refused session.
        res = await apiFetchWithAuthRetry(requestUrl, { ...request, authBusinessScope: false });
        if (!res || res.status === 401) throw new Error('Не вдалося підтвердити сесію. Спробуйте ще раз.');
    }
    if (legacyCatalog) {
        const ensureCurrent = () => {
            if (context !== window.getLegacyBusinessSurfaceContextKey?.('catalogs')) {
                throw new Error('Бізнес змінився. Оновіть список каталогів.');
            }
            if (!window.getLegacyBusinessSurfaceAvailability?.('catalogs')?.available) throw window.legacyBusinessSurfaceError?.('catalogs') || new Error('Спільні каталоги недоступні.');
        };
        ensureCurrent();
        if (res.status === 403) {
            const data = await res.json().catch(() => ({}));
            ensureCurrent();
            const error = new Error(data.message || data.error || 'Спільні каталоги тимчасово недоступні.');
            error.code = data.code;
            window.noteLegacyBusinessSurfaceUnavailable?.('catalogs', data, context);
            throw error;
        }
        const readJson = res.json.bind(res);
        res.json = async () => { const data = await readJson(); ensureCurrent(); return data; };
    }
    if (res.status === 403) {
        localStorage.removeItem('pzp_token');
        window.location.href = '/';
        return null;
    }
    return res;
}

async function loadDesigns(append = false) {
    const requestId = ++designLoadSequence;
    const params = new URLSearchParams();
    params.set('limit', PAGE_SIZE);
    params.set('offset', append ? currentOffset : 0);

    const search = document.getElementById('searchInput').value.trim();
    if (search) params.set('search', search);

    const col = document.getElementById('collectionFilter').value;
    if (col) params.set('collection', col);

    if (activePinFilter) params.set('pinned', 'true');
    if (activeTagFilter) params.set('tag', activeTagFilter);

    if (!append) renderDesignLoading();

    try {
        const res = await apiFetch(`${API}?${params}`);
        if (!res) return;
        if (!res.ok) throw new Error(`designs_${res.status}`);
        const data = await res.json();
        if (!data || !Array.isArray(data.items)) throw new Error('designs_payload');
        if (requestId !== designLoadSequence) return;

        if (append) {
            designs = [...designs, ...data.items];
        } else {
            designs = data.items;
            currentOffset = 0;
        }
        totalDesigns = Number.isFinite(Number(data.total)) ? Number(data.total) : designs.length;
        currentOffset = designs.length;

        renderDesignGrid();
        document.getElementById('countDesigns').textContent = totalDesigns;
        document.getElementById('loadMore').style.display = currentOffset < totalDesigns ? '' : 'none';
    } catch (error) {
        if (requestId !== designLoadSequence) return;
        if (!append) designs = [];
        renderDesignError();
        document.getElementById('loadMore').style.display = 'none';
    }
}

function syncDesignGuideEntry() {
    const entry = document.getElementById('designGuideEntry');
    if (!entry) return;

    const currentUser = typeof AppState !== 'undefined' ? AppState.currentUser : null;
    entry.classList.toggle('hidden', !currentUser);
}

async function loadCollections() {
    const request = ++collectionsLoadSequence;
    collectionsLoadState = 'loading';
    if (activeTab === 'collections') renderCollections();
    try {
        const res = await apiFetch(`${API}/collections`);
        if (!res?.ok) throw new Error('Collections unavailable');
        const items = await res.json();
        if (request !== collectionsLoadSequence) return;
        if (!Array.isArray(items)) throw new Error('Invalid collections');
        collections = items;
        collectionsLoadState = 'ready';
    } catch {
        if (request !== collectionsLoadSequence) return;
        collectionsLoadState = 'error';
    }
    document.getElementById('countCollections').textContent =
        collectionsLoadState === 'ready' ? collections.length : '—';
    if (activeTab === 'collections') renderCollections();
}

async function loadTags() {
    const res = await apiFetch(`${API}/tags`);
    if (!res) return;
    allTags = await res.json();
}

// ==========================================
// RENDER DESIGN GRID
// ==========================================
function renderDesignLoading() {
    const grid = document.getElementById('designGrid');
    if (grid) grid.innerHTML = '<div class="empty-state design-grid-state" role="status">Завантаження дизайнів...</div>';
}

function renderDesignError() {
    const grid = document.getElementById('designGrid');
    if (!grid) return;
    grid.innerHTML = `
        <div class="empty-state design-grid-state design-grid-error" role="alert">
            <span>!</span>
            Не вдалося завантажити дизайни.
            <button type="button" class="design-retry-btn" data-design-retry>Спробувати ще раз</button>
        </div>
    `;
}

function renderDesignGrid() {
    const grid = document.getElementById('designGrid');
    if (designs.length === 0) {
        reconcileDesignThumbnailUrls(new Set());
        const hasFilters = Boolean(document.getElementById('searchInput')?.value.trim()
            || document.getElementById('collectionFilter')?.value || activePinFilter || activeTagFilter);
        grid.innerHTML = hasFilters
            ? '<div class="empty-state" role="status"><span>🔎</span>Дизайнів за цими фільтрами не знайдено. Змініть пошук або скиньте фільтри.</div>'
            : '<div class="empty-state" role="status"><span>🎨</span>Немає дизайнів. Перетягніть файли у зону завантаження.</div>';
        return;
    }

    reconcileDesignThumbnailUrls(new Set(designs.map(d => Number(d.id)).filter(Boolean)));
    grid.innerHTML = designs.map(d => {
        const previewHtml = designCardPreviewContent(d);
        const size = d.fileSize > 1024 * 1024
            ? (d.fileSize / (1024 * 1024)).toFixed(1) + ' МБ'
            : Math.round(d.fileSize / 1024) + ' КБ';
        const date = new Date(d.createdAt).toLocaleDateString('uk-UA');
        const tagsHtml = (d.tags || []).map(t => `<span class="mini-tag">#${esc(t)}</span>`).join('');
        const colHtml = d.collectionName
            ? `<span class="design-card-collection" style="background:${d.collectionColor || '#6366F1'}">${esc(d.collectionName)}</span>`
            : '';
        const pinHtml = d.isPinned ? '<span class="pin-badge">⭐</span>' : '';

        return `
            <div class="design-card ${d.isPinned ? 'pinned' : ''}" data-id="${d.id}">
                ${pinHtml}
                <button type="button" class="design-card-preview" data-design-preview="${esc(d.id)}" aria-label="Відкрити превʼю: ${esc(d.title || d.originalName || 'дизайн')}">
                    ${previewHtml}
                </button>
                <div class="design-card-body">
                    ${colHtml}
                    <div class="design-card-title" title="${esc(d.title)}">${esc(d.title)}</div>
                    <div class="design-card-meta">${size} · ${date}</div>
                    <div class="design-card-tags">${tagsHtml}</div>
                    <div class="design-card-actions">
                        <button class="btn-download" data-design-download="${esc(d.id)}" title="Завантажити">⬇</button>
                        <button data-design-copy="${esc(d.id)}" title="Скопіювати">📋</button>
                        <button data-design-pin="${esc(d.id)}" title="${d.isPinned ? 'Відкріпити' : 'Закріпити'}">${d.isPinned ? '⭐' : '☆'}</button>
                        <button data-design-edit="${esc(d.id)}" title="Редагувати">✏️</button>
                        <button class="btn-tg" data-telegram-work-only data-design-telegram="${esc(d.id)}" title="Telegram">📲</button>
                        <button class="btn-delete" data-design-delete="${esc(d.id)}" title="Видалити">🗑</button>
                    </div>
                </div>
            </div>
        `;
    }).join('');
    hydrateDesignThumbnails(grid);
}

// Sign, name, address and phone at the bottom of a printed catalog page.
function catalogCompanyFooter() {
    const { name = '', address = '', phone = '', logo, logoSrc } = window.CrmCompany || {};
    const src = logo === 'first' ? '/images/logo_element.png?v=0.86.77' : logoSrc;
    const place = [name, address].filter(Boolean).join(' • ');
    return `${src ? `<img src="${esc(src)}" alt="${esc(name)}" class="cat-footer-logo">` : ''}
                <div class="cat-footer-info">
                    ${place ? `<span>📍 ${esc(place)}</span>` : ''}
                    ${phone ? `<span>📞 ${esc(phone)}</span>` : ''}
                </div>`;
}

function esc(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** An address for url('…') in a style attribute: a quote or a bracket in it must not end the url. */
function cssUrl(url) {
    const safe = String(url || '').replace(/[\x00-\x20"'()\\]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
    return esc(`url('${safe}')`);
}

function designFileKind(design = {}) {
    const mime = String(design.mimeType || design.mime_type || '').toLowerCase();
    const name = String(design.originalName || design.filename || design.title || '').toLowerCase();
    if (mime === 'application/pdf' || name.endsWith('.pdf')) {
        return { label: 'PDF', icon: '📄', className: 'pdf' };
    }
    if (mime.startsWith('video/')) {
        return { label: 'Video', icon: '🎬', className: 'video' };
    }
    return { label: 'File', icon: '📁', className: 'file' };
}

function designImagePlaceholderDataUrl() {
    return 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22640%22 height=%22480%22 viewBox=%220 0 640 480%22%3E%3Crect width=%22640%22 height=%22480%22 rx=%2228%22 fill=%22%23f1f5f9%22/%3E%3Cpath d=%22M164 330l92-104 70 74 50-52 104 114H164z%22 fill=%22%23cbd5e1%22/%3E%3Ccircle cx=%22458%22 cy=%22142%22 r=%2248%22 fill=%22%23e2e8f0%22/%3E%3C/svg%3E';
}

function designCardPreviewContent(design = {}, options = {}) {
    const isImage = String(design.mimeType || '').startsWith('image/');
    if (isImage) {
        const cachedThumb = designThumbnailUrls.get(Number(design.id));
        const thumb = cachedThumb || designImagePlaceholderDataUrl();
        return `<img class="design-card-img" src="${thumb}" alt="${esc(design.title)}" loading="lazy" data-design-thumb="${esc(design.id)}">`;
    }

    const kind = designFileKind(design);
    const compact = options.compact ? ' design-file-thumb-compact' : '';
    return `<div class="design-file-thumb design-file-thumb-${esc(kind.className)}${compact}" aria-hidden="true">
        <span class="design-file-thumb-icon">${kind.icon}</span>
        <span class="design-file-thumb-label">${esc(kind.label)}</span>
    </div>`;
}

function setupDesignGridActions() {
    const grid = document.getElementById('designGrid');
    if (!grid || grid.dataset.actionsBound === '1') return;
    grid.dataset.actionsBound = '1';
    grid.addEventListener('click', (event) => {
        const target = event.target.closest('[data-design-preview],[data-design-download],[data-design-copy],[data-design-pin],[data-design-edit],[data-design-telegram],[data-design-delete],[data-design-retry]');
        if (!target || !grid.contains(target)) return;
        if (target.dataset.designRetry !== undefined) { loadDesigns(); return; }
        const id = Number(target.dataset.designPreview || target.dataset.designDownload || target.dataset.designCopy || target.dataset.designPin || target.dataset.designEdit || target.dataset.designTelegram || target.dataset.designDelete);
        if (!id) return;
        if (target.dataset.designPreview) { lastLightboxTrigger = target; openLightbox(id); }
        else if (target.dataset.designDownload) downloadDesign(id);
        else if (target.dataset.designCopy) copyDesign(id);
        else if (target.dataset.designPin) togglePin(id);
        else if (target.dataset.designEdit) openEditModal(id, target);
        else if (target.dataset.designTelegram) sendToTelegram(id);
        else if (target.dataset.designDelete) deleteDesign(id);
    });
}

// ==========================================
// DROP ZONE / UPLOAD
// ==========================================
function setupDropZone() {
    const zone = document.getElementById('dropZone');
    const input = document.getElementById('fileInput');

    zone.addEventListener('click', () => input.click());

    zone.addEventListener('dragover', (e) => {
        e.preventDefault();
        zone.classList.add('dragover');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', (e) => {
        e.preventDefault();
        zone.classList.remove('dragover');
        if (e.dataTransfer.files.length > 0) uploadFiles(e.dataTransfer.files);
    });

    input.addEventListener('change', () => {
        if (input.files.length > 0) uploadFiles(input.files);
        input.value = '';
    });

    // Load more button
    document.getElementById('loadMoreBtn').addEventListener('click', () => loadDesigns(true));
}

const pendingDesignUploads = new Map();
let designUploading = false;

async function designUploadReceipt(files, url) {
    // Keep only a digest and a random key across reloads, never filenames or bytes.
    const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        byte => byte.toString(16).padStart(2, '0')).join('');
    const parts = [url, window.AppState?.currentUser?.id];
    for (const file of files) parts.push([file.name, await digest(await file.arrayBuffer())]);
    const slot = 'design-upload:' + await digest(new TextEncoder().encode(JSON.stringify(parts)));
    let prior = pendingDesignUploads.get(slot);
    try { prior ||= JSON.parse(sessionStorage.getItem(slot)); } catch (_) {}
    const entry = prior?.until > Date.now() ? prior : { key: crypto.randomUUID(), until: Date.now() + 86400000 };
    pendingDesignUploads.set(slot, entry);
    try { sessionStorage.setItem(slot, JSON.stringify(entry)); } catch (_) {}
    return {
        key: entry.key,
        clear() {
            pendingDesignUploads.delete(slot);
            try { sessionStorage.removeItem(slot); } catch (_) {}
        }
    };
}

async function uploadFiles(files, picker = null) {
    if (designUploading) return showNotification('Зачекайте, поки завершиться завантаження.', 'error');
    const batch = Array.from(files);
    if (batch.length > 20) return showNotification('Оберіть до 20 файлів за раз.', 'error');
    if (batch.some(file => file.size > 20 * 1024 * 1024)) {
        return showNotification('Максимальний розмір одного файлу — 20 МБ.', 'error');
    }
    const target = () => JSON.stringify([picker, window._imgPickerCatalogId, window._imgPickerPageNumber, window._imgPickerField]);
    const destination = picker ? target() : 'gallery';
    const pickerGeneration = window._imgPickerGeneration;
    const url = designApiUrl(`${API}/upload`);
    const headers = designApiHeaders(false);
    designUploading = true;
    try {
        const receipt = await designUploadReceipt(batch, JSON.stringify([url, destination]));
        if (url !== designApiUrl(`${API}/upload`)) return;
        const formData = new FormData();
        for (const file of batch) formData.append('files', file);
        formData.append('tags', JSON.stringify([]));
        const res = await fetch(url, {
            method: 'POST',
            headers: { ...headers, 'Idempotency-Key': receipt.key },
            body: formData
        });
        const data = await res.json();
        if (!res.ok) {
            if ([400, 409, 413, 415, 422].includes(res.status)) receipt.clear();
            showNotification(data.error || `Завантаження не підтверджено (${res.status}).`, 'error');
            return;
        }
        if (data.count !== batch.length || data.items?.length !== batch.length) throw new Error('Incomplete receipt');
        if (url !== designApiUrl(`${API}/upload`)) return;
        if (picker) {
            const stillOpen = () => target() === destination && window._imgPickerGeneration === pickerGeneration
                && !document.getElementById('imagePickerOverlay')?.classList.contains('hidden');
            if (!stillOpen()) {
                showNotification('Файл збережено в галереї. Сторінку змінено, зображення не прив’язано.', 'error');
                return;
            }
            // Keep a page upload pending until its separate catalog write is confirmed.
            if (picker === 'imgUploadInput') {
                return { ...data.items[0], replayed: data.replayed, complete: receipt.clear, stillOpen };
            }
            receipt.clear();
            return data.items[0];
        }
        receipt.clear();
        showNotification(`${data.replayed ? 'Уже завантажено' : 'Завантажено'} ${data.count} файл(ів)`);
    } catch {
        showNotification('Результат невідомий. Повторно виберіть ті самі файли в тому ж порядку.', 'error');
        return;
    } finally {
        designUploading = false;
    }
    await Promise.all([loadDesigns(), loadTags()]);
    renderTagChips();
}

// ==========================================
// ACTIONS
// ==========================================
function designDownloadUrl(id) {
    return `/api/designs/${encodeURIComponent(id)}/download`;
}

function designFilenameFromDisposition(disposition) {
    const value = String(disposition || '');
    const utf8 = value.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8) {
        try { return decodeURIComponent(utf8[1].trim()); } catch (_) {}
    }
    const ascii = value.match(/filename="?([^";]+)"?/i);
    return ascii ? ascii[1].trim() : '';
}

async function fetchDesignBlob(design) {
    const res = await apiFetch(designDownloadUrl(design.id), {
        method: 'GET',
        headers: authHeaders(false)
    });
    if (!res) throw new Error('auth_session_unavailable');
    if (!res.ok) throw new Error(`download_${res.status}`);
    const blob = await res.blob();
    const filename = designFilenameFromDisposition(res.headers?.get('Content-Disposition'))
        || design.originalName
        || design.title
        || design.filename
        || 'design';
    return { blob, filename };
}

function reconcileDesignThumbnailUrls(activeIds) {
    for (const [id, url] of designThumbnailUrls) {
        if (!activeIds.has(Number(id))) {
            URL.revokeObjectURL(url);
            designThumbnailUrls.delete(id);
        }
    }
}

async function hydrateDesignThumbnails(root = document) {
    const images = Array.from(root.querySelectorAll('img[data-design-thumb]'));
    await Promise.all(images.map(async img => {
        const id = Number(img.dataset.designThumb);
        const d = designs.find(item => Number(item.id) === id);
        if (!d || !(d.mimeType || '').startsWith('image/')) return;
        const cached = designThumbnailUrls.get(id);
        if (cached) {
            img.src = cached;
            return;
        }
        try {
            const { blob } = await fetchDesignBlob(d);
            const mime = String(blob.type || d.mimeType || '').toLowerCase();
            if (!mime.startsWith('image/')) return;
            const url = URL.createObjectURL(blob);
            designThumbnailUrls.set(id, url);
            if (document.contains(img) && Number(img.dataset.designThumb) === id) img.src = url;
        } catch {
            img.classList.add('design-card-img-unavailable');
        }
    }));
}

async function downloadDesign(id) {
    const d = designs.find(x => x.id === id);
    if (!d) return;
    const touchWindow = typeof openTouchDownloadWindow === 'function'
        ? openTouchDownloadWindow(d.originalName || d.title || 'Дизайн')
        : null;
    try {
        const { blob, filename } = await fetchDesignBlob(d);
        if (typeof finishBlobDownload === 'function') {
            finishBlobDownload(blob, filename, { touchWindow, successMessage: 'Файл підготовлено' });
            return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
        if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
        showNotification('Не вдалося завантажити файл', 'error');
    }
}

async function copyDesign(id) {
    const d = designs.find(x => x.id === id);
    if (!d) return;
    try {
        const { blob } = await fetchDesignBlob(d);
        await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
        showNotification('Скопійовано в буфер');
    } catch {
        showNotification('Не вдалося скопіювати', 'error');
    }
}

async function togglePin(id) {
    const d = designs.find(x => x.id === id);
    if (!d) return;
    try {
        const res = await apiFetch(`${API}/${id}`, {
            method: 'PUT',
            body: JSON.stringify({ is_pinned: !d.isPinned })
        });
        if (!res) return;
        if (!res.ok) throw new Error('pin_update_failed');
        await loadDesigns();
    } catch {
        showNotification('Не вдалося підтвердити закріплення. Оновіть список і спробуйте знову.', 'error');
    }
}

async function deleteDesign(id) {
    const context = activeDesignBusinessContext();
    if (!await confirmModal('Видалити цей дизайн?', { type: 'danger', okText: 'Видалити' })) return;
    if (context !== activeDesignBusinessContext()) return;
    try {
        const response = await apiFetch(`${API}/${id}`, { method: 'DELETE' });
        if (context !== activeDesignBusinessContext()) return;
        const data = await response?.json().catch(() => null);
        if (!response?.ok || data?.success !== true) {
            const errors = {
                403: 'Немає доступу до видалення.',
                404: 'Дизайн не знайдено. Оновіть галерею.',
                409: 'Конфлікт змін. Оновіть галерею.',
                503: 'Сервіс тимчасово недоступний.'
            };
            showNotification(errors[response?.status] || 'Видалення не підтверджено. Оновіть галерею.', 'error');
            return;
        }
    } catch {
        showNotification('Видалення не підтверджено. Перевірте з’єднання й оновіть галерею.', 'error');
        return;
    }
    showNotification('Дизайн видалено');
    await Promise.all([loadDesigns(), loadTags()]);
    renderTagChips();
}

let _telegramDesignId = null;

async function sendToTelegram(id) {
    const d = designs.find(x => x.id === id);
    if (!d) return;
    _telegramDesignId = id;
    document.getElementById('telegramCaption').value = d.title || '';
    document.getElementById('telegramCaptionOverlay').classList.remove('hidden');
    setTimeout(() => document.getElementById('telegramCaption').focus(), 100);
}

function closeTelegramCaption() {
    document.getElementById('telegramCaptionOverlay').classList.add('hidden');
    _telegramDesignId = null;
}

async function submitTelegramCaption() {
    if (!_telegramDesignId) return;
    // Capture id + null state BEFORE await to prevent duplicate sends on double-click
    const designId = _telegramDesignId;
    _telegramDesignId = null;
    document.getElementById('telegramCaptionOverlay').classList.add('hidden');
    const caption = document.getElementById('telegramCaption').value.trim();

    const res = await apiFetch(`${API}/${designId}/telegram`, {
        method: 'POST',
        body: JSON.stringify({ caption })
    });
    if (res && res.ok) {
        showNotification('Надіслано в Telegram');
    } else {
        const err = await res?.json().catch(() => ({}));
        showNotification(err?.error || 'Помилка відправки', 'error');
    }
}
window.closeTelegramCaption = closeTelegramCaption;
window.submitTelegramCaption = submitTelegramCaption;

// ==========================================
// FILTERS
// ==========================================
function setupFilters() {
    let searchTimer;
    document.getElementById('searchInput').addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => loadDesigns(), 300);
    });

    document.getElementById('collectionFilter').addEventListener('change', () => loadDesigns());

    document.getElementById('pinFilter').addEventListener('click', () => {
        activePinFilter = !activePinFilter;
        document.getElementById('pinFilter').classList.toggle('active', activePinFilter);
        loadDesigns();
    });
}

function renderTagChips() {
    const container = document.getElementById('tagChips');
    if (allTags.length === 0) {
        container.innerHTML = '';
        return;
    }
    container.innerHTML = '';
    allTags.slice(0, 20).forEach(t => {
        const tag = String(t.tag || '');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tag-chip' + (activeTagFilter === tag ? ' active' : '');
        button.append(document.createTextNode(`#${tag} `));
        const count = document.createElement('span');
        count.className = 'tag-count';
        count.textContent = String(t.count || 0);
        button.appendChild(count);
        button.addEventListener('click', () => filterByTag(tag));
        container.appendChild(button);
    });
}

function filterByTag(tag) {
    activeTagFilter = activeTagFilter === tag ? null : tag;
    renderTagChips();
    loadDesigns();
}
// expose globally
window.filterByTag = filterByTag;

function updateCollectionFilters() {
    const select = document.getElementById('collectionFilter');
    const editSelect = document.getElementById('editCollection');
    const options = '<option value="">Всі колекції</option>' +
        collections.map(c => `<option value="${c.id}">${c.name}</option>`).join('');
    select.innerHTML = options;

    const editOptions = '<option value="">— Без колекції —</option>' +
        collections.map(c => `<option value="${c.id}">${c.name}</option>`).join('');
    editSelect.innerHTML = editOptions;
}

// ==========================================
// LIGHTBOX
// ==========================================
function setupLightbox() {
    const lb = document.getElementById('lightbox');
    const closeLightbox = () => {
        lightboxRequestSequence += 1;
        lb.classList.remove('visible');
        lb.setAttribute('aria-hidden', 'true');
        clearLightboxPreview();
        if (lastLightboxTrigger && typeof lastLightboxTrigger.focus === 'function') lastLightboxTrigger.focus();
        lastLightboxTrigger = null;
    };
    lb.addEventListener('click', (e) => {
        if (e.target === lb || e.target.classList.contains('lightbox-close')) {
            closeLightbox();
        }
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && lb.classList.contains('visible')) closeLightbox();
    });
}

function clearLightboxPreview() {
    const img = document.getElementById('lightboxImg');
    const frame = document.getElementById('lightboxPdf');
    const error = document.getElementById('lightboxError');
    if (activeLightboxObjectUrl) {
        URL.revokeObjectURL(activeLightboxObjectUrl);
        activeLightboxObjectUrl = null;
    }
    if (img) { img.hidden = true; img.removeAttribute('src'); }
    if (frame) { frame.hidden = true; frame.removeAttribute('src'); }
    if (error) { error.hidden = true; error.textContent = ''; }
}

function setLightboxError(message, options = {}) {
    const error = document.getElementById('lightboxError');
    const download = document.getElementById('lightboxDownload');
    clearLightboxPreview();
    if (error) {
        error.textContent = message || 'Не вдалося відкрити файл.';
        error.hidden = false;
    }
    if (download) download.hidden = options.keepDownload !== true;
}

async function openLightbox(id) {
    const d = designs.find(x => x.id === id);
    if (!d) return;
    const requestId = ++lightboxRequestSequence;
    const lb = document.getElementById('lightbox');
    const img = document.getElementById('lightboxImg');
    const frame = document.getElementById('lightboxPdf');
    const download = document.getElementById('lightboxDownload');
    clearLightboxPreview();
    document.getElementById('lightboxInfo').textContent = d.title || d.originalName || 'Дизайн';
    if (download) {
        download.hidden = false;
        download.onclick = (event) => {
            event.preventDefault();
            downloadDesign(d.id);
        };
    }
    lb.setAttribute('aria-hidden', 'false');
    lb.classList.add('visible');
    document.querySelector('.lightbox-close')?.focus();

    try {
        const { blob } = await fetchDesignBlob(d);
        if (requestId !== lightboxRequestSequence || !lb.classList.contains('visible')) return;
        activeLightboxObjectUrl = URL.createObjectURL(blob);
        const mime = String(blob.type || d.mimeType || '').toLowerCase();
        if (mime.includes('pdf') || /\.pdf$/i.test(d.filename || d.originalName || '')) {
            if (!frame) throw new Error('pdf_preview_unavailable');
            frame.src = activeLightboxObjectUrl;
            frame.hidden = false;
            return;
        }
        if (!mime.startsWith('image/')) throw new Error('unsupported_preview');
        img.onload = () => {};
        img.onerror = () => setLightboxError('Не вдалося показати превʼю файлу.', { keepDownload: true });
        img.src = activeLightboxObjectUrl;
        img.hidden = false;
    } catch {
        setLightboxError('Файл недоступний для перегляду. Спробуйте завантажити його або зверніться до адміністратора.');
    }
}
window.openLightbox = openLightbox;

// ==========================================
// EDIT MODAL
// ==========================================
let _designEditInitialState = '';

function getDesignEditState() {
    const ids = ['editTitle', 'editDescription', 'editCollection', 'editPublishDate', 'editTagInput'];
    return ids.map(id => {
        const el = document.getElementById(id);
        return el ? String(el.value || '') : '';
    }).join('|') + '|tags:' + editTags.join(',');
}

function isDesignEditDirty() {
    return getDesignEditState() !== _designEditInitialState;
}

function setupEditModal() {
    document.getElementById('editCancel').addEventListener('click', () => closeEditModal(false));
    document.getElementById('editOverlay').addEventListener('click', (e) => {
        if (e.target.id === 'editOverlay') closeEditModal(false);
    });
    document.getElementById('editSave').addEventListener('click', saveEdit);

    // Tag input
    const tagInput = document.getElementById('editTagInput');
    tagInput.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && document.getElementById('tagAutocomplete').classList.contains('visible')) {
            e.preventDefault();
            e.stopPropagation();
            hideTagAutocomplete();
            return;
        }
        if (e.key === 'Tab') hideTagAutocomplete();
        if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            addEditTag(tagInput.value);
            tagInput.value = '';
            hideTagAutocomplete();
        }
        if (e.key === 'Backspace' && tagInput.value === '' && editTags.length > 0) {
            editTags.pop();
            renderEditTags();
        }
    });
    tagInput.addEventListener('input', () => {
        const val = tagInput.value.trim().toLowerCase().replace(/^#/, '');
        if (val.length > 0) {
            const matches = allTags.filter(t => t.tag.includes(val)).slice(0, 6);
            if (matches.length > 0) {
                showTagAutocomplete(matches);
            } else {
                hideTagAutocomplete();
            }
        } else {
            hideTagAutocomplete();
        }
    });

    document.getElementById('editTagContainer').addEventListener('click', () => tagInput.focus());
}

function addEditTag(val) {
    const clean = val.trim().toLowerCase().replace(/^#/, '').replace(/,/g, '');
    if (clean && !editTags.includes(clean)) {
        editTags.push(clean);
        renderEditTags();
    }
}

function removeEditTag(tag) {
    editTags = editTags.filter(t => t !== tag);
    renderEditTags();
}
window.removeEditTag = removeEditTag;

function renderEditTags() {
    const container = document.getElementById('editTagContainer');
    const input = document.getElementById('editTagInput');
    // Remove existing pills
    container.querySelectorAll('.tag-pill').forEach(p => p.remove());
    // Add pills before input
    editTags.forEach(tag => {
        const pill = document.createElement('span');
        pill.className = 'tag-pill';
        pill.innerHTML = `#${esc(tag)} <button onclick="removeEditTag('${esc(tag)}')">&times;</button>`;
        container.insertBefore(pill, input);
    });
}

function showTagAutocomplete(matches) {
    const ac = document.getElementById('tagAutocomplete');
    ac.innerHTML = matches.map(m =>
        `<div class="tag-autocomplete-item" onmousedown="addEditTag('${esc(m.tag)}'); document.getElementById('editTagInput').value=''; hideTagAutocomplete();">#${esc(m.tag)} (${m.count})</div>`
    ).join('');
    ac.classList.add('visible');
}

function hideTagAutocomplete() {
    document.getElementById('tagAutocomplete').classList.remove('visible');
}
window.hideTagAutocomplete = hideTagAutocomplete;
window.addEditTag = addEditTag;

function openEditModal(id, trigger = document.activeElement) {
    const d = designs.find(x => x.id === id);
    if (!d) return;
    editingDesignId = id;
    document.getElementById('editTitle').value = d.title || '';
    document.getElementById('editDescription').value = d.description || '';
    document.getElementById('editCollection').value = d.collectionId || '';
    document.getElementById('editPublishDate').value = d.publishDate || '';
    document.getElementById('editTagInput').value = '';
    hideTagAutocomplete();
    editTags = [...(d.tags || [])];
    renderEditTags();
    const overlay = document.getElementById('editOverlay');
    _designEditInitialState = getDesignEditState();
    openModal(overlay, trigger, {
        initialFocus: '#editTitle',
        show: el => el.classList.add('visible'),
        hide: el => el.classList.remove('visible'),
        restoreFocus: () => document.querySelector(`[data-design-edit="${id}"]`) || trigger,
        onRequestClose: () => closeEditModal(false)
    });
    if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.remember(overlay);
}
window.openEditModal = openEditModal;

async function closeEditModal(force = false) {
    const overlay = document.getElementById('editOverlay');
    const closeNow = () => {
        hideTagAutocomplete();
        // The local guard has already confirmed discard or completed a save.
        closeModal(overlay, { force: true });
        editingDesignId = null;
        _designEditInitialState = getDesignEditState();
    };
    if (window.UnsafeDismissGuard && overlay) {
        return window.UnsafeDismissGuard.attemptCloseEditableSurface(overlay, closeNow, {
            force,
            isDirty: isDesignEditDirty,
            message: 'Є незбережені зміни дизайну. Закрити без збереження?',
            okText: 'Закрити без збереження',
            cancelText: 'Повернутись'
        });
    }
    closeNow();
    return true;
}

async function saveEdit() {
    if (!editingDesignId) return;
    const body = {
        title: document.getElementById('editTitle').value.trim(),
        description: document.getElementById('editDescription').value.trim(),
        collection_id: document.getElementById('editCollection').value || null,
        publish_date: document.getElementById('editPublishDate').value || null,
        tags: editTags
    };

    const res = await apiFetch(`${API}/${editingDesignId}`, {
        method: 'PUT',
        body: JSON.stringify(body)
    });

    if (res && res.ok) {
        showNotification('Збережено');
        const savedId = editingDesignId;
        await closeEditModal(true);
        const restoreGridFocus = document.activeElement?.dataset.designEdit === String(savedId);
        await Promise.all([loadDesigns(), loadTags()]);
        renderTagChips();
        if (restoreGridFocus && document.activeElement === document.body) {
            document.querySelector(`[data-design-edit="${savedId}"]`)?.focus();
        }
    } else {
        showNotification('Помилка збереження', 'error');
    }
}

// ==========================================
// COLLECTIONS
// ==========================================
function setupCollections() {
    document.getElementById('addCollectionBtn').addEventListener('click', async () => {
        const name = document.getElementById('newCollectionName').value.trim();
        if (!name) return;
        const color = document.getElementById('newCollectionColor').value;
        const res = await apiFetch(`${API}/collections`, {
            method: 'POST',
            body: JSON.stringify({ name, color })
        });
        if (res && res.ok) {
            document.getElementById('newCollectionName').value = '';
            await loadCollections();
            updateCollectionFilters();
            showNotification('Колекцію створено');
        }
    });
}

function renderCollections() {
    const grid = document.getElementById('collectionsGrid');
    if (collectionsLoadState === 'loading') {
        grid.innerHTML = '<div class="empty-state" role="status">Завантаження колекцій…</div>';
        return;
    }
    if (collectionsLoadState === 'error') {
        grid.innerHTML = '<div class="empty-state" role="alert">Не вдалося завантажити колекції. <button type="button" class="btn-secondary">Повторити</button></div>';
        grid.querySelector('button').addEventListener('click', async () => {
            await loadCollections();
            if (collectionsLoadState === 'ready') updateCollectionFilters();
        });
        return;
    }
    if (collections.length === 0) {
        grid.innerHTML = '<div class="empty-state"><span>📁</span>Немає колекцій. Створіть першу!</div>';
        return;
    }
    grid.innerHTML = collections.map(c => `
        <div class="collection-card" style="border-left-color:${c.color}" onclick="filterCollection(${c.id})">
            <div class="collection-card-name">${esc(c.name)}</div>
            <div class="collection-card-count">${c.designCount} дизайн(ів)</div>
            <div class="collection-card-actions" onclick="event.stopPropagation()">
                <button onclick="deleteCollection(${c.id})">🗑 Видалити</button>
            </div>
        </div>
    `).join('');
}

function filterCollection(id) {
    // Switch to gallery tab filtered by collection
    document.getElementById('collectionFilter').value = id;
    document.querySelectorAll('.design-tab').forEach(t => t.classList.remove('active'));
    document.querySelector('[data-tab="gallery"]').classList.add('active');
    activeTab = 'gallery';
    document.getElementById('tabGallery').style.display = '';
    document.getElementById('tabCollections').style.display = 'none';
    document.getElementById('tabPrice').style.display = 'none';
    document.getElementById('tabCalendar').style.display = 'none';
    loadDesigns();
}
window.filterCollection = filterCollection;

async function deleteCollection(id) {
    if (!await confirmModal('Видалити колекцію? Дизайни збережуться.', { type: 'danger', okText: 'Видалити' })) return;
    await apiFetch(`${API}/collections/${id}`, { method: 'DELETE' });
    await loadCollections();
    updateCollectionFilters();
    showNotification('Колекцію видалено');
}
window.deleteCollection = deleteCollection;

// ==========================================
// PRICE LIST
// ==========================================
const PRICE_CATEGORY_ORDER = ['menu', 'cakes', 'entertainment-programs', 'pinatas', 'costumes'];
const PRICE_CATEGORY_META = {
    menu: {
        label: 'Меню',
        kicker: 'Їжа та частування',
        description: 'Позиції для банкету, дитячого столу та кулінарних форматів.',
        icon: '🍽',
        accent: 'mint'
    },
    cakes: {
        label: 'Торти',
        kicker: 'Святкові десерти',
        description: 'Торти, капкейки, кейк-попси та солодкі позиції для фіналу події.',
        icon: '🎂',
        accent: 'rose'
    },
    'entertainment-programs': {
        label: 'Розважальні програми',
        kicker: 'Анімація, квести, шоу',
        description: 'Основні сценарії, шоу, майстер-класи та активності для дітей.',
        icon: '✨',
        accent: 'violet'
    },
    pinatas: {
        label: 'Піньяти',
        kicker: 'Додатковий wow-момент',
        description: 'Піньяти та повʼязані формати для яскравого фіналу свята.',
        icon: '🪅',
        accent: 'amber'
    },
    costumes: {
        label: 'Костюми',
        kicker: 'Образи та персонажі',
        description: 'Костюми, персонажі та тематичні образи для програм.',
        icon: '🎭',
        accent: 'blue'
    },
    other: {
        label: 'Інші послуги',
        kicker: 'Потрібна класифікація',
        description: 'Позиції без точної категорії. Це сигнал для подальшого очищення прайсу.',
        icon: '▦',
        accent: 'slate'
    }
};

const PRICE_SUBCATEGORY_LABELS = {
    menu: {
        pizza: 'Піца та кухня',
        sweets: 'Солодкі майстер-класи',
        service: 'Сервіс меню'
    },
    cakes: {
        desserts: 'Десертні формати',
        custom: 'Індивідуальні торти'
    },
    'entertainment-programs': {
        quest: 'Квести',
        animation: 'Анімація',
        show: 'Шоу',
        photo: 'Фото та відео',
        masterclass: 'Майстер-класи'
    },
    pinatas: {
        formats: 'Формати піньяти',
        filler: 'Піньяти з наповненням'
    },
    costumes: {
        characters: 'Персонажі',
        rental: 'Оренда костюмів'
    },
    other: {
        fallback: 'Інше в категорії'
    }
};

function getProductText(product) {
    return [product.id, product.code, product.label, product.name, product.category]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
}

function resolvePriceCategory(product) {
    const raw = String(product.category || '').toLowerCase();
    const text = getProductText(product);

    if (['menu', 'food', 'banquet', 'catering'].includes(raw)) return 'menu';
    if (['cake', 'cakes', 'dessert', 'desserts'].includes(raw)) return 'cakes';
    if (['costume', 'costumes', 'character', 'characters'].includes(raw)) return 'costumes';
    if (raw === 'pinata') return 'pinatas';

    if (raw === 'masterclass') {
        if (/(cake|cupcake|капк|кейк|торт|десерт)/i.test(text)) return 'cakes';
        if (/(pizza|піца|цукер|прян|cookie|candy)/i.test(text)) return 'menu';
        return 'entertainment-programs';
    }

    if (['quest', 'animation', 'show', 'photo'].includes(raw)) return 'entertainment-programs';
    return 'other';
}

function resolvePriceSubcategory(product, categoryKey) {
    const raw = String(product.category || '').toLowerCase();
    const text = getProductText(product);

    if (categoryKey === 'menu') {
        if (/(pizza|піца)/i.test(text)) return 'pizza';
        if (/(цукер|прян|cookie|candy)/i.test(text)) return 'sweets';
        return 'service';
    }
    if (categoryKey === 'cakes') {
        if (/(cake|cupcake|капк|кейк|торт|десерт)/i.test(text)) return 'desserts';
        return 'custom';
    }
    if (categoryKey === 'entertainment-programs') {
        if (PRICE_SUBCATEGORY_LABELS['entertainment-programs'][raw]) return raw;
        return 'masterclass';
    }
    if (categoryKey === 'pinatas') {
        return product.hasFiller ? 'filler' : 'formats';
    }
    if (categoryKey === 'costumes') {
        return raw === 'costume_rental' || /rent|оренд/i.test(text) ? 'rental' : 'characters';
    }
    return 'fallback';
}

function buildPriceGroups(products) {
    const groups = {};
    [...PRICE_CATEGORY_ORDER, 'other'].forEach(key => {
        groups[key] = { meta: PRICE_CATEGORY_META[key], subcategories: {}, count: 0 };
    });

    (Array.isArray(products) ? products : [])
        .filter(p => p && p.isActive !== false)
        .forEach(product => {
            const categoryKey = resolvePriceCategory(product);
            const group = groups[categoryKey] || groups.other;
            const subKey = resolvePriceSubcategory(product, categoryKey);
            const subLabels = PRICE_SUBCATEGORY_LABELS[categoryKey] || PRICE_SUBCATEGORY_LABELS.other;
            if (!group.subcategories[subKey]) {
                group.subcategories[subKey] = {
                    key: subKey,
                    label: subLabels[subKey] || 'Інше в категорії',
                    items: []
                };
            }
            group.subcategories[subKey].items.push(product);
            group.count += 1;
        });

    Object.values(groups).forEach(group => {
        Object.values(group.subcategories).forEach(sub => {
            sub.items.sort((a, b) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0) || String(a.name || '').localeCompare(String(b.name || ''), 'uk'));
        });
    });

    return groups;
}

function isCenterPrice(product) {
    return product && product.priceSource === 'price_rules' && product.priceCode;
}

function renderPriceSourceBadge(product) {
    if (isCenterPrice(product)) {
        return `<span class="price-source-badge is-linked" title="Ціна читається з Центру ціни: ${esc(product.priceCode)}">Центр ціни</span>`;
    }
    return '<span class="price-source-badge is-legacy" title="Позиція ще не має привʼязки price_rules.product_id">Потрібна привʼязка</span>';
}

function renderPriceReference(product) {
    const references = [];
    if (product.label) references.push(`<span>Ярлик: ${esc(product.label)}</span>`);
    if (product.priceCode) references.push(`<span>Код ціни: ${esc(product.priceCode)}</span>`);
    if (!references.length && product.id) references.push(`<span>Позиція: ${esc(product.id)}</span>`);
    return references.length ? `<div class="price-item-code">${references.join('')}</div>` : '';
}

function renderPriceItem(product) {
    const priceText = product.isPerChild
        ? `${formatPrice(product.price)} <span class="price-unit">/ дитина</span>`
        : formatPrice(product.price);
    const details = [
        product.duration ? `${product.duration} хв` : '',
        product.ageRange ? product.ageRange : '',
        product.kidsCapacity ? `${product.kidsCapacity} дітей` : '',
        product.hosts ? `${product.hosts} аніматор(и)` : ''
    ].filter(Boolean);
    const note = product.description || (product.hasFiller ? 'Потребує уточнення наповнення перед подією.' : '');

    return `<article class="price-item-card">
        <div class="price-item-main">
            <span class="price-item-icon" aria-hidden="true">${esc(product.icon || '•')}</span>
            <div>
                <h4>${esc(product.name || product.label || 'Позиція прайсу')}</h4>
                <div class="price-item-details">${details.map(esc).join('<span>•</span>') || 'Умови уточнюються менеджером'}</div>
                ${note ? `<p>${esc(note)}</p>` : ''}
            </div>
        </div>
        <div class="price-item-side">
            <div class="price-item-price">${priceText}</div>
            <div class="price-item-source">${renderPriceSourceBadge(product)}</div>
            ${renderPriceReference(product)}
        </div>
    </article>`;
}

function renderPriceCategory(categoryKey, group) {
    const meta = group.meta || PRICE_CATEGORY_META.other;
    const subcategories = Object.values(group.subcategories);
    const empty = subcategories.length === 0;
    const body = empty
        ? `<div class="price-empty-category">
                <strong>Позиції ще не заведені</strong>
                <span>Категорія лишається у прайсі як контрольна точка для структури.</span>
           </div>`
        : subcategories.map(sub => `<section class="price-subcategory">
                <div class="price-subcategory-head">
                    <h3>${esc(sub.label)}</h3>
                    <span>${sub.items.length}</span>
                </div>
                <div class="price-items-list">${sub.items.map(renderPriceItem).join('')}</div>
            </section>`).join('');

    return `<section class="price-category price-accent-${meta.accent}" data-price-category="${categoryKey}">
        <div class="price-category-head">
            <div class="price-category-mark" aria-hidden="true">${meta.icon}</div>
            <div class="price-category-title">
                <span>${esc(meta.kicker)}</span>
                <h2>${esc(meta.label)}</h2>
                <p>${esc(meta.description)}</p>
            </div>
            <div class="price-category-count">${group.count || 0}</div>
        </div>
        ${body}
    </section>`;
}

function renderPriceGraduationBridge() {
    return `<section class="price-graduation-bridge">
        <div class="price-graduation-copy">
            <span class="price-sheet-kicker">Каталог у цьому ж sales-контурі</span>
            <h2>Випускні 2026</h2>
            <p>Прайс і випускний каталог тепер читаються як одна продажна секція: менеджер може одразу перейти до пакетів, відкрити перегляд або підготувати PDF.</p>
        </div>
        <div class="price-graduation-actions">
            <button type="button" onclick="openGraduationCatalogFromPrice()">Відкрити каталог</button>
            <button type="button" class="secondary" onclick="downloadCatalog('graduation','Випускні 2026')">PDF каталогу</button>
        </div>
    </section>`;
}

async function openGraduationCatalogFromPrice() {
    const catalogsTab = document.querySelector('.design-tab[data-tab="catalogs"]');
    if (catalogsTab) catalogsTab.click();
    if (typeof loadCatalogs === 'function') await loadCatalogs();
    if (typeof loadDynamicCatalogCards === 'function') loadDynamicCatalogCards();
    await openCatalog('graduation');
}
window.openGraduationCatalogFromPrice = openGraduationCatalogFromPrice;

function setPriceViewMode(mode) {
    const content = document.getElementById('priceContent');
    const safeMode = mode === 'compact' ? 'compact' : 'presentation';
    if (content) content.dataset.view = safeMode;
    document.querySelectorAll('[data-price-view]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.priceView === safeMode);
    });
}
window.setPriceViewMode = setPriceViewMode;

function printPriceSheet() {
    document.body.classList.add('printing-price');
    window.setTimeout(() => window.print(), 40);
    window.setTimeout(() => document.body.classList.remove('printing-price'), 1000);
}
window.printPriceSheet = printPriceSheet;

async function loadPriceList() {
    const content = document.getElementById('priceContent');
    content.innerHTML = '<div class="empty-state">Завантаження прайсу...</div>';

    try {
        const res = await apiFetch(`${PRODUCTS_API}`);
        if (!res) return;
        const products = await res.json();
        const groups = buildPriceGroups(products);
        const orderedKeys = [...PRICE_CATEGORY_ORDER, ...(groups.other.count ? ['other'] : [])];
        // Count only the catalog cards rendered below, using the same rule as their badges.
        const cards = orderedKeys.flatMap(key => Object.values(groups[key].subcategories).flatMap(sub => sub.items));
        const totalItems = cards.length;
        const linkedItems = cards.filter(isCenterPrice).length;
        const unlinkedItems = totalItems - linkedItems;
        const updated = new Date().toLocaleDateString('uk-UA', { day: '2-digit', month: 'long', year: 'numeric' });

        content.dataset.view = content.dataset.view || 'presentation';
        content.innerHTML = `<section class="price-sheet">
            <header class="price-sheet-hero">
                <div>
                    <span class="price-sheet-kicker">Прайс-лист Event Genix</span>
                    <h1>Послуги, програми та продажні каталоги</h1>
                    <p>Структуровано у послідовний документ: категорії, підкатегорії, ціни, умови та повʼязаний каталог випускних.</p>
                </div>
                <div class="price-sheet-summary" aria-label="Коротка статистика прайсу">
                    <strong>${totalItems}</strong>
                    <span>активних позицій каталогу</span>
                    <em>${linkedItems}/${totalItems || 0} з Центру ціни</em>
                    <small>Оновлено: ${updated}</small>
                </div>
            </header>
            <div class="price-source-strip">
                <div>
                    <span class="price-sheet-kicker">Джерело цін</span>
                    <strong>Центр ціни є основним прайсом</strong>
                    <p>Позиції на цій панелі працюють як ярлики: назва, опис і умови живуть у каталозі продуктів, а сума береться з привʼязаного правила Центру ціни.</p>
                </div>
                <div class="price-source-metrics" aria-label="Стан привʼязки прайсу">
                    <span><b>${linkedItems}</b> привʼязані</span>
                    <span><b>${unlinkedItems}</b> без прив’язки</span>
                </div>
            </div>
            <div class="price-sheet-note">
                <strong>Примітка для менеджера:</strong>
                змінюйте суму в Центрі ціни; ця панель показує привʼязану ціну та ярлик позиції без ручного дублювання.
            </div>
            ${orderedKeys.map(key => renderPriceCategory(key, groups[key])).join('')}
            ${renderPriceGraduationBridge()}
            <footer class="price-print-footer">
                Event Genix CRM · прайс для клієнтського показу, друку та PDF · ${updated}
            </footer>
        </section>`;
    } catch (err) {
        content.innerHTML = '<div class="empty-state">Помилка завантаження прайсу</div>';
        console.error('Price list error:', err);
    }
}

// ==========================================
// CALENDAR
// ==========================================
function setupCalendarNav() {
    document.getElementById('calPrev').addEventListener('click', () => {
        calendarDate.setMonth(calendarDate.getMonth() - 1, 1);
        renderCalendar();
    });
    document.getElementById('calNext').addEventListener('click', () => {
        calendarDate.setMonth(calendarDate.getMonth() + 1, 1);
        renderCalendar();
    });
    document.getElementById('calToday').addEventListener('click', () => {
        calendarDate = new Date();
        renderCalendar();
    });
}

async function renderCalendar() {
    const year = calendarDate.getFullYear();
    const month = calendarDate.getMonth();
    const monthStr = `${year}-${String(month + 1).padStart(2, '0')}`;

    const monthNames = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень',
                        'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'];
    document.getElementById('calTitle').textContent = `${monthNames[month]} ${year}`;

    const requestId = ++calendarLoadSequence;
    const grid = document.getElementById('calendarGrid');
    const detail = document.getElementById('calDetail');
    detail.style.display = 'none';
    detail.replaceChildren();
    calendarData = {};
    grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1" role="status">Завантаження календаря…</div>';
    try {
        const res = await apiFetch(`${API}/calendar?month=${monthStr}`);
        if (requestId !== calendarLoadSequence || !res) return;
        if (!res.ok) throw new Error('calendar_request_failed');
        const data = await res.json();
        if (requestId !== calendarLoadSequence) return;
        calendarData = data;
    } catch {
        if (requestId !== calendarLoadSequence) return;
        grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1" role="alert">Не вдалося завантажити календар. <button type="button">Повторити</button></div>';
        grid.querySelector('button').addEventListener('click', renderCalendar);
        return;
    }

    const dayNames = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];
    let html = dayNames.map(d => `<div class="calendar-header">${d}</div>`).join('');

    const firstDay = new Date(year, month, 1);
    let startDay = firstDay.getDay() - 1;
    if (startDay < 0) startDay = 6;

    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const today = new Date().toISOString().split('T')[0];

    // Previous month padding
    const prevMonthDays = new Date(year, month, 0).getDate();
    for (let i = startDay - 1; i >= 0; i--) {
        const d = prevMonthDays - i;
        html += `<div class="calendar-day other-month"><div class="calendar-day-num">${d}</div></div>`;
    }

    // Current month days
    for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const isToday = dateStr === today;
        const dayDesigns = calendarData[dateStr] || [];

        let dotsHtml = '';
        const show = dayDesigns.slice(0, 3);
        for (const dd of show) {
            const isImg = dd.mimeType && dd.mimeType.startsWith('image/');
            if (isImg) {
                dotsHtml += `<img class="calendar-dot" src="/images/brand/event-genix-mark.svg" alt="">`;
            } else {
                dotsHtml += `<span class="calendar-dot-more">📄</span>`;
            }
        }
        if (dayDesigns.length > 3) {
            dotsHtml += `<span class="calendar-dot-more">+${dayDesigns.length - 3}</span>`;
        }

        html += `<div class="calendar-day ${isToday ? 'today' : ''}" onclick="showCalendarDetail('${dateStr}')">
            <div class="calendar-day-num">${d}</div>
            <div class="calendar-day-dots">${dotsHtml}</div>
        </div>`;
    }

    // Next month padding
    const totalCells = startDay + daysInMonth;
    const remainder = totalCells % 7;
    if (remainder > 0) {
        for (let i = 1; i <= 7 - remainder; i++) {
            html += `<div class="calendar-day other-month"><div class="calendar-day-num">${i}</div></div>`;
        }
    }

    grid.innerHTML = html;
}

function showCalendarDetail(dateStr) {
    const detail = document.getElementById('calDetail');
    const dayDesigns = calendarData[dateStr] || [];

    if (dayDesigns.length === 0) {
        detail.style.display = 'none';
        return;
    }

    const dateObj = new Date(dateStr + 'T12:00:00');
    const formatted = dateObj.toLocaleDateString('uk-UA', { weekday: 'long', day: 'numeric', month: 'long' });

    detail.innerHTML = `<h4>📅 ${formatted} — ${dayDesigns.length} дизайн(ів)</h4>
        <div class="design-grid" style="grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));">
            ${dayDesigns.map(d => {
                const previewHtml = designCardPreviewContent(d, { compact: true });
                return `<div class="design-card" style="font-size:12px">
                    ${previewHtml}
                    <div class="design-card-body" style="padding:8px">
                        <div class="design-card-title">${esc(d.title)}</div>
                    </div>
                </div>`;
            }).join('')}
        </div>`;
    detail.style.display = '';
    hydrateDesignThumbnails(detail);
}
window.showCalendarDetail = showCalendarDetail;

// ==========================================
// NOTIFICATIONS
// ==========================================
function showNotification(message, type = '') {
    let c = document.getElementById('toastContainer');
    if (!c) { c = document.createElement('div'); c.id = 'toastContainer'; c.className = 'toast-container'; document.body.appendChild(c); }
    const t = document.createElement('div');
    t.className = 'toast' + (type ? ' ' + type : '');
    t.textContent = message;
    c.appendChild(t);
    setTimeout(() => { t.classList.add('toast-exit'); setTimeout(() => t.remove(), 300); }, 3000);
}

// ==========================================
// EXPOSE GLOBALS
// ==========================================
window.downloadDesign = downloadDesign;
window.copyDesign = copyDesign;
window.togglePin = togglePin;
window.deleteDesign = deleteDesign;
window.sendToTelegram = sendToTelegram;

// ==========================================
// CATALOGS
// ==========================================

const CATALOG_DESCRIPTIONS = {
    'best-dj': 'Музика, танці, кольоровий паперовий дощ і яскравий аквагрим! Ведучий-діджей запалить справжню вечірку, а на завершення — капсула часу з мріями та урочиста видача дипломів. Ідеальний вибір для класу, який любить рухатись!',
    'super-party': 'Класична програма з аніматорами у костюмах улюблених героїв! Захопливі ігри, конкурси, живі танці — а на фінал капсула часу з листами у майбутнє та урочиста видача дипломів на сцені. Перевірений формат, який обожнюють діти!',
    'science-party': 'Для розумників та допитливих! Починаємо з велком-зони, де ведучий-персонаж знайомить всіх. Потім — гра Мафія (інтелектуальний батл!) і фінальне шоу з сухим льодом: димові каскади, хімічні експерименти та магічні перетворення. Наука ще ніколи не була такою крутою!',
    'handmade-party': 'Створюй, їж і святкуй! Два крутих майстер-класи: кожен робить свій унікальний слайм (обирає колір та блискітки) та авторську піцу з улюбленою начинкою. А на завершення — капсула часу і дипломи. Ідеально для творчого класу!',
    'pizza-party': 'Піца + вечірка = ідеальний випускний! Спочатку кожен робить свою авторську піцу, а потім — два повних години нон-стоп анімації з аніматорами у костюмах героїв. Ігри, конкурси, танці — і все це з повним животом!',
    'squid-game': 'Для сміливих! Захоплива інтерактивна програма в стилі серіалу. Три ведучих у яскравих костюмах проводять кілька циклів ігор на швидкість, логіку та витримку. Два раунди, фінальний сюрприз і подарунки для переможців. Адреналін гарантовано!',
    'neon-party': 'Вечірка у світлі ультрафіолету! Неонова паперова дискотека, магічні мильні бульбашки що світяться, аквагрим який перетворює кожного на зірку неонової вечірки — і подарунки на пам\'ять. Це як потрапити всередину неонової мрії!'
};

const CATALOG_ICONS = {
    'best-dj': '🎧', 'super-party': '🎉', 'science-party': '🔬',
    'handmade-party': '🎨', 'pizza-party': '🍕', 'squid-game': '🦑', 'neon-party': '✨'
};

// Package color themes — vibrant, bold colors matching marketing materials
const CATALOG_THEMES = {
    'best-dj': {
        bg1: '#e0b8f0', bg2: '#d098e8', bg3: '#b878d8',
        accent: '#9333ea', accentLight: 'rgba(147,51,234,0.15)',
        heroGradient: 'linear-gradient(135deg, #7c3aed, #c026d3)',
        priceColor: '#9333ea'
    },
    'super-party': {
        bg1: '#f5dca0', bg2: '#ecd080', bg3: '#e0c060',
        accent: '#C9A84C', accentLight: 'rgba(201,168,76,0.15)',
        heroGradient: 'linear-gradient(135deg, #b8960a, #e8c84c)',
        priceColor: '#b8960a'
    },
    'science-party': {
        bg1: '#a8c8f0', bg2: '#88b0e8', bg3: '#6898e0',
        accent: '#2563eb', accentLight: 'rgba(37,99,235,0.15)',
        heroGradient: 'linear-gradient(135deg, #1d4ed8, #60a5fa)',
        priceColor: '#2563eb'
    },
    'handmade-party': {
        bg1: '#90e8c0', bg2: '#70d8a8', bg3: '#50c890',
        accent: '#059669', accentLight: 'rgba(5,150,105,0.15)',
        heroGradient: 'linear-gradient(135deg, #047857, #34d399)',
        priceColor: '#059669'
    },
    'pizza-party': {
        bg1: '#fce0a0', bg2: '#f8d080', bg3: '#f0c060',
        accent: '#d97706', accentLight: 'rgba(217,119,6,0.15)',
        heroGradient: 'linear-gradient(135deg, #b45309, #fbbf24)',
        priceColor: '#d97706'
    },
    'squid-game': {
        bg1: '#fca0a0', bg2: '#f07878', bg3: '#e85050',
        accent: '#dc2626', accentLight: 'rgba(220,38,38,0.15)',
        heroGradient: 'linear-gradient(135deg, #b91c1c, #f87171)',
        priceColor: '#dc2626'
    },
    'neon-party': {
        bg1: '#f0a0d8', bg2: '#e878c8', bg3: '#d850b0',
        accent: '#db2777', accentLight: 'rgba(219,39,119,0.15)',
        heroGradient: 'linear-gradient(135deg, #be185d, #f472b6)',
        priceColor: '#db2777'
    }
};

function catalogFormatDuration(min) {
    if (!min) return '0 хв';
    const h = Math.floor(min / 60);
    const m = min % 60;
    if (h === 0) return `${m} хв`;
    if (m === 0) return `${h} год`;
    return `${h} год ${m} хв`;
}

const SERVICE_ICONS = {
    'Вхід': '🎟️', 'Паперова дискотека': '🎵', 'Аквагрим': '🎨',
    'Капсула часу': '📦', 'Видача дипломів та вітання класу на сцені': '🎓',
    'Анімація': '🎪', 'Анімація 2 години': '🎪', 'Велком Зона': '👋',
    'Мафія': '🕵️', 'Шоу з сухим льодом': '🧊', 'МК "Слайм"': '🧪',
    'МК "Піца"': '🍕', 'Подарунки': '🎁', 'Неонова паперова дискотека': '🎵',
    'Неонові мильні бульбашки': '🫧', 'Неоновий аквагрим': '🎨',
    'Програма "Гра в кальмара" Ч.1': '🦑', 'Програма "Гра в кальмара" Ч.2': '🦑',
    'Шоу Бульбашок': '🫧', 'Шоу з сухим людом': '🧊',
    'Тимчасові тату': '🖌️', 'МК "Розпис футболок"': '👕',
    'МК "Термомозаїка"': '🧩', 'Тематична вечірка': '🎭',
    'Солодка вата': '🍬', 'Бармен шоу': '🍹'
};

// Detailed descriptions for each service
const SERVICE_DESCRIPTIONS = {
    'Аквагрим': 'Веселі та яскраві аквагрим-образи для дітей на вашому святі! Нехай маленькі гості насолоджуються перетворенням у фантастичних героїв та казкових тварин.',
    'Неоновий аквагрим': 'Магічний аквагрим, що світиться в ультрафіолеті! Кожна дитина стає зіркою неонової вечірки з яскравими візерунками.',
    'Паперова дискотека': 'Приєднуйтесь до нас на паперовій дискотеці! 80 кг яскравого паперу перетворюють місце проведення на райський куточок. Талановиті ведучі, популярна музика, танці та інтерактиви.',
    'Неонова паперова дискотека': 'Паперове шоу в ультрафіолетовому світлі! 80 кг неонового паперу, музика, танці — незабутня атмосфера свята.',
    'Капсула часу': 'Яскраве завершення вечірки. Ведучий збирає всіх учасників, всі пишуть ким вони хочуть стати через 10 років, що видатного хочуть зробити — кладуть у капсулу часу та урочисто заклеюють.',
    'Видача дипломів та вітання класу на сцені': 'Урочистий момент! Потім всім дітям заповнюють дипломи. Ведучий грає з дітьми в кілька ігор на сцені і вітає їх зі святом.',
    'Анімація': 'Захопливі ігри, конкурси та живі танці з аніматорами у костюмах улюблених героїв! Нон-стоп веселощі для всього класу.',
    'Анімація 2 години': 'Два повних години нон-стоп анімації! Аніматори у костюмах героїв проводять ігри, конкурси, танці — найвеселіший формат.',
    'Велком Зона': 'Ведучий-персонаж зустрічає всіх гостей, знайомить між собою та створює атмосферу свята з перших хвилин.',
    'Мафія': 'Інтелектуальний батл! Захоплива гра Мафія з ведучим — діти вчаться дедукції, логіці та командній грі.',
    'Шоу з сухим льодом': 'Димові каскади, хімічні експерименти та магічні перетворення! Наука ще ніколи не була такою крутою — шоу що вражає.',
    'МК "Слайм"': 'Кожен робить свій унікальний слайм — обирає колір та блискітки. Творчий процес та чудовий подарунок на пам\'ять!',
    'МК "Піца"': 'Кожна дитина робить свою авторську піцу з улюбленою начинкою. Смачно, весело та креативно!',
    'Подарунки': 'Кожен учасник отримує подарунок на пам\'ять про незабутнє свято!',
    'Неонові мильні бульбашки': 'Магічні мильні бульбашки що світяться в ультрафіолеті! Казкова атмосфера, від якої діти в захваті.',
    'Вхід': 'Вхід до розважального парку — простір для свята та пригод!',
    'Програма "Гра в кальмара" Ч.1': 'Перший раунд захопливої програми! Три ведучих у костюмах проводять ігри на швидкість, логіку та витримку.',
    'Програма "Гра в кальмара" Ч.2': 'Фінальний раунд з новими випробуваннями! Сюрпризи, адреналін та подарунки для переможців.'
};

// Auto-catalog color themes (for non-graduation catalogs)
const PAGE_THEMES = {
    gold:    { bg1: '#2d2006', bg2: '#3d2e0a', bg3: '#4d3c12', accent: '#C9A84C', priceColor: '#6EE7B7' },
    purple:  { bg1: '#1a0a2e', bg2: '#2d1654', bg3: '#3f2272', accent: '#a855f7', priceColor: '#6EE7B7' },
    cyan:    { bg1: '#0a1a2e', bg2: '#0e2a4a', bg3: '#123a66', accent: '#06b6d4', priceColor: '#6EE7B7' },
    green:   { bg1: '#0a2e1a', bg2: '#0e4a2a', bg3: '#12663a', accent: '#22c55e', priceColor: '#6EE7B7' },
    red:     { bg1: '#2e0a0a', bg2: '#4a1616', bg3: '#662222', accent: '#ef4444', priceColor: '#FDE68A' },
    pink:    { bg1: '#2e0a1a', bg2: '#4a1630', bg3: '#662246', accent: '#ec4899', priceColor: '#6EE7B7' },
    orange:  { bg1: '#2e1a0a', bg2: '#4a2e16', bg3: '#664222', accent: '#f97316', priceColor: '#6EE7B7' },
};

let catalogPackages = [];
let catalogOpenGeneration = 0;
let catalogMetadataGeneration = 0;
let catalogViewerMessage = '';
let catalogSourceContext = null;
let currentCatalogPage = 0;
let _viewerCatalogType = 'graduation'; // 'graduation' or auto-catalog slug
const CATALOG_UI_MODES = {
    LIST: 'catalog_list',
    INLINE: 'catalog_inline_editor',
    VIEWER: 'catalog_fullscreen_viewer'
};
let _catalogUiMode = CATALOG_UI_MODES.LIST;
let _catalogReturnMode = CATALOG_UI_MODES.LIST;

function setCatalogUiMode(mode) {
    _catalogUiMode = mode;
    const tab = document.getElementById('tabCatalogs');
    const inline = document.getElementById('inlineCatalogView');
    const viewer = document.getElementById('catalogViewer');
    if (!tab || !viewer) return;

    const tabChildren = Array.from(tab.children).filter(el => el.id !== 'inlineCatalogView' && el.id !== 'catalogViewer');
    const isViewerMode = mode === CATALOG_UI_MODES.VIEWER;
    const isGraduationViewer = isViewerMode && _viewerCatalogType === 'graduation';
    viewer.dataset.catalogViewerType = isViewerMode ? _viewerCatalogType : '';
    document.body.classList.toggle('catalog-viewer-open', isViewerMode);
    document.body.classList.toggle('catalog-graduation-viewer-open', isGraduationViewer);
    document.body.classList.toggle('catalog-inline-open', mode === CATALOG_UI_MODES.INLINE);
    document.body.style.overflow = (isViewerMode && !isGraduationViewer) ? 'hidden' : '';

    if (mode === CATALOG_UI_MODES.LIST) {
        tabChildren.forEach(el => { el.style.display = ''; });
        if (inline) inline.style.display = 'none';
        viewer.style.display = 'none';
        return;
    }

    if (mode === CATALOG_UI_MODES.INLINE) {
        tabChildren.forEach(el => { el.style.display = 'none'; });
        if (inline) inline.style.display = '';
        viewer.style.display = 'none';
        return;
    }

    if (mode === CATALOG_UI_MODES.VIEWER) {
        if (inline) inline.style.display = 'none';
        viewer.style.display = 'flex';
    }
}

async function loadCatalogs() {
    const generation = ++catalogMetadataGeneration;
    const context = window.getLegacyBusinessSurfaceContextKey?.('catalogs');
    const countEl = document.getElementById('catalogPackageCount');
    if (countEl) countEl.textContent = 'Пакетів: —';
    try {
        const res = await apiFetch('/api/graduation/packages');
        if (!res || !res.ok) return null;
        const data = await res.json();
        if (!Array.isArray(data)) return null;
        if (generation === catalogMetadataGeneration && context === window.getLegacyBusinessSurfaceContextKey?.('catalogs')) {
            if (countEl) countEl.textContent = 'Пакетів: ' + data.length;
            const updatedEl = document.getElementById('catalogUpdated');
            if (updatedEl) updatedEl.textContent = 'Оновлено: ' + new Date().toLocaleDateString('uk-UA');
        }
        return context === window.getLegacyBusinessSurfaceContextKey?.('catalogs') ? data : null;
    } catch (err) {
        console.error('Load catalogs error:', err);
        return null;
    }
}

async function openCatalog(catalogId) {
    const generation = ++catalogOpenGeneration;
    const context = window.getLegacyBusinessSurfaceContextKey?.('catalogs');
    _viewerCatalogType = catalogId;
    catalogPackages = [];
    catalogViewerMessage = 'Завантаження каталогу…';
    renderCatalogViewer();
    try {
        let pages;
        if (catalogId === 'graduation') {
            pages = await loadCatalogs();
        } else {
            const availability = window.getLegacyBusinessSurfaceAvailability?.('catalogs');
            if (availability?.available === false) throw window.legacyBusinessSurfaceError?.('catalogs') || new Error(availability.message);
            const res = await apiFetch(`/api/catalogs/${encodeURIComponent(catalogId)}/pages`);
            if (!res || !res.ok) throw new Error('Catalog unavailable');
            const data = await res.json();
            pages = Array.isArray(data.pages) ? data.pages.filter(p => p.is_active !== false) : null;
        }
        if (generation !== catalogOpenGeneration || context !== window.getLegacyBusinessSurfaceContextKey?.('catalogs')) return;
        if (!Array.isArray(pages)) throw new Error('Catalog unavailable');
        catalogPackages = pages;
        catalogSourceContext = context;
        catalogViewerMessage = 'Каталог порожній';
        renderCurrentPage();
    } catch (err) {
        if (generation !== catalogOpenGeneration || context !== window.getLegacyBusinessSurfaceContextKey?.('catalogs')) return;
        catalogPackages = [];
        catalogViewerMessage = err.code === 'catalogs_not_migrated' ? err.message
            : 'Не вдалося завантажити каталог. Закрийте перегляд і спробуйте ще раз.';
        renderCurrentPage();
    }
}
function renderCatalogViewer() {
    currentCatalogPage = 0;
    const viewer = document.getElementById('catalogViewer');
    if (!viewer) return;
    const inline = document.getElementById('inlineCatalogView');
    if (_catalogUiMode !== CATALOG_UI_MODES.VIEWER) {
        _catalogReturnMode = (document.body.classList.contains('catalog-inline-open') || (inline && inline.style.display !== 'none' && inline.offsetParent !== null))
            ? CATALOG_UI_MODES.INLINE
            : CATALOG_UI_MODES.LIST;
    }
    setCatalogUiMode(CATALOG_UI_MODES.VIEWER);
    renderCurrentPage();

    // Keyboard navigation
    if (viewer._keyHandler) {
        document.removeEventListener('keydown', viewer._keyHandler);
    }
    viewer._keyHandler = (e) => {
        if (e.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
        if (e.key === 'ArrowRight') catalogNext();
        else if (e.key === 'ArrowLeft') catalogPrev();
        else if (e.key === 'Escape') closeCatalog();
    };
    document.addEventListener('keydown', viewer._keyHandler);
}

function renderCurrentPage() {
    const pkg = catalogPackages[currentCatalogPage];
    const prev = document.getElementById('catalogPrevBtn');
    const next = document.getElementById('catalogNextBtn');
    if (prev) prev.disabled = !pkg || currentCatalogPage === 0;
    if (next) next.disabled = !pkg || currentCatalogPage >= catalogPackages.length - 1;
    if (!pkg) {
        document.getElementById('catalogPages').textContent = catalogViewerMessage;
        document.getElementById('catalogPageIndicator').textContent = '0 / 0';
        return;
    }
    const html = _viewerCatalogType === 'graduation'
        ? buildCatalogPageHtml(pkg)
        : buildAutoPageHtml(pkg);
    document.getElementById('catalogPages').innerHTML = html;
    document.getElementById('catalogPageIndicator').textContent =
        `${currentCatalogPage + 1} / ${catalogPackages.length}`;
}

function catalogNext() {
    if (currentCatalogPage < catalogPackages.length - 1) {
        currentCatalogPage++;
        renderCurrentPage();
    }
}

function catalogPrev() {
    if (currentCatalogPage > 0) {
        currentCatalogPage--;
        renderCurrentPage();
    }
}

function closeCatalog() {
    ++catalogOpenGeneration;
    const viewer = document.getElementById('catalogViewer');
    if (viewer && viewer._keyHandler) {
        document.removeEventListener('keydown', viewer._keyHandler);
        viewer._keyHandler = null;
    }
    setCatalogUiMode(_catalogReturnMode === CATALOG_UI_MODES.INLINE ? CATALOG_UI_MODES.INLINE : CATALOG_UI_MODES.LIST);
}

['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessProfileChanged', 'permissions:lifecycle'].forEach(event => {
    window.addEventListener(event, () => {
        ++catalogOpenGeneration;
        ++catalogMetadataGeneration;
        catalogPackages = [];
        catalogSourceContext = null;
        catalogViewerMessage = 'Бізнес змінився. Відкрийте каталог повторно.';
        const pages = document.getElementById('catalogPages');
        if (pages) pages.textContent = '';
        const count = document.getElementById('catalogPackageCount');
        if (count) count.textContent = 'Пакетів: —';
        _catalogReturnMode = CATALOG_UI_MODES.LIST;
        closeCatalog();
    });
});
window.addEventListener('legacyBusinessSurfaceUnavailable', event => {
    if (event.detail?.surface !== 'catalogs' || _viewerCatalogType === 'graduation') return;
    ++catalogOpenGeneration;
    catalogPackages = [];
    catalogSourceContext = null;
    catalogViewerMessage = event.detail.message;
    renderCurrentPage();
});

function printCatalog(catalogId) {
    if (catalogId === 'graduation' || _viewerCatalogType === 'graduation') {
        openGraduationCatalogPrintDocument();
        return;
    }
    if (catalogPackages.length === 0) {
        loadCatalogs().then(() => {
            if (catalogPackages.length > 0) doPrintCatalog();
        });
        return;
    }
    doPrintCatalog();
}

function doPrintCatalog() {
    if (catalogSourceContext !== window.getLegacyBusinessSurfaceContextKey?.('catalogs')) return;
    if (_viewerCatalogType !== 'graduation' && window.getLegacyBusinessSurfaceAvailability?.('catalogs')?.available === false) return;
    const viewer = document.getElementById('catalogViewer');
    if (!viewer) return;
    setCatalogUiMode(CATALOG_UI_MODES.VIEWER);
    document.body.classList.add('printing-catalog');

    const container = document.getElementById('catalogPages');
    const renderFn = _viewerCatalogType === 'graduation' ? buildCatalogPageHtml : buildAutoPageHtml;
    container.innerHTML = catalogPackages.map(pkg => renderFn(pkg)).join('');

    setTimeout(() => {
        window.print();
        document.body.classList.remove('printing-catalog');
        closeCatalog();
    }, 300);
}

function getGraduationPrintUrl(packageSlug) {
    const token = localStorage.getItem('pzp_token') || '';
    const params = new URLSearchParams();
    params.set('token', token);
    params.set('print', '1');
    if (packageSlug) params.set('package', packageSlug);
    return `${window.API_BASE || ''}/api/graduation/catalog/export?${params.toString()}`;
}

function openGraduationCatalogPrintDocument(packageSlug) {
    const url = getGraduationPrintUrl(packageSlug);
    const printWin = window.open(url, '_blank');
    if (!printWin && typeof showNotification === 'function') {
        showNotification('Браузер заблокував вікно друку. Дозвольте popup для CRM.', 'error');
    }
}

function buildCatalogPageHtml(pkg) {
    const icon = CATALOG_ICONS[pkg.slug] || '🎉';
    const desc = CATALOG_DESCRIPTIONS[pkg.slug] || '';
    const theme = CATALOG_THEMES[pkg.slug] || CATALOG_THEMES['super-party'];
    const totalPrice = pkg.totalPerChild || 0;
    const totalDuration = pkg.totalDuration || 0;

    // Services grid — 2 columns, filter out "Вхід"
    const servicesHtml = pkg.services
        .filter(svc => svc.serviceName !== 'Вхід')
        .map(svc => {
            const svcIcon = SERVICE_ICONS[svc.serviceName] || '🎯';
            const dur = svc.durationMin > 0
                ? `<span class="csvc-dur">${svc.durationMin} хв</span>`
                : '';
            return `
                <div class="csvc-card">
                    <span class="csvc-icon">${svcIcon}</span>
                    <span class="csvc-name">${esc(svc.serviceName)}</span>
                    ${dur}
                </div>`;
        }).join('');

    const durationStr = catalogFormatDuration(totalDuration);
    const kidsStr = `${pkg.minKids || 7}–${pkg.maxKids || 50}`;

    const bannerSrc = `/images/catalogs/graduation/${pkg.slug}-banner.png`;

    return `
        <div class="cat-page" data-package="${pkg.slug}"
             style="--cat-bg1:${theme.bg1};--cat-bg2:${theme.bg2};--cat-bg3:${theme.bg3};--cat-accent:${theme.accent};--cat-price:${theme.priceColor}">
            <!-- HERO with banner image overlay -->
            <div class="cat-hero">
                <img class="cat-hero-img" src="${bannerSrc}" alt="${esc(pkg.name)}"
                     onerror="this.style.display='none'">
                <div class="cat-hero-content">
                    <h1 class="cat-title">${esc(pkg.name).toUpperCase()}</h1>
                    <p class="cat-subtitle">Програма випускного свята</p>
                </div>
            </div>
            <!-- STATS -->
            <div class="cat-stats">
                <div class="cat-stat">
                    <span class="cat-stat-val">${durationStr}</span>
                    <span class="cat-stat-lbl">тривалість</span>
                </div>
                <div class="cat-stat-divider"></div>
                <div class="cat-stat">
                    <span class="cat-stat-val">${kidsStr}</span>
                    <span class="cat-stat-lbl">дітей</span>
                </div>
                <div class="cat-stat-divider"></div>
                <div class="cat-stat cat-stat-price">
                    <span class="cat-price-val">${totalPrice.toLocaleString('uk-UA')} ₴</span>
                    <span class="cat-stat-lbl">за дитину</span>
                </div>
            </div>
            <!-- SERVICES -->
            <div class="cat-body">
                <div class="cat-section-title">Що входить у програму</div>
                <div class="cat-services">${servicesHtml}</div>
                ${desc ? `<div class="cat-desc">${esc(desc)}</div>` : ''}
            </div>
            <!-- FOOTER -->
            <div class="cat-footer">
                ${catalogCompanyFooter()}
            </div>
            <!-- ACTIONS (hidden in print) -->
            <div class="cat-actions">
                <button class="cat-btn cat-btn-print" onclick="printCatalogPage('graduation', '${pkg.slug}')">🖨️ Друк / PDF</button>
            </div>
        </div>
    `;
}

/**
 * buildAutoPageHtml — renders auto-catalog pages using SAME CSS as graduation.
 * Uses .cat-page, .cat-hero, .cat-stats, .cat-services, .cat-footer classes.
 * @param {Object} page - catalog_pages row (title, subtitle, description, price_label, image_url, items, theme, details)
 */
function buildAutoPageHtml(page) {
    const theme = PAGE_THEMES[page.theme || 'gold'] || PAGE_THEMES.gold;
    const det = page.details || {};
    const layoutStyle = page.layout_style === 'product' ? ' cat-style-product' : '';
    const imageUrl = page.image_url || '';
    const title = page.title || '';
    const subtitle = page.subtitle || '';
    const priceLabel = page.price_label || (page.price != null ? `${Number(page.price).toLocaleString('uk-UA')} ₴` : '');

    // Items grid (same .csvc-card as graduation services)
    let itemsHtml = '';
    const items = Array.isArray(page.items) ? page.items : [];
    if (items.length > 0) {
        itemsHtml = items.map(item => `
            <div class="csvc-card">
                <span class="csvc-icon">${esc(item.icon || '🎯')}</span>
                <span class="csvc-name">${esc(item.name || '')}</span>
                ${item.detail ? `<span class="csvc-dur">${esc(item.detail)}</span>` : ''}
            </div>`).join('');
    }

    // Stats row
    let statsHtml = '';
    const statParts = [];
    if (det.duration) statParts.push({ val: det.duration, lbl: 'тривалість' });
    if (det.kids) statParts.push({ val: det.kids, lbl: 'дітей' });
    if (det.age) statParts.push({ val: det.age, lbl: 'вік' });
    if (priceLabel) statParts.push({ val: priceLabel, lbl: det.price_note || '', isPrice: true });
    if (statParts.length > 0) {
        statsHtml = statParts.map((s, i) => {
            const divider = i < statParts.length - 1 ? '<div class="cat-stat-divider"></div>' : '';
            return `<div class="cat-stat${s.isPrice ? ' cat-stat-price' : ''}">
                <span class="${s.isPrice ? 'cat-price-val' : 'cat-stat-val'}">${esc(s.val)}</span>
                <span class="cat-stat-lbl">${esc(s.lbl)}</span>
            </div>${divider}`;
        }).join('');
    }

    // Cover page (page_number === 0)
    if (page.page_number === 0) {
        const bgUrl = page.background_url || page.image_url || '';
        const company = window.CrmCompany || {};
        return `
        <div class="cat-page" style="--cat-bg1:${theme.bg1};--cat-bg2:${theme.bg2};--cat-bg3:${theme.bg3};--cat-accent:${theme.accent};--cat-price:${theme.priceColor}">
            <div class="cat-page-cover">
                ${bgUrl ? `<div class="cat-page-cover-bg" style="background-image:${cssUrl(bgUrl)}"></div>` : ''}
                <div class="cat-page-cover-content">
                    <div style="font-size:48px;margin-bottom:16px;opacity:0.8">🏰</div>
                    <h1>${esc(title)}</h1>
                    ${subtitle ? `<p>${esc(subtitle)}</p>` : ''}
                    <div class="catalog-cover-contacts" style="margin-top:24px;opacity:0.7;font-size:14px">
                        ${company.phone ? `<p>📞 ${esc(company.phone)}</p>` : ''}
                        ${company.address ? `<p>📍 ${esc(company.address)}</p>` : ''}
                    </div>
                </div>
            </div>
        </div>`;
    }

    // Regular content page
    return `
        <div class="cat-page${layoutStyle}" style="--cat-bg1:${theme.bg1};--cat-bg2:${theme.bg2};--cat-bg3:${theme.bg3};--cat-accent:${theme.accent};--cat-price:${theme.priceColor}">
            <div class="cat-hero">
                ${imageUrl ? `<img class="cat-hero-img" src="${esc(imageUrl)}" alt="${esc(title)}" onerror="this.style.display='none'">` : ''}
                <div class="cat-hero-content">
                    <h1 class="cat-title">${esc(title).toUpperCase()}</h1>
                    ${subtitle ? `<p class="cat-subtitle">${esc(subtitle)}</p>` : ''}
                </div>
            </div>
            ${statsHtml ? `<div class="cat-stats">${statsHtml}</div>` : ''}
            <div class="cat-body">
                ${itemsHtml ? `<div class="cat-section-title">Що входить</div><div class="cat-services">${itemsHtml}</div>` : ''}
                ${page.description && !itemsHtml ? `<div class="cat-desc">${esc(page.description)}</div>` : ''}
                ${page.description && itemsHtml ? `<div class="cat-desc" style="margin-top:12px">${esc(page.description)}</div>` : ''}
            </div>
            <div class="cat-footer">
                ${catalogCompanyFooter()}
            </div>
            <div class="cat-actions">
                <button class="cat-btn cat-btn-print" onclick="printCatalogPage('${_viewerCatalogType}', '${page.page_number}')">🖨️ Друк / PDF</button>
            </div>
        </div>
    `;
}

function printCatalogPage(catalogId, slugOrPageNum) {
    if (catalogId === 'graduation') {
        openGraduationCatalogPrintDocument(slugOrPageNum);
        return;
    }
    if (catalogSourceContext !== window.getLegacyBusinessSurfaceContextKey?.('catalogs')
        || window.getLegacyBusinessSurfaceAvailability?.('catalogs')?.available === false) return;
    let pkg;
    let renderFn;
    pkg = catalogPackages.find(p => String(p.page_number) === String(slugOrPageNum));
    renderFn = buildAutoPageHtml;
    if (!pkg) return;

    const container = document.getElementById('catalogPages');
    const prevHtml = container.innerHTML;
    const viewer = document.getElementById('catalogViewer');
    const previousMode = _catalogUiMode;

    container.innerHTML = renderFn(pkg);
    setCatalogUiMode(CATALOG_UI_MODES.VIEWER);
    document.body.classList.add('printing-catalog');

    setTimeout(() => {
        window.print();
        document.body.classList.remove('printing-catalog');
        container.innerHTML = prevHtml;
        setCatalogUiMode(previousMode === CATALOG_UI_MODES.INLINE ? CATALOG_UI_MODES.INLINE : CATALOG_UI_MODES.LIST);
    }, 400);
}

// ==========================================
// EXPOSE GLOBALS
// ==========================================
try {
    window.openCatalog = openCatalog;
    window.closeCatalog = closeCatalog;
    window.CATALOG_UI_MODES = CATALOG_UI_MODES;
    window.setCatalogUiMode = setCatalogUiMode;
    window.catalogNext = catalogNext;
    window.catalogPrev = catalogPrev;
    window.printCatalog = printCatalog;
    window.printCatalogPage = printCatalogPage;
    window.openGraduationCatalogPrintDocument = openGraduationCatalogPrintDocument;
    window.buildAutoPageHtml = buildAutoPageHtml;
    window.downloadDesign = downloadDesign;
    window.copyDesign = copyDesign;
    window.togglePin = togglePin;
    window.deleteDesign = deleteDesign;
    window.sendToTelegram = sendToTelegram;
    window.openLightbox = openLightbox;
    window.openEditModal = openEditModal;
    window.filterByTag = filterByTag;
    window.filterCollection = filterCollection;
    window.deleteCollection = deleteCollection;
    window.showCalendarDetail = showCalendarDetail;
    window.closeTelegramCaption = closeTelegramCaption;
    window.submitTelegramCaption = submitTelegramCaption;
    window.removeEditTag = removeEditTag;
    window.hideTagAutocomplete = hideTagAutocomplete;
    window.addEditTag = addEditTag;
} catch (e) { console.error('EXPOSE GLOBALS error:', e); }
