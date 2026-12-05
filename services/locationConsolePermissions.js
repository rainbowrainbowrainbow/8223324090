'use strict';

const scopeIdPattern = /^[A-Za-z0-9_-]{1,100}$/;
const actorIdPattern = /^[1-9][0-9]{0,9}$/;
const maxUserId = 2147483647;
const validUserId = value => typeof value === 'string' && actorIdPattern.test(value) && Number(value) <= maxUserId;
const validScope = value => typeof value === 'string' && scopeIdPattern.test(value);

const managementScope = `
    WITH manager AS (
        SELECT 1 FROM location_console_audio_permissions p JOIN users u ON u.id = p.user_id
        WHERE p.scope_id = $1 AND p.user_id = $2 AND p.can_manage AND u.is_active IS NOT FALSE
    ),
    target AS (
        SELECT u.id, u.is_active IS NOT FALSE AS active, p.can_select, p.can_play, p.revision
        FROM users u LEFT JOIN location_console_audio_permissions p ON p.scope_id = $1 AND p.user_id = u.id
        WHERE EXISTS (SELECT 1 FROM manager) AND u.id = $3 AND (u.is_active IS NOT FALSE OR p.user_id IS NOT NULL)
    )`;

function createLocationConsolePermissions({ pool }) {
    async function readEffectivePermissions(user, { locationId } = {}) {
        const actorId = String(user?.id ?? '');
        if (!validUserId(actorId) || !validScope(locationId)) {
            return { canSelect: false, canPlay: false, canManage: false };
        }

        const { rows: [grant] } = await pool.query(`
            SELECT p.can_select AS "canSelect", p.can_play AS "canPlay", p.can_manage AS "canManage"
            FROM location_console_audio_permissions p
            JOIN users u ON u.id = p.user_id
            WHERE p.scope_id = $1 AND u.id = $2 AND u.is_active IS NOT FALSE
        `, [locationId, actorId]);
        return { canSelect: grant?.canSelect === true, canPlay: grant?.canPlay === true, canManage: grant?.canManage === true };
    }

    async function resolvePermissions(user, location) {
        const { canSelect, canPlay } = await readEffectivePermissions(user, location);
        return { canSelect, canPlay };
    }

    async function hasAudioAccess(user, location) {
        const { canSelect, canPlay, canManage } = await readEffectivePermissions(user, location);
        return canSelect || canPlay || canManage;
    }

    const canPlay = async (user, locationId) => (await resolvePermissions(user, { locationId })).canPlay;

    async function playbackGrantRevision(user, locationId) {
        const actorId = String(user?.id ?? '');
        if (!validUserId(actorId) || !validScope(locationId)) return null;
        const { rows: [grant] } = await pool.query(`
            SELECT p.revision FROM location_console_audio_permissions p JOIN users u ON u.id = p.user_id
            WHERE p.scope_id = $1 AND p.user_id = $2 AND p.can_play AND u.is_active IS NOT FALSE
        `, [locationId, actorId]);
        return grant?.revision ?? null;
    }

    async function read({ scopeId, actorId }, targetId) {
        if (!validScope(scopeId) || !validUserId(actorId)) return { status: 'forbidden' };
        if (!validUserId(targetId)) return { status: 'invalid' };
        const { rows: [grant] } = await pool.query(`${managementScope}
            SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM manager) THEN 'forbidden'
                WHEN target.id IS NULL THEN 'missing' ELSE 'ok' END AS status,
                coalesce(target.can_select, false) AS "canSelect", coalesce(target.can_play, false) AS "canPlay",
                coalesce(target.revision, 0) AS revision
            FROM (SELECT 1) AS request LEFT JOIN target ON true
        `, [scopeId, actorId, targetId]);
        return grant;
    }

    async function write({ scopeId, actorId }, targetId, change) {
        if (!validScope(scopeId) || !validUserId(actorId)) return { status: 'forbidden' };
        if (!validUserId(targetId) || !change || Object.keys(change).length !== 3
            || typeof change.canSelect !== 'boolean' || typeof change.canPlay !== 'boolean'
            || !Number.isInteger(change.expectedRevision) || change.expectedRevision < 0
            || change.expectedRevision >= maxUserId) return { status: 'invalid' };
        const { canSelect, canPlay, expectedRevision } = change;
        // An unseen grant starts at revision zero. An existing grant survives revocation with both flags cleared.
        const { rows: [grant] } = await pool.query(`${managementScope},
            changes_allowed AS (
                SELECT * FROM target WHERE active OR ((NOT $4 OR can_select) AND (NOT $5 OR can_play))
            ),
            created AS (
                INSERT INTO location_console_audio_permissions (scope_id, user_id, can_select, can_play)
                SELECT $1, id, $4, $5 FROM changes_allowed WHERE $6 = 0 AND active
                ON CONFLICT (scope_id, user_id) DO NOTHING
                RETURNING user_id, revision
            ),
            updated AS (
                UPDATE location_console_audio_permissions p
                SET can_select = $4, can_play = $5, revision = p.revision + 1
                FROM changes_allowed WHERE p.scope_id = $1 AND p.user_id = changes_allowed.id AND p.revision = $6 AND $6 > 0
                RETURNING p.user_id, p.revision
            ),
            audited AS (
                INSERT INTO location_console_audio_permission_audit
                    (scope_id, actor_user_id, target_user_id, can_select, can_play, revision)
                SELECT $1, $2, changed.user_id, $4, $5, changed.revision
                FROM (SELECT * FROM created UNION ALL SELECT * FROM updated) AS changed
                RETURNING can_select, can_play, revision
            )
            SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM manager) THEN 'forbidden'
                WHEN NOT EXISTS (SELECT 1 FROM target) THEN 'missing'
                WHEN NOT EXISTS (SELECT 1 FROM changes_allowed) THEN 'inactive'
                WHEN audited.revision IS NULL THEN 'conflict' ELSE 'ok' END AS status,
                audited.can_select AS "canSelect", audited.can_play AS "canPlay", audited.revision
            FROM (SELECT 1) AS request LEFT JOIN audited ON true
        `, [scopeId, actorId, targetId, canSelect, canPlay, expectedRevision]);
        return grant;
    }

    return { resolvePermissions, hasAudioAccess, canPlay, playbackGrantRevision, managePermissions: { read, write } };
}

module.exports = { createLocationConsolePermissions };
