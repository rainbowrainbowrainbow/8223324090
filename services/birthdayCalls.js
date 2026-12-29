'use strict';

/**
 * Call queue before a child's birthday (docs/specs/repeat-sales-calls.md).
 *
 * The queue is computed from the children, the saved answers and the bookings each time
 * it is read; reading changes nothing. A family is one call, also when it has several cards
 * with the same phone (services/customerFamily.js). Inside it an "entry" is one
 * child, or several rows that may be the same child and therefore share one answer.
 */

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { birthdayChildrenSql, activeBirthdayChildSql } = require('./customerBirthdaySegments');
const { ageOnDate, birthdayInYear, daysUntilBirthday, daysUntilBirthdaySql, kyivDate } = require('./birthdayDates');
const { childIdentityName } = require('./customerChildren');
const { lessonBookingSql } = require('./educationLessonBooking');
const { familyPhoneSql, familyCardsSql, sameBusinessSql, findFamily } = require('./customerFamily');

const BIRTHDAY_CALLS_CONTEXT = DEFAULT_BUSINESS_CONTEXT;
const ENABLED_KEY = 'birthday_calls_enabled';
const LEAD_DAYS_KEY = 'birthday_calls_lead_days';
const DEFAULT_LEAD_DAYS = 30;
const LEAD_DAYS_RANGE = Object.freeze({ min: 14, max: 60 });
// Fewer days left: only the 7-day Telegram reminder.
const MIN_DAYS_TO_ENTER = 7;
// Siblings with birthdays closer than this share one call.
const SHARED_CALL_DAYS = 14;
// A party this close to the birthday is the birthday party.
const PARTY_WINDOW_DAYS = 30;
const CREDIT_DAYS = 60;
const MAX_ATTEMPTS = 3;
const LIST_LIMIT = 100;
// Every letter in both cases: the database may not know Cyrillic case.
const anyCase = word => [...word].map(char => `[${char === 'і' ? 'іiІI' : char + char.toUpperCase()}]`).join('');
const oneOf = words => `(${words.map(anyCase).join('|')})`;
const NOT_WORDS = '[0-9[:space:]\u00a0.,:;()+–—/\\\\-]';
const DURATION = oneOf(['годинами', 'година', 'години', 'годину', 'годин', 'год', 'г', 'хвилина', 'хвилини', 'хвилину', 'хвилин', 'хв']);
// The whole name is the game zone and, at most, how long: "Ігрова зона", "Ігрова кімната, 2 години".
const GAME_ZONE_NAME = `^${NOT_WORDS}*(${DURATION}${NOT_WORDS}+)?${anyCase('ігров')}${oneOf(['а', 'у', 'ої', 'ій'])}[[:space:]\u00a0]+`
    + `(${anyCase('зон')}${oneOf(['а', 'у', 'и', 'і'])}|${anyCase('кімнат')}${oneOf(['а', 'у', 'и', 'і'])})(${NOT_WORDS}+${DURATION})*${NOT_WORDS}*$`;

const RESULTS = Object.freeze(['booked', 'thinking', 'no_answer', 'refused', 'wrong_number']);
const TALK_RESULTS = Object.freeze(['booked', 'thinking', 'refused']);
const REFUSAL_REASONS = Object.freeze({
    vacation: 'Їдуть у відпустку',
    at_home: 'Святкують удома',
    expensive: 'Дорого',
    other_place: 'Обрали інше місце',
    not_said: 'Не сказали'
});
// The strictest answer wins when several records describe one child.
const STATUS_STRENGTH = Object.freeze({ refused: 5, closed: 4, booked: 3, thinking: 2, open: 1 });

class BirthdayCallError extends Error {
    constructor(message, status = 400, code = 'BIRTHDAY_CALL_INVALID') {
        super(message);
        this.name = 'BirthdayCallError';
        this.status = status;
        this.code = code;
    }
}

const dayNumber = date => Math.round(Date.parse(`${String(date).slice(0, 10)}T00:00:00Z`) / 86400000);
const addDays = (date, days) => new Date((dayNumber(date) + days) * 86400000).toISOString().slice(0, 10);
const daysBetween = (from, to) => dayNumber(to) - dayNumber(from);
const isDate = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) && addDays(value, 0) === value;

function nextBirthday(birthday, today) {
    return addDays(today, daysUntilBirthday(birthday, today));
}

// ---------------------------------------------------------------- settings

async function loadBirthdayCallSettings(query) {
    const { rows } = await query.query('SELECT key, value FROM settings WHERE key = ANY($1::text[])', [[ENABLED_KEY, LEAD_DAYS_KEY]]);
    const stored = Object.fromEntries(rows.map(row => [row.key, row.value]));
    const leadDays = Number(stored[LEAD_DAYS_KEY]);
    return {
        enabled: stored[ENABLED_KEY] === 'true',
        leadDays: Number.isInteger(leadDays) && leadDays >= LEAD_DAYS_RANGE.min && leadDays <= LEAD_DAYS_RANGE.max
            ? leadDays : DEFAULT_LEAD_DAYS
    };
}

