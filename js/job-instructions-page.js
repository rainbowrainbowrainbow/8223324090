/* Job instructions: own positions for every worker, closing list with shift handover, versions and signatures for managers. */
(function () {
    'use strict';

    const API = '/api/job-instructions';
    const state = { mine: null, key: '', detail: null, closing: null, form: null, dirty: false, hash: '', request: 0 };
    let started = false;
    const content = () => document.getElementById('jobInstructionsContent');
    const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]
    ));
    const notify = (message, type) => typeof showNotification === 'function' && showNotification(message, type);

    function plural(count, one, few, many) {
        const tens = count % 100;
        const units = count % 10;
        if (tens > 10 && tens < 20) return many;
        if (units === 1) return one;
        return units > 1 && units < 5 ? few : many;
    }

    function formatDate(value, withTime = false) {
        if (!value) return '';
        return new Intl.DateTimeFormat('uk-UA', {
            timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric',
            ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {})
        }).format(new Date(value));
    }

    const versionName = version => version.label || String(version.number);
    const versionLine = version => `Версія ${versionName(version)} від ${formatDate(version.publishedAt)}`;

    function breaksText({ maxCount, maxTotalMinutes } = {}) {
        const parts = [];
        if (maxCount !== null && maxCount !== undefined) parts.push(`${maxCount} на зміну`);
        if (maxTotalMinutes !== null && maxTotalMinutes !== undefined) parts.push(`разом до ${maxTotalMinutes} хвилин`);
        return parts.join(', ') || 'у картці професії не задано';
    }

    const breaksBox = breaks => `<p class="ji-breaks"><strong>Норма перерв:</strong> ${escapeHtml(breaksText(breaks))}.</p>`;

    function renderSections(sections, openFirst = false) {
        return sections.map((section, index) => `<details class="ji-section"${openFirst && index === 0 ? ' open' : ''}>
            <summary>${escapeHtml(section.heading)}</summary><div class="ji-text">${escapeHtml(section.body)}</div></details>`).join('');
    }

    // Ticks go through the ordinary task routes, so the task and this page always show the same list.
    async function request(path, { method = 'GET', body } = {}) {
        let response;
        try {
            response = await apiFetchWithAuthRetry(path.startsWith('/api/') ? path : API + path, {
                method, headers: getAuthHeaders(), cache: 'no-store',
                ...(body ? { body: JSON.stringify(body) } : {})
            });
        } catch {
            throw new Error('Немає зв’язку з сервером. Спробуйте ще раз');
        }
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.success) {
            throw Object.assign(new Error(response.status < 500 && payload.error ? payload.error : 'Не вдалося завантажити або зберегти дані'), {
                status: response.status, code: payload.code
            });
        }
        return payload.data;
    }

    function renderLoading() {
        content().innerHTML = '<p class="ji-muted" role="status">Завантажуємо…</p>';
    }

    function renderError(error) {
        content().innerHTML = `<div class="ji-card"><p role="alert">${escapeHtml(error.message)}</p>
            <button type="button" class="ji-btn" data-ji-action="reload">Спробувати знову</button></div>`;
    }

    // ── Worker ──────────────────────────────────────────────
    function renderPosition(position) {
        const { version, acknowledgement } = position;
        if (!version) {
            return `<article class="ji-card"><h2>${escapeHtml(position.title)}</h2>
                <p>Текст інструкції для цієї посади ще не додали.</p>${breaksBox(position.breaks)}</article>`;
        }
        const done = position.state === 'acknowledged';
        const count = version.sections.length;
        const signed = acknowledgement
            ? `${escapeHtml(acknowledgement.staffName)}, ${formatDate(acknowledgement.acknowledgedAt, true)}, версія ${escapeHtml(acknowledgement.versionLabel || acknowledgement.versionNumber)}`
            : '';
        return `<article class="ji-card" data-ji-position="${escapeHtml(position.key)}">
            <h2>${escapeHtml(position.title)}</h2>
            <p><span class="ji-tag ${done ? 'is-done' : 'is-wait'}">${done ? 'Ознайомлено' : 'Треба ознайомитися'}</span></p>
            <p class="ji-muted">${escapeHtml(version.title)}<br>${escapeHtml(versionLine(version))} · ${count} ${plural(count, 'розділ', 'розділи', 'розділів')}</p>
            ${version.changeNote ? `<p class="ji-note"><strong>Що змінилося:</strong> ${escapeHtml(version.changeNote)}</p>` : ''}
            ${breaksBox(position.breaks)}
            ${renderSections(version.sections, true)}
            ${done ? `<p class="ji-signed">Ви ознайомилися: ${signed}</p>` : `
                ${signed ? `<p class="ji-muted">Попереднє ознайомлення: ${signed}. Після нього була важлива зміна.</p>` : ''}
                <button type="button" class="ji-btn is-primary is-wide" data-ji-action="acknowledge" data-version="${version.id}">Ознайомлений</button>
                <p class="ji-muted">Збережеться ПІБ, дата, час і версія.</p>`}
        </article>`;
    }

    function renderMine() {
        const { linked, positions } = state.mine;
        if (!linked) {
            content().innerHTML = '<div class="ji-card"><p>Ваш акаунт не пов’язаний із карткою працівника, тому особистих інструкцій немає.</p></div>';
        } else if (!positions.length) {
            content().innerHTML = '<div class="ji-card"><p>Вам ще не призначили професію. Інструкція з’явиться після призначення.</p></div>';
        } else {
            content().innerHTML = `<div class="ji-stack">${positions.map(renderPosition).join('')}</div>`;
        }
    }

    // ── Manager ─────────────────────────────────────────────
    function renderList(rows) {
        content().innerHTML = `<div class="ji-card"><p class="ji-muted">Видно чинну версію й скільки людей на посаді ознайомилися.</p>
            <table class="ji-table"><thead><tr><th scope="col">Посада</th><th scope="col">Версія</th><th scope="col">Ознайомилися</th></tr></thead><tbody>
            ${rows.map(row => `<tr><th scope="row"><a href="#manage/${encodeURIComponent(row.key)}">${escapeHtml(row.title)}</a>
                ${row.hasDraft ? '<span class="ji-tag is-wait">Є чернетка</span>' : ''}</th>
                <td>${row.version ? escapeHtml(versionName(row.version)) : 'немає тексту'}</td>
                <td>${!row.version ? '—' : row.peopleCount ? `${row.acknowledgedCount} з ${row.peopleCount}` : 'нікого на посаді'}</td></tr>`).join('')}
            </tbody></table></div>`;
    }

    function renderVersion(version, index) {
        return `<details class="ji-section"><summary>${escapeHtml(versionLine(version))}${index === 0 ? ' · чинна' : ''}
                · ${version.importance === 'important' ? 'важлива' : 'дрібна'}</summary>
            <p class="ji-muted">${escapeHtml(version.title)}<br>Опублікував(-ла): ${escapeHtml(version.author || 'невідомо')}, ${formatDate(version.publishedAt, true)}</p>
            ${version.changeNote ? `<p class="ji-note"><strong>Що змінилося:</strong> ${escapeHtml(version.changeNote)}</p>` : ''}
            <h4>Ознайомилися</h4>
            ${version.acknowledgements.length ? `<ul>${version.acknowledgements.map(item => `<li>${escapeHtml(item.staffName)}, ${formatDate(item.acknowledgedAt, true)}
                <span class="ji-muted">(норма перерв тоді: ${escapeHtml(breaksText(item.breaks))})</span></li>`).join('')}</ul>` : '<p>Поки ніхто.</p>'}
            <h4>Текст</h4>${renderSections(version.sections)}</details>`;
    }

    function renderDetail() {
        const { detail } = state;
        const canEdit = state.mine.canEdit;
        content().innerHTML = `<p><a class="ji-back" href="#manage">← Усі посади</a></p>
            <div class="ji-stack"><section class="ji-card"><h2>${escapeHtml(detail.title)}</h2>
                ${breaksBox(detail.breaks)}
                <p>${detail.versions.length ? escapeHtml(versionLine(detail.versions[0])) : 'Тексту ще немає.'}
                ${detail.draft ? `<br>Є чернетка, востаннє змінена ${formatDate(detail.draft.updatedAt, true)}. Працівники її не бачать.` : ''}</p>
                ${canEdit ? `<button type="button" class="ji-btn is-primary" data-ji-action="edit">${detail.draft ? 'Відкрити чернетку' : detail.versions.length ? 'Підготувати нову версію' : 'Додати текст'}</button>` : ''}
            </section>
            <section class="ji-card"><h3>Хто на посаді</h3>${detail.people.length ? `<ul class="ji-people">${detail.people.map(person => `<li>
                <span>${escapeHtml(person.name)}${person.acknowledgement ? `<small>${formatDate(person.acknowledgement.acknowledgedAt, true)}, версія ${escapeHtml(person.acknowledgement.versionLabel || person.acknowledgement.versionNumber)}</small>` : ''}</span>
                ${detail.versions.length ? `<span class="ji-tag ${person.state === 'acknowledged' ? 'is-done' : 'is-wait'}">${person.state === 'acknowledged' ? 'Ознайомлено' : 'Ще ні'}</span>` : ''}</li>`).join('')}</ul>` : '<p>На цій посаді зараз нікого немає.</p>'}</section>
            <section class="ji-card"><h3>Версії</h3>${detail.versions.length ? detail.versions.map(renderVersion).join('') : '<p>Опублікованих версій ще немає.</p>'}</section></div>`;
    }

    function startEditing() {
        const { draft, versions, title } = state.detail;
        const source = draft || versions[0];
        state.form = {
            title: source?.title || `Посадова інструкція: ${title}`,
            versionLabel: draft?.label || '',
            importance: draft?.importance || 'important',
            changeNote: draft?.changeNote || '',
            sections: source ? source.sections.map(item => ({ ...item })) : [{ heading: '', body: '' }]
        };
        state.dirty = false;
        renderForm();
    }

    function renderForm() {
        const { form, detail } = state;
        const first = !detail.versions.length;
        const last = form.sections.length - 1;
        content().innerHTML = `<form class="ji-card ji-form" id="jiForm" novalidate>
            <h2 tabindex="-1" id="jiFormTitle">${escapeHtml(detail.title)}: чернетка</h2>
            <p class="ji-muted">Опублікований текст не змінюється: публікація створить нову версію, а стара з підписами залишиться.</p>
            <p><label class="ji-btn ji-file">Завантажити з файлу<input type="file" accept=".json,application/json" data-ji-file></label></p>
            <label>Назва<input name="title" maxlength="200" value="${escapeHtml(form.title)}"></label>
            <label>Номер у документі, якщо є<input name="versionLabel" maxlength="40" placeholder="наприклад, 3.3" value="${escapeHtml(form.versionLabel)}"></label>
            <h3>Розділи</h3>
            ${form.sections.map((section, index) => `<fieldset><legend>Розділ ${index + 1}</legend>
                <label>Заголовок<input name="heading" maxlength="300" value="${escapeHtml(section.heading)}"></label>
                <label>Текст<textarea name="body" rows="7" maxlength="30000">\n${escapeHtml(section.body)}</textarea></label>
                <div class="ji-actions">
                    <button type="button" class="ji-btn" data-ji-action="move" data-index="${index}" data-step="-1" ${index === 0 ? 'disabled' : ''}>Вище</button>
                    <button type="button" class="ji-btn" data-ji-action="move" data-index="${index}" data-step="1" ${index === last ? 'disabled' : ''}>Нижче</button>
                    <button type="button" class="ji-btn" data-ji-action="remove" data-index="${index}" ${last === 0 ? 'disabled' : ''}>Прибрати розділ</button>
                </div></fieldset>`).join('')}
            <button type="button" class="ji-btn" data-ji-action="add">Додати розділ</button>
            ${first ? '<p>Це перша версія, тому з нею мають ознайомитися всі на посаді.</p>' : `<fieldset><legend>Яка це зміна</legend>
                <label class="ji-radio"><input type="radio" name="importance" value="important" ${form.importance === 'important' ? 'checked' : ''}>Важлива: усі ознайомлюються ще раз</label>
                <label class="ji-radio"><input type="radio" name="importance" value="minor" ${form.importance === 'minor' ? 'checked' : ''}>Дрібна: попередні ознайомлення чинні</label></fieldset>
                <label>Що змінилося<textarea name="changeNote" rows="3" maxlength="2000">\n${escapeHtml(form.changeNote)}</textarea></label>`}
            <p class="ji-form-error" role="alert" id="jiFormError" hidden></p>
            <div class="ji-actions"><button type="button" class="ji-btn" data-ji-action="cancel">Закрити</button>
                <button type="button" class="ji-btn" data-ji-action="save">Зберегти чернетку</button>
                <button type="button" class="ji-btn is-primary" data-ji-action="publish">Опублікувати</button></div>
        </form>`;
    }

    function readForm() {
        const form = document.getElementById('jiForm');
        const value = name => form.querySelector(`[name="${name}"]`)?.value ?? state.form[name];
        const bodies = form.querySelectorAll('[name="body"]');
        state.form = {
            title: value('title'),
            versionLabel: value('versionLabel'),
            importance: form.querySelector('[name="importance"]:checked')?.value || state.form.importance,
            changeNote: value('changeNote'),
            sections: [...form.querySelectorAll('[name="heading"]')].map((input, index) => ({ heading: input.value, body: bodies[index].value }))
        };
        return state.form;
    }

    function showFormError(message) {
        const box = document.getElementById('jiFormError');
        if (!box) return notify(message, 'error');
        box.textContent = message;
        box.hidden = false;
        box.scrollIntoView({ block: 'center' });
    }

    const managePath = suffix => `/manage/${encodeURIComponent(state.key)}${suffix}`;

    async function saveDraft() {
        state.detail = await request(managePath('/draft'), {
            method: 'PUT', body: { ...readForm(), revision: state.detail.draft?.revision || 0 }
        });
        state.dirty = false;
    }

    async function publish() {
        const important = !state.detail.versions.length || readForm().importance === 'important';
        const confirmed = await customConfirm(
            important ? 'Усі працівники на цій посаді побачать нову версію й мають ознайомитися з нею. Змінити опублікований текст уже не можна, лише випустити наступну версію.'
                : 'Працівники побачать нову версію, але ознайомлюватися вдруге не будуть. Змінити опублікований текст уже не можна.',
            'Опублікувати інструкцію?', 'Опублікувати'
        );
        if (!confirmed) return false;
        await saveDraft();
        state.detail = await request(managePath('/publish'), { method: 'POST', body: { revision: state.detail.draft.revision } });
        return true;
    }

    // ── Closing list and shift handover ─────────────────────
    const ITEM_STATUS = { pending: 'Не відмічено', ok: 'Зроблено', issue: 'Є проблема', skipped: 'Не зроблено' };
    const CLOSING_REASON = {
        not_yet: () => `Список з’явиться о ${state.closing.startsAt} в адміністраторів, які на зміні.`,
        nobody: () => 'За графіком зараз немає адміністратора на зміні, тому списку немає. Перевірте графік.',
        no_account: ({ names }) => `У працівника на зміні немає акаунта в CRM, тому списку немає: ${names.join(', ')}.`,
        not_created: () => 'Список ось-ось з’явиться. Оновіть сторінку за хвилину.',
        closed: () => 'Списку за цей день немає: компанія вже зачинена, нові списки після закриття не створюються.'
    };
    const dayText = day => day.split('-').reverse().join('.');

    function renderTopics(handover) {
        const filled = state.closing.topics.filter(({ key }) => handover.topics[key]);
        return `<dl class="ji-topics">${filled.map(({ key, title }) => `<dt>${escapeHtml(title)}</dt><dd class="ji-text">${escapeHtml(handover.topics[key])}</dd>`).join('')}</dl>
            <p class="ji-muted">Записав(-ла): ${escapeHtml(handover.author)}, ${formatDate(handover.savedAt, true)}</p>`;
    }

    function renderPrevious(previous) {
        if (!previous) return '';
        return `<section class="ji-card"><h2>З минулої зміни, ${dayText(previous.day)}</h2>
            <h3>Що лишилося незробленим</h3>
            ${previous.unfinished.length ? `<ul class="ji-people">${previous.unfinished.map(item => `<li><span>${escapeHtml(item.title)}
                ${item.note ? `<small>${escapeHtml(item.note)}</small>` : ''}</span><span class="ji-tag is-wait">${ITEM_STATUS[item.status]}</span></li>`).join('')}</ul>`
            : `<p>${previous.items.length ? 'Усі пункти зроблено.' : 'Список того дня видалили, тому пунктів не видно.'}</p>`}
            <h3>Передача зміни</h3>${previous.handover ? renderTopics(previous.handover) : '<p>Її не записали.</p>'}</section>`;
    }

    function renderClosingItem(item, editable) {
        return `<li data-item="${item.id}"><span>${escapeHtml(item.title)}
                ${item.note ? `<small>${escapeHtml(item.note)}</small>` : ''}
                ${item.status !== 'pending' && item.at ? `<small>${escapeHtml(item.by ? `${item.by}, ` : '')}${formatDate(item.at, true)}</small>` : ''}</span>
            <span class="ji-tag ${item.status === 'ok' ? 'is-done' : 'is-wait'}">${ITEM_STATUS[item.status]}</span>
            ${editable ? `<div class="ji-item-actions">
                ${item.status === 'ok' ? '' : '<button type="button" class="ji-btn is-primary" data-ji-action="tick">Зроблено</button>'}
                <details><summary>Не вдалося зробити</summary><label>Чому<input maxlength="1000" value="${escapeHtml(item.status === 'skipped' ? item.note : '')}"></label>
                    <button type="button" class="ji-btn" data-ji-action="skip">Зберегти причину</button></details></div>` : ''}</li>`;
    }

    const isChanged = field => field.value !== field.defaultValue;
    const updateClosingDirty = () => {
        state.dirty = [...document.querySelectorAll('#jiForm textarea, #jiClosingList input')].some(isChanged);
    };

    // Redraws the list and puts back reasons that are typed but not saved yet.
    function refreshClosingRows() {
        const reasons = [...document.querySelectorAll('#jiClosingList input')].filter(isChanged)
            .map(input => [input.closest('[data-item]').dataset.item, input.value]);
        renderClosingList();
        for (const [id, value] of reasons) {
            const input = document.querySelector(`[data-item="${id}"] input`);
            if (!input) continue;
            input.value = value;
            input.closest('details').open = true;
        }
        updateClosingDirty();
    }

    function renderClosingList() {
        const { current, day, enabled, reason } = state.closing;
        const box = document.getElementById('jiClosingList');
        const title = `<h2>Закриття, ${dayText(day)}</h2>`;
        if (!current?.taskId) {
            const text = current ? 'Список цього дня видалили із задач.' : enabled ? CLOSING_REASON[reason.code](reason) : 'Список закриття вимкнено.';
            box.innerHTML = `${title}<p>${escapeHtml(text)}</p>`;
            return;
        }
        const open = !['done', 'archived', 'cancelled'].includes(current.status);
        const marked = current.items.filter(item => item.status !== 'pending').length;
        box.innerHTML = `${title}
            <p><span class="ji-tag ${open ? 'is-wait' : 'is-done'}">${open ? `Відмічено ${marked} з ${current.items.length}` : 'Завершено'}</span></p>
            <p class="ji-muted">Список спільний для всіх адміністраторів на зміні. Незроблене побачить наступна зміна. Пункт про каси лише нагадує: зміни закривають у касі.</p>
            <ol class="ji-people ji-checklist">${current.items.map(item => renderClosingItem(item, open && current.canWrite)).join('')}</ol>
            ${open && current.canWrite ? `<button type="button" class="ji-btn is-primary is-wide" data-ji-action="finishClosing" ${marked < current.items.length ? 'disabled' : ''}>Завершити закриття</button>
                ${marked < current.items.length ? '<p class="ji-muted">Завершити можна, коли біля кожного пункту є відповідь.</p>' : ''}` : ''}`;
    }

    function renderHandover(current) {
        if (!current?.taskId) return '';
        const { handover } = current;
        if (!current.canWrite) {
            return `<section class="ji-card"><h2>Передача зміни</h2>${handover ? renderTopics(handover) : '<p>Її ще не записали.</p>'}</section>`;
        }
        return `<form class="ji-card ji-form" id="jiForm" data-day="${current.day}" data-base="${handover?.id || ''}" novalidate>
            <h2>Передача зміни</h2>
            <p class="ji-muted">Прочитає наступна зміна. Заповніть лише те, що треба передати. Ім’я, дату й час CRM запише сама.</p>
            ${state.closing.topics.map(({ key, title }, index) => `<label>${index + 1}. ${escapeHtml(title)}<textarea name="${key}" rows="2" maxlength="4000">\n${escapeHtml(handover?.topics[key] || '')}</textarea></label>`).join('')}
            ${handover ? `<p class="ji-signed">Збережено: ${escapeHtml(handover.author)}, ${formatDate(handover.savedAt, true)}</p>` : ''}
            <p class="ji-form-error" role="alert" id="jiFormError" hidden></p>
            <button type="button" class="ji-btn is-primary is-wide" data-ji-action="saveHandover">Зберегти передачу зміни</button></form>`;
    }

    function renderClosing() {
        const { current, previous, enabled, canSwitch } = state.closing;
        // The last shift comes first until this evening's list appears.
        content().innerHTML = `<div class="ji-stack">${current ? '' : renderPrevious(previous)}
            <section class="ji-card" id="jiClosingList"></section>${renderHandover(current)}${current ? renderPrevious(previous) : ''}
            ${canSwitch ? `<section class="ji-card"><h3>Список закриття ${enabled ? 'увімкнено' : 'вимкнено'}</h3>
                <p class="ji-muted">Коли він увімкнений, щодня о ${state.closing.startsAt} адміністратори на зміні отримують задачу з пунктами закриття.</p>
                <button type="button" class="ji-btn" data-ji-action="switchClosing">${enabled ? 'Вимкнути' : 'Увімкнути'}</button></section>` : ''}</div>`;
        renderClosingList();
    }

    // Only the list is drawn again, so text typed into the handover stays in place.
    async function refreshClosingList(itemId) {
        state.closing = await request('/closing');
        if (!document.getElementById('jiClosingList')) return;
        refreshClosingRows();
        document.querySelector(`[data-item="${itemId}"] :is(button, summary)`)?.focus();
    }

    async function markItem(button, status) {
        const row = button.closest('[data-item]');
        const input = row.querySelector('input');
        const note = status === 'skipped' ? input.value.trim() : '';
        if (status === 'skipped' && !note) {
            input.focus();
            throw new Error('Напишіть, чому не вдалося');
        }
        const { current } = state.closing;
        const expectedStatus = current.items.find(item => String(item.id) === row.dataset.item).status;
        try {
            await request(`/api/tasks/${current.taskId}/inspection/${row.dataset.item}`, { method: 'PATCH', body: { status, note, expectedStatus } });
            input.value = input.defaultValue;
        } catch (error) {
            if (error.code === 'TASK_CHECKLIST_ITEM_CHANGED') await refreshClosingList(row.dataset.item);
            throw error;
        }
        await refreshClosingList(row.dataset.item);
    }

    async function loadFile(input) {
        const file = input.files[0];
        if (!file) return;
        try {
            const data = JSON.parse(await file.text());
            const valid = Array.isArray(data.sections) && data.sections.length
                && data.sections.every(item => typeof item?.heading === 'string' && typeof item?.body === 'string');
            if (!valid) throw new Error('invalid');
            readForm();
            state.form = {
                ...state.form,
                title: String(data.title || state.form.title),
                versionLabel: String(data.versionLabel || ''),
                sections: data.sections.map(({ heading, body }) => ({ heading, body }))
            };
            state.dirty = true;
            renderForm();
            notify('Текст завантажено у форму. Перевірте його й збережіть чернетку', 'success');
        } catch {
            showFormError('Цей файл не підходить: потрібен підготовлений файл інструкції (.json)');
        }
        input.value = '';
    }

    const actions = {
        reload: () => route(),
        edit: () => { startEditing(); document.getElementById('jiFormTitle').focus(); },
        add: () => { readForm().sections.push({ heading: '', body: '' }); renderForm(); [...document.querySelectorAll('[name="heading"]')].pop().focus(); },
        remove: async button => {
            const index = Number(button.dataset.index);
            const section = readForm().sections[index];
            if ((section.heading || section.body)
                && !await customConfirm(`Прибрати розділ ${index + 1} із чернетки?`, 'Прибрати розділ?', 'Прибрати')) return;
            state.form.sections.splice(index, 1);
            renderForm();
        },
        move: button => {
            const from = Number(button.dataset.index);
            const to = from + Number(button.dataset.step);
            const { sections } = readForm();
            [sections[from], sections[to]] = [sections[to], sections[from]];
            renderForm();
            document.querySelectorAll('[name="heading"]')[to].focus();
        },
        cancel: async () => {
            if (state.dirty && !await customConfirm('Незбережені зміни зникнуть.', 'Закрити чернетку?', 'Закрити', 'Лишитися')) return;
            state.form = null;
            state.dirty = false;
            renderDetail();
        },
        save: async () => { await saveDraft(); state.form = null; renderDetail(); notify('Чернетку збережено', 'success'); },
        publish: async () => { if (await publish()) { state.form = null; renderDetail(); notify('Нову версію опубліковано', 'success'); } },
        tick: button => markItem(button, 'ok'),
        skip: button => markItem(button, 'skipped'),
        finishClosing: async () => {
            await request(`/api/tasks/${state.closing.current.taskId}/status`, { method: 'PATCH', body: { status: 'done' } });
            await refreshClosingList();
            notify('Закриття завершено', 'success');
        },
        saveHandover: async button => {
            const form = button.closest('form');
            const topics = Object.fromEntries([...form.querySelectorAll('textarea')].map(field => [field.name, field.value]));
            const fields = [...form.querySelectorAll('textarea')];
            fields.forEach(field => { field.readOnly = true; });
            try {
                state.closing = await request('/closing/handover', {
                    method: 'POST', body: { day: form.dataset.day, baseId: Number(form.dataset.base) || null, topics }
                });
            } finally {
                fields.forEach(field => { field.readOnly = false; });
            }
            form.outerHTML = renderHandover(state.closing.current);
            refreshClosingRows();
            notify('Передачу зміни збережено', 'success');
        },
        switchClosing: async () => {
            const enabled = !state.closing.enabled;
            if (!await customConfirm(
                enabled ? `Щодня о ${state.closing.startsAt} адміністратори на зміні отримуватимуть задачу з пунктами закриття.`
                    : 'Нові списки більше не з’являтимуться. Уже створений список залишиться в задачах.',
                enabled ? 'Увімкнути список закриття?' : 'Вимкнути список закриття?', enabled ? 'Увімкнути' : 'Вимкнути'
            )) return;
            if (state.dirty) throw new Error('Спочатку збережіть введений текст');
            state.closing = await request('/closing/settings', { method: 'PUT', body: { enabled } });
            renderClosing();
        },
        acknowledge: async button => {
            const key = button.closest('[data-ji-position]').dataset.jiPosition;
            try {
                state.mine = await request(`/mine/${encodeURIComponent(key)}/acknowledge`, {
                    method: 'POST', body: { versionId: Number(button.dataset.version) }
                });
                renderMine();
                notify('Ознайомлення збережено', 'success');
            } catch (error) {
                if (error.code !== 'JOB_INSTRUCTION_VERSION_CHANGED') throw error;
                notify(error.message, 'error');
                await route();
            }
        }
    };

    async function onClick(event) {
        const button = event.target.closest('[data-ji-action]');
        if (!button || button.disabled) return;
        const { jiAction } = button.dataset;
        if (['add', 'remove', 'move'].includes(jiAction)) state.dirty = true;
        button.disabled = true;
        try {
            await actions[jiAction](button);
        } catch (error) {
            if (state.form || button.closest('#jiForm')) showFormError(error.message);
            else notify(error.message, 'error');
        } finally {
            button.disabled = false;
        }
    }

    async function route() {
        const [view, rawKey] = window.location.hash.slice(1).split('/');
        const current = ++state.request;
        state.hash = window.location.hash;
        state.form = null;
        state.dirty = false;
        renderLoading();
        try {
            const mine = await request('/mine');
            if (current !== state.request) return;
            state.mine = mine;
            const manage = mine.canManage && (view === 'manage' || (!view && !mine.positions.length));
            const closing = mine.canViewClosing && view === 'closing';
            const active = manage ? 'manage' : closing ? 'closing' : 'mine';
            const tabs = document.getElementById('jobInstructionsTabs');
            tabs.hidden = !mine.canManage && !mine.canViewClosing;
            tabs.querySelectorAll('button').forEach(button => {
                button.setAttribute('aria-pressed', String(button.dataset.jiView === active));
                button.hidden = (button.dataset.jiView === 'manage' && !mine.canManage) || (button.dataset.jiView === 'closing' && !mine.canViewClosing);
            });
            if (closing) {
                const data = await request('/closing');
                if (current !== state.request) return;
                state.closing = data;
                return renderClosing();
            }
            if (!manage) return renderMine();
            if (!rawKey) {
                const rows = await request('/manage');
                if (current === state.request) renderList(rows);
                return;
            }
            const key = decodeURIComponent(rawKey);
            const detail = await request(`/manage/${encodeURIComponent(key)}`);
            if (current !== state.request) return;
            state.key = key;
            state.detail = detail;
            renderDetail();
        } catch (error) {
            if (current === state.request) renderError(error);
        }
    }

    async function onHashChange() {
        if (window.location.hash === state.hash) return;
        if (state.dirty) {
            const next = window.location.hash;
            window.history.replaceState(null, '', state.hash || window.location.pathname);
            if (!await customConfirm('Незбережені зміни зникнуть.', state.form ? 'Закрити чернетку?' : 'Вийти без збереження?', 'Закрити', 'Лишитися')) return;
            state.dirty = false;
            window.history.replaceState(null, '', next || window.location.pathname);
        }
        await route();
    }

    async function initShell() {
        const target = content();
        try {
            const user = await apiVerifyToken();
            if (!user) {
                if (!handleTransientAuthSessionBootstrap({ retry: init, target })) showLoginScreen();
                return false;
            }
            if (!await hydrateActionPermissions(user)) {
                if (isApiAuthSessionFailureTerminal(getApiAuthSessionFailure())) return false;
                showAuthenticatedPageShell({ markRuntimeReady: false });
                renderPermissionBootstrapError({ target, retry: init });
                return false;
            }
            if (typeof AppState !== 'undefined') AppState.currentUser = user;
            document.getElementById('currentUser').textContent = user.name || user.username || '';
            showAuthenticatedPageShell();
            return true;
        } catch (error) {
            if (error?.code === 'auth_session_terminal' || isApiAuthSessionFailureTerminal(getApiAuthSessionFailure())) return false;
            if (!handleTransientAuthSessionBootstrap({ retry: init, target })) {
                showAuthenticatedPageShell({ markRuntimeReady: false });
                renderAuthSessionBootstrapError({ target, failure: { status: 0, retryable: true, stage: 'page-bootstrap' }, retry: init });
            }
            return false;
        }
    }

    async function init() {
        if (!await initShell() || started) return;
        started = true;
        content().addEventListener('click', onClick);
        content().addEventListener('submit', event => event.preventDefault());
        content().addEventListener('input', event => {
            if (document.getElementById('jiClosingList')) updateClosingDirty();
            else if (event.target.closest('#jiForm') && event.target.type !== 'file') state.dirty = true;
        });
        content().addEventListener('change', event => { if (event.target.matches('[data-ji-file]')) loadFile(event.target); });
        document.getElementById('jobInstructionsTabs').addEventListener('click', event => {
            const view = event.target.closest('[data-ji-view]')?.dataset.jiView;
            if (view) window.location.hash = view;
        });
        window.addEventListener('hashchange', onHashChange);
        window.addEventListener('beforeunload', event => { if (state.dirty) event.preventDefault(); });
        await route();
    }

    document.addEventListener('DOMContentLoaded', init);
})();
