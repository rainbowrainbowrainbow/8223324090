/* global apiRequest, escapeHtml */
'use strict';

// The finance page already enforces its existing role/capability gate.
window.CostingWorkspace = (() => {
    const state = { initialized: false, generation: 0, templates: [], current: null, preview: null, plans: [], planSummaries: new Map(), actual: null, group: null, managementSources: [] };
    const $ = id => document.getElementById(id);
    async function request(...args) {
        const generation = state.generation;
        const stale = () => Object.assign(new Error('Бізнес змінився під час запиту. Перевірте список перед повтором.'), { stale: true });
        try {
            const data = await apiRequest(...args);
            if (generation !== state.generation) throw stale();
            return data;
        } catch (error) {
            throw generation === state.generation ? error : stale();
        }
    }
    const kyivToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
    const kinds = { lesson: 'Заняття', session: 'Сеанс', rental: 'Оренда', service: 'Послуга', agency_order: 'Агентське замовлення', admission_day: 'День парку' };
    const bases = { execution: 'за проведення', hour: 'за годину', participant: 'за учасника', unit: 'за одиницю', percent: 'відсоток' };
    const sections = new Set(['template', 'plan', 'actual', 'group', 'management']);

    function showSection(name, historyMode = null) {
        const section = sections.has(name) ? name : 'actual';
        document.querySelectorAll('#tabCosting [data-cost-section]').forEach(card => {
            card.hidden = card.dataset.costSection !== section;
        });
        document.querySelectorAll('#tabCosting [data-cost-nav]').forEach(button => {
            if (button.dataset.costNav === section) button.setAttribute('aria-current', 'step');
            else button.removeAttribute('aria-current');
        });
        const nav = document.querySelector('.cost-workspace-nav');
        const active = nav.querySelector('[aria-current="step"]');
        const revealActive = () => {
            const delta = active.getBoundingClientRect().left - nav.getBoundingClientRect().left;
            nav.scrollLeft += delta - 12;
        };
        revealActive();
        window.requestAnimationFrame(revealActive);
        if (historyMode) {
            const url = new URL(window.location.href);
            url.searchParams.set('costSection', section);
            window.history[historyMode === 'replace' ? 'replaceState' : 'pushState']({ costSection: section }, '', url);
        }
    }

    function updateWorkspaceSummary() {
        const selected = state.plans.find(plan => String(plan.id) === $('costActualPlan').value);
        const element = $('costWorkspaceSummary');
        if (!selected) {
            element.innerHTML = `<strong>Собівартість виконання послуги</strong><small>${state.plans.length
                ? `Збережено планів: ${state.plans.length}${state.plansHasMore ? ' і більше' : ''}. Оберіть виконання в розділі «Факт і звірка».`
                : 'Оберіть шаблон і створіть план заняття, оренди, сеансу або іншої послуги.'}</small>`;
            return;
        }
        const complete = state.actual?.target && String(state.actual.target.id) === String(selected.id) && state.actual.summary?.actualComplete;
        element.innerHTML = `<strong>${escapeHtml(selected.execution_label)} · ${escapeHtml(selected.execution_date)}</strong>
            <span>Планова виручка: <b>${uahFromMinor(selected.revenue_minor)}</b> · Планові прямі витрати: <b>${uahFromMinor(selected.direct_cost_minor)}</b> · Плановий внесок: <b>${uahFromMinor(selected.contribution_minor)}</b></span>
            <small>${complete ? 'Факт звірено; подробиці — у розділі «Факт і звірка».' : 'Фактичний внесок ще не підтверджено або звірку не завершено.'}</small>`;
    }

    function updateManagementFields() {
        const kind = $('costManagementKind').value;
        const source = state.managementSources.find(item => String(item.id) === $('costManagementSource').value);
        document.querySelectorAll('#costManagementTechnical [data-cost-management-for]').forEach(label => {
            const input = label.querySelector('input');
            const applicable = label.dataset.costManagementFor.split(' ').includes(kind) &&
                (input.id !== 'costManagementRefundId' || !source || source.semantic === 'refund');
            label.hidden = !applicable;
            input.disabled = !applicable;
            if (!applicable) input.value = '';
        });
    }

    function updateAttendanceField() {
        const visible = $('costManagementEvidence').value === 'attendance';
        $('costManagementAttendanceField').hidden = !visible;
        $('costManagementAttendanceId').disabled = !visible;
        if (!visible) $('costManagementAttendanceId').value = '';
    }

    function minorFromUah(value, field) {
        const text = String(value ?? '').trim().replace(',', '.');
        if (!/^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.test(text)) throw new Error(`${field}: введіть суму в гривнях, до двох знаків після коми`);
        const [whole, fraction = ''] = text.split('.');
        return (BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2))).toString();
    }

    function signedMinorFromUah(value, field) {
        const text = String(value ?? '').trim().replace(',', '.');
        return text.startsWith('-') ? `-${minorFromUah(text.slice(1), field)}` : minorFromUah(text, field);
    }

    function uahFromMinor(value) {
        const amount = BigInt(value || '0');
        const sign = amount < 0n ? '-' : '';
        const absolute = amount < 0n ? -amount : amount;
        return `${sign}${(absolute / 100n).toLocaleString('uk-UA')},${String(absolute % 100n).padStart(2, '0')} ₴`;
    }

    const errorFields = {
        externalId: 'Номер чека або акта', economicRole: 'Роль у собівартості', category: 'Категорія',
        'correction reason': 'Причина виправлення', 'completion reason': 'Підстава звірки', 'revision reason': 'Причина виправлення складу',
        reason: 'Причина', 'group kind': 'Тип групи', 'group label': 'Назва групи', 'booking ID': 'Номер бронювання', bookingId: 'Номер бронювання',
        participants: 'Кількість учасників', paidParticipants: 'Кількість платних учасників', durationMinutes: 'Тривалість', units: 'Кількість одиниць',
        discountBps: 'Знижка', discountMinor: 'Додаткова знижка', percentBps: 'Відсоток', revenueRateMinor: 'Ставка виручки',
        revenueOverrideMinor: 'Сума виручки', hourlyRateMinor: 'Ставка за годину', 'hourly rate': 'Ставка за годину', amountMinor: 'Сума',
        'Expected amount': 'Очікувана сума', effectiveFrom: 'Дата, з якої діє шаблон', executionDate: 'Дата виконання', effectOn: 'Дата визнання',
        performedOn: 'Дата виконання', from: 'Початкова дата', to: 'Кінцева дата', templateId: 'Шаблон', planId: 'Виконання', sourceId: 'Джерело',
        'Source ID': 'Джерело', financeTransactionId: 'Номер фінансової операції', hrTimeRecordId: 'Номер запису робочого часу',
        originalLinkId: 'Номер початкового зв’язку', paymentOrderId: 'Номер платежу', paymentRefundId: 'Номер повернення',
        payrollInstallmentId: 'Номер зарплатної виплати', 'attendance ID': 'Номер запису відвідування', ID: 'Номер запису'
    };

    // The server answers in English for its own tests and logs; people see the Ukrainian text from this list.
    const errorTexts = [
        [/already belongs to an aggregate|already linked to another execution/i, 'Цей план або номер джерела вже прив’язаний до іншого виконання.'],
        [/already exists with different evidence/i, 'Джерело вже має іншу суму або підставу. Використайте виправлення з причиною.'],
        [/Resolve estimated sources/i, 'Спочатку замініть усі оцінки цієї категорії підтвердженими записами.'],
        [/already saved|already linked/i, 'Цей запис уже збережено. Оновіть список перед повторною дією.'],
        [/Canonical amount differs/i, 'Сума не збігається з канонічним записом.'],
        [/Group composition changed|Concurrent group change/i, 'Склад групи вже змінився. Оновіть групу й повторіть виправлення.'],
        [/Group composition is unchanged/i, 'Склад не змінився. Виберіть інші складові перед збереженням.'],
        [/Group needs 1–200/i, 'У групі має бути від 1 до 200 виконань.'],
        [/Each group member needs unique/i, 'Кожне виконання можна додати до групи лише раз. Оновіть сторінку й виберіть склад ще раз.'],
        [/Each member must contribute/i, 'Для кожного виконання в групі виберіть виручку, витрати або обидві складові.'],
        [/Nested groups/i, 'Групу не можна додати до іншої групи: виберіть окремі виконання.'],
        [/initial composition is incomplete|no composition revision/i, 'У цієї групи не збережено початкового складу. Створіть нову групу.'],
        [/Execution not found/i, 'Виконання не знайдено в поточному бізнесі.'],
        [/Template not found/i, 'Шаблон не знайдено в поточному бізнесі.'],
        [/Booking not found/i, 'Бронювання не знайдено в поточному бізнесі.'],
        [/Finance transaction not found/i, 'Фінансову операцію не знайдено в поточному бізнесі.'],
        [/Payment order not found/i, 'Платіж не знайдено в поточному бізнесі.'],
        [/Payroll installment not found/i, 'Зарплатну виплату не знайдено в поточному бізнесі.'],
        [/Refund not found/i, 'Повернення не знайдено в поточному бізнесі.'],
        [/source not found/i, 'Джерело не знайдено в поточному бізнесі.'],
        [/Execution label must be/i, 'Назва виконання має містити від 1 до 200 символів.'],
        [/Template name must be/i, 'Назва шаблону має містити від 1 до 160 символів.'],
        [/Template version changed/i, 'Шаблон уже змінився. Натисніть «Розрахувати» ще раз.'],
        [/No costing template version applies/i, 'На цю дату шаблон ще не діє. Виберіть пізнішу дату або створіть версію з ранішою датою.'],
        [/Enter 1–50 direct cost lines/i, 'Додайте від 1 до 50 рядків прямих витрат.'],
        [/Each cost line needs a label/i, 'Кожному рядку витрат потрібна назва до 120 символів.'],
        [/Cost line codes must be unique/i, 'Рядки витрат повторюються. Видаліть зайвий рядок і додайте його заново.'],
        [/Percentage line needs/i, 'Для рядка з відсотком виберіть, від чого він рахується: від виручки чи від прямих витрат.'],
        [/Discount cannot exceed/i, 'Знижка не може бути більшою за виручку.'],
        [/paidParticipants cannot exceed/i, 'Платних учасників не може бути більше, ніж усіх учасників.'],
        [/line quantity|lineQuantities/i, 'Перевірте кількості в рядках витрат.'],
        [/calculation denominator|Calculation exceeds|Margin exceeds/i, 'Числа завеликі або порожні для розрахунку. Перевірте кількості й ставки.'],
        [/from must not be after to/i, 'Початкова дата не може бути пізнішою за кінцеву.'],
        [/Direct cost records must be nonnegative/i, 'Витрата має бути нулем або більшою сумою з видом «Витрата».'],
        [/Revenue sign must match/i, 'Знак суми не відповідає виду запису: повернення вводять з мінусом, нарахування — без мінуса.'],
        [/Estimated evidence/i, 'Оцінку не можна провести в прибутки й збитки. Спершу замініть її підтвердженим записом.'],
        [/Direct cost uses the finance recognition date/i, 'Для прямої витрати дату визнання бере сама фінансова операція.'],
        [/exact booking fixed on this execution/i, 'Для заробленої виручки потрібне бронювання, вказане в цьому виконанні.'],
        [/Canonical booking is missing/i, 'Бронювання не знайдено або воно ще не підтверджує виконання.'],
        [/Confirmed execution performance/i, 'Спершу підтвердьте, що послугу виконано на цю дату.'],
        [/Finance transaction already represents/i, 'Цю фінансову операцію вже враховано в іншому записі.'],
        [/Finance transaction type does not match/i, 'Вид фінансової операції не підходить: для виручки потрібен дохід, для витрат — витрата.'],
        [/Finance and actual amounts differ/i, 'Сума фінансової операції відрізняється від суми джерела.'],
        [/Revenue allocations exceed/i, 'Разом джерела перевищують суму цього доходу. Перевірте, які джерела вже до нього прив’язано.'],
        [/Approved payroll and its linked/i, 'Потрібна затверджена зарплатна виплата з прив’язаною фінансовою витратою.'],
        [/labor allocations exceed approved payroll/i, 'Розподілена оплата праці перевищує затверджену зарплату.'],
        [/Labor allocations exceed the finance/i, 'Розподілена оплата праці перевищує суму фінансової витрати.'],
        [/Hourly allocations exceed/i, 'Розподілений час перевищує підтверджений робочий час.'],
        [/Hourly rate\/minutes/i, 'Перевірте ставку за годину й кількість хвилин.'],
        [/Confirmed time, staff/i, 'Підтверджений час, працівник і сума мають збігатися з джерелом.'],
        [/Explicit negative revenue correction/i, 'Для зменшення виручки потрібен окремий запис із сумою зі знаком мінус.'],
        [/Refund already represents/i, 'Це повернення вже враховано в іншому виправленні виручки.'],
        [/Refund does not match/i, 'Повернення не відповідає початковому платежу або сумі виправлення.'],
        [/Refund reference amount/i, 'Суму повернення вводять з мінусом або нулем.'],
        [/Only refund references/i, 'Від’ємну суму можна вказати лише для повернення.'],
        [/Original earned revenue lacks/i, 'У початкової виручки немає прив’язаного платежу.'],
        [/Revenue corrections exceed/i, 'Виправлення разом перевищують початкову зароблену суму.'],
        [/Correction must follow/i, 'Виправляти можна лише вже проведену виручку цього виконання.'],
        [/unresolved hourly share/i, 'Нерозподілений час має залишитися на своїй початковій даті.'],
        [/Source category, sign, or semantic/i, 'Категорія, знак або вид джерела не підходить для цього запису.'],
        [/no active evidence to correct/i, 'У цього джерела немає чинного запису, який можна виправити.'],
        [/reconciliation changed/i, 'Звірка вже змінилася. Оновіть сторінку й повторіть.'],
        [/Performance changed/i, 'Стан виконання вже змінився. Оновіть сторінку й повторіть.'],
        [/Present attendance/i, 'На цю дату немає відмітки про присутність.'],
        [/Attendance can confirm only/i, 'Відвідуванням можна підтвердити лише заняття.'],
        [/Attendance has no monetary/i, 'Запис відвідування не містить суми.'],
        [/separate policy/i, 'Оплату абонемента або без бронювання поки не можна розподілити на виконання.'],
        [/category and isComplete/i, 'Виберіть категорію та позначте, чи її звірено.'],
        [/state must be performed or voided/i, 'Виберіть, чи послугу виконано, чи виконання скасовано.'],
        [/reason must be 1–300/i, 'Вкажіть причину: від 1 до 300 символів.'],
        [/clientKey must be a UUID/i, 'Не вдалося зберегти план. Натисніть «Розрахувати» ще раз.'],
        [/Unsupported/i, 'Вибрано значення, якого немає у списку. Оновіть сторінку й виберіть ще раз.'],
        [/Internal server error/i, 'Помилка на сервері. Спробуйте ще раз трохи пізніше.']
    ];

    function fieldError(value) {
        const field = name => errorFields[name] || (/rateMinor$/.test(name) ? 'Ставка витрат' : 'Одне з полів');
        const match = pattern => value.match(pattern);
        let found = match(/^Invalid (.+)$/);
        if (found) return `${field(found[1])}: порожнє, задовге або має зайві символи.`;
        found = match(/^expectedRevision must be/);
        if (found) return 'Запис уже змінився. Оновіть сторінку й повторіть.';
        found = match(/^(.+?) must be (?:a valid )?YYYY-MM-DD/);
        if (found) return `${field(found[1])}: вкажіть правильну дату.`;
        found = match(/^(.+?) must be a positive (?:ID|integer)$/);
        if (found) return `${field(found[1])}: вкажіть номер цифрами, без зайвих символів.`;
        found = match(/^(.+?) must be an integer from 0 to (\d+)$/);
        if (found) return `${field(found[1])}: вкажіть ціле число від 0 до ${Number(found[2]).toLocaleString('uk-UA')}.`;
        found = match(/^(.+?) must be (?:a non-negative integer amount|a signed integer|integer minor)/);
        if (found) return `${field(found[1])}: вкажіть суму в гривнях.`;
        found = match(/^(.+?) must be at most (\d+) characters$/);
        if (found) return `${field(found[1])}: не більше ${found[2]} символів.`;
        found = match(/^(.+?) exceeds (?:the )?supported/);
        if (found) return `${errorFields[found[1]] || 'Сума'}: завелике число.`;
        return '';
    }

    function friendlyError(message) {
        const value = String(message || 'Помилка запиту');
        if (/[а-яіїєґ]/i.test(value)) return value;
        const known = errorTexts.find(([pattern]) => pattern.test(value));
        return known?.[1] || fieldError(value) || 'Не вдалося виконати дію. Перевірте введені дані й спробуйте ще раз.';
    }

    function inputUah(value) {
        const absolute = BigInt(value || '0');
        return `${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
    }

    function bpsFromPercent(value, field) {
        const text = String(value ?? '').trim().replace(',', '.');
        if (!/^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.test(text)) throw new Error(`${field}: введіть відсоток до двох знаків після коми`);
        const [whole, fraction = ''] = text.split('.');
        const bps = Number(whole) * 100 + Number((fraction + '00').slice(0, 2));
        if (!Number.isSafeInteger(bps) || bps > 10000) throw new Error(`${field}: максимум 100%`);
        return bps;
    }

    function status(message, error = false) {
        const element = $('costStatus');
        element.hidden = !message;
        element.classList.toggle('error', error);
        element.textContent = error ? friendlyError(message) : (message || '');
    }

    function invalidatePreview() {
        state.preview = null;
        $('costSavePlan').disabled = true;
        $('costPreviewResult').hidden = true;
    }

    function addLine(line = {}) {
        const row = document.createElement('div');
        row.className = 'cost-line';
        row.dataset.code = line.code || '';
        row.innerHTML = `<label>Витрата<input data-field="label" maxlength="120" placeholder="Викладач, матеріали…"></label>
            <label>Основа<select data-field="basis"><option value="execution">проведення</option><option value="hour">година</option><option value="participant">учасник</option><option value="unit">одиниця</option><option value="percent">відсоток</option></select></label>
            <label data-rate-label>Ставка, ₴<input data-field="rate" inputmode="decimal" placeholder="0.00"></label>
            <label data-base-label style="display:none">Від чого<select data-field="percentBase"><option value="revenue">виручки після знижки</option><option value="base_direct_cost">базових прямих витрат</option></select></label>
            <button type="button" class="btn-page-secondary" data-remove-line aria-label="Видалити рядок витрат">×</button>`;
        row.querySelector('[data-field="label"]').value = line.label || '';
        row.querySelector('[data-field="basis"]').value = line.basis || 'execution';
        row.querySelector('[data-field="rate"]').value = line.basis === 'percent' ? String((line.percentBps || 0) / 100) : (line.rateMinor === undefined ? '' : inputUah(line.rateMinor));
        row.querySelector('[data-field="percentBase"]').value = line.percentBase || 'revenue';
        row.querySelector('[data-field="basis"]').addEventListener('change', () => {
            const percent = row.querySelector('[data-field="basis"]').value === 'percent';
            row.querySelector('[data-rate-label]').firstChild.textContent = percent ? 'Ставка, %' : 'Ставка, ₴';
            row.querySelector('[data-base-label]').style.display = percent ? '' : 'none';
            row.querySelector('[data-field="rate"]').value = '';
        });
        if (line.basis === 'percent') {
            row.querySelector('[data-rate-label]').firstChild.textContent = 'Ставка, %';
            row.querySelector('[data-base-label]').style.display = '';
        }
        row.querySelector('[data-remove-line]').addEventListener('click', () => row.remove());
        $('costLines').appendChild(row);
    }

    function readDefinition() {
        const rows = [...$('costLines').querySelectorAll('.cost-line')];
        if (!rows.length) throw new Error('Додайте хоча б один рядок прямих витрат');
        const used = new Set();
        const lines = rows.map((row, index) => {
            const label = row.querySelector('[data-field="label"]').value.trim();
            if (!label) throw new Error(`Рядок ${index + 1}: вкажіть назву витрати`);
            let code = row.dataset.code;
            if (!code) {
                let suffix = index + 1;
                while (used.has(`line_${suffix}`) || rows.some(other => other !== row && other.dataset.code === `line_${suffix}`)) suffix += 1;
                code = `line_${suffix}`;
                row.dataset.code = code;
            }
            used.add(code);
            const basis = row.querySelector('[data-field="basis"]').value;
            const value = row.querySelector('[data-field="rate"]').value;
            return basis === 'percent'
                ? { code, label, basis, percentBps: bpsFromPercent(value, label), percentBase: row.querySelector('[data-field="percentBase"]').value }
                : { code, label, basis, rateMinor: minorFromUah(value, label) };
        });
        return {
            revenueBasis: $('costRevenueBasis').value,
            revenueRateMinor: minorFromUah($('costRevenueRate').value, 'Ціна'), lines
        };
    }

    function renderDefinition(definition) {
        $('costRevenueBasis').value = definition.revenueBasis;
        $('costRevenueRate').value = inputUah(definition.revenueRateMinor);
        $('costLines').replaceChildren();
        definition.lines.forEach(addLine);
        $('costLineQuantities').replaceChildren();
        definition.lines.filter(line => line.basis === 'unit').forEach(line => {
            const label = document.createElement('label');
            label.textContent = `Кількість: ${line.label}`;
            const input = document.createElement('input');
            // Empty means «same as the units sold»; the calculator then takes the units itself.
            input.type = 'number'; input.min = '0'; input.step = '1'; input.value = '';
            input.placeholder = 'як одиниць продажу';
            input.dataset.lineQuantity = line.code;
            label.appendChild(input);
            $('costLineQuantities').appendChild(label);
        });
    }

    async function refreshTemplates(selectedId = null) {
        const data = await request('GET', '/api/finance/costing/templates');
        state.templates = data.templates || [];
        const select = $('costTemplateSelect');
        select.replaceChildren(new Option('Новий шаблон', ''));
        state.templates.forEach(template => select.add(new Option(`${template.name} · ${kinds[template.kind] || template.kind}`, template.id)));
        select.value = selectedId === null ? '' : String(selectedId);
        await selectTemplate();
    }

    async function selectTemplate() {
        invalidatePreview();
        const templateId = $('costTemplateSelect').value;
        state.current = null;
        if (!templateId) {
            $('costTemplateName').disabled = false;
            $('costTemplateKind').disabled = false;
            $('costTemplateName').value = '';
            $('costTemplateKind').value = 'lesson';
            $('costRevenueRate').value = '';
            $('costRevenueBasis').value = 'execution';
            $('costLines').replaceChildren();
            $('costLineQuantities').replaceChildren();
            addLine();
            $('costSaveTemplate').textContent = 'Зберегти шаблон';
            return;
        }
        const data = await request('GET', `/api/finance/costing/templates/${encodeURIComponent(templateId)}`);
        state.current = data;
        $('costTemplateName').value = data.template.name;
        $('costTemplateName').disabled = true;
        $('costTemplateKind').value = data.template.kind;
        $('costTemplateKind').disabled = true;
        const version = data.versions.find(item => item.effective_from <= kyivToday()) || data.versions[0];
        state.displayedVersionId = String(version.id);
        renderDefinition(version.definition);
        $('costSaveTemplate').textContent = 'Зберегти нову версію';
        status(`Показана версія ${version.version_number}. Дата плану визначає, яку версію застосувати.`);
    }

    async function saveTemplate() {
        const button = $('costSaveTemplate');
        if (button.disabled) return;
        button.disabled = true;
        try {
            status('Зберігаю шаблон…');
            const definition = readDefinition();
            const effectiveFrom = $('costEffectiveFrom').value;
            const selectedId = $('costTemplateSelect').value;
            const response = selectedId
                ? await request('POST', `/api/finance/costing/templates/${encodeURIComponent(selectedId)}/versions`, { effectiveFrom, definition })
                : await request('POST', '/api/finance/costing/templates', {
                    name: $('costTemplateName').value.trim(), kind: $('costTemplateKind').value, effectiveFrom, definition
                });
            await refreshTemplates(selectedId || response.template.id);
            status(`Збережено версію ${response.version.version_number}.`);
        } catch (error) { status(error.message, true); }
        finally { button.disabled = false; }
    }

    function readInputs() {
        const hours = String($('costHours').value).trim().replace(',', '.');
        if (!/^(0|[1-9]\d*)(?:\.\d{1,2})?$/.test(hours)) throw new Error('Тривалість має бути невід’ємним числом годин');
        const durationMinutes = Math.round(Number(hours) * 60);
        const lineQuantities = {};
        $('costLineQuantities').querySelectorAll('[data-line-quantity]').forEach(input => {
            if (input.validity?.badInput) throw new Error('Перевірте кількості в рядках витрат.');
            if (input.value.trim() !== '') lineQuantities[input.dataset.lineQuantity] = Number(input.value);
        });
        return {
            participants: Number($('costParticipants').value),
            paidParticipants: Number($('costPaidParticipants').value),
            durationMinutes, units: Number($('costUnits').value),
            discountBps: bpsFromPercent($('costDiscountPercent').value, 'Знижка'),
            discountMinor: minorFromUah($('costDiscountMoney').value, 'Додаткова знижка'), lineQuantities
        };
    }

    function breakEvenText(calculation) {
        if (calculation.breakEvenParticipants === null) return '';
        const free = Number(calculation.inputs?.participants || 0) - Number(calculation.inputs?.paidParticipants || 0);
        return `<p>Беззбитковість: ${calculation.breakEvenParticipants} платних учасників${free > 0
            ? `, якщо безкоштовних залишиться стільки ж (${free})` : ''}.</p>`;
    }

    function renderPreview(calculation, version) {
        const el = $('costPreviewResult');
        const margin = calculation.marginBps === null ? 'н/д' : `${(calculation.marginBps / 100).toFixed(2)}%`;
        el.innerHTML = `<div>Версія ${escapeHtml(String(version.number))} · діє з ${escapeHtml(version.effectiveFrom)}</div>
            <div class="cost-result-grid">
                <div>Виручка після знижки<strong>${uahFromMinor(calculation.revenueMinor)}</strong></div>
                <div>Прямі витрати<strong>${uahFromMinor(calculation.directCostMinor)}</strong></div>
                <div>Внесок після прямих витрат<strong>${uahFromMinor(calculation.contributionMinor)}</strong></div>
                <div>Маржа від виручки<strong>${margin}</strong></div>
            </div>
            ${breakEvenText(calculation)}
            <ul>${calculation.lines.map(line => `<li>${escapeHtml(line.label)} · ${bases[line.basis]} · ${line.classification === 'fixed' ? 'фіксована' : 'змінна'}: ${uahFromMinor(line.amountMinor)}</li>`).join('')}</ul>`;
        el.hidden = false;
    }

    async function preview() {
        try {
            invalidatePreview();
            const templateId = $('costTemplateSelect').value;
            if (!templateId) throw new Error('Спершу збережіть і виберіть шаблон');
            const executionDate = $('costExecutionDate').value;
            const inputs = readInputs();
            status('Розраховую…');
            const response = await request('POST', '/api/finance/costing/preview', { templateId, executionDate, inputs });
            if (String(response.version.id) !== state.displayedVersionId) {
                const effectiveVersion = state.current?.versions.find(item => String(item.id) === String(response.version.id));
                if (effectiveVersion) {
                    state.displayedVersionId = String(effectiveVersion.id);
                    renderDefinition(effectiveVersion.definition);
                    status(`Для цієї дати діє версія ${effectiveVersion.version_number}. Перевірте кількості рядків і натисніть «Розрахувати» ще раз.`);
                    return;
                }
            }
            // One key per calculation: a retry after a lost answer cannot save the same plan twice.
            state.preview = { templateId, executionDate, inputs, versionId: response.version.id, clientKey: crypto.randomUUID() };
            renderPreview(response.calculation, response.version);
            $('costSavePlan').disabled = false;
            status('Розрахунок готовий. Збереження створить незмінний плановий знімок.');
        } catch (error) { status(error.message, true); }
    }

    function fillPlanSelects() {
        const select = $('costActualPlan');
        const previous = select.value;
        select.replaceChildren(new Option(state.plans.length ? 'Оберіть виконання' : 'Планів ще немає', ''));
        state.plans.forEach(plan => select.add(new Option(`${plan.execution_label} · ${plan.execution_date}`, plan.id)));
        select.value = state.plans.some(plan => String(plan.id) === previous) ? previous : (state.plans[0] ? String(state.plans[0].id) : '');
        const management = $('costManagementPlan');
        const selectedManagement = management.value;
        management.replaceChildren(new Option(state.plans.length ? 'Оберіть виконання' : 'Планів ще немає', ''));
        state.plans.forEach(plan => management.add(new Option(`${plan.execution_label} · ${plan.execution_date}`, plan.id)));
        management.value = state.plans.some(plan => String(plan.id) === selectedManagement) ? selectedManagement : '';
    }

    async function loadPlanSummaries(offset) {
        try {
            const summaries = await request('GET', `/api/finance/costing/actual/plans/summaries?offset=${offset}`);
            (summaries.plans || []).forEach(item => state.planSummaries.set(String(item.id), item.summary));
        } catch (error) {
            console.warn('[costing] Execution statuses unavailable', error);
        }
    }

    async function refreshPlans() {
        const data = await request('GET', '/api/finance/costing/plans');
        state.plans = data.plans || [];
        state.plansOffset = state.plans.length;
        state.plansHasMore = data.hasMore === true;
        state.planSummaries = new Map();
        const list = $('costPlanList');
        fillPlanSelects();
        renderGroupMembers();
        if (!state.plans.length) { list.textContent = 'Виконань поки немає. Створіть перший план.'; state.actual = null; $('costActualSummary').textContent = 'Спочатку збережіть план.'; updateWorkspaceSummary(); updateNextAction(); return; }
        await loadPlanSummaries(0);
        renderPlanList();
        if ($('costActualPlan').value) await loadActual();
        else updateWorkspaceSummary();
    }

    async function loadMorePlans() {
        const offset = state.plansOffset;
        const data = await request('GET', `/api/finance/costing/plans?offset=${offset}`);
        const known = new Set(state.plans.map(plan => String(plan.id)));
        state.plans.push(...(data.plans || []).filter(plan => !known.has(String(plan.id))));
        state.plansOffset = offset + (data.plans || []).length;
        state.plansHasMore = data.hasMore === true && (data.plans || []).length > 0;
        await loadPlanSummaries(offset);
        fillPlanSelects();
        redrawGroupMembers();
        renderPlanList();
        updateWorkspaceSummary();
    }

    function renderPlanList() {
        const selected = $('costActualPlan').value;
        $('costPlanList').innerHTML = state.plans.map(plan => {
            const summary = state.planSummaries.get(String(plan.id));
            const stateText = !summary ? 'Стан факту недоступний' : summary.actualComplete ? 'Факт звірено'
                : summary.revenue.status === 'missing' && summary.directCost.status === 'missing' ? 'Факт відсутній' : 'Звірка не завершена';
            return `<button type="button" class="cost-execution-item${String(plan.id) === selected ? ' is-selected' : ''}" data-cost-plan-id="${escapeHtml(String(plan.id))}" aria-pressed="${String(plan.id) === selected}">
                <span class="cost-execution-name"><strong>${escapeHtml(plan.execution_label)}</strong><small>${escapeHtml(plan.execution_date)} · ${escapeHtml(plan.template_name)}</small></span>
                <span class="cost-execution-figures"><span>План <b>${uahFromMinor(plan.contribution_minor)}</b></span><span>Факт <b>${summary?.actualComplete ? uahFromMinor(summary.actualContributionMinor) : '—'}</b></span></span>
                <span class="cost-execution-status">${stateText}</span>
            </button>`;
        }).join('') + (state.plansHasMore
            ? `<button type="button" class="btn-page-secondary" data-cost-more-plans>Показати ще · зараз ${state.plans.length}</button>` : '');
    }

    function updateNextAction() {
        const button = $('costNextAction');
        const label = $('costNextActionText');
        const summary = state.actual?.summary;
        if (!summary) { label.textContent = state.plans.length ? 'Оберіть виконання зі списку.' : 'Створіть план для першого виконання.'; button.textContent = 'Створити план'; button.hidden = false; return; }
        if (summary.actualComplete) { label.textContent = 'Виручку й прямі витрати звірено. Деталі залишаються в історії.'; button.hidden = true; return; }
        const needsSource = [summary.revenue, summary.directCost].some(row => row.status === 'missing' || row.estimateMinor !== null);
        label.textContent = needsSource ? 'Додайте підтверджені джерела виручки й прямих витрат.' : 'Підтвердіть повноту обох категорій, включно з нульовими сумами.';
        button.textContent = needsSource ? 'Додати джерело' : 'Звірити повноту';
        button.hidden = false;
    }

    async function savePlan() {
        try {
            if (!state.preview) throw new Error('Спершу оновіть розрахунок');
            const executionLabel = $('costExecutionLabel').value.trim();
            if (!executionLabel) throw new Error('Вкажіть назву виконання');
            $('costSavePlan').disabled = true;
            const payload = { ...state.preview, expectedVersionId: state.preview.versionId, executionLabel,
                bookingId: $('costExecutionBookingId').value.trim() };
            const saved = await request('POST', '/api/finance/costing/plans', payload);
            invalidatePreview();
            await refreshPlans();
            while (state.plansHasMore && !state.plans.some(plan => String(plan.id) === String(saved.planId))) await loadMorePlans();
            $('costActualPlan').value = String(saved.planId);
            await loadActual();
            status('Плановий знімок збережено.');
            showSection('actual', 'push');
        } catch (error) {
            // The first request went through and only its answer was lost: show the saved plan instead of an error.
            if (/This plan was already saved/i.test(error.message)) {
                invalidatePreview();
                await refreshPlans().catch(() => {});
                status('Цей план уже збережено раніше. Він є у списку виконань.');
                return;
            }
            $('costSavePlan').disabled = !state.preview;
            status(error.message, true);
        }
    }

    function actualStatus(message, error = false) {
        const element = $('costActualStatus');
        element.hidden = !message;
        element.classList.toggle('error', error);
        element.textContent = error ? friendlyError(message) : (message || '');
    }

    function renderActual(data) {
        const summary = data.summary;
        const plan = summary.planned;
        const category = (row, label, planned) => `<div>${label}<strong>${uahFromMinor(planned)}</strong>
            <small>Підтверджено: ${row.confirmedMinor === null ? 'ще немає' : uahFromMinor(row.confirmedMinor)} · оцінка: ${row.estimateMinor === null ? 'немає' : uahFromMinor(row.estimateMinor)}</small>
            <small>Стан: ${row.status === 'complete' ? 'звірено' : row.status === 'partial' ? 'неповно' : 'факт відсутній'}</small></div>`;
        $('costActualSummary').innerHTML = `<div class="cost-result-grid">
            ${category(summary.revenue, 'Планова виручка', plan.revenueMinor)}
            ${category(summary.directCost, 'Планові прямі витрати', plan.directCostMinor)}
            <div>Плановий внесок<strong>${uahFromMinor(plan.contributionMinor)}</strong></div>
            <div>Фактичний внесок<strong>${summary.actualComplete ? uahFromMinor(summary.actualContributionMinor) : 'Ще не визначено'}</strong>
                <small>${summary.actualComplete ? `Різниця з планом: ${uahFromMinor(summary.contributionVarianceMinor)} · маржа: ${summary.actualMarginBps === null ? 'н/д' : `${(summary.actualMarginBps / 100).toFixed(2)}%`}` : 'Потрібні фактичні джерела і звірка обох категорій.'}</small></div>
            </div>${summary.actualComplete ? '' : '<p class="cost-pending">Неповний факт: це ще не завершений прибуток.</p>'}`;
        const select = $('costCorrectionSource');
        const selected = select.value;
        select.replaceChildren(new Option('Оберіть джерело', ''));
        data.sources.forEach(source => select.add(new Option(`${source.external_id} · ${source.economic_role} · ${source.evidence_state === 'estimate' ? 'оцінка' : 'підтверджено вручну'}`, source.id)));
        select.value = data.sources.some(source => String(source.id) === selected) ? selected : '';
        $('costActualHistory').innerHTML = data.entries.length ? `<h4>Історія джерел і виправлень</h4>${data.entries.map(entry =>
            `<article>${escapeHtml(entry.external_id)} · ${escapeHtml(entry.economic_role)} · ${entry.entry_type === 'reversal' ? 'сторно' : entry.evidence_state === 'estimate' ? 'оцінка' : 'підтверджено вручну'} · ${uahFromMinor(entry.amount_minor)}${entry.reason ? ` · ${escapeHtml(entry.reason)}` : ''}</article>`).join('')}` : '<p>Фактичних джерел поки немає.</p>';
        state.planSummaries.set(String(data.target.id), summary);
        renderPlanList();
        updateNextAction();
    }

    async function loadActual() {
        const planId = $('costActualPlan').value;
        if (!planId) { state.actual = null; $('costActualSummary').textContent = 'Виберіть збережений план.'; $('costActualHistory').textContent = ''; updateWorkspaceSummary(); updateNextAction(); return; }
        try {
            const data = await request('GET', `/api/finance/costing/actual/plans/${encodeURIComponent(planId)}`);
            state.actual = data;
            renderActual(data);
            updateWorkspaceSummary();
        } catch (error) { actualStatus(error.message, true); updateNextAction(); }
    }

    async function addActualSource() {
        try {
            const planId = $('costActualPlan').value;
            if (!planId) throw new Error('Оберіть виконання');
            const economicRole = $('costSourceRole').value.trim();
            if (!/^[a-z0-9_]{1,80}$/.test(economicRole)) throw new Error('Код економічної ролі: використовуйте малі латинські літери, цифри й _ (до 80 знаків).');
            const payload = { externalId: $('costSourceExternalId').value.trim(), economicRole,
                category: $('costSourceCategory').value, amountMinor: signedMinorFromUah($('costSourceAmount').value, 'Сума'),
                evidenceState: $('costSourceEvidence').value, semantic: $('costSourceSemantic').value };
            const result = await request('POST', `/api/finance/costing/actual/plans/${encodeURIComponent(planId)}/sources`, payload);
            await loadActual();
            actualStatus(result.idempotent ? 'Джерело вже враховано; повтор не додав суму.' : 'Джерело записано. Попередню звірку цієї категорії треба підтвердити знову.');
        } catch (error) { actualStatus(error.message, true); }
    }

    async function previewCanonicalLink() {
        const result = $('costLinkResult');
        try {
            const type = $('costLinkType').value;
            const payload = { type, sourceId: $('costLinkId').value.trim() };
            if (type !== 'education_attendance') payload.expectedAmountMinor = signedMinorFromUah($('costLinkAmount').value, 'Очікувана сума');
            const response = await request('POST', '/api/finance/costing/actual/source-links/preview', payload);
            const preview = response.preview;
            const fields = preview.verifiedFields || [];
            const match = fields.includes('amount') ? 'Перевірено ID, бізнес і суму' :
                fields.includes('id') && preview.canonicalAmountMinor === null && type !== 'education_attendance' ? 'ID і бізнес збігаються; канонічної суми немає' :
                fields.includes('id') && preview.amountMatches === false ? 'ID і бізнес збігаються; сума відрізняється' :
                fields.includes('id') ? 'Перевірено ID і бізнес; цей запис не містить суми' :
                'Посилання не пройшло перевірку';
            const blockerLabels = {
                'Canonical amount differs from the expected amount': 'Сума запису відрізняється від очікуваної.',
                'Canonical amount is unavailable': 'У вихідному записі немає суми.',
                'Booking price is an estimate, not an earned or paid revenue posting': 'Ціна бронювання є оцінкою, а не підтвердженою виручкою чи оплатою.',
                'Booking price is not earned revenue': 'Ціна бронювання ще не є заробленою виручкою.',
                'Attendance identifies a lesson but has no cost/revenue amount': 'Запис відвідування підтверджує заняття, але не містить суми виручки чи витрат.',
                'Attendance has no monetary amount': 'Запис відвідування не містить суми.',
                'Monthly payroll installment has no execution-level earning allocation': 'Місячна зарплатна виплата ще не розподілена між виконаннями.',
                'Payroll report/installment is not approved for single-business allocation': 'Зарплатний звіт або виплата не затверджені для розподілу в цьому бізнесі.',
                'Linked finance transaction must be deduplicated': 'Пов’язану фінансову операцію треба врахувати лише один раз.',
                'Payment status does not resolve earned-revenue recognition': 'Статус платежу сам по собі не підтверджує зароблену виручку.',
                'Refund timing and recognition policy are unresolved': 'Період і правило визнання повернення ще не визначено.'
            };
            const sourceStatus = { confirmed: 'підтверджено', approved: 'затверджено', paid: 'оплачено' };
            result.innerHTML = `<strong>${match}</strong>
                ${fields.includes('id') ? `<p>${preview.canonicalAmountMinor === null ? 'Суми немає' : `Сума запису: ${uahFromMinor(preview.canonicalAmountMinor)}`} · стан: ${escapeHtml(sourceStatus[preview.status] || preview.status || 'невідомий')}</p>` : `<p>${escapeHtml(friendlyError(preview.reason || 'Запис не знайдено в поточному бізнесі'))}</p>`}
                <p>Перевірка посилання не створює фактичного запису й не проводить суму в P&amp;L.</p>
                ${preview.blockers?.length ? `<ul>${preview.blockers.map(blocker => `<li>${escapeHtml(blockerLabels[blocker] || blocker)}</li>`).join('')}</ul>` : ''}`;
            result.hidden = false;
        } catch (error) { result.textContent = friendlyError(error.message); result.hidden = false; }
    }

    function selectCorrectionSource() {
        const source = state.actual?.sources.find(item => String(item.id) === $('costCorrectionSource').value);
        if (!source) return;
        $('costCorrectionAmount').value = inputUah(source.amount_minor.replace(/^-/, ''));
        if (source.amount_minor.startsWith('-')) $('costCorrectionAmount').value = `-${$('costCorrectionAmount').value}`;
        $('costCorrectionEvidence').value = source.evidence_state;
        $('costCorrectionSemantic').value = source.semantic;
    }

    async function correctActualSource() {
        try {
            const sourceId = $('costCorrectionSource').value;
            if (!sourceId) throw new Error('Оберіть джерело для виправлення');
            await request('POST', `/api/finance/costing/actual/sources/${encodeURIComponent(sourceId)}/correct`, {
                amountMinor: signedMinorFromUah($('costCorrectionAmount').value, 'Нова сума'),
                evidenceState: $('costCorrectionEvidence').value, semantic: $('costCorrectionSemantic').value,
                reason: $('costCorrectionReason').value.trim()
            });
            $('costCorrectionReason').value = '';
            await loadActual();
            actualStatus('Виправлення записано зі сторнуванням і новою ревізією. Повторіть звірку категорії.');
        } catch (error) { actualStatus(error.message, true); }
    }

    async function saveCompletion() {
        try {
            const planId = $('costActualPlan').value;
            if (!planId) throw new Error('Оберіть виконання');
            await request('POST', `/api/finance/costing/actual/plans/${encodeURIComponent(planId)}/completions`, {
                category: $('costCompletionCategory').value, isComplete: $('costCompletionConfirmed').checked,
                reason: $('costCompletionReason').value.trim()
            });
            $('costCompletionConfirmed').checked = false;
            $('costCompletionReason').value = '';
            await loadActual();
            actualStatus('Стан звірки записано в історію.');
        } catch (error) { actualStatus(error.message, true); }
    }

    function groupStatus(message, error = false) {
        const element = $('costGroupStatus');
        element.hidden = !message;
        element.classList.toggle('error', error);
        element.textContent = error ? friendlyError(message) : (message || '');
    }

    function renderGroupMembers(containerId = 'costGroupMembers', selected = []) {
        const container = $(containerId);
        // Members outside the loaded page must stay visible, otherwise saving the group would drop them.
        const loaded = new Set(state.plans.map(plan => String(plan.id)));
        const rows = [...selected.filter(member => !loaded.has(String(member.planId))).map(member => ({
            id: member.planId, execution_label: member.execution_label || `Виконання № ${member.planId}`,
            execution_date: member.execution_date || '', template_name: member.template_name || '',
            revenue_minor: member.summary?.planned?.revenueMinor, direct_cost_minor: member.summary?.planned?.directCostMinor
        })), ...state.plans];
        if (!rows.length) { container.textContent = 'Спочатку створіть плани виконань.'; return; }
        container.innerHTML = rows.map(plan => {
            const member = selected.find(item => String(item.planId) === String(plan.id));
            return `<article data-plan-id="${escapeHtml(String(plan.id))}">
            <div><strong>${escapeHtml(plan.execution_label)}</strong><small>${escapeHtml([plan.execution_date, plan.template_name].filter(Boolean).join(' · '))}</small>
            <span class="cost-plan-amounts"><span>Планова виручка: <b>${uahFromMinor(plan.revenue_minor)}</b></span><span>Планові прямі витрати: <b>${uahFromMinor(plan.direct_cost_minor)}</b></span></span>
            <small>Знята позначка виключає відповідну планову суму зі складу групи; вона не означає нульовий факт.</small></div>
            <div class="cost-group-options"><label><input type="checkbox" data-include-revenue${member?.include_plan_revenue ? ' checked' : ''}> Включити виручку</label>
            <label><input type="checkbox" data-include-cost${member?.include_plan_direct_cost ? ' checked' : ''}> Включити витрати</label></div></article>`;
        }).join('');
    }

    // Adds newly loaded plans without losing the boxes already ticked by the person.
    function redrawGroupMembers() {
        const ticked = containerId => new Map(selectedGroupMembers(containerId).map(member => [String(member.planId), {
            planId: member.planId, include_plan_revenue: member.includePlanRevenue, include_plan_direct_cost: member.includePlanDirectCost
        }]));
        renderGroupMembers('costGroupMembers', [...ticked('costGroupMembers').values()]);
        if (!state.group) return;
        const edited = ticked('costGroupEditMembers');
        const current = state.group.members.map(member => ({ ...member, include_plan_revenue: false, include_plan_direct_cost: false,
            ...edited.get(String(member.planId)) }));
        const currentIds = new Set(current.map(member => String(member.planId)));
        renderGroupMembers('costGroupEditMembers', [...current, ...[...edited.values()].filter(member => !currentIds.has(String(member.planId)))]);
    }

    function selectedGroupMembers(containerId) {
        return [...$(containerId).querySelectorAll('[data-plan-id]')].map(row => ({
            planId: row.dataset.planId,
            includePlanRevenue: row.querySelector('[data-include-revenue]').checked,
            includePlanDirectCost: row.querySelector('[data-include-cost]').checked
        })).filter(member => member.includePlanRevenue || member.includePlanDirectCost);
    }

    async function refreshGroups(selectedId = null) {
        const data = await request('GET', '/api/finance/costing/actual/groups');
        const select = $('costGroupSelect');
        const previous = selectedId === null ? select.value : String(selectedId);
        const groups = data.groups || [];
        select.replaceChildren(new Option(groups.length ? 'Оберіть групу' : 'Груп ще немає', ''));
        const groupKinds = { course: 'курс', session: 'сеанс', day: 'день' };
        groups.forEach(group => select.add(new Option(`${group.label} · ${groupKinds[group.kind] || group.kind}`, group.id)));
        select.value = groups.some(group => String(group.id) === previous) ? previous : '';
        await loadGroup();
    }

    async function loadGroup() {
        const groupId = $('costGroupSelect').value;
        $('costGroupCompletion').hidden = true;
        if (!groupId) {
            state.group = null;
            $('costGroupSummary').textContent = 'Виберіть збережену групу або створіть нову.';
            $('costGroupEditMembers').textContent = 'Оберіть групу для виправлення складу.';
            $('costGroupHistory').replaceChildren();
            return;
        }
        try {
            const data = await request('GET', `/api/finance/costing/actual/groups/${encodeURIComponent(groupId)}`);
            state.group = data;
            const summary = data.summary;
            const members = data.members.map(member => {
                const plan = state.plans.find(item => String(item.id) === String(member.planId));
                const revenue = member.include_plan_revenue ? `Виручка ${uahFromMinor(member.summary.planned.revenueMinor)} · ${member.summary.revenue.status === 'complete' ? 'факт звірено' : 'факт не завершено'}` : 'Виручку виключено';
                const cost = member.include_plan_direct_cost ? `Витрати ${uahFromMinor(member.summary.planned.directCostMinor)} · ${member.summary.directCost.status === 'complete' ? 'факт звірено' : 'факт не завершено'}` : 'Витрати виключено';
                return `<article><strong>${escapeHtml(plan?.execution_label || member.execution_label || `Виконання № ${member.planId}`)}</strong><span>${revenue}</span><span>${cost}</span></article>`;
            });
            $('costGroupSummary').innerHTML = `<strong>${escapeHtml(data.group.label)} · ревізія ${data.revision}</strong><div class="cost-result-grid">
                <div>Планова виручка<strong>${uahFromMinor(summary.planned.revenueMinor)}</strong></div>
                <div>Планові прямі витрати<strong>${uahFromMinor(summary.planned.directCostMinor)}</strong></div>
                <div>Плановий внесок<strong>${uahFromMinor(summary.planned.contributionMinor)}</strong></div>
                <div>Фактичний внесок<strong>${summary.actualComplete ? uahFromMinor(summary.actualContributionMinor) : 'Ще не визначено'}</strong></div>
            </div><p>${summary.actualComplete ? 'Факт звірено.' : groupMembersComplete(data)
                ? 'Факт усіх виконань звірено. Склад групи змінювався або в ньому є виключена категорія, тому підтвердьте факт групи нижче.'
                : 'Факт одного або кількох виконань групи ще не звірено.'}</p>
             <div class="cost-composition-list">${members.join('')}</div>`;
            $('costGroupCompletion').hidden = summary.actualComplete || !groupMembersComplete(data);
            renderGroupMembers('costGroupEditMembers', data.members);
            $('costGroupHistory').innerHTML = `<h4>Історія складу</h4>${data.history.map(revision => {
                const composition = revision.members.map(member => {
                    const plan = state.plans.find(item => String(item.id) === String(member.plan_id));
                    return `<li>${escapeHtml(plan?.execution_label || member.execution_label || `№ ${member.plan_id}`)}: ${member.include_plan_revenue ? 'виручку включено' : 'виручку виключено'}, ${member.include_plan_direct_cost ? 'витрати включено' : 'витрати виключено'}</li>`;
                }).join('');
                const reason = revision.reason === 'Initial composition' ? 'Початковий склад' : revision.reason;
                return `<article><strong>Ревізія ${revision.revision_number}</strong> · ${escapeHtml(reason)}<ul>${composition}</ul></article>`;
            }).join('')}`;
        } catch (error) { groupStatus(error.message, true); }
    }

    function groupMembersComplete(data) {
        return data.members.length > 0 && data.members.every(member =>
            (!member.include_plan_revenue || member.summary.revenue.status === 'complete') &&
            (!member.include_plan_direct_cost || member.summary.directCost.status === 'complete'));
    }

    async function completeGroup() {
        const button = $('costCompleteGroup');
        if (button.disabled) return;
        try {
            if (!state.group) throw new Error('Спочатку виберіть збережену групу');
            const reason = $('costGroupCompletionReason').value.trim();
            if (!reason) throw new Error('Вкажіть, що саме перевірено');
            button.disabled = true;
            const groupId = state.group.group.id;
            for (const category of ['revenue', 'direct_cost']) {
                await request('POST', `/api/finance/costing/actual/groups/${encodeURIComponent(groupId)}/completions`, {
                    category, isComplete: true, expectedRevision: state.group.revision, reason
                });
            }
            $('costGroupCompletionReason').value = '';
            await loadGroup();
            groupStatus('Факт групи підтверджено.');
        } catch (error) { groupStatus(error.message, true); }
        finally { button.disabled = false; }
    }

    async function createGroup() {
        try {
            const members = selectedGroupMembers('costGroupMembers');
            if (!members.length) throw new Error('Виберіть принаймні один план і складову виручки або витрат');
            const response = await request('POST', '/api/finance/costing/actual/groups', {
                kind: $('costGroupKind').value, label: $('costGroupLabel').value.trim(), members
            });
            await refreshGroups(response.groupId);
            groupStatus('Склад групи збережено як незмінний історичний знімок.');
        } catch (error) { groupStatus(error.message, true); }
    }

    async function saveGroupRevision() {
        try {
            if (!state.group) throw new Error('Спочатку виберіть збережену групу');
            const members = selectedGroupMembers('costGroupEditMembers');
            if (!members.length) throw new Error('Залиште в групі принаймні один план');
            const groupId = state.group.group.id;
            await request('POST', `/api/finance/costing/actual/groups/${encodeURIComponent(groupId)}/revisions`, {
                expectedRevision: state.group.revision,
                reason: $('costGroupRevisionReason').value.trim(), members
            });
            $('costGroupRevisionReason').value = '';
            await refreshGroups(groupId);
            groupStatus('Новий склад збережено. Підтвердьте факт групи ще раз.');
        } catch (error) { groupStatus(error.message, true); }
    }

    function managementStatus(elementId, message, error = false) {
        const element = $(elementId);
        element.hidden = !message;
        element.classList.toggle('error', error);
        element.textContent = error ? friendlyError(message) : message;
    }

    async function loadManagementSources() {
        const select = $('costManagementSource');
        select.replaceChildren(new Option('Оберіть фактичне джерело', ''));
        state.managementSources = [];
        const planId = $('costManagementPlan').value;
        if (!planId) { updateManagementFields(); return; }
        try {
            const detail = await request('GET', `/api/finance/costing/actual/plans/${encodeURIComponent(planId)}`);
            state.managementSources = detail.sources;
            detail.sources.forEach(source => select.add(new Option(
                `${source.external_id} · ${source.category === 'revenue' ? 'виручка' : 'пряма витрата'} · ${uahFromMinor(source.amount_minor)} · ${source.evidence_state === 'confirmed' ? 'підтверджено вручну' : 'оцінка'}`,
                source.id
            )));
            updateManagementFields();
            const plan = state.plans.find(item => String(item.id) === planId);
            if (plan) {
                $('costManagementPerformedOn').value = plan.execution_date;
                $('costManagementEffectOn').value = plan.execution_date;
            }
        } catch (error) { managementStatus('costManagementLinkStatus', error.message, true); }
    }

    async function savePerformance() {
        try {
            const planId = $('costManagementPlan').value;
            if (!planId) throw new Error('Оберіть виконання');
            const url = `/api/finance/costing/management/plans/${encodeURIComponent(planId)}/performance`;
            const current = await request('GET', url);
            const evidenceType = $('costManagementEvidence').value;
            const payload = { expectedRevision: current.current?.revision_number || 0, state: 'performed',
                performedOn: $('costManagementPerformedOn').value, evidenceType,
                reason: $('costManagementPerformanceReason').value.trim() };
            if (evidenceType === 'attendance') payload.evidenceId = $('costManagementAttendanceId').value.trim();
            await request('POST', url, payload);
            $('costManagementEffectOn').value = payload.performedOn;
            managementStatus('costManagementPerformanceStatus', 'Факт виконання додано до незмінної історії.');
        } catch (error) { managementStatus('costManagementPerformanceStatus', error.message, true); }
    }

    async function saveManagementLink() {
        try {
            const sourceId = $('costManagementSource').value;
            if (!sourceId) throw new Error('Оберіть підтверджене фактичне джерело');
            const url = `/api/finance/costing/management/sources/${encodeURIComponent(sourceId)}/links`;
            const current = await request('GET', url);
            const payload = { expectedRevision: current.current?.revision_number || 0,
                kind: $('costManagementKind').value, effectOn: $('costManagementEffectOn').value,
                reason: $('costManagementLinkReason').value.trim() };
            for (const [field, elementId] of [
                ['financeTransactionId', 'costManagementFinanceId'], ['paymentOrderId', 'costManagementPaymentOrderId'],
                ['paymentRefundId', 'costManagementRefundId'], ['originalLinkId', 'costManagementOriginalLinkId'],
                ['payrollInstallmentId', 'costManagementPayrollId'], ['hrTimeRecordId', 'costManagementTimeId'],
                ['confirmedMinutes', 'costManagementMinutes']
            ]) {
                const value = $(elementId).value.trim();
                if (value && !$(elementId).disabled) payload[field] = value;
            }
            if (!$('costManagementHourlyRate').disabled && $('costManagementHourlyRate').value.trim()) {
                payload.hourlyRateMinor = minorFromUah($('costManagementHourlyRate').value, 'Погодинна ставка');
            }
            const saved = await request('POST', url, payload);
            managementStatus('costManagementLinkStatus', `Зв’язок #${saved.link.id} збережено як ревізію ${saved.link.revision_number}. Оновіть звіт.`);
        } catch (error) { managementStatus('costManagementLinkStatus', error.message, true); }
    }

    const managementIssueLabels = {
        'Reconciliation explicitly unresolved': 'Звірку призупинено вручну',
        'Confirmed evidence changed or is no longer active': 'Підтверджене джерело змінилося або більше не активне',
        'Execution performance is absent, voided, or changed': 'Факт виконання відсутній, скасований або змінений',
        'Present attendance evidence changed': 'Підтвердження присутності змінилося',
        'Linked finance transaction is missing or outside this business': 'Фінансова операція відсутня або належить іншому бізнесу',
        'Finance transaction is claimed by multiple economic operations': 'Фінансова операція прив’язана до кількох економічних операцій',
        'Payroll allocations exceed finance expense': 'Розподіл зарплати перевищує фінансову витрату',
        'Revenue allocations exceed the finance income': 'Разом джерела перевищують суму цього доходу',
        'Earned revenue does not match the linked finance income': 'Виручка не збігається з фінансовим надходженням',
        'Canonical booking or cash reference changed': 'Бронювання або платіжний зв’язок змінився',
        'Direct cost does not match the linked finance expense': 'Пряма витрата не збігається з фінансовою витратою',
        'Finance cost recognition date changed': 'Дата визнання фінансової витрати змінилася',
        'Execution performance changed after labor allocation': 'Факт виконання змінився після розподілу праці',
        'Payroll approval, business, or finance link changed': 'Підтвердження зарплати, бізнес або фінансовий зв’язок змінився',
        'Labor allocations exceed the approved installment': 'Розподіл праці перевищує затверджену виплату',
        'Confirmed hourly time or amount changed': 'Підтверджений час або погодинна сума змінилися',
        'Hourly allocations exceed confirmed time': 'Погодинні розподіли перевищують підтверджений час',
        'Original earned revenue is no longer financially valid': 'Початкова виручка більше не проходить фінансову перевірку',
        'Original earned-revenue link is missing or correction is too large': 'Початковий зв’язок відсутній або коригування завелике',
        'Refund is not linked to the original payment': 'Повернення не пов’язане з початковим платежем'
    };
    const managementKinds = {
        earned_revenue: 'Зароблена виручка', direct_cost: 'Пряма витрата', piecework: 'Відрядна праця',
        hourly: 'Погодинна праця', revenue_correction: 'Коригування виручки', unresolved: 'Потребує звірки',
        unallocated_payroll: 'Нерозподілена зарплатна витрата'
    };
    const managementProvenance = {
        linked_finance_transaction: 'зв’язано з фінансовою операцією',
        explicit_correction: 'окреме підтверджене коригування',
        finance_transaction_business_level: 'залишок фінансової витрати бізнесу'
    };

    async function loadManagementReport() {
        const result = $('costManagementSummary');
        try {
            const from = $('costManagementFrom').value;
            const to = $('costManagementTo').value;
            const data = await request('GET', `/api/finance/costing/management/pnl?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
            result.innerHTML = `<div class="cost-result-grid">
                <div>Зароблена виручка<strong>${uahFromMinor(data.summary.earnedRevenueMinor)}</strong></div>
                <div>Прямі й зарплатні витрати<strong>${uahFromMinor(data.summary.directCostMinor)}</strong></div>
                <div>Управлінський внесок<strong>${uahFromMinor(data.summary.contributionMinor)}</strong></div>
            </div><p>Лише звірені операції: ${data.lines.length}. Нерозв’язані зв’язки: ${data.unresolved.length}.
            Незв’язані старі фінансові операції: ${data.legacyUnlinked.finance.count}; фактичні джерела без зв’язку: ${data.legacyUnlinked.costingSourceCount}. Ці суми не додано до підсумку.</p>
            <div class="cost-actual-history">${data.lines.map(line => `<article>${escapeHtml(managementKinds[line.kind] || line.kind)} · ${escapeHtml(line.effectOn)} · ${uahFromMinor(line.amountMinor)} · ${escapeHtml(managementProvenance[line.provenance] || line.provenance)}</article>`).join('')}</div>
            ${data.unresolved.length ? `<div class="cost-actual-history"><strong>Потребують звірки</strong>${data.unresolved.map(item =>
                `<article><strong>${item.linkId == null ? 'Фінансова витрата' : `Зв’язок #${escapeHtml(String(item.linkId))}`}${item.sourceId == null ? '' : ` · джерело #${escapeHtml(String(item.sourceId))}`}${item.financeTransactionId == null ? '' : ` · фінансова операція #${escapeHtml(String(item.financeTransactionId))}`}</strong>
                <ul>${(item.issues || []).map(issue => `<li>${escapeHtml(managementIssueLabels[issue] || String(issue))}</li>`).join('')}</ul></article>`).join('')}</div>` : ''}`;
        } catch (error) { result.textContent = friendlyError(error.message); }
    }

    // Another business must not see the previous one's plans, and a late answer must not bring them back.
    function reset() {
        if (!state.initialized) return;
        state.generation += 1;
        Object.assign(state, { templates: [], current: null, plans: [], plansOffset: 0, plansHasMore: false,
            planSummaries: new Map(), actual: null, group: null, managementSources: [] });
        ['costTemplateSelect', 'costGroupSelect'].forEach(id => { $(id).value = ''; });
        void selectTemplate();
        void loadGroup();
        fillPlanSelects();
        renderGroupMembers();
        void loadActual();
        void loadManagementSources();
        ['costPlanList', 'costPreviewResult', 'costManagementSummary', 'costStatus', 'costActualStatus', 'costGroupStatus']
            .forEach(id => { if ($(id)) $(id).textContent = ''; });
        $('costExecutionLabel').value = '';
        $('costExecutionBookingId').value = '';
        updateWorkspaceSummary();
    }

    async function load() {
        if (!state.initialized) {
            state.initialized = true;
            const today = kyivToday();
            $('costEffectiveFrom').value = today;
            $('costExecutionDate').value = today;
            $('costManagementFrom').value = `${today.slice(0, 8)}01`;
            $('costManagementTo').value = today;
            $('costManagementPerformedOn').value = today;
            $('costManagementEffectOn').value = today;
            document.querySelectorAll('#tabCosting [data-cost-nav]').forEach(button => button.addEventListener('click', () => showSection(button.dataset.costNav, 'push')));
            window.addEventListener('popstate', () => showSection(new URLSearchParams(window.location.search).get('costSection')));
            window.addEventListener('resize', () => showSection(document.querySelector('#tabCosting [data-cost-nav][aria-current="step"]').dataset.costNav));
            showSection(new URLSearchParams(window.location.search).get('costSection'));
            updateAttendanceField();
            updateManagementFields();
            $('costTemplateSelect').addEventListener('change', () => { selectTemplate().catch(error => status(error.message, true)); });
            $('costAddLine').addEventListener('click', () => addLine());
            $('costSaveTemplate').addEventListener('click', saveTemplate);
            $('costPreview').addEventListener('click', preview);
            $('costSavePlan').addEventListener('click', savePlan);
            $('costActualPlan').addEventListener('change', loadActual);
            $('costCompleteGroup').addEventListener('click', completeGroup);
            $('costPlanList').addEventListener('click', event => {
                const more = event.target.closest('[data-cost-more-plans]');
                if (more) {
                    more.disabled = true;
                    loadMorePlans().catch(error => { more.disabled = false; actualStatus(error.message, true); });
                    return;
                }
                const item = event.target.closest('[data-cost-plan-id]');
                if (!item) return;
                $('costActualPlan').value = item.dataset.costPlanId;
                loadActual();
            });
            $('costNextAction').addEventListener('click', () => {
                if (!state.actual) { showSection('plan', 'push'); $('costExecutionLabel').focus(); return; }
                const needsSource = [state.actual.summary.revenue, state.actual.summary.directCost].some(row => row.status === 'missing' || row.estimateMinor !== null);
                const details = $(needsSource ? 'costSourceTools' : 'costReconcileTools');
                details.open = true;
                details.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                details.querySelector('summary').focus();
            });
            $('costAddSource').addEventListener('click', addActualSource);
            $('costPreviewLink').addEventListener('click', previewCanonicalLink);
            $('costLinkType').addEventListener('change', () => {
                const attendance = $('costLinkType').value === 'education_attendance';
                $('costLinkAmount').disabled = attendance;
                $('costLinkAmount').placeholder = $('costLinkType').value === 'payment_refund' ? '-300.00' : '0.00';
                $('costLinkResult').hidden = true;
            });
            $('costCorrectionSource').addEventListener('change', selectCorrectionSource);
            $('costCorrectSource').addEventListener('click', correctActualSource);
            $('costCompleteCategory').addEventListener('click', saveCompletion);
            $('costCreateGroup').addEventListener('click', createGroup);
            $('costSaveGroupRevision').addEventListener('click', saveGroupRevision);
            $('costGroupSelect').addEventListener('change', loadGroup);
            $('costManagementPlan').addEventListener('change', loadManagementSources);
            $('costManagementSource').addEventListener('change', updateManagementFields);
            $('costManagementKind').addEventListener('change', () => {
                updateManagementFields();
                $('costManagementTechnical').open = $('costManagementKind').value !== 'unresolved';
            });
            $('costManagementPerform').addEventListener('click', savePerformance);
            $('costManagementLink').addEventListener('click', saveManagementLink);
            $('costManagementRefresh').addEventListener('click', loadManagementReport);
            $('costManagementEvidence').addEventListener('change', updateAttendanceField);
            $('costSourceCategory').addEventListener('change', () => {
                $('costSourceSemantic').value = $('costSourceCategory').value === 'direct_cost' ? 'cost' : 'charge';
                $('costSourceRole').placeholder = $('costSourceCategory').value === 'direct_cost' ? 'service_cost' : 'service_revenue';
            });
            $('tabCosting').addEventListener('input', event => {
                if (event.target.closest('#costLineQuantities') ||
                    ['costExecutionDate','costParticipants','costPaidParticipants','costHours','costUnits','costDiscountPercent','costDiscountMoney'].includes(event.target.id)) invalidatePreview();
            });
        }
        try {
            await Promise.all([refreshTemplates($('costTemplateSelect').value || null), refreshPlans()]);
            await refreshGroups();
        } catch (error) { if (!error.stale) status(error.message, true); }
    }

    return { load, reset, friendlyError };
})();
