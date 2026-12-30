'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../js/graduation.js'), 'utf8');
const SERVICES = [
    { id: 1, name: 'Вхід', category: 'extra', priceType: 'fixed', pricePerChild: 10, durationMin: 0, entryRule: { 8: 1, 16: 2, 99: 3 } },
    { id: 2, name: 'Анімація', category: 'main', priceType: 'fixed', pricePerChild: 500, durationMin: 60 },
    { id: 3, name: 'Шоу Бульбашок', category: 'show', priceType: 'fixed', pricePerChild: 400, durationMin: 30 }
];
const RETIRED = { id: 9, name: 'Паперова дискотека', category: 'show', priceType: 'fixed', pricePerChild: 350, durationMin: 20, isActive: false };
const PACKAGES = [{ id: 7, slug: 'super', name: 'Супер', services: [{ serviceId: 1 }, { serviceId: 2, overridePrice: 450 }] }];
const refusal = (status, code, error, details) => ({ success: false, status, code, error, details });
const LOST = null; // apiCall answers null when the connection breaks

/** The agreed event: prices of that day, a service that the catalogue has switched off since, a programme with a pause. */
const agreedQuote = fields => ({
    id: 5, quoteNumber: 'GRAD-2026-005', status: 'draft', booking: null, updatedAt: '2026-12-29T10:00:00.001Z',
    kidsCount: 27, discountPercent: 0, packageId: null, customerId: 41, customer: { id: 41, name: 'Тестова Клієнтка', archived: false },
    selectedServices: [{ serviceId: 1, name: 'Вхід', price: 10 }, { serviceId: 2, name: 'Анімація', price: 480, note: 'разом із шоу' }, { serviceId: 9, name: 'Паперова дискотека', price: 449.45 }],
    totalPerChild: 931, totalAll: 25125, totalCost: 9000, totalProfit: 16125, profitMargin: 64.2,
    eventDate: '2027-06-12', eventStartTime: '12:07', eventEndTime: '12:44', notes: 'Торт о 13:00', createdAt: '2026-12-29T10:00:00.001Z',
    serviceTiming: [{ serviceId: 9, name: 'Паперова дискотека', startTime: '12:07', endTime: '12:24', durationMin: 17 },
        { serviceId: 2, name: 'Анімація', startTime: '12:24', endTime: '12:44', durationMin: 20 }],
    ...fields
});

