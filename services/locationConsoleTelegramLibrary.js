'use strict';

const { randomBytes } = require('node:crypto');
const { LIBRARY_PREFIX, statusLine } = require('./locationConsoleTelegram');
const { AnnouncementGeneratorError, GENERATOR_MESSAGES, MAX_TEXT_LENGTH } = require('./locationConsoleAnnouncementGenerator');

// Location console bot: «➕ Нове оголошення» and «🗑 Очистити слот» for CRM library managers
// (admin and director; the creator passes). Announcers keep only the slot list. While the
// library is off, managers also get «⤴ Перенести слоти з ПК» (stage 3b import) when an
// importer is wired: confirm, then one message edited with the progress and the result.
//
// New announcement: the bot asks for the text (a reply from the same user in the same
// chat, with a timeout and «Скасувати»), generates it, sends the audio back as a preview,
// then offers «Поставити й запустити», «Лише поставити», «Скасувати». When every slot is
// taken it asks which slot to replace. Clear slot: pick a slot, confirm, unpin; clearing
// the last slot turns the library off, which the confirmation says.
//
// Everything here is in memory and bounded; a restart drops pending prompts and drafts,
// and their old buttons answer «Кнопка прострочена».

const TEXT_TTL_MS = 3 * 60_000;
const DRAFT_TTL_MS = 10 * 60_000;
const TOKEN_TTL_MS = 10 * 60_000;
const MAX_TOKENS = 512;
const MAX_PENDING_TEXT = 64;
const MAX_DRAFTS = 6;
const FIRST_PIN_WARNING = 'ПК локації перестануть показувати власні слоти й гратимуть лише слоти з CRM.';
const LAST_SLOT_WARNING = 'Це останній слот: бібліотеку на ПК буде вимкнено, і ПК повернуться до своїх власних слотів.';
const EXPIRED = 'Кнопка прострочена. Відкрийте нове меню пульта.';
const FORBIDDEN = 'Керувати бібліотекою оголошень можуть лише адміністратор і директор.';
const IMPORT_WARNING = 'Слоти цього ПК стануть бібліотекою CRM; після цього ПК гратимуть лише слоти з CRM.';
const IMPORT_POLL_MS = 2_000;
const IMPORT_WATCH_MS = 11 * 60_000;
const IMPORT_LIST_LIMIT = 40;
const IMPORT_SLOT_REASONS = {
    unsupported_format: 'формат не підтримується (лише MP3, WAV, M4A, AAC)',
    too_large: 'файл більший за 10 МБ',
    missing_file: 'файл не знайдено на ПК',
    upload_missing: 'файл не надійшов у CRM',
    upload_failed: 'файл не надійшов у CRM',
    not_reported: 'ПК не підтвердив файл',
    import_failed: 'не перенесено',
};
const IMPORT_FAILURES = {
    nothing_uploaded: 'ПК не надіслав жодного придатного файлу',
    library_active: 'на ПК уже діє бібліотека CRM',
    library_on: 'бібліотеку вже увімкнули іншим способом',
    expired: 'ПК не завершив перенесення за 10 хвилин',
};
const START_RESULTS = {
    not_on_pc: 'Файл ще не завантажився на ПК. Запустіть його пізніше через /pult.',
    no_executor: 'Немає підтвердженого аудіо-ПК. Запустіть оголошення пізніше через /pult.',
};

