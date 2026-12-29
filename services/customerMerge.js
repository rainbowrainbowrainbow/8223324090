'use strict';

const { DEFAULT_BUSINESS_CONTEXT, normalizeBusinessContext } = require('./businessContext');
const { normalizePhone } = require('./phone');

/**
 * C-15 (Red block CUSTOMER-MERGE).
 *
 * `previewCustomerMerge` is a read-only review in a READ ONLY transaction.
 * `mergeCustomers` performs the merge in one transaction: transfer-mode
 * references move to the primary card, «Це не дубль» marks are re-keyed, the
 * primary profile is completed from the duplicate (never overwritten) and the
 * duplicate card is archived (S8), not deleted.
 *
 * The apply path stays switched off: POST /api/customers/:id/merge answers
 * 409 CUSTOMER_MERGE_DISABLED and the UI button stays unavailable until the
 * owner approves the CUSTOMER-MERGE block and this flag is turned on in a
 * release.
 */
const CUSTOMER_MERGE_APPLY_ENABLED = false;

// Financial and untyped references are inspected, never reassigned.
const CUSTOMER_MERGE_RELATIONS = Object.freeze([
    { table: 'bookings', label: 'Бронювання', mode: 'transfer' },
    { table: 'conversations', label: 'Діалоги', mode: 'transfer' },
    { table: 'customer_children', label: 'Записи дітей', mode: 'transfer' },
    { table: 'customer_child_removals', label: 'Позначки «Прибрано з картки»', mode: 'transfer' },
    { table: 'birthday_calls', label: 'Дзвінки до дня народження', mode: 'transfer' },
    { table: 'booking_children', label: 'Позначки «Чиє свято»', mode: 'transfer' },
    { table: 'customer_call_optouts', label: 'Позначки «Не дзвонити»', mode: 'transfer' },
    { table: 'lead_customer_links', label: 'Зв’язки з лідами', mode: 'transfer' },
    { table: 'event_reviews', label: 'Відгуки та NPS', mode: 'transfer' },
    { table: 'communication_log', label: 'Історія комунікацій', mode: 'transfer' },
    { table: 'customer_tags', label: 'Теги', mode: 'transfer' },
    { table: 'support_tickets', label: 'Звернення підтримки', mode: 'transfer' },
    { table: 'banquet_groups', label: 'Банкетні групи', mode: 'transfer' },
    // S1 «Це не дубль» marks reference customers through a low/high id pair.
    { table: 'customer_duplicate_dismissals', label: 'Позначки «Це не дубль»', mode: 'rekey',
        columns: Object.freeze(['customer_id_low', 'customer_id_high']) },
    { table: 'certificates', label: 'Захищені записи', mode: 'protected' },
    { table: 'discount_usage', label: 'Захищені записи', mode: 'protected' },
    // Promo code uses count towards per-customer discount limits and paid totals.
    { table: 'promotion_uses', label: 'Захищені записи', mode: 'protected' },
    { table: 'banquet_deposits', label: 'Захищені записи', mode: 'protected' },
    { table: 'graduation_quotes', label: 'Захищені записи', mode: 'protected' },
    { table: 'customer_retention_log', label: 'Історичні записи без зовнішнього ключа', mode: 'review' },
    { table: 'tasks', label: 'Завдання з текстовим посиланням', mode: 'review', typed: true },
    { table: 'hermes_jobs', label: 'Службові процеси з текстовим посиланням', mode: 'review', typed: true },
    { table: 'trusted_qa_runs', label: 'Захищені QA-записи', mode: 'protected', column: 'required_customer_id', text: true }
]);
const RELATION_BY_TABLE = new Map(CUSTOMER_MERGE_RELATIONS.map(relation => [relation.table, relation]));
// Every customers column the merge knows how to combine. Columns added later
// block the merge (CUSTOMER_MERGE_PROFILE_FIELD_UNSUPPORTED) until handled here.
// loyalty_tier_id / birthday_discount_used (migration 017) and archived_at /
// archived_by (migration 470) were the unsupported fields on production pairs.
const KNOWN_CUSTOMER_FIELDS = new Set([
    'id', 'name', 'phone', 'instagram', 'child_name', 'child_birthday', 'source', 'notes',
    'social_identities', 'lead_id', 'business_context', 'total_bookings', 'total_spent',
    'first_visit', 'last_visit', 'average_rating', 'created_at', 'updated_at',
    'loyalty_tier_id', 'birthday_discount_used', 'archived_at', 'archived_by'
]);

