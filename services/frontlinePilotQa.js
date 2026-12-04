'use strict';

const bcrypt = require('bcryptjs');
const { createDisposableQaMarker, DISPOSABLE_QA_TRUSTED_SOURCE } = require('./disposableQa');
const { SESSION_REVOCATION_CUTOFF_SQL } = require('./sessionRevocation');
const { TARGET_ID, INSTANCE_ID, validatePilotOrigin, verifyPilotDatabase, readPilotInstance } = require('./frontlinePilotTarget');

const SOURCE = 'frontline_pilot_qa';
const CONTEXT = 'event_genix';
const ENDPOINT = 'POST /internal/operator/frontline-pilot-qa';
const RUN_ID = /^frontlineqa-[a-f0-9]{12}$/;
const DATE = /^20\d\d-\d\d-\d\d$/;
const ROLE_FIXTURES = Object.freeze([
    { role: 'instructor', profession: 'trampoline_instructor', name: 'Тестовий батутист', department: 'animators', zone: 'Зона батутів', time: '14:00', task: 'Перевірити зону батутів' },
    { role: 'waiter', profession: 'waiter', name: 'Тестовий офіціант', department: 'cafe', zone: 'Зала кафе', time: '14:00', task: 'Підготувати столи' },
    { role: 'cleaning', profession: 'cleaner', name: 'Тестовий прибиральник', department: 'cleaning', zone: 'Зона входу', time: '13:30', task: 'Прибрати зону' },
    { role: 'cook', profession: 'cook', name: 'Тестовий кухар', department: 'kitchen', zone: 'Кухня', time: '14:15', task: 'Підготувати видачу' }
]);
const TABLES = Object.freeze({
    pilot_staff: ['staff', 'id'],
    pilot_account: ['users', 'id'],
    pilot_profile: ['employee_profiles', 'id'],
    pilot_membership: ['business_memberships', 'user_id'],
    pilot_shift: ['staff_schedule', 'id'],
    pilot_task: ['tasks', 'id'],
    pilot_line: ['lines_by_date', 'id'],
    pilot_booking: ['bookings', 'id']
});
const TYPES = new Set(Object.keys(TABLES));
const ENTITY_COUNTS = [4, 4, 4, 4, 8, 4, 2, 2];
const MAX_ENTITIES = ENTITY_COUNTS.reduce((total, count) => total + count, 0);
const MAX_TTL_MINUTES = 90;
const ARCHIVE_REASON = 'trusted_qa_frontline_pilot_closed';
const kyivDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' });
const registry = () => require('./trustedQaRuns');

function requirePilot(condition, code = 'FRONTLINE_PILOT_DRIFT') {
    if (!condition) throw new (registry().TrustedQaRunError)('Frontline pilot validation stopped the operation', code, {}, 409);
}

