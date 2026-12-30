'use strict';

/** The switch of AI agents in one business. No row in ai_agent_settings = off, and then nothing of it exists for anybody. */
const { audit } = require('./audit');
const { refuse } = require('./errors');
const { can, canOpen, loadPerson } = require('./people');

const MODES = Object.freeze(['off', 'pilot', 'on']);
const MANAGE_RIGHT = 'agents.settings.manage';

async function loadSettings(db, businessContext) {
    const { rows: [row] } = await db.query('SELECT mode, pilot_user_ids, halted FROM ai_agent_settings WHERE business_context = $1', [businessContext]);
    return { mode: row?.mode || 'off', pilotUserIds: (row?.pilot_user_ids || []).map(Number), halted: row?.halted === true };
}

async function isEnabled(db, businessContext) {
    return (await loadSettings(db, businessContext)).mode !== 'off';
}

const inPilot = (settings, personId) => settings.mode === 'on' || (settings.mode === 'pilot' && settings.pilotUserIds.includes(Number(personId)));

/** The right to the section «Агенти», whatever the pilot is. Without it a person has no working agents and gives them no work. */
const hasSection = person => canOpen(person, '/agents') && can(person, 'agents.use');
/** Whether this person has the section at all: their rights allow it, and it is on for them. */
const mayUse = (person, settings) => hasSection(person) && inPilot(settings, person.id);

async function saveSettings(db, { user, businessContext, mode, pilotUserIds, halted }) {
    const person = await loadPerson(db, user?.id, businessContext);
    if (!can(person, 'agents.settings.manage')) throw refuse('forbidden', 403, 'Вмикати агентів можуть лише власник CRM і директор.');
    const before = await loadSettings(db, businessContext);
    const next = {
        mode: mode === undefined ? before.mode : mode,
        pilotUserIds: pilotUserIds === undefined ? before.pilotUserIds : [...new Set((Array.isArray(pilotUserIds) ? pilotUserIds : []).map(Number))],
        halted: halted === undefined ? before.halted : halted === true
    };
    if (!MODES.includes(next.mode)) throw refuse('bad_settings', 400, 'Невідомий режим.');
    for (const id of next.pilotUserIds) {
        if (!await loadPerson(db, id, businessContext)) throw refuse('bad_settings', 400, 'У списку є людина, яка не працює в цій компанії.');
    }
    if (next.mode === 'pilot' && !next.pilotUserIds.length) throw refuse('bad_settings', 400, 'Оберіть хоча б одну людину для пробного режиму.');
    await db.query(
        `INSERT INTO ai_agent_settings (business_context, mode, pilot_user_ids, halted, updated_by_user_id) VALUES ($1, $2, $3::int[], $4, $5)
         ON CONFLICT (business_context) DO UPDATE SET mode = EXCLUDED.mode, pilot_user_ids = EXCLUDED.pilot_user_ids, halted = EXCLUDED.halted,
             updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = NOW()`,
        [businessContext, next.mode, next.pilotUserIds, next.halted, person.id]);
    await audit(db, { businessContext, kind: 'settings', decision: 'info', code: next.halted ? `${next.mode}_halted` : next.mode, actorUserId: person.id });
    return next;
}

module.exports = { MANAGE_RIGHT, MODES, hasSection, inPilot, isEnabled, loadSettings, mayUse, saveSettings };
