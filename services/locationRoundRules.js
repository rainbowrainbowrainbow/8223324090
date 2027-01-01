'use strict';

const QRCode = require('qrcode');
const { checklistError, checklistId, checklistText, loadChecklistTask } = require('./taskChecklists');
const { fastScanners, isPublicNetwork, networkOf, presenceReason } = require('./locationRoundPresence');
const { activeUser, inTransaction, loadRound, loadSettings } = require('./locationRounds');
const { businessRecipientSql } = require('./businessUserAccess');
const { normalizeUserId } = require('./taskPolicy');
const { taskPersonLabel } = require('./taskExecution');
const { ZONE_GROUPS, assertZones, loadZones } = require('./workZones');
const { findTester, isTestMode } = require('./locationRoundTestMode');
const { loadParkWorkParticipantIds } = require('./parkWorkModuleAccess');

const SECTIONS = ['manual', 'scan', 'final'];
const MAX_ITEMS = 60;

function audit(client, businessContext, user, action, details = {}) {
    return client.query(
        `INSERT INTO location_round_audit (business_context, user_id, action, details) VALUES ($1, $2, $3, $4)`,
        [businessContext, normalizeUserId(user), action, JSON.stringify(details)]
    );
}

function readTime(value, label) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || ''))) throw checklistError(`${label}: введи час у форматі 09:30.`);
    return value;
}

function readBoolean(value, label) {
    if (typeof value !== 'boolean') throw checklistError(`${label}: увімкни або вимкни.`);
    return value;
}

function readNumber(value, min, max, label) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw checklistError(`${label}: від ${min} до ${max}.`);
    }
    return value;
}

function normalizeRule(body = {}) {
    const rule = {
        title: checklistText(body.title, 120, true),
        enabled: readBoolean(body.enabled, 'Обхід'),
        weekdays: Array.isArray(body.weekdays) ? [...new Set(body.weekdays)].sort() : [],
        createTime: readTime(body.createTime, 'Коли створювати'),
        weekdayDeadline: readTime(body.weekdayDeadline, 'Термін у будні'),
        weekendDeadline: readTime(body.weekendDeadline, 'Термін у вихідні')
    };
    if (!rule.weekdays.length || rule.weekdays.some(day => !Number.isInteger(day) || day < 1 || day > 7)) {
        throw checklistError('Вибери хоча б один день тижня.');
    }
    if (rule.createTime >= rule.weekdayDeadline || rule.createTime >= rule.weekendDeadline) {
        throw checklistError('Термін має бути пізніше за час створення.');
    }
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > MAX_ITEMS) {
        throw checklistError(`Додай від 1 до ${MAX_ITEMS} пунктів.`);
    }
    rule.items = body.items.map(item => {
        if (!SECTIONS.includes(item?.section)) throw checklistError('Вибери, як закривається пункт.');
        const checks = Array.isArray(item.checks) ? item.checks : [];
        if (checks.length > 30) throw checklistError('У пункті може бути до 30 перевірок.');
        return {
            section: item.section,
            title: checklistText(item.title, 200, true),
            checks: checks.map(check => checklistText(check, 300, true)),
            locationId: item.section === 'scan' && item.locationId ? checklistId(item.locationId) : null,
            zoneId: item.zoneId ? checklistId(item.zoneId) : null
        };
    });
    return rule;
}

