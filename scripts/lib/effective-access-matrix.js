'use strict';

// Executable effective-access matrix (AC-36).
//
// For every role x Park profession profile (none / one / two) x mode (membership /
// compatibility) this runs the real narrowing code and compares it with the registry:
//   - schedule plan / attendance scope: services/staffScheduleScope.js loadStaffScheduleScope
//   - schedule export: the real scope guard + the route's static guard chain
//   - tasks: services/taskPolicy.js (visibility SQL, canMutateTask) + route guard chains
//   - domain exports (HR reports, payroll, finance): static guard chains on the routes
//   - any requireRole()/requireMinRole() site left in routes/ (the helpers were removed with
//     LEGACY_ROLE_MAP, so such a site cannot pass and is reported as admitting no role)
//
// Route guard chains are read from source on every run, so a stream that swaps a
// guard (for example export_data -> hr.schedule.export) changes the result here
// without editing this file.

const fs = require('node:fs');
const path = require('node:path');
const { ROLE_HIERARCHY, ACTION_PERMISSION_BY_KEY } = require('../../config/permissionRegistry');
const { resolveCapability } = require('../../services/accountAccessPolicy');
const eff = require('../../services/effectiveAccessMatrix');

const ROOT = path.resolve(__dirname, '../..');
const BASELINE_DIR = path.join(ROOT, 'docs/access-baseline');
const SNAPSHOT_FILE = path.join(BASELINE_DIR, 'effective.json');
const ALLOWLIST_FILE = path.join(BASELINE_DIR, 'effective-allowlist.json');

const PROFESSIONS = Object.freeze(['admin', 'senior_manager', 'manager', 'hr', 'art_director',
    'senior_instructor', 'head_chef', 'waiter']);
const PROFILE_SETS = Object.freeze([
    [], ...PROFESSIONS.map(profession => [profession]),
    ['admin', 'waiter'], ['art_director', 'animator']
]);
const MODES = Object.freeze(['membership', 'compatibility']);
const SPECIAL_CASES = Object.freeze([
    { role: 'admin', profiles: ['admin'], label: 'admin+extra_role:hr', extra: { extra_roles: ['hr'] } },
    { role: 'manager', profiles: [], label: 'none+allow:hr.schedule.scope.business',
        extra: { action_allowlist: ['hr.schedule.scope.business'] } },
    { role: 'senior_manager', profiles: ['senior_manager'], label: 'senior_manager+allow:hr.schedule.export',
        extra: { action_allowlist: ['hr.schedule.export'] } }
]);

const RESOLVERS = Object.freeze({
    schedule: ['loadStaffScheduleScope', 'services/staffScheduleScope.js', 'schedule'],
    tasks: ['taskPolicy', 'services/taskPolicy.js', 'tasks'],
    export: ['export', 'requireAction']
});

function registryEntry(key) {
    return ACTION_PERMISSION_BY_KEY?.[key] || ACTION_PERMISSION_BY_KEY?.get?.(key) || null;
}

function firstRegistered(keys) {
    return keys.find(key => eff.registryHas(key)) || keys[keys.length - 1];
}

// ---------------------------------------------------------------------------
// Static guard-chain extraction
// ---------------------------------------------------------------------------

const sourceCache = new Map();
function source(file) {
    if (!sourceCache.has(file)) {
        const abs = path.join(ROOT, file);
        sourceCache.set(file, fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null);
    }
    return sourceCache.get(file);
}

function stringLiterals(text) {
    return [...String(text).matchAll(/'([^'\\]*)'|"([^"\\]*)"/g)].map(match => match[1] ?? match[2]);
}

function constExpression(text, name) {
    const match = new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*([\\s\\S]*?);`).exec(text);
    return match ? match[1] : null;
}

// Resolves a role-list expression (literals, spreads of file-level constants) to roles.
function resolveRoleList(text, file, depth = 0) {
    if (depth > 4) return null;
    const src = source(file) || '';
    const roles = [];
    for (const spread of String(text).matchAll(/\.\.\.\s*([A-Za-z_$][\w$]*)/g)) {
        const name = spread[1];
        if (name === 'ANY_ROLE' || name === 'ROLE_HIERARCHY') { roles.push(...ROLE_HIERARCHY); continue; }
        const expression = constExpression(src, name);
        if (!expression) return null;
        const nested = resolveRoleList(expression, file, depth + 1);
        if (!nested) return null;
        roles.push(...nested);
    }
    const withoutSpreads = String(text).replace(/\.\.\.\s*[A-Za-z_$][\w$]*/g, '');
    const residue = withoutSpreads.replace(/'[^']*'|"[^"]*"/g, '').replace(/Object\.freeze|new\s+Set/g, '')
        .replace(/[\s,()[\]]/g, '');
    if (residue) return null;
    roles.push(...stringLiterals(withoutSpreads));
    return [...new Set(roles)];
}

function balancedCall(text, openIndex) {
    let depth = 0;
    for (let index = openIndex; index < text.length; index += 1) {
        const char = text[index];
        if (char === '(') depth += 1;
        else if (char === ')') {
            depth -= 1;
            if (depth === 0) return text.slice(openIndex + 1, index);
        } else if (char === '\'' || char === '"' || char === '`') {
            const end = text.indexOf(char, index + 1);
            if (end === -1) return null;
            index = end;
        }
    }
    return null;
}

