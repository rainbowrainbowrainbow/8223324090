'use strict';

const { validateChildBirthday } = require('./customerChildren');
const { ageOnDate, kyivDate } = require('./birthdayDates');

function normalizeLeadChildEdits(items, today = kyivDate()) {
    return items.map(item => {
        const raw = item?.birthday || item?.birthDate || item?.birth_date;
        if (!raw) return item;
        let birthday;
        try {
            birthday = validateChildBirthday(raw);
        } catch {
            throw new Error('Перевірте дату народження дитини');
        }
        if (birthday > today) throw new Error('Дата народження не може бути в майбутньому');
        const age = ageOnDate(birthday, today);
        if (age > 120) throw new Error('Перевірте рік народження дитини');
        return { ...item, birthday, age };
    });
}

function childChangeSummary(before, after) {
    const fields = items => items.map(({ name, age, birthday, notes }) => [name, age, birthday, notes]);
    if (JSON.stringify(fields(before)) === JSON.stringify(fields(after))) return '';
    const action = before.length < after.length ? 'Додано' : before.length > after.length ? 'Прибрано' : 'Змінено';
    return action + ' дані дитини';
}

module.exports = { normalizeLeadChildEdits, childChangeSummary };
