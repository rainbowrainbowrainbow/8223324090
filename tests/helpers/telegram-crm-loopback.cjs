'use strict';

const net = require('node:net');

if (process.env.NODE_ENV !== 'test' || process.env.TELEGRAM_WORK !== 'on'
    || !['127.0.0.1', 'localhost', '::1'].includes(process.env.PGHOST)) {
    throw new Error('Telegram CRM fixture requires the disposable loopback runner');
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connectLoopback(...args) {
    const connection = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = typeof connection === 'object' ? connection?.host : args[1];
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)
        || (typeof connection === 'object' && connection.path)) {
        throw new Error('Non-loopback connection refused by Telegram CRM fixture');
    }
    return connect.apply(this, args);
};

if (process.send) {
    const { telegramQueueEpoch } = require('../../services/telegramWork');
    process.send({ telegramFixtureEpoch: telegramQueueEpoch() });
}
