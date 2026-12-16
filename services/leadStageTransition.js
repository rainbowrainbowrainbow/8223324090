'use strict';

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { linkBusinessContext, positiveRecordId, assertLeadReference, requireParentUpdate, withLeadSavepoint } = require('./leadReferenceIntegrity');

const LEAD_STAGE_TO_STATUS = Object.freeze({
  new: 'new',
  contacted: 'contact',
  info_sent: 'contact',
  deal: 'proposal',
  deposit_received: 'booked',
  waiting: 'booked',
  completed: 'completed',
  closed: 'completed',
  lost: 'lost',
});

const LEAD_PIPELINE_STAGE_ORDER = Object.freeze([
  'new',
  'contacted',
  'info_sent',
  'deal',
  'deposit_received',
  'waiting',
  'completed',
  'closed',
  'lost',
]);

const VALID_LEAD_PIPELINE_STAGES = new Set(LEAD_PIPELINE_STAGE_ORDER);

class LeadStageTransitionError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'LeadStageTransitionError';
    this.statusCode = options.statusCode || 400;
    this.code = options.code || 'lead_stage_transition_error';
    this.currentLead = options.currentLead || null;
  }
}

function cleanText(value, maxLength = 500) {
  if (value === undefined || value === null) return '';
  const text = String(value).trim();
  return text ? text.slice(0, maxLength) : '';
}

function parseLeadId(value) {
  return positiveRecordId(value);
}

function normalizeLeadStage(value) {
  const stage = cleanText(value, 50);
  return VALID_LEAD_PIPELINE_STAGES.has(stage) ? stage : '';
}

function leadStatusForStage(stage) {
  return LEAD_STAGE_TO_STATUS[stage] || '';
}

function requireValidLeadStage(value) {
  const stage = normalizeLeadStage(value);
  if (!stage) {
    throw new LeadStageTransitionError('Некоректний pipeline_stage', {
      statusCode: 400,
      code: 'invalid_pipeline_stage'
    });
  }
  return stage;
}

function normalizeLostReason(value) {
  return cleanText(value, 500);
}

function appendWhereBusinessContext(alias = '') {
  const prefix = alias ? `${alias}.` : '';
  return `COALESCE(${prefix}business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`;
}

async function logLeadStageChange(queryable, { leadId, oldStage, newStage, oldStatus, newStatus, userId, source, details }) {
  await queryable.query(`
    INSERT INTO lead_interactions (lead_id, user_id, type, summary, details, created_at)
    VALUES ($1, $2, 'status_change', $3, $4::jsonb, NOW())
  `, [
    leadId,
    userId || null,
    `Pipeline: ${oldStage || 'new'} -> ${newStage || 'new'}`,
    JSON.stringify({
      ...(details && typeof details === 'object' ? details : {}),
      oldStage: oldStage || 'new',
      newStage: newStage || 'new',
      oldStatus: oldStatus || null,
      newStatus: newStatus || null,
      source: source || 'leadStageTransition'
    })
  ]);
}

function transitionChanged(previousLead = {}, updatedLead = {}, targetStage = '') {
  const oldStage = previousLead.pipeline_stage || 'new';
  const newStage = updatedLead.pipeline_stage || targetStage || 'new';
  return {
    oldStage,
    newStage,
    oldStatus: previousLead.status || leadStatusForStage(oldStage) || 'new',
    newStatus: updatedLead.status || leadStatusForStage(newStage) || 'new',
    changed: oldStage !== newStage,
    enteredDepositStage: oldStage !== 'deposit_received' && newStage === 'deposit_received'
  };
}

// A lead keeps its first live booking: a second booking for the same lead must
// not overwrite it (X-07). The link is replaced only when it is empty or the
// stored booking was cancelled.
function replaceableLeadBookingSql(column = 'leads.booking_id') {
  return `(${column} IS NULL OR EXISTS (
       SELECT 1 FROM bookings linked_booking
       WHERE linked_booking.id = ${column}
         AND LOWER(COALESCE(NULLIF(BTRIM(linked_booking.status), ''), 'confirmed')) = 'cancelled'
     ))`;
}

function bookingAssignmentSql(paramRef, preserveActiveBooking) {
  return preserveActiveBooking
    ? `booking_id = CASE WHEN ${replaceableLeadBookingSql('leads.booking_id')} THEN ${paramRef} ELSE leads.booking_id END`
    : `booking_id = ${paramRef}`;
}

async function updateBookingOnly(queryable, { leadId, businessContext, bookingId, preserveActiveBooking = false }) {
  if (!bookingId) return null;
  const result = await queryable.query(
    `UPDATE leads
     SET ${bookingAssignmentSql('$3', preserveActiveBooking)},
         booked_at = COALESCE(booked_at, NOW()),
         updated_at = NOW()
     WHERE id = $1
       AND ${appendWhereBusinessContext()}
     RETURNING *`,
    [leadId, businessContext, String(bookingId)]
  );
  requireParentUpdate(result);
  return result.rows[0] || null;
}