function createLocationConsoleTelegramLibrary({ lookupBinding, generator, importer, telegramRequest, sendAudio, statusWatcher,
    clock = Date.now, schedule = (work, ms) => { const timer = setTimeout(work, ms); timer.unref?.(); return timer; },
    cancel = timer => clearTimeout(timer) }) {
    const tokens = new Map();
    const pendingText = new Map();
    const drafts = new Map();
    const tasks = new Set();

    const key = identity => `${identity.chatId}:${identity.senderId}`;
    const thread = threadId => (Number.isSafeInteger(threadId) && threadId > 0 ? { message_thread_id: threadId } : {});

    function background(work) {
        const task = Promise.resolve().then(work).catch(() => {});
        tasks.add(task);
        task.finally(() => tasks.delete(task));
    }

    function purge(now = clock()) {
        for (const [id, token] of tokens) if (token.expiresAt <= now) tokens.delete(id);
        for (const [id, draft] of drafts) if (draft.expiresAt <= now) drafts.delete(id);
    }

    function issue(scope, action, payload = {}, ttl = TOKEN_TTL_MS) {
        purge();
        if (tokens.size >= MAX_TOKENS) tokens.delete(tokens.keys().next().value);
        const id = randomBytes(12).toString('hex');
        tokens.set(id, { ...scope, action, ...payload, expiresAt: clock() + ttl });
        return LIBRARY_PREFIX + id;
    }

    const button = (text, scope, action, payload) => ({ text, callback_data: issue(scope, action, payload) });

    async function send(scope, text, keyboard) {
        try {
            return await telegramRequest('sendMessage', {
                chat_id: scope.chatId, text, ...thread(scope.threadId),
                ...(keyboard?.length ? { reply_markup: { inline_keyboard: keyboard } } : {}),
            });
        } catch {
            return null;
        }
    }

    // Edits the message a button sits on; falls back to a new message (audio previews and
    // tests without message ids cannot be edited as text).
    async function respond(scope, messageId, text, keyboard, { editable = true } = {}) {
        if (editable && Number.isSafeInteger(messageId)) {
            try {
                return await telegramRequest('editMessageText', {
                    chat_id: scope.chatId, message_id: messageId, text,
                    reply_markup: { inline_keyboard: keyboard ?? [] },
                });
            } catch { /* Send a new message below. */ }
        }
        return send(scope, text, keyboard);
    }

    async function dropKeyboard(scope, messageId) {
        if (!Number.isSafeInteger(messageId)) return;
        try {
            await telegramRequest('editMessageReplyMarkup', {
                chat_id: scope.chatId, message_id: messageId, reply_markup: { inline_keyboard: [] },
            });
        } catch { /* Best effort. */ }
    }

    async function manager(identity, locationId, operatorId) {
        const binding = await lookupBinding(identity, locationId);
        if (!binding?.canManageLibrary || !binding.operatorId) return null;
        if (operatorId !== undefined && binding.operatorId !== operatorId) return null;
        return binding;
    }

    async function menuRows(identity, locationId, binding, threadId) {
        if (!generator || !binding?.canManageLibrary || !binding.operatorId) return [];
        const scope = { ...identity, locationId, operatorId: binding.operatorId, actorName: binding.actorName ?? null, threadId };
        const rows = [[button('➕ Нове оголошення', scope, 'new'), button('🗑 Очистити слот', scope, 'clear')]];
        if (importer) {
            // Offered only while the location has no CRM library yet.
            let enabled = true;
            try { enabled = (await generator.view(locationId)).enabled; } catch { /* Leave the row out. */ }
            if (!enabled) rows.push([button('⤴ Перенести слоти з ПК', scope, 'import')]);
        }
        return rows;
    }

    // ── New announcement ───────────────────────────────────────────────────────

    async function askForText(scope) {
        if (!generator.configured) return { text: GENERATOR_MESSAGES.not_configured };
        const current = await generator.view(scope.locationId);
        const previous = pendingText.get(key(scope));
        if (previous) cancelPending(key(scope), previous);
        if (pendingText.size >= MAX_PENDING_TEXT) {
            const [oldestKey, oldest] = pendingText.entries().next().value;
            cancelPending(oldestKey, oldest);
        }
        const entry = { ...scope, expiresAt: clock() + TEXT_TTL_MS, promptId: null, timer: null };
        pendingText.set(key(scope), entry);
        const warning = current.enabled ? '' : `\n\n⚠️ Перше оголошення увімкне бібліотеку на ПК: ${FIRST_PIN_WARNING}`;
        const prompt = await send(scope,
            `Надішліть текст оголошення відповіддю на це повідомлення (1–${MAX_TEXT_LENGTH} символів). Чекаю 3 хвилини.${warning}`,
            [[button('Скасувати', scope, 'cancel-text')]]);
        if (pendingText.get(key(scope)) !== entry) return { text: 'Чекаю текст оголошення.' };
        entry.promptId = Number.isSafeInteger(prompt?.message_id) ? prompt.message_id : null;
        entry.timer = schedule(() => {
            if (pendingText.get(key(scope)) !== entry) return;
            pendingText.delete(key(scope));
            background(() => respond(scope, entry.promptId,
                'Час очікування тексту минув. Натисніть «➕ Нове оголошення» ще раз.', []));
        }, TEXT_TTL_MS);
        return { text: 'Чекаю текст оголошення.' };
    }

    function cancelPending(pendingKey, entry) {
        if (pendingText.get(pendingKey) !== entry) return false;
        pendingText.delete(pendingKey);
        if (entry.timer) cancel(entry.timer);
        return true;
    }

    function wantsMessage(message) {
        if (typeof message?.text !== 'string' || message.text.startsWith('/')) return false;
        if (!Number.isSafeInteger(message.from?.id) || !Number.isSafeInteger(message.chat?.id) || message.from.is_bot) return false;
        const entry = pendingText.get(`${message.chat.id}:${message.from.id}`);
        if (!entry || entry.expiresAt <= clock()) return false;
        const replyTo = message.reply_to_message?.message_id;
        // A reply to another message is not the announcement text.
        return replyTo === undefined || entry.promptId === null || replyTo === entry.promptId;
    }

    async function handleMessage(message) {
        const pendingKey = `${message.chat.id}:${message.from.id}`;
        const entry = pendingText.get(pendingKey);
        if (!entry || !cancelPending(pendingKey, entry)) return false;
        const scope = { ...entry, threadId: entry.threadId ?? message.message_thread_id };
        background(() => generateDraft(scope, message.text));
        return true;
    }

    async function generateDraft(scope, rawText) {
        await dropKeyboard(scope, scope.promptId);
        let allowed;
        try {
            allowed = await manager(scope, scope.locationId, scope.operatorId);
        } catch {
            return send(scope, 'CRM тимчасово не підтверджує права. Спробуйте пізніше.');
        }
        if (!allowed) return send(scope, FORBIDDEN);
        let clean;
        try {
            clean = generator.prepare({ text: rawText });
        } catch (error) {
            return send(scope, `${error.message} Натисніть «➕ Нове оголошення» ще раз.`);
        }
        const progress = await send(scope, 'Генерую голос… Це може тривати до хвилини.');
        let audio;
        try {
            audio = await generator.synthesize({ actorId: scope.operatorId, text: clean.text });
        } catch (error) {
            const text = error instanceof AnnouncementGeneratorError ? error.message : GENERATOR_MESSAGES.upstream;
            return respond(scope, progress?.message_id, text, []);
        }
        purge();
        while (drafts.size >= MAX_DRAFTS) drafts.delete(drafts.keys().next().value);
        const draftId = randomBytes(12).toString('hex');
        drafts.set(draftId, { ...scope, ...clean, audio: audio.data, durationMs: audio.durationMs, expiresAt: clock() + DRAFT_TTL_MS });
        const keyboard = [
            [button('▶ Поставити й запустити', scope, 'place', { draftId, start: true })],
            [button('📌 Лише поставити', scope, 'place', { draftId, start: false })],
            [button('Скасувати', scope, 'discard', { draftId })],
        ];
        await respond(scope, progress?.message_id, `Голос згенеровано: «${clean.name}». Прослухайте прев’ю нижче.`, []);
        let sent = null;
        if (typeof sendAudio === 'function') {
            try {
                sent = await sendAudio({
                    chat_id: scope.chatId, ...thread(scope.threadId), caption: `Прев’ю: «${clean.name}»`,
                    title: clean.name, reply_markup: { inline_keyboard: keyboard },
                }, { buffer: audio.data, filename: 'announcement.wav', contentType: 'audio/wav' });
            } catch { sent = null; }
        }
        if (!sent) await send(scope, `Прев’ю недоступне. Поставити «${clean.name}» у слот?`, keyboard);
        return null;
    }

    async function placeDraft(scope, token, messageId, slot) {
        const draft = drafts.get(token.draftId);
        if (!draft || draft.expiresAt <= clock()) return { text: 'Чернетка вже недоступна. Створіть оголошення ще раз.' };
        drafts.delete(token.draftId);
        background(async () => {
            await dropKeyboard(scope, messageId);
            let placed;
            try {
                placed = await generator.place({
                    scopeId: scope.locationId, actorId: scope.operatorId, actorName: draft.actorName, text: draft.text,
                    name: draft.name, audio: draft.audio, durationMs: draft.durationMs,
                    ...(slot !== undefined && { slot, expectedRevision: token.revision }),
                });
            } catch {
                return send(scope, 'Не вдалося зберегти оголошення. Спробуйте ще раз.');
            }
            if (placed.status === 'full') {
                // Keep the draft for the replacement choice.
                drafts.set(token.draftId, { ...draft, expiresAt: clock() + DRAFT_TTL_MS });
                const rows = placed.slots.map(choice => [button(`${choice.slot} · замінити «${choice.name ?? 'порожній'}»`, scope,
                    'replace', { draftId: token.draftId, slot: choice.slot, start: token.start, revision: placed.revision })]);
                rows.push([button('Скасувати', scope, 'discard', { draftId: token.draftId })]);
                return send(scope, `Усі ${placed.slots.length} слотів зайняті. Який слот замінити оголошенням «${draft.name}»?`, rows);
            }
            if (placed.status === 'conflict')
                return send(scope, 'Бібліотеку щойно змінили. Створіть оголошення ще раз.');
            if (placed.status !== 'ok') return send(scope, 'Не вдалося поставити оголошення в слот.');
            const first = placed.firstPin ? `\nБібліотеку на ПК увімкнено: ${FIRST_PIN_WARNING}` : '';
            const headline = `«${placed.name}» поставлено в слот ${placed.slot}.${first}`;
            if (!token.start) return send(scope, headline);
            const status = await send(scope, `${headline}\nЗавантажується на ПК…`);
            const started = await generator.startWhenReady({
                scopeId: scope.locationId, actorId: scope.operatorId, slot: placed.slot, sha256: placed.sha256, origin: 'telegram',
            }).catch(() => ({ status: 'unknown' }));
            if (START_RESULTS[started.status]) return respond(scope, status?.message_id, `${headline}\n${START_RESULTS[started.status]}`, []);
            const watching = statusWatcher && Number.isSafeInteger(status?.message_id) && statusWatcher.watch({
                chatId: scope.chatId, messageId: status.message_id, baseText: headline, label: `Слот ${placed.slot}`,
                initial: started,
                read: () => generator.announcementStatus(scope.locationId, started.peerId, started.requestId),
            });
            if (!watching) {
                return respond(scope, status?.message_id, `${headline}\n▶ Слот ${placed.slot}: ${statusLine(started)}`, []);
            }
            return null;
        });
        return { text: 'Ставлю в слот…' };
    }

    // ── Clear slot ─────────────────────────────────────────────────────────────

    async function listForClearing(scope, messageId) {
        const current = await generator.view(scope.locationId);
        if (!current.enabled || !current.items.length) return { text: 'Бібліотека на ПК порожня: очищати нічого.' };
        const last = current.items.length === 1;
        const rows = current.items.map(item => [button(`${item.slot} · ${item.name}`, scope, 'clear-pick',
            { slot: item.slot, name: item.name, revision: current.revision, last })]);
        rows.push([button('Скасувати', scope, 'close')]);
        await send(scope, 'Який слот очистити?', rows);
        return { text: 'Оберіть слот.' };
    }

    async function confirmClearing(scope, token, messageId) {
        const warning = token.last ? `\n\n⚠️ ${LAST_SLOT_WARNING}` : '';
        await respond(scope, messageId, `Очистити слот ${token.slot} «${token.name}»?${warning}`, [[
            button('🗑 Так, очистити', scope, 'clear-yes', { slot: token.slot, name: token.name, revision: token.revision }),
            button('Скасувати', scope, 'close'),
        ]]);
        return { text: 'Підтвердіть очищення.' };
    }

    async function clearSlot(scope, token, messageId) {
        let result;
        try {
            result = await generator.unpin(scope.locationId, scope.operatorId, { slot: token.slot, expectedRevision: token.revision });
        } catch {
            return { text: 'CRM не відповіла. Спробуйте ще раз.' };
        }
        if (result.status === 'conflict') {
            await respond(scope, messageId, 'Бібліотеку щойно змінили. Натисніть «🗑 Очистити слот» ще раз.', []);
            return { text: 'Бібліотеку щойно змінили.' };
        }
        if (result.status !== 'ok') {
            await respond(scope, messageId, `Слот ${token.slot} уже порожній.`, []);
            return { text: 'Слот уже порожній.' };
        }
        const off = result.revision === null ? ' Бібліотеку на ПК вимкнено: ПК повернуться до своїх власних слотів.' : '';
        await respond(scope, messageId, `Слот ${token.slot} «${token.name}» очищено.${off}`, []);
        return { text: 'Слот очищено.' };
    }

    // ── Import a PC's own slots (stage 3b) ─────────────────────────────────────

    async function confirmImport(scope) {
        if (!importer) return { text: EXPIRED };
        if ((await generator.view(scope.locationId)).enabled)
            return { text: 'Бібліотека на ПК уже увімкнена: переносити нічого.' };
        const source = await importer.defaultSource(scope.locationId);
        if (!source) {
            await send(scope, 'Немає аудіо-ПК на зв’язку. Перенесіть слоти, коли ПК буде онлайн.');
            return { text: 'ПК не на зв’язку.' };
        }
        const name = source.machineName || source.deviceId;
        await send(scope, `Перенести слоти з ПК ${name}?\n\n⚠️ ${IMPORT_WARNING}`, [[
            button('⤴ Так, перенести', scope, 'import-yes', { deviceId: source.deviceId, machineName: name }),
            button('Скасувати', scope, 'close'),
        ]]);
        return { text: 'Підтвердіть перенесення.' };
    }

    async function startImport(scope, token, messageId) {
        const name = token.machineName;
        const result = await importer.start({
            scopeId: scope.locationId, deviceId: token.deviceId, requestId: randomBytes(12).toString('hex'),
            actorId: Number(scope.operatorId), actorName: scope.actorName ?? null,
        });
        const refusals = {
            library_on: 'Бібліотека на ПК уже увімкнена: переносити нічого.',
            device_offline: `ПК ${name} зараз не на зв’язку. Спробуйте, коли він буде онлайн.`,
            busy: 'Перенесення слотів уже триває. Дочекайтеся його завершення.',
        };
        if (result.status !== 'ok') {
            await respond(scope, messageId, refusals[result.status] ?? 'Не вдалося почати перенесення.', []);
            return { text: 'Перенесення не почато.' };
        }
        const first = importText(name, { state: 'requested', slots: [] });
        const sent = await respond(scope, messageId, first, []);
        const target = Number.isSafeInteger(messageId) ? messageId : sent?.message_id;
        watchImport(scope, { importId: result.importId, name, messageId: target, last: first, deadline: clock() + IMPORT_WATCH_MS });
        return { text: 'Перенесення почато.' };
    }

    function watchImport(scope, watch) {
        schedule(() => background(async () => {
            let status = null;
            try { status = await importer.status(scope.locationId, watch.importId); } catch { /* Try again below. */ }
            const done = status && ['completed', 'failed', 'expired'].includes(status.state);
            const late = clock() >= watch.deadline;
            if (status || late) {
                const text = status ? importText(watch.name, status) : importText(watch.name, { state: 'expired', slots: [] });
                if (text !== watch.last) {
                    watch.last = text;
                    await respond(scope, watch.messageId, text, []);
                }
            }
            if (!done && !late) watchImport(scope, watch);
        }), IMPORT_POLL_MS);
    }

    // ── Callbacks ──────────────────────────────────────────────────────────────

    async function handleCallback(update) {
        const query = update?.callback_query;
        const data = query?.data;
        if (typeof data !== 'string' || !data.startsWith(LIBRARY_PREFIX)) return null;
        const token = tokens.get(data.slice(LIBRARY_PREFIX.length));
        if (!token || token.expiresAt <= clock()) return { text: EXPIRED };
        const from = query.from;
        const chat = query.message?.chat;
        if (!Number.isSafeInteger(from?.id) || !Number.isSafeInteger(chat?.id)
            || String(from.id) !== token.senderId || String(chat.id) !== token.chatId)
            return { text: 'Ця кнопка видана іншому оператору або чату.' };
        const scope = {
            senderId: token.senderId, chatId: token.chatId, locationId: token.locationId, operatorId: token.operatorId,
            actorName: token.actorName, threadId: token.threadId,
        };
        if (!generator || !await manager(scope, token.locationId, token.operatorId)) return { text: FORBIDDEN };
        const messageId = query.message?.message_id;
        try {
            return await runAction(scope, token, data, messageId);
        } catch {
            return { text: 'CRM не відповіла. Спробуйте ще раз.' };
        }
    }

    async function runAction(scope, token, data, messageId) {
        switch (token.action) {
            case 'new': return askForText(scope);
            case 'cancel-text': {
                const entry = pendingText.get(key(scope));
                if (entry) cancelPending(key(scope), entry);
                await respond(scope, messageId, 'Нове оголошення скасовано.', []);
                return { text: 'Скасовано.' };
            }
            case 'place': return placeDraft(scope, token, messageId);
            case 'replace': return placeDraft(scope, token, messageId, token.slot);
            case 'discard':
                drafts.delete(token.draftId);
                await dropKeyboard(scope, messageId);
                await send(scope, 'Оголошення скасовано, у слот нічого не поставлено.');
                return { text: 'Скасовано.' };
            case 'clear': return listForClearing(scope, messageId);
            case 'clear-pick': return confirmClearing(scope, token, messageId);
            case 'clear-yes':
                tokens.delete(data.slice(LIBRARY_PREFIX.length));
                return clearSlot(scope, token, messageId);
            case 'import': return confirmImport(scope);
            case 'import-yes':
                tokens.delete(data.slice(LIBRARY_PREFIX.length));
                if (!importer) return { text: EXPIRED };
                return startImport(scope, token, messageId);
            case 'close':
                await respond(scope, messageId, 'Скасовано.', []);
                return { text: 'Скасовано.' };
            default: return { text: EXPIRED };
        }
    }

    return {
        menuRows, wantsMessage, handleMessage, handleCallback,
        async idle() { while (tasks.size) await Promise.allSettled([...tasks]); },
        get pendingCount() { return pendingText.size; },
        get draftCount() { return drafts.size; },
    };
}

