'use strict';

const { randomBytes } = require('node:crypto');

const PREFIX = 'location_slot:v1:';
// Old panels carried a «Статус» button with this prefix. New panels no longer show it (the
// bot edits the panel with the live status instead), but old messages keep working.
const STATUS_PREFIX = 'location_status:v1:';
const LIBRARY_PREFIX = 'location_lib:v1:';
const TTL_MS = 45_000;
const STATUS_TTL_MS = 10 * 60_000;
const MAX_PENDING = 256;
const MAX_CLICKS_PER_SLOT = 64;
const unavailableMessages = {
    offline: 'Аудіо-ПК поза мережею. Відкрийте /pult після відновлення зв’язку.',
    switching: 'Триває перемикання аудіо-ПК. Відкрийте /pult після завершення.',
    unknown: 'Поточний аудіо-ПК не підтверджено. Перевірте Windows-пульт.',
    route_changed: 'Аудіо-ПК змінився. Відкрийте /pult і виберіть слот знову.',
    announcement_pending: 'Попередню команду прийнято. Дочекайтеся її статусу в попередньому меню.',
    announcement_playing: 'Триває оголошення. Відкрийте /pult після завершення.',
    announcement_unconfirmed: 'Результат попереднього оголошення ще не підтверджено. Перевірте історію у Windows-пульті.',
    music_control_pending: 'Виконується команда музики. Спробуйте за кілька секунд.',
};
const messages = {
    idle: 'Команду ще не надсилали.',
    accepted: 'Команду прийнято. Очікуємо початку.',
    playing: 'Запис відтворюється.',
    played: 'Запис відтворено повністю.',
    interrupted: 'Відтворення оголошення перервано.',
    rejected: 'Команду відхилено. Запис не буде відкладено.',
    slot_changed: 'Запис у слоті змінився. Відкрийте /pult і виберіть його знову.',
    expired: 'Час для запуску минув. Аудіо-ПК не отримав команду. За потреби відкрийте /pult знову.',
    unknown: 'Аудіо-ПК не підтвердив результат. Перевірте історію оголошень у Windows-пульті перед повтором.',
};
// Short status words for the live status line the bot keeps in the panel message.
const statusLines = {
    accepted: 'прийнято, очікуємо початку',
    playing: 'грає',
    played: 'відтворено',
    interrupted: 'перервано',
    rejected: 'відхилено',
    slot_changed: 'запис у слоті змінився, відкрийте /pult знову',
    expired: 'ПК не встиг узяти команду',
    unknown: 'ПК не підтвердив результат, перевірте Windows-пульт',
};
const FINAL_STATUSES = new Set(['played', 'interrupted', 'rejected', 'slot_changed', 'expired']);
const STATUS_MARK = '\n\n▶ ';
const expiredButton = { status: 'expired', text: 'Кнопка прострочена. Відкрийте нове меню пульта.' };
const MENU_PREFIX = 'location_menu:v1:';

function isLocationConsoleCommand(message, botUsername) {
    const command = typeof message?.text === 'string'
        ? /^\/pult(?:@([a-z0-9_]+))?$/i.exec(message.text.trim()) : null;
    return Boolean(command && (!command[1] || command[1].toLowerCase() === botUsername?.toLowerCase()));
}

function isLocationConsoleCallback(query) {
    return typeof query?.id === 'string' && Boolean(query.id) && typeof query.data === 'string'
        && [MENU_PREFIX, PREFIX, STATUS_PREFIX, LIBRARY_PREFIX].some(prefix => query.data.startsWith(prefix));
}

function telegramIdentity(from, chat) {
    if (!Number.isSafeInteger(from?.id) || !Number.isSafeInteger(chat?.id)) return null;
    return { senderId: String(from.id), chatId: String(chat.id) };
}

function callbackIdentity(update) {
    const query = update?.callback_query;
    return telegramIdentity(query?.from, query?.message?.chat);
}

