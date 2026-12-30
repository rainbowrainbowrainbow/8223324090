const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let state;

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    [
        '../db',
        '../middleware/auth',
        '../routes/afisha',
        '../services/backup',
        '../services/booking',
        '../services/bookingCleaningTask',
        '../services/bookingVisibility',
        '../services/businessContext',
        '../services/chatService',
        '../services/customerChildren',
        '../services/eventBus',
        '../services/taskEngine',
        '../services/music-delivery',
        '../services/pinataMode',
        '../services/recurringTaskWorker',
        '../services/scheduler',
        '../services/schedulerGuard',
        '../services/taskAutomationPolicy',
        '../services/taskBusinessScope',
        '../services/taskScheduling',
        '../services/taskTaxonomy',
        '../services/telegram',
        '../services/templates',
        '../services/timelineBusinessScope',
        '../services/websocket',
        '../utils/logger'
    ].forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

function compact(sql) {
    return String(sql).replace(/\s+/g, ' ').trim();
}

function rows(items = [], rowCount = items.length) {
    return { rows: items.map(item => ({ ...item })), rowCount };
}

function resetState(overrides = {}) {
    state = {
        date: '2026-06-29',
        time: '12:34',
        kyivDate: new Date('2026-06-29T12:34:00+03:00'),
        chatId: 'ops-chat',
        queries: [],
        queryMocks: [],
        sends: [],
        broadcasts: [],
        publishedEvents: [],
        createdTasks: [],
        checklistSubtasks: [],
        afishaDistributionCalls: [],
        deliveredAnnouncements: [],
        logs: [],
        resetMonthlyPointsCalls: 0,
        ...overrides
    };
}

function onQuery(name, matcher, handler, options = {}) {
    state.queryMocks.push({
        name,
        matcher,
        handler,
        once: options.once !== false
    });
}

function queryIncludes(...needles) {
    return text => needles.every(needle => text.includes(needle));
}

function createFakePool() {
    const db = {
        async query(sql, params = []) {
            const text = compact(sql);
            state.queries.push({ text, params });
            const index = state.queryMocks.findIndex(mock => mock.matcher(text, params));
            if (index === -1) {
                throw new Error(`Unexpected scheduler static job query: ${text}`);
            }
            const mock = state.queryMocks[index];
            if (mock.once) state.queryMocks.splice(index, 1);
            return mock.handler(text, params);
        }
    };
    db.connect = async () => ({ query: db.query, release() {} });
    return db;
}

function mockLastSent(key, value = null, options = {}) {
    onQuery(`last_${key}`, (text, params) => (
        text === 'SELECT value FROM settings WHERE key = $1' && params[0] === `last_${key}`
    ), () => rows(value ? [{ value }] : []), options);
}

function mockSetLastSent(key, options = {}) {
    onQuery(`set_last_${key}`, (text, params) => (
        text.startsWith('INSERT INTO settings (key, value) VALUES ($1, $2)') && params[0] === `last_${key}`
    ), () => rows([], 1), options);
}

