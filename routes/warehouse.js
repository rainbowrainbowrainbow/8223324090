/**
 * routes/warehouse.js — Warehouse stock management API
 */
const router = require('express').Router();
const { pool } = require('../db');
const { authenticateToken, canUseAction, requirePageCapability } = require('../middleware/auth');
const { requireParkRecords } = require('../middleware/businessScopeGuard');
const { createLogger } = require('../utils/logger');
const { installRevenueResponseShaper } = require('../services/revenueAccessPolicy');
const costumeInventory = require('../services/costumeInventory');
const warehousePhotoIntake = require('../services/warehousePhotoIntake');
const { loadPinataServicePages } = require('../services/bookingPinataCatalog');
const {
    DEFAULT_BUSINESS_CONTEXT,
    businessContextFromRequest,
    requireBusinessContext
} = require('../services/businessContext');

const log = createLogger('Warehouse');

// v39.8: Security — require authentication for all warehouse endpoints
router.use(authenticateToken);
router.use((req, res, next) => installRevenueResponseShaper(
    req,
    res,
    next,
    canUseAction(req.user, 'view_revenue')
));
function requireWarehouseRevenueFieldWrite(req, res, next) {
    if (canUseAction(req.user, 'view_revenue') || !Object.prototype.hasOwnProperty.call(req.body || {}, 'purchaseUnitPrice')) return next();
    return res.status(403).json({ error: 'Insufficient permissions' });
}
function hasExplicitWarehousePhotoIntakePrice(body = {}) {
    const submittedDraft = body?.draft || body || {};
    return Boolean(
        submittedDraft
        && typeof submittedDraft === 'object'
        && Object.prototype.hasOwnProperty.call(submittedDraft, 'price')
    );
}
function requireWarehousePhotoIntakeRevenueWrite(req, res, next) {
    if (canUseAction(req.user, 'view_revenue') || !hasExplicitWarehousePhotoIntakePrice(req.body || {})) return next();
    return res.status(403).json({ error: 'Insufficient permissions' });
}
// v40: Validate :id param is numeric
router.param('id', (req, res, next, val) => { if (val && !/^\d+$/.test(val)) return res.status(400).json({ error: 'Invalid ID format' }); next(); });

// AC-23: warehouse management follows the /warehouse page capability, so an explicit
// page allow/deny reaches the API. The page presets of the accountant and the art director are read-only: they buy
// (/api/procurement), the list of stock is kept by others.
const requireWarehouseManage = requirePageCapability('/warehouse', { readOnlyRoles: ['accountant', 'art_director'] });
const VALID_CATEGORIES = ['consumable', 'craft', 'props', 'food', 'decor', 'prizes', 'office', 'tech', 'pinata'];
const VALID_UNITS = ['шт', 'пара', 'рул', 'уп', 'кг', 'л', 'м', 'компл', 'набір'];
const VALID_OWNERS = ['park', 'dar', 'shared'];
const BUSINESS_SQL_DEFAULT = `'${DEFAULT_BUSINESS_CONTEXT}'`;

async function loadBookingPinataCatalog() {
    const [items, prices] = await Promise.all([
        pool.query(`SELECT id, name, price, subcategory, image_url, extra_data
                    FROM catalog_items
                    WHERE catalog_id = 'pinyata' AND status = 'active'
                    ORDER BY id`),
        loadPinataServicePages(pool)
    ]);
    const models = items.rows.map(item => ({
        id: item.id,
        number: String(item.extra_data?.catalog_number ?? ''),
        title: item.extra_data?.model_name || item.name,
        type: item.subcategory,
        salePrice: Number(item.price),
        imageUrl: item.image_url
    })).filter(model => /^5\d{2}$/.test(model.number)
        && model.number !== '535'
        && model.salePrice > 0);
    return {
        models: models.sort((left, right) => Number(left.number) - Number(right.number)),
        ...prices
    };
}

function requestWarehouseBusinessContext(req, res) {
    const context = businessContextFromRequest(req);
    if (!requireBusinessContext(req, res, context)) return null;
    return context;
}

function businessScopeSql(alias = '', paramRef = '$1') {
    const column = alias ? `${alias}.business_context` : 'business_context';
    return `COALESCE(${column}, ${BUSINESS_SQL_DEFAULT}) = ${paramRef}`;
}

// Contractors carry no business, so they belong to Park: the stock of another company neither accepts nor shows them.
const PARK_CONTRACTOR_JOIN = `LEFT JOIN contractors c ON c.id = ws.preferred_contractor_id AND ${businessScopeSql('ws', BUSINESS_SQL_DEFAULT)}`;

// Map DB row to API response (snake_case -> camelCase)
function mapStockRow(row) {
    return {
        id: row.id,
        name: row.name,
        category: row.category,
        quantity: row.quantity,
        minQuantity: row.min_quantity,
        unit: row.unit,
        notes: row.notes,
        isActive: row.is_active,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        updatedBy: row.updated_by,
        businessContext: row.business_context || DEFAULT_BUSINESS_CONTEXT,
        owner: row.owner || 'park',
        locationId: row.location_id || null,
        locationName: row.location_name || null,
        locationSlug: row.location_slug || null,
        preferredContractorId: (row.business_context || DEFAULT_BUSINESS_CONTEXT) === DEFAULT_BUSINESS_CONTEXT ? row.preferred_contractor_id || null : null,
        preferredContractorName: row.preferred_contractor_name || null,
        purchaseUnitPrice: row.purchase_unit_price !== undefined ? Number(row.purchase_unit_price || 0) : 0,
        sku: row.sku || null,
        isProcuredExternally: row.is_procured_externally === true,
        lastOrderPrice: row.last_order_price !== undefined ? Number(row.last_order_price || 0) : 0,
        lastOrderedAt: row.last_ordered_at || null
    };
}

function mapHistoryRow(row) {
    return {
        id: row.id,
        stockId: row.stock_id,
        change: row.change,
        reason: row.reason,
        createdBy: row.created_by,
        createdAt: row.created_at,
        stockName: row.stock_name || null
    };
}

