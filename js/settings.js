/**
 * settings.js - Історія, каталог програм, лінії/аніматори, Telegram, налаштування
 */

function _escS(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ==========================================
// ПОКАЗ ІСТОРІЇ
// ==========================================

// v5.16: History with filters and pagination
const HISTORY_PAGE_SIZE = 50;
let historyCurrentOffset = 0;

async function showHistory() {
    if (!canViewHistory()) return;
    historyCurrentOffset = 0;
    const modal = document.getElementById('historyModal');
    const container = document.getElementById('historyList');
    if (container) {
        container.innerHTML = window.ActionHistoryView
            ? window.ActionHistoryView.renderState('Завантажуємо історію змін...', { role: 'status' })
            : '<div class="loading-spinner">Завантаження історії...</div>';
    }
    // openModal moves focus into the window and keeps Tab inside it.
    if (modal && typeof openModal === 'function') openModal(modal, document.activeElement);
    else modal?.classList.remove('hidden');
    await loadHistoryPage();
}

function getHistoryFilters() {
    return {
        action: document.getElementById('historyFilterAction')?.value || '',
        user: document.getElementById('historyFilterUser')?.value.trim() || '',
        from: document.getElementById('historyFilterFrom')?.value || '',
        to: document.getElementById('historyFilterTo')?.value || ''
    };
}

async function loadHistoryPage() {
    const filters = getHistoryFilters();
    const result = await apiGetHistory({
        ...filters,
        limit: HISTORY_PAGE_SIZE,
        offset: historyCurrentOffset
    });
    const items = Array.isArray(result?.items) ? result.items : [];
    const total = Number(result?.total || items.length || 0);

    // Stats
    const statsEl = document.getElementById('historyStats');
    if (statsEl) {
        statsEl.textContent = `Знайдено: ${total} запис${total === 1 ? '' : total < 5 ? 'и' : 'ів'}`;
    }

    // Render items
    const container = document.getElementById('historyList');
    if (!container) return;
    if (!window.ActionHistoryView) {
        container.innerHTML = '<div class="empty-state"><div class="empty-state-icon">📋</div><div class="empty-state-title">Історія порожня</div><div class="empty-state-text">Оновіть сторінку, щоб завантажити спільний renderer історії.</div></div>';
    } else if (items.length === 0) {
        container.innerHTML = '<div class="empty-state action-history-empty"><div class="empty-state-icon">📋</div><div class="empty-state-title">Історія порожня</div><div class="empty-state-text">Тут зʼявляться записи про створення, редагування та видалення бронювань</div></div>';
    } else {
        container.innerHTML = window.ActionHistoryView.renderList(items, {
            kind: 'general',
            listClass: 'history-list-inner',
            rowClass: 'history-entry',
            emptyMessage: 'Історія порожня'
        });
    }
    container.scrollTop = 0;

    // Pagination
    const pagEl = document.getElementById('historyPagination');
    const prevBtn = document.getElementById('historyPrevPage');
    const nextBtn = document.getElementById('historyNextPage');
    const pageInfo = document.getElementById('historyPageInfo');
    if (pagEl && total > HISTORY_PAGE_SIZE) {
        pagEl.classList.remove('hidden');
        const page = Math.floor(historyCurrentOffset / HISTORY_PAGE_SIZE) + 1;
        const totalPages = Math.ceil(total / HISTORY_PAGE_SIZE);
        pageInfo.textContent = `${page} / ${totalPages}`;
        prevBtn.disabled = historyCurrentOffset === 0;
        nextBtn.disabled = historyCurrentOffset + HISTORY_PAGE_SIZE >= total;
    } else if (pagEl) {
        pagEl.classList.add('hidden');
    }
}

// ==========================================
// РОЗВАЖАЛЬНІ ПРОГРАМИ (каталог)
// ==========================================

async function showProgramsCatalog() {
    const modal = document.getElementById('programsCatalogModal');
    const container = document.getElementById('programsCatalogList');
    // AC-22: product edit/deactivate follow routes/products.js requireAction('products.manage').
    const manage = typeof canAccess === 'function' && canAccess('products.manage') === true;

    // v7.0: Load products from API (with fallback)
    container.innerHTML = '<div class="loading-spinner">Завантаження каталогу...</div>';
    modal.classList.remove('hidden');

    // v7.1: Load all products (including inactive) for managers
    const allProducts = manage ? (await apiGetProducts(false) || PROGRAMS) : await getProducts();
    // Map API format for manage mode
    const products = manage ? allProducts.map(p => ({
        id: p.id, code: p.code, label: p.label, name: p.name, icon: p.icon,
        category: p.category, duration: p.duration, price: p.price, hosts: p.hosts,
        age: p.ageRange || p.age, kids: p.kidsCapacity || p.kids,
        description: p.description, perChild: p.isPerChild || p.perChild,
        hasFiller: p.hasFiller, isCustom: p.isCustom, isActive: p.isActive !== false,
        sortOrder: p.sortOrder || p.sort_order || 0
    })) : allProducts;

    let html = '';

    // v7.1: Add product button for admin/manager
    if (manage) {
        html += `<div class="catalog-manage-bar">
            <button class="btn-submit btn-catalog-add" onclick="openProductForm()">+ Додати програму</button>
        </div>`;
    }

    CATEGORY_ORDER_CATALOG.forEach(cat => {
        const programs = products.filter(p => p.category === cat);
        if (programs.length === 0) return;

        html += `<div class="catalog-category">
            <h4 class="catalog-category-title ${cat}">${CATEGORY_ICONS_CATALOG[cat] || ''} ${CATEGORY_NAMES_CATALOG[cat] || cat}</h4>
            <div class="catalog-programs">`;

        programs.forEach(p => {
            const priceText = p.perChild ? `${formatPrice(p.price)}/дит` : formatPrice(p.price);
            const durationText = p.duration > 0 ? `${p.duration} хв` : '';
            const hostsText = p.hosts > 0 ? `${p.hosts} вед.` : '';
            const infoItems = [durationText, hostsText].filter(Boolean).join(', ');
            const inactiveClass = p.isActive === false ? ' catalog-inactive' : '';

            html += `
                <div class="catalog-program-card ${cat}${inactiveClass}" data-product-id="${p.id}">
                    <div class="catalog-program-header">
                        <span class="catalog-icon">${_escS(p.icon)}</span>
                        <div class="catalog-program-info">
                            <span class="catalog-program-name">${escapeHtml(p.name)}${p.isActive === false ? ' <span class="catalog-badge-inactive">неактивна</span>' : ''}</span>
                            <span class="catalog-program-meta">${priceText}${infoItems ? ' · ' + infoItems : ''}</span>
                        </div>
                        ${manage ? `<div class="catalog-card-actions">
                            <button class="btn-catalog-edit" onclick="openProductForm('${p.id}')" title="Редагувати">&#9998;</button>
                            ${p.isActive !== false ? `<button class="btn-catalog-delete" onclick="deleteProduct('${p.id}')" title="Деактивувати">&#10005;</button>` : ''}
                        </div>` : ''}
                    </div>
                    ${p.age || p.kids ? `<div class="catalog-program-tags">
                        ${p.age ? `<span class="catalog-tag age">${escapeHtml(p.age)}</span>` : ''}
                        ${p.kids ? `<span class="catalog-tag kids">${escapeHtml(p.kids)} діт</span>` : ''}
                    </div>` : ''}
                    ${p.description ? `<p class="catalog-program-desc">${escapeHtml(p.description)}</p>` : ''}
                </div>
            `;
        });

        html += `</div></div>`;
    });

    container.innerHTML = html;
}

// v7.1: Open product form (create or edit)
async function openProductForm(productId) {
    const modal = document.getElementById('productFormModal');
    const title = document.getElementById('productFormTitle');
    const form = document.getElementById('productForm');

    form.reset();
    form.dataset.productId = '';

    if (productId) {
        title.textContent = 'Редагувати програму';
        form.dataset.productId = productId;

        // Load product data
        const product = await apiGetProduct(productId);
        if (!product) {
            showNotification('Не вдалося завантажити програму', 'error');
            return;
        }

        document.getElementById('pf-code').value = product.code || '';
        document.getElementById('pf-label').value = product.label || '';
        document.getElementById('pf-name').value = product.name || '';
        document.getElementById('pf-icon').value = product.icon || '';
        document.getElementById('pf-category').value = product.category || '';
        document.getElementById('pf-duration').value = product.duration || 0;
        document.getElementById('pf-price').value = product.price || 0;
        document.getElementById('pf-hosts').value = product.hosts || 1;
        document.getElementById('pf-age').value = product.ageRange || '';
        document.getElementById('pf-kids').value = product.kidsCapacity || '';
        document.getElementById('pf-description').value = product.description || '';
        document.getElementById('pf-perchild').checked = product.isPerChild || false;
        document.getElementById('pf-filler').checked = product.hasFiller || false;
        document.getElementById('pf-active').checked = product.isActive !== false;
        document.getElementById('pf-sort').value = product.sortOrder || 0;
    } else {
        title.textContent = 'Нова програма';
        document.getElementById('pf-active').checked = true;
        document.getElementById('pf-hosts').value = 1;
        document.getElementById('pf-duration').value = 60;
        document.getElementById('pf-price').value = 0;
        document.getElementById('pf-sort').value = 0;
    }

    modal.classList.remove('hidden');
    if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.remember(modal);
}

// v7.1: Save product (create or update)
async function saveProduct() {
    const form = document.getElementById('productForm');
    const productId = form.dataset.productId;
    const priceInput = document.getElementById('pf-price');
    const priceText = priceInput?.value.trim() ?? '';
    if (priceInput?.validity?.badInput || !/^\d*$/.test(priceText) || Number(priceText) > 2147483647) {
        priceInput?.focus();
        showNotification('Вкажіть цілу ціну від 0 до 2147483647 грн.', 'error');
        return { success: false, error: 'invalid_price' };
    }

    const code = document.getElementById('pf-code')?.value.trim();
    const label = document.getElementById('pf-label')?.value.trim();
    const name = document.getElementById('pf-name')?.value.trim();

    if (!code || !label || !name) {
        showNotification('Заповніть поля: Код, Мітка, Назва', 'error');
        return;
    }

    const data = {
        code,
        label,
        name,
        icon: document.getElementById('pf-icon')?.value.trim(),
        category: document.getElementById('pf-category')?.value,
        duration: parseInt(document.getElementById('pf-duration')?.value) || 0,
        price: Number(priceText),
        hosts: parseInt(document.getElementById('pf-hosts')?.value) || 1,
        ageRange: document.getElementById('pf-age')?.value.trim() || null,
        kidsCapacity: document.getElementById('pf-kids')?.value.trim() || null,
        description: document.getElementById('pf-description')?.value.trim() || null,
        isPerChild: document.getElementById('pf-perchild')?.checked,
        hasFiller: document.getElementById('pf-filler')?.checked,
        isActive: document.getElementById('pf-active')?.checked,
        sortOrder: parseInt(document.getElementById('pf-sort')?.value) || 0
    };

    let result;
    if (productId) {
        result = await apiUpdateProduct(productId, data);
    } else {
        result = await apiCreateProduct(data);
    }

    if (result.success) {
        document.getElementById('productFormModal')?.classList.add('hidden');
        // Invalidate products cache
        AppState.products = null;
        AppState.productsLoadedAt = 0;
        // Refresh catalog
        await showProgramsCatalog();
    } else {
        showNotification(result.error || 'Помилка', 'error');
    }
}

// v7.1: Delete (deactivate) product
async function deleteProduct(productId) {
    if (!await confirmModal('Деактивувати цю програму? Вона зникне з каталогу бронювань.', { type: 'danger' })) return;

    const result = await apiDeleteProduct(productId);
    if (result.success) {
        AppState.products = null;
        AppState.productsLoadedAt = 0;
        await showProgramsCatalog();
    } else {
        showNotification(result.error || 'Помилка', 'error');
    }
}

// ==========================================
// ЛІНІЇ (АНІМАТОРИ)
// ==========================================

// v3.9: Modal instead of prompt() for note input
function showNoteModal() {
    const modal = document.getElementById('noteModal');
    const input = document.getElementById('noteModalInput');
    if (!modal || !input) {
        return promptModal('Примітка (опціонально):').then(v => v || '');
    }
    return new Promise((resolve) => {
        input.value = '';
        const okButton = document.getElementById('noteModalOk');
        const cancelButton = document.getElementById('noteModalCancel');
        let answer = null;

        // Every way out (button, Escape, closeAllModals) passes through hide,
        // so the waiting caller always gets an answer.
        function hide() {
            modal.classList.add('hidden');
            okButton?.removeEventListener('click', onOk);
            cancelButton?.removeEventListener('click', onCancel);
            resolve(answer);
        }
        function onOk() { answer = input.value || ''; closeModal(modal); }
        function onCancel() { closeModal(modal); }

        okButton?.addEventListener('click', onOk);
        cancelButton?.addEventListener('click', onCancel);
        openModal(modal, document.activeElement, { initialFocus: input, hide });
    });
}

// v3.9: Clean up previous poll before starting new one
function cleanupPendingPoll() {
    if (AppState.pendingPollInterval) {
        clearInterval(AppState.pendingPollInterval);
        AppState.pendingPollInterval = null;
        removePendingLine();
    }
}

function getAnimatorTelegramFallbackMessage(result) {
    const reason = result?.reason || result?.error || 'telegram_send_failed';
    if (reason === 'animator_approvals_disabled') return 'Погодження аніматорів вимкнено в налаштуваннях службового бота. Аніматора не додано.';
    if (reason === 'no_chat_id') return 'Групу Telegram не налаштовано. Запит не надіслано, аніматора не додано.';
    if (reason === 'no_bot_token') return 'Telegram-бот не налаштований. Запит не надіслано, аніматора не додано.';
    if (reason === 'telegram_circuit_open') return 'Telegram тимчасово заблокував відправку. Запит не надіслано, аніматора не додано.';
    if (reason === 'auth_error') return 'Сесія CRM завершилась. Увійдіть ще раз і повторіть додавання.';
    return 'Telegram зараз недоступний. Запит не надіслано, аніматора не додано.';
}

function isRoomTimelineLineEditingBlocked() {
    return typeof isRoomTimelineView === 'function' && isRoomTimelineView();
}

function notifyRoomTimelineLineEditingBlocked() {
    if (typeof showNotification === 'function') {
        showNotification('Кімнатні рядки не редагуються як аніматори. Перемкніться у «Свята» для редагування аніматорів.', 'error');
    }
}

let _animatorRequestPending = false;

async function addNewLine() {
    const dateStr = formatDate(AppState.selectedDate);
    if (isRoomTimelineLineEditingBlocked()) {
        notifyRoomTimelineLineEditingBlocked();
        return;
    }

    const timelineContext = window.TimelineBusinessContext?.current?.();
    const presentation = window.TimelineBusinessContext?.presentation?.();
    const mode = presentation?.mode;
    if (mode && mode !== 'park') {
        const resourceType = timelineResourceTypeForMode(mode, presentation);
        if (resourceType) {
            await addTimelineResource(resourceType, { source: 'timeline_add_button' });
            return;
        }
        if (timelineContext?.key === 'event_genix') {
            showNotification('Для цієї моделі ресурсів додавання ліній вимкнене в налаштуваннях таймлайну.', 'error');
            return;
        }
    }

    if (timelineContext?.key === 'maysternya_doli') {
        let nameValue = null;
        if (typeof promptModal === 'function') {
            nameValue = await promptModal('Назва спеціаліста або кабінету', {
                defaultValue: 'Таймлайн МД',
                placeholder: 'Наприклад: Кабінет 1',
                okText: 'Додати',
                type: 'info'
            });
        } else if (typeof showNotification === 'function') {
            showNotification('Вікно введення недоступне. Оновіть сторінку і повторіть дію.', 'error');
        }
        const name = String(nameValue || '').trim();
        if (!name) return;
        const lines = (AppState.linesByDate[dateStr] || AppState.lines || []).slice();
        const line = {
            id: `md_${Date.now()}`,
            name: name.slice(0, 80),
            color: '#0EA586',
            fromSheet: false
        };
        const saved = await saveLinesForDate(dateStr, [...lines, line], lines);
        if (!saved) {
            showNotification('Не вдалося додати лінію Майстерні долі', 'error');
            return;
        }
        await renderTimeline();
        showNotification('Лінію Майстерні долі додано', 'success');
        return;
    }

    if (!window.TELEGRAM_WORK_ENABLED) {
        showNotification('Запит на аніматора йшов через Telegram, а його вимкнено. Поставте людині зміну в графіку, і вона зʼявиться на таймлайні.', 'info');
        return;
    }

    // v3.9: Modal instead of prompt()
    const note = await showNoteModal();
    if (note === null) return; // Скасовано

    // v3.9: Cleanup any existing poll
    cleanupPendingPoll();

    if (_animatorRequestPending) return;
    _animatorRequestPending = true;
    const addButton = document.getElementById('addLineBtn');
    if (addButton) addButton.disabled = true;
    showNotification('Надсилаю запит у Telegram...', 'info');

    // Park animator additions are created only after group approval.
    let result;
    try {
        result = await apiTelegramAskAnimator(dateStr, note.trim(), timelineContext?.key || 'event_genix');
    } finally {
        _animatorRequestPending = false;
        if (addButton) addButton.disabled = false;
    }
    if (!result || !result.success || !result.requestId) {
        removePendingLine();
        if (timelineContext?.key === 'event_genix') {
            showNotification('Запит не надіслано в ParkRozvag. Аніматора не додано; перевірте підключення й повторіть.', 'error');
        } else {
            showNotification(getAnimatorTelegramFallbackMessage(result || { reason: 'telegram_send_failed' }), 'error');
        }
        return;
    }

    // Показати заглушку "Очікування..."
    renderPendingLine();
    showNotification('Запит надіслано в Telegram. Аніматора ще не додано: чекаємо підтвердження.', 'info');

    // Поллінг статусу кожні 3 секунди (макс 5 хвилин)
    const requestId = result.requestId;
    let attempts = 0;
    const maxAttempts = 100; // 100 * 3 сек = 5 хв

    // v3.9: Store interval in AppState for cleanup
    AppState.pendingPollInterval = setInterval(async () => {
        attempts++;
        // A missed answer is not a refusal: keep waiting until the limit.
        const statusResult = await apiCheckAnimatorStatus(requestId);

        // Оновити таймер на заглушці
        updatePendingLineTimer(attempts * 3);

        if (statusResult?.status === 'approved') {
            clearInterval(AppState.pendingPollInterval);
            AppState.pendingPollInterval = null;
            removePendingLine();
            // Очистити кеш та перерендерити
            window.invalidateTimelineDateCache?.(dateStr, { bookings: false });
            await renderTimeline();
            showNotification('Аніматора додано!', 'success');
        } else if (statusResult?.status === 'rejected') {
            clearInterval(AppState.pendingPollInterval);
            AppState.pendingPollInterval = null;
            removePendingLine();
            showNotification('У Telegram відмовили. Аніматора не додано.', 'error');
        } else if (attempts >= maxAttempts) {
            clearInterval(AppState.pendingPollInterval);
            AppState.pendingPollInterval = null;
            removePendingLine();
            showNotification('За 5 хвилин відповіді немає, аніматора поки не додано. Якщо в Telegram погодять пізніше, він зʼявиться в розкладі сам.', 'info');
        }
    }, 3000);
}

async function editLineModal(lineId) {
    if (isRoomTimelineLineEditingBlocked()) {
        notifyRoomTimelineLineEditingBlocked();
        return;
    }
    const lines = await getLinesForDate(AppState.selectedDate);
    const line = lines.find(l => l.id === lineId);
    if (!line) return;

    document.getElementById('editLineId').value = line.id;
    document.getElementById('editLineName').value = line.name;
    const colorInput = document.getElementById('editLineColor');
    if (colorInput) colorInput.value = line.color || '#4CAF50';

    await populateAnimatorsSelect(line.name);

    document.getElementById('editLineModal')?.classList.remove('hidden');
}

function getSavedAnimators() {
    const saved = localStorage.getItem('pzp_animators_list');
    if (saved) {
        return JSON.parse(saved);
    }
    return ['Женя', 'Анлі', 'Маша', 'Діма', 'Оля', 'Катя', 'Настя', 'Саша'];
}

let _timelineAnimatorStaffCache = { ts: 0, items: [] };

function isTimelineAnimatorStaff(staff) {
    if (!staff || staff.is_active === false || staff.isActive === false) return false;
    const role = String(staff.role_type || staff.roleType || '').trim().toLowerCase();
    const position = String(staff.position || '').trim().toLowerCase();
    const department = String(staff.department || '').trim().toLowerCase();
    const isFreelance = staff.is_freelance === true || staff.isFreelance === true;

    const isAnimatorRole = role === 'animator';
    const isAnimatorPosition = position.includes('аніматор') || position.includes('animator');
    const isAnimatorFreelance = isFreelance && (department === 'animators' || isAnimatorRole || isAnimatorPosition);

    return isAnimatorRole || isAnimatorPosition || isAnimatorFreelance;
}

async function getTimelineAnimatorStaffOptions() {
    const now = Date.now();
    if (_timelineAnimatorStaffCache.items.length && now - _timelineAnimatorStaffCache.ts < 5 * 60 * 1000) {
        return _timelineAnimatorStaffCache.items;
    }

    try {
        const response = await fetch(`${API_BASE}/staff?active=true`, { headers: getAuthHeaders(false) });
        if (typeof handleAuthError === 'function' && handleAuthError(response)) return null;
        if (!response.ok) throw new Error(`Staff API ${response.status}`);
        const data = await response.json();
        const rows = Array.isArray(data?.data) ? data.data : [];
        const items = rows
            .filter(isTimelineAnimatorStaff)
            .map(staff => ({
                id: staff.id,
                name: String(staff.name || '').trim(),
                position: String(staff.position || '').trim(),
                isFreelance: staff.is_freelance === true || staff.isFreelance === true
            }))
            .filter(staff => staff.name)
            .sort((a, b) => Number(a.isFreelance) - Number(b.isFreelance) || a.name.localeCompare(b.name, 'uk'));

        _timelineAnimatorStaffCache = { ts: now, items };
        return items;
    } catch (err) {
        console.warn('[Timeline] Animator staff list failed:', err);
        return null;
    }
}

function saveAnimatorsList() {
    const textarea = document.getElementById('animatorsList');
    const names = textarea.value.split('\n').map(n => n.trim()).filter(n => n.length > 0);

    if (names.length === 0) {
        showNotification('Введіть хоча б одного аніматора', 'error');
        return;
    }

    localStorage.setItem('pzp_animators_list', JSON.stringify(names));
    closeAllModals();
    showNotification('Список аніматорів збережено!', 'success');
}

function showAnimatorsModal() {
    const animators = getSavedAnimators();
    document.getElementById('animatorsList').value = animators.join('\n');
    document.getElementById('animatorsModal')?.classList.remove('hidden');
}

async function populateAnimatorsSelect(selectedName = '') {
    const select = document.getElementById('editLineNameSelect');
    if (!select) return;

    select.disabled = true;
    select.innerHTML = '<option value="">Завантаження аніматорів...</option>';

    const loadedAnimators = await getTimelineAnimatorStaffOptions();
    const retry = document.getElementById('editLineNameRetry');
    if (retry) {
        retry.hidden = loadedAnimators !== null;
        retry.onclick = () => populateAnimatorsSelect(selectedName);
    }
    if (loadedAnimators === null) {
        select.innerHTML = '<option value="">Список аніматорів не завантажився</option>';
        return;
    }
    const animators = loadedAnimators;

    select.innerHTML = '<option value="">Оберіть аніматора</option>';
    if (!animators.length) {
        const empty = document.createElement('option');
        empty.value = '';
        empty.textContent = 'У розділі «Команда» немає активних аніматорів';
        empty.disabled = true;
        select.appendChild(empty);
    }
    animators.forEach(animator => {
        const option = document.createElement('option');
        option.value = animator.name;
        option.textContent = animator.name + (animator.isFreelance ? ' · фріланс' : '');
        select.appendChild(option);
    });
    select.value = animators.some(animator => animator.name === selectedName) ? selectedName : '';
    select.disabled = false;
}

async function loadLinesForLineEditing() {
    try {
        const lines = await getLinesForDate(AppState.selectedDate);
        if (Array.isArray(lines)) return lines;
    } catch (error) {
        console.warn('[Timeline] lines load failed:', error);
    }
    showNotification('Список аніматорів цього дня не завантажився. Спробуйте ще раз.', 'error');
    return null;
}

async function handleEditLine(e) {
    e.preventDefault();
    if (isRoomTimelineLineEditingBlocked()) {
        notifyRoomTimelineLineEditingBlocked();
        return;
    }

    const lineId = document.getElementById('editLineId')?.value;
    const lines = await loadLinesForLineEditing();
    if (!lines) return;
    const index = lines.findIndex(l => l.id === lineId);

    if (index !== -1) {
        // v5.9: Validate empty name
        const newName = document.getElementById('editLineName')?.value.trim();
        if (!newName) {
            showNotification('Введіть ім\'я аніматора', 'error');
            return;
        }
        // v5.9.1: Check for duplicate names
        const duplicate = lines.find((l, i) => i !== index && l.name === newName);
        if (duplicate) {
            showNotification(`Аніматор "${newName}" вже існує на цю дату`, 'error');
            return;
        }
        // Edit a copy: a refused save must not leave the new name in the cached roster.
        const nextLines = lines.map(line => ({ ...line }));
        nextLines[index].name = newName;
        nextLines[index].color = document.getElementById('editLineColor')?.value || nextLines[index].color;
        const saved = await saveLinesForDate(AppState.selectedDate, nextLines, lines);
        if (!saved) return;

        closeAllModals();
        await renderTimeline();
        showNotification('Збережено', 'success');
    }
}

async function loadActiveBookingsOfLine(lineId) {
    const bookings = await getBookingsForDate(AppState.selectedDate);
    if (!Array.isArray(bookings)) throw new Error('Bookings response is not a list');
    return bookings.filter(booking =>
        String(booking.lineId ?? booking.line_id ?? '') === String(lineId) && booking.status !== 'cancelled');
}

async function deleteLine() {
    if (isRoomTimelineLineEditingBlocked()) {
        notifyRoomTimelineLineEditingBlocked();
        return;
    }
    const lineId = document.getElementById('editLineId')?.value;
    const lines = await loadLinesForLineEditing();
    if (!lines) return;

    if (lines.length <= 1) {
        showNotification('Має бути хоча б один аніматор', 'error');
        return;
    }

    const line = lines.find(l => String(l.id) === String(lineId));
    if (!line) {
        showNotification('Цього аніматора вже немає в розкладі. Оновіть таймлайн.', 'error');
        return;
    }
    let lineBookings;
    try {
        lineBookings = await loadActiveBookingsOfLine(lineId);
    } catch (error) {
        console.warn('[Timeline] line bookings load failed:', error);
        showNotification('Не вдалося перевірити бронювання аніматора. Нічого не видалено.', 'error');
        return;
    }
    const dayLabel = AppState.selectedDate.toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' });
    if (lineBookings.length) {
        const times = lineBookings.map(booking => booking.time).filter(Boolean).sort().join(', ');
        showNotification(`${line.name}: ${dayLabel} є бронювання (${times}). Спочатку перенесіть їх до іншого аніматора.`, 'error');
        return;
    }

    const confirmed = await customConfirm(
        `Прибрати «${line.name}» з розкладу на ${dayLabel}? Інші дні та розділ «Команда» не зміняться.`,
        'Прибрати аніматора з дня',
        'Прибрати',
        'Залишити'
    );
    if (!confirmed) return;

    const newLines = lines.filter(l => l.id !== lineId);
    const saved = await saveLinesForDate(AppState.selectedDate, newLines, lines);
    if (!saved) return;

    closeAllModals();
    await renderTimeline();
    showNotification(`${line.name}: прибрано з розкладу на ${dayLabel}`, 'success');
}

// ==========================================
// TELEGRAM СПОВІЩЕННЯ
// ==========================================

function handleTelegramResult(r) {
    if (r?.reason === 'telegram_off') return;
    if (r && r.success) {
        showNotification('Сповіщення надіслано в Telegram', 'success');
    } else if (r && r.reason === 'no_chat_id') {
        console.warn('[Telegram] Не налаштовано Chat ID');
        showNotification('Telegram: не налаштовано Chat ID. Перейдіть в Налаштування.', 'error');
    } else if (r && r.reason === 'no_bot_token') {
        console.warn('[Telegram] Бот токен не налаштовано');
        showNotification('Telegram: бот-токен не налаштовано на сервері', 'error');
    } else {
        console.warn('[Telegram] Не вдалося надіслати:', r);
        showNotification('Telegram: не вдалося надіслати сповіщення', 'error');
    }
}

function settingsBookingIsBanquet(booking = {}) {
    const category = String(booking.category || booking.bookingCategory || '').toLowerCase();
    return category === 'banquet'
        || Boolean(booking.banquetGuests || booking.banquet_guests)
        || Boolean(booking.banquetAdults || booking.banquet_adults)
        || Boolean(booking.banquetTables || booking.banquet_tables)
        || Boolean(booking.banquetMenu || booking.banquet_menu);
}

function settingsBookingScheduleLine(booking = {}, { includeEndTime = false } = {}) {
    if (settingsBookingIsBanquet(booking)) {
        return [
            `🕐 Дата банкету: ${booking.date || ''}`,
            booking.time ? `🚪 Прихід гостей: ${booking.time}` : null,
        ].filter(Boolean).join('\n') + '\n';
    }
    if (includeEndTime) {
        const endTime = addMinutesToTime(booking.time, booking.duration);
        return `🕐 ${booking.date} | ${booking.time} - ${endTime}\n`;
    }
    return `🕐 ${booking.date} | ${booking.time}\n`;
}

function notifyBookingCreated(booking) {
    if (booking.status === 'preliminary') return;

    let text = `📌 <b>Нове бронювання</b>\n\n`;
    text += `✅ Підтверджене\n`;
    text += `🎭 ${booking.label}: ${booking.programName}\n`;
    text += settingsBookingScheduleLine(booking, { includeEndTime: true });
    text += `🏠 ${booking.room}\n`;
    if (booking.kidsCount) text += `👶 ${booking.kidsCount} дітей\n`;
    if (booking.notes) text += `📝 ${booking.notes}\n`;
    text += `\n👤 Створив: ${booking.createdBy}`;
    apiTelegramNotify(text).then(handleTelegramResult);
}

function notifyBookingDeleted(booking) {
    const text = `🗑 <b>Видалено бронювання</b>\n\n` +
        `🎭 ${booking.label}: ${booking.programName}\n` +
        settingsBookingScheduleLine(booking) +
        `🏠 ${booking.room}\n` +
        `\n👤 Видалив: ${AppState.currentUser?.username || '?'}`;
    apiTelegramNotify(text).then(handleTelegramResult);
}

function notifyBookingEdited(booking) {
    let text = `✏️ <b>Бронювання змінено</b>\n\n`;
    text += `🔖 ${booking.id}\n`;
    text += `🎭 ${booking.label}: ${booking.programName}\n`;
    text += settingsBookingScheduleLine(booking, { includeEndTime: true });
    text += `🏠 ${booking.room}\n`;
    if (booking.kidsCount) text += `👶 ${booking.kidsCount} дітей\n`;
    if (booking.notes) text += `📝 ${booking.notes}\n`;
    text += `\n👤 Змінив: ${AppState.currentUser?.username || '?'}`;
    apiTelegramNotify(text).then(handleTelegramResult);
}

function notifyStatusChanged(booking, newStatus) {
    const icon = newStatus === 'confirmed' ? '✅' : '⏳';
    const statusText = newStatus === 'confirmed' ? 'ПІДТВЕРДЖЕНО' : 'Попереднє';
    const text = `${icon} <b>Статус змінено: ${statusText}</b>\n\n` +
        `🎭 ${booking.label}: ${booking.programName}\n` +
        settingsBookingScheduleLine(booking) +
        `🏠 ${booking.room}\n` +
        `\n👤 Змінив: ${AppState.currentUser?.username || '?'}`;
    apiTelegramNotify(text).then(handleTelegramResult);
}

async function readDailyDigestResponse(response) {
    try {
        return await response.json();
    } catch (err) {
        console.warn('[DailyDigest] Invalid JSON response', err);
        return {
            success: false,
            code: 'DIGEST_INVALID_RESPONSE',
            message: 'Сервер повернув некоректну відповідь для дайджесту.'
        };
    }
}

function dailyDigestFailureMessage(result = {}, response = null) {
    const code = String(result.code || '').toUpperCase();
    const reason = String(result.reason || '').toLowerCase();
    if (code === 'NO_CHAT_ID' || reason === 'no_chat_id') {
        return 'Telegram Chat ID не налаштовано. Додайте chat id у налаштуваннях Telegram.';
    }
    if (code === 'NO_BOT_TOKEN' || reason === 'no_bot_token') {
        return 'Telegram bot token не налаштовано на сервері. Потрібна перевірка змінних середовища.';
    }
    if (code === 'TELEGRAM_SEND_FAILED' || reason === 'telegram_send_failed') {
        return 'Telegram не прийняв дайджест. Перевірте бота, chat id або доступ до чату.';
    }
    if (code === 'DIGEST_INTERNAL_ERROR' || reason === 'digest_internal_error' || response?.status >= 500) {
        return 'Не вдалося сформувати або відправити дайджест. Спробуйте пізніше.';
    }
    return result.message || 'Не вдалося відправити дайджест дня.';
}

function setDailyDigestButtonLoading(isLoading) {
    const btn = document.getElementById('digestBtn');
    if (!btn) return;
    const label = btn.querySelector('.timeline-control-icon + span') || btn.querySelector('span:not(.timeline-control-icon):not(.toolbar-sr-status)');
    const status = document.getElementById('digestStatus');
    if (isLoading) {
        btn.dataset.digestPrevDisabled = btn.disabled ? '1' : '0';
        btn.dataset.digestPrevTitle = btn.getAttribute('title') || '';
        btn.dataset.digestPrevAriaLabel = btn.getAttribute('aria-label') || '';
        btn.disabled = true;
        btn.classList.add('is-loading');
        btn.setAttribute('aria-busy', 'true');
        btn.setAttribute('aria-disabled', 'true');
        btn.setAttribute('aria-label', 'Дайджест відправляється');
        btn.setAttribute('title', 'Дайджест відправляється...');
        if (label) label.textContent = 'Готуємо...';
        if (status) status.textContent = 'Дайджест відправляється';
        return;
    }
    const wasDisabled = btn.dataset.digestPrevDisabled === '1';
    const prevTitle = btn.dataset.digestPrevTitle || 'Надіслати дайджест в Telegram';
    const prevAriaLabel = btn.dataset.digestPrevAriaLabel || 'Надіслати дайджест дня';
    btn.disabled = wasDisabled;
    btn.classList.remove('is-loading');
    btn.setAttribute('aria-busy', 'false');
    btn.setAttribute('aria-disabled', wasDisabled ? 'true' : 'false');
    btn.setAttribute('aria-label', prevAriaLabel);
    btn.setAttribute('title', prevTitle);
    if (label) label.textContent = 'Дайджест';
    if (status) status.textContent = wasDisabled ? 'Дайджест недоступний' : 'Дайджест готовий';
    delete btn.dataset.digestPrevDisabled;
    delete btn.dataset.digestPrevTitle;
    delete btn.dataset.digestPrevAriaLabel;
}

async function sendDailyDigest() {
    const dateStr = formatDate(AppState.selectedDate);
    const digestBtn = document.getElementById('digestBtn');
    if (digestBtn?.classList.contains('is-loading') || digestBtn?.disabled || digestBtn?.getAttribute('aria-busy') === 'true') return;
    setDailyDigestButtonLoading(true);
    try {
        const response = await fetch(`${API_BASE}/telegram/digest/${dateStr}`, {
            headers: getAuthHeaders(false)
        });
        if (handleAuthError(response)) return;
        const result = await readDailyDigestResponse(response);
        if (result.success) {
            showNotification(result.message || 'Дайджест дня відправлено в Telegram!', 'success');
        } else {
            console.warn('[DailyDigest] Send failed', {
                status: response.status,
                code: result.code,
                reason: result.reason,
                message: result.message
            });
            showNotification(dailyDigestFailureMessage(result, response), 'error');
        }
    } catch (err) {
        console.error('Digest send error:', err);
        showNotification('Не вдалося відправити дайджест. Перевірте Telegram налаштування або спробуйте пізніше.', 'error');
    } finally {
        setDailyDigestButtonLoading(false);
    }
}

async function fetchAndRenderTelegramChats(chatIdInputId, chatsContainerId) {
    const container = document.getElementById(chatsContainerId);
    if (!container) return;
    container.innerHTML = '<div class="loading-spinner">Завантаження...</div>';

    try {
        const response = await fetch(`${API_BASE}/telegram/chats`, { headers: getAuthHeaders(false) });
        const data = await response.json();
        if (data.chats && data.chats.length > 0) {
            container.innerHTML = data.chats.map(c =>
                `<div class="telegram-chat-item" onclick="document.getElementById('${escapeHtml(chatIdInputId)}').value='${escapeHtml(String(c.id))}'">
                    <strong>${escapeHtml(c.title || 'Чат')}</strong> <span class="chat-id">${escapeHtml(String(c.id))}</span> <span class="chat-type">${escapeHtml(c.type)}</span>
                </div>`
            ).join('');
        } else {
            container.innerHTML = '<p class="no-chats">Бот ще не доданий до жодної групи або немає повідомлень. Додайте бота @MySuperReport_bot до групи і напишіть повідомлення.</p>';
        }
    } catch (err) {
        container.innerHTML = '<p>Помилка завантаження</p>';
    }
}

async function showTelegramSetup() {
    const chatId = await apiGetSetting('telegram_chat_id');
    const modal = document.getElementById('telegramModal');
    document.getElementById('telegramChatId').value = chatId || '';
    // v5.17: Load thread ID
    const threadId = await apiGetSetting('telegram_thread_id');
    const threadInput = document.getElementById('telegramThreadId');
    if (threadInput) threadInput.value = threadId || '';
    modal.classList.remove('hidden');
    await fetchAndRenderTelegramChats('telegramChatId', 'telegramChats');
}

// Saves shared settings; on a refusal says why and returns false, so no caller reports success.
async function saveSharedSettings(entries) {
    const results = await Promise.all(entries.map(([key, value]) => apiSaveSetting(key, value)));
    const failed = results.find(result => result?.success === false);
    if (failed) showNotification(failed.error || 'Не вдалося зберегти налаштування', 'error');
    return !failed;
}

async function saveTelegramChatId() {
    const chatId = document.getElementById('telegramChatId')?.value.trim();
    if (!chatId) {
        showNotification('Введіть Chat ID', 'error');
        return;
    }
    // v5.17: Save thread ID if provided
    const threadId = document.getElementById('telegramThreadId')?.value.trim();
    const saved = await saveSharedSettings([['telegram_chat_id', chatId], ...(threadId ? [['telegram_thread_id', threadId]] : [])]);
    if (!saved) return;

    const result = await apiTelegramNotify(`🤖 Telegram підключено до системи бронювання ${window.CrmCompany?.brandOf || 'компанії'}!`);
    closeAllModals();
    showNotification('Telegram налаштовано!', 'success');
}

// ==========================================
// НАЛАШТУВАННЯ (Settings v3.6)
// ==========================================

function timelineSettingsApiUrl(path) {
    const url = `${API_BASE}${path}`;
    return window.TimelineBusinessContext?.appendApiContext?.(url) || url;
}

function getTimelineDisplayControls() {
    return {
        mode: document.getElementById('settingsTimelineDisplayMode'),
        kitchen: document.getElementById('settingsTimelineKitchenMode'),
        kitchenGroup: document.getElementById('settingsTimelineKitchenGroup'),
        roomFirst: document.getElementById('settingsTimelineRoomFirstEnabled'),
        roomFirstGroup: document.getElementById('settingsTimelineRoomFirstGroup'),
        defaultView: document.getElementById('settingsTimelineDefaultView'),
        defaultViewGroup: document.getElementById('settingsTimelineDefaultViewGroup'),
        preview: document.getElementById('settingsTimelineDisplayPreview'),
        center: document.getElementById('settingsTimelineControlCenter'),
        businessName: document.getElementById('settingsTimelineBusinessName'),
        state: document.getElementById('settingsTimelineControlState'),
        profileContract: document.getElementById('settingsBusinessProfileContract'),
        businessModules: document.getElementById('settingsBusinessModuleGrid'),
        businessGuardrails: document.getElementById('settingsBusinessGuardrails'),
        resourcesCard: document.getElementById('settingsTimelineResourcesCard'),
        resourcesTitle: document.getElementById('settingsTimelineResourcesTitle'),
        resourcesHint: document.getElementById('settingsTimelineResourcesHint'),
        resourcesList: document.getElementById('settingsTimelineResourcesList'),
        resourcesAdd: document.getElementById('settingsAddTimelineResourceBtn')
    };
}

const TIMELINE_CONTROL_MODULES = ['timeline', 'bookings', 'leads', 'customers', 'omni', 'tasks', 'products', 'afisha', 'kitchen', 'resources', 'teachers', 'lessonSeries'];
const TIMELINE_CONTROL_FEATURES = ['quickCloseSlot', 'freeResources', 'series', 'afisha', 'kitchen', 'compactBlocks', 'seriesBadge', 'teacherConflict', 'resourceCapacity'];
const TIMELINE_CONTROL_POLICIES = ['allowLessonsWithoutTeacher', 'allowLessonsWithoutGroup', 'enforceTeacherConflict', 'enforceResourceCapacity', 'notifyFirstOccurrenceOnly'];
const BUSINESS_CABINET_SAFE_MODULES = ['dashboard', 'settings'];
const BUSINESS_CABINET_MODULE_LABELS = {
    dashboard: 'Дашборд',
    timeline: 'Таймлайн',
    tasks: 'Задачі',
    chat: 'Чат',
    customers: 'Клієнти',
    leads: 'Ліди',
    omni: 'Omni',
    reports: 'Звіти',
    finance: 'Фінанси',
    staff: 'Персонал',
    hr: 'HR',
    training: 'Навчання',
    checkin: 'Check-in',
    programs: 'Продукти',
    kitchen: 'Кухня',
    catalogs: 'Каталоги',
    content: 'Контент',
    art: 'Арт',
    graduation: 'Випускний',
    sound: 'Звук',
    afisha: 'Афіша',
    certificates: 'Сертифікати',
    kleshnya: 'Клешня',
    guardian: 'Guardian',
    center: 'Центр',
    warehouse: 'Склад',
    game: 'Гра',
    demo: 'Demo',
    settings: 'Налаштування'
};

function defaultTimelineResourceModel(mode) {
    if (mode === 'disabled') return 'none';
    if (mode === 'education') return 'cabinet';
    if (mode === 'simple' || mode === 'specialist') return 'specialist';
    return 'auto';
}

function defaultTimelineControlModules(mode, kitchenMode = 'with_kitchen') {
    const base = Object.fromEntries(TIMELINE_CONTROL_MODULES.map(key => [key, false]));
    if (mode === 'disabled') return { ...base, leads: true, customers: true, omni: true, tasks: true };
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
    if (mode === 'park') return { ...common, products: true, afisha: true, kitchen: kitchenMode !== 'without_kitchen', resources: false };
    if (mode === 'education') return { ...common, teachers: true, lessonSeries: true };
    return common;
}

function defaultTimelineControlFeatures(mode, kitchenMode = 'with_kitchen') {
    const base = Object.fromEntries(TIMELINE_CONTROL_FEATURES.map(key => [key, false]));
    if (mode === 'disabled') return base;
    const common = { ...base, quickCloseSlot: true, freeResources: mode !== 'park', compactBlocks: mode !== 'park' };
    if (mode === 'park') return { ...common, afisha: true, kitchen: kitchenMode !== 'without_kitchen' };
    if (mode === 'education') return { ...common, series: true, seriesBadge: true, teacherConflict: true, resourceCapacity: true };
    return common;
}

function defaultTimelineControlPolicies(mode) {
    return {
        allowLessonsWithoutTeacher: mode === 'education',
        allowLessonsWithoutGroup: true,
        enforceTeacherConflict: mode === 'education',
        enforceResourceCapacity: mode === 'education',
        notifyFirstOccurrenceOnly: mode === 'education'
    };
}

function mergeTimelineToggleDefaults(value, defaults, keys) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const merged = { ...defaults };
    keys.forEach(key => {
        if (Object.prototype.hasOwnProperty.call(source, key)) merged[key] = Boolean(source[key]);
    });
    return merged;
}