// Saving replaces the rule items only. A round that already exists keeps its own copy of the checklist.
async function saveRule(db, { ruleId, body, user, businessContext }) {
    const rule = normalizeRule(body);
    return inTransaction(db, async client => {
        await assertZones(client, businessContext, rule.items.map(item => item.zoneId));
        const values = [businessContext, rule.title, rule.enabled, rule.weekdays, rule.createTime,
            rule.weekdayDeadline, rule.weekendDeadline, normalizeUserId(user)];
        const saved = ruleId
            ? await client.query(
                `UPDATE location_round_rules SET title = $2, enabled = $3, weekdays = $4, create_time = $5, weekday_deadline = $6,
                        weekend_deadline = $7, updated_by_user_id = $8, updated_at = NOW()
                 WHERE business_context = $1 AND id = $9 AND archived_at IS NULL RETURNING id`, [...values, checklistId(ruleId)])
            : await client.query(
                `INSERT INTO location_round_rules (business_context, title, enabled, weekdays, create_time, weekday_deadline,
                                                   weekend_deadline, updated_by_user_id)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`, values);
        if (!saved.rowCount) throw checklistError('Правило обходу не знайдено.', 404, 'ROUND_RULE_NOT_FOUND');
        const id = saved.rows[0].id;
        await client.query('DELETE FROM location_round_items WHERE rule_id = $1', [id]);
        for (const [index, item] of rule.items.entries()) {
            let locationId = item.locationId;
            if (item.section === 'scan') {
                const location = locationId
                    ? await client.query(
                        `UPDATE location_round_locations SET name = $3, sort_order = $4
                         WHERE id = $1 AND business_context = $2 AND archived_at IS NULL RETURNING id`,
                        [locationId, businessContext, item.title, index + 1])
                    : await client.query(
                        `INSERT INTO location_round_locations (business_context, name, sort_order) VALUES ($1, $2, $3) RETURNING id`,
                        [businessContext, item.title, index + 1]);
                if (!location.rowCount) throw checklistError('Локацію не знайдено. Онови сторінку.', 404, 'ROUND_LOCATION_NOT_FOUND');
                locationId = location.rows[0].id;
            }
            await client.query(
                `INSERT INTO location_round_items (rule_id, section, title, checks, location_id, sort_order, zone_id)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)`, [id, item.section, item.title, item.checks, locationId, index + 1, item.zoneId]);
        }
        await archiveUnusedLocations(client, businessContext);
        await audit(client, businessContext, user, ruleId ? 'rule_saved' : 'rule_created',
            { ruleId: id, enabled: rule.enabled, items: rule.items.length });
        return id;
    });
}

// A code stays valid while today's round still needs it, even if the location has just left the rule.
async function archiveUnusedLocations(client, businessContext) {
    await client.query(
        `UPDATE location_round_locations location SET archived_at = NOW()
         WHERE location.business_context = $1 AND location.archived_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM location_round_items item WHERE item.location_id = location.id)
           AND NOT EXISTS (
               SELECT 1 FROM location_round_task_items used
               JOIN location_round_tasks round ON round.task_id = used.task_id
               WHERE used.location_id = location.id AND round.round_date >= (NOW() AT TIME ZONE 'Europe/Kyiv')::date)`,
        [businessContext]
    );
}

async function archiveRule(db, { ruleId, user, businessContext }) {
    await inTransaction(db, async client => {
        const { rowCount } = await client.query(
            `UPDATE location_round_rules SET archived_at = NOW(), enabled = FALSE, updated_by_user_id = $3, updated_at = NOW()
             WHERE id = $1 AND business_context = $2 AND archived_at IS NULL`,
            [checklistId(ruleId), businessContext, normalizeUserId(user)]);
        if (!rowCount) throw checklistError('Правило обходу не знайдено.', 404, 'ROUND_RULE_NOT_FOUND');
        await client.query('DELETE FROM location_round_items WHERE rule_id = $1', [checklistId(ruleId)]);
        await archiveUnusedLocations(client, businessContext);
        await audit(client, businessContext, user, 'rule_archived', { ruleId: checklistId(ruleId) });
    });
}

async function listPeople(db, businessContext) {
    const params = [];
    const { condition } = businessRecipientSql(businessContext, params, 'users');
    const { rows } = await db.query(
        `SELECT users.id, users.name, users.username FROM users WHERE users.is_active IS DISTINCT FROM FALSE ${condition}
         ORDER BY COALESCE(users.name, users.username)`, params);
    return rows.map(row => ({ id: row.id, name: taskPersonLabel(row) }));
}

async function personReader(db, businessContext) {
    const people = new Set((await listPeople(db, businessContext)).map(person => person.id));
    return value => {
        if (value === null) return null;
        const id = checklistId(value);
        if (!people.has(id)) throw checklistError('Вибери людину зі списку.');
        return id;
    };
}

