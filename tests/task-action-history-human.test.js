'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { TASK_ACTION_TYPES, listTaskActionHistory } = require('../services/taskActionHistory');
const { saveCreationCoAssignees } = require('../services/taskCreationCoAssignees');

const ROOT = path.resolve(__dirname, '..');

function loadActionHistoryView() {
    const source = fs.readFileSync(path.join(ROOT, 'js', 'ui.js'), 'utf8');
    const start = source.indexOf('if (!window.ActionHistoryView)');
    const end = source.indexOf('// MODAL LAYER GUARD');
    assert.ok(start >= 0 && end > start, 'shared ActionHistoryView block must exist');
    const sandbox = { window: null, console };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(source.slice(start, end), sandbox);
    return sandbox.ActionHistoryView;
}

function penaltyEvent(overrides = {}) {
    return {
        actionType: 'task_rescheduled',
        actor: { userId: 7, name: 'Hermes worker' },
        sourceSurface: 'profile_my_cabinet_overdue_to_today_button',
        oldValue: { deadline: '2026-07-28T20:59:59.999Z', priority: 'normal' },
        newValue: { deadline: '2026-07-29T20:59:59.999Z', priority: 'high' },
        meta: {
            countsAsPostponement: true,
            mutationKind: 'reschedule',
            postponementCountAfter: 3,
            actorType: 'bot',
            oldDue: { value: '2026-07-28' },
            newDue: { value: '2026-07-29' },
            priorityBefore: 'normal',
            priorityAfter: 'high',
            priorityEscalated: true,
            internalRoute: 'routes/tasks.reschedule'
        },
        createdAt: '2026-07-29T09:30:00.000Z',
        ...overrides
    };
}

test('penalty task reschedule renders human title, count, actor and surface', () => {
    const view = loadActionHistoryView();
    const normalized = view.normalizeEvent(penaltyEvent(), { kind: 'task' });
    assert.equal(normalized.title, 'Перенесено після прострочення');
    assert.equal(normalized.actor, 'Hermes');
    assert.equal(normalized.surface, 'Мій день');
    assert.match(normalized.details, /Перенесення №3/);
    assert.match(normalized.details, /28\.07\.2026 → 29\.07\.2026/);
    assert.match(normalized.details, /Пріоритет: Звичайний → Високий/);
    assert.equal(normalized.tone, 'danger');

    const html = view.renderRow(penaltyEvent(), { kind: 'task' });
    assert.match(html, /Перенесено після прострочення/);
    assert.match(html, /Hermes · Мій день/);
    assert.doesNotMatch(html, /profile_my_cabinet|countsAsPostponement|mutationKind|internalRoute|routes\/tasks/);
});

test('ordinary, snooze and technical reschedules remain ordinary history events', () => {
    const view = loadActionHistoryView();
    const ordinary = view.normalizeEvent(penaltyEvent({ meta: { countsAsPostponement: false } }), { kind: 'task' });
    const snooze = view.normalizeEvent(penaltyEvent({ meta: { countsAsPostponement: true, mutationKind: 'snooze' } }), { kind: 'task' });
    const correction = view.normalizeEvent(penaltyEvent({ meta: { countsAsPostponement: true, mutationKind: 'technical_correction' } }), { kind: 'task' });
    assert.equal(ordinary.title, 'Дедлайн перенесено');
    assert.equal(snooze.title, 'Дедлайн перенесено');
    assert.equal(correction.title, 'Дедлайн перенесено');
    assert.doesNotMatch(ordinary.details, /Перенесення №/);
});

test('penalty task history normalizes system actor and known surfaces without raw fallback', () => {
    const view = loadActionHistoryView();
    const system = view.normalizeEvent(penaltyEvent({
        actor: { name: 'system' },
        sourceSurface: 'task_watchdog_auto_reschedule',
        meta: { countsAsPostponement: true, mutationKind: 'reschedule', postponementCountAfter: 4, actorType: 'system' }
    }), { kind: 'task' });
    assert.equal(system.actor, 'Система');
    assert.equal(system.surface, 'Система');

    const unknown = view.renderRow(penaltyEvent({ sourceSurface: 'internal_private_route' }), { kind: 'task' });
    assert.doesNotMatch(unknown, /internal_private_route/);
});