class CustomerMergeError extends Error {
    constructor(code, message, status = 409) {
        super(message);
        this.name = 'CustomerMergeError';
        this.code = code;
        this.status = status;
    }
}

function validateMergeInput(primaryId, duplicateId, businessContext) {
    const values = [primaryId, duplicateId];
    if (values.some(value => typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value)))) {
        throw new CustomerMergeError('CUSTOMER_MERGE_INVALID_PAIR', 'Виберіть дві різні картки клієнтів.', 400);
    }
    const ids = values.map(value => Number(value));
    if (ids.some(id => !Number.isSafeInteger(id) || id <= 0 || id > 2147483647) || ids[0] === ids[1]) {
        throw new CustomerMergeError('CUSTOMER_MERGE_INVALID_PAIR', 'Виберіть дві різні картки клієнтів.', 400);
    }
    if (!businessContext || businessContext === 'all' || typeof businessContext !== 'string'
        || normalizeBusinessContext(businessContext) !== businessContext) {
        throw new CustomerMergeError('CUSTOMER_MERGE_INVALID_CONTEXT', 'Виберіть один доступний бізнес.', 400);
    }
    return { primaryId: ids[0], duplicateId: ids[1], businessContext };
}

function identityKey(identity) {
    if (!identity || typeof identity !== 'object') return null;
    const channel = String(identity.channel || identity.type || identity.provider || 'other').toLowerCase();
    const value = identity.handle || identity.username || identity.value || identity.phone || identity.email
        || identity.externalId || identity.external_id || identity.url || identity.href;
    if (!value) return null;
    return channel + ':' + String(value).trim().replace(channel === 'instagram' ? /^@+/ : /^$/, '').toLowerCase();
}

function mergeIdentities(primary, duplicate) {
    const result = [];
    const byKey = new Map();
    for (const values of [primary, duplicate]) {
        if (values !== null && values !== undefined && !Array.isArray(values)) {
            throw new CustomerMergeError('CUSTOMER_MERGE_IDENTITIES_INVALID', 'Контакти потребують ручного уточнення.');
        }
        for (const identity of values || []) {
            const key = identityKey(identity);
            if (!key) throw new CustomerMergeError('CUSTOMER_MERGE_IDENTITIES_INVALID', 'Контакти потребують ручного уточнення.');
            if (byKey.has(key)) {
                if (JSON.stringify(byKey.get(key)) !== JSON.stringify(identity)) {
                    throw new CustomerMergeError('CUSTOMER_MERGE_IDENTITIES_CONFLICT', 'Для одного контакту збережені різні дані. Уточніть їх перед об’єднанням.');
                }
                continue;
            }
            byKey.set(key, identity);
            result.push(identity);
        }
    }
    if (result.length > 12) throw new CustomerMergeError('CUSTOMER_MERGE_IDENTITIES_LIMIT', 'Після об’єднання буде понад 12 контактів. Потрібна ручна перевірка.');
    return result;
}

