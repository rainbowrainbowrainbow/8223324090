'use strict';

const { randomBytes } = require('node:crypto');

const PREFIX = 'location_slot:v1:';
const STATUS_PREFIX = 'location_status:v1:';
const TTL_MS = 45_000;
const STATUS_TTL_MS = 10 * 60_000;
const MAX_PENDING = 256;
const unavailableMessages = {
    offline: 'Аудіо-ПК поза мережею. Відкрийте /pult після відновлення зв’язку.',
    switching: 'Триває перемикання аудіо-ПК. Відкрийте /pult після завершення.',
    unknown: 'Поточний аудіо-ПК не підтверджено. Перевірте Windows-пульт.',
    route_changed: 'Аудіо-ПК змінився. Відкрийте /pult і виберіть слот знову.',
    announcement_pending: 'Попередню команду прийнято. Перевірте «Статус» у попередньому меню.',
    announcement_playing: 'Триває оголошення. Відкрийте /pult після завершення.',
    announcement_unconfirmed: 'Результат попереднього оголошення ще не підтверджено. Перевірте історію у Windows-пульті.',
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
const expiredButton = { status: 'expired', text: 'Кнопка прострочена. Відкрийте нове меню пульта.' };
const MENU_PREFIX = 'location_menu:v1:';

function isLocationConsoleCommand(message, botUsername) {
    const command = typeof message?.text === 'string'
        ? /^\/pult(?:@([a-z0-9_]+))?$/i.exec(message.text.trim()) : null;
    return Boolean(command && (!command[1] || command[1].toLowerCase() === botUsername?.toLowerCase()));
}

function isLocationConsoleCallback(query) {
    return typeof query?.id === 'string' && Boolean(query.id) && typeof query.data === 'string'
        && [MENU_PREFIX, PREFIX, STATUS_PREFIX].some(prefix => query.data.startsWith(prefix));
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
    dispatch, playbackStatus, clock = Date.now }) {
    const buttons = new Map();

    async function openPanel(identity, locationId) {
        const binding = await lookupBinding(identity, locationId);
        if (!binding?.canPlay || !binding.operatorId) return { text: 'Для цієї локації доступ до пульта не надано.' };
        const { slots, audioStatus, executorLabel, announcementState } = await loadPanel(locationId);
        if (!Array.isArray(slots)) {
            return { text: unavailableMessages[audioStatus] ?? messages.unknown };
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
                ...identity, operatorId: binding.operatorId, bindingRevision: binding.revision, locationId, slot: slot.number, requestId: id,
                expiresAt: now + TTL_MS, operation: null,
                executorId: slot.executorId, expectedGeneration: slot.generation, expectedRevision: slot.revision,
            });
            inlineKeyboard.push([
                { text: slot.name, callback_data: PREFIX + id },
                { text: 'Статус', callback_data: STATUS_PREFIX + id },
            ]);
        }
        const hint = inlineKeyboard.length ? 'Натисніть назву, щоб запустити оголошення. «Статус» показує результат.'
            : unavailableMessages[announcementState] ?? 'Немає готових слотів.';
        return { text: executorLabel ? `Аудіо-ПК · ${executorLabel}\n${hint}` : hint, inline_keyboard: inlineKeyboard };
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

        if (!command.operation) {
            if (statusOnly) return present({ status: 'idle' });
            command.operation = Promise.resolve().then(() => dispatch({
                locationId: command.locationId,
                operatorId: command.operatorId,
                slot: command.slot,
                requestId: command.requestId,
                expiresAt: new Date(command.expiresAt).toISOString(),
                executorId: command.executorId, expectedGeneration: command.expectedGeneration, expectedRevision: command.expectedRevision,
            })).catch(() => ({ status: 'unknown' }));
            return present(await command.operation, command.requestId);
        }

        const previous = await command.operation;
        const peerId = previous?.peerId ?? command.executorId;
        if (!peerId || !['accepted', 'playing', 'unknown'].includes(previous?.status)) return present(previous, command.requestId);
        try {
            return present(await playbackStatus({
                locationId: command.locationId, peerId, requestId: command.requestId,
            }), command.requestId);
        } catch {
            return present({ status: 'unknown' });
        }
    }

    return { openPanel, handleCallback };
}

function buttonAvailable(command, now) {
    const deadline = command.operation ? command.expiresAt + STATUS_TTL_MS : command.expiresAt;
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

function createRoutedLocationConsoleTelegram({ routing, lookupBinding, getSlots, clock }) {
    return createLocationConsoleTelegram({
        lookupBinding, getSlots, clock,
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

function createLocationConsoleTelegramUpdateHandler({ panel, listLocations, telegramRequest, botUsername, clock = Date.now }) {
    const locationButtons = new Map();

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

    return async function handleUpdate(update) {
        const message = update?.message;
        if (isLocationConsoleCommand(message, botUsername)) return showLocations(message);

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
            await answer(query);
            await sendPanel(identity.chatId, content, query.message?.message_thread_id);
            return true;
        }
        if (data.startsWith(PREFIX) || data.startsWith(STATUS_PREFIX)) {
            const result = await panel.handleCallback(update);
            await answer(query, result?.text ?? messages.unknown);
            return true;
        }
        return false;
    };
}

module.exports = {
    createLocationConsoleTelegram, createRoutedLocationConsoleTelegram, createLocationConsoleTelegramUpdateHandler,
    isLocationConsoleCommand, isLocationConsoleCallback,
};
