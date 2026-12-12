/**
 * js/dashboard-widgets/signals.js — attention and sales widget renderers: «Швидка статистика» (quick_stats),
 * «Ризики подій» (event_risk_summary), «Сповіщення» (alerts), «Що потребує уваги» (exceptions),
 * «Ліди на етапі «Нові»» (leads_new) and «Воронка» (funnel), plus the funnel link/label helpers.
 */
(function initDashboardSignalWidgets(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const { escapeHtml, formatCurrency, scopedApiUrl, hrefWithParams, formatPeriodLabel, formatBusinessScopeLabel } = DW.util;

    // Lead stage names come from js/lead-dictionary.js (L-13); only keys outside it live here.
    const FUNNEL_STAGE_LABELS = Object.freeze({
        booked: 'Заброньовано'
    });

    function funnelHref(stage = null, options = {}) {
        const baseHref = stage?.href || '/sales-funnel';
        let stageKey = '';
        if (stage && typeof stage === 'object') {
            stageKey = String(stage.stage || stage.pipelineStage || '').trim();
            if (!stageKey && stage.href) {
                try {
                    const url = new URL(stage.href, global.location.origin || 'https://eventgenix.local');
                    stageKey = String(url.searchParams.get('pipeline_stage') || '').trim();
                } catch {}
            }
        } else {
            stageKey = String(stage || '').trim();
        }
        return scopedApiUrl(hrefWithParams(baseHref, {
            view: 'kanban',
            lead_type: 'quality',
            pipeline_stage: stageKey,
            attention: options.attention || '',
            lifecycle: 'active'
        }));
    }

    function funnelStageLabel(stage = null) {
        const dictionary = global.LeadDictionary || null;
        const stageKey = String(stage?.stage || stage?.pipelineStage || stage?.key || '').trim();
        if (stageKey && dictionary?.stage(stageKey)) return dictionary.stageLabel(stageKey);
        if (stageKey && FUNNEL_STAGE_LABELS[stageKey]) return FUNNEL_STAGE_LABELS[stageKey];
        const rawLabel = String(stage?.label || '').trim();
        const normalizedRawLabel = rawLabel.toLowerCase().replace(/[_-]+/g, ' ');
        const rawKey = normalizedRawLabel.replace(/ /g, '_');
        if (rawKey && dictionary?.stage(rawKey)) return dictionary.stageLabel(rawKey);
        if (/[А-ЯҐЄІЇа-яґєії]/.test(rawLabel) && !/[_=]/.test(rawLabel)) return rawLabel;
        return 'Етап';
    }

    function renderCompactFunnelWidget(container, queue) {
        const funnel = queue?.meta?.funnelInsights || {};
        const partial = queue?.meta?.partial === true || (Array.isArray(queue?.meta?.sourceErrors) && queue.meta.sourceErrors.length > 0);
        if (partial) {
            container.innerHTML = `
                <div class="dashboard-funnel-compact empty is-partial">
                    <div>
                        <strong>Частина воронки недоступна</strong>
                        <span>Показники не оновлені повністю, тому не роблю висновок про спокійний день.</span>
                    </div>
                    <a class="dashboard-funnel-open" href="${escapeHtml(funnel.href || '/sales-funnel')}">Відкрити</a>
                </div>
            `;
            return;
        }
        const stages = Array.isArray(funnel.stages)
            ? funnel.stages
                .filter(stage => Number(stage.total || 0) > 0)
                .sort((a, b) => {
                    const waitingDiff = Number(b.waitingAction || 0) - Number(a.waitingAction || 0);
                    return waitingDiff || Number(b.total || 0) - Number(a.total || 0);
                })
                .slice(0, 4)
            : [];
        const total = Number(funnel.total || 0);
        const waitingAction = Number(funnel.waitingAction || 0);
        const hotStage = funnel.hotStage || stages.find(stage => Number(stage.waitingAction || 0) > 0) || stages[0] || null;
        const hiddenCount = Math.max(0, (Array.isArray(funnel.stages) ? funnel.stages.filter(stage => Number(stage.total || 0) > 0).length : 0) - stages.length);

        if (!total && !stages.length) {
            container.innerHTML = `
                <div class="dashboard-funnel-compact empty">
                    <div>
                        <strong>Воронка спокійна</strong>
                        <span>Немає лідів, які чекають дії.</span>
                    </div>
                    <a class="dashboard-funnel-open" href="${escapeHtml(funnel.href || '/sales-funnel')}">Відкрити</a>
                </div>
            `;
            return;
        }

        const stageChips = stages.map(stage => {
            const waiting = Number(stage.waitingAction || 0);
            const count = Number(stage.total || 0);
            const href = funnelHref(stage);
            const attentionHref = funnelHref(stage, { attention: 'stale_contact_48h' });
            return `
                <a class="dashboard-funnel-stage-chip${waiting > 0 ? ' needs-action' : ''}" href="${escapeHtml(waiting > 0 ? attentionHref : href)}" title="${waiting > 0 ? 'Без контакту понад 48 год' : 'Усі активні ліди етапу'}">
                    <span>${escapeHtml(funnelStageLabel(stage))}</span>
                    <strong>${waiting > 0 ? waiting : count}</strong>${waiting > 0 ? '<small>без контакту</small>' : ''}
                </a>
            `;
        }).join('');
        const allFunnelHref = funnelHref(null);
        const waitingHref = funnelHref(null, { attention: 'stale_contact_48h' });
        const hotStageHref = hotStage ? funnelHref(hotStage) : allFunnelHref;

        container.innerHTML = `
            <div class="dashboard-funnel-compact">
                <div class="dashboard-funnel-metrics-row">
                    <a class="dashboard-funnel-metric" href="${escapeHtml(allFunnelHref)}">
                        <strong>${total}</strong>
                        <span>активних</span>
                    </a>
                    <a class="dashboard-funnel-metric ${waitingAction > 0 ? 'warning' : ''}" href="${escapeHtml(waitingHref)}">
                        <strong>${waitingAction}</strong>
                        <span>без контакту 48 год</span>
                    </a>
                    <a class="dashboard-funnel-metric subtle" href="${escapeHtml(hotStageHref)}">
                        <strong>${escapeHtml(hotStage ? funnelStageLabel(hotStage) : 'без етапу')}</strong>
                        <span>гарячий етап</span>
                    </a>
                </div>
                <div class="dashboard-funnel-stages">
                    ${stageChips}
                    ${hiddenCount ? `<span class="dashboard-funnel-stage-chip muted">+${hiddenCount} ще</span>` : ''}
                </div>
                <div class="dashboard-funnel-footer">
                    <span>${waitingAction > 0 ? 'Потрібна дія по лідах' : 'Немає критичної черги'}</span>
                    <a class="dashboard-funnel-open" href="${escapeHtml(allFunnelHref)}">Відкрити</a>
                </div>
            </div>
        `;
    }

    function renderQuickStats(container, data) {
        const meta = data.meta || {};
        const period = meta.period || {};
        const periodText = `${formatPeriodLabel(period)} · ${formatBusinessScopeLabel(meta)}`;
        const coldLeads = Number(data.coldLeads || 0);
        const revenueStat = DW.access.canViewRevenue() ? `
                <div class="stat-item" title="Вартість підтверджених бронювань">
                    <div class="stat-value">${formatCurrency(data.revenueToday)} ₴</div>
                    <div class="stat-label">Вартість підтверджених бронювань</div>
                </div>` : '';
        container.innerHTML = `
            <div class="stats-grid">
                <div class="stat-item">
                    <div class="stat-value">${data.bookingsToday || 0}</div>
                    <div class="stat-label">Бронювань</div>
                </div>
                <div class="stat-item">
                    <div class="stat-value">${data.activeTasks || 0}</div>
                    <div class="stat-label">Задачі в роботі</div>
                </div>
                ${revenueStat}
            </div>
            <div class="dashboard-widget-footnote">${escapeHtml(periodText)} · Без контакту понад 48 год: ${coldLeads}</div>
        `;
    }

    function renderEventRiskSummary(container, data) {
        const cards = Array.isArray(data.cards) ? data.cards : [];
        if (!cards.length) {
            container.innerHTML = '<div class="widget-empty">Немає доступних сигналів ризику подій</div>';
            return;
        }
        const html = cards.map(card => {
            const count = Number(card.count || 0);
            const tone = card.kind === 'late_preliminary' && count > 0
                ? 'critical'
                : (count > 0 ? 'warning' : 'quiet');
            return `
                <a class="event-risk-card ${tone}" href="${escapeHtml(card.href || '/tasks')}" title="${escapeHtml(card.why || '')}">
                    <span>${escapeHtml(card.label || card.key || 'Ризик')}</span>
                    <strong>${count}</strong>
                </a>
            `;
        }).join('');
        container.innerHTML = `
            <div class="event-risk-summary-grid">${html}</div>
            <p class="event-risk-summary-note">
                Підтвердження, підготовка і ресурси показані окремо. Подія, що скоро почнеться, є сигналом для перевірки часу, а не оцінкою готовності бронювання.
            </p>
        `;
    }

    function renderAlerts(container, data) {
        if (!data.alerts || data.alerts.length === 0) {
            container.innerHTML = '<div class="widget-empty">✅ Все в порядку</div>';
            return;
        }
        const DEFAULT_LINKS = { warning: '/tasks', info: '/', critical: '/finance' };
        const items = data.alerts.map(a => {
            const typeCls = a.level === 'critical' ? 'alert-critical' : a.level === 'warning' ? 'alert-warning' : 'alert-info';
            const link = a.link || DEFAULT_LINKS[a.level] || '/dashboard';
            return `<a href="${link}" class="dash-alert-item ${typeCls}" title="Перейти →">
                <span class="dash-alert-icon">${a.icon || '🔔'}</span>
                <span class="dash-alert-text">${escapeHtml(a.title)}</span>
                <span class="dash-alert-arrow">›</span>
            </a>`;
        }).join('');
        container.innerHTML = items;
    }

    function renderExceptions(container, data) {
        if (!data.exceptions || data.exceptions.length === 0) {
            container.innerHTML = '<div class="widget-empty">У доступних перевірках винятків немає</div>';
            return;
        }
        const catLabels = {
            conflicts: '💥 Конфлікти', noAnimator: '🎭 Без аніматора',
            overduePrep: '⏰ Підготовка', detractors: '😞 NPS',
            cleaningSLA: '🧹 Прибирання', unconfirmedLate: '🔴 Не підтверджено'
        };
        // Category summary bar
        const cats = data.categories || {};
        const summaryParts = Object.entries(cats)
            .filter(([, v]) => v > 0)
            .map(([k, v]) => `<span class="exc-cat-badge" title="${catLabels[k] || k}">${(catLabels[k] || k).split(' ')[0]} ${v}</span>`)
            .join('');
        const summary = summaryParts ? `<div class="exc-summary">${summaryParts}</div>` : '';

        const items = data.exceptions.slice(0, 4).map(e => {
            const lvlCls = e.level === 'critical' ? 'alert-critical' : e.level === 'warning' ? 'alert-warning' : 'alert-info';
            const link = e.link || '/';
            return `<a href="${link}" class="dash-alert-item ${lvlCls}" title="${escapeHtml(e.action?.prompt || '')}">
                <span class="dash-alert-icon">${e.icon || '⚠️'}</span>
                <span class="dash-alert-text">${escapeHtml(e.title)}</span>
                <span class="dash-alert-arrow">›</span>
            </a>`;
        }).join('');
        container.innerHTML = summary + items;
    }

    function renderLeadsNew(container, data) {
        if (!data.leads || data.leads.length === 0) {
            container.innerHTML = '<div class="widget-empty">На етапі «Нові» немає лідів</div>';
            return;
        }
        const sourceColors = { telegram: '#0088cc', facebook: '#1877F2', instagram: '#E4405F', viber: '#7360F2', website: '#38A169', phone: '#DD6B20' };
        const items = data.leads.slice(0, 3).map(l => {
            const color = sourceColors[l.source] || '#718096';
            const date = new Date(l.created_at).toLocaleDateString('uk-UA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
            const leadId = l.id || l.lead_id || l.leadId;
            const href = scopedApiUrl(leadId ? `/sales-funnel?lead=${encodeURIComponent(leadId)}` : '/sales-funnel');
            const name = l.name || 'Без імені';
            return `<a class="widget-lead-item" href="${escapeHtml(href)}" aria-label="Відкрити лід ${escapeHtml(name)}">
                <div class="lead-source-dot" style="background:${color}" title="${escapeHtml(l.source || '')}"></div>
                <div class="lead-info">
                    <div class="lead-name">${escapeHtml(name)}</div>
                    <div class="lead-meta">${escapeHtml(l.phone || '')} · ${date}</div>
                </div>
            </a>`;
        }).join('');
        container.innerHTML = `<div class="widget-lead-list">${items}</div><div class="widget-footer"><a href="${escapeHtml(funnelHref('new'))}">Усі на етапі «Нові»${data.total != null ? ' · ' + Number(data.total) : ''} →</a></div>`;
    }

    DW.registry.register('quick_stats', renderQuickStats, { family: 'signals', title: 'Швидка статистика' });
    DW.registry.register('alerts', renderAlerts, { family: 'signals', title: 'Сповіщення' });
    DW.registry.register('event_risk_summary', renderEventRiskSummary, { family: 'signals', title: 'Ризики подій' });
    DW.registry.register('exceptions', renderExceptions, { family: 'signals', title: 'Що потребує уваги' });
    DW.registry.register('leads_new', renderLeadsNew, { family: 'signals', title: 'Ліди на етапі «Нові»' });
    DW.registry.register('funnel', renderCompactFunnelWidget, { family: 'signals', title: 'Воронка' });

    DW.signals = Object.freeze({
        FUNNEL_STAGE_LABELS,
        funnelHref,
        funnelStageLabel,
        renderCompactFunnelWidget,
        renderQuickStats,
        renderEventRiskSummary,
        renderAlerts,
        renderExceptions,
        renderLeadsNew
    });
})(typeof window !== 'undefined' ? window : globalThis);