test('creating a task with co-assignees records and renders their names', async () => {
    const rows = [];
    const actor = { id: 7, name: 'Сергій' };
    const task = { id: 1 };
    const client = {
        async query(sql, params) {
            if (sql.includes('INSERT INTO task_co_assignees')) {
                assert.deepEqual(params, [task.id, [42, 43], actor.id]);
                return { rows: [] };
            }
            if (sql.includes('FROM users')) {
                assert.deepEqual(params, [[42, 43]]);
                return { rows: [{ id: 42, name: 'Женя' }, { id: 43, name: '', username: 'user-name' }] };
            }
            if (sql.includes('INSERT INTO task_action_history')) {
                const [task_id, action_type, actor_user_id, actor_name_snapshot, source_surface, oldValue, newValue, , summary] = params;
                const row = { task_id, action_type, actor_user_id, actor_name_snapshot, source_surface,
                    old_value_json: JSON.parse(oldValue), new_value_json: JSON.parse(newValue), summary };
                rows.push(row);
                return { rows: [row] };
            }
            assert.match(sql, /FROM task_action_history/);
            return { rows };
        }
    };
    await saveCreationCoAssignees(client, task, [42, 43], actor, 'task_page');
    assert.deepEqual(rows[0].new_value_json, { userIds: [42, 43], namesByUserId: { 42: 'Женя', 43: 'user-name' } });

    const [event] = await listTaskActionHistory(task.id, { pool: client });
    const html = loadActionHistoryView().renderRow(event, { kind: 'task' });
    assert.match(html, /Співвиконавців оновлено/);
    assert.match(html, /Додано: Женя, user-name/);
    assert.match(html, /Сергій/);
    assert.doesNotMatch(html, /task.co.assignees.updated/i);
});

test('older participant changes resolve names in one query and preserve saved names', async () => {
    let lookupCount = 0;
    const client = {
        async query(sql, params) {
            if (sql.includes('FROM users')) {
                lookupCount++;
                assert.deepEqual(params, [[42, 44, 43, 45]]);
                return { rows: [{ id: 42, name: 'Женя' }, { id: 43, username: '<staff>' }, { id: 45, name: 'Олена' }] };
            }
            return { rows: [
                { action_type: TASK_ACTION_TYPES.CO_ASSIGNEES_UPDATED,
                    old_value_json: { userIds: [42, 44] }, new_value_json: { userIds: [43, 44] } },
                { action_type: TASK_ACTION_TYPES.CO_ASSIGNEES_UPDATED,
                    old_value_json: { userIds: [] }, new_value_json: { userIds: [44] } },
                { action_type: TASK_ACTION_TYPES.CO_ASSIGNEES_UPDATED,
                    old_value_json: { userIds: [] }, new_value_json: { userIds: [42], namesByUserId: { 42: 'Євген' } } },
                { action_type: TASK_ACTION_TYPES.OBSERVERS_UPDATED,
                    old_value_json: { observerUserIds: [42] }, new_value_json: { observerUserIds: [45] } }
            ] };
        }
    };
    const events = await listTaskActionHistory(1, { pool: client });
    assert.equal(lookupCount, 1);
    const view = loadActionHistoryView();
    const html = view.renderList(events, { kind: 'task' });
    assert.match(html, /Додано: &lt;staff&gt; · Вилучено: Женя/);
    assert.match(html, /Додано: Користувач №44/);
    assert.match(html, /Додано: Євген/);
    assert.match(html, /Додано: Олена · Вилучено: Женя/);
    assert.doesNotMatch(html, /<staff>|Вилучено: Користувач №44/);
});

