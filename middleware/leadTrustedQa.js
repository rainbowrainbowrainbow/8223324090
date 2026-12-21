'use strict';

const { Pool } = require('pg');
const { loadTrustedQaRun, consumeTrustedQaToken } = require('../services/trustedQaRuns');
const { businessContextFromRequest } = require('../services/businessContext');
const { getReleaseMetadata } = require('../services/release');
const { configured, runWithLeadQa } = require('../services/leadQaScope');

const { budget, date, guardsPresent, source } = require('../services/leadQaContract');

const prefix = '/trusted-lead-qa';
const branch = 'codex/eventgenix-production';
const fields = (body, allowed) => body && typeof body === 'object' && !Array.isArray(body)
    && Object.keys(body).every(key => allowed.includes(key));
const days = ['2027-01-01', '2027-03-28', '2027-07-01', '2027-10-31', '2028-02-29', null];
const positive = n => Number.isSafeInteger(n) && n > 0;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function scope(method, path, body, run) {
    const b = body || {};
    if (method === 'POST' && path === '/leads') {
        const label = run.test_customer_marker + ' ';
        if (!fields(b, ['client_name','instagram','source','event_date']) || b.source !== 'other'
            || typeof b.client_name !== 'string' || !b.client_name.startsWith(label)) return null;
        const name = b.client_name.slice(label.length);
        if (!['65-A','65-B','66','70','71','72','73'].includes(name)
            || (name === '73' ? !days.includes(b.event_date) : b.event_date !== run.allowed_date)
            || b.instagram !== (name === '66' ? run.run_id.replace('-', '') : undefined)) return null;
        return { name };
    }
    if (method === 'GET' && fields(b, []) &&
        ['/lines/' + date, '/bookings/' + date, '/timeline/resources'].includes(path)) return { timeline: true };
    if (method === 'GET' && path === '/leads' && fields(b, [])) return { list: true };
    const m = /^\/leads\/([1-9]\d{0,8})(\/booking-context|\/workspace|\/link-customer)?$/.exec(path);
    if (m) {
        const lead = Number(m[1]);
        if (method === 'GET' && ['/booking-context', '/workspace'].includes(m[2]) && fields(b, [])) return { lead };
        if (method === 'DELETE' && !m[2] && fields(b, [])) return { lead, name: '72' };
        if (method !== 'POST' || m[2] !== '/link-customer' || b.confirmed !== true) return null;
        if (fields(b, ['confirmed','createNew']) && b.createNew === true) return { lead };
        if (fields(b, ['confirmed','customerId']) && positive(b.customerId)) return { lead, customer: b.customerId, name: '66' };
        return null;
    }
    if (method !== 'POST' || path !== '/bookings') return null;
    const fixed = {
        date: run.allowed_date, lineId: run.run_id, room: 'Марвел', roomResourceId: 'room-marvel',
        programCode: 'КВ1', programName: 'Легендарний тренд', programId: 'kv1', label: 'КВ1',
        duration: 60, price: 2200, category: 'quest', hosts: 1, status: 'preliminary', skipNotification: true
    };
    if (!fields(b, [...Object.keys(fixed), 'leadId','time','leadRequestId','additionalFor'])
        || Object.entries(fixed).some(([key, value]) => b[key] !== value)
        || !positive(b.leadId) || typeof b.leadRequestId !== 'string' || !uuid.test(b.leadRequestId)
        || !['14:00','16:00','18:00'].includes(b.time)) return null;
    if (b.additionalFor !== undefined && (!Array.isArray(b.additionalFor) || b.additionalFor.length !== 1
        || typeof b.additionalFor[0] !== 'string' || !/^BK-\d{4}-\d+$/.test(b.additionalFor[0]))) return null;
    return { lead: b.leadId, booking: b.additionalFor?.[0], slot: b.time };
}

function connectionOptions(env) {
    const url = new URL(env.TRUSTED_LEAD_QA_DATABASE_URL);
    const local = url.hostname === '127.0.0.1' && env.NODE_ENV === 'test';
    const database = url.pathname.slice(1);
    const primary = env.DATABASE_URL ? decodeURIComponent(new URL(env.DATABASE_URL).pathname.slice(1)) : env.PGDATABASE;
    if (!primary || primary === database || !/^qa6_test_[a-f0-9]{12}$/.test(database)
        || !['postgres:', 'postgresql:'].includes(url.protocol) || !url.port || !url.username
        || url.hash || url.search || (!local && !url.password)) throw Error('QA6_TARGET');
    return { host: url.hostname, port: Number(url.port), database, user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password), ssl: local ? false : { rejectUnauthorized: true },
        max: 5, idleTimeoutMillis: 10000, connectionTimeoutMillis: 4000, statement_timeout: 8000 };
}

