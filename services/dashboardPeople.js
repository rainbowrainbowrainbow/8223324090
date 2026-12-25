'use strict';

/**
 * Dashboard people/time widgets (dashboard stream "server-people").
 *
 * - team_online  (D-02, D-03): presence-based online list, active business only;
 * - staff_today  (D-09): "зараз на зміні" + "прийдуть сьогодні", by department;
 * - my_schedule  (D-08): Mon–Sun Kyiv week, my shifts + my department roster;
 * - nearest_event afisha part (D-07): next park afisha events for the day.
 *
 * Routes keep access checks; this module only reads.
 */

const presence = require('./presence');
const { DEFAULT_BUSINESS_CONTEXT, pushBusinessScopeCondition } = require('./businessContext');

const KYIV_TIME_ZONE = 'Europe/Kyiv';
const TEAM_ONLINE_REFRESH_MS = 60 * 1000;
const DEPARTMENT_ROSTER_LIMIT = 300;

const DEPARTMENT_LABELS = Object.freeze({
    animators: 'Аніматори',
    trampoline: 'Батутисти',
    admin: 'Адміністрація',
    cafe: 'Кафе',
    tech: 'Технічний відділ',
    cleaning: 'Прибирання',
    security: 'Охорона',
    creative: 'Творчий відділ',
    finance: 'Фінанси',
    marketing: 'Маркетинг',
    management: 'Керівництво'
});

// Fallback when hr_professions has no title for a key. Mirrors js/auth.js ROLE_NAMES.
const PROFESSION_LABELS = Object.freeze({
    creator: 'Творець', director: 'Директор', vice_director: 'Заст. директора',
    senior_manager: 'Старший менеджер', manager: 'Менеджер',
    accountant: 'Бухгалтер', art_director: 'Арт-директор', marketer: 'Маркетолог',
    it_specialist: 'IT-спеціаліст', hr: 'HR', admin: 'Адміністратор',
    senior_instructor: 'Адміністратор ігрових зон', instructor: 'Інструктор батутів',
    trampoline_instructor: 'Інструктор батутів',
    head_chef: 'Кухар', head_cook: 'Кухар', cook: 'Кухар', head_pastry: 'Шеф-кондитер', pastry_chef: 'Кондитер',
    animator: 'Аніматор', reception: 'Рецепція', barista: 'Бариста', bartender: 'Бариста', security: 'Охорона',
    wardrobe: 'Гардеробник', cleaning: 'Прибиральник', cleaner: 'Прибиральник',
    maintenance: 'Технічний директор', technician: 'Технічний директор',
    dishwasher: 'Посудомийник', waiter: 'Офіціант'
});

const SCHEDULE_STATUS_LABELS = Object.freeze({
    working: 'На зміні',
    remote: 'Віддалено',
    dayoff: 'Вихідний',
    day_off: 'Вихідний',
    vacation: 'Відпустка',
    sick: 'Лікарняний'
});

const WEEKDAY_LABELS = Object.freeze(['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд']);

// ---------- time helpers (Kyiv calendar, DST-safe) ----------

function kyivClock(now = new Date()) {
    const date = now instanceof Date ? now : new Date(now);
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: KYIV_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(date).map(part => [part.type, part.value]));
    const hours = Number(parts.hour);
    const minutes = Number(parts.minute);
    return {
        today: `${parts.year}-${parts.month}-${parts.day}`,
        nowTime: `${parts.hour}:${parts.minute}:${parts.second}`,
        nowMinutes: hours * 60 + minutes
    };
}

