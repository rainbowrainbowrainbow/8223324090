#!/usr/bin/env node
'use strict';

// Generates docs/access-baseline/{matrix.json,MATRIX.md,effective.json}.
// Record scopes come from the real narrowing resolvers (AC-36), not from the registry alone.
//   node scripts/baseline-access-matrix.js               regenerate matrix + effective snapshot
//   node scripts/baseline-access-matrix.js --allowlist   also trim docs/access-baseline/effective-allowlist.json
//                                                        (removes gaps that now pass; never adds)
//   node scripts/baseline-access-matrix.js --allowlist-init  seed the allowlist from today's gaps (one-off)
//   node scripts/baseline-access-matrix.js --check       write nothing; exit 1 on new declared != effective gaps

const fs = require('node:fs');
const path = require('node:path');
const { ROLE_HIERARCHY, PAGE_PERMISSIONS, ACTION_PERMISSIONS } = require('../config/permissionRegistry');
const { resolveCapability } = require('../services/accountAccessPolicy');
const { comparePreset } = require('../services/baselineAccessAudit');
const baseline = require('../docs/access-baseline/production-083120.json');
const matrixLib = require('./lib/effective-access-matrix');

const oldAllTasks = new Set(['creator', 'director', 'vice_director', 'senior_manager', 'accountant', 'it_specialist']);
const oldTeamTasks = new Set(['manager', 'art_director', 'marketer', 'hr', 'head_chef', 'head_pastry']);

function cell(cells, surface, role, profiles = 'none', mode = 'membership') {
    const value = cells[`${surface}|${role}|${profiles}|${mode}`];
    if (!value) return { declared: null, effective: null };
    const [declared, effective] = value.split('=>');
    return { declared, effective };
}

function effectiveByProfile(cells, surface, role) {
    const out = {};
    for (const profiles of matrixLib.PROFILE_SETS) {
        const label = profiles.length ? profiles.join('+') : 'none';
        for (const mode of matrixLib.MODES) {
            const value = cell(cells, surface, role, label, mode);
            if (value.effective !== null) out[`${label}|${mode}`] = value.effective;
        }
    }
    return out;
}

function buildRoleRows(effective) {
    const { cells } = effective;
    return ROLE_HIERARCHY.map(role => {
        const schedule = cell(cells, 'schedule.plan', role);
        const tasks = cell(cells, 'tasks.visibility', role);
        return { role,
            recordScopes: {
                business: 'active_membership',
                tasks: { before: oldAllTasks.has(role) ? 'all' : oldTeamTasks.has(role) ? 'department_label' : 'own',
                    declared: tasks.declared, after: tasks.effective },
                booking: { before: (baseline.actions.view_all || []).includes(role) ? 'business' : 'assignment_or_legacy_match',
                    after: resolveCapability({ role }, 'view_all').allowed ? 'business'
                        : resolveCapability({ role }, 'timeline.game_zones.view').allowed ? 'classified_game_zones_or_assignment' : 'assignment_or_legacy_match' },
                scheduleWrite: { before: (baseline.actions['hr.schedule.manage'] || []).includes(role) ? 'business' : 'none',
                    declared: schedule.declared, after: schedule.effective,
                    effectiveByProfile: effectiveByProfile(cells, 'schedule.plan', role) },
                scheduleExport: cell(cells, 'schedule.export', role)
            },
            pages: PAGE_PERMISSIONS.filter(entry => !entry.deprecated).map(entry => ({ page: entry.key,
                before: (baseline.pages[entry.key] || []).includes(role), after: resolveCapability({ role }, entry.key).allowed })),
            actions: ACTION_PERMISSIONS.filter(entry => !entry.deprecated).map(entry => ({ action: entry.key,
                before: (baseline.actions[entry.key] || []).includes(role), after: resolveCapability({ role }, entry.key).allowed })),
            changes: comparePreset({ role })
        };
    });
}

