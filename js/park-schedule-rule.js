/* Settings of the recurring «Виставити графік» task: creation days, deadlines and groups. */
(function () {
    'use strict';

    let deps = null;
    let state = null;

    function esc(value) {
        return String(value ?? '').replace(/[&<>"']/g, char => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[char]));
    }

    function dialog() { return document.getElementById('parkScheduleRuleDialog'); }
    function body() { return document.getElementById('parkScheduleRuleBody'); }

    function setFeedback(message, tone) {
        const node = document.getElementById('parkScheduleRuleFeedback');
        if (!node) return;
        node.textContent = message || '';
        node.hidden = !message;
        node.dataset.tone = tone || 'info';
    }

    function ownerOptions(selected) {
        return state.owners.map(owner => {
            const names = owner.names.length ? owner.names.join(', ') : 'немає працівника';
            return '<option value="' + esc(owner.profession) + '"' + (owner.profession === selected ? ' selected' : '') + '>'
                + esc(owner.title + ' · ' + names) + '</option>';
        }).join('');
    }

    function dueDayOptions(selected) {
        let html = '<option value=""' + (selected == null ? ' selected' : '') + '>Останній день місяця</option>';
        for (let day = 1; day <= 31; day += 1) {
            html += '<option value="' + day + '"' + (selected === day ? ' selected' : '') + '>' + day + ' число</option>';
        }
        return html;
    }

    function groupRow(group) {
        const id = 'psr-' + group.key;
        return '<li class="park-schedule-rule-group" data-group-key="' + esc(group.key) + '">'
            + '<div class="park-schedule-rule-group-head">'
            + '<strong>' + esc(group.label) + '</strong>'
            + '<label class="park-schedule-rule-switch"><input type="checkbox" data-field="enabled"'
            + (group.enabled ? ' checked' : '') + '> Увімкнено</label>'
            + '</div>'
            + '<div class="park-schedule-rule-group-fields">'
            + '<label for="' + id + '-required">Статус'
            + '<select id="' + id + '-required" data-field="required">'
            + '<option value="true"' + (group.required ? ' selected' : '') + '>Обов’язкова</option>'
            + '<option value="false"' + (group.required ? '' : ' selected') + '>Необов’язкова</option>'
            + '</select></label>'
            + '<label for="' + id + '-owner">Хто виставляє'
            + '<select id="' + id + '-owner" data-field="ownerProfession">' + ownerOptions(group.ownerProfession) + '</select></label>'
            + '</div></li>';
    }

    function render() {
        const { rule } = state;
        body().innerHTML = '<form class="booking-rule-editor park-schedule-rule-form" id="parkScheduleRuleForm" novalidate>'
            + '<label class="park-schedule-rule-switch"><input type="checkbox" name="enabled"' + (rule.enabled ? ' checked' : '')
            + '> Створювати задачу «Виставити графік» автоматично</label>'
            + '<fieldset><legend>Графік на 1–15 число</legend>'
            + '<div class="park-schedule-rule-pair">'
            + '<label for="psrFirstCreate">Створити (число попереднього місяця)'
            + '<input id="psrFirstCreate" name="firstCreate" type="number" inputmode="numeric" min="1" max="28" required value="'
            + esc(rule.firstHalf.createDay) + '"></label>'
            + '<label for="psrFirstDue">Дедлайн (попередній місяць)'
            + '<select id="psrFirstDue" name="firstDue">' + dueDayOptions(rule.firstHalf.dueDay) + '</select></label>'
            + '</div></fieldset>'
            + '<fieldset><legend>Графік на 16 – кінець місяця</legend>'
            + '<div class="park-schedule-rule-pair">'
            + '<label for="psrSecondCreate">Створити (число цього місяця)'
            + '<input id="psrSecondCreate" name="secondCreate" type="number" inputmode="numeric" min="1" max="15" required value="'
            + esc(rule.secondHalf.createDay) + '"></label>'
            + '<label for="psrSecondDue">Дедлайн (число цього місяця)'
            + '<input id="psrSecondDue" name="secondDue" type="number" inputmode="numeric" min="1" max="15" required value="'
            + esc(rule.secondHalf.dueDay) + '"></label>'
            + '</div>'
            + '<label for="psrDueTime">Час дедлайну<input id="psrDueTime" name="dueTime" type="time" required value="'
            + esc(rule.dueTime) + '"></label>'
            + '</fieldset>'
            + '<fieldset><legend>Групи</legend>'
            + '<p class="park-schedule-rule-note">Необов’язкові групи видно в задачі, але вони не заважають її закрити. '
            + 'Вимкнені групи не потрапляють у задачу.</p>'
            + '<ul class="park-schedule-rule-groups">' + rule.groups.map(groupRow).join('') + '</ul>'
            + '</fieldset>'
            + '<p class="park-schedule-rule-note">Хто контролює заповнення, визначає право «Нагляд за заповненням графіка». '
            + 'Право редагувати графік своїх професій HR видає окремо.</p>'
            + '<p class="booking-rule-feedback" id="parkScheduleRuleFeedback" role="status" hidden></p>'
            + '<div class="booking-rule-actions">'
            + '<button type="button" class="btn-secondary" data-action="close">Скасувати</button>'
            + '<button type="submit" class="btn-primary">Зберегти</button>'
            + '</div></form>';
        document.getElementById('parkScheduleRuleForm').addEventListener('submit', save);
        body().querySelector('[data-action="close"]').addEventListener('click', () => dialog().close());
    }

    function collect(form) {
        const value = name => form.elements[name].value;
        return {
            updatedAt: state.rule.updatedAt,
            enabled: form.elements.enabled.checked,
            firstHalf: { createDay: Number(value('firstCreate')), dueDay: value('firstDue') === '' ? null : Number(value('firstDue')) },
            secondHalf: { createDay: Number(value('secondCreate')), dueDay: Number(value('secondDue')) },
            dueTime: value('dueTime'),
            groups: [...form.querySelectorAll('[data-group-key]')].map(row => ({
                key: row.dataset.groupKey,
                enabled: row.querySelector('[data-field="enabled"]').checked,
                required: row.querySelector('[data-field="required"]').value === 'true',
                ownerProfession: row.querySelector('[data-field="ownerProfession"]').value
            }))
        };
    }

    async function request(method, payload) {
        const response = await deps.fetch(deps.apiBase + '/tasks/park-schedule/rule', {
            method,
            headers: deps.headers(method !== 'GET'),
            ...(payload ? { body: JSON.stringify(payload) } : {})
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Не вдалося завантажити налаштування задачі на графік.');
        return data;
    }

    async function save(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const submit = form.querySelector('[type="submit"]');
        submit.disabled = true;
        setFeedback('Зберігаю…');
        try {
            state = await request('PUT', collect(form));
            render();
            setFeedback('Збережено. Нові дати діють з наступного створення задач.', 'success');
            deps.notify?.('Налаштування задачі на графік збережено.', 'success');
        } catch (error) {
            setFeedback(error.message, 'error');
            submit.disabled = false;
        }
    }

    async function open(event) {
        const button = event?.currentTarget;
        if (button) button.disabled = true;
        body().innerHTML = '<p class="booking-rule-feedback" role="status">Завантаження…</p>';
        if (!dialog().open) dialog().showModal();
        try {
            state = await request('GET');
            render();
            body().querySelector('input, select')?.focus();
        } catch (error) {
            body().innerHTML = '<p class="booking-rule-feedback" role="alert" data-tone="error">' + esc(error.message) + '</p>';
        } finally {
            if (button) button.disabled = false;
        }
    }

    function init(options) {
        deps = options;
        document.getElementById('taskCenterScheduleRule')?.addEventListener('click', open);
    }

    window.ParkScheduleRule = { init, open };
}());
