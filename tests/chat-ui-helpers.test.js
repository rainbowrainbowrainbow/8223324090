'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const H = require('../js/chat-ui-helpers.js');

describe('ChatUiHelpers: temporary status', () => {
    const now = new Date('2026-12-23T12:00:00Z');

    it('counts the end from minutes or to midnight in Kyiv', () => {
        assert.equal(H.statusUntil('', now), null);
        assert.equal(H.statusUntil('30', now).toISOString(), '2026-12-23T12:30:00.000Z');
        assert.equal(H.statusUntil('day', now).toISOString(), '2026-12-23T22:00:00.000Z');
    });

    it('shows the end in Kyiv time and nothing once it is over', () => {
        assert.equal(H.statusLabel('Перерва', null, now), 'Перерва');
        assert.equal(H.statusLabel('Перерва', '2026-12-23T12:30:00Z', now), 'Перерва · до 14:30');
        assert.equal(H.statusLabel('Перерва', H.statusUntil('day', now), now), 'Перерва · до кінця дня');
        assert.equal(H.statusLabel('Перерва', '2026-12-23T12:00:00Z', now), '');
        assert.equal(H.statusLabel('', null, now), '');
    });
});

describe('ChatUiHelpers: Kyiv time for "Свій час"', () => {
    it('reads typed wall time as Europe/Kyiv winter time (UTC+2)', () => {
        assert.equal(H.kyivWallToDate('2026-12-17T09:30').toISOString(), '2026-12-17T07:30:00.000Z');
    });

    it('reads typed wall time as Europe/Kyiv summer time (UTC+3)', () => {
        assert.equal(H.kyivWallToDate('2026-07-01T09:30').toISOString(), '2026-07-01T06:30:00.000Z');
    });

    it('handles the day the clocks change (2026-03-29 03:00 -> 04:00 Kyiv)', () => {
        assert.equal(H.kyivWallToDate('2026-03-29T02:30').toISOString(), '2026-03-29T00:30:00.000Z');
        assert.equal(H.kyivWallToDate('2026-03-29T12:00').toISOString(), '2026-03-29T09:00:00.000Z');
        assert.equal(H.kyivWallToDate('2026-10-25T12:00').toISOString(), '2026-10-25T10:00:00.000Z');
    });

    it('returns null for empty or broken input', () => {
        assert.equal(H.kyivWallToDate(''), null);
        assert.equal(H.kyivWallToDate('tomorrow'), null);
        assert.equal(H.kyivWallToDate(null), null);
    });

    it('round-trips an instant through the Kyiv wall clock', () => {
        const instant = new Date('2026-12-17T22:45:00Z');
        assert.equal(H.dateToKyivWall(instant), '2026-12-18T00:45');
        assert.equal(H.kyivWallToDate(H.dateToKyivWall(instant)).toISOString(), instant.toISOString());
    });

    it('"tomorrow at 9:00" is tomorrow in Kyiv, even late evening UTC', () => {
        // 23:30 UTC on 17 Dec is already 01:30 on 18 Dec in Kyiv -> tomorrow is 19 Dec.
        const result = H.kyivTomorrowAt(9, new Date('2026-12-17T23:30:00Z'));
        assert.equal(result.toISOString(), '2026-12-19T07:00:00.000Z');
        const earlier = H.kyivTomorrowAt(9, new Date('2026-12-17T10:00:00Z'));
        assert.equal(earlier.toISOString(), '2026-12-18T07:00:00.000Z');
    });

    for (const tz of ['America/Los_Angeles', 'Asia/Tokyo', 'UTC']) {
        it('gives the same instants when the device time zone is ' + tz, () => {
            const script = [
                "const H=require('./js/chat-ui-helpers.js');",
                "console.log(JSON.stringify([",
                "H.kyivWallToDate('2026-12-17T09:30').toISOString(),",
                "H.dateToKyivWall(new Date('2026-12-17T22:45:00Z')),",
                "H.kyivTomorrowAt(9,new Date('2026-12-17T23:30:00Z')).toISOString()]))"
            ].join('');
            const run = spawnSync(process.execPath, ['-e', script], {
                cwd: path.join(__dirname, '..'),
                env: { ...process.env, TZ: tz },
                encoding: 'utf8'
            });
            assert.equal(run.status, 0, run.stderr);
            assert.deepEqual(JSON.parse(run.stdout), [
                '2026-12-17T07:30:00.000Z',
                '2026-12-18T00:45',
                '2026-12-19T07:00:00.000Z'
            ]);
        });
    }
});

describe('ChatUiHelpers: file size', () => {
    it('says "< 1 КБ" for a small file and "0 Б" only for an empty one', () => {
        assert.equal(H.formatFileSize(49), '< 1 КБ');
        assert.equal(H.formatFileSize(0), '0 Б');
        assert.equal(H.formatFileSize(1023), '< 1 КБ');
    });
    it('names the type by the extension, else by the MIME subtype', () => {
        assert.equal(H.fileTypeLabel('звіт.за.рік.pdf', 'application/octet-stream'), 'PDF');
        assert.equal(H.fileTypeLabel('photo', 'image/jpeg'), 'JPEG');
        assert.equal(H.fileTypeLabel('', ''), 'Файл');
    });
    it('uses КБ and МБ above', () => {
        assert.equal(H.formatFileSize(1024), '1.0 КБ');
        assert.equal(H.formatFileSize(1536), '1.5 КБ');
        assert.equal(H.formatFileSize(5 * 1024 * 1024), '5.0 МБ');
    });
    it('returns empty text for unknown sizes', () => {
        assert.equal(H.formatFileSize(undefined), '');
        assert.equal(H.formatFileSize(-1), '');
    });
});

