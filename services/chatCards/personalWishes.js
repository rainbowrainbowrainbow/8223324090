'use strict';

/**
 * Personal card «Побажання до графіка»: which days of the next half of the month do not suit the person.
 * Asked one day before the task «Виставити графік» is created. The answer may be changed until every day of this person
 * is set or the period has begun. The CRM puts nothing into the schedule. Spec: docs/specs/schedule-wishes.md
 */
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { loadParkScheduleRule } = require('../parkScheduleRule');
const wishes = require('../scheduleWishes');
const { loadOwnStaffId, staffByParticipant } = require('./ownStaff');

const RULE = 'chat_personal_schedule_wishes';
const CLOSED = { past: 'Цей період уже почався.', set: 'Графік уже виставлено.' };

async function collect(client, { participants, add, now = new Date() }) {
    const rule = await loadParkScheduleRule(client, DEFAULT_BUSINESS_CONTEXT);
    const periods = wishes.periodsToAsk(rule, now);
    if (!periods.length) return;
    const userByStaff = staffByParticipant(participants);
    for (const period of periods) {
        const staffIds = (await wishes.loadStaffToAsk(client, rule, period)).filter(id => userByStaff.has(id));
        await wishes.rememberQuestion(client, period, staffIds);
        await add(period.from, staffIds.map(id => userByStaff.get(id)));
    }
}

async function view(db, user, card) {
    const staffId = await loadOwnStaffId(db, user);
    const wish = staffId && await wishes.loadOwnWish(db, staffId, card.subject_key);
    return wish ? { ...wish, closedText: CLOSED[wish.state] } : { state: 'closed' };
}

async function answer(db, user, card, body) {
    const staffId = await loadOwnStaffId(db, user);
    const wish = staffId && await wishes.loadOwnWish(db, staffId, card.subject_key);
    if (!wish) return { status: 409, error: 'Відповісти вже не можна.' };
    if (wish.state !== 'open') return { status: 409, error: `${CLOSED[wish.state]} Скажи про це керівнику.` };
    const days = wishes.normalizeDays(wish, body?.days);
    if (!days) return { status: 400, error: 'Вибери дні цього періоду.' };
    await wishes.saveOwnWish(db, staffId, card.subject_key, days);
    return { status: 200 };
}

module.exports = {
    text: 'Склади побажання до графіка', rule: RULE,
    isCurrent: async (db, card) => {
        const staffId = await loadOwnStaffId(db, { id: card.user_id });
        return Boolean(staffId) && (await wishes.loadOwnWish(db, staffId, card.subject_key))?.state === 'open';
    },
    answer, collect, view
};
