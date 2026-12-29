/**
 * «Поділитися» on Android: photos, files or text shared from another app wait on this device
 * (sw.js receiveChatShare) until the signed-in person picks a chat here.
 *
 * - Exactly once: the message keys come from the share id, and the chosen chat is written down
 *   before the first message is queued. A page closed halfway goes on with the same chat and the
 *   same keys, and the server keeps one copy per key.
 * - A share belongs to one account; js/auth.js bindSharedChatFiles decides whose it is and deletes it
 *   on sign-out or when another account signs in.
 * - It is deleted once its messages are in the chat outbox on the device, on «Скасувати», or an hour later.
 */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatShareTarget = api;
}(typeof window === 'undefined' ? globalThis : window, function (root) {
    'use strict';

    var CACHE = 'genix-chat-share';
    var ENTRY = /^\/__chat-share\/(([0-9a-z]+)-[0-9a-z]+)\/(meta|\d+)$/;
    var TTL_MS = 60 * 60 * 1000;
    var TEXT_MAX = 4000; // CHAT_TEXT_MAX in routes/chat.js
    var RECENT = 5;
    // Extension -> types the server accepts with it (CHAT_UPLOAD_TYPES in services/chatUploadStorage.js).
    // The first one is sent when the phone gives no usable type.
    var TYPES = {
        jpg: ['image/jpeg'], jpeg: ['image/jpeg'], png: ['image/png'], gif: ['image/gif'], webp: ['image/webp'],
        pdf: ['application/pdf'], doc: ['application/msword'], xls: ['application/vnd.ms-excel'], txt: ['text/plain'],
        docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
        xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
        zip: ['application/zip', 'application/x-zip-compressed'], mp3: ['audio/mpeg', 'audio/mp3'],
        mp4: ['video/mp4', 'audio/mp4', 'application/mp4'], ogg: ['audio/ogg', 'video/ogg', 'application/ogg'],
        wav: ['audio/wav', 'audio/x-wav'], webm: ['audio/webm', 'video/webm'], m4a: ['audio/mp4', 'audio/x-m4a']
    };

    /** The name and type the chat accepts for a shared file, or null. Phones often drop the extension. */
    function acceptedFile(file) {
        var name = String(file.name || '').split(/[\\/]/).pop().trim();
        var type = String(file.type || '').split(';')[0].trim().toLowerCase();
        var ext = (/\.([a-z0-9]+)$/i.exec(name) || [])[1];
        ext = ext ? ext.toLowerCase() : '';
        var known = Object.hasOwn(TYPES, ext) ? TYPES[ext] : null;
        if (known && known.includes(type)) return { name: name, type: type };
        var byType = Object.keys(TYPES).find(function (key) { return TYPES[key].includes(type); });
        if (byType) return { name: (name || 'Файл') + '.' + byType, type: type };
        return known && (!type || type === 'application/octet-stream') ? { name: name, type: known[0] } : null;
    }

    /** One text of the three fields. Android puts a link into «text»; a title beside anything else is noise. */
    function sharedText(meta) {
        var parts = [];
        var alone = !meta.text && !meta.url && !(meta.files || []).length;
        [meta.text, meta.url, alone ? meta.title : ''].forEach(function (part) {
            var value = String(part || '').trim();
            if (value && !parts.some(function (other) { return other.includes(value); })) parts.push(value);
        });
        return parts.join('\n');
    }

    // ---------- what waits on this device ----------

    function entryPath(id, name) { return '/__chat-share/' + id + '/' + name; }

    async function removeShare(id) {
        var cache = await root.caches.open(CACHE);
        // The description goes first: without it the rest is never shown again.
        await cache.delete(entryPath(id, 'meta'));
        var rest = (await cache.keys()).filter(function (request) {
            return new URL(request.url).pathname.startsWith(entryPath(id, ''));
        });
        await Promise.all(rest.map(function (request) { return cache.delete(request); }));
    }

    /** Complete shares, newest first. Old ones are deleted on the way. */
    async function waitingShares() {
        if (!root.caches || !await root.caches.has(CACHE)) return [];
        var ids = new Map();
        (await (await root.caches.open(CACHE)).keys()).forEach(function (request) {
            var match = ENTRY.exec(new URL(request.url).pathname);
            if (!match) return;
            var share = ids.get(match[1]) || { id: match[1], at: parseInt(match[2], 36), complete: false };
            share.complete = share.complete || match[3] === 'meta';
            ids.set(match[1], share);
        });
        var all = Array.from(ids.values());
        var old = all.filter(function (share) { return Date.now() - share.at > TTL_MS; });
        await Promise.all(old.map(function (share) { return removeShare(share.id); }));
        return all.filter(function (share) { return share.complete && !old.includes(share); })
            .sort(function (a, b) { return b.at - a.at; });
    }

    async function readMeta(id) {
        var stored = await (await root.caches.open(CACHE)).match(entryPath(id, 'meta'));
        return stored ? stored.json() : null;
    }

    async function writeMeta(id, meta) {
        await (await root.caches.open(CACHE)).put(entryPath(id, 'meta'), new Response(JSON.stringify(meta)));
    }

    /** Every shared file with its bytes, or with the reason the chat cannot take it. */
    async function readFiles(id, meta, tooBig) {
        var cache = await root.caches.open(CACHE);
        return Promise.all((meta.files || []).map(async function (info, index) {
            var accepted = acceptedFile(info);
            var item = { index: index, name: info.name || 'Файл', problem: '' };
            if (!accepted) item.problem = 'Такий тип файлу чат не приймає.';
            else if (!info.size) item.problem = 'Файл порожній.';
            else item.problem = tooBig(info);
            if (item.problem) return item;
            var stored = await cache.match(entryPath(id, index));
            if (!stored) { item.problem = 'Файл не вдалося прочитати. Поділіться ним ще раз.'; return item; }
            item.file = new File([await stored.arrayBuffer()], accepted.name, { type: accepted.type });
            return item;
        }));
    }

    // ---------- sending ----------

    /** Outbox entries of a share, in the order they were shared; the caption goes with the first file. */
    function outboxEntries(id, meta, files) {
        var target = meta.target;
        var started = Date.now();
        if (!files.length) {
            var key = 'share-' + id + '-text';
            return [{
                kind: 'message', channelId: target.channelId, clientMessageId: key,
                path: '/channels/' + target.channelId + '/messages',
                body: { content: target.caption, clientMessageId: key },
                preview: { content: target.caption }
            }];
        }
        return files.map(function (item, position) {
            var caption = position === 0 ? target.caption : '';
            return {
                kind: 'upload', channelId: target.channelId, clientMessageId: 'share-' + id + '-' + item.index,
                file: item.file, fileName: item.file.name, fileType: item.file.type,
                fields: caption ? { caption: caption } : {},
                preview: { content: caption || '📎 ' + item.file.name },
                // The outbox sends by time: keep the order of the share.
                createdAt: new Date(started + position).toISOString()
            };
        });
    }

    async function sendShare(chat, id, meta, files, channel) {
        var entries = outboxEntries(id, meta, files);
        for (var entry of entries) await chat.queue(entry);
        var saved = chat.queueIsSaved();
        if (saved) await removeShare(id);
        // Not awaited: the messages are safe, the window can close.
        chat.deliver(channel);
        if (!saved) removeOnceSent(chat, id, entries);
    }

    /**
     * The phone has no room for the outbox, so it lives only as long as this page. The share stays
     * until its messages have left the outbox; a reload before that sends them again under the same keys.
     */
    function removeOnceSent(chat, id, entries) {
        var session = signOuts;
        var timer = setInterval(function () {
            if (session !== signOuts) { clearInterval(timer); return; }
            if (entries.some(function (entry) { return chat.isQueued(entry.clientMessageId); })) return;
            clearInterval(timer);
            removeShare(id).catch(function (err) { console.error('[Chat share] Not removed:', err); });
        }, 500);
    }

    // ---------- the window ----------

    var closeWindow = null; // closes the open window without an answer (sign-out)
    var signOuts = 0; // work started before a sign-out must not show or delete anything after it

    function el(tag, className, text) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }

    function channelName(channel) { return String(channel.name || '').replace(/^#/, ''); }

    function button(className, text) {
        var node = el('button', 'chat-modal-btn ' + className, text);
        node.type = 'button';
        return node;
    }

    function filesView(files, urls) {
        var box = el('div', 'chat-share-target-files');
        files.filter(function (item) { return item.file; }).forEach(function (item) {
            if (/^image\//.test(item.file.type)) {
                var url = URL.createObjectURL(item.file);
                urls.push(url);
                var image = el('img', 'chat-share-target-photo');
                image.alt = item.file.name;
                image.src = url;
                box.append(image);
            } else box.append(el('span', 'chat-share-target-file', '📎 ' + item.file.name));
        });
        return box;
    }

    function problemsView(files) {
        var list = el('ul', 'chat-share-target-problems');
        list.setAttribute('role', 'alert');
        files.filter(function (item) { return item.problem; }).forEach(function (item) {
            list.append(el('li', '', 'Не надішлемо «' + item.name + '». ' + item.problem));
        });
        return list;
    }

    /** Resolves to 'sent', 'cancelled' or 'closed' (signed out: nothing was decided here). */
    function askWhere(chat, id, meta, files) {
        var good = files.filter(function (item) { return item.file; });
        var problems = files.length - good.length;
        var text = sharedText(meta);
        var nothing = !good.length && (files.length > 0 || !text);
        var urls = [];
        var channels = null;
        var targetId = null;
        var sending = false;
        var chosen = false; // a failed try may have queued a part: it can only be repeated to the same chat

        var overlay = el('div', 'chat-modal-overlay chat-share-target-overlay');
        overlay.id = 'chatShareTargetOverlay';
        var dialog = el('div', 'chat-modal');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-labelledby', 'chatShareTargetTitle');
        var title = el('h3', 'chat-modal-title', nothing ? 'Це не можна надіслати в чат' : 'Надіслати в чат');
        title.id = 'chatShareTargetTitle';
        var body = el('div', 'chat-share-target-body');
        var actions = el('div', 'chat-modal-actions');
        var cancel = button('chat-modal-btn-cancel', nothing ? 'Закрити' : 'Скасувати');
        var send = button('chat-modal-btn-primary', 'Надіслати');
        dialog.append(title, body, actions);
        overlay.append(dialog);
        if (good.length) body.append(filesView(files, urls));
        if (problems) body.append(problemsView(files));
        actions.append(cancel);

        var caption = el('textarea');
        var error = el('p', 'chat-share-target-error');
        var search = el('input');
        var list = el('div', 'chat-forward-list');
        if (!nothing) {
            caption.id = 'chatShareTargetCaption';
            caption.rows = 2;
            caption.value = text;
            caption.placeholder = good.length ? 'Можна залишити порожнім' : '';
            search.id = 'chatShareTargetSearch';
            search.type = 'search';
            search.placeholder = 'Пошук чату';
            search.autocomplete = 'off';
            error.setAttribute('role', 'alert');
            var captionField = el('div', 'chat-modal-field');
            var captionLabel = el('label', '', good.length ? 'Підпис' : 'Повідомлення');
            captionLabel.htmlFor = caption.id;
            captionField.append(captionLabel, caption);
            var targetField = el('div', 'chat-modal-field');
            var targetLabel = el('label', '', 'Кому надіслати');
            targetLabel.htmlFor = search.id;
            targetField.append(targetLabel, search, list);
            body.append(captionField, targetField);
            dialog.insertBefore(error, actions);
            actions.append(send);
        }

        function refresh() {
            var tooLong = caption.value.trim().length > TEXT_MAX;
            caption.setAttribute('aria-invalid', String(tooLong));
            if (tooLong) error.textContent = 'Текст задовгий: не більше ' + TEXT_MAX + ' символів.';
            else if (!sending && /^Текст/.test(error.textContent)) error.textContent = '';
            send.disabled = sending || targetId == null || tooLong || (!good.length && !caption.value.trim());
            cancel.disabled = sending;
        }

        function group(heading, rows) {
            if (!rows.length) return;
            var box = el('div', 'chat-forward-group');
            box.setAttribute('role', 'group');
            box.setAttribute('aria-label', heading);
            var head = el('div', 'chat-forward-heading', heading);
            head.setAttribute('aria-hidden', 'true');
            box.append(head);
            rows.forEach(function (channel) {
                var item = el('button', 'chat-forward-item', (channel.isDm ? '' : '# ') + channelName(channel));
                item.type = 'button';
                item.dataset.shareTargetTo = String(channel.id);
                item.setAttribute('aria-pressed', String(String(channel.id) === targetId));
                box.append(item);
            });
            list.append(box);
        }

        function drawChannels() {
            list.replaceChildren();
            refresh();
            if (!channels) return;
            var query = search.value.trim().toLocaleLowerCase('uk');
            var byTime = channels.slice().sort(function (a, b) { return chat.channelTime(b) - chat.channelTime(a); });
            if (query) {
                group('Знайдені чати', byTime.filter(function (channel) {
                    return channelName(channel).toLocaleLowerCase('uk').includes(query);
                }));
            } else {
                group('Недавні', byTime.slice(0, RECENT));
                group('Усі чати', byTime.slice(RECENT).sort(function (a, b) {
                    return channelName(a).localeCompare(channelName(b), 'uk');
                }));
            }
            if (!list.children.length) list.append(el('div', 'chat-forward-note', query ? 'Нічого не знайдено' : 'Немає чатів'));
        }

        async function loadChannels() {
            list.replaceChildren(el('div', 'chat-forward-note', 'Завантаження...'));
            try {
                channels = (await chat.loadChannels()).filter(function (channel) { return channel.canPost !== false; });
                drawChannels();
            } catch (err) {
                console.error('[Chat share] Chats not loaded:', err);
                var again = button('chat-share-target-again', 'Спробувати ще раз');
                again.addEventListener('click', loadChannels);
                list.replaceChildren(el('div', 'chat-forward-note', 'Не вдалося завантажити чати. Файли збережено на телефоні.'), again);
            }
        }

        return new Promise(function (resolve) {
            function finish(result) {
                closeWindow = null;
                urls.forEach(function (url) { URL.revokeObjectURL(url); });
                overlay.remove();
                resolve(result);
            }
            closeWindow = function () { finish('closed'); };

            async function cancelShare() {
                if (sending) return;
                await removeShare(id).catch(function (err) { console.error('[Chat share] Not removed:', err); });
                finish('cancelled');
            }

            async function confirm() {
                var channel = (channels || []).find(function (one) { return String(one.id) === targetId; });
                if (!channel || send.disabled) return;
                sending = true;
                error.textContent = '';
                refresh();
                try {
                    // Written down first: from here on the share can only go to this chat.
                    meta.target = { channelId: channel.id, caption: caption.value.trim() };
                    await writeMeta(id, meta);
                } catch (err) {
                    console.error('[Chat share] Choice not saved:', err);
                    delete meta.target;
                    sending = false;
                    error.textContent = 'На телефоні немає місця. Звільніть трохи памʼяті й натисніть «Надіслати» ще раз.';
                    refresh();
                    return;
                }
                try {
                    await sendShare(chat, id, meta, good, channel);
                    finish('sent');
                } catch (err) {
                    console.error('[Chat share] Not queued:', err);
                    sending = false;
                    chosen = true;
                    search.disabled = true;
                    error.textContent = 'Не вдалося надіслати. Спробуйте ще раз.';
                    refresh();
                }
            }

            cancel.addEventListener('click', cancelShare);
            send.addEventListener('click', confirm);
            caption.addEventListener('input', refresh);
            search.addEventListener('input', function () {
                targetId = null; // a chat that the search hides must not stay chosen unseen
                drawChannels();
            });
            list.addEventListener('click', function (event) {
                var item = event.target.closest('[data-share-target-to]');
                if (!item || sending || chosen) return;
                targetId = item.dataset.shareTargetTo;
                list.querySelectorAll('[data-share-target-to]').forEach(function (other) {
                    other.setAttribute('aria-pressed', String(other === item));
                });
                refresh();
            });
            overlay.addEventListener('keydown', function (event) {
                event.stopPropagation(); // shortcuts of the chat behind the window
                if (event.key === 'Escape') { event.preventDefault(); cancelShare(); return; }
                if (event.key !== 'Tab') return;
                var stops = Array.from(dialog.querySelectorAll('button, input, textarea')).filter(function (node) { return !node.disabled; });
                var edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
                if (document.activeElement !== edge) return;
                event.preventDefault();
                (event.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
            });
            // A tap beside the window does nothing: it must not throw the photos away.
            document.body.append(overlay);
            cancel.focus();
            if (!nothing) loadChannels();
        });
    }

    // ---------- start ----------

    async function handle(chat, id) {
        var session = signOuts;
        var meta = await readMeta(id);
        if (!meta) return true;
        if (meta.owner && meta.owner !== String(chat.userId)) { await removeShare(id); return true; }
        var files = await readFiles(id, meta, chat.tooBig);
        if (meta.target) {
            // The page was closed between the choice and the outbox: finish the same sending.
            var good = files.filter(function (item) { return item.file; });
            var channel = (await chat.loadChannels()).find(function (one) { return String(one.id) === String(meta.target.channelId); });
            if (channel) { await sendShare(chat, id, meta, good, channel); return true; }
            delete meta.target;
        }
        if (session !== signOuts) return false;
        return await askWhere(chat, id, meta, files) !== 'closed';
    }

    async function handleAll(chat) {
        // One after another, newest first: a second share never replaces an undecided one.
        for (var share of await waitingShares()) {
            if (!await handle(chat, share.id)) return;
        }
    }

    function takeFailure() {
        var url = new URL(root.location.href);
        if (url.searchParams.get('share') !== 'failed') return false;
        url.searchParams.delete('share');
        root.history.replaceState(root.history.state, '', url.pathname + url.search + url.hash);
        return true;
    }

    /** Called by the chat once the person is signed in and the chat is on screen. */
    async function open(chat) {
        try {
            if (takeFailure() && typeof showNotification === 'function') {
                showNotification('Не вдалося прийняти файли з телефона. Поділіться ними ще раз.', 'error');
            }
            if (typeof bindSharedChatFiles === 'function' && await bindSharedChatFiles(chat.userId, { reported: true })) {
                showNotification('Файли, якими поділилися з іншого акаунта, видалено. Якщо вони ваші, поділіться ними ще раз.', 'info');
            }
            if (!(await waitingShares()).length) return;
            var locks = root.navigator && root.navigator.locks;
            // Two chat windows on one phone: the second waits, and finds nothing left to send.
            if (locks) await locks.request(CACHE, function () { return handleAll(chat); });
            else await handleAll(chat);
        } catch (err) {
            console.error('[Chat share] Error:', err);
        }
    }

    if (root.addEventListener) {
        root.addEventListener('crm:auth-cleared', function () {
            signOuts++;
            if (closeWindow) closeWindow(); // js/auth.js logout deletes the files
        });
    }

    return Object.freeze({ open: open, acceptedFile: acceptedFile, sharedText: sharedText, outboxEntries: outboxEntries, waitingShares: waitingShares });
}));
