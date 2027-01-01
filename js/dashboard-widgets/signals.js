/**
 * js/dashboard-widgets/signals.js — attention and sales widget renderers: «Швидка статистика» (quick_stats),
 * «Ризики подій» (event_risk_summary), «Сповіщення» (alerts), «Що потребує уваги» (exceptions),
 * «Ліди на етапі «Нові»» (leads_new) and «Воронка» (funnel), plus the funnel link/label helpers.
 * Attention rows come from the shared server builders (D-11) and every href passes the relative-URL
 * guard before it is escaped (D-27).
 */
(function initDashboardSignalWidgets(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const { escapeHtml, formatCurrency, scopedApiUrl, hrefWithParams, formatPeriodLabel, formatBusinessScopeLabel, icon, safeHref } = DW.util;
    const ui = DW.ui;
    const ALERT_ROW_LIMIT = 6;
    const EXCEPTION_ROW_LIMIT = 4;
    const LEAD_ROW_LIMIT = 3;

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
        // D-14: the server sends the funnel at the top level; meta.funnelInsights is the deprecated mirror.
        const funnel = queue?.funnelInsights || queue?.meta?.funnelInsights || {};
        const partial = queue?.meta?.partial === true || (Array.isArray(queue?.meta?.sourceErrors) && queue.meta.sourceErrors.length > 0);
        if (partial) {
            container.innerHTML = `
                <div class="dashboard-funnel-compact empty is-partial">
                    <div>
                        <strong>Частина воронки недоступна</strong>
                        <span>Показники не оновлені повністю, тому не роблю висновок про спокійний день.</span>
                    </div>
                    <a class="dashboard-funnel-open" href="${escapeHtml(safeHref(funnel.href, '/sales-funnel'))}">Відкрити</a>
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
                    <a class="dashboard-funnel-open" href="${escapeHtml(safeHref(funnel.href, '/sales-funnel'))}">Відкрити</a>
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

    function counter(value) {
        return value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value);
    }

    // D-11: one KPI strip with the shared signal definitions; each number links to its list.
    function renderQuickStats(container, data) {
        const meta = data.meta || {};
        const links = data.links || {};
        const period = meta.period || {};
        const periodText = `${formatPeriodLabel(period)} · ${formatBusinessScopeLabel(meta)}`;
        const coldLeads = Number(data.coldLeads || 0);
        const overdue = counter(data.overdueTasks);
        const unconfirmed = counter(data.unconfirmedBookings);
        const tiles = [
            ui.stat({ value: Number(data.bookingsToday || 0), label: 'Бронювань', href: links.bookingsToday }),
            ui.stat({ value: Number(data.activeTasks || 0), label: 'Задачі в роботі', href: links.activeTasks }),
            overdue === null ? '' : ui.stat({ value: overdue, label: 'Прострочені задачі', href: links.overdueTasks, tone: overdue > 0 ? 'danger' : '' }),
            unconfirmed === null ? '' : ui.stat({ value: unconfirmed, label: 'Непідтверджені', href: links.unconfirmedBookings, tone: unconfirmed > 0 ? 'warning' : '' }),
            DW.access.canViewRevenue()
                ? ui.stat({ valueHtml: `${escapeHtml(formatCurrency(data.revenueToday))} ₴`, label: 'Вартість підтверджених бронювань', title: 'Сума цін підтверджених бронювань; не оплати і не прибуток' })
                : ''
        ].filter(Boolean);
        container.innerHTML = `
            <div class="dw-stats">${tiles.join('')}</div>
            <p class="dw-note">${escapeHtml(periodText)} · Без контакту понад 48 год: ${coldLeads}</p>
        `;
    }

    function riskTone(card = {}) {
        const count = Number(card.count || 0);
        if (card.kind === 'late_preliminary' && count > 0) return 'danger';
        return count > 0 ? 'warning' : '';
    }

    function renderEventRiskSummary(container, data) {
        const cards = Array.isArray(data.cards) ? data.cards : [];
        if (!cards.length) {
            container.innerHTML = ui.empty('Немає доступних сигналів ризику подій.');
            return;
        }
        const note = 'Підтвердження, підготовка і ресурси показані окремо. Подія, що скоро почнеться, є сигналом для перевірки часу, а не оцінкою готовності бронювання.';
        const tiles = cards.map(card => ui.stat({
            value: Number(card.count || 0),
            label: card.label || card.key || 'Ризик',
            href: safeHref(card.href, '/tasks'),
            tone: riskTone(card),
            title: card.why || ''
        }));
        // D-26: the explanation is an info tooltip, not a permanent paragraph.
        container.innerHTML = `<div class="dw-stats">${tiles.join('')}</div>
            <p class="dw-note"><span class="dw-row__meta" title="${escapeHtml(note)}">${icon('info', { size: 14 })}<span>Як читати ризики</span></span></p>`;
    }

    const LEVEL_TONES = Object.freeze({ critical: 'danger', warning: 'warning', info: 'info' });
    const SIGNAL_ICONS = Object.freeze({
        overdue_task: 'clock', urgent_task: 'alert', booking_task_review: 'task', unconfirmed_booking: 'calendar',
        low_stock: 'box', cold_leads: 'funnel', cash_shift: 'cash', control_completion: 'check',
        conflict: 'alert', no_animator: 'users', prep_overdue: 'clock', detractor: 'frown',
        cleaning_sla: 'broom', late_unconfirmed: 'calendar', hr_reminder: 'user'
    });

    function signalLook(item = {}) {
        const tone = LEVEL_TONES[item.level] || 'info';
        return { tone, icon: SIGNAL_ICONS[item.type] || (tone === 'danger' ? 'alert' : 'info') };
    }

    function signalRow(item = {}, fallbackHref = '/dashboard') {
        const { tone, icon } = signalLook(item);
        return ui.row({
            href: item.href || item.link || fallbackHref,
            fallbackHref,
            icon,
            tone,
            title: item.title || 'Сигнал',
            meta: [item.owner ? `Відповідальний: ${item.owner}` : ''],
            label: item.title || 'Сигнал'
        });
    }

    const ALERT_COUNT_LABELS = Object.freeze({
        overdueTasks: 'Прострочені задачі',
        unconfirmedBookings: 'Непідтверджені',
        lowStockItems: 'Мало на складі',
        coldLeads: 'Ліди без відповіді'
    });

    // «Увага» (D-11): counters with one definition each, then the items, each with its own link.
    function renderAlerts(container, data) {
        const alerts = Array.isArray(data.alerts) ? data.alerts : [];
        const counts = data.counts || {};
        const chips = Object.entries(ALERT_COUNT_LABELS)
            .map(([key, label]) => [label, counter(counts[key])])
            .filter(([, value]) => value)
            .map(([label, value]) => `<li><span class="dw-chip" data-tone="warning">${escapeHtml(label)} <strong>${value}</strong></span></li>`)
            .join('');
        if (!alerts.length) {
            container.innerHTML = ui.empty(data.meta?.partial
                ? 'У доступних джерелах термінових сигналів немає.'
                : 'Усе в порядку: термінових сигналів немає.');
            return;
        }
        const rows = alerts.slice(0, ALERT_ROW_LIMIT).map(item => signalRow(item, '/dashboard'));
        const more = Math.max(0, Number(data.total ?? alerts.length) - rows.length);
        container.innerHTML = (chips ? `<ul class="dw-chips" aria-label="Лічильники уваги">${chips}</ul>` : '')
            + ui.list(rows, { label: 'Сповіщення' })
            + (more ? ui.footer({ note: `Ще ${more} — усього ${rows.length + more}` }) : '');
    }

    const EXCEPTION_LABELS = Object.freeze({
        conflicts: 'Конфлікти', noAnimator: 'Без аніматора', overduePrep: 'Підготовка',
        detractors: 'Незадоволені', cleaningSLA: 'Прибирання', unconfirmedLate: 'Не підтверджено'
    });

    function renderExceptions(container, data) {
        const exceptions = Array.isArray(data.exceptions) ? data.exceptions : [];
        if (!exceptions.length) {
            container.innerHTML = ui.empty('У доступних перевірках винятків немає.');
            return;
        }
        const chips = Object.entries(data.categories || {})
            .filter(([, value]) => Number(value) > 0)
            .map(([key, value]) => `<li><span class="dw-chip">${escapeHtml(EXCEPTION_LABELS[key] || key)} <strong>${Number(value)}</strong></span></li>`)
            .join('');
        const rows = exceptions.slice(0, EXCEPTION_ROW_LIMIT).map(item => signalRow(item, '/'));
        const total = Number(data.count ?? exceptions.length);
        container.innerHTML = (chips ? `<ul class="dw-chips" aria-label="Категорії">${chips}</ul>` : '')
            + ui.list(rows, { label: 'Що потребує уваги' })
            + (total > rows.length ? ui.footer({ note: `Ще ${total - rows.length} у перевірках` }) : '');
    }

    const LEAD_AGE_TONES = Object.freeze({ today: 'ok', fresh: '', cold: 'warning', stale: 'danger', unknown: '' });
    const LEAD_AGE_LABELS = Object.freeze({ today: 'сьогодні', fresh: 'до 48 год', cold: '48 год+ без відповіді', stale: 'застарілі', unknown: 'без дати' });
    const LEAD_SOURCE_ICONS = Object.freeze({
        telegram: 'message', viber: 'message', whatsapp: 'message', chat: 'message', instagram: 'camera',
        facebook: 'globe', website: 'globe', site: 'globe', phone: 'phone', call: 'phone'
    });
    const LEAD_SOURCE_LABELS = Object.freeze({
        telegram: 'Telegram', viber: 'Viber', whatsapp: 'WhatsApp', instagram: 'Instagram', facebook: 'Facebook',
        website: 'Сайт', site: 'Сайт', phone: 'Телефон', call: 'Телефон', chat: 'Чат'
    });

    // D-17: age bucket and source channel; the payload carries no phone numbers.
    function renderLeadsNew(container, data) {
        const leads = Array.isArray(data.leads) ? data.leads : [];
        const footerHref = data.href || funnelHref('new');
        if (!leads.length) {
            container.innerHTML = ui.empty('На етапі «Нові» немає лідів.') + ui.footer({ href: footerHref, label: 'Воронка →' });
            return;
        }
        const coldCount = Number(data.coldCount || 0);
        const staleCount = Number(data.staleCount || 0);
        const summary = coldCount || staleCount
            ? `<ul class="dw-chips" aria-label="Вік лідів">${coldCount ? `<li><span class="dw-chip" data-tone="warning">Без відповіді 48 год+ <strong>${coldCount}</strong></span></li>` : ''}${staleCount ? `<li><span class="dw-chip" data-tone="danger">Застарілі <strong>${staleCount}</strong></span></li>` : ''}</ul>`
            : '';
        const rows = leads.slice(0, LEAD_ROW_LIMIT).map(l => {
            const channel = String(l.sourceChannel || l.source || '').trim().toLowerCase();
            const leadId = l.id || l.lead_id || l.leadId;
            const href = l.href || scopedApiUrl(leadId ? `/sales-funnel?lead=${encodeURIComponent(leadId)}` : '/sales-funnel');
            const name = l.name || 'Без імені';
            const bucket = String(l.ageBucket || 'unknown');
            const created = l.created_at ? new Date(l.created_at) : null;
            const date = created && !Number.isNaN(created.getTime())
                ? created.toLocaleDateString('uk-UA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
                : '';
            const sourceLabel = LEAD_SOURCE_LABELS[channel] || (channel ? channel : 'Джерело невідоме');
            return ui.row({
                href,
                fallbackHref: '/sales-funnel',
                icon: LEAD_SOURCE_ICONS[channel] || 'user',
                titleHtml: `<span class="dw-row__title">${escapeHtml(name)}</span>`,
                metaHtml: `<span class="dw-row__meta">${ui.badge(l.ageLabel || LEAD_AGE_LABELS[bucket] || bucket, LEAD_AGE_TONES[bucket] || '')}<span>${escapeHtml(sourceLabel)}</span>${date ? `<span>${escapeHtml(date)}</span>` : ''}</span>`,
                label: `Відкрити лід ${name}`
            });
        });
        const total = data.total != null ? Number(data.total) : leads.length;
        container.innerHTML = summary + ui.list(rows, { label: 'Нові ліди' })
            + ui.footer({ href: footerHref, label: `Усі на етапі «Нові»${data.total != null ? ' · ' + total : ''} →`, moreCount: 0 });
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
        signalLook,
        renderCompactFunnelWidget,
        renderQuickStats,
        renderEventRiskSummary,
        renderAlerts,
        renderExceptions,
        renderLeadsNew
    });
})(typeof window !== 'undefined' ? window : globalThis);
