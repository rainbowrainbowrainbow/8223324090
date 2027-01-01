/*
 * AgencyVisits - where a mobile party agency goes: the address in the booking form, the road on the timeline of a
 * manager, the own route of a host in «Мій день», travel zones in the settings. Does nothing in a venue.
 * The server decides who sees an address and whether the road fits: routes/visits.js, docs/specs/agency-mode.md
 */
(function (root, factory) {
    'use strict';
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.AgencyVisits = api;
}(typeof self !== 'undefined' ? self : globalThis, function (root) {
    'use strict';

    const PLACE = Object.freeze({ id: 'room-offsite', label: 'У клієнта' });
    const KINDS = { home: 'Дім', school: 'Садок або школа', cafe: 'Кафе', outdoor: 'Надворі', other: 'Інше місце' };
    const DEFAULTS = { placeKind: 'home', roadMinutes: 0, setupMinutes: 30, packMinutes: 20 };
    const FIELDS = {
        placeKind: 'visitPlaceKind', address: 'visitAddress', accessNote: 'visitAccessNote', contactName: 'visitContactName',
        contactPhone: 'visitContactPhone', zoneName: 'visitZone', roadMinutes: 'visitRoad', setupMinutes: 'visitSetup',
        packMinutes: 'visitPack', travelFee: 'visitFee'
    };
    const MINUTES = ['roadMinutes', 'setupMinutes', 'packMinutes'];

    const $ = id => document.getElementById(id);
    const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
    const clock = minutes => {
        const day = ((minutes % 1440) + 1440) % 1440;
        return `${String(Math.floor(day / 60)).padStart(2, '0')}:${String(day % 60).padStart(2, '0')}`;
    };
    const seesFee = () => typeof canAccess === 'function' && canAccess('view_revenue') === true;

    /** The mode covers the company of the copy, not another business registered in it. */
    function active() {
        if (root.CrmOperatingProfile?.kind !== 'agency') return false;
        const business = root.TimelineBusinessContext?.current?.()?.key || root.CrmBusinessContext?.current?.();
        return !business || business === 'event_genix';
    }

    async function request(path, options = {}) {
        const response = await fetch(`/api/visits${path}`, { ...options, headers: getAuthHeaders(Boolean(options.body)), cache: 'no-store' });
        const data = await response.json().catch(() => null);
        if (!response.ok || !data) throw Object.assign(new Error(data?.error || 'Не вдалося завантажити. Спробуйте ще раз.'), { status: response.status });
        return data;
    }

    // ---- Booking form ----

    let touched = false;
    let failed = false;
    let zones = [];
    let opened = 0;

    /** The only place of an agency. The select stays for the code of the form and is not shown. */
    function keepPlace(select = $('roomSelect')) {
        if (!select) return;
        const option = document.createElement('option');
        option.value = PLACE.label;
        option.textContent = PLACE.label;
        Object.assign(option.dataset, { resourceId: PLACE.id, resourceType: 'room', roomLabel: PLACE.label });
        select.replaceChildren(option);
        select.value = PLACE.label;
    }

    function fieldHtml(key, label, control, hint = '') {
        return `<div class="form-section"><label for="${FIELDS[key]}">${label}</label>${control}${hint ? `<small class="form-hint" id="${FIELDS[key]}Hint">${hint}</small>` : ''}</div>`;
    }
    const inputHtml = (key, attributes) => `<input id="${FIELDS[key]}" autocomplete="off" ${attributes}>`;
    const minutesHtml = key => inputHtml(key, 'type="number" inputmode="numeric" min="0" max="600" step="5"');

    function buildForm() {
        const room = $('roomSelect')?.closest('.form-section');
        if (!room || $('bookingVisitFields')) return;
        room.hidden = true;
        room.closest('.booking-room-first-section')?.classList.add('agency-visit-section');
        room.insertAdjacentHTML('afterend', `<fieldset id="bookingVisitFields" class="agency-visit">
            <legend>Де свято</legend>
            <p class="agency-visit-status" id="visitStatus" role="status" hidden></p>
            ${fieldHtml('address', 'Адреса <span class="required-mark">*</span>', inputHtml('address', 'type="text" maxlength="300" placeholder="Вулиця, будинок, квартира" aria-describedby="visitAddressHint"'),
        'Без адреси можна зберегти лише попереднє бронювання.')}
            <div class="agency-visit-row">
                ${fieldHtml('placeKind', 'Місце', `<select id="${FIELDS.placeKind}">${Object.entries(KINDS).map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}</select>`)}
                ${fieldHtml('accessNote', 'Що знати на місці', inputHtml('accessNote', 'type="text" maxlength="500" placeholder="Під’їзд, поверх, код, парковка"'))}
            </div>
            <div class="agency-visit-row">
                ${fieldHtml('contactName', 'Хто зустрічає', inputHtml('contactName', 'type="text" maxlength="100"'))}
                ${fieldHtml('contactPhone', 'Телефон на місці', inputHtml('contactPhone', 'type="tel" inputmode="tel" maxlength="40" placeholder="+380..."'))}
            </div>
            <div class="agency-visit-note"><small class="form-hint">Ведучий побачить адресу і цей контакт. Телефон клієнта він не бачить.</small>
                <button type="button" class="booking-mini-action" id="visitCopyClient">Взяти з клієнта</button></div>
            <div class="agency-visit-row agency-visit-row--numbers">
                ${fieldHtml('zoneName', 'Зона', `<select id="${FIELDS.zoneName}"></select>`)}
                ${fieldHtml('roadMinutes', 'Дорога, хв', minutesHtml('roadMinutes'))}
                ${fieldHtml('setupMinutes', 'Підготовка, хв', minutesHtml('setupMinutes'))}
                ${fieldHtml('packMinutes', 'Збирання, хв', minutesHtml('packMinutes'))}
            </div>
            ${seesFee() ? fieldHtml('travelFee', 'Плата за виїзд, ₴', inputHtml('travelFee', 'type="number" inputmode="numeric" min="0" step="1" aria-describedby="visitFeeHint"'), 'Додається до суми свята один раз. Знижки на неї не діють.') : ''}
            <p class="agency-visit-plan" id="visitPlan" role="status"></p>
        </fieldset>`);
        const box = $('bookingVisitFields');
        box.addEventListener('input', event => {
            touched = true;
            if (event.target.id === FIELDS.address) event.target.setAttribute('aria-invalid', 'false');
            if (event.target.id === FIELDS.zoneName) fillZone(event.target.value);
        });
        $('visitCopyClient').addEventListener('click', copyClient);
        const form = $('bookingForm');
        ['input', 'change'].forEach(type => form?.addEventListener(type, () => { renderPlan(); if (typeof updateBookingSubmitState === 'function') updateBookingSubmitState(); }));
    }

    function renderZones(selected = '') {
        const names = zones.map(zone => zone.name);
        if (selected && !names.includes(selected)) names.push(selected);
        $(FIELDS.zoneName).innerHTML = `<option value="">Без зони</option>${names.map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}`;
        $(FIELDS.zoneName).value = selected;
    }

    function fillZone(name) {
        const zone = zones.find(item => item.name === name);
        if (!zone) return;
        $(FIELDS.roadMinutes).value = zone.minutes;
        if ($(FIELDS.travelFee)) $(FIELDS.travelFee).value = zone.fee ?? '';
    }

    function copyClient() {
        const name = $('customerName')?.value.trim();
        const phone = $('customerPhone')?.value.trim();
        if (!name && !phone) {
            showNotification('Спочатку виберіть клієнта.', 'warning');
            return;
        }
        $(FIELDS.contactName).value = name || '';
        $(FIELDS.contactPhone).value = phone || '';
        $(FIELDS.contactPhone).dispatchEvent(new Event('input', { bubbles: true }));
    }

    function status(message) {
        $('visitStatus').textContent = message;
        $('visitStatus').hidden = !message;
    }

    function fill(visit) {
        const values = { ...DEFAULTS, ...visit };
        for (const [key, id] of Object.entries(FIELDS)) {
            if ($(id) && key !== 'zoneName') $(id).value = values[key] ?? '';
        }
        $(FIELDS.address).setAttribute('aria-invalid', 'false');
        renderZones(values.zoneName || '');
        renderPlan();
    }

    function renderPlan() {
        if ($(FIELDS.travelFee) && typeof renderBookingPackageSummary === 'function') renderBookingPackageSummary();
        const [hours, minutes] = String($('bookingTime')?.value || '').split(':').map(Number);
        const start = hours * 60 + minutes;
        const [road, setup] = ['roadMinutes', 'setupMinutes'].map(key => Number($(FIELDS[key]).value) || 0);
        const ready = Number.isFinite(start) && $(FIELDS.address).value.trim();
        $('visitPlan').textContent = ready ? `Виїзд о ${clock(start - setup - road)}, бути на місці о ${clock(start - setup)}.` : '';
    }

    /** A new form. The zones come later and never erase what is already typed. */
    function open() {
        if (!active()) return;
        buildForm();
        keepPlace();
        touched = false;
        failed = false;
        opened += 1;
        const turn = opened;
        status('');
        fill(null);
        request('/zones').then(data => {
            if (turn !== opened) return;
            zones = data.zones;
            renderZones($(FIELDS.zoneName).value);
        }).catch(() => { if (turn === opened) status('Зони не завантажились. Дорогу можна вписати вручну.'); });
    }

    /** The address of a saved booking. `copy`: for a new booking made from it. */
    async function load(bookingId, { copy = false } = {}) {
        if (!active()) return;
        const turn = opened;
        try {
            const { visit } = await request(`/booking/${encodeURIComponent(bookingId)}`);
            if (turn !== opened || touched) return;
            fill(visit);
            touched = copy && Boolean(visit);
        } catch (error) {
            if (turn !== opened) return;
            failed = !copy;
            status(copy ? 'Адресу не вдалося скопіювати. Впишіть її.' : 'Адреса не завантажилась. Якщо нічого тут не міняти, вона лишиться як була.');
        }
    }

    /** What the form sends. Nothing was changed: nothing is sent and the saved address stays. */
    function value() {
        if (!active() || !touched || !$('bookingVisitFields')) return null;
        const visit = {};
        for (const [key, id] of Object.entries(FIELDS)) {
            if (!$(id)) continue;
            visit[key] = MINUTES.includes(key) ? Number($(id).value || 0) : $(id).value.trim();
        }
        return visit;
    }

    /** The fee that the server adds to the sum of this party. 0 for a person who does not see sums. */
    function fee() {
        const field = active() && $(FIELDS.travelFee);
        return field ? Math.max(0, Number(field.value) || 0) : 0;
    }

    /** A confirmed party has an address. `joined`: the booking goes into a party that has one already. */
    function missingAddress({ joined }) {
        return active() && Boolean($('bookingVisitFields')) && !document.querySelector('input[name="bookingStatus"][value="preliminary"]')?.checked && !joined && !(failed && !touched)
            && !$(FIELDS.address).value.trim();
    }

    // ---- A stop, the same for a manager and a host ----

    const mapUrl = address => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;

    function stopHtml(stop) {
        const visit = stop.visit;
        const programs = stop.programs.map(item => `<li><b>${esc(item.time)}</b> ${esc(item.title)}, ${item.duration} хв${item.kidsCount ? `, дітей: ${item.kidsCount}` : ''}${
            item.status === 'preliminary' ? ' <span class="agency-tag">попереднє</span>' : ''}</li>`).join('');
        if (!visit?.address) return `<ul class="agency-programs">${programs}</ul><p class="agency-warn">Адреси ще немає.</p>`;
        const phone = visit.contactPhone ? `<a class="agency-phone" href="tel:${esc(visit.contactPhone.replace(/[^+\d]/g, ''))}">${esc(visit.contactPhone)}</a>` : '';
        const contact = [esc(visit.contactName), phone].filter(Boolean).join(', ');
        return `<p class="agency-address"><b>${esc(visit.address)}</b><br><small>${esc([KINDS[visit.placeKind], visit.accessNote].filter(Boolean).join('. '))}</small></p>
            <ul class="agency-programs">${programs}</ul>
            <p class="agency-times">Бути на місці о <b>${clock(stop.arriveAt)}</b>, вільні о <b>${clock(stop.readyAt)}</b></p>
            ${contact ? `<p>Зустрічає: ${contact}</p>` : ''}
            ${visit.travelFee ? `<p><small>Плата за виїзд ${visit.travelFee.toLocaleString('uk-UA')} ₴, входить у суму свята.</small></p>` : ''}
            <a class="agency-map" href="${esc(mapUrl(visit.address))}" target="_blank" rel="noopener">Відкрити на карті</a>`;
    }

    // ---- The card of a booking: one line with the address, AGENCY-CARD-ADDRESS-1 ----

    /** The address for the reader: of any party for who sees customer contacts, only of the own one for a host. */
    async function cardAddress(id, date) {
        if (!ownOnly) {
            try {
                return (await request(`/booking/${encodeURIComponent(id)}`)).visit?.address;
            } catch (error) {
                if (error.status !== 403) throw error;
            }
        }
        const { stops } = await request(`/mine?date=${encodeURIComponent(date)}`);
        return stops.find(stop => stop.programs.some(item => [item.id, item.rootId].includes(id)))?.visit?.address;
    }

    /** The place of the line. It stays hidden without an address or when it did not load: the card works as before. */
    function addressHtml(booking) {
        if (!active() || !booking?.id) return '';
        const id = String(booking.id);
        setTimeout(async () => {
            const row = [...document.querySelectorAll('[data-visit-address]')].find(item => item.dataset.visitAddress === id);
            const address = row && await cardAddress(id, booking.date).catch(() => null);
            if (!address) return;
            row.querySelector('.value').innerHTML = `<a class="agency-card-address" href="${esc(mapUrl(address))}" target="_blank" rel="noopener" aria-label="Відкрити на карті: ${esc(address)}">${esc(address)}</a>`;
            row.hidden = false;
        }, 0);
        return `<div class="booking-detail-row" data-visit-address="${esc(id)}" hidden><span class="label">Адреса:</span><span class="value"></span></div>`;
    }

    /** «Переплата», for who sees sums. Hidden until the server says that the party has paid more than its sum. */
    function overpaidHtml(booking) {
        if (!active() || !booking?.id || booking.price === null || booking.price === undefined) return '';
        const id = String(booking.id);
        setTimeout(async () => {
            const row = [...document.querySelectorAll('[data-party-overpaid]')].find(item => item.dataset.partyOverpaid === id);
            const amount = row && (await request(`/booking/${encodeURIComponent(id)}/overpaid`).catch(() => null))?.overpaid;
            if (!amount) return;
            row.querySelector('.value').textContent = formatPrice(amount);
            row.hidden = false;
        }, 0);
        return `<div class="booking-detail-row" data-party-overpaid="${esc(id)}" hidden><span class="label">Переплата:</span><span class="value"></span></div>`;
    }

    // ---- Timeline: all roads for a manager, the own ones for a host ----

    let dayTurn = 0;
    let ownOnly = false;

    async function dayLines(date) {
        if (!ownOnly) {
            try {
                return (await request(`/day?date=${encodeURIComponent(date)}`)).lines;
            } catch (error) {
                if (error.status !== 403) throw error;
                ownOnly = true;
            }
        }
        const lines = {};
        for (const stop of (await request(`/mine?date=${encodeURIComponent(date)}`)).stops) (lines[stop.programs[0].lineId] ||= []).push(stop);
        return lines;
    }

    async function drawDay(date) {
        const turn = ++dayTurn;
        let lines;
        try {
            lines = await dayLines(date);
        } catch (error) {
            if (turn === dayTurn && error.status !== 403) note('Дорога на лінійці не завантажилась. Оновіть сторінку.');
            return;
        }
        if (turn !== dayTurn) return;
        note('');
        document.querySelectorAll('#timelineLines .agency-trip').forEach(node => node.remove());
        document.querySelectorAll('#timelineLines .line-grid[data-line-id]').forEach(grid => {
            const stops = lines[grid.dataset.lineId] || [];
            stops.forEach(stop => drawStop(grid, stop, new Date(`${date}T12:00:00`)));
        });
    }

    function note(message) {
        let node = $('agencyTimelineNote');
        if (!node) {
            if (!message) return;
            node = document.createElement('p');
            node.id = 'agencyTimelineNote';
            node.className = 'agency-warn';
            node.setAttribute('role', 'status');
            $('timelineLines')?.before(node);
        }
        node.textContent = message;
        node.hidden = !message;
    }

    function drawStop(grid, stop, date) {
        const place = (from, to, tag, className, text) => {
            const node = document.createElement(tag);
            node.className = `agency-trip ${className}`;
            const left = timelineTimeToPixel(clock(from), date, grid);
            const start = Math.max(0, left);
            node.style.left = `${start}px`;
            node.style.width = `${Math.max(0, left + timelineMinutesToPixels(to - from, grid) - start)}px`;
            node.appendChild(document.createElement('span')).textContent = text;
            grid.appendChild(node);
            return node;
        };
        const known = Boolean(stop.visit?.address);
        if (known && stop.road) {
            place(stop.leaveAt, stop.arriveAt, 'span', `agency-trip--road${stop.missing ? ' is-late' : ''}`, `${stop.road} хв`)
                .title = `Дорога ${stop.road} хв, виїзд о ${clock(stop.leaveAt)}${stop.missing ? `. Бракує ${stop.missing} хв` : ''}`;
        }
        const button = place(known ? stop.arriveAt : stop.start, known ? stop.readyAt : stop.end, 'button',
            `agency-trip--stop${known ? '' : ' is-unknown'}`, known ? stop.visit.address : 'Без адреси');
        button.type = 'button';
        button.setAttribute('aria-label', `Виїзд: ${known ? stop.visit.address : 'адреси ще немає'}, ${stop.programs[0].time}`);
        button.addEventListener('click', event => { event.stopPropagation(); showStop(stop); });
        button.addEventListener('pointerdown', event => event.stopPropagation());
    }

    function showStop(stop) {
        const dialog = document.createElement('dialog');
        dialog.className = 'agency-stop-dialog';
        dialog.setAttribute('aria-label', 'Виїзд');
        dialog.innerHTML = `<h3>Виїзд</h3>${stop.road ? `<p>Виїхати о <b>${clock(stop.leaveAt)}</b>, дорога ${stop.road} хв${stop.missing ? `. <span class="agency-warn">Бракує ${stop.missing} хв</span>` : ''}</p>` : ''}${stopHtml(stop)}
            <form method="dialog"><button class="agency-button">Закрити</button></form>`;
        dialog.addEventListener('close', () => dialog.remove());
        dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
        document.body.appendChild(dialog);
        dialog.showModal();
    }

    // ---- «Мій день» of a host ----

    const route = { date: null, state: 'idle', data: null, turn: 0 };
    const kyivDate = (days = 0) => new Date(Date.now() + days * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
    const shiftDate = (date, days) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const dayTitle = date => (date === kyivDate() ? 'Сьогодні' : date === kyivDate(1) ? 'Завтра'
        : new Date(`${date}T12:00:00Z`).toLocaleDateString('uk-UA', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }));

    function gapHtml(previous, stop) {
        if (!previous?.visit?.address || !stop.visit?.address) return '';
        const free = stop.leaveAt - previous.readyAt;
        return free >= 15 ? `<li class="agency-gap">Вільно до ${clock(stop.leaveAt)}</li>` : '';
    }

    /** Pure: the route of one day. */
    function routeBodyHtml(data) {
        if (data.closed) return '<p>Адреси давніх свят уже закриті.</p>';
        if (!data.stops.length) return '<p>Виїздів немає.</p>';
        return `<ol class="agency-route">${data.stops.map((stop, index) => `${gapHtml(data.stops[index - 1], stop)}<li>
            ${stop.visit?.address ? `<p class="agency-leave">Виїхати о <b>${clock(stop.leaveAt)}</b>${stop.road ? `, дорога ${stop.road} хв` : ''}${
        stop.missing ? ` <span class="agency-warn">Бракує ${stop.missing} хв, скажіть менеджеру</span>` : ''}</p>` : ''}
            <article>${stopHtml(stop)}</article></li>`).join('')}</ol>`;
    }

    function routeInner() {
        // An account without a staff card has no route: nothing to show, for example, to the owner.
        if (route.data && route.data.linked === false) return '';
        const body = route.state === 'failed' ? '<p class="agency-warn">Маршрут не завантажився.</p><button type="button" class="agency-button" data-agency-route-day="0">Спробувати ще раз</button>'
            : route.state === 'ready' ? routeBodyHtml(route.data) : '<p>Завантажую маршрут…</p>';
        return `<section class="agency-route-card" aria-labelledby="agencyRouteTitle">
            <header><h2 id="agencyRouteTitle">Мій маршрут</h2><div class="agency-route-days">
                <button type="button" data-agency-route-day="-1" aria-label="Попередній день">‹</button>
                <span aria-live="polite">${esc(dayTitle(route.date))}</span>
                <button type="button" data-agency-route-day="1" aria-label="Наступний день">›</button></div></header>
            ${body}</section>`;
    }

    const paintRoute = () => document.querySelectorAll('[data-agency-route]').forEach(node => { node.innerHTML = routeInner(); });

    async function loadRoute(date) {
        const turn = ++route.turn;
        Object.assign(route, { date, state: 'loading' });
        try {
            const data = await request(`/mine?date=${date}`);
            if (turn === route.turn) Object.assign(route, { data, state: 'ready' });
        } catch (error) {
            if (turn === route.turn) route.state = 'failed';
        }
        if (turn === route.turn) paintRoute();
    }

    /** The place of the route in «Мій день». Repainting the page keeps the day that is open. */
    function routeHtml() {
        if (!active()) return '';
        if (route.state === 'idle') loadRoute(kyivDate());
        return `<div data-agency-route>${routeInner()}</div>`;
    }

    // ---- Travel zones in the settings ----

    const zoneRow = zone => `<div class="agency-zone" role="group" aria-label="Зона ${esc(zone.name || 'нова')}">
        <label>Назва<input type="text" maxlength="80" data-zone="name" value="${esc(zone.name)}" placeholder="Наприклад, місто"></label>
        <label>Дорога, хв<input type="number" inputmode="numeric" min="0" max="600" data-zone="minutes" value="${esc(zone.minutes)}"></label>
        <label>Плата, ₴<input type="number" inputmode="decimal" min="0" data-zone="fee" value="${esc(zone.fee)}"></label>
        <button type="button" class="agency-button" data-zone-remove>Прибрати</button></div>`;

    async function mountZones(box, statusNode) {
        box.innerHTML = '<div data-zones></div><div class="agency-zone-actions"><button type="button" class="agency-button" data-zone-add>Додати зону</button> <button type="button" class="agency-button" data-zone-save>Зберегти зони</button></div>';
        const paint = list => { box.querySelector('[data-zones]').innerHTML = list.map(zoneRow).join('') || '<p class="digest-hint" data-no-zones>Зон ще немає.</p>'; };
        box.onclick = async event => {
            if (event.target.closest('[data-zone-remove]')) {
                event.target.closest('.agency-zone').remove();
                statusNode.textContent = 'Натисніть «Зберегти зони», щоб зберегти зміни.';
            } else if (event.target.closest('[data-zone-add]')) {
                box.querySelector('[data-no-zones]')?.remove();
                box.querySelector('[data-zones]').insertAdjacentHTML('beforeend', zoneRow({ name: '', minutes: '', fee: '' }));
                box.querySelector('.agency-zone:last-child input').focus();
            } else if (event.target.closest('[data-zone-save]')) {
                const list = [...box.querySelectorAll('.agency-zone')].map(row =>
                    Object.fromEntries([...row.querySelectorAll('[data-zone]')].map(input => [input.dataset.zone, input.value.trim()])));
                box.disabled = true;
                try {
                    paint((await request('/zones', { method: 'PUT', body: JSON.stringify({ zones: list.map(zone => ({ ...zone, minutes: Number(zone.minutes || 0) })) }) })).zones);
                    statusNode.textContent = 'Збережено. Збережені свята лишаються зі своєю дорогою і платою.';
                } catch (error) {
                    statusNode.textContent = error.message;
                } finally { box.disabled = false; }
            }
        };
        box.disabled = true;
        try {
            paint((await request('/zones')).zones);
            statusNode.textContent = '';
            box.disabled = false;
        } catch (error) {
            statusNode.textContent = 'Не вдалося прочитати зони. Відкрийте налаштування ще раз.';
        }
    }

    if (root.document && root.CrmOperatingProfile?.kind === 'agency') {
        root.addEventListener('timeline:summary-changed', ({ detail }) => {
            document.body.classList.toggle('agency-mode', active());
            if (active() && detail.viewMode === 'day' && detail.status !== 'error') drawDay(detail.date);
        });
        document.addEventListener('click', event => {
            const step = event.target.closest?.('[data-agency-route-day]');
            if (!step) return;
            loadRoute(shiftDate(route.date, Number(step.dataset.agencyRouteDay)));
            paintRoute();
        });
    }

    return { PLACE, active, addressHtml, fee, keepPlace, load, missingAddress, mountZones, open, overpaidHtml, routeBodyHtml, routeHtml, stopHtml, value };
}));
