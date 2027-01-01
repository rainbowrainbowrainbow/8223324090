/**
 * js/auto-catalog.js — shelf, preview and printing of catalogs assembled from live CRM data.
 *
 * The server splits a catalog into numbered pages and remembers which version of each page
 * lies in which folder. js/catalog-sheet-style.js draws the pages. Opening or printing a file
 * never counts as printed: only the person who put the pages into the folder can say that.
 */
(function() {
    const CATALOGS = [
        { id: 'programs', icon: '🎉', title: 'Розважальні програми', note: 'Загальний: усі програми з цінами', source: '«Продукти» → «Програми»' },
        { id: 'pinata', icon: '🎊', title: 'Піньяти', note: 'Моделі з фото', source: 'каталозі піньят' },
        { id: 'costumes', icon: '🦸', title: 'Костюми', note: 'Герої з фото', source: 'каталозі костюмів або гардеробі команди' },
        { id: 'cakes', icon: '🎂', title: 'Торти', note: 'Смаки з фото й ціною', source: '«Продукти» → «Торти»' },
        { id: 'menu', icon: '🍽️', title: 'Меню', note: 'Страви за розділами', source: '«Продукти» → «Меню»' }
    ];
    const API = '/api/catalogs/auto';
    const CSS_URL = document.currentScript?.dataset.printCss || 'css/auto-catalog.css';
    const FONT_LINK = 'link[href*="family=Geologica"]';
    const SAVE_DELAY = 600;
    const PAGE_CHANGES = 4;
    const PANEL_CHANGES = 30;

    let state = null;
    let shelfRequest = 0;

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, char => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[char]);
    }

    const kyivDate = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date());

    function kyivTime(value) {
        return new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
            .format(new Date(value)).replace(',', ' о');
    }

    const pagesText = pages => `стор. ${pages.join(', ')}`;
    const countItems = groups => groups.reduce((sum, group) => sum + group.items.length, 0);

    /* ---------- Requests ---------- */

    async function request(path, fallback, method = 'GET', payload) {
        let response = null;
        let body = null;
        try {
            response = await apiFetchWithAuthRetry(`${API}${path}`, method === 'GET' ? undefined : {
                method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
            });
            body = await response?.json();
        } catch { /* The text below already says what to do. */ }
        if (response?.ok && body?.success) return body;
        // Texts of 400 and 409 are written for the person; other answers are not.
        const readable = [400, 409].includes(response?.status) && body?.error;
        const message = readable ? `${body.error.replace(/\.$/, '')}.`
            : response?.status === 403 && method !== 'GET' ? 'Немає права змінювати каталоги.' : fallback;
        throw Object.assign(new Error(message), { status: response?.status, code: body?.code });
    }

    const fetchCatalog = id => request(`/${id}`, 'Не вдалося завантажити каталог. Спробуйте ще раз.');

    /* ---------- Dialog ---------- */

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
                <button type="button" data-ac="items" aria-expanded="false" aria-controls="autoCatalogPanel">Позиції</button>
                <button type="button" data-ac="company" aria-expanded="false" aria-controls="autoCatalogPanel">Компанія</button>
                <button type="button" data-ac="client">PDF для клієнта</button>
                <button type="button" class="ac-print" data-ac="print" aria-expanded="false" aria-controls="autoCatalogPanel">Друк</button>
            </div>
            <p class="ac-status" role="status"></p>
            <div class="ac-main">
                <aside class="ac-panel" id="autoCatalogPanel" aria-label="Налаштування каталогу" hidden></aside>
                <div class="ac-pages" tabindex="0" aria-label="Сторінки каталогу"></div>
            </div>`;
        element.addEventListener('click', event => {
            const action = event.target.closest('[data-ac]')?.dataset.ac;
            if (action === 'close') element.close();
            if (action === 'items' || action === 'company' || action === 'print') togglePanel(action);
            if (action === 'panel-done') togglePanel(state?.panel);
            if (action === 'show-all' || action === 'hide-all') hideItems(action === 'hide-all', allItemIds());
            if (action === 'client') printClientCopy();
            if (action === 'print-changed' || action === 'print-all') printPages(action === 'print-all');
            if (action === 'confirm') confirmPrinted();
        });
        element.addEventListener('change', event => {
            const { acItem, acGroup, acPlace } = event.target.dataset;
            if (!state) return;
            if (acItem) hideItems(!event.target.checked, [acItem]);
            if (acGroup) hideItems(!event.target.checked, state.data.catalog.groups[Number(acGroup)].items.map(item => item.id));
            if (acPlace) syncConfirmButton();
        });
        element.addEventListener('submit', event => {
            event.preventDefault();
            saveCompany(event.target);
        });
        // The close event is asynchronous: the dialog may already be open for another catalog.
        element.addEventListener('close', () => {
            if (element.open) return;
            if (state?.timer) saveHidden(state);
            state = null;
            loadShelf();
        });
        window.CatalogSheets.watchPictures(element);
        document.body.appendChild(element);
        return element;
    }

    function setStatus(message) {
        dialog().querySelector('.ac-status').textContent = message;
    }

    function togglePanel(name) {
        if (!state?.data) return;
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
        panel.innerHTML = name === 'items' ? itemsPanelHtml() : name === 'company' ? companyPanelHtml()
            : name === 'print' ? printPanelHtml() : '';
        if (name === 'items') syncItemsPanel();
        if (name === 'print') syncConfirmButton();
    }

    // Replaces the data and everything drawn from it. Answers of an already closed dialog are ignored.
    function applyData(current, data) {
        if (state !== current) return false;
        current.data = data;
        // Unsaved ticks win over the server's list until they are saved.
        if (!current.timer) current.hidden = new Set(data.hiddenIds);
        renderPreview();
        if (current.panel === 'items') syncItemsPanel();
        else if (current.panel === 'print') renderPanel();
        return true;
    }

    function renderPreview() {
        const element = dialog();
        const data = state.data;
        const button = name => element.querySelector(`.ac-toolbar [data-ac="${name}"]`);
        button('print').hidden = !data?.canManage;
        button('print').disabled = !data?.sheets.length;
        button('client').disabled = !data?.sheets.length;
        button('items').hidden = !data?.canManage;
        button('items').disabled = !data?.catalog.groups.length;
        button('company').hidden = !data?.canEditCompany && !data?.companyInSettings;
        element.querySelector('.ac-pages').innerHTML = (data?.sheets || []).map(sheetHtml).join('');
        if (!data) return;
        setStatus(data.sheets.length ? '' : data.catalog.groups.length
            ? 'Усі позиції зняті. Натисніть «Позиції» й виберіть, що показати.'
            : `Тут поки порожньо. Додайте активні позиції у ${state.definition.source}, і каталог заповниться сам.`);
    }

    /* ---------- Preview with change marks ---------- */

    const drawOptions = () => ({ art: window.CrmCompany?.seasonArt === true, priceDate: kyivDate() });

    function changesHtml(changes, limit) {
        const rest = changes.length - limit;
        return `<ul>${changes.slice(0, limit).map(change => `<li>${escapeHtml(change.text)}</li>`).join('')}${
            rest > 0 ? `<li>і ще ${rest}</li>` : ''}</ul>`;
    }

    function sheetHtml(sheet) {
        const { print } = state.data;
        const changes = print.changes.find(entry => entry.no === sheet.no)?.changes || [];
        const compared = print.status === 'stale' || print.status === 'full';
        const mark = !compared ? '' : changes[0]?.type === 'sheet-new' ? 'Нова сторінка'
            : print.print.includes(sheet.no) ? 'Замінити в папці' : '';
        return `<div class="ac-sheet"><div class="ac-sheet-note"><strong>Сторінка ${escapeHtml(sheet.no)}</strong>${
            mark ? ` <span class="ac-state ac-state--stale">${mark}</span>` : ''}${
            mark && changes.length && changes[0].type !== 'sheet-new' ? changesHtml(changes, PAGE_CHANGES) : ''}</div>${
            window.CatalogSheets.draw(state.definition.id, sheet, drawOptions())}</div>`;
    }

    /* ---------- Positions ---------- */

    function allItemIds() {
        return state.data.catalog.groups.flatMap(group => group.items.map(item => item.id));
    }

    function hideItems(hide, ids) {
        ids.forEach(id => state.hidden[hide ? 'add' : 'delete'](id));
        syncItemsPanel();
        const current = state;
        clearTimeout(current.timer);
        current.timer = setTimeout(() => saveHidden(current), SAVE_DELAY);
    }

    // Requests go one after another, so an older choice can never overwrite a newer one.
    function saveHidden(current) {
        clearTimeout(current.timer);
        current.timer = null;
        const ids = [...current.hidden];
        current.saving = current.saving.then(async () => {
            try {
                applyData(current, await request(`/${current.definition.id}/hidden`,
                    'Не вдалося зберегти позиції. Спробуйте ще раз.', 'PUT', { ids }));
            } catch (error) {
                if (state !== current) return;
                applyData(current, current.data);
                setStatus(error.message);
            }
        });
        return current.saving;
    }

    const settleHidden = current => (current.timer ? saveHidden(current) : current.saving);

    function itemsPanelHtml() {
        return `<div class="ac-panel-head"><h4 tabindex="-1">Що в каталозі</h4><p class="ac-count" role="status"></p>
                <p>Вибір спільний для всіх. Зняті позиції не друкуються.</p>
                <button type="button" data-ac="show-all">Вибрати все</button>
                <button type="button" data-ac="hide-all">Зняти все</button></div>
            ${state.data.catalog.groups.map((group, index) => `<fieldset><legend><label class="ac-tick">
                    <input type="checkbox" data-ac-group="${index}"> <strong>${escapeHtml(group.title)}</strong></label></legend>
                ${group.items.map(item => `<label class="ac-tick"><input type="checkbox" data-ac-item="${escapeHtml(item.id)}">
                    <span>${escapeHtml(item.name)}</span><small>${escapeHtml(item.priceLabel)}</small></label>`).join('')}</fieldset>`).join('')}
            <button type="button" class="ac-print ac-done" data-ac="panel-done">Готово</button>`;
    }

    function syncItemsPanel() {
        if (state?.panel !== 'items') return;
        const panel = dialog().querySelector('.ac-panel');
        const { hidden, data: { catalog: { groups } } } = state;
        const shown = group => group.items.filter(item => !hidden.has(item.id)).length;
        panel.querySelectorAll('[data-ac-item]').forEach(input => { input.checked = !hidden.has(input.dataset.acItem); });
        panel.querySelectorAll('[data-ac-group]').forEach(input => {
            const group = groups[Number(input.dataset.acGroup)];
            if (!group) return;
            const count = shown(group);
            input.checked = count === group.items.length;
            input.indeterminate = count > 0 && count < group.items.length;
        });
        panel.querySelector('.ac-count').textContent =
            `Вибрано ${groups.reduce((sum, group) => sum + shown(group), 0)} з ${countItems(groups)}`;
    }

    /* ---------- Company details ---------- */

    function companyPanelHtml() {
        const company = state.data.catalog.company || {};
        if (state.data.companyInSettings) {
            return `<div class="ac-panel-head"><h4 tabindex="-1">Компанія на обкладинці</h4>
                    <p>${[company.name, company.address, company.phone].filter(Boolean).map(escapeHtml).join('<br>')}</p>
                    <p>Ці дані тепер спільні для всієї CRM, тому їх змінюють у налаштуваннях, у розділі «Компанія». Якщо тут помилка, скажіть власнику або директору.</p></div>
                <button type="button" class="ac-print ac-done" data-ac="panel-done">Зрозуміло</button>`;
        }
        const field = (name, label, limit, required = '') => `<label>${label}
            <input type="text" id="autoCatalogCompany_${name}" name="${name}" maxlength="${limit}" ${required} value="${escapeHtml(company[name])}"></label>`;
        return `<form><div class="ac-panel-head"><h4 tabindex="-1">Компанія на обкладинці</h4>
                <p>Ці дані друкуються на обкладинці кожного каталогу.</p></div>
            ${field('name', 'Назва', 60, 'required')}${field('address', 'Адреса', 90)}${field('phone', 'Телефон', 40)}
            <p class="ac-form-status" role="status"></p>
            <button type="submit" class="ac-print">Зберегти</button>
            <button type="button" data-ac="panel-done">Закрити</button></form>`;
    }

    async function saveCompany(form) {
        const status = form.querySelector('.ac-form-status');
        const button = form.querySelector('[type="submit"]');
        const current = state;
        button.disabled = true;
        status.textContent = 'Зберігаємо…';
        let message = 'Збережено.';
        try {
            await request('/company', 'Не вдалося зберегти. Спробуйте ще раз.', 'PUT', Object.fromEntries(new FormData(form)));
            // The cover is assembled on the server, so the pages are read again.
            await refresh(current);
        } catch (error) {
            if (error.code === 'company_in_settings') {
                // The card was saved in the settings while this panel was open.
                if (state !== current) return;
                Object.assign(current.data, { canEditCompany: false, companyInSettings: true });
                renderPanel();
                dialog().querySelector('.ac-panel h4').focus();
                return;
            }
            message = error.status === 403 ? 'Немає права змінювати дані компанії.' : error.message;
        }
        button.disabled = false;
        status.textContent = message;
    }

    /* ---------- Printing ---------- */

    function placeHtml(entry, several) {
        const need = entry.never ? 'ще немає каталогу'
            : [entry.print.length && `замінити ${pagesText(entry.print)}`, entry.remove.length && `вийняти ${pagesText(entry.remove)}`]
                .filter(Boolean).join(', ') || 'усе актуальне';
        const text = `<span><strong>${escapeHtml(entry.place)}</strong><small>${escapeHtml(need)}${
            entry.confirmedAt ? `<br>Остання заміна ${kyivTime(entry.confirmedAt)}` : ''}</small></span>`;
        // A folder that never had this catalog is a choice, not a part of replacing old pages.
        const waits = entry.never ? state.data.print.status === 'never' : entry.print.length || entry.remove.length;
        return several ? `<label class="ac-tick"><input type="checkbox" data-ac-place="${escapeHtml(entry.place)}"${waits ? ' checked' : ''}>${text}</label>`
            : `<div class="ac-tick">${text}</div>`;
    }

    function printPanelHtml() {
        const { print, sheets, task } = state.data;
        const changes = print.changes.flatMap(entry => entry.changes.map(change => ({ text: `Стор. ${entry.no}: ${change.text}` })));
        const some = print.status === 'stale' && print.print.length > 0;
        const all = `Друкувати весь каталог (${sheets.length} стор.)`;
        return `<div class="ac-panel-head"><h4 tabindex="-1">Друк</h4>
                <p class="ac-state ac-state--${escapeHtml(print.status)}">${escapeHtml(print.statusText)}</p>
                ${task ? `<p>Задача на зміні: ${escapeHtml(task.title)}${task.owner ? `. Відповідає ${escapeHtml(task.owner)}` : ''}</p>` : ''}</div>
            ${changes.length ? `<h5>Що змінилося</h5>${changesHtml(changes, PANEL_CHANGES)}` : ''}
            <h5>1. Надрукуйте</h5>
            ${some ? `<button type="button" class="ac-print" data-ac="print-changed">Друкувати ${pagesText(print.print)}</button>` : ''}
            <button type="button"${some || print.status === 'current' ? '' : ' class="ac-print"'} data-ac="print-all">${all}</button>
            <p>Кольоровий друк, A4, з одного боку. Поля: «Немає», масштаб 100 %.${
                print.places.length > 1 ? ' По одному примірнику для кожної папки.' : ''}</p>
            <h5>2. Вкладіть у папку</h5>
            ${print.places.map(entry => placeHtml(entry, print.places.length > 1)).join('')}
            <button type="button" class="ac-print" data-ac="confirm">Надруковано і вкладено в папку</button>
            <p class="ac-confirm-note" role="status"></p>
            <button type="button" class="ac-done" data-ac="panel-done">Закрити</button>`;
    }

    function chosenPlaces() {
        const { places } = state.data.print;
        if (places.length === 1) return places;
        const ticked = new Set([...dialog().querySelectorAll('[data-ac-place]:checked')].map(input => input.dataset.acPlace));
        return places.filter(entry => ticked.has(entry.place));
    }

    // Only pages that already have a version were ever sent to a printer.
    function syncConfirmButton() {
        const panel = dialog().querySelector('.ac-panel');
        const places = chosenPlaces();
        const printed = new Set(state.data.sheets.filter(sheet => sheet.sheetId).map(sheet => sheet.no));
        const waiting = [...new Set(places.flatMap(entry => entry.print))].filter(no => !printed.has(no));
        const nothing = !places.some(entry => entry.print.length || entry.remove.length);
        panel.querySelector('[data-ac="confirm"]').disabled = !places.length || waiting.length > 0 || nothing;
        panel.querySelector('.ac-confirm-note').textContent = !places.length ? 'Оберіть папку, куди вклали сторінки.'
            : waiting.length ? `Спершу надрукуйте ${pagesText(waiting)}.`
                : nothing ? 'У папці вже актуальні сторінки.' : '';
    }

    async function refresh(current) {
        const data = await fetchCatalog(current.definition.id);
        return applyData(current, data);
    }

    async function confirmPrinted() {
        const current = state;
        const button = dialog().querySelector('[data-ac="confirm"]');
        const places = chosenPlaces().map(entry => entry.place);
        const sheetIds = current.data.sheets.filter(sheet => sheet.sheetId).map(sheet => sheet.sheetId);
        button.disabled = true;
        let message = 'Записали: у папці актуальні сторінки.';
        try {
            const data = await request(`/${current.definition.id}/print/confirm`,
                'Не вдалося записати. Спробуйте ще раз.', 'POST', { places, sheetIds });
            applyData(current, data);
        } catch (error) {
            message = error.message;
            if (error.code === 'catalog_changed') await refresh(current).catch(() => {});
            else if (state === current) syncConfirmButton();
        }
        if (state === current) setStatus(message);
    }

    function printPages(all) {
        const { id } = state.definition;
        return openPrintWindow('Коли вкладете сторінки в папку, натисніть «Надруковано і вкладено в папку».', async current => {
            await refresh(current);
            const { sheets, print } = current.data;
            const pages = all ? sheets.map(sheet => sheet.no) : print.print;
            if (!pages.length) throw new Error('Усі сторінки вже актуальні, друкувати нічого не треба.');
            const prepared = await request(`/${id}/print`, 'Не вдалося підготувати друк. Спробуйте ще раз.', 'POST', { pages });
            await refresh(current);
            return prepared.sheets;
        });
    }

    // A client sees only what can be ordered today, and no page versions.
    function clientSheets(sheets) {
        return sheets.map(sheet => ({
            ...sheet, priceDate: null,
            blocks: sheet.blocks.map(block => ({ ...block, items: block.items.filter(item => !item.absent) })).filter(block => block.items.length)
        })).filter(sheet => sheet.kind === 'cover' || sheet.blocks.length);
    }

    function printClientCopy() {
        return openPrintWindow('У вікні друку виберіть «Зберегти як PDF».', async current => {
            await refresh(current);
            return clientSheets(current.data.sheets);
        }, { client: true });
    }

    async function openPrintWindow(hint, loadSheets, options = {}) {
        if (!state?.data?.sheets.length) return;
        const current = state;
        // Opened before the request: browsers block windows opened after an await.
        const page = window.open('', '_blank');
        if (!page) {
            setStatus('Браузер заблокував вікно друку. Дозвольте спливаючі вікна для CRM.');
            return;
        }
        setStatus('Готуємо сторінки з поточними цінами…');
        try {
            await settleHidden(current);
            const sheets = await loadSheets(current);
            if (state !== current) { page.close(); return; }
            if (!sheets.length) throw new Error('У каталозі немає позицій для друку.');
            await fillPrintWindow(page.document, sheets, options);
            if (state === current) setStatus(hint);
            page.focus();
            page.print();
        } catch (error) {
            page.close();
            if (state === current) setStatus(error.message);
        }
    }

    async function fillPrintWindow(doc, sheets, options) {
        const { definition, data: { catalog } } = state;
        // Browsers suggest the title as the name of the PDF.
        doc.title = [catalog.title, catalog.company?.name, `ціни на ${kyivDate().split('-').reverse().join('.')}`].filter(Boolean).join(' — ');
        doc.documentElement.lang = 'uk';
        const base = doc.createElement('base');
        base.href = document.baseURI;
        const css = doc.createElement('link');
        css.rel = 'stylesheet';
        css.href = CSS_URL;
        const cssReady = new Promise((resolve, reject) => {
            css.onload = resolve;
            const fail = () => reject(new Error('Не вдалося підготувати друк. Спробуйте ще раз.'));
            css.onerror = fail;
            setTimeout(fail, 20000);
        });
        doc.head.append(base, css);
        const fontLink = document.querySelector(FONT_LINK);
        const font = fontLink && doc.importNode(fontLink);
        // Without the internet font the pages are printed in the system one.
        const fontReady = font && new Promise(resolve => { font.onload = font.onerror = resolve; setTimeout(resolve, 8000); });
        if (font) doc.head.append(font);
        window.CatalogSheets.watchPictures(doc);
        doc.body.className = 'ac-print-document';
        doc.body.innerHTML = sheets.map(sheet => window.CatalogSheets.draw(definition.id, sheet, { ...drawOptions(), ...options })).join('');
        await Promise.all([cssReady, fontReady, imagesReady(doc)]);
        await doc.fonts?.ready;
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

    /* ---------- Opening and the shelf ---------- */

    async function openAutoCatalog(id) {
        const definition = CATALOGS.find(entry => entry.id === id);
        if (!definition) return;
        const element = dialog();
        const current = { definition, data: null, panel: null, hidden: new Set(), timer: null, saving: Promise.resolve() };
        state = current;
        element.querySelector('#autoCatalogTitle').textContent = definition.title;
        renderPanel();
        renderPreview();
        setStatus('Збираємо каталог…');
        if (!element.open) element.showModal();
        try {
            await refresh(current);
        } catch (error) {
            if (state === current) setStatus(error.message);
        }
    }

    function renderSection() {
        const section = document.getElementById('autoCatalogSection');
        if (!section) return;
        section.innerHTML = `<h3 class="ac-section-title">Автокаталоги</h3>
            <p class="ac-section-note">Ціни, назви й фото беруться з CRM. Тут видно, чи актуальний каталог лежить у папці.</p>
            <div class="ac-list">${CATALOGS.map(item => `<button type="button" class="ac-open" data-auto-catalog="${item.id}">
                <span class="ac-open-icon" aria-hidden="true">${item.icon}</span>
                <span><strong>${item.title}</strong><small>${item.note}</small><small class="ac-state" hidden></small></span></button>`).join('')}</div>
            <p class="ac-section-note ac-shelf-status" role="status" hidden>Не вдалося перевірити, що надруковано.
                <button type="button" data-ac-retry>Спробувати ще раз</button></p>`;
        section.addEventListener('click', event => {
            const id = event.target.closest('[data-auto-catalog]')?.dataset.autoCatalog;
            if (id) openAutoCatalog(id);
            if (event.target.closest('[data-ac-retry]')) loadShelf();
        });
        // The tab may never be opened, so the shelf is checked only when a person sees it.
        if (!('IntersectionObserver' in window)) { loadShelf(); return; }
        const observer = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) loadShelf();
        });
        observer.observe(section);
    }

    async function loadShelf() {
        const section = document.getElementById('autoCatalogSection');
        if (!section) return;
        const current = ++shelfRequest;
        let catalogs = [];
        let failed = false;
        try {
            ({ catalogs } = await request('', 'Не вдалося перевірити, що надруковано.'));
        } catch { failed = true; }
        if (current !== shelfRequest) return;
        section.querySelector('.ac-shelf-status').hidden = !failed;
        catalogs.forEach(entry => {
            const label = section.querySelector(`[data-auto-catalog="${entry.id}"] .ac-state`);
            if (!label) return;
            label.hidden = false;
            label.className = `ac-state ac-state--${entry.status}`;
            label.textContent = entry.statusText;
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

    window.AutoCatalog = { open: openAutoCatalog };
    renderSection();
})();
