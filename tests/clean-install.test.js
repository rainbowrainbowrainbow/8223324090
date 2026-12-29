'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { KEEP, ADJUST, CLEAR } = require('../config/cleanInstallTables');
const { readOptions } = require('../scripts/prepare-clean-install');

const OWNER = {
    BOOTSTRAP_CREATOR_USERNAME: 'owner',
    BOOTSTRAP_CREATOR_PASSWORD: 'long-enough-password',
    BOOTSTRAP_CREATOR_NAME: 'Test Owner'
};
const ARGS = ['--database=new_copy', '--company=Test Company'];

describe('clean install options', () => {
    it('accepts a named database, a company and a complete owner', () => {
        const options = readOptions(ARGS, OWNER);
        assert.equal(options.database, 'new_copy');
        assert.equal(options.company, 'Test Company');
        assert.equal(options.owner.username, 'owner');
    });

    it('refuses incomplete or unsafe input', () => {
        const refused = [
            [[ARGS[1]], OWNER, /--database/],
            [[ARGS[0]], OWNER, /--company/],
            [[ARGS[0], `--company=${'x'.repeat(81)}`], OWNER, /--company/],
            [ARGS, {}, /BOOTSTRAP_CREATOR/],
            [ARGS, { ...OWNER, BOOTSTRAP_CREATOR_PASSWORD: 'short' }, /BOOTSTRAP_CREATOR_PASSWORD/],
            [ARGS, { ...OWNER, BOOTSTRAP_CREATOR_USERNAME: 'guardian' }, /system name/],
            [ARGS, { ...OWNER, FRONTLINE_PILOT_MODE: 'postgres' }, /pilot/]
        ];
        for (const [argv, env, message] of refused) assert.throws(() => readOptions(argv, env), message);
    });

    it('gives every table exactly one policy', () => {
        const all = [...KEEP, ...Object.keys(ADJUST), ...CLEAR];
        assert.deepEqual(all.filter((name, index) => all.indexOf(name) !== index), []);
    });
});
