'use strict';

// S8 (Red blocks DELETE-ARCHIVE, CUSTOMER-ROLES, LEAD-NOTIFY-SCOPE):
// X-11 archive instead of hard delete, C-10 UI/server rights, X-14 lead
// notification recipients scoped to the lead's business.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const archive = require('../services/recordArchive');

function between(source, start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    assert.ok(from >= 0 && to > from, `markers exist: ${start} … ${end}`);
    return source.slice(from, to);
}

function fakeQueryable(script) {
    const calls = [];
    return {
        calls,
        async query(sql, params) {
            calls.push({ sql: String(sql), params });
            return script(String(sql), params, calls.length);
        }
    };
}

// ── X-11: archive service ────────────────────────────────────────────────

test('archive view parsing defaults to active and opens the archive only explicitly', () => {
    assert.equal(archive.parseArchiveView({}), 'active');
    assert.equal(archive.parseArchiveView({ archived: '' }), 'active');
    assert.equal(archive.parseArchiveView({ archived: 'no' }), 'active');
    for (const value of ['only', '1', 'true', 'archived']) {
        assert.equal(archive.parseArchiveView({ archived: value }), 'archived');
    }
    assert.equal(archive.parseArchiveView({ view: 'archived' }), 'archived');
    assert.equal(archive.activeRecordSql('c'), 'c.archived_at IS NULL');
    assert.equal(archive.activeRecordSql(), 'archived_at IS NULL');
    assert.equal(archive.archiveViewSql('archived', 'l'), 'l.archived_at IS NOT NULL');
    assert.equal(archive.archiveViewSql('active', 'l'), 'l.archived_at IS NULL');
});

test('archiving a customer stamps archived_at/by in its business and never deletes', async () => {
    const db = fakeQueryable(sql => /^\s*UPDATE customers/.test(sql)
        ? { rows: [{ id: 5, name: 'Fixture', archived_at: '2026-12-16T10:00:00Z', archived_by: 9 }] }
        : { rows: [] });
    const result = await archive.archiveRecord(db, 'customers', { id: '5', businessContext: 'dar', userId: 9 });
    assert.equal(result.status, 'archived');
    assert.equal(db.calls.length, 1);
    const [{ sql, params }] = db.calls;
    assert.match(sql, /SET archived_at = NOW\(\), archived_by = \$3/);
    assert.match(sql, /AND archived_at IS NULL/);
    assert.match(sql, /COALESCE\(business_context, 'event_genix'\) = \$2/);
    assert.deepEqual(params, [5, 'dar', 9]);
    assert.doesNotMatch(sql, /DELETE/i);
    const body = archive.archiveResponse(result);
    assert.deepEqual({ success: body.success, archived: body.archived, id: body.id, name: body.name, unchanged: body.unchanged },
        { success: true, archived: true, id: 5, name: 'Fixture', unchanged: false });
});

test('archive is idempotent and reports missing records without writes elsewhere', async () => {
    const already = fakeQueryable(sql => /^\s*UPDATE/.test(sql)
        ? { rows: [] }
        : { rows: [{ id: 3, name: 'Lead', archived_at: '2026-12-01T00:00:00Z', archived_by: 1 }] });
    const unchanged = await archive.archiveRecord(already, 'leads', { id: 3, businessContext: 'event_genix', userId: 2 });
    assert.equal(unchanged.status, 'unchanged');
    assert.match(already.calls[0].sql, /UPDATE leads/);
    assert.match(already.calls[0].sql, /client_name AS name/);
    assert.match(already.calls[1].sql, /^\s*SELECT id, client_name AS name/);

    const missing = fakeQueryable(() => ({ rows: [] }));
    assert.equal((await archive.archiveRecord(missing, 'customers', { id: 404, businessContext: 'dar' })).status, 'not_found');
    assert.equal((await archive.archiveRecord(missing, 'customers', { id: 'abc', businessContext: 'dar' })).status, 'not_found');
    assert.equal(missing.calls.length, 2, 'an invalid id runs no query');
    await assert.rejects(archive.archiveRecord(missing, 'bookings', { id: 1 }), /Unknown archive table/);
});