/** The page with a small server behind it. Every request is recorded; `answers` replaces the next ones. */
async function openPage({ quotes = [], storage = {}, user = { id: 3, username: 'manager.one' }, url = 'http://localhost/graduation' } = {}) {
    const dom = new JSDOM(`<button class="grad-tab" data-tab="constructor"></button><button class="grad-tab" data-tab="quotes"></button>
        <span id="gradMastDetail"></span><div id="gradContent"></div><div id="notification"></div>`, { url, runScripts: 'dangerously' });
    const w = dom.window;
    const saved = new Map(quotes.map(quote => [quote.id, quote]));
    const page = { dom, w, saved, sent: [], answers: [], notices: [], business: 'event_genix', rights: { view_revenue: true, export_data: true }, confirm: true };
    let version = 1;
    const next = fields => ({ updatedAt: `2026-12-29T11:00:00.${String(version++).padStart(3, '0')}Z`, ...fields });
    const answer = (method, pathname, body) => {
        if (pathname === '/graduation/services') return w.structuredClone(page.withRetired ? [...SERVICES, RETIRED] : SERVICES);
        if (pathname === '/graduation/packages') return PACKAGES;
        if (pathname === '/graduation/packages/super') return { ...PACKAGES[0], services: [SERVICES[0], { ...SERVICES[1], overridePrice: 450 }] };
        if (pathname === '/graduation/settings') return { min_price_per_child: { value: 100 } };
        if (pathname === '/graduation/quotes' && method === 'GET') return [...saved.values()];
        if (pathname === '/graduation/quotes') {
            const quote = next({ id: 100 + saved.size, quoteNumber: `GRAD-2026-1${saved.size}`, status: 'draft', booking: null, createdAt: '2026-12-30T09:00:00Z', ...body });
            saved.set(quote.id, quote);
            return quote;
        }
        const quote = saved.get(Number(pathname.split('/')[3]));
        if (!quote) return refusal(404, 'graduation_quote_not_found', 'Кошик не знайдено.');
        if (method === 'GET') return quote;
        Object.assign(quote, body, next());
        return quote;
    };
    w.structuredClone = value => JSON.parse(JSON.stringify(value));
    w.apiCall = async (method, address, body) => {
        const target = new URL(address, 'http://localhost');
        page.withRetired = target.searchParams.get('active') === 'false';
        const request = { method, path: target.pathname, business: target.searchParams.get('businessContext'), query: Object.fromEntries(target.searchParams), body: body && JSON.parse(JSON.stringify(body)) };
        page.sent.push(request);
        const wait = page.answers.findIndex(item => item.method === method && item.path.test(target.pathname));
        const planned = wait >= 0 ? page.answers.splice(wait, 1)[0].answer : undefined;
        const result = planned === undefined ? answer(method, target.pathname, request.body) : await (typeof planned === 'function' ? planned(request) : planned);
        return result && JSON.parse(JSON.stringify(result));
    };
    w.AppState = { currentUser: user };
    w.resolveCapability = (_user, capability) => ({ allowed: page.rights[capability] === true });
    w.CrmBusinessContext = {
        current: () => page.business, hasModule: () => true, normalize: value => value,
        apiUrl: (address, business) => address + (address.includes('?') ? '&' : '?') + 'businessContext=' + business
    };
    w.CrmToast = { show: (text, type) => page.notices.push([type, text]) };
    w.confirmModal = async question => { page.question = question; return page.confirm; };
    w.HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    w.HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); this.dispatchEvent(new w.Event('close')); };
    for (const [key, value] of Object.entries(storage)) w.sessionStorage.setItem(key, value);
    w.eval(source);

    const $ = selector => w.document.querySelector(selector);
    Object.assign(page, {
        $,
        settle: async (ms = 0) => { for (let turn = 0; turn < 8; turn++) await new Promise(resolve => setTimeout(resolve, turn ? 0 : ms)); },
        type: (selector, value, events = ['input', 'change']) => {
            $(selector).value = value;
            events.forEach(name => $(selector).dispatchEvent(new w.Event(name, { bubbles: true })));
        },
        button: text => [...w.document.querySelectorAll('button, a')].find(node => !node.hidden && !node.closest('[hidden]') && node.textContent.trim() === text),
        press: async text => {
            const button = page.button(text);
            assert.ok(button, `the button «${text}» is on the screen`);
            assert.equal(button.disabled, false, `«${text}» is enabled`);
            button.click();
            await page.settle();
        },
        storage: () => Object.fromEntries(Object.keys(w.sessionStorage).map(key => [key, w.sessionStorage.getItem(key)])),
        last: (method, pattern) => page.sent.filter(item => item.method === method && pattern.test(item.path)).at(-1),
        count: (method, pattern) => page.sent.filter(item => item.method === method && pattern.test(item.path)).length,
        sum: () => $('.grad-summary-main').textContent.replace(/\s/g, ' ')
    });
    w.GradPage.init();
    await page.settle();
    return page;
}

async function openQuote(fields, options = {}) {
    const page = await openPage({ quotes: [agreedQuote(fields)], ...options });
    await page.w.GradPage.loadQuote(5);
    await page.settle();
    return page;
}
const closing = (t, page) => { t.after(() => page.w.close()); return page; };

test('an opened quote shows the agreed event, not the catalogue of today', async t => {
    const page = closing(t, await openQuote());
    assert.equal(page.$('#gradKidsCount').value, '27', '27 children do not become 15');
    assert.match(page.sum(), /25 125 ₴/);
    assert.equal(page.$('#gradStartTime').value, '12:07');
    assert.equal(page.$('#gradEndTime').value, '12:44');
    assert.equal(page.$('#gradNotes').value, 'Торт о 13:00');
    assert.match(page.$('.grad-customer-linked').textContent, /Тестова Клієнтка/);
    assert.match(page.$('.grad-services-grid').textContent, /Паперова дискотека[\s\S]*Уже немає в каталозі/);
    assert.match(page.$('.grad-timeline').textContent, /Паперова дискотека — 17 хв/);
    assert.match(page.$('.grad-price-notice').textContent, /Анімація 480 ₴, у каталозі 500 ₴/);
    assert.equal(page.button('Скасувати зміни'), undefined, 'nothing is changed by opening');
    assert.equal(page.button('Усе збережено').disabled, true);
});

