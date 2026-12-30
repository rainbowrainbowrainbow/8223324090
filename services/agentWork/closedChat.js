'use strict';

/**
 * Work may begin from a message of a chat that not everybody reads: a private talk, a group, the chat of one event. Its words help the
 * agent, but they stay with the people of that chat:
 * - a task shows only that there was a message (delegations.js) and a report with these words opens only for them (views.js);
 * - what an agent writes for a wider circle is compared with the chat, and a phrase, a phone number or a sum next to one of its words
 *   taken over from it stops the action.
 * What a person wrote into the task themselves is open already. Retelling in other words no program can catch, so the result of an agent
 * with a model of its own needs a person who reads it.
 */
const { canReadParkChatChannel } = require('../parkChatAccess');

const PHRASE_WORDS = 4;
const NUMBER_DIGITS = 7;
const AROUND_MINUTES = 30;

/** Only the chats every employee is in are open («#команда» and the like). */
const openChatSql = alias => `(${alias}.is_default IS TRUE AND ${alias}.is_dm IS NOT TRUE AND COALESCE(${alias}.type, 'general') NOT IN ('dm', 'assistant', 'crm', 'booking'))`;

/** The closed chats the work on this task began from. Usually none, at most one for each time it was started. */
async function closedSources(db, rootTaskId) {
    const { rows } = await db.query(
        `SELECT root.source_id, root.source_channel_id AS channel_id, root.initiator_user_id FROM ai_agent_delegations root LEFT JOIN chat_channels channel ON channel.id = root.source_channel_id
          WHERE root.root_task_id = $1 AND root.parent_id IS NULL AND root.source_kind = 'chat_message' AND (channel.id IS NULL OR NOT ${openChatSql('channel')})`, [rootTaskId]);
    return rows;
}

/** May this person read words that came from the chat? The one who gave the work has read them already, so their work never gets stuck. */
async function readsSourceChat(db, person, rootTaskId) {
    for (const source of await closedSources(db, rootTaskId)) {
        if (Number(source.initiator_user_id) === Number(person.id)) continue;
        if (!source.channel_id) return false;
        if (!await canReadParkChatChannel(db, person, source.channel_id) && !await canReadParkChatChannel(db, person, source.channel_id, { archived: true })) return false;
    }
    return true;
}

