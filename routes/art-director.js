/**
 * routes/art-director.js — Art Director v1: brand memory, content pipeline, approval workflow
 * v18.2.0
 */
const router = require('express').Router();
const { pool } = require('../db');
const { requirePageCapability } = require('../middleware/auth');
const { requireLegacyBusinessSurface } = require('../services/legacyBusinessSurface');
const costumeInventory = require('../services/costumeInventory');
const { createLogger } = require('../utils/logger');

const log = createLogger('ArtDirector');

router.use(requireLegacyBusinessSurface('art'));
// AC-21/AC-23: the whole Art API follows the /art page capability (its only UI is
// art-director.html). This replaces legacy admin-role guards that admitted every
// ADMIN_UP role, including roles without the Art page.
router.use(requirePageCapability('/art', { readOnlyRoles: ['accountant'] }));

// ==========================================
// BRAND GUIDELINES
// ==========================================

// GET /api/art-director/brand — All brand guidelines
router.get('/brand', async (req, res) => {
    try {
        const { category } = req.query;
        let query = 'SELECT * FROM brand_guidelines WHERE is_active = true';
        const params = [];
        if (category) {
            query += ' AND category = $1';
            params.push(category);
        }
        query += ' ORDER BY category, sort_order, id LIMIT 500';
        const result = await pool.query(query, params);

        // Group by category
        const grouped = {};
        for (const row of result.rows) {
            if (!grouped[row.category]) grouped[row.category] = [];
            grouped[row.category].push(row);
        }

        res.json({ success: true, guidelines: result.rows, grouped });
    } catch (err) {
        log.error('GET /brand error', err);
        res.status(500).json({ success: false, error: 'Помилка завантаження бренд-гайдлайнів' });
    }
});

// POST /api/art-director/brand — Create guideline
router.post('/brand', async (req, res) => {
    try {
        const { category, title, value, description, sort_order } = req.body;
        if (!category || !title || !value) {
            return res.status(400).json({ success: false, error: 'category, title та value обовʼязкові' });
        }
        const result = await pool.query(
            `INSERT INTO brand_guidelines (category, title, value, description, sort_order, created_by)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
            [category, title.trim(), value.trim(), description || null, sort_order || 0, req.user?.username]
        );
        res.json({ success: true, guideline: result.rows[0] });
    } catch (err) {
        log.error('POST /brand error', err);
        res.status(500).json({ success: false, error: 'Помилка створення' });
    }
});

// PUT /api/art-director/brand/:id — Update guideline
router.put('/brand/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { category, title, value, description, sort_order, is_active } = req.body;
        const result = await pool.query(
            `UPDATE brand_guidelines SET
                category = COALESCE($1, category),
                title = COALESCE($2, title),
                value = COALESCE($3, value),
                description = COALESCE($4, description),
                sort_order = COALESCE($5, sort_order),
                is_active = COALESCE($6, is_active),
                updated_at = NOW()
             WHERE id = $7 RETURNING *`,
            [category, title, value, description, sort_order, is_active, id]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Не знайдено' });
        }
        res.json({ success: true, guideline: result.rows[0] });
    } catch (err) {
        log.error('PUT /brand/:id error', err);
        res.status(500).json({ success: false, error: 'Помилка оновлення' });
    }
});

// DELETE /api/art-director/brand/:id
router.delete('/brand/:id', async (req, res) => {
    try {
        await pool.query('DELETE FROM brand_guidelines WHERE id = $1', [req.params.id]);
        res.json({ success: true });
    } catch (err) {
        log.error('DELETE /brand/:id error', err);
        res.status(500).json({ success: false, error: 'Помилка видалення' });
    }
});

// ==========================================
// CONTENT TEMPLATES
// ==========================================

// GET /api/art-director/templates — All templates
router.get('/templates', async (req, res) => {
    try {
        const { category } = req.query;
        let query = 'SELECT * FROM content_templates WHERE is_active = true';
        const params = [];
        if (category) {
            query += ' AND category = $1';
            params.push(category);
        }
        query += ' ORDER BY category, name LIMIT 500';
        const result = await pool.query(query, params);
        res.json({ success: true, templates: result.rows });
    } catch (err) {
        log.error('GET /templates error', err);
        res.status(500).json({ success: false, error: 'Помилка завантаження шаблонів' });
    }
});

// POST /api/art-director/templates — Create template
router.post('/templates', async (req, res) => {
    try {
        const { code, name, category, description, format, width, height, fields } = req.body;
        if (!code || !name || !category) {
            return res.status(400).json({ success: false, error: 'code, name та category обовʼязкові' });
        }
        const result = await pool.query(
            `INSERT INTO content_templates (code, name, category, description, format, width, height, fields, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
            [code.trim(), name.trim(), category, description || null, format || 'png',
             width || null, height || null, JSON.stringify(fields || []), req.user?.username]
        );
        res.json({ success: true, template: result.rows[0] });
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({ success: false, error: 'Шаблон з таким кодом вже існує' });
        }
        log.error('POST /templates error', err);
        res.status(500).json({ success: false, error: 'Помилка створення шаблону' });
    }
});

