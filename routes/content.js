/**
 * routes/content.js — Content Matrix: posts CRUD, approval, social accounts (v42.0)
 */
const router = require('express').Router();
const { pool } = require('../db');
const { stripTags, sanitizeArray } = require('../utils/sanitize');
const { requireAction, authenticateToken } = require('../middleware/auth');
const { requireParkRecords } = require('../middleware/businessScopeGuard');
const { companyTexts } = require('../services/companyCard');
const { createLogger } = require('../utils/logger');

const log = createLogger('Content');
const { PLATFORMS, publicPost, readPost, updatePost, editFields, approvePost, schedulePost, conflict } = require('../lib/content-delivery');

function postError(res, err) {
    if (err.statusCode === 404 || err.statusCode === 409) {
        return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    log.error('Content post error', err);
    return res.status(500).json({ success: false, error: 'Помилка сервера' });
}

function validArrays(input) {
    return ['platforms', 'hashtags', 'media_urls'].every(key => input[key] === undefined ||
        (Array.isArray(input[key]) && input[key].every(item => typeof item === 'string' &&
            (key !== 'platforms' || PLATFORMS.includes(item)))));
}

router.use(authenticateToken);
router.use(requireParkRecords());

router.param('id', (req, res, next, val) => {
    if (val && !/^\d+$/.test(val)) return res.status(400).json({ error: 'Invalid ID format' });
    next();
});

// ==========================================
// POSTS CRUD
// ==========================================

// GET /api/content/posts — list posts (filter by week/year/platform/status)
router.get('/posts', async (req, res) => {
    try {
        const { week, year, platform, status, limit = 100, offset = 0 } = req.query;
        const params = [];
        const conds = [];

        if (week) { params.push(parseInt(week)); conds.push(`week_number = $${params.length}`); }
        if (year) { params.push(parseInt(year)); conds.push(`year = $${params.length}`); }
        if (platform) { params.push(platform); conds.push(`$${params.length} = ANY(platforms)`); }
        if (status) { params.push(status); conds.push(`cp.status = $${params.length}`); }

        let sql = `SELECT cp.*, cp.xmin::text AS revision, u.name AS creator_name, ua.name AS approver_name
                   FROM content_posts cp
                   LEFT JOIN users u ON u.id = cp.created_by
                   LEFT JOIN users ua ON ua.id = cp.approved_by`;
        if (conds.length) sql += ' WHERE ' + conds.join(' AND ');
        sql += ' ORDER BY COALESCE(cp.scheduled_at, cp.created_at) ASC';
        params.push(parseInt(limit)); sql += ` LIMIT $${params.length}`;
        params.push(parseInt(offset)); sql += ` OFFSET $${params.length}`;

        const result = await pool.query(sql, params);
        res.json({ success: true, data: result.rows.map(publicPost) });
    } catch (err) {
        log.error('GET /posts error', err);
        res.status(500).json({ success: false, error: 'Помилка сервера' });
    }
});

// GET /api/content/posts/:id
router.get('/posts/:id', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT cp.*, cp.xmin::text AS revision, u.name AS creator_name, ua.name AS approver_name
             FROM content_posts cp
             LEFT JOIN users u ON u.id = cp.created_by
             LEFT JOIN users ua ON ua.id = cp.approved_by
             WHERE cp.id = $1`, [req.params.id]);
        if (!result.rows.length) return res.status(404).json({ success: false, error: 'Пост не знайдено' });
        res.json({ success: true, data: publicPost(result.rows[0]) });
    } catch (err) {
        log.error('GET /posts/:id error', err);
        res.status(500).json({ success: false, error: 'Помилка сервера' });
    }
});

// POST /api/content/posts — create
router.post('/posts', async (req, res) => {
    try {
        const { title, body, media_urls, platforms, topic, hashtags, status,
                scheduled_at, week_number, year, day_of_week, notes, ai_generated } = req.body;
        if (!title) return res.status(400).json({ success: false, error: 'Назва обовʼязкова' });
        if ((status !== undefined && status !== 'draft') || !validArrays(req.body)) {
            return res.status(400).json({ success: false, error: 'Створіть чернетку з коректними каналами й матеріалами.' });
        }
        const safeTitle = stripTags(title);
        const safeBody = stripTags(body || '');
        const safeNotes = stripTags(notes || null);
        const safeHashtags = sanitizeArray(hashtags || []);

        const result = await pool.query(
            `INSERT INTO content_posts (title, body, media_urls, platforms, topic, hashtags, status,
             scheduled_at, week_number, year, day_of_week, notes, ai_generated, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *, xmin::text AS revision`,
            [safeTitle, safeBody, media_urls || '{}', platforms || '{}', topic || 'general',
             safeHashtags.length ? safeHashtags : '{}', 'draft', scheduled_at || null,
             week_number || null, year || null, day_of_week || null,
             safeNotes, ai_generated || false, req.user?.id || null]
        );
        log.info(`Post created: "${title}" by user ${req.user?.id}`);
        res.status(201).json({ success: true, data: result.rows[0] });
    } catch (err) {
        log.error('POST /posts error', err);
        res.status(500).json({ success: false, error: 'Помилка сервера' });
    }
});

// PUT /api/content/posts/:id — update
router.put('/posts/:id', async (req, res) => {
    try {
        const raw = req.body || {};
        if (!validArrays(raw) || ['title', 'body'].some(key => Object.hasOwn(raw, key) && typeof raw[key] !== 'string')) {
            throw conflict('Перевірте текст, канали та матеріали.');
        }
        const post = await readPost(pool, req.params.id, raw.revision);
        const changes = {};
        for (const field of ['title', 'body', 'notes']) {
            if (Object.hasOwn(raw, field)) changes[field] = stripTags(raw[field]);
        }
        if (Object.hasOwn(raw, 'hashtags')) changes.hashtags = sanitizeArray(raw.hashtags);
        for (const field of ['media_urls', 'platforms', 'topic', 'scheduled_at', 'week_number', 'year', 'day_of_week']) {
            if (Object.hasOwn(raw, field)) changes[field] = raw[field];
        }
        const saved = await updatePost(pool, post, editFields(post, changes, raw.status));
        res.json({ success: true, data: publicPost(saved) });
    } catch (err) { postError(res, err); }
});

router.put('/posts/:id/approve', requireAction('content.posts.review'), async (req, res) => {
    try {
        const post = await readPost(pool, req.params.id, req.body?.revision);
        const saved = await approvePost(pool, post, req.user.id);
        res.json({ success: true, data: publicPost(saved) });
    } catch (err) { postError(res, err); }
});

router.put('/posts/:id/reject', requireAction('content.posts.review'), async (req, res) => {
    try {
        const post = await readPost(pool, req.params.id, req.body?.revision);
        if (post.status !== 'pending_approval') throw conflict();
        const saved = await updatePost(pool, post, editFields(post, { notes: req.body.reason || post.notes }, 'draft'));
        res.json({ success: true, data: publicPost(saved) });
    } catch (err) { postError(res, err); }
});

// Preserve the existing authenticated Park scheduling scope. Approval of the
// exact post revision is enforced by schedulePost, independently of scheduling.
router.put('/posts/:id/schedule', async (req, res) => {
    try {
        const post = await readPost(pool, req.params.id, req.body?.revision);
        const saved = await schedulePost(pool, post, req.body.scheduled_at);
        res.json({ success: true, data: publicPost(saved) });
    } catch (err) { postError(res, err); }
});

// PUT /api/content/posts/:id/regenerate — mock AI regeneration
router.put('/posts/:id/regenerate', async (req, res) => {
    try {
        const post = await readPost(pool, req.params.id, req.body?.revision);
        const company = companyTexts();
        const mockBodies = [
            `🎉 Запрошуємо на ${post.topic || 'свято'} ${company.postIn}!\n\nНезабутні емоції для дітей та дорослих. Деталі за посиланням у шапці профілю 👆`,
            `✨ ${post.title}\n\nКожного дня ми створюємо магію для ваших дітей! Приходьте ${company.postTo} — тут завжди весело 🎭`,
            `🌟 Новинка ${company.postIn}!\n\n${post.title} — це те, що ваші діти точно полюблять. Бронюйте вже зараз! 📞`,
        ];
        const newBody = mockBodies[Math.floor(Math.random() * mockBodies.length)];

        const saved = await updatePost(pool, post, editFields(post, { body: newBody, ai_generated: true }, 'draft'));
        res.json({ success: true, data: publicPost(saved) });
    } catch (err) { postError(res, err); }
});

// DELETE /api/content/posts/:id
router.delete('/posts/:id', async (req, res) => {
    try {
        const result = await pool.query("DELETE FROM content_posts WHERE id = $1 AND status <> 'publishing' RETURNING id", [req.params.id]);
        if (!result.rows.length) return res.status(404).json({ success: false, error: 'Пост не знайдено' });
        res.json({ success: true });
    } catch (err) {
        log.error('DELETE /posts/:id error', err);
        res.status(500).json({ success: false, error: 'Помилка сервера' });
    }
});

// ==========================================
// WEEKLY PLAN GENERATION (mock)
// ==========================================

router.post('/generate-week', async (req, res) => {
    try {
        const { week_number, year, platforms = ['instagram', 'telegram'], topics } = req.body;
        if (!week_number || !year) return res.status(400).json({ success: false, error: 'Тиждень і рік обовʼязкові' });

        // Guard: check if week already has posts
        const existing = await pool.query(
            'SELECT COUNT(*) AS cnt FROM content_posts WHERE week_number = $1 AND year = $2',
            [week_number, year]
        );
        if (parseInt(existing.rows[0].cnt) > 0) {
            return res.status(400).json({
                success: false,
                error: `Тиждень ${week_number}/${year} вже має ${existing.rows[0].cnt} постів. Видаліть існуючі або оберіть інший тиждень.`
            });
        }

        const topicList = topics && topics.length ? topics : ['animation', 'quest', 'birthday', 'show', 'masterclass'];
        const dayNames = ['Понеділок', 'Вівторок', 'Середа', 'Четвер', 'Пʼятниця', 'Субота', 'Неділя'];
        const posts = [];

        const count = Math.min(topicList.length, 7);
        for (let i = 0; i < count; i++) {
            const topic = topicList[i % topicList.length];
            const dayOfWeek = i + 1;
            const title = `${topic === 'animation' ? '🎭 Анімація' : topic === 'quest' ? '🔍 Квест' : topic === 'birthday' ? '🎂 День народження' : topic === 'show' ? '🎪 Шоу' : topic === 'masterclass' ? '🎨 Майстер-клас' : '📱 Пост'} — ${dayNames[i]}`;
            const body = `✨ ${title}\n\nЗапрошуємо ${companyTexts().postTo}! Деталі та бронювання: 📞`;

            const result = await pool.query(
                `INSERT INTO content_posts (title, body, platforms, topic, status, week_number, year, day_of_week, ai_generated, created_by)
                 VALUES ($1, $2, $3, $4, 'draft', $5, $6, $7, true, $8) RETURNING *`,
                [title, body, platforms, topic, week_number, year, dayOfWeek, req.user?.id || null]
            );
            posts.push(result.rows[0]);
        }
        log.info(`Generated ${posts.length} posts for week ${week_number}/${year}`);
        res.json({ success: true, data: posts, count: posts.length });
    } catch (err) {
        log.error('POST /generate-week error', err);
        res.status(500).json({ success: false, error: 'Помилка сервера' });
    }
});

// ==========================================
// TEMPLATES
// ==========================================

router.get('/templates', async (req, res) => {
    try {
        const { platform, topic } = req.query;
        const params = []; const conds = ['is_active = true'];
        if (platform) { params.push(platform); conds.push(`platform = $${params.length}`); }
        if (topic) { params.push(topic); conds.push(`topic = $${params.length}`); }
        const result = await pool.query(`SELECT * FROM content_post_templates WHERE ${conds.join(' AND ')} ORDER BY name`, params);
        res.json({ success: true, data: result.rows });
    } catch (err) {
        log.error('GET /templates error', err);
        res.status(500).json({ success: false, error: 'Помилка сервера' });
    }
});

router.post('/templates', requireAction('content.templates.manage'), async (req, res) => {
    try {
        const { name, platform, topic, body_template, hashtags, media_type } = req.body;
        if (!name || !platform) return res.status(400).json({ success: false, error: 'Назва і платформа обовʼязкові' });
        const result = await pool.query(
            `INSERT INTO content_post_templates (name, platform, topic, body_template, hashtags, media_type)
             VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
            [name, platform, topic, body_template, hashtags || '{}', media_type]
        );
        res.status(201).json({ success: true, data: result.rows[0] });
    } catch (err) {
        log.error('POST /templates error', err);
        res.status(500).json({ success: false, error: 'Помилка сервера' });
    }
});

