/**
 * js/dashboard-widgets/afisha.js — «Афіша сьогодні» (afisha_today, D-39 / П-7): today's park events and
 * greeting slots.
 *
 * Data: one request, GET /api/afisha/:date, consumed as is. Greeting slots are the server's `birthday_slots`
 * (time, assigned `line_ids`, conflict flags); the widget never recomputes slot times or animator distribution.
 * A slot is «вільний» when the server lists no animator for it. Links go to /afisha and the timeline.
 */
(function initDashboardAfishaWidget(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const { escapeHtml, getKyivDateKey } = DW.util;

    const TYPE = 'afisha_today';
    const GREETING_TYPES = new Set(['birthday', 'greeting']);
    const MAX_EVENTS = 5;
    const MAX_SLOTS = 6;
    const GREETING_MINUTES = 15;

    function day() {
        return DW.day;
    }

    function timeToMinutes(value) {
        return day()?.timeToMinutes ? day().timeToMinutes(value) : null;
    }

    function minutesToTime(value) {
        return day()?.minutesToTime ? day().minutesToTime(value) : '';
    }

    function slotState(slot = {}) {
        if (slot.conflict) return slot.conflict_kind === 'no_available_slot' ? 'no-time' : 'conflict';
        const lines = Array.isArray(slot.line_ids) ? slot.line_ids.filter(Boolean) : [];
        return lines.length ? 'assigned' : 'free';
    }

    function slotStateLabel(state, slot = {}) {
        if (state === 'no-time') return 'Немає вільного часу';
        if (state === 'conflict') return 'Конфлікт часу';
        if (state === 'free') return 'Вільний — без аніматора';
        const count = Array.isArray(slot.line_ids) ? slot.line_ids.filter(Boolean).length : 0;
        return count > 1 ? `Призначено ${count} аніматорів` : 'Аніматор призначений';
    }

    /** Raw /api/afisha/:date answer → widget payload. */
    function buildAfishaPayload(rawEvents, options = {}) {
        const date = options.date || getKyivDateKey();
        const list = Array.isArray(rawEvents) ? rawEvents : [];
        const events = [];
        const slots = [];
        list.forEach(event => {
            const type = String(event?.type || 'event').trim().toLowerCase();
            if (GREETING_TYPES.has(type)) {
                const eventSlots = Array.isArray(event.birthday_slots) && event.birthday_slots.length
                    ? event.birthday_slots
                    : [{ key: 'single', time: event.time, duration: GREETING_MINUTES, line_ids: [event.line_id, event.second_line_id].filter(Boolean) }];
                eventSlots.forEach(slot => {
                    const start = timeToMinutes(slot.time);
                    if (start == null) return;
                    const duration = Number(slot.duration) || GREETING_MINUTES;
                    const state = slotState(slot);
                    slots.push({
                        id: `${event.id}:${slot.key || 'single'}`,
                        title: String(event.title || 'Вітання іменинників').trim(),
                        start,
                        end: start + duration,
                        time: minutesToTime(start),
                        endTime: minutesToTime(start + duration),
                        state,
                        label: slotStateLabel(state, slot),
                        manual: slot.mode === 'manual'
                    });
                });
                return;
            }
            const start = timeToMinutes(event?.time);
            if (start == null) return;
            const duration = Number(event.duration) || 60;
            events.push({
                id: String(event.id || ''),
                title: String(event.title || 'Подія').trim(),
                description: String(event.description || '').trim(),
                start,
                end: start + duration,
                time: minutesToTime(start),
                endTime: minutesToTime(start + duration)
            });
        });
        events.sort((a, b) => a.start - b.start);
        slots.sort((a, b) => a.start - b.start);
        return {
            date,
            href: '/afisha',
            timelineHref: `/?date=${encodeURIComponent(date)}`,
            events,
            slots,
            freeSlots: slots.filter(slot => slot.state === 'free').length,
            meta: { source: '/api/afisha/:date', timeZone: 'Europe/Kyiv' }
        };
    }

    function timeState(item, nowMin) {
        if (nowMin == null) return 'upcoming';
        if (item.end <= nowMin) return 'past';
        if (item.start <= nowMin) return 'now';
        return 'upcoming';
    }

    function renderEvents(payload, nowMin) {
        if (!payload.events.length) return '<p class="afisha-empty-line">Заходів в афіші сьогодні немає.</p>';
        // Running and upcoming events first; finished ones only fill the remaining rows.
        const active = payload.events.filter(item => timeState(item, nowMin) !== 'past');
        const past = payload.events.filter(item => timeState(item, nowMin) === 'past');
        const shown = [...active, ...past.slice(-Math.max(0, MAX_EVENTS - active.length))].slice(0, MAX_EVENTS)
            .sort((a, b) => a.start - b.start);
        const nextId = active[0]?.id;
        const rows = shown.map(item => {
            const state = timeState(item, nowMin);
            const badge = state === 'now' ? '<span class="afisha-badge is-now">йде зараз</span>'
                : (item.id === nextId ? '<span class="afisha-badge">далі</span>' : '');
            return `<li class="afisha-event is-${state}">
                <span class="afisha-time">${escapeHtml(item.time)}–${escapeHtml(item.endTime)}</span>
                <span class="afisha-title">${escapeHtml(item.title)}</span>
                ${badge}
            </li>`;
        }).join('');
        const more = payload.events.length > shown.length
            ? `<li class="afisha-more"><a href="${escapeHtml(payload.href)}">Ще ${payload.events.length - shown.length} в афіші →</a></li>`
            : '';
        return `<ul class="afisha-events" aria-label="Заходи сьогодні">${rows}${more}</ul>`;
    }

    function renderSlots(payload, nowMin) {
        if (!payload.slots.length) return '<p class="afisha-empty-line">Слотів привітань сьогодні немає.</p>';
        const rows = payload.slots.slice(0, MAX_SLOTS).map(slot => {
            const state = timeState(slot, nowMin);
            return `<li class="afisha-slot is-${slot.state} is-${state}" aria-label="${escapeHtml(`${slot.time}–${slot.endTime}, ${slot.title}, ${slot.label}${state === 'past' ? ', минув' : ''}`)}">
                <span class="afisha-time">${escapeHtml(slot.time)}</span>
                <span class="afisha-slot-state">${escapeHtml(slot.label)}</span>
            </li>`;
        }).join('');
        const more = payload.slots.length > MAX_SLOTS
            ? `<li class="afisha-more"><a href="${escapeHtml(payload.href)}">Ще ${payload.slots.length - MAX_SLOTS} →</a></li>`
            : '';
        return `<ul class="afisha-slots" aria-label="Слоти привітань">${rows}${more}</ul>`;
    }

    function renderAfisha(container, data = {}, options = {}) {
        const payload = data && Array.isArray(data.events) && Array.isArray(data.slots) ? data : buildAfishaPayload([]);
        const nowMin = payload.date === getKyivDateKey() && day()?.kyivNowMinutes ? day().kyivNowMinutes() : null;
        const compact = options.density === 'compact';
        const freeUpcoming = payload.slots.filter(slot => slot.state === 'free' && timeState(slot, nowMin) !== 'past').length;
        const slotSummary = payload.slots.length
            ? (freeUpcoming ? `вільних слотів: ${freeUpcoming}` : 'вільних слотів немає')
            : '';
        container.innerHTML = `<div class="afisha-widget${compact ? ' is-compact' : ''}">
            <section class="afisha-section" aria-label="Заходи">
                <h3 class="day-section-title">Заходи</h3>
                ${renderEvents(payload, nowMin)}
            </section>
            <section class="afisha-section" aria-label="Привітання іменинників">
                <h3 class="day-section-title">Привітання${slotSummary ? ` <span class="afisha-slot-summary">· ${escapeHtml(slotSummary)}</span>` : ''}</h3>
                ${renderSlots(payload, nowMin)}
            </section>
            <div class="afisha-links">
                <a href="${escapeHtml(payload.href)}">Відкрити афішу →</a>
                <a href="${escapeHtml(payload.timelineHref)}">Таймлайн дня</a>
            </div>
        </div>`;
    }

    DW.registry.register(TYPE, renderAfisha, {
        family: 'afisha',
        title: 'Афіша сьогодні',
        source: {
            // Afisha is park-only and has no business context in its route.
            path: () => `/api/afisha/${getKyivDateKey()}`,
            parse: json => buildAfishaPayload(json)
        }
    });

    DW.afisha = Object.freeze({
        TYPE,
        slotState,
        slotStateLabel,
        buildAfishaPayload,
        renderAfisha
    });
})(typeof window !== 'undefined' ? window : globalThis);