// The same look is the same word: a Latin «o» inside «Петренко», an invisible sign or an apostrophe changes nothing for a reader.
const LOOKALIKES = Object.freeze({ a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', i: 'і', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у' });
const wordsOf = text => String(text || '').normalize('NFKC').toLocaleLowerCase('uk').replace(/[\p{M}\p{Cf}’ʼ'`]/gu, '').replace(/[a-z]/g, letter => LOOKALIKES[letter] || letter).match(/[\p{L}\p{N}]+/gu) || [];
/** Phrases of so many words. A number written in groups is no phrase: numbersOf compares it. */
const runsOf = (words, length) => Array.from({ length: Math.max(words.length - length + 1, 0) }, (_, at) => words.slice(at, at + length).join(' ')).filter(run => /\p{L}/u.test(run));
const withoutDates = text => String(text || '').normalize('NFKC').replace(/\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{2,4}/g, ' ');
/** Phones and cards, however they are written; a date is not one of them. */
const numbersOf = text => (withoutDates(text).match(/\d(?:[\s().+-]*\d)+/g) || [])
    .map(part => part.replace(/\D/g, '')).filter(digits => digits.length >= NUMBER_DIGITS).map(digits => digits.slice(-NUMBER_DIGITS));
/** Sums: a number with the sign of money, or one of four digits and more that is not a year. «Кабінет 204» and «300 пар» are not sums. */
const sumsOf = text => [...withoutDates(text).matchAll(/(\d{1,3}(?:[\s.,]\d{3})+(?!\d)|\d+)(?:[.,]\d{1,2}(?!\d))?\s*(грн|гривень|тис|₴|\$|€)?/giu)]
    .map(([, number, money]) => ({ digits: number.replace(/\D/g, ''), money }))
    .filter(({ digits, money }) => (money ? digits.length > 1 : digits.length > 3 && !/^(19|20)\d\d$/.test(digits))).map(({ digits }) => digits);
/** Words by their beginning, so «Петренку» and «Петренка» are one name. */
const stemsOf = text => new Set(wordsOf(text).filter(word => word.length > 3 && !/\p{N}/u.test(word)).map(word => word.slice(0, 5)));

/** Do these texts repeat something of the closed ones, apart from what is open already? */
function repeats(texts, closed, open = []) {
    const known = { [PHRASE_WORDS]: new Set(), [PHRASE_WORDS - 1]: new Set() };
    const numbers = new Set(closed.flatMap(numbersOf));
    const sums = new Map();
    for (const text of closed) {
        const words = wordsOf(text);
        // A message of three words is compared as a whole; shorter ones («Великий зал») are ordinary words.
        const length = words.length === PHRASE_WORDS - 1 ? PHRASE_WORDS - 1 : PHRASE_WORDS;
        for (const run of runsOf(words, length)) known[length].add(run);
        for (const sum of sumsOf(text)) sums.set(sum, new Set([...(sums.get(sum) || []), ...stemsOf(text)]));
    }
    for (const text of open) {
        for (const length of [PHRASE_WORDS, PHRASE_WORDS - 1]) for (const run of runsOf(wordsOf(text), length)) known[length].delete(run);
        for (const number of numbersOf(text)) numbers.delete(number);
        for (const sum of sumsOf(text)) sums.delete(sum);
    }
    return texts.some(text => [PHRASE_WORDS, PHRASE_WORDS - 1].some(length => known[length].size && runsOf(wordsOf(text), length).some(run => known[length].has(run)))
        || numbersOf(text).some(number => numbers.has(number))
        || sumsOf(text).some(sum => sums.has(sum) && [...stemsOf(text)].some(stem => sums.get(sum).has(stem))));
}

/** Every text inside the parameters of a call, at any depth. */
function textsIn(value, found = []) {
    if (typeof value === 'string' || typeof value === 'number') found.push(String(value));
    else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { if (!Array.isArray(value)) found.push(key); textsIn(item, found); }
    return found;
}

/** Does this call carry the words of the closed chat its work began from into a record that others read? */
async function carriesClosedWords(db, { run, params }) {
    const sources = await closedSources(db, run.root_task_id);
    if (!sources.length) return false;
    // Also deleted messages: the agent may have read them before.
    const { rows: closed } = await db.query(
        `SELECT DISTINCT near.content FROM chat_messages origin JOIN chat_messages near ON near.channel_id = origin.channel_id
            AND near.created_at BETWEEN origin.created_at - make_interval(mins => $2) AND origin.created_at + make_interval(mins => $2)
          WHERE origin.id = ANY($1::int[]) AND near.content <> ''`, [sources.map(source => Number(source.source_id)), AROUND_MINUTES]);
    const { rows: [open] } = await db.query(
        `SELECT ARRAY[task.title] || ARRAY(SELECT CONCAT_WS(E'\\n', root.goal, root.criterion, root.input::text) FROM ai_agent_delegations root WHERE root.root_task_id = $1 AND root.parent_id IS NULL)
             || ARRAY(SELECT question.answer FROM ai_agent_questions question JOIN ai_agent_delegations work ON work.id = question.delegation_id WHERE work.root_task_id = $1 AND question.answer IS NOT NULL)
             || ARRAY(SELECT report.comment FROM ai_agent_reports report JOIN ai_agent_delegations work ON work.id = report.delegation_id WHERE work.root_task_id = $1 AND report.comment IS NOT NULL) AS texts
           FROM tasks task WHERE task.id = $1`, [run.root_task_id]);
    return repeats(textsIn(params), closed.map(row => row.content), open?.texts || []);
}

module.exports = { AROUND_MINUTES, carriesClosedWords, openChatSql, readsSourceChat, repeats };