test('restore clears the archive stamp of an archived record only', async () => {
    const db = fakeQueryable(() => ({ rows: [{ id: 8, name: 'Back', archived_at: null, archived_by: null }] }));
    const result = await archive.restoreRecord(db, 'leads', { id: 8, businessContext: 'maysternya_doli', userId: 4 });
    assert.equal(result.status, 'restored');
    assert.match(db.calls[0].sql, /SET archived_at = NULL, archived_by = NULL/);
    assert.match(db.calls[0].sql, /AND archived_at IS NOT NULL/);
    assert.deepEqual(db.calls[0].params, [8, 'maysternya_doli']);
    assert.equal(archive.archiveResponse(result).archived, false);
});

test('migration 470 is additive and idempotent with governance headers', () => {
    const sql = read('db/migrations/470_customer_lead_archive.sql');
    assert.match(sql, /^-- MIGRATION_KIND: schema$/m);
    assert.match(sql, /^-- SAFETY: /m);
    assert.match(sql, /^-- ROLLBACK: /m);
    for (const table of ['customers', 'leads']) {
        assert.match(sql, new RegExp(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;`));
        assert.match(sql, new RegExp(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS archived_by INTEGER;`));
    }
    const body = sql.split('\n').filter(line => !line.startsWith('--')).join('\n');
    assert.doesNotMatch(body, /\b(DELETE|UPDATE|DROP|TRUNCATE|INSERT)\b/i);
});

// ── X-11: routes ────────────────────────────────────────────────────────

