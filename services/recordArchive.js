'use strict';

/**
 * X-11 (DELETE-ARCHIVE): customers and leads are archived instead of deleted.
 *
 * An archived row keeps every link (bookings, certificates, children,
 * lead_customer_links, conversations, CRM journal). Listing reads (lists,
 * search, counters, dashboards, duplicate checks, exports, audiences) hide
 * archived rows by default through `activeRecordSql`; lookups by an explicit
 * id from a linked record still see them, so bookings keep their customer.
 */

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');

const ARCHIVE_TABLES = Object.freeze({
    customers: Object.freeze({ table: 'customers', nameColumn: 'name' }),
    leads: Object.freeze({ table: 'leads', nameColumn: 'client_name' })
});

const ARCHIVE_VIEWS = new Set(['active', 'archived']);

function columnRef(alias, column) {
    return alias ? `${alias}.${column}` : column;
}

/** SQL predicate: the row is not archived. */
function activeRecordSql(alias = '') {
    return `${columnRef(alias, 'archived_at')} IS NULL`;
}

/** SQL predicate: the row is archived. */
function archivedRecordSql(alias = '') {
    return `${columnRef(alias, 'archived_at')} IS NOT NULL`;
}

/**
 * `?archived=only|1|true` (or `?view=archived`) opens the archive view;
 * everything else is the default active view.
 */
function parseArchiveView(query = {}) {
    const raw = String(query?.archived ?? '').trim().toLowerCase();
    if (['only', '1', 'true', 'yes', 'archived'].includes(raw)) return 'archived';
    const view = String(query?.view ?? '').trim().toLowerCase();
    if (view === 'archived') return 'archived';
    return 'active';
}

function archiveViewSql(view, alias = '') {
    return view === 'archived' ? archivedRecordSql(alias) : activeRecordSql(alias);
}

function archiveTable(kind) {
    const spec = ARCHIVE_TABLES[kind];
    if (!spec) throw new Error(`Unknown archive table: ${kind}`);
    return spec;
}

function positiveId(value) {
    const id = Number(value);
    return Number.isInteger(id) && id > 0 ? id : null;
}

function actorId(value) {
    const id = Number(value);
    return Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * Archive or restore one record in the given business. Returns
 * `{ status: 'archived'|'restored'|'unchanged'|'not_found', record }`.
 * Idempotent: archiving an archived row (or restoring an active one) is
 * `unchanged` and keeps the original archive stamp.
 */
async function setRecordArchived(queryable, kind, { id, businessContext, userId = null, archived }) {
    const { table, nameColumn } = archiveTable(kind);
    const recordId = positiveId(id);
    if (!recordId) return { status: 'not_found', record: null };
    const context = businessContext || DEFAULT_BUSINESS_CONTEXT;
    const scopeSql = `id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`;

    const updated = archived
        ? await queryable.query(
            `UPDATE ${table}
                SET archived_at = NOW(), archived_by = $3, updated_at = NOW()
              WHERE ${scopeSql} AND archived_at IS NULL
          RETURNING id, ${nameColumn} AS name, archived_at, archived_by`,
            [recordId, context, actorId(userId)]
        )
        : await queryable.query(
            `UPDATE ${table}
                SET archived_at = NULL, archived_by = NULL, updated_at = NOW()
              WHERE ${scopeSql} AND archived_at IS NOT NULL
          RETURNING id, ${nameColumn} AS name, archived_at, archived_by`,
            [recordId, context]
        );
    if (updated.rows?.length) {
        return { status: archived ? 'archived' : 'restored', record: updated.rows[0] };
    }

    const existing = await queryable.query(
        `SELECT id, ${nameColumn} AS name, archived_at, archived_by
           FROM ${table}
          WHERE ${scopeSql}
          LIMIT 1`,
        [recordId, context]
    );
    if (!existing.rows?.length) return { status: 'not_found', record: null };
    return { status: 'unchanged', record: existing.rows[0] };
}

function archiveRecord(queryable, kind, options = {}) {
    return setRecordArchived(queryable, kind, { ...options, archived: true });
}

function restoreRecord(queryable, kind, options = {}) {
    return setRecordArchived(queryable, kind, { ...options, archived: false });
}

function archiveResponse(result) {
    const record = result?.record || {};
    return {
        success: true,
        archived: Boolean(record.archived_at),
        archivedAt: record.archived_at || null,
        unchanged: result?.status === 'unchanged',
        id: record.id ?? null,
        name: record.name ?? null
    };
}

module.exports = {
    ARCHIVE_TABLES,
    ARCHIVE_VIEWS,
    activeRecordSql,
    archivedRecordSql,
    archiveRecord,
    archiveResponse,
    archiveViewSql,
    parseArchiveView,
    restoreRecord,
    setRecordArchived
};