function nextDay(date) {
    return new Date(Date.parse(date + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
}

function describePlan(raw) {
    const { runId, operatorId, businessId, releaseSha, date, roomId, ttlMinutes,
        targetId, pilotOrigin, targetInstance } = raw || {};
    const plan = { runId, operatorId, businessId, releaseSha, date, roomId, ttlMinutes };
    if (targetId !== undefined || pilotOrigin !== undefined || targetInstance !== undefined) {
        requirePilot(TARGET_ID.test(targetId || '') && typeof pilotOrigin === 'string'
            && typeof targetInstance === 'string' && INSTANCE_ID.test(targetInstance), 'FRONTLINE_PILOT_PLAN_INVALID');
        Object.assign(plan, { targetId, pilotOrigin: validatePilotOrigin(pilotOrigin), targetInstance });
    }
    requirePilot(raw && Object.keys(raw).length === Object.keys(plan).length
        && Object.keys(raw).every(key => Object.hasOwn(plan, key))
        && typeof runId === 'string' && RUN_ID.test(runId)
        && typeof releaseSha === 'string' && /^[a-f0-9]{40}$/.test(releaseSha)
        && [operatorId, businessId].every(id => Number.isInteger(id) && id > 0 && id <= 2147483647)
        && typeof date === 'string' && DATE.test(date) && Number.isFinite(Date.parse(date + 'T00:00:00Z'))
        && new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) === date
        && typeof roomId === 'string' && /^room-qa-[a-z0-9-]{3,40}$/.test(roomId)
        && Number.isInteger(ttlMinutes) && ttlMinutes >= 5 && ttlMinutes <= MAX_TTL_MINUTES, 'FRONTLINE_PILOT_PLAN_INVALID');
    return { plan, planHash: registry().sha256(JSON.stringify(plan)) };
}

async function preflight(db, raw, { lock = false, target = null } = {}) {
    const description = describePlan(raw);
    const { plan } = description;
    if (target) {
        requirePilot(plan.targetId === target.targetId && plan.pilotOrigin === target.origin, 'FRONTLINE_PILOT_TARGET_MISMATCH');
        await verifyPilotDatabase(db, target);
        requirePilot(await readPilotInstance(db) === plan.targetInstance, 'FRONTLINE_PILOT_TARGET_MISMATCH');
    } else {
        const { rows: [identity] } = await db.query('SELECT current_database() AS name, host(inet_server_addr()) AS address');
        requirePilot(!plan.targetId && ['127.0.0.1', '::1'].includes(identity?.address)
            && /(^|[_-])(test|testing|ci|disposable)([_-]|$)/i.test(identity.name)
            && !/(^|[_-])(prod|production|live)([_-]|$)/i.test(identity.name), 'FRONTLINE_PILOT_LOCAL_TARGET_REQUIRED');
    }
    requirePilot(plan.date === kyivDay.format(new Date()), 'FRONTLINE_PILOT_DATE_MISMATCH');
    const organizationId = await require('./baselineAccessQa').verifyBaselineQaOperator(db, plan, { lock });
    const open = await db.query(`SELECT 1 FROM trusted_qa_runs
        WHERE run_id=$1 OR (source=$2 AND state IN ('active','cleanup_pending','blocked')) LIMIT 1`, [plan.runId, SOURCE]);
    requirePilot(!open.rowCount, 'FRONTLINE_PILOT_RUN_ALREADY_OPEN');
    if (target?.mode === 'hosted') {
        const { rows: [isolated] } = await db.query(`WITH retired AS (
            SELECT e.entity_type, e.entity_id FROM trusted_qa_run_entities e JOIN trusted_qa_runs r ON r.id=e.run_id
            WHERE r.source=$2 AND r.state='cleaned' AND e.cleanup_state='cleaned')
            SELECT NOT EXISTS(SELECT 1 FROM users WHERE id<>$1 AND
                (is_active OR id::text NOT IN (SELECT entity_id FROM retired WHERE entity_type='pilot_account')))
            AND NOT EXISTS(SELECT 1 FROM staff WHERE is_active OR
                id::text NOT IN (SELECT entity_id FROM retired WHERE entity_type='pilot_staff'))
            AND NOT EXISTS(SELECT 1 FROM bookings WHERE status IS DISTINCT FROM 'cancelled' OR
                id NOT IN (SELECT entity_id FROM retired WHERE entity_type='pilot_booking'))
            AND NOT EXISTS(SELECT 1 FROM tasks WHERE status IS DISTINCT FROM 'archived' OR
                id::text NOT IN (SELECT entity_id FROM retired WHERE entity_type='pilot_task'))
            AND NOT EXISTS(SELECT 1 FROM customers)
            AND NOT EXISTS(SELECT 1 FROM staff_schedule) AND NOT EXISTS(SELECT 1 FROM staff_checkins)
            AND NOT EXISTS(SELECT 1 FROM hr_time_records) AS clean`, [plan.operatorId, SOURCE]);
        requirePilot(isolated?.clean, 'FRONTLINE_PILOT_DATABASE_NOT_SYNTHETIC');
    }
    const room = await db.query(`SELECT name FROM timeline_resources WHERE business_context=$1 AND resource_id=$2
        AND type='room' AND is_active AND name LIKE 'QA %' AND metadata->>'workArea'='game_zone'
        ${lock ? 'FOR SHARE' : ''}`, [CONTEXT, plan.roomId]);
    requirePilot(room.rowCount === 1, 'FRONTLINE_PILOT_ROOM_NOT_ISOLATED');
    const busy = await db.query(`SELECT 1 FROM bookings WHERE business_context=$1 AND date=$2
        AND (room_resource_id=$3 OR room=$4) AND COALESCE(status,'confirmed') NOT IN ('cancelled','canceled')
        LIMIT 1`, [CONTEXT, plan.date, plan.roomId, room.rows[0].name]);
    requirePilot(!busy.rowCount, 'FRONTLINE_PILOT_ROOM_OCCUPIED');
    return { ...description, organizationId, roomName: room.rows[0].name,
        inventory: Object.fromEntries(Object.keys(TABLES).map((type, index) => [type, ENTITY_COUNTS[index]])) };
}

function passwordFor(passwords, role) {
    const password = passwords?.[role];
    requirePilot(typeof password === 'string' && /^[A-Za-z0-9_-]{24,72}$/.test(password), 'FRONTLINE_PILOT_PASSWORD_REQUIRED');
    return password;
}

function accountName(plan, fixture) {
    return `${plan.runId}-${fixture.role}`;
}

function staffName(plan, fixture) {
    return `${fixture.name} [${plan.runId}]`;
}

async function record(db, run, type, id, slot, match, plan) {
    const entry = await registry().registerQaEntity(db, { trusted: true, run }, type, id, { slot, match, plan });
    requirePilot(entry.registered, 'FRONTLINE_PILOT_REGISTRY_WRITE_FAILED');
}

async function createIdentity(db, run, plan, organizationId, fixture, passwordHash) {
    const { role, profession, department, zone } = fixture;
    const name = staffName(plan, fixture);
    const username = accountName(plan, fixture);
    const { rows: [staff] } = await db.query(`INSERT INTO staff(name,department,position,role_type,primary_role)
        VALUES ($1,$2,$3,$4,$4) RETURNING id`, [name, department, zone, profession]);
    const { rows: [account] } = await db.query(`INSERT INTO users(username,name,password_hash,role,
        business_contexts,default_business_context,password_changed_at)
        VALUES ($1,$2,$3,$4,ARRAY['event_genix']::text[],'event_genix',NOW()) RETURNING id`, [username, name, passwordHash, role]);
    const { rows: [profile] } = await db.query(`INSERT INTO employee_profiles(user_id,staff_id,full_name)
        VALUES ($1,$2,$3) RETURNING id`, [account.id, staff.id, name]);
    await db.query('INSERT INTO organization_memberships(organization_id,user_id,role) VALUES ($1,$2,\'member\')',
        [organizationId, account.id]);
    await db.query(`INSERT INTO business_memberships(organization_id,business_id,user_id,role,is_default)
        VALUES ($1,$2,$3,$4,true)`, [organizationId, plan.businessId, account.id, role]);
    for (const [type, id, match] of [
        ['pilot_staff', staff.id, { name, role_type: profession, company_structure_node_id: null }],
        ['pilot_account', account.id, { username, name, role, default_business_context: CONTEXT }],
        ['pilot_profile', profile.id, { full_name: name, staff_id: staff.id, user_id: account.id }],
        ['pilot_membership', account.id, { organization_id: organizationId, business_id: plan.businessId, role }]
    ]) await record(db, run, type, id, role, match, plan);
    return { accountId: account.id, staffId: staff.id, username };
}

async function createWork(db, run, plan, fixture, actor) {
    for (const [day, start, end] of [[plan.date, '10:00', '18:00'], [nextDay(plan.date), '11:00', '19:00']]) {
        const match = { staff_id: actor.staffId, date: day, shift_start: start, shift_end: end, status: 'working',
            note: `${fixture.zone} [${plan.runId}]`, business_context: CONTEXT, profession_key: fixture.profession };
        const { rows: [row] } = await db.query(`INSERT INTO staff_schedule(staff_id,date,shift_start,shift_end,status,note,business_context,profession_key)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [actor.staffId, day, start, end, 'working', match.note, CONTEXT, fixture.profession]);
        await record(db, run, 'pilot_shift', row.id, `${fixture.role}:${day}`, match, plan);
    }
    const title = `${fixture.time} · ${fixture.zone} · ${fixture.task} [${plan.runId}]`;
    const marker = { runId: plan.runId, role: fixture.role };
    const { rows: [task] } = await db.query(`INSERT INTO tasks(title,description,date,deadline,assigned_to,created_by,
        owner_user_id,created_by_user_id,business_context,task_mode,visibility,status,workflow_state,control_meta)
        VALUES ($1,$2,$3,$4,$5,$5,$6,$6,$7,'work','me_only','todo','todo',$8::jsonb) RETURNING id`,
    [title, fixture.task, plan.date, nextDay(plan.date) + 'T18:00:00', actor.username, actor.accountId, CONTEXT,
        JSON.stringify({ frontlinePilot: marker })]);
    await record(db, run, 'pilot_task', task.id, fixture.role, {
        title, assigned_to: actor.username, owner_user_id: actor.accountId, created_by_user_id: actor.accountId,
        business_context: CONTEXT, visibility: 'me_only', control_meta: { frontlinePilot: marker }
    }, plan);
    return task.id;
}

async function createEvents(db, run, plan, roomName, actors) {
    const events = [];
    for (const [role, time] of [['instructor', '14:00'], ['waiter', '15:00']]) {
        const { staffId, username } = actors.get(role);
        const lineId = String(staffId);
        const line = await db.query('INSERT INTO lines_by_date(date,line_id,name,business_context) VALUES ($1,$2,$3,$4) RETURNING id',
            [plan.date, lineId, username, CONTEXT]);
        await record(db, run, 'pilot_line', line.rows[0].id, role,
            { date: plan.date, name: username, line_id: lineId, business_context: CONTEXT }, plan);
        const id = `${plan.runId}-${role}`;
        const title = `Тестова подія [${id}]`;
        const disposableQa = createDisposableQaMarker({
            runId: plan.runId, source: DISPOSABLE_QA_TRUSTED_SOURCE,
            testCustomerMarker: run.test_customer_marker, kind: 'frontline_pilot_booking'
        });
        const extra = role === 'instructor' ? { disposableQa, menuPositions: [
            { id: id + '-dish', title: 'Тестова страва', quantity: 3, servingUnit: 'порції', servingTime: '14:15' }
        ] } : { disposableQa };
        await db.query(`INSERT INTO bookings(id,business_context,date,time,line_id,room_resource_id,room,label,
            program_name,category,duration,hosts,status,skip_notification,extra_data)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,'quest',60,1,'confirmed',true,$9::jsonb)`,
        [id, CONTEXT, plan.date, time, lineId, plan.roomId, roomName, title, JSON.stringify(extra)]);
        await record(db, run, 'pilot_booking', id, role, { id, business_context: CONTEXT, date: plan.date,
            time, line_id: lineId, room_resource_id: plan.roomId, label: title, skip_notification: true,
            customer_id: null, extra_data: extra }, plan);
        events.push(id);
    }
    return events;
}

// Run these entry points inside a transaction on one client, through the local operator CLI.
async function createRun(db, raw, approvedHash, passwords, options = {}) {
    const { planHash } = describePlan(raw);
    requirePilot(approvedHash === planHash, 'FRONTLINE_PILOT_PLAN_HASH_MISMATCH');
    const credentials = ROLE_FIXTURES.map(({ role }) => passwordFor(passwords, role));
    requirePilot(new Set(credentials).size === ROLE_FIXTURES.length, 'FRONTLINE_PILOT_PASSWORDS_MUST_DIFFER');
    const hashes = await Promise.all(credentials.map(password => bcrypt.hash(password, 10)));
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('frontline-pilot-qa',0))");
    const { plan, organizationId, roomName } = await preflight(db, raw, { ...options, lock: true });
    const { run } = await registry().createTrustedQaRun(db, {
        runId: plan.runId, source: SOURCE, businessContext: CONTEXT, allowedEndpoints: [ENDPOINT],
        operatorUserId: plan.operatorId, maxEntityCount: MAX_ENTITIES, ttlMinutes: plan.ttlMinutes,
        testCustomerMarker: `${plan.runId}:frontline:${planHash}`
    });
    const actors = new Map();
    for (const [index, fixture] of ROLE_FIXTURES.entries()) {
        const actor = await createIdentity(db, run, plan, organizationId, fixture, hashes[index]);
        actor.taskId = await createWork(db, run, plan, fixture, actor);
        actors.set(fixture.role, actor);
    }
    const bookings = await createEvents(db, run, plan, roomName, actors);
    return { runId: plan.runId, planHash, entityCount: MAX_ENTITIES, bookings,
        actors: ROLE_FIXTURES.map(({ role, name }) => ({ role, name, ...actors.get(role) })) };
}

function listByType(entities, type) {
    return entities.filter(entity => entity.entity_type === type);
}

function ids(entities, type) {
    return listByType(entities, type).map(entity => entity.entity_id);
}

function validateInventory(run, entities) {
    const { plan, planHash } = describePlan(entities[0]?.payload?.plan);
    const ttl = new Date(run.expires_at) - new Date(run.created_at);
    requirePilot(run.source === SOURCE && run.business_context === CONTEXT && run.run_id === plan.runId
        && run.test_customer_marker === `${plan.runId}:frontline:${planHash}`
        && Number(run.operator_user_id) === plan.operatorId && ttl === plan.ttlMinutes * 60000
        && Number(run.max_entity_count) === MAX_ENTITIES && entities.length === MAX_ENTITIES);
    requirePilot(Object.keys(TABLES).every((type, index) => listByType(entities, type).length === ENTITY_COUNTS[index]));
    const roles = ROLE_FIXTURES.map(fixture => fixture.role);
    const dates = [plan.date, nextDay(plan.date)];
    for (const entity of entities) {
        const { slot, match, plan: entityPlan } = entity.payload || {};
        requirePilot(describePlan(entityPlan).planHash === planHash && match && typeof match === 'object'
            && !Array.isArray(match) && Object.keys(match).length > 0
            && ['active', 'cleanup_pending', 'cleaned'].includes(entity.cleanup_state));
        requirePilot(entity.entity_type === 'pilot_booking'
            ? entity.entity_id === `${plan.runId}-${slot}` : /^[1-9]\d*$/.test(entity.entity_id));
    }
    const forSlot = (type, slot) => {
        const found = listByType(entities, type).filter(row => row.payload.slot === slot);
        requirePilot(found.length === 1);
        return found[0];
    };
    for (const fixture of ROLE_FIXTURES) {
        const { role } = fixture;
        const staff = forSlot('pilot_staff', role);
        const user = forSlot('pilot_account', role);
        const profile = forSlot('pilot_profile', role);
        const membership = forSlot('pilot_membership', role);
        const task = forSlot('pilot_task', role);
        const name = staffName(plan, fixture);
        const username = accountName(plan, fixture);
        requirePilot(staff.payload.match.name === name && staff.payload.match.role_type === fixture.profession
            && user.payload.match.name === name && user.payload.match.username === username && user.payload.match.role === role
            && Number(user.entity_id) !== plan.operatorId && profile.payload.match.full_name === name
            && Number(profile.payload.match.staff_id) === Number(staff.entity_id)
            && Number(profile.payload.match.user_id) === Number(user.entity_id)
            && membership.entity_id === user.entity_id && membership.payload.match.role === role
            && Number(membership.payload.match.business_id) === plan.businessId
            && task.payload.match.title === `${fixture.time} · ${fixture.zone} · ${fixture.task} [${plan.runId}]`
            && Number(task.payload.match.owner_user_id) === Number(user.entity_id)
            && Number(task.payload.match.created_by_user_id) === Number(user.entity_id)
            && task.payload.match.visibility === 'me_only' && task.payload.match.business_context === CONTEXT
            && task.payload.match.control_meta?.frontlinePilot?.runId === plan.runId);
        for (const date of dates) {
            const shift = forSlot('pilot_shift', `${role}:${date}`).payload.match;
            requirePilot(Number(shift.staff_id) === Number(staff.entity_id) && shift.date === date
                && shift.note === `${fixture.zone} [${plan.runId}]` && shift.business_context === CONTEXT);
        }
    }
    for (const role of roles.slice(0, 2)) {
        const staff = forSlot('pilot_staff', role).entity_id;
        const line = forSlot('pilot_line', role).payload.match;
        const booking = forSlot('pilot_booking', role).payload.match;
        const marker = booking.extra_data?.disposableQa;
        requirePilot(booking.line_id === staff && line.line_id === staff
            && line.name === accountName(plan, ROLE_FIXTURES.find(fixture => fixture.role === role))
            && line.business_context === CONTEXT && line.date === plan.date && booking.date === plan.date
            && booking.business_context === CONTEXT && booking.room_resource_id === plan.roomId
            && booking.label === `Тестова подія [${plan.runId}-${role}]`
            && booking.skip_notification === true && booking.customer_id === null
            && marker?.runId === plan.runId && marker.testCustomerMarker === run.test_customer_marker
            && marker.source === DISPOSABLE_QA_TRUSTED_SOURCE);
    }
    return plan;
}

async function lockOwnedRows(db, run, entities) {
    const cleaned = run.state === 'cleaned';
    for (const entity of entities) {
        const [table, key] = TABLES[entity.entity_type];
        const { match } = entity.payload;
        const { rows } = await db.query(`SELECT to_jsonb(t) @> $2::jsonb AS matched,
            to_jsonb(t)-'password_hash' AS row FROM ${table} t WHERE ${key}::text=$1 FOR UPDATE`,
        [entity.entity_id, JSON.stringify(cleaned && entity.entity_type === 'pilot_profile' ? { ...match, user_id: null } : match)]);
        if (cleaned && ['pilot_shift', 'pilot_line'].includes(entity.entity_type)) {
            requirePilot(rows.length === 0);
            continue;
        }
        requirePilot(rows.length === 1 && rows[0].matched);
        const row = rows[0].row;
        if (entity.entity_type === 'pilot_staff') {
            requirePilot(!row.phone && !row.telegram_username && Number(row.hourly_rate || 0) === 0);
        }
        if (['pilot_account', 'pilot_membership'].includes(entity.entity_type)) {
            requirePilot(['extra_roles', 'page_allowlist', 'page_denylist', 'action_allowlist', 'action_denylist']
                .every(field => !row[field]?.length));
        }
        if (entity.entity_type === 'pilot_account') {
            requirePilot(row.business_contexts?.length === 1 && row.business_contexts[0] === CONTEXT);
        }
        if (entity.entity_type === 'pilot_task') {
            requirePilot(cleaned ? row.status === 'archived' && row.archive_reason === ARCHIVE_REASON
                : ['todo', 'done'].includes(row.status) && !row.control_meta?.reportId);
        }
        if (entity.entity_type === 'pilot_booking') requirePilot(row.status === (cleaned ? 'cancelled' : 'confirmed'));
        if (cleaned && ['pilot_account', 'pilot_membership', 'pilot_profile', 'pilot_staff'].includes(entity.entity_type)) {
            requirePilot(row.is_active === false);
        }
    }
}

async function guardDependencies(db, entities, cleaned) {
    const staff = ids(entities, 'pilot_staff');
    const users = ids(entities, 'pilot_account');
    const tasks = ids(entities, 'pilot_task');
    const bookings = ids(entities, 'pilot_booking');
    for (const entity of listByType(entities, 'pilot_membership')) {
        const org = await db.query('SELECT organization_id,role,is_active FROM organization_memberships WHERE user_id=$1 FOR UPDATE',
            [entity.entity_id]);
        requirePilot(org.rowCount === 1 && Number(org.rows[0].organization_id) === Number(entity.payload.match.organization_id)
            && org.rows[0].role === 'member' && (!cleaned || org.rows[0].is_active === false));
    }
    const { rows: [result] } = await db.query(`SELECT
        EXISTS(SELECT 1 FROM employee_profiles WHERE (staff_id=ANY($1::int[]) OR user_id=ANY($2::int[])) AND NOT(id::text=ANY($3::text[])))
        OR EXISTS(SELECT 1 FROM staff_schedule WHERE staff_id=ANY($1::int[]) AND NOT(id::text=ANY($4::text[])))
        OR EXISTS(SELECT 1 FROM hr_shifts WHERE staff_id=ANY($1::int[]))
        OR EXISTS(SELECT 1 FROM hr_time_records WHERE staff_id=ANY($1::int[]))
        OR EXISTS(SELECT 1 FROM staff_checkins WHERE staff_id=ANY($1::int[]))
        OR EXISTS(SELECT 1 FROM staff_face_descriptors WHERE staff_id=ANY($1::int[]))
        OR EXISTS(SELECT 1 FROM payroll_reports WHERE staff_id=ANY($1::int[]))
        OR EXISTS(SELECT 1 FROM staff_profession_rates WHERE staff_id=ANY($1::int[]))
        OR EXISTS(SELECT 1 FROM staff_role_assignments WHERE staff_id=ANY($1::int[]))
        OR EXISTS(SELECT 1 FROM staff_documents WHERE staff_id=ANY($1::int[]))
        OR EXISTS(SELECT 1 FROM chat_channel_members WHERE user_id=ANY($2::int[]))
        OR EXISTS(SELECT 1 FROM telegram_crm_bindings WHERE user_id=ANY($2::int[]))
        OR EXISTS(SELECT 1 FROM tasks WHERE (owner_user_id=ANY($2::int[]) OR created_by_user_id=ANY($2::int[])
            OR (source_type='booking' AND source_id=ANY($6::text[]))) AND NOT(id::text=ANY($5::text[])))
        OR EXISTS(SELECT 1 FROM bookings WHERE (line_id=ANY($1::text[]) OR second_animator=ANY($1::text[]))
            AND NOT(id=ANY($6::text[])))
        OR EXISTS(SELECT 1 FROM lines_by_date WHERE line_id=ANY($1::text[]) AND NOT(id::text=ANY($7::text[])))
        OR EXISTS(SELECT 1 FROM task_action_history h JOIN tasks t ON t.id=h.task_id
            WHERE t.id::text=ANY($5::text[]) AND (h.actor_user_id IS DISTINCT FROM t.owner_user_id OR h.action_type<>'task_completed'))
        OR EXISTS(SELECT 1 FROM telegram_crm_delivery_outbox WHERE task_id::text=ANY($5::text[]))
        OR ($8::boolean AND EXISTS(SELECT 1 FROM refresh_tokens WHERE user_id=ANY($2::int[]) AND revoked_at IS NULL))
        AS found`, [staff, users, ids(entities, 'pilot_profile'), ids(entities, 'pilot_shift'), tasks,
        bookings, ids(entities, 'pilot_line'), cleaned]);
    requirePilot(result?.found === false, 'FRONTLINE_PILOT_UNREGISTERED_DEPENDENCY');
}

async function cleanup(db, inventory) {
    const { run, entities } = inventory;
    validateInventory(run, entities);
    const cleaned = run.state === 'cleaned';
    requirePilot(['active', 'cleanup_pending', 'cleaned'].includes(run.state)
        && entities.every(row => cleaned ? row.cleanup_state === 'cleaned' : ['active', 'cleanup_pending'].includes(row.cleanup_state)));
    await lockOwnedRows(db, run, entities);
    await guardDependencies(db, entities, cleaned);
    if (cleaned) return { status: 'cleaned', state: 'cleaned', entityCount: entities.length, idempotent: true };
    const bookings = ids(entities, 'pilot_booking');
    const effects = await registry().trustedQaSideEffectInventory(db, inventory, bookings, [], {
        unsupportedNoAttributionReason: 'trusted_qa_suppression_proof'
    });
    requirePilot(!effects.visibilityBlockers.length && effects.total === 0, 'FRONTLINE_PILOT_BOOKING_SIDE_EFFECT');
    const users = ids(entities, 'pilot_account');
    const staff = ids(entities, 'pilot_staff');
    await db.query('UPDATE business_memberships SET is_active=false,is_default=false WHERE user_id=ANY($1::int[])', [users]);
    await db.query('UPDATE organization_memberships SET is_active=false WHERE user_id=ANY($1::int[])', [users]);
    await db.query(`UPDATE users SET is_active=false,session_revoked_at=${SESSION_REVOCATION_CUTOFF_SQL}
        WHERE id=ANY($1::int[])`, [users]);
    for (const id of users) await require('../middleware/auth').revokeAllUserTokens(id, db);
    await db.query("UPDATE tasks SET status='archived',workflow_state='archived',archived_at=NOW(),archive_reason=$2 WHERE id=ANY($1::int[])",
        [ids(entities, 'pilot_task'), ARCHIVE_REASON]);
    await db.query("UPDATE bookings SET status='cancelled',skip_notification=true,updated_at=NOW() WHERE id=ANY($1::text[])", [bookings]);
    await db.query('DELETE FROM staff_schedule WHERE id=ANY($1::int[])', [ids(entities, 'pilot_shift')]);
    await db.query('DELETE FROM lines_by_date WHERE id=ANY($1::int[])', [ids(entities, 'pilot_line')]);
    await db.query('UPDATE employee_profiles SET user_id=NULL,is_active=false WHERE id=ANY($1::int[])',
        [ids(entities, 'pilot_profile')]);
    await db.query("UPDATE staff SET is_active=false,hr_pool_status='reserve' WHERE id=ANY($1::int[])", [staff]);
    await lockOwnedRows(db, { ...run, state: 'cleaned' }, entities);
    await guardDependencies(db, entities, true);
    await db.query("UPDATE trusted_qa_run_entities SET cleanup_state='cleaned',updated_at=NOW() WHERE run_id=$1", [run.id]);
    await db.query("UPDATE trusted_qa_runs SET state='cleaned',cleaned_at=NOW(),cleanup_last_error=NULL,next_cleanup_at=NULL,updated_at=NOW() WHERE id=$1", [run.id]);
    return { status: 'cleaned', state: 'cleaned', entityCount: entities.length };
}

async function findRun(db, raw, approvedHash, lock = false) {
    const { plan, planHash } = describePlan(raw);
    requirePilot(approvedHash === planHash, 'FRONTLINE_PILOT_PLAN_HASH_MISMATCH');
    const found = await db.query(`SELECT id FROM trusted_qa_runs WHERE source=$1 AND run_id=$2 AND business_context=$3
         AND test_customer_marker=$4 ${lock ? 'FOR UPDATE' : ''}`,
    [SOURCE, plan.runId, CONTEXT, `${plan.runId}:frontline:${planHash}`]);
    requirePilot(found.rowCount === 1, 'FRONTLINE_PILOT_RUN_NOT_FOUND');
    return found.rows[0].id;
}

async function status(db, raw, approvedHash) {
    const id = await findRun(db, raw, approvedHash);
    const { run, entities } = await registry().loadTrustedQaCleanupInventory(db, id);
    validateInventory(run, entities);
    return { runId: run.run_id, state: run.state, expiresAt: run.expires_at, entityCount: entities.length };
}

async function finishRun(db, raw, approvedHash) {
    const id = await findRun(db, raw, approvedHash, true);
    return registry().cleanupTrustedQaRun(db, id, { forUpdate: true });
}

module.exports = { SOURCE, TYPES, describePlan, preflight, createRun, status, finishRun, cleanup };