function loadScheduler() {
    clearModules();
    installMock('../db', { pool: createFakePool() });
    installMock('../utils/logger', {
        createLogger: name => ({
            info: (...args) => state.logs.push({ level: 'info', name, args }),
            warn: (...args) => state.logs.push({ level: 'warn', name, args }),
            error: (...args) => state.logs.push({ level: 'error', name, args })
        })
    });
    installMock('../services/telegram', {
        sendTelegramMessage: async (chatId, text, options) => {
            state.sends.push({ chatId, text, options });
            return { ok: true, result: { message_id: state.sends.length } };
        },
        getConfiguredChatId: async () => state.chatId,
        telegramRequest: async () => ({ ok: true }),
        scheduleAutoDelete: async () => {}
    });
    installMock('../services/booking', {
        ensureDefaultLines: async () => {},
        getKyivDate: () => state.kyivDate,
        getKyivDateStr: () => state.date,
        getKyivTimeStr: () => state.time,
        timeToMinutes: value => {
            const [hours, minutes] = String(value || '00:00').split(':').map(Number);
            return hours * 60 + minutes;
        },
        minutesToTime: value => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
    });
    installMock('../services/backup', { sendBackupToTelegram: async () => ({ success: true }) });
    installMock('../services/templates', { formatAfishaBlock: () => '' });
    installMock('../services/pinataMode', {
        CLIENT_PINATA_FILLER_LABEL: 'client',
        isClientOwnedPinataFiller: () => false
    });
    installMock('../services/bookingVisibility', {
        getVisibleBookingScope: () => ({ sql: '', scopeSource: 'scheduler-test' }),
        canViewBooking: () => true
    });
    installMock('../services/taskTaxonomy', {
        createChecklistSubtasks: async (pool, taskId, key) => state.checklistSubtasks.push({ taskId, key })
    });
    installMock('../services/taskScheduling', {
        processMissedSlots: async () => ({ processedCount: 0 })
    });
    installMock('../services/timelineBusinessScope', {
        DEFAULT_TIMELINE_CONTEXT: 'event_genix',
        pushDefaultTimelineBusinessContext: () => 'TRUE'
    });
    installMock('../services/businessContext', {
        DEFAULT_BUSINESS_CONTEXT: 'event_genix',
        pushBusinessContextCondition: () => 'TRUE'
    });
    installMock('../services/customerChildren', { isCustomerChildrenStorageMissing: () => false });
    installMock('../services/taskBusinessScope', {
        DEFAULT_TASK_BUSINESS_CONTEXT: 'event_genix',
        activeTaskBusinessContext: value => value || 'event_genix',
        pushTaskBusinessScopeCondition: () => 'TRUE'
    });
    installMock('../routes/afisha', {
        distributeAfishaForDate: async date => state.afishaDistributionCalls.push(date)
    });
    installMock('../services/eventBus', {
        publish: async (eventName, payload, idempotencyKey) => {
            state.publishedEvents.push({ eventName, payload, idempotencyKey });
        }
    });
    installMock('../services/bookingCleaningTask', {
        cleaningTaskMatchesBookingSql: () => "t.control_meta #>> '{bookingAction,operation}' = 'cleaning'",
        ensureBookingCleaningTask: async (_pool, { bookingId, fields }, createTask) => ({
            disposition: 'created', task: await createTask({ ...fields, source_id: bookingId })
        })
    });
    installMock('../services/taskEngine', {
        createTask: async task => {
            state.createdTasks.push(task);
            return { id: 900 + state.createdTasks.length, ...task };
        },
        resetMonthlyPoints: async () => {
            state.resetMonthlyPointsCalls += 1;
        },
        processReminders: async () => {}
    });
    installMock('../services/taskAutomationPolicy', {
        buildMachineTaskControlMetaPatch: (source, meta) => ({ source, ...meta }),
        taskPeriodStartSql: () => 'date', taskPeriodEndSql: () => 'date'
    });
    installMock('../services/websocket', {
        broadcastToChannel: (channelId, eventName, payload) => {
            state.broadcasts.push({ channelId, eventName, payload });
        }
    });
    installMock('../services/chatService', {
        mapMessageRow: row => ({ id: row.id, text: row.text || '' })
    });
    installMock('../services/music-delivery', {
        isCronDue: () => true,
        deliverAnnouncement: async ann => {
            state.deliveredAnnouncements.push(ann.id);
            return { success: false, mode: 'test', detail: 'planned failure' };
        }
    });
    installMock('../services/schedulerGuard', {
        skipSchedulerTracking: () => ({ skipSchedulerTracking: true })
    });
    return require('../services/scheduler');
}