async function saveZone(db, { zoneId = null, body = {}, user, businessContext }) {
    assertTeamSetting();
    const read = await personReader(db, businessContext);
    const name = checklistText(body.name, 80, true);
    const owner = read(body.ownerUserId ?? null);
    const deputy = read(body.deputyUserId ?? null);
    const groups = Array.isArray(body.groupKeys) ? [...new Set(body.groupKeys)] : [];
    if (groups.length > 2 || groups.some(key => !ZONE_GROUPS.some(group => group.key === key))) {
        throw checklistError('Вибери одну або дві групи зі списку.');
    }
    if (groups.length && (owner || deputy)) throw checklistError('Вибери або людину, або групу.');
    if (deputy && (!owner || deputy === owner)) throw checklistError('Заступник має бути іншою людиною, ніж відповідальний.');
    await inTransaction(db, async client => {
        const values = [businessContext, name, owner, deputy, groups, normalizeUserId(user)];
        const saved = zoneId
            ? await client.query(
                `UPDATE work_zones SET name = $2, owner_user_id = $3, deputy_user_id = $4, group_keys = $5, updated_by_user_id = $6,
                        updated_at = NOW() WHERE business_context = $1 AND id = $7 AND archived_at IS NULL RETURNING id`,
                [...values, checklistId(zoneId)])
            : await client.query(
                `INSERT INTO work_zones (business_context, name, owner_user_id, deputy_user_id, group_keys, updated_by_user_id, sort_order)
                 VALUES ($1, $2, $3, $4, $5, $6, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM work_zones WHERE business_context = $1))
                 RETURNING id`, values);
        if (!saved.rowCount) throw checklistError('Зону не знайдено. Онови сторінку.', 404, 'WORK_ZONE_NOT_FOUND');
        await audit(client, businessContext, user, 'zone_saved',
            { zoneId: saved.rows[0].id, name, ownerUserId: owner, deputyUserId: deputy, groupKeys: groups });
    });
}

async function archiveZone(db, { zoneId, user, businessContext }) {
    assertTeamSetting();
    await inTransaction(db, async client => {
        const id = checklistId(zoneId);
        const used = await client.query(
            `SELECT 1 FROM location_round_items item JOIN location_round_rules rule ON rule.id = item.rule_id
             WHERE item.zone_id = $1 AND rule.archived_at IS NULL LIMIT 1`, [id]);
        if (used.rowCount) throw checklistError('До цієї зони належать пункти обходу. Спершу вибери для них іншу зону.', 409, 'WORK_ZONE_IN_USE');
        const { rows, rowCount } = await client.query(
            `UPDATE work_zones SET archived_at = NOW(), updated_by_user_id = $3, updated_at = NOW()
             WHERE id = $1 AND business_context = $2 AND archived_at IS NULL RETURNING name`, [id, businessContext, normalizeUserId(user)]);
        if (!rowCount) throw checklistError('Зону не знайдено. Онови сторінку.', 404, 'WORK_ZONE_NOT_FOUND');
        await audit(client, businessContext, user, 'zone_archived', { zoneId: id, name: rows[0].name });
    });
}

const MAX_OBSERVERS = 10;

async function savePeople(db, { body = {}, user, businessContext }) {
    assertTeamSetting();
    const read = await personReader(db, businessContext);
    const reserve = read(body.reserveUserId ?? null);
    const qrOwner = read(body.qrOwnerUserId ?? null);
    // A page opened before this field existed does not send it, and that must not clear the saved choice.
    const keepObservers = body.observerUserIds === undefined;
    if (!keepObservers && (!Array.isArray(body.observerUserIds) || body.observerUserIds.length > MAX_OBSERVERS)) {
        throw checklistError('Вибери спостерігачів зі списку.');
    }
    const observers = keepObservers ? [] : [...new Set(body.observerUserIds.map(id => read(id ?? undefined)))];
    await inTransaction(db, async client => {
        await client.query(
            `UPDATE location_round_settings SET reserve_user_id = $2, qr_owner_user_id = $3, updated_by_user_id = $4,
                    observer_user_ids = CASE WHEN $6 THEN observer_user_ids ELSE $5::int[] END,
                    updated_at = NOW()
             WHERE business_context = $1`, [businessContext, reserve, qrOwner, normalizeUserId(user), observers, keepObservers]);
        await audit(client, businessContext, user, 'people_saved', { reserveUserId: reserve, qrOwnerUserId: qrOwner, ...(keepObservers ? {} : { observerUserIds: observers }) });
    });
}

