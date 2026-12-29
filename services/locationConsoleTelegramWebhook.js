'use strict';

const { createCrmLocationConsoleTelegram } = require('./locationConsoleTelegramCrmAccess');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { isLocationConsoleCommand, isLocationConsoleCallback } = require('./locationConsoleTelegram');

const botUsername = 'MySuperReport_bot';

function createLocationConsoleTelegramWebhook({ env, parkRozvagPilot, pool, location, stagingAudio, telegramRequest, clock,
    sendTelegramAudio, isLibraryManager }) {
    const chatId = parkRozvagPilot?.chatId ?? env.EVENT_GENIX_WINDOWS_TELEGRAM_WEBHOOK_CHAT_ID;
    if ((!parkRozvagPilot && env.NODE_ENV !== 'test') || !stagingAudio || chatId === undefined) return null;
    if (!/^-[1-9]\d{0,15}$/.test(chatId) || !Number.isSafeInteger(Number(chatId))) {
        throw new Error('The Windows Telegram webhook pilot requires an exact group chat ID.');
    }

    const pilotToken = parkRozvagPilot ? env.TELEGRAM_BOT_TOKEN : undefined;
    if (parkRozvagPilot && !/^\d{6,}:[A-Za-z0-9_-]+$/.test(pilotToken || '')) return null;
    // This webhook belongs to the legacy bot. The default transport can prefer the Omni inbox bot.
    const request = pilotToken
        ? (method, payload) => telegramRequest(method, payload, { company: DEFAULT_BUSINESS_CONTEXT, ownedToken: pilotToken })
        : (method, payload) => telegramRequest(method, payload, { company: DEFAULT_BUSINESS_CONTEXT });


    const handle = createCrmLocationConsoleTelegram({
        pool,
        routing: stagingAudio.routing,
        readBindings: async () => {
            const binding = await stagingAudio.telegramBinding.read(location.locationId);
            if (binding?.chatId !== chatId || (parkRozvagPilot && binding.senderId !== parkRozvagPilot.senderId)) return [];
            return [{
                ...binding, id: location.locationId, name: location.locationName,
                ...(parkRozvagPilot && { operatorId: parkRozvagPilot.operatorId }),
            }];
        },
        playbackGrantRevision: stagingAudio.playbackGrantRevision,
        telegramRequest: async (method, payload) => {
            const response = await request(method, payload);
            if (response?.ok !== true) {
                const error = new Error(`Telegram console ${method} was rejected.`);
                if (Number.isInteger(response?.error_code)) error.statusCode = response.error_code;
                throw error;
            }
            return response.result;
        },
        generator: stagingAudio.announcementGenerator,
        importer: stagingAudio.announcementImporter,
        isLibraryManager,
        sendAudio: typeof sendTelegramAudio === 'function' ? async (fields, file) => {
            const response = await sendTelegramAudio(fields, file, { company: DEFAULT_BUSINESS_CONTEXT, ...(pilotToken ? { ownedToken: pilotToken } : {}) });
            if (response?.ok !== true) throw new Error('Telegram console sendAudio was rejected.');
            return response.result;
        } : undefined,
        botUsername,
        repeatCompleted: Boolean(parkRozvagPilot),
        clock,
    });
    let botCheck;

    return async update => {
        const query = update?.callback_query;
        const message = query ? query.message : update?.message;
        const sender = query ? query.from : message?.from;
        if (!Number.isSafeInteger(message?.chat?.id) || String(message.chat.id) !== chatId
            || !['group', 'supergroup'].includes(message.chat.type)
            || !Number.isSafeInteger(sender?.id) || sender.id <= 0 || sender.is_bot
            || (parkRozvagPilot && String(sender.id) !== parkRozvagPilot.senderId)
            || !(query ? isLocationConsoleCallback(query)
                : isLocationConsoleCommand(message, botUsername) || handle.wantsMessage?.(message))) return false;

        // Resolve identity through the same Telegram transport used by the existing webhook.
        botCheck ??= Promise.resolve().then(() => request('getMe'))
            .then(response => response?.ok === true && response.result?.is_bot === true
                && response.result.username?.toLowerCase() === botUsername.toLowerCase())
            .catch(() => false)
            .finally(() => { botCheck = undefined; });
        if (!await botCheck) return false;

        return handle(update);
    };
}

module.exports = { createLocationConsoleTelegramWebhook };