test('task history explains the values that changed in execution and scheduling events', () => {
    const view = loadActionHistoryView();
    const date = '2026-07-29';
    const morning = { scheduledStartAt: `${date}T06:00:00Z`, scheduledEndAt: `${date}T07:00:00Z` };
    const afternoon = { scheduledStartAt: `${date}T11:00:00Z`, scheduledEndAt: `${date}T12:00:00Z` };
    const cases = [
        [TASK_ACTION_TYPES.COMPLETED, { status: 'in_progress' }, { status: 'done' }, /в роботі → виконано/],
        [TASK_ACTION_TYPES.STATUS_CHANGED, { status: 'waiting' }, { status: 'archived' }, /очікує → в архіві/],
        [TASK_ACTION_TYPES.CANCELLED, { status: 'todo' }, { status: 'cancelled' }, /до виконання → скасовано/],
        [TASK_ACTION_TYPES.PRIORITY_CHANGED, { priority: 'normal' }, { priority: 'high' }, /Звичайний → Високий/],
        [TASK_ACTION_TYPES.OWNER_REASSIGNED, { owner: 'Олег' }, { assignedTo: 'Анна-Марія' }, /Олег → Анна-Марія/],
        [TASK_ACTION_TYPES.RESCHEDULED, { date }, { date: '2026-07-30' }, /^29\.07\.2026 → 30\.07\.2026$/],
        [TASK_ACTION_TYPES.RESCHEDULED, { date, timeWindowStart: '09:00:00', timeWindowEnd: '10:00' },
            { date, timeWindowStart: '11:00', timeWindowEnd: '12:00' }, /^Часове вікно: 09:00–10:00 → 11:00–12:00$/],
        [TASK_ACTION_TYPES.SNOOZED, {}, { snoozedUntil: `${date}T06:30:00Z` }, /До 29\.07\.2026.*09:30/],
        [TASK_ACTION_TYPES.URGENT_COMMITMENT_SET, {}, { commitmentAt: `${date}T07:30:00Z` }, /До 29\.07\.2026.*10:30/],
        [TASK_ACTION_TYPES.SCHEDULED, {}, morning, /без часу → .*09:00.*10:00/],
        [TASK_ACTION_TYPES.SCHEDULE_MOVED, morning, afternoon, /09:00.*10:00.*→.*14:00.*15:00/],
        [TASK_ACTION_TYPES.SCHEDULE_MANUAL_OVERRIDE, morning, afternoon, /09:00.*→.*14:00/],
        [TASK_ACTION_TYPES.SCHEDULE_PROPOSAL_CREATED, {}, { date, scheduleSlot: 'afternoon' }, /29\.07\.2026, після обіду/],
        [TASK_ACTION_TYPES.SLOT_MISSED, morning, {}, /09:00.*10:00/],
        [TASK_ACTION_TYPES.DISCIPLINE_PENALTY_APPLIED, { disciplineDelta: 0 }, { disciplineDelta: -1 }, /0 → -1/],
        [TASK_ACTION_TYPES.SUBTASK_COMPLETED, {}, { title: 'Зібрати реквізит' }, /Зібрати реквізит/],
        [TASK_ACTION_TYPES.AI_DRAFT_BUNDLE_COMMITTED, {}, { taskCount: 3 }, /Створено задач: 3/]
    ];
    for (const [actionType, oldValue, newValue, expected] of cases) {
        const row = view.normalizeEvent({ actionType, oldValue, newValue }, { kind: 'task' });
        assert.match(row.details, expected, actionType);
    }
    const [, oldValue, newValue] = cases.find(item => item[1].timeWindowStart);
    const event = { actionType: TASK_ACTION_TYPES.RESCHEDULED, oldValue, newValue };
    assert.equal(view.normalizeEvent(event, { kind: 'task' }).title, 'Часове вікно змінено');
    assert.equal(view.normalizeEvent({ ...event, meta: { undoOfEventId: 1 } }, { kind: 'task' }).title, 'Перенесення скасовано');
});