async function savePresence(db, { body = {}, user, businessContext }) {
    const next = {
        geo: readBoolean(body.geoEnabled, 'Геолокація'),
        wifi: readBoolean(body.wifiEnabled, 'Wi-Fi парку'),
        fast: readBoolean(body.fastEnabled, 'Підозріло швидко'),
        radius: Math.round(readNumber(body.radius, 30, 2000, 'Радіус у метрах')),
        fastSeconds: Math.round(readNumber(body.fastSeconds, 10, 900, 'Секунд на всі локації')),
        lat: body.lat == null ? null : readNumber(body.lat, -90, 90, 'Широта'),
        lng: body.lng == null ? null : readNumber(body.lng, -180, 180, 'Довгота')
    };
    if ((next.lat === null) !== (next.lng === null)) throw checklistError('Точка парку має мати обидві координати.');
    await inTransaction(db, async client => {
        const before = await loadSettings(client, businessContext);
        await client.query(
            `UPDATE location_round_settings SET geo_enabled = $2, wifi_enabled = $3, lat = $4, lng = $5, radius_m = $6,
                    fast_enabled = $7, fast_seconds = $8, updated_by_user_id = $9, updated_at = NOW()
             WHERE business_context = $1`,
            [businessContext, next.geo, next.wifi, next.lat, next.lng, next.radius, next.fast, next.fastSeconds, normalizeUserId(user)]);
        await audit(client, businessContext, user, 'presence_saved', {
            geo: next.geo, wifi: next.wifi, radius: next.radius,
            pointChanged: before.lat !== next.lat || before.lng !== next.lng, fast: next.fast, fastSeconds: next.fastSeconds
        });
    });
}

async function rememberNetwork(db, { ip, user, businessContext }) {
    const network = networkOf(ip);
    if (!isPublicNetwork(network)) {
        throw checklistError('Не вдалося визначити зовнішню адресу мережі. Під’єднайся до Wi-Fi парку й спробуй ще раз.', 409, 'ROUND_NETWORK_UNKNOWN');
    }
    await inTransaction(db, async client => {
        await client.query(
            `UPDATE location_round_settings SET wifi_network = $2, wifi_saved_at = NOW(), wifi_seen_at = NOW(),
                    updated_by_user_id = $3, updated_at = NOW() WHERE business_context = $1`,
            [businessContext, network, normalizeUserId(user)]);
        await audit(client, businessContext, user, 'network_saved');
    });
}

async function rotateCode(db, { locationId, user, businessContext }) {
    await inTransaction(db, async client => {
        const { rowCount } = await client.query(
            `UPDATE location_round_locations SET code = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
                    code_rotated_at = NOW() WHERE id = $1 AND business_context = $2 AND archived_at IS NULL`,
            [checklistId(locationId), businessContext]);
        if (!rowCount) throw checklistError('Локацію не знайдено.', 404, 'ROUND_LOCATION_NOT_FOUND');
        await audit(client, businessContext, user, 'code_rotated', { locationId: checklistId(locationId) });
    });
}

// The code goes after "#": browsers do not send that part, so it never reaches server or proxy logs.
async function qrSheets(db, { businessContext, origin, locationId = null }) {
    const { rows } = await db.query(
        `SELECT id, name, code FROM location_round_locations
         WHERE business_context = $1 AND archived_at IS NULL AND ($2::int IS NULL OR id = $2) ORDER BY sort_order, id`,
        [businessContext, locationId ? checklistId(locationId) : null]);
    if (!rows.length) throw checklistError('Локацію не знайдено.', 404, 'ROUND_LOCATION_NOT_FOUND');
    return Promise.all(rows.map(async row => ({
        id: row.id,
        name: row.name,
        svg: await QRCode.toString(`${origin}/round#${row.code}`, { type: 'svg', errorCorrectionLevel: 'Q', margin: 2 })
    })));
}

async function listChatChannels(db) {
    const { rows } = await db.query(
        `SELECT id, name FROM chat_channels WHERE type = 'general' AND is_archived IS NOT TRUE ORDER BY name, id`);
    return rows;
}

// People are chosen when the team is switched on; until then a saved choice would promise what the test does not do.
function assertTeamSetting() {
    if (isTestMode()) throw checklistError('У тестовому режимі людей не вибирають: усе бачить лише власник.', 409, 'ROUND_TEST_MODE');
}

async function saveRepairChannel(db, { body = {}, user, businessContext }) {
    assertTeamSetting();
    const channelId = body.channelId == null ? null : checklistId(body.channelId);
    if (channelId && !(await listChatChannels(db)).some(channel => channel.id === channelId)) throw checklistError('Вибери чат зі списку.');
    await inTransaction(db, client => storeRepairChannel(client, { channelId, user, businessContext, action: 'repair_channel_saved' }));
}