describe('static-only scheduler job behavior coverage', () => {
    beforeEach(() => resetState());
    afterEach(() => clearModules());

    it('time-gated jobs do not touch DB, Telegram, or services outside their scheduler window', async () => {
        const scheduler = loadScheduler();

        for (const jobName of [
            'checkRecurringAfisha',
            'checkWorkDayTriggers',
            'checkStreakUpdates',
            'checkBirthdayGreetings',
            'checkBirthdayReminders',
            'checkDormantCustomers',
            'checkCustomerRetention',
            'checkHotLeads',
            'checkTeamPulseReminder',
            'checkChatDailyDigest'
        ]) {
            await scheduler[jobName]();
        }

        await scheduler.checkRecurringTasks({ now: Date.parse('2026-06-29T00:04:00+03:00') });
        assert.equal(state.queries.length, 0);
        assert.equal(state.sends.length, 0);
        assert.equal(state.broadcasts.length, 0);
        assert.equal(state.createdTasks.length, 0);
        assert.equal(state.resetMonthlyPointsCalls, 0);
    });

    it('recurring task creation commits a template receipt and skips a second same-day tick', async () => {
        resetState({ kyivDate: new Date('2026-06-12T13:05:00+03:00') });
        const template = { id: 41, title: 'Open shift checklist', description: 'Routine', priority: 'normal',
            assigned_to: 'director', recurrence_pattern: 'daily', category: 'routine',
            default_task_kind: 'checklist', business_context: 'event_genix' };
        const dueTemplates = queryIncludes('FROM task_templates AS template', 'NOT EXISTS');
        onQuery('unprocessed template', dueTemplates, () => rows([template]));
        onQuery('processed template', dueTemplates, () => rows());
        onQuery('transaction begin', text => text === 'BEGIN', () => rows());
        onQuery('active template', queryIncludes('SELECT * FROM task_templates', 'FOR SHARE'), () => rows([template]));
        onQuery('claim occurrence', queryIncludes('INSERT INTO recurring_task_occurrences'), () => rows([], 1));
        onQuery('no preexisting task', queryIncludes('SELECT id FROM tasks', 'template_id'), () => rows());
        onQuery('person named in the template', queryIncludes('SELECT 1 FROM users'), () => rows([{}]));
        onQuery('task receipt', queryIncludes('UPDATE recurring_task_occurrences'), () => rows([], 1));
        onQuery('commit', text => text === 'COMMIT', () => rows());
        // The park schedule rule is read on every tick; switched off here so this test covers templates only.
        onQuery('park schedule rule', queryIncludes('FROM park_schedule_task_rule WHERE'), () => rows([{
            business_context: 'event_genix', enabled: false, first_half_create_day: 21, first_half_due_day: null,
            second_half_create_day: 4, second_half_due_day: 15, due_time: '23:59:00', updated_at: null
        }]), { once: false });
        onQuery('park schedule groups', queryIncludes('FROM park_schedule_task_rule_groups'), () => rows(), { once: false });
        // Location rounds share the tick; no rule is due here.
        for (const table of ['UPDATE location_round_scans', 'FROM location_round_rules', 'FROM location_round_tasks round', 'FROM repair_report_settings']) {
            onQuery(table, queryIncludes(table), () => rows(), { once: false });
        }
        const scheduler = loadScheduler();

        await scheduler.checkRecurringTasks({ now: state.kyivDate.getTime() });
        await scheduler.checkRecurringTasks({ now: state.kyivDate.getTime() });

        assert.equal(state.createdTasks.length, 1);
        assert.equal(state.createdTasks[0].control_meta.source, 'recurring_task_template');
        assert.equal(state.createdTasks[0].task_kind, 'action');
        assert.equal(state.checklistSubtasks.length, 0);
        assert.equal(state.queries.filter(query => query.text.includes('UPDATE recurring_task_occurrences')).length, 1);
    });

    it('birthday greetings send once per process after the persistent marker is written', async () => {
        resetState({ time: '09:00', kyivDate: new Date('2026-06-29T09:00:00+03:00') });
        mockLastSent('birthday_greeting');
        mockSetLastSent('birthday_greeting');
        onQuery('birthday customer rows', queryIncludes('WITH birthday_sources AS', 'FROM customers c'), () => rows([
            {
                id: 7,
                name: 'Test Parent',
                phone: '+380000000000',
                child_name: 'Test Child',
                child_birthday: '2020-06-29',
                total_bookings: 3,
                total_spent: 1200
            },
            { id: 8, name: 'Never Call Parent', phone: '+380000000008', child_name: 'Other Child', child_birthday: '2020-06-29' }
        ]));
        onQuery('families that asked never to call', queryIncludes('customer_call_optouts'), () => rows([{ id: 8 }]));
        const scheduler = loadScheduler();

        await scheduler.checkBirthdayGreetings();
        await scheduler.checkBirthdayGreetings();

        assert.equal(state.sends.length, 1);
        assert.match(state.sends[0].text, /ДНІ НАРОДЖЕННЯ СЬОГОДНІ/);
        assert.match(state.sends[0].text, /Test Parent/);
        assert.doesNotMatch(state.sends[0].text, /Never Call Parent/);
        assert.equal(state.queries.filter(query => query.text.includes('WITH birthday_sources AS')).length, 1);
    });

    it('customer retention publishes one idempotent event per candidate and skips a duplicate tick', async () => {
        resetState({ time: '09:00', kyivDate: new Date('2026-06-29T09:00:00+03:00') });
        onQuery('retention candidates', queryIncludes('FROM customers c', 'customer_retention_log'), () => rows([
            {
                id: 77,
                name: 'Dormant Parent',
                phone: '+380000000001',
                days_since: 75,
                business_context: 'event_genix'
            }
        ]));
        onQuery('retention log insert', queryIncludes('INSERT INTO customer_retention_log'), () => rows([], 1));
        const scheduler = loadScheduler();

        await scheduler.checkCustomerRetention();
        await scheduler.checkCustomerRetention();

        assert.equal(state.publishedEvents.length, 1);
        assert.equal(state.publishedEvents[0].eventName, 'customer.retention');
        assert.equal(state.publishedEvents[0].idempotencyKey, 'retention_77_2026-06-29');
        assert.equal(state.queries.filter(query => query.text.includes('INSERT INTO customer_retention_log')).length, 1);
    });

    it('auto-report exits after settings when no destination chat is configured', async () => {
        onQuery('auto report settings', text => text === "SELECT key, value FROM settings WHERE key IN ('auto_report_time', 'auto_report_chat_id')", () => rows([
            { key: 'auto_report_time', value: '20:00' }
        ]));
        const scheduler = loadScheduler();

        await scheduler.checkAutoReport();

        assert.equal(state.sends.length, 0);
        assert.equal(state.queries.length, 1);
    });

    it('auto-report prints kopecks when a sum has them and leaves whole sums as they were', async () => {
        for (const [revenue, average, expected] of [
            ['4320', 2160, ['Виручка: <b>4,320 ₴', 'Сер. чек: <b>2,160 ₴']],
            ['181.00', 90.5, ['Виручка: <b>181 ₴', 'Сер. чек: <b>90,50 ₴']],
            // One message never uses the comma both for thousands and for kopecks.
            ['7361.00', 2453.67, ['Виручка: <b>7 361 ₴', 'Сер. чек: <b>2 453,67 ₴']],
            ['3868.74', 1934.37, ['Виручка: <b>3 868,74 ₴', 'Сер. чек: <b>1 934,37 ₴']]
        ]) {
            resetState({ time: '20:00' });
            onQuery('auto report settings', queryIncludes("key IN ('auto_report_time', 'auto_report_chat_id')"), () => rows([
                { key: 'auto_report_time', value: '20:00' }, { key: 'auto_report_chat_id', value: '-100' }
            ]));
            mockLastSent('auto_report');
            mockSetLastSent('auto_report');
            onQuery('day totals', queryIncludes('AS avg_check'), () => rows([{ total: 2, confirmed: 2, revenue, avg_check: average }]));
            onQuery('day tasks', queryIncludes('FROM tasks'), () => rows([{ total: 0, done: 0 }]));
            onQuery('top programs', queryIncludes('AS program'), () => rows([]));
            await loadScheduler().checkAutoReport();
            assert.equal(state.sends.length, 1);
            const text = state.sends[0].text.replace(/\u00a0/g, ' ');
            for (const part of expected) assert.ok(text.includes(part), text);
        }
    });

    it('expired chat cleanup updates each claimed row once and broadcasts only deleted messages', async () => {
        onQuery('expired chat rows', queryIncludes('FROM chat_messages', 'expires_at IS NOT NULL'), () => rows([
            { id: 101, channel_id: 'general' }
        ]));
        onQuery('expired chat update', queryIncludes('UPDATE chat_messages SET deleted_at = NOW()'), () => rows([], 1));
        onQuery('expired chat rows second tick', queryIncludes('FROM chat_messages', 'expires_at IS NOT NULL'), () => rows([]));
        const scheduler = loadScheduler();

        await scheduler.checkExpiredChatMessages();
        await scheduler.checkExpiredChatMessages();

        assert.equal(state.broadcasts.length, 1);
        assert.deepEqual(state.broadcasts[0], {
            channelId: 'general',
            eventName: 'chat:delete',
            payload: { channelId: 'general', messageId: 101 }
        });
        assert.equal(state.queries.filter(query => query.text.startsWith('UPDATE chat_messages SET deleted_at')).length, 1);
    });

    it('polling-style jobs with no eligible rows do not create side effects', async () => {
        for (const [name, setup] of [
            ['checkAutoReviewRequests', () => {
                onQuery('nps detractors empty', queryIncludes('FROM event_reviews er', 'er.nps_score BETWEEN 0 AND 6'), () => rows([]));
                onQuery('nps promoters empty', queryIncludes('FROM event_reviews er', 'er.nps_score >= 9'), () => rows([]));
            }],
            ['checkRecurringAnnouncements', () => {
                onQuery('recurring announcements empty', queryIncludes('FROM announcements', "schedule_type = 'recurring'"), () => rows([]));
            }],
            ['checkEventPipeline', () => {
                onQuery('event pipeline t24 empty', queryIncludes('booking_pipeline bp', "bp.stage = 't24_sent'"), () => rows([]));
                onQuery('event pipeline day of empty', queryIncludes('booking_pipeline bp', "bp.stage = 'day_of_prep'"), () => rows([]));
                onQuery('event pipeline completed empty', queryIncludes('booking_pipeline bp', "bp.stage = 'completed'"), () => rows([]));
            }],
            ['checkNpsFollowUp', () => {
                onQuery('follow-up detractors empty', queryIncludes('FROM event_reviews er', 'er.nps_score BETWEEN 0 AND 6'), () => rows([]));
                onQuery('follow-up promoters empty', queryIncludes('FROM event_reviews er', 'er.nps_score >= 9'), () => rows([]));
            }],
            ['checkCleaningTasks', () => {
                onQuery('cleaning empty', queryIncludes('FROM bookings b', 'FROM cleaning_tasks'), () => rows([]));
            }]
        ]) {
            resetState();
            setup();
            const scheduler = loadScheduler();
            await scheduler[name]();
            assert.equal(state.sends.length, 0, `${name} must not send Telegram without eligible rows`);
            assert.equal(state.broadcasts.length, 0, `${name} must not broadcast without eligible rows`);
            assert.equal(state.publishedEvents.length, 0, `${name} must not publish events without eligible rows`);
        }
    });

    it('event pipeline publishes a T-24 event with a durable idempotency key and does not duplicate the next empty tick', async () => {
        onQuery('event pipeline t24 row', queryIncludes('booking_pipeline bp', "bp.stage = 't24_sent'"), () => rows([
            { id: 301, label: 'Tomorrow party', time: '13:00', program_name: 'Quest', room: 'A', customer_phone: '+380000000002', telegram_chat_id: '123456789' }
        ]));
        onQuery('event pipeline t24 insert', queryIncludes('INSERT INTO booking_pipeline', 't24_sent'), () => rows([], 1));
        onQuery('event pipeline day of empty', queryIncludes('booking_pipeline bp', "bp.stage = 'day_of_prep'"), () => rows([]));
        onQuery('event pipeline completed empty', queryIncludes('booking_pipeline bp', "bp.stage = 'completed'"), () => rows([]));
        onQuery('event pipeline t24 empty second tick', queryIncludes('booking_pipeline bp', "bp.stage = 't24_sent'"), () => rows([]));
        onQuery('event pipeline day of empty second tick', queryIncludes('booking_pipeline bp', "bp.stage = 'day_of_prep'"), () => rows([]));
        onQuery('event pipeline completed empty second tick', queryIncludes('booking_pipeline bp', "bp.stage = 'completed'"), () => rows([]));
        const scheduler = loadScheduler();

        await scheduler.checkEventPipeline();
        await scheduler.checkEventPipeline();

        assert.equal(state.publishedEvents.length, 1);
        assert.equal(state.publishedEvents[0].eventName, 'booking.t24');
        assert.match(state.publishedEvents[0].idempotencyKey, /^t24_301_/);
        assert.equal(state.queries.filter(query => query.text.includes('INSERT INTO booking_pipeline')).length, 1);
    });

    it('every scheduler booking selector excludes entities registered to an active trusted QA run', () => {
        const source = fs.readFileSync(path.join(__dirname, '..', 'services', 'scheduler.js'), 'utf8');
        const bookingQuerySegments = source.split('FROM bookings b').slice(1);

        assert.ok(bookingQuerySegments.length > 0, 'expected scheduler booking selectors');
        for (const segment of bookingQuerySegments) {
            const closingTemplateLiteral = segment.indexOf('`');
            assert.notEqual(closingTemplateLiteral, -1, 'booking selector must remain in a template literal');
            const selector = segment.slice(0, closingTemplateLiteral);
            assert.match(selector, /\$\{TRUSTED_QA_BOOKING_EXCLUSION\}/);
        }
    });

    it('recurring announcement delivery failure is persisted as failed, not success', async () => {
        onQuery('recurring announcement row', queryIncludes('FROM announcements', "schedule_type = 'recurring'"), () => rows([
            { id: 55, repeat_cron: '* * * * *', last_played_at: null }
        ]));
        onQuery('announcement failed update', queryIncludes('UPDATE announcements SET played_count=played_count+1'), (text, params) => {
            assert.equal(params[0], 'failed');
            return rows([], 1);
        });
        onQuery('announcement log insert', queryIncludes('INSERT INTO music_log'), () => rows([], 1));
        const scheduler = loadScheduler();

        await scheduler.checkRecurringAnnouncements();

        assert.equal(state.deliveredAnnouncements.length, 1);
        assert.equal(state.queries.some(query => query.params[0] === 'success'), false);
    });

    it('cleaning scheduler delegates to the booking action writer and skips an empty follow-up tick', async () => {
        onQuery('cleaning row', queryIncludes('FROM bookings b', 'FROM cleaning_tasks', "'cleaning'"), () => rows([
            { id: 409, room: 'Room B', time: '10:00', duration: 90, program_name: 'Quest', label: 'Quest' }
        ]));
        onQuery('cleaning empty second tick', queryIncludes('FROM bookings b', 'FROM cleaning_tasks', "'cleaning'"), () => rows([]));
        const scheduler = loadScheduler();

        await scheduler.checkCleaningTasks();
        await scheduler.checkCleaningTasks();

        assert.equal(state.createdTasks.length, 1);
        assert.equal(state.createdTasks[0].source_id, 409);
        assert.equal(state.queries.some(query => query.text.includes('INSERT INTO cleaning_tasks')), false);
    });
});

