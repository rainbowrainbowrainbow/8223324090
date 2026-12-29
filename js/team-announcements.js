/*
 * TeamAnnouncements - the two windows behind «Оголошення» in the personal «CRM» conversation: the list of current
 * announcements and «Нове оголошення». A publisher also sees who has not pressed «Ознайомився», and can remind them.
 * The server decides every right (routes/team-announcements.js). Spec: docs/specs/crm-personal-chat.md
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.TeamAnnouncements = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var BASE = '/api/team-announcements';
    var PUBLISH_ACTION = 'team.announcements.publish';
    var STATES = { scheduled: 'Заплановано', ended: 'Завершено' };
    var CONFIRM_MS = 4000;

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function when(value) {
        var date = new Date(value || NaN);
        return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('uk-UA', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' });
    }

    function audienceText(item) {
        return item.audienceAll || !(item.audienceLabels || []).length ? 'Уся команда' : Array.from(new Set(item.audienceLabels)).join(', ');
    }

    /** What a publisher knows about the readers of one announcement. `now` in ms. */
    function progressHtml(item, now) {
        var personal = item.personal;
        if (!personal) return '';
        if (!personal.requested) {
            return item.state === 'ended' ? '' : '<p class="ta-note">Це оголошення ще не надсилали особисто.</p>' +
                '<button type="button" class="chat-event-btn" data-ta-action="send" data-ta-id="' + item.id + '">Надіслати кожному</button>';
        }
        if (!personal.delivered) return '<p class="ta-note">' + (item.state === 'scheduled' ? 'Кожен отримає його ' + esc(when(item.startsAt)) + '.' : 'Надсилаю…') + '</p>';
        if (!personal.total) return '<p class="ta-note">У вибраних ролях нікого немає.</p>';
        var html = '<p class="ta-progress">Ознайомились ' + personal.acknowledged + ' з ' + personal.total + '</p>';
        if (!personal.waiting.length) return html;
        html += '<details class="ta-waiting"' + (personal.waiting.length <= 5 ? ' open' : '') + '><summary>Ще не натиснули: ' + personal.waiting.length + '</summary><ul>' +
            personal.waiting.map(function (name) { return '<li>' + esc(name) + '</li>'; }).join('') + '</ul></details>';
        if (item.state !== 'live') return html;
        var early = personal.remindAt && new Date(personal.remindAt).getTime() > now;
        return html + '<button type="button" class="chat-event-btn" data-ta-action="remind" data-ta-id="' + item.id + '"' + (early ? ' disabled' : '') + '>Нагадати тим, хто не натиснув</button>' +
            (early ? '<p class="ta-note">Нагадати можна через 10 хвилин після попереднього повідомлення.</p>' : '');
    }

    function itemHtml(item, manage, now) {
        var meta = [when(item.startsAt), item.authorName, item.endsAt ? 'діє до ' + when(item.endsAt) : ''].filter(Boolean).map(esc).join(' · ');
        return '<li class="ta-item" data-ta-item="' + item.id + '">' +
            (STATES[item.state] ? '<span class="ta-state">' + STATES[item.state] + '</span>' : '') +
            '<h3>' + esc(item.title) + '</h3>' + (item.body ? '<p class="ta-body">' + esc(item.body) + '</p>' : '') +
            '<p class="ta-note">' + meta + '</p>' +
            (manage ? '<p class="ta-note">Для кого: ' + esc(audienceText(item)) + '</p>' + progressHtml(item, now) +
                '<button type="button" class="ta-archive" data-ta-action="archive" data-ta-id="' + item.id + '">Прибрати</button>' : '') + '</li>';
    }

    function listHtml(state, now) {
        if (state.error) return '<p class="chat-event-error" role="alert">' + esc(state.error) + '</p><button type="button" class="chat-event-btn" data-ta-action="reload">Спробувати ще раз</button>';
        if (!state.items) return '<p class="chat-event-note" role="status">Завантажую…</p>';
        if (!state.items.length) return '<p class="chat-event-note">Чинних оголошень немає.</p>';
        return '<ul class="ta-list">' + state.items.map(function (item) { return itemHtml(item, state.manage, now); }).join('') + '</ul>';
    }

    var FORM = '<form class="ta-form" novalidate>' +
        '<p class="ta-note">Кожен отримає його особисто в чаті «CRM» і натисне «Ознайомився».</p>' +
        '<div class="ta-field"><label for="taTitle">Заголовок</label><input id="taTitle" name="title" type="text" maxlength="160" autocomplete="off" aria-describedby="taTitleError">' +
            '<p class="chat-event-error" id="taTitleError" role="alert"></p></div>' +
        '<div class="ta-field"><label for="taBody">Текст</label><textarea id="taBody" name="body" rows="5" maxlength="4000" aria-describedby="taBodyError"></textarea>' +
            '<p class="chat-event-error" id="taBodyError" role="alert"></p></div>' +
        '<fieldset class="ta-field"><legend>Кому</legend>' +
            '<label class="ta-choice"><input type="radio" name="audience" value="all" checked> Уся команда</label>' +
            '<label class="ta-choice"><input type="radio" name="audience" value="roles"> Лише вибрані ролі</label>' +
            '<div class="ta-roles" hidden></div><p class="chat-event-error" id="taAudienceError" role="alert"></p></fieldset>' +
        '<div class="ta-dates"><div class="ta-field"><label for="taStarts">Надіслати</label><input id="taStarts" name="startsAt" type="datetime-local" aria-describedby="taStartsHint taStartsError">' +
            '<p class="ta-note" id="taStartsHint">Порожньо: одразу</p><p class="chat-event-error" id="taStartsError" role="alert"></p></div>' +
        '<div class="ta-field"><label for="taEnds">Діє до</label><input id="taEnds" name="endsAt" type="datetime-local" aria-describedby="taEndsHint taEndsError">' +
            '<p class="ta-note" id="taEndsHint">Порожньо: доки не прибереш</p><p class="chat-event-error" id="taEndsError" role="alert"></p></div></div>' +
        '<p class="chat-event-error" id="taFormError" role="alert"></p>' +
        '<button type="submit" class="chat-event-btn is-primary">Надіслати</button></form>';
    var FIELDS = { title: 'taTitle', body: 'taBody', audienceRoles: 'taAudience', startsAt: 'taStarts', endsAt: 'taEnds' };

    function toIso(value) {
        var date = new Date(value || NaN);
        return Number.isNaN(date.getTime()) ? null : date.toISOString();
    }

    function newKey() {
        var crypto = typeof self !== 'undefined' && self.crypto;
        return crypto && crypto.randomUUID ? crypto.randomUUID() : 'ta-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 14);
    }

    function readForm(form) {
        var roles = form.querySelector('input[name="audience"]:checked').value === 'roles';
        return {
            title: form.elements.title.value, body: form.elements.body.value,
            audienceRoles: roles ? Array.from(form.querySelectorAll('input[name="role"]:checked'), function (input) { return input.value; }) : 'all',
            startsAt: toIso(form.elements.startsAt.value), endsAt: toIso(form.elements.endsAt.value)
        };
    }

    function check(value) {
        var details = [];
        if (!value.title.trim()) details.push({ field: 'title', message: 'Напиши заголовок' });
        if (Array.isArray(value.audienceRoles) && !value.audienceRoles.length) details.push({ field: 'audienceRoles', message: 'Вибери хоча б одну роль' });
        if (value.endsAt && value.startsAt && value.endsAt <= value.startsAt) details.push({ field: 'endsAt', message: 'Кінець має бути пізніше початку' });
        return details;
    }

    /** deps: api(method, path, body), notify(text, type), window. */
    function create(deps) {
        var win = deps.window || window;
        var doc = win.document;
        var list = null;
        var listState = {};
        var form = null;
        var saving = false;
        var attempts = new Map(); // the words of an announcement → the number of the attempt to send them

        function dialog(id, title, body) {
            var element = doc.createElement('dialog');
            element.className = 'chat-event-sheet ta-dialog';
            element.setAttribute('aria-labelledby', id);
            element.innerHTML = '<div class="chat-event-sheet-head"><h2 id="' + id + '">' + title + '</h2>' +
                '<button type="button" class="chat-event-close" aria-label="Закрити">&times;</button></div><div class="chat-event-sheet-body">' + body + '</div>';
            element.addEventListener('click', function (event) {
                if (event.target.closest('.chat-event-close')) element.close();
            });
            element.addEventListener('close', function () {
                if (element.opener && element.opener.isConnected) element.opener.focus({ preventScroll: true });
                element.opener = null;
            });
            doc.body.appendChild(element);
            return element;
        }

        function show(element, opener) {
            element.opener = opener || null;
            if (!element.open) element.showModal();
        }

        // ---- The list ----
        function paintList() {
            var body = list.querySelector('.chat-event-sheet-body');
            var html = listHtml(listState, Date.now());
            if (body.shownHtml === html) return;
            body.shownHtml = html;
            body.innerHTML = html;
        }

        async function loadList() {
            var state = listState;
            try {
                var data = await deps.api('GET', BASE + (deps.canPublish() ? '?manage=1' : ''));
                if (state !== listState) return;
                state.items = data.items || [];
                state.manage = data.manage === true;
                state.error = '';
            } catch (error) {
                if (state !== listState) return;
                if (!state.items) state.error = 'Не вдалося завантажити. Перевір звʼязок.';
            }
            paintList();
        }

        function openList(opener) {
            if (!list) {
                list = dialog('taListTitle', 'Оголошення', '');
                list.addEventListener('click', onListClick);
            }
            listState = {};
            paintList();
            show(list, opener);
            return loadList();
        }

        async function onListClick(event) {
            var button = event.target.closest('[data-ta-action]');
            if (!button || button.disabled) return;
            var action = button.dataset.taAction;
            if (action === 'reload') { listState = {}; paintList(); loadList(); return; }
            if (action === 'archive' && !button.dataset.sure) {
                // The second press removes; there is no blocking question.
                button.dataset.sure = '1';
                button.textContent = 'Точно прибрати?';
                setTimeout(function () { if (!button.disabled) { delete button.dataset.sure; button.textContent = 'Прибрати'; } }, CONFIRM_MS);
                return;
            }
            button.disabled = true;
            try {
                var data = await deps.api('POST', BASE + '/' + button.dataset.taId + '/' + action);
                deps.notify(action === 'remind' ? 'Нагадування надіслано: ' + data.reminded : action === 'send' ? 'Надсилаю кожному' : 'Оголошення прибрано', 'success');
            } catch (error) {
                deps.notify(error.status ? error.message : 'Не вийшло. Спробуй ще раз.', 'error');
                button.disabled = false;
            }
            loadList();
        }

        // ---- The form ----
        function showErrors(details) {
            var first = null;
            details.forEach(function (detail) {
                var id = FIELDS[detail.field] || 'taForm';
                form.querySelector('#' + id + 'Error').textContent = detail.message;
                var input = form.querySelector('#' + id);
                if (input) { input.setAttribute('aria-invalid', 'true'); first = first || input; }
            });
            if (first) first.focus();
        }

        function clearErrors() {
            form.querySelectorAll('.chat-event-error').forEach(function (element) { element.textContent = ''; });
            form.querySelectorAll('[aria-invalid]').forEach(function (element) { element.removeAttribute('aria-invalid'); });
        }

        async function submit(event) {
            event.preventDefault();
            if (saving) return;
            clearErrors();
            var value = readForm(form.querySelector('form'));
            var details = check(value);
            if (details.length) { showErrors(details); return; }
            var button = form.querySelector('[type="submit"]');
            // When only the answer is lost, the second press repeats the same attempt and the server sends nothing twice.
            var words = JSON.stringify(value);
            if (!attempts.has(words)) attempts.set(words, newKey());
            saving = true;
            button.disabled = true;
            button.textContent = 'Надсилаю…';
            try {
                await deps.api('POST', BASE, Object.assign({ requestKey: attempts.get(words) }, value));
                attempts.delete(words);
                form.querySelector('form').reset();
                form.querySelector('.ta-roles').hidden = true;
                var opener = form.opener;
                form.close();
                deps.notify(value.startsAt && new Date(value.startsAt) > new Date() ? 'Оголошення заплановано' : 'Оголошення надіслано', 'success');
                openList(opener);
            } catch (error) {
                var server = error.payload && error.payload.details || error.details || [];
                showErrors(server.length ? server : [{ message: error.status ? error.message : 'Не надіслалось. Перевір звʼязок і спробуй ще раз.' }]);
            } finally {
                saving = false;
                button.disabled = false;
                button.textContent = 'Надіслати';
            }
        }

        async function loadRoles() {
            var box = form.querySelector('.ta-roles');
            if (box.childElementCount) return;
            try {
                var data = await deps.api('GET', BASE + '?manage=1&limit=1');
                box.innerHTML = (data.audienceOptions || []).map(function (option) {
                    return '<label class="ta-choice"><input type="checkbox" name="role" value="' + esc(option.role) + '"> ' + esc(option.label) + '</label>';
                }).join('');
            } catch (error) {
                showErrors([{ field: 'audienceRoles', message: 'Ролі не завантажились. Закрий вікно й відкрий ще раз.' }]);
            }
        }

        function openForm(opener) {
            if (!form) {
                form = dialog('taFormTitle', 'Нове оголошення', FORM);
                form.querySelector('form').addEventListener('submit', submit);
                form.addEventListener('input', function (event) {
                    // The reproach leaves as soon as the person starts to correct it.
                    if (event.target.getAttribute('aria-invalid')) clearErrors();
                });
                form.addEventListener('change', function (event) {
                    if (event.target.name === 'audience') form.querySelector('.ta-roles').hidden = event.target.value !== 'roles';
                });
            }
            clearErrors();
            show(form, opener);
            form.querySelector('#taTitle').focus();
            return loadRoles();
        }

        var opened = function () { return [form, list].filter(function (element) { return element && element.open; }); };
        return {
            openForm: openForm,
            openList: openList,
            isOpen: function () { return opened().length > 0; },
            close: function () { opened().slice(0, 1).forEach(function (element) { element.close(); }); }
        };
    }

    return { PUBLISH_ACTION: PUBLISH_ACTION, check: check, create: create, itemHtml: itemHtml, listHtml: listHtml, progressHtml: progressHtml };
}));
