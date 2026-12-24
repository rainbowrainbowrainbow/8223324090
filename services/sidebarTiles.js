'use strict';

/**
 * Counters above the menu that one person switched on. The choice belongs to the
 * account, not to a business, and is empty until the person makes it.
 * A tile only shows a number: which pages a person may open is decided elsewhere.
 */
const TILE_KEYS = Object.freeze(['tasks', 'overdue', 'alerts', 'leads']);

function normalizeTiles(value) {
    if (!Array.isArray(value) || value.some(key => !TILE_KEYS.includes(key))) {
        throw Object.assign(new Error('Невідомий лічильник меню.'), { statusCode: 400, code: 'SIDEBAR_TILES_INVALID' });
    }
    return TILE_KEYS.filter(key => value.includes(key));
}

async function getTiles(db, userId) {
    const result = await db.query('SELECT tiles FROM user_sidebar_tiles WHERE user_id = $1', [userId]);
    const stored = result.rows[0]?.tiles;
    return Array.isArray(stored) ? TILE_KEYS.filter(key => stored.includes(key)) : [];
}

async function saveTiles(db, userId, value) {
    const tiles = normalizeTiles(value);
    await db.query(
        `INSERT INTO user_sidebar_tiles (user_id, tiles)
         VALUES ($1, $2::jsonb)
         ON CONFLICT (user_id) DO UPDATE SET tiles = EXCLUDED.tiles, updated_at = NOW()`,
        [userId, JSON.stringify(tiles)]
    );
    return tiles;
}

module.exports = { TILE_KEYS, getTiles, normalizeTiles, saveTiles };