async function claim(client, req, path, database, release) {
    const token = req.get('X-Lead-QA-Token');
    if (!/^[A-Za-z0-9_-]{43}$/.test(token || '') || !uuid.test(req.get('X-QA-Run-Request-Id') || '')
        || !req.user || typeof req.user.role !== 'string' || businessContextFromRequest(req) !== 'event_genix'
        || (req.get('X-Business-Context') && req.get('X-Business-Context') !== 'event_genix')
        || req.get('X-Disposable-QA-Token') || req.get('X-QA-Run-Token')
        || !release.deploymentMetadata.complete || release.sourceBranch !== branch) return false;
    const run = await loadTrustedQaRun(client, token, 'event_genix');
    if (!run || run.source !== source || run.max_entity_count !== budget || run.run_id !== 'qa6-' + database.slice(-12)
        || run.required_user_id !== Number(req.user.id) || run.operator_user_id !== run.required_user_id
        || run.test_customer_marker !== 'QA6-' + database.slice(-12) || run.required_line_id !== run.run_id
        || run.allowed_date !== date || run.required_program_id !== 'kv1'
        || run.required_room_resource_id !== 'room-marvel') return false;
    const input = scope(req.method, path, req.body, run);
    const endpoint = req.method + ' ' + path.replace(/^\/leads\/\d+/, '/leads/:id');
    if (!input || !Array.isArray(run.allowed_endpoints) || !run.allowed_endpoints.includes(endpoint)) return false;
    // Match the immutable operator fixture registered by prepare. The normal router checks capabilities.
    const ok = await client.query(`
        SELECT 1 FROM qa6_control c JOIN users u ON u.id=c.owner_id JOIN trusted_qa_runs r ON r.id=c.run
        WHERE current_database()=$1 AND c.run=$2 AND c.release_sha=$3 AND c.owner_id=$4 AND u.username=$5
        AND u.role=$6 AND u.is_active AND c.deadline>=r.expires_at
        AND r.state='active' AND r.expires_at>clock_timestamp() AND r.token_use_count<60
        FOR UPDATE OF r`,
        [database, run.id, release.commitSha, run.required_user_id, req.user.username, req.user.role]);
    if (!ok.rowCount || !await guardsPresent(client)) return false;
    if (input.list && (await client.query(
        "SELECT 1 FROM leads WHERE NOT qa6_owned($1,'leads',id::text) LIMIT 1", [run.id])).rowCount) return false;
    if (input.lead) {
        const { rows: [lead] } = await client.query(
            "SELECT client_name FROM leads WHERE id=$1 AND qa6_owned($2,'leads',id::text)",
            [input.lead, run.id]);
        if (!lead) return false;
        const name = lead.client_name.slice(run.test_customer_marker.length + 1);
        if (input.name && input.name !== name) return false;
        if (path.endsWith('/link-customer') && !input.customer && !['65-A','65-B','70','73'].includes(name)) return false;
        if (input.slot && !(name === '71' && input.slot !== '18:00'
            || name === '66' && input.slot === '14:00' && !input.booking
            || name === '72' && input.slot === '18:00' && !input.booking)) return false;
    }
    for (const [table, id] of [['customers',input.customer], ['bookings',input.booking]]) {
        if (id && !(await client.query('SELECT 1 WHERE qa6_owned($1,$2,$3)', [run.id,table,String(id)])).rowCount) return false;
    }
    await consumeTrustedQaToken(client, run, req, req.method + ' ' + path);
    return true;
}

let sandbox;
async function leadTrustedQa(req, res, next) {
    const marked = req.get('X-Lead-QA-Token') !== undefined;
    const inside = req.path.startsWith(prefix + '/');
    const deny = () => res.status(403).json({ success: false, code: 'lead_qa_rejected' });
    if (!inside) {
        // Refuse a misdirected runner even if a reverse proxy stripped one of its headers.
        const synthetic = /^QA6-[a-f0-9]{12} /.test(req.body?.client_name || '')
            || /^qa6-[a-f0-9]{12}$/.test(req.body?.lineId || '');
        return marked || (synthetic && /^\/(leads|bookings)\/?$/.test(req.path)) ? deny() : next();
    }
    res.set('Cache-Control', 'private, no-store');
    const path = req.path.slice(prefix.length);
    const handoff = req.method === 'GET' && /^\/leads\/[1-9]\d*\/workspace$/.test(path)
        && req.url === req.path + '?handoff=1';
    if (!configured || !marked || (!handoff && req.url !== req.path) || !process.env.TRUSTED_LEAD_QA_DATABASE_URL) return deny();
    let client;
    try {
        if (!sandbox) {
            sandbox = new Pool(connectionOptions(process.env));
            sandbox.on('error', () => console.error('QA6_DATABASE_UNAVAILABLE'));
        }
        client = await sandbox.connect();
        await client.query('BEGIN');
        if (!await claim(client, req, path, sandbox.options.database, getReleaseMetadata())) {
            await client.query('ROLLBACK');
            return deny();
        }
        await client.query('COMMIT');
    } catch {
        if (client) await client.query('ROLLBACK').catch(() => {});
        return deny();
    } finally {
        client?.release();
    }
    // Re-enter the normal router after the existing authentication and scope guards.
    req.url = path + (handoff ? '?handoff=1' : '');
    return runWithLeadQa(sandbox, next);
}

module.exports = { leadTrustedQa, connectionOptions, scope };
