/**
 * js/dashboard-widgets/money.js — booking-value widget renderers: «Фінанси сьогодні» (finance_today),
 * «Звіти сьогодні» (reports_today), «Вартість бронювань» (director_pnl). Each one renders nothing
 * without the real `view_revenue` capability.
 */
(function initDashboardMoneyWidgets(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const { formatCurrency, escapeHtml } = DW.util;
    const ui = DW.ui;
    const VALUE_NOTE = 'Сума цін бронювань. Фактичні оплати та прибуток тут не обчислюються.';

    function money(value) {
        const text = formatCurrency(value);
        return text === '—' ? text : `${escapeHtml(text)} ₴`;
    }

    function renderFinanceToday(container, data) {
        if (!DW.access.canViewRevenue()) { container.innerHTML = ''; return; }
        const amount = data.bookingValue ?? data.revenue;
        container.innerHTML = `<div class="dw-stats">
                ${ui.stat({ valueHtml: money(amount), label: 'Вартість підтверджених бронювань' })}
                ${ui.stat({ value: data.bookings ?? '—', label: 'Бронювань сьогодні' })}
            </div>
            <p class="dw-note">${escapeHtml(VALUE_NOTE)}</p>`;
    }

    function compactAmount(value) {
        const number = Number(value || 0);
        if (Math.abs(number) >= 1000) return (number / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
        return String(Math.round(number));
    }

    function renderReportsToday(container, data) {
        if (!DW.access.canViewRevenue()) { container.innerHTML = ''; return; }
        container.innerHTML = `<div class="dw-stats">
                ${ui.stat({ value: `${compactAmount(data.income)} ₴`, label: 'Доходи', tone: 'ok', title: `${formatCurrency(data.income || 0)} ₴` })}
                ${ui.stat({ value: `${compactAmount(data.expense)} ₴`, label: 'Витрати', title: `${formatCurrency(data.expense || 0)} ₴` })}
                ${ui.stat({ value: Number(data.newCount || 0), label: 'Нових звітів' })}
            </div>${ui.footer({ href: '/reports', label: 'Фінзвіти команди →' })}`;
    }

    function renderDirectorPnl(container, data) {
        if (!DW.access.canViewRevenue()) { container.innerHTML = ''; return; }
        container.innerHTML = `<p class="dw-note">Вартість підтверджених бронювань</p>
            <div class="dw-stats">
                ${ui.stat({ valueHtml: money(data.week?.bookingValue ?? data.week?.revenue), label: 'Цей тиждень' })}
                ${ui.stat({ valueHtml: money(data.month?.bookingValue ?? data.month?.revenue), label: 'Цей місяць' })}
            </div>
            <p class="dw-note">За цінами бронювань. Фактичні оплати та прибуток тут не обчислюються.</p>
            ${ui.footer({ href: '/finance', label: 'Фінанси →' })}`;
    }

    DW.registry.register('finance_today', renderFinanceToday, { family: 'money', title: 'Фінанси сьогодні' });
    DW.registry.register('reports_today', renderReportsToday, { family: 'money', title: 'Звіти сьогодні' });
    DW.registry.register('director_pnl', renderDirectorPnl, { family: 'money', title: 'Вартість бронювань' });

    DW.money = Object.freeze({
        renderFinanceToday,
        renderReportsToday,
        renderDirectorPnl
    });
})(typeof window !== 'undefined' ? window : globalThis);
