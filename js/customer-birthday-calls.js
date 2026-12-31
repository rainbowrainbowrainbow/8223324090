'use strict';

// «Клієнти → Дзвінки»: who to call before a child's birthday, the answers and the results.
// Rules live on the server (services/birthdayCalls.js); every answer returns the fresh queue.
window.CustomerBirthdayCalls = (() => {
    const API = '/api/customers/birthday-calls';
    const RESULT_LABELS = {
        booked: 'Бронюють', thinking: 'Думають', no_answer: 'Не відповіли', refused: 'Відмовились', wrong_number: 'Неправильний номер'
    };
    const REASONS = {
        vacation: 'Їдуть у відпустку', at_home: 'Святкують удома', expensive: 'Дорого', other_place: 'Обрали інше місце', not_said: 'Не сказали'
    };
    const CALLBACKS = [[1, 'Завтра'], [3, 'За 3 дні'], [7, 'За тиждень']];
    const PERIODS = { month: 'Цей місяць', previous: 'Минулий місяць', quarter: '90 днів' };
    const dayMonth = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    const fullDate = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

    const state = { data: null, results: null, view: 'queue', period: 'month', current: null, draft: null, busy: false, settings: null, seq: 0 };

    const root = () => document.getElementById('tabCalls');
    const esc = value => escapeHtml(String(value ?? ''));
    const utc = date => new Date(`${date}T00:00:00Z`);
    const day = date => dayMonth.format(utc(date));
    const short = date => `${date.slice(8)}.${date.slice(5, 7)}`;
    const addDays = (date, days) => new Date(utc(date).getTime() + days * 86400000).toISOString().slice(0, 10);
    const between = (from, to) => Math.round((utc(to) - utc(from)) / 86400000);
    const plural = (n, one, few, many) => {
        const [ten, hundred] = [n % 10, n % 100];
        return `${n} ${ten === 1 && hundred !== 11 ? one : ten > 1 && ten < 5 && (hundred < 12 || hundred > 14) ? few : many}`;
    };
    const daysText = n => plural(n, 'день', 'дні', 'днів');
    const yearsText = n => plural(n, 'рік', 'роки', 'років');
    const entryName = entry => entry.names.join(' або ') || 'Дитина без імені';

    async function request(method, path = '', body = null) {
        const response = await fetch(customerApiUrl(`${API}${path}`), {
            method, headers: getAuthHeaders(Boolean(body)), ...(body ? { body: JSON.stringify(customerPayload(body)) } : {})
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw Object.assign(new Error(data.error || 'Не вдалося виконати. Спробуйте ще раз.'), { status: response.status });
        return data;
    }

    /** The tab is for the Park and appears when the calls are on, or for those who can turn them on. */
    async function syncTab() {
        const tab = document.querySelector('.crm-tab[data-tab="calls"]');
        if (!tab) return;
        const seq = ++state.seq;
        const allowed = customerBusinessContext() === 'event_genix' ? await request('GET', '/state').catch(() => null) : null;
        if (seq !== state.seq) return;
        tab.hidden = !(allowed?.enabled || allowed?.canManage);
    }

    async function load() {
        const panel = root();
        if (!panel) return;
        if (!state.data) panel.innerHTML = '<p class="bcalls-note" role="status">Завантажуємо дзвінки…</p>';
        try {
            state.data = await request('GET');
            if (state.view === 'results') state.results = await request('GET', `/results?${periodQuery()}`);
            render();
        } catch (error) {
            panel.innerHTML = `<div class="page-empty-state" role="alert"><p>${esc(error.message)}</p>
                <button type="button" class="btn-page-secondary" data-bcalls="reload">Повторити</button></div>`;
        }
    }

    // ------------------------------------------------------------ queue

    const allCards = () => [...(state.data.calls || []), ...(state.data.done || [])];
    const currentCard = () => allCards().find(card => card.key === state.current) || state.data.calls?.[0] || null;

    function draftFor(card) {
        if (state.draft?.key !== card.key) {
            const open = card.entries.filter(entry => entry.open);
            state.draft = {
                key: card.key, picked: new Set((open.length ? open : card.entries).map(entry => entry.key)),
                result: null, days: 3, reason: null, never: false
            };
        }
        return state.draft;
    }

    const entryTag = entry => {
        if (entry.answeredToday) return RESULT_LABELS[entry.answeredToday.result];
        if (entry.status === 'thinking') return 'Думали';
        if (entry.status === 'booked') return 'Бронювання ще немає';
        return entry.attempts ? `Спроба ${entry.attempts + 1} з 3` : '';
    };

    function entryHtml(entry) {
        const tag = entryTag(entry);
        return `<li class="bcalls-kid"><div><b>${esc(entryName(entry))}</b>
            <span>${yearsText(entry.turns)} · ${day(entry.birthdayOn)} · ${entry.daysLeft ? `через ${daysText(entry.daysLeft)}` : 'сьогодні'}</span>
            ${entry.sameChild ? '<span class="bcalls-warn">Схоже, це одна дитина. Уточніть імʼя в розмові.</span>' : ''}</div>
            ${tag ? `<span class="bcalls-tag">${esc(tag)}</span>` : ''}</li>`;
    }

    function talkHint(card) {
        const entry = card.entries.find(item => item.open);
        if (!entry) return '';
        const start = card.lastParty
            ? `Ви святкували в нас ${fullDate.format(utc(card.lastParty.date))}${card.lastParty.program ? `, програма «${esc(card.lastParty.program)}»` : ''}.`
            : 'Ця родина ще не святкувала в нашому парку.';
        return `<p class="bcalls-hint"><b>З чого почати розмову</b>${start} ${day(entry.birthdayOn)} день народження: ${esc(entryName(entry))}, ${yearsText(entry.turns)}. Чи думали вже про свято?</p>`;
    }

    function answerHtml(card) {
        const draft = draftFor(card);
        const choices = card.entries.filter(entry => entry.open || entry.answeredToday);
        const picked = choices.filter(entry => draft.picked.has(entry.key));
        const last = picked.map(entry => entry.birthdayOn).sort()[0];
        let details = '';
        if (draft.result === 'thinking') {
            const limit = last ? between(state.data.today, last) : 0;
            details = `<div class="bcalls-details"><b>Коли передзвонити?</b><div class="bcalls-chips">
                ${CALLBACKS.filter(([days]) => days <= limit).map(([days, label]) => `<button type="button" class="bcalls-chip" data-bcalls="days" data-value="${days}" aria-pressed="${draft.days === days}">${label}</button>`).join('')}</div>
                <label class="bcalls-field">Або інший день <input type="date" data-bcalls-date min="${addDays(state.data.today, 1)}" max="${last || ''}" value="${addDays(state.data.today, Math.min(draft.days, limit))}"></label>
                <button type="button" class="btn-page-primary" data-bcalls="save">Зберегти</button></div>`;
        }
        if (draft.result === 'refused') {
            details = `<div class="bcalls-details"><b>Чому відмовились?</b><div class="bcalls-chips">
                ${Object.entries(REASONS).map(([key, label]) => `<button type="button" class="bcalls-chip" data-bcalls="reason" data-value="${key}" aria-pressed="${draft.reason === key}">${label}</button>`).join('')}</div>
                ${card.neverCall ? '' : `<label class="bcalls-check"><input type="checkbox" data-bcalls-never ${draft.never ? 'checked' : ''}> Просили більше ніколи не дзвонити</label>
                <p class="bcalls-note">Без цієї позначки CRM нагадає про родину наступного року.</p>`}
                <button type="button" class="btn-page-primary" data-bcalls="save" ${draft.reason ? '' : 'disabled'}>Записати відмову</button></div>`;
        }
        return `<div class="bcalls-answer">
            ${choices.length > 1 ? `<div><b>Про кого домовились?</b><div class="bcalls-chips">${choices.map(entry => `<button type="button" class="bcalls-chip" data-bcalls="pick" data-value="${esc(entry.key)}" aria-pressed="${draft.picked.has(entry.key)}">${esc(entryName(entry))}</button>`).join('')}</div>
                <p class="bcalls-note">Дзвінок один, а відповідь для кожної дитини своя.</p></div>` : ''}
            <b>Як пройшов дзвінок?</b>
            <div class="bcalls-outcomes">${['booked', 'thinking', 'no_answer', 'refused'].map(result => `<button type="button" class="btn-page-secondary" data-bcalls="result" data-value="${result}" aria-pressed="${draft.result === result}" ${picked.length ? '' : 'disabled'}>${RESULT_LABELS[result]}</button>`).join('')}</div>
            ${details}
            <button type="button" class="bcalls-link" data-bcalls="result" data-value="wrong_number" ${picked.length ? '' : 'disabled'}>Неправильний номер</button></div>`;
    }

    function historyHtml(card) {
        if (!card.history.length) return '';
        return `<details class="bcalls-history"><summary>Історія дзвінків: ${card.history.length}</summary><ul>${card.history.map(item => `<li>${day(item.day)}: ${esc(RESULT_LABELS[item.result])}${item.names.length ? `, ${esc(item.names.join(', '))}` : ''}${item.refusalReason ? ` · ${esc(REASONS[item.refusalReason])}` : ''}${item.callbackOn ? ` · передзвонити ${day(item.callbackOn)}` : ''}${item.actor ? ` · ${esc(item.actor)}` : ''}</li>`).join('')}</ul></details>`;
    }

    function cardHtml(card) {
        const phone = card.neverCall ? '' : card.phone ? `<a class="btn-page-primary bcalls-dial" href="tel:${esc(card.phone.replace(/[^\d+]/g, ''))}">Подзвонити ${esc(card.phone)}</a>`
            : `<p class="bcalls-warn">Телефону немає.${card.instagram ? ` Instagram: ${esc(card.instagram)}` : ''}</p>`;
        return `<article class="bcalls-card"><header><h3 tabindex="-1" id="bcallsFamily">${esc(card.name || 'Клієнт')}</h3>
            ${card.temperature === 'cold' ? '<span class="bcalls-tag">Ще не святкували</span>' : ''}</header>
            <div class="bcalls-contact">${phone}<button type="button" class="bcalls-link" data-bcalls="card" data-value="${card.customerId}">Картка клієнта</button></div>
            ${card.otherCards.length ? `<div class="bcalls-other"><p class="bcalls-note">Є ще ${card.otherCards.length === 1 ? 'картка' : 'картки'} з цим номером. Дзвінок один на всіх.</p>
                ${card.otherCards.map(other => `<button type="button" class="bcalls-link" data-bcalls="card" data-value="${other.customerId}">${esc(other.name || 'Клієнт')}</button>`).join('')}</div>` : ''}
            ${card.neverCall ? `<div class="bcalls-other"><p class="bcalls-warn">Просили більше ніколи не дзвонити. Нова відповідь цього не змінить.</p>
                <button type="button" class="btn-page-secondary" data-bcalls="allow" data-value="${card.customerId}">Дозволити дзвінки</button></div>` : ''}
            <ul class="bcalls-kids">${card.entries.map(entryHtml).join('')}</ul>
            ${talkHint(card)}${answerHtml(card)}${historyHtml(card)}</article>`;
    }

    function queueListHtml(cards, current) {
        return `<div class="bcalls-list" role="group" aria-label="Родини на сьогодні">${cards.map(card => `<button type="button" class="bcalls-item" data-bcalls="open" data-value="${card.key}" ${card === current ? 'aria-current="true"' : ''}>
            <b>${esc(card.name || 'Клієнт')}</b>${card.temperature === 'cold' ? '<span class="bcalls-tag">Ще не святкували</span>' : ''}
            <span>${card.entries.filter(entry => entry.open).map(entry => `${esc(entryName(entry))}, ${short(entry.birthdayOn)}`).join(' · ')}</span></button>`).join('')}</div>`;
    }

    function questionHtml(question) {
        const chip = (value, label) => `<button type="button" class="bcalls-chip" data-bcalls="party" data-booking="${esc(question.bookingId)}" data-value="${value}">${esc(label)}</button>`;
        return `<div class="bcalls-question"><p><b>${day(question.date)}: ${esc(question.name || 'Клієнт')}</b>${question.program ? ` · ${esc(question.program)}` : ''}</p>
            <div class="bcalls-chips">${question.children.map(child => chip(child.childIds.join(','), child.names.join(' або ') || 'Дитина')).join('')}
            ${question.children.length > 1 ? chip(question.children.flatMap(child => child.childIds).join(','), 'Спільне') : ''}${chip('none', 'Не день народження')}</div></div>`;
    }

    function queueHtml() {
        const { calls, done, questions, missingBirthdays: missing, neverCall, today } = state.data;
        const card = currentCard();
        const index = calls.indexOf(card);
        const total = calls.length + done.length;
        return `
            ${total ? `<div class="bcalls-progress"><progress max="${total}" value="${done.length}">${done.length}</progress><span>Зроблено ${done.length} з ${total}</span></div>` : ''}
            ${card ? `<div class="bcalls-layout ${calls.length > 1 ? '' : 'is-single'}">${calls.length > 1 ? queueListHtml(calls, card) : ''}<div>
                ${calls.length > 1 && index >= 0 ? `<nav class="bcalls-steps" aria-label="Перехід між родинами"><button type="button" class="bcalls-link" data-bcalls="step" data-value="-1">Назад</button><span>${index + 1} з ${calls.length}</span><button type="button" class="bcalls-link" data-bcalls="step" data-value="1">Пропустити</button></nav>` : ''}
                ${cardHtml(card)}</div></div>`
            : `<div class="bcalls-card bcalls-empty"><h3>На сьогодні все</h3><p class="bcalls-note">Нові дзвінки зʼявляться завтра о 09:00.</p></div>`}
            ${questions.length ? `<section class="bcalls-section"><h3>Чиє свято?</h3><p class="bcalls-note">Свято вже заброньоване, але не вказано, чиє воно. Дзвонити не треба, просто виберіть.</p>${questions.map(questionHtml).join('')}</section>` : ''}
            ${done.length ? `<section class="bcalls-section"><h3>Зроблено сьогодні</h3><ul class="bcalls-rows">${done.map(item => `<li><div><b>${esc(item.name || 'Клієнт')}</b><span>${item.entries.map(entry => `${esc(entryName(entry))}: ${esc(RESULT_LABELS[entry.answeredToday.result])}`).join(' · ')}</span></div>
                <button type="button" class="btn-page-secondary" data-bcalls="open" data-value="${item.key}">Виправити</button></li>`).join('')}</ul></section>` : ''}
            ${missing.total ? `<details class="bcalls-section" data-bcalls-missing><summary>Немає дати народження: ${missing.total}</summary><p class="bcalls-note">Без дати CRM не знає, коли дзвонити.${missing.total > missing.items.length ? ` Показано перші ${missing.items.length}.` : ''}</p>
                <ul class="bcalls-rows">${missing.items.map(item => `<li><label><b>${esc(item.name)}</b><span>${esc(item.customerName || 'Клієнт')}</span><input type="date" max="${today}" data-bcalls-birthday="${item.childId}"></label>
                <button type="button" class="btn-page-secondary" data-bcalls="birthday" data-value="${item.childId}" data-customer="${item.customerId}">Зберегти</button></li>`).join('')}</ul></details>` : ''}
            ${neverCall.length ? `<details class="bcalls-section"><summary>Просили не дзвонити: ${neverCall.length}</summary><ul class="bcalls-rows">${neverCall.map(item => `<li><b>${esc(item.name || 'Клієнт')}</b>
                <button type="button" class="btn-page-secondary" data-bcalls="allow" data-value="${item.customerId}">Дозволити дзвінки</button></li>`).join('')}</ul></details>` : ''}`;
    }

    // ------------------------------------------------------------ results

    function periodQuery() {
        const today = state.data?.today || new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' });
        const monthStart = `${today.slice(0, 7)}-01`;
        const previousEnd = addDays(monthStart, -1);
        const [from, to] = {
            month: [monthStart, today], previous: [`${previousEnd.slice(0, 7)}-01`, previousEnd], quarter: [addDays(today, -89), today]
        }[state.period];
        return `from=${from}&to=${to}`;
    }

    function resultsHtml() {
        const r = state.results;
        if (!r) return '<p class="bcalls-note" role="status">Рахуємо…</p>';
        const share = group => `${group.parties} з ${plural(group.conversations, 'розмови', 'розмов', 'розмов')}`;
        const most = Math.max(1, ...r.refusals.map(item => item.count));
        return `<div class="bcalls-chips" role="group" aria-label="Період">${Object.entries(PERIODS).map(([key, label]) => `<button type="button" class="bcalls-chip" data-bcalls="period" data-value="${key}" aria-pressed="${state.period === key}">${label}</button>`).join('')}</div>
            <section class="bcalls-section"><p class="bcalls-big"><b>${r.parties}</b> ${plural(r.parties, 'свято', 'свята', 'свят').replace(/^\d+ /, '')} після ${plural(r.conversations, 'розмови', 'розмов', 'розмов')}</p>
                <p>Вже святкували: ${share(r.warm)}<br>Ще не святкували: ${share(r.cold)}</p>
                <p class="bcalls-note">Рахуємо свято, яке родина забронювала протягом 60 днів після розмови. Скасовані й візити в ігрову зону не рахуємо.${r.bookedBeforeCall ? ` Ще ${plural(r.bookedBeforeCall, 'родина забронювала', 'родини забронювали', 'родин забронювали')} без розмови, їх тут немає.` : ''}</p></section>
            ${r.items.length ? `<section class="bcalls-section"><h3>Які свята принесли дзвінки</h3><ul class="bcalls-rows">${r.items.map(item => `<li><div><b>${esc(item.name || 'Клієнт')}</b><span>розмова ${short(item.talkOn)} · бронь ${short(item.bookedOn)}${item.talkOn === item.bookedOn ? ', того ж дня' : `, через ${daysText(between(item.talkOn, item.bookedOn))}`} · свято ${short(item.partyOn)}</span></div>
                <button type="button" class="bcalls-link" data-bcalls="card" data-value="${item.customerId}">Картка</button></li>`).join('')}</ul></section>` : ''}
            ${r.refusals.length ? `<section class="bcalls-section"><h3>Чому відмовляються</h3><ul class="bcalls-bars">${r.refusals.map(item => `<li><span>${esc(item.label)}</span><b>${item.count}</b><progress max="${most}" value="${item.count}" aria-hidden="true"></progress></li>`).join('')}</ul></section>` : ''}`;
    }

    // ------------------------------------------------------------ switch

    function settingsHtml() {
        const { enabled, leadDays, leadDaysRange, preview } = state.data;
        const value = state.settings?.leadDays ?? leadDays;
        const count = state.settings?.preview ?? preview;
        const body = `<p>${enabled ? 'Щодня о 09:00 черговий менеджер отримує одну задачу зі списком родин.' : 'Після ввімкнення черговий менеджер щодня о 09:00 отримуватиме одну задачу зі списком родин. Клієнтам CRM нічого не надсилає.'}</p>
            <label class="bcalls-field">За скільки днів дзвонити <input type="number" inputmode="numeric" min="${leadDaysRange.min}" max="${leadDaysRange.max}" value="${value}" data-bcalls-lead></label>
            ${count ? `<p class="bcalls-note" data-bcalls-preview>${previewText(count)}</p>` : '<p class="bcalls-note" data-bcalls-preview hidden></p>'}
            <div class="bcalls-chips">${enabled
                ? '<button type="button" class="btn-page-primary" data-bcalls="settings" data-value="on">Зберегти</button><button type="button" class="btn-page-secondary" data-bcalls="settings" data-value="off">Вимкнути дзвінки</button>'
                : '<button type="button" class="btn-page-primary" data-bcalls="settings" data-value="on">Увімкнути дзвінки</button>'}</div>`;
        return enabled ? `<details class="bcalls-section"><summary>Налаштування дзвінків</summary>${body}</details>`
            : `<section class="bcalls-section"><h3>Дзвінки вимкнено</h3>${body}</section>`;
    }
    const previewText = count => `У черзі зараз було б: ${plural(count.warm, 'родина', 'родини', 'родин')}, що вже святкували, і ${plural(count.cold, 'нова', 'нові', 'нових')}.`;

    function render() {
        const panel = root();
        const { data } = state;
        if (!panel || !data) return;
        if (!data.enabled) {
            panel.innerHTML = `<div class="bcalls">${data.canManage ? settingsHtml() : '<div class="page-empty-state"><p>Дзвінки ще не ввімкнено.</p></div>'}</div>`;
            return;
        }
        panel.innerHTML = `<div class="bcalls"><div class="bcalls-chips" role="group" aria-label="Вигляд">
            <button type="button" class="bcalls-chip" data-bcalls="view" data-value="queue" aria-pressed="${state.view === 'queue'}">Сьогодні</button>
            <button type="button" class="bcalls-chip" data-bcalls="view" data-value="results" aria-pressed="${state.view === 'results'}">Підсумки</button></div>
            ${state.view === 'queue' ? queueHtml() : resultsHtml()}${data.canManage && state.view === 'queue' ? settingsHtml() : ''}</div>`;
    }

    // ------------------------------------------------------------ actions

    /** One request at a time: a second tap must not write a second answer. */
    async function send(method, path, body) {
        if (state.busy) return null;
        state.busy = true;
        root()?.setAttribute('aria-busy', 'true');
        try {
            const data = await request(method, path, body);
            state.data = data;
            return data;
        } catch (error) {
            showNotification(error.message, 'error');
            if (error.status === 409) await load();
            return null;
        } finally {
            state.busy = false;
            root()?.removeAttribute('aria-busy');
        }
    }

    function focusFamily() {
        document.getElementById('bcallsFamily')?.focus({ preventScroll: true });
        root()?.scrollIntoView({ block: 'start' });
    }

    async function saveAnswer(result) {
        const card = currentCard();
        const draft = draftFor(card);
        const picked = card.entries.filter(entry => draft.picked.has(entry.key) && (entry.open || entry.answeredToday));
        const callbackOn = result === 'thinking' ? root().querySelector('[data-bcalls-date]')?.value : undefined;
        const position = state.data.calls.indexOf(card);
        const saved = await send('POST', '/answers', {
            customerId: card.customerId, neverCall: result === 'refused' && draft.never,
            answers: picked.map(entry => ({
                key: entry.key, result, ...(callbackOn ? { callbackOn } : {}), ...(result === 'refused' ? { refusalReason: draft.reason } : {})
            }))
        });
        if (!saved) return;
        state.draft = null;
        // Stay with the family while a brother or sister still needs an answer, then go on.
        const same = saved.calls.find(item => item.key === card.key);
        state.current = (same || saved.calls[Math.max(0, Math.min(position, saved.calls.length - 1))])?.key || null;
        render();
        if (result === 'booked') {
            const url = new URL('/', window.location.origin);
            url.searchParams.set('businessContext', 'event_genix');
            url.searchParams.set('date', picked[0].birthdayOn);
            // With two cards of one family, the booking goes to the card that has the child.
            const children = picked.flatMap(entry => entry.children);
            const owner = children.some(child => child.customerId === card.customerId) ? card.customerId : children[0].customerId;
            url.searchParams.set('bookFor', owner);
            url.searchParams.set('partyFor', children.filter(child => child.customerId === owner).map(child => child.id).filter(Boolean).join(','));
            window.location.assign(url);
            return;
        }
        if (result === 'wrong_number') {
            showNotification('Записали. Виправте номер у картці.', 'info');
            await window.editCustomer(card.customerId);
            document.getElementById('editPhone')?.focus();
            return;
        }
        showNotification('Записали', 'success');
        focusFamily();
    }

    const actions = {
        reload: load,
        view: async value => {
            state.view = value;
            render();
            if (value === 'results') await loadResults();
        },
        period: async value => {
            state.period = value;
            await loadResults();
        },
        open: value => { state.current = value; state.draft = null; render(); focusFamily(); },
        step: value => {
            const { calls } = state.data;
            state.current = calls[(calls.indexOf(currentCard()) + Number(value) + calls.length) % calls.length].key;
            state.draft = null;
            render();
            focusFamily();
        },
        pick: value => {
            const { picked } = draftFor(currentCard());
            if (picked.has(value)) picked.delete(value); else picked.add(value);
            render();
        },
        result: async value => {
            const draft = draftFor(currentCard());
            if (['thinking', 'refused'].includes(value)) {
                draft.result = value;
                return render();
            }
            await saveAnswer(value);
        },
        days: value => { draftFor(currentCard()).days = Number(value); render(); },
        reason: value => { draftFor(currentCard()).reason = value; render(); },
        save: () => saveAnswer(draftFor(currentCard()).result),
        card: value => openCustomerCard(value),
        party: async (value, target) => {
            const partyFor = value === 'none' ? { notBirthday: true } : { childIds: value.split(',').map(Number) };
            if (await send('PUT', '/party', { bookingId: target.dataset.booking, partyFor, queue: true })) { render(); showNotification('Записали', 'success'); }
        },
        birthday: async (value, target) => {
            const birthday = root().querySelector(`[data-bcalls-birthday="${value}"]`).value;
            if (!birthday) return showNotification('Вкажіть дату народження.', 'warning');
            if (await send('POST', '/birthday', { customerId: Number(target.dataset.customer), childId: Number(value), birthday })) { render(); root().querySelector('[data-bcalls-missing]')?.setAttribute('open', ''); showNotification('Дату збережено', 'success'); }
        },
        allow: async value => {
            if (await send('POST', '/allow', { customerId: Number(value) })) { render(); showNotification('Дзвінки дозволено', 'success'); }
        },
        settings: async value => {
            const saved = await send('PUT', '/settings', { enabled: value === 'on', leadDays: Number(root().querySelector('[data-bcalls-lead]').value) });
            if (!saved) return;
            state.settings = null;
            render();
            showNotification(value === 'on' ? 'Збережено' : 'Дзвінки вимкнено', 'success');
        }
    };

    async function loadResults() {
        state.results = null;
        render();
        const { period } = state;
        try {
            const results = await request('GET', `/results?${periodQuery()}`);
            if (state.period !== period) return;
            state.results = results;
            render();
        } catch (error) {
            showNotification(error.message, 'error');
        }
    }

    async function previewLeadDays(input) {
        const leadDays = Number(input.value);
        const { min, max } = state.data.leadDaysRange;
        if (!Number.isInteger(leadDays) || leadDays < min || leadDays > max) return;
        const preview = await request('GET', `/preview?leadDays=${leadDays}`).catch(() => null);
        const note = root()?.querySelector('[data-bcalls-preview]');
        if (!preview || !note || Number(input.value) !== leadDays) return;
        state.settings = { leadDays, preview };
        note.hidden = false;
        note.textContent = previewText(preview);
    }

    function bind() {
        const panel = root();
        if (!panel) return;
        panel.addEventListener('click', event => {
            const target = event.target.closest('[data-bcalls]');
            if (!target || target.disabled) return;
            const { bcalls, value } = target.dataset;
            const focusBack = `[data-bcalls="${bcalls}"][data-value="${CSS.escape(value || '')}"]`;
            Promise.resolve(actions[bcalls]?.(value, target)).then(() => {
                if (!target.isConnected && document.activeElement === document.body) panel.querySelector(focusBack)?.focus({ preventScroll: true });
            });
        });
        panel.addEventListener('change', event => {
            if (event.target.matches('[data-bcalls-never]')) draftFor(currentCard()).never = event.target.checked;
            if (event.target.matches('[data-bcalls-lead]')) previewLeadDays(event.target);
        });
        syncTab();
        window.addEventListener('crmBusinessContextChanged', () => {
            state.data = state.results = state.current = state.draft = state.settings = null;
            syncTab();
        });
    }

    document.addEventListener('DOMContentLoaded', bind);
    return { load };
})();