test('a changed note is the only thing that is sent, into the same quote', async t => {
    const page = closing(t, await openQuote());
    const before = { ...page.saved.get(5) };
    page.type('#gradNotes', 'Торт о 14:00');
    await page.press('Зберегти зміни');
    const { path: address, body } = page.last('PUT', /quotes/);
    assert.equal(address, '/graduation/quotes/5');
    assert.deepEqual(body, { notes: 'Торт о 14:00', updatedAt: before.updatedAt });
    assert.equal(page.count('POST', /quotes/), 0, 'no second quote');
    assert.match(page.sum(), /25 125 ₴/);
    assert.deepEqual(page.notices.at(-1), ['success', 'Зміни в кошику GRAD-2026-005 збережено']);
    assert.equal(page.button('Усе збережено').disabled, true);
});

test('a changed composition keeps agreed prices and unknown fields of the positions', async t => {
    const page = closing(t, await openQuote());
    page.w.GradPage.toggleService(3);
    await page.press('Зберегти зміни');
    const { body } = page.last('PUT', /quotes/);
    assert.deepEqual(body.selectedServices, [
        { serviceId: 1, name: 'Вхід', price: 10 },
        { serviceId: 2, name: 'Анімація', price: 480, note: 'разом із шоу' },
        { serviceId: 3, name: 'Шоу Бульбашок', price: 400 },
        { serviceId: 9, name: 'Паперова дискотека', price: 449.45 }
    ]);
    assert.equal(body.kidsCount, 27);
    assert.equal(Math.round(body.totalAll * 100) / 100, 27 * (480 + 400 + 449.45) + 30);
    assert.equal('customerId' in body, false, 'what did not change is not sent');
    page.w.GradPage.useCatalogPrices();
    await page.press('Зберегти зміни');
    assert.deepEqual(page.last('PUT', /quotes/).body.selectedServices.map(item => item.price), [10, 500, 400, 449.45], 'new prices only on request');
});

test('a moved start moves the agreed programme with its order', async t => {
    const page = closing(t, await openQuote());
    page.type('#gradStartTime', '15:00');
    assert.equal(page.$('#gradEndTime').value, '15:37');
    await page.press('Зберегти зміни');
    assert.deepEqual(page.last('PUT', /quotes/).body.serviceTiming.map(item => [item.serviceId, item.startTime, item.endTime, item.durationMin]),
        [[9, '15:00', '15:17', 17], [2, '15:17', '15:37', 20]]);
});

test('an interrupted first save is repeated as the same quote', async t => {
    const page = closing(t, await openPage());
    page.w.GradPage.toggleService(2);
    page.type('#gradKidsCount', '27');
    page.answers.push({ method: 'POST', path: /quotes$/, answer: LOST });
    await page.press('Створити кошик');
    assert.match(page.$('#gradQuoteMessage').textContent, /Немає підтвердження[\s\S]*другого кошика не буде/);
    assert.equal(page.$('#gradQuoteMessage').getAttribute('role'), 'alert');
    const first = page.last('POST', /quotes$/).body;
    page.type('#gradNotes', 'Дописано після обриву');
    await page.press('Створити кошик');
    const second = page.last('POST', /quotes$/).body;
    assert.deepEqual(second, first, 'the same key and the same content');
    assert.deepEqual(Object.keys(page.last('PUT', /quotes/).body).sort(), ['notes', 'updatedAt'], 'the later change goes into this quote');
    assert.equal(page.saved.size, 1);
    page.w.GradPage.toggleService(3);
    await page.press('Зберегти зміни');
    assert.equal(page.count('POST', /quotes$/), 2);
    await page.press('Створити копію');
    assert.notEqual(page.last('POST', /quotes$/).body.requestId, first.requestId, 'a copy is a new intention');
    assert.equal(page.saved.size, 2);
});