function customerProfileConflicts(primary, duplicate) {
    const conflicts = [];
    const add = (code, message) => conflicts.push({ code, message });
    for (const field of ['phone', 'instagram']) {
        // X-01/C-15: 0… and +380… of one number are the same contact, not a conflict.
        const normalize = value => field === 'phone'
            ? normalizePhone(value).digits
            : String(value || '').trim().replace(/^@+/, '').toLowerCase();
        const a = normalize(primary[field]);
        const b = normalize(duplicate[field]);
        if (a && b && a !== b) add('CUSTOMER_MERGE_CONTACT_CONFLICT', 'Основні контакти відрізняються. Спочатку уточніть, чи це одна сім’я.');
    }
    for (const [field, value] of Object.entries(duplicate)) {
        if (!KNOWN_CUSTOMER_FIELDS.has(field) && value !== null && value !== undefined && value !== '') {
            add('CUSTOMER_MERGE_PROFILE_FIELD_UNSUPPORTED', 'У картці є додаткові дані, для яких перенесення ще не перевірене.');
            break;
        }
    }
    try { mergeIdentities(primary.social_identities, duplicate.social_identities); }
    catch (error) { add(error.code, error.message); }
    // The duplicate may already be archived; the card that stays must be active.
    if (primary.archived_at) add('CUSTOMER_MERGE_PRIMARY_ARCHIVED', 'Основна картка в архіві. Спочатку поверніть її з архіву.');
    return conflicts;
}

async function readMergeSchema(client) {
    const columns = await client.query(`SELECT table_name, array_agg(column_name::text ORDER BY column_name) AS columns
        FROM information_schema.columns WHERE table_schema = 'public'
        GROUP BY table_name`);
    const tables = new Map(columns.rows.map(row => [row.table_name, new Set(row.columns)]));
    const foreignKeys = await client.query(`SELECT child_ns.nspname AS schema_name, child.relname AS table_name,
            array_agg(child_col.attname::text ORDER BY key.ordinality) AS columns,
            array_agg(parent_col.attname::text ORDER BY key.ordinality) AS referenced_columns
        FROM pg_constraint fk JOIN pg_class parent ON parent.oid = fk.confrelid
        JOIN pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
        JOIN pg_class child ON child.oid = fk.conrelid
        JOIN pg_namespace child_ns ON child_ns.oid = child.relnamespace
        CROSS JOIN LATERAL unnest(fk.conkey) WITH ORDINALITY AS key(attnum, ordinality)
        JOIN pg_attribute child_col ON child_col.attrelid = child.oid AND child_col.attnum = key.attnum
        JOIN pg_attribute parent_col ON parent_col.attrelid = parent.oid AND parent_col.attnum = fk.confkey[key.ordinality]
        WHERE fk.contype = 'f' AND parent_ns.nspname = 'public' AND parent.relname = 'customers'
        GROUP BY fk.oid, child_ns.nspname, child.relname`);
    const customerForeignKeys = new Set();
    const unknown = [];
    for (const row of foreignKeys.rows) {
        const relation = RELATION_BY_TABLE.get(row.table_name);
        const allowedColumns = relation?.mode === 'rekey' ? relation.columns : ['customer_id'];
        if (row.schema_name !== 'public' || !relation
            || row.columns.length !== 1 || !allowedColumns.includes(row.columns[0])
            || row.referenced_columns.length !== 1 || row.referenced_columns[0] !== 'id') {
            unknown.push(row.table_name);
        } else customerForeignKeys.add(row.table_name);
    }
    for (const [table, names] of tables) {
        if ((names.has('customer_id') || (names.has('source_entity_type') && names.has('source_entity_id')))
            && !RELATION_BY_TABLE.has(table)) {
            // A view is not an independently stored reference.
            const kind = await client.query(`SELECT relkind FROM pg_class
                WHERE oid = to_regclass($1)`, ['public.' + table]);
            if (['r', 'p'].includes(kind.rows[0]?.relkind)) unknown.push(table);
        }
    }
    return { tables, customerForeignKeys, unknown: [...new Set(unknown)].sort() };
}