function addCalendarDays(dateStr, days) {
    const date = new Date(`${dateStr}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + (Number(days) || 0));
    return date.toISOString().slice(0, 10);
}

function kyivWeekRange(today) {
    const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
    const weekStart = addCalendarDays(today, -((weekday + 6) % 7));
    const days = Array.from({ length: 7 }, (_, index) => addCalendarDays(weekStart, index));
    return { weekStart, weekEnd: days[6], days };
}

function timeToMinutes(value) {
    const match = String(value || '').trim().match(/^([01]\d|2[0-3]):([0-5]\d)/);
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function hhmm(value) {
    const match = String(value || '').trim().match(/^([01]\d|2[0-3]):([0-5]\d)/);
    return match ? `${match[1]}:${match[2]}` : null;
}

function dateOnly(value) {
    if (!value) return null;
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : kyivClock(value).today;
    }
    const match = String(value).match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : null;
}

function businessScopeSql(params, businessScope, alias) {
    return `AND ${pushBusinessScopeCondition(params, businessScope, alias)}`;
}

function professionLabel(key, title = null) {
    const cleanTitle = String(title || '').trim();
    if (cleanTitle) return cleanTitle;
    return PROFESSION_LABELS[String(key || '').trim()] || null;
}

function departmentLabel(key) {
    const value = String(key || '').trim();
    if (!value) return 'Інше';
    return DEPARTMENT_LABELS[value] || value;
}

function scheduleHref(date, staffId = null) {
    const params = new URLSearchParams({ scheduleDate: date });
    if (Number(staffId) > 0) params.set('scheduleStaff', String(staffId));
    return `/staff?${params.toString()}`;
}

const SEGMENTS_SQL = (scheduleAlias = 'ss') => `COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
        'id', hss.id,
        'segmentId', hss.id,
        'professionKey', hss.profession_key,
        'professionTitle', hp.title,
        'start', LEFT(hss.planned_start::text, 5),
        'end', LEFT(hss.planned_end::text, 5),
        'breakMinutes', hss.break_minutes,
        'additionalRoles', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'professionKey', hssr.profession_key,
                'compensationMode', hssr.compensation_mode,
                'payMultiplier', hssr.pay_multiplier,
                'policyVersion', hssr.policy_version,
                'countsAsPhysicalTime', false
            ) ORDER BY hssr.profession_key)
            FROM hr_shift_segment_roles hssr
            WHERE hssr.segment_id = hss.id
        ), '[]'::jsonb),
        'additionalProfessionKeys', COALESCE((
            SELECT jsonb_agg(hssr.profession_key ORDER BY hssr.profession_key)
            FROM hr_shift_segment_roles hssr
            WHERE hssr.segment_id = hss.id
        ), '[]'::jsonb),
        'countsAsPhysicalTime', true,
        'physicalTimeSource', 'segment'
    ) ORDER BY hss.sort_order, hss.planned_start, hss.id)
    FROM hr_shifts hs
    JOIN hr_shift_segments hss ON hss.hr_shift_id = hs.id
    LEFT JOIN hr_professions hp ON hp.key = hss.profession_key
    WHERE hs.staff_id = ${scheduleAlias}.staff_id AND hs.shift_date = ${scheduleAlias}.date::date
), '[]'::jsonb)`;

function normalizeSegments(segments) {
    return (Array.isArray(segments) ? segments : []).map(segment => ({
        id: segment.id ?? segment.segmentId ?? null,
        segmentId: segment.segmentId ?? segment.id ?? null,
        professionKey: segment.professionKey || null,
        professionLabel: professionLabel(segment.professionKey, segment.professionTitle),
        start: hhmm(segment.start),
        end: hhmm(segment.end),
        breakMinutes: segment.breakMinutes ?? null,
        additionalRoles: Array.isArray(segment.additionalRoles) ? segment.additionalRoles : [],
        additionalProfessionKeys: Array.isArray(segment.additionalProfessionKeys) ? segment.additionalProfessionKeys : [],
        additionalProfessionLabels: (Array.isArray(segment.additionalProfessionKeys) ? segment.additionalProfessionKeys : [])
            .map(key => professionLabel(key)).filter(Boolean),
        countsAsPhysicalTime: segment.countsAsPhysicalTime !== false,
        physicalTimeSource: segment.physicalTimeSource || 'segment'
    }));
}

/** Planned working windows for a schedule row: hr segments, or the legacy shift window. */
function shiftWindows(row) {
    const segments = normalizeSegments(row.segments).filter(segment => segment.start && segment.end);
    if (segments.length) return segments;
    const start = hhmm(row.shift_start || row.start_time);
    const end = hhmm(row.shift_end || row.end_time);
    return start && end ? [{ start, end, professionKey: null, professionLabel: null, legacy: true }] : [];
}

// ---------- team_online ----------

async function loadTeamOnline({ db, actor, businessScope, scope = 'online', limit = 30, now = Date.now() }) {
    const boundedLimit = Math.max(5, Math.min(Number.isInteger(limit) ? limit : 30, 80));
    const includeHistory = ['history', 'all', 'shift', 'last_seen'].includes(String(scope || '').toLowerCase());
    const online = await presence.listOnline({ db, actor, businessScope, now });
    const onlineIds = online.map(item => item.userId);
    const onlineAt = new Map(online.map(item => [item.userId, item.lastInteractionAt]));
    const meta = {
        scope: includeHistory ? 'history' : 'online',
        onlineSource: 'presence_interactions',
        onlineWindowMs: presence.ONLINE_WINDOW_MS,
        lastSeenSource: includeHistory ? 'presence_or_users.last_seen_at' : 'hidden_until_history_enabled',
        businessContext: businessScope?.activeContext || DEFAULT_BUSINESS_CONTEXT,
        refreshAfterMs: TEAM_ONLINE_REFRESH_MS,
        refreshable: true,
        limit: boundedLimit
    };
    if (!includeHistory && onlineIds.length === 0) {
        return { online: [], users: [], meta: { ...meta, onlineCount: 0, recentlyActiveCount: 0, returned: 0 } };
    }
    const params = [onlineIds, boundedLimit, includeHistory];
    const membership = presence.businessMemberFilterSql(actor, params, 'u', businessScope);
    const result = await db.query(`
        SELECT u.id, u.username, u.name, u.role, u.last_seen_at AS user_last_seen_at
        FROM users u
        WHERE COALESCE(u.is_active, true) = true
          AND u.role NOT IN ('bot', 'viewer')
          AND lower(COALESCE(u.username, '')) NOT LIKE 'openclaw%'
          AND lower(COALESCE(u.username, '')) NOT LIKE 'open_claw%'
          AND lower(COALESCE(u.username, '')) NOT LIKE 'open-claw%'
          AND lower(COALESCE(u.name, '')) NOT LIKE 'openclaw%'
          AND lower(COALESCE(u.name, '')) NOT LIKE 'open claw%'
          AND ($3::boolean = true OR u.id = ANY($1::int[]))
          ${membership}
        ORDER BY
            CASE WHEN u.id = ANY($1::int[]) THEN 0 ELSE 1 END,
            u.last_seen_at DESC NULLS LAST,
            COALESCE(NULLIF(u.name, ''), u.username) ASC,
            u.id ASC
        LIMIT $2
    `, params);
    const users = result.rows.map(row => {
        const id = Number(row.id);
        const isOnline = onlineAt.has(id);
        const lastInteractionAt = onlineAt.get(id) || presence.getLastInteractionAt(id);
        const storedLastSeen = row.user_last_seen_at ? new Date(row.user_last_seen_at).toISOString() : null;
        const lastSeen = [lastInteractionAt, storedLastSeen].filter(Boolean).sort().pop() || null;
        return {
            id,
            username: row.username || null,
            name: row.name || row.username || `User #${id}`,
            role: row.role || null,
            isOnline,
            // "Recently active" came from request timestamps that polling also bumps (D-02); it is not a signal anymore.
            recentlyActive: false,
            status: isOnline ? 'online' : 'offline',
            lastSeen,
            lastSeenAt: lastSeen,
            lastInteractionAt: lastInteractionAt || null,
            userLastSeenAt: storedLastSeen
        };
    });
    users.sort((a, b) => Number(b.isOnline) - Number(a.isOnline)
        || String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || ''))
        || a.name.localeCompare(b.name, 'uk'));
    return {
        online: users,
        users,
        meta: {
            ...meta,
            onlineCount: users.filter(user => user.isOnline).length,
            recentlyActiveCount: 0,
            returned: users.length
        }
    };
}

