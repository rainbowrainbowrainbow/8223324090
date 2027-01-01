'use strict';

/**
 * Pages of the dashboard «Пазл»: one set per person and business. Spec: docs/specs/dashboard-puzzle.md
 *
 * Every save adds a row with the next revision, so an earlier set can always be returned. A device that saves over
 * a revision it has not seen gets a conflict; its variant is kept aside instead of being lost.
 * The settings of the old dashboard (dashboard_configs) are never read or written here.
 */
const { DASHBOARD_WIDGET_REGISTRY } = require('./dashboardSignals');
const { canAccessDashboardWidget } = require('./dashboardWidgetAccess');
const { canReadStaffSchedule } = require('./parkStaffScheduleAccess');
const { DEFAULT_BUSINESS_CONTEXT, businessContextHasModule } = require('./businessContext');
const { normalizePages } = require('../js/dashboard-pages-model');
const { arrange } = require('../js/dashboard-mosaic');

const KEEP_REVISIONS = 30;
const KEEP_ASIDE = 5;
const DEVICES = Object.freeze(['phone', 'tablet', 'desktop']);
const VIEWS = Object.freeze(['classic', 'pages']);

const CARD_TYPES = new Set(DASHBOARD_WIDGET_REGISTRY.filter(entry => !entry.retired).map(entry => entry.type));
const isKnownCard = type => CARD_TYPES.has(type);

// --- What a person starts with. The lists are ordered: what the person may not see is skipped and the rest moves up,
// `a:m|b:l` is the first card of the two that opens. A page ends where one screen of a big monitor is full. ---

const list = text => text.split(' ').map(item => item.split('|').map(card => {
    const [type, size] = card.split(':');
    return { type, size };
}));
const START = Object.freeze({
    // For those who watch over the whole day…
    leader: list('exceptions:l nearest_event:m leads_new:s tasks:s day_timeline:x finance_today:m|bookings_today:l director_pnl:m '
        + 'attendance_today:s team_tasks:s staff_today:s team_online:s my_schedule:m afisha_today:m weather:m hr_overview:m'),
    // …and for those who watch over their own work.
    worker: list('nearest_event:l my_schedule:m bookings_today:m day_timeline:x tasks:l afisha_today:m weather:m'),
    team: list('attendance_today:l staff_today:x team_tasks:l team_online:m hr_overview:m my_schedule:m bookings_today:s event_risk_summary:s'),
    business: list('director_pnl:m finance_today:m reports_today:m funnel:l leads_new:l bookings_today:l currency:m event_risk_summary:m')
});
const BIG_SCREEN = Object.freeze({ columns: 6, rows: 4 });
// A page of its own needs at least two cards about its subject.
const SUBJECT = Object.freeze({
    team: ['attendance_today', 'staff_today', 'team_tasks', 'team_online', 'hr_overview'],
    business: ['director_pnl', 'funnel', 'finance_today', 'leads_new']
});

function mayOpenCard(user, type) {
    if (['my_schedule', 'staff_today'].includes(type) && !canReadStaffSchedule(user)) return false;
    return canAccessDashboardWidget(user, type) === true;
}

/**
 * The journal of arrivals exists for the park only (services/parkHrPayrollAccess.js): elsewhere its card can never open.
 * A business may also have switched leads or tasks off: the list behind the number would refuse to open.
 */
const MODULE = Object.freeze({ leads_new: 'leads', funnel: 'leads', tasks: 'tasks', team_tasks: 'tasks', my_focus: 'tasks' });
const isKeptIn = (user, business, type) => (type !== 'attendance_today' || business === DEFAULT_BUSINESS_CONTEXT)
    && businessContextHasModule(business, MODULE[type], user);

function startingPages(user, business = DEFAULT_BUSINESS_CONTEXT) {
    const opens = ({ type }) => isKnownCard(type) && isKeptIn(user, business, type) && mayOpenCard(user, type);
    const open = items => items.map(choice => choice.find(opens)).filter(Boolean)
        .reduce((page, card) => (arrange([...page, card], BIG_SCREEN).length > 1 ? page : [...page, card]), []);
    const overview = { id: 'overview', cards: open(mayOpenCard(user, 'exceptions') ? START.leader : START.worker) };
    const subjects = ['team', 'business'].map(id => ({ id, cards: open(START[id]) }))
        .filter(page => page.cards.filter(card => SUBJECT[page.id].includes(card.type)).length > 1);
    return [overview, ...subjects];
}

