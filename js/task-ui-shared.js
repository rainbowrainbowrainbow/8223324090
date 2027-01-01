/**
 * Shared task UI helpers for Tasks and Profile / My Day surfaces.
 * Keeps priority/status normalization and mutation failure shape in one place.
 */
(function taskUiSharedBootstrap(global) {
    'use strict';

    const TASK_PRIORITY_OPTIONS = Object.freeze([
        { value: 'urgent', label: 'Терміново', hint: 'Піднімає задачу вгору і створює нагадування без руху' },
        { value: 'high', label: 'Високий', hint: 'Вище звичайних задач' },
        { value: 'normal', label: 'Звичайний', hint: 'Стандартний пріоритет' },
        { value: 'low', label: 'Низький', hint: 'Можна виконати пізніше' }
    ]);
    const TASK_PRIORITY_VALUES = Object.freeze(TASK_PRIORITY_OPTIONS.map(item => item.value));
    const TASK_PRIORITY_RANK = Object.freeze({ urgent: 0, high: 1, normal: 2, low: 3 });
    const PRIORITY_ICONS = Object.freeze({ urgent: '🔥', high: '', normal: '', low: '' });

    const STATUS_LABELS = Object.freeze({
        todo: 'До виконання',
        in_progress: 'В роботі',
        done: 'Готово',
        waiting: 'Чекаю',
        scheduled: 'Заплановано',
        archived: 'Архів',
        cancelled: 'Скасовано'
    });
    const TASK_STATUS_VALUES = Object.freeze(Object.keys(STATUS_LABELS));

    function normalizeTaskPriority(priority = 'normal') {
        const value = String(priority || 'normal').trim().toLowerCase();
        if (value === 'critical') return 'urgent';
        if (value === 'medium') return 'normal';
        return TASK_PRIORITY_VALUES.includes(value) ? value : 'normal';
    }

    function taskPriorityLabel(priority = '') {
        const normalized = normalizeTaskPriority(priority);
        return TASK_PRIORITY_OPTIONS.find(item => item.value === normalized)?.label || 'Звичайний';
    }

    function taskPriorityRank(taskOrPriority = 'normal') {
        const priority = typeof taskOrPriority === 'object' && taskOrPriority
            ? taskOrPriority.priority || taskOrPriority.taskPriority || taskOrPriority.priority_level
            : taskOrPriority;
        const normalized = normalizeTaskPriority(priority);
        return TASK_PRIORITY_RANK[normalized] ?? TASK_PRIORITY_RANK.normal;
    }

    function normalizeTaskStatus(status = 'todo') {
        const value = String(status || 'todo').trim().toLowerCase();
        if (value === 'progress') return 'in_progress';
        if (value === 'complete' || value === 'completed') return 'done';
        return TASK_STATUS_VALUES.includes(value) ? value : 'todo';
    }

    function taskStatusLabel(status = 'todo') {
        return STATUS_LABELS[normalizeTaskStatus(status)] || STATUS_LABELS.todo;
    }

    function taskMutationFailure(payload = {}, response = null, fallback = 'Не вдалося оновити задачу') {
        const safePayload = payload instanceof Error
            ? { error: payload.message, offline: true, details: payload.message ? { message: payload.message } : null }
            : (payload || {});
        const formatted = global.CrmApiErrors?.format?.(safePayload, fallback);
        return {
            ...safePayload,
            success: false,
            error: formatted || safePayload.error || safePayload.message || fallback,
            offline: Boolean(safePayload.offline),
            status: response?.status || safePayload.status || null,
            requestId: safePayload.requestId || safePayload.request_id || null
        };
    }

    function taskOfflineFailure(error, fallback = 'Немає звʼязку з сервером. Перевірте інтернет і спробуйте ще раз.') {
        return {
            success: false,
            error: fallback,
            offline: true,
            status: null,
            requestId: null,
            details: error?.message ? { message: error.message } : null
        };
    }

    function normalizeTaskMutationResult(result, fallback = 'Не вдалося оновити задачу') {
        if (result?.success) return result;
        if (result && result.success === false) return taskMutationFailure(result, null, fallback);
        return taskOfflineFailure(null, fallback);
    }

    const PRIVATE_HANDOFF_CONFIRM_CODE = 'TASK_PRIVATE_HANDOFF_CONFIRM_REQUIRED';

    function privateTaskHandoffFromResult(result = {}) {
        const handoff = result?.meta?.privateHandoff;
        if (result?.code !== PRIVATE_HANDOFF_CONFIRM_CODE
            || handoff?.confirmationRequired !== true
            || handoff?.actorWillLoseAccess !== true) {
            return null;
        }
        return handoff;
    }

    function privateTaskHandoffMessage(handoff = {}) {
        const nextOwner = String(handoff.nextOwner?.label || handoff.nextOwner?.name || handoff.nextOwner?.username || '')
            .trim() || '\u043d\u043e\u0432\u043e\u043c\u0443 \u0432\u0438\u043a\u043e\u043d\u0430\u0432\u0446\u044e';
        const privacyLabel = handoff.visibility === 'me_only'
            ? '\u043e\u0441\u043e\u0431\u0438\u0441\u0442\u0430'
            : '\u043f\u0440\u0438\u0432\u0430\u0442\u043d\u0430';
        return `\u0426\u044f ${privacyLabel} \u0437\u0430\u0434\u0430\u0447\u0430 \u0431\u0443\u0434\u0435 \u043f\u0435\u0440\u0435\u0434\u0430\u043d\u0430 ${nextOwner}. \u041f\u0456\u0441\u043b\u044f \u043f\u0456\u0434\u0442\u0432\u0435\u0440\u0434\u0436\u0435\u043d\u043d\u044f \u0432\u0438 \u0432\u0442\u0440\u0430\u0442\u0438\u0442\u0435 \u0434\u043e \u043d\u0435\u0457 \u0434\u043e\u0441\u0442\u0443\u043f.`;
    }

    async function executePrivateTaskHandoff(request, options = {}) {
        if (typeof request !== 'function') {
            return { success: false, error: 'Private handoff request is unavailable.' };
        }
        const firstResult = await request(false);
        const handoff = privateTaskHandoffFromResult(firstResult);
        if (!handoff) return firstResult;

        const confirm = options.confirm || global.confirmModal;
        if (typeof confirm !== 'function') {
            return { ...firstResult, confirmationUnavailable: true };
        }
        const confirmed = await confirm(privateTaskHandoffMessage(handoff), {
            type: 'warning',
            icon: '\ud83d\udd12',
            okText: '\u041f\u0435\u0440\u0435\u0434\u0430\u0442\u0438 \u0456 \u0432\u0442\u0440\u0430\u0442\u0438\u0442\u0438 \u0434\u043e\u0441\u0442\u0443\u043f',
            cancelText: '\u0421\u043a\u0430\u0441\u0443\u0432\u0430\u0442\u0438'
        });
        if (!confirmed) return { ...firstResult, cancelled: true };
        return request(true);
    }

    function applyPriorityClasses(element, priority = 'normal', options = {}) {
        if (!element) return normalizeTaskPriority(priority);
        const normalized = normalizeTaskPriority(priority);
        const priorityClassPrefix = options.priorityClassPrefix || '';
        const selectClassPrefix = options.selectClassPrefix || '';
        if (priorityClassPrefix) {
            TASK_PRIORITY_VALUES.forEach(value => element.classList.remove(`${priorityClassPrefix}${value}`));
            element.classList.add(`${priorityClassPrefix}${normalized}`);
        }
        if (selectClassPrefix) {
            TASK_PRIORITY_VALUES.forEach(value => element.classList.remove(`${selectClassPrefix}${value}`));
            element.classList.add(`${selectClassPrefix}${normalized}`);
        }
        if (options.dataAttribute) {
            element.dataset[options.dataAttribute] = normalized;
        }
        if ('value' in element) {
            element.value = normalized;
        }
        return normalized;
    }

    const TASK_WORKFLOW_VALUES = Object.freeze(['inbox', 'todo', 'in_progress', 'waiting', 'scheduled', 'done', 'archived']);

    function taskText(value) {
        if (value === undefined || value === null) return '';
        if (typeof value === 'object') return String(value.label || value.name || value.username || value.title || '').trim();
        return String(value).trim();
    }

    function taskToken(value, fallback = '') {
        const token = taskText(value).toLowerCase();
        return token || fallback;
    }

    function taskBanquetDepositRef(task = {}) {
        let meta = task.controlMeta || task.control_meta || {};
        if (typeof meta === 'string') {
            try { meta = JSON.parse(meta) || {}; } catch { meta = {}; }
        }
        const source = String(task.source_type || task.sourceType || '').toLowerCase() === 'banquet_deposit';
        const entity = String(task.source_entity_type || task.sourceEntityType || '').toLowerCase() === 'banquet_deposit';
        const candidates = [meta.depositId, meta.deposit_id];
        if (!source && !entity && candidates.every(value => value == null)) return null;
        if (source) candidates.push(task.source_id, task.sourceId);
        if (entity) candidates.push(task.source_entity_id, task.sourceEntityId);
        const id = candidates.map(value => String(value ?? '').trim())
            .filter(value => /^[1-9]\d*$/.test(value)).map(Number).find(Number.isSafeInteger);
        return { id: id ?? null };
    }

    function taskOwnerUserId(task = {}) {
        const value = Number(task.ownerUserId ?? task.owner_user_id ?? 0);
        return Number.isInteger(value) && value > 0 ? value : null;
    }

    function taskOwnerLabel(task = {}) {
        return taskPersonLabel({
            id: taskOwnerUserId(task),
            name: task.ownerName || task.owner_name,
            username: task.ownerUsername || task.owner_username,
            label: task.ownerLabel || task.owner_label || task.assignedTo || task.assigned_to || task.owner
        });
    }

    function taskPersonLabel(person = {}) {
        const name = taskText(person.name) || taskText(person.username) || taskText(person.label);
        const id = Number(person.id ?? person.userId ?? 0);
        return name || (Number.isInteger(id) && id > 0 ? `Користувач №${id}` : null);
    }

    function taskParticipantLabels(people, duplicateNames = new Set()) {
        const seen = new Set();
        for (const name of people.values()) {
            if (seen.has(name)) duplicateNames.add(name);
            seen.add(name);
        }
        return new Map([...people].map(([id, name]) => [id, duplicateNames.has(name) ? name + ' · №' + id : name]));
    }

    function taskOwnerState(task = {}) {
        const explicit = taskToken(task.ownerState ?? task.owner_state);
        if (explicit === 'typed' || explicit === 'legacy_unknown_owner' || explicit === 'unassigned') return explicit;
        if (taskOwnerUserId(task)) return 'typed';
        return taskOwnerLabel(task) ? 'legacy_unknown_owner' : 'unassigned';
    }

    function taskMode(task = {}) {
        return global.TaskModePolicy.effectiveTaskMode(task);
    }

    function taskKind(task = {}) {
        return taskToken(task.taskKind ?? task.task_kind ?? task.kind, 'action');
    }

    function taskVisibility(task = {}) {
        return taskToken(task.visibility, taskMode(task) === 'private' ? 'private' : 'team');
    }

    function taskStatus(task = {}) {
        return normalizeTaskStatus(task.status ?? task.taskStatus ?? task.task_status ?? 'todo');
    }

    function taskWorkflow(task = {}) {
        const explicit = taskToken(task.workflowState ?? task.workflow_state ?? task.workflow);
        if (TASK_WORKFLOW_VALUES.includes(explicit)) return explicit;
        const status = taskStatus(task);
        if (status === 'done') return 'done';
        if (status === 'archived') return 'archived';
        if (status === 'in_progress') return 'in_progress';
        return 'todo';
    }

    function taskScheduledStart(task = {}) {
        return task.scheduledStartAt || task.scheduled_start_at || task.schedule?.scheduledStartAt || task.schedule?.startAt || null;
    }

    function taskScheduledEnd(task = {}) {
        return task.scheduledEndAt || task.scheduled_end_at || task.schedule?.scheduledEndAt || task.schedule?.endAt || null;
    }

    function taskSnoozedUntil(task = {}) {
        return task.snoozedUntil || task.snoozed_until || null;
    }

    function taskDateLabel(task = {}) {
        const scheduled = Boolean(taskScheduledStart(task) || task.date);
        if (taskSnoozedUntil(task) || scheduled === Boolean(task.deadline)) return 'Дата';
        return scheduled ? 'На дату' : 'До дати';
    }

    function isAiTask(task = {}) {
        const source = task.sourceType || task.source_type;
        return source === 'ai_draft' || source === 'ai_draft_bundle' || global.TaskAiDraft?.isAiTask?.(task) === true;
    }

    function taskDueValue(task = {}) {
        return taskScheduledStart(task)
            || taskSnoozedUntil(task)
            || task.date
            || task.deadline
            || task.remindAt
            || task.remind_at
            || null;
    }

    function taskDateKey(value) {
        const text = taskText(value);
        const plainDate = text.slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(plainDate)) return '';
        if (!/[zZ]|[+-]\d{2}:?\d{2}$/.test(text.slice(10))) return plainDate;
        const parsed = new Date(text);
        return Number.isNaN(parsed.getTime()) ? '' : new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit'
        }).format(parsed);
    }

    function daysBetweenTaskDates(from, to) {
        if (!from || !to) return 0;
        return Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
    }

    function taskExplicitTime(task = {}) {
        const deadline = task.deadline;
        const start = taskScheduledStart(task);
        const value = deadline || (taskScheduleSlot(task) === 'manual' ? start : null);
        if (!value || !/[T ]\d{2}:\d{2}/.test(value)) return '';
        if (!/[zZ]|[+-]\d{2}:?\d{2}$/.test(value.slice(10))) return value.slice(11, 16);
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('uk-UA', {
            timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit'
        }).format(date);
    }

    // Kyiv time with an explicit offset: without one the server reads the time as UTC.
    function kyivDateTime(dateText, time) {
        const noonHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', hourCycle: 'h23' })
            .format(new Date(`${dateText}T12:00:00Z`)));
        return `${dateText}T${time}:00+0${noonHour - 12}:00`;
    }

    // Moving a task to another day keeps its own hour and leaves a task without one «на дату».
    // 18:00 is used when the hour is unknown, or when it has already passed on the chosen day.
    function taskReschedulePayload(task, dateText, now = new Date()) {
        const start = task ? taskScheduledStart(task) : null;
        if (task && !task.deadline && !start) return { dateOnly: dateText };
        const own = task && (taskExplicitTime(task) || taskExplicitTime({ deadline: start }));
        const evening = kyivDateTime(dateText, '18:00');
        if (!own) return { deadline: evening };
        const deadline = kyivDateTime(dateText, own);
        const passed = Date.parse(deadline) <= now.getTime() && Date.parse(evening) > now.getTime();
        return { deadline: passed ? evening : deadline };
    }

    function taskActiveUntil(task = {}) {
        const start = taskDateKey(task.date);
        const end = taskDateKey(task.activeUntil ?? task.active_until);
        return start && end >= start ? end : '';
    }

    function taskPeriodLabel(task = {}) {
        const end = taskActiveUntil(task);
        const start = taskDateKey(task.date);
        if (!end) return '';
        const format = date => date.split('-').reverse().join('.');
        return start === end ? format(end) : `${format(start)} – ${format(end)}`;
    }

    function taskDueDate(task = {}, today = taskDateKey(new Date().toISOString())) {
        const end = taskActiveUntil(task);
        return end ? [taskDateKey(task.date), today, end].sort()[1] : taskDateKey(task.workload_date || taskDueValue(task));
    }

    function taskScheduleStatus(task = {}) {
        return taskToken(task.scheduleStatus ?? task.schedule_status ?? task.schedule?.status, taskScheduledStart(task) ? 'scheduled' : 'unscheduled');
    }

    function taskScheduleSlot(task = {}) {
        return taskText(task.scheduleSlot ?? task.schedule_slot ?? task.schedule?.slot) || null;
    }

    function taskIsActive(task = {}) {
        return !['done', 'archived', 'cancelled'].includes(taskStatus(task));
    }

    function taskIsDeferred(task = {}, now = new Date()) {
        const value = taskSnoozedUntil(task);
        const until = value ? new Date(value) : null;
        return Boolean(until && !Number.isNaN(until.getTime()) && until > now);
    }

    function taskIsWaiting(task = {}) {
        return taskWorkflow(task) === 'waiting' || taskKind(task) === 'waiting' || taskStatus(task) === 'waiting' || task.waiting === true;
    }

    function taskIsPrivate(task = {}) {
        return taskVisibility(task) === 'private' || taskMode(task) === 'private';
    }

    function taskContext(task = {}) {
        return {
            source: {
                type: task.sourceType ?? task.source_type ?? null,
                id: task.sourceId ?? task.source_id ?? null,
                module: task.sourceModule ?? task.source_module ?? null,
                surface: task.sourceSurface ?? task.source_surface ?? null
            },
            businessContext: task.businessContext ?? task.business_context ?? null,
            relatedEntity: {
                type: task.relatedEntityType ?? task.related_entity_type ?? task.sourceEntityType ?? task.source_entity_type ?? null,
                id: task.relatedEntityId ?? task.related_entity_id ?? task.sourceEntityId ?? task.source_entity_id ?? null
            },
            dependencies: {
                count: Number(task.dependencyCount ?? task.dependency_count ?? 0),
                openCount: Number(task.openDependencyCount ?? task.open_dependency_count ?? 0)
            },
            report: {
                id: task.reportId ?? task.report_id ?? null
            },
            observers: {
                count: Number(task.observerCount ?? task.observer_count ?? 0),
                userIds: Array.isArray(task.observerUserIds) ? task.observerUserIds : [],
                items: Array.isArray(task.observers) ? task.observers : []
            }
        };
    }

    function normalizeTask(task = {}) {
        const source = task && typeof task === 'object' ? task : {};
        return {
            ...source,
            ownerUserId: taskOwnerUserId(source),
            ownerLabel: taskOwnerLabel(source),
            ownerState: taskOwnerState(source),
            status: taskStatus(source),
            workflowState: taskWorkflow(source),
            taskMode: taskMode(source),
            taskKind: taskKind(source),
            visibility: taskVisibility(source),
            scheduledStartAt: taskScheduledStart(source),
            scheduledEndAt: taskScheduledEnd(source),
            snoozedUntil: taskSnoozedUntil(source),
            dueAt: taskDueValue(source),
            dueDate: taskDueDate(source),
            taskContext: taskContext(source)
        };
    }
    const TASK_MUTATION_CHANNEL = 'eventgenix:task-mutations:v1';
    const TASK_MUTATION_ACTIONS = Object.freeze(['create', 'update', 'complete', 'reschedule', 'reassign', 'archive']);
    const taskMutationOriginId = global.crypto?.randomUUID?.()
        || `task-ui-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let taskMutationChannel = null;

    function normalizeTaskMutationAction(value = 'update') {
        const normalized = String(value || '').trim().toLowerCase().replace(/^task_/, '');
        if (normalized === 'status' || normalized === 'done') return 'complete';
        if (normalized === 'snooze') return 'reschedule';
        return TASK_MUTATION_ACTIONS.includes(normalized) ? normalized : 'update';
    }

    function dispatchTaskMutation(detail = {}) {
        if (typeof global.dispatchEvent !== 'function' || typeof global.CustomEvent !== 'function') return;
        global.dispatchEvent(new global.CustomEvent('crm:tasks-updated', { detail }));
    }

    function getTaskMutationChannel() {
        if (taskMutationChannel || typeof global.BroadcastChannel !== 'function') return taskMutationChannel;
        taskMutationChannel = new global.BroadcastChannel(TASK_MUTATION_CHANNEL);
        taskMutationChannel.onmessage = event => {
            const detail = event?.data || {};
            if (detail.contract !== 'task_mutation_v1' || detail.originId === taskMutationOriginId) return;
            dispatchTaskMutation({ ...detail, crossTab: true });
        };
        return taskMutationChannel;
    }

    function emitTaskMutation(detail = {}) {
        const taskId = Number(detail.taskId ?? detail.task_id);
        const event = {
            ...detail,
            contract: 'task_mutation_v1',
            action: normalizeTaskMutationAction(detail.action),
            taskId: Number.isInteger(taskId) && taskId > 0 ? taskId : null,
            source: String(detail.source || 'task_ui').trim() || 'task_ui',
            originId: taskMutationOriginId,
            eventId: global.crypto?.randomUUID?.() || `task-event-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            emittedAt: new Date().toISOString()
        };
        dispatchTaskMutation(event);
        getTaskMutationChannel()?.postMessage(event);
        return event;
    }

    const TaskMutationSync = Object.freeze({
        channelName: TASK_MUTATION_CHANNEL,
        emit: emitTaskMutation,
        originId: () => taskMutationOriginId,
        normalizeAction: normalizeTaskMutationAction,
        connect: getTaskMutationChannel
    });
    function taskViewerRoleLabel(task = {}) {
        const labels = { executor: 'Виконавець', author: 'Автор', participant: 'Учасник' };
        return [...new Set(task.viewerRoles || task.viewer_roles || [])].map(role => labels[role]).filter(Boolean).join(' · ');
    }

    const isRepairTask = task => task?.category === 'repair' || task?.source_type === 'checklist_repair';
    const REPAIR_ORIGINS = { checklist: 'з чек-листа', chat: 'з чату', manual: 'вручну' };

    // «Кухня · відкрита 3 дн. · з чек-листа»; empty for tasks that are not repairs.
    function repairFacts(task) {
        if (!isRepairTask(task)) return '';
        const source = String(task.source_type || '');
        const origin = task.origin || (source === 'checklist_repair' ? 'checklist' : source.startsWith('chat') ? 'chat' : 'manual');
        const days = Number(task.days ?? task.open_days);
        const closed = ['done', 'archived', 'cancelled'].includes(task.status);
        return [task.zone || task.repairZoneName || task.repair_zone_name || 'Зону не вказано',
            Number.isFinite(days) && !closed ? (days ? `відкрита ${days} дн.` : 'відкрита сьогодні') : '',
            REPAIR_ORIGINS[origin]].filter(Boolean).join(' · ');
    }

    // A postponed or cancelled repair stays visible with its reason, so the reason is asked first.
    // Returns '' for other tasks, null when the person changed their mind.
    async function askRepairHoldReason(task, message, container) {
        if (!isRepairTask(task) || typeof global.promptModal !== 'function') return '';
        for (;;) {
            const reason = await global.promptModal(message, { container, placeholder: 'Причина', okText: 'Продовжити', cancelText: 'Назад' });
            if (reason === null || reason === undefined) return null;
            if (String(reason).trim()) return String(reason).trim();
            global.showNotification?.('Напишіть причину: її буде видно в переліку ремонтів.', 'error');
        }
    }

    // Shows the zone list only for the repair category; loads zones once, on first need.
    function bindRepairZoneField({ category, zone, loadZones }) {
        let loading = null;
        const wrapper = zone.closest('[data-repair-zone]') || zone;
        const sync = () => {
            const active = category.value === 'repair';
            wrapper.hidden = !active;
            zone.disabled = !active;
            if (!active || loading) return;
            loading = loadZones().then(result => {
                const known = new Set([...zone.options].map(option => option.value));
                (result?.zones || []).filter(item => !known.has(String(item.id)))
                    .forEach(item => zone.add(new Option(item.name, item.id)));
            }).catch(() => {
                loading = null;
                global.showNotification?.('Не вдалося завантажити зони. Задачу можна зберегти без зони.', 'error');
            });
        };
        category.addEventListener('change', sync);
        sync();
    }

    const SUBCATEGORY_RAILS = {
        orders: [
            { id: 'all', label: 'Всі замовлення' },
            { id: 'kitchen', label: 'Кухня' },
            { id: 'confectionery', label: 'Кондитерка' },
            { id: 'cakes', label: 'Торти' },
            { id: 'cake_decor', label: 'Прикраси' }
        ],
        checklist: [
            { id: 'all', label: 'Всі чек-листи' },
            { id: 'hall_prep', label: 'Підготовка залу' },
            { id: 'kitchen', label: 'Кухня' },
            { id: 'cakes', label: 'Торт' },
            { id: 'cake_decor', label: 'Прикраси' },
            { id: 'purchase', label: 'Закупка' }
        ]
    };
    const PACK_STATUS_LABELS = {
        draft: 'Чернетка',
        confirmed: 'Підтверджено',
        in_production: 'У виробництві',
        ready: 'Готово',
        issued: 'Видано',
        cancelled: 'Скасовано'
    };
    const TASK_KIND_LABELS = {
        action: 'Дія',
        reminder: 'Нагадування',
        followup: 'Дотиск',
        deep_work: 'Глибока робота',
        checklist: 'Чеклист',
        routine: 'Рутина',
        waiting: 'Чекаю',
        idea: 'Ідея',
        decision: 'Рішення'
    };
    const WORKFLOW_LABELS = {
        inbox: 'Інбокс',
        todo: 'До виконання',
        in_progress: 'В роботі',
        waiting: 'Чекаю',
        scheduled: 'Заплановано',
        done: 'Виконано',
        archived: 'Архів'
    };
    const TASK_SCHEDULE_SLOTS = [
        { key: 'morning', icon: '🌅', label: 'Ранок' },
        { key: 'midday', icon: '☀️', label: 'День' },
        { key: 'afternoon', icon: '🌤️', label: 'Після обіду' },
        { key: 'evening', icon: '🌙', label: 'Вечір' }
    ];

    global.TaskUiShared = Object.freeze({
        SUBCATEGORY_RAILS,
        PACK_STATUS_LABELS,
        TASK_KIND_LABELS,
        WORKFLOW_LABELS,
        TASK_SCHEDULE_SLOTS,

        taskViewerRoleLabel,
        TASK_PRIORITY_OPTIONS,
        TASK_WORKFLOW_VALUES,
        normalizeTask,
        taskContext,
        taskBanquetDepositRef,
        taskOwnerUserId,
        taskOwnerLabel,
        taskPersonLabel,
        taskDateLabel,
        isAiTask,
        taskParticipantLabels,
        taskOwnerState,
        taskMode,
        taskKind,
        taskVisibility,
        taskStatus,
        taskWorkflow,
        taskScheduledStart,
        taskScheduledEnd,
        taskSnoozedUntil,
        taskDueValue,
        taskActiveUntil,
        taskPeriodLabel,
        taskDueDate,
        taskDateKey,
        daysBetweenTaskDates,
        taskExplicitTime,
        taskReschedulePayload,
        taskScheduleStatus,
        taskScheduleSlot,
        taskIsActive,
        taskIsDeferred,
        taskIsWaiting,
        taskIsPrivate,
        TASK_PRIORITY_VALUES,
        TASK_PRIORITY_RANK,
        PRIORITY_ICONS,
        TASK_STATUS_VALUES,
        STATUS_LABELS,
        normalizeTaskPriority,
        taskPriorityLabel,
        taskPriorityRank,
        normalizeTaskStatus,
        taskStatusLabel,
        taskMutationFailure,
        taskOfflineFailure,
        normalizeTaskMutationResult,
        PRIVATE_HANDOFF_CONFIRM_CODE,
        privateTaskHandoffFromResult,
        executePrivateTaskHandoff,
        applyPriorityClasses,
        TaskMutationSync,
        isRepairTask,
        repairFacts,
        askRepairHoldReason,
        bindRepairZoneField
    });
})(window);
