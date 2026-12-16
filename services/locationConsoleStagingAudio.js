'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const { createLocationConsoleAudioDeviceRouter } = require('./locationConsoleAudioDeviceRouter');
const { createLocationConsoleAudioRouting, createPgAudioRouteStore } = require('./locationConsoleAudioRouting');
const { createLocationConsolePermissions } = require('./locationConsolePermissions');
const { createLocationConsoleDiagnosticIngest, createLocationConsoleDiagnosticLookup } = require('./locationConsoleDiagnostics');
const { createPgAnnouncementLibrary } = require('./locationConsoleAnnouncementLibrary');
const {
    createAnnouncementGenerator, createGeminiSynthesizer, createPgGeneratedSoundStore, readSlotCapacity,
} = require('./locationConsoleAnnouncementGenerator');
const { createLocationConsoleTelegramBinding } = require('./locationConsoleTelegramBinding');
const { createPgAnnouncementImportStore, createAnnouncementImportService } = require('./locationConsoleAnnouncementImport');

function createLocationConsoleStagingAudio(pool, login, config, { telegramWebhookChatId } = {}) {
    let parsed;
    try { parsed = JSON.parse(config); } catch { /* Invalid settings are reported below. */ }
    const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
    const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
    if (!id(login.locationId) || !id(parsed?.primaryId) || parsed.primaryId !== login.deviceId
        || !id(parsed.reserveId) || parsed.reserveId === parsed.primaryId
        || !hash(parsed.primaryTokenSha256) || !hash(parsed.reserveTokenSha256)
        || parsed.primaryTokenSha256 === parsed.reserveTokenSha256) {
        throw new Error('Invalid staging audio device configuration.');
    }

    const { primaryId, reserveId } = parsed;
    const devices = [[primaryId, parsed.primaryTokenSha256], [reserveId, parsed.reserveTokenSha256]]
        .map(([deviceId, digest]) => ({ deviceId, digest: Buffer.from(digest, 'hex') }));
    const scopeId = login.locationId;
    const routing = createLocationConsoleAudioRouting(createPgAudioRouteStore(pool));
    const permissions = createLocationConsolePermissions({ pool });
    const announcementLibrary = createPgAnnouncementLibrary(pool);
    const announcementGenerator = createAnnouncementGenerator({
        library: announcementLibrary, routing, synthesizer: createGeminiSynthesizer(),
        sounds: createPgGeneratedSoundStore(pool), slotCapacity: readSlotCapacity(),
    });
    const importStore = createPgAnnouncementImportStore(pool, { library: announcementLibrary });
    const announcementImporter = createAnnouncementImportService({ store: importStore, routing, library: announcementLibrary });
    let initialized;
    function initialize() {
        initialized ??= routing.initialize(scopeId, { primaryId, reserveId, ownerId: primaryId }).catch(error => {
            initialized = undefined;
            throw error;
        });
        return initialized;
    }

    async function authenticateDevice(req, res, next) {
        const match = /^Bearer (egaudio_[A-Za-z0-9_-]{43})$/.exec(req.get('authorization') || '');
        if (!match) return res.sendStatus(401);
        const digest = createHash('sha256').update(match[1], 'ascii').digest();
        const device = devices.find(entry => timingSafeEqual(entry.digest, digest));
        if (!device) return res.sendStatus(401);
        try {
            await initialize();
            req.locationAudioDevice = { scopeId, deviceId: device.deviceId };
            return next();
        } catch (error) { return next(error); }
    }

    return {
        routing, initialize, announcementLibrary, announcementGenerator, announcementImporter, resolvePermissions: permissions.resolvePermissions,
        hasAudioAccess: permissions.hasAudioAccess, canPlay: permissions.canPlay,
        playbackGrantRevision: permissions.playbackGrantRevision,
        managePermissions: permissions.managePermissions,
        telegramBinding: createLocationConsoleTelegramBinding(pool, { webhookChatId: telegramWebhookChatId }),
        lookupDiagnostics: createLocationConsoleDiagnosticLookup(pool),
        devices: createLocationConsoleAudioDeviceRouter({
            routing, authenticateDevice, library: announcementLibrary, importer: importStore, ingestDiagnostics: createLocationConsoleDiagnosticIngest(pool, { allowPrinterFaults: false }),
        }),
    };
}

module.exports = { createLocationConsoleStagingAudio };
