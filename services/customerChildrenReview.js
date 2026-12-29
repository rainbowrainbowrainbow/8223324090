'use strict';

const {
    CustomerChildrenError,
    childIdentityName,
    listCustomerChildren
} = require('./customerChildren');

const REVIEW_SOURCE = 'customer_children_manual_review';
// A reviewed row is a card edit: the same kind keeps it safe from the next lead sync.
const REVIEWED_KIND = 'customer_api';

function childInGroupError(message, childId) {
    return new CustomerChildrenError(message, { status: 409, code: 'CUSTOMER_CHILD_IN_USE', details: { childId } });
}

async function childrenInEducation(client, { ctx, ids }) {
    if (!ids.length) return new Set();
    const { rows } = await client.query(
        `SELECT child_id FROM education_group_members WHERE business_context = $1 AND child_id = ANY($2::bigint[])
         UNION
         SELECT child_id FROM education_attendance WHERE business_context = $1 AND child_id = ANY($2::bigint[])`,
        [ctx, ids]
    );
    return new Set(rows.map(row => Number(row.child_id)));
}

/** Which reviewed row each answer is about. The form sends the id; older pages do not. */
function pairAnswers(children, sources) {
    const free = new Set(sources);
    const pairs = new Array(children.length).fill(null);
    const take = (index, fits) => {
        const found = [...free].filter(fits);
        if (pairs[index] || found.length !== 1) return;
        [pairs[index]] = found;
        free.delete(found[0]);
    };
    children.forEach((child, index) => take(index, row => child.id && Number(row.id) === child.id));
    children.forEach((child, index) => take(index, row => childIdentityName(row) && childIdentityName(row) === childIdentityName(child)));
    if (children.length === 1 && free.size === 1) take(0, () => true);
    return { pairs, unanswered: [...free] };
}

/**
 * The child already on the card that an answer describes. A missing date counts as
 * the same child only for one candidate; two different dates never do.
 */
function findSameChild(child, rows, answered) {
    const name = childIdentityName(child);
    if (!name) return null;
    const named = rows.filter(row => childIdentityName(row) === name);
    const exact = named.find(row => row.birthday && row.birthday === child.birthday);
    if (exact) return exact;
    const possible = named.filter(row => !answered.has(row) && (!row.birthday || !child.birthday));
    return possible.length === 1 ? possible[0] : null;
}

function provenanceOf(row) {
    if (row.sourcePayload.previous_source_kind) {
        const previous = row.sourcePayload.previous_source_payload || {};
        return {
            previous_source_kind: row.sourcePayload.previous_source_kind,
            previous_source_payload: row.sourcePayload.missing_in_source ? { ...previous, missing_in_source: true } : previous
        };
    }
    if (row.sourceKind === REVIEWED_KIND) return {};
    return { previous_source_kind: row.sourceKind, previous_source_payload: withSourceChild(row) };
}

// The lead must recognise its child after the review changed the name.
function withSourceChild(row) {
    const payload = row.sourcePayload;
    if (payload.source_child || payload.celebrant || payload.lead_celebrants) return payload;
    return { ...payload, source_child: { name: row.name, birthday: row.birthday, ageSnapshot: row.ageSnapshot, note: row.note } };
}

async function saveReviewed(client, { id, ctx, row, child, payload, leadId }) {
    await client.query(
        `UPDATE customer_children
         SET name = $4, birthday = $5, age_snapshot = $6, note = $7, source_kind = $8, source_payload = $9::jsonb,
             dietary_tags = $10::text[], dietary_note = $11, lead_id = $12, updated_at = NOW()
         WHERE id = $1 AND customer_id = $2 AND business_context = $3`,
        [row.id, id, ctx, child.name, child.birthday, child.ageSnapshot, child.note, REVIEWED_KIND, JSON.stringify(payload),
            child.dietaryTags, child.dietaryNote, leadId]
    );
}

async function supersede(client, { id, ctx, row, review, sourceKind = row.sourceKind }) {
    await client.query(
        `UPDATE customer_children
         SET source_kind = $4, source_payload = $5::jsonb, updated_at = NOW()
         WHERE id = $1 AND customer_id = $2 AND business_context = $3`,
        [row.id, id, ctx, sourceKind,
            JSON.stringify({ ...row.sourcePayload, manual_review: { ...(row.manualReview || {}), ...review, superseded: true } })]
    );
}

function joinNotes(...notes) {
    return [...new Set(notes.map(note => String(note || '').trim()).filter(Boolean))].join('; ').slice(0, 1000) || null;
}

