'use strict';

/** Personal card «Нове оголошення»: everybody of the audience reads it alone and presses «Ознайомився». */
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');

const LIVE = 'archived_at IS NULL AND starts_at <= NOW() AND (ends_at IS NULL OR ends_at > NOW())';

async function loadAnnouncement(db, card) {
    const { rows: [row] } = await db.query(
        `SELECT ta.*, COALESCE(NULLIF(BTRIM(u.name), ''), u.username, '') AS author_name, ${LIVE.replace(/(archived_at|starts_at|ends_at)/g, 'ta.$1')} AS live
           FROM team_announcements ta LEFT JOIN users u ON u.id = ta.created_by WHERE ta.id = $1 AND ta.business_context = $2`,
        [Number(card.subject_key), DEFAULT_BUSINESS_CONTEXT]);
    return row || null;
}

/** Who reads this announcement now: working people of the chosen roles, without its author. */
function audienceOf(announcement, participants) {
    const { readerRoles } = require('../teamAnnouncements');
    const roles = announcement.audience_roles || [];
    return [...participants].filter(([id, user]) => id !== Number(announcement.created_by)
        && (!roles.length || readerRoles(user).some(role => roles.includes(role)))).map(([id]) => id);
}

/** Announcements their author has sent and whose start has come. The people are fixed at this moment. */
async function collect(client, { participants, add }) {
    const due = await client.query(
        `SELECT id, audience_roles, created_by FROM team_announcements
          WHERE personal_requested_at IS NOT NULL AND personal_delivered_at IS NULL AND business_context = $1 AND ${LIVE} ORDER BY id FOR UPDATE`,
        [DEFAULT_BUSINESS_CONTEXT]);
    for (const announcement of due.rows) {
        await add(announcement.id, audienceOf(announcement, participants));
        await client.query('UPDATE team_announcements SET personal_delivered_at = NOW() WHERE id = $1', [announcement.id]);
    }
}

async function view(db, _user, card) {
    const announcement = await loadAnnouncement(db, card);
    // Taken back by its author, for example because of a mistake: the words are gone too.
    if (!announcement || announcement.archived_at) return { state: 'withdrawn' };
    return {
        state: announcement.live ? 'open' : 'ended',
        title: announcement.title, body: announcement.body, author: announcement.author_name,
        publishedAt: announcement.starts_at, endsAt: announcement.ends_at,
        acknowledgedAt: card.acknowledged_at, canAcknowledge: announcement.live && !card.acknowledged_at
    };
}

module.exports = {
    text: 'Нове оголошення', reminderText: 'Нагадування: оголошення чекає на тебе', acknowledges: true, audienceOf, collect, view,
    isCurrent: async (db, card) => (await loadAnnouncement(db, card))?.live === true
};