test('customer DELETE archives through the service and keeps bookings, certificates and links', () => {
    const source = read('routes/customers.js');
    const route = between(source, "router.delete('/:id', requireAction('customers.manage')", '// Row mapper');
    assert.match(route, /archiveRecord\(pool, 'customers'/);
    assert.match(route, /router\.post\('\/:id\/restore', requireAction\('customers\.manage'\)/);
    assert.match(route, /restoreRecord\(pool, 'customers'/);
    assert.doesNotMatch(route, /DELETE FROM|customer_id = NULL|SET customer_id/i);
    assert.doesNotMatch(source, /DELETE FROM customers\b/);
    assert.match(source, /archivedAt: row\.archived_at \|\| null/);
    // Archived customers are read-only until restored.
    assert.match(source, /AND archived_at IS NULL RETURNING \*`/);
    assert.match(source, /code: 'customer_archived'/);
});

test('lead DELETE archives through the service and keeps history, cards and customer links', () => {
    const source = read('routes/leads.js');
    const route = between(source, 'async function changeLeadArchive(', '// GET /api/leads/product-requests');
    assert.match(route, /changeLeadArchive\(archiveRecord,/);
    assert.match(route, /changeLeadArchive\(restoreRecord,/);
    assert.match(route, /await change\(client, 'leads', options\)/);
    assert.match(route, /router\.post\('\/:id\/restore', requireAction\('leads\.manage'\)/);
    assert.doesNotMatch(route, /DELETE FROM|lead_id = NULL/i);
    assert.doesNotMatch(source, /DELETE FROM leads\b/);
    assert.doesNotMatch(source, /DELETE FROM lead_interactions WHERE lead_id/);
});

test('customer list reads hide archived rows by default and open the archive on request', () => {
    const source = read('routes/customers.js');
    const listRoute = between(source, "router.get('/', async", 'function mapCompactBookingLeadContext(');
    assert.match(listRoute, /const archiveView = parseArchiveView\(req\.query\);/);
    assert.match(listRoute, /conditions\.push\(archiveViewSql\(archiveView, 'c'\)\);/);
    // Every listing reader (birthdays, RFM, repeat sales, segments, exports, stats,
    // journey, bulk audience) goes through the active-only context helper.
    const active = source.match(/activeCustomerContextCondition\(/g) || [];
    assert.ok(active.length >= 12, `active-only helper used by listing readers (${active.length})`);
    const detail = between(source, "router.get('/:id', async", "router.post('/', async");
    assert.match(detail, /customerContextCondition\(detailParams/, 'detail by id still opens an archived customer');
    assert.match(between(source, "router.get('/export-vcf'", "router.post('/import-vcf'"), /archived_at IS NULL/);
    assert.match(between(source, "router.get('/tags'", "router.post('/:id/tags'"), /c\.archived_at IS NULL[\s\S]*c\.archived_at IS NULL/);
});

test('customer search and duplicate detection skip archived customers', () => {
    const { buildCustomerSearchQuery } = require('../services/customerSearchQuery');
    const search = buildCustomerSearchQuery({ query: 'Олена', businessContext: 'dar', user: { role: 'creator' } });
    assert.match(search.sql, /WHERE [\s\S]*AND c\.archived_at IS NULL/);
    const { buildCustomerDuplicatesQuery } = require('../services/customerDuplicates');
    assert.match(buildCustomerDuplicatesQuery({ businessContext: 'dar' }).sql, /c1\.archived_at IS NULL/);
    const leads = read('routes/leads.js');
    const matches = between(leads, "router.post('/contact-matches'", "router.post('/:id/interactions'");
    assert.match(matches, /c\.archived_at IS NULL/);
    assert.match(matches, /l\.archived_at IS NULL/);
});

test('every lead listing scope hides archived leads unless the archive view is asked for', () => {
    const source = read('routes/leads.js');
    const scope = between(source, 'function leadScopeCondition(', 'function bearerTokenFromHeader(');
    assert.match(scope, /archiveView = 'active'/);
    assert.match(scope, /archiveViewSql\(archiveView, alias\)/);
    assert.match(source, /leadScopeCondition\(params, businessScope, 'l', \{ archiveView: parseArchiveView\(query\) \}\)/);
    assert.match(between(source, "router.get('/new-count'", 'module.exports'), /archived_at IS NULL/);
    assert.match(between(source, 'async function findExistingWebhookLead(', 'async function '), /AND archived_at IS NULL\n\s+AND \$\{normalizedPhoneSql\('phone'\)\}/);
});

test('every phone-based booking writer uses the shared active-customer lookup', () => {
    const source = read('routes/bookings.js');
    const lookup = between(source, 'async function bookingCustomerByPhone(', 'async function resolveBookingCustomerId(');
    assert.match(lookup, /normalizedPhoneSql\('phone'\)[\s\S]*archived_at IS NULL[\s\S]*LIMIT 2/);
    assert.equal((source.match(/await bookingCustomerByPhone\(client, c, businessContext\)/g) || []).length, 4);
});

test('counters, dashboards, queues, omni and audiences outside the two routes skip archived rows', () => {
    const expectations = {
        'services/businessLiveCounters.js': 2,
        'services/dashboardSignals.js': 2,
        'services/workQueue.js': 4,
        'services/scheduler.js': 7,
        'services/omni-hub.js': 2,
        'services/customerRepeatSales.js': 1,
        'services/customerDuplicates.js': 1,
        'services/customerSearchQuery.js': 1,
        'routes/analytics.js': 5,
        'routes/search.js': 1,
        'routes/loyalty.js': 1,
        'routes/bookings.js': 1, // All four writers share bookingCustomerByPhone, checked separately below.
        'routes/graduation.js': 1,
        'routes/education-groups.js': 1,
        'services/banquetGroups.js': 1,
        'services/maysternyaBookingWebhook.js': 1,
        'services/staffSubstitutionSources.js': 1
    };
    for (const [file, minimum] of Object.entries(expectations)) {
        const count = (read(file).match(/archived_at IS NULL/g) || []).length;
        assert.ok(count >= minimum, `${file}: ${count} archive filters, expected at least ${minimum}`);
    }
});

// ── X-14: lead notification recipients ──────────────────────────────────

function loadNotifier() {
    const install = (id, exports) => {
        const resolved = require.resolve(id);
        require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
    };
    delete require.cache[require.resolve('../services/leadNotifier')];
    install('../db', { pool: { query: async () => ({ rows: [] }) } });
    install('../services/telegram', { sendTelegramMessage: async () => ({ ok: true }) });
    return require('../services/leadNotifier');
}

test('new-lead recipients are the managers of the lead business only', async () => {
    const notifier = loadNotifier();
    const db = fakeQueryable(() => ({ rows: [{ telegram_chat_id: 1 }] }));
    const rows = await notifier.selectLeadRecipients('maysternya_doli', db);
    assert.deepEqual(rows, [{ telegram_chat_id: 1 }]);
    const [{ sql, params }] = db.calls;
    assert.deepEqual(params, ['maysternya_doli'], 'the lead business is the only bound scope');
    assert.match(sql, /business_memberships recipient_bm/);
    assert.match(sql, /IN \('manager', 'director', 'creator'\)/);
    assert.match(sql, /is_active = true/);

    const defaultDb = fakeQueryable(() => ({ rows: [] }));
    await notifier.selectLeadRecipients(null, defaultDb);
    assert.deepEqual(defaultDb.calls[0].params, ['event_genix'], 'a lead without business falls back to the default park, never to all parks');
});

test('notifyNewLead always scopes by the lead business and product requests go to the platform owner', async () => {
    const source = read('services/leadNotifier.js');
    const notify = between(source, 'async function notifyNewLead(', 'async function notifyProductRequest(');
    assert.match(notify, /selectLeadRecipients\(businessContext\)/);
    assert.match(notify, /lead\?\.business_context \|\| lead\?\.businessContext \|\| DEFAULT_BUSINESS_CONTEXT/);
    assert.doesNotMatch(source, /condition: ''/, 'no unscoped recipient branch is left');

    const notifier = loadNotifier();
    const db = fakeQueryable(() => ({ rows: [] }));
    await notifier.selectProductRequestRecipients(db);
    assert.match(db.calls[0].sql, /role IN \('creator'\)/);
    assert.deepEqual(notifier.PRODUCT_REQUEST_ROLES, ['creator']);
});

// ── C-10 / X-11: page controls match the server ─────────────────────────

function heroActions({ canCreate, canManage, customer }) {
    const page = read('js/customers-page.js');
    const context = vm.createContext({
        canCreateCustomer: () => canCreate,
        canManageCustomerActions: () => canManage,
        formatDate: () => '16.12.2026',
        escapeHtml: value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
    });
    vm.runInContext(between(page, 'function renderCustomerHeroActions(', 'function closeCustomerHeroMenus('), context);
    return context.renderCustomerHeroActions(customer);
}

test('customer card: edit follows the create right, archive sits in the "⋯" menu for customers.manage', () => {
    const reception = heroActions({ canCreate: true, canManage: false, customer: { id: 7 } });
    assert.match(reception, /editCustomer\(7\)/);
    assert.doesNotMatch(reception, /confirmDeleteCustomer|role="menu"/);

    const manager = heroActions({ canCreate: true, canManage: true, customer: { id: 7 } });
    assert.match(manager, /aria-haspopup="menu"/);
    assert.match(manager, /role="menuitem"[^>]*onclick="confirmDeleteCustomer\(7\)">Перенести в архів</);
    assert.doesNotMatch(manager, />Видалити</);

    const readOnly = heroActions({ canCreate: false, canManage: false, customer: { id: 7 } });
    assert.equal(readOnly.trim(), '');

    const archived = heroActions({ canCreate: true, canManage: true, customer: { id: 7, archivedAt: '2026-12-16T09:00:00Z' } });
    assert.match(archived, /В архіві з 16\.12\.2026/);
    assert.match(archived, /restoreCustomerFromArchive\(7\)/);
    assert.doesNotMatch(archived, /editCustomer|confirmDeleteCustomer/);
    const archivedReception = heroActions({ canCreate: true, canManage: false, customer: { id: 7, archivedAt: '2026-12-16T09:00:00Z' } });
    assert.doesNotMatch(archivedReception, /restoreCustomerFromArchive/);
});

test('customer archive asks with the name and reports server refusals instead of success', () => {
    const page = read('js/customers-page.js');
    const confirm = between(page, 'window.confirmDeleteCustomer = async function(id) {', 'window.restoreCustomerFromArchive');
    assert.match(confirm, /Перенести клієнта «\$\{name\}» в архів\?/);
    assert.match(confirm, /showNotification\(err\.message \|\| 'Не вдалося перенести клієнта в архів', 'error'\)/);
    assert.doesNotMatch(confirm, /Клієнта видалено/);
    const request = between(page, 'async function requestCustomerArchiveChange(', 'function deleteCustomer(');
    assert.match(request, /if \(!res\.ok \|\| payload\?\.success !== true\)/);
    assert.match(page, /if \(res\.status === 403\) return 'Немає прав на цю дію з клієнтом\.';/);
    // Edit is guarded by the same right the server applies to PUT /api/customers/:id.
    assert.match(between(page, 'window.editCustomer = async function(id) {', 'window.confirmDeleteCustomer'), /if \(!canCreateCustomer\(\)\)/);
    assert.match(between(page, 'async function handleSave() {', 'if (!isEditing && !canCreateCustomer())'), /if \(isEditing && !canCreateCustomer\(\)\)/);
    assert.match(read('customers.html'), /<select id="archiveFilter" class="crm-filter-select">[\s\S]*?<option value="only">Архів<\/option>/);
});

test('leads table: archive and restore only for leads.manage, with a named confirmation and real error toasts', () => {
    const page = read('js/leads-page.js');
    assert.doesNotMatch(page, /class="btn-delete"/, 'the bare ✕ delete button is gone');
    const menu = between(page, 'function leadRowMoreMenuHtml(', 'function setLeadViewButtons(');
    assert.match(menu, /const archive = canManageLeadArchive\(\)\s*\? `<button[^>]*data-lead-write-action="true"[^>]*onclick="deleteLead[^`]+`\s*: '';/);
    assert.doesNotMatch(menu, /data-lead-row-menu-toggle[^>]*data-lead-write-action/);
    assert.ok(menu.includes('${archive}'));
    assert.match(menu, /aria-haspopup="menu"/);
    assert.match(menu, /role="menuitem"[^>]*onclick="deleteLead\(\$\{id\}\)">Перенести в архів</);
    assert.match(between(page, 'function canManageLeadArchive(', 'function leadArchivedActionsHtml('), /resolveCapability\(user, 'leads\.manage'/);
    const remove = between(page, 'async function deleteLead(id) {', 'async function restoreLead(id) {');
    assert.match(remove, /Перенести лід «\$\{name\}» в архів\?/);
    assert.match(remove, /await readLeadArchiveResponse\(res, 'Не вдалося перенести лід в архів'\);/);
    assert.match(between(page, 'async function readLeadArchiveResponse(', 'async function deleteLead('), /if \(res\.ok && payload\?\.success === true\) return payload;/);
    assert.match(page, /if \(currentLeadArchived\) \{\n\s+params\.set\('archived', 'only'\);/);
    assert.match(read('leads.html'), /<input type="checkbox" id="leadsShowArchived">\s*<span>Архів \(лише таблиця\)<\/span>/);
    // C-10: the 403 toast is Ukrainian even when the server answers in English.
    assert.match(page, /const serverMessage = typeof payload\.error === 'string' && \/\[а-яіїєґ\]\/i\.test\(payload\.error\) \? payload\.error : '';/);
});
