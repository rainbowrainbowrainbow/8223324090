/**
 * js/guardian-ops-page.js - protected Guardian operator console.
 */
(function() {
    'use strict';

    const ENDPOINT = '/api/guardian/ops/reliability?limit=50';
    const STATUS_LABELS = {
        pending: 'в черзі',
        retry_needed: 'треба повторити',
        blocked: 'заблоковано',
        published: 'опубліковано',
        failed: 'помилка',
        terminal_failed: 'остаточна помилка',
        dead_letter: 'недоставлено',
        replayed: 'відправлено повторно',
        retry_scheduled: 'повтор заплановано',
        duplicate_noop: 'дубль, пропущено',
        delivered: 'доставлено',
        processed: 'оброблено'
    };
    const REQUEUE_KIND_LABELS = {
        outbox: 'вихідна подія',
        events: 'подія черги',
        'dead-letter': 'недоставлена подія'
    };

    const state = {
        snapshot: null,
        filter: 'attention',
        loading: false,
        requeueing: null
    };

    function $(id) {
        return document.getElementById(id);
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatDate(value) {
        if (!value) return '—';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return String(value);
        return date.toLocaleString('uk-UA', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });
    }

    function statusBadge(status, text) {
        const safeStatus = String(status || 'unknown').replace(/[^a-z0-9_-]/gi, '');
        const label = text || STATUS_LABELS[status] || status || 'невідомо';
        return `<span class="ops-badge ${safeStatus}">${escapeHtml(label)}</span>`;
    }

    function setStatus(message, type = '') {
        const el = $('guardianOpsStatus');
        if (!el) return;
        el.textContent = message;
        el.className = `ops-banner${type ? ` ${type}` : ''}`;
    }

    function setBusy(isBusy) {
        state.loading = isBusy;
        const btn = $('guardianOpsRefreshBtn');
        if (btn) {
            btn.disabled = isBusy;
            btn.textContent = isBusy ? 'Оновлюю…' : 'Оновити';
        }
        const main = $('main-content');
        if (main) main.setAttribute('aria-busy', isBusy ? 'true' : 'false');
    }

    async function apiJson(method, url, payload) {
        const token = localStorage.getItem('pzp_token');
        const res = await fetch(url, {
            method,
            headers: {
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {})
            },
            body: method === 'POST' ? JSON.stringify(payload || {}) : undefined
        });

        if (res.status === 401 || res.status === 403) {
            if (typeof handleAuthError === 'function') handleAuthError(res);
            throw new Error('Немає доступу');
        }

        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        return data;
    }

    function needsAttention(event) {
        return ['pending', 'retry_needed', 'blocked', 'failed', 'terminal_failed', 'dead_letter'].includes(event?.status);
    }

    function filteredEvents(events) {
        const rows = Array.isArray(events) ? events : [];
        if (state.filter === 'all') return rows;
        return rows.filter(needsAttention);
    }

    function renderSummary(snapshot) {
        const outbox = snapshot.outbox?.summary || {};
        const queue = snapshot.eventQueue?.summary || {};
        const moderation = snapshot.moderation || {};
        const deadLetterSummary = snapshot.deadLetter?.summary || {};
        const retryCount = Number(outbox.retry_needed || 0) + Number(outbox.blocked || 0);
        const deadLetterCount = Object.values(deadLetterSummary).reduce((sum, value) => sum + Number(value || 0), 0);

        $('guardianOutboxRetryCount').textContent = String(retryCount);
        $('guardianOutboxTotalCount').textContent = `Усього вихідних: ${Number(outbox.total || 0)}`;
        $('guardianEventFailedCount').textContent = String(Number(queue.failed || 0) + Number(queue.terminal_failed || 0));
        $('guardianEventPendingCount').textContent = `У черзі: ${Number(queue.pending || 0)}`;
        $('guardianDeadLetterCount').textContent = String(deadLetterCount);
        $('guardianDeadLetterSub').textContent = `Тимчасові: ${Number(deadLetterSummary.transient_provider_failure || 0)}, остаточні: ${Number(deadLetterSummary.provider_rejected || 0) + Number(deadLetterSummary.configuration_missing || 0) + Number(deadLetterSummary.malformed_payload || 0)}`;
        $('guardianActiveMuteCount').textContent = String((moderation.activeMutes || []).length);
        $('guardianRecentActionCount').textContent = String((moderation.recentActions || []).length);
        $('guardianOpsGeneratedAt').textContent = `Дані станом на ${formatDate(snapshot.generatedAt)}`;
    }

    function payloadMeta(summary) {
        if (!summary) return '';
        const parts = [];
        if (summary.deliveryKey) parts.push(`доставка ${summary.deliveryKey}`);
        if (summary.sourceType || summary.sourceId) parts.push(`джерело ${summary.sourceType || '—'}:${summary.sourceId || '—'}`);
        if (summary.channelId) parts.push(`канал ${summary.channelId}`);
        if (summary.userId) parts.push(`користувач ${summary.userId}`);
        if (summary.hasContent) parts.push('є вміст');
        return parts.map(escapeHtml).join(' | ');
    }

    function renderOutbox(events) {
        const rows = filteredEvents(events);
        const el = $('guardianOutboxList');
        if (!el) return;
        if (!rows.length) {
            el.innerHTML = '<div class="ops-empty">Немає вихідних подій, що потребують уваги.</div>';
            return;
        }

        el.innerHTML = rows.map(row => {
            const canRequeue = !row.publishedAt && row.status !== 'published';
            const button = canRequeue
                ? `<button type="button" class="ops-requeue-btn" data-requeue-kind="outbox" data-requeue-id="${escapeHtml(row.id)}"${state.requeueing ? ' disabled' : ''}>Повторити</button>`
                : '<span class="ops-muted">Дій немає</span>';
            return `
                <div class="ops-row" data-event-id="${escapeHtml(row.id)}">
                    <div>
                        <div class="ops-row-title">${escapeHtml(row.eventType)} ${statusBadge(row.status)}</div>
                        <div class="ops-row-meta">id ${escapeHtml(row.id)} | об’єкт ${escapeHtml(row.aggregateType || '—')}:${escapeHtml(row.aggregateId || '—')} | спроб ${escapeHtml(row.publishAttempts || 0)} | ${formatDate(row.occurredAt || row.createdAt)}</div>
                        <div class="ops-row-meta">${payloadMeta(row.payloadSummary) || escapeHtml(row.idempotencyKey || '')}</div>
                        ${row.lastError ? `<div class="ops-row-error">${escapeHtml(row.lastError)}</div>` : ''}
                    </div>
                    <div class="ops-action-cell">${button}</div>
                </div>
            `;
        }).join('');
    }

    function renderEventQueue(events) {
        const rows = filteredEvents(events);
        const el = $('guardianEventQueueList');
        if (!el) return;
        if (!rows.length) {
            el.innerHTML = '<div class="ops-empty">У черзі подій немає нічого, що потребує уваги.</div>';
            return;
        }

        el.innerHTML = rows.map(row => {
            const canRequeue = row.status === 'failed' || row.status === 'terminal_failed';
            const button = canRequeue
                ? `<button type="button" class="ops-requeue-btn" data-requeue-kind="events" data-requeue-id="${escapeHtml(row.id)}"${state.requeueing ? ' disabled' : ''}>Повторити</button>`
                : '<span class="ops-muted">Дій немає</span>';
            return `
                <div class="ops-row" data-event-id="${escapeHtml(row.id)}">
                    <div>
                        <div class="ops-row-title">${escapeHtml(row.eventType)} ${statusBadge(row.status)}</div>
                        <div class="ops-row-meta">id ${escapeHtml(row.id)} | спроб ${escapeHtml(row.attempts || 0)}/${escapeHtml(row.maxAttempts || 0)} | наступна спроба ${formatDate(row.nextRetryAt)}</div>
                        <div class="ops-row-meta">стан ${escapeHtml(STATUS_LABELS[row.convergenceStatus || row.status] || row.convergenceStatus || row.status || '—')} | тип помилки ${escapeHtml(row.failureClass || '—')}</div>
                        <div class="ops-row-meta">${payloadMeta(row.payloadSummary) || escapeHtml(row.idempotencyKey || '')}</div>
                        ${row.lastError ? `<div class="ops-row-error">${escapeHtml(row.lastError)}</div>` : ''}
                    </div>
                    <div class="ops-action-cell">${button}</div>
                </div>
            `;
        }).join('');
    }

    function renderDeadLetter(events) {
        const rows = filteredEvents(events);
        const el = $('guardianDeadLetterList');
        if (!el) return;
        if (!rows.length) {
            el.innerHTML = '<div class="ops-empty">Недоставлених подій немає.</div>';
            return;
        }

        el.innerHTML = rows.map(row => {
            const canRequeue = row.status === 'dead_letter';
            const button = canRequeue
                ? `<button type="button" class="ops-requeue-btn" data-requeue-kind="dead-letter" data-requeue-id="${escapeHtml(row.id)}"${state.requeueing ? ' disabled' : ''}>Відправити знову</button>`
                : '<span class="ops-muted">Вже повторено</span>';
            return `
                <div class="ops-row" data-event-id="${escapeHtml(row.id)}">
                    <div>
                        <div class="ops-row-title">${escapeHtml(row.eventType)} ${statusBadge(row.status)}</div>
                        <div class="ops-row-meta">запис ${escapeHtml(row.id)} | початкова подія ${escapeHtml(row.originalEventId || '—')} | спроб ${escapeHtml(row.attempts || 0)}/${escapeHtml(row.maxAttempts || 0)}</div>
                        <div class="ops-row-meta">тип помилки ${escapeHtml(row.failureClass || '—')} | переміщено ${formatDate(row.movedAt)} | повторено ${formatDate(row.requeuedAt)}</div>
                        <div class="ops-row-meta">${payloadMeta(row.payloadSummary) || escapeHtml(row.idempotencyKey || '')}</div>
                        ${row.terminalReason ? `<div class="ops-row-error">${escapeHtml(row.terminalReason)}</div>` : ''}
                    </div>
                    <div class="ops-action-cell">${button}</div>
                </div>
            `;
        }).join('');
    }

    function renderMutes(items) {
        const rows = Array.isArray(items) ? items : [];
        const el = $('guardianMutesList');
        if (!el) return;
        if (!rows.length) {
            el.innerHTML = '<div class="ops-empty">Чинних обмежень немає.</div>';
            return;
        }

        el.innerHTML = rows.map(row => `
            <div class="ops-row">
                <div>
                    <div class="ops-row-title">${escapeHtml(row.displayName || row.username || row.userId)} ${statusBadge('pending', 'діє')}</div>
                    <div class="ops-row-meta">канал ${escapeHtml(row.channelName || row.channelId || '—')} | до ${formatDate(row.mutedUntil)}</div>
                    <div class="ops-row-meta">${escapeHtml(row.reason || '')}</div>
                </div>
            </div>
        `).join('');
    }

    function renderCounters(items) {
        const rows = Array.isArray(items) ? items : [];
        const el = $('guardianCountersList');
        if (!el) return;
        if (!rows.length) {
            el.innerHTML = '<div class="ops-empty">Лічильників порушень немає.</div>';
            return;
        }

        el.innerHTML = rows.map(row => `
            <div class="ops-row">
                <div>
                    <div class="ops-row-title">${escapeHtml(row.counterType)} ${statusBadge(row.alertedAt ? 'processed' : 'pending', row.alertedAt ? 'сповіщено' : 'накопичується')}</div>
                    <div class="ops-row-meta">${escapeHtml(row.username || row.userId || '—')} | кількість ${escapeHtml(row.count || 0)} | ${escapeHtml(row.windowKey || '')}</div>
                    <div class="ops-row-meta">період ${formatDate(row.windowStart)} – ${formatDate(row.windowEnd)} | оновлено ${formatDate(row.updatedAt)}</div>
                </div>
            </div>
        `).join('');
    }

    function renderActions(items) {
        const rows = Array.isArray(items) ? items : [];
        const el = $('guardianActionsList');
        if (!el) return;
        if (!rows.length) {
            el.innerHTML = '<div class="ops-empty">Останніх дій немає.</div>';
            return;
        }

        el.innerHTML = rows.map(row => `
            <div class="ops-row">
                <div>
                    <div class="ops-row-title">${escapeHtml(row.actionType || 'дія')} ${statusBadge('processed', 'виконано')}</div>
                    <div class="ops-row-meta">кому ${escapeHtml(row.targetUsername || row.targetUserId || '—')} | канал ${escapeHtml(row.channelName || row.channelId || '—')}</div>
                    <div class="ops-row-meta">${formatDate(row.createdAt)}</div>
                </div>
            </div>
        `).join('');
    }

    function renderRepairResult(payload) {
        const el = $('guardianRepairResult');
        if (!el) return;
        const result = payload?.preview || payload?.result || payload;
        if (!result) {
            el.innerHTML = '<div class="ops-empty">Введіть ID користувача, щоб побачити розбіжності модерації.</div>';
            return;
        }

        const issues = Array.isArray(result.issues) ? result.issues : [];
        if (!issues.length) {
            el.innerHTML = `
                <div class="ops-row">
                    <div>
                        <div class="ops-row-title">${escapeHtml(result.user?.username || result.user?.id || 'Користувач')} ${statusBadge('processed', 'усе гаразд')}</div>
                        <div class="ops-row-meta">Розбіжностей у лічильниках за ${escapeHtml(result.lookbackDays || 8)} дн. немає.</div>
                    </div>
                </div>
            `;
            return;
        }

        const applied = payload?.result?.appliedCount || 0;
        const header = `
            <div class="ops-row">
                <div>
                    <div class="ops-row-title">${escapeHtml(result.user?.username || result.user?.id || 'Користувач')} ${statusBadge(payload?.dryRun === false ? 'replayed' : 'pending', payload?.dryRun === false ? 'виправлено' : 'перевірка')}</div>
                    <div class="ops-row-meta">Можна виправити: ${escapeHtml(result.repairableIssueCount || 0)} з ${escapeHtml(result.issueCount || issues.length)}. ${payload?.dryRun === false ? `Виправлено лічильників: ${escapeHtml(applied)}.` : 'Поки лише перевірка.'}</div>
                </div>
            </div>
        `;
        const rows = issues.map(issue => `
            <div class="ops-row">
                <div>
                    <div class="ops-row-title">${escapeHtml(issue.type)} ${statusBadge(issue.repairable ? 'retry_needed' : 'blocked', issue.repairable ? 'можна виправити' : 'вручну')}</div>
                    <div class="ops-row-meta">${escapeHtml(issue.counterType || '—')} | ${escapeHtml(issue.windowKey || '—')}</div>
                    <div class="ops-row-meta">${escapeHtml(issue.explanation || '')}</div>
                    ${issue.expected ? `<div class="ops-row-meta">очікується ${escapeHtml(issue.expected.expectedCount)} | останнє ${escapeHtml(issue.expected.lastSourceType || '—')}:${escapeHtml(issue.expected.lastSourceId || '—')}</div>` : ''}
                    ${issue.actual ? `<div class="ops-row-error">фактично ${escapeHtml(issue.actual.count || 0)} | останнє ${escapeHtml(issue.actual.lastSourceType || '—')}:${escapeHtml(issue.actual.lastSourceId || '—')}</div>` : ''}
                </div>
            </div>
        `).join('');
        el.innerHTML = header + rows;
    }

    function renderSnapshot(snapshot) {
        state.snapshot = snapshot;
        renderSummary(snapshot);
        renderOutbox(snapshot.outbox?.events || []);
        renderEventQueue(snapshot.eventQueue?.events || []);
        renderDeadLetter(snapshot.deadLetter?.events || []);
        renderMutes(snapshot.moderation?.activeMutes || []);
        renderCounters(snapshot.moderation?.counters || []);
        renderActions(snapshot.moderation?.recentActions || []);
    }

    async function loadSnapshot() {
        setBusy(true);
        setStatus('Завантажую стан Guardian…');
        try {
            const snapshot = await apiJson('GET', ENDPOINT);
            renderSnapshot(snapshot);
            setStatus('Стан Guardian оновлено.', 'success');
        } catch (err) {
            console.error('Guardian ops load failed', err);
            setStatus(err.message || 'Не вдалося завантажити стан Guardian', 'error');
        } finally {
            setBusy(false);
        }
    }

    async function requeue(kind, id, button) {
        if (!kind || !id || state.requeueing) return;
        state.requeueing = `${kind}:${id}`;
        const buttonLabel = button?.textContent;
        if (button) {
            button.disabled = true;
            button.textContent = 'У черзі…';
        }
        const kindLabel = REQUEUE_KIND_LABELS[kind] || kind;
        setStatus(`Повторюю: ${kindLabel} ${id}…`);
        try {
            await apiJson('POST', `/api/guardian/ops/${kind}/${encodeURIComponent(id)}/requeue`);
            setStatus(`Поставлено в чергу повторно: ${kindLabel} ${id}.`, 'success');
            await loadSnapshot();
        } catch (err) {
            console.error('Guardian ops requeue failed', err);
            setStatus(err.message || 'Не вдалося повторити', 'error');
            if (button) {
                button.disabled = false;
                button.textContent = buttonLabel;
            }
        } finally {
            state.requeueing = null;
            if (state.snapshot) renderSnapshot(state.snapshot);
        }
    }

    async function reconcileUser(apply, button) {
        const input = $('guardianRepairUserId');
        const userId = input?.value?.trim();
        if (!userId || state.requeueing) {
            setStatus('Спочатку введіть ID користувача.', 'error');
            return;
        }

        state.requeueing = `repair:${userId}`;
        if (button) button.disabled = true;
        setStatus(`${apply ? 'Виправляю' : 'Перевіряю'} модерацію користувача ${userId}…`);
        try {
            const data = apply
                ? await apiJson('POST', `/api/guardian/ops/reconcile/users/${encodeURIComponent(userId)}`, { apply: true })
                : await apiJson('GET', `/api/guardian/ops/reconcile/users/${encodeURIComponent(userId)}`);
            renderRepairResult(data);
            setStatus(apply ? 'Стан модерації виправлено.' : 'Перевірку завершено.', 'success');
            if (apply) await loadSnapshot();
        } catch (err) {
            console.error('Guardian repair failed', err);
            setStatus(err.message || 'Не вдалося виправити модерацію', 'error');
        } finally {
            state.requeueing = null;
            if (button) button.disabled = false;
        }
    }

    function bindEvents() {
        $('guardianOpsRefreshBtn')?.addEventListener('click', loadSnapshot);
        $('guardianRepairPreviewBtn')?.addEventListener('click', event => reconcileUser(false, event.currentTarget));
        $('guardianRepairApplyBtn')?.addEventListener('click', event => reconcileUser(true, event.currentTarget));
        if (typeof bindLogoutButton === 'function') bindLogoutButton();

        document.querySelectorAll('[data-ops-filter]').forEach(btn => {
            btn.addEventListener('click', () => {
                state.filter = btn.dataset.opsFilter || 'attention';
                document.querySelectorAll('[data-ops-filter]').forEach(other => {
                    other.classList.toggle('active', other === btn);
                    other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
                });
                if (state.snapshot) renderSnapshot(state.snapshot);
            });
        });

        document.addEventListener('click', (event) => {
            const button = event.target.closest('[data-requeue-kind][data-requeue-id]');
            if (!button) return;
            requeue(button.dataset.requeueKind, button.dataset.requeueId, button);
        });

        document.querySelectorAll('.modal-close').forEach(btn => {
            btn.addEventListener('click', () => btn.closest('.modal')?.classList.add('hidden'));
        });
    }

    async function initSession() {

        try {
            const user = await apiVerifyToken();
            if (!user) throw Object.assign(new Error('Invalid token'), { status: 401 });
            AppState.currentUser = user;
            const userEl = $('currentUser');
            if (userEl) userEl.textContent = user.name || user.username || '';
            if (typeof Sidebar !== 'undefined') {
                Sidebar.render('#sidebarLinks');
                Sidebar.initUserCard();
                if (typeof canAccessPage === 'function' && !canAccessPage('/guardian-ops')) {
                    window.location.href = '/dashboard';
                    return false;
                }
            }
            if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
            else if (typeof Sidebar !== 'undefined' && Sidebar.markShellReady) Sidebar.markShellReady();
            return true;
        } catch (err) {
            console.error('Guardian ops auth failed', err);
            if (typeof handleTransientAuthSessionBootstrap === 'function'
                && handleTransientAuthSessionBootstrap({ error: err, retry: () => window.location.reload(), containerId: 'main-content' })) {
                return false;
            }
            window.location.href = '/';
            return false;
        }
    }

    async function init() {
        bindEvents();
        const allowed = await initSession();
        if (!allowed) return;
        await loadSnapshot();
    }

    document.addEventListener('DOMContentLoaded', init);

    window.GuardianOpsPage = {
        init,
        renderSnapshot,
        _test: {
            escapeHtml,
            needsAttention,
            filteredEvents,
            state
        }
    };
})();