async function saveBirthdayCallSettings(query, { enabled, leadDays }) {
    if (typeof enabled !== 'boolean') throw new BirthdayCallError('Вкажіть, чи ввімкнути дзвінки.');
    if (!Number.isInteger(leadDays) || leadDays < LEAD_DAYS_RANGE.min || leadDays > LEAD_DAYS_RANGE.max) {
        throw new BirthdayCallError(`Кількість днів має бути від ${LEAD_DAYS_RANGE.min} до ${LEAD_DAYS_RANGE.max}.`);
    }
    await query.query(
        `INSERT INTO settings (key, value) VALUES ($1, $2), ($3, $4)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [ENABLED_KEY, String(enabled), LEAD_DAYS_KEY, String(leadDays)]
    );
    return { enabled, leadDays };
}

// ---------------------------------------------------------------- reading

async function loadRows(query, { businessContext, today, leadDays, family }) {
    const params = [businessContext, today, leadDays + SHARED_CALL_DAYS];
    // One family that is already known needs only its own cards.
    const cards = family ? `SELECT id, name, phone, instagram, $${params.push(family.key)}::text AS family FROM customers c
            WHERE ${sameBusinessSql('c', '$1')} AND archived_at IS NULL AND id = ANY($${params.push(family.customerIds)}::int[])`
        : `SELECT * FROM (${familyCardsSql('$1')}) every WHERE archived_at IS NULL`;
    const { rows } = await query.query(
        `WITH cards AS MATERIALIZED (
            ${cards}
         ), kids AS MATERIALIZED (
            SELECT cards.family, c.id AS customer_id, bd.id AS child_id, bd.name, bd.birthday, bd.sort_order,
                   ${daysUntilBirthdaySql('bd.birthday', '$2::date')} AS days_left
            FROM cards JOIN customers c ON c.id = cards.id JOIN LATERAL (${birthdayChildrenSql('c')}) bd ON TRUE
         )
         SELECT cards.family, cards.id AS customer_id, cards.name AS customer_name, cards.phone, cards.instagram,
                kids.child_id, kids.name, kids.birthday::text AS birthday,
                COALESCE(cc.source_payload->>'missing_in_source', 'false') = 'true' AS missing_in_source
         FROM cards
         LEFT JOIN kids ON kids.customer_id = cards.id
         LEFT JOIN customer_children cc ON cc.id = kids.child_id
         WHERE cards.family IN (SELECT family FROM kids WHERE days_left < $3)
         ORDER BY cards.id, kids.sort_order, kids.child_id`,
        params
    );
    const children = rows.filter(row => row.birthday);
    const ids = [...new Set(rows.map(row => Number(row.customer_id)))];
    if (!ids.length) return { rows, children, undated: [], calls: [], events: [], bookings: [], optouts: [], visits: [] };
    const scope = [businessContext, ids];
    const [undated, calls, events, bookings, optouts, visits] = [
        await query.query(
            `SELECT cc.customer_id, cc.name FROM customer_children cc
             WHERE cc.business_context = $1 AND cc.customer_id = ANY($2::int[]) AND cc.birthday IS NULL
               AND NULLIF(BTRIM(cc.name), '') IS NOT NULL AND ${activeBirthdayChildSql('cc')}`, scope),
        await query.query(
            `SELECT id, customer_id, child_id, child_name, child_birthday::text AS child_birthday, birthday_on::text AS birthday_on,
                    birthday_year, temperature, status, attempts, next_call_on::text AS next_call_on, refusal_reason
             FROM birthday_calls
             WHERE business_context = $1 AND customer_id = ANY($2::int[]) AND birthday_year >= EXTRACT(YEAR FROM $3::date)
             ORDER BY id`, [...scope, today]),
        await query.query(
            `SELECT e.id, e.call_id, e.result, e.call_day::text AS call_day, e.callback_on::text AS callback_on, e.refusal_reason,
                    e.actor_name, e.created_at, k.customer_id, k.child_name
             FROM birthday_call_events e JOIN birthday_calls k ON k.id = e.call_id
             WHERE k.business_context = $1 AND k.customer_id = ANY($2::int[])
             ORDER BY e.id`, scope),
        await query.query(
            `SELECT b.id, b.customer_id, NULLIF(BTRIM(b.date), '')::date::text AS date, b.program_name,
                    link.child_id, link.child_name, link.child_birthday::text AS child_birthday, link.is_birthday
             FROM bookings b
             LEFT JOIN booking_children link ON link.booking_id = b.id AND link.business_context = $1 AND link.customer_id = b.customer_id
             WHERE b.customer_id = ANY($2::int[]) AND ${partySql('b', '$1')}
               AND NULLIF(BTRIM(b.date), '')::date >= $3::date - ${PARTY_WINDOW_DAYS}
             ORDER BY b.date, b.id`, [...scope, today]),
        await query.query(
            // An archived card of the family still says "never call".
            `SELECT DISTINCT o.customer_id, ${familyPhoneSql('c')} AS family
             FROM customer_call_optouts o JOIN customers c ON c.id = o.customer_id WHERE o.business_context = $1`, [businessContext]),
        await query.query(
            `SELECT b.customer_id, COUNT(DISTINCT b.date)::int AS count, MAX(NULLIF(BTRIM(b.date), '')::date)::text AS last_date,
                    (ARRAY_AGG(b.program_name ORDER BY b.date DESC, b.id))[1] AS last_program
             FROM bookings b
             WHERE b.customer_id = ANY($2::int[]) AND ${partySql('b', '$1')} AND LOWER(BTRIM(b.status)) = 'confirmed'
               AND NULLIF(BTRIM(b.date), '')::date < $3::date
             GROUP BY b.customer_id`, [...scope, today])
    ].map(result => result.rows);
    return { rows, children, undated, calls, events, bookings, optouts, visits };
}

/**
 * What counts as a party, for the queue, for "warm" and for the results: a root booking that
 * still stands and is neither a lesson nor a plain game zone visit. A visit has no code of its own in bookings,
 * only the name typed by a manager; with a menu or with anything else attached it is a party.
 * Either is a party when a person marked whose birthday it is. A lesson is one also when another catalog program is
 * attached. A second teacher repeats the program of the lesson, an extra host is not a program.
 */
function partySql(alias, contextParam) {
    const visit = row => `COALESCE(${row}.program_name, '') ~ '${GAME_ZONE_NAME}'`;
    const attached = `SELECT 1 FROM bookings part WHERE part.linked_to = ${alias}.id
                AND LOWER(BTRIM(part.status)) IN ('confirmed', 'preliminary') AND NOT ${visit('part')}`;
    const marked = `EXISTS (SELECT 1 FROM booking_children marked WHERE marked.booking_id = ${alias}.id AND marked.is_birthday
                AND marked.business_context = ${contextParam} AND marked.customer_id = ${alias}.customer_id)`;
    return `LOWER(BTRIM(${alias}.status)) IN ('confirmed', 'preliminary') AND NULLIF(BTRIM(${alias}.linked_to), '') IS NULL
        AND ${sameBusinessSql(alias, contextParam)}
        AND (${marked} OR ((NOT (${lessonBookingSql(alias)})
            OR EXISTS (${attached} AND NULLIF(BTRIM(part.program_id), '') IS NOT NULL AND part.program_id <> 'anim_extra'
                AND part.program_id IS DISTINCT FROM ${alias}.program_id AND ${sameBusinessSql('part', contextParam)}
                AND NOT (${lessonBookingSql('part')})))
        AND NOT (${visit(alias)} AND COALESCE(UPPER(BTRIM(${alias}.program_code)), '') <> 'KITCHEN'
            AND COALESCE(${alias}.extra_data #>> '{bookingWorkspace,scenario}', '') NOT IN ('kitchen_only', 'event_kitchen')
            AND NOT EXISTS (${attached}))))`;
}

/** One family has one party a day, however many bookings (animation, kitchen, room) it takes. */
function groupParties(bookings) {
    const parties = new Map();
    for (const row of bookings) {
        if (!parties.has(row.date)) {
            parties.set(row.date, { bookingId: row.id, date: row.date, program: row.program_name || null, notBirthday: false, links: [] });
        }
        const party = parties.get(row.date);
        if (row.is_birthday === false) party.notBirthday = true;
        else if (row.is_birthday) {
            party.links.push({ childId: Number(row.child_id) || null, name: row.child_name, birthday: row.child_birthday });
        }
    }
    return [...parties.values()];
}

/**
 * Rows that may be one child share one answer: the same name on the same birthday, a row
 * without a name, or a row its lead no longer lists. Different names may be twins.
 */
function groupEntries(rows, today) {
    const byBirthday = Map.groupBy(rows, row => row.birthday);
    const entries = [];
    for (const [birthday, group] of byBirthday) {
        const unclear = group.length > 1 && group.some(row => row.missing_in_source || !childIdentityName(row));
        const people = Map.groupBy(group, row => (unclear ? '' : childIdentityName(row)));
        for (const sameChild of people.values()) {
            const children = sameChild.map(row => ({
                id: Number(row.child_id) || null, customerId: Number(row.customer_id), name: row.name || null, missing: row.missing_in_source === true
            }));
            const names = [...new Map(children.filter(child => child.name)
                .map(child => [childIdentityName(child), child.name])).values()];
            const birthdayOn = nextBirthday(birthday, today);
            entries.push({
                key: children.map(child => child.id || `card${child.customerId}`).join('-'),
                children, names, sameChild: names.length > 1,
                birthday, birthdayOn, daysLeft: daysBetween(today, birthdayOn),
                turns: ageOnDate(birthday, birthdayOn)
            });
        }
    }
    return entries.sort((a, b) => a.daysLeft - b.daysLeft || a.key.localeCompare(b.key, 'en', { numeric: true }));
}

/**
 * A record whose child row is gone still answers for the child that replaced it: by name
 * first, otherwise for whoever has no record of their own.
 */
function assignCalls(entries, calls) {
    for (const entry of entries) {
        const ids = new Set(entry.children.map(child => child.id).filter(Boolean));
        entry.calls = calls.filter(call => call.child_id && ids.has(Number(call.child_id))
            && Number(call.birthday_year) === Number(entry.birthdayOn.slice(0, 4)));
    }
    for (const orphan of calls.filter(call => !call.child_id)) {
        const same = entries.filter(entry => entry.birthday === orphan.child_birthday
            && Number(orphan.birthday_year) === Number(entry.birthdayOn.slice(0, 4)));
        const named = same.filter(entry => entry.names.some(name => childIdentityName({ name }) === childIdentityName({ name: orphan.child_name })));
        for (const entry of named.length ? named : same.filter(item => !item.calls.some(call => call.child_id))) entry.calls.push(orphan);
    }
}

function strictestCall(calls) {
    return calls.slice().sort((a, b) => STATUS_STRENGTH[b.status] - STATUS_STRENGTH[a.status]
        || String(b.next_call_on || '').localeCompare(String(a.next_call_on || '')) || Number(a.id) - Number(b.id))[0] || null;
}

function buildFamilies(data, { today, leadDays }) {
    const byCard = Object.fromEntries(['undated', 'calls', 'events', 'bookings', 'visits']
        .map(name => [name, Map.groupBy(data[name], row => Number(row.customer_id))]));
    const optouts = new Set(data.optouts.flatMap(row => [Number(row.customer_id), row.family]).filter(Boolean));
    const children = Map.groupBy(data.children, row => row.family);
    return [...Map.groupBy(data.rows, row => row.family)].map(([key, rows]) => {
        const cards = [...new Map(rows.map(row => [Number(row.customer_id), {
            customerId: Number(row.customer_id), name: row.customer_name, phone: row.phone || null, instagram: row.instagram || null
        }])).values()];
        const of = name => cards.flatMap(card => byCard[name].get(card.customerId) || []);
        // The card with the latest party speaks for the family; without parties, the oldest card.
        const visits = of('visits').sort((a, b) => b.last_date.localeCompare(a.last_date))[0];
        const main = cards.find(card => card.customerId === Number(visits?.customer_id)) || cards[0];
        const parties = groupParties(of('bookings'));
        const entries = groupEntries(children.get(key) || [], today);
        const events = of('events').sort((a, b) => Number(a.id) - Number(b.id));
        const dated = new Set(entries.flatMap(entry => entry.names.map(name => childIdentityName({ name }))));
        const onlyChild = entries.length + new Set(of('undated').map(childIdentityName).filter(name => !dated.has(name))).size === 1;
        assignCalls(entries, of('calls'));
        for (const entry of entries) {
            const call = strictestCall(entry.calls);
            const callIds = new Set(entry.calls.map(item => String(item.id)));
            const nearby = parties.filter(party => !party.notBirthday
                && Math.abs(daysBetween(party.date, entry.birthdayOn)) <= PARTY_WINDOW_DAYS);
            const isLinked = party => party.links.some(link => (link.childId
                ? entry.children.some(child => child.id === link.childId)
                : link.birthday === entry.birthday && (entry.names.some(name => childIdentityName({ name }) === childIdentityName(link))
                    || entries.filter(other => other.birthday === entry.birthday).length === 1)));
            entry.party = nearby.find(isLinked) || (onlyChild ? nearby.find(party => !party.links.length) : null) || null;
            entry.askParty = entry.party ? null : nearby.find(party => !party.links.length) || null;
            entry.status = call?.status || 'new';
            entry.attempts = Math.max(0, ...entry.calls.map(item => Number(item.attempts)));
            entry.nextCallOn = call?.next_call_on || null;
            entry.temperature = entry.calls[0]?.temperature || (visits ? 'warm' : 'cold');
            entry.events = events.filter(event => callIds.has(String(event.call_id)));
            entry.answeredToday = entry.events.filter(event => event.call_day === today && event.result !== 'wrong_number').at(-1) || null;
            entry.final = Boolean(entry.party) || ['refused', 'closed'].includes(entry.status);
            // The turn has come: a new child with enough days left, or a call that is not finished.
            entry.due = !entry.final && (entry.calls.length
                ? !entry.nextCallOn || entry.nextCallOn <= today
                : entry.daysLeft >= MIN_DAYS_TO_ENTER && entry.daysLeft <= leadDays);
            // Can be answered in the family's call, also when only a brother's or sister's turn has come.
            entry.open = !entry.final && !entry.askParty && !(entry.nextCallOn > today);
        }
        return {
            ...main, key, customerIds: cards.map(card => card.customerId),
            otherCards: cards.filter(card => card !== main).map(({ customerId, name }) => ({ customerId, name })),
            temperature: visits ? 'warm' : 'cold', lastParty: visits ? { date: visits.last_date, program: visits.last_program } : null,
            pastParties: of('visits').reduce((sum, row) => sum + row.count, 0),
            neverCall: optouts.has(key) || cards.some(card => optouts.has(card.customerId)), entries, events
        };
    });
}

/** One card in the queue: siblings with close birthdays are discussed in the same call. */
function splitCalls(family) {
    const groups = [];
    for (const entry of family.entries) {
        const last = groups.at(-1);
        if (last && daysBetween(last.at(-1).birthdayOn, entry.birthdayOn) < SHARED_CALL_DAYS) last.push(entry);
        else groups.push([entry]);
    }
    return groups;
}

async function loadFamilies(query, { businessContext = BIRTHDAY_CALLS_CONTEXT, today = kyivDate(), leadDays, family = null }) {
    const options = { businessContext, today, leadDays, family };
    return buildFamilies(await loadRows(query, options), options);
}

function publicEntry(entry) {
    return {
        key: entry.key, names: entry.names, sameChild: entry.sameChild,
        children: entry.children.map(({ id, name, customerId }) => ({ id, name, customerId })),
        birthday: entry.birthday, birthdayOn: entry.birthdayOn, daysLeft: entry.daysLeft, turns: entry.turns,
        open: entry.open, status: entry.status, attempts: entry.attempts, nextCallOn: entry.nextCallOn,
        party: entry.party ? { date: entry.party.date, bookingId: entry.party.bookingId } : null,
        askParty: entry.askParty ? { date: entry.askParty.date, bookingId: entry.askParty.bookingId, program: entry.askParty.program } : null,
        answeredToday: entry.answeredToday ? {
            result: entry.answeredToday.result, callbackOn: entry.answeredToday.callback_on, refusalReason: entry.answeredToday.refusal_reason
        } : null
    };
}

function publicCall(family, entries) {
    const history = [];
    for (const event of family.events) {
        const same = history.find(item => item.day === event.call_day && item.result === event.result);
        if (same) {
            if (event.child_name && !same.names.includes(event.child_name)) same.names.push(event.child_name);
            continue;
        }
        history.push({
            day: event.call_day, result: event.result, callbackOn: event.callback_on, refusalReason: event.refusal_reason,
            actor: event.actor_name, names: event.child_name ? [event.child_name] : []
        });
    }
    return {
        key: `${family.customerId}:${entries[0].birthdayOn}`,
        customerId: family.customerId, name: family.name, phone: family.phone, instagram: family.instagram, otherCards: family.otherCards,
        temperature: entries[0].temperature, lastParty: family.lastParty, pastParties: family.pastParties, neverCall: family.neverCall,
        daysLeft: Math.min(...entries.filter(entry => entry.due).map(entry => entry.daysLeft), Infinity),
        entries: entries.map(publicEntry), history: history.reverse().slice(0, 20)
    };
}

const byTurn = (a, b) => Number(b.temperature === 'warm') - Number(a.temperature === 'warm')
    || a.daysLeft - b.daysLeft || a.customerId - b.customerId;

async function listMissingBirthdays(query, { businessContext }) {
    const { rows } = await query.query(
        `WITH cards AS MATERIALIZED (${familyCardsSql('$1')})
         SELECT cc.id AS child_id, cc.name, c.id AS customer_id, c.name AS customer_name, COUNT(*) OVER ()::int AS total
         FROM customer_children cc JOIN customers c ON c.id = cc.customer_id AND c.archived_at IS NULL
          AND COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = cc.business_context
         WHERE cc.business_context = $1 AND cc.birthday IS NULL AND NULLIF(BTRIM(cc.name), '') IS NOT NULL
           AND ${activeBirthdayChildSql('cc')}
           AND c.id NOT IN (SELECT id FROM cards WHERE family IN (
               SELECT cards.family FROM cards JOIN customer_call_optouts o ON o.customer_id = cards.id AND o.business_context = $1))
         ORDER BY c.updated_at DESC NULLS LAST, cc.id LIMIT 20`, [businessContext]
    );
    return {
        total: rows[0]?.total || 0,
        items: rows.map(row => ({ childId: Number(row.child_id), name: row.name, customerId: Number(row.customer_id), customerName: row.customer_name }))
    };
}

async function listNeverCall(query, { businessContext }) {
    const { rows } = await query.query(
        `WITH cards AS MATERIALIZED (${familyCardsSql('$1')})
         SELECT MIN(c.id) AS customer_id, (ARRAY_AGG(c.name ORDER BY c.id))[1] AS name
         FROM customer_call_optouts o JOIN cards c ON c.id = o.customer_id
         WHERE o.business_context = $1 GROUP BY c.family ORDER BY MIN(o.created_at) DESC LIMIT ${LIST_LIMIT}`, [businessContext]
    );
    return rows.map(row => ({ customerId: Number(row.customer_id), name: row.name }));
}

async function getBirthdayCallQueue(query, { businessContext = BIRTHDAY_CALLS_CONTEXT, today = kyivDate(), leadDays }) {
    const families = await loadFamilies(query, { businessContext, today, leadDays });
    const calls = [];
    const questions = [];
    const done = [];
    for (const family of families) {
        for (const entries of splitCalls(family)) {
            // Asked once per party, and it does not need a phone call.
            const ask = entries.filter(entry => entry.askParty && !entry.final && (entry.calls.length || entry.daysLeft <= leadDays));
            if (!family.neverCall && entries.some(entry => entry.due && !entry.askParty)) calls.push(publicCall(family, entries.filter(entry => !entry.final || entry.answeredToday)));
            else if (entries.some(entry => entry.answeredToday)) done.push(publicCall(family, entries.filter(entry => entry.answeredToday)));
            if (!family.neverCall && ask.length && !questions.some(item => item.customerId === family.customerId && item.bookingId === ask[0].askParty.bookingId)) {
                questions.push({
                    customerId: family.customerId, name: family.name, bookingId: ask[0].askParty.bookingId,
                    date: ask[0].askParty.date, program: ask[0].askParty.program,
                    children: family.entries.map(entry => ({ childIds: entry.children.map(child => child.id).filter(Boolean), names: entry.names, daysLeft: entry.daysLeft }))
                        .filter(child => child.childIds.length)
                });
            }
        }
    }
    return {
        today, leadDays, calls: calls.sort(byTurn), questions, done,
        missingBirthdays: await listMissingBirthdays(query, { businessContext }),
        neverCall: await listNeverCall(query, { businessContext })
    };
}

/** How many families the first day brings; shown before the owner turns the calls on. */
async function previewBirthdayCalls(query, { businessContext = BIRTHDAY_CALLS_CONTEXT, today = kyivDate(), leadDays }) {
    const { calls } = await getBirthdayCallQueue(query, { businessContext, today, leadDays });
    const warm = calls.filter(call => call.temperature === 'warm').length;
    return { warm, cold: calls.length - warm };
}

// ---------------------------------------------------------------- writing

/**
 * Makes sure every row of the entry has its record, so the answer covers each of them.
 * The caller holds the family lock.
 */
async function ensureCalls(client, { businessContext, entry }) {
    const records = [];
    const orphans = entry.calls.filter(call => !call.child_id);
    const source = strictestCall(entry.calls);
    for (const child of entry.children) {
        const own = entry.calls.find(call => child.id && Number(call.child_id) === child.id);
        // A record never moves to another card.
        const orphan = own ? -1 : orphans.findIndex(call => Number(call.customer_id) === child.customerId);
        const adopted = orphan < 0 ? null : orphans.splice(orphan, 1)[0];
        const snapshot = [child.id, child.name, entry.birthday, entry.birthdayOn];
        if (own || adopted) {
            const { rows: [row] } = await client.query(
                `UPDATE birthday_calls SET child_id = $2, child_name = $3, child_birthday = $4, birthday_on = $5, updated_at = NOW()
                 WHERE id = $1 RETURNING *`, [(own || adopted).id, ...snapshot]
            );
            records.push(row);
            continue;
        }
        const { rows: [row] } = await client.query(
            `INSERT INTO birthday_calls (business_context, customer_id, child_id, child_name, child_birthday, birthday_on, birthday_year,
                 temperature, status, attempts, next_call_on, refusal_reason)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
            [businessContext, child.customerId, ...snapshot, Number(entry.birthdayOn.slice(0, 4)), entry.temperature,
                source?.status || 'open', source?.attempts || 0, source?.next_call_on || null, source?.refusal_reason || null]
        );
        records.push(row);
    }
    return records;
}