// Validate stock item fields
function validateStock(body) {
    const errors = [];
    if (!body.name || typeof body.name !== 'string' || body.name.trim().length === 0 || body.name.length > 255) {
        errors.push('name is required (max 255 chars)');
    }
    if (body.category && !VALID_CATEGORIES.includes(body.category)) {
        errors.push('invalid category');
    }
    if (body.quantity !== undefined && (typeof body.quantity !== 'number' || body.quantity < 0 || body.quantity > 2147483647 || !Number.isInteger(body.quantity))) {
        errors.push('quantity must be a non-negative integer');
    }
    if (body.minQuantity !== undefined && (typeof body.minQuantity !== 'number' || body.minQuantity < 0 || body.minQuantity > 2147483647 || !Number.isInteger(body.minQuantity))) {
        errors.push('minQuantity must be a non-negative integer');
    }
    if (toOptionalMoney(body.purchaseUnitPrice) === null) {
        errors.push('Перевірте закупівельну ціну. Дозволено до двох знаків після коми.');
    }
    if (body.unit && !VALID_UNITS.includes(body.unit)) {
        errors.push('invalid unit');
    }
    if (body.owner && !VALID_OWNERS.includes(body.owner)) {
        errors.push('invalid owner');
    }
    return errors;
}

function toOptionalInt(value) {
    if (value === undefined || value === null || value === '') return null;
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : null;
}

function toOptionalMoney(value) {
    if (value === undefined || value === null || value === '') return 0;
    const raw = typeof value === 'string' ? value.trim().replace(',', '.') : typeof value === 'number' ? String(value) : '';
    if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) return null;
    const n = Number(raw);
    return n <= 9999999999.99 ? n : null;
}

function normalizeComparableText(value, maxLength = 255) {
    return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase().slice(0, maxLength);
}

function cleanLocationText(value, maxLength = 120) {
    if (value === undefined || value === null) return '';
    return String(value).trim().replace(/\s+/g, ' ').slice(0, maxLength);
}

function cleanLocationDescription(value) {
    if (value === undefined || value === null) return '';
    return String(value).trim().replace(/\s+/g, ' ').slice(0, 800);
}

function toLocationSortOrder(value) {
    if (value === undefined || value === null || value === '') return 100;
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 && n <= 9999 ? n : null;
}

function makeLocationSlug(name) {
    const base = cleanLocationText(name, 80)
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 64);
    return base || `warehouse_${Date.now().toString(36)}`;
}

async function uniqueLocationSlug(client, name) {
    const base = makeLocationSlug(name);
    for (let i = 0; i < 50; i++) {
        const candidate = i === 0 ? base : `${base}_${i}`.slice(0, 80);
        const exists = await client.query('SELECT id FROM warehouse_locations WHERE slug = $1 LIMIT 1', [candidate]);
        if (!exists.rowCount) return candidate;
    }
    return `${base.slice(0, 63)}_${Date.now().toString(36)}`.slice(0, 80);
}

function validateLocationPayload(body = {}) {
    const errors = [];
    const name = cleanLocationText(body.name, 120);
    const description = cleanLocationDescription(body.description);
    const sortOrder = toLocationSortOrder(body.sortOrder ?? body.sort_order);

    if (!name) errors.push('name is required');
    if (sortOrder === null) errors.push('sortOrder must be an integer from 0 to 9999');

    return { errors, location: { name, description, sortOrder: sortOrder ?? 100 } };
}

async function findDuplicateLocationName(name, businessContext = DEFAULT_BUSINESS_CONTEXT, excludeId = null) {
    const params = [businessContext, normalizeComparableText(name, 120)];
    let query = `
        SELECT id
        FROM warehouse_locations
        WHERE is_active = true
          AND ${businessScopeSql('', '$1')}
          AND regexp_replace(lower(trim(name)), '[[:space:]]+', ' ', 'g') = $2
    `;
    if (excludeId) {
        params.push(excludeId);
        query += ` AND id <> $${params.length}`;
    }
    query += ' LIMIT 1';
    const result = await pool.query(query, params);
    return result.rows[0] || null;
}

// Who supplies an item is chosen by those who buy (docs/access-decisions/ACCESS-2026-12-31-procurement-roles.md).
function maySetSupplier(user, chosen, saved = null) {
    return (chosen || null) === (saved || null) || canUseAction(user, 'warehouse.procurement.manage');
}
const SUPPLIER_REFUSED = { success: false, field: 'preferredContractorId', error: 'Постачальника товару змінює той, хто веде закупівлі.' };

async function validateWarehouseReferences(locationId, preferredContractorId, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const errors = [];
    if (locationId) {
        const location = await pool.query(
            `SELECT id FROM warehouse_locations WHERE id = $1 AND is_active = true AND ${businessScopeSql('', '$2')}`,
            [locationId, businessContext]
        );
        if (!location.rowCount) errors.push('locationId does not point to an active warehouse location');
    }
    if (preferredContractorId) {
        const contractor = businessContext === DEFAULT_BUSINESS_CONTEXT && await pool.query(
            'SELECT id FROM contractors WHERE id = $1 AND is_active = true',
            [preferredContractorId]
        );
        if (!contractor?.rowCount) errors.push('preferredContractorId does not point to an active contractor');
    }
    return errors;
}

function stockIdentityFromPayload({ name, category = 'consumable', unit = 'шт', owner = 'park', locationId = null }) {
    return {
        name,
        normalizedName: normalizeComparableText(name, 255),
        category,
        unit,
        owner: owner || 'park',
        locationId: toOptionalInt(locationId)
    };
}

function stockIdentityChanged(existing, nextIdentity) {
    if (!existing) return true;
    return normalizeComparableText(existing.name, 255) !== nextIdentity.normalizedName
        || String(existing.category || 'consumable') !== String(nextIdentity.category || 'consumable')
        || String(existing.unit || 'шт') !== String(nextIdentity.unit || 'шт')
        || String(existing.owner || 'park') !== String(nextIdentity.owner || 'park')
        || String(existing.location_id || '') !== String(nextIdentity.locationId || '');
}

async function findDuplicateWarehouseStock(identity, excludeId = null) {
    const params = [
        identity.businessContext || DEFAULT_BUSINESS_CONTEXT,
        identity.normalizedName,
        identity.category || 'consumable',
        identity.unit || 'шт',
        identity.owner || 'park',
        identity.locationId
    ];
    let query = `
        SELECT id
        FROM warehouse_stock
        WHERE is_active = true
          AND ${businessScopeSql('', '$1')}
          AND regexp_replace(lower(trim(name)), '[[:space:]]+', ' ', 'g') = $2
          AND category = $3
          AND unit = $4
          AND COALESCE(owner, 'park') = $5
          AND location_id IS NOT DISTINCT FROM $6
    `;
    if (excludeId) {
        params.push(excludeId);
        query += ` AND id <> $${params.length}`;
    }
    query += ' LIMIT 1';
    const result = await pool.query(query, params);
    return result.rows[0] || null;
}

