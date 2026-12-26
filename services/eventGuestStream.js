'use strict';

/**
 * Live connections of event guests (server-sent events).
 *
 * Every connection carries its own expiry timer, so access ends on time even without a new
 * request or a working database. Revoking and archiving close it at once, and a sweep
 * catches a change made any other way.
 */

const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { loadLiveInvites, mapGuestMessage } = require('./eventGuestChat');

const log = createLogger('EventGuestStream');
const SWEEP_MS = 10_000;
const MAX_TIMER_MS = 2_147_483_647;
const MAX_STREAMS_PER_INVITE = 3;
const MAX_BUFFERED_BYTES = 256 * 1024;

const connections = new Set();
let sweepTimer = null;

function send(connection, chunk) {
    if (connection.closed) return;
    try {
        if (connection.res.writableLength > MAX_BUFFERED_BYTES) return close(connection);
        connection.res.write(chunk);
    } catch {
        close(connection);
    }
}

function write(connection, event, data) {
    send(connection, `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function close(connection, reason = null) {
    if (connection.closed) return;
    if (reason) write(connection, 'end', { reason });
    connection.closed = true;
    clearTimeout(connection.expiry);
    connections.delete(connection);
    if (!connections.size && sweepTimer) {
        clearInterval(sweepTimer);
        sweepTimer = null;
    }
    try { connection.res.end(); } catch { /* the socket is already gone */ }
    // A client that stops reading must not keep an ended connection open. A finished response
    // is left alone: its socket may already carry the next request.
    const { res } = connection;
    setTimeout(() => { if (!res.writableFinished) res.destroy?.(); }, 2000).unref?.();
}

function armExpiry(connection) {
    const left = connection.expiresAt - Date.now();
    if (left <= 0) return close(connection, 'ended');
    connection.expiry = setTimeout(() => armExpiry(connection), Math.min(left, MAX_TIMER_MS));
    connection.expiry.unref?.();
}

async function recheck(filter = () => true) {
    const checked = [...connections].filter(filter);
    if (!checked.length) return;
    try {
        const live = await loadLiveInvites(pool, [...new Set(checked.map(item => item.inviteId))]);
        for (const connection of checked) {
            if (!live.has(connection.inviteId)) close(connection, 'ended');
        }
    } catch (err) {
        log.warn('Guest stream check failed', { code: err?.code });
    }
}

// The comment line also keeps proxies from dropping a quiet connection.
function sweep() {
    for (const connection of [...connections]) send(connection, ': keep-alive\n\n');
    return recheck();
}

async function openStream(res, { inviteId, channelId, expiresAt }) {
    const own = [...connections].filter(item => item.inviteId === inviteId);
    while (own.length >= MAX_STREAMS_PER_INVITE) close(own.shift(), 'replaced');
    const connection = { res, inviteId, channelId, expiresAt: new Date(expiresAt).getTime(), closed: false, expiry: null };
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
    });
    connections.add(connection);
    res.on('close', () => close(connection));
    res.on('error', () => close(connection));
    write(connection, 'ready', {});
    armExpiry(connection);
    if (!sweepTimer && connections.size) {
        sweepTimer = setInterval(sweep, SWEEP_MS);
        sweepTimer.unref?.();
    }
    // Access may have ended between the caller's check and the registration above.
    await recheck(item => item === connection);
}

// Rows are read again before each delivery: a guest who lost access gets nothing more.
async function publishMessage(row) {
    const targets = [...connections].filter(item => item.channelId === Number(row.channel_id));
    if (!targets.length) return;
    try {
        const live = await loadLiveInvites(pool, [...new Set(targets.map(item => item.inviteId))]);
        for (const connection of targets) {
            const invite = live.get(connection.inviteId);
            if (!invite) close(connection, 'ended');
            else if (invite.confirmedAt && invite.confirmedAt <= row.created_at) {
                write(connection, 'message', mapGuestMessage(row, connection.inviteId));
            }
        }
    } catch (err) {
        log.warn('Guest message delivery failed', { code: err?.code });
    }
}

function notifyConfirmed(inviteId) {
    for (const connection of connections) {
        if (connection.inviteId === Number(inviteId)) write(connection, 'confirmed', {});
    }
}

function closeInvite(inviteId) {
    for (const connection of [...connections]) {
        if (connection.inviteId === Number(inviteId)) close(connection, 'ended');
    }
}

function recheckChannel(channelId) {
    return recheck(item => item.channelId === Number(channelId));
}

module.exports = { openStream, publishMessage, notifyConfirmed, closeInvite, recheckChannel };
