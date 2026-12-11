const assert = require('node:assert/strict');
const test = require('node:test');
const { formatChatSystemMessage } = require('../services/chatSystemMessage');

const BOOKING_CREATED = '📅 {date} {time} | {program_name} | {label}';
const BOOKING_CANCELLED = '❌ Скасовано: {date} {time} | {label}';

test('booking.created payload without label does not leak {label} into team chat', () => {
    const text = formatChatSystemMessage(BOOKING_CREATED, {
        date: '2026-12-12', time: '17:45', program_name: 'Мафія', program_code: 'MAF'
    });
    assert.equal(text, '📅 2026-12-12 17:45 | Мафія');
});

test('filled placeholders are kept unchanged', () => {
    assert.equal(
        formatChatSystemMessage(BOOKING_CANCELLED, { date: '2026-12-12', time: '14:30', label: 'КВ7(60)' }),
        '❌ Скасовано: 2026-12-12 14:30 | КВ7(60)'
    );
    assert.equal(
        formatChatSystemMessage(BOOKING_CREATED, { date: '2026-12-12', time: '17:45', program_name: 'Мафія', label: 'МФ(90)' }),
        '📅 2026-12-12 17:45 | Мафія | МФ(90)'
    );
});

test('missing placeholders in the middle or start drop their separator only', () => {
    assert.equal(
        formatChatSystemMessage('{label} | {date} {time}', { date: '2026-12-12', time: '10:00' }),
        '2026-12-12 10:00'
    );
    assert.equal(
        formatChatSystemMessage('📅 {date} | {program_name} | {room}', { date: '2026-12-12', room: 'VIP' }),
        '📅 2026-12-12 | VIP'
    );
    assert.equal(formatChatSystemMessage('{label}', {}), '');
});

test('uses the event bus interpolate when given', () => {
    const calls = [];
    const interpolate = (template, payload) => {
        calls.push(payload);
        return template.replace('{title}', payload.title);
    };
    assert.equal(formatChatSystemMessage('⚠️ Прострочена задача: {title}', { title: 'Кульки' }, interpolate), '⚠️ Прострочена задача: Кульки');
    assert.equal(calls.length, 1);
});
