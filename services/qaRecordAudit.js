'use strict';

/**
 * Read-only identification of test/QA records (X-01 comment, X-10).
 * Prepares the Red block QA-DATA-CLEANUP: nothing is changed or deleted here.
 * The report carries counts and ids only — never names or phone numbers.
 */

const { normalizePhone } = require('./phone');

const SERVICE_ACCOUNT_PATTERN = /(codex|verifier|hermes|openclaw|kleshnya[_ -]?bot|integration|\bbot\b|_bot\b|\bqa\b|qa[_ -]|[_ -]qa|smoke|fixture|synthetic|\btest\b|test[_ -]|[_ -]test|тест)/i;
const QA_SOURCE_PATTERN = /(qa|test|smoke|verifier|codex|fixture|synthetic|dry[_-]?run|тест)/i;
const TEST_NAME_PATTERN = /^(test|тест|qa|codex|fixture|synthetic|asdf|qwe|йцу|xxx|ххх)\b|\b(qa|test|тест)\b/i;

function cleanText(value) {
    return String(value ?? '').trim();
}

function isServiceAccount(user = {}) {
    if (user.is_system === true) return true;
    const status = cleanText(user.system_status).toLowerCase();
    if (status) return true;
    return SERVICE_ACCOUNT_PATTERN.test(cleanText(user.username)) || SERVICE_ACCOUNT_PATTERN.test(cleanText(user.name));
}

function isQaSource(...values) {
    return values.some(value => {
        const text = cleanText(value);
        return Boolean(text) && QA_SOURCE_PATTERN.test(text);
    });
}

/** Junk phone: something was typed, but it is not a usable number. */
function hasInvalidPhone(phone) {
    const text = cleanText(phone);
    return Boolean(text) && !normalizePhone(text).valid;
}

/** Obvious test names: digits only, one character, or test/QA words. */
function isObviousTestName(name) {
    const text = cleanText(name);
    if (!text) return false;
    if (/^\d+$/.test(text)) return true;
    if (text.length < 2) return true;
    return TEST_NAME_PATTERN.test(text);
}

function emptyBucket() {
    return { count: 0, ids: [] };
}

function addTo(bucket, id) {
    bucket.count += 1;
    bucket.ids.push(Number(id));
}

function groupByBusiness(map, businessContext, key, id) {
    const context = cleanText(businessContext) || 'event_genix';
    if (!map[context]) map[context] = {};
    if (!map[context][key]) map[context][key] = emptyBucket();
    addTo(map[context][key], id);
}

/**
 * Classifies already-loaded rows. Pure function, so it is unit-tested without a DB.
 */
function classifyQaRecords({ users = [], leads = [], customers = [] } = {}) {
    const report = {
        serviceAccounts: emptyBucket(),
        leads: { qaSource: emptyBucket(), invalidPhone: emptyBucket(), testName: emptyBucket(), assignedToServiceAccount: emptyBucket(), candidates: emptyBucket() },
        customers: { qaSource: emptyBucket(), invalidPhone: emptyBucket(), testName: emptyBucket(), candidates: emptyBucket() },
        byBusiness: {}
    };

    const serviceIds = new Set();
    for (const user of users) {
        if (!isServiceAccount(user)) continue;
        serviceIds.add(Number(user.id));
        addTo(report.serviceAccounts, user.id);
    }

    for (const lead of leads) {
        const reasons = [];
        if (isQaSource(lead.source, lead.source_channel)) reasons.push('qaSource');
        if (hasInvalidPhone(lead.phone)) reasons.push('invalidPhone');
        if (isObviousTestName(lead.client_name)) reasons.push('testName');
        if (lead.assigned_to != null && serviceIds.has(Number(lead.assigned_to))) reasons.push('assignedToServiceAccount');
        for (const reason of reasons) {
            addTo(report.leads[reason], lead.id);
            groupByBusiness(report.byBusiness, lead.business_context, `leads.${reason}`, lead.id);
        }
        if (reasons.length) addTo(report.leads.candidates, lead.id);
    }

    for (const customer of customers) {
        const reasons = [];
        if (isQaSource(customer.source)) reasons.push('qaSource');
        if (hasInvalidPhone(customer.phone)) reasons.push('invalidPhone');
        if (isObviousTestName(customer.name)) reasons.push('testName');
        for (const reason of reasons) {
            addTo(report.customers[reason], customer.id);
            groupByBusiness(report.byBusiness, customer.business_context, `customers.${reason}`, customer.id);
        }
        if (reasons.length) addTo(report.customers.candidates, customer.id);
    }

    return report;
}

/**
 * Loads the minimum columns with SELECT only, inside a READ ONLY transaction.
 */
async function auditQaRecords(pool, { businessContext = null } = {}) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN TRANSACTION READ ONLY');
        const scope = businessContext ? [businessContext] : [];
        const scopeSql = businessContext ? `WHERE COALESCE(business_context, 'event_genix') = $1` : '';
        const users = (await client.query('SELECT id, username, name, role, is_active FROM users')).rows;
        const leads = (await client.query(
            `SELECT id, business_context, client_name, phone, source, source_channel, assigned_to FROM leads ${scopeSql}`,
            scope
        )).rows;
        const customers = (await client.query(
            `SELECT id, business_context, name, phone, source FROM customers ${scopeSql}`,
            scope
        )).rows;
        await client.query('ROLLBACK');
        return {
            generatedAt: new Date().toISOString(),
            businessContext: businessContext || 'all',
            totals: { users: users.length, leads: leads.length, customers: customers.length },
            ...classifyQaRecords({ users, leads, customers })
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

module.exports = {
    auditQaRecords,
    classifyQaRecords,
    hasInvalidPhone,
    isObviousTestName,
    isQaSource,
    isServiceAccount
};