function mapLocationRow(row) {
    return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        businessContext: row.business_context || DEFAULT_BUSINESS_CONTEXT,
        description: row.description,
        sortOrder: row.sort_order,
        isActive: row.is_active !== false,
        itemsCount: Number(row.items_count || 0),
        lowStockCount: Number(row.low_stock_count || 0),
        totalUnits: Number(row.total_units || 0),
        lastMovementAt: row.last_movement_at || null,
        updatedAt: row.updated_at || null
    };
}

function locationSummaryQuery(whereClause = 'l.is_active = true') {
    return `
        SELECT
            l.id,
            l.slug,
            l.name,
            l.business_context,
            l.description,
            l.sort_order,
            l.is_active,
            l.updated_at,
            COUNT(DISTINCT ws.id) FILTER (WHERE ws.is_active = true)::int AS items_count,
            COUNT(DISTINCT ws.id) FILTER (WHERE ws.is_active = true AND ws.quantity <= ws.min_quantity)::int AS low_stock_count,
            COALESCE(SUM(ws.quantity) FILTER (WHERE ws.is_active = true), 0)::numeric AS total_units,
            (
                SELECT MAX(m.created_at)
                FROM warehouse_stock_movements m
                WHERE ${businessScopeSql('m', '$1')}
                  AND (m.to_location_id = l.id OR m.from_location_id = l.id)
            ) AS last_movement_at
        FROM warehouse_locations l
        LEFT JOIN warehouse_stock ws ON ws.location_id = l.id AND ${businessScopeSql('ws', '$1')}
        WHERE ${whereClause} AND ${businessScopeSql('l', '$1')}
        GROUP BY l.id
        ORDER BY l.sort_order, l.name
    `;
}

async function getLocationSummaryById(locationId, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const result = await pool.query(locationSummaryQuery('l.id = $2'), [businessContext, locationId]);
    return result.rows[0] ? mapLocationRow(result.rows[0]) : null;
}

// v32.1: Alias /items → / for frontend compatibility
router.get('/items', (req, res, next) => {
    req.url = '/';
    next();
});