async function readMergeReferences(client, input, schema) {
    const references = [];
    for (const relation of CUSTOMER_MERGE_RELATIONS) {
        const columns = schema.tables.get(relation.table);
        if (!columns) continue;
        if (relation.mode === 'rekey') {
            if ([...relation.columns, 'business_context'].some(column => !columns.has(column))) {
                throw new CustomerMergeError('CUSTOMER_MERGE_SCHEMA_UNSUPPORTED', 'Модель пов’язаних даних змінилася. Об’єднання потребує перевірки.');
            }
            const [low, high] = relation.columns;
            const result = await client.query(`SELECT
                    COUNT(*) FILTER (WHERE r.${low} = $1 OR r.${high} = $1)::int AS primary_count,
                    COUNT(*) FILTER (WHERE r.${low} = $2 OR r.${high} = $2)::int AS duplicate_count,
                    COUNT(*) FILTER (WHERE COALESCE(r.business_context, '${DEFAULT_BUSINESS_CONTEXT}') <> $3)::int AS foreign_business_count
                FROM public.${relation.table} r
                WHERE r.${low} IN ($1, $2) OR r.${high} IN ($1, $2)`,
            [input.primaryId, input.duplicateId, input.businessContext]);
            references.push({ ...relation, ...result.rows[0], hasForeignKey: schema.customerForeignKeys.has(relation.table) });
            continue;
        }
        const required = relation.typed ? ['id', 'source_entity_type', 'source_entity_id'] : ['id', relation.column || 'customer_id'];
        if (required.some(column => !columns.has(column))) {
            throw new CustomerMergeError('CUSTOMER_MERGE_SCHEMA_UNSUPPORTED', 'Модель пов’язаних даних змінилася. Об’єднання потребує перевірки.');
        }
        const reference = 'r.' + (relation.typed ? 'source_entity_id' : relation.column || 'customer_id');
        const idType = relation.typed || relation.text ? 'text' : 'int';
        const typed = relation.typed ? "r.source_entity_type = 'customer' AND " : '';
        const businessViolation = columns.has('business_context')
            ? `COALESCE(r.business_context, '${DEFAULT_BUSINESS_CONTEXT}') <> $3` : 'FALSE AND $3::text IS NOT NULL';
        const result = await client.query(`SELECT
                COUNT(*) FILTER (WHERE ${reference} = $1::${idType})::int AS primary_count,
                COUNT(*) FILTER (WHERE ${reference} = $2::${idType})::int AS duplicate_count,
                COUNT(*) FILTER (WHERE ${businessViolation})::int AS foreign_business_count
            FROM public.${relation.table} r
            WHERE ${typed}${reference} IN ($1::${idType}, $2::${idType})`,
        [input.primaryId, input.duplicateId, input.businessContext]);
        references.push({ ...relation, ...result.rows[0],
            hasForeignKey: schema.customerForeignKeys.has(relation.table) });
    }
    return references;
}