// PUT /api/art-director/templates/:id — Update template
router.put('/templates/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { name, category, description, format, width, height, fields, is_active } = req.body;
        const result = await pool.query(
            `UPDATE content_templates SET
                name = COALESCE($1, name),
                category = COALESCE($2, category),
                description = COALESCE($3, description),
                format = COALESCE($4, format),
                width = COALESCE($5, width),
                height = COALESCE($6, height),
                fields = COALESCE($7, fields),
                is_active = COALESCE($8, is_active),
                updated_at = NOW()
             WHERE id = $9 RETURNING *`,
            [name, category, description, format, width, height,
             fields ? JSON.stringify(fields) : null, is_active, id]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Шаблон не знайдено' });
        }
        res.json({ success: true, template: result.rows[0] });
    } catch (err) {
        log.error('PUT /templates/:id error', err);
        res.status(500).json({ success: false, error: 'Помилка оновлення' });
    }
});

// DELETE /api/art-director/templates/:id
router.delete('/templates/:id', async (req, res) => {
    try {
        await pool.query('UPDATE content_templates SET is_active = false WHERE id = $1', [req.params.id]);
        res.json({ success: true });
    } catch (err) {
        log.error('DELETE /templates/:id error', err);
        res.status(500).json({ success: false, error: 'Помилка видалення' });
    }
});

// ==========================================
// CONTENT PIPELINE
// ==========================================

// GET /api/art-director/content — List content items (with filters)
router.get('/content', async (req, res) => {
    try {
        const { status, category, assigned_to, priority, search, limit, offset } = req.query;
        const conditions = [];
        const params = [];
        let idx = 1;

        if (req.query.pipeline === 'true') conditions.push("c.status <> 'archived'");
        if (status) {
            conditions.push(`c.status = $${idx++}`);
            params.push(status);
        }
        if (category) {
            conditions.push(`c.category = $${idx++}`);
            params.push(category);
        }
        if (assigned_to) {
            conditions.push(`c.assigned_to = $${idx++}`);
            params.push(assigned_to);
        }
        if (priority) {
            conditions.push(`c.priority = $${idx++}`);
            params.push(priority);
        }
        if (search) {
            conditions.push(`(c.title ILIKE $${idx} OR c.notes ILIKE $${idx})`);
            params.push(`%${search}%`);
            idx++;
        }

        const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
        const lim = Math.max(1, Math.min(parseInt(limit) || 50, 200));
        const off = Math.max(0, parseInt(offset) || 0);

        const countResult = await pool.query(`SELECT COUNT(*) FROM content_items c ${where}`, params);
        const total = parseInt(countResult.rows[0].count);

        const result = await pool.query(
            `SELECT c.*, ct.name AS template_name, ct.format AS template_format
             FROM content_items c
             LEFT JOIN content_templates ct ON c.template_id = ct.id
             ${where}
             ORDER BY
                CASE c.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'normal' THEN 3 ELSE 4 END,
                c.updated_at DESC, c.id DESC
             LIMIT $${idx++} OFFSET $${idx++}`,
            [...params, lim, off]
        );

        res.json({ success: true, items: result.rows, total });
    } catch (err) {
        log.error('GET /content error', err);
        res.status(500).json({ success: false, error: 'Помилка завантаження контенту' });
    }
});

