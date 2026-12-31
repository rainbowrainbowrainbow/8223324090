/**
 * routes/contractors.js — Contractor CRUD + Leo v2: Ratings, Ghost Rate, Escalations (v18.4)
 */
const router = require('express').Router();
const { DEFAULT_BUSINESS_CONTEXT } = require('../services/businessContext');
const crypto = require('crypto');
const { pool } = require('../db');
const { sendTelegramMessage } = require('../services/telegram');
const { createLogger } = require('../utils/logger');

const { requireAction, authenticateToken, canUseAction } = require('../middleware/auth');
const { allowAccountantPageRead } = require('../middleware/accountant-page-read');
const { installRevenueResponseShaper } = require('../services/revenueAccessPolicy');
const { requireLegacyBusinessSurface } = require('../services/legacyBusinessSurface');
const cards = require('../services/suppliers/cards');
const input = require('../services/suppliers/input');
const journal = require('../services/suppliers/journal');
const offers = require('../services/suppliers/offers');
const { SupplierError, badField, inTransaction, sendSupplierError } = require('../services/suppliers/errors');
const { ofPark } = require('../services/suppliers/parkWarehouse');
const { APPROVE_RIGHT, CATEGORIES, MANAGE_RIGHT, MONEY_RIGHT, VERIFICATION } = require('../services/suppliers/policy');
const { requireTelegramWork } = require('../services/telegramWork');
const log = createLogger('Contractors');

// RBAC: Contractors — authentication + management only
router.use(authenticateToken);
router.use(requireLegacyBusinessSurface('contractors_procurement'));
router.use(requireAction('warehouse.procurement.manage'));
// An accountant whose page «Склад» is closed does not read it here either.
router.use(allowAccountantPageRead('/warehouse', (_req, _res, next) => next()));
router.use((req, res, next) => installRevenueResponseShaper(
    req,
    res,
    next,
    canUseAction(req.user, 'warehouse.procurement.prices')
));
function requireContractorRevenueFieldWrite(req, res, next) {
    const body = req.body || {};
    const sendsMoney = Object.prototype.hasOwnProperty.call(body, 'priceNote')
        || Object.prototype.hasOwnProperty.call(body.supplier || {}, 'minOrderAmount');
    if (canUseAction(req.user, 'warehouse.procurement.prices') || !sendsMoney) return next();
    return res.status(403).json({ error: 'Insufficient permissions' });
}

// A supplier is a contractor: the directory and the card read the same records (docs/specs/suppliers.md).
function supplierRights(user) {
    return {
        canEdit: canUseAction(user, MANAGE_RIGHT),
        canVerify: canUseAction(user, APPROVE_RIGHT),
        canSeePrices: canUseAction(user, MONEY_RIGHT)
    };
}

/** The card as this person may see it: prices only for those who see money. */
async function cardAnswer(req, id) {
    const rights = supplierRights(req.user);
    const supplier = await cards.getSupplier(pool, id);
    if (rights.canSeePrices) supplier.offers = await offers.listOffers(pool, id);
    return { success: true, supplier, offerSources: offers.SOURCES, rights };
}

function requireContractorId(req) {
    const id = input.id(req.params.id);
    if (!id) throw new SupplierError(404, 'supplier_not_found', 'Картку не знайдено. Можливо, її видалили.');
    return id;
}

// GET /api/contractors/directory — suppliers with filters, one page at a time
router.get('/directory', async (req, res) => {
    try {
        const page = await cards.listSuppliers(pool, req.query);
        res.json({ success: true, ...page, categories: CATEGORIES, statuses: VERIFICATION, rights: supplierRights(req.user) });
    } catch (err) {
        sendSupplierError(res, err, log, 'Supplier directory error');
    }
});

// GET /api/contractors/:id/card — one supplier with items, purchases, ratings and history
router.get('/:id/card', async (req, res) => {
    try {
        res.json(await cardAnswer(req, requireContractorId(req)));
    } catch (err) {
        sendSupplierError(res, err, log, 'Supplier card error');
    }
});

