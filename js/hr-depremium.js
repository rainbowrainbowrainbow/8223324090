'use strict';

// Depremium: form, approval list and settings on the HR → Зарплата tab.
// Uses hrFetch, formModal, showNotification, escapeHtml and loadSalary of the page.
(() => {
    const CUSTOM = 'custom';
    const SOURCES = { salary: 'Із зарплати', premium: 'З премії' };
    const STATUSES = { pending_review: 'Чекає на погодження', applied: 'Застосовано', rejected: 'Відхилено', voided: 'Скасовано' };
    const CATEGORIES = { attendance: 'Відвідуваність', behavior: 'Поведінка', appearance: 'Зовнішній вигляд', service: 'Обслуговування',
        safety: 'Безпека', theft: 'Крадіжка', substance: 'Речовини', workplace: 'Робоче місце', phone: 'Телефон', general: 'Загальне' };
    const DECISIONS = {
        approve: { path: '/salary/adjustment', title: 'Погодити депреміювання?', ok: 'Погодити', done: 'Депреміювання погоджено' },
        reject: { path: '/salary/adjustment', title: 'Відхилити депреміювання', ok: 'Відхилити', done: 'Депреміювання відхилено', why: 'Чому відхиляєте' },
        void: { path: '/salary/depremium', title: 'Скасувати депреміювання', ok: 'Скасувати депреміювання', done: 'Депреміювання скасовано. Суму повернуто в розрахунок', why: 'Чому скасовуєте' }
    };
    let loadRequest = 0;
    let keepOpen = false;

    const errorText = (data, fallback) => data?.error || fallback;
    const dateText = value => (value ? String(value).slice(0, 10).split('-').reverse().join('.') : 'дату не вказано');
    const moneyText = value => `${new Intl.NumberFormat('uk-UA').format(Number(value) || 0)} ₴`;
    const kyivToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());
    const newEventKey = () => `form:${window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
    const safeUrl = value => (/^https?:\/\//i.test(String(value || '')) ? String(value) : '');

    function templateLabel(template) {
        const category = CATEGORIES[template.discipline_category] || CATEGORIES.general;
        return `${category} · ${template.title}${template.amount ? ` · ${moneyText(template.amount)}` : ''}`;
    }

    function resolvedSource(values, templates, settings) {
        const template = templates.find(item => String(item.id) === values.templateId);
        return values.source || template?.deduction_source || settings.defaultSource;
    }

    function describeChoice(values, templates, settings) {
        const template = templates.find(item => String(item.id) === values.templateId);
        const lines = [];
        if (template) {
            lines.push(template.official_reason);
            if (!template.amount) lines.push('У цьому правилі суми немає. Впишіть її самі.');
            else if (template.can_be_edited === false) lines.push(`Сума за правилом ${moneyText(template.amount)}. Змінити її не можна.`);
            else lines.push(`Сума за правилом ${moneyText(template.amount)}. Можна вписати іншу.`);
        }
        lines.push(resolvedSource(values, templates, settings) === 'premium'
            ? 'Сума зніметься з премії. Якщо премії не вистачить, решта зніметься із зарплати.'
            : 'Сума зніметься із зарплати.');
        lines.push('У розрахунок вона потрапить після погодження.');
        return lines.join('\n');
    }

    function validateForm(values, templates) {
        if (!values.staffId) return { key: 'staffId', message: 'Виберіть працівника' };
        if (!values.templateId) return { key: 'templateId', message: 'Виберіть порушення або «Інша причина»' };
        const template = templates.find(item => String(item.id) === values.templateId);
        if (!template && !String(values.reason || '').trim()) return { key: 'reason', message: 'Напишіть причину' };
        const typed = String(values.amount || '').trim();
        if (!typed && !template?.amount) return { key: 'amount', message: 'Впишіть суму' };
        if (typed && !(Number.isInteger(Number(typed)) && Number(typed) > 0)) {
            return { key: 'amount', message: 'Сума має бути цілим числом, більшим за 0' };
        }
        if (typed && template?.can_be_edited === false && template.amount && Number(typed) !== Number(template.amount)) {
            return { key: 'amount', message: `За цим правилом сума тільки ${moneyText(template.amount)}` };
        }
        if (!values.violationDate) return { key: 'violationDate', message: 'Вкажіть дату порушення' };
        if (values.violationDate > kyivToday()) return { key: 'violationDate', message: 'Дата порушення ще не настала' };
        if (values.evidenceUrl && !safeUrl(values.evidenceUrl)) return { key: 'evidenceUrl', message: 'Посилання має починатися з https://' };
        return null;
    }

    async function open({ staff = [], staffId = '', month }) {
        const loaded = await Promise.all([
            hrFetch('/depremium-templates'),
            hrFetch('/salary/depremium-settings')
        ]);
        const [templateData, settingsData] = loaded;
        const failedIndex = loaded.findIndex(item => !item?.success);
        if (failedIndex >= 0) {
            showNotification(errorText(loaded[failedIndex], 'Не вдалося відкрити депреміювання. Спробуйте ще раз.'), 'error');
            return false;
        }
        const settings = settingsData.data;
        const templates = [...templateData.data].sort((a, b) => templateLabel(a).localeCompare(templateLabel(b), 'uk'));
        // One key per opened form: a repeated send of the same form cannot take the money twice.
        const eventKey = newEventKey();
        let values = { staffId: String(staffId), violationDate: kyivToday() };
        for (;;) {
            values = await formModal('Депреміювання', [
                { key: 'staffId', label: 'Працівник', type: 'select', required: true, defaultValue: values.staffId || '', options: [
                    { value: '', label: 'Виберіть…' },
                    ...staff.map(person => ({ value: String(person.id), label: person.name }))
                ] },
                { key: 'templateId', label: 'Порушення', type: 'select', required: true, defaultValue: values.templateId || '', options: [
                    { value: '', label: 'Виберіть…' },
                    ...templates.map(item => ({ value: String(item.id), label: templateLabel(item) })),
                    { value: CUSTOM, label: 'Інша причина' }
                ] },
                { key: 'reason', label: 'Причина', type: 'textarea', defaultValue: values.reason || '', visibleWhen: item => item.templateId === CUSTOM },
                { key: 'amount', label: 'Сума, ₴', type: 'number', min: 1, step: 1, defaultValue: values.amount || '',
                    hint: 'Якщо залишити порожнім, візьметься сума з правила' },
                { key: 'violationDate', label: 'Дата порушення', type: 'date', required: true, defaultValue: values.violationDate },
                { key: 'source', label: 'Звідки зняти', type: 'select', defaultValue: values.source || '', options: [
                    { value: '', label: 'Як у налаштуваннях' },
                    { value: 'salary', label: SOURCES.salary },
                    { value: 'premium', label: SOURCES.premium }
                ] },
                { key: 'summary', type: 'dynamicNote', render: item => describeChoice(item, templates, settings) },
                { key: 'evidenceNote', label: 'Що сталося, хто бачив', type: 'textarea', defaultValue: values.evidenceNote || '' },
                { key: 'evidenceUrl', label: 'Посилання на фото чи запис', type: 'url', defaultValue: values.evidenceUrl || '' }
            ], { icon: '📋', type: 'warning', okText: 'Надіслати на погодження', closeOnBackdrop: false,
                validate: item => validateForm(item, templates) });
            if (!values) return false;
            const custom = values.templateId === CUSTOM;
            const saved = await hrFetch('/salary/adjustment', 'POST', {
                staff_id: Number(values.staffId),
                month,
                type: 'penalty',
                amount: String(values.amount || '').trim() ? Number(values.amount) : undefined,
                reason: custom ? values.reason : undefined,
                template_id: custom ? undefined : Number(values.templateId),
                violation_date: values.violationDate,
                deduction_source: values.source || undefined,
                evidence_note: values.evidenceNote || undefined,
                evidence_url: values.evidenceUrl || undefined,
                event_key: eventKey
            });
            if (saved?.success) {
                const repeat = Number(saved.data?.repeat_index) || 0;
                showNotification(`Депреміювання надіслано на погодження${repeat > 1 ? `. Це ${repeat}-й випадок` : ''}`, 'success');
                loadSalary();
                return true;
            }
            showNotification(errorText(saved, 'Не вдалося зберегти. Спробуйте ще раз, запис не подвоїться.'), 'error');
        }
    }

    function rowHtml(row, canDecide) {
        const link = safeUrl(row.evidence_url);
        const button = (action, label) =>
            `<button type="button" class="btn-add hr-salary-secondary" data-depremium-action="${action}" data-depremium-id="${Number(row.id)}">${label}</button>`;
        const buttons = !canDecide ? ''
            : row.status === 'pending_review' ? button('approve', 'Погодити') + button('reject', 'Відхилити')
                : row.status === 'applied' ? button('void', 'Скасувати') : '';
        const details = [
            `Порушення: ${dateText(row.violation_date)}`,
            Number(row.repeat_index) > 1 ? `${Number(row.repeat_index)}-й випадок` : '',
            row.created_by ? `Створено: ${row.created_by}` : '',
            row.approved_by ? `Рішення: ${row.approved_by}` : '',
            row.voided_by ? `Скасування: ${row.voided_by}` : ''
        ].filter(Boolean).join(' · ');
        return `<li class="hr-depremium-row" data-status="${escapeHtml(row.status)}">
            <div class="hr-depremium-text">
                <strong>${escapeHtml(row.staff_name)} · ${moneyText(row.amount)} · ${SOURCES[row.deduction_source] || SOURCES.salary}</strong>
                <span>${escapeHtml(row.reason || '')}</span>
                <small>${escapeHtml(details)}</small>
                ${row.evidence_note ? `<small>${escapeHtml(row.evidence_note)}</small>` : ''}
                ${row.void_reason ? `<small>Чому: ${escapeHtml(row.void_reason)}</small>` : ''}
                ${link ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Фото чи запис</a>` : ''}
            </div>
            <span class="hr-depremium-status">${STATUSES[row.status] || STATUSES.applied}</span>
            ${buttons ? `<div class="hr-depremium-actions">${buttons}</div>` : ''}
        </li>`;
    }

    async function load({ month, salaryRows = [], isCurrent = () => true }) {
        const panel = document.getElementById('depremiumPanel');
        if (!panel) return;
        const request = ++loadRequest;
        let data;
        try {
            data = await hrFetch(`/salary/depremium?month=${encodeURIComponent(month)}`);
        } catch (error) {
            data = { success: false, error: error.message };
        }
        if (request !== loadRequest || !isCurrent()) return;
        const access = data?.access || {};
        const buttons = [
            access.create ? '<button type="button" class="btn-add" data-depremium-create>+ Депреміювання</button>' : '',
            access.configure ? '<button type="button" class="btn-add hr-salary-secondary" data-depremium-settings>Налаштування</button>' : ''
        ].filter(Boolean).join('');
        const setupNote = data?.success && !data.approverChosen
            ? '<p role="status">Ще не вибрано, хто погоджує. Поки це так, суми не змінюються. Вибирає власник у налаштуваннях.</p>' : '';
        const rows = data?.success && Array.isArray(data.data) ? data.data : null;
        const waiting = rows ? rows.filter(row => row.status === 'pending_review').length : 0;
        const body = !rows
            ? `<p role="alert">${escapeHtml(errorText(data, 'Не вдалося завантажити депреміювання'))}</p><button type="button" class="btn-add hr-salary-secondary" data-depremium-retry>Повторити</button>`
            : rows.length ? `<ul class="hr-depremium-list">${rows.map(row => rowHtml(row, access.decide === true)).join('')}</ul>`
                : '<p>За цей місяць депреміювань немає.</p>';
        panel.innerHTML = `<details class="hr-depremium"${waiting || !rows || keepOpen ? ' open' : ''}>
            <summary>Депреміювання${rows?.length ? `: ${rows.length}` : ''}${waiting ? ` · чекають на погодження: ${waiting}` : ''}</summary>
            ${buttons ? `<div class="hr-depremium-actions">${buttons}</div>` : ''}${setupNote}${body}
        </details>`;
        // A decision reloads the salary and redraws the panel: leave it as the person had it.
        const details = panel.querySelector('details');
        details?.addEventListener('toggle', () => { if (details.isConnected) keepOpen = details.open; });
        panel.querySelector('[data-depremium-retry]')?.addEventListener('click', () => void load({ month, salaryRows, isCurrent }));
        panel.querySelector('[data-depremium-create]')?.addEventListener('click', () => void open({ staff: data.staff, month }));
        panel.querySelector('[data-depremium-settings]')?.addEventListener('click', () => void openSettings());
        panel.querySelectorAll('[data-depremium-action]').forEach(button => button.addEventListener('click', () => {
            const row = rows.find(item => Number(item.id) === Number(button.dataset.depremiumId));
            const accrued = salaryRows.find(item => Number(item.staff_id) === Number(row?.staff_id))?.total_salary;
            void decide(button.dataset.depremiumAction, row, button, accrued === undefined ? null : Number(accrued));
        }));
    }

    async function decide(action, row, button, salary) {
        const text = DECISIONS[action];
        if (!text || !row) return;
        const answer = await formModal(text.title, [
            { key: 'about', type: 'note', text: `${row.staff_name}, ${moneyText(row.amount)}, ${SOURCES[row.deduction_source] || SOURCES.salary}. ${row.reason || ''}` },
            ...(action === 'approve' && salary !== null && Number(row.amount) > salary
                ? [{ key: 'over', type: 'note', text: `Сума більша за нараховане: зараз у працівника ${moneyText(salary)}. Після погодження до виплати нічого не лишиться.` }] : []),
            ...(text.why ? [{ key: 'reason', label: text.why, type: 'textarea', required: true }] : [])
        ], { icon: '📋', type: 'warning', okText: text.ok, cancelText: 'Назад' });
        if (!answer) return;
        button.disabled = true;
        const data = await hrFetch(`${text.path}/${Number(row.id)}/${action}`, 'PUT', { reason: answer.reason || '' });
        if (data?.success) {
            showNotification(data.reportOutdated
                ? `${text.done}. Відомість за цей місяць уже створена, її треба розрахувати заново` : text.done, 'success');
        } else showNotification(errorText(data, 'Не вдалося зберегти рішення'), 'error');
        loadSalary();
    }

    async function openSettings() {
        const [settingsData, templateData] = await Promise.all([hrFetch('/salary/depremium-settings'), hrFetch('/depremium-templates')]);
        const loaded = [settingsData, templateData];
        const failedIndex = loaded.findIndex(item => !item?.success);
        if (failedIndex >= 0) {
            showNotification(errorText(loaded[failedIndex], 'Не вдалося відкрити налаштування'), 'error');
            return;
        }
        const current = settingsData.data;
        const people = (current.people || []).map(person => ({ value: String(person.id), label: person.name || person.username }));
        const namesOf = ids => people.filter(person => ids.includes(Number(person.value))).map(person => person.label).join(', ');
        const templates = [...templateData.data].sort((a, b) => templateLabel(a).localeCompare(templateLabel(b), 'uk'));
        const values = await formModal('Налаштування депреміювань', [
            { key: 'defaultSource', label: 'Звідки знімати', type: 'select', defaultValue: current.defaultSource, options: [
                { value: 'salary', label: SOURCES.salary }, { value: 'premium', label: SOURCES.premium }
            ], hint: 'Якщо премії не вистачить, решта зніметься із зарплати. Уже створені записи не зміняться.' },
            { key: 'repeatWindowDays', label: 'Повторним вважати те саме порушення протягом, днів', type: 'number', min: 1, max: 366, step: 1,
                required: true, defaultValue: current.repeatWindowDays },
            ...(current.canChangePeople ? [
                { key: 'approverUserIds', label: 'Хто погоджує', type: 'checkboxGroup', options: people, defaultValue: current.approverUserIds,
                    hint: 'Поки нікого не вибрано, погодити не може ніхто. Цей список і повідомлення змінює лише той, хто погоджує, або власник.' },
                { key: 'copyUserIds', label: 'Кому надсилати копію', type: 'checkboxGroup', options: people, defaultValue: current.copyUserIds,
                    hint: 'У Telegram, про кожне рішення. Якщо нікого не вибрати, копій немає.' },
                { key: 'notifyEmployee', label: 'Повідомляти працівника', type: 'select', defaultValue: current.notifyEmployee ? 'yes' : 'no', options: [
                    { value: 'no', label: 'Ні' }, { value: 'yes', label: 'Так, у Telegram' }
                ], hint: 'Коли депреміювання погодили або скасували. У своєму кабінеті працівник бачить запис завжди.' }
            ] : [{ key: 'peopleNote', type: 'note', text: [
                `Погоджує: ${namesOf(current.approverUserIds) || 'ще нікого не вибрано'}.`,
                `Копії: ${namesOf(current.copyUserIds) || 'нікому'}.`,
                `Повідомлення працівнику: ${current.notifyEmployee ? 'увімкнені' : 'вимкнені'}.`,
                'Змінити це може лише той, хто погоджує, або власник.'
            ].join(' ') }]),
            ...templates.map(item => ({ key: `template_${item.id}`, label: item.title, type: 'select', defaultValue: item.deduction_source || '', options: [
                { value: '', label: 'Як загальне правило' }, { value: 'salary', label: SOURCES.salary }, { value: 'premium', label: SOURCES.premium }
            ] }))
        ], { icon: '⚙️', type: 'info', okText: 'Зберегти', closeOnBackdrop: false });
        if (!values) return;
        const saved = await hrFetch('/salary/depremium-settings', 'PUT', {
            defaultSource: values.defaultSource,
            repeatWindowDays: Number(values.repeatWindowDays),
            approverUserIds: current.canChangePeople ? values.approverUserIds.map(Number) : current.approverUserIds,
            copyUserIds: current.canChangePeople ? values.copyUserIds.map(Number) : current.copyUserIds,
            notifyEmployee: current.canChangePeople ? values.notifyEmployee === 'yes' : current.notifyEmployee,
            templateSources: Object.fromEntries(templates.map(item => [item.id, values[`template_${item.id}`] || '']))
        });
        if (saved?.success) {
            showNotification('Налаштування збережено', 'success');
            loadSalary();
        } else showNotification(errorText(saved, 'Не вдалося зберегти налаштування'), 'error');
    }

    window.HrDepremium = { open, load, openSettings, describeChoice, validateForm };
})();
