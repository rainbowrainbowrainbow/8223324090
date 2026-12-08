(() => {
    'use strict';

    const $ = id => document.getElementById(id);
    const crm = document.body.dataset.santa === 'crm';
    const base = crm ? '/api/secret-santa' : '/santa';
    const eventId = new URLSearchParams(location.search).get('event');
    const fragment = new URLSearchParams(location.hash.slice(1));
    const invite = fragment.get('join');
    const personalKey = fragment.get('key');
    let guestKey = personalKey || (history.state?.santaInvite === invite ? history.state.santaReceipt : null);
    let currentEvent;
    const formatDate = new Intl.DateTimeFormat('uk-UA', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });

    function date(value) {
        return formatDate.format(new Date(value + 'T00:00:00Z'));
    }

    function status(message, isError = false) {
        const field = $('status');
        field.textContent = message;
        field.toggleAttribute('data-error', isError);
        if (isError) {
            field.tabIndex = -1;
            field.focus();
        }
    }

    function show(id, visible = true) {
        $(id).hidden = !visible;
    }

    async function request(path = '', method = 'GET', data) {
        const options = { method, cache: 'no-store' };
        if (data) {
            options.headers = { 'Content-Type': 'application/json' };
            options.body = JSON.stringify(data);
        }
        const response = crm
            ? await apiFetchWithAuthRetry(base + path, { ...options, headers: getAuthHeaders(!!data) })
            : await fetch(base + path, { ...options, credentials: 'omit' });
        if (!response) throw new Error('Оновіть сторінку, щоб відновити сесію CRM.');
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Не вдалося виконати дію.');
        return result;
    }

    function onSubmit(id, action) {
        const form = $(id);
        form.addEventListener('submit', event => {
            event.preventDefault();
            const button = event.submitter || form.querySelector('button[type="submit"]');
            if (!button.disabled) runAction(button, () => action(Object.fromEntries(new FormData(form))));
        });
    }

    async function runAction(button, action) {
        button.disabled = true;
        try {
            await action();
        } catch (error) {
            status(error.message, true);
        } finally {
            button.disabled = false;
        }
    }

    function guestUrl(invitation, key) {
        const params = new URLSearchParams({ join: invitation });
        if (key) params.set('key', key);
        return '/santa#' + params;
    }

    function renderDates(event) {
        const dates = $('eventDates');
        const schedule = [
            ['Реєстрація до', date(event.registration_closes) + ' включно'],
            ['Жеребкування', date(event.draw_date)],
            ['Обмін подарунками', date(event.gift_date)]
        ];
        if (!crm && event.drawn) schedule.splice(0, 2);
        dates.replaceChildren();
        for (const [label, value] of schedule) {
            const term = document.createElement('dt');
            const detail = document.createElement('dd');
            term.textContent = label;
            detail.textContent = value;
            dates.append(term, detail);
        }
    }

    function drawStatus(event, participating) {
        if (event.drawn) return event.roster ? 'Жеребкування завершено. Конверти готові.' : 'Ваш конверт готовий.';
        if (event.registration_open) return participating ? 'Ви берете участь. Конверт зʼявиться після жеребкування.' : 'Реєстрація відкрита.';
        if (event.roster && event.roster.length < 3) return `Для жеребкування потрібно 3 учасники. Зараз у грі ${event.roster.length}. Продовжте реєстрацію в налаштуваннях гри.`;
        return 'Реєстрацію завершено. Конверти зʼявляться після жеребкування.';
    }

    async function openEnvelope() {
        const result = crm
            ? await request('/' + eventId + '/reveal', 'POST')
            : await request('/reveal', 'POST', { invite, key: guestKey });
        if (!result.drawn) return status('Конверт ще не готовий.');
        $('recipientName').textContent = result.recipient.full_name;
        $('letterName').textContent = result.recipient.full_name;
        $('envelope').classList.add('opened');
        const notes = [
            result.recipient.wishes,
            result.recipient.interests && 'Інтереси: ' + result.recipient.interests,
            result.recipient.avoid_gifts && 'Краще оминути: ' + result.recipient.avoid_gifts
        ].filter(Boolean);
        $('recipientWishes').textContent = notes.join('\n\n') || 'Побажань до подарунка немає.';
        $('recipientDeadline').textContent = 'День обміну — ' + date(result.giftDate);
        show('openEnvelope', false);
        show('recipient');
        $('recipientName').focus();
    }

    async function loadGuest() {
        if (!invite) throw new Error('Відкрийте посилання, яке надіслав організатор.');
        const event = await request('/state', 'POST', { invite, key: guestKey });
        document.querySelector('h1').textContent = event.title;
        renderDates(event);
        show('registration', event.registration_open && !event.registered);
        const hasEnvelope = event.registered && !!personalKey;
        show('guestLinkPanel', event.registered && !hasEnvelope);
        $('deliveryNotice').textContent = 'Після жеребкування (' + date(event.draw_date) +
            ') адміністратор акції надішле вам особистий конверт за вказаним контактом.';
        show('envelope', hasEnvelope && event.drawn);
        show('refreshEnvelope', hasEnvelope && !event.drawn);
        status(event.registered && !hasEnvelope ? '' : event.drawn && !event.registered
            ? 'Жеребкування завершено. Реєстрацію закрито.' : drawStatus(event, event.registered));
    }

    function setupGuest() {
        window.addEventListener('hashchange', () => location.reload());
        onSubmit('joinForm', async fields => {
            if (!guestKey) {
                guestKey = Array.from(crypto.getRandomValues(new Uint8Array(32)),
                    byte => byte.toString(16).padStart(2, '0')).join('');
                history.replaceState({ ...history.state, santaInvite: invite, santaReceipt: guestKey }, '');
            }
            await request('/join', 'POST', { ...fields, invite, key: guestKey });
            await loadGuest();
            $('guestLinkTitle').focus();
        });
        return loadGuest();
    }

    function renderList(events) {
        const list = $('events');
        list.replaceChildren();
        for (const event of events) {
            const row = document.createElement('li');
            const link = document.createElement('a');
            const details = document.createElement('span');
            link.href = '/secret-santa.html?event=' + event.id;
            link.textContent = event.title;
            details.textContent = event.drawn_at ? 'Жеребкування завершено' : 'Жеребкування ' + date(event.draw_date);
            row.append(link, details);
            list.append(row);
        }
        show('eventList');
        status(events.length ? '' : 'Ви ще не берете участі в жодній грі.');
    }

    function renderRoster(event) {
        const roster = event.roster;
        show('dispatchHelp', event.drawn && roster.some(person => !person.crm_user));
        const internal = roster.filter(person => person.crm_user).length;
        $('total').textContent = roster.length;
        $('internal').textContent = internal;
        $('external').textContent = roster.length - internal;
        $('opened').textContent = roster.filter(person => person.opened).length;
        const list = $('roster');
        list.replaceChildren();
        for (const person of roster) {
            const row = document.createElement('li');
            const label = document.createElement('span');
            label.textContent = person.full_name + (person.crm_user ? ' · CRM' : ' · Гість');
            row.append(label);
            if (!person.crm_user) {
                const contact = document.createElement('small');
                contact.className = 'guest-contact';
                contact.textContent = person.delivery_contact || 'Контакт не вказано';
                label.append(contact);
            }
            if (event.drawn && !person.crm_user) {
                const copy = document.createElement('button');
                copy.type = 'button';
                copy.textContent = 'Скопіювати конверт';
                copy.setAttribute('aria-label', 'Скопіювати конверт для ' + person.full_name);
                const fallback = document.createElement('input');
                fallback.type = 'url';
                fallback.readOnly = true;
                fallback.hidden = true;
                fallback.setAttribute('aria-label', 'Особистий конверт для ' + person.full_name);
                copy.addEventListener('click', () => runAction(copy, async () => {
                    if (!fallback.value) {
                        const result = await request('/' + eventId + '/participants/' + person.id + '/envelope', 'POST');
                        fallback.value = new URL(guestUrl(event.invite, result.key), location.origin).href;
                    }
                    await copyLink(fallback, 'Конверт скопійовано. Надішліть його особисто: ' + person.full_name + '.');
                }));
                row.append(copy, fallback);
            }
            if (!event.drawn) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'secondary';
                button.textContent = 'Вилучити';
                button.setAttribute('aria-label', 'Вилучити учасника ' + person.full_name);
                button.addEventListener('click', async () => {
                    if (!await confirmModal('Вилучити учасника з гри?', {
                        okText: 'Вилучити', type: 'danger', initialFocus: '.confirm-cancel'
                    })) return;
                    runAction(button, async () => {
                        await request('/' + eventId + '/participants/' + person.id, 'DELETE');
                        await loadCrmEvent();
                        $('statsTitle').tabIndex = -1;
                        $('statsTitle').focus();
                    });
                });
                row.append(button);
            }
            list.append(row);
        }
    }

    async function loadCrmEvent({ fillForms = false } = {}) {
        currentEvent = await request('/' + eventId);
        const event = currentEvent;
        document.querySelector('h1').textContent = event.title;
        renderDates(event);
        show('organizer', event.organizing);
        show('wishlist', !!event.mine && event.registration_open);
        show('envelope', !!event.mine && event.drawn);
        show('refreshEnvelope', !!event.mine && !event.drawn);
        if (event.mine && fillForms) $('myWishes').value = event.mine.wishes;

        if (event.organizing) {
            renderRoster(event);
            show('settings', !event.drawn);
            show('invitePanel', event.guestRegistration && event.registration_open);
            show('addParticipants', event.registration_open);
            if (event.guestRegistration) $('inviteLink').value = new URL('/santa#join=' + event.invite, location.origin).href;
            if (fillForms) {
                $('settingsTitle').textContent = 'Налаштування гри';
                $('saveEvent').textContent = 'Зберегти зміни';
                $('title').value = event.title;
                $('registrationCloses').value = event.registration_closes;
                $('drawDate').value = event.draw_date;
                $('giftDate').value = event.gift_date;
                $('guestRegistration').checked = event.guestRegistration;
            }
        }
        status(drawStatus(event, !!event.mine));
    }

    async function loadCandidates(q = '') {
        const candidates = await request('/' + eventId + '/candidates?q=' + encodeURIComponent(q));
        const list = $('candidates');
        if (q !== $('search').value) return;
        list.replaceChildren();
        for (const person of candidates) {
            const row = document.createElement('li');
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = 'Додати';
            button.setAttribute('aria-label', 'Додати ' + person.name);
            button.onclick = () => runAction(button, async () => {
                await request('/' + eventId + '/participants', 'POST', { userId: person.id });
                await loadCrmEvent();
                list.replaceChildren();
                $('search').value = '';
                $('search').focus();
                status('Учасника додано.');
            });
            row.append(person.name, button);
            list.append(row);
        }
        if (!candidates.length) status('За цим імʼям нікого не знайдено.');
    }

    async function setupCrm() {
        onSubmit('settingsForm', async fields => {
            const payload = { ...fields, guestRegistration: $('guestRegistration').checked };
            if (eventId) {
                await request('/' + eventId, 'PUT', payload);
                await loadCrmEvent();
                status('Зміни збережено.');
                return;
            }
            const created = await request('', 'POST', payload);
            location.assign('/secret-santa.html?event=' + created.id);
        });
        onSubmit('wishesForm', async fields => {
            await request('/' + eventId + '/wishes', 'PUT', fields);
            status('Побажання збережено.');
        });
        onSubmit('searchForm', fields => loadCandidates(fields.q));
        $('search').addEventListener('input', () => $('candidates').replaceChildren());
        $('rotateInvite').addEventListener('click', event => runAction(event.currentTarget, async () => {
            if (!await confirmModal('Замінити запрошення? Попереднє посилання більше не прийматиме гостей. Видані конверти залишаться доступними.', {
                okText: 'Замінити запрошення', initialFocus: '.confirm-cancel'
            })) return;
            await request('/' + eventId + '/rotate-invite', 'POST', { previousInvite: currentEvent.invite });
            await loadCrmEvent();
            status('Запрошення замінено. Скопіюйте нове посилання для гостей.');
        }));
        if (!eventId) {
            const { events, canOrganize } = await request();
            renderList(events);
            show('settings', canOrganize);
            return;
        }
        await loadCrmEvent({ fillForms: true });
    }

    async function copyLink(input, message) {
        try {
            await navigator.clipboard.writeText(input.value);
            input.hidden = true;
            status(message);
        } catch {
            input.hidden = false;
            input.focus();
            input.select();
            status('Посилання виділено. Скопіюйте його з поля.');
        }
    }

    document.querySelectorAll('[data-copy]').forEach(button => {
        button.addEventListener('click', () => runAction(button, () =>
            copyLink($(button.dataset.copy), 'Запрошення скопійовано.')));
    });
    $('refreshEnvelope').addEventListener('click', event => runAction(event.currentTarget, async () => {
        await (crm ? loadCrmEvent() : loadGuest());
        if (!$('envelope').hidden) $('openEnvelope').focus();
    }));
    $('openEnvelope').addEventListener('click', event => runAction(event.currentTarget, openEnvelope));
    (crm ? setupCrm() : setupGuest()).catch(error => status(error.message, true));
})();