function timelineSettingsActiveContextKey(settings = {}) {
    return String(settings.context
        || settings.businessContext
        || window.CrmBusinessContext?.activeProfile?.()?.key
        || window.TimelineBusinessContext?.current?.()?.apiValue
        || window.TimelineBusinessContext?.current?.()?.key
        || 'event_genix');
}

function defaultTimelineViewForControlSettings(settings = {}, mode = 'park', roomTimelineEnabled = false) {
    return mode === 'park' && roomTimelineEnabled && timelineSettingsActiveContextKey(settings) === 'event_genix'
        ? 'rooms'
        : 'animators';
}

function normalizeTimelineControlSettings(settings = {}) {
    const context = timelineSettingsActiveContextKey(settings);
    const rawMode = String(settings.mode || '').trim();
    const mode = settings.timelineEnabled === false || rawMode === 'disabled'
        ? 'disabled'
        : (['simple', 'specialist', 'park', 'education'].includes(rawMode) ? rawMode : 'park');
    const parkKitchenMode = ['with_kitchen', 'without_kitchen'].includes(settings.parkKitchenMode)
        ? settings.parkKitchenMode
        : 'with_kitchen';
    const startPage = ['timeline', 'dashboard', 'leads', 'customers', 'omni', 'tasks'].includes(settings.startPage)
        ? settings.startPage
        : (mode === 'disabled' ? 'dashboard' : 'timeline');
    const resourceModel = mode === 'park'
        ? 'auto'
        : ['auto', 'none', 'animator', 'specialist', 'cabinet', 'room', 'online'].includes(settings.resourceModel)
        ? settings.resourceModel
        : defaultTimelineResourceModel(mode);
    const roomTimelineEnabled = mode === 'park'
        && (Object.prototype.hasOwnProperty.call(settings || {}, 'roomTimelineEnabled')
            ? settings.roomTimelineEnabled !== false
            : true);
    const defaultTimelineView = roomTimelineEnabled && ['rooms', 'animators'].includes(settings.defaultTimelineView)
        ? settings.defaultTimelineView
        : defaultTimelineViewForControlSettings({ ...settings, context }, mode, roomTimelineEnabled);
    const enabledModules = mergeTimelineToggleDefaults(settings.enabledModules, defaultTimelineControlModules(mode, parkKitchenMode), TIMELINE_CONTROL_MODULES);
    const timelineFeatures = mergeTimelineToggleDefaults(settings.timelineFeatures, defaultTimelineControlFeatures(mode, parkKitchenMode), TIMELINE_CONTROL_FEATURES);
    const bookingPolicy = mergeTimelineToggleDefaults(settings.bookingPolicy, defaultTimelineControlPolicies(mode), TIMELINE_CONTROL_POLICIES);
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
        context
    };
}

