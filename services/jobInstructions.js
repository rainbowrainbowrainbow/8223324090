'use strict';

const { resolveCapability } = require('./accountAccessPolicy');
const { resolveBusinessScope } = require('./businessContext');
const { hasCurrentParkScheduleMembership } = require('./parkStaffScheduleAccess');
const { loadProfileEmployee } = require('./profileEmployee');
const { scheduleableStaffWhere } = require('./staffOperationalFilters');
const {
    curateProfessionCatalogRows,
    normalizeRequestedProfessionKey,
    staffProfessionKeys
} = require('./professions');

const MANAGE = 'hr.staff.manage';
const LIMITS = Object.freeze({ title: 200, versionLabel: 40, changeNote: 2000, sections: 80, heading: 300, body: 30000, total: 400000 });
const VERSION_META = `id, profession_key, status, version_number, version_label, title, importance, change_note, revision,
    created_by_name, updated_by_name, published_by_name, created_at, updated_at, published_at`;

function instructionError(message, status, code) {
    return Object.assign(new Error(message), { status, code });
}

function canManageJobInstructions(req, { write = false } = {}) {
    return Boolean(hasCurrentParkScheduleMembership(req)
        && resolveCapability(req.user, MANAGE, { type: 'action' }).allowed
        && (!write || resolveBusinessScope(req).canWrite === true));
}

function cleanText(value, limit, field, { multiline = false } = {}) {
    if (value !== undefined && value !== null && typeof value !== 'string') {
        throw instructionError(`Поле «${field}» має бути текстом`, 400, 'JOB_INSTRUCTION_INVALID');
    }
    let text = String(value ?? '').replace(/\u0000/g, '').replace(/\r\n?/g, '\n').trim();
    if (!multiline) text = text.replace(/\s+/g, ' ');
    // Never cut the owner's wording silently: too long is an error, not a shorter text.
    if (text.length > limit) {
        throw instructionError(`Поле «${field}» задовге: найбільше ${limit} символів`, 400, 'JOB_INSTRUCTION_TOO_LONG');
    }
    return text;
}

function normalizeDraft(payload = {}) {
    const title = cleanText(payload.title, LIMITS.title, 'Назва');
    if (!title) throw instructionError('Вкажіть назву інструкції', 400, 'JOB_INSTRUCTION_INVALID');
    if (!Array.isArray(payload.sections) || !payload.sections.length) {
        throw instructionError('Додайте хоча б один розділ', 400, 'JOB_INSTRUCTION_INVALID');
    }
    if (payload.sections.length > LIMITS.sections) {
        throw instructionError(`Забагато розділів: найбільше ${LIMITS.sections}`, 400, 'JOB_INSTRUCTION_TOO_LONG');
    }
    const sections = payload.sections.map((section, index) => {
        const heading = cleanText(section?.heading, LIMITS.heading, `Розділ ${index + 1}: заголовок`);
        const body = cleanText(section?.body, LIMITS.body, `Розділ ${index + 1}: текст`, { multiline: true });
        if (!heading || !body) {
            throw instructionError(`Розділ ${index + 1}: заповніть заголовок і текст`, 400, 'JOB_INSTRUCTION_INVALID');
        }
        return { heading, body };
    });
    if (sections.reduce((sum, item) => sum + item.heading.length + item.body.length, 0) > LIMITS.total) {
        throw instructionError('Інструкція задовга', 400, 'JOB_INSTRUCTION_TOO_LONG');
    }
    if (!['important', 'minor'].includes(payload.importance)) {
        throw instructionError('Вкажіть, важлива зміна чи дрібна', 400, 'JOB_INSTRUCTION_INVALID');
    }
    return {
        title,
        sections,
        importance: payload.importance,
        versionLabel: cleanText(payload.versionLabel, LIMITS.versionLabel, 'Номер у документі'),
        changeNote: cleanText(payload.changeNote, LIMITS.changeNote, 'Що змінено', { multiline: true })
    };
}

// An explicit assignment row wins over the profession lists on the card, so a
// suspended or closed position stops showing its instruction.
function activeProfessionKeys(staff = {}, assignments = []) {
    const statusByKey = new Map(assignments.map(item => [normalizeRequestedProfessionKey(item.key), item.status || 'active']));
    const keys = [...staffProfessionKeys(staff), ...statusByKey.keys()].filter(Boolean);
    return [...new Set(keys)].filter(key => (statusByKey.get(key) || 'active') === 'active');
}

