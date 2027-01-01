'use strict';

/**
 * /api/dashboard/pages: the pages a person has put together. Mounted inside routes/dashboard.js after sign-in.
 * Only names and places of cards travel here. The numbers come from their own addresses, each with its own right.
 */
const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { requireBusinessScope, resolveBusinessScope } = require('../services/businessContext');
const { dashboardWidgetCatalog } = require('../services/dashboardWidgetCatalog');
const pagesStore = require('../services/dashboardPages');
const { LIMITS, normalizePages } = require('../js/dashboard-pages-model');

const log = createLogger('DashboardPages');

/** The set belongs to the business that is open now; «Усі бізнеси» shows the set of the main one. */
function readOwner(req, res, next) {
    const scope = resolveBusinessScope(req);
    if (!requireBusinessScope(req, res, scope)) return;
    req.pagesOwner = { userId: Number(req.user.id), business: scope.activeContext };
    res.set('Cache-Control', 'no-store');
    next();
}

const handle = action => async (req, res) => {
    try {
        await action(req, res);
    } catch (error) {
        log.error('Dashboard pages failed', { code: error?.code, message: error?.message });
        res.status(503).json({ success: false, code: 'dashboard_pages_unavailable', error: 'Набір сторінок тимчасово недоступний.' });
    }
};

router.use(readOwner);

router.get('/', handle(async (req, res) => {
    const [saved, view] = await Promise.all([pagesStore.loadCurrent(pool, req.pagesOwner), pagesStore.loadView(pool, req.pagesOwner.userId)]);
    const { business } = req.pagesOwner;
    const template = pagesStore.startingPages(req.user, business);
    const current = saved?.pages.length ? saved : null;
    const widgetCatalog = dashboardWidgetCatalog(req.user);
    res.json({
        success: true,
        view,
        businessContext: business,
        source: current ? 'saved' : 'template',
        revision: saved?.revision || 0,
        savedAt: current?.savedAt || null,
        device: current?.device || null,
        pages: current?.pages || template,
        template,
        cards: widgetCatalog.registry.filter(entry => !entry.retired)
            // `available`: the person has the right; `kept`: the open business has such data at all.
            .map(({ type, title }) => ({ type, title, available: pagesStore.mayOpenCard(req.user, type), kept: pagesStore.isKeptIn(req.user, business, type) })),
        limits: LIMITS
    });
}));

router.put('/', handle(async (req, res) => {
    const { baseRevision, device } = req.body || {};
    const { pages, problems } = normalizePages(req.body?.pages, { isKnownCard: pagesStore.isKnownCard });
    if (problems.length || !Number.isInteger(baseRevision) || baseRevision < 0 || baseRevision > 2 ** 31 - 2) {
        return res.status(400).json({ success: false, code: 'dashboard_pages_invalid', problems, error: 'Набір сторінок не збережено: у ньому є помилка. Оновіть сторінку.' });
    }
    const { saved, current } = await pagesStore.savePages(pool, req.pagesOwner, {
        baseRevision, pages, device: pagesStore.DEVICES.includes(device) ? device : null
    });
    if (saved) return res.json({ success: true, revision: current.revision, savedAt: current.savedAt, device: current.device, pages: current.pages });
    return res.status(409).json({
        success: false, conflict: true, code: 'dashboard_pages_conflict',
        // Null: the set the device has started from is gone, for example the account was restored.
        current,
        error: 'Набір змінили на іншому пристрої. Ваш варіант збережено окремо.'
    });
}));

router.get('/versions', handle(async (req, res) => {
    res.json({ success: true, versions: await pagesStore.loadVersions(pool, req.pagesOwner) });
}));

router.put('/view', handle(async (req, res) => {
    const view = req.body?.view;
    if (!pagesStore.VIEWS.includes(view)) return res.status(400).json({ success: false, error: 'Невідомий вигляд дашборда.' });
    await pagesStore.saveView(pool, req.pagesOwner.userId, view);
    return res.json({ success: true, view });
}));

module.exports = router;
