#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const OUTPUT_DIR = path.join(ROOT, 'output', 'playwright', 'hr-team-browser-smoke');
const HEADLESS = process.env.HR_TEAM_BROWSER_SMOKE_HEADLESS !== 'false';

function fail(message) {
    console.error(`HR Team browser smoke failed: ${message}`);
    process.exit(1);
}

function readRepo(...parts) {
    return fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
}

function requirePlaywright() {
    try {
        return require('playwright');
    } catch (err) {
        const pathEntries = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
        for (const entry of pathEntries) {
            const normalized = entry.replace(/[\\/]+$/, '');
            if (!/node_modules[\\/]?\.bin$/i.test(normalized)) continue;
            const nodeModulesDir = path.dirname(normalized);
            const packageDir = path.join(nodeModulesDir, 'playwright');
            if (fs.existsSync(packageDir)) return require(packageDir);
        }
        throw err;
    }
}

const UI_CODE = readRepo('js', 'ui.js');
const HR_SCRIPTS = [require('../helpers/hr-page-source').nameDictionaries(), ...['js/hr-page.js', ...require('../helpers/hr-page-source').hrTeamScripts()].map(file => readRepo(...file.split('/')))];
const HR_HTML = readRepo('hr.html');
const CSS_BUNDLE = [
    readRepo('css', 'base.css'),
    readRepo('css', 'modals.css'),
    readRepo('css', 'hr-page.css'),
    ...require('../helpers/hr-page-source').hrTeamStyles().map(file => readRepo(...file.split('/'))),
    readRepo('css', 'pages-hr-foundation.css'),
    readRepo('css', 'pages-hr-staff.css')
].join('\n');

function extractElementMarkup(source, id) {
    const marker = `<div id="${id}"`;
    const start = source.indexOf(marker);
    if (start < 0) throw new Error(`Unable to find #${id} in production markup`);

    const divTag = /<\/?div\b[^>]*>/gi;
    divTag.lastIndex = start;
    let depth = 0;
    let match;
    while ((match = divTag.exec(source))) {
        if (/^<div\b/i.test(match[0])) depth += 1;
        else depth -= 1;
        if (depth === 0) return source.slice(start, divTag.lastIndex);
    }
    throw new Error(`Unable to extract #${id} from production markup`);
}

const STAFF_EDIT_MODAL_HTML = extractElementMarkup(HR_HTML, 'staffEditModal');
const TEAM_TAB_HTML = extractElementMarkup(HR_HTML, 'tab-team')
    .replace('<div id="tab-team" class="hr-tab-content">', '<div id="tab-team" class="hr-tab-content active">');

const HARNESS_CODE = String.raw`
(() => {
    const staffProfiles = new Map([
        [1, { id: 1, name: 'QA Codex Schedule Replacement', role_type: 'animator', secondary_professions: [], phone: '+380111', photo_url: '/uploads/worker.jpg', hourly_rate: 100, rate_unit: 'hour', company_structure_node_id: 'animators', has_face_descriptor: true, has_account: true, training_readiness: { total: 4, completed: 4, percent: 100 }, onboarding_assignment: { responsible_user_id: 7, responsible_name: 'HR Lead', percent: 100, training_status: 'completed' }, skills: [], next_shift: { date: '2026-12-14', start: '11:00', end: '19:00' }, document_alert_count: 0 }],
        [2, { id: 2, name: 'QA Reserve Beta', role_type: 'technician', secondary_professions: [], phone: '+380222', photo_url: '/uploads/reserve.jpg', hourly_rate: 120, rate_unit: 'hour', hr_pool_status: 'reserve', company_structure_node_id: 'tech', has_face_descriptor: false, has_account: true, training_readiness: { total: 3, completed: 0, percent: 0 }, onboarding_assignment: { responsible_user_id: 7, responsible_name: 'HR Lead', percent: 20, training_status: 'in_progress' }, skills: [] }],
        [3, { id: 3, name: 'QA Intern Gamma', role_type: 'intern', secondary_professions: [], phone: '+380333', photo_url: '/uploads/intern.jpg', hourly_rate: 90, rate_unit: 'hour', company_structure_node_id: 'interns', has_face_descriptor: true, has_account: true, training_readiness: { total: 2, completed: 1, percent: 50 }, skills: [], document_alert_count: 2 }],
        [4, { id: 4, name: 'QA Blacklist Delta', role_type: 'animator', secondary_professions: [], phone: '+380444', photo_url: '', hourly_rate: 80, rate_unit: 'hour', hr_pool_status: 'blacklisted', blacklist_reason: 'QA contract', company_structure_node_id: null, has_face_descriptor: true, has_account: false, training_readiness: { total: 1, completed: 1, percent: 100 }, skills: [] }],
        [5, { id: 5, name: 'QA Dismissed Epsilon', role_type: 'animator', secondary_professions: [], phone: '+380555', photo_url: '', hourly_rate: 70, rate_unit: 'hour', is_active: false, company_structure_node_id: null, has_face_descriptor: false, has_account: false, training_readiness: { total: 0, completed: 0, percent: 0 }, skills: [] }]
    ]);
    const pendingProfiles = new Map();
    const pendingHistory = new Map();
    const pendingLazyTabs = new Map();
    const pendingStaffUpdates = [];
    const requestCounts = new Map();
    let teamFeedQueue = [];
    let resolvePendingTeamFeed = null;
    const staffUpdates = [];
    const workspaceOperations = [];
    const downloads = [];
    const offboardingSubmissions = [];
    const workspace = { documents: [], medical: [], resources: [] };
    const payrollProfiles = [{
        id: 901,
        title: 'QA Animator Base',
        profession_key: 'animator',
        professionKey: 'animator',
        profession_title: 'Аніматор',
        profile_kind: 'shared',
        profileKind: 'shared',
        status: 'active',
        is_default_for_profession: true,
        isDefaultForProfession: true,
        affected_staff_count: 1,
        affectedStaffCount: 1,
        active_assignment_count: 0,
        activeAssignmentCount: 0,
        default_staff_count: 1,
        defaultStaffCount: 1,
        current_version: {
            id: 9011,
            profile_id: 901,
            profileId: 901,
            version_number: 1,
            versionNumber: 1,
            rate_unit: 'hour',
            rateUnit: 'hour',
            default_rate: 150,
            defaultRate: 150,
            effective_from: '2026-07-01',
            effectiveFrom: '2026-07-01',
            effective_to: null,
            effectiveTo: null,
            day_rates: [{ iso_weekday: 6, isoWeekday: 6, rate: 200 }],
            dayRates: [{ iso_weekday: 6, isoWeekday: 6, rate: 200 }]
        },
        currentVersion: null,
        latest_version: null,
        latestVersion: null,
        versions: []
    }];
    payrollProfiles[0].currentVersion = payrollProfiles[0].current_version;
    payrollProfiles[0].latest_version = payrollProfiles[0].current_version;
    payrollProfiles[0].latestVersion = payrollProfiles[0].current_version;
    payrollProfiles[0].versions = [payrollProfiles[0].current_version];
    const payrollAssignments = [];
    let holdProfileLoads = false;
    let rapidProfileOpens;
    let holdHistoryLoads = false;
    let holdLazyTabLoads = false;
    let holdStaffUpdates = false;
    let failNextStaffUpdate = false;
    let failNextProfileRead = false;
    let failNextWorkspaceRequest = '';
    let nextWorkspaceId = 1000;

    function resetWorkspace() {
        workspace.documents = [];
        workspace.medical = [];
        workspace.resources = [];
        workspaceOperations.length = 0;
        downloads.length = 0;
        offboardingSubmissions.length = 0;
        failNextWorkspaceRequest = '';
        nextWorkspaceId = 1000;
    }

    function copyWorkspaceRows(rows) {
        return rows.map(row => ({ ...row }));
    }

    function shouldFailWorkspaceRequest(requestPath) {
        if (!failNextWorkspaceRequest || !String(requestPath).includes(failNextWorkspaceRequest)) return false;
        failNextWorkspaceRequest = '';
        return true;
    }

    function profileResponse(id) {
        const profile = staffProfiles.get(Number(id));
        return profile
            ? { success: true, data: { profile_revision: 1, ...profile, name: profile.family_name ? profile.name : 'Fresh ' + profile.name, phone: profile.phone + '-fresh' } }
            : { success: false, error: 'missing profile' };
    }

    function deferredProfile(id) {
        let resolve;
        const promise = new Promise(done => { resolve = done; });
        pendingProfiles.set(Number(id), { promise, resolve });
        return promise;
    }

    function historyResponse(id) {
        return {
            success: true,
            data: [{
                action: 'staff_schedule_replacement_set',
                performed_by: 'QA staff ' + Number(id),
                created_at: new Date().toISOString(),
                details: {
                    changed_fields: ['note', 'status', 'shiftStart', 'shiftEnd', 'professionKey', 'originalStaffId', 'replacementReason'],
                    changes: {
                        shiftStart: { from: '10:00', to: '11:00' },
                        professionKey: { from: 'animator', to: 'barista' }
                    }
                }
            }]
        };
    }

    function deferredHistory(id) {
        let resolve;
        const promise = new Promise(done => { resolve = done; });
        pendingHistory.set(Number(id), { promise, resolve });
        return promise;
    }

    function deferredLazyTab(requestPath) {
        let resolve;
        const promise = new Promise(done => { resolve = done; });
        pendingLazyTabs.set(String(requestPath), { promise, resolve });
        return promise;
    }

    function staffUpdateResponse(id, body = {}) {
        const profile = staffProfiles.get(Number(id));
        if (!profile) return { success: false, error: 'missing profile' };
        const updated = { ...profile, ...body, id: Number(id) };
        if (body.family_name && body.given_name) updated.name = [body.family_name, body.given_name].join(' ');
        if (Array.isArray(body.profession_rates)) {
            const rates = new Map((profile.profession_rates || []).map(row => [row.profession_key, row.hourly_rate]));
            for (const row of body.profession_rates) {
                if (row.remove === true) rates.delete(row.profession_key);
                else rates.set(row.profession_key, row.hourly_rate);
            }
            updated.profession_rates = [...rates].map(([profession_key, hourly_rate]) => ({ profession_key, hourly_rate }));
        }
        staffProfiles.set(Number(id), updated);
        return { success: true, data: updated };
    }

    function deferredStaffUpdate(id, body) {
        let resolve;
        const promise = new Promise(done => { resolve = done; });
        pendingStaffUpdates.push({ id: Number(id), body, resolve });
        return promise;
    }

    function lazyTabResponse(requestPath) {
        if (String(requestPath).includes('/offboarding-readiness?')) {
            const date = new URLSearchParams(requestPath.split('?')[1]).get('effective_date');
            return { success: true, data: { schedule_cleanup: {
                from_date: date, hr_shifts: 2, staff_schedule: 1, preserved_hr_shifts: 1, preserved_staff_schedule: 0
            } } };
        }
        if (String(requestPath).includes('/offboarding-readiness')) {
            return {
                success: true,
                data: {
                    open_resource_count: 1,
                    open_resources: [{ title: 'QA headset', quantity: 1, due_return_at: '2026-08-01' }],
                    active_account_count: 1,
                    active_accounts: [{ username: 'qa.staff', role: 'animator', is_current_user: false, is_protected: false }],
                    document_alert_count: 1,
                    document_alerts: [{ source: 'document', title: 'QA medical book', expires_at: '2026-08-10' }],
                    disable_available: false,
                    disable_blockers: [{ username: 'qa.staff', block_reason: 'requires_manage_accounts' }]
                }
            };
        }
        if (String(requestPath).includes('/offboarding')) {
            const staff = staffProfiles.get(Number(requestPath.split('/')[2]));
            return { success: true, completed: staff?.offboarding_completed === true, data: offboardingSubmissions
                .filter(item => item.path === requestPath)
                .map(item => item.body) };
        }
        return { success: true, data: [] };
    }

    function setupDom() {
        document.body.innerHTML = [
            '<nav id="hrNav" class="hr-nav hr-nav--people" aria-label="team buckets">',
            '<button type="button" class="hr-tab" data-tab="team" data-bucket="workers">Працівники <span data-nav-count="workers">0</span></button>',
            '<button type="button" class="hr-tab" data-tab="team" data-bucket="interns">Стажери <span data-nav-count="interns">0</span></button>',
            '<button type="button" class="hr-tab" data-tab="team" data-bucket="blacklist">Чорний список <span data-nav-count="blacklist">0</span></button>',
            '<button type="button" class="hr-tab" data-tab="team" data-bucket="reserve">Резерв <span data-nav-count="reserve">0</span></button>',
            '<button type="button" class="hr-tab" data-tab="team" data-bucket="dismissed">Архів <span data-nav-count="dismissed">0</span></button>',
            '</nav>',
            window.__hrTeamBrowserTeamMarkup,
            '<div id="todayActionFixture"></div>',
            window.__hrTeamBrowserModalMarkup,
            '<button id="outsideButton">outside</button>'
        ].join('');
    }

    canManage = true;
    AppState = window.AppState;
    hrProfessions = [
        { key: 'animator', title: 'Аніматор', is_active: true },
        { key: 'technician', title: 'Технік', is_active: true },
        { key: 'intern', title: 'Стажер', is_active: true }
    ];
    companyStructureNodes = [
        { id: 'animators', title: 'Аніматори' },
        { id: 'tech', title: 'Технічний відділ' },
        { id: 'interns', title: 'Стажери' }
    ];
    ensureProfessionsLoaded = async () => {
        professionCatalogLoadState = 'ready';
        return hrProfessions;
    };
    ensureCompanyStructureNodesLoaded = async () => {
        companyStructureLoadState = 'ready';
        return companyStructureNodes;
    };
    crmApiFetch = async () => ({ success: true, data: [] });
    hrFetch = async (path, options = {}) => {
        const requestPath = String(path);
        requestCounts.set(requestPath, Number(requestCounts.get(requestPath) || 0) + 1);
        if (requestPath === '/staff') {
            const next = teamFeedQueue.shift();
            if (next?.defer) return new Promise(resolve => { resolvePendingTeamFeed = resolve; });
            if (next?.offline) throw new Error('Synthetic offline');
            return next || { success: true, data: Array.from(staffProfiles.values()) };
        }
        const profileMatch = String(path).match(/^\/staff\/(\d+)$/);
        if (profileMatch) {
            const id = Number(profileMatch[1]);
            if (String(options?.method || '').toUpperCase() === 'PUT') {
                const body = typeof options.body === 'string' ? JSON.parse(options.body) : (options.body || {});
                staffUpdates.push({ path: requestPath, body });
                if (failNextStaffUpdate) {
                    failNextStaffUpdate = false;
                    return { success: false, error: 'simulated staff update failure' };
                }
                if (holdStaffUpdates) return deferredStaffUpdate(id, body);
                return staffUpdateResponse(id, body);
            }
            if (failNextProfileRead) {
                failNextProfileRead = false;
                return { success: false, status: 403, error: 'HR_CAPABILITY_REQUIRED' };
            }
            if (holdProfileLoads) return deferredProfile(id);
            return profileResponse(id);
        }
        const historyMatch = requestPath.match(/^\/staff\/(\d+)\/history/);
        if (historyMatch) {
            const id = Number(historyMatch[1]);
            if (holdHistoryLoads) return deferredHistory(id);
            return historyResponse(id);
        }
        if (String(path).includes('/lifecycle-checklist')) {
            return { success: true, data: { staff: { id: Number(activeEditStaffId()), is_active: true }, summary: { offboarding_started: false }, metrics: { active_account_count: 1, face_descriptor_count: 1, readiness_percent: 50, future_schedule_count: 2, open_time_record_count: 1, open_payroll_count: 0 }, sections: [] } };
        }
        const workspacePath = requestPath.split('?')[0];
        const workspaceMatch = workspacePath.match(/^\/staff\/(\d+)\/(documents|medical-book|resources)(?:\/(\d+)(\/(?:return|restore|status))?)?$/);
        if (workspaceMatch) {
            const [, , workspaceSection, itemId, returnSuffix] = workspaceMatch;
            const method = String(options?.method || 'GET').toUpperCase();
            if (method === 'GET' && holdLazyTabLoads) return deferredLazyTab(requestPath);
            if (method === 'GET' && shouldFailWorkspaceRequest(requestPath)) {
                return { success: false, error: 'simulated ' + workspaceSection + ' load failure' };
            }
            if (method !== 'GET' && shouldFailWorkspaceRequest(requestPath)) {
                return { success: false, error: 'simulated ' + workspaceSection + ' write failure' };
            }
            if (workspaceSection === 'documents') {
                if (method === 'GET') return { success: true, data: copyWorkspaceRows(workspace.documents.filter(row => requestPath.includes('include_archived=true') || row.status !== 'archived')) };
                if (method === 'POST') {
                    const form = options.body;
                    const file = form?.get?.('document');
                    const row = {
                        id: nextWorkspaceId++,
                        title: form?.get?.('title') || file?.name || 'QA document',
                        original_name: file?.name || 'qa-document.txt',
                        document_type: form?.get?.('document_type') || 'other',
                        file_size: file?.size || 12,
                        notes: form?.get?.('notes') || '',
                        issued_at: null,
                        expires_at: null,
                        status: 'active',
                        uploaded_by: 'QA HR',
                        created_at: '2026-07-12T09:00:00.000Z'
                    };
                    row.mime_type = file?.type || 'application/octet-stream';
                    row.file_ext = String(file?.name || '').match(/\.[^.]+$/)?.[0]?.toLowerCase() || '';
                    row.preview_url = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(row.mime_type)
                        ? '/api/hr/staff/4/documents/' + row.id + '/preview'
                        : null;
                    workspace.documents.push(row);
                    workspaceOperations.push('document-upload');
                    return { success: true, data: { ...row } };
                }
                if (method === 'PUT' && returnSuffix === '/restore') {
                    const restored = workspace.documents.find(row => Number(row.id) === Number(itemId));
                    if (!restored || restored.status !== 'archived') return { success: false, error: 'missing archived document' };
                    restored.status = 'active';
                    restored.archived_by = null;
                    restored.archived_at = null;
                    workspaceOperations.push('document-restore');
                    return { success: true, data: { ...restored } };
                }
                if (method === 'DELETE') {
                    const index = workspace.documents.findIndex(row => Number(row.id) === Number(itemId));
                    if (index < 0) return { success: false, error: 'missing document' };
                    const archived = workspace.documents[index];
                    archived.status = 'archived';
                    archived.archived_by = 'QA HR';
                    archived.archived_at = '2026-07-12T10:00:00.000Z';
                    workspaceOperations.push('document-archive');
                    return { success: true, data: { ...archived, archived_at: new Date().toISOString() } };
                }
            }
            if (workspaceSection === 'medical-book') {
                if (method === 'GET') return { success: true, data: copyWorkspaceRows(workspace.medical) };
                if (method === 'POST') {
                    const body = options.body || {};
                    const status = body.expires_at && body.expires_at < '2026-07-28' ? 'expired' : 'active';
                    const duplicate = workspace.medical.find(row => row.status === 'active'
                        && row.issued_at === body.issued_at
                        && row.expires_at === body.expires_at);
                    if (status === 'active' && duplicate) {
                        return { success: false, code: 'medical_book_duplicate', error: 'Активна медкнижка з такими датами вже існує', duplicate: { ...duplicate } };
                    }
                    const linkedDocument = workspace.documents.find(row => Number(row.id) === Number(body.document_id));
                    const row = {
                        id: nextWorkspaceId++,
                        ...body,
                        status,
                        document_title: linkedDocument?.title || null,
                        created_at: '2026-07-12T09:30:00.000Z'
                    };
                    workspace.medical.unshift(row);
                    workspaceOperations.push('medical-create');
                    return { success: true, data: { ...row } };
                }
                if (method === 'PATCH') {
                    const row = workspace.medical.find(item => Number(item.id) === Number(itemId));
                    if (!row || row.status === 'revoked') return { success: false, error: 'missing active medical book' };
                    const body = options.body || {};
                    if (body.status === 'revoked') {
                        row.status = 'revoked';
                        workspaceOperations.push('medical-revoke');
                        return { success: true, data: { ...row } };
                    }
                    Object.assign(row, body);
                    row.status = row.expires_at && row.expires_at < '2026-07-28' ? 'expired' : 'active';
                    row.document_title = workspace.documents.find(item => Number(item.id) === Number(row.document_id))?.title || null;
                    workspaceOperations.push('medical-update');
                    return { success: true, data: { ...row } };
                }
            }
            if (workspaceSection === 'resources') {
                if (method === 'GET') {
                    const view = new URLSearchParams(requestPath.split('?')[1] || '').get('view');
                    const rows = workspace.resources.filter(row => requestPath.includes('include_returned=true')
                        || view === 'all'
                        || (view === 'history' ? ['returned', 'lost', 'written_off'].includes(row.status) : row.status === 'issued'));
                    return { success: true, data: copyWorkspaceRows(rows) };
                }
                if (method === 'POST') {
                    const body = options.body || {};
                    const row = {
                        id: nextWorkspaceId++,
                        ...body,
                        status: 'issued',
                        issued_by: 'QA HR',
                        issued_at: '2026-07-12',
                        warehouse_stock_name: body.resource_kind === 'warehouse_stock' ? 'QA Warehouse Item' : null,
                        costume_name: body.resource_kind === 'costume' ? 'QA Costume' : null,
                        warehouse_issue_movement_id: body.resource_kind === 'warehouse_stock' ? 900 + nextWorkspaceId : null,
                        warehouse_return_movement_id: null
                    };
                    workspace.resources.unshift(row);
                    workspaceOperations.push('resource-issue:' + row.resource_kind);
                    return { success: true, data: { ...row } };
                }
                if (method === 'PUT' && ['/return', '/status'].includes(returnSuffix)) {
                    const row = workspace.resources.find(item => Number(item.id) === Number(itemId));
                    if (!row) return { success: false, error: 'missing resource assignment' };
                    const status = returnSuffix === '/return' ? 'returned' : String(options.body?.status || '');
                    if (row.status === status) return { success: true, data: { ...row }, idempotent: true };
                    if (row.status !== 'issued') return { success: false, error: 'resource already closed' };
                    row.status = status;
                    row.returned_by = 'QA HR';
                    row.returned_at = '2026-07-13';
                    if (status === 'returned' && row.resource_kind === 'warehouse_stock') row.warehouse_return_movement_id = 990 + Number(row.id);
                    workspaceOperations.push('resource-' + status.replace('_off', '-off'));
                    return { success: true, data: { ...row }, idempotent: false };
                }
            }
            return { success: false, error: 'unsupported workspace request' };
        }
        if (String(path).includes('/resource-options')) {
            if (shouldFailWorkspaceRequest(requestPath)) return { success: false, error: 'simulated resource options failure' };
            const kind = requestPath.includes('kind=costume') ? 'costume' : 'warehouse_stock';
            const label = kind === 'costume' ? 'QA Costume' : 'QA Warehouse Item';
            return { success: true, data: [{ id: kind + '-qa', label, subtitle: 'QA available' }] };
        }
        if (String(path).includes('/offboarding') && String(options?.method || 'GET').toUpperCase() === 'POST') {
            offboardingSubmissions.push({ path: requestPath, body: { ...(options.body || {}) } });
            workspaceOperations.push('offboarding-complete');
            const staff = staffProfiles.get(Number(requestPath.split('/')[2]));
            Object.assign(staff, {
                is_active: false,
                offboarding_completed: true,
                hr_pool_status: options.body.target_pool_status,
                termination_date: options.body.effective_date,
                termination_reason: options.body.reason
            });
            return { success: true, staff: { ...staff }, open_resource_count: 0, disabled_accounts: 0 };
        }
        if (String(path).includes('/offboarding-readiness') || String(path).includes('/offboarding')) {
            return holdLazyTabLoads ? deferredLazyTab(requestPath) : lazyTabResponse(requestPath);
        }
        if (String(path).includes('/role-assignments')) return { success: true, data: [] };
        if (String(path).includes('/shift-preferences')) return { success: true, data: [] };
        if (String(path).includes('/payroll-profiles?include_archived=true')) return { success: true, data: payrollProfiles.map(profile => ({ ...profile })) };
        if (String(path).includes('/payroll-profile-assignments?include_past=true')) {
            const staffId = Number(String(path).match(/\/staff\/(\d+)\/payroll-profile-assignments/)?.[1] || 0);
            return { success: true, data: { staff: { id: staffId, name: staffProfiles.get(staffId)?.name || 'QA staff' }, assignments: payrollAssignments } };
        }
        if (String(path).includes('/payroll-scheme')) return { success: true, data: { fallback_hourly_rate: 100, fallback_rate_unit: 'hour' } };
        if (String(path).includes('/salary?')) {
            return {
                success: true,
                data: [{
                    staff_id: Number(activeEditStaffId()),
                    staffId: Number(activeEditStaffId()),
                    staff_name: 'QA payroll staff',
                    days_worked: 1,
                    hours_worked: 2,
                    planned_days: 1,
                    base_salary: 300,
                    overtime_pay: 0,
                    total_salary: 300,
                    profession_rate_summary: [{
                        profession_key: 'animator',
                        work_date: '2026-07-18',
                        rate: 150,
                        rate_unit: 'hour',
                        hours: 2,
                        amount: 300,
                        rate_source: 'payroll_profile.default.default_rate',
                        profile_id: 901,
                        profile_title: 'QA Animator Base',
                        profile_version_id: 9011,
                        applied_rule: 'default_rate',
                        formula: '2h × 150'
                    }]
                }]
            };
        }
        return { success: true, data: [] };
    };

    window.apiFetchWithAuthRetry = async requestPath => {
        if (String(requestPath).includes('/documents/') && String(requestPath).includes('/preview')) {
            if (shouldFailWorkspaceRequest(requestPath)) {
                return { ok: false, json: async () => ({ error: 'simulated document preview failure' }) };
            }
            workspaceOperations.push('document-preview');
            return {
                ok: true,
                blob: async () => new Blob(['QA image'], { type: 'image/png' })
            };
        }
        if (String(requestPath).includes('/documents/') && String(requestPath).includes('/download')) {
            workspaceOperations.push('document-download');
            return {
                ok: true,
                blob: async () => new Blob(['QA document'], { type: 'text/plain' })
            };
        }
        return { ok: false, json: async () => ({ error: 'unexpected document request' }) };
    };
    window.finishBlobDownload = (_blob, filename) => {
        downloads.push(String(filename || 'staff-document'));
        return null;
    };

    const productionConfirmModal = confirmModal;
    const productionLoadTeam = loadTeam;
    loadTeam = async () => filterAndRenderTeam();

    window.__hrTeamBrowserSmoke = {
        setup({ dark = false } = {}) {
            setupDom();
            window.__notifications.length = 0;
            showNotification = (message, type = 'info') => window.__notifications.push({ message, type });
            requestCounts.clear();
            teamFeedQueue = [];
            resolvePendingTeamFeed = null;
            loadTeam = async () => filterAndRenderTeam();
            pendingHistory.clear();
            holdHistoryLoads = false;
            pendingLazyTabs.clear();
            holdLazyTabLoads = false;
            pendingStaffUpdates.length = 0;
            staffUpdates.length = 0;
            holdStaffUpdates = false;
            failNextStaffUpdate = false;
            failNextProfileRead = false;
            resetWorkspace();
            document.body.classList.toggle('dark-mode', Boolean(dark));
            teamStaff = Array.from(staffProfiles.values()).map(item => ({ is_active: true, hr_pool_status: 'core', ...item }));
            teamLoadState = { status: 'success', context: teamAccessContext(), message: '', workflows: { documents: true, move: true } };
            activePeopleBucket = 'workers';
            pendingPeopleBucket = null;
            filterAndRenderTeam();
            const search = document.getElementById('teamSearch');
            if (search) search.oninput = filterAndRenderTeam;
        },
        render: filterAndRenderTeam,
        useRealTeamLoader() { loadTeam = productionLoadTeam; },
        setTeamFeed(responses) { teamFeedQueue = responses.slice(); },
        resolveTeamFeed(response) {
            const resolve = resolvePendingTeamFeed;
            resolvePendingTeamFeed = null;
            if (resolve) resolve(response);
        },
        setBusinessContext(context) {
            AppState.currentUser = { ...AppState.currentUser, activeBusinessContext: context };
            window.dispatchEvent(new Event('crmBusinessContextChanged'));
        },
        setBucket: bucket => window.setPeopleBucket(bucket),
        activateBucket: bucket => activateHrTab('team', { bucket, updateHash: true }),
        async navigateHash(bucket) {
            window.location.hash = '#' + bucket;
            const target = getInitialHrTab();
            await activateHrTab(target, { updateHash: false });
        },
        search(value) {
            document.getElementById('teamSearch').value = value;
            filterAndRenderTeam();
        },
        searchValue: () => document.getElementById('teamSearch').value,
        activeBucket: () => activePeopleBucket,
        classifications: () => teamStaff.map(staff => String(staff.id) + ':' + bucketForStaff(staff)),
        visibleBuckets: () => visiblePeopleBuckets().map(bucket => bucket.id),
        normalizeBucket: bucket => normalizeVisiblePeopleBucket(bucket),
        setRoleVisibility(role, bucketIds) {
            const allowed = new Set(bucketIds);
            AppState.currentUser = { ...AppState.currentUser, role };
            window.HrTeamBucketAccess = {
                canSeeBucket: (bucket, user) => user?.role === role ? allowed.has(bucket) : true,
                canManage: () => false
            };
            activePeopleBucket = normalizeVisiblePeopleBucket(activePeopleBucket);
            pendingPeopleBucket = null;
            filterAndRenderTeam();
        },
        resetRoleVisibility() {
            window.HrTeamBucketAccess = null;
            AppState.currentUser = { ...AppState.currentUser, role: 'creator' };
            activePeopleBucket = 'workers';
            pendingPeopleBucket = null;
            document.getElementById('teamSearch').value = '';
            filterAndRenderTeam();
        },
        open: id => openStaffEdit(id),
        openTab: tab => activateStaffProfileTab(tab),
        startTab(tab) {
            activateStaffProfileTab(tab).catch(err => { window.__tabError = err.message; });
        },
        requestCount(fragment) {
            return Array.from(requestCounts.entries())
                .filter(([requestPath]) => requestPath.includes(String(fragment)))
                .reduce((total, [, count]) => total + Number(count || 0), 0);
        },
        exactRequestCount: path => Number(requestCounts.get(path) || 0),
        renderTodayProfileAction({ context = 'event_genix', mode = 'single', staffView = true, linked = true, recovery = true } = {}) {
            AppState.currentUser = { ...AppState.currentUser, activeBusinessContext: context };
            window.__staffViewAllowed = staffView;
            window.__todayScopeMode = mode;
            todayData = recovery ? { todayAccess: { readOnly: true, businessContext: 'event_genix' } } : {};
            window.getLegacyBusinessSurfaceAvailability = surface => ({ available: surface === 'staff'
                && !recovery && mode === 'single' && context === 'event_genix' });
            window.getLegacyBusinessSurfaceContextKey = surface => JSON.stringify([
                surface, AppState.currentUser.id, AppState.currentUser.role, context, mode, recovery
            ]);
            _staffLinkCache = linked ? [{ id: 1, user_id: 301 }] : [];
            _staffLinkCacheContext = getStaffLinksContextKey();
            // The Today profile entry lives in the row «⋯» menu; render the same target as a fixture button.
            const fixture = document.getElementById('todayActionFixture');
            fixture.replaceChildren();
            const target = todayProfileActionTarget(1);
            if (target) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'hr-today-row-action--profile';
                button.dataset.profileTarget = target.label;
                button.setAttribute('aria-label', target.label + ': QA Today Worker');
                button.onclick = () => target.run();
                fixture.appendChild(button);
            }
        },
        failNextProfileRead() { failNextProfileRead = true; },
        workspaceOperations: () => workspaceOperations.slice(),
        downloads: () => downloads.slice(),
        offboardingSubmissions: () => offboardingSubmissions.map(item => ({ path: item.path, body: { ...item.body } })),
        allowOffboardingAccountDisable() {
            staffOffboardingReadiness = { ...staffOffboardingReadiness, disable_available: true, disable_blockers: [] };
            updateStaffOffboardingActionState();
        },
        notifications: () => window.__notifications.map(item => ({ ...item })),
        disableConfirmationImplementation() { confirmModal = undefined; },
        restoreConfirmationImplementation() { confirmModal = productionConfirmModal; },
        failNextWorkspaceRequest(fragment) {
            failNextWorkspaceRequest = String(fragment || '');
        },
        close: () => closeHrEditableModal('staffEditModal'),
        seedPayrollConditions() {
            const makeVersion = (id, unit, rate, from, to = null) => ({ id, versionNumber: 1, rateUnit: unit, defaultRate: rate, effectiveFrom: from, effectiveTo: to, dayRates: [] });
            const makeProfile = (id, key, title, unit, rate) => ({ id, professionKey: key, title, profileKind: 'shared', status: 'active', isDefaultForProfession: true,
                versions: [makeVersion(id * 10, unit, rate, '2026-01-01')] });
            payrollProfiles.splice(0, payrollProfiles.length,
                makeProfile(901, 'animator', 'QA Monthly Base', 'month', 30000),
                makeProfile(902, 'barista', 'QA Hourly Addition', 'hour', 180),
                makeProfile(903, 'waiter', 'QA Per Attendance', 'day', 1200),
                { id: 904, professionKey: 'animator', title: 'QA Future Personal', profileKind: 'personal', ownerStaffId: 1, status: 'active',
                    versions: [makeVersion(9040, 'month', 35000, '2026-12-01')] });
            payrollAssignments.push({ id: 100, professionKey: 'animator', profileId: 904, assignmentKind: 'explicit', effectiveFrom: '2026-12-01', effectiveTo: null });
            hrProfessions.push({ key: 'barista', title: 'Бариста', is_active: true }, { key: 'waiter', title: 'Офіціант', is_active: true });
            Object.assign(staffProfiles.get(1), { role_type: 'animator', secondary_professions: ['barista', 'waiter'], hourly_rate: 30000, rate_unit: 'month' });
        },
        seedProfessionRates() {
            const profile = staffProfiles.get(1);
            hrProfessions.push({ key: 'barista', title: 'Бариста', is_active: true });
            profile.secondary_professions = ['barista'];
            profile.profession_rates = [{ profession_key: 'animator', hourly_rate: 180 }, { profession_key: 'barista', hourly_rate: 120 }];
        },
        savedProfessionRates: () => staffProfiles.get(1).profession_rates,
        staffUpdates: () => staffUpdates.map(item => ({ path: item.path, body: { ...item.body } })),
        seedStaffNameParts() {
            Object.assign(staffProfiles.get(1), { name: 'Ван Гут Жан П’єр', family_name: 'Ван Гут', given_name: 'Жан П’єр' });
        },
        enableStaffUpdateHold() { holdStaffUpdates = true; },
        failNextStaffUpdate() { failNextStaffUpdate = true; },
        resolveStaffUpdates() {
            while (pendingStaffUpdates.length) {
                const pending = pendingStaffUpdates.shift();
                pending.resolve(staffUpdateResponse(pending.id, pending.body));
            }
            holdStaffUpdates = false;
        },
        activeId: activeEditStaffId,
        enableProfileHold() {
            holdProfileLoads = true;
            pendingProfiles.clear();
        },
        startRapidOpen() {
            rapidProfileOpens = Promise.all([1, 2, 3].map(id => openStaffEdit(id)));
            rapidProfileOpens.catch(err => { window.__rapidError = err.message; });
        },
        hasPendingProfiles(ids) {
            return ids.every(id => pendingProfiles.has(id));
        },
        waitForRapidOpens() {
            return rapidProfileOpens;
        },
        resolveProfile(id) {
            const pending = pendingProfiles.get(Number(id));
            if (pending) pending.resolve(profileResponse(id));
        },
        releaseProfileHold() {
            holdProfileLoads = false;
        },
        enableHistoryHold() {
            holdHistoryLoads = true;
            pendingHistory.clear();
        },
        resolveHistory(id) {
            const pending = pendingHistory.get(Number(id));
            if (pending) pending.resolve(historyResponse(id));
        },
        releaseHistoryHold() {
            holdHistoryLoads = false;
        },
        enableLazyTabHold() {
            holdLazyTabLoads = true;
            pendingLazyTabs.clear();
        },
        resolveLazyTab(fragment) {
            Array.from(pendingLazyTabs.entries())
                .filter(([requestPath]) => requestPath.includes(String(fragment)))
                .forEach(([requestPath, pending]) => {
                    pending.resolve(lazyTabResponse(requestPath));
                    pendingLazyTabs.delete(requestPath);
                });
        },
        releaseLazyTabHold() {
            holdLazyTabLoads = false;
        }
    };
})();
`;

