#!/usr/bin/env node
/**
 * Static migration governance check.
 *
 * This does not connect to PostgreSQL. It protects the repository-level
 * migration contract: numbered files, known legacy gaps/duplicates, and
 * required safety metadata for new migrations.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MIGRATIONS_DIR = path.join(ROOT, 'db', 'migrations');
const GOVERNANCE_START = 162;

const LEGACY_DUPLICATES = new Map([
    [26, ['026_fix_cancel_rule_template.sql', '026_leads_banquet_staff.sql']]
]);

const LEGACY_GAPS = new Set([55, 56, 57, 58, 59, 69, 70, 84, 85]);
// Chat + PWA package 2: 473-474 are schedule wave 2 and streams A/E, 475-477 belong to other branches (e.g. the schedule red branch), stream G keeps 478, stream D uses 479-481, 482-483 belong to other package 2 streams and stream F (Prism sounds) uses 484. Package 3: stream F (scheduled messages) keeps 485-486, stream H (channel notes) uses 487.
// 503-508 belong to the December 2026 branches (HR reminders, location rounds, deductions source, job checklists). A gap here is
// allowed while those branches are not merged yet; a file with this number is fine too.
// 518-521 and 526, 531, 535 and 538 belong to parallel December branches (chat packs, repeat sales); see the coordinator's list.
// 541-563 belong to the parallel packages of 2026-12-30 (money, graduation, assistants, suppliers); the dashboard «Пазл» took 564 and keeps 565.
const PACKAGE2_RESERVED_GAPS = new Set([473, 474, 475, 476, 477, 478, 482, 483, 485, 486, 503, 504, 505, 506, 507, 508, 518, 519, 520, 521, 526, 527, 528, 531, 535, 536, 537, 538,
    ...Array.from({ length: 23 }, (_, index) => 541 + index)]);
const RESERVED_MIGRATIONS = new Map([
    // Parallel work on location rounds, depremium source, job instructions and task outcomes.
    // Check exact filenames even after the branches converge.
    [504, '504_location_rounds.sql'],
    [505, '505_work_zones.sql'],
    [506, '506_repair_tasks.sql'],
    [507, '507_depremium_source.sql'],
    [508, '508_job_instructions.sql'],
    [509, '509_task_outcomes.sql'],
    [510, '510_location_round_reminders.sql'],
    [511, '511_repair_reports.sql'],
    [512, '512_repair_chat_channel.sql'],
    [513, '513_booking_stock_allocation.sql'],
    [514, '514_promotion_rules.sql'],
    [515, '515_booking_birthday.sql'],
    [516, '516_booking_chat_rules.sql'],
    [517, '517_chat_task_outcomes.sql'],
    [522, '522_chat_event_cards.sql'],
    [523, '523_kitchen_ready_marks.sql'],
    [524, '524_chat_member_muted_until.sql'],
    [525, '525_chat_event_card_rules.sql'],
    [529, '529_chat_personal_cards.sql'],
    [530, '530_chat_personal_card_rules.sql'],
    [532, '532_chat_daily_cards.sql'],
    [533, '533_chat_daily_card_rules.sql'],
    [534, '534_team_announcement_request_key.sql'],
    [527, '527_chat_record_cards.sql'],
    [528, '528_chat_cleaning_card_rule.sql'],
    [536, '536_chat_event_finish.sql'],
    [537, '537_chat_event_finish_rules.sql'],
    [539, '539_schedule_day_wishes.sql'],
    [540, '540_schedule_wishes_rule.sql'],
    [564, '564_dashboard_page_versions.sql'],
    // 518 was reserved by the depremium test mode, which will not be released.
    [518, '518_depremium_test_records.sql'],
    [519, '519_customer_child_removals.sql'],
    [520, '520_birthday_calls.sql'],
    [428, '428_telegram_control_completion.sql'],
    [429, '429_freelance_cancellation_block_attendance.sql'],
    [430, '430_task_cancellation_delivery.sql'],
    // Access audit bundle (claude/access-bundle, AC-18); dashboard announcements took 469.
    [468, '468_park_schedule_supervise_right.sql'],
    // Schedule package wave 1: chat A (claude/sched-day-lock) owns 471; the task rule (Г15) took 472.
    [471, '471_schedule_unlock_requests.sql'],
    // Schedule package wave 2: chat D (claude/sched-cell-dialog) owns 473; show-in-schedule (Г29) took 474.
    [473, '473_profession_shift_templates.sql'],
    // claude/sched-show-in-schedule owns 474; the fixed-share shift templates took 475.
    [474, '474_staff_show_in_schedule.sql'],
    // claude/certificate-print-recovery owns 495-497; the audio console fault columns took 498.
    [495, '495_certificate_print_claim_recovery.sql'],
    [496, '496_certificate_printer_station_status.sql'],
    [497, '497_certificate_print_reprint_attempts.sql'],
    // claude/break-limits owns 499; event guest chats (claude/chat-guests) took 500.
    [499, '499_profession_break_limits.sql'],
    [500, '500_event_guest_chat.sql'],
    [501, '501_chat_push_hide_text.sql'],
    // Branch with HR reminders hidden-until owns 503; location rounds own 504-506; depremium source owns 507; job instructions took 508.
    [503, '503_hr_reminders_hidden_until.sql'],
    [504, '504_location_rounds.sql'],
    [505, '505_work_zones.sql'],
    [506, '506_repair_tasks.sql'],
    [507, '507_depremium_source.sql']
]);
// Numbers kept for the parallel packages of 30-31 December 2026 (graduation, fractional money, dashboard, suppliers and others).
for (const number of [541, 542, 543, 544, 545, 546, 547, 548, 549, 550, 551, 557, 562, 563, 564, 565, 567]) PACKAGE2_RESERVED_GAPS.add(number);
const VERBOSE = process.argv.includes('--verbose');

function rel(file) {
    return path.relative(ROOT, file).replace(/\\/g, '/');
}

function parseMigrationFile(file) {
    const match = file.match(/^(\d{3})_([a-z0-9][a-z0-9_]*)\.sql$/);
    if (!match) return null;
    return { file, number: Number(match[1]), slug: match[2] };
}

function classifySql(sql) {
    const normalized = sql.replace(/\s+/g, ' ');
    const hasSchema = /\bCREATE\s+(TABLE|INDEX|UNIQUE\s+INDEX|OR\s+REPLACE\s+FUNCTION|FUNCTION|TRIGGER|VIEW|TYPE)\b/i.test(normalized)
        || /\bALTER\s+TABLE\b/i.test(normalized)
        || /\bDROP\s+(TABLE|INDEX|FUNCTION|TRIGGER|VIEW|TYPE)\b/i.test(normalized);
    const hasInsert = /\bINSERT\s+INTO\b/i.test(normalized);
    const hasUpdate = /\bUPDATE\s+[a-zA-Z_][a-zA-Z0-9_]*\s+SET\b/i.test(normalized);
    const hasDelete = /\bDELETE\s+FROM\b/i.test(normalized) || /\bTRUNCATE\b/i.test(normalized);
    const hasDrop = /\bDROP\s+(TABLE|COLUMN|INDEX|FUNCTION|TRIGGER|VIEW|TYPE)\b/i.test(normalized)
        || /\bALTER\s+TABLE\b[^;]*\bDROP\b/i.test(normalized);
    const hasDateScope = /'20\d{2}-\d{2}-\d{2}'|\b20\d{2}-\d{2}-\d{2}\b|\bCURRENT_DATE\b/i.test(normalized);
    const hasDataSpecificHint = /\b(real data|cleanup|test|fake|paper|dismissed|deactivate|staff_id\s*<=)\b/i.test(normalized);
    const touchesUsers = /\b(INSERT\s+INTO|UPDATE)\s+users\b/i.test(normalized);
    const touchesPassword = /\bpassword_hash\b/i.test(normalized);

    let kind = 'unknown';
    if (hasSchema && (hasInsert || hasUpdate || hasDelete)) kind = 'mixed';
    else if (hasSchema) kind = 'schema';
    else if (hasDelete) kind = 'cleanup';
    else if (hasUpdate) kind = 'data-fix';
    else if (hasInsert) kind = 'seed';

    return {
        kind,
        hasSchema,
        hasData: hasInsert || hasUpdate || hasDelete,
        destructive: hasDelete || hasDrop,
        dateScoped: hasDateScope,
        dataSpecific: hasDateScope || hasDataSpecificHint,
        touchesUsers,
        touchesPassword,
        risky: hasDelete || hasDrop || hasDateScope || hasDataSpecificHint || touchesPassword
    };
}

function metadataValue(sql, key) {
    const match = sql.match(new RegExp(`^\\s*--\\s*${key}:\\s*(.+)$`, 'im'));
    return match ? match[1].trim() : null;
}

function stripSqlComments(sql) {
    return sql
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/^\s*--.*$/gm, ' ');
}

function requireNewMigrationMetadata(parsed, sql, info, failures) {
    if (parsed.number < GOVERNANCE_START) return;

    const kind = metadataValue(sql, 'MIGRATION_KIND');
    const safety = metadataValue(sql, 'SAFETY');
    const rollback = metadataValue(sql, 'ROLLBACK');
    const allowedKinds = new Set(['schema', 'seed', 'data-fix', 'cleanup', 'mixed']);

    if (!kind || !allowedKinds.has(kind)) {
        failures.push(`${parsed.file}: new migrations require "-- MIGRATION_KIND: schema|seed|data-fix|cleanup|mixed"`);
    }
    if (!safety) {
        failures.push(`${parsed.file}: new migrations require "-- SAFETY: ..."`);
    }
    if (!rollback) {
        failures.push(`${parsed.file}: new migrations require "-- ROLLBACK: ..."`);
    }
    if (info.destructive && !metadataValue(sql, 'OPERATOR_APPROVAL')) {
        failures.push(`${parsed.file}: destructive migrations require "-- OPERATOR_APPROVAL: required"`);
    }
    if (info.dataSpecific && !metadataValue(sql, 'DATA_SCOPE')) {
        failures.push(`${parsed.file}: data-specific/date-scoped migrations require "-- DATA_SCOPE: ..."`);
    }
}

if (!fs.existsSync(MIGRATIONS_DIR)) {
    console.error(`Migrations directory missing: ${rel(MIGRATIONS_DIR)}`);
    process.exit(1);
}

const files = fs.readdirSync(MIGRATIONS_DIR)
    .filter(file => file.endsWith('.sql'))
    .sort();
const parsed = [];
const failures = [];
const warnings = [];
const riskCounts = { risky: 0, destructive: 0, dataSpecific: 0, userOrPassword: 0 };
const riskyFiles = [];

for (const file of files) {
    const migration = parseMigrationFile(file);
    if (!migration) {
        failures.push(`${file}: migration filename must match NNN_lowercase_slug.sql`);
        continue;
    }
    parsed.push(migration);

    const fullPath = path.join(MIGRATIONS_DIR, file);
    const sql = fs.readFileSync(fullPath, 'utf8');
    const info = classifySql(stripSqlComments(sql));
    if (info.risky) {
        riskCounts.risky += 1;
        if (info.destructive) riskCounts.destructive += 1;
        if (info.dataSpecific) riskCounts.dataSpecific += 1;
        if (info.touchesUsers || info.touchesPassword) riskCounts.userOrPassword += 1;
        riskyFiles.push(`${file} (${info.kind})`);
    }
    requireNewMigrationMetadata(migration, sql, info, failures);
}

const byNumber = new Map();
for (const migration of parsed) {
    if (!byNumber.has(migration.number)) byNumber.set(migration.number, []);
    byNumber.get(migration.number).push(migration.file);
}

for (const [number, dupFiles] of byNumber.entries()) {
    if (dupFiles.length <= 1) continue;
    const expected = LEGACY_DUPLICATES.get(number);
    const actual = [...dupFiles].sort();
    if (!expected || expected.join('|') !== actual.join('|')) {
        failures.push(`duplicate migration number ${String(number).padStart(3, '0')}: ${actual.join(', ')}`);
    } else {
        warnings.push(`known legacy duplicate number ${String(number).padStart(3, '0')}: ${actual.join(', ')}`);
    }
}

const numbers = [...byNumber.keys()].sort((a, b) => a - b);
const missing = [];
for (let n = numbers[0]; n <= numbers[numbers.length - 1]; n += 1) {
    if (!byNumber.has(n)) missing.push(n);
}
const unexpectedMissing = missing.filter(n => !LEGACY_GAPS.has(n) && !PACKAGE2_RESERVED_GAPS.has(n) && !RESERVED_MIGRATIONS.has(n));
if (unexpectedMissing.length > 0) {
    failures.push(`missing migration numbers must be documented: ${unexpectedMissing.map(n => String(n).padStart(3, '0')).join(', ')}`);
}
const legacyMissing = missing.filter(n => LEGACY_GAPS.has(n));
if (legacyMissing.length > 0) {
    warnings.push(`known legacy gaps: ${legacyMissing.map(n => String(n).padStart(3, '0')).join(', ')}`);
}
for (const [number, reservedFile] of RESERVED_MIGRATIONS) {
    if (missing.includes(number)) {
        warnings.push(`reserved migration pending: ${reservedFile}`);
    } else if (byNumber.has(number) && !byNumber.get(number).includes(reservedFile)) {
        failures.push(`migration number ${number} is reserved for ${reservedFile}`);
    }
}

console.log(`Migration governance check: ${files.length} SQL files, range ${String(numbers[0]).padStart(3, '0')}-${String(numbers[numbers.length - 1]).padStart(3, '0')}.`);
console.log(`New migration metadata rules apply from ${String(GOVERNANCE_START).padStart(3, '0')}_*.sql onward.`);
console.log(`Risky legacy migrations detected: ${riskCounts.risky} total (${riskCounts.destructive} destructive, ${riskCounts.dataSpecific} data/date-scoped, ${riskCounts.userOrPassword} user/password-related).`);

for (const warning of warnings) {
    console.warn(`WARN: ${warning}`);
}

if (VERBOSE && riskyFiles.length > 0) {
    console.log('Risky migration files:');
    for (const file of riskyFiles) console.log(`- ${file}`);
}

if (failures.length > 0) {
    console.error('\nMigration governance check failed:');
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
}

console.log('Migration governance check passed.');