async function readMergeConflicts(client, input, schema, primary, duplicate, references) {
    const blockers = customerProfileConflicts(primary, duplicate);
    const add = (code, message) => blockers.push({ code, message });
    if (schema.unknown.length) add('CUSTOMER_MERGE_REFERENCE_UNSUPPORTED', 'Знайдено залежність, для якої перенесення ще не перевірене.');
    for (const reference of references) {
        if (reference.foreign_business_count) add('CUSTOMER_MERGE_FOREIGN_REFERENCE', 'Пов’язані записи належать різним бізнесам. Потрібна ручна перевірка.');
        if (!reference.duplicate_count) continue;
        if (reference.mode === 'rekey') continue;
        if (reference.mode === 'protected') add('CUSTOMER_MERGE_PROTECTED_HISTORY', 'Друга картка має захищені історичні записи. Їх автоматичне перенесення не входить у цей етап.');
        else if (reference.mode === 'review' || !reference.hasForeignKey) add('CUSTOMER_MERGE_UNTYPED_REFERENCE', 'Є посилання без перевіреного зовнішнього ключа. Спочатку потрібне узгодження цих зв’язків.');
    }
    if (schema.tables.has('lead_customer_links')) {
        const overlap = await client.query(`SELECT 1 FROM lead_customer_links a JOIN lead_customer_links b
            ON a.business_context = b.business_context AND a.lead_id = b.lead_id AND a.link_type = b.link_type
            WHERE a.customer_id = $1 AND b.customer_id = $2 LIMIT 1`, [input.primaryId, input.duplicateId]);
        if (overlap.rows.length) add('CUSTOMER_MERGE_LEAD_LINK_CONFLICT', 'Обидві картки містять той самий зв’язок із лідом. Потрібна перевірка його історії.');
    }
    const children = references.find(reference => reference.table === 'customer_children');
    if (children && Number(children.primary_count) + Number(children.duplicate_count) > 50) {
        add('CUSTOMER_MERGE_CHILD_LIMIT', 'Разом є понад 50 записів дітей. Потрібна ручна перевірка.');
    }
    if (children) {
        const overlap = await client.query(`SELECT 1 FROM customer_children a JOIN customer_children b
            ON a.business_context = b.business_context AND (
                (a.source_kind = 'legacy_customer_child' AND b.source_kind = a.source_kind)
                OR (a.source_kind = 'lead_celebrant' AND b.source_kind = a.source_kind
                    AND a.lead_id = b.lead_id AND a.source_payload->>'celebrant_index' = b.source_payload->>'celebrant_index')
                OR (NULLIF(BTRIM(a.name), '') IS NOT NULL AND LOWER(BTRIM(a.name)) = LOWER(BTRIM(b.name))
                    AND a.birthday IS NOT DISTINCT FROM b.birthday))
            WHERE a.customer_id = $1 AND b.customer_id = $2 LIMIT 1`, [input.primaryId, input.duplicateId]);
        if (overlap.rows.length) add('CUSTOMER_MERGE_CHILD_CONFLICT', 'Записи дітей можуть дублюватися. Уточніть їх перед об’єднанням.');
    }
    if (schema.tables.has('customer_tags')) {
        const overlap = await client.query(`SELECT 1 FROM customer_tags a JOIN customer_tags b ON a.tag = b.tag
            WHERE a.customer_id = $1 AND b.customer_id = $2 LIMIT 1`, [input.primaryId, input.duplicateId]);
        if (overlap.rows.length) add('CUSTOMER_MERGE_TAG_CONFLICT', 'На обох картках є однакові теги. Потрібно узгодити їхню історію.');
    }
    if ((duplicate.child_name || duplicate.child_birthday) && !Number(children?.duplicate_count)) {
        add('CUSTOMER_MERGE_LEGACY_CHILD', 'Дані дитини збережені в старих полях картки. Їх перенесення потрібно перевірити окремо.');
    }
    const parentLinks = [
        ['customers', 'lead_id', 'leads', 'id'],
        ['lead_customer_links', 'lead_id', 'leads', 'customer_id'],
        ['customer_children', 'lead_id', 'leads', 'customer_id'],
        ['customer_child_removals', 'lead_id', 'leads', 'customer_id'],
        ['customer_children', 'booking_id', 'bookings', 'customer_id'],
        ['conversations', 'lead_id', 'leads', 'customer_id'],
        ['event_reviews', 'booking_id', 'bookings', 'customer_id'],
        ['banquet_groups', 'primary_booking_id', 'bookings', 'customer_id']
    ];
    for (const [table, column, parent, owner] of parentLinks) {
        if (!schema.tables.get(table)?.has(column) || !schema.tables.get(parent)?.has('business_context')) continue;
        const mismatch = await client.query(`SELECT 1 FROM public.${table} r
            LEFT JOIN public.${parent} p ON p.id = r.${column}
            WHERE r.${owner} IN ($1, $2) AND r.${column} IS NOT NULL
                AND (p.id IS NULL OR COALESCE(p.business_context, '${DEFAULT_BUSINESS_CONTEXT}') <> $3)
            LIMIT 1`, [input.primaryId, input.duplicateId, input.businessContext]);
        if (mismatch.rows.length) add('CUSTOMER_MERGE_PARENT_REFERENCE', 'Пов’язаний лід або бронювання відсутні чи належать іншому бізнесу. Потрібна ручна перевірка.');
    }
    return [...new Map(blockers.map(blocker => [blocker.code, blocker])).values()];
}

