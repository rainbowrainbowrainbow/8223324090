/**
 * js/dashboard-widgets/ambient.js — ambient widget renderers: «Погода» (weather), «Курси валют» (currency)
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
            </div>${data.stale ? ui.footer({ note: 'Банк не відповідає — показано останній відомий курс.' }) : ''}`;
    }

    DW.registry.register('weather', renderWeather, { family: 'ambient', title: 'Погода' });
    DW.registry.register('currency', renderCurrency, { family: 'ambient', title: 'Курси валют' });

    DW.ambient = Object.freeze({
        weatherIconName,
        renderWeather,
        renderCurrency
    });
})(typeof window !== 'undefined' ? window : globalThis);
