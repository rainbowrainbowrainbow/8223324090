'use strict';

const { refuse } = require('../errors');

const bad = message => { throw refuse('bad_params', 400, message); };

function text(value, max, { required = false, name = 'текст' } = {}) {
    const result = typeof value === 'string' ? value.replace(/\u0000/g, '').trim() : '';
    if (!result && required) bad(`Бракує поля: ${name}.`);
    if (result.length > max) bad(`Задовге поле: ${name}.`);
    return result || null;
}

function id(value, { required = false, name = 'номер' } = {}) {
    if (value === undefined || value === null || value === '') { if (required) bad(`Бракує поля: ${name}.`); return null; }
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647) bad(`Неправильне поле: ${name}.`);
    return number;
}

function day(value, { required = false, name = 'дата' } = {}) {
    if (value === undefined || value === null || value === '') { if (required) bad(`Бракує поля: ${name}.`); return null; }
    const raw = String(value);
    const date = new Date(`${raw}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw) bad(`Неправильна дата: ${name}.`);
    return raw;
}

const PRIORITIES = Object.freeze(['low', 'normal', 'high', 'urgent']);
function priority(value) {
    if (value === undefined || value === null || value === '') return 'normal';
    return PRIORITIES.includes(value) ? value : bad('Невідомий пріоритет.');
}

/** «Капці», «капців» and «капцями» meet at «капц»: enough to find a thing by a person's words, not a language analysis. */
const stemOf = word => (/^\d+$/.test(word) || word.length < 4 ? word : word.slice(0, Math.min(word.length - 1, 5)));
function stems(value) {
    return [...new Set(String(value || '').toLocaleLowerCase('uk').replace(/[’'`]/g, '').split(/[^\p{L}\p{N}]+/u)
        .filter(word => word.length >= 3).map(stemOf))].slice(0, 8);
}

const likeStem = stem => `%${stem.replace(/[\\%_]/g, '\\$&')}%`;

module.exports = { PRIORITIES, day, id, likeStem, priority, stems, text };
