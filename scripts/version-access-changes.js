#!/usr/bin/env node
'use strict';

// Release-notes helper (AC-37): the «Зміни доступу» section from the effective-access
// snapshot diff between the released base and this tree.
//
//   node scripts/version-access-changes.js [--base <git-ref>] [--json <release-notes.json>] [--markdown <file>]
//
// --base      git ref whose docs/access-baseline/effective.json is the "before" (default:
//             origin/codex/eventgenix-production, falling back to HEAD)
// --json      add or replace the «Зміни доступу» entry in a release-notes JSON array
// --markdown  also write the markdown section to this file
// The "after" side is recomputed from the real resolvers, so an outdated committed snapshot
// cannot hide a change; a warning tells you to run npm run access:snapshot.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const matrixLib = require('./lib/effective-access-matrix');

const SNAPSHOT_PATH = 'docs/access-baseline/effective.json';
const ENTRY_TITLE = 'Зміни доступу';

function argValue(argv, name) {
    const index = argv.indexOf(name);
    return index === -1 ? null : argv[index + 1] || null;
}

function snapshotAt(ref, { cwd = matrixLib.ROOT } = {}) {
    if (!/^[\w./@^~-]+$/.test(ref)) throw new Error(`Unsafe git ref: ${ref}`);
    const result = spawnSync('git', ['show', `${ref}:${SNAPSHOT_PATH}`], { cwd, encoding: 'utf8', windowsHide: true, timeout: 15000 });
    if (result.status !== 0) return null;
    try { return JSON.parse(result.stdout); } catch { return null; }
}

function refExists(ref, { cwd = matrixLib.ROOT } = {}) {
    return spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd, windowsHide: true, timeout: 15000 }).status === 0;
}

function upsertReleaseNote(file, text) {
    const entries = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
    if (!Array.isArray(entries)) throw new Error(`${file} must contain a JSON array of { title, text }`);
    const next = entries.filter(entry => entry?.title !== ENTRY_TITLE);
    next.push({ title: ENTRY_TITLE, text });
    fs.writeFileSync(file, JSON.stringify(next));
    return next;
}

async function buildAccessChanges({ base } = {}) {
    const ref = base || (refExists('origin/codex/eventgenix-production') ? 'origin/codex/eventgenix-production' : 'HEAD');
    const before = snapshotAt(ref);
    const current = matrixLib.snapshotFrom(await matrixLib.computeMatrix());
    const committed = matrixLib.readJson(matrixLib.SNAPSHOT_FILE, null);
    const stale = committed ? matrixLib.diffSnapshots(committed, current) : null;
    const warnings = [];
    if (!committed) warnings.push(`${SNAPSHOT_PATH} is missing: run npm run access:snapshot`);
    else if (stale.gained.length || stale.lost.length || stale.changed.length) {
        warnings.push(`${SNAPSHOT_PATH} is stale: run npm run access:snapshot and commit it with the decision behind the change`);
    }
    if (!before) {
        return { ref, warnings, diff: null,
            markdown: `## ${ENTRY_TITLE}\n\nБазового знімка в ${ref} ще немає: це перший реліз зі знімком фактичного доступу, порівняння почнеться з наступного релізу.\n`,
            text: 'Додано знімок фактичного доступу; порівняння почнеться з наступного релізу.' };
    }
    const diff = matrixLib.diffSnapshots(before, current);
    return { ref, warnings, diff, markdown: matrixLib.accessChangesMarkdown(diff), text: matrixLib.accessChangesText(diff) };
}

async function main(argv = process.argv.slice(2)) {
    const result = await buildAccessChanges({ base: argValue(argv, '--base') });
    for (const warning of result.warnings) console.error(`warn: ${warning}`);
    process.stdout.write(`${result.markdown}\n_База порівняння: ${result.ref}_\n`);
    const markdownFile = argValue(argv, '--markdown');
    if (markdownFile) fs.writeFileSync(path.resolve(markdownFile), result.markdown);
    const jsonFile = argValue(argv, '--json');
    if (jsonFile) upsertReleaseNote(path.resolve(jsonFile), result.text);
}

if (require.main === module) {
    main().then(() => process.exit(process.exitCode || 0), error => { console.error(error.message); process.exit(1); });
}

module.exports = { buildAccessChanges, upsertReleaseNote, snapshotAt, ENTRY_TITLE };
