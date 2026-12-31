/*
 * Suppliers - the directory and the card of a supplier on the page «Склад». A supplier is a contractor: the same record
 * the settings page and the purchases use. The server decides every right (routes/contractors.js).
 * Spec: docs/specs/suppliers.md
 */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.Suppliers = api;
}(typeof self !== 'undefined' ? self : this, function (root) {
    'use strict';

    var SURFACE = 'contractors_procurement';
    var PURCHASE_STATUS = {
        draft: 'Чернетка', approved: 'Погоджено', in_progress: 'Замовляємо', purchased: 'Замовлено', delivered: 'Отримано', cancelled: 'Скасовано'
    };
    var CHANNELS = { phone: 'телефон', telegram: 'Telegram', mixed: 'будь-як' };
    var EVENTS = {
        'supplier.created': 'Створено картку', 'supplier.edited': 'Змінено картку', 'supplier.verified': 'Перевірено',
        'supplier.suspended': 'Призупинено', 'supplier.candidate': 'Знято перевірку', 'supplier.archived': 'Перенесено в архів', 'supplier.restored': 'Повернуто з архіву',
        'offer.added': 'Додано ціну', 'offer.replaced': 'Оновлено ціну', 'offer.withdrawn': 'Прибрано ціну'
    };
    var DETAILS = { name: 'Назва', phone: 'Телефон', telegram: 'Telegram', legalName: 'Юридична назва', companyCode: 'Код' };
    var filters = { q: '', kind: '', status: '', category: '', archived: '' };
    var rows = [];
    var nextOffset = null;
    var listRequest = 0;
    var cardRequest = 0;
    var openId = null;
    var card = null;
    var rights = {};
    var categories = {};
    var typing = null;
    var askedContext = null;

    function el(id) { return root.document.getElementById(id); }

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    /** «12 січня», with the year when it is another one. `value` is an ISO time or a day YYYY-MM-DD. */
    function dayText(value, now) {
        if (!value) return '';
        var plain = /^\d{4}-\d{2}-\d{2}$/.test(String(value));
        var date = new Date(plain ? value + 'T12:00:00Z' : value);
        if (Number.isNaN(date.getTime())) return '';
        var zone = plain ? 'UTC' : 'Europe/Kyiv';
        var year = function (item, timeZone) { return item.toLocaleDateString('uk-UA', { year: 'numeric', timeZone: timeZone }); };
        return date.toLocaleDateString('uk-UA', {
            day: 'numeric', month: 'long', timeZone: zone, year: year(date, zone) === year(now || new Date(), 'Europe/Kyiv') ? undefined : 'numeric'
        }).replace(/\sр\.$/, '');
    }

    /** An exact price from the server: «24», «24,50», «1 260». Never rounded here. */
    function money(value, currency) {
        if (value === null || value === undefined || value === '') return '';
        var match = /^(\d+)(?:\.(\d+))?$/.exec(String(value));
        if (!match) return String(value);
        var cents = (match[2] || '').replace(/0+$/, '');
        var sign = { UAH: '₴', EUR: '€', USD: '$' }[currency || 'UAH'] || currency;
        return match[1].replace(/\B(?=(\d{3})+$)/g, '\u00a0') + (cents ? ',' + cents.padEnd(2, '0') : '') + '\u00a0' + sign;
    }

    function plural(count, one, few, many) {
        var tens = count % 100;
        var ones = count % 10;
        return count + ' ' + (tens > 10 && tens < 20 ? many : ones === 1 ? one : ones > 1 && ones < 5 ? few : many);
    }

    var UNITS = { 'пара': ['пара', 'пари', 'пар'], 'послуга': ['послуга', 'послуги', 'послуг'], 'виклик': ['виклик', 'виклики', 'викликів'], 'набір': ['набір', 'набори', 'наборів'] };

    /** «40 пар», «3 шт»: a count with its unit. */
    function amount(count, unit) {
        var forms = UNITS[unit];
        return forms ? plural(Number(count), forms[0], forms[1], forms[2]) : count + ' ' + (unit || 'шт');
    }

    /** Today by the clock in Kyiv, YYYY-MM-DD: the day that the server counts by. */
    function kyivToday(now) {
        return (now || new Date()).toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
    }

    function statusChip(status, label) {
        return '<span class="sup-chip sup-chip--' + esc(status) + '">' + esc(label) + '</span>';
    }

    function kinds(item) {
        return [item.goods && 'Товари', item.services && 'Послуги'].filter(Boolean).join(', ');
    }

    function rowHtml(item, current) {
        var contact = [item.phone, item.telegramUsername && '@' + item.telegramUsername].filter(Boolean).join(' · ');
        var facts = [
            item.openPurchaseCount ? 'відкриті закупівлі: ' + item.openPurchaseCount : '',
            item.stockItemCount ? plural(item.stockItemCount, 'позиція', 'позиції', 'позицій') + ' складу' : '',
            item.rating ? 'оцінка ' + String(item.rating).replace('.', ',') : ''
        ].filter(Boolean).join(' · ');
        return '<li><button type="button" class="sup-row" data-supplier="' + item.id + '"' + (current ? ' aria-current="true"' : '') + '>' +
            '<span class="sup-row-main"><span class="sup-name">' + esc(item.name) + (item.isPreferred ? ' <span class="sup-star" title="Постійний постачальник">постійний</span>' : '') + '</span>' +
            '<span class="sup-sub">' + esc([kinds(item), item.categoryLabel].filter(Boolean).join(' · ')) + '</span></span>' +
            '<span class="sup-row-contact">' + (esc(contact) || '<span class="sup-warn">Немає контакту</span>') + '</span>' +
            '<span class="sup-row-facts">' + esc(facts) + '</span>' +
            '<span class="sup-row-state">' + statusChip(item.status, item.statusLabel) + '</span></button></li>';
    }

    function line(label, html) {
        return html ? '<div class="sup-line"><dt>' + esc(label) + '</dt><dd>' + html + '</dd></div>' : '';
    }

    function section(title, body, id) {
        return body ? '<section class="sup-section"' + (id ? ' id="' + id + '"' : '') + '><h4>' + esc(title) + '</h4>' + body + '</section>' : '';
    }

    function link(href, text) {
        return '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + esc(text) + '</a>';
    }

    function phoneLink(phone) {
        var digits = String(phone || '').replace(/[^\d+]/g, '');
        return digits ? '<a href="tel:' + esc(digits) + '">' + esc(phone) + '</a>' : '';
    }

    function contactsHtml(item) {
        var people = (item.contacts || []).map(function (person) {
            return '<li>' + [person.name && '<b>' + esc(person.name) + '</b>', esc(person.role), phoneLink(person.phone),
                person.email && '<a href="mailto:' + esc(person.email) + '">' + esc(person.email) + '</a>'].filter(Boolean).join(' · ') + '</li>';
        }).join('');
        return '<dl class="sup-lines">' + line('Телефон', phoneLink(item.phone)) +
            line('Telegram', item.telegramUsername && link('https://t.me/' + encodeURIComponent(item.telegramUsername), '@' + item.telegramUsername)) +
            line('Пошта', item.email && '<a href="mailto:' + esc(item.email) + '">' + esc(item.email) + '</a>') +
            line('Сайт', item.website && link(item.website, item.website.replace(/^https?:\/\//, '').replace(/\/$/, ''))) +
            line('Звʼязок', esc(CHANNELS[item.preferredChannel] || '')) +
            line('Відповідальний', !item.responsible ? '<span class="sup-warn">Не призначено</span>' : esc(item.responsible.name || 'Обліковий запис видалено') +
                (item.responsible.works === false ? ' <span class="sup-warn">Більше не працює, оберіть іншу людину</span>' : '')) + '</dl>' +
            (people ? '<ul class="sup-people">' + people + '</ul>' : '');
    }

    function termsHtml(item) {
        var body = line('Строк доставки', item.leadTimeDays !== null && item.leadTimeDays !== undefined ? plural(item.leadTimeDays, 'день', 'дні', 'днів') : '') +
            line('Оплата', esc(item.paymentTerms)) + line('Доставка', esc(item.deliveryTerms)) + line('Повернення', esc(item.returnTerms)) +
            line('Мінімальна сума', item.minOrderAmount ? esc(money(item.minOrderAmount)) : '') + line('Мінімальне замовлення', esc(item.minimumOrderNote)) +
            line('Нотатки', esc(item.orderingNotes)) + line('Про ціни', esc(item.priceNote));
        return body ? '<dl class="sup-lines">' + body + '</dl>' : '<p class="sup-empty">Умови ще не записані.</p>';
    }

    function verificationHtml(item, can) {
        var facts = item.status === 'candidate'
            ? '<p>Перш ніж замовляти, відповідальна людина має перевірити цього постачальника.</p>'
            : '<p>' + esc([item.verification.by, dayText(item.verification.at)].filter(Boolean).join(', ')) + '</p>' +
                (item.verification.note ? '<p class="sup-quote">' + esc(item.verification.note) + '</p>' : '');
        if (item.reviewOn) facts += '<p class="sup-sub">Переглянути картку до ' + esc(dayText(item.reviewOn)) + '</p>';
        if (!can.canVerify) return facts;
        return facts + '<div class="sup-actions">' +
            (item.status !== 'verified' ? '<button type="button" class="btn-page-secondary" data-verdict="verified">Підтвердити перевірку</button>' : '') +
            (item.status !== 'suspended' ? '<button type="button" class="btn-page-secondary" data-verdict="suspended">Призупинити</button>' : '') +
            (item.status !== 'candidate' ? '<button type="button" class="btn-page-secondary" data-verdict="candidate">Зняти рішення</button>' : '') + '</div>' +
            '<form class="sup-verdict" id="supplierVerdict" hidden><label class="sup-field" for="supplierVerdictNote"><span></span>' +
            '<textarea id="supplierVerdictNote" rows="2" maxlength="1000"></textarea></label><div id="supplierVerdictError" class="sup-error" role="alert" hidden></div>' +
            '<div class="sup-actions"><button type="submit" class="btn-page-primary">Зберегти рішення</button>' +
            '<button type="button" class="btn-page-secondary" data-verdict-cancel>Скасувати</button></div></form>';
    }

    function stockHtml(item) {
        if (!item.stockItems.length) return '';
        return '<ul class="sup-items">' + item.stockItems.map(function (stock) {
            return '<li><span><b>' + esc(stock.name) + '</b>' + (stock.isActive ? '' : ' <span class="sup-sub">в архіві</span>') +
                '<span class="sup-sub">' + esc(['на складі ' + amount(stock.quantity, stock.unit || 'шт'), stock.locationName,
                stock.supplierSku && 'артикул ' + stock.supplierSku].filter(Boolean).join(' · ')) + '</span>' +
                (stock.primaryConflict ? '<span class="sup-warn">Основним позначено ще одного постачальника цієї позиції.</span>' : '') + '</span>' +
                '<span class="sup-price">' + (stock.lastPrice !== null && stock.lastPrice !== undefined && stock.lastPrice !== ''
                ? esc(money(stock.lastPrice)) + '<span class="sup-sub">остання ціна, ' + esc(dayText(stock.updatedAt)) + '</span>' : '') + '</span></li>';
        }).join('') + '</ul>';
    }

    function purchasesHtml(item) {
        if (!item.purchases.length) return '<p class="sup-empty">Закупівель ще не було.</p>';
        return '<ul class="sup-items">' + item.purchases.map(function (purchase) {
            var sum = purchase.status === 'delivered' && Number(purchase.totalActual) ? purchase.totalActual : purchase.totalEstimated;
            return '<li><span><button type="button" class="sup-link" data-purchase="' + purchase.id + '">' + esc(purchase.title) + '</button>' +
                '<span class="sup-sub">' + esc([PURCHASE_STATUS[purchase.status] || purchase.status, purchase.plannedDate && 'на ' + dayText(purchase.plannedDate),
                purchase.received && 'отримано ' + purchase.received + ' з ' + purchase.ordered].filter(Boolean).join(' · ')) + '</span></span>' +
                '<span class="sup-price">' + (Number(sum) ? esc(money(sum)) : '') + '</span></li>';
        }).join('') + '</ul>';
    }

    function documentsHtml(item) {
        return (item.documents || []).length ? '<ul class="sup-people">' + item.documents.map(function (file) { return '<li>' + link(file.url, file.title) + '</li>'; }).join('') + '</ul>' : '';
    }

    function ratingsHtml(item) {
        if (!item.ratings.length) return '<p class="sup-empty">' + (item.reliabilityScore ? 'Наша оцінка: ' + esc(String(item.reliabilityScore).replace('.', ',')) + ' з 5.' : 'Немає оцінок.') + '</p>';
        return '<ul class="sup-people">' + item.ratings.map(function (rating) {
            return '<li>' + esc([rating.quality !== null && 'якість ' + rating.quality, rating.reliability !== null && 'надійність ' + rating.reliability,
                rating.comment, dayText(rating.at)].filter(Boolean).join(' · ')) + '</li>';
        }).join('') + '</ul>';
    }

    function historyHtml(item) {
        return item.history.length ? '<details class="sup-history"><summary>Історія картки</summary><ul class="sup-people">' + item.history.map(function (event) {
            var details = event.details || {};
            var title = EVENTS[event.event] || event.event;
            var price = event.event.indexOf('offer.') === 0 ? [details.title, details.price && (details.previousPrice ? money(details.previousPrice, details.currencyCode) + ' → ' : '') +
                money(details.price, details.currencyCode)].filter(Boolean).join(', ') : '';
            return '<li>' + esc(title + (details.reason === 'details_changed' ? ': змінились реквізити' : '')) + (price ? '<span class="sup-sub">' + esc(price) + '</span>' : '') +
                (details.changes || []).map(function (change) {
                    return '<span class="sup-sub">' + esc((DETAILS[change.field] || change.field) + ': було «' + (change.from || 'порожньо') + '», стало «' + (change.to || 'порожньо') + '»') + '</span>';
                }).join('') + '<span class="sup-sub">' + esc([event.actor, dayText(event.at)].filter(Boolean).join(', ')) + '</span></li>';
        }).join('') + '</ul></details>' : '';
    }

    /** The whole card. `extra` is the block of prices, js/supplier-offers.js. */
    function cardHtml(item, can, extra) {
        return '<header class="sup-card-head"><button type="button" class="sup-back" data-card-close aria-label="Закрити картку">' +
            '<span class="sup-back-phone">‹ До списку</span><span class="sup-back-desk" aria-hidden="true">×</span></button>' +
            '<h3>' + esc(item.name) + '</h3><div class="sup-chips">' + statusChip(item.status, item.statusLabel) +
            (item.isActive ? '' : '<span class="sup-chip">В архіві</span>') + '<span class="sup-sub">' + esc([kinds(item), item.categoryLabel].filter(Boolean).join(' · ')) + '</span></div>' +
            '<div class="sup-actions"><button type="button" class="btn-page-secondary" data-card-message>Написати</button>' +
            (can.canEdit ? '<button type="button" class="btn-page-secondary" data-card-edit>Редагувати</button>' +
                '<button type="button" class="btn-page-secondary" data-card-archive="' + (item.isActive ? 'archive' : 'restore') + '">' + (item.isActive ? 'В архів' : 'Повернути з архіву') + '</button>' : '') +
            '</div></header>' +
            section('Контакти', contactsHtml(item)) + (extra || '') + section('Умови', termsHtml(item)) +
            section('Перевірка', verificationHtml(item, can)) + section('Позиції складу', stockHtml(item)) +
            section('Закупівлі', purchasesHtml(item)) + section('Документи', documentsHtml(item)) + section('Оцінки', ratingsHtml(item)) + historyHtml(item);
    }

    // ---------- Requests ----------

    function availability() {
        return typeof root.getLegacyBusinessSurfaceAvailability === 'function' ? root.getLegacyBusinessSurfaceAvailability(SURFACE) : { available: true };
    }

    function contextKey() { return root.getLegacyBusinessSurfaceContextKey ? root.getLegacyBusinessSurfaceContextKey(SURFACE) : ''; }

    /** `ok`, `status` (0 = no answer) and the answer. A lost answer of a write is «unknown», never «failed». */
    async function request(path, options) {
        var settings = options || {};
        var context = contextKey();
        try {
            var response = await root.apiNetworkFetch('/api' + path, {
                method: settings.method || 'GET', headers: root.getAuthHeaders(Boolean(settings.body)),
                body: settings.body ? JSON.stringify(settings.body) : undefined,
                signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined
            });
            if (root.handleAuthError(response)) return { ok: false, status: 401, data: {}, context: context };
            var data = await response.json().catch(function () { return {}; });
            if (data.code === SURFACE + '_not_migrated' && root.noteWarehouseLegacyFailure) root.noteWarehouseLegacyFailure(data, context);
            return { ok: response.ok && data.success !== false, status: response.status, data: data, context: context };
        } catch (error) {
            return { ok: false, status: 0, data: {}, context: context };
        }
    }

    function failureText(answer, what) {
        if (answer.data && answer.data.error) return answer.data.error;
        return answer.status === 0 ? 'Немає звʼязку із сервером. ' + what : 'Сервер не відповів як слід. ' + what;
    }

    function openDialog(dialog) {
        if (dialog.open) return;
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
    }

    function closeDialog(dialog) {
        if (!dialog.open && !dialog.hasAttribute('open')) return;
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
    }

    // ---------- Directory ----------

    function showEmpty(html) {
        var box = el('contractorEmptyState');
        box.innerHTML = html;
        box.style.display = html ? '' : 'none';
    }

    function renderList(total) {
        el('contractorCards').innerHTML = rows.map(function (item) { return rowHtml(item, item.id === openId); }).join('');
        el('supplierMore').hidden = nextOffset === null;
        el('supplierFound').textContent = total === undefined ? '' : 'Знайдено: ' + total;
        var filtered = Object.keys(filters).some(function (key) { return filters[key]; });
        showEmpty(rows.length ? '' : filtered
            ? '<p>За цими умовами нікого не знайдено.</p><button type="button" class="btn-page-secondary" data-list-reset>Скинути пошук і фільтри</button>'
            : '<p>Постачальників ще немає.</p>' + (rights.canEdit ? '<button type="button" class="btn-page-primary" data-list-add>Додати першого</button>' : ''));
    }

    function fillCategories() {
        ['contractorCategoryFilter', 'cf-category'].forEach(function (id) {
            var select = el(id);
            if (!select) return;
            var value = select.value;
            var html = (id === 'cf-category' ? '' : '<option value="">Усі категорії</option>') +
                Object.keys(categories).map(function (key) { return '<option value="' + esc(key) + '">' + esc(categories[key]) + '</option>'; }).join('');
            // A category from an older record stays as it is.
            if (value && !categories[value]) html += '<option value="' + esc(value) + '">' + esc(value) + '</option>';
            select.innerHTML = html;
            select.value = value;
        });
    }

    async function load(more) {
        var state = availability();
        var number = ++listRequest;
        askedContext = contextKey();
        if (!state.available) {
            rows = [];
            nextOffset = null;
            el('contractorCards').innerHTML = '';
            el('supplierFound').textContent = '';
            el('supplierMore').hidden = true;
            closeCard();
            showEmpty('<p>' + esc(state.message || 'Постачальники недоступні в цьому кабінеті.') + '</p>');
            return;
        }
        var list = el('contractorCards');
        list.setAttribute('aria-busy', 'true');
        if (!rows.length) showEmpty('<p role="status">Завантажуємо постачальників…</p>');
        var params = new URLSearchParams();
        Object.keys(filters).forEach(function (key) { if (filters[key]) params.set(key, filters[key]); });
        if (more && nextOffset !== null) params.set('offset', nextOffset);
        var answer = await request('/contractors/directory?' + params);
        if (number !== listRequest || answer.context !== contextKey()) return;
        list.removeAttribute('aria-busy');
        if (!answer.ok || !Array.isArray(answer.data.suppliers)) {
            if (more) {
                root.showNotification(failureText(answer, 'Спробуйте ще раз.'), 'error');
                return;
            }
            rows = [];
            nextOffset = null;
            renderList();
            showEmpty('<p role="alert">' + esc(failureText(answer, 'Список не завантажився.')) + '</p><button type="button" class="btn-page-secondary" data-list-retry>Спробувати ще раз</button>');
            return;
        }
        rows = more ? rows.concat(answer.data.suppliers) : answer.data.suppliers;
        nextOffset = answer.data.nextOffset;
        rights = answer.data.rights || {};
        categories = answer.data.categories || {};
        fillCategories();
        renderList(answer.data.total);
    }

    function reset() {
        Object.keys(filters).forEach(function (key) { filters[key] = ''; });
        ['contractorSearchInput', 'supplierKindFilter', 'supplierStatusFilter', 'contractorCategoryFilter', 'supplierArchiveFilter'].forEach(function (id) { el(id).value = ''; });
        void load();
    }

    // ---------- Card ----------

    function renderCard() {
        var box = el('supplierCard');
        el('contractorsTab').classList.toggle('has-card', openId !== null);
        box.hidden = openId === null;
        if (openId === null) { box.innerHTML = ''; return; }
        if (card) {
            box.innerHTML = cardHtml(card, rights, root.SupplierOffers ? root.SupplierOffers.blockHtml(card, rights) : '');
        }
        Array.from(root.document.querySelectorAll('[data-supplier]')).forEach(function (row) {
            if (Number(row.dataset.supplier) === openId) row.setAttribute('aria-current', 'true');
            else row.removeAttribute('aria-current');
        });
    }

    async function openCard(id, options) {
        var number = ++cardRequest;
        var again = openId === id && card;
        openId = id;
        if (!again) {
            card = null;
            renderCard();
            el('supplierCard').innerHTML = '<p class="sup-empty" role="status">Завантажуємо картку…</p>';
            if (!options || options.focus !== false) el('supplierCard').focus({ preventScroll: false });
        }
        var answer = await request('/contractors/' + id + '/card');
        if (number !== cardRequest || answer.context !== contextKey()) return null;
        if (!answer.ok) {
            // A card that is already on the screen stays there: an old answer is better than an empty place.
            if (again) { root.showNotification(failureText(answer, 'Картка не оновилась.'), 'error'); return null; }
            el('supplierCard').innerHTML = '<header class="sup-card-head"><button type="button" class="sup-back" data-card-close aria-label="Закрити картку"><span class="sup-back-phone">‹ До списку</span>' +
                '<span class="sup-back-desk" aria-hidden="true">×</span></button></header><p role="alert">' + esc(failureText(answer, 'Картка не відкрилась.')) + '</p>' +
                (answer.status === 404 || answer.status === 403 ? '' : '<button type="button" class="btn-page-secondary" data-card-retry>Спробувати ще раз</button>');
            return null;
        }
        return showCard(answer.data);
    }

    function showCard(data) {
        card = data.supplier;
        openId = card.id;
        rights = data.rights || rights;
        renderCard();
        return card;
    }

    function closeCard() {
        cardRequest++;
        var id = openId;
        openId = null;
        card = null;
        renderCard();
        return id;
    }

    function goTo(id) {
        var hash = '#contractors' + (id ? '/' + id : '');
        if (root.location.hash !== hash) root.location.hash = hash;
        else show(id || null);
    }

    /** From the tab, a link or the «back» button of the browser: #contractors or #contractors/12. */
    function show(id) {
        var number = Number(id) || null;
        if (!rows.length || !number) void load();
        if (!availability().available) return;
        if (number) void openCard(number);
        else if (openId !== null) {
            var closed = closeCard();
            var row = root.document.querySelector('[data-supplier="' + closed + '"]');
            if (row) row.focus();
        }
    }

    async function setVerdict(form) {
        var status = form.dataset.status;
        var error = el('supplierVerdictError');
        var button = form.querySelector('[type="submit"]');
        button.disabled = true;
        error.hidden = true;
        var answer = await request('/contractors/' + card.id + '/verification', {
            method: 'POST', body: { status: status, note: el('supplierVerdictNote').value, expectedStatus: card.status }
        });
        button.disabled = false;
        if (answer.context !== contextKey() || !card) return;
        if (answer.ok) {
            showCard(answer.data);
            root.showNotification('Рішення збережено', 'success');
            void load();
            return;
        }
        error.textContent = answer.status === 0 ? 'Відповіді немає. Рішення могло зберегтися: оновіть картку й перевірте.' : failureText(answer, 'Рішення не збережено.');
        error.hidden = false;
    }

    function startVerdict(status) {
        var form = el('supplierVerdict');
        form.dataset.status = status;
        form.hidden = false;
        form.querySelector('.sup-field > span').textContent = status === 'verified' ? 'На підставі чого перевірено' : status === 'suspended' ? 'Чому призупиняємо' : 'Чому знімаємо рішення (необовʼязково)';
        el('supplierVerdictNote').value = '';
        el('supplierVerdictNote').focus();
    }

    async function setArchive(restore) {
        if (!restore && !await root.confirmModal('Перенести в архів картку «' + card.name + '»? Її не буде в довіднику, історія закупівель лишиться, картку можна повернути.', { okText: 'В архів' })) return;
        if (!card) return;
        var answer = await request('/contractors/' + card.id, { method: 'PUT', body: { is_active: restore, supplier: { expectedRevision: card.revision } } });
        if (!answer.ok) {
            root.showNotification(failureText(answer, 'Перевірте картку й спробуйте ще раз.'), 'error');
            if (answer.status === 409 && openId) void openCard(openId);
            return;
        }
        root.showNotification(restore ? 'Картку повернуто' : 'Картку перенесено в архів', 'success');
        rows = [];
        void load();
        if (openId) void openCard(openId);
        if (root.loadWarehouseContractors) void root.loadWarehouseContractors({ silent: true });
    }

    function onCardClick(event) {
        var target = event.target.closest('button');
        if (!target) return;
        if (target.matches('[data-card-close]')) goTo(null);
        else if (target.matches('[data-card-retry]')) void openCard(openId);
        else if (target.matches('[data-card-edit]')) root.openContractorForm(card.id);
        else if (target.matches('[data-card-message]')) void root.openContractorOrderContext(card.id);
        else if (target.matches('[data-card-archive]')) void setArchive(target.dataset.cardArchive === 'restore');
        else if (target.matches('[data-verdict]')) startVerdict(target.dataset.verdict);
        else if (target.matches('[data-verdict-cancel]')) el('supplierVerdict').hidden = true;
        else if (target.matches('[data-purchase]')) root.openProcDetail(Number(target.dataset.purchase));
    }

    function bind() {
        var tab = el('contractorsTab');
        if (!tab || tab.dataset.bound) return;
        tab.dataset.bound = 'true';
        el('contractorSearchInput').addEventListener('input', function (event) {
            clearTimeout(typing);
            typing = setTimeout(function () { filters.q = event.target.value.trim(); void load(); }, 250);
        });
        [['supplierKindFilter', 'kind'], ['supplierStatusFilter', 'status'], ['contractorCategoryFilter', 'category'], ['supplierArchiveFilter', 'archived']].forEach(function (pair) {
            el(pair[0]).addEventListener('change', function (event) { filters[pair[1]] = event.target.value; void load(); });
        });
        el('supplierFiltersToggle').addEventListener('click', function (event) {
            var open = el('supplierFilters').classList.toggle('is-open');
            event.currentTarget.setAttribute('aria-expanded', String(open));
        });
        el('supplierMore').addEventListener('click', function () { void load(true); });
        el('contractorCards').addEventListener('click', function (event) {
            var row = event.target.closest('[data-supplier]');
            if (row) goTo(Number(row.dataset.supplier));
        });
        el('contractorEmptyState').addEventListener('click', function (event) {
            if (event.target.closest('[data-list-retry]')) void load();
            else if (event.target.closest('[data-list-reset]')) reset();
            else if (event.target.closest('[data-list-add]')) root.openContractorForm();
        });
        el('supplierCard').addEventListener('click', onCardClick);
        el('supplierCard').addEventListener('submit', function (event) {
            if (event.target.id !== 'supplierVerdict') return;
            event.preventDefault();
            void setVerdict(event.target);
        });
    }

    function visible() { return Boolean(el('contractorsTab')) && el('contractorsTab').style.display !== 'none'; }

    /** After another business was chosen: nothing of the previous one stays on the screen. */
    function forget() {
        rows = [];
        nextOffset = null;
        if (el('contractorCards')) el('contractorCards').innerHTML = '';
        closeCard();
        if (visible()) void load();
    }

    /** The business profile comes after the page, and rights may change later: ask again when the answer can be different. */
    function onProfile() {
        if (!visible() || contextKey() === askedContext) return;
        forget();
        var record = /^#contractors\/(\d+)$/.exec(root.location.hash);
        if (record && availability().available) void openCard(Number(record[1]));
    }

    if (root.document) {
        if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', bind);
        else bind();
        root.addEventListener('crmBusinessContextChanged', forget);
        root.addEventListener('crmBusinessProfileChanged', onProfile);
        // The server has just closed the section: say so instead of showing what is left of it.
        root.addEventListener('legacyBusinessSurfaceUnavailable', function (event) {
            if (event.detail && event.detail.surface === SURFACE) forget();
        });
    }

    return {
        amount: amount, cardHtml: cardHtml, closeDialog: closeDialog, dayText: dayText, esc: esc, kyivToday: kyivToday, openDialog: openDialog, failureText: failureText, forget: forget, goTo: goTo, load: load, money: money, openCard: openCard, plural: plural,
        request: request, rowHtml: rowHtml, show: show, showCard: showCard,
        categories: function () { return categories; }, current: function () { return card; }, rights: function () { return rights; }
    };
}));
