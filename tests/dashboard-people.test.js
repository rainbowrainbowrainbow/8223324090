'use strict';

// Dashboard people/time widgets: D-08 (my week), D-09 (staff today), Kyiv week boundaries and DST.
const test = require('node:test');
const assert = require('node:assert/strict');

const people = require('../services/dashboardPeople');
const presence = require('../services/presence');

const PARK = { activeContext: 'event_genix', selectedContexts: ['event_genix'] };

function legacyActor(overrides = {}) {
    return { id: 7, role: 'animator', businessMembershipAccess: { configured: false, membershipEnabled: false }, ...overrides };
}

test.beforeEach(() => presence.resetPresenceForTest());

test('Kyiv week is Monday..Sunday, including Sunday itself and Monday itself', () => {
    assert.deepEqual(people.kyivWeekRange('2026-12-13'), {
        weekStart: '2026-12-07', weekEnd: '2026-12-13',
        days: ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']
    });
    assert.equal(people.kyivWeekRange('2026-12-14').weekStart, '2026-12-14');
    assert.equal(people.kyivWeekRange('2026-12-14').weekEnd, '2026-12-20');
    assert.equal(people.kyivWeekRange('2027-01-01').weekStart, '2026-12-28');
});

test('week boundaries survive both DST transitions', () => {
    // 2026-03-29 (Sunday) clocks go forward; 2026-10-25 (Sunday) clocks go back.
    assert.deepEqual(people.kyivWeekRange('2026-03-29').days.slice(-2), ['2026-03-28', '2026-03-29']);
    assert.equal(people.kyivWeekRange('2026-03-30').weekStart, '2026-03-30');
    assert.deepEqual(people.kyivWeekRange('2026-10-25').days.slice(-2), ['2026-10-24', '2026-10-25']);
    assert.equal(people.kyivWeekRange('2026-10-26').weekStart, '2026-10-26');
});

test('Kyiv clock decides the day: Sunday 23:30 UTC is already Monday in Kyiv', () => {
    // Winter (UTC+2): 2026-12-13 22:30Z = Monday 00:30 Kyiv.
    assert.equal(people.kyivClock(new Date('2026-12-13T22:30:00Z')).today, '2026-12-14');
    assert.equal(people.kyivClock(new Date('2026-12-13T21:59:00Z')).today, '2026-12-13');
    // Summer (UTC+3): 2026-03-29 21:00Z = Monday 00:00 Kyiv.
    assert.equal(people.kyivClock(new Date('2026-03-29T21:00:00Z')).today, '2026-03-30');
    assert.equal(people.kyivClock(new Date('2026-10-25T01:00:00Z')).nowMinutes, 3 * 60);
});

test('profession labels are Ukrainian and never fall back to a raw key', () => {
    assert.equal(people.professionLabel('art_director'), 'Арт-директор');
    assert.equal(people.professionLabel('art_director', 'Артдиректор парку'), 'Артдиректор парку');
    assert.equal(people.professionLabel('unknown_profession_key'), null);
    assert.equal(people.departmentLabel('animators'), 'Аніматори');
    assert.equal(people.departmentLabel(''), 'Інше');
});

const CLOCK = { today: '2026-12-12', yesterday: '2026-12-11', nowMinutes: 10 * 60 };

