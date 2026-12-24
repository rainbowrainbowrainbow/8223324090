'use strict';

// П10-14, read-only proof. The first tick after Kyiv midnight runs a daily job
// before it is due; the job returns undefined, the guard records "success" and
// the real time of day is never reached. Nothing is sent and no database is used.
// When the fix is approved, these assertions must be inverted.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'services', 'scheduler.js'), 'utf8');
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { pool: {} } };
const { guardScheduler, skipSchedulerTracking } = require('../services/schedulerGuard');

const RealDate = Date;

function fakeDb() {
    let row;
    return {
        get row() { return row; },
        async query(sql, params) {
            if (/WITH claimed AS/.test(sql)) {
                if (row && row.result === 'success' && row.last_run_date === params[1]) {
                    return { rows: [{ ...row, claim_acquired: false }], rowCount: 1 };
                }
                row = { last_run_date: params[1], result: 'running' };
                return { rows: [{ ...row, claim_acquired: true }], rowCount: 1 };
            }
            if (/last_run_date = \$3, result = 'success'/.test(sql)) {
                row = { last_run_date: params[2], result: 'success' };
                return { rows: [{}], rowCount: 1 };
            }
            throw new Error('unexpected guard query');
        }
    };
}

function loadJob(name, sent) {
    const code = source.match(new RegExp(`async function ${name}\\(\\) \\{[\\s\\S]*?\\r?\\n\\}`));
    assert.ok(code, name);
    const kyivTime = () => new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).format(new Date());
    const kyivDate = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());
    const context = {
        skipSchedulerTracking,
        getKyivTimeStr: kyivTime,
        getKyivDateStr: kyivDate,
        getKyivDate: () => new Date(),
        getLastSent: async () => null,
        setLastSent: async () => {},
        pool: {
            query: async sql => ({
                rows: /reminder_time/.test(sql)
                    ? [{ value: '20:00' }]
                    : [
                        { key: 'digest_time', value: '10:00' },
                        { key: 'digest_time_weekday', value: '10:00' },
                        { key: 'digest_time_weekend', value: '10:00' }
                    ]
            })
        },
        buildAndSendDigest: async () => sent.push(name),
        sendTomorrowReminder: async () => sent.push(name),
        ensureRecurringAfishaForDate: async () => { sent.push(name); return 0; },
        digestSentToday: null,
        reminderSentToday: null,
        afishaRecurringCreatedToday: null,
        log: { info() {}, warn() {}, error(message, error) { throw error || new Error(message); } }
    };
    return vm.runInNewContext(`(${code[0]})`, { ...context, Date: global.Date });
}

for (const [name, due] of [['checkAutoDigest', '10:00'], ['checkAutoReminder', '20:00'], ['checkRecurringAfisha', '00:06']]) {
    test(`П10-14 ${name}: the midnight tick consumes the whole day`, async () => {
        let now = RealDate.parse('2026-12-23T00:00:30+02:00');
        global.Date = class extends RealDate {
            constructor(...args) { super(...(args.length ? args : [now])); }
            static now() { return now; }
        };
        try {
            const sent = [];
            const db = fakeDb();
            const tick = guardScheduler(name, loadJob(name, sent), { dedup: 'daily', dbPool: db });
            await tick();
            assert.equal(db.row.result, 'success', 'day is marked done before the job is due');
            now = RealDate.parse(`2026-12-23T${due}:30+02:00`);
            await tick();
            assert.deepEqual(sent, [], 'the job never runs at its configured time');
        } finally {
            global.Date = RealDate;
        }
    });

    test(`П10-14 ${name}: control, the job itself works when the first tick is on time`, async () => {
        const now = RealDate.parse(`2026-12-23T${due}:30+02:00`);
        global.Date = class extends RealDate {
            constructor(...args) { super(...(args.length ? args : [now])); }
            static now() { return now; }
        };
        try {
            const sent = [];
            await guardScheduler(name, loadJob(name, sent), { dedup: 'daily', dbPool: fakeDb() })();
            assert.deepEqual(sent, [name]);
        } finally {
            global.Date = RealDate;
        }
    });
}
