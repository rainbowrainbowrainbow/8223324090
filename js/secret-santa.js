(() => {
    'use strict';

    const $ = id => document.getElementById(id);
    const crm = document.body.dataset.santa === 'crm';
    const owner = document.body.dataset.santa === 'owner';
    const base = owner ? '/santa/manage' : crm ? '/api/secret-santa' : '/santa';
    const eventId = new URLSearchParams(location.search).get('event');
    const fragment = new URLSearchParams(location.hash.slice(1));
    const invite = fragment.get('join');
    const personalKey = fragment.get('key');
    const formKey = fragment.get('form');
    let guestKey = personalKey || formKey || (history.state?.santaInvite === invite ? history.state.santaReceipt : null);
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
        if (owner) {
            options.headers = { ...options.headers, 'X-Santa-Owner': fragment.get('owner') || '' };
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
            if (button.form?.id === 'settingsForm') {
                const field = $('settingsError');
                field.hidden = false;
                field.textContent = error.message;
                field.tabIndex = -1;
                field.focus();
            } else status(error.message, true);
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
            ['Реєстрація до', date(event.registration_closes) + (event.draw_time ? ', ' + event.draw_time + ' за Києвом' : ' включно')],
            ['Жеребкування', date(event.draw_date) + (event.draw_time ? ', ' + event.draw_time + ' за Києвом' : '')],
            [event.postal ? 'Відправити Новою поштою до' : 'Особистий обмін', date(event.gift_date)]
        ];
        if (!crm && !owner && event.drawn) schedule.splice(0, 2);
        if (event.budget) schedule.push(['Бюджет на подарунок', event.budget.toLocaleString('uk-UA') + ' грн']);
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
        if (event.organizing && event.registration_open && !event.guestRegistration) return 'Анкету закрито організатором. Відкрийте реєстрацію в налаштуваннях гри.';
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
        $('recipientGame').textContent = result.gameTitle || currentEvent?.title || '';
        const details = result.details || [
            ['Побажання до подарунка', result.recipient.wishes],
            ['Інтереси', result.recipient.interests],
            ['Краще оминути', result.recipient.avoid_gifts],
            ['День обміну', date(result.giftDate)]
        ];
        $('recipientWishes').replaceChildren();
        for (const [label, value] of details) {
            if (!value) continue;
            const term = document.createElement('dt');
            const description = document.createElement('dd');
            term.textContent = label;
            description.textContent = value;
            $('recipientWishes').append(term, description);
        }
        show('openEnvelope', false);
        show('recipient');
        $('recipientName').focus();
    }

    async function loadGuest() {
        if (!invite) {
            status('Створіть свою гру або відкрийте запрошення від організатора.');
            return;
        }
        let event = await request('/state', 'POST', { invite, key: guestKey });
        if (!guestKey) {
            let saved;
            try { saved = localStorage.getItem('santa:form:' + event.eventRef); } catch {}
            if (saved && /^[a-f0-9]{64}$/.test(saved)) {
                const previous = await request('/state', 'POST', { invite, key: saved });
                if (previous.profile) { guestKey = saved; event = previous; }
            }
        }
        if (formKey && !event.profile) throw new Error('Анкета за цим посиланням ще недоступна. Завершіть реєстрацію або відкрийте бота з чинного запрошення.');
        const group = $('participantGroup');
        show('guestGroup', !!event.groups?.length);
        group.disabled = !event.groups?.length;
        group.replaceChildren(new Option('Без групи', ''), ...(event.groups || []).map(name => new Option(name, name)));
        show('postalFields', !!event.postal);
        $('postalFields').disabled = !event.postal;
        if (event.profile && !personalKey) {
            try { localStorage.setItem('santa:form:' + event.eventRef, guestKey); } catch {}
        }
        document.querySelector('h1').textContent = event.title;
        renderDates(event);
        currentEvent = event;
        let hasSession = false;
        try { hasSession = !!(localStorage.getItem('pzp_token') || localStorage.getItem('pzp_access_token')); } catch {}
        show('staffOption', !event.registered && event.staffSignup && hasSession);
        show('editProfile', event.editable);
        show('telegramBinding', !!event.bot);
        show('contactInstead', !event.linked);
        if (event.bot) {
            $('telegramStart').href = 'https://t.me/' + event.bot + '?start=santa_' + event.botInvite;
            $('telegramRetry').href = $('telegramStart').href;
            $('contactHelp').textContent = 'Для доставки через бота достатньо коду. Або залиште @нік чи електронну пошту для організатора.';
        }
        show('registration', event.registration_open && !event.registered);
        const hasEnvelope = event.registered && !!personalKey;
        show('guestLinkPanel', event.registered && !hasEnvelope);
        $('deliveryNotice').textContent = event.linked ? 'Після жеребкування бот надішле особистий конверт у ваш приватний чат Telegram.' : 'Після жеребкування (' + date(event.draw_date) +
            ') адміністратор акції надішле вам особистий конверт за вказаним контактом.';
        show('profilePreview', !!event.profile);
        if (event.profile) {
            const p = event.profile;
            const preview = $('giftPreview');
            preview.replaceChildren();
            for (const [label,value] of [['Ім’я', p.name], ['Інтереси', p.interests], ['Побажання', p.wishes], ['Що оминути', p.avoid],
                ['Доставка Новою поштою', p.shipping && [p.shipping.name, p.shipping.phone, p.shipping.point].join(' · ')]]) {
                if (!value) continue;
                const dt = document.createElement('dt');
                const dd = document.createElement('dd');
                dt.textContent = label; dd.textContent = value;
                preview.append(dt,dd);
            }
            $('deliveryMethod').textContent = event.linked ? 'Приватний чат із Telegram-ботом' + (p.contact ? '. Запасний контакт: ' + p.contact : '') : p.contact || 'Контакт не вказано';
            $('deliveryNotice').textContent = event.drawn ? 'Жеребкування завершено.' : 'Жеребкування — ' + date(event.draw_date) + (event.draw_time ? ', ' + event.draw_time + ' за Києвом.' : '.');
        }
        show('envelope', hasEnvelope && event.drawn);
        show('refreshEnvelope', hasEnvelope && !event.drawn);
        status(event.registered && !hasEnvelope ? '' : event.drawn && !event.registered
            ? 'Жеребкування завершено. Реєстрацію закрито.' : drawStatus(event, event.registered));
    }

    async function setupGuest() {
        let cityRef = '';
        let generation = 0;
        let timer;
        let page = 0;
        function invalidate() {
            clearTimeout(timer);
            show('retryPickup', false);
            return ++generation;
        }
        function choosePoint(ref, address) {
            invalidate();
            $('shippingRef').value = ref;
            $('chosenPoint').textContent = address;
            $('shippingCity').setCustomValidity('');
            show('pickupSearch', false);
            show('pickupSelection');
        }
        function addChoice(list, text, action) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'secondary';
            button.textContent = text;
            button.addEventListener('click', action);
            list.append(button);
        }
        async function searchCities() {
            const token = invalidate();
            const city = $('shippingCity').value.trim();
            cityRef = '';
            $('cityChoices').replaceChildren();
            show('pointSearch', false);
            $('shippingCity').setCustomValidity('Оберіть населений пункт і пункт отримання зі списку.');
            $('cityStatus').textContent = city.length < 2 ? 'Введіть щонайменше дві літери.' : 'Шукаємо населений пункт…';
            if (city.length < 2) return;
            timer = setTimeout(async () => {
                try {
                    const { cities } = await request('/pickup', 'POST', { invite, key: guestKey, city, searchCities: true });
                    if (token !== generation) return;
                    $('cityStatus').textContent = cities.length ? 'Оберіть за назвою та областю.' : 'Збігів немає. Уточніть назву.';
                    for (const item of cities) addChoice($('cityChoices'), item.name, () => {
                        cityRef = item.ref;
                        $('shippingCity').value = item.name;
                        $('cityChoices').replaceChildren();
                        $('cityStatus').textContent = '';
                        $('pickupQuery').value = '';
                        show('pointSearch');
                        $('pickupQuery').focus();
                        searchPoints();
                    });
                } catch {
                    if (token !== generation) return;
                    $('cityStatus').textContent = 'Не вдалося завантажити міста.';
                    show('retryPickup');
                }
            }, 300);
        }
        async function searchPoints(more = false) {
            if (!cityRef) return;
            const token = invalidate();
            if (!more) {
                page = 0;
                $('pointChoices').replaceChildren();
            }
            show('morePoints', false);
            $('pointStatus').textContent = 'Шукаємо пункти…';
            timer = setTimeout(async () => {
                try {
                    const query = $('pickupQuery').value.trim();
                    const { points, hasMore } = await request('/pickup', 'POST', {
                        invite, key: guestKey, cityRef, query, locker: $('lockerOnly').checked, page: page + 1
                    });
                    if (token !== generation) return;
                    page++;
                    for (const point of points) addChoice($('pointChoices'), point.point, () => {
                        choosePoint(point.ref, point.point);
                        $('changePoint').focus();
                    });
                    $('pointStatus').textContent = points.length ? 'Торкніться потрібної адреси.' : 'Збігів на цій сторінці немає.';
                    show('morePoints', hasMore);
                } catch {
                    if (token !== generation) return;
                    $('pointStatus').textContent = 'Довідник не відповів. Повторіть пошук.';
                    show('retryPickup');
                }
            }, 250);
        }
        $('shippingCity').addEventListener('input', searchCities);
        $('pickupQuery').addEventListener('input', () => searchPoints());
        $('lockerOnly').addEventListener('change', () => searchPoints());
        $('morePoints').addEventListener('click', () => searchPoints(true));
        $('retryPickup').addEventListener('click', () => cityRef ? searchPoints() : searchCities());
        $('changePoint').addEventListener('click', () => {
            $('shippingRef').value = '';
            show('pickupSelection', false);
            show('pickupSearch');
            $('shippingCity').setCustomValidity('Оберіть пункт отримання зі списку.');
            if (cityRef) { $('pickupQuery').focus(); searchPoints(); }
            else $('shippingCity').focus();
        });
        window.addEventListener('hashchange', () => location.reload());
        let manualChoice = false;
        function deliveryMode() {
            const staff = $('staffSignup').checked;
            show('guestDelivery', !staff);
            const manual = !staff && !currentEvent?.linked && (manualChoice || !currentEvent?.bot);
            show('manualContact', manual);
            $('contact').required = manual;
            $('contact').disabled = !manual;
            show('telegramBinding', !!currentEvent?.bot && !manual);
            show('useBot', manual && !!currentEvent?.bot);
            $('telegramCode').disabled = staff || manual || !currentEvent?.bot;
            $('telegramCode').required = !$('telegramCode').disabled && !currentEvent?.linked;
        }
        $('useBot').addEventListener('click', () => {
            manualChoice = false;
            deliveryMode();
            $('telegramStart').focus();
        });
        $('contactInstead').addEventListener('click', () => {
            manualChoice = true;
            $('telegramCode').value = '';
            deliveryMode();
            $('contact').focus();
        });
        $('staffSignup').addEventListener('change', deliveryMode);
        $('telegramCode').addEventListener('input', deliveryMode);
        $('editProfile').addEventListener('click', () => {
            const form = $('joinForm');
            for (const [name, value] of Object.entries(currentEvent.profile)) {
                if (form.elements[name]) form.elements[name].value = value || '';
            }
            const shipping = currentEvent.profile.shipping;
            $('participantGroup').value = currentEvent.profile.group || '';
            if (shipping) {
                $('shippingName').value = shipping.name;
                $('shippingPhone').value = shipping.phone;
                choosePoint(shipping.ref, shipping.point);
            }
            $('telegramCode').value = '';
            manualChoice = !!currentEvent.profile.contact && !currentEvent.linked;
            form.querySelector('button[type=submit]').textContent = 'Зберегти анкету';
            show('guestLinkPanel', false);
            show('registration');
            deliveryMode();
            $('fullName').focus();
        });
        onSubmit('joinForm', async fields => {
            if ($('staffSignup').checked) {
                for (const src of ['/js/config.js', '/js/api.js']) {
                    if (!document.querySelector('script[data-staff-src="' + src + '"]')) {
                        await new Promise((resolve, reject) => {
                            const script = document.createElement('script');
                            script.dataset.staffSrc = src;
                            script.src = src;
                            script.onload = resolve;
                            script.onerror = () => { script.remove(); reject(new Error('Не вдалося завантажити вхід CRM. Спробуйте ще раз.')); };
                            document.head.append(script);
                        });
                    }
                }
                const response = await apiFetchWithAuthRetry('/api/secret-santa/self-join', {
                    method: 'POST', headers: getAuthHeaders(true), body: JSON.stringify({ ...fields, invite })
                });
                if (!response) throw new Error('Увійдіть у CRM і відкрийте запрошення повторно.');
                const result = await response.json();
                if (!response.ok) throw new Error(result.error || 'Не вдалося долучитися до гри.');
                location.assign('/secret-santa.html?event=' + result.id);
                return;
            }
            if (!guestKey) {
                try { guestKey = localStorage.getItem('santa:form:' + currentEvent.eventRef); } catch {}
            }
            if (!guestKey) {
                guestKey = Array.from(crypto.getRandomValues(new Uint8Array(32)),
                    byte => byte.toString(16).padStart(2, '0')).join('');
                try { localStorage.setItem('santa:form:' + currentEvent.eventRef, guestKey); } catch {}
                history.replaceState({ ...history.state, santaInvite: invite, santaReceipt: guestKey }, '');
            }
            if (!fields.contact) delete fields.contact;
            if (fields.telegramCode && currentEvent?.profile) {
                fields.replacementFormKey = Array.from(crypto.getRandomValues(new Uint8Array(32)),
                    byte => byte.toString(16).padStart(2, '0')).join('');
            }
            const saved = await request(currentEvent?.profile ? '/profile' : '/join', 'POST', { ...fields, invite, key: guestKey });
            if (saved.replacedForm) {
                guestKey = fields.replacementFormKey;
                history.replaceState({ ...history.state, santaInvite: invite, santaReceipt: guestKey }, '',
                    '/santa#' + new URLSearchParams({ join: invite, form: guestKey }));
            }
            await loadGuest();
            $('guestLinkTitle').focus();
        });
        await loadGuest();
        if (currentEvent?.postal) $('shippingCity').setCustomValidity('Оберіть пункт отримання зі списку.');
        deliveryMode();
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

    let groupFilter = null;

    function renderGroups(event, roster) {
        const groups = event.groups || [];
        show('groupsWidget', groups.length > 0);
        const list = $('groupFilters');
        const keys = [null, ...groups, ''];
        if (!keys.includes(groupFilter) || !groups.length) groupFilter = null;
        const groupOf = person => groups.includes(person.group_name) ? person.group_name : '';
        list.replaceChildren();
        for (const key of keys) {
            const people = key === null ? roster : roster.filter(person => groupOf(person) === key);
            const button = document.createElement('button');
            const title = document.createElement('strong');
            const counts = document.createElement('span');
            button.type = 'button';
            button.className = 'secondary';
            button.setAttribute('aria-pressed', String(key === groupFilter));
            title.textContent = key === null ? 'Усі учасники' : key || 'Без групи';
            counts.textContent = 'Долучилися: ' + people.length;
            if (event.drawn) counts.textContent += ' · Відкрили: ' + people.filter(person => person.opened).length;
            button.append(title, counts);
            button.addEventListener('click', () => {
                groupFilter = key;
                renderRoster(event);
                $('groupFilters').children[keys.indexOf(key)].focus();
            });
            list.append(button);
        }
        return groupFilter === null ? roster : roster.filter(person => groupOf(person) === groupFilter);
    }

    function renderRoster(event) {
        const roster = event.roster;
        show('dispatchHelp', event.drawn && roster.some(person => !person.crm_user));
        const internal = roster.filter(person => person.crm_user).length;
        $('total').textContent = roster.length;
        if (crm) {
            $('internal').textContent = internal;
            $('external').textContent = roster.length - internal;
        }
        $('opened').textContent = roster.filter(person => person.opened).length;
        const list = $('roster');
        list.replaceChildren();
        const visible = renderGroups(event, roster);
        show('rosterEmpty', groupFilter !== null && !visible.length);
        for (const person of visible) {
            const row = document.createElement('li');
            const label = document.createElement('span');
            label.textContent = person.full_name + (owner ? '' : person.crm_user ? ' · CRM' : ' · Гість');
            row.append(label);
            if (!person.crm_user) {
                const contact = document.createElement('small');
                contact.className = 'guest-contact';
                contact.textContent = ({
                    sent: 'Telegram · конверт надіслано',
                    failed: 'Бот не може написати учаснику. Передайте конверт особисто.',
                    pending: event.drawn ? 'Telegram · очікує надсилання' : 'Telegram підключено'
                })[person.telegram_status] || '';
                if ((event.drawn && person.telegram_status !== 'failed') || person.handed_over || person.opened) contact.textContent = '';
                contact.textContent = [contact.textContent, person.delivery_contact].filter(Boolean).join(' · ') || (person.telegram_status ? 'Telegram' : 'Контакт не вказано');
                label.append(contact);
            }
            if (event.drawn) {
                const state = document.createElement('strong');
                state.className = 'delivery-state';
                state.textContent = person.opened ? 'Відкрито' : person.handed_over ? 'Передано вручну'
                    : person.telegram_status === 'sent' ? 'Надіслано ботом' : person.telegram_status === 'pending' ? 'Очікує надсилання' : 'Конверт готовий';
                label.append(state);
                if (!person.crm_user && !person.opened && !person.handed_over && (!person.telegram_status || person.telegram_status === 'failed')) {
                    const mark = document.createElement('button');
                    mark.type = 'button'; mark.className = 'secondary';
                    mark.textContent = 'Позначити як переданий';
                    mark.addEventListener('click', () => runAction(mark, async () => {
                        await request('/' + eventId + '/participants/' + person.id + '/handed-over', 'POST');
                        await loadCrmEvent();
                    }));
                    row.append(mark);
                }
            }
            if (person.telegram_status === 'failed' && !person.handed_over && !person.opened) {
                const retry = document.createElement('button');
                retry.type = 'button';
                retry.textContent = 'Надіслати повторно';
                retry.addEventListener('click', () => runAction(retry, async () => {
                    await request('/' + eventId + '/participants/' + person.id + '/retry', 'POST');
                    await loadCrmEvent();
                }));
                row.append(retry);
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
                        fallback.value = new URL(guestUrl(event.invite, result.key), event.publicOrigin || location.origin).href;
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
            if (event.guestRegistration) $('inviteLink').value = new URL('/santa#join=' + event.invite, event.publicOrigin || location.origin).href;
            window.SantaInvitation.render(event, $('inviteLink').value);
            show('openRegistration', !event.drawn && !event.guestRegistration && event.registration_open);
            if (fillForms) {
                $('settingsTitle').textContent = 'Налаштування гри';
                $('saveEvent').textContent = 'Зберегти зміни';
                $('postal').value = event.postal ? 'post' : 'personal';
                $('postal').disabled = true;
                $('budget').value = event.budget ?? '';
                $('groupNames').value = (event.groups || []).join('\n');
                $('title').value = event.title;
                $('registrationCloses').value = event.registration_closes;
                $('drawDate').value = event.draw_date;
                $('giftDate').value = event.gift_date;
                $('drawTime').value = event.draw_time || '';
                syncDates();
                $('guestRegistration').checked = event.guestRegistration;
            }
        }
        status(drawStatus(event, !!event.mine));
    }

    function syncDates() {
        const closes = $('registrationCloses').value;
        const draw = $('drawDate').value;
        $('drawDate').min = closes;
        $('giftDate').min = draw || closes;
        const same = Boolean(closes && draw === closes);
        show('sameDayTime', same);
        $('drawTime').required = same;
        $('drawTime').disabled = !same;
        $('settingsError').hidden = true;
    }

    async function setupCrm() {
        if (crm && typeof getStoredAuthToken === 'function' && !getStoredAuthToken()) {
            location.replace('/santa/create');
            return;
        }
        function enableMenu() {
            if (!crm || typeof Sidebar === 'undefined') return;
            $('mainApp').classList.remove('hidden');
            for (const selector of ['#sidebarNav', 'header.header', 'main > nav']) document.querySelector(selector).hidden = false;
            Sidebar.init('#sidebarLinks');
            Sidebar.markShellReady();
        }
        if (navigator.share) {
            show('shareInvite');
            $('shareInvite').addEventListener('click', event => runAction(event.currentTarget, async () => {
                try {
                    await navigator.share({ title: currentEvent.title, text: 'Запрошення до гри «Таємний Санта»', url: $('inviteLink').value });
                } catch (error) { if (error.name !== 'AbortError') throw error; }
            }));
        }
        $('openRegistration').addEventListener('click', () => {
            $('settings').open = true;
            $('guestRegistration').checked = true;
            $('saveEvent').focus();
            status('Натисніть «Зберегти зміни», щоб відкрити анкету.');
        });
        $('settingsForm').addEventListener('input', syncDates);
        onSubmit('settingsForm', async fields => {
            const payload = { ...fields, postal: $('postal').value === 'post', guestRegistration: $('guestRegistration').checked };
            if (eventId) {
                await request('/' + eventId, 'PUT', payload);
                await loadCrmEvent();
                status('Зміни збережено.');
                return;
            }
            if (owner && !fragment.get('owner')) {
                const privateKey = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
                fragment.set('owner', privateKey);
                history.replaceState(null, '', location.pathname + '#' + fragment);
            }
            const created = await request('', 'POST', payload);
            location.assign(owner ? '/santa/create?event=' + created.id + '#owner=' + fragment.get('owner') : '/secret-santa.html?event=' + created.id);
        });
        onSubmit('wishesForm', async fields => {
            await request('/' + eventId + '/wishes', 'PUT', fields);
            status('Побажання збережено.');
        });
        $('rotateInvite').addEventListener('click', event => runAction(event.currentTarget, async () => {
            if (!await confirmModal('Замінити запрошення? Попереднє посилання більше не прийматиме гостей. Видані конверти залишаться доступними.', {
                okText: 'Замінити запрошення', initialFocus: '.confirm-cancel'
            })) return;
            await request('/' + eventId + '/rotate-invite', 'POST', { previousInvite: currentEvent.invite });
            await loadCrmEvent();
            $('inviteState').textContent = 'Попереднє запрошення більше не діє. Нове посилання готове.';
            if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
                $('inviteLink').animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 550 });
            }
            status('');
        }));
        if (owner && !eventId) {
            show('settings');
            $('settings').open = true;
            status('Створіть гру. Потім ви отримаєте приватне посилання для керування та окреме запрошення для учасників.');
            return;
        }
        if (!eventId) {
            const { events, canOrganize } = await request();
            enableMenu();
            renderList(events);
            show('settings', canOrganize);
            return;
        }
        try {
            await loadCrmEvent({ fillForms: true });
        } catch (error) {
            if (!owner || !history.state?.nextOwner) throw error;
            fragment.set('owner', history.state.nextOwner);
            await loadCrmEvent({ fillForms: true });
            history.replaceState(null, '', '#' + fragment);
        }
        enableMenu();
        if (owner) {
            $('rotateOwner').addEventListener('click', event => runAction(event.currentTarget, async () => {
                if (!await confirmModal('Замінити приватне посилання? Попереднє втратить доступ до керування. Запрошення та конверти залишаться чинними.',
                    { okText: 'Замінити посилання', initialFocus: '.confirm-cancel' })) return;
                const nextKey = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
                history.replaceState({ nextOwner: nextKey }, '');
                try { await request('/' + eventId + '/rotate-owner', 'POST', { nextKey }); }
                catch { location.reload(); return; }
                fragment.set('owner', nextKey);
                history.replaceState(null, '', '#' + fragment);
                $('ownerLink').value = location.href;
                await copyLink($('ownerLink'), 'Нове посилання на керування скопійовано. Збережіть його.');
            }));
            $('ownerLink').value = location.href;
            show('ownerPanel');
        }
    }

    async function copyLink(input, message) {
        try {
            await navigator.clipboard.writeText(input.value);
            input.hidden = input.id !== 'inviteLink';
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
            copyLink($(button.dataset.copy), button.dataset.copy === 'ownerLink' ? 'Приватне посилання скопійовано.' : 'Запрошення скопійовано.')));
    });
    const help = {
        registrationCloses: 'Анкета відкрита до кінця цього дня. Для жеребкування того самого дня реєстрація завершиться у вибраний час.',
        giftDate: 'Для особистого обміну це день вручення, для Нової пошти — останній день відправлення.',
        inviteLink: 'Це спільне посилання на анкету. Воно відкриває лише реєстрацію учасника.',
        shippingPhone: 'Телефон потрібен вашому Санті для оформлення відправлення.'
    };
    for (const [id, message] of Object.entries(help)) {
        const field = $(id);
        if (!field) continue;
        const anchor = id === 'inviteLink' ? $('inviteTitle') : field.labels?.[0] || field;
        const box = document.createElement('span');
        box.className = 'santa-help';
        const button = document.createElement('button');
        button.type = 'button';
        const icon = document.createElement('span');
        icon.className = 'santa-help-icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.textContent = 'i';
        button.append(icon);
        button.setAttribute('aria-label', 'Підказка: ' + (anchor.textContent.trim() || field.getAttribute('aria-label') || message));
        const note = document.createElement('span');
        note.className = 'santa-help-text';
        note.id = id + 'Hint';
        note.textContent = message;
        button.setAttribute('aria-describedby', note.id);
        button.setAttribute('aria-controls', note.id);
        function visible(open) {
            note.hidden = !open;
            if (open) {
                const rect = button.getBoundingClientRect();
                note.style.left = Math.max(8, Math.min(rect.left, document.documentElement.clientWidth - note.offsetWidth - 8)) + 'px';
                note.style.top = (rect.bottom + note.offsetHeight < innerHeight ? rect.bottom : Math.max(8, rect.top - note.offsetHeight)) + 'px';
            }
            button.setAttribute('aria-expanded', String(open));
        }
        visible(false);
        box.append(button, note);
        if (anchor.matches('label, h2')) {
            const row = document.createElement('div');
            row.className = 'santa-help-row';
            anchor.before(row);
            row.append(anchor, box);
        } else anchor.after(box);
        box.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') visible(true); });
        box.addEventListener('pointerleave', () => { if (!box.contains(document.activeElement)) visible(false); });
        button.addEventListener('focus', () => visible(true));
        button.addEventListener('click', () => visible(true));
        button.addEventListener('blur', () => visible(false));
        document.addEventListener('pointerdown', e => { if (!note.hidden && !box.contains(e.target)) visible(false); });
        window.addEventListener('scroll', () => { if (!note.hidden) visible(false); }, { passive: true });
        document.addEventListener('keydown', e => { if (e.key === 'Escape' && !note.hidden) visible(false); });
    }
    $('refreshEnvelope').addEventListener('click', event => runAction(event.currentTarget, async () => {
        await (crm || owner ? loadCrmEvent() : loadGuest());
        if (!$('envelope').hidden) $('openEnvelope').focus();
    }));
    $('openEnvelope').addEventListener('click', event => runAction(event.currentTarget, openEnvelope));
    (crm || owner ? setupCrm() : setupGuest()).catch(error => {
        if (crm) {
            $('mainApp').classList.remove('hidden');
            document.body.classList.add('shell-ready');
        }
        status(error.message, true);
    });
})();
