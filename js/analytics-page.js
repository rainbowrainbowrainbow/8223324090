/** Shared financial analytics chart renderers. */

function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ==========================================
// FORMATTING
// ==========================================

// Whole hryvnias stay short, a sum with kopecks always shows both digits: 4 320 ₴, 90,90 ₴.
function fmtMoney(amount) {
    const value = Number(amount) || 0;
    return value.toLocaleString('uk-UA', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 }) + ' ₴';
}

function fmtDate(dateStr) {
    if (!dateStr) return '—';
    const p = dateStr.split('-');
    return p.length === 3 ? `${p[2]}.${p[1]}.${p[0]}` : dateStr;
}

function fmtNum(n) {
    if (!n && n !== 0) return '0';
    return n.toLocaleString('uk-UA');
}

function fmtCompactMoney(amount) {
    const value = Number(amount) || 0;
    const abs = Math.abs(value);
    if (abs >= 1000000) return `${Math.round(value / 100000) / 10} млн ₴`;
    if (abs >= 1000) return `${Math.round(value / 100) / 10} тис ₴`;
    return fmtMoney(value);
}

function renderChartReadout(chartEl, chartId, items = []) {
    if (!chartEl) return;
    const container = chartEl.closest('.an-chart-container') || chartEl.parentElement;
    if (!container) return;
    container.querySelector(`.an-chart-readout[data-chart="${chartId}"]`)?.remove();
    const visibleItems = items.filter(Boolean);
    if (!visibleItems.length) return;
    const readout = document.createElement('div');
    readout.className = 'an-chart-readout';
    readout.dataset.chart = chartId;
    readout.innerHTML = visibleItems.map(item => `
        <span class="an-chart-readout-item">
            <b>${escapeHtml(item.label)}</b>
            <span>${escapeHtml(item.value)}</span>
        </span>
    `).join('');
    chartEl.insertAdjacentElement('afterend', readout);
}

function safeCssAccent(value, fallback = '#6366F1') {
    const color = String(value || '').trim();
    return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(color) ? color : fallback;
}

function growthBadge(pct) {
    if (pct > 0) return `<span class="an-growth up">▲ ${pct}%</span>`;
    if (pct < 0) return `<span class="an-growth down">▼ ${Math.abs(pct)}%</span>`;
    return `<span class="an-growth flat">— 0%</span>`;
}

// ==========================================
// RENDER — KPI CARDS
// ==========================================

function renderKPIs(data) {
    const el = document.getElementById('kpiGrid');
    if (!data) { el.innerHTML = ''; return; }

    const b = data.bookings || {};
    const f = data.finance || {};
    const c = data.customers || {};
    const h = data.hr || {};

    el.innerHTML = `
        <div class="an-kpi-card green">
            <div class="an-kpi-label">Виручка бронювань</div>
            <div class="an-kpi-value">${fmtMoney(b.revenue)}</div>
            <div class="an-kpi-sub">
                ${growthBadge(b.revenueGrowth)}
                <span class="an-kpi-prev">vs ${fmtMoney(b.prevRevenue)}</span>
            </div>
        </div>
        <div class="an-kpi-card blue">
            <div class="an-kpi-label">Бронювань</div>
            <div class="an-kpi-value">${fmtNum(b.total)}</div>
            <div class="an-kpi-sub">
                ${growthBadge(b.countGrowth)}
                <span class="an-kpi-prev">${b.confirmed || 0} підтв / ${b.preliminary || 0} попер</span>
            </div>
        </div>
        <div class="an-kpi-card purple">
            <div class="an-kpi-label">Середній чек</div>
            <div class="an-kpi-value">${fmtMoney(b.avgCheck)}</div>
            <div class="an-kpi-sub">
                ${growthBadge(b.avgGrowth)}
            </div>
        </div>
        <div class="an-kpi-card orange">
            <div class="an-kpi-label">Проведено / витрати</div>
            <div class="an-kpi-value an-kpi-value--split">
                ${fmtMoney(f.income)}
                <span class="an-inline-divider">/</span>
                <span class="an-danger-text">${fmtMoney(f.expense)}</span>
            </div>
            <div class="an-kpi-sub">
                ${growthBadge(f.profitGrowth)}
                <span class="an-kpi-prev">Різниця: ${fmtMoney(f.profit)} · отримано ${fmtMoney(f.received || 0)}</span>
            </div>
        </div>
        <div class="an-kpi-card teal">
            <div class="an-kpi-label">Нових клієнтів</div>
            <div class="an-kpi-value">${fmtNum(c.newCustomers)}</div>
            <div class="an-kpi-sub">
                ${growthBadge(c.newGrowth)}
                <span class="an-kpi-prev">vs ${fmtNum(c.prevNew)}</span>
            </div>
        </div>
        <div class="an-kpi-card red">
            <div class="an-kpi-label">HR: годин / працівників</div>
            <div class="an-kpi-value an-kpi-value--split">
                ${h.totalHours || 0} <span class="an-inline-meta">год</span>
                <span class="an-inline-divider">/</span>
                ${h.activeStaff || 0} <span class="an-inline-meta">осіб</span>
            </div>
        </div>
    `;
}

