'use strict';

/** A person and their staff card, for the personal cards. Somebody with several cards is nobody's: the CRM does not guess. */

/** Map of staff card → person among the people who may open the chat. */
function staffByParticipant(participants) {
    const userByStaff = new Map();
    for (const [id, user] of participants) if (user.staffIds.length === 1) userByStaff.set(user.staffIds[0], id);
    return userByStaff;
}

async function loadOwnStaffId(db, user) {
    const { rows } = await db.query(
        `SELECT ep.staff_id FROM employee_profiles ep JOIN staff s ON s.id = ep.staff_id AND s.is_active IS TRUE
          WHERE ep.user_id = $1 AND ep.is_active IS TRUE`, [user.id]);
    return rows.length === 1 ? rows[0].staff_id : null;
}

module.exports = { loadOwnStaffId, staffByParticipant };
