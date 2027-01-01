'use strict';

const { afterEach, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const profile = require('../services/operatingProfile');
const { normalizeTimelineDisplaySettings } = require('../services/timelineResources');
const { checkServerDuplicate, validateBookingWithinWorkingHours } = require('../services/booking');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const settingsDb = values => ({
    values,
    async query(sql, params) {
        if (/^INSERT INTO settings/.test(sql)) { values[params[0]] = params[1]; return { rows: [] }; }
        return { rows: params[0].filter(key => key in values).map(key => ({ key, value: values[key] })) };
    }
});
const load = values => profile.loadOperatingProfile(settingsDb(values));
const agencyRows = (sections = []) => ({ installation_profile: 'clean', operating_profile: JSON.stringify({ kind: 'agency', sections }) });

afterEach(() => load({}));

test('the mode is on only in a prepared clean copy and only for its own company', async () => {
    for (const values of [{}, { installation_profile: 'clean' }, { ...agencyRows(), installation_profile: 'legacy' },
        { operating_profile: agencyRows().operating_profile }, { installation_profile: 'clean', operating_profile: 'not json' }]) {
        await load(values);
        assert.equal(profile.isAgency(), false, JSON.stringify(values));
        assert.equal(profile.operatingProfileForPage(), null);
        assert.equal(profile.agencyHours(), null);
    }
    await load(agencyRows());
    assert.equal(profile.isAgency('event_genix'), true);
    assert.equal(profile.isAgency('maysternya_doli'), false);
    assert.equal(profile.isAgency('another_company'), false);
});

test('sections come back one by one and unknown ones are dropped', async () => {
    const db = settingsDb(agencyRows());
    await profile.loadOperatingProfile(db);
    assert.deepEqual([...await profile.saveAgencySections(db, ['kitchen', 'payroll'])], ['kitchen']);
    assert.deepEqual(JSON.parse(db.values.operating_profile), { kind: 'agency', sections: ['kitchen'] });
    assert.throws(() => profile.profileValue('hotel'), /Unknown profile/);
});

test('an agency books by its own hours and a venue keeps the fixed ones', async () => {
    const fits = (time, businessContext = 'event_genix') => validateBookingWithinWorkingHours(
        { date: '2031-06-11', time, duration: 60 }, { businessContext }).valid;
    assert.equal(fits('10:00'), false);
    await load(agencyRows());
    assert.equal(fits('10:00'), true);
    assert.equal(fits('20:00'), true);
    assert.equal(fits('20:30'), false);
    assert.equal(fits('08:00'), false);
    await load({ ...agencyRows(), company_working_hours: JSON.stringify({ weekday: { start: '08:00', end: '18:30' }, weekend: { start: '10:00', end: '22:00' } }) });
    assert.equal(fits('08:00'), true);
    assert.equal(fits('18:00'), false);
});

test('the same show may run in two places at once only for an agency', async () => {
    let asked = 0;
    const client = { query: async () => { asked += 1; return { rows: [{ id: 'B1', time: '12:00', duration: 60, program_id: 'show' }] }; } };
    await checkServerDuplicate(client, '2031-06-14', 'show', '12:00', 60);
    assert.equal(asked > 0, true);
    asked = 0;
    await load(agencyRows());
    assert.equal(await checkServerDuplicate(client, '2031-06-14', 'show', '12:00', 60), null);
    assert.equal(asked, 0);
});

test('an agency has no rooms view, and a hidden section stays off in the timeline', async () => {
    const stored = { mode: 'park', roomTimelineEnabled: true, defaultTimelineView: 'rooms', enabledModules: { afisha: true } };
    const venue = normalizeTimelineDisplaySettings(stored, 'event_genix');
    assert.equal(venue.roomTimelineEnabled, true);
    await load(agencyRows());
    const agency = normalizeTimelineDisplaySettings(stored, 'event_genix');
    assert.equal(agency.roomTimelineEnabled, false);
    assert.equal(agency.defaultTimelineView, 'animators');
    assert.equal(agency.enabledModules.afisha, false);
    assert.equal(agency.enabledModules.kitchen, false);
    await load(agencyRows(['afisha', 'kitchen']));
    const restored = normalizeTimelineDisplaySettings(stored, 'event_genix');
    assert.equal(restored.enabledModules.afisha, true);
    assert.equal(restored.enabledModules.kitchen, true);
});

test('the menu hides the sections of a venue until they are brought back', () => {
    const source = read('js/components/sidebar.js');
    const table = source.match(/const AGENCY_SECTION_HREFS = [\s\S]*?\}\);/)[0];
    const rule = source.match(/function _agencyHidesItem[\s\S]*?\n    \}/)[0];
    const hides = (href, operatingProfile, context = 'event_genix') => vm.runInNewContext(
        `${table}\n${rule}\n_agencyHidesItem({ href }, context)`, { window: { CrmOperatingProfile: operatingProfile }, href, context });
    for (const [, href] of table.matchAll(/'(\/[^']+)'/g)) {
        assert.ok(source.includes(`href: '${href}'`), `${href} is not in the menu any more`);
        assert.equal(hides(href, undefined), false);
        assert.equal(hides(href, { kind: 'agency', sections: [] }), true);
        assert.equal(hides(href, { kind: 'agency', sections: [] }, 'another_company'), false);
    }
    assert.equal(hides('/afisha', { kind: 'agency', sections: ['afisha'] }), false);
    assert.equal(hides('/customers', { kind: 'agency', sections: [] }), false);
});