test('a double click saves once', async t => {
    const page = closing(t, await openPage());
    page.w.GradPage.toggleService(2);
    let release;
    page.answers.push({ method: 'POST', path: /quotes$/, answer: () => new Promise(resolve => { release = resolve; }) });
    page.button('Створити кошик').click();
    page.w.GradPage.saveQuote();
    page.w.GradPage.copyQuote();
    assert.equal(page.button('Зберігаємо…').disabled, true);
    release({ id: 200, quoteNumber: 'GRAD-2026-200', status: 'draft', updatedAt: '2026-12-30T10:00:00.000Z' });
    await page.settle();
    assert.equal(page.count('POST', /quotes$/), 1);
});

test('a change made in another tab is shown and nothing typed here is lost', async t => {
    const page = closing(t, await openQuote());
    page.type('#gradNotes', 'Моя примітка');
    Object.assign(page.saved.get(5), { kidsCount: 30, totalAll: 27915, updatedAt: '2026-12-29T12:00:00.000Z' });
    page.answers.push({ method: 'PUT', path: /quotes/, answer: refusal(409, 'graduation_quote_changed', 'Кошик уже змінили') });
    await page.press('Зберегти зміни');
    assert.match(page.$('#gradQuoteMessage').textContent, /уже змінили в іншому вікні[\s\S]*30 дітей[\s\S]*Ваші зміни залишилися/);
    assert.equal(page.$('#gradNotes').value, 'Моя примітка');
    assert.equal(page.$('#gradKidsCount').value, '27', 'the other version is not mixed in silently');
    assert.ok(page.button('Створити копію'));
    page.confirm = false;
    await page.press('Відкрити чинну версію');
    assert.equal(page.$('#gradNotes').value, 'Моя примітка', 'leaving is a decision of the manager');
    page.confirm = true;
    await page.press('Відкрити чинну версію');
    assert.equal(page.$('#gradKidsCount').value, '30');
    assert.equal(page.$('#gradNotes').value, 'Торт о 13:00');
});

test('unsaved work survives a refresh and belongs to one person in one company', async t => {
    const page = closing(t, await openQuote());
    page.type('#gradNotes', 'Чернетка до оновлення');
    page.type('#gradDiscount', '150', ['input']);
    const storage = page.storage();
    const again = closing(t, await openPage({ quotes: [agreedQuote()], storage }));
    assert.equal(again.$('#gradNotes').value, 'Чернетка до оновлення');
    assert.equal(again.$('#gradDiscount').value, '150', 'even a value that is not accepted yet');
    assert.match(again.$('.grad-quote-state').textContent, /GRAD-2026-005/);
    again.type('#gradDiscount', '0');
    await again.press('Зберегти зміни');
    assert.equal(again.last('PUT', /quotes/).path, '/graduation/quotes/5', 'still the same quote');

    const other = closing(t, await openPage({ storage, user: { id: 4, username: 'manager.two' } }));
    assert.equal(other.$('#gradNotes').value, '');
    assert.equal(Object.keys(other.storage()).some(key => key.endsWith(':3')), false, 'the work of the previous person is removed');
});

test('a refresh warns when the opened quote was changed meanwhile', async t => {
    const page = closing(t, await openQuote());
    const newer = agreedQuote({ kidsCount: 30, updatedAt: '2026-12-29T12:00:00.000Z' });
    const clean = closing(t, await openPage({ quotes: [newer], storage: page.storage() }));
    assert.equal(clean.$('#gradKidsCount').value, '30', 'without own changes the page simply shows the current version');
    page.type('#gradNotes', 'Мої правки');
    const edited = closing(t, await openPage({ quotes: [newer], storage: page.storage() }));
    assert.equal(edited.$('#gradNotes').value, 'Мої правки');
    assert.match(edited.$('#gradQuoteMessage').textContent, /уже змінили в іншому вікні/);
});

