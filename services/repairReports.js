'use strict';

const { companyDay, loadCompanyWorkingHours } = require('./companyWorkingHours');
const { CLOSED_STATUSES, inTransaction, kyivNow } = require('./locationRounds');
const { audit } = require('./locationRoundRules');
const { listAdministratorsOnShift } = require('./locationRoundShift');
const { businessRecipientSql } = require('./businessUserAccess');
const { findTester, isTestMode, notRoundTestSql } = require('./locationRoundTestMode');
const { listRepairs } = require('./repairs');
const { checklistError, checklistId } = require('./taskChecklists');
const { CHANNEL_MODES, defaultDeliverers } = require('./taskKpiReminder');
const { normalizeUserId } = require('./taskPolicy');
const { pushTaskBusinessScopeCondition } = require('./taskBusinessScope');
const { kyivWallTimeToUtc } = require('./taskScheduling');
const { taskIsRepairSql } = require('./taskTaxonomy');

const DEFAULTS = Object.freeze({ daily: 30, weekly: 750 });
const LIMITS = Object.freeze({ daily: [0, 600], weekly: [0, 1439] });
const MAX_RECIPIENTS = 20;
// Telegram accepts 4096 characters in one message.
const MAX_LINES = 12;
const MAX_TITLE = 80;
const MINUTE = 60000;
const WEEK = 7 * 24 * 60 * MINUTE;

async function reportSettings(db, businessContext) {
    const { rows } = await db.query('SELECT * FROM repair_report_settings WHERE business_context = $1', [businessContext]);
    return Object.fromEntries(Object.keys(DEFAULTS).map(kind => {
        const row = rows.find(item => item.kind === kind);
        return [kind, {
            enabled: row?.enabled === true, sendMinutes: row?.send_minutes ?? DEFAULTS[kind],
            recipientIds: row?.recipient_user_ids || [], toShift: row?.to_shift === true, channelMode: row?.channel_mode || 'crm'
        }];
    }));
}

async function activeRecipients(db, businessContext, ids) {
    const params = [ids];
    const { condition } = businessRecipientSql(businessContext, params, 'users');
    return (await db.query(
        `SELECT users.id, users.telegram_chat_id FROM users
         WHERE users.id = ANY($1::int[]) AND users.is_active IS DISTINCT FROM FALSE ${condition} ORDER BY users.id`, params)).rows;
}

async function saveReport(db, { kind, body: input = {}, user, businessContext }) {
    if (!Object.hasOwn(DEFAULTS, kind)) throw checklistError('Такого звіту немає.', 404);
    // The test has one address, the closed chat, so only the switch and the time are saved.
    const test = isTestMode();
    const body = test ? { ...input, ...(await reportSettings(db, businessContext))[kind], enabled: input.enabled, sendMinutes: input.sendMinutes } : input;
    const [min, max] = LIMITS[kind];
    const sendMinutes = Number(body.sendMinutes);
    if (!Number.isInteger(sendMinutes) || sendMinutes < min || sendMinutes > max) throw checklistError('Перевір час надсилання.');
    if (!Object.hasOwn(CHANNEL_MODES, body.channelMode)) throw checklistError('Вибери, куди надсилати.');
    if (!Array.isArray(body.recipientIds) || body.recipientIds.length > MAX_RECIPIENTS) throw checklistError('Вибери отримувачів зі списку.');
    const recipientIds = [...new Set(body.recipientIds.map(id => checklistId(id)))];
    const enabled = body.enabled === true;
    const toShift = body.toShift === true;
    if (!test && (await activeRecipients(db, businessContext, recipientIds)).length !== recipientIds.length) {
        throw checklistError('Вибери отримувачів зі списку.');
    }
    if (!test && enabled && !toShift && !recipientIds.length) throw checklistError('Щоб увімкнути, познач адміністраторів на зміні або вибери отримувача.');
    await inTransaction(db, async client => {
        await client.query(
            `INSERT INTO repair_report_settings
                (business_context, kind, enabled, send_minutes, recipient_user_ids, channel_mode, updated_by_user_id, to_shift)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (business_context, kind) DO UPDATE SET enabled = EXCLUDED.enabled, send_minutes = EXCLUDED.send_minutes,
                recipient_user_ids = EXCLUDED.recipient_user_ids, channel_mode = EXCLUDED.channel_mode, to_shift = EXCLUDED.to_shift,
                updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = NOW()`,
            [businessContext, kind, enabled, sendMinutes, recipientIds, body.channelMode, normalizeUserId(user), toShift]);
        await audit(client, businessContext, user, `${kind}_report_saved`, { enabled, sendMinutes, recipientIds, toShift, channelMode: body.channelMode });
    });
}