// ==========================================
// RENDER — CHARTS
// ==========================================

function renderCharts(data) {
    const el = document.getElementById('chartsContent');
    if (!data) { el.innerHTML = ''; return; }

    el.innerHTML = `
        <div class="an-section">
            <h3 class="an-section-title">Графіки за період</h3>

            <div class="an-chart-container">
                <div class="an-chart-title">Доходи бронювань по днях</div>
                <div id="dailyBookingsChart" class="an-bar-chart"></div>
                <div class="an-legend">
                    <div class="an-legend-item"><div class="an-legend-dot an-legend-dot--success"></div> Виручка</div>
                    <div class="an-legend-item"><div class="an-legend-dot an-legend-dot--info"></div> Кількість</div>
                </div>
            </div>

            <div class="an-chart-container">
                <div class="an-chart-title">Фінансові потоки по днях</div>
                <div id="dailyFinanceChart" class="an-bar-chart"></div>
                <div class="an-legend">
                    <div class="an-legend-item"><div class="an-legend-dot an-legend-dot--success"></div> Проведено</div>
                    <div class="an-legend-item"><div class="an-legend-dot an-legend-dot--info"></div> Отримано</div>
                    <div class="an-legend-item"><div class="an-legend-dot an-legend-dot--danger"></div> Витрати</div>
                </div>
            </div>

            <div class="an-charts-row">
                <div class="an-chart-container">
                    <div class="an-chart-title">Топ-10 програм за виручкою</div>
                    <div id="topProgramsChart"></div>
                </div>
                <div class="an-chart-container">
                    <div class="an-chart-title">Кількість бронювань за днями тижня</div>
                    <div id="weekdayChart" class="an-bar-chart an-bar-chart--weekday"></div>
                </div>
            </div>

            <div class="an-charts-row">
                <div class="an-chart-container">
                    <div class="an-chart-title">Фінансові категорії</div>
                    <div id="finCatsChart"></div>
                </div>
                <div class="an-chart-container">
                    <div class="an-chart-title">Сегменти клієнтів</div>
                    <div id="segmentsChart"></div>
                </div>
            </div>
        </div>
    `;

    renderDailyBookingsChart(data.dailyBookings || []);
    renderDailyFinanceChart(data.dailyFinance || []);
    renderTopPrograms(data.topPrograms || []);
    renderWeekdayChart(data.weekdayLoad);
    renderFinCategories(data.financeCategories || []);
    renderSegments(data.customerSegments || {});
}

