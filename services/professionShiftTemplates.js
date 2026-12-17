'use strict';

/**
 * Named shift templates per profession (table from migration 473).
 * A template is a name, a start, an end and the ISO weekdays (1 = Monday) it
 * applies to. A template prefills the schedule. Pay stays hourly unless the
 * template is a fixed share (migration 475): pay_mode 'fixed_share' pays
 * pay_share of the profession's fixed per-shift (day) rate, whatever the length.
 */

const { normalizeProfessionKey } = require('./professions');

const ALL_WEEKDAYS = Object.freeze([1, 2, 3, 4, 5, 6, 7]);
const MAX_TEMPLATES_PER_PROFESSION = 12;
const PAY_MODES = Object.freeze(['hourly', 'fixed_share']);
const DEFAULT_PAY_SHARE = 0.5;
const TEMPLATE_COLUMNS = 'id, profession_key, name, start_time, end_time, weekdays, sort_order, is_active, pay_mode, pay_share';

/**
 * Built-in templates a profession gets while it has no saved template rows at all.
 * They live in code, not in a seed, so migration 473 stays schema-only. Saving or
 * switching one off in HR writes a real row, and from then on only rows apply.
 */
// Г20 owner decision 2026-12-17: «Вечірня» pays half of the profession's fixed per-shift (day) rate.
const EVENING_DEFAULT = Object.freeze({
    name: 'Вечірня', start: '15:30', end: '20:00', weekdays: ALL_WEEKDAYS, sortOrder: 10,
    payMode: 'fixed_share', payShare: 0.5
});
const DEFAULT_SHIFT_TEMPLATES = Object.freeze({
    wardrobe: Object.freeze([EVENING_DEFAULT]),
    waiter: Object.freeze([EVENING_DEFAULT])
});
/** Sentinel a schedule segment carries when it was picked from a built-in template that has no row yet. */
const DEFAULT_TEMPLATE_REF = 'default';

function defaultShiftTemplates(professionKey) {
    return (DEFAULT_SHIFT_TEMPLATES[professionKey] || []).map(template => ({
        id: null,
        professionKey,
        name: template.name,
        start: template.start,
        end: template.end,
        weekdays: [...template.weekdays],
        sortOrder: template.sortOrder,
        isActive: true,
        payMode: template.payMode,
        payShare: template.payShare,
        isDefault: true
    }));
}

class ShiftTemplateError extends Error {
    constructor(message, statusCode = 400, code = 'INVALID_SHIFT_TEMPLATE') {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
    }
}

function normalizeTemplateTime(value) {
    const match = String(value ?? '').trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours > 23 || minutes > 59) return null;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function normalizeTemplateWeekdays(value) {
    const raw = Array.isArray(value) ? value : String(value ?? '').split(',');
    const days = [...new Set(raw.map(Number).filter(day => Number.isInteger(day) && day >= 1 && day <= 7))];
    return days.sort((a, b) => a - b);
}

function normalizePayShare(value) {
    if (value === null || value === undefined || value === '') return null;
    const share = Number(String(value).replace(',', '.'));
    if (!Number.isFinite(share) || share <= 0 || share > 1) return NaN;
    return Math.round(share * 100) / 100;
}

function normalizeShiftTemplateRow(row = {}) {
    const payMode = row.pay_mode === 'fixed_share' ? 'fixed_share' : 'hourly';
    const payShare = payMode === 'fixed_share' ? normalizePayShare(row.pay_share) : null;
    return {
        id: Number(row.id),
        professionKey: row.profession_key,
        name: row.name,
        start: normalizeTemplateTime(row.start_time),
        end: normalizeTemplateTime(row.end_time),
        weekdays: normalizeTemplateWeekdays(row.weekdays || ALL_WEEKDAYS),
        sortOrder: Number(row.sort_order) || 0,
        isActive: row.is_active !== false,
        payMode,
        payShare: Number.isNaN(payShare) ? null : payShare
    };
}

