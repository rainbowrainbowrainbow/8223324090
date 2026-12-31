'use strict';

/**
 * Personal card «Безпека агентів» for people who may read the journal of agents: a signal when the CRM has stopped something dangerous,
 * and once a week, from Monday morning, how the last week went. The numbers are counted when its owner opens the card.
 */
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { addDays, todayKyivDate } = require('../taskScheduling');
const { inWorkingHours } = require('./personalAgentWork');

const KIND = 'agent_safety';
const PAGE = '/agents?safety=1';
const mayRead = person => require('../agentWork/people').can(person, require('../agentWork/settings').MANAGE_RIGHT);

/** Monday and Sunday of the week before this day. */
function lastWeek(day) {
    const monday = addDays(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));
    return { from: addDays(monday, -7), until: addDays(monday, -1) };
}

async function collect(client, { participants, now = Date.now(), add }) {
    const settings = await require('../agentWork/settings').loadSettings(client, DEFAULT_BUSINESS_CONTEXT);
    if (settings.mode === 'off') return;
    const readers = [...participants.values()].filter(mayRead).map(person => Number(person.id));
    if (!readers.length) return;
    const safety = require('../agentWork/safety');
    const today = todayKyivDate(new Date(now));
    const awake = inWorkingHours(now);
    // Yesterday too: what was not urgent in the evening is told in the morning.
    for (const signal of await safety.signals(client, { businessContext: DEFAULT_BUSINESS_CONTEXT, from: addDays(today, -1), until: today })) {
        if (signal.urgent || awake) await add(`signal:${signal.agentId}:${signal.kind}:${signal.day}`, readers);
    }
    if (!awake) return;
    const week = lastWeek(today);
    const { rowCount: told } = await client.query('SELECT 1 FROM chat_personal_cards WHERE kind = $1 AND subject_key = $2 LIMIT 1', [KIND, `week:${week.from}`]);
    if (told) return;
    const { given, actions, refused } = await safety.numbers(client, { businessContext: DEFAULT_BUSINESS_CONTEXT, ...week });
    // A week without agents is not worth a message.
    if (given + actions + refused) await add(`week:${week.from}`, readers);
}

async function view(db, user, card) {
    if (!mayRead(user)) return { state: 'closed' };
    const safety = require('../agentWork/safety');
    const [type, first, kind, day] = card.subject_key.split(':');
    if (type === 'week') {
        const week = { businessContext: DEFAULT_BUSINESS_CONTEXT, from: first, until: addDays(first, 6) };
        const [numbers, signals] = [await safety.numbers(db, week), await safety.signals(db, week)];
        return { state: 'open', type, from: week.from, until: week.until, ...numbers, signals: signals.length, url: PAGE };
    }
    const signal = (await safety.signals(db, { businessContext: DEFAULT_BUSINESS_CONTEXT, from: day })).find(one => String(one.agentId) === first && one.kind === kind);
    return signal ? { state: 'open', type, agentName: signal.agentName, text: signal.text, times: signal.times, lastAt: signal.lastAt, url: PAGE } : { state: 'closed' };
}

module.exports = { text: 'Безпека AI-агентів', collect, lastWeek, view };
