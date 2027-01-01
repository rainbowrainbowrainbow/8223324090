(function (global) {
    'use strict';

    const positionAttrs = ['data-cabinet-my-day-view-mode', 'data-cabinet-bucket-more',
        'data-cabinet-task-priority-select', 'data-cabinet-task-action', 'data-cabinet-completion-toggle',
        'data-cabinet-completion-all', 'data-cabinet-completion-tab', 'data-cabinet-refresh'];
    const dialogDateFormat = new Intl.DateTimeFormat('uk-UA', { dateStyle: 'long', timeZone: 'UTC' });
    // One date language in the dialog: «11 грудня 2026 р.» for days, «11 грудня о 20:00» for deadlines.
    const bookingDeadlineFormat = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Kyiv' });
    const dialogDayFormat = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    const bookingOutcomes = { completed_in_fact: 'Виконано фактично', missed: 'Пропущено', cancelled: 'Скасовано' };
    const taskOutcomes = { missed: 'Не виконано', excused: 'Причину прийнято, на показники не впливає', created_by_mistake: 'Створено помилково' };

    // The print task opens the catalog right here: the admin of the shift has no access to «Дизайн-борд».
    let catalogLoading = null;
    function loadCatalogAssets() {
        if (global.AutoCatalog) return Promise.resolve();
        const doc = global.document;
        const version = doc.querySelector('script[src*="js/auth.js"]')?.getAttribute('src').split('?')[1];
        const url = path => `/${path}${version ? `?${version}` : ''}`;
        const load = (tag, attributes) => new Promise((resolve, reject) => {
            const element = Object.assign(doc.createElement(tag), attributes);
            if (tag === 'script') element.dataset.printCss = url('css/auto-catalog.css');
            element.addEventListener('load', resolve, { once: true });
            element.addEventListener('error', () => {
                element.remove();
                reject(new Error('Не вдалося відкрити каталог. Перевірте інтернет і спробуйте ще раз.'));
            }, { once: true });
            doc.head.appendChild(element);
        });
        // The pages stay readable without the web font, so it does not hold the catalog back.
        void load('link', { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Geologica:wght,SHRP@100..900,0..100&display=swap' }).catch(() => {});
        catalogLoading ||= load('link', { rel: 'stylesheet', href: url('css/auto-catalog.css') })
            .then(() => load('script', { src: url('js/catalog-sheet-style.js') }))
            .then(() => load('script', { src: url('js/auto-catalog.js') }))
            .finally(() => { catalogLoading = null; });
        return catalogLoading;
    }

    // «Не виконано», «Є причина» and the decision about it. The server decides which buttons exist.
    function taskOutcomeBlock(task, actions, detailActions) {
        const button = (allowed, value, label) => allowed ? `<button type="submit" value="${value}">${label}</button>` : '';
        const excuse = task.excuseReason
            ? `<p><strong>Причина</strong> · ${global.escapeHtml(task.excuseReason)}${task.excuseDecision === 'rejected' ? ' · не прийнято' : task.excuseDecision ? '' : ' · чекає рішення'}</p>` : '';
        const form = (title, fieldLabel, buttons, open = false) => `<details class="park-task-outcome"${open ? ' open' : ''}><summary>${title}</summary>
                <form data-task-outcome><label>${fieldLabel}<textarea name="reason" rows="2" maxlength="1000"></textarea></label>
                    <div class="park-task-dialog-buttons">${buttons}</div></form></details>`;
        const decide = actions.decideExcuse && detailActions?.decideExcuse
            ? form('Рішення щодо причини', 'Коментар (необов’язково)', button(true, 'excused', 'Прийняти причину')
                + button(true, 'created_by_mistake', 'Створено помилково') + button(true, 'rejected', 'Не приймати'), true) : '';
        const own = !decide && detailActions?.taskOutcome ? button(actions.requestExcuse, 'request', 'Є причина')
            + button(actions.markMissed, 'missed', 'Не виконано')
            + button(actions.markMistake, 'mistake', 'Створено помилково') : '';
        return `${taskOutcomes[task.outcome] ? `<p><strong>Підсумок</strong> · ${taskOutcomes[task.outcome]}</p>` : ''}${excuse}${decide}${own ? form('Не вдалося виконати?', 'Що сталося', own) : ''}`;
    }

    function taskRole(task) {
        if (!Array.isArray(task.viewerRoles)) return 'executor';
        const roles = task.viewerRoles;
        if (roles.includes('executor')) return 'executor';
        if (roles.includes('author')) return 'author';
        return roles.includes('participant') ? 'participant' : 'viewer';
    }

    function roleLabel(role) {
        return { executor: 'Виконую', author: 'На контролі', participant: 'Спостерігаю', viewer: 'Перегляд' }[role] || '';
    }

    const sessionDraftPrefix = 'crm:my-day:draft:';
    const sessionDraftTtl = 2 * 60 * 60 * 1000;
    function sessionDraftKey(scope, subject) {
        return scope?.actor && scope?.business
            ? sessionDraftPrefix + JSON.stringify([scope.actor, scope.business, subject]) : null;
    }
    function writeSessionDraft(key, draft) {
        if (!key) return false;
        try {
            if (draft) sessionStorage.setItem(key, JSON.stringify({ ...draft, savedAt: Date.now() }));
            else sessionStorage.removeItem(key);
            return true;
        } catch { return false; }
    }
    function readSessionDraft(key) {
        if (!key) return null;
        try {
            const draft = JSON.parse(sessionStorage.getItem(key) || 'null');
            if (draft && Number.isFinite(draft.savedAt) && draft.savedAt <= Date.now()
                && Date.now() - draft.savedAt < sessionDraftTtl) return draft;
        } catch {}
        writeSessionDraft(key, null);
        return null;
    }
    function clearSessionDrafts() {
        try {
            for (let i = sessionStorage.length - 1; i >= 0; --i) {
                const key = sessionStorage.key(i);
                if (key?.startsWith(sessionDraftPrefix)) sessionStorage.removeItem(key);
            }
        } catch {}
    }

    function bindTaskHistory(details, load, signal) {
        if (!details || !load) return;
        const log = details.querySelector('[data-task-history-content]');
        async function refresh() {
            if (log.dataset.state === 'loaded' || log.dataset.state === 'loading') return;
            log.dataset.state = 'loading';
            log.textContent = 'Завантаження історії…';
            try {
                const result = await load(signal);
                const history = Array.isArray(result?.history) ? result.history : [];
                log.dataset.state = 'loaded';
                if (global.ActionHistoryView) {
                    log.innerHTML = global.ActionHistoryView.renderList(history, { kind: 'task', emptyMessage: 'Історія поки порожня.' });
                } else if (history.length) {
                    log.textContent = 'Не вдалося показати історію. Оновіть сторінку.';
                } else log.textContent = 'Історія поки порожня.';
            } catch (error) {
                if (signal.aborted) return;
                log.dataset.state = 'error';
                log.textContent = 'Не вдалося завантажити історію. ';
                const retry = document.createElement('button');
                retry.type = 'button';
                retry.textContent = 'Повторити';
                retry.addEventListener('click', refresh);
                log.append(retry);
            }
        }
        details.addEventListener('toggle', () => { if (details.open) void refresh(); });
    }

    function isConfirmedDeposit(projection) {
        const deposit = projection?.deposit;
        const status = projection?.status || deposit?.status;
        const accountingStatus = projection?.accountingStatus || deposit?.accountingStatus;
        if (status === 'cancelled') return false;
        if (accountingStatus) return accountingStatus === 'Підтверджено';
        return ['accountant_verified', 'corrected'].includes(status);
    }

    function localDateTime(value, timeZone) {
        const date = value && new Date(value);
        if (!date || Number.isNaN(date.valueOf())) return '';
        return new Intl.DateTimeFormat('sv-SE', {
            timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
        }).format(date).replace(' ', 'T');
    }

    const PARK_TIME_ZONE = 'Europe/Kyiv';

    // The park works by Kyiv time, whatever zone the device is set to: a form value is a Kyiv
    // wall-clock time. The second pass settles the offset around the summer/winter switch.
    function kyivDateTimeToIso(value) {
        const wallClock = Date.parse(`${value}Z`);
        let instant = wallClock;
        for (let pass = 0; pass < 2; pass += 1) {
            const shown = Date.parse(`${localDateTime(instant, PARK_TIME_ZONE)}Z`);
            instant = wallClock - (shown - Math.floor(instant / 60000) * 60000);
        }
        return new Date(instant).toISOString();
    }

    // Same rule as creation (KT-08): only a manual task without a deadline or exact time can span days.
    function taskPeriodEditable(task = {}) {
        const shared = global.TaskUiShared;
        return Boolean(task.drawer?.actions?.reschedule && shared
            && (task.sourceType ?? task.source_type ?? 'manual') === 'manual'
            && (task.taskType ?? task.task_type) !== 'bot'
            && (task.sourceModule ?? task.source_module) !== 'park_schedule_manual'
            && !(task.controlMeta ?? task.control_meta)?.shiftAssignment
            && (shared.taskActiveUntil(task) || (!task.deadline && !shared.taskScheduledStart(task))));
    }

    function bindDetailAction(root, { kind, task, depositId, api, signal, labels, dirty, back, submit, termsInEditor = false }) {
        const escape = global.escapeHtml;
        const headings = { review: 'Оцінити виконання', people: 'Змінити співвиконавців', deposit: 'Підтвердити завдаток',
            observers: 'Спостерігачі і матеріали', advanced: 'Розширені параметри',
            schedule: 'Запланувати точний час', reassign: 'Змінити відповідального', status: 'Змінити стан' };
        const buttons = `<div class="park-task-dialog-buttons">
            <button type="submit" class="park-dialog-primary">${kind === 'deposit' ? headings.deposit : 'Зберегти'}</button>
            <button type="button" data-detail-back>Назад до перегляду</button></div>`;
        const heading = `<h3>${headings[kind]}</h3>`;
        function bindForm(apply, { requireChange = false, readOnly = false, trackFields = true } = {}) {
            const form = root.querySelector('form');
            const saveButton = form.querySelector('[type="submit"]');
            const initial = JSON.stringify([...new FormData(form)]);
            function syncForm() {
                const changed = initial !== JSON.stringify([...new FormData(form)]);
                const disabled = readOnly || (requireChange && !changed);
                saveButton.disabled = disabled;
                saveButton.toggleAttribute('data-detail-disabled', disabled);
                dirty(changed);
            }
            if (requireChange || readOnly) syncForm();
            if (trackFields) form.addEventListener('input', syncForm);
            form.addEventListener('submit', event => {
                event.preventDefault();
                if (saveButton.disabled) return;
                const values = Object.fromEntries(new FormData(form));
                submit((previous, operationId) => apply(values, operationId));
            });
            form.querySelector('[data-detail-back]').addEventListener('click', back);
            form.querySelector('input, [data-detail-back]').focus();
            return form;
        }
        const shared = global.TaskUiShared;
        function options(entries, value, disabledValue) {
            const values = new Map(entries);
            if (value && !values.has(value)) values.set(value, value);
            return [...values].map(([id, label]) => `<option value="${escape(id)}"${String(id) === String(value) ? ' selected' : ''}${id === disabledValue ? ' hidden disabled' : ''}>${escape(label)}</option>`).join('');
        }
        const datetime = localDateTime;
        if (kind === 'status') {
            root.innerHTML = `<form>${heading}
                <label for="my-day-execution-status">Стан</label>
                <select id="my-day-execution-status" name="status">${options([
                    ['todo', 'До виконання'], ['in_progress', 'У роботі']
                ], task.status)}</select>${buttons}</form>`;
            bindForm(({ status }) => api.status(status));
            return;
        }
        if (kind === 'advanced') {
            const value = {
                category: task.category || 'admin', subcategory: task.subcategory || '',
                task_mode: shared.taskMode(task), task_kind: shared.taskKind(task), visibility: shared.taskVisibility(task),
                activeUntil: shared.taskActiveUntil(task),
                workflow_state: shared.taskWorkflow(task), deadline: datetime(task.deadline, PARK_TIME_ZONE), remind_at: datetime(task.remindAt ?? task.remind_at, PARK_TIME_ZONE),
                pack_status: task.packStatus ?? task.pack_status ?? '', owner_role: task.ownerRole ?? task.owner_role ?? '',
                sla_minutes: task.slaMinutes ?? task.sla_minutes ?? ''
            };
            const field = (name, label, body) => `<label for="my-day-advanced-${name}">${label}</label>${body}`;
            const select = (name, label, entries, disabledValue) => field(name, label,
                `<select name="${name}" id="my-day-advanced-${name}">${options(entries, value[name], disabledValue)}</select>`);
            const input = (name, label, attrs = '') => field(name, label,
                `<input name="${name}" id="my-day-advanced-${name}" value="${escape(value[name])}" ${attrs}>`);
            const visibilityLabels = { team: 'Командна', me_only: 'Тільки мені', private: 'Приватна' };
            const subcategories = category => [['', 'Без підкатегорії'], ...(shared.SUBCATEGORY_RAILS[category] || [])
                .filter(item => item.id !== 'all').map(item => [item.id, item.label])];
            const periodStart = /^\d{4}-\d{2}-\d{2}$/.test(task.date) ? task.date : '';
            const canEditPeriod = periodStart && taskPeriodEditable(task);
            root.innerHTML = `<form>${heading}
                ${termsInEditor ? '<p class="park-dialog-hint">Назва, пріоритет і терміни змінюються в «Редагувати».</p>' : ''}
                ${select('category', 'Категорія', api.categories.filter(([key]) => key !== 'personal' || value.category === key), 'personal')}
                ${select('subcategory', 'Підкатегорія', subcategories(value.category))}
                ${select('task_mode', 'Режим', Object.entries({ work: 'Робоча', personal: 'Особиста', private: 'Приватна', system: 'Системна' }))}
                ${select('task_kind', 'Тип задачі', Object.entries(shared.TASK_KIND_LABELS))}
                ${select('visibility', 'Видимість', Object.entries(visibilityLabels))}
                <p id="my-day-advanced-final-visibility" role="status"></p>
                ${select('workflow_state', 'Стан процесу', Object.entries(shared.WORKFLOW_LABELS).filter(([key]) => key !== 'done'))}
                ${task.drawer.actions.reschedule && !termsInEditor ? input('deadline', 'Дедлайн (Київ)', 'type="datetime-local"') : ''}
                ${canEditPeriod && !termsInEditor ? input('activeUntil', 'Останній день періоду включно', `type="date" min="${periodStart}"`) : ''}
                ${input('remind_at', 'Нагадування (Київ)', 'type="datetime-local"')}
                ${select('pack_status', 'Стан пакета', [['', 'Без стану'], ...Object.entries(shared.PACK_STATUS_LABELS)])}
                ${input('owner_role', 'Роль відповідального')}
                ${input('sla_minutes', 'SLA, хв', 'type="number" min="1" step="1"')}
                ${buttons}</form>`;
            const form = bindForm(fields => {
                const patch = Object.fromEntries(Object.entries(fields).filter(([key, next]) => String(value[key]) !== next)
                    .map(([key, next]) => [key, next && ['deadline', 'remind_at'].includes(key) ? kyivDateTimeToIso(next) : next.trim() || null]));
                if (Object.keys(patch).length) return api.advanced(patch, task.version);
            });
            const summary = form.querySelector('#my-day-advanced-final-visibility');
            const syncVisibility = () => {
                summary.textContent = `Видимість після збереження — ${visibilityLabels[form.elements.visibility.value]}.`;
            };
            form.elements.visibility.setAttribute('aria-describedby', summary.id);
            form.elements.visibility.addEventListener('change', syncVisibility);
            syncVisibility();
            form.elements.category.addEventListener('change', () => {
                form.elements.subcategory.innerHTML = options(subcategories(form.elements.category.value), '');
            });
            return;
        }
        if (kind === 'schedule') {
            const start = datetime(shared.taskScheduledStart(task), 'Europe/Kyiv');
            const day = start.slice(0, 10) || shared.taskDueDate(task) || api.today();
            const slots = [['manual', 'Точний час'], ...shared.TASK_SCHEDULE_SLOTS.map(slot => [slot.key, slot.label])];
            root.innerHTML = `<form>${heading}
                <label for="my-day-slot">Тип часу</label><select id="my-day-slot" name="slot">${options(slots, shared.taskScheduleSlot(task) || 'manual')}</select>
                <label for="my-day-slot-date">Дата</label><input id="my-day-slot-date" name="date" type="date" required value="${escape(day)}">
                <label for="my-day-slot-start">Точний час (Київ)</label><input id="my-day-slot-start" name="start" type="time" value="${escape(start.slice(11))}">
                <label for="my-day-slot-duration">Тривалість, хв</label><input id="my-day-slot-duration" name="duration" type="number" min="5" max="480" required value="${escape(task.schedule?.durationMinutes || task.effortMinutes || 30)}">
                ${buttons}</form>`;
            const form = bindForm(({ slot, date, start, duration }, id) => api.schedule({
                date, durationMinutes: Number(duration), ...(slot === 'manual' ? { scheduledStartAt: `${date}T${start}` } : { slot })
            }, id));
            const updateTime = () => {
                const manual = form.elements.slot.value === 'manual';
                form.elements.start.hidden = !manual;
                form.elements.start.labels[0].hidden = !manual;
                form.elements.start.required = manual;
            };
            form.elements.slot.addEventListener('change', updateTime);
            updateTime();
            return;
        }
        if (kind === 'review') {
            root.innerHTML = `<form>${heading}
                <label for="my-day-review-score">Оцінка (1–10)</label>
                <input id="my-day-review-score" name="score" type="number" min="1" max="10" required value="${escape(task.review_score ?? 10)}">
                <label for="my-day-review-comment">Коментар</label>
                <textarea id="my-day-review-comment" name="comment" rows="3">${escape(task.review_comment || '')}</textarea>
                ${buttons}</form>`;
            bindForm(values => api.review({ score: Number(values.score), comment: values.comment.trim() || null }));
            return;
        }
        if (['people', 'observers', 'reassign'].includes(kind)) {
            const observerMode = kind === 'observers';
            const observers = task.observers || [];
            const previousUserIds = (observerMode ? observers.map(person => person.userId || person.user_id)
                : kind === 'people' ? task.co_assignee_user_ids || [] : []).map(Number);
            const observerLabels = new Map(observers.map(person => [Number(person.userId || person.user_id), shared.taskPersonLabel(person)]));
            const selected = new Map(previousUserIds.map(id => [id, (observerMode ? observerLabels : labels).get(id) || `Користувач №${id}`]));
            const ownerId = Number(global.TaskUiShared.taskOwnerUserId(task));
            root.innerHTML = `<form>${heading}
                ${observerMode ? '<p>Спостерігачі бачать задачу й матеріали, але не можуть змінювати її стан.</p>' : ''}
                <div data-detail-selected aria-label="Обрані люди"></div>
                <label for="my-day-co-search">Знайти людину</label><input id="my-day-co-search" type="search">
                <button type="button" data-detail-search>Знайти</button>
                <div data-detail-people></div><p data-detail-status role="status"></p>
                <button type="button" data-detail-more hidden>Показати ще</button>${buttons}</form>`;
            const form = bindForm(() => {
                const userIds = [...selected.keys()];
                if (kind === 'reassign') return userIds.length ? api.reassign(userIds[0], root.closest('dialog')) : undefined;
                return observerMode ? api.observers({ observerUserIds: userIds }) : api.people({ userIds, previousUserIds });
            }, { trackFields: false });
            const search = form.querySelector('input');
            const result = form.querySelector('[data-detail-people]');
            const status = form.querySelector('[data-detail-status]');
            const more = form.querySelector('[data-detail-more]');
            let candidates = [], nextAfter = null, request = 0;
            function paint() {
                const picked = form.querySelector('[data-detail-selected]');
                picked.innerHTML = [...selected].map(([id, label]) =>
                    `<button type="button" data-person-remove="${id}" aria-label="Зняти: ${escape(label)}">${escape(label)} ×</button>`).join('');
                result.innerHTML = candidates.filter(person => !selected.has(person.id)).map(person =>
                    `<button type="button" data-person-add="${person.id}">${escape(person.label)}</button>`).join('');
            }
            form.addEventListener('click', event => {
                const add = Number(event.target.closest('[data-person-add]')?.dataset.personAdd);
                const remove = Number(event.target.closest('[data-person-remove]')?.dataset.personRemove);
                if (remove) selected.delete(remove);
                else if (add) {
                    if (kind === 'reassign') selected.clear();
                    selected.set(add, candidates.find(person => person.id === add).label);
                }
                else return;
                dirty(selected.size !== previousUserIds.length || previousUserIds.some(id => !selected.has(id)));
                paint();
                (form.querySelector(add ? `[data-person-remove="${add}"]` : `[data-person-add="${remove}"]`) || search).focus();
            });
            async function find(append = false) {
                const id = ++request;
                more.hidden = true;
                status.textContent = 'Завантаження…';
                try {
                    const data = await api.findPeople(search.value.trim(), append ? nextAfter : null, signal);
                    if (id !== request || signal.aborted || !form.isConnected) return;
                    if (!Array.isArray(data?.users)) throw new Error('Owner directory unavailable');
                    const names = new Map(data.users.map(person => [Number(person.id), global.TaskUiShared.taskPersonLabel(person)]));
                    const personLabels = global.TaskUiShared.taskParticipantLabels(names);
                    const people = [...personLabels].filter(([id]) => id && id !== ownerId).map(([id, label]) => ({ id, label }));
                    candidates = append ? [...candidates, ...people] : people;
                    nextAfter = data?.nextAfter || null;
                    status.textContent = candidates.length ? '' : 'Нікого не знайдено.';
                    more.hidden = !nextAfter;
                    paint();
                } catch {
                    if (id === request && form.isConnected && !signal.aborted) status.textContent = 'Не вдалося завантажити список. Повторіть пошук.';
                }
            }
            search.addEventListener('keydown', event => {
                if (event.key === 'Enter') { event.preventDefault(); void find(); }
            });
            form.querySelector('[data-detail-search]').addEventListener('click', () => { void find(); });
            more.addEventListener('click', () => { void find(true); });
            paint();
            void find();
            return;
        }
        root.innerHTML = `${heading}<p role="status">Завантаження завдатку…</p>
            <button type="button" data-detail-back>Назад до перегляду</button>`;
        const backButton = root.querySelector('[data-detail-back]');
        backButton.addEventListener('click', back);
        backButton.focus();
        const status = root.querySelector('[role="status"]');
        async function loadDeposit() {
            try {
                const projection = await api.loadDeposit(depositId, signal);
                if (!status.isConnected || signal.aborted) return;
                if (!api.canViewDeposit()) { status.textContent = 'Фінансові дані недоступні.'; return; }
                const deposit = projection.deposit || {};
                const display = projection.display || {};
                const confirmation = deposit.sourcePayload?.accountantConfirmation || deposit.meta?.accountantConfirmation || {};
                const paymentMethod = display.paymentMethod || deposit.paymentMethod;
                const verified = isConfirmedDeposit(projection);
                const date = value => /^\d{4}-\d{2}-\d{2}/.test(value || '') ? value.slice(0, 10) : '';
                if (!api.canConfirmDeposit()) {
                    status.textContent = [verified ? 'Завдаток підтверджено' : 'Завдаток очікує підтвердження',
                        display.clientName || deposit.clientNameSnapshot, display.amount ?? deposit.amount].filter(value => value != null && value !== '').join(' · ');
                    return;
                }
                const input = (name, label, value, attrs = '') => `<label for="my-day-deposit-${name}">${label}</label>
                    <input id="my-day-deposit-${name}" name="${name}" value="${escape(value ?? '')}" required ${attrs}>`;
                root.innerHTML = `<form>${heading}
                    ${verified ? '<p role="status">Завдаток уже підтверджено.</p>' : ''}
                    ${projection.needsBookingLink ? '<p>Завдаток ще треба прив’язати до запису.</p>' : ''}
                    ${input('clientName', 'Прізвище та ім’я клієнта', display.clientName || deposit.clientNameSnapshot)}
                    ${input('receivedDate', 'Дата отримання', date(confirmation.receivedDate || deposit.verifiedAt) || api.today(), 'type="date"')}
                    ${input('eventDate', 'Дата святкування', date(display.eventDate || deposit.eventDate), 'type="date"')}
                    ${input('banquetNumber', 'Номер банкету', display.banquetNumber || deposit.banquetNumberSnapshot || projection.banquetGroupId || projection.bookingId)}
                    ${input('amount', 'Сума', display.amount ?? deposit.amount, 'type="number" min="1" step="1"')}
                    <label for="my-day-deposit-method">Спосіб внесення</label>
                    <select id="my-day-deposit-method" name="paymentMethod" required><option value="">Оберіть спосіб внесення</option>
                        <option value="cash"${paymentMethod === 'cash' ? ' selected' : ''}>Готівка</option>
                        <option value="card"${paymentMethod === 'card' ? ' selected' : ''}>Карта</option>
                    </select>${buttons}</form>`;
                bindForm(values => api.deposit(depositId, values), {
                    requireChange: verified,
                    readOnly: deposit.status === 'cancelled' || projection.status === 'cancelled'
                });
            } catch {
                if (!status.isConnected || signal.aborted) return;
                status.textContent = 'Не вдалося завантажити завдаток.';
                const retry = document.createElement('button');
                retry.type = 'button'; retry.textContent = 'Повторити завантаження';
                retry.addEventListener('click', () => { retry.remove(); void loadDeposit(); });
                status.after(retry);
            }
        }
        void loadDeposit();
    }

    const scheduleDayFormat = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    const scheduleCountFormat = new Intl.PluralRules('uk-UA');
    const scheduleMissingLabels = { one: 'пропуск', few: 'пропуски', many: 'пропусків', other: 'пропуску' };

    function renderScheduleDay(date) {
        return `<time datetime="${global.escapeHtml(date)}">${global.escapeHtml(scheduleDayFormat.format(new Date(date + 'T00:00:00Z')))}</time>`;
    }

    function renderSchedulePeriod(from, through) {
        return `<p class="park-task-dialog-period">${renderScheduleDay(from)} – ${renderScheduleDay(through)}, ${global.escapeHtml(from.slice(0, 4))}</p>`;
    }

    function renderScheduleTaskProgress(progress) {
        if (!progress) return '';
        if (progress.unavailable) return '<p role="status">Не вдалося перевірити графік цієї задачі.</p>';
        const summary = progress.total
            ? `<span>Дні працівників</span><strong>${progress.filled} із ${progress.total}</strong>`
            : 'У цьому періоді немає днів для заповнення';
        const bar = progress.total
            ? `<progress aria-label="Заповнення графіка" max="${progress.total}" value="${progress.filled}"></progress>` : '';
        const missing = progress.missingDays.map(day => {
            const count = Number(day.missing);
            return `<li>${renderScheduleDay(day.date)}
                <span class="park-schedule-missing-count">${count} ${scheduleMissingLabels[scheduleCountFormat.select(count)]}</span></li>`;
        }).join('');
        return `<section class="park-schedule-progress" aria-label="Готовність графіка">
            <p class="park-schedule-progress-summary" role="status">${summary}</p>${bar}
            ${progress.optionalLabels?.length ? `<p class="park-schedule-optional-note">Необов’язково, не враховано: ${
                progress.optionalLabels.map(label => global.escapeHtml(label)).join(', ')}</p>` : ''}
            ${missing ? `<details><summary>Дати з пропусками</summary>
                <ul class="park-schedule-missing-list" role="list">${missing}</ul></details>` : ''}
            <div class="park-schedule-progress-actions">
                <a href="/staff" target="_blank" rel="noopener" aria-label="Відкрити графік у новій вкладці">Відкрити графік</a>
                <button type="button" data-refresh-schedule-progress>Оновити готовність</button>
            </div>
        </section>`;
    }

    function openTaskDialog({ taskId, load, loadHistory, selectDate, statusLabel, opener, onClose, mode, save, complete, cancel, reschedule, detailActions, draftScope, onReconciled, showChecklist = false, inspection }) {
        const draftKey = Number.isSafeInteger(taskId) ? sessionDraftKey(draftScope, taskId) : null;
        const dialog = document.createElement('dialog');
        dialog.className = 'park-task-dialog';
        dialog.dataset.myDayTask = taskId;
        dialog.dataset.myDayMode = mode || '';
        dialog.taskLocation = global.location.href;
        dialog.setAttribute('aria-labelledby', 'park-task-dialog-title');
        dialog.innerHTML = `<header class="park-task-dialog-head">
            <span class="park-task-dialog-status" aria-live="polite" hidden></span>
            <h2 id="park-task-dialog-title">Задача #${taskId}</h2>
            <form method="dialog"><button type="submit" aria-label="Закрити" autofocus><span aria-hidden="true">×</span></button></form>
        </header><p id="my-day-task-guard" class="park-task-dialog-guard" aria-live="polite" hidden>Є незбережені зміни. Збережіть їх або відкиньте.</p>
        <button type="button" class="park-task-dialog-discard" aria-describedby="my-day-task-guard" hidden disabled>Відкинути зміни та закрити</button>
        <div class="park-task-dialog-content"><p role="status">Завантаження задачі…</p></div>`;
        const controller = new AbortController();
        const title = dialog.querySelector('h2');
        const statusBadge = dialog.querySelector('.park-task-dialog-status');
        const content = dialog.querySelector('.park-task-dialog-content');
        const guard = dialog.querySelector('.park-task-dialog-guard');
        const discard = dialog.querySelector('.park-task-dialog-discard');
        const escape = global.escapeHtml;
        function fitMoreMenu() {
            const menu = content.querySelector('.park-dialog-more[open]');
            if (!menu) return;
            const triggerTop = menu.querySelector('summary').getBoundingClientRect().top;
            const viewportTop = Math.max(0, dialog.getBoundingClientRect().top + dialog.clientTop);
            const available = Math.floor(triggerTop - viewportTop - 14);
            menu.style.setProperty('--park-dialog-menu-room', `${Math.max(0, available)}px`);
        }
        dialog.addEventListener('scroll', fitMoreMenu, { passive: true, signal: controller.signal });
        global.addEventListener('resize', fitMoreMenu, { signal: controller.signal });
        dialog.addEventListener('click', event => {
            const menu = content.querySelector('.park-dialog-more[open]');
            if (menu && !menu.contains(event.target)) menu.open = false;
        });
        dialog.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            const menu = content.querySelector('.park-dialog-more[open]');
            if (!menu) return;
            event.preventDefault();
            menu.open = false;
            menu.querySelector('summary').focus();
        });
        let task, busy = false, needsRefresh = false;
        let editorDraft = null, scheduleDraft = null, panel = mode === 'edit' ? 'edit' : 'view';
        let detailDirty = false;
        let editorConflict = null;
        let unknownOperation = null;
        let awaitingSessionChange = false;
        let checkedSessionDraft = false;
        // «Редагувати» keeps the task's terms next to its name: a period task edits «з … по …»,
        // a task with a deadline edits the deadline. Exact slots stay in «Запланувати точний час».
        function editorTerms(current = {}) {
            const shared = global.TaskUiShared;
            if (!current.drawer?.actions?.reschedule || !save || !shared) return null;
            if (shared.taskScheduledStart?.(current)) return 'slot';
            if (current.deadline) return 'deadline';
            return /^\d{4}-\d{2}-\d{2}$/.test(shared.taskDateKey?.(current.date) || '') && taskPeriodEditable(current) ? 'period' : null;
        }
        const editorSnapshot = current => {
            const snapshot = {
                title: current.title || '', description: current.description || '',
                priority: global.TaskUiShared?.normalizeTaskPriority(current.priority) || 'normal'
            };
            const terms = editorTerms(current);
            if (terms === 'period') {
                snapshot.date = global.TaskUiShared.taskDateKey(current.date);
                snapshot.activeUntil = global.TaskUiShared.taskActiveUntil(current) || '';
            }
            if (terms === 'deadline') snapshot.deadline = localDateTime(current.deadline, PARK_TIME_ZONE);
            return snapshot;
        };
        // The form keeps Kyiv values; the API takes an ISO deadline and the whole period.
        function editorRequest(patch, values) {
            const body = { ...patch };
            if (Object.hasOwn(body, 'deadline')) body.deadline = body.deadline ? kyivDateTimeToIso(body.deadline) : null;
            if (Object.hasOwn(body, 'date') || Object.hasOwn(body, 'activeUntil')) {
                body.date = values.date;
                body.activeUntil = values.activeUntil || null;
            }
            return body;
        }
        const editorPatch = (baseline, values) => Object.fromEntries(Object.entries(values || {})
            .filter(([field, value]) => Object.hasOwn(baseline, field) && value !== baseline[field]));
        const editorSubmitBlocked = () => editorConflict && !editorConflict.current;
        function persistDraft() {
            return writeSessionDraft(draftKey, editorDraft || scheduleDraft ? {
                version: editorConflict?.version ?? task.version,
                fields: editorPatch(editorSnapshot(task), editorDraft),
                scheduleDate: scheduleDraft
            } : null);
        }
        function showEditorConflict() {
            showError(new Error('Задачу змінили після відкриття. Завантажте актуальну версію, щоб порівняти її з чернеткою.'), true);
            if (content.querySelector('[data-dialog-review-version]')) return;
            const review = document.createElement('button');
            review.type = 'button';
            review.dataset.dialogReviewVersion = '';
            review.textContent = 'Переглянути актуальну версію';
            review.addEventListener('click', () => { void run(null); });
            content.prepend(review);
            review.focus({ preventScroll: true });
        }
        const isDirty = () => editorDraft !== null || scheduleDraft !== null || detailDirty;
        function syncDraftState() {
            dialog.dataset.dirty = String(isDirty());
            // Progressive enhancement; cancel remains the Safari fallback.
            dialog.setAttribute('closedby', busy || isDirty() ? 'none' : 'closerequest');
            guard.textContent = busy ? 'Дочекайтеся завершення збереження.'
                : 'Є незбережені зміни. Збережіть їх або відкиньте.';
            guard.hidden = !busy && !isDirty();
            discard.hidden = busy || !isDirty();
            discard.disabled = busy || !isDirty();
        }
        function hideDiscard() { discard.hidden = true; discard.disabled = true; }
        const beforeUnload = event => {
            if (!isDirty() && !busy && !awaitingSessionChange) return;
            event.preventDefault(); event.returnValue = '';
        };
        global.addEventListener('beforeunload', beforeUnload);
        for (const event of ['workingRoleChanged', 'rolePreviewChanged']) {
            global.addEventListener(event, () => {
                if (panel !== 'detail' || !content.querySelector('[data-dialog-detail-action="deposit"]')) return;
                detailDirty = false;
                panel = 'view';
                render();
                syncDraftState();
            }, { signal: controller.signal });
        }
        function preventLoss(event) {
            if (!busy && !isDirty()) return;
            event.preventDefault();
            guard.textContent = busy ? 'Дочекайтеся завершення збереження.' : 'Є незбережені зміни. Збережіть їх або відкиньте.';
            guard.hidden = false;
            discard.hidden = busy;
            discard.disabled = busy;
            if (!busy) discard.focus();
        }
        dialog.addEventListener('cancel', event => {
            if (awaitingSessionChange) event.preventDefault();
            else preventLoss(event);
        });
        dialog.endForSessionChange = () => {
            controller.abort();
            global.removeEventListener('beforeunload', beforeUnload);
            dialog.dataset.keepTaskIntent = 'true';
            dialog.close();
        };
        dialog.offerSessionChange = proceed => {
            if (!draftKey || (!isDirty() && !busy)) return false;
            awaitingSessionChange = true;
            controller.abort();
            dialog.querySelector('.park-task-dialog-head form').hidden = true;
            statusBadge.hidden = true;
            title.textContent = 'Активний бізнес змінився';
            guard.hidden = true;
            hideDiscard();
            content.removeAttribute('aria-busy');
            content.replaceChildren();
            const status = document.createElement('p');
            status.setAttribute('role', 'status');
            status.textContent = 'Перейдіть до активного бізнесу. Чернетку можна залишити в цій вкладці для повернення до задачі.';
            content.append(status);
            function action(label, callback) {
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = label;
                button.addEventListener('click', callback);
                content.append(button);
                return button;
            }
            const finish = () => { dialog.endForSessionChange(); proceed(); };
            const discardDraft = action(isDirty() ? 'Відкинути чернетку та перейти' : 'Перейти та перевірити результат', () => {
                writeSessionDraft(draftKey, null);
                finish();
            });
            if (editorDraft || scheduleDraft) {
                action('Зберегти чернетку в цій вкладці та перейти', () => {
                    if (!persistDraft()) {
                        status.textContent = 'Чернетку не вдалося зберегти. Спробуйте ще раз або відкиньте її.';
                        return;
                    }
                    finish();
                }).focus();
            } else discardDraft.focus();
            return true;
        };
        dialog.querySelector('form').addEventListener('submit', preventLoss);
        discard.addEventListener('click', () => {
            if (busy) return;
            editorDraft = scheduleDraft = null;
            persistDraft();
            syncDraftState();
            dialog.close();
        });
        // History-driven replacement must honor the same dirty-form guard.
        dialog.canLeave = () => {
            if (!busy && !isDirty()) return true;
            preventLoss({ preventDefault() {} });
            return false;
        };
        dialog.addEventListener('close', () => {
            controller.abort();
            global.removeEventListener('beforeunload', beforeUnload);
            dialog.remove();
            onClose(dialog);
            // Closing can re-render the list (history.back repaints the board), which
            // replaces the card that opened the dialog: return focus to its successor.
            const restoreFocus = () => {
                if (document.querySelector('dialog[open]')) return;
                const active = document.activeElement;
                if (active && active !== document.body && active.isConnected) return;
                const card = Number.isSafeInteger(taskId)
                    ? document.querySelector(`.park-task-card [data-cabinet-task-action="open"][data-task-id="${taskId}"]`) : null;
                (opener?.isConnected ? opener : card || document.querySelector('[data-park-task-group="today"]'))
                    ?.focus({ preventScroll: true });
            };
            restoreFocus();
            global.setTimeout(restoreFocus, 0);
            global.addEventListener('popstate', () => global.requestAnimationFrame(restoreFocus), { once: true });
        }, { once: true });
        document.body.append(dialog);
        dialog.showModal();
        function errorText(error) {
            if (error.status === 400) return 'Некоректне посилання на задачу.';
            if (error.status === 401) return 'Потрібно увійти, щоб відкрити задачу.';
            if ([403, 404].includes(error.status)) return 'Задача недоступна або її видалено.';
            return 'Не вдалося завантажити або зберегти задачу. Перевірте з’єднання та спробуйте ще раз.';
        }
        function showError(error, mutation = false) {
            let alert = content.querySelector('[role="alert"]');
            if (!alert) { alert = document.createElement('p'); alert.setAttribute('role', 'alert'); content.prepend(alert); }
            alert.textContent = mutation && error.name !== 'TypeError' && error.message ? error.message : errorText(error);

        }
        function settleOperation(operation) {
            unknownOperation = null;
            if (operation.kind === 'editor') { editorDraft = null; editorConflict = null; panel = 'view'; }
            if (operation.kind === 'schedule') { scheduleDraft = null; panel = 'view'; }
            if (operation.kind === 'detail') { detailDirty = false; panel = 'view'; }
            if (operation.kind === 'editor' || operation.kind === 'schedule') persistDraft();
        }
        function showOperationRecovery(canRetry = false) {
            const operation = unknownOperation;
            const note = canRetry ? 'Задача ще має попередню версію. Можна повторити ту саму дію.'
                : 'З’єднання перервалося. Перевірте, чи збережено дію, перш ніж повторювати.';
            showError(new Error(note), true);
            content.querySelectorAll('[data-dialog-operation-recovery]').forEach(button => button.remove());
            const button = document.createElement('button');
            button.type = 'button'; button.dataset.dialogOperationRecovery = '';
            button.textContent = canRetry ? 'Повторити ту саму дію' : 'Перевірити результат';
            button.addEventListener('click', () => { void run(operation, !canRetry); });
            content.prepend(button);
            button.focus({ preventScroll: true });
        }
        function submitOperation(kind, apply, patch = null) {
            if (unknownOperation || awaitingSessionChange || busy || needsRefresh) return;
            const previous = task;
            const id = global.crypto.randomUUID();
            void run({ id, kind, version: Number(previous.version), patch, execute: () => apply(previous, id) });
        }
        function focusViewAction() {
            const action = content.querySelector('[data-dialog-view]:not([hidden]) [data-dialog-complete]')
                || content.querySelector('[data-dialog-view]:not([hidden]) [data-dialog-edit]')
                || content.querySelector('[data-dialog-view]:not([hidden]) .park-dialog-more > summary');
            (action || dialog.querySelector('.park-task-dialog-head button')).focus({ preventScroll: true });
        }
        async function run(operation, reconcile = false) {
            if (awaitingSessionChange || busy || (needsRefresh && operation) || (unknownOperation && unknownOperation !== operation)) return;
            const draft = operation?.kind || '';
            busy = true;
            syncDraftState();
            hideDiscard();
            content.setAttribute('aria-busy', 'true');
            content.querySelectorAll('button, input, textarea, select').forEach(control => { control.disabled = true; });
            try {
                if (reconcile) {
                    if (operation.kind === 'detail') {
                        // These APIs have no operation receipt. Reload without replaying the write.
                        await refresh();
                        if (!dialog.open || awaitingSessionChange) return;
                        settleOperation(operation);
                        render();
                        return;
                    }
                    await refresh();
                    if (awaitingSessionChange || !dialog.open) return;
                    const receipt = task.myDayOperation;
                    if ((operation.kind === 'cancel' && task.status === 'cancelled')
                        || (receipt?.id === operation.id && receipt.kind === operation.kind && receipt.version === operation.version)) {
                        settleOperation(operation);
                        render();
                        onReconciled?.(operation.kind);
                        focusViewAction();
                    } else if (Number(task.version) === operation.version) {
                        showOperationRecovery(true);
                    } else {
                        unknownOperation = null;
                        if (draft === 'editor') {
                            const current = editorSnapshot(task);
                            editorDraft = { ...operation.patch };
                            editorConflict = { patch: operation.patch, current };
                            render();
                        }
                        showError(new Error('Версія задачі змінилася. Перевірте поточні дані перед новою дією.'), true);
                    }
                    return;
                }
                if (operation) {
                    await operation.execute();
                    if (!dialog.open || awaitingSessionChange) return;
                    settleOperation(operation);
                    // Once the server accepted a mutation, recovery must reload, not repeat it.
                    needsRefresh = true;
                }
                await refresh();
                needsRefresh = false;
                focusViewAction();
            } catch (error) {
                if (dialog.open && !awaitingSessionChange) {
                    if (reconcile || (operation && !needsRefresh && (error.outcomeUnknown || error.name === 'TypeError'))) {
                        unknownOperation = operation;
                        showOperationRecovery();
                        return;
                    }
                    if (!needsRefresh && operation === unknownOperation) unknownOperation = null;
                    const missing = content.querySelector('.park-schedule-progress details');
                    if (draft === 'complete' && error.status === 409 && missing) missing.open = true;
                    if (draft === 'editor' && error.status === 409 && !needsRefresh) {
                        editorConflict = { patch: editorPatch(editorSnapshot(task), editorDraft) };
                        showEditorConflict();
                    } else if (editorSubmitBlocked() && !needsRefresh) {
                        showEditorConflict();
                    } else showError(error, !needsRefresh);
                    if (needsRefresh) {
                        content.querySelector('[role="alert"]').textContent = 'Зміни збережено, але не вдалося оновити задачу. Повторіть завантаження.';
                        if (!content.querySelector('[data-dialog-reload]')) {
                            const retry = document.createElement('button');
                            retry.type = 'button'; retry.dataset.dialogReload = '';
                            retry.textContent = 'Повторити завантаження';
                            retry.addEventListener('click', () => { void run(null); });
                            content.prepend(retry);
                        }
                    }
                }
            }
            finally {
                busy = false;
                if (!awaitingSessionChange) syncDraftState();
                content.removeAttribute('aria-busy');
                content.querySelectorAll('button, input, textarea, select').forEach(control => {
                    if (awaitingSessionChange) return;
                    control.disabled = Boolean(unknownOperation && !control.hasAttribute('data-dialog-operation-recovery')
                        || needsRefresh && !control.hasAttribute('data-dialog-reload')
                        || control.hasAttribute('data-detail-disabled')
                        || editorSubmitBlocked() && control.matches('[data-dialog-editor] button[type=submit]'));
                });
            }
        }
        function render() {
            const due = selectDate(task);
            const executor = global.TaskUiShared?.taskOwnerLabel?.(task) || task.ownerLabel || task.owner_name || task.owner_username;
            const coAssignees = Array.isArray(task.co_assignees) ? task.co_assignees : [];
            const actor = Number(draftScope?.actor);
            const isAuthor = actor > 0 && actor === Number(task.createdByUserId ?? task.created_by_user_id);
            const isCoAssignee = actor > 0 && (task.co_assignee_user_ids || []).some(id => Number(id) === actor);
            const viewerLabel = isCoAssignee ? (isAuthor ? 'Постановник · Співвиконавець' : 'Співвиконавець') : roleLabel(taskRole(task));
            const ownerId = global.TaskUiShared?.taskOwnerUserId?.(task);
            const people = new Map(coAssignees.map(person => [Number(person.userId), actor === Number(person.userId) ? 'Я'
                : global.TaskUiShared?.taskPersonLabel?.(person) || person.name || person.username]));
            if (executor) people.set(ownerId, executor);
            const labels = global.TaskUiShared?.taskParticipantLabels?.(people) || people;
            const executorLabel = executor ? labels.get(ownerId) : '';
            const coAssigneeLabels = coAssignees.map(person => labels.get(Number(person.userId))).filter(Boolean);
            const actions = task.drawer?.actions || {};
            const bookingRule = task.controlMeta?.bookingRule || task.control_meta?.bookingRule;
            const print = bookingRule?.operation === 'pinata_print';
            const needsOrder = print && (!bookingRule.orderedAt || bookingRule.artworkNeedsReview);
            const assignmentReason = {
                multiple_shift_candidates: 'На зміні кілька кандидатів. Керівнику потрібно обрати виконавця.',
                no_assignable_owner: 'На потрібний час виконавця не знайдено. Потрібне призначення.'
            }[bookingRule?.assignmentReason];
            const hasInspection = task.checklist?.some(item => item.inspection_status);
            const completionLabel = hasInspection ? 'Завершити обхід' : bookingRule?.operation === 'pinata_print' ? 'Надруковано'
                : bookingRule?.operation === 'banquet_tables' ? 'Столи готові' : 'Виконати';
            const periodLabel = global.TaskUiShared?.taskPeriodLabel?.(task);
            const dialogPeriod = periodProgress({
                start: global.TaskUiShared?.taskDateKey?.(task.date), end: global.TaskUiShared?.taskActiveUntil?.(task), today: detailActions?.today?.()
            });
            const deadline = Date.parse(bookingRule?.dueAt || task.deadline || '');
            const dayRule = bookingRule?.operation === 'booking_day_task';
            const bookingOutcome = bookingOutcomes[bookingRule?.review?.outcome];
            const artwork = bookingRule?.artworkUrl && /^(?:https:\/\/[^\s/]|\/(?!\/|\\))[^\s\\]*$/iu.test(bookingRule.artworkUrl)
                ? bookingRule.artworkUrl : null;
            const depositRef = global.TaskUiShared?.taskBanquetDepositRef?.(task);
            const depositId = depositRef?.id;
            const extra = {
                review: actions.review && detailActions?.review ? 'Оцінити виконання' : null,
                people: actions.manageCoAssignees && detailActions?.people ? 'Змінити співвиконавців' : null,
                observers: actions.manageObservers && detailActions?.observers ? 'Спостерігачі і матеріали' : null,
                reassign: actions.reassign && detailActions?.reassign ? 'Змінити відповідального' : null,
                advanced: actions.edit && detailActions?.advanced ? 'Розширені параметри' : null,
                schedule: actions.reschedule && !['done', 'archived', 'cancelled'].includes(task.status) && detailActions?.schedule
                    ? 'Запланувати точний час' : null,
                status: actions.changeStatus && detailActions?.status ? 'Змінити стан' : null,
                deposit: depositId && detailActions?.canViewDeposit?.()
                    ? (detailActions.canConfirmDeposit() ? 'Підтвердити завдаток' : 'Переглянути завдаток') : null
            };
            const priorities = global.TaskUiShared?.TASK_PRIORITY_OPTIONS || [];
            const editorBase = editorSnapshot(task);
            // The draft keeps only the fields the user changed: a reschedule that moved the
            // task's dates must not leave stale dates in an untouched editor field.
            const editorValue = { ...editorBase, ...(editorDraft || {}) };
            const editorLabels = { title: 'Назва', description: 'Опис', priority: 'Пріоритет', date: 'З', activeUntil: 'По', deadline: 'Дедлайн' };
            const terms = editorTerms(task);
            const scheduleTask = ['park_schedule_manual', 'park_schedule_deadline'].includes(task.sourceModule);
            dialog.classList.toggle('park-task-dialog-schedule', scheduleTask);
            const fullTitle = task.title || `Задача #${taskId}`;
            const scheduleTitle = scheduleTask && fullTitle.match(/^(.*?) \((\d{4}-\d{2}-\d{2}) – (\d{4}-\d{2}-\d{2})\)$/u);
            title.textContent = scheduleTitle ? scheduleTitle[1] : fullTitle;
            statusBadge.textContent = statusLabel(task);
            statusBadge.classList.toggle('is-done', task.status === 'done');
            const description = typeof task.description === 'string' ? task.description.trim() : '';
            const showDescription = description && description !== fullTitle
                && !(scheduleTask && description === 'Внесіть графік на вказаний період і позначте задачу виконаною.');
            const source = task.drawer?.source;
            const dependencyTitles = (task.dependencies || []).map(item => item?.title).filter(Boolean);
            const expectedResult = task.expectedResult || task.expected_result || task.controlMeta?.expectedResult;
            const substitution = task.substitution;
            const substitutionState = { active: 'Погоджено', completed: 'Завершено' }[substitution?.state];
            const date = new Date(due ? `${due}T00:00:00Z` : NaN);
            const dateLabel = Number.isNaN(date.getTime()) ? due : dialogDateFormat.format(date);
            const moreAction = kind => extra[kind]
                ? `<button type="button" data-open-detail-action="${kind}">${icon(kind)}${extra[kind]}</button>` : '';
            const taskActions = (actions.reschedule && reschedule
                ? `<button type="button" data-open-schedule>${icon('calendar')}Перенести</button>` : '')
                + ['schedule', 'status', 'review', 'advanced'].map(moreAction).join('');
            const relatedActions = ['reassign', 'people', 'observers', 'deposit'].map(moreAction).join('');
            const cancelAction = actions.cancel && cancel
                ? `<button type="button" data-dialog-cancel-task>${icon('cancel')}Скасувати задачу</button>` : '';
            // «Відкрити період» (Г21): an approver opens or rejects a past-days request right in the task.
            const unlockMeta = (task.controlMeta || task.control_meta || {}).scheduleUnlock;
            const unlockRequestId = task.sourceModule === 'schedule_unlock' && unlockMeta?.requestId
                && !['done', 'archived', 'cancelled'].includes(task.status) && detailActions?.scheduleUnlockDecision
                ? unlockMeta.requestId : null;
            const unlockActions = unlockRequestId ? `<div class="park-task-dialog-buttons" data-schedule-unlock>
                <button type="button" class="park-dialog-primary" data-schedule-unlock-decision="approve">Відкрити на 24 год</button>
                <button type="button" data-schedule-unlock-decision="reject">Відхилити</button>
            </div>` : '';
            content.innerHTML = `<section data-dialog-view>
            ${scheduleTitle?.[2] ? renderSchedulePeriod(scheduleTitle[2], scheduleTitle[3]) : ''}
            ${showDescription ? `<p class="park-task-dialog-description">${escape(description)}</p>` : ''}
            ${task.sourceModule === 'birthday_calls' && task.status !== 'archived' ? '<div class="park-task-dialog-buttons"><a class="park-dialog-primary park-dialog-open" href="/customers?businessContext=event_genix&tab=calls">Відкрити дзвінки</a></div>' : ''}
            ${task.sourceType === 'catalog_print' && !['done', 'cancelled', 'archived'].includes(task.status) ? '<div class="park-task-dialog-buttons"><button type="button" class="park-dialog-primary park-dialog-open" data-open-catalog>Відкрити каталог</button></div>' : ''}
            ${renderScheduleTaskProgress(task.scheduleProgress)}
            ${task.scheduleWishes ? global.ScheduleWishes?.listHtml(task.scheduleWishes.failed ? task.scheduleWishes : { periods: [task.scheduleWishes] }, [task.scheduleWishes.from]) || '' : ''}
            <dl class="park-task-dialog-facts">
                <div${dialogPeriod ? ' class="park-task-fact-period"' : ''}><dt>${periodLabel ? 'Період' : global.TaskUiShared?.taskDateLabel?.(task) || 'Дата'}</dt><dd>${dialogPeriod
                    ? `${icon('period')}<span><span class="park-task-dialog-range">з <time datetime="${escape(dialogPeriod.start)}">${escape(dialogDayFormat.format(new Date(dialogPeriod.start + 'T00:00:00Z')))}</time> по <time datetime="${escape(dialogPeriod.end)}">${escape(dialogDateFormat.format(new Date(dialogPeriod.end + 'T00:00:00Z')))}</time></span><small>${escape(dialogPeriod.state === 'running' ? periodNote(dialogPeriod) : `${periodNote(dialogPeriod)} · ${dialogPeriod.total} дн.`)}</small></span>`
                    : periodLabel ? escape(periodLabel) : due ? `${icon('calendar')}<time datetime="${escape(due)}">${escape(dateLabel)}</time>` : 'Без дати'}</dd></div>
                ${executor ? `<div class="park-task-fact-owner"><dt>Відповідальний</dt><dd>${global.renderPersonAvatar(task.owner_avatar_url, executor, { className: 'park-task-dialog-avatar' })}<span>${escape(executorLabel)}</span>${global.ChatWrite?.slotHtml({ userId: global.TaskUiShared?.taskOwnerUserId?.(task), name: executor }) || ''}</dd></div>` : bookingRule ? '<div><dt>Відповідальний</dt><dd>Потрібно призначити</dd></div>' : ''}
                ${!periodLabel && Number.isFinite(deadline) ? `<div><dt>${bookingRule && !dayRule ? 'Готовність до' : 'Дедлайн'}</dt><dd><time datetime="${new Date(deadline).toISOString()}">${escape(bookingDeadlineFormat.format(deadline))}</time></dd></div>` : ''}
                ${bookingRule ? `<div><dt>${dayRule ? 'Створено автоматично' : 'Правило'}</dt><dd>${escape(bookingRule.ruleName)}</dd></div>` : ''}
                <div class="park-task-fact-role"><dt>Моя роль</dt><dd>${escape(viewerLabel || 'Перегляд')}</dd></div>
                ${task.scheduleSupervisors?.length ? `<div><dt>Контролюють</dt><dd>${escape(task.scheduleSupervisors.join(', '))}</dd></div>` : ''}
                ${coAssigneeLabels.length ? `<div><dt>Співвиконавці</dt><dd>${escape(coAssigneeLabels.join(', '))}</dd></div>` : ''}
                ${task.review_score != null ? `<div><dt>Оцінка</dt><dd>${escape(task.review_score)} / 10</dd></div>` : ''}
            </dl>
            ${bookingRule?.artworkNeedsReview ? '<p role="status">Макет змінився після замовлення. Звірте файл і підтвердьте актуальний друк.</p>' : ''}
            ${print && !artwork ? '<p>Макет недоступний. Перевірте його в бронюванні перед друком.</p>' : ''}
            ${bookingRule?.orderedAt && !bookingRule.artworkNeedsReview ? '<p>Друк замовлено</p>' : ''}
            ${!executor && assignmentReason ? `<p>${escape(assignmentReason)}</p>` : ''}
            ${needsOrder && artwork && !bookingRule.artworkNeedsReview && actions.complete ? '<p>Відкрийте макет. Для замовлення позначте «Замовлено». Готовий друк можна підтвердити одразу.</p>' : ''}
            ${artwork ? `<p><a href="${escape(artwork)}" target="_blank" rel="noopener noreferrer">Відкрити макет піньяти</a></p>` : ''}
            ${bookingOutcome ? `<p><strong>Результат перевірки</strong> · ${escape(bookingOutcome)}</p>` : ''}
            ${actions.reviewBookingOutcome && detailActions?.bookingOutcome ? `<form data-booking-outcome>
                <label>Результат після події <select name="outcome" required><option value="">Оберіть результат</option>${Object.entries(bookingOutcomes).map(([value, label]) => `<option value="${value}"${bookingRule?.review?.outcome === value ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
                <button type="submit">Зберегти результат</button>
            </form>` : ''}
            ${taskOutcomeBlock(task, actions, detailActions)}
            ${unlockRequestId ? `<p data-schedule-unlock-period>Відкрити дні ${escape(unlockMeta.dateFrom === unlockMeta.dateTo ? unlockMeta.dateFrom : `${unlockMeta.dateFrom} – ${unlockMeta.dateTo}`)} для ${escape(unlockMeta.requesterName || 'співробітника')} на 24 години.</p>${unlockActions}` : ''}
            ${substitution?.id && substitutionState ? `<p data-task-substitution>Підміна №${escape(substitution.id)} · ${substitutionState}</p>` : ''}
            ${expectedResult ? `<p><strong>Очікуваний результат</strong> · ${escape(expectedResult)}</p>` : ''}
            ${dependencyTitles.length ? `<p><strong>Залежності</strong> · ${escape(dependencyTitles.join(', '))}</p>` : ''}
            ${inspection && global.TaskInspection ? global.TaskInspection.render(task, actions.changeStatus || actions.complete) : ''}
            ${showChecklist && task.checklist?.length && !hasInspection ? `<details class="park-task-dialog-checklist"><summary>Чекліст</summary>
                <ul>${task.checklist.map(item => `<li>${escape(item.title)} · ${item.is_done ? 'Виконано' : 'До виконання'}`).join('')}</ul>
            </details>` : ''}
            ${(actions.readHistory && loadHistory) || source ? `<div class="park-task-dialog-context">
                ${actions.readHistory && loadHistory ? `<details data-task-dialog-history><summary>${icon('history')}Історія<span aria-hidden="true"></span></summary><div data-task-history-content aria-live="polite"></div></details>` : ''}
                ${source ? `<p class="park-task-dialog-source">${source.href ? `<a href="${escape(source.href)}">${escape(source.label)}</a>` : escape(source.label)}</p>` : ''}
            </div>` : ''}
            <div class="park-task-dialog-buttons park-task-dialog-footer">
                ${taskActions || relatedActions || cancelAction ? `<details class="park-dialog-more"><summary>${icon('more')}Ще${icon('chevron')}</summary><div class="park-dialog-more-panel">
                    ${taskActions ? `<div class="park-dialog-more-group">${taskActions}</div>` : ''}
                    ${relatedActions ? `<div class="park-dialog-more-group">${relatedActions}</div>` : ''}
                    ${cancelAction ? `<div class="park-dialog-more-group park-dialog-more-danger">${cancelAction}</div>` : ''}
                </div></details>` : ''}
                ${actions.edit && save ? `<button type="button" data-dialog-edit>${icon('edit')}Редагувати</button>` : ''}
                ${actions.complete && needsOrder && detailActions?.pinataOrdered ? '<button type="button" class="park-dialog-primary" data-dialog-pinata-ordered>Замовлено</button>' : ''}
                ${actions.complete && complete ? `<button type="button"${needsOrder && detailActions?.pinataOrdered ? '' : ' class="park-dialog-primary"'} data-dialog-complete>${icon('done')}${completionLabel}</button>` : ''}
            </div></section>
            ${actions.edit && save ? `<form data-dialog-editor hidden>
                <h3>Редагування задачі</h3>
                <label for="my-day-edit-title">Назва</label><input id="my-day-edit-title" name="title" required value="${escape(editorValue.title)}">
                <label for="my-day-edit-description">Опис</label><textarea id="my-day-edit-description" name="description" rows="4">${escape(editorValue.description)}</textarea>
                ${editorConflict?.current ? `<div role="status"><p>Перевірте актуальні значення перед збереженням чернетки.</p><ul>${Object.keys(editorConflict.patch).map(field => `<li>${editorLabels[field]}: ${escape(field === 'priority' ? priorities.find(item => item.value === editorConflict.current[field])?.label || editorConflict.current[field] : editorConflict.current[field] || '—')}</li>`).join('')}</ul></div>` : ''}
                <label for="my-day-edit-priority">Пріоритет</label><select id="my-day-edit-priority" name="priority">${priorities.map(item => `<option value="${escape(item.value)}" ${item.value === editorValue.priority ? 'selected' : ''}>${escape(item.label)}</option>`).join('')}</select>
                ${terms ? `<fieldset class="park-dialog-terms"><legend>Терміни</legend>
                    ${terms === 'period' ? `<div class="park-dialog-terms-row">
                        <label for="my-day-edit-date">З<input id="my-day-edit-date" name="date" type="date" required value="${escape(editorValue.date)}"></label>
                        <label for="my-day-edit-until">По<input id="my-day-edit-until" name="activeUntil" type="date" min="${escape(editorValue.date)}" value="${escape(editorValue.activeUntil)}"></label>
                    </div><p class="park-dialog-hint">Залиште «По» порожнім, якщо задачу треба виконати за один день.</p>` : ''}
                    ${terms === 'deadline' ? `<label for="my-day-edit-deadline">Дедлайн (Київ)</label><input id="my-day-edit-deadline" name="deadline" type="datetime-local" value="${escape(editorValue.deadline)}">` : ''}
                    ${terms === 'slot' ? '<p class="park-dialog-hint">У задачі точний час. Змінити його можна в «Ще → Запланувати точний час».</p>' : ''}
                </fieldset>` : ''}
                ${extra.advanced ? `<button type="button" class="park-dialog-link" data-open-detail-action="advanced">${icon('advanced')}Категорія, режим і видимість</button>` : ''}
                <div class="park-task-dialog-buttons"><button type="submit" class="park-dialog-primary">Зберегти зміни</button><button type="button" data-dialog-back>Назад до перегляду</button></div>
            </form>` : ''}
            ${actions.reschedule && reschedule ? `<form data-dialog-schedule hidden><h3>Перенесення задачі</h3>
                <label for="my-day-reschedule-date">Нова дата</label><input id="my-day-reschedule-date" name="date" type="date" required${detailActions?.today ? ` min="${escape(detailActions.today())}"` : ''} value="${escape(scheduleDraft ?? due ?? '')}">
                <div class="park-task-dialog-buttons"><button type="submit" class="park-dialog-primary">Перенести на обрану дату</button><button type="button" data-dialog-back>Назад до перегляду</button></div>
            </form>` : ''}
            <section data-dialog-detail-action hidden></section>`;
            bindTaskHistory(content.querySelector('[data-task-dialog-history]'), loadHistory, controller.signal);
            if (inspection) global.TaskInspection?.bind(content.querySelector('[data-inspection-root]'), task, inspection, refresh, controller.signal);
            const editor = content.querySelector('[data-dialog-editor]');
            const schedule = content.querySelector('[data-dialog-schedule]');
            const view = content.querySelector('[data-dialog-view]');
            content.querySelector('[data-refresh-schedule-progress]')?.addEventListener('click', () => { void run(); });
            const detail = content.querySelector('[data-dialog-detail-action]');
            const more = view.querySelector('.park-dialog-more');
            more?.addEventListener('toggle', fitMoreMenu);
            function showPanel(next, focus = true) {
                const previous = panel;
                panel = (next === 'edit' && editor) || (next === 'schedule' && schedule) || next === 'detail' ? next : 'view';
                view.hidden = panel !== 'view';
                // The head stays the same on every panel, so the dialog does not jump between them.
                statusBadge.hidden = false;
                dialog.dataset.panel = panel;
                if (editor) editor.hidden = panel !== 'edit';
                if (schedule) schedule.hidden = panel !== 'schedule';
                detail.hidden = panel !== 'detail';
                if (more) more.open = false;
                if (focus) {
                    const target = panel === 'edit' ? editor.elements.title : panel === 'schedule' ? schedule.elements.date
                        : previous === 'schedule' || previous === 'detail' ? more?.querySelector('summary') : view.querySelector('[data-dialog-edit]');
                    target?.focus();
                }
            }
            showPanel(panel, false);
            content.querySelector('[data-dialog-edit]')?.addEventListener('click', () => showPanel('edit'));
            content.querySelector('[data-open-schedule]')?.addEventListener('click', () => showPanel('schedule'));
            content.querySelectorAll('[data-open-detail-action]').forEach(button => {
                button.addEventListener('click', () => {
                    if (isDirty()) { preventLoss({ preventDefault() {} }); return; }
                    const kind = button.dataset.openDetailAction;
                    detail.dataset.dialogDetailAction = kind;
                    showPanel('detail');
                    bindDetailAction(detail, {
                        kind, task, depositId, api: detailActions, signal: controller.signal, labels,
                        dirty(value) { detailDirty = value; syncDraftState(); },
                        back() { detailDirty = false; detail.replaceChildren(); showPanel('view'); syncDraftState(); },
                        submit(apply) { submitOperation('detail', apply); },
                        termsInEditor: terms === 'period' || terms === 'deadline'
                    });
                });
            });
            content.querySelectorAll('[data-dialog-back]').forEach(button => button.addEventListener('click', () => showPanel('view')));
            editor?.addEventListener('input', () => {
                if (editor.elements.activeUntil && editor.elements.date) editor.elements.activeUntil.min = editor.elements.date.value;
                const value = Object.fromEntries(new FormData(editor));
                const changed = editorPatch(editorBase, value);
                editorDraft = Object.keys(changed).length ? changed : null;
                persistDraft();
                syncDraftState();
            });
            editor?.addEventListener('submit', event => {
                event.preventDefault();
                if (editorSubmitBlocked()) return;
                const values = Object.fromEntries(new FormData(editor));
                const patch = editorPatch(editorBase, values);
                if (!Object.keys(patch).length) return;
                editorDraft = { ...patch };
                submitOperation('editor', (previous, id) => save(previous, editorRequest(patch, values), id), patch);
            });
            content.querySelector('[data-dialog-complete]')?.addEventListener('click', () => {
                if (isDirty()) { preventLoss({ preventDefault() {} }); return; }
                submitOperation('complete', async (previous, id) => {
                    if (depositRef) {
                        if (!depositId) {
                            throw Object.assign(new Error('У задачі немає коректного посилання на завдаток.'), { status: 409 });
                        }
                        const projection = detailActions?.canViewDeposit?.()
                            ? await detailActions.loadDeposit(depositId, controller.signal).catch(error => {
                                if (error?.status === 403) return null;
                                throw Object.assign(new Error('Не вдалося перевірити завдаток, спробуйте знову.'), { status: 409 });
                            }) : null;
                        if (!isConfirmedDeposit(projection) || controller.signal.aborted) {
                            throw Object.assign(new Error('Спочатку підтвердьте завдаток або зверніться до бухгалтера.'), { status: 409 });
                        }
                    }
                    return complete(previous, id);
                });
            });
            content.querySelector('[data-open-catalog]')?.addEventListener('click', async event => {
                const button = event.currentTarget;
                button.disabled = true;
                try {
                    await loadCatalogAssets();
                    if (!dialog.open) return;
                    void global.AutoCatalog.open(task.sourceId);
                    // Confirming the print closes this task on the server.
                    global.document.getElementById('autoCatalogDialog').addEventListener('close', async () => {
                        if (!dialog.open || isDirty()) return;
                        await run();
                        if (task.status === 'done') onReconciled?.('complete');
                    }, { once: true });
                } catch (error) {
                    showError(error, true);
                } finally {
                    button.disabled = false;
                }
            });
            content.querySelector('[data-dialog-pinata-ordered]')?.addEventListener('click', () => {
                if (isDirty()) { preventLoss({ preventDefault() {} }); return; }
                submitOperation('detail', detailActions.pinataOrdered);
            });
            content.querySelectorAll('[data-schedule-unlock-decision]').forEach(button => button.addEventListener('click', () => {
                if (isDirty()) { preventLoss({ preventDefault() {} }); return; }
                const decision = button.dataset.scheduleUnlockDecision;
                submitOperation('detail', () => detailActions.scheduleUnlockDecision(unlockRequestId, decision));
            }));
            content.querySelector('[data-booking-outcome]')?.addEventListener('submit', event => {
                event.preventDefault();
                if (isDirty()) { preventLoss({ preventDefault() {} }); return; }
                const outcome = event.currentTarget.elements.outcome.value;
                submitOperation('detail', () => detailActions.bookingOutcome(outcome));
            });
            content.querySelector('[data-task-outcome]')?.addEventListener('submit', async event => {
                event.preventDefault();
                if (isDirty()) { preventLoss({ preventDefault() {} }); return; }
                const field = event.currentTarget.elements.reason;
                const reason = field.value.trim();
                const action = event.submitter?.value;
                if (action === 'request' && !reason) {
                    field.setCustomValidity('Опишіть причину');
                    field.reportValidity();
                    field.addEventListener('input', () => field.setCustomValidity(''), { once: true });
                    return;
                }
                if (action === 'request') { submitOperation('detail', () => detailActions.requestExcuse(reason)); return; }
                if (['excused', 'rejected'].includes(action)) { submitOperation('detail', () => detailActions.decideExcuse(action, reason)); return; }
                const missed = action === 'missed';
                if (!missed && !['mistake', 'created_by_mistake'].includes(action)) return;
                const confirmed = await global.confirmModal?.(missed
                    ? 'Закрити задачу як «Не виконано»? У показниках вона лишиться простроченою.'
                    : 'Закрити задачу як створену помилково? На показники вона не вплине.', {
                    type: 'warning', okText: 'Закрити задачу', cancelText: 'Залишити задачу',
                    initialFocus: '.confirm-cancel', container: dialog
                });
                if (!confirmed || !dialog.open) return;
                submitOperation('detail', () => action === 'created_by_mistake'
                    ? detailActions.decideExcuse(action, reason)
                    : detailActions.taskOutcome(missed ? 'missed' : 'created_by_mistake', reason));
            });
            content.querySelector('[data-dialog-cancel-task]')?.addEventListener('click', async () => {
                if (isDirty()) { preventLoss({ preventDefault() {} }); return; }
                const confirmed = await global.confirmModal?.('Скасувати цю задачу? Виконавці побачать її в історії.', {
                    type: 'warning', okText: 'Скасувати задачу', cancelText: 'Залишити задачу',
                    initialFocus: '.confirm-cancel', container: dialog
                });
                if (confirmed && dialog.open) submitOperation('cancel', cancel);
            });
            schedule?.addEventListener('input', () => {
                scheduleDraft = schedule.elements.date.value === (due || '') ? null : schedule.elements.date.value;
                persistDraft();
                syncDraftState();
            });
            schedule?.addEventListener('submit', event => {
                event.preventDefault();
                const selectedDate = schedule.elements.date.value;
                submitOperation('schedule', (previous, id) => reschedule(selectedDate, previous, id));
            });
        }
        async function refresh() {
            const loaded = await load(controller.signal);
            if (!dialog.open || awaitingSessionChange) return;
            task = loaded?.task || loaded?.data || loaded;
            if (!task?.id) throw Object.assign(new Error('Task unavailable'), { status: 401 });
            if (editorSubmitBlocked()) {
                editorConflict.current = editorSnapshot(task);
                editorDraft = { ...editorConflict.patch };
            }
            if (!checkedSessionDraft && draftKey) {
                checkedSessionDraft = true;
                const stored = readSessionDraft(draftKey);
                if (stored && (task.business_context || task.businessContext) === draftScope.business) {
                    const current = editorSnapshot(task);
                    const patch = editorPatch(current, stored.fields);
                    if (task.drawer?.actions?.edit && Object.keys(patch).length) {
                        panel = 'edit';
                        editorDraft = { ...patch };
                        if (Number(stored.version) !== Number(task.version)) editorConflict = { patch, current, version: stored.version };
                    }
                    if (task.drawer?.actions?.reschedule && /^\d{4}-\d{2}-\d{2}$/.test(stored.scheduleDate || '')) {
                        scheduleDraft = stored.scheduleDate;
                        if (!editorDraft) panel = 'schedule';
                    }
                    syncDraftState();
                }
                if (stored && !editorDraft && !scheduleDraft) writeSessionDraft(draftKey, null);
            }
            render();
        }
        async function initialLoad() {
            try { await refresh(); }
            catch (error) {
                if (!dialog.open || awaitingSessionChange) return;
                content.replaceChildren();
                showError(error);
                const retry = document.createElement('button');
                retry.type = 'button'; retry.textContent = 'Спробувати ще раз';
                retry.addEventListener('click', () => { retry.disabled = true; void initialLoad(); });
                if (![400, 403, 404].includes(error.status)) content.append(retry);
            }
        }
        void initialLoad();
        return dialog;
    }

    function preservePosition(root) {
        if (!root) return null;
        const previous = document.activeElement;
        const within = root.contains(previous);
        const task = within ? previous.closest('.cabinet-task-card') : null;
        const id = task?.getAttribute('data-task-id');
        const attr = within ? positionAttrs.find(name => previous.hasAttribute(name)) : null;
        const value = attr && previous.getAttribute(attr);
        const group = within && previous.closest('[data-park-task-group]')?.dataset.parkTaskGroup;
        const nextId = task?.nextElementSibling?.getAttribute('data-task-id')
            || task?.previousElementSibling?.getAttribute('data-task-id');
        const fieldId = within && previous.id;
        const previousTop = within ? previous.getBoundingClientRect().top : 0;
        const x = global.scrollX;
        const y = global.scrollY;
        return () => {
            const byTask = identifier => identifier && root.querySelector(`.cabinet-task-card[data-task-id="${CSS.escape(identifier)}"]`);
            const byAttr = scope => attr && scope.querySelector(`[${attr}="${CSS.escape(value)}"]`);
            const byGroup = group && root.querySelector(`[data-park-task-group="${CSS.escape(group)}"]`);
            const card = byTask(id);
            const replacement = within && ((id && card && byAttr(card)) || (!id && byAttr(root))
                || (fieldId && root.querySelector(`#${CSS.escape(fieldId)}`))
                || byTask(nextId)?.querySelector('[data-cabinet-task-action="open"]')
                || byGroup || root.querySelector('[data-park-task-group="today"]'));
            global.scrollTo(x, y);
            if (replacement && !previous.isConnected) {
                const nextTop = replacement.getBoundingClientRect().top;
                if (previousTop >= 0 && previousTop < global.innerHeight && (nextTop < 0 || nextTop >= global.innerHeight)) {
                    global.scrollBy(0, nextTop - previousTop);
                }
                replacement.focus({ preventScroll: true });
            }
        };
    }

    const iconPaths = {
        work: 'M4 7h16v13H4z M8 7V4h8v3 M4 12h16',
        personal: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2',
        calendar: 'M4 6h16v14H4z M4 10h16 M8 4v4 M16 4v4',
        period: 'M4 6h16v14H4z M4 10h16 M8 4v4 M16 4v4 M7.5 15h9 m-2-2 2 2-2 2',
        done: 'm5 12 4 4L19 6',
        edit: 'm4 20 4-1L20 7l-3-3L5 16z M14 7l3 3',
        history: 'M3 12a9 9 0 1 1 3 6.7 M3 6v6h6 M12 7v5l3 2',
        more: 'M5 12h.01 M12 12h.01 M19 12h.01',
        chevron: 'm7 10 5 5 5-5',
        schedule: 'M12 7v5l3 2 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z',
        status: 'm3 7 2 2 3-4 M11 7h10 M3 14h5 M11 14h10 M3 20h5 M11 20h10',
        review: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z',
        advanced: 'M4 7h16 M4 17h16 M8 4v6 M15 14v6',
        reassign: 'M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z M3 20v-2a5 5 0 0 1 5-5h2 M13 17h8 m-3-3 3 3-3 3',
        people: 'M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z M3 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2 M17 4a4 4 0 0 1 0 7 M19 14a4 4 0 0 1 3 4v3',
        observers: 'm8 12 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l8-8 M7 13a1.5 1.5 0 0 0 2 2l7-7',
        deposit: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3Z M9 8h6 M9 12h6',
        cancel: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M9 9l6 6 M15 9l-6 6',
        urgency: 'M12 4 2 21h20L12 4Z M12 10v4 M12 17h.01',
        overdue: 'M12 8v5 M12 16h.01 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z'
    };

    function icon(name) {
        return `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${iconPaths[name]}"/></svg>`;
    }

    const DAY_MS = 86400000;
    const shortDate = date => date.slice(8, 10) + '.' + date.slice(5, 7);
    const fullDate = date => date.split('-').reverse().join('.');

    // A multi-day task («з … по …»): which day of the period it is and how much is left.
    function periodProgress(period) {
        const start = period?.start;
        const end = period?.end;
        const today = period?.today;
        if (![start, end, today].every(value => /^\d{4}-\d{2}-\d{2}$/.test(value || '')) || end <= start) return null;
        const days = value => Math.round(Date.parse(value + 'T00:00:00Z') / DAY_MS);
        const total = days(end) - days(start) + 1;
        const state = today < start ? 'upcoming' : today > end ? 'ended' : today === end ? 'last' : 'running';
        return {
            start, end, total, state,
            day: Math.min(total, Math.max(0, days(today) - days(start) + 1)),
            left: Math.max(0, days(end) - days(today))
        };
    }

    function periodNote(progress) {
        if (!progress) return '';
        if (progress.state === 'upcoming') return `Почнеться ${shortDate(progress.start)}`;
        if (progress.state === 'ended') return 'Період минув';
        if (progress.state === 'last') return 'Останній день';
        return `День ${progress.day} з ${progress.total}`;
    }

    function renderPeriodRange(progress) {
        const escape = global.escapeHtml;
        const sameYear = progress.start.slice(0, 4) === progress.end.slice(0, 4);
        return `<span class="park-task-range" aria-label="${escape(`З ${fullDate(progress.start)} по ${fullDate(progress.end)}`)}">
            <span><small>з</small> <time datetime="${escape(progress.start)}">${escape(sameYear ? shortDate(progress.start) : fullDate(progress.start))}</time></span>
            <span><small>по</small> <time datetime="${escape(progress.end)}">${escape(fullDate(progress.end))}</time></span>
        </span>`;
    }

    function renderCard({ id, title, status, due, priority, mode, modeLabel, blocked, postponementBadge, substitution,
        isAi, dueState, overdueDays, periodLabel, period, time, canReschedule, canMoveToToday, role, executor, canEdit = true, canComplete = true }) {
        const escape = global.escapeHtml;
        const progress = periodProgress(period);
        const periodClass = progress ? ` park-task-card--period is-period-${progress.state}` : '';
        const periodChip = progress ? `<span class="park-task-period" title="Задача на кілька днів: ${escape(progress.total)} дн.">
            ${icon('period')}<span>${escape(periodNote(progress))}</span>
            ${progress.state === 'running' || progress.state === 'upcoming'
                ? `<span class="park-task-period-meter" aria-hidden="true"><span style="inline-size:${Math.round(progress.day / progress.total * 100)}%"></span></span>` : ''}
        </span>` : '';
        const attrs = `data-task-id="${id || ''}"`;
        const control = (action, label, className, enabled = true, extra = '') => `<button type="button" class="${className}" data-cabinet-task-action="${action}" ${attrs} ${extra} ${id && enabled ? '' : 'disabled'}>${label}</button>`;
        const stateLabel = blocked ? 'Заблоковано' : dueState === 'waiting' ? 'Чекаю'
            : status === 'in_progress' ? 'У роботі' : 'До виконання';
        const substitutionStates = { active: 'Погоджено', completed: 'Завершено' };
        const agreementState = substitutionStates[substitution?.state];
        return `<article class="cabinet-task-card park-task-card priority-${escape(priority)}${periodClass}" ${attrs} data-task-status="${escape(status)}" data-task-due-state="${escape(dueState)}"${progress ? ` data-task-period="${escape(progress.state)}"` : ''}>
            <div class="park-task-heading">
                <span class="park-task-state">${stateLabel}</span>
                <span class="park-task-kind" data-park-task-mode="${escape(mode)}">${escape(modeLabel)}</span>
            </div>
            ${control('open', `<span class="park-task-title-text">${isAi ? '<span class="task-ai-created-marker" aria-label="Створено з допомогою AI">AI</span> ' : ''}${escape(title)}</span>`, 'park-task-title', true, `aria-haspopup="dialog" title="${escape(title)}"`)}
            <div class="park-task-facts">
                ${periodChip}
                ${overdueDays > 0 ? `<span class="park-task-overdue">${icon('overdue')}Прострочено: ${overdueDays} дн.</span>` : ''}
                ${role !== 'executor' && executor ? `<span>Виконує ${escape(executor)}</span>` : ''}
                ${postponementBadge || ''}
                ${substitution?.id && agreementState ? `<span data-task-substitution>Підміна №${escape(substitution.id)} · ${agreementState}</span>` : ''}
            </div>
            ${blocked ? `<p id="park-task-blocked-${id}" class="park-task-blocked">${escape(blocked)}</p>` : ''}
            <div class="park-task-footer">
                <span class="park-task-date${progress ? ' park-task-date--range' : ''}">${icon(progress ? 'period' : 'calendar')}${progress ? renderPeriodRange(progress) : periodLabel ? escape(periodLabel) : due ? `<time datetime="${escape(due)}">${escape(due.split('-').reverse().join('.'))}${time ? ` <span class="park-task-time">${escape(time)}</span>` : ''}</time>` : 'Без дати'}</span>
                <div class="park-task-actions">
                    ${canReschedule || canEdit ? `<details class="park-task-menu">
                        <summary aria-label="Більше дій">${icon('more')}</summary>
                        <div class="park-task-menu-items">
                            ${canMoveToToday ? control('move-to-today', `${icon('done')}На сьогодні`, 'park-task-secondary', true, 'data-cabinet-move-undo="true"') : ''}
                            ${canReschedule ? control('reschedule-date', `${icon('calendar')}Перенести`, 'park-task-secondary', true, 'aria-haspopup="dialog"') : ''}
                            ${canEdit ? control('edit', `${icon('edit')}Редагувати`, 'park-task-secondary') : ''}
                        </div>
                    </details>` : ''}
                    ${role === 'executor' && canComplete && !blocked
                        ? control('done', `${icon('done')}<span>Виконати</span>`, 'cabinet-task-action-done park-task-done') : ''}
                </div>
            </div>
        </article>`;
    }

    function transitionCompletion(card, update) {
        const lane = card?.closest('[data-park-period]');
        if (!lane || typeof document.startViewTransition !== 'function'
            || global.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
        const period = lane.dataset.parkPeriod;
        const scope = lane.closest('.park-my-day');
        const names = new Map();
        const markCards = current => current?.querySelectorAll('.park-task-card[data-task-id]').forEach(item => {
            const name = `park-${period}-${item.dataset.taskId}`;
            if ([...names.values()].includes(name)) return;
            item.style.viewTransitionName = name;
            names.set(item, name);
        });
        markCards(lane);
        scope.classList.add('is-completing-task');
        const transition = document.startViewTransition(() => {
            update();
            names.clear();
            markCards(scope.querySelector(`[data-park-period="${period}"]`));
        });
        transition.finished.catch(() => {}).finally(() => {
            names.forEach((_, item) => item.style.removeProperty('view-transition-name'));
            scope.classList.remove('is-completing-task');
        });
        return true;
    }

    // Card «Більше дій» menus are <details>: close the open one on Escape and return
    // focus to its trigger. Capture phase, so page-wide Escape handlers cannot swallow it.
    global.document?.addEventListener?.('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        const menu = event.target?.closest?.('.park-task-menu[open]')
            || document.querySelector('.park-my-day .park-task-menu[open]');
        if (!menu || menu.closest('dialog')) return;
        event.preventDefault();
        event.stopPropagation();
        menu.open = false;
        menu.querySelector('summary')?.focus();
    }, true);

    global.ProfileMyDay = Object.freeze({ preservePosition, renderCard, taskRole, roleLabel, openTaskDialog, transitionCompletion, kyivDateTimeToIso,
        clearSessionDrafts, sessionDraftKey, readSessionDraft, writeSessionDraft });
}(window));