const callChanged = () => new BirthdayCallError('Список уже змінився. Оновіть сторінку й перевірте ще раз.', 409, 'BIRTHDAY_CALL_CHANGED');

/** Locks the cards of the family, always in the same order, and reads the family again. */
async function loadLockedFamily(client, { businessContext, today, leadDays, family }) {
    const { rows } = await client.query(
        `SELECT id FROM customers c WHERE id = ANY($1::int[]) AND archived_at IS NULL
           AND $2 IN ('card:' || id, ${familyPhoneSql('c')}) ORDER BY id FOR NO KEY UPDATE`, [family.customerIds, family.key]);
    const [current] = await loadFamilies(client, { businessContext, today, leadDays, family });
    // Nobody to call, or a card changed meanwhile.
    if (!current || rows.length !== family.customerIds.length) throw callChanged();
    return current;
}

function normalizeAnswer(input, { today, entry }) {
    const result = String(input?.result || '');
    if (!RESULTS.includes(result)) throw new BirthdayCallError('Оберіть, як пройшов дзвінок.');
    const answer = { result, callbackOn: null, refusalReason: null };
    if (result === 'thinking') {
        if (!isDate(input.callbackOn) || input.callbackOn <= today || input.callbackOn > entry.birthdayOn) {
            throw new BirthdayCallError('Оберіть день наступного дзвінка: від завтра до дня народження.');
        }
        answer.callbackOn = input.callbackOn;
    }
    if (result === 'refused') {
        if (!Object.hasOwn(REFUSAL_REASONS, input.refusalReason || '')) throw new BirthdayCallError('Оберіть причину відмови.');
        answer.refusalReason = input.refusalReason;
    }
    return answer;
}

