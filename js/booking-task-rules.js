(function attachBookingTaskRules(global) {
    'use strict';

    const bookingDayOperation = 'booking_day_task';
    const operations = {
        [bookingDayOperation]: 'Задача в день бронювання',
        pinata_print: 'Друк піньяти',
        banquet_tables: 'Підготовка столів'
    };
    const states = { draft: 'Чернетка', enabled: 'Увімкнено', paused: 'Призупинено' };
    const conflictSources = {
        booking_task_rules: 'Правила підготовки', booking_settings: 'Автоматизація бронювань', booking_events: 'Системні правила'
    };
    const triggers = {
        booking_create: 'При створенні бронювання', booking_confirm: 'При підтвердженні',
        'booking.created': 'При створенні бронювання', 'booking.t24': 'Напередодні',
        'booking.day_of': 'У день події', 'booking.completed': 'Після події'
    };
    const units = [[1, 'хвилин'], [60, 'годин'], [1440, 'днів']];
    const categoryLabels = {
        quest: 'Квести', master_class: 'Майстер-класи', pinata: 'Піньяти', show: 'Шоу',
        banquet: 'Банкети', animation: 'Анімація', custom: 'Індивідуальні програми'
    };
    const reasons = {
        booking_cancelled: 'Бронювання скасовано',
        booking_not_confirmed: 'Бронювання очікує підтвердження',
        product_mismatch: 'Продукт не відповідає правилу',
        category_mismatch: 'Категорія не відповідає правилу',
        no_tables: 'У банкеті не вказано кількість столів',
        not_park_pinata: 'Для цієї піньяти друк парку не потрібен',
        booking_schedule_missing: 'У бронюванні бракує дати або часу',
        before_start_window: 'Час створення задачі ще не настав',
        event_ended: 'Подія вже завершилася',
        due: 'Термін готовності вже настав',
        in_window: 'Умова збігається',
        multiple_shift_candidates: 'У зміні кілька виконавців',
        no_assignable_owner: 'Доступного виконавця не знайдено',
        rule_actor_unavailable: 'Автор правила більше не має доступу до керування автоматизаціями',
        not_primary_booking: 'Правило діє для основного бронювання',
        missing_booking: 'Бронювання більше не доступне',
        creation_at_or_after_event: 'Час створення задачі припадає на початок події або пізніше',
        event_started: 'Подія вже почалася',
        rule_paused: 'Правило призупинено',
        on_time: 'Час створення настав',
        late: 'Створено після запланованого часу',
        existing_task: 'Знайдено вже створену задачу',
        task_write_failed: 'CRM не змогла записати задачу'
    };
    const runStates = {
        scheduled: 'Заплановано', created: 'Задачу створено', skipped: 'Пропущено',
        retrying: 'Очікує повтору', failed: 'Помилка'
    };
    const requestErrors = {
        BOOKING_TASK_RULES_CHANGED: 'Правила змінилися в іншому вікні. Закрийте й відкрийте список повторно.',
        BOOKING_TASK_RULE_OVERLAP: 'Інше увімкнене правило охоплює ці самі бронювання.',
        BOOKING_TASK_RULE_LEGACY_TABLES_ACTIVE: 'Спочатку перевірте чинне правило підготовки столів у розділі «Інші джерела автоматичних задач».',
        BOOKING_DAY_LEGACY_RULE_ACTIVE: 'Старе правило вже створює цю задачу. Перевірте попередній перегляд і призупиніть дубль перед увімкненням.',
        BOOKING_TASK_RULE_BOOKING_NOT_FOUND: 'Бронювання не знайдено в обраному бізнесі.',
        BOOKING_TASK_RULE_BOOKING_REQUIRED: 'Вкажіть ID бронювання.',
        BOOKING_TASK_LINK_CHANGED: 'Стан задач змінився. Перевірте бронювання повторно.',
        BOOKING_TASK_LINK_INVALID: 'Оберіть основну задачу і повторіть перевірку.',
        BOOKING_DAY_OWNER_UNAVAILABLE: 'Оберіть активного виконавця в цьому бізнесі.',
        INVALID_BOOKING_TASK_RULE: 'Перевірте поля правила. Задача має з’явитися до строку готовності.'
    };
    const stamp = new Intl.DateTimeFormat('uk-UA', {
        timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    });

    function conflictLabel(conflict) {
        return [conflictSources[conflict.source], conflict.name && `«${conflict.name}»`, conflict.bookingId ? `бронювання ${conflict.bookingId}` : null]
            .filter(Boolean).join(' · ');
    }

    function text(tag, value, className) {
        const item = document.createElement(tag);
        item.textContent = value;
        if (className) item.className = className;
        return item;
    }

    function button(label, className, action) {
        const item = text('button', label, className);
        item.type = 'button';
        item.addEventListener('click', action);
        return item;
    }

    function init({ user, getBusinessContext, getBusinessScope }) {
        const opener = document.getElementById('taskBookingRulesOpen');
        const dialog = document.getElementById('taskBookingRulesDialog');
        const body = document.getElementById('taskBookingRulesBody');
        if (!opener || !dialog || !body) return;
        const allowed = ['creator', 'director'].includes(user?.role)
            && global.resolveCapability?.(user, 'manage_settings', { type: 'action' })?.allowed === true;
        opener.hidden = !allowed;
        if (!allowed) return;
        let businessContext;
        let catalog;
        let users = [];

        async function request(path, method = 'GET', payload) {
            const query = new URLSearchParams({ businessContext });
            const separator = path.includes('?') ? '&' : '?';
            const response = await apiFetchWithAuthRetry(`${API_BASE}${path}${separator}${query}`, {
                method, headers: getAuthHeaders(method !== 'GET'),
                ...(payload ? { body: JSON.stringify(payload) } : {})
            });
            const result = await response.json();
            if (!response.ok || result.success === false) {
                const message = requestErrors[result.code] || (response.status === 403
                    ? 'У цьому бізнесі бракує прав на керування правилами.'
                    : 'Не вдалося завантажити або зберегти дані. Спробуйте ще раз.');
                throw new Error(result.conflict ? `${message} ${conflictLabel(result.conflict)}` : message);
            }
            return result;
        }

        function renderCatalog() {
            const toolbar = text('div', '', 'booking-rules-toolbar');
            const heading = text('h3', 'Правила');
            heading.tabIndex = -1;
            toolbar.append(heading, button('Журнал виконання', 'btn-secondary', () => renderHistory()),
                button('Створити правило', 'btn-primary', () => renderEditor()));
            const list = text('div', '', 'booking-rules-list');
            for (const rule of catalog.rules) {
                const card = text('article', '', 'booking-rule-card');
                const description = text('div', '');
                const profession = catalog.professions.find(entry => entry.key === rule.assignment.professionKey);
                const person = users.find(entry => entry.id === rule.assignment.userId);
                const assignment = rule.assignment.mode === 'shift' ? profession?.title || rule.assignment.professionKey : person?.label || 'Працівник';
                const bookingDay = rule.operation === bookingDayOperation;
                const lead = bookingDay ? null : formatLead(rule.dueMinutesBefore);
                const timing = bookingDay ? 'створити о ' + rule.createTime : `готовність за ${lead.value} ${lead.label}`;
                description.append(text('h4', rule.name), text('p', `${operations[rule.operation]} · ${assignment} · ${timing}`));
                if (rule.lastTask?.id && rule.lastTask.created_at) {
                    const last = text('a', `Остання задача · ${stamp.format(new Date(rule.lastTask.created_at))}`);
                    last.href = global.TaskLinks.taskUrl(rule.lastTask.id, { businessContext, returnTo: '/tasks?rules=1' });
                    description.append(last);
                }
                const actions = text('div', '', 'booking-rule-actions');
                actions.append(text('span', states[rule.state], 'booking-rule-state'), button('Редагувати', 'btn-secondary', () => renderEditor(rule)));
                const nextState = rule.state === 'enabled' ? 'paused' : 'enabled';
                const toggle = button(nextState === 'paused' ? 'Призупинити' : 'Увімкнути', 'btn-secondary', async () => {
                    const message = nextState === 'paused'
                        ? 'Нові задачі за цим правилом не створюватимуться. Уже створені залишаться в роботі.'
                        : bookingDay
                            ? 'Правило застосовується до нових бронювань. Перевірте виконавця й час створення задачі.'
                            : 'CRM почне створювати задачі для відповідних підтверджених бронювань. Перевірте виконавця й строки перед увімкненням.';
                    if (!global.confirm(message)) return;
                    toggle.disabled = true;
                    try {
                        const saved = await request('/booking-task-rules', 'PUT', {
                            id: rule.id, expectedRevision: catalog.revision, rule: { ...rule, state: nextState }
                        });
                        catalog = { ...catalog, revision: saved.revision, rules: catalog.rules.map(item => item.id === rule.id ? { ...item, ...saved.rule } : item) };
                        renderCatalog();
                    } catch (error) {
                        actions.querySelector('[role="status"]')?.remove();
                        const notice = text('p', error.message, 'booking-rule-feedback');
                        notice.setAttribute('role', 'status');
                        actions.append(notice);
                    } finally { toggle.disabled = false; }
                });
                actions.append(toggle);
                card.append(description, actions);
                list.append(card);
            }
            if (!catalog.rules.length) list.append(text('p', 'Правил автоматизації ще немає.', 'booking-rules-empty'));
            const sources = text('details', '', 'booking-rules-sources');
            sources.append(text('summary', 'Інші джерела автоматичних задач'));
            const sourceList = document.createElement('ul');
            for (const source of catalog.sources || []) {
                sourceList.append(text('li', `${source.name} · ${triggers[source.trigger] || source.trigger} · ${source.is_active ? 'Увімкнено' : 'Вимкнено'}`));
            }
            sourceList.append(
                text('li', 'Денна перевірка друку піньят і розмірів футболок · Планувальник'),
                text('li', 'Закрити меню по факту · Робочий процес банкету'),
                text('li', 'Списки дітей і дипломи · Випускні'),
                text('li', 'Повторювані задачі · Шаблони задач')
            );
            const older = text('a', 'Налаштування бронювань');
            older.href = '/?settings=open';
            sources.append(sourceList, older);
            body.replaceChildren(toolbar, list, sources);
            if (dialog.open) heading.focus({ preventScroll: true });
        }

        async function renderHistory(before = null, list = null) {
            const pending = text('p', 'Завантажуємо журнал…', 'booking-rules-empty');
            pending.setAttribute('role', 'status');
            if (!list) {
                const toolbar = text('div', '', 'booking-rules-toolbar');
                const heading = text('h3', 'Журнал виконання');
                heading.tabIndex = -1;
                toolbar.append(heading, button('Оновити журнал', 'btn-secondary', () => renderHistory()),
                    button('До правил', 'btn-secondary', renderCatalog));
                list = text('ul', '', 'booking-rules-list booking-run-history');
                list.setAttribute('role', 'list');
                body.replaceChildren(toolbar, list, pending);
                heading.focus();
            } else {
                body.querySelector('[data-history-more]')?.remove();
                body.append(pending);
            }
            try {
                const { runs, nextBefore } = await request('/booking-task-rules/history' + (before ? '?before=' + encodeURIComponent(before) : ''));
                if (!list.isConnected) return;
                for (const run of runs) {
                    const item = text('li', '', 'booking-rule-card');
                    const description = text('div', '');
                    const label = [run.rule_name, run.booking_id].filter(Boolean).join(' · ');
                    description.append(text('h4', label), text('p', runStates[run.status] || run.status));
                    const details = [
                        run.planned_at && 'Заплановано ' + stamp.format(new Date(run.planned_at)),
                        run.executed_at && 'Результат ' + stamp.format(new Date(run.executed_at)),
                        run.deadline_at && 'Дедлайн ' + stamp.format(new Date(run.deadline_at)),
                        run.reason && reasons[run.reason],
                        run.attempts > 0 && 'Невдалих спроб: ' + run.attempts
                    ].filter(Boolean);
                    if (details.length) description.append(text('p', details.join(' · ')));
                    if (run.task_id && global.TaskLinks?.taskUrl) {
                        const task = text('a', 'Відкрити задачу №' + run.task_id);
                        task.href = global.TaskLinks.taskUrl(run.task_id, { businessContext, returnTo: '/tasks?rules=1' });
                        description.append(task);
                    }
                    item.append(description);
                    list.append(item);
                }
                if (!before && !runs.length) pending.textContent = 'Запусків ще немає.';
                else pending.remove();
                if (nextBefore) {
                    const more = button('Показати попередні запуски', 'btn-secondary', () => renderHistory(nextBefore, list));
                    more.dataset.historyMore = 'true';
                    body.append(more);
                }
            } catch (error) {
                pending.textContent = error.message;
                pending.append(button('Повторити', 'btn-secondary', () => {
                    pending.remove();
                    return renderHistory(before, list);
                }));
            }
        }

        function formatLead(minutes) {
            const [unit, label] = [...units].reverse().find(([factor]) => minutes > 0 && minutes % factor === 0) || units[0];
            return { value: minutes / unit, unit, label };
        }

        function renderEditor(rule) {
            const form = document.createElement('form');
            form.className = 'booking-rule-editor';
            form.innerHTML = `
                <div class="booking-rules-toolbar"><h3>${rule ? 'Редагувати правило' : 'Нове правило'}</h3><button type="button" class="btn-secondary" data-back>До списку</button></div>
                <label>Назва<input name="ruleName" required maxlength="120" placeholder="Наприклад, Столи до банкету"></label>
                <fieldset><legend>Коли створювати</legend>
                    <label>Тип правила<select name="operation"></select></label>
                    <label>Знайти продукт<input type="search" name="productSearch" placeholder="За назвою"></label>
                    <label>Продукти<select name="products" multiple size="3" aria-describedby="bookingRuleProductsHelp"></select></label>
                    <small id="bookingRuleProductsHelp">Якщо обрати і продукти, і категорії, бронювання має відповідати обом умовам.</small>
                    <label>Категорії<select name="categories" multiple size="3" aria-describedby="bookingRuleProductsHelp"></select></label>
                </fieldset>
                <fieldset><legend>Кому призначати</legend>
                    <label data-assignment>Спосіб<select name="assignment"><option value="shift">Працівник зі зміни</option><option value="person">Конкретний працівник</option></select></label>
                    <label data-profession>Професія<select name="profession"></select></label>
                    <label>Знайти працівника<input type="search" name="personSearch" placeholder="За іменем"></label>
                    <label data-person>Працівник<select name="person"></select></label>
                    <label data-fallback>Резервний відповідальний<select name="fallback"></select></label>
                </fieldset>
                <fieldset data-relative-time><legend>Строки</legend>
                    <div class="booking-rule-time"><label>Показати до події<input type="number" name="available" min="0" required></label><label>Одиниця часу<select name="availableUnit"></select></label></div>
                    <div class="booking-rule-time"><label>Підготувати до події<input type="number" name="due" min="0" required></label><label>Одиниця часу<select name="dueUnit"></select></label></div>
                </fieldset>
                <fieldset data-day-time hidden><legend>Задача</legend>
                    <label>Назва задачі<input name="taskTitle" maxlength="200" required></label>
                    <label>Час створення в день бронювання<input name="createTime" type="time" required></label>
                    <small>Часова зона — Europe/Kyiv.</small>
                    <label>Дедлайн<select name="deadlineMode"><option value="event_start">Початок івенту</option><option value="none">Без дедлайну</option></select></label>
                </fieldset>
                <p class="booking-rule-policy">Після події CRM архівує підготовку й зберігає результат. Задача без підтвердження потрапляє на перевірку керівнику.</p>
                <fieldset><legend>Перевірка на бронюванні</legend>
                    <label>Знайти бронювання<input type="search" name="bookingSearch" placeholder="Назва, дата або ID"></label>
                    <button type="button" class="btn-secondary" data-booking-search>Знайти</button>
                    <div data-booking-results aria-live="polite"></div>
                    <label>ID бронювання<input name="bookingId" maxlength="50" placeholder="Введіть ID з картки бронювання"></label>
                    <button type="button" class="btn-secondary" data-preview>Перевірити на прикладі</button>
                </fieldset>
                <div class="booking-rule-feedback" role="status" aria-live="polite" hidden></div>
                <footer class="booking-rule-actions"><button type="submit" class="btn-primary">${rule ? 'Зберегти зміни' : 'Зберегти чернетку'}</button></footer>`;
            const fields = form.elements;
            const feedback = form.querySelector('.booking-rule-feedback');
            const tell = message => { feedback.textContent = message; feedback.hidden = false; };
            fields.ruleName.value = rule?.name || '';
            for (const [value, label] of Object.entries(operations)) fields.operation.add(new Option(label, value));
            fields.operation.value = rule?.operation || bookingDayOperation;
            fields.operation.disabled = Boolean(rule);
            fields.taskTitle.value = rule?.taskTitle || '';
            fields.createTime.value = rule?.createTime || '09:00';
            fields.deadlineMode.value = rule?.deadlineMode || 'event_start';
            for (const product of catalog.products) fields.products.add(new Option(product.name, product.id, false, rule?.productIds.includes(product.id)));
            const categories = new Set([...catalog.products.map(product => product.category).filter(Boolean), ...(rule?.categories || [])]);
            for (const category of [...categories].sort()) {
                fields.categories.add(new Option(categoryLabels[category] || category, category, false, rule?.categories.includes(category)));
            }
            for (const profession of catalog.professions) fields.profession.add(new Option(profession.department ? `${profession.title} · ${profession.department}` : profession.title, profession.key));
            fields.person.add(new Option('Вибрати працівника', ''));
            fields.fallback.add(new Option('На перевірку керівнику', ''));
            for (const user of users) {
                fields.person.add(new Option(user.label, user.id));
                fields.fallback.add(new Option(user.label, user.id));
            }
            fields.assignment.value = rule?.assignment.mode || 'shift';
            if (rule?.assignment.professionKey || catalog.professions.some(profession => profession.key === 'waiter')) {
                fields.profession.value = rule?.assignment.professionKey || 'waiter';
            }
            fields.person.value = rule?.assignment.userId || '';
            fields.fallback.value = rule?.assignment.fallbackUserId || '';
            for (const [numberField, unitField, minutes] of [
                [fields.available, fields.availableUnit, rule?.availableMinutesBefore ?? 120],
                [fields.due, fields.dueUnit, rule?.dueMinutesBefore ?? 30]
            ]) {
                const lead = formatLead(minutes);
                numberField.value = lead.value;
                for (const [factor, label] of units) unitField.add(new Option(label, factor));
                unitField.value = lead.unit;
                const updateMax = () => { numberField.max = 43200 / Number(unitField.value); };
                unitField.addEventListener('change', updateMax);
                updateMax();
            }
            fields.productSearch.addEventListener('input', () => {
                const needle = fields.productSearch.value.trim().toLocaleLowerCase('uk');
                for (const option of fields.products.options) {
                    option.hidden = !option.selected && !option.label.toLocaleLowerCase('uk').includes(needle);
                }
            });
            fields.personSearch.addEventListener('input', () => {
                const needle = fields.personSearch.value.trim().toLocaleLowerCase('uk');
                for (const option of [...fields.person.options, ...fields.fallback.options]) {
                    option.hidden = Boolean(option.value) && !option.selected && !option.label.toLocaleLowerCase('uk').includes(needle);
                }
            });
            const isBookingDay = () => fields.operation.value === bookingDayOperation;
            const reflectAssignment = () => {
                const bookingDay = isBookingDay();
                const shift = !bookingDay && fields.assignment.value === 'shift';
                form.querySelector('[data-assignment]').hidden = bookingDay;
                form.querySelector('[data-fallback]').hidden = bookingDay;
                form.querySelector('[data-profession]').hidden = !shift;
                form.querySelector('[data-person]').hidden = shift;
                const dayFields = form.querySelector('[data-day-time]');
                const relativeFields = form.querySelector('[data-relative-time]');
                dayFields.hidden = dayFields.disabled = !bookingDay;
                relativeFields.hidden = relativeFields.disabled = bookingDay;
                form.querySelector('.booking-rule-policy').hidden = bookingDay;
                fields.person.required = !shift;
                fields.profession.required = shift;
            };
            fields.assignment.addEventListener('change', reflectAssignment);
            fields.operation.addEventListener('change', reflectAssignment);
            reflectAssignment();
            const currentRule = () => ({
                name: fields.ruleName.value, operation: fields.operation.value, state: rule?.state || 'draft',
                productIds: [...fields.products.selectedOptions].map(option => option.value),
                categories: [...fields.categories.selectedOptions].map(option => option.value),
                ...(isBookingDay() ? {
                    taskTitle: fields.taskTitle.value, createTime: fields.createTime.value,
                    deadlineMode: fields.deadlineMode.value,
                    assignment: { mode: 'person', userId: Number(fields.person.value) }
                } : {
                    availableMinutesBefore: fields.available.valueAsNumber * Number(fields.availableUnit.value),
                    dueMinutesBefore: fields.due.valueAsNumber * Number(fields.dueUnit.value),
                    assignment: {
                    mode: fields.assignment.value, userId: Number(fields.person.value),
                    professionKey: fields.profession.value, fallbackUserId: Number(fields.fallback.value) || null
                    }
                })
            });
            form.querySelector('[data-back]').addEventListener('click', renderCatalog);
            form.querySelector('[data-booking-search]').addEventListener('click', async event => {
                const trigger = event.currentTarget;
                const results = form.querySelector('[data-booking-results]');
                const search = fields.bookingSearch.value.trim();
                results.textContent = 'Введіть щонайменше два символи.';
                if (search.length < 2) return;
                results.textContent = 'Шукаємо бронювання…';
                trigger.disabled = true;
                try {
                    const { bookings } = await request('/booking-task-rules/bookings?q=' + encodeURIComponent(search));
                    results.replaceChildren();
                    if (!bookings.length) results.textContent = 'Бронювань не знайдено.';
                    for (const booking of bookings) {
                        const label = [booking.date, booking.time, booking.label || booking.program_name, booking.id].filter(Boolean).join(' · ');
                        results.append(button(label, 'btn-secondary', () => {
                            fields.bookingId.value = booking.id;
                            results.replaceChildren();
                            fields.bookingId.focus();
                        }));
                    }
                } catch (error) { results.textContent = error.message; }
                finally { trigger.disabled = false; }
            });
            form.querySelector('[data-preview]').addEventListener('click', async event => {
                if (!form.reportValidity()) return;
                if (!fields.bookingId.value.trim()) { tell('Вкажіть ID бронювання.'); fields.bookingId.focus(); return; }
                const trigger = event.currentTarget;
                trigger.disabled = true;
                try {
                    const { decision, conflict, plan } = await request('/booking-task-rules/preview', 'POST', {
                        id: rule?.id, bookingId: fields.bookingId.value, rule: currentRule()
                    });
                    const messages = [reasons[decision.reason] || 'Перевірку завершено'];
                    if (plan?.eventReceivedAt) messages.push(`Подія в CRM ${stamp.format(new Date(plan.eventReceivedAt))}`);
                    if (decision.availableAt) messages.push(`Поява задачі ${stamp.format(new Date(decision.availableAt))}`);
                    if (decision.dueAt) messages.push(`Дедлайн ${stamp.format(new Date(decision.dueAt))}`);
                    else if (isBookingDay() && decision.availableAt) messages.push('Без дедлайну');
                    if (decision.expiresAt) messages.push(`До архіву після ${stamp.format(new Date(decision.expiresAt))}`);
                    if (decision.assignment.owner) messages.push(`Виконавець: ${decision.assignment.owner.label}`);
                    else if (decision.assignment.reason) messages.push(reasons[decision.assignment.reason]);
                    if (plan?.existing) {
                        messages.push(`Задача №${plan.existing.id}: ${plan.existing.ownerLabel || 'без відповідального'}`);
                        if (plan.existing.deadline) messages.push(`Поточна готовність ${stamp.format(new Date(plan.existing.deadline))}`);
                        const delivery = { sent: 'надіслано', pending: 'у черзі', failed: 'не вдалося надіслати', cancelled: 'скасовано' };
                        if (delivery[plan.delivery?.status]) messages.push(`Доставка: ${delivery[plan.delivery.status]}`);
                    }
                    if (plan?.disposition === 'review') messages.push(`Потрібна звірка задач: ${plan.candidates.map(item => '№' + item.id).join(', ')}`);
                    if (plan?.disposition === 'create') messages.push('Буде створено нову задачу');
                    if (plan?.bookingId && plan.bookingId !== fields.bookingId.value.trim()) messages.push(`Основне бронювання: ${plan.bookingId}`);
                    if (conflict) messages.push(`Перетин правил · ${conflictLabel(conflict)}`);
                    tell(messages.join(' · '));
                    if (plan?.existing?.id && global.TaskLinks?.taskUrl) {
                        const link = text('a', `Відкрити задачу №${plan.existing.id}`);
                        link.href = global.TaskLinks.taskUrl(plan.existing.id, { businessContext, returnTo: '/tasks?rules=1' });
                        feedback.append(document.createTextNode(' · '), link);
                    }
                    if (plan?.identity && ['create', 'waiting'].includes(plan.disposition) && !conflict && global.TaskLinks?.createUrl) {
                        feedback.append(button('Створити вручну', 'btn-secondary', () => {
                            try {
                                global.location.href = global.TaskLinks.createUrl({
                                    businessContext, sourceType: 'booking', sourceId: plan.bookingId,
                                    sourceLabel: operations[plan.identity.operation], bookingOperation: plan.identity.operation,
                                    title: operations[plan.identity.operation], ownerUserId: decision.assignment.owner?.id || null
                                });
                            } catch (error) { tell('Не вдалося відкрити форму створення задачі.'); }
                        }));
                    }
                    if (plan?.artworkUrl && /^(?:https:\/\/[^\s/]|\/(?!\/|\\))[^\s\\]*$/iu.test(plan.artworkUrl)) {
                        const link = text('a', 'Відкрити макет');
                        link.href = plan.artworkUrl;
                        feedback.append(document.createTextNode(' · '), link);
                    }
                    if (plan?.disposition === 'review') {
                        const choices = plan.candidates.filter(item => ['todo', 'in_progress'].includes(item.status) && Number.isSafeInteger(item.version));
                        if (choices.length) {
                            const label = text('label', 'Основна задача');
                            const select = document.createElement('select');
                            select.add(new Option('Оберіть задачу', ''));
                            for (const item of choices) {
                                select.add(new Option(`№${item.id} · ${item.title} · ${item.ownerLabel || 'без відповідального'}`, item.id));
                            }
                            label.append(select);
                            const apply = button(choices.length > 1 ? 'Підтвердити об’єднання' : 'Прив’язати задачу', 'btn-secondary', async () => {
                                const selected = choices.find(item => String(item.id) === select.value);
                                if (!selected) { select.focus(); return; }
                                const merge = choices.filter(item => item.id !== selected.id);
                                const approval = merge.length
                                    ? `Залишити задачу №${selected.id}, а задачі ${merge.map(item => `№${item.id}`).join(', ')} перенести в архів як об’єднані?`
                                    : `Прив’язати задачу №${selected.id} до цієї дії зі збереженням статусу й виконавця?`;
                                if (!global.confirm(approval)) return;
                                apply.disabled = true;
                                try {
                                    const selection = item => ({
                                        id: item.id, version: item.version, status: item.status, ownerUserId: item.ownerUserId
                                    });
                                    await request('/booking-task-rules/link', 'POST', {
                                        bookingId: plan.bookingId, operation: fields.operation.value,
                                        keep: selection(selected), merge: merge.map(selection)
                                    });
                                    tell(`Збережено задачу №${selected.id}.`);
                                } catch (error) { tell(error.message); }
                                finally { apply.disabled = false; }
                            });
                            feedback.append(label, apply);
                        }
                    }
                } catch (error) { tell(error.message); }
                finally { trigger.disabled = false; }
            });
            form.addEventListener('submit', async event => {
                event.preventDefault();
                const trigger = event.submitter;
                trigger.disabled = true;
                try {
                    const saved = await request('/booking-task-rules', 'PUT', {
                        id: rule?.id, expectedRevision: catalog.revision, rule: currentRule()
                    });
                    catalog = { ...catalog, revision: saved.revision, rules: rule
                        ? catalog.rules.map(item => item.id === rule.id ? { ...item, ...saved.rule } : item)
                        : [...catalog.rules, saved.rule] };
                    renderCatalog();
                } catch (error) { tell(error.message); }
                finally { trigger.disabled = false; }
            });
            body.replaceChildren(form);
            fields.ruleName.focus();
        }

        async function open() {
            if (dialog.open) return;
            businessContext = getBusinessContext();
            body.replaceChildren(text('p', 'Завантаження правил…', 'booking-rules-empty'));
            dialog.showModal();
            if (getBusinessScope().mode !== 'single') {
                body.replaceChildren(text('p', 'Виберіть один бізнес, щоб переглянути його правила.', 'booking-rules-empty'));
                return;
            }
            try {
                const [document, owners] = await Promise.all([
                    request('/booking-task-rules'),
                    request('/tasks/owners?q=')
                ]);
                catalog = document;
                users = owners.users || [];
                renderCatalog();
            } catch (error) {
                body.replaceChildren(text('p', error.message, 'booking-rules-empty'));
            }
        }

        opener.addEventListener('click', open);
        if (new URLSearchParams(location.search).get('rules') === '1') void open();
    }

    global.BookingTaskRules = Object.freeze({ init });
})(window);