async function storeRepairChannel(client, { channelId, user, businessContext, action }) {
    await client.query(
        `UPDATE location_round_settings SET repair_channel_id = $2, updated_by_user_id = $3, updated_at = NOW() WHERE business_context = $1`,
        [businessContext, channelId, normalizeUserId(user)]);
    await audit(client, businessContext, user, action, { repairChannelId: channelId });
}

// is_default makes everyone who is hired later join the channel by themselves.
async function createRepairChannel(db, { user, businessContext }) {
    assertTeamSetting();
    if (businessContext !== 'event_genix') throw checklistError('Чат є лише в просторі парку.');
    await inTransaction(db, async client => {
        const { rows: [channel] } = await client.query(
            `INSERT INTO chat_channels (slug, name, description, is_default, type, created_by)
             VALUES ('repairs', 'Щось зламалося', 'Напиши, що зламалося і де. З повідомлення можна створити ремонт.', true, 'general', $1)
             ON CONFLICT (slug) DO NOTHING RETURNING id`, [normalizeUserId(user)]);
        if (!channel) throw checklistError('Такий канал уже є. Вибери його у списку.', 409, 'REPAIR_CHANNEL_EXISTS');
        const people = [...await loadParkWorkParticipantIds(client, 'chat')];
        await client.query(
            'INSERT INTO chat_channel_members (channel_id, user_id) SELECT $1, unnest($2::int[]) ON CONFLICT DO NOTHING', [channel.id, people]);
        await storeRepairChannel(client, { channelId: channel.id, user, businessContext, action: 'repair_channel_created' });
    });
}

async function saveReminders(db, { body = {}, user, businessContext }) {
    const read = await personReader(db, businessContext);
    // The test saves only the minutes; people and the chat stay as they are.
    const saved = isTestMode() ? await loadSettings(db, businessContext) : null;
    const senior = saved ? saved.senior_user_id : read(body.seniorUserId ?? null);
    const director = saved ? saved.director_user_id : read(body.directorUserId ?? null);
    const copy = saved ? saved.copy_user_id : read(body.copyUserId ?? null);
    const seniorMinutes = Math.round(readNumber(body.seniorAfterMinutes, 5, 240, 'Перша сходинка, хвилин'));
    const directorMinutes = Math.round(readNumber(body.directorAfterMinutes, 5, 240, 'Друга сходинка, хвилин'));
    if (directorMinutes <= seniorMinutes) throw checklistError('Друга сходинка має бути пізніше за першу.');
    const channelId = saved ? saved.chat_channel_id : body.chatChannelId == null ? null : checklistId(body.chatChannelId);
    if (!saved && channelId && !(await listChatChannels(db)).some(channel => channel.id === channelId)) {
        throw checklistError('Вибери чат зі списку.');
    }
    await inTransaction(db, async client => {
        await client.query(
            `UPDATE location_round_settings SET senior_user_id = $2, senior_after_minutes = $3, director_user_id = $4,
                    director_after_minutes = $5, copy_user_id = $6, chat_channel_id = $7, updated_by_user_id = $8, updated_at = NOW()
             WHERE business_context = $1`,
            [businessContext, senior, seniorMinutes, director, directorMinutes, copy, channelId, normalizeUserId(user)]);
        await audit(client, businessContext, user, 'reminders_saved', {
            seniorUserId: senior, seniorAfterMinutes: seniorMinutes, directorUserId: director, directorAfterMinutes: directorMinutes,
            copyUserId: copy, chatChannelId: channelId
        });
    });
}

