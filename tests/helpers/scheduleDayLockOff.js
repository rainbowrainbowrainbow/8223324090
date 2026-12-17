'use strict';

// Integration fixtures that plan days already in the past turn «Закривати минулі дні» (Г21) off
// for their run. The lock itself has its own tests. Returns a restore of the previous setting.
async function disableScheduleDayLock(db, actor = 'integration_qa_operator') {
    const { SCHEDULE_DAY_LOCK_SETTINGS_KEY, saveScheduleDayLockSettings } = require('../../services/scheduleDayLock');
    const { settingsCache } = require('../../services/cache');
    const previous = (await db.query('SELECT value FROM settings WHERE key=$1', [SCHEDULE_DAY_LOCK_SETTINGS_KEY])).rows[0];
    await saveScheduleDayLockSettings(db, { enabled: false }, actor);
    return async () => {
        if (previous) await db.query('UPDATE settings SET value=$2 WHERE key=$1', [SCHEDULE_DAY_LOCK_SETTINGS_KEY, previous.value]);
        else await db.query('DELETE FROM settings WHERE key=$1', [SCHEDULE_DAY_LOCK_SETTINGS_KEY]);
        settingsCache.invalidate(SCHEDULE_DAY_LOCK_SETTINGS_KEY);
    };
}

module.exports = { disableScheduleDayLock };
