/**
 * js/dashboard-widgets/ambient.js — ambient widget renderers: «Погода» (weather), «Курси валют» (currency)
 * and the legacy «Оголошення» (announcements) until the team-announcements stream replaces it.
 */
(function initDashboardAmbientWidgets(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const { escapeHtml, icon } = DW.util;
    const ui = DW.ui;

    // WMO weather codes → the shared icon set (no emoji, D-24).
    function weatherIconName(code) {
        const value = Number(code);
        if (value === 0 || value === 1) return 'sun';
        if (value === 2 || value === 3) return 'cloud';
        if (value === 45 || value === 48) return 'fog';
        if ([71, 73, 75, 77, 85, 86].includes(value)) return 'snow';
        if (value >= 95) return 'storm';
        if ((value >= 51 && value <= 67) || (value >= 80 && value <= 82)) return 'rain';
        return 'cloud';
    }

    function renderWeather(container, data) {
        if (data.error) {
            container.innerHTML = ui.empty(String(data.error), { icon: 'cloud' });
            return;
        }
        const temperature = Math.round(Number(data.temperature || 0));
        container.innerHTML = `
            <div class="dw-ambient">
                <span class="dw-ambient__icon">${icon(weatherIconName(data.weatherCode), { size: 36 })}</span>
                <div>
                    <div class="dw-ambient__value">${temperature}°</div>
                    <div class="dw-row__meta"><span>${escapeHtml(data.city || 'Київ')}</span><span>${icon('wind', { size: 12 })}</span><span>Вітер ${escapeHtml(String(data.windSpeed || 0))} км/г</span></div>
                </div>
            </div>
        `;
    }

    function rate(value) {
        const number = Number(value);
        return Number.isFinite(number) && number > 0 ? number.toFixed(2) : '—';
    }

    function renderCurrency(container, data) {
        if (data.error) {
            container.innerHTML = ui.empty(String(data.error), { icon: 'cash' });
            return;
        }
        container.innerHTML = `<div class="dw-stats">
                ${ui.stat({ valueHtml: `${rate(data.usd)} <small>₴</small>`, label: 'USD' })}
                ${ui.stat({ valueHtml: `${rate(data.eur)} <small>₴</small>`, label: 'EUR' })}
            </div>`;
    }

    function renderAnnouncements(container, data) {
        if (!data.announcements || data.announcements.length === 0) {
            container.innerHTML = '<div class="widget-empty">Немає оголошень</div>';
            return;
        }

        const items = data.announcements.map(a => {
            const priorityCls = a.priority === 'high' ? 'high' : '';
            const date = new Date(a.created_at).toLocaleDateString('uk-UA', { day: 'numeric', month: 'short' });
            return `<div class="announcement-item ${priorityCls}">
                <div class="announcement-title">${escapeHtml(a.title || '')}</div>
                <div class="announcement-content">${escapeHtml(a.content || '')}</div>
                <div class="announcement-meta">${date} · ${escapeHtml(a.author_name || '')}</div>
            </div>`;
        }).join('');

        container.innerHTML = items;
    }

    DW.registry.register('weather', renderWeather, { family: 'ambient', title: 'Погода' });
    DW.registry.register('currency', renderCurrency, { family: 'ambient', title: 'Курси валют' });
    DW.registry.register('announcements', renderAnnouncements, { family: 'ambient', title: 'Оголошення' });

    DW.ambient = Object.freeze({
        weatherIconName,
        renderWeather,
        renderCurrency,
        renderAnnouncements
    });
})(typeof window !== 'undefined' ? window : globalThis);
