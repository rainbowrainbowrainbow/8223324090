/*
 * AgentWork - «Доручити агенту»: the one window that gives work to an AI agent, and the parts its other screens share.
 * Opened from a chat message, a task card and the page «Агенти». The server decides everything again; while agents are off
 * nothing of this is shown. Spec: docs/specs/agent-work.md
 */
(function (root, factory) {
    'use strict';
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.AgentWork = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const API = '/api/agent-work/v1';
    const STATUS_KEY = 'eg_agent_work_status_v1';
    const STATUS_MS = 5 * 60 * 1000;
    const OFF = Object.freeze({ enabled: false, canSwitch: false, halted: false, hasAgents: false });

    const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
    const svg = (paths, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

    const AVATARS = {
        spark: '<path d="M12 3v5M12 16v5M3 12h5M16 12h5"/><circle cx="12" cy="12" r="2.5"/>',
        cart: '<path d="M3 4h2l2.4 11.2a1.5 1.5 0 0 0 1.5 1.2h7.9a1.5 1.5 0 0 0 1.5-1.2L20 8H6"/><path d="M9.5 20h.01M17 20h.01"/>',
        boxes: '<path d="M4 13h7v7H4zM13 13h7v7h-7zM8.5 4h7v7h-7z"/>',
        wrench: '<path d="M14.5 6.5a4 4 0 0 0-5.2 5.2L4 17l3 3 5.3-5.3a4 4 0 0 0 5.2-5.2L15 12l-3-3z"/>',
        note: '<path d="M6 3h9l4 4v14H6z"/><path d="M9.5 11h6M9.5 15h6"/>',
        leaf: '<path d="M5 19C5 10 10 5 20 4c0 10-5 15-13 15"/><path d="M5 21c1-5 4-8 8-10"/>',
        star: '<path d="m12 4 2.4 5 5.6.7-4.1 3.8 1 5.5-4.9-2.7L7.1 19l1-5.5L4 9.7 9.600 9z"/>',
        compass: '<circle cx="12" cy="12" r="9"/><path d="m15.500 8.500-2 5-5 2 2-5z"/>'
    };
    const ICONS = {
        check: '<path d="M20 6 9 17l-5-5"/>',
        alert: '<path d="M12 4 2.500 20h19z"/><path d="M12 10v4M12 17h.01"/>',
        question: '<circle cx="12" cy="12" r="9"/><path d="M9.500 9.500a2.500 2.500 0 1 1 3.500 2.300c-.700.300-1 .800-1 1.700M12 17h.01"/>',
        key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8M16 7l3 3"/>',
        report: '<path d="M6 3h9l4 4v14H6z"/><path d="m9 14 2 2 4-4"/>',
        stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
        plus: '<path d="M12 5v14M5 12h14"/>',
        next: '<path d="m9 6 6 6-6 6"/>',
        clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
        close: '<path d="M6 6l12 12M18 6 6 18"/>',
        gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.900 4.900 7 7M17 17l2.100 2.100M19.100 4.900 17 7M7 17l-2.100 2.100"/>'
    };
    const icon = (name, size) => svg(ICONS[name] || ICONS.question, size);

    const knownFace = key => (Object.hasOwn(AVATARS, key) ? key : 'spark');
    const face = (key, size = 20) => svg(AVATARS[knownFace(key)], size);
    const avatar = (key, small = false) => `<span class="ag-avatar is-${knownFace(key)}${small ? ' is-small' : ''}" aria-hidden="true">${face(key, small ? 16 : 22)}</span>`;

    // ── Dates in one voice: «сьогодні», «завтра», «5 січня» ──
    const kyiv = options => new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', ...options });
    const dayKey = (value = Date.now()) => new Date(value).toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
    const addDays = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
    function dayText(day, now = Date.now()) {
        if (!day) return 'без строку';
        const today = dayKey(now);
        if (day === today) return 'сьогодні';
        if (day === addDays(today, 1)) return 'завтра';
        const sameYear = day.slice(0, 4) === today.slice(0, 4);
        return new Date(`${day}T00:00:00Z`).toLocaleDateString('uk-UA', { timeZone: 'UTC', day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
    }
    function momentText(value, now = Date.now()) {
        if (!value) return '';
        const time = kyiv({ hour: '2-digit', minute: '2-digit' }).format(new Date(value));
        return dayKey(value) === dayKey(now) ? time : `${kyiv({ day: 'numeric', month: 'short' }).format(new Date(value))}, ${time}`;
    }

    // ── The server ──
    async function request(path, { method = 'GET', body } = {}) {
        let response = null;
        try {
            response = await apiFetchWithAuthRetry(API + path, { method, headers: getAuthHeaders(Boolean(body)), cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) });
        } catch (_) { /* no network: said below in the same words as a silent answer */ }
        if (!response) throw Object.assign(new Error('Немає зв’язку. Перевірте інтернет і спробуйте ще раз.'), { offline: true });
        const data = await response.json().catch(() => ({}));
        if (response.ok) return data;
        const known = response.status < 500 && data.error && /[а-яіїєґ]/i.test(data.error);
        throw Object.assign(new Error(known ? data.error : 'Не вдалося. Спробуйте ще раз.'), { status: response.status, code: data.code, details: data.details });
    }

    const viewer = () => (typeof AppState !== 'undefined' && AppState.currentUser) || null;
    const allowed = action => typeof canAccess === 'function' && canAccess(action) === true;
    const statusOwner = () => `${viewer()?.id ?? ''}:${typeof getCrmBusinessContext === 'function' ? getCrmBusinessContext(viewer()) : ''}`;
    let asking = null;

    function savedStatus() {
        try {
            const saved = JSON.parse(sessionStorage.getItem(STATUS_KEY) || 'null');
            // The menu of the site (js/components/sidebar.js) saves the same answer. One without hasAgents was saved before an update.
            return saved?.owner === statusOwner() && Date.now() - saved.at < STATUS_MS && typeof saved.status?.hasAgents === 'boolean' ? saved.status : null;
        } catch (_) { return null; }
    }
    function keepStatus(status) {
        try { sessionStorage.setItem(STATUS_KEY, JSON.stringify({ owner: statusOwner(), at: Date.now(), status })); } catch (_) { /* private window: ask every time */ }
        return status;
    }

    /** { enabled, canSwitch, halted, hasAgents } for this person in this business. Without an answer agents are off. */
    async function status({ fresh = false } = {}) {
        if (!viewer() || !(allowed('agents.use') || allowed('agents.settings.manage'))) return OFF;
        const saved = fresh ? null : savedStatus();
        if (saved) return saved;
        const owner = statusOwner();
        if (asking?.owner !== owner) {
            const answer = request('/status').then(data => ({ enabled: data.enabled === true, canSwitch: data.canSwitch === true, halted: data.halted === true, hasAgents: data.hasAgents === true, mode: data.mode || '', signals: Number(data.signals) || 0 }));
            asking = { owner, answer };
            answer.catch(() => {}).finally(() => { if (asking?.answer === answer) asking = null; });
        }
        try { return keepStatus(await asking.answer); } catch (_) { return OFF; }
    }

    /** May this person see «Доручити агенту» here? Not while there is nobody to give the work to. For a message a new task is made, so the right to create tasks is needed too. */
    async function available(kind = 'task') {
        if (!allowed('agents.use') || (kind !== 'task' && !allowed('tasks.create'))) return false;
        const { enabled, hasAgents } = await status();
        return enabled && hasAgents;
    }

    // ── A dialog of the browser itself: it keeps the focus inside, closes with Escape and is above every other window ──
    function openDialog({ title, className = '', onClose, canClose }) {
        const dialog = document.createElement('dialog');
        const id = `agDialog${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        dialog.className = `ag-dialog ag-scope ${className}`.trim();
        dialog.setAttribute('aria-labelledby', id);
        dialog.innerHTML = `<header class="ag-dialog-head"><h2 id="${id}" tabindex="-1">${esc(title)}</h2>
            <button type="button" class="ag-icon-btn" data-ag-close aria-label="Закрити">${icon('close')}</button></header><div class="ag-dialog-body"></div>`;
        const opener = document.activeElement;
        const close = () => { if (!canClose || canClose()) dialog.close(); };
        dialog.addEventListener('click', event => {
            if (event.target.closest('[data-ag-close]')) { close(); return; }
            // Outside the window: only the backdrop has the dialog itself as its target.
            if (event.target !== dialog) return;
            const box = dialog.getBoundingClientRect();
            if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
        });
        dialog.addEventListener('cancel', event => { if (canClose && !canClose()) event.preventDefault(); });
        dialog.addEventListener('close', () => {
            dialog.remove();
            if (opener?.isConnected && !document.querySelector('dialog[open]')) opener.focus?.({ preventScroll: true });
            onClose?.();
        });
        document.body.append(dialog);
        dialog.showModal();
        dialog.querySelector('h2').focus({ preventScroll: true });
        return { dialog, body: dialog.querySelector('.ag-dialog-body'), setTitle: text => { dialog.querySelector('h2').textContent = text; }, close: () => dialog.close() };
    }

    const loading = (text = 'Завантажуємо…') => `<p class="ag-note" role="status">${esc(text)}</p>`;
    const errorBox = (error, action = '') => `<div class="ag-panel is-risk" role="alert"><p>${esc(error.message)}</p>${action}</div>`;
    const newKey = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

    // ── «Доручити агенту» ──
    const DUE = [['today', 'Сьогодні'], ['tomorrow', 'Завтра'], ['date', 'Інша дата']];
    /** The usual day of this agent, already chosen in the form. An agent that always asks leaves the choice to the person. */
    const usualDue = (agent, today) => (!agent.due ? { due: '', date: '' } : agent.due === today ? { due: 'today', date: '' } : agent.due === addDays(today, 1) ? { due: 'tomorrow', date: '' } : { due: 'date', date: agent.due });

    const quoteHtml = author => `<blockquote class="ag-quote"><p>${esc(author.text || 'Повідомлення без тексту')}</p><footer>${esc([author.name, author.channel, momentText(author.at)].filter(Boolean).join(' · '))}</footer></blockquote>`;

    const agentChoice = (agent, chosen) => `<label class="ag-choice">
        <input type="radio" name="agentId" value="${agent.id}"${chosen ? ' checked' : ''}>
        ${avatar(agent.avatar)}<span class="ag-choice-text"><strong>${esc(agent.name)}</strong>
        <small>${esc([agent.roleLabel === agent.name ? '' : agent.roleLabel, agent.mine ? 'ваш агент' : agent.owner ? `власник: ${agent.owner.name}` : ''].filter(Boolean).join(' · '))}</small></span></label>`;

    const similarHtml = items => (items.length ? `<div class="ag-panel is-wait"><p><strong>Схоже, така задача вже є</strong></p><ul class="ag-plain">${items.map(task => `<li>
        <span>«${esc(task.title)}»<small>${esc([`№${task.id}`, task.ownerName, dayText(task.due)].filter(Boolean).join(' · '))}</small></span>
        <button type="button" class="ag-btn is-small" data-ag-use-task="${task.id}">Доручити її</button></li>`).join('')}</ul></div>` : '');

    function formHtml(view, state) {
        const agent = view.agents.find(one => one.id === state.agentId) || view.agents[0];
        const task = state.task || view.task;
        return `<form class="ag-form" novalidate>
            ${view.source.author ? quoteHtml(view.source.author) : ''}
            ${task ? `<p class="ag-linked">Задача №${task.id}: <strong>${esc(task.title)}</strong><small>${esc([task.ownerName ? `відповідає ${task.ownerName}` : 'без відповідального', dayText(task.due)].join(' · '))}</small></p>` : similarHtml(view.similar)}
            <fieldset class="ag-choices"><legend>Кому доручити</legend>${view.agents.map(one => agentChoice(one, one.id === agent.id)).join('')}</fieldset>
            <p class="ag-plan" data-ag-plan>${esc(agent.plan)}</p>
            ${task ? '' : `<label class="ag-field"><span>Що треба зробити</span><textarea name="title" rows="2" maxlength="200" required autocomplete="off">${esc(state.title)}</textarea>${view.source.author?.closed ? '<small>Цей чат бачать не всі, а задачу побачать і інші. З повідомлення в неї потрапить лише цей рядок.</small>' : ''}</label>
            <fieldset class="ag-field ag-due"><legend>До якого дня</legend><div class="ag-segments">${DUE.map(([key, label]) => `<label><input type="radio" name="due" value="${key}"${state.due === key ? ' checked' : ''}><span>${label}</span></label>`).join('')}</div>
                <input type="date" name="date" aria-label="Дата" min="${esc(view.today)}" value="${esc(state.date)}"${state.due === 'date' ? '' : ' hidden'}></fieldset>`}
            <details class="ag-more"${state.more ? ' open' : ''}><summary>Уточнити завдання</summary>
                <label class="ag-field"><span>Що агентові врахувати</span><textarea name="goal" rows="2" maxlength="600">${esc(state.goal)}</textarea></label>
                <label class="ag-field"><span>Коли вважати готовим</span><textarea name="criterion" rows="2" maxlength="600" placeholder="${esc(agent.criterion)}">${esc(state.criterion)}</textarea></label>
                <label class="ag-field"><span>Чи може агент сам перенести строк</span><select name="flexibility">
                    ${[['fixed', 'Ні, лише я'], ['auto', 'Так, до 7 днів'], ['flexible', 'Так, до певної дати']].map(([key, label]) => `<option value="${key}"${state.flexibility === key ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
                <label class="ag-field" data-ag-latest${state.flexibility === 'flexible' ? '' : ' hidden'}><span>Не пізніше ніж</span><input type="date" name="latestDue" min="${esc(view.today)}" value="${esc(state.latestDue)}"></label>
            </details>
            <p class="ag-note">За результат відповідає${task && task.ownerName && Number(task.ownerUserId) !== Number(view.initiator.id) ? ` ${esc(task.ownerName)}` : 'те ви'}. Агент бачить і робить лише те, що дозволено вам і власнику агента.</p>
            <div data-ag-error></div>
            <div class="ag-actions"><button type="submit" class="ag-btn is-primary">Доручити</button><button type="button" class="ag-btn" data-ag-close>Скасувати</button></div>
        </form>`;
    }

    function acceptedHtml(work, repeated) {
        return `<div class="ag-done">${avatar(work.agent.avatar)}
            <h3>${repeated ? 'Цю роботу вже доручено' : 'Роботу прийнято'}</h3>
            <p>${repeated ? `${esc(work.agent.name)}: ${esc(work.stateLabel.toLocaleLowerCase('uk'))}.` : `${esc(work.agent.name)} почне за кілька секунд. Якщо щось буде потрібно від вас, агент запитає.`}</p>
            <div class="ag-actions"><a class="ag-btn is-primary" href="/agents?work=${work.id}">Відкрити роботу</a><button type="button" class="ag-btn" data-ag-close>Готово</button></div></div>`;
    }

    /**
     * source { kind: 'chat_message' | 'task' | 'agents_page' | 'supplier_need', id }, agentId and roleKey choose the first agent, title is offered as the name.
     * input: what the page already knows and the agent would ask about, as { stockItemId, buyQuantity, neededBy } of a need.
     * onDone(work) is called once, after the server has taken the work.
     */
    async function openDelegate({ source, title = '', roleKey = null, agentId = null, input = undefined, onDone } = {}) {
        const key = newKey();
        let view = null, busy = false;
        const state = { agentId, task: null, title: '', due: '', date: '', dueTouched: false, goal: '', criterion: '', flexibility: 'fixed', latestDue: '', more: false };
        const window_ = openDialog({ title: 'Доручити агенту', className: 'is-narrow', canClose: () => !busy });
        const { dialog, body } = window_;
        body.innerHTML = loading('Дивимось, хто може взяти…');

        function readForm() {
            const form = body.querySelector('form');
            if (!form) return;
            for (const name of ['title', 'due', 'date', 'goal', 'criterion', 'flexibility', 'latestDue']) if (form.elements[name]) state[name] = form.elements[name].value;
            state.agentId = Number(form.elements.agentId.value) || state.agentId;
            state.more = form.querySelector('.ag-more').open;
        }
        function paint() { body.innerHTML = formHtml(view, state); }
        function showError(error) { const box = body.querySelector('[data-ag-error]'); if (box) box.innerHTML = errorBox(error); else body.innerHTML = errorBox(error); }

        async function load() {
            body.innerHTML = loading('Дивимось, хто може взяти…');
            try {
                view = await request('/delegations/preview', { method: 'POST', body: { source, title: title || undefined, roleKey: roleKey || undefined } });
            } catch (error) {
                body.innerHTML = errorBox(error, error.offline || !error.status || error.status >= 500 ? '<button type="button" class="ag-btn" data-ag-again>Спробувати ще раз</button>' : '');
                return;
            }
            if (view.duplicate) {
                body.innerHTML = view.duplicate.hidden ? '<div class="ag-panel is-wait"><p>Над цим уже працює агент, але задача вам недоступна.</p></div>' : acceptedHtml(view.duplicate, true);
                return;
            }
            if (!view.agents.length) {
                body.innerHTML = '<div class="ag-panel"><p><strong>Поки немає агента, якому ви можете доручити роботу.</strong></p><p>Додайте свого в розділі «Агенти».</p><div class="ag-actions"><a class="ag-btn is-primary" href="/agents?new=1">Додати агента</a></div></div>';
                return;
            }
            const wanted = view.agents.find(one => one.id === Number(agentId)) || view.agents[0];
            state.agentId = wanted.id;
            state.title = title || view.suggested.title;
            Object.assign(state, usualDue(wanted, view.today));
            paint();
        }

        async function submit() {
            if (busy) return;
            readForm();
            const task = state.task || view.task;
            const date = { today: view.today, tomorrow: addDays(view.today, 1), date: state.date }[state.due];
            if (!task && !state.title.trim()) { showError(new Error('Напишіть, що треба зробити.')); body.querySelector('[name="title"]').focus(); return; }
            if (!task && !state.due) { showError(new Error('Виберіть, до якого дня це потрібно.')); body.querySelector('[name="due"]').focus(); return; }
            if (!task && state.due === 'date' && !state.date) { showError(new Error('Виберіть дату.')); body.querySelector('[name="date"]').focus(); return; }
            if (state.flexibility === 'flexible' && !state.latestDue) { showError(new Error('Вкажіть, до якої дати можна переносити.')); body.querySelector('[name="latestDue"]').focus(); return; }
            busy = true;
            const button = body.querySelector('[type="submit"]');
            button.disabled = true;
            button.textContent = 'Передаємо…';
            body.querySelector('[data-ag-error]').innerHTML = '';
            try {
                const answer = await request('/delegations', { method: 'POST', body: {
                    agentId: state.agentId, source, task: task ? { id: task.id } : { title: state.title.trim().replace(/\s+/g, ' '), date }, goal: state.goal.trim() || undefined, criterion: state.criterion.trim() || undefined,
                    flexibility: state.flexibility, latestDue: state.flexibility === 'flexible' ? state.latestDue : undefined, input, idempotencyKey: key
                } });
                busy = false;
                body.innerHTML = acceptedHtml(answer.delegation, answer.duplicate);
                body.querySelector('a, button')?.focus();
                onDone?.(answer.delegation);
            } catch (error) {
                // The same key goes with the next press, so an answer lost on the way does not give the work twice.
                busy = false;
                button.disabled = false;
                button.textContent = 'Доручити';
                showError(error);
            }
        }

        body.addEventListener('submit', event => { event.preventDefault(); void submit(); });
        // The refusal was about what is being corrected now.
        body.addEventListener('input', () => { const box = body.querySelector('[data-ag-error]'); if (box && !busy) box.innerHTML = ''; });
        body.addEventListener('change', event => {
            const { name } = event.target;
            if (!['agentId', 'due', 'flexibility'].includes(name)) return;
            const before = state.agentId;
            readForm();
            if (name === 'agentId' && state.agentId !== before) {
                const agent = view.agents.find(one => one.id === state.agentId);
                if (!state.dueTouched) Object.assign(state, usualDue(agent, view.today));
                paint();
                body.querySelector(`[name="agentId"][value="${state.agentId}"]`)?.focus({ preventScroll: true });
            }
            if (name === 'due') { state.dueTouched = true; const field = body.querySelector('[name="date"]'); field.hidden = state.due !== 'date'; if (!field.hidden) field.focus(); }
            if (name === 'flexibility') body.querySelector('[data-ag-latest]').hidden = state.flexibility !== 'flexible';
        });
        body.addEventListener('click', event => {
            if (event.target.closest('[data-ag-again]')) { void load(); return; }
            const use = event.target.closest('[data-ag-use-task]');
            if (!use) return;
            readForm();
            const task = view.similar.find(one => one.id === Number(use.dataset.agUseTask));
            state.task = { ...task, ownerUserId: null };
            paint();
        });
        await load();
        return dialog;
    }

    // ── The line about the agent inside a task card ──
    const WAITS = { needs_input: 'Чекає на вашу відповідь', ready_for_review: 'Перевірте результат', failed: 'Потрібна ваша допомога' };

    const taskLineHtml = work => `<div class="ag-task-line">${avatar(work.agent.avatar, true)}<span><strong>${esc(work.agent.name)}</strong>
        <small>${esc(work.mine && WAITS[work.state] ? WAITS[work.state] : work.stateLabel)}</small></span>${work.url ? `<a class="ag-btn is-small${work.mine && WAITS[work.state] ? ' is-primary' : ''}" href="${esc(work.url)}">Відкрити</a>` : ''}</div>`;

    /** Fills an empty place in a task card: who works on it, or the button. Leaves it empty when agents are off for this person. */
    async function mountTask(element, { id, closed = false, canGive = true, onDone } = {}) {
        if (!element || !await available('task') || !element.isConnected) return;
        let work = null;
        try { work = (await request(`/delegations?taskIds=${Number(id)}`)).items[0] || null; } catch (_) { return; }
        if (!element.isConnected) return;
        const open = work && !['accepted', 'stopped'].includes(work.state);
        if (!open && (closed || !canGive)) { if (work) element.innerHTML = taskLineHtml(work); element.hidden = !work; return; }
        element.innerHTML = open ? taskLineHtml(work) : `<button type="button" class="ag-btn is-wide" data-ag-give>${svg(AVATARS.spark, 18)}Доручити агенту</button>`;
        element.hidden = false;
        element.querySelector('[data-ag-give]')?.addEventListener('click', () => {
            void openDelegate({ source: { kind: 'task', id: String(id) }, onDone: () => { onDone?.(); void mountTask(element, { id, closed, canGive, onDone }); } });
        });
    }

    return Object.freeze({ addDays, available, avatar, dayKey, dayText, errorBox, esc, face, icon, loading, momentText, mountTask, newKey, openDelegate, openDialog, request, status, taskLineHtml, _test: { acceptedHtml, formHtml } });
}));
