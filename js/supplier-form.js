/*
 * The form of a supplier card on the page «Склад»: openContractorForm(id), closeContractorForm(), saveContractor().
 * It saves through POST/PUT /api/contractors, the same record as in the settings. Spec: docs/specs/suppliers.md
 */
(function (root) {
    'use strict';

    // The name of a field in the answer of the server → the input of the form.
    const INPUTS = {
        name: 'cf-name', goods: 'cf-goods', leadTimeDays: 'cf-lead-time', reliabilityScore: 'cf-reliability', responsibleUserId: 'cf-responsible',
        reviewOn: 'cf-review-on', legalName: 'cf-legal-name', companyCode: 'cf-company-code', email: 'cf-email', website: 'cf-website', paymentTerms: 'cf-payment',
        deliveryTerms: 'cf-delivery', returnTerms: 'cf-returns', minOrderAmount: 'cf-min-amount'
    };
    const ROWS = {
        contacts: [['name', 'Імʼя', 120], ['role', 'Посада', 120], ['phone', 'Телефон', 40], ['email', 'Пошта', 160]],
        documents: [['title', 'Назва документа', 160], ['url', 'Посилання', 600]]
    };
    let editing = null;
    let initial = '';
    let saving = false;
    let people = null;

    const el = id => root.document.getElementById(id);
    const value = id => el(id).value.trim();
    const esc = text => root.Suppliers.esc(text);
    const context = () => root.getLegacyBusinessSurfaceContextKey?.('contractors_procurement');
    const seesMoney = () => typeof root.canAccess === 'function' && root.canAccess('view_revenue');

    function addRow(kind, item = {}) {
        const row = root.document.createElement('div');
        row.className = 'sup-form-row';
        row.innerHTML = ROWS[kind].map(([key, label, max]) =>
            `<input type="text" data-key="${key}" maxlength="${max}" placeholder="${label}" aria-label="${label}" value="${esc(item[key])}">`).join('')
            + '<button type="button" class="sup-close" data-remove-row aria-label="Прибрати рядок">×</button>';
        el('cf-' + kind).append(row);
        return row;
    }

    /** Rows with something in them; `elements` keeps the place of each one for the errors of the server. */
    function readRows(kind) {
        const elements = Array.from(el('cf-' + kind).children)
            .filter(row => Array.from(row.querySelectorAll('input')).some(input => input.value.trim()));
        return {
            elements,
            values: elements.map(row => Object.fromEntries(Array.from(row.querySelectorAll('input'), input => [input.dataset.key, input.value.trim()])))
        };
    }

    function payload() {
        const data = {
            name: value('cf-name'),
            category: el('cf-category').value || 'general',
            phone: value('cf-phone') || null,
            telegram_username: value('cf-telegram').replace(/^@/, '') || null,
            preferredChannel: el('cf-channel').value || 'phone',
            leadTimeDays: value('cf-lead-time') || null,
            minimumOrderNote: value('cf-min-note') || null,
            reliabilityScore: value('cf-reliability').replace(',', '.') || 0,
            introContext: value('cf-intro') || null,
            firstMessageTemplate: value('cf-first-template') || null,
            repeatOrderTemplate: value('cf-repeat-template') || null,
            orderingNotes: value('cf-notes') || null,
            isPreferred: el('cf-preferred').checked === true,
            supplier: {
                goods: el('cf-goods').checked === true,
                services: el('cf-services').checked === true,
                responsibleUserId: Number(el('cf-responsible').value) || null,
                reviewOn: el('cf-review-on').value || null,
                legalName: value('cf-legal-name'), companyCode: value('cf-company-code'), email: value('cf-email'), website: value('cf-website'),
                paymentTerms: value('cf-payment'), deliveryTerms: value('cf-delivery'), returnTerms: value('cf-returns'),
                contacts: readRows('contacts').values, documents: readRows('documents').values
            }
        };
        if (seesMoney()) data.supplier.minOrderAmount = value('cf-min-amount');
        if (!editing) data.specialty = [data.category];
        return data;
    }

    /** Only what the person has changed: what is hidden from them never comes back as an empty field. */
    function changedOnly(data) {
        const before = JSON.parse(initial);
        const pick = (now, was) => Object.fromEntries(Object.entries(now).filter(([key, item]) => key !== 'supplier' && JSON.stringify(item) !== JSON.stringify(was[key])));
        return { ...pick(data, before), supplier: pick(data.supplier, before.supplier) };
    }

    function selectValue(select, wanted, label) {
        if (wanted && !Array.from(select.options).some(option => option.value === String(wanted))) select.add(new root.Option(label || wanted, wanted));
        select.value = wanted || '';
    }

    function fill(item) {
        el('cf-id').value = item?.id || '';
        el('cf-name').value = item?.name || '';
        el('cf-goods').checked = item ? item.goods === true : true;
        el('cf-services').checked = item?.services === true;
        selectValue(el('cf-category'), item?.category || 'general', item?.categoryLabel || 'Загальні');
        selectValue(el('cf-responsible'), item?.responsible?.id, item?.responsible?.name);
        el('cf-phone').value = item?.phone || '';
        el('cf-telegram').value = item?.telegramUsername || '';
        selectValue(el('cf-channel'), item?.preferredChannel || 'phone');
        el('cf-lead-time').value = item?.leadTimeDays ?? '';
        el('cf-min-note').value = item?.minimumOrderNote || '';
        el('cf-reliability').value = item?.reliabilityScore ? String(item.reliabilityScore).replace('.', ',') : '';
        el('cf-intro').value = item?.introContext || '';
        el('cf-first-template').value = item?.firstMessageTemplate || '';
        el('cf-repeat-template').value = item?.repeatOrderTemplate || '';
        el('cf-notes').value = item?.orderingNotes || '';
        el('cf-preferred').checked = item?.isPreferred === true;
        el('cf-legal-name').value = item?.legalName || '';
        el('cf-company-code').value = item?.companyCode || '';
        el('cf-email').value = item?.email || '';
        el('cf-website').value = item?.website || '';
        el('cf-review-on').value = item?.reviewOn || '';
        el('cf-payment').value = item?.paymentTerms || '';
        el('cf-delivery').value = item?.deliveryTerms || '';
        el('cf-returns').value = item?.returnTerms || '';
        el('cf-min-amount').value = item?.minOrderAmount ? String(item.minOrderAmount).replace('.', ',') : '';
        for (const kind of Object.keys(ROWS)) {
            el('cf-' + kind).replaceChildren();
            for (const row of item?.[kind] || []) addRow(kind, row);
        }
        initial = JSON.stringify(payload());
    }

    function showError(text, buttons = []) {
        const box = el('contractorFormError');
        box.hidden = !text;
        box.replaceChildren(...(text ? [Object.assign(root.document.createElement('p'), { textContent: text })] : []));
        for (const [label, action] of buttons) {
            const button = Object.assign(root.document.createElement('button'), { type: 'button', className: 'btn-page-secondary', textContent: label });
            button.addEventListener('click', action);
            box.append(button);
        }
        if (text) box.focus();
    }

    function markField(field) {
        const [kind, index, key] = String(field || '').split('.');
        const input = ROWS[kind] && index !== undefined
            ? readRows(kind).elements[Number(index)]?.querySelector(`[data-key="${key}"]`) : el(INPUTS[kind]);
        if (!input) return;
        const hidden = input.closest('details');
        if (hidden) hidden.open = true;
        input.setAttribute('aria-invalid', 'true');
        input.addEventListener('input', () => input.removeAttribute('aria-invalid'), { once: true });
        input.focus();
    }

    async function loadPeople() {
        if (people) return;
        const answer = await root.Suppliers.request('/tasks/owners');
        if (!answer.ok || !Array.isArray(answer.data.users)) return; // The person already chosen stays in the list.
        people = answer.data.users;
        const select = el('cf-responsible');
        const chosen = select.value;
        const label = select.selectedOptions[0]?.textContent;
        select.replaceChildren(new root.Option('Не призначено', ''), ...people.map(person => new root.Option(person.name || person.username, person.id)));
        selectValue(select, chosen, label);
    }

    function openDialog() {
        const dialog = el('contractorFormModal');
        if (dialog.open) return;
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
    }

    function openContractorForm(id = null) {
        if (!root.syncWarehouseLegacyActions(true).available) return;
        const card = root.Suppliers?.current();
        editing = id && card && Number(card.id) === Number(id) ? card : null;
        if (id && !editing) return;
        fill(editing);
        showError('');
        el('contractorFormTitle').textContent = editing ? 'Редагувати постачальника' : 'Новий постачальник';
        el('cf-min-amount-field').hidden = !seesMoney();
        el('cf-verified-note').hidden = editing?.status !== 'verified';
        for (const details of el('contractorForm').querySelectorAll('details')) details.open = false;
        openDialog();
        el('cf-name').focus();
        void loadPeople();
    }

    function reallyClose() {
        const dialog = el('contractorFormModal');
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
        editing = null;
    }

    function closeContractorForm() {
        if (saving) return;
        if (JSON.stringify(payload()) === initial) { reallyClose(); return; }
        showError('Зміни ще не збережено.', [['Закрити без збереження', reallyClose], ['Повернутися до картки', () => { showError(''); el('cf-name').focus(); }]]);
    }

    /** Somebody else has saved the card: show their version, keep this person's text on the screen until they ask. */
    async function takeNewVersion() {
        const card = await root.Suppliers.openCard(editing.id);
        if (!card) return;
        editing = card;
        fill(card);
        showError('Показано нову версію картки. Внесіть свої зміни ще раз.');
    }

    async function saveContractor(options = {}) {
        if (saving || !root.syncWarehouseLegacyActions(true).available) return;
        const full = payload();
        if (!full.name) {
            showError('Напишіть назву або імʼя постачальника.');
            markField('name');
            return;
        }
        const data = editing ? changedOnly(full) : full;
        if (editing) data.supplier.expectedRevision = editing.revision;
        if (options.allowDuplicate === true) data.supplier.allowDuplicate = true;
        const started = context();
        const button = el('contractorForm').querySelector('[type="submit"]');
        saving = true;
        button.disabled = true;
        button.textContent = 'Зберігаємо…';
        const answer = await root.Suppliers.request('/contractors' + (editing ? '/' + editing.id : ''), { method: editing ? 'PUT' : 'POST', body: data });
        saving = false;
        button.textContent = 'Зберегти';
        root.syncWarehouseLegacyActions();
        if (started !== context()) return;
        if (answer.ok) {
            const id = answer.data.contractor?.id;
            reallyClose();
            root.showNotification(answer.data.verificationReset ? 'Картку збережено. Реквізити змінились, тому постачальника треба перевірити знову.' : 'Картку збережено', 'success');
            void root.loadWarehouseContractors();
            void root.Suppliers.load();
            if (id) { root.Suppliers.goTo(id); void root.Suppliers.openCard(id); }
            return;
        }
        if (answer.data.code === 'supplier_exists') {
            const existing = answer.data.existing || {};
            showError(answer.data.error, [
                ['Відкрити наявну картку', () => { reallyClose(); root.Suppliers.goTo(existing.id); }],
                [editing ? 'Це інша компанія, зберегти' : 'Це інша компанія, створити', () => saveContractor({ allowDuplicate: true })]
            ]);
        } else if (answer.data.code === 'supplier_changed') {
            showError(answer.data.error + ' Ваш текст лишився у формі.', [['Показати нову версію', takeNewVersion]]);
        } else if (answer.status === 0) {
            showError('Відповіді від сервера немає. Натисніть «Зберегти» ще раз: другої картки чи подвійної зміни не буде.');
        } else {
            showError(answer.data.error || 'Картку не збережено. Спробуйте ще раз.');
            if (answer.data.field) markField(answer.data.field);
        }
    }

    function bind() {
        const form = el('contractorForm');
        if (!form) return;
        form.addEventListener('submit', event => { event.preventDefault(); void saveContractor(); });
        form.addEventListener('click', event => {
            const add = event.target.closest('[data-add-row]');
            if (add) addRow(add.dataset.addRow).querySelector('input').focus();
            event.target.closest('[data-remove-row]')?.parentElement.remove();
        });
        el('contractorFormModal').addEventListener('cancel', event => { event.preventDefault(); closeContractorForm(); });
    }

    Object.assign(root, { openContractorForm, closeContractorForm, saveContractor });
    if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', bind);
    else bind();
}(window));
