/**
 * js/dashboard-widgets/money.js — booking-value widget renderers: «Фінанси сьогодні» (finance_today),
 * «Звіти сьогодні» (reports_today), «Вартість бронювань» (director_pnl). Each one renders nothing
 * without the real `view_revenue` capability.
 */
(function initDashboardMoneyWidgets(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const { formatCurrency } = DW.util;

    function renderFinanceToday(container, data) {
        if (!DW.access.canViewRevenue()) { container.innerHTML = ''; return; }
        const amount = data.bookingValue ?? data.revenue;
        container.innerHTML = '<div class="stats-grid"><div class="stat-item"><div class="stat-value">' + formatCurrency(amount)
            + '</div><div class="stat-label">Вартість підтверджених бронювань · ₴</div></div>'
            + '<div class="stat-item"><div class="stat-value">' + (data.bookings ?? '—')
            + '</div><div class="stat-label">Бронювань сьогодні</div></div></div>'
            + '<p class="dashboard-widget-footnote">Сума цін бронювань. Фактичні оплати та прибуток тут не обчислюються.</p>';
    }

    function renderReportsToday(container, data) {
        if (!DW.access.canViewRevenue()) {
            container.innerHTML = '';
            return;
        }
        const fmt = (v) => {
            if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
            return Math.round(v) + '';
        };
        container.innerHTML = `
            <div class="finance-today-grid">
                <div class="finance-stat revenue">
                    <div class="finance-stat-value">${fmt(data.income || 0)} ₴</div>
                    <div class="finance-stat-label">Доходи</div>
                </div>
                <div class="finance-stat expenses">
                    <div class="finance-stat-value">${fmt(data.expense || 0)} ₴</div>
                    <div class="finance-stat-label">Витрати</div>
                </div>
                <div class="finance-stat bookings">
                    <div class="finance-stat-value">${data.newCount || 0}</div>
                    <div class="finance-stat-label">Нових звітів</div>
                </div>
            </div>
            <a href="/reports" style="display:block;text-align:center;margin-top:8px;font-size:12px;color:var(--primary);font-weight:700;text-decoration:none">
                Відкрити звіти →
            </a>
        `;
    }

    // v39.10: Director P&L
    function renderDirectorPnl(container, data) {
        if (!DW.access.canViewRevenue()) { container.innerHTML = ''; return; }
        const period = (label, value) => '<div class="stat-item"><div class="stat-value">' + formatCurrency(value) + '</div><div class="stat-label">' + label + '</div></div>';
        container.innerHTML = '<p class="dashboard-widget-footnote">Вартість підтверджених бронювань · ₴</p><div class="stats-grid">'
            + period('Цей тиждень', data.week?.bookingValue ?? data.week?.revenue)
            + period('Цей місяць', data.month?.bookingValue ?? data.month?.revenue)
            + '</div><p class="dashboard-widget-footnote">За цінами бронювань. Фактичні оплати та прибуток тут не обчислюються.</p><div class="widget-footer"><a href="/finance">Фінанси →</a></div>';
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
