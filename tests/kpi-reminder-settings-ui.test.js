'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validateSettingKey } = require('../services/booking');
const { CHANNEL_SETTING_KEY, normalizeChannelMode } = require('../services/taskKpiReminder');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('settings modal has a CRM / Telegram / both switch for the KPI reminder channel', () => {
    const html = read('index.html');
    const select = html.match(/<select id="settingsKpiReminderChannel">([\s\S]*?)<\/select>/);
    assert.ok(select, 'select exists');
    const values = [...select[1].matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(values, ['crm', 'telegram', 'both']);
    for (const value of values) assert.equal(normalizeChannelMode(value), value);
});

test('the switch loads and saves through the existing settings API, with the key the scheduler reads', () => {
    const js = read('js/settings.js');
    assert.equal(CHANNEL_SETTING_KEY, 'kpi_reminder_channel');
    assert.ok(validateSettingKey(CHANNEL_SETTING_KEY), 'accepted by POST /api/settings');
    assert.match(js, /apiGetSetting\('kpi_reminder_channel'\)/);
    assert.match(js, /apiSaveSetting\('kpi_reminder_channel', normalizeKpiReminderChannel\(/);
    // No new route and no new access rule: the generic settings route keeps its own checks.
    assert.doesNotMatch(read('routes/settings.js'), /kpi_reminder_channel/);
});

test('the client normalizer matches the server one', () => {
    const js = read('js/settings.js');
    const fn = js.match(/function normalizeKpiReminderChannel\(value\) \{[\s\S]*?\n\}/)[0];
    const normalize = new Function(`${fn}; return normalizeKpiReminderChannel;`)();
    for (const input of ['crm', 'TELEGRAM', ' both ', '', null, undefined, 'sms']) {
        assert.equal(normalize(input), normalizeChannelMode(input), String(input));
    }
});
