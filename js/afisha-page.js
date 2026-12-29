/**
 * afisha-page.js - monthly Afisha workspace: events, materials, layout and publication.
 */
(function initAfishaPage() {
    const MATERIAL_FILE_LIMIT_BYTES = 8 * 1024 * 1024;
    const PUBLIC_TYPES = new Set(['event', 'regular']);
    const GREETING_TYPES = new Set(['greeting', 'birthday']);
    const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

    const state = {
        items: [],
        templates: [],
        editingId: null,
        month: '',
        filterDate: '',
        filterType: 'public',
        selectedId: null,
        materialsByEvent: {},
        materialLoads: new Map(),
        materialDrafts: new Map(),
        materialSaves: new Set()
    };

    const TYPE_META = {
        event: { label: 'Подія', tone: 'event', icon: '🎭' },
        birthday: { label: 'День народження', tone: 'birthday', icon: '🎂' },
        greeting: { label: 'Вітання іменинників', tone: 'birthday', icon: '🎉' },
        regular: { label: 'Постійна', tone: 'regular', icon: '🔁' }
    };

    const MATERIAL_META = {
        note: { label: 'Нотатка', tone: 'note' },
        link: { label: 'Посилання', tone: 'link' },
        file: { label: 'Файл', tone: 'file' }
    };

    function $(id) {
        return document.getElementById(id);
    }

    function esc(value) {
        if (value === null || value === undefined) return '';
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function notify(message, type = 'info') {
        if (typeof showNotification === 'function') showNotification(message, type);
    }

    async function confirmAfishaAction(message, okText = 'Видалити', type = 'danger') {
        if (typeof confirmModal === 'function') {
            return confirmModal(message, { type, okText, cancelText: 'Скасувати' });
        }
        if (typeof customConfirm === 'function') {
            return customConfirm(message, 'Підтвердження');
        }
        notify('Підтвердження недоступне. Оновіть сторінку і повторіть дію.', 'error');
        return false;
    }

    function todayIso() {
        return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());
    }

    const pluralRules = new Intl.PluralRules('uk');
    function plural(count, forms) {
        return `${count} ${forms[pluralRules.select(count)] || forms.many}`;
    }

    function shiftMonth(month, step) {
        const next = new Date(month + '-01T12:00:00Z');
        next.setUTCMonth(next.getUTCMonth() + step);
        return next.toISOString().slice(0, 7);
    }

    function monthLabel(month) {
        if (!MONTH_PATTERN.test(month || '')) return '';
        return new Intl.DateTimeFormat('uk-UA', { month: 'long', year: 'numeric', timeZone: 'Europe/Kyiv' })
            .format(new Date(month + '-01T12:00:00Z')).replace(/\s*р\.$/, '');
    }

    function monthLastDay(month) {
        const next = new Date(shiftMonth(month, 1) + '-01T12:00:00Z');
        next.setUTCDate(0);
        return next.toISOString().slice(0, 10);
    }

    function queryParam(name) {
        return new URLSearchParams(window.location.search).get(name) || '';
    }

    function leadPrefillFromUrl() {
        const leadId = queryParam('leadId') || queryParam('lead');
        const customerName = queryParam('customerName').trim();
        const customerPhone = queryParam('customerPhone').trim();
        const date = (queryParam('eventDate') || queryParam('date')).trim();
        if (!leadId && !customerName && !customerPhone) return null;
        return {
            leadId,
            customerName,
            customerPhone,
            date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : ''
        };
    }

    function applyLeadPrefillToAfishaForm(prefill) {
        if (!prefill) return;
        const title = $('afishaPageTitle');
        const description = $('afishaPageDescription');
        const date = $('afishaPageDate');
        const filterDate = $('afishaFilterDate');
        if (prefill.customerName && title && !title.value) title.value = prefill.customerName;
        if (prefill.date) {
            if (date) date.value = prefill.date;
            if (filterDate) filterDate.value = prefill.date;
            state.filterDate = prefill.date;
        }
        if (description && !description.value) {
            description.value = [
                prefill.leadId ? `Лід №${prefill.leadId}` : '',
                prefill.customerPhone ? `Телефон: ${prefill.customerPhone}` : ''
            ].filter(Boolean).join('\n');
        }
    }

    function getHeaders(withJson = true) {
        if (typeof getAuthHeaders === 'function') return getAuthHeaders(withJson);
        const token = localStorage.getItem('pzp_token');
        const headers = {};
        if (withJson) headers['Content-Type'] = 'application/json';
        if (token) headers.Authorization = `Bearer ${token}`;
        return headers;
    }

    async function parseApiResponse(response) {
        if (!response || (typeof handleAuthError === 'function' && handleAuthError(response))) return null;
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            const err = new Error(data.error || `HTTP ${response.status}`);
            err.status = response.status;
            throw err;
        }
        return response.json();
    }

    async function api(method, path, body = null) {
        const options = { method, headers: getHeaders(method !== 'GET') };
        if (body && method !== 'GET') options.body = JSON.stringify(body);
        return parseApiResponse(await apiFetchWithAuthRetry(`/api${path}`, options));
    }

    async function apiForm(method, path, formData, key) {
        return parseApiResponse(await apiFetchWithAuthRetry(`/api${path}`, {
            method,
            headers: { ...getHeaders(false), 'Idempotency-Key': key },
            body: formData
        }));
    }

    function normalizeEvent(item = {}) {
        return {
            id: item.id,
            date: String(item.date || '').slice(0, 10),
            time: String(item.time || '').slice(0, 5),
            title: item.title || '',
            duration: Number(item.duration || 60),
            type: TYPE_META[item.type] ? item.type : 'event',
            birthdaySlots: Array.isArray(item.birthday_slots) ? item.birthday_slots : [],
            substitutions: Array.isArray(item.substitutions) ? item.substitutions : [],
            description: item.description || '',
            lineIds: [item.line_id, item.second_line_id].filter(Boolean).map(String),
            animatorNames: [[item.line_id, item.line_name], [item.second_line_id, item.second_line_name]]
                .filter(([id]) => id).map(([id, name]) => name || `Лінія ${id}`),
            promotionId: item.promotion_id || null,
            promotionTitle: item.promotion_title || '',
            promotionActive: item.promotion_active,
            templateId: item.template_id || null,
            materialsCount: item.materials_count ?? null
        };
    }

    function normalizeMaterial(item = {}) {
        return {
            id: item.id,
            eventId: item.event_id,
            kind: MATERIAL_META[item.kind] ? item.kind : 'note',
            title: item.title || '',
            description: item.description || '',
            url: item.url || '',
            originalName: item.original_name || '',
            mimeType: item.mime_type || '',
            fileSize: Number(item.file_size || 0),
            uploadedBy: item.uploaded_by || '',
            createdAt: item.created_at || '',
            downloadUrl: item.download_url || ''
        };
    }

    function matchesTypeFilter(item) {
        if (state.filterType === 'all') return true;
        if (!state.filterType || state.filterType === 'public') return PUBLIC_TYPES.has(item.type);
        return item.type === state.filterType;
    }

    function isVisible(item) {
        return (!state.filterDate || item.date === state.filterDate) && matchesTypeFilter(item);
    }

    function visibleItems() {
        return state.items.filter(isVisible).sort((a, b) => `${a.date} ${a.birthdaySlots[0]?.time || a.time}`
            .localeCompare(`${b.date} ${b.birthdaySlots[0]?.time || b.time}`));
    }

    function selectedItem() {
        return state.items.find(item => String(item.id) === String(state.selectedId) && isVisible(item)) || null;
    }

    function selectedMaterials() {
        if (!state.selectedId) return [];
        return state.materialsByEvent[String(state.selectedId)] || [];
    }

    function ensureSelection() {
        const visible = visibleItems();
        if (visible.some(item => String(item.id) === String(state.selectedId))) return false;
        const previous = state.selectedId;
        state.selectedId = visible[0]?.id ?? null;
        return String(previous || '') !== String(state.selectedId || '');
    }

    function typeBadge(type) {
        const meta = TYPE_META[type] || TYPE_META.event;
        return `<span class="afisha-type-badge afisha-type-badge--${esc(meta.tone)}">${esc(meta.icon)} ${esc(meta.label)}</span>`;
    }

    function materialBadge(kind) {
        const meta = MATERIAL_META[kind] || MATERIAL_META.note;
        return `<span class="afisha-material-badge afisha-material-badge--${esc(meta.tone)}">${esc(meta.label)}</span>`;
    }

    function formatDuration(item) {
        if (item.type === 'birthday') return '15 хв';
        return `${Number(item.duration || 60)} хв`;
    }

    function birthdaySchedule(item) {
        if (!item.birthdaySlots.length && item.type !== 'birthday') return `${esc(item.time)} · ${esc(formatDuration(item))}`;
        const slots = item.birthdaySlots.length ? item.birthdaySlots : [
            { time: '14:00', mode: 'auto' }, { time: '18:00', mode: 'auto' }
        ];
        return slots.map(slot => {
            const end = Number(slot.time.slice(0, 2)) * 60 + Number(slot.time.slice(3, 5)) + 15;
            const endTime = `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
            return `${esc(slot.time)}–${esc(endTime)} · ${slot.mode === 'manual' ? 'Вручну' : 'Авто'}${slot.conflict ? ' · Конфлікт' : ''}`;
        }).join(' / ');
    }

    function renderAfishaSubstitutions(item) {
        return item.substitutions.map(({ id, slotKey, state, animatorName }) => {
            const parts = String(slotKey || '').split(':');
            const role = parts.at(-1);
            if (!id || !['primary', 'second'].includes(role) || !['active', 'completed'].includes(state)) return '';
            const slot = item.birthdaySlots.find(entry => entry.key === (parts.length === 2 ? parts[0] : 'single'));
            if (parts.length === 2 && !slot) return '';
            const time = slot ? `${esc(slot.time)} · ` : '';
            const assignment = role === 'second' ? 'другий аніматор' : 'основний аніматор';
            const status = state === 'completed' ? 'завершено' : 'погоджено';
            return `<span class="afisha-substitution">${time}${assignment}: ${esc(animatorName)} · Підміна №${esc(id)} · ${status}</span>`;
        }).join('');
    }

    function renderAnimatorSummary(item, noAssignment) {
        if (!item.animatorNames.length) return noAssignment;
        const label = item.birthdaySlots.length && item.substitutions.some(claim => String(claim.slotKey).includes(':'))
            ? 'Аніматори за основним розкладом' : 'Аніматори';
        return `${label}: ${item.animatorNames.map(esc).join(', ')}`;
    }

    function formatFileSize(size) {
        const bytes = Number(size || 0);
        if (!bytes) return '';
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    function greetingItems() {
        return state.items.filter(item => GREETING_TYPES.has(item.type)
            && (!state.filterDate || item.date === state.filterDate));
    }

    function renderGreetingSummary() {
        const container = $('afishaGreetingSummary');
        if (!container) return;
        const greetings = greetingItems();
        const showingGreetings = GREETING_TYPES.has(state.filterType);
        if (!greetings.length || state.filterType === 'all') {
            container.classList.add('hidden');
            container.innerHTML = '';
            return;
        }
        const days = new Set(greetings.map(item => item.date)).size;
        const conflicts = greetings.filter(item => item.birthdaySlots.some(slot => slot.conflict)).length;
        container.classList.remove('hidden');
        container.innerHTML = `
            <div>
                <strong>🎉 Вітання іменинників</strong>
                <span>${esc(plural(greetings.length, { one: 'запис', few: 'записи', many: 'записів' }))} · ${esc(plural(days, { one: 'день', few: 'дні', many: 'днів' }))}${conflicts ? ` · <b class="afisha-greeting-conflict">конфліктів часу: ${esc(conflicts)}</b>` : ''}</span>
            </div>
            <button type="button" class="btn-page-secondary" data-greeting-toggle aria-pressed="${showingGreetings ? 'true' : 'false'}">
                ${showingGreetings ? 'Повернутися до подій' : 'Показати вітання'}
            </button>
        `;
    }

    function renderStats() {
        const publicItems = state.items.filter(item => PUBLIC_TYPES.has(item.type));
        const today = publicItems.filter(item => item.date === todayIso()).length;
        const days = new Set(publicItems.map(item => item.date)).size;
        const currentMaterials = selectedMaterials().length;
        const container = $('afishaStats');
        if (!container) return;
        container.innerHTML = [
            ['Подій афіші', publicItems.length],
            ['Днів з подіями', days],
            ['Сьогодні', today],
            ['Матеріалів у події', currentMaterials]
        ].map(([label, value]) => `
            <div class="afisha-stat-card">
                <span>${esc(label)}</span>
                <strong>${esc(value)}</strong>
            </div>
        `).join('');
    }

    function renderList() {
        const container = $('afishaPageList');
        if (!container) return;
        const items = visibleItems();
        if (!items.length) {
            container.innerHTML = `<div class="empty-state">${state.filterType === 'public'
                ? `У ${esc(monthLabel(state.month))} подій афіші ще немає. Додайте розклад або нову подію.`
                : 'Записів за цим фільтром немає. Змініть фільтр або день.'}</div>`;
            return;
        }
        if (GREETING_TYPES.has(state.filterType)) {
            container.innerHTML = renderGreetingDays(items);
            return;
        }
        container.innerHTML = items.map(item => {
            const materialsCount = state.materialsByEvent[String(item.id)]?.length ?? item.materialsCount;
            const isActive = String(item.id) === String(state.selectedId);
            return `
                <article class="afisha-page-item ${isActive ? 'is-active' : ''}" data-afisha-id="${esc(item.id)}">
                    <button type="button" class="afisha-event-select" data-afisha-action="select" data-id="${esc(item.id)}" aria-pressed="${isActive ? 'true' : 'false'}">
                        ${window.EventCards.renderEventCardImage(item, { modifier: 'compact' })}
                        <div class="afisha-item-main">
                            <div class="afisha-item-topline">
                                ${typeBadge(item.type)}
                                <span>${esc(item.date)} · ${birthdaySchedule(item)}</span>
                            </div>
                            <h3>${esc(item.title)}</h3>
                            ${item.description ? `<p>${esc(item.description)}</p>` : ''}
                            <div class="afisha-item-meta">
                                <span>${renderAnimatorSummary(item, 'Без аніматора')}</span>
                                ${renderAfishaSubstitutions(item)}
                                ${item.promotionId ? `<span>${item.promotionActive === false ? 'Архівована акція' : 'Акція'}: ${esc(item.promotionTitle || `#${item.promotionId}`)}</span>` : ''}
                                ${materialsCount === null ? '' : `<span>Папка: ${esc(materialsCount)}</span>`}
                                ${item.templateId ? `<span>${esc(templateLabel(item.templateId))}</span>` : ''}
                            </div>
                        </div>
                    </button>
                    <div class="afisha-item-actions">
                        <button type="button" data-afisha-action="tasks" data-id="${esc(item.id)}">Задачі</button>
                        <button type="button" data-afisha-action="edit" data-id="${esc(item.id)}">Редагувати</button>
                    </div>
                </article>
            `;
        }).join('');
    }

    function templateLabel(templateId) {
        const template = state.templates.find(tpl => String(tpl.id) === String(templateId));
        return template?.title ? `Шаблон: ${template.title}` : 'Створено з шаблону';
    }

    function renderGreetingDays(items) {
        const days = new Map();
        items.forEach(item => {
            if (!days.has(item.date)) days.set(item.date, []);
            days.get(item.date).push(item);
        });
        return [...days].map(([date, rows]) => `
            <section class="afisha-greeting-day">
                <h3>${esc(date)}</h3>
                ${rows.map(item => `
                    <article class="afisha-page-item afisha-greeting-row ${String(item.id) === String(state.selectedId) ? 'is-active' : ''}" data-afisha-id="${esc(item.id)}">
                        <button type="button" class="afisha-event-select" data-afisha-action="select" data-id="${esc(item.id)}" aria-pressed="${String(item.id) === String(state.selectedId) ? 'true' : 'false'}">
                            <div class="afisha-item-main">
                                <strong>${esc(item.title)}</strong>
                                <span>${birthdaySchedule(item)} · ${renderAnimatorSummary(item, 'Без аніматора')}</span>
                                ${renderAfishaSubstitutions(item)}
                            </div>
                        </button>
                        <div class="afisha-item-actions">
                            <button type="button" data-afisha-action="edit" data-id="${esc(item.id)}">Редагувати</button>
                        </div>
                    </article>
                `).join('')}
            </section>
        `).join('');
    }

    function renderTemplates() {
        const container = $('afishaTemplateList');
        if (!container) return;
        if (!state.templates.length) {
            container.innerHTML = '<div class="empty-state compact">Шаблонів ще немає.</div>';
            return;
        }
        const labels = {
            daily: 'щодня',
            weekdays: 'будні',
            weekends: 'вихідні',
            weekly: 'щосуботи',
            custom: 'свої дні'
        };
        container.innerHTML = state.templates.map(tpl => `
            <article class="afisha-template-item" data-template-id="${esc(tpl.id)}">
                <div>
                    <strong>${esc(tpl.title)}</strong>
                    <span>${esc(tpl.time?.slice(0, 5) || '')} · ${esc(tpl.duration || 60)} хв · ${esc(labels[tpl.recurrence_pattern] || tpl.recurrence_pattern || 'weekly')}</span>
                </div>
                <button type="button" data-template-action="delete" data-id="${esc(tpl.id)}">Видалити</button>
            </article>
        `).join('');
    }

    function renderEventWorkspace() {
        const container = $('afishaEventWorkspace');
        if (!container) return;
        const item = selectedItem();
        if (!item) {
            container.innerHTML = `
                <div class="afisha-empty-workspace">
                    <span>Обрана подія</span>
                    <h2>Оберіть подію або створіть нову</h2>
                    <p>Після вибору тут зʼявляться деталі події, генерація задач і папка матеріалів.</p>
                </div>
            `;
            return;
        }
        const materials = selectedMaterials();
        container.innerHTML = `
            <article class="afisha-event-hero-card">
                ${window.EventCards.renderEventCardImage(item, { modifier: 'workspace' })}
                <div class="afisha-event-hero-main">
                    <div class="afisha-item-topline">
                        ${typeBadge(item.type)}
                        <span>${esc(item.date)} · ${birthdaySchedule(item)}</span>
                    </div>
                    <h2>${esc(item.title)}</h2>
                    ${item.description ? `<p>${esc(item.description)}</p>` : '<p>Опис для команди ще не додано.</p>'}
                    <div class="afisha-event-facts">
                        <span>Папка матеріалів: ${state.materialLoads.has(String(item.id)) ? 'оновлюється' : materials.length}</span>
                        <span>${renderAnimatorSummary(item, 'Аніматорів не призначено')}</span>
                        ${renderAfishaSubstitutions(item)}
                        ${item.promotionId ? `<span>${item.promotionActive === false ? 'Архівована акція' : 'Акція'}: ${esc(item.promotionTitle || `#${item.promotionId}`)}</span>` : ''}
                        <span>${item.templateId ? esc(templateLabel(item.templateId)) : 'Додано вручну'}</span>
                    </div>
                </div>
                <div class="afisha-event-actions">
                    <a class="btn-page-secondary" href="/?timelineView=animators&amp;date=${encodeURIComponent(item.date)}">Відкрити на таймлайні</a>
                    <button type="button" class="btn-page-secondary" data-afisha-action="tasks" data-id="${esc(item.id)}">Згенерувати задачі</button>
                    <button type="button" class="btn-page-secondary" data-afisha-action="edit" data-id="${esc(item.id)}">Редагувати</button>
                    <button type="button" class="btn-page-secondary" data-afisha-action="delete" data-id="${esc(item.id)}">Видалити</button>
                </div>
            </article>
            <div class="afisha-date-actions">
                <button type="button" class="btn-page-secondary" id="afishaDistributeBtn">Розподілити по аніматорах</button>
                <button type="button" class="btn-page-secondary" id="afishaUndistributeBtn">Скинути розподіл</button>
            </div>
        `;
        $('afishaDistributeBtn')?.addEventListener('click', () => distribute(false));
        $('afishaUndistributeBtn')?.addEventListener('click', () => distribute(true));
    }

    // Drafts stay in this tab. Keep the original file input so a selection survives switching events.
    function rememberMaterialDraft() {
        const id = $('afishaMaterialForm').dataset.eventId;
        if (!id) return;
        const draft = {
            kind: $('afishaMaterialKind').value,
            name: $('afishaMaterialName').value,
            description: $('afishaMaterialDescription').value,
            url: $('afishaMaterialUrl').value,
            fileInput: $('afishaMaterialFile')
        };
        state.materialDrafts.set(id, draft);
        return draft;
    }

    function bindMaterialDraft(form, id) {
        if (form.dataset.eventId === id) return;
        const draft = state.materialDrafts.get(id);
        const file = $('afishaMaterialFile');
        const nextFile = draft?.fileInput || file.cloneNode(false);
        if (!draft) nextFile.value = '';
        file.replaceWith(nextFile);
        form.dataset.eventId = id;
        $('afishaMaterialKind').value = draft?.kind || 'note';
        $('afishaMaterialName').value = draft?.name || '';
        $('afishaMaterialDescription').value = draft?.description || '';
        $('afishaMaterialUrl').value = draft?.url || '';
        syncMaterialMode();
    }

    function renderMaterials() {
        const title = $('afishaMaterialTitle');
        const list = $('afishaMaterialList');
        const form = $('afishaMaterialForm');
        const reload = $('afishaReloadMaterialsBtn');
        if (!list || !form) return;

        const item = selectedItem();
        const id = item ? String(item.id) : '';
        bindMaterialDraft(form, id);
        for (const control of form.elements) {
            control.disabled = !item || (control.type === 'submit' && state.materialSaves.has(id));
        }
        if (reload) reload.disabled = !item;

        if (!item) {
            if (title) title.textContent = 'Матеріали';
            list.innerHTML = '<div class="empty-state compact">Оберіть подію, щоб відкрити її папку матеріалів.</div>';
            return;
        }

        if (title) title.textContent = `Матеріали: ${item.title}`;
        if (state.materialLoads.has(String(item.id))) {
            list.innerHTML = '<div class="empty-state compact">Оновлюємо папку матеріалів...</div>';
            return;
        }

        const materials = selectedMaterials();
        if (!materials.length) {
            list.innerHTML = '<div class="empty-state compact">У цій події ще немає матеріалів. Додайте нотатку, посилання або файл.</div>';
            return;
        }

        list.innerHTML = materials.map(material => `
            <article class="afisha-material-item" data-material-id="${esc(material.id)}">
                <div>
                    <div class="afisha-material-topline">
                        ${materialBadge(material.kind)}
                        ${material.fileSize ? `<span>${esc(formatFileSize(material.fileSize))}</span>` : ''}
                        ${material.uploadedBy ? `<span>${esc(material.uploadedBy)}</span>` : ''}
                    </div>
                    <h3>${esc(material.title)}</h3>
                    ${material.description ? `<p>${esc(material.description)}</p>` : ''}
                    ${material.kind === 'link' && material.url ? `<a href="${esc(material.url)}" target="_blank" rel="noopener">Відкрити посилання</a>` : ''}
                    ${material.kind === 'file' && material.downloadUrl ? `<button type="button" class="afisha-material-download" data-material-action="download" data-id="${esc(material.id)}">Завантажити ${esc(material.originalName || 'файл')}</button>` : ''}
                </div>
                <button type="button" data-material-action="delete" data-id="${esc(material.id)}">Видалити</button>
            </article>
        `).join('');
    }

    function renderAll() {
        ensureSelection();
        renderStats();
        renderGreetingSummary();
        renderList();
        renderTemplates();
        renderEventWorkspace();
        renderMaterials();
        syncMaterialMode();
    }

    async function loadMaterials(eventId) {
        if (!eventId) return;
        const id = String(eventId);
        const request = Symbol();
        state.materialLoads.set(id, request);
        renderStats();
        renderMaterials();
        try {
            const result = await api('GET', `/afisha/${encodeURIComponent(eventId)}/materials`);
            if (state.materialLoads.get(id) !== request) return;
            state.materialsByEvent[id] = Array.isArray(result?.materials)
                ? result.materials.map(normalizeMaterial)
                : [];
        } catch (err) {
            if (state.materialLoads.get(id) === request && id === String(state.selectedId)) {
                notify(`Не вдалося завантажити матеріали: ${err.message}`, 'error');
            }
        } finally {
            if (state.materialLoads.get(id) === request) {
                state.materialLoads.delete(id);
                if (id === String(state.selectedId)) renderAll();
            }
        }
    }

    let loadSequence = 0;
    async function loadData({ selectId } = {}) {
        const sequence = ++loadSequence;
        const query = new URLSearchParams({ includeSubstitutions: 'true', month: state.month });
        try {
            const [items, templates] = await Promise.all([
                api('GET', '/afisha?' + query),
                api('GET', '/afisha/templates/list')
            ]);
            if (sequence !== loadSequence) return;
            state.items = Array.isArray(items) ? items.map(normalizeEvent) : [];
            state.templates = Array.isArray(templates) ? templates : [];
            if (selectId) state.selectedId = selectId;
            const selectionChanged = ensureSelection();
            renderAll();
            if (state.selectedId && (selectionChanged || !state.materialsByEvent[String(state.selectedId)])) {
                await loadMaterials(state.selectedId);
            }
        } catch (err) {
            if (sequence !== loadSequence) return;
            state.items = [];
            renderAll();
            console.error('[afisha-page] load failed', err);
            notify(`Не вдалося завантажити афішу: ${err.message}`, 'error');
            $('afishaPageList').innerHTML = '<div class="empty-state">Не вдалося завантажити афішу. Спробуйте оновити сторінку.</div>';
        }
    }

    function resetForm() {
        state.editingId = null;
        $('afishaPageEditId').value = '';
        $('afishaPageTitle').value = '';
        $('afishaPageDescription').value = '';
        $('afishaPageDuration').value = '60';
        $('afishaPageType').value = 'event';
        $('afishaFormKicker').textContent = 'Нова подія';
        $('afishaFormTitle').textContent = 'Додати подію';
        $('afishaPageSubmitBtn').textContent = 'Додати подію';
        $('afishaCancelEditBtn').classList.add('hidden');
        syncTypeUi();
    }

    function collectFormPayload() {
        const type = $('afishaPageType').value;
        const duration = GREETING_TYPES.has(type) ? 15 : $('afishaPageDuration').valueAsNumber;
        return {
            type,
            date: $('afishaPageDate').value,
            time: $('afishaPageTime').value,
            duration,
            title: $('afishaPageTitle').value.trim(),
            description: $('afishaPageDescription').value.trim()
        };
    }

    async function submitEvent(event) {
        event.preventDefault();
        const payload = collectFormPayload();
        if (!payload.date || !payload.time || !payload.title) {
            notify('Заповніть дату, час і назву події', 'error');
            return;
        }
        if (!PUBLIC_TYPES.has(payload.type) && !GREETING_TYPES.has(payload.type)) {
            return notify('Оберіть тип події', 'error');
        }
        const [hour, minute] = payload.time.split(':').map(Number);
        if (!Number.isInteger(payload.duration) || payload.duration <= 0 || hour * 60 + minute + payload.duration > 1440) {
            return notify('Вкажіть додатну тривалість у хвилинах. Подія має завершитися до кінця доби.', 'error');
        }
        try {
            let savedId = state.editingId;
            if (state.editingId) {
                await api('PUT', `/afisha/${encodeURIComponent(state.editingId)}`, payload);
                notify('Подію оновлено', 'success');
            } else {
                const result = await api('POST', '/afisha', payload);
                savedId = result?.item?.id || null;
                notify('Подію додано в афішу', 'success');
            }
            resetForm();
            if (!payload.date.startsWith(state.month)) changeMonth(payload.date.slice(0, 7));
            if (payload.type !== 'event' && payload.type !== 'regular' && state.filterType === 'public') {
                state.filterType = 'all';
                $('afishaFilterType').value = 'all';
            }
            await loadData({ selectId: savedId });
        } catch (err) {
            notify(`Не вдалося зберегти подію: ${err.message}`, 'error');
        }
    }

    function startEdit(id) {
        const item = state.items.find(entry => String(entry.id) === String(id));
        if (!item) return;
        state.selectedId = item.id;
        state.editingId = item.id;
        $('afishaPageEditId').value = item.id;
        $('afishaPageType').value = item.type;
        $('afishaPageDate').value = item.date;
        $('afishaPageTime').value = item.time;
        $('afishaPageDuration').value = item.duration || 60;
        $('afishaPageTitle').value = item.title;
        $('afishaPageDescription').value = item.description || '';
        $('afishaFormKicker').textContent = 'Редагування';
        $('afishaFormTitle').textContent = 'Оновити подію';
        $('afishaPageSubmitBtn').textContent = 'Зберегти зміни';
        $('afishaCancelEditBtn').classList.remove('hidden');
        syncTypeUi();
        renderAll();
        // The form sits at the bottom of the page: bring it into view, not the page top.
        $('afishaPageTitle').focus({ preventScroll: true });
        $('afishaPageForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    async function deleteEvent(id) {
        if (!(await confirmAfishaAction('Видалити цю подію з афіші?'))) return;
        try {
            await api('DELETE', `/afisha/${encodeURIComponent(id)}`);
            notify('Подію видалено', 'success');
            if (String(state.selectedId) === String(id)) state.selectedId = null;
            delete state.materialsByEvent[String(id)];
            state.materialDrafts.delete(String(id));
            state.materialLoads.delete(String(id));
            renderMaterials();
            await loadData();
        } catch (err) {
            notify(`Не вдалося видалити: ${err.message}`, 'error');
        }
    }

    async function generateTasks(id) {
        const item = state.items.find(entry => String(entry.id) === String(id));
        const label = item ? `«${item.title}» (${item.date})` : 'цієї події';
        if (!(await confirmAfishaAction(`Створити задачі команді для ${label}?`, 'Створити задачі', 'warning'))) return;
        try {
            const result = await api('POST', `/afisha/${encodeURIComponent(id)}/generate-tasks`);
            notify(`Задачі створено: ${result?.count || result?.tasks?.length || 0}`, 'success');
        } catch (err) {
            if (err.status === 409) notify('Задачі для цієї події вже створені', 'warning');
            else notify(`Не вдалося створити задачі: ${err.message}`, 'error');
        }
    }

    async function selectEvent(id) {
        state.selectedId = id;
        renderAll();
        if (!state.materialsByEvent[String(id)]) await loadMaterials(id);
    }

    function handleListClick(event) {
        const button = event.target.closest('[data-afisha-action]');
        if (!button) return;
        const id = button.dataset.id;
        if (button.dataset.afishaAction === 'select') selectEvent(id);
        if (button.dataset.afishaAction === 'edit') startEdit(id);
        if (button.dataset.afishaAction === 'delete') deleteEvent(id);
        if (button.dataset.afishaAction === 'tasks') generateTasks(id);
    }

    async function distribute(reset = false) {
        const item = selectedItem();
        const date = state.filterDate || item?.date || $('afishaFilterDate').value || $('afishaPageDate').value;
        if (!date) {
            notify('Оберіть дату для розподілу', 'error');
            return;
        }
        // Both actions change every event of the day, not only the selected one.
        const dayItems = state.items.filter(entry => entry.date === date
            && (reset ? entry.lineIds.length : !entry.lineIds.length && entry.type !== 'birthday'));
        const known = date.startsWith(state.month) ? ` (${dayItems.length})` : '';
        const confirmed = await confirmAfishaAction(reset
            ? `Скинути всі призначення аніматорів за ${date}?\nПодій з аніматором${known}. Зніме й ті, кого призначили вручну, та поверне початковий час.`
            : `Розподілити аніматорів на ${date}?\nПодій без аніматора${known}. Їхній час може зсунутися.`,
        reset ? 'Скинути' : 'Розподілити', reset ? 'danger' : 'warning');
        if (!confirmed) return;
        try {
            const path = reset ? `/afisha/undistribute/${encodeURIComponent(date)}` : `/afisha/distribute/${encodeURIComponent(date)}`;
            const result = await api('POST', path);
            notify(reset ? `Розподіл скинуто: ${result?.reset || 0}`
                : `Розподіл виконано: ${result?.distribution?.length || 0}${result?.unassigned ? `; ${result.unassigned} залишено без аніматора через зайнятий час` : ''}`, 'success');
            await loadData();
        } catch (err) {
            notify(`Розподіл не виконано: ${err.message}`, 'error');
        }
    }

    function exportCsv() {
        const rows = visibleItems();
        if (!rows.length) return notify('Немає подій для експорту', 'warning');
        const csv = ['date;time;duration;title;description;type']
            .concat(rows.map(item => [
                item.date,
                item.time,
                item.duration,
                item.title,
                item.description,
                item.type
            ].map(value => `"${String(value || '').replace(/"/g, '""')}"`).join(';')))
            .join('\n');
        // The BOM lets Excel on Windows read Cyrillic correctly.
        const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
        const filename = `afisha-${state.filterDate || state.month}.csv`;
        const touchWindow = typeof openTouchDownloadWindow === 'function'
            ? openTouchDownloadWindow('Afisha CSV')
            : null;
        saveBlob(blob, filename, touchWindow, 'CSV підготовлено');
    }

    async function submitTemplate(event) {
        event.preventDefault();
        const payload = {
            title: $('afishaTplTitle').value.trim(),
            time: $('afishaTplTime').value,
            duration: $('afishaTplType').value === 'greeting' ? 15 : Number($('afishaTplDuration').value || 60),
            recurrence_pattern: $('afishaTplPattern').value || 'weekly',
            recurrence_days: $('afishaTplDays').value.trim() || null,
            type: $('afishaTplType').value
        };
        if (!payload.title || !payload.time) return notify('Заповніть назву і час шаблону', 'error');
        try {
            await api('POST', '/afisha/templates', payload);
            $('afishaTemplateForm').reset();
            $('afishaTplTime').value = '12:00';
            $('afishaTplDuration').value = '60';
            $('afishaTplDuration').disabled = false;
            $('afishaTplDays').classList.add('hidden');
            notify('Шаблон додано', 'success');
            await loadData();
        } catch (err) {
            notify(`Не вдалося створити шаблон: ${err.message}`, 'error');
        }
    }

    async function handleTemplateClick(event) {
        const button = event.target.closest('[data-template-action]');
        if (!button) return;
        if (button.dataset.templateAction !== 'delete') return;
        if (!(await confirmAfishaAction('Видалити шаблон афіші?'))) return;
        try {
            await api('DELETE', `/afisha/templates/${encodeURIComponent(button.dataset.id)}`);
            notify('Шаблон видалено', 'success');
            await loadData();
        } catch (err) {
            notify(`Не вдалося видалити шаблон: ${err.message}`, 'error');
        }
    }

    function syncTypeUi() {
        const isBirthday = $('afishaPageType').value === 'birthday';
        const isGreeting = $('afishaPageType').value === 'greeting';
        const existingGreeting = state.editingId && state.items.find(item => String(item.id) === String(state.editingId))?.birthdaySlots.length;
        $('afishaPageDuration').disabled = isBirthday || isGreeting;
        if (isBirthday || isGreeting) $('afishaPageDuration').value = '15';
        $('afishaPageTime').disabled = isBirthday || Boolean(existingGreeting);
        if (isBirthday && !state.editingId) $('afishaPageTime').value = '14:00';
        const hint = $('afishaBirthdayTimeHint');
        if (hint) {
            hint.classList.toggle('hidden', !isBirthday && !isGreeting && !existingGreeting);
            hint.textContent = isGreeting || (existingGreeting && !isBirthday)
                ? 'Час цього 15-хвилинного вітання змінюється на таймлайні: вручну або автоматично.'
                : 'Обидва 15-хвилинні вітання мають окремий час. Змінюйте їх на таймлайні.';
        }
        $('afishaPageTitle').placeholder = isBirthday ? "Ім'я іменинника" : 'Назва події';
    }

    function syncMaterialMode() {
        const kind = $('afishaMaterialKind')?.value || 'note';
        $('afishaMaterialUrlWrap')?.classList.toggle('hidden', kind !== 'link');
        $('afishaMaterialFileWrap')?.classList.toggle('hidden', kind !== 'file');
    }

    const pendingFiles = new Map();

    async function materialReceipt(item, file, title, description) {
        // Persist only a fingerprint and a per-operation key, not file or form data.
        const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
            value => value.toString(16).padStart(2, '0')).join('');
        const data = [window.AppState?.currentUser?.id, window.TimelineMarketing?.context?.(), item.id,
            title, description, file.name, await digest(await file.arrayBuffer())];
        const slot = 'afisha-file:' + await digest(new TextEncoder().encode(JSON.stringify(data)));
        let entry = pendingFiles.get(slot);
        try { entry ||= JSON.parse(sessionStorage.getItem(slot)); } catch (_) {}
        if (!(entry?.expires > Date.now())) entry = { key: crypto.randomUUID(), expires: Date.now() + 86400000 };
        pendingFiles.set(slot, entry);
        try { sessionStorage.setItem(slot, JSON.stringify(entry)); } catch (_) {}
        return {
            key: entry.key,
            clear() {
                pendingFiles.delete(slot);
                try { sessionStorage.removeItem(slot); } catch (_) {}
            }
        };
    }

    async function submitMaterial(event) {
        event.preventDefault();
        const item = selectedItem();
        const id = event.currentTarget.dataset.eventId;
        if (!item || String(item.id) !== id) return notify('Спочатку оберіть подію', 'error');
        if (state.materialSaves.has(id)) return;

        const draft = rememberMaterialDraft();
        const kind = draft.kind;
        const file = draft.fileInput.files?.[0] || null;
        let title = draft.name.trim();
        if (kind === 'file' && !title && file) title = file.name;
        const description = draft.description.trim();
        const url = draft.url.trim();

        if (!title) return notify('Назва матеріалу обовʼязкова', 'error');
        if (kind === 'link' && !url) return notify('Для посилання потрібен URL', 'error');
        if (kind === 'file' && !file) return notify('Додайте файл матеріалу', 'error');
        if (file && file.size > MATERIAL_FILE_LIMIT_BYTES) return notify('Матеріал завеликий. Максимум 8 МБ', 'error');

        state.materialSaves.add(id);
        $('afishaMaterialSubmitBtn').disabled = true;
        try {
            let result;
            let receipt;
            if (kind === 'file') {
                receipt = await materialReceipt(item, file, title, description);
                if (String(selectedItem()?.id) !== id || state.materialDrafts.get(id) !== draft) {
                    return notify('Форма змінилася. Перевірте подію та файл.', 'error');
                }
                const form = new FormData();
                form.append('title', title);
                form.append('description', description);
                form.append('file', file);
                result = await apiForm('POST', `/afisha/${encodeURIComponent(id)}/materials/upload`, form, receipt.key);
            } else {
                result = await api('POST', `/afisha/${encodeURIComponent(id)}/materials`, { kind, title, description, url });
            }
            if (!result?.success || String(result.material?.event_id) !== id) {
                throw new Error('Немає підтвердження збереження для цієї події. Перевірте папку.');
            }
            receipt?.clear();
            // A late response must not clear another event or a newer revision of this draft.
            if (state.materialDrafts.get(id) === draft) {
                state.materialDrafts.delete(id);
                const form = $('afishaMaterialForm');
                if (form.dataset.eventId === id) {
                    form.reset();
                    syncMaterialMode();
                }
            }
            notify(`Матеріал додано в папку події «${item.title}»`, 'success');
            await loadMaterials(id);
        } catch (err) {
            if (kind === 'file' && (!err.status || err.status >= 500)) {
                return notify('Збереження не підтверджено. Повторіть додавання того самого файла.', 'error');
            }
            notify(`Не вдалося додати матеріал: ${err.message}`, 'error');
        } finally {
            state.materialSaves.delete(id);
            renderMaterials();
        }
    }

    function saveBlob(blob, filename, touchWindow, successMessage) {
        if (typeof finishBlobDownload === 'function') {
            finishBlobDownload(blob, filename, { touchWindow, successMessage });
            return;
        }
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
    }

    // The download route requires the auth header, which a plain link cannot send.
    async function downloadMaterial(materialId) {
        const material = selectedMaterials().find(entry => String(entry.id) === String(materialId));
        if (!material?.downloadUrl) return;
        const touchWindow = typeof openTouchDownloadWindow === 'function'
            ? openTouchDownloadWindow('Матеріал афіші')
            : null;
        try {
            const response = await apiFetchWithAuthRetry(material.downloadUrl, { headers: getHeaders(false) });
            if (!response?.ok) {
                const data = await response?.json().catch(() => ({}));
                throw new Error(data?.error || `HTTP ${response?.status}`);
            }
            saveBlob(await response.blob(), material.originalName || material.title || 'file', touchWindow, 'Файл підготовлено');
        } catch (err) {
            touchWindow?.close?.();
            notify(`Не вдалося завантажити файл: ${err.message}`, 'error');
        }
    }

    // Ignores repeated submits until the first request has finished.
    function submitOnce(handler, buttonSelector) {
        let busy = false;
        return async event => {
            event.preventDefault();
            if (busy) return;
            busy = true;
            const button = document.querySelector(buttonSelector);
            if (button) button.disabled = true;
            try {
                await handler(event);
            } finally {
                busy = false;
                if (button) button.disabled = false;
            }
        };
    }

    async function handleMaterialClick(event) {
        const button = event.target.closest('[data-material-action]');
        if (!button) return;
        const item = selectedItem();
        if (!item) return;
        if (button.dataset.materialAction === 'download') return downloadMaterial(button.dataset.id);
        if (button.dataset.materialAction !== 'delete') return;
        if (!(await confirmAfishaAction('Видалити матеріал з папки події?'))) return;
        try {
            await api('DELETE', `/afisha/${encodeURIComponent(item.id)}/materials/${encodeURIComponent(button.dataset.id)}`);
            notify('Матеріал видалено', 'success');
            await loadMaterials(item.id);
        } catch (err) {
            notify(`Не вдалося видалити матеріал: ${err.message}`, 'error');
        }
    }

    function syncMonthUi() {
        const input = $('afishaMonth');
        if (input) input.value = state.month;
        const label = $('afishaMonthLabel');
        if (label) label.textContent = monthLabel(state.month);
        const filterDate = $('afishaFilterDate');
        if (filterDate) {
            filterDate.min = state.month + '-01';
            filterDate.max = monthLastDay(state.month);
            filterDate.value = state.filterDate;
        }
        const url = new URL(window.location.href);
        url.searchParams.set('month', state.month);
        url.searchParams.delete('date');
        if (state.filterDate) url.searchParams.set('date', state.filterDate);
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }

    function changeMonth(month) {
        if (!MONTH_PATTERN.test(month || '') || month === state.month) {
            syncMonthUi();
            return;
        }
        if (monthWorkspace && !monthWorkspace.setMonth(month)) {
            notify('Збережіть або приберіть вибране зображення афіші, а потім змініть місяць.', 'warning');
            syncMonthUi();
            return;
        }
        state.month = month;
        state.filterDate = '';
        state.selectedId = null;
        state.items = [];
        renderAll();
        const date = $('afishaPageDate');
        if (date && !state.editingId && !String(date.value).startsWith(month)) {
            date.value = month === todayIso().slice(0, 7) ? todayIso() : month + '-01';
        }
        syncMonthUi();
        loadData();
    }

    // Phones only (see css/pages-afisha.css): the constructor starts folded so the event list is reachable.
    function setMonthCardExpanded(expanded) {
        $('afishaMonthCard')?.classList.toggle('is-expanded', expanded);
        const toggle = $('afishaMonthToggle');
        if (!toggle) return;
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.textContent = expanded ? 'Згорнути' : 'Розгорнути';
    }

    let monthWorkspace = null;
    function mountMonthWorkspace() {
        const host = $('afishaMonthWorkspace');
        const card = $('afishaMonthCard');
        const M = window.TimelineMarketing;
        if (!host || !card || !M || !window.AfishaMonthWorkspace) return;
        if (!M.writable('manage_settings') && !M.writable('edit_booking')) return;
        monthWorkspace = window.AfishaMonthWorkspace.mount(host, {
            month: state.month,
            showMonthNav: false,
            onScheduleChanged: () => loadData()
        });
        const tabs = monthWorkspace.tabs();
        card.classList.remove('hidden');
        if (!tabs.includes('layout')) $('afishaMonthCardTitle').textContent = 'Розклад місяця';
        $('afishaFocusImportBtn')?.classList.toggle('hidden', !tabs.includes('schedule'));
    }

    function handleFilterChange(event) {
        if (event.target.id === 'afishaFilterDate') {
            const value = event.target.value;
            // WebKit delays change until blur. Apply complete dates immediately, without loading a partially typed month.
            if (value === state.filterDate || (event.type === 'input' && !event.target.validity.valid)) return;
            if (value && !value.startsWith(state.month)) {
                changeMonth(value.slice(0, 7));
                if (!value.startsWith(state.month)) return;
            }
            state.filterDate = value;
            syncMonthUi();
        }
        if (event.target.id === 'afishaFilterType') state.filterType = event.target.value || 'public';
        const changed = ensureSelection();
        renderAll();
        if (changed && state.selectedId && !state.materialsByEvent[String(state.selectedId)]) {
            loadMaterials(state.selectedId);
        }
    }

    function bindEvents() {
        $('afishaPageForm')?.addEventListener('submit', submitOnce(submitEvent, '#afishaPageSubmitBtn'));
        $('afishaPageType')?.addEventListener('change', syncTypeUi);
        $('afishaCancelEditBtn')?.addEventListener('click', resetForm);
        $('afishaRefreshBtn')?.addEventListener('click', loadData);
        $('afishaFocusCreateBtn')?.addEventListener('click', () => {
            resetForm();
            $('afishaPageTitle')?.focus();
            $('afishaPageForm')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
        $('afishaFocusImportBtn')?.addEventListener('click', () => {
            if (!monthWorkspace?.showTab('schedule')) return;
            setMonthCardExpanded(true);
            $('afishaMonthCard').scrollIntoView({ block: 'start' });
            $('afishaMonthWorkspace').querySelector('[name=importText]')?.focus({ preventScroll: true });
        });
        $('afishaMonthToggle')?.addEventListener('click', () => {
            setMonthCardExpanded(!$('afishaMonthCard').classList.contains('is-expanded'));
        });
        $('afishaMonth')?.addEventListener('change', event => changeMonth(event.target.value));
        $('afishaMonthPrev')?.addEventListener('click', () => changeMonth(shiftMonth(state.month, -1)));
        $('afishaMonthNext')?.addEventListener('click', () => changeMonth(shiftMonth(state.month, 1)));
        $('afishaMonthCurrent')?.addEventListener('click', () => changeMonth(todayIso().slice(0, 7)));
        $('afishaGreetingSummary')?.addEventListener('click', event => {
            if (!event.target.closest('[data-greeting-toggle]')) return;
            state.filterType = GREETING_TYPES.has(state.filterType) ? 'public' : 'greeting';
            $('afishaFilterType').value = state.filterType;
            const changed = ensureSelection();
            renderAll();
            if (changed && state.selectedId && !state.materialsByEvent[String(state.selectedId)]) loadMaterials(state.selectedId);
            $('afishaGreetingSummary').querySelector('[data-greeting-toggle]')?.focus();
        });
        $('afishaPageList')?.addEventListener('click', handleListClick);
        $('afishaEventWorkspace')?.addEventListener('click', handleListClick);
        $('afishaFilterDate')?.addEventListener('input', handleFilterChange);
        $('afishaFilterDate')?.addEventListener('change', handleFilterChange);
        $('afishaFilterType')?.addEventListener('change', handleFilterChange);
        $('afishaExportBtn')?.addEventListener('click', exportCsv);
        $('afishaTemplateForm')?.addEventListener('submit', submitOnce(submitTemplate, '#afishaTemplateForm button[type="submit"]'));
        $('afishaTemplateList')?.addEventListener('click', handleTemplateClick);
        $('afishaTplPattern')?.addEventListener('change', event => {
            $('afishaTplDays')?.classList.toggle('hidden', event.target.value !== 'custom');
        });
        $('afishaTplType')?.addEventListener('change', event => {
            const duration = $('afishaTplDuration');
            duration.disabled = event.target.value === 'greeting';
            if (duration.disabled) duration.value = '15';
        });
        $('afishaMaterialKind')?.addEventListener('change', syncMaterialMode);
        $('afishaMaterialForm')?.addEventListener('input', rememberMaterialDraft);
        $('afishaMaterialForm')?.addEventListener('change', rememberMaterialDraft);
        $('afishaMaterialForm')?.addEventListener('submit', submitMaterial);
        $('afishaMaterialList')?.addEventListener('click', handleMaterialClick);
        $('afishaReloadMaterialsBtn')?.addEventListener('click', () => {
            if (state.selectedId) loadMaterials(state.selectedId);
        });
    }

    async function bootstrapAfishaShell() {

        try {
            const user = await apiVerifyToken();
            if (!user) throw Object.assign(new Error('Auth check failed'), { status: 401 });
            if (typeof AppState !== 'undefined') AppState.currentUser = user;
            // The month workspace gates its tabs by action capabilities, so load them before the shell appears.
            if (!await requireActionPermissions(user)) return false;
            if (typeof showAuthenticatedPageShell === 'function') {
                showAuthenticatedPageShell();
            } else {
                $('mainApp')?.classList.remove('hidden');
                if (window.Sidebar && typeof window.Sidebar.markShellReady === 'function') {
                    window.Sidebar.markShellReady();
                }
            }
            return true;
        } catch (err) {
            console.error('[afisha-page] auth bootstrap failed', err);
            if (typeof handleTransientAuthSessionBootstrap === 'function'
                && handleTransientAuthSessionBootstrap({ error: err, retry: () => window.location.reload(), containerId: 'main-content' })) {
                return false;
            }
            if (typeof clearAuthenticatedPageShell === 'function') clearAuthenticatedPageShell();
            window.location.href = '/';
            return false;
        }
    }

    function initDefaults() {
        const requestedDate = /^\d{4}-\d{2}-\d{2}$/.test(queryParam('date')) ? queryParam('date') : '';
        const requestedMonth = MONTH_PATTERN.test(queryParam('month')) ? queryParam('month') : '';
        const date = requestedDate || todayIso();
        const time = queryParam('time') || '12:00';
        state.month = requestedDate ? requestedDate.slice(0, 7) : (requestedMonth || todayIso().slice(0, 7));
        state.filterDate = requestedDate;
        state.selectedId = queryParam('event') || null;
        if (state.selectedId) {
            state.filterType = 'all';
            $('afishaFilterType').value = 'all';
        }
        $('afishaPageDate').value = date.startsWith(state.month) ? date : state.month + '-01';
        $('afishaPageTime').value = time;
        applyLeadPrefillToAfishaForm(leadPrefillFromUrl());
        if (state.filterDate && !state.filterDate.startsWith(state.month)) state.month = state.filterDate.slice(0, 7);
        syncMonthUi();
        syncTypeUi();
        syncMaterialMode();
    }

    document.addEventListener('DOMContentLoaded', async () => {
        const shellReady = await bootstrapAfishaShell();
        if (!shellReady) return;
        initDefaults();
        renderMaterials();
        bindEvents();
        mountMonthWorkspace();
        loadData();
    });
})();
