'use strict';

/**
 * One-off cleanup of children stored twice on one customer card (before migration 519).
 * Used only by scripts/customer-child-duplicates.js, never by the running server.
 *
 * Nothing is deleted. A duplicate gets the existing "superseded" mark, which already
 * hides it from the card, and leaves its lead's sync by changing `source_kind`. What it
 * was before is kept in `source_payload.duplicate_cleanup`, enough to undo a run.
 * Rules and operator steps: docs/specs/child-duplicates-cleanup.md.
 */

const { randomUUID } = require('node:crypto');
const { DEFAULT_BUSINESS_CONTEXT, normalizeBusinessContext } = require('./businessContext');
const { activeBirthdayChildSql } = require('./customerBirthdaySegments');
const { childIdentityName, editedRowSource, mapCustomerChildRow, rememberCardRemovals, showHiddenCopies } = require('./customerChildren');

const LEAD_KIND = 'lead_celebrant';
const LEGACY_KIND = 'legacy_customer_child';
const DUPLICATE_SUFFIX = '_duplicate';
// A row used in any of these is never hidden. The last two come with the birthday call queue.
const KNOWN_CHILD_REFERENCES = new Set(['education_group_members', 'education_attendance', 'birthday_calls', 'booking_children']);
// Words typed instead of a name: two such rows may well be twins.
const PLACEHOLDER_NAMES = new Set([
    'дитина', 'дитинка', 'діти', 'іменинник', 'іменинниця', 'син', 'синок', 'донька', 'дочка', 'доня',
    'хлопчик', 'дівчинка', 'малюк', 'малюка', 'близнюк', 'близнюки', 'двійня', 'ребенок', 'мальчик',
    'девочка', 'сын', 'именинник', 'именинница', 'child', 'kid', 'boy', 'girl', 'test', 'тест'
]);

class ChildDuplicatesError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'ChildDuplicatesError';
        this.code = code;
    }
}

function requireContext(value) {
    const context = String(value || '').trim();
    if (!context || context === 'all' || normalizeBusinessContext(context) !== context) {
        throw new ChildDuplicatesError('INVALID_CONTEXT', 'Exactly one known business context is required');
    }
    return context;
}

function childFacts(raw) {
    const row = mapCustomerChildRow(raw);
    const payload = row.sourcePayload;
    return {
        ...row,
        nameKey: childIdentityName(row),
        // Raw tags on purpose: mapping drops tags it does not recognise.
        dietary: Boolean((raw.dietary_tags || []).length || row.dietaryNote),
        inUse: raw.in_use === true,
        // Any trace of a person's work or of a pending decision.
        touched: row.needsReview || ['manual_review', 'manualReview', 'previous_manual_review', 'previous_source_kind', 'duplicate_cleanup']
            .some(key => Object.hasOwn(payload, key))
    };
}

/** Only an untouched copy made by a sync may be hidden. An unknown source kind counts as a person's row. */
function isPlainCopy(child) {
    return [LEAD_KIND, LEGACY_KIND].includes(child.sourceKind)
        && !child.touched && !child.dietary && !child.inUse && !child.bookingId;
}

function isUsableName(child) {
    const words = child.nameKey.replace(/\d+/g, '').split(' ').filter(Boolean);
    return /\p{L}/u.test(child.nameKey) && !/[,;\r\n]/.test(child.name || '')
        && !words.every(word => PLACEHOLDER_NAMES.has(word));
}

/** Decides one group of rows with the same name and birthday: `{ keep, hide }` or `{ doubt }`. */
function decideGroup(group, card) {
    if (!isUsableName(group[0])) return { doubt: 'placeholder_name' };
    const kept = group.filter(child => !isPlainCopy(child));
    if (kept.length > 1) return { doubt: 'several_rows_with_own_data' };
    const notes = new Set(group.map(child => child.note).filter(Boolean));
    if (notes.size > 1) return { doubt: 'different_notes' };
    const byPreference = [...group].sort((a, b) => (b.sourceKind === LEGACY_KIND) - (a.sourceKind === LEGACY_KIND) || a.id - b.id);
    const candidates = (kept.length ? kept : byPreference).filter(child => !notes.size || child.note);
    if (!candidates.length) return { doubt: 'note_only_on_copy' };
    // Saving the old single-child form would write a hidden legacy row again.
    const legacyMayReturn = !card.some(child => child.sourceKind === 'customer_api');
    const keep = candidates.find(child => !legacyMayReturn
        || !group.some(other => other !== child && other.sourceKind === LEGACY_KIND));
    if (!keep) return { doubt: 'old_form_would_restore_copy' };
    return { keep, hide: group.filter(child => child !== keep) };
}