function createLocationConsoleTelegram({ lookupBinding, getSlots,
    loadPanel = async locationId => ({ slots: await getSlots(locationId) }),
    dispatch, playbackStatus, repeatCompleted = false, clock = Date.now }) {
    const buttons = new Map();

    async function openPanel(identity, locationId) {
        const binding = await lookupBinding(identity, locationId);
        if (!binding?.canPlay || !binding.operatorId) return { text: 'Для цієї локації доступ до пульта не надано.' };
        const { slots, audioStatus, executorLabel, announcementState } = await loadPanel(locationId);
        if (!Array.isArray(slots)) {
            return withBinding({ text: unavailableMessages[audioStatus] ?? messages.unknown }, binding);
        }
        const now = clock();
        for (const [key, record] of buttons) {
            if (!buttonAvailable(record, now)) buttons.delete(key);
        }
        const inlineKeyboard = [];
        for (const slot of slots) {
            if (!slot.ready || !Number.isInteger(slot.number) || slot.number < 1 || slot.number > 99) continue;
            if (buttons.size >= MAX_PENDING) break;
            const id = randomBytes(16).toString('hex');
            buttons.set(id, {
                ...identity, operatorId: binding.operatorId, bindingRevision: binding.revision, locationId, slot: slot.number,
                name: slot.name, expiresAt: now + TTL_MS, attempt: null, clicks: repeatCompleted ? new Map() : null,
                executorId: slot.executorId, expectedGeneration: slot.generation, expectedRevision: slot.revision,
            });
            inlineKeyboard.push([{ text: slot.name, callback_data: PREFIX + id }]);
        }
        const hint = inlineKeyboard.length ? (repeatCompleted ? 'Натисніть назву для запуску. Після завершення її можна натиснути знову.'
                : 'Натисніть назву, щоб запустити оголошення.') + ' Статус з’явиться в цьому повідомленні.'
            : unavailableMessages[announcementState] ?? 'Немає готових слотів.';
        return withBinding({ text: executorLabel ? `Аудіо-ПК · ${executorLabel}\n${hint}` : hint, inline_keyboard: inlineKeyboard }, binding);
    }

    async function handleCallback(update) {
        const data = update?.callback_query?.data;
        if (typeof data !== 'string') return null;
        const statusOnly = data.startsWith(STATUS_PREFIX);
        if (!statusOnly && !data.startsWith(PREFIX)) return null;
        const id = data.slice((statusOnly ? STATUS_PREFIX : PREFIX).length);
        const command = buttons.get(id);
        const identity = callbackIdentity(update);
        if (!command || !buttonAvailable(command, clock())) return expiredButton;
        if (!identity || identity.senderId !== command.senderId || identity.chatId !== command.chatId) {
            return { status: 'rejected', text: 'Ця кнопка видана іншому оператору або чату.' };
        }
        const binding = await lookupBinding(identity, command.locationId);
        if (!binding?.canPlay || binding.operatorId !== command.operatorId || binding.revision !== command.bindingRevision) {
            return { status: 'rejected', text: 'Ваш доступ до цього пульта більше не діє.' };
        }
        if (!buttonAvailable(command, clock())) return expiredButton;

        const queryId = update.callback_query.id;
        const clickId = !statusOnly && command.clicks && typeof queryId === 'string' && queryId.length <= 128 && queryId
            ? queryId : null;
        if (!command.attempt) {
            if (statusOnly) return present({ status: 'idle' });
            return startAttempt(command, clickId, id, command.expiresAt);
        }

        const known = clickId && command.clicks.get(clickId);
        const attempt = known || command.attempt;
        const result = await readAttempt(command, attempt);
        if (!clickId || known) return result;
        if (!buttonAvailable(command, clock()) || command.clicks.size >= MAX_CLICKS_PER_SLOT) return expiredButton;

        const replay = command.clicks.get(clickId);
        if (replay) return readAttempt(command, replay);
        if (command.attempt !== attempt || result.status !== 'played') {
            command.clicks.set(clickId, command.attempt);
            return command.attempt === attempt ? result : readAttempt(command, command.attempt);
        }

        return startAttempt(command, clickId, randomBytes(16).toString('hex'), clock() + TTL_MS);
    }

    async function startAttempt(command, clickId, requestId, expiresAt) {
        const operation = Promise.resolve().then(() => dispatch({
            locationId: command.locationId, operatorId: command.operatorId, slot: command.slot, requestId,
            expiresAt: new Date(expiresAt).toISOString(), executorId: command.executorId,
            expectedGeneration: command.expectedGeneration, expectedRevision: command.expectedRevision,
        })).catch(() => ({ status: 'unknown' }));
        const attempt = { requestId, operation };
        command.attempt = attempt;
        if (clickId) command.clicks.set(clickId, attempt);
        const previous = await operation;
        const result = present(previous, requestId);
        // The update handler keeps the panel message updated with this attempt's status.
        Object.defineProperty(result, 'watch', {
            value: { label: command.name ?? `Слот ${command.slot}`, initial: previous, read: () => readRaw(command, attempt) },
        });
        return result;
    }

    async function readRaw(command, attempt) {
        const previous = await attempt.operation;
        const peerId = previous?.peerId ?? command.executorId;
        if (!peerId || !['accepted', 'playing', 'unknown'].includes(previous?.status)) return previous;
        return playbackStatus({ locationId: command.locationId, peerId, requestId: attempt.requestId });
    }

    async function readAttempt(command, attempt) {
        try {
            return present(await readRaw(command, attempt), attempt.requestId);
        } catch {
            return present({ status: 'unknown' });
        }
    }

    return { openPanel, handleCallback };
}