test('shift classification: now, later today, ended, overnight from yesterday, legacy window', () => {
    const seg = (start, end) => [{ id: 1, professionKey: 'animator', start, end }];
    assert.equal(people.classifyShiftRow({ shift_date: '2026-12-12', segments: seg('09:00', '17:00') }, CLOCK).state, 'now');
    assert.equal(people.classifyShiftRow({ shift_date: '2026-12-12', segments: seg('15:00', '20:00') }, CLOCK).state, 'later');
    assert.equal(people.classifyShiftRow({ shift_date: '2026-12-12', segments: seg('06:00', '09:00') }, CLOCK).state, 'ended');
    assert.equal(people.classifyShiftRow({ shift_date: '2026-12-12', segments: seg('10:00', '10:30') }, CLOCK).state, 'now', 'start minute is inclusive');
    assert.equal(people.classifyShiftRow({ shift_date: '2026-12-12', segments: seg('08:00', '10:00') }, CLOCK).state, 'ended', 'end minute is exclusive');
    assert.equal(people.classifyShiftRow({ shift_date: '2026-12-11', segments: seg('22:00', '11:00') }, CLOCK).state, 'now');
    assert.equal(people.classifyShiftRow({ shift_date: '2026-12-11', segments: seg('22:00', '06:00') }, CLOCK).state, null);
    assert.equal(people.classifyShiftRow({ shift_date: '2026-12-11', segments: seg('09:00', '18:00') }, CLOCK).state, null);
    assert.equal(people.classifyShiftRow({ shift_date: '2026-12-12', segments: [], shift_start: '12:00', shift_end: '18:00' }, CLOCK).state, 'later');
    assert.equal(people.classifyShiftRow({ shift_date: '2026-12-12', segments: [] }, CLOCK).state, null);
    // A split shift between its two segments is "later", with the next segment's window.
    const split = people.classifyShiftRow({ shift_date: '2026-12-12', segments: [
        { start: '07:00', end: '09:00' }, { start: '13:00', end: '18:00' }
    ] }, CLOCK);
    assert.equal(split.state, 'later');
    assert.equal(split.window.start, '13:00');
});

test('staff today groups now/later by department, sorts by start and marks presence online', () => {
    const rows = [
        { id: 1, name: 'Оля', department: 'animators', shift_date: '2026-12-12', status: 'working', user_id: 101,
            segments: [{ id: 1, professionKey: 'animator', start: '09:00', end: '17:00' }] },
        { id: 2, name: 'Богдан', department: 'animators', shift_date: '2026-12-12', status: 'working', user_id: 102,
            segments: [{ id: 2, professionKey: 'animator', start: '15:00', end: '21:00' }] },
        { id: 3, name: 'Ірина', department: 'cafe', shift_date: '2026-12-12', status: 'working', user_id: null,
            segments: [{ id: 3, professionKey: 'barista', professionTitle: 'Бариста', start: '08:00', end: '12:00' }] },
        { id: 4, name: 'Нічна', department: 'security', shift_date: '2026-12-11', status: 'working', user_id: 104,
            segments: [{ id: 4, professionKey: 'security', start: '20:00', end: '08:00' }] },
        { id: 5, name: 'Ранкова', department: 'cafe', shift_date: '2026-12-12', status: 'working',
            segments: [{ id: 5, start: '06:00', end: '09:00' }] }
    ];
    const payload = people.buildStaffTodayPayload(rows, [{ name: 'Хвора', status: 'sick' }], {
        ...CLOCK, nowTime: '10:00:00', onlineUserIds: new Set([101, 104])
    });
    assert.deepEqual(payload.onShift.map(p => p.name), ['Ірина', 'Оля']);
    assert.deepEqual(payload.laterToday.map(p => p.name), ['Богдан']);
    assert.equal(payload.counts.ended, 1);
    assert.equal(payload.counts.now, 2);
    assert.equal(payload.counts.online, 1, 'Оля online; the night guard from yesterday ended at 08:00');
    assert.equal(payload.onShift.find(p => p.name === 'Оля').is_online, true);
    assert.equal(payload.onShift.find(p => p.name === 'Ірина').is_online, false);
    assert.equal(payload.onShift.find(p => p.name === 'Ірина').professionLabel, 'Бариста');
    assert.equal(payload.onShift.find(p => p.name === 'Оля').shift_start, '09:00');
    const animators = payload.groups.find(group => group.department === 'animators');
    assert.equal(animators.label, 'Аніматори');
    assert.deepEqual(animators.now.map(p => p.name), ['Оля']);
    assert.deepEqual(animators.later.map(p => p.name), ['Богдан']);
    assert.equal(payload.absent.length, 1);
    assert.equal(payload.href, '/staff?scheduleDate=2026-12-12');
    assert.equal(payload.meta.onlineSource, 'presence_interactions');
});

