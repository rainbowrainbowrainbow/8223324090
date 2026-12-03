'use strict';

const fs = require('node:fs/promises');

function normalizeBinding(input) {
    if (!input || typeof input.enabled !== 'boolean'
        || typeof input.senderId !== 'string' || !/^[1-9]\d{0,15}$/.test(input.senderId)
        || typeof input.chatId !== 'string' || !/^-?[1-9]\d{0,15}$/.test(input.chatId)
        || !Number.isSafeInteger(Number(input.senderId)) || !Number.isSafeInteger(Number(input.chatId))) return null;
    return { enabled: input.enabled, senderId: input.senderId, chatId: input.chatId };
}

async function createFixtureTelegramBinding(fileName, initial) {
    let saved;
    try {
        const data = JSON.parse(await fs.readFile(fileName, 'utf8'));
        const binding = normalizeBinding(data);
        if (!binding || !Number.isSafeInteger(data.revision) || data.revision < 1)
            throw new Error('Invalid Telegram binding fixture.');
        saved = { ...binding, revision: data.revision };
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        const binding = normalizeBinding({ ...initial, enabled: true });
        if (!binding) throw new Error('Invalid initial Telegram binding fixture.');
        saved = { ...binding, revision: 1 };
    }
    let sequence = Promise.resolve();

    return {
        read() { return { ...saved }; },
        async replace(input) {
            const binding = normalizeBinding(input);
            if (!binding || !Number.isSafeInteger(input.revision)) return { status: 'invalid' };
            const work = sequence.then(async () => {
                if (input.revision !== saved.revision) return { status: 'conflict' };
                const next = { ...binding, revision: saved.revision + 1 };
                const temp = fileName + '.tmp';
                const file = await fs.open(temp, 'w');
                try {
                    await file.writeFile(JSON.stringify(next));
                    await file.sync();
                } finally {
                    await file.close();
                }
                await fs.rename(temp, fileName);
                saved = next;
                return { status: 'saved', binding: { ...next } };
            });
            sequence = work.catch(() => {});
            return work;
        },
    };
}

module.exports = { createFixtureTelegramBinding };
