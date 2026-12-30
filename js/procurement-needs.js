/*
 * Needs on the tab «Закупівлі»: what has to be bought, what the warehouse already knows about it, and from whom it is better.
 * The server counts every sum and gives every reason (routes/procurement-needs.js). Spec: docs/specs/suppliers.md
 */
(function (root, factory) {
    'use strict';
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ProcurementNeeds = api;
}(typeof self !== 'undefined' ? self : this, function (root) {
    'use strict';

    const SURFACE = 'contractors_procurement';
    const EVENTS = {
        'need.opened': 'Створено потребу', 'need.joined': 'Додано повідомлення про цю саму нестачу', 'need.edited': 'Змінено потребу',
        'need.closed': 'Закрито: виконано', 'need.cancelled': 'Закрито без закупівлі'
    };
    const INPUTS = {
        title: 'nf-title', category: 'nf-category', unit: 'nf-unit', quantity: 'nf-quantity', neededOn: 'nf-day', budgetAmount: 'nf-budget',
        reportedQuantity: 'nf-reported', requirements: 'nf-requirements', note: 'nf-note'
    };
    let needs = [];
    let rights = {};
    let categories = {};
    let need = null;
    let openId = null;
    let comparison = null;
    let priority = 'price';
    let said = '';
    let picker = null;
    let form = { need: null, source: null, initial: '' };
    let saving = false;
    let listRequest = 0;
    let viewRequest = 0;
    let askedContext = null;

    const el = id => root.document.getElementById(id);
    const page = () => root.Suppliers;
    const context = () => root.getLegacyBusinessSurfaceContextKey?.(SURFACE);
    const available = () => (root.getLegacyBusinessSurfaceAvailability ? root.getLegacyBusinessSurfaceAvailability(SURFACE).available : true);
    const errorHtml = (answer, what, again) => `<p role="alert">${page().esc(page().failureText(answer, what))}</p><button type="button" class="btn-page-secondary" ${again}>Спробувати ще раз</button>`;

    // ---------- The list ----------

    function rowHtml(item) {
        const { esc, amount, dayText } = page();
        const facts = [
            'потрібно ' + amount(item.quantity, item.unit), item.neededOn && 'до ' + dayText(item.neededOn), item.locationName,
            item.reportedQuantity !== null && item.reportedQuantity !== undefined && 'лишилось ' + amount(item.reportedQuantity, item.unit)
        ].filter(Boolean).join(' · ');
        return `<li><button type="button" class="sup-row need-row" data-need="${item.id}">
            <span class="sup-row-main"><span class="sup-name">${esc(item.title)}</span><span class="sup-sub">${esc(facts)}</span></span>
            <span class="sup-row-state">${item.isUrgent ? '<span class="sup-chip sup-chip--suspended">Терміново</span>' : ''}
                ${item.purchase ? `<span class="sup-chip">${esc(item.purchase.stateLabel)}</span>` : '<span class="sup-chip sup-chip--candidate">Обрати постачальника</span>'}</span></button></li>`;
    }

    function renderList(message = '') {
        el('needList').innerHTML = needs.map(rowHtml).join('');
        el('needCount').textContent = needs.length ? String(needs.length) : '';
        const empty = el('needEmpty');
        empty.innerHTML = message || (needs.length ? '' : '<p>Відкритих потреб немає.</p>');
        empty.hidden = !empty.innerHTML;
    }

    async function load() {
        if (!el('needsBlock')) return;
        const mine = ++listRequest;
        askedContext = context();
        el('needsBlock').hidden = !available();
        if (!available()) { needs = []; renderList(); return; }
        if (!needs.length) renderList('<p role="status">Завантажуємо потреби…</p>');
        const answer = await page().request('/procurement/needs');
        if (mine !== listRequest || answer.context !== (context() || '')) return;
        if (!answer.ok) {
            if (needs.length) root.showNotification(page().failureText(answer, 'Потреби не оновились.'), 'error');
            else renderList(errorHtml(answer, 'Потреби не завантажились.', 'data-needs-retry'));
            return;
        }
        needs = answer.data.needs || [];
        rights = answer.data.rights || {};
        categories = answer.data.categories || {};
        renderList();
    }

    // ---------- One need ----------

    const line = (label, html) => (html ? `<div class="sup-line"><dt>${page().esc(label)}</dt><dd>${html}</dd></div>` : '');

    function purchaseLines(lines) {
        const { esc, dayText } = page();
        return '<ul class="sup-people">' + lines.map(item => `<li><button type="button" class="sup-link" data-purchase="${item.listId}">${esc(item.title)}</button>
            <span class="sup-sub">${esc([item.supplier, item.plannedOn ? (item.overdue ? 'мало приїхати ' : 'на ') + dayText(item.plannedOn) : 'без дати', item.received ? `отримано ${item.received} з ${item.ordered}` : ''].filter(Boolean).join(' · '))}</span></li>`
        ).join('') + '</ul>';
    }

    /** What the warehouse and the open orders say: every number with where it comes from, and what has to be checked first. */
    function factsHtml(item) {
        const { esc, amount, dayText } = page();
        const { stock } = item;
        if (!stock) return item.kind === 'service' ? '' : '<p class="sup-empty">Цієї речі немає на обліку складу, тож залишку й відкритих закупівель CRM не знає.</p>';
        const unit = stock.item.unit;
        const mismatch = item.reportedQuantity !== null && item.reportedQuantity !== stock.onShelf;
        const early = stock.orders.filter(order => order.inTime);
        const late = stock.orders.filter(order => order.overdue);
        const other = stock.orders.filter(order => !order.inTime && !order.overdue);
        const enough = stock.onShelf + stock.incoming >= stock.item.minQuantity;
        const warnings = [
            mismatch && `Порахували ${amount(item.reportedQuantity, unit)}, а за обліком ${amount(stock.onShelf, unit)}. Перерахуйте товар і виправте облік, перш ніж замовляти.`,
            stock.drafts.length && 'Закупівлю цього товару вже почали готувати. Перевірте чернетку, щоб не замовити двічі.',
            early.length && `Уже замовлено й приїде вчасно: ${amount(stock.incoming, unit)}.`,
            late.length && 'Замовлення прострочене: ' + late.map(order => `«${order.title}» мало приїхати ${dayText(order.plannedOn)}`).join(', ') + '. У розрахунок воно не входить: уточніть у постачальника.',
            other.length && 'Є замовлення, які не встигають або не мають дати. У розрахунок вони не входять: уточніть строк.',
            enough && 'Запасу вистачає: на складі й у дорозі не менше за мінімум.'
        ].filter(Boolean);
        return `<dl class="sup-lines">${line('На складі', esc(amount(stock.onShelf, unit)) + `<span class="sup-sub"> за обліком, змінено ${esc(dayText(stock.stockAt))}</span>`)}
            ${line('Порахували', item.reportedQuantity === null ? '' : esc(amount(item.reportedQuantity, unit)))}
            ${line('Мінімум', esc(amount(stock.item.minQuantity, unit)))}
            ${line('Їде до нас', stock.incoming ? esc(amount(stock.incoming, unit)) : 'нічого з датою')}
            ${line('Видано за 7 днів', stock.weeklyUse ? esc(amount(stock.weeklyUse, unit)) : 'не записано')}
            ${line('Бракує', `<b>${esc(amount(stock.suggested, unit))}</b><span class="sup-sub"> (мінімум − склад − те, що їде)</span>`)}</dl>
            ${warnings.map(text => `<p class="need-warn">${esc(text)}</p>`).join('')}
            ${stock.orders.length ? '<h5>Замовлено</h5>' + purchaseLines(stock.orders) : ''}${stock.drafts.length ? '<h5>Чернетки</h5>' + purchaseLines(stock.drafts) : ''}`;
    }

    function variantHtml(item, asked, best) {
        const { esc, amount, money, dayText, plural } = page();
        const { unitOf, packing } = root.SupplierOffers;
        const parts = item.price && [
            `${item.orderQuantity} × ${money(item.unitPrice)} = ${money(item.price.goods)}`, Number(item.price.delivery) ? 'доставка ' + money(item.price.delivery) : 'доставка безкоштовна',
            Number(item.price.commission) && 'комісія ' + money(item.price.commission), Number(item.price.tax) && 'податок ' + money(item.price.tax), Number(item.price.extra) && 'інше ' + money(item.price.extra)
        ].filter(Boolean).join(', ');
        const source = item.sourceUrl ? `<a href="${esc(item.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(item.sourceLabel)}</a>` : esc(item.sourceLabel);
        return `<li class="need-offer${best ? ' is-best' : ''}" data-variant="${item.offerId}">
            <header><button type="button" class="sup-link" data-supplier-open="${item.contractorId}">${esc(item.name)}</button>${best ? '<span class="sup-chip sup-chip--verified">Радимо</span>' : ''}</header>
            <p class="need-total">${item.price ? esc(money(item.price.total)) : esc(money(item.unitPrice, item.currency)) + ` <span class="sup-unit">за ${esc(unitOf(item.unit))}</span>`}
                ${item.price ? `<span class="sup-sub">${esc(amount(item.orderQuantity, item.unit))}${item.surplus ? `, на ${item.surplus} більше, ніж треба` : ''}</span>` : ''}</p>
            ${Number(item.priceMoreThanBest) ? `<p class="sup-sub">на ${esc(money(item.priceMoreThanBest))} дорожче</p>` : ''}
            ${item.reasons.length ? `<ul class="need-reasons">${item.reasons.map(reason => `<li class="${reason.hard ? 'is-hard' : ''}">${esc(reason.text)}</li>`).join('')}</ul>` : ''}
            <dl class="sup-lines">${line('Рахунок', parts && esc(parts))}
                ${line('Коли буде', item.arrivesOn ? esc(`${dayText(item.arrivesOn)}, ${item.leadDays ? 'за ' + plural(item.leadDays, 'день', 'дні', 'днів') : 'сьогодні'}`) : 'невідомо')}
                ${line('Продають', esc([packing(item), item.availableQuantity === null ? 'наявність невідома' : 'є ' + amount(item.availableQuantity, item.unit)].filter(Boolean).join(', ')))}
                ${line('Якість', esc([item.rating ? 'оцінка ' + String(item.rating).replace('.', ',') : 'немає оцінок', item.termsNote].filter(Boolean).join(', ')))}
                ${line('Ціна', source + esc((item.sourceNote ? ': ' + item.sourceNote : '') + ', перевірено ' + dayText(item.checkedOn)))}
                ${asked.title === item.title ? '' : line('Товар у постачальника', esc(item.title))}</dl>${root.ProcurementOrders.variantActions(item, asked, best)}</li>`;
    }

    function withoutPriceHtml(list, asked) {
        const { esc, money, dayText } = page();
        return !list.length ? '' : `<h5>Немає чинної ціни</h5><ul class="sup-people">${list.map(item => `<li><button type="button" class="sup-link" data-supplier-open="${item.contractorId}">${esc(item.name)}</button>
            <span class="sup-sub">${esc([item.soldBefore ? item.lastPrice === null ? 'уже продавав' : `колись ${money(item.lastPrice)}, ${dayText(item.lastPriceOn)}` : asked.kind === 'service' ? 'надає послуги цієї категорії' : 'продає товари цієї категорії',
            item.status === 'verified' ? 'перевірений' : 'не перевірено'].join(' · '))}. Запитайте ціну й запишіть її в картку.</span></li>`).join('')}</ul>`;
    }

    function compareHtml(result, asked) {
        const top = result.variants.slice(0, 3);
        const more = [...result.variants.slice(3), ...result.rest];
        const nobody = !top.length && !more.length && !result.withoutPrice.length;
        return `<div class="need-priority" role="group" aria-label="Що важливіше">${[['price', 'Дешевше'], ['speed', 'Швидше']].map(([key, label]) =>
            `<button type="button" class="wh-toggle${result.priority === key ? ' active' : ''}" data-priority="${key}" aria-pressed="${result.priority === key}">${label}</button>`).join('')}</div>
            ${top.length ? `<ul class="need-offers">${top.map((item, index) => variantHtml(item, asked, index === 0)).join('')}</ul>`
        : nobody ? '<p class="sup-empty">Постачальника ще немає. Додайте картку, запишіть ціну з джерелом і попросіть перевірити.</p><button type="button" class="btn-page-secondary" data-supplier-new>+ Постачальник</button>'
            : '<p class="need-warn">Жодна пропозиція не підходить повністю. Нижче видно, чого бракує кожній.</p>'}
            ${more.length ? `<details class="need-rest"${top.length ? '' : ' open'}><summary>Інші пропозиції: ${more.length}</summary><ul class="need-offers">${more.map(item => variantHtml(item, asked, false)).join('')}</ul></details>` : ''}
            ${withoutPriceHtml(result.withoutPrice, asked)}`;
    }

    function sourcesHtml(item) {
        const { esc, amount, dayText } = page();
        return '<ul class="sup-people">' + item.sources.map(source => {
            const said = source.message;
            const about = source.kind === 'chat' ? said ? `<q>${esc(said.text)}</q>` : 'Повідомлення в чаті, якого вам не видно або вже немає' : source.kind === 'low_stock' ? 'Нестача на складі' : source.kind === 'agent' ? 'Записав агент' : 'Записано вручну';
            return `<li>${about}<span class="sup-sub">${esc([said?.author ? `${said.author}, чат «${said.channelName}»` : source.by, dayText(said?.at || source.at),
                source.reportedQuantity !== null && 'лишилось ' + amount(source.reportedQuantity, item.unit), source.note].filter(Boolean).join(' · '))}</span></li>`;
        }).join('') + '</ul>';
    }

    const historyHtml = item => (item.history.length ? `<details class="sup-history"><summary>Історія</summary><ul class="sup-people">${item.history.map(event =>
        `<li>${page().esc(EVENTS[event.event] || root.ProcurementOrders.eventText(event) || event.event)}${event.details.reason ? `<span class="sup-sub">${page().esc(event.details.reason)}</span>` : ''}
        <span class="sup-sub">${page().esc([event.actor, page().dayText(event.at)].filter(Boolean).join(', '))}</span></li>`).join('')}</ul></details>` : '');

    /** An agent was looking for a supplier: its task and what it did stay one press away. */
    const workHtml = item => (!item.taskId && !item.delegationId ? '' : `<p>${[item.taskId && `<a class="sup-link" href="${page().esc(root.TaskLinks.taskUrl(item.taskId, { businessContext: 'event_genix' }))}">Задача</a>`,
        item.delegationId && `<a class="sup-link" href="/agents?work=${item.delegationId}">Робота агента</a>`].filter(Boolean).join(' · ')}</p>`);

    function viewHtml(item, can) {
        const { esc, amount, money, dayText } = page();
        const open = item.status === 'open';
        return `<div class="sup-chips">${item.isUrgent ? '<span class="sup-chip sup-chip--suspended">Терміново</span>' : ''}
                ${open ? '' : `<span class="sup-chip">${item.status === 'closed' ? 'Виконано' : 'Закрито без закупівлі'}</span>`}
                <span class="sup-sub">${esc([item.categoryLabel, item.locationName].filter(Boolean).join(' · '))}</span></div>
            ${item.closeReason ? `<p class="sup-quote">${esc(item.closeReason)}</p>` : ''}
            <div class="need-top"><section class="need-part"><h4>Що потрібно</h4><dl class="sup-lines">${line('Кількість', `<b>${esc(amount(item.quantity, item.unit))}</b>`)}${line('До якого дня', item.neededOn ? esc(dayText(item.neededOn)) : 'не вказано')}
                ${can.canSeePrices ? line('Бюджет', item.budgetAmount ? esc(money(item.budgetAmount)) : 'не вказано') : ''}${line('Вимоги', esc(item.requirements))}${line('Веде', esc(item.owner?.name || 'не призначено'))}</dl>
                ${workHtml(item)}
                ${open ? '<div class="sup-actions"><button type="button" class="btn-page-secondary" data-need-edit>Змінити</button><button type="button" class="btn-page-secondary" data-need-agent hidden>Доручити агенту</button><button type="button" class="btn-page-secondary" data-need-close>Закрити потребу</button></div>' : ''}
                <form id="needCloseForm" hidden><label class="sup-field" for="needCloseReason"><span>Чому закриваємо без закупівлі</span><input type="text" id="needCloseReason" maxlength="500" placeholder="наприклад: знайшли запас"></label>
                    <div id="needCloseError" class="sup-error" role="alert" hidden></div>
                    <div class="sup-actions"><button type="submit" class="btn-page-primary">Закрити потребу</button><button type="button" class="btn-page-secondary" data-close-cancel>Скасувати</button></div></form></section>
            <section class="need-part"><h4>Що відомо CRM</h4>${factsHtml(item) || '<p class="sup-empty">Це послуга, залишку на складі в неї немає.</p>'}</section></div>
            ${item.purchase ? `<section class="need-part"><h4>Замовлення</h4><p><button type="button" class="sup-link" data-purchase="${item.purchase.id}">${esc(item.purchase.title)}</button> <span class="sup-sub">${esc(item.purchase.stateLabel)}</span></p></section>` : ''}
            ${open ? `<section class="need-part"><h4>У кого замовити</h4><div id="needCompare">${can.canSeePrices ? '<p class="sup-empty" role="status">Рахуємо пропозиції…</p>'
        : '<p class="sup-empty">Порівняння цін бачать ті, кому відкрито суми: керівник, менеджер або бухгалтер.</p>'}</div></section>` : ''}
            <section class="need-part"><h4>Звідки потреба</h4>${sourcesHtml(item)}</section>${historyHtml(item)}`;
    }

    function renderView() {
        el('needTitle').textContent = need.title;
        el('needBody').innerHTML = (said ? `<p class="need-warn" role="alert">${page().esc(said)}</p>` : '') + viewHtml(need, rights);
        said = '';
        void offerAgent();
        if (need.status === 'open' && rights.canSeePrices) {
            if (comparison) el('needCompare').innerHTML = compareHtml(comparison, need);
            else void compare();
        }
    }

    /** «Доручити агенту»: only where agents are switched on and this person may give them work. */
    async function offerAgent() {
        const button = el('needBody').querySelector('[data-need-agent]');
        if (button && await root.AgentWork?.available('supplier_need')) button.hidden = false;
    }

    async function compare() {
        const id = need.id;
        const answer = await page().request(`/procurement/needs/${id}/compare?priority=${priority}`);
        if (openId !== id || !need || !el('needCompare')) return;
        comparison = answer.ok ? answer.data.comparison : null;
        el('needCompare').innerHTML = comparison ? compareHtml(comparison, need) : errorHtml(answer, 'Порівняння не завантажилось.', 'data-compare-retry');
    }

    function show(data) {
        // The same need once more: its comparison stays on the screen until the new one comes.
        if (need?.id !== data.need.id) comparison = null;
        need = data.need;
        rights = data.rights || rights;
        openId = need.id;
        renderView();
        if (comparison && el('needCompare')) void compare();
    }

    /** A need by its number, or «message-12» from the chat: then the form opens with what CRM has understood, for a person to check. */
    async function open(id) {
        const fromChat = /^message-[1-9]\d*$/.test(id);
        const number = fromChat ? id : Number(id) || null;
        if (!number || !available()) return;
        const mine = ++viewRequest;
        const again = openId === number && need;
        openId = number;
        if (!again) {
            need = null;
            el('needTitle').textContent = fromChat ? 'Нова потреба' : 'Потреба';
            el('needBody').innerHTML = '<p class="sup-empty" role="status">Завантажуємо…</p>';
        }
        page().openDialog(el('needDialog'));
        const answer = await page().request('/procurement/needs/' + (fromChat ? id.replace('-', '/') : number));
        if (mine !== viewRequest || openId !== number) return;
        if (answer.ok && fromChat) { close({ stay: true }); void openFromChat(answer.data); return; }
        if (answer.ok) { show(answer.data); return; }
        el('needBody').innerHTML = answer.status === 404 ? `<p role="alert">${page().esc(page().failureText(answer, ''))}</p>` : errorHtml(answer, 'Потреба не відкрилась.', 'data-need-retry');
    }

    function openFromChat({ message, hint, needs: written, rights: can }) {
        rights = can;
        return openForm({
            stockItem: hint.stockItem, title: hint.search, reportedQuantity: hint.reportedQuantity ?? '',
            source: { kind: 'chat', messageId: message.messageId, text: `${message.author || 'Повідомлення'}, чат «${message.channelName}»: ${message.text}`, written }
        });
    }

    /** The link from the chat has done its work: «back» leads to the chat and not to the same form. */
    function leaveMessage(id) {
        if (/^#needs\/message-/.test(root.location.hash)) root.history.replaceState(null, '', id ? '#needs/' + id : '#procurement');
    }

    function goTo(id) {
        const hash = id ? '#needs/' + id : '#procurement';
        if (root.location.hash !== hash) root.location.hash = hash;
        else if (id) void open(id);
    }

    /** Closed by the cross, by Escape, by «back» or because another record is opened from here. */
    function close({ stay = false } = {}) {
        viewRequest++;
        const was = openId;
        openId = need = comparison = null;
        page().closeDialog(el('needDialog'));
        if (!stay && /^#needs\//.test(root.location.hash)) root.location.hash = '#procurement';
        root.document.querySelector(`[data-need="${was}"]`)?.focus();
    }

    async function closeNeed(event) {
        event.preventDefault();
        const box = el('needCloseError');
        const button = event.target.querySelector('[type="submit"]');
        button.disabled = true;
        const answer = await page().request(`/procurement/needs/${need.id}/close`, { method: 'POST', body: { reason: el('needCloseReason').value, expectedVersion: need.version } });
        button.disabled = false;
        if (answer.ok) { show(answer.data); void load(); root.showNotification('Потребу закрито', 'success'); return; }
        box.textContent = answer.status === 0 ? 'Відповіді немає. Оновіть потребу й перевірте, чи закрилась.' : page().failureText(answer, 'Потребу не закрито.');
        box.hidden = false;
    }

    function onViewClick(event) {
        const target = event.target.closest('button');
        if (!target) return;
        if (target.matches('[data-need-x]')) close();
        else if (target.matches('[data-need-retry]')) void open(openId);
        else if (target.matches('[data-compare-retry]')) void compare();
        else if (target.matches('[data-priority]')) {
            priority = target.dataset.priority;
            void compare().then(() => el('needCompare')?.querySelector(`[data-priority="${priority}"]`)?.focus());
        } else if (target.matches('[data-supplier-open]')) { close({ stay: true }); page().goTo(Number(target.dataset.supplierOpen)); }
        else if (target.matches('[data-supplier-new]')) { close({ stay: true }); page().goTo(null); root.openContractorForm(); }
        else if (target.matches('[data-purchase]')) { close({ stay: true }); root.location.hash = '#procurement/' + target.dataset.purchase; }
        else if (target.matches('[data-need-edit]')) openForm({ need });
        else if (target.matches('[data-need-agent]')) {
            void root.AgentWork.openDelegate({
                source: { kind: 'supplier_need', id: String(need.id) }, title: 'Підібрати постачальника: ' + need.title, roleKey: 'procurement',
                // The count is what to buy, not what has to be on the shelf: the agent does not take the stock away from it again.
                input: { stockItemId: need.stockItemId, buyQuantity: need.quantity, neededBy: need.neededOn }, onDone: () => { if (openId) void open(openId); }
            });
        }
        else if (target.matches('[data-need-close]')) { el('needCloseForm').hidden = false; el('needCloseReason').focus(); }
        else if (target.matches('[data-close-cancel]')) el('needCloseForm').hidden = true;
        else root.ProcurementOrders.onNeedClick(target, { need });
    }

    // ---------- The form ----------

    const kind = () => root.document.querySelector('input[name="nf-kind"]:checked').value;

    function payload() {
        const data = Object.fromEntries(Object.entries(INPUTS).map(([key, id]) => [key, el(id).value.trim()]));
        data.isUrgent = el('nf-urgent').checked;
        if (!rights.canSeePrices) delete data.budgetAmount;
        if (form.need) delete data.note;
        else if (kind() === 'stock') data.stockItemId = picker.value()?.id || null;
        else data.kind = kind();
        return data;
    }

    function syncForm() {
        const fromStock = form.need ? Boolean(form.need.stockItemId) : kind() === 'stock';
        el('nf-what').hidden = el('nf-note-field').hidden = Boolean(form.need);
        el('nf-stock').hidden = Boolean(form.need) || !fromStock;
        for (const field of ['title', 'unit', 'category']) el(`nf-${field}-field`).hidden = fromStock;
        el('nf-budget-field').hidden = !rights.canSeePrices;
    }

    /** What is known about the chosen item: the count to buy is offered, a need that is already open is named. */
    async function showStock(item) {
        const box = el('nf-facts');
        box.innerHTML = '';
        if (!item) return;
        const answer = await page().request('/procurement/needs/stock/' + item.id);
        if (picker.value()?.id !== item.id) return;
        const { esc, amount } = page();
        if (!answer.ok) { box.innerHTML = `<p class="need-warn">${esc(page().failureText(answer, 'Залишок не завантажився.'))}</p>`; return; }
        const { stock, openNeedId } = answer.data;
        if (!el('nf-quantity').value && stock.suggested) el('nf-quantity').value = stock.suggested;
        box.innerHTML = `<p class="sup-sub">${esc(`На складі ${amount(stock.onShelf, stock.item.unit)}, їде ${amount(stock.incoming, stock.item.unit)}, мінімум ${amount(stock.item.minQuantity, stock.item.unit)}. Бракує ${amount(stock.suggested, stock.item.unit)}.`)}</p>` +
            (openNeedId ? `<p class="need-warn">Потребу на цей товар уже відкрито. Ваше повідомлення додасться до неї, кількість не подвоїться. <button type="button" class="sup-link" data-open-need="${openNeedId}">Відкрити її</button></p>` : '') +
            (stock.drafts.length ? '<p class="need-warn">Є чернетка закупівлі цього товару.</p>' : '');
    }

    async function openForm({ need: known = null, stockItem = null, source = null, title = '', reportedQuantity = '' } = {}) {
        if (!root.syncWarehouseLegacyActions(true).available) return;
        // From a stock row the list of needs may not have been asked yet: it brings the categories and what the person may see.
        if (!Object.keys(categories).length) await load();
        const { esc, kyivToday } = page();
        form = { need: known, source, initial: '' };
        const list = Object.keys(categories).length ? categories : page().categories();
        el('nf-category').innerHTML = Object.entries(list).map(([key, name]) => `<option value="${esc(key)}">${esc(name)}</option>`).join('');
        for (const [key, id] of Object.entries(INPUTS)) { el(id).value = known ? known[key] ?? '' : ''; el(id).removeAttribute('aria-invalid'); }
        el('nf-category').value = known?.category || 'general';
        el('nf-budget').value = known?.budgetAmount ? String(known.budgetAmount).replace(/\.00$/, '').replace('.', ',') : '';
        el('nf-urgent').checked = known?.isUrgent === true;
        el('nf-day').min = known?.neededOn && known.neededOn < kyivToday() ? known.neededOn : kyivToday();
        el('nf-facts').innerHTML = '';
        root.document.querySelector('input[name="nf-kind"][value="stock"]').checked = true;
        el('needFormTitle').textContent = known ? 'Змінити потребу' : 'Нова потреба';
        el('needFormSource').hidden = !source?.text;
        el('needFormSource').innerHTML = !source?.text ? '' : esc(source.text) + (source.written || []).map(other =>
            `<br><button type="button" class="sup-link" data-open-need="${other.id}">Уже записано: ${esc(other.title)}</button>`).join('') +
            (source.kind === 'chat' ? '<span class="sup-sub">Назву й стан побачать усі в цьому чаті. Сум і постачальника там не буде.</span>' : '');
        el('nf-reported').value = known?.reportedQuantity ?? reportedQuantity;
        picker.set(null);
        syncForm();
        showError('');
        if (stockItem) { picker.set(stockItem); void showStock(stockItem); }
        else if (title) picker.search(title);
        form.initial = JSON.stringify(payload());
        page().openDialog(el('needFormDialog'));
        if (known || stockItem) el('nf-quantity').focus();
        else picker.focus();
    }

    function showError(text, field) {
        const box = el('needFormError');
        box.hidden = !text;
        box.textContent = text;
        const input = el(INPUTS[field]);
        if (!input) { if (text) box.focus(); return; }
        input.setAttribute('aria-invalid', 'true');
        input.addEventListener('input', () => input.removeAttribute('aria-invalid'), { once: true });
        input.focus();
    }

    function reallyClose() {
        delete el('needFormDialog').dataset.asked;
        page().closeDialog(el('needFormDialog'));
    }

    function closeForm() {
        if (saving) return;
        if (JSON.stringify(payload()) === form.initial || el('needFormDialog').dataset.asked) { reallyClose(); leaveMessage(); return; }
        el('needFormDialog').dataset.asked = 'true';
        showError('Потребу ще не збережено. Натисніть «Скасувати» ще раз, щоб закрити без збереження.');
    }

    async function save() {
        if (saving) return;
        const data = payload();
        if (!form.need && kind() === 'stock' && !data.stockItemId) { showError('Оберіть товар зі списку або позначте, що його немає на складі.'); picker.focus(); return; }
        if (!/^[1-9]\d*$/.test(data.quantity)) { showError('Скільки потрібно: вкажіть ціле число від 1.', 'quantity'); return; }
        if (form.need) data.expectedVersion = form.need.version;
        else if (form.source) data.source = { kind: form.source.kind, messageId: form.source.messageId };
        const button = el('needForm').querySelector('[type="submit"]');
        saving = true;
        button.disabled = true;
        button.textContent = 'Зберігаємо…';
        const answer = await page().request('/procurement/needs' + (form.need ? '/' + form.need.id : ''), { method: form.need ? 'PUT' : 'POST', body: data });
        saving = false;
        button.disabled = false;
        button.textContent = 'Зберегти';
        if (answer.ok) {
            const edited = Boolean(form.need);
            reallyClose();
            root.showNotification(edited ? 'Потребу змінено' : answer.data.joined ? 'Цю нестачу вже записано. Повідомлення додано до відкритої потреби.' : 'Потребу записано', 'success');
            void load();
            show(answer.data);
            leaveMessage(answer.data.need.id);
            goTo(answer.data.need.id);
            page().openDialog(el('needDialog'));
            return;
        }
        if (answer.status === 0) showError('Відповіді від сервера немає. Натисніть «Зберегти» ще раз: другої потреби не буде.');
        else if (answer.data.code === 'need_changed') { showError(answer.data.error); void open(form.need.id); }
        else showError(answer.data.error || 'Потребу не збережено. Спробуйте ще раз.', answer.data.field);
    }

    function bind() {
        if (!el('needsBlock')) return;
        picker = root.StockPicker.mount(el('nf-stock'), { onPick: item => { void showStock(item); } });
        el('needList').addEventListener('click', event => { const row = event.target.closest('[data-need]'); if (row) goTo(Number(row.dataset.need)); });
        el('needEmpty').addEventListener('click', event => { if (event.target.closest('[data-needs-retry]')) void load(); });
        el('needDialog').addEventListener('click', onViewClick);
        el('needDialog').addEventListener('cancel', event => { event.preventDefault(); close(); });
        el('needDialog').addEventListener('submit', closeNeed);
        el('needForm').addEventListener('submit', event => { event.preventDefault(); void save(); });
        el('needForm').addEventListener('change', event => { if (event.target.name === 'nf-kind') syncForm(); });
        el('needForm').addEventListener('click', event => {
            if (event.target.closest('[data-form-close]')) closeForm();
            const other = event.target.closest('[data-open-need]');
            if (other) { reallyClose(); leaveMessage(other.dataset.openNeed); goTo(Number(other.dataset.openNeed)); }
        });
        el('needFormDialog').addEventListener('cancel', event => { event.preventDefault(); closeForm(); });
        root.addEventListener('crmBusinessContextChanged', forget);
        root.addEventListener('crmBusinessProfileChanged', () => {
            if (!visible() || context() === askedContext) return;
            forget();
            const record = /^#needs\/(\d+|message-\d+)$/.exec(root.location.hash);
            if (record) void open(record[1]);
        });
    }

    const visible = () => Boolean(el('procurementTab')) && el('procurementTab').style.display !== 'none';

    /** After another business was chosen: nothing of the previous one stays on the screen. */
    function forget() {
        needs = [];
        if (openId) close({ stay: true });
        reallyClose();
        if (visible()) void load();
    }

    if (root.document) {
        if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', bind);
        else bind();
    }

    return {
        close, compareHtml, factsHtml, goTo, load, open, openForm, rowHtml, show, viewHtml, historyHtml, refresh: (words = {}) => { said = words.said || ''; if (openId) void open(openId); void load(); },
        current: () => need, isOpen: () => openId !== null
    };
}));
