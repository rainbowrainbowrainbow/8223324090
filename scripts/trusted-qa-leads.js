'use strict';

// Operator tool only. Never load this module in server.js or in migrations.
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl, assertSafeIsolatedTestUrl } = require('./test-db-safety');
const { createTrustedQaRun } = require('../services/trustedQaRuns');

const { budget, date, endpoints, guardsPresent, limits, source, tables } = require('../services/leadQaContract');
const key = t => t === 'booking_counter' ? 'year' : 'id';

function check(ok, message) {
    if (!ok) throw new Error('QA6_' + message);
}

function target(env = process.env) {
    check(env.NODE_ENV === 'test' && env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
        && env.REQUIRE_ISOLATED_TEST_TARGET === 'true' && env.BACKUP_OUTBOUND_HOLD === 'true'
        && !env.DATABASE_URL && !env.PGOPTIONS && !env.PGSERVICE, 'ISOLATED_ONLY');
    const { url, databaseName } = assertSafeTestDatabaseUrl(env.TEST_DATABASE_URL, env);
    const base = assertSafeIsolatedTestUrl(env.TEST_URL);
    check(url.hostname === '127.0.0.1' && url.port && !url.search && !url.hash
        && /^qa6_test_[a-f0-9]{12}$/.test(databaseName)
        && base.hostname === url.hostname && base.href === base.origin + '/', 'TARGET');
    const suffix = databaseName.slice(-12);
    return { url, databaseName, base: base.origin, runId: 'qa6-' + suffix, marker: 'QA6-' + suffix, date };
}

