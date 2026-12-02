export function createEmployeeRenderers({ escapeHtml, profileEmployeeDateText, profileEmployeeTime, profileEmployeeMoney,
    profileEmployeeNumber, profileProfessionByKey, profileRoleLabel, canReviewPayroll = () => false }) {
    function renderProfileEmployeeDetails(title, rows, empty = 'Даних за цей період немає.', collapsed = false) {
        const body = rows.length
            ? `<ul>${rows.map(([label, value]) => `<li><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></li>`).join('')}</ul>`
            : `<p>${escapeHtml(empty)}</p>`;
        return collapsed
            ? `<details class="profile-employee-details park-employee-disclosure"><summary>${title}</summary>${body}</details>`
            : `<section class="profile-employee-details"><h3>${title}</h3>${body}</section>`;
    }

    function renderSalary(data) {
        const disclosure = (title, rows, empty) => renderProfileEmployeeDetails(title, rows, empty, true);
        const reportStatus = { preview: 'Попередній розрахунок', draft: 'Збережена чернетка', reviewed: 'Перевірено',
            approved: 'Затверджено', paid: 'Закрито в обліку', voided: 'Скасовано', reversed: 'Сторновано' };
        const status = reportStatus[data.status];
        const periodStatus = data.locked ? 'Період закрито.' : '';
        const summary = [
            [data.status === 'preview' ? 'Попередньо нараховано' : 'Нараховано', data.gross],
            ['Утримано', data.deductions]
        ].filter(([, value]) => value != null);
        const adjustmentStatus = { applied: 'Враховано', pending: 'Очікує погодження', pending_review: 'Очікує погодження',
            rejected: 'Відхилено', voided: 'Скасовано' };
        const types = { bonus: 'Премія', kpi_bonus: 'Бонус за показниками', tip: 'Чайові', deduction: 'Утримання',
            penalty: 'Штраф', advance: 'Аванс', zrs: 'ЗРС' };
        const units = { hour: 'год', day: 'зміну', shift: 'зміну', month: 'місяць', piece: 'роботу' };
        const installments = { advance: 'Аванс', final: 'Остаточна виплата' };
        const detail = data.detail || {};
        const work = [['Відпрацьовані дні', detail.shifts], ['Фізичні години', detail.physicalHours],
            ['Години основних професій', detail.baseRoleHours], ['Години додаткових професій', detail.additionalRoleHours]];
        const rates = (detail.rates || []).map(rate => {
            const profession = profileProfessionByKey(rate.profession)?.title || profileRoleLabel(rate.profession || '');
            const day = rate.date ? ` · ${profileEmployeeDateText(rate.date)}` : '';
            const unit = units[rate.unit] ? ` за ${units[rate.unit]}` : '';
            const workTime = rate.minutes > 0 ? ` · ${profileEmployeeNumber(rate.minutes / 60)} год`
                : rate.days > 0 ? ` · змін: ${rate.days}` : '';
            const period = rate.effectiveFrom || rate.effectiveTo
                ? ` · дія: ${profileEmployeeDateText(rate.effectiveFrom)} — ${profileEmployeeDateText(rate.effectiveTo)}` : '';
            return [`${profession}${rate.kind === 'additional' ? ' · додаткова оплата' : ''}${day}${workTime}${period}`,
                `${profileEmployeeMoney(rate.rate)}${unit} · ${profileEmployeeMoney(rate.amount)}`];
        });
        const lines = (detail.lines || []).map(line => {
            const quantity = line.kind === 'piece' && line.quantity != null
                ? ` · ${profileEmployeeNumber(line.quantity)} од.` : '';
            const rate = line.kind === 'piece' && line.rate != null
                ? ` · ${profileEmployeeMoney(line.rate)} за роботу` : '';
            return [`${line.label || 'Складова розрахунку'}${quantity}${rate}`, profileEmployeeMoney(line.amount)];
        });
        const adjustments = (data.adjustments || []).map(row => [
            [profileEmployeeDateText(row.date), types[row.type] || 'Коригування', row.reason, adjustmentStatus[row.status] || 'Статус не визначено'].filter(Boolean).join(' · '),
            profileEmployeeMoney(row.amount)
        ]);
        const late = (data.late || []).map(row => [
            `${profileEmployeeDateText(row.date)} · план ${row.planned?.slice(0, 5) || '—'} · факт ${profileEmployeeDateText(row.actual, profileEmployeeTime)}`,
            [`${row.minutes} хв`, ...(row.adjustments || []).map(item =>
                `утримання: ${profileEmployeeMoney(item.amount)} (${adjustmentStatus[item.status] || 'статус не визначено'})`)].join(' · ')
        ]);

        const paymentRows = (data.installments || []).flatMap(item => (item.movements || []).map(movement => [
            [installments[item.kind] || 'Виплата', movement.kind === 'reversal' ? 'Сторно' : 'Фактична виплата',
                profileEmployeeDateText(movement.date)].join(' · '), profileEmployeeMoney(movement.amount)
        ]));
        const payments = [
            ...[['Виплачено', data.paid], ['Залишок до виплати', data.balance]]
                .filter(([, value]) => value != null).map(([label, value]) => [label, profileEmployeeMoney(value)]),
            ...paymentRows
        ];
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
        const issueCopy = {
            partial_month: 'Розрахунок за неповний місяць чекає погодження HR.',
            leave: 'Потрібне погодження HR щодо оплати днів відсутності.',
            monthly_norm: 'HR має підтвердити норму часу або днів за цей місяць.',
            missing_rate: 'HR має перевірити умови оплати на цей період.',
            attendance: 'HR має звірити дані табеля за цей період.',
            review: 'HR має перевірити умови нарахування за цей місяць.'
        };
        const issueRows = (data.issues || []).map(issue => {
            const dates = issue.from && issue.to && issue.from !== issue.to
                ? 'Період ' + profileEmployeeDateText(issue.from) + ' — ' + profileEmployeeDateText(issue.to) + '. '
                : issue.from ? profileEmployeeDateText(issue.from) + '. ' : '';
            const mayReview = !data.locked && canReviewPayroll() && Number.isSafeInteger(data.staffId)
                && issue.profession && ['partial_month', 'leave'].includes(issue.type);
            const link = mayReview ? '/hr?' + new URLSearchParams({ businessContext: 'park', businessScope: 'single', employee: data.staffId,
                profileTab: 'payroll', profession: issue.profession, payDate: issue.from || data.month + '-01',
                payReview: data.month }) + '#team' : '';
            return '<li>' + escapeHtml(dates + (issueCopy[issue.type] || issueCopy.review)) +
                (link ? ' <a href="' + escapeHtml(link) + '">Відкрити погодження в HR</a>' : '') + '</li>';
        });
        return `
            ${renderProfileEmployeeDetails('Умови оплати', terms, data.payTermsSource === 'recorded'
                ? 'У збережених даних за цей місяць не вдалося підтвердити умови оплати.'
                : 'На цей період не знайдено чинних умов оплати. Якщо очікуєте ставку, зверніться до HR.')}
            <section class="profile-employee-details" aria-labelledby="profile-pay-calculation-title">
            <h3 id="profile-pay-calculation-title">Розрахунок за місяць</h3>
            ${data.state === 'blocked'
                ? '<p class="profile-month-message" role="status">Потрібне рішення HR.</p>'
                : data.state === 'empty'
                ? `<p class="profile-month-message" role="status">За цей місяць розрахунку ще немає.${periodStatus ? ` ${periodStatus}` : ''}</p>`
                : `<p class="profile-pay-status" role="status">${escapeHtml(status || 'Розрахунок')}
                    ${periodStatus ? ` · ${periodStatus}` : ''}
                    ${data.updatedAt ? ` · станом на ${profileEmployeeDateText(data.updatedAt)}` : ''}</p>`}
            ${summary.length ? `<dl class="profile-employee-summary profile-pay-summary">
                ${summary.map(([label, value, cssClass]) =>
                    `<div${cssClass ? ` class="${cssClass}"` : ''}><dt>${label}</dt><dd>${profileEmployeeMoney(value)}</dd></div>`).join('')}
            </dl>` : ''}
            ${data.legacyAccounted ? '<p>Старий звіт закрито в обліку. Підтверджених дат і сум виплат у цьому джерелі немає.</p>' : ''}
            ${issueRows.length ? `<ul class="profile-pay-issues">${issueRows.join('')}</ul>` : ''}
            ${data.state === 'ready' ? disclosure('Деталі нарахування', [
                ...work.filter(([, value]) => value != null).map(([label, value]) => [label, profileEmployeeNumber(value)]),
                ...lines,
                ...(data.net != null ? [['Після утримань і врахованих авансів', profileEmployeeMoney(data.net)]] : [])
            ]) : ''}
            ${detail.effectiveFrom || detail.effectiveTo ? `<p>Період дії схеми: ${profileEmployeeDateText(detail.effectiveFrom)} — ${profileEmployeeDateText(detail.effectiveTo)}</p>` : ''}
            ${rates.length && data.state === 'ready' ? disclosure('Застосовані ставки', rates) : ''}
            </section>
            ${disclosure('Премії та утримання за записами HR', adjustments)}
            ${disclosure('Запізнення', late, 'Запізнень за журналом присутності не знайдено.')}
            ${late.length ? '<p>Зв’язок показано для записів HR із датою порушення та правилом про запізнення.</p>' : ''}
            ${renderProfileEmployeeDetails('Виплати', payments, 'За цей місяць немає підтверджених записів про виплати.') }
        `;
    }

    function renderDailyTaskSummary({ days, overdue }) {
        const summary = (label, day) => `<div>
            <dt>${label}</dt><dd title="Робочі ${day.work} · Особисті ${day.personal}">
                ${profileEmployeeNumber(day.work + day.personal)}</dd>
        </div>`;
        return `<dl class="profile-results-highlights">
            ${summary('Сьогодні', days.at(-1))}
            ${summary('Вчора', days.at(-2))}
            <div><dt>Відкриті прострочені</dt><dd>${profileEmployeeNumber(overdue)}</dd></div>
        </dl>`;
    }

    function renderMonthlyTaskChart(days, today) {
        const pastDays = days.filter(day => day.date <= today);
        const initial = pastDays.find(day => day.date === today);
        const work = pastDays.reduce((sum, day) => sum + day.work, 0);
        const personal = pastDays.reduce((sum, day) => sum + day.personal, 0);
        const hasActivity = work + personal > 0;
        const scale = Math.max(3, Math.ceil(Math.max(0, ...pastDays.map(day => day.work + day.personal)) / 3) * 3);
        const describe = day => `${profileEmployeeDateText(day.date)} · Робочі ${day.work} · Особисті ${day.personal}`;
        return `<figure class="profile-results-chart" data-monthly-task-chart>
            <figcaption class="profile-results-chart-head">
                <span>Фактично завершено за місяць</span>
                <span>Усього <strong>${profileEmployeeNumber(work + personal)}</strong></span>
            </figcaption>
            <ul class="profile-results-chart-legend">
                <li class="profile-results-work">Робочі <strong>${profileEmployeeNumber(work)}</strong></li>
                <li class="profile-results-personal">Особисті <strong>${profileEmployeeNumber(personal)}</strong></li>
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
                                <span class="profile-results-personal" style="--share: ${day.personal / scale}"></span>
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
                    ? 'За цей місяць немає завершених задач.' : 'Цей місяць ще не почався.'}</p>`}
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
        const period = `${profileEmployeeDateText(kpi.from)} – ${profileEmployeeDateText(kpi.through)}`;
        const missing = kpi.done - kpi.details.length;
        return `
            <section class="profile-employee-details profile-task-kpi" aria-labelledby="profileTaskKpiTitle">
                <div class="profile-task-kpi-head">
                    <h3 id="profileTaskKpiTitle">КПД за задачами</h3>
                    ${kpi.assigned ? `<strong>${kpi.done} із ${kpi.assigned} · ${kpi.rate}%</strong>` : ''}
                </div>
                <p>${escapeHtml(period)}${kpi.assigned ? ' · Зараховано основному виконавцю' : ''}</p>
                ${!kpi.assigned ? '<p>За цей період немає задач, що враховуються в КПД.</p>' : ''}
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
            ['Вчасні приходи (із записів з відомим планом і фактом)', punctuality],
            ['Зафіксовані приходи', period => period.attendance.present],
            ['Зафіксовані відсутності', period => period.attendance.absent],
            ['Запізнення', period => period.attendance.late],
            ['Хвилини запізнення', period => period.attendance.lateMinutes],
            ['Завершені пункти професійних чеклістів', period => period.checklistCompleted],
            ['Завершені курси', period => period.coursesCompleted.length],
            ['Зараховано основному виконавцю (за весь місяць)', period => period.tasks?.completed ?? 0],
            ['Фактично завершені робочі задачі', period => period.tasks?.actuallyCompleted ?? 0]
        ];
        const courses = current.coursesCompleted.map(course => [course.title, profileEmployeeDateText(course.date)]);
        const admission = { approved: 'Допущено', pending: 'Очікує допуску', blocked: 'Допуск заблоковано', restricted: 'Обмежений допуск' };
        const assignments = (data.currentAssignments || []).filter(item => admission[item.admissionStatus]).map(item => [
            profileProfessionByKey(item.key)?.title || profileRoleLabel(item.key), admission[item.admissionStatus]
        ]);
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
        return `
            ${data.dailyTasks?.days?.length >= 2 ? renderDailyTaskSummary(data.dailyTasks) : ''}
            ${data.dailyTasks?.monthDays?.length
                ? renderMonthlyTaskChart(data.dailyTasks.monthDays, data.dailyTasks.days.at(-1)?.date) : ''}
            ${renderTaskKpi(data.taskKpi)}
            <details class="profile-employee-comparison">
                <summary>Відвідуваність, професійний розвиток і задачі</summary>
                <table>
                    <caption>Порівняння з попереднім місяцем</caption>
                    <thead><tr><th scope="col">Показник</th><th scope="col">${escapeHtml(dateLabel(current))}</th><th scope="col">${escapeHtml(dateLabel(previous))}</th></tr></thead>
                    <tbody>${groups.map(([label, read], index) => {
                        const value = period => index > 0 && index < 5 && !period.attendance.daysRecorded ? 'Немає даних' : read(period);
                        return `<tr><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(value(current))}</td><td>${escapeHtml(value(previous))}</td></tr>`;
                    }).join('')}</tbody>
                </table>
            </details>
            ${Array.isArray(data.substitutions)
                ? renderProfileEmployeeDetails('Мої підміни', substitutions, 'За цей місяць підмін немає.') : ''}
            ${renderProfileEmployeeDetails('Завершені курси', courses)}
            ${renderProfileEmployeeDetails('Поточні допуски', assignments, 'Немає підтверджених записів про допуски.')}
        `;
    }

    return { renderSalary, renderResults, bindMonthlyTaskChart };
}