test('a repeated announcement of the same person does not erase typed work, another company does', async t => {
    const page = closing(t, await openPage());
    page.type('#gradNotes', 'Почав друкувати одразу');
    const field = page.$('#gradNotes');
    const requests = page.sent.length;
    for (const name of ['app:user-changed', 'crmBusinessContextChanged', 'permissions:lifecycle']) page.w.dispatchEvent(new page.w.Event(name));
    await page.settle();
    assert.equal(page.$('#gradNotes'), field, 'the same field, with the cursor in it');
    assert.equal(page.sent.length, requests, 'nothing is loaded again');
    page.w.getPermissionLifecycle = () => ({ status: 'loading' });
    page.rights = {};
    page.w.dispatchEvent(new page.w.Event('permissions:lifecycle'));
    await page.settle();
    assert.equal(page.$('#gradNotes'), field, 'rights that are being checked are not a refusal');
    page.w.getPermissionLifecycle = () => ({ status: 'ready' });
    page.rights = { view_revenue: true, export_data: true };
    page.business = 'other_company';
    page.w.dispatchEvent(new page.w.Event('crmBusinessContextChanged'));
    await page.settle();
    assert.equal(page.$('#gradNotes').value, '');
    assert.equal(page.sent.at(-1).business, 'other_company');
    page.business = 'event_genix';
    page.w.dispatchEvent(new page.w.Event('crmBusinessContextChanged'));
    await page.settle();
    assert.equal(page.$('#gradNotes').value, 'Почав друкувати одразу', 'the work waits in its own company');
});

test('a redraw keeps the pressed button and the edited field', async t => {
    const page = closing(t, await openPage());
    page.w.GradPage.toggleService(2);
    const button = page.button('Створити кошик');
    const field = page.$('#gradKidsCount');
    field.focus();
    page.type('#gradKidsCount', '27');
    assert.equal(page.button('Створити кошик'), button);
    assert.equal(page.w.document.activeElement, field);
    assert.match(page.sum(), /13 530 ₴/);
    button.click();
    await page.settle();
    assert.equal(page.last('POST', /quotes$/).body.kidsCount, 27);
});

test('an unfinished client search is not saved as "no client"', async t => {
    const page = closing(t, await openPage());
    page.w.GradPage.toggleService(2);
    page.type('#gradCustomerSearch', 'Тестова');
    await page.press('Створити кошик');
    assert.equal(page.count('POST', /quotes$/), 0);
    assert.match(page.$('#gradQuoteMessage').textContent, /Виберіть клієнта зі списку/);
    page.w.GradPage.selectCustomer(41, 'Тестова Клієнтка', '+380000000041');
    await page.press('Створити кошик');
    assert.equal(page.last('POST', /quotes$/).body.customerId, 41);
});

test('client search tells an empty result, a refusal and an outage apart', async t => {
    const page = closing(t, await openPage());
    const answers = [[], refusal(403, 'forbidden', 'Forbidden'), refusal(503, null, 'Service unavailable'), LOST,
        [{ id: 41, name: 'Тестова <b>Клієнтка</b>', phone: '+380000000041' }]];
    const texts = [];
    for (const answer of answers) {
        page.answers.push({ method: 'GET', path: /customers\/search/, answer });
        page.type('#gradCustomerSearch', 'Тестова ' + texts.length, ['input']);
        await page.settle(320);
        texts.push(page.$('#gradCustomerResults').textContent.trim().replace(/\s+/g, ' '));
    }
    assert.match(texts[0], /Нікого не знайдено/);
    assert.match(texts[1], /закрито/);
    assert.match(texts[2], /не відповідає/);
    assert.equal(texts[3], texts[2]);
    assert.equal(texts[4], 'Тестова <b>Клієнтка</b> +380000000041');
    page.$('.grad-customer-option').click();
    assert.match(page.$('.grad-customer-linked').textContent, /Тестова <b>Клієнтка<\/b> · \+380000000041/);
    page.w.GradPage.removeCustomer();
    assert.equal(page.$('.grad-customer-linked').hidden, true);
});

test('a booked quote is not edited behind its booking', async t => {
    const booking = { id: 'BK-2027-0001', status: 'confirmed', date: '2027-06-12', time: '12:07', duration: 37, room: 'Зала QA' };
    const page = closing(t, await openQuote({ status: 'booked', bookingId: booking.id, booking }));
    assert.match(page.$('#gradQuoteMessage').textContent, /Заброньовано: 12\.06\.2027, 12:07, Зала QA/);
    assert.equal(page.button('Відкрити бронювання').getAttribute('href'), '/?date=2027-06-12&open=booking-details&booking=BK-2027-0001');
    page.type('#gradNotes', 'Інший варіант');
    assert.equal(page.button('Зберегти зміни'), undefined);
    assert.equal(await page.w.GradPage.saveQuote(), null);
    assert.equal(page.count('PUT', /quotes/), 0);
    await page.press('Створити копію');
    assert.equal(page.last('POST', /quotes$/).body.notes, 'Інший варіант');
    assert.equal(page.saved.get(5).notes, 'Торт о 13:00');
});

