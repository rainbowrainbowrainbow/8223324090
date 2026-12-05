'use strict';

const { constants, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } = require('node:crypto');
const { createMemoryLoginState } = require('./locationConsoleLoginState');

const LIFETIME_SECONDS = 15 * 60;
const base64UrlJson = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const digest = compact => createHash('sha256').update(compact).digest('base64url');

function createLocalOfflinePermitPilot({ issuer, now, isCrmSessionActive, signingKeyPem, loginState = createMemoryLoginState() }) {
    let origin;
    try { origin = new URL(issuer); } catch { throw new Error('Invalid offline permit pilot issuer'); }
    if (origin.protocol !== 'https:' || signingKeyPem === undefined && !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)
        || origin.href !== origin.origin + '/' || origin.username || origin.password)
        throw new Error('Invalid offline permit pilot issuer');

    let privateKey;
    if (signingKeyPem === undefined) {
        ({ privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }));
    } else {
        try { privateKey = createPrivateKey(signingKeyPem); }
        catch { throw new Error('Invalid offline permit signing key'); }
        if (privateKey.asymmetricKeyType !== 'rsa' || privateKey.asymmetricKeyDetails?.modulusLength < 2048)
            throw new Error('Invalid offline permit signing key');
    }
    const publicKey = createPublicKey(privateKey);
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
    const fingerprint = createHash('sha256').update(publicKeyPem).digest('hex').slice(0, 32);
    const keyId = fingerprint.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    const header = base64UrlJson({ typ: 'event-genix-offline+jwt', alg: 'PS256', kid: keyId });

    return {
        async issue({ user, deviceId, locationId }) {
            const time = now();
            const iat = Math.floor(time / 1000);
            const exp = iat + LIFETIME_SECONDS;
            const claims = {
                iss: origin.href, aud: 'event-genix-location-console', scope: 'local-audio',
                sub: String(user.id), device_id: deviceId, location_id: locationId, jti: randomUUID(),
                iat, nbf: iat, exp,
            };
            const input = header + '.' + base64UrlJson(claims);
            const signature = sign('sha256', Buffer.from(input), {
                key: privateKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
            });
            const permit = input + '.' + signature.toString('base64url');
            const expiresAt = exp * 1000;
            if (!await loginState.save('permit', digest(permit), {
                keyId, operator: user.id, session: user.sessionTokenId, expiresAt,
            }, time)) return null;
            return { permit, keyId, publicKeyPem, expiresAt: new Date(expiresAt).toISOString() };
        },
        async status(permit) {
            const key = digest(permit);
            const record = await loginState.get('permit', key, now());
            if (!record || record.keyId !== keyId) return 'inactive';
            if (!await isCrmSessionActive(record.operator, record.session)) {
                await loginState.consume('permit', key, now());
                return 'inactive';
            }
            return await loginState.get('permit', key, now()) ? 'active' : 'inactive';
        },
    };
}

module.exports = { createLocalOfflinePermitPilot };