function repairsUrl() {
    const base = process.env.PUBLIC_BASE_URL || process.env.CRM_PUBLIC_URL || process.env.APP_URL
        || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '');
    return URL.canParse(base) ? new URL('/tasks?category=repair', base).href : null;
}

function days(count) {
    if (count === 0) return 'сьогодні';
    const [tens, units] = [count % 100, count % 10];
    const many = tens >= 11 && tens <= 14;
    return `${count} ${units === 1 && !many ? 'день' : units >= 2 && units <= 4 && !many ? 'дні' : 'днів'}`;
}

const short = title => (title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title);
const openLine = item => `• ${short(item.title)} — ${item.owner || 'без відповідального'}, ${days(item.days)}`;

function section(title, items, line, total = items.length) {
    if (!total) return [];
    const shown = items.slice(0, MAX_LINES);
    return ['', `${title}: ${total}`, ...shown.map(line), ...(total > shown.length ? [`…і ще ${total - shown.length}`] : [])];
}

const openSections = ({ open, summary }) => [
    ...section('Прострочені', open.filter(item => item.overdue), openLine, summary.overdue),
    ...section('Ще не полагоджено', open.filter(item => !item.overdue), openLine, summary.open - summary.overdue)
];

function footer() {
    const url = repairsUrl();
    return ['', url ? `Увесь перелік: ${url}` : 'Увесь перелік: Центр задач, тип «Ремонт».'];
}

function dailyText({ repairs, roundOpen }) {
    return ['Ремонт: що чекає сьогодні', ...(roundOpen ? ['Ранковий обхід ще не завершено, тому перелік може бути неповним.'] : []),
        ...openSections(repairs), ...footer()].join('\n');
}

function weeklyText({ repairs, fixed }) {
    const { open, held } = repairs.summary;
    return ['Ремонт: звіт за тиждень',
        ...(fixed.length ? section('Полагоджено', fixed, item => `• ${short(item.title)} — ${item.owner || 'виконавця не вказано'}`)
            : ['', 'Полагоджено: нічого']),
        ...(open ? openSections(repairs) : ['', 'Відкритих ремонтів немає.']),
        ...(held ? ['', `Відкладено або скасовано: ${held}`] : []), ...footer()].join('\n');
}

// Private tasks never reach a report, except the tester's own ones, and those only while the report goes to the tester alone.
const teamScope = businessContext => params => `AND (COALESCE(t.visibility, 'team') = 'team'${
    isTestMode() ? ` OR NOT (${notRoundTestSql('t')})` : ''}) AND ${
    pushTaskBusinessScopeCondition(params, businessContext, 't')}`;

async function fixedRepairs(db, businessContext, from, to) {
    const params = [from, to];
    return (await db.query(
        `SELECT t.title, COALESCE(owner.name, owner.username) AS owner FROM tasks t LEFT JOIN users owner ON owner.id = t.owner_user_id
         WHERE ${taskIsRepairSql('t')} AND t.status = 'done'
           AND t.completed_at AT TIME ZONE 'UTC' > $1 AND t.completed_at AT TIME ZONE 'UTC' <= $2 ${teamScope(businessContext)(params)}
         ORDER BY t.completed_at DESC, t.id DESC`, params)).rows;
}

