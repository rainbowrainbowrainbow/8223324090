'use strict';

/**
 * «Готовий сценарій»: ready steps for each role, without a model and without payment. It shows the whole way of the work
 * (question, another agent, approval, report) on real CRM data, and it never pretends: what it did not do is written in the report.
 * A run always begins from the start of its step; the answers and the finished parts are already in `work`.
 */
const { readBroken, readClaimed, readDanger, readNumber, readPlace, readTarget, thingWords } = require('./understand');

const fact = (label, value, source = null) => ({ label, value: String(value), source });
// An answer that was not understood is asked about again, two times at most; then a person has to look.
const keysOf = base => [base, `${base}_2`, `${base}_3`];
const answerTo = (work, base) => [...work.answers].reverse().find(item => keysOf(base).includes(item.key))?.answer ?? null;
function question(work, base, text, options = [], extra = {}) {
    const key = keysOf(base).find(name => !work.answers.some(item => item.key === name && item.round === work.round));
    if (!key) return { type: 'fail', code: 'answer_unclear' };
    return { type: 'question', key, question: key === base ? text : `Не зрозумів відповіді. ${text}`, options, ...extra };
}
const stepOf = (work, name) => work.steps.find(step => step.step === name && step.state !== 'stopped') || null;
const done = step => step && ['ready_for_review', 'accepted'].includes(step.state);
const human = day => (day ? day.split('-').reverse().join('.') : 'без дати');
const clock = at => new Date(at).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' });
const short = (text, max = 300) => { const value = String(text || '').trim(); return value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value; };

/** The words the work began with: the message, or the task when there is no message or it is not available any more. */
async function readStart(work, tools) {
    const message = work.source === 'chat_message' ? await tools.call('chat.read_source') : null;
    if (message?.ok) return { text: message.untrusted.text, author: message.untrusted.author, changed: message.data.changed, closed: message.data.closed === true };
    const task = await tools.call('tasks.read');
    return { text: task.ok ? [task.untrusted.title, task.untrusted.description].filter(Boolean).join('\n') : work.goal, author: null, changed: false, lost: Boolean(message) };
}

/** Which thing in the warehouse this is about. Answers { item } or { ask }: a question to the person. */
async function findItem(work, tools, text) {
    if (work.input.stockItemId) {
        const found = await tools.call('stock.snapshot', { stockItemId: work.input.stockItemId });
        // The position is gone: go on by the words of the person.
        if (!found.ok && found.code !== 'record_not_found') return { refused: found };
        if (found.ok && found.data.items.length) return { item: found.data.items[0] };
    }
    const named = answerTo(work, 'which_item');
    const items = new Map();
    for (const word of named ? [named] : thingWords(text)) {
        const found = await tools.call('stock.snapshot', { query: word });
        if (!found.ok) return { refused: found };
        for (const item of found.data.items) items.set(item.stockItemId, item);
        // The first word that names something is the thing itself; the rest of the sentence only adds noise.
        if (items.size) break;
    }
    const exact = named && [...items.values()].find(item => item.name.toLocaleLowerCase('uk') === named.trim().toLocaleLowerCase('uk'));
    if (exact || items.size === 1) return { item: exact || [...items.values()][0] };
    return { ask: items.size
        ? question(work, 'which_item', 'Яку позицію складу перевірити?', [...items.values()].map(item => item.name))
        : question(work, 'which_item', 'Про яку позицію складу йдеться? Напишіть назву так, як вона записана на складі.') };
}

/** What the CRM refused, said to a person. The reason is a short text of the CRM, never a guess. */
const refusal = (what, answer) => `${what}: ${answer.code === 'unknown_action' ? 'цю дію в CRM ще не підключено' : (answer.message || 'CRM відмовила').replace(/\.$/, '').replace(/^\p{L}/u, letter => letter.toLocaleLowerCase('uk'))}.`;

