#!/usr/bin/env node
'use strict';

// Ratchet against hardcoded role lists (AC-37).
// Authorization must go through requireAction / resolveCapability and the scope resolvers
// declared in config/permissionRegistry.js. Today's role literals are listed in
// scripts/hardcoded-roles-allowlist.json; that list may only shrink.
//
//   node scripts/check-hardcoded-roles.js            fail on any new occurrence
//   node scripts/check-hardcoded-roles.js --update   rewrite the allowlist, keeping only
//                                                    entries that still exist (never adds)
//   node scripts/check-hardcoded-roles.js --init     seed the allowlist from today's code (one-off)

const fs = require('node:fs');
const path = require('node:path');
const { ROLE_HIERARCHY } = require('../config/permissionRegistry');

const ROOT = path.resolve(__dirname, '..');
const ALLOWLIST_FILE = path.join(__dirname, 'hardcoded-roles-allowlist.json');
const SCAN_DIRS = ['routes', 'services', 'middleware', 'js'];
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build', 'coverage']);
const ROLE_WORDS = new Set([...ROLE_HIERARCHY, 'user', 'viewer']);
const ROLE_ALT = [...ROLE_WORDS].sort((a, b) => b.length - a.length).join('|');

const PATTERNS = Object.freeze([
    { kind: 'requireRole', regex: /\brequireRole\s*\(/g },
    { kind: 'requireMinRole', regex: /\brequireMinRole\s*\(/g },
    { kind: 'includes-role', regex: /\.includes\(\s*(?:req\.)?user\??\.role\s*\)/g },
    { kind: 'role-compare', regex: new RegExp(`\\brole\\s*[!=]==?\\s*['"\`](?:${ROLE_ALT})['"\`]|['"\`](?:${ROLE_ALT})['"\`]\\s*[!=]==?\\s*[\\w$.?]*\\brole\\b`, 'g') },
    { kind: 'role-set', regex: /\bnew\s+Set\s*\(\s*\[/g }
]);

function listFiles(dir, out = []) {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) return out;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            if (!SKIP_DIRS.has(entry.name)) listFiles(path.join(dir, entry.name), out);
        } else if (/\.(c|m)?js$/.test(entry.name) && !/\.min\.js$/.test(entry.name)) {
            out.push(path.join(dir, entry.name).split(path.sep).join('/'));
        }
    }
    return out;
}

function setLiteral(text, index) {
    const open = text.indexOf('[', index);
    let depth = 0;
    for (let cursor = open; cursor < text.length && cursor < open + 4000; cursor += 1) {
        if (text[cursor] === '[') depth += 1;
        else if (text[cursor] === ']') {
            depth -= 1;
            if (depth === 0) return text.slice(open, cursor + 1);
        }
    }
    return text.slice(open, open + 200);
}

function normalize(snippet) {
    return snippet.replace(/\s+/g, ' ').trim().slice(0, 160);
}

// Returns [{ file, line, kind, key }] where key is stable across line shifts.
function scanText(file, text) {
    const findings = [];
    const lineStarts = [0];
    for (let index = 0; index < text.length; index += 1) if (text[index] === '\n') lineStarts.push(index + 1);
    const lineOf = index => {
        let low = 0;
        let high = lineStarts.length - 1;
        while (low < high) {
            const mid = (low + high + 1) >> 1;
            if (lineStarts[mid] <= index) low = mid; else high = mid - 1;
        }
        return low;
    };
    const lines = text.split('\n');
    for (const { kind, regex } of PATTERNS) {
        regex.lastIndex = 0;
        let match;
        while ((match = regex.exec(text))) {
            const lineIndex = lineOf(match.index);
            const lineText = lines[lineIndex] || '';
            if (/^\s*(\/\/|\*|\/\*)/.test(lineText)) continue;
            let snippet;
            if (kind === 'role-set') {
                const literal = setLiteral(text, match.index);
                const words = [...literal.matchAll(/['"`]([a-z_]+)['"`]/g)].map(entry => entry[1]);
                const roleWords = words.filter(word => ROLE_HIERARCHY.includes(word));
                // Only sets whose string members are mostly role names are role lists.
                if (!roleWords.length || roleWords.length * 2 < words.length) continue;
                snippet = `new Set(${normalize(literal)})`;
            } else {
                snippet = normalize(lineText);
            }
            findings.push({ file, line: lineIndex + 1, kind, key: `${kind}|${snippet}` });
        }
    }
    return findings;
}

function scan() {
    const findings = [];
    for (const dir of SCAN_DIRS) {
        for (const file of listFiles(dir)) findings.push(...scanText(file, fs.readFileSync(path.join(ROOT, file), 'utf8')));
    }
    return findings;
}

function countByFile(findings) {
    const out = {};
    for (const finding of findings) {
        out[finding.file] = out[finding.file] || {};
        out[finding.file][finding.key] = (out[finding.file][finding.key] || 0) + 1;
    }
    return out;
}

function compare(current, allowlist) {
    const failures = [];
    const trimmable = [];
    const allowed = allowlist.files || {};
    const counts = countByFile(current);
    for (const [file, keys] of Object.entries(counts)) {
        for (const [key, count] of Object.entries(keys)) {
            const permitted = allowed[file]?.[key] || 0;
            if (count > permitted) {
                const where = current.filter(finding => finding.file === file && finding.key === key).map(finding => finding.line);
                failures.push(`${file}:${where.join(',')} new hardcoded role check (${count - permitted} over allowlist): ${key}`);
            }
        }
    }
    for (const [file, keys] of Object.entries(allowed)) {
        for (const [key, permitted] of Object.entries(keys)) {
            const count = counts[file]?.[key] || 0;
            if (count < permitted) trimmable.push(`${file}: ${key} (${permitted} -> ${count})`);
        }
    }
    return { failures, trimmable };
}

function sorted(value) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key,
        value[key] && typeof value[key] === 'object' ? sorted(value[key]) : value[key]]));
}

