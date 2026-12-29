/* Daily location round: shared API client, place check flow, and the task card (variant A). */
(function (global) {
    'use strict';

    const SOURCE = 'location_rounds';
    const POLL_MS = 10000;
    const DONE = ['done', 'archived', 'cancelled'];
    const sections = { manual: 'Вручну', scan: 'Скануй QR на місці', final: 'Наприкінці' };
    const labels = { pending: 'Не закрито', ok: 'Усе гаразд', issue: 'Є проблема', skipped: 'Не вдалося оглянути' };
    const marks = { ok: '✓', issue: '!', skipped: '–', pending: '' };
    const methods = { scan: 'скан', manual: 'вручну', qr_damaged: 'QR пошкоджено' };
    const markLabels = { green: 'Підтверджено', yellow: 'Частково', red: 'Не підтверджено' };
    const placeWarning = 'Під час скану перевіряється, що ти в парку. Місце скану може зберігатися до тижня.';

    const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[char]));
    const time = value => new Date(value).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' });

    async function call(path, { method = 'GET', body, signal } = {}) {
        // Rounds belong to the park, whichever business the person has open.
        const headers = { ...global.getAuthHeaders(body !== undefined), 'X-Business-Context': 'event_genix' };
        delete headers['X-Business-Scope'];
        delete headers['X-Business-Contexts'];
        let response;
        try {
            response = await fetch('/api/location-rounds' + path, {
                method, headers, signal, cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body)
            });
        } catch (error) {
            if (error.name === 'AbortError') throw error;
            throw new Error('Немає зв’язку. Перевір інтернет і спробуй ще раз.');
        }
        const data = await response.json().catch(() => ({}));
        if (response.ok && data.success) return data;
        const error = new Error(response.status === 403 && !data.code
            ? 'Цей розділ тобі недоступний.' : data.error || 'Не вдалося виконати дію. Спробуй ще раз.');
        error.code = data.code;
        error.status = response.status;
        throw error;
    }

    function findPlace() {
        return new Promise(resolve => {
            if (!global.navigator.geolocation) return resolve({ status: 'unknown' });
            global.navigator.geolocation.getCurrentPosition(
                ({ coords }) => resolve({ status: 'ok', lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy }),
                error => resolve({ status: error.code === 1 ? 'denied' : 'unknown' }),
                { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }
            );
        });
    }

    // The server says when it needs the place, so the phone asks for location only when the check is on.
    async function withPlace(send, { say = () => {}, askManual = async () => false } = {}) {
        let geo = null;
        let acceptUnknown = false;
        for (;;) {
            try {
                return await send({ geo, acceptUnknown });
            } catch (error) {
                if (error.code === 'ROUND_GEO_REQUIRED' && !geo) say(placeWarning + ' Визначаємо місце…');
                else if (error.code === 'ROUND_GEO_UNDETERMINED' && !acceptUnknown) {
                    acceptUnknown = await askManual(error);
                    if (acceptUnknown) continue;
                    say('Визначаємо місце…');
                } else throw error;
                geo = await findPlace();
            }
        }
    }

    const closedLine = item => item.status === 'pending' ? ''
        : [item.closedBy?.name, item.closedAt && time(item.closedAt), methods[item.method]].filter(Boolean).join(' · ');

    // The two kinds differ in wording and in where the task goes: cleaning never lands in the list of open repairs.
    const kinds = {
        repair: { name: 'Полагодити', title: 'Що зламалося' },
        cleaning: { name: 'Прибрати', title: 'Що прибрати' }
    };

    function problemForm(item) {
        const id = Number(item.id);
        return `<form data-round-problem hidden>
            <fieldset class="lr-kinds"><legend>Що потрібно зробити</legend>${Object.entries(kinds).map(([value, kind]) =>
                `<label class="lr-switch"><input type="radio" name="kind" value="${value}" required>${kind.name}</label>`).join('')}</fieldset>
            <label for="round-title-${id}" data-round-title>${kinds.repair.title}</label>
            <input id="round-title-${id}" name="title" maxlength="180" required>
            <label for="round-note-${id}">Де саме й що видно</label>
            <textarea id="round-note-${id}" name="note" maxlength="2000" rows="2" required></textarea>
            <label for="round-owner-${id}">Відповідальний</label>
            <select id="round-owner-${id}" name="owner" required><option value="">Обери людину</option></select>
            <p class="lr-hint" data-round-zone></p>
            <button type="submit" class="lr-primary">Створити задачу</button>
        </form>`;
    }

    function reasonForm(item, action, label, button) {
        const id = `round-${action}-${Number(item.id)}`;
        return `<form data-round-reason="${action}" hidden><label for="${id}">${label}</label>
            <textarea id="${id}" name="note" maxlength="500" rows="2" required></textarea>
            <button type="submit" class="lr-primary">${button}</button></form>`;
    }

    const repairStates = { todo: 'нова', done: 'виконано', archived: 'в архіві', cancelled: 'скасовано' };
    const repairName = repair => {
        const name = `№${Number(repair.id)}: ${esc(repair.title)}`;
        return repair.canOpen ? `<a href="${esc(taskHref(repair.id))}">${name}</a>` : name;
    };

    function repairMarkup(repair) {
        const due = repair.deadline || repair.date;
        const day = due && new Date(due).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', timeZone: 'Europe/Kyiv' });
        return `<li data-round-repair="${Number(repair.id)}" tabindex="-1"><b>${repairName(repair)}</b>
            <span>${esc([repair.owner || 'без виконавця', repairStates[repair.status] || 'у роботі', day && `до ${day}`].filter(Boolean).join(' · '))}</span>
            ${repair.notReady ? '<strong class="lr-late">Зона не готова: парк уже відкрито</strong>' : ''}
            ${repair.checkedAt ? `<span>Перевірено: ${esc([repair.checkedBy, time(repair.checkedAt)].filter(Boolean).join(', '))}</span>` : ''}
            ${repair.remindedAt && !DONE.includes(repair.status) ? `<span>Нагадано о ${esc(time(repair.remindedAt))}</span>` : ''}
            ${repair.canRemind ? '<div class="lr-actions"><button type="button" data-round-follow="remind">Нагадати</button></div>' : ''}
            ${repair.canCheck ? '<div class="lr-actions"><button type="button" data-round-follow="check">Перевірено, усе зроблено</button></div>' : ''}
            <p role="status" data-round-status></p></li>`;
    }

    function itemMarkup(item, view, open) {
        const pending = item.status === 'pending';
        const scan = item.section === 'scan';
        const actions = !view.canClose ? '' : `${pending && scan ? '<p class="lr-hint">Наведи камеру телефона на QR-код цієї локації.</p>' : ''}
            <div class="lr-actions">
                ${pending && !scan ? '<button type="button" class="lr-primary" data-round-ok>Усе гаразд</button>' : ''}
                ${!pending || !scan ? '<button type="button" class="lr-danger" data-round-show="problem">Є проблема</button>' : ''}
                ${pending && scan ? '<button type="button" data-round-show="qr_damaged">QR пошкоджено</button>' : ''}
                ${pending ? '<button type="button" data-round-show="skipped">Не вдалося оглянути</button>' : ''}
            </div>
            ${!pending || !scan ? problemForm(item) : ''}
            ${pending && scan ? reasonForm(item, 'qr_damaged', 'Що з QR-кодом', 'Закрити без скану') : ''}
            ${pending ? reasonForm(item, 'skipped', 'Чому не вдалося оглянути', 'Зберегти причину') : ''}`;
        return `<li><details class="lr-item" data-round-item="${Number(item.id)}" data-status="${esc(item.status)}"${open ? ' open' : ''}>
            <summary><span class="lr-dot" aria-hidden="true">${marks[item.status] || ''}</span>
                <span><b>${esc(item.title)}</b><small>${esc(closedLine(item) || labels[item.status])}</small></span>
                <span class="lr-state">${pending ? '' : esc(labels[item.status])}</span></summary>
            <div class="lr-body">
                ${item.checks.length ? `<ul>${item.checks.map(check => `<li>${esc(check)}</li>`).join('')}</ul>` : ''}
                ${item.note && item.status !== 'issue' ? `<p>${esc(item.note)}</p>` : ''}
                ${item.repairs.map(repair => `<p>${repairName(repair)} · ${repairStates[repair.status] || 'у роботі'}</p>`).join('')}
                ${actions}
                <p role="status" data-round-status></p>
            </div></details></li>`;
    }

    const taskHref = id => global.TaskLinks?.taskUrl(id, { businessContext: 'event_genix' })
        || `/profile?tab=myday&open=${Number(id)}&businessContext=event_genix`;

    function viewMarkup(view, open) {
        const percent = view.total ? Math.round(view.closed / view.total * 100) : 0;
        const people = view.people.map(person =>
            `<li>${esc(person.name)} · закрито ${person.closed}${person.onShift ? '' : ' · зараз не на зміні'}</li>`).join('');
        const repairs = view.items.flatMap(item => item.repairs);
        return `<header class="lr-head">
                <h3 tabindex="-1">Обхід відділу адміністраторів</h3>
                ${view.testMode ? '<p class="lr-note">Тестовий режим: обхід і задачі з нього бачиш лише ти.</p>' : ''}
                <p>${view.deadline ? `Закрити до ${esc(time(view.deadline))}` : ''}</p>
                <progress max="${view.total}" value="${view.closed}" aria-label="Закрито ${percent}%"></progress>
                <p><strong>${view.closed} із ${view.total} закрито</strong></p>
                <ul class="lr-people" aria-label="Хто на зміні">${people || '<li>На зміні немає адміністраторів.</li>'}</ul>
                ${view.withoutAccount.length ? `<p class="lr-note">Без акаунта CRM: ${esc(view.withoutAccount.join(', '))}. Обхід закривають інші на зміні.</p>` : ''}
                ${view.fallbackReason ? `<p class="lr-note">Чому обхід у тебе: ${esc(view.fallbackReason)}</p>` : ''}
                ${view.canClose && view.needsLocation ? `<p class="lr-hint">${placeWarning}</p>` : ''}
                ${view.canClose || DONE.includes(view.status) ? '' : '<p class="lr-note">Закривати пункти може лише адміністратор, який сьогодні на зміні.</p>'}
                <div class="lr-actions"><button type="button" data-round-journal>Журнал обходів</button></div>
            </header>
            ${Object.entries(sections).map(([section, title]) => {
                const items = view.items.filter(item => item.section === section);
                return items.length ? `<h4>${title}</h4><ul class="lr-list">${items.map(item => itemMarkup(item, view, open.has(item.id))).join('')}</ul>` : '';
            }).join('')}
            ${repairs.length ? `<h4>Задачі з обходу</h4><ul class="lr-marks">${repairs.map(repairMarkup).join('')}</ul>` : ''}
            <section data-round-marks hidden></section>`;
    }

    function marksMarkup({ scans, fast }) {
        return `<h4>Перевірка місця · бачиш лише ти</h4>
            ${fast.map(person => `<p class="lr-note">Підозріло швидко: ${esc(person.name)}</p>`).join('')}
            <ul class="lr-marks">${scans.map(scan => `<li data-mark="${esc(scan.mark || 'none')}"><strong>${esc(scan.place)}</strong>
                <span>${esc([scan.by, time(scan.at), methods[scan.method]].filter(Boolean).join(' · '))}</span>
                <span>${scan.mark ? esc(markLabels[scan.mark]) + ': ' : ''}${esc(scan.reason)}</span>
                ${scan.point ? `<a target="_blank" rel="noopener noreferrer" href="https://www.google.com/maps/search/?api=1&amp;query=${Number(scan.point.lat)},${Number(scan.point.lng)}">Точка на карті</a>` : ''}
            </li>`).join('') || '<li>Сканів ще немає.</li>'}</ul>`;
    }

    const isRound = task => task?.source_module === SOURCE || task?.sourceModule === SOURCE;

    const outcomes = {
        on_time: ['Вчасно', 'green'], late: ['Із запізненням', 'yellow'], missed: ['Пропущено', 'red'], overdue: ['Ще триває, термін минув', 'red'],
        open: ['Ще триває', ''], cancelled: ['Скасовано', ''], removed: ['Задачу видалено', '']
    };

    function journalMarkup(round, canExplain) {
        const [label, mark] = outcomes[round.outcome];
        const day = new Date(`${round.date}T12:00:00Z`).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', weekday: 'short', timeZone: 'UTC' });
        const facts = [round.startedAt && `розпочато о ${time(round.startedAt)}`, round.finishedAt && `закрито о ${time(round.finishedAt)}`,
            round.deadline && `термін ${time(round.deadline)}`].filter(Boolean).join(', ');
        return `<li data-mark="${mark}" data-round-date="${esc(round.date)}"><b>${esc(day)} · ${label}</b><span>${esc(round.title)}</span>
            <span>${esc(facts)}</span>
            <span>Закрито ${round.closed} з ${round.total} · за QR ${round.scanned}, без скану ${round.withoutScan}</span>
            ${round.people.map(person => `<span>${esc(person.name)}: локацій ${person.places}, усіх пунктів ${person.items}${person.onShift ? '' : ' (не на зміні)'}</span>`).join('')}
            ${round.withoutAccount.length ? `<span>На зміні без акаунта CRM: ${esc(round.withoutAccount.join(', '))}</span>` : ''}
            ${round.fast?.length ? `<span>Підозріло швидко: ${esc(round.fast.join(', '))}</span>` : ''}
            ${round.explanation ? `<span>Пояснення: ${esc(round.explanation)}${round.explainedBy ? ` (${esc(round.explainedBy)})` : ''}</span>` : ''}
            ${canExplain && round.taskId ? `<details><summary>${round.explanation ? 'Змінити пояснення' : 'Додати пояснення'}</summary>
                <form data-explain="${Number(round.taskId)}"><label>Пояснення<input name="explanation" maxlength="500" placeholder="Наприклад: не було світла" value="${esc(round.explanation || '')}"></label>
                <button type="submit" class="lr-primary">Зберегти</button></form></details>` : ''}</li>`;
    }

    async function openJournal() {
        const dialog = document.createElement('dialog');
        dialog.className = 'location-round lr-journal';
        dialog.setAttribute('aria-labelledby', 'roundJournalTitle');
        dialog.innerHTML = `<div class="lr-line"><h3 id="roundJournalTitle">Журнал обходів</h3><button type="button" data-close>Закрити</button></div>
            <p class="lr-hint">Лише факти. На розрахунок зарплати журнал не впливає.</p>
            <p role="status" class="lr-feedback">Завантаження…</p><ul class="lr-marks"></ul>`;
        const status = dialog.querySelector('[role="status"]');
        const draw = journal => {
            dialog.querySelector('ul').innerHTML = journal.rounds.map(round => journalMarkup(round, journal.canExplain)).join('');
            status.textContent = journal.rounds.length ? '' : `За останні ${journal.days} днів обходів немає.`;
        };
        const load = async (work, done = '') => {
            try {
                draw(await work());
                if (done) status.textContent = done;
                status.dataset.tone = '';
            } catch (error) {
                status.textContent = error.message;
                status.dataset.tone = 'bad';
            }
        };
        dialog.addEventListener('click', event => { if (event.target.closest('[data-close]')) dialog.close(); });
        dialog.addEventListener('close', () => dialog.remove());
        dialog.addEventListener('submit', event => {
            event.preventDefault();
            event.stopPropagation();
            const form = event.target;
            form.querySelector('button').disabled = true;
            load(() => call(`/journal/${form.dataset.explain}/explanation`, { method: 'PUT', body: { explanation: form.elements.explanation.value } }),
                'Пояснення збережено.').finally(() => { form.querySelector('button').disabled = false; });
        });
        document.body.append(dialog);
        dialog.showModal();
        await load(() => call('/journal'));
    }

    function render() {
        return '<section class="location-round" data-inspection-root aria-label="Обхід"><p role="status">Завантажуємо обхід…</p></section>';
    }

    function bind(root, task, api, reload, signal) {
        if (!root) return;
        let view = null;
        let busy = false;
        const path = `/tasks/${Number(task.id)}`;
        const seesMarks = typeof global.canAccess === 'function' && global.canAccess('manage_settings');
        const row = id => root.querySelector(typeof id === 'object' ? `[data-round-repair="${Number(id.repair)}"]` : `[data-round-item="${Number(id)}"]`);
        const say = (id, text) => { const node = row(id)?.querySelector('[data-round-status]'); if (node) node.textContent = text; };
        const typing = () => Boolean(root.querySelector('form:not([hidden])'));

        function draw(next) {
            const open = new Set([...root.querySelectorAll('[data-round-item][open]')].map(node => Number(node.dataset.roundItem)));
            view = next;
            root.innerHTML = viewMarkup(view, open);
        }
        async function refresh() {
            const next = (await call(path, { signal })).round;
            if (!root.isConnected) return;
            draw(next);
            if (!seesMarks) return;
            try {
                const result = await call(path + '/marks', { signal });
                const box = root.querySelector('[data-round-marks]');
                if (box) { box.innerHTML = marksMarkup(result); box.hidden = false; }
            } catch (error) {
                if (error.name !== 'AbortError') console.warn('[LocationRound] marks are unavailable', error.code || error.message);
            }
        }
        async function act(id, work, message) {
            if (busy) return;
            busy = true;
            const buttons = row(id).querySelectorAll('button');
            buttons.forEach(button => { button.disabled = true; });
            say(id, 'Зберігаємо…');
            try {
                const result = await work();
                await refresh();
                say(id, result?.already ? `Уже закрито: ${closedLine(result.item)}` : message);
                (row(id)?.querySelector('summary') || row(id))?.focus({ preventScroll: true });
                if (view.closed === view.total) await reload?.();
            } catch (error) {
                say(id, error.message);
                buttons.forEach(button => { button.disabled = false; });
            } finally {
                busy = false;
            }
        }
        const close = (id, action, note) => withPlace(
            place => call(`${path}/items/${Number(id)}`, { method: 'POST', body: { action, note, ...place } }),
            { say: text => say(id, text), askManual: async error => global.confirm(`${error.message}\n\nЗакрити вручну? У перевірці місця залишиться причина «місце не визначилося».`) }
        );

        async function showForm(node, name) {
            const form = node.querySelector(name === 'problem' ? '[data-round-problem]' : `[data-round-reason="${name}"]`);
            node.querySelectorAll('form').forEach(other => { other.hidden = other !== form || !other.hidden; });
            if (form.hidden) return;
            form.elements[0].focus();
            const owner = form.elements.owner;
            if (!owner || owner.options.length > 1) return;
            const result = await call(`${path}/items/${Number(node.dataset.roundItem)}/people`, { signal });
            const groups = [['Відповідальні за зону', result.people.filter(person => person.zone)],
                ['Інші', result.people.filter(person => !person.zone)]];
            for (const [label, people] of groups) {
                if (!people.length) continue;
                const group = document.createElement('optgroup');
                group.label = label;
                people.forEach(person => group.append(new Option(person.label + (person.onShift ? ' · на зміні' : ''), person.id)));
                owner.add(group);
            }
            const zone = result.zone;
            form.querySelector('[data-round-zone]').textContent = !zone ? ''
                : !zone.assigned ? `Зона «${zone.name}» поки без відповідального.`
                    : `Зона «${zone.name}»${zone.group ? ': вибери, хто саме це зробить.' : '.'}`;
            if (result.defaultOwnerId) owner.value = String(result.defaultOwnerId);
        }

        root.addEventListener('change', event => {
            if (event.target.name === 'kind') {
                event.target.form.querySelector('[data-round-title]').textContent = kinds[event.target.value].title;
            }
        }, { signal });
        root.addEventListener('click', event => {
            if (event.target.closest('[data-round-journal]')) return void openJournal();
            const follow = event.target.closest('[data-round-follow]');
            if (follow) {
                const repair = Number(follow.closest('[data-round-repair]').dataset.roundRepair);
                const action = follow.dataset.roundFollow;
                return void act({ repair }, () => call(`${path}/repairs/${repair}/${action}`, { method: 'POST', body: {} }),
                    action === 'remind' ? 'Нагадування надіслано.' : 'Позначено як перевірене.');
            }
            const node = event.target.closest('[data-round-item]');
            const button = event.target.closest('button');
            if (!node || !button) return;
            const id = Number(node.dataset.roundItem);
            if (button.matches('[data-round-ok]')) void act(id, () => close(id, 'ok'), 'Пункт закрито.');
            if (button.matches('[data-round-show]')) {
                showForm(node, button.dataset.roundShow).catch(error => { if (error.name !== 'AbortError') say(id, error.message); });
            }
        }, { signal });
        let problem = null;
        root.addEventListener('submit', event => {
            event.preventDefault();
            const form = event.target;
            const id = Number(form.closest('[data-round-item]').dataset.roundItem);
            const fields = Object.fromEntries(new FormData(form));
            if (form.dataset.roundReason) {
                return void act(id, () => close(id, form.dataset.roundReason, fields.note), 'Пункт закрито.');
            }
            // The same key on a retry keeps one repair task when the first answer was lost.
            const signature = JSON.stringify([id, fields]);
            if (problem?.signature !== signature) problem = { signature, key: global.crypto.randomUUID() };
            void act(id, async () => {
                if (view.items.find(item => item.id === id)?.status === 'pending') await close(id, 'issue', fields.note);
                await call(`${path}/items/${id}/repairs`, {
                    method: 'POST', body: { ...fields, owner: Number(fields.owner), key: problem.key }
                });
            }, 'Задачу створено.');
        }, { signal });

        const load = () => refresh().catch(error => {
            if (error.name === 'AbortError' || view) return;
            root.innerHTML = `<p role="alert">${esc(error.message)}</p><button type="button" data-round-retry>Спробувати ще раз</button>`;
            root.querySelector('[data-round-retry]').addEventListener('click', load);
        });
        void load();
        const timer = setInterval(() => {
            if (!root.isConnected || signal?.aborted) return clearInterval(timer);
            if (view && !busy && !typing() && !document.hidden && !DONE.includes(view.status)) void load();
        }, POLL_MS);
    }

    global.LocationRound = Object.freeze({ bind, call, closedLine, esc, findPlace, isRound, labels, openJournal, placeWarning, render, taskHref, time, withPlace });
}(window));