/** The balance and what is on the way until that day. A closed section gives «unknown», never zero. */
async function countStock(item, tools, neededBy) {
    const open = await tools.call('procurement.open_items', { stockItemId: item.stockItemId, name: item.name });
    const unknown = ['Резервів на складі CRM не веде.'];
    if (!open.ok) return { onTheWay: null, drafts: null, unknown: [refusal('Скільки вже їде, не видно', open), ...unknown] };
    const moving = open.data.items.filter(line => line.confirmed && line.onTheWay > 0);
    const inTime = moving.filter(line => !line.overdue && line.plannedDate && (!neededBy || line.plannedDate <= neededBy));
    const count = lines => lines.reduce((sum, line) => sum + line.onTheWay, 0);
    const [overdue, late] = [count(moving.filter(line => line.overdue)), count(moving.filter(line => !line.overdue && !inTime.includes(line)))];
    if (overdue) unknown.push(`${overdue} ${item.unit || 'од.'} мали приїхати раніше й досі не прийняті, їх не враховано. Спитайте постачальника.`);
    if (late) unknown.push(`Ще ${late} ${item.unit || 'од.'} їде без дати або пізніше, їх не враховано.`);
    if (open.data.draftsOnly) unknown.push(`У чернетках закупівель уже є ${open.data.draftsOnly}: перевірте, чи це не те саме.`);
    return { onTheWay: count(inTime), drafts: open.data.draftsOnly, unknown };
}

/** «Склад»: the balance and the deliveries of one thing, with the time and the source. */
async function runStock({ work, tools }) {
    const start = await readStart(work, tools);
    const found = await findItem(work, tools, `${work.goal}\n${start.text}`);
    if (found.refused) return { type: 'submit', summary: 'Залишок перевірити не вдалося.', notDone: [refusal('Склад не перевірено', found.refused)] };
    if (found.ask) return found.ask;
    const { item } = found;
    const unit = item.unit || 'од.';
    const { onTheWay, unknown } = await countStock(item, tools, work.input.neededBy || null);
    return {
        type: 'submit',
        summary: `${item.name}: на складі ${item.quantity} ${unit}${onTheWay === null ? '' : `, підтверджено в дорозі ${onTheWay} ${unit}`}.`,
        facts: [fact('Залишок', `${item.quantity} ${unit}`, `Склад, ${clock(item.updatedAt)}`), ...(onTheWay === null ? [] : [fact('Підтверджено в дорозі', `${onTheWay} ${unit}`, 'Відкриті закупівлі')])],
        actions: ['Звірив позицію складу й відкриті закупівлі. Залишок не змінював.'], unknown,
        data: { stockItemId: item.stockItemId, name: item.name, unit, quantity: item.quantity, updatedAt: item.updatedAt, onTheWay }
    };
}

/**
 * The quantity and the day the person wants, from the return, the answers or the task, in this order. It is how many there must be;
 * a need that a person has already counted in the section «Закупівлі» says how many to buy (`buyQuantity`), and that is not counted again.
 */
function wantedOf(work) {
    const whole = value => (Math.trunc(Number(value)) > 0 ? Math.trunc(Number(value)) : null);
    const wanted = { quantity: whole(work.input.buyQuantity) ?? whole(work.input.quantity), date: null, buy: whole(work.input.buyQuantity) !== null };
    const take = text => { const read = readTarget(text, work.today); wanted.quantity = read.quantity ?? wanted.quantity; wanted.date = read.date ?? wanted.date; };
    if (work.input.neededBy) wanted.date = work.input.neededBy;
    // What a person wrote once is the answer for every day of a schedule, and the day of the task is the day it is needed.
    if (work.source === 'schedule') { take(`${work.title}\n${work.goal}`); wanted.date ??= work.due; }
    for (const item of work.answers) if (/^target(_|$)/.test(item.key)) take(item.answer);
    for (const back of work.returns) take(back.comment);
    return wanted;
}

function askWanted(wanted, item, work) {
    const thing = item.name.toLocaleLowerCase('uk');
    if (wanted.quantity && wanted.date) return null;
    if (!wanted.quantity && !wanted.date) return question(work, 'target', `До якого дня і скільки має бути: ${thing}? Наприклад: «До п’ятниці мати 300».`);
    if (!wanted.quantity) return question(work, 'target_quantity', `Скільки всього має бути (${item.unit || 'од.'}): ${thing}? Напишіть одне число.`);
    return question(work, 'target_day', 'До якого дня це потрібно? Наприклад: «до п’ятниці» або «05.01».');
}

