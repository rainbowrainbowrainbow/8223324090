'use strict';

/** The graduation page in jsdom with a small server behind it. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../../js/graduation.js'), 'utf8');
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
async function openPage({ quotes = [], storage = {}, user = { id: 3, username: 'manager.one' }, url = 'http://localhost/graduation', catalogue = null, beforeStart = null } = {}) {
    const dom = new JSDOM(`<button class="grad-tab" data-tab="constructor"></button><button class="grad-tab" data-tab="quotes"></button><button class="grad-tab" data-tab="diplomas"></button>
        <span id="gradMastDetail"></span><div id="gradContent"></div><div id="notification"></div>`, { url, runScripts: 'dangerously' });
    const w = dom.window;
    const saved = new Map(quotes.map(quote => [quote.id, quote]));
    const page = { dom, w, saved, sent: [], answers: [], notices: [], business: 'event_genix', rights: { view_revenue: true, export_data: true }, confirm: true,
        lists: new Map(), packs: [], form: null, formValues: null };
    let version = 1;
    const next = fields => ({ updatedAt: `2026-12-29T11:00:00.${String(version++).padStart(3, '0')}Z`, ...fields });
    const answer = (method, pathname, body) => {
        // `catalogue` is an editable list: a page that fills its own services reads back what it has written.
        if (catalogue && pathname.startsWith('/graduation/services')) {
            if (method === 'GET') return catalogue.filter(svc => page.withRetired || svc.isActive);
            if (method === 'POST') {
                catalogue.push({ id: 200 + catalogue.length, priceType: 'fixed', isActive: true, ...body });
                return catalogue.at(-1);
            }
            return Object.assign(catalogue.find(svc => svc.id === Number(pathname.split('/')[3])), body);
        }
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
        if (pathname === '/graduation/diploma/template') return { name: 'Тестовий шаблон' };
        if (pathname === '/graduation/child-packs' && method === 'GET') return page.packs;
        const quote = saved.get(Number(pathname.split('/')[3]));
        if (!quote) return refusal(404, 'graduation_quote_not_found', 'Кошик не знайдено.');
        if (method === 'GET' && pathname.endsWith('/children')) return page.lists.get(quote.id) || { pack: null, children: [], summary: { total: 0 } };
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
    // The shared form: it closes only after the server has confirmed the typed values.
    w.formModal = async (title, fields, options) => {
        const typed = { ...Object.fromEntries(fields.map(field => [field.key, field.defaultValue ?? ''])), ...page.formValues };
        page.form = { title, fields, options, typed };
        page.form.result = await options.save(typed);
        return page.form.result?.success === true ? typed : null;
    };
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
    await beforeStart?.(page);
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

module.exports = { openPage, openQuote, agreedQuote, closing, refusal, LOST, SERVICES, RETIRED, PACKAGES };
