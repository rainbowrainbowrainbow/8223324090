'use strict';

// Start one disposable CRM on a pre-created, empty, loopback-only database.
// No reset, reuse, remote hosts, inherited integration keys or production fallback.
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { Client } = require('pg');
const { target } = require('./trusted-qa-leads');

function restrictServer() {
    const { url, base } = target();
    const port = Number(new URL(base).port);
    const listen = net.Server.prototype.listen;
    const connect = net.Socket.prototype.connect;
    net.Server.prototype.listen = function (value, callback) {
        if (Number(value) !== port || typeof callback !== 'function') throw Error('QA6_BIND');
        return listen.call(this, port, url.hostname, callback);
    };
    net.Socket.prototype.connect = function (...args) {
        const first = Array.isArray(args[0]) ? args[0][0] : args[0];
        const opts = typeof first === 'object' ? first : { port: first, host: args[1] };
        if (opts?.host !== url.hostname || Number(opts.port) !== Number(url.port)) throw Error('QA6_EGRESS');
        return connect.apply(this, args);
    };
}

async function run() {
    const flags = {
        NODE_ENV: 'test', ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER: 'true',
        REQUIRE_ISOLATED_TEST_TARGET: 'true', BACKUP_OUTBOUND_HOLD: 'true',
        TEST_URL: process.env.TEST_URL || 'http://127.0.0.1:34683'
    };
    const fixture = target({ ...process.env, ...flags });
    const { url, databaseName, base, runId } = fixture;
    const control = target({ ...process.env, ...flags, TEST_DATABASE_URL: process.env.QA6_CONTROL_DATABASE_URL });
    if (control.databaseName === databaseName || control.url.port !== url.port) throw Error('QA6_DISTINCT_DATABASES');
    for (const { url, databaseName } of [fixture, control]) {
        const db = new Client({ connectionString: url.href, connectionTimeoutMillis: 5000 });
        await db.connect();
        try {
            const { rows: [peer] } = await db.query(`
                SELECT current_database() AS db, host(inet_server_addr()) AS host, inet_server_port() AS port,
                       (SELECT count(*) FROM pg_stat_user_tables) AS tables`);
            if (peer.db !== databaseName || peer.host !== url.hostname || peer.port !== Number(url.port)
                || Number(peer.tables) !== 0) throw Error('QA6_REQUIRES_EMPTY_LOCAL_DATABASE');
        } finally {
            await db.end();
        }
    }
    const port = new URL(base).port;
    const probe = net.createServer();
    probe.listen(Number(port), url.hostname);
    await once(probe, 'listening');
    await new Promise(resolve => probe.close(resolve));
    const secret = () => randomBytes(32).toString('hex');
    const username = 'isolated_' + randomBytes(5).toString('hex');
    const password = secret();
    const osKeys = ['PATH', 'TEMP', 'TMP', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'SystemDrive'];
    const env = {
        ...Object.fromEntries(osKeys.filter(k => process.env[k]).map(k => [k, process.env[k]])),
        ...flags, QA6_ISOLATED: 'true', QA6_CONTROL_DATABASE_URL: control.url.href,
        RAILWAY_GIT_COMMIT_SHA: secret().slice(0,40), RAILWAY_GIT_BRANCH: 'codex/eventgenix-production', TZ: process.env.QA6_TZ === 'UTC' ? 'UTC' : 'Europe/Kyiv',
        TEST_DATABASE_URL: url.href, TEST_DATABASE_RESET_CONFIRM: process.env.TEST_DATABASE_RESET_CONFIRM,
        PGHOST: url.hostname, PGPORT: url.port, PGDATABASE: databaseName,
        PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
        JWT_SECRET: secret(), PORT: port, BOOTSTRAP_CREATOR_USERNAME: username,
        BOOTSTRAP_CREATOR_PASSWORD: password, BOOTSTRAP_CREATOR_NAME: 'QA',
        TEST_USER: username, TEST_PASS: password, SKIP_TELEGRAM_BOT_STARTUP_CONFIG: 'true'
    };
    const options = { cwd: path.resolve(__dirname, '..'), env, windowsHide: true };
    console.log('Isolated run', runId, env.TZ);
    let server;
    try {
        for (const init of [true, false]) {
            const serverEnv = init ? env : { ...env, PGDATABASE: control.databaseName,
                PGUSER: decodeURIComponent(control.url.username), PGPASSWORD: decodeURIComponent(control.url.password),
                TRUSTED_LEAD_QA_DATABASE_URL: url.href };
            server = spawn(process.execPath, ['-r', __filename, 'server.js'], { ...options, env: serverEnv, stdio: 'ignore' });
            try {
                const expires = Date.now() + 300000;
                for (;;) {
                    if (server.exitCode !== null || Date.now() > expires) throw Error('QA6_STARTUP');
                    const ok = await fetch(base + '/api/version', { redirect: 'error', signal: AbortSignal.timeout(1500) })
                        .then(res => res.ok).catch(() => false);
                    if (ok) break;
                    await delay(500);
                }
            } finally {
                if (init) {
                    const done = once(server, 'exit');
                    if (server.exitCode === null) { server.kill(); await done; }
                }
            }
        }
        const testEnv = { ...env };
        if (process.env.QA6_BROWSER === 'true') {
            Object.assign(testEnv, { QA6_BROWSER: 'true', QA6_EVIDENCE: process.env.QA6_EVIDENCE,
                NODE_PATH: process.env.NODE_PATH, LOCALAPPDATA: process.env.LOCALAPPDATA,
                USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME });
        }
        const test = spawn(process.execPath, ['tests/integration/trusted-qa-leads.test.js'],
            { ...options, env: testEnv, stdio: 'inherit' });
        const [code] = await once(test, 'exit');
        if (code !== 0) throw Error('QA6_CHECK_INVENTORY');
    } finally {
        server?.kill();
    }
}

if (require.main === module) {
    run().catch(error => {
        console.error(/^QA6_[A-Z_]+$/.test(error.message) ? error.message : 'QA6_SANDBOX_BLOCKED');
        process.exitCode = 1;
    });
} else if (process.env.QA6_ISOLATED === 'true') {
    restrictServer();
}