async function installHarness(page, options = {}) {
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${CSS_BUNDLE}</style></head><body data-page-group="hr"></body></html>`);
    await page.evaluate(({ modal, team }) => {
        window.__hrTeamBrowserModalMarkup = modal;
        window.__hrTeamBrowserTeamMarkup = team;
        try { localStorage.removeItem('eventgenix:hr-team-view'); } catch {}
    }, { modal: STAFF_EDIT_MODAL_HTML, team: TEAM_TAB_HTML });
    await page.evaluate(() => {
        window.AppState = { currentUser: { id: 1, role: 'creator', name: 'QA Creator', activeBusinessContext: 'event_genix' } };
        window.__staffViewAllowed = true;
        window.__todayScopeMode = 'single';
        window.resolveCapability = (_user, capability) => ({ allowed: capability === 'hr.staff.view' ? window.__staffViewAllowed : Boolean(capability) });
        window.getCrmBusinessScope = user => ({ mode: window.__todayScopeMode, activeContext: user?.activeBusinessContext });
        window.openStaffProfile = () => { throw new Error('Today recovery must not open the account profile'); };
        window.__notifications = [];
        window.showNotification = (message, type = 'info') => window.__notifications.push({ message, type });
        window.requestAnimationFrame = callback => window.setTimeout(callback, 0);
        window.HrPulseSwitcher = {
            items: () => [],
            renderTab(item, options = {}) {
                const attrs = options.attrs?.(item) || {};
                const attrText = Object.entries(attrs)
                    .filter(([, value]) => value)
                    .map(([name, value]) => `${name}="${value}"`)
                    .join(' ');
                const count = item.bucket ? `<span data-nav-count="${item.bucket}">0</span>` : '';
                return `<button type="button" class="${options.className || ''}" ${attrText}>${item.label || ''}${count}</button>`;
            }
        };
        window.__originalReplaceState = history.replaceState.bind(history);
        history.replaceState = (state, title, url) => {
            window.__lastReplaceStateUrl = String(url || '');
            try {
                window.__originalReplaceState(state, title, url);
            } catch {}
        };
        window.__originalAddEventListener = document.addEventListener.bind(document);
        document.addEventListener = (type, listener, listenerOptions) => {
            if (type === 'DOMContentLoaded') return undefined;
            return window.__originalAddEventListener(type, listener, listenerOptions);
        };
    });
    await page.addScriptTag({ content: UI_CODE });
    for (const content of HR_SCRIPTS) await page.addScriptTag({ content });
    await page.evaluate(() => {
        document.addEventListener = window.__originalAddEventListener;
    });
    await page.addScriptTag({ content: HARNESS_CODE });
    await page.evaluate(setupOptions => window.__hrTeamBrowserSmoke.setup(setupOptions), options);
}

function cardNames(page) {
    return page.locator('#teamGrid .hr-team-name').allTextContents().then(rows => rows.map(text => text.trim()));
}

const TEAM_SECTIONS = [
    { bucket: 'workers', title: 'Працівники', ownName: 'QA Codex Schedule Replacement' },
    { bucket: 'interns', title: 'Стажери', ownName: 'QA Intern Gamma' },
    { bucket: 'blacklist', title: 'Чорний список', ownName: 'QA Blacklist Delta' },
    { bucket: 'reserve', title: 'Резерв', ownName: 'QA Reserve Beta' },
    { bucket: 'dismissed', title: 'Архів', ownName: 'QA Dismissed Epsilon' }
];

async function assertPressedBucket(page, bucket, message) {
    for (const candidate of TEAM_SECTIONS) {
        assert.equal(
            await page.locator(`.hr-tab[data-bucket="${candidate.bucket}"]`).getAttribute('aria-pressed'),
            candidate.bucket === bucket ? 'true' : 'false',
            `${message}: ${bucket} owns the only active aria state`
        );
    }
}

async function assertTeamNavigation(page) {
    assert.deepEqual(await cardNames(page), ['QA Codex Schedule Replacement'], 'active workers bucket renders only worker card');
    assert.equal(await page.locator('#teamGrid .hr-team-card').count(), 1, 'closed bucket cards are not left in DOM');
    assert.equal(await page.locator('.hr-tab[data-bucket="workers"]').getAttribute('aria-pressed'), 'true', 'workers nav has active aria state');
    assert.equal(await page.locator('.hr-tab[data-bucket="reserve"]').getAttribute('aria-pressed'), 'false', 'reserve nav has inactive aria state');
    assert.equal(await page.locator('#teamArchiveSearch').count(), 0, 'dismissed search does not expose an archive checkbox');

    // TEAM-018: search covers the whole team from any section and names the section of each person.
    const search = page.locator('#teamSearch');
    for (const current of TEAM_SECTIONS) {
        await page.evaluate(bucket => window.__hrTeamBrowserSmoke.setBucket(bucket), current.bucket);
        for (const target of TEAM_SECTIONS) {
            await search.fill(target.ownName);
            assert.deepEqual(await cardNames(page), [target.ownName], `${current.bucket} finds ${target.bucket} across the team`);
            assert.equal(await page.locator('#teamGrid').getAttribute('data-people-mode'), 'search');
            const row = page.locator('#teamGrid .hr-team-card').first();
            assert.equal(await row.getAttribute('data-card-bucket'), target.bucket, 'search row keeps its section');
            assert.match(await row.locator('.hr-team-status').textContent(), new RegExp(target.title), 'search row names its section');
            assert.equal((await page.locator('#teamFilterInfo').textContent())?.trim(), 'Знайдено по всій команді: 1');
            await assertPressedBucket(page, current.bucket, 'search keeps the section highlight');
        }
        await search.fill('Немає такої людини');
        assert.deepEqual(await cardNames(page), []);
        assert.equal((await page.locator('#teamGrid .hr-people-empty-title').textContent())?.trim(), 'Нічого не знайдено');
        assert.equal(await page.locator('#teamFilterReset').isVisible(), true, 'reset is offered while a query is active');
        await page.locator('#teamGrid [data-team-reset]').click();
        assert.equal(await search.inputValue(), '', 'reset clears the query');
        assert.equal(await page.locator('#teamGrid').getAttribute('data-people-mode'), 'bucket');
        assert.deepEqual(await cardNames(page), [current.ownName], `${current.bucket} returns to its own list after reset`);
        assert.equal(await page.locator('#teamFilterReset').isVisible(), false);
    }

    // Filters: profession, structure node and «Проблеми» use the same signals as «Увага».
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('workers'));
    await page.locator('#teamFilterIssue').selectOption('__any');
    assert.deepEqual(await cardNames(page), [], 'a complete worker has no issues');
    assert.equal((await page.locator('#teamFilterInfo').textContent())?.trim(), 'Працівники: 0 з 1');
    assert.equal(await page.locator('#teamGrid [data-team-reset]').count(), 1, 'filtered-out state offers reset');
    await page.locator('#teamFilterReset').click();
    assert.equal(await page.locator('#teamFilterIssue').inputValue(), '');
    assert.deepEqual(await cardNames(page), ['QA Codex Schedule Replacement']);
    // Team list signals from GET /api/hr/staff: nearest shift under the status, expiring documents in «Увага».
    assert.match(await page.locator('.hr-team-card[data-staff-id="1"] .hr-team-status').textContent(), /Зміна: пн, 14\.12 · 11:00/);
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('interns'));
    await page.locator('#teamFilterIssue').selectOption('documents');
    assert.deepEqual(await cardNames(page), ['QA Intern Gamma'], 'expiring documents are a «Проблеми» signal');
    assert.match(await page.locator('.hr-team-card[data-staff-id="3"] .hr-team-attention').getAttribute('aria-label'), /Документи спливають або прострочені: 2/);
    await page.locator('#teamFilterReset').click();
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('workers'));
    await search.fill('QA');
    await page.locator('#teamFilterProfession').selectOption('animator');
    assert.deepEqual(await cardNames(page), ['QA Codex Schedule Replacement', 'QA Blacklist Delta', 'QA Dismissed Epsilon']);
    await page.locator('#teamFilterIssue').selectOption('crm');
    assert.deepEqual(await cardNames(page), ['QA Blacklist Delta'], 'archived people carry no issues');
    await page.locator('#teamFilterIssue').selectOption('');
    await page.locator('#teamFilterProfession').selectOption('');
    await page.locator('#teamFilterNode').selectOption('id:tech');
    assert.deepEqual(await cardNames(page), ['QA Reserve Beta']);
    await page.locator('#teamFilterNode').selectOption('__none');
    assert.deepEqual(await cardNames(page), ['QA Blacklist Delta', 'QA Dismissed Epsilon']);
    await page.locator('#teamFilterReset').click();
    assert.equal(await search.inputValue(), '');

    // «Увага»: one marker that sums the missing things; training and onboarding open from it.
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('reserve'));
    const reserveRow = page.locator('.hr-team-card[data-staff-id="2"]');
    const attention = reserveRow.locator('.hr-team-attention');
    assert.equal((await attention.locator('.ht-attention').textContent()).trim(), '2');
    assert.equal(await attention.getAttribute('aria-label'), 'Увага: Немає Face ID, Навчання: 0 з 3');
    assert.equal(await page.locator('.hr-team-card[data-staff-id="2"] .hr-team-training-compact, .hr-team-onboarding-compact').count(), 0, 'no training widgets in rows');
    await attention.click();
    const popover = page.locator('#hrTeamAttention2');
    await popover.waitFor({ state: 'visible' });
    assert.deepEqual((await popover.locator('li').allTextContents()).map(text => text.trim()), ['Немає Face ID', 'Навчання: 0 з 3']);
    await popover.getByRole('button', { name: 'Навчання', exact: true }).click();
    await page.locator('#staffTrainingReadinessOverlay').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#staffTrainingReadinessOverlay .candidate-detail-close svg').count(), 1, 'close icon comes from HrTeamUi');
    await page.evaluate(() => closeStaffTrainingReadinessModal());
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('workers'));
    assert.equal(await page.locator('.hr-team-card[data-staff-id="1"] .hr-team-attention').count(), 0, 'nothing missing, no marker');

    // TEAM-019: QA fixtures in the archive are hidden by default; nothing is deleted. Archive sorts by end date.
    await page.evaluate(() => {
        teamStaff.push(
            { id: 6, name: 'baqa-fixture archive', role_type: 'animator', is_active: false, hr_pool_status: 'core', termination_date: '2026-01-01' },
            { id: 7, name: 'QA Archive Late', role_type: 'animator', is_active: false, hr_pool_status: 'core', termination_date: '2026-11-01' }
        );
        window.__hrTeamBrowserSmoke.setBucket('dismissed');
    });
    assert.deepEqual(await cardNames(page), ['QA Archive Late', 'QA Dismissed Epsilon'], 'archive sorts by end date, fixtures hidden');
    assert.equal(await page.locator('[data-nav-count="dismissed"]').textContent(), '2');
    assert.equal(await page.locator('#teamFixturesToggle').isVisible(), true);
    assert.equal((await page.locator('#teamFixturesCount').textContent()).trim(), '(1)');
    await page.locator('#teamShowFixtures').check();
    assert.deepEqual(await cardNames(page), ['QA Archive Late', 'baqa-fixture archive', 'QA Dismissed Epsilon']);
    assert.match(await page.locator('.hr-team-card[data-staff-id="7"] .hr-team-status').textContent(), /з 01\.11\.2026/);
    await page.locator('#teamShowFixtures').uncheck();
    await page.evaluate(() => {
        teamStaff = teamStaff.filter(item => item.id < 6);
        window.__hrTeamBrowserSmoke.setBucket('workers');
    });

    // View switch is remembered. The harness page (about:blank) has no storage, so a Map stands in for it.
    await page.evaluate(() => {
        const store = new Map();
        Object.defineProperty(window, 'localStorage', { configurable: true, value: {
            getItem: key => (store.has(key) ? store.get(key) : null),
            setItem: (key, value) => store.set(key, String(value)),
            removeItem: key => store.delete(key)
        } });
    });
    await page.getByRole('button', { name: 'Картки', exact: true }).click();
    assert.equal(await page.locator('#teamGrid').getAttribute('data-team-view'), 'cards');
    assert.equal(await page.evaluate(() => localStorage.getItem('eventgenix:hr-team-view')), 'cards');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('reserve'));
    assert.equal(await page.locator('#teamGrid').getAttribute('data-team-view'), 'cards');
    assert.equal(await page.getByRole('button', { name: 'Картки', exact: true }).getAttribute('aria-pressed'), 'true');
    await page.evaluate(() => { teamListViewFallback = 'list'; window.__hrTeamBrowserSmoke.setBucket('reserve'); });
    assert.equal(await page.locator('#teamGrid').getAttribute('data-team-view'), 'cards', 'the stored choice wins over the in-memory default');
    await page.getByRole('button', { name: 'Список', exact: true }).click();
    assert.equal(await page.locator('#teamGrid').getAttribute('data-team-view'), 'list');
    assert.equal(await page.evaluate(() => localStorage.getItem('eventgenix:hr-team-view')), 'list');

    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('workers'));
    await search.fill('QA Codex Schedule Replacement');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('reserve'));
    assert.equal(await search.inputValue(), '', 'search input clears before rendering a different bucket');
    assert.equal(await page.locator('#teamGrid').getAttribute('data-people-mode'), 'bucket');
    assert.deepEqual(await cardNames(page), ['QA Reserve Beta']);
    assert.equal(await page.locator('.hr-tab[data-bucket="reserve"]').getAttribute('aria-pressed'), 'true');
    assert.match(await page.evaluate(() => window.__lastReplaceStateUrl || ''), /#reserve$/, 'bucket navigation writes the canonical reserve hash');

    await search.fill('QA Reserve Beta');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('reserve'));
    assert.equal(await search.inputValue(), 'QA Reserve Beta', 'reselecting the active category keeps the query');
    assert.deepEqual(await cardNames(page), ['QA Reserve Beta']);

    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('workers'));
    await search.fill('QA Codex Schedule Replacement');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.activateBucket('blacklist'));
    assert.equal(await search.inputValue(), '', 'activateHrTab clears the query before rendering a different category');
    assert.deepEqual(await cardNames(page), ['QA Blacklist Delta']);
    assert.equal(await page.locator('.hr-tab[data-bucket="blacklist"]').getAttribute('aria-pressed'), 'true');
    assert.match(await page.evaluate(() => window.__lastReplaceStateUrl || ''), /#blacklist$/);

    await search.fill('QA Blacklist Delta');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.navigateHash('dismissed'));
    assert.equal(await search.inputValue(), '', 'hash navigation clears the query before rendering a different category');
    assert.deepEqual(await cardNames(page), ['QA Dismissed Epsilon']);
    assert.equal(await page.locator('.hr-tab[data-bucket="dismissed"]').getAttribute('aria-pressed'), 'true');
    assert.match(await page.evaluate(() => window.location.hash), /#dismissed$/);

    // TEAM-038: a bare #team keeps the shown section and the hash names it.
    await page.evaluate(() => { window.__lastReplaceStateUrl = ''; });
    await page.evaluate(() => window.__hrTeamBrowserSmoke.navigateHash('team'));
    assert.deepEqual(await cardNames(page), ['QA Dismissed Epsilon']);
    // about:blank cannot change its URL, so the harness records the canonical hash the page asked for.
    assert.match(await page.evaluate(() => window.__lastReplaceStateUrl || ''), /#dismissed$/, 'the hash follows the shown section');
    await assertPressedBucket(page, 'dismissed', 'bare #team');

    const roleVisibility = await page.evaluate(() => {
        const api = window.__hrTeamBrowserSmoke;
        const classifications = api.classifications();
        api.search('');
        api.setRoleVisibility('instructor', ['workers', 'interns']);
        const visibleBuckets = api.visibleBuckets();
        const normalizedHiddenBucket = api.normalizeBucket('blacklist');
        api.setBucket('blacklist');
        api.search('QA Blacklist Delta');
        const result = {
            classifications,
            visibleBuckets,
            normalizedHiddenBucket,
            activeBucket: api.activeBucket(),
            cardNames: Array.from(document.querySelectorAll('#teamGrid .hr-team-name')).map(node => node.textContent.trim()),
            internSearch: (api.search('QA Intern Gamma'), Array.from(document.querySelectorAll('#teamGrid .hr-team-name')).map(node => node.textContent.trim())),
            pressedBucket: document.querySelector('.hr-tab[aria-pressed="true"]')?.dataset.bucket || ''
        };
        api.resetRoleVisibility();
        return result;
    });
    assert.deepEqual(roleVisibility.classifications, ['1:workers', '2:reserve', '3:interns', '4:blacklist', '5:dismissed']);
    assert.deepEqual(roleVisibility.visibleBuckets, ['workers', 'interns']);
    assert.equal(roleVisibility.normalizedHiddenBucket, 'workers');
    assert.equal(roleVisibility.activeBucket, 'workers');
    assert.deepEqual(roleVisibility.cardNames, [], 'restricted role cannot search a hidden bucket');
    assert.deepEqual(roleVisibility.internSearch, ['QA Intern Gamma'], 'restricted role still searches every visible section');
    assert.equal(roleVisibility.pressedBucket, 'workers');
}

async function assertCardLayoutAndOverflow(page, options = {}) {
    const longName = page.locator('.hr-team-card[data-staff-id="1"] .hr-team-name');
    const geometry = await longName.evaluate(el => {
        const card = el.closest('.hr-team-card');
        const open = card.querySelector('.hr-team-open');
        const actions = card.querySelector('.hr-team-card-actions');
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const cardBox = card.getBoundingClientRect();
        const stretch = getComputedStyle(open, '::after');
        return {
            nameHeight: box.height,
            lineHeight: Number.parseFloat(style.lineHeight),
            overflowWrap: style.overflowWrap,
            wordBreak: style.wordBreak,
            nameRight: box.right,
            actionsLeft: actions.getBoundingClientRect().left,
            cardHeight: cardBox.height,
            stretchPosition: stretch.position,
            stretchWidth: Number.parseFloat(stretch.width),
            cardWidth: cardBox.width,
            pageWidth: document.documentElement.scrollWidth,
            viewportWidth: document.documentElement.clientWidth
        };
    });
    assert.ok(geometry.nameHeight <= (geometry.lineHeight * 2) + 1, 'long name uses a controlled two-line clamp');
    assert.equal(geometry.overflowWrap, 'break-word', 'long names wrap at word-safe boundaries');
    assert.equal(geometry.wordBreak, 'normal', 'long names do not use per-character word breaking');
    assert.ok(geometry.nameRight <= geometry.actionsLeft, `the row actions do not cover the name: ${JSON.stringify(geometry)}`);
    assert.ok(geometry.cardHeight >= 44, 'the row is a full touch target');
    assert.equal(geometry.stretchPosition, 'absolute', 'the open action stretches over the whole row');
    assert.ok(Math.abs(geometry.stretchWidth - geometry.cardWidth) <= 2, `the whole row is the click target: ${JSON.stringify(geometry)}`);
    assert.ok(geometry.pageWidth <= geometry.viewportWidth, `no horizontal scroll: ${JSON.stringify(geometry)}`);
    assert.equal(await page.locator('.hr-team-card[data-staff-id="1"]').getByRole('button', { name: /^Відкрити/ }).count(), 0, 'no separate Open button');

    if (options.testOverflow === false) return;

    const trigger = page.locator('.hr-team-card[data-staff-id="1"] .hr-team-overflow-trigger');
    await trigger.focus();
    await page.keyboard.press('Enter');
    const menu = page.locator('.hr-team-card[data-staff-id="1"] [data-team-card-menu]');
    assert.equal(await menu.isVisible(), true, 'overflow menu opens from the keyboard');
    await page.waitForFunction(() => {
        const activeMenu = document.querySelector('.hr-team-card[data-staff-id="1"] [data-team-card-menu]');
        return activeMenu?.contains(document.activeElement);
    });
    assert.equal(await menu.evaluate(el => el.contains(document.activeElement)), true, 'overflow menu moves focus to its first action');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('.hr-team-card[data-staff-id="1"] [data-team-card-menu]')?.hidden === true);
    assert.equal(await menu.isVisible(), false, 'Escape closes the overflow menu');
    assert.equal(await trigger.evaluate(el => document.activeElement === el), true, 'Escape returns focus to the overflow trigger');
}

async function waitForCleanHydration(page, staffId = null) {
    await page.waitForFunction(expectedId => {
        const modal = document.getElementById('staffEditModal');
        return modal
            && modal.style.display !== 'none'
            && modal.getAttribute('aria-hidden') === 'false'
            && modal.dataset.staffProfileHydrating !== 'true'
            && (expectedId === null || document.getElementById('editStaffId')?.value === String(expectedId));
    }, staffId, { timeout: 10000 });
}

async function openProfile(page, staffId = 1) {
    await page.evaluate(id => window.__hrTeamBrowserSmoke.open(id), staffId);
    await waitForCleanHydration(page);
}

// Stream B: five tabs (Профіль · Робота · Оплата · Документи · Історія). At narrow widths
// the tab row is replaced by one select, so switch through whichever control is visible.
async function selectProfileTab(page, tab) {
    await page.waitForFunction(tab => [document.querySelector('[data-staff-profile-tab="' + tab + '"]'), document.getElementById('staffProfileTabSelect')].some(el => el && el.getClientRects().length > 0), tab);
    const button = page.locator(`[data-staff-profile-tab="${tab}"]`);
    if (await button.isVisible()) await button.click();
    else await page.locator('#staffProfileTabSelect').selectOption(tab);
    await page.waitForFunction(expected => document.querySelector(`[data-staff-profile-tab="${expected}"]`)?.getAttribute('aria-selected') === 'true', tab);
}

async function assertExactProfileTabPanels(page) {
    await openProfile(page, 1);
    const expectedOrder = ['main', 'work', 'payroll', 'resources', 'history'];
    const tabOrder = expectedOrder;
    const panelContract = await page.evaluate(() => {
        const body = document.querySelector('#staffEditModal .hr-staff-profile-body');
        const panels = Array.from(body?.children || []).filter(element => element.matches('[data-staff-profile-panel]'));
        return {
            directChildCount: panels.length,
            panels: panels.map(panel => ({
                tab: panel.dataset.staffProfilePanel,
                id: panel.id,
                role: panel.getAttribute('role'),
                labelledBy: panel.getAttribute('aria-labelledby')
            }))
        };
    });
    assert.equal(panelContract.directChildCount, 5, 'real production drawer has exactly five direct tab panels');
    assert.deepEqual(panelContract.panels.map(panel => panel.tab), expectedOrder, 'real production drawer keeps the canonical panel order');
    panelContract.panels.forEach(panel => {
        const tabId = `staffProfileTab${panel.tab.charAt(0).toUpperCase()}${panel.tab.slice(1)}`;
        const panelId = `staffProfilePanel${panel.tab.charAt(0).toUpperCase()}${panel.tab.slice(1)}`;
        assert.equal(panel.id, panelId, `${panel.tab} has its canonical production panel id`);
        assert.equal(panel.role, 'tabpanel', `${panel.tab} has tabpanel semantics`);
        assert.equal(panel.labelledBy, tabId, `${panel.tab} is labelled by its production tab`);
    });

    for (const tab of tabOrder) {
        await selectProfileTab(page, tab);
        await page.waitForFunction(expectedTab => {
            const body = document.querySelector('#staffEditModal .hr-staff-profile-body');
            const visible = Array.from(body?.children || [])
                .filter(element => element.matches('[data-staff-profile-panel]'))
                .filter(panel => !panel.hidden && getComputedStyle(panel).display !== 'none')
                .map(panel => panel.dataset.staffProfilePanel);
            return visible.length === 1 && visible[0] === expectedTab;
        }, tab);
        const visiblePanels = await page.evaluate(() => {
            const body = document.querySelector('#staffEditModal .hr-staff-profile-body');
            return Array.from(body?.children || [])
                .filter(element => element.matches('[data-staff-profile-panel]'))
                .filter(panel => !panel.hidden && getComputedStyle(panel).display !== 'none')
                .map(panel => panel.dataset.staffProfilePanel);
        });
        assert.deepEqual(visiblePanels, [tab], `${tab} exposes exactly its own top-level panel`);
    }
    await page.locator('#editCloseTop').click();
    await page.waitForFunction(() => document.getElementById('staffEditModal')?.style.display === 'none');
}

async function assertDrawerGeometryAndButtonStyles(page, label) {
    const layout = await page.evaluate(() => {
        const modal = document.querySelector('#staffEditModal .hr-staff-profile-modal');
        const header = document.querySelector('.hr-staff-profile-drawer-head');
        const tabRow = document.querySelector('.hr-staff-profile-tabs');
        const tabs = getComputedStyle(tabRow).display === 'none' ? document.querySelector('.hr-staff-profile-tab-select') : tabRow;
        const body = document.querySelector('.hr-staff-profile-body');
        const buttonSelectors = {
            primary: '#editSave',
            secondary: '#editDocumentUpload',
            danger: '#editOffboardingComplete',
            icon: '#editCloseTop'
        };
        const styles = Object.fromEntries(Object.entries(buttonSelectors).map(([kind, selector]) => {
            const element = document.querySelector(selector);
            const computed = getComputedStyle(element);
            const box = element.getBoundingClientRect();
            return [kind, {
                className: element.className,
                minHeight: Number.parseFloat(computed.minHeight),
                width: box.width,
                height: box.height,
                borderRadius: Number.parseFloat(computed.borderRadius),
                borderStyle: computed.borderStyle,
                backgroundImage: computed.backgroundImage,
                backgroundColor: computed.backgroundColor,
                color: computed.color
            }];
        }));
        const modalBox = modal.getBoundingClientRect();
        const headerBox = header.getBoundingClientRect();
        const tabsBox = tabs.getBoundingClientRect();
        const bodyBox = body.getBoundingClientRect();
        return {
            modalBox: { top: modalBox.top, right: modalBox.right, bottom: modalBox.bottom, left: modalBox.left },
            headerBox: { top: headerBox.top, bottom: headerBox.bottom, left: headerBox.left, right: headerBox.right },
            tabsBox: { top: tabsBox.top, bottom: tabsBox.bottom, left: tabsBox.left, right: tabsBox.right },
            bodyBox: { top: bodyBox.top, bottom: bodyBox.bottom, left: bodyBox.left, right: bodyBox.right },
            viewport: { width: window.innerWidth, height: window.innerHeight },
            bodyScrollsVertically: body.scrollHeight >= body.clientHeight,
            bodyHasHorizontalOverflow: body.scrollWidth > body.clientWidth + 1,
            hasPersistentFooter: Boolean(document.querySelector('.hr-staff-profile-bottom-actions')),
            styles
        };
    });
    assert.ok(layout.modalBox.top >= -1 && layout.modalBox.bottom <= layout.viewport.height + 1, `${label}: drawer stays inside the viewport vertically`);
    assert.ok(layout.headerBox.top >= layout.modalBox.top - 1, `${label}: header starts inside the drawer`);
    assert.ok(layout.headerBox.bottom <= layout.tabsBox.top + 1, `${label}: header does not overlap tabs`);
    assert.ok(layout.tabsBox.bottom <= layout.bodyBox.top + 1, `${label}: tabs do not overlap scroll body`);
    assert.ok(layout.bodyBox.bottom <= layout.modalBox.bottom + 1, `${label}: scroll body reaches the drawer bottom without a footer overlay`);
    assert.ok(layout.bodyBox.left >= layout.modalBox.left - 1 && layout.bodyBox.right <= layout.modalBox.right + 1, `${label}: body stays inside the drawer width`);
    assert.equal(layout.bodyHasHorizontalOverflow, false, `${label}: drawer body has no accidental horizontal overflow`);
    assert.equal(layout.hasPersistentFooter, false, `${label}: persistent drawer footer is absent`);

    const { primary, secondary, danger, icon } = layout.styles;
    for (const [kind, style] of Object.entries({ primary, secondary, danger })) {
        assert.ok(style.className.includes('btn-'), `${label}: ${kind} action uses the shared modal button class`);
        assert.ok(style.minHeight >= 44, `${label}: ${kind} action keeps a 44px target`);
        assert.ok(style.borderRadius >= 8 && style.borderStyle === 'solid', `${label}: ${kind} action has explicit modal chrome (${JSON.stringify(style)})`);
        assert.ok(style.backgroundImage !== 'none' || style.backgroundColor !== 'rgba(0, 0, 0, 0)', `${label}: ${kind} action is not a browser-default button`);
    }
    assert.ok(icon.className.includes('hr-staff-profile-close'), `${label}: icon action uses the timeline close pattern`);
    assert.ok(icon.width >= 44 && icon.height >= 44 && icon.borderRadius >= 8, `${label}: icon action retains a 44px hit target and chrome`);

    // The 44x44 audit measures with getBoundingClientRect(); a running entrance
    // animation (fractional translate) made a 44px button read 43.99993px.
    assert.equal(await page.locator('#staffAccountAccessContent').evaluate(el => getComputedStyle(el).animationName), 'none',
        `${label}: the account block does not inherit the tab-body fadeIn`);
    for (const tab of ['main', 'work', 'payroll', 'resources', 'history']) {
        await selectProfileTab(page, tab);
        const targetAudit = await page.evaluate(activeTab => {
            const modal = document.querySelector('#staffEditModal .hr-staff-profile-modal');
            const panel = document.querySelector(`[data-staff-profile-panel="${activeTab}"]`);
            const modalBox = modal.getBoundingClientRect();
            const selector = 'button,a[href],summary,input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]),select,textarea';
            const targets = [document.getElementById('editCloseTop'), document.getElementById('staffCardMenuButton'), document.getElementById('staffProfileTabSelect'), ...document.querySelectorAll('.hr-staff-profile-tabs button, #staffReadinessStrip button, #staffReadinessStrip a'), ...panel.querySelectorAll(selector)]
                .filter((element, index, all) => element && all.indexOf(element) === index)
                .filter(element => {
                    const style = getComputedStyle(element);
                    const box = element.getBoundingClientRect();
                    return style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 && box.height > 0;
                })
                .map(element => {
                    const box = element.getBoundingClientRect();
                    return {
                        id: element.id || element.textContent.trim().slice(0, 40) || element.tagName,
                        width: box.width,
                        height: box.height,
                        left: box.left,
                        right: box.right
                    };
                });
            const panelHasHorizontalOverflow = panel.scrollWidth > panel.clientWidth + 1;
            return { targets, panelHasHorizontalOverflow, modalLeft: modalBox.left, modalRight: modalBox.right };
        }, tab);
        assert.equal(targetAudit.panelHasHorizontalOverflow, false, `${label}/${tab}: active panel has no horizontal clipping`);
        targetAudit.targets.forEach(target => {
            assert.ok(target.width >= 44 && target.height >= 44, `${label}/${tab}: ${target.id} has a 44x44px touch target (${target.width}x${target.height})`);
        });
    }
}

async function assertProfileCleanDirtyAndFocus(page) {
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('workers'));
    await page.locator('.hr-team-card[data-staff-id="1"] .hr-team-open').click();
    await waitForCleanHydration(page);

    const drawerLayout = await page.evaluate(() => {
        const header = document.querySelector('.hr-staff-profile-drawer-head');
        const tabs = document.querySelector('.hr-staff-profile-tabs');
        const body = document.querySelector('.hr-staff-profile-body');
        const close = document.getElementById('editCloseTop');
        const headerBox = header?.getBoundingClientRect();
        const tabsBox = tabs?.getBoundingClientRect();
        const bodyBox = body?.getBoundingClientRect();
        return {
            headerPosition: getComputedStyle(header).position,
            tabsPosition: getComputedStyle(tabs).position,
            bodyOverflowY: getComputedStyle(body).overflowY,
            closeClass: close?.classList.contains('hr-staff-profile-close'),
            closeLabel: close?.getAttribute('aria-label'),
            closeWidth: close?.getBoundingClientRect().width,
            hasPersistentFooter: Boolean(document.querySelector('.hr-staff-profile-bottom-actions')),
            headerBottom: headerBox?.bottom,
            tabsTop: tabsBox?.top,
            tabsBottom: tabsBox?.bottom,
            bodyTop: bodyBox?.top
        };
    });
    assert.equal(drawerLayout.headerPosition, 'static', 'drawer header is a normal flex child');
    assert.equal(drawerLayout.tabsPosition, 'static', 'drawer tabs are a normal flex child');
    assert.equal(drawerLayout.bodyOverflowY, 'auto', 'only the profile body owns vertical scrolling');
    assert.equal(drawerLayout.closeClass, true, 'drawer uses the dedicated profile close pattern');
    assert.equal(drawerLayout.closeLabel, 'Закрити картку працівника', 'drawer close has an accessible label');
    assert.ok(drawerLayout.closeWidth >= 38, 'drawer close preserves the timeline close hit area');
    assert.equal(drawerLayout.hasPersistentFooter, false, 'drawer no longer renders a persistent close footer');
    assert.ok(drawerLayout.headerBottom <= drawerLayout.tabsTop + 1, 'header does not overlap tabs');
    assert.ok(drawerLayout.tabsBottom <= drawerLayout.bodyTop + 1, 'tabs do not overlap the scroll body');

    const lowerContent = await page.evaluate(() => {
        const body = document.querySelector('.hr-staff-profile-body');
        const mainPanel = document.getElementById('staffProfilePanelMain');
        const marker = document.createElement('div');
        marker.dataset.testId = 'profile-lower-content';
        marker.style.height = '1600px';
        marker.style.marginTop = '12px';
        mainPanel.append(marker);
        body.scrollTop = body.scrollHeight;
        const bodyBox = body.getBoundingClientRect();
        const markerBox = marker.getBoundingClientRect();
        return {
            scrollHeight: body.scrollHeight,
            clientHeight: body.clientHeight,
            reachedEnd: body.scrollTop + body.clientHeight >= body.scrollHeight - 1,
            markerBottom: markerBox.bottom,
            bodyBottom: bodyBox.bottom
        };
    });
    assert.ok(lowerContent.scrollHeight > lowerContent.clientHeight, 'long profile content scrolls inside the body');
    assert.equal(lowerContent.reachedEnd, true, 'profile body can reach its lowest content');
    assert.ok(lowerContent.markerBottom <= lowerContent.bodyBottom + 1, 'lowest profile content is not hidden behind a footer');

    await page.locator('#editCloseTop').click();
    await page.waitForFunction(() => document.getElementById('staffEditModal')?.style.display === 'none');
    assert.equal(await page.locator('.confirm-overlay').count(), 0, 'clean close does not ask for discard confirmation');
    assert.equal(await page.locator('.hr-team-card[data-staff-id="1"] .hr-team-open').evaluate(el => document.activeElement === el), true, 'focus returns to source card action');

    await openProfile(page, 1);
    await page.fill('#editPhone', '+380999-dirty');
    await page.locator('#editCloseTop').click();
    await page.waitForFunction(() => document.querySelector('.confirm-overlay .confirm-dialog'));
    assert.equal(await page.locator('#staffEditModal').evaluate(el => el.style.display !== 'none'), true, 'dirty rejected close keeps profile open');
    assert.match(await page.locator('.confirm-overlay .confirm-message').textContent(), /незбережені зміни/i, 'dirty close opens the production discard confirmation');

    await page.locator('.confirm-overlay .confirm-cancel').click();
    assert.equal(await page.locator('#staffEditModal').evaluate(el => el.style.display !== 'none'), true, 'cancelled discard keeps profile open');
    await page.locator('#editCloseTop').click();
    await page.waitForFunction(() => document.querySelector('.confirm-overlay .confirm-ok'));
    await page.locator('.confirm-overlay .confirm-ok').click();
    await page.waitForFunction(() => document.getElementById('staffEditModal')?.style.display === 'none');
    await page.waitForFunction(() => !document.querySelector('.confirm-overlay'));
    assert.equal(await page.locator('.confirm-overlay').count(), 0, 'accepted discard closes the production confirmation');
}

async function assertScopedSavesAndActionStates(page) {
    await openProfile(page, 1);
    const mainSave = page.locator('#editSave');
    assert.equal(await mainSave.evaluate(el => el.classList.contains('hr-staff-action')), true, 'main save uses the modal action contract');
    assert.ok(await mainSave.evaluate(el => el.getBoundingClientRect().height >= 44), 'main save has a 44px target');

    await page.fill('#editPhone', '+380999-main-save');
    await page.evaluate(() => activateStaffProfileTab('work'));
    await page.fill('#editNotes', 'work scope note');
    await page.evaluate(() => activateStaffProfileTab('main'));
    await page.evaluate(() => window.__hrTeamBrowserSmoke.enableStaffUpdateHold());
    const beforeMainSave = await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().length);
    await mainSave.click();
    await page.waitForFunction(expected => window.__hrTeamBrowserSmoke.staffUpdates().length === expected, beforeMainSave + 1);
    await page.evaluate(() => { void document.getElementById('editSave').onclick(); });
    await page.waitForTimeout(25);
    const pendingMainSave = await mainSave.evaluate(el => ({
        disabled: el.disabled,
        busy: el.getAttribute('aria-busy'),
        state: el.dataset.actionState
    }));
    assert.deepEqual(pendingMainSave, { disabled: true, busy: 'true', state: 'loading' }, 'main save exposes a disabled loading state');
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().length), beforeMainSave + 1, 'second main-save trigger does not send a duplicate request');

    const mainPayload = await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().at(-1).body);
    assert.deepEqual(Object.keys(mainPayload), ['phone'], 'main save sends only the changed main-profile field');
    assert.equal(mainPayload.phone, '+380999-main-save');

    await page.fill('#editStaffName', 'Concurrent local name');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.resolveStaffUpdates());
    // A change typed during the save is a new change: the bar counts it instead of
    // showing «Збережено» (TEAM-004).
    await page.waitForFunction(() => document.getElementById('editSave')?.getAttribute('aria-busy') === 'false');
    assert.match(await page.locator('[data-staff-save-bar="main"] [data-save-bar-status]').textContent(), /^1 зміна не збережено$/, 'save bar counts the concurrent edit');
    assert.equal(await page.locator('#staffProfileTabMain').evaluate(el => el.classList.contains('is-dirty')), true, 'successful main save preserves a concurrent same-scope edit');
    assert.equal(await page.locator('#staffProfileTabWork').evaluate(el => el.classList.contains('is-dirty')), true, 'main save keeps independently dirty work fields unsaved');

    await page.waitForFunction(() => !document.getElementById('editSave')?.disabled);
    await mainSave.click();
    await page.waitForFunction(expected => window.__hrTeamBrowserSmoke.staffUpdates().length === expected, beforeMainSave + 2);
    const concurrentPayload = await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().at(-1).body);
    assert.deepEqual(Object.keys(concurrentPayload), ['name'], 'retry sends only the concurrent same-scope field');
    assert.equal(concurrentPayload.name, 'Concurrent local name');
    await page.waitForFunction(() => document.getElementById('editSave')?.dataset.actionState === 'success');
    assert.equal(await page.locator('#staffProfileTabMain').evaluate(el => el.classList.contains('is-dirty')), false, 'retry clears only the confirmed concurrent field');
    assert.match(await page.locator('[data-staff-save-bar="main"] [data-save-bar-status]').textContent(), /^Збережено о \d{2}:\d{2}$/, 'save bar shows a visible saved time');
    assert.match(await page.locator('#teamGrid .hr-team-card[data-staff-id="1"] .hr-team-name').textContent(), /Concurrent local name/, 'the saved name is patched into the list card');
    assert.equal(await mainSave.isDisabled(), true, 'a saved clean tab has nothing more to save');

    await selectProfileTab(page, 'work');
    const beforeWorkSave = await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().length);
    await page.locator('#editSaveWork').click();
    await page.waitForFunction(expected => window.__hrTeamBrowserSmoke.staffUpdates().length === expected, beforeWorkSave + 1);
    const workPayload = await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().at(-1).body);
    assert.deepEqual(Object.keys(workPayload), ['notes'], 'work save includes only the changed work field');
    assert.equal('name' in workPayload, false, 'work save does not resend the name');
    assert.equal('phone' in workPayload, false, 'work save does not resend the phone');
    assert.equal('photo_url' in workPayload, false, 'work save does not resend the photo');
    assert.equal('hourly_rate' in workPayload, false, 'work save does not resend rates');

    await selectProfileTab(page, 'payroll');
    await page.waitForFunction(() => document.querySelector('#editStaffPayrollProfiles')?.textContent.includes('QA Animator Base'));
    const payrollProfilePanel = await page.locator('#editStaffPayrollProfiles').textContent();
    assert.match(payrollProfilePanel, /QA Animator Base/, 'staff payroll tab shows inherited default payroll profile');
    assert.match(payrollProfilePanel, /Будні/, 'staff payroll tab separates weekday rates');
    assert.match(payrollProfilePanel, /Вихідні/, 'staff payroll tab separates weekend rates');
    assert.match(payrollProfilePanel, /Стара ставка 100 ₴\/год не застосовується/, 'staff payroll tab makes profile-only base explicit');
    assert.doesNotMatch(payrollProfilePanel, /\bID \d/, 'payroll summary shows no internal ids');
    assert.equal(await page.locator('[data-staff-payroll-preview]').evaluate(el => el.open), false, 'payroll preview is collapsed by default');
    assert.equal(await page.locator('[data-staff-payroll-legacy]').evaluate(el => el.open), false, 'old rates are collapsed by default');
    await page.locator('[data-staff-payroll-preview] > summary').click();
    assert.equal(await page.locator('#editPayrollProfileSimulator').isVisible(), true, 'staff payroll tab exposes the payroll profile simulator');
    await page.locator('[data-staff-payroll-legacy] > summary').click();
    await page.fill('#editHourlyRate', '145');
    assert.equal(await page.evaluate(() => staffProfileDirtyScopes().includes('roles')), false, 'editing fallback pay does not dirty role assignments');
    const payrollSave = page.locator('#editPayrollSchemeSave');
    assert.equal(await payrollSave.textContent(), 'Зберегти зміни', 'payroll tab uses the shared save bar');
    assert.equal(await page.locator('[data-staff-save-bar="payroll"] .hr-staff-save-bar-hint').textContent(), 'Старі ставки: основна й окремі ставки професій.', 'payroll bar names the fallback fields it saves');
    assert.ok(await payrollSave.evaluate(el => el.getBoundingClientRect().height >= 44), 'payroll save has a 44px target');
    const beforeRatesSave = await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().length);
    await payrollSave.click();
    await page.waitForFunction(expected => window.__hrTeamBrowserSmoke.staffUpdates().length === expected, beforeRatesSave + 1);
    const ratesPayload = await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().at(-1).body);
    assert.deepEqual(Object.keys(ratesPayload).sort(), ['hourly_rate', 'profession_rates', 'rate_unit'], 'payroll rate save sends only rate fields');
    assert.equal(ratesPayload.hourly_rate, 145);

    await selectProfileTab(page, 'main');
    await page.fill('#editPhone', '+380999-error-state');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.failNextStaffUpdate());
    await mainSave.click();
    await page.waitForFunction(() => document.getElementById('editSave')?.dataset.actionState === 'error');
    // The error stays visible on the bar (not only in a toast) and the draft can be retried at once.
    assert.match(await page.locator('[data-staff-save-bar="main"] [data-save-bar-status]').textContent(), /не збережено: simulated staff update failure/, 'failed save shows its error on the save bar');
    assert.equal(await mainSave.isDisabled(), false, 'failed save keeps the dirty draft ready to retry');
    assert.equal(await page.locator('#staffProfileTabMain').evaluate(el => el.classList.contains('is-dirty')), true, 'failed save keeps the main scope dirty');
    const beforeRetry = await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().length);
    await mainSave.click();
    await page.waitForFunction(expected => window.__hrTeamBrowserSmoke.staffUpdates().length === expected, beforeRetry + 1);
    const retryPayload = await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().at(-1).body);
    assert.deepEqual(Object.keys(retryPayload), ['phone'], 'retry preserves the minimal failed-save payload');
    await page.waitForFunction(() => document.getElementById('editSave')?.dataset.actionState === 'success');
    assert.equal(await page.locator('#staffProfileTabMain').evaluate(el => el.classList.contains('is-dirty')), false, 'successful retry clears its own dirty field');
}

// Step 1 save model (TEAM-001…010): free tab switching without autosave, one bar
// per tab, visible saved time, no team reload, honest photo clear and cancel.
async function assertSaveBarModel(page) {
    await openProfile(page, 2);
    await page.evaluate(() => {
        window.__teamReloads = 0;
        const reload = loadTeam;
        loadTeam = async (...args) => { window.__teamReloads += 1; return reload(...args); };
    });
    const updates = () => page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().length);
    const teamReads = () => page.evaluate(() => window.__hrTeamBrowserSmoke.exactRequestCount('/staff'));
    const beforeUpdates = await updates();
    const beforeTeamReads = await teamReads();

    const mainBar = page.locator('[data-staff-save-bar="main"]');
    assert.equal(await page.locator('#editSave').isDisabled(), true, 'clean main tab cannot send an empty save');
    await page.evaluate(() => document.getElementById('editSave').onclick());
    assert.equal(await updates(), beforeUpdates, 'a forced click on a clean bar sends no PUT {}');
    assert.equal(await mainBar.locator('[data-save-bar-status]').textContent(), 'Змін немає');

    await selectProfileTab(page, 'work');
    await page.fill('#editNotes', 'Save bar smoke note');
    assert.match(await page.locator('[data-staff-save-bar="work"] [data-save-bar-status]').textContent(), /^1 зміна не збережено$/);
    await selectProfileTab(page, 'payroll');
    await page.waitForFunction(() => document.getElementById('staffProfileTabPayroll')?.getAttribute('aria-selected') === 'true');
    assert.equal(await updates(), beforeUpdates, 'switching tabs never saves');
    assert.equal(await page.locator('#staffProfileTabWork').evaluate(el => el.classList.contains('is-dirty')), true, 'the unsaved tab keeps its dot');
    await selectProfileTab(page, 'work');
    await page.waitForFunction(() => document.getElementById('staffProfileTabWork')?.getAttribute('aria-selected') === 'true');
    assert.equal(await page.inputValue('#editNotes'), 'Save bar smoke note', 'the draft stays in the form after switching back');
    await page.locator('#editSaveWork').click();
    await page.waitForFunction(() => document.getElementById('editSaveWork')?.dataset.actionState === 'success');
    assert.match(await page.locator('[data-staff-save-bar="work"] [data-save-bar-status]').textContent(), /^Збережено о \d{2}:\d{2}$/, 'work bar shows the saved time');
    assert.deepEqual(await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().at(-1).body), { notes: 'Save bar smoke note' });
    assert.equal(await updates(), beforeUpdates + 1, 'one save sends one request');
    assert.equal(await page.evaluate(() => window.__teamReloads), 0, 'saving the card does not call loadTeam()');
    assert.equal(await teamReads(), beforeTeamReads, 'saving the card does not refetch the team list');
    assert.ok(await page.evaluate(() => teamStaff.length > 0), 'teamStaff stays populated while the card is open');

    await selectProfileTab(page, 'main');
    const originalPhone = await page.inputValue('#editPhone');
    await page.fill('#editPhone', '+380000000999');
    await page.press('#editPhone', 'Enter');
    await page.waitForFunction(() => document.getElementById('editSave')?.dataset.actionState === 'success');
    assert.deepEqual(await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().at(-1).body), { phone: '+380000000999' }, 'Enter in a text field saves the tab');

    await page.fill('#editPhone', '+380000000111');
    await mainBar.locator('[data-save-bar-cancel]').click();
    assert.equal(await page.inputValue('#editPhone'), '+380000000999', 'cancel restores the last saved value');
    assert.equal(await page.locator('#staffProfileTabMain').evaluate(el => el.classList.contains('is-dirty')), false);
    assert.notEqual(originalPhone, '+380000000111');

    // Stream B: one photo control; the URL field is hidden, so set it as the upload does.
    await page.evaluate(() => { const input = document.getElementById('editPhotoUrl'); input.value = 'https://example.test/qa-photo.jpg'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.locator('#editSave').click();
    await page.waitForFunction(() => document.getElementById('editSave')?.dataset.actionState === 'success');
    const beforeClear = await updates();
    await page.locator('#editPhotoClear').click();
    assert.equal(await page.locator('#editPhotoClear').textContent(), 'Прибрати фото', 'clear photo never claims «Очищено»');
    assert.equal(await page.locator('#editPhotoClearHint').isVisible(), true, 'clear photo explains it applies on save');
    assert.equal(await updates(), beforeClear, 'clear photo alone sends nothing');
    await mainBar.locator('[data-save-bar-cancel]').click();
    assert.equal(await page.inputValue('#editPhotoUrl'), 'https://example.test/qa-photo.jpg');
    assert.equal(await page.locator('#editPhotoClearHint').isVisible(), false);

    await page.fill('#editStaffName', '   ');
    await page.locator('#editSave').click();
    await page.waitForFunction(() => document.getElementById('editSave')?.dataset.actionState === 'error');
    assert.equal(await updates(), beforeClear, 'client validation blocks an empty name before any request');
    assert.equal(await page.locator('#editStaffName').getAttribute('aria-invalid'), 'true', 'invalid field is marked');
    assert.equal(await page.locator('#editStaffNameFieldError').textContent(), 'Заповніть це поле.');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'editStaffName', 'focus moves to the first invalid field');
    await page.fill('#editStaffName', 'Save Bar QA');
    assert.equal(await page.locator('#editStaffNameFieldError').count(), 0, 'editing the field clears its error');
    await mainBar.locator('[data-save-bar-cancel]').click();
    await page.evaluate(() => { loadTeam = async () => filterAndRenderTeam(); });
}

async function assertRapidProfileSwitching(page) {
    await page.evaluate(() => {
        window.__hrTeamBrowserSmoke.enableProfileHold();
        window.__hrTeamBrowserSmoke.startRapidOpen();
    });
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.hasPendingProfiles([1, 2, 3]), null, { timeout: 10000 });
    await page.evaluate(() => window.__hrTeamBrowserSmoke.resolveProfile(3));
    await waitForCleanHydration(page, 3);
    assert.equal(await page.inputValue('#editStaffId'), '3', 'latest rapid-open profile wins');
    assert.match(await page.locator('#editStaffHeaderName').textContent(), /Fresh QA Intern Gamma/, 'latest profile name is shown');
    await page.evaluate(() => {
        window.__hrTeamBrowserSmoke.resolveProfile(1);
        window.__hrTeamBrowserSmoke.resolveProfile(2);
        window.__hrTeamBrowserSmoke.releaseProfileHold();
        return window.__hrTeamBrowserSmoke.waitForRapidOpens();
    });
    assert.equal(await page.inputValue('#editStaffId'), '3', 'stale profile responses do not overwrite current profile');
    assert.match(await page.locator('#editStaffHeaderName').textContent(), /Fresh QA Intern Gamma/, 'stale profile responses preserve the latest name');
}

async function assertHistoryRaceAndLazyTabs(page) {
    await openProfile(page, 4);
    await page.evaluate(() => {
        window.__hrTeamBrowserSmoke.enableHistoryHold();
        window.__hrTeamBrowserSmoke.startTab('history');
    });
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.requestCount('/staff/4/history') === 1);

    await openProfile(page, 5);
    await page.evaluate(() => window.__hrTeamBrowserSmoke.startTab('history'));
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.requestCount('/staff/5/history') === 1);
    await page.evaluate(() => window.__hrTeamBrowserSmoke.resolveHistory(5));
    await page.waitForFunction(() => document.getElementById('editStaffHistory')?.textContent.includes('QA staff 5'));
    await page.evaluate(() => {
        window.__hrTeamBrowserSmoke.resolveHistory(4);
        window.__hrTeamBrowserSmoke.releaseHistoryHold();
    });
    await page.waitForTimeout(50);
    const activeHistoryText = await page.locator('#editStaffHistory').textContent();
    assert.match(activeHistoryText, /QA staff 5/, 'stale history response does not replace the active profile history');
    assert.match(activeHistoryText, /Хто: QA staff 5/, 'history identifies who made the change');
    assert.match(activeHistoryText, /Призначено підміну зміни/, 'history translates schedule replacement actions');
    assert.match(activeHistoryText, /початок зміни/, 'history translates schedule field keys');
    assert.match(activeHistoryText, /Було:\s*10:00/, 'history renders the previous value');
    assert.match(activeHistoryText, /Стало:\s*11:00/, 'history renders the next value');
    assert.doesNotMatch(activeHistoryText, /staff_schedule_replacement_set|shiftStart|professionKey/, 'history does not expose raw internal labels');

    await openProfile(page, 3);
    const historyRequestsBefore = await page.evaluate(() => window.__hrTeamBrowserSmoke.requestCount('/staff/3/history'));
    await page.locator('#staffProfileTabMain').focus();
    await page.keyboard.press('End');
    await page.waitForFunction(() => document.getElementById('staffProfileTabHistory')?.getAttribute('aria-selected') === 'true');
    const historyRequestsAfterFirstOpen = await page.evaluate(() => window.__hrTeamBrowserSmoke.requestCount('/staff/3/history'));
    assert.equal(historyRequestsAfterFirstOpen, historyRequestsBefore + 1, 'history tab loads lazily on first open');
    await page.keyboard.press('Home');
    assert.equal(await page.locator('#staffProfileTabMain').getAttribute('aria-selected'), 'true', 'Home keyboard navigation activates the first profile tab');
    await page.keyboard.press('End');
    assert.equal(await page.locator('#staffProfileTabHistory').getAttribute('aria-selected'), 'true', 'End keyboard navigation activates the last profile tab');
    const historyRequestsAfterReopen = await page.evaluate(() => window.__hrTeamBrowserSmoke.requestCount('/staff/3/history'));
    assert.equal(historyRequestsAfterReopen, historyRequestsAfterFirstOpen, 'reopening a loaded tab does not duplicate its request');
}

async function assertIndependentLazyTabRaces(page) {
    await openProfile(page, 2);
    await page.evaluate(() => {
        window.__hrTeamBrowserSmoke.enableLazyTabHold();
        window.__hrTeamBrowserSmoke.startTab('resources');
    });
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.requestCount('/staff/2/documents') === 1);
    assert.equal(await page.locator('#staffProfileTabResources').getAttribute('aria-busy'), 'true', 'lazy resources tab exposes aria-busy while loading');
    assert.equal(await page.locator('#staffProfilePanelResources').getAttribute('aria-busy'), 'true', 'lazy resources panel exposes aria-busy while loading');
    await page.waitForFunction(() => /Завантажуємо.*Документи/i.test(document.getElementById('staffProfileLiveStatus')?.textContent || ''));
    assert.match(await page.locator('#staffProfileLiveStatus').textContent(), /Завантажуємо.*Документи/i, 'lazy loading is announced through the live status');

    // Ending cooperation is a dialog now (TEAM-016); «Робота» is the second independent lazy tab.
    await page.evaluate(() => window.__hrTeamBrowserSmoke.startTab('work'));
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.requestCount('/staff/2/role-assignments') >= 1);
    await page.waitForFunction(() => !document.getElementById('editStaffRoleAssignments')?.textContent.includes('завантажуються'));

    await page.evaluate(() => {
        window.__hrTeamBrowserSmoke.resolveLazyTab('/documents');
        window.__hrTeamBrowserSmoke.resolveLazyTab('/medical-book');
        window.__hrTeamBrowserSmoke.resolveLazyTab('/resources');
        window.__hrTeamBrowserSmoke.releaseLazyTabHold();
    });
    await page.waitForFunction(() => [
        document.getElementById('editStaffDocuments'),
        document.getElementById('editMedicalBookList'),
        document.getElementById('editStaffResources')
    ].every(root => root && !root.textContent.includes('завантажується')));
    assert.equal(await page.locator('#staffProfileTabResources').getAttribute('aria-busy'), 'false', 'lazy resources tab clears aria-busy after loading');
    assert.equal(await page.locator('#staffProfilePanelResources').getAttribute('aria-busy'), 'false', 'lazy resources panel clears aria-busy after loading');

    const requestsBeforeReopen = await page.evaluate(() => ({
        documents: window.__hrTeamBrowserSmoke.requestCount('/staff/2/documents'),
        roles: window.__hrTeamBrowserSmoke.requestCount('/staff/2/role-assignments')
    }));
    await page.evaluate(() => window.__hrTeamBrowserSmoke.openTab('resources'));
    await page.evaluate(() => window.__hrTeamBrowserSmoke.openTab('work'));
    const requestsAfterReopen = await page.evaluate(() => ({
        documents: window.__hrTeamBrowserSmoke.requestCount('/staff/2/documents'),
        roles: window.__hrTeamBrowserSmoke.requestCount('/staff/2/role-assignments')
    }));
    assert.deepEqual(requestsAfterReopen, requestsBeforeReopen, 'independently loaded lazy tabs remain cached without duplicate requests');
}

// Stream D: each add form stays closed behind its «Додати…» toggle (TEAM-030).
async function openDocsAddForm(page, section) {
    const toggle = page.locator(`[data-docs-add-toggle="${section}"]`);
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    await page.locator(`[data-docs-add="${section}"]`).waitFor({ state: 'visible' });
}

async function assertResourcesWorkspaceStatesAndActions(page) {
    await openProfile(page, 4);
    await page.evaluate(() => {
        const body = document.querySelector('.hr-staff-profile-body');
        const main = document.getElementById('staffProfilePanelMain');
        const marker = document.createElement('div');
        marker.style.height = '1400px';
        main.append(marker);
        body.scrollTop = body.scrollHeight;
        window.__hrTeamBrowserSmoke.failNextWorkspaceRequest('/documents');
    });
    await selectProfileTab(page, 'resources');
    await page.waitForFunction(() => document.getElementById('editStaffDocuments')?.dataset.state === 'error');
    assert.equal(await page.locator('.hr-staff-profile-body').evaluate(el => el.scrollTop), 0, 'opening the resources workspace resets the body scroll position');
    assert.equal(await page.locator('#editStaffDocuments [data-state="error"]').count(), 1, 'document load failure renders a section-specific error state');
    assert.equal(await page.locator('#editStaffDocuments button').count(), 1, 'document load failure exposes a retry action');

    await page.locator('#editStaffDocuments button').click();
    await page.waitForFunction(() => document.getElementById('editStaffDocuments')?.dataset.state === 'ready');
    assert.equal(await page.locator('#editStaffDocuments [data-state="empty"]').count(), 1, 'successful document retry renders the explicit empty state');

    for (const section of ['documents', 'medical', 'resources']) {
        assert.equal(await page.locator(`[data-docs-add="${section}"]`).isHidden(), true, `${section} add form starts closed`);
        assert.equal(await page.locator(`[data-docs-add-toggle="${section}"]`).getAttribute('aria-expanded'), 'false', `${section} toggle reports the closed form`);
    }
    await openDocsAddForm(page, 'medical');
    await openDocsAddForm(page, 'documents');
    await page.fill('#editMedicalNotes', 'independent medical draft');
    await page.fill('#editDocumentTitle', 'QA uploaded scan');
    await page.locator('#editDocumentFile').setInputFiles({
        name: 'qa-upload.png',
        mimeType: 'image/png',
        buffer: await require('sharp')({ create: { width: 2, height: 2, channels: 3, background: '#4080c0' } }).png().toBuffer()
    });
    assert.match(await page.locator('#editDocumentFileStatus').textContent(), /ще не завантажено/);
    await page.evaluate(() => window.__hrTeamBrowserSmoke.failNextWorkspaceRequest('/staff/4/documents'));
    await page.locator('#editDocumentUpload').click();
    await page.waitForFunction(() => document.getElementById('editDocumentUpload')?.dataset.actionState === 'error');
    assert.match(await page.locator('#editStaffDocumentsFeedback').textContent(), /simulated documents write failure/i, 'document upload failure stays inside the documents section');
    assert.match(await page.locator('#editDocumentFileStatus').textContent(), /ще не завантажено/);
    await page.waitForFunction(() => !document.getElementById('editDocumentUpload')?.disabled);
    await page.locator('#editDocumentUpload').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.workspaceOperations().includes('document-upload'));
    await page.waitForFunction(() => document.getElementById('editStaffDocuments')?.textContent.includes('QA uploaded scan'));
    assert.match(await page.locator('#editStaffDocumentsFeedback').textContent(), /додано/i, 'document upload reports a local section result');
    assert.equal(await page.locator('#editDocumentFileStatus').textContent(), '');
    assert.match(await page.locator('#editStaffDocuments').textContent(), /Інше.*PNG.*Активний.*Завантажив: QA HR/s, 'document metadata exposes type, format, status, uploader, and date');
    assert.deepEqual(await page.evaluate(() => staffProfileDirtyScopes()), ['medical'], 'document upload clears only its own scope');
    assert.equal(await page.locator('[data-docs-add="documents"]').isHidden(), true, 'a clean document form closes after a successful upload');
    assert.equal(await page.locator('[data-docs-add="medical"]').isVisible(), true, 'the medical draft form stays open');

    await openDocsAddForm(page, 'documents');
    await page.fill('#editDocumentNotes', 'independent archive-time draft');
    const uploadedDocument = page.locator('#editStaffDocuments .hr-staff-foundation-item').filter({ hasText: 'QA uploaded scan' });

    await page.evaluate(() => window.__hrTeamBrowserSmoke.failNextWorkspaceRequest('/preview'));
    await uploadedDocument.getByRole('button', { name: 'Переглянути' }).click();
    await page.waitForFunction(() => document.getElementById('editStaffDocumentsFeedback')?.textContent.includes('simulated document preview failure'));
    assert.equal(await page.locator('#staffDocumentPreviewOverlay').count(), 0, 'failed preview does not open a stale modal');
    await page.waitForFunction(() => ![...document.querySelectorAll('#editStaffDocuments button')].find(button => button.textContent.includes('Переглянути'))?.disabled);
    await uploadedDocument.getByRole('button', { name: 'Переглянути' }).click();
    await page.waitForFunction(() => document.querySelector('#staffDocumentPreviewOverlay [data-staff-document-preview="image"]'));
    assert.ok(await page.evaluate(() => window.__hrTeamBrowserSmoke.workspaceOperations().includes('document-preview')), 'preview loads through the private guarded endpoint');
    await page.getByRole('button', { name: 'Закрити перегляд' }).click();
    await page.waitForFunction(() => !document.getElementById('staffDocumentPreviewOverlay'));
    await page.waitForFunction(() => {
        const previewButton = [...document.querySelectorAll('#editStaffDocuments button')].find(button => button.textContent.includes('Переглянути'));
        return document.activeElement === previewButton;
    });
    assert.equal(await uploadedDocument.getByRole('button', { name: 'Переглянути' }).evaluate(button => document.activeElement === button), true, 'closing preview restores focus to its trigger');

    await uploadedDocument.getByRole('button', { name: 'Завантажити' }).click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.workspaceOperations().includes('document-download'));
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.downloads().length), 1, 'document download completes through the guarded download flow');

    await page.evaluate(() => window.__hrTeamBrowserSmoke.disableConfirmationImplementation());
    await uploadedDocument.getByRole('button', { name: 'До архіву' }).click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.notifications().some(item => /Підтвердження дії недоступне/.test(item.message)));
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.workspaceOperations().filter(item => item === 'document-archive').length), 0, 'missing confirmation implementation fails closed before archive request');
    assert.equal(await page.locator('#editStaffDocuments .hr-staff-foundation-item').count(), 1, 'fail-closed archive keeps the document visible');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.restoreConfirmationImplementation());

    await uploadedDocument.getByRole('button', { name: 'До архіву' }).click();
    await page.waitForFunction(() => document.querySelector('.confirm-overlay .confirm-dialog'));
    assert.match(await page.locator('.confirm-overlay .confirm-message').textContent(), /Перенести документ до архіву/i, 'archive opens the production confirmation');
    await page.locator('.confirm-overlay .confirm-cancel').click();
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.workspaceOperations().filter(item => item === 'document-archive').length), 0, 'cancelled archive does not send a request');

    await uploadedDocument.getByRole('button', { name: 'До архіву' }).click();
    await page.waitForFunction(() => document.querySelector('.confirm-overlay .confirm-ok'));
    await page.locator('.confirm-overlay .confirm-ok').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.workspaceOperations().includes('document-archive'));
    await page.waitForFunction(() => document.querySelector('#editStaffDocuments [data-state="empty"]'));
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.workspaceOperations().filter(item => item === 'document-archive').length), 1, 'confirmed archive sends exactly one request');
    assert.equal(await page.locator('#editStaffDocuments [data-state="empty"]').count(), 1, 'archiving a document updates the documents subsection');
    assert.deepEqual((await page.evaluate(() => staffProfileDirtyScopes())).sort(), ['documents', 'medical'], 'inline archive preserves document and medical form drafts');
    const dirtyMessage = await page.evaluate(() => staffProfileDirtyMessage('fallback'));
    assert.match(dirtyMessage, /Документи/, 'close warning names the unsaved document scope');
    assert.match(dirtyMessage, /Медкнижка/, 'close warning names the unsaved medical scope');

    await page.evaluate(() => window.__hrTeamBrowserSmoke.failNextWorkspaceRequest('include_archived=true'));
    await page.locator('[data-staff-workspace-view="documents:archive"]').click();
    await page.waitForFunction(() => document.getElementById('editStaffDocuments')?.dataset.state === 'error');
    assert.equal(await page.locator('#editStaffDocuments [data-state="error"] button').count(), 1, 'document archive error exposes its own retry');
    await page.locator('#editStaffDocuments [data-state="error"] button').click();
    await page.waitForFunction(() => document.querySelector('#editStaffDocuments [data-document-status="archived"]'));
    assert.ok(await page.evaluate(() => window.__hrTeamBrowserSmoke.requestCount('/staff/4/documents?include_archived=true') >= 1), 'document archive view requests archived metadata explicitly');
    assert.match(await page.locator('#editStaffDocuments').textContent(), /PNG.*В архіві.*Завантажив: QA HR.*До архіву:/s, 'document archive shows format, status, dates, and audit actor');
    const archivedDocument = page.locator('#editStaffDocuments [data-document-status="archived"]');
    assert.deepEqual(await archivedDocument.getByRole('button').allTextContents(), ['Переглянути', 'Завантажити', 'Відновити'], 'archived previewable document exposes preview, download, and restore');
    await page.evaluate(() => {
        staffDocumentListView = 'active';
        restoreStaffWorkspaceViews();
    });
    assert.equal(await page.locator('[data-staff-workspace-view="documents:archive"]').getAttribute('aria-pressed'), 'true', 'document archive filter restores from session state after reinitialization');

    await page.evaluate(() => window.__hrTeamBrowserSmoke.failNextWorkspaceRequest('/restore'));
    await archivedDocument.getByRole('button', { name: 'Відновити' }).click();
    await page.waitForFunction(() => document.getElementById('editStaffDocumentsFeedback')?.textContent.includes('simulated documents write failure'));
    assert.equal(await page.locator('#editStaffDocuments [data-document-status="archived"]').count(), 1, 'failed restore keeps the archived document visible');
    await page.waitForFunction(() => ![...document.querySelectorAll('#editStaffDocuments button')].find(button => button.textContent.includes('Відновити'))?.disabled);
    await archivedDocument.getByRole('button', { name: 'Відновити' }).click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.workspaceOperations().includes('document-restore'));
    await page.waitForFunction(() => document.querySelector('#editStaffDocuments [data-state="empty"]'));
    assert.match(await page.locator('#editStaffDocumentsFeedback').textContent(), /активного списку/i, 'successful restore reports the result inside the documents section');
    await page.locator('[data-staff-workspace-view="documents:active"]').click();
    await page.waitForFunction(() => document.querySelector('#editStaffDocuments [data-document-status="active"]'));

    await page.fill('#editDocumentTitle', 'QA text fallback');
    await page.locator('#editDocumentFile').setInputFiles({
        name: 'qa-fallback.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('QA download fallback')
    });
    await page.locator('#editDocumentUpload').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.workspaceOperations().filter(item => item === 'document-upload').length === 2);
    await page.waitForFunction(() => document.getElementById('editStaffDocuments')?.textContent.includes('QA text fallback'));
    const fallbackDocument = page.locator('#editStaffDocuments .hr-staff-foundation-item').filter({ hasText: 'QA text fallback' });
    assert.deepEqual(await fallbackDocument.getByRole('button').allTextContents(), ['Завантажити', 'До архіву'], 'TXT keeps download fallback without exposing preview');
    await openDocsAddForm(page, 'documents');
    await page.fill('#editDocumentNotes', 'independent resource retry draft');
    assert.ok(await page.locator('#editMedicalDocumentId option').count() >= 3, 'medical form lists uploaded documents from the same staff card');
    await page.fill('#editMedicalIssuedAt', '2026-07-01');
    await page.fill('#editMedicalExpiresAt', '2027-07-01');
    await page.selectOption('#editMedicalDocumentId', { index: 1 });
    await page.fill('#editMedicalNotes', 'QA initial medical record');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.failNextWorkspaceRequest('/staff/4/medical-book'));
    await page.locator('#editMedicalSave').click();
    await page.waitForFunction(() => document.getElementById('editMedicalSave')?.dataset.actionState === 'error');
    assert.match(await page.locator('#editMedicalBookFeedback').textContent(), /simulated medical-book write failure/i, 'medical create failure stays inside its section');
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.workspaceOperations().filter(item => item === 'medical-create').length), 0, 'failed medical create does not append a row');
    await page.waitForFunction(() => !document.getElementById('editMedicalSave')?.disabled);
    await page.locator('#editMedicalSave').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.workspaceOperations().includes('medical-create'));
    await page.waitForFunction(() => document.querySelector('#editMedicalBookList [data-medical-book-status="active"]'));
    const medicalCard = page.locator('#editMedicalBookList [data-medical-book-id]').first();
    assert.match(await medicalCard.textContent(), /Активна.*QA uploaded scan/s, 'medical create renders active badge and linked document');
    assert.deepEqual(await medicalCard.getByRole('button').allTextContents(), ['Редагувати', 'Видалити запис'], 'active medical row exposes edit and safe revoke actions');
    assert.deepEqual(await page.evaluate(() => staffProfileDirtyScopes()), ['documents'], 'medical create clears only the medical scope');
    assert.equal(await page.locator('[data-docs-add="medical"]').isHidden(), true, 'medical form closes after a successful create');

    await openDocsAddForm(page, 'medical');
    await page.fill('#editMedicalIssuedAt', '2026-07-01');
    await page.fill('#editMedicalExpiresAt', '2027-07-01');
    await page.waitForFunction(() => document.getElementById('editMedicalDuplicateWarning')?.hidden === false);
    assert.match(await page.locator('#editMedicalDuplicateWarning').textContent(), /активна медкнижка.*#\d+/i, 'duplicate dates show a visible warning before save');
    await page.locator('#editMedicalSave').click();
    await page.waitForFunction(() => document.getElementById('editMedicalSave')?.dataset.actionState === 'error');
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.workspaceOperations().filter(item => item === 'medical-create').length), 1, 'duplicate warning blocks an invisible append');
    assert.match(await page.locator('#editMedicalBookFeedback').textContent(), /Повторне створення заблоковано/i, 'duplicate block is explained inside the medical section');
    await page.waitForFunction(() => !document.getElementById('editMedicalSave')?.disabled);

    await medicalCard.getByRole('button', { name: 'Редагувати' }).click();
    assert.equal(await page.locator('[data-docs-add="medical"]').isVisible(), true, 'edit opens the medical form');
    assert.equal(await page.locator('#editMedicalSave').textContent(), 'Зберегти зміни', 'edit mode changes the primary action label');
    assert.equal(await page.locator('#editMedicalCertificationId').inputValue(), await medicalCard.getAttribute('data-medical-book-id') || '', 'edit mode keeps the certification identity');
    assert.equal(await page.locator('#editMedicalDocumentId').inputValue() !== '', true, 'edit mode restores the linked document');
    await page.fill('#editMedicalExpiresAt', '2025-07-02');
    await page.fill('#editMedicalNotes', 'QA edited medical record');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.failNextWorkspaceRequest('/medical-book/'));
    await page.locator('#editMedicalSave').click();
    await page.waitForFunction(() => document.getElementById('editMedicalSave')?.dataset.actionState === 'error');
    assert.match(await page.locator('#editMedicalBookFeedback').textContent(), /simulated medical-book write failure/i, 'medical update failure preserves edit mode and its fields');
    assert.equal(await page.locator('#editMedicalNotes').inputValue(), 'QA edited medical record', 'failed update keeps the edited note');
    await page.waitForFunction(() => !document.getElementById('editMedicalSave')?.disabled);
    await page.locator('#editMedicalSave').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.workspaceOperations().includes('medical-update'));
    await page.waitForFunction(() => document.querySelector('#editMedicalBookList [data-medical-book-status="expired"]'));
    assert.match(await medicalCard.textContent(), /Прострочена.*QA edited medical record/s, 'patch updates the same row and renders the expired badge');
    assert.equal(await page.locator('#editMedicalBookList .hr-staff-foundation-item').count(), 1, 'editing does not append another medical row');
    assert.deepEqual(await page.evaluate(() => staffProfileDirtyScopes()), ['documents'], 'medical update clears only its own scope');

    await medicalCard.getByRole('button', { name: 'Видалити запис' }).click();
    await page.waitForFunction(() => document.querySelector('.confirm-overlay .confirm-dialog'));
    assert.match(await page.locator('.confirm-overlay .confirm-message').textContent(), /статус «Відкликана».*історії та аудиті/i, 'safe delete confirmation explains revoke semantics');
    await page.locator('.confirm-overlay .confirm-cancel').click();
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.workspaceOperations().filter(item => item === 'medical-revoke').length), 0, 'cancelled medical revoke sends no request');
    await medicalCard.getByRole('button', { name: 'Видалити запис' }).click();
    await page.waitForFunction(() => document.querySelector('.confirm-overlay .confirm-ok'));
    await page.locator('.confirm-overlay .confirm-ok').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.workspaceOperations().includes('medical-revoke'));
    await page.waitForFunction(() => document.querySelector('#editMedicalBookList [data-state="empty"]'));
    assert.equal(await page.locator('#editMedicalBookList [data-medical-book-status="revoked"]').count(), 0, 'revoked record leaves the active medical list');
    await page.locator('[data-staff-workspace-view="medical:archive"]').click();
    await page.waitForFunction(() => document.querySelector('#editMedicalBookList [data-medical-book-status="revoked"]'));
    assert.match(await medicalCard.textContent(), /Відкликана/, 'safe delete keeps a revoked historical row visible in the archive');
    assert.equal(await medicalCard.getByRole('button').count(), 0, 'revoked medical row has no mutation actions');
    await page.locator('[data-staff-workspace-view="medical:active"]').click();
    await page.waitForFunction(() => document.querySelector('#editMedicalBookList [data-state="empty"]'));
    await openDocsAddForm(page, 'resources');
    await page.fill('#editResourceTitle', 'QA custom resource');
    const issueRequestsBefore = await page.evaluate(() => window.__hrTeamBrowserSmoke.requestCount('/staff/4/resources'));
    await page.evaluate(() => {
        void document.getElementById('editResourceIssue').onclick();
        void document.getElementById('editResourceIssue').onclick();
    });
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.workspaceOperations().includes('resource-issue:custom'));
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.requestCount('/staff/4/resources')), issueRequestsBefore + 2, 'double-click sends one resource issue plus its single refresh request');
    await page.waitForFunction(() => document.querySelector('#editStaffResources [data-resource-status="issued"]'));
    const customResourceCard = page.locator('#editStaffResources [data-resource-status="issued"]').filter({ hasText: 'QA custom resource' });
    assert.deepEqual(await customResourceCard.getByRole('button').allTextContents(), ['Деталі', 'Повернути', 'Втрачено', 'Списати'], 'active resource exposes detail and all terminal actions');

    await customResourceCard.getByRole('button', { name: 'Деталі' }).click();
    await page.waitForFunction(() => document.getElementById('staffResourceDetailOverlay'));
    assert.match(await page.locator('#staffResourceDetailOverlay').textContent(), /Ручний запис HR.*Видано.*QA HR.*Рух видачі.*—.*Рух повернення.*—/s, 'resource detail shows source, lifecycle actors, and movement IDs');
    const lightDetailBackground = await page.locator('.hr-resource-detail-grid > div').first().evaluate(node => getComputedStyle(node).backgroundColor);
    await page.evaluate(() => document.body.classList.add('dark-mode'));
    const darkDetailBackground = await page.locator('.hr-resource-detail-grid > div').first().evaluate(node => getComputedStyle(node).backgroundColor);
    assert.notEqual(darkDetailBackground, lightDetailBackground, 'resource detail has a distinct dark theme surface');
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileDetail = await page.locator('.hr-resource-detail-modal').boundingBox();
    assert.ok(mobileDetail && mobileDetail.x >= 0 && mobileDetail.x + mobileDetail.width <= 390, 'resource detail stays inside the mobile viewport');
    assert.equal(await page.locator('.hr-resource-detail-grid').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length), 1, 'resource detail collapses to one mobile column');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => document.body.classList.remove('dark-mode'));
    await page.locator('#staffResourceDetailOverlay .candidate-detail-close').click();

    await openDocsAddForm(page, 'resources');
    await page.fill('#editResourceNotes', 'independent terminal-time draft');
    await customResourceCard.getByRole('button', { name: 'Втрачено' }).click();
    await page.waitForFunction(() => document.querySelector('.confirm-overlay .confirm-dialog'));
    assert.match(await page.locator('.confirm-overlay .confirm-message').textContent(), /закрито як втрачений/i, 'lost confirmation explains the manual-resource consequence');
    await page.locator('.confirm-overlay .confirm-cancel').click();
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.workspaceOperations().filter(item => item === 'resource-lost').length), 0, 'cancelled lost action sends no request');
    await customResourceCard.getByRole('button', { name: 'Втрачено' }).click();
    await page.locator('.confirm-overlay .confirm-ok').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.workspaceOperations().includes('resource-lost'));
    assert.ok((await page.evaluate(() => staffProfileDirtyScopes())).includes('resourceIssue'), 'inline resource status change preserves the issue-form draft');

    await page.evaluate(() => window.__hrTeamBrowserSmoke.failNextWorkspaceRequest('view=history'));
    await page.locator('[data-staff-workspace-view="resources:history"]').click();
    await page.waitForFunction(() => document.getElementById('editStaffResources')?.dataset.state === 'error');
    assert.equal(await page.locator('#editStaffResources [data-state="error"] button').count(), 1, 'resource history error exposes its own retry');
    await page.locator('#editStaffResources [data-state="error"] button').click();
    await page.waitForFunction(() => document.querySelector('#editStaffResources [data-resource-status="lost"]'));
    assert.ok(await page.evaluate(() => window.__hrTeamBrowserSmoke.requestCount('/staff/4/resources?view=history') >= 1), 'resource history uses the explicit history filter');
    assert.match(await page.locator('#editStaffResources').textContent(), /Втрачено.*QA HR/s, 'resource history shows lost status, date, and audit actor');
    assert.equal(await page.locator('#editStaffResources [data-resource-status="issued"]').count(), 0, 'history excludes still-issued assignments');
    await page.evaluate(() => {
        staffResourceListView = 'active';
        restoreStaffWorkspaceViews();
    });
    assert.equal(await page.locator('[data-staff-workspace-view="resources:history"]').getAttribute('aria-pressed'), 'true', 'resource history filter restores from session state after reinitialization');
    await page.locator('[data-staff-workspace-view="resources:active"]').click();
    await page.waitForFunction(() => document.querySelector('#editStaffResources [data-state="empty"]'));

    await page.evaluate(() => window.__hrTeamBrowserSmoke.failNextWorkspaceRequest('/staff/4/resources'));
    await page.fill('#editResourceTitle', 'QA retry resource');
    await page.locator('#editResourceDueReturnAt').fill('2099-07-15');
    await page.locator('#editResourceReturnOnEmploymentEnd').check();
    assert.equal(await page.locator('#editResourceDueReturnAt').isDisabled(), true);
    await page.locator('#editResourceIssue').click();
    await page.waitForFunction(() => document.getElementById('editResourceIssue')?.dataset.actionState === 'error');
    assert.ok((await page.evaluate(() => staffProfileDirtyScopes())).includes('resourceIssue'), 'resource issue error keeps its dirty scope');
    await page.waitForFunction(() => !document.getElementById('editResourceIssue')?.disabled);
    await page.locator('#editResourceIssue').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.workspaceOperations().filter(item => item === 'resource-issue:custom').length === 2);
    assert.equal((await page.evaluate(() => staffProfileDirtyScopes())).includes('resourceIssue'), false, 'successful resource retry clears only the issue form');
    assert.ok((await page.evaluate(() => staffProfileDirtyScopes())).includes('documents'), 'resource retry keeps the independent document draft');
    const retryResourceCard = page.locator('#editStaffResources [data-resource-status="issued"]').filter({ hasText: 'QA retry resource' });
    assert.match(await retryResourceCard.textContent(), /При завершенні співпраці/);
    await retryResourceCard.getByRole('button', { name: 'Списати' }).click();
    await page.waitForFunction(() => document.querySelector('.confirm-overlay .confirm-ok'));
    assert.match(await page.locator('.confirm-overlay .confirm-message').textContent(), /закрито як списаний/i, 'write-off confirmation explains the consequence');
    await page.locator('.confirm-overlay .confirm-ok').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.workspaceOperations().includes('resource-written-off'));

    let expectedReturnCount = 0;
    for (const kind of ['warehouse_stock', 'costume']) {
        await openDocsAddForm(page, 'resources');
        await page.selectOption('#editResourceKind', kind);
        await page.evaluate(selectedKind => loadStaffResourceOptions(selectedKind), kind);
        await page.waitForFunction(() => document.getElementById('editResourceSourceId')?.options.length > 1);
        const option = kind === 'costume' ? 'costume-qa' : 'warehouse_stock-qa';
        const label = kind === 'costume' ? 'QA Costume' : 'QA Warehouse Item';
        await page.selectOption('#editResourceSourceId', option);
        await page.evaluate(() => syncResourceTitleFromOption());
        await page.locator('#editResourceIssue').click();
        await page.waitForFunction(expected => window.__hrTeamBrowserSmoke.workspaceOperations().includes(`resource-issue:${expected}`), kind);
        const issuedCard = page.locator('#editStaffResources [data-resource-status="issued"]').filter({ hasText: label });
        await issuedCard.getByRole('button', { name: 'Повернути' }).click();
        await page.waitForFunction(() => document.querySelector('.confirm-overlay .confirm-ok'));
        assert.match(await page.locator('.confirm-overlay .confirm-message').textContent(), kind === 'warehouse_stock' ? /повернена на склад.*один складський рух/i : /Костюм буде звільнено/i, `${kind} return confirmation explains inventory effect`);
        await page.locator('.confirm-overlay .confirm-ok').click();
        expectedReturnCount += 1;
        await page.waitForFunction(expected => window.__hrTeamBrowserSmoke.workspaceOperations().filter(operation => operation === 'resource-returned').length >= expected, expectedReturnCount);
    }
    const operations = await page.evaluate(() => window.__hrTeamBrowserSmoke.workspaceOperations());
    assert.ok(operations.includes('resource-issue:warehouse_stock'), 'warehouse issue uses the resource workspace route');
    assert.ok(operations.includes('resource-issue:costume'), 'costume issue uses the resource workspace route');
    await page.locator('[data-staff-workspace-view="resources:history"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#editStaffResources [data-resource-status="returned"]').length === 2);
    assert.equal(await page.locator('#editStaffResources [data-resource-status="lost"]').count(), 1, 'history keeps lost resources');
    assert.equal(await page.locator('#editStaffResources [data-resource-status="written_off"]').count(), 1, 'history keeps written-off resources');
    assert.equal(await page.locator('#editStaffResources [data-resource-status="returned"]').count(), 2, 'history keeps returned resources');
    const warehouseHistoryCard = page.locator('#editStaffResources [data-resource-status="returned"]').filter({ hasText: 'QA Warehouse Item' });
    await warehouseHistoryCard.getByRole('button', { name: 'Деталі' }).click();
    assert.match(await page.locator('#staffResourceDetailOverlay').textContent(), /Рух видачі.*#\d+.*Рух повернення.*#\d+/s, 'warehouse detail exposes both synchronized movement IDs');
    await page.locator('#staffResourceDetailOverlay .candidate-detail-close').click();

    await page.evaluate(() => window.__hrTeamBrowserSmoke.failNextWorkspaceRequest('/resource-options'));
    await openDocsAddForm(page, 'resources');
    await page.selectOption('#editResourceKind', 'warehouse_stock');
    await page.waitForFunction(() => document.getElementById('editResourceOptionsState')?.dataset.state === 'error');
    assert.equal(await page.locator('#editResourceOptionsState button').count(), 1, 'resource-picker failure exposes a local retry action');
    await page.locator('#editResourceOptionsState button').click();
    await page.waitForFunction(() => document.getElementById('editResourceOptionsState')?.hidden === true);

    await page.evaluate(async () => {
        canManage = false;
        await loadStaffDocumentsAndResources(activeEditStaffId(), { force: true });
    });
    assert.equal(await page.locator('#editStaffDocuments [data-state="restricted"]').count(), 1, 'restricted documents state is explicit');
    assert.equal(await page.locator('#editStaffDocumentsRestricted').isVisible(), true, 'restricted role sees a permission explanation instead of an inactive form');
    assert.equal(await page.locator('#editStaffDocumentsForm').isHidden(), true, 'restricted role does not see the upload form');
    assert.equal(await page.locator('#editDocumentUpload').isHidden(), true, 'restricted role does not see an unusable upload action');
    assert.equal(await page.locator('[data-docs-add-toggle="documents"]').isHidden(), true, 'restricted role does not see the add-document toggle');
    assert.equal(await page.locator('[data-docs-add-toggle="medical"]').isHidden(), true, 'restricted role does not see the add-medical toggle');
    assert.equal(await page.locator('#editMedicalBookList [data-state="restricted"]').count(), 1, 'restricted medical state is explicit');
    assert.equal(await page.locator('#editStaffMedicalRestricted').isVisible(), true, 'restricted role sees the medical permission explanation');
    assert.equal(await page.locator('#editStaffMedicalForm').isHidden(), true, 'restricted role does not see the medical form');
    assert.equal(await page.locator('#editMedicalSave').isHidden(), true, 'restricted role does not see an unusable medical save action');
    assert.equal(await page.locator('#editStaffResources [data-state="restricted"]').count(), 1, 'restricted resources state is explicit');
    await page.evaluate(() => {
        canManage = true;
        syncStaffDocumentPermissionState(true);
        syncStaffMedicalBookPermissionState(true);
    });
    await openDocsAddForm(page, 'documents');
    await openDocsAddForm(page, 'medical');
    assert.equal(await page.locator('#editStaffDocumentsForm').isVisible(), true, 'permitted role sees the upload form again');
    assert.equal(await page.locator('#editDocumentUpload').isEnabled(), true, 'permitted role receives an enabled upload action');
    assert.equal(await page.locator('#editStaffMedicalForm').isVisible(), true, 'permitted role sees the medical form again');
    assert.equal(await page.locator('#editMedicalSave').isEnabled(), true, 'permitted role receives an enabled medical save action');
}

async function assertTeamCardEntryPoints(page) {
    await page.evaluate(() => closeHrEditableModal('staffEditModal', true));
    const photoUrl = 'https://hr-photo.qa.test/uploads/worker.jpg';
    await page.route(photoUrl, route => route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44"><rect width="44" height="44" fill="royalblue"/><path d="M10 40a12 12 0 0 1 24 0M22 12a6 6 0 1 0 .01 0Z" fill="white"/></svg>'
    }));
    await page.evaluate(url => {
        const staff = teamStaff.find(item => item.id === 1);
        staff.photoUrl = url;
        staff.photo_url = '';
        window.__hrTeamBrowserSmoke.setBucket('workers');
    }, photoUrl);
    const card = page.locator('.hr-team-card[data-staff-id="1"]');
    const displayedName = (await card.locator('.hr-team-name').textContent()).trim();
    const name = card.getByRole('button', { name: displayedName, exact: true });
    assert.equal(await name.count(), 1, 'the name is the one open action of the row');
    assert.equal(await card.getByRole('button', { name: /відкрити/i }).count(), 0, 'TEAM-021: no duplicate Open button');
    const photo = card.locator('.hr-team-avatar img');
    await photo.evaluate(img => img.decode());
    assert.ok(await photo.evaluate(img => img.naturalWidth > 0), 'the team card displays the profile photo');
    assert.equal(await card.locator('.crm-person-avatar').evaluate(avatar => getComputedStyle(avatar).borderRadius), '50%');
    assert.equal(await card.locator('.hr-team-avatar .crm-person-avatar-initials').isVisible(), false);
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    if ((page.viewportSize()?.width || 0) < 500) {
        await card.screenshot({ path: path.join(OUTPUT_DIR, 'staff-card-name-photo-mobile.png') });
    }
    if ((page.viewportSize()?.width || 0) < 500) {
        await name.click();
    } else {
        await name.focus();
        await page.keyboard.press('Enter');
    }
    await waitForCleanHydration(page);
    assert.equal(await page.locator('#editStaffId').inputValue(), '1');
    await page.locator('#editCloseTop').click();
    await page.waitForFunction(() => document.activeElement?.matches('.hr-team-open'));

    // TEAM-021: any point of the row opens the card.
    // The profession cell sits under the name button's stretched hit area, so a real pointer click there opens the card.
    const roleBox = await card.locator('.hr-team-role').boundingBox();
    await page.mouse.click(roleBox.x + roleBox.width / 2, roleBox.y + roleBox.height / 2);
    await waitForCleanHydration(page);
    assert.equal(await page.locator('#editStaffId').inputValue(), '1');
    await page.locator('#editCloseTop').click();
    await page.waitForFunction(() => document.activeElement?.matches('.hr-team-open'));

    const overflow = card.locator('.hr-team-overflow-trigger');
    await overflow.click();
    assert.deepEqual((await card.getByRole('menuitem').allTextContents()).map(text => text.trim()), ['Перемістити', 'Завершити співпрацю'],
        'TEAM-017: the row menu holds only quick actions');
    await card.getByRole('menuitem', { name: 'Завершити співпрацю', exact: true }).click();
    await waitForCleanHydration(page);
    await page.locator('#staffOffboardingDialog').waitFor({ state: 'visible' });
    await page.locator('#staffOffboardingCancel').click();
    await page.locator('#staffOffboardingDialog').waitFor({ state: 'hidden' });
    await page.locator('#editCloseTop').click();
    await page.waitForFunction(() => document.activeElement?.matches('.hr-team-overflow-trigger'));

    await overflow.click();
    await card.getByRole('menuitem', { name: 'Перемістити', exact: true }).click();
    const move = page.locator('.hr-staff-move-modal');
    const destination = move.locator('#fm_targetBucket');
    assert.equal(await move.getByRole('button', { name: 'Перемістити', exact: true }).count(), 1);
    await destination.selectOption('dismissed');
    const dismiss = move.getByRole('button', { name: 'Завершити співпрацю', exact: true });
    assert.equal(await dismiss.isVisible(), true);
    if ((page.viewportSize()?.width || 0) < 500) {
        await move.screenshot({ path: path.join(OUTPUT_DIR, 'staff-move-offboarding-mobile.png') });
    }
    const writesBefore = await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().length);
    await dismiss.click();
    await waitForCleanHydration(page);
    assert.equal(await page.locator('#editStaffId').inputValue(), '1');
    await page.locator('#staffOffboardingDialog').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#editOffboardingComplete').isDisabled(), true);
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().length), writesBefore);
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.offboardingSubmissions().length), 0);
    await page.locator('#staffOffboardingCancel').click();
    await page.locator('#staffOffboardingDialog').waitFor({ state: 'hidden' });
    await page.locator('#editCloseTop').click();
    await page.waitForFunction(() => document.activeElement?.matches('.hr-team-overflow-trigger'));

    await photo.evaluate(img => { img.src = 'data:image/png;base64,invalid'; });
    await photo.waitFor({ state: 'hidden' });
    const initials = displayedName.split(/\s+/).slice(0, 2).map(word => word[0]).join('').toLocaleUpperCase('uk-UA');
    assert.equal(await card.locator('.hr-team-avatar .crm-person-avatar-initials').textContent(), initials);
    assert.equal(await card.locator('.hr-team-avatar .crm-person-avatar-initials').isVisible(), true);

    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('dismissed'));
    const archived = page.locator('.hr-team-card[data-staff-id="5"]');
    await archived.locator('.hr-team-overflow-trigger').click();
    assert.equal(await archived.getByRole('menuitem', { name: 'Завершити співпрацю', exact: true }).count(), 0);
    assert.equal(await archived.getByRole('menuitem', { name: 'Перемістити', exact: true }).count(), 0);
    await archived.getByRole('menuitem', { name: 'Повернути в команду', exact: true }).click();
    await move.waitFor({ state: 'visible' });
    assert.equal(await move.getByRole('button', { name: 'Повернути', exact: true }).count(), 1);
    assert.equal(await move.locator('#fm_targetBucket option[value="dismissed"]').count(), 0);
    await move.getByRole('button', { name: 'Скасувати', exact: true }).click();
    await move.waitFor({ state: 'detached' });
    await page.evaluate(() => {
        teamLoadState.workflows.move = false;
        window.__hrTeamBrowserSmoke.setBucket('workers');
    });
    await overflow.click();
    assert.equal(await card.getByRole('menuitem', { name: 'Завершити співпрацю', exact: true }).count(), 0);
    assert.equal(await card.getByRole('menuitem', { name: 'Перемістити', exact: true }).getAttribute('aria-disabled'), 'true');
    await page.evaluate(() => {
        teamLoadState.workflows.move = true;
        window.__hrTeamBrowserSmoke.render();
    });
}

async function assertOffboardingDangerFlow(page) {
    await page.evaluate(() => closeHrEditableModal('staffEditModal', true));
    await openProfile(page, 1);
    await page.locator('#staffCardMenuButton').click();
    await page.locator('#staffCardMenuOffboarding').click();
    await page.locator('#staffOffboardingDialog').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#staffEditModal .hr-staff-profile-modal').evaluate(el => el.inert), true, 'the card behind the dialog is inert');
    await page.waitForFunction(() => document.querySelectorAll('#editOffboardingReadiness .hr-offboarding-readiness-grid > div').length === 5);
    assert.match(
        await page.locator('#editOffboardingReadiness .hr-offboarding-readiness-grid').textContent(),
        /невиплачені частини оплати/i,
        'offboarding readiness exposes the outstanding payroll installment counter'
    );

    const complete = page.locator('#editOffboardingComplete');
    assert.equal(await complete.isDisabled(), true, 'offboarding action is disabled before date and reason are provided');
    assert.equal(await page.locator('#staffOffboardingHistory #editStaffOffboarding').count(), 1, 'past offboarding events live in «Профіль», apart from the dialog');
    assert.equal(await page.locator('#staffProfilePanelOffboarding #editStaffOffboarding').count(), 0);
    assert.match(await page.locator('#editOffboardingActionStatus').textContent(), /дату/i, 'disabled action explains the missing date');

    await page.fill('#editOffboardingReason', 'QA controlled offboarding');
    assert.equal(await complete.isDisabled(), true, 'reason alone does not unlock offboarding');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.enableLazyTabHold());
    await page.fill('#editOffboardingDate', '2026-11-14');
    await page.fill('#editOffboardingDate', '2026-11-15');
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.requestCount('effective_date=2026-11-15') === 1);
    await page.evaluate(() => window.__hrTeamBrowserSmoke.resolveLazyTab('effective_date=2026-11-15'));
    await page.waitForFunction(() => document.getElementById('editOffboardingConsequenceSummary').textContent.includes('15.11.2026'));
    await page.evaluate(() => {
        window.__hrTeamBrowserSmoke.resolveLazyTab('effective_date=2026-11-14');
        window.__hrTeamBrowserSmoke.releaseLazyTabHold();
    });
    const destination = page.locator('#editOffboardingPoolStatus');
    assert.deepEqual(await destination.locator('option').allTextContents(), ['Лише архів', 'Архів і чорний список']);
    await destination.selectOption('blacklisted');
    assert.equal(await complete.isDisabled(), true, 'linked account permission blocker prevents completing dismissal');
    assert.match(await page.locator('#editOffboardingConsequenceSummary').textContent(), /неактивним/i, 'visible consequence summary explains the profile outcome');
    await page.waitForFunction(() => document.getElementById('editOffboardingConsequenceSummary').textContent.includes('зміни HR — 2'));
    assert.doesNotMatch(await page.locator('#editOffboardingConsequenceSummary').textContent(), /14\.11\.2026/);
    assert.match(await page.locator('#editOffboardingConsequenceSummary').textContent(), /автоматично вимкнено/i, 'account deactivation is an automatic consequence');
    assert.equal(await page.locator('#editOffboardingAccountAction').inputValue(), 'disable');
    assert.equal(await page.locator('#editOffboardingAccountAction').isDisabled(), true, 'account action cannot bypass required deactivation');
    assert.equal(await page.locator('#editOffboardingAccountAction option').count(), 1);
    const blockerText = await page.locator('#editOffboardingActionStatus').textContent();
    assert.match(blockerText, /доступ до керування акаунтами/i, 'account permission blocker explains why automatic disable is unavailable');
    assert.doesNotMatch(blockerText, /manage_accounts/, 'no technical permission codes in the UI');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.allowOffboardingAccountDisable());
    await page.waitForFunction(() => !document.getElementById('editOffboardingComplete')?.disabled);

    await complete.click();
    await page.waitForFunction(() => document.querySelector('.confirm-overlay .confirm-dialog.danger'));
    const confirmationMessage = await page.locator('.confirm-overlay .confirm-message').textContent();
    assert.match(confirmationMessage, /Підтвердьте завершення співпраці/i, 'final submit shows an explicit confirmation summary');
    assert.match(confirmationMessage, /зміни HR — 2, графік — 1/i, 'final confirmation repeats the planned schedule cleanup');
    assert.match(confirmationMessage, /Виходи з відмітками відвідування або погодженими умовами фрілансу залишаться: зміни HR — 1/i);
    await page.waitForFunction(() => document.activeElement?.matches('.confirm-overlay .confirm-cancel'));
    assert.match(confirmationMessage, /одразу після підтвердження/i);
    assert.match(confirmationMessage, /Архів і чорний список/i);
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'offboarding-automatic-disable-mobile.png'), fullPage: true });
    await page.locator('.confirm-overlay .confirm-cancel').click();
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.offboardingSubmissions().length), 0, 'cancelled offboarding does not send a request');
    assert.equal(await page.locator('#staffEditModal').evaluate(el => el.style.display !== 'none'), true, 'cancelled final confirmation does not change the profile');

    await complete.click();
    await page.waitForFunction(() => document.querySelector('.confirm-overlay .confirm-ok'));
    await page.locator('.confirm-overlay .confirm-ok').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.offboardingSubmissions().length === 1);
    const submissions = await page.evaluate(() => window.__hrTeamBrowserSmoke.offboardingSubmissions());
    assert.equal(submissions.length, 1, 'confirmed offboarding sends exactly one request');
    assert.deepEqual(submissions[0].body, {
        effective_date: '2026-11-15',
        target_pool_status: 'blacklisted',
        account_action: 'disable',
        reason: 'QA controlled offboarding',
        notes: null
    }, 'confirmed offboarding preserves the reviewed consequence payload');

    await page.locator('#staffEditModal').waitFor({ state: 'hidden' });
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('blacklist'));
    const card = page.locator('.hr-team-card[data-staff-id="1"]');
    await card.waitFor();
    assert.match(await card.locator('.hr-team-status').textContent(), /Чорний список.*Співпрацю завершено/s);
    assert.equal(await page.locator('[data-nav-count="blacklist"]').textContent(), '2');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('dismissed'));
    await card.locator('.hr-team-open').click();
    await waitForCleanHydration(page);
    const readinessRequests = await page.evaluate(() => window.__hrTeamBrowserSmoke.requestCount('/offboarding-readiness'));
    await page.waitForFunction(() => document.getElementById('editStaffOffboarding')?.textContent.includes('QA controlled offboarding'));
    assert.equal(await page.locator('#staffOffboardingHistory').isVisible(), true, 'ended cooperation shows a read-only «Історія завершення» block');
    assert.equal(await page.locator('#editOffboardingHistoryTitle').textContent(), 'Історія завершення');
    assert.match(await page.locator('#editStaffOffboarding').textContent(), /15\.11\.2026.*Архів і чорний список/s);
    assert.equal(await complete.isVisible(), false);
    assert.equal(await page.locator('#staffCardMenuOffboarding').isHidden(), true, 'no second ending for a person whose cooperation has ended');
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.requestCount('/offboarding-readiness')), readinessRequests);
    const accountEvent = await page.evaluate(() => renderAccountHistoryItem({
        event_type: 'account_deactivated', reason: 'hr_offboarding', actor_username: 'qa.hr', target_username: 'qa.staff'
    }));
    assert.match(accountEvent, /CRM-акаунт вимкнено після звільнення/);
    assert.match(accountEvent, /Акаунт: qa\.staff/);
    if ((page.viewportSize()?.width || 0) < 500) {
        await page.locator('#staffOffboardingHistory').screenshot({ path: path.join(OUTPUT_DIR, 'staff-offboarding-history-mobile.png') });
    }
    await page.locator('#editCloseTop').click();
    await page.evaluate(() => {
        window.HrTeamBucketAccess = { canSeeBucket: bucket => bucket !== 'dismissed' };
        window.__hrTeamBrowserSmoke.setBucket('blacklist');
    });
    assert.equal(await card.count(), 0, 'blacklist does not expose dismissed profiles to roles denied the archive');
    await page.evaluate(() => { window.HrTeamBucketAccess = null; });
}

async function assertFocusTrap(page) {
    await installHarness(page, { dark: false });
    await openProfile(page, 1);
    // Keyboard modality: :focus-visible (base.css outline) follows keyboard moves, not programmatic focus after clicks.
    await page.locator('#staffProfileTabMain').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const tabFocusStyle = await page.locator('#staffProfileTabMain').evaluate(el => ({ outline: getComputedStyle(el).outlineStyle, shadow: getComputedStyle(el).boxShadow }));
    assert.ok(tabFocusStyle.outline !== 'none' || tabFocusStyle.shadow !== 'none', 'focused profile tab has an explicit focus-visible ring');
    for (let i = 0; i < 16; i += 1) {
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.getElementById('staffEditModal').contains(document.activeElement)), true, `focus stays inside profile drawer after Tab ${i + 1}`);
    }
    for (let i = 0; i < 8; i += 1) {
        await page.keyboard.press('Shift+Tab');
        assert.equal(await page.evaluate(() => document.getElementById('staffEditModal').contains(document.activeElement)), true, `focus stays inside profile drawer after Shift+Tab ${i + 1}`);
    }
    await page.locator('#editCloseTop').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const closeFocusStyle = await page.locator('#editCloseTop').evaluate(el => ({ outline: getComputedStyle(el).outlineStyle, shadow: getComputedStyle(el).boxShadow }));
    assert.ok(closeFocusStyle.outline !== 'none' || closeFocusStyle.shadow !== 'none', 'focused close action has an explicit focus-visible ring');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('staffEditModal')?.style.display === 'none');
    assert.equal(await page.locator('.hr-team-card[data-staff-id="1"] .hr-team-open').evaluate(el => document.activeElement === el), true, 'Escape restores focus to the source profile action');
}

async function assertMobileAndTheme(page) {
    for (const width of [390, 768, 1280, 1440]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await installHarness(page, { dark: false });
        await assertCardLayoutAndOverflow(page, { testOverflow: false });
        await openProfile(page, 1);
        await assertDrawerGeometryAndButtonStyles(page, `${width}px light`);
        const viewportLayout = await page.evaluate(() => {
            const header = document.querySelector('.hr-staff-profile-drawer-head');
            const tabs = document.querySelector('.hr-staff-profile-tabs');
            const select = document.querySelector('.hr-staff-profile-tab-select');
            const body = document.querySelector('.hr-staff-profile-body');
            return {
                headerPosition: getComputedStyle(header).position,
                tabsPosition: getComputedStyle(tabs).position,
                tabsVisible: getComputedStyle(tabs).display !== 'none',
                selectVisible: getComputedStyle(select).display !== 'none',
                tabsCanScrollHorizontally: tabs.scrollWidth > tabs.clientWidth + 1,
                bodyOverflowY: getComputedStyle(body).overflowY
            };
        });
        assert.equal(viewportLayout.headerPosition, 'static', `header remains non-sticky at ${width}px`);
        assert.equal(viewportLayout.tabsPosition, 'static', `tabs remain non-sticky at ${width}px`);
        assert.equal(viewportLayout.bodyOverflowY, 'auto', `body remains the vertical scroll root at ${width}px`);
        if (width === 390) {
            assert.equal(viewportLayout.tabsVisible, false, 'mobile hides the tab row');
            assert.equal(viewportLayout.selectVisible, true, 'mobile switches sections with one select');
        } else {
            assert.equal(viewportLayout.tabsCanScrollHorizontally, false, `no tab hides behind scrolling at ${width}px`);
        }
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await installHarness(page, { dark: false });
    await openProfile(page, 1);
    const mobileBox = await page.locator('.hr-staff-profile-modal').boundingBox();
    assert.ok(mobileBox.width <= 391, 'mobile profile uses full-screen width');
    assert.ok(mobileBox.height >= 840, 'mobile profile uses full-screen height');
    assert.equal(await page.locator('.hr-staff-profile-modal').evaluate(el => getComputedStyle(el).borderRadius), '0px', 'mobile profile removes desktop drawer radius');
    assert.ok(await page.locator('#editCloseTop').evaluate(el => el.getBoundingClientRect().width >= 44), 'mobile close action has a 44px touch target');

    await page.setViewportSize({ width: 1440, height: 900 });
    await installHarness(page, { dark: true });
    await openProfile(page, 1);
    await assertDrawerGeometryAndButtonStyles(page, '1440px dark');
    assert.equal(await page.evaluate(() => document.body.classList.contains('dark-mode')), true, 'dark mode class is active');
    const darkHeader = await page.locator('.hr-staff-profile-drawer-head').evaluate(el => getComputedStyle(el).backgroundColor + getComputedStyle(el).backgroundImage);
    assert.match(darkHeader, /15,\s*23,\s*42|30,\s*30,\s*56|45,\s*212,\s*191/, 'dark drawer header uses dark/themed surface');

    await installHarness(page, { dark: false });
    await openProfile(page, 1);
    await assertDrawerGeometryAndButtonStyles(page, '1440px light rerender');
    assert.equal(await page.evaluate(() => document.body.classList.contains('dark-mode')), false, 'light mode class is inactive');
}

async function assertRealTeamLoaderStates(page) {
    await installHarness(page);
    await page.evaluate(() => window.__hrTeamBrowserSmoke.useRealTeamLoader());
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setTeamFeed([{ success: false, status: 403, error: 'Park restricted' }]));
    await page.evaluate(() => loadTeam());
    assert.equal(await page.locator('#teamGrid').getAttribute('data-people-mode'), 'restricted');
    assert.equal(await page.locator('[data-nav-count="workers"]').textContent(), '—');
    assert.deepEqual(await cardNames(page), []);
    await page.locator('#teamSearch').fill('QA');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('reserve'));
    assert.equal(await page.locator('#teamGrid').getAttribute('data-people-mode'), 'restricted');
    assert.equal(await page.locator('#teamGrid .hr-people-retry').count(), 0);

    await page.evaluate(() => window.__hrTeamBrowserSmoke.setTeamFeed([{ success: false, status: 500, error: 'Server failed' }, { success: true, data: [] }]));
    await page.evaluate(() => loadTeam());
    assert.equal(await page.locator('#teamGrid').getAttribute('data-people-mode'), 'error');
    const beforeRetry = await page.evaluate(() => window.__hrTeamBrowserSmoke.requestCount('/staff'));
    await page.locator('#teamGrid .hr-people-retry').click();
    await page.waitForFunction(() => document.querySelector('[data-nav-count="workers"]')?.textContent === '0');
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.requestCount('/staff')), beforeRetry + 1);
    assert.equal(await page.locator('#teamGrid').getAttribute('data-people-mode'), 'bucket');
    assert.equal(await page.locator('[data-nav-count="workers"]').textContent(), '0');

    await page.evaluate(() => window.__hrTeamBrowserSmoke.setTeamFeed([{ offline: true }]));
    await page.evaluate(() => loadTeam());
    assert.equal(await page.locator('#teamGrid').getAttribute('data-people-mode'), 'error');
    assert.equal(await page.locator('#teamGrid').getAttribute('aria-busy'), 'false');

    await page.evaluate(() => window.__hrTeamBrowserSmoke.setTeamFeed([{ defer: true }, { success: false, status: 403, error: 'Dar restricted' }]));
    await page.evaluate(() => { void loadTeam(); });
    await page.waitForFunction(() => document.getElementById('teamGrid')?.dataset.peopleMode === 'loading');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBusinessContext('dar'));
    await page.evaluate(() => window.__hrTeamBrowserSmoke.resolveTeamFeed({ success: true, data: [{ id: 1, name: 'Old Park Worker' }] }));
    await page.waitForFunction(() => document.getElementById('teamGrid')?.dataset.peopleMode === 'restricted');
    assert.deepEqual(await cardNames(page), []);
    assert.doesNotMatch(await page.locator('#teamGrid').textContent(), /Old Park Worker/);
    assert.equal(await page.locator('[data-nav-count="workers"]').textContent(), '—');
    assert.equal(await page.locator('#teamGrid').getAttribute('aria-busy'), 'false');

    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('workers'));
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setTeamFeed([
        { defer: true },
        { success: true, data: [{ id: 1, name: 'QA Codex Schedule Replacement', role_type: 'animator', is_active: true }] }
    ]));
    await page.evaluate(() => { void loadTeam(); });
    await page.waitForFunction(() => document.getElementById('teamGrid')?.dataset.peopleMode === 'loading');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.setBusinessContext('event_genix'));
    await page.waitForFunction(() => document.getElementById('teamGrid')?.dataset.peopleMode === 'bucket');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.resolveTeamFeed({
        success: true,
        data: [{ id: 99, name: 'Old Dar Worker', role_type: 'animator', is_active: true }]
    }));
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    assert.deepEqual(await cardNames(page), ['QA Codex Schedule Replacement'], 'late Dar response cannot repaint Park');
    assert.equal(await page.locator('[data-nav-count="workers"]').textContent(), '1');
    assert.equal(await page.locator('#teamGrid .hr-team-card[data-staff-id="99"]').count(), 0);
    assert.equal(await page.locator('#teamGrid').getAttribute('aria-busy'), 'false');
    await page.locator('#teamGrid .hr-team-open').click();
    await page.waitForFunction(() => document.getElementById('staffEditModal')?.dataset.cardState === 'ready');
    assert.equal(await page.locator('#editStaffId').inputValue(), '1', 'Park detail opens after the stale Dar response');
    await page.locator('#editCloseTop').click();
}

async function assertTodayRecoveryProfileAction(page) {
    await installHarness(page, { dark: false });
    await page.evaluate(() => window.__hrTeamBrowserSmoke.renderTodayProfileAction());
    const action = page.locator('#todayActionFixture .hr-today-row-action--profile');
    assert.equal(await action.count(), 1, 'Park staff viewer sees the Today profile action in recovery');
    assert.match(await action.getAttribute('aria-label'), /HR-картка/);
    assert.equal(await action.getAttribute('data-profile-target'), 'HR-картка', 'linked account still uses the base HR card');

    await page.evaluate(() => window.__hrTeamBrowserSmoke.failNextProfileRead());
    await action.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('staffEditModal')?.dataset.cardState === 'error');
    assert.equal(await page.locator('#staffProfileCardState').getAttribute('role'), 'alert', '403 is an error, not an empty card');
    assert.match(await page.locator('#staffProfileCardState').textContent(), /HR_CAPABILITY_REQUIRED/);
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.exactRequestCount('/staff/1')), 1);

    await page.locator('#staffProfileCardState button').click();
    await page.waitForFunction(() => document.getElementById('staffEditModal')?.dataset.cardState === 'ready');
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.exactRequestCount('/staff/1')), 2, 'retry reissues the protected detail GET');
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().length), 0, 'opening Today card never writes staff');
    await page.locator('#editCloseTop').click();

    for (const denied of [
        { staffView: false }, { context: 'dar' }, { mode: 'multi' }, { mode: 'all' }
    ]) {
        await page.evaluate(options => window.__hrTeamBrowserSmoke.renderTodayProfileAction(options), denied);
        assert.equal(await action.count(), 0, `Today action hidden for ${JSON.stringify(denied)}`);
    }
    assert.equal(await page.evaluate(() => window.__hrTeamBrowserSmoke.exactRequestCount('/staff/1')), 2, 'denied contexts do not request detail');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.renderTodayProfileAction({ recovery: false }));
    assert.equal(await action.getAttribute('data-profile-target'), 'Робочий профіль');
    const openedProfiles = await page.evaluate(() => {
        const original = window.openStaffProfile;
        const opened = [];
        window.openStaffProfile = id => opened.push(id);
        try { document.querySelector('#todayActionFixture .hr-today-row-action--profile').click(); } finally { window.openStaffProfile = original; }
        return opened;
    });
    assert.deepEqual(openedProfiles, [301], 'ordinary Today linked-account navigation is unchanged');
}

async function assertPayrollConditions(page) {
    await installHarness(page, { dark: true });
    await page.evaluate(async () => {
        window.__hrTeamBrowserSmoke.seedPayrollConditions();
        await openStaffEdit(1);
    });
    await selectProfileTab(page, 'payroll');
    const date = page.locator('#editPayrollConditionsDate');
    await date.fill('2026-10-03');
    await date.dispatchEvent('change');
    const card = key => page.locator('[data-staff-payroll-profession="' + key + '"]');
    assert.match(await card('animator').innerText(), /30.?000/);
    assert.match(await card('animator').innerText(), /місячний оклад/);
    assert.match(await card('animator').innerText(), /Типові умови професії/i);
    assert.match(await card('barista').innerText(), /180/);
    assert.match(await card('barista').innerText(), /за годину/);
    assert.match(await card('waiter').innerText(), /за вихід/);
    assert.match(await card('animator').innerText(), /Заплановані зміни: 1/);
    await card('animator').locator('details.hr-staff-payroll-future').evaluate(el => { el.open = true; });
    assert.match(await card('animator').innerText(), /01\.12\.2026/);
    await date.fill('2026-12-01');
    await date.dispatchEvent('change');
    assert.match(await card('animator').innerText(), /35.?000/);
    assert.match(await card('animator').innerText(), /Індивідуальні умови/i);
    assert.match(await card('animator').innerText(), /Персональні/i);
    await page.evaluate(() => { hrCanUsePayrollAction = () => false; renderStaffPayrollProfiles(); });
    assert.equal(await card('animator').locator('[data-staff-payroll-profile-action="change"]').isDisabled(), true);
    assert.equal(await card('animator').locator('[data-staff-payroll-profile-action="history"]').isDisabled(), false);
    await card('animator').scrollIntoViewIfNeeded();
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'pay-conditions-mobile-dark.png'), fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    await page.locator('#editCloseTop').click();
}


async function assertPayrollConditionsDeepLink(page) {
    await page.route('http://hr-pay-qa.test/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>HR QA</title>' }));
    await page.goto('http://hr-pay-qa.test/hr?employee=1&profileTab=payroll&profession=barista&payDate=2026-12-01&scheduleDraft=qa-token');
    await installHarness(page, { dark: true });
    await page.evaluate(async () => {
        window.__hrTeamBrowserSmoke.seedPayrollConditions();
        sessionStorage.setItem('pzp_schedule_hr_draft_v1', JSON.stringify({ token: 'qa-token', owner: hrScheduleDraftContext(),
            staffId: 1, createdAt: Date.now(), returnUrl: '/staff?scheduleDraft=qa-token' }));
        await openStaffEditFromLocation();
    });
    await page.waitForFunction(() => document.activeElement?.dataset.staffPayrollProfession === 'barista');
    assert.equal(await page.locator('#staffProfileTabPayroll').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#editPayrollConditionsDate').inputValue(), '2026-12-01');
    assert.match(await page.locator('[data-staff-payroll-profession="animator"]').innerText(), /35.?000/);
    assert.equal(await page.locator('#staffScheduleReturnLink').getAttribute('href'), '/staff?scheduleDraft=qa-token');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'pay-conditions-deep-link-mobile.png'), fullPage: true });
    await page.locator('#editCloseTop').click();
}

// Stream C keeps the old fallback rates under the closed «Додатково (старі ставки)» disclosure.
async function openOldPayrollRates(page) {
    const legacy = page.locator('[data-staff-payroll-legacy]');
    if (!(await legacy.evaluate(el => el.open))) await legacy.locator('> summary').click();
    assert.equal(await legacy.evaluate(el => el.open), true, 'old rates disclosure opens with a click');
}

async function assertProfessionRateSafety(page) {
    await installHarness(page, { dark: true });
    await page.evaluate(async () => {
        window.__hrTeamBrowserSmoke.seedProfessionRates();
        await openStaffEdit(1);
    });
    await page.waitForFunction(() => document.getElementById('staffEditModal')?.dataset.cardState === 'ready');
    await selectProfileTab(page, 'payroll');
    await openOldPayrollRates(page);
    const primary = page.locator('[data-profession-rate="animator"]');
    const secondary = page.locator('[data-profession-rate="barista"]');
    assert.equal(await primary.inputValue(), '180', 'previously hidden primary override is editable');
    await page.fill('#editHourlyRate', '145');
    await page.locator('#editPayrollSchemeSave').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.staffUpdates().length === 1);
    assert.deepEqual(await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates()[0].body.profession_rates), [], 'unchanged overrides are not resent');
    assert.equal(await primary.inputValue(), '180');
    await secondary.fill('');
    await page.locator('#editPayrollSchemeSave').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.staffUpdates().length === 2);
    assert.deepEqual(await page.evaluate(() => window.__hrTeamBrowserSmoke.savedProfessionRates()), [{profession_key:'animator',hourly_rate:180},{profession_key:'barista',hourly_rate:120}], 'blank input never deletes a saved rate');
    await secondary.fill('155');
    const remove = page.locator('[data-remove-profession-rate="barista"]');
    await remove.click();
    assert.equal(await secondary.isDisabled(), true);
    await remove.click();
    assert.equal(await secondary.inputValue(), '155', 'undo restores the edited value');
    await remove.click();
    await page.locator('#editPayrollSchemeSave').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.staffUpdates().length === 3);
    assert.deepEqual(await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().at(-1).body.profession_rates), [{profession_key:'barista',remove:true}]);
    assert.deepEqual(await page.evaluate(() => window.__hrTeamBrowserSmoke.savedProfessionRates()), [{profession_key:'animator',hourly_rate:180}], 'explicit delete preserves primary override');
    await page.locator('#editCloseTop').click();
    await page.evaluate(() => openStaffEdit(1));
    await page.waitForFunction(() => document.getElementById('staffEditModal')?.dataset.cardState === 'ready');
    await selectProfileTab(page, 'payroll');
    await openOldPayrollRates(page);
    assert.equal(await primary.inputValue(), '180', 'override survives reopening');
    assert.equal(await page.locator('#editHourlyRate').inputValue(), '145', 'reopening keeps the base rate separate from the primary override');
    await primary.fill('190');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.enableStaffUpdateHold());
    await page.locator('#editPayrollSchemeSave').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.staffUpdates().length === 4);
    await primary.fill('200');
    await page.evaluate(() => window.__hrTeamBrowserSmoke.resolveStaffUpdates());
    // The edit typed during the save keeps the bar dirty instead of showing «Збережено».
    await page.waitForFunction(() => document.getElementById('editPayrollSchemeSave')?.getAttribute('aria-busy') === 'false');
    assert.match(await page.locator('[data-staff-save-bar="payroll"] [data-save-bar-status]').textContent(), /^1 зміна не збережено$/);
    assert.equal(await primary.inputValue(), '200', 'in-flight edits survive the save response');
    assert.equal(await page.locator('#staffProfileTabPayroll').evaluate(el => el.classList.contains('is-dirty')), true, 'in-flight rate edit remains dirty');
    await page.locator('#editPayrollSchemeSave').click();
    await page.waitForFunction(() => window.__hrTeamBrowserSmoke.staffUpdates().length === 5);
    assert.deepEqual(await page.evaluate(() => window.__hrTeamBrowserSmoke.staffUpdates().at(-1).body.profession_rates), [{profession_key:'animator',hourly_rate:200}], 'next save sends the remaining edit only');
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    await primary.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'rate-safety-mobile-dark.png'), fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, '390px layout has no page overflow');
    await page.locator('#editCloseTop').click();
}

async function assertStaffAccountAccess(page) {
    await installHarness(page, { dark: true });
    await page.evaluate(() => {
        window.__staffAccountCalls = [];
        window.__staffAccountCopies = [];
        window.canAccess = action => action !== 'manage_accounts' || ['creator', 'director'].includes(AppState.currentUser?.role);
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => window.__staffAccountCopies.push(value) } });
        crmApiFetch = async (url, options = {}) => {
            window.__staffAccountCalls.push({ url, body: options.body });
            if (url === '/api/users') return [
                { id: 101, staff_id: 1, username: 'qa.staff.access', role: 'animator', is_active: false, can_mutate: true },
                { id: 102, staff_id: 2, username: 'qa.other.staff', role: 'animator', is_active: true, can_mutate: true }
            ];
            if (url === '/api/users/101/reset-password') return {
                success: true, username: 'qa.staff.access', isActive: false, loginReady: false,
                loginReadyReason: 'inactive_account', credential: { username: 'qa.staff.access', password: 'Synthetic234' }
            };
            throw new Error('Unexpected account API in staff-card browser smoke');
        };
    });
    await openProfile(page, 1);
    const section = page.locator('#staffAccountAccess');
    await section.scrollIntoViewIfNeeded();
    assert.equal(await section.isVisible(), true);
    assert.match(await section.innerText(), /qa.staff.access/);
    assert.doesNotMatch(await section.innerText(), /qa.other.staff/);
    assert.match(await section.innerText(), /деактивовано/i);
    await section.getByRole('button', { name: 'Скопіювати логін', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.__staffAccountCopies), ['qa.staff.access']);
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'staff-account-access-mobile-dark.png'), fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);

    await section.getByRole('button', { name: 'Новий пароль', exact: true }).click();
    const form = page.locator('.form-modal-overlay:not(.confirm-exit)');
    await form.waitFor({ state: 'visible' });
    assert.equal(await form.locator('[data-key="activateOnReset"]').inputValue(), 'keep');
    await form.locator('.confirm-ok').click();
    const receipt = page.locator('.confirm-overlay[data-confirm-kind="confirm"]:not(.confirm-exit)');
    await receipt.waitFor({ state: 'visible' });
    assert.match(await receipt.innerText(), /Synthetic234/);
    assert.match(await receipt.innerText(), /акаунт вимкнений/);
    const reset = await page.evaluate(() => window.__staffAccountCalls.find(call => call.url.endsWith('/reset-password')));
    assert.deepEqual(reset.body, { issueOneTime: true, activateOnReset: false });
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'staff-account-reset-mobile-redacted.png'), fullPage: true, mask: [receipt.locator('.confirm-message')] });
    await receipt.locator('.confirm-cancel').click();
    await receipt.waitFor({ state: 'detached' });
    assert.doesNotMatch(await section.innerText(), /Synthetic234/);
    await page.locator('#editCloseTop').click();
    const before = await page.evaluate(() => {
        AppState.currentUser = { ...AppState.currentUser, role: 'hr' };
        return window.__staffAccountCalls.length;
    });
    await openProfile(page, 1);
    assert.equal(await section.isVisible(), false, 'staff account section is hidden for HR without manage_accounts');
    assert.equal(await page.evaluate(() => window.__staffAccountCalls.length), before, 'no account data is requested without management permission');
    await page.locator('#editCloseTop').click();
}

// Review screenshots of the team list (synthetic harness data): HR_TEAM_LIST_SCREENSHOTS_ONLY=true.
async function captureTeamListScreenshots(page) {
    for (const width of [1440, 390]) {
        for (const dark of [false, true]) {
            const theme = dark ? 'dark' : 'light';
            await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
            await installHarness(page, { dark });
            // Extra synthetic people so the shots show the attention marker, the archive order and the hidden QA fixtures.
            await page.evaluate(() => {
                const worker = teamStaff.find(item => bucketForStaff(item) === 'workers');
                const archived = teamStaff.find(item => bucketForStaff(item) === 'dismissed');
                teamStaff.push(
                    { ...worker, id: 901, name: 'Олена Приклад', phone: '', photo_url: null, has_account: false, has_face_descriptor: false },
                    { ...worker, id: 902, name: 'Максим Довгопрізвищенко-Синтетичний', photo_url: null },
                    { ...archived, id: 903, name: 'Ірина Архівна', termination_date: '2026-11-20', termination_reason: 'Переїзд' },
                    { ...archived, id: 904, name: 'baqa-fixture-1', termination_date: '2026-11-25' }
                );
                window.__hrTeamBrowserSmoke.setBucket('workers');
            });
            await page.locator('#tab-team').screenshot({ path: path.join(OUTPUT_DIR, `team-list-${width}-${theme}.png`) });
            const attention = page.locator('#teamGrid .hr-team-attention').first();
            if (await attention.count()) {
                await attention.click();
                await page.screenshot({ path: path.join(OUTPUT_DIR, `team-attention-${width}-${theme}.png`) });
                await page.keyboard.press('Escape');
            }
            await page.locator('#teamSearch').fill('QA');
            await page.locator('#tab-team').screenshot({ path: path.join(OUTPUT_DIR, `team-search-${width}-${theme}.png`) });
            await page.locator('#teamSearch').fill('');
            await page.evaluate(() => document.activeElement?.blur?.());
            await page.mouse.move(0, 0);
            await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('dismissed'));
            await page.locator('#tab-team').screenshot({ path: path.join(OUTPUT_DIR, `team-archive-${width}-${theme}.png`) });
            await page.evaluate(() => window.__hrTeamBrowserSmoke.setBucket('workers'));
            await page.getByRole('button', { name: 'Картки', exact: true }).click();
            await page.locator('#tab-team').screenshot({ path: path.join(OUTPUT_DIR, `team-cards-${width}-${theme}.png`) });
            await page.getByRole('button', { name: 'Список', exact: true }).click();
        }
    }
}

async function run() {
    const playwright = requirePlaywright();
    const browser = await playwright.chromium.launch({ headless: HEADLESS });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const loaderPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(15000);
    loaderPage.setDefaultTimeout(15000);
    const step = async (name, runStep) => {
        if (process.env.HR_TEAM_DEBUG === '1') console.log(`HR Team step: ${name}`);
        await runStep(page);
    };
    try {
        if (process.env.HR_TEAM_ACCOUNT_RECEIPT_ONLY === 'true') {
            await require('./hr-account-onboarding-receipt-smoke').run(browser);
            return;
        }
        if (process.env.HR_TEAM_LIST_SCREENSHOTS_ONLY === 'true') {
            await captureTeamListScreenshots(page);
            console.log('HR Team list screenshots saved');
            return;
        }
        if (process.env.HR_TEAM_OFFBOARDING_ONLY === 'true') {
            await page.setViewportSize({ width: 390, height: 844 });
            await installHarness(page, { dark: false });
            await assertTeamCardEntryPoints(page);
            await assertOffboardingDangerFlow(page);
            console.log('HR automatic account offboarding browser smoke passed');
            return;
        }
        if (process.env.HR_TEAM_ACCOUNT_ACCESS_ONLY === 'true') {
            await page.setViewportSize({ width: 390, height: 844 });
            await assertStaffAccountAccess(page);
            console.log('HR staff account access browser smoke passed');
            return;
        }
        if (process.env.HR_TEAM_PAY_CONDITIONS_ONLY === 'true') {
            await page.setViewportSize({ width: 390, height: 844 });
            await assertPayrollConditions(page);
            await assertPayrollConditionsDeepLink(page);
            console.log('HR payroll conditions browser smoke passed');
            return;
        }
        if (process.env.HR_TEAM_RATE_SAFETY_ONLY === 'true') {
            await page.setViewportSize({ width: 390, height: 844 });
            await assertProfessionRateSafety(page);
            console.log('HR Team rate safety browser smoke passed');
            return;
        }
        await require('./hr-account-onboarding-receipt-smoke').run(browser);
        await assertRealTeamLoaderStates(loaderPage);
        console.log('HR Team real loader states passed');
        await loaderPage.close();
        const todayPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        try {
            todayPage.setDefaultTimeout(15000);
            await assertTodayRecoveryProfileAction(todayPage);
        } finally {
            await todayPage.close();
        }
        // Staff uploads use the browser's native crypto.randomUUID in a secure context.
        const teamUrl = 'https://hr-team.qa.test/hr';
        await page.route(teamUrl, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
        await page.goto(teamUrl);
        assert.equal(await page.evaluate(() => typeof crypto.randomUUID), 'function');
        await installHarness(page, { dark: false });
        await step('layout', assertCardLayoutAndOverflow);
        await step('navigation', assertTeamNavigation);
        await step('tab panels', assertExactProfileTabPanels);
        await step('dirty and focus', assertProfileCleanDirtyAndFocus);
        await step('scoped saves', assertScopedSavesAndActionStates);
        await step('save bar model', assertSaveBarModel);
        await step('rapid switching', assertRapidProfileSwitching);
        await step('history', assertHistoryRaceAndLazyTabs);
        await step('lazy tab races', assertIndependentLazyTabRaces);
        await step('resources', assertResourcesWorkspaceStatesAndActions);
        await step('staff card entry points', assertTeamCardEntryPoints);
        await step('offboarding', assertOffboardingDangerFlow);
        await step('focus trap', assertFocusTrap);
        await step('mobile and theme', assertMobileAndTheme);
        const conditionsPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
        try { await assertPayrollConditions(conditionsPage); await assertPayrollConditionsDeepLink(conditionsPage); }
        finally { await conditionsPage.close(); }
        console.log('HR payroll conditions browser smoke passed');
        const ratePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
        try { await assertProfessionRateSafety(ratePage); }
        finally { await ratePage.close(); }
        const accountPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
        try { await assertStaffAccountAccess(accountPage); }
        finally { await accountPage.close(); }
        console.log('HR Team rate safety browser smoke passed');
        console.log('HR Team browser smoke passed');
    } catch (err) {
        fs.mkdirSync(OUTPUT_DIR, { recursive: true });
        const diagnosticPage = loaderPage.isClosed() ? page : loaderPage;
        await diagnosticPage.screenshot({ path: path.join(OUTPUT_DIR, 'failure.png'), fullPage: true }).catch(() => {});
        throw err;
    } finally {
        await loaderPage.close().catch(() => {});
        await browser.close().catch(() => {});
    }
}

module.exports = { installHarness, requirePlaywright, readRepo, HR_HTML, ROOT };

if (require.main === module) run()
    .then(async () => {
        if (['HR_TEAM_ACCOUNT_RECEIPT_ONLY', 'HR_TEAM_OFFBOARDING_ONLY', 'HR_TEAM_ACCOUNT_ACCESS_ONLY',
            'HR_TEAM_RATE_SAFETY_ONLY', 'HR_TEAM_PAY_CONDITIONS_ONLY'].some(key => process.env[key] === 'true')) return;
        await require('./hr-team-ux-browser-smoke').run();
        await require('./hr-structure-tree-browser-smoke').run();
    })
    .catch(err => fail(err?.stack || err?.message || String(err)));