async function hasOpenRound(db, businessContext, date) {
    return (await db.query(
        `SELECT 1 FROM location_round_tasks round JOIN location_round_rules rule ON rule.id = round.rule_id
         JOIN tasks task ON task.id = round.task_id JOIN task_subtasks subtask ON subtask.task_id = task.id
         WHERE round.round_date = $1 AND rule.business_context = $2 AND task.status <> ALL($3::text[])
           AND subtask.inspection_status = 'pending' LIMIT 1`, [date, businessContext, CLOSED_STATUSES])).rowCount > 0;
}

/** One tick: the daily list of open repairs and the Monday report, once to each chosen person and administrator on shift. */
async function runRepairReports(db, { now = new Date(), deliverers = {}, log = null } = {}) {
    const stats = { sent: 0, failed: 0, empty: 0 };
    const { rows: reports } = await db.query('SELECT * FROM repair_report_settings WHERE enabled ORDER BY business_context, kind');
    if (!reports.length) return stats;
    const { date } = kyivNow(now);
    const day = companyDay(await loadCompanyWorkingHours(db), date);
    if (now >= day.closesAt) return stats;
    const isMonday = new Date(`${date}T00:00:00Z`).getUTCDay() === 1;
    const deliver = { ...defaultDeliverers(), ...deliverers };
    const test = isTestMode();

    for (const report of reports) {
        const { business_context: businessContext, kind } = report;
        if (kind === 'weekly' && !isMonday) continue;
        const dueAt = kind === 'weekly' ? kyivWallTimeToUtc(date, report.send_minutes)
            : new Date(day.opensAt.getTime() + report.send_minutes * MINUTE);
        // Settings saved after today's time work from the next report, so enabling never sends at once.
        if (now < dueAt || report.updated_at > dueAt) continue;

        const claimed = [];
        const tester = test ? await findTester(db, businessContext) : null;
        const onShift = !test && report.to_shift ? (await listAdministratorsOnShift(db, businessContext, date)).users.map(person => person.id) : [];
        const people = !test ? await activeRecipients(db, businessContext, [...report.recipient_user_ids, ...onShift]) : tester?.chat_slug ? [tester] : [];
        for (const person of people) {
            // Without a linked Telegram the report still arrives, in the CRM.
            for (const channel of !test && person.telegram_chat_id ? CHANNEL_MODES[report.channel_mode] : ['crm']) {
                const { rowCount } = await db.query(
                    `INSERT INTO repair_report_deliveries (business_context, kind, report_date, user_id, channel)
                     VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`, [businessContext, kind, date, person.id, channel]);
                if (rowCount) claimed.push({ person, channel });
            }
        }
        if (!claimed.length) continue;
        const finish = (claim, status) => db.query(
            `UPDATE repair_report_deliveries SET status = $6
             WHERE business_context = $1 AND kind = $2 AND report_date = $3 AND user_id = $4 AND channel = $5`,
            [businessContext, kind, date, claim.person.id, claim.channel, status]);
        const repairs = await listRepairs(db, teamScope(businessContext));
        if (kind === 'daily' && !repairs.summary.open) {
            for (const claim of claimed) await finish(claim, 'empty');
            stats.empty += claimed.length;
            continue;
        }
        const text = kind === 'daily'
            ? dailyText({ repairs, roundOpen: await hasOpenRound(db, businessContext, date) })
            : weeklyText({ repairs, fixed: await fixedRepairs(db, businessContext, new Date(dueAt.getTime() - WEEK), dueAt) });
        for (const claim of claimed) {
            const { person, channel } = claim;
            try {
                const metadata = { repairReport: { kind, date } };
                if (test) await deliver.general({ slug: person.chat_slug, text, metadata });
                else if (channel === 'telegram') await deliver.telegram({ chatId: person.telegram_chat_id, text, company: businessContext });
                else await deliver.crm({ userId: person.id, text, metadata });
                await finish(claim, 'sent');
                stats.sent += 1;
            } catch (error) {
                // The claim stays, so a failed report is not repeated.
                stats.failed += 1;
                if (log) log.warn('Repair report delivery failed', { kind, channel, error: error.message });
                await finish(claim, 'failed');
            }
        }
    }
    return stats;
}

module.exports = { dailyText, reportSettings, runRepairReports, saveReport, weeklyText };
