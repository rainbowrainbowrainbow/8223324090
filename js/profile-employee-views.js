const MONTHS_GENITIVE = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня',
    'вересня', 'жовтня', 'листопада', 'грудня'];

// «3, 8 і 14 грудня»: one line of dates for the same HR question.
function issueDatesText(periods) {
    const day = date => String(Number(date.slice(8, 10)));
    const month = date => MONTHS_GENITIVE[Number(date.slice(5, 7)) - 1];
    const groups = new Map();
    const seen = new Set();
    for (const { from, to } of [...periods].sort((a, b) => a.from.localeCompare(b.from))) {
        const end = to || from;
        if (seen.has(from + end)) continue;
        seen.add(from + end);
        const sameMonth = from.slice(0, 7) === end.slice(0, 7);
        const key = sameMonth ? from.slice(0, 7) : from + end;
        const text = from === end ? day(from) : sameMonth ? day(from) + '–' + day(end)
            : day(from) + ' ' + month(from) + ' – ' + day(end);
        if (!groups.has(key)) groups.set(key, { days: [], month: month(end) });
        groups.get(key).days.push(text);
    }
    return [...groups.values()].map(({ days, month: name }) =>
        [days.slice(0, -1).join(', '), days.at(-1)].filter(Boolean).join(' і ') + ' ' + name).join('; ');
}