function markdownFor(matrix, effective) {
    const yes = value => value ? 'yes' : 'no';
    const gapCount = Object.keys(effective.gaps).length;
    const rows = matrix.map(row => {
        const action = key => row.actions.find(entry => entry.action === key)?.after;
        const scheduleNarrowed = Object.entries(row.recordScopes.scheduleWrite.effectiveByProfile)
            .filter(([, value]) => value !== row.recordScopes.scheduleWrite.declared && value.split(':')[0] !== row.recordScopes.scheduleWrite.declared)
            .map(([key, value]) => `${key.replace('|membership', '').replace('|compatibility', ' [compat]')}: ${value}`);
        return `| ${row.role} | ${row.pages.filter(entry => entry.after).map(entry => entry.page).join(', ')} | ${yes(action('bookings.details.view'))} / ${yes(action('bookings.contacts.view'))} / ${yes(action('view_revenue'))} | ${yes(action('create_booking'))} / ${yes(action('edit_booking'))} / ${yes(action('delete_booking'))} / ${yes(action('export_data'))} | Tasks: ${row.recordScopes.tasks.before} → ${row.recordScopes.tasks.after} (declared ${row.recordScopes.tasks.declared}); booking: ${row.recordScopes.booking.before} → ${row.recordScopes.booking.after}; schedule write: ${row.recordScopes.scheduleWrite.before} → ${row.recordScopes.scheduleWrite.after} (declared ${row.recordScopes.scheduleWrite.declared})${scheduleNarrowed.length ? `; narrowed by profile: ${scheduleNarrowed.slice(0, 6).join(', ')}${scheduleNarrowed.length > 6 ? ' …' : ''}` : ''} | ${row.changes.map(change => `${change.after ? '+' : '-'}${change.capability}`).join(', ')} |`;
    });
    return `# Baseline access preset matrix (generated)

Baseline: production 0.83.120, ${baseline.sha}. Generated by \`npm run access:snapshot\` from the current registry
**and the real narrowing resolvers** (schedule scope, task policy, route guard chains). Do not edit by hand.

The executable comparison lives in \`tests/access-effective-matrix.test.js\` and the committed snapshot
\`docs/access-baseline/effective.json\`. Known declared ≠ effective gaps (${gapCount} cells today) are listed with
their audit id in \`docs/access-baseline/effective-allowlist.json\`; a new gap fails CI.

"Record scope" columns show the membership-mode result for an account without a Park staff profile.
Narrowing by profile lists the profile combinations whose effective schedule scope differs from the registry.
Explicit denials override both primary/additional role presets and personal grants.
Membership-required businesses fail closed without an active membership.

| Role | Page presets | Working details / contacts / revenue | Create / edit / cancel / export | Record scope before → effective | Registry preset changes |
| --- | --- | --- | --- | --- | --- |
${rows.join('\n')}

The JSON companion contains every current and candidate page/action decision, including unchanged entries.
Cancellation uses the existing delete_booking capability; deprecated cancel_booking grants nothing.
Field access does not grant record access. Personal exceptions are retained, never migrated automatically.
`;
}

function trimAllowlist(previous, fresh) {
    const gaps = {};
    for (const [key, entry] of Object.entries(previous.gaps || {})) if (fresh.gaps[key]) gaps[key] = { ...fresh.gaps[key], ac: entry.ac };
    const roleGates = {};
    for (const [site, entry] of Object.entries(previous.roleGates || {})) {
        const current = fresh.roleGates[site];
        if (!current) continue;
        const expanded = entry.expanded.filter(role => current.expanded.includes(role));
        const narrowed = entry.narrowed.filter(role => current.narrowed.includes(role));
        if (expanded.length || narrowed.length) roleGates[site] = { ac: entry.ac, expanded, narrowed };
    }
    return { ...fresh, gaps, roleGates };
}

async function main(argv = process.argv.slice(2)) {
    const effective = await matrixLib.computeMatrix();
    if (argv.includes('--check')) {
        const result = matrixLib.compareWithAllowlist(effective, matrixLib.readJson(matrixLib.ALLOWLIST_FILE, {}));
        result.warnings.forEach(message => console.warn(`warn: ${message}`));
        result.failures.forEach(message => console.error(`FAIL: ${message}`));
        if (result.failures.length) process.exitCode = 1;
        return;
    }
    const matrix = buildRoleRows(effective);
    const root = path.resolve(__dirname, '../docs/access-baseline');
    fs.writeFileSync(path.join(root, 'matrix.json'), JSON.stringify({ baselineSha: baseline.sha, roles: matrix }, null, 2) + '\n');
    fs.writeFileSync(path.join(root, 'MATRIX.md'), markdownFor(matrix, effective));
    fs.writeFileSync(matrixLib.SNAPSHOT_FILE, matrixLib.formatJson(matrixLib.snapshotFrom(effective)));
    const previous = matrixLib.readJson(matrixLib.ALLOWLIST_FILE, null);
    if (argv.includes('--allowlist-init') || (argv.includes('--allowlist') && !previous)) {
        fs.writeFileSync(matrixLib.ALLOWLIST_FILE, matrixLib.formatJson(matrixLib.allowlistFrom(effective, previous)));
    } else if (argv.includes('--allowlist')) {
        const trimmed = trimAllowlist(previous, matrixLib.allowlistFrom(effective, previous));
        fs.writeFileSync(matrixLib.ALLOWLIST_FILE, matrixLib.formatJson(trimmed));
    }
    console.log(`effective access: ${Object.keys(effective.cells).length} cells, ${Object.keys(effective.gaps).length} declared != effective, `
        + `${Object.keys(effective.roleGates).length} role-gate sites`);
}

if (require.main === module) {
    main().then(() => process.exit(process.exitCode || 0), error => { console.error(error); process.exit(1); });
}

module.exports = { main, buildRoleRows, trimAllowlist };