// POST /api/contractors/:id/verification — vouch for a supplier or suspend it
router.post('/:id/verification', requireAction('warehouse.procurement.approve'), async (req, res) => {
    try {
        const id = requireContractorId(req);
        await inTransaction(pool, client => cards.setVerification(client, {
            contractorId: id, body: req.body || {}, actor: journal.userActor(req.user)
        }));
        res.json(await cardAnswer(req, id));
    } catch (err) {
        sendSupplierError(res, err, log, 'Supplier verification error');
    }
});

// Prices of one supplier. A price is a version with a date and a source; whoever does not see sums does not write them.
// POST /api/contractors/:id/offers — add a price, or replace the one in `previousOfferId`
router.post('/:id/offers', requireAction('warehouse.procurement.prices'), async (req, res) => {
    try {
        const id = requireContractorId(req);
        const saved = await inTransaction(pool, async client => {
            await cards.lockContractor(client, id);
            return offers.addOffer(client, { contractorId: id, body: req.body || {}, actor: journal.userActor(req.user) });
        });
        res.status(saved.repeated ? 200 : 201).json({ offerId: saved.id, ...await cardAnswer(req, id) });
    } catch (err) {
        sendSupplierError(res, err, log, 'Add supplier price error');
    }
});

// POST /api/contractors/:id/offers/:offerId/withdraw — it is not sold any more; the history stays
router.post('/:id/offers/:offerId/withdraw', requireAction('warehouse.procurement.prices'), async (req, res) => {
    try {
        const id = requireContractorId(req);
        await inTransaction(pool, async client => {
            await cards.lockContractor(client, id);
            await offers.withdrawOffer(client, { contractorId: id, offerId: req.params.offerId, actor: journal.userActor(req.user) });
        });
        res.json(await cardAnswer(req, id));
    } catch (err) {
        sendSupplierError(res, err, log, 'Withdraw supplier price error');
    }
});

// GET /api/contractors/:id/offers/:offerId/history — every version of one price
router.get('/:id/offers/:offerId/history', requireAction('warehouse.procurement.prices'), async (req, res) => {
    try {
        res.json({ success: true, versions: await offers.offerHistory(pool, requireContractorId(req), req.params.offerId) });
    } catch (err) {
        sendSupplierError(res, err, log, 'Supplier price history error');
    }
});