export function createEmployeeRenderers({ escapeHtml, profileEmployeeDateText, profileEmployeeMoney,
    profileEmployeeNumber, profileProfessionByKey, profileRoleLabel }) {
    function renderProfileEmployeeDetails(title, rows, empty = 'Даних за цей період немає.', collapsed = false) {
        const body = rows.length
            ? `<ul>${rows.map(([label, value]) => `<li><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></li>`).join('')}</ul>`
            : `<p>${escapeHtml(empty)}</p>`;
        return collapsed
            ? `<details class="profile-employee-details park-employee-disclosure"><summary>${title}</summary>${body}</details>`
            : `<section class="profile-employee-details"><h4>${title}</h4>${body}</section>`;
    }

    function renderSalary(data) {
        const disclosure = (title, rows, empty) => renderProfileEmployeeDetails(title, rows, empty, true);
        const reportStatus = { preview: 'Попередній розрахунок', draft: 'Чернетка', reviewed: 'Перевірено',
            approved: 'Погоджено', paid: 'Виплачено', voided: 'Скасовано', reversed: 'Сторновано' };
        const status = reportStatus[data.status];
        const periodStatus = data.locked ? 'Період закрито.' : '';
        const summary = [
            [data.status === 'preview' ? 'Попередньо нараховано' : 'Нараховано', data.gross],
            ['Утримано', data.deductions],
            ['Виплачено', data.paid],
            ['Залишок', data.balance]
        ].filter(([, value]) => value != null);
        const adjustmentStatus = { applied: 'Враховано', pending: 'Очікує погодження', pending_review: 'Очікує погодження',
            rejected: 'Відхилено', voided: 'Скасовано' };
        const types = { bonus: 'Премія', kpi_bonus: 'Бонус за показниками', tip: 'Чайові', deduction: 'Утримання',
            penalty: 'Депреміювання', advance: 'Аванс', zrs: 'ЗРС' };
        const units = { hour: 'год', day: 'зміну', shift: 'зміну', month: 'місяць', piece: 'роботу' };
        const installments = { advance: 'Аванс', final: 'Фінальна зарплата' };
        const detail = data.detail || {};
        const work = [['Відпрацьовані дні', detail.shifts], ['Фізичні години', detail.physicalHours],
            ['Години основних професій', detail.baseRoleHours], ['Години додаткових професій', detail.additionalRoleHours]];
        const rates = (detail.rates || []).map(rate => {
            const profession = profileProfessionByKey(rate.profession)?.title || profileRoleLabel(rate.profession || '');
            const day = rate.date ? ` · ${profileEmployeeDateText(rate.date)}` : '';
            const unit = units[rate.unit] ? ` за ${units[rate.unit]}` : '';
            const workTime = rate.minutes > 0 ? ` · ${profileEmployeeNumber(rate.minutes / 60)} год`
                : rate.days > 0 ? ` · змін: ${rate.days}` : '';
            return [`${profession}${rate.kind === 'additional' ? ' · додаткова оплата' : ''}${day}${workTime}`,
                `${profileEmployeeMoney(rate.rate)}${unit} · ${profileEmployeeMoney(rate.amount)}`];
        });
        const lines = (detail.lines || []).map(line => {
            const quantity = line.kind === 'piece' && line.quantity != null
                ? ` · ${profileEmployeeNumber(line.quantity)} од.` : '';
            const rate = line.kind === 'piece' && line.rate != null
                ? ` · ${profileEmployeeMoney(line.rate)} за роботу` : '';
            return [`${line.label || 'Складова розрахунку'}${quantity}${rate}`, profileEmployeeMoney(line.amount)];
        });
        const negativeTypes = ['deduction', 'penalty', 'advance', 'zrs'];
        const signedMoney = row => {
            const value = Number(row.amount);
            if (row.amount == null || !Number.isFinite(value) || value === 0) return profileEmployeeMoney(row.amount);
            const negative = value < 0 || negativeTypes.includes(row.type);
            return `${negative ? '−' : '+'}${profileEmployeeMoney(Math.abs(value))}`;
        };
        const adjustmentRow = row => [
            [profileEmployeeDateText(row.date), types[row.type] || 'Коригування', row.reason,
                row.deductionSource === 'premium' ? 'з премії' : '',
                row.status === 'applied' ? '' : adjustmentStatus[row.status] || 'Статус не визначено'].filter(Boolean).join(' · '),
            signedMoney(row)
        ];
        const declined = row => ['rejected', 'voided'].includes(row.status);
        const adjustments = (data.adjustments || []).filter(row => !declined(row)).map(adjustmentRow);
        const declinedAdjustments = (data.adjustments || []).filter(declined).map(adjustmentRow);

        const paymentRows = (data.installments || []).flatMap(item => (item.movements || []).map(movement => [
            [installments[item.kind] || 'Виплата', movement.kind === 'reversal' ? 'повернення' : '',
                profileEmployeeDateText(movement.date)].filter(Boolean).join(' · '),
            `${movement.kind === 'reversal' ? '−' : ''}${profileEmployeeMoney(Math.abs(Number(movement.amount)))}`
        ]));
        const payments = paymentRows;
        const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];
        const terms = (data.payTerms || []).flatMap(term => {
            const profession = profileProfessionByKey(term.profession)?.title || profileRoleLabel(term.profession || '');
            const kind = term.kind === 'additional' ? 'Додаткова оплата' : 'Основна оплата';
            const date = term.from === term.to && term.from ? profileEmployeeDateText(term.from)
                : term.from && term.to ? profileEmployeeDateText(term.from) + ' — ' + profileEmployeeDateText(term.to)
                : term.from ? 'з ' + profileEmployeeDateText(term.from) : '';
            const label = [profession, kind, term.oneDay ? 'Разова ставка' : '', term.future ? 'Майбутня ставка' : '', date].filter(Boolean).join(' · ');
            const unit = units[term.unit] ? ' за ' + units[term.unit] : '';
            if (!term.weekdayRates) return [[label, profileEmployeeMoney(term.rate) + unit]];
            const byRate = new Map();
            for (const item of term.weekdayRates) {
                if (!byRate.has(item.rate)) byRate.set(item.rate, []);
                byRate.get(item.rate).push(weekdays[item.day - 1]);
            }
            return [...byRate].map(([rate, days]) => [label + ' · ' + days.join(', '), profileEmployeeMoney(rate) + unit]);
        });
        // [what is awaited, the join before dates, the ending without dates]
        const issueCopy = {
            partial_month: ['HR має погодити розрахунок за неповний місяць', ': ', ''],
            leave: ['HR має погодити оплату днів відсутності', ' за ', ''],
            monthly_norm: ['HR має підтвердити норму часу або днів', ' за ', ' за цей місяць'],
            missing_rate: ['HR має перевірити умови оплати', ' за ', ' за цей період'],
            attendance: ['HR має звірити дані табеля', ' за ', ' за цей період'],
            review: ['HR має перевірити умови нарахування', ' за ', ' за цей місяць']
        };
        const issueGroups = new Map();
        for (const issue of data.issues || []) {
            const type = Object.hasOwn(issueCopy, issue.type) ? issue.type : 'review';
            const key = type + (issue.from ? ':dated' : '');
            if (!issueGroups.has(key)) issueGroups.set(key, { copy: issueCopy[type], periods: [] });
            if (issue.from) issueGroups.get(key).periods.push(issue);
        }
        const issueRows = [...issueGroups.values()].map(({ copy: [action, dated, undated], periods }) =>
            '<li>' + escapeHtml(action + (periods.length ? dated + issueDatesText(periods) : undated)) + '.</li>');
        const payTerms = data.state === 'ready' ? '' : renderProfileEmployeeDetails('Умови оплати', terms, data.payTermsSource === 'recorded'
                ? 'У збережених даних за цей місяць не вдалося підтвердити умови оплати.'
                : 'На цей період не знайдено чинних умов оплати. Якщо очікуєте ставку, зверніться до HR.');
        return `
            <section class="profile-employee-details" aria-labelledby="profile-pay-calculation-title">
            <h4 id="profile-pay-calculation-title">Розрахунок за місяць</h4>
            ${data.state === 'blocked'
                ? '<p class="profile-month-message" role="status">Потрібне рішення HR.</p>'
                : data.state === 'empty'
                ? `<p class="profile-month-message" role="status">${data.locked ? 'За цей місяць розрахунку немає. Період закрито.' : 'За цей місяць розрахунку ще немає.'}</p>`
                : `<p class="profile-pay-status" role="status">${escapeHtml(status || 'Розрахунок')}
                    ${periodStatus ? ` · ${periodStatus}` : ''}
                    ${data.updatedAt && data.status !== 'preview' ? ` · станом на ${profileEmployeeDateText(data.updatedAt)}` : ''}</p>`}
            ${data.state === 'ready' && data.net != null ? `<p class="profile-pay-net"><span>До виплати</span>
                <strong>${profileEmployeeMoney(data.net)}</strong></p>` : ''}
            ${summary.length ? `<dl class="profile-employee-summary profile-pay-summary">
                ${summary.map(([label, value, cssClass]) =>
                    `<div${cssClass ? ` class="${cssClass}"` : ''}><dt>${label}</dt><dd>${profileEmployeeMoney(value)}</dd></div>`).join('')}
            </dl>` : ''}
            ${data.legacyAccounted ? '<p>Звіт закрито в обліку до переходу на облік виплат у CRM, тому дат і сум виплат тут немає.</p>' : ''}
            ${issueRows.length ? `<ul class="profile-pay-issues">${issueRows.join('')}</ul>` : ''}
            ${data.state === 'ready' ? disclosure('Деталі нарахування', [
                ...work.filter(([, value]) => value != null).map(([label, value]) => [label, profileEmployeeNumber(value)]),
                ...lines
            ]) : ''}
            ${rates.length && data.state === 'ready' ? disclosure('Застосовані ставки', rates) : ''}
            </section>
            ${payTerms}
            ${adjustments.length ? disclosure('Премії та утримання', adjustments) : ''}
            ${declinedAdjustments.length ? disclosure('Відхилені та скасовані записи', declinedAdjustments) : ''}
            ${renderProfileEmployeeDetails('Виплати', payments, 'За цей місяць немає підтверджених записів про виплати.') }
        `;
    }

    function renderMonthlyTaskChart(days, today) {
        const pastDays = days.filter(day => day.date <= today);
        const initial = pastDays.find(day => day.date === today);
        const work = pastDays.reduce((sum, day) => sum + day.work, 0);
        const hasActivity = work > 0;
        const scale = Math.max(3, Math.ceil(Math.max(0, ...pastDays.map(day => day.work)) / 3) * 3);
        const describe = day => `${profileEmployeeDateText(day.date)} · Робочі задачі: ${day.work}`;
        return `<figure class="profile-results-chart" data-monthly-task-chart>
            <figcaption class="profile-results-chart-head">
                <span>Завершено за місяць</span>
            </figcaption>
            <ul class="profile-results-chart-legend">
                <li class="profile-results-work">Робочі <strong>${profileEmployeeNumber(work)}</strong></li>
                ${pastDays.length < days.length ? '<li class="profile-results-future">Майбутні дні</li>' : ''}
            </ul>
            <div class="profile-results-chart-plot">
                <ol class="profile-results-chart-scale" aria-hidden="true">
                    ${[scale, scale * 2 / 3, scale / 3, 0].map(tick => `<li>${tick}</li>`).join('')}
                </ol>
                <ol class="profile-results-chart-days" style="--month-days: ${days.length}">
                    ${days.map((day, index) => {
                        const dayNumber = index + 1;
                        const tick = dayNumber === 1 || dayNumber % 5 === 0 ? dayNumber : '';
                        const future = day.date > today;
                        const track = future || !hasActivity
                            ? `<span class="profile-results-chart-track${future ? ' is-future' : ''}" aria-hidden="true"></span>` : `
                            <button class="profile-results-chart-track" type="button" tabindex="-1"
                                data-results-day="${escapeHtml(day.date)}" aria-pressed="${day === initial}"
                                aria-label="${escapeHtml(describe(day))}" title="${escapeHtml(describe(day))}">
                                <span class="profile-results-work" style="--share: ${day.work / scale}"></span>
                            </button>`;
                        return `<li>${track}<span class="profile-results-chart-tick" aria-hidden="true">${tick}</span></li>`;
                    }).join('')}
                </ol>
            </div>
            ${hasActivity ? `
                <div class="profile-results-chart-detail">
                    <div>
                        <label for="profileResultDaySelect">День</label>
                        <select id="profileResultDaySelect" data-results-day-select>
                            <option value="">Оберіть дату</option>
                            ${pastDays.map(day => `<option value="${escapeHtml(day.date)}"
                                data-detail="${escapeHtml(describe(day))}"${day === initial ? ' selected' : ''}>
                                ${escapeHtml(profileEmployeeDateText(day.date))}
                            </option>`).join('')}
                        </select>
                    </div>
                    <span data-results-day-detail aria-live="polite">${initial ? escapeHtml(describe(initial)) : ''}</span>
                </div>` : `<p class="profile-results-chart-empty">${pastDays.length
                    ? 'За цей місяць немає завершених робочих задач.' : 'Цей місяць ще не почався.'}</p>`}
        </figure>`;
    }

    function bindMonthlyTaskChart(root) {
        const chart = root?.querySelector('[data-monthly-task-chart]');
        const select = chart?.querySelector('[data-results-day-select]');
        if (!select || chart.dataset.bound) return;
        chart.dataset.bound = 'true';
        const detail = chart.querySelector('[data-results-day-detail]');
        const marks = chart.querySelectorAll('[data-results-day]');
        const update = () => {
            detail.textContent = select.selectedOptions[0]?.dataset.detail || '';
            marks.forEach(mark => mark.setAttribute('aria-pressed', String(mark.dataset.resultsDay === select.value)));
        };
        select.addEventListener('change', update);
        chart.addEventListener('click', event => {
            const mark = event.target.closest('[data-results-day]');
            if (!mark) return;
            select.value = mark.dataset.resultsDay;
            update();
        });
    }

    function renderTaskKpi(kpi) {
        if (!kpi) return '';
        const missing = kpi.done - kpi.details.length;
        return `
            <section class="profile-employee-details profile-task-kpi" aria-labelledby="profileTaskKpiTitle">
                <div class="profile-task-kpi-head">
                    <h4 id="profileTaskKpiTitle">Виконання задач</h4>
                    ${kpi.assigned ? `<span class="profile-task-kpi-score"><strong>${kpi.done} з ${kpi.assigned}</strong> задач виконано</span>` : ''}
                </div>
                ${kpi.assigned ? '<p>Рахуються задачі місяця, де ви основний виконавець, а в графіку Парку — і співвиконавець. Задача графіка зараховується, якщо виконана до дедлайну.</p>' : ''}
                ${!kpi.assigned ? '<p>За цей період немає задач, що враховуються у виконанні.</p>' : ''}
                ${kpi.details.length ? `
                    <details class="park-employee-disclosure">
                        <summary>Зараховані задачі (${kpi.details.length})</summary>
                        <ul>${kpi.details.map(task => `<li>
                            <a href="${escapeHtml(task.link)}">${escapeHtml(task.title || 'Задача без назви')}</a>
                            <span>${escapeHtml(task.date ? profileEmployeeDateText(task.date) : 'Дату завершення не зафіксовано')}
                                ${task.completedByYou === false ? ' · Закрив інший користувач' : ''}</span>
                        </li>`).join('')}</ul>
                    </details>` : ''}
                ${missing > 0 ? `<p>Без доступу до картки — ${missing}.</p>` : ''}
            </section>`;
    }

    function renderResults(data) {
        const current = data.current;
        const previous = data.previous;
        const dateLabel = period => period.from && period.through
            ? `${profileEmployeeDateText(period.from)} – ${profileEmployeeDateText(period.through)}`
            : period.month;
        const punctuality = period => period.attendance.measuredArrivals
            ? `${period.attendance.onTime} із ${period.attendance.measuredArrivals}`
            : 'Немає даних';
        const groups = [
            ['Вчасні приходи', punctuality],
            ['Зафіксовані приходи', period => period.attendance.present],
            ['Зафіксовані відсутності', period => period.attendance.absent],
            ['Запізнення', period => period.attendance.late],
            ['Хвилини запізнення', period => period.attendance.lateMinutes],
            ['Завершені пункти професійних чек-листів', period => period.checklistCompleted],
            ['Завершені курси', period => period.coursesCompleted.length],
            ['Зараховано основному виконавцю (за весь місяць)', period => period.tasks?.completed ?? 0]
        ];
        const courses = current.coursesCompleted.map(course => [course.title, profileEmployeeDateText(course.date)]);
        const substitutionStates = { active: 'Погоджено', completed: 'Завершено', cancelled: 'Скасовано' };
        const professionLabel = key => profileProfessionByKey(key)?.title || profileRoleLabel(key);
        const substitutions = (data.substitutions || []).map(item => {
            const role = item.role === 'original'
                ? (item.partial ? 'Частину зміни передано' : 'Роботу передано')
                : (item.partial ? 'Часткова підміна' : 'Підміна');
            const profession = item.professionKey ? professionLabel(item.professionKey) : '';
            const simultaneous = (item.simultaneousProfessionKeys || []).map(professionLabel).filter(Boolean);
            const label = [profileEmployeeDateText(item.date), `${role} №${item.id}`, profession,
                simultaneous.length && `суміщення — ${simultaneous.join(', ')}`].filter(Boolean).join(' · ');
            return [label, substitutionStates[item.state]];
        });
        const breakTime = value => new Date(value).toLocaleTimeString('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' });
        const breaks = (data.breaks || []).map(day => [
            profileEmployeeDateText(day.date),
            [day.intervals.map(item => item.endedAt
                ? `${breakTime(item.startedAt)}–${breakTime(item.endedAt)}` : `з ${breakTime(item.startedAt)}, без завершення`).join(', '),
            ...day.warnings.map(text => `⚠ ${text}`)].join(' · ')
        ]);
        return `
            ${data.dailyTasks?.monthDays?.length
                ? renderMonthlyTaskChart(data.dailyTasks.monthDays, data.dailyTasks.days.at(-1)?.date) : ''}
            ${renderTaskKpi(data.taskKpi)}
            <details class="profile-employee-comparison">
                <summary>Порівняння з попереднім місяцем</summary>
                <table aria-label="Відвідуваність, професійний розвиток і задачі: порівняння з попереднім місяцем">
                    <thead><tr><th scope="col">Показник</th><th scope="col">${escapeHtml(dateLabel(current))}</th><th scope="col">${escapeHtml(dateLabel(previous))}</th></tr></thead>
                    <tbody>${groups.map(([label, read], index) => {
                        const value = period => index > 0 && index < 5 && !period.attendance.daysRecorded ? 'Немає даних' : read(period);
                        return `<tr><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(value(current))}</td><td>${escapeHtml(value(previous))}</td></tr>`;
                    }).join('')}</tbody>
                </table>
            </details>
            ${Array.isArray(data.substitutions)
                ? renderProfileEmployeeDetails('Мої підміни', substitutions, 'За цей місяць підмін немає.') : ''}
            ${Array.isArray(data.breaks)
                ? renderProfileEmployeeDetails('Мої перерви', breaks, 'За цей місяць перерв немає.') : ''}
            ${renderProfileEmployeeDetails('Завершені курси', courses)}
        `;
    }

    return { renderSalary, renderResults, bindMonthlyTaskChart };
}
