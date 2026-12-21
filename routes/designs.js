/**
 * routes/designs.js — Design board CRUD + file upload + Telegram send
 * v12.0: Design asset management for the park
 */
const router = require('express').Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pool } = require('../db');
const { sendTelegramPhoto, getConfiguredChatId } = require('../services/telegram');
const { createLogger } = require('../utils/logger');
const {
    designStorageKey,
    markDesignStored,
    readDesignBlob,
    storeDesignBlob
} = require('../services/designStorage');
const {
    DEFAULT_BUSINESS_CONTEXT,
    requireBusinessScope,
    requireWritableBusinessScope,
    resolveBusinessScope
} = require('../services/businessContext');

const log = createLogger('Designs');

// v39.8: Security — require authentication for all design endpoints
// v0.44.4: Align API access with /designs, /designer, /art page access.
// AC-23: guarded by the /designs page capability; an accountant page preset is read-only.
const { authenticateToken, requirePageCapability } = require('../middleware/auth');
router.use(authenticateToken);
router.use(requirePageCapability('/designs', { readOnlyRoles: ['accountant'] }));

// --- Multer setup ---
const UPLOADS_DIR = path.join(__dirname, '..', 'uploads', 'designs');
if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOADS_DIR),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        const name = crypto.randomBytes(16).toString('hex') + ext;
        cb(null, name);
    }
});

const fileFilter = (req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.pdf'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) {
        cb(null, true);
    } else {
        cb(new Error('Непідтримуваний формат файлу'), false);
    }
};

const upload = multer({
    storage,
    fileFilter,
    limits: { fileSize: 20 * 1024 * 1024 } // 20MB per file
});

// --- Helpers ---
async function removeTempUpload(file) {
    if (!file?.path) return;
    try {
        await fs.promises.unlink(file.path);
    } catch (err) {
        if (err.code !== 'ENOENT') log.warn(`Design temp cleanup skipped: ${err.message}`);
    }
}

async function readDesignBuffer(design) {
    const blob = await readDesignBlob(pool, design);
    if (blob?.data) {
        return {
            buffer: Buffer.isBuffer(blob.data) ? blob.data : Buffer.from(blob.data),
            source: 'postgres',
            storageKey: blob.storage_key || design.storage_key || null
        };
    }

    const filePath = path.join(UPLOADS_DIR, design.filename);
    if (!fs.existsSync(filePath)) return null;
    return {
        buffer: await fs.promises.readFile(filePath),
        source: 'local',
        filePath
    };
}

function requireDesignBusinessContext(req, res, options = {}) {
    const scope = resolveBusinessScope(req);
    if (!requireBusinessScope(req, res, scope)) return null;
    if (options.write && !requireWritableBusinessScope(req, res, scope)) return null;
    if (scope.mode !== 'single') {
        res.status(400).json({
            success: false,
            error: 'Design Board endpoints require one active business context',
            code: 'design_single_business_required'
        });
        return null;
    }
    return scope.activeContext || DEFAULT_BUSINESS_CONTEXT;
}

function mapDesignRow(row) {
    return {
        id: row.id,
        businessContext: row.business_context || null,
        filename: row.filename,
        originalName: row.original_name,
        mimeType: row.mime_type,
        fileSize: row.file_size,
        width: row.width,
        height: row.height,
        title: row.title,
        description: row.description,
        isPinned: row.is_pinned,
        collectionId: row.collection_id,
        collectionName: row.collection_name || null,
        collectionColor: row.collection_color || null,
        publishDate: row.publish_date,
        createdBy: row.created_by,
        createdAt: row.created_at,
        tags: row.tags ? row.tags.split(',').filter(Boolean) : []
    };
}

// ==========================================
// STATIC ROUTES (must be before /:id)
// ==========================================