/** Nothing known about either row is lost: both may carry an allergy. */
function mergeChild(child, other) {
    return {
        ...child,
        birthday: child.birthday || other.birthday,
        ageSnapshot: child.ageSnapshot ?? other.ageSnapshot,
        note: joinNotes(child.note, other.note),
        dietaryTags: [...new Set([...child.dietaryTags, ...other.dietaryTags])].slice(0, 20),
        dietaryNote: joinNotes(child.dietaryNote, other.dietaryNote)
    };
}

/**
 * Saves a person's answer about the reviewed children of one customer. The reviewed
 * row keeps its id, so an education group, attendance and calls stay with the child.
 * If the answer names a child that is already on the card, the two become one row.
 * Runs inside the caller's transaction with the customer locked.
 */
async function resolveChildrenReview(client, { customerId: id, businessContext: ctx, sourceIds, children, reviewNote = null, reviewedBy = null, reviewedAt }) {
    const all = await listCustomerChildren(id, ctx, { client, lock: true });
    const active = all.filter(row => !row.superseded);
    const sources = active.filter(row => sourceIds.includes(Number(row.id)));
    const { pairs, unanswered } = pairAnswers(children, sources);
    const inEducation = await childrenInEducation(client, { ctx, ids: active.map(row => Number(row.id)) });
    const studies = row => inEducation.has(Number(row.id));

    const lost = unanswered.find(studies);
    if (lost) {
        throw childInGroupError(
            `Дитину «${lost.name || 'без імені'}» не можна прибрати: вона є в навчальній групі або журналі відвідування. Зміни не збережено.`,
            Number(lost.id)
        );
    }

    const review = {
        status: 'resolved', resolved_at: reviewedAt, resolved_by: reviewedBy, review_note: reviewNote,
        replacement_count: children.length, original_preserved: true
    };
    const basePayload = index => ({
        source: REVIEW_SOURCE, copy_rule: 'manual_review_resolution', reviewed_at: reviewedAt, reviewed_by: reviewedBy,
        review_note: reviewNote, source_child_ids: sourceIds, input_index: index
    });
    for (const row of unanswered) await supersede(client, { id, ctx, row, review });

    const answered = new Set();
    let onCard = active.filter(row => !sources.includes(row));
    for (const [index, child] of children.entries()) {
        const source = pairs[index];
        const same = findSameChild(child, onCard, answered);
        if (!source && !same) {
            await client.query(
                `INSERT INTO customer_children (
                    business_context, customer_id, name, birthday, age_snapshot, note,
                    source_kind, source_payload, sort_order, dietary_tags, dietary_note
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, 'manual_review', $7::jsonb, $8, $9::text[], $10)`,
                [ctx, id, child.name, child.birthday, child.ageSnapshot, child.note,
                    JSON.stringify({ ...basePayload(index), original_preserved_in_source_rows: true }),
                    100 + index, child.dietaryTags, child.dietaryNote]
            );
            continue;
        }
        if (source && same && studies(source) && studies(same)) {
            throw childInGroupError(
                `«${child.name}» уже є на картці, і обидва записи мають навчальну групу або відвідування. `
                + 'Спершу залиште дитину в групах під одним записом. Зміни не збережено.',
                Number(same.id)
            );
        }
        // The row with a group or attendance stays; otherwise the one the lead already lists.
        const keepSource = source && (!same || studies(source));
        const row = keepSource ? source : same;
        const other = source && same ? (keepSource ? same : source) : null;
        // The lead dropped the kept row and lists the other one: from now on the kept row
        // answers for it, or the next lead save adds the child again.
        const takesPlace = Boolean(keepSource && other?.leadId && source.sourcePayload.missing_in_source);
        const origin = takesPlace ? other : row;
        const merged = same ? mergeChild(child, same) : child;
        await saveReviewed(client, {
            id, ctx, row, child: merged, leadId: origin.leadId,
            payload: {
                ...basePayload(index),
                original_child: { name: row.name, birthday: row.birthday, ageSnapshot: row.ageSnapshot, note: row.note,
                    dietaryTags: row.dietaryTags, dietaryNote: row.dietaryNote },
                ...provenanceOf(origin)
            }
        });
        if (other) {
            await supersede(client, {
                id, ctx, row: other, review: { ...review, replaced_by_child_id: Number(row.id) },
                sourceKind: takesPlace ? 'manual_review_replaced' : other.sourceKind
            });
        }
        const saved = { ...row, ...merged };
        onCard = [...onCard.filter(item => item !== row && item !== other), saved];
        answered.add(saved);
    }
}

module.exports = { resolveChildrenReview };
