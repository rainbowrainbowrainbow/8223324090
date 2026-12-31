/*
 * From a chosen offer to the goods on the shelf: «Підготувати замовлення» in the comparison, then the approval, the order and the receipt
 * in the window of a purchase. The server counts every sum and decides every right (routes/procurement-orders.js); nothing here is sent
 * to a supplier or paid. A purchase made by the old rules keeps its old window (js/warehouse-page.js). Spec: docs/specs/suppliers.md, stage 4
 */
(function (root, factory) {
    'use strict';
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ProcurementOrders = api;
}(typeof self !== 'undefined' ? self : this, function (root) {
    'use strict';

    const EVENTS = {
        'order.drafted': 'Підготовлено чернетку', 'order.terms_changed': 'Чернетку змінено', 'approval.requested': 'Надіслано на погодження', 'approval.given': 'Погоджено',
        'approval.refused': 'Відхилено', 'approval.voided': 'Погодження скасовано: умови змінилися', 'order.placed': 'Позначено як замовлене', 'order.received': 'Отримано',
        'order.cancelled': 'Закупівлю скасовано'
    };
    // Before the order everything may be changed, and a change takes the approval back.
    const BEFORE = ['draft', 'waiting', 'approved', 'rejected', 'changed', 'expired'];
    const COMING = ['ordered', 'partial'];
    // The colours of labels that the list of purchases already has.
    const TONES = { waiting: 'in_progress', approved: 'approved', rejected: 'cancelled', changed: 'in_progress', expired: 'in_progress', ordered: 'purchased', partial: 'in_progress', delivered: 'delivered', cancelled: 'cancelled' };
    const STEPS = {
        request: { path: 'request', done: 'Надіслано на погодження', failed: 'Закупівлю не надіслано.' },
        approve: { path: 'decision', done: 'Погоджено', failed: 'Рішення не збережено.' },
        reject: { path: 'decision', done: 'Відхилено', failed: 'Рішення не збережено.' },
        place: { path: 'place', done: 'Позначено як замовлене', failed: 'Закупівлю не позначено.' }
    };
    // A purchase made by the old rules has no block of its own, but a finished one says why nothing can be changed in it.
    const CLOSED = { delivered: 'Закупівлю вже отримано, змінити її не можна. Щоб докупити, створіть нову.', cancelled: 'Закупівлю скасовано, змінити її не можна. Щоб купити ще, створіть нову.' };
    let order = null;
    let rights = {};
    let shownId = null;
    let busy = false;
    let asked = 0;

    const el = id => root.document.getElementById(id);
    const page = () => root.Suppliers;
    const line = (label, html) => (html ? `<div class="sup-line"><dt>${page().esc(label)}</dt><dd>${html}</dd></div>` : '');
    const button = (text, attributes, main = false) => `<button type="button" class="${main ? 'btn-page-primary' : 'btn-page-secondary'}" ${attributes}>${page().esc(text)}</button>`;
    const isOpen = state => BEFORE.includes(state);

    // ---------- The list of purchases ----------

    const badge = list => (list.requiresApproval ? { tone: TONES[list.state] || 'draft', label: list.stateLabel } : { tone: list.status, label: list.statusLabel });

    /** The person who decides sees at once how many purchases wait; a single one opens from here. */
    function noticeHtml(lists) {
        const waiting = lists.filter(list => list.state === 'waiting');
        if (!waiting.length || !root.canAccess?.('warehouse.procurement.approve')) return '';
        return `<b>${page().esc(page().plural(waiting.length, 'закупівля чекає', 'закупівлі чекають', 'закупівель чекають'))} вашого погодження.</b>
            <button type="button" class="sup-link" data-show-waiting="${waiting.length === 1 ? Number(waiting[0].id) : ''}">${waiting.length === 1 ? 'Переглянути' : 'Показати'}</button>`;
    }

    /** A line of the story in plain words; the caller makes it safe for the page. */
    function eventText({ event, details = {} }) {
        if (!EVENTS[event]) return '';
        const { amount, money } = page();
        const more = [
            details.supplier, details.quantity && amount(details.quantity, details.unit), details.price?.total && money(details.price.total), details.externalRef && '№ ' + details.externalRef,
            ...(details.lines || []).map(item => `${item.name}, ${amount(item.quantity, item.unit)}${Number(item.price) ? ` по ${money(item.price)}` : ''}`), details.comment
        ].filter(Boolean);
        return EVENTS[event] + (more.length ? ': ' + more.join(', ') : '');
    }

    // ---------- «Підготувати замовлення» in the comparison ----------

    /** `best` is the variant that CRM advises. A variant with a doubt asks for a reason first; one that cannot be ordered has no button. */
    function variantActions(item, need, best = false) {
        if (need.status !== 'open' || item.reasons.some(reason => reason.hard) || (need.purchase && !isOpen(need.purchase.state) && need.purchase.state !== 'cancelled')) return '';
        const { esc } = page();
        return `<div class="sup-field po-why" hidden><label for="po-why-${item.offerId}"><span>Чому саме ця пропозиція</span></label>
                <textarea id="po-why-${item.offerId}" rows="2" maxlength="500" placeholder="${esc(item.reasons.map(reason => reason.text).join('. '))}"></textarea></div>
            <div class="sup-error po-answer" role="alert" hidden></div>
            <div class="sup-actions">${button(need.purchase && isOpen(need.purchase.state) ? 'Обрати цю пропозицію' : 'Підготувати замовлення', `data-draft="${item.offerId}"`, best)}</div>`;
    }

    async function prepare(card, need, replace) {
        const why = card.querySelector('.po-why');
        const field = why.querySelector('textarea');
        const box = card.querySelector('.po-answer');
        const doubts = card.querySelector('.need-reasons');
        if (doubts && why.hidden) { why.hidden = false; field.focus(); return; }
        if (doubts && !field.value.trim()) { box.textContent = 'Напишіть, чому обираєте саме цю пропозицію.'; box.hidden = false; field.focus(); return; }
        if (busy) return;
        const lock = on => { busy = on; for (const item of card.querySelectorAll('button')) item.disabled = on; };
        lock(true);
        const answer = await page().request(`/procurement/needs/${need.id}/draft`, {
            method: 'POST', body: { offerId: Number(card.dataset.variant), reason: field.value.trim(), replace, expectedVersion: need.version }
        });
        lock(false);
        if (!card.isConnected) return;
        const { data } = answer;
        if (answer.ok) {
            root.ProcurementNeeds.close({ stay: true });
            root.showNotification({ created: 'Чернетку підготовлено. Перевірте суму й надішліть на погодження.', same: 'Ця чернетка вже є.', updated: 'Чернетку змінено.' + (data.approvalVoided ? ' Погодження треба попросити ще раз.' : '') }[data.result], 'success');
            goTo(data.purchaseId);
            refreshLists();
            return;
        }
        if (['offer_changed', 'need_changed', 'purchase_not_ready'].includes(data.code)) {
            root.ProcurementNeeds.refresh({ said: page().failureText(answer, '') });
            return;
        }
        const live = need.purchase && ['waiting', 'approved'].includes(need.purchase.state);
        box.innerHTML = `<p>${page().esc(answer.status === 0 ? 'Відповіді від сервера немає. Натисніть ще раз: другої чернетки не буде.' : page().failureText(answer, 'Чернетку не підготовлено.'))}${
            data.code === 'draft_exists' && live ? ' Погодження доведеться просити ще раз.' : ''}</p>${data.code === 'draft_exists' ? button('Замінити', 'data-draft-replace') : ''}${
            data.purchaseId ? button('Відкрити закупівлю', `data-purchase="${Number(data.purchaseId)}"`) : ''}`;
        box.hidden = false;
    }

    function onNeedClick(target, { need }) {
        const card = target.closest('[data-variant]');
        if (card && target.matches('[data-draft], [data-draft-replace]')) void prepare(card, need, target.matches('[data-draft-replace]'));
    }

    // ---------- The window of a purchase ----------

    function priceParts(price) {
        const { money } = page();
        return [['товар', price.goods], ['доставка', price.delivery], ['комісія', price.commission], ['податок', price.tax], ['інші платежі', price.extra]]
            .filter(([, value], index) => index === 0 || Number(value)).map(([name, value]) => `${name} ${money(value)}`).join(', ');
    }

    function stateText(item) {
        const { dayText } = page();
        const { approval, order: placed } = item;
        const who = (name, at) => [name || 'невідомо', dayText(at)].filter(Boolean).join(', ');
        const said = approval?.comment ? ` «${approval.comment}»` : '';
        return {
            draft: 'Замовляти ще не можна: спершу закупівлю має погодити власник або директор.',
            waiting: approval && `Чекає на рішення власника або директора до ${dayText(approval.expiresAt)}. Запит: ${who(approval.requestedBy, approval.requestedAt)}.`,
            approved: approval && `Погоджено: ${who(approval.decidedBy, approval.decidedAt)}.${said} Діє до ${dayText(approval.expiresAt)}, якщо нічого не змінювати.`,
            rejected: approval && `Відхилено: ${who(approval.decidedBy, approval.decidedAt)}.${said}`,
            changed: 'Умови змінилися після запиту, тому попереднє рішення більше не діє. Перегляньте закупівлю й надішліть її ще раз.',
            expired: 'Строк погодження минув. Надішліть закупівлю ще раз.',
            ordered: placed && `Замовлено: ${who(placed.by, placed.at)}${placed.externalRef ? ', № ' + placed.externalRef : ''}.`,
            partial: placed && `Замовлено: ${who(placed.by, placed.at)}${placed.externalRef ? ', № ' + placed.externalRef : ''}. Отримано ще не все.`,
            delivered: 'Усе отримано.', cancelled: 'Закупівлю скасовано.'
        }[item.state] || '';
    }

    function summaryHtml(item, can) {
        const { esc, money, amount, dayText } = page();
        const { need, offer, supplier } = item;
        const sums = can.canSeePrices && item.price;
        const source = offer && (offer.sourceUrl ? `<a href="${esc(offer.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(offer.sourceLabel)}</a>` : esc(offer.sourceLabel))
            + esc([offer.sourceNote && ': ' + offer.sourceNote, ', перевірено ' + dayText(offer.checkedOn)].filter(Boolean).join(''));
        const facts = need && [need.neededOn && 'потрібно до ' + dayText(need.neededOn), can.canSeePrices && (need.budgetAmount ? 'бюджет ' + money(need.budgetAmount) : 'бюджет не вказано')].filter(Boolean).join(', ');
        return `<p class="po-state po-state--${esc(item.state)}" role="status" tabindex="-1">${esc(stateText(item))}</p>
            ${sums ? `<p class="need-total">${esc(money(item.price.total))}<span class="sup-sub">${esc(priceParts(item.price))}</span></p>` : ''}
            ${item.problems.length ? `<ul class="need-reasons">${item.problems.map(problem => `<li class="${problem.hard ? 'is-hard' : ''}">${esc(problem.text)}</li>`).join('')}</ul>` : ''}
            ${sums ? item.dearer.map(row => `<p class="need-warn">${esc(`${row.name}: погодили ${money(row.unitPrice)}, а ${amount(row.quantity, row.unit)} прийняли по ${money(row.finalPrice)}.`)}</p>`).join('') : ''}
            <dl class="sup-lines">${line('Постачальник', supplier && `<button type="button" class="sup-link" data-order-supplier="${Number(supplier.id)}">${esc(supplier.name)}</button>`)}
                ${line('Для чого', need && `<button type="button" class="sup-link" data-order-need="${Number(need.id)}">${esc(need.title)}</button><span class="sup-sub"> ${esc(facts)}</span>`)}
                ${line('Звідки ціна', sums && source)}${line('Куди привезти', esc(item.place))}${line('Коли привезуть', item.expectedOn && item.state !== 'delivered' && esc(dayText(item.expectedOn)))}${line('Уже прийнято', sums && Number(item.price.received) && `на ${esc(money(item.price.received))}`)}${line('Чому саме так', esc(item.reason))}</dl>`;
    }

    // ---------- Lines ----------

    /** A price for an input: «24,5», at most two digits after the comma, because a receipt keeps kopecks. Half a kopeck goes up, as on the server. */
    const typed = value => String(Math.round(Math.round(Number(value) * 10000) / 100) / 100).replace('.', ',');
    /** The price on the invoice is twice the approved one, or half of it: more often a slip than the truth, and a receipt cannot be taken back. */
    function priceQuestion(lineId, text) {
        const { money } = page();
        const row = order?.lines.find(item => String(item.id) === String(lineId));
        const [agreed, paid] = [typed(row?.unitPrice || 0), text].map(price => Number(price.replace(',', '.')));
        if (!agreed || !/^\d+([.,]\d{1,2})?$/.test(text) || (paid < agreed * 2 && paid * 2 > agreed)) return null;
        return `Точно? «${row.name}»: погодили по ${money(agreed)}, а в накладній ${money(paid)}. Після приймання цю ціну в закупівлі вже не виправити.`;
    }
    const number = (id, label, value, max) => `<label class="sup-field" for="${id}"><span>${page().esc(label)}</span><input type="text" inputmode="numeric" id="${id}" value="${page().esc(value)}" maxlength="${max}" autocomplete="off"></label>`;

    /** Goes to the shelf: a line made from an offer or tied to a stock item. A line typed by hand first needs one. */
    const isStock = row => Boolean(row.stockItemId || row.offerId || row.received);
    const isComing = (item, can) => COMING.includes(item.state) && can.canSeePrices && !item.service;
    const mayTake = (row, item, can) => isComing(item, can) && isStock(row) && row.quantity > row.received;

    function lineHtml(row, item, can) {
        const { esc, amount, money } = page();
        const left = row.quantity - row.received;
        const known = isStock(row);
        const coming = isComing(item, can);
        const about = [
            amount(row.quantity, row.unit) + (can.canSeePrices && Number(row.unitPrice) ? ` × ${money(row.unitPrice)} = ${money(row.amount)}` : ''), row.supplierName,
            isOpen(item.state) || item.service ? '' : known ? `отримано ${row.received} з ${row.quantity}` : row.isPurchased ? 'куплено' : ''
        ].filter(Boolean).join(' · ');
        const change = isOpen(item.state) && can.canSeePrices;
        return `<li class="po-line" data-line="${row.id}"><div><b>${esc(row.name)}</b><span class="sup-sub">${esc(about)}</span></div>
            ${change ? `<div class="sup-actions">${button('Змінити', 'data-line-edit')}${row.offerId ? '' : button('Прибрати', 'data-line-remove')}</div>
                <form class="po-form" data-line-form hidden>${number(`po-quantity-${row.id}`, 'Скільки', row.quantity, 10)}${row.offerId ? '' : number(`po-price-${row.id}`, 'Ціна, ₴ (цілі гривні)', Math.round(Number(row.unitPrice)), 10)}
                    <button type="submit" class="btn-page-primary">Зберегти</button>${['waiting', 'approved'].includes(item.state) ? '<p class="sup-sub">Після зміни погодження доведеться просити ще раз.</p>' : ''}</form>` : ''}
            ${mayTake(row, item, can) ? `<form class="po-form" data-line-receive>${number(`proc-receive-${row.id}`, 'Скільки приїхало', left, 10)}${number(`proc-final-${row.id}`, 'Ціна за накладною, ₴', typed(row.unitPrice), 13)}
                <button type="submit" class="btn-page-primary">Прийняти на склад</button>${row.received ? button('Решти не буде', 'data-line-rest') : ''}</form>` : ''}
            ${coming && !known && !row.isPurchased ? `<div class="sup-actions">${button('Обрати товар на складі', 'data-line-stock')}${button('Куплено, на склад не ставимо', 'data-line-bought')}</div>` : ''}</li>`;
    }

    const linesHtml = (item, can) => (item.lines.length ? `${item.lines.some(row => mayTake(row, item, can)) ? '<p class="sup-sub">Впишіть ціну з накладної: CRM запише її як нову ціну постачальника.</p>' : ''}<ul class="po-lines">${item.lines.map(row => lineHtml(row, item, can)).join('')}</ul>${isOpen(item.state) ? button('+ Ще позиція', 'data-line-add') : ''}` : '<p class="sup-empty">Позицій ще немає. Додайте, що саме купуємо.</p>');

    // ---------- The next step ----------

    const area = (id, label, value = '') => `<label class="sup-field" for="${id}"><span>${page().esc(label)}</span><textarea id="${id}" rows="2" maxlength="500">${page().esc(value)}</textarea></label>`;

    function stepHtml(item, can) {
        const { esc, money, kyivToday } = page();
        const hard = item.problems.some(problem => problem.hard);
        const again = item.need?.status === 'open' ? button('Порівняти пропозиції', `data-order-need="${Number(item.need.id)}"`) : '';
        const fix = `<p class="sup-empty">Далі не можна, доки не виправлено те, що позначено червоним.</p>${again ? `<div class="sup-actions">${again}</div>` : ''}`;
        const yes = `Погодити ${can.canSeePrices ? money(item.price.total) : ''}`;
        if (['draft', 'changed', 'expired', 'rejected'].includes(item.state)) {
            if (!can.canSeePrices) return '<p class="sup-empty">Надіслати на погодження може той, кому відкрито ціни закупівель.</p>';
            if (hard) return fix;
            const explain = item.problems.length || item.reason || item.state === 'rejected';
            return `<form data-step="${can.canApprove ? 'approve' : 'request'}">${explain ? area('po-reason', 'Пояснення для того, хто погоджує', item.reason || '') : ''}
                <div class="sup-actions"><button type="submit" class="btn-page-primary">${esc(can.canApprove ? yes : 'Надіслати на погодження')}</button>${can.canApprove ? button('Надіслати на погодження', 'data-step="request"') : ''}</div></form>`;
        }
        if (item.state === 'waiting' && can.canApprove) {
            return `<form data-step="approve"><div class="sup-actions">${hard ? '' : `<button type="submit" class="btn-page-primary">${esc(yes)}</button>`}${button('Відхилити', 'data-refuse')}</div></form>
                <form data-step="reject" hidden>${area('po-comment', 'Чому відхиляєте')}
                <div class="sup-actions"><button type="submit" class="btn-page-primary">Відхилити закупівлю</button>${button('Назад', 'data-refuse')}</div></form>`;
        }
        if (item.state === 'approved') {
            if (!can.canSeePrices) return '<p class="sup-empty">Позначити як замовлене може той, кому відкрито ціни закупівель.</p>';
            if (hard) return fix;
            return `<p class="sup-empty">CRM нічого не надсилає постачальнику й не платить. Замовте самі, а потім позначте це тут.</p>
                <form data-step="place"><div class="po-form">${number('po-number', 'Номер замовлення (якщо є)', '', 120).replace('inputmode="numeric" ', '')}
                    <label class="sup-field" for="po-promised"><span>Коли привезуть</span><input type="date" id="po-promised" min="${kyivToday()}" value="${esc(item.expectedOn >= kyivToday() ? item.expectedOn : '')}"></label></div>
                <div class="sup-actions"><button type="submit" class="btn-page-primary">Позначити як замовлене</button>${item.supplier ? button('Написати постачальнику', 'data-order-write') : ''}</div></form>`;
        }
        return '';
    }

    // ---------- Showing ----------

    function render() {
        const coming = COMING.includes(order.state);
        const label = el('procDetailMeta').querySelector('.proc-status-badge');
        if (label) {
            label.className = 'proc-status-badge proc-status-' + (TONES[order.state] || 'draft');
            label.textContent = order.stateLabel;
        }
        el('procOrder').innerHTML = summaryHtml(order, rights);
        el('procDetailItems').innerHTML = `<div class="sup page-std">${linesHtml(order, rights)}</div>`;
        el('procOrderStep').innerHTML = '<div class="sup-error" id="procOrderError" role="alert" tabindex="-1" hidden></div>' + stepHtml(order, rights) + root.ProcurementNeeds.historyHtml(order);
        el('procAddItem').hidden = !isOpen(order.state) || order.lines.length > 0;
        // One line that is still on its way has its own button.
        const [first, second] = order.lines;
        const alone = first && !second && isStock(first) && !order.service;
        el('procCompleteBtn').style.display = coming && rights.canSeePrices && !alone ? '' : 'none';
        el('procCompleteBtn').textContent = order.service ? 'Роботу виконано' : 'Отримати все, що лишилось';
        el('procCancelBtn').hidden = !isOpen(order.state) && !coming;
    }

    /** What the person has typed stays when the window is drawn again, a count to receive only while the lines are the same. */
    function take(data) {
        const lines = JSON.stringify(order?.lines);
        const typedBefore = Array.from(el('procDetailModal').querySelectorAll('#procOrderStep :is(input, textarea), [data-line-receive] input'), input => [input.id, input.value]);
        order = data.order;
        rights = data.rights || {};
        render();
        for (const [id, text] of typedBefore) if (el(id) && (!id.startsWith('proc-') || lines === JSON.stringify(order.lines))) el(id).value = text;
    }

    /** Called when the window of a purchase opens or is read again. A purchase made by the old rules has no block of its own here. */
    async function show(detail) {
        const mine = ++asked;
        const own = detail.requiresApproval === true;
        for (const id of ['procOrder', 'procOrderStep']) el(id).hidden = !own;
        if (!own) {
            order = shownId = null;
            const closed = CLOSED[detail.status];
            el('procOrder').hidden = !closed;
            el('procOrder').innerHTML = closed ? `<p class="po-state po-state--${page().esc(detail.status)}" role="status">${closed}</p>` : '';
            el('procAddItem').hidden = Boolean(closed);
            el('procCancelBtn').hidden = true;
            el('procCompleteBtn').textContent = 'Закупити все';
            return;
        }
        el('procCompleteBtn').style.display = 'none';
        if (shownId !== detail.id) {
            shownId = detail.id;
            order = null;
            el('procOrder').innerHTML = '<p class="sup-empty" role="status">Завантажуємо…</p>';
            el('procDetailItems').innerHTML = el('procOrderStep').innerHTML = '';
            el('procAddItem').hidden = el('procCancelBtn').hidden = true;
        }
        await reload(mine);
    }

    async function reload(mine = ++asked) {
        const id = shownId;
        const answer = await page().request('/procurement/orders/' + id);
        if (mine !== asked || shownId !== id) return;
        if (answer.ok) take(answer.data);
        else if (order) say(page().failureText(answer, 'Закупівля не оновилась.'));
        else el('procOrder').innerHTML = `<p role="alert">${page().esc(page().failureText(answer, 'Закупівля не завантажилась.'))}</p>${button('Спробувати ще раз', 'data-order-retry')}`;
    }

    function hide() {
        asked++;
        order = shownId = null;
    }

    function say(text) {
        const box = el('procOrderError');
        if (!box) { root.showNotification(text, 'error'); return; }
        box.textContent = text;
        box.hidden = false;
        box.focus();
    }

    function goTo(id) {
        const hash = '#procurement/' + id;
        if (root.location.hash !== hash) root.location.hash = hash;
        else void root.openProcDetail(id);
    }

    function refreshLists() {
        void root.loadProcLists?.();
        void root.ProcurementNeeds.load();
    }

    // ---------- Acting ----------

    /** One action at a time. A refusal because something has changed shows the purchase as it is now, and what the person typed stays. */
    async function send(work, { done, failed }) {
        if (busy || !order) return;
        const id = shownId;
        const controls = Array.from(el('procDetailModal').querySelectorAll('.sup button, #procCancelBtn, #procCompleteBtn')).filter(item => !item.disabled);
        busy = true;
        for (const item of controls) item.disabled = true;
        const answer = await work();
        busy = false;
        for (const item of controls) item.disabled = false;
        if (answer.ok) {
            root.showNotification(done, 'success');
            refreshLists();
            if (shownId !== id) return;
            if (answer.data.order) { take(answer.data); root.document.querySelector('#procOrder .po-state')?.focus(); }
            // The lines of the window behind (receipt, adding) are read again too.
            await root.openProcDetail(id);
            return;
        }
        if (shownId !== id) return;
        if (answer.status === 409) await reload();
        say(answer.status === 0 ? 'Відповіді від сервера немає. Натисніть ще раз: двічі це не спрацює.' : page().failureText(answer, failed));
        const field = { reason: 'po-reason', comment: 'po-comment', externalRef: 'po-number', promisedOn: 'po-promised' }[answer.data.field];
        if (field && el(field)) { el(field).setAttribute('aria-invalid', 'true'); el(field).focus(); }
    }

    const post = (path, body) => page().request(`/procurement/orders/${shownId}/${path}`, { method: 'POST', body: { factsHash: order.factsHash, ...body } });
    const value = id => el(id)?.value.trim();

    function step(name) {
        if (name === 'reject' && !value('po-comment')) { say('Напишіть, чому відхиляєте.'); el('po-comment').focus(); return; }
        const direct = {
            request: () => post('request', { reason: value('po-reason') }),
            approve: () => post('decision', { decision: 'approve' }),
            reject: () => post('decision', { decision: 'reject', comment: value('po-comment') }),
            place: () => post('place', { externalRef: value('po-number'), promisedOn: value('po-promised') })
        };
        void send(async () => {
            if (name !== 'approve' || order.state === 'waiting') return direct[name]();
            // The owner decides about a purchase of their own at once: the request is still written down before the decision.
            const requested = await direct.request();
            return requested.ok ? post('decision', { decision: 'approve', factsHash: requested.data.order.factsHash }) : requested;
        }, STEPS[name]);
    }

    const saveLine = (id, body) => page().request(`/procurement/${shownId}/items/${id}`, { method: 'PUT', body });

    function editLine(row) {
        const quantity = value(`po-quantity-${row.id}`);
        const price = value(`po-price-${row.id}`);
        if (!/^[1-9]\d{0,8}$/.test(quantity)) { say('Скільки: вкажіть ціле число від 1.'); el(`po-quantity-${row.id}`).focus(); return; }
        if (price !== undefined && !/^\d{1,9}$/.test(price)) { say('Ціна: вкажіть цілі гривні, без копійок. Точну ціну з копійками записують у картці постачальника.'); el(`po-price-${row.id}`).focus(); return; }
        void send(() => saveLine(row.id, { quantity: Number(quantity), ...(price === undefined ? {} : { estimatedPrice: Number(price) }) }), { done: 'Позицію змінено', failed: 'Позицію не змінено.' });
    }

    async function giveUpRest(row) {
        const { amount } = page();
        if (!await root.confirmModal(`Більше не чекаємо ${amount(row.quantity - row.received, row.unit)}? У закупівлі лишиться те, що вже отримали.`, { okText: 'Не чекаємо' })) return;
        void send(() => saveLine(row.id, { quantity: row.received }), { done: 'Решту більше не чекаємо', failed: 'Закупівлю не змінено.' });
    }

    async function cancel() {
        if (!order) return;
        const placed = COMING.includes(order.state);
        const text = placed ? 'Скасувати закупівлю? CRM не повідомляє постачальника: спершу скасуйте замовлення в нього. Уже отримане лишиться на складі.' : 'Скасувати закупівлю? Потреба лишиться відкритою, можна буде обрати іншу пропозицію.';
        if (!await root.confirmModal(text, { okText: 'Скасувати закупівлю', cancelText: 'Залишити' })) return;
        void send(() => page().request('/procurement/' + shownId, { method: 'DELETE' }), { done: 'Закупівлю скасовано', failed: 'Закупівлю не скасовано.' });
    }

    /** The words of the question before «Отримати все» or «Роботу виконано»; null for a purchase made by the old rules. */
    function completeQuestion() {
        if (!order) return null;
        return order.service ? { text: 'Роботу виконано повністю?', okText: 'Так, виконано', done: 'Роботу прийнято' }
            : { text: 'Прийняти на склад усе, що лишилось, за погодженою ціною? Якщо приїхала лише частина або в накладній інша ціна, впишіть це біля позиції.', okText: 'Прийняти все', done: 'Усе отримано' };
    }

    function onClick(event) {
        const target = event.target.closest('button');
        if (!target) return;
        const row = order?.lines.find(item => String(item.id) === target.closest('[data-line]')?.dataset.line);
        if (target.matches('[data-order-retry]')) void reload();
        else if (target.matches('[data-order-supplier]')) { root.closeProcDetail(); page().goTo(Number(target.dataset.orderSupplier)); }
        else if (target.matches('[data-order-need]')) { root.closeProcDetail(); root.ProcurementNeeds.goTo(Number(target.dataset.orderNeed)); }
        else if (target.matches('[data-order-write]')) void root.openContractorOrderContext(order.supplier.id, { procurementItemId: order.lines[0]?.id });
        else if (target.matches('button[data-step]')) step(target.dataset.step);
        else if (target.matches('[data-refuse]')) {
            for (const form of el('procOrderStep').querySelectorAll('form')) form.hidden = !form.hidden;
            (el('po-comment').closest('form').hidden ? el('procOrderStep').querySelector('form [data-refuse]') : el('po-comment')).focus();
        }
        else if (target.matches('#procCancelBtn')) void cancel();
        else if (target.matches('[data-line-add]')) { target.hidden = true; el('procAddItem').hidden = false; el('pd-item-name').focus(); }
        else if (!row) return;
        else if (target.matches('[data-line-edit]')) {
            const form = target.closest('[data-line]').querySelector('[data-line-form]');
            form.hidden = !form.hidden;
            if (!form.hidden) form.querySelector('input').select();
        } else if (target.matches('[data-line-remove]')) void send(() => page().request(`/procurement/${shownId}/items/${row.id}`, { method: 'DELETE' }), { done: 'Позицію прибрано', failed: 'Позицію не прибрано.' });
        else if (target.matches('[data-line-rest]')) void giveUpRest(row);
        else if (target.matches('[data-line-stock]')) void root.chooseProcStock(row.id, target);
        else if (target.matches('[data-line-bought]')) void send(() => saveLine(row.id, { isPurchased: true }), { done: 'Позначено як куплене', failed: 'Позицію не змінено.' });
    }

    function onSubmit(event) {
        event.preventDefault();
        const form = event.target;
        const row = order?.lines.find(item => String(item.id) === form.closest('[data-line]')?.dataset.line);
        if (form.matches('[data-line-form]')) editLine(row);
        else if (form.matches('[data-line-receive]')) void root.receiveProcItem(row.id);
        else if (form.dataset.step) step(form.dataset.step);
    }

    function bind() {
        if (!el('procOrder')) return;
        el('procDetailModal').addEventListener('click', onClick);
        el('procDetailModal').addEventListener('submit', onSubmit);
        el('procNotice').addEventListener('click', async event => {
            const target = event.target.closest('[data-show-waiting]');
            if (!target) return;
            if (target.dataset.showWaiting) { goTo(Number(target.dataset.showWaiting)); return; }
            el('procStatusFilter').value = 'waiting';
            await root.loadProcLists();
            el('procStatusFilter').scrollIntoView({ block: 'start' });
        });
    }

    if (root.document) {
        if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', bind);
        else bind();
    }

    return { badge, completeQuestion, eventText, goTo, hide, linesHtml, noticeHtml, onNeedClick, priceQuestion, say, show, stepHtml, summaryHtml, typed, variantActions };
}));
