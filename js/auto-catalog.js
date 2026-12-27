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
        if (kitchen) return { src: `${manifest.basePath}${kitchen}` };
        return ['quest', 'animation', 'show', 'photo', 'masterclass', 'pinata'].includes(group.categoryKey)
            ? { src: `/images/icon-${group.categoryKey}.png` } : null;
    }

    function pictureHtml(catalog, item, group) {
        const image = itemImage(catalog.id, item, group);
        const icon = CATALOGS.find(entry => entry.id === catalog.id).icon;
        return `<div class="ac-picture"><span aria-hidden="true">${icon}</span>${image
            ? `<img src="${escapeHtml(image.src)}"${image.original ? ` data-original="${escapeHtml(image.original)}"` : ''} alt="">` : ''}</div>`;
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
        const pages = paginate(catalog.groups, options.template);
        const date = new Date(catalog.generatedAt).toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv' });
        return pages.map((blocks, index) => `<section class="ac-page ac-layout-${options.template} ac-season-${options.season} ac-type-${catalog.id}">
            ${index === 0
                ? `<header class="ac-hero"><img src="/images/catalog-covers/${options.season}.webp" alt=""><div class="ac-hero-text"><h2>${escapeHtml(catalog.title)}</h2><p>${escapeHtml(catalog.subtitle)}</p></div></header>`
                : `<header class="ac-head"><strong>${escapeHtml(catalog.title)}</strong><span>Парк Закревського</span></header>`}
            <div class="ac-body">${blocks.map(block => `<h3 class="ac-group">${escapeHtml(block.title)}${block.continued ? ' <small>(продовження)</small>' : ''}</h3>
                <div class="ac-row">${block.items.map(item => itemHtml(catalog, item, block, options)).join('')}</div>`).join('')}</div>
            <footer class="ac-foot"><span>вул. Закревського 61/2, Київ · 0800 75 35 53</span><span>${options.prices ? `Ціни на ${date} · ` : ''}${index + 1} / ${pages.length}</span></footer>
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
                <button type="button" class="ac-print" data-ac="print">Друк / PDF</button>
            </div>
            <p class="ac-status" role="status"></p>
            <div class="ac-pages" tabindex="0" aria-label="Сторінки каталогу"></div>`;
        element.addEventListener('click', event => {
            const action = event.target.closest('[data-ac]')?.dataset.ac;
            if (action === 'close') element.close();
            if (action === 'print') printCatalog();
        });
        element.addEventListener('change', event => {
            const option = event.target.dataset.acOption;
            if (!state || !option) return;
            state.options[option] = option === 'prices' ? event.target.checked : event.target.value;
            renderPreview();
        });
        element.addEventListener('close', () => { requestId++; state = null; });
        watchImages(element);
        document.body.appendChild(element);
        return element;
    }

    function setStatus(message) {
        dialog().querySelector('.ac-status').textContent = message;
    }

    function hasItems() {
        return Boolean(state?.catalog?.groups.length);
    }

    function renderPreview() {
        const element = dialog();
        element.querySelector('[data-ac="print"]').disabled = !hasItems();
        element.querySelector('.ac-pages').innerHTML = hasItems() ? renderPages(state.catalog, state.options) : '';
        if (state.catalog) {
            setStatus(hasItems() ? '' : `Тут поки порожньо. Додайте активні позиції у ${state.definition.source}, і каталог заповниться сам.`);
        }
    }

    async function fetchCatalog(id) {
        const response = await apiFetch(`/api/catalogs/auto/${id}`);
        const body = response?.ok ? await response.json() : null;
        if (!body?.catalog) throw new Error('Не вдалося завантажити каталог. Спробуйте ще раз.');
        return body.catalog;
    }

    async function openAutoCatalog(id) {
        const definition = CATALOGS.find(entry => entry.id === id);
        if (!definition) return;
        const element = dialog();
        const request = ++requestId;
        state = { definition, catalog: null, options: { template: definition.template, season: currentSeason(), prices: true } };
        element.querySelector('#autoCatalogTitle').textContent = definition.title;
        element.querySelector('[data-ac-option="template"]').value = state.options.template;
        element.querySelector('[data-ac-option="season"]').value = state.options.season;
        element.querySelector('[data-ac-option="prices"]').checked = true;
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
            renderPreview();
            if (!hasItems()) { page.close(); return; }
            const doc = page.document;
            doc.title = `${catalog.title} — Парк Закревського`;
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