// GET /api/art-director/content/stats — Pipeline stats
router.get('/content/stats', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT status, COUNT(*) AS count FROM content_items GROUP BY status
        `);
        const stats = { draft: 0, in_review: 0, approved: 0, rejected: 0, published: 0, archived: 0 };
        for (const row of result.rows) {
            stats[row.status] = parseInt(row.count);
        }
        stats.total = Object.values(stats).reduce((a, b) => a + b, 0);
        res.json({ success: true, stats });
    } catch (err) {
        log.error('GET /content/stats error', err);
        res.status(500).json({ success: false, error: 'Помилка статистики' });
    }
});

// Keep /content/stats ahead of this parameterized route.
router.get('/content/:id', async (req, res) => {
    try {
        const { id } = req.params;
        if (!/^[1-9]\d*$/.test(id) || Number(id) > 2147483647) {
            return res.status(400).json({ success: false, error: 'Некоректний номер матеріалу' });
        }
        const result = await pool.query(
            `SELECT c.*, ct.name AS template_name, ct.format AS template_format
             FROM content_items c LEFT JOIN content_templates ct ON c.template_id = ct.id
             WHERE c.id = $1`, [id]
        );
        if (!result.rows.length) return res.status(404).json({ success: false, error: 'Матеріал не знайдено' });
        res.json({ success: true, item: result.rows[0] });
    } catch (err) {
        log.error('GET /content/:id error', err);
        res.status(500).json({ success: false, error: 'Помилка завантаження матеріалу' });
    }
});

async function validateContent(body, creating) {
    const errors = {};
    if (creating || Object.hasOwn(body, 'title')) {
        if (typeof body.title !== 'string' || !body.title.trim()) errors.title = 'Введіть назву матеріалу';
        else if (Array.from(body.title.trim()).length > 200) errors.title = 'Назва може містити до 200 символів';
    }
    if ((creating || Object.hasOwn(body, 'category')) &&
        !['poster', 'social', 'certificate', 'banner', 'print'].includes(body.category)) {
        errors.category = 'Виберіть категорію зі списку';
    }
    if (Object.hasOwn(body, 'priority') && !['low', 'normal', 'high', 'urgent'].includes(body.priority)) {
        errors.priority = 'Виберіть пріоритет зі списку';
    }
    if (Object.hasOwn(body, 'status') && !(creating && body.status === 'draft')) {
        errors.status = 'Змінюйте статус окремою дією у конвеєрі';
    }
    if (Object.hasOwn(body, 'field_values') &&
        (!body.field_values || typeof body.field_values !== 'object' || Array.isArray(body.field_values))) {
        errors.field_values = 'Перевірте поля шаблону';
    }
    if (body.assigned_to != null && (typeof body.assigned_to !== 'string' || Array.from(body.assigned_to).length > 50)) {
        errors.assigned_to = 'Вкажіть відповідального до 50 символів';
    }
    let templateCode = null;
    if (body.template_id != null) {
        const id = body.template_id;
        if (['number', 'string'].includes(typeof id) && /^[1-9]\d*$/.test(id) && Number(id) <= 2147483647) {
            const tpl = await pool.query('SELECT code FROM content_templates WHERE id = $1 AND is_active = true', [id]);
            templateCode = tpl.rows[0]?.code;
        }
        if (!templateCode) errors.template_id = 'Виберіть доступний шаблон';
    }
    return { errors, templateCode };
}

function invalidContent(res, errors) {
    return res.status(400).json({ success: false, error: Object.values(errors)[0], errors });
}

// POST /api/art-director/content — Create content item
router.post('/content', async (req, res) => {
    try {
        const { title, template_id, category, priority, field_values, notes, due_date, assigned_to } = req.body;
        const { errors, templateCode } = await validateContent(req.body, true);
        if (Object.keys(errors).length) return invalidContent(res, errors);
        if (template_id) {
            await pool.query('UPDATE content_templates SET use_count = use_count + 1 WHERE id = $1', [template_id]);
        }

        const result = await pool.query(
            `INSERT INTO content_items (title, template_id, template_code, category, priority, field_values, notes, due_date, assigned_to, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
            [title.trim(), template_id || null, templateCode, category, priority || 'normal',
             JSON.stringify(field_values || {}), notes || null, due_date || null,
             assigned_to || null, req.user?.username]
        );

        // Log creation
        await pool.query(
            `INSERT INTO content_approvals (content_id, from_status, to_status, comment, user_name)
             VALUES ($1, NULL, 'draft', 'Створено', $2)`,
            [result.rows[0].id, req.user?.username || 'system']
        );

        res.json({ success: true, item: result.rows[0] });
    } catch (err) {
        log.error('POST /content error', err);
        res.status(500).json({ success: false, error: 'Помилка створення контенту' });
    }
});

