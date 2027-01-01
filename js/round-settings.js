/* Location round settings (variant Б): collapsible rows, each with a live summary. */
(function () {
    'use strict';

    const { call, esc, findPlace, openJournal, placeWarning } = window.LocationRound;
    const root = document.getElementById('roundSettings');
    const sheetsRoot = document.getElementById('roundSheets');
    const days = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];
    const sections = { manual: 'Вручну', scan: 'Скан QR', final: 'Наприкінці' };
    const history = {
        rule_saved: 'змінено правило', rule_created: 'додано чек-лист', rule_archived: 'прибрано чек-лист', people_saved: 'змінено людей',
        presence_saved: 'змінено перевірку місця', network_saved: 'запам’ятано мережу Wi-Fi', code_rotated: 'замінено QR-код',
        zone_saved: 'змінено зону', zone_archived: 'прибрано зону',
        daily_report_saved: 'змінено щоденне зведення про ремонт', weekly_report_saved: 'змінено понеділковий звіт про ремонт',
        reminders_saved: 'змінено нагадування', repair_channel_saved: 'змінено канал для поломок', repair_channel_created: 'створено канал для поломок', round_explained: 'додано пояснення до обходу'
    };
    let state = null;
    let rule = null;
    let open = new Set();

    const stamp = value => new Date(value).toLocaleString('uk-UA', {
        day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv'
    });
    const count = (value, one, few, many) => {
        const tail = value % 100 > 10 && value % 100 < 20 ? 0 : value % 10;
        return `${value} ${tail === 1 ? one : tail > 1 && tail < 5 ? few : many}`;
    };
    const personName = id => state.people.options.find(person => person.id === id)?.name;
    const blankRule = () => ({
        id: null, title: 'Новий обхід', enabled: false, weekdays: [1, 2, 3, 4, 5, 6, 7], createTime: '08:00',
        weekdayDeadline: '12:00', weekendDeadline: '10:00', items: [{ section: 'manual', title: '', checks: [], locationId: null, zoneId: null }]
    });

    const row = (key, title, summary, body) => `<details class="lr-setting" data-row="${key}"${open.has(key) ? ' open' : ''}>
        <summary><span><b>${title}</b><small>${esc(summary)}</small></span></summary><div class="lr-body">${body}</div></details>`;
    const option = (value, label, selected) => `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
    const check = (name, label, checked, hint = '') => `<label class="lr-switch"><input type="checkbox" name="${name}"${checked ? ' checked' : ''}>
        <span>${label}${hint ? `<small>${hint}</small>` : ''}</span></label>`;

    function whenRow() {
        const summary = `${rule.enabled ? 'Увімкнено' : 'Вимкнено'} · створюється о ${rule.createTime} · до ${rule.weekdayDeadline} у будні, до ${rule.weekendDeadline} у вихідні`;
        return row('when', 'Коли й до котрої', summary, `<form data-form="rule">
            ${check('enabled', 'Створювати обхід щодня', rule.enabled, (state.testMode ? 'Одна задача на день, поки що лише для тебе.' : 'Одна задача на день для всіх адміністраторів на зміні.'))}
            <label>Назва<input name="title" maxlength="120" required value="${esc(rule.title)}"></label>
            <fieldset class="lr-days"><legend>Дні</legend>${days.map((day, index) =>
                `<label><input type="checkbox" name="day" value="${index + 1}"${rule.weekdays.includes(index + 1) ? ' checked' : ''}>${day}</label>`).join('')}</fieldset>
            <div class="lr-fields">
                <label>Коли створювати<input type="time" name="createTime" required value="${rule.createTime}"></label>
                <label>Термін у будні<input type="time" name="weekdayDeadline" required value="${rule.weekdayDeadline}"></label>
                <label>Термін у вихідні<input type="time" name="weekendDeadline" required value="${rule.weekendDeadline}"></label>
            </div><button type="submit" class="lr-primary">Зберегти</button></form>`);
    }

    const itemRow = (item, index) => `<li data-item="${index}">
        <div class="lr-fields"><label>Пункт ${index + 1}<input data-field="title" maxlength="200" required value="${esc(item.title)}"></label>
        <label>Як закривається<select data-field="section">${Object.entries(sections).map(([value, label]) =>
            option(value, label, value === item.section)).join('')}</select></label></div>
        <label${state.testMode ? ' hidden' : ''}>Зона<select data-field="zone">${option('', 'Не вибрано', !item.zoneId)}${state.zones.map(zone =>
            option(zone.id, zone.name, zone.id === item.zoneId)).join('')}</select></label>
        <label>Що перевірити, кожне з нового рядка<textarea data-field="checks" rows="3">${esc(item.checks.join('\n'))}</textarea></label>
        <div class="lr-actions"><button type="button" data-move="-1"${index ? '' : ' disabled'} aria-label="Вище: пункт ${index + 1}">↑</button>
        <button type="button" data-move="1"${index + 1 < rule.items.length ? '' : ' disabled'} aria-label="Нижче: пункт ${index + 1}">↓</button>
        <button type="button" data-remove aria-label="Прибрати: пункт ${index + 1}">Прибрати</button></div></li>`;

    function itemsRow() {
        const scans = rule.items.filter(item => item.section === 'scan').length;
        return row('items', 'Пункти й локації', `${count(rule.items.length, 'пункт', 'пункти', 'пунктів')} · ${count(scans, 'локація', 'локації', 'локацій')} з QR`,
            `<p class="lr-hint">Зміни діють із наступного обходу. Уже створений обхід не змінюється.</p>
            <form data-form="items"><ol class="lr-list">${rule.items.map(itemRow).join('')}</ol>
            <div class="lr-actions"><button type="button" data-add>Додати пункт</button><button type="submit" class="lr-primary">Зберегти пункти</button></div></form>`);
    }

    function qrRow() {
        const places = rule.items.filter(item => item.locationId);
        return row('qr', 'QR-коди', count(places.length, 'код', 'коди', 'кодів'), `
            <p class="lr-hint">Після заміни старий код одразу перестає діяти, тому новий треба надрукувати й повісити.</p>
            <button type="button" class="lr-primary" data-print="">Надрукувати всі</button>
            <ul class="lr-list">${places.map(item => `<li class="lr-line"><span><b>${esc(item.title)}</b>
                ${item.codeRotatedAt ? `<small>Діє з ${stamp(item.codeRotatedAt)}</small>` : ''}</span>
                <span class="lr-actions"><button type="button" data-print="${item.locationId}" aria-label="Друк: ${esc(item.title)}">Друк</button>
                <button type="button" class="lr-danger" data-rotate="${item.locationId}" data-name="${esc(item.title)}">Замінити</button></span></li>`).join('')}</ul>`);
    }

    function presenceRow() {
        const p = state.presence;
        const on = [p.geoEnabled && 'геолокація', p.wifiEnabled && 'Wi-Fi парку'].filter(Boolean);
        const missing = [p.geoEnabled && p.lat === null && 'точку парку ще не задано', p.wifiEnabled && !p.wifiSaved && 'мережу ще не запам’ятано'].filter(Boolean);
        return row('presence', 'Перевірка, що людина в парку', [on.length ? on.join(' або ') : 'Вимкнено', ...missing].join(' · '), `<form data-form="presence">
            ${check('geoEnabled', 'Геолокація телефона', p.geoEnabled, p.lat === null ? 'Ще не працює: спершу задай точку парку.' : 'Працює і на мобільному інтернеті.')}
            <div class="lr-fields"><label>Широта<input name="lat" inputmode="decimal" value="${p.lat ?? ''}"></label>
                <label>Довгота<input name="lng" inputmode="decimal" value="${p.lng ?? ''}"></label>
                <label>Радіус, м<input type="number" name="radius" min="30" max="2000" required value="${p.radius}"></label></div>
            <button type="button" data-here>Взяти моє поточне місце</button>
            ${check('wifiEnabled', 'Wi-Fi парку', p.wifiEnabled, 'Якщо ввімкнено лише Wi-Fi, під час відключення світла обхід не пройти.')}
            <p>${p.wifiSaved ? `Мережу запам’ятано ${stamp(p.wifiSavedAt)}. Востаннє впізнали ${p.wifiSeenAt ? stamp(p.wifiSeenAt) : '—'}.` : 'Мережу ще не запам’ятано.'}
                ${p.currentNetwork ? `Зараз ти в мережі ${esc(p.currentNetwork)}${p.currentIsSaved ? ' — це мережа парку.' : '.'}` : ''}</p>
            <button type="button" data-network>Запам’ятати цю мережу</button>
            ${check('fastEnabled', 'Сигнал «Підозріло швидко»', p.fastEnabled, state.testMode ? 'Його бачиш лише ти.' : 'Його бачать лише ті, хто має доступ до налаштувань.')}
            <label>Усі локації швидше ніж за, секунд<input type="number" name="fastSeconds" min="10" max="900" required value="${p.fastSeconds}"></label>
            <p class="lr-note">Адміністратор бачить: «${placeWarning}»</p>
            <button type="submit" class="lr-primary">Зберегти</button></form>`);
    }

    const zoneOwner = zone => zone.groupKeys.length
        ? zone.groupKeys.map(key => state.zoneGroups.find(group => group.key === key)?.name || key).join(' і ')
        : personName(zone.ownerUserId);

    function zoneForm(zone) {
        const people = (name, label, selected) => `<label>${label}<select name="${name}">${option('', 'Не вибрано', !selected)}
            ${state.people.options.map(person => option(person.id, person.name, person.id === selected)).join('')}</select></label>`;
        const groups = (name, label, selected) => `<label>${label}<select name="${name}">${option('', 'Не вибрано', !selected)}
            ${state.zoneGroups.map(group => option(group.key, group.name, group.key === selected)).join('')}</select></label>`;
        return row(`zone-${zone.id || 'new'}`, zone.name || 'Нова зона', zone.id ? zoneOwner(zone) || '⚠ Без відповідального' : 'Додати',
            `<form data-form="zone" data-zone="${zone.id || ''}"><label>Назва<input name="name" maxlength="80" required value="${esc(zone.name)}"></label>
            <p class="lr-hint">Вибери або людину, або групу. Для групи виконавця щоразу вибирає адміністратор.</p>
            <div class="lr-fields">${people('ownerUserId', 'Відповідальний', zone.ownerUserId)}${people('deputyUserId', 'Заступник', zone.deputyUserId)}</div>
            <div class="lr-fields">${groups('group1', 'Група', zone.groupKeys[0])}${groups('group2', 'Друга група', zone.groupKeys[1])}</div>
            <div class="lr-actions"><button type="submit" class="lr-primary">Зберегти зону</button>
            ${zone.id ? `<button type="button" class="lr-danger" data-zone-remove="${zone.id}" data-name="${esc(zone.name)}">Прибрати зону</button>` : ''}</div></form>`);
    }

    function zonesRow() {
        const empty = state.zones.filter(zone => !zoneOwner(zone));
        return row('zones', 'Зони й відповідальні', count(state.zones.length, 'зона', 'зони', 'зон')
            + (empty.length ? ` · ⚠ без відповідального: ${empty.map(zone => zone.name).join(', ')}` : ''),
        `<p>Коли адміністратор натискає «Є проблема», CRM підставляє відповідального за зону цього пункту.</p>
            ${state.zones.map(zoneForm).join('')}${zoneForm({ name: '', groupKeys: [] })}`);
    }

    const select = (name, label, selected, empty, options = state.people.options) => `<label>${label}<select name="${name}">${option('', empty, !selected)}
        ${options.map(item => option(item.id, item.name, item.id === selected)).join('')}</select></label>`;

    function pickPeople(name, legend, ids) {
        const people = [...state.people.options].sort((a, b) => ids.includes(b.id) - ids.includes(a.id));
        return `<fieldset class="lr-pick"><legend>${legend}</legend>${people.map(person => `<label class="lr-switch"><input type="checkbox" name="${name}" value="${person.id}"
            ${ids.includes(person.id) ? 'checked' : ''}> ${esc(person.name)}</label>`).join('')}</fieldset>`;
    }

    function remindersRow() {
        const r = state.reminders;
        const minutes = (name, label, value) => `<label>${label}<input type="number" name="${name}" min="5" max="240" required value="${value}"></label>`;
        if (state.testMode) {
            return row('reminders', 'Нагадування', `За годину, після терміну, через ${r.seniorAfterMinutes} і ${r.directorAfterMinutes} хв після відкриття`, `<form data-form="reminders">
                <p>Усі нагадування приходять у твій закритий чат. У кожному написано, кому воно піде, коли підключимо команду.</p>
                <div class="lr-fields">${minutes('seniorAfterMinutes', 'Перша сходинка: через скільки хвилин після відкриття', r.seniorAfterMinutes)}
                ${minutes('directorAfterMinutes', 'Друга сходинка: через скільки хвилин після відкриття', r.directorAfterMinutes)}</div>
                <button type="submit" class="lr-primary">Зберегти</button></form>`);
        }
        const steps = [[r.seniorUserId, r.seniorAfterMinutes], [r.directorUserId, r.directorAfterMinutes]]
            .filter(([id]) => id).map(([id, after]) => `${personName(id) || 'вибрана людина'} через ${after} хв`);
        return row('reminders', 'Нагадування', `За годину й після терміну — усім на зміні${steps.length ? ` · ${steps.join(' · ')}` : ` · ще раз через ${r.seniorAfterMinutes} і ${r.directorAfterMinutes} хв після відкриття`}`, `<form data-form="reminders">
            <p>Якщо парк уже відкрито, а обхід не закрито, нагадування отримують усі адміністратори на зміні. За потреби додай до сходинки ще одну людину. Після закриття обходу нагадування припиняються.</p>
            <div class="lr-fields">${select('seniorUserId', 'Перша сходинка', r.seniorUserId, 'Лише адміністратори на зміні')}${minutes('seniorAfterMinutes', 'Через скільки хвилин після відкриття', r.seniorAfterMinutes)}</div>
            <div class="lr-fields">${select('directorUserId', 'Друга сходинка', r.directorUserId, 'Лише адміністратори на зміні')}${minutes('directorAfterMinutes', 'Через скільки хвилин після відкриття', r.directorAfterMinutes)}</div>
            ${select('copyUserId', 'Кому ще надсилати копію всіх нагадувань', r.copyUserId, 'Лише адміністратори на зміні')}
            ${select('chatChannelId', 'Чат відділу для картки про незакритий обхід', r.chatChannelId, 'Не надсилати', r.channels)}
            <p class="lr-hint">Куди надходять особисті нагадування (CRM чи Telegram), вибирають у загальних налаштуваннях CRM, у пункті про нагадування за годину.</p>
            <button type="submit" class="lr-primary">Зберегти</button></form>`);
    }

    const clock = minutes => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    const reports = {
        daily: {
            title: 'Щоденне зведення про ремонт', when: r => `через ${r.sendMinutes} хв після відкриття`,
            about: 'Список відкритих ремонтів, спершу прострочені. Якщо відкритих ремонтів немає, зведення не надсилається. Якщо обхід ще не закрито, про це буде примітка.',
            time: r => `<label>Через скільки хвилин після відкриття<input type="number" name="time" min="0" max="600" required value="${r.sendMinutes}"></label>`,
            read: value => Number(value)
        },
        weekly: {
            title: 'Понеділковий звіт про ремонт', when: r => `щопонеділка о ${clock(r.sendMinutes)}`,
            about: 'Що полагодили за тиждень, що ще висить і скільки днів.',
            time: r => `<label>О котрій у понеділок<input type="time" name="time" required value="${clock(r.sendMinutes)}"></label>`,
            read: value => value.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
        }
    };
    function repairChannelRow() {
        const channel = state.reminders.channels.find(item => item.id === state.repairChannelId);
        return row('repairChannel', 'Канал для поломок', channel ? channel.name : 'Не вибрано', `<form data-form="repairChannel">
            <p>У цьому каналі кожне повідомлення без задачі має помітну кнопку «Створити ремонт». На одне повідомлення припадає одна задача для всіх.</p>
            ${select('channelId', 'Канал', state.repairChannelId, 'Не вибрано', state.reminders.channels)}
            <button type="submit" class="lr-primary">Зберегти</button></form>
            ${channel ? '' : `<p class="lr-hint">Або створи новий канал «Щось зламалося». До нього одразу додадуться всі працівники, які мають чат. Канал «#технічний» лишиться без змін.</p>
            <button type="button" data-repair-channel>Створити канал «Щось зламалося»</button>`}`);
    }

    function reportRow(kind) {
        const r = state.repairReports[kind];
        const { title, when, about, time } = reports[kind];
        const teamAddress = () => `<div class="lr-fields">${time(r)}<label>Куди надсилати<select name="channelMode">${[['crm', 'CRM'], ['telegram', 'Telegram'], ['both', 'CRM і Telegram']]
                .map(([id, name]) => option(id, name, id === r.channelMode)).join('')}</select></label></div>
            <label class="lr-switch"><input type="checkbox" name="toShift" ${r.toShift ? 'checked' : ''}> Адміністраторам, які того дня на зміні</label>
            ${pickPeople('recipient', 'Кому ще', r.recipientIds)}
            <p class="lr-hint">У кого Telegram не під’єднано, той отримає повідомлення в CRM. Якщо зберегти після часу надсилання, перше повідомлення прийде наступного разу.</p>`;
        const addressees = [r.toShift && 'адміністраторам на зміні', r.recipientIds.length && `вибраним людям: ${r.recipientIds.length}`].filter(Boolean).join(' і ');
        return row(`report-${kind}`, title, r.enabled ? `${when(r)} · ${state.testMode ? 'у закритий чат' : addressees}` : 'Вимкнено', `<form data-form="report" data-kind="${kind}">
            <p>${about}</p>
            <label class="lr-switch"><input type="checkbox" name="enabled" ${r.enabled ? 'checked' : ''}> Надсилати</label>
            ${state.testMode ? `<div class="lr-fields">${time(r)}</div><p class="lr-hint">Приходить лише у твій закритий чат. Якщо зберегти після часу надсилання, перше повідомлення прийде наступного разу.</p>` : teamAddress()}
            <button type="submit" class="lr-primary">Зберегти</button></form>`);
    }

    function peopleRow() {
        const p = state.people;
        const fallback = p.fallbackName ? `Не вибрано (зараз ${p.fallbackName})` : 'Не вибрано';
        return row('people', 'Кому йде обхід', `Адміністраторам на зміні · резерв: ${personName(p.reserveUserId) || 'не вибрано'}`, `<form data-form="people">
            <p>Обхід отримують усі адміністратори, які сьогодні в графіку. Резервна людина отримує його, коли на зміні нікого немає або ні в кого немає акаунта CRM.</p>
            ${select('reserveUserId', 'Резервна людина', p.reserveUserId, fallback)}
            ${select('qrOwnerUserId', 'Хто відновлює пошкоджені QR', p.qrOwnerUserId, fallback)}
            ${pickPeople('observer', 'Хто спостерігає за поломками', p.observerUserIds)}
            <button type="submit" class="lr-primary">Зберегти</button></form>`);
    }

    const testNote = () => !state.testMode ? '' : `<p class="lr-note">Тестовий режим. Розділ, обходи й задачі з них бачиш лише ти.
        ${state.testChat ? `Нагадування і звіти приходять лише в чат «${esc(state.testChat)}».` : 'Закритого чату немає, тому нагадування і звіти не надсилаються.'}</p>`;

    function draw(message = '', tone = 'ok') {
        root.innerHTML = `<p role="status" class="lr-feedback" data-tone="${tone}">${esc(message)}</p>${testNote()}
            <div class="lr-line"><label>Чек-лист<select data-rule>${state.rules.map(item => option(item.id, item.title, item.id === rule.id)).join('')}
                ${rule.id ? '' : option('', rule.title, true)}</select></label>
                <span class="lr-actions"><button type="button" data-journal>Журнал обходів</button><button type="button" data-new-rule>Додати чек-лист</button>
                ${rule.id && state.rules.length > 1 ? '<button type="button" class="lr-danger" data-archive>Прибрати чек-лист</button>' : ''}</span></div>
            ${whenRow()}${itemsRow()}${state.testMode ? '' : zonesRow()}${qrRow()}${presenceRow()}${state.testMode ? '' : peopleRow()}${remindersRow()}${state.testMode ? '' : repairChannelRow()}${reportRow('daily')}${reportRow('weekly')}
            ${row('history', 'Хто й коли змінював', state.history[0] ? `Останнє: ${stamp(state.history[0].at)}` : 'Змін ще не було',
                `<ul>${state.history.map(item => `<li>${stamp(item.at)} · ${esc(item.by || 'CRM')} · ${esc(history[item.action] || item.action)}</li>`).join('')}</ul>`)}`;
    }

    function use(settings, ruleId) {
        state = settings;
        rule = structuredClone(state.rules.find(item => item.id === ruleId) || state.rules[0] || blankRule());
    }

    async function save(path, method, body, message) {
        const known = new Set(state.rules.map(item => item.id));
        root.querySelectorAll('button').forEach(button => { button.disabled = true; });
        try {
            const { settings } = await call(path, { method, body });
            use(settings, rule.id ?? settings.rules.find(item => !known.has(item.id))?.id);
            draw(message);
        } catch (error) {
            root.querySelectorAll('button').forEach(button => { button.disabled = false; });
            feedback(error.message);
        }
    }
    function feedback(message) {
        const node = root.querySelector('.lr-feedback');
        node.textContent = message;
        node.dataset.tone = 'bad';
        node.scrollIntoView({ block: 'center' });
    }

    function readItems() {
        rule.items = [...root.querySelectorAll('[data-item]')].map((node, index) => {
            const field = name => node.querySelector(`[data-field="${name}"]`).value;
            return { ...rule.items[index], section: field('section'), title: field('title').trim(),
                zoneId: Number(field('zone')) || null,
                checks: field('checks').split('\n').map(line => line.trim()).filter(Boolean) };
        });
    }
    const ruleBody = () => ({
        title: rule.title, enabled: rule.enabled, weekdays: rule.weekdays, createTime: rule.createTime,
        weekdayDeadline: rule.weekdayDeadline, weekendDeadline: rule.weekendDeadline,
        items: rule.items.map(({ section, title, checks, locationId, zoneId }) => ({ section, title, checks, locationId, zoneId }))
    });
    const saveRule = message => save(rule.id ? `/rules/${rule.id}` : '/rules', rule.id ? 'PUT' : 'POST', ruleBody(), message);

    root.addEventListener('toggle', event => {
        const key = event.target.dataset?.row;
        if (key) open[event.target.open ? 'add' : 'delete'](key);
    }, true);
    root.addEventListener('change', event => {
        if (!event.target.matches('[data-rule]')) return;
        use(state, Number(event.target.value));
        draw();
    });
    root.addEventListener('submit', event => {
        event.preventDefault();
        const form = event.target;
        const data = new FormData(form);
        const on = name => data.has(name);
        const number = name => data.get(name).trim() === '' ? null : Number(data.get(name).replace(',', '.'));
        if (form.dataset.form === 'items') { readItems(); return void saveRule('Пункти збережено.'); }
        if (form.dataset.form === 'rule') {
            Object.assign(rule, {
                title: data.get('title').trim(), enabled: on('enabled'), weekdays: data.getAll('day').map(Number),
                createTime: data.get('createTime'), weekdayDeadline: data.get('weekdayDeadline'), weekendDeadline: data.get('weekendDeadline')
            });
            return void saveRule('Збережено.');
        }
        if (form.dataset.form === 'people') {
            return void save('/settings/people', 'PUT', { reserveUserId: number('reserveUserId'), qrOwnerUserId: number('qrOwnerUserId'),
                observerUserIds: data.getAll('observer').map(Number) }, 'Збережено.');
        }
        if (form.dataset.form === 'report') {
            const { kind } = form.dataset;
            return void save(`/settings/repair-reports/${kind}`, 'PUT', { enabled: on('enabled'), channelMode: data.get('channelMode'),
                sendMinutes: reports[kind].read(data.get('time')), recipientIds: data.getAll('recipient').map(Number), toShift: on('toShift') }, 'Збережено.');
        }
        if (form.dataset.form === 'reminders') {
            const names = ['seniorUserId', 'seniorAfterMinutes', 'directorUserId', 'directorAfterMinutes', 'copyUserId', 'chatChannelId'];
            return void save('/settings/reminders', 'PUT', Object.fromEntries(names.filter(on).map(name => [name, number(name)])), 'Нагадування збережено.');
        }
        if (form.dataset.form === 'repairChannel') {
            return void save('/settings/repair-channel', 'PUT', { channelId: number('channelId') }, 'Канал збережено.');
        }
        if (form.dataset.form === 'zone') {
            const id = form.dataset.zone;
            return void save(id ? `/zones/${id}` : '/zones', id ? 'PUT' : 'POST', {
                name: data.get('name'), ownerUserId: number('ownerUserId'), deputyUserId: number('deputyUserId'),
                groupKeys: [data.get('group1'), data.get('group2')].filter(Boolean)
            }, 'Зону збережено.');
        }
        return void save('/settings/presence', 'PUT', {
            geoEnabled: on('geoEnabled'), wifiEnabled: on('wifiEnabled'), fastEnabled: on('fastEnabled'),
            lat: number('lat'), lng: number('lng'), radius: number('radius'), fastSeconds: number('fastSeconds')
        }, 'Збережено.');
    });
    root.addEventListener('click', async event => {
        const button = event.target.closest('button');
        if (!button) return;
        const data = button.dataset;
        if ('journal' in data) return void openJournal();
        if ('newRule' in data) { rule = blankRule(); open = new Set(['when', 'items']); return draw(); }
        if ('archive' in data && confirm(`Прибрати чек-лист «${rule.title}»? Старі обходи залишаться.`)) {
            return void save(`/rules/${rule.id}`, 'DELETE', undefined, 'Чек-лист прибрано.');
        }
        if ('add' in data || 'remove' in data || 'move' in data) {
            readItems();
            const index = Number(button.closest('[data-item]')?.dataset.item);
            if ('add' in data) rule.items.push({ section: 'manual', title: '', checks: [], locationId: null, zoneId: null });
            else {
                const [item] = rule.items.splice(index, 1);
                if ('move' in data) rule.items.splice(index + Number(data.move), 0, item);
            }
            return draw();
        }
        if ('rotate' in data && confirm(`Замінити QR для «${data.name}»? Старий код одразу перестане діяти.`)) {
            return void save(`/locations/${data.rotate}/rotate`, 'POST', {}, 'Код замінено. Надрукуй новий.');
        }
        if ('zoneRemove' in data && confirm(`Прибрати зону «${data.name}»?`)) {
            return void save(`/zones/${data.zoneRemove}`, 'DELETE', undefined, 'Зону прибрано.');
        }
        if ('repairChannel' in data && confirm('Створити канал «Щось зламалося» і додати до нього всіх працівників? Вони одразу побачать його в чаті.')) {
            return void save('/settings/repair-channel', 'POST', {}, 'Канал створено.');
        }
        if ('network' in data) return void save('/settings/network', 'POST', {}, 'Мережу запам’ятано.');
        if ('here' in data) {
            button.disabled = true;
            const place = await findPlace();
            button.disabled = false;
            if (place.status !== 'ok') return feedback('Не вдалося визначити місце. Дозволь доступ до місцезнаходження й спробуй ще раз.');
            const form = button.closest('form');
            form.elements.lat.value = place.lat.toFixed(6);
            form.elements.lng.value = place.lng.toFixed(6);
            button.textContent = `Взято, точність ${Math.round(place.accuracy)} м. Натисни «Зберегти».`;
        }
        if ('print' in data) {
            try {
                const { sheets } = await call('/qr' + (data.print ? `?locationId=${data.print}` : ''));
                sheetsRoot.innerHTML = sheets.map(sheet => `<article><h2>${esc(sheet.name)}</h2>${sheet.svg}<p>Наведи камеру телефона</p></article>`).join('');
                window.print();
            } catch (error) { feedback(error.message); }
        }
    });
    window.addEventListener('afterprint', () => { sheetsRoot.innerHTML = ''; });

    const start = async () => {
        try {
            use((await call('/settings')).settings);
            draw();
        } catch (error) {
            if (error.status === 401) {
                localStorage.setItem('pzp_auth_return_route_v1', JSON.stringify({ route: '/round-settings', at: Date.now(), reason: 'round-settings' }));
                return location.assign('/');
            }
            root.innerHTML = `<p role="alert">${esc(error.message)}</p>${error.status === 403 ? '' : '<button type="button" class="lr-primary" data-retry>Повторити</button>'}`;
            const retry = root.querySelector('[data-retry]');
            if (retry) retry.onclick = () => { retry.disabled = true; void start(); };
        }
    };
    void start();
}());