function renderDailyBookingsChart(daily) {
    const el = document.getElementById('dailyBookingsChart');
    if (!daily.length) {
        el.innerHTML = '<div class="an-empty-state">Немає даних</div>';
        renderChartReadout(el, 'dailyBookings', []);
        return;
    }
    const maxRev = Math.max(...daily.map(d => d.revenue), 1);
    const maxCnt = Math.max(...daily.map(d => d.count), 1);
    el.innerHTML = daily.map(d => {
        const revH = Math.max((d.revenue / maxRev) * 140, 2);
        const cntH = Math.max((d.count / maxCnt) * 140, 2);
        return `<div class="an-bar-group">
            <div class="an-bar-pair">
                <div class="an-bar green" style="height:${revH}px" title="${fmtMoney(d.revenue)}"></div>
                <div class="an-bar blue" style="height:${cntH}px" title="${d.count} бронювань"></div>
            </div>
            <div class="an-bar-label">${d.date.substring(8)}</div>
        </div>`;
    }).join('');
    renderChartReadout(el, 'dailyBookings', daily.map(d => ({
        label: fmtDayMonth(d.date),
        value: `${fmtCompactMoney(d.revenue)} / ${fmtNum(d.count)} бр.`
    })));
}

// '2026-12-30' → '30.12'
function fmtDayMonth(value) {
    const [, month, day] = String(value || '').slice(0, 10).split('-');
    return month && day ? `${day}.${month}` : '';
}

