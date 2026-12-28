'use strict';

// Depremium in test mode on the HR → Зарплата tab: form, decisions, settings and the calculated effect.
// It talks only to /api/hr/salary/depremium-test, which never changes payroll or sends messages.
// Uses hrFetch, formModal, showNotification and escapeHtml of the page.
(() => {
    const CUSTOM = 'custom';
    const API = '/salary/depremium-test';
    const SOURCES = { salary: 'Із зарплати', premium: 'З премії' };
    const STATUSES = { pending_review: 'Чекає на погодження', applied: 'Погоджено', rejected: 'Відхилено', voided: 'Скасовано' };
    const CATEGORIES = { attendance: 'Відвідуваність', behavior: 'Поведінка', appearance: 'Зовнішній вигляд', service: 'Обслуговування',
        safety: 'Безпека', theft: 'Крадіжка', substance: 'Речовини', workplace: 'Робоче місце', phone: 'Телефон', general: 'Загальне' };
    const RULE_NOTES = {
        self_approval: 'По-справжньому погодити мала б інша людина: запис створив той самий, хто його погодив.',
        own_card: 'По-справжньому погодити мала б інша людина: запис стосується того, хто його погодив.'
    };
    const DECISIONS = {
        approve: { title: 'Погодити тестове депреміювання?', ok: 'Погодити', done: 'Тестове депреміювання погоджено. На виплату воно не вплинуло' },
        reject: { title: 'Відхилити тестове депреміювання', ok: 'Відхилити', done: 'Тестове депреміювання відхилено', why: 'Чому відхиляєте' },
        void: { title: 'Скасувати тестове депреміювання', ok: 'Скасувати депреміювання', done: 'Тестове депреміювання скасовано', why: 'Чому скасовуєте' }
    };
    const TEST_NOTE = 'Це тест. Зарплата й виплати не зміняться, працівник нічого не отримає.';
    let loadRequest = 0;

    const errorText = (data, fallback) => data?.error || fallback;
    const dateText = value => (value ? String(value).slice(0, 10).split('-').reverse().join('.') : 'дату не вказано');
    const moneyText = value => `${new Intl.NumberFormat('uk-UA').format(Number(value) || 0)} ₴`;
    const kyivToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());
    const newEventKey = () => `form:${window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
    const safeUrl = value => (/^https?:\/\//i.test(String(value || '')) ? String(value) : '');

    function templateLabel(template) {
        const category = CATEGORIES[template.discipline_category] || CATEGORIES.general;
        return `${category} · ${template.title}${Number(template.amount) ? ` · ${moneyText(template.amount)}` : ''}`;
    }

    const sortedTemplates = templates => [...templates].sort((a, b) => templateLabel(a).localeCompare(templateLabel(b), 'uk'));

    function describeChoice(values, templates, settings) {
        const template = templates.find(item => String(item.id) === values.templateId);
        const source = values.source || settings.templateSources?.[template?.id] || settings.defaultSource;
        const lines = [];
        if (template) {
            lines.push(template.official_reason);
            if (!Number(template.amount)) lines.push('У цьому правилі суми немає. Впишіть її самі.');
            else if (template.can_be_edited === false) lines.push(`Сума за правилом ${moneyText(template.amount)}. Змінити її не можна.`);
            else lines.push(`Сума за правилом ${moneyText(template.amount)}. Можна вписати іншу.`);
        }
        lines.push(source === 'premium'
            ? 'Рахуємо з премії. Якщо премії не вистачить, решту із зарплати.'
            : 'Рахуємо із зарплати.');
        return lines.join('\n');
    }

    function validateForm(values, templates) {
        if (!values.staffId) return { key: 'staffId', message: 'Виберіть працівника' };
        if (!values.templateId) return { key: 'templateId', message: 'Виберіть порушення або «Інша причина»' };
        const template = templates.find(item => String(item.id) === values.templateId);
        const fixed = Number(template?.amount) || 0;
        if (!template && !String(values.reason || '').trim()) return { key: 'reason', message: 'Напишіть причину' };
        const typed = String(values.amount || '').trim();
        if (!typed && !fixed) return { key: 'amount', message: 'Впишіть суму' };
        if (typed && !(Number.isInteger(Number(typed)) && Number(typed) > 0)) {
            return { key: 'amount', message: 'Сума має бути цілим числом, більшим за 0' };
        }
        if (typed && template?.can_be_edited === false && fixed && Number(typed) !== fixed) {
            return { key: 'amount', message: `За цим правилом сума тільки ${moneyText(fixed)}` };
        }
        if (!values.violationDate) return { key: 'violationDate', message: 'Вкажіть дату порушення' };
        if (values.violationDate > kyivToday()) return { key: 'violationDate', message: 'Дата порушення ще не настала' };
        if (values.evidenceUrl && !safeUrl(values.evidenceUrl)) return { key: 'evidenceUrl', message: 'Посилання має починатися з https://' };
        return null;
    }

    async function openForm(workspace, reload) {
        if (!workspace.settings) {
            showNotification('Налаштування депреміювань пошкоджені. Відкрийте «Налаштування» і збережіть їх заново.', 'error');
            return;
        }
        const templates = sortedTemplates(workspace.templates);
        // One key per opened form: a repeated send of the same form makes one record.
        const eventKey = newEventKey();
        let values = { violationDate: kyivToday() };
        for (;;) {
            values = await formModal('Тестове депреміювання', [
                { key: 'test', type: 'note', text: TEST_NOTE },
                { key: 'staffId', label: 'Працівник', type: 'select', required: true, defaultValue: values.staffId || '', options: [
                    { value: '', label: 'Виберіть…' },
                    ...workspace.staff.map(person => ({ value: String(person.id), label: person.name }))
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
                { key: 'summary', type: 'dynamicNote', render: item => describeChoice(item, templates, workspace.settings) },
                { key: 'evidenceNote', label: 'Що сталося, хто бачив', type: 'textarea', defaultValue: values.evidenceNote || '' },
                { key: 'evidenceUrl', label: 'Посилання на фото чи запис', type: 'url', defaultValue: values.evidenceUrl || '' }
            ], { icon: '🧪', type: 'info', okText: 'Створити тестовий запис', closeOnBackdrop: false,
                validate: item => validateForm(item, templates) });
            if (!values) return;
            const custom = values.templateId === CUSTOM;
            const saved = await hrFetch(API, 'POST', {
                staff_id: Number(values.staffId),
                month: workspace.month,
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
                showNotification(`Тестовий запис створено. Тепер його можна погодити${repeat > 1 ? `. Це ${repeat}-й випадок` : ''}`, 'success');
                reload();
                return;
            }
            showNotification(errorText(saved, 'Не вдалося зберегти. Спробуйте ще раз, запис не подвоїться.'), 'error');
        }
    }

    async function decide(action, row, reload) {
        const text = DECISIONS[action];
        const answer = await formModal(text.title, [
            { key: 'about', type: 'note', text: `${row.staff_name}, ${moneyText(row.amount)}, ${SOURCES[row.deduction_source].toLowerCase()}. ${row.reason}` },
            ...(text.why ? [{ key: 'reason', label: text.why, type: 'textarea', required: true }] : [])
        ], { icon: '🧪', type: 'info', okText: text.ok, cancelText: 'Назад' });
        if (!answer) return;
        const saved = await hrFetch(`${API}/${Number(row.id)}/${action}`, 'PUT', { reason: answer.reason || '' });
        if (saved?.success) showNotification(text.done, 'success');
        else showNotification(errorText(saved, 'Не вдалося зберегти рішення'), 'error');
        reload();
    }

    async function openSettings(workspace, reload) {
        const current = workspace.settings || { defaultSource: 'salary', repeatWindowDays: 90, templateSources: {} };
        const templates = sortedTemplates(workspace.templates);
        const values = await formModal('Налаштування тестових депреміювань', [
            { key: 'test', type: 'note', text: 'Діють лише на нові тестові записи.' },
            { key: 'defaultSource', label: 'Звідки знімати', type: 'select', defaultValue: current.defaultSource, options: [
                { value: 'salary', label: SOURCES.salary }, { value: 'premium', label: SOURCES.premium }
            ], hint: 'Якщо премії не вистачить, решта рахується із зарплати.' },
            { key: 'repeatWindowDays', label: 'Повторним вважати те саме порушення протягом, днів', type: 'number', min: 1, max: 366, step: 1,
                required: true, defaultValue: current.repeatWindowDays },
            ...templates.map(item => ({ key: `template_${Number(item.id)}`, label: escapeHtml(item.title), type: 'select',
                defaultValue: current.templateSources[item.id] || '', options: [
                    { value: '', label: 'Як загальне правило' }, { value: 'salary', label: SOURCES.salary }, { value: 'premium', label: SOURCES.premium }
                ] }))
        ], { icon: '⚙️', type: 'info', okText: 'Зберегти', closeOnBackdrop: false });
        if (!values) return;
        const saved = await hrFetch(`${API}/settings`, 'PUT', {
            defaultSource: values.defaultSource,
            repeatWindowDays: Number(values.repeatWindowDays),
            templateSources: Object.fromEntries(templates.map(item => [item.id, values[`template_${Number(item.id)}`] || '']))
        });
        if (saved?.success) showNotification('Налаштування збережено', 'success');
        else showNotification(errorText(saved, 'Не вдалося зберегти налаштування'), 'error');
        reload();
    }

    function effectHtml(effect) {
        const notes = [
            effect.premiumTaken ? `з премії ${moneyText(effect.premiumTaken)}` : '',
            effect.salaryTaken ? `із зарплати ${moneyText(effect.salaryTaken)}` : ''
        ].filter(Boolean).join(', ');
        if (!effect.inPayroll) {
            return `<li class="hr-depremium-row"><div class="hr-depremium-text"><strong>${escapeHtml(effect.staffName)}</strong>
                <span>Цього працівника немає в розрахунку зарплати за місяць, тому порівняти немає з чим.</span></div></li>`;
        }
        return `<li class="hr-depremium-row">
            <div class="hr-depremium-text">
                <strong>${escapeHtml(effect.staffName)}</strong>
                <span>Зняли б ${notes}</span>
                ${effect.testNet < 0 ? '<small>Нарахованого не вистачає. До виплати було б 0 ₴.</small>' : ''}
                ${effect.incomplete ? '<small>Розрахунок зарплати цього працівника ще неповний, тому суми можуть змінитися.</small>' : ''}
            </div>
            <dl class="hr-depremium-compare">
                <div><dt>Зараз</dt><dd>${moneyText(effect.currentNet)}</dd></div>
                <div><dt>Було б <span class="hr-test-badge">тест</span></dt><dd>${moneyText(effect.testNet)}</dd></div>
            </dl>
        </li>`;
    }

    function recordHtml(row, canDecide) {
        const link = safeUrl(row.evidence_url);
        const button = (action, label) =>
            `<button type="button" class="btn-add hr-salary-secondary" data-depremium-action="${action}" data-depremium-id="${Number(row.id)}">${label}</button>`;
        const buttons = !canDecide ? ''
            : row.status === 'pending_review' ? button('approve', 'Погодити') + button('reject', 'Відхилити')
                : row.status === 'applied' ? button('void', 'Скасувати') : '';
        const details = [
            `Порушення: ${dateText(row.violation_date)}`,
            Number(row.repeat_index) > 1 ? `${Number(row.repeat_index)}-й випадок` : '',
            `Створено: ${row.created_by}`,
            row.decided_by ? `Рішення: ${row.decided_by}` : '',
            row.voided_by ? `Скасування: ${row.voided_by}` : ''
        ].filter(Boolean).join(' · ');
        return `<li class="hr-depremium-row" data-status="${escapeHtml(row.status)}">
            <div class="hr-depremium-text">
                <strong>${escapeHtml(row.staff_name)} · ${moneyText(row.amount)} · ${SOURCES[row.deduction_source].toLowerCase()}</strong>
                <span>${escapeHtml(row.reason)}</span>
                <small>${escapeHtml(details)}</small>
                ${row.evidence_note ? `<small>${escapeHtml(row.evidence_note)}</small>` : ''}
                ${row.void_reason ? `<small>Чому: ${escapeHtml(row.void_reason)}</small>` : ''}
                ${row.status === 'applied' && RULE_NOTES[row.rule_note] ? `<small>${RULE_NOTES[row.rule_note]}</small>` : ''}
                ${link ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Фото чи запис</a>` : ''}
            </div>
            <span class="hr-depremium-status">${STATUSES[row.status]} <span class="hr-test-badge">тест</span></span>
            ${buttons ? `<div class="hr-depremium-actions">${buttons}</div>` : ''}
        </li>`;
    }

    // isCurrent comes from the salary tab: an answer for another month or business is dropped.
    async function load({ month, isCurrent = () => true } = {}) {
        const panel = document.getElementById('depremiumTestPanel');
        if (!panel || !month) return;
        const request = ++loadRequest;
        const wasOpen = panel.querySelector('details')?.open === true || panel.dataset.open === 'true';
        const reload = () => {
            panel.dataset.open = 'true';
            void load({ month, isCurrent });
        };
        let answer;
        try {
            answer = await hrFetch(`${API}?month=${encodeURIComponent(month)}`);
        } catch (error) {
            answer = { success: false, error: error.message };
        }
        if (request !== loadRequest || !isCurrent()) return;
        const data = answer?.success ? answer.data : null;
        const access = data?.access || {};
        const waiting = data ? data.records.filter(row => row.status === 'pending_review').length : 0;
        const button = (name, label) => `<button type="button" class="btn-add hr-salary-secondary" data-depremium-${name}>${label}</button>`;
        const body = !data
            ? `<p role="alert">${escapeHtml(errorText(answer, 'Не вдалося завантажити депреміювання'))}</p>${button('retry', 'Повторити')}`
            : `<div class="hr-depremium-actions">
                    ${access.create ? button('create', '+ Спробувати депреміювання') : ''}
                    ${access.configure ? button('settings', 'Налаштування') : ''}
                </div>
                ${data.effects.length ? `<h4>Як змінилася б зарплата за місяць</h4><ul class="hr-depremium-list">${data.effects.map(effectHtml).join('')}</ul>` : ''}
                ${data.records.length ? `<h4>Тестові записи</h4><ul class="hr-depremium-list">${data.records.map(row => recordHtml(row, access.decide === true)).join('')}</ul>`
                    : '<p>За цей місяць тестових депреміювань немає.</p>'}`;
        panel.innerHTML = `<details class="hr-depremium"${wasOpen || waiting || !data ? ' open' : ''}>
            <summary>Депреміювання <span class="hr-test-badge">тест</span>${waiting ? ` чекають на погодження: ${waiting}` : ''}</summary>
            <p class="hr-depremium-lead">${TEST_NOTE}</p>
            ${body}
        </details>`;
        delete panel.dataset.open;
        panel.querySelector('[data-depremium-retry]')?.addEventListener('click', reload);
        panel.querySelector('[data-depremium-create]')?.addEventListener('click', () => void openForm(data, reload));
        panel.querySelector('[data-depremium-settings]')?.addEventListener('click', () => void openSettings(data, reload));
        panel.querySelectorAll('[data-depremium-action]').forEach(element => element.addEventListener('click', () => {
            const row = data.records.find(item => Number(item.id) === Number(element.dataset.depremiumId));
            void decide(element.dataset.depremiumAction, row, reload);
        }));
    }

    window.HrDepremiumTest = { load, describeChoice, validateForm };
})();
