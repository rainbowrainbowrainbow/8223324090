/**
 * js/sound-page.js — Sound Page (Library + Announcements + Projects + Log)
 * v38.2.1: Full tabbed interface
 */
(function() {
    'use strict';

    const _esc = s => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');

    // apiCall never throws on HTTP errors, so every response has to be checked.
    const isFailure = data => !data || data.success === false || (!data.success && !data.ok && !!data.error);

    function errorText(data, fallback) {
        const raw = data && typeof data.error === 'string' ? data.error : '';
        if (!data) return 'Сервер не відповідає. Перевірте інтернет і спробуйте ще раз.';
        if (!raw || /^internal server error$/i.test(raw)) return fallback;
        return raw;
    }

    function notify(message, type) {
        if (typeof showNotification === 'function') showNotification(message, type);
    }

    function renderLoadError(container, message, retry) {
        container.innerHTML = `<div class="sound-empty"><div class="sound-empty-icon">⚠️</div><p>${_esc(message)}</p><button type="button" class="btn-outline sound-retry">Спробувати ще раз</button></div>`;
        container.querySelector('.sound-retry').addEventListener('click', retry);
    }

    // ==========================================
    // HASH NAVIGATION (sidebar drives tabs)
    // ==========================================
    let _loadedTabs = { library: false, announcements: false, projects: false, log: false };
    const TAB_MAP = { library: 'tabLibrary', announcements: 'tabAnnouncements', projects: 'tabProjects', log: 'tabLog' };

    function showPanel(tabName) {
        if (!TAB_MAP[tabName]) tabName = 'library';

        document.querySelectorAll('.sound-tab-panel').forEach(c => c.classList.remove('active'));
        const target = document.getElementById(TAB_MAP[tabName]);
        if (target) target.classList.add('active');

        // Update header
        const titles = { library: 'Бібліотека звуку', announcements: 'Оголошення', projects: 'Звук', log: 'Лог подій' };
        const subtitles = { library: 'Звукові файли за категоріями', announcements: 'Тексти оголошень для відвідувачів', projects: 'Звукові проєкти для програм та квестів', log: 'Історія всіх звукових подій' };
        const h1 = document.getElementById('soundPageTitle');
        if (h1) h1.textContent = titles[tabName] || titles.library;
        const sub = document.getElementById('soundPageSubtitle');
        if (sub) sub.textContent = subtitles[tabName] || subtitles.library;

        // Lazy load data
        if (tabName === 'library' && !_loadedTabs.library) loadLibrary();
        if (tabName === 'announcements' && !_loadedTabs.announcements) loadAnnouncements();
        if (tabName === 'projects' && !_loadedTabs.projects) loadProjects();
        if (tabName === 'log' && !_loadedTabs.log) loadLog();

        document.querySelectorAll('.sound-section-tab').forEach(tab => {
            const active = tab.getAttribute('href') === '#' + tabName;
            tab.classList.toggle('active', active);
            if (active) tab.setAttribute('aria-current', 'page');
            else tab.removeAttribute('aria-current');
        });
    }

    function initHashNav() {
        const hash = (location.hash || '#library').replace('#', '');
        showPanel(hash);
        window.addEventListener('hashchange', () => {
            const h = (location.hash || '#library').replace('#', '');
            showPanel(h);
        });
    }

    // ==========================================
    // LIBRARY
    // ==========================================
    const CATEGORY_ICONS = { music: '🎶', effects: '💥', atmosphere: '🌿', quest: '🧩', announcement: '📢', general: '📁' };
    const CATEGORY_LABELS = { music: 'Музика', effects: 'Ефекти', atmosphere: 'Атмосфера', quest: 'Квести', announcement: 'Оголошення', general: 'Загальне' };

    let _allSounds = [];
    let _libCategory = '';
    let _libSearch = '';

    async function loadLibrary() {
        const container = document.getElementById('libraryContainer');
        if (!container) return;
        container.innerHTML = '<div class="sound-empty"><div class="sound-empty-icon">⏳</div><p>Завантаження...</p></div>';

        try {
            const data = await apiCall('GET', '/music/library');
            if (isFailure(data)) {
                renderLoadError(container, errorText(data, 'Не вдалося завантажити бібліотеку.'), loadLibrary);
                return;
            }
            _allSounds = data.sounds || [];
            _loadedTabs.library = true;
            renderLibraryStats();
            renderLibrary();
        } catch (err) {
            container.innerHTML = `<div class="sound-empty"><div class="sound-empty-icon">⚠️</div><p>Помилка: ${_esc(err.message)}</p></div>`;
        }
    }

    function renderLibraryStats() {
        const el = document.getElementById('libraryStats');
        if (!el) return;
        const counts = {};
        for (const s of _allSounds) {
            const c = s.category || 'general';
            counts[c] = (counts[c] || 0) + 1;
        }
        if (!_allSounds.length) { el.innerHTML = ''; return; }
        let html = `<div class="sound-stat-card"><div class="sound-stat-num">${_allSounds.length}</div><div class="sound-stat-label">Всього</div></div>`;
        for (const [cat, count] of Object.entries(counts).sort((a,b) => b[1] - a[1])) {
            html += `<div class="sound-stat-card"><div class="sound-stat-num">${CATEGORY_ICONS[cat] || '📁'} ${count}</div><div class="sound-stat-label">${CATEGORY_LABELS[cat] || cat}</div></div>`;
        }
        el.innerHTML = html;
    }

    function renderLibrary() {
        const container = document.getElementById('libraryContainer');
        if (!container) return;

        let filtered = _allSounds;
        if (_libCategory) filtered = filtered.filter(s => s.category === _libCategory);
        if (_libSearch) {
            const q = _libSearch.toLowerCase();
            filtered = filtered.filter(s => (s.name || '').toLowerCase().includes(q) || (s.filename || '').toLowerCase().includes(q));
        }

        if (!filtered.length) {
            container.innerHTML = '<div class="sound-empty"><div class="sound-empty-icon">🎵</div><p>' + (_allSounds.length ? 'За цим пошуком нічого немає' : 'У бібліотеці ще немає звуків') + '</p><p class="sound-empty-sub">' + (_allSounds.length ? 'Змініть запит або категорію' : 'Натисніть «Завантажити аудіо» або «Створити музику»') + '</p></div>';
            return;
        }

        let html = '';
        for (const s of filtered) {
            const icon = CATEGORY_ICONS[s.category] || '📁';
            const catLabel = CATEGORY_LABELS[s.category] || s.category || 'загальне';
            const duration = s.duration ? formatDuration(s.duration) : '';
            const size = s.file_size ? formatSize(s.file_size) : '';
            const date = s.created_at ? new Date(s.created_at).toLocaleDateString('uk', { day: 'numeric', month: 'short' }) : '';

            const playable = s.file_path && (s.file_path.startsWith('http') || s.file_path.startsWith('/uploads'));
            html += `<div class="sound-card" data-id="${s.id}">
                <div class="sound-card-icon">${icon}</div>
                <div class="sound-card-body">
                    <div class="sound-card-name">${_esc(s.name)}</div>
                    <div class="sound-card-meta">
                        <span class="sound-card-cat">${catLabel}</span>
                        ${duration ? `<span class="sound-card-sep">•</span><span>⏱ ${duration}</span>` : ''}
                        ${size ? `<span class="sound-card-sep">•</span><span>📁 ${size}</span>` : ''}
                    </div>
                </div>
                <div class="sound-card-actions">
                    ${locationLibraryActions(s)}
                    ${playable ? `<button class="sound-play-btn" onclick="event.stopPropagation();_playSound('${_esc(s.file_path)}',this)" title="Відтворити">▶</button>` : ''}
                    ${date ? `<span class="sound-card-date">${date}</span>` : ''}
                </div>
            </div>`;
        }
        container.innerHTML = html;
    }

    // ── Location PC announcement library (served by js/sound-location-status.js) ──
    let _locationLibrary = null;
    let _locationLibrarySignature = '';

    function locationLibraryActions(s) {
        const lib = _locationLibrary;
        const api = window.SoundLocationLibrary;
        if (!lib || !api) return '';
        const pinned = lib.items.filter(item => item.soundId === s.id);
        let html = '';
        if (pinned.length) {
            html += `<span class="sound-loc-pinned">📌 ПК · слот ${pinned.map(item => _esc(item.slot)).join(', ')}</span>`;
            if (lib.canAnnounce) {
                const item = pinned[0];
                const ready = lib.isOnPc(item);
                html += `<button type="button" class="sound-loc-btn" data-loc-announce="${_esc(item.itemId)}" data-loc-name="${_esc(item.name)}"${ready ? '' : ' aria-disabled="true" title="Файл ще не завантажено на ПК, що грає"'}>▶ На ПК локації</button>`;
            }
        }
        if (lib.canManageLibrary) {
            const reason = api.pinnableReason(s);
            html += `<button type="button" class="sound-loc-btn" data-loc-pin="${_esc(s.id)}"${reason ? ` aria-disabled="true" title="Не можна закріпити: ${_esc(reason)}" data-loc-reason="${_esc(reason)}"` : ''}>Закріпити на ПК…</button>`;
        }
        return html;
    }

    function initLocationLibrary() {
        const container = document.getElementById('libraryContainer');
        if (container) {
            container.addEventListener('click', event => {
                const button = event.target.closest('.sound-loc-btn');
                if (!button || !window.SoundLocationLibrary) return;
                event.stopPropagation();
                const notify = (message, type) => { if (typeof showNotification === 'function') showNotification(message, type); };
                if (button.dataset.locPin) {
                    if (button.dataset.locReason) return notify(`Не можна закріпити: ${button.dataset.locReason}`, 'warning');
                    const sound = _allSounds.find(item => String(item.id) === button.dataset.locPin);
                    if (sound) window.SoundLocationLibrary.pin(sound);
                } else if (button.dataset.locAnnounce) {
                    if (button.getAttribute('aria-disabled') === 'true') return notify('Файл ще не завантажено на ПК, що грає', 'warning');
                    window.SoundLocationLibrary.announce(button.dataset.locAnnounce, button.dataset.locName);
                }
            });
        }
        document.addEventListener('sound-location-library', event => {
            const lib = event.detail;
            const signature = lib ? JSON.stringify([lib.revision, lib.canManageLibrary, lib.canAnnounce,
                lib.items.map(item => [item.soundId, item.slot, item.itemId, lib.isOnPc(item)])]) : '';
            if (signature === _locationLibrarySignature) return;
            _locationLibrarySignature = signature;
            _locationLibrary = lib;
            if (_loadedTabs.library) renderLibrary();
        });
    }

    function initLibraryFilters() {
        // Category filter
        const catFilter = document.getElementById('libraryCategoryFilter');
        if (catFilter) {
            catFilter.addEventListener('click', e => {
                const btn = e.target.closest('.sound-cat-btn');
                if (!btn) return;
                catFilter.querySelectorAll('.sound-cat-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                _libCategory = btn.dataset.cat || '';
                renderLibrary();
            });
        }

        // Search
        const search = document.getElementById('librarySearch');
        if (search) {
            let timer;
            search.addEventListener('input', () => {
                clearTimeout(timer);
                timer = setTimeout(() => { _libSearch = search.value.trim(); renderLibrary(); }, 200);
            });
        }
    }

    // ==========================================
    // ANNOUNCEMENTS
    // ==========================================
    let _announcements = [];

    async function loadAnnouncements() {
        const container = document.getElementById('announcementsContainer');
        if (!container) return;
        container.innerHTML = '<div class="sound-empty"><div class="sound-empty-icon">⏳</div><p>Завантаження...</p></div>';

        try {
            const data = await apiCall('GET', '/music/announcements');
            if (isFailure(data)) {
                renderLoadError(container, errorText(data, 'Не вдалося завантажити оголошення.'), loadAnnouncements);
                return;
            }
            _announcements = data.announcements || [];
            _loadedTabs.announcements = true;
            renderAnnouncements();
        } catch (err) {
            container.innerHTML = `<div class="sound-empty"><div class="sound-empty-icon">⚠️</div><p>Помилка: ${_esc(err.message)}</p></div>`;
        }
    }

    const ANNOUNCEMENT_TYPES = {
        general: { icon: '📢', label: 'Загальне' },
        safety: { icon: '🛡️', label: 'Безпека' },
        event: { icon: '🎉', label: 'Подія' },
        promo: { icon: '🏷️', label: 'Акція' },
        schedule: { icon: '📅', label: 'Розклад' },
        birthday: { icon: '🎂', label: 'Іменинник' },
        info: { icon: 'ℹ️', label: 'Інформація' }
    };
    const PRIORITY_VALUES = { normal: 0, high: 1, urgent: 2 };

    function priorityBadge(priority) {
        const value = Number(priority) || 0;
        if (value >= PRIORITY_VALUES.urgent) return '🔴';
        return value >= PRIORITY_VALUES.high ? '🟡' : '';
    }

    function renderAnnouncements() {
        const container = document.getElementById('announcementsContainer');
        if (!container) return;

        if (!_announcements.length) {
            container.innerHTML = '<div class="sound-empty"><div class="sound-empty-icon">📢</div><p>Оголошень немає</p><p class="sound-empty-sub" data-telegram-work-only>Створіть перше оголошення</p></div>';
            return;
        }

        let html = '<div class="sound-ann-list">';
        for (const a of _announcements) {
            const type = ANNOUNCEMENT_TYPES[a.announcement_type] || ANNOUNCEMENT_TYPES.general;
            const priority = priorityBadge(a.priority);
            const date = a.created_at ? new Date(a.created_at).toLocaleDateString('uk', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
            const statusCls = a.deleted_at ? 'sound-ann-deleted' : (a.status === 'active' ? 'sound-ann-active' : '');
            const text = String(a.text_content || '');
            const preview = text.length > 120 ? text.slice(0, 120) + '…' : text;

            html += `<div class="sound-ann-card ${statusCls}" data-id="${a.id}">
                <div class="sound-ann-icon">${type.icon} ${priority}</div>
                <div class="sound-ann-body">
                    <div class="sound-ann-title">${_esc(a.title)}</div>
                    ${preview ? `<div class="sound-ann-text">${_esc(preview)}</div>` : ''}
                    <div class="sound-ann-meta">
                        <span>${type.label}</span>
                        ${a.played_count ? `<span class="sound-card-sep">•</span><span>запусків: ${Number(a.played_count)}</span>` : ''}
                        ${date ? `<span class="sound-card-sep">•</span><span>${date}</span>` : ''}
                    </div>
                </div>
                <div class="sound-ann-actions">
                    ${a.deleted_at
                        ? `<button type="button" class="btn-outline sound-restore-ann" data-id="${a.id}">♻️ Відновити</button>`
                        : `<button type="button" class="btn-outline sound-send-ann" data-telegram-work-only data-id="${a.id}">Надіслати в Telegram</button>
                    <button type="button" class="btn-icon sound-delete-ann" data-id="${a.id}" title="Видалити" aria-label="Видалити оголошення">🗑️</button>`}
                </div>
            </div>`;
        }
        html += '</div>';
        container.innerHTML = html;
    }

    function deliveryProblem(detail) {
        if (/chatid not configured/i.test(detail || '')) return 'чат Telegram не налаштовано';
        return detail || 'причина невідома';
    }

    async function sendAnnouncement(id, button) {
        const announcement = _announcements.find(a => String(a.id) === String(id));
        const title = announcement?.title || 'без назви';
        const confirmed = await confirmModal(`Надіслати оголошення «${title}» в Telegram? Його побачать усі в робочому чаті.`, {
            type: 'warning', okText: 'Надіслати', cancelText: 'Скасувати'
        });
        if (!confirmed) return;

        button.disabled = true;
        button.textContent = 'Надсилаємо…';
        const data = await apiCall('POST', `/music/announcements/${encodeURIComponent(id)}/play`);
        if (data?.success) {
            notify(data.delivery?.mode === 'mock' ? 'Тестовий режим: оголошення нікуди не надіслано' : '✅ Надіслано в Telegram', data.delivery?.mode === 'mock' ? 'info' : 'success');
        } else if (data?.delivery) {
            notify(`Не надіслано: ${deliveryProblem(data.delivery.detail)}`, 'error');
        } else {
            notify(`Не надіслано: ${errorText(data, 'помилка сервера')}`, 'error');
        }
        _loadedTabs.log = false;
        await loadAnnouncements();
    }

    async function handleAnnouncementAction(e) {
        const sendBtn = e.target.closest('.sound-send-ann');
        const deleteBtn = e.target.closest('.sound-delete-ann');
        const restoreBtn = e.target.closest('.sound-restore-ann');

        if (sendBtn) {
            if (!sendBtn.disabled) await sendAnnouncement(sendBtn.dataset.id, sendBtn);
        } else if (deleteBtn) {
            if (!await confirmModal('Видалити оголошення?', { type: 'danger' })) return;
            const data = await apiCall('DELETE', `/music/announcements/${encodeURIComponent(deleteBtn.dataset.id)}`);
            if (isFailure(data)) return notify(errorText(data, 'Не вдалося видалити оголошення'), 'error');
            notify('Оголошення видалено', 'success');
            loadAnnouncements();
        } else if (restoreBtn) {
            const data = await apiCall('POST', `/music/announcements/${encodeURIComponent(restoreBtn.dataset.id)}/restore`);
            if (isFailure(data)) return notify(errorText(data, 'Не вдалося відновити оголошення'), 'error');
            notify('Оголошення відновлено', 'success');
            loadAnnouncements();
        }
    }

    // The form reopens with the typed values until the server accepts them.
    async function submitForm({ title, fields, okText, icon, save, successMessage, failMessage }) {
        let values = {};
        for (;;) {
            const result = await formModal(title, fields.map(f => (values[f.key] === undefined ? f : { ...f, defaultValue: values[f.key] })), { icon, okText });
            if (!result) return false;
            values = result;
            const data = await save(result);
            if (!isFailure(data)) {
                notify(successMessage, 'success');
                return true;
            }
            notify(errorText(data, failMessage), 'error');
        }
    }

    async function openAnnouncementForm() {
        const saved = await submitForm({
            title: '📢 Нове оголошення',
            icon: '📢',
            okText: 'Зберегти',
            successMessage: 'Оголошення збережено',
            failMessage: 'Не вдалося зберегти оголошення',
            fields: [
                { key: 'title', label: 'Назва', required: true, placeholder: 'Закриття о 20:00' },
                { key: 'text', label: 'Текст оголошення', type: 'textarea', required: true, placeholder: 'Шановні гості, парк зачиняється за 30 хвилин.' },
                { key: 'type', label: 'Тип', type: 'select', defaultValue: 'general', options: ['general', 'safety', 'event', 'promo'].map(value => ({ value, label: `${ANNOUNCEMENT_TYPES[value].icon} ${ANNOUNCEMENT_TYPES[value].label}` })) },
                { key: 'priority', label: 'Важливість', type: 'select', defaultValue: 'normal', options: [
                    { value: 'normal', label: 'Звичайне' },
                    { value: 'high', label: '🟡 Важливе' },
                    { value: 'urgent', label: '🔴 Термінове' }
                ] }
            ],
            save: values => apiCall('POST', '/music/announcements', {
                title: String(values.title || '').trim(),
                text_content: String(values.text || '').trim(),
                announcement_type: values.type || 'general',
                priority: PRIORITY_VALUES[values.priority] || 0
            })
        });
        if (saved) loadAnnouncements();
    }

    function initAnnouncements() {
        document.getElementById('createAnnouncementBtn')?.addEventListener('click', openAnnouncementForm);
        document.getElementById('announcementsRefreshBtn')?.addEventListener('click', () => loadAnnouncements());
        document.getElementById('announcementsContainer')?.addEventListener('click', handleAnnouncementAction);
    }

    // ==========================================
    // PROJECTS
    // ==========================================
    let _projects = [];

    async function loadProjects() {
        const container = document.getElementById('projectsContainer');
        if (!container) return;
        container.innerHTML = '<div class="sound-empty"><div class="sound-empty-icon">⏳</div><p>Завантаження...</p></div>';

        try {
            const data = await apiCall('GET', '/music/projects');
            if (isFailure(data)) {
                renderLoadError(container, errorText(data, 'Не вдалося завантажити проєкти.'), loadProjects);
                return;
            }
            _projects = data.projects || [];
            _loadedTabs.projects = true;
            renderProjects();
        } catch (err) {
            container.innerHTML = `<div class="sound-empty"><div class="sound-empty-icon">⚠️</div><p>Помилка: ${_esc(err.message)}</p></div>`;
        }
    }

    const PROJECT_TYPE_ICONS = { quest: '🧩', program: '🎪', event: '🎉', background: '🌿' };
    const PROJECT_TYPE_LABELS = { quest: 'Квест', program: 'Програма', event: 'Подія', background: 'Фон' };

    function renderProjects() {
        const container = document.getElementById('projectsContainer');
        if (!container) return;

        if (!_projects.length) {
            container.innerHTML = '<div class="sound-empty"><div class="sound-empty-icon">🎬</div><p>Проєктів немає</p><p class="sound-empty-sub">Створіть перший звуковий проєкт</p></div>';
            return;
        }

        let html = '<div class="sound-projects-grid">';
        for (const p of _projects) {
            const icon = PROJECT_TYPE_ICONS[p.type] || '🎬';
            const typeLabel = PROJECT_TYPE_LABELS[p.type] || p.type;
            const trackCount = p.tracks?.length || 0;
            const date = p.created_at ? new Date(p.created_at).toLocaleDateString('uk', { day: 'numeric', month: 'short' }) : '';

            html += `<div class="sound-project-card" data-id="${p.id}">
                <div class="sound-project-header">
                    <span class="sound-project-icon">${icon}</span>
                    <span class="sound-project-type">${typeLabel}</span>
                </div>
                <div class="sound-project-name">${_esc(p.name)}</div>
                ${p.description ? `<div class="sound-project-desc">${_esc(p.description).substring(0, 80)}</div>` : ''}
                <div class="sound-project-footer">
                    <span>🎵 ${trackCount} трек${trackCount === 1 ? '' : trackCount < 5 ? 'и' : 'ів'}</span>
                    ${date ? `<span>${date}</span>` : ''}
                </div>
            </div>`;
        }
        html += '</div>';
        container.innerHTML = html;
    }

    async function openProjectForm() {
        const saved = await submitForm({
            title: '🎬 Новий звуковий проєкт',
            icon: '🎬',
            okText: 'Створити',
            successMessage: 'Проєкт створено',
            failMessage: 'Не вдалося створити проєкт',
            fields: [
                { key: 'name', label: 'Назва', required: true, placeholder: 'Квест «Піратський скарб»' },
                { key: 'type', label: 'Тип', type: 'select', defaultValue: 'quest', options: Object.keys(PROJECT_TYPE_LABELS).map(value => ({ value, label: `${PROJECT_TYPE_ICONS[value]} ${PROJECT_TYPE_LABELS[value]}` })) },
                { key: 'description', label: 'Опис', type: 'textarea', placeholder: 'Для чого цей проєкт' }
            ],
            save: values => apiCall('POST', '/music/projects', {
                name: String(values.name || '').trim(),
                type: values.type || 'quest',
                description: String(values.description || '').trim()
            })
        });
        if (saved) loadProjects();
    }

    function initProjects() {
        document.getElementById('createProjectBtn')?.addEventListener('click', openProjectForm);
        document.getElementById('projectsRefreshBtn')?.addEventListener('click', () => loadProjects());
    }

    // ==========================================
    // LOG (preserved from original)
    // ==========================================
    const ACTION_ICONS = { play: '▶️', tts: '🎙️', create: '➕', update: '✏️', delete: '🗑️', upload: '📤', schedule: '⏰' };
    const ACTION_LABELS = { play: 'Програвання', tts: 'TTS генерація', create: 'Створення', update: 'Зміна', delete: 'Видалення', upload: 'Завантаження', schedule: 'Планування' };
    // The server stores 'success'; 'delivered' is kept for older rows.
    const DELIVERY_STATES = {
        success: { cls: 'sound-delivery-ok', label: '✅ Доставлено' },
        delivered: { cls: 'sound-delivery-ok', label: '✅ Доставлено' },
        pending: { cls: 'sound-delivery-pending', label: '⏳ Очікує' },
        failed: { cls: 'sound-delivery-fail', label: '❌ Помилка' }
    };
    const DELIVERY_MODE_LABELS = { telegram: 'Telegram', mock: 'Тестовий режим' };
    const TRIGGER_LABELS = { manual: '👤 Вручну', scheduler: '⏰ Планувальник', api: '🔗 API', bot: '🤖 Бот' };

    let _actionFilter = '';
    let _dateFrom = '';
    let _dateTo = '';

    async function loadLog() {
        const container = document.getElementById('logContainer');
        if (!container) return;
        container.innerHTML = '<div class="sound-empty"><div class="sound-empty-icon">⏳</div><p>Завантаження логу...</p></div>';

        try {
            const params = new URLSearchParams({ limit: '200' });
            if (_actionFilter) params.set('action', _actionFilter);
            if (_dateFrom) params.set('from', _dateFrom);
            if (_dateTo) params.set('to', _dateTo);

            const data = await apiCall('GET', '/music/log?' + params.toString());
            if (!data || data.error) {
                renderLoadError(container, errorText(data, 'Не вдалося завантажити лог.'), loadLog);
                renderLogStats([]);
                return;
            }
            const items = data.log || [];
            _loadedTabs.log = true;

            renderLogStats(items);

            if (!items.length) {
                container.innerHTML = '<div class="sound-empty"><div class="sound-empty-icon">📊</div><p>Записів не знайдено</p><p class="sound-empty-sub">Звукові події з\'являться тут автоматично</p></div>';
                return;
            }

            // Group by date
            const grouped = {};
            for (const item of items) {
                const day = new Date(item.created_at || item.played_at).toLocaleDateString('uk', {
                    weekday: 'short', year: 'numeric', month: 'long', day: 'numeric'
                });
                const date = day.charAt(0).toUpperCase() + day.slice(1);
                if (!grouped[date]) grouped[date] = [];
                grouped[date].push(item);
            }

            let html = '';
            for (const [date, entries] of Object.entries(grouped)) {
                html += `<div class="sound-log-date-group">
                    <div class="sound-log-date-header">${date} <span class="sound-log-date-count">${entries.length}</span></div>`;
                html += '<div class="sound-log-entries">';
                for (const l of entries) {
                    html += renderLogEntry(l);
                }
                html += '</div></div>';
            }
            container.innerHTML = html;
        } catch (err) {
            container.innerHTML = `<div class="sound-empty"><div class="sound-empty-icon">⚠️</div><p>Помилка завантаження</p><p class="sound-empty-sub">${_esc(err.message || '')}</p></div>`;
        }
    }

    function renderLogEntry(l) {
        const time = new Date(l.created_at || l.played_at).toLocaleTimeString('uk', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const action = l.action || 'unknown';
        const icon = ACTION_ICONS[action] || '📝';
        const label = ACTION_LABELS[action] || action;
        const title = l.announcement_title || l.title || '';
        const annType = l.announcement_type || '';
        const trigger = TRIGGER_LABELS[l.triggered_by] || l.triggered_by || '';
        const delivery = l.delivery_status || '';
        const deliveryState = DELIVERY_STATES[delivery];

        let detailsHtml = '';
        if (l.details) {
            const d = typeof l.details === 'string' ? tryParse(l.details) : l.details;
            if (d && typeof d === 'object') {
                const parts = [];
                if (d.played_by) parts.push(`Запустив: ${_esc(d.played_by)}`);
                if (d.zone || d.zone_id) parts.push(`📍 ${_esc(d.zone || d.zone_id)}`);
                if (d.duration) parts.push(`⏱ ${_esc(d.duration)}с`);
                if (d.voice_engine) parts.push(`🔧 ${_esc(d.voice_engine)}`);
                if (d.file_size) parts.push(`📁 ${(d.file_size / 1024 / 1024).toFixed(1)} MB`);
                if (d.reason) parts.push(`💡 ${_esc(d.reason)}`);
                if (d.old_status && d.new_status) parts.push(`${_esc(d.old_status)} → ${_esc(d.new_status)}`);
                detailsHtml = parts.join(' <span class="sound-log-sep">•</span> ');
            } else if (typeof l.details === 'string' && l.details.length) {
                detailsHtml = _esc(l.details);
            }
        }
        // A successful delivery detail is only the chat number; failures explain themselves.
        if (delivery === 'failed' && l.delivery_detail) {
            if (detailsHtml) detailsHtml += ' <span class="sound-log-sep">•</span> ';
            detailsHtml += _esc(deliveryProblem(l.delivery_detail));
        }

        return `<div class="sound-log-entry sound-log-action-${_esc(action)}">
            <div class="sound-log-time">${time}</div>
            <div class="sound-log-icon">${icon}</div>
            <div class="sound-log-body">
                <div class="sound-log-main">
                    <span class="sound-log-label">${label}</span>
                    ${title ? `<span class="sound-log-title">«${_esc(title)}»</span>` : ''}
                    ${annType ? `<span class="sound-log-type-badge">${_esc(ANNOUNCEMENT_TYPES[annType]?.label || annType)}</span>` : ''}
                </div>
                ${detailsHtml ? `<div class="sound-log-details">${detailsHtml}</div>` : ''}
                <div class="sound-log-tags">
                    ${trigger ? `<span class="sound-log-tag">${trigger}</span>` : ''}
                    ${deliveryState ? `<span class="sound-log-tag ${deliveryState.cls}">${deliveryState.label}</span>` : ''}
                    ${l.delivery_mode ? `<span class="sound-log-tag">📡 ${_esc(DELIVERY_MODE_LABELS[l.delivery_mode] || l.delivery_mode)}</span>` : ''}
                </div>
            </div>
        </div>`;
    }

    function tryParse(s) {
        try { return JSON.parse(s); } catch { return null; }
    }

    function renderLogStats(items) {
        const el = document.getElementById('logStats');
        if (!el) return;
        if (!items.length) { el.innerHTML = ''; return; }

        const counts = {};
        for (const l of items) { const a = l.action || 'other'; counts[a] = (counts[a] || 0) + 1; }
        const delivered = items.filter(l => DELIVERY_STATES[l.delivery_status]?.cls === 'sound-delivery-ok').length;
        const failed = items.filter(l => l.delivery_status === 'failed').length;

        let html = `<div class="sound-stat-card"><div class="sound-stat-num">${items.length}</div><div class="sound-stat-label">Подій</div></div>`;
        for (const [action, count] of Object.entries(counts).sort((a,b) => b[1] - a[1])) {
            html += `<div class="sound-stat-card"><div class="sound-stat-num">${ACTION_ICONS[action] || '📝'} ${count}</div><div class="sound-stat-label">${ACTION_LABELS[action] || action}</div></div>`;
        }
        if (delivered > 0) html += `<div class="sound-stat-card"><div class="sound-stat-num sound-delivery-ok">✅ ${delivered}</div><div class="sound-stat-label">Доставлено</div></div>`;
        if (failed > 0) html += `<div class="sound-stat-card"><div class="sound-stat-num sound-delivery-fail">❌ ${failed}</div><div class="sound-stat-label">Помилок</div></div>`;
        el.innerHTML = html;
    }

    function initLogFilters() {
        document.querySelectorAll('.log-action-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('.log-action-btn').forEach(b => { b.classList.remove('active'); b.setAttribute('aria-pressed', 'false'); });
                btn.classList.add('active');
                btn.setAttribute('aria-pressed', 'true');
                _actionFilter = btn.dataset.action || '';
                loadLog();
            });
        });

        const dateFrom = document.getElementById('logDateFrom');
        const dateTo = document.getElementById('logDateTo');
        if (dateFrom) dateFrom.addEventListener('change', () => { _dateFrom = dateFrom.value; loadLog(); });
        if (dateTo) dateTo.addEventListener('change', () => { _dateTo = dateTo.value; loadLog(); });
    }

    // ==========================================
    // UTILS
    // ==========================================
    function formatDuration(sec) {
        if (!sec) return '';
        const m = Math.floor(sec / 60);
        const s = Math.floor(sec % 60);
        return m > 0 ? `${m}:${String(s).padStart(2,'0')}` : `${s}с`;
    }

    function formatSize(bytes) {
        if (!bytes) return '';
        if (bytes > 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
        return (bytes / 1024).toFixed(0) + ' KB';
    }

    // ==========================================
    // INIT
    // ==========================================
    function init() {
        initLibraryFilters();
        initLocationLibrary();
        initAnnouncements();
        initProjects();
        initLogFilters();
        initHashNav();
    }

    document.addEventListener('DOMContentLoaded', init);

    // ==========================================
    // AUDIO PLAYER (v39.8)
    // ==========================================
    let _currentAudio = null;

    function resetPlayButtons() {
        document.querySelectorAll('.sound-play-btn.playing').forEach(b => { b.textContent = '▶'; b.classList.remove('playing'); });
    }

    window._playSound = function(url, btn) {
        const wasPlaying = Boolean(btn?.classList.contains('playing'));
        if (_currentAudio) _currentAudio.pause();
        _currentAudio = null;
        resetPlayButtons();
        if (wasPlaying) return;

        const audio = new Audio(url);
        _currentAudio = audio;
        if (btn) { btn.textContent = '⏸'; btn.classList.add('playing'); }
        const finish = () => {
            if (_currentAudio !== audio) return;
            _currentAudio = null;
            resetPlayButtons();
        };
        audio.addEventListener('ended', finish);
        audio.addEventListener('error', finish);
        audio.play().catch(() => {
            if (_currentAudio !== audio) return;
            finish();
            notify('Не вдалось відтворити', 'error');
        });
    };

    // ==========================================
    // TTS + MUSIC GENERATION (v39.8)
    // ==========================================
    function pickAudioFile() {
        return new Promise(resolve => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.mp3,.wav,.ogg,.m4a,.aac,audio/*';
            input.style.position = 'fixed';
            input.style.left = '-9999px';
            input.addEventListener('change', () => {
                const file = input.files?.[0] || null;
                input.remove();
                resolve(file);
            }, { once: true });
            input.addEventListener('cancel', () => {
                input.remove();
                resolve(null);
            }, { once: true });
            document.body.appendChild(input);
            input.click();
        });
    }

    function soundNameFromFile(file) {
        return String(file?.name || 'Аудіо').replace(/\.[^.]+$/, '').trim() || 'Аудіо';
    }

    window._openUploadModal = async function() {
        const file = await pickAudioFile();
        if (!file) return;
        const defaultName = soundNameFromFile(file);
        const details = typeof formModal === 'function'
            ? await formModal('📤 Завантажити аудіо', [
                { key: 'name', label: 'Назва', defaultValue: defaultName, placeholder: 'Назва звуку' },
                { key: 'category', label: 'Категорія', type: 'select', defaultValue: 'music', options: [
                    { value: 'music', label: '🎶 Музика' },
                    { value: 'effects', label: '💥 Ефекти' },
                    { value: 'atmosphere', label: '🌿 Атмосфера' },
                    { value: 'quest', label: '🧩 Квести' },
                    { value: 'announcement', label: '📢 Оголошення' }
                ]}
            ], { icon: '📤', okText: 'Завантажити' })
            : { name: defaultName, category: 'music' };
        if (!details) return;

        const body = new FormData();
        body.append('file', file);
        body.append('name', String(details.name || defaultName).trim() || defaultName);
        body.append('category', details.category || 'music');

        if (typeof showNotification === 'function') showNotification('⏳ Завантажуємо аудіо...', 'info');
        try {
            const response = await fetch(`${API_BASE}/music/library/upload`, {
                method: 'POST',
                headers: getAuthHeaders(false),
                body
            });
            if (typeof handleAuthError === 'function' && handleAuthError(response)) return;
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data?.success) throw new Error(data.error || `HTTP ${response.status}`);
            if (typeof showNotification === 'function') showNotification('✅ Аудіо додано до бібліотеки', 'success');
            _loadedTabs.library = false;
            loadLibrary();
            _loadedTabs.log = false;
        } catch (err) {
            if (typeof showNotification === 'function') showNotification(err.message || 'Не вдалося завантажити аудіо', 'error');
        }
    };

    window._openTTSModal = async function() {
        if (typeof formModal !== 'function') return;
        const result = await formModal('🎙️ Озвучити текст', [
            { key: 'text', label: 'Текст для озвучки', type: 'textarea', required: true, placeholder: `Ласкаво просимо до ${window.CrmCompany?.brandOf || 'нас'}!` },
            { key: 'name', label: 'Назва файлу', placeholder: 'Привітання' },
            { key: 'voice', label: 'Голос', type: 'select', defaultValue: 'Rachel', options: [
                { value: 'Rachel', label: 'Жіночий, спокійний (Rachel)' },
                { value: 'Bella', label: 'Жіночий, м\'який (Bella)' },
                { value: 'Elli', label: 'Жіночий, молодий (Elli)' },
                { value: 'Adam', label: 'Чоловічий, спокійний (Adam)' },
                { value: 'Antoni', label: 'Чоловічий, теплий (Antoni)' },
                { value: 'Josh', label: 'Чоловічий, низький (Josh)' }
            ]},
            { key: 'category', label: 'Категорія', type: 'select', defaultValue: 'announcement', options: [
                { value: 'announcement', label: '📢 Оголошення' },
                { value: 'effects', label: '💥 Ефекти' },
                { value: 'atmosphere', label: '🌿 Атмосфера' },
                { value: 'quest', label: '🧩 Квести' }
            ]}
        ], { icon: '🎙️', okText: 'Згенерувати' });
        if (!result) return;

        if (typeof showNotification === 'function') showNotification('⏳ Генерація голосу...', 'info');
        try {
            const data = await apiCall('POST', '/music/library/generate-tts', result);
            if (data?.success && data.status === 'ready') {
                if (typeof showNotification === 'function') showNotification('✅ Голос створено!', 'success');
                _loadedTabs.library = false; loadLibrary();
            } else if (data?.taskId) {
                if (typeof showNotification === 'function') showNotification('⏳ Генерація... Зачекайте.', 'info');
                _pollGeneration(data.taskId, result.name, result.category, 'elevenlabs');
            } else {
                if (typeof showNotification === 'function') showNotification(data?.error || 'Не вдалося озвучити текст', 'error');
            }
        } catch (err) { if (typeof showNotification === 'function') showNotification(err.message, 'error'); }
    };

    window._openMusicModal = async function() {
        if (typeof formModal !== 'function') return;
        const result = await formModal('🎶 Створити музику', [
            { key: 'prompt', label: 'Опис музики', type: 'textarea', required: true, placeholder: 'Весела фонова музика для дитячого квесту, 90 секунд, без вокалу' },
            { key: 'name', label: 'Назва файлу', placeholder: 'Квестова фонова музика' },
            { key: 'style', label: 'Стиль / настрій', placeholder: 'pop, cinematic, upbeat, kids party' },
            { key: 'instrumental', label: 'Вокал', type: 'select', defaultValue: 'true', options: [
                { value: 'true', label: 'Без вокалу' },
                { value: 'false', label: 'Можна з вокалом' }
            ]},
            { key: 'category', label: 'Категорія', type: 'select', defaultValue: 'music', options: [
                { value: 'music', label: '🎶 Музика' },
                { value: 'atmosphere', label: '🌿 Атмосфера' },
                { value: 'quest', label: '🧩 Квести' },
                { value: 'effects', label: '💥 Ефекти' }
            ]}
        ], { icon: '🎶', okText: 'Згенерувати' });
        if (!result) return;

        if (typeof showNotification === 'function') showNotification('⏳ Створюємо музику...', 'info');
        try {
            const data = await apiCall('POST', '/music/library/generate-music', {
                ...result,
                instrumental: result.instrumental !== 'false'
            });
            if (data?.success && data?.taskId) {
                if (typeof showNotification === 'function') showNotification('⏳ Музика генерується. Я додам її в бібліотеку після готовності.', 'info');
                _pollGeneration(data.taskId, result.name || data.name || 'AI Music', result.category || data.category || 'music', 'suno');
            } else {
                if (typeof showNotification === 'function') showNotification(data?.error || 'Помилка генерації музики', 'error');
            }
        } catch (err) {
            if (typeof showNotification === 'function') showNotification(err.message || 'Помилка генерації музики', 'error');
        }
    };

    function _pollGeneration(taskId, name, category, provider) {
        let attempts = 0;
        let failures = 0;
        let busy = false;
        const stop = (message) => { clearInterval(poll); notify(message, 'error'); };
        const poll = setInterval(async () => {
            if (busy) return;
            attempts++;
            if (attempts > 60) return stop('Генерація зайняла надто багато часу');
            busy = true;
            try {
                const statusUrl = `/music/library/generate-status/${encodeURIComponent(taskId)}${provider ? `?provider=${encodeURIComponent(provider)}` : ''}`;
                const data = await apiCall('GET', statusUrl);
                if (!data || data.success === false) {
                    failures++;
                    if (failures >= 5) stop(`Не вдалося перевірити готовність: ${errorText(data, 'помилка сервера')}`);
                    return;
                }
                failures = 0;
                if (data.done && data.audioUrl) {
                    clearInterval(poll);
                    const apply = await apiCall('POST', '/music/library/apply-generated', { audioUrl: data.audioUrl, name, category, provider });
                    if (apply?.success) {
                        notify(`✅ ${provider === 'suno' ? 'Музику' : 'Голос'} створено!`, 'success');
                        _loadedTabs.library = false; loadLibrary();
                    } else {
                        notify(`Файл створено, але не збережено: ${errorText(apply, 'помилка сервера')}`, 'error');
                    }
                } else if (data.state === 'failed' || data.error) {
                    stop(data.error || '❌ Генерація не вдалась');
                }
            } finally {
                busy = false;
            }
        }, 3000);
    }

    window.SoundPage = { loadLibrary, loadAnnouncements, loadProjects, loadLog };
})();
