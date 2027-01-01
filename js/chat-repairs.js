/* Repairs made from chat messages: the card under the message and the «Створити ремонт» form.
 * Works beside js/chat-page.js: it follows the message list and never changes the messages themselves. */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else {
        root.ChatRepairs = api;
        if (root.document) api.start(root);
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var STATE_LABELS = { 'new': 'Нова', working: 'У роботі', done: 'Полагоджено', cancelled: 'Скасовано' };
    var BATCH = 200;

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (char) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
        });
    }

    function deadlineText(value) {
        return value ? new Date(value).toLocaleString('uk-UA', {
            timeZone: 'Europe/Kyiv', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit'
        }) : '';
    }

    /** What stands under a message: the shared card, a visible call to create a repair, or nothing. */
    function slotHtml(repair, options) {
        var live = repair && repair.state !== 'cancelled';
        var html = '';
        if (repair) {
            var facts = [repair.owner || 'Без відповідального'];
            if (repair.deadline && repair.state !== 'done') facts.push('до ' + deadlineText(repair.deadline));
            html = '<div class="chat-repair-card" data-state="' + esc(repair.state) + '">' +
                '<span class="chat-repair-state">' + (repair.state === 'done' ? '✓ ' : '') + 'Ремонт · ' + esc(STATE_LABELS[repair.state] || STATE_LABELS['new']) + '</span>' +
                '<strong>' + esc(repair.title) + '</strong><span>' + esc(facts.join(' · ')) + '</span>' +
                (repair.canOpen ? '<a href="/profile?tab=myday&open=' + Number(repair.taskId) + '&businessContext=event_genix">Відкрити задачу</a>' : '') +
                '</div>';
        }
        if (!live && options.isRepairChannel) {
            html += '<div class="chat-repair-missing"' + (options.isReply ? ' data-quiet' : '') + '>' +
                (options.isReply ? '' : '<span>⚠ Задачі ще немає</span>') +
                (options.canCreate ? '<button type="button" data-chat-repair-create>Створити ремонт</button>' : '') + '</div>';
        }
        return html;
    }

    /** Owners offered for the chosen zone: everyone this person may assign plus the people responsible for the zone. */
    function ownersFor(form, zoneId) {
        var zone = form.zones.find(function (item) { return item.id === zoneId; });
        return form.people.filter(function (person) { return person.always || (zone && zone.people.indexOf(person.id) !== -1); });
    }

    function start(win) {
        var doc = win.document;
        var state = { channelId: null, isRepairChannel: false, canCreate: false, known: new Map(), run: 0 };
        var list = null;
        var timer = 0;

        function messages() {
            return Array.prototype.filter.call(list.querySelectorAll('.chat-message[data-message-id]'), function (el) {
                return /^\d+$/.test(el.dataset.messageId) && !el.classList.contains('is-outbox') && !el.classList.contains('is-deleted');
            });
        }

        function render(el) {
            var id = Number(el.dataset.messageId);
            var slot = el.querySelector('.chat-repair-slot');
            var html = state.known.has(id) ? slotHtml(state.known.get(id), {
                isRepairChannel: state.isRepairChannel, canCreate: state.canCreate, isReply: Boolean(el.querySelector('.chat-reply-block'))
            }) : '';
            if (!html) { if (slot) slot.remove(); return Boolean(slot); }
            if (!slot) {
                slot = doc.createElement('div');
                slot.className = 'chat-repair-slot';
                (el.querySelector('.chat-bubble') || el).appendChild(slot);
            }
            if (slot._html === html) return false;
            slot._html = html;
            slot.innerHTML = html;
            return true;
        }

        function renderAll() {
            var atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
            // Scroll only after a real change: an idle redraw would pull the message from under the pointer.
            var changed = messages().map(render).some(Boolean);
            if (changed && atEnd) list.scrollTop = list.scrollHeight;
        }

        function request(path, options) {
            return win.safeFetch('/api/chat' + path, Object.assign({ headers: win.getAuthHeaders() }, options)).then(function (response) {
                return typeof response.json === 'function' ? response.json() : response;
            });
        }

        async function load(ids) {
            var channelId = state.channelId;
            var run = state.run;
            var data = await request('/channels/' + channelId + '/repairs?messageIds=' + ids.join(','));
            if (run !== state.run) return;
            state.isRepairChannel = data.isRepairChannel === true;
            state.canCreate = data.canCreate === true;
            ids.forEach(function (id) { state.known.set(id, null); });
            data.repairs.forEach(function (repair) { state.known.set(repair.messageId, repair); });
        }

        async function refresh(all) {
            timer = 0;
            if (!list || !state.channelId) return;
            var ids = messages().map(function (el) { return Number(el.dataset.messageId); })
                .filter(function (id) { return all || !state.known.has(id); });
            try {
                for (var i = 0; i < ids.length; i += BATCH) await load(ids.slice(i, i + BATCH));
            } catch (error) {
                // The chat stays usable without cards; the next message, focus or reconnect asks again.
                if (win.console) win.console.warn('Repair cards were not loaded', error && error.message);
            }
            renderAll();
        }

        function schedule(all) {
            if (all) state.stale = true;
            if (timer) return;
            timer = win.setTimeout(function () {
                var stale = state.stale;
                state.stale = false;
                void refresh(stale);
            }, 120);
        }

        function selectChannel(id) {
            state.channelId = Number(id) || null;
            state.run++;
            state.known.clear();
            state.isRepairChannel = false;
            schedule(true);
        }

        function notify(text, type) {
            if (typeof win.showNotification === 'function') win.showNotification(text, type);
        }

        function saveRepair(messageId, repair) {
            state.known.set(Number(messageId), repair);
            renderAll();
        }

        function options(items, selected, empty) {
            return '<option value="">' + esc(empty) + '</option>' + items.map(function (item) {
                return '<option value="' + item.id + '"' + (item.id === selected ? ' selected' : '') + '>' + esc(item.name) + '</option>';
            }).join('');
        }

        function openForm(messageId, form) {
            var draft = form.draft;
            var dialog = doc.createElement('dialog');
            dialog.className = 'chat-modal chat-repair-dialog';
            dialog.setAttribute('aria-labelledby', 'chatRepairTitle');
            dialog.innerHTML = '<form><h3 class="chat-modal-title" id="chatRepairTitle">Створити ремонт</h3>' +
                '<div class="chat-modal-field"><label for="chatRepairName">Що зламалося</label><input id="chatRepairName" name="title" type="text" maxlength="200" required value="' + esc(draft.title) + '"></div>' +
                '<div class="chat-modal-field"><label for="chatRepairZone">Зона</label><select id="chatRepairZone" name="repairZoneId">' + options(form.zones, draft.repairZoneId, 'Не вказано') + '</select></div>' +
                '<div class="chat-modal-field"><label for="chatRepairOwner">Хто полагодить</label><select id="chatRepairOwner" name="ownerUserId">' +
                options(ownersFor(form, draft.repairZoneId), draft.ownerUserId, 'Не вибрано: задача буде на мені') + '</select>' +
                (draft.unavailable.length ? '<p class="chat-repair-hint">Згадано: ' + esc(draft.unavailable.join(', ')) + '. Призначити цю людину зараз не можна.</p>' : '') + '</div>' +
                '<div class="chat-modal-field"><label for="chatRepairDeadline">Термін (за Києвом)</label><input id="chatRepairDeadline" name="deadline" type="datetime-local" value="' + esc(draft.deadline || '') + '"></div>' +
                '<p class="chat-repair-error" role="alert"></p>' +
                '<div class="chat-modal-actions"><button type="button" class="chat-modal-btn chat-modal-btn-cancel" data-close>Скасувати</button>' +
                '<button type="submit" class="chat-modal-btn chat-modal-btn-primary">Створити ремонт</button></div></form>';
            doc.body.appendChild(dialog);
            var fields = dialog.querySelector('form').elements;
            var ownerChosen = Boolean(draft.ownerUserId);
            fields.ownerUserId.addEventListener('change', function () { ownerChosen = true; });
            fields.repairZoneId.addEventListener('change', function () {
                var zoneId = Number(fields.repairZoneId.value) || null;
                var zone = form.zones.find(function (item) { return item.id === zoneId; });
                var owners = ownersFor(form, zoneId);
                var owner = ownerChosen ? Number(fields.ownerUserId.value) : zone && zone.ownerUserId;
                fields.ownerUserId.innerHTML = options(owners, owner, 'Не вибрано: задача буде на мені');
            });
            dialog.querySelector('[data-close]').addEventListener('click', function () { dialog.close(); });
            dialog.addEventListener('close', function () { dialog.remove(); });
            dialog.querySelector('form').addEventListener('submit', async function (event) {
                event.preventDefault();
                var submit = dialog.querySelector('[type="submit"]');
                var error = dialog.querySelector('.chat-repair-error');
                submit.disabled = true;
                error.textContent = '';
                try {
                    var result = await request('/messages/' + messageId + '/repair', {
                        method: 'POST',
                        body: JSON.stringify({
                            title: fields.title.value, deadline: fields.deadline.value || null,
                            ownerUserId: Number(fields.ownerUserId.value) || null, repairZoneId: Number(fields.repairZoneId.value) || null
                        })
                    });
                    dialog.close();
                    saveRepair(messageId, result.repair);
                    notify(result.created ? result.warning || 'Ремонт створено.' : 'Ремонт із цього повідомлення вже створено.', result.warning ? 'warning' : 'success');
                } catch (failure) {
                    error.textContent = failure && failure.message || 'Не вдалося створити ремонт. Спробуй ще раз.';
                    submit.disabled = false;
                }
            });
            dialog.showModal();
            fields.title.focus();
        }

        async function create(messageId, button) {
            if (button) button.disabled = true;
            try {
                var form = await request('/messages/' + messageId + '/repair');
                if (form.repair) {
                    saveRepair(messageId, form.repair);
                    notify('Ремонт із цього повідомлення вже створено.', 'info');
                } else openForm(messageId, form);
            } catch (error) {
                notify(error && error.message || 'Не вдалося відкрити форму. Спробуй ще раз.', 'error');
            } finally {
                if (button) button.disabled = false;
            }
        }

        function ready() {
            list = doc.getElementById('chatMessages');
            if (!list) return;
            list.addEventListener('click', function (event) {
                var button = event.target.closest('[data-chat-repair-create]');
                if (!button) return;
                event.stopPropagation();
                void create(button.closest('.chat-message').dataset.messageId, button);
            });
            new win.MutationObserver(function (changes) {
                var own = changes.every(function (change) { return change.target.closest && change.target.closest('.chat-repair-slot'); });
                if (!own) schedule(false);
            }).observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-message-id'] });
            schedule(true);
        }

        win.addEventListener('chat:channel-selected', function (event) { selectChannel(event.detail && event.detail.id); });
        win.addEventListener('ws:chat', function (event) {
            var detail = event.detail || {};
            if (detail.eventType !== 'chat:repair' || Number(detail.payload && detail.payload.channelId) !== state.channelId) return;
            state.known.delete(Number(detail.payload.messageId));
            schedule(false);
        });
        win.addEventListener('ws:reconnected', function () { schedule(true); });
        win.addEventListener('focus', function () { schedule(true); });
        if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', ready); else ready();
        return { create: create };
    }

    return { ownersFor: ownersFor, slotHtml: slotHtml, start: start };
}));
