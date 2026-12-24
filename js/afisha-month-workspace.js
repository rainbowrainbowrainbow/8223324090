/* Monthly Afisha workspace: layout, schedule and publication. Shared by the timeline dialog and the /afisha page. */
(function (root) {
    'use strict';

    function monthBounds(month) {
        const M = root.TimelineMarketing;
        const from = month + '-01';
        const next = new Date(from + 'T12:00:00Z');
        next.setUTCMonth(next.getUTCMonth() + 1);
        return { from, to: M.addDays(next.toISOString().slice(0, 10), -1) };
    }

    function monthText(value) {
        return new Intl.DateTimeFormat('uk-UA', { month: 'long', year: 'numeric', timeZone: 'Europe/Kyiv' })
            .format(new Date(value + '-01T12:00:00Z')).replace(/\s*р\.$/, '');
    }

    /**
     * Renders the workspace into `host`.
     * options.month: 'YYYY-MM'; options.business: business context key;
     * options.showMonthNav: render the internal month switcher (default true);
     * options.onScheduleChanged(changedDates): after import or cleanup;
     * options.onMonthChange(month): after the internal switcher changes month;
     * options.onPublished(): after a publication is queued.
     */
    function mount(host, options = {}) {
        const M = root.TimelineMarketing;
        const business = options.business || M.context();
        const canPublish = M.writable('manage_settings');
        const canSchedule = M.writable('edit_booking');
        const { from: monthStart, to: monthEnd } = monthBounds(options.month);
        const showMonthNav = options.showMonthNav !== false;
        host.classList.add('afisha-month-workspace');
        host.innerHTML = `
            <div class="afisha-month-nav" role="group" aria-label="Місяць афіші" ${showMonthNav ? '' : 'hidden'}>
                <button type="button" class="btn-secondary" data-month-step="-1" aria-label="Попередній місяць">‹</button>
                <input type="month" data-month aria-label="Вибрати місяць" value="${M.esc(monthStart.slice(0, 7))}">
                <button type="button" class="btn-secondary" data-month-step="1" aria-label="Наступний місяць">›</button>
            </div>
            <nav class="afisha-editor-nav" aria-label="Розділи афіші">
                ${canPublish ? '<button type="button" class="btn-secondary" data-afisha-tab="layout" aria-current="page">Макет</button>' : ''}
                ${canSchedule ? `<button type="button" class="btn-secondary" data-afisha-tab="schedule"${canPublish ? '' : ' aria-current="page"'}>Розклад</button>` : ''}
                ${canPublish ? '<button type="button" class="btn-secondary" data-afisha-tab="publish">Опублікувати</button>' : ''}
            </nav>
            <form class="timeline-marketing-form" data-publication-form ${canPublish ? '' : 'hidden'}>
                <div class="afisha-editor-grid">
                    <div class="afisha-editor-fields">
                        <details data-publish-only hidden><summary>Інший період публікації</summary>
                            <div class="timeline-marketing-date-pair"><label>Від<input type="date" name="from" required value="${M.esc(monthStart)}"></label>
                            <label>До<input type="date" name="to" required value="${M.esc(monthEnd)}"></label></div>
                        </details>
                        <fieldset data-layout-only><legend>Зображення афіші</legend>
                            <div class="afisha-file-row" data-drop-layout><span><strong data-file-name>Файл не вибрано</strong><small>Перетягніть PNG або JPG · до 5 МБ</small></span>
                                <button type="button" class="btn-secondary" data-choose>Обрати зображення</button>
                                <button type="button" class="btn-secondary" data-clear-file hidden>Прибрати файл</button>
                                <input type="file" name="layout" accept="image/png,image/jpeg" hidden>
                            </div>
                            <button type="button" class="btn-primary" data-save-layout disabled>Зберегти афішу</button>
                            <button type="button" class="btn-secondary afisha-preview-jump" aria-controls="afishaMessagePreview">До перегляду</button>
                            <div data-layout-thumbnail><div data-publication-layout></div></div>
                        </fieldset>
                        <fieldset data-publish-only hidden><legend>Куди надіслати</legend><div data-publication-recipients></div></fieldset>
                        <label class="afisha-choice" data-publish-only hidden><input type="checkbox" name="resend"><span>Надіслати оновлену версію повторно</span></label>
                    </div>
                    <section class="afisha-message" id="afishaMessagePreview" aria-labelledby="afishaMessageHeading">
                        <h4 id="afishaMessageHeading" tabindex="-1">Вигляд повідомлення</h4><div data-message-art></div>
                        <div data-preview-hint class="timeline-afisha-publication-text"></div>
                        <section data-publication-preview hidden aria-label="Допис і отримувачі"></section>
                    </section>
                </div>
                <div class="afisha-editor-footer">
                    <div><strong data-count data-publish-only hidden></strong><div data-publication-status role="status" aria-live="polite"></div></div>
                    <button type="submit" class="btn-primary" data-preview hidden>Переглянути перед надсиланням</button>
                    <button type="button" class="btn-primary" data-publish hidden disabled>Надіслати зараз</button>
                </div>
            </form>
            ${canSchedule ? `<section data-month-schedule ${canPublish ? 'hidden' : ''}>
                <form class="timeline-marketing-form" data-month-import>
                    <input type="hidden" name="importMonth" value="${M.esc(monthStart.slice(0, 7))}">
                    <label>Список подій<textarea name="importText" rows="5" maxlength="32000" required placeholder="Один сеанс на рядок: дата;час;тривалість;назва;опис;тип&#10;2026-12-06;16:00;;День Святого Миколая;Святкова програма;event"></textarea></label>
                    <details><summary>Промпт і приклади для ChatGPT</summary>
                        <p>Зчитай публічні заходи з афіші. Збережи місцевий час Europe/Kyiv дослівно. Один сеанс на рядок. Якщо час відсутній або нечіткий, залиш поле порожнім. Тривалість у хвилинах, порожнє поле означає 60 хвилин. Багатоденну акцію запиши один раз із двома датами. Години роботи парку пропусти.</p>
                        <pre class="timeline-afisha-publication-text">date;time;duration;title;description;type
2026-12-06;16:00;;День Святого Миколая;Святкова програма з подарунками;event
promotion;2026-12-03;2026-12-09;Таємниця зимової пошти;Щодня протягом роботи парку</pre>
                    </details>
                    <p data-import-status role="status"></p>
                    <ol data-import-preview class="afisha-timeline-import-preview" hidden aria-label="Рядки імпорту"></ol>
                    <button type="submit" class="btn-primary" data-import-action disabled>Перевірити розклад</button>
                </form>
                <section data-month-overview aria-label="Розклад місяця"></section>
                <button type="button" class="btn-secondary" data-cleanup>Очистити заходи місяця</button>
                <section data-cleanup-panel hidden aria-label="Вибір заходів для видалення"></section>
            </section>` : ''}`;

        const form = host.querySelector('[data-publication-form]');
        const month = host.querySelector('[data-month]');
        const tabs = [...host.querySelectorAll('[data-afisha-tab]')];
        const monthSteps = [...host.querySelectorAll('[data-month-step]')];
        const schedule = host.querySelector('[data-month-schedule]');
        const overview = schedule?.querySelector('[data-month-overview]');
        const importForm = schedule?.querySelector('[data-month-import]');
        const cleanup = schedule?.querySelector('[data-cleanup-panel]');
        const cleanupButton = schedule?.querySelector('[data-cleanup]');
        const preview = form.querySelector('[data-publication-preview]');
        const status = form.querySelector('[data-publication-status]');
        const previewButton = form.querySelector('[data-preview]');
        const publishButton = form.querySelector('[data-publish]');
        const saveButton = form.querySelector('[data-save-layout]');
        const layoutPanel = form.querySelector('[data-publication-layout]');
        const groupPanel = form.querySelector('[data-publication-recipients]');
        const path = '/afisha/announcements';
        const file = form.elements.layout;
        const selectedIds = () => [...groupPanel.querySelectorAll('input:checked')].map(input => input.value);
        const period = () => ({ from: form.elements.from.value, to: form.elements.to.value });
        const platformLabel = platform => platform === 'telegram' ? 'Telegram' : 'Чат CRM';
        let previewToken = null;
        let busy = false;
        let layoutSequence = 0;
        let choicesLoaded = false;
        let displayedLayoutId = null;
        let activeTab = canPublish ? 'layout' : 'schedule';
        let draftFile = null;
        let scheduleBusy = false;
        let currentMonth = month.value;

        const choose = form.querySelector('[data-choose]');
        const filename = form.querySelector('[data-file-name]');
        choose.addEventListener('click', () => file.click());
        const messagePanel = form.querySelector('#afishaMessagePreview');
        const messageHeading = messagePanel.querySelector('#afishaMessageHeading');
        form.querySelector('.afisha-preview-jump').addEventListener('click', () => {
            messagePanel.scrollTop = 0;
            messageHeading.focus({ preventScroll: true });
            messagePanel.scrollIntoView({ block: 'start', inline: 'nearest' });
        });

        function updateActions() {
            const count = selectedIds().length;
            form.querySelector('[data-count]').textContent = count ? `Обрано чатів · ${count}` : 'Оберіть хоча б один чат';
            form.querySelector('[data-preview-hint]').hidden = !preview.hidden;
            previewButton.hidden = activeTab !== 'publish' || Boolean(previewToken);
            publishButton.hidden = activeTab !== 'publish' || !previewToken;
            previewButton.disabled = busy || !count || Boolean(draftFile);
            choose.disabled = busy;
            saveButton.disabled = busy || !draftFile;
            for (const control of tabs) control.disabled = busy || scheduleBusy;
            for (const control of [...monthSteps, month]) control.disabled = busy || scheduleBusy || Boolean(draftFile);
        }

        function setBusy(value) {
            busy = value;
            for (const input of form.querySelectorAll('input')) input.disabled = value;
            updateActions();
            publishButton.disabled = value || !previewToken;
            form.setAttribute('aria-busy', String(value));
        }

        function clearPreview() {
            previewToken = null;
            preview.replaceChildren();
            preview.hidden = true;
            publishButton.disabled = true;
            status.textContent = '';
            updateActions();
        }

        async function showLayout(layout) {
            displayedLayoutId = null;
            layoutPanel.replaceChildren();
            filename.textContent = layout ? 'Збережений макет · ' + (activeTab === 'publish'
                ? `${period().from} — ${period().to}` : monthText(currentMonth)) : 'Файл не вибрано';
            choose.textContent = layout ? 'Замінити' : 'Обрати зображення';
            if (!layout) {
                layoutPanel.textContent = 'Текстова афіша без зображення.';
                return;
            }
            const image = document.createElement('img');
            image.alt = 'Макет афіші';
            layoutPanel.append(image);
            await M.loadAnnouncementImage(image, layout, business);
            if (image.isConnected) displayedLayoutId = layout.id;
        }

        const day = String.raw`(?:[1-9]|[12]\d|3[01])\s+(?:січня|лютого|березня|квітня|травня|червня|липня|серпня|вересня|жовтня|листопада|грудня)`;
        const dateLine = new RegExp(String.raw`^${day}(?:,\s+[а-яіїєґ’']+|\s+—\s+${day})?$`, 'u');

        function renderPart(part) {
            const content = part.split('\n').map(line => {
                const safe = M.esc(line);
                return dateLine.test(line) ? `<strong>${safe}</strong>` : safe;
            }).join('\n');
            return `<pre class="timeline-afisha-publication-text">${content}</pre>`;
        }

        async function loadOptions() {
            if (!canPublish) return;
            const sequence = ++layoutSequence;
            const dates = period();
            const valid = dates.from && dates.to && M.daysBetween(dates.from, dates.to) >= 0 && M.daysBetween(dates.from, dates.to) <= 30;
            const draft = form.querySelector('[data-preview-hint]');
            draft.textContent = valid ? 'Завантажуємо перегляд…' : '';
            if (!valid) {
                layoutPanel.replaceChildren();
                return;
            }
            const { layout, recipients } = await M.request(path + '/publication-options?' + new URLSearchParams(dates), 'GET', null, business);
            if (!host.isConnected || sequence !== layoutSequence) return;
            const previous = new Set(selectedIds());
            groupPanel.innerHTML = recipients.length ? recipients.map(group =>
                `<label class="afisha-choice"><input type="checkbox" value="${M.esc(group.id)}" ${(choicesLoaded ? previous.has(group.id) : group.selected) ? 'checked' : ''} ${busy ? 'disabled' : ''}>
                <span>${M.esc(group.name)}<small>${platformLabel(group.platform)}</small></span></label>`).join('') : 'Підключіть отримувачів у налаштуваннях розсилки.';
            choicesLoaded = true;
            updateActions();
            if (!draftFile) await showLayout(layout);
            if (!host.isConnected || sequence !== layoutSequence) return;
            try {
                const draftResult = await M.request(path + '/preview', 'POST', { ...dates, recipientIds: [], resend: false }, business);
                if (host.isConnected && sequence === layoutSequence) {
                    draft.innerHTML = draftResult.parts.map(renderPart).join('') || 'У цьому періоді немає записів для анонсу.';
                    if (overview && activeTab === 'schedule') overview.innerHTML = draft.innerHTML;
                }
            } catch {
                if (host.isConnected && sequence === layoutSequence) draft.textContent = 'Натисніть «Переглянути перед надсиланням», щоб завантажити текст.';
            }
        }

        function chooseFile(chosen) {
            if (busy || activeTab !== 'layout') return;
            clearPreview();
            draftFile = null;
            if (chosen && (!['image/jpeg', 'image/png'].includes(chosen.type) || chosen.size > 5 * 1024 * 1024)) {
                file.value = '';
                loadOptions().catch(() => {});
                status.textContent = 'Оберіть PNG або JPG до 5 МБ.';
            } else if (chosen) {
                draftFile = chosen;
                drop.querySelector('[data-clear-file]').hidden = false;
                displayedLayoutId = null;
                filename.textContent = chosen.name;
                choose.textContent = 'Замінити';
                const objectUrl = URL.createObjectURL(chosen);
                const image = document.createElement('img');
                image.alt = 'Вибраний макет';
                image.src = objectUrl;
                image.decode().catch(() => {}).finally(() => URL.revokeObjectURL(objectUrl));
                layoutPanel.replaceChildren(image);
            } else {
                loadOptions().catch(error => { status.textContent = error.message; });
            }
            updateActions();
        }
        const drop = form.querySelector('[data-drop-layout]');
        drop.addEventListener('dragover', event => event.preventDefault());
        drop.addEventListener('drop', event => {
            event.preventDefault();
            chooseFile(event.dataTransfer.files[0]);
        });
        form.addEventListener('input', event => {
            if (event.target === file) chooseFile(file.files[0]);
            else clearPreview();
        });
        form.addEventListener('change', event => {
            if (event.target !== form.elements.from && event.target !== form.elements.to) return;
            file.value = '';
            draftFile = null;
            displayedLayoutId = null;
            layoutPanel.replaceChildren();
            setBusy(false);
            loadOptions().catch(error => { status.textContent = error.message; });
        });

        function applyMonth() {
            if (!month.value || !month.validity.valid) {
                month.value = currentMonth;
                return;
            }
            if (month.value !== currentMonth) {
                currentMonth = month.value;
                file.value = '';
                draftFile = null;
                if (importForm) {
                    importForm.elements.importMonth.value = currentMonth;
                    importForm.dispatchEvent(new Event('input', { bubbles: true }));
                }
                if (cleanup) {
                    cleanup.hidden = true;
                    cleanup.replaceChildren();
                }
            }
            const bounds = monthBounds(currentMonth);
            form.elements.from.value = bounds.from;
            form.elements.to.value = bounds.to;
            clearPreview();
            loadOptions().catch(error => { status.textContent = error.message; });
        }

        function changeMonth() {
            const previous = currentMonth;
            applyMonth();
            if (currentMonth !== previous) options.onMonthChange?.(currentMonth);
        }

        month.addEventListener('change', changeMonth);
        monthSteps.forEach(button => button.addEventListener('click', () => {
            const next = new Date(currentMonth + '-01T12:00:00Z');
            next.setUTCMonth(next.getUTCMonth() + Number(button.dataset.monthStep));
            month.value = next.toISOString().slice(0, 7);
            changeMonth();
        }));

        function selectTab(name) {
            const button = tabs.find(tab => tab.dataset.afishaTab === name);
            if (!button || name === activeTab) return Boolean(button);
            if (draftFile) {
                status.textContent = 'Збережіть вибране зображення перед переходом або приберіть його.';
                return false;
            }
            activeTab = name;
            tabs.forEach(tab => tab.removeAttribute('aria-current'));
            button.setAttribute('aria-current', 'page');
            form.hidden = activeTab === 'schedule';
            if (schedule) schedule.hidden = activeTab !== 'schedule';
            form.querySelectorAll('[data-layout-only]').forEach(item => { item.hidden = activeTab !== 'layout'; });
            form.querySelectorAll('[data-publish-only]').forEach(item => { item.hidden = activeTab !== 'publish'; });
            form.querySelector(activeTab === 'publish' ? '[data-message-art]' : '[data-layout-thumbnail]').append(layoutPanel);
            applyMonth();
            return true;
        }
        tabs.forEach(button => button.addEventListener('click', () => selectTab(button.dataset.afishaTab)));

        drop.querySelector('[data-clear-file]').addEventListener('click', () => {
            file.value = '';
            drop.querySelector('[data-clear-file]').hidden = true;
            chooseFile(null);
        });

        if (importForm) {
            const setScheduleBusy = value => {
                scheduleBusy = value;
                cleanupButton.disabled = value;
                updateActions();
            };
            const refreshSchedule = async changedDates => {
                await options.onScheduleChanged?.(changedDates);
                await loadOptions();
            };
            root.AfishaImportForm.bind(importForm, {
                request: draft => M.request('/afisha/timeline/import', 'POST', draft, business),
                onSaved: (_, changedDates) => refreshSchedule(changedDates),
                onBusy: setScheduleBusy
            });
            cleanupButton.addEventListener('click', async () => {
                const targetMonth = currentMonth;
                const label = monthText(targetMonth);
                cleanup.hidden = false;
                cleanup.textContent = 'Завантажуємо перелік…';
                setScheduleBusy(true);
                try {
                    const { items } = await M.request('/afisha/month-cleanup?' + new URLSearchParams({ month: targetMonth }), 'GET', null, business);
                    if (!host.isConnected) return;
                    cleanup.innerHTML = `<h4>ParkRozvag · ${M.esc(label)} · Заходів: ${items.length}</h4>
                        <p>Позначте записи для видалення. Для старих записів джерело може бути невідомим.</p>
                        <div class="afisha-cleanup-list">${items.map(item => `<div class="afisha-cleanup-row"><label class="afisha-choice">
                            <input type="checkbox" value="${Number(item.id)}">
                            <span>${M.esc(item.date)} · ${M.esc(item.time)} · ${M.esc(item.title)}
                                <small>${Number(item.duration)} хв · ${item.source === 'import' ? 'Імпорт' : 'Джерело невідоме'}</small></span></label>
                            <a href="/afisha?event=${Number(item.id)}&amp;date=${encodeURIComponent(item.date)}">Відкрити в афіші</a></div>`).join('')}</div>
                        <p data-cleanup-status role="status"></p>
                        <div class="timeline-marketing-actions"><button type="button" class="btn-secondary" data-cancel-cleanup>Скасувати</button>
                            <button type="button" class="btn-secondary" data-confirm-cleanup disabled>Видалити вибрані (0)</button></div>`;
                    const selected = () => {
                        const ids = new Set([...cleanup.querySelectorAll('input:checked')].map(input => Number(input.value)));
                        return items.filter(item => ids.has(item.id)).map(({ id, revision }) => ({ id, revision }));
                    };
                    const cancel = cleanup.querySelector('[data-cancel-cleanup]');
                    const confirm = cleanup.querySelector('[data-confirm-cleanup]');
                    cleanup.onchange = () => {
                        const count = selected().length;
                        confirm.disabled = count === 0 || count > 300;
                        confirm.textContent = `Видалити вибрані (${count})`;
                    };
                    cancel.addEventListener('click', () => {
                        cleanup.hidden = true;
                        cleanup.replaceChildren();
                        cleanupButton.focus();
                    });
                    confirm.addEventListener('click', async () => {
                        const rows = selected();
                        if (!rows.length || scheduleBusy) return;
                        setScheduleBusy(true);
                        const selection = [...cleanup.querySelectorAll('input, button')];
                        selection.forEach(control => { control.disabled = true; });
                        try {
                            const { deleted } = await M.request('/afisha/month-cleanup', 'POST', { month: targetMonth, selected: rows }, business);
                            cleanup.textContent = `Видалено за ${label}: ${deleted.length}.`;
                            await refreshSchedule(deleted.map(item => item.date));
                        } catch (error) {
                            const message = cleanup.querySelector('[data-cleanup-status]');
                            if (message) message.textContent = error.message;
                            selection.forEach(control => { control.disabled = false; });
                            if (error.status === 409) confirm.disabled = true;
                        } finally {
                            setScheduleBusy(false);
                        }
                    });
                    cancel.focus();
                } catch (error) {
                    cleanup.textContent = error.message;
                } finally {
                    setScheduleBusy(false);
                }
            });
        }
        saveButton.addEventListener('click', async () => {
            if (busy || !draftFile || !form.reportValidity()) return;
            const body = new FormData();
            for (const [name, value] of Object.entries(period())) body.append(name, value);
            body.append('layout', draftFile);
            clearPreview();
            setBusy(true);
            try {
                const { layout } = await M.request(path + '/layout', 'PUT', body, business);
                if (!host.isConnected) return;
                file.value = '';
                draftFile = null;
                drop.querySelector('[data-clear-file]').hidden = true;
                await showLayout(layout);
                status.textContent = 'Афішу збережено за ' + monthText(currentMonth) + '.';
            } catch (error) {
                if (host.isConnected) status.textContent = error.message;
            } finally {
                if (host.isConnected) setBusy(false);
            }
        });

        form.addEventListener('submit', async event => {
            event.preventDefault();
            if (activeTab !== 'publish' || busy || draftFile || !selectedIds().length || previewToken) return;
            clearPreview();
            const from = form.elements.from.value;
            const to = form.elements.to.value;
            if (M.daysBetween(from, to) < 0 || M.daysBetween(from, to) > 30) {
                status.textContent = 'Виберіть період від 1 до 31 дня.';
                return;
            }
            setBusy(true);
            status.textContent = 'Готуємо допис…';
            try {
                const resend = form.elements.resend.checked;
                const result = await M.request(path + '/preview', 'POST', { from, to, recipientIds: selectedIds(), resend }, business);
                if (!host.isConnected) return;
                if (!result.layout || displayedLayoutId !== result.layout.id) {
                    await showLayout(result.layout);
                }
                const groups = result.recipients || [];
                const parts = result.parts || [];
                if (!parts.length) {
                    status.textContent = 'У цьому періоді немає записів для анонсу.';
                    return;
                }
                const states = new Map(result.deliveryState.map(item => [item.id, item]));
                const hasTarget = groups.some(group => {
                    const state = states.get(group.id);
                    return !state.blocked && (!state.sent || (resend && state.updated));
                });
                preview.innerHTML = `<h4>Отримувачі</h4><ul>${groups.map(group => {
                    const state = states.get(group.id);
                    const detail = state.blocked ? ' · Перевірте попередню спробу в журналі'
                        : state.updated ? ' · Афішу змінено після доставки'
                            : state.sent ? ' · Уже доставлено' : '';
                    return `<li>${M.esc(group.name)} · ${platformLabel(group.platform)}${detail}</li>`;
                }).join('')}</ul>
                    <h4>Текст допису</h4>${parts.map((part, index) =>
                        `<div>${parts.length > 1 ? `<strong>Частина ${index + 1} з ${parts.length}</strong>` : ''}${renderPart(part)}</div>`).join('')}`;
                preview.hidden = false;
                previewToken = hasTarget ? result.previewToken : null;
                status.textContent = !groups.length ? 'Оберіть принаймні одного отримувача.'
                    : previewToken ? '' : 'Для вибраних отримувачів немає нової доставки.';
            } catch (error) {
                if (host.isConnected) status.textContent = error.message;
            } finally {
                if (host.isConnected) setBusy(false);
            }
        });

        publishButton.addEventListener('click', async () => {
            if (busy || !previewToken) return;
            setBusy(true);
            status.textContent = 'Ставимо допис у чергу…';
            try {
                const { queued } = await M.request(path + '/publish', 'POST', {
                    previewToken, recipientIds: selectedIds(), resend: form.elements.resend.checked
                }, business);
                if (!host.isConnected) return;
                previewToken = null;
                options.onPublished?.();
                status.textContent = queued ? 'Допис поставлено в чергу. Результати з’являться в журналі розсилки.'
                    : 'Допис уже є в черзі або журналі.';
            } catch (error) {
                if (!host.isConnected) return;
                if (error.status === 409) clearPreview();
                status.textContent = error.message;
            } finally {
                if (host.isConnected) setBusy(false);
            }
        });
        updateActions();
        loadOptions().catch(error => { status.textContent = error.message; });

        return {
            month: () => currentMonth,
            canChangeMonth: () => !busy && !scheduleBusy && !draftFile,
            setMonth(value) {
                if (value === currentMonth) return true;
                if (busy || scheduleBusy || draftFile) return false;
                month.value = value;
                applyMonth();
                return currentMonth === value;
            },
            showTab: selectTab,
            tabs: () => tabs.map(tab => tab.dataset.afishaTab)
        };
    }

    root.AfishaMonthWorkspace = { mount, monthBounds, monthText };
})(typeof window !== 'undefined' ? window : globalThis);