test('the list shows the real state and changes it with the version on the screen', async t => {
    const cancelled = { id: 'BK-1', status: 'cancelled', date: '2027-06-01', time: '12:00', room: 'Зала QA' };
    const page = closing(t, await openPage({ quotes: [agreedQuote(), agreedQuote({ id: 6, quoteNumber: 'GRAD-2026-006', status: 'booked', bookingId: null }),
        agreedQuote({ id: 7, quoteNumber: 'GRAD-2026-007', status: 'booked', bookingId: 'BK-1', booking: cancelled }),
        agreedQuote({ id: 8, quoteNumber: 'GRAD-2026-008', status: 'cancelled' })] }));
    page.$('.grad-tab[data-tab="quotes"]').click();
    await page.settle();
    const row = id => page.$(`#gradQuote${id}`);
    assert.match(row(6).textContent, /Бронювання не створено/);
    assert.match(row(7).textContent, /Бронювання скасовано/);
    for (const id of [5, 6, 7]) assert.match(row(id).textContent, /Забронювати/);
    assert.doesNotMatch(row(8).querySelector('.grad-quote-actions').textContent, /Забронювати/);

    const select = row(5).querySelector('select');
    select.value = 'approved';
    select.dispatchEvent(new page.w.Event('change', { bubbles: true }));
    await page.settle();
    assert.deepEqual(page.last('PATCH', /status/).body, { status: 'approved', updatedAt: '2026-12-29T10:00:00.001Z' });
    page.confirm = false;
    const again = row(5).querySelector('select');
    again.value = 'cancelled';
    again.dispatchEvent(new page.w.Event('change', { bubbles: true }));
    await page.settle();
    assert.equal(page.count('PATCH', /status/), 1, 'cancelling is confirmed first');
    assert.equal(row(5).querySelector('select').value, 'approved');
    page.w.GradPage.filterQuotes('sent');
    assert.match(page.$('#gradQuotesEmpty').textContent, /З таким статусом кошиків немає/);
});

test('a failed list keeps a way to repeat it', async t => {
    const page = closing(t, await openPage({ quotes: [agreedQuote()] }));
    page.answers.push({ method: 'GET', path: /quotes$/, answer: refusal(503, null, 'Service unavailable') });
    page.$('.grad-tab[data-tab="quotes"]').click();
    await page.settle();
    assert.match(page.$('#gradContent [role=alert]').textContent, /Не вдалося завантажити кошики/);
    await page.press('Повторити');
    assert.ok(page.$('#gradQuote5'));
});

test('a shared link opens a new selection once and never over unsaved work without a question', async t => {
    const url = 'http://localhost/graduation?svc=2,3&kids=27&disc=10';
    const page = closing(t, await openPage({ url }));
    assert.equal(page.$('#gradKidsCount').value, '27');
    assert.equal(page.$('#gradDiscount').value, '10');
    assert.equal(page.w.location.search, '', 'a refresh keeps what the manager changed later');
    const draft = closing(t, await openQuote());
    draft.type('#gradNotes', 'Не загубіть');
    const kept = closing(t, await openPage({ url, storage: draft.storage(), quotes: [agreedQuote()] }));
    assert.equal(kept.question.includes('незбережені зміни'), true);
    assert.equal(kept.$('#gradNotes').value, '', 'the manager agreed');
});

test('a package keeps the number of children and its own prices', async t => {
    const page = closing(t, await openPage());
    page.type('#gradKidsCount', '27');
    page.w.GradPage.switchTab('packages');
    assert.equal(page.$('#gradPkgKids').value, '27');
    page.type('#gradPkgKids', '30');
    await page.press('Обрати пакет');
    assert.equal(page.$('#gradKidsCount').value, '30');
    assert.match(page.sum(), /13 530 ₴/);
    await page.press('Створити кошик');
    const { body } = page.last('POST', /quotes$/);
    assert.equal(body.packageId, 7);
    assert.deepEqual(body.selectedServices.map(item => item.price), [10, 450]);
    page.w.GradPage.toggleService(3);
    await page.press('Зберегти зміни');
    assert.equal(page.last('PUT', /quotes/).body.packageId, 7, 'an addition is still this package');
    page.w.GradPage.toggleService(2);
    await page.press('Зберегти зміни');
    assert.equal(page.last('PUT', /quotes/).body.packageId, null, 'without its part it is not');
});

