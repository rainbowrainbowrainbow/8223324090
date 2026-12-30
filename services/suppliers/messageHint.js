'use strict';

/**
 * «Закінчуються капці, залишилось 100 шт»: how many are left and which item of the warehouse it may be about. Only a hint for the
 * form of a need: a person sees it and confirms. Spec: docs/specs/suppliers.md, stage 5
 */
const { ofPark } = require('./parkWarehouse');

const LEFT = '(?:за)?лиши\\p{L}*|(?:з|за)?остал\\p{L}*';
// With one of these after it a number is money, a day, a time or the beginning of a longer number.
const OTHER_UNIT = '(?:грн|гривень|гривн[іяю]|uah|тис|тисяч\\p{L}*|(?:січ|берез|квіт|трав|черв|лип|серп|верес|жовт|груд)ня|лютого|листопада|числа|дн\\p{L}*|день|тиж\\p{L}*|годин\\p{L}*|хвилин\\p{L}*|місяц\\p{L}*)(?!\\p{L})';
const COUNT = `(?<![\\d.,]|\\d\\s)(\\d{1,6})(?!\\d|[.,:]\\d|\\s*(?:[\\d%₴]|${OTHER_UNIT}))`;
const AFTER = new RegExp(`(?:${LEFT})([^\\d.,;!?\\n]{0,30})${COUNT}`, 'iu');
const BEFORE = new RegExp(`(\\p{L}*\\s*)${COUNT}[^\\d.,;!?\\n]{0,15}(?:${LEFT})`, 'iu');
// «лишилось докупити 200», «замовте 40, лишилось мало», «лишилось до 14», «лишилось на 40 дітей»: another number.
const OTHER = /куп|замов|треб|потріб|взяти|(?:^|\s)(?:до|на|по)\s*$/iu;

/** The count that the message calls the rest. Any other number is not guessed about. */
function leftIn(text) {
    for (const pattern of [AFTER, BEFORE]) {
        const found = pattern.exec(text);
        if (found && !OTHER.test(found[1])) return Number(found[2]);
    }
    return null;
}

// What the chat itself writes when a photo, a video or a voice message comes without words: it names no item.
const STAND_IN = /^(?:📷\s*(?:\d+\s+)?фото|🎬\s*відео|голосове повідомлення \(\d+ с\))$/iu;

const MAX_WORDS = 40;
/** «капців» and «Капці» have one beginning. Short words («шт», «пар») say nothing about the item. */
const beginning = word => word.slice(0, Math.max(4, word.length - 2));

function wordsOf(text) {
    if (STAND_IN.test(String(text || '').trim())) return [];
    const words = String(text || '').toLowerCase().match(/[\p{L}’'ʼ-]{4,}/gu) || [];
    return [...new Set(words)].slice(0, MAX_WORDS);
}

/** → { reportedQuantity, stockItem, search }: one item when it is the only one that fits best, otherwise words to look for. */
async function hintOf(db, text) {
    const words = wordsOf(text);
    const reportedQuantity = leftIn(String(text || ''));
    if (!words.length) return { reportedQuantity, stockItem: null, search: '' };
    const { rows } = await db.query(
        `SELECT ws.id, ws.name, ws.quantity, ws.unit, ws.sku, wl.name AS location_name, named.words, named.hits
           FROM warehouse_stock ws
           LEFT JOIN warehouse_locations wl ON wl.id = ws.location_id AND ${ofPark('wl')}
           CROSS JOIN LATERAL (SELECT array_agg(word) AS words, COUNT(*)::int AS hits FROM unnest($1::text[]) word WHERE strpos(lower(ws.name), word) > 0) named
          WHERE ws.is_active AND ${ofPark('ws')} AND named.hits > 0
          ORDER BY named.hits DESC, ws.name, ws.id LIMIT 2`, [[...new Set(words.map(beginning))]]);
    const [best, next] = rows;
    if (!best) return { reportedQuantity, stockItem: null, search: '' };
    const clear = !next || next.hits < best.hits;
    return {
        reportedQuantity,
        stockItem: clear ? { id: best.id, name: best.name, quantity: best.quantity, unit: best.unit, sku: best.sku || null, locationName: best.location_name || null } : null,
        search: clear ? '' : best.words[0]
    };
}

module.exports = { hintOf, leftIn, wordsOf };
