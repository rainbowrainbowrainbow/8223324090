#!/usr/bin/env node
'use strict';

/**
 * Read-only report of test/QA records (X-01 comment, X-10) for the owner's
 * Red block QA-DATA-CLEANUP. SELECT only, inside a READ ONLY transaction;
 * prints counts and ids, never names or phone numbers. Deletes nothing.
 *
 * Usage:
 *   node scripts/audit-qa-records.js [--business-context event_genix] [--json]
 */

const { pool } = require('../db');
const { auditQaRecords } = require('../services/qaRecordAudit');

const args = process.argv.slice(2);

function argValue(name, fallback = null) {
    const exact = args.find(arg => arg.startsWith(`${name}=`));
    if (exact) return exact.slice(name.length + 1);
    const index = args.indexOf(name);
    if (index >= 0 && args[index + 1] && !args[index + 1].startsWith('--')) return args[index + 1];
    return fallback;
}

function idList(bucket, max = 50) {
    const shown = bucket.ids.slice(0, max).join(', ');
    return bucket.ids.length > max ? `${shown} … (+${bucket.ids.length - max})` : shown;
}

function printBucket(label, bucket) {
    console.log(`${label}: ${bucket.count}${bucket.count ? ` — id: ${idList(bucket)}` : ''}`);
}

function printText(report) {
    console.log('QA records audit (read-only, no names or phones)');
    console.log(`Scope: ${report.businessContext}; generated ${report.generatedAt}`);
    console.log(`Scanned: users ${report.totals.users}, leads ${report.totals.leads}, customers ${report.totals.customers}`);
    console.log('');
    printBucket('Service accounts (users)', report.serviceAccounts);
    console.log('');
    console.log('Leads');
    printBucket('  QA source', report.leads.qaSource);
    printBucket('  Invalid phone', report.leads.invalidPhone);
    printBucket('  Test-like name', report.leads.testName);
    printBucket('  Assigned to service account', report.leads.assignedToServiceAccount);
    printBucket('  Candidates (any reason)', report.leads.candidates);
    console.log('');
    console.log('Customers');
    printBucket('  QA source', report.customers.qaSource);
    printBucket('  Invalid phone', report.customers.invalidPhone);
    printBucket('  Test-like name', report.customers.testName);
    printBucket('  Candidates (any reason)', report.customers.candidates);
    console.log('');
    console.log('By business');
    for (const [context, buckets] of Object.entries(report.byBusiness)) {
        const parts = Object.entries(buckets).map(([key, bucket]) => `${key}=${bucket.count}`);
        console.log(`  ${context}: ${parts.join(', ')}`);
    }
    console.log('');
    console.log('Nothing was changed. Deletion needs the owner\'s Red block QA-DATA-CLEANUP with a dry run.');
}

async function main() {
    const report = await auditQaRecords(pool, {
        businessContext: argValue('--business-context') || argValue('--context')
    });
    if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
    else printText(report);
}

if (require.main === module) {
    main().catch(error => {
        console.error(`QA records audit failed: ${error.code || error.message}`);
        process.exitCode = 1;
    }).finally(async () => {
        await pool.end().catch(() => {});
    });
}