// ---------- staff_today ----------

/**
 * Classifies a schedule row against the Kyiv clock.
 * Returns { state: 'now'|'later'|'ended'|null, window }.
 */
function classifyShiftRow(row, { today, yesterday, nowMinutes }) {
    const rowDate = dateOnly(row.shift_date || row.date);
    const windows = shiftWindows(row).map(window => ({
        ...window,
        startMinutes: timeToMinutes(window.start),
        endMinutes: timeToMinutes(window.end)
    })).filter(window => window.startMinutes !== null && window.endMinutes !== null);
    if (!windows.length) return { state: null, window: null };
    if (rowDate === yesterday) {
        const overnight = windows.find(window => window.endMinutes <= window.startMinutes && nowMinutes < window.endMinutes);
        return overnight ? { state: 'now', window: overnight } : { state: null, window: null };
    }
    if (rowDate !== today) return { state: null, window: null };
    const current = windows.find(window => (window.endMinutes > window.startMinutes
        ? nowMinutes >= window.startMinutes && nowMinutes < window.endMinutes
        : nowMinutes >= window.startMinutes));
    if (current) return { state: 'now', window: current };
    const next = windows
        .filter(window => window.startMinutes > nowMinutes)
        .sort((a, b) => a.startMinutes - b.startMinutes)[0];
    if (next) return { state: 'later', window: next };
    return { state: 'ended', window: windows[windows.length - 1] };
}

