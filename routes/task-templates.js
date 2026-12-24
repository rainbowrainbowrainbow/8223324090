/**
 * routes/task-templates.js — Recurring task templates CRUD (v7.9)
 */
const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { authenticateToken } = require('../middleware/auth');
const {
    VALID_TASK_CATEGORIES,
    normalizeTaskCategory,
    normalizeTaskSubcategory,
    normalizeOwnerRole,
    normalizeSlaMinutes
} = require('../services/taskTaxonomy');
const {
    activeTaskBusinessContext,
    ensureTaskBusinessScope,
    ensureWritableTaskBusinessScope,
    pushTaskBusinessScopeCondition
} = require('../services/taskBusinessScope');
const { canUseTaskRouteCapability } = require('../services/taskPolicy');

const log = createLogger('TaskTemplates');

// All task-templates routes require authentication
router.use(authenticateToken);

const VALID_PATTERNS = ['daily', 'weekly', 'weekdays', 'custom'];
const VALID_PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const VALID_CATEGORIES = VALID_TASK_CATEGORIES;
const VALID_TASK_KINDS = ['action', 'reminder', 'followup', 'deep_work', 'routine', 'waiting', 'idea', 'decision'];

// Owner decision 2026-12-24: only the author and management roles (tasks.delete)
// may change or delete a template. Creating one stays as it was.
function canManageTemplate(user, row) {
    const username = String(user?.username || '');
    return Boolean(username && row.created_by === username) || canUseTaskRouteCapability(user, 'delete');
}

async function findManageableTemplate(req, res, businessScope) {
    const params = [req.params.id];
    const businessCondition = pushTaskBusinessScopeCondition(params, businessScope, '');
    const { rows } = await pool.query(`SELECT * FROM task_templates WHERE id = $1 AND ${businessCondition}`, params);
    if (!rows.length) {
        res.status(404).json({ error: 'Template not found' });
        return null;
    }
    if (!canManageTemplate(req.user, rows[0])) {
        res.status(403).json({ error: 'Змінити або видалити шаблон може лише автор чи керівник.', code: 'TASK_TEMPLATE_FORBIDDEN' });
        return null;
    }
    return rows[0];
}

function mapTemplateRow(row, user) {
    return {
        id: row.id,
        title: row.title,
        description: row.description,
        priority: row.priority,
        category: row.category || 'admin',
        subcategory: row.subcategory || null,
        defaultTaskKind: VALID_TASK_KINDS.includes(row.default_task_kind) ? row.default_task_kind : 'action',
        ownerRole: row.owner_role || null,
        slaMinutes: row.sla_minutes || null,
        assignedTo: row.assigned_to,
        recurrencePattern: row.recurrence_pattern,
        recurrenceDays: row.recurrence_days,
        isActive: row.is_active,
        businessContext: row.business_context || 'event_genix',
        createdBy: row.created_by,
        createdAt: row.created_at,
        canManage: canManageTemplate(user, row)
    };
}

