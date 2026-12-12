'use strict';

const { createTelegramCrmIdentity } = require('./telegramCrmIdentity');
const { createRoutedLocationConsoleTelegram, createLocationConsoleTelegramUpdateHandler,
    createAnnouncementStatusWatcher } = require('./locationConsoleTelegram');
const { createLocationConsoleTelegramLibrary } = require('./locationConsoleTelegramLibrary');

class CrmAccessUnavailable extends Error {}
const accessUnavailableMessage = 'CRM тимчасово не підтверджує права. Відкрийте /pult після відновлення зв’язку.';

function createCrmLocationConsoleTelegram({ pool, routing, readBindings, playbackGrantRevision, telegramRequest, botUsername,
    repeatCompleted, clock, generator, importer, isLibraryManager, sendAudio }) {
    if (typeof readBindings !== 'function' || typeof playbackGrantRevision !== 'function')
        throw new TypeError('Location bindings and playback permissions are required.');
    const identity = createTelegramCrmIdentity({ pool });

    async function accessibleLocations(actor, locationId) {
        const bindings = await readBindings();
        const candidates = bindings.filter(binding => binding.enabled === true
            && binding.senderId === actor.senderId && binding.chatId === actor.chatId
            && (locationId === undefined || binding.id === locationId)
            && typeof binding.id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(binding.id)
            && typeof binding.name === 'string' && binding.name.trim()
            && Number.isSafeInteger(binding.revision) && binding.revision > 0);
        if (!candidates.length) return [];

        let account;
        try {
            const policy = await identity.configuration(pool);
            if (policy.mode !== 'write') return [];
            account = await identity.resolve(actor.senderId, pool);
        } catch (error) {
            if (error.statusCode === 403 || ['TELEGRAM_CRM_DISABLED', 'TELEGRAM_ID_INVALID'].includes(error.code)) return [];
            throw new CrmAccessUnavailable(undefined, { cause: error });
        }

        const result = [];
        for (const location of candidates) {
            if (bindings.filter(binding => binding.id === location.id).length !== 1) continue;
            const operatorId = String(account.user.id);
            if (location.operatorId !== undefined && location.operatorId !== operatorId) continue;
            let grantRevision;
            try {
                grantRevision = await playbackGrantRevision(account.user, location.id);
            } catch (error) {
                throw new CrmAccessUnavailable(undefined, { cause: error });
            }
            if (!Number.isSafeInteger(grantRevision) || grantRevision <= 0) continue;
            result.push({
                id: location.id, name: location.name, operatorId, canPlay: true,
                // Generating and clearing library slots: admin and director (creator passes).
                canManageLibrary: typeof isLibraryManager === 'function' && isLibraryManager(account.user) === true,
                actorName: typeof account.user.username === 'string' ? account.user.username : null,
                revision: location.revision + ':' + account.binding.version + ':' + grantRevision,
            });
        }
        return result;
    }

    const panel = createRoutedLocationConsoleTelegram({
        routing, repeatCompleted, clock,
        lookupBinding: (actor, locationId) => lookupBinding(actor, locationId),
    });
    const lookupBinding = async (actor, locationId) => (await accessibleLocations(actor, locationId))[0] ?? null;
    const statusWatcher = createAnnouncementStatusWatcher({ telegramRequest, clock });
    const library = generator ? createLocationConsoleTelegramLibrary({
        lookupBinding, generator, importer, telegramRequest, sendAudio, statusWatcher, clock,
    }) : null;
    const handleUpdate = createLocationConsoleTelegramUpdateHandler({
        panel, listLocations: actor => accessibleLocations(actor), telegramRequest, botUsername, clock, library, statusWatcher,
    });
    const handle = async update => {
        try {
            return await handleUpdate(update);
        } catch (error) {
            if (!(error instanceof CrmAccessUnavailable)) throw error;
            if (update.callback_query) {
                await telegramRequest('answerCallbackQuery', {
                    callback_query_id: update.callback_query.id, text: accessUnavailableMessage,
                });
            } else {
                await telegramRequest('sendMessage', { chat_id: update.message.chat.id, text: accessUnavailableMessage });
            }
            return true;
        }
    };
    // The webhook lets plain messages through only when the bot waits for announcement text.
    handle.wantsMessage = message => Boolean(library?.wantsMessage(message));
    handle.library = library;
    handle.statusWatcher = statusWatcher;
    return handle;
}

module.exports = { createCrmLocationConsoleTelegram };
