#!/usr/bin/env node
'use strict';

/**
 * Children stored twice on one customer card: count, clean up, undo.
 * An operator runs it by hand; no release step, migration or server code calls it.
 * Rules, order of work and approval: docs/specs/child-duplicates-cleanup.md.
 */

const { parseArgs } = require('node:util');
const { Pool } = require('pg');
const { sslConfigForConnectionString } = require('./fix-attendance-historical-grace');
const { cleanChildDuplicates, reportChildDuplicates, restoreChildDuplicates } = require('../services/customerChildDuplicates');

const CONFIRM = Object.freeze({ clean: 'CLEAN_CUSTOMER_CHILD_DUPLICATES', restore: 'RESTORE_CUSTOMER_CHILD_DUPLICATES' });
const USAGE = `Usage:
  report  [--business-context KEY]
  clean   --business-context KEY                      (preview, read-only)
  clean   --business-context KEY --apply --max-rows N --max-families N --actor NAME --confirm ${CONFIRM.clean}
  restore --business-context KEY --run-id ID          (preview, read-only)
  restore --business-context KEY --run-id ID --apply --max-rows N --confirm ${CONFIRM.restore}

Connection (DATABASE_URL is never used):
  read-only  CHILD_DUPLICATES_READONLY_DATABASE_URL or PRODUCTION_READONLY_DATABASE_URL
  --apply    CHILD_DUPLICATES_WRITE_DATABASE_URL`;

function parseCommand(argv) {
    const { values, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        options: {
            'business-context': { type: 'string' }, 'run-id': { type: 'string' }, 'max-rows': { type: 'string' },
            'max-families': { type: 'string' }, actor: { type: 'string' }, confirm: { type: 'string' },
            apply: { type: 'boolean', default: false }, help: { type: 'boolean', default: false }
        }
    });
    const [command, ...rest] = positionals;
    if (values.help) return { help: true };
    if (rest.length || !['report', 'clean', 'restore'].includes(command)) throw new Error(USAGE);
    if (command !== 'report' && !values['business-context']) throw new Error('--business-context is required');
    if (command === 'restore' && !values['run-id']) throw new Error('--run-id is required');
    const whole = name => {
        if (!/^\d+$/.test(values[name] || '')) throw new Error(`--${name} must be the approved number`);
        return Number(values[name]);
    };
    const options = { command, apply: values.apply, businessContext: values['business-context'] ?? null, runId: values['run-id'], actor: values.actor };
    if (!values.apply) return options;
    if (command === 'report') throw new Error('report never writes');
    options.maxRows = whole('max-rows');
    if (command === 'clean') {
        options.maxFamilies = whole('max-families');
        if (!values.actor) throw new Error('--actor is required');
    }
    if (values.confirm !== CONFIRM[command]) throw new Error(`--confirm must be ${CONFIRM[command]}`);
    return options;
}

function connectionString(apply, env = process.env) {
    const value = apply ? env.CHILD_DUPLICATES_WRITE_DATABASE_URL
        : env.CHILD_DUPLICATES_READONLY_DATABASE_URL || env.PRODUCTION_READONLY_DATABASE_URL;
    if (!value) throw new Error(`Set ${apply ? 'CHILD_DUPLICATES_WRITE_DATABASE_URL' : 'CHILD_DUPLICATES_READONLY_DATABASE_URL'}`);
    return value;
}

async function main(argv) {
    const options = parseCommand(argv);
    if (options.help) return console.log(USAGE);
    const url = connectionString(options.apply);
    const pool = new Pool({ connectionString: url, ssl: sslConfigForConnectionString(url), max: 1, application_name: 'customer_child_duplicates' });
    try {
        const result = options.command === 'restore' ? await restoreChildDuplicates(pool, options)
            : options.apply ? await cleanChildDuplicates(pool, options)
                : await reportChildDuplicates(pool, options);
        console.log(JSON.stringify(result, null, 2));
    } finally {
        await pool.end();
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).catch(error => {
        // PostgreSQL puts row values into `detail`; the message and code are enough.
        console.error(`Child duplicates: ${error.code ? `${error.code}: ` : ''}${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = { CONFIRM, connectionString, parseCommand };