async function transitionLeadStage(queryable, options = {}) {
  const leadId = parseLeadId(options.leadId);
  const businessContext = linkBusinessContext(options.businessContext);
  const targetStage = requireValidLeadStage(options.targetStage || options.pipelineStage);
  const targetStatus = leadStatusForStage(targetStage);
  const lostReason = normalizeLostReason(options.lostReason);
  const source = cleanText(options.source, 100) || 'leadStageTransition';
  const bookingId = cleanText(options.bookingId, Number.MAX_SAFE_INTEGER);
  const preserveActiveBooking = options.preserveActiveBooking === true;
  // Only for a booking row that no longer exists: the dangling link is cleared.
  const clearBooking = options.clearBooking === true && !bookingId;
  // X-11: booking-driven moves leave an archived lead alone (it is read-only until restored).
  const skipArchived = options.skipArchived === true;
  const transitionDetails = options.transitionDetails && typeof options.transitionDetails === 'object'
    ? options.transitionDetails
    : null;
  const allowedFromStages = options.allowedFromStages instanceof Set
    ? options.allowedFromStages
    : (Array.isArray(options.allowedFromStages) ? new Set(options.allowedFromStages) : null);

  if (!leadId) {
    throw new LeadStageTransitionError('Некоректний ID ліда', {
      statusCode: 400,
      code: 'invalid_lead_id'
    });
  }
  if (targetStage === 'lost' && !lostReason) {
    throw new LeadStageTransitionError('Для етапу lost потрібна причина втрати', {
      statusCode: 400,
      code: 'lost_reason_required'
    });
  }

  return withLeadSavepoint(queryable, 'lead_stage_transition', async () => {
  const previousResult = await queryable.query(
    `SELECT *
     FROM leads
     WHERE id = $1
       AND ${appendWhereBusinessContext()}
     FOR UPDATE`,
    [leadId, businessContext]
  );
  const previousLead = previousResult.rows[0] || null;
  if (!previousLead) {
    throw new LeadStageTransitionError('Lead not found', {
      statusCode: 404,
      code: 'lead_not_found'
    });
  }

  if (skipArchived && previousLead.archived_at) {
    const oldStage = previousLead.pipeline_stage || 'new';
    const oldStatus = previousLead.status || leadStatusForStage(oldStage) || 'new';
    return {
      previousLead,
      updatedLead: previousLead,
      oldStage,
      newStage: oldStage,
      oldStatus,
      newStatus: oldStatus,
      changed: false,
      enteredDepositStage: false,
      skipped: true,
      skipReason: 'lead_archived'
    };
  }

  if (bookingId || (previousLead.booking_id && !clearBooking)) {
    await assertLeadReference(queryable, 'bookings', bookingId || previousLead.booking_id, businessContext);
  }
  if (previousLead.program_id) await assertLeadReference(queryable, 'products', previousLead.program_id, businessContext);

  const oldStage = previousLead.pipeline_stage || 'new';
  if (allowedFromStages && !allowedFromStages.has(oldStage)) {
    const bookingUpdatedLead = await updateBookingOnly(queryable, { leadId, businessContext, bookingId, preserveActiveBooking });
    return {
      previousLead,
      updatedLead: bookingUpdatedLead || previousLead,
      oldStage,
      newStage: bookingUpdatedLead?.pipeline_stage || oldStage,
      oldStatus: previousLead.status || leadStatusForStage(oldStage) || 'new',
      newStatus: bookingUpdatedLead?.status || previousLead.status || leadStatusForStage(oldStage) || 'new',
      changed: false,
      enteredDepositStage: false,
      skipped: true,
      skipReason: 'stage_not_allowed'
    };
  }

  const updates = [
    'pipeline_stage = $3',
    'status = $4',
    'updated_at = NOW()'
  ];
  const params = [leadId, businessContext, targetStage, targetStatus];
  if (targetStatus === 'booked') updates.push('booked_at = COALESCE(booked_at, NOW())');
  if (targetStatus === 'contact') updates.push('last_contact_at = COALESCE(last_contact_at, NOW())');
  if (targetStage === 'lost') {
    params.push(lostReason);
    updates.push(`lost_reason = $${params.length}`);
  }
  if (bookingId) {
    params.push(bookingId);
    updates.push(bookingAssignmentSql(`$${params.length}`, preserveActiveBooking));
  } else if (clearBooking) {
    updates.push('booking_id = NULL');
  }

  const updatedResult = await queryable.query(
    `UPDATE leads
     SET ${updates.join(', ')}
     WHERE id = $1
       AND ${appendWhereBusinessContext()}
     RETURNING *`,
    params
  );
  requireParentUpdate(updatedResult);
  const updatedLead = updatedResult.rows[0];
  const transition = transitionChanged(previousLead, updatedLead, targetStage);
  if (transition.changed) {
    await logLeadStageChange(queryable, {
      leadId,
      oldStage: transition.oldStage,
      newStage: transition.newStage,
      oldStatus: transition.oldStatus,
      newStatus: transition.newStatus,
      userId: options.userId || null,
      source,
      details: transitionDetails
    });
  }

  return {
    previousLead,
    updatedLead,
    ...transition,
    skipped: false,
    skipReason: null
  };
  });
}

module.exports = {
  LEAD_PIPELINE_STAGE_ORDER,
  replaceableLeadBookingSql,
  LeadStageTransitionError,
  transitionLeadStage
};