// versions: published rows of one profession, any order; ackByVersionId: Map.
// A minor version never asks again; the last important one sets the bar.
function acknowledgementState(versions, ackByVersionId) {
    const published = [...versions].sort((a, b) => b.version_number - a.version_number);
    if (!published.length) return { state: 'no_text', acknowledgement: null };
    const required = published.find(item => item.importance === 'important') || published[published.length - 1];
    const latest = published.find(item => ackByVersionId.has(String(item.id)));
    const acknowledgement = latest ? ackByVersionId.get(String(latest.id)) : null;
    if (!latest) return { state: 'pending', acknowledgement: null };
    return {
        state: latest.version_number >= required.version_number ? 'acknowledged' : 'pending',
        acknowledgement: { ...acknowledgement, versionNumber: latest.version_number, versionLabel: latest.version_label }
    };
}

function versionDto(row, { sections = false } = {}) {
    if (!row) return null;
    return {
        id: Number(row.id),
        status: row.status,
        number: row.version_number,
        label: row.version_label,
        title: row.title,
        importance: row.importance,
        changeNote: row.change_note,
        revision: row.revision,
        author: row.published_by_name || row.updated_by_name || row.created_by_name,
        updatedAt: row.updated_at,
        publishedAt: row.published_at,
        ...(sections ? { sections: row.sections } : {})
    };
}

function professionDto(row) {
    return {
        key: row.key,
        title: row.title,
        department: row.department,
        breaks: { maxCount: row.break_max_count, maxTotalMinutes: row.break_max_total_minutes }
    };
}

function acknowledgementMap(rows) {
    return new Map(rows.map(row => [String(row.version_id), {
        staffName: row.staff_name,
        acknowledgedAt: row.acknowledged_at
    }]));
}

async function loadProfessions(db) {
    const result = await db.query(
        `SELECT id, key, title, department, short_info, sort_order, is_active, break_max_count, break_max_total_minutes
         FROM hr_professions`
    );
    return curateProfessionCatalogRows(result.rows).filter(row => row.is_active);
}

async function loadProfession(db, requestedKey) {
    const key = normalizeRequestedProfessionKey(requestedKey);
    const profession = key && (await loadProfessions(db)).find(row => row.key === key);
    if (!profession) throw instructionError('Посаду не знайдено', 404, 'JOB_INSTRUCTION_PROFESSION_NOT_FOUND');
    return profession;
}

async function loadOwnEmployee(db, req) {
    const row = (await loadProfileEmployee(db, req)).rows[0];
    if (!row) return null;
    const active = await db.query('SELECT 1 FROM staff WHERE id = $1 AND is_active = true', [row.id]);
    if (!active.rows.length) return null;
    return { id: row.id, name: row.name, keys: activeProfessionKeys(row, row.profession_assignments) };
}

async function getOwnInstructions(db, req) {
    const employee = await loadOwnEmployee(db, req);
    const base = { linked: Boolean(employee), staffName: employee?.name || '', canManage: canManageJobInstructions(req), canEdit: canManageJobInstructions(req, { write: true }) };
    if (!employee) return { ...base, positions: [] };
    const professions = (await loadProfessions(db)).filter(row => employee.keys.includes(row.key))
        .sort((a, b) => employee.keys.indexOf(a.key) - employee.keys.indexOf(b.key));
    const [versions, acknowledgements] = await Promise.all([
        db.query(
            `SELECT ${VERSION_META}, CASE WHEN version_number = max(version_number) OVER (PARTITION BY profession_key)
                    THEN sections END AS sections
             FROM job_instruction_versions WHERE status = 'published' AND profession_key = ANY($1::text[])
             ORDER BY version_number DESC`,
            [professions.map(row => row.key)]
        ),
        db.query(
            'SELECT version_id, staff_name, acknowledged_at FROM job_instruction_acknowledgements WHERE staff_id = $1',
            [employee.id]
        )
    ]);
    const ackMap = acknowledgementMap(acknowledgements.rows);
    return {
        ...base,
        positions: professions.map(row => {
            const own = versions.rows.filter(version => version.profession_key === row.key);
            return { ...professionDto(row), version: versionDto(own[0], { sections: true }), ...acknowledgementState(own, ackMap) };
        })
    };
}

