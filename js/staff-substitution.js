/* Shared staff substitution workspace. Uses the existing authenticated API and modal lifecycle. */
(function () {
    'use strict';
    let busy = false;
    const pendingCommands = new Map();
    let operationBusiness = null;
    const host = () => document.getElementById('staffSubstitutionActions');
    const dar = () => host()?.dataset.substitutionBusiness === 'dar';
    const timelineBusiness = () => window.TimelineBusinessContext?.current?.()?.apiValue;
    const isDarSchedule = () => timelineBusiness() === 'dar' && window.TimelineBusinessContext?.presentation?.()?.mode === 'education';
    function currentCabinet() {
        if (dar()) return isDarSchedule() ? 'dar' : null;
        const business = window.CrmBusinessContext ? window.CrmBusinessContext.current() : 'event_genix';
        return business === 'event_genix' ? business : null;
    }
    const canManage = () => ['hr.schedule.manage','hr.payroll.manage','manage_payroll_rules','edit_booking'].every(action => canUseAction(action));
    const canCorrect = () => ['hr.schedule.manage','hr.payroll.manage','manage_payroll_rules','manage_payroll_accrual']
        .every(action => canUseAction(action));
    const labels = { active: 'Заплановано', completed: 'Виконано', cancelled: 'Скасовано' };
    const actions = {create:'Створено',revise:'Умови змінено',complete:'Виконання підтверджено',cancel:'Скасовано'};
    const money = minor => new Intl.NumberFormat('uk-UA', { style: 'currency', currency: 'UAH' }).format((minor || 0) / 100);
    const choice = (key, label, options, value = '') => ({ key, label, type: 'select', required: true, defaultValue: value,
        options: [{ value: '', label: 'Оберіть…' }, ...options.map(([value, label]) => ({ value, label }))] });
    const field = (key, label, value = '', type = 'text', required = true) => ({ key, label, defaultValue: value, type, required });
    const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

    async function request(method, path, body) {
        const business = operationBusiness;
        if (!business || business !== currentCabinet()) {
            throw new Error('Кабінет змінився. Поверніться до нього, щоб продовжити.');
        }
        const isCommand = body != null && pendingCommands.get(business)?.body === body;
        const scope = `${path.includes('?') ? '&' : '?'}businessContext=${business}`;
        const response = await apiCall(method, `/staff-substitutions${path}${scope}`, body);
        if (isCommand && response?.success === false && response?.code) pendingCommands.delete(business);
        if (!isCommand && business !== currentCabinet()) throw new Error('Кабінет змінився. Відкрийте підміни ще раз.');
        if (!response?.success) {
            throw new Error(response?.error || (isCommand
                ? 'З’єднання перервано. Запит збережено до повторної спроби в цьому кабінеті.'
                : 'З’єднання перервано. Повторіть дію.'));
        }
        return response.data;
    }
    async function saveCommand(path, body) {
        if (operationBusiness !== currentCabinet()) throw new Error('Кабінет змінився. Відкрийте підміни ще раз.');
        pendingCommands.set(operationBusiness, { path, body: { ...body, requestKey: crypto.randomUUID() } });
        return resumeCommand();
    }
    async function resumeCommand() {
        const business = operationBusiness;
        const command = pendingCommands.get(business);
        const result = await request('POST', command.path, command.body);
        pendingCommands.delete(business);
        window.dispatchEvent(new CustomEvent('staff-substitution:changed', { detail: { business } }));
        return result;
    }
    function localTime(date, time, offset) {
        if (!time) return null;
        const candidates = ['+02:00', '+03:00'].map(value => `${date}T${time}:00${value}`).filter(value => {
            const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
                hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value));
            const p = Object.fromEntries(parts.map(part => [part.type,part.value]));
            return `${p.year}-${p.month}-${p.day}` === date && `${p.hour}:${p.minute}` === time;
        });
        const value = candidates.length === 1 ? candidates[0] : candidates.find(value => value.endsWith(offset));
        if (!value) throw new Error('Цей час повторюється або пропускається через переведення годинника. Оберіть, перший це раз чи другий.');
        return value;
    }

    const amountText = amountMinor => amountMinor == null ? '' : (amountMinor / 100).toFixed(2);
    const decimalText = value => String(value ?? '').trim().replace(',', '.');
    const signedMoney = amountMinor => `${amountMinor > 0 ? '+' : ''}${money(amountMinor)}`;

    function formatSegments(plan) {
        return plan?.segments?.length ? plan.segments.map(segment =>
            `${segment.shiftStart}–${segment.shiftEnd}${segment.shiftEnd <= segment.shiftStart ? ' (+1 день)' : ''}`).join(', ') : 'без зміни';
    }

    function breakPlanSummary(quote) {
        const source = quote.evidence?.source;
        const allocation = source?.breakAllocation;
        if (!allocation) return '';
        const originalBreak = allocation.beforeMinutes + allocation.afterMinutes;
        const originalPaid = source.originalSegments.reduce((sum, segment) => sum + segment.plannedMinutes, 0)
            + (source.remainder?.plannedMinutes || 0);
        const start = allocation.startDate ? `${allocation.startDate} ${allocation.startTime}` : allocation.startTime;
        const end = allocation.endDate && allocation.startDate !== allocation.endDate
            ? `${allocation.endDate} ${allocation.endTime}` : allocation.endTime;
        return [
            `Підтверджена перерва ${start}–${end} · ${allocation.totalMinutes} хв.`,
            `Замінений працівник: ${originalBreak} хв цієї перерви · ${originalPaid} оплачуваних хв ${source.remainder ? 'у графіку зміни' : 'у плані дня'}.`,
            `Виконавець за підміну: ${allocation.replacementMinutes} хв перерви${source.simultaneousRoles?.length ? '' : ` · ${quote.input.plannedMinutes} оплачуваних хв`}.`
        ].join('\n');
    }

    function simultaneousRoleSummary(quote, catalog) {
        const roles = quote.evidence?.source?.simultaneousRoles;
        if (!roles?.length) return '';
        const name = key => catalog.professions.find(role => role.key === key)?.title || key;
        return [
            `Робочий час для всіх ролей разом — ${quote.input.plannedMinutes} хв.`,
            `Основна роль: ${name(quote.input.professionKey)}.`,
            ...roles.map(role => role.compensationMode === 'unpaid'
                ? `Суміщена роль: ${name(role.professionKey)} · без доплати.`
                : `Суміщена роль: ${name(role.professionKey)} · ${money(role.rateMinor)}/год · за планом ${money(role.amountMinor)}.`),
            'Оплата за суміщені ролі рахується окремо за фактом у табелі. Решта часу й ролі залишаються у графіку заміненого працівника.'
        ].join('\n');
    }

    function plannedOriginalAdjustment(quote) {
        return quote.input?.originalTreatment === 'retain'
            ? quote.payImpact?.original?.amountMinor ?? quote.payImpact?.fixedOriginal?.estimatedMinor : 0;
    }

    function fixedOriginalSummary(quote) {
        const fixed = quote.payImpact?.fixedOriginal;
        if (!fixed) return '';
        const period = fixed.rateUnit === 'day' ? 'денна' : 'місячна';
        return `Звичайна ${period} оплата за планом — ${money(fixed.plannedBeforeMinor)} → ${money(fixed.plannedAfterMinor)}. `
            + `Різниця за планом — ${money(fixed.estimatedMinor)}. `
            + (quote.input.payOverrides?.originalMinor != null ? 'Для цієї підміни діє погоджена ручна сума.' : 'Остаточну різницю розрахує табель.');
    }

    function payOverrideSummary(quote, previousQuote = null) {
        const edited = quote.input?.payOverrides;
        const previous = previousQuote?.input?.payOverrides;
        if (!edited && !previous) return '';
        const originalAmount = value => value.input?.payOverrides?.originalMinor ?? plannedOriginalAdjustment(value);
        const compare = (label, before, after) => {
            if (after == null) return `${label}: автоматичний розрахунок.`;
            return before == null ? `${label}: погоджено ${money(after)}.`
                : `${label}: ${money(before)} → ${money(after)} (різниця ${money(after - before)}).`;
        };
        return [
            edited?.originalMinor != null || previous?.originalMinor != null
                ? compare('Замінений працівник · зміна до оплати за табелем',
                    previousQuote ? originalAmount(previousQuote) : quote.payOverrides?.originalCalculatedMinor, originalAmount(quote))
                : null,
            edited?.replacementMinor != null || previous?.replacementMinor != null
                ? compare('Виконавець · оплата підміни',
                    previousQuote ? previousQuote.estimateMinor : quote.payOverrides?.replacementCalculatedMinor, quote.estimateMinor)
                : null,
            edited ? `Причина ручної зміни: ${edited.reason}` : null
        ].filter(Boolean).join('\n');
    }

    async function editShiftPay(input, quote, { revising = false } = {}) {
        const stored = quote.input?.payOverrides;
        const originalTerms = quote.payImpact?.originalReference;
        const originalAuto = plannedOriginalAdjustment(quote);
        const replacementAuto = quote.payOverrides?.replacementCalculatedMinor ?? (stored?.replacementMinor == null ? quote.estimateMinor : null);
        const defaults = {
            originalPayAmount: amountText(stored?.originalMinor ?? originalAuto),
            replacementPayAmount: amountText(stored?.replacementMinor ?? replacementAuto)
        };
        const collect = values => Object.fromEntries(Object.entries(defaults).map(([key, shown]) => {
            const typed = decimalText(values[key]);
            const storedAmount = key === 'originalPayAmount' ? stored?.originalMinor : stored?.replacementMinor;
            const useAutomatic = typed === '' || (storedAmount == null && shown !== '' && Number(typed) === Number(shown));
            return [key, useAutomatic ? '' : typed];
        }));
        const validAmount = /^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/;
        const validate = values => {
            const { originalPayAmount, replacementPayAmount } = collect(values);
            const original = decimalText(values.originalPayAmount);
            const replacement = decimalText(values.replacementPayAmount);
            if (original && !validAmount.test(originalTerms ? original.replace(/^-/, '') : original)) {
                return { key:'originalPayAmount', message:'Введіть суму для заміненого працівника в гривнях, до двох знаків після коми.' };
            }
            if (replacement && !validAmount.test(replacement)) {
                return { key:'replacementPayAmount', message:'Введіть невід’ємну суму для виконавця в гривнях, до двох знаків після коми.' };
            }
            if ((originalPayAmount !== '' || replacementPayAmount !== '') && !values.payOverrideReason.trim()) {
                return { key:'payOverrideReason', message:'Вкажіть причину ручної зміни оплати.' };
            }
            return null;
        };
        const rate = quote.rate;
        const values = await formModal(revising ? 'Зміна умов оплати підміни' : 'Людина на заміну · ставка', [
            { type:'note', text: [
                rate ? `Ставка для розрахунку: ${money(rate.rateMinor)}.` : 'Стандартну ставку для обраної одиниці не знайдено.',
                originalTerms ? `Звичайна ставка заміненого: ${money(originalTerms.rateMinor)} ${originalTerms.rateUnit === 'day' ? 'за вихід' : 'на місяць'}. У полі нижче вкажіть лише зміну до оплати за табелем. Мінус зменшує її.` : null,
                fixedOriginalSummary(quote),
                'Суми стосуються цієї підміни. Очистіть поле, щоб повернутися до автоматичного розрахунку.'
            ].filter(Boolean).join('\n') },
            choice('rateMode', 'Джерело ставки', [['standard','Стандартна ставка'],['individual','Індивідуальна ставка']],
                revising ? input.rateMode : rate ? 'standard' : 'individual'),
            field('rate', 'Індивідуальна ставка / фіксована сума, грн', revising ? amountText(input.rateMinor) : '', 'text', false),
            field('rateReason', 'Причина індивідуальної ставки', revising ? input.rateReason || '' : '', 'text', false),
            field('originalPayAmount', 'Замінений працівник · зміна до оплати за табелем, грн', defaults.originalPayAmount, 'text', false),
            field('replacementPayAmount', 'Виконавець · оплата підміни, грн', defaults.replacementPayAmount, 'text', false),
            field('payOverrideReason', 'Причина ручної зміни оплати', stored?.reason || '', 'text', false),
            ...(revising ? [field('reason', 'Причина зміни погодження')] : [])
        ], { okText:'Попередній розрахунок', validate });
        if (!values) return null;
        const amounts = collect(values);
        return { ...values, ...amounts, rate: decimalText(values.rate),
            rateMode: amounts.replacementPayAmount !== '' && !values.rate.trim() ? 'standard' : values.rateMode };
    }

    async function create(prefill = {}) {
        const catalog = await request('GET', '/catalog');
        const education = dar();
        const people = catalog.staff.map(person => [String(person.id), person.name]);
        const partial = !education && prefill.sourceType === 'hr_shift' && prefill.slotKey === 'partial'
            && prefill.originalStaffId && prefill.workDate;
        const first = await formModal(partial ? 'Замінити частину зміни' : 'Людина на заміну · робота', [
            ...(catalog.unavailableSources?.length ? [{type:'note',text:`Поки недоступні: ${catalog.unavailableSources.map(item=>item.title).join(', ')}.`}] : []),
            choice('staffId', 'Хто виконує роботу', people, prefill.staffId),
            ...(partial ? [
                {type:'note',text:'Зміна: ' + (people.find(([id]) => id === String(prefill.originalStaffId))?.[1] || '') + ' · ' + prefill.workDate},
                choice('professionKey', 'Роль на цю роботу', catalog.professions.map(role => [role.key,role.title]), prefill.professionKey)
            ] : education ? [choice('originalStaffId', 'Кого замінює', people, prefill.originalStaffId)] : [
                choice('professionKey', 'Роль на цю роботу', catalog.professions.map(role => [role.key,role.title]), prefill.professionKey),
                { ...choice('originalStaffId', 'Кого замінює', people, prefill.originalStaffId), required: false,
                    options: [{ value: '', label: 'Окрема робота без заміненого працівника' }, ...people.map(([value,label]) => ({ value,label }))] },
                choice('sourceType', 'Процес', catalog.sources.map(source => [source.key,source.title]), prefill.sourceType || 'standalone')
            ]),
            {...choice('animatorSlot','Слот призначення',[['primary','Основний аніматор'],['second','Другий аніматор']],prefill.slotKey || 'primary'),
                visibleWhen:values=>['afisha','booking'].includes(values.sourceType)},
            {...choice('shiftScope','Обсяг зміни',[['primary','Уся зміна'],['partial','Частина зміни']],prefill.slotKey || 'primary'),visibleWhen:values=>values.sourceType==='hr_shift'},
            ...(!partial ? [field('workDate', 'Дата роботи', prefill.workDate || (education && window.EducationScheduleWorkspace?.state?.date) || today(), 'date')] : []),
            field('workload', 'Обсяг роботи та умова завершення', prefill.workload),
            field('reason', 'Причина підміни', prefill.reason)
        ], { okText: 'Умови оплати', icon: '🔁' });
        if (!first) return;
        if (partial) Object.assign(first, { originalStaffId: String(prefill.originalStaffId), workDate: prefill.workDate,
            sourceType: 'hr_shift', shiftScope: 'partial' });
        if (education) Object.assign(first, { professionKey: 'teacher', sourceType: 'education_lesson' });
        const { animatorSlot, shiftScope } = first;
        first.slotKey = (['afisha','booking'].includes(first.sourceType) ? animatorSlot : first.sourceType === 'hr_shift' ? shiftScope : null) || 'primary';
        delete first.animatorSlot;
        delete first.shiftScope;
        let source = null;
        if (first.sourceType === 'standalone') first.sourceId = crypto.randomUUID();
        else if (prefill.sourceId && first.sourceType===prefill.sourceType) first.sourceId = prefill.sourceId;
        else {
            if (!first.originalStaffId) throw new Error('Для передачі призначення оберіть, кого замінює працівник.');
            const sources=await request('GET',`/sources?${new URLSearchParams({sourceType:first.sourceType,workDate:first.workDate,originalStaffId:first.originalStaffId,slotKey:first.slotKey})}`);
            if (!sources.length) throw new Error('Для цього працівника немає доступних призначень у вибраному процесі.');
            const picked=await formModal('Оберіть роботу для передачі',[choice('sourceId','Призначення',sources.map(item=>[item.id,item.title]))],{okText:'Умови оплати'});
            if (!picked) return;
            first.sourceId=picked.sourceId;
            source=sources.find(item=>item.id===picked.sourceId);
            if (source?.slotKey) {
                first.slotKey = source.slotKey;
                first.sourceId = source.sourceId;
            }
        }
        const partialShift = first.sourceType === 'hr_shift' && first.slotKey === 'partial';
        const freelanceLinks = partialShift
            ? await request('GET', `/freelance-links?${new URLSearchParams({ sourceId: first.sourceId })}`) : [];
        const formatWorkTime = new Intl.DateTimeFormat('uk-UA', {
            timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'short'
        });
        const terms = await formModal('Людина на заміну · умови', [
            ...(first.sourceType === 'booking' ? [{type:'note',text:'Звичайна оплата заміненого працівника зберігається. Заміна основної оплати виконавця потребує завершеного сегмента обліку з тим самим часом, що й бронювання.'}] : []),
            ...(education ? [{ type: 'note', text: 'Оплата за підміну одного заняття нараховується викладачу в Дарі.' }] : []),
            choice('payUnit', 'Оплата', education ? [['hour','Погодинна'],['fixed','Фіксована за заняття']] : [['hour','Погодинна'],['shift','За зміну'],['fixed','Фіксована за роботу']]),
            field('startTime', education ? 'Початок заняття' : 'Початок (для погодинної або заміни основної оплати обов’язково)', source?.startTime || '', 'time', education),
            field('endDate', 'Дата завершення', source?.endDate || first.workDate, 'date'),
            field('endTime', 'Завершення', source?.endTime || '', 'time', education),
            ...(freelanceLinks.length ? [{
                key: 'freelanceSegmentId', label: 'Пов’язаний фріланс-блок (окрема оплата)', type: 'select',
                options: [{ value: '', label: 'Без фріланс-блоку' }, ...freelanceLinks.map(item => ({
                    value: item.id,
                    label: `${item.staffName} · ${formatWorkTime.format(new Date(item.startsAt))} — ${formatWorkTime.format(new Date(item.endsAt))}`
                }))],
                required: false
            }] : []),
            ...(partialShift && (!source || source.breakMinutes > 0) ? [
                { type: 'note', text: 'Якщо передаєте частину сегмента з однією перервою, вкажіть її підтверджений початок. Тривалість CRM візьме з графіка.' },
                field('breakStartTime', 'Початок підтвердженої перерви', '', 'time', false)
            ] : []),
            ...(!education ? [{ ...field('breakMinutes', 'Неоплачувана перерва, хв', String(source?.breakMinutes || 0), 'number'),
                visibleWhen: values => !values.breakStartTime },
                field('shiftUnits', 'Кількість змін / погоджена частка зміни', '1', 'text')] : []),
            { ...choice('offset', 'Лише якщо година повторюється через переведення годинника', [['+03:00','Перший раз (до переведення годинника)'],['+02:00','Другий раз (після переведення)']]), required: false },
            ...(!education ? [choice('payMode', 'Що відбувається зі звичайною оплатою виконавця', [['additional','Підміна оплачується додатково'],['replace_base','Оплата підміни замінює звичайну за цей обсяг']]),
            ...(first.originalStaffId ? [choice('originalTreatment', 'Оплата заміненого працівника', [['retain','Зберегти оплату за передані години'],['transfer_unworked_scope','Передати невідпрацьовані години без збереження оплати']])] : []),
            choice('temporaryAdmission', 'Допуск до робочої ролі', [['false','Використати чинний допуск'],['true','Явно погодити разовий допуск (керівник HR)']], 'false'),
            field('admissionReason', 'Підстава разового допуску', '', 'text', false),
            choice('allowConcurrent', 'Суміщення з власною зміною', [['false','Без суміщення'],['true','Погоджене суміщення']], 'false'),
            field('concurrentReason', 'Підстава суміщення', '', 'text', false)] : [])
        ], { okText: 'Показати стандартну ставку', icon: '🔁' });
        if (!terms) return;
        if (education) Object.assign(terms, { payMode: 'additional', originalTreatment: 'retain' });
        const input = { ...first, ...terms, temporaryAdmission: terms.temporaryAdmission === 'true', allowConcurrent: terms.allowConcurrent === 'true',
            startsAt: localTime(first.workDate, terms.startTime, terms.offset), endsAt: localTime(terms.endDate, terms.endTime, terms.offset),
            rateMode: 'standard', originalStaffId: first.originalStaffId || null };
        if (input.breakStartTime) input.breakMinutes = 0;
        const standard = await request('POST', '/preview', { input });
        const shiftBlocker = standard.blockers.find(item => /^(SUBSTITUTION_SHIFT_(BREAK|ROLE)_|HR_SHIFT_PAID_ROLE_)/.test(item.code));
        if (shiftBlocker) throw new Error(shiftBlocker.message);
        const rate = input.sourceType === 'hr_shift' && input.originalStaffId
            ? await editShiftPay(input, standard)
            : await formModal('Людина на заміну · ставка', [
            { type: 'note', text: standard.rate ? `Стандартна ставка: ${money(standard.rate.rateMinor)}. ${standard.rate.title || standard.rate.source || ''}` : 'Стандартну ставку для обраної одиниці не знайдено.' },
            choice('rateMode', 'Джерело ставки', [['standard','Стандартна ставка'],['individual','Індивідуальна ставка']], standard.rate ? 'standard' : 'individual'),
            field('rate', 'Індивідуальна ставка / фіксована сума, грн', '', 'text', false),
            field('rateReason', 'Причина індивідуальної ставки', '', 'text', false)
        ], { okText: 'Попередній розрахунок', icon: '🔁' });
        if (!rate) return;
        Object.assign(input, rate);
        const quote = await request('POST', '/preview', { input });
        if (!quote.available) throw new Error(quote.blockers.map(blocker => blocker.message).join('\n'));
        const sourcePlan = quote.evidence?.source;
        const roleSummary = simultaneousRoleSummary(quote, catalog);
        const remainder = sourcePlan?.remainder;
        const dayLabel = remainder ? `${input.workDate} · ` : '';
        const nextDate = remainder ? `\nОкрема зміна заміненого працівника на ${remainder.date}: ${formatSegments(remainder.plan)}.` : '';
        const scheduleEffect = sourcePlan?.partial
            ? `\nУ графіку заміненого працівника залишиться: ${dayLabel}${formatSegments(sourcePlan.originalAfter)}.${nextDate}\nГрафік виконавця: ${dayLabel}${formatSegments(sourcePlan.replacementAfter)}.`
            : '';
        const beforeSchedule = sourcePlan?.partial && sourcePlan.originalBefore
            ? `\nБуло у заміненого: ${formatSegments(sourcePlan.originalBefore.plan)}. Було у виконавця: ${formatSegments(sourcePlan.replacementBefore?.plan)}.`
            : '';
        const originalWorkload = !roleSummary && !sourcePlan?.breakAllocation
            && input.sourceType === 'hr_shift' && input.originalTreatment === 'transfer_unworked_scope'
            ? `\nІз плану заміненого передається ${quote.input.plannedMinutes} робочих хвилин.`
            : '';
        const originalImpact = quote.payImpact?.original;
        const fixedOriginal = fixedOriginalSummary(quote);
        const replacementImpact = quote.payImpact?.replacement;
        const payImpact = quote.payImpact ? [
            originalImpact ? (input.originalTreatment === 'retain'
                ? `Замінений працівник зберігає ${money(originalImpact.amountMinor)} за передані години.`
                : `У заміненого працівника планова оплата зменшується на ${money(originalImpact.amountMinor)} за передані години.`)
                : fixedOriginal || 'Оплата заміненого працівника за передані години залежить від його тарифу й умов табеля.',
            replacementImpact ? (input.payMode === 'additional'
                ? `Виконавець: ${money(replacementImpact.amountMinor)} основної оплати + ${money(quote.estimateMinor)} доплати = ${money(replacementImpact.amountMinor + quote.estimateMinor)} за планом.`
                : `Виконавець: ${money(replacementImpact.amountMinor)} звичайної погодинної оплати за планом замінюється на ${money(quote.estimateMinor)}.`)
                : 'Звичайна оплата виконавця визначається за завершеним табелем.'
        ].join('\n') : '';
        const assignmentSummary = first.sourceType === 'booking' && source
            ? `${source.title} · ${first.workDate}\n${first.slotKey === 'second' ? 'Другий аніматор' : 'Основний аніматор'}\n` : '';
        const editedPay = payOverrideSummary(quote);
        const breakSummary = breakPlanSummary(quote);
        const freelanceSummary = quote.freelanceLink
            ? `Пов’язаний фріланс-блок №${quote.freelanceLink.id}: ${quote.freelanceLink.staffName}. Оплата окремо.\n` : '';
        const planPayLabel = roleSummary ? 'Оплата підміни за основною роллю' : 'Оплата підміни за планом';
        const confirmed = await confirmModal(`${assignmentSummary}${planPayLabel}: ${money(quote.estimateMinor)}\n${freelanceSummary}`
            + (roleSummary ? `${roleSummary}\n\n` : '') + `${quote.effects.replacement}\n${quote.effects.original}\n`
            + quote.warnings.map(warning => warning.message).join('\n') + beforeSchedule + scheduleEffect
            + (breakSummary ? `\n${breakSummary}` : '') + originalWorkload + (payImpact ? `\n${payImpact}` : '')
            + (editedPay ? `\n${editedPay}` : '') + '\nНарахування відбудеться після підтвердження фактичної роботи.',
        { okText: 'Погоджую наслідки та зберігаю', cancelText: 'Скасувати',
            scrollable: Boolean(roleSummary || fixedOriginal || sourcePlan?.breakAllocation?.startDate) });
        if (!confirmed) return;
        await saveCommand('', { input, previewFingerprint: quote.fingerprint, effectsAcknowledged: true });
        showNotification('Підміну збережено. Історичну ставку зафіксовано.', 'success');
    }

    async function registerWork() {
        const catalog = await request('GET','/catalog');
        if (!catalog.operationalSources?.length) throw new Error('Немає доступних процесів для призначення роботи.');
        const values = await formModal('Призначити роботу', [
            choice('sourceType','Робота',catalog.operationalSources.map(source => [source.key,source.title])),
            field('sourceId','Номер тікета, матеріалу, заняття або звіту'),
            field('workDate','Дата роботи',today(),'date'),
            choice('staffId','Хто відповідає за роботу',catalog.staff.map(person => [String(person.id),person.name]))
        ], { okText:'Призначити', validate: values => /^\d+$/.test(values.sourceId.trim()) && Number(values.sourceId) > 0
            ? null : { key:'sourceId',message:'Введіть номер запису.' } });
        if (!values) return;
        const result = await saveCommand('/operational-work', { ...values,sourceId:values.sourceId.trim() });
        if (await confirmModal(`Задача №${result.taskId} · ${values.workDate}\nДля підміни можна передати це призначення іншому працівнику.`,
            {okText:'Оформити підміну',cancelText:'Готово'})) {
            await create({sourceType:'task',sourceId:String(result.taskId),workDate:values.workDate,originalStaffId:values.staffId});
        }
    }

    function personLabel(people, id) {
        return people.get(String(id)) || `Працівник №${id}`;
    }

    function substitutionWorkInterval(input) {
        const format = new Intl.DateTimeFormat('uk-UA', {
            timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23'
        });
        return input.startsAt && input.endsAt
            ? `${format.format(new Date(input.startsAt))} — ${format.format(new Date(input.endsAt))}` : input.workDate;
    }

    function substitutionFacts(details, catalog, people) {
        const { input, quote, completion } = details;
        const profession = catalog.professions.find(item => item.key === input.professionKey)?.title || input.professionKey;
        const source = catalog.sources.find(item => item.key === input.sourceType)?.title || input.sourceType;
        const interval = substitutionWorkInterval(input);
        const rate = completion?.rate || quote.rate;
        const unit = { hour:'за годину', shift:'за зміну', fixed:'за роботу' }[input.payUnit] || '';
        return [
            `Виконавець: ${personLabel(people,input.staffId)}`,
            input.originalStaffId ? `Кого замінили: ${personLabel(people,input.originalStaffId)}` : 'Кого замінили: окрема робота',
            `Роль: ${profession} · Джерело: ${source}`,
            `Час роботи: ${interval}`,
            quote.freelanceLink
                ? `Пов’язаний фріланс-блок №${quote.freelanceLink.id}: ${quote.freelanceLink.staffName}. Оплата окремо.`
                : null,
            rate ? `Зафіксована ставка: ${money(rate.rateMinor)} ${unit}` : null,
            Number.isInteger(completion?.actualMinutes) ? `Підтверджено: ${completion.actualMinutes} хв` : null
        ].filter(Boolean).join('\n');
    }

    function showSubstitutionHistory(title, text, allowCorrection = false, allowWorkCorrection = false) {
        return new Promise(resolve => {
            const dialog = document.createElement('dialog');
            dialog.className = 'confirm-dialog success form-modal-dialog substitution-history-modal';
            dialog.setAttribute('aria-labelledby', 'substitution-history-heading');
            dialog.innerHTML = `
                <div class="confirm-icon" aria-hidden="true">✅</div>
                <h2 class="confirm-message" id="substitution-history-heading"></h2>
                <div class="form-modal-fields" tabindex="0" role="region" aria-label="Подробиці та історія підміни">
                    <p class="form-modal-note"></p>
                </div>
                <form class="confirm-actions substitution-history-actions" method="dialog">
                    <button class="confirm-btn ${allowCorrection || allowWorkCorrection ? 'confirm-cancel' : 'confirm-ok success'}" autofocus type="submit" value="close">Закрити</button>
                    ${allowCorrection ? '<button class="confirm-btn confirm-ok success" type="submit" value="correct">Коригувати суму</button>' : ''}
                    ${allowWorkCorrection ? '<button class="confirm-btn confirm-ok success" type="submit" value="correct-work">Уточнити виконавця або табель</button>' : ''}
                </form>`;
            dialog.querySelector('h2').textContent = title;
            dialog.querySelector('.form-modal-note').textContent = text;
            dialog.addEventListener('close', () => {
                const action = dialog.returnValue;
                dialog.remove();
                resolve(action);
            }, { once: true });
            document.body.append(dialog);
            dialog.showModal();
        });
    }

    async function correctCompletedWork(row, history, people) {
        const input = history.substitution.input;
        const staff = [...people].filter(([id]) => id && Number(id) !== Number(input.originalStaffId));
        if (!staff.length) return;
        const selected = await formModal('Хто виконав підміну', [
            choice('staffId', 'Виконавець за табелем', staff, String(input.staffId))
        ], { okText:'Перевірити табель' });
        if (!selected) return;
        const path = `/${encodeURIComponent(row.id)}/work-correction-options?staffId=${encodeURIComponent(selected.staffId)}`;
        const attendance = await request('GET', path);
        const workMonth = input.workDate.slice(0, 7);
        const pay = history.workCorrectionSource.amountMinor;
        const values = await formModal('Уточнення виконаної підміни', [
            { type:'note', text:`${personLabel(people, attendance.staffId)} · Табель №${attendance.attendanceId} · ${attendance.actualMinutes} хв. Сторно ${money(pay)} і нову суму буде проведено в обраному місяці.` },
            field('correctedAmount','Сума за підтверджену роботу, грн',amountText(pay)),
            field('postingMonth','Відкритий місяць після вихідного (РРРР-ММ)'),
            field('reason','Причина коригування')
        ], { okText:'Перевірити нарахування', validate: values => {
            if (!/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(decimalText(values.correctedAmount))) {
                return { key:'correctedAmount', message:'Введіть суму в гривнях із точністю до копійок.' };
            }
            if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(values.postingMonth.trim()) || values.postingMonth.trim() <= workMonth) {
                return { key:'postingMonth', message:`Оберіть відкритий місяць після ${workMonth}.` };
            }
            return null;
        } });
        if (!values) return;
        const correctedAmount = decimalText(values.correctedAmount);
        const postingMonth = values.postingMonth.trim();
        const confirmation = `${postingMonth}\nСторно: ${personLabel(people, input.staffId)} · ${money(pay)}\n`
            + `Нарахування: ${personLabel(people, attendance.staffId)} · ${correctedAmount} грн\nПричина: ${values.reason}`;
        if (!await confirmModal(confirmation, { okText:'Зберегти коригування', cancelText:'Скасувати' })) return;
        await saveCommand(`/${row.id}/work-corrections`, { staffId:attendance.staffId, attendanceId:attendance.attendanceId,
            allocationIndex:attendance.allocationIndex, allocationFingerprint:attendance.allocationFingerprint,
            postingMonth, correctedAmount, reason:values.reason });
        showNotification('Сторно й уточнення збережено в історії підміни.', 'success');
    }

    async function correctCompleted(row, history, people) {
        const payees = history.correctionPayees.map(payee => {
            const latest = (history.corrections || []).findLast(item => item.payee === payee.role);
            return { ...payee, latest, name: personLabel(people, payee.staffId),
                beforeMinor: latest?.afterMinor ?? payee.amountMinor };
        });
        const person = payees.length === 1 ? { payee: payees[0].role } : await formModal('Оберіть працівника', [
            choice('payee', 'Чию суму коригувати', payees.map(item => [item.role, `${item.name} · ${money(item.beforeMinor)}`]))
        ], { okText: 'Продовжити' });
        if (!person) return;
        const payee = payees.find(item => item.role === person.payee);
        const currentMonth = payee.latest?.postingMonth || history.substitution.input.workDate.slice(0, 7);
        const parseAmount = value => {
            const text = decimalText(value);
            if (!/^-?(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(text)) return null;
            const [whole, fraction = ''] = text.replace(/^-/, '').split('.');
            return (Number(whole) * 100 + Number(fraction.padEnd(2, '0'))) * (text.startsWith('-') ? -1 : 1);
        };
        const values = await formModal('Коригування суми підміни', [
            { type:'note', text:`${payee.name} · Поточна сума ${money(payee.beforeMinor)}. Якщо місяць закрито або розрахунок затверджено, оберіть пізніший відкритий місяць.` },
            field('correctedAmount', 'Виправлена сума, грн', amountText(payee.beforeMinor)),
            field('postingMonth', 'Місяць нарахування (РРРР-ММ)', currentMonth),
            field('reason', 'Причина коригування')
        ], { okText: 'Перевірити різницю', validate: input => {
            const after = parseAmount(input.correctedAmount);
            if (after === null || after < -payee.maximumDebitMinor) {
                return { key: 'correctedAmount', message: 'Введіть допустиму суму в гривнях із точністю до копійок.' };
            }
            if (after === payee.beforeMinor) return { key: 'correctedAmount', message: 'Вкажіть суму, відмінну від поточного нарахування.' };
            if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.postingMonth.trim()) || input.postingMonth.trim() < currentMonth) {
                return { key:'postingMonth', message:'Введіть поточний або пізніший місяць у форматі РРРР-ММ.' };
            }
            return null;
        } });
        if (!values) return;
        const after = parseAmount(values.correctedAmount);
        const postingMonth = values.postingMonth.trim();
        const note = `${payee.name}\nБуло: ${money(payee.beforeMinor)}\nСтане: ${money(after)}\n`
            + `Різниця: ${signedMoney(after - payee.beforeMinor)}\nМісяць нарахування: ${postingMonth}\nПричина: ${values.reason}`;
        if (!await confirmModal(note, { okText: 'Зберегти коригування', cancelText: 'Скасувати' })) return;
        await saveCommand(`/${row.id}/corrections`, { payee: payee.role, postingMonth,
            correctedAmount: amountText(after), reason: values.reason, expectedCorrectionId: payee.latest?.id ?? null });
        showNotification('Коригування збережено в історії підміни.', 'success');
    }

    async function inspect(row, catalog, people, { readOnly = false } = {}) {
        const isDar = dar();
        const history = await request('GET', `/${encodeURIComponent(row.id)}/history`);
        if (dar() !== isDar || (isDar && !isDarSchedule())) return;
        const details = history.substitution;
        const title = `Підміна #${row.id} · ${labels[details.state]}`;
        const remainder = details.quote.evidence?.source?.remainder;
        const breakSummary = breakPlanSummary(details.quote);
        const roleSummary = simultaneousRoleSummary(details.quote, catalog);
        const fixedOriginal = fixedOriginalSummary(details.quote);
        const fixedActual = history.fixedOriginal;
        const planLabel = roleSummary ? 'План за основною роллю' : 'План';
        const factLabel = roleSummary ? 'Факт за основною роллю' : 'Факт';
        const note = `${details.input.workload}\n${substitutionFacts(details, catalog, people)}\n${planLabel}: ${money(details.quote.estimateMinor)}\n${factLabel}: ${details.completion ? money(details.completion.amountMinor) : 'ще не підтверджено'}\n`
            + `${details.quote.effects.replacement}\n${details.quote.effects.original}\n`
            + (remainder ? `Залишок зміни заміненого працівника · ${remainder.date}: ${formatSegments(remainder.plan)}.\n` : '')
            + (breakSummary ? `${breakSummary}\n` : '')
            + (roleSummary ? `${roleSummary}\n` : '')
            + (fixedOriginal ? `${fixedOriginal}\n` : '')
            + (fixedActual ? `${fixedActual.frozen ? 'У зафіксованому розрахунку' : 'За поточним табелем'} різниця складає ${money(fixedActual.amountMinor)}.\n` : '')
            + (details.completion?.originalPay ? `Нарахування заміненому за підміну: ${money(details.completion.originalPay.amountMinor)}.\n` : '')
            + history.events.map(event => {
                const recordedPay = event.after_json?.quote && ['create','revise'].includes(event.action)
                    ? payOverrideSummary(event.after_json.quote, event.before_json?.quote) : '';
                return `Версія ${event.version} · ${actions[event.action] || event.action} · ${event.actor}: ${event.reason}${recordedPay ? `\n${recordedPay}` : ''}`;
            }).join('\n') + (history.corrections || []).map(item => `\nКоригування #${item.id} · ${personLabel(people, item.staffId)} · ${item.postingMonth}\n`
                + `${money(item.beforeMinor)} → ${money(item.afterMinor)} (${signedMoney(item.deltaMinor)}) · ${item.actor}: ${item.reason}`).join('\n')
            + (history.workCorrection ? `\nУточнення виконання · ${history.workCorrection.postingMonth}\n`
                + `${personLabel(people, history.workCorrection.sourceStaffId)}: сторно ${money(history.workCorrection.reverseMinor)} · `
                + `${personLabel(people, history.workCorrection.correctedStaffId)}: ${money(history.workCorrection.creditMinor)} \n`
                + `Табель №${history.workCorrection.correctedAttendanceId} · ${history.workCorrection.actor}: ${history.workCorrection.reason}` : '');
        if (!readOnly && !isDar && details.state === 'completed' && canCorrect()) {
            const action = await showSubstitutionHistory(title, note, !!history.correctionPayees?.length, !!history.workCorrectionSource);
            if (action === 'correct') await correctCompleted(row, history, people);
            if (action === 'correct-work') await correctCompletedWork(row, history, people);
            return;
        }
        if (readOnly || details.state !== 'active' || (isDar && !canManage())) return showSubstitutionHistory(title, note);
        const selected = await formModal(title, [
            { type: 'note', text: note },
            choice('action', 'Дія', [
                ...(!dar() || canUseAction('manage_payroll_accrual') ? [['complete','Підтвердити виконання']] : []),
                ['revise',details.input.sourceType === 'hr_shift' ? 'Змінити погоджені суми до початку роботи' : 'Змінити погоджену ставку до початку роботи'],['cancel','Скасувати підміну']])
        ], { okText: 'Продовжити', cancelText: 'Закрити', className:'substitution-history-modal' });
        if (!selected?.action) return;
        if (selected.action === 'revise') {
            const terms = details.input.sourceType === 'hr_shift' && details.input.originalStaffId
                ? await editShiftPay(details.input, details.quote, { revising: true })
                : await formModal('Зміна ставки підміни',[
                field('rate','Нова погоджена ставка, грн',String(details.quote.rate.rateMinor/100)),
                field('rateReason','Підстава індивідуальної ставки'),field('reason','Причина зміни погодження')
            ],{okText:'Попередній розрахунок'});
            if (!terms) return;
            const input={...details.input,rateMode:'individual',...terms,shiftUnits:details.input.shiftUnitsMilli/1000};
            const quote=await request('POST','/preview',{input,id:row.id});
            if (!quote.available) throw new Error(quote.blockers.map(item=>item.message).join('\n'));
            const editedPay = payOverrideSummary(quote, details.quote);
            const fixedPay = fixedOriginalSummary(quote);
            if (!await confirmModal([`Було: ${money(details.quote.estimateMinor)}`, `Стане: ${money(quote.estimateMinor)}`,
                quote.effects.replacement, quote.effects.original, fixedPay, editedPay].filter(Boolean).join('\n'),
            { okText:'Погоджую зміни', scrollable: Boolean(fixedPay) })) return;
            await saveCommand(`/${row.id}/revise`,{input,previewFingerprint:quote.fingerprint,effectsAcknowledged:true,expectedVersion:details.version});
            showNotification('Нову ставку зафіксовано в історії','success');
            return;
        }
        const base = selected.action === 'complete' && details.input.payMode === 'replace_base'
            ? await request('GET', `/${row.id}/completion-options`) : null;
        if (base && !base.allocations.length) throw new Error('Спершу завершіть облік фактичної роботи. Після цього можна вибрати звичайну оплату, яку замінює підміна.');
        const values = await formModal(selected.action === 'cancel' ? 'Скасування підміни' : 'Фактично виконана робота', [
            ...(selected.action === 'cancel' ? [
                { type: 'note', text: personLabel(people, details.input.staffId) },
                { type: 'note', text: substitutionWorkInterval(details.input) }
            ] : []),
            field('reason', 'Підстава дії'),
            ...(selected.action === 'complete' ? [field('workEvidence', 'Підтвердження результату'),
                ...(details.input.payUnit === 'hour' ? [field('actualMinutes', 'Фактичні оплачувані хвилини', String(details.input.plannedMinutes), 'number')] : []),
                ...(details.input.payUnit === 'shift' ? [field('completedShiftUnits', 'Виконані зміни', String(details.input.shiftUnitsMilli / 1000))] : []),
                ...(base ? [{ key: 'baseAllocationIndices', type: 'checkboxGroup', label: 'Звичайна оплата, яку замінює підміна', required: true,
                    options: base.allocations.map(item => ({value:String(item.index),label:`${item.professionKey}${item.startTime && item.endTime ? ` · ${item.startTime}–${item.endTime}` : ''} · ${item.actualMinutes} хв · ${item.rate} грн/${item.rateUnit}`})) }] : [])] : [])
        ], { okText: 'Підтвердити', type: selected.action === 'cancel' ? 'warning' : 'success' });
        if (!values) return;
        if (base) values.attendanceId = base.attendanceId;
        await saveCommand(`/${row.id}/${selected.action}`, { ...values, workConfirmed: true, expectedVersion: details.version });
        showNotification('Стан підміни оновлено', 'success');
    }

    async function workspace(date = today(), toDate = date) {
        const isDar = dar();
        const title = isDar ? 'Підміни викладачів · Дар' : 'Підміни · графік і облік';
        const catalog = await request('GET', '/catalog');
        if (dar() !== isDar) return;
        const people = new Map(catalog.staff.map(person => [String(person.id),person.name]));
        const staffFilter = choice('staffId', isDar ? 'Викладач' : 'Працівник', [...people]);
        staffFilter.required = false;
        staffFilter.options[0].label = isDar ? 'Усі викладачі' : 'Усі працівники';
        const range = await formModal(title, [
            field('from', 'Від', date, 'date'), field('to', 'До', toDate || date, 'date'), staffFilter
        ], { okText: 'Показати' });
        if (!range || dar() !== isDar) return;
        const params = new URLSearchParams({ from:range.from, to:range.to });
        if (range.staffId) params.set('staffId',range.staffId);
        const rows = await request('GET', `?${params}`);
        if (dar() !== isDar) return;
        const canCreate = !dar() || canManage();
        const choiceResult = await formModal(title, [
            { type: 'note', text: rows.length ? 'Оберіть підміну, щоб переглянути історію або підтвердити виконання.' : 'За обраний період підмін немає.' },
            ...(rows.length || canCreate ? [choice('selected', 'Підміна', [
                ...(canCreate ? [['new','Створити підміну']] : []),
                ...rows.map(row => [row.id, `${row.input.workDate} · ${personLabel(people,row.input.staffId)} · ${row.input.workload} · ${labels[row.state]}`])], canCreate ? 'new' : '')] : [])
        ], { okText: 'Відкрити' });
        if (!choiceResult?.selected || dar() !== isDar) return;
        if (choiceResult.selected === 'new') return create();
        return inspect(rows.find(row => row.id === choiceResult.selected), catalog, people);
    }

    async function showDarRates() {
        const { staff } = await request('GET', '/catalog');
        const teacher = await formModal('Стандартні ставки за підміну · Дар', [
            choice('staffId', 'Викладач', staff.map(person => [String(person.id), person.name]))
        ], { okText: 'Показати ставки' });
        if (!teacher) return;
        const rates = await request('GET', `/teacher-rates?${new URLSearchParams(teacher)}`);
        await formModal('Стандартні ставки за підміну · Дар', [{ type:'note', text: rates.length
            ? rates.map(rate => `${rate.effectiveFrom} · ${money(rate.rateMinor)} ${rate.payUnit === 'hour' ? 'за годину' : 'за заняття'} · ${rate.reason}`).join('\n')
            : 'Для цього викладача ще немає стандартної ставки.' }],
        { okText:'Готово', cancelText:'Закрити', className:'dar-substitution-accruals' });
    }

    async function addDarRate() {
        const { staff } = await request('GET', '/catalog');
        const values = await formModal('Стандартна ставка за підміну · Дар', [
            choice('staffId', 'Викладач', staff.map(person => [String(person.id), person.name])),
            choice('payUnit', 'Оплата', [['hour','Погодинна'],['fixed','Фіксована за заняття']]),
            field('effectiveFrom', 'Діє з', today(), 'date'),
            field('rate', 'Ставка, грн'),
            field('reason', 'Підстава для ставки')
        ], { okText: 'Зберегти ставку' });
        if (!values) return;
        await saveCommand('/teacher-rates', values);
        showNotification('Ставку підміни для Дару збережено.', 'success');
    }

    async function accruals() {
        const title = 'Нарахування за підміни · Дар';
        const range = await formModal(title, [field('from','Від',today(),'date'),field('to','До',today(),'date'),
            choice('action','Дія', [['show','Переглянути нарахування'],['rates','Переглянути стандартні ставки'],
                ...(canManage() ? [['rate','Додати стандартну ставку']] : [])], 'show')
        ], { okText: 'Продовжити' });
        if (!range) return;
        if (range.action === 'rate') return addDarRate();
        if (range.action === 'rates') return showDarRates();
        const { rows, totalMinor } = await request('GET', `/accruals?${new URLSearchParams({from:range.from,to:range.to})}`);
        if (!isDarSchedule()) return;
        const lines = rows.map(row => `${row.date} · ${row.teacherName} · заняття №${row.lessonId} · підміна №${row.id} · ${money(row.amountMinor)}`);
        const selection = await formModal(title, [
            { type: 'note', text: rows.length ? [`Разом ${money(totalMinor)}`, ...lines].join('\n') : 'За обраний період нарахувань немає.' },
            ...(rows.length ? [choice('substitutionId', 'Підміна', rows.map(row => [row.id,
                `№${row.id} · заняття №${row.lessonId} · ${row.teacherName}`]), rows.length === 1 ? rows[0].id : '')] : [])
        ], { okText: rows.length ? 'Відкрити підміну' : 'Готово', cancelText: 'Закрити', className: 'dar-substitution-accruals' });
        const row = rows.find(item => String(item.id) === selection?.substitutionId);
        if (!row || !isDarSchedule()) return;
        const catalog = await request('GET', '/catalog');
        if (!isDarSchedule()) return;
        const people = new Map(catalog.staff.map(person => [String(person.id), person.name]));
        return inspect(row, catalog, people, { readOnly: true });
    }

    async function run(work) {
        if (busy) return;
        const business = currentCabinet();
        if (!business) return;
        busy = true;
        operationBusiness = business;
        const trigger = document.activeElement;
        if (trigger instanceof HTMLButtonElement) trigger.disabled = true;
        try {
            if (pendingCommands.has(business)) {
                const retry = await confirmModal('Попередній запит не отримав підтвердження. Повторити його з тим самим ключем, щоб уникнути подвійної підміни?', {okText:'Повторити запит',cancelText:'Закрити'});
                if (retry) { await resumeCommand(); showNotification('Запит підтверджено без повторного нарахування','success'); }
                return;
            }
            await work();
        }
        catch (error) { showNotification(error.message, 'error'); }
        finally { operationBusiness = null; busy = false; if (trigger instanceof HTMLButtonElement) trigger.disabled = false; trigger?.focus?.(); }
    }
    const available = () => typeof canUseAction === 'function' && canUseAction('hr.staff.view')
        && canUseAction('hr.payroll.view') && Boolean(currentCabinet());
    function substitutionMenu(container) {
        const toggle = container.querySelector('[data-substitution-menu-toggle]');
        const menu = toggle ? document.getElementById(toggle.getAttribute('aria-controls')) : null;
        return { toggle, menu, items: menu ? [...menu.querySelectorAll('[role="menuitem"]')].filter(item => !item.hidden && !item.disabled) : [] };
    }
    function setSubstitutionMenu(container, open, { focusItem = false } = {}) {
        const { toggle, menu, items } = substitutionMenu(container);
        if (!toggle || !menu) return;
        const next = open && items.length > 0;
        const popover = typeof menu.showPopover === 'function' && menu.hasAttribute('popover');
        if (popover && !next && menu.matches(':popover-open')) menu.hidePopover();
        menu.hidden = !next;
        if (popover && next) {
            // The top layer keeps the menu out of the scroll container that would clip it.
            if (!menu.matches(':popover-open')) menu.showPopover();
            const rect = toggle.getBoundingClientRect();
            menu.style.top = `${Math.round(rect.bottom + 6)}px`;
            menu.style.left = `${Math.round(Math.max(8, rect.right - menu.offsetWidth))}px`;
        }
        toggle.setAttribute('aria-expanded', String(next));
        if (next && focusItem) items[0].focus();
    }
    function bindSubstitutionMenu(container) {
        container.addEventListener('keydown', event => {
            const { toggle, menu, items } = substitutionMenu(container);
            if (!toggle || !menu) return;
            if (event.target === toggle && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                event.preventDefault();
                setSubstitutionMenu(container, true, { focusItem: true });
                if (event.key === 'ArrowUp') items[items.length - 1]?.focus();
                return;
            }
            if (!menu.contains(event.target)) return;
            const index = items.indexOf(event.target);
            if (event.key === 'Escape') {
                event.preventDefault();
                setSubstitutionMenu(container, false);
                toggle.focus();
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const step = event.key === 'ArrowDown' ? 1 : -1;
                items[(index + step + items.length) % items.length]?.focus();
            } else if (event.key === 'Home' || event.key === 'End') {
                event.preventDefault();
                items[event.key === 'Home' ? 0 : items.length - 1]?.focus();
            } else if (event.key === 'Tab') {
                setSubstitutionMenu(container, false);
            }
        });
        document.addEventListener('click', event => {
            if (!container.contains(event.target)) setSubstitutionMenu(container, false);
        });
        const closeOnMove = () => {
            if (substitutionMenu(container).toggle?.getAttribute('aria-expanded') === 'true') setSubstitutionMenu(container, false);
        };
        window.addEventListener('resize', closeOnMove);
        document.addEventListener('scroll', closeOnMove, { capture: true, passive: true });
    }
    // R-9: «Журнал підмін» lives in the schedule «Ще» menu (the shell loads lazily, so look it up each time).
    const scheduleJournalButton = () => document.getElementById('scheduleSubstitutionJournalBtn');
    function schedulePeriod() {
        const iso = /^\d{4}-\d{2}-\d{2}$/;
        const from = document.getElementById('scheduleDateFrom')?.value || '';
        const to = document.getElementById('scheduleDateTo')?.value || '';
        if (iso.test(from) && iso.test(to) && from <= to) return { from, to };
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());
        return { from: today, to: today };
    }
    function syncScheduleJournal() {
        const button = scheduleJournalButton();
        if (!button) return false;
        button.hidden = !available();
        return !button.hidden;
    }
    let scheduleJournalBound = false;
    function bindScheduleJournal() {
        if (scheduleJournalBound) return;
        scheduleJournalBound = true;
        // The schedule toolbar fires «schedule-popover-open» on the menu before it is shown.
        document.addEventListener('schedule-popover-open', event => {
            if (event.target instanceof Element && event.target.id === 'scheduleMoreMenu') syncScheduleJournal();
        }, true);
        document.addEventListener('click', event => {
            const button = event.target instanceof Element ? event.target.closest('#scheduleSubstitutionJournalBtn') : null;
            if (!button || button.hidden || !available()) return;
            const { from, to } = schedulePeriod();
            run(() => workspace(from, to));
        });
    }
    function install() {
        bindScheduleJournal();
        const scheduleJournal = syncScheduleJournal();
        const slot = document.getElementById('hrScheduleSubstitutions');
        const container = host();
        if (!container) return;
        if (slot) {
            const target = typeof canUseAction === 'function' && canUseAction('hr.schedule.view')
                ? slot : document.getElementById('hrPageTitle')?.parentElement;
            if (target && container.parentElement !== target) target.append(container);
        }
        container.hidden = !available();
        if (dar()) container.querySelector('[data-substitution-action="create"]').hidden = !(!container.hidden && canManage());
        // With the schedule «Ще» item in place, the journal is not repeated in the slot's ⋯ menu.
        const list = container.querySelector('[data-substitution-action="list"]');
        if (list) list.hidden = container.hidden || (scheduleJournal && container.parentElement === slot);
        const work = container.querySelector('[data-substitution-action="register-work"]');
        if (work) work.hidden = container.hidden || dar()
            || !['hr.schedule.manage','hr.payroll.manage','manage_payroll_rules'].every(action => canUseAction(action));
        setSubstitutionMenu(container, false);
        const { toggle, items } = substitutionMenu(container);
        if (toggle) toggle.hidden = container.hidden || items.length === 0;
        if (container.dataset.ready) return;
        container.dataset.ready = 'true';
        bindSubstitutionMenu(container);
        container.addEventListener('click', event => {
            const toggleButton = event.target.closest('[data-substitution-menu-toggle]');
            if (toggleButton) {
                setSubstitutionMenu(container, toggleButton.getAttribute('aria-expanded') !== 'true', { focusItem: true });
                return;
            }
            const button = event.target.closest('[data-substitution-action]');
            const action = button?.dataset.substitutionAction;
            if (button?.closest('[role="menu"]')) {
                setSubstitutionMenu(container, false);
                substitutionMenu(container).toggle?.focus();
            }
            if (action === 'create') run(() => create());
            if (action === 'list') run(workspace);
            if (action === 'register-work' && !dar()) run(registerWork);
            if (action === 'accruals' && dar()) run(accruals);
        });
    }
    async function listForPeriod(from, to) {
        const business = currentCabinet();
        if (!business || !available()) return null;
        const params = new URLSearchParams({ from, to, businessContext: business });
        const response = await apiCall('GET', `/staff-substitutions?${params}`);
        if (business !== currentCabinet() || !response?.success || !Array.isArray(response.data)) return null;
        return response.data;
    }
    window.StaffSubstitution = { open: prefill => run(() => create(prefill)), available, canPlanShift: () => available() && canManage(),
        workspace: (date, toDate) => run(() => workspace(date, toDate)), listForPeriod };
    window.addEventListener('crm:authenticated-runtime-ready', install);
    window.addEventListener('permissions:lifecycle', install);
    window.addEventListener('timeline:business-context-changed', install);
    window.addEventListener('timeline:display-settings-changed', install);
    window.addEventListener('crmBusinessProfileChanged', install);
    window.addEventListener('crmBusinessContextChanged', install);
    window.addEventListener('popstate', install);
    window.addEventListener('crm:auth-cleared', () => {
        pendingCommands.clear();
        const container = host();
        if (container) container.hidden = true;
    });
    install();
}());
