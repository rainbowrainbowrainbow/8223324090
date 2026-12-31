/**
 * routes/procurement.js — Procurement planning API (v17.0)
 *
 * Shopping lists by department (animators, cleaning, cafe, tech, admin).
 * Integrated with warehouse stock for auto-suggestions and auto-restock.
 */
const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');

const { canUseAction, requireAction } = require('../middleware/auth');
const { allowAccountantPageRead } = require('../middleware/accountant-page-read');
const { installRevenueResponseShaper } = require('../services/revenueAccessPolicy');
const { requireLegacyBusinessSurface } = require('../services/legacyBusinessSurface');
const { DEFAULT_BUSINESS_CONTEXT } = require('../services/businessContext');
const approval = require('../services/suppliers/approval');
const { SupplierError, inTransaction, sendSupplierError } = require('../services/suppliers/errors');
const { userActor } = require('../services/suppliers/journal');
const money = require('../services/suppliers/money');
const orders = require('../services/suppliers/orders');
const { assertParkNumbers, ofPark, stockNotFound } = require('../services/suppliers/parkWarehouse');
const { departmentOf } = require('../services/suppliers/policy');
const { STATES, stateOf } = require('../services/suppliers/purchaseState');
const { PENDING_RECEIPT, STOCK_LINE, recalcTotals } = require('../services/suppliers/purchaseTotals');
const { stockFacts } = require('../services/suppliers/stockFacts');
const log = createLogger('Procurement');
const {
    buildHermesRequestHash, claimHermesIdempotencyKey, storeHermesIdempotencyResponse
} = require('../services/hermesIdempotency');

// RBAC: Procurement — management + admin only
router.use(requireLegacyBusinessSurface('contractors_procurement'));
router.use(requireAction('warehouse.procurement.manage'));
// An accountant whose page «Склад» is closed does not read it here either.
router.use(allowAccountantPageRead('/warehouse', (_req, _res, next) => next()));
const requireProcurementRevenue = requireAction('warehouse.procurement.prices');
router.use((req, res, next) => installRevenueResponseShaper(
    req,
    res,
    next,
    canUseAction(req.user, 'warehouse.procurement.prices')
));

// The people who wrote about a shortage see in the chat how its purchase goes.
router.use(require('../services/suppliers/chatCard').announceSaved);

// What has to be bought and the comparison of offers. Before `/:id`: a need is not a purchase.
router.use('/needs', require('./procurement-needs'));
// The approval and the order of one purchase.
router.use('/orders', require('./procurement-orders'));

function requireProcurementRevenueFieldWrite(req, res, next) {
    if (canUseAction(req.user, 'warehouse.procurement.prices')) return next();
    const protectedFields = ['estimatedPrice', 'actualPrice', 'finalPrice'];
    const hasProtectedField = protectedFields.some(field => Object.prototype.hasOwnProperty.call(req.body || {}, field));
    if (!hasProtectedField) return next();
    return res.status(403).json({ error: 'Insufficient permissions' });
}

const VALID_DEPARTMENTS = ['animators', 'admin', 'cafe', 'tech', 'cleaning', 'security'];
const VALID_STATUSES = ['draft', 'approved', 'in_progress', 'purchased', 'delivered', 'cancelled'];

// Department → Ukrainian labels
const DEPT_UK = {
    animators: 'Аніматорська',
    admin: 'Адміністрація',
    cafe: 'Кафе',
    tech: 'Техніка',
    cleaning: 'Хозка',
    security: 'Охорона'
};

const STATUS_UK = {
    draft: 'Чернетка',
    approved: 'Затверджено',
    in_progress: 'В процесі',
    purchased: 'Закуплено',
    delivered: 'Доставлено',
    cancelled: 'Скасовано'
};

function toOptionalInt(value) {
    if (value === undefined || value === null || value === '') return null;
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : null;
}

function procurementNumber(value, field, { min = 0, decimal = false } = {}) {
    const raw = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
    const valid = decimal ? /^\d+(?:[.,]\d{1,2})?$/.test(raw) : /^\d+$/.test(raw);
    const number = Number(raw.replace(',', '.'));
    if (!valid || number < min || number > 2147483647 || (decimal && Math.round(number) > 2147483647)) {
        const error = httpError(400, decimal ? 'Перевірте ціну. Дозволено до двох знаків після коми.'
            : min ? 'Кількість має бути додатним цілим числом.' : 'Вкажіть ціле невід’ємне число в допустимих межах.');
        error.field = field;
        throw error;
    }
    return number;
}

function procurementFailure(res, err) {
    if (err instanceof SupplierError) return sendSupplierError(res, err, log, 'Procurement error');
    const conflict = err.code === 'IDEMPOTENCY_KEY_CONFLICT' || err.code === 'IDEMPOTENCY_KEY_IN_PROGRESS';
    const status = conflict ? 409 : err.code === '22003' ? 400 : err.statusCode || 500;
    const error = conflict ? 'Ця дія вже оброблена з іншими даними. Оновіть закупівлю.'
        : err.code === '22003' ? 'Перевищено допустиму кількість або загальну суму.'
        : status === 500 ? 'Internal server error' : err.message;
    return res.status(status).json({ success: false, field: err.field, error });
}

const PROCUREMENT_SUBSTITUTION_SELECT = `(
    SELECT jsonb_build_object('id', s.id::text, 'state', s.state)
    FROM staff_substitutions s
    WHERE s.business_context = '${DEFAULT_BUSINESS_CONTEXT}'
      AND s.source_type = 'procurement' AND s.source_id = pl.id::text
      AND s.state <> 'cancelled'
    ORDER BY (s.state = 'active') DESC, s.work_date DESC, s.id DESC
    LIMIT 1
) AS substitution`;

function mapListRow(row) {
    return {
        id: row.id,
        title: row.title,
        department: row.department,
        departmentLabel: DEPT_UK[row.department] || row.department,
        status: row.status,
        statusLabel: STATUS_UK[row.status] || row.status,
        plannedDate: row.planned_date,
        totalEstimated: row.total_estimated,
        totalActual: row.total_actual,
        assignedTo: row.assigned_to,
        assignedName: row.assigned_name || null,
        ...(Object.hasOwn(row, 'substitution') ? { substitution: row.substitution } : {}),
        notes: row.notes,
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        itemCount: row.item_count !== undefined ? parseInt(row.item_count) : undefined,
        purchasedCount: row.purchased_count !== undefined ? parseInt(row.purchased_count) : undefined,
        targetLocationId: row.target_location_id || null,
        targetLocationName: row.target_location_name || null,
        contractorId: row.contractor_id || null,
        contractorName: row.contractor_name || null,
        contractorPhone: row.contractor_phone || null,
        contractorTelegramUsername: row.contractor_telegram_username || null,
        source: row.source || 'manual',
        orderedAt: row.ordered_at || null,
        ...approvalState(row)
    };
}