/** Why two rows with a different name or birthday may still be one child, or null. */
function doubtBetween(a, b) {
    if (isUsableName(a) && a.nameKey === b.nameKey) {
        return a.birthday && b.birthday ? 'same_name_other_birthday' : 'same_name_birthday_missing';
    }
    if (!a.birthday || a.birthday !== b.birthday) return null;
    if (!isUsableName(a) || !isUsableName(b)) return 'same_birthday_name_missing';
    const cameFrom = (edited, copy) => {
        const source = edited.sourcePayload.previous_source_kind === copy.sourceKind
            && String(edited.leadId) === String(copy.leadId) ? editedRowSource(edited) : null;
        return Boolean(source) && childIdentityName(source) === copy.nameKey;
    };
    if (cameFrom(a, b) || cameFrom(b, a)) return 'renamed_on_card';
    if (a.sourcePayload.missing_in_source || b.sourcePayload.missing_in_source) return 'renamed_in_lead';
    return 'different_names';
}

/** Pure: what to do with the rows of one business. `different_names` are separate children. */
function planChildDuplicates(rawRows) {
    const cards = Map.groupBy(rawRows.map(childFacts).filter(child => !child.superseded), child => child.customerId);
    const plan = { certain: [], doubtful: [], sameBirthdayOtherNames: [] };
    for (const [customerId, card] of cards) {
        const identified = card.filter(child => child.nameKey && child.birthday);
        const groups = [...Map.groupBy(identified, child => JSON.stringify([child.nameKey, child.birthday])).values()];
        for (const group of groups.filter(rows => rows.length > 1)) {
            const { doubt, keep, hide } = decideGroup(group, card);
            if (doubt) plan.doubtful.push({ customerId, reason: doubt, childIds: group.map(child => child.id) });
            else for (const child of hide) plan.certain.push({ customerId, child, keep });
        }
        const single = [...groups.map(group => group.find(child => !isPlainCopy(child)) || group[0]), ...card.filter(child => !identified.includes(child))];
        single.forEach((a, index) => single.slice(index + 1).forEach(b => {
            const reason = doubtBetween(a, b);
            if (!reason) return;
            const list = reason === 'different_names' ? plan.sameBirthdayOtherNames : plan.doubtful;
            list.push({ customerId, reason, childIds: [a.id, b.id] });
        }));
    }
    return plan;
}

/** Counts only: no names, phones or ids. */
function summarizePlan(plan) {
    const families = list => new Set(list.map(item => item.customerId)).size;
    const byReason = {};
    for (const { reason } of plan.doubtful) byReason[reason] = (byReason[reason] || 0) + 1;
    return {
        certainRows: plan.certain.length,
        certainFamilies: families(plan.certain),
        doubtfulCases: plan.doubtful.length,
        doubtfulFamilies: families(plan.doubtful),
        doubtfulByReason: byReason,
        affectedFamilies: families([...plan.certain, ...plan.doubtful]),
        sameBirthdayOtherNamesPairs: plan.sameBirthdayOtherNames.length
    };
}

/** Checks the schema and returns the tables that point at children: the call queue may not be installed. */
async function childReferenceTables(client) {
    const { rows } = await client.query(`
        SELECT DISTINCT t.relname AS name
        FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
        WHERE c.contype = 'f' AND c.confrelid = 'public.customer_children'::regclass`);
    const tables = rows.map(row => row.name);
    const unknown = tables.filter(name => !KNOWN_CHILD_REFERENCES.has(name));
    if (unknown.length) {
        throw new ChildDuplicatesError('UNKNOWN_CHILD_REFERENCE', `Unknown tables point at children, review the rules first: ${unknown.join(', ')}`);
    }
    const removals = await client.query("SELECT to_regclass('public.customer_child_removals') IS NOT NULL AS ready");
    if (!removals.rows[0].ready) throw new ChildDuplicatesError('MIGRATION_MISSING', 'Migration 519 is not applied');
    return tables;
}

