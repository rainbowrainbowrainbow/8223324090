'use strict';

const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const CAPACITY = 256;

function createMemoryLoginState() {
    const records = { request: new Map(), code: new Map(), session: new Map(), permit: new Map() };
    function consume(kind, key, now) {
        const row = records[kind].get(key);
        records[kind].delete(key);
        return row?.expiresAt > now;
    }
    function save(kind, key, row, now) {
        const collection = records[kind];
        for (const [id, entry] of collection) {
            if (entry.expiresAt <= now) collection.delete(id);
        }
        if (collection.size >= CAPACITY) return false;
        collection.set(key, row);
        return true;
    }
    return {
        save, consume,
        get(kind, key, now) {
            const row = records[kind].get(key);
            if (row?.expiresAt > now) return row;
            records[kind].delete(key);
            return null;
        },
        approve(ticket, code, row, now) {
            if (!(records.request.get(ticket)?.expiresAt > now)) return 'expired';
            if (!save('code', code, row, now)) return 'busy';
            records.request.delete(ticket);
            return 'approved';
        },
    };
}

function createPgLoginState(pool, scope, encodedKey) {
    if (!pool || typeof encodedKey !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(encodedKey)) {
        throw new Error('Shared Windows login state requires a database and a 32-byte encryption key.');
    }
    const secret = Buffer.from(encodedKey, 'base64url');
    if (secret.length !== 32 || secret.toString('base64url') !== encodedKey) {
        throw new Error('Invalid Windows login state encryption key.');
    }
    const hash = key => createHash('sha256').update(key).digest('hex');
    const aad = (kind, id) => Buffer.from(JSON.stringify([scope, kind, id]));

    async function transaction(action) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const result = await action(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally { client.release(); }
    }

    async function reserveCapacity(client, kind, now) {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
            [JSON.stringify(['windows-login', scope, kind])]);
        await client.query(`DELETE FROM location_console_login_state
            WHERE scope=$1 AND kind=$2 AND expires_at <= $3`, [scope, kind, new Date(now)]);
        const { rows: [count] } = await client.query(`SELECT count(*)::int AS total
            FROM location_console_login_state WHERE scope=$1 AND kind=$2`, [scope, kind]);
        return count.total < CAPACITY;
    }
    async function insert(client, kind, key, row) {
        const id = hash(key);
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', secret, iv);
        cipher.setAAD(aad(kind, id));
        const payload = Buffer.concat([cipher.update(JSON.stringify(row)), cipher.final()]);
        await client.query(`INSERT INTO location_console_login_state
            (scope, kind, key_hash, expires_at, encrypted_record) VALUES ($1,$2,$3,$4,$5)`,
        [scope, kind, id, new Date(row.expiresAt), Buffer.concat([iv, cipher.getAuthTag(), payload])]);
    }
    async function consume(client, kind, key, now) {
        const result = await client.query(`DELETE FROM location_console_login_state
            WHERE scope=$1 AND kind=$2 AND key_hash=$3 AND expires_at > $4`,
        [scope, kind, hash(key), new Date(now)]);
        return result.rowCount === 1;
    }
    return {
        save(kind, key, row, now) {
            return transaction(async client => {
                if (!await reserveCapacity(client, kind, now)) return false;
                await insert(client, kind, key, row);
                return true;
            });
        },
        consume(kind, key, now) { return consume(pool, kind, key, now); },
        approve(ticket, code, row, now) {
            return transaction(async client => {
                if (!await reserveCapacity(client, 'code', now)) return 'busy';
                if (!await consume(client, 'request', ticket, now)) return 'expired';
                await insert(client, 'code', code, row);
                return 'approved';
            });
        },
        async get(kind, key, now) {
            const id = hash(key);
            const { rows: [row] } = await pool.query(`SELECT encrypted_record FROM location_console_login_state
                WHERE scope=$1 AND kind=$2 AND key_hash=$3 AND expires_at > $4`,
            [scope, kind, id, new Date(now)]);
            if (!row) return null;
            const payload = row.encrypted_record;
            const decipher = createDecipheriv('aes-256-gcm', secret, payload.subarray(0, 12));
            decipher.setAAD(aad(kind, id));
            decipher.setAuthTag(payload.subarray(12, 28));
            return JSON.parse(Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8'));
        },
    };
}

module.exports = { createMemoryLoginState, createPgLoginState };