async function saveAnswer(client, { records, answer, today, actor }) {
    for (const record of records) {
        await client.query(
            `INSERT INTO birthday_call_events (call_id, result, call_day, callback_on, refusal_reason, actor_user_id, actor_name)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [record.id, answer.result, today, answer.callbackOn, answer.refusalReason, actor?.id || null, actor?.name || null]
        );
        if (answer.result === 'wrong_number') continue;
        // The last answer of a day counts, so a corrected mistake is not an attempt.
        const { rows: [{ attempts }] } = await client.query(
            `SELECT COUNT(*)::int AS attempts FROM (
                SELECT DISTINCT ON (call_day) result FROM birthday_call_events
                WHERE call_id = $1 AND result <> 'wrong_number' ORDER BY call_day, id DESC
             ) days WHERE result = 'no_answer'`, [record.id]
        );
        const status = answer.result === 'no_answer' ? (attempts >= MAX_ATTEMPTS ? 'closed' : 'open') : answer.result;
        const nextCallOn = { thinking: answer.callbackOn, booked: addDays(today, 1), no_answer: addDays(today, 1) }[answer.result] || null;
        await client.query(
            `UPDATE birthday_calls SET status = $2, attempts = $3, next_call_on = $4, refusal_reason = $5, updated_at = NOW() WHERE id = $1`,
            [record.id, status, attempts, status === 'closed' ? null : nextCallOn, answer.refusalReason]
        );
    }
}

/**
 * Saves the answers of one phone call. Runs inside the caller's transaction.
 * An entry may be answered while its turn is on, and corrected during the same day.
 */
async function recordBirthdayCall(client, { businessContext = BIRTHDAY_CALLS_CONTEXT, today = kyivDate(), leadDays, customerId, answers, neverCall = false, actor }) {
    if (!Array.isArray(answers) || !answers.length) throw new BirthdayCallError('Оберіть, як пройшов дзвінок.');
    const known = await findFamily(client, { businessContext, customerId });
    if (!known?.customerIds.includes(Number(customerId))) throw new BirthdayCallError('Клієнта не знайдено.', 404, 'CUSTOMER_NOT_FOUND');
    const family = await loadLockedFamily(client, { businessContext, today, leadDays, family: known });
    const callDue = splitCalls(family).filter(entries => entries.some(entry => entry.due || entry.answeredToday)).flat();
    const seen = new Set();
    for (const input of answers) {
        const entry = family.entries.find(item => item.key === input?.key);
        const open = entry && !entry.party && callDue.includes(entry)
            && (entry.answeredToday || (entry.open && !family.neverCall));
        if (!open || seen.has(entry.key)) throw callChanged();
        seen.add(entry.key);
        const answer = normalizeAnswer(input, { today, entry });
        const records = await ensureCalls(client, { businessContext, entry });
        await saveAnswer(client, { records, answer, today, actor });
    }
    // Said by the family, so written on each of its cards. Only allowBirthdayCalls takes it back.
    if (neverCall && !family.neverCall) {
        await client.query(
            'INSERT INTO customer_call_optouts (business_context, customer_id, created_by) SELECT $1, id, $3 FROM UNNEST($2::int[]) AS id',
            [businessContext, family.customerIds, actor?.id || null]);
    }
}

/** "Дозволити дзвінки": the one deliberate action that lifts "never call", for every card of the family. */
async function allowBirthdayCalls(client, { businessContext = BIRTHDAY_CALLS_CONTEXT, customerId }) {
    const family = await findFamily(client, { businessContext, customerId });
    await client.query('DELETE FROM customer_call_optouts WHERE business_context = $1 AND customer_id = ANY($2::int[])', [businessContext, family?.allIds || []]);
}

/** Children whose time has come get a record, so the group and the entry day are fixed. */
async function recordQueueEntries(db, { businessContext = BIRTHDAY_CALLS_CONTEXT, today = kyivDate(), leadDays }) {
    const needsRecord = entry => entry.due && !entry.askParty && entry.children.some(child => !entry.calls.some(call => Number(call.child_id) === child.id));
    const families = (await loadFamilies(db, { businessContext, today, leadDays }))
        .filter(family => !family.neverCall && family.entries.some(needsRecord));
    let created = 0;
    for (const { key, customerIds } of families) {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const family = await loadLockedFamily(client, { businessContext, today, leadDays, family: { key, customerIds } });
            for (const entry of family.neverCall ? [] : family.entries.filter(needsRecord)) {
                await ensureCalls(client, { businessContext, entry });
                created += 1;
            }
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            // The family changed under us: the next run takes it.
            if (!(error instanceof BirthdayCallError)) throw error;
        } finally {
            client.release();
        }
    }
    return created;
}

// ---------------------------------------------------------------- 7-day reminder

/** Rows with a customer id, without the families that asked never to call. Works also while the calls are off. */
async function dropNeverCall(query, rows, { businessContext = BIRTHDAY_CALLS_CONTEXT } = {}) {
    if (!rows.length) return rows;
    const { rows: found } = await query.query(
        `WITH cards AS MATERIALIZED (${familyCardsSql('$1')})
         SELECT id FROM cards WHERE family IN (
             SELECT cards.family FROM cards JOIN customer_call_optouts o ON o.customer_id = cards.id AND o.business_context = $1)`, [businessContext]
    );
    const never = new Set(found.map(row => Number(row.id)));
    return rows.filter(row => !never.has(Number(row.id)));
}

/** Drops children who are booked, refused or must never be called from the team reminder. */
async function filterBirthdayReminder(query, rows, { businessContext = BIRTHDAY_CALLS_CONTEXT, today = kyivDate(), leadDays }) {
    if (!rows.length) return rows;
    const families = new Map((await loadFamilies(query, { businessContext, today, leadDays })).flatMap(family => family.customerIds.map(id => [id, family])));
    const { rows: ours } = await query.query(
        `SELECT id FROM customers c WHERE id = ANY($2::int[]) AND ${sameBusinessSql('c', '$1')}`, [businessContext, rows.map(row => Number(row.id))]);
    const known = new Set(ours.map(row => Number(row.id)));
    return rows.filter(row => {
        if (!known.has(Number(row.id))) return true;
        const family = families.get(Number(row.id));
        if (!family || family.neverCall) return false;
        const name = childIdentityName({ name: row.child_name });
        const entry = family.entries.find(item => item.birthday === String(row.child_birthday).slice(0, 10)
            && (name ? item.names.some(value => childIdentityName({ name: value }) === name) : item.children.some(child => !child.name)));
        // No entry: a review already replaced this row.
        return Boolean(entry) && !entry.party && entry.status !== 'refused';
    });
}

// ---------------------------------------------------------------- results

/**
 * What the calls brought. A conversation is one family on one day. A party counts once, for
 * the last conversation on or before the day it was booked, if that was within CREDIT_DAYS.
 */
async function getBirthdayCallResults(query, { businessContext = BIRTHDAY_CALLS_CONTEXT, from, to }) {
    if (!isDate(from) || !isDate(to) || from > to) throw new BirthdayCallError('Оберіть період.');
    // Families and answers first: bookings are read only for the families that were in the queue.
    const base = `WITH cards AS MATERIALIZED (${familyCardsSql('$1')}),
        queued AS MATERIALIZED (
            SELECT k.id, k.temperature, k.birthday_on, (k.created_at AT TIME ZONE 'Europe/Kyiv')::date AS queued_on, cards.family
            FROM birthday_calls k JOIN cards ON cards.id = k.customer_id WHERE k.business_context = $1),
        answers AS MATERIALIZED (
            SELECT DISTINCT ON (e.call_id, e.call_day) e.call_day, e.result, e.refusal_reason, queued.temperature, queued.family
            FROM birthday_call_events e JOIN queued ON queued.id = e.call_id
            WHERE e.result <> 'wrong_number' ORDER BY e.call_id, e.call_day, e.id DESC),
        talks AS MATERIALIZED (
            SELECT family, call_day, MAX(temperature) AS temperature FROM answers
            WHERE result = ANY($2::text[]) GROUP BY family, call_day),
        parties AS MATERIALIZED (
            SELECT cards.family, MIN(cards.id) AS customer_id, NULLIF(BTRIM(b.date), '')::date AS party_on,
                MIN((b.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Kyiv')::date) AS booked_on
            FROM cards JOIN bookings b ON b.customer_id = cards.id
            WHERE cards.family IN (SELECT family FROM queued) AND ${partySql('b', '$1')} AND NULLIF(BTRIM(b.date), '') IS NOT NULL
            GROUP BY cards.family, NULLIF(BTRIM(b.date), '')::date),
        credited AS MATERIALIZED (
            SELECT DISTINCT ON (p.family, p.party_on) p.family, p.customer_id, t.temperature, t.call_day AS talk_on, p.booked_on, p.party_on
            FROM parties p JOIN talks t ON t.family = p.family AND t.call_day <= p.booked_on
            ORDER BY p.family, p.party_on, t.call_day DESC)`;
    const { rows: [report] } = await query.query(
        `${base}
         SELECT
            (SELECT JSON_AGG(r) FROM (SELECT temperature, COUNT(*)::int AS count FROM talks WHERE call_day BETWEEN $3 AND $4 GROUP BY temperature) r) AS conversations,
            (SELECT JSON_AGG(r) FROM (
                SELECT credited.*, cards.name FROM credited JOIN cards ON cards.id = credited.customer_id
                WHERE booked_on - talk_on <= ${CREDIT_DAYS} AND party_on >= talk_on AND talk_on BETWEEN $3 AND $4
                ORDER BY talk_on DESC, booked_on DESC, customer_id) r) AS credited,
            (SELECT JSON_AGG(r) FROM (
                SELECT refusal_reason AS reason, COUNT(DISTINCT (family, call_day))::int AS count FROM answers
                WHERE result = 'refused' AND call_day BETWEEN $3 AND $4 GROUP BY refusal_reason ORDER BY count DESC, reason) r) AS refusals,
            (SELECT COUNT(DISTINCT p.family)::int FROM queued
             JOIN parties p ON p.family = queued.family AND ABS(p.party_on - queued.birthday_on) <= ${PARTY_WINDOW_DAYS} AND p.booked_on >= queued.queued_on
             WHERE queued.queued_on BETWEEN $3 AND $4
               AND NOT EXISTS (SELECT 1 FROM talks WHERE talks.family = p.family AND talks.call_day <= p.booked_on
                                 AND p.booked_on - talks.call_day <= ${CREDIT_DAYS})) AS booked_before_call`,
        [businessContext, TALK_RESULTS, from, to]);
    const conversations = report.conversations || [];
    const credited = report.credited || [];
    const refusals = report.refusals || [];
    const bookedBeforeCall = report.booked_before_call;
    const group = temperature => ({
        conversations: conversations.find(row => row.temperature === temperature)?.count || 0,
        parties: credited.filter(row => row.temperature === temperature).length
    });
    const [warm, cold] = [group('warm'), group('cold')];
    return {
        from, to, conversations: warm.conversations + cold.conversations, parties: credited.length, warm, cold, bookedBeforeCall,
        refusals: refusals.map(row => ({ reason: row.reason, label: REFUSAL_REASONS[row.reason] || 'Не сказали', count: row.count })),
        items: credited.slice(0, LIST_LIMIT).map(row => ({
            customerId: Number(row.customer_id), name: row.name, temperature: row.temperature,
            talkOn: row.talk_on, bookedOn: row.booked_on, partyOn: row.party_on
        }))
    };
}

module.exports = {
    BIRTHDAY_CALLS_CONTEXT, GAME_ZONE_NAME, BirthdayCallError, REFUSAL_REASONS, LEAD_DAYS_RANGE,
    loadBirthdayCallSettings, saveBirthdayCallSettings,
    loadFamilies, getBirthdayCallQueue, previewBirthdayCalls,
    recordBirthdayCall, allowBirthdayCalls, recordQueueEntries,
    dropNeverCall, filterBirthdayReminder, getBirthdayCallResults, addDays
};