async function buildCustomerMergePlan(client, input) {
    const result = await client.query(`SELECT * FROM customers
        WHERE id = ANY($1::int[]) AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
        ORDER BY id`, [[input.primaryId, input.duplicateId], input.businessContext]);
    if (result.rows.length !== 2) throw new CustomerMergeError('CUSTOMER_MERGE_PAIR_NOT_FOUND', 'Обидві картки мають існувати в обраному бізнесі.', 404);
    const primary = result.rows.find(row => row.id === input.primaryId);
    const duplicate = result.rows.find(row => row.id === input.duplicateId);
    const schema = await readMergeSchema(client);
    const references = await readMergeReferences(client, input, schema);
    const blockers = await readMergeConflicts(client, input, schema, primary, duplicate, references);
    return { input, primary, duplicate, schema, references, blockers };
}

function publicCustomerMergePlan(plan) {
    const profile = customer => ({ id: customer.id, name: customer.name, phone: customer.phone, instagram: customer.instagram });
    return {
        primary: profile(plan.primary), duplicate: profile(plan.duplicate), businessContext: plan.input.businessContext,
        canMerge: CUSTOMER_MERGE_APPLY_ENABLED && plan.blockers.length === 0,
        reviewPassed: plan.blockers.length === 0, blockers: plan.blockers,
        message: CUSTOMER_MERGE_APPLY_ENABLED
            ? 'Це перевірка зв’язків без змін даних.'
            : 'Це перевірка зв’язків без змін даних. Об’єднання залишається недоступним.',
        records: plan.references.filter(reference=>reference.mode !== 'protected')
            .map(reference=>({ key: reference.table, label: reference.label, count: Number(reference.duplicate_count) })),
        fields: ['Лічильники стосуються другої картки в цій парі.',
            'Відсутність виявлених конфліктів не гарантує безпечне об’єднання.',
            'Збіг контактів не доводить, що це одна сім’я.'],
        changesPerformed: false
    };
}

async function previewCustomerMerge(pool, primaryId, duplicateId, businessContext) {
    const input = validateMergeInput(primaryId, duplicateId, businessContext);
    const client = await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await client.query("SET LOCAL statement_timeout = '10s'");
        await client.query("SET LOCAL lock_timeout = '2s'");
        const plan = await buildCustomerMergePlan(client, input);
        await client.query('COMMIT');
        return publicCustomerMergePlan(plan);
    } catch (error) {
        await client.query('ROLLBACK').catch(()=>{});
        throw error;
    } finally { client.release(); }
}

function blankText(value) {
    return value === null || value === undefined || String(value).trim() === '';
}

/**
 * Pure: the primary card after the merge. The primary keeps every value it
 * has; an empty primary field takes the duplicate's value. Notes are appended,
 * never replaced. Only columns present in `columns` are returned.
 */
function mergedPrimaryProfile(primary, duplicate, columns) {
    const updates = {};
    const fill = field => {
        if (columns.has(field) && blankText(primary[field]) && !blankText(duplicate[field])) updates[field] = duplicate[field];
    };
    // Legacy child fields are not copied: children move as customer_children rows.
    for (const field of ['phone', 'instagram', 'source', 'lead_id', 'loyalty_tier_id']) fill(field);
    if (columns.has('notes') && !blankText(duplicate.notes)) {
        const primaryNotes = String(primary.notes || '');
        const duplicateNotes = String(duplicate.notes).trim();
        if (!primaryNotes.includes(duplicateNotes)) {
            updates.notes = primaryNotes.trim() ? `${primaryNotes.trim()}\n\n${duplicateNotes}` : duplicateNotes;
        }
    }
    if (columns.has('social_identities')) {
        const identities = mergeIdentities(primary.social_identities, duplicate.social_identities);
        if (JSON.stringify(identities) !== JSON.stringify(primary.social_identities || [])) updates.social_identities = identities;
    }
    const dateKey = value => (value instanceof Date ? value.toISOString().slice(0, 10) : (value ? String(value).slice(0, 10) : ''));
    // A birthday discount used on either card counts as used: keep the later date.
    if (columns.has('birthday_discount_used') && duplicate.birthday_discount_used
        && (!primary.birthday_discount_used || dateKey(duplicate.birthday_discount_used) > dateKey(primary.birthday_discount_used))) {
        updates.birthday_discount_used = duplicate.birthday_discount_used;
    }
    if (columns.has('first_visit') && duplicate.first_visit
        && (!primary.first_visit || dateKey(duplicate.first_visit) < dateKey(primary.first_visit))) {
        updates.first_visit = duplicate.first_visit;
    }
    return updates;
}