// ==========================================
// SOCIAL ACCOUNTS
// ==========================================

router.get('/accounts', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, platform, account_name, account_id, is_connected, connected_at, config,
             created_at, updated_at FROM social_accounts ORDER BY platform`
        );
        res.json({ success: true, data: result.rows });
    } catch (err) {
        log.error('GET /accounts error', err);
        res.status(500).json({ success: false, error: 'Помилка сервера' });
    }
});

router.put('/accounts/:platform', requireAction('content.accounts.manage'), async (req, res) => {
    try {
        const { account_name, account_id, is_connected, config } = req.body;
        const result = await pool.query(
            `UPDATE social_accounts SET
             account_name = COALESCE($1, account_name), account_id = COALESCE($2, account_id),
             is_connected = COALESCE($3, is_connected), config = COALESCE($4, config),
             connected_at = CASE WHEN $3 = true THEN NOW() ELSE connected_at END,
             updated_at = NOW()
             WHERE platform = $5 RETURNING *`,
            [account_name, account_id, is_connected, config ? JSON.stringify(config) : null, req.params.platform]
        );
        if (!result.rows.length) return res.status(404).json({ success: false, error: 'Платформу не знайдено' });
        res.json({ success: true, data: result.rows[0] });
    } catch (err) {
        log.error('PUT /accounts/:platform error', err);
        res.status(500).json({ success: false, error: 'Помилка сервера' });
    }
});

// ==========================================
// STATS
// ==========================================

router.get('/stats', async (req, res) => {
    try {
        const { week, year } = req.query;
        const params = []; const conds = [];
        if (week) { params.push(parseInt(week)); conds.push(`week_number = $${params.length}`); }
        if (year) { params.push(parseInt(year)); conds.push(`year = $${params.length}`); }

        const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
        const result = await pool.query(`
            SELECT
                COUNT(*) AS total,
                COUNT(*) FILTER (WHERE status = 'draft') AS drafts,
                COUNT(*) FILTER (WHERE status = 'pending_approval') AS pending,
                COUNT(*) FILTER (WHERE status = 'approved') AS approved,
                COUNT(*) FILTER (WHERE status = 'scheduled') AS scheduled,
                COUNT(*) FILTER (WHERE status = 'published') AS published,
                COUNT(*) FILTER (WHERE status = 'partial') AS partial,
                COUNT(*) FILTER (WHERE status IN ('publishing','pending','unknown')) AS unconfirmed,
                COUNT(*) FILTER (WHERE status = 'failed') AS failed
            FROM content_posts ${where}
        `, params);
        res.json({ success: true, data: result.rows[0] });
    } catch (err) {
        log.error('GET /stats error', err);
        res.status(500).json({ success: false, error: 'Помилка сервера' });
    }
});

module.exports = router;
