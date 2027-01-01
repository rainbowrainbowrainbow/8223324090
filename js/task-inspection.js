(function (global) {
    'use strict';

    const morningTitle = 'Ранковий обхід адміністратора';
    const morningRoute = [
        'Прийняти зміну. Звірити відкриті зони й відповідальних на зміні.',
        'Переглянути відкриті поломки. Звірити стан на місці й прив’язати чинну задачу, якщо поломка лишилася.',
        'Дитяча зона: лабіринт і тюбінг. Лабіринт — покриття, сітки, кріплення, сухий басейн. Тюбінг — кріплення гірки, знос покриття, тюби.',
        'Дитяча зона: кінотеатр і пісок. Кінотеатр — проєктор, звук, безпечне підключення, пуфи. Кінетичний пісок — чистота, сторонні предмети, вологість.',
        'Дитяча зона: будиночок, конструктори, розфарбовки, кнопочна стіна. Цілісність, зламані деталі, наявність матеріалів, сенсори кнопочної стіни.',
        'Бульбашкова (УФ) кімната. Перевірити чистоту й чи заряджені бульбашки.',
        'Батутна зона. Переконатися, що інструктор оглянув червону й зелену зони, поролонову яму, скалодром, платформи й канатку.',
        'Передня ігрова зона. Автомати, тенісні столи, футбол, лабіринт «соти», гірка «зайчик», батут для малих дітей.',
        'Тарзанка, смуга перешкод і приставки. Тарзанка — канат, кріплення, зона приземлення. Смуга — стійкість конструкцій, мати. Приставки — підключення, геймпади.',
        'Передати підсумок. Надіслати директору парку й арт-директору: поломки, відповідальні, обмежений доступ і пропуски.'
    ];
    const labels = { pending: 'Не перевірено', ok: 'Усе гаразд', issue: 'Є проблема', skipped: 'Не вдалося оглянути' };
    const escape = value => global.escapeHtml(String(value ?? ''));

    function composerMarkup() {
        // The first owner watches the repairs of the trial run. A buyer's separate copy has no such person.
        const pilot = global.CrmCompany?.separateCopy === true ? '' : `
            <label data-inspection-pilot-label hidden><input type="checkbox" data-inspection-pilot> Додати Сергія спостерігачем за поломками під час цього обходу</label>`;
        return `<details class="task-inspection-composer">
            <summary>Додати чек-лист</summary>
            <div class="task-inspection-buttons">
                <button type="button" data-inspection-template>${morningTitle}</button>
                <button type="button" data-inspection-add>Додати пункт</button>
            </div>
            <ol data-inspection-draft></ol>${pilot}
            <p role="status" data-inspection-draft-status></p>
        </details>`;
    }

    function bindComposer(form) {
        const list = form?.querySelector('[data-inspection-draft]');
        if (!list || list.dataset.bound) return;
        list.dataset.bound = 'true';
        const status = form.querySelector('[data-inspection-draft-status]');
        const add = form.querySelector('[data-inspection-add]');
        const template = form.querySelector('[data-inspection-template]');
        let sequence = 0;
        // Item fields grow with their text so a long route step is read without scrolling inside it.
        function fitField(field) {
            if (!field.scrollHeight) return;
            field.style.height = 'auto';
            field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
        }
        list.addEventListener('input', event => { if (event.target.matches('textarea')) fitField(event.target); });
        list.closest('details')?.addEventListener('toggle', () => list.querySelectorAll('textarea').forEach(fitField));
        global.addEventListener('resize', () => list.querySelectorAll('textarea').forEach(fitField));
        function update() {
            [...list.children].forEach((row, index) => {
                row.querySelector('label').textContent = `Пункт ${index + 1}`;
                const item = `пункт ${index + 1}`;
                row.querySelector('[data-up]').setAttribute('aria-label', `Вище: ${item}`);
                row.querySelector('[data-down]').setAttribute('aria-label', `Нижче: ${item}`);
                row.querySelector('[data-remove]').setAttribute('aria-label', `Прибрати: ${item}`);
                row.querySelector('[data-up]').disabled = index === 0;
                row.querySelector('[data-down]').disabled = index + 1 === list.children.length;
            });
            add.disabled = list.children.length >= 100;
            template.disabled = list.children.length > 0;
            const pilot = form.querySelector('[data-inspection-pilot-label]');
            if (!pilot) return;
            pilot.hidden = !list.children.length;
            if (pilot.hidden) pilot.querySelector('input').checked = false;
        }
        function append(title = '') {
            const row = document.createElement('li');
            const id = `task-inspection-draft-${++sequence}`;
            row.className = 'task-inspection-draft-item';
            row.innerHTML = `<label for="${id}"></label><textarea id="${id}" rows="2" maxlength="1000"></textarea>
                <div class="task-inspection-buttons task-inspection-row-buttons">
                    <button type="button" data-up aria-label="Вище" title="Вище"><span aria-hidden="true">↑</span></button>
                    <button type="button" data-down aria-label="Нижче" title="Нижче"><span aria-hidden="true">↓</span></button>
                    <button type="button" data-remove aria-label="Прибрати" title="Прибрати"><span aria-hidden="true">×</span></button>
                </div>`;
            const field = row.querySelector('textarea');
            field.value = title;
            list.append(row);
            fitField(field);
            return row;
        }
        add.addEventListener('click', () => {
            append().querySelector('textarea').focus();
            update();
        });
        template.addEventListener('click', () => {
            morningRoute.forEach(append);
            const title = form.querySelector('#cabinetTaskTitle');
            if (title && !title.value.trim()) {
                title.value = morningTitle;
                title.dispatchEvent(new Event('input', { bubbles: true }));
            }
            update();
            status.textContent = 'Шаблон додано. Пункти можна змінити.';
            list.querySelector('textarea')?.focus();
        });
        list.addEventListener('click', event => {
            const button = event.target.closest('button');
            if (!button) return;
            const row = button.closest('li');
            if (button.matches('[data-remove]')) {
                const next = row.nextElementSibling || row.previousElementSibling;
                row.remove();
                update();
                (next?.querySelector('textarea') || add).focus();
                return;
            }
            if (button.matches('[data-up]')) list.insertBefore(row, row.previousElementSibling);
            else if (button.matches('[data-down]')) list.insertBefore(row.nextElementSibling, row);
            update();
            row.querySelector('textarea').focus();
        });
    }

    function readComposer(form) {
        const inputs = Array.from(form.querySelectorAll('[data-inspection-draft] textarea'));
        const blank = inputs.find(input => !input.value.trim());
        if (blank) {
            blank.closest('details').open = true;
            blank.focus();
            throw new Error('Заповніть або приберіть порожній пункт чек-листа.');
        }
        return inputs.map(input => input.value.trim());
    }

    function render(task, editable) {
        if (global.LocationRound?.isRound(task)) return global.LocationRound.render();
        const items = (task.checklist || []).filter(item => item.inspection_status);
        const checked = items.filter(item => item.inspection_status !== 'pending').length;
        if (!items.length) return '<section data-inspection-root hidden><ul data-inspection-origins></ul></section>';
        return `<section class="task-inspection" data-inspection-root aria-label="Чек-лист">
            <h3 tabindex="-1">Чек-лист</h3>
            <p>${checked} з ${items.length} пунктів перевірено або пояснено</p>
            <ul data-inspection-origins hidden></ul>
            <ol class="task-inspection-list">${items.map(item => {
                const title = item.title.split('. ')[0];
                const guidance = item.title.length === title.length ? '' : item.title.slice(title.length + 2);
                return `
                <li data-inspection-item="${Number(item.id)}">
                    <fieldset>
                        <legend>${escape(title)}</legend>
                        ${guidance ? `<p>${escape(guidance)}</p>` : ''}
                        <p>${labels[item.inspection_status]}</p>
                        ${item.inspection_note && item.inspection_status !== 'issue' ? `<p>${escape(item.inspection_note)}</p>` : ''}
                        <ul data-inspection-repairs></ul>
                        ${editable ? controls(item, task.task_mode === 'work' && task.visibility === 'team') : ''}
                        <p data-inspection-status role="status"></p>
                    </fieldset>
                </li>`;
            }).join('')}</ol>
        </section>`;
    }

    function controls(item, teamTask) {
        const id = Number(item.id);
        return `<div class="task-inspection-buttons">
                ${item.inspection_status !== 'issue' ? '<button type="button" data-inspection-ok>Усе гаразд</button>' : ''}
            </div>
            ${item.inspection_status !== 'issue' ? `<details>
                <summary>Додати коментар до відмітки «Усе гаразд»</summary>
                <form data-inspection-comment>
                    <label for="inspection-comment-${id}">Коментар</label>
                    <textarea id="inspection-comment-${id}" name="note" maxlength="2000" rows="2">${item.inspection_status === 'ok' ? escape(item.inspection_note) : ''}</textarea>
                    <button type="submit">Зберегти відмітку з коментарем</button>
                </form>
            </details><details>
                <summary>Не вдалося оглянути</summary>
                <form data-inspection-skip>
                    <label for="inspection-skip-${id}">Причина пропуску</label>
                    <textarea id="inspection-skip-${id}" name="reason" maxlength="2000" required rows="2">${item.inspection_status === 'skipped' ? escape(item.inspection_note) : ''}</textarea>
                    <button type="submit">Зберегти причину</button>
                </form>
            </details>` : ''}
            ${teamTask ? `<details data-inspection-issue>
                <summary>${item.inspection_status === 'issue' ? 'Додати ще поломку' : 'Є проблема'}</summary>
                <form data-inspection-create>
                    <label for="inspection-title-${id}">Коротка назва поломки</label>
                    <input id="inspection-title-${id}" name="title" maxlength="180" required>
                    <label for="inspection-note-${id}">Що і де поламалось</label>
                    <textarea id="inspection-note-${id}" name="note" maxlength="2000" required rows="2"></textarea>
                    <label for="inspection-done-${id}">Що вже зробили</label>
                    <textarea id="inspection-done-${id}" name="stepsTaken" maxlength="2000" rows="2"></textarea>
                    <label for="inspection-next-${id}">Що ще треба зробити</label>
                    <textarea id="inspection-next-${id}" name="nextSteps" maxlength="2000" rows="2"></textarea>
                    <label for="inspection-owner-${id}">Відповідальний</label>
                    <select id="inspection-owner-${id}" name="owner" required><option value="">Оберіть відповідального</option></select>
                    <button type="submit" data-inspection-create-submit disabled>Створити задачу на поломку</button>
                </form>
                <form data-inspection-link>
                    <label for="inspection-existing-${id}">Номер відкритої задачі на поломку</label>
                    <input id="inspection-existing-${id}" name="repairId" inputmode="numeric" pattern="[1-9][0-9]{0,9}" required>
                    <label for="inspection-link-note-${id}">Що і де виявлено</label>
                    <textarea id="inspection-link-note-${id}" name="note" maxlength="2000" required rows="2"></textarea>
                    <button type="submit">Прив’язати задачу</button>
                </form>
            </details>` : ''}`;
    }

    function addTaskLink(list, link, context) {
        const row = document.createElement('li');
        const anchor = document.createElement('a');
        anchor.href = global.TaskLinks.taskUrl(link.id, { businessContext: context });
        anchor.textContent = link.relation === 'inspection'
            ? `З обходу #${link.id} · ${link.title}`
            : `#${link.id} · ${link.title}`;
        row.append(anchor);
        if (link.note) {
            const note = document.createElement('p');
            note.textContent = link.note;
            row.append(note);
        }
        if (window.TELEGRAM_WORK_ENABLED && link.relation === 'repair' && context === 'event_genix') {
            const delivery = document.createElement('p');
            const labels = { sent: 'доставлено', pending: 'у черзі', retry: 'повторна спроба', sending: 'надсилається' };
            delivery.textContent = 'Telegram для спостерігачки · ' + (labels[link.telegram_status] || 'доставку не підтверджено');
            row.append(delivery);
        }
        list.append(row);
        list.hidden = false;
    }

    function bind(root, task, api, reload, signal) {
        if (!root) return;
        if (global.LocationRound?.isRound(task)) return global.LocationRound.bind(root, task, api, reload, signal);
        let busy = false;
        const request = async call => {
            const result = await call;
            if (!result?.success) throw new Error(result?.error || 'Не вдалося зберегти. Спробуйте ще раз.');
            return result;
        };
        void api.links(signal).then(result => {
            if (!root.isConnected) return;
            for (const link of result.links || []) {
                const list = link.relation === 'inspection' ? root.querySelector('[data-inspection-origins]')
                    : root.querySelector(`[data-inspection-item="${Number(link.subtask_id)}"] [data-inspection-repairs]`);
                if (list) {
                    root.hidden = false;
                    addTaskLink(list, link, task.business_context);
                }
            }
        }).catch(() => {});
        for (const row of root.querySelectorAll('[data-inspection-item]')) {
            const itemId = Number(row.dataset.inspectionItem);
            const status = row.querySelector('[data-inspection-status]');
            const issue = row.querySelector('[data-inspection-issue]');
            const create = row.querySelector('[data-inspection-create]');
            const link = row.querySelector('[data-inspection-link]');
            const skip = row.querySelector('[data-inspection-skip]');
            const comment = row.querySelector('[data-inspection-comment]');
            const fieldset = row.querySelector('fieldset');
            let pendingCreate;
            async function perform(work, successMessage) {
                if (busy) return;
                busy = true;
                fieldset.disabled = true;
                status.textContent = 'Збереження…';
                try {
                    const result = await request(work());
                    await reload();
                    const next = document.querySelector(`[data-inspection-item="${itemId}"]`);
                    const nextStatus = next?.querySelector('[data-inspection-status]');
                    if (nextStatus) nextStatus.textContent = successMessage + (result.observerNotification?.message ? ' ' + result.observerNotification.message : '');
                    const heading = next?.querySelector('legend');
                    if (heading) {
                        heading.tabIndex = -1;
                        heading.focus({ preventScroll: true });
                    }
                } catch (error) {
                    status.textContent = error.message;
                } finally {
                    fieldset.disabled = false;
                    busy = false;
                }
            }
            row.querySelector('[data-inspection-ok]')?.addEventListener('click',
                () => void perform(() => api.save(itemId, { status: 'ok' }), 'Відмітку збережено.'));
            comment?.addEventListener('submit', event => {
                event.preventDefault();
                const note = comment.elements.note.value;
                void perform(() => api.save(itemId, { status: 'ok', note }), 'Відмітку збережено.');
            });
            skip?.addEventListener('submit', event => {
                event.preventDefault();
                const note = skip.elements.reason.value;
                void perform(() => api.save(itemId, { status: 'skipped', note }), 'Причину збережено.');
            });
            issue?.addEventListener('toggle', async () => {
                if (!issue.open || create.elements.owner.options.length > 1) return;
                try {
                    const result = await api.people(itemId, signal);
                    if (!create.isConnected) return;
                    // MD-13: two people with one name ("Іра") get their login added to tell them apart.
                    const labelCount = new Map();
                    for (const person of result.people) labelCount.set(person.label, (labelCount.get(person.label) || 0) + 1);
                    for (const person of result.people) {
                        const twin = labelCount.get(person.label) > 1 && person.username && person.username !== person.label;
                        create.elements.owner.add(new Option(twin ? `${person.label} (${person.username})` : person.label, person.id));
                    }
                    if (result.defaultOwnerId) {
                        create.elements.owner.value = String(result.defaultOwnerId);
                    }
                    create.querySelector('[data-inspection-create-submit]').disabled = !result.people.length;
                } catch {
                    status.textContent = 'Не вдалося завантажити виконавців. Закрийте й знову відкрийте пункт.';
                }
            });
            create?.addEventListener('submit', event => {
                event.preventDefault();
                const fields = Object.fromEntries(new FormData(create));
                if (!fields.title.trim() || !fields.note.trim()) {
                    status.textContent = 'Вкажіть назву і короткий опис поломки.';
                    create.elements[fields.title.trim() ? 'note' : 'title'].focus();
                    return;
                }
                const signature = JSON.stringify(fields);
                if (pendingCreate?.signature !== signature) {
                    pendingCreate = { signature, key: global.crypto.randomUUID() };
                }
                void perform(() => api.create(itemId, fields, pendingCreate.key), 'Задачу на поломку збережено.');
            });
            link?.addEventListener('submit', event => {
                event.preventDefault();
                const fields = Object.fromEntries(new FormData(link));
                void perform(() => api.link(itemId, fields), 'Задачу прив’язано.');
            });
        }
    }

    global.TaskInspection = Object.freeze({ composerMarkup, bindComposer, readComposer, render, bind });
})(window);
