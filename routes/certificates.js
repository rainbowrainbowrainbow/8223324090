/**
 * routes/certificates.js — Certificate CRUD + status management
 * v8.4: Certificate registry with Telegram alerts
 */
const router = require('express').Router();
const { randomUUID } = require('crypto');
const { pool, generateCertCode } = require('../db');
const { requireRole, authenticateToken, userHasAnyRole } = require('../middleware/auth');
const { requireLegacyBusinessSurface } = require('../services/legacyBusinessSurface');
const { resolveCapability } = require('../services/accountAccessPolicy');
const { PAGE_PERMISSION_BY_KEY } = require('../config/permissionRegistry');
const {
    mapCertificateRow,
    calculateValidUntil,
    normalizeCertificateIdentity,
    validateCertificateInput,
    buildCertificateCheckUrl,
    getCertificateEffectiveStatus,
    CERTIFICATE_TYPE_CODES,
    ONE_TIME_TYPE_TEXT,
    SUBSCRIPTION_TYPE_TEXT,
    certificateTypeCodeFromLegacyText,
    getCurrentSeason,
    VALID_STATUSES,
    VALID_SEASONS
} = require('../services/certificates');
const { sendTelegramMessage, sendTelegramPhoto, getConfiguredChatId } = require('../services/telegram');
const { getTelegramRoute, getLegacyCertificateBatchChatId } = require('../services/telegramDirectory');
const { deliverTelegramAnnouncement } = require('../services/afishaAnnouncementTelegram');
const { formatCertificateNotification, formatBatchCertificateNotification } = require('../services/templates');
const { publish: publishEvent } = require('../services/eventBus');
const { insertHistory } = require('../services/historyLog');
const { redeemCertificateInTransaction, getCertificateRedemptionAvailability } = require('../services/certificateRedemption');
const { BUSINESS_CERTIFICATE_FILTER, prepareTrustedQaCertificate, registerTrustedQaCertificate } = require('../services/certificateQa');
const { createLogger } = require('../utils/logger');
const QRCode = require('qrcode');
const printOrders = require('../services/certificatePrintOrders');
const printerStations = require('../services/certificatePrinterStations');
const printerRegistry = require('../services/certificatePrinterRegistry');

const log = createLogger('Certificates');
const BATCH_CERTIFICATE_TYPE_TEXT = ONE_TIME_TYPE_TEXT;
const DUPLICATE_RECIPIENT_CODE = 'CERTIFICATE_RECIPIENT_NOT_UNIQUE';
const CERTIFICATE_ISSUER_ROLES = ['admin', 'user', 'animator'];

function canManageCertificateRegistry(user) {
    return userHasAnyRole(user, PAGE_PERMISSION_BY_KEY['/certificates/new'].defaultRoles);
}

function requireCertificateCheckAccess(req, res, next) {
    const access = resolveCapability(req.user, '/certificates/check', { type: 'page' });
    if (!access.allowed) return res.status(403).json({ error: 'Insufficient permissions' });
    next();
}

async function assertUniqueCertificateIdentity(db, displayValue, excludeId = null) {
    const normalized = normalizeCertificateIdentity(displayValue);
    if (!normalized) return;

    const params = [normalized];
    let where = 'LOWER(TRIM(display_value)) = LOWER($1)';
    if (excludeId) {
        params.push(excludeId);
        where += ` AND id <> $${params.length}`;
    }

    const duplicate = await db.query(
        `SELECT id FROM certificates WHERE ${where} LIMIT 1`,
        params
    );
    if (duplicate.rows.length > 0) {
        const error = new Error('Такий отримувач сертифіката вже існує');
        error.statusCode = 409;
        error.code = DUPLICATE_RECIPIENT_CODE;
        throw error;
    }
}