/** «Чекає погодження», «Погоджено»… A purchase made by the old rules keeps only its status. */
function approvalState(row) {
    const state = stateOf(row, row.approval, { received: Number(row.received_count) > 0 });
    return { requiresApproval: row.requires_approval === true, state, stateLabel: STATES[state] };
}

function mapItemRow(row) {
    return {
        id: row.id,
        listId: row.list_id,
        stockId: row.stock_id,
        name: row.name,
        quantity: row.quantity,
        unit: row.unit,
        estimatedPrice: row.estimated_price,
        // The exact price of the chosen offer; a price typed by hand has none.
        unitPrice: row.unit_price ?? null,
        offerId: row.offer_id ? Number(row.offer_id) : null,
        actualPrice: row.actual_price,
        isPurchased: row.is_purchased,
        notes: row.notes,
        note: row.note || row.notes || null,
        warehouseStockId: row.warehouse_stock_id || row.stock_id || null,
        contractorId: row.contractor_id || null,
        contractorName: row.contractor_name || null,
        contractorPhone: row.contractor_phone || null,
        contractorTelegramUsername: row.contractor_telegram_username || null,
        triggerSource: row.trigger_source || 'manual',
        receivedQuantity: row.received_quantity !== undefined ? Number(row.received_quantity || 0) : 0,
        finalPrice: row.final_price !== undefined ? Number(row.final_price || 0) : 0,
        receivedAt: row.received_at || null,
        targetLocationId: row.target_location_id || null,
        targetLocationName: row.target_location_name || null,
        createdAt: row.created_at,
        stockName: row.stock_name || null,
        stockQuantity: row.stock_quantity !== undefined ? row.stock_quantity : null,
        stockMinQuantity: row.stock_min_quantity !== undefined ? row.stock_min_quantity : null
    };
}

// ==========================================
// LISTS CRUD
// ==========================================

// GET /api/procurement — list all procurement lists
// POST /api/procurement/from-stock-item/:stockItemId - create low-stock procurement draft
router.post('/from-stock-item/:stockItemId', requireProcurementRevenue, async (req, res) => {
    const client = await pool.connect();
    try {
        const { stockItemId } = req.params;
        const stock = await client.query(`
            SELECT ws.*, wl.name AS location_name
            FROM warehouse_stock ws
            LEFT JOIN warehouse_locations wl ON wl.id = ws.location_id AND ${ofPark('wl')}
            WHERE ws.id = $1 AND ws.is_active = true AND ${ofPark('ws')}
        `, [toOptionalInt(stockItemId)]);
        if (!stock.rowCount) return res.status(404).json({ success: false, error: 'Stock item not found' });

        const item = stock.rows[0];
        const deficit = Math.max(Number(item.min_quantity || 0) - Number(item.quantity || 0), 1);
        const quantity = procurementNumber(req.body.quantity === undefined ? deficit : req.body.quantity, 'quantity', { min: 1 });
        const estimate = procurementNumber(item.purchase_unit_price ?? 0, 'estimatedPrice', { decimal: true });
        if (!Number.isInteger(estimate)) throw httpError(400, 'Планову ціну потрібно вказати у цілих гривнях.');
        const targetLocationId = toOptionalInt(req.body.targetLocationId) || item.location_id || null;
        const contractorId = toOptionalInt(req.body.contractorId) || item.preferred_contractor_id || null;
        const source = req.body.source === 'kitchen_tech_card' ? 'kitchen_tech_card' : 'low_stock';
        const sourceNote = source === 'kitchen_tech_card'
            ? `Kitchen tech-card demand: ${item.quantity}/${item.min_quantity}`
            : `Low stock draft: ${item.quantity}/${item.min_quantity}`;
        const today = new Date().toISOString().slice(0, 10);

        await client.query('BEGIN');
        await assertParkNumbers(client, { locations: [targetLocationId] });
        // A second press, or another person at the same moment, finds the purchase of the first one.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`procurement_from_stock:${item.id}`]);
        const facts = await stockFacts(client, item.id);
        const [already] = [...facts.orders.filter(line => !line.overdue), ...facts.drafts];
        if (already) {
            throw new SupplierError(409, 'purchase_exists', `Цей товар уже є в закупівлі №${already.listId} «${already.title}». Другу не створено.`, { purchaseId: already.listId });
        }
        const list = await client.query(`
            INSERT INTO procurement_lists (
                title, department, planned_date, notes, created_by,
                target_location_id, contractor_id, source, requires_approval
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)
            RETURNING *
        `, [
            source === 'kitchen_tech_card' ? `Кухонний попит: ${item.name}` : `Поповнення: ${item.name}`,
            departmentOf(item.category),
            today,
            sourceNote,
            req.user.username,
            targetLocationId,
            contractorId,
            source
        ]);

        const procItem = await client.query(`
            INSERT INTO procurement_items (
                list_id, stock_id, warehouse_stock_id, contractor_id, name,
                quantity, unit, estimated_price, notes, note, trigger_source
            )
            VALUES ($1,$2,$2,$3,$4,$5,$6,$7,$8,$8,$9)
            RETURNING *
        `, [
            list.rows[0].id,
            item.id,
            contractorId,
            item.name,
            quantity,
            item.unit,
            estimate,
            (req.body.notes || `Потрібно поповнити склад ${item.location_name || ''}`).trim(),
            source
        ]);

        await recalcTotals(list.rows[0].id, client);
        await client.query('COMMIT');
        res.status(201).json({
            success: true,
            list: mapListRow(list.rows[0]),
            item: mapItemRow(procItem.rows[0])
        });
    } catch (err) {
        await client.query('ROLLBACK');
        log.error('POST /from-stock-item error', err);
        return procurementFailure(res, err);
    } finally {
        client.release();
    }
});