// PUT /api/art-director/content/:id — Update content item
router.put('/content/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const body = req.body;
        const { errors, templateCode } = await validateContent(body, false);
        if (Object.keys(errors).length) return invalidContent(res, errors);

        // Only these fixed column names enter SQL. Omission preserves the old value,
        // while explicit null clears optional fields, including the template link.
        const params = [id];
        const updates = [];
        for (const key of ['title', 'category', 'priority', 'notes', 'due_date', 'assigned_to', 'design_id']) {
            if (!Object.hasOwn(body, key)) continue;
            params.push(key === 'title' ? body.title.trim() : body[key]);
            updates.push(`${key} = $${params.length}`);
        }
        if (Object.hasOwn(body, 'template_id')) {
            params.push(body.template_id, templateCode);
            const ref = `$${params.length - 1}`;
            updates.push(`template_id = ${ref}, template_code = $${params.length}`);
            if (!Object.hasOwn(body, 'field_values')) {
                updates.push(`field_values = CASE WHEN template_id IS DISTINCT FROM ${ref}::int
                    THEN '{}'::jsonb ELSE field_values END`);
            }
        }
        if (Object.hasOwn(body, 'field_values')) {
            const cleared = body.template_id === null;
            params.push(JSON.stringify(cleared ? {} : body.field_values));
            updates.push(`field_values = $${params.length}`);
        }
        if (!updates.length) return res.status(400).json({ success: false, error: 'Немає змін для збереження' });
        const result = await pool.query(
            `UPDATE content_items SET ${updates.join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING *`,
            params
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Контент не знайдено' });
        }
        res.json({ success: true, item: result.rows[0] });
    } catch (err) {
        log.error('PUT /content/:id error', err);
        res.status(500).json({ success: false, error: 'Помилка оновлення' });
    }
});

// POST /api/art-director/content/:id/status — Change status (approval workflow)
router.post('/content/:id/status', async (req, res) => {
    const client = await pool.connect();
    try {
        const { id } = req.params;
        const { status, comment, expected_status } = req.body;

        const validStatuses = ['draft', 'in_review', 'approved', 'rejected', 'published', 'archived'];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ success: false, error: `Невалідний статус. Допустимі: ${validStatuses.join(', ')}` });
        }

        await client.query('BEGIN');

        const existing = await client.query('SELECT status FROM content_items WHERE id = $1 FOR UPDATE', [id]);
        if (existing.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Контент не знайдено' });
        }

        const fromStatus = existing.rows[0].status;
        const username = req.user?.username || 'system';

        // Transition validation
        const validTransitions = {
            draft: ['in_review', 'archived'],
            in_review: ['approved', 'rejected', 'draft'],
            approved: ['published', 'draft'],
            rejected: ['draft'],
            published: ['archived'],
            archived: ['draft']
        };

        const decided = ['approved', 'rejected'];
        if ((expected_status !== undefined && expected_status !== fromStatus) ||
            (decided.includes(status) && decided.includes(fromStatus))) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false, code: 'content_status_conflict', currentStatus: fromStatus,
                error: 'Статус матеріалу вже змінився. Перевірте поточний стан.'
            });
        }

        if (!validTransitions[fromStatus]?.includes(status)) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: `Перехід ${fromStatus} → ${status} неможливий`
            });
        }

        const updateFields = ['status = $1', 'updated_at = NOW()'];
        const updateParams = [status];
        let paramIdx = 2;

        if (status === 'approved' || status === 'rejected') {
            updateFields.push(`reviewed_by = $${paramIdx++}`);
            updateParams.push(username);
            updateFields.push(`reviewed_at = NOW()`);
            updateFields.push(`review_comment = $${paramIdx++}`);
            updateParams.push(comment || null);
        }
        if (status === 'published') {
            updateFields.push(`publish_date = $${paramIdx++}`);
            updateParams.push(new Date().toISOString().slice(0, 10));
        }

        updateParams.push(id);
        const result = await client.query(
            `UPDATE content_items SET ${updateFields.join(', ')} WHERE id = $${paramIdx} RETURNING *`,
            updateParams
        );

        // Log approval
        await client.query(
            `INSERT INTO content_approvals (content_id, from_status, to_status, comment, user_name)
             VALUES ($1, $2, $3, $4, $5)`,
            [id, fromStatus, status, comment || null, username]
        );

        await client.query('COMMIT');
        res.json({ success: true, item: result.rows[0] });
    } catch (err) {
        await client.query('ROLLBACK');
        log.error('POST /content/:id/status error', err);
        res.status(500).json({ success: false, error: 'Помилка зміни статусу' });
    } finally {
        client.release();
    }
});

