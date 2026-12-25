'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '..');
const program = (id, name, category, extra = {}) => ({
    id, name, label: name, code: id, category, domain: 'program', kitchenType: null, businessContext: 'event_genix',
    icon: '🎈', price: 100, duration: 60, hosts: 1, isActive: true, availabilityStatus: 'active', ...extra
});
const SERVER_CATEGORIES = [
    { key: 'animation', name: 'Анімація', sortOrder: 10, isActive: true, isBuiltIn: true, isKnown: true, productCount: 1, activeProductCount: 1 },
    { key: 'paperove', name: 'Паперове', sortOrder: 20, isActive: true, isBuiltIn: false, isKnown: true, productCount: 1, activeProductCount: 1 },
    { key: 'porozhnia', name: 'Порожня', sortOrder: 30, isActive: false, isBuiltIn: false, isKnown: true, productCount: 0, activeProductCount: 0 }
];

function harness(products, { hash = '#programs', confirm = true } = {}) {
    const dom = new JSDOM(fs.readFileSync(path.join(root, 'programs.html'), 'utf8'), { url: `http://localhost/programs${hash}`, runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window, calls = [], notifications = [];
    w.HTMLElement.prototype.scrollIntoView = () => {};
    w.scrollTo = () => {};
    w.eval(fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8'));
    w.AppState = { currentUser: { role: 'creator' } };
    w.getUserRole = () => 'creator'; w.canAccess = () => true; w.resolveCapability = () => ({ allowed: true });
    w.CrmBusinessContext = { normalize: value => value || 'event_genix', current: () => 'event_genix', scope: () => ({ mode: 'single', activeContext: 'event_genix' }), isReadOnly: () => false };
    w.formatPrice = value => `${value} ₴`;
    w.showNotification = (message, type) => notifications.push({ message, type });
    w.EventCards = { renderEventCardImage: () => '' };
    w.confirmModal = async message => { calls.push(['CONFIRM', message]); return w.confirmAnswer; };
    w.confirmAnswer = confirm;
    w.apiGetProduct = async id => products.find(product => product.id === id);
    w.apiGetProducts = async () => products;
    w.warehouse = { items: [], lowStockCount: 0 };
    w.apiGetWarehouse = async () => w.warehouse;
    w.reply = { success: true, categories: SERVER_CATEGORIES };
    w.apiCall = async (method, url, body) => { calls.push([method, url, body]); return w.reply; };
    for (const file of ['js/category-look.js', 'js/category-look-picker.js']) w.eval(fs.readFileSync(path.join(root, file), 'utf8'));
    vm.runInContext(fs.readFileSync(path.join(root, 'js/programs-page.js'), 'utf8').replace("document.addEventListener('DOMContentLoaded', initPage);", ''), dom.getInternalVMContext());
    w.fixture = products;
    w.eval("allProducts=fixture; activeProductTab='programs'; productsLoadState='ready';");
    const cards = () => [...w.document.querySelectorAll('#programsPanel [data-id]')].map(node => node.dataset.id);
    return { w, calls, notifications, cards, $: id => w.document.getElementById(id), close: () => { w.dispatchEvent(new w.PageTransitionEvent('pagehide')); w.close(); } };
}

test('categories from the server drive the tabs and the form; an unknown key stays visible', async () => {
    const h = harness([program('a', 'Лабубу', 'animation'), program('b', 'Диско', 'paperove'), program('c', 'Старе', 'legacy')]);
    try {
        assert.equal(await h.w.loadProductCategories(), true);
        h.w.renderProducts();
        assert.deepEqual(h.cards().sort(), ['a', 'b', 'c']);
        const values = [...h.$('pf-category').options].map(option => option.value);
        assert.ok(values.includes('paperove'));
        assert.equal(values.includes('porozhnia'), false, 'a switched-off category is not offered for a new product');
        h.w.renderProductCategoryOptions('porozhnia');
        assert.equal(h.$('pf-category').value, 'porozhnia', 'a product keeps its switched-off category');
        assert.match(h.w.document.body.textContent, /legacy/);
    } finally { h.close(); }
});

test('#animation and the old #animations open the same category', () => {
    const h = harness([]);
    try {
        assert.equal(h.w.productCategoryIdFromHash('#animation'), 'animation');
        assert.equal(h.w.productCategoryIdFromHash('#animations'), 'animation');
    } finally { h.close(); }
});

test('search stays in the open category, counts matches and says where it looked', () => {
    const h = harness([program('a', 'Лабубу', 'animation'), program('b', 'Диско', 'show')]);
    try {
        h.w.eval("currentCategory='show'; productSearchQuery='лаб'; renderProducts();");
        assert.deepEqual(h.cards(), []);
        assert.match(h.$('programsPanel').textContent, /Нічого не знайдено за «лаб» у «Шоу»/);
        h.w.eval("currentCategory='all'; productSearchQuery=' ЛАБ '; renderProducts();");
        assert.deepEqual(h.cards(), ['a']);
        assert.equal(h.$('productSearchCount').textContent, 'Знайдено: 1');
        h.w.eval("productSearchQuery='такого немає'; renderProducts();");
        assert.deepEqual(h.cards(), []);
    } finally { h.close(); }
});

test('moving a category sends the whole new order', async () => {
    const h = harness([]);
    try {
        await h.w.loadProductCategories();
        h.w.renderProductCategoryManager();
        h.calls.length = 0;
        await h.w.handleProductCategoryAction(h.w.document.querySelector('[data-category-key="paperove"] [data-category-action="up"]'));
        assert.equal(h.calls[0][0], 'PUT');
        assert.match(h.calls[0][1], /\/products\/categories\/order/);
        assert.deepEqual([...h.calls[0][2].keys].slice(0, 2), ['paperove', 'animation']);
    } finally { h.close(); }
});

test('a failed category save is shown and the list stays', async () => {
    const h = harness([]);
    try {
        await h.w.loadProductCategories();
        h.w.renderProductCategoryManager();
        h.w.reply = { success: false, error: 'Категорія «Шоу» вже є' };
        await h.w.handleProductCategoryAction(h.w.document.querySelector('[data-category-key="paperove"] [data-category-action="toggle"]'));
        assert.equal(h.$('productCategoriesStatus').textContent, 'Категорія «Шоу» вже є');
        assert.equal(h.w.document.querySelectorAll('#productCategoriesList [data-category-key]').length, 3);
        assert.equal(h.w.document.querySelector('[data-category-key="paperove"] [data-category-action="toggle"]').disabled, false);
    } finally { h.close(); }
});

test('an icon and a colour are previewed first and saved together', async () => {
    const h = harness([]);
    try {
        await h.w.loadProductCategories();
        h.w.renderProductCategoryManager();
        const row = () => h.w.document.querySelector('[data-category-key="paperove"]');
        const act = action => h.w.handleProductCategoryAction(row().querySelector(`[data-category-action="${action}"]`));
        const pick = (type, value) => {
            const input = row().querySelector(`[name="category-look-${type}"][value="${value}"]`);
            input.checked = true;
            input.dispatchEvent(new h.w.Event('change', { bubbles: true }));
        };
        h.calls.length = 0;
        await act('look');
        assert.equal(row().querySelector('[data-category-action="look"]').getAttribute('aria-expanded'), 'true');
        assert.equal(h.w.document.querySelectorAll('[name="category-look-icon"]').length, 43);
        assert.equal(row().querySelector('[name="category-look-color"]:checked').value, 'gray', 'the default look is marked');
        row().querySelector('[data-look-group="Їжа"]').click();
        const shown = [...row().querySelectorAll('.category-look-icon')].filter(label => !label.hidden);
        assert.ok(shown.length > 0 && shown.length < 43);
        pick('icon', 'rocket');
        pick('color', 'red');
        assert.ok(row().querySelector('.category-look-editor').classList.contains('category-look--red'), 'the preview follows the choice');
        assert.deepEqual(h.calls, [], 'nothing is saved before the button');

        h.w.reply = { success: false, error: 'Немає зв’язку' };
        assert.equal(await act('look-save'), false);
        assert.equal(row().querySelector('[name="category-look-icon"]:checked').value, 'rocket', 'a failed save keeps the choice');

        h.w.reply = { success: true, categories: SERVER_CATEGORIES.map(item => (item.key === 'paperove' ? { ...item, icon: 'rocket', color: 'red' } : item)) };
        h.calls.length = 0;
        assert.equal(await act('look-save'), true);
        assert.equal(h.calls[0][0], 'PUT');
        assert.match(h.calls[0][1], /\/products\/categories\/paperove/);
        assert.deepEqual({ ...h.calls[0][2] }, { icon: 'rocket', color: 'red' });
        assert.equal(h.w.document.querySelector('.category-look-editor'), null);
        assert.ok(row().querySelector('.product-category-look .category-look--red'));

        await act('look');
        row().querySelector('[data-look-default]').click();
        assert.equal(row().querySelector('[name="category-look-color"]:checked').value, 'gray');
        await act('look-cancel');
        assert.equal(h.calls.length, 1, 'cancel saves nothing');
    } finally { h.close(); }
});

test('an unavailable warehouse is an error, never an empty list; a retry recovers', async () => {
    const h = harness([]);
    try {
        await assert.rejects(h.w.requireProductWarehouse());
        assert.equal(h.w.eval('productWarehouseItemsLoaded'), false);
        h.w.warehouse = { success: true, items: [{ id: 7, name: 'Сир' }] };
        assert.equal((await h.w.requireProductWarehouse()).length, 1);
        assert.equal(h.w.eval('productWarehouseLoadFailed'), false);
    } finally { h.close(); }
});

test('a changed program form asks before closing; an untouched one closes at once', async () => {
    const h = harness([program('a', 'Лабубу', 'animation')], { confirm: false });
    try {
        h.w.renderProducts();
        await h.w.openProductForm('a');
        await h.w.closeProductForm();
        assert.equal(h.calls.filter(call => call[0] === 'CONFIRM').length, 0);
        assert.ok(h.$('productForm').matches('.hidden, [hidden], [style*="none"]'));

        await h.w.openProductForm('a');
        h.$('pf-name').value = 'Нова назва';
        h.$('pf-name').dispatchEvent(new h.w.Event('input', { bubbles: true }));
        await h.w.closeProductForm();
        assert.equal(h.calls.filter(call => call[0] === 'CONFIRM').length, 1);
        assert.equal(h.$('productForm').matches('.hidden, [hidden], [style*="none"]'), false);
        assert.equal(h.$('pf-name').value, 'Нова назва');

        h.w.confirmAnswer = true;
        await h.w.closeProductForm();
        assert.ok(h.$('productForm').matches('.hidden, [hidden], [style*="none"]'));
    } finally { h.close(); }
});

test('a deactivated product can be brought back; a refusal is shown', async () => {
    const h = harness([program('a', 'Лабубу', 'animation', { isActive: false })]);
    try {
        h.w.eval('showInactiveProducts = true; renderProducts();');
        assert.deepEqual(h.cards(), ['a']);
        h.w.reply = { success: false, error: 'Такий продукт уже є' };
        assert.equal(await h.w.restoreProduct('a'), false);
        assert.equal(h.notifications.at(-1).message, 'Такий продукт уже є');
        h.w.reply = { success: true, product: program('a', 'Лабубу', 'animation') };
        assert.equal(await h.w.restoreProduct('a'), true);
        assert.match(h.calls.at(-1)[1], /\/products\/a\/restore/);
        assert.equal(h.w.eval('allProducts[0].isActive'), true);
    } finally { h.close(); }
});