async function settingsView(db, { businessContext, ip }) {
    const settings = await loadSettings(db, businessContext);
    const rules = (await db.query(
        `SELECT * FROM location_round_rules WHERE business_context = $1 AND archived_at IS NULL ORDER BY id`, [businessContext])).rows;
    const items = (await db.query(
        `SELECT item.*, location.name AS location_name, location.code_rotated_at FROM location_round_items item
         JOIN location_round_rules rule ON rule.id = item.rule_id AND rule.business_context = $1
         LEFT JOIN location_round_locations location ON location.id = item.location_id ORDER BY item.sort_order, item.id`,
        [businessContext])).rows;
    const history = (await db.query(
        `SELECT audit.action, audit.details, audit.created_at, users.name, users.username, audit.user_id FROM location_round_audit audit
         LEFT JOIN users ON users.id = audit.user_id WHERE audit.business_context = $1 ORDER BY audit.id DESC LIMIT 20`,
        [businessContext])).rows;
    const fallbackOwner = await activeUser(db, rules.map(rule => rule.updated_by_user_id));
    const current = networkOf(ip);
    const tester = isTestMode() ? await findTester(db, businessContext) : null;
    return {
        testMode: isTestMode(),
        testChat: tester?.chat_name || null,
        rules: rules.map(rule => ({
            id: rule.id,
            title: rule.title,
            enabled: rule.enabled,
            weekdays: rule.weekdays.map(Number),
            createTime: String(rule.create_time).slice(0, 5),
            weekdayDeadline: String(rule.weekday_deadline).slice(0, 5),
            weekendDeadline: String(rule.weekend_deadline).slice(0, 5),
            items: items.filter(item => item.rule_id === rule.id).map(item => ({
                section: item.section, title: item.location_name || item.title, checks: item.checks,
                locationId: item.location_id, codeRotatedAt: item.code_rotated_at, zoneId: item.zone_id
            }))
        })),
        people: {
            reserveUserId: settings.reserve_user_id,
            qrOwnerUserId: settings.qr_owner_user_id,
            observerUserIds: settings.observer_user_ids,
            fallbackName: fallbackOwner ? taskPersonLabel(fallbackOwner) : null,
            options: await listPeople(db, businessContext)
        },
        zones: (await loadZones(db, businessContext)).map(zone => ({
            id: zone.id, name: zone.name, ownerUserId: zone.owner_user_id, deputyUserId: zone.deputy_user_id, groupKeys: zone.group_keys
        })),
        zoneGroups: ZONE_GROUPS,
        presence: {
            geoEnabled: settings.geo_enabled, wifiEnabled: settings.wifi_enabled, lat: settings.lat, lng: settings.lng,
            radius: settings.radius_m, fastEnabled: settings.fast_enabled, fastSeconds: settings.fast_seconds,
            wifiSaved: Boolean(settings.wifi_network), wifiSavedAt: settings.wifi_saved_at, wifiSeenAt: settings.wifi_seen_at,
            currentNetwork: isPublicNetwork(current) ? current : null,
            currentIsSaved: Boolean(current) && current === settings.wifi_network
        },
        reminders: {
            seniorUserId: settings.senior_user_id, seniorAfterMinutes: settings.senior_after_minutes,
            directorUserId: settings.director_user_id, directorAfterMinutes: settings.director_after_minutes,
            copyUserId: settings.copy_user_id, chatChannelId: settings.chat_channel_id, channels: await listChatChannels(db)
        },
        repairChannelId: settings.repair_channel_id,
        history: history.map(row => ({
            action: row.action, details: row.details, at: row.created_at,
            by: row.user_id ? taskPersonLabel({ id: row.user_id, name: row.name, username: row.username }) : null
        }))
    };
}

// Director-only: place marks, map points and the "too fast" signal.
async function roundMarks(db, { taskId, user, scope }) {
    const task = await loadChecklistTask(db, taskId, user, scope);
    const round = await loadRound(db, task.id);
    const settings = await loadSettings(db, round.business_context);
    const { rows } = await db.query(
        `SELECT scan.*, users.name, users.username, COALESCE(location.name, subtask.title) AS place
         FROM location_round_scans scan
         LEFT JOIN users ON users.id = scan.user_id
         LEFT JOIN location_round_locations location ON location.id = scan.location_id
         LEFT JOIN task_subtasks subtask ON subtask.id = scan.subtask_id
         WHERE scan.task_id = $1 ORDER BY scan.created_at, scan.id`, [task.id]);
    const scans = rows.map(row => ({
        ...row, user_name: row.user_id ? taskPersonLabel({ id: row.user_id, name: row.name, username: row.username }) : null
    }));
    return {
        fast: fastScanners(scans, settings),
        scans: scans.map(scan => ({
            id: Number(scan.id), itemId: scan.subtask_id, place: scan.place, by: scan.user_name, at: scan.created_at, method: scan.method,
            mark: scan.mark, reason: presenceReason(scan),
            point: scan.point_lat === null ? null : { lat: scan.point_lat, lng: scan.point_lng, accuracy: scan.point_accuracy_m }
        }))
    };
}

module.exports = {
    archiveRule, archiveZone, audit, createRepairChannel, normalizeRule, qrSheets, rememberNetwork, rotateCode, roundMarks, savePeople, savePresence,
    saveReminders, saveRepairChannel, saveRule, saveZone, settingsView
};