test('task history renders comment text safely and localizes automated actors', () => {
    const view = loadActionHistoryView();
    const html = view.renderRow({
        actionType: TASK_ACTION_TYPES.COMMENTED,
        sourceSurface: 'hermes',
        newValue: { comment: { text: '<перевірити> реквізит' } }
    }, { kind: 'task' });
    assert.match(html, /Додано коментар/);
    assert.match(html, /&lt;перевірити&gt; реквізит/);

    const row = view.normalizeEvent({
        actionType: TASK_ACTION_TYPES.SLOT_MISSED,
        actor: { name: 'Scheduler' },
        sourceSurface: 'services.scheduler'
    }, { kind: 'task' });
    assert.equal(row.actor, 'Система');
    assert.equal(row.surface, 'Система');
    assert.equal(row.details, '');
});

test('task history shows title and description before and after, including cleared descriptions', () => {
    const event = {
        actionType: TASK_ACTION_TYPES.CONTENT_UPDATED,
        oldValue: { title: '<Стара назва>', description: 'Перший рядок\nДругий рядок' },
        newValue: { title: 'Нова назва', description: null }
    };
    const view = loadActionHistoryView();
    const html = view.renderRow(event, { kind: 'task' });
    assert.match(html, /Назва\nБуло — &lt;Стара назва&gt;\nСтало — Нова назва/);
    assert.match(html, /Опис\nБуло — Перший рядок\nДругий рядок\nСтало — Порожньо/);
    assert.match(html, /action-history-row-detail--multiline/);
    const onlyTitle = view.normalizeEvent({ ...event, oldValue: { title: 'А' }, newValue: { title: 'Б' } }, { kind: 'task' });
    assert.doesNotMatch(onlyTitle.details, /Опис/);
});

test('all bulk actions have Ukrainian titles, a bulk marker and changed values', () => {
    const view = loadActionHistoryView();
    const cases = [
        ['task_status_changed', { status: 'todo' }, { status: 'archived' }, 'Задачу архівовано', 'до виконання → в архіві'],
        ['task_status_changed', { status: 'archived' }, { status: 'todo' }, 'Задачу відновлено з архіву', 'в архіві → до виконання'],
        ['task_completed', { status: 'in_progress' }, { status: 'done' }, 'Задачу виконано', 'в роботі → виконано'],
        ['task_owner_reassigned', { assignedTo: 'Віра' }, { assignedTo: 'Іван' }, 'Відповідального змінено', 'Віра → Іван'],
        ['task_priority_changed', { priority: 'normal' }, { priority: 'urgent' }, 'Пріоритет задачі змінено', 'Звичайний → Терміново']
    ];
    for (const [actionType, oldValue, newValue, title, details] of cases) {
        const row = view.normalizeEvent({ actionType, oldValue, newValue, meta: { bulk: true } }, { kind: 'task' });
        assert.equal(row.title, title);
        assert.equal(row.details, details);
        assert.equal(row.summary, 'Масова дія');
    }
    const [actionType, oldValue, newValue] = cases[0];
    const single = view.normalizeEvent({ actionType, oldValue, newValue, meta: { bulk: false } }, { kind: 'task' });
    assert.equal(single.title, 'Задачу архівовано');
    assert.equal(single.summary, '');
});

test('all supported task actions use Ukrainian labels and never display raw audit summaries', () => {
    const view = loadActionHistoryView();
    for (const actionType of [...Object.values(TASK_ACTION_TYPES), 'task_unknown']) {
        const event = { actionType, summary: 'Internal audit summary', actor: { name: 'system' } };
        const row = view.normalizeEvent(event, { kind: 'task' });
        assert.match(row.title, /[А-Яа-яІіЇїЄєҐґ]/);
        assert.equal(row.title === 'Дія задачі', actionType === 'task_unknown', actionType);
        assert.equal(row.actor, 'Система');
        assert.doesNotMatch(view.renderRow(event, { kind: 'task' }), /Internal audit summary|task_/);
    }
});
