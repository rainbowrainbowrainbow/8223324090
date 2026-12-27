'use strict';

// Mounted inside routes/chat.js, after its sign-in, page and module checks.
const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { createTask } = require('../services/taskEngine');
const { canUseTaskRouteCapability } = require('../services/taskPolicy');
const { canReadParkChatChannel } = require('../services/parkChatAccess');
const { channelRepairs, createMessageRepair, positiveInt, readableMessage, repairDraft } = require('../services/chatRepairs');

const log = createLogger('ChatRepairsAPI');

function handle(work) {
    return async (req, res) => {
        try {
            const result = await work(req, res);
            if (result) res.json({ success: true, ...result });
        } catch (error) {
            const status = error.statusCode || 500;
            if (status >= 500) log.error('Chat repair request failed', error);
            res.status(status).json({
                success: false, code: error.code, error: status >= 500 ? 'Не вдалося виконати дію. Спробуй ще раз.' : error.message
            });
        }
    };
}

function refuse(res, status, error) {
    res.status(status).json({ success: false, error });
    return null;
}

// A message that is gone and a message from someone else's chat answer the same way.
async function requestedMessage(req, res) {
    return await readableMessage(pool, req.user, req.params.id) || refuse(res, 404, 'Повідомлення вже немає або чат недоступний.');
}

function mayCreate(req, res) {
    return canUseTaskRouteCapability(req.user, 'create') || refuse(res, 403, 'Немає права створювати задачі.');
}

router.get('/channels/:id/repairs', handle(async (req, res) => {
    const channelId = positiveInt(req.params.id);
    if (!channelId || !await canReadParkChatChannel(pool, req.user, channelId)) return refuse(res, 404, 'Чат недоступний.');
    return channelRepairs(pool, { channelId, messageIds: req.query.messageIds, user: req.user });
}));
router.get('/messages/:id/repair', handle(async (req, res) => {
    if (!mayCreate(req, res)) return null;
    const message = await requestedMessage(req, res);
    return message && repairDraft(pool, { message, user: req.user });
}));
router.post('/messages/:id/repair', handle(async (req, res) => {
    if (!mayCreate(req, res)) return null;
    const message = await requestedMessage(req, res);
    return message && createMessageRepair(pool, createTask, { message, user: req.user, body: req.body });
}));

module.exports = router;
