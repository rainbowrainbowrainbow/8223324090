'use strict';

const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const bcrypt = require('bcryptjs');
const { isValidInitialPassword, uniquePasswordCandidates } = require('./credentialInput');

const deriveKey = promisify(scrypt);
const PREFIX = 'scrypt-v1$';
const KEY_LENGTH = 32;
const OPTIONS = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

function derivePasswordKey(password, salt) {
    // Keep every code unit from the JSON string, even an unpaired surrogate.
    return deriveKey(Buffer.from(password, 'utf16le'), salt, KEY_LENGTH, OPTIONS);
}

async function hashAccountPassword(password) {
    if (!isValidInitialPassword(password)) throw new TypeError('A non-empty password is required');
    const salt = randomBytes(16);
    const key = await derivePasswordKey(password, salt);
    return PREFIX + salt.toString('hex') + '$' + key.toString('hex');
}

async function verifyAccountPassword(password, hash, { legacyCandidates, compareLegacy = bcrypt.compare } = {}) {
    if (!isValidInitialPassword(password) || typeof hash !== 'string') return false;
    if (hash.startsWith(PREFIX)) {
        const match = /^([a-f0-9]{32})\$([a-f0-9]{64})$/.exec(hash.slice(PREFIX.length));
        if (!match) return false;
        const key = await derivePasswordKey(password, Buffer.from(match[1], 'hex'));
        return timingSafeEqual(key, Buffer.from(match[2], 'hex'));
    }
    for (const candidate of legacyCandidates ?? uniquePasswordCandidates(password)) {
        if (await compareLegacy(candidate, hash)) return true;
    }
    return false;
}

module.exports = { hashAccountPassword, verifyAccountPassword };