// GET /api/art-director/content/:id/history — Approval history
router.get('/content/:id/history', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT * FROM content_approvals WHERE content_id = $1 ORDER BY created_at DESC, id DESC`,
            [req.params.id]
        );
        res.json({ success: true, history: result.rows });
    } catch (err) {
        log.error('GET /content/:id/history error', err);
        res.status(500).json({ success: false, error: 'Помилка завантаження історії' });
    }
});

// DELETE /api/art-director/content/:id
router.delete('/content/:id', async (req, res) => {
    try {
        await pool.query('DELETE FROM content_items WHERE id = $1', [req.params.id]);
        res.json({ success: true });
    } catch (err) {
        log.error('DELETE /content/:id error', err);
        res.status(500).json({ success: false, error: 'Помилка видалення' });
    }
});

// ==========================================
// COSTUMES — creative inventory, shared data source
// ==========================================
router.get('/costumes', async (req, res) => {
    try {
        const data = await costumeInventory.listCostumes();
        res.json({ success: true, data });
    } catch (err) {
        log.error('GET /costumes error', err);
        res.status(500).json({ success: false, error: 'Помилка завантаження костюмів' });
    }
});

router.post('/costumes', async (req, res) => {
    try {
        const data = await costumeInventory.createCostume(req.body);
        res.json({ success: true, data });
    } catch (err) {
        log.error('POST /costumes error', err);
        res.status(err.statusCode || 500).json({ success: false, error: err.statusCode ? err.message : 'Помилка створення костюму' });
    }
});

// ==========================================
// OVERVIEW — Dashboard summary
// ==========================================
router.get('/overview', async (req, res) => {
    try {
        // Pipeline stats
        const statsResult = await pool.query(`
            SELECT status, COUNT(*) AS count FROM content_items GROUP BY status
        `);
        const pipeline = { draft: 0, in_review: 0, approved: 0, rejected: 0, published: 0, archived: 0 };
        for (const row of statsResult.rows) {
            pipeline[row.status] = parseInt(row.count);
        }

        // Templates count
        const tplResult = await pool.query('SELECT COUNT(*) FROM content_templates WHERE is_active = true');
        const templateCount = parseInt(tplResult.rows[0].count);

        // Brand guidelines count
        const brandResult = await pool.query('SELECT COUNT(*) FROM brand_guidelines WHERE is_active = true');
        const brandCount = parseInt(brandResult.rows[0].count);

        // Recent items (last 5)
        const recentResult = await pool.query(`
            SELECT c.*, ct.name AS template_name
            FROM content_items c
            LEFT JOIN content_templates ct ON c.template_id = ct.id
            ORDER BY c.updated_at DESC, c.id DESC LIMIT 5
        `);

        // Urgent/overdue
        const today = new Date().toISOString().slice(0, 10);
        const urgentResult = await pool.query(
            `SELECT COUNT(*) FROM content_items
             WHERE status NOT IN ('published', 'archived')
               AND (priority = 'urgent' OR (due_date IS NOT NULL AND due_date < $1))`,
            [today]
        );

        res.json({
            success: true,
            pipeline,
            templateCount,
            brandCount,
            recentItems: recentResult.rows,
            urgentCount: parseInt(urgentResult.rows[0].count)
        });
    } catch (err) {
        log.error('GET /overview error', err);
        res.status(500).json({ success: false, error: 'Помилка завантаження' });
    }
});

module.exports = router;