const OPTIONS = {
    quoteId: 5, program: { duration: 37, endTime: '12:44' }, event: { date: '2027-06-12', time: '12:07', endTime: '12:44', duration: 37 }, issue: null,
    rooms: [{ id: 'room-1', name: 'Зала <1>', capacity: 30, free: true, tooSmall: false, busy: [] },
        { id: 'room-2', name: 'Зала 2', capacity: 20, free: false, tooSmall: true, busy: [{ time: '12:00', endTime: '14:00' }] }],
    hosts: [{ id: 'host-1', name: 'Ведучий QA', shift: '10:00–20:00', free: true, busyFrom: null }, { id: 'host-2', name: 'Зайнята QA', shift: null, free: false, busyFrom: '12:30' }]
};

async function openBooking(options = OPTIONS, fields = {}) {
    const page = await openQuote(fields);
    page.answers.push({ method: 'GET', path: /booking-options/, answer: options });
    await page.press('📅 Забронювати');
    await page.settle(20);
    page.dialog = page.$('#gradBookingDialog');
    page.field = name => page.dialog.querySelector(`[name="${name}"]`);
    page.issue = () => page.dialog.querySelector('[data-issue]').textContent;
    page.terms = () => page.dialog.querySelector('[data-terms]').textContent.trim().replace(/\s+/g, ' ');
    page.submit = async () => {
        page.dialog.querySelector('form').dispatchEvent(new page.w.Event('submit', { cancelable: true }));
        await page.settle(20);
    };
    return page;
}

test('booking asks for a free room and says who leads', async t => {
    const page = closing(t, await openBooking());
    assert.equal(page.terms(), '27 дітей · 25 125 ₴ · Тестова Клієнтка');
    assert.equal(page.field('date').value, '2027-06-12');
    assert.deepEqual([...page.field('room').options].map(item => [item.text, item.disabled]),
        [['Виберіть кімнату', false], ['Зала <1> · місць: 30', false], ['Зала 2 · місць: 20 · зайнята 12:00–14:00 · замала для 27 дітей', true]]);
    assert.deepEqual([...page.field('host').options].map(item => [item.text, item.disabled]),
        [['Виберіть ведучого', false], ['Призначити пізніше', false], ['Ведучий QA · 10:00–20:00', false], ['Зайнята QA · має подію о 12:30', true]]);
    assert.equal(page.field('room').value, '', 'no room is chosen for the manager');
    assert.equal(page.field('host').value, '', 'an event without a host is a decision');
    page.field('room').value = 'room-1';
    page.field('host').value = 'later';
    const booking = { id: 'BK-2027-0001', status: 'confirmed', date: '2027-06-12', time: '12:07', duration: 37, room: 'Зала <1>' };
    page.answers.push({ method: 'POST', path: /booking$/, answer: request => {
        Object.assign(page.saved.get(5), { status: 'booked', booking, updatedAt: '2026-12-30T10:00:00.000Z' });
        return { success: true, bookingId: booking.id, quoteNumber: 'GRAD-2026-005', replayed: false, quote: { booking }, sent: request.body };
    } });
    await page.submit();
    assert.deepEqual(page.last('POST', /booking$/).body, {
        date: '2027-06-12', time: '12:07', endTime: '12:44', room: 'Зала <1>', roomResourceId: 'room-1', lineId: null,
        confirmedPastDate: null, updatedAt: '2026-12-29T10:00:00.001Z'
    });
    assert.equal(page.$('#gradBookingDialog'), null);
    assert.match(page.$('#gradQuoteMessage').textContent, /Заброньовано: 12\.06\.2027, 12:07, Зала <1>/);
});