function buildStaffTodayPayload(rows, absentRows, { today, yesterday, nowMinutes, nowTime, onlineUserIds = new Set() }) {
    const byStaff = new Map();
    const rank = { now: 0, later: 1, ended: 2 };
    for (const row of rows) {
        const { state, window } = classifyShiftRow(row, { today, yesterday, nowMinutes });
        if (!state) continue;
        const staffId = Number(row.id);
        const previous = byStaff.get(staffId);
        if (previous && rank[previous.state] <= rank[state]) continue;
        byStaff.set(staffId, {
            id: staffId,
            name: row.name,
            department: row.department || null,
            departmentLabel: departmentLabel(row.department),
            position: row.position || null,
            color: row.color || null,
            status: row.status,
            state,
            shift_start: window.start,
            shift_end: window.end,
            professionKey: window.professionKey || null,
            professionLabel: window.professionLabel || null,
            segments: normalizeSegments(row.segments),
            is_online: row.user_id ? onlineUserIds.has(Number(row.user_id)) : false,
            scheduleHref: scheduleHref(today, staffId)
        });
    }
    const people = [...byStaff.values()];
    const byStart = (a, b) => String(a.shift_start || '').localeCompare(String(b.shift_start || ''))
        || String(a.name || '').localeCompare(String(b.name || ''), 'uk')
        || a.id - b.id;
    const onShift = people.filter(person => person.state === 'now').sort(byStart);
    const laterToday = people.filter(person => person.state === 'later').sort(byStart);
    const endedCount = people.filter(person => person.state === 'ended').length;
    const groupsByDepartment = new Map();
    for (const person of [...onShift, ...laterToday]) {
        const key = person.department || '';
        if (!groupsByDepartment.has(key)) {
            groupsByDepartment.set(key, { department: person.department, label: departmentLabel(person.department), now: [], later: [] });
        }
        groupsByDepartment.get(key)[person.state === 'now' ? 'now' : 'later'].push(person);
    }
    const groups = [...groupsByDepartment.values()]
        .sort((a, b) => (b.now.length - a.now.length) || a.label.localeCompare(b.label, 'uk'));
    return {
        date: today,
        nowTime,
        onShift,
        laterToday,
        groups,
        absent: absentRows,
        counts: {
            now: onShift.length,
            later: laterToday.length,
            ended: endedCount,
            online: onShift.filter(person => person.is_online).length + laterToday.filter(person => person.is_online).length,
            absent: absentRows.length
        },
        href: scheduleHref(today),
        meta: {
            timeZone: KYIV_TIME_ZONE,
            onlineSource: 'presence_interactions',
            onlineWindowMs: presence.ONLINE_WINDOW_MS,
            groupsBy: 'staff.department'
        }
    };
}

async function loadStaffToday({ db, actor, businessScope, now = new Date() }) {
    const { today, nowTime, nowMinutes } = kyivClock(now);
    const yesterday = addCalendarDays(today, -1);
    const shiftParams = [today, yesterday];
    const shiftScope = businessScopeSql(shiftParams, businessScope, 'ss');
    const absenceParams = [today];
    const absenceScope = businessScopeSql(absenceParams, businessScope, 'ss');
    const [shifts, absent, online] = await Promise.all([
        db.query(`
            SELECT s.id, s.name, s.department, s.position, s.color,
                   ss.date::text AS shift_date, ss.shift_start, ss.shift_end, ss.status,
                   ep.user_id,
                   ${SEGMENTS_SQL('ss')} AS segments
            FROM staff_schedule ss
            JOIN staff s ON s.id = ss.staff_id
            LEFT JOIN LATERAL (
                SELECT profile.user_id FROM employee_profiles profile
                WHERE profile.staff_id = s.id AND profile.is_active = true
                ORDER BY profile.id ASC LIMIT 1
            ) ep ON true
            WHERE ss.date::date IN ($1::date, $2::date)
              AND s.is_active = true
              AND ss.status IN ('working', 'remote')
              ${shiftScope}
            ORDER BY s.department, s.name, s.id
        `, shiftParams),
        db.query(`
            SELECT s.name, ss.status FROM staff_schedule ss
            JOIN staff s ON s.id = ss.staff_id
            WHERE ss.date = $1 AND s.is_active = true AND ss.status IN ('sick', 'vacation') ${absenceScope}
            ORDER BY s.name
        `, absenceParams),
        presence.listOnline({ db, actor, businessScope, now: now instanceof Date ? now.getTime() : now })
    ]);
    return buildStaffTodayPayload(shifts.rows, absent.rows, {
        today, yesterday, nowMinutes, nowTime,
        onlineUserIds: new Set(online.map(item => item.userId))
    });
}