/** «Закупівлі»: how much is missing, checked with the agent of the warehouse, a draft and its request of approval. No order and no payment. */
async function runProcurement({ work, tools }) {
    const start = await readStart(work, tools);
    const text = `${start.text}\n${work.goal}`;
    const found = await findItem(work, tools, text);
    if (found.refused) return { type: 'submit', summary: 'Потребу порахувати не вдалося.', notDone: [refusal('Склад не перевірено', found.refused)] };
    if (found.ask) return found.ask;
    const { item } = found;
    const unit = item.unit || 'од.';
    const wanted = wantedOf(work);
    const ask = askWanted(wanted, item, work);
    if (ask) return ask;

    const step = `stock:${item.stockItemId}:${wanted.date}`;
    const notDone = [], actions = [], facts = [];
    let balance = null;
    const part = stepOf(work, step);
    if (!part) {
        const asked = await tools.call('agents.delegate', { roleKey: 'stock', step, goal: `Перевірити залишок і надходження: ${item.name}`, input: { stockItemId: item.stockItemId, neededBy: wanted.date } }, { key: step });
        if (asked.ok) return { type: 'wait_agents' };
        notDone.push(refusal('Агента складу не залучив', asked));
    } else if (!done(part) && part.state !== 'failed') return { type: 'wait_agents' };
    else if (done(part) && Number.isFinite(part.body?.data?.quantity)) {
        balance = { quantity: part.body.data.quantity, updatedAt: part.body.data.updatedAt, onTheWay: part.body.data.onTheWay, unknown: part.body.unknown || [] };
        actions.push(`Звірився з агентом «${part.agentName}»: задача №${part.taskId}.`);
    } else notDone.push(part.closed ? 'Звіт агента складу вам закритий, тому залишок перевірив сам.' : 'Агент складу не впорався, тому залишок перевірив сам.');
    if (!balance) balance = { quantity: item.quantity, updatedAt: item.updatedAt, ...await countStock(item, tools, wanted.date) };

    const unknown = [...balance.unknown];
    let { onTheWay } = balance;
    if (onTheWay === null) {
        onTheWay = readNumber(answerTo(work, 'on_the_way'));
        if (onTheWay === null) return question(work, 'on_the_way', `Скільки вже замовлено й точно приїде до ${human(wanted.date)}? CRM мені цього не показує. Якщо нічого, напишіть 0.`);
        facts.push(fact('В дорозі', `${onTheWay} ${unit}`, 'Ваша відповідь'));
    } else facts.push(fact('Підтверджено в дорозі', `${onTheWay} ${unit}`, 'Відкриті закупівлі'));
    facts.unshift(wanted.buy ? fact('Треба докупити', `${wanted.quantity} ${unit} до ${human(wanted.date)}`, 'Потреба на складі') : fact('Має бути', `${wanted.quantity} ${unit} до ${human(wanted.date)}`, 'Ваша відповідь'), fact('Залишок', `${balance.quantity} ${unit}`, `Склад, ${clock(balance.updatedAt)}`));
    const claimed = work.source === 'schedule' ? null : readClaimed(start.text);
    if (claimed !== null && claimed !== balance.quantity) unknown.unshift(`У повідомленні написано ${claimed}, а на складі ${balance.quantity}. Перерахуйте руками.`);
    if (start.changed) unknown.unshift('Повідомлення змінили після доручення.');

    const rest = wanted.quantity - balance.quantity - onTheWay;
    const need = wanted.buy ? wanted.quantity : Math.max(rest, 0);
    if (!wanted.buy) facts.push(fact('Бракує', `${need} ${unit}`, `${wanted.quantity} − ${balance.quantity} − ${onTheWay} = ${rest}`));
    if (!need) return { type: 'submit', summary: `${item.name}: докуповувати не треба, вистачає до ${human(wanted.date)}.`, facts, actions, notDone, unknown, data: { need: 0 } };

    const basis = { stockQuantity: balance.quantity, stockAt: balance.updatedAt, onTheWay };
    const match = await tools.call('suppliers.match', { stockItemId: item.stockItemId, quantity: need, unit: item.unit, neededBy: wanted.date });
    const best = match.ok ? [...match.data.suppliers].sort((left, right) => (left.totalPrice ?? Infinity) - (right.totalPrice ?? Infinity))[0] : null;
    if (best) facts.push(fact('Постачальник на перевірку', offerText(best), 'Постачальники'));
    else notDone.push(match.ok ? 'Підтвердженого постачальника для цієї позиції немає.' : refusal('Постачальника не підібрав', match));
    const order = {
        taskId: work.taskId, stockItemId: item.stockItemId, name: item.name, quantity: need, unit: item.unit, contractorId: best?.contractorId, offerId: best?.offerId, neededBy: wanted.date, basis
    };
    // Another supplier or another balance is another step; the section of purchases itself keeps one purchase for one need.
    const draft = await tools.call('procurement.prepare_draft', order, { key: `draft:${JSON.stringify(order)}` });
    if (draft.ok && draft.waiting) return { type: 'wait_approval' };
    const made = readDraft(draft, need, unit);
    if (made.listId) {
        // An approver sees only what this work has drafted now. A purchase that was there before belongs to the person who has made it.
        const { listId, totalPrice } = made;
        const reason = [`${wanted.buy ? 'Докупити' : 'Має бути'} ${wanted.quantity} ${unit}, на складі ${balance.quantity}, вчасно приїде ${onTheWay}.`, ...unknown.filter(line => /не враховано/.test(line))].join(' ');
        const asked = await tools.call('procurement.request_approval', { listId, totalPrice, reason: short(reason, 500) }, { key: `approval:${listId}:${totalPrice}` });
        if (asked.ok) { made.actions.push(`Надіслав закупівлю №${listId} на погодження.`); made.result = `Закупівля №${listId} чекає погодження.`; }
        else { made.notDone.push(refusal('На погодження не надіслав', asked)); made.result = 'Чернетка готова, надішліть її на погодження самі.'; }
    }
    return {
        type: 'submit', summary: `${item.name}: треба докупити ${need} ${unit} до ${human(wanted.date)}. ${made.result}`,
        facts, actions: [...actions, ...made.actions], notDone: [...notDone, ...made.notDone, 'Нічого не замовляв і не оплачував.'], unknown: [...unknown, ...made.unknown],
        data: { need, stockItemId: item.stockItemId, draftId: draft.ok ? draft.data?.draftId ?? null : null }
    };
}