// --- GET /api/designs — List with filters ---
router.get('/', async (req, res) => {
    try {
        const businessContext = requireDesignBusinessContext(req, res);
        if (!businessContext) return;
        const { tag, collection, search, pinned, publish_from, publish_to, limit, offset } = req.query;
        const conditions = ['d.business_context = $1'];
        const params = [businessContext];
        let idx = 2;

        if (tag) {
            conditions.push(`d.id IN (SELECT dt.design_id FROM design_tags dt JOIN designs scoped ON scoped.id = dt.design_id WHERE dt.tag = $${idx++} AND scoped.business_context = d.business_context)`);
            params.push(tag);
        }
        if (collection) {
            conditions.push(`d.collection_id = $${idx++}`);
            params.push(parseInt(collection));
        }
        if (search) {
            conditions.push(`(d.title ILIKE $${idx} OR d.original_name ILIKE $${idx} OR d.description ILIKE $${idx})`);
            params.push(`%${search}%`);
            idx++;
        }
        if (pinned === 'true') {
            conditions.push('d.is_pinned = true');
        }
        if (publish_from) {
            conditions.push(`d.publish_date >= $${idx++}`);
            params.push(publish_from);
        }
        if (publish_to) {
            conditions.push(`d.publish_date <= $${idx++}`);
            params.push(publish_to);
        }

        const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
        const lim = Math.min(parseInt(limit) || 50, 200);
        const off = parseInt(offset) || 0;

        const countResult = await pool.query(`SELECT COUNT(*) FROM designs d ${where}`, params);
        const total = parseInt(countResult.rows[0].count);

        const result = await pool.query(
            `SELECT d.*, dc.name AS collection_name, dc.color AS collection_color,
                    (SELECT string_agg(tag, ',') FROM design_tags WHERE design_id = d.id) AS tags
             FROM designs d
             LEFT JOIN design_collections dc ON d.collection_id = dc.id
                AND dc.business_context = d.business_context
             ${where}
             ORDER BY d.is_pinned DESC, d.created_at DESC
             LIMIT $${idx++} OFFSET $${idx++}`,
            [...params, lim, off]
        );

        res.json({
            items: result.rows.map(mapDesignRow),
            total
        });
    } catch (err) {
        log.error('Error listing designs', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// --- GET /api/designs/tags — All unique tags for autocomplete ---
router.get('/tags', async (req, res) => {
    try {
        const businessContext = requireDesignBusinessContext(req, res);
        if (!businessContext) return;
        const result = await pool.query(
            `SELECT dt.tag, COUNT(*) as count
             FROM design_tags dt
             JOIN designs d ON d.id = dt.design_id
             WHERE d.business_context = $1
             GROUP BY dt.tag
             ORDER BY count DESC, dt.tag ASC`,
            [businessContext]
        );
        res.json(result.rows);
    } catch (err) {
        log.error('Error fetching tags', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// --- GET /api/designs/calendar — Designs grouped by publish_date ---
router.get('/calendar', async (req, res) => {
    try {
        const businessContext = requireDesignBusinessContext(req, res);
        if (!businessContext) return;
        const { month } = req.query; // format: YYYY-MM
        const conditions = ['d.business_context = $1', 'd.publish_date IS NOT NULL'];
        const params = [businessContext];
        let idx = 2;

        if (month) {
            conditions.push(`d.publish_date LIKE $${idx++}`);
            params.push(`${month}%`);
        }

        const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
        const result = await pool.query(
            `SELECT d.*, dc.name AS collection_name, dc.color AS collection_color,
                    (SELECT string_agg(tag, ',') FROM design_tags WHERE design_id = d.id) AS tags
             FROM designs d
             LEFT JOIN design_collections dc ON d.collection_id = dc.id
                AND dc.business_context = d.business_context
             ${where}
             ORDER BY d.publish_date ASC, d.created_at ASC`,
            params
        );

        // Group by date
        const grouped = {};
        for (const row of result.rows) {
            const date = row.publish_date;
            if (!grouped[date]) grouped[date] = [];
            grouped[date].push(mapDesignRow(row));
        }

        res.json(grouped);
    } catch (err) {
        log.error('Error fetching design calendar', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// --- COLLECTIONS (static paths before /:id) ---

// GET /api/designs/collections
router.get('/collections', async (req, res) => {
    try {
        const businessContext = requireDesignBusinessContext(req, res);
        if (!businessContext) return;
        const result = await pool.query(
            `SELECT *,
                    (SELECT COUNT(*) FROM designs d WHERE d.collection_id = design_collections.id AND d.business_context = $1) AS design_count
             FROM design_collections
             WHERE business_context = $1
             ORDER BY sort_order ASC, name ASC`,
            [businessContext]
        );
        res.json(result.rows.map(r => ({
            id: r.id,
            name: r.name,
            color: r.color,
            sortOrder: r.sort_order,
            designCount: parseInt(r.design_count),
            createdAt: r.created_at
        })));
    } catch (err) {
        log.error('Error fetching collections', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/designs/collections
router.post('/collections', async (req, res) => {
    try {
        const businessContext = requireDesignBusinessContext(req, res, { write: true });
        if (!businessContext) return;
        const { name, color } = req.body;
        if (!name || !name.trim()) {
            return res.status(400).json({ error: 'Назва обовʼязкова' });
        }
        const result = await pool.query(
            'INSERT INTO design_collections (name, color, business_context, created_by_user_id) VALUES ($1, $2, $3, $4) RETURNING *',
            [name.trim(), color || '#6366F1', businessContext, req.user?.id || null]
        );
        res.json(result.rows[0]);
    } catch (err) {
        log.error('Error creating collection', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PUT /api/designs/collections/:id
router.put('/collections/:id', async (req, res) => {
    try {
        const businessContext = requireDesignBusinessContext(req, res, { write: true });
        if (!businessContext) return;
        const { id } = req.params;
        const { name, color, sort_order } = req.body;
        const result = await pool.query(
            `UPDATE design_collections
             SET name = COALESCE($1, name),
                 color = COALESCE($2, color),
                 sort_order = COALESCE($3, sort_order)
             WHERE id = $4
               AND business_context = $5
             RETURNING *`,
            [name, color, sort_order, id, businessContext]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Колекцію не знайдено' });
        }
        res.json(result.rows[0]);
    } catch (err) {
        log.error('Error updating collection', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/designs/collections/:id
router.delete('/collections/:id', async (req, res) => {
    let client;
    try {
        const businessContext = requireDesignBusinessContext(req, res, { write: true });
        if (!businessContext) return;
        const { id } = req.params;
        client = await pool.connect();
        await client.query('BEGIN');
        const existing = await client.query(
            'SELECT id FROM design_collections WHERE id = $1 AND business_context = $2 LIMIT 1',
            [id, businessContext]
        );
        if (existing.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Колекцію не знайдено' });
        }
        await client.query(
            'UPDATE designs SET collection_id = NULL WHERE collection_id = $1 AND business_context = $2',
            [id, businessContext]
        );
        const deleted = await client.query(
            'DELETE FROM design_collections WHERE id = $1 AND business_context = $2 RETURNING id',
            [id, businessContext]
        );
        if (deleted.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Колекцію не знайдено' });
        }
        await client.query('COMMIT');
        res.json({ success: true });
    } catch (err) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        log.error('Error deleting collection', err);
        res.status(500).json({ error: 'Internal server error' });
    } finally {
        if (client) client.release();
    }
});

// --- POST /api/designs/upload — Upload single or batch ---
router.post('/upload', upload.array('files', 20), async (req, res) => {
    let client;
    try {
        const businessContext = requireDesignBusinessContext(req, res, { write: true });
        if (!businessContext) {
            await Promise.all((req.files || []).map(removeTempUpload));
            return;
        }
        if (!req.files || req.files.length === 0) {
            return res.status(400).json({ error: 'Файли не завантажено' });
        }

        const { tags, collection_id, title_prefix } = req.body;
        const parsedTags = tags ? JSON.parse(tags) : [];
        const colId = collection_id ? parseInt(collection_id) : null;

        const created = [];

        client = await pool.connect();
        await client.query('BEGIN');

        if (colId) {
            const collection = await client.query(
                'SELECT id FROM design_collections WHERE id = $1 AND business_context = $2 LIMIT 1',
                [colId, businessContext]
            );
            if (collection.rows.length === 0) {
                await client.query('ROLLBACK');
                await Promise.all(req.files.map(removeTempUpload));
                return res.status(400).json({ error: 'Колекція недоступна для поточного бізнес-контексту' });
            }
        }

        for (const file of req.files) {
            let width = null, height = null;
            const fileBuffer = await fs.promises.readFile(file.path);

            const result = await client.query(
                `INSERT INTO designs (filename, original_name, mime_type, file_size, width, height, title, collection_id, created_by, business_context, created_by_user_id)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
                [file.filename, file.originalname, file.mimetype, file.size, width, height,
                 title_prefix ? `${title_prefix} ${created.length + 1}` : file.originalname.replace(/\.[^.]+$/, ''),
                 colId, req.user?.username, businessContext, req.user?.id || null]
            );

            let design = result.rows[0];
            const storageKey = designStorageKey(design.id, file.filename);
            await storeDesignBlob(client, design.id, storageKey, fileBuffer);
            design = await markDesignStored(client, design.id, storageKey) || design;

            // Insert tags
            for (const tag of parsedTags) {
                const cleanTag = tag.trim().toLowerCase().replace(/^#/, '');
                if (cleanTag) {
                    await client.query(
                        'INSERT INTO design_tags (design_id, tag) VALUES ($1, $2) ON CONFLICT DO NOTHING',
                        [design.id, cleanTag]
                    );
                }
            }

            // Fetch back with tags
            const full = await client.query(
                `SELECT d.*, dc.name AS collection_name, dc.color AS collection_color,
                        (SELECT string_agg(tag, ',') FROM design_tags WHERE design_id = d.id) AS tags
                 FROM designs d LEFT JOIN design_collections dc ON d.collection_id = dc.id
                    AND dc.business_context = d.business_context
                 WHERE d.id = $1 AND d.business_context = $2`,
                [design.id, businessContext]
            );
            created.push(mapDesignRow(full.rows[0]));
        }

        await client.query('COMMIT');
        await Promise.all(req.files.map(removeTempUpload));
        res.json({ items: created, count: created.length });
    } catch (err) {
        if (client) {
            await client.query('ROLLBACK').catch(rollbackErr => {
                log.error('Design upload rollback failed', rollbackErr);
            });
        }
        await Promise.all((req.files || []).map(removeTempUpload));
        log.error('Error uploading designs', err);
        res.status(500).json({ error: 'Internal server error' });
    } finally {
        if (client) client.release();
    }
});

// ==========================================
// DYNAMIC ROUTES (/:id)
// ==========================================

// --- GET /api/designs/:id/download — Download with correct headers (v20.8.0) ---
router.get('/:id/download', async (req, res) => {
    try {
        const businessContext = requireDesignBusinessContext(req, res);
        if (!businessContext) return;
        const { id } = req.params;
        const result = await pool.query(
            'SELECT id, filename, original_name, mime_type, storage_key FROM designs WHERE id = $1 AND business_context = $2',
            [id, businessContext]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Дизайн не знайдено' });
        }
        const design = result.rows[0];
        const { filename, original_name, mime_type } = design;
        const stored = await readDesignBuffer(design);
        if (!stored?.buffer) {
            return res.status(404).json({ error: 'Файл не знайдено на диску' });
        }
        res.setHeader('Content-Type', mime_type || 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(original_name || filename)}"`);
        res.send(stored.buffer);
    } catch (err) {
        log.error('Error downloading design', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// --- GET /api/designs/:id — Scoped material details ---
router.get('/:id', async (req, res) => {
    try {
        const businessContext = requireDesignBusinessContext(req, res);
        if (!businessContext) return;
        const { id } = req.params;
        const result = await pool.query(
            `SELECT d.*, dc.name AS collection_name, dc.color AS collection_color,
                    (SELECT string_agg(tag, ',') FROM design_tags WHERE design_id = d.id) AS tags
             FROM designs d
             LEFT JOIN design_collections dc ON d.collection_id = dc.id
                AND dc.business_context = d.business_context
             WHERE d.id = $1
               AND d.business_context = $2`,
            [id, businessContext]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Дизайн не знайдено' });
        }
        res.json(mapDesignRow(result.rows[0]));
    } catch (err) {
        log.error('Error fetching design', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// --- PUT /api/designs/:id — Update design metadata ---
router.put('/:id', async (req, res) => {
    let client;
    try {
        const businessContext = requireDesignBusinessContext(req, res, { write: true });
        if (!businessContext) return;
        const { id } = req.params;
        const { title, description, is_pinned, collection_id, publish_date, tags } = req.body;

        client = await pool.connect();
        await client.query('BEGIN');

        const existing = await client.query('SELECT * FROM designs WHERE id = $1 AND business_context = $2', [id, businessContext]);
        if (existing.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Дизайн не знайдено' });
        }

        const nextCollectionId = collection_id || null;
        if (nextCollectionId) {
            const collection = await client.query(
                'SELECT id FROM design_collections WHERE id = $1 AND business_context = $2 LIMIT 1',
                [nextCollectionId, businessContext]
            );
            if (collection.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Колекція недоступна для поточного бізнес-контексту' });
            }
        }

        await client.query(
            `UPDATE designs SET
                title = COALESCE($1, title),
                description = COALESCE($2, description),
                is_pinned = COALESCE($3, is_pinned),
                collection_id = $4,
                publish_date = $5
             WHERE id = $6
               AND business_context = $7`,
            [title, description, is_pinned, nextCollectionId, publish_date || null, id, businessContext]
        );

        // Update tags if provided
        if (tags !== undefined) {
            await client.query(
                `DELETE FROM design_tags
                 WHERE design_id IN (SELECT id FROM designs WHERE id = $1 AND business_context = $2)`,
                [id, businessContext]
            );
            const tagList = Array.isArray(tags) ? tags : [];
            for (const tag of tagList) {
                const cleanTag = tag.trim().toLowerCase().replace(/^#/, '');
                if (cleanTag) {
                    await client.query(
                        'INSERT INTO design_tags (design_id, tag) VALUES ($1, $2) ON CONFLICT DO NOTHING',
                        [id, cleanTag]
                    );
                }
            }
        }

        // Fetch updated
        const result = await client.query(
            `SELECT d.*, dc.name AS collection_name, dc.color AS collection_color,
                    (SELECT string_agg(tag, ',') FROM design_tags WHERE design_id = d.id) AS tags
             FROM designs d
             LEFT JOIN design_collections dc ON d.collection_id = dc.id
                AND dc.business_context = d.business_context
             WHERE d.id = $1
               AND d.business_context = $2`,
            [id, businessContext]
        );

        await client.query('COMMIT');
        res.json(mapDesignRow(result.rows[0]));
    } catch (err) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        log.error('Error updating design', err);
        res.status(500).json({ error: 'Internal server error' });
    } finally {
        if (client) client.release();
    }
});

// --- DELETE /api/designs/:id ---
router.delete('/:id', async (req, res) => {
    try {
        const businessContext = requireDesignBusinessContext(req, res, { write: true });
        if (!businessContext) return;
        const { id } = req.params;
        // The blob belongs to this row via ON DELETE CASCADE (migration 246).
        // Do not touch the disk copy until the scoped delete has committed.
        const deleted = await pool.query(
            'DELETE FROM designs WHERE id = $1 AND business_context = $2 RETURNING filename',
            [id, businessContext]
        );
        if (!deleted.rows.length) {
            return res.status(404).json({ error: 'Дизайн не знайдено' });
        }

        const { filename } = deleted.rows[0];
        if (filename && path.basename(filename) === filename) {
            try {
                await fs.promises.unlink(path.join(UPLOADS_DIR, filename));
            } catch (err) {
                if (err.code !== 'ENOENT') {
                    log.warn('Design disk cleanup pending', { id, code: err.code });
                }
            }
        }
        res.json({ success: true });
    } catch (err) {
        log.error('Error deleting design', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// --- POST /api/designs/:id/telegram — Send design to Telegram ---
router.post('/:id/telegram', async (req, res) => {
    try {
        const businessContext = requireDesignBusinessContext(req, res, { write: true });
        if (!businessContext) return;
        const { id } = req.params;
        const { caption } = req.body;

        const existing = await pool.query('SELECT * FROM designs WHERE id = $1 AND business_context = $2', [id, businessContext]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Дизайн не знайдено' });
        }

        const design = existing.rows[0];
        const stored = await readDesignBuffer(design);
        if (!stored?.buffer) {
            return res.status(404).json({ error: 'Файл не знайдено на диску' });
        }

        const chatId = await getConfiguredChatId();
        if (!chatId) {
            return res.status(400).json({ error: 'Telegram чат не налаштовано' });
        }

        const finalCaption = caption || design.title || design.original_name;

        await sendTelegramPhoto(chatId, stored.buffer, `🎨 ${finalCaption}`);
        res.json({ success: true });
    } catch (err) {
        log.error('Error sending design to Telegram', err);
        res.status(500).json({ error: 'Помилка відправки в Telegram' });
    }
});

module.exports = router;