test('booking keeps the choices after a refusal and offers what is free now', async t => {
    const page = closing(t, await openBooking());
    page.field('room').value = 'room-1';
    page.field('host').value = 'host-1';
    const taken = { ...OPTIONS, rooms: [{ ...OPTIONS.rooms[0], free: false, busy: [{ time: '12:00', endTime: '13:00' }] }, { ...OPTIONS.rooms[1], free: true, busy: [] }] };
    page.answers.push({ method: 'POST', path: /booking$/, answer: refusal(409, 'graduation_room_busy', 'Кімната зайнята') },
        { method: 'GET', path: /booking-options/, answer: taken });
    await page.submit();
    assert.match(page.issue(), /Кімната «Зала <1>» зайнята о цій порі/);
    assert.equal(page.field('room').value, '');
    assert.equal(page.field('host').value, 'host-1', 'the host stays chosen');
    assert.equal(page.field('time').value, '12:07');

    page.field('room').value = 'room-2';
    page.answers.push({ method: 'POST', path: /booking$/, answer: LOST });
    await page.submit();
    assert.match(page.issue(), /Немає підтвердження[\s\S]*другого бронювання не буде/);
    assert.equal(page.field('room').value, 'room-2');
    const first = page.last('POST', /booking$/).body;
    page.answers.push({ method: 'POST', path: /booking$/, answer: refusal(409, 'graduation_quote_already_booked', 'Цей кошик уже заброньовано', { bookingId: 'BK-9', date: '2027-06-20' }) });
    await page.submit();
    assert.deepEqual(page.last('POST', /booking$/).body, first);
    assert.equal(page.dialog.querySelector('[type=submit]').hidden, true);
    assert.equal(page.dialog.querySelector('[data-booked]').getAttribute('href'), '/?date=2027-06-20&open=booking-details&booking=BK-9');
});

test('booking follows a quote that was changed meanwhile only after a second look', async t => {
    const page = closing(t, await openBooking());
    page.field('room').value = 'room-1';
    page.field('host').value = 'later';
    Object.assign(page.saved.get(5), { kidsCount: 30, totalAll: 27915.5, updatedAt: '2026-12-30T09:00:00.000Z' });
    page.answers.push({ method: 'POST', path: /booking$/, answer: refusal(409, 'graduation_quote_changed', 'Кошик уже змінили') },
        { method: 'GET', path: /booking-options/, answer: OPTIONS });
    await page.submit();
    assert.equal(page.terms(), '30 дітей · 27 915,50 ₴ · Тестова Клієнтка У бронюванні сума записується без копійок: 27 916 ₴.');
    assert.match(page.issue(), /щойно змінили/);
    assert.equal(page.field('room').value, 'room-1');
    page.answers.push({ method: 'POST', path: /booking$/, answer: refusal(409, 'graduation_booking_past', 'Ця дата вже минула.', { confirmable: true }) },
        { method: 'GET', path: /booking-options/, answer: { ...OPTIONS, event: null, issue: { error: 'Ця дата вже минула.', details: { confirmable: true } } } });
    await page.submit();
    assert.equal(page.last('POST', /booking$/).body.updatedAt, '2026-12-30T09:00:00.000Z');
    assert.equal(page.dialog.querySelector('[data-past]').hidden, false);
    page.field('past').checked = true;
    page.answers.push({ method: 'POST', path: /booking$/, answer: refusal(500, null, 'x') });
    await page.submit();
    assert.equal(page.last('POST', /booking$/).body.confirmedPastDate, '2027-06-12');
});

test('unsaved changes are saved before booking and never dropped from the list', async t => {
    const page = closing(t, await openQuote());
    page.type('#gradNotes', 'Ще не збережено');
    page.$('.grad-tab[data-tab="quotes"]').click();
    await page.settle();
    page.$('#gradQuote5 .grad-btn-book').click();
    await page.settle();
    assert.equal(page.$('#gradBookingDialog'), null);
    assert.equal(page.$('#gradNotes').value, 'Ще не збережено');
    assert.match(page.$('#gradQuoteMessage').textContent, /Спершу збережіть або скасуйте зміни/);
    page.answers.push({ method: 'GET', path: /booking-options/, answer: OPTIONS });
    await page.press('📅 Забронювати');
    assert.equal(page.last('PUT', /quotes/).body.notes, 'Ще не збережено');
    assert.ok(page.$('#gradBookingDialog'));
});