// The panel answer carries the resolved binding for the update handler only; it is never
// sent to Telegram.
function withBinding(content, binding) {
    Object.defineProperty(content, 'binding', { value: binding });
    return content;
}

function buttonAvailable(command, now) {
    const deadline = command.attempt ? command.expiresAt + STATUS_TTL_MS : command.expiresAt;
    return now < deadline;
}

function present(result, requestId) {
    const status = Object.hasOwn(messages, result?.status) ? result.status : 'unknown';
    if (status === 'rejected' && Object.hasOwn(unavailableMessages, result.reason))
        return { status, text: unavailableMessages[result.reason] };
    const reference = requestId && ['accepted', 'playing', 'played', 'interrupted'].includes(status)
        ? ' ID ' + requestId.slice(-8).toUpperCase() : '';
    return { status, text: messages[status] + reference };
}

function statusLine(result) {
    const status = Object.hasOwn(statusLines, result?.status) ? result.status : 'unknown';
    if (status === 'rejected' && Object.hasOwn(unavailableMessages, result.reason))
        return `${statusLines.rejected}. ${unavailableMessages[result.reason]}`;
    return statusLines[status];
}

// Keeps one Telegram message updated with an announcement's status: «прийнято» → «грає»
// → «відтворено» or the rejection reason. Bounded: a few dozen watches, each polled for at
// most maxMs; timers never keep the process alive. After a restart the message simply
// keeps its last status.
function createAnnouncementStatusWatcher({ telegramRequest, clock = Date.now, intervalMs = 1_500, maxMs = 10 * 60_000,
    maxWatches = 32, schedule = (work, ms) => { const timer = setTimeout(work, ms); timer.unref?.(); return timer; },
    cancel = timer => clearTimeout(timer) }) {
    const watches = new Map();
    const running = new Set();

    function stop(key, watch) {
        if (watches.get(key) !== watch) return;
        watches.delete(key);
        if (watch.timer) cancel(watch.timer);
    }

    async function edit(key, watch, result) {
        const text = `${watch.baseText}${STATUS_MARK}${watch.label}: ${statusLine(result)}`;
        if (text === watch.text) return true;
        watch.text = text;
        try {
            await telegramRequest('editMessageText', {
                chat_id: watch.chatId, message_id: watch.messageId, text,
                ...(watch.replyMarkup && { reply_markup: watch.replyMarkup }),
            });
            return true;
        } catch (error) {
            // A deleted or no longer editable message ends the watch; other errors retry.
            if (error?.statusCode === 400 || error?.statusCode === 403) { stop(key, watch); return false; }
            return true;
        }
    }

    function tick(key, watch) {
        watch.timer = null;
        if (watches.get(key) !== watch) return;
        const task = (async () => {
            let result;
            try { result = await watch.read(); } catch { result = null; }
            if (watches.get(key) !== watch) return;
            if (result && !(await edit(key, watch, result))) return;
            if ((result && FINAL_STATUSES.has(result.status)) || clock() >= watch.deadline) return stop(key, watch);
            if (watches.get(key) === watch) watch.timer = schedule(() => tick(key, watch), intervalMs);
        })();
        running.add(task);
        task.finally(() => running.delete(task));
    }

    return {
        watch({ chatId, messageId, baseText = '', label, replyMarkup, read, initial }) {
            if (!Number.isSafeInteger(messageId) || chatId === undefined || typeof read !== 'function') return false;
            const key = `${chatId}:${messageId}`;
            const previous = watches.get(key);
            if (previous) stop(key, previous);
            if (watches.size >= maxWatches) {
                const [oldestKey, oldest] = watches.entries().next().value;
                stop(oldestKey, oldest);
            }
            const watch = {
                chatId, messageId, label: String(label ?? '').slice(0, 64) || 'Оголошення',
                baseText: String(baseText ?? '').split(STATUS_MARK)[0], replyMarkup, read,
                deadline: clock() + maxMs, timer: null, text: null,
            };
            watches.set(key, watch);
            const task = (async () => {
                if (initial && !(await edit(key, watch, initial))) return;
                if (initial && FINAL_STATUSES.has(initial.status)) return stop(key, watch);
                if (watches.get(key) === watch) watch.timer = schedule(() => tick(key, watch), intervalMs);
            })();
            running.add(task);
            task.finally(() => running.delete(task));
            return true;
        },
        get size() { return watches.size; },
        async idle() { while (running.size) await Promise.allSettled([...running]); },
        stopAll() { for (const [key, watch] of [...watches]) stop(key, watch); },
    };
}

