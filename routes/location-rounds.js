'use strict';

const router = require('express').Router();
const { pool } = require('../db');
const { authenticateToken, canUseAction, requireAction } = require('../middleware/auth');
const { createWriteRateLimiter } = require('../middleware/rateLimit');
const { createLogger } = require('../utils/logger');
const { createTask } = require('../services/taskEngine');
const {
    activeTaskBusinessContext, ensureTaskBusinessScope, ensureWritableTaskBusinessScope
} = require('../services/taskBusinessScope');
const {
    closeRoundItem, createRoundRepair, followRepair, loadSettings, roundRepairPeople, roundView, scanLocation
} = require('../services/locationRounds');
const { findTester, isTestMode } = require('../services/locationRoundTestMode');
const { normalizeUserId } = require('../services/taskPolicy');
const rules = require('../services/locationRoundRules');
const { reportSettings, saveReport } = require('../services/repairReports');
const { explainRound, roundJournal } = require('../services/locationRoundJournal');

const log = createLogger('LocationRounds');
// Everyone in the park shares one address, so the budget covers a whole shift and still stops code guessing.
const scanLimiter = createWriteRateLimiter('location-round-scan', { windowMs: 300000, max: 120, methods: ['POST'] });

router.use(authenticateToken);

function publicOrigin(req) {
    const configured = process.env.PUBLIC_BASE_URL || process.env.CRM_PUBLIC_URL || process.env.APP_URL;
    return (configured || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
}

/** While the section is tested, only one person passes, and only with the right to manage settings. */
async function maySeeRounds(user, businessContext) {
    if (!isTestMode()) return true;
    if (!canUseAction(user, 'manage_settings')) return false;
    const tester = await findTester(pool, businessContext);
    return Boolean(tester) && tester.id === normalizeUserId(user);
}

/** Until scripts/provision-location-rounds-test.sql has run there is no chat, and whoever manages settings is told so. */
async function refusal(user, businessContext) {
    return canUseAction(user, 'manage_settings') && !await findTester(pool, businessContext)
        ? { error: 'Закритого чату для обходів ще немає. Розділ відкриється, коли чат створять.', code: 'ROUND_NOT_READY' }
        : { error: 'Обхід за QR ще в тестовому режимі.', code: 'ROUND_TEST_ONLY' };
}

function handle(scopeFor, work, { open = false } = {}) {
    return async (req, res) => {
        try {
            const scope = scopeFor(req, res);
            if (!scope) return;
            const context = { user: req.user, scope, businessContext: activeTaskBusinessContext(scope), ip: req.ip };
            if (!open && !await maySeeRounds(req.user, context.businessContext)) {
                return res.status(403).json({ success: false, ...await refusal(req.user, context.businessContext) });
            }
            res.json({ success: true, ...(await work(req, context)) });
        } catch (error) {
            const status = error.statusCode || 500;
            if (status >= 500) log.error('Location round request failed', error);
            res.status(status).json({
                success: false,
                error: status >= 500 ? 'Не вдалося виконати дію. Спробуй ще раз.' : error.message,
                code: error.code || 'ROUND_FAILED'
            });
        }
    };
}
const read = work => handle(ensureTaskBusinessScope, work);
const write = work => handle(ensureWritableTaskBusinessScope, work);
// Without the settings row nothing would be saved, so the change is refused instead of looking successful.
const manageWrite = work => write(async (req, context) => {
    await loadSettings(pool, context.businessContext);
    return work(req, context);
});
const savedSettings = async context => ({
    settings: { ...await rules.settingsView(pool, context), repairReports: await reportSettings(pool, context.businessContext) }
});

// Tells the page whether to show the link; it gives nothing else away.
router.get('/access', handle(ensureTaskBusinessScope, async (req, context) => ({
    allowed: canUseAction(req.user, 'manage_settings') && await maySeeRounds(req.user, context.businessContext)
}), { open: true }));

router.post('/scan', scanLimiter, write((req, context) => scanLocation(pool, {
    ...context, code: req.body?.code, geo: req.body?.geo, acceptUnknown: req.body?.acceptUnknown === true
})));

// People see the rounds of their own shifts; whoever runs the settings sees all of them.
const journal = (req, context) => roundJournal(pool, { ...context, canSeeAll: canUseAction(req.user, 'manage_settings') });
router.get('/journal', read(journal));

router.get('/tasks/:taskId', read(async (req, context) => ({
    round: await roundView(pool, { ...context, taskId: req.params.taskId })
})));

router.post('/tasks/:taskId/items/:itemId', scanLimiter, write((req, context) => closeRoundItem(pool, createTask, {
    ...context, taskId: req.params.taskId, itemId: req.params.itemId, action: req.body?.action, note: req.body?.note,
    geo: req.body?.geo, acceptUnknown: req.body?.acceptUnknown === true
})));

router.get('/tasks/:taskId/items/:itemId/people', read((req, context) => roundRepairPeople(pool, {
    ...context, taskId: req.params.taskId, itemId: req.params.itemId
})));

router.post('/tasks/:taskId/items/:itemId/repairs', scanLimiter, write((req, context) => createRoundRepair(pool, createTask, {
    ...context, taskId: req.params.taskId, itemId: req.params.itemId, body: req.body
})));

for (const action of ['remind', 'check']) {
    router.post(`/tasks/:taskId/repairs/:repairId/${action}`, scanLimiter, write(async (req, context) => ({
        round: await followRepair(pool, { ...context, taskId: req.params.taskId, repairId: req.params.repairId, action })
    })));
}

const manage = requireAction('manage_settings');

router.get('/tasks/:taskId/marks', manage, read((req, context) => rules.roundMarks(pool, { ...context, taskId: req.params.taskId })));

router.get('/settings', manage, read((req, context) => savedSettings(context)));

router.post('/rules', manage, manageWrite(async (req, context) => {
    await rules.saveRule(pool, { ...context, body: req.body });
    return savedSettings(context);
}));
router.put('/rules/:ruleId', manage, manageWrite(async (req, context) => {
    await rules.saveRule(pool, { ...context, ruleId: req.params.ruleId, body: req.body });
    return savedSettings(context);
}));
router.delete('/rules/:ruleId', manage, manageWrite(async (req, context) => {
    await rules.archiveRule(pool, { ...context, ruleId: req.params.ruleId });
    return savedSettings(context);
}));
router.put('/settings/people', manage, manageWrite(async (req, context) => {
    await rules.savePeople(pool, { ...context, body: req.body });
    return savedSettings(context);
}));
router.put('/settings/reminders', manage, manageWrite(async (req, context) => {
    await rules.saveReminders(pool, { ...context, body: req.body });
    return savedSettings(context);
}));
router.put('/settings/repair-channel', manage, manageWrite(async (req, context) => {
    await rules.saveRepairChannel(pool, { ...context, body: req.body });
    return savedSettings(context);
}));
router.post('/settings/repair-channel', manage, manageWrite(async (req, context) => {
    await rules.createRepairChannel(pool, context);
    return savedSettings(context);
}));
router.put('/settings/repair-reports/:kind', manage, manageWrite(async (req, context) => {
    await saveReport(pool, { ...context, kind: req.params.kind, body: req.body });
    return savedSettings(context);
}));
router.post('/zones', manage, manageWrite(async (req, context) => {
    await rules.saveZone(pool, { ...context, body: req.body });
    return savedSettings(context);
}));
router.put('/zones/:zoneId', manage, manageWrite(async (req, context) => {
    await rules.saveZone(pool, { ...context, zoneId: req.params.zoneId, body: req.body });
    return savedSettings(context);
}));
router.delete('/zones/:zoneId', manage, manageWrite(async (req, context) => {
    await rules.archiveZone(pool, { ...context, zoneId: req.params.zoneId });
    return savedSettings(context);
}));
router.put('/settings/presence', manage, manageWrite(async (req, context) => {
    await rules.savePresence(pool, { ...context, body: req.body });
    return savedSettings(context);
}));
router.post('/settings/network', manage, manageWrite(async (req, context) => {
    await rules.rememberNetwork(pool, context);
    return savedSettings(context);
}));
router.get('/qr', manage, read(async (req, context) => ({
    sheets: await rules.qrSheets(pool, {
        ...context, locationId: req.query.locationId || null, origin: publicOrigin(req)
    })
})));
router.post('/locations/:locationId/rotate', manage, manageWrite(async (req, context) => {
    await rules.rotateCode(pool, { ...context, locationId: req.params.locationId });
    return savedSettings(context);
}));
router.put('/journal/:taskId/explanation', manage, manageWrite(async (req, context) => {
    await explainRound(pool, { ...context, taskId: req.params.taskId, body: req.body });
    return journal(req, context);
}));

module.exports = router;