function expectedCountsMismatch(references, expected) {
    if (!expected || typeof expected !== 'object') return false;
    for (const reference of references) {
        if (reference.mode === 'protected') continue;
        if (!Object.prototype.hasOwnProperty.call(expected, reference.table)) continue;
        if (Number(expected[reference.table]) !== Number(reference.duplicate_count)) return true;
    }
    return false;
}

async function rekeyDuplicateDismissals(client, input) {
    const { primaryId, duplicateId } = input;
    // The pair itself is gone after the merge.
    await client.query(`DELETE FROM customer_duplicate_dismissals
        WHERE customer_id_low = LEAST($1::int, $2::int) AND customer_id_high = GREATEST($1::int, $2::int)`,
    [primaryId, duplicateId]);
    await client.query(`INSERT INTO customer_duplicate_dismissals
            (business_context, customer_id_low, customer_id_high, dismissed_by, dismissed_at)
        SELECT business_context, LEAST($1::int, other_id), GREATEST($1::int, other_id), dismissed_by, dismissed_at
        FROM (
            SELECT business_context, dismissed_by, dismissed_at,
                   CASE WHEN customer_id_low = $2 THEN customer_id_high ELSE customer_id_low END AS other_id
            FROM customer_duplicate_dismissals
            WHERE customer_id_low = $2 OR customer_id_high = $2
        ) moved
        WHERE other_id <> $1
        ON CONFLICT DO NOTHING`, [primaryId, duplicateId]);
    const removed = await client.query(`DELETE FROM customer_duplicate_dismissals
        WHERE customer_id_low = $1 OR customer_id_high = $1`, [duplicateId]);
    return removed.rowCount || 0;
}

/**
 * Merges `duplicateId` into `primaryId` in one transaction. Throws
 * CUSTOMER_MERGE_BLOCKED (with `blockers`) when the fresh review is not clean
 * and CUSTOMER_MERGE_PREVIEW_STALE when `expectedCounts` (table -> duplicate
 * count from the preview the user saw) no longer match.
 */