function createRoutedLocationConsoleTelegram({ routing, lookupBinding, getSlots, repeatCompleted, clock }) {
    return createLocationConsoleTelegram({
        lookupBinding, getSlots, repeatCompleted, clock,
        loadPanel: getSlots ? undefined : locationId => routing.announcementPanel(locationId),
        dispatch: ({ locationId, operatorId, slot, requestId, expiresAt, executorId, expectedGeneration, expectedRevision }) =>
            routing.queueAnnouncement(locationId, {
                requestId, actorId: String(operatorId), slot, expiresAt: Date.parse(expiresAt), origin: 'telegram',
                executorId, expectedGeneration, expectedRevision,
            }),
        playbackStatus: ({ locationId, peerId, requestId }) =>
            routing.announcementStatus(locationId, peerId, requestId),
    });
}


const MENU_TTL_MS = 5 * 60_000;

function createLocationConsoleTelegramUpdateHandler({ panel, listLocations, telegramRequest, botUsername, clock = Date.now,
    library = null, statusWatcher }) {
    const locationButtons = new Map();
    const watcher = statusWatcher ?? createAnnouncementStatusWatcher({ telegramRequest, clock });

    async function sendPanel(chatId, content, threadId) {
        const payload = { chat_id: chatId, text: content.text };
        if (Number.isSafeInteger(threadId) && threadId > 0) payload.message_thread_id = threadId;
        if (content.inline_keyboard?.length) payload.reply_markup = { inline_keyboard: content.inline_keyboard };
        await telegramRequest('sendMessage', payload);
    }

    const answer = (query, text) => telegramRequest('answerCallbackQuery', {
        callback_query_id: query.id,
        ...(text ? { text } : {}),
    });

    async function showLocations(message) {
        const identity = telegramIdentity(message.from, message.chat);
        if (!identity) return false;
        const locations = await listLocations(identity);
        const now = clock();
        for (const [id, button] of locationButtons) {
            if (button.expiresAt <= now) locationButtons.delete(id);
        }

        const keyboard = [];
        for (const location of locations ?? []) {
            if (locationButtons.size >= MAX_PENDING) break;
            if (typeof location.id !== 'string' || !location.id || typeof location.name !== 'string' || !location.name.trim())
                continue;
            const id = randomBytes(16).toString('hex');
            locationButtons.set(id, { identity, locationId: location.id, expiresAt: now + MENU_TTL_MS });
            keyboard.push([{ text: location.name, callback_data: MENU_PREFIX + id }]);
        }

        await sendPanel(identity.chatId, {
            text: keyboard.length ? 'Оберіть локацію.' : 'Немає доступних локацій для пульта.',
            inline_keyboard: keyboard,
        }, message.message_thread_id);
        return true;
    }

    async function handleUpdate(update) {
        const message = update?.message;
        if (isLocationConsoleCommand(message, botUsername)) return showLocations(message);
        if (message && library?.wantsMessage(message)) return library.handleMessage(message);

        const query = update?.callback_query;
        if (!isLocationConsoleCallback(query)) return false;
        const data = query.data;
        if (data.startsWith(MENU_PREFIX)) {
            const button = locationButtons.get(data.slice(MENU_PREFIX.length));
            const identity = callbackIdentity(update);
            if (!button || button.expiresAt <= clock()) {
                await answer(query, 'Меню прострочене. Введіть /pult ще раз.');
                return true;
            }
            if (!identity || identity.senderId !== button.identity.senderId || identity.chatId !== button.identity.chatId) {
                await answer(query, 'Меню відкрив інший оператор або чат.');
                return true;
            }
            const content = await panel.openPanel(identity, button.locationId);
            const threadId = query.message?.message_thread_id;
            // Library managers also get «Нове оголошення» and «Очистити слот».
            const extra = library && content.binding ? await library.menuRows(identity, button.locationId, content.binding, threadId) : [];
            await answer(query);
            await sendPanel(identity.chatId, extra.length
                ? { text: content.text, inline_keyboard: [...(content.inline_keyboard ?? []), ...extra] } : content, threadId);
            return true;
        }
        if (data.startsWith(LIBRARY_PREFIX)) {
            if (!library) {
                await answer(query, expiredButton.text);
                return true;
            }
            const result = await library.handleCallback(update);
            await answer(query, result?.text);
            return true;
        }
        if (data.startsWith(PREFIX) || data.startsWith(STATUS_PREFIX)) {
            const result = await panel.handleCallback(update);
            await answer(query, result?.text ?? messages.unknown);
            const target = query.message;
            if (result?.watch && Number.isSafeInteger(target?.message_id) && Number.isSafeInteger(target?.chat?.id)) {
                watcher.watch({
                    chatId: target.chat.id, messageId: target.message_id, baseText: target.text ?? '',
                    label: result.watch.label, replyMarkup: target.reply_markup, read: result.watch.read,
                    initial: result.watch.initial,
                });
            }
            return true;
        }
        return false;
    }
    handleUpdate.statusWatcher = watcher;
    return handleUpdate;
}

module.exports = {
    LIBRARY_PREFIX,
    createLocationConsoleTelegram, createRoutedLocationConsoleTelegram, createLocationConsoleTelegramUpdateHandler,
    createAnnouncementStatusWatcher, isLocationConsoleCommand, isLocationConsoleCallback, statusLine,
};
