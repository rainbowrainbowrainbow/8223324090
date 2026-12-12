/**
 * js/dashboard-widgets/tasks.js — task widget renderers: «Мої задачі» (tasks), «Мій фокус» (my_focus),
 * «Задачі команди» (team_tasks), plus the focus-task candidate model and the in-flight action state
 * that the focus card shows (pending / error per task action).
 */
(function initDashboardTaskWidgets(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const { escapeHtml, hrefWithParams, businessScopeKey } = DW.util;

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
                        onclick="${actions}.snoozeDashboardTask(${id}, this, event)"
                        onpointerdown="event.stopPropagation()"
                        onmousedown="event.stopPropagation()"
                        ${pending ? 'disabled aria-busy="true"' : ''}>
                    ${pendingSnooze ? 'Відкладаю…' : 'Відкласти'}
                </button>
                ${error ? `<span class="focus-task-action-error" role="alert">${escapeHtml(error)}</span>` : ''}
            </div>
        `;
    }

    function renderTasks(container, data, options = {}) {
        if (!data.tasks || data.tasks.length === 0) {
            container.innerHTML = '<div class="widget-empty">Немає активних задач</div>';
            return;
        }

        const items = data.tasks.slice(0, 3).map(t => {
            const priorityCls = t.priority || 'medium';
            const deadline = taskDueLabel(t);
            const catInfo = { event: '🎉', purchase: '🛒', admin: '📎', trampoline: '🤸', personal: '👤', improvement: '⚡' };
            const catIcon = catInfo[t.category] || '📋';
            const statusLabel = taskerStatusLabel(t.status);
            return `<div class="widget-task-item" onclick="${options.actions || 'DashboardPage'}.openTask(${t.id})" title="Відкрити задачу">
                <div class="widget-task-icon ${priorityCls}"></div>
                <div class="widget-task-info">
                    <div class="widget-task-title">${escapeHtml(t.title)}</div>
                    <div class="widget-task-meta">${catIcon} ${statusLabel}${deadline ? ' · ' + deadline : ''}</div>
                    ${taskSubstitution(t)}
                </div>
                <div class="widget-task-arrow">›</div>
            </div>`;
        }).join('');

        const footer = `<div class="widget-footer"><a href="/tasks" class="widget-footer-link">Всі задачі →</a></div>`;
        container.innerHTML = `<div class="widget-task-list">${items}</div>${footer}`;
    }

    function renderMyFocus(container, data, options = {}) {
        const candidates = focusCandidates(data).slice(0, 3);
        const selectedCount = data.selectedCount ?? (data.tasks || []).filter(task => Number(task.focus_rank || 0) > 0).length;
        const recommendedCount = data.recommendedCount ?? 0;
        const total = data.actionableCount ?? (selectedCount + recommendedCount);
        const items = candidates.map(candidate => {
            const t = candidate.task;
            const status = focusTaskStatusLabel(t, candidate);
            return '<div class="widget-task-item focus-task-card ' + escapeHtml(candidate.tone || 'focus') + '" data-focus-task="' + Number(t.id) + '">'
                + '<div class="widget-task-info"><div class="focus-task-head"><span class="focus-task-source">' + escapeHtml(candidate.source || '') + '</span><span class="focus-task-status">' + escapeHtml(status) + '</span></div>'
                + '<a class="widget-task-title focus-task-detail-link" href="' + escapeHtml(candidate.href) + '">' + escapeHtml(t.title || 'Задача без назви') + '</a>'
                + '<div class="widget-task-meta">' + escapeHtml(taskDueLabel(t)) + (t.ownerLabel ? ' · ' + escapeHtml(t.ownerLabel) : '') + '</div>'
                + taskSubstitution(t)
                + renderFocusTaskActions(t, options) + '</div></div>';
        }).join('');
        container.innerHTML = '<div class="focus-summary"><span><strong>' + Number(selectedCount) + '</strong> обрано у фокус</span>'
            + '<span><strong>' + Number(recommendedCount) + '</strong> рекомендовано</span>'
            + (Number(data.overdueCount) > 0 ? '<a href="' + escapeHtml(hrefWithParams('/tasks', { dashboardFilter: 'my-overdue', businessContext: businessScopeKey().activeContext })) + '">' + Number(data.overdueCount) + ' прострочено за робочим строком</a>' : '') + '</div>'
            + (items ? '<div class="widget-task-list">' + items + '</div>' : '<div class="widget-empty">Доступних актуальних задач немає. Можна обрати наступну справу.</div>')
            + '<div class="widget-footer"><span>' + (total > candidates.length ? 'Ще ' + (total-candidates.length) + ' у черзі' : '') + '</span><a href="/tasks" class="widget-footer-link">Усі задачі →</a></div>';
    }

    // v39.10: Team tasks
    function renderTeamTasks(container, data) {
        const s = data.stats || {};
        let html = `<div class="stats-grid" style="margin-bottom:8px">
            <div class="stat-item"><div class="stat-value">${s.todo || 0}</div><div class="stat-label">Очікують</div></div>
            <div class="stat-item"><div class="stat-value" style="color:var(--primary)">${s.in_progress || 0}</div><div class="stat-label">В роботі</div></div>
            <div class="stat-item"><div class="stat-value" style="color:${s.overdue > 0 ? 'var(--dash-danger)' : 'var(--dash-text)'}">${s.overdue || 0}</div><div class="stat-label">Прострочено</div></div>
        </div>`;
        if (data.tasks?.length) {
            html += '<div class="team-task-widget-list">';
            data.tasks.slice(0, 3).forEach(t => {
                const overdue = t.is_overdue ? ' is-overdue' : '';
                const pIcon = t.priority === 'high' ? '🔴 ' : '';
                html += `<a class="team-task-widget-row${overdue}" href="${escapeHtml(global.TaskLinks.taskUrl(t.id, { businessContext: t.business_context }))}">
                    <div class="team-task-widget-title">${pIcon}${escapeHtml(t.title?.slice(0, 50) || '')}</div>
                    <div class="team-task-widget-meta">
                        ${t.assigned_to ? '👤 ' + escapeHtml(t.assigned_to) : '— нікому'}
                        · ${escapeHtml(taskDueLabel(t))}
                    </div>
                    ${taskSubstitution(t)}
                </a>`;
            });
            html += '</div>';
        }
        html += `<div style="text-align:center;margin-top:8px"><a href="/tasks" style="font-size:12px;color:var(--primary);font-weight:700;text-decoration:none">Всі задачі →</a></div>`;
        container.innerHTML = html;
    }

    DW.registry.register('tasks', renderTasks, { family: 'tasks', title: 'Мої задачі' });
    DW.registry.register('my_focus', renderMyFocus, { family: 'tasks', title: 'Мій фокус' });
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
        renderTeamTasks
    });
})(typeof window !== 'undefined' ? window : globalThis);