describe('ChatUiHelpers: literal template placeholders', () => {
    it('drops "| {label}" from old booking messages', () => {
        assert.equal(H.stripPlaceholders('📅 17.12 15:00 | Квест | {label}'), '📅 17.12 15:00 | Квест');
        assert.equal(H.stripPlaceholders('❌ Скасовано: 17.12 15:00 | {label}'), '❌ Скасовано: 17.12 15:00');
        assert.equal(H.stripPlaceholders('📅 17.12 15:00 | {program_name} | {label}'), '📅 17.12 15:00');
    });
    it('drops a bare {label}', () => {
        assert.equal(H.stripPlaceholders('{label}'), '');
        assert.equal(H.stripPlaceholders('Бронь {label} підтверджена'), 'Бронь підтверджена');
    });
    it('leaves ordinary text and unrelated braces alone', () => {
        assert.equal(H.stripPlaceholders('Привіт, як справи?'), 'Привіт, як справи?');
        assert.equal(H.stripPlaceholders('const a = {x: 1}'), 'const a = {x: 1}');
        assert.equal(H.stripPlaceholders(''), '');
        assert.equal(H.stripPlaceholders(null), null);
    });
});

describe('ChatUiHelpers: message menu rules', () => {
    const menu = (message, chat) => H.messageMenuActions(message, chat).join(' ');

    it('offers no way to answer in a chat where only the CRM writes', () => {
        const actions = menu({}, { isDm: false, readOnly: true, canModerate: true }).split(' ');
        for (const name of ['reply', 'thread', 'dm', 'profile']) assert.ok(!actions.includes(name), name);
        assert.ok(actions.includes('copy'));
    });
    const channel = { isDm: false, canModerate: false };
    const moderated = { isDm: false, canModerate: true };
    const dm = { isDm: true, canModerate: false };
    const own = { isOwn: true };
    const other = { isOwn: false };
    const rows = [
        ['own, channel', own, channel, 'copy reply edit pin react thread forward readers bookmark remind create-task select delete'],
        ['another person, channel', other, channel, 'copy reply react profile dm thread forward bookmark remind create-task select'],
        ['own, channel, moderator', own, moderated, 'copy reply edit pin react thread forward readers bookmark remind mark-important create-task select delete'],
        ['another person, channel, moderator: no «Хто прочитав»', other, moderated, 'copy reply pin react profile dm thread forward bookmark remind mark-important create-task select delete'],
        ['own, direct chat', own, dm, 'copy reply edit pin react forward bookmark remind create-task select delete'],
        ['another person, direct chat', other, dm, 'copy reply pin react profile forward bookmark remind create-task select'],
        ['another person, direct chat, moderator', other, { isDm: true, canModerate: true }, 'copy reply pin react profile forward bookmark remind create-task select'],
        ['direct chat, thread that exists', { isOwn: false, hasThread: true }, dm, 'copy reply pin react profile thread forward bookmark remind create-task select'],
        ['own, blocked from writing: no edit, deletion stays', own, { isDm: false, writeBlocked: true }, 'copy reply pin react thread forward readers bookmark remind create-task select delete'],
        ['own forwarded message', { isOwn: true, isForwarded: true }, channel, 'copy reply pin react thread forward readers bookmark remind create-task select delete'],
        ['own forwarded message, direct chat, moderator', { isOwn: true, isForwarded: true }, { isDm: true, canModerate: true }, 'copy reply pin react forward bookmark remind create-task select delete'],
        ['a request gets its task from «Беру»', { kind: 'request' }, channel, 'copy reply react profile dm thread forward bookmark remind select'],
        ['a text or a photo goes into a booking', { fitsBooking: true }, channel, 'copy reply react profile dm thread forward bookmark remind create-task to-booking select'],
        ['a person who buys', other, { ...channel, canPurchase: true }, 'copy reply react profile dm thread forward bookmark remind purchase-need create-task select'],
        ['a person who buys, a request', { kind: 'request' }, { ...channel, canPurchase: true }, 'copy reply react profile dm thread forward bookmark remind purchase-need select'],
        ['a person who buys, a poll', { kind: 'poll' }, { ...channel, canPurchase: true }, 'copy reply react profile dm thread forward bookmark remind create-task select'],
        ['a person who buys, the chat of CRM', other, { isDm: true, readOnly: true, canPurchase: true }, 'copy pin react forward bookmark remind create-task select'],
        ['own sticker', { kind: 'sticker', isOwn: true }, channel, 'reply forward select delete'],
        ['own GIF, direct chat', { kind: 'gif', isOwn: true }, dm, 'reply forward select delete'],
        ['sticker of another person', { kind: 'sticker' }, channel, 'reply forward select'],
        ['sticker of another person, moderator', { kind: 'sticker' }, moderated, 'reply forward select delete'],
        ['GIF of another person, direct chat, moderator', { kind: 'gif' }, { isDm: true, canModerate: true }, 'reply forward select'],
        ['deleted', { isOwn: true, isDeleted: true }, moderated, ''],
        ['deleted sticker', { isOwn: true, isDeleted: true, kind: 'sticker' }, dm, '']
    ];
    for (const [name, message, chat, expected] of rows) {
        it(name, () => assert.equal(menu(message, chat), expected));
    }
});