function normalizeShiftTemplatePayload(payload = {}, current = null) {
    const pick = (key, fallback) => (Object.prototype.hasOwnProperty.call(payload, key) ? payload[key] : fallback);
    const name = String(pick('name', current?.name) ?? '').trim().replace(/\s+/g, ' ');
    if (!name) throw new ShiftTemplateError('Вкажіть назву зміни.');
    if (name.length > 80) throw new ShiftTemplateError('Назва зміни задовга (до 80 символів).');
    const start = normalizeTemplateTime(pick('start', current?.start));
    const end = normalizeTemplateTime(pick('end', current?.end));
    if (!start || !end) throw new ShiftTemplateError('Вкажіть початок і кінець у форматі ГГ:ХХ.');
    if (start === end) throw new ShiftTemplateError('Початок і кінець зміни мають відрізнятися.');
    const weekdays = normalizeTemplateWeekdays(pick('weekdays', current?.weekdays || ALL_WEEKDAYS));
    if (!weekdays.length) throw new ShiftTemplateError('Виберіть хоча б один день тижня.');
    const sortOrder = Number(pick('sortOrder', current?.sortOrder ?? 100));
    const isActive = pick('isActive', current ? current.isActive : true) !== false;
    const payMode = String(pick('payMode', current?.payMode ?? 'hourly') ?? 'hourly').trim();
    if (!PAY_MODES.includes(payMode)) throw new ShiftTemplateError('Невідомий спосіб оплати зміни.');
    let payShare = null;
    if (payMode === 'fixed_share') {
        const rawShare = pick('payShare', current?.payShare ?? DEFAULT_PAY_SHARE);
        payShare = normalizePayShare(rawShare === null || rawShare === '' ? DEFAULT_PAY_SHARE : rawShare);
        if (payShare === null || Number.isNaN(payShare)) {
            throw new ShiftTemplateError('Частка денної ставки має бути більшою за 0 і не більшою за 1.');
        }
    }
    return {
        name,
        start,
        end,
        weekdays,
        sortOrder: Number.isFinite(sortOrder) ? Math.max(0, Math.min(10000, Math.round(sortOrder))) : 100,
        isActive,
        payMode,
        payShare
    };
}

function requireProfessionKey(value) {
    const key = normalizeProfessionKey(value);
    if (!key) throw new ShiftTemplateError('Невідома професія.', 404, 'PROFESSION_NOT_FOUND');
    return key;
}

async function listProfessionShiftTemplates(db, professionKey, options = {}) {
    const key = requireProfessionKey(professionKey);
    const includeInactive = options.includeInactive === true;
    const result = await db.query(
        `SELECT ${TEMPLATE_COLUMNS}
         FROM profession_shift_templates
         WHERE profession_key = $1 ${includeInactive ? '' : 'AND is_active = true'}
         ORDER BY is_active DESC, sort_order ASC, start_time ASC, id ASC`,
        [key]
    );
    if (result.rows.length) return result.rows.map(normalizeShiftTemplateRow);
    if (includeInactive) return defaultShiftTemplates(key);
    const anyRow = await db.query('SELECT 1 FROM profession_shift_templates WHERE profession_key = $1 LIMIT 1', [key]);
    return anyRow.rows.length ? [] : defaultShiftTemplates(key);
}

/** Active templates of every profession, keyed by profession key. */
async function loadActiveShiftTemplatesByProfession(db, professionKeys = null) {
    const keys = Array.isArray(professionKeys)
        ? [...new Set(professionKeys.map(normalizeProfessionKey).filter(Boolean))]
        : null;
    if (keys && !keys.length) return {};
    // Inactive rows are read too: any saved row, even a switched-off one, replaces the built-in defaults.
    const result = await db.query(
        `SELECT ${TEMPLATE_COLUMNS}
         FROM profession_shift_templates
         ${keys ? 'WHERE profession_key = ANY($1::text[])' : ''}
         ORDER BY profession_key, sort_order ASC, start_time ASC, id ASC`,
        keys ? [keys] : []
    );
    const byProfession = {};
    const withRows = new Set();
    for (const row of result.rows) {
        withRows.add(row.profession_key);
        if (row.is_active === false) continue;
        const template = normalizeShiftTemplateRow(row);
        (byProfession[template.professionKey] ||= []).push(template);
    }
    for (const key of Object.keys(DEFAULT_SHIFT_TEMPLATES)) {
        if (withRows.has(key) || (keys && !keys.includes(key))) continue;
        byProfession[key] = defaultShiftTemplates(key);
    }
    return byProfession;
}

/**
 * A segment picked from a built-in template needs a real row to link to, so payroll
 * can read its pay rule. The row is written here, on that first save, not by a
 * migration or at startup. It is written only while the profession still has no
 * saved rows (so the built-in template is what HR shows) and the hours still match it.
 * Returns the template id, or null when the block should be paid hourly.
 */
async function ensureDefaultShiftTemplate(db, professionKey, start, end, actor = 'schedule_default') {
    const key = normalizeProfessionKey(professionKey);
    const template = (DEFAULT_SHIFT_TEMPLATES[key] || [])
        .find(item => item.start === normalizeTemplateTime(start) && item.end === normalizeTemplateTime(end));
    if (!template) return null;
    const existing = await db.query(
        `SELECT ${TEMPLATE_COLUMNS} FROM profession_shift_templates WHERE profession_key = $1`,
        [key]
    );
    const sameRow = rows => rows.map(normalizeShiftTemplateRow).find(row => row.isActive
        && row.name === template.name && row.start === template.start && row.end === template.end);
    if (existing.rows.length) return sameRow(existing.rows)?.id ?? null;
    const inserted = await db.query(
        `INSERT INTO profession_shift_templates
            (profession_key, name, start_time, end_time, weekdays, sort_order, is_active, pay_mode, pay_share, created_by, updated_by)
         VALUES ($1, $2, $3::time, $4::time, $5::smallint[], $6, true, $7, $8, $9, $9)
         ON CONFLICT (profession_key, name) DO NOTHING
         RETURNING ${TEMPLATE_COLUMNS}`,
        [key, template.name, template.start, template.end, [...template.weekdays], template.sortOrder,
            template.payMode, template.payShare, actor]
    );
    if (inserted.rows.length) return normalizeShiftTemplateRow(inserted.rows[0]).id;
    // Another save created it a moment earlier.
    const again = await db.query(
        `SELECT ${TEMPLATE_COLUMNS} FROM profession_shift_templates WHERE profession_key = $1 AND name = $2`,
        [key, template.name]
    );
    return sameRow(again.rows)?.id ?? null;
}

