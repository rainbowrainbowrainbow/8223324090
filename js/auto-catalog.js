/**
 * js/auto-catalog.js — catalogs assembled from live CRM prices.
 *
 * The server returns the current items for a catalog type; this file lays them
 * out on A4 pages over a seasonal picture, the same way certificates do.
 */
(function() {
    const CATALOGS = [
        { id: 'programs', icon: '🎉', title: 'Розважальні програми', note: 'Загальний: усі програми з цінами', template: 'price', source: '«Продукти» → «Програми»' },
        { id: 'pinata', icon: '🎊', title: 'Піньяти', note: 'Моделі з фото', template: 'cards', source: 'каталозі піньят' },
        { id: 'costumes', icon: '🦸', title: 'Костюми', note: 'Герої з фото', template: 'cards', source: 'каталозі костюмів або гардеробі команди' },
        { id: 'cakes', icon: '🎂', title: 'Торти', note: 'Смаки з фото й ціною', template: 'showcase', source: '«Продукти» → «Торти»' },
        { id: 'menu', icon: '🍽️', title: 'Меню', note: 'Страви за розділами', template: 'cards', source: '«Продукти» → «Меню»' }
    ];
    // rowHeight is in millimetres and must match .ac-row heights in css/auto-catalog.css.
    const TEMPLATES = {
        price: { title: 'Прайс', columns: 1, rowHeight: 12 },
        cards: { title: 'Картки', columns: 3, rowHeight: 60 },
        showcase: { title: 'Вітрина', columns: 1, rowHeight: 60 }
    };
    const SEASONS = { winter: 'Зима', spring: 'Весна', summer: 'Літо', autumn: 'Осінь' };
    const HEADING_HEIGHT = 14;
    const FIRST_PAGE_HEIGHT = 138;
    const NEXT_PAGE_HEIGHT = 257;
    const CSS_URL = document.currentScript?.dataset.printCss || 'css/auto-catalog.css';

    const HIDDEN_KEY = 'auto_catalog_hidden:';

    let state = null;
    let requestId = 0;

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, char => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[char]);
    }

    function currentSeason(date = new Date()) {
        const month = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Kyiv', month: 'numeric' }).format(date));
        return ['winter', 'spring', 'summer', 'autumn'][Math.floor((month % 12) / 3)];
    }

    // Hidden ids are kept, not shown ones, so a new product appears without anyone ticking it.
    function readHidden(catalogId) {
        try {
            const ids = JSON.parse(localStorage.getItem(HIDDEN_KEY + catalogId) || '[]');
            return new Set(Array.isArray(ids) ? ids.map(String) : []);
        } catch { return new Set(); }
    }

    function saveHidden() {
        try { localStorage.setItem(HIDDEN_KEY + state.definition.id, JSON.stringify([...state.options.hidden])); }
        catch { /* Private mode: the choice lives until the dialog closes. */ }
    }

    function visibleGroups(catalog, hidden) {
        if (!hidden?.size) return catalog.groups;
        return catalog.groups
            .map(group => ({ ...group, items: group.items.filter(item => !hidden.has(item.id)) }))
            .filter(group => group.items.length);
    }

    function countItems(groups) {
        return groups.reduce((sum, group) => sum + group.items.length, 0);
    }

    // Rows have fixed heights, so the page breaks are the same on screen and on paper.
    function paginate(groups, templateId) {
        const { columns, rowHeight } = TEMPLATES[templateId];
        const pages = [[]];
        let left = FIRST_PAGE_HEIGHT;
        const nextPage = () => { pages.push([]); left = NEXT_PAGE_HEIGHT; };
        groups.forEach(group => {
            let block = null;
            for (let i = 0; i < group.items.length; i += columns) {
                const needed = rowHeight + (block ? 0 : HEADING_HEIGHT);
                if (left < needed) { nextPage(); block = null; }
                if (!block) {
                    block = { title: group.title, categoryKey: group.categoryKey, continued: i > 0, items: [] };
                    pages[pages.length - 1].push(block);
                    left -= HEADING_HEIGHT;
                }
                block.items.push(...group.items.slice(i, i + columns));
                left -= rowHeight;
            }
        });
        return pages;
    }

    function itemImage(catalogId, item, group) {
        if (item.image) {
            const upload = /^\/uploads\/catalog-images\/items\/([a-zA-Z0-9_.-]+\.(?:png|jpe?g|webp))$/.exec(item.image);
            return upload ? { src: `/uploads/catalog-images/cards/768/${upload[1]}`, original: item.image } : { src: item.image };
        }
        const manifest = window.KITCHEN_MENU_IMAGES;
        const kitchen = ['cakes', 'menu'].includes(catalogId) && manifest?.byId?.[item.id];
        if (kitchen) return { src: `${manifest.basePath}${kitchen}`, framed: kitchen.endsWith('.jpg') };
        return ['quest', 'animation', 'show', 'photo', 'masterclass', 'pinata'].includes(group.categoryKey)
            ? { src: `/images/icon-${group.categoryKey}.png` } : null;
    }

    function pictureHtml(catalog, item, group) {
        const image = itemImage(catalog.id, item, group);
        const icon = CATALOGS.find(entry => entry.id === catalog.id).icon;
        return `<div class="ac-picture"><span aria-hidden="true">${icon}</span>${image
            ? `<img src="${escapeHtml(image.src)}"${image.original ? ` data-original="${escapeHtml(image.original)}"` : ''}${image.framed ? ' class="ac-framed"' : ''} alt="">` : ''}</div>`;
    }

    function itemHtml(catalog, item, group, options) {
        const meta = item.meta.length ? `<div class="ac-meta">${escapeHtml(item.meta.join(' · '))}</div>` : '';
        const price = options.prices && item.priceLabel ? `<div class="ac-price${item.priceLabel.length > 16 ? ' ac-price-long' : ''}">${escapeHtml(item.priceLabel)}</div>` : '';
        const description = item.description ? `<p class="ac-description">${escapeHtml(item.description)}</p>` : '';
        const name = `<h4 class="ac-name">${escapeHtml(item.name)}</h4>`;
        if (options.template === 'price') {
            return `<article class="ac-item"><div class="ac-line">${name}${meta}${description}</div><i class="ac-dots"></i>${price}</article>`;
        }
        return `<article class="ac-item">${pictureHtml(catalog, item, group)}<div class="ac-text">${name}${meta}${description}${price}</div></article>`;
    }

    function renderPages(catalog, options) {
        const pages = paginate(visibleGroups(catalog, options.hidden), options.template);
        const company = catalog.company || {};
        const contacts = [company.address, company.phone].filter(Boolean).join(' · ');
        const date = new Date(catalog.generatedAt).toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv' });
        return pages.map((blocks, index) => `<section class="ac-page ac-layout-${options.template} ac-season-${options.season} ac-type-${catalog.id}">
            ${index === 0
                ? `<header class="ac-hero${window.CrmCompany?.seasonArt ? '' : ' ac-hero--plain'}">${window.CrmCompany?.seasonArt ? `<img src="/images/catalog-covers/${options.season}.webp" alt="">` : ''}<div class="ac-hero-text"><strong class="ac-hero-company">${escapeHtml(company.name)}</strong><h2>${escapeHtml(catalog.title)}</h2><p>${escapeHtml(catalog.subtitle)}</p></div></header>`
                : `<header class="ac-head"><strong>${escapeHtml(catalog.title)}</strong><span>${escapeHtml(company.name)}</span></header>`}
            <div class="ac-body">${blocks.map(block => `<h3 class="ac-group">${escapeHtml(block.title)}${block.continued ? ' <small>(продовження)</small>' : ''}</h3>
                <div class="ac-row">${block.items.map(item => itemHtml(catalog, item, block, options)).join('')}</div>`).join('')}</div>
            <footer class="ac-foot"><span>${escapeHtml(contacts)}</span><span>${options.prices ? `Ціни на ${date} · ` : ''}${index + 1} / ${pages.length}</span></footer>
        </section>`).join('');
    }

    // A missing thumbnail falls back to the original, then to the catalog icon.
    function watchImages(root) {
        root.addEventListener('error', event => {
            const image = event.target;
            if (image?.tagName !== 'IMG' || !image.closest('.ac-picture')) return;
            const original = image.dataset.original;
            if (!original) { image.remove(); return; }
            delete image.dataset.original;
            image.src = original;
        }, true);
    }

    function dialog() {
        let element = document.getElementById('autoCatalogDialog');
        if (element) return element;
        element = document.createElement('dialog');
        element.id = 'autoCatalogDialog';
        element.className = 'ac-dialog';
        element.setAttribute('aria-labelledby', 'autoCatalogTitle');
        element.innerHTML = `<div class="ac-toolbar">
                <h3 id="autoCatalogTitle"></h3>
                <button type="button" class="ac-close" data-ac="close" aria-label="Закрити каталог">✕</button>
                <label>Шаблон <select data-ac-option="template">${Object.entries(TEMPLATES).map(([id, item]) => `<option value="${id}">${item.title}</option>`).join('')}</select></label>
                <label>Картинка <select data-ac-option="season">${Object.entries(SEASONS).map(([id, title]) => `<option value="${id}">${title}</option>`).join('')}</select></label>
                <label class="ac-check"><input type="checkbox" data-ac-option="prices"> Ціни</label>
                <button type="button" data-ac="items" aria-expanded="false" aria-controls="autoCatalogPanel">Позиції</button>
                <button type="button" data-ac="company" aria-expanded="false" aria-controls="autoCatalogPanel">Компанія</button>
                <button type="button" class="ac-print" data-ac="print">Друк / PDF</button>
            </div>
            <p class="ac-status" role="status"></p>
            <div class="ac-main">
                <aside class="ac-panel" id="autoCatalogPanel" aria-label="Налаштування каталогу" hidden></aside>
                <div class="ac-pages" tabindex="0" aria-label="Сторінки каталогу"></div>
            </div>`;
        element.addEventListener('click', event => {
            const action = event.target.closest('[data-ac]')?.dataset.ac;
            if (action === 'close') element.close();
            if (action === 'print') printCatalog();
            if (action === 'items' || action === 'company') togglePanel(action);
            if (action === 'panel-done') togglePanel(state?.panel);
            if (action === 'show-all' || action === 'hide-all') setHidden(action === 'hide-all', allItemIds());
        });
        element.addEventListener('change', event => {
            const { acOption: option, acItem, acGroup } = event.target.dataset;
            if (!state) return;
            if (acItem) setHidden(!event.target.checked, [acItem]);
            if (acGroup) setHidden(!event.target.checked, state.catalog.groups[Number(acGroup)].items.map(item => item.id));
            if (!option) return;
            state.options[option] = option === 'prices' ? event.target.checked : event.target.value;
            renderPreview();
        });
        element.addEventListener('submit', event => {
            event.preventDefault();
            saveCompany(event.target);
        });
        // The close event is asynchronous: the dialog may already be open for another catalog.
        element.addEventListener('close', () => {
            if (element.open) return;
            requestId++;
            state = null;
        });
        watchImages(element);
        document.body.appendChild(element);
        return element;
    }

    function setStatus(message) {
        dialog().querySelector('.ac-status').textContent = message;
    }

    function hasItems() {
        return Boolean(state?.catalog && visibleGroups(state.catalog, state.options.hidden).length);
    }

    function allItemIds() {
        return state.catalog.groups.flatMap(group => group.items.map(item => item.id));
    }

    function setHidden(hide, ids) {
        ids.forEach(id => state.options.hidden[hide ? 'add' : 'delete'](id));
        saveHidden();
        syncItemsPanel();
        renderPreview();
    }

    function togglePanel(name) {
        if (!state?.catalog) return;
        const previous = state.panel;
        state.panel = previous === name ? null : name;
        renderPanel();
        const target = state.panel ? '.ac-panel h4' : `[data-ac="${previous}"]`;
        dialog().querySelector(target)?.focus();
    }

    function renderPanel() {
        const element = dialog();
        const panel = element.querySelector('.ac-panel');
        const name = state?.panel;
        panel.hidden = !name;
        element.querySelectorAll('[aria-controls="autoCatalogPanel"]').forEach(button => {
            button.setAttribute('aria-expanded', String(button.dataset.ac === name));
        });
        panel.innerHTML = name === 'items' ? itemsPanelHtml() : name === 'company' ? companyPanelHtml() : '';
        if (name === 'items') syncItemsPanel();
    }

    function itemsPanelHtml() {
        return `<div class="ac-panel-head"><h4 tabindex="-1">Що в каталозі</h4><p class="ac-count" role="status"></p>
                <button type="button" data-ac="show-all">Вибрати все</button>
                <button type="button" data-ac="hide-all">Зняти все</button></div>
            ${state.catalog.groups.map((group, index) => `<fieldset><legend><label class="ac-tick">
                    <input type="checkbox" data-ac-group="${index}"> <strong>${escapeHtml(group.title)}</strong></label></legend>
                ${group.items.map(item => `<label class="ac-tick"><input type="checkbox" data-ac-item="${escapeHtml(item.id)}">
                    <span>${escapeHtml(item.name)}</span><small>${escapeHtml(item.priceLabel)}</small></label>`).join('')}</fieldset>`).join('')}
            <button type="button" class="ac-print ac-done" data-ac="panel-done">Готово</button>`;
    }

    function syncItemsPanel() {
        if (state?.panel !== 'items') return;
        const panel = dialog().querySelector('.ac-panel');
        const { hidden } = state.options;
        panel.querySelectorAll('[data-ac-item]').forEach(input => { input.checked = !hidden.has(input.dataset.acItem); });
        panel.querySelectorAll('[data-ac-group]').forEach(input => {
            const { items } = state.catalog.groups[Number(input.dataset.acGroup)];
            const shown = items.filter(item => !hidden.has(item.id)).length;
            input.checked = shown === items.length;
            input.indeterminate = shown > 0 && shown < items.length;
        });
        panel.querySelector('.ac-count').textContent =
            `Вибрано ${countItems(visibleGroups(state.catalog, hidden))} з ${countItems(state.catalog.groups)}`;
    }

    function companyPanelHtml() {
        const company = state.catalog.company || {};
        if (state.catalog.companyInSettings) {
            return `<div class="ac-panel-head"><h4 tabindex="-1">Компанія на аркуші</h4>
                    <p>${[company.name, company.address, company.phone].filter(Boolean).map(escapeHtml).join('<br>')}</p>
                    <p>Ці дані тепер спільні для всієї CRM, тому їх змінюють у налаштуваннях, у розділі «Компанія». Якщо тут помилка, скажіть власнику або директору.</p></div>
                <button type="button" class="ac-print ac-done" data-ac="panel-done">Зрозуміло</button>`;
        }
        const field = (name, label, limit, required = '') => `<label>${label}
            <input type="text" id="autoCatalogCompany_${name}" name="${name}" maxlength="${limit}" ${required} value="${escapeHtml(company[name])}"></label>`;
        return `<form><div class="ac-panel-head"><h4 tabindex="-1">Компанія на аркуші</h4>
                <p>Ці дані друкуються на кожній сторінці всіх каталогів.</p></div>
            ${field('name', 'Назва', 60, 'required')}${field('address', 'Адреса', 90)}${field('phone', 'Телефон', 40)}
            <p class="ac-form-status" role="status"></p>
            <button type="submit" class="ac-print">Зберегти</button>
            <button type="button" data-ac="panel-done">Закрити</button></form>`;
    }

    async function saveCompany(form) {
        const status = form.querySelector('.ac-form-status');
        const button = form.querySelector('[type="submit"]');
        const request = requestId;
        button.disabled = true;
        status.textContent = 'Зберігаємо…';
        let message = 'Не вдалося зберегти. Спробуйте ще раз.';
        try {
            const response = await apiFetch('/api/catalogs/auto/company', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(Object.fromEntries(new FormData(form)))
            });
            const body = await response?.json();
            if (response?.ok && body?.company) {
                if (request !== requestId) return;
                state.catalog.company = body.company;
                renderPreview();
                message = 'Збережено.';
            } else if (response?.status === 400 && body?.error) {
                message = body.error;
            } else if (response?.status === 403 && body?.code === 'company_in_settings') {
                // The card was saved in the settings while this panel was open.
                if (request !== requestId) return;
                Object.assign(state.catalog, { canEditCompany: false, companyInSettings: true });
                renderPanel();
                dialog().querySelector('.ac-panel h4').focus();
                return;
            } else if (response?.status === 403) {
                message = 'Немає права змінювати дані компанії.';
            }
        } catch { /* The message above already says what to do. */ }
        button.disabled = false;
        status.textContent = message;
    }

    function renderPreview() {
        const element = dialog();
        element.querySelector('[data-ac="print"]').disabled = !hasItems();
        element.querySelector('[data-ac="items"]').disabled = !state.catalog?.groups.length;
        element.querySelector('[data-ac="company"]').hidden = !state.catalog?.canEditCompany && !state.catalog?.companyInSettings;
        element.querySelector('.ac-pages').innerHTML = hasItems() ? renderPages(state.catalog, state.options) : '';
        if (state.catalog) {
            const message = state.catalog.groups.length
                ? 'Усі позиції зняті. Натисніть «Позиції» й виберіть, що показати.'
                : `Тут поки порожньо. Додайте активні позиції у ${state.definition.source}, і каталог заповниться сам.`;
            setStatus(hasItems() ? '' : message);
        }
    }

    async function fetchCatalog(id) {
        const response = await apiFetch(`/api/catalogs/auto/${id}`);
        const body = response?.ok ? await response.json() : null;
        if (!body?.catalog) throw new Error('Не вдалося завантажити каталог. Спробуйте ще раз.');
        return { ...body.catalog, canEditCompany: body.canEditCompany === true,
            companyInSettings: body.companyInSettings === true };
    }

    async function openAutoCatalog(id) {
        const definition = CATALOGS.find(entry => entry.id === id);
        if (!definition) return;
        const element = dialog();
        const request = ++requestId;
        state = { definition, catalog: null, panel: null,
            options: { template: definition.template, season: currentSeason(), prices: true, hidden: readHidden(id) } };
        element.querySelector('#autoCatalogTitle').textContent = definition.title;
        element.querySelector('[data-ac-option="template"]').value = state.options.template;
        element.querySelector('[data-ac-option="season"]').value = state.options.season;
        element.querySelector('[data-ac-option="prices"]').checked = true;
        renderPanel();
        renderPreview();
        setStatus('Збираємо каталог…');
        if (!element.open) element.showModal();
        try {
            const catalog = await fetchCatalog(id);
            if (request !== requestId) return;
            state.catalog = catalog;
            renderPreview();
        } catch (error) {
            if (request === requestId) setStatus(error.message);
        }
    }

    async function printCatalog() {
        if (!hasItems()) return;
        const request = requestId;
        // Opened before the request: browsers block windows opened after an await.
        const page = window.open('', '_blank');
        if (!page) {
            setStatus('Браузер заблокував вікно друку. Дозвольте спливаючі вікна для CRM.');
            return;
        }
        setStatus('Оновлюємо ціни перед друком…');
        try {
            const catalog = await fetchCatalog(state.definition.id);
            if (request !== requestId) { page.close(); return; }
            state.catalog = catalog;
            if (state.panel === 'items') renderPanel();
            renderPreview();
            if (!hasItems()) { page.close(); return; }
            const doc = page.document;
            doc.title = [catalog.title, catalog.company?.name].filter(Boolean).join(' — ');
            doc.documentElement.lang = 'uk';
            const base = doc.createElement('base');
            base.href = document.baseURI;
            const css = doc.createElement('link');
            css.rel = 'stylesheet';
            css.href = CSS_URL;
            const cssReady = new Promise((resolve, reject) => {
                css.onload = resolve;
                css.onerror = () => reject(new Error('Не вдалося підготувати друк. Спробуйте ще раз.'));
            });
            doc.head.append(base, css);
            const fonts = document.querySelector('link[href*="fonts.googleapis.com/css"]');
            if (fonts) doc.head.append(doc.importNode(fonts));
            watchImages(doc);
            doc.body.className = 'ac-print-document';
            doc.body.innerHTML = renderPages(catalog, state.options);
            await Promise.all([cssReady, imagesReady(doc)]);
            await doc.fonts?.ready;
            page.focus();
            page.print();
        } catch (error) {
            page.close();
            if (request === requestId) setStatus(error.message);
        }
    }

    // Waits for pictures, but a stuck one must not block printing for good.
    function imagesReady(doc) {
        const pending = () => [...doc.images].some(image => !image.complete);
        return new Promise(resolve => {
            const started = Date.now();
            (function check() {
                if (!pending() || Date.now() - started > 15000) resolve();
                else setTimeout(check, 100);
            })();
        });
    }

    function renderSection() {
        const section = document.getElementById('autoCatalogSection');
        if (!section) return;
        section.innerHTML = `<h3 class="ac-section-title">Автокаталоги</h3>
            <p class="ac-section-note">Ціни беруться з CRM щоразу, коли ви відкриваєте або друкуєте каталог.</p>
            <div class="ac-list">${CATALOGS.map(item => `<button type="button" class="ac-open" data-auto-catalog="${item.id}">
                <span class="ac-open-icon" aria-hidden="true">${item.icon}</span>
                <span><strong>${item.title}</strong><small>${item.note}</small></span></button>`).join('')}</div>`;
        section.addEventListener('click', event => {
            const id = event.target.closest('[data-auto-catalog]')?.dataset.autoCatalog;
            if (id) openAutoCatalog(id);
        });
    }

    function closeForContextChange() {
        const element = document.getElementById('autoCatalogDialog');
        if (element?.open) element.close();
    }

    ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessProfileChanged', 'permissions:lifecycle']
        .forEach(name => window.addEventListener(name, closeForContextChange));
    window.addEventListener('legacyBusinessSurfaceUnavailable', event => {
        if (event.detail?.surface === 'catalogs') closeForContextChange();
    });

    window.AutoCatalog = { open: openAutoCatalog, paginate, renderPages, currentSeason };
    renderSection();
})();