function writeAllowlist(files) {
    const body = {
        schema: 'eventgenix.hardcoded-roles-allowlist.v1',
        note: 'Role literals in authorization code that predate the AC-37 ratchet (2026-12-12). This list may only shrink. '
            + 'Use requireAction/resolveCapability and registry scope resolvers instead; see AGENTS.md.',
        files: sorted(files)
    };
    fs.writeFileSync(ALLOWLIST_FILE, `${JSON.stringify(body, null, 1)}\n`);
}

function main(argv = process.argv.slice(2)) {
    const current = scan();
    if (argv.includes('--init')) {
        writeAllowlist(countByFile(current));
        console.log(`hardcoded roles: seeded allowlist with ${current.length} occurrences`);
        return 0;
    }
    const allowlist = fs.existsSync(ALLOWLIST_FILE) ? JSON.parse(fs.readFileSync(ALLOWLIST_FILE, 'utf8')) : { files: {} };
    const { failures, trimmable } = compare(current, allowlist);
    if (argv.includes('--update')) {
        const counts = countByFile(current);
        const next = {};
        for (const [file, keys] of Object.entries(allowlist.files || {})) {
            for (const [key, permitted] of Object.entries(keys)) {
                const keep = Math.min(permitted, counts[file]?.[key] || 0);
                if (keep) (next[file] = next[file] || {})[key] = keep;
            }
        }
        writeAllowlist(next);
        console.log(`hardcoded roles: allowlist trimmed (${trimmable.length} entries reduced)`);
    } else if (trimmable.length) {
        console.log(`hardcoded roles: ${trimmable.length} allowlist entr${trimmable.length === 1 ? 'y' : 'ies'} can be trimmed `
            + '(run node scripts/check-hardcoded-roles.js --update)');
    }
    if (failures.length) {
        console.error('Hardcoded role checks are not allowed in new code (AC-37). Use requireAction()/resolveCapability() '
            + 'with a registry action instead. "Responsible for X" is not "may edit X".');
        for (const failure of failures) console.error(`  ${failure}`);
        return 1;
    }
    console.log(`hardcoded roles: ${current.length} known occurrences, no new ones`);
    return 0;
}

if (require.main === module) process.exitCode = main();

module.exports = { scan, scanText, compare, countByFile, PATTERNS };