async function assertProfessionExists(db, key) {
    const result = await db.query('SELECT 1 FROM hr_professions WHERE key = $1 LIMIT 1', [key]);
    if (!result.rows.length) throw new ShiftTemplateError('Професію не знайдено.', 404, 'PROFESSION_NOT_FOUND');
}

async function createProfessionShiftTemplate(db, professionKey, payload = {}, actor = null) {
    const key = requireProfessionKey(professionKey);
    await assertProfessionExists(db, key);
    const data = normalizeShiftTemplatePayload(payload);
    const count = await db.query(
        'SELECT COUNT(*)::int AS total FROM profession_shift_templates WHERE profession_key = $1 AND is_active = true',
        [key]
    );
    if (data.isActive && Number(count.rows[0]?.total || 0) >= MAX_TEMPLATES_PER_PROFESSION) {
        throw new ShiftTemplateError(`У професії може бути до ${MAX_TEMPLATES_PER_PROFESSION} активних змін.`);
    }
    try {
        const result = await db.query(
            `INSERT INTO profession_shift_templates
                (profession_key, name, start_time, end_time, weekdays, sort_order, is_active, pay_mode, pay_share, created_by, updated_by)
             VALUES ($1, $2, $3::time, $4::time, $5::smallint[], $6, $7, $8, $9, $10, $10)
             RETURNING ${TEMPLATE_COLUMNS}`,
            [key, data.name, data.start, data.end, data.weekdays, data.sortOrder, data.isActive, data.payMode, data.payShare, actor]
        );
        return normalizeShiftTemplateRow(result.rows[0]);
    } catch (err) {
        if (err.code === '23505') throw new ShiftTemplateError('Зміна з такою назвою вже є в цій професії.', 409, 'SHIFT_TEMPLATE_EXISTS');
        throw err;
    }
}

async function updateProfessionShiftTemplate(db, professionKey, templateId, payload = {}, actor = null) {
    const key = requireProfessionKey(professionKey);
    const id = Number(templateId);
    if (!Number.isInteger(id) || id <= 0) throw new ShiftTemplateError('Зміну не знайдено.', 404, 'SHIFT_TEMPLATE_NOT_FOUND');
    const currentResult = await db.query(
        `SELECT ${TEMPLATE_COLUMNS}
         FROM profession_shift_templates WHERE id = $1 AND profession_key = $2`,
        [id, key]
    );
    if (!currentResult.rows.length) throw new ShiftTemplateError('Зміну не знайдено.', 404, 'SHIFT_TEMPLATE_NOT_FOUND');
    const data = normalizeShiftTemplatePayload(payload, normalizeShiftTemplateRow(currentResult.rows[0]));
    try {
        const result = await db.query(
            `UPDATE profession_shift_templates SET
                name = $1, start_time = $2::time, end_time = $3::time, weekdays = $4::smallint[],
                sort_order = $5, is_active = $6, pay_mode = $7, pay_share = $8, updated_by = $9, updated_at = NOW()
             WHERE id = $10 AND profession_key = $11
             RETURNING ${TEMPLATE_COLUMNS}`,
            [data.name, data.start, data.end, data.weekdays, data.sortOrder, data.isActive, data.payMode, data.payShare, actor, id, key]
        );
        return normalizeShiftTemplateRow(result.rows[0]);
    } catch (err) {
        if (err.code === '23505') throw new ShiftTemplateError('Зміна з такою назвою вже є в цій професії.', 409, 'SHIFT_TEMPLATE_EXISTS');
        throw err;
    }
}

module.exports = {
    ALL_WEEKDAYS,
    DEFAULT_PAY_SHARE,
    DEFAULT_SHIFT_TEMPLATES,
    DEFAULT_TEMPLATE_REF,
    MAX_TEMPLATES_PER_PROFESSION,
    PAY_MODES,
    defaultShiftTemplates,
    ensureDefaultShiftTemplate,
    normalizePayShare,
    ShiftTemplateError,
    normalizeTemplateTime,
    normalizeTemplateWeekdays,
    normalizeShiftTemplateRow,
    normalizeShiftTemplatePayload,
    listProfessionShiftTemplates,
    loadActiveShiftTemplatesByProfession,
    createProfessionShiftTemplate,
    updateProfessionShiftTemplate
};
