'use strict';

const { staffPositionSql } = require('./staffPosition');

/**
 * Position (profession title) from the employee card, shown under the person's name in the menu.
 * It is only a caption: what a person may open is decided by the role.
 */
async function getPosition(db, userId) {
    const result = await db.query(
        `SELECT ${staffPositionSql('s')} AS position
           FROM employee_profiles ep
           JOIN staff s ON s.id = ep.staff_id AND s.is_active IS TRUE
          WHERE ep.user_id = $1 AND ep.is_active IS TRUE
          ORDER BY s.id
          LIMIT 1`,
        [userId]
    );
    return String(result.rows[0]?.position || '').trim() || null;
}

module.exports = { getPosition };
