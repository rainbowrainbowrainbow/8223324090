'use strict';

const origin = 'https://eventgenix.app/';
// Consoles configured before the domain move still call the Railway host.
// Remove it from acceptedHosts once every console uses the new address.
const legacyOrigin = 'https://8223324090-production.up.railway.app';
const locationId = 'parkrozvag-audio-pilot';
const primaryId = 'parkrozvag-console';
const reserveId = 'parkrozvag-reserve';
const fields = ['chatId', 'senderId', 'operatorId', 'stateKey', 'primaryTokenSha256', 'reserveTokenSha256'];
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);

function readParkRozvagPilot(env) {
    const value = env.EVENT_GENIX_PARKROZVAG_AUDIO_PILOT;
    if (env.NODE_ENV !== 'production' || value === undefined) return null;
    let config;
    try { config = JSON.parse(value); } catch { /* Treat malformed configuration as disabled. */ }
    if (!config || Object.keys(config).length !== fields.length || !fields.every(field => Object.hasOwn(config, field))
        || !matches(config.chatId, /^-[1-9]\d{0,15}$/) || !Number.isSafeInteger(Number(config.chatId))
        || !matches(config.senderId, /^[1-9]\d{0,15}$/) || !Number.isSafeInteger(Number(config.senderId))
        || !matches(config.operatorId, /^[1-9]\d{0,9}$/) || Number(config.operatorId) > 2147483647
        || !matches(config.stateKey, /^[A-Za-z0-9_-]{43}$/)
        || Buffer.from(config.stateKey, 'base64url').toString('base64url') !== config.stateKey
        || !matches(config.primaryTokenSha256, /^[a-f0-9]{64}$/) || !matches(config.reserveTokenSha256, /^[a-f0-9]{64}$/)
        || config.primaryTokenSha256 === config.reserveTokenSha256) {
        throw new Error('PARKROZVAG_PILOT_CONFIG_INVALID');
    }

    const { chatId, senderId, operatorId, stateKey, primaryTokenSha256, reserveTokenSha256 } = config;
    return {
        origin: new URL(origin),
        acceptedHosts: [new URL(origin).host, new URL(legacyOrigin).host],
        // Stored logins are encrypted under this scope. Changing it signs every console out.
        loginScopeOrigin: legacyOrigin,
        chatId, senderId, operatorId, stateKey,
        login: { deviceId: primaryId, locationId, locationName: 'ParkRozvag', operatorIds: new Set([operatorId]) },
        audio: JSON.stringify({ primaryId, reserveId, primaryTokenSha256, reserveTokenSha256 }),
    };
}

module.exports = { readParkRozvagPilot };