async function mergeCustomers(pool, primaryId, duplicateId, businessContext, { userId = null, expectedCounts = null } = {}) {
    const input = validateMergeInput(primaryId, duplicateId, businessContext);
    const actorId = Number.isSafeInteger(Number(userId)) && Number(userId) > 0 ? Number(userId) : null;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL statement_timeout = '30s'");
        await client.query("SET LOCAL lock_timeout = '5s'");
        await client.query(`SELECT id FROM customers
            WHERE id = ANY($1::int[]) AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
            ORDER BY id FOR UPDATE`, [[input.primaryId, input.duplicateId], input.businessContext]);
        const plan = await buildCustomerMergePlan(client, input);
        if (plan.blockers.length) {
            const error = new CustomerMergeError('CUSTOMER_MERGE_BLOCKED', 'Об’єднання зупинено: перевірка знайшла конфлікти.');
            error.blockers = plan.blockers;
            throw error;
        }
        if (expectedCountsMismatch(plan.references, expectedCounts)) {
            throw new CustomerMergeError('CUSTOMER_MERGE_PREVIEW_STALE', 'Дані змінилися після перевірки. Відкрийте перевірку ще раз.');
        }

        const moved = {};
        for (const reference of plan.references) {
            if (!Number(reference.duplicate_count)) continue;
            if (reference.mode === 'transfer') {
                const result = await client.query(`UPDATE public.${reference.table} SET customer_id = $1 WHERE customer_id = $2`,
                    [input.primaryId, input.duplicateId]);
                moved[reference.table] = result.rowCount || 0;
            } else if (reference.mode === 'rekey') {
                moved[reference.table] = await rekeyDuplicateDismissals(client, input);
            }
        }

        const customerColumns = plan.schema.tables.get('customers') || new Set();
        const updates = mergedPrimaryProfile(plan.primary, plan.duplicate, customerColumns);
        if (customerColumns.has('average_rating') && moved.event_reviews && plan.schema.tables.get('event_reviews')?.has('rating')) {
            const rating = await client.query(`SELECT ROUND(AVG(rating)::numeric, 2) AS average_rating
                FROM event_reviews WHERE customer_id = $1 AND rating IS NOT NULL`, [input.primaryId]);
            updates.average_rating = rating.rows[0]?.average_rating ?? null;
        }
        const fields = Object.keys(updates);
        if (fields.length || customerColumns.has('updated_at')) {
            const assignments = fields.map((field, index) => field === 'social_identities'
                ? `${field} = $${index + 3}::jsonb` : `${field} = $${index + 3}`);
            if (customerColumns.has('updated_at')) assignments.push('updated_at = NOW()');
            const values = fields.map(field => field === 'social_identities' ? JSON.stringify(updates[field]) : updates[field]);
            await client.query(`UPDATE customers SET ${assignments.join(', ')}
                WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
            [input.primaryId, input.businessContext, ...values]);
        }

        // The duplicate is archived (S8), not deleted: it keeps its own phone and
        // name for a manual restore, but no longer owns links or identities.
        if (!customerColumns.has('archived_at')) {
            throw new CustomerMergeError('CUSTOMER_MERGE_SCHEMA_UNSUPPORTED', 'Архів клієнтів недоступний. Об’єднання потребує перевірки.');
        }
        const duplicateParams = [input.duplicateId, input.businessContext];
        const param = value => { duplicateParams.push(value); return '$' + duplicateParams.length; };
        const duplicateSets = ['archived_at = COALESCE(archived_at, NOW())'];
        if (customerColumns.has('archived_by')) duplicateSets.push(`archived_by = COALESCE(archived_by, ${param(actorId)}::int)`);
        if (customerColumns.has('lead_id')) duplicateSets.push('lead_id = NULL');
        if (customerColumns.has('social_identities')) duplicateSets.push("social_identities = '[]'::jsonb");
        if (customerColumns.has('notes')) {
            duplicateSets.push(`notes = CONCAT_WS(E'\\n\\n', NULLIF(BTRIM(notes), ''), ${param(`Об’єднано з карткою клієнта #${input.primaryId}.`)}::text)`);
        }
        if (customerColumns.has('updated_at')) duplicateSets.push('updated_at = NOW()');
        await client.query(`UPDATE customers SET ${duplicateSets.join(', ')}
            WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`, duplicateParams);

        await client.query('COMMIT');
        return {
            merged: true,
            primaryId: input.primaryId,
            duplicateId: input.duplicateId,
            businessContext: input.businessContext,
            moved,
            profileFields: fields.filter(field => field !== 'average_rating'),
            duplicateArchived: true
        };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally { client.release(); }
}

function isCustomerMergeApplyEnabled() {
    return CUSTOMER_MERGE_APPLY_ENABLED;
}

module.exports = { CUSTOMER_MERGE_APPLY_ENABLED, CUSTOMER_MERGE_RELATIONS, CustomerMergeError, validateMergeInput, mergeIdentities,
    customerProfileConflicts, readMergeSchema, publicCustomerMergePlan, previewCustomerMerge,
    mergedPrimaryProfile, mergeCustomers, isCustomerMergeApplyEnabled };
