/*
 * ChatPolls - polls in the chat: the card inside a message and the «Опитування» window.
 *
 * The server sends every poll as one view (services/chatPolls.js, mapPollView). Names of the
 * voters come only for an open poll; an anonymous one carries counts and the viewer's own choice.
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatPolls = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var OPTIONS_MIN = 2;
    var OPTIONS_MAX = 10;
    var TIMER_MAX = 2147483647;

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function plural(count, one, few, many) {
        var tens = count % 100;
        var units = count % 10;
        if (units === 1 && tens !== 11) return one;
        if (units >= 2 && units <= 4 && (tens < 12 || tens > 14)) return few;
        return many;
    }

    function isExpired(poll, now) {
        return Boolean(poll.expiresAt) && new Date(poll.expiresAt).getTime() <= now;
    }

    function deadlineText(value) {
        return new Date(value).toLocaleString('uk-UA', {
            day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv'
        });
    }

    function metaText(poll, now) {
        var parts = [poll.isAnonymous ? 'Анонімне опитування' : 'Опитування'];
        parts.push(poll.totalVoters
            ? poll.totalVoters + ' ' + plural(poll.totalVoters, 'учасник', 'учасники', 'учасників')
            : 'ще ніхто не голосував');
        if (poll.isClosed) parts.push('закрито');
        else if (isExpired(poll, now)) parts.push('час вийшов');
        else if (poll.expiresAt) parts.push('до ' + deadlineText(poll.expiresAt));
        return parts.join(' · ');
    }

    function optionHtml(poll, option, index, isOpen) {
        var mine = poll.myVotes.indexOf(index) !== -1;
        var percent = poll.totalVoters ? Math.round(option.votes / poll.totalVoters * 100) : 0;
        var voters = option.voters || [];
        return '<button type="button" class="chat-poll-option' + (mine ? ' is-mine' : '') + '" data-poll-option="' + index + '"' +
                ' aria-pressed="' + mine + '"' + (isOpen ? '' : ' disabled') + '>' +
                '<span class="chat-poll-bar" style="width:' + percent + '%" aria-hidden="true"></span>' +
                '<span class="chat-poll-option-row"><span class="chat-poll-option-text">' + esc(option.text) + '</span>' +
                '<span class="chat-poll-percent">' + percent + '%</span></span>' +
                (voters.length
                    ? '<span class="chat-poll-voters">' + voters.map(function (voter) { return esc(voter.name); }).join(', ') + '</span>'
                    : '') +
            '</button>';
    }

    function cardHtml(poll, viewerId, now) {
        var isOpen = !poll.isClosed && !isExpired(poll, now);
        return '<div class="chat-poll-question">' + esc(poll.question) + '</div>' +
            '<div class="chat-poll-meta">' + esc(metaText(poll, now)) + '</div>' +
            '<div class="chat-poll-options" role="group" aria-label="Варіанти відповіді">' +
                poll.options.map(function (option, index) { return optionHtml(poll, option, index, isOpen); }).join('') +
            '</div>' +
            (isOpen && String(poll.createdBy) === String(viewerId)
                ? '<button type="button" class="chat-poll-close" data-poll-close>Закрити опитування</button>'
                : '');
    }

    /** The poll after someone's vote. Own choice is in the names of an open poll; an anonymous one keeps what we knew. */
    function withVotes(poll, update, viewerId) {
        var own = update.options.reduce(function (list, option, index) {
            var chosen = (option.voters || []).some(function (voter) { return String(voter.id) === String(viewerId); });
            return chosen ? list.concat(index) : list;
        }, []);
        return Object.assign({}, poll, {
            options: update.options,
            totalVoters: update.totalVoters,
            myVotes: poll.isAnonymous ? poll.myVotes : own
        });
    }

    /** What the form would send, or the reason it cannot be sent. */
    function readForm(question, optionTexts) {
        var text = question.trim();
        var options = optionTexts.map(function (value) { return value.trim(); }).filter(Boolean);
        if (!text) return { error: 'Напишіть питання.', field: 'question' };
        if (options.length < OPTIONS_MIN) return { error: 'Потрібно щонайменше два варіанти.', field: 'options' };
        var unique = new Set(options.map(function (value) { return value.toLowerCase(); }));
        if (unique.size < options.length) return { error: 'Варіанти повторюються.', field: 'options' };
        return { question: text, options: options };
    }

    function create(deps) {
        var cards = new Map();
        var overlay = deps.overlay;
        var form = overlay.querySelector('form');
        var list = overlay.querySelector('[data-poll-form-options]');
        var addButton = overlay.querySelector('[data-poll-form-add]');
        var errorBox = overlay.querySelector('[data-poll-form-error]');
        var submit = overlay.querySelector('[type="submit"]');
        var channelId = null;
        var formOpened = 0;

        function forgetGone() {
            cards.forEach(function (card, id) {
                if (card.box.isConnected) return;
                clearTimeout(card.timer);
                cards.delete(id);
            });
        }

        function draw(card) {
            var focused = card.box.contains(document.activeElement) && document.activeElement.dataset.pollOption;
            card.box.innerHTML = cardHtml(card.poll, deps.getUserId(), Date.now());
            if (focused) {
                var again = card.box.querySelector('[data-poll-option="' + focused + '"]');
                if (again) again.focus({ preventScroll: true });
            }
            clearTimeout(card.timer);
            var left = card.poll.expiresAt ? new Date(card.poll.expiresAt).getTime() - Date.now() : 0;
            if (!card.poll.isClosed && left > 0 && left < TIMER_MAX) card.timer = setTimeout(function () { draw(card); }, left + 50);
        }

        function change(card, poll) {
            card.poll = poll;
            draw(card);
            deps.onChange(poll);
        }

        async function vote(card, index) {
            if (card.busy || card.poll.myVotes.indexOf(index) !== -1) return;
            card.busy = true;
            try {
                var res = await deps.api('POST', '/polls/' + card.poll.id + '/vote', { optionIndex: index });
                change(card, res.poll);
            } catch (err) {
                deps.notify(err.message || 'Не вдалося проголосувати', 'error');
                refresh(card);
            } finally {
                card.busy = false;
            }
        }

        async function close(card) {
            if (card.busy || !await deps.confirm('Закрити опитування? Голосувати більше ніхто не зможе.')) return;
            card.busy = true;
            try {
                await deps.api('POST', '/polls/' + card.poll.id + '/close');
                change(card, Object.assign({}, card.poll, { isClosed: true }));
            } catch (err) {
                deps.notify(err.message || 'Не вдалося закрити опитування', 'error');
            } finally {
                card.busy = false;
            }
        }

        async function refresh(card) {
            try {
                var res = await deps.api('GET', '/polls/' + card.poll.id + '/results');
                if (res && res.view) change(card, res.view);
            } catch (err) {
                console.warn('[Chat] Poll refresh failed:', err);
            }
        }

        function addOption(focus) {
            var count = list.children.length;
            if (count >= OPTIONS_MAX) return;
            var input = document.createElement('input');
            input.type = 'text';
            input.maxLength = 200;
            input.placeholder = 'Варіант ' + (count + 1);
            input.setAttribute('aria-label', 'Варіант ' + (count + 1));
            list.appendChild(input);
            addButton.hidden = count + 1 >= OPTIONS_MAX;
            if (focus) input.focus();
        }

        function showError(text) {
            errorBox.textContent = text;
        }

        function closeForm() {
            overlay.style.display = 'none';
            deps.focusBack();
        }

        form.addEventListener('submit', async function (event) {
            event.preventDefault();
            if (submit.disabled) return;
            var inputs = Array.prototype.slice.call(list.children);
            var read = readForm(form.elements.question.value, inputs.map(function (input) { return input.value; }));
            if (read.error) {
                showError(read.error);
                (read.field === 'question' ? form.elements.question : inputs.find(function (input) { return !input.value.trim(); }) || inputs[0]).focus();
                return;
            }
            showError('');
            submit.disabled = true;
            var opened = formOpened;
            try {
                var res = await deps.api('POST', '/channels/' + channelId + '/poll', {
                    question: read.question,
                    options: read.options,
                    isAnonymous: form.elements.anonymous.checked,
                    expiresInMinutes: Number(form.elements.deadline.value) || 0
                });
                deps.onCreated(res.message);
                if (opened === formOpened && overlay.style.display !== 'none') closeForm();
            } catch (err) {
                showError(err.message || 'Не вдалося створити опитування. Спробуйте ще раз.');
            } finally {
                submit.disabled = false;
            }
        });
        addButton.addEventListener('click', function () { addOption(true); });
        overlay.querySelector('[data-poll-form-cancel]').addEventListener('click', closeForm);

        return {
            /** Turns an empty element of a message into the poll card. */
            mount: function (box, poll) {
                var card = { box: box, poll: poll, busy: false, timer: 0 };
                var before = cards.get(String(poll.id));
                if (before) clearTimeout(before.timer);
                cards.set(String(poll.id), card);
                box.addEventListener('click', function (event) {
                    var option = event.target.closest('[data-poll-option]');
                    if (option) vote(card, Number(option.dataset.pollOption));
                    else if (event.target.closest('[data-poll-close]')) close(card);
                });
                draw(card);
            },
            onVotes: function (update) {
                var card = cards.get(String(update.pollId));
                if (card) change(card, withVotes(card.poll, update, deps.getUserId()));
            },
            onClosed: function (payload) {
                var card = cards.get(String(payload.pollId));
                if (card) change(card, Object.assign({}, card.poll, { isClosed: true }));
            },
            /** Votes are not in the list of missed changes: after a lost connection the shown polls are read again. */
            refreshShown: function () {
                forgetGone();
                return Promise.all(Array.from(cards.values()).map(refresh));
            },
            openForm: function (id) {
                channelId = id;
                formOpened += 1;
                form.reset();
                list.textContent = '';
                addOption(false);
                addOption(false);
                showError('');
                overlay.style.display = 'flex';
                form.elements.question.focus();
            },
            closeForm: closeForm
        };
    }

    return { OPTIONS_MAX: OPTIONS_MAX, cardHtml: cardHtml, withVotes: withVotes, readForm: readForm, create: create };
}));
