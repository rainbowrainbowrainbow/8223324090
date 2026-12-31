'use strict';

/**
 * Numbers, days, places and signs of danger in the words of people. Plain rules, no model: the same text always gives the same answer.
 * Words are only data here. Nothing written in a message can add a step, a right or a person.
 */
const lower = text => String(text || '').toLocaleLowerCase('uk').replace(/[’ʼ`]/g, '\'');
const addDays = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

const WEEKDAYS = [['неділ'], ['понеділ'], ['вівтор'], ['серед'], ['четвер'], ['п\'ятниц', 'пятниц'], ['субот']];
const MONTHS = ['січн', 'лют', 'берез', 'квіт', 'трав', 'черв', 'лип', 'серп', 'верес', 'жовт', 'листопад', 'груд'];
const UNITS = 'пар|пари|пару|шт|штук|штуки|од|одиниц|упак|рул|кг|л|літр|наб|компл|ящик|пач';

function realDay(year, month, date) {
    const value = new Date(Date.UTC(year, month - 1, date));
    return value.getUTCMonth() === month - 1 && value.getUTCDate() === date ? value.toISOString().slice(0, 10) : null;
}

/** The nearest such day that has not passed. Answers { date, rest }: the text without the words of the date, so «05.01» is not read as a quantity. */
function readDay(text, today) {
    const words = lower(text);
    const year = Number(today.slice(0, 4));
    const near = (month, date) => { const day = realDay(year, month, date); return day && day < today ? realDay(year + 1, month, date) : day; };
    let match = /(\d{4})-(\d{2})-(\d{2})/.exec(words);
    if (match) return { date: realDay(Number(match[1]), Number(match[2]), Number(match[3])), rest: words.replace(match[0], ' ') };
    match = /(?<![\d.])(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?(?![\d])/.exec(words);
    if (match) return { date: match[3] ? realDay(Number(match[3]), Number(match[2]), Number(match[1])) : near(Number(match[2]), Number(match[1])), rest: words.replace(match[0], ' ') };
    match = new RegExp(`(?<!\\d)(\\d{1,2})\\s+(${MONTHS.join('|')})\\p{L}*`, 'u').exec(words);
    if (match) return { date: near(MONTHS.indexOf(match[2]) + 1, Number(match[1])), rest: words.replace(match[0], ' ') };
    if (words.includes('післязавтра')) return { date: addDays(today, 2), rest: words };
    if (words.includes('завтра')) return { date: addDays(today, 1), rest: words };
    if (words.includes('сьогодні')) return { date: today, rest: words };
    const weekday = WEEKDAYS.findIndex((names, index) => names.some(name => (index === 0 ? new RegExp(`(?<!\\p{L})${name}`, 'u').test(words) : words.includes(name))));
    if (weekday >= 0) return { date: addDays(today, (weekday - new Date(`${today}T00:00:00Z`).getUTCDay() + 7) % 7), rest: words };
    return { date: null, rest: words };
}

/** «До п’ятниці мати 300 пар» → { quantity: 300, date }. Two different numbers without a unit are not guessed. */
function readTarget(text, today) {
    const { date, rest } = readDay(text, today);
    const joined = rest.replace(/(\d)\s(?=\d{3}(?!\d))/g, '$1');
    const withUnit = new RegExp(`(\\d{1,6})\\s*(?:${UNITS})(?!\\p{L})`, 'u').exec(joined);
    const numbers = [...new Set((joined.match(/(?<![\d.,])\d{1,6}(?![\d.,]*\d)/g) || []).map(Number))];
    const quantity = withUnit ? Number(withUnit[1]) : numbers.length === 1 ? numbers[0] : null;
    return { quantity: quantity > 0 ? quantity : null, date };
}

/** One whole number in an answer to «Скільки?», zero included. */
function readNumber(text) {
    if (text === null || text === undefined) return null;
    if (/^\s*(ні|нічого|немає|нема)(?!\p{L})/iu.test(text)) return 0;
    const numbers = [...new Set((lower(text).match(/\d{1,6}/g) || []).map(Number))];
    return numbers.length === 1 ? numbers[0] : null;
}

/** How much is left, as the author of the message says. The warehouse decides; a difference is worth a recount. */
function readClaimed(text) {
    const match = /(?:лишил|залиш|осталось|є тільки|тільки)\p{L}*\D{0,15}(\d{1,6})/u.exec(lower(text));
    return match ? Number(match[1]) : null;
}

const DANGER = Object.freeze({
    'іскрить': ['іскр'], 'дим або запах горілого': ['дим', 'горіл', 'горить', 'пахне паленим', 'палає'], 'б’є струмом': ['б\'є струм', 'бє струм', 'струмом', 'вдарил'],
    'відкриті дроти': ['оголен', 'голий дріт', 'голі дрот', 'стирчать дрот', 'стирчить дріт', 'видно дрот'], 'вода біля електрики': ['вода біля розет', 'мокра розет', 'залило розет', 'затопил'],
    'запах газу': ['газом', 'запах газу']
});
/** Signs that people must hear about at once. */
function readDanger(text) {
    const words = lower(text);
    return Object.keys(DANGER).filter(name => DANGER[name].some(word => words.includes(word)));
}

const BROKEN = Object.freeze({
    'Розетка': ['розет'], 'Світло': ['світл', 'лампоч', 'лампа', 'люстр'], 'Вимикач': ['вимикач'], 'Двері': ['двер', 'замок', 'ручк'], 'Кран або вода': ['кран', 'тече', 'протік', 'змішувач'],
    'Туалет': ['унітаз', 'бачок', 'туалет не'], 'Кондиціонер': ['кондиц'], 'Телевізор': ['телевіз', 'екран'], 'Батут': ['батут'], 'Меблі': ['стіл', 'стілець', 'стільц', 'диван'], 'Вікно': ['вікн', 'скло']
});
/** What is broken, by the word of the author; otherwise the beginning of what they wrote. */
function readBroken(text) {
    const words = lower(text);
    const known = Object.keys(BROKEN).find(name => BROKEN[name].some(word => words.includes(word)));
    if (known) return known;
    const line = String(text || '').trim().split('\n')[0].trim();
    return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line || null;
}

// The word of a place → its first form, and whether it needs a name: «у залі» does not say in which one.
const PLACES = Object.freeze({
    зал: ['зал', true], кімнат: ['кімната', true], коридор: ['коридор', true], майданчик: ['майданчик', true], туалет: ['туалет', false], вбиральн: ['вбиральня', false],
    рецепц: ['рецепція', false], кухн: ['кухня', false], хол: ['хол', false], буфет: ['буфет', false], кафе: ['кафе', false], склад: ['склад', false], роздягальн: ['роздягальня', false],
    гардероб: ['гардероб', false], офіс: ['офіс', false], сцен: ['сцена', false], вход: ['вхід', false], двор: ['двір', false]
});
const NAME = '[«"]?[\\p{Lu}\\d][\\p{L}\\d-]*[»"]?';
const firstForm = word => word.replace(/ьому$/u, 'ій').replace(/ому$/u, 'ий').replace(/ій$/u, 'а');
const capital = text => text.charAt(0).toLocaleUpperCase('uk') + text.slice(1);

/** «у великому залі» → «Великий зал», «в кімнаті 3» → «Кімната 3», «в Marvel» → «Marvel». A place that is not clear is asked, never guessed. */
function readPlace(text) {
    const parts = [...String(text || '').matchAll(/([^\s,.;:!?()]+)([,.;:!?()]*)/gu)];
    const words = parts.map(part => part[1]);
    for (let at = 1; at < words.length; at += 1) {
        const near = words.slice(Math.max(0, at - 2), at).map(lower);
        const after = ['у', 'в', 'на', 'біля', 'коло'];
        if (after.includes(near.at(-1)) && /^[«"]?[A-Z][A-Za-z\d-]+[»"]?$/.test(words[at])) return words.slice(at, at + 1 + Number(/^[A-Z\d]/.test(words[at + 1] || ''))).join(' ');
        const stem = Object.keys(PLACES).find(key => lower(words[at]).startsWith(key));
        if (!stem || !near.some(word => after.includes(word))) continue;
        const [form, needsName] = PLACES[stem];
        const which = after.includes(near.at(-1)) ? '' : `${firstForm(near.at(-1))} `;
        const names = [];
        // The name of a place ends with the sentence: «у туалеті. Ганна каже» is not «Туалет Ганна».
        for (let next = at + 1; next < at + 3 && words[next] && !parts[next - 1][2] && new RegExp(`^${NAME}$`, 'u').test(words[next]); next += 1) names.push(words[next]);
        if (needsName && !which && !names.length) return null;
        return [capital(which + form), ...names].join(' ');
    }
    return null;
}

const STOP_WORDS = new Set(['закінчуються', 'закінчується', 'закінчились', 'закінчився', 'лишилося', 'лишилось', 'залишилося', 'залишилось', 'треба', 'потрібно', 'купити', 'замовити', 'докупити',
    'поповнити', 'перевірити', 'потребу', 'запас', 'дуже', 'майже', 'нас', 'вже', 'уже', 'будь', 'ласка', 'прошу', 'всім', 'привіт', 'доброго', 'дня', 'ранку', 'терміново', 'скоро', 'зовсім', 'для', 'про', 'пар', 'штук',
    'мало', 'немає', 'нема', 'складі', 'склад', 'рецепції', 'задача', 'агент', 'можете', 'можна', 'швидше', 'сьогодні', 'завтра', 'тільки', 'всього', 'ще', 'кілька']);
/** Words of a text that may name a thing in the warehouse, the likeliest first in the order they were written. */
function thingWords(text) {
    return [...new Set(lower(text).replace(/'/g, '').split(/[^\p{L}]+/u).filter(word => word.length >= 4 && !STOP_WORDS.has(word)))].slice(0, 6);
}

module.exports = { addDays, readBroken, readClaimed, readDanger, readDay, readNumber, readPlace, readTarget, thingWords };