async function inTransaction(pool, callback) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await callback(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

function lockProfession(db, key) {
    return db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`job_instruction:${key}`]);
}

async function acknowledgeInstruction(pool, req, requestedKey, versionId) {
    return inTransaction(pool, async db => {
        const profession = await loadProfession(db, requestedKey);
        const employee = await loadOwnEmployee(db, req);
        if (!employee || !employee.keys.includes(profession.key)) {
            throw instructionError('Ця інструкція не для вашої посади', 403, 'JOB_INSTRUCTION_NOT_OWN');
        }
        await lockProfession(db, profession.key);
        const latest = (await db.query(
            `SELECT id FROM job_instruction_versions WHERE profession_key = $1 AND status = 'published'
             ORDER BY version_number DESC LIMIT 1`,
            [profession.key]
        )).rows[0];
        if (!latest) throw instructionError('Для цієї посади ще немає тексту', 404, 'JOB_INSTRUCTION_NOT_FOUND');
        if (String(latest.id) !== String(versionId)) {
            throw instructionError('З’явилася нова версія. Прочитайте її й підтвердьте ще раз', 409, 'JOB_INSTRUCTION_VERSION_CHANGED');
        }
        // The first signature stays: a repeated click must not move its date.
        await db.query(
            `INSERT INTO job_instruction_acknowledgements
                (version_id, staff_id, user_id, staff_name, break_max_count, break_max_total_minutes)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (version_id, staff_id) DO NOTHING`,
            [latest.id, employee.id, req.user.id, employee.name, profession.break_max_count, profession.break_max_total_minutes]
        );
    });
}

async function loadCurrentPeople(db) {
    const result = await db.query(
        `SELECT s.id, s.name, s.role_type, COALESCE(s.secondary_professions, '[]'::jsonb) AS secondary_professions,
                COALESCE((SELECT jsonb_agg(jsonb_build_object('key', a.profession_key, 'status', a.status))
                          FROM staff_role_assignments a WHERE a.staff_id = s.id), '[]'::jsonb) AS assignments
         FROM staff s WHERE ${scheduleableStaffWhere('s')} ORDER BY s.name, s.id`
    );
    return result.rows.map(row => ({ id: row.id, name: row.name, keys: activeProfessionKeys(row, row.assignments) }));
}

function peopleForProfession(people, key, versions, acknowledgements) {
    const versionIds = new Set(versions.map(row => String(row.id)));
    const relevant = acknowledgements.filter(row => versionIds.has(String(row.version_id)));
    return people.filter(person => person.keys.includes(key)).map(person => ({
        staffId: person.id,
        name: person.name,
        ...acknowledgementState(versions, acknowledgementMap(relevant.filter(row => row.staff_id === person.id)))
    }));
}

async function listInstructions(db) {
    const [professions, people, versions, acknowledgements] = await Promise.all([
        loadProfessions(db),
        loadCurrentPeople(db),
        db.query(`SELECT ${VERSION_META} FROM job_instruction_versions ORDER BY version_number DESC NULLS LAST`),
        db.query('SELECT version_id, staff_id, staff_name, acknowledged_at FROM job_instruction_acknowledgements')
    ]);
    return professions.map(row => {
        const own = versions.rows.filter(version => version.profession_key === row.key);
        const published = own.filter(version => version.status === 'published');
        const staff = peopleForProfession(people, row.key, published, acknowledgements.rows);
        return {
            ...professionDto(row),
            version: versionDto(published[0]),
            hasDraft: own.some(version => version.status === 'draft'),
            peopleCount: staff.length,
            acknowledgedCount: staff.filter(person => person.state === 'acknowledged').length
        };
    });
}