function importLine(entry) {
    const name = entry.name || 'без назви';
    if (entry.state === 'imported') return `✅ ${entry.slot} · ${name}`;
    return `⏭ ${entry.slot} · ${name} — ${IMPORT_SLOT_REASONS[entry.reason] ?? 'пропущено'}`;
}

function importList(slots) {
    const lines = slots.slice(0, IMPORT_LIST_LIMIT).map(importLine);
    if (slots.length > IMPORT_LIST_LIMIT) lines.push(`… і ще ${slots.length - IMPORT_LIST_LIMIT}`);
    return lines.join('\n');
}

// One message for the whole import: progress, then the result list with skip reasons.
function importText(name, status) {
    const slots = Array.isArray(status.slots) ? status.slots : [];
    if (status.state === 'requested') return `⤴ Перенесення слотів з ПК ${name}…\nЧекаю, поки ПК надішле файли.`;
    if (status.state === 'uploading') return `⤴ Перенесення слотів з ПК ${name}…\nПК надіслав файлів: ${status.uploaded ?? 0}.`;
    if (status.state === 'completed') {
        const imported = slots.filter(entry => entry.state === 'imported').length;
        return `✅ Слоти з ПК ${name} перенесено в CRM: ${imported} з ${slots.length}.\n${importList(slots)}\n\nПК перейдуть на слоти з CRM за кілька секунд.`;
    }
    const reason = status.state === 'expired' ? IMPORT_FAILURES.expired : IMPORT_FAILURES[status.reason] ?? 'помилка CRM';
    const list = slots.length ? `\n${importList(slots)}` : '';
    return `❌ Не вдалося перенести слоти з ПК ${name}: ${reason}.\nБібліотеку не увімкнено, ПК грають свої слоти.${list}`;
}

module.exports = { createLocationConsoleTelegramLibrary, importText, FIRST_PIN_WARNING, LAST_SLOT_WARNING, IMPORT_WARNING, TEXT_TTL_MS };