test('loadStaffToday reads both days, scopes by business and takes online from presence', async () => {
    const queries = [];
    presence.recordInteraction(101);
    const db = {
        query: async (sql, params = []) => {
            const text = String(sql).replace(/\s+/g, ' ');
            queries.push({ text, params });
            if (/SELECT u\.id FROM users u/.test(text)) return { rows: [{ id: 101 }] };
            if (/ss\.status IN \('working', 'remote'\)/.test(text)) {
                return { rows: [{ id: 1, name: 'Оля', department: 'animators', shift_date: params[0], status: 'working', user_id: 101,
                    segments: [{ id: 1, start: '00:00', end: '00:00' }] }] };
            }
            if (/ss\.status IN \('sick', 'vacation'\)/.test(text)) return { rows: [] };
            throw new Error(`Unexpected query: ${text}`);
        }
    };
    const payload = await people.loadStaffToday({ db, actor: legacyActor({ role: 'manager' }), businessScope: PARK });
    assert.equal(payload.onShift.length, 1);
    assert.equal(payload.onShift[0].is_online, true);
    const shiftQuery = queries.find(query => /ss\.status IN \('working', 'remote'\)/.test(query.text));
    assert.match(shiftQuery.text, /ss\.date::date IN \(\$1::date, \$2::date\)/);
    assert.match(shiftQuery.text, /COALESCE\(ss\.business_context, 'event_genix'\) = \$3/);
    assert.equal(shiftQuery.params[2], 'event_genix');
});

function weekDb({ myStaff = [{ id: 11, department: 'animators' }], myRows = [], rosterRows = [] } = {}) {
    const queries = [];
    return {
        queries,
        query: async (sql, params = []) => {
            const text = String(sql).replace(/\s+/g, ' ');
            queries.push({ text, params });
            if (/JOIN employee_profiles ep ON ep\.staff_id = ss\.staff_id/.test(text)) return { rows: myRows };
            if (/SELECT s\.id, s\.department FROM employee_profiles ep/.test(text)) return { rows: myStaff };
            if (/s\.department = ANY\(\$1::text\[\]\)/.test(text)) return { rows: rosterRows };
            throw new Error(`Unexpected query: ${text}`);
        }
    };
}