// GET /api/contractors — list all contractors with stats
router.get('/', async (req, res) => {
    try {
        const { category, active, q } = req.query;
        let query = 'SELECT * FROM contractors';
        const conditions = [];
        const params = [];
        if (category) {
            params.push(category);
            conditions.push(`category = $${params.length}`);
        }
        if (active !== undefined) {
            params.push(active === 'true');
            conditions.push(`is_active = $${params.length}`);
        }
        if (q) {
            params.push(`%${q}%`);
            conditions.push(`(name ILIKE $${params.length} OR COALESCE(phone, '') ILIKE $${params.length} OR COALESCE(telegram_username, '') ILIKE $${params.length} OR COALESCE(notes, '') ILIKE $${params.length})`);
        }
        if (conditions.length > 0) {
            query += ' WHERE ' + conditions.join(' AND ');
        }
        query += ' ORDER BY is_active DESC, is_preferred DESC, COALESCE(reliability_score, avg_reliability, 0) DESC, name';
        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (err) {
        log.error('List contractors error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/contractors/leaderboard — top contractors by rating
router.get('/leaderboard', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, name, specialty, category, avg_reliability, avg_quality,
                    avg_response_minutes, ghost_rate, total_tasks, completed_tasks
             FROM contractors
             WHERE is_active = true AND total_tasks > 0
             ORDER BY avg_reliability DESC, avg_quality DESC, ghost_rate ASC
             LIMIT 20`
        );
        res.json(result.rows);
    } catch (err) {
        log.error('Leaderboard error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/contractors/overview — Leo v2 dashboard stats
router.get('/overview', async (req, res) => {
    try {
        const [contractors, tasks, escalations, ratings] = await Promise.all([
            pool.query(`SELECT
                COUNT(*) FILTER (WHERE is_active) as active_count,
                COUNT(*) as total_count,
                AVG(avg_reliability) FILTER (WHERE total_tasks > 0) as avg_reliability,
                AVG(avg_quality) FILTER (WHERE total_tasks > 0) as avg_quality,
                AVG(ghost_rate) FILTER (WHERE total_tasks > 0) as avg_ghost_rate
             FROM contractors`),
            pool.query(`SELECT
                COUNT(*) FILTER (WHERE status = 'assigned') as assigned,
                COUNT(*) FILTER (WHERE status = 'in_progress') as in_progress,
                COUNT(*) FILTER (WHERE status = 'completed') as completed,
                COUNT(*) FILTER (WHERE status = 'overdue') as overdue,
                COUNT(*) as total
             FROM contractor_tasks`),
            pool.query(`SELECT
                COUNT(*) FILTER (WHERE status = 'open') as open_count,
                COUNT(*) FILTER (WHERE status = 'resolved') as resolved_count,
                COUNT(*) as total
             FROM contractor_escalations`),
            pool.query(`SELECT
                COUNT(*) as total,
                AVG(reliability_score) as avg_reliability,
                AVG(quality_score) as avg_quality,
                COUNT(*) FILTER (WHERE was_ghost) as ghost_count
             FROM contractor_ratings`)
        ]);

        res.json({
            contractors: contractors.rows[0],
            tasks: tasks.rows[0],
            escalations: escalations.rows[0],
            ratings: ratings.rows[0]
        });
    } catch (err) {
        log.error('Overview error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/contractors/:id — single contractor with full stats
// GET /api/contractors/:id/order-context - machine-readable contact + ordering draft
router.get('/:id/order-context', async (req, res) => {
    try {
        const [stockItemId, procurementItemId] = [input.id(req.query.stockItemId), input.id(req.query.procurementItemId)];
        const contractorResult = await pool.query('SELECT * FROM contractors WHERE id = $1', [input.id(req.params.id)]);
        if (!contractorResult.rowCount) {
            return res.status(404).json({ success: false, error: 'Contractor not found' });
        }

        let stockItem = null;
        let procurementItem = null;
        let link = null;

        if (stockItemId) {
            const stockRes = await pool.query(`
                SELECT ws.*, wl.name AS location_name
                FROM warehouse_stock ws
                LEFT JOIN warehouse_locations wl ON wl.id = ws.location_id AND ${ofPark('wl')}
                WHERE ws.id = $1 AND ${ofPark('ws')}
            `, [stockItemId]);
            stockItem = stockRes.rows[0] || null;
        }

        if (procurementItemId) {
            const procRes = await pool.query(`
                SELECT pi.*, pl.title AS list_title, wl.name AS target_location_name
                FROM procurement_items pi
                JOIN procurement_lists pl ON pl.id = pi.list_id
                LEFT JOIN warehouse_locations wl ON wl.id = pl.target_location_id AND ${ofPark('wl')}
                WHERE pi.id = $1
            `, [procurementItemId]);
            procurementItem = procRes.rows[0] || null;
            if (!stockItem && (procurementItem?.warehouse_stock_id || procurementItem?.stock_id)) {
                const stockRes = await pool.query(`
                    SELECT ws.*, wl.name AS location_name
                    FROM warehouse_stock ws
                    LEFT JOIN warehouse_locations wl ON wl.id = ws.location_id AND ${ofPark('wl')}
                    WHERE ws.id = $1 AND ${ofPark('ws')}
                `, [procurementItem.warehouse_stock_id || procurementItem.stock_id]);
                stockItem = stockRes.rows[0] || null;
            }
        }

        if (stockItem) {
            const linkRes = await pool.query(`
                SELECT *
                FROM contractor_stock_links
                WHERE contractor_id = $1 AND warehouse_stock_id = $2
            `, [req.params.id, stockItem.id]);
            link = linkRes.rows[0] || null;
        }

        const c = contractorResult.rows[0];
        const targetName = procurementItem?.name || stockItem?.name || 'позиція';
        const targetQty = procurementItem?.quantity ? `${procurementItem.quantity} ${procurementItem.unit || ''}`.trim() : '';
        const locationText = procurementItem?.target_location_name || stockItem?.location_name || '';
        const intro = c.intro_context || 'Вітаю! Пише команда Event Genix.';
        const firstTemplate = c.first_message_template || 'Підкажіть, будь ласка, чи можете прийняти замовлення по позиції: {{item}}.';
        const repeatTemplate = c.repeat_order_template || 'Вітаю! Хочемо повторити замовлення: {{item}} {{quantity}}.';
        const vars = { item: targetName, quantity: targetQty, location: locationText, contractor: c.name };
        const fill = (text) => String(text || '').replace(/\{\{(item|quantity|location|contractor)\}\}/g, (_, key) => vars[key] || '');

        const firstMessageDraft = [intro, fill(firstTemplate), targetQty ? `Кількість: ${targetQty}` : '', locationText ? `Склад: ${locationText}` : '']
            .filter(Boolean)
            .join('\n\n');

        res.json({
            success: true,
            contractor: {
                id: c.id,
                name: c.name,
                category: c.category,
                phone: c.phone,
                telegramUsername: c.telegram_username,
                telegramChatId: c.telegram_chat_id,
                preferredChannel: c.preferred_channel || 'phone',
                orderingNotes: c.ordering_notes || c.notes || null,
                reliabilityScore: c.reliability_score || c.avg_reliability || 0,
                leadTimeDays: c.lead_time_days || link?.lead_time_days || null,
                lastOrderPrice: c.last_order_price || link?.last_price || null,
                lastOrderedAt: c.last_ordered_at || null
            },
            stockItem,
            procurementItem,
            contractorStockLink: link,
            firstMessageDraft,
            repeatOrderDraft: fill(repeatTemplate),
            missingContact: !c.phone && !c.telegram_username && !c.telegram_chat_id,
            warnings: (!c.phone && !c.telegram_username && !c.telegram_chat_id) ? ['missing_contact'] : []
        });
    } catch (err) {
        log.error('Order context error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.get('/:id', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM contractors WHERE id = $1', [req.params.id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Підрядника не знайдено' });
        }

        // Get recent ratings
        const ratings = await pool.query(
            `SELECT * FROM contractor_ratings WHERE contractor_id = $1 ORDER BY created_at DESC LIMIT 10`,
            [req.params.id]
        );

        // Get recent tasks
        const tasks = await pool.query(
            `SELECT * FROM contractor_tasks WHERE contractor_id = $1 ORDER BY assigned_at DESC LIMIT 10`,
            [req.params.id]
        );

        // Get open escalations
        const escalations = await pool.query(
            `SELECT * FROM contractor_escalations WHERE contractor_id = $1 AND status = 'open' ORDER BY created_at DESC`,
            [req.params.id]
        );

        res.json({
            ...result.rows[0],
            recent_ratings: ratings.rows,
            recent_tasks: tasks.rows,
            open_escalations: escalations.rows
        });
    } catch (err) {
        log.error('Get contractor error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// The body of a card form → the columns of `contractors`. Two forms (warehouse and settings) know different fields, so a
// field that was not sent keeps its value: one form must not erase what the other one has saved.
const CARD_FIELDS = Object.freeze({
    name: ['name', value => String(value ?? '').trim()],
    specialty: ['specialty', value => JSON.stringify(value || [])],
    telegram_chat_id: ['telegram_chat_id', value => value || null],
    telegram_username: ['telegram_username', value => value || null],
    phone: ['phone', value => value || null],
    notes: ['notes', value => value || null],
    is_active: ['is_active', value => value !== false],
    category: ['category', value => value || 'general'],
    sla_response_minutes: ['sla_response_minutes', value => value || 120],
    preferredChannel: ['preferred_channel', value => value || 'phone'],
    firstMessageTemplate: ['first_message_template', value => value || null],
    repeatOrderTemplate: ['repeat_order_template', value => value || null],
    introContext: ['intro_context', value => value || null],
    orderingNotes: ['ordering_notes', value => value || null],
    isPreferred: ['is_preferred', value => value === true],
    reliabilityScore: ['reliability_score', value => {
        const score = Number(value || 0);
        if (!(score >= 0 && score <= 5)) throw badField('reliabilityScore', 'Оцінка: вкажіть число від 0 до 5.');
        return score;
    }],
    priceNote: ['price_note', value => value || null],
    leadTimeDays: ['lead_time_days', value => input.whole(value ?? null, 'leadTimeDays', { max: 3650, label: 'Строк доставки' })],
    minimumOrderNote: ['minimum_order_note', value => value || null]
});

// The settings page has no «це інша компанія» button, so its refusal says where the button is.
const TWIN_HINT = 'Якщо це інша компанія, збережіть її на сторінці «Склад», вкладка «Постачальники».';

// POST /api/contractors — create contractor; `supplier` adds the supplier part of the same card
router.post('/', requireContractorRevenueFieldWrite, async (req, res) => {
    try {
        const body = req.body || {};
        if (typeof body.name !== 'string' || !body.name.trim()) {
            return res.status(400).json({ error: "Ім'я підрядника обов'язкове" });
        }
        const inviteToken = 'ctr_' + crypto.randomBytes(8).toString('hex');
        const fields = Object.entries(CARD_FIELDS);
        const actor = journal.userActor(req.user);
        const contractor = await inTransaction(pool, async client => {
            if (body.supplier?.allowDuplicate !== true) {
                await cards.assertNoTwin(client, {
                    name: body.name, phone: body.phone, companyCode: body.supplier?.companyCode, telegram: body.telegram_username
                }, { hint: body.supplier ? '' : TWIN_HINT });
            }
            const { rows: [row] } = await client.query(
                `INSERT INTO contractors (invite_token, ${fields.map(([, [column]]) => column).join(', ')})
                 VALUES ($1, ${fields.map((_, index) => `$${index + 2}`).join(', ')}) RETURNING *`,
                [inviteToken, ...fields.map(([key, [, read]]) => read(body[key]))]
            );
            if (body.supplier) await cards.saveProfile(client, { contractorId: row.id, body: body.supplier, actor });
            await journal.record(client, 'supplier.created', { actor, contractorId: row.id });
            return row;
        });

        log.info(`Contractor created: id=${contractor.id}`);
        res.json({ success: true, contractor });
    } catch (err) {
        sendSupplierError(res, err, log, 'Create contractor error');
    }
});

// PUT /api/contractors/:id — update the fields that were sent
router.put('/:id', requireContractorRevenueFieldWrite, async (req, res) => {
    try {
        const id = requireContractorId(req);
        const body = req.body || {};
        if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) {
            return res.status(400).json({ error: "Ім'я підрядника обов'язкове" });
        }
        const fields = Object.entries(CARD_FIELDS).filter(([key]) => body[key] !== undefined);
        const actor = journal.userActor(req.user);
        const saved = await inTransaction(pool, async client => {
            const current = await cards.lockContractor(client, id);
            await cards.assertRevision(client, current, body.supplier?.expectedRevision);
            const before = { contractor: current, profile: await cards.loadProfile(client, id, { lock: true }) };
            const { rows: [row] } = await client.query(
                `UPDATE contractors SET ${fields.map(([, [column]], index) => `${column} = $${index + 2}, `).join('')}updated_at = NOW()
                  WHERE id = $1 RETURNING *`,
                [id, ...fields.map(([key, [, read]]) => read(body[key]))]
            );
            const profile = body.supplier ? await cards.saveProfile(client, { contractorId: id, body: body.supplier, actor }) : before.profile;
            const verificationReset = await cards.finishEdit(client, {
                before, after: { contractor: row, profile }, allowDuplicate: body.supplier?.allowDuplicate, hint: body.supplier ? '' : TWIN_HINT, actor
            });
            return { contractor: row, verificationReset };
        });

        log.info(`Contractor updated: id=${id}`);
        res.json({ success: true, ...saved });
    } catch (err) {
        sendSupplierError(res, err, log, 'Update contractor error');
    }
});

// DELETE /api/contractors/:id — only a card without a story; one with purchases, prices or work is moved to the archive instead
router.delete('/:id', async (req, res) => {
    try {
        const id = requireContractorId(req);
        await inTransaction(pool, async client => {
            await client.query('SELECT 1 FROM contractors WHERE id = $1 FOR UPDATE', [id]);
            const blocker = await cards.deleteBlocker(client, id);
            if (blocker) {
                throw new SupplierError(409, 'supplier_has_history',
                    `${blocker}, тому стерти її не можна. Перенесіть картку в архів на сторінці «Склад», вкладка «Постачальники»: історія лишиться.`);
            }
            await client.query('DELETE FROM contractors WHERE id = $1', [id]);
        });
        log.info(`Contractor deleted: id=${id}`);
        res.json({ success: true });
    } catch (err) {
        sendSupplierError(res, err, log, 'Delete contractor error');
    }
});

// POST /api/contractors/:id/regenerate-invite — regenerate invite token
router.post('/:id/regenerate-invite', async (req, res) => {
    try {
        const newToken = 'ctr_' + crypto.randomBytes(8).toString('hex');
        const result = await pool.query(
            'UPDATE contractors SET invite_token = $1 WHERE id = $2 RETURNING invite_token',
            [newToken, req.params.id]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Підрядника не знайдено' });
        }
        res.json({ success: true, invite_token: newToken });
    } catch (err) {
        log.error('Regenerate invite error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/contractors/:id/test-message — send test message to contractor
router.post('/:id/test-message', requireTelegramWork, async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM contractors WHERE id = $1', [req.params.id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Підрядника не знайдено' });
        }
        const contractor = result.rows[0];
        if (!contractor.telegram_chat_id) {
            return res.status(400).json({ error: 'Telegram не підключено' });
        }

        const text = `🔔 <b>Тестове повідомлення</b>\n\n`
            + `Привіт, ${contractor.name}! Це тестове повідомлення від Event Genix.\n`
            + `Ваш зв'язок працює коректно ✅`;

        const tgResult = await sendTelegramMessage(contractor.telegram_chat_id, text, { company: DEFAULT_BUSINESS_CONTEXT, recipientCompany: DEFAULT_BUSINESS_CONTEXT, parse_mode: 'HTML' });
        if (tgResult && tgResult.ok) {
            res.json({ success: true });
        } else {
            res.status(400).json({ error: 'Помилка відправки повідомлення' });
        }
    } catch (err) {
        log.error('Test message error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/contractors/notifications/recent — recent contractor notifications
router.get('/notifications/recent', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT cn.*, c.name as contractor_name
             FROM contractor_notifications cn
             JOIN contractors c ON cn.contractor_id = c.id
             ORDER BY cn.created_at DESC LIMIT 50`
        );
        res.json(result.rows);
    } catch (err) {
        log.error('Recent notifications error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ============================================
// Leo v2: Task Management
// ============================================

// GET /api/contractors/:id/tasks — contractor tasks
router.get('/:id/tasks', async (req, res) => {
    try {
        const { status } = req.query;
        let query = 'SELECT * FROM contractor_tasks WHERE contractor_id = $1';
        const params = [req.params.id];
        if (status) {
            params.push(status);
            query += ` AND status = $${params.length}`;
        }
        query += ' ORDER BY assigned_at DESC LIMIT 50';
        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (err) {
        log.error('Get contractor tasks error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/contractors/:id/tasks — assign task to contractor
router.post('/:id/tasks', async (req, res) => {
    try {
        const { title, description, task_type, booking_id, deadline } = req.body;
        if (!title || !title.trim()) {
            return res.status(400).json({ error: 'Назва завдання обов\'язкова' });
        }

        const result = await pool.query(
            `INSERT INTO contractor_tasks (contractor_id, title, description, task_type, booking_id, deadline, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
            [req.params.id, title.trim(), description || null, task_type || 'general',
             booking_id || null, deadline || null, req.user?.username || 'system']
        );

        // Update contractor total_tasks count
        await pool.query(
            'UPDATE contractors SET total_tasks = total_tasks + 1 WHERE id = $1',
            [req.params.id]
        );

        log.info(`Task assigned to contractor ${req.params.id}: ${title}`);
        res.json({ success: true, task: result.rows[0] });
    } catch (err) {
        log.error('Assign task error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PUT /api/contractors/tasks/:taskId/status — update task status
router.put('/tasks/:taskId/status', async (req, res) => {
    try {
        const { status } = req.body;
        const validStatuses = ['assigned', 'acknowledged', 'in_progress', 'completed', 'cancelled', 'overdue'];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ error: `Невірний статус. Допустимі: ${validStatuses.join(', ')}` });
        }

        const timestamps = {};
        if (status === 'acknowledged') timestamps.acknowledged_at = 'NOW()';
        if (status === 'completed') timestamps.completed_at = 'NOW()';

        let setClause = 'status = $1';
        if (timestamps.acknowledged_at) setClause += ', acknowledged_at = NOW()';
        if (timestamps.completed_at) setClause += ', completed_at = NOW()';

        const result = await pool.query(
            `UPDATE contractor_tasks SET ${setClause} WHERE id = $2 RETURNING *`,
            [status, req.params.taskId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Завдання не знайдено' });
        }

        // If completed, update contractor completed_tasks
        if (status === 'completed') {
            await pool.query(
                'UPDATE contractors SET completed_tasks = completed_tasks + 1 WHERE id = $1',
                [result.rows[0].contractor_id]
            );
        }

        // Auto-escalation: if task becomes overdue, create escalation
        if (status === 'overdue') {
            await pool.query(
                `INSERT INTO contractor_escalations (contractor_id, task_id, reason, description, severity)
                 VALUES ($1, $2, 'overdue', 'Завдання прострочене', 'high')`,
                [result.rows[0].contractor_id, req.params.taskId]
            );
        }

        log.info(`Task ${req.params.taskId} status -> ${status}`);
        res.json({ success: true, task: result.rows[0] });
    } catch (err) {
        log.error('Update task status error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ============================================
// Leo v2: Ratings
// ============================================

// POST /api/contractors/:id/rate — rate a contractor (per-task or general)
router.post('/:id/rate', async (req, res) => {
    try {
        const { task_id, response_time_minutes, reliability_score, quality_score, was_ghost, comment } = req.body;

        if (!reliability_score && !quality_score && !was_ghost) {
            return res.status(400).json({ error: 'Потрібна хоча б одна оцінка' });
        }

        const result = await pool.query(
            `INSERT INTO contractor_ratings (contractor_id, task_id, response_time_minutes, reliability_score, quality_score, was_ghost, comment, rated_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
            [
                req.params.id, task_id || null,
                response_time_minutes || null,
                reliability_score || null, quality_score || null,
                was_ghost || false, comment || null,
                req.user?.username || 'system'
            ]
        );

        // Recalculate aggregated stats
        await recalculateContractorStats(req.params.id);

        log.info(`Contractor ${req.params.id} rated: reliability=${reliability_score}, quality=${quality_score}, ghost=${was_ghost}`);
        res.json({ success: true, rating: result.rows[0] });
    } catch (err) {
        log.error('Rate contractor error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/contractors/:id/ratings — contractor rating history
router.get('/:id/ratings', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT cr.*, ct.title as task_title
             FROM contractor_ratings cr
             LEFT JOIN contractor_tasks ct ON cr.task_id = ct.id
             WHERE cr.contractor_id = $1
             ORDER BY cr.created_at DESC LIMIT 50`,
            [req.params.id]
        );
        res.json(result.rows);
    } catch (err) {
        log.error('Get ratings error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ============================================
// Leo v2: Escalations
// ============================================

// POST /api/contractors/:id/escalations — create escalation
router.post('/:id/escalations', async (req, res) => {
    try {
        const { task_id, reason, description, severity } = req.body;
        const validReasons = ['no_response', 'late_delivery', 'quality_issue', 'overdue', 'ghosting', 'other'];
        if (!reason || !validReasons.includes(reason)) {
            return res.status(400).json({ error: `Невірна причина. Допустимі: ${validReasons.join(', ')}` });
        }

        const result = await pool.query(
            `INSERT INTO contractor_escalations (contractor_id, task_id, reason, description, severity)
             VALUES ($1, $2, $3, $4, $5) RETURNING *`,
            [req.params.id, task_id || null, reason, description || null, severity || 'medium']
        );

        // If ghosting — auto-mark was_ghost in rating
        if (reason === 'ghosting' && task_id) {
            await pool.query(
                `INSERT INTO contractor_ratings (contractor_id, task_id, was_ghost, comment, rated_by)
                 VALUES ($1, $2, true, 'Auto: ghosting escalation', 'system')`,
                [req.params.id, task_id]
            );
            await recalculateContractorStats(req.params.id);
        }

        log.info(`Escalation created for contractor ${req.params.id}: ${reason}`);
        res.json({ success: true, escalation: result.rows[0] });
    } catch (err) {
        log.error('Create escalation error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/contractors/:id/escalations — contractor escalations
router.get('/:id/escalations', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT ce.*, ct.title as task_title
             FROM contractor_escalations ce
             LEFT JOIN contractor_tasks ct ON ce.task_id = ct.id
             WHERE ce.contractor_id = $1
             ORDER BY ce.created_at DESC LIMIT 50`,
            [req.params.id]
        );
        res.json(result.rows);
    } catch (err) {
        log.error('Get escalations error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PUT /api/contractors/escalations/:escId/resolve — resolve escalation
router.put('/escalations/:escId/resolve', async (req, res) => {
    try {
        const { resolution_notes } = req.body;
        const result = await pool.query(
            `UPDATE contractor_escalations
             SET status = 'resolved', resolved_at = NOW(), resolved_by = $1, resolution_notes = $2
             WHERE id = $3 RETURNING *`,
            [req.user?.username || 'system', resolution_notes || null, req.params.escId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Ескалацію не знайдено' });
        }

        log.info(`Escalation ${req.params.escId} resolved`);
        res.json({ success: true, escalation: result.rows[0] });
    } catch (err) {
        log.error('Resolve escalation error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ============================================
// Helper: Recalculate contractor aggregate stats
// ============================================
async function recalculateContractorStats(contractorId) {
    try {
        const stats = await pool.query(
            `SELECT
                AVG(response_time_minutes) as avg_response,
                AVG(reliability_score) as avg_reliability,
                AVG(quality_score) as avg_quality,
                COUNT(*) FILTER (WHERE was_ghost) as ghost_count,
                COUNT(*) as total_ratings
             FROM contractor_ratings WHERE contractor_id = $1`,
            [contractorId]
        );
        const s = stats.rows[0];
        const ghostRate = s.total_ratings > 0 ? ((s.ghost_count / s.total_ratings) * 100) : 0;

        await pool.query(
            `UPDATE contractors SET
                avg_response_minutes = COALESCE($1, 0),
                avg_reliability = COALESCE($2, 0),
                avg_quality = COALESCE($3, 0),
                ghost_rate = $4,
                last_rated_at = NOW()
             WHERE id = $5`,
            [s.avg_response, s.avg_reliability, s.avg_quality, ghostRate, contractorId]
        );
    } catch (err) {
        log.error('Recalculate stats error', err);
    }
}

module.exports = router;
