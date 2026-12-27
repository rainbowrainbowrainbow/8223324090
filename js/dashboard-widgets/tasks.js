/**
 * js/dashboard-widgets/tasks.js — task widget renderers (D-12): «Мої задачі» is one focus list of three
 * rows, drawn the same way from the `my_focus` and the legacy `tasks` payloads; «Задачі команди»
 * (team_tasks) lists the team's work in priority order. Also the focus-task candidate model and the
 * in-flight action state that the focus rows show (pending / error per task action).
 * Task details open on the Tasks page through a real link (D-25), never from a clickable row.
 */
(function initDashboardTaskWidgets(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const { escapeHtml, hrefWithParams, businessScopeKey, icon } = DW.util;
    const ui = DW.ui;
    const FOCUS_ROW_LIMIT = 3;
    const TEAM_ROW_LIMIT = 4;

    // In-flight focus-card actions. The page mutates these while a request runs; renderers read them.
    const actionState = Object.freeze({
        completionPending: new Set(),
        completionErrors: new Map(),
        actionPending: new Set(),
        actionErrors: new Map()
    });

    function isTaskClosed(task = {}) {
        return ['done', 'completed', 'complete', 'cancelled', 'canceled', 'archived'].includes(String(task.status || '').trim().toLowerCase());
    }

    function actionKey(taskId, action) {
        return `${String(action || 'action')}:${Number(taskId || 0)}`;
    }

    function actionError(taskId) {
        const id = Number(taskId || 0);
        if (!id) return '';
        return actionState.completionErrors.get(id)
            || actionState.actionErrors.get(actionKey(id, 'complete'))
            || actionState.actionErrors.get(actionKey(id, 'focus'))
            || actionState.actionErrors.get(actionKey(id, 'snooze'))
            || '';
    }

    function taskSubstitution(task) {
        const { id, state } = task.substitution || {};
        if (!id || !['active', 'completed'].includes(state)) return '';
        const label = state === 'active' ? 'погоджено' : 'завершено';
        return `<span class="dashboard-task-substitution">Підміна №${escapeHtml(id)} · ${label}</span>`;
    }

    function taskDueLabel(task) {
        const date = task.effectiveDate;
        if (task.effectiveDueAt) return new Date(task.effectiveDueAt).toLocaleString('uk-UA', { timeZone:'Europe/Kyiv', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' });
        if (date) return (task.dueState === 'today' ? 'Сьогодні' : new Date(date + 'T12:00:00Z').toLocaleDateString('uk-UA', { timeZone:'Europe/Kyiv', day:'numeric', month:'short' }))
            + (task.dueState === 'overdue' ? ' · робочий строк минув' : '');
        return 'Робочий строк не вказано';
    }

    function taskerStatusLabel(status) {
        const labels = { todo: 'До виконання', in_progress: 'В роботі', done: 'Виконано', cancelled: 'Скасовано', archived: 'Архів' };
        return labels[status] || status || 'До виконання';
    }

    function focusTaskStatusLabel(task = {}, candidate = {}) {
        if (candidate.tone === 'urgent') return 'Терміново';
        if (task.dueState === 'overdue') return 'Прострочено';
        if (task.dueState === 'review') return 'Перегляд';
        if (candidate.selected) return 'Фокус';
        return 'Наступний крок';
    }

    function focusCandidates(data = {}) {
        const rows = [...(data.selectedTasks || []), ...(data.recommendedTasks || []), ...(data.tasks || [])];
        const unique = new Map(rows.filter(task => task?.id).map(task => [String(task.id), task]));
        const now = Date.now();
        return [...unique.values()].filter(task => !isTaskClosed(task) && !task.archived_at
            && !(task.snoozed_until && new Date(task.snoozed_until).getTime() > now)).map(task => {
            const selected = task.isSelectedFocus === true || Number(task.focus_rank ?? task.focusRank ?? 0) > 0;
            const dueAt = task.effectiveDueAt || null;
            const nearDue = dueAt && new Date(dueAt).getTime() >= now && new Date(dueAt).getTime() <= now + 2 * 3600000;
            const urgent = nearDue || (['urgent', 'high', 'critical'].includes(task.priority) && task.dueState === 'today');
            const priority = urgent ? 1 : selected ? 3 : ['overdue', 'review'].includes(task.dueState) ? 5 : 4;
            const reason = urgent ? 'Наближається актуальний робочий строк.'
                : selected ? 'Ви обрали цю задачу у фокус.'
                : ['overdue', 'review'].includes(task.dueState) ? 'Накопичена справа: перегляньте актуальність і наступний крок.'
                : 'Актуальна доступна задача у вашій черзі.';
            return { task, priority, dueAt, selected, tone: urgent ? 'urgent' : 'focus',
                source: selected ? 'Обрано у фокус' : 'Рекомендовано',
                title: String(task.title || 'Задача без назви'), reason,
                href: global.TaskLinks.taskUrl(task.id, { businessContext: task.business_context }), cta: 'Відкрити задачу' };
        }).sort((a, b) => a.priority - b.priority
            || (a.selected && b.selected ? Number(a.task.focus_rank || 0) - Number(b.task.focus_rank || 0) : 0)
            || (a.dueAt || '9999').localeCompare(b.dueAt || '9999'));
    }

    function renderFocusTaskActions(task = {}, options = {}) {
        const id = Number(task.id || 0);
        if (!id || isTaskClosed(task)) return '';
        const actions = options.actions || 'DashboardPage';
        const pendingComplete = actionState.completionPending.has(id) || actionState.actionPending.has(actionKey(id, 'complete'));
        const pendingFocus = actionState.actionPending.has(actionKey(id, 'focus'));
        const pendingSnooze = actionState.actionPending.has(actionKey(id, 'snooze'));
        const inFocus = task.isSelectedFocus === true || Number(task.focusRank ?? task.focus_rank ?? 0) > 0;
        const pending = pendingComplete || pendingFocus || pendingSnooze;
        const error = actionError(id);
        const completeLabel = pendingComplete ? 'Виконується…' : (error ? 'Повторити' : 'Виконати');
        const focusButton = inFocus ? '' : `
                <button type="button"
                        class="focus-task-action-btn secondary"
                        data-dashboard-task-action="focus"
                        data-dashboard-task-id="${id}"
                        onclick="${actions}.focusDashboardTask(${id}, this, event)"
                        onpointerdown="event.stopPropagation()"
                        onmousedown="event.stopPropagation()"
                        ${pending ? 'disabled aria-busy="true"' : ''}>
                    ${pendingFocus ? 'Додаю…' : 'У фокус'}
                </button>`;
        return `
            <div class="focus-task-action-row">
                <button type="button"
                        class="focus-task-action-btn focus-task-complete-btn"
                        data-dashboard-task-complete="${id}"
                        data-dashboard-task-action="complete"
                        data-dashboard-task-id="${id}"
                        onclick="${actions}.completeFocusTask(${id}, this, event)"
                        onpointerdown="event.stopPropagation()"
                        onmousedown="event.stopPropagation()"
                        ${pending ? 'disabled aria-busy="true"' : ''}>
                    ${escapeHtml(completeLabel)}
                </button>
${focusButton}
                <button type="button"
                        class="focus-task-action-btn secondary"
                        data-dashboard-task-action="snooze"
                        data-dashboard-task-id="${id}"
                        ${task.category === 'repair' ? 'data-repair="true" ' : ''}onclick="${actions}.snoozeDashboardTask(${id}, this, event)"
                        onpointerdown="event.stopPropagation()"
                        onmousedown="event.stopPropagation()"
                        ${pending ? 'disabled aria-busy="true"' : ''}>
                    ${pendingSnooze ? 'Відкладаю…' : 'Відкласти'}
                </button>
                ${error ? `<span class="focus-task-action-error" role="alert">${escapeHtml(error)}</span>` : ''}
            </div>
        `;
    }

    function taskUrl(task = {}) {
        return global.TaskLinks.taskUrl(task.id, { businessContext: task.business_context });
    }

    function focusRow(candidate, options = {}) {
        const t = candidate.task;
        const status = focusTaskStatusLabel(t, candidate);
        const urgent = candidate.tone === 'urgent';
        const meta = [taskDueLabel(t), t.ownerLabel].filter(Boolean).map(item => `<span>${escapeHtml(item)}</span>`).join('');
        return `<li><div class="dw-row dw-row--card focus-row"${urgent ? ' data-tone="warning"' : ''} data-focus-task="${Number(t.id)}">
                <span class="dw-row__main">
                    <span class="focus-task-head"><span class="focus-task-source">${escapeHtml(candidate.source || '')}</span>${ui.badge(status, urgent ? 'warning' : '')}</span>
                    <a class="dw-row__title focus-task-detail-link" href="${escapeHtml(candidate.href)}">${escapeHtml(t.title || 'Задача без назви')}</a>
                    <span class="dw-row__meta">${meta}</span>
                    ${taskSubstitution(t)}
                    ${renderFocusTaskActions(t, options)}
                </span>
            </div></li>`;
    }

    // «Мої задачі» (D-12): three focus rows, a summary and one way to the full list.
    function renderFocusList(container, data, options = {}) {
        const all = focusCandidates(data);
        const candidates = all.slice(0, FOCUS_ROW_LIMIT);
        const selectedCount = data.selectedCount ?? (data.tasks || []).filter(task => Number(task.focus_rank || 0) > 0).length;
        const recommendedCount = data.recommendedCount ?? Math.max(0, all.length - selectedCount);
        const total = Number(data.actionableCount ?? (data.total ?? all.length));
        const overdue = Number(data.overdueCount || 0);
        const overdueHref = hrefWithParams('/tasks', { dashboardFilter: 'my-overdue', businessContext: businessScopeKey().activeContext });
        const summary = `<div class="dw-summary">
                <span><strong>${Number(selectedCount)}</strong> обрано у фокус</span>
                <span><strong>${Number(recommendedCount)}</strong> рекомендовано</span>
                ${overdue > 0 ? `<a class="dw-link" href="${escapeHtml(overdueHref)}">${overdue} прострочено за робочим строком</a>` : ''}
            </div>`;
        const list = candidates.length
            ? ui.list(candidates.map(candidate => focusRow(candidate, options)), { label: 'Мої задачі' })
            : ui.empty('Можна обрати наступну справу на сторінці задач.', { title: 'Доступних актуальних задач немає.' });
        const more = Math.max(0, total - candidates.length);
        container.innerHTML = summary + list + ui.footer({ moreCount: more, href: '/tasks', label: 'Усі задачі →' });
    }

    function renderTasks(container, data, options = {}) {
        renderFocusList(container, { ...data, total: data.total ?? (data.tasks || []).length }, options);
    }

    function renderMyFocus(container, data, options = {}) {
        renderFocusList(container, data, options);
    }

    // D-12: critical/urgent before high before normal/medium before low; overdue first within the team list.
    const PRIORITY_RANK = Object.freeze({ critical: 0, urgent: 0, high: 1, medium: 2, normal: 2, low: 3 });

    function priorityRank(priority) {
        const key = String(priority || '').trim().toLowerCase();
        return Object.prototype.hasOwnProperty.call(PRIORITY_RANK, key) ? PRIORITY_RANK[key] : 2;
    }

    function sortTeamTasks(tasks = []) {
        return tasks.map((task, index) => ({ task, index })).sort((a, b) =>
            Number(Boolean(b.task.is_overdue)) - Number(Boolean(a.task.is_overdue))
            || priorityRank(a.task.priority) - priorityRank(b.task.priority)
            || a.index - b.index
        ).map(entry => entry.task);
    }

    function priorityBadge(priority) {
        const rank = priorityRank(priority);
        if (rank === 0) return ui.badge('Терміново', 'danger');
        if (rank === 1) return ui.badge('Високий', 'warning');
        return '';
    }

    function renderTeamTasks(container, data) {
        const s = data.stats || {};
        const overdue = Number(s.overdue || 0);
        const stats = `<div class="dw-stats">
                ${ui.stat({ value: Number(s.todo || 0), label: 'Очікують' })}
                ${ui.stat({ value: Number(s.in_progress || 0), label: 'В роботі', tone: 'ok' })}
                ${ui.stat({ value: overdue, label: 'Прострочено', tone: overdue > 0 ? 'danger' : '' })}
            </div>`;
        const tasks = sortTeamTasks(Array.isArray(data.tasks) ? data.tasks : []);
        const rows = tasks.slice(0, TEAM_ROW_LIMIT).map(t => ui.row({
            href: taskUrl(t),
            icon: t.is_overdue ? 'alert' : 'task',
            tone: t.is_overdue ? 'danger' : '',
            titleHtml: `<span class="dw-row__title">${escapeHtml(String(t.title || 'Задача без назви').slice(0, 80))}</span>`,
            metaHtml: `<span class="dw-row__meta">${priorityBadge(t.priority)}<span>${icon('user', { size: 12 })}</span><span>${escapeHtml(t.owner_name || t.assigned_to || 'нікому не призначено')}</span><span>${escapeHtml(taskDueLabel(t))}</span></span>`,
            extraHtml: taskSubstitution(t)
        }));
        const total = Number(data.total ?? tasks.length);
        container.innerHTML = stats
            + (rows.length ? `<div class="dw-group">${ui.list(rows, { label: 'Задачі команди' })}</div>` : ui.empty('Відкритих задач команди немає.'))
            + ui.footer({ moreCount: Math.max(0, total - rows.length), href: '/tasks', label: 'Всі задачі →' });
    }

    function renderRepairs(container, data) {
        const summary = data.summary || {};
        const open = Number(summary.open || 0);
        const overdue = Number(summary.overdue || 0);
        const held = Number(summary.held || 0);
        const listHref = '/tasks?mode=team&queue=team&category=repair';
        const rows = (Array.isArray(data.repairs) ? data.repairs : []).map(t => ui.row({
            href: taskUrl(t),
            icon: t.overdue ? 'alert' : 'task',
            tone: t.overdue ? 'danger' : '',
            titleHtml: `<span class="dw-row__title">${escapeHtml(String(t.title || 'Ремонт без назви').slice(0, 80))}</span>`,
            metaHtml: `<span class="dw-row__meta"><span>${escapeHtml(`${t.zone || 'Зону не вказано'} · ${t.days ? `відкрита ${Number(t.days)} дн.` : 'відкрита сьогодні'}`)}</span><span>${icon('user', { size: 12 })}</span><span>${escapeHtml(t.owner || 'нікому не призначено')}</span></span>`
        }));
        container.innerHTML = `<div class="dw-stats">
                ${ui.stat({ value: open, label: 'Відкриті' })}
                ${ui.stat({ value: overdue, label: 'Прострочено', tone: overdue > 0 ? 'danger' : '' })}
                ${ui.stat({ value: open ? Number(summary.oldestDays || 0) : '—', label: 'Найстаріший, днів' })}
            </div>`
            + (rows.length ? `<div class="dw-group">${ui.list(rows, { label: 'Найдавніші відкриті ремонти' })}</div>` : ui.empty('Відкритих ремонтів немає.'))
            + ui.footer({
                moreCount: Math.max(0, open - rows.length), href: listHref,
                label: held ? `Всі ремонти, відкладених і скасованих: ${held} →` : 'Всі ремонти →'
            });
    }

    DW.registry.register('repairs_open', renderRepairs, { family: 'tasks', title: 'Відкриті ремонти' });
    DW.registry.register('tasks', renderTasks, { family: 'tasks', title: 'Мої задачі' });
    DW.registry.register('my_focus', renderMyFocus, { family: 'tasks', title: 'Мої задачі' });
    DW.registry.register('team_tasks', renderTeamTasks, { family: 'tasks', title: 'Задачі команди' });

    DW.tasks = Object.freeze({
        actionState,
        actionKey,
        actionError,
        isTaskClosed,
        taskDueLabel,
        taskSubstitution,
        taskerStatusLabel,
        focusCandidates,
        focusTaskStatusLabel,
        renderFocusTaskActions,
        renderTasks,
        renderMyFocus,
        renderFocusList,
        priorityRank,
        sortTeamTasks,
        renderTeamTasks
    });
})(typeof window !== 'undefined' ? window : globalThis);