router.get('/', async (req, res) => {
    try {
        const conditions = [];
        const params = [];
        let paramIdx = 1;

        if (req.query.department && VALID_DEPARTMENTS.includes(req.query.department)) {
            conditions.push(`pl.department = $${paramIdx++}`);
            params.push(req.query.department);
        }
        if (req.query.status && VALID_STATUSES.includes(req.query.status)) {
            conditions.push(`pl.status = $${paramIdx++}`);
            params.push(req.query.status);
        }
        // Exclude cancelled by default
        if (!req.query.all) {
            conditions.push(`pl.status != 'cancelled'`);
        }

        const where = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

        const result = await pool.query(`
            SELECT pl.*, s.name AS assigned_name,
                wl.name AS target_location_name,
                c.name AS contractor_name,
                c.phone AS contractor_phone,
                c.telegram_username AS contractor_telegram_username,
                ${PROCUREMENT_SUBSTITUTION_SELECT},
                ${approval.latestSql('pl.id')} AS approval,
                COUNT(pi.id) FILTER (WHERE COALESCE(pi.received_quantity, 0) > 0)::int AS received_count,
                COUNT(pi.id)::int AS item_count,
                COUNT(pi.id) FILTER (WHERE pi.is_purchased = true)::int AS purchased_count
            FROM procurement_lists pl
            LEFT JOIN staff s ON pl.assigned_to = s.id
            LEFT JOIN warehouse_locations wl ON wl.id = pl.target_location_id AND ${ofPark('wl')}
            LEFT JOIN contractors c ON c.id = pl.contractor_id
            LEFT JOIN procurement_items pi ON pi.list_id = pl.id
            ${where}
            GROUP BY pl.id, s.name, wl.name, c.name, c.phone, c.telegram_username
            ORDER BY
                CASE pl.status
                    WHEN 'in_progress' THEN 1
                    WHEN 'approved' THEN 2
                    WHEN 'draft' THEN 3
                    WHEN 'purchased' THEN 4
                    WHEN 'delivered' THEN 5
                    ELSE 6
                END,
                pl.updated_at DESC
        `, params);

        const totals = await orders.totalsOf(pool, result.rows.map(row => row.id));
        res.json({ lists: result.rows.map(row => ({ ...mapListRow(row), totalPrice: totals.get(row.id) || null })) });
    } catch (err) {
        log.error('GET / error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/export-xlsx', requireAction('export_data'), requireAction('warehouse.procurement.prices'), exportProcurementXlsx);

// GET /api/procurement/:id — get single list with items
router.get('/:id', async (req, res) => {
    try {
        const { id } = req.params;

        const listResult = await pool.query(`
            SELECT pl.*, s.name AS assigned_name,
                   wl.name AS target_location_name,
                   c.name AS contractor_name,
                   c.phone AS contractor_phone,
                   c.telegram_username AS contractor_telegram_username,
                   ${PROCUREMENT_SUBSTITUTION_SELECT},
                   ${approval.latestSql('pl.id')} AS approval,
                   (SELECT COUNT(*) FROM procurement_items got WHERE got.list_id = pl.id AND COALESCE(got.received_quantity, 0) > 0)::int AS received_count
            FROM procurement_lists pl
            LEFT JOIN staff s ON pl.assigned_to = s.id
            LEFT JOIN warehouse_locations wl ON wl.id = pl.target_location_id AND ${ofPark('wl')}
            LEFT JOIN contractors c ON c.id = pl.contractor_id
            WHERE pl.id = $1
        `, [id]);

        if (listResult.rows.length === 0) {
            return res.status(404).json({ error: 'Procurement list not found' });
        }

        const itemsResult = await pool.query(`
            SELECT pi.*, ws.name AS stock_name, ws.quantity AS stock_quantity,
                   ws.min_quantity AS stock_min_quantity,
                   COALESCE(pi.warehouse_stock_id, pi.stock_id) AS warehouse_stock_id,
                   c.name AS contractor_name,
                   c.phone AS contractor_phone,
                   c.telegram_username AS contractor_telegram_username,
                   COALESCE(pl.target_location_id, ws.location_id) AS target_location_id,
                   wl.name AS target_location_name
            FROM procurement_items pi
            JOIN procurement_lists pl ON pl.id = pi.list_id
            LEFT JOIN warehouse_stock ws ON COALESCE(pi.warehouse_stock_id, pi.stock_id) = ws.id AND ${ofPark('ws')}
            LEFT JOIN contractors c ON c.id = COALESCE(pi.contractor_id, pl.contractor_id)
            LEFT JOIN warehouse_locations wl ON wl.id = COALESCE(pl.target_location_id, ws.location_id) AND ${ofPark('wl')}
            WHERE pi.list_id = $1
            ORDER BY pi.is_purchased, pi.id
        `, [id]);

        res.json({
            ...mapListRow(listResult.rows[0]),
            items: itemsResult.rows.map(mapItemRow)
        });
    } catch (err) {
        log.error('GET /:id error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/procurement — create a new procurement list
router.post('/', async (req, res) => {
    try {
        const { title, department, plannedDate, assignedTo, notes, targetLocationId, contractorId, source } = req.body;

        if (!title || typeof title !== 'string' || title.trim().length === 0) {
            return res.status(400).json({ error: 'title is required' });
        }
        if (department && !VALID_DEPARTMENTS.includes(department)) {
            return res.status(400).json({ error: 'invalid department' });
        }
        await assertParkNumbers(pool, { locations: [toOptionalInt(targetLocationId)] });

        const result = await pool.query(`
            INSERT INTO procurement_lists (
                title, department, planned_date, assigned_to, notes, created_by,
                target_location_id, contractor_id, source, requires_approval
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true)
            RETURNING *
        `, [
            title.trim(), department || 'admin', plannedDate || null, assignedTo || null, notes || null, req.user.username,
            toOptionalInt(targetLocationId), toOptionalInt(contractorId), source || 'manual'
        ]);

        log.info(`Procurement list created: "${title}" by ${req.user.username}`);
        res.status(201).json({ success: true, list: mapListRow(result.rows[0]) });
    } catch (err) {
        log.error('POST / error', err);
        return procurementFailure(res, err);
    }
});

// PUT /api/procurement/:id — update a procurement list
router.put('/:id', async (req, res) => {
    const client = await pool.connect();
    try {
        const { id } = req.params;
        const { title, department, status, plannedDate, assignedTo, notes, targetLocationId, contractorId, source } = req.body;

        if (department && !VALID_DEPARTMENTS.includes(department)) {
            return res.status(400).json({ error: 'invalid department' });
        }
        if (status && !VALID_STATUSES.includes(status)) {
            return res.status(400).json({ error: 'invalid status' });
        }

        // Serialize a manual status update with receipt, completion and item edits.
        await client.query('BEGIN');
        const locked = await orders.lockPurchase(client, id);
        orders.assertMaySetStatus(locked, status);
        const movesSupplier = contractorId !== undefined && toOptionalInt(contractorId) !== locked.contractor_id;
        const edits = [title, department, plannedDate, assignedTo, notes, targetLocationId, contractorId, source].some(value => value !== undefined);
        if (edits) orders.assertMayEdit(locked, { material: movesSupplier });
        const cur = (await client.query('SELECT * FROM procurement_lists WHERE id = $1', [id])).rows[0];
        if (orders.isClosed(locked)) {
            // The same status once more, for example a second press: nothing to write.
            await client.query('COMMIT');
            return res.json({ success: true, list: mapListRow(cur) });
        }
        if (targetLocationId !== undefined) await assertParkNumbers(client, { locations: [toOptionalInt(targetLocationId)] });
        if (status === 'delivered') {
            const pending = await client.query(
                `SELECT 1 FROM procurement_items WHERE list_id = $1 AND ${PENDING_RECEIPT} LIMIT 1`, [id]
            );
            if (pending.rowCount) throw httpError(409, 'Спочатку прийміть залишок на склад.');
        }
        const result = await client.query(`
            UPDATE procurement_lists SET
                title = $1, department = $2, status = $3,
                planned_date = $4, assigned_to = $5, notes = $6,
                target_location_id = $7, contractor_id = $8, source = $9,
                updated_at = NOW()
            WHERE id = $10 RETURNING *
        `, [
            (title || cur.title).trim(),
            department || cur.department,
            status || cur.status,
            plannedDate !== undefined ? plannedDate : cur.planned_date,
            assignedTo !== undefined ? assignedTo : cur.assigned_to,
            notes !== undefined ? notes : cur.notes,
            targetLocationId !== undefined ? toOptionalInt(targetLocationId) : cur.target_location_id,
            contractorId !== undefined ? toOptionalInt(contractorId) : cur.contractor_id,
            source || cur.source || 'manual',
            id
        ]);
        const actor = userActor(req.user);
        if (status === 'cancelled' && cur.status !== 'cancelled') await orders.afterCancel(client, id, actor);
        else if (status === 'draft' && cur.status === 'approved') await orders.withdraw(client, id, 'Повернули до чернетки.');
        else await orders.changed(client, id, actor);
        if (result.rows[0].status === 'delivered' && cur.status !== 'delivered') await orders.afterReceipt(client, id, { actor });

        await client.query('COMMIT');
        log.info(`Procurement list updated: #${id} by ${req.user.username}`);
        res.json({ success: true, list: mapListRow(result.rows[0]) });
    } catch (err) {
        await client.query('ROLLBACK');
        log.error('PUT /:id error', err);
        return procurementFailure(res, err);
    } finally {
        client.release();
    }
});

// DELETE /api/procurement/:id — cancel (soft-delete) a procurement list
router.delete('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        await inTransaction(pool, async client => {
            const list = await orders.lockPurchase(client, id);
            if (list.status === 'cancelled') return;
            orders.assertMaySetStatus(list, 'cancelled');
            await client.query("UPDATE procurement_lists SET status = 'cancelled', updated_at = NOW() WHERE id = $1", [id]);
            await orders.afterCancel(client, id, userActor(req.user));
        });
        log.info(`Procurement list cancelled: #${id} by ${req.user.username}`);
        res.json({ success: true });
    } catch (err) {
        log.error('DELETE /:id error', err);
        return procurementFailure(res, err);
    }
});

// ==========================================
// ITEMS CRUD
// ==========================================

// POST /api/procurement/:id/items — add item to list
router.post('/:id/items', requireProcurementRevenueFieldWrite, async (req, res) => {
    const client = await pool.connect();
    try {
        const { id } = req.params;
        const {
            name, stockId, warehouseStockId, contractorId, quantity, unit,
            estimatedPrice, notes, note, triggerSource
        } = req.body;

        if (quantity !== undefined) procurementNumber(quantity, 'quantity', { min: 1 });
        if (estimatedPrice !== undefined) procurementNumber(estimatedPrice, 'estimatedPrice');
        await client.query('BEGIN');
        orders.assertMayEdit(await orders.lockPurchase(client, id), { material: true });
        if (!name || typeof name !== 'string' || name.trim().length === 0) {
            throw httpError(400, 'name is required');
        }
        await assertParkNumbers(client, { stock: [toOptionalInt(stockId), toOptionalInt(warehouseStockId)] });

        const result = await client.query(`
            INSERT INTO procurement_items (
                list_id, stock_id, warehouse_stock_id, contractor_id, name, quantity,
                unit, estimated_price, notes, note, trigger_source
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            RETURNING *
        `, [
            id,
            toOptionalInt(stockId || warehouseStockId),
            toOptionalInt(warehouseStockId || stockId),
            toOptionalInt(contractorId),
            name.trim(),
            quantity === undefined ? 1 : quantity,
            unit || 'шт',
            estimatedPrice === undefined ? 0 : estimatedPrice,
            notes || null,
            note || notes || null,
            triggerSource || 'manual'
        ]);

        // Recalculate total estimated
        await recalcTotals(id, client);
        await orders.changed(client, id, userActor(req.user));
        await client.query('COMMIT');

        res.status(201).json({ success: true, item: mapItemRow(result.rows[0]) });
    } catch (err) {
        await client.query('ROLLBACK');
        log.error('POST /:id/items error', err);
        return procurementFailure(res, err);
    } finally {
        client.release();
    }
});

// PUT /api/procurement/:id/items/:itemId — update item
router.put('/:id/items/:itemId', requireProcurementRevenue, async (req, res) => {
    const client = await pool.connect();
    try {
        const { id, itemId } = req.params;
        const {
            name, quantity, unit, estimatedPrice, actualPrice, isPurchased,
            notes, note, contractorId, warehouseStockId, stockId
        } = req.body;

        if (quantity !== undefined) procurementNumber(quantity, 'quantity', { min: 1 });
        if (estimatedPrice !== undefined) procurementNumber(estimatedPrice, 'estimatedPrice');
        if (actualPrice !== undefined && actualPrice !== null) procurementNumber(actualPrice, 'actualPrice');
        await client.query('BEGIN');
        const list = await orders.lockPurchase(client, id);
        const existing = await client.query(
            'SELECT * FROM procurement_items WHERE id = $1 AND list_id = $2 FOR UPDATE', [itemId, id]
        );
        if (existing.rows.length === 0) {
            throw httpError(404, 'Item not found');
        }

        const cur = existing.rows[0];
        const ordered = quantity !== undefined ? Number(quantity) : Number(cur.quantity);
        const received = Number(cur.received_quantity ?? 0);
        const changedOrder = ordered !== Number(cur.quantity);
        if (ordered < received) {
            throw httpError(409, 'Кількість менша за вже отриману.');
        }
        await assertParkNumbers(client, { stock: [toOptionalInt(stockId), toOptionalInt(warehouseStockId)] });
        // What an approval covers, besides the quantity.
        const agreed = {
            name: (name || cur.name).trim(),
            unit: unit || cur.unit,
            estimated_price: estimatedPrice !== undefined ? estimatedPrice : cur.estimated_price,
            contractor_id: contractorId !== undefined ? toOptionalInt(contractorId) : cur.contractor_id,
            warehouse_stock_id: (warehouseStockId !== undefined || stockId !== undefined) ? toOptionalInt(warehouseStockId || stockId) : cur.warehouse_stock_id,
            stock_id: (stockId !== undefined || warehouseStockId !== undefined) ? toOptionalInt(stockId || warehouseStockId) : cur.stock_id
        };
        const same = column => String(agreed[column] ?? '') === String(cur[column] ?? '');
        orders.assertMayEdit(list, {
            spends: (isPurchased === true && !cur.is_purchased) || (Number(actualPrice) > 0 && Number(actualPrice) !== Number(cur.actual_price)),
            material: ordered > Number(cur.quantity) || !Object.keys(agreed).every(same)
        });
        const result = await client.query(`
            UPDATE procurement_items SET
                name = $1, quantity = $2, unit = $3,
                estimated_price = $4, actual_price = $5,
                is_purchased = $6, notes = $7, note = $8,
                contractor_id = $9, warehouse_stock_id = $10, stock_id = $11,
                unit_price = CASE WHEN $13 THEN unit_price END
            WHERE id = $12 RETURNING *
        `, [
            agreed.name,
            quantity !== undefined ? quantity : cur.quantity,
            agreed.unit,
            agreed.estimated_price,
            actualPrice !== undefined ? actualPrice : cur.actual_price,
            received > 0 && changedOrder ? ordered === received
                : (isPurchased !== undefined ? isPurchased : cur.is_purchased),
            notes !== undefined ? notes : cur.notes,
            note !== undefined ? note : cur.note,
            agreed.contractor_id,
            agreed.warehouse_stock_id,
            agreed.stock_id,
            itemId,
            same('estimated_price')
        ]);

        const settle = changedOrder && ordered === received;
        await recalcTotals(id, client, { settle });
        const actor = userActor(req.user);
        await orders.changed(client, id, actor);
        if (settle) await orders.afterReceipt(client, id, { actor });
        await client.query('COMMIT');

        res.json({ success: true, item: mapItemRow(result.rows[0]) });
    } catch (err) {
        await client.query('ROLLBACK');
        log.error('PUT /:id/items/:itemId error', err);
        return procurementFailure(res, err);
    } finally {
        client.release();
    }
});

// DELETE /api/procurement/:id/items/:itemId — remove item
router.delete('/:id/items/:itemId', requireProcurementRevenue, async (req, res) => {
    const client = await pool.connect();
    try {
        const { id, itemId } = req.params;
        await client.query('BEGIN');
        orders.assertMayEdit(await orders.lockPurchase(client, id), { material: true });
        const result = await client.query(
            'DELETE FROM procurement_items WHERE id = $1 AND list_id = $2 RETURNING id', [itemId, id]
        );
        if (result.rows.length === 0) {
            throw httpError(404, 'Item not found');
        }
        await recalcTotals(id, client);
        await orders.changed(client, id, userActor(req.user));
        await client.query('COMMIT');
        res.json({ success: true });
    } catch (err) {
        await client.query('ROLLBACK');
        log.error('DELETE /:id/items/:itemId error', err);
        return procurementFailure(res, err);
    } finally {
        client.release();
    }
});

// ==========================================
// STATUS ACTIONS
// ==========================================

// POST /api/procurement/:id/complete — mark as purchased + auto-restock warehouse
// POST /api/procurement/:id/items/:itemId/receive - receive item into a concrete warehouse location
router.post('/:id/items/:itemId/receive', requireProcurementRevenue, requireProcurementRevenueFieldWrite, async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { id, itemId } = req.params;
        const body = req.body || {};
        const operationId = body.operationId ?? req.get('Idempotency-Key');
        let claim;
        if (operationId !== undefined) {
            if (typeof operationId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(operationId)) {
                throw httpError(400, 'Некоректний ідентифікатор приймання.');
            }
            claim = {
                pool: client,
                integrationId: 'procurement-receipt',
                idempotencyKey: operationId,
                requestHash: buildHermesRequestHash({
                    path: '/procurement/' + id + '/items/' + itemId + '/receive',
                    body: { actor: req.user.id ?? req.user.username, input: body }
                })
            };
            const prior = await claimHermesIdempotencyKey(claim);
            if (prior.state === 'replay') {
                await client.query('COMMIT');
                return res.json({ ...prior.record.response_body, replayed: true });
            }
        }
        const list = await orders.lockPurchase(client, id);
        await orders.beginReceipt(client, list);
        const actor = userActor(req.user);
        const { orderedStockId, ...result } = await receiveProcurementItem(client, id, itemId, body, req.user.username);
        const [newPrice = null] = await orders.noteReceipt(client, list, { actor, received: [receiptLine(result, orderedStockId)] });
        await recalcTotals(id, client, { settle: true });
        await orders.afterReceipt(client, id, { actor });
        const response = { success: true, ...result, supplierPrice: newPrice };
        if (claim && !await storeHermesIdempotencyResponse({
            ...claim, responseStatus: 200, responseBody: response
        })) throw new Error('Receipt confirmation could not be saved');
        await client.query('COMMIT');
        res.json(response);
    } catch (err) {
        await client.query('ROLLBACK');
        log.error('POST /:id/items/:itemId/receive error', err);
        return procurementFailure(res, err);
    } finally {
        client.release();
    }
});

router.post('/:id/complete', requireProcurementRevenue, async (req, res) => {
    const client = await pool.connect();
    try {
        const { id } = req.params;

        await client.query('BEGIN');

        const list = await orders.lockPurchase(client, id);
        if (list.status === 'delivered') {
            await client.query('COMMIT');
            return res.json({ success: true, restockedCount: 0 });
        }
        await orders.beginReceipt(client, list);

        // A manual purchase without a stock link counts towards the purchase total only.
        await client.query(
            `UPDATE procurement_items SET is_purchased = true
             WHERE list_id = $1 AND NOT COALESCE(is_purchased, false)
               AND COALESCE(NULLIF(trigger_source, ''), 'manual') = 'manual'
               AND NOT ${STOCK_LINE}`, [id]
        );
        const items = await client.query(
            `SELECT id, quantity, received_quantity, is_purchased, ${PENDING_RECEIPT} AS pending_receipt
             FROM procurement_items WHERE list_id = $1 ORDER BY id FOR UPDATE`, [id]
        );

        // Receive each open item into its target warehouse location.
        let restockedCount = 0;
        const received = [];
        for (const item of items.rows) {
            const remaining = Number(item.quantity) - Number(item.received_quantity ?? 0);
            if (remaining > 0 && (item.pending_receipt || !item.is_purchased)) {
                const { orderedStockId, ...result } = await receiveProcurementItem(client, id, item.id, { receivedQty: remaining }, req.user.username);
                received.push(receiptLine(result, orderedStockId));
                restockedCount++;
            }
        }

        const actor = userActor(req.user);
        await orders.noteReceipt(client, list, { actor, received });
        await recalcTotals(id, client);
        // Update list status
        await client.query(
            `UPDATE procurement_lists SET status = 'delivered', updated_at = NOW() WHERE id = $1`,
            [id]
        );
        await orders.afterReceipt(client, id, { actor });

        await client.query('COMMIT');

        log.info(`Procurement #${id} completed: ${restockedCount} items restocked by ${req.user.username}`);
        res.json({ success: true, restockedCount });
    } catch (err) {
        await client.query('ROLLBACK');
        log.error('POST /:id/complete error', err);
        return procurementFailure(res, err);
    } finally {
        client.release();
    }
});

// ==========================================
// SUGGESTIONS
// ==========================================

// GET /api/procurement/suggestions — suggest items from warehouse with low stock
router.get('/suggestions/low-stock', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT ws.id, ws.name, ws.category, ws.quantity, ws.min_quantity, ws.unit,
                   ws.location_id, wl.name AS location_name,
                   ws.preferred_contractor_id, c.name AS preferred_contractor_name,
                   ws.purchase_unit_price,
                   EXISTS (
                       SELECT 1 FROM procurement_items pi JOIN procurement_lists pl ON pl.id = pi.list_id
                       WHERE COALESCE(pi.warehouse_stock_id, pi.stock_id) = ws.id AND pl.status NOT IN ('delivered', 'cancelled')
                         AND COALESCE(pi.received_quantity, 0) < pi.quantity
                   ) AS in_purchase,
                   COALESCE(kitchen.linked_menu_count, 0) AS linked_menu_count,
                   kitchen.linked_menu_items,
                   COALESCE(kitchen.base_menu_usage, 0) AS base_menu_usage
            FROM warehouse_stock ws
            LEFT JOIN warehouse_locations wl ON wl.id = ws.location_id AND ${ofPark('wl')}
            LEFT JOIN contractors c ON c.id = ws.preferred_contractor_id
            LEFT JOIN LATERAL (
                SELECT
                    COUNT(DISTINCT p.id)::int AS linked_menu_count,
                    STRING_AGG(DISTINCT p.name, ', ' ORDER BY p.name) AS linked_menu_items,
                    COALESCE(SUM(psr.quantity), 0)::int AS base_menu_usage
                FROM product_stock_requirements psr
                JOIN products p ON p.id = psr.product_id
                WHERE psr.stock_id = ws.id AND ${ofPark('p')}
                  AND COALESCE(p.domain, 'program') = 'kitchen'
                  AND p.kitchen_type = 'menu'
                  AND COALESCE(p.tech_card_mode, 'simple') = 'detailed'
                  AND COALESCE(p.is_active, true) = true
            ) kitchen ON true
            WHERE ws.is_active = true AND ws.quantity <= ws.min_quantity AND ${ofPark('ws')}
            ORDER BY (ws.min_quantity - ws.quantity) DESC, ws.category, ws.name
        `);

        // What somebody already buys is not offered again: a second press of «Авто з нестач» used to make the same purchases twice.
        const missing = result.rows.filter(r => !r.in_purchase);
        res.json({
            inPurchases: result.rows.length - missing.length,
            suggestions: missing.map(r => ({
                stockId: r.id,
                name: r.name,
                category: r.category,
                currentQuantity: r.quantity,
                minQuantity: r.min_quantity,
                deficit: r.min_quantity - r.quantity,
                unit: r.unit,
                suggestedDepartment: departmentOf(r.category),
                targetLocationId: r.location_id || null,
                targetLocationName: r.location_name || null,
                contractorId: r.preferred_contractor_id || null,
                contractorName: r.preferred_contractor_name || null,
                estimatedPrice: r.purchase_unit_price || 0,
                source: Number(r.linked_menu_count || 0) > 0 ? 'kitchen_tech_card' : 'low_stock',
                linkedMenuCount: Number(r.linked_menu_count || 0),
                linkedMenuItems: r.linked_menu_items || null,
                baseMenuUsage: Number(r.base_menu_usage || 0)
            }))
        });
    } catch (err) {
        log.error('GET /suggestions/low-stock error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/procurement/suggestions/kitchen-demand — warehouse-linked menu ingredient pressure
router.get('/suggestions/kitchen-demand', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT ws.id, ws.name, ws.category, ws.quantity, ws.min_quantity, ws.unit,
                   ws.location_id, wl.name AS location_name,
                   ws.preferred_contractor_id, c.name AS preferred_contractor_name,
                   ws.purchase_unit_price,
                   kitchen.linked_menu_count,
                   kitchen.linked_menu_items,
                   kitchen.base_menu_usage
            FROM warehouse_stock ws
            LEFT JOIN warehouse_locations wl ON wl.id = ws.location_id AND ${ofPark('wl')}
            LEFT JOIN contractors c ON c.id = ws.preferred_contractor_id
            JOIN LATERAL (
                SELECT
                    COUNT(DISTINCT p.id)::int AS linked_menu_count,
                    STRING_AGG(DISTINCT p.name, ', ' ORDER BY p.name) AS linked_menu_items,
                    COALESCE(SUM(psr.quantity), 0)::int AS base_menu_usage
                FROM product_stock_requirements psr
                JOIN products p ON p.id = psr.product_id
                WHERE psr.stock_id = ws.id AND ${ofPark('p')}
                  AND COALESCE(p.domain, 'program') = 'kitchen'
                  AND p.kitchen_type = 'menu'
                  AND COALESCE(p.tech_card_mode, 'simple') = 'detailed'
                  AND COALESCE(p.is_active, true) = true
            ) kitchen ON kitchen.linked_menu_count > 0
            WHERE ws.is_active = true AND ${ofPark('ws')}
            ORDER BY
                CASE WHEN ws.quantity <= ws.min_quantity THEN 0 ELSE 1 END,
                (ws.quantity - ws.min_quantity),
                kitchen.linked_menu_count DESC,
                ws.name
            LIMIT 30
        `);

        res.json({
            suggestions: result.rows.map(r => ({
                stockId: r.id,
                name: r.name,
                category: r.category,
                currentQuantity: r.quantity,
                minQuantity: r.min_quantity,
                deficit: Math.max(Number(r.min_quantity || 0) - Number(r.quantity || 0), 0),
                unit: r.unit,
                suggestedDepartment: r.category === 'food' ? 'cafe' : 'admin',
                targetLocationId: r.location_id || null,
                targetLocationName: r.location_name || null,
                contractorId: r.preferred_contractor_id || null,
                contractorName: r.preferred_contractor_name || null,
                estimatedPrice: r.purchase_unit_price || 0,
                source: 'kitchen_tech_card',
                linkedMenuCount: Number(r.linked_menu_count || 0),
                linkedMenuItems: r.linked_menu_items || null,
                baseMenuUsage: Number(r.base_menu_usage || 0),
                isLowStock: Number(r.quantity || 0) <= Number(r.min_quantity || 0)
            }))
        });
    } catch (err) {
        log.error('GET /suggestions/kitchen-demand error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// EXCEL EXPORT
// ==========================================

async function exportProcurementXlsx(req, res) {
    try {
        const conditions = [];
        const params = [];
        let paramIdx = 1;

        if (req.query.department && VALID_DEPARTMENTS.includes(req.query.department)) {
            conditions.push(`pl.department = $${paramIdx++}`);
            params.push(req.query.department);
        }
        if (req.query.status && VALID_STATUSES.includes(req.query.status)) {
            conditions.push(`pl.status = $${paramIdx++}`);
            params.push(req.query.status);
        }

        const where = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

        const result = await pool.query(`
            SELECT pl.title, pl.department, pl.status, pl.planned_date,
                   pi.name AS item_name, pi.quantity, pi.unit,
                   COALESCE(pi.unit_price, pi.estimated_price) AS estimated_price, pi.actual_price, pi.is_purchased,
                   s.name AS assigned_name
            FROM procurement_lists pl
            JOIN procurement_items pi ON pi.list_id = pl.id
            LEFT JOIN staff s ON pl.assigned_to = s.id
            ${where}
            ORDER BY pl.id, pi.id
        `, params);

        const ExcelJS = require('exceljs');
        const workbook = new ExcelJS.Workbook();
        workbook.creator = 'Event Genix';
        const sheet = workbook.addWorksheet('Закупки');

        sheet.columns = [
            { header: 'Список', key: 'list', width: 25 },
            { header: 'Відділ', key: 'dept', width: 16 },
            { header: 'Статус', key: 'status', width: 14 },
            { header: 'Дата', key: 'date', width: 14 },
            { header: 'Позиція', key: 'item', width: 25 },
            { header: 'К-сть', key: 'qty', width: 8 },
            { header: 'Од.', key: 'unit', width: 8 },
            { header: 'Оцінка (₴)', key: 'estimated', width: 14 },
            { header: 'Факт (₴)', key: 'actual', width: 14 },
            { header: 'Куплено', key: 'purchased', width: 10 },
            { header: 'Відповідальний', key: 'assigned', width: 18 }
        ];

        sheet.getRow(1).font = { bold: true };
        sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8E8E8' } };

        for (const r of result.rows) {
            sheet.addRow({
                list: r.title,
                dept: DEPT_UK[r.department] || r.department,
                status: STATUS_UK[r.status] || r.status,
                date: r.planned_date || '',
                item: r.item_name,
                qty: r.quantity,
                unit: r.unit,
                estimated: r.estimated_price === null ? null : Number(r.estimated_price),
                actual: r.actual_price || '',
                purchased: r.is_purchased ? 'Так' : 'Ні',
                assigned: r.assigned_name || ''
            });
        }

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="procurement.xlsx"');
        await workbook.xlsx.write(res);
        res.end();
    } catch (err) {
        log.error('GET /export-xlsx error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
}

// ==========================================
// HELPERS
// ==========================================

function httpError(statusCode, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}

async function resolveDefaultLocationId(client) {
    const result = await client.query(
        `SELECT wl.id FROM warehouse_locations wl
         WHERE wl.slug = 'office' AND wl.is_active = true AND ${ofPark('wl')}
         LIMIT 1`
    );
    return result.rows[0]?.id || null;
}

async function ensureReceiptStock(client, item, locationId, username) {
    let stockId = toOptionalInt(item.warehouse_stock_id || item.stock_id);
    if (!stockId) {
        const created = await client.query(
            `INSERT INTO warehouse_stock (
                name, category, quantity, min_quantity, unit, notes, is_active,
                updated_by, location_id, preferred_contractor_id, purchase_unit_price,
                is_procured_externally
             )
             VALUES ($1, 'consumable', 0, 0, $2, $3, true, $4, $5, $6, $7, true)
             RETURNING *`,
            [
                item.name,
                item.unit || 'шт',
                item.note || item.notes || null,
                username,
                locationId,
                item.contractor_id || item.list_contractor_id || null,
                item.estimated_price || 0
            ]
        );
        return created.rows[0];
    }

    const stock = await client.query(`SELECT ws.* FROM warehouse_stock ws WHERE ws.id = $1 AND ${ofPark('ws')} FOR UPDATE`, [stockId]);
    const row = stock.rows[0];
    if (item.selectedExistingStock && (!row?.is_active || row.unit !== item.unit
        || !row.location_id || String(row.location_id) !== String(locationId))) {
        throw httpError(409, 'Товар або локацію змінено. Оберіть товар повторно.');
    }
    if (!row) throw stockNotFound();
    if (!row.location_id && locationId) {
        const updated = await client.query(
            `UPDATE warehouse_stock SET location_id = $1, updated_at = NOW(), updated_by = $2 WHERE id = $3 RETURNING *`,
            [locationId, username, row.id]
        );
        return updated.rows[0];
    }

    if (locationId && row.location_id && String(row.location_id) !== String(locationId)) {
        const sibling = await client.query(
            `SELECT ws.* FROM warehouse_stock ws
             WHERE ws.is_active = true
               AND ws.location_id = $1
               AND ws.name = $2
               AND ws.category = $3
               AND ws.unit = $4
               AND COALESCE(ws.owner, 'park') = COALESCE($5, 'park')
               AND ${ofPark('ws')}
             LIMIT 1 FOR UPDATE`,
            [locationId, row.name, row.category, row.unit, row.owner || 'park']
        );
        if (sibling.rowCount) return sibling.rows[0];

        const cloned = await client.query(
            `INSERT INTO warehouse_stock (
                name, category, quantity, min_quantity, unit, notes, is_active,
                updated_by, owner, location_id, preferred_contractor_id,
                purchase_unit_price, sku, is_procured_externally
             )
             VALUES ($1,$2,0,$3,$4,$5,true,$6,$7,$8,$9,$10,$11,$12)
             RETURNING *`,
            [
                row.name, row.category, row.min_quantity, row.unit, row.notes,
                username, row.owner || 'park', locationId, row.preferred_contractor_id || null,
                row.purchase_unit_price || 0, row.sku || null, row.is_procured_externally === true
            ]
        );
        return cloned.rows[0];
    }

    return row;
}

/** A receipt never swaps what was bought: a line that has its item or its supplier takes no other one. */
function assertSameGoods(item, body) {
    const other = (known, value) => value !== undefined && value !== null && value !== '' && toOptionalInt(value) !== known;
    const stockId = item.warehouse_stock_id || item.stock_id;
    if (stockId && (other(stockId, body.warehouseStockId) || other(stockId, body.stockId))) {
        throw new SupplierError(409, 'other_item', 'У закупівлі інший товар. Оновіть закупівлю й прийміть саме його.');
    }
    const contractorId = item.contractor_id || item.list_contractor_id;
    if ((contractorId || item.requires_approval) && other(contractorId, body.contractorId)) {
        throw new SupplierError(409, 'other_supplier', 'У закупівлі інший постачальник. Оновіть закупівлю.');
    }
}

async function receiveProcurementItem(client, listId, itemId, body = {}, username = 'system') {
    const itemResult = await client.query(`
        SELECT pi.*, pl.title AS list_title, pl.target_location_id, pl.contractor_id AS list_contractor_id, pl.requires_approval, so.kind AS offer_kind,
               ws.location_id AS shelf_id
        FROM procurement_items pi
        JOIN procurement_lists pl ON pl.id = pi.list_id
        LEFT JOIN supplier_offers so ON so.id = pi.offer_id
        LEFT JOIN warehouse_stock ws ON ws.id = COALESCE(pi.warehouse_stock_id, pi.stock_id) AND ${ofPark('ws')}
        WHERE pi.id = $1 AND pi.list_id = $2
        FOR UPDATE OF pi
    `, [itemId, listId]);
    if (!itemResult.rowCount) throw httpError(404, 'Procurement item not found');

    const item = itemResult.rows[0];
    if (item.offer_kind === 'service') throw new SupplierError(409, 'service_not_received', 'Це послуга, на склад її не приймають. Натисніть «Завершити», коли роботу виконано.');
    const receivedQty = procurementNumber(body.receivedQty === undefined ? body.receivedQuantity : body.receivedQty,
        'receivedQty', { min: 1 });
    if (body.receivedQuantity !== undefined && procurementNumber(body.receivedQuantity, 'receivedQuantity', { min: 1 }) !== receivedQty) {
        throw httpError(400, 'Кількості приймання суперечать одна одній.');
    }
    assertSameGoods(item, body);
    const received = Number(item.received_quantity ?? 0);
    if (body.expectedReceivedQuantity !== undefined
        && procurementNumber(body.expectedReceivedQuantity, 'expectedReceivedQuantity') !== received) {
        throw httpError(409, 'Позицію вже змінено. Оновіть закупівлю.');
    }
    if (receivedQty > Number(item.quantity) - received) {
        throw httpError(409, 'Кількість перевищує неотриманий залишок позиції.');
    }
    // Without a price of its own a part costs what was approved, whatever an earlier part has cost.
    const agreedPrice = money.twoDigits(item.unit_price ?? item.estimated_price ?? 0);
    const priorPrice = received > 0 ? item.final_price : null;
    const finalPrice = procurementNumber(body.finalPrice === undefined
        ? item.requires_approval ? agreedPrice : priorPrice ?? item.actual_price ?? agreedPrice : body.finalPrice,
    'finalPrice', { decimal: true });

    // Without a place in the purchase the goods go where this item already lies, not to a second row of it in the office.
    const requestedLocationId = toOptionalInt(body.locationId) || item.target_location_id || item.shelf_id || null;
    const locationId = requestedLocationId || await resolveDefaultLocationId(client);
    // The picker must never fall back to creating a new SKU or a location sibling.
    const selectedExistingStock = body.selectExistingStock === true;
    if (selectedExistingStock && (!toOptionalInt(body.warehouseStockId)
        || item.warehouse_stock_id || item.stock_id || received > 0
        || (item.target_location_id && String(item.target_location_id) !== String(locationId)))) {
        throw httpError(409, 'Позицію змінено. Оновіть закупівлю та оберіть товар повторно.');
    }
    // The place of a chosen item is compared with the item itself.
    if (!selectedExistingStock) await assertParkNumbers(client, { locations: [locationId] });
    const stock = await ensureReceiptStock(client, {
        ...item,
        selectedExistingStock,
        warehouse_stock_id: body.warehouseStockId || item.warehouse_stock_id,
        stock_id: body.stockId || item.stock_id
    }, locationId, username);

    if (Number(stock.quantity) + receivedQty > 2147483647) {
        throw httpError(409, 'Залишок складу перевищить допустиму межу.');
    }
    const contractorId = toOptionalInt(body.contractorId) || item.contractor_id || item.list_contractor_id || null;

    const updatedStock = await client.query(
        `UPDATE warehouse_stock
         SET quantity = quantity + $1,
             purchase_unit_price = CASE WHEN $2::numeric > 0 THEN $2::numeric ELSE purchase_unit_price END,
             preferred_contractor_id = COALESCE(preferred_contractor_id, $3),
             updated_at = NOW(),
             updated_by = $4
         WHERE id = $5
         RETURNING *`,
        [receivedQty, finalPrice, contractorId, username, stock.id]
    );

    await client.query(
        `INSERT INTO warehouse_stock_movements (
            warehouse_stock_id, movement_type, from_location_id, to_location_id,
            quantity, reason, related_procurement_item_id, created_by
         )
         VALUES ($1, 'receipt', NULL, $2, $3, $4, $5, $6)`,
        [stock.id, locationId, receivedQty, `Закупка #${listId}: ${item.list_title}`, item.id, username]
    );

    await client.query(
        `INSERT INTO warehouse_history (stock_id, change, reason, created_by)
         VALUES ($1, $2, $3, $4)`,
        [stock.id, receivedQty, `Закупка #${listId}: ${item.list_title}`, username]
    );

    const updatedItem = await client.query(
        `UPDATE procurement_items
         SET stock_id = $1,
             warehouse_stock_id = $1,
             contractor_id = COALESCE(contractor_id, $2),
             is_purchased = (is_purchased OR COALESCE(received_quantity, 0) + $3 >= quantity),
             received_quantity = COALESCE(received_quantity, 0) + $3,
             final_price = $4::numeric,
             actual_price = ROUND($4::numeric)::int,
             received_at = NOW()
         WHERE id = $5
         RETURNING *`,
        [stock.id, contractorId, receivedQty, finalPrice, item.id]
    );

    if (contractorId) {
        await client.query(
            `INSERT INTO contractor_stock_links (
                contractor_id, warehouse_stock_id, last_price, is_primary, notes, updated_at
             )
             VALUES ($1, $2, $3, true, $4, NOW())
             ON CONFLICT (contractor_id, warehouse_stock_id) DO UPDATE SET
                last_price = EXCLUDED.last_price,
                is_primary = true,
                notes = COALESCE(contractor_stock_links.notes, EXCLUDED.notes),
                updated_at = NOW()`,
            [contractorId, stock.id, finalPrice, `Остання закупка #${listId}`]
        );
        await client.query(
            `UPDATE contractors
             SET last_ordered_at = NOW(),
                 last_order_price = $1,
                 last_order_item_summary = $2,
                 updated_at = NOW()
             WHERE id = $3`,
            [finalPrice, item.name, contractorId]
        );
    }

    return {
        item: mapItemRow(updatedItem.rows[0]),
        stock: updatedStock.rows[0],
        receivedQuantity: receivedQty,
        targetLocationId: locationId,
        // The goods may land on another shelf, under another number; the price belongs to the item that was ordered.
        orderedStockId: selectedExistingStock ? stock.id : item.warehouse_stock_id || item.stock_id || stock.id
    };
}

/** One line for the story of the purchase: what has arrived and for how much. */
function receiptLine({ item, receivedQuantity }, stockItemId) {
    return { itemId: item.id, stockItemId, name: item.name, quantity: receivedQuantity, unit: item.unit, price: item.finalPrice, left: Number(item.quantity) - item.receivedQuantity };
}

module.exports = router;