// The overview uses one signed scale for all three series. Keep the source rows intact.
function renderOverviewFlows(el, daily) {
    const series = [
        ['income', 'Проведено', 'success'],
        ['received', 'Отримано', 'info'],
        ['expense', 'Витрати', 'danger']
    ];
    const rows = daily.map(day => series.map(([key]) =>
        Number.isFinite(day[key]) ? day[key] : null
    ));
    const values = rows.flat().filter(value => value !== null);
    if (!values.length) {
        el.innerHTML = '<div class="an-empty-state">Немає даних</div>';
        return;
    }

    const low = Math.min(0, ...values);
    const high = Math.max(0, ...values);
    const target = (high - low || 1) / 4;
    const magnitude = 10 ** Math.floor(Math.log10(target));
    const step = [1, 2, 5, 10].find(n => n * magnitude >= target) * magnitude;
    const bottom = Math.floor(low / step);
    const top = Math.ceil(high / step) || (bottom ? 0 : 1);
    const position = tick => 100 * (tick - bottom) / (top - bottom);
    const ticks = Array.from({ length: top - bottom + 1 }, (_, i) => top - i);
    const axis = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 12 });
    const details = rows.map((row) => row.map((value, i) =>
        series[i][1] + ': ' + (value === null ? 'немає даних' : fmtMoney(value))
    ));

    el.innerHTML = `
        <div class="flow-unit">грн</div>
        <div class="flow-grid">
            <div class="flow-axis" aria-hidden="true">${ticks.map(tick => `
                <span style="--offset:${position(tick)}%">${axis.format(tick * step)}</span>
            `).join('')}</div>
            <div class="flow-plot">
                ${ticks.map(tick => `<i style="bottom:${position(tick)}%;opacity:${tick ? 0.16 : 0.65}"></i>`).join('')}
                <div class="flow-days" role="radiogroup" aria-label="Фінансові потоки по днях">
                    ${rows.map((row, index) => `
                        <label>
                            <input type="radio" name="overviewFlowDay" ${index ? '' : 'checked'}
                                aria-label="${escapeHtml(fmtDate(daily[index].date) + ', ' + details[index].join(', '))}">
                            <span class="flow-bars" aria-hidden="true">
                                ${row.map((value, i) => value === null ? '' : `
                                    <span class="an-legend-dot--${series[i][2]}" style="grid-column:${i + 1};
                                        bottom:${position(Math.min(0, value / step))}%;
                                        height:${100 * Math.abs(value / step) / (top - bottom)}%"></span>
                                `).join('')}
                            </span>
                            ${escapeHtml(fmtDayMonth(daily[index].date))}
                        </label>
                    `).join('')}
                </div>
            </div>
        </div>
        <div class="flow-detail" aria-hidden="true"></div>`;

    const detail = el.querySelector('.flow-detail');
    function showDay(index) {
        detail.innerHTML = `<strong>${escapeHtml(fmtDate(daily[index].date))}</strong>` +
            details[index].map((text, i) => `<span><i class="an-legend-dot an-legend-dot--${series[i][2]}"></i>${escapeHtml(text)}</span>`).join('');
    }
    showDay(0);
    el.querySelectorAll('input').forEach((input, index) => {
        input.onchange = () => showDay(index);
        input.onfocus = () => input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
}

function renderDailyFinanceChart(daily) {
    const el = document.getElementById('dailyFinanceChart');
    if (el.closest('.fa-overview-trend')) {
        renderOverviewFlows(el, daily);
        return;
    }
    if (!daily.length) {
        el.innerHTML = '<div class="an-empty-state">Немає даних</div>';
        renderChartReadout(el, 'dailyFinance', []);
        return;
    }
    const maxVal = Math.max(...daily.map(d => Math.max(d.income, d.expense, d.received || 0)), 1);
    el.innerHTML = daily.map(d => {
        const incH = Math.max((d.income / maxVal) * 140, 2);
        const recH = Math.max(((d.received || 0) / maxVal) * 140, 2);
        const expH = Math.max((d.expense / maxVal) * 140, 2);
        return `<div class="an-bar-group">
            <div class="an-bar-pair">
                <div class="an-bar green" style="height:${incH}px" title="Проведено: ${fmtMoney(d.income)}"></div>
                <div class="an-bar blue" style="height:${recH}px" title="Отримано: ${fmtMoney(d.received || 0)}"></div>
                <div class="an-bar red" style="height:${expH}px" title="Витрати: ${fmtMoney(d.expense)}"></div>
            </div>
            <div class="an-bar-label">${d.date.substring(8)}</div>
        </div>`;
    }).join('');
    renderChartReadout(el, 'dailyFinance', daily.map(d => ({
        label: fmtDayMonth(d.date),
        value: fmtDayMoney(d)
    })));
}

// Only the parts that happened that day: a day with just a payment must not read as zero.
function fmtDayMoney(day, format = fmtCompactMoney) {
    const parts = [];
    if (Number(day.income)) parts.push(`проведено ${format(day.income)}`);
    if (Number(day.received)) parts.push(`отримано ${format(day.received)}`);
    if (Number(day.expense)) parts.push(`витрати ${format(day.expense)}`);
    return parts.join(' · ') || format(0);
}

function renderTopPrograms(programs) {
    const el = document.getElementById('topProgramsChart');
    if (!programs.length) { el.innerHTML = '<div class="an-empty-state an-empty-state--compact">Немає даних</div>'; return; }
    const maxRev = Math.max(...programs.map(p => p.revenue), 1);
    el.innerHTML = `<table class="an-mini-table">${programs.map((p, i) => {
        const rankClass = i < 3 ? `rank-${i + 1}` : 'rank-n';
        return `<tr>
            <td style="width:40px"><span class="rank ${rankClass}">${i + 1}</span></td>
            <td class="an-program-name">${escapeHtml(p.name) || '—'}</td>
            <td class="an-table-count" style="width:40px">${p.count}x</td>
            <td class="an-money-positive">${fmtMoney(p.revenue)}</td>
        </tr>`;
    }).join('')}</table>`;
}

function renderWeekdayChart(weekday) {
    const el = document.getElementById('weekdayChart');
    if (!el) return;
    el.classList.add('an-bar-chart', 'an-bar-chart--weekday');
    el.classList.remove('an-bar-chart--short');
    el.closest('.an-chart-container')?.classList.add('an-chart-container--compact');
    renderChartReadout(el, 'weekdayLoad', []);
    const days = [
        { dow: 1, name: 'Пн', fullName: 'Понеділок' },
        { dow: 2, name: 'Вт', fullName: 'Вівторок' },
        { dow: 3, name: 'Ср', fullName: 'Середа' },
        { dow: 4, name: 'Чт', fullName: 'Четвер' },
        { dow: 5, name: 'Пт', fullName: 'П’ятниця' },
        { dow: 6, name: 'Сб', fullName: 'Субота' },
        { dow: 0, name: 'Нд', fullName: 'Неділя' }
    ].map(day => ({ ...day, count: 0 }));
    let invalidData = !Array.isArray(weekday);
    for (const row of Array.isArray(weekday) ? weekday : []) {
        const name = String(row?.name || '').trim().toLocaleLowerCase('uk-UA').replace(/[’']/g, '');
        const hasDow = row?.dow !== undefined && row?.dow !== null && row.dow !== '';
        const day = hasDow
            // The API counts Sunday as 7 (ISO), older data as 0.
            ? days.find(item => item.dow === (Number(row.dow) === 7 ? 0 : Number(row.dow)))
            : days.find(item => [item.name, item.fullName].some(label => label.toLocaleLowerCase('uk-UA').replace(/[’']/g, '') === name));
        const rawCount = row?.count;
        const count = typeof rawCount === 'number' || (typeof rawCount === 'string' && rawCount.trim() !== '')
            ? Number(rawCount) : NaN;
        if (!day || !Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(day.count + count)) {
            invalidData = true;
            break;
        }
        day.count += count;
    }
    if (invalidData) {
        el.innerHTML = '<div class="an-empty-state an-empty-state--compact">Дані за днями тижня недоступні</div>';
        return;
    }
    const maxCnt = Math.max(...days.map(day => day.count), 1);
    el.innerHTML = days.map(day => {
        const height = day.count > 0 ? Math.max((day.count / maxCnt) * 100, 2) : 0;
        return `<div class="an-bar-group" data-weekday="${day.dow}" role="group" aria-label="${day.fullName}: ${fmtNum(day.count)} бронювань">
            <div class="an-weekday-count" aria-hidden="true">${fmtNum(day.count)}</div>
            <div class="an-bar-pair" aria-hidden="true">
                <div class="an-bar purple" style="height:${height}px"></div>
            </div>
            <div class="an-bar-label" aria-hidden="true">${day.name}</div>
        </div>`;
    }).join('');
    if (days.every(day => day.count === 0)) {
        el.insertAdjacentHTML('beforeend', '<p class="an-weekday-note">За обраний період бронювань немає.</p>');
    }
}

function renderFinCategories(cats) {
    const el = document.getElementById('finCatsChart');
    if (!cats.length) { el.innerHTML = '<div class="an-empty-state an-empty-state--compact">Немає даних</div>'; return; }
    const maxTotal = Math.max(...cats.map(c => c.total), 1);
    el.innerHTML = cats.slice(0, 8).map(c => {
        const accent = safeCssAccent(c.color);
        return `
            <div class="an-hbar-row">
                <span class="an-hbar-label">${escapeHtml(c.icon) || ''} ${escapeHtml(c.name)}</span>
                <div class="an-hbar-track">
                    <div class="an-hbar-fill" style="width:${Math.round(c.total / maxTotal * 100)}%;--an-hbar-accent:${accent}"></div>
                </div>
                <span class="an-hbar-value">${fmtMoney(c.total)}</span>
            </div>
        `;
    }).join('');
}

function renderSegments(seg) {
    const el = document.getElementById('segmentsChart');
    if (!el) return;
    el.closest('.an-chart-container')?.classList.add('an-chart-container--compact');
    if (!seg || !seg.total) { el.innerHTML = '<div class="an-empty-state an-empty-state--compact">Немає даних</div>'; return; }
    el.innerHTML = `
        <div class="an-segments">
            <div class="an-segment">
                <div class="an-segment-count an-segment-count--champions">${seg.champions || 0}</div>
                <div class="an-segment-label">Чемпіони (5+)</div>
            </div>
            <div class="an-segment">
                <div class="an-segment-count an-segment-count--loyal">${seg.loyal || 0}</div>
                <div class="an-segment-label">Лояльні (3-4)</div>
            </div>
            <div class="an-segment">
                <div class="an-segment-count an-segment-count--potential">${seg.potential || 0}</div>
                <div class="an-segment-label">Нові (1-2)</div>
            </div>
            <div class="an-segment">
                <div class="an-segment-count an-segment-count--inactive">${seg.inactive || 0}</div>
                <div class="an-segment-label">Неактивні</div>
            </div>
        </div>
        <div class="an-segment-total">Всього: ${seg.total} клієнтів</div>
    `;
}

function renderDealsLifecycle(data) {
    const el = document.getElementById('dealsLifecycleContent');
    if (!el) return;
    if (!data) { el.innerHTML = ''; return; }
    const recordedEvents = data.recordedEvents?.meta?.coverage === 'recorded-transitions-only'
        && Array.isArray(data.recordedEvents.trend) ? data.recordedEvents : null;
    const report = recordedEvents || data;
    const snapshotOnly = !recordedEvents && (data.meta?.reportability === 'snapshot-only' || data.meta?.stageTimestampTruth !== true);
    const monthly = (report.trend || []).length > 62;
    const trend = monthly ? Object.values((report.trend || []).reduce((groups, row) => {
        const month = String(row.date || '').slice(0, 7);
        if (!groups[month]) groups[month] = { date: month, accepted: 0, closed: 0 };
        groups[month].accepted += Number(row.accepted) || 0;
        groups[month].closed += Number(row.closed) || 0;
        return groups;
    }, {})) : (report.trend || []);
    const maxVal = Math.max(...trend.map(d => Math.max(d.accepted || 0, d.closed || 0)), 1);
    const bars = trend.map(d => {
        const acceptedH = Math.max(((d.accepted || 0) / maxVal) * 120, d.accepted ? 2 : 0);
        const closedH = Math.max(((d.closed || 0) / maxVal) * 120, d.closed ? 2 : 0);
        return `<div class="an-bar-group">
            <div class="an-bar-pair" style="height:120px">
                <div class="an-bar blue" style="height:${acceptedH}px" title="Прийнято: ${d.accepted || 0}"></div>
                <div class="an-bar green" style="height:${closedH}px" title="Закрито: ${d.closed || 0}"></div>
            </div>
            <div class="an-bar-label">${escapeHtml(monthly ? d.date : String(d.date || '').slice(5))}</div>
        </div>`;
    }).join('');

    el.innerHTML = `
        <div class="an-section">
            <h3 class="an-section-title">${recordedEvents ? 'Зафіксовані переходи угод' : snapshotOnly ? 'Поточні статуси угод' : 'Прийняті та закриті угоди'}</h3>
            <div class="an-charts-row">
                <div class="an-chart-container">
                    <div class="an-chart-title">${fmtDate(data.period?.from)} — ${fmtDate(data.period?.to)}</div>
                    <div class="an-kpi-grid an-kpi-grid--compact">
                        <div class="an-kpi-card blue"><div class="an-kpi-label">${recordedEvents ? 'Вперше зафіксовано прийняття' : 'Прийнято'}</div><div class="an-kpi-value">${fmtNum(report.accepted)}</div></div>
                        <div class="an-kpi-card green"><div class="an-kpi-label">${recordedEvents ? 'Вперше зафіксовано закриття' : 'Закрито'}</div><div class="an-kpi-value">${fmtNum(report.closed)}</div></div>
                    </div>
                    <div class="an-helper-text">${recordedEvents ? 'Кожну угоду враховано один раз за першим записаним переходом відповідного типу. Журнал переходів неповний; відсутні події не відновлюємо з поточного статусу. Історична конверсія поки недоступна.' : snapshotOnly ? 'Показано поточні статуси угод. Історична конверсія поки недоступна.' : 'Події прийняття та закриття за обраний період.'}</div>
                    ${recordedEvents ? `<p class="an-helper-text">Поточні статуси угод за датою угоди: ${fmtNum(data.accepted)} прийнято / ${fmtNum(data.closed)} закрито. Це окремий зріз, він може відрізнятися від журналу переходів.</p>` : ''}
                </div>
                <div class="an-chart-container">
                    <div class="an-chart-title">${snapshotOnly ? 'Поточні статуси за датою угоди' : recordedEvents ? 'Переходи за датою запису журналу' : 'Динаміка за датами'}${monthly ? ' · за місяцями' : ''}</div>
                    ${snapshotOnly ? '<p class="an-helper-text">Групування за датою угоди, не за часом переходу між статусами.</p>' : ''}
                    ${recordedEvents ? '<p class="an-helper-text">Дата збережена в журналі без часового поясу. Нуль означає відсутність зафіксованих переходів, а не доведену відсутність угод.</p>' : ''}
                    <div class="an-bar-chart an-bar-chart--deals">${bars || '<div class="an-empty-state an-empty-state--chart">Немає даних</div>'}</div>
                    ${trend.length ? `<div class="an-chart-readout" data-chart="dealsLifecycle">${trend.map(d => `
                        <span class="an-chart-readout-item">
                            <b>${escapeHtml(d.date)}</b>
                            <span>${fmtNum(d.accepted || 0)} прийнято / ${fmtNum(d.closed || 0)} закрито</span>
                        </span>
                    `).join('')}</div>` : ''}
                    <div class="an-legend">
                        <div class="an-legend-item"><div class="an-legend-dot an-legend-dot--info"></div> Прийнято</div>
                        <div class="an-legend-item"><div class="an-legend-dot an-legend-dot--success"></div> Закрито</div>
                    </div>
                </div>
            </div>
        </div>
    `;
}

// ==========================================
// RENDER — COMPARISON TABLE
// ==========================================

function renderComparison(data) {
    const el = document.getElementById('comparisonContent');
    if (!el) return;
    if (!data || !data.metrics) { el.innerHTML = ''; return; }

    const fmtPeriod = (p) => `${fmtDate(p.from)} — ${fmtDate(p.to)}`;

    el.innerHTML = `
        <div class="an-section">
            <h3 class="an-section-title">Порівняння з попереднім періодом</h3>
            <div class="an-chart-container">
                <div class="an-chart-title an-chart-title--spaced">
                    Поточний: ${fmtPeriod(data.current)} &nbsp;vs&nbsp; Попередній: ${fmtPeriod(data.previous)}
                </div>
                ${data.comparisonBasis ? `<p class="an-helper-text">${data.comparisonBasis === 'calendar-months' ? 'Повні календарні місяці порівнюються з такою самою кількістю попередніх календарних місяців.' : 'Обраний діапазон порівнюється з попереднім діапазоном такої самої тривалості у днях.'}</p>` : ''}
                <table class="an-comp-table">
                    <thead>
                        <tr>
                            <th>Метрика</th>
                            <th>Поточний</th>
                            <th>Попередній</th>
                            <th>Зміна</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${data.metrics.map(m => {
                            const isMoney = ['bookingRevenue', 'finIncome', 'finReceived', 'finExpense'].includes(m.key);
                            const fmt = isMoney ? fmtMoney : fmtNum;
                            return `<tr>
                                <td>${m.label}</td>
                                <td class="an-comp-current">${fmt(m.current)}</td>
                                <td>${fmt(m.previous)}</td>
                                <td>${growthBadge(m.growth)}</td>
                            </tr>`;
                        }).join('')}
                    </tbody>
                </table>
            </div>
        </div>
    `;
}

window.CrmAnalyticsWidgets = {
    renderKPIs,
    renderCharts,
    renderDailyBookingsChart,
    renderDailyFinanceChart,
    renderTopPrograms,
    renderWeekdayChart,
    renderFinCategories,
    renderSegments,
    renderDealsLifecycle,
    renderComparison,
    growthBadge,
    fmtMoney,
    fmtDayMoney,
    fmtDate,
    fmtNum,
    safeCssAccent
};
