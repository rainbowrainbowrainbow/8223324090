'use strict';

// Words typed instead of a name: two such children may well be twins.
const PLACEHOLDER_NAMES = new Set([
    'дитина', 'дитинка', 'діти', 'іменинник', 'іменинниця', 'син', 'синок', 'донька', 'дочка', 'доня',
    'хлопчик', 'дівчинка', 'малюк', 'малюка', 'близнюк', 'близнюки', 'двійня', 'ребенок', 'мальчик',
    'девочка', 'сын', 'именинник', 'именинница', 'child', 'kid', 'boy', 'girl', 'test', 'тест'
]);

/** Whether the text names one child. `nameKey` is `childIdentityName` of the same child. */
function isUsableChildName(nameKey, name) {
    const words = String(nameKey || '').replace(/\d+/g, '').split(' ').filter(Boolean);
    return /\p{L}/u.test(nameKey || '') && !/[,;\r\n]/.test(name || '')
        && !words.every(word => PLACEHOLDER_NAMES.has(word));
}

module.exports = { isUsableChildName };