// GET /api/certificates — List with filters
// v39.8: Security — require authentication
router.use(authenticateToken);
router.use((req, res, next) => {
    const path = String(req.path || '/').toLowerCase().replace(/\/$/, '') || '/';
    const page = req.method === 'POST' && path === '/' ? '/certificates/new'
        : ((req.method === 'POST' && path === '/batch') || /^\/batch-print(?:\/[^/]+(?:\/reprint)?|\/stations\/[^/]+\/disable)?$/.test(path)) ? '/certificates/batch'
            : path.startsWith('/code/') || /^\/\d+\/redeem$/.test(path) ? '/certificates/check' : '/certificates';
    if (!resolveCapability(req.user, page, { type: 'page' }).allowed
        || (page === '/certificates' && !['GET', 'HEAD'].includes(req.method) && !canManageCertificateRegistry(req.user))) {
        return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
});
router.use(requireLegacyBusinessSurface('certificates'));
// v40: Validate :id param is numeric
router.param('id', (req, res, next, val) => { if (val && !/^\d+$/.test(val)) return res.status(400).json({ error: 'Invalid ID format' }); next(); });
router.get('/', async (req, res) => {
    try {
        const { status, search, limit, offset } = req.query;
        const conditions = [BUSINESS_CERTIFICATE_FILTER];
        const params = [];
        let idx = 1;

        if (status) {
            conditions.push(`status = $${idx++}`);
            params.push(status);
        }
        if (search) {
            conditions.push(`(display_value ILIKE $${idx} OR cert_code ILIKE $${idx} OR type_text ILIKE $${idx} OR issued_by_name ILIKE $${idx})`);
            params.push(`%${search}%`);
            idx++;
        }

        const where = `WHERE ${conditions.join(' AND ')}`;
        const lim = Math.min(parseInt(limit) || 100, 500);
        const off = parseInt(offset) || 0;

        const countResult = await pool.query(`SELECT COUNT(*) FROM certificates ${where}`, params);
        const total = parseInt(countResult.rows[0].count);
        const statusResult = await pool.query(
            `SELECT status, COUNT(*)::int AS count FROM certificates ${where} GROUP BY status`,
            params
        );
        const sourceResult = await pool.query(
            `SELECT issue_source, COUNT(*)::int AS count FROM certificates ${where} GROUP BY issue_source`,
            params
        );
        const statusCounts = Object.fromEntries(statusResult.rows.map(row => [row.status || 'active', Number(row.count) || 0]));
        const sourceCounts = Object.fromEntries(sourceResult.rows.map(row => [row.issue_source || 'single', Number(row.count) || 0]));

        const result = await pool.query(
            `SELECT * FROM certificates ${where} ORDER BY created_at DESC LIMIT $${idx++} OFFSET $${idx++}`,
            [...params, lim, off]
        );

        res.json({
            items: result.rows.map(mapCertificateRow),
            total,
            stats: {
                total,
                active: statusCounts.active || 0,
                used: statusCounts.used || 0,
                expired: statusCounts.expired || 0,
                revoked: statusCounts.revoked || 0,
                blocked: statusCounts.blocked || 0,
                stopped: (statusCounts.revoked || 0) + (statusCounts.blocked || 0),
                byStatus: statusCounts,
                bySource: sourceCounts
            }
        });
    } catch (err) {
        log.error('List error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/certificates/qr/:code — Generate QR code for certificate deep link
router.get('/qr/:code', async (req, res) => {
    try {
        const certCode = req.params.code.trim().toUpperCase();
        const result = await pool.query('SELECT * FROM certificates WHERE cert_code = $1', [certCode]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Certificate not found' });
        }

        const configuredBaseUrl = process.env.PUBLIC_BASE_URL || process.env.CRM_PUBLIC_URL || process.env.APP_URL;
        const isHttps = req.get('x-forwarded-proto') === 'https' || req.protocol === 'https';
        const publicBaseUrl = configuredBaseUrl
            || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '')
            || `${isHttps ? 'https' : 'http'}://${req.get('host')}`;
        const verificationUrl = buildCertificateCheckUrl(publicBaseUrl, certCode);
        const dataUrl = await QRCode.toDataURL(verificationUrl, {
            width: 200,
            margin: 1,
            color: { dark: '#0D47A1', light: '#FFFFFF' }
        });

        res.json({ dataUrl, deepLink: verificationUrl, verificationUrl, certCode });
    } catch (err) {
        log.error('QR generation error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/certificates/code/:code — Find by cert_code
router.get('/code/:code', requireCertificateCheckAccess, async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM certificates WHERE cert_code = $1', [req.params.code.trim().toUpperCase()]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Certificate not found' });
        }
        const cert = result.rows[0];
        const redemption = getCertificateRedemptionAvailability(req, cert);
        res.json({ ...mapCertificateRow(cert), effectiveStatus: redemption.effectiveStatus, canRedeem: redemption.canRedeem, redemptionReason: redemption.reason });
    } catch (err) {
        log.error('Get by code error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// v33.8.0: Validate certificate (must be before /:id to avoid route conflict)
router.get('/validate/', (req, res) => res.json({ valid: false, error: 'Код не вказано' }));
router.get('/validate/:code', async (req, res) => {
    try {
        const r = await pool.query(
            `SELECT id, cert_code, display_value, type_text, type_code, valid_until, status,
                    EXISTS (SELECT 1 FROM trusted_qa_run_entities qa WHERE qa.entity_type = 'certificate' AND qa.entity_id = certificates.id::text) AS is_qa_certificate
             FROM certificates WHERE cert_code = $1`,
            [req.params.code.toUpperCase()]
        );
        if (!r.rowCount) return res.json({ valid: false, error: 'Сертифікат не знайдено' });
        const c = r.rows[0];
        const eligibility = getCertificateRedemptionAvailability(req, c);
        const certificate = {
            id: c.id,
            cert_code: c.cert_code,
            display_value: c.display_value,
            type_text: c.type_text,
            valid_until: c.valid_until,
            status: c.status
        };
        res.json({
            // Keep `valid` as the legacy active-status flag. Booking UI must use
            // canRedeem, which shares the redemption eligibility policy.
            valid: eligibility.effectiveStatus === 'active',
            certificate,
            reason: eligibility.effectiveStatus === 'active' ? null : eligibility.effectiveStatus,
            canRedeem: eligibility.canRedeem && !c.is_qa_certificate,
            redemptionReason: c.is_qa_certificate ? 'qa_booking_unavailable' : eligibility.reason
        });
    } catch (err) {
        log.error('Certificate validate error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// GET /api/certificates/:id — Single certificate
router.get('/batch-print', requireRole(...CERTIFICATE_ISSUER_ROLES), async (req, res, next) => {
    try {
        const [locations, target] = await Promise.all([
            printerRegistry.listLocations(pool), printerRegistry.resolvePrintTarget(pool)
        ]);
        return res.set('Cache-Control', 'no-store').json({ enabled: Boolean(target), locations,
            defaultLocationId: target?.locationId ?? null, canManageStations: userHasAnyRole(req.user, ['admin']) });
    } catch (error) { return next(error); }
});

router.get('/batch-print/locations', requireRole(...CERTIFICATE_ISSUER_ROLES), async (_req, res, next) => {
    try {
        const [locations, target] = await Promise.all([
            printerRegistry.listLocations(pool), printerRegistry.resolvePrintTarget(pool)
        ]);
        return res.set('Cache-Control', 'no-store').json({ locations, defaultLocationId: target?.locationId ?? null });
    } catch (error) { return next(error); }
});

router.get('/batch-print/stations', requireRole('admin'), async (_req, res, next) => {
    try {
        const items = await printerRegistry.listStations(pool);
        return res.set('Cache-Control', 'no-store').json({ items });
    } catch (error) { return next(error); }
});

router.post('/batch-print/stations', requireRole('admin'), async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const result = await printerRegistry.registerStation(client, req.body, req.user.id);
        await client.query('COMMIT');
        if (result.error === 'invalid_station') return res.status(400).json({ error: 'Перевірте дані станції' });
        if (result.error === 'missing_origin') return res.status(409).json({ error: 'Налаштуйте HTTPS-адресу CRM для станцій' });
        if (result.error === 'legacy_pending') return res.status(409).json({ error: 'Завершіть поточні замовлення друку перед перепідключенням станції' });
        if (result.error) return res.status(409).json({ error: 'Станція або активна прив’язка локації вже існує' });
        return res.status(201).json(result);
    } catch (error) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        return next(error);
    } finally { client?.release(); }
});

router.post('/batch-print/stations/:deviceId/disable', requireRole('admin'), async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const result = await printerRegistry.disableStation(client, req.params.deviceId);
        await client.query('COMMIT');
        if (result === 'pending') return res.status(409).json({ error: 'У станції є незавершені замовлення' });
        return result === 'disabled' ? res.sendStatus(204) : res.sendStatus(404);
    } catch (error) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        return next(error);
    } finally { client?.release(); }
});

router.get('/batch-print/history', requireRole(...CERTIFICATE_ISSUER_ROLES), async (req, res, next) => {
    try {
        const [items, station] = await Promise.all([
            printOrders.listRecent(pool, req.user.id),
            printerRegistry.resolvePrintTarget(pool, req.query.locationId).then(target => printerStations.readStation(pool, target))
        ]);
        return res.set('Cache-Control', 'no-store').json({ items, station });
    } catch (error) { return next(error); }
});

router.post('/batch-print/:orderId/reprint', requireRole(...CERTIFICATE_ISSUER_ROLES), async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!printOrders.UUID.test(req.params.orderId)) return res.status(404).json({ error: 'Замовлення не знайдено' });
    if (req.body?.confirmed !== true) return res.status(400).json({ error: 'Спочатку підтвердьте повторний друк' });
    let client;
    try {
        client = await pool.connect();
        const source = await printOrders.status(client, req.user.id, req.params.orderId);
        if (!source) return res.status(404).json({ error: 'Замовлення не знайдено' });
        await client.query('BEGIN');
        const target = await printerRegistry.resolvePrintTargetForOrder(client, source.locationId);
        if (!target) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Windows-друк для цієї локації вимкнено' });
        }
        const result = await printOrders.queueReprint(client, target, req.user.id, req.params.orderId);
        if (result.error) {
            await client.query('ROLLBACK');
            if (result.error === 'not_found') return res.status(404).json({ error: 'Замовлення не знайдено' });
            return res.status(409).json({ error: result.error === 'in_progress'
                ? 'Попереднє замовлення ще виконується'
                : 'Пакет містить використаний, прострочений або недоступний сертифікат' });
        }
        await client.query('COMMIT');
        return res.status(result.created ? 201 : 200).json(result.order);
    } catch (error) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        return next(error);
    } finally {
        client?.release();
    }
});

router.get('/batch-print/:orderId', requireRole(...CERTIFICATE_ISSUER_ROLES), async (req, res, next) => {
    if (!printOrders.UUID.test(req.params.orderId))
        return res.status(404).json({ error: 'Замовлення не знайдено' });
    try {
        const order = await printOrders.status(pool, req.user.id, req.params.orderId);
        res.set('Cache-Control', 'no-store');
        return order ? res.json(order) : res.status(404).json({ error: 'Замовлення не знайдено' });
    } catch (error) { return next(error); }
});

router.get('/:id', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM certificates WHERE id = $1', [req.params.id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Certificate not found' });
        }
        res.json({ ...mapCertificateRow(result.rows[0]), canManageRegistry: canManageCertificateRegistry(req.user) });
    } catch (err) {
        log.error('Get error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/certificates — Create new certificate
router.post('/', requireRole(...CERTIFICATE_ISSUER_ROLES), async (req, res) => {
    const client = await pool.connect();
    try {
        const { displayMode, displayValue, typeText, typeCode, validUntil, notes, season } = req.body;
        const finalTypeText = typeText || (typeCode === CERTIFICATE_TYPE_CODES.SUBSCRIPTION
            ? SUBSCRIPTION_TYPE_TEXT : typeCode === CERTIFICATE_TYPE_CODES.VERIFICATION_ONLY
                ? 'Інший тип' : BATCH_CERTIFICATE_TYPE_TEXT);
        const errors = validateCertificateInput({ ...req.body, typeText: finalTypeText }, { requireIdentity: true });
        if (errors.length > 0) {
            return res.status(400).json({ error: errors.join(', ') });
        }

        const finalDisplayMode = displayMode || 'fio';
        const finalDisplayValue = normalizeCertificateIdentity(displayValue);
        const finalTypeCode = typeCode || certificateTypeCodeFromLegacyText(finalTypeText);

        // Validate season
        const finalSeason = VALID_SEASONS.includes(season) ? season : getCurrentSeason();

        await client.query('BEGIN');
        const qaContext = await prepareTrustedQaCertificate(client, req, finalDisplayValue);
        await assertUniqueCertificateIdentity(client, finalDisplayValue);

        const certCode = await generateCertCode(client);

        // Calculate valid_until: use provided or default +45 days
        let defaultDays = 45;
        try {
            const settingResult = await client.query("SELECT value FROM settings WHERE key = 'cert_default_days'");
            if (settingResult.rows.length > 0 && settingResult.rows[0].value) {
                defaultDays = parseInt(settingResult.rows[0].value) || 45;
            }
        } catch (e) { /* use default */ }

        const finalValidUntil = validUntil || calculateValidUntil(new Date(), defaultDays);

        const result = await client.query(
            `INSERT INTO certificates (cert_code, display_mode, display_value, type_text, type_code, valid_until, issued_by_user_id, issued_by_name, notes, season, status, issue_source, batch_group_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active', 'single', NULL)
             RETURNING *`,
            [
                certCode,
                finalDisplayMode,
                finalDisplayValue,
                finalTypeText,
                finalTypeCode,
                finalValidUntil,
                req.user.id || null,
                req.user.name || req.user.username,
                notes || null,
                finalSeason
            ]
        );
        await registerTrustedQaCertificate(client, qaContext, result.rows[0].id);

        await insertHistory(client, {
            action: 'certificate_create',
            username: req.user.username,
            data: {
                certCode,
                displayMode: finalDisplayMode,
                displayValue: finalDisplayValue,
                typeText: finalTypeText,
                typeCode: finalTypeCode
            }
        });

        await client.query('COMMIT');

        const cert = result.rows[0];
        const mapped = mapCertificateRow(cert);

        // Telegram alert is now sent from frontend via POST /:id/send-image (with certificate image)

        // v19.1: Publish to event queue (triggers auto-print, logging rules)
        if (!qaContext) publishEvent('certificate.created', {
            cert_id: cert.id, cert_code: certCode,
            display_mode: finalDisplayMode,
            display_value: finalDisplayValue,
            type_text: finalTypeText,
            valid_until: finalValidUntil,
            issued_by: req.user.username, season: finalSeason
        }, `cert_created_${certCode}`);

        log.info(`Certificate created: ${certCode} by ${req.user.username}`);
        res.status(201).json(mapped);
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (err.statusCode) {
            return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        log.error('Create error', err);
        res.status(500).json({ error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// POST /api/certificates/batch — Generate placeholder one-time certificates without recipient identity
router.post('/batch', requireRole(...CERTIFICATE_ISSUER_ROLES), async (req, res) => {
    const client = await pool.connect();
    try {
        const quantity = parseInt(req.body.quantity);
        if (!printOrders.BATCH_SIZES.includes(quantity)) {
            return res.status(400).json({ error: 'Кількість має бути 4, 8 або 16' });
        }

        const printRequest = req.body.printRequest;
        if (printRequest !== undefined && (typeof printRequest !== 'string' || !printOrders.UUID.test(printRequest)))
            return res.status(400).json({ error: 'Некоректний ідентифікатор завдання друку' });
        const requestedLocation = req.body.printerLocationId;
        if (requestedLocation !== undefined && !printerRegistry.validLocationId(requestedLocation)) {
            return res.status(400).json({ error: 'Некоректна локація друку' });
        }

        const typeText = BATCH_CERTIFICATE_TYPE_TEXT;
        const eventName = typeof req.body.eventName === 'string' ? req.body.eventName.trim().slice(0, 200) : '';
        const validUntil = req.body.validUntil;
        const season = VALID_SEASONS.includes(req.body.season) ? req.body.season : getCurrentSeason();

        let defaultDays = 45;
        try {
            const settingResult = await client.query("SELECT value FROM settings WHERE key = 'cert_default_days'");
            if (settingResult.rows.length > 0 && settingResult.rows[0].value) {
                defaultDays = parseInt(settingResult.rows[0].value) || 45;
            }
        } catch (e) { /* use default */ }

        const finalValidUntil = validUntil || calculateValidUntil(new Date(), defaultDays);

        await client.query('BEGIN');
        const printTarget = printRequest === undefined ? null : await printerRegistry.resolvePrintTargetForOrder(client, requestedLocation);
        if (printRequest !== undefined && !printTarget) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Windows-друк для цієї локації не підключено' });
        }

        let printOrder = null;
        if (printTarget) {
            const reserved = await printOrders.reserveOrder(client, printTarget, req.user.id, printRequest,
                { quantity, eventName, validUntil: validUntil || null, season: req.body.season || null,
                    ...(requestedLocation !== undefined && { printerLocationId: requestedLocation }) });
            if (!reserved.created) {
                if (!reserved.row?.same_request) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({ error: 'Цей ідентифікатор уже використано для іншого пакета' });
                }
                const existing = await client.query('SELECT * FROM certificates WHERE batch_group_id = $1 ORDER BY id',
                    [reserved.row.batch_group_id]);
                await client.query('COMMIT');
                return res.json({ success: true, certificates: existing.rows.map(mapCertificateRow),
                    printOrder: printOrders.present(reserved.row) });
            }
            printOrder = reserved.row;
        }

        const created = [];
        const batchGroupId = printOrder?.batch_group_id ?? `cert_batch_${randomUUID()}`;
        let codeCollisions = 0;
        while (created.length < quantity) {
            const certCode = await generateCertCode(client, 'CAR');
            const result = await client.query(
                `INSERT INTO certificates (cert_code, display_mode, display_value, type_text, type_code, valid_until, issued_by_user_id, issued_by_name, notes, season, status, issue_source, batch_group_id)
                 VALUES ($1, 'fio', '', $2, $3, $4, $5, $6, $7, $8, 'active', 'batch', $9)
                 ON CONFLICT (cert_code) DO NOTHING
                 RETURNING *`,
                [
                    certCode,
                    typeText,
                    CERTIFICATE_TYPE_CODES.ONE_TIME_ADMISSION,
                    finalValidUntil,
                    req.user.id || null,
                    req.user.name || req.user.username,
                    `Пакетна генерація (${quantity} шт.)${eventName ? ` · ${eventName}` : ''}`,
                    season,
                    batchGroupId
                ]
            );
            if (result.rows.length === 0) {
                if (++codeCollisions >= 20) throw new Error('Could not allocate unique batch certificate codes');
                continue;
            }
            created.push(mapCertificateRow(result.rows[0]));
        }

        await insertHistory(client, {
            action: 'certificate_batch',
            username: req.user.username,
            data: {
                quantity,
                typeText,
                typeCode: CERTIFICATE_TYPE_CODES.ONE_TIME_ADMISSION,
                batchGroupId,
                eventName: eventName || undefined,
                codes: created.map(c => c.certCode)
            }
        });

        await client.query('COMMIT');
        log.info(`Batch certificates created: ${quantity} by ${req.user.username}`);

        // Telegram notification — fire-and-forget after commit
        const codes = created.map(c => c.certCode);
        (async () => {
            try {
                const text = formatBatchCertificateNotification(codes, {
                    username: req.user.name || req.user.username,
                    quantity,
                    typeText,
                    validUntil: finalValidUntil,
                    season
                });
                const route = await getTelegramRoute(pool, 'certificateBatch');
                if (route) {
                    const delivery = await deliverTelegramAnnouncement(route, text, { parseMode: 'HTML', silent: true });
                    if (delivery.status === 'sent') {
                        log.info('Certificate batch Telegram delivery accepted', { batchGroupId, messageId: delivery.messageId });
                    } else {
                        log.warn('Certificate batch Telegram delivery not accepted', { batchGroupId, status: delivery.status, code: delivery.code });
                    }
                    return;
                }
                const chatId = await getLegacyCertificateBatchChatId(pool) || await getConfiguredChatId();
                if (chatId) await sendTelegramMessage(chatId, text);
            } catch (err) {
                log.error(`Telegram batch alert failed: ${err.message}`);
            }
        })();

        res.status(201).json({ success: true, certificates: created,
            ...(printOrder && { printOrder: printOrders.present(printOrder) }) });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        log.error('Batch create error', err);
        res.status(500).json({ error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// POST /api/certificates/:id/redeem — Explicit, transactionally audited admission.
router.post('/:id/redeem', requireCertificateCheckAccess, async (req, res) => {
    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const certificate = await redeemCertificateInTransaction(client, req, { id: req.params.id });
        await client.query('COMMIT');
        res.json({ success: true, certificate });
    } catch (err) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        if (!err.statusCode) log.error('Certificate redemption failed', err);
        res.status(err.statusCode || 500).json({ success: false, code: err.statusCode ? err.code : 'certificate_redemption_failed', error: err.publicMessage || 'Не вдалося погасити сертифікат. Перевірте його статус.' });
    } finally {
        client?.release();
    }
});

// PATCH /api/certificates/:id/status — Change status
router.patch('/:id/status', requireRole('admin', 'user'), async (req, res) => {
    const client = await pool.connect();
    try {
        const { id } = req.params;
        const { status, reason } = req.body;

        if (!VALID_STATUSES.includes(status)) {
            return res.status(400).json({ error: `Invalid status. Must be one of: ${VALID_STATUSES.join(', ')}` });
        }

        await client.query('BEGIN');
        const existing = await client.query('SELECT * FROM certificates WHERE id = $1 FOR UPDATE', [id]);
        if (existing.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Certificate not found' });
        }

        const cert = existing.rows[0];
        const qaRecord = await client.query(
            `SELECT 1 FROM trusted_qa_run_entities WHERE entity_type = 'certificate' AND entity_id = $1 LIMIT 1`,
            [String(cert.id)]
        );
        if (qaRecord.rowCount) {
            await client.query('ROLLBACK');
            return res.status(409).json({ code: 'certificate_qa_side_effect_denied', error: 'QA-сертифікат змінюється лише через контрольований QA-run.' });
        }

        if (cert.status === 'used') {
            await client.query('ROLLBACK');
            return res.status(409).json({
                code: 'certificate_used_terminal',
                error: 'Використаний сертифікат не можна змінити. Для корекції видайте новий код.'
            });
        }
        if (cert.status === 'expired') {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Сертифікат прострочений' });
        }
        if (status === 'used') {
            await client.query('ROLLBACK');
            return res.status(409).json({
                code: 'certificate_redemption_unavailable',
                error: 'Скористайтеся кнопкою погашення на сторінці перевірки сертифіката.'
            });
        }

        const updates = ['status = $1', 'updated_at = NOW()'];
        const params = [status];
        let idx = 2;

        if (status === 'revoked' || status === 'blocked') {
            updates.push(`invalidated_at = NOW()`);
            if (reason) {
                updates.push(`invalid_reason = $${idx++}`);
                params.push(reason);
            }
        }

        params.push(id);
        await client.query(
            `UPDATE certificates SET ${updates.join(', ')} WHERE id = $${idx}`,
            params
        );

        await insertHistory(client, {
            action: `certificate_${status}`,
            username: req.user.username,
            data: {
                certCode: cert.cert_code,
                oldStatus: cert.status,
                newStatus: status,
                reason: reason || null
            }
        });

        await client.query('COMMIT');

        const updated = await pool.query('SELECT * FROM certificates WHERE id = $1', [id]);
        const mapped = mapCertificateRow(updated.rows[0]);

        // Telegram alert for status change
        (async () => {
            try {
                const text = formatCertificateNotification(`certificate_${status}`, updated.rows[0], { username: req.user.name || req.user.username });
                if (!text) return;
                let chatId;
                try {
                    const dirResult = await pool.query("SELECT value FROM settings WHERE key = 'cert_director_chat_id'");
                    if (dirResult.rows.length > 0 && dirResult.rows[0].value) chatId = dirResult.rows[0].value;
                } catch (e) { /* fallback */ }
                if (!chatId) chatId = await getConfiguredChatId();
                if (chatId) await sendTelegramMessage(chatId, text);
            } catch (err) {
                log.error(`Telegram status alert failed: ${err.message}`);
            }
        })();

        // v19.1: Publish status change event
        publishEvent(`certificate.${status}`, {
            cert_id: cert.id, cert_code: cert.cert_code,
            old_status: cert.status, new_status: status,
            reason: reason || null, changed_by: req.user.username
        }, `cert_${status}_${cert.cert_code}_${Date.now()}`);

        log.info(`Certificate ${cert.cert_code} status: ${cert.status} → ${status} by ${req.user.username}`);
        res.json(mapped);
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        log.error('Status update error', err);
        res.status(500).json({ error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// PUT /api/certificates/:id — Update certificate details
router.put('/:id', requireRole('admin', 'user'), async (req, res) => {
    const client = await pool.connect();
    try {
        const { id } = req.params;
        const { displayValue, typeText, validUntil, notes } = req.body;
        const hasDisplayValue = Object.prototype.hasOwnProperty.call(req.body, 'displayValue');

        const existing = await client.query('SELECT * FROM certificates WHERE id = $1', [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Certificate not found' });
        }

        const cert = existing.rows[0];
        const qaRecord = await client.query(
            `SELECT 1 FROM trusted_qa_run_entities WHERE entity_type = 'certificate' AND entity_id = $1 LIMIT 1`,
            [String(cert.id)]
        );
        if (qaRecord.rowCount) return res.status(409).json({ code: 'certificate_qa_side_effect_denied', error: 'QA-сертифікат змінюється лише через контрольований QA-run.' });
        const nextDisplayValue = hasDisplayValue
            ? normalizeCertificateIdentity(displayValue)
            : normalizeCertificateIdentity(cert.display_value);
        const requireIdentity = cert.issue_source !== 'batch' || hasDisplayValue;
        const errors = validateCertificateInput({
            displayMode: cert.display_mode || 'fio',
            displayValue: nextDisplayValue,
            typeText,
            validUntil
        }, { requireIdentity });
        if (errors.length > 0) {
            return res.status(400).json({ error: errors.join(', ') });
        }

        await client.query('BEGIN');
        if (hasDisplayValue) {
            await assertUniqueCertificateIdentity(client, nextDisplayValue, id);
        } else if (requireIdentity) {
            await assertUniqueCertificateIdentity(client, nextDisplayValue, id);
        }

        await client.query(
            `UPDATE certificates SET display_value = $1, type_text = $2, valid_until = $3, notes = $4, updated_at = NOW() WHERE id = $5`,
            [
                nextDisplayValue,
                typeText || cert.type_text,
                validUntil || cert.valid_until,
                notes !== undefined ? notes : cert.notes,
                id
            ]
        );

        await insertHistory(client, {
            action: 'certificate_edit',
            username: req.user.username,
            data: { certCode: cert.cert_code }
        });

        const updated = await client.query('SELECT * FROM certificates WHERE id = $1', [id]);
        await client.query('COMMIT');
        res.json(mapCertificateRow(updated.rows[0]));
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (err.statusCode) {
            return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        log.error('Update error', err);
        res.status(500).json({ error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// DELETE /api/certificates/:id — Delete certificate
router.delete('/:id', requireRole('admin', 'user'), async (req, res) => {
    const client = await pool.connect();
    try {
        const { id } = req.params;

        const existing = await client.query('SELECT * FROM certificates WHERE id = $1', [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Certificate not found' });
        }

        await client.query('BEGIN');
        const qaRecord = await client.query(
            `SELECT 1 FROM trusted_qa_run_entities WHERE entity_type = 'certificate' AND entity_id = $1 LIMIT 1`,
            [String(existing.rows[0].id)]
        );
        if (qaRecord.rowCount) {
            await client.query('ROLLBACK');
            return res.status(409).json({ code: 'certificate_qa_side_effect_denied', error: 'QA-сертифікат не можна видалити.' });
        }

        await insertHistory(client, {
            action: 'certificate_delete',
            username: req.user.username,
            data: mapCertificateRow(existing.rows[0])
        });

        await client.query('DELETE FROM certificates WHERE id = $1', [id]);
        await client.query('COMMIT');

        log.info(`Certificate ${existing.rows[0].cert_code} deleted by ${req.user.username}`);
        res.json({ success: true });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        log.error('Delete error', err);
        res.status(500).json({ error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// POST /api/certificates/:id/send-image — Send certificate image to Telegram
router.post('/:id/send-image', requireRole('admin', 'user'), async (req, res) => {
    try {
        const { id } = req.params;
        const { imageBase64 } = req.body;

        if (!imageBase64) {
            return res.status(400).json({ error: 'imageBase64 is required' });
        }

        const existing = await pool.query('SELECT * FROM certificates WHERE id = $1', [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Certificate not found' });
        }

        const cert = existing.rows[0];
        const qaRecord = await pool.query(
            `SELECT 1 FROM trusted_qa_run_entities WHERE entity_type = 'certificate' AND entity_id = $1 LIMIT 1`,
            [String(cert.id)]
        );
        if (qaRecord.rowCount) {
            return res.status(409).json({ code: 'certificate_qa_side_effect_denied', error: 'Надсилання QA-сертифіката вимкнено.' });
        }
        const photoBuffer = Buffer.from(imageBase64, 'base64');

        // Build caption
        const mode = cert.display_mode === 'fio' ? 'ПІБ' : 'Номер';
        const validDate = cert.valid_until ? new Date(cert.valid_until).toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv' }) : '—';
        const caption = `📄 <b>Видано сертифікат</b>\n\n` +
            `🔑 <code>${cert.cert_code}</code>\n` +
            (cert.display_value ? `${mode}: ${cert.display_value}\n` : '') +
            `🏷 ${cert.type_text || 'на одноразовий вхід'}\n` +
            `⏰ Дійсний до: ${validDate}\n` +
            `👤 Видав: ${req.user.name || req.user.username}`;

        // Determine chat_id
        let chatId;
        try {
            const dirResult = await pool.query("SELECT value FROM settings WHERE key = 'cert_director_chat_id'");
            if (dirResult.rows.length > 0 && dirResult.rows[0].value) {
                chatId = dirResult.rows[0].value;
            }
        } catch (e) { /* fallback */ }
        if (!chatId) chatId = await getConfiguredChatId();
        if (!chatId) {
            return res.status(400).json({ error: 'Telegram chat not configured' });
        }

        const result = await sendTelegramPhoto(chatId, photoBuffer, caption);
        if (result && result.ok) {
            await pool.query('UPDATE certificates SET telegram_alert_sent = TRUE WHERE id = $1', [cert.id]);
            log.info(`Certificate ${cert.cert_code} image sent to Telegram by ${req.user.username}`);
            res.json({ success: true });
        } else {
            res.status(500).json({ error: 'Telegram send failed' });
        }
    } catch (err) {
        log.error('Send image error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

module.exports = router;