// ---------- my_schedule (week) ----------

function normalizeScheduleRow(row) {
    const segments = normalizeSegments(row.segments);
    const date = dateOnly(row.date);
    return {
        date,
        status: row.status || null,
        statusLabel: SCHEDULE_STATUS_LABELS[row.status] || row.status || null,
        start_time: hhmm(row.start_time || row.shift_start),
        end_time: hhmm(row.end_time || row.shift_end),
        note: row.note || null,
        segments,
        professionLabels: [...new Set(segments.map(segment => segment.professionLabel).filter(Boolean))]
    };
}

function buildMyWeekPayload({ today, week, myRows, myStaff, rosterRows }) {
    const mine = new Map();
    for (const row of myRows) {
        const normalized = normalizeScheduleRow(row);
        if (normalized.date && !mine.has(normalized.date)) mine.set(normalized.date, normalized);
    }
    const departments = [...new Set(myStaff.map(row => row.department).filter(Boolean))];
    const rosterByDate = new Map(week.days.map(date => [date, []]));
    for (const row of rosterRows) {
        const date = dateOnly(row.date);
        if (!rosterByDate.has(date)) continue;
        const normalized = normalizeScheduleRow(row);
        rosterByDate.get(date).push({
            staffId: Number(row.staff_id),
            name: row.name,
            department: row.department || null,
            status: normalized.status,
            statusLabel: normalized.statusLabel,
            start: normalized.segments[0]?.start || normalized.start_time,
            end: normalized.segments[normalized.segments.length - 1]?.end || normalized.end_time,
            professionLabels: normalized.professionLabels
        });
    }
    const myStaffId = myStaff.length === 1 ? Number(myStaff[0].id) : null;
    const days = week.days.map((date, index) => ({
        date,
        weekday: WEEKDAY_LABELS[index],
        isToday: date === today,
        isPast: date < today,
        mine: mine.get(date) || null,
        department: rosterByDate.get(date) || [],
        href: scheduleHref(date, myStaffId)
    }));
    return {
        today,
        weekStart: week.weekStart,
        weekEnd: week.weekEnd,
        days,
        // Compatibility with the current renderer: my rows of this week.
        shifts: week.days.map(date => mine.get(date)).filter(Boolean),
        department: departments.length ? {
            keys: departments,
            label: departments.map(departmentLabel).join(', ')
        } : null,
        href: scheduleHref(today, myStaffId),
        meta: {
            timeZone: KYIV_TIME_ZONE,
            view: 'week',
            departmentSource: 'staff.department',
            rosterLimit: DEPARTMENT_ROSTER_LIMIT,
            hasStaffProfile: myStaff.length > 0
        }
    };
}