async function loadChildRows(client, context, customerIds = null) {
    // Only names from KNOWN_CHILD_REFERENCES get here. All of them use child_id.
    const uses = (await childReferenceTables(client)).map(table => `EXISTS (SELECT 1 FROM ${table} used WHERE used.child_id = cc.id)`);
    const { rows } = await client.query(`
        SELECT cc.*,
               (${uses.join(' OR ') || 'FALSE'}) AS in_use
        FROM customer_children cc
        JOIN customers c ON c.id = cc.customer_id
         AND COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = cc.business_context
         AND c.archived_at IS NULL
        WHERE cc.business_context = $1
          AND ($2::int[] IS NULL OR cc.customer_id = ANY($2::int[]))
        ORDER BY cc.customer_id, cc.id`, [context, customerIds]);
    return rows;
}

async function withClient(pool, begin, work) {
    const client = await pool.connect();
    // A lost connection already rejects the running query; without a listener it would also crash.
    client.on('error', () => {});
    try {
        await client.query(begin);
        await client.query("SET LOCAL statement_timeout = '60s'");
        await client.query("SET LOCAL lock_timeout = '5s'");
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

const READ_ONLY = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY';

/** Read-only counts per business. PostgreSQL itself refuses writes in this transaction. */
async function reportChildDuplicates(pool, { businessContext = null } = {}) {
    const only = businessContext === null ? null : requireContext(businessContext);
    return withClient(pool, READ_ONLY, async client => {
        const contexts = only ? [only] : (await client.query(
            'SELECT DISTINCT business_context AS name FROM customer_children ORDER BY 1'
        )).rows.map(row => row.name);
        const businesses = {};
        for (const context of contexts) businesses[context] = summarizePlan(planChildDuplicates(await loadChildRows(client, context)));
        return { mode: 'read-only', changesPerformed: false, businesses };
    });
}

function requireLimit(value, name) {
    if (!Number.isSafeInteger(value) || value < 0) throw new ChildDuplicatesError('INVALID_LIMIT', `${name} must be a whole number`);
    return value;
}

function assertWithinLimit(actual, limit, what) {
    if (actual > limit) throw new ChildDuplicatesError('MORE_THAN_EXPECTED', `Stopped, nothing changed: ${what} ${actual}, approved ${limit}`);
}

function assertPlanWithinLimits(plan, maxRows, maxFamilies) {
    const { certainRows, certainFamilies } = summarizePlan(plan);
    assertWithinLimit(certainRows, maxRows, 'rows');
    assertWithinLimit(certainFamilies, maxFamilies, 'families');
}

// Same order as card and lead saves: the customer first, then the children.
async function lockCards(client, customerIds) {
    await client.query('SELECT id FROM customers WHERE id = ANY($1::int[]) ORDER BY id FOR NO KEY UPDATE', [customerIds]);
    await client.query('SELECT id FROM customer_children WHERE customer_id = ANY($1::int[]) ORDER BY id FOR UPDATE', [customerIds]);
}

const takeRunLock = client => client.query("SELECT pg_advisory_xact_lock(hashtext('customer-child-duplicates'))");

/** Hides the certain duplicates of one business in one transaction. */
async function cleanChildDuplicates(pool, { businessContext, maxRows, maxFamilies, actor }) {
    const context = requireContext(businessContext);
    requireLimit(maxRows, 'maxRows');
    requireLimit(maxFamilies, 'maxFamilies');
    if (!String(actor || '').trim()) throw new ChildDuplicatesError('ACTOR_REQUIRED', 'Say who runs the cleanup');
    const runId = randomUUID();
    return withClient(pool, 'BEGIN', async client => {
        await takeRunLock(client);
        const draft = planChildDuplicates(await loadChildRows(client, context));
        assertPlanWithinLimits(draft, maxRows, maxFamilies);
        const customerIds = [...new Set(draft.certain.map(item => item.customerId))];
        await lockCards(client, customerIds);
        // Decide again on locked rows: a card may have changed meanwhile.
        const plan = planChildDuplicates(await loadChildRows(client, context, customerIds));
        assertPlanWithinLimits(plan, maxRows, maxFamilies);

        for (const { customerId, child, keep } of plan.certain) {
            // Without this the next save of the lead would add the child again.
            const [removalId = null] = await rememberCardRemovals(client, { id: customerId, ctx: context, rows: [child] });
            const updated = await client.query(
                `UPDATE customer_children
                 SET source_payload = source_payload || jsonb_build_object(
                         'manual_review', jsonb_build_object('status', 'superseded', 'superseded', true, 'reason', 'duplicate_cleanup'),
                         'duplicate_cleanup', jsonb_build_object(
                             'run_id', $4::text, 'actor', $5::text, 'cleaned_at', NOW(),
                             'kept_child_id', $6::bigint, 'removal_id', $7::bigint,
                             'source_kind', source_kind, 'updated_at', updated_at::text)),
                     source_kind = source_kind || '${DUPLICATE_SUFFIX}', updated_at = NOW()
                 WHERE id = $1 AND customer_id = $2 AND business_context = $3`,
                [child.id, customerId, context, runId, String(actor).trim(), keep.id, removalId]
            );
            if (updated.rowCount !== 1) throw new ChildDuplicatesError('ROW_CHANGED', 'A row changed during the cleanup, nothing was saved');
        }

        const left = summarizePlan(planChildDuplicates(await loadChildRows(client, context, customerIds)));
        if (left.certainRows) throw new ChildDuplicatesError('CHECK_FAILED', 'Duplicates are left after the cleanup, nothing was saved');
        const summary = summarizePlan(plan);
        return {
            mode: 'clean', businessContext: context, runId: summary.certainRows ? runId : null,
            hiddenRows: summary.certainRows, families: summary.certainFamilies, changesPerformed: summary.certainRows > 0
        };
    });
}

async function loadRunRows(client, context, runId) {
    const { rows } = await client.query(`
        SELECT cc.id, cc.customer_id, cc.lead_id, cc.source_kind, cc.source_payload->'duplicate_cleanup' AS cleanup,
               cc.source_payload #>> '{manual_review,reason}' AS review_reason,
               EXISTS (
                   SELECT 1 FROM customer_children kept
                   WHERE kept.id = (cc.source_payload #>> '{duplicate_cleanup,kept_child_id}')::bigint
                     AND kept.customer_id = cc.customer_id AND ${activeBirthdayChildSql('kept')}
               ) AS child_on_card,
               cc.source_payload #>> '{duplicate_cleanup,source_kind}' = '${LEGACY_KIND}' AND EXISTS (
                   SELECT 1 FROM customer_children taken
                   WHERE taken.customer_id = cc.customer_id AND taken.business_context = cc.business_context
                     AND taken.source_kind = '${LEGACY_KIND}'
               ) AS legacy_place_taken
        FROM customer_children cc
        WHERE cc.business_context = $1 AND cc.source_payload #>> '{duplicate_cleanup,run_id}' = $2
        ORDER BY cc.customer_id, cc.id`, [context, runId]);
    return rows;
}

/** Undoes one cleanup run. Without `apply` it only counts, in a read-only transaction. */
async function restoreChildDuplicates(pool, { businessContext, runId, maxRows, apply = false }) {
    const context = requireContext(businessContext);
    if (!/^[0-9a-f-]{36}$/.test(String(runId || ''))) throw new ChildDuplicatesError('INVALID_RUN', 'The run id from the cleanup is required');
    if (apply) requireLimit(maxRows, 'maxRows');
    return withClient(pool, apply ? 'BEGIN' : READ_ONLY, async client => {
        if (apply) {
            await takeRunLock(client);
            await lockCards(client, [...new Set((await loadRunRows(client, context, runId)).map(row => row.customer_id))]);
        }
        const found = await loadRunRows(client, context, runId);
        // The child left the card after the cleanup: undoing must not bring it back.
        const present = found.filter(row => row.child_on_card);
        // Someone worked on the copy since, or the old card form wrote a new row in its place.
        const rows = present.filter(row => row.source_kind === row.cleanup.source_kind + DUPLICATE_SUFFIX
            && row.review_reason === 'duplicate_cleanup' && !row.legacy_place_taken);
        const summary = {
            businessContext: context, runId, families: new Set(rows.map(row => row.customer_id)).size,
            removedSince: found.length - present.length, changedSince: present.length - rows.length
        };
        if (!apply) return { mode: 'restore-preview', ...summary, rows: rows.length, changesPerformed: false };

        assertWithinLimit(rows.length, maxRows, 'rows');
        let restoredRows = 0;
        for (const [customerId, copies] of Map.groupBy(rows, row => row.customer_id)) {
            restoredRows += await showHiddenCopies(client, { id: customerId, ctx: context, rows: copies });
        }
        return { mode: 'restore', ...summary, restoredRows, changesPerformed: restoredRows > 0 };
    });
}

module.exports = {
    ChildDuplicatesError, planChildDuplicates, summarizePlan,
    reportChildDuplicates, cleanChildDuplicates, restoreChildDuplicates
};