/** The offer in one line. What is not known is left out and is never a zero. */
function offerText({ name, totalPrice, deliveryDays }) {
    const days = deliveryDays === 0 ? 'привезе сьогодні' : deliveryDays > 0 ? `${deliveryDays} дн.` : null;
    return [name, totalPrice ? `${Number(totalPrice).toLocaleString('uk-UA', { minimumFractionDigits: Number.isInteger(Number(totalPrice)) ? 0 : 2 })} ₴` : null, days].filter(Boolean).join(', ');
}

/** What came of the draft, in words for a person: made, already there, only the need written down, or refused. */
function readDraft(draft, need, unit) {
    const said = { actions: [], notDone: [], unknown: [] };
    if (!draft.ok) return { ...said, notDone: [refusal('Чернетку закупівлі не створив', draft)], result: 'Розрахунок готовий, чернетку створіть самі.' };
    const { draftId, duplicateOf, blocked, quantity } = draft.data || {};
    if (duplicateOf) {
        const other = Number.isFinite(quantity) && quantity !== need ? [`У закупівлі №${duplicateOf} зараз ${quantity} ${unit}, а бракує ${need}. Перевірте кількість у ній.`] : [];
        return { ...said, notDone: ['Другої закупівлі не створював.'], unknown: other, result: `Закупівля вже є: №${duplicateOf}.` };
    }
    if (!draftId) return { ...said, actions: ['Записав потребу на складі.'], notDone: [`Чернетки ще немає: ${short(blocked || 'постачальника не вибрано', 200).replace(/\.$/, '').replace(/^\p{L}/u, letter => letter.toLocaleLowerCase('uk'))}.`], result: 'Потребу записано, постачальника виберіть самі.' };
    const packs = Number.isFinite(quantity) && quantity !== need ? ' Це цілими пакованнями.' : '';
    return { ...said, listId: draftId, totalPrice: draft.data.totalPrice, actions: [`Підготував чернетку закупівлі на ${quantity ?? need} ${unit}.${packs}`], result: 'Чернетка готова.' };
}

const SAFE_WORDS = 'Не підпускайте нікого до цього місця, доки не прийде фахівець.';

