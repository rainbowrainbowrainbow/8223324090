/*
 * Prices of a supplier: the block «Ціни» in the card (js/suppliers-page.js) and its form. A saved price is never rewritten:
 * «Оновити» adds the next version, the earlier ones stay in the history. Spec: docs/specs/suppliers.md
 */
(function (root, factory) {
    'use strict';
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.SupplierOffers = api;
}(typeof self !== 'undefined' ? self : this, function (root) {
    'use strict';

    // The name of a field in the answer of the server → the input of the form.
    const INPUTS = {
        title: 'of-title', category: 'of-category', unit: 'of-unit', unitPrice: 'of-price', currency: 'of-currency', deliveryPrice: 'of-delivery',
        minOrderQuantity: 'of-min', packSize: 'of-pack', leadTimeDays: 'of-lead', availableQuantity: 'of-available', sourceKind: 'of-source', sourceUrl: 'of-url',
        sourceNote: 'of-note', checkedOn: 'of-checked', validUntil: 'of-valid', commissionPercent: 'of-commission', taxPercent: 'of-tax', extraAmount: 'of-extra', termsNote: 'of-terms'
    };
    const el = id => root.document.getElementById(id);
    const page = () => root.Suppliers;
    let picker = null;
    let previous = null;
    let supplierId = null;
    let requestKey = '';
    let initial = '';
    let saving = false;

    // ---------- The block in the card ----------

    /** «від 20, кратно 10»: how the supplier sells. */
    function packing(offer) {
        const { amount } = page();
        return [offer.minOrderQuantity > 1 && 'від ' + amount(offer.minOrderQuantity, offer.unit), offer.packSize > 1 && 'кратно ' + offer.packSize].filter(Boolean).join(', ');
    }

    function sourceHtml(offer) {
        const { esc, dayText } = page();
        const name = offer.sourceUrl ? `<a href="${esc(offer.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(offer.sourceLabel)}</a>` : esc(offer.sourceLabel);
        return [name + (offer.sourceNote ? ': ' + esc(offer.sourceNote) : ''), 'перевірено ' + esc(dayText(offer.checkedOn)), offer.createdBy && 'додано: ' + esc(offer.createdBy)].filter(Boolean).join(' · ');
    }

    function factsText(offer) {
        const { amount, money, plural } = page();
        return [
            offer.deliveryPrice === null ? 'доставка невідома' : Number(offer.deliveryPrice) ? 'доставка ' + money(offer.deliveryPrice, offer.currency) : 'доставка безкоштовна',
            Number(offer.commissionPercent) && 'комісія ' + percent(offer.commissionPercent), Number(offer.taxPercent) && 'податок зверху ' + percent(offer.taxPercent),
            Number(offer.extraAmount) && 'інші платежі ' + money(offer.extraAmount, offer.currency), packing(offer),
            offer.leadTimeDays === null ? 'строк невідомий' : offer.leadTimeDays === 0 ? 'сьогодні' : plural(offer.leadTimeDays, 'день', 'дні', 'днів'),
            offer.availableQuantity === null ? 'наявність невідома' : 'є ' + amount(offer.availableQuantity, offer.unit)
        ].filter(Boolean).join(' · ');
    }

    const percent = value => String(value).replace(/\.?0+$/, '').replace('.', ',') + '%';

    function offerHtml(offer, can) {
        const { esc, money, dayText } = page();
        return `<li class="sup-offer${offer.isStale ? ' is-stale' : ''}" data-offer="${offer.id}">
            <div class="sup-offer-head"><b>${esc(offer.title)}</b><span class="sup-price">${esc(money(offer.unitPrice, offer.currency))} <span class="sup-unit">за ${esc(unitOf(offer.unit))}</span></span></div>
            <span class="sup-sub">${esc(factsText(offer))}</span><span class="sup-sub">${sourceHtml(offer)}</span>
            ${offer.termsNote ? `<span class="sup-sub">${esc(offer.termsNote)}</span>` : ''}
            ${offer.isStale ? `<span class="sup-warn">Застаріла з ${esc(dayText(offer.freshUntil))}. Запитайте нову, щоб замовляти за цією ціною.</span>` : `<span class="sup-sub">Чинна до ${esc(dayText(offer.freshUntil))}</span>`}
            <div class="sup-actions">${can ? '<button type="button" class="btn-page-secondary" data-offer-renew>Оновити ціну</button>' : ''}
                ${offer.previousOfferId ? '<button type="button" class="btn-page-secondary" data-offer-story aria-expanded="false">Попередні ціни</button>' : ''}
                ${can ? '<button type="button" class="btn-page-secondary" data-offer-withdraw>Більше не продають</button>' : ''}</div>
            <div class="sup-story" hidden></div></li>`;
    }

    const unitOf = unit => ({ пара: 'пару', послуга: 'послугу' }[unit] || unit);

    function blockHtml(card, rights) {
        if (!rights.canSeePrices) return '';
        const can = rights.canEdit === true;
        const list = card.offers || [];
        return `<section class="sup-section" id="supplierOffers"><h4>Ціни</h4>${list.length
            ? `<ul class="sup-offers">${list.map(offer => offerHtml(offer, can)).join('')}</ul>`
            : '<p class="sup-empty">Цін ще немає. Без ціни з датою і джерелом постачальник не потрапить у порівняння.</p>'}
            ${can ? '<div class="sup-actions"><button type="button" class="btn-page-secondary" data-offer-add>+ Ціна</button></div>' : ''}</section>`;
    }

    function storyHtml(versions) {
        const { esc, money, dayText } = page();
        return '<ul class="sup-people">' + versions.map(offer => `<li><b>${esc(money(offer.unitPrice, offer.currency))}</b> за ${esc(unitOf(offer.unit))}
            <span class="sup-sub">${esc(factsText(offer))}</span><span class="sup-sub">${sourceHtml(offer)}</span>
            ${offer.closedReason ? `<span class="sup-sub">${offer.closedReason === 'replaced' ? 'Замінено' : 'Прибрано'} ${esc(dayText(offer.closedAt))}</span>` : ''}</li>`).join('') + '</ul>';
    }

    async function toggleStory(button, offerId) {
        const box = button.closest('[data-offer]').querySelector('.sup-story');
        const open = box.hidden;
        button.setAttribute('aria-expanded', String(open));
        box.hidden = !open;
        if (!open) return;
        box.innerHTML = '<p class="sup-empty" role="status">Завантажуємо…</p>';
        const answer = await page().request(`/contractors/${page().current().id}/offers/${offerId}/history`);
        if (!box.isConnected) return;
        box.innerHTML = answer.ok ? storyHtml((answer.data.versions || []).filter(item => item.id !== offerId))
            : `<p role="alert">${page().esc(page().failureText(answer, 'Попередні ціни не завантажились.'))}</p>`;
    }

    async function withdraw(offer) {
        const card = page().current();
        if (!await root.confirmModal(`Прибрати ціну «${offer.title}» з порівняння? В історії вона лишиться.`, { okText: 'Прибрати' })) return;
        const answer = await page().request(`/contractors/${card.id}/offers/${offer.id}/withdraw`, { method: 'POST', body: {} });
        if (page().current()?.id !== card.id) return;
        if (answer.ok) { page().showCard(answer.data); root.showNotification('Ціну прибрано', 'success'); return; }
        root.showNotification(page().failureText(answer, 'Ціну не змінено.'), 'error');
        if (answer.status === 409) void page().openCard(card.id);
    }

    function onCardClick(event) {
        const button = event.target.closest('#supplierOffers button');
        if (!button) return;
        const card = page().current();
        const offer = (card?.offers || []).find(item => String(item.id) === button.closest('[data-offer]')?.dataset.offer);
        if (button.matches('[data-offer-add]')) openForm(card);
        else if (!offer) return;
        else if (button.matches('[data-offer-renew]')) openForm(card, offer);
        else if (button.matches('[data-offer-story]')) void toggleStory(button, offer.id);
        else if (button.matches('[data-offer-withdraw]')) void withdraw(offer);
    }

    // ---------- The form ----------

    const comma = value => (value === null || value === undefined ? '' : String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '').replace('.', ','));
    const kind = () => root.document.querySelector('input[name="of-kind"]:checked').value;

    function payload() {
        const data = Object.fromEntries(Object.entries(INPUTS).map(([key, id]) => [key, el(id).value.trim()]));
        if (previous) data.previousOfferId = previous.id;
        else if (kind() === 'stock') data.stockItemId = picker.value()?.id || null;
        else data.kind = kind();
        return data;
    }

    function syncKind() {
        const fromStock = previous ? Boolean(previous.stockItemId) : kind() === 'stock';
        el('of-what').hidden = Boolean(previous);
        el('of-stock').hidden = Boolean(previous) || !fromStock;
        el('of-unit-field').hidden = fromStock;
        el('of-category-field').hidden = fromStock || Boolean(previous);
        const unit = fromStock ? previous?.unit || picker.value()?.unit : el('of-unit').value;
        el('of-price-label').textContent = unit ? `Ціна за ${unitOf(unit)}` : 'Ціна за одиницю';
    }

    function openForm(card, offer = null) {
        if (!card || !root.syncWarehouseLegacyActions(true).available) return;
        const { esc, kyivToday } = page();
        previous = offer;
        supplierId = card.id;
        // One key for one opened form: a second press or a repeated try finds the price of the first one.
        requestKey = 'offer-' + (root.crypto?.randomUUID ? root.crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2));
        const categories = page().categories();
        el('of-category').innerHTML = Object.entries(categories).map(([key, name]) => `<option value="${esc(key)}">${esc(name)}</option>`).join('');
        for (const id of Object.values(INPUTS)) { el(id).value = ''; el(id).removeAttribute('aria-invalid'); }
        el('of-category').value = offer?.category in categories ? offer.category : card.category in categories ? card.category : 'general';
        el('of-currency').value = offer?.currency || 'UAH';
        el('of-source').value = offer && offer.sourceKind !== 'agent_search' ? offer.sourceKind : '';
        el('of-checked').value = el('of-checked').max = kyivToday();
        if (offer) {
            for (const key of ['title', 'unit', 'minOrderQuantity', 'packSize', 'leadTimeDays', 'termsNote', 'sourceUrl']) el(INPUTS[key]).value = offer[key] ?? '';
            for (const key of ['unitPrice', 'deliveryPrice', 'commissionPercent', 'taxPercent', 'extraAmount']) el(INPUTS[key]).value = comma(offer[key]);
        } else {
            el('of-min').value = el('of-pack').value = '1';
        }
        root.document.querySelector(`input[name="of-kind"][value="${card.goods ? 'stock' : 'service'}"]`).checked = true;
        picker.set(null);
        el('offerTitle').textContent = offer ? 'Нова ціна: ' + offer.title : 'Нова ціна';
        el('offerSupplier').textContent = card.name;
        el('of-more').open = Boolean(offer && (offer.termsNote || Number(offer.commissionPercent) || Number(offer.taxPercent) || Number(offer.extraAmount)));
        showError('');
        syncKind();
        initial = JSON.stringify(payload());
        page().openDialog(el('offerDialog'));
        if (offer) el('of-price').focus();
        else if (kind() === 'stock') picker.focus();
        else el('of-title').focus();
    }

    function showError(text, field) {
        const box = el('offerError');
        box.hidden = !text;
        box.textContent = text;
        const input = field === 'stockItemId' ? null : el(INPUTS[field]);
        if (!input) { if (text) box.focus(); return; }
        const hidden = input.closest('details');
        if (hidden) hidden.open = true;
        input.setAttribute('aria-invalid', 'true');
        input.addEventListener('input', () => input.removeAttribute('aria-invalid'), { once: true });
        input.focus();
    }

    /** This supplier already has a current price for the same thing: the person decides what happens to it. */
    function showTwin({ error, offer, canKeepBoth }) {
        const { esc, money, dayText } = page();
        const box = el('offerError');
        box.hidden = false;
        box.innerHTML = `<p>${esc(error)} Зараз: ${esc(money(offer.unitPrice, offer.currency))} за ${esc(unitOf(offer.unit))}, перевірено ${esc(dayText(offer.checkedOn))}.</p>
            ${previous ? '' : `<button type="button" class="btn-page-secondary" data-offer-replace="${offer.id}">Оновити наявну ціну</button>
                ${canKeepBoth ? '<button type="button" class="btn-page-secondary" data-offer-both>Лишити обидві</button>' : ''}`}`;
        box.focus();
    }

    function reallyClose() {
        page().closeDialog(el('offerDialog'));
        previous = null;
    }

    function closeForm() {
        if (saving) return;
        if (JSON.stringify(payload()) === initial || el('offerDialog').dataset.asked === initial) { delete el('offerDialog').dataset.asked; reallyClose(); return; }
        el('offerDialog').dataset.asked = initial;
        showError('Ціну ще не збережено. Натисніть «Скасувати» ще раз, щоб закрити без збереження.');
    }

    /** `choice` is the answer to showTwin: which price to replace, or that both stay. */
    async function save(choice = {}) {
        if (saving) return;
        const data = { ...payload(), ...choice };
        if (!previous && kind() === 'stock' && !data.stockItemId) { showError('Оберіть товар складу зі списку.'); picker.focus(); return; }
        if (!data.unitPrice) { showError('Вкажіть ціну.', 'unitPrice'); return; }
        if (!data.sourceKind) { showError('Вкажіть, звідки ця ціна.', 'sourceKind'); return; }
        const id = supplierId;
        const button = el('offerForm').querySelector('[type="submit"]');
        saving = true;
        button.disabled = true;
        button.textContent = 'Зберігаємо…';
        const answer = await page().request(`/contractors/${id}/offers`, { method: 'POST', body: { ...data, requestKey } });
        saving = false;
        button.disabled = false;
        button.textContent = 'Зберегти ціну';
        if (answer.ok) {
            reallyClose();
            root.showNotification('Ціну збережено', 'success');
            if (page().current()?.id === id) page().showCard(answer.data);
            return;
        }
        if (answer.data.code === 'offer_exists' && answer.data.offer) showTwin(answer.data);
        else if (answer.status === 0) showError('Відповіді від сервера немає. Натисніть «Зберегти ціну» ще раз: другої ціни не буде.');
        else showError(answer.data.error || 'Ціну не збережено. Спробуйте ще раз.', answer.data.field);
    }

    function bind() {
        const form = el('offerForm');
        if (!form) return;
        picker = root.StockPicker.mount(el('of-stock'), { onPick: item => { if (item && !el('of-title').value) el('of-title').value = item.name; syncKind(); } });
        form.addEventListener('submit', event => { event.preventDefault(); void save(); });
        form.addEventListener('change', event => { if (event.target.name === 'of-kind') syncKind(); });
        el('of-unit').addEventListener('input', syncKind);
        form.addEventListener('click', event => {
            const button = event.target.closest('button');
            if (button?.matches('[data-offer-close]')) closeForm();
            else if (button?.matches('[data-offer-replace]')) void save({ previousOfferId: Number(button.dataset.offerReplace) });
            else if (button?.matches('[data-offer-both]')) void save({ allowSecond: true });
        });
        el('offerDialog').addEventListener('cancel', event => { event.preventDefault(); closeForm(); });
        el('supplierCard').addEventListener('click', onCardClick);
        root.addEventListener('crmBusinessContextChanged', reallyClose);
    }

    if (root.document) {
        if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', bind);
        else bind();
    }

    return { blockHtml, factsText, openForm, packing, sourceHtml, storyHtml, unitOf };
}));
