'use strict';

/**
 * Menu favorites of one person in one business: an ordered list of links.
 * The list only says what to pin. Which pages a person may open is decided
 * elsewhere, so a stored link never grants access.
 *
 * source = 'import' — collected from browsers, other browsers may still add theirs;
 * source = 'manual' — edited by hand, later imports no longer change it.
 */
const MAX_FAVORITES = 100;
const MAX_HREF_LENGTH = 500;
const SOURCES = new Set(['import', 'manual']);

function favoritesError(message, code) {
    return Object.assign(new Error(message), { statusCode: 400, code });
}

function isAllowedHref(href) {
    if (/[\u0000-\u0020\\]/.test(href)) return false;
    if (href.startsWith('/')) return !href.startsWith('//');
    if (!/^https?:\/\//i.test(href)) return false;
    try {
        return Boolean(new URL(href).hostname);
    } catch {
        return false;
    }
}

function normalizeHrefs(value) {
    if (!Array.isArray(value)) {
        throw favoritesError('Список обраного має бути масивом.', 'SIDEBAR_FAVORITES_INVALID');
    }
    const hrefs = [];
    for (const entry of value) {
        const href = typeof entry === 'string' ? entry.trim() : '';
        if (!href || href.length > MAX_HREF_LENGTH || !isAllowedHref(href)) {
            throw favoritesError('У списку обраного є некоректне посилання.', 'SIDEBAR_FAVORITES_INVALID');
        }
        if (!hrefs.includes(href)) hrefs.push(href);
    }
    if (hrefs.length > MAX_FAVORITES) {
        throw favoritesError(`В обраному може бути не більше ${MAX_FAVORITES} пунктів.`, 'SIDEBAR_FAVORITES_LIMIT');
    }
    return hrefs;
}

function toFavorites(row) {
    return row ? { hrefs: row.hrefs, source: row.source } : null;
}

async function getFavorites(db, userId, businessContext) {
    const result = await db.query(
        'SELECT hrefs, source FROM user_sidebar_favorites WHERE user_id = $1 AND business_context = $2',
        [userId, businessContext]
    );
    return toFavorites(result.rows[0]);
}

async function replaceFavorites(db, userId, businessContext, hrefs) {
    const result = await db.query(
        `INSERT INTO user_sidebar_favorites (user_id, business_context, hrefs, source)
         VALUES ($1, $2, $3::jsonb, 'manual')
         ON CONFLICT (user_id, business_context) DO UPDATE
            SET hrefs = EXCLUDED.hrefs, source = 'manual', updated_at = NOW()
         RETURNING hrefs, source`,
        [userId, businessContext, JSON.stringify(hrefs)]
    );
    return toFavorites(result.rows[0]);
}

// Two browsers may import at the same moment, so the merge runs under a row lock.
async function importFavorites(pool, userId, businessContext, hrefs) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(
            `INSERT INTO user_sidebar_favorites (user_id, business_context, hrefs, source)
             VALUES ($1, $2, '[]'::jsonb, 'import')
             ON CONFLICT (user_id, business_context) DO NOTHING`,
            [userId, businessContext]
        );
        const current = await client.query(
            `SELECT hrefs, source FROM user_sidebar_favorites
              WHERE user_id = $1 AND business_context = $2 FOR UPDATE`,
            [userId, businessContext]
        );
        let favorites = toFavorites(current.rows[0]);
        if (favorites.source === 'import') {
            const merged = [...new Set([...favorites.hrefs, ...hrefs])].slice(0, MAX_FAVORITES);
            const updated = await client.query(
                `UPDATE user_sidebar_favorites SET hrefs = $3::jsonb, updated_at = NOW()
                  WHERE user_id = $1 AND business_context = $2
              RETURNING hrefs, source`,
                [userId, businessContext, JSON.stringify(merged)]
            );
            favorites = toFavorites(updated.rows[0]);
        }
        await client.query('COMMIT');
        return favorites;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        throw error;
    } finally {
        client.release();
    }
}

async function saveFavorites(pool, userId, businessContext, body) {
    const source = body?.source === undefined ? 'manual' : body.source;
    if (!SOURCES.has(source)) {
        throw favoritesError('Невідоме джерело списку обраного.', 'SIDEBAR_FAVORITES_INVALID');
    }
    const hrefs = normalizeHrefs(body?.hrefs);
    return source === 'import'
        ? importFavorites(pool, userId, businessContext, hrefs)
        : replaceFavorites(pool, userId, businessContext, hrefs);
}

module.exports = { MAX_FAVORITES, getFavorites, normalizeHrefs, saveFavorites };