// --- Storage. `owner` is { userId, business }: nobody reads or writes the set of another person or another business. ---

const COLUMNS = 'id, revision, pages, device, created_at';
const CURRENT_SQL = `SELECT ${COLUMNS} FROM dashboard_page_versions
    WHERE user_id = $1 AND business_context = $2 AND revision IS NOT NULL ORDER BY revision DESC LIMIT 1`;

/** Cards that no longer exist in the CRM are not shown. A card whose right was taken away stays: the page says so. */
const present = row => ({
    id: Number(row.id), revision: row.revision, savedAt: row.created_at, device: row.device,
    pages: normalizePages(row.pages, { isKnownCard }).pages
});

async function loadCurrent(db, { userId, business }) {
    const { rows: [row] } = await db.query(CURRENT_SQL, [userId, business]);
    return row ? present(row) : null;
}

/**
 * @returns {{ saved: boolean, current: object|null }} not saved: `current` is what another device has saved meanwhile.
 */
async function savePages(pool, { userId, business }, { baseRevision, pages, device = null }) {
    const json = JSON.stringify(pages);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query("SELECT pg_advisory_xact_lock(hashtext('dashboard-pages:' || $1::text), $2::int)", [business, userId]);
        const current = await loadCurrent(client, { userId, business });
        // The answer to an earlier save may have been lost on the way: the same set again is not a new version.
        let saved = Boolean(current) && JSON.stringify(current.pages) === json;
        let result = current;
        if (!saved) {
            saved = (current?.revision || 0) === baseRevision;
            const { rows: [row] } = await client.query(
                `INSERT INTO dashboard_page_versions (user_id, business_context, revision, pages, device)
                 VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING ${COLUMNS}`,
                [userId, business, saved ? baseRevision + 1 : null, json, device]);
            if (saved) result = present(row);
            await forgetOld(client, { userId, business }, { json, keepId: row.id });
        }
        await client.query('COMMIT');
        return { saved, current: result };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

/** Only sets of this very person and business: the oldest ones over the limit and copies of the set just written. */
async function forgetOld(client, { userId, business }, { json, keepId }) {
    await client.query(`DELETE FROM dashboard_page_versions old
        USING (SELECT id, revision, pages, ROW_NUMBER() OVER (PARTITION BY revision IS NULL ORDER BY id DESC) AS place
                 FROM dashboard_page_versions WHERE user_id = $1 AND business_context = $2) mine
        WHERE old.id = mine.id AND mine.id <> $3
          AND (mine.place > CASE WHEN mine.revision IS NULL THEN $5::int ELSE $4::int END OR (mine.revision IS NULL AND mine.pages = $6::jsonb))`,
    [userId, business, keepId, KEEP_REVISIONS, KEEP_ASIDE, json]);
}

/** Earlier sets, the newest first; `revision: null` marks a variant put aside after a conflict. */
async function loadVersions(db, { userId, business }) {
    const { rows } = await db.query(`SELECT ${COLUMNS} FROM dashboard_page_versions
        WHERE user_id = $1 AND business_context = $2 ORDER BY id DESC`, [userId, business]);
    return rows.map(present);
}

// --- Which dashboard opens. The old one stays until the person chooses «Пазл», and can always be returned. ---

async function loadView(db, userId) {
    const { rows: [row] } = await db.query('SELECT view FROM dashboard_views WHERE user_id = $1', [userId]);
    return row?.view || 'classic';
}

async function saveView(db, userId, view) {
    await db.query(`INSERT INTO dashboard_views (user_id, view) VALUES ($1, $2)
        ON CONFLICT (user_id) DO UPDATE SET view = EXCLUDED.view, updated_at = NOW()`, [userId, view]);
}

module.exports = {
    DEVICES, KEEP_ASIDE, KEEP_REVISIONS, VIEWS,
    isKeptIn, isKnownCard, loadCurrent, loadVersions, loadView, mayOpenCard, savePages, saveView, startingPages
};
