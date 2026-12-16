/**
 * js/dashboard-widgets/day.js — «День» (day_timeline, D-38 / П-6): a compact, read-only rooms timeline for today.
 *
 * Data: one request, GET /api/bookings/:date?timelineView=rooms, consumed as is (protected route, see
 * docs/TIMELINE_PROTECTED_SURFACE.md). Rooms, visibility and line identity come from the server's
 * `timelineProjection`; this widget never re-derives lanes or afisha greeting distribution.
 * «Мої події» are the bookings whose server line (`timelineProjection.sourceLineId`, or the booking workspace's
 * second animator line) is one of the account's staff ids.
 * Clicks never open booking details here: rows link to the timeline (`/?date=YYYY-MM-DD`).
 */
(function initDashboardDayWidget(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const { escapeHtml, getKyivDateKey } = DW.util;

    const TYPE = 'day_timeline';
    const DAY_START_MIN = 10 * 60;
    const DAY_END_MIN = 20 * 60;
    const MAX_ROOMS_COMPACT = 6;
    const MAX_MINE = 6;

    function timeToMinutes(value) {
        const match = String(value || '').match(/(\d{1,2}):(\d{2})/);
        if (!match) return null;
        return Number(match[1]) * 60 + Number(match[2]);
    }

    function minutesToTime(total) {
        const value = Math.max(0, Math.round(total));
        return `${String(Math.floor(value / 60) % 24).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
    }

    function kyivNowMinutes(now = new Date()) {
        try {
            const parts = new Intl.DateTimeFormat('en-GB', {
                timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
            }).formatToParts(now);
            const hour = Number(parts.find(part => part.type === 'hour')?.value);
            const minute = Number(parts.find(part => part.type === 'minute')?.value);
            return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : null;
        } catch {
            return now.getHours() * 60 + now.getMinutes();
        }
    }

    function timelineHref(date) {
        return date ? `/?date=${encodeURIComponent(date)}` : '/';
    }

    function currentStaffIds() {
        const user = global.AppState?.currentUser || {};
        const values = [
            ...(Array.isArray(user.staffIds) ? user.staffIds : []),
            ...(Array.isArray(user.staff_ids) ? user.staff_ids : []),
            user.staffId,
            user.staff_id
        ];
        return new Set(values.map(value => String(value ?? '').trim()).filter(value => value && value !== '0'));
    }

    function bookingLineIds(booking = {}) {
        const projection = booking.timelineProjection || {};
        const workspace = booking.extraData?.bookingWorkspace || booking.extra_data?.bookingWorkspace || {};
        return [
            projection.sourceLineId,
            projection.lineId,
            booking.lineId,
            booking.secondAnimatorLineId,
            workspace.secondAnimatorLineId
        ].map(value => String(value ?? '').trim()).filter(Boolean);
    }

    function normalizeBooking(booking = {}) {
        const projection = booking.timelineProjection || {};
        const start = timeToMinutes(booking.time);
        const duration = Math.max(0, Number(booking.duration) || 0);
        return {
            id: String(booking.id || ''),
            start,
            end: start == null ? null : start + (duration || 30),
            time: start == null ? '' : minutesToTime(start),
            endTime: start == null ? '' : minutesToTime(start + (duration || 30)),
            title: String(booking.programName || booking.program_name || booking.label || 'Подія').trim(),
            client: String(booking.label || '').trim(),
            status: String(booking.status || 'confirmed').trim().toLowerCase(),
            roomId: String(projection.resourceId || booking.roomResourceId || booking.room || '').trim(),
            roomName: String(projection.resourceName || booking.room || '').trim(),
            surface: projection.displaySurface || 'booking_block',
            lineIds: bookingLineIds(booking)
        };
    }

    /**
     * Raw /api/bookings/:date?timelineView=rooms answer → widget payload. Only rows the server marks visible
     * in the rooms view are drawn (displaySurface booking_block / service_marker).
     */
    function buildDayPayload(rawBookings, options = {}) {
        const date = options.date || getKyivDateKey();
        const staffIds = options.staffIds || currentStaffIds();
        const list = Array.isArray(rawBookings) ? rawBookings : [];
        const events = list
            .map(normalizeBooking)
            .filter(item => item.start != null && item.surface !== 'hidden' && item.status !== 'cancelled')
            .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
        const roomsById = new Map();
        events.forEach(item => {
            const key = item.roomId || item.roomName || '—';
            if (!roomsById.has(key)) roomsById.set(key, { id: key, name: item.roomName || 'Без кімнати', events: [] });
            roomsById.get(key).events.push(item);
        });
        const rooms = [...roomsById.values()].sort((a, b) => a.events[0].start - b.events[0].start || a.name.localeCompare(b.name, 'uk'));
        const mine = staffIds.size ? events.filter(item => item.lineIds.some(id => staffIds.has(id))) : [];
        const earliest = events.length ? Math.min(...events.map(item => item.start)) : DAY_START_MIN;
        const latest = events.length ? Math.max(...events.map(item => item.end)) : DAY_END_MIN;
        const axisStart = Math.min(DAY_START_MIN, Math.floor(earliest / 60) * 60);
        const axisEnd = Math.max(DAY_END_MIN, Math.ceil(latest / 60) * 60);
        return {
            date,
            href: timelineHref(date),
            total: events.length,
            rooms,
            mine,
            hasStaffLink: staffIds.size > 0,
            axis: { start: axisStart, end: axisEnd },
            meta: { source: '/api/bookings/:date?timelineView=rooms', timeZone: 'Europe/Kyiv' }
        };
    }

    function eventState(item, nowMin) {
        if (nowMin == null) return 'upcoming';
        if (item.end <= nowMin) return 'past';
        if (item.start <= nowMin) return 'now';
        return 'upcoming';
    }

    function stateLabel(state) {
        if (state === 'now') return 'йде зараз';
        if (state === 'past') return 'завершено';
        return '';
    }

    function eventAria(item, state) {
        return [
            `${item.time}–${item.endTime}`,
            item.title,
            item.roomName ? `кімната ${item.roomName}` : '',
            stateLabel(state),
            item.status === 'preliminary' ? 'попереднє' : ''
        ].filter(Boolean).join(', ');
    }

    function renderMine(payload, nowMin) {
        if (!payload.mine.length) return '';
        const rows = payload.mine.slice(0, MAX_MINE).map(item => {
            const state = eventState(item, nowMin);
            return `<li>
                <a class="day-mine-row is-${state}" href="${escapeHtml(payload.href)}" aria-label="${escapeHtml(eventAria(item, state))}">
                    <span class="day-mine-time">${escapeHtml(item.time)}–${escapeHtml(item.endTime)}</span>
                    <span class="day-mine-title">${escapeHtml(item.title)}</span>
                    <span class="day-mine-room">${escapeHtml(item.roomName || 'Без кімнати')}${state === 'now' ? ' · <b>йде зараз</b>' : ''}</span>
                </a>
            </li>`;
        }).join('');
        const more = payload.mine.length > MAX_MINE
            ? `<li class="day-more"><a href="${escapeHtml(payload.href)}">Ще ${payload.mine.length - MAX_MINE} на таймлайні →</a></li>`
            : '';
        return `<section class="day-mine" aria-label="Мої події сьогодні">
            <h3 class="day-section-title">Мої події</h3>
            <ul class="day-mine-list">${rows}${more}</ul>
        </section>`;
    }

    function hourTicks(axis) {
        const ticks = [];
        for (let minute = axis.start; minute <= axis.end; minute += 120) ticks.push(minute);
        return ticks;
    }

    function renderTracks(payload, nowMin) {
        const { axis } = payload;
        const span = Math.max(60, axis.end - axis.start);
        const pct = minute => `${(((minute - axis.start) / span) * 100).toFixed(2)}%`;
        const ticks = hourTicks(axis).map(minute => `<span class="day-tick" style="left:${pct(minute)}">${escapeHtml(minutesToTime(minute))}</span>`).join('');
        const nowLine = nowMin != null && nowMin >= axis.start && nowMin <= axis.end
            ? `<span class="day-now" style="left:${pct(nowMin)}" aria-hidden="true"></span>`
            : '';
        const rows = payload.rooms.map(room => {
            const blocks = room.events.map(item => {
                const state = eventState(item, nowMin);
                const left = pct(Math.max(axis.start, item.start));
                const width = `${Math.max(1.5, ((Math.min(axis.end, item.end) - Math.max(axis.start, item.start)) / span) * 100).toFixed(2)}%`;
                const mine = payload.mine.includes(item) ? ' is-mine' : '';
                const prelim = item.status === 'preliminary' ? ' is-preliminary' : '';
                return `<a class="day-block is-${state}${mine}${prelim}" href="${escapeHtml(payload.href)}" style="left:${left};width:${width}" aria-label="${escapeHtml(eventAria(item, state))}" title="${escapeHtml(`${item.time}–${item.endTime} · ${item.title}`)}"><span>${escapeHtml(item.time)} ${escapeHtml(item.title)}</span></a>`;
            }).join('');
            return `<li class="day-room">
                <span class="day-room-name" title="${escapeHtml(room.name)}">${escapeHtml(room.name)}</span>
                <span class="day-track">${blocks}</span>
            </li>`;
        }).join('');
        return `<div class="day-tracks">
            <div class="day-axis" aria-hidden="true"><span class="day-room-name"></span><span class="day-track day-track-axis">${ticks}</span></div>
            <ul class="day-rooms" aria-label="Кімнати сьогодні">${rows}</ul>
            <div class="day-now-layer" aria-hidden="true"><span class="day-room-name"></span><span class="day-track day-track-now">${nowLine}</span></div>
        </div>`;
    }

    function renderRoomList(payload, nowMin) {
        const rooms = payload.rooms.slice(0, MAX_ROOMS_COMPACT).map(room => {
            const next = room.events.find(item => eventState(item, nowMin) !== 'past') || room.events[room.events.length - 1];
            const state = eventState(next, nowMin);
            return `<li>
                <a class="day-room-row is-${state}" href="${escapeHtml(payload.href)}" aria-label="${escapeHtml(`${room.name}: ${DW.util.formatUkrainianCount(room.events.length, ['подія', 'події', 'подій'])}, ${eventAria(next, state)}`)}">
                    <span class="day-room-name">${escapeHtml(room.name)}</span>
                    <span class="day-room-next">${escapeHtml(next.time)} ${escapeHtml(next.title)}${state === 'now' ? ' · <b>зараз</b>' : ''}</span>
                    <span class="day-room-count">${room.events.length}</span>
                </a>
            </li>`;
        }).join('');
        const more = payload.rooms.length > MAX_ROOMS_COMPACT
            ? `<li class="day-more"><a href="${escapeHtml(payload.href)}">Ще ${payload.rooms.length - MAX_ROOMS_COMPACT} кімнат →</a></li>`
            : '';
        return `<ul class="day-room-list" aria-label="Кімнати сьогодні">${rooms}${more}</ul>`;
    }

    function renderDay(container, data = {}, options = {}) {
        const payload = data && Array.isArray(data.rooms) ? data : buildDayPayload([]);
        const nowMin = payload.date === getKyivDateKey() ? kyivNowMinutes() : null;
        const compact = options.density === 'compact';
        const { formatUkrainianCount } = DW.util;
        const summary = payload.total
            ? `${formatUkrainianCount(payload.total, ['подія', 'події', 'подій'])} · ${formatUkrainianCount(payload.rooms.length, ['кімната', 'кімнати', 'кімнат'])}`
            : 'Подій у кімнатах немає';
        const body = payload.total
            ? `${renderMine(payload, nowMin)}${compact ? renderRoomList(payload, nowMin) : `${renderTracks(payload, nowMin)}${renderRoomList(payload, nowMin)}`}`
            : '<div class="widget-empty">Сьогодні в кімнатах подій немає.</div>';
        const mineEmpty = payload.hasStaffLink && payload.total && !payload.mine.length
            ? '<p class="day-note">Ваших подій сьогодні немає.</p>'
            : '';
        container.innerHTML = `<div class="day-widget${compact ? ' is-compact' : ''}">
            <div class="day-head">
                <span class="day-summary">${escapeHtml(summary)}</span>
                <a class="day-open" href="${escapeHtml(payload.href)}">Відкрити таймлайн →</a>
            </div>
            ${mineEmpty}
            ${body}
        </div>`;
    }

    DW.registry.register(TYPE, renderDay, {
        family: 'day',
        title: 'День',
        source: {
            path: () => `/api/bookings/${getKyivDateKey()}?timelineView=rooms`,
            parse: json => buildDayPayload(json)
        }
    });

    DW.day = Object.freeze({
        TYPE,
        timeToMinutes,
        minutesToTime,
        kyivNowMinutes,
        bookingLineIds,
        buildDayPayload,
        renderDay
    });
})(typeof window !== 'undefined' ? window : globalThis);