async function getManagedInstruction(db, requestedKey) {
    const profession = await loadProfession(db, requestedKey);
    const [people, versions] = await Promise.all([
        loadCurrentPeople(db),
        db.query(
            `SELECT ${VERSION_META}, sections FROM job_instruction_versions WHERE profession_key = $1
             ORDER BY version_number DESC NULLS LAST`,
            [profession.key]
        )
    ]);
    const published = versions.rows.filter(row => row.status === 'published');
    const acknowledgements = (await db.query(
        `SELECT version_id, staff_id, staff_name, break_max_count, break_max_total_minutes, acknowledged_at
         FROM job_instruction_acknowledgements WHERE version_id = ANY($1::bigint[]) ORDER BY acknowledged_at, id`,
        [published.map(row => row.id)]
    )).rows;
    return {
        ...professionDto(profession),
        draft: versionDto(versions.rows.find(row => row.status === 'draft'), { sections: true }),
        versions: published.map(row => ({
            ...versionDto(row, { sections: true }),
            acknowledgements: acknowledgements.filter(item => String(item.version_id) === String(row.id)).map(item => ({
                staffName: item.staff_name,
                acknowledgedAt: item.acknowledged_at,
                breaks: { maxCount: item.break_max_count, maxTotalMinutes: item.break_max_total_minutes }
            }))
        })),
        people: peopleForProfession(people, profession.key, published, acknowledgements)
    };
}

function actorName(req) {
    return String(req.user?.name || req.user?.username || '').slice(0, 200);
}

function assertRevision(draft, revision) {
    if (Number(revision || 0) !== Number(draft?.revision || 0)) {
        throw instructionError('Чернетку вже змінив хтось інший. Оновіть сторінку', 409, 'JOB_INSTRUCTION_DRAFT_CONFLICT');
    }
}

async function lockDraft(db, key) {
    await lockProfession(db, key);
    return (await db.query(
        `SELECT id, revision FROM job_instruction_versions WHERE profession_key = $1 AND status = 'draft' FOR UPDATE`,
        [key]
    )).rows[0] || null;
}

async function saveDraft(pool, req, requestedKey, payload = {}) {
    const input = normalizeDraft(payload);
    return inTransaction(pool, async db => {
        const profession = await loadProfession(db, requestedKey);
        const draft = await lockDraft(db, profession.key);
        assertRevision(draft, payload.revision);
        const values = [input.title, input.versionLabel, JSON.stringify(input.sections), input.importance, input.changeNote, actorName(req)];
        if (draft) {
            await db.query(
                `UPDATE job_instruction_versions SET title = $1, version_label = $2, sections = $3::jsonb, importance = $4,
                        change_note = $5, updated_by_name = $6, updated_at = now(), revision = revision + 1
                 WHERE id = $7`,
                [...values, draft.id]
            );
        } else {
            await db.query(
                `INSERT INTO job_instruction_versions
                    (title, version_label, sections, importance, change_note, updated_by_name, created_by_name, created_by, profession_key)
                 VALUES ($1, $2, $3::jsonb, $4, $5, $6, $6, $7, $8)`,
                [...values, req.user.id, profession.key]
            );
        }
        return getManagedInstruction(db, profession.key);
    });
}

async function publishDraft(pool, req, requestedKey, revision) {
    return inTransaction(pool, async db => {
        const profession = await loadProfession(db, requestedKey);
        const draft = await lockDraft(db, profession.key);
        if (!draft) throw instructionError('Немає чернетки для публікації', 404, 'JOB_INSTRUCTION_NOT_FOUND');
        assertRevision(draft, revision);
        const last = (await db.query(
            `SELECT COALESCE(max(version_number), 0)::int AS number FROM job_instruction_versions
             WHERE profession_key = $1 AND status = 'published'`,
            [profession.key]
        )).rows[0].number;
        await db.query(
            `UPDATE job_instruction_versions SET status = 'published', version_number = $2::int, published_at = now(),
                    published_by_name = $3, importance = CASE WHEN $2::int = 1 THEN 'important' ELSE importance END
             WHERE id = $1`,
            [draft.id, last + 1, actorName(req)]
        );
        return getManagedInstruction(db, profession.key);
    });
}

module.exports = {
    cleanText,
    inTransaction,
    instructionError,
    loadOwnEmployee,
    canManageJobInstructions,
    normalizeDraft,
    activeProfessionKeys,
    acknowledgementState,
    getOwnInstructions,
    acknowledgeInstruction,
    listInstructions,
    getManagedInstruction,
    saveDraft,
    publishDraft
};