function setTimelineButtonGroupActive(selector, activeValue, attr) {
    document.querySelectorAll(selector).forEach(button => {
        const active = button.dataset[attr] === activeValue;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
}

function setTimelineToggleButtonsActive(selector, values, attr) {
    document.querySelectorAll(selector).forEach(button => {
        const key = button.dataset[attr];
        const active = values?.[key] === true;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
}

function collectTimelineToggleButtons(selector, attr) {
    const values = {};
    document.querySelectorAll(selector).forEach(button => {
        const key = button.dataset[attr];
        if (key) values[key] = button.classList.contains('is-active');
    });
    return values;
}

function activeBusinessModuleState() {
    const activeProfile = window.CrmBusinessContext?.activeProfile?.();
    const currentContext = window.CrmBusinessContext?.current?.();
    const catalogEntry = currentContext && window.CrmBusinessContext?.contexts?.[currentContext];
    const catalog = activeProfile?.modules?.catalog || catalogEntry?.modules || ['dashboard', 'settings'];
    const enabled = activeProfile?.modules?.enabled || Object.fromEntries(catalog.map(key => [key, true]));
    return {
        source: activeProfile?.modules?.source || 'business_cabinet',
        catalog,
        enabled,
        enabledIds: catalog.filter(key => enabled[key] !== false),
        disabledIds: catalog.filter(key => enabled[key] === false)
    };
}

function moduleLabel(moduleId) {
    return BUSINESS_CABINET_MODULE_LABELS[moduleId] || moduleId;
}

function renderBusinessCabinetModuleButtons(moduleState = null) {
    const controls = getTimelineDisplayControls();
    if (!controls.businessModules) return;
    const state = moduleState?.catalog ? moduleState : activeBusinessModuleState();
    const registry = state.source === 'business_registry';
    const catalog = Array.isArray(state.catalog) && state.catalog.length ? state.catalog : ['dashboard', 'settings'];
    const enabled = state.enabled || {};
    controls.businessModules.innerHTML = catalog.map(moduleId => {
        const locked = registry || BUSINESS_CABINET_SAFE_MODULES.includes(moduleId);
        const active = registry ? enabled[moduleId] === true : locked || enabled[moduleId] !== false;
        return `<button type="button" class="timeline-toggle-button${active ? ' is-active' : ''}${locked ? ' is-locked' : ''}" data-business-module="${escapeHtml(moduleId)}" aria-pressed="${active ? 'true' : 'false'}"${locked ? ' disabled' : ''}>${escapeHtml(moduleLabel(moduleId))}</button>`;
    }).join('') + (registry ? '<p role="status">Модулі визначає власник бізнесу. <a href="/profile">Керування бізнесами у профілі</a></p>' : '');
}

function collectBusinessCabinetModules() {
    const active = activeBusinessModuleState();
    if (active.source === 'business_registry') return active;
    const enabled = { ...(active.enabled || {}) };
    document.querySelectorAll('[data-business-module]').forEach(button => {
        const moduleId = button.dataset.businessModule;
        if (!moduleId) return;
        enabled[moduleId] = BUSINESS_CABINET_SAFE_MODULES.includes(moduleId) || button.classList.contains('is-active');
    });
    BUSINESS_CABINET_SAFE_MODULES.forEach(moduleId => {
        if ((active.catalog || []).includes(moduleId)) enabled[moduleId] = true;
    });
    const catalog = active.catalog || Object.keys(enabled);
    return {
        catalog,
        enabled,
        enabledIds: catalog.filter(moduleId => enabled[moduleId] !== false),
        disabledIds: catalog.filter(moduleId => enabled[moduleId] === false)
    };
}

function deriveBusinessModuleStateFromTimeline(settings = {}) {
    const active = activeBusinessModuleState();
    if (active.source === 'business_registry') return active;
    const catalog = active.catalog || [];
    const enabled = { ...(active.enabled || {}) };
    const map = {
        timeline: 'timeline',
        leads: 'leads',
        customers: 'customers',
        omni: 'omni',
        tasks: 'tasks',
        products: 'programs',
        afisha: 'afisha',
        kitchen: 'kitchen'
    };
    Object.entries(map).forEach(([timelineModule, businessModule]) => {
        if (!catalog.includes(businessModule)) return;
        if (Object.prototype.hasOwnProperty.call(settings.enabledModules || {}, timelineModule)) {
            enabled[businessModule] = settings.enabledModules[timelineModule] !== false;
        }
    });
    if (settings.timelineEnabled === false || settings.mode === 'disabled') {
        if (catalog.includes('timeline')) enabled.timeline = false;
    }
    if (settings.mode === 'park' && settings.parkKitchenMode === 'without_kitchen' && catalog.includes('kitchen')) {
        enabled.kitchen = false;
    }
    BUSINESS_CABINET_SAFE_MODULES.forEach(moduleId => {
        if (catalog.includes(moduleId)) enabled[moduleId] = true;
    });
    return {
        catalog,
        enabled,
        enabledIds: catalog.filter(moduleId => enabled[moduleId] !== false),
        disabledIds: catalog.filter(moduleId => enabled[moduleId] === false)
    };
}

function collectBusinessCabinetGuardrails(settings, modules) {
    const warnings = [];
    const enabled = modules?.enabled || {};
    if (settings.timelineEnabled === false && settings.startPage === 'timeline') warnings.push('Стартову сторінку буде переведено на дашборд, бо таймлайн вимкнений.');
    if (settings.startPage && enabled[settings.startPage] === false) warnings.push(`Стартова сторінка "${moduleLabel(settings.startPage)}" вимкнена в shell-модулях.`);
    if (settings.mode !== 'park' && (enabled.kitchen || settings.timelineFeatures?.kitchen)) warnings.push('Кухня має сенс тільки для park-режиму.');
    if (settings.mode !== 'education' && (enabled.teachers || enabled.lessonSeries)) warnings.push('Викладачі й серії занять працюють тільки в навчальному режимі.');
    return warnings;
}

function renderBusinessCabinetGuardrails(settings, modules) {
    const controls = getTimelineDisplayControls();
    if (!controls.businessGuardrails) return;
    const warnings = Array.isArray(settings?.guardrails) && settings.guardrails.length
        ? settings.guardrails
        : collectBusinessCabinetGuardrails(settings || {}, modules || collectBusinessCabinetModules());
    controls.businessGuardrails.innerHTML = warnings.length
        ? warnings.map(item => `<span>${escapeHtml(String(item))}</span>`).join('')
        : `<span class="is-ok">${settings.mode === 'education' ? 'Розділи й стартова сторінка узгоджені.' : 'Стан валідний: shell, модулі й стартова сторінка не конфліктують.'}</span>`;
}

const timelineSavedDisplaySettings = new Map();
let timelineDisplaySaving = false;
let timelineControlsMode = null;

function applyTimelineSettingsToControls(settings = {}) {
    const controls = getTimelineDisplayControls();
    const normalized = normalizeTimelineControlSettings(settings);
    timelineControlsMode = normalized.mode;
    if (controls.mode) controls.mode.value = normalized.mode;
    if (controls.kitchen) controls.kitchen.value = normalized.parkKitchenMode;
    if (controls.roomFirst) controls.roomFirst.checked = normalized.roomTimelineEnabled;
    if (controls.defaultView) controls.defaultView.value = normalized.defaultTimelineView;
    if (controls.businessName) {
        const activeProfile = window.CrmBusinessContext?.activeProfile?.();
        const ctx = window.TimelineBusinessContext?.current?.();
        controls.businessName.textContent = activeProfile?.label || ctx?.brandName || ctx?.switchLabel || normalized.context || 'Event Genix';
    }
    if (controls.state) {
        controls.state.textContent = normalized.timelineEnabled ? 'Таймлайн увімкнено' : 'Таймлайн вимкнено';
        controls.state.classList.toggle('is-disabled', !normalized.timelineEnabled);
    }
    if (controls.profileContract) {
        const activeProfile = window.CrmBusinessContext?.activeProfile?.();
        const modules = activeProfile?.modules?.enabledIds || Object.entries(normalized.enabledModules || {})
            .filter(([, enabled]) => enabled)
            .map(([key]) => key);
        controls.profileContract.innerHTML = `
            <strong>${normalized.mode === 'education' ? 'Навчальний центр' : 'Business profile'}</strong>
            <span>${normalized.mode === 'education' ? 'Заняття, групи, викладачі та журнали працюють у межах вибраного бізнесу.' : `Старт: ${escapeHtml(activeProfile?.startPagePath || normalized.startPage)} · type: ${escapeHtml(activeProfile?.type || normalized.mode)} · модулі: ${escapeHtml(modules.slice(0, 8).join(', ') || 'немає')}`}</span>
        `;
    }
    const moduleState = settings.modules?.enabled
        ? settings.modules
        : deriveBusinessModuleStateFromTimeline(normalized);
    renderBusinessCabinetModuleButtons(moduleState);
    renderBusinessCabinetGuardrails({ ...settings, ...normalized }, moduleState);
    const activeBusinessContext = window.CrmBusinessContext?.activeProfile?.()?.key
        || window.TimelineBusinessContext?.current?.()?.key
        || window.TimelineBusinessContext?.current?.()?.apiValue
        || '';
    const cssEscape = window.CSS?.escape || (value => String(value || '').replace(/"/g, '\\"'));
    document.querySelectorAll('[data-timeline-preset]').forEach(button => {
        const presetResourceModel = button.dataset.resourceModel || defaultTimelineResourceModel(button.dataset.mode);
        const presetBusinessContext = button.dataset.businessContext || '';
        const hasContextSpecificTwin = !presetBusinessContext && activeBusinessContext
            ? Boolean(document.querySelector(`[data-timeline-preset][data-business-context="${cssEscape(activeBusinessContext)}"][data-mode="${cssEscape(normalized.mode)}"][data-resource-model="${cssEscape(normalized.resourceModel)}"]`))
            : false;
        const active = button.dataset.mode === normalized.mode
            && presetResourceModel === normalized.resourceModel
            && (!presetBusinessContext || presetBusinessContext === activeBusinessContext)
            && !hasContextSpecificTwin;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    setTimelineButtonGroupActive('[data-timeline-start-page]', normalized.startPage, 'timelineStartPage');
    setTimelineButtonGroupActive('[data-timeline-resource-model]', normalized.resourceModel, 'timelineResourceModel');
    setTimelineToggleButtonsActive('[data-timeline-module]', normalized.enabledModules, 'timelineModule');
    setTimelineToggleButtonsActive('[data-timeline-feature]', normalized.timelineFeatures, 'timelineFeature');
    setTimelineToggleButtonsActive('[data-timeline-policy]', normalized.bookingPolicy, 'timelinePolicy');
    refreshTimelineDisplaySettingsPreview();
    return normalized;
}

function collectTimelineDisplaySettingsFromControls() {
    const controls = getTimelineDisplayControls();
    const mode = controls.mode?.value || 'park';
    const parkKitchenMode = controls.kitchen?.value || 'with_kitchen';
    const startPage = document.querySelector('[data-timeline-start-page].is-active')?.dataset.timelineStartPage || (mode === 'disabled' ? 'dashboard' : 'timeline');
    const resourceModel = document.querySelector('[data-timeline-resource-model].is-active')?.dataset.timelineResourceModel || defaultTimelineResourceModel(mode);
    const roomTimelineEnabled = mode === 'park' && controls.roomFirst?.checked !== false;
    const defaultTimelineView = roomTimelineEnabled
        ? (controls.defaultView?.value || defaultTimelineViewForControlSettings({}, mode, roomTimelineEnabled))
        : 'animators';
    const normalized = normalizeTimelineControlSettings({
        mode,
        timelineEnabled: mode !== 'disabled',
        parkKitchenMode,
        startPage,
        resourceModel,
        roomTimelineEnabled,
        defaultTimelineView,
        enabledModules: collectTimelineToggleButtons('[data-timeline-module]', 'timelineModule'),
        timelineFeatures: collectTimelineToggleButtons('[data-timeline-feature]', 'timelineFeature'),
        bookingPolicy: collectTimelineToggleButtons('[data-timeline-policy]', 'timelinePolicy')
    });
    return {
        ...normalized,
        businessType: mode === 'disabled'
            ? 'no_timeline'
            : (mode === 'park' ? 'children_entertainment_park' : mode),
        modules: collectBusinessCabinetModules(),
        timeline: normalized
    };
}

function timelineResourceTypeForMode(mode, settings = null) {
    const normalized = normalizeTimelineControlSettings({ ...(settings || {}), mode });
    if (normalized.mode === 'park') return normalized.roomTimelineEnabled ? 'room' : null;
    if (window.TimelineBusinessContext?.resourceTypeForMode) {
        return window.TimelineBusinessContext.resourceTypeForMode(normalized.mode, normalized);
    }
    if (normalized.resourceModel === 'none') return null;
    if (['animator', 'specialist', 'cabinet', 'room', 'online'].includes(normalized.resourceModel)) return normalized.resourceModel;
    const map = { simple: 'specialist', specialist: 'specialist', education: 'cabinet' };
    return map[normalized.mode] || null;
}

function timelineResourceCopy(type) {
    if (type === 'room') {
        return {
            title: 'Кімнати',
            add: '+ Додати кімнату',
            hint: 'Кімнати керуються з timeline_resources. Активні кімнати зʼявляються у формі бронювання, таймлайні кімнат і панелі вільних кімнат.',
            empty: 'Кімнат ще немає в каталозі. Додайте першу кімнату або перевірте seed timeline_resources.',
            prompt: 'Назва кімнати',
            capacityPrompt: 'Місткість кімнати',
            unit: 'місць'
        };
    }
    if (type === 'cabinet') {
        return {
            title: 'Кабінети',
            add: '+ Додати кабінет',
            hint: 'Кабінети є справжніми ресурсами таймлайну: кожен рядок показує зайнятість аудиторії для занять.',
            empty: 'Кабінетів ще немає. Додайте перший кабінет для навчального розкладу.',
            prompt: 'Назва кабінету',
            capacityPrompt: 'Місткість кабінету',
            unit: 'місць'
        };
    }
    if (type === 'animator') {
        return {
            title: 'Аніматори каталогу',
            add: '+ Додати аніматора',
            hint: 'Це ресурс каталогу, який додається окремо від аніматорів із графіка змін.',
            empty: 'Аніматорів у каталозі ще немає.',
            prompt: 'Назва аніматора',
            capacityPrompt: 'Місткість ресурсу',
            unit: 'місць'
        };
    }
    if (type === 'online') {
        return {
            title: 'Онлайн-ресурси',
            add: '+ Додати онлайн-ресурс',
            hint: 'Онлайн-ресурси є окремими ресурсами каталогу таймлайну.',
            empty: 'Онлайн-ресурсів ще немає.',
            prompt: 'Назва онлайн-ресурсу',
            capacityPrompt: 'Місткість ресурсу',
            unit: 'місць'
        };
    }
    return {
        title: 'Ресурси спеціалістів',
        add: '+ Додати ресурс',
        hint: 'Ресурси спеціалістів стають рядками таймлайну в простому або спеціалістському режимі.',
        empty: 'Ресурсів ще немає. Додайте спеціаліста або робочий слот.',
        prompt: 'Назва ресурсу',
        capacityPrompt: 'Місткість ресурсу',
        unit: 'місць'
    };
}

function timelineDisplayPreviewText(modeOrSettings, kitchenMode) {
    const settings = typeof modeOrSettings === 'object'
        ? normalizeTimelineControlSettings(modeOrSettings)
        : normalizeTimelineControlSettings({ mode: modeOrSettings, parkKitchenMode: kitchenMode });
    const mode = settings.mode;
    const enabledModules = Object.entries(settings.enabledModules || {})
        .filter(([, enabled]) => enabled)
        .map(([key]) => key)
        .join(', ');
    let enabledFeatures = Object.entries(settings.timelineFeatures || {})
        .filter(([, enabled]) => enabled)
        .map(([key]) => key)
        .join(', ');
    const viewLabel = settings.defaultTimelineView === 'rooms' ? 'Кімнати' : 'Свята';
    const roomFirstText = settings.roomTimelineEnabled
        ? ` кімнатний таймлайн: увімкнено, старт: ${viewLabel}`
        : ' кімнатний таймлайн: вимкнено';
    enabledFeatures = `${enabledFeatures || 'немає'};${roomFirstText}`;
    const map = {
        disabled: 'Без таймлайну: бізнес не відкриває дошку розкладу, але може лишити CRM-модулі на кшталт лідів, клієнтів, Omni та задач.',
        simple: 'Простий режим: мінімальний запис без афіші та park-полів.',
        specialist: 'Спеціаліст: нейтральний запис спеціаліста без афіші та park-декору.',
        park: settings.parkKitchenMode === 'without_kitchen'
            ? 'Парк без кухні: афіша і park-сценарії залишаються, кухонний блок приховано.'
            : 'Парк з кухнею: поточний rich park mode з афішею, квестами і кухонним блоком.',
        education: 'Навчальний заклад: лінії читаються як кабінети, записи — як заняття.'
    };
    if (mode === 'education') return 'Кабінети задають рядки розкладу. Заняття зберігають тему, тривалість, викладача й групу. Склад учнів та відвідування доступні у вкладках «Групи» й «Відвідування».';
    const source = window.TimelineBusinessContext?.rowSource?.(settings, settings.context)?.text || '';
    return `${map[mode] || map.park} ${source} Старт: ${settings.startPage}. Модулі: ${enabledModules || 'немає'}. Фічі: ${enabledFeatures || 'немає'}.`;
}

function refreshTimelineDisplaySettingsPreview() {
    const controls = getTimelineDisplayControls();
    const settings = collectTimelineDisplaySettingsFromControls();
    const mode = settings.mode || controls.mode?.value || 'park';
    if (controls.kitchenGroup) controls.kitchenGroup.classList.toggle('hidden', mode !== 'park');
    if (controls.roomFirstGroup) controls.roomFirstGroup.classList.toggle('hidden', mode !== 'park');
    if (controls.defaultViewGroup) controls.defaultViewGroup.classList.toggle('hidden', mode !== 'park' || !settings.roomTimelineEnabled);
    if (controls.state) {
        controls.state.textContent = settings.timelineEnabled ? 'Таймлайн увімкнено' : 'Таймлайн вимкнено';
        controls.state.classList.toggle('is-disabled', !settings.timelineEnabled);
    }
    renderBusinessCabinetGuardrails(settings, settings.modules || collectBusinessCabinetModules());
    if (controls.preview) controls.preview.textContent = timelineDisplayPreviewText(settings);
    renderTimelineResourcesManager().catch(error => console.warn('[TimelineResources] preview refresh failed', error));
}

async function renderTimelineResourcesManager() {
    const controls = getTimelineDisplayControls();
    if (!controls.resourcesCard || !controls.resourcesList) return;
    const settings = collectTimelineDisplaySettingsFromControls();
    const type = timelineResourceTypeForMode(settings.mode, settings);
    controls.resourcesCard.classList.toggle('hidden', !type);
    if (!type) return;
    const copy = timelineResourceCopy(type);
    if (controls.resourcesTitle) controls.resourcesTitle.textContent = copy.title;
    if (controls.resourcesHint) controls.resourcesHint.textContent = copy.hint;
    if (controls.resourcesAdd) {
        controls.resourcesAdd.textContent = copy.add;
        controls.resourcesAdd.dataset.resourceType = type;
    }
    controls.resourcesList.innerHTML = '<div class="loading-spinner">Завантаження ресурсів...</div>';
    const resources = typeof apiGetTimelineResources === 'function'
        ? await apiGetTimelineResources(type, { includeInactive: true })
        : [];
    if (!resources.length) {
        controls.resourcesList.innerHTML = `<div class="empty-state-text">${escapeHtml(copy.empty)}</div>`;
        return;
    }
    controls.resourcesList.innerHTML = resources.map(resource => {
        const equipment = Array.isArray(resource.equipment) && resource.equipment.length
            ? ` · ${resource.equipment.map(item => escapeHtml(item)).join(', ')}`
            : '';
        const capacity = resource.capacity ? `${escapeHtml(String(resource.capacity))} ${copy.unit}` : 'без місткості';
        const state = resource.isActive === false ? 'вимкнено' : 'активно';
        const actionLabel = resource.isActive === false ? 'Увімкнути' : 'Вимкнути';
        return `<div class="timeline-resource-row${resource.isActive === false ? ' is-disabled' : ''}" data-resource-id="${escapeHtml(resource.resourceId)}" data-resource-type="${escapeHtml(resource.type)}">
            <span class="timeline-resource-color" style="background:${escapeHtml(resource.color || '#10B981')}"></span>
            <span class="timeline-resource-main">
                <span class="timeline-resource-name">${escapeHtml(resource.name || resource.resourceId)}</span>
                <span class="timeline-resource-meta">${escapeHtml(capacity)} · ${escapeHtml(state)}${equipment}</span>
            </span>
            <span class="timeline-resource-actions">
                <button type="button" class="btn-secondary" data-resource-action="edit">Редагувати</button>
                <button type="button" class="btn-secondary" data-resource-action="${resource.isActive === false ? 'enable' : 'disable'}">${actionLabel}</button>
            </span>
        </div>`;
    }).join('');
}

async function loadTimelineDisplaySettingsIntoModal() {
    const controls = getTimelineDisplayControls();
    if (!controls.mode) return;
    let settings = window.TimelineBusinessContext?.displaySettings?.() || { mode: 'park', parkKitchenMode: 'with_kitchen' };
    const context = timelineSettingsActiveContextKey();
    let loaded = false;
    try {
        if (typeof apiGetBusinessCabinet === 'function') {
            const result = await apiGetBusinessCabinet();
            if (result?.cabinet) {
                loaded = true;
                settings = {
                    ...(result.cabinet.timeline || {}),
                    ...result.cabinet,
                    mode: result.cabinet.timelineMode || result.cabinet.timeline?.mode || settings.mode,
                    enabledModules: result.cabinet.timeline?.enabledModules || settings.enabledModules,
                    timelineFeatures: result.cabinet.timelineFeatures || result.cabinet.timeline?.timelineFeatures || settings.timelineFeatures,
                    bookingPolicy: result.cabinet.bookingPolicy || result.cabinet.timeline?.bookingPolicy || settings.bookingPolicy,
                    modules: result.cabinet.modules
                };
                window.TimelineBusinessContext?.saveDisplaySettings?.(result.cabinet.timeline || settings);
                await window.CrmBusinessContext?.hydrateProfile?.({ updateUrl: false, emit: true });
            } else {
                const res = await fetch(timelineSettingsApiUrl('/settings/timeline-display'), {
                    headers: getAuthHeaders(false)
                });
                if (res.ok) {
                    const serverSettings = await res.json();
                    settings = window.TimelineBusinessContext?.saveDisplaySettings?.(serverSettings) || serverSettings;
                    loaded = true;
                    await window.CrmBusinessContext?.hydrateProfile?.({ updateUrl: false, emit: true });
                }
            }
        } else {
            const res = await fetch(timelineSettingsApiUrl('/settings/timeline-display'), {
                headers: getAuthHeaders(false)
            });
            if (res.ok) {
                const serverSettings = await res.json();
                settings = window.TimelineBusinessContext?.saveDisplaySettings?.(serverSettings) || serverSettings;
                loaded = true;
                await window.CrmBusinessContext?.hydrateProfile?.({ updateUrl: false, emit: true });
            }
        }
    } catch (error) {
        console.warn('[TimelineDisplay] Server display settings unavailable', error);
        try {
            const res = await fetch(timelineSettingsApiUrl('/settings/timeline-display'), {
                headers: getAuthHeaders(false)
            });
            if (res.ok) {
                const serverSettings = await res.json();
                settings = window.TimelineBusinessContext?.saveDisplaySettings?.(serverSettings) || serverSettings;
                loaded = true;
                await window.CrmBusinessContext?.hydrateProfile?.({ updateUrl: false, emit: true });
            }
        } catch (fallbackError) {
            console.warn('[TimelineDisplay] Legacy display settings fallback unavailable', fallbackError);
        }
    }
    if (loaded) {
        const saved = normalizeTimelineControlSettings({ ...settings, context });
        timelineSavedDisplaySettings.set(context, JSON.parse(JSON.stringify(saved)));
        window.TimelineBusinessContext?.rememberParkView?.(saved, context);
    }
    applyTimelineSettingsToControls(settings);
    await renderTimelineResourcesManager();
}

function canManageSystemSettings() {
    if (typeof window.resolveCapability !== 'function') return false;
    return window.resolveCapability(window.AppState?.currentUser || null, 'manage_settings', {
        type: 'action'
    }).allowed === true;
}

function guardSystemSettings() {
    if (canManageSystemSettings()) return true;
    showNotification('\u041d\u0435\u0434\u043e\u0441\u0442\u0430\u0442\u043d\u044c\u043e \u043f\u0440\u0430\u0432 \u0434\u043b\u044f \u043a\u0435\u0440\u0443\u0432\u0430\u043d\u043d\u044f \u043d\u0430\u043b\u0430\u0448\u0442\u0443\u0432\u0430\u043d\u043d\u044f\u043c\u0438', 'error');
    return false;
}
async function saveTimelineDisplaySettingsFromSettings() {
    if (!guardSystemSettings()) return;
    if (timelineDisplaySaving) return;
    const context = timelineSettingsActiveContextKey();
    const payload = collectTimelineDisplaySettingsFromControls();
    timelineDisplaySaving = true;
    try {
        if (!await window.TimelineBusinessContext.confirmRowSourceChange(timelineSavedDisplaySettings.get(context), payload, context)) return;
        if (timelineSettingsActiveContextKey() !== context) throw new Error('Business context changed during confirmation');
        if (typeof apiSaveBusinessCabinet === 'function') {
            const result = await apiSaveBusinessCabinet(payload, { context });
            if (!result?.success) throw new Error(result?.error || 'Business cabinet save failed');
            const serverSettings = {
                ...(result.cabinet?.timeline || {}),
                ...result.cabinet,
                mode: result.cabinet?.timelineMode || result.cabinet?.timeline?.mode || payload.mode,
                enabledModules: result.cabinet?.timeline?.enabledModules || payload.enabledModules,
                timelineFeatures: result.cabinet?.timelineFeatures || result.cabinet?.timeline?.timelineFeatures || payload.timelineFeatures,
                bookingPolicy: result.cabinet?.bookingPolicy || result.cabinet?.timeline?.bookingPolicy || payload.bookingPolicy,
                modules: result.cabinet?.modules || payload.modules
            };
            timelineSavedDisplaySettings.set(context, normalizeTimelineControlSettings({ ...serverSettings, context }));
            window.TimelineBusinessContext?.rememberParkView?.(serverSettings, context);
            window.TimelineBusinessContext?.saveDisplaySettings?.(result.cabinet?.timeline || serverSettings);
            if (result.businessProfile) window.CrmBusinessContext?.applyProfile?.(result.businessProfile, { updateUrl: false, emit: true });
            else await window.CrmBusinessContext?.hydrateProfile?.({ updateUrl: false, emit: true });
            applyTimelineSettingsToControls(serverSettings);
            showNotification('Бізнес-кабінет збережено. Перезавантажую сторінку...', 'success');
            setTimeout(() => window.location.reload(), 450);
            return;
        }
        const res = await fetch(timelineSettingsApiUrl('/settings/timeline-display'), {
            method: 'PUT',
            headers: getAuthHeaders(true),
            body: JSON.stringify(payload)
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const serverSettings = await res.json();
        timelineSavedDisplaySettings.set(context, normalizeTimelineControlSettings({ ...serverSettings, context }));
        window.TimelineBusinessContext?.rememberParkView?.(serverSettings, context);
        window.TimelineBusinessContext?.saveDisplaySettings?.(serverSettings);
        await window.CrmBusinessContext?.hydrateProfile?.({ updateUrl: false, emit: true });
        showNotification('Кабінет таймлайну збережено. Перезавантажую сторінку...', 'success');
        setTimeout(() => window.location.reload(), 450);
    } catch (error) {
        console.warn('[TimelineDisplay] Failed to save server display settings', error);
        showNotification('Не вдалося зберегти режим таймлайну на сервері.', 'error');
    } finally {
        timelineDisplaySaving = false;
    }
}

function applyTimelineModeToControls(mode, resourceModel = defaultTimelineResourceModel(mode)) {
    const controls = getTimelineDisplayControls();
    const current = collectTimelineDisplaySettingsFromControls();
    if (timelineControlsMode === 'park') {
        window.TimelineBusinessContext?.rememberParkView?.({
            ...current, mode: 'park',
            roomTimelineEnabled: controls.roomFirst?.checked === true,
            defaultTimelineView: controls.defaultView?.value
        }, current.context);
    }
    applyTimelineSettingsToControls({
        ...current,
        mode,
        timelineEnabled: mode !== 'disabled',
        resourceModel,
        ...(mode === 'park' ? window.TimelineBusinessContext?.restoreParkView?.(current.context) || {} : {})
    });
}

function handleTimelineDisplayModeChange() {
    applyTimelineModeToControls(getTimelineDisplayControls().mode?.value || 'park');
}

function handleTimelineControlClick(event) {
    const button = event.target.closest('[data-timeline-preset], [data-timeline-start-page], [data-timeline-resource-model], [data-timeline-module], [data-timeline-feature], [data-timeline-policy], [data-business-module]');
    if (!button) return;
    event.preventDefault();
    const controls = getTimelineDisplayControls();
    if (button.dataset.timelinePreset) {
        const mode = button.dataset.mode || 'park';
        const resourceModel = button.dataset.resourceModel || defaultTimelineResourceModel(mode);
        applyTimelineModeToControls(mode, resourceModel);
        return;
    }
    if (button.dataset.timelineStartPage) {
        setTimelineButtonGroupActive('[data-timeline-start-page]', button.dataset.timelineStartPage, 'timelineStartPage');
        refreshTimelineDisplaySettingsPreview();
        return;
    }
    if (button.dataset.timelineResourceModel) {
        const currentMode = controls.mode?.value || 'park';
        setTimelineButtonGroupActive(
            '[data-timeline-resource-model]',
            currentMode === 'park' ? 'auto' : button.dataset.timelineResourceModel,
            'timelineResourceModel'
        );
        refreshTimelineDisplaySettingsPreview();
        return;
    }
    if (button.dataset.businessModule) {
        if (activeBusinessModuleState().source === 'business_registry' || BUSINESS_CABINET_SAFE_MODULES.includes(button.dataset.businessModule)) return;
        button.classList.toggle('is-active');
        button.setAttribute('aria-pressed', button.classList.contains('is-active') ? 'true' : 'false');
        refreshTimelineDisplaySettingsPreview();
        return;
    }
    button.classList.toggle('is-active');
    button.setAttribute('aria-pressed', button.classList.contains('is-active') ? 'true' : 'false');
    if (button.dataset.timelineModule === 'kitchen' || button.dataset.timelineFeature === 'kitchen') {
        const enabled = button.classList.contains('is-active');
        if (controls.kitchen) controls.kitchen.value = enabled ? 'with_kitchen' : 'without_kitchen';
        document.querySelectorAll('[data-timeline-module="kitchen"], [data-timeline-feature="kitchen"]').forEach(kitchenButton => {
            kitchenButton.classList.toggle('is-active', enabled);
            kitchenButton.setAttribute('aria-pressed', enabled ? 'true' : 'false');
        });
    }
    refreshTimelineDisplaySettingsPreview();
}

function resetTimelineResourceCaches() {
    if (typeof AppState !== 'undefined') {
        AppState.cachedLines = {};
        AppState.lines = [];
        AppState.linesByDate = {};
    }
    if (typeof resetBookingRoomResourceCatalog === 'function') {
        resetBookingRoomResourceCatalog();
    }
}

async function addTimelineResource(type, { source = 'settings_resource_manager' } = {}) {
    if (!type || typeof apiSaveTimelineResource !== 'function') {
        showNotification('Не вдалося відкрити каталог ресурсів таймлайну.', 'error');
        return false;
    }
    // AC-22: same right as POST /api/timeline-resources/resources.
    if (!canManageTimelineResources()) {
        showNotification('Немає права додавати ресурси на таймлайн.', 'error');
        return false;
    }
    const copy = timelineResourceCopy(type);
    const name = await promptModal(copy.prompt, {
        title: copy.add.replace(/^\+\s*/, ''),
        placeholder: type === 'room' ? 'Нова кімната' : (type === 'cabinet' ? 'Кабінет 4' : (type === 'animator' ? 'Аніматор' : 'Спеціаліст')),
        okText: 'Додати'
    });
    if (name === null || name === undefined || !String(name).trim()) return false;
    let capacity = null;
    if (type === 'cabinet') {
        const rawCapacity = await promptModal(copy.capacityPrompt, {
            title: 'Місткість',
            placeholder: '8',
            okText: 'Зберегти'
        });
        if (rawCapacity === null || rawCapacity === undefined) return false;
        if (rawCapacity) capacity = parseInt(rawCapacity, 10) || null;
    }
    const existing = typeof apiGetTimelineResources === 'function'
        ? await apiGetTimelineResources(type, { includeInactive: true })
        : [];
    const result = await apiSaveTimelineResource({
        type,
        name: String(name).trim(),
        capacity,
        sortOrder: existing.length * 10 + 10,
        metadata: { source }
    });
    if (!result?.success) {
        showNotification(result?.error || 'Не вдалося зберегти ресурс таймлайну', 'error');
        return false;
    }
    resetTimelineResourceCaches();
    if (source === 'settings_resource_manager') await renderTimelineResourcesManager();
    if (typeof renderTimeline === 'function') await renderTimeline();
    showNotification(type === 'animator' ? 'Ресурс аніматора додано' : 'Ресурс таймлайну збережено', 'success');
    return result;
}

async function addTimelineResourceFromSettings() {
    const settings = collectTimelineDisplaySettingsFromControls();
    const type = timelineResourceTypeForMode(settings.mode, settings);
    if (!type) return;
    await addTimelineResource(type);
}

// AC-22: the add-resource right of routes/timeline-resources.js (settings, or create + timeline.resources.manage).
function canManageTimelineResources() {
    const ctx = window.TimelineBusinessContext;
    if (typeof ctx?.canManageResources === 'function') return ctx.canManageResources(AppState.currentUser) === true;
    return typeof canAccess === 'function' && (canAccess('manage_settings') === true
        || (canAccess('create_booking') === true && canAccess('timeline.resources.manage') === true));
}

function normalizeTimelineResourceColorInput(value, fallback = '') {
    const color = String(value || '').trim();
    if (/^#[0-9A-Fa-f]{6}$/.test(color)) return color;
    return fallback || '';
}

async function disableTimelineResourceFromSettings(resourceId, current = {}) {
    let result = await apiDeleteTimelineResource(resourceId);
    if (result?.code === 'RESOURCE_HAS_FUTURE_BOOKINGS') {
        const count = Number(result.futureBookingCount || 0);
        const confirmed = await confirmModal(
            `У кімнаті "${result.resourceName || current.name || resourceId}" є майбутні активні бронювання: ${count}.\n\nВимкнути кімнату все одно? Старі бронювання залишаться видимими, але нові записи в цю кімнату будуть недоступні.`,
            { type: 'warning', okText: 'Вимкнути', cancelText: 'Скасувати' }
        );
        if (!confirmed) return { success: true, cancelled: true };
        result = await apiDeleteTimelineResource(resourceId, { confirmFutureBookings: true });
    }
    return result;
}

async function handleTimelineResourceListClick(event) {
    const button = event.target.closest('[data-resource-action]');
    if (!button) return;
    const row = button.closest('[data-resource-id]');
    if (!row) return;
    const resourceId = row.dataset.resourceId;
    const action = button.dataset.resourceAction;
    const settings = collectTimelineDisplaySettingsFromControls();
    const type = row.dataset.resourceType || timelineResourceTypeForMode(settings.mode, settings);
    if (!resourceId || !type) return;
    const resources = await apiGetTimelineResources(type, { includeInactive: true });
    const current = resources.find(resource => resource.resourceId === resourceId);
    if (!current) return;

    let result = null;
    if (action === 'edit') {
        const copy = timelineResourceCopy(type);
        const name = await promptModal(copy.prompt, {
            title: 'Редагувати ресурс',
            defaultValue: current.name || '',
            placeholder: current.name || '',
            okText: 'Зберегти'
        });
        if (!name) return;
        const colorInput = await promptModal('Колір ресурсу (#RRGGBB)', {
            title: 'Колір',
            defaultValue: current.color || '#10B981',
            placeholder: '#10B981',
            okText: 'Зберегти'
        });
        if (colorInput === null) return;
        const sortInput = await promptModal('Порядок у таймлайні', {
            title: 'Порядок',
            defaultValue: String(current.sortOrder ?? current.sort_order ?? 0),
            placeholder: '10',
            inputType: 'number',
            okText: 'Зберегти'
        });
        if (sortInput === null) return;
        result = await apiUpdateTimelineResource(resourceId, {
            ...current,
            type,
            name,
            color: normalizeTimelineResourceColorInput(colorInput, current.color || '#10B981'),
            sortOrder: parseInt(sortInput, 10) || 0
        });
    } else if (action === 'disable') {
        result = await disableTimelineResourceFromSettings(resourceId, current);
    } else if (action === 'enable') {
        result = await apiUpdateTimelineResource(resourceId, { ...current, type, isActive: true });
    }

    if (result?.cancelled) return;

    if (!result?.success) {
        showNotification(result?.error || 'Не вдалося оновити ресурс таймлайну', 'error');
        return;
    }
    resetTimelineResourceCaches();
    await renderTimelineResourcesManager();
    if (typeof renderTimeline === 'function') await renderTimeline();
    showNotification('Ресурс таймлайну оновлено', 'success');
}

async function showSettings() {
    const canManageSettings = canManageSystemSettings();
    const organizationEntry = document.getElementById('settingsOrganizationEntry');
    if (organizationEntry) organizationEntry.hidden = !canOpenOrganizationSettings();
    const animators = getSavedAnimators();
    const animatorsTextarea = document.getElementById('settingsAnimatorsList');
    if (animatorsTextarea) animatorsTextarea.value = animators.join('\n');

    const timelineSection = document.getElementById('settingsTimelineDisplaySection');
    if (timelineSection) timelineSection.style.display = canManageSettings ? '' : 'none';
    if (canManageSettings) await loadTimelineDisplaySettingsIntoModal();

    const announcementSection = document.getElementById('settingsAfishaAnnouncements');
    if (announcementSection) announcementSection.hidden = !canManageSettings;

    const tgSection = document.getElementById('settingsTelegramSection');
    if (tgSection) {
        tgSection.style.display = canManageSettings ? 'block' : 'none';
    }

    if (canManageSettings) {
    // Load chat ID into input (user can also type it manually)
    const chatId = await apiGetSetting('telegram_chat_id');
    const chatIdInput = document.getElementById('settingsTelegramChatId');
    if (chatIdInput) chatIdInput.value = chatId || '';

    // v5.17: Load thread ID
    const threadId = await apiGetSetting('telegram_thread_id');
    const threadIdInput = document.getElementById('settingsTelegramThreadId');
    if (threadIdInput) threadIdInput.value = threadId || '';

    // v5.11: Load digest + reminder + auto-delete settings
    const [digestWeekday, digestWeekend, digestLegacy, reminderTime, autoDeleteEnabled, autoDeleteHours, kpiReminderChannel] = await Promise.all([
        apiGetSetting('digest_time_weekday'),
        apiGetSetting('digest_time_weekend'),
        apiGetSetting('digest_time'),
        apiGetSetting('reminder_time'),
        apiGetSetting('auto_delete_enabled'),
        apiGetSetting('auto_delete_hours'),
        apiGetSetting('kpi_reminder_channel')
    ]);
    const kpiChannelSelect = document.getElementById('settingsKpiReminderChannel');
    if (kpiChannelSelect) kpiChannelSelect.value = normalizeKpiReminderChannel(kpiReminderChannel);
    const weekdayInput = document.getElementById('settingsDigestTimeWeekday');
    const weekendInput = document.getElementById('settingsDigestTimeWeekend');
    if (weekdayInput) weekdayInput.value = digestWeekday || digestLegacy || '';
    if (weekendInput) weekendInput.value = digestWeekend || digestLegacy || '';

    const reminderInput = document.getElementById('settingsReminderTime');
    if (reminderInput) reminderInput.value = reminderTime || '20:00';

    const autoDelToggle = document.getElementById('settingsAutoDeleteEnabled');
    if (autoDelToggle) autoDelToggle.checked = autoDeleteEnabled === 'true';
    const autoDelHours = document.getElementById('settingsAutoDeleteHours');
    if (autoDelHours) autoDelHours.value = autoDeleteHours || '10';

    // v33.4: Load language setting
    const lang = await apiGetSetting('language');
    const langSelect = document.getElementById('settingsLanguage');
    if (langSelect) langSelect.value = lang || 'uk';
    const saveLangBtn = document.getElementById('saveLanguageBtn');
    if (saveLangBtn) {
        saveLangBtn.onclick = async () => {
            const val = document.getElementById('settingsLanguage')?.value || 'uk';
            try {
                const res = await fetch(`${API_BASE}/settings/language`, {
                    method: 'PUT', headers: getAuthHeaders(), body: JSON.stringify({ value: val })
                });
                if (res.ok) {
                    localStorage.setItem('crm_lang', val);
                    showToast('✅ Мову збережено. Перезавантажте сторінку для повної зміни.');
                } else {
                    showToast('❌ Помилка збереження мови', 'error');
                }
            } catch (e) { showToast('❌ ' + e.message, 'error'); }
        };
    }
    }

    const scheduleDayLockSection = document.getElementById('settingsScheduleDayLockSection');
    if (scheduleDayLockSection) {
        scheduleDayLockSection.hidden = !canManageSettings;
        if (canManageSettings) {
            await loadScheduleDayLockSettingIntoModal();
            await loadScheduleUnlockApproversIntoModal();
        }
    }

    const addedChildrenPriceSection = document.getElementById('settingsAddedChildrenPriceSection');
    if (addedChildrenPriceSection) {
        addedChildrenPriceSection.hidden = !canManageSettings;
        if (canManageSettings) await loadAddedChildrenPriceIntoModal();
    }

    const workingHoursSection = document.getElementById('settingsWorkingHoursSection');
    if (workingHoursSection) {
        workingHoursSection.hidden = !canManageSettings;
        if (canManageSettings) await loadWorkingHoursIntoModal();
    }

    const agencySectionsSection = document.getElementById('settingsAgencySectionsSection');
    if (agencySectionsSection) {
        agencySectionsSection.hidden = !canManageSettings || window.CrmOperatingProfile?.kind !== 'agency';
        if (!agencySectionsSection.hidden) await loadAgencySectionsIntoModal();
    }

    const agencyZonesSection = document.getElementById('settingsAgencyZonesSection');
    if (agencyZonesSection) {
        agencyZonesSection.hidden = !canManageSettings || !canAccess('view_revenue') || !window.AgencyVisits?.active();
        if (!agencyZonesSection.hidden) {
            await AgencyVisits.mountZones(document.getElementById('settingsAgencyZones'), document.getElementById('settingsAgencyZonesStatus'));
        }
    }

    const companyCardSection = document.getElementById('settingsCompanyCardSection');
    if (companyCardSection) {
        companyCardSection.hidden = !canManageSettings;
        if (canManageSettings) await loadCompanyCardIntoModal();
    }

    // v12.6: Load contractors
    const contractorsSection = document.getElementById('settingsContractorsSection');
    if (contractorsSection) {
        // The same rights as routes/contractors.js: the page «Склад» and the right to purchases.
        const canSeeContractors = typeof canAccessPage === 'function' && canAccessPage('/warehouse') === true
            && typeof canAccess === 'function' && canAccess('warehouse.procurement.manage') === true;
        contractorsSection.style.display = canSeeContractors ? 'block' : 'none';
        if (canSeeContractors) renderContractors();
    }

    // v8.3: Load automation rules
    const automationSection = document.getElementById('settingsAutomationSection');
    if (automationSection) {
        automationSection.style.display = canManageSettings ? 'block' : 'none';
        if (canManageSettings) renderAutomationRules();
    }

    // v8.4: Certificates moved to timeline panel (see openCertificatesPanel)

    openModal(document.getElementById('settingsModal'));
}

function fillAgencySections({ available, shown }) {
    document.getElementById('settingsAgencySections').innerHTML = Object.entries(available).map(([key, label]) =>
        `<label><input type="checkbox" value="${escapeHtml(key)}"${shown.includes(key) ? ' checked' : ''}> ${escapeHtml(label)}</label>`).join('');
}

async function loadAgencySectionsIntoModal() {
    const box = document.getElementById('settingsAgencySections');
    const status = document.getElementById('settingsAgencySectionsStatus');
    box.onchange = () => saveAgencySections(box, status);
    try {
        const response = await fetch(`${API_BASE}/settings/agency-sections`, { headers: getAuthHeaders(false) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        fillAgencySections(await response.json());
        status.textContent = '';
    } catch (err) {
        console.warn('[AgencySections] settings load failed', err);
        status.textContent = 'Не вдалося прочитати розділи меню. Відкрийте налаштування ще раз.';
    }
}

async function saveAgencySections(box, status) {
    const shown = [...box.querySelectorAll('input:checked')].map(input => input.value);
    box.disabled = true;
    try {
        const response = await fetch(`${API_BASE}/settings/agency-sections`, {
            method: 'PUT', headers: getAuthHeaders(), body: JSON.stringify({ shown })
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result) throw new Error(result?.error || 'Не вдалося зберегти розділи меню');
        fillAgencySections(result);
        status.textContent = 'Збережено. Меню зміниться, коли сторінку відкриють знову.';
    } catch (err) {
        status.textContent = err.message;
        showNotification(err.message, 'error');
        await loadAgencySectionsIntoModal();
    } finally {
        box.disabled = false;
    }
}

function workingHoursInputs() {
    const input = (id) => document.getElementById(id);
    return {
        weekday: { start: input('settingsWeekdayStart'), end: input('settingsWeekdayEnd') },
        weekend: { start: input('settingsWeekendStart'), end: input('settingsWeekendEnd') }
    };
}

function fillWorkingHours(hours) {
    const inputs = workingHoursInputs();
    for (const day of ['weekday', 'weekend']) {
        for (const edge of ['start', 'end']) inputs[day][edge].value = hours[day][edge];
    }
}

async function loadWorkingHoursIntoModal() {
    if (window.CrmOperatingProfile?.kind === 'agency') {
        document.getElementById('settingsWorkingHoursHint').textContent =
            'У ці години можна ставити свята. Нагадування «За тиждень» у чаті приходить на початок робочого дня.';
    }
    const save = document.getElementById('settingsWorkingHoursSave');
    const status = document.getElementById('settingsWorkingHoursStatus');
    save.disabled = true;
    save.onclick = () => saveWorkingHours(save, status);
    try {
        const response = await fetch(`${API_BASE}/settings/company-working-hours`, { headers: getAuthHeaders(false) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        fillWorkingHours(await response.json());
        status.textContent = '';
        save.disabled = false;
    } catch (err) {
        console.warn('[WorkingHours] settings load failed', err);
        status.textContent = 'Не вдалося прочитати робочий час. Відкрийте налаштування ще раз.';
    }
}

async function saveWorkingHours(save, status) {
    const inputs = workingHoursInputs();
    const day = (name) => ({ start: inputs[name].start.value, end: inputs[name].end.value });
    save.disabled = true;
    try {
        const response = await fetch(`${API_BASE}/settings/company-working-hours`, {
            method: 'PUT',
            headers: getAuthHeaders(),
            body: JSON.stringify({ weekday: day('weekday'), weekend: day('weekend') })
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result) throw new Error(result?.error || 'Не вдалося зберегти робочий час');
        fillWorkingHours(result);
        status.textContent = 'Збережено. Нові нагадування візьмуть ці години.';
        showNotification('Робочий час збережено', 'success');
    } catch (err) {
        status.textContent = err.message;
        showNotification(err.message, 'error');
    } finally {
        save.disabled = false;
    }
}

// «Компанія». undefined keeps the saved sign, '' removes it, a data address replaces it.
let companyCardLogo;
const COMPANY_LOGO_MAX_BYTES = 300 * 1024;

function showCompanyLogo(src) {
    const preview = document.getElementById('settingsCompanyLogoPreview');
    preview.hidden = !src;
    if (src) preview.src = src; else preview.removeAttribute('src');
    document.getElementById('settingsCompanyLogoRemove').hidden = !src;
}

function fillCompanyCard(card) {
    const form = document.getElementById('settingsCompanyCardForm');
    for (const name of ['name', 'address', 'phone', 'website', 'email', 'clarityId']) form.elements[name].value = card[name] || '';
    companyCardLogo = undefined;
    document.getElementById('settingsCompanyLogoFile').value = '';
    showCompanyLogo(card.logo === 'first' ? '/images/banquet-logo.png' : card.logoData);
}

async function loadCompanyCardIntoModal() {
    const form = document.getElementById('settingsCompanyCardForm');
    const save = document.getElementById('settingsCompanyCardSave');
    const status = document.getElementById('settingsCompanyCardStatus');
    save.disabled = true;
    form.onsubmit = (event) => { event.preventDefault(); void saveCompanyCard(form, save, status); };
    document.getElementById('settingsCompanyLogoFile').onchange = (event) => chooseCompanyLogo(event.target, status);
    document.getElementById('settingsCompanyLogoRemove').onclick = () => {
        companyCardLogo = '';
        document.getElementById('settingsCompanyLogoFile').value = '';
        showCompanyLogo('');
        status.textContent = 'Знак зникне після збереження.';
        document.getElementById('settingsCompanyLogoFile').focus();
    };
    try {
        const response = await fetch(`${API_BASE}/settings/company-card`, { headers: getAuthHeaders(false) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        fillCompanyCard(await response.json());
        status.textContent = '';
        save.disabled = false;
    } catch (err) {
        console.warn('[CompanyCard] settings load failed', err);
        status.textContent = 'Не вдалося прочитати дані компанії. Відкрийте налаштування ще раз.';
    }
}

function chooseCompanyLogo(input, status) {
    const file = input.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > COMPANY_LOGO_MAX_BYTES) {
        input.value = '';
        status.textContent = 'Знак має бути картинкою PNG або JPG до 300 КБ.';
        return;
    }
    const reader = new FileReader();
    reader.onload = () => {
        companyCardLogo = String(reader.result);
        showCompanyLogo(companyCardLogo);
        status.textContent = 'Новий знак з’явиться після збереження.';
    };
    reader.onerror = () => { status.textContent = 'Не вдалося прочитати файл. Виберіть його ще раз.'; };
    reader.readAsDataURL(file);
}

async function saveCompanyCard(form, save, status) {
    save.disabled = true;
    status.textContent = 'Зберігаємо…';
    try {
        const response = await fetch(`${API_BASE}/settings/company-card`, {
            method: 'PUT',
            headers: getAuthHeaders(),
            body: JSON.stringify({ ...Object.fromEntries(new FormData(form)), logo: companyCardLogo })
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result) throw new Error(result?.error || 'Не вдалося зберегти дані компанії');
        fillCompanyCard(result);
        status.textContent = 'Збережено. Відкриті сторінки покажуть нові дані після оновлення.';
        showNotification('Дані компанії збережено', 'success');
    } catch (err) {
        status.textContent = err.message;
        showNotification(err.message, 'error');
    } finally {
        save.disabled = false;
    }
}

// Г21: «Закривати минулі дні» saves on change; the server decides, the switch only mirrors it.
function describeScheduleDayLockSetting(settings) {
    if (!settings) return 'Не вдалося прочитати налаштування. Минулі дні лишаються закритими.';
    return settings.enabled
        ? 'Увімкнено: минулі дні закриті для змін графіка.'
        : 'Вимкнено: минулі дні відкритого зарплатного періоду можна змінювати.';
}

async function loadScheduleDayLockSettingIntoModal() {
    const toggle = document.getElementById('settingsScheduleDayLockEnabled');
    const status = document.getElementById('settingsScheduleDayLockStatus');
    if (!toggle) return;
    let settings = null;
    try {
        const response = await fetch(`${API_BASE}/settings/schedule-day-lock`, { headers: getAuthHeaders(false) });
        if (response.ok) settings = await response.json();
    } catch (err) {
        console.warn('[ScheduleDayLock] settings load failed', err);
    }
    toggle.checked = settings ? settings.enabled !== false : true;
    toggle.disabled = !settings;
    if (status) status.textContent = describeScheduleDayLockSetting(settings);
    toggle.onchange = () => saveScheduleDayLockSetting(toggle, status);
}

async function saveScheduleDayLockSetting(toggle, status) {
    const enabled = Boolean(toggle.checked);
    toggle.disabled = true;
    try {
        const response = await fetch(`${API_BASE}/settings/schedule-day-lock`, {
            method: 'PUT',
            headers: getAuthHeaders(),
            body: JSON.stringify({ enabled })
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result) throw new Error(result?.error || 'Не вдалося зберегти налаштування');
        toggle.checked = result.enabled !== false;
        if (status) status.textContent = describeScheduleDayLockSetting(result);
        showNotification(result.enabled ? 'Минулі дні графіка закрито' : 'Минулі дні графіка відкрито', 'success');
    } catch (err) {
        toggle.checked = !enabled;
        showNotification(err.message || 'Не вдалося зберегти налаштування', 'error');
    } finally {
        toggle.disabled = false;
    }
}

// «Діти, яких додали пізніше»: saves on change for the business of the open timeline.
const ADDED_CHILDREN_PRICE_TEXT = {
    agreed: 'Зараз додані діти платять стільки ж, скільки й ті, кого записали одразу.',
    current: 'Зараз додані діти платять за сьогоднішньою ціною програми.'
};

function showAddedChildrenPrice(mode) {
    document.querySelectorAll('input[name="settingsAddedChildrenPrice"]').forEach(input => {
        input.checked = input.value === mode;
        input.disabled = !mode;
    });
    document.getElementById('settingsAddedChildrenPriceStatus').textContent = ADDED_CHILDREN_PRICE_TEXT[mode]
        || 'Не вдалося прочитати вибір. Відкрийте налаштування ще раз.';
}

async function requestAddedChildrenPrice(options) {
    const response = await fetch(timelineSettingsApiUrl('/settings/added-children-price'), options);
    const result = await response.json().catch(() => null);
    if (!response.ok || !ADDED_CHILDREN_PRICE_TEXT[result?.mode]) throw new Error(result?.error || 'Не вдалося зберегти вибір');
    return result.mode;
}

async function loadAddedChildrenPriceIntoModal() {
    let saved = null;
    try {
        saved = await requestAddedChildrenPrice({ headers: getAuthHeaders(false) });
    } catch (err) {
        console.warn('[AddedChildrenPrice] settings load failed', err);
    }
    showAddedChildrenPrice(saved);
    document.getElementById('settingsAddedChildrenPriceSection').onchange = async (event) => {
        const mode = event.target.value;
        try {
            saved = await requestAddedChildrenPrice({ method: 'PUT', headers: getAuthHeaders(), body: JSON.stringify({ mode }) });
            showNotification('Вибір збережено', 'success');
        } catch (err) {
            showNotification(err.message, 'error');
        }
        showAddedChildrenPrice(saved);
    };
}

// Г21: who gets the «Відкрити період» task. Only holders of hr.schedule.supervise are offered.
function describeScheduleUnlockApprovers(settings) {
    if (!settings) return 'Не вдалося прочитати погоджувачів.';
    if (!settings.candidates?.length) return 'Ніхто не контролює графік: запит на відкриття не буде кому надіслати.';
    return settings.userIds?.length
        ? `Запит отримають обрані: ${settings.userIds.length}.`
        : `Нікого не обрано: запит отримають усі, хто контролює графік (${settings.candidates.length}).`;
}

async function loadScheduleUnlockApproversIntoModal() {
    const list = document.getElementById('settingsScheduleUnlockApproverList');
    const status = document.getElementById('settingsScheduleUnlockApproverStatus');
    const save = document.getElementById('settingsScheduleUnlockApproversSave');
    if (!list || !save) return;
    let settings = null;
    try {
        const response = await fetch(`${API_BASE}/settings/schedule-unlock-approvers`, { headers: getAuthHeaders(false) });
        if (response.ok) settings = await response.json();
    } catch (err) {
        console.warn('[ScheduleUnlock] approvers load failed', err);
    }
    const chosen = new Set((settings?.userIds || []).map(Number));
    list.replaceChildren(...(settings?.candidates || []).map(candidate => {
        const label = document.createElement('label');
        label.className = 'tg-inline-group';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = String(candidate.id);
        input.checked = chosen.has(Number(candidate.id));
        label.append(input, document.createTextNode(` ${candidate.name || `#${candidate.id}`}`));
        return label;
    }));
    save.disabled = !settings || !settings.candidates?.length;
    if (status) status.textContent = describeScheduleUnlockApprovers(settings);
    save.onclick = () => saveScheduleUnlockApprovers(list, status, save, settings);
}

async function saveScheduleUnlockApprovers(list, status, save, previous) {
    const userIds = Array.from(list.querySelectorAll('input[type="checkbox"]:checked')).map(input => Number(input.value));
    save.disabled = true;
    try {
        const response = await fetch(`${API_BASE}/settings/schedule-unlock-approvers`, {
            method: 'PUT',
            headers: getAuthHeaders(),
            body: JSON.stringify({ userIds })
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result) throw new Error(result?.error || 'Не вдалося зберегти погоджувачів');
        if (status) status.textContent = describeScheduleUnlockApprovers({ ...result, candidates: previous?.candidates || [] });
        showNotification('Погоджувачів збережено', 'success');
    } catch (err) {
        showNotification(err.message || 'Не вдалося зберегти погоджувачів', 'error');
    } finally {
        save.disabled = false;
    }
}

// Checklist KPI reminder channel (crm | telegram | both); anything else reads as the default crm.
function normalizeKpiReminderChannel(value) {
    const mode = String(value || '').trim().toLowerCase();
    return ['crm', 'telegram', 'both'].includes(mode) ? mode : 'crm';
}

// v5.11: Save all notification settings (digest + reminder + auto-delete)
async function saveDigestTime() {
    const weekdayVal = (document.getElementById('settingsDigestTimeWeekday')?.value || '').trim();
    const weekendVal = (document.getElementById('settingsDigestTimeWeekend')?.value || '').trim();
    const reminderVal = (document.getElementById('settingsReminderTime')?.value || '').trim();
    const autoDelEnabled = document.getElementById('settingsAutoDeleteEnabled')?.checked ? 'true' : 'false';
    const autoDelHours = document.getElementById('settingsAutoDeleteHours')?.value || '10';
    const kpiChannelEl = document.getElementById('settingsKpiReminderChannel');

    const timeRegex = /^\d{2}:\d{2}$/;
    if (weekdayVal && !timeRegex.test(weekdayVal)) {
        showNotification('Дайджест будні: введіть час у форматі ГГ:ХХ', 'error');
        return;
    }
    if (weekendVal && !timeRegex.test(weekendVal)) {
        showNotification('Дайджест вихідні: введіть час у форматі ГГ:ХХ', 'error');
        return;
    }
    if (reminderVal && !timeRegex.test(reminderVal)) {
        showNotification('Нагадування: введіть час у форматі ГГ:ХХ', 'error');
        return;
    }

    const saved = await saveSharedSettings([
        ['digest_time_weekday', weekdayVal],
        ['digest_time_weekend', weekendVal],
        ['reminder_time', reminderVal],
        ['auto_delete_enabled', autoDelEnabled],
        ['auto_delete_hours', autoDelHours],
        ...(kpiChannelEl ? [['kpi_reminder_channel', normalizeKpiReminderChannel(kpiChannelEl.value)]] : [])
    ]);
    if (!saved) return;

    const parts = [];
    if (weekdayVal) parts.push(`дайджест будні ${weekdayVal}`);
    if (weekendVal) parts.push(`дайджест вихідні ${weekendVal}`);
    if (reminderVal) parts.push(`нагадування ${reminderVal}`);
    if (autoDelEnabled === 'true') parts.push(`автовидалення ${autoDelHours}г`);
    showNotification(parts.length > 0 ? `Збережено: ${parts.join(', ')}` : 'Сповіщення вимкнено', 'success');
    closeAllModals();
}

async function sendTestDigest() {
    const dateStr = formatDate(AppState.selectedDate);
    showNotification('Надсилаю тестовий дайджест...', 'success');
    try {
        const response = await fetch(`${API_BASE}/telegram/digest/${dateStr}`, {
            headers: getAuthHeaders(false)
        });
        if (handleAuthError(response)) return;
        const result = await readDailyDigestResponse(response);
        if (result.success) {
            showNotification(result.message || 'Тестовий дайджест надіслано!', 'success');
        } else {
            console.warn('[DailyDigest] Test send failed', {
                status: response.status,
                code: result.code,
                reason: result.reason,
                message: result.message
            });
            showNotification(dailyDigestFailureMessage(result, response), 'error');
        }
    } catch (err) {
        console.error('Test digest send error:', err);
        showNotification('Не вдалося відправити тестовий дайджест. Перевірте Telegram налаштування або спробуйте пізніше.', 'error');
    }
}

// v5.11: Test tomorrow reminder
async function sendTestReminder() {
    const dateStr = formatDate(AppState.selectedDate);
    showNotification('Надсилаю тестове нагадування...', 'success');
    try {
        const response = await fetch(`${API_BASE}/telegram/reminder/${dateStr}`, {
            headers: getAuthHeaders(false)
        });
        if (handleAuthError(response)) return;
        const result = await response.json();
        if (result.success) {
            showNotification('Тестове нагадування надіслано!', 'success');
        } else {
            showNotification('Помилка: ' + (result.reason || result.error || 'невідома'), 'error');
        }
    } catch (err) {
        showNotification('Помилка надсилання', 'error');
    }
}

function saveAnimatorsListFromSettings() {
    const textarea = document.getElementById('settingsAnimatorsList');
    if (!textarea) return;
    const names = textarea.value.split('\n').map(n => n.trim()).filter(n => n);
    // FIX: використовуємо правильний ключ pzp_animators_list (раніше був баг з pzp_animators)
    localStorage.setItem('pzp_animators_list', JSON.stringify(names));
    populateAnimatorsSelect();
    showNotification('Список аніматорів збережено!', 'success');
    closeAllModals();
}

async function saveTelegramChatIdFromSettings() {
    const chatId = document.getElementById('settingsTelegramChatId')?.value.trim();
    if (!chatId) {
        showNotification('Введіть Chat ID', 'error');
        return;
    }
    if (!await saveSharedSettings([['telegram_chat_id', chatId]])) return;
    const result = await apiTelegramNotify(`🤖 Telegram підключено до системи бронювання ${window.CrmCompany?.brandOf || 'компанії'}!`);
    if (result && result.success) {
        showNotification('Telegram налаштовано та протестовано!', 'success');
        closeAllModals();
    } else {
        showNotification('Chat ID збережено, але тестове повідомлення не надіслалось: ' + (result?.reason || 'невідома помилка'), 'error');
    }
}

// v5.17: Save thread ID from settings modal
async function saveThreadIdFromSettings() {
    const threadId = document.getElementById('settingsTelegramThreadId')?.value.trim();
    if (threadId && !/^\d+$/.test(threadId)) {
        showNotification('Thread ID має бути числом', 'error');
        return;
    }
    if (!await saveSharedSettings([['telegram_thread_id', threadId || '']])) return;
    if (threadId) {
        showNotification('Thread ID збережено! Сповіщення будуть у гілку #' + threadId, 'success');
    } else {
        showNotification('Thread ID очищено — сповіщення в General', 'success');
    }
}

// ==========================================
// ДАШБОРД (Фінанси + Статистика + Навантаження) — v9.0 Enhanced
// ==========================================

// Dashboard state
let dashboardPeriod = 'month';
let dashboardData = {};

// Kept for backward compat (old client-side fallback)
function calcRevenue(bookings) {
    return bookings.filter(b => b.status === 'confirmed').reduce((s, b) => s + Math.round(Number(b.price || 0) * 100), 0) / 100;
}

async function showDashboard() {
    if (!canAccess('view_revenue')) return;

    const modal = document.getElementById('dashboardModal');
    const container = document.getElementById('dashboardContent');
    container.innerHTML = '<div class="loading-spinner">Завантаження...</div>';
    modal.classList.remove('hidden');

    dashboardPeriod = 'month';
    await loadDashboardData('month');
}

async function loadDashboardData(period, customFrom, customTo) {
    const container = document.getElementById('dashboardContent');
    container.innerHTML = '<div class="loading-spinner">Завантаження...</div>';

    const params = {};
    if (period === 'custom' && customFrom && customTo) {
        params.from = customFrom;
        params.to = customTo;
    } else {
        params.period = period;
    }

    try {
        // Load all 4 API endpoints in parallel
        const [revenueData, programsData, loadData, forecastData] = await Promise.all([
            apiGetStatsRevenue(params),
            apiGetStatsPrograms(params),
            apiGetStatsLoad(params),
            apiFetch('/api/stats/forecast?days=14').catch(() => null)
        ]);

        dashboardData = { revenueData, programsData, loadData, forecastData, period, customFrom, customTo };

        // Fallback: if new API fails, use old client-side approach
        if (!revenueData) {
            await showDashboardFallback();
            return;
        }

        renderEnhancedDashboard();
    } catch (err) {
        console.error('loadDashboardData error:', err);
        container.innerHTML = '<div class="dash-empty-state">Помилка завантаження даних. Спробуйте ще раз.</div>';
    }
}

// Fallback to old client-side dashboard if new API is not mounted
async function showDashboardFallback() {
    const container = document.getElementById('dashboardContent');
    const ranges = getDashboardDateRanges();
    const [todayBookings, weekBookings, monthBookings, yearBookings] = await Promise.all([
        apiGetStats(formatDate(ranges.today), formatDate(ranges.today)),
        apiGetStats(formatDate(ranges.weekStart), formatDate(ranges.weekEnd)),
        apiGetStats(formatDate(ranges.monthStart), formatDate(ranges.monthEnd)),
        apiGetStats(formatDate(ranges.yearStart), formatDate(ranges.yearEnd))
    ]);

    container.innerHTML = renderFallbackRevenueCards(todayBookings, weekBookings, monthBookings, yearBookings);
}

function getDashboardDateRanges() {
    const today = new Date();
    const dayOfWeek = today.getDay() || 7;
    const weekStart = new Date(today);
    weekStart.setDate(today.getDate() - dayOfWeek + 1);
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekStart.getDate() + 6);
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
    const monthEnd = new Date(today.getFullYear(), today.getMonth() + 1, 0);
    const yearStart = new Date(today.getFullYear(), 0, 1);
    const yearEnd = new Date(today.getFullYear(), 11, 31);
    return { today, weekStart, weekEnd, monthStart, monthEnd, yearStart, yearEnd };
}

function renderFallbackRevenueCards(todayBookings, weekBookings, monthBookings, yearBookings) {
    return `<div class="dashboard-grid">
        <div class="dash-card revenue"><div class="dash-card-title">Сьогодні</div><div class="dash-card-value">${formatPrice(calcRevenue(todayBookings))}</div><div class="dash-card-sub">${todayBookings.length} бронювань</div></div>
        <div class="dash-card revenue"><div class="dash-card-title">Тиждень</div><div class="dash-card-value">${formatPrice(calcRevenue(weekBookings))}</div><div class="dash-card-sub">${weekBookings.length} бронювань</div></div>
        <div class="dash-card revenue"><div class="dash-card-title">Місяць</div><div class="dash-card-value">${formatPrice(calcRevenue(monthBookings))}</div><div class="dash-card-sub">${monthBookings.length} бронювань</div></div>
        <div class="dash-card revenue"><div class="dash-card-title">Рік ${new Date().getFullYear()}</div><div class="dash-card-value">${formatPrice(calcRevenue(yearBookings))}</div><div class="dash-card-sub">${yearBookings.length} бронювань</div></div>
    </div>`;
}

// ==========================================
// ENHANCED DASHBOARD RENDERING (v9.0)
// ==========================================

function renderEnhancedDashboard() {
    const container = document.getElementById('dashboardContent');
    const { revenueData, programsData, loadData, forecastData, period, customFrom, customTo } = dashboardData;

    let html = '';

    // 1. Revenue metric cards (4 cards with growth indicators)
    html += renderEnhancedRevenueCards(revenueData);

    // 2. Period selector tabs
    html += renderDashPeriodTabs(period);

    // 3. Custom range picker (if custom)
    if (period === 'custom') {
        html += `<div class="dash-custom-range">
            <input type="date" id="dashCustomFrom" value="${customFrom || ''}">
            <span>—</span>
            <input type="date" id="dashCustomTo" value="${customTo || ''}">
            <button class="dash-tab active" onclick="loadDashboardCustomRange()">Показати</button>
        </div>`;
    }

    // Check if there's any data at all
    const hasBookingData = revenueData && revenueData.totals && revenueData.totals.count > 0;
    const hasDailyData = revenueData && revenueData.daily && revenueData.daily.length > 0;
    const hasProgramData = programsData && programsData.byCount && programsData.byCount.length > 0;
    const hasLoadData = loadData && loadData.byDayOfWeek && loadData.byDayOfWeek.length > 0;

    // 4. Daily revenue chart (CSS bars)
    if (hasDailyData) {
        html += renderDailyRevenueChart(revenueData.daily);
    }

    // 5. Top programs (toggle: by count / by revenue)
    if (hasProgramData) {
        html += renderEnhancedTopPrograms(programsData);
    }

    // 6. Category breakdown
    if (programsData && programsData.byCategory && programsData.byCategory.length > 0) {
        html += renderEnhancedCategoryBars(programsData.byCategory);
    }

    // 7. Day-of-week chart
    if (hasLoadData) {
        html += renderWeekdayChart(loadData.byDayOfWeek);
    }

    // 8. Time-of-day distribution
    if (loadData && loadData.byHour && loadData.byHour.length > 0) {
        html += renderHourlyChart(loadData.byHour);
    }

    // 9. Room utilization
    if (loadData && loadData.roomUtilization && loadData.roomUtilization.length > 0) {
        html += renderRoomUtilization(loadData.roomUtilization);
    }

    // 10. Animator workload
    if (loadData && loadData.animatorWorkload && loadData.animatorWorkload.length > 0) {
        html += renderAnimatorWorkload(loadData.animatorWorkload);
    }

    // 11. Forecast (v22.18)
    if (forecastData && forecastData.forecast && forecastData.forecast.length > 0) {
        html += renderForecastChart(forecastData);
    }

    // Show empty state if no charts/data
    if (!hasBookingData && !hasDailyData && !hasProgramData && !hasLoadData) {
        html += `<div class="dash-empty-state">
            <div style="text-align:center;padding:32px 16px;color:var(--gray-500);">
                <div style="font-size:48px;margin-bottom:12px;">📊</div>
                <div style="font-size:16px;font-weight:600;margin-bottom:8px;">Немає даних за обраний період</div>
                <div style="font-size:14px;">Створіть бронювання, щоб побачити статистику.</div>
                <div style="font-size:13px;margin-top:8px;">Спробуйте інший період або діапазон дат.</div>
            </div>
        </div>`;
    }

    container.innerHTML = html;
}

function renderEnhancedRevenueCards(data) {
    if (!data || !data.totals) return '';
    const t = data.totals;
    const c = data.comparison || {};

    const confirmedPct = t.count > 0 ? Math.round(t.confirmedCount / t.count * 100) : 0;

    function trendHtml(growth) {
        if (growth === undefined || growth === null || growth === 0) return '';
        const cls = growth > 0 ? 'dash-trend-up' : 'dash-trend-down';
        const arrow = growth > 0 ? '+' : '';
        return `<span class="dash-trend ${cls}">${arrow}${growth}%</span>`;
    }

    return `<div class="dashboard-grid">
        <div class="dash-card revenue">
            <div class="dash-card-title">Виручка</div>
            <div class="dash-card-value">${formatPrice(t.confirmedRevenue)}</div>
            <div class="dash-card-sub">${trendHtml(c.revenueGrowth)} vs мин. період</div>
        </div>
        <div class="dash-card revenue">
            <div class="dash-card-title">Бронювань</div>
            <div class="dash-card-value">${t.count}</div>
            <div class="dash-card-sub">${t.confirmedCount} підтв. / ${t.preliminaryCount} попер.</div>
        </div>
        <div class="dash-card revenue">
            <div class="dash-card-title">Середній чек</div>
            <div class="dash-card-value">${formatPrice(t.average)}</div>
            <div class="dash-card-sub">${trendHtml(c.averageGrowth)} vs мин. період</div>
        </div>
        <div class="dash-card revenue">
            <div class="dash-card-title">Підтверджено</div>
            <div class="dash-card-value">${confirmedPct}%</div>
            <div class="dash-card-sub">${t.confirmedCount} з ${t.count}</div>
        </div>
    </div>`;
}

function renderDashPeriodTabs(activePeriod) {
    const periods = [
        { key: 'day', label: 'Сьогодні' },
        { key: 'week', label: 'Тиждень' },
        { key: 'month', label: 'Місяць' },
        { key: 'quarter', label: 'Квартал' },
        { key: 'year', label: 'Рік' },
        { key: 'custom', label: 'Довільний' }
    ];
    return `<div class="dash-period-tabs">
        ${periods.map(p =>
            `<button class="dash-tab ${activePeriod === p.key ? 'active' : ''}" onclick="switchDashboardPeriod('${p.key}')">${p.label}</button>`
        ).join('')}
    </div>`;
}

function renderDailyRevenueChart(daily) {
    const maxRevenue = Math.max(...daily.map(d => d.revenue), 1);

    return `<div class="dashboard-section">
        <h4>Виручка по днях</h4>
        <div class="dash-daily-chart">
            ${daily.map(d => {
                const pct = Math.round(d.revenue / maxRevenue * 100);
                const dateShort = d.date.substring(5); // MM-DD
                return `<div class="dash-daily-bar" title="${d.date}: ${formatPrice(d.revenue)} (${d.count} бр.)">
                    <div class="dash-daily-fill" style="height:${Math.max(pct, 2)}%"></div>
                    <span class="dash-daily-label">${dateShort}</span>
                </div>`;
            }).join('')}
        </div>
    </div>`;
}

// State for programs toggle
let dashProgramsSort = 'count';

function renderEnhancedTopPrograms(data) {
    const items = dashProgramsSort === 'revenue' ? data.byRevenue : data.byCount;
    if (!items || items.length === 0) return '';

    return `<div class="dashboard-section">
        <h4>Топ програм</h4>
        <div class="dash-toggle-group">
            <button class="dash-toggle-btn ${dashProgramsSort === 'count' ? 'active' : ''}" onclick="toggleDashProgramsSort('count')">За кількістю</button>
            <button class="dash-toggle-btn ${dashProgramsSort === 'revenue' ? 'active' : ''}" onclick="toggleDashProgramsSort('revenue')">За виручкою</button>
        </div>
        <div class="dash-list">
            ${items.map((item, i) =>
                `<div class="dash-list-item">
                    <span class="dash-rank">${i + 1}</span>
                    <span class="dash-name">${escapeHtml(item.programName || '')}</span>
                    <span class="dash-count">${item.count}x</span>
                    <span class="dash-revenue">${formatPrice(item.revenue)}</span>
                </div>`
            ).join('')}
        </div>
    </div>`;
}

function toggleDashProgramsSort(sort) {
    dashProgramsSort = sort;
    renderEnhancedDashboard();
}

function renderEnhancedCategoryBars(categories) {
    return `<div class="dashboard-section">
        <h4>Категорії</h4>
        <div class="dash-bars">
            ${categories.map(cat => {
                return `<div class="dash-bar-row">
                    <span class="dash-bar-label">${escapeHtml(cat.categoryName)}</span>
                    <div class="dash-bar-track"><div class="dash-bar-fill" style="width:${cat.pct}%"></div></div>
                    <span class="dash-bar-value">${cat.count} (${cat.pct}%)</span>
                </div>`;
            }).join('')}
        </div>
    </div>`;
}

function renderWeekdayChart(byDayOfWeek) {
    const maxCount = Math.max(...byDayOfWeek.map(d => d.count), 1);
    const shortNames = { 1: 'Пн', 2: 'Вт', 3: 'Ср', 4: 'Чт', 5: 'Пт', 6: 'Сб', 7: 'Нд' };

    // Fill all 7 days even if some have no data
    const allDays = [];
    for (let i = 1; i <= 7; i++) {
        const found = byDayOfWeek.find(d => d.day === i);
        allDays.push({
            day: i,
            name: shortNames[i],
            count: found ? found.count : 0,
            revenue: found ? found.revenue : 0
        });
    }

    return `<div class="dashboard-section">
        <h4>По днях тижня</h4>
        <div class="dash-weekday-chart">
            ${allDays.map(d => {
                const pct = Math.round(d.count / maxCount * 100);
                return `<div class="dash-weekday-bar" title="${d.name}: ${d.count} бронювань, ${formatPrice(d.revenue)}">
                    <span class="dash-weekday-count">${d.count}</span>
                    <div class="dash-weekday-fill" style="height:${Math.max(pct, 3)}%"></div>
                    <span class="dash-weekday-label">${d.name}</span>
                </div>`;
            }).join('')}
        </div>
    </div>`;
}

function renderHourlyChart(byHour) {
    const maxCount = Math.max(...byHour.map(h => h.count), 1);

    return `<div class="dashboard-section">
        <h4>По годинах</h4>
        <div class="dash-bars">
            ${byHour.map(h => {
                const pct = Math.round(h.count / maxCount * 100);
                const label = `${String(h.hour).padStart(2, '0')}:00`;
                return `<div class="dash-bar-row">
                    <span class="dash-bar-label">${label}</span>
                    <div class="dash-bar-track"><div class="dash-bar-fill" style="width:${pct}%"></div></div>
                    <span class="dash-bar-value">${h.count}</span>
                </div>`;
            }).join('')}
        </div>
    </div>`;
}

function renderRoomUtilization(rooms) {
    return `<div class="dashboard-section">
        <h4>Завантаженість кімнат</h4>
        <div class="dash-bars">
            ${rooms.map(r => {
                const pct = Math.min(r.utilizationPct, 100);
                return `<div class="dash-bar-row">
                    <span class="dash-bar-label">${escapeHtml(r.room)}</span>
                    <div class="dash-bar-track"><div class="dash-bar-fill" style="width:${pct}%"></div></div>
                    <span class="dash-bar-value">${r.bookingCount} бр. (${r.utilizationPct}%)</span>
                </div>`;
            }).join('')}
        </div>
    </div>`;
}

function renderAnimatorWorkload(animators) {
    const maxBookings = Math.max(...animators.map(a => a.bookingCount), 1);

    return `<div class="dashboard-section">
        <h4>Навантаження аніматорів</h4>
        <div class="dash-bars">
            ${animators.map(a => {
                const pct = Math.round(a.bookingCount / maxBookings * 100);
                const hours = Math.round(a.totalMinutes / 60 * 10) / 10;
                return `<div class="dash-bar-row">
                    <span class="dash-bar-label">${escapeHtml(a.animatorName)}</span>
                    <div class="dash-bar-track"><div class="dash-bar-fill" style="width:${pct}%"></div></div>
                    <span class="dash-bar-value">${a.bookingCount} бр. (${hours}г)</span>
                </div>`;
            }).join('')}
        </div>
    </div>`;
}

// v22.18: Forecast chart
function renderForecastChart(data) {
    const { forecast, peakDays, peakHours, trendDirection, trendSlope } = data;
    const maxPredicted = Math.max(...forecast.map(f => f.predicted), 1);

    const trendIcon = trendDirection === 'growing' ? '📈' : trendDirection === 'declining' ? '📉' : '➡️';
    const trendText = trendDirection === 'growing' ? 'Зростання' : trendDirection === 'declining' ? 'Спад' : 'Стабільно';

    let html = `<div class="dashboard-section">
        <h4>🔮 Прогноз завантаженості (14 днів)</h4>
        <div style="display:flex;gap:12px;margin-bottom:12px;flex-wrap:wrap;">
            <div class="dash-card" style="flex:1;min-width:120px;">
                <div class="dash-card-title">Тренд</div>
                <div class="dash-card-value" style="font-size:18px;">${trendIcon} ${trendText}</div>
                <div class="dash-card-sub">${trendSlope > 0 ? '+' : ''}${trendSlope} бр/тижд</div>
            </div>`;

    if (peakDays && peakDays.length > 0) {
        html += `<div class="dash-card" style="flex:1;min-width:120px;">
            <div class="dash-card-title">Пікові дні</div>
            <div class="dash-card-value" style="font-size:14px;">${peakDays.map(d => d.dayName).join(', ')}</div>
            <div class="dash-card-sub">~${peakDays[0].avg} бр/день</div>
        </div>`;
    }

    if (peakHours && peakHours.length > 0) {
        html += `<div class="dash-card" style="flex:1;min-width:120px;">
            <div class="dash-card-title">Пікові години</div>
            <div class="dash-card-value" style="font-size:14px;">${peakHours.slice(0, 3).map(h => h.hour + ':00').join(', ')}</div>
            <div class="dash-card-sub">найбільше бронювань</div>
        </div>`;
    }

    html += `</div>
        <div class="dash-bars">
            ${forecast.map(f => {
                const pct = Math.round(f.predicted / maxPredicted * 100);
                const dateShort = f.date.slice(5); // MM-DD
                const isWeekend = f.dayName === 'Сб' || f.dayName === 'Нд';
                const barColor = isWeekend ? 'var(--primary)' : 'var(--success)';
                return `<div class="dash-bar-row">
                    <span class="dash-bar-label" style="${isWeekend ? 'font-weight:700' : ''}">${f.dayName} ${dateShort}</span>
                    <div class="dash-bar-track"><div class="dash-bar-fill" style="width:${pct}%;background:${barColor}"></div></div>
                    <span class="dash-bar-value">${f.predicted} бр.</span>
                </div>`;
            }).join('')}
        </div>
    </div>`;

    return html;
}

function switchDashboardPeriod(period) {
    dashboardPeriod = period;
    if (period === 'custom') {
        // Just re-render to show the date pickers
        renderEnhancedDashboard();
    } else {
        loadDashboardData(period);
    }
}

async function loadDashboardCustomRange() {
    const from = document.getElementById('dashCustomFrom')?.value;
    const to = document.getElementById('dashCustomTo')?.value;
    if (!from || !to) {
        showNotification('Оберіть обидві дати', 'error');
        return;
    }
    dashboardPeriod = 'custom';
    await loadDashboardData('custom', from, to);
}

// ==========================================
// АФІША (F1-F5: MVP poster/events)
// ==========================================

async function apiGetAfisha() {
    try {
        const response = await fetch(`${API_BASE}/afisha`, { headers: getAuthHeaders(false) });
        if (handleAuthError(response)) return [];
        return await response.json();
    } catch (err) {
        console.error('Afisha fetch error:', err);
        return [];
    }
}

// Throws when the day could not be loaded, so callers can tell a failure from "no events".
async function apiGetAfishaByDate(date) {
    const response = await fetch(`${API_BASE}/afisha/${date}`, { headers: getAuthHeaders(false) });
    if (handleAuthError(response)) return [];
    if (!response.ok) throw new Error(`Afisha API ${response.status}`);
    const events = await response.json();
    if (!Array.isArray(events)) throw new Error('Afisha API returned no list');
    return events;
}

async function apiCreateAfisha(data) {
    try {
        const response = await fetch(`${API_BASE}/afisha`, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify(data)
        });
        if (handleAuthError(response)) return null;
        return await response.json();
    } catch (err) {
        console.error('Afisha create error:', err);
        return null;
    }
}

async function apiDeleteAfisha(id) {
    try {
        const response = await fetch(`${API_BASE}/afisha/${id}`, {
            method: 'DELETE',
            headers: getAuthHeaders()
        });
        if (handleAuthError(response)) return null;
        return await response.json();
    } catch (err) {
        console.error('Afisha delete error:', err);
        return null;
    }
}

// v5.19: Update afisha item
async function apiUpdateAfisha(id, data) {
    try {
        const response = await fetch(`${API_BASE}/afisha/${id}`, {
            method: 'PUT',
            headers: getAuthHeaders(),
            body: JSON.stringify(data)
        });
        if (handleAuthError(response)) return null;
        return await response.json();
    } catch (err) {
        console.error('Afisha update error:', err);
        return null;
    }
}

// v5.19: Shift afisha item by ±N minutes
async function shiftAfishaItem(id, deltaMinutes) {
    const items = await apiGetAfisha();
    const item = items.find(i => i.id === id);
    if (!item) return;

    const currentMin = timeToMinutes(item.time);
    const newMin = currentMin + deltaMinutes;
    if (newMin < 0 || newMin > 23 * 60 + 45) return;
    const newTime = minutesToTime(newMin);

    const result = await apiUpdateAfisha(id, {
        date: item.date, time: newTime, title: item.title, duration: item.duration, type: item.type
    });
    if (result && result.success) {
        await renderAfishaList();
        if (formatDate(AppState.selectedDate) === item.date) {
            window.invalidateTimelineDateCache?.(item.date, { lines: false });
            await renderTimeline();
        }
    }
}

// v8.0: Edit afisha item — proper modal instead of prompt()
async function editAfishaItem(id) {
    const items = await apiGetAfisha();
    const item = items.find(i => i.id === id);
    if (!item) return;

    const isBirthday = item.type === 'birthday';
    const hasGreetingSlot = Boolean(item.birthday_slots?.length);
    const modal = document.getElementById('afishaEditModal');
    const titleEl = document.getElementById('afishaEditTitle');
    titleEl.textContent = isBirthday ? "🎂 Редагувати іменинника" : "✏️ Редагувати подію";

    document.getElementById('afishaEditId').value = id;
    document.getElementById('afishaEditType').value = item.type;
    document.getElementById('afishaEditName').value = item.title;
    document.getElementById('afishaEditDate').value = item.date;
    document.getElementById('afishaEditTime').value = item.time;
    document.getElementById('afishaEditTime').disabled = hasGreetingSlot;
    document.getElementById('afishaEditBirthdayHint').hidden = !hasGreetingSlot;
    document.getElementById('afishaEditBirthdayHint').textContent = isBirthday
        ? 'Час двох вітань змінюється окремо на таймлайні.'
        : 'Час цього вітання змінюється на таймлайні: вручну або автоматично.';
    document.getElementById('afishaEditDuration').value = item.duration || 60;
    document.getElementById('afishaEditDescription').value = item.description || '';

    // Hide duration for birthday
    const durGroup = document.getElementById('afishaEditDurationGroup');
    if (durGroup) durGroup.style.display = isBirthday || hasGreetingSlot ? 'none' : '';

    modal.classList.remove('hidden');
    document.getElementById('afishaEditName')?.focus();
}

// v8.0: Handle afisha edit form submit
async function handleAfishaEditSubmit(e) {
    e.preventDefault();
    const id = document.getElementById('afishaEditId')?.value;
    const type = document.getElementById('afishaEditType')?.value;
    const title = document.getElementById('afishaEditName')?.value.trim();
    const date = document.getElementById('afishaEditDate')?.value;
    const time = document.getElementById('afishaEditTime')?.value;
    const duration = type === 'birthday' || type === 'greeting' ? 15 : (parseInt(document.getElementById('afishaEditDuration')?.value) || 60);
    const description = document.getElementById('afishaEditDescription')?.value.trim() || '';

    if (!title || !date || !time) {
        showNotification('Заповніть всі поля', 'error');
        return;
    }

    // Get old date for cache invalidation
    const items = await apiGetAfisha();
    const oldItem = items.find(i => String(i.id) === String(id));
    const oldDate = oldItem ? oldItem.date : null;

    const result = await apiUpdateAfisha(id, { date, time, title, duration, type, description });
    if (result && result.success) {
        document.getElementById('afishaEditModal')?.classList.add('hidden');
        showNotification('Подію оновлено', 'success');
        await renderAfishaList();
        if (formatDate(AppState.selectedDate) === oldDate || formatDate(AppState.selectedDate) === date) {
            if (oldDate) window.invalidateTimelineDateCache?.(oldDate, { lines: false });
            window.invalidateTimelineDateCache?.(date, { lines: false });
            await renderTimeline();
        }
    }
}

async function renderAfishaList() {
    const container = document.getElementById('afishaList');
    if (!container) return;
    container.innerHTML = '<div class="loading-spinner">Завантаження...</div>';
    const items = await apiGetAfisha();
    if (items.length === 0) {
        container.innerHTML = '<p class="no-data">Немає подій. Додайте першу!</p>';
        return;
    }
    const typeIcons = { event: '🎪', birthday: '🎂', greeting: '🎉', regular: '🔄' };
    container.innerHTML = items.map(item => {
        const icon = typeIcons[item.type] || '🎪';
        const durationText = item.type === 'birthday' ? ' (по 15 хв)' : ` (${item.duration} хв)`;
        const descText = item.description ? `<span class="afisha-desc">${escapeHtml(item.description)}</span>` : '';
        return `
        <div class="afisha-item" data-id="${item.id}" data-type="${item.type || 'event'}">
            <div class="afisha-item-info">
                <strong>${icon} ${escapeHtml(item.title)}</strong>
                <span class="afisha-date">${escapeHtml(item.date)} ${item.birthday_slots?.length
                    ? (item.birthday_slots || []).map(slot => `${escapeHtml(slot.time)} · ${slot.mode === 'manual' ? 'Вручну' : 'Авто'}`).join(' / ') || '14:00 / 18:00'
                    : escapeHtml(item.time)}${durationText}</span>
                ${descText}
            </div>
            <div class="afisha-item-actions">
                <button class="btn-shift btn-sm" onclick="generateTasksForAfisha(${item.id})" title="Створити задачі">📝</button>
                ${item.birthday_slots?.length ? `<a class="btn-shift btn-sm" href="/?timelineView=animators&amp;date=${encodeURIComponent(item.date)}" title="Змінити час вітань на таймлайні">Таймлайн</a>` : `
                <button class="btn-shift btn-sm" onclick="shiftAfishaItem(${item.id}, -60)" title="−1 год">⏪</button>
                <button class="btn-shift btn-sm" onclick="shiftAfishaItem(${item.id}, -15)" title="−15 хв">◀</button>
                <button class="btn-shift btn-sm" onclick="shiftAfishaItem(${item.id}, +15)" title="+15 хв">▶</button>
                <button class="btn-shift btn-sm" onclick="shiftAfishaItem(${item.id}, +60)" title="+1 год">⏩</button>`}
                <button class="btn-edit btn-sm" onclick="editAfishaItem(${item.id})" title="Редагувати">✏️</button>
                <button class="btn-danger btn-sm" onclick="deleteAfishaItem(${item.id})" title="Видалити">✕</button>
            </div>
        </div>`;
    }).join('');
}

async function addAfishaItem() {
    const typeSelect = document.getElementById('afishaType');
    const dateInput = document.getElementById('afishaDate');
    const timeInput = document.getElementById('afishaTime');
    const titleInput = document.getElementById('afishaTitle');
    const durationInput = document.getElementById('afishaDuration');
    if (!dateInput || !timeInput || !titleInput) return;

    const type = typeSelect?.value || 'event';
    const date = dateInput.value;
    const time = timeInput.value;
    const title = titleInput.value.trim();
    const duration = type === 'birthday' || type === 'greeting' ? 15 : (parseInt(durationInput?.value) || 60);
    const descriptionInput = document.getElementById('afishaDescription');
    const description = descriptionInput?.value.trim() || '';

    if (!date || !time || !title) {
        showNotification('Заповніть дату, час та назву', 'error');
        return;
    }

    // F4: Basic time conflict check (skip for birthdays — they don't block timeline)
    if (type !== 'birthday' && type !== 'greeting') {
        const existingBookings = await getBookingsForDate(new Date(date));
        const newStart = timeToMinutes(time);
        const newEnd = newStart + duration;
        const conflict = existingBookings.find(b => {
            const bStart = timeToMinutes(b.time);
            const bEnd = bStart + b.duration;
            return (newStart < bEnd && newEnd > bStart);
        });
        if (conflict) {
            const proceed = await customConfirm(
                `Конфлікт з "${conflict.label || conflict.programCode}" о ${conflict.time}. Додати все одно?`,
                'Конфлікт часу'
            );
            if (!proceed) return;
        }
    }

    const result = await apiCreateAfisha({ date, time, title, duration, type, description });
    if (result && result.success) {
        titleInput.value = '';
        if (descriptionInput) descriptionInput.value = '';
        showNotification(type === 'birthday' ? 'Іменинника додано!' : 'Подію додано до афіші!', 'success');
        await renderAfishaList();
        // Refresh timeline if viewing same date
        if (formatDate(AppState.selectedDate) === date) {
            window.invalidateTimelineDateCache?.(date, { lines: false });
            await renderTimeline();
        }
    } else {
        showNotification('Помилка додавання', 'error');
    }
}

async function deleteAfishaItem(id) {
    const confirmed = await customConfirm('Видалити цю подію з афіші?', 'Видалення');
    if (!confirmed) return;
    const result = await apiDeleteAfisha(id);
    if (result && result.success) {
        const msg = result.deletedTasks > 0
            ? `Подію видалено (+ ${result.deletedTasks} задач)`
            : 'Подію видалено';
        showNotification(msg, 'success');
        await renderAfishaList();
        // v8.3: Refresh timeline to remove deleted block
        const currentDate = formatDate(AppState.selectedDate);
        window.invalidateTimelineDateCache?.(currentDate, { lines: false });
        await renderTimeline();
    }
}

// v7.6: Generate tasks for afisha event
async function generateTasksForAfisha(id) {
    try {
        const response = await fetch(`${API_BASE}/afisha/${id}/generate-tasks`, {
            method: 'POST',
            headers: getAuthHeaders()
        });
        if (handleAuthError(response)) return;
        const data = await response.json();
        if (data.success) {
            showNotification(`Створено ${data.count} завдань для події!`, 'success');
        } else if (response.status === 409) {
            showNotification(`Задачі вже створені (${data.existing} шт)`, 'info');
        } else {
            showNotification(data.error || 'Помилка', 'error');
        }
    } catch (err) {
        console.error('Generate tasks error:', err);
        showNotification('Помилка створення задач', 'error');
    }
}

// v5.10: Auto-positioning — find best free time slot for afisha event
async function autoPositionAfisha() {
    const dateInput = document.getElementById('afishaDate');
    const durationInput = document.getElementById('afishaDuration');
    if (!dateInput?.value) {
        showNotification('Спочатку оберіть дату', 'error');
        return;
    }

    const date = new Date(dateInput.value);
    const duration = parseInt(durationInput?.value) || 60;
    const dayOfWeek = date.getDay();
    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
    const startHour = isWeekend ? 10 : 12;
    const endHour = 20;

    // Get all bookings and afisha events for this date
    let bookings;
    let afishaEvents;
    try {
        [bookings, afishaEvents] = await Promise.all([
            getBookingsForDate(date),
            apiGetAfishaByDate(dateInput.value)
        ]);
    } catch (error) {
        console.warn('[Afisha] free slot lookup failed:', error);
        showNotification('Не вдалося завантажити зайнятий час цього дня. Вільний слот не підібрано.', 'error');
        return;
    }

    // Build occupied intervals (in minutes from midnight)
    const occupied = [];
    bookings.forEach(b => {
        const start = timeToMinutes(b.time);
        occupied.push({ start, end: start + b.duration });
    });
    afishaEvents.forEach(ev => {
        const start = timeToMinutes(ev.time);
        occupied.push({ start, end: start + (ev.duration || 60) });
    });

    // Find first free slot of `duration` minutes
    for (let min = startHour * 60; min + duration <= endHour * 60; min += 15) {
        const slotEnd = min + duration;
        const conflict = occupied.some(o => min < o.end && slotEnd > o.start);
        if (!conflict) {
            const h = Math.floor(min / 60);
            const m = min % 60;
            const timeStr = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
            document.getElementById('afishaTime').value = timeStr;
            showNotification(`Вільний слот: ${timeStr}`, 'success');
            return;
        }
    }

    showNotification('Немає вільних слотів на цю дату', 'error');
}

// v8.0: Afisha export to text
async function exportAfishaBulk() {
    const items = await apiGetAfisha();
    if (items.length === 0) {
        showNotification('Немає подій для експорту', 'error');
        return;
    }
    const text = items.map(item => {
        const parts = [item.date, item.time, item.duration || 60, item.title];
        if (item.description) parts.push(item.description);
        return parts.join(';');
    }).join('\n');

    const textArea = document.getElementById('afishaImportText');
    if (textArea) textArea.value = text;
    showNotification(`Експортовано ${items.length} подій`, 'success');
}

// v5.10: Afisha bulk import from text (v8.0: +description support)
async function importAfishaBulk() {
    const textArea = document.getElementById('afishaImportText');
    if (!textArea) return;

    const text = textArea.value.trim();
    if (!text) {
        showNotification('Вставте дані для імпорту', 'error');
        return;
    }

    const lines = text.split('\n').filter(l => l.trim());
    let imported = 0;
    let errors = 0;

    for (const line of lines) {
        // Support formats:
        // 2026-02-14;12:00;60;Назва події;Опис (optional)
        // 2026-02-14 12:00 60 Назва події
        const parts = line.includes(';') ? line.split(';').map(s => s.trim()) : null;
        let date, time, duration, title, description;

        if (parts && parts.length >= 4) {
            [date, time, duration, title, ...rest] = parts;
            duration = parseInt(duration) || 60;
            description = rest.join(';').trim() || '';
        } else {
            // Space-separated: date time duration title...
            const match = line.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})\s+(\d+)\s+(.+)$/);
            if (!match) {
                errors++;
                continue;
            }
            [, date, time, duration, title] = match;
            duration = parseInt(duration) || 60;
            description = '';
        }

        if (!date || !time || !title) { errors++; continue; }

        const result = await apiCreateAfisha({ date, time, title, duration, description });
        if (result && result.success) {
            imported++;
        } else {
            errors++;
        }
    }

    textArea.value = '';
    showNotification(`Імпортовано: ${imported}, помилок: ${errors}`, imported > 0 ? 'success' : 'error');
    await renderAfishaList();
}

// ==========================================
// ПОВТОРЮВАНІ АФІШІ (v8.0)
// ==========================================

async function loadAfishaTemplates() {
    try {
        const response = await fetch(`${API_BASE}/afisha/templates/list`, { headers: getAuthHeaders(false) });
        if (handleAuthError(response)) return [];
        return await response.json();
    } catch (err) {
        console.error('Afisha templates error:', err);
        return [];
    }
}

async function renderAfishaTemplates() {
    const container = document.getElementById('afishaTplList');
    if (!container) return;
    const templates = await loadAfishaTemplates();
    if (templates.length === 0) {
        container.innerHTML = '<p style="font-size:12px;color:var(--gray-400)">Немає шаблонів</p>';
        return;
    }
    const patternLabels = { daily: 'Щодня', weekdays: 'Будні', weekends: 'Вихідні', weekly: 'Щотижня (Сб)', custom: 'Свої дні' };
    container.innerHTML = templates.map(tpl => {
        const active = tpl.is_active !== false;
        const desc = tpl.description ? ` — ${escapeHtml(tpl.description)}` : '';
        const range = (tpl.date_from || tpl.date_to) ? ` [${tpl.date_from || '...'} — ${tpl.date_to || '...'}]` : '';
        return `
        <div class="afisha-item" style="opacity:${active ? 1 : 0.5}">
            <div class="afisha-item-info">
                <strong>🔄 ${escapeHtml(tpl.title)} (${tpl.time}, ${tpl.duration}хв)</strong>
                <span class="afisha-date">${patternLabels[tpl.recurrence_pattern] || tpl.recurrence_pattern}${tpl.recurrence_days ? ' [' + tpl.recurrence_days + ']' : ''}${range}${desc}</span>
            </div>
            <div class="afisha-item-actions">
                <button class="btn-edit btn-sm" onclick="toggleAfishaTemplate(${tpl.id}, ${!active})" title="${active ? 'Вимкнути' : 'Увімкнути'}">${active ? '⏸' : '▶'}</button>
                <button class="btn-danger btn-sm" onclick="deleteAfishaTemplate(${tpl.id})" title="Видалити">✕</button>
            </div>
        </div>`;
    }).join('');
}

async function addAfishaTemplate() {
    const title = document.getElementById('afishaTplTitle')?.value.trim();
    const time = document.getElementById('afishaTplTime')?.value;
    const type = document.getElementById('afishaTplType')?.value || 'event';
    const duration = type === 'greeting' ? 15 : (parseInt(document.getElementById('afishaTplDuration')?.value) || 60);
    const pattern = document.getElementById('afishaTplPattern')?.value || 'weekly';
    const days = document.getElementById('afishaTplDays')?.value.trim() || null;
    const description = document.getElementById('afishaTplDesc')?.value.trim() || '';

    if (!title || !time) {
        showNotification('Введіть назву та час', 'error');
        return;
    }

    try {
        const response = await fetch(`${API_BASE}/afisha/templates`, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ title, time, duration, type, description, recurrence_pattern: pattern, recurrence_days: days })
        });
        const data = await response.json();
        if (data.success) {
            document.getElementById('afishaTplTitle').value = '';
            document.getElementById('afishaTplDesc').value = '';
            showNotification('Шаблон створено!', 'success');
            await renderAfishaTemplates();
        }
    } catch (err) {
        showNotification('Помилка створення шаблону', 'error');
    }
}

async function toggleAfishaTemplate(id, isActive) {
    try {
        const templates = await loadAfishaTemplates();
        const tpl = templates.find(t => t.id === id);
        if (!tpl) return;
        const response = await fetch(`${API_BASE}/afisha/templates/${id}`, {
            method: 'PUT',
            headers: getAuthHeaders(),
            body: JSON.stringify({ ...tpl, is_active: isActive })
        });
        const data = await response.json();
        if (data.success) await renderAfishaTemplates();
    } catch (err) {
        showNotification('Помилка', 'error');
    }
}

async function deleteAfishaTemplate(id) {
    const confirmed = await customConfirm('Видалити шаблон?', 'Видалення');
    if (!confirmed) return;
    try {
        const response = await fetch(`${API_BASE}/afisha/templates/${id}`, {
            method: 'DELETE',
            headers: getAuthHeaders()
        });
        const data = await response.json();
        if (data.success) {
            showNotification('Шаблон видалено', 'success');
            await renderAfishaTemplates();
        }
    } catch (err) {
        showNotification('Помилка', 'error');
    }
}

// ==========================================
// ЗАДАЧНИК (v7.5)
// ==========================================

async function apiGetTasks(filters = {}) {
    try {
        const params = new URLSearchParams();
        if (filters.status) params.set('status', filters.status);
        if (filters.date) params.set('date', filters.date);
        if (filters.assigned_to) params.set('assigned_to', filters.assigned_to);
        if (filters.afisha_id) params.set('afisha_id', filters.afisha_id);
        const qs = params.toString() ? `?${params.toString()}` : '';
        const response = await fetch(`${API_BASE}/tasks${qs}`, { headers: getAuthHeaders(false) });
        if (handleAuthError(response)) return [];
        return await response.json();
    } catch (err) {
        console.error('Tasks fetch error:', err);
        return [];
    }
}



async function apiUpdateTask(id, data) {
    try {
        const response = await fetch(`${API_BASE}/tasks/${id}`, {
            method: 'PUT',
            headers: getAuthHeaders(),
            body: JSON.stringify(data)
        });
        if (handleAuthError(response)) return null;
        return await response.json();
    } catch (err) {
        console.error('Task update error:', err);
        return null;
    }
}

async function apiChangeTaskStatus(id, status) {
    try {
        const response = await fetch(`${API_BASE}/tasks/${id}/status`, {
            method: 'PATCH',
            headers: getAuthHeaders(),
            body: JSON.stringify({ status })
        });
        if (handleAuthError(response)) return null;
        return await response.json();
    } catch (err) {
        console.error('Task status error:', err);
        return null;
    }
}

async function apiDeleteTask(id) {
    try {
        const response = await fetch(`${API_BASE}/tasks/${id}`, {
            method: 'DELETE',
            headers: getAuthHeaders()
        });
        if (handleAuthError(response)) return null;
        return await response.json();
    } catch (err) {
        console.error('Task delete error:', err);
        return null;
    }
}

async function renderTasksList() {
    const container = document.getElementById('tasksList');
    if (!container) return;
    container.innerHTML = '<div class="loading-spinner">Завантаження...</div>';

    const statusFilter = document.getElementById('tasksFilterStatus')?.value || '';
    const tasks = await apiGetTasks({ status: statusFilter || undefined });

    if (tasks.length === 0) {
        container.innerHTML = '<p class="no-data">Немає завдань. Додайте перше!</p>';
        return;
    }

    const statusIcons = { todo: '⬜', in_progress: '🔄', done: '✅' };
    const statusLabels = { todo: 'Зробити', in_progress: 'В роботі', done: 'Готово' };
    const priorityIcons = { high: '🔴', normal: '', low: '🔵' };
    const categoryIcons = { admin: '🏢', event: '🎪', purchase: '🛒', trampoline: '🤸', personal: '👤', improvement: '💡' };
    const nextStatus = { todo: 'in_progress', in_progress: 'done', done: 'todo' };

    container.innerHTML = tasks.map(task => {
        const icon = statusIcons[task.status] || '⬜';
        const pIcon = priorityIcons[task.priority] || '';
        const catIcon = categoryIcons[task.category] || '';
        const doneClass = task.status === 'done' ? ' task-done' : '';
        const dateStr = task.date ? `<span class="task-date">${escapeHtml(task.date)}</span>` : '';
        const assignee = task.assigned_to ? `<span class="task-assignee">👤 ${escapeHtml(task.assigned_to)}</span>` : '';
        const afishaBadge = task.afisha_id ? '<span class="task-afisha-badge" title="З афіші">🎭</span>' : '';
        const descLine = task.description ? `<div class="task-desc">${escapeHtml(task.description)}</div>` : '';
        const next = nextStatus[task.status] || 'todo';
        const nextLabel = statusLabels[next];
        return `
        <div class="task-item${doneClass}" data-id="${task.id}" data-status="${task.status}">
            <div class="task-item-left">
                <button class="task-status-btn" onclick="cycleTaskStatus(${task.id}, '${next}')" title="${nextLabel}">${icon}</button>
                <div class="task-item-info">
                    <strong>${pIcon} ${catIcon} ${afishaBadge} ${escapeHtml(task.title)}</strong>
                    ${descLine}
                    <div class="task-meta">${dateStr} ${assignee}</div>
                </div>
            </div>
            <div class="task-item-actions">
                <button class="btn-edit btn-sm" onclick="editTask(${task.id})" title="Редагувати">✏️</button>
                <button class="btn-danger btn-sm" onclick="deleteTask(${task.id})" title="Видалити">✕</button>
            </div>
        </div>`;
    }).join('');
}

async function addTask() {
    await openManualTaskComposer({
        title: document.getElementById('taskTitle')?.value.trim(),
        date: document.getElementById('taskDate')?.value || 'undated',
        priority: document.getElementById('taskPriority')?.value || 'normal',
        assignee: document.getElementById('taskAssignedTo')?.value.trim(),
        category: document.getElementById('taskCategory')?.value || 'admin'
    });
}

async function cycleTaskStatus(id, newStatus) {
    const result = await apiChangeTaskStatus(id, newStatus);
    if (result && result.success) {
        await renderTasksList();
    }
}

// v8.0: Edit task — open modal instead of prompt()
async function editTask(id) {
    const tasks = await apiGetTasks();
    const task = tasks.find(t => t.id === id);
    if (!task) return;

    document.getElementById('taskEditId').value = id;
    document.getElementById('taskEditTitle').value = task.title;
    document.getElementById('taskEditDescription').value = task.description || '';
    document.getElementById('taskEditDate').value = task.date || '';
    document.getElementById('taskEditPriority').value = task.priority || 'normal';
    document.getElementById('taskEditAssigned').value = task.assigned_to || '';
    document.getElementById('taskEditCategory').value = task.category || 'admin';
    document.getElementById('taskEditMode').value = window.TaskModePolicy.effectiveTaskMode(task);

    document.getElementById('taskEditModal')?.classList.remove('hidden');
    document.getElementById('taskEditTitle')?.focus();
}

// v8.0: Handle task edit form submit
async function handleTaskEditSubmit(e) {
    e.preventDefault();
    const id = document.getElementById('taskEditId')?.value;
    const title = document.getElementById('taskEditTitle')?.value.trim();
    const description = document.getElementById('taskEditDescription')?.value.trim();
    const date = document.getElementById('taskEditDate')?.value || null;
    const priority = document.getElementById('taskEditPriority')?.value || 'normal';
    const assigned_to = document.getElementById('taskEditAssigned')?.value.trim() || null;
    const category = document.getElementById('taskEditCategory')?.value || 'admin';

    if (!title) {
        showNotification('Введіть назву', 'error');
        return;
    }

    // Get current status to preserve it
    const tasks = await apiGetTasks();
    const task = tasks.find(t => String(t.id) === String(id));
    const status = task ? task.status : 'todo';

    const requestedMode = document.getElementById('taskEditMode')?.value;
    const task_mode = requestedMode !== window.TaskModePolicy.effectiveTaskMode(task || {}) ? requestedMode : undefined;
    const result = await apiUpdateTask(id, { title, description, date, status, priority, assigned_to, category, task_mode });
    if (result && result.success) {
        document.getElementById('taskEditModal')?.classList.add('hidden');
        showNotification('Завдання оновлено', 'success');
        await renderTasksList();
    }
}

async function deleteTask(id) {
    const confirmed = await customConfirm('Видалити це завдання?', 'Видалення');
    if (!confirmed) return;
    const result = await apiDeleteTask(id);
    if (result && result.success) {
        showNotification('Завдання видалено', 'success');
        await renderTasksList();
    }
}

// ==========================================
// v8.3: AUTOMATION RULES UI
// ==========================================

async function requestLegacyAutomationRules(path = '', { method = 'GET', payload } = {}) {
    const response = await apiFetchWithAuthRetry(`${API_BASE}/automation-rules` + path, {
        method,
        headers: getAuthHeaders(method !== 'GET'),
        ...(payload && { body: JSON.stringify(payload) })
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || (method === 'GET' ? !Array.isArray(data) : data?.success !== true)) {
        throw new Error(data?.error || 'Не вдалося виконати запит до правил');
    }
    return data;
}

async function renderAutomationRules() {
    const container = document.getElementById('automationRulesList');
    if (!container) return;
    try {
        const rules = await requestLegacyAutomationRules();
        if (!rules || rules.length === 0) {
            container.innerHTML = '<p class="no-data">Немає правил автоматизації.</p>';
            return;
        }
        const triggerLabels = { booking_create: 'При створенні', booking_confirm: 'При підтвердженні' };
        container.innerHTML = rules.map(rule => {
            const cond = rule.trigger_condition || {};
            const products = (cond.product_ids || []).join(', ');
            const actions = (rule.actions || []);
            const taskCount = actions.filter(a => a.type === 'create_task').length;
            const tgCount = actions.filter(a => a.type === 'telegram_group').length;
            const ctrCount = actions.filter(a => a.type === 'notify_contractor').length;
            const activeClass = rule.is_active ? '' : ' rule-inactive';
            return `
            <div class="automation-rule${activeClass}" data-id="${rule.id}">
                <div class="automation-rule-header">
                    <div class="automation-rule-info">
                        <strong>${escapeHtml(rule.name)}</strong>
                        <span class="automation-rule-meta">
                            ${escapeHtml(triggerLabels[rule.trigger_type] || rule.trigger_type)}
                            ${products ? ` · Продукти: ${escapeHtml(products)}` : ''}
                            ${rule.days_before ? ` · За ${rule.days_before} дн.` : ''}
                        </span>
                        <span class="automation-rule-actions-info">
                            ${taskCount > 0 ? `📝 ${taskCount} задач` : ''}
                            ${tgCount > 0 ? ` 📲 ${tgCount} повід.` : ''}
                            ${ctrCount > 0 ? ` 🤝 ${ctrCount} підр.` : ''}
                        </span>
                    </div>
                    <div class="automation-rule-controls">
                        <label class="toggle-switch toggle-sm">
                            <input type="checkbox" aria-label="Активність правила ${escapeHtml(rule.name)}" ${rule.is_active ? 'checked' : ''} onchange="toggleAutomationRule(${rule.id}, this)">
                            <span class="toggle-slider"></span>
                        </label>
                        <button type="button" class="btn-danger btn-sm" aria-label="Видалити правило ${escapeHtml(rule.name)}" onclick="deleteAutomationRule(${rule.id}, this)">✕</button>
                    </div>
                </div>
            </div>`;
        }).join('');
    } catch (err) {
        container.innerHTML = '<p class="no-data">Помилка завантаження правил</p>';
    }
}

async function toggleAutomationRule(id, checkbox) {
    const requested = checkbox.checked;
    let persisted = !requested;
    let failure;
    checkbox.disabled = true;
    try {
        const rules = await requestLegacyAutomationRules();
        const rule = rules.find(item => item.id === id);
        if (!rule) throw new Error('Правило більше не існує');
        persisted = rule.is_active;
        const updated = await requestLegacyAutomationRules('/' + id, {
            method: 'PUT',
            payload: { ...rule, is_active: requested }
        });
        persisted = updated.rule.is_active;
    } catch (error) {
        failure = error;
        // A lost response can follow a successful commit. Reconcile when the state is readable.
        const rules = await requestLegacyAutomationRules().catch(() => null);
        const current = rules?.find(item => item.id === id);
        if (current) persisted = current.is_active;
        else if (rules) checkbox.closest('.automation-rule')?.remove();
    } finally {
        checkbox.checked = persisted;
        checkbox.closest('.automation-rule')?.classList.toggle('rule-inactive', !persisted);
        checkbox.disabled = false;
    }
    if (failure) showNotification(failure.message, 'error');
    else showNotification(persisted ? 'Правило увімкнено' : 'Правило вимкнено', 'success');
}

async function deleteAutomationRule(id, button) {
    const confirmed = await customConfirm('Видалити це правило автоматизації?', 'Видалення');
    if (!confirmed) return;
    button.disabled = true;
    try {
        await requestLegacyAutomationRules('/' + id, { method: 'DELETE' });
        showNotification('Правило видалено', 'success');
        await renderAutomationRules();
    } catch (error) {
        showNotification(error.message, 'error');
    } finally {
        button.disabled = false;
    }
}

function showAddAutomationRule() {
    const modal = document.getElementById('automationRuleModal');
    if (!modal) return;
    document.getElementById('automationRuleForm')?.reset();
    document.getElementById('arDaysBefore').value = '3';
    document.getElementById('arTaskTitle').value = '📋 Підготовка до {programName} на {date}';
    document.getElementById('arContractorTemplate').value = '🔔 <b>Нове замовлення</b>\n\n📅 {date} о {time}\n🏠 {room}\n👶 Дітей: {kidsCount}';
    const wrap = document.getElementById('arContractorSelectWrap');
    if (wrap) wrap.classList.add('hidden');
    populateContractorSelect();
    window.UnsafeDismissGuard?.remember(modal);
    openModal(modal, document.getElementById('addAutomationRuleBtn'), { initialFocus: '#arName' });
    modal.querySelector('#arName').focus();
}

async function handleAutomationRuleSubmit(e) {
    e.preventDefault();
    const name = document.getElementById('arName')?.value.trim();
    const productIds = document.getElementById('arProductIds')?.value.trim();
    const triggerType = document.getElementById('arTriggerType')?.value;
    const daysBefore = parseInt(document.getElementById('arDaysBefore')?.value) || 0;
    const taskTitle = document.getElementById('arTaskTitle')?.value.trim();
    const bookingOperation = document.getElementById('arBookingOperation')?.value;
    const sendTelegram = document.getElementById('arSendTelegram')?.checked;
    const notifyContractor = document.getElementById('arNotifyContractor')?.checked;
    const contractorId = document.getElementById('arContractorId')?.value;
    const contractorTemplate = document.getElementById('arContractorTemplate')?.value.trim();

    if (!name || !productIds || !taskTitle) {
        showNotification('Заповніть всі поля', 'error');
        return;
    }

    if (notifyContractor && !contractorId) {
        showNotification('Оберіть підрядника', 'error');
        return;
    }

    const actions = [
        { type: 'create_task', title: taskTitle, priority: 'high', category: 'purchase', ...(bookingOperation && { bookingOperation }) }
    ];

    if (sendTelegram) {
        actions.push({
            type: 'telegram_group',
            ...(bookingOperation && { bookingOperation }),
            template: `📋 <b>${escapeHtml(name)}</b>\n\n📅 Дата: {date} о {time}\n🏠 Кімната: {room}\n\n${escapeHtml(taskTitle)}`
        });
    }

    if (notifyContractor && contractorId) {
        const defaultTemplate = `🔔 <b>Нове замовлення — ${escapeHtml(name)}</b>\n\n📅 Дата: {date} о {time}\n🏠 Кімната: {room}\n👶 Дітей: {kidsCount}\n📝 {notes}`;
        actions.push({
            type: 'notify_contractor',
            contractor_id: parseInt(contractorId),
            template: contractorTemplate || defaultTemplate
        });
    }

    const submitter = e.submitter || e.currentTarget.querySelector('button[type="submit"]');
    const modal = document.getElementById('automationRuleModal');
    if (submitter?.disabled) return;
    if (submitter) submitter.disabled = true;
    try {
        await requestLegacyAutomationRules('', {
            method: 'POST',
            payload: {
                name,
                trigger_type: triggerType,
                trigger_condition: { product_ids: productIds.split(',').map(value => value.trim()).filter(Boolean) },
                actions,
                days_before: daysBefore
            }
        });
        window.UnsafeDismissGuard?.markClean(modal);
        closeModal(modal);
        showNotification('Правило створено!', 'success');
        await renderAutomationRules();
    } catch (error) {
        showNotification(error.message, 'error');
    } finally {
        if (submitter) submitter.disabled = false;
    }
}

// ==========================================
// v12.6: CONTRACTORS UI
// ==========================================

let cachedContractors = [];

async function loadContractors() {
    try {
        const response = await fetch(`${API_BASE}/contractors`, { headers: getAuthHeaders(false) });
        if (handleAuthError(response)) return [];
        // 403 / legacy-surface answers are objects, not lists: report them as a load failure.
        const data = response.ok ? await response.json() : null;
        const list = Array.isArray(data) ? data : (Array.isArray(data?.contractors) ? data.contractors : null);
        cachedContractors = list || [];
        return list;
    } catch (err) {
        cachedContractors = [];
        return null;
    }
}

async function renderContractors() {
    const container = document.getElementById('contractorsList');
    if (!container) return;
    const contractors = await loadContractors();
    if (contractors === null) {
        container.innerHTML = '<p class="no-data" role="status">Не вдалося завантажити підрядників. Оновіть сторінку.</p>';
        return;
    }
    if (contractors.length === 0) {
        container.innerHTML = '<p class="no-data">Немає підрядників.</p>';
        return;
    }
    container.innerHTML = contractors.map(c => {
        const specs = (c.specialty || []).join(', ') || '—';
        const telegramWork = Boolean(window.TELEGRAM_WORK_ENABLED);
        const connected = !telegramWork ? '' : c.telegram_chat_id ? '🟢 ' : '🔴 ';
        const tgInfo = c.telegram_username ? `@${_escS(c.telegram_username)}` : (c.telegram_chat_id ? `ID: ${c.telegram_chat_id}` : 'не підключено');
        const activeClass = c.is_active ? '' : ' rule-inactive';
        return `
        <div class="automation-rule${activeClass}" data-id="${c.id}">
            <div class="automation-rule-header">
                <div class="automation-rule-info">
                    <strong>${connected}${escapeHtml(c.name)}</strong>
                    <span class="automation-rule-meta">
                        ${escapeHtml(specs)}${telegramWork ? ` · ${tgInfo}` : ''}
                        ${c.phone ? ' · ' + escapeHtml(c.phone) : ''}
                    </span>
                    ${c.notes ? `<span class="automation-rule-actions-info">${escapeHtml(c.notes)}</span>` : ''}
                </div>
                <div class="automation-rule-controls">
                    <button class="btn-submit btn-sm btn-blue" data-telegram-work-only onclick="testContractorMessage(${c.id})" title="Тест">📲</button>
                    <button class="btn-submit btn-sm" onclick="showEditContractor(${c.id})" title="Редагувати">✏️</button>
                    <button class="btn-submit btn-sm" data-telegram-work-only onclick="copyContractorInvite(${c.id})" title="Invite посилання">🔗</button>
                    <button class="btn-danger btn-sm" onclick="deleteContractor(${c.id})">✕</button>
                </div>
            </div>
        </div>`;
    }).join('');
}

function resetContractorSaveState() {
    const form = document.getElementById('contractorForm');
    if (form?.getAttribute('aria-busy') === 'true') return false;
    form?.querySelector('.save-verification')?.remove();
    form?.querySelector('.contractor-save-error')?.remove();
    const button = form?.querySelector('[type=submit]');
    if (button) {
        button.style.opacity = '';
        button.disabled = false;
    }
    return true;
}

function showAddContractor() {
    if (!resetContractorSaveState()) return;
    const modal = document.getElementById('contractorModal');
    if (!modal) return;
    document.getElementById('contractorForm')?.reset();
    document.getElementById('contractorEditId').value = '';
    document.getElementById('contractorModalTitle').textContent = '🤝 Новий підрядник';
    modal.classList.remove('hidden');
    document.getElementById('contractorName')?.focus();
}

async function showEditContractor(id) {
    if (!resetContractorSaveState()) return;
    const c = cachedContractors.find(x => x.id === id);
    if (!c) return;
    const modal = document.getElementById('contractorModal');
    if (!modal) return;
    document.getElementById('contractorEditId').value = id;
    document.getElementById('contractorModalTitle').textContent = '✏️ Редагувати підрядника';
    document.getElementById('contractorName').value = c.name || '';
    document.getElementById('contractorSpecialty').value = (c.specialty || []).join(', ');
    document.getElementById('contractorTelegramId').value = c.telegram_chat_id || '';
    document.getElementById('contractorTelegramUser').value = c.telegram_username || '';
    document.getElementById('contractorPhone').value = c.phone || '';
    document.getElementById('contractorNotes').value = c.notes || '';
    modal.classList.remove('hidden');
    if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.remember(modal);
}

async function handleContractorSubmit(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const button = form.querySelector('[type=submit]');
    if (button.disabled || form.getAttribute('aria-busy') === 'true') return;
    const editId = document.getElementById('contractorEditId')?.value;
    const name = document.getElementById('contractorName')?.value.trim();
    const specialtyStr = document.getElementById('contractorSpecialty')?.value.trim();
    const telegramChatId = document.getElementById('contractorTelegramId')?.value.trim();
    const telegramUsername = document.getElementById('contractorTelegramUser')?.value.trim();
    const phone = document.getElementById('contractorPhone')?.value.trim();
    const notes = document.getElementById('contractorNotes')?.value.trim();

    if (!name) {
        showNotification("Вкажіть ім'я підрядника", 'error');
        return;
    }

    const specialty = specialtyStr ? specialtyStr.split(',').map(s => s.trim()).filter(Boolean) : [];
    const body = {
        name,
        specialty,
        telegram_chat_id: telegramChatId ? parseInt(telegramChatId) : null,
        telegram_username: telegramUsername.replace('@', '') || null,
        phone: phone || null,
        notes: notes || null,
        // Editing must not bring a card back from the archive.
        ...(editId ? {} : { is_active: true })
    };

    resetContractorSaveState();
    const controls = form.querySelectorAll('input:enabled, textarea:enabled, button:enabled');
    controls.forEach(el => { el.disabled = true; });
    form.setAttribute('aria-busy', 'true');
    let response, data;
    try {
        response = await fetch(API_BASE + '/contractors' + (editId ? '/' + editId : ''), {
            method: editId ? 'PUT' : 'POST', headers: getAuthHeaders(),
            body: JSON.stringify(body), signal: AbortSignal.timeout(15000)
        });
        data = await response.json().catch(() => null);
    } catch {
        // Check the result below before permitting a repeat.
    } finally {
        controls.forEach(el => { el.disabled = false; });
        form.removeAttribute('aria-busy');
    }
    if (response?.ok && data?.success === true) {
        document.getElementById('contractorModal')?.classList.add('hidden');
        showNotification(editId ? 'Підрядника оновлено!' : 'Підрядника додано!', 'success');
        renderContractors();
        populateContractorSelect();
        return;
    }
    const error = document.createElement('div');
    error.className = 'contractor-save-error';
    error.setAttribute('role', 'alert');
    error.tabIndex = -1;
    button.before(error);
    if (response?.status >= 400 && response.status < 500 && response.status !== 408) {
        error.textContent = data?.error || 'Не вдалося зберегти підрядника.';
        error.focus();
    } else {
        requireSaveVerification(button, error, '/index.html?open=settings');
    }
}

const pendingContractorDeletes = new Set();
async function deleteContractor(id) {
    if (pendingContractorDeletes.has(id)) return;
    pendingContractorDeletes.add(id);
    try {
        if (!await customConfirm('Видалити цього підрядника?', 'Видалення')) return;
        const response = await fetch(API_BASE + '/contractors/' + id, {
            method: 'DELETE', headers: getAuthHeaders(), signal: AbortSignal.timeout(15000)
        });
        const data = await response.json().catch(() => null);
        if (response.ok && data?.success === true) {
            showNotification('Підрядника видалено', 'success');
        } else if (response.status >= 400 && response.status < 500 && response.status !== 408) {
            showNotification(data?.error || 'Помилка видалення', 'error');
            return;
        } else {
            showNotification('Видалення не підтверджено. Перевірте список підрядників.', 'error');
        }
    } catch {
        showNotification('Видалення не підтверджено. Перевірте список підрядників.', 'error');
    } finally {
        pendingContractorDeletes.delete(id);
    }
    await renderContractors();
}

async function testContractorMessage(id) {
    try {
        const response = await fetch(`${API_BASE}/contractors/${id}/test-message`, {
            method: 'POST',
            headers: getAuthHeaders()
        });
        const data = await response.json();
        if (data.success) {
            showNotification('Тестове повідомлення надіслано!', 'success');
        } else {
            showNotification(data.error || 'Помилка відправки', 'error');
        }
    } catch (err) {
        showNotification('Помилка відправки', 'error');
    }
}

async function copyContractorInvite(id) {
    const c = cachedContractors.find(x => x.id === id);
    if (!c || !c.invite_token) {
        showNotification('Токен не знайдено', 'error');
        return;
    }
    // Try to fetch bot username for full link
    let botUsername = null;
    try {
        const res = await fetch(`${API_BASE}/settings/bot_username`, { headers: getAuthHeaders(false) });
        const data = await res.json();
        botUsername = data.value;
    } catch (e) { /* fallback */ }

    const link = botUsername
        ? `https://t.me/${botUsername}?start=${c.invite_token}`
        : `Invite token: ${c.invite_token}`;

    try {
        await navigator.clipboard.writeText(link);
        showNotification('Посилання скопійовано!', 'success');
    } catch (e) {
        await promptModal('Invite посилання:', { defaultValue: link });
    }
}

async function populateContractorSelect() {
    const select = document.getElementById('arContractorId');
    if (!select) return;
    if (cachedContractors.length === 0) await loadContractors();
    const activeContractors = cachedContractors.filter(c => c.is_active);
    select.innerHTML = '<option value="">Оберіть підрядника</option>' +
        activeContractors.map(c => `<option value="${c.id}">${escapeHtml(c.name)} (${(c.specialty || []).join(', ') || '—'})</option>`).join('');
}

function toggleContractorSelect() {
    const checked = document.getElementById('arNotifyContractor')?.checked;
    const wrap = document.getElementById('arContractorSelectWrap');
    if (wrap) wrap.classList.toggle('hidden', !checked);
    if (checked) populateContractorSelect();
}

// ==========================================
// v8.4: CERTIFICATES
// ==========================================
let certSearchTimeout = null;

function debounceCertSearch() {
    clearTimeout(certSearchTimeout);
    certSearchTimeout = setTimeout(loadCertificates, 400);
}

async function openCertificatesPanel() {
    window.location.href = '/certificates';
}

function closeCertificatesPanel() {
    const panel = document.getElementById('certificatesPanel');
    if (panel) panel.classList.add('hidden');
    document.body.classList.remove('panel-open');

    const backdrop = document.getElementById('panelBackdrop');
    if (backdrop) {
        backdrop.classList.add('hidden');
        backdrop.onclick = null;
    }
}

function certificateDisplayValueLabel(cert) {
    if (cert?.displayValue) return cert.displayValue;
    if (cert?.issueSource === 'batch') return 'Пакетний код без отримувача';
    return 'Отримувача не вказано';
}

async function loadCertificates() {
    const container = document.getElementById('certificatesList');
    if (!container) return;

    const status = document.getElementById('certFilterStatus')?.value || '';
    const search = document.getElementById('certFilterSearch')?.value.trim() || '';

    container.innerHTML = '<p class="empty-state">Завантаження...</p>';

    const result = await apiGetCertificates({ status, search, limit: 200 });
    if (result.success === false) {
        container.innerHTML = `<p class="empty-state" role="alert">${_escS(result.error || 'Не вдалося завантажити сертифікати')}</p>`;
        const stats = document.getElementById('certPanelStats');
        if (stats) stats.textContent = '';
        return;
    }
    if (!result.items || result.items.length === 0) {
        container.innerHTML = '<p class="empty-state">Сертифікатів не знайдено</p>';
        renderCertStats([]);
        return;
    }

    renderCertStats(result.items);

    container.innerHTML = result.items.map(cert => {
        const statusBadge = getCertStatusBadge(cert.status);
        const validDate = cert.validUntil ? new Date(cert.validUntil).toLocaleDateString('uk-UA') : '—';
        const issuedDate = cert.issuedAt ? new Date(cert.issuedAt).toLocaleDateString('uk-UA') : '—';
        return `<div class="cert-card cert-status-${cert.status}" onclick="showCertDetail(${cert.id})" data-cert-id="${cert.id}">
            <div class="cert-card-header">
                <span class="cert-code">${_escS(cert.certCode)}</span>
                ${statusBadge}
            </div>
            <div class="cert-card-body">
                <div class="cert-display-value">${escapeHtml(certificateDisplayValueLabel(cert))}</div>
                <div class="cert-type">${escapeHtml(cert.typeText)}</div>
            </div>
            <div class="cert-card-footer">
                <span>Видано: ${issuedDate}${cert.issuedByName ? ' · ' + escapeHtml(cert.issuedByName) : ''}</span>
                <span>До: ${validDate}</span>
            </div>
        </div>`;
    }).join('');
}

function renderCertStats(items) {
    const statsEl = document.getElementById('certPanelStats');
    if (!statsEl) return;

    const counts = { active: 0, used: 0, expired: 0 };
    items.forEach(c => { if (counts[c.status] !== undefined) counts[c.status]++; });

    statsEl.innerHTML = `
        <span class="cert-stat-chip active"><span class="cert-stat-num">${counts.active}</span> активних</span>
        <span class="cert-stat-chip used"><span class="cert-stat-num">${counts.used}</span> використаних</span>
        <span class="cert-stat-chip expired"><span class="cert-stat-num">${counts.expired}</span> прострочених</span>
    `;
}

function getCertStatusBadge(status) {
    const map = {
        active: '<span class="cert-badge cert-badge-active">🟢 Активний</span>',
        used: '<span class="cert-badge cert-badge-used">✅ Використаний</span>',
        expired: '<span class="cert-badge cert-badge-expired">⏰ Прострочений</span>',
        revoked: '<span class="cert-badge cert-badge-revoked">❌ Анульований</span>',
        blocked: '<span class="cert-badge cert-badge-blocked">🚫 Заблокований</span>'
    };
    return map[status] || `<span class="cert-badge">${status}</span>`;
}

function showCreateCertificateModal() {
    window.location.href = '/certificates/new';
}

function showBatchCertificateModal() {
    window.location.href = '/certificates/batch';
}

async function handleBatchCertSubmit(event) {
    event.preventDefault();
    const btn = document.getElementById('batchCertSubmitBtn');
    const qtyInput = document.querySelector('input[name="batchQty"]:checked');
    if (!qtyInput) return showNotification('Оберіть кількість', 'error');
    const quantity = parseInt(qtyInput.value);
    const eventName = (document.getElementById('batchCertEventName')?.value || '').trim();
    const typeText = 'на одноразовий вхід';
    const validUntil = document.getElementById('batchCertValidUntil')?.value || undefined;
    const season = document.getElementById('batchCertSeason')?.value || getCertCurrentSeason();

    btn.disabled = true;
    btn.textContent = `⏳ Генерація ${quantity} шт...`;

    const result = await apiBatchCreateCertificates({
        quantity,
        typeText,
        eventName: eventName || undefined,
        validUntil,
        season
    });
    if (!result.success) {
        showNotification(result.error || 'Помилка генерації', 'error');
        btn.disabled = false;
        btn.textContent = '📦 Згенерувати';
        return;
    }

    const codes = result.certificates.map(c => c.certCode);
    const codesDiv = document.getElementById('batchCertCodes');
    codesDiv.innerHTML = codes.map((code, i) => `<div style="padding:4px 0;border-bottom:1px solid rgba(0,0,0,0.06)">${i + 1}. <b>${code}</b></div>`).join('');
    document.getElementById('batchCertResult')?.classList.remove('hidden');
    btn.textContent = `✅ Згенеровано ${quantity} сертифікатів`;

    showNotification(`Згенеровано ${quantity} сертифікатів`, 'success');
    const modal = document.getElementById('batchCertModal');
    if (window.UnsafeDismissGuard && modal) window.UnsafeDismissGuard.markClean(modal);
    loadCertificates();
}

function copyBatchCodes() {
    const codesDiv = document.getElementById('batchCertCodes');
    const codes = Array.from(codesDiv.querySelectorAll('b')).map(b => b.textContent).join('\n');
    // v43.8.0: navigator.clipboard requires HTTPS — fallback to execCommand for iOS Safari on HTTP
    const fallbackCopy = () => {
        const ta = document.createElement('textarea');
        ta.value = codes;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        document.body.removeChild(ta);
        showNotification(ok ? 'Коди скопійовано' : 'Не вдалось скопіювати', ok ? 'success' : 'error');
    };
    if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(codes)
            .then(() => showNotification('Коди скопійовано', 'success'))
            .catch(fallbackCopy);
    } else {
        fallbackCopy();
    }
}

function onCertDisplayModeChange() {
    const mode = document.getElementById('certDisplayMode')?.value;
    const label = document.getElementById('certDisplayValueLabel');
    if (label) {
        label.textContent = mode === 'fio' ? 'ПІБ (прізвище та ім\'я)' : 'Номер або ідентифікатор';
    }
}

function getCertIdentityRequiredMessage(mode) {
    return mode === 'number'
        ? "Номер або ідентифікатор отримувача обов'язковий"
        : "ПІБ отримувача обов'язковий";
}

function onCertTypePresetChange() {
    const preset = document.getElementById('certTypePreset')?.value;
    const textInput = document.getElementById('certTypeText');
    if (preset === 'custom') {
        textInput.value = '';
        textInput.classList.remove('hidden');
        textInput.focus();
    } else {
        textInput.value = preset;
        textInput.classList.add('hidden');
    }
}

async function handleCertificateSubmit(event) {
    event.preventDefault();
    const form = event.currentTarget || document.getElementById('certificateForm');
    const submitBtn = event.submitter || form?.querySelector('button[type="submit"]');
    const originalText = submitBtn?.textContent || '';
    const displayMode = document.getElementById('certDisplayMode')?.value || 'fio';
    const displayValueInput = document.getElementById('certDisplayValue');
    const displayValue = displayValueInput?.value.trim() || '';
    if (!displayValue) {
        const message = getCertIdentityRequiredMessage(displayMode);
        showNotification(message, 'error');
        displayValueInput?.focus();
        return;
    }

    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Видаю...';
    }

    try {
        const typePreset = document.getElementById('certTypePreset')?.value || 'на одноразовий вхід';
        const data = {
            displayMode,
            displayValue,
            typeText: document.getElementById('certTypeText')?.value.trim() || (typePreset === 'custom' ? 'Інший тип' : typePreset),
            typeCode: typePreset === 'на одноразовий вхід' ? 'one_time_admission'
                : typePreset === 'абонемент' ? 'subscription' : 'verification_only',
            validUntil: document.getElementById('certValidUntil')?.value || undefined,
            notes: document.getElementById('certNotes')?.value.trim() || undefined,
            season: document.getElementById('certSeason')?.value || getCertCurrentSeason()
        };

        const result = await apiCreateCertificate(data);
        if (!result.success) {
            showNotification(result.error || 'Помилка видачі', 'error');
            return;
        }

        const modal = document.getElementById('certificateModal');
        if (window.UnsafeDismissGuard && modal) window.UnsafeDismissGuard.markClean(modal);
        closeCertificateModalById('certificateModal');
        loadCertificates();

        showNotification(`Сертифікат або абонемент ${result.certificate.certCode} видано!`, 'success');
        showCertDetail(result.certificate.id);

        // Preserve the existing desktop delivery path; no background send on mobile.
        if (window.TELEGRAM_WORK_ENABLED && !isCertificateTouchDevice()) {
            try { sendCertImageToTelegram(result.certificate); } catch(e) { console.warn('cert img:', e); }
        }
    } catch (err) {
        console.error('Certificate create failed:', err);
        showNotification('Помилка видачі сертифіката', 'error');
    } finally {
        const modalOpen = !document.getElementById('certificateModal')?.classList.contains('hidden');
        if (submitBtn && modalOpen) {
            submitBtn.disabled = false;
            submitBtn.textContent = originalText || 'Видати сертифікат або абонемент';
        }
    }
}

async function sendCertImageToTelegram(cert) {
    try {
        const canvas = await generateCertificateCanvas(cert);
        const dataUrl = canvas.toDataURL('image/png');
        const base64 = dataUrl.split(',')[1];
        await fetch(`${API_BASE}/certificates/${cert.id}/send-image`, {
            method: 'POST',
            headers: { ...getAuthHeaders(true) },
            body: JSON.stringify({ imageBase64: base64 })
        });
    } catch (err) {
        // Silent fail — Telegram image is optional
        console.warn('Cert image send failed:', err.message);
    }
}

async function showCertDetail(id, options = {}) {
    const modal = document.getElementById('certDetailModal');
    const content = document.getElementById('certDetailContent');
    const actions = document.getElementById('certDetailActions');
    if (!modal || !content) return;

    bindCertificateModalCloseHandlers();
    const preview = document.getElementById('certImagePreview');
    content.innerHTML = '<p class="empty-state">Завантаження...</p>';
    actions.innerHTML = '';
    const skipPreview = options.skipPreview === true;
    if (preview) {
        preview.innerHTML = '<div class="cert-preview-fallback">Готуємо превʼю сертифіката...</div>';
    }
    modal.classList.remove('hidden');

    try {
        const response = await fetch(`${API_BASE}/certificates/${id}`, { headers: getAuthHeaders(false) });
        if (!response.ok) throw new Error('Not found');
        const cert = await response.json();

        if (preview && !skipPreview) {
            window.CertificatePreview.renderInto(preview, cert, {
                apiBase: API_BASE, getAuthHeaders, canvasClassName: 'cert-detail-preview-canvas'
            });
        } else if (preview) {
            window.CertificatePreview.renderStaticPreview(preview, cert, { reason: 'error' });
        }

        const issuedDate = cert.issuedAt ? new Date(cert.issuedAt).toLocaleDateString('uk-UA') : '—';
        const validDate = cert.validUntil ? new Date(cert.validUntil).toLocaleDateString('uk-UA') : '—';
        const usedDate = cert.usedAt ? new Date(cert.usedAt).toLocaleDateString('uk-UA', { hour: '2-digit', minute: '2-digit' }) : '—';
        const modeLabel = cert.displayMode === 'fio' ? 'ПІБ' : 'Номер';

        content.innerHTML = `
            <div class="cert-detail-grid">
                <div class="cert-detail-row"><span class="cert-detail-label">Код:</span><span class="cert-detail-val"><code>${cert.certCode}</code> <button class="btn-copy-cert" onclick="copyCertCode('${cert.certCode}')" title="Скопіювати код">📋</button></span></div>
                <div class="cert-detail-row"><span class="cert-detail-label">Статус:</span><span class="cert-detail-val">${getCertStatusBadge(cert.status)}</span></div>
                <div class="cert-detail-row"><span class="cert-detail-label">Режим:</span><span class="cert-detail-val">${modeLabel}</span></div>
                <div class="cert-detail-row cert-detail-row-name"><span class="cert-detail-label">${modeLabel}:</span><span class="cert-detail-val">${escapeHtml(certificateDisplayValueLabel(cert))}</span></div>
                <div class="cert-detail-row"><span class="cert-detail-label">Тип:</span><span class="cert-detail-val">${escapeHtml(cert.typeText || '')}</span></div>
                <div class="cert-detail-row"><span class="cert-detail-label">Видано:</span><span class="cert-detail-val">${issuedDate}</span></div>
                <div class="cert-detail-row"><span class="cert-detail-label">Дійсний до:</span><span class="cert-detail-val">${validDate}</span></div>
                ${cert.status === 'used' ? `<div class="cert-detail-row"><span class="cert-detail-label">Використано:</span><span class="cert-detail-val">${usedDate}</span></div>` : ''}
                ${cert.issuedByName ? `<div class="cert-detail-row"><span class="cert-detail-label">Видав:</span><span class="cert-detail-val">${escapeHtml(cert.issuedByName)}</span></div>` : ''}
                ${cert.invalidReason ? `<div class="cert-detail-row"><span class="cert-detail-label">Причина:</span><span class="cert-detail-val">${escapeHtml(cert.invalidReason)}</span></div>` : ''}
                ${cert.notes ? `<div class="cert-detail-row"><span class="cert-detail-label">Примітка:</span><span class="cert-detail-val">${escapeHtml(cert.notes)}</span></div>` : ''}
            </div>
        `;

        // Download + copy — available to everyone; action buttons — admin and user roles
        const copyText = `Сертифікат: ${cert.certCode}\n${modeLabel}: ${certificateDisplayValueLabel(cert)}\nТип: ${cert.typeText || ''}\nДійсний до: ${validDate}`;
        let btns = `<button class="btn-download-cert btn-sm" onclick="downloadCertificateImage(${cert.id}, this)">🖼️ Зображення</button>`;
        window._certCopyText = copyText;
        btns += `<button class="btn-copy-all btn-sm" onclick="copyCertText(window._certCopyText)">📋 Скопіювати інфо</button>`;
        // AC-22: status buttons follow routes/certificates.js (certificates.manage).
        const canManageCerts = Boolean(AppState.currentUser)
            && typeof canAccess === 'function' && canAccess('certificates.manage') === true;
        if (canManageCerts) {
            if (cert.status === 'active') {
                btns += `<button class="btn-submit btn-sm" onclick="changeCertStatus(${cert.id}, 'used')">✅ Використано</button>`;
                btns += `<button class="btn-danger btn-sm" onclick="changeCertStatus(${cert.id}, 'revoked')">❌ Анулювати</button>`;
                btns += `<button class="btn-cancel btn-sm" onclick="changeCertStatus(${cert.id}, 'blocked')">🚫 Заблокувати</button>`;
            }
            if (cert.status === 'blocked' || cert.status === 'revoked') {
                btns += `<button class="btn-submit btn-sm" onclick="changeCertStatus(${cert.id}, 'active')">🔄 Відновити</button>`;
            }
            btns += `<button class="btn-danger btn-sm" onclick="deleteCertificate(${cert.id})">🗑 Видалити</button>`;
        }
        actions.innerHTML = btns;
    } catch (err) {
        content.innerHTML = '<p class="empty-state">Помилка завантаження</p>';
    }
}

async function changeCertStatus(id, newStatus) {
    let reason = null;
    if (newStatus === 'revoked' || newStatus === 'blocked') {
        reason = await promptModal('Причина (опціонально):', { placeholder: 'Вкажіть причину...' });
    }

    const result = await apiUpdateCertificateStatus(id, newStatus, reason);
    if (result.success) {
        showNotification(`Статус змінено на: ${newStatus}`, 'success');
        showCertDetail(id); // refresh detail
        loadCertificates(); // refresh list
    } else {
        showNotification(result.error || 'Помилка зміни статусу', 'error');
    }
}

async function deleteCertificate(id) {
    if (!await confirmModal('Видалити сертифікат назавжди?', { type: 'danger' })) return;

    const result = await apiDeleteCertificate(id);
    if (result.success) {
        document.getElementById('certDetailModal')?.classList.add('hidden');
        showNotification('Сертифікат видалено', 'success');
        loadCertificates();
    } else {
        showNotification(result.error || 'Помилка видалення', 'error');
    }
}

function copyCertCode(code) {
    navigator.clipboard.writeText(code).then(() => {
        showNotification('Код скопійовано: ' + code, 'success');
    }).catch(() => {
        // Fallback
        const ta = document.createElement('textarea');
        ta.value = code;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showNotification('Код скопійовано: ' + code, 'success');
    });
}

function copyCertText(text) {
    navigator.clipboard.writeText(text).then(() => {
        showNotification('Інформацію скопійовано!', 'success');
    }).catch(() => {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showNotification('Інформацію скопійовано!', 'success');
    });
}

// ==========================================
// Certificate Image Generator
// ==========================================

const CERT_MODAL_IDS = ['certificateModal', 'certDetailModal', 'batchCertModal'];

function isCertificateTouchDevice() {
    const ua = navigator.userAgent || '';
    const isMobileUa = /iPhone|iPad|iPod|Android/i.test(ua);
    const isCoarseNarrow = window.matchMedia
        ? window.matchMedia('(pointer: coarse)').matches && window.matchMedia('(max-width: 430px)').matches
        : false;
    return isMobileUa || isCoarseNarrow;
}

function closeCertificateModalById(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal || !CERT_MODAL_IDS.includes(modalId)) return;
    if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.markClean(modal);
    if (typeof closeModal === 'function') closeModal(modal, { force: true });
    else modal.classList.add('hidden');
}

function bindCertificateModalCloseHandlers() {
    if (document._certificateModalCloseBound) return;
    document._certificateModalCloseBound = true;

    const closeFromEvent = (event, modalId) => {
        if (!modalId || !CERT_MODAL_IDS.includes(modalId)) return;
        event.preventDefault();
        event.stopPropagation();
        if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
        closeCertificateModalById(modalId);
    };

    const onCloseIntent = (event) => {
        const closeBtn = event.target?.closest?.('[data-cert-modal-close]');
        if (closeBtn) {
            closeFromEvent(event, closeBtn.getAttribute('data-cert-modal-close'));
            return;
        }
        if (event.target?.classList?.contains('modal') && CERT_MODAL_IDS.includes(event.target.id)) {
            closeFromEvent(event, event.target.id);
        }
    };

    document.addEventListener('click', onCloseIntent, true);
    document.addEventListener('touchend', onCloseIntent, { capture: true, passive: false });
}

if (typeof window !== 'undefined') {
    window.closeCertificateModalById = closeCertificateModalById;
}

function getCertCurrentSeason() {
    const m = new Date().getMonth();
    if (m >= 2 && m <= 4) return 'spring';
    if (m >= 5 && m <= 7) return 'summer';
    if (m >= 8 && m <= 10) return 'autumn';
    return 'winter';
}

async function generateCertificateCanvas(cert) {
    return window.CertificatePreview.generateCertificateCanvas(cert, { apiBase: API_BASE, getAuthHeaders });
}

function downloadCertificateImage(certId, trigger) {
    if (!window.CertificateImageExport?.open) {
        showNotification('Перегляд зображення недоступний. Оновіть сторінку.', 'error');
        return;
    }
    window.CertificateImageExport.open({
        trigger, apiBase: API_BASE, getAuthHeaders,
        loadCertificate: async () => {
            const request = window.apiFetchWithAuthRetry || fetch;
            const response = await request(`${API_BASE}/certificates/${encodeURIComponent(certId)}`, {
                headers: getAuthHeaders(false)
            });
            if (!response || response.status === 401) throw new Error('auth_session_unavailable');
            if (!response.ok) throw new Error('certificate_load_failed');
            return response.json();
        }
    });
}