// GET /api/warehouse/locations - active physical warehouse locations
router.get('/locations', async (req, res) => {
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const includeInactive = req.query.all === 'true';
        const result = await pool.query(locationSummaryQuery(includeInactive ? 'true' : 'l.is_active = true'), [businessContext]);
        res.json({ success: true, locations: result.rows.map(mapLocationRow) });
    } catch (err) {
        log.error('Locations list error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// POST /api/warehouse/locations - create a physical warehouse location
router.post('/locations', requireWarehouseManage, async (req, res) => {
    const client = await pool.connect();
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const { errors, location } = validateLocationPayload(req.body || {});
        if (errors.length) return res.status(400).json({ success: false, error: errors.join('; ') });
        const duplicate = await findDuplicateLocationName(location.name, businessContext);
        if (duplicate) return res.status(409).json({ success: false, error: 'Warehouse location with this name already exists' });

        const slug = await uniqueLocationSlug(client, location.name);
        const result = await client.query(
            `INSERT INTO warehouse_locations (slug, business_context, name, description, sort_order, is_active, updated_at)
             VALUES ($1, $2, $3, $4, $5, true, NOW())
             RETURNING *`,
            [slug, businessContext, location.name, location.description || null, location.sortOrder]
        );
        log.info(`Warehouse location created: "${location.name}" by ${req.user.username}`);
        res.status(201).json({ success: true, location: mapLocationRow(result.rows[0]) });
    } catch (err) {
        log.error('Create warehouse location error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// PUT /api/warehouse/locations/:id - update location name/description/order
router.put('/locations/:id', requireWarehouseManage, async (req, res) => {
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const { errors, location } = validateLocationPayload(req.body || {});
        if (errors.length) return res.status(400).json({ success: false, error: errors.join('; ') });
        const existing = await pool.query(
            `SELECT id, name FROM warehouse_locations WHERE id = $1 AND is_active = true AND ${businessScopeSql('', '$2')}`,
            [req.params.id, businessContext]
        );
        if (!existing.rowCount) return res.status(404).json({ success: false, error: 'Location not found' });
        if (normalizeComparableText(existing.rows[0].name, 120) !== normalizeComparableText(location.name, 120)) {
            const duplicate = await findDuplicateLocationName(location.name, businessContext, req.params.id);
            if (duplicate) return res.status(409).json({ success: false, error: 'Warehouse location with this name already exists' });
        }

        const result = await pool.query(
            `UPDATE warehouse_locations
             SET name = $1, description = $2, sort_order = $3, updated_at = NOW()
             WHERE id = $4 AND is_active = true AND ${businessScopeSql('', '$5')}
             RETURNING id`,
            [location.name, location.description || null, location.sortOrder, req.params.id, businessContext]
        );

        const updated = await getLocationSummaryById(req.params.id, businessContext);
        log.info(`Warehouse location updated: #${req.params.id} by ${req.user.username}`);
        res.json({ success: true, location: updated });
    } catch (err) {
        log.error('Update warehouse location error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// DELETE /api/warehouse/locations/:id - archive an empty location safely
router.delete('/locations/:id', requireWarehouseManage, async (req, res) => {
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const activeStock = await pool.query(
            `SELECT COUNT(*)::int AS active_stock_count
             FROM warehouse_stock
             WHERE location_id = $1 AND is_active = true AND ${businessScopeSql('', '$2')}`,
            [req.params.id, businessContext]
        );
        const activeStockCount = Number(activeStock.rows[0]?.active_stock_count || 0);
        if (activeStockCount > 0) {
            return res.status(409).json({
                success: false,
                error: 'Location has active stock. Move or archive stock items before archiving this location.',
                activeStockCount
            });
        }

        const result = await pool.query(
            `UPDATE warehouse_locations
             SET is_active = false, updated_at = NOW()
             WHERE id = $1 AND is_active = true AND ${businessScopeSql('', '$2')}
             RETURNING *`,
            [req.params.id, businessContext]
        );
        if (!result.rowCount) return res.status(404).json({ success: false, error: 'Location not found' });

        log.info(`Warehouse location archived: #${req.params.id} by ${req.user.username}`);
        res.json({ success: true, location: mapLocationRow(result.rows[0]) });
    } catch (err) {
        log.error('Archive warehouse location error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// GET /api/warehouse/locations-summary - physical warehouse cards
router.get('/locations-summary', async (req, res) => {
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const result = await pool.query(locationSummaryQuery('l.is_active = true'), [businessContext]);
        res.json({ success: true, locations: result.rows.map(mapLocationRow) });
    } catch (err) {
        log.error('Locations summary error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// GET /api/warehouse — List all stock items
router.get('/', async (req, res) => {
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const conditions = [businessScopeSql('ws', '$1'), 'ws.is_active = true'];
        const params = [businessContext];
        let paramIdx = 2;

        if (req.query.category) {
            conditions.push(`ws.category = $${paramIdx++}`);
            params.push(req.query.category);
        }
        const search = req.query.search || req.query.q;
        if (search) {
            conditions.push(`(
                ws.name ILIKE $${paramIdx}
                OR COALESCE(ws.notes, '') ILIKE $${paramIdx}
                OR COALESCE(ws.sku, '') ILIKE $${paramIdx}
                OR COALESCE(wl.name, '') ILIKE $${paramIdx}
                OR COALESCE(c.name, '') ILIKE $${paramIdx}
            )`);
            params.push(`%${search}%`);
            paramIdx++;
        }
        if (req.query.low_stock === 'true') {
            conditions.push('ws.quantity <= ws.min_quantity');
        }
        if (req.query.owner) {
            if (!VALID_OWNERS.includes(req.query.owner)) {
                return res.status(400).json({ success: false, error: 'invalid owner' });
            }
            conditions.push(`COALESCE(ws.owner, 'park') = $${paramIdx++}`);
            params.push(req.query.owner);
        }
        if (req.query.locationId) {
            conditions.push(`ws.location_id = $${paramIdx++}`);
            params.push(req.query.locationId);
        }
        if (req.query.all === 'true') {
            const activeIndex = conditions.indexOf('ws.is_active = true');
            if (activeIndex !== -1) conditions.splice(activeIndex, 1);
        }

        const where = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

        // v32.1: Ensure table exists before querying
        try {
            await pool.query(`CREATE TABLE IF NOT EXISTS warehouse_stock (
                id SERIAL PRIMARY KEY, name VARCHAR(255) NOT NULL,
                category VARCHAR(50) NOT NULL DEFAULT 'consumable',
                quantity INTEGER NOT NULL DEFAULT 0, min_quantity INTEGER NOT NULL DEFAULT 0,
                unit VARCHAR(30) NOT NULL DEFAULT 'шт', notes TEXT,
                is_active BOOLEAN DEFAULT TRUE,
                created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW(),
                updated_by VARCHAR(100)
            )`);
        } catch (e) { /* table already exists */ }

        const result = await pool.query(
            `SELECT
                ws.*,
                wl.name AS location_name,
                wl.slug AS location_slug,
                c.name AS preferred_contractor_name,
                c.last_order_price,
                c.last_ordered_at
             FROM warehouse_stock ws
             LEFT JOIN warehouse_locations wl ON wl.id = ws.location_id
             ${PARK_CONTRACTOR_JOIN}
             ${where}
             ORDER BY wl.sort_order NULLS LAST, ws.category, ws.sort_order NULLS LAST, ws.name`,
            params
        );

        // Count low stock items
        const lowStockResult = await pool.query(
            `SELECT COUNT(*)
             FROM warehouse_stock ws
             LEFT JOIN warehouse_locations wl ON wl.id = ws.location_id
             ${PARK_CONTRACTOR_JOIN}
             ${where ? where + ' AND' : 'WHERE'} ws.quantity <= ws.min_quantity`,
            params
        );

        res.json({
            success: true,
            items: result.rows.map(mapStockRow),
            lowStockCount: parseInt(lowStockResult.rows[0].count),
            warehouseMode: {
                source: 'warehouse_stock.location_id',
                dimensions: 'warehouse_locations',
                transferSemantics: 'warehouse_stock_movements'
            }
        });
    } catch (err) {
        log.error('List warehouse stock error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// GET /api/warehouse/history — Recent history across all items
router.get('/history', async (req, res) => {
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const limit = Math.min(parseInt(req.query.limit) || 50, 200);
        const offset = parseInt(req.query.offset) || 0;
        const result = await pool.query(
            `SELECT h.*, s.name AS stock_name
             FROM warehouse_history h
             JOIN warehouse_stock s ON s.id = h.stock_id
             WHERE ${businessScopeSql('h', '$1')}
             ORDER BY h.created_at DESC
             LIMIT $2 OFFSET $3`,
            [businessContext, limit, offset]
        );
        const countResult = await pool.query(`SELECT COUNT(*) FROM warehouse_history h WHERE ${businessScopeSql('h', '$1')}`, [businessContext]);
        res.json({
            items: result.rows.map(mapHistoryRow),
            total: parseInt(countResult.rows[0].count)
        });
    } catch (err) {
        log.error('Get warehouse history error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ─── Pinata Status & Designs (v33.5) ─────────────────────────
// GET /api/warehouse/pinata-status
router.get('/pinata-status', async (req, res) => {
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const [stock, upcoming, designs, bookingCatalog] = await Promise.all([
            pool.query(
                `SELECT ws.id, ws.name, ws.quantity, ws.min_quantity, ws.unit,
                        ws.location_id, wl.name AS location_name
                 FROM warehouse_stock ws
                 LEFT JOIN warehouse_locations wl ON wl.id = ws.location_id
                 WHERE ws.linked_product_type = 'pinata_filler'
                   AND ws.is_active = true
                   AND ${businessScopeSql('ws', '$1')}
                   AND (
                        ws.location_id = (SELECT id FROM warehouse_locations WHERE slug = 'animators_room' LIMIT 1)
                        OR ws.location_id IS NULL
                   )
                 ORDER BY ws.name`,
                [businessContext]
            ),
            pool.query(
                `SELECT id, date, time, pinata_filler, pinata_number, pinata_filler_number, group_name
                 FROM bookings
                 WHERE pinata_filler IS NOT NULL
                   AND pinata_filler != ''
                   AND COALESCE(business_context, ${BUSINESS_SQL_DEFAULT}) = $1
                   AND COALESCE(pinata_mode, 'park') = 'park'
                   AND date::date >= CURRENT_DATE
                   AND date::date <= CURRENT_DATE + INTERVAL '14 days'
                   AND status != 'cancelled'
                 ORDER BY date, time`,
                [businessContext]
            ),
            pool.query('SELECT * FROM pinata_designs WHERE is_active = true AND $1::boolean ORDER BY name',
                [businessContext === DEFAULT_BUSINESS_CONTEXT]),
            businessContext === DEFAULT_BUSINESS_CONTEXT ? loadBookingPinataCatalog() : null
        ]);
        const needed   = upcoming.rowCount;
        const minStock = stock.rows.length
            ? Math.min(...stock.rows.map(s => s.quantity))
            : 0;
        const hasEnough = minStock >= needed;
        res.json({
            success: true,
            stock: stock.rows,
            upcomingCount: needed,
            upcomingList: upcoming.rows,
            designs: designs.rows,
            bookingCatalog,
            hasEnough,
            alert: !hasEnough || stock.rows.some(s => s.quantity <= s.min_quantity)
        });
    } catch (err) {
        log.error('GET /pinata-status', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// GET /api/warehouse/pinata-designs
router.use('/pinata-designs', requireParkRecords({
    emptyRead: req => (req.path === '/' ? { success: true, designs: [] } : undefined)
}));

router.get('/pinata-designs', async (req, res) => {
    try {
        const r = await pool.query('SELECT * FROM pinata_designs WHERE is_active = true ORDER BY name');
        res.json({ success: true, designs: r.rows });
    } catch (err) { res.status(500).json({ success: false, error: 'Internal server error' }); }
});

// POST /api/warehouse/pinata-designs
router.post('/pinata-designs', requireWarehouseManage, async (req, res) => {
    try {
        const { name, printsQty, imageUrl } = req.body;
        if (!name?.trim()) return res.status(400).json({ error: 'name required' });
        const r = await pool.query(
            `INSERT INTO pinata_designs (name, prints_qty, image_url) VALUES ($1, $2, $3) RETURNING *`,
            [name.trim(), printsQty || 0, imageUrl || null]
        );
        res.json({ success: true, design: r.rows[0] });
    } catch (err) { res.status(500).json({ success: false, error: 'Internal server error' }); }
});

// PATCH /api/warehouse/pinata-designs/:id
router.patch('/pinata-designs/:id', requireWarehouseManage, async (req, res) => {
    try {
        const { printsQty, name, imageUrl, isActive } = req.body;
        const sets = ['updated_at = NOW()'], vals = [];
        let idx = 1;
        if (name !== undefined)      { sets.push(`name = $${idx++}`);       vals.push(name); }
        if (printsQty !== undefined) { sets.push(`prints_qty = $${idx++}`); vals.push(printsQty); }
        if (imageUrl !== undefined)  { sets.push(`image_url = $${idx++}`);  vals.push(imageUrl); }
        if (isActive !== undefined)  { sets.push(`is_active = $${idx++}`);  vals.push(isActive === true || isActive === 'true'); }
        vals.push(req.params.id);
        const r = await pool.query(
            `UPDATE pinata_designs SET ${sets.join(', ')} WHERE id = $${idx} RETURNING *`, vals
        );
        if (!r.rowCount) return res.status(404).json({ error: 'Not found' });
        res.json({ success: true, design: r.rows[0] });
    } catch (err) { res.status(500).json({ success: false, error: 'Internal server error' }); }
});

// GET /api/warehouse/categories — List unique categories
// Intake drafts have no durable business owner; membership access cannot safely
// authorize them until that independent Telegram workflow has been migrated.
router.use('/photo-intake', (req, res, next) => {
    const businessContext = requestWarehouseBusinessContext(req, res);
    if (!businessContext) return;
    if (req.user?.businessMembershipAccess?.membershipEnabled || businessContext !== DEFAULT_BUSINESS_CONTEXT) {
        return res.status(403).json({
            success: false,
            code: 'warehouse_photo_intake_not_migrated',
            error: 'Photo intake has no business ownership and is unavailable for this business access mode'
        });
    }
    req.warehousePhotoIntakeBusinessContext = businessContext;
    next();
});

function sendWarehousePhotoIntakeAccessError(res, error) {
    const code = error?.code || error?.error;
    if (!['warehouse_photo_intake_not_migrated', 'warehouse_photo_intake_scope_unavailable'].includes(code)) return false;
    res.status(error.status || 403).json({ success: false, code, error: error.message || code });
    return true;
}

// GET /api/warehouse/photo-intake/status - Telegram photo intake readiness
router.get('/photo-intake/status', requireWarehouseManage, async (req, res) => {
    try {
        const status = await warehousePhotoIntake.getIntakeStatus({ businessContext: req.warehousePhotoIntakeBusinessContext });
        res.json({ success: true, status });
    } catch (err) {
        if (sendWarehousePhotoIntakeAccessError(res, err)) return;
        log.error('Warehouse photo intake status error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// GET /api/warehouse/photo-intake - recent Telegram photo intake queue
router.get('/photo-intake', requireWarehouseManage, async (req, res) => {
    try {
        const items = await warehousePhotoIntake.listIntakes({
            businessContext: req.warehousePhotoIntakeBusinessContext,
            status: req.query.status || 'all',
            limit: req.query.limit || 30
        });
        res.json({ success: true, items });
    } catch (err) {
        if (sendWarehousePhotoIntakeAccessError(res, err)) return;
        log.error('Warehouse photo intake list error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// GET /api/warehouse/photo-intake/:id - single Telegram photo intake detail
router.get('/photo-intake/:id', requireWarehouseManage, async (req, res) => {
    try {
        const item = await warehousePhotoIntake.getIntake(req.params.id, { businessContext: req.warehousePhotoIntakeBusinessContext });
        if (!item) return res.status(404).json({ success: false, error: 'intake_not_found' });
        res.json({ success: true, item });
    } catch (err) {
        if (sendWarehousePhotoIntakeAccessError(res, err)) return;
        log.error('Warehouse photo intake detail error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// POST /api/warehouse/photo-intake/:id/confirm - write reviewed draft into warehouse truth
router.post('/photo-intake/:id/confirm', requireWarehouseManage, requireWarehousePhotoIntakeRevenueWrite, async (req, res) => {
    try {
        const result = await warehousePhotoIntake.confirmIntake(req.params.id, {
            businessContext: req.warehousePhotoIntakeBusinessContext,
            actor: req.user?.username || req.user?.name || 'crm',
            draft: req.body?.draft || req.body || {},
            warehouseStockId: req.body?.warehouseStockId || req.body?.stockId || null,
            allowRevenueWrite: canUseAction(req.user, 'view_revenue')
        });
        if (sendWarehousePhotoIntakeAccessError(res, result)) return;
        if (!result.success) return res.status(result.status || 400).json(result);
        res.json(result);
    } catch (err) {
        if (sendWarehousePhotoIntakeAccessError(res, err)) return;
        log.error('Warehouse photo intake confirm error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// POST /api/warehouse/photo-intake/:id/cancel - cancel a Telegram photo intake draft
router.post('/photo-intake/:id/cancel', requireWarehouseManage, async (req, res) => {
    try {
        const result = await warehousePhotoIntake.cancelIntake(req.params.id, {
            businessContext: req.warehousePhotoIntakeBusinessContext,
            actor: req.user?.username || req.user?.name || 'crm',
            notes: req.body?.notes || null
        });
        if (sendWarehousePhotoIntakeAccessError(res, result)) return;
        if (!result.success) return res.status(result.status || 400).json(result);
        res.json(result);
    } catch (err) {
        if (sendWarehousePhotoIntakeAccessError(res, err)) return;
        log.error('Warehouse photo intake cancel error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// COSTUMES — warehouse-owned entry point backed by the shared costume inventory.
router.use('/costumes', requireParkRecords({
    emptyRead: req => (req.path === '/' ? { success: true, data: [] } : undefined)
}));

router.get('/costumes', async (req, res) => {
    try {
        const data = await costumeInventory.listCostumes();
        res.json({ success: true, data });
    } catch (err) {
        log.error('Warehouse costumes list error', err);
        res.status(500).json({ success: false, error: 'Помилка завантаження костюмів' });
    }
});

router.post('/costumes', requireWarehouseManage, async (req, res) => {
    try {
        const data = await costumeInventory.createCostume(req.body);
        res.json({ success: true, data });
    } catch (err) {
        log.error('Warehouse costume create error', err);
        res.status(err.statusCode || 500).json({ success: false, error: err.statusCode ? err.message : 'Помилка створення костюму' });
    }
});

router.put('/costumes/:id', requireWarehouseManage, async (req, res) => {
    try {
        const data = await costumeInventory.updateCostume(req.params.id, req.body);
        res.json({ success: true, data });
    } catch (err) {
        log.error('Warehouse costume update error', err);
        res.status(err.statusCode || 500).json({ success: false, error: err.statusCode ? err.message : 'Помилка оновлення костюму' });
    }
});

router.delete('/costumes/:id', requireWarehouseManage, async (req, res) => {
    try {
        await costumeInventory.deleteCostume(req.params.id);
        res.json({ success: true });
    } catch (err) {
        log.error('Warehouse costume delete error', err);
        res.status(500).json({ success: false, error: 'Помилка видалення костюму' });
    }
});

router.get('/categories', async (req, res) => {
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const result = await pool.query(
            `SELECT DISTINCT category FROM warehouse_stock WHERE category IS NOT NULL AND ${businessScopeSql('', '$1')} ORDER BY category`,
            [businessContext]
        );
        res.json(result.rows.map(r => r.category));
    } catch (err) {
        log.error('[Warehouse] Get categories error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/warehouse/:id — Get single stock item with recent history
// POST /api/warehouse/stock/:id/transfer - move quantity between physical locations
router.post('/stock/:id/transfer', requireWarehouseManage, async (req, res) => {
    const client = await pool.connect();
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const { id } = req.params;
        const { toLocationId, quantity, reason } = req.body;
        const amount = typeof quantity === 'string' && /^\d+$/.test(quantity.trim()) ? Number(quantity) : quantity;
        const targetLocationId = toOptionalInt(toLocationId);

        if (!targetLocationId) return res.status(400).json({ success: false, error: 'toLocationId is required' });
        if (!Number.isInteger(amount) || amount <= 0 || amount > 2147483647) return res.status(400).json({ success: false, error: 'quantity must be a positive integer' });

        await client.query('BEGIN');

        const source = await client.query(
            `SELECT * FROM warehouse_stock WHERE id = $1 AND is_active = true AND ${businessScopeSql('', '$2')} FOR UPDATE`,
            [id, businessContext]
        );
        if (!source.rowCount) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Stock item not found' });
        }

        const item = source.rows[0];
        if (Number(item.quantity) < amount) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: `Not enough stock (${item.quantity})` });
        }
        if (String(item.location_id || '') === String(targetLocationId)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: 'Target location must differ from source' });
        }

        const location = await client.query(
            `SELECT id FROM warehouse_locations WHERE id = $1 AND is_active = true AND ${businessScopeSql('', '$2')}`,
            [targetLocationId, businessContext]
        );
        if (!location.rowCount) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: 'Target location not found' });
        }

        await client.query(
            `UPDATE warehouse_stock SET quantity = quantity - $1, updated_at = NOW(), updated_by = $2 WHERE id = $3`,
            [amount, req.user.username, id]
        );

        const target = await client.query(
            `SELECT * FROM warehouse_stock
             WHERE is_active = true
               AND location_id = $1
               AND name = $2
               AND category = $3
               AND unit = $4
               AND COALESCE(owner, 'park') = COALESCE($5, 'park')
               AND ${businessScopeSql('', '$6')}
             LIMIT 1 FOR UPDATE`,
            [targetLocationId, item.name, item.category, item.unit, item.owner || 'park', businessContext]
        );

        let targetStockId;
        if (target.rowCount) {
            if (amount > 2147483647 - Number(target.rows[0].quantity)) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, field: 'quantity', error: 'Перевищено допустимий залишок.' });
            }
            targetStockId = target.rows[0].id;
            await client.query(
                `UPDATE warehouse_stock SET quantity = quantity + $1, updated_at = NOW(), updated_by = $2 WHERE id = $3`,
                [amount, req.user.username, targetStockId]
            );
        } else {
            const created = await client.query(
                `INSERT INTO warehouse_stock (
                    business_context, name, category, quantity, min_quantity, unit, notes, is_active, updated_by, owner,
                    location_id, preferred_contractor_id, purchase_unit_price, sku, is_procured_externally
                 )
                 VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8,$9,$10,$11,$12,$13,$14)
                 RETURNING id`,
                [
                    businessContext, item.name, item.category, amount, item.min_quantity, item.unit, item.notes,
                    req.user.username, item.owner || 'park', targetLocationId, item.preferred_contractor_id || null,
                    item.purchase_unit_price || 0, item.sku || null, item.is_procured_externally === true
                ]
            );
            targetStockId = created.rows[0].id;
        }

        await client.query(
            `INSERT INTO warehouse_stock_movements (
                warehouse_stock_id, movement_type, from_location_id, to_location_id,
                quantity, reason, created_by, business_context
             )
             VALUES ($1, 'transfer', $2, $3, $4, $5, $6, $7)`,
            [id, item.location_id || null, targetLocationId, amount, reason || 'Переміщення між складами', req.user.username, businessContext]
        );

        await client.query(
            `INSERT INTO warehouse_history (stock_id, change, reason, created_by, business_context)
             VALUES ($1, $2, $3, $4, $8), ($5, $6, $7, $4, $8)`,
            [
                id, -amount, reason || 'Переміщення зі складу',
                req.user.username, targetStockId, amount, reason || 'Переміщення на склад',
                businessContext
            ]
        );

        await client.query('COMMIT');
        res.json({ success: true, sourceStockId: Number(id), targetStockId, quantity: amount });
    } catch (err) {
        await client.query('ROLLBACK');
        log.error('Transfer warehouse item error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// GET /api/warehouse/stock/:id/movements - movement timeline for item
router.get('/stock/:id/movements', async (req, res) => {
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const result = await pool.query(`
            SELECT m.*, fl.name AS from_location_name, tl.name AS to_location_name
            FROM warehouse_stock_movements m
            LEFT JOIN warehouse_locations fl ON fl.id = m.from_location_id
            LEFT JOIN warehouse_locations tl ON tl.id = m.to_location_id
            WHERE m.warehouse_stock_id = $1
              AND ${businessScopeSql('m', '$2')}
            ORDER BY m.created_at DESC
            LIMIT 80
        `, [req.params.id, businessContext]);
        res.json({ success: true, movements: result.rows });
    } catch (err) {
        log.error('Get movement timeline error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.get('/:id', async (req, res) => {
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const { id } = req.params;
        const result = await pool.query(`
            SELECT ws.*, wl.name AS location_name, wl.slug AS location_slug,
                   c.name AS preferred_contractor_name, c.last_order_price, c.last_ordered_at
            FROM warehouse_stock ws
            LEFT JOIN warehouse_locations wl ON wl.id = ws.location_id
            ${PARK_CONTRACTOR_JOIN}
            WHERE ws.id = $1 AND ${businessScopeSql('ws', '$2')}
        `, [id, businessContext]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Stock item not found' });
        }

        const history = await pool.query(
            `SELECT * FROM warehouse_history WHERE stock_id = $1 AND ${businessScopeSql('', '$2')} ORDER BY created_at DESC LIMIT 20`,
            [id, businessContext]
        );

        res.json({
            ...mapStockRow(result.rows[0]),
            history: history.rows.map(mapHistoryRow)
        });
    } catch (err) {
        log.error('Get warehouse item error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/warehouse — Create new stock item (admin/manager)
router.post('/', requireWarehouseManage, requireWarehouseRevenueFieldWrite, async (req, res) => {
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const errors = validateStock(req.body);
        if (errors.length > 0) {
            return res.status(400).json({ error: errors.join('; ') });
        }

        const {
            name, category = 'consumable', quantity = 0,
            minQuantity = 0, unit = 'шт', notes = null, owner = 'park',
            locationId = null, preferredContractorId = null, sku = null,
            purchaseUnitPrice = 0, isProcuredExternally = false
        } = req.body;
        const normalizedLocationId = toOptionalInt(locationId);
        const normalizedContractorId = toOptionalInt(preferredContractorId);
        const refErrors = await validateWarehouseReferences(normalizedLocationId, normalizedContractorId, businessContext);
        if (refErrors.length) return res.status(400).json({ success: false, error: refErrors.join('; ') });
        if (!maySetSupplier(req.user, normalizedContractorId)) return res.status(403).json(SUPPLIER_REFUSED);
        const identity = stockIdentityFromPayload({ name, category, unit, owner, locationId: normalizedLocationId });
        identity.businessContext = businessContext;
        const duplicate = await findDuplicateWarehouseStock(identity);
        if (duplicate) return res.status(409).json({ success: false, error: 'Active warehouse stock item already exists in this location' });

        const result = await pool.query(
            `INSERT INTO warehouse_stock (
                business_context, name, category, quantity, min_quantity, unit, notes, updated_by, owner,
                location_id, preferred_contractor_id, sku, purchase_unit_price, is_procured_externally
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
             RETURNING *`,
            [
                businessContext, name.trim(), category, quantity, minQuantity, unit, notes, req.user.username, owner,
                normalizedLocationId, normalizedContractorId, sku || null,
                toOptionalMoney(purchaseUnitPrice), isProcuredExternally === true
            ]
        );

        log.info(`Stock created: "${name}" by ${req.user.username}`);
        res.status(201).json({ success: true, item: mapStockRow(result.rows[0]) });
    } catch (err) {
        log.error('Create warehouse item error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PUT /api/warehouse/:id — Update stock item (admin/manager)
router.put('/:id', requireWarehouseManage, requireWarehouseRevenueFieldWrite, async (req, res) => {
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const { id } = req.params;
        const existing = await pool.query(
            `SELECT id, name, category, unit, owner, location_id, purchase_unit_price, preferred_contractor_id FROM warehouse_stock WHERE id = $1 AND ${businessScopeSql('', '$2')}`,
            [id, businessContext]
        );
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Stock item not found' });
        }

        const errors = validateStock(req.body);
        if (errors.length > 0) {
            return res.status(400).json({ error: errors.join('; ') });
        }

        const {
            name, category = 'consumable', minQuantity = 0,
            unit = 'шт', notes = null, owner = 'park',
            locationId = null, preferredContractorId, sku = null,
            purchaseUnitPrice, isProcuredExternally = false
        } = req.body;
        const normalizedLocationId = toOptionalInt(locationId);
        // Who edits an item without the right to suppliers does not send one: the saved supplier stays.
        const sentContractorId = toOptionalInt(preferredContractorId);
        const normalizedContractorId = preferredContractorId === undefined ? existing.rows[0].preferred_contractor_id : sentContractorId;
        const refErrors = await validateWarehouseReferences(normalizedLocationId, sentContractorId, businessContext);
        if (refErrors.length) return res.status(400).json({ success: false, error: refErrors.join('; ') });
        if (!maySetSupplier(req.user, normalizedContractorId, existing.rows[0].preferred_contractor_id)) return res.status(403).json(SUPPLIER_REFUSED);
        const identity = stockIdentityFromPayload({ name, category, unit, owner, locationId: normalizedLocationId });
        identity.businessContext = businessContext;
        if (stockIdentityChanged(existing.rows[0], identity)) {
            const duplicate = await findDuplicateWarehouseStock(identity, id);
            if (duplicate) return res.status(409).json({ success: false, error: 'Active warehouse stock item already exists in this location' });
        }

        const result = await pool.query(
            `UPDATE warehouse_stock SET
                name = $1, category = $2, min_quantity = $3,
                unit = $4, notes = $5, updated_at = NOW(), updated_by = $6, owner = $7,
                location_id = $8, preferred_contractor_id = $9, sku = $10,
                purchase_unit_price = $11, is_procured_externally = $12
             WHERE id = $13 AND ${businessScopeSql('', '$14')} RETURNING *`,
            [
                name.trim(), category, minQuantity, unit, notes, req.user.username, owner,
                normalizedLocationId, normalizedContractorId, sku || null,
                purchaseUnitPrice !== undefined
                    ? toOptionalMoney(purchaseUnitPrice)
                    : existing.rows[0].purchase_unit_price,
                isProcuredExternally === true, id, businessContext
            ]
        );

        log.info(`Stock updated: #${id} by ${req.user.username}`);
        res.json({ success: true, item: mapStockRow(result.rows[0]) });
    } catch (err) {
        log.error('Update warehouse item error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/warehouse/:id — Soft-delete stock item (admin only)
router.delete('/:id', requireWarehouseManage, async (req, res) => {
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const { id } = req.params;
        const result = await pool.query(
            `UPDATE warehouse_stock SET is_active = false, updated_at = NOW(), updated_by = $1
             WHERE id = $2 AND ${businessScopeSql('', '$3')} RETURNING *`,
            [req.user.username, id, businessContext]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Stock item not found' });
        }

        log.info(`Stock deactivated: #${id} by ${req.user.username}`);
        res.json({ success: true, item: mapStockRow(result.rows[0]) });
    } catch (err) {
        log.error('Delete warehouse item error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/warehouse/:id/use — Deduct stock (use/consume)
router.post('/:id/use', async (req, res) => {
    const client = await pool.connect();
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const { id } = req.params;
        const { amount, reason } = req.body;

        if (!amount || typeof amount !== 'number' || amount <= 0 || !Number.isInteger(amount)) {
            return res.status(400).json({ error: 'amount must be a positive integer' });
        }

        await client.query('BEGIN');

        const stock = await client.query(
            `SELECT * FROM warehouse_stock WHERE id = $1 AND is_active = true AND ${businessScopeSql('', '$2')} FOR UPDATE`,
            [id, businessContext]
        );
        if (stock.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Stock item not found' });
        }

        if (stock.rows[0].quantity < amount) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: `Недостатньо на складі (є ${stock.rows[0].quantity})` });
        }

        const updated = await client.query(
            `UPDATE warehouse_stock SET quantity = quantity - $1, updated_at = NOW(), updated_by = $2
             WHERE id = $3 RETURNING *`,
            [amount, req.user.username, id]
        );

        await client.query(
            `INSERT INTO warehouse_history (stock_id, change, reason, created_by, business_context)
             VALUES ($1, $2, $3, $4, $5)`,
            [id, -amount, reason || 'Списання', req.user.username, businessContext]
        );

        await client.query(
            `INSERT INTO warehouse_stock_movements (
                warehouse_stock_id, movement_type, from_location_id, to_location_id,
                quantity, reason, created_by, business_context
             )
             VALUES ($1, 'issue', $2, NULL, $3, $4, $5, $6)`,
            [id, stock.rows[0].location_id || null, amount, reason || 'Списання', req.user.username, businessContext]
        );

        await client.query('COMMIT');

        log.info(`Stock used: #${id} -${amount} by ${req.user.username}`);
        res.json({ success: true, item: mapStockRow(updated.rows[0]) });
    } catch (err) {
        await client.query('ROLLBACK');
        log.error('Use warehouse item error', err);
        res.status(500).json({ error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// POST /api/warehouse/:id/restock — Add stock (restock/replenish)
router.post('/:id/restock', async (req, res) => {
    const client = await pool.connect();
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const { id } = req.params;
        const { amount, reason } = req.body;

        if (!amount || typeof amount !== 'number' || amount <= 0 || !Number.isInteger(amount)) {
            return res.status(400).json({ error: 'amount must be a positive integer' });
        }

        await client.query('BEGIN');

        const stock = await client.query(
            `SELECT * FROM warehouse_stock WHERE id = $1 AND is_active = true AND ${businessScopeSql('', '$2')} FOR UPDATE`,
            [id, businessContext]
        );
        if (stock.rows.length && amount > 2147483647 - Number(stock.rows[0].quantity)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, field: 'amount', error: 'Перевищено допустимий залишок.' });
        }
        if (stock.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Stock item not found' });
        }

        const updated = await client.query(
            `UPDATE warehouse_stock SET quantity = quantity + $1, updated_at = NOW(), updated_by = $2
             WHERE id = $3 RETURNING *`,
            [amount, req.user.username, id]
        );

        await client.query(
            `INSERT INTO warehouse_history (stock_id, change, reason, created_by, business_context)
             VALUES ($1, $2, $3, $4, $5)`,
            [id, amount, reason || 'Поповнення', req.user.username, businessContext]
        );

        await client.query(
            `INSERT INTO warehouse_stock_movements (
                warehouse_stock_id, movement_type, from_location_id, to_location_id,
                quantity, reason, created_by, business_context
             )
             VALUES ($1, 'manual_adjustment', NULL, $2, $3, $4, $5, $6)`,
            [id, stock.rows[0].location_id || null, amount, reason || 'Поповнення', req.user.username, businessContext]
        );

        await client.query('COMMIT');

        log.info(`Stock restocked: #${id} +${amount} by ${req.user.username}`);
        res.json({ success: true, item: mapStockRow(updated.rows[0]) });
    } catch (err) {
        await client.query('ROLLBACK');
        log.error('Restock warehouse item error', err);
        res.status(500).json({ error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// GET /api/warehouse/:id/history — Full history for a specific item
router.get('/:id/history', async (req, res) => {
    try {
        const businessContext = requestWarehouseBusinessContext(req, res);
        if (!businessContext) return;
        const { id } = req.params;
        const limit = Math.min(parseInt(req.query.limit) || 50, 200);
        const offset = parseInt(req.query.offset) || 0;

        const result = await pool.query(
            `SELECT * FROM warehouse_history WHERE stock_id = $1 AND ${businessScopeSql('', '$2')} ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
            [id, businessContext, limit, offset]
        );
        const countResult = await pool.query(
            `SELECT COUNT(*) FROM warehouse_history WHERE stock_id = $1 AND ${businessScopeSql('', '$2')}`, [id, businessContext]
        );

        res.json({
            items: result.rows.map(mapHistoryRow),
            total: parseInt(countResult.rows[0].count)
        });
    } catch (err) {
        log.error('Get item history error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

module.exports = router;