test('my week: Mon–Sun Kyiv with my shifts, my department roster, Ukrainian labels and schedule links', async () => {
    const db = weekDb({
        myRows: [
            { staff_id: 11, date: '2026-12-08', status: 'working', start_time: '10:00', end_time: '14:00',
                segments: [{ id: 1, professionKey: 'art_director', start: '10:00', end: '14:00' }] },
            { staff_id: 11, date: '2026-12-13', status: 'dayoff', segments: [] }
        ],
        rosterRows: [
            { staff_id: 12, name: 'Марко', department: 'animators', date: '2026-12-12', status: 'working',
                start_time: '09:00', end_time: '18:00', segments: [{ id: 5, professionKey: 'animator', start: '09:00', end: '18:00' }] },
            { staff_id: 13, name: 'Поза тижнем', department: 'animators', date: '2026-12-20', status: 'working', segments: [] }
        ]
    });
    // Saturday 2026-12-12 12:00 Kyiv.
    const payload = await people.loadMyWeekSchedule({ db, actor: legacyActor(), businessScope: PARK, now: new Date('2026-12-12T10:00:00Z') });
    assert.equal(payload.weekStart, '2026-12-07');
    assert.equal(payload.weekEnd, '2026-12-13');
    assert.equal(payload.days.length, 7);
    assert.deepEqual(payload.days.map(day => day.weekday), ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд']);
    assert.equal(payload.days[5].isToday, true);
    assert.equal(payload.days[1].mine.segments[0].professionLabel, 'Арт-директор');
    assert.equal(payload.days[1].mine.segments[0].professionKey, 'art_director');
    assert.equal(payload.days[6].mine.statusLabel, 'Вихідний');
    assert.deepEqual(payload.days[5].department.map(person => person.name), ['Марко']);
    assert.deepEqual(payload.days[5].department[0].professionLabels, ['Аніматор']);
    assert.equal(payload.days.flatMap(day => day.department).length, 1, 'rows outside the week are ignored');
    assert.equal(payload.department.label, 'Аніматори');
    assert.equal(payload.days[1].href, '/staff?scheduleDate=2026-12-08&scheduleStaff=11');
    assert.equal(payload.href, '/staff?scheduleDate=2026-12-12&scheduleStaff=11');
    assert.equal(payload.shifts.length, 2, 'compatibility list keeps my rows of this week');
    assert.equal(JSON.stringify(payload).includes('· art_director'), false);

    const mine = db.queries.find(query => /JOIN employee_profiles ep ON ep\.staff_id = ss\.staff_id/.test(query.text));
    assert.deepEqual(mine.params.slice(0, 3), [7, '2026-12-07', '2026-12-13']);
    assert.match(mine.text, /ss\.date::date BETWEEN \$2::date AND \$3::date/);
    const roster = db.queries.find(query => /s\.department = ANY/.test(query.text));
    assert.deepEqual(roster.params.slice(0, 4), [['animators'], '2026-12-07', '2026-12-13', [11]]);
    assert.match(roster.text, /NOT \(s\.id = ANY\(\$4::int\[\]\)\)/, 'I am not listed in my own department roster');
    assert.match(roster.text, /COALESCE\(ss\.business_context, 'event_genix'\) = \$6/, 'roster is scoped to the active business');
    assert.match(roster.text, /ss\.status IN \('working', 'remote'\)/);
});

test('my week on Sunday night and Monday morning picks the right week', async () => {
    const sunday = await people.loadMyWeekSchedule({ db: weekDb(), actor: legacyActor(), businessScope: PARK, now: new Date('2026-12-13T21:30:00Z') });
    assert.equal(sunday.weekStart, '2026-12-07', 'Sunday 23:30 Kyiv is still the old week');
    const monday = await people.loadMyWeekSchedule({ db: weekDb(), actor: legacyActor(), businessScope: PARK, now: new Date('2026-12-13T22:30:00Z') });
    assert.equal(monday.weekStart, '2026-12-14', 'Monday 00:30 Kyiv starts a new week');
});

test('no department roster query without a staff department', async () => {
    const db = weekDb({ myStaff: [{ id: 11, department: null }] });
    const payload = await people.loadMyWeekSchedule({ db, actor: legacyActor(), businessScope: PARK });
    assert.equal(payload.department, null);
    assert.equal(db.queries.some(query => /s\.department = ANY/.test(query.text)), false);
    assert.ok(payload.days.every(day => day.department.length === 0));
});

test('team_online history lists only active-business members and never marks polling as recent', async () => {
    const queries = [];
    const db = {
        query: async (sql, params = []) => {
            const text = String(sql).replace(/\s+/g, ' ');
            queries.push({ text, params });
            return { rows: [
                { id: 2, username: 'b', name: 'Bee', role: 'admin', user_last_seen_at: new Date().toISOString() },
                { id: 3, username: 'c', name: 'Cee', role: 'admin', user_last_seen_at: null }
            ] };
        }
    };
    const payload = await people.loadTeamOnline({ db, actor: legacyActor({ role: 'creator' }), businessScope: { activeContext: 'dar' }, scope: 'history', limit: 500 });
    assert.equal(payload.meta.scope, 'history');
    assert.equal(payload.meta.limit, 80);
    assert.equal(payload.meta.businessContext, 'dar');
    assert.equal(payload.users.every(user => user.recentlyActive === false && user.isOnline === false), true);
    assert.match(queries[0].text, /\$4::text = ANY\(COALESCE\(u\.business_contexts/);
    assert.deepEqual(queries[0].params, [[], 80, true, 'dar']);
});
