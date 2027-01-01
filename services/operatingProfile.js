'use strict';

/**
 * How the company of this copy works: at its own venue (default) or as an agency that drives to the
 * customer (docs/specs/agency-mode.md). The only reader and writer of the `operating_profile` row.
 *
 * The row counts only in a prepared clean copy (db/cleanInstall.js) and only for the copy's own
 * company, so it cannot change the first business or another registered one. It is kept in memory:
 * synchronous booking rules, menus and pages read it without waiting for the database.
 */
const { createLogger } = require('../utils/logger');

const log = createLogger('OperatingProfile');
const PROFILE_KEY = 'operating_profile';
const INSTALLATION_KEY = 'installation_profile';
const HOURS_KEY = 'company_working_hours';
const COMPANY_CONTEXT = 'event_genix';
// The service place of every event of an agency: like «На виніс», it is never busy.
const OFFSITE_ROOM = Object.freeze({ id: 'room-offsite', label: 'У клієнта' });
const PROFILES = Object.freeze(['venue', 'agency']);
// Sections of a venue that an agency does not need until somebody brings them back.
const SECTIONS = Object.freeze({ afisha: 'Афіша', tickets: 'Квитки', kitchen: 'Кухня й торти', graduation: 'Випускний' });
const DEFAULT_HOURS = Object.freeze({
    weekday: Object.freeze({ start: '09:00', end: '21:00' }),
    weekend: Object.freeze({ start: '09:00', end: '21:00' })
});
const REFRESH_MS = 60_000;
const UPSERT = 'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value';

const VENUE = Object.freeze({ agency: false, sections: Object.freeze(Object.keys(SECTIONS)), hours: null });
let state = { ...VENUE, signature: '' };
let revision = 0;
let loadedAt = 0;
let source = null;
let refreshing = null;

function parse(raw) {
    try { return JSON.parse(raw); } catch { return null; }
}

function knownSections(value) {
    return Object.keys(SECTIONS).filter(key => Array.isArray(value) && value.includes(key));
}

function storedHours(raw) {
    const hours = parse(raw);
    const valid = day => /^([01]\d|2[0-3]):[0-5]\d$/.test(day?.start) && /^([01]\d|2[0-3]):[0-5]\d$/.test(day?.end) && day.start < day.end;
    return valid(hours?.weekday) && valid(hours?.weekend) ? { weekday: hours.weekday, weekend: hours.weekend } : DEFAULT_HOURS;
}

function apply(rows) {
    const values = new Map(rows.map(row => [row.key, row.value]));
    const signature = JSON.stringify([PROFILE_KEY, INSTALLATION_KEY, HOURS_KEY].map(key => values.get(key) ?? null));
    loadedAt = Date.now();
    if (signature === state.signature) return;
    const stored = parse(values.get(PROFILE_KEY) ?? 'null');
    const agency = values.get(INSTALLATION_KEY) === 'clean' && stored?.kind === 'agency';
    state = agency
        ? { agency, sections: Object.freeze(knownSections(stored.sections)), hours: storedHours(values.get(HOURS_KEY) ?? 'null'), signature }
        : { ...VENUE, signature };
    revision += 1;
}

async function loadOperatingProfile(db) {
    const { rows } = await db.query('SELECT key, value FROM settings WHERE key = ANY($1)',
        [[PROFILE_KEY, INSTALLATION_KEY, HOURS_KEY]]);
    source = db;
    apply(rows);
    return state;
}

/** The set command, a restored backup or another server process may change the rows. */
function refreshOperatingProfile() {
    if (!source || refreshing || Date.now() - loadedAt < REFRESH_MS) return;
    loadedAt = Date.now();
    refreshing = loadOperatingProfile(source)
        .catch(err => log.warn(`Operating profile refresh failed: ${err.message}`))
        .finally(() => { refreshing = null; });
}

/** True only for the company of an agency copy. Every rule of the mode asks here. */
function isAgency(context = COMPANY_CONTEXT) {
    return state.agency && String(context || COMPANY_CONTEXT) === COMPANY_CONTEXT;
}

/** Timeline settings of an agency: no rooms view, and hidden sections stay off in them too. */
function agencyTimelineDisplay(value, context) {
    if (!isAgency(context)) return value;
    const afisha = state.sections.includes('afisha');
    return {
        ...value,
        roomTimelineEnabled: false,
        parkKitchenMode: state.sections.includes('kitchen') ? value?.parkKitchenMode : 'without_kitchen',
        enabledModules: { ...value?.enabledModules, afisha },
        timelineFeatures: { ...value?.timelineFeatures, afisha }
    };
}

function profileValue(profile, sections = []) {
    if (!PROFILES.includes(profile)) throw new Error(`Unknown profile: ${profile}. Use ${PROFILES.join(' or ')}`);
    return JSON.stringify(profile === 'agency' ? { kind: 'agency', sections: knownSections(sections) } : { kind: 'venue' });
}

async function saveAgencySections(db, sections) {
    await db.query(UPSERT, [PROFILE_KEY, profileValue('agency', sections)]);
    await loadOperatingProfile(db);
    return state.sections;
}

/** What a page may know before sign-in: no addresses, zones or prices. Null for a venue. */
function operatingProfileForPage() {
    return state.agency ? { kind: 'agency', sections: state.sections, hours: state.hours } : null;
}

module.exports = {
    OFFSITE_ROOM,
    AGENCY_SECTIONS: SECTIONS,
    PROFILES,
    PROFILE_KEY,
    agencyHours: () => state.hours,
    agencySections: () => state.sections,
    agencyTimelineDisplay,
    isAgency,
    loadOperatingProfile,
    operatingProfileForPage,
    operatingProfileRevision: () => revision,
    profileValue,
    refreshOperatingProfile,
    saveAgencySections
};