/** «Експлуатація»: finds or writes down a repair and gives it to a person. It never says how to repair anything. */
async function runMaintenance({ work, tools }) {
    const start = await readStart(work, tools);
    const text = `${start.text}\n${work.goal}`;
    const danger = readDanger(text);
    const risk = danger.length > 0;
    const subject = readBroken(start.closed ? work.goal : start.text) || readBroken(work.goal);
    const said = answerTo(work, 'place');
    const place = work.input.place || (said && (readPlace(said) || short(said, 80))) || readPlace(text);
    if (!place) return question(work, 'place', `${risk ? `Є ознаки небезпеки: ${danger.join(', ')}. ${SAFE_WORDS} ` : ''}Де саме це сталося? Напишіть зал або кімнату.`, [], { risk });

    const facts = [fact('Що сталося', subject), fact('Де', place, said ? 'Ваша відповідь' : 'Повідомлення'), ...(risk ? [fact('Ознаки небезпеки', danger.join(', '), 'Повідомлення')] : [])];
    const notDone = ['Порад із самостійного ремонту не давав.'];
    const similar = await tools.call('repairs.find_open', { subject, place });
    const twin = similar.ok ? similar.data.items[0] : null;
    if (twin && !risk) {
        const same = answerTo(work, `same_${twin.taskId}`);
        if (same === null) return question(work, `same_${twin.taskId}`, `Схожа заявка вже є: №${twin.taskId} «${short(twin.title, 120)}». Це та сама поломка?`, ['Так, та сама', 'Ні, інша']);
        if (/^\s*так/iu.test(same)) {
            return { type: 'submit', summary: `Ця поломка вже в роботі: задача №${twin.taskId}${twin.ownerName ? `, виконує ${twin.ownerName}` : ''}. Другої не створював.`, facts, actions: ['Знайшов наявну заявку.'], notDone, unknown: [], data: { repairTaskId: twin.taskId, reused: true } };
        }
    }

    const people = await tools.call('repairs.people');
    const technicians = people.ok ? people.data.items : [];
    const chosenName = answerTo(work, 'technician');
    const chosen = technicians.length === 1 ? technicians[0] : technicians.find(person => person.name === chosenName);
    // Danger does not wait for a choice: the first technician gets it now, and the person may give it to another.
    const owner = chosen || (risk && technicians[0]) || null;
    if (!owner && technicians.length) return question(work, 'technician', 'Кому передати ремонт?', technicians.map(person => person.name));
    const input = {
        subject, place, ownerUserId: owner ? owner.userId : work.responsibleUserId, date: work.today, priority: risk ? 'urgent' : 'high',
        note: [start.closed ? null : `Зі слів працівника: «${short(start.text)}»`, risk ? `Ознаки небезпеки: ${danger.join(', ')}. ${SAFE_WORDS}` : null].filter(Boolean).join('\n')
    };
    const repair = await tools.call('repairs.create', input, { key: `repair:${subject}:${place}`.slice(0, 120) });
    if (!repair.ok) return { type: 'submit', summary: 'Заявку на ремонт оформити не вдалося.', facts, actions: [], notDone: [refusal('Ремонт не оформив', repair), ...notDone], unknown: [], risk, data: {} };
    if (!owner) notDone.unshift('Техніка в CRM не знайшов, тому ремонт поки на вас. Передайте його фахівцеві.');
    facts.push(fact('Виконавець', owner ? owner.name : 'Ви'), fact('Строк', `${human(work.today)}, ${risk ? 'терміново' : 'важливо'}`));
    return {
        type: 'submit', risk, summary: `${risk ? 'Терміново. ' : ''}Ремонт передано: ${subject}, ${place}. Задача №${repair.data.taskId}.`,
        facts, actions: [`Створив задачу на ремонт №${repair.data.taskId}.`, ...(risk ? ['Сповістив виконавця одразу.'] : [])], notDone,
        unknown: ['Чи ремонт уже почали, видно в самій задачі.'], data: { repairTaskId: repair.data.taskId, reused: false }
    };
}

/** «Помічник»: a short extract of the task. Without a model it does not pretend to have thought about it. */
async function runGeneral({ work, tools }) {
    const start = await readStart(work, tools);
    const expected = answerTo(work, 'expected');
    if (start.text.trim().split(/\s+/).length < 4 && !work.criterion && expected === null) return question(work, 'expected', 'Що саме має бути в результаті? Напишіть одним реченням.');
    const lines = start.text.split('\n').map(line => line.trim()).filter(Boolean);
    return {
        type: 'submit', summary: `Зібрав задачу «${short(work.title || work.goal, 120)}» в один витяг.`,
        facts: [...(start.author ? [fact('Хто написав', start.author, 'Повідомлення')] : []), fact('Суть', short(lines[0] || work.goal)), ...(expected ? [fact('Очікуваний результат', short(expected), 'Ваша відповідь')] : []), fact('Строк', human(work.due), 'Задача')],
        actions: ['Прочитав задачу і джерело.'], notDone: ['ШІ ще не під’єднано: це витяг за готовим сценарієм. Я нічого не змінював.'],
        unknown: [...(lines.length > 1 ? [`У тексті ще рядків: ${lines.length - 1}.`] : []), ...(work.due ? [] : ['У задачі немає строку.'])], data: {}
    };
}

const ROLES = Object.freeze({ procurement: runProcurement, stock: runStock, maintenance: runMaintenance, general: runGeneral });

module.exports = { paid: false, run: context => (ROLES[context.work.agent.roleKey] || runGeneral)(context) };