// GET /api/task-templates
router.get('/', async (req, res) => {
    try {
        const { active } = req.query;
        const businessScope = ensureTaskBusinessScope(req, res);
        if (!businessScope) return;
        const params = [];
        const conditions = [pushTaskBusinessScopeCondition(params, businessScope, '')];
        if (active === 'true') {
            conditions.push('is_active = true');
        }
        const query = `SELECT * FROM task_templates WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`;
        const result = await pool.query(query, params);
        res.json(result.rows.map(row => mapTemplateRow(row, req.user)));
    } catch (err) {
        log.error('Get error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/task-templates
router.post('/', async (req, res) => {
    try {
        const businessScope = ensureWritableTaskBusinessScope(req, res);
        if (!businessScope) return;
        const { title, description, priority, category, subcategory, assignedTo, recurrencePattern, recurrenceDays } = req.body;
        if (!title || !title.trim()) return res.status(400).json({ error: 'title required' });
        if (!VALID_PATTERNS.includes(recurrencePattern)) {
            return res.status(400).json({ error: 'Invalid recurrence pattern' });
        }
        if (recurrencePattern === 'custom' && !recurrenceDays) {
            return res.status(400).json({ error: 'recurrenceDays required for custom pattern' });
        }

        const templatePriority = VALID_PRIORITIES.includes(priority) ? priority : 'normal';
        const templateCategory = normalizeTaskCategory(category === 'personal' ? 'admin' : category, 'admin');
        const templateSubcategory = normalizeTaskSubcategory(templateCategory, subcategory);
        const defaultTaskKind = VALID_TASK_KINDS.includes(req.body.defaultTaskKind || req.body.default_task_kind)
            ? (req.body.defaultTaskKind || req.body.default_task_kind)
            : 'action';
        const ownerRole = normalizeOwnerRole(req.body.ownerRole || req.body.owner_role);
        const slaMinutes = normalizeSlaMinutes(req.body.slaMinutes || req.body.sla_minutes);
        const username = req.user?.username || 'system';
        const businessContext = activeTaskBusinessContext(businessScope);

        const result = await pool.query(
            `INSERT INTO task_templates (business_context, title, description, priority, category, subcategory, assigned_to,
             recurrence_pattern, recurrence_days, created_by, default_task_kind, owner_role, sla_minutes)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
            [businessContext, title.trim(), description || null, templatePriority, templateCategory, templateSubcategory, assignedTo || null,
             recurrencePattern, recurrenceDays || null, username, defaultTaskKind, ownerRole, slaMinutes]
        );
        res.json({ success: true, template: mapTemplateRow(result.rows[0], req.user) });
    } catch (err) {
        log.error('Create error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PUT /api/task-templates/:id
router.put('/:id', async (req, res) => {
    try {
        const businessScope = ensureWritableTaskBusinessScope(req, res);
        if (!businessScope) return;
        const { id } = req.params;
        const { title, description, priority, category, subcategory, assignedTo, recurrencePattern, recurrenceDays, isActive } = req.body;
        if (!title || !title.trim()) return res.status(400).json({ error: 'title required' });
        if (!VALID_PATTERNS.includes(recurrencePattern)) {
            return res.status(400).json({ error: 'Invalid recurrence pattern' });
        }

        if (!await findManageableTemplate(req, res, businessScope)) return;
        const templatePriority = VALID_PRIORITIES.includes(priority) ? priority : 'normal';
        const templateCategory = normalizeTaskCategory(category === 'personal' ? 'admin' : category, 'admin');
        const templateSubcategory = normalizeTaskSubcategory(templateCategory, subcategory);
        const defaultTaskKind = VALID_TASK_KINDS.includes(req.body.defaultTaskKind || req.body.default_task_kind)
            ? (req.body.defaultTaskKind || req.body.default_task_kind)
            : 'action';
        const ownerRole = normalizeOwnerRole(req.body.ownerRole || req.body.owner_role);
        const slaMinutes = normalizeSlaMinutes(req.body.slaMinutes || req.body.sla_minutes);
        const params = [title.trim(), description || null, templatePriority, templateCategory, templateSubcategory, assignedTo || null,
             recurrencePattern, recurrenceDays || null, isActive !== false,
             defaultTaskKind, ownerRole, slaMinutes, id];
        const businessCondition = pushTaskBusinessScopeCondition(params, businessScope, '');

        await pool.query(
            `UPDATE task_templates SET title=$1, description=$2, priority=$3, category=$4, subcategory=$5, assigned_to=$6,
             recurrence_pattern=$7, recurrence_days=$8, is_active=$9, default_task_kind=$10,
             owner_role=$11, sla_minutes=$12 WHERE id=$13 AND ${businessCondition}`,
            params
        );
        const readParams = [id];
        const readBusinessCondition = pushTaskBusinessScopeCondition(readParams, businessScope, '');
        const updated = await pool.query(`SELECT * FROM task_templates WHERE id = $1 AND ${readBusinessCondition}`, readParams);
        if (updated.rows.length === 0) return res.status(404).json({ error: 'Template not found' });
        res.json({ success: true, template: mapTemplateRow(updated.rows[0], req.user) });
    } catch (err) {
        log.error('Update error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/task-templates/:id
router.delete('/:id', async (req, res) => {
    try {
        const businessScope = ensureWritableTaskBusinessScope(req, res);
        if (!businessScope) return;
        if (!await findManageableTemplate(req, res, businessScope)) return;
        const { id } = req.params;
        const params = [id];
        const businessCondition = pushTaskBusinessScopeCondition(params, businessScope, '');
        const result = await pool.query(`DELETE FROM task_templates WHERE id = $1 AND ${businessCondition} RETURNING id`, params);
        if (result.rows.length === 0) return res.status(404).json({ error: 'Template not found' });
        res.json({ success: true });
    } catch (err) {
        log.error('Delete error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

module.exports = router;