// Parses gate calls (requireRole / requireMinRole / requireAction) and identifiers bound to them.
function parseGates(argsText, file, depth = 0) {
    const gates = [];
    const src = source(file) || '';
    const callPattern = /\b(requireRole|requireMinRole|requireAction)\s*\(/g;
    let match;
    while ((match = callPattern.exec(argsText))) {
        const inner = balancedCall(argsText, match.index + match[0].length - 1);
        if (inner == null) continue;
        const text = `${match[1]}(${inner.trim()})`;
        if (match[1] === 'requireAction') {
            const keys = stringLiterals(inner);
            gates.push(keys.length === 1 ? { kind: 'action', key: keys[0], text } : { kind: 'opaque', text });
        } else if (match[1] === 'requireMinRole') {
            const keys = stringLiterals(inner);
            gates.push(keys.length === 1 ? { kind: 'minRole', role: keys[0], text } : { kind: 'opaque', text });
        } else {
            const roles = resolveRoleList(inner, file);
            gates.push(roles ? { kind: 'role', roles, text } : { kind: 'opaque', text });
        }
    }
    if (depth < 2) {
        const bare = argsText.replace(/\b(requireRole|requireMinRole|requireAction)\s*\([^)]*\)/g, ' ');
        for (const identifier of new Set(bare.match(/\b(require[A-Z][\w$]*)\b/g) || [])) {
            const expression = constExpression(src, identifier);
            if (expression && /\b(requireRole|requireMinRole|requireAction)\s*\(/.test(expression)) {
                gates.push(...parseGates(expression, file, depth + 1));
            }
        }
    }
    return gates;
}

function handlerStart(text, from) {
    const candidates = [/async\s*\(\s*req\b/g, /async\s+function\b/g, /\(\s*req\s*,\s*res\b/g, /function\s*\(\s*req\b/g]
        .map(pattern => { pattern.lastIndex = from; const found = pattern.exec(text); return found ? found.index : Infinity; });
    return Math.min(...candidates);
}

function findRoute(file, method, routePath) {
    const text = source(file);
    if (!text) return null;
    const escaped = routePath.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    const pattern = new RegExp(`router\\.${method.toLowerCase()}\\(\\s*['"\`]${escaped}['"\`]`, 'g');
    const found = pattern.exec(text);
    if (!found) return null;
    const end = handlerStart(text, found.index + found[0].length);
    const args = text.slice(found.index + found[0].length, end === Infinity ? found.index + 400 : end);
    return { index: found.index, args };
}

// router.use() guards declared before the route (without a mount path).
function routerUseGates(file, beforeIndex) {
    const text = source(file) || '';
    const gates = [];
    const pattern = /^router\.use\(\s*(?!['"`])/gm;
    let match;
    while ((match = pattern.exec(text)) && match.index < beforeIndex) {
        const inner = balancedCall(text, match.index + 'router.use'.length);
        // Inline middleware bodies decide per request; only plain guard arguments apply to every route.
        if (inner && !/=>|\bfunction\s*\(/.test(inner)) gates.push(...parseGates(inner, file));
    }
    return gates;
}

// Capability lists returned by request-contract helpers for this exact path
// (e.g. hrCapabilityCandidates or Park lane maps): `... '<path>' ... return [ 'a', 'b' ]`.
function contractKeys(file, routePath) {
    const text = source(file) || '';
    const keys = [];
    for (const line of text.split(/\r?\n/)) {
        if (!line.includes(`'${routePath}'`) || !/return\s*\[/.test(line)) continue;
        keys.push(...stringLiterals(line.slice(line.search(/return\s*\[/))).filter(value => !value.startsWith('/')));
    }
    return [...new Set(keys)];
}

function routeChain({ file, method, path: routePath, contracts = [], lanes = [] }) {
    const route = findRoute(file, method, routePath);
    if (!route) return { found: false, gates: [], contractKeys: [], laneKeys: [] };
    const gates = [...routerUseGates(file, route.index), ...parseGates(route.args, file)];
    return {
        found: true,
        gates,
        contractKeys: [...new Set(contracts.flatMap(contractFile => contractKeys(contractFile, routePath)))],
        laneKeys: [...new Set(lanes.flatMap(laneFile => contractKeys(laneFile, routePath)))]
    };
}

let authModule = null;
function auth() {
    if (!authModule) authModule = require('../../middleware/auth');
    return authModule;
}

function runMiddleware(middleware, user) {
    let passed = false;
    let status = null;
    const res = { status(code) { status = code; return this; }, json() { return this; } };
    middleware({ user, method: 'GET', path: '/', headers: {}, query: {}, body: {} }, res, error => { if (!error) passed = true; });
    return passed && status === null;
}

function gatePasses(gate, user) {
    const { requireAction } = auth();
    if (gate.kind === 'action') return runMiddleware(requireAction(gate.key), user);
    // requireRole/requireMinRole no longer exist (AC-21/AC-37): a leftover call would throw.
    if (gate.kind === 'role' || gate.kind === 'minRole') return false;
    return true; // opaque gates are reported in the snapshot, not evaluated
}

function chainPasses(chain, user, mode) {
    if (!chain.found) return null;
    const keys = [...chain.contractKeys, ...(mode === 'membership' ? chain.laneKeys : [])];
    return chain.gates.every(gate => gatePasses(gate, user)) && keys.every(key => eff.allowed(user, key));
}

function describeChain(chain) {
    if (!chain.found) return 'route not found';
    return [...chain.gates.map(gate => gate.text), ...chain.contractKeys.map(key => `contract:${key}`),
        ...chain.laneKeys.map(key => `park-lane:${key}`)].join(' + ') || '(no guards)';
}

// ---------------------------------------------------------------------------
// Surfaces
// ---------------------------------------------------------------------------

const EXPORT_SURFACES = Object.freeze([
    { id: 'export.hr_reports', ac: 'AC-12', declaredKeys: ['hr.reports.export'],
        routes: [{ file: 'routes/hr.js', method: 'GET', path: '/report/export', contracts: ['routes/hr.js'] }] },
    { id: 'export.payroll', ac: 'AC-12', declaredKeys: ['hr.payroll.export', 'hr.payroll.view'],
        routes: [
            { file: 'routes/payroll.js', method: 'GET', path: '/export', lanes: ['services/parkHrPayrollAccess.js'] },
            { file: 'routes/payroll.js', method: 'GET', path: '/export-xlsx', lanes: ['services/parkHrPayrollAccess.js'] }
        ] },
    { id: 'export.finance', ac: 'AC-12', declaredKeys: ['finance.export', 'view_revenue'],
        routes: [
            { file: 'routes/finance.js', method: 'GET', path: '/export' },
            { file: 'routes/finance.js', method: 'GET', path: '/export-xlsx' }
        ] }
]);

const TASK_ROUTES = Object.freeze({
    'tasks.edit': { file: 'routes/tasks.js', method: 'PUT', path: '/:id' },
    'tasks.status': { file: 'routes/tasks.js', method: 'PATCH', path: '/:id/status' }
});

const SCHEDULE_EXPORT_ROUTE = Object.freeze({ file: 'routes/staff.js', method: 'POST', path: '/schedule/export-xlsx',
    lanes: ['services/parkStaffScheduleAccess.js'] });

function caseList() {
    const cases = [];
    for (const role of ROLE_HIERARCHY) {
        for (const profiles of PROFILE_SETS) cases.push({ role, profiles, label: profiles.length ? profiles.join('+') : 'none' });
    }
    for (const special of SPECIAL_CASES) cases.push(special);
    return cases;
}

function buildUser(testCase, mode) {
    return mode === 'membership' ? eff.membershipUser(testCase.role, testCase.extra || {})
        : eff.compatibilityUser(testCase.role, testCase.extra || {});
}

const SCOPE_ORDER = ['read', 'team:none', 'team', 'team:structure_node', 'profession', 'business'];
function scopeRank(value) {
    const text = String(value);
    if (text.startsWith('profession')) return SCOPE_ORDER.indexOf('profession');
    const index = SCOPE_ORDER.indexOf(text);
    return index === -1 ? 2 : index;
}
function rank(surface, value) {
    if (value === true || value === false) return value ? 1 : 0;
    if (surface.startsWith('schedule.')) return scopeRank(value);
    if (surface === 'tasks.visibility') return ['none', 'own', 'team:empty', 'team', 'all'].indexOf(value);
    return 0;
}

function isGap(surface, declared, effective, testCase) {
    if (surface === 'schedule.plan' || surface === 'schedule.attendance') {
        if (eff.scopeLevel(effective) !== declared) return true;
        return effective === 'team:none' && testCase.profiles.length > 0;
    }
    if (surface === 'tasks.visibility') return eff.taskVisibilityLevel(effective) !== declared;
    return declared !== effective;
}

function suggestedAc(surface, declared, effective, testCase, mode) {
    if (surface === 'schedule.plan') {
        if (mode === 'compatibility' && String(effective).startsWith('team')) return 'AC-06';
        if (testCase.profiles.length > 1) return 'AC-02';
        if (String(effective).startsWith('profession')) return 'AC-04';
        return 'AC-03';
    }
    if (surface === 'schedule.attendance') {
        if (mode === 'compatibility') return 'AC-06';
        return testCase.profiles.length > 1 ? 'AC-02' : 'AC-05';
    }
    if (surface === 'schedule.export') return 'AC-08';
    if (surface === 'tasks.visibility') return 'AC-16';
    if (surface === 'tasks.edit' || surface === 'tasks.status') return 'AC-15';
    const exportSurface = EXPORT_SURFACES.find(entry => entry.id === surface);
    return exportSurface?.ac || 'AC-36';
}

function narrowedByDeclares(surface, keys) {
    const family = surface.split('.')[0];
    const names = [surface, family, ...(RESOLVERS[family] || [])];
    for (const key of keys) {
        const narrowedBy = registryEntry(key)?.narrowedBy;
        if (!narrowedBy) continue;
        const items = Array.isArray(narrowedBy) ? narrowedBy : [narrowedBy];
        for (const item of items) {
            const values = typeof item === 'string' ? [item]
                : item && typeof item === 'object' ? Object.values(item).flat().filter(value => typeof value === 'string') : [];
            if (values.some(value => value === '*' || names.some(name => value === name || value.includes(name)))) return key;
        }
    }
    return null;
}

const DECLARED_KEYS = Object.freeze({
    'schedule.plan': ['hr.schedule.manage', 'hr.schedule.scope.business', 'hr.schedule.scope.profession'],
    'schedule.attendance': ['hr.schedule.manage', 'hr.schedule.scope.business', 'hr.schedule.scope.profession'],
    'schedule.export': ['hr.schedule.export', 'hr.schedule.scope.business'],
    'tasks.visibility': ['tasks.scope.business', 'tasks.scope.team'],
    'tasks.edit': ['tasks.edit', 'tasks.create'],
    'tasks.status': ['tasks.edit', 'tasks.create']
});

async function computeCells() {
    const cells = {};
    const meta = {};
    const routeChains = {};
    const scheduleExportChain = routeChain(SCHEDULE_EXPORT_ROUTE);
    routeChains['schedule.export'] = [describeChain(scheduleExportChain)];
    const taskChains = Object.fromEntries(Object.entries(TASK_ROUTES).map(([id, route]) => [id, routeChain(route)]));
    for (const [id, chain] of Object.entries(taskChains)) routeChains[id] = [describeChain(chain)];
    const exportChains = EXPORT_SURFACES.map(surface => ({ surface, chains: surface.routes.map(routeChain) }));
    for (const { surface, chains } of exportChains) routeChains[surface.id] = chains.map(describeChain);

    const put = (surface, testCase, mode, declared, effective) => {
        const key = `${surface}|${testCase.role}|${testCase.label}|${mode}`;
        cells[key] = `${declared}=>${effective}`;
        meta[key] = { surface, testCase, mode, declared, effective };
    };

    for (const testCase of caseList()) {
        for (const mode of MODES) {
            const user = buildUser(testCase, mode);
            const db = eff.createSyntheticProfileDb(testCase.profiles);
            const declared = eff.declaredScheduleScope(user);
            put('schedule.plan', testCase, mode, declared, await eff.effectiveScheduleScope(db, user));
            put('schedule.attendance', testCase, mode, declared, await eff.effectiveScheduleScope(db, user, { attendance: true }));
            const exportEffective = (await eff.scheduleExportScopePasses(db, user))
                && chainPasses(scheduleExportChain, user, mode) !== false;
            put('schedule.export', testCase, mode, eff.declaredScheduleExport(user), exportEffective);

            // Profile-independent surfaces: once per role/mode (and per special case).
            if (testCase.profiles.length && !testCase.extra) continue;
            put('tasks.visibility', testCase, mode, eff.declaredTaskVisibility(user), eff.effectiveTaskVisibility(user));
            const mutateOwn = eff.declaredTaskMutateOwn(user);
            for (const [id, chain] of Object.entries(taskChains)) {
                put(id, testCase, mode, mutateOwn, mutateOwn && chainPasses(chain, user, mode) !== false);
            }
            for (const { surface, chains } of exportChains) {
                const declaredExport = eff.allowed(user, firstRegistered(surface.declaredKeys));
                const effective = chains.every(chain => chainPasses(chain, user, mode) !== false);
                put(surface.id, testCase, mode, declaredExport, effective);
            }
        }
    }
    return { cells, meta, routeChains };
}

// ---------------------------------------------------------------------------
// requireRole / requireMinRole sites (static scan of routes/)
// ---------------------------------------------------------------------------

function listRouteFiles() {
    return fs.readdirSync(path.join(ROOT, 'routes')).filter(name => name.endsWith('.js')).sort()
        .map(name => `routes/${name}`);
}

function siteContext(lines, lineIndex) {
    let start = lineIndex;
    while (start > 0 && start > lineIndex - 6 && !/^\s*(router\.|const |let |app\.|function )/.test(lines[start])
        && /[,(]\s*$/.test(lines[start - 1])) start -= 1;
    const head = lines[start];
    const route = head.match(/router\.(get|post|put|patch|delete|use|all)\(\s*['"`]([^'"`]+)['"`]/);
    if (route) return `${route[1].toUpperCase()} ${route[2]}`;
    if (/router\.use\(/.test(head)) return 'USE *';
    const constant = head.match(/(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/);
    if (constant) return `const ${constant[1]}`;
    return 'expr';
}

function roleGateSites() {
    const sites = [];
    for (const file of listRouteFiles()) {
        const text = source(file);
        const lines = text.split(/\r?\n/);
        const seen = new Map();
        lines.forEach((line, index) => {
            if (/^\s*(\/\/|\*)/.test(line)) return;
            for (const gate of parseGates(line, file).filter(entry => entry.kind !== 'action')) {
                if (!/\brequire(Role|MinRole)\s*\(/.test(gate.text) && gate.kind === 'opaque' && !/requireRole|requireMinRole/.test(gate.text)) continue;
                if (!line.includes(gate.text.split('(')[0])) continue;
                const context = siteContext(lines, index);
                const base = `${file}|${context}|${gate.text}`;
                const count = (seen.get(base) || 0) + 1;
                seen.set(base, count);
                const actionKeys = parseGates(line, file).filter(entry => entry.kind === 'action').map(entry => entry.key);
                sites.push({ site: count > 1 ? `${base}#${count}` : base, file, line: index + 1, gate, actionKeys });
            }
        });
    }
    return sites;
}

function computeRoleGates() {
    const out = {};
    for (const site of roleGateSites()) {
        const { gate } = site;
        if (gate.kind === 'opaque') { out[site.site] = { opaque: true, effective: null, expanded: [], narrowed: [] }; continue; }
        const effective = ROLE_HIERARCHY.filter(role => gatePasses(gate, { role }));
        const literal = gate.kind === 'role' ? new Set([...gate.roles, 'creator']) : null;
        const expanded = literal ? effective.filter(role => !literal.has(role)) : [];
        const declaredByActions = site.actionKeys.length
            ? ROLE_HIERARCHY.filter(role => site.actionKeys.every(key => eff.allowed({ role }, key))) : [];
        const narrowed = declaredByActions.filter(role => !effective.includes(role));
        out[site.site] = { effective, expanded, narrowed, actions: site.actionKeys };
    }
    return out;
}

// ---------------------------------------------------------------------------
// Tests may not codify a narrowing silently (REPORT §5.4): a test block that expects
// 403 for a role whose registry preset grants a capability named in the same block must
// cite docs/access-decisions/<id>.md.
// ---------------------------------------------------------------------------

const FORBIDDEN_TEST_ALLOWLIST_FILE = path.join(BASELINE_DIR, 'forbidden-test-allowlist.json');
const DECISIONS_DIR = path.join(ROOT, 'docs/access-decisions');
const EXPECTS_403 = /(status|statusCode)\D{0,30}\b403\b|\b403\b\D{0,30}(status|statusCode)|\.(equal|strictEqual)\([^\n]*\b403\b|expect\(\s*403\s*\)/;

function testBlocks(text) {
    const starts = [...text.matchAll(/\b(?:test|it)\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/g)];
    return starts.map((match, index) => ({ name: match[2],
        body: text.slice(match.index, index + 1 < starts.length ? starts[index + 1].index : text.length) }));
}

function forbiddenTestFindings({ testsDir = path.join(ROOT, 'tests'), skip = ['access-effective-matrix.test.js'] } = {}) {
    const { ACTION_PERMISSIONS } = require('../../config/permissionRegistry');
    const actionKeys = new Set(ACTION_PERMISSIONS.filter(entry => !entry.deprecated).map(entry => entry.key));
    const findings = [];
    for (const file of fs.readdirSync(testsDir).filter(name => name.endsWith('.test.js') && !skip.includes(name)).sort()) {
        const text = fs.readFileSync(path.join(testsDir, file), 'utf8');
        for (const block of testBlocks(text)) {
            if (!EXPECTS_403.test(block.body)) continue;
            // Explicit per-account denials make a 403 legitimate regardless of presets.
            if (/denylist|_deny\b|explicit deny|\bdeny\s*[:=]\s*\[/i.test(block.body)) continue;
            const roles = [...new Set([...block.body.matchAll(/\brole\s*:\s*['"](\w+)['"]/g)].map(match => match[1])
                .filter(role => ROLE_HIERARCHY.includes(role)))];
            const keys = [...new Set([...block.body.matchAll(/['"]([a-z_]+(?:\.[a-z_]+)*)['"]/g)].map(match => match[1])
                .filter(key => actionKeys.has(key)))];
            const granted = roles.flatMap(role => keys.filter(key => resolveCapability({ role }, key).allowed).map(key => `${role}:${key}`));
            if (!granted.length) continue;
            const references = [...block.body.matchAll(/docs\/access-decisions\/([\w.-]+)\.md/g)].map(match => match[1]);
            findings.push({ id: `tests/${file}|${block.name}`, granted, references,
                missing: references.filter(ref => !fs.existsSync(path.join(DECISIONS_DIR, `${ref}.md`))) });
        }
    }
    return findings;
}

// ---------------------------------------------------------------------------
// Snapshot + comparison
// ---------------------------------------------------------------------------

async function computeMatrix() {
    const { cells, meta, routeChains } = await computeCells();
    const roleGates = computeRoleGates();
    const gaps = {};
    for (const [key, cell] of Object.entries(meta)) {
        if (!isGap(cell.surface, cell.declared, cell.effective, cell.testCase)) continue;
        gaps[key] = { declared: cell.declared, effective: cell.effective,
            ac: suggestedAc(cell.surface, cell.declared, cell.effective, cell.testCase, cell.mode),
            narrowedBy: narrowedByDeclares(cell.surface, DECLARED_KEYS[cell.surface] || []) };
    }
    return { cells, meta, routeChains, roleGates, gaps };
}

function sortObject(value) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
}

function snapshotFrom(matrix) {
    return {
        schema: 'eventgenix.effective-access.v1',
        generatedBy: 'npm run access:snapshot',
        note: 'declared=>effective per surface|role|profiles|mode. Regenerate with the access decision that changes it.',
        routeChains: sortObject(matrix.routeChains),
        cells: sortObject(matrix.cells),
        roleGates: sortObject(Object.fromEntries(Object.entries(matrix.roleGates)
            .map(([site, gate]) => [site, gate.opaque ? 'opaque' : gate.effective.join(',')])))
    };
}

function allowlistFrom(matrix, previous = null) {
    const gaps = {};
    for (const [key, gap] of Object.entries(matrix.gaps)) {
        if (gap.narrowedBy) continue;
        gaps[key] = { ac: previous?.gaps?.[key]?.ac || gap.ac, declared: gap.declared, effective: gap.effective };
    }
    const roleGates = {};
    for (const [site, gate] of Object.entries(matrix.roleGates)) {
        if (gate.opaque || (!gate.expanded.length && !gate.narrowed.length)) continue;
        roleGates[site] = { ac: previous?.roleGates?.[site]?.ac || (site.startsWith('routes/graduation.js') ? 'AC-22' : 'AC-21'), expanded: gate.expanded, narrowed: gate.narrowed };
    }
    return {
        schema: 'eventgenix.effective-access-allowlist.v1',
        note: 'Known declared != effective gaps from the 2026-12-11 access audit. This list may only shrink: '
            + 'a new gap fails CI unless the registry declares it with narrowedBy or an owner decision is recorded in docs/access-decisions/.',
        gaps: sortObject(gaps),
        roleGates: sortObject(roleGates)
    };
}

// Stable, review-friendly JSON: one map entry per line.
function formatJson(value) {
    const lines = ['{'];
    const entries = Object.entries(value);
    entries.forEach(([key, item], index) => {
        const comma = index < entries.length - 1 ? ',' : '';
        if (item && typeof item === 'object' && !Array.isArray(item)) {
            const inner = Object.entries(item);
            if (!inner.length) { lines.push(`  ${JSON.stringify(key)}: {}${comma}`); return; }
            lines.push(`  ${JSON.stringify(key)}: {`);
            inner.forEach(([innerKey, innerValue], innerIndex) => {
                lines.push(`    ${JSON.stringify(innerKey)}: ${JSON.stringify(innerValue)}${innerIndex < inner.length - 1 ? ',' : ''}`);
            });
            lines.push(`  }${comma}`);
        } else {
            lines.push(`  ${JSON.stringify(key)}: ${JSON.stringify(item)}${comma}`);
        }
    });
    lines.push('}');
    return lines.join('\n') + '\n';
}

function readJson(file, fallback = null) {
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
}

function compareWithAllowlist(matrix, allowlist) {
    const failures = [];
    const warnings = [];
    const allowedGaps = allowlist?.gaps || {};
    for (const [key, gap] of Object.entries(matrix.gaps)) {
        if (gap.narrowedBy) continue;
        const known = allowedGaps[key];
        if (!known) {
            failures.push(`new gap ${key}: declared ${gap.declared}, effective ${gap.effective} (suggested ${gap.ac}). `
                + 'Fix the narrower, declare it with registry narrowedBy, or record an owner decision and allowlist it.');
            continue;
        }
        if (String(known.effective) !== String(gap.effective) || String(known.declared) !== String(gap.declared)) {
            const surface = key.split('|')[0];
            const lost = rank(surface, gap.effective) < rank(surface, known.effective);
            const message = `allowlisted gap ${key} (${known.ac}) changed: ${known.declared}=>${known.effective} is now ${gap.declared}=>${gap.effective}`;
            if (lost) failures.push(`${message}; effective access shrank`);
            else warnings.push(message);
        }
    }
    for (const key of Object.keys(allowedGaps)) {
        if (!matrix.gaps[key]) warnings.push(`allowlisted gap ${key} (${allowedGaps[key].ac}) now passes; trim it with npm run access:snapshot -- --allowlist`);
        else if (matrix.gaps[key].narrowedBy) warnings.push(`allowlisted gap ${key} is now declared by narrowedBy on ${matrix.gaps[key].narrowedBy}; trim it`);
    }
    const allowedGates = allowlist?.roleGates || {};
    for (const [site, gate] of Object.entries(matrix.roleGates)) {
        if (gate.opaque) continue;
        const known = allowedGates[site] || { expanded: [], narrowed: [] };
        const newExpanded = gate.expanded.filter(role => !known.expanded.includes(role));
        const newNarrowed = gate.narrowed.filter(role => !known.narrowed.includes(role));
        if (newExpanded.length) failures.push(`role gate ${site} lets in roles the literal does not name: ${newExpanded.join(', ')}`);
        if (newNarrowed.length) failures.push(`role gate ${site} blocks roles its requireAction grants: ${newNarrowed.join(', ')}`);
        const fixed = [...known.expanded.filter(role => !gate.expanded.includes(role)),
            ...known.narrowed.filter(role => !gate.narrowed.includes(role))];
        if (allowedGates[site] && fixed.length) warnings.push(`role gate ${site} (${known.ac}) no longer differs for: ${fixed.join(', ')}`);
    }
    for (const site of Object.keys(allowedGates)) {
        if (!matrix.roleGates[site]) warnings.push(`allowlisted role gate ${site} (${allowedGates[site].ac}) is gone`);
    }
    for (const [surface, chains] of Object.entries(matrix.routeChains)) {
        chains.forEach(chain => { if (chain === 'route not found') warnings.push(`${surface}: route not found; update scripts/lib/effective-access-matrix.js`); });
    }
    return { failures, warnings };
}

// Compares two snapshots: who gains / loses effective access (for PRs and release notes).
function diffSnapshots(before, after) {
    const gained = [];
    const lost = [];
    const changed = [];
    const beforeCells = before?.cells || {};
    const afterCells = after?.cells || {};
    for (const key of new Set([...Object.keys(beforeCells), ...Object.keys(afterCells)])) {
        const [b, a] = [beforeCells[key], afterCells[key]];
        if (b === a) continue;
        const surface = key.split('|')[0];
        const beforeEffective = b ? b.split('=>')[1] : null;
        const afterEffective = a ? a.split('=>')[1] : null;
        if (beforeEffective === afterEffective) { changed.push({ key, before: b, after: a }); continue; }
        const parse = value => value === 'true' ? true : value === 'false' ? false : value;
        const delta = rank(surface, parse(afterEffective)) - rank(surface, parse(beforeEffective));
        (delta > 0 ? gained : delta < 0 ? lost : changed).push({ key, before: beforeEffective, after: afterEffective });
    }
    const beforeGates = before?.roleGates || {};
    const afterGates = after?.roleGates || {};
    // A role-gate site that exists on one side only is a route whose role literal was removed
    // (the decision moved to a registry action) or newly added; it is not a loss of access by itself.
    const retiredGates = Object.keys(beforeGates).filter(site => !(site in afterGates)).sort();
    const newGates = Object.keys(afterGates).filter(site => !(site in beforeGates)).sort();
    for (const site of Object.keys(beforeGates).filter(key => key in afterGates)) {
        if (beforeGates[site] === afterGates[site]) continue;
        const split = value => (value && value !== 'opaque' ? value.split(',').filter(Boolean) : []);
        const b = split(beforeGates[site]);
        const a = split(afterGates[site]);
        const plus = a.filter(role => !b.includes(role));
        const minus = b.filter(role => !a.includes(role));
        if (plus.length) gained.push({ key: `role-gate|${site}`, before: '', after: plus.join(', ') });
        if (minus.length) lost.push({ key: `role-gate|${site}`, before: minus.join(', '), after: '' });
    }
    return { gained, lost, changed, retiredGates, newGates };
}

function gateSitesByFile(sites) {
    const counts = {};
    for (const site of sites) {
        const file = site.split('|')[0];
        counts[file] = (counts[file] || 0) + 1;
    }
    return Object.entries(counts).map(([file, count]) => `${file} (${count})`).join(', ');
}

const SURFACE_LABELS = Object.freeze({
    'schedule.plan': 'Графік: план',
    'schedule.attendance': 'Графік: відвідуваність',
    'schedule.export': 'Графік: експорт',
    'tasks.visibility': 'Задачі: видимість',
    'tasks.edit': 'Задачі: редагування своїх',
    'tasks.status': 'Задачі: зміна статусу своїх',
    'export.hr_reports': 'Експорт HR-звітів',
    'export.payroll': 'Експорт зарплати',
    'export.finance': 'Експорт фінансів'
});

function summarizeEntries(entries) {
    const groups = new Map();
    for (const entry of entries) {
        if (entry.key.startsWith('role-gate|')) {
            const site = entry.key.slice('role-gate|'.length).split('|').slice(0, 2).join(' ');
            const label = `Маршрут ${site}`;
            groups.set(label, [...(groups.get(label) || []), entry.after || entry.before]);
            continue;
        }
        const [surface, role, profiles, mode] = entry.key.split('|');
        const label = `${SURFACE_LABELS[surface] || surface}: ${entry.before} → ${entry.after}`;
        const who = `${role}${profiles !== 'none' ? ` (профіль ${profiles})` : ''}${mode === 'compatibility' ? ' [compat]' : ''}`;
        groups.set(label, [...(groups.get(label) || []), who]);
    }
    return [...groups.entries()].map(([label, who]) => {
        const unique = [...new Set(who)];
        const shown = unique.slice(0, 8).join(', ');
        return `- ${label}: ${shown}${unique.length > 8 ? ` і ще ${unique.length - 8}` : ''}`;
    });
}

function accessChangesMarkdown(diff) {
    const lines = ['## Зміни доступу', ''];
    const retired = diff.retiredGates || [];
    const added = diff.newGates || [];
    if (!diff.gained.length && !diff.lost.length && !retired.length && !added.length) {
        lines.push('Без змін фактичного доступу (знімок docs/access-baseline/effective.json не змінився).');
        return lines.join('\n') + '\n';
    }
    if (diff.gained.length) lines.push('**Отримали доступ:**', ...summarizeEntries(diff.gained), '');
    if (diff.lost.length) lines.push('**Втратили доступ:**', ...summarizeEntries(diff.lost), '');
    if (retired.length) {
        lines.push(`**Перевірку за роллю прибрано (${retired.length} маршрутів):** доступ тепер вирішує право з реєстру; `
            + `хто саме має це право, видно в docs/access-baseline/matrix.json. ${gateSitesByFile(retired)}`, '');
    }
    if (added.length) lines.push(`**Нові перевірки за роллю (${added.length}):** ${added.join('; ')}`, '');
    return lines.join('\n').trimEnd() + '\n';
}

function accessChangesText(diff, limit = 700) {
    const retired = (diff.retiredGates || []).length;
    const added = (diff.newGates || []).length;
    if (!diff.gained.length && !diff.lost.length && !retired && !added) return 'Без змін фактичного доступу.';
    const part = (title, entries) => entries.length
        ? `${title}: ${summarizeEntries(entries).map(line => line.replace(/^- /, '')).join('; ')}.` : '';
    const text = [part('Отримали', diff.gained), part('Втратили', diff.lost),
        retired ? `Перевірку за роллю замінено правом з реєстру: ${retired} маршрутів.` : '',
        added ? `Нові перевірки за роллю: ${added}.` : ''].filter(Boolean).join(' ');
    return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}… Повний список — npm run version:access-changes.` : text;
}

module.exports = {
    ROOT,
    SNAPSHOT_FILE,
    ALLOWLIST_FILE,
    FORBIDDEN_TEST_ALLOWLIST_FILE,
    DECISIONS_DIR,
    forbiddenTestFindings,
    PROFILE_SETS,
    MODES,
    caseList,
    computeMatrix,
    snapshotFrom,
    allowlistFrom,
    compareWithAllowlist,
    diffSnapshots,
    accessChangesMarkdown,
    accessChangesText,
    readJson,
    formatJson,
    routeChain,
    parseGates,
    resolveRoleList,
    contractKeys
};