function controller() {
    const { url, databaseName, runId, marker, base } = target();
    const pool = new Pool({ connectionString: url.href, max: 2, connectionTimeoutMillis: 5000 });
    async function transaction(expected, fn, cleanup = false) {
        check(expected === runId, 'RUN_ID');
        const c = await pool.connect();
        try {
            await c.query('BEGIN');
            await c.query("SET LOCAL search_path = public; SET LOCAL TIME ZONE 'UTC'; SET LOCAL lock_timeout = '4s'");
            const { rows: [db] } = await c.query('SELECT current_database() AS db, host(inet_server_addr()) AS host, inet_server_port() AS port');
            check(db.db === databaseName && db.host === url.hostname && db.port === Number(url.port), 'PEER');
            await c.query('SELECT pg_advisory_xact_lock(651667073)');
            await c.query('SAVEPOINT qa6_operation');
            let result;
            try {
                result = await fn(c);
            } catch (error) {
                if (cleanup && /^QA6_(INVENTORY_|MANIFEST|GUARD_MISSING|RUN_MISMATCH|RECEIPTS|DELETE_COUNT_)/.test(error.message)) {
                    await c.query('ROLLBACK TO SAVEPOINT qa6_operation');
                    await c.query(`UPDATE trusted_qa_runs SET state='blocked',updated_at=now()
                        WHERE run_id=$1 AND source=$2 AND state='active' AND id=(SELECT run FROM qa6_control)`, [runId, source]);
                    await c.query('COMMIT');
                }
                throw error;
            }
            await c.query('COMMIT');
            return result;
        } catch (error) {
            if (c.getTransactionStatus() !== 'I') await c.query('ROLLBACK').catch(() => {});
            throw error;
        } finally {
            c.release();
        }
    }

    async function lock(c) {
        await c.query('LOCK TABLE ' + tables.join(', ') + ', trusted_qa_runs, trusted_qa_run_entities IN SHARE ROW EXCLUSIVE MODE');
    }

    async function snapshot(c, id) {
        // Compare the complement of the ledger with the exact pre-run baseline.
        // No row contents or customer attributes leave PostgreSQL.
        const result = {};
        for (const table of tables) {
            const { rows: [row] } = await c.query(`
                SELECT count(*) FILTER (WHERE e.id IS NOT NULL)::int AS owned,
                       count(*) FILTER (WHERE e.id IS NOT NULL AND
                         (e.payload->>'digest' IS DISTINCT FROM qa6_digest(to_jsonb(t))
                          OR e.cleanup_state <> 'active'))::int AS drift,
                       qa6_digest(coalesce(jsonb_agg(qa6_digest(to_jsonb(t)) ORDER BY t.${key(table)})
                          FILTER (WHERE e.id IS NULL), '[]')) AS baseline
                FROM ${table} t LEFT JOIN trusted_qa_run_entities e
                ON e.run_id=$1 AND e.entity_type=$2 AND e.entity_id=t.${key(table)}::text`, [id, table]);
            result[table] = row;
        }
        return result;
    }

    async function start(expected, userId, releaseSha, token) {
        return transaction(expected, async c => {
            await lock(c);
            check(!(await c.query('SELECT 1 FROM trusted_qa_runs LIMIT 1')).rowCount, 'USED_DATABASE');
            check(/^[a-f0-9]{40}$/.test(releaseSha) && /^[A-Za-z0-9_-]{43}$/.test(token), 'BINDING');
            check((await c.query("SELECT 1 FROM users WHERE id=$1 AND role='senior_manager' AND is_active", [userId])).rowCount === 1, 'ACCOUNT');
            check((await c.query(`SELECT 1 FROM leads UNION ALL SELECT 1 FROM bookings
                UNION ALL SELECT 1 FROM customers WHERE name IS DISTINCT FROM $1
                UNION ALL SELECT 1 FROM outbox_events UNION ALL SELECT 1 FROM finance_transactions LIMIT 1`,
            [marker + ' outside'])).rowCount === 0, 'NONEMPTY');
            const { run } = await createTrustedQaRun(c, {
                source, runId, token, operatorUserId: userId, requiredUserId: userId,
                testCustomerMarker: marker, maxEntityCount: budget, ttlMinutes: 90,
                allowedEndpoints: endpoints, requiredLineId: runId, requiredProgramId: 'kv1',
                requiredRoomResourceId: 'room-marvel', allowedDate: date,
                allowedStartTime: '14:00', allowedEndTime: '19:00'
            });
            await c.query(require('node:fs').readFileSync(require('node:path').join(__dirname, 'trusted-qa-leads.sql'), 'utf8'));
            const initial = await snapshot(c, run.id);
            await c.query('INSERT INTO qa6_control(run, baseline, owner_id, deadline, release_sha, guarded_tables) SELECT id,$2,operator_user_id,expires_at,$3,$4 FROM trusted_qa_runs WHERE id=$1', [run.id, initial, releaseSha, tables]);
            for (const table of tables) {
                await c.query(`CREATE TRIGGER qa6_guard AFTER INSERT OR UPDATE OR DELETE ON ${table}
                    FOR EACH ROW EXECUTE FUNCTION qa6_capture('${limits[table]}')`);
            }
            // Block cascades into non-owned tables, including newly added foreign keys.
            const { rows: protectedTables } = await c.query(`
                SELECT DISTINCT conrelid::regclass::text AS name FROM pg_constraint
                WHERE contype='f' AND confrelid=ANY($1::regclass[]) AND conrelid<>ALL($1::regclass[])
                UNION SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'
                    AND oid<>ALL($1::regclass[]) AND relname<>ALL(ARRAY['trusted_qa_runs','trusted_qa_run_entities','trusted_qa_run_token_uses'])`, [tables]);
            for (const { name } of protectedTables) {
                check(/^[a-z_][a-z_0-9]*$/.test(name), 'UNKNOWN_RELATION');
                await c.query(`CREATE TRIGGER qa6_block BEFORE INSERT OR UPDATE OR DELETE ON ${name}
                    FOR EACH ROW EXECUTE FUNCTION qa6_refuse()`);
            }
            await c.query("INSERT INTO lines_by_date (business_context,date,line_id,name,color,from_sheet) VALUES ('event_genix',$1,$2,'QA','#008060',false)", [date, runId]);
            await c.query("INSERT INTO customers(name,instagram,business_context) VALUES ($1,$3,'event_genix'),($2,$3,'event_genix')",
                [marker + ' A', marker + ' B', runId.replace('-', '')]);
            check(await guardsPresent(c), 'GUARD_MISSING');
            return { runId, expiresAt: run.expires_at };
        });
    }

    async function inspect(expected, action = 'status') {
        check(['status', 'finish', 'recover'].includes(action), 'ACTION');
        return transaction(expected, async c => {
            await lock(c);
            const { rows: [run] } = await c.query(`
                SELECT r.id, r.state, r.expires_at <= clock_timestamp() AS expired, b.baseline
                FROM trusted_qa_runs r JOIN qa6_control b ON r.id=b.run
                WHERE r.run_id=$1 AND r.source=$2 AND r.test_customer_marker=$3
                    AND r.business_context='event_genix' AND r.required_line_id=$1
                    AND r.operator_user_id=r.required_user_id AND r.max_entity_count=$4
                    AND r.operator_user_id=b.owner_id AND r.expires_at<=b.deadline FOR UPDATE`,
            [runId, source, marker, budget]);
            check(run && ['active', 'cleaned'].includes(run.state), 'RUN_MISMATCH');
            check(await guardsPresent(c), 'GUARD_MISSING');
            const { rows } = await c.query(`
                SELECT entity_type, entity_id, cleanup_state FROM trusted_qa_run_entities
                WHERE run_id=$1 ORDER BY id`, [run.id]);
            const manifest = Object.fromEntries(tables.map(t => [t, []]));
            for (const row of rows) {
                check(tables.includes(row.entity_type) && row.cleanup_state === run.state, 'MANIFEST');
                manifest[row.entity_type].push(row.entity_id);
            }
            async function verify(cleaned) {
                const now = await snapshot(c, run.id);
                for (const t of tables) {
                    check(manifest[t].length <= limits[t] && now[t].drift === 0
                        && now[t].owned === (cleaned ? 0 : manifest[t].length)
                        && now[t].baseline === run.baseline[t].baseline, 'INVENTORY_' + t);
                }
            }
            await verify(run.state === 'cleaned');
            const report = { runId, state: run.state, expired: run.expired, manifest, deleted: 0 };
            if (action === 'status' || run.state === 'cleaned') return report;
            check(action !== 'recover' || run.expired, 'NOT_EXPIRED');
            await c.query("UPDATE trusted_qa_runs SET state='cleanup_pending',updated_at=now() WHERE id=$1", [run.id]);
            for (const t of tables) {
                if (!manifest[t].length) continue;
                const deleted = await c.query(`DELETE FROM ${t} WHERE ${key(t)}::text=ANY($1::text[])`, [manifest[t]]);
                check(deleted.rowCount === manifest[t].length, 'DELETE_COUNT_' + t);
                report.deleted += deleted.rowCount;
            }
            await verify(true);
            const cleaned = await c.query("SELECT 1 FROM trusted_qa_run_entities WHERE run_id=$1 AND cleanup_state='cleaned'", [run.id]);
            check(cleaned.rowCount === rows.length, 'RECEIPTS');
            await c.query("UPDATE trusted_qa_runs SET state='cleaned',updated_at=now() WHERE id=$1", [run.id]);
            return { ...report, state: 'cleaned' };
        }, action !== 'status');
    }
    let closing;
    return { runId, marker, base, date, start, inspect, close: () => (closing ??= pool.end()) };
}

module.exports = { controller, target, limits };

if (require.main === module) {
    (async () => {
        const [action, runId, confirmation, account, sha] = process.argv.slice(2);
        check(action === 'status' || (action === 'recover' && confirmation === 'CLEAN-' + runId)
            || (action === 'prepare' && confirmation === 'PREPARE-' + runId
                && /^[1-9]\d*$/.test(account) && !process.stdin.isTTY), 'CONFIRM');
        const qa = controller();
        try {
            // A private parent process supplies a fresh token over a pipe. Never print it.
            if (action === 'prepare') {
                const token = require('node:fs').readFileSync(0, 'utf8').trim();
                console.log(JSON.stringify(await qa.start(runId, Number(account), sha, token)));
            } else {
                console.log(JSON.stringify(await qa.inspect(runId, action)));
            }
        } finally {
            await qa.close();
        }
    })().catch(error => {
        console.error(/^QA6_[A-Za-z_]+$/.test(error.message) ? error.message : 'QA6_BLOCKED');
        process.exitCode = 1;
    });
}