describe('auth scheduler cleanup behavior', () => {
    beforeEach(() => resetState());
    afterEach(() => clearModules());

    it('cleanupRefreshTokens deletes only expired or long-revoked refresh tokens', async () => {
        onQuery('refresh token cleanup', queryIncludes('DELETE FROM refresh_tokens', "revoked_at < NOW() - INTERVAL '7 days'", "expires_at < NOW() - INTERVAL '7 days'"), () => rows([{ id: 1 }, { id: 2 }], 2));
        clearModules();
        installMock('../db', { pool: createFakePool() });
        const { cleanupRefreshTokens } = require('../middleware/auth');

        const removed = await cleanupRefreshTokens();

        assert.equal(removed, 2);
        assert.equal(state.queries.length, 1);
    });
});

describe('agent activity scheduler wrapper behavior', () => {
    afterEach(() => {
        try { delete require.cache[require.resolve('../services/agentTracker')]; } catch {}
    });

    function loadAgentTracker() {
        try { delete require.cache[require.resolve('../services/agentTracker')]; } catch {}
        return require('../services/agentTracker');
    }

    function snapshotCommit(hash, author, message, date, diffStat = '') {
        return `\x1e${hash}\x1f${author}\x1f${message}\x1f${date}\n${diffStat}\n`;
    }

    function createTrackerLogger() {
        const entries = { info: [], warn: [], error: [] };
        return {
            entries,
            logger: {
                info: (...args) => entries.info.push(args),
                warn: (...args) => entries.warn.push(args),
                error: (...args) => entries.error.push(args)
            }
        };
    }

    it('syncAgentActivities scans the default 24 hour window and reports empty or successful syncs', async () => {
        const tracker = loadAgentTracker();
        const windows = [];

        const empty = await tracker.syncAgentActivities({
            parseGitLog: async hours => {
                windows.push(hours);
                return 0;
            }
        });
        const success = await tracker.syncAgentActivities({
            parseGitLog: async hours => {
                windows.push(hours);
                return 3;
            }
        });

        assert.deepEqual(empty, { synced: true, added: 0 });
        assert.deepEqual(success, { synced: true, added: 3 });
        assert.deepEqual(windows, [24, 24]);
    });

    it('syncAgentActivities keeps repeated windows explicit without changing parser semantics', async () => {
        const tracker = loadAgentTracker();
        const windows = [];

        await tracker.syncAgentActivities({
            sinceHours: 6,
            parseGitLog: async hours => {
                windows.push(hours);
                return 1;
            }
        });
        await tracker.syncAgentActivities({
            sinceHours: 6,
            parseGitLog: async hours => {
                windows.push(hours);
                return 0;
            }
        });

        assert.deepEqual(windows, [6, 6]);
    });

    it('syncAgentActivities skips same-process overlap and releases the guard in finally after success', async () => {
        const tracker = loadAgentTracker();
        let release;
        const first = tracker.syncAgentActivities({
            parseGitLog: async () => {
                await new Promise(resolve => { release = resolve; });
                return 1;
            }
        });

        const overlap = await tracker.syncAgentActivities({
            parseGitLog: async () => {
                throw new Error('overlap parser must not run');
            }
        });
        release();
        const completed = await first;
        const afterFinally = await tracker.syncAgentActivities({
            parseGitLog: async () => 2
        });

        assert.deepEqual(overlap, { skipped: true, reason: 'already_running' });
        assert.deepEqual(completed, { synced: true, added: 1 });
        assert.deepEqual(afterFinally, { synced: true, added: 2 });
    });

    it('syncAgentActivities propagates parser or DB failures to the scheduler guard and releases the guard in finally', async () => {
        const tracker = loadAgentTracker();
        const logs = [];
        await assert.rejects(() => tracker.syncAgentActivities({
            logger: { error: (...args) => logs.push(args) },
            parseGitLog: async () => {
                throw new Error('planned parser db failure');
            }
        }), /planned parser db failure/);
        const recovered = await tracker.syncAgentActivities({
            parseGitLog: async () => 1
        });

        assert.deepEqual(recovered, { synced: true, added: 1 });
        assert.equal(logs.length, 1);
        assert.match(String(logs[0][0]), /syncAgentActivities failed/);
    });

    it('runs one bounded async git log process without a shell or event-loop blocking', async () => {
        const { __agentTrackerTest: { runGitLog } } = loadAgentTracker();
        let invocation;
        let completeGitLog;
        let invocations = 0;
        let settled = false;
        const resultPromise = runGitLog('2026-09-10T00:00:00.000Z', {
            cwd: process.cwd(),
            execFileImpl: (command, args, options, callback) => {
                invocations++;
                invocation = { command, args, options };
                completeGitLog = callback;
            }
        });
        resultPromise.then(() => { settled = true; }, () => { settled = true; });

        // Advance the event loop while the process is explicitly still pending.
        // A fixed timer can finish first under load, regardless of async correctness.
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(settled, false);
        assert.equal(invocations, 1);
        assert.equal(typeof completeGitLog, 'function');
        completeGitLog(null, 'snapshot', '');

        const result = await resultPromise;

        assert.equal(result, 'snapshot');
        assert.equal(invocation.command, 'git');
        assert.ok(invocation.args.includes('--shortstat'));
        assert.ok(invocation.args.includes('--no-merges'));
        assert.equal(invocation.options.timeout, 10_000);
        assert.equal(invocation.options.maxBuffer, 2 * 1024 * 1024);
        assert.equal(invocation.options.windowsHide, true);
        assert.equal(invocation.options.shell, undefined);
    });

    it('returns a safe no-git result without logging stderr content', async () => {
        const { parseGitLog } = loadAgentTracker();
        const sensitiveStderr = 'secret local diff content';
        const error = new Error(sensitiveStderr);
        error.code = 128;
        const { logger, entries } = createTrackerLogger();
        const db = { query: async () => { throw new Error('DB must not be queried'); } };

        const added = await parseGitLog(24, {
            db,
            logger,
            execFileImpl: (command, args, options, callback) => callback(error, '', sensitiveStderr)
        });

        assert.equal(added, 0);
        assert.equal(entries.warn.length, 1);
        assert.equal(JSON.stringify(entries).includes(sensitiveStderr), false);
        assert.deepEqual(entries.warn[0][1], { code: 128, timedOut: false });
    });

    it('parses few commits with one idempotency lookup and preserves shortstat', async () => {
        const { parseGitLog } = loadAgentTracker();
        const snapshot = [
            snapshotCommit('a'.repeat(40), 'Alice', 'feat: async tracker', '2026-09-11 10:00:00 +0300', '2 files changed, 8 insertions(+), 1 deletion(-)'),
            snapshotCommit('b'.repeat(40), 'Bob', 'fix: existing commit', '2026-09-11 09:00:00 +0300', '1 file changed, 1 insertion(+)')
        ].join('');
        const queries = [];
        const db = {
            async query(sql, params) {
                queries.push({ sql: String(sql), params });
                if (/SELECT details->>'commit_hash'/i.test(sql)) return rows([{ commit_hash: 'b'.repeat(40) }]);
                if (/INSERT INTO agent_activities/i.test(sql)) return rows([{ id: 17 }]);
                throw new Error(`Unexpected query: ${sql}`);
            }
        };

        const added = await parseGitLog(24, {
            db,
            logger: createTrackerLogger().logger,
            runGitLog: async () => snapshot
        });

        assert.equal(added, 1);
        assert.equal(queries.length, 2);
        assert.equal(queries[0].params[0].length, 2);
        assert.equal(queries[1].params[1], 'feature');
        const details = JSON.parse(queries[1].params[3]);
        assert.equal(details.commit_hash, 'a'.repeat(40));
        assert.equal(details.diff_stat, '2 files changed, 8 insertions(+), 1 deletion(-)');
    });

    it('handles a 500-commit snapshot with one lookup query', async () => {
        const { parseGitLog, __agentTrackerTest: { parseGitLogSnapshot } } = loadAgentTracker();
        const snapshot = Array.from({ length: 500 }, (_, index) => snapshotCommit(
            index.toString(16).padStart(40, '0'),
            'Load Test Author',
            `chore: commit ${index}`,
            '2026-09-11 08:00:00 +0300',
            '1 file changed, 1 insertion(+)'
        )).join('');
        let lookupCount = 0;
        const db = {
            async query(sql, params) {
                assert.match(String(sql), /SELECT details->>'commit_hash'/i);
                lookupCount += 1;
                return rows(params[0].map(commit_hash => ({ commit_hash })));
            }
        };

        const added = await parseGitLog(24, {
            db,
            logger: createTrackerLogger().logger,
            runGitLog: async () => snapshot
        });

        assert.equal(added, 0);
        assert.equal(lookupCount, 1);
        assert.equal(parseGitLogSnapshot(snapshot).length, 500);
    });

    it('contains no synchronous git subprocess path', () => {
        const source = fs.readFileSync(path.join(__dirname, '..', 'services', 'agentTracker.js'), 'utf8');
        assert.doesNotMatch(source, /execSync|spawnSync|execFileSync/);
        assert.doesNotMatch(source, /git diff --shortstat/);
    });
});