async function loadMyWeekSchedule({ db, actor, businessScope, now = new Date() }) {
    const { today } = kyivClock(now);
    const week = kyivWeekRange(today);
    const myParams = [actor.id, week.weekStart, week.weekEnd];
    const myScope = businessScopeSql(myParams, businessScope, 'ss');
    const [myRows, myStaff] = await Promise.all([
        db.query(`
            SELECT ss.staff_id, ss.date::text AS date, ss.status,
                   ss.shift_start AS start_time, ss.shift_end AS end_time, ss.note,
                   ${SEGMENTS_SQL('ss')} AS segments
            FROM staff_schedule ss
            JOIN employee_profiles ep ON ep.staff_id = ss.staff_id AND ep.is_active IS DISTINCT FROM false
            WHERE ep.user_id = $1 AND ss.date::date BETWEEN $2::date AND $3::date ${myScope}
            ORDER BY ss.date ASC
        `, myParams),
        db.query(`
            SELECT s.id, s.department
            FROM employee_profiles ep
            JOIN staff s ON s.id = ep.staff_id AND s.is_active IS TRUE
            WHERE ep.user_id = $1 AND ep.is_active IS DISTINCT FROM false
            ORDER BY s.id
        `, [actor.id])
    ]);
    const departments = [...new Set(myStaff.rows.map(row => row.department).filter(Boolean))];
    let rosterRows = [];
    if (departments.length) {
        const rosterParams = [departments, week.weekStart, week.weekEnd, myStaff.rows.map(row => Number(row.id)), DEPARTMENT_ROSTER_LIMIT];
        const rosterScope = businessScopeSql(rosterParams, businessScope, 'ss');
        const roster = await db.query(`
            SELECT s.id AS staff_id, s.name, s.department, ss.date::text AS date, ss.status,
                   ss.shift_start AS start_time, ss.shift_end AS end_time,
                   ${SEGMENTS_SQL('ss')} AS segments
            FROM staff_schedule ss
            JOIN staff s ON s.id = ss.staff_id
            WHERE s.is_active IS TRUE
              AND s.department = ANY($1::text[])
              AND ss.date::date BETWEEN $2::date AND $3::date
              AND ss.status IN ('working', 'remote')
              AND NOT (s.id = ANY($4::int[]))
              ${rosterScope}
            ORDER BY ss.date ASC, ss.shift_start ASC NULLS LAST, s.name ASC, s.id ASC
            LIMIT $5
        `, rosterParams);
        rosterRows = roster.rows;
    }
    return buildMyWeekPayload({ today, week, myRows: myRows.rows, myStaff: myStaff.rows, rosterRows });
}

// ---------- nearest_event: booking start minutes ----------

/** Minutes after midnight of a booking's start; NULL for malformed times (never fails the query). */
function bookingStartMinutesSql(alias = 'b') {
    if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('Invalid booking SQL alias');
    return `CASE
        WHEN LEFT(BTRIM(COALESCE(${alias}.time::text, '')), 5) ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        THEN EXTRACT(HOUR FROM LEFT(BTRIM(${alias}.time::text), 5)::time)::int * 60
           + EXTRACT(MINUTE FROM LEFT(BTRIM(${alias}.time::text), 5)::time)::int
        ELSE NULL
    END`;
}

// ---------- nearest_event: afisha ----------

// Afisha is park-only: the park is the default timeline business (services/timelineContext.js).
const AFISHA_CONTEXT = DEFAULT_BUSINESS_CONTEXT || 'event_genix';

/**
 * Next afisha events of the day (park only), read-only. Running events are kept.
 * Returns null outside the park business.
 */
async function loadAfishaForDay({ db, businessScope, date, nowMinutes, limit = 3 }) {
    if ((businessScope?.activeContext || AFISHA_CONTEXT) !== AFISHA_CONTEXT) return null;
    const result = await db.query(`
        SELECT a.id, a.date, a.time, a.title, a.duration, a.type
        FROM afisha a
        WHERE a.date = $1
          AND LEFT(BTRIM(COALESCE(a.time::text, '')), 5) ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          AND (EXTRACT(HOUR FROM LEFT(BTRIM(a.time::text), 5)::time)::int * 60
               + EXTRACT(MINUTE FROM LEFT(BTRIM(a.time::text), 5)::time)::int
               + GREATEST(COALESCE(a.duration, 60), 1)) > $2
        ORDER BY LEFT(BTRIM(a.time::text), 5)::time ASC, a.id ASC
        LIMIT $3
    `, [date, nowMinutes, Math.max(1, Math.min(Number(limit) || 3, 10))]);
    return {
        date,
        events: result.rows.map(row => {
            const time = hhmm(row.time);
            const start = timeToMinutes(time);
            return {
                id: row.id,
                time,
                title: row.title,
                duration: Number(row.duration) || 60,
                type: row.type || 'event',
                running: start !== null && start <= nowMinutes,
                href: `/?date=${date}`
            };
        }),
        source: 'afisha'
    };
}

module.exports = {
    DEPARTMENT_LABELS,
    PROFESSION_LABELS,
    SEGMENTS_SQL,
    TEAM_ONLINE_REFRESH_MS,
    addCalendarDays,
    bookingStartMinutesSql,
    buildMyWeekPayload,
    buildStaffTodayPayload,
    classifyShiftRow,
    departmentLabel,
    kyivClock,
    kyivWeekRange,
    loadAfishaForDay,
    loadMyWeekSchedule,
    loadStaffToday,
    loadTeamOnline,
    professionLabel,
    scheduleHref
};
