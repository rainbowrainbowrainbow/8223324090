/**
 * routes/bookings.js — Booking CRUD endpoints
 */
const router = require('express').Router();
const { pool, generateBookingNumber } = require('../db');
const {
    validateDate,
    validateTime,
    validateId,
    mapBookingRow,
    mapBookingRowWithVersion: mapBookingRowWithVersionFromService,
    checkServerConflicts,
    checkServerDuplicate,
    checkRoomConflict,
    timeToMinutes,
    minutesToTime,
    normalizeBookingStatus,
    lockBookingConflictResources,
    isLineConflictBlockingLine,
    isRoomConflictBlockingRoom,
    findRoomConflictAmongCandidates,
    BANQUET_SERVICE_LINE_ID,
    validateBanquetCreationContext,
    validateBookingWithinWorkingHours
} = require('../services/booking');
const { isStandaloneRoomBooking, validateRoomReservation, syncRoomReminder } = require('../services/bookingRoomReservation');

function mapBookingRowWithVersion(row) {
    if (typeof mapBookingRowWithVersionFromService === 'function') {
        return mapBookingRowWithVersionFromService(row);
    }
    const booking = mapBookingRow(row);
    if (row?.updated_at_version_token) booking.updatedAtVersion = row.updated_at_version_token;
    return booking;
}

const { normalizePinataFields } = require('../services/pinataMode');
const { assertBookingLinkedParent } = require('../services/bookingLinkOwnership');
const party = require('../services/bookingParty');
const { syncOffer, sanitizeOffer } = require('../services/bookingPromotion');
const bookingNotifications = require('../services/bookingNotifications');
const { detachVisit, settleFees, settleVisits, shareVisitBeforeLeaving } = require('../services/bookingVisits');
const { setTravelFee, withTravelFee } = require('../services/travelFee');
const { travelFee, withoutTravelFee } = require('../js/booking-form-parts');
const { notifyTelegram } = require('../services/telegram');
const { processBookingAutomation } = require('../services/bookingAutomation');
const { insertHistory } = require('../services/historyLog');
const { redeemCertificateInTransaction } = require('../services/certificateRedemption');
const { prepareLeadWrite, recordLeadWrite, conflict: leadWriteConflict } = require('../services/leadBookingWrite');
const { attachLeadBookingLink, ensureLeadForBooking } = require('../services/leadBookingLink');
const { syncLeadStagesForBooking } = require('../services/leadBookingStageSync');
const { applyBookingPackage, applyBookingPackageEntryCharge, bookingPackageAudit, savedMenuPositions } = require('../services/bookingPackage');
const { assertMenuPortions, assertWholeMenuTotal } = require('../services/menuPortions');
const { kitchenServingChanged } = require('../services/kitchenQueue');
const { loadBanquetPreorderRuleContract, sanitizeBanquetPreorderRuleContract } = require('../services/banquetPreorderRules');
const { buildFinalizedBanquetMenuPackage } = require('../services/banquetMenuFinalization');
const { syncBanquetActualMenuTask } = require('../services/banquetMenuTaskSync');
const { syncBookingPreparationTasks } = require('../services/bookingPreparationTaskSync');
const { buildBanquetSummary, normalizeBanquetSummaryMode } = require('../services/banquetSummary');
const {
    buildBanquetSummaryPdfBuffer,
    banquetSummaryPdfFilename
} = require('../services/banquetSummaryPdf');
const { loadBanquetTermsDefaults, snapshotBanquetTermsForBooking } = require('../services/banquetTerms');
const { graduationCardInput, graduationExtra, moveGraduationExtra } = require('../services/graduationBookingCard');
const { depositOfSavedBooking, upsertManagerBookingDeposit, syncDepositEventDate } = require('../services/banquetDeposits');
const { depositMoneyState } = require('../services/depositMoneyState');
const { toPostgresDateOnly } = require('../services/postgresDateOnly');
const {
    loadBanquetGroupByBookingId,
    loadBanquetGroupById,
    reconcileBanquetGroupForBooking,
    createBanquetGroupInTransaction,
    bookingPackageHasBanquetData,
    lockAndResolveGroupTicketOwner,
    persistDerivedBookingSetMetadata,
    validateSingleBookingActivitySetUpdate
} = require('../services/banquetGroups');
const { applyEffectiveBookingPrice, refreshMultiActivityPriceTotals, checkStoredChildCount } = require('../services/productPricing');
const {
    hiddenParts,
    hiddenProgrammeSnapshot,
    priceShownParts,
    quoteShownTickets,
    readShownParts,
    shownInOldForm,
    withoutHiddenParts
} = require('../services/banquetFormParts');
const extraHostService = require('../services/bookingExtraHost');
const { syncBookingFinanceInTransaction } = require('../services/bookingFinanceSync');
const {
    BookingCancellationGuardError,
    assertNoActiveBanquetBookingsInCancellationSet,
    isBookingCancellationConcurrencyError,
    lockBookingCancellationSet
} = require('../services/bookingCancellationGuard');
const {
    getBookingCancellationReadiness,
    routeRequiredPayload
} = require('../services/banquetCancellation');
const {
    TrustedQaRunError,
    prepareTrustedQaBookingInput,
    qaPublicDetails,
    registerQaEntity
} = require('../services/trustedQaRuns');
const { enqueueTrustedQaBookingDayTask } = require('../services/bookingDayTaskRuns');
const {
    DISPOSABLE_QA_TRUSTED_SOURCE,
    disposableQaMarkerFrom
} = require('../services/disposableQa');
const { announceFirstConfirmation, announceSeriesItem } = require('../services/bookingFirstConfirmation');
const { broadcastBookingEvent } = require('../services/websocket');
const { inChatTransaction, nextChatSeq } = require('../services/chatSeq');
const { publish: publishEvent, publishInTransaction } = require('../services/eventBus');
const {
    DEFAULT_TIMELINE_CONTEXT,
    timelineContextFromRequest,
    requireTimelineView,
    requireTimelineContext,
    requireTimelineAction
} = require('../services/timelineContext');
const {
    DEFAULT_BUSINESS_CONTEXT,
    businessContextFromRequest,
    requireBusinessContext,
    normalizeBusinessContext
} = require('../services/businessContext');
const {
    AdmissionTicketError,
    hasTicketQuoteInput,
    hasTicketSnapshotFields,
    nestedTicketQuotePath,
    readAdmissionTicketSnapshot,
    resolveAndApplyAdmissionTicketQuote,
    resolveAdmissionTicketQuote
} = require('../services/admissionTickets');
const { scheduleableStaffWhere } = require('../services/staffOperationalFilters');
const { assertLessonGroup, assertLessonTeacher, EducationGroupError } = require('../services/educationGroups');
const { applyEducationSeriesTeacher } = require('../services/educationSeriesTeacher');
const { normalizeCustomerSource } = require('../services/customerSource');
const {
    listCustomerChildren,
    buildCustomerChildrenProjection
} = require('../services/customerChildren');
const {
    findTimelineResource,
    findTimelineResourceByName,
    getTimelineDisplaySettings,
    listTimelineResources,
    resolveRoomTimelineResourceIdentity,
    canonicalizeBookingRoomResource,
    activeEventGenixRoomIdentityRequired,
    resourceTypeForDisplayMode
} = require('../services/timelineResources');
const {
    bookingAccessDeniedPayload,
    buildTimelineBookingVisibilityScope,
    canEditBooking,
    canViewBooking,
    canViewTimelineBooking,
    usesParkInstructorAssignmentScope,
    buildParkInstructorAssignmentScope
} = require('../services/bookingVisibility');
const { createLogger } = require('../utils/logger');
const { shapeBanquetSummaryForRevenueAccess } = require('../services/revenueAccessPolicy');
const { keepCopiedSums, keepHiddenDishPrices, keepHiddenSums } = require('../services/hiddenSums');

const { requireAction, canUseAction, authenticateToken, userHasAnyRole, pageCapabilityDecision } = require('../middleware/auth');
const log = createLogger('Bookings');
const { isBookingSubstitutionGuard, bookingSubstitutionConflict } = require('../services/staffSubstitutionBooking');
const { isAfishaSubstitutionConflict } = require('../services/afishaBirthdaySlots');
const { readLesson, overlapsBookingTime, findTeacherConflict } = require('../services/educationLessonBooking');

// v39.8: Security — require authentication for all booking endpoints
router.use(authenticateToken);
router.use(detachVisit);
router.use(require('../services/gameZoneAccess').loadGameZoneAccess);
router.use(require('../services/bookingFieldAccess').installBookingFieldAccess);
router.use(require('../services/bookingFieldAccess').installSavedBookingAccess);

function ticketBusinessContextFromAuthenticatedRequest(req) {
    return businessContextFromRequest({
        user: req?.user,
        query: req?.query || {},
        headers: req?.headers || {}
    });
}

function sendAdmissionTicketQuoteError(res, error) {
    if (error instanceof AdmissionTicketError) {
        return res.status(error.status).json({
            success: false,
            error: error.message,
            code: error.code,
            details: error.details || undefined
        });
    }
    log.error('POST /bookings/ticket-quote error', error);
    return res.status(500).json({
        success: false,
        error: 'Помилка розрахунку квитків',
        code: 'ADMISSION_TICKET_QUOTE_INTERNAL_ERROR'
    });
}

function applyBookingStatusForCreate(booking, fallback = 'confirmed') {
    const status = normalizeBookingStatus(booking?.status, fallback);
    if (!status) return 'invalid';
    if (booking) booking.status = status;
    return null;
}

async function insertScopedHistory(queryable, action, username, data, businessContext) {
    await insertHistory(queryable, {
        businessContext: businessContext || DEFAULT_TIMELINE_CONTEXT,
        action,
        username,
        data
    });
}

function bookingContextColumnSql(column) {
    return `CASE
        WHEN LOWER(COALESCE(NULLIF(BTRIM(${column}), ''), '${DEFAULT_TIMELINE_CONTEXT}')) IN ('park_zakrevsky', 'park', 'pzp') THEN '${DEFAULT_TIMELINE_CONTEXT}'
        ELSE LOWER(COALESCE(NULLIF(BTRIM(${column}), ''), '${DEFAULT_TIMELINE_CONTEXT}'))
    END`;
}

function bookingContextSql(alias = '', placeholder = '$1') {
    const column = alias ? `${alias}.business_context` : 'business_context';
    return `${bookingContextColumnSql(column)} = ${placeholder}`;
}


function summaryForRevenueAccess(summary, user) {
    return shapeBanquetSummaryForRevenueAccess(
        summary,
        canUseAction(user, 'view_revenue')
    );
}
function bookingActiveStatusSql(alias = '') {
    const column = alias ? `${alias}.status` : 'status';
    return `LOWER(COALESCE(NULLIF(BTRIM(${column}), ''), 'confirmed')) != 'cancelled'`;
}

function isMissingBanquetSchemaError(err) {
    return ['42P01', '42703'].includes(String(err?.code || ''))
        || /banquet_groups|banquet_group_bookings/i.test(String(err?.message || ''));
}

async function getScopedBookingById(queryable, id, businessContext, { forUpdate = false } = {}) {
    const result = await queryable.query(
        `SELECT * FROM bookings WHERE id = $1 AND ${bookingContextSql('', '$2')}${forUpdate ? ' FOR UPDATE' : ''}`,
        [id, businessContext || DEFAULT_TIMELINE_CONTEXT]
    );
    return result.rows[0] || null;
}

async function getBanquetMembershipForDelete(queryable, bookingId, businessContext) {
    try {
        const result = await queryable.query(
            `SELECT bgb.group_id, bgb.booking_id, bgb.role, bg.primary_booking_id, bg.status AS group_status
               FROM banquet_group_bookings bgb
               JOIN banquet_groups bg ON bg.id = bgb.group_id
              WHERE bgb.booking_id = $1
                AND ${bookingContextSql('bgb', '$2')}
                AND ${bookingContextSql('bg', '$2')}
              FOR UPDATE OF bgb, bg`,
            [bookingId, businessContext || DEFAULT_TIMELINE_CONTEXT]
        );
        return result.rows[0] || null;
    } catch (err) {
        if (isMissingBanquetSchemaError(err)) return null;
        throw err;
    }
}

function isActiveBookingStatus(status) {
    return String(status || 'confirmed').trim().toLowerCase() !== 'cancelled';
}

function hasBookingFinancialDependency(booking = {}) {
    const paymentStatus = String(booking.payment_status || '').trim().toLowerCase();
    return Number(booking.price || 0) > 0
        || Number(booking.paid_amount || 0) > 0
        || Number(booking.discount_amount || 0) > 0
        || Boolean(booking.payment_method)
        || booking.fiscal_required === true
        || Boolean(booking.certificate_id)
        || Boolean(paymentStatus && !['pending', 'unpaid', 'not_paid', 'none'].includes(paymentStatus));
}

function hasBookingTicketDependency(booking = {}) {
    return Boolean(readAdmissionTicketSnapshot(booking));
}

function banquetCancellationMessage(blockers = []) {
    const messages = [];
    if (blockers.includes('permanent_delete')) messages.push('активний банкет не можна видалити фізично');
    if (blockers.includes('non_primary_member')) messages.push('скасування складової банкету виконується через редактор банкету');
    if (blockers.includes('active_members')) messages.push('у банкеті залишаються активні складові');
    if (blockers.includes('active_deposit')) messages.push('для банкету існує активний завдаток');
    if (blockers.includes('financial_data')) messages.push('у бронюваннях є ціна, оплата або сертифікат');
    if (blockers.includes('finance_transactions')) messages.push('для бронювань існують фінансові операції');
    if (blockers.includes('tickets')) messages.push('у бронюваннях є квитки');
    if (blockers.includes('state_changed')) messages.push('стан банкету змінився під час скасування');
    return `Скасування заблоковано: ${messages.join('; ') || 'банкет потребує атомарної операції'}.`;
}

async function preflightActiveBanquetPrimaryCancellation(queryable, {
    membership,
    bookingId,
    businessContext,
    permanent = false
}) {
    const context = businessContext || DEFAULT_TIMELINE_CONTEXT;
    const groupId = membership?.group_id || null;
    const primaryBookingId = String(membership?.primary_booking_id || '').trim();
    const isPrimary = Boolean(primaryBookingId)
        && primaryBookingId === String(bookingId)
        && String(membership?.role || '').trim().toLowerCase() === 'primary';
    const blockers = [];
    if (permanent) blockers.push('permanent_delete');
    if (!isPrimary) blockers.push('non_primary_member');

    const memberResult = await queryable.query(
        `SELECT bgb.booking_id, bgb.role, b.*
           FROM banquet_group_bookings bgb
           JOIN bookings b ON b.id = bgb.booking_id
          WHERE bgb.group_id = $1
            AND ${bookingContextSql('bgb', '$2')}
            AND ${bookingContextSql('b', '$2')}
          ORDER BY bgb.booking_id
          FOR UPDATE OF bgb, b`,
        [groupId, context]
    );
    const memberRows = memberResult.rows || [];
    const lockedPrimary = memberRows.find(row => String(row.booking_id) === primaryBookingId);
    if (!lockedPrimary || !isActiveBookingStatus(lockedPrimary.status)) blockers.push('state_changed');

    const activeNonPrimaryMembers = memberRows.filter(row => (
        String(row.booking_id) !== primaryBookingId && isActiveBookingStatus(row.status)
    ));
    if (activeNonPrimaryMembers.length) blockers.push('active_members');

    const memberIds = [...new Set(memberRows.map(row => String(row.booking_id || '')).filter(Boolean))];
    const technicalResult = memberIds.length
        ? await queryable.query(
            `SELECT b.*
               FROM bookings b
              WHERE NULLIF(COALESCE(b.linked_to, ''), '') = ANY($1::text[])
                AND ${bookingContextSql('b', '$2')}
              ORDER BY b.id
              FOR UPDATE OF b`,
            [memberIds, context]
        )
        : { rows: [] };
    const allBookingRows = [...memberRows, ...(technicalResult.rows || [])];
    const allBookingIds = [...new Set(allBookingRows.map(row => String(row.id || row.booking_id || '')).filter(Boolean))];

    const depositResult = await queryable.query(
        `SELECT id
           FROM banquet_deposits
          WHERE ${bookingContextSql('', '$1')}
            AND (banquet_group_id = $2 OR primary_booking_id = $3)
            AND LOWER(COALESCE(NULLIF(BTRIM(status), ''), 'manager_reported')) != 'cancelled'
          ORDER BY id
          LIMIT 1
          FOR UPDATE`,
        [context, groupId, primaryBookingId]
    );
    if (depositResult.rows.length) blockers.push('active_deposit');

    const financialBookingCount = allBookingRows.filter(hasBookingFinancialDependency).length;
    if (financialBookingCount) blockers.push('financial_data');

    const financeResult = allBookingIds.length
        ? await queryable.query(
            `SELECT id
               FROM finance_transactions
              WHERE booking_id = ANY($1::text[])
                AND ${bookingContextSql('', '$2')}
              ORDER BY id
              LIMIT 1
              FOR UPDATE`,
            [allBookingIds, context]
        )
        : { rows: [] };
    if (financeResult.rows.length) blockers.push('finance_transactions');

    const ticketBookingCount = allBookingRows.filter(hasBookingTicketDependency).length;
    if (ticketBookingCount) blockers.push('tickets');

    const uniqueBlockers = [...new Set(blockers)];
    return {
        ready: uniqueBlockers.length === 0,
        groupId,
        primaryBookingId,
        blockers: uniqueBlockers,
        counts: {
            activeMembers: activeNonPrimaryMembers.length,
            activeDeposits: depositResult.rows.length,
            financialBookings: financialBookingCount,
            financeTransactions: financeResult.rows.length,
            ticketBookings: ticketBookingCount
        }
    };
}

function sendBanquetCancellationBlocked(res, preflight) {
    return res.status(409).json({
        success: false,
        code: 'BANQUET_PRIMARY_CANCELLATION_BLOCKED',
        error: banquetCancellationMessage(preflight.blockers),
        details: {
            groupId: preflight.groupId,
            blockers: preflight.blockers,
            counts: preflight.counts
        }
    });
}

async function cancelBanquetGroupAfterPrimaryCancellation(queryable, preflight, businessContext, user) {
    const result = await queryable.query(
        `UPDATE banquet_groups
            SET status = 'cancelled', updated_at = NOW(), updated_by = $4
          WHERE id = $1
            AND ${bookingContextSql('', '$2')}
            AND primary_booking_id = $3
            AND LOWER(COALESCE(NULLIF(BTRIM(status), ''), 'active')) = 'active'
          RETURNING id`,
        [
            preflight.groupId,
            businessContext || DEFAULT_TIMELINE_CONTEXT,
            preflight.primaryBookingId,
            user?.username || 'system'
        ]
    );
    if (result.rows.length !== 1) {
        const error = new Error('Banquet group changed during cancellation');
        error.status = 409;
        error.code = 'BANQUET_CANCELLATION_STATE_CHANGED';
        error.publicMessage = banquetCancellationMessage(['state_changed']);
        error.details = { groupId: preflight.groupId, blockers: ['state_changed'] };
        throw error;
    }
    await insertScopedHistory(queryable, 'banquet_group_cancelled_with_primary', user?.username, {
        group_id: preflight.groupId,
        primary_booking_id: preflight.primaryBookingId,
        cancelled_via: 'booking_soft_delete'
    }, businessContext || DEFAULT_TIMELINE_CONTEXT);
}

async function detachBanquetMembershipOnSoftDelete(queryable, bookingId, businessContext, user) {
    const membership = await getBanquetMembershipForDelete(queryable, bookingId, businessContext);
    if (!membership) return { detached: false, membership: null };
    const primaryBookingId = String(membership.primary_booking_id || '').trim();
    if (!primaryBookingId || String(membership.role || '').toLowerCase() === 'primary' || primaryBookingId === String(bookingId)) {
        const activeMembers = await queryable.query(
            `SELECT b.id
               FROM banquet_group_bookings bgb
               JOIN bookings b ON b.id = bgb.booking_id
              WHERE bgb.group_id = $1
                AND ${bookingContextSql('bgb', '$2')}
                AND ${bookingContextSql('b', '$2')}
                AND ${bookingActiveStatusSql('b')}
              LIMIT 1
              FOR UPDATE OF b`,
            [membership.group_id, businessContext || DEFAULT_TIMELINE_CONTEXT]
        );
        if (activeMembers.rows.length) return { detached: false, membership, groupCancelled: false };

        const cancelledGroup = await queryable.query(
            `UPDATE banquet_groups
                SET status = 'cancelled', updated_at = NOW(), updated_by = $3
              WHERE id = $1
                AND ${bookingContextSql('', '$2')}
                AND LOWER(COALESCE(NULLIF(BTRIM(status), ''), 'active')) != 'cancelled'
              RETURNING id`,
            [membership.group_id, businessContext || DEFAULT_TIMELINE_CONTEXT, user?.username || 'system']
        );
        if (cancelledGroup.rows.length) {
            await insertScopedHistory(queryable, 'banquet_group_cancelled_on_primary_delete', user?.username, {
                group_id: membership.group_id,
                primary_booking_id: primaryBookingId || bookingId,
                reason: 'all_group_bookings_cancelled',
                cancelled_via: 'booking_soft_delete'
            }, businessContext || DEFAULT_TIMELINE_CONTEXT);
        }
        return { detached: false, membership, groupCancelled: Boolean(cancelledGroup.rows.length) };
    }

    await shareVisitBeforeLeaving(queryable, membership.group_id, bookingId, businessContext);
    await queryable.query(
        `DELETE FROM banquet_group_bookings
          WHERE group_id = $1
            AND booking_id = $2
            AND ${bookingContextSql('', '$3')}`,
        [membership.group_id, bookingId, businessContext || DEFAULT_TIMELINE_CONTEXT]
    );
    await queryable.query(
        `DELETE FROM booking_banquet_links
          WHERE business_context = $1
            AND relation_type = $4
            AND (
                (booking_a_id = $2 AND booking_b_id = $3)
                OR (booking_a_id = $3 AND booking_b_id = $2)
            )`,
        [businessContext || DEFAULT_TIMELINE_CONTEXT, primaryBookingId, bookingId, 'banquet_activity']
    );
    await queryable.query(
        `UPDATE banquet_groups
            SET updated_at = NOW(), updated_by = $3
          WHERE id = $1
            AND ${bookingContextSql('', '$2')}`,
        [membership.group_id, businessContext || DEFAULT_TIMELINE_CONTEXT, user?.username || 'system']
    );
    await insertScopedHistory(queryable, 'banquet_group_booking_detached', user?.username, {
        group_id: membership.group_id,
        primary_booking_id: primaryBookingId,
        booking_id: bookingId,
        role: membership.role || null,
        detached_via: 'booking_soft_delete'
    }, businessContext || DEFAULT_TIMELINE_CONTEXT);
    return { detached: true, membership };
}

function sendBookingDenied(req, res, booking) {
    if (!canViewBooking(req.user, booking)) {
        return res.status(404).json(bookingAccessDeniedPayload());
    }
    return res.status(403).json({ success: false, error: 'Insufficient booking permissions' });
}

function requirePermanentBookingDelete(req, res) {
    if (userHasAnyRole(req.user, ['creator', 'director'])) return true;
    res.status(403).json({ success: false, error: 'Insufficient permissions' });
    return false;
}

async function bookingDayProjectionStatus(queryable, { id, date, businessContext, user }) {
    const projectedDate = String(date || '').slice(0, 10);
    const projectedContext = businessContext || DEFAULT_TIMELINE_CONTEXT;
    const params = [projectedDate, projectedContext, id];
    const visibility = buildTimelineBookingVisibilityScope(user, params, 'b', projectedContext);
    try {
        const result = await queryable.query(
            `SELECT b.id
                FROM bookings b
               WHERE b.date = $1
                 AND ${bookingContextSql('b', '$2')}
                 AND b.id = $3
                 AND ${bookingActiveStatusSql('b')}
                 ${visibility}
               LIMIT 1`,
            params
        );
        return {
            date: projectedDate,
            businessContext: projectedContext,
            visible: result.rowCount > 0
        };
    } catch (err) {
        log.warn(`Timeline day projection check failed for booking ${id}: ${err.message}`);
        return {
            date: projectedDate,
            businessContext: projectedContext,
            visible: null,
            error: 'projection_check_failed'
        };
    }
}

function bookingTimelineProjectionContract(booking = {}) {
    const identity = booking.timelineIdentity || {};
    const projection = booking.timelineProjection || {};
    return {
        id: booking.id || null,
        resourceId: projection.resourceId || booking.resourceId || booking.lineId || identity.resourceId || identity.lineId || null,
        resourceType: projection.resourceType || booking.resourceType || identity.resourceType || null,
        displayName: projection.resourceName || booking.displayName || booking.lineName || identity.displayName || identity.resourceName || null,
        businessContext: booking.businessContext || identity.businessContext || DEFAULT_TIMELINE_CONTEXT,
        date: booking.date || null,
        source: identity.source || booking.source || 'booking_row',
        capacity: booking.capacity || identity.capacity || null,
        visibility: booking.timelineVisibility || booking.timelineProjectionStatus || booking.timeline_projection_status || null,
        timelineProjection: booking.timelineProjection || null
    };
}

function projectCreatedBookingsForTimelineResponse(bookings = [], timelineView = 'animators') {
    const visibilityById = new Map((Array.isArray(bookings) ? bookings : [])
        .map(booking => [String(booking?.id || ''), booking?.timelineProjection || null])
        .filter(([id]) => Boolean(id)));
    return projectBookingsForTimelineView(bookings, timelineView).map(booking => {
        const visibility = visibilityById.get(String(booking?.id || '')) || null;
        return {
            ...booking,
            timelineVisibility: visibility,
            timelineProjectionStatus: visibility,
            timeline_projection_status: visibility
        };
    });
}

async function runOptionalBookingTransactionStep(client, label, step) {
    await client.query('SAVEPOINT booking_optional_step');
    try {
        const result = await step();
        await client.query('RELEASE SAVEPOINT booking_optional_step');
        return result;
    } catch (err) {
        try {
            await client.query('ROLLBACK TO SAVEPOINT booking_optional_step');
            await client.query('RELEASE SAVEPOINT booking_optional_step');
        } catch (cleanupError) {
            log.error(`Optional booking savepoint cleanup failed (${label})`, cleanupError);
            throw cleanupError;
        }
        if (err?.code === '40P01') {
            throw Object.assign(new Error('Concurrent lead relationship update', { cause: err }), {
                statusCode: 409,
                code: 'lead_transaction_conflict',
                publicMessage: 'Пов’язані записи одночасно змінюються. Повторіть спробу.'
            });
        }
        if (['lead_reference_unavailable', 'lead_parent_update_failed', 'customer_parent_update_failed',
            'invalid_lead_reference', 'business_context_invalid', 'lead_transaction_required',
            'lead_savepoint_cleanup_failed', 'lead_transaction_conflict'].includes(err?.code)) throw err;
        log.warn(`${label} failed (non-critical): ${err.message}`);
        return null;
    }
}

async function queueBookingEventInTransaction(client, eventType, payload, aggregateId, idempotencyKey) {
    if (typeof publishInTransaction !== 'function') {
        publishEvent(eventType, payload, idempotencyKey);
        return;
    }
    await publishInTransaction(
        client,
        eventType,
        payload,
        'booking',
        aggregateId,
        idempotencyKey
    );
}

async function commitBookingTransaction(client, label) {
    const result = await client.query('COMMIT');
    const command = String(result?.command || 'COMMIT').toUpperCase();
    if (command !== 'COMMIT') {
        const err = new Error(`${label} transaction was not committed; PostgreSQL returned ${command}`);
        err.statusCode = 500;
        err.code = 'booking_commit_not_verified';
        err.publicMessage = 'Сервер не підтвердив збереження бронювання. Спробуйте ще раз або зверніться до адміністратора.';
        throw err;
    }
    return result;
}

async function assertDurableCreatedBookings(queryable, ids, businessContext, label) {
    const orderedIds = Array.from(new Set((ids || []).map(id => String(id || '').trim()).filter(Boolean)));
    if (!orderedIds.length) {
        const err = new Error(`${label} did not produce booking ids`);
        err.statusCode = 500;
        err.code = 'booking_missing_created_ids';
        err.publicMessage = 'Сервер не повернув номер створеного бронювання. Таймлайн не оновлено.';
        throw err;
    }
    const result = await queryable.query(
        `SELECT *
           FROM bookings b
          WHERE b.id = ANY($1::text[])
            AND ${bookingContextSql('b', '$2')}
            AND ${bookingActiveStatusSql('b')}`,
        [orderedIds, businessContext || DEFAULT_TIMELINE_CONTEXT]
    );
    const rowsById = new Map(result.rows.map(row => [String(row.id), row]));
    const missingIds = orderedIds.filter(id => !rowsById.has(id));
    if (missingIds.length) {
        const err = new Error(`${label} was not durably visible after commit: ${missingIds.join(', ')}`);
        err.statusCode = 500;
        err.code = 'booking_durable_read_missing';
        err.publicMessage = 'Бронювання не підтвердилось у базі після збереження. Таймлайн не оновлено, щоб не показати фальшивий запис.';
        err.missingBookingIds = missingIds;
        throw err;
    }
    return orderedIds.map(id => rowsById.get(id));
}

function crmSideEffectsAllowedForContext(context) {
    return Boolean(normalizeBusinessContext(context || DEFAULT_BUSINESS_CONTEXT));
}

function parkSideEffectsAllowedForContext(context) {
    return (context || DEFAULT_TIMELINE_CONTEXT) === DEFAULT_TIMELINE_CONTEXT;
}

function sideEffectsAllowedForContext(context) {
    return crmSideEffectsAllowedForContext(context);
}

function hasTrustedQaBookingMarker(booking = {}) {
    const marker = disposableQaMarkerFrom(booking);
    return marker
        && marker.source === DISPOSABLE_QA_TRUSTED_SOURCE
        && marker.cleanupExpected === true
        && Boolean(marker.runId || marker.run_id)
        && Boolean(marker.testCustomerMarker || marker.test_customer_marker);
}

function trustedQaRunPublicIdFromBooking(booking = {}) {
    const marker = disposableQaMarkerFrom(booking);
    if (!marker || marker.source !== DISPOSABLE_QA_TRUSTED_SOURCE) return null;
    return technicalLogToken(marker.runId || marker.run_id, 100);
}

function technicalLogToken(value, maxLength = 96) {
    const token = String(value || '').trim().replace(/[^a-zA-Z0-9_.:/-]/g, '_');
    return token ? token.slice(0, maxLength) : null;
}

function banquetReconciliationFailureLogData({ bookingId, businessContext, source, err } = {}) {
    return {
        metric: 'banquet_auto_group.reconciliation_failed',
        event: 'banquet_auto_group_reconciliation_failed',
        bookingId: technicalLogToken(bookingId),
        businessContext: technicalLogToken(businessContext || DEFAULT_TIMELINE_CONTEXT, 64),
        source: technicalLogToken(source || 'booking_write_auto_group', 64),
        errorName: technicalLogToken(err?.name || 'Error', 80),
        errorCode: technicalLogToken(err?.code || err?.statusCode || err?.status || 'unknown', 80),
        errorStatus: Number(err?.statusCode || err?.status || 0) || null
    };
}

async function reconcileBookingBanquetGroupsSafely(bookingIds, businessContext, user) {
    if (!sideEffectsAllowedForContext(businessContext)) return [];
    const uniqueIds = [...new Set((Array.isArray(bookingIds) ? bookingIds : [bookingIds])
        .map(id => String(id || '').trim())
        .filter(Boolean))];
    const results = [];
    for (const bookingId of uniqueIds) {
        const source = 'booking_write_auto_group';
        try {
            const result = await reconcileBanquetGroupForBooking({
                bookingId,
                businessContext: businessContext || DEFAULT_TIMELINE_CONTEXT,
                user,
                source
            });
            results.push(result);
        } catch (err) {
            log.warn('Banquet auto-group reconciliation failed', banquetReconciliationFailureLogData({
                bookingId,
                businessContext,
                source,
                err
            }));
            results.push({
                success: false,
                reconciled: false,
                skipped: true,
                reason: 'reconciliation_failed',
                bookingId,
                errorCode: technicalLogToken(err?.code || err?.statusCode || err?.status || 'unknown', 80)
            });
        }
    }
    return results;
}

function bookingLeadAutoCreateAllowedForContext(context) {
    return sideEffectsAllowedForContext(context) && (context || DEFAULT_TIMELINE_CONTEXT) !== DEFAULT_TIMELINE_CONTEXT;
}

function hasBookingLeadIdentity(booking, customerId) {
    const customer = booking?.customer || {};
    const telegram = booking?.telegram || customer.telegram || {};
    return Boolean(
        customerId
        || String(customer.name || '').trim()
        || String(customer.phone || '').trim()
        || String(customer.instagram || '').trim()
        || String(customer.email || booking?.email || '').trim()
        || String(customer.whatsapp || customer.whatsapp_phone || booking?.whatsapp || booking?.whatsapp_phone || '').trim()
        || String(customer.telegramId || customer.telegram_id || booking?.telegramId || booking?.telegram_id || telegram.id || '').trim()
        || String(customer.telegramUsername || customer.telegram_username || booking?.telegramUsername || booking?.telegram_username || telegram.username || '').trim()
    );
}

async function syncBookingLeadHandoff(client, booking, customerId, businessContext, label = 'Lead booking handoff') {
    if (!booking || booking.linkedTo || booking.leadAction === 'skip' || !sideEffectsAllowedForContext(businessContext)) return null;
    // X-03: the booking drawer may ask to link or create the customer's lead
    // (`leadAction: 'create'`) in businesses without automatic lead creation.
    const leadCreateRequested = String(booking.leadAction || '').trim() === 'create';
    if (!booking.leadId && (!(leadCreateRequested || bookingLeadAutoCreateAllowedForContext(businessContext))
        || !hasBookingLeadIdentity(booking, customerId))) {
        return null;
    }
    const attach = async () => {
        if (booking.leadId) {
            const attached = await attachLeadBookingLink(client, {
                leadId: booking.leadId,
                bookingId: booking.id,
                customerId,
                businessContext,
                bookingStatus: booking.status
            });
            if (attached?.attached === false && attached.reason === 'lead_archived') {
                leadWriteConflict('lead_archived', 'Ліда архівовано. Бронювання не збережено.');
            }
            if (attached?.attached === false) {
                const err = new Error('Lead handoff reference is unavailable in this business');
                err.statusCode = attached.reason === 'missing_context' ? 400 : 404;
                err.code = attached.reason === 'missing_context' ? 'invalid_lead_reference' : 'lead_reference_unavailable';
                throw err;
            }
            return attached;
        }
        const leadLink = await ensureLeadForBooking(client, {
            booking,
            customerId,
            businessContext
        });
        if (leadLink?.attached) {
            booking.leadId = leadLink.leadId;
        }
        return leadLink;
    };
    return booking.leadId ? attach() : runOptionalBookingTransactionStep(client, label, attach);
}

// X-07: the linked lead follows booking events (cancel/delete -> «Угода»,
// confirm -> «Завдаток», past date -> «Проведено»). Runs inside the booking
// transaction behind its own savepoint; a lead failure (including lead
// integrity errors) never blocks the booking change itself.
async function syncBookingLeadStagesAfterChange(client, bookingId, businessContext, user, source) {
    if (!bookingId || !sideEffectsAllowedForContext(businessContext)) return null;
    await client.query('SAVEPOINT booking_lead_stage_sync');
    try {
        const result = await syncLeadStagesForBooking(client, {
            bookingId,
            businessContext,
            userId: actorUserId(user),
            source
        });
        await client.query('RELEASE SAVEPOINT booking_lead_stage_sync');
        return result;
    } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT booking_lead_stage_sync');
        await client.query('RELEASE SAVEPOINT booking_lead_stage_sync');
        log.warn(`Lead stage sync (${source}) failed (non-critical): ${err?.code || err?.message || 'unknown'}`);
        return null;
    }
}

// Resolve animator line name for notifications
async function getLineName(lineId, date, businessContext = DEFAULT_TIMELINE_CONTEXT) {
    try {
        const result = await pool.query(
            `SELECT name FROM lines_by_date WHERE line_id = $1 AND date = $2 AND ${bookingContextSql('', '$3')}`,
            [lineId, date, businessContext || DEFAULT_TIMELINE_CONTEXT]
        );
        return result.rows[0]?.name || null;
    } catch (err) {
        log.error(`Failed to get line name: ${err.message}`);
        return null;
    }
}

const PARK_FALLBACK_LINE_COLORS = ['#10B981', '#3B82F6', '#F97316', '#06B6D4', '#84CC16', '#EC4899', '#64748B', '#8B5CF6'];

function staffAnimatorWhere(alias = 's') {
    return `(
        ${alias}.role_type = 'animator'
        OR ${alias}.department = 'animators'
        OR LOWER(COALESCE(${alias}.position, '')) LIKE '%animator%'
        OR LOWER(COALESCE(${alias}.position, '')) LIKE '%аніматор%'
    )`;
}

function fallbackLineColor(value) {
    const numeric = Math.abs(parseInt(value, 10) || 0);
    return PARK_FALLBACK_LINE_COLORS[numeric % PARK_FALLBACK_LINE_COLORS.length];
}

async function ensureParkAnimatorLine(client, { businessContext, date, lineId, name }) {
    const context = businessContext || DEFAULT_TIMELINE_CONTEXT;
    if (context !== DEFAULT_TIMELINE_CONTEXT) return null;

    const safeDate = String(date || '').trim();
    const requestedLineId = String(lineId || '').trim();
    const requestedName = String(name || '').trim();
    if (!safeDate || (!requestedLineId && !requestedName)) return null;

    if (requestedLineId === BANQUET_SERVICE_LINE_ID) {
        const serviceName = requestedName || 'Банкет / кімната';
        await client.query(
            `INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet)
             VALUES ($1, $2, $3, $4, $5, false)
             ON CONFLICT (business_context, date, line_id)
             DO UPDATE SET name = EXCLUDED.name, color = EXCLUDED.color`,
            [context, safeDate, BANQUET_SERVICE_LINE_ID, serviceName, '#14B8A6']
        );
        return { lineId: BANQUET_SERVICE_LINE_ID, name: serviceName, color: '#14B8A6' };
    }

    const existing = await client.query(
        `SELECT line_id, name, color
           FROM lines_by_date
          WHERE date = $1
            AND ${bookingContextSql('', '$2')}
            AND (
                from_sheet IS DISTINCT FROM true
                OR EXISTS (
                    SELECT 1
                    FROM staff_schedule ss
                    JOIN staff scheduled_staff ON scheduled_staff.id = ss.staff_id
                    WHERE ss.staff_id::text = lines_by_date.line_id
                      AND LEFT(ss.date::text, 10) = $1
                      AND ss.status IN ('working', 'remote')
                      AND ${scheduleableStaffWhere('scheduled_staff', { dateExpression: '$1' })}
                )
            )
            AND (
                ($3 <> '' AND line_id = $3)
                OR ($4 <> '' AND LOWER(BTRIM(name)) = LOWER(BTRIM($4)))
            )
          ORDER BY CASE WHEN line_id = $3 THEN 0 ELSE 1 END
          LIMIT 1`,
        [safeDate, context, requestedLineId, requestedName]
    );
    if (existing.rows[0]) {
        return {
            lineId: existing.rows[0].line_id,
            name: existing.rows[0].name,
            color: existing.rows[0].color
        };
    }

    const staff = await client.query(
        `SELECT id, name, display_name, color
           FROM staff s
          WHERE ${scheduleableStaffWhere('s', { dateExpression: '$3' })}
            AND ${staffAnimatorWhere('s')}
            AND (
                ($1 <> '' AND s.id::text = $1)
                OR ($2 <> '' AND LOWER(BTRIM(s.name)) = LOWER(BTRIM($2)))
                OR ($2 <> '' AND LOWER(BTRIM(COALESCE(s.display_name, ''))) = LOWER(BTRIM($2)))
            )
          ORDER BY CASE WHEN s.id::text = $1 THEN 0 ELSE 1 END, s.name
          LIMIT 1`,
        [requestedLineId, requestedName, safeDate]
    );
    const row = staff.rows[0];
    if (!row) return null;

    const resolvedLineId = String(row.id);
    const resolvedName = row.display_name || row.name;
    const color = row.color || fallbackLineColor(row.id);
    await client.query(
        `INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet)
         VALUES ($1, $2, $3, $4, $5, false)
         ON CONFLICT (business_context, date, line_id)
         DO UPDATE SET name = EXCLUDED.name, color = EXCLUDED.color`,
        [context, safeDate, resolvedLineId, resolvedName, color]
    );

    return { lineId: resolvedLineId, name: resolvedName, color };
}

async function visibleLineByDate(queryable, { businessContext, date, lineId }) {
    const safeDate = String(date || '').trim();
    const safeLineId = String(lineId || '').trim();
    if (!safeDate || !safeLineId) return null;

    const result = await queryable.query(
        `SELECT line_id, name, color
           FROM lines_by_date
          WHERE date = $1
            AND ${bookingContextSql('', '$2')}
            AND line_id = $3
            AND (
                from_sheet IS DISTINCT FROM true
                OR EXISTS (
                    SELECT 1
                    FROM staff_schedule ss
                    JOIN staff scheduled_staff ON scheduled_staff.id = ss.staff_id
                    WHERE ss.staff_id::text = lines_by_date.line_id
                      AND LEFT(ss.date::text, 10) = $1
                      AND ss.status IN ('working', 'remote')
                      AND ${scheduleableStaffWhere('scheduled_staff', { dateExpression: '$1' })}
                )
            )
          LIMIT 1`,
        [safeDate, businessContext || DEFAULT_TIMELINE_CONTEXT, safeLineId]
    );
    const row = result.rows[0];
    return row ? { lineId: row.line_id, name: row.name, color: row.color, source: 'lines_by_date' } : null;
}

function ensureBookingExtraDataObject(booking) {
    if (!booking) return {};
    if (booking.extraData && typeof booking.extraData === 'object' && !Array.isArray(booking.extraData)) return booking.extraData;
    if (typeof booking.extraData === 'string' && booking.extraData.trim()) {
        try {
            const parsed = JSON.parse(booking.extraData);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                booking.extraData = parsed;
                return booking.extraData;
            }
        } catch {}
    }
    booking.extraData = {};
    return booking.extraData;
}

function attachTimelineIdentityToBooking(booking, identity = {}) {
    const extra = ensureBookingExtraDataObject(booking);
    extra.timelineIdentity = {
        businessContext: identity.businessContext || booking.businessContext || DEFAULT_TIMELINE_CONTEXT,
        resourceId: identity.resourceId || identity.lineId || booking.lineId || null,
        lineId: identity.lineId || identity.resourceId || booking.lineId || null,
        resourceType: identity.resourceType || identity.type || null,
        resourceName: identity.resourceName || identity.name || booking.lineName || booking.room || null,
        lineName: identity.lineName || identity.resourceName || identity.name || booking.lineName || null,
        source: identity.source || null
    };
    return extra.timelineIdentity;
}

function timelineResourceTypeForBooking(businessContext, booking = {}) {
    return booking.resourceType
        || booking.resource_type
        || (businessContext === DEFAULT_TIMELINE_CONTEXT ? 'animator' : 'specialist');
}

function attachLinkedBookingTimelineIdentity(booking, businessContext, identity = {}) {
    if (!booking || !booking.lineId) return null;
    return attachTimelineIdentityToBooking(booking, {
        businessContext,
        resourceId: identity.resourceId || identity.lineId || booking.resourceId || booking.lineId,
        lineId: identity.lineId || booking.lineId,
        resourceType: identity.resourceType || identity.type || timelineResourceTypeForBooking(businessContext, booking),
        resourceName: identity.resourceName || identity.name || booking.lineName || booking.secondAnimator || booking.room || null,
        source: identity.source || booking.resourceSource || 'linked_booking_line'
    });
}

function bookingExtraDataSqlValue(booking = {}) {
    const extra = booking.extraData;
    if (!extra) return null;
    if (typeof extra === 'string') return extra.trim() ? extra : null;
    if (typeof extra === 'object' && !Array.isArray(extra) && Object.keys(extra).length > 0) {
        return JSON.stringify(extra);
    }
    return null;
}

function parsePayloadExtraData(payload = {}) {
    const extra = payload.extraData ?? payload.extra_data;
    if (!extra) return null;
    if (typeof extra === 'object' && !Array.isArray(extra)) return extra;
    if (typeof extra === 'string' && extra.trim()) {
        try {
            const parsed = JSON.parse(extra);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
        } catch {
            return null;
        }
    }
    return null;
}

function mergeExistingExtraDataForBookingUpdate(payload = {}, oldRow = {}) {
    if (!payload) return;
    const previousExtra = getBookingExtraDataObject({ extraData: oldRow.extra_data });
    const incomingExtra = parsePayloadExtraData(payload) || {};
    if (!Object.keys(previousExtra).length && !Object.keys(incomingExtra).length) return;
    const mergedExtra = {
        ...cloneJson(previousExtra),
        ...cloneJson(incomingExtra)
    };
    if (incomingExtra.educationLesson && previousExtra.educationLesson) {
        mergedExtra.educationLesson = {
            ...cloneJson(previousExtra.educationLesson),
            ...cloneJson(incomingExtra.educationLesson)
        };
    }
    const previousPackage = previousExtra.bookingPackage || previousExtra.booking_package || null;
    const incomingPackage = incomingExtra.bookingPackage || incomingExtra.booking_package || null;
    const previousEntryCharge = previousPackage?.entryCharge || previousPackage?.entry_charge || null;
    const hasTicketIntent = Object.prototype.hasOwnProperty.call(payload, 'ticketQuantities')
        || Object.prototype.hasOwnProperty.call(payload, 'ticket_quantities')
        || payload.convertLegacy === true
        || payload.convert_legacy === true;
    if (previousEntryCharge && incomingPackage && !hasTicketIntent) {
        mergedExtra.bookingPackage = {
            ...cloneJson(incomingPackage),
            schemaVersion: previousPackage.schemaVersion ?? previousPackage.schema_version ?? 2,
            entryCharge: cloneJson(previousEntryCharge),
            entrySubtotal: previousPackage.entrySubtotal
                ?? previousPackage.entry_subtotal
                ?? previousEntryCharge.subtotal
                ?? 0
        };
        delete mergedExtra.booking_package;
    }
    payload.extraData = mergedExtra;
}

function banquetGroupPayloads(payload = {}) {
    const extra = parsePayloadExtraData(payload);
    return [
        extra?.banquetGroup,
        extra?.banquet_group,
        payload.banquetGroup,
        payload.banquet_group
    ].filter(group => group && typeof group === 'object' && !Array.isArray(group));
}

function banquetGroupRequiresMembership(group = {}) {
    const requiresMembership = group.requiresMembership ?? group.requires_membership;
    return requiresMembership === true || String(requiresMembership || '').trim().toLowerCase() === 'true';
}

function hasExplicitBanquetAddToExistingIntent(payload = {}) {
    return banquetGroupPayloads(payload).some(group => (
        String(group.intent || '').trim().toLowerCase() === 'add_to_existing'
        || banquetGroupRequiresMembership(group)
    ));
}

function hasBanquetGroupPayload(payload = {}) {
    return banquetGroupPayloads(payload).some(group => Boolean(
        hasExplicitBanquetAddToExistingIntent({ banquetGroup: group })
        || group.groupId
        || group.group_id
        || group.sourceBookingId
        || group.source_booking_id
        || group.role
        || group.source === 'room_booking_animation_bridge'
    ));
}

function banquetAddToExistingRequiresAtomicPayload() {
    return {
        success: false,
        code: 'BANQUET_ADD_TO_EXISTING_REQUIRES_ATOMIC_ENDPOINT',
        error: 'Add-to-existing banquet bookings must be created through atomic banquet endpoints.',
        useEndpoints: [
            '/api/banquets/:groupId/member-booking',
            '/api/banquets/:groupId/activity-booking'
        ]
    };
}

function rejectExplicitBanquetAddToExistingGenericCreate(res, payload = {}) {
    if (!hasExplicitBanquetAddToExistingIntent(payload)) return false;
    res.status(409).json(banquetAddToExistingRequiresAtomicPayload());
    return true;
}

function validateBookingBanquetCreationContract(res, value) {
    const validation = validateBanquetCreationContext(value);
    if (!validation.valid) {
        res.status(400).json({ success: false, error: validation.error, code: validation.code });
        return { rejected: true, context: null };
    }
    if (validation.context?.mode === 'existing') {
        res.status(409).json(banquetAddToExistingRequiresAtomicPayload());
        return { rejected: true, context: null };
    }
    return { rejected: false, context: validation.context };
}

function hasAnyBanquetGroupPayload(...payloadGroups) {
    return payloadGroups.flat().filter(Boolean).some(hasBanquetGroupPayload);
}

function cleanRoomConflictPolicyValue(value) {
    const text = String(value || '').trim();
    return text || null;
}

function banquetGroupConflictContextFromPayload(payload = {}) {
    const extra = getBookingExtraDataObject(payload);
    const group = extra.banquetGroup || extra.banquet_group || payload.banquetGroup || payload.banquet_group || {};
    const workspace = extra.bookingWorkspace || extra.booking_workspace || {};
    const workspaceGroup = workspace.banquetGroup || workspace.banquet_group || {};
    return {
        groupId: cleanRoomConflictPolicyValue(
            group.groupId
            || group.group_id
            || group.id
            || workspace.banquetGroupId
            || workspace.banquet_group_id
            || workspaceGroup.groupId
            || workspaceGroup.group_id
            || workspaceGroup.id
            || payload.banquetGroupId
            || payload.banquet_group_id
        ),
        sourceBookingId: cleanRoomConflictPolicyValue(
            group.sourceBookingId
            || group.source_booking_id
            || workspace.sourceBookingId
            || workspace.source_booking_id
            || payload.sourceBookingId
            || payload.source_booking_id
        )
    };
}

function bookingRoomConflictPolicyOptions(booking = {}, options = {}) {
    const base = options && typeof options === 'object' && !Array.isArray(options) ? { ...options } : {};
    const context = banquetGroupConflictContextFromPayload(booking);
    const groupId = cleanRoomConflictPolicyValue(base.banquetGroupId || base.banquet_group_id || context.groupId);
    const sourceBookingId = cleanRoomConflictPolicyValue(base.sourceBookingId || base.source_booking_id || context.sourceBookingId);
    if (!groupId && !sourceBookingId) {
        return {
            ...base,
            candidateBooking: booking
        };
    }
    return {
        ...base,
        banquetGroupId: groupId || undefined,
        sourceBookingId: sourceBookingId || undefined,
        candidateBooking: booking,
        allowSameBanquetOperationalOverlap: true
    };
}

function bookingSecondAnimatorName(booking = {}) {
    return String(booking.secondAnimator ?? booking.second_animator ?? '').trim();
}

function bookingSecondAnimatorLineId(booking = {}) {
    return String(
        booking.secondAnimatorLineId
        ?? booking.second_animator_line_id
        ?? booking.extraData?.bookingWorkspace?.secondAnimatorLineId
        ?? booking.extra_data?.bookingWorkspace?.secondAnimatorLineId
        ?? ''
    ).trim();
}

function bookingRequiresSecondAnimatorLink(booking = {}) {
    return Boolean(bookingSecondAnimatorName(booking));
}

function normalizeBookingSecondAnimatorFields(booking = {}) {
    const secondAnimator = bookingSecondAnimatorName(booking);
    if (!secondAnimator) {
        if (Object.prototype.hasOwnProperty.call(booking, 'secondAnimator')) booking.secondAnimator = null;
        return booking;
    }
    booking.secondAnimator = secondAnimator;
    const hostCount = Number(booking.hosts || 0);
    if (!Number.isFinite(hostCount) || hostCount < 2) booking.hosts = 2;
    return booking;
}

async function ensureSecondAnimatorLineForBooking(client, booking, businessContext) {
    const secondAnimator = bookingSecondAnimatorName(booking);
    if (!secondAnimator) return null;
    return ensureParkAnimatorLine(client, {
        businessContext,
        date: booking.date,
        lineId: bookingSecondAnimatorLineId(booking) || null,
        name: secondAnimator
    });
}

async function insertSecondAnimatorLinkedBooking(client, { booking, businessContext, mainBookingId, status, ensuredLine }) {
    const workingHoursValidation = validateBookingWorkingHoursForWrite(booking, { businessContext });
    if (!workingHoursValidation.valid) {
        const error = new Error(workingHoursValidation.error || 'Booking is outside working hours');
        error.statusCode = 400;
        error.code = workingHoursValidation.code || 'BOOKING_OUTSIDE_WORKING_HOURS';
        error.details = workingHoursValidation.details || null;
        throw error;
    }

    const linkedBooking = {
        ...booking,
        lineId: ensuredLine.lineId,
        lineName: ensuredLine.name,
        price: 0,
        secondAnimator: ensuredLine.name,
        extraData: {}
    };
    attachLinkedBookingTimelineIdentity(linkedBooking, businessContext, {
        ...ensuredLine,
        source: 'staff_animator'
    });
    const newLinkedId = await generateBookingNumber(client);
    const insert = await client.query(
        `INSERT INTO bookings (id, business_context, date, time, line_id, program_id, program_code, label, program_name, category, duration, price, hosts, second_animator, pinata_filler, pinata_mode, pinata_number, pinata_filler_number, client_pinata_service_price, client_pinata_service_note, costume, room, room_resource_id, notes, created_by, linked_to, status, kids_count, group_name, extra_data)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30)
         RETURNING *`,
        [newLinkedId, businessContext, booking.date, booking.time, ensuredLine.lineId, booking.programId, booking.programCode,
         booking.label, booking.programName, booking.category, booking.duration, 0, booking.hosts,
         ensuredLine.name, booking.pinataFiller, booking.pinataMode, booking.pinataNumber,
         booking.pinataFillerNumber, booking.clientPinataServicePrice,
         booking.clientPinataServiceNote, booking.costume || null, booking.room, booking.roomResourceId || booking.room_resource_id || null, booking.notes,
         booking.createdBy, mainBookingId, status, nullableBookingCount(booking.kidsCount), booking.groupName || null,
         bookingExtraDataSqlValue(linkedBooking)]
    );
    return insert.rows[0] || { id: newLinkedId };
}

async function ensureBookingTimelineLine(client, booking, businessContext, { name = null } = {}) {
    if (!booking || !booking.date || !booking.lineId) return null;

    const display = await getTimelineDisplaySettings(client, businessContext);
    const resourceType = resourceTypeForDisplayMode(display.mode, display);

    if (resourceType) {
        const resource = await resolveBookingTimelineResource(client, {
            ...booking,
            lineName: name || booking.lineName || booking.resourceName || booking.room
        }, businessContext, { type: resourceType });
        if (!resource || resource.type !== resourceType) return null;
        booking.lineId = resource.resourceId;
        booking.resourceId = resource.resourceId;
        booking.resourceType = resource.type;
        if (!String(booking.room || '').trim()) booking.room = resource.name;
        attachTimelineIdentityToBooking(booking, {
            businessContext,
            resourceId: resource.resourceId,
            resourceType: resource.type,
            resourceName: resource.name,
            source: 'timeline_resource'
        });
        return {
            lineId: String(booking.lineId),
            name: resource.name,
            color: resource.color,
            source: 'timeline_resource'
        };
    }

    const existingLine = await visibleLineByDate(client, {
        businessContext,
        date: booking.date,
        lineId: booking.lineId
    });
    if (existingLine) {
        attachTimelineIdentityToBooking(booking, {
            businessContext,
            lineId: existingLine.lineId,
            resourceType: businessContext === DEFAULT_TIMELINE_CONTEXT ? 'animator' : 'specialist',
            resourceName: existingLine.name,
            source: existingLine.source
        });
        return existingLine;
    }

    const ensuredLine = await ensureParkAnimatorLine(client, {
        businessContext,
        date: booking.date,
        lineId: booking.lineId,
        name
    });
    if (!ensuredLine) return null;

    booking.lineId = ensuredLine.lineId;
    attachTimelineIdentityToBooking(booking, {
        businessContext,
        lineId: ensuredLine.lineId,
        resourceType: businessContext === DEFAULT_TIMELINE_CONTEXT ? 'animator' : 'specialist',
        resourceName: ensuredLine.name,
        source: 'staff_animator'
    });
    return { ...ensuredLine, source: 'staff_animator' };
}

function bookingLineUnavailablePayload() {
    return {
        success: false,
        error: 'Лінію для бронювання не знайдено в поточному таймлайні. Оновіть сторінку і оберіть лінію ще раз.',
        code: 'booking_line_not_visible'
    };
}

const CONFIRMATION_SOURCES = new Set([
    'booking_panel',
    'dashboard',
    'lead_workspace',
    'queue',
    'alerts',
    'api'
]);

function actorUserId(user) {
    const id = Number(user?.id || 0);
    return Number.isInteger(id) && id > 0 ? id : null;
}

function normalizeConfirmationSource(source) {
    const value = String(source || 'api').trim().toLowerCase();
    return CONFIRMATION_SOURCES.has(value) ? value : 'api';
}

function normalizeConfirmationNote(note) {
    if (note === undefined || note === null) return null;
    const value = String(note).trim();
    return value ? value.slice(0, 1000) : null;
}

function applyPinataNormalization(booking) {
    const normalized = normalizePinataFields(booking);
    if (normalized.error) return normalized;

    booking.pinataMode = normalized.pinataMode;
    booking.pinataNumber = normalized.pinataNumber;
    booking.pinataFillerNumber = normalized.pinataFillerNumber;
    booking.pinataFiller = normalized.pinataFiller;
    booking.clientPinataServicePrice = normalized.clientPinataServicePrice;
    booking.clientPinataServiceNote = normalized.clientPinataServiceNote;

    if (normalized.pinataMode === 'client') {
        booking.price = normalized.clientPinataServicePrice ?? 0;
    } else if (normalized.pinataMode === 'none'
        && (booking.category === 'pinata' || String(booking.programId || booking.program_id || '').startsWith('pinata'))) {
        booking.price = 0;
    }

    return normalized;
}

async function insertBookingConfirmationHistory(client, { booking, actor, source, note, confirmedAt }) {
    await insertScopedHistory(client, 'booking_confirmed', actor?.username, {
            entity_type: 'booking',
            entity_id: booking.id,
            business_context: booking.business_context || DEFAULT_TIMELINE_CONTEXT,
            action_type: 'booking_confirmed',
            actor_user_id: actorUserId(actor),
            meta: {
                from_status: 'preliminary',
                to_status: 'confirmed',
                source,
                note,
                confirmed_at: confirmedAt || booking.confirmed_at || null
            }
        },
        booking.business_context || DEFAULT_TIMELINE_CONTEXT
    );
}

async function insertBookingMarkedPreliminaryHistory(client, { booking, actor, source, note, previousStatus, changedAt }) {
    await insertScopedHistory(client, 'booking_marked_preliminary', actor?.username, {
            entity_type: 'booking',
            entity_id: booking.id,
            business_context: booking.business_context || DEFAULT_TIMELINE_CONTEXT,
            action_type: 'booking_marked_preliminary',
            actor_user_id: actorUserId(actor),
            meta: {
                from_status: previousStatus || 'confirmed',
                to_status: 'preliminary',
                source,
                note,
                marked_preliminary_at: changedAt || booking.updated_at || null
            }
        },
        booking.business_context || DEFAULT_TIMELINE_CONTEXT
    );
}

function bookingNotificationPayload(row) {
    const mapped = mapBookingRowWithVersion(row);
    return {
        ...mapped,
        program_code: mapped.programCode,
        program_name: mapped.programName,
        kids_count: mapped.kidsCount,
        created_by: mapped.createdBy
    };
}

function runBookingConfirmationSideEffects(row, actor, source, updatedRows = []) {
    const booking = mapBookingRowWithVersion(row);
    const username = actor?.username;
    const notifyPayload = bookingNotificationPayload(row);
    const notifyCatch = err => log.error(`Telegram notify failed (confirm): ${err.message}`);

    if (!row.skip_notification && !row.linked_to) getLineName(booking.lineId, booking.date, booking.businessContext || DEFAULT_TIMELINE_CONTEXT)
        .then(lineName => notifyTelegram('create', notifyPayload, {
            username,
            bookingId: booking.id,
            lineName,
            businessContext: booking.businessContext || DEFAULT_TIMELINE_CONTEXT
        }).catch(notifyCatch))
        .catch(notifyCatch);

    processBookingAutomation({ ...booking, _event: 'confirm' })
        .catch(err => log.error(`Automation failed (confirm): ${err.message}`));

    const broadcastRows = updatedRows.length ? updatedRows : [row];
    for (const updatedRow of broadcastRows) {
        const updatedBooking = mapBookingRowWithVersion(updatedRow);
        broadcastBookingEvent('booking:updated', updatedBooking, actor?.id?.toString());
    }

    if (!row.skip_notification && !row.linked_to) publishEvent('booking.confirmed', {
        booking_id: booking.id,
        business_context: booking.businessContext || DEFAULT_TIMELINE_CONTEXT,
        date: booking.date,
        time: booking.time,
        room: booking.room,
        program_code: booking.programCode,
        program_name: booking.programName,
        old_status: 'preliminary',
        new_status: 'confirmed',
        updated_by: username,
        confirmation_source: source
    }, `booking_confirmed_${booking.id}_${Date.now()}`);
}

function runBookingPreliminarySideEffects(row, actor, source, updatedRows = [], previousStatus = 'confirmed') {
    const booking = mapBookingRowWithVersion(row);
    const username = actor?.username;

    const broadcastRows = updatedRows.length ? updatedRows : [row];
    for (const updatedRow of broadcastRows) {
        const updatedBooking = mapBookingRowWithVersion(updatedRow);
        broadcastBookingEvent('booking:updated', updatedBooking, actor?.id?.toString());
    }

    if (bookingNotifications.visible({ ...row, status: previousStatus })) {
        notifyTelegram('status_change', bookingNotificationPayload(row), { username, bookingId: row.id, businessContext: row.business_context })
            .catch(error => log.error('Preliminary notification failed', error));
    }
    publishEvent('booking.status_changed', {
        booking_id: booking.id,
        business_context: booking.businessContext || DEFAULT_TIMELINE_CONTEXT,
        date: booking.date,
        time: booking.time,
        room: booking.room,
        program_code: booking.programCode,
        old_status: previousStatus || 'confirmed',
        new_status: 'preliminary',
        updated_by: username,
        status_source: source
    }, `booking_preliminary_${booking.id}_${Date.now()}`);
}

const ATOMIC_LINKED_FIELDS = new Map([
    ['date', 'date'],
    ['time', 'time'],
    ['lineId', 'line_id'],
    ['room', 'room'],
    ['roomResourceId', 'room_resource_id'],
    ['duration', 'duration']
]);

const ATOMIC_LINKED_HISTORY_ACTIONS = new Set([
    'drag', 'undo_drag',
    'resize', 'undo_resize',
    'shift', 'undo_shift'
]);

const BANQUET_LINK_RELATION_TYPE = 'banquet_activity';
const SHARED_ROOM_LINK_RELATION_TYPE = 'shared_room_activity';
const BOOKING_VISUAL_LINK_RELATION_TYPES = Object.freeze([
    BANQUET_LINK_RELATION_TYPE,
    SHARED_ROOM_LINK_RELATION_TYPE
]);

function normalizeBookingLinkRelationType(value, fallback = BANQUET_LINK_RELATION_TYPE) {
    const relationType = String(value || '').trim();
    return BOOKING_VISUAL_LINK_RELATION_TYPES.includes(relationType) ? relationType : fallback;
}

function normalizeBanquetLinkPair(sourceId, targetId) {
    const a = String(sourceId || '').trim();
    const b = String(targetId || '').trim();
    if (!a || !b || a === b) return null;
    return a < b ? [a, b] : [b, a];
}

function mapBanquetLinkRow(row, relativeBookingId = null) {
    const bookingA = row.booking_a_id;
    const bookingB = row.booking_b_id;
    const targetId = relativeBookingId && String(relativeBookingId) === String(bookingA)
        ? bookingB
        : bookingA;
    return {
        id: row.id,
        bookingId: relativeBookingId || bookingA,
        targetId,
        bookingAId: bookingA,
        bookingBId: bookingB,
        relationType: row.relation_type || BANQUET_LINK_RELATION_TYPE,
        label: row.label || null,
        createdAt: row.created_at || null,
        createdBy: row.created_by || null
    };
}

function mapBookingVisualLinkRowsForResponse(rows = [], preferredBookingId = null, fallbackBookingIds = []) {
    const fallbackSet = new Set((Array.isArray(fallbackBookingIds) ? fallbackBookingIds : [])
        .filter(Boolean)
        .map(id => String(id)));
    return (Array.isArray(rows) ? rows : []).map(row => {
        const preferred = preferredBookingId && (
            String(row.booking_a_id) === String(preferredBookingId)
            || String(row.booking_b_id) === String(preferredBookingId)
        )
            ? preferredBookingId
            : null;
        const fallback = preferred || [row.booking_a_id, row.booking_b_id].find(id => fallbackSet.has(String(id)));
        return mapBanquetLinkRow(row, fallback || preferredBookingId || row.booking_a_id);
    });
}

async function attachBanquetLinksToBookings(bookings, businessContext) {
    if (!Array.isArray(bookings) || bookings.length === 0) return bookings;
    const ids = bookings.map(booking => booking.id).filter(Boolean);
    if (ids.length === 0) return bookings;

    let linksResult;
    try {
        linksResult = await pool.query(
            `SELECT id, booking_a_id, booking_b_id, relation_type, label, created_at, created_by
               FROM booking_banquet_links
              WHERE business_context = $1
                AND relation_type = ANY($2::text[])
                AND booking_a_id = ANY($3::text[])
                AND booking_b_id = ANY($3::text[])
              ORDER BY created_at ASC, id ASC`,
            [businessContext || DEFAULT_TIMELINE_CONTEXT, BOOKING_VISUAL_LINK_RELATION_TYPES, ids]
        );
    } catch (err) {
        log.warn(`Booking visual link enrichment skipped: ${err.message}`);
        return bookings.map(booking => ({
            ...booking,
            bookingLinks: Array.isArray(booking.bookingLinks) ? booking.bookingLinks : [],
            banquetLinks: Array.isArray(booking.banquetLinks) ? booking.banquetLinks : [],
            sharedRoomLinks: Array.isArray(booking.sharedRoomLinks) ? booking.sharedRoomLinks : []
        }));
    }
    const byBooking = new Map(ids.map(id => [String(id), []]));
    linksResult.rows.forEach(row => {
        const a = String(row.booking_a_id);
        const b = String(row.booking_b_id);
        if (byBooking.has(a)) byBooking.get(a).push(mapBanquetLinkRow(row, a));
        if (byBooking.has(b)) byBooking.get(b).push(mapBanquetLinkRow(row, b));
    });
    return bookings.map(booking => {
        const bookingLinks = byBooking.get(String(booking.id)) || [];
        return {
            ...booking,
            bookingLinks,
            banquetLinks: bookingLinks.filter(link => link.relationType === BANQUET_LINK_RELATION_TYPE),
            sharedRoomLinks: bookingLinks.filter(link => link.relationType === SHARED_ROOM_LINK_RELATION_TYPE)
        };
    });
}

async function upsertBanquetLink(client, businessContext, sourceId, targetId, label, user, relationType = BANQUET_LINK_RELATION_TYPE) {
    const pair = normalizeBanquetLinkPair(sourceId, targetId);
    if (!pair) return null;
    const normalizedRelationType = normalizeBookingLinkRelationType(relationType);
    await client.query(
        `DELETE FROM booking_banquet_links
          WHERE business_context = $1
            AND booking_a_id = $3
            AND booking_b_id = $2
            AND relation_type = $4`,
        [businessContext, pair[0], pair[1], normalizedRelationType]
    );
    const insert = await client.query(
        `INSERT INTO booking_banquet_links
            (business_context, booking_a_id, booking_b_id, relation_type, label, created_by_user_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (business_context, booking_a_id, booking_b_id, relation_type)
         DO UPDATE SET label = COALESCE(EXCLUDED.label, booking_banquet_links.label),
                       updated_at = NOW()
         RETURNING id, booking_a_id, booking_b_id, relation_type, label, created_at, created_by`,
        [businessContext, pair[0], pair[1], normalizedRelationType, label || null, actorUserId(user), user?.username || null]
    );
    return insert.rows[0] || null;
}

function bookingTimesOverlap(first, second) {
    if (!first?.time || !second?.time) return false;
    const firstStart = timeToMinutes(first.time);
    const secondStart = timeToMinutes(second.time);
    if (!Number.isFinite(firstStart) || !Number.isFinite(secondStart)) return false;
    const firstEnd = firstStart + (parseInt(first.duration, 10) || 0);
    const secondEnd = secondStart + (parseInt(second.duration, 10) || 0);
    return firstStart < secondEnd && firstEnd > secondStart;
}

function isRootBookingRow(row = {}) {
    return !String(row.linked_to || row.linkedTo || '').trim();
}

function sharedRoomLinkLabel(row = {}) {
    const room = String(row.room || '').trim();
    return room ? `same room: ${room}` : 'same room';
}

async function bookingVisualLinkPairExists(client, businessContext, sourceId, targetId) {
    const pair = normalizeBanquetLinkPair(sourceId, targetId);
    if (!pair) return true;
    const existing = await client.query(
        `SELECT 1
           FROM booking_banquet_links
          WHERE business_context = $1
            AND booking_a_id = $2
            AND booking_b_id = $3
            AND relation_type = ANY($4::text[])
          LIMIT 1`,
        [businessContext || DEFAULT_TIMELINE_CONTEXT, pair[0], pair[1], BOOKING_VISUAL_LINK_RELATION_TYPES]
    );
    return existing.rowCount > 0;
}

async function createSharedRoomActivityLinks(client, businessContext, bookingRow, user) {
    if (!bookingRow?.id || !isRootBookingRow(bookingRow) || !isRealRoom(bookingRow.room)) return [];
    if (!isRoomConflictBlockingRoom(bookingRow.room)) return [];
    if (!bookingRow.date || !bookingRow.time) return [];
    try {
        const result = await client.query(
            `SELECT id, date, time, duration, room, status, linked_to, label, program_code, program_name, group_name
               FROM bookings
              WHERE date = $1
                AND room = $2
                AND COALESCE(business_context, '${DEFAULT_TIMELINE_CONTEXT}') = $3
                AND ${bookingActiveStatusSql()}
                AND id <> $4
                AND NULLIF(COALESCE(linked_to, ''), '') IS NULL
              ORDER BY time ASC, id ASC`,
            [bookingRow.date, bookingRow.room, businessContext || DEFAULT_TIMELINE_CONTEXT, bookingRow.id]
        );
        const created = [];
        for (const candidate of result.rows) {
            if (bookingTimesOverlap(bookingRow, candidate)) continue;
            if (await bookingVisualLinkPairExists(client, businessContext, bookingRow.id, candidate.id)) continue;
            const linkRow = await upsertBanquetLink(
                client,
                businessContext || DEFAULT_TIMELINE_CONTEXT,
                bookingRow.id,
                candidate.id,
                sharedRoomLinkLabel(bookingRow),
                user,
                SHARED_ROOM_LINK_RELATION_TYPE
            );
            if (!linkRow) continue;
            created.push(linkRow);
            await insertScopedHistory(client, 'booking_shared_room_link_created', user?.username, {
                booking_id: bookingRow.id,
                target_booking_id: candidate.id,
                business_context: businessContext || DEFAULT_TIMELINE_CONTEXT,
                relation_type: SHARED_ROOM_LINK_RELATION_TYPE,
                room: bookingRow.room,
                date: bookingRow.date
            }, businessContext || DEFAULT_TIMELINE_CONTEXT);
        }
        return created;
    } catch (err) {
        log.warn(`Shared-room visual links skipped for booking ${bookingRow.id}: ${err.message}`);
        return [];
    }
}

function pickAtomicLinkedPatch(input) {
    const patch = {};
    if (!input || typeof input !== 'object') return patch;
    for (const [apiField, dbField] of ATOMIC_LINKED_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(input, apiField) && input[apiField] !== undefined) {
            patch[dbField] = apiField === 'duration' ? parseInt(input[apiField], 10) : input[apiField];
        }
    }
    return patch;
}

function buildAtomicLinkedCandidate(row, patch = {}) {
    return {
        id: row.id,
        business_context: row.business_context || DEFAULT_TIMELINE_CONTEXT,
        date: Object.prototype.hasOwnProperty.call(patch, 'date') ? patch.date : row.date,
        time: Object.prototype.hasOwnProperty.call(patch, 'time') ? patch.time : row.time,
        line_id: Object.prototype.hasOwnProperty.call(patch, 'line_id') ? patch.line_id : row.line_id,
        duration: Object.prototype.hasOwnProperty.call(patch, 'duration') ? patch.duration : row.duration,
        room: Object.prototype.hasOwnProperty.call(patch, 'room') ? patch.room : row.room,
        room_resource_id: Object.prototype.hasOwnProperty.call(patch, 'room_resource_id') ? patch.room_resource_id : row.room_resource_id,
        hosts: row.hosts,
        label: row.label,
        program_code: row.program_code,
        program_name: row.program_name,
        category: row.category,
        extra_data: row.extra_data,
        linked_to: row.linked_to,
        status: row.status
    };
}

function validateAtomicLinkedCandidate(candidate) {
    if (!validateDate(candidate.date)) return 'Invalid date format';
    if (!validateTime(candidate.time)) return 'Invalid time format';
    const duration = Number(candidate.duration);
    if (!Number.isFinite(duration) || duration < 0 || duration > 1440) return 'Duration must be between 0 and 1440 minutes';
    const start = timeToMinutes(candidate.time);
    if (start + duration > 1440) return 'Booking cannot exceed midnight';
    return null;
}

const NON_OPERATIONAL_ROOM_LABELS = new Set([
    'Інше',
    'Other',
    '\u0420\u2020\u0420\u0405\u0421\u20ac\u0420\u00b5' // Legacy mojibake for "Інше".
]);

function isRealRoom(room) {
    const normalizedRoom = String(room || '').trim();
    return Boolean(normalizedRoom && !NON_OPERATIONAL_ROOM_LABELS.has(normalizedRoom));
}

function requireBookingRoom(payload) {
    const room = String(payload?.room || '').trim();
    if (payload) payload.room = room;
    return room ? null : 'Оберіть кімнату';
}

function bookingWorkingHoursErrorPayload(validation) {
    return {
        success: false,
        error: validation?.error || 'Booking is outside working hours',
        code: validation?.code || 'BOOKING_OUTSIDE_WORKING_HOURS',
        details: validation?.details || undefined
    };
}

function sendBookingWorkingHoursError(res, validation) {
    return res.status(400).json(bookingWorkingHoursErrorPayload(validation));
}

function validateBookingWorkingHoursForWrite(booking, options = {}) {
    return validateBookingWithinWorkingHours(booking, options);
}

function rejectBookingOutsideWorkingHours(res, booking, options = {}) {
    const validation = validateBookingWorkingHoursForWrite(booking, options);
    return validation.valid ? false : sendBookingWorkingHoursError(res, validation);
}

function normalizeTimelineView(value) {
    return String(value || '').trim().toLowerCase() === 'rooms' ? 'rooms' : 'animators';
}

function timelineViewFromRequest(req, fallback = 'animators') {
    const body = req?.body || {};
    return normalizeTimelineView(
        req?.query?.timelineView
        || body.timelineView
        || body.main?.timelineView
        || fallback
    );
}

function bookingTimelineIdentity(booking = {}) {
    const candidates = [
        booking.timelineIdentity,
        booking.timeline_identity,
        booking.extraData?.timelineIdentity,
        booking.extraData?.timeline_identity,
        booking.extra_data?.timelineIdentity,
        booking.extra_data?.timeline_identity
    ];
    for (const candidate of candidates) {
        if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) return candidate;
    }
    for (const raw of [booking.extraData, booking.extra_data]) {
        if (typeof raw !== 'string' || !raw.trim()) continue;
        try {
            const parsed = JSON.parse(raw);
            const identity = parsed?.timelineIdentity || parsed?.timeline_identity;
            if (identity && typeof identity === 'object' && !Array.isArray(identity)) return identity;
        } catch {}
    }
    return {};
}

function bookingSourceLineId(booking = {}) {
    const identity = bookingTimelineIdentity(booking);
    return String(
        booking.lineId
        || booking.line_id
        || identity.lineId
        || identity.line_id
        || identity.resourceId
        || identity.resource_id
        || booking.resourceId
        || booking.resource_id
        || ''
    ).trim();
}

function bookingSourceResourceId(booking = {}) {
    const identity = bookingTimelineIdentity(booking);
    return String(
        booking.resourceId
        || booking.resource_id
        || identity.resourceId
        || identity.resource_id
        || bookingSourceLineId(booking)
        || ''
    ).trim();
}

function bookingSourceResourceType(booking = {}, businessContext = DEFAULT_TIMELINE_CONTEXT) {
    const identity = bookingTimelineIdentity(booking);
    return String(
        booking.resourceType
        || booking.resource_type
        || identity.resourceType
        || identity.resource_type
        || timelineResourceTypeForBooking(businessContext, booking)
        || ''
    ).trim() || null;
}

function bookingSourceResourceName(booking = {}) {
    const identity = bookingTimelineIdentity(booking);
    return String(
        booking.resourceName
        || booking.resource_name
        || booking.lineName
        || booking.line_name
        || identity.resourceName
        || identity.resource_name
        || identity.lineName
        || identity.line_name
        || ''
    ).trim() || null;
}

function bookingHasRoomServiceMarkerSurface(booking = {}) {
    if (!isBanquetServiceRootBooking(booking)) return false;
    const bookingPackage = bookingPackageFromPayload(booking);
    return hasNonEmptyArray(bookingPackage.serviceEvents || bookingPackage.service_events)
        || hasNonEmptyArray(bookingPackage.menuPositions || bookingPackage.menu_positions);
}

function buildBookingTimelineProjection(booking = {}, timelineView = 'animators') {
    const view = normalizeTimelineView(timelineView);
    const businessContext = booking.businessContext || booking.business_context || DEFAULT_TIMELINE_CONTEXT;
    const status = String(booking.status || 'confirmed').trim().toLowerCase();
    const cancelled = status === 'cancelled';
    const linkedChild = Boolean(String(booking.linkedTo || booking.linked_to || '').trim());
    const sourceLineId = bookingSourceLineId(booking) || null;
    const sourceResourceId = bookingSourceResourceId(booking) || null;
    const sourceResourceType = bookingSourceResourceType(booking, businessContext);
    const sourceResourceName = bookingSourceResourceName(booking);
    const room = String(booking.room || '').trim();
    const hasRoom = isRealRoom(room);
    const roomResolution = booking.roomTimelineResolution || booking.room_timeline_resolution || null;
    const roomResourceId = booking.roomResourceId
        || booking.room_resource_id
        || roomResolution?.resourceId
        || (hasRoom ? room : null);
    const roomResourceName = roomResolution?.resourceName || (hasRoom ? room : null);
    const banquetService = isBanquetServiceTimelineBooking(booking);
    const banquetServiceRoot = isBanquetServiceRootBooking(booking);
    const roomProjectableService = isRoomProjectableBanquetServiceRootBooking(booking);
    const visibleInAnimatorTimeline = Boolean(!cancelled && !banquetService && sourceResourceId);
    const visibleInRoomTimeline = Boolean(
        !cancelled
        && !linkedChild
        && hasRoom
        && (!banquetServiceRoot || roomProjectableService)
    );
    const currentVisible = view === 'rooms' ? visibleInRoomTimeline : visibleInAnimatorTimeline;
    const resourceId = view === 'rooms' ? roomResourceId : sourceResourceId;
    const resourceType = view === 'rooms' ? 'room' : (banquetService ? 'service' : (sourceResourceType || 'unknown'));
    const resourceName = view === 'rooms' ? roomResourceName : sourceResourceName;
    let displaySurface = 'hidden';
    let hiddenReason = null;

    if (currentVisible) {
        displaySurface = view === 'rooms' && banquetServiceRoot && bookingHasRoomServiceMarkerSurface(booking)
            ? 'service_marker'
            : 'booking_block';
    } else if (cancelled) {
        hiddenReason = 'cancelled';
    } else if (view !== 'rooms' && banquetService) {
        hiddenReason = 'banquet_service_hidden_from_animator';
    } else if (view !== 'rooms' && !sourceResourceId) {
        hiddenReason = 'missing_animator_resource';
    } else if (view === 'rooms' && linkedChild) {
        hiddenReason = 'linked_child_hidden_from_room_timeline';
    } else if (view === 'rooms' && !hasRoom) {
        hiddenReason = 'missing_room_resource';
    } else if (view === 'rooms' && banquetServiceRoot && !roomProjectableService) {
        hiddenReason = 'banquet_service_not_room_projectable';
    } else {
        hiddenReason = 'not_visible_in_timeline_view';
    }

    return {
        timelineView: view,
        view,
        resourceType,
        resourceId,
        resourceName,
        lineId: sourceLineId,
        sourceLineId,
        visibleInAnimatorTimeline,
        visibleInRoomTimeline,
        displaySurface,
        hiddenReason,
        businessContext,
        date: booking.date || null,
        legacyRoomName: view === 'rooms' ? (roomResolution?.legacyRoomName || room || null) : null,
        roomResourceStatus: view === 'rooms' ? (roomResolution?.status || (hasRoom ? 'legacy' : 'missing')) : null,
        diagnosticReason: view === 'rooms' ? (roomResolution?.diagnosticReason || null) : null,
        assignmentAllowed: view === 'rooms' ? roomResolution?.assignmentAllowed !== false : true
    };
}

function projectBookingForTimelineView(booking = {}, timelineView = 'animators') {
    const projection = buildBookingTimelineProjection(booking, timelineView);
    if (timelineView !== 'rooms') {
        const previousIdentity = bookingTimelineIdentity(booking);
        return {
            ...booking,
            timelineIdentity: {
                ...previousIdentity,
                businessContext: previousIdentity.businessContext || previousIdentity.business_context || projection.businessContext,
                resourceId: previousIdentity.resourceId || previousIdentity.resource_id || projection.resourceId,
                lineId: previousIdentity.lineId || previousIdentity.line_id || projection.lineId,
                resourceType: previousIdentity.resourceType || previousIdentity.resource_type || projection.resourceType,
                resourceName: previousIdentity.resourceName || previousIdentity.resource_name || projection.resourceName,
                lineName: previousIdentity.lineName || previousIdentity.line_name || projection.resourceName
            },
            timelineProjection: {
                ...(booking.timelineProjection || {}),
                ...projection
            }
        };
    }
    const room = String(booking.room || '').trim();
    if (!room) {
        return {
            ...booking,
            timelineProjection: {
                ...(booking.timelineProjection || {}),
                ...projection
            }
        };
    }
    const previousIdentity = booking.timelineIdentity || {};
    return {
        ...booking,
        resourceId: projection.resourceId,
        resourceType: 'room',
        timelineIdentity: {
            ...previousIdentity,
            businessContext: booking.businessContext || previousIdentity.businessContext || DEFAULT_TIMELINE_CONTEXT,
            resourceId: projection.resourceId,
            resourceType: 'room',
            resourceName: projection.resourceName,
            legacyRoomName: projection.legacyRoomName,
            lineId: booking.lineId || previousIdentity.lineId || null,
            source: projection.diagnosticReason ? 'room_timeline_resolver' : 'room_timeline_projection'
        },
        timelineProjection: {
            ...(booking.timelineProjection || {}),
            ...projection
        }
    };
}

function bookingMatchesBanquetServiceLine(value) {
    return String(value || '').trim() === BANQUET_SERVICE_LINE_ID;
}

function isBanquetServiceTimelineBooking(booking = {}) {
    const identity = booking.timelineIdentity || booking.timeline_identity || {};
    return [
        booking.lineId,
        booking.line_id,
        booking.resourceId,
        booking.resource_id,
        identity.resourceId,
        identity.resource_id,
        identity.lineId,
        identity.line_id
    ].some(bookingMatchesBanquetServiceLine);
}

function isBanquetServiceRootBooking(booking = {}) {
    return isBanquetServiceTimelineBooking(booking)
        && !String(booking.linkedTo || booking.linked_to || '').trim();
}

function getBookingExtraDataObject(booking = {}) {
    const extra = booking.extraData ?? booking.extra_data;
    if (extra && typeof extra === 'object' && !Array.isArray(extra)) return extra;
    if (typeof extra === 'string' && extra.trim()) {
        try {
            const parsed = JSON.parse(extra);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        } catch {
            return {};
        }
    }
    return {};
}

function hasNonEmptyArray(value) {
    return Array.isArray(value) && value.length > 0;
}

const BOOKING_PAST_VALIDATION_TIME_ZONE = 'Europe/Kyiv';

function bookingKyivClock(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: BOOKING_PAST_VALIDATION_TIME_ZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(now).reduce((acc, part) => {
        if (part.type !== 'literal') acc[part.type] = part.value;
        return acc;
    }, {});
    const hour = Number(parts.hour || 0);
    const minute = Number(parts.minute || 0);
    const second = Number(parts.second || 0);
    return {
        date: `${parts.year}-${parts.month}-${parts.day}`,
        seconds: (hour * 3600) + (minute * 60) + second
    };
}

function bookingPackageFromPayload(booking = {}) {
    const extra = getBookingExtraDataObject(booking);
    return booking.bookingPackage
        || booking.booking_package
        || extra.bookingPackage
        || extra.booking_package
        || {};
}

function normalizedBookingPastValidationTime(value) {
    const time = String(value || '').trim();
    return validateTime(time) ? time : null;
}

function bookingPackageOperationalTimeCandidates(booking = {}) {
    const bookingPackage = bookingPackageFromPayload(booking);
    const positions = bookingPackage.menuPositions || bookingPackage.menu_positions || booking.menuPositions || booking.menu_positions || [];
    const events = bookingPackage.serviceEvents || bookingPackage.service_events || booking.serviceEvents || booking.service_events || [];
    const candidates = [];

    if (Array.isArray(positions)) {
        positions.forEach(item => {
            const time = normalizedBookingPastValidationTime(item?.servingTime || item?.serving_time);
            if (time) candidates.push({ time, label: 'Час видачі' });
        });
    }
    if (Array.isArray(events)) {
        events.forEach(item => {
            const time = normalizedBookingPastValidationTime(item?.time || item?.servingTime || item?.serving_time);
            if (time) candidates.push({ time, label: 'Час події' });
        });
    }
    return candidates;
}

function shouldUseKitchenOperationalPastValidation(booking = {}) {
    const extra = getBookingExtraDataObject(booking);
    const workspace = extra.bookingWorkspace || extra.booking_workspace || {};
    const scenario = String(workspace.scenario || booking.scenario || '').trim().toLowerCase();
    const programCode = String(booking.programCode || booking.program_code || '').trim().toUpperCase();
    return scenario === 'kitchen_only'
        || programCode === 'KITCHEN'
        || isBanquetServiceRootBooking(booking);
}

function bookingPastValidationTimeCandidates(booking = {}) {
    const operationalCandidates = shouldUseKitchenOperationalPastValidation(booking)
        ? bookingPackageOperationalTimeCandidates(booking)
        : [];
    if (operationalCandidates.length) return operationalCandidates;
    const fallbackTime = normalizedBookingPastValidationTime(booking.time);
    return fallbackTime ? [{ time: fallbackTime, label: 'Час бронювання' }] : [];
}

function bookingTimeCandidateIsPast(date, time, today) {
    if (!validateDate(date) || !validateTime(time)) return false;
    if (date < today.date) return true;
    if (date > today.date) return false;
    return timeToMinutes(time) * 60 < today.seconds;
}

function bookingPastValidationError(booking, { confirmedPastDate, today = bookingKyivClock() } = {}) {
    const date = String(booking.date || '').trim();
    if (date === confirmedPastDate && date < today.date) return null;
    const pastCandidate = bookingPastValidationTimeCandidates(booking)
        .find(candidate => bookingTimeCandidateIsPast(date, candidate.time, today));
    if (!pastCandidate) return null;
    const label = pastCandidate.label || 'Час бронювання';
    return `${label} ${pastCandidate.time} вже в минулому. Оберіть майбутній час.`;
}

function isRoomProjectableBanquetServiceRootBooking(booking = {}) {
    if (!isBanquetServiceRootBooking(booking) || !isRealRoom(booking.room)) return false;
    if (isStandaloneRoomBooking(booking)) return true;
    const extra = getBookingExtraDataObject(booking);
    const workspace = extra.bookingWorkspace || extra.booking_workspace || {};
    const bookingPackage = bookingPackageFromPayload(booking);
    return String(booking.category || booking.category_id || '').trim().toLowerCase() === 'banquet'
        || String(booking.programCode || booking.program_code || '').trim().toUpperCase() === 'KITCHEN'
        || String(workspace.scenario || '').trim().toLowerCase() === 'kitchen_only'
        || hasNonEmptyArray(bookingPackage.menuPositions || bookingPackage.menu_positions)
        || hasNonEmptyArray(bookingPackage.serviceEvents || bookingPackage.service_events)
        || Boolean(String(booking.banquetMenu || booking.banquet_menu || '').trim())
        || Boolean(booking.banquetGuests || booking.banquet_guests || booking.banquetAdults || booking.banquet_adults || booking.banquetTables || booking.banquet_tables);
}

function managerDepositPayloadForBooking(booking = {}) {
    const extra = getBookingExtraDataObject(booking);
    const payload = booking.deposit
        || booking.banquetDeposit
        || booking.bookingDeposit
        || booking.depositData
        || extra.deposit
        || extra.banquetDeposit
        || extra.bookingDeposit
        || extra.depositData
        || null;
    return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
}

function bookingAcceptsManagerDeposit(booking = {}) {
    if (isRoomProjectableBanquetServiceRootBooking(booking)) return true;
    const extra = getBookingExtraDataObject(booking);
    const workspace = extra.bookingWorkspace || extra.booking_workspace || {};
    const bookingPackage = bookingPackageFromPayload(booking);
    const category = String(booking.category || booking.category_id || '').trim().toLowerCase();
    const programCode = String(booking.programCode || booking.program_code || '').trim().toUpperCase();
    return category === 'banquet'
        || category === 'kitchen'
        || programCode === 'KITCHEN'
        || String(workspace.scenario || '').trim().toLowerCase() === 'kitchen_only'
        || hasNonEmptyArray(bookingPackage.menuPositions || bookingPackage.menu_positions)
        || Boolean(String(booking.banquetMenu || booking.banquet_menu || '').trim())
        || Boolean(booking.banquetGuests || booking.banquet_guests || booking.banquetAdults || booking.banquet_adults || booking.banquetTables || booking.banquet_tables);
}

async function syncManagerDepositForBooking(db, booking = {}, row = {}, businessContext, user) {
    const payload = managerDepositPayloadForBooking(booking);
    if (!payload || !bookingAcceptsManagerDeposit({ ...booking, ...row })) return null;
    return upsertManagerBookingDeposit({
        bookingId: row.id || booking.id,
        businessContext,
        deposit: payload,
        source: 'routes/bookings.syncManagerDepositForBooking',
        actor: user,
        managerReportedBy: user?.id || null
    }, { db });
}

function projectBookingsForTimelineView(bookings = [], timelineView = 'animators') {
    if (timelineView !== 'rooms') {
        return bookings.map(booking => projectBookingForTimelineView(booking, timelineView));
    }
    return bookings
        .filter(booking => !isBanquetServiceRootBooking(booking) || isRoomProjectableBanquetServiceRootBooking(booking))
        .filter(booking => !String(booking.linkedTo || '').trim() && isRealRoom(booking.room))
        .map(booking => projectBookingForTimelineView(booking, timelineView));
}

async function hydrateBookingRoomFromTimelineResource(queryable, payload, businessContext) {
    if (!payload || String(payload.room || '').trim() || !payload.lineId) return payload;
    const resource = await resolveBookingTimelineResource(queryable, payload, businessContext, { includeInactive: true });
    if (resource && ['cabinet', 'specialist', 'online'].includes(resource.type)) {
        payload.room = resource.name;
        payload.resourceId = resource.resourceId;
        payload.resourceType = resource.type;
        payload.lineId = resource.resourceId;
    }
    return payload;
}

function nullableBookingCount(value) {
    return value === undefined || value === null || value === '' ? null : value;
}

function hasAdmissionTicketPayload(booking = {}) {
    if (!booking || typeof booking !== 'object') return false;
    return Object.prototype.hasOwnProperty.call(booking, 'ticketQuantities')
        || Object.prototype.hasOwnProperty.call(booking, 'ticket_quantities')
        || hasTicketQuoteInput(booking)
        || hasTicketSnapshotFields(booking);
}

function bookingRequiresStrictFinanceSync(booking = {}) {
    return Boolean(readAdmissionTicketSnapshot(booking) || booking.extra_data?.promotion || booking.extra_data?.extraHost);
}

function financeFollowsBooking(booking, businessContext) {
    return parkSideEffectsAllowedForContext(businessContext) && !hasTrustedQaBookingMarker(booking);
}

// Confirming creates the income row, un-confirming removes it. Tickets fail closed;
// for other bookings a finance problem must not block the status change.
async function syncBookingStatusFinance(client, booking, { businessContext, actor, strictLabel, label }) {
    const strict = bookingRequiresStrictFinanceSync(booking);
    if (!strict && !financeFollowsBooking(booking, businessContext)) return;
    await syncBookingFinanceInTransaction(client, booking, {
        businessContext,
        createdBy: actor.username,
        previousBooking: booking,
        optional: !strict,
        label: strict ? strictLabel : label
    });
}

const BOOKING_WRITE_ALIAS_PAIRS = Object.freeze([
    ['banquetGuests', 'banquet_guests', 'count'],
    ['banquetAdults', 'banquet_adults', 'count'],
    ['banquetTables', 'banquet_tables', 'count'],
    ['banquetMenu', 'banquet_menu', 'text'],
    ['kidsCount', 'kids_count', 'count'],
    ['ticketQuantities', 'ticket_quantities', 'json'],
    ['ticketQuote', 'ticket_quote', 'json'],
    ['convertLegacy', 'convert_legacy', 'boolean']
]);

function stableBookingAliasJson(value) {
    if (Array.isArray(value)) return value.map(stableBookingAliasJson);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
        Object.keys(value)
            .sort()
            .map(key => [key, stableBookingAliasJson(value[key])])
    );
}

function normalizedBookingAliasValue(value, kind) {
    if (kind === 'count') {
        if (value === undefined || value === null || value === '') return null;
        const number = Number(value);
        return Number.isFinite(number) ? number : String(value);
    }
    if (kind === 'boolean') {
        if (value === true || String(value).toLowerCase() === 'true') return true;
        if (value === false || String(value).toLowerCase() === 'false') return false;
        return value;
    }
    if (kind === 'text') return value === undefined || value === null ? null : String(value);
    return JSON.stringify(stableBookingAliasJson(value));
}

function canonicalizeBookingWriteAliases(booking = {}) {
    if (!booking || typeof booking !== 'object' || Array.isArray(booking)) return null;
    for (const [camel, snake, kind] of BOOKING_WRITE_ALIAS_PAIRS) {
        const hasCamel = Object.prototype.hasOwnProperty.call(booking, camel);
        const hasSnake = Object.prototype.hasOwnProperty.call(booking, snake);
        if (hasCamel && hasSnake) {
            const camelValue = normalizedBookingAliasValue(booking[camel], kind);
            const snakeValue = normalizedBookingAliasValue(booking[snake], kind);
            if (camelValue !== snakeValue) return { camel, snake };
        } else if (!hasCamel && hasSnake) {
            booking[camel] = booking[snake];
        }
    }
    return null;
}

function rejectBookingWriteAliasConflict(res, booking = {}) {
    const conflict = canonicalizeBookingWriteAliases(booking);
    if (!conflict) return false;
    res.status(422).json({
        success: false,
        code: 'BOOKING_FIELD_ALIAS_CONFLICT',
        error: `Conflicting values were supplied for ${conflict.camel} and ${conflict.snake}`,
        details: conflict
    });
    return true;
}

function wouldPersistAdmissionTicketsOnLinkedBooking(booking = {}, existingBooking = {}) {
    const linkedTo = String(
        existingBooking.linked_to
        || existingBooking.linkedTo
        || booking.linkedTo
        || booking.linked_to
        || ''
    ).trim();
    if (!linkedTo) return false;
    return hasAdmissionTicketPayload(booking)
        || readAdmissionTicketSnapshot(existingBooking)?.kind === 'v3';
}

function sendTicketPackageOwnerRequired(res) {
    return res.status(422).json({
        success: false,
        code: 'TICKET_PACKAGE_OWNER_REQUIRED',
        error: 'Ticket snapshot can be saved only on the canonical package owner booking'
    });
}

function rejectClientTicketSnapshotPayload(res, booking = {}) {
    if (!booking || typeof booking !== 'object') return false;
    const nestedQuoteField = nestedTicketQuotePath(booking);
    if (!nestedQuoteField && !hasTicketSnapshotFields(booking)) return false;
    res.status(422).json({
        success: false,
        code: 'TICKET_SNAPSHOT_INPUT_FORBIDDEN',
        error: 'Ticket snapshots are server-generated and cannot be supplied by the client',
        details: {
            field: nestedQuoteField || 'bookingPackage'
        }
    });
    return true;
}

async function validateBookingRoomResourceForWrite(queryable, payload, businessContext, options = {}) {
    try {
        await canonicalizeBookingRoomResource(queryable, businessContext, payload, {
            required: activeEventGenixRoomIdentityRequired(payload, businessContext),
            allowInactiveResourceId: options.allowInactiveResourceId || null
        });
        return null;
    } catch (error) {
        if (!String(error?.code || '').startsWith('ROOM_RESOURCE_')) throw error;
        return {
            status: Number(error.statusCode || 400),
            body: {
                success: false,
                code: error.code,
                error: error.message,
                details: error.details || null
            }
        };
    }
}

async function validateBookingTimelineResourceCapacity(queryable, payload, businessContext) {
    if (!payload || !payload.lineId) return null;
    const kidsCount = parseInt(payload.kidsCount ?? payload.kids_count, 10);
    if (!Number.isFinite(kidsCount) || kidsCount <= 0) return null;
    const resource = await resolveBookingTimelineResource(queryable, payload, businessContext, { includeInactive: true });
    if (!resource || !['cabinet', 'specialist', 'online'].includes(resource.type)) return null;
    const capacity = parseInt(resource.capacity, 10);
    if (!Number.isFinite(capacity) || capacity <= 0 || kidsCount <= capacity) return null;
    return {
        resource,
        error: `${resource.name} має місткість ${capacity}, а в записі ${kidsCount}`
    };
}

async function resolveBookingTimelineResource(queryable, payload, businessContext, options = {}) {
    if (!payload) return null;
    const type = options.type || payload.resourceType || payload.resource_type || null;
    const queryOptions = { includeInactive: options.includeInactive, ...(type ? { type } : {}) };
    let resource = null;
    if (payload.lineId) {
        resource = await findTimelineResource(queryable, businessContext, payload.lineId, queryOptions);
    }
    if (!resource) {
        const name = payload.lineName || payload.resourceName || payload.resource_name || payload.room || null;
        resource = await findTimelineResourceByName(queryable, businessContext, name, queryOptions);
    }
    return resource;
}

function educationLessonFromPayload(payload = {}) {
    return readLesson(parsePayloadExtraData(payload), payload);
}

function educationDurationError(payload) {
    if (!educationLessonFromPayload(payload)) return null;
    const raw = payload.duration;
    const duration = typeof raw === 'number' || (typeof raw === 'string' && raw.trim()) ? Number(raw) : NaN;
    return Number.isInteger(duration) && duration > 0 && duration <= 1440
        ? null : 'Тривалість заняття: ціле число від 1 до 1440 хвилин';
}

async function educationGroupWriteError(db, payload, businessContext, oldRow = null) {
    const lesson = educationLessonFromPayload(payload);
    if (!lesson) return null;
    const previous = oldRow ? educationLessonFromPayload({ extraData: oldRow.extra_data }) : null;
    try {
        const validated = await assertLessonTeacher(db, businessContext, lesson, previous);
        setEducationLessonExtra(payload, validated);
        if (lesson.groupId == null || lesson.groupId === '') return null;
        const group = await assertLessonGroup(db, businessContext, lesson.groupId, {
            allowArchived: previous?.groupId != null && String(previous.groupId) === String(lesson.groupId)
        });
        if (!previous || String(previous.groupId || '') !== String(lesson.groupId)) {
            setEducationLessonExtra(payload, { ...validated, groupName: group.name });
            payload.groupName = group.name;
        }
        return null;
    } catch (error) {
        if (!(error instanceof EducationGroupError)) throw error;
        return { status: error.status, body: { success: false, error: error.message } };
    }
}

async function educationJournalChangeError(db, payload, oldRow, businessContext) {
    const previous = educationLessonFromPayload({ extraData: oldRow.extra_data });
    if (!previous?.groupId) return null;
    const next = educationLessonFromPayload(payload);
    const groupChanged = String(previous.groupId) !== String(next?.groupId || '');
    const dateChanged = String(oldRow.date) !== String(payload.date);
    if (!groupChanged && !dateChanged) return null;
    const result = await db.query(
        'SELECT 1 FROM education_attendance WHERE booking_id = $1 AND business_context = $2 LIMIT 1',
        [oldRow.id, businessContext]
    );
    return result.rowCount ? {
        status: 409,
        body: { success: false, error: 'Lesson group and date cannot change after the attendance journal starts' }
    } : null;
}

async function validateEducationLessonTeacherConflict(queryable, payload, businessContext, excludeIds = []) {
    const lesson = educationLessonFromPayload(payload);
    const conflict = await findTeacherConflict(queryable, payload, lesson, businessContext || DEFAULT_TIMELINE_CONTEXT, excludeIds);
    if (!conflict) return null;
    return {
        conflict,
        error: `Викладач "${lesson.teacherName || lesson.teacherId}" зайнятий: ${conflict.label || conflict.program_name || conflict.program_code} о ${conflict.time}`
    };
}

function normalizeEducationLessonRepeatEvery(value) {
    return ['daily', 'weekly', 'biweekly'].includes(value) ? value : 'weekly';
}

function educationLessonRepeatDays(value) {
    const normalized = normalizeEducationLessonRepeatEvery(value);
    if (normalized === 'daily') return 1;
    if (normalized === 'biweekly') return 14;
    return 7;
}

function addDaysToIsoDate(date, days) {
    const source = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(source.getTime())) return date;
    source.setUTCDate(source.getUTCDate() + days);
    return source.toISOString().slice(0, 10);
}

function educationSeriesId() {
    return `ELS-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeEducationSeriesId(value) {
    const id = String(value || '').trim();
    return /^[a-zA-Z0-9_.:-]{3,120}$/.test(id) ? id : null;
}

function educationSeriesSql(alias = 'b', placeholder = '$1') {
    const extra = alias ? `${alias}.extra_data` : 'extra_data';
    return `(
        ${extra}->'educationLesson'->>'seriesId' = ${placeholder}
        OR ${extra}->'bookingWorkspace'->'lesson'->>'seriesId' = ${placeholder}
        OR ${extra}->>'education_series_id' = ${placeholder}
    )`;
}

function cloneJson(value) {
    if (!value || typeof value !== 'object') return {};
    return JSON.parse(JSON.stringify(value));
}

function setEducationLessonExtra(payload, lesson) {
    const extraData = cloneJson(parsePayloadExtraData(payload) || {});
    extraData.educationLesson = lesson;
    if (!extraData.bookingWorkspace || typeof extraData.bookingWorkspace !== 'object') {
        extraData.bookingWorkspace = { source: 'booking_workspace_v2' };
    }
    extraData.bookingWorkspace.lesson = lesson;
    payload.extraData = extraData;
}

function buildEducationLessonSeriesCandidates(main, lesson) {
    const seriesSize = Math.max(2, Math.min(parseInt(lesson.seriesSize, 10) || 1, 120));
    const repeatEvery = normalizeEducationLessonRepeatEvery(lesson.repeatEvery);
    const stepDays = educationLessonRepeatDays(repeatEvery);
    const seriesId = educationSeriesId();
    const rootDate = main.date;
    const candidates = [];

    for (let index = 0; index < seriesSize; index += 1) {
        const candidate = {
            ...cloneJson(main),
            id: null,
            date: addDaysToIsoDate(rootDate, stepDays * index),
            linkedTo: null
        };
        const occurrenceLesson = {
            ...cloneJson(lesson),
            seriesId,
            seriesSize,
            seriesIndex: index + 1,
            repeatEvery,
            seriesRootDate: rootDate,
            seriesRootTime: main.time,
            source: 'education_lesson_series'
        };
        setEducationLessonExtra(candidate, occurrenceLesson);
        candidate.programName = occurrenceLesson.title || candidate.programName || candidate.label || 'Заняття';
        candidate.label = occurrenceLesson.lessonType === 'exam' ? 'Контроль' : 'Заняття';
        candidate.groupName = occurrenceLesson.groupName || candidate.groupName || null;
        candidate.category = candidate.category || 'education';
        candidate.hosts = 1;
        candidate.secondAnimator = null;
        candidate.costume = null;
        candidate.pinataMode = 'none';
        candidate.skipNotification = index > 0 ? true : Boolean(candidate.skipNotification);
        candidates.push(candidate);
    }

    return { seriesId, seriesSize, repeatEvery, candidates };
}

function findEducationSeriesLocalConflict(candidates, currentIndex) {
    const current = candidates[currentIndex];
    const currentLesson = educationLessonFromPayload(current) || {};
    for (let index = 0; index < currentIndex; index += 1) {
        const other = candidates[index];
        if (other.date !== current.date || !overlapsBookingTime(current, other)) continue;
        const otherLesson = educationLessonFromPayload(other) || {};
        if (other.lineId && current.lineId && String(other.lineId) === String(current.lineId)) {
            return { type: 'line', conflict: other };
        }
        if (isRealRoom(other.room) && isRealRoom(current.room)
            && isRoomConflictBlockingRoom(other.room) && isRoomConflictBlockingRoom(current.room)
            && String(other.room) === String(current.room)) {
            return { type: 'room', conflict: other };
        }
        const sameTeacher = (currentLesson.teacherId && otherLesson.teacherId && currentLesson.teacherId === otherLesson.teacherId)
            || (currentLesson.teacherName && otherLesson.teacherName && currentLesson.teacherName.toLowerCase() === otherLesson.teacherName.toLowerCase());
        if (sameTeacher) return { type: 'teacher', conflict: other };
    }
    return null;
}

async function bookingCustomerByPhone(client, customer, context) {
    const { normalizePhone, normalizedPhoneSql } = require('../services/phone');
    const phone = normalizePhone(customer.phone);
    if (!phone.valid) return { rows: [] };
    customer.phone = phone.e164;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['booking-phone:' + context + ':' + phone.digits]);
    const matches = await client.query(
        "SELECT id FROM customers WHERE " + normalizedPhoneSql('phone') +
        " = $1 AND COALESCE(business_context, 'event_genix') = $2 AND archived_at IS NULL ORDER BY id LIMIT 2",
        [phone.digits, context]
    );
    if (matches.rows.length > 1) {
        const message = 'Цей номер мають кілька клієнтів. Оберіть потрібного в пошуку.';
        throw Object.assign(new Error(message), { publicMessage: message, statusCode: 409, code: 'CUSTOMER_SELECTION_REQUIRED' });
    }
    return matches;
}

async function resolveBookingCustomerId(client, booking, businessContext) {
    let customerId = booking.customerId ? parseInt(booking.customerId, 10) : null;
    if (sideEffectsAllowedForContext(businessContext) && booking.customer && booking.customer.name && !customerId) {
        const c = booking.customer;
        if (c.phone && c.phone.trim()) {
            const existing = await bookingCustomerByPhone(client, c, businessContext);
            if (existing.rows.length > 0) customerId = existing.rows[0].id;
        }
        if (!customerId) {
            const custResult = await client.query(
                `INSERT INTO customers (business_context, name, phone, instagram, child_name, child_birthday, source)
                 VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
                [businessContext, c.name.trim(), c.phone || null, c.instagram || null, c.childName || null, c.childBirthday || null, normalizeCustomerSource(c.source)]
            );
            customerId = custResult.rows[0].id;
        }
    }
    if (sideEffectsAllowedForContext(businessContext) && customerId) {
        const scopedCustomer = await client.query(
            "SELECT id FROM customers WHERE id = $1 AND COALESCE(business_context, 'event_genix') = $2 LIMIT 1",
            [customerId, businessContext]
        );
        if (!scopedCustomer.rows.length) {
            const err = new Error('Customer does not belong to this business context');
            err.statusCode = 400;
            throw err;
        }
    }
    return customerId;
}

async function findAtomicLineConflict(client, candidate, excludeIds) {
    if (!isLineConflictBlockingLine(candidate.line_id)) return null;
    const result = await client.query(
        `SELECT id, time, duration, label, program_code
         FROM bookings
         WHERE date = $1 AND line_id = $2 AND ${bookingContextSql('', '$3')} AND ${bookingActiveStatusSql()}
           AND id != ALL($4::text[])`,
        [candidate.date, candidate.line_id, candidate.business_context || DEFAULT_TIMELINE_CONTEXT, excludeIds]
    );
    const start = timeToMinutes(candidate.time);
    const end = start + (parseInt(candidate.duration, 10) || 0);
    return result.rows.find(other => {
        const otherStart = timeToMinutes(other.time);
        const otherEnd = otherStart + (parseInt(other.duration, 10) || 0);
        return start < otherEnd && end > otherStart;
    }) || null;
}

async function findAtomicRoomConflict(client, candidate, excludeIds) {
    if (!isRealRoom(candidate.room)) return null;
    if (!isRoomConflictBlockingRoom(candidate.room)) return null;
    return checkRoomConflict(
        client,
        candidate.date,
        candidate.room,
        candidate.time,
        candidate.duration || 0,
        bookingRoomConflictPolicyOptions(candidate, { excludeIds }),
        candidate.business_context || DEFAULT_TIMELINE_CONTEXT
    );
}

// The scope is explicit. Only records stamped together at creation can move or cancel together.
async function changeEntireParty(client, req, res, anchor, scope, context, move = null) {
    const { owners, rows } = await party.loadParty(client, anchor, scope, context);
    const actor = req.user;
    const cancelled = !move;
    if (rows.some(row => hasTrustedQaBookingMarker(row) || !canViewBooking(actor, row)
        || (move && !canEditBooking(actor, row)))) party.fail('Немає доступу до всіх програм свята.');
    for (const row of owners) {
        const readiness = await getBookingCancellationReadiness({
            db: client, bookingId: row.id, businessContext: context, forUpdate: true
        });
        if (!readiness.allowed || readiness.operation !== 'standalone_cancel' || readAdmissionTicketSnapshot(row)
            || row.certificate_id || Number(row.paid_amount) > 0 || row.payment_status === 'paid'
            || row.extra_data?.bookingPackage?.menuPositions?.length) {
            party.fail('Для броні з банкетом, квитками або оплатою скористайтеся окремою формою.');
        }
    }
    const deposits = await client.query(
        "SELECT 1 FROM banquet_deposits WHERE business_context=$1 AND primary_booking_id=ANY($2::text[]) AND status<>'cancelled' LIMIT 1 FOR UPDATE",
        [context, owners.map(row => row.id)]);
    if (deposits.rowCount) party.fail('Спочатку перевірте завдаток за свято.');
    let candidates;
    if (move) {
        if (!validateTime(move.time) || !validateDate(move.date)) party.fail('Перевірте час і дату перенесення.');
        candidates = party.translatedRows(rows, anchor, move.date, move.time);
        for (const row of candidates) {
            if (validateAtomicLinkedCandidate(row) || !validateBookingWorkingHoursForWrite(row, { businessContext: context }).valid
                || bookingPastValidationError(row)) party.fail('Одна з програм потрапляє в минуле або поза робочі години.');
        }
        await party.checkMove(client, rows, candidates, context, findAtomicRoomConflict);
    }
    const saved = [];
    for (const [index, old] of rows.entries()) {
        const candidate = candidates?.[index];
        const patch = cancelled ? { status: 'cancelled' }
            : { date: candidate.date, time: candidate.time, extra_data: JSON.stringify(candidate.extra_data) };
        const row = await updateAtomicLinkedBookingFields(client, old.id, patch, context);
        if (!row) party.fail('Склад свята змінився. Оновіть бронювання.');
        saved.push(row);
        if (old.linked_to) continue;
        if (cancelled && old.extra_data?.promotion) {
            await require('../services/promotions').cancelBookingPromo(client, { row: old, businessContext: context });
        }
        await syncBookingPreparationTasks(client, row, { businessContext: context, actor, previous: old });
        await syncBookingFinanceInTransaction(client, row, {
            previousBooking: old, createdBy: actor.username, businessContext: context, optional: false
        });
        await syncBookingLeadStagesAfterChange(client, row.id, context, actor, cancelled ? 'booking_cancel' : 'booking_update');
        await insertScopedHistory(client, cancelled ? 'delete' : 'edit', actor.username, {
            ...mapBookingRowWithVersion(cancelled ? old : row), partyScope: 'all', previousDate: old.date, previousTime: old.time
        }, context);
    }
    const primary = owners.find(bookingNotifications.visible);
    const current = primary && saved.find(row => row.id === primary.id);
    let changes = '';
    if (primary) {
        if (cancelled) await bookingNotifications.queueCancellation(client, primary, actor);
        else changes = await bookingNotifications.queueChange(client, primary, current, actor, ['Усе свято · програм ' + owners.length]);
    }
    if (move) await settleVisits(client, { bookingIds: saved.map(row => row.id), rows: saved, user: actor, businessContext: context });
    await client.query('COMMIT');
    if (primary) bookingNotifications.notifyBanquet(cancelled ? primary : current, actor, cancelled ? 'delete' : 'edit', changes);
    for (const [index, row] of saved.entries()) {
        broadcastBookingEvent(cancelled ? 'booking:deleted' : 'booking:updated', mapBookingRowWithVersion(row), actor.id?.toString(), {
            businessContext: context, previousBooking: mapBookingRowWithVersion(rows[index])
        });
    }
    return res.json({ success: true, affectedBookingIds: saved.map(row => row.id),
        booking: mapBookingRowWithVersion(saved.find(row => row.id === anchor.id)), programCount: owners.length });
}

async function updateAtomicLinkedBookingFields(client, id, patch, businessContext) {
    const entries = Object.entries(patch);
    if (!entries.length) {
        return getScopedBookingById(client, id, businessContext);
    }

    const assignments = [];
    const params = [];
    for (const [field, value] of entries) {
        params.push(value);
        assignments.push(`${field} = $${params.length}`);
    }
    assignments.push('updated_at = NOW()');
    params.push(id);
    params.push(businessContext || DEFAULT_TIMELINE_CONTEXT);

    const result = await client.query(
        `UPDATE bookings SET ${assignments.join(', ')}
         WHERE id = $${params.length - 1} AND ${bookingContextSql('', `$${params.length}`)}
         RETURNING *`,
        params
    );
    return result.rows[0] || null;
}

// GET /api/bookings/banquet-menu-rules — authenticated canonical menu/deposit rule contract.
router.get('/extra-host-rate', async (req, res) => {
    const context = timelineContextFromRequest(req);
    if (!requireTimelineContext(req, res, context) || !requireTimelineAction(req, res, context, 'view')) return;
    try {
        res.json({ hourlyRate: await extraHostService.hourlyRate(pool) });
    } catch (error) {
        res.status(error.statusCode || 500).json({ error: error.publicMessage || 'Не вдалося отримати тариф ведучого.' });
    }
});

router.get('/banquet-menu-rules', async (req, res) => {
    try {
        const businessContext = timelineContextFromRequest(req);
        if (!requireTimelineContext(req, res, businessContext)) return;
        if (!requireTimelineAction(req, res, businessContext, 'view')) return;
        const contract = await loadBanquetPreorderRuleContract(pool);
        res.json({
            success: true,
            businessContext,
            rules: sanitizeBanquetPreorderRuleContract(contract)
        });
    } catch (err) {
        log.error('GET /bookings/banquet-menu-rules error', err);
        res.status(500).json({
            success: false,
            error: 'Failed to load banquet menu rules',
            code: 'BANQUET_MENU_RULES_LOAD_FAILED'
        });
    }
});
// POST /api/bookings/ticket-quote — canonical server-side ticket preview.
// Business context is resolved from the authenticated request query/header and
// never from the pricing payload.
router.post('/ticket-quote', requireAction('edit_booking'), async (req, res) => {
    try {
        const businessContext = ticketBusinessContextFromAuthenticatedRequest(req);
        if (req.user?.businessMembershipAccess?.membershipEnabled
            && req.user.activeBusinessMembership?.businessContext !== businessContext) {
            return res.status(403).json({
                success: false,
                error: 'Ticket quote context does not match the authenticated business',
                code: 'business_context_unavailable'
            });
        }
        if (!requireBusinessContext(req, res, businessContext)) return;
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        if (rejectBookingWriteAliasConflict(res, body)) return;
        if (rejectClientTicketSnapshotPayload(res, body)) return;
        const bookingId = String(body.bookingId || body.booking_id || '').trim();
        const banquetGroupId = String(body.banquetGroupId || body.banquet_group_id || '').trim();
        const sourceBookingId = String(body.sourceBookingId || body.source_booking_id || '').trim();
        if (bookingId && banquetGroupId) {
            return res.status(422).json({
                success: false,
                code: 'TICKET_QUOTE_CONTEXT_CONFLICT',
                error: 'Use either bookingId or banquetGroupId/sourceBookingId for ticket pricing'
            });
        }
        let existingBooking = null;
        let verifiedExistingBanquetGroup = false;

        if (bookingId) {
            const result = await pool.query(
                `SELECT id, business_context, date, room_resource_id, banquet_guests,
                        banquet_adults, kids_count, extra_data, status, created_by, created_at,
                        hosts, second_animator
                 FROM bookings
                 WHERE id = $1
                   AND business_context = $2
                 LIMIT 1`,
                [bookingId, businessContext]
            );
            existingBooking = result.rows[0] || null;
            if (!existingBooking) {
                return res.status(404).json({
                    success: false,
                    error: 'Бронювання не знайдено',
                    code: 'TICKET_BOOKING_NOT_FOUND'
                });
            }
            if (!canEditBooking(req.user, existingBooking)) {
                return res.status(403).json(bookingAccessDeniedPayload('edit'));
            }
        } else if (banquetGroupId) {
            if (!validateId(banquetGroupId) || !validateId(sourceBookingId)) {
                return res.status(400).json({
                    success: false,
                    code: 'TICKET_QUOTE_GROUP_CONTEXT_INVALID',
                    error: 'Valid banquetGroupId and sourceBookingId are required'
                });
            }
            const groupContextResult = await pool.query(
                `SELECT source_booking.*
                 FROM banquet_groups banquet_group
                 JOIN banquet_group_bookings membership
                   ON membership.group_id = banquet_group.id
                  AND membership.business_context = banquet_group.business_context
                 JOIN bookings source_booking
                   ON source_booking.id = membership.booking_id
                  AND source_booking.business_context = membership.business_context
                 WHERE banquet_group.id = $1
                   AND banquet_group.business_context = $2
                   AND membership.booking_id = $3
                   AND LOWER(COALESCE(NULLIF(BTRIM(banquet_group.status), ''), 'active')) = 'active'
                   AND ${bookingActiveStatusSql('source_booking')}
                 LIMIT 1`,
                [banquetGroupId, businessContext, sourceBookingId]
            );
            const sourceBooking = groupContextResult.rows[0] || null;
            if (!sourceBooking) {
                return res.status(404).json({
                    success: false,
                    code: 'TICKET_QUOTE_GROUP_CONTEXT_NOT_FOUND',
                    error: 'Active banquet group membership was not found'
                });
            }
            if (!canEditBooking(req.user, sourceBooking)) {
                return res.status(403).json(bookingAccessDeniedPayload('edit'));
            }
            verifiedExistingBanquetGroup = true;
        }

        const quoteInput = { ...body };
        let newBanquetFlow = false;
        if (!existingBooking) {
            if (verifiedExistingBanquetGroup) {
                newBanquetFlow = true;
            } else {
                const banquetContract = validateBookingBanquetCreationContract(res, body.banquetContext);
                if (banquetContract.rejected) return;
                newBanquetFlow = banquetContract.context?.mode === 'new';
            }
        }
        delete quoteInput.bookingId;
        delete quoteInput.booking_id;
        delete quoteInput.businessContext;
        delete quoteInput.business_context;
        delete quoteInput.banquetContext;
        delete quoteInput.banquet_context;
        delete quoteInput.banquetGroupId;
        delete quoteInput.banquet_group_id;
        delete quoteInput.sourceBookingId;
        delete quoteInput.source_booking_id;

        const quote = await resolveAdmissionTicketQuote({
            queryable: pool,
            businessContext,
            input: quoteInput,
            existingBooking,
            newBanquetFlow
        });
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.set('Pragma', 'no-cache');
        res.json({ success: true, quote });
    } catch (error) {
        sendAdmissionTicketQuoteError(res, error);
    }
});

// v33.3: GET /api/bookings/occupancy — Line occupancy stats
router.get('/occupancy', async (req, res) => {
    try {
        const from = req.query.from || new Date().toISOString().slice(0, 10);
        const to = req.query.to || from;
        const businessContext = timelineContextFromRequest(req);
        if (!requireTimelineContext(req, res, businessContext)) return;
        const workdayHours = 10;
        const params = [from, to, businessContext];
        const visibility = buildTimelineBookingVisibilityScope(req.user, params, 'b', businessContext);

        const result = await pool.query(`
            SELECT b.line_id, COUNT(*)::int AS bookings_count,
                   COALESCE(SUM(b.duration), 0)::int AS total_minutes
            FROM bookings b
            WHERE b.date::date >= $1::date AND b.date::date <= $2::date
              AND ${bookingContextSql('b', '$3')}
              AND ${bookingActiveStatusSql('b')} AND b.linked_to IS NULL
              ${visibility}
            GROUP BY b.line_id
        `, params);

        const days = Math.max(1, Math.round((new Date(to) - new Date(from)) / 86400000) + 1);
        const maxMinutes = workdayHours * 60 * days;

        const lines = result.rows.map(r => ({
            lineId: r.line_id,
            bookingsCount: r.bookings_count,
            totalMinutes: r.total_minutes,
            occupancyPercent: Math.min(100, Math.round((r.total_minutes / maxMinutes) * 100))
        }));

        res.json({ from, to, days, lines });
    } catch (err) {
        log.error('GET /bookings/occupancy error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/education-series/:seriesId', async (req, res) => {
    try {
        const seriesId = normalizeEducationSeriesId(req.params.seriesId);
        if (!seriesId) return res.status(400).json({ success: false, error: 'Invalid education series id' });
        const businessContext = timelineContextFromRequest(req);
        if (!requireTimelineContext(req, res, businessContext)) return;
        const params = [seriesId, businessContext];
        const visibility = buildTimelineBookingVisibilityScope(req.user, params, 'b', businessContext);
        const result = await pool.query(
            `SELECT b.*,
                    to_char(date_trunc('milliseconds', b.updated_at), 'YYYY-MM-DD HH24:MI:SS.MS') AS updated_at_version_token
               FROM bookings b
              WHERE ${educationSeriesSql('b', '$1')}
                AND ${bookingContextSql('b', '$2')}
                ${req.query.includeCancelled === 'true' ? '' : `AND ${bookingActiveStatusSql('b')}`}
                ${visibility}
              ORDER BY b.date, b.time, b.id`,
            params
        );
        const bookings = result.rows.map(mapBookingRowWithVersion);
        res.json({ success: true, seriesId, businessContext, count: bookings.length, bookings });
    } catch (err) {
        log.error('GET /bookings/education-series/:seriesId error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.post('/education-series/:seriesId/cancel', requireAction('delete_booking'), async (req, res) => {
    const client = await pool.connect();
    try {
        const seriesId = normalizeEducationSeriesId(req.params.seriesId);
        if (!seriesId) return res.status(400).json({ success: false, error: 'Invalid education series id' });
        const businessContext = timelineContextFromRequest(req);
        if (!requireTimelineContext(req, res, businessContext)) return;
        if (!requireTimelineAction(req, res, businessContext, 'delete')) return;
        const scope = ['all', 'future'].includes(req.body?.scope) ? req.body.scope : 'future';
        const referenceBookingId = req.body?.referenceBookingId ? String(req.body.referenceBookingId).trim() : null;
        let fromDate = validateDate(req.body?.fromDate) ? req.body.fromDate : new Date().toISOString().slice(0, 10);

        await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
        if (referenceBookingId) {
            const ref = await getScopedBookingById(client, referenceBookingId, businessContext);
            if (ref && !canEditBooking(req.user, ref)) {
                await client.query('ROLLBACK');
                return sendBookingDenied(req, res, ref);
            }
            if (ref?.date) fromDate = ref.date;
        }
        const params = [seriesId, businessContext];
        const dateFilter = scope === 'future'
            ? `AND b.date::date >= $${params.push(fromDate)}::date`
            : '';
        const candidates = await client.query(
            `SELECT b.*,
                    to_char(date_trunc('milliseconds', b.updated_at), 'YYYY-MM-DD HH24:MI:SS.MS') AS updated_at_version_token
               FROM bookings b
              WHERE ${educationSeriesSql('b', '$1')}
                AND ${bookingContextSql('b', '$2')}
                AND ${bookingActiveStatusSql('b')}
                ${dateFilter}
              ORDER BY b.id`,
            params
        );
        const candidateIds = candidates.rows.map(row => row.id);
        await assertNoActiveBanquetBookingsInCancellationSet(client, {
            bookingIds: candidateIds,
            businessContext,
            operation: 'education_series_cancel'
        });
        await lockBookingCancellationSet(client, candidateIds);
        await assertNoActiveBanquetBookingsInCancellationSet(client, {
            bookingIds: candidateIds,
            businessContext,
            operation: 'education_series_cancel'
        });
        const result = candidateIds.length
            ? await client.query(
                `UPDATE bookings b
                    SET status = 'cancelled', updated_at = NOW()
                  WHERE b.id = ANY($1::text[])
                    AND ${bookingContextSql('b', '$2')}
                    AND ${bookingActiveStatusSql('b')}
                  RETURNING b.*`,
                [candidateIds, businessContext]
            )
            : { rows: [] };
        const cancelled = result.rows.map(mapBookingRowWithVersion);
        await insertScopedHistory(client, 'education_series_cancel', req.user?.username, {
                seriesId,
                businessContext,
                scope,
                fromDate,
                count: cancelled.length
            },
            businessContext
        );
        await client.query('COMMIT');

        cancelled.forEach(booking => {
            broadcastBookingEvent('booking:deleted', booking, req.user?.id?.toString(), { businessContext });
        });
        res.json({ success: true, seriesId, scope, fromDate, cancelledCount: cancelled.length, bookings: cancelled });
    } catch (err) {
        await client.query('ROLLBACK').catch(rbErr => log.error('Rollback failed (education-series cancel)', rbErr));
        if (isBookingSubstitutionGuard(err)) return bookingSubstitutionConflict(res);
        if (err instanceof BookingCancellationGuardError) {
            return res.status(err.status).json({
                success: false,
                code: err.code,
                error: err.publicMessage,
                details: err.details
            });
        }
        if (isBookingCancellationConcurrencyError(err)) {
            return res.status(409).json({
                success: false,
                code: 'BOOKING_CANCELLATION_CONCURRENT_UPDATE',
                error: 'Скасування зупинено через одночасну зміну даних. Оновіть сторінку та повторіть дію.'
            });
        }
        log.error('POST /bookings/education-series/:seriesId/cancel error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    } finally {
        client.release();
    }
});

function jsonObject(value) {
    if (!value) return {};
    if (typeof value === 'string') {
        try {
            const parsed = JSON.parse(value);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        } catch {
            return {};
        }
    }
    return typeof value === 'object' && !Array.isArray(value) ? value : {};
}

async function attachRoomTimelineResourceResolution(queryable, bookings = [], businessContext = DEFAULT_TIMELINE_CONTEXT) {
    const resources = await listTimelineResources(queryable, {
        context: businessContext,
        type: 'room',
        includeInactive: true
    });
    return (Array.isArray(bookings) ? bookings : []).map(booking => ({
        ...booking,
        roomTimelineResolution: resolveRoomTimelineResourceIdentity(resources, booking, {
            quarantineResourceId: 'room-quarantine',
            quarantineName: 'Невідома / неактивна кімната',
            takeawayName: 'На виніс'
        })
    }));
}

async function attachAtomicBanquetConflictMetadata(client, candidates, businessContext) {
    const byId = new Map((candidates || []).filter(candidate => candidate?.id).map(candidate => [String(candidate.id), candidate]));
    if (!byId.size) return candidates;
    const result = await client.query(
        `SELECT booking_id, group_id, role
           FROM banquet_group_bookings
          WHERE booking_id = ANY($1::text[])
            AND COALESCE(business_context, 'event_genix') = $2`,
        [Array.from(byId.keys()), businessContext || DEFAULT_TIMELINE_CONTEXT]
    );
    for (const row of result.rows || []) {
        const candidate = byId.get(String(row.booking_id));
        if (!candidate) continue;
        candidate.banquet_group_id = candidate.banquet_group_id || row.group_id;
        candidate.banquet_group_role = candidate.banquet_group_role || row.role;
    }
    return candidates;
}

function banquetSummaryDepositProjection(row = null, context = {}) {
    if (!row) {
        return {
            state: 'missing',
            status: 'missing',
            deposit: null,
            businessContext: context.businessContext || DEFAULT_TIMELINE_CONTEXT,
            bookingId: context.bookingId || null,
            banquetGroupId: context.groupId || null,
            display: {
                amount: null,
                paymentMethod: null,
                isVerified: false,
                needsBookingLink: false
            }
        };
    }
    const sourcePayload = jsonObject(row.source_payload);
    const meta = jsonObject(row.meta);
    const moneyState = depositMoneyState({ status: row.status || 'manager_reported', accountingStatus: row.accounting_status });
    return {
        state: moneyState,
        status: row.status || 'manager_reported',
        deposit: {
            id: row.id || null,
            businessContext: row.business_context || context.businessContext || DEFAULT_TIMELINE_CONTEXT,
            banquetGroupId: row.banquet_group_id || null,
            primaryBookingId: row.primary_booking_id || null,
            leadId: row.lead_id || null,
            customerId: row.customer_id || null,
            accountantTaskId: row.accountant_task_id || null,
            clientNameSnapshot: row.client_name_snapshot || null,
            eventDate: toPostgresDateOnly(row.event_date),
            banquetNumberSnapshot: row.banquet_number_snapshot || null,
            amount: row.amount ?? null,
            expectedAmount: row.expected_amount ?? null,
            paidAmount: row.paid_amount ?? null,
            paymentMethod: row.payment_method || null,
            status: row.status || 'manager_reported',
            managerStatus: row.manager_status || null,
            accountingStatus: row.accounting_status || null,
            dueDate: toPostgresDateOnly(row.due_date),
            sourceKind: row.source_kind || null,
            sourcePayload,
            verifiedAt: row.verified_at instanceof Date ? row.verified_at.toISOString() : row.verified_at || null,
            verifiedBy: row.verified_by || null,
            correctedAt: row.corrected_at || null,
            correctedBy: row.corrected_by || null,
            meta
        },
        businessContext: row.business_context || context.businessContext || DEFAULT_TIMELINE_CONTEXT,
        bookingId: row.primary_booking_id || context.bookingId || null,
        banquetGroupId: row.banquet_group_id || context.groupId || null,
        display: {
            amount: row.paid_amount ?? row.expected_amount ?? row.amount ?? null,
            paymentMethod: row.payment_method || null,
            isVerified: moneyState === 'verified',
            needsBookingLink: row.status === 'needs_booking_link'
        }
    };
}

async function loadBanquetSummaryDepositProjection({ businessContext, groupId = null, bookingId = null } = {}) {
    const context = {
        businessContext: businessContext || DEFAULT_TIMELINE_CONTEXT,
        groupId: groupId || null,
        bookingId: bookingId || null
    };
    if (!groupId && !bookingId) return banquetSummaryDepositProjection(null, context);
    if (groupId && bookingId) {
        const result = await pool.query(
            `SELECT *
               FROM banquet_deposits
              WHERE business_context = $1
                AND (banquet_group_id = $2 OR primary_booking_id = $3)
              ORDER BY
                CASE WHEN banquet_group_id = $2 THEN 0 ELSE 1 END,
                CASE status
                    WHEN 'accountant_verified' THEN 0
                    WHEN 'corrected' THEN 1
                    WHEN 'manager_reported' THEN 2
                    WHEN 'needs_booking_link' THEN 3
                    ELSE 9
                END,
                updated_at DESC NULLS LAST,
                id DESC
              LIMIT 1`,
            [context.businessContext, groupId, bookingId]
        );
        return banquetSummaryDepositProjection(result.rows[0] || null, context);
    }
    const identityColumn = groupId ? 'banquet_group_id' : 'primary_booking_id';
    const identityValue = groupId || bookingId;
    const result = await pool.query(
        `SELECT *
           FROM banquet_deposits
          WHERE business_context = $1
            AND ${identityColumn} = $2
          ORDER BY
            CASE status
                WHEN 'accountant_verified' THEN 0
                WHEN 'corrected' THEN 1
                WHEN 'manager_reported' THEN 2
                WHEN 'needs_booking_link' THEN 3
                ELSE 9
            END,
            updated_at DESC NULLS LAST,
            id DESC
          LIMIT 1`,
        [context.businessContext, identityValue]
    );
    return banquetSummaryDepositProjection(result.rows[0] || null, context);
}

async function resolveBanquetSummaryForRequest(req, res) {
    const { id } = req.params;
    if (!validateId(id)) {
        res.status(400).json({ success: false, error: 'Invalid booking ID' });
        return null;
    }
    const businessContext = timelineContextFromRequest(req);
    if (!requireTimelineContext(req, res, businessContext)) return null;
    const mode = normalizeBanquetSummaryMode(req.query?.mode);

    const mainResult = await pool.query(
        `SELECT b.*
           FROM bookings b
          WHERE b.id = $1
            AND ${bookingContextSql('b', '$2')}
          LIMIT 1`,
        [id, businessContext]
    );
    const mainBooking = mainResult.rows[0] || null;
    if (!mainBooking) {
        res.status(404).json({ success: false, error: 'Booking not found' });
        return null;
    }
    if (!canViewTimelineBooking(req.user, mainBooking)) {
        sendBookingDenied(req, res, mainBooking);
        return null;
    }

    let resolvedGroup = null;
    const groupId = String(req.query?.groupId || req.query?.group_id || '').trim();
    const snapshot = groupId
        ? await (async () => {
            if (!validateId(groupId)) return { invalid: true };
            return loadBanquetGroupById({ groupId, businessContext });
        })()
        : await loadBanquetGroupByBookingId({ bookingId: id, businessContext });
    if (snapshot?.invalid) {
        res.status(400).json({ success: false, error: 'Invalid banquet group ID' });
        return null;
    }
    if (groupId && !snapshot?.groupId) {
        res.status(404).json({ success: false, error: 'Banquet group not found' });
        return null;
    }

    if (snapshot?.members?.length && snapshot.source !== 'single_booking') {
        const visibleMembers = (snapshot.members || []).filter(member => canViewTimelineBooking(req.user, member.booking));
        const requestBookingInGroup = visibleMembers.some(member => String(member.bookingId) === String(id))
            || visibleMembers.some(member => (member.technicalChildren || []).some(child => String(child.id) === String(id)));
        if (!requestBookingInGroup) {
            sendBookingDenied(req, res, mainBooking);
            return null;
        }
        if (visibleMembers.length) {
            const visibleBookingIds = new Set(visibleMembers.map(member => String(member.bookingId)));
            resolvedGroup = {
                ...snapshot,
                memberships: (snapshot.memberships || []).filter(item => visibleBookingIds.has(String(item.bookingId))),
                members: visibleMembers,
                bookings: {
                    ...snapshot.bookings,
                    primary: (visibleMembers.find(member => member.isPrimary) || null)?.booking || snapshot.bookings?.primary || mainBooking,
                    kitchen: visibleMembers
                        .filter(member => member.role === 'kitchen' || member.isKitchenCandidate)
                        .map(member => member.booking),
                    activities: visibleMembers
                        .filter(member => member.role === 'activity')
                        .map(member => member.booking),
                    services: visibleMembers
                        .filter(member => member.role === 'service')
                        .map(member => member.booking),
                    manual: visibleMembers
                        .filter(member => member.role === 'manual')
                        .map(member => member.booking)
                }
            };
        }
    }

    const summaryPrimaryBooking = resolvedGroup?.bookings?.primary || mainBooking;

    let customer = null;
    const customerId = summaryPrimaryBooking.customer_id || summaryPrimaryBooking.customerId || null;
    if (customerId) {
        const customerResult = await pool.query(
            `SELECT id, business_context, name, phone, instagram, child_name, child_birthday, source, notes,
                    created_at, updated_at
               FROM customers
              WHERE id = $1
                AND COALESCE(business_context, '${DEFAULT_TIMELINE_CONTEXT}') = $2
              LIMIT 1`,
            [customerId, businessContext]
        );
        customer = customerResult.rows[0] || null;
        if (customer) {
            customer.children = buildCustomerChildrenProjection(
                customer,
                await listCustomerChildren(customer.id, businessContext, { db: pool })
            );
        }
    }

    let linkedBookings = [];
    if (!resolvedGroup && !groupId) {
        const linksResult = await pool.query(
            `SELECT id, booking_a_id, booking_b_id, relation_type, label, created_at, created_by
               FROM booking_banquet_links
              WHERE business_context = $1
                AND relation_type = $2
                AND ($3 = booking_a_id OR $3 = booking_b_id)
              ORDER BY created_at ASC, id ASC`,
            [businessContext, BANQUET_LINK_RELATION_TYPE, id]
        );
        const linkedIds = linksResult.rows
            .map(link => String(link.booking_a_id) === String(id) ? link.booking_b_id : link.booking_a_id)
            .filter(Boolean);
        const linkByTarget = new Map(linksResult.rows.map(link => {
            const targetId = String(link.booking_a_id) === String(id) ? link.booking_b_id : link.booking_a_id;
            return [String(targetId), link];
        }));
        if (linkedIds.length) {
            const linkedResult = await pool.query(
                `SELECT b.*
                   FROM bookings b
                  WHERE b.id = ANY($1::text[])
                    AND ${bookingContextSql('b', '$2')}
                    AND ${bookingActiveStatusSql('b')}
                  ORDER BY b.date ASC, b.time ASC, b.id ASC`,
                [linkedIds, businessContext]
            );
            linkedBookings = linkedResult.rows
                .filter(row => canViewTimelineBooking(req.user, row))
                .map(row => ({
                    ...row,
                    _banquetLink: linkByTarget.get(String(row.id)) || null
                }));
        }
    }

    const banquetTermsDefaults = await loadBanquetTermsDefaults(pool);
    const summaryGroupId = resolvedGroup?.groupId || resolvedGroup?.group?.id || null;
    const canonicalDepositProjection = await loadBanquetSummaryDepositProjection({
        businessContext,
        groupId: summaryGroupId,
        bookingId: summaryPrimaryBooking.id || id
    });
    return buildBanquetSummary({
        mainBooking: summaryPrimaryBooking,
        customer,
        linkedBookings,
        businessContext,
        generatedBy: req.user,
        resolvedGroup,
        banquetTermsDefaults,
        mode,
        canonicalDepositProjection
    });
}

router.get('/:id/banquet-summary', async (req, res) => {
    try {
        const summary = await resolveBanquetSummaryForRequest(req, res);
        if (!summary || res.headersSent) return;
        res.json(summaryForRevenueAccess(summary, req.user));
    } catch (err) {
        log.error('GET /bookings/:id/banquet-summary error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.get('/:id/banquet-summary.pdf', requireAction('view_revenue'), requireAction('export_data'), requireAction('bookings.contacts.view'), async (req, res) => {
    try {
        const summary = await resolveBanquetSummaryForRequest(req, res);
        if (!summary || res.headersSent) return;

        const mode = normalizeBanquetSummaryMode(req.query?.mode);
        const filename = banquetSummaryPdfFilename(summary, mode);
        const buffer = await buildBanquetSummaryPdfBuffer(summary, { mode });

        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="${filename}"`,
            'Cache-Control': 'no-store',
            'X-Banquet-Summary-Mode': mode
        });
        res.send(buffer);
    } catch (err) {
        if (err.code === 'banquet_summary_pdf_validation_failed') {
            log.warn('GET /bookings/:id/banquet-summary.pdf blocked by validation', {
                mode: err.mode,
                details: err.details
            });
        } else {
            log.error('GET /bookings/:id/banquet-summary.pdf error', err);
        }
        const status = Number(err.statusCode) || 500;
        res.status(status).json({
            success: false,
            error: err.code === 'pdf_font_missing'
                ? 'PDF font with Cyrillic support is not available'
                : (err.code === 'banquet_summary_pdf_validation_failed'
                    ? (err.publicMessage || err.message || 'Неможливо сформувати PDF')
                    : 'Internal server error'),
            code: err.code || undefined,
            mode: err.mode || undefined,
            details: Array.isArray(err.details) ? err.details : undefined
        });
    }
});

router.get('/:id/cancellation-readiness', requireAction('delete_booking'), async (req, res) => {
    try {
        const { id } = req.params;
        if (!validateId(id)) {
            return res.status(400).json({ success: false, error: 'Invalid booking ID' });
        }
        const businessContext = timelineContextFromRequest(req);
        if (!requireTimelineContext(req, res, businessContext)) return;
        if (!requireTimelineAction(req, res, businessContext, 'delete')) return;
        const booking = await getScopedBookingById(pool, id, businessContext);
        if (!booking) return res.status(404).json({ success: false, error: 'Booking not found' });
        if (!canViewBooking(req.user, booking)) return sendBookingDenied(req, res, booking);
        const readiness = await getBookingCancellationReadiness({
            bookingId: id,
            businessContext
        });
        return res.json(readiness);
    } catch (err) {
        log.error('GET /bookings/:id/cancellation-readiness error', err);
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.get('/detail/:id', async (req, res) => {
    try {
        const { id } = req.params;
        if (!validateId(id)) return res.status(400).json({ success: false, error: 'Invalid booking ID' });
        const businessContext = timelineContextFromRequest(req);
        if (!requireTimelineContext(req, res, businessContext)) return;
        const instructorAssignment = usesParkInstructorAssignmentScope(req.user, businessContext);
        if (instructorAssignment && !requireTimelineView(req, res, businessContext)) return;
        const params = [id, businessContext];
        const assignment = instructorAssignment ? buildParkInstructorAssignmentScope(req.user, params, 'b') : '';

        const result = await pool.query(
            `SELECT b.*,
                    to_char(date_trunc('milliseconds', b.updated_at), 'YYYY-MM-DD HH24:MI:SS.MS') AS updated_at_version_token
               FROM bookings b
              WHERE b.id = $1
                AND ${bookingContextSql('b', '$2')}
                AND ${bookingActiveStatusSql('b')}
                ${assignment}
              LIMIT 1`,
            params
        );
        const row = result.rows[0] || null;
        if (!row) return res.status(404).json({ success: false, error: 'Booking not found' });
        if (!instructorAssignment && !canViewTimelineBooking(req.user, row)) return sendBookingDenied(req, res, row);

        const [booking] = await attachBanquetLinksToBookings([mapBookingRowWithVersion(row)], businessContext);
        res.json({ success: true, booking });
    } catch (err) {
        log.error('GET /bookings/detail/:id error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// Count the already scoped, active bookings before the room view narrows the list.
// A second host is a technical copy. Afisha comes from a separate data source.
function timelineDayBookingTotals(bookings) {
    const seen = new Set();
    let preliminary = 0;
    for (const booking of bookings) {
        const id = String(booking.linkedTo || booking.id);
        if (seen.has(id)) continue;
        seen.add(id);
        if (booking.status === 'preliminary') preliminary++;
    }
    return { total: seen.size, preliminary };
}

// Get bookings for a date
router.get('/:date', async (req, res) => {
    try {
        const { date } = req.params;
        if (!validateDate(date)) return res.status(400).json({ error: 'Invalid date format' });
        const businessContext = timelineContextFromRequest(req);
        if (!requireTimelineView(req, res, businessContext)) return;
        const timelineView = normalizeTimelineView(req.query.timelineView);
        const params = [date, businessContext];
        const visibility = buildTimelineBookingVisibilityScope(req.user, params, 'b', businessContext);
        // v19.13: Explicit column list instead of SELECT *
        const result = await pool.query(
            `SELECT id, business_context, date, time, line_id, program_id, program_code, label, program_name,
                    category, duration, price, hosts, second_animator, pinata_filler,
                    pinata_mode, pinata_number, pinata_filler_number,
                    client_pinata_service_price, client_pinata_service_note, costume,
                    room, room_resource_id, notes, created_by, created_at, linked_to, status, kids_count,
                    updated_at,
                    to_char(date_trunc('milliseconds', b.updated_at), 'YYYY-MM-DD HH24:MI:SS.MS') AS updated_at_version_token,
                    group_name, extra_data, skip_notification, customer_id, payment_method, certificate_id,
                    confirmed_at, confirmed_by, confirmation_note, confirmation_source,
                    banquet_guests, banquet_adults, banquet_tables, banquet_menu,
                    (
                        SELECT p.timeline_code
                        FROM products p
                        WHERE p.id = b.program_id
                          AND COALESCE(p.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = COALESCE(b.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
                        LIMIT 1
                    ) AS timeline_code
             FROM bookings b
             WHERE b.date = $1 AND ${bookingContextSql('b', '$2')} AND ${bookingActiveStatusSql('b')}
               ${visibility}
             ORDER BY time`,
            params
        );
        const sourceBookings = result.rows.map(row => ({
            ...mapBookingRowWithVersion(row),
            timelineCode: row.timeline_code || null
        }));
        const resolvedBookings = timelineView === 'rooms'
            ? await attachRoomTimelineResourceResolution(pool, sourceBookings, businessContext)
            : sourceBookings;
        const mapped = projectBookingsForTimelineView(resolvedBookings, timelineView);
        if (businessContext === DEFAULT_BUSINESS_CONTEXT) {
            const totals = timelineDayBookingTotals(sourceBookings);
            res.set('X-Timeline-Day-Bookings', String(totals.total));
            res.set('X-Timeline-Day-Preliminary', String(totals.preliminary));
        }
        res.set('X-Timeline-View', timelineView);
        res.json(await attachBanquetLinksToBookings(mapped, businessContext));
    } catch (err) {
        log.error('Error fetching bookings', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.post('/:id/banquet-links', requireAction('edit_booking'), async (req, res) => {
    const { id } = req.params;
    const targetId = req.body?.targetId || req.body?.target_id || req.body?.toBookingId;
    const businessContext = timelineContextFromRequest(req);
    if (!requireTimelineContext(req, res, businessContext)) return;
    if (!requireTimelineAction(req, res, businessContext, 'edit')) return;
    if (!validateId(id) || !validateId(targetId)) {
        return res.status(400).json({ success: false, error: 'Invalid booking ID' });
    }
    const pair = normalizeBanquetLinkPair(id, targetId);
    if (!pair) {
        return res.status(400).json({ success: false, error: 'Не можна звʼязати бронювання саме із собою' });
    }
    const label = String(req.body?.label || '').trim().slice(0, 200) || null;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const bookingResult = await client.query(
            `SELECT * FROM bookings
              WHERE id = ANY($1::text[])
                AND ${bookingContextSql('', '$2')}
              FOR UPDATE`,
            [[id, targetId], businessContext]
        );
        const bookings = bookingResult.rows;
        if (bookings.length !== 2) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Бронювання для звʼязку не знайдено' });
        }
        const source = bookings.find(row => String(row.id) === String(id));
        const target = bookings.find(row => String(row.id) === String(targetId));
        if ((target.business_context || DEFAULT_TIMELINE_CONTEXT) !== businessContext) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: 'Бронювання з різних контекстів не можна звʼязати' });
        }
        if (source.status === 'cancelled' || target.status === 'cancelled') {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: 'Скасовані бронювання не можна звʼязати як банкет' });
        }
        if (source.date !== target.date) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: 'Банкетний звʼязок у таймлайні підтримує бронювання одного дня' });
        }
        if (!canEditBooking(req.user, source) || !canEditBooking(req.user, target)) {
            await client.query('ROLLBACK');
            return sendBookingDenied(req, res, source);
        }
        const insertedLink = await upsertBanquetLink(client, businessContext, pair[0], pair[1], label, req.user);
        await insertScopedHistory(client, 'booking_banquet_link_created', req.user?.username, {
                booking_id: id,
                target_booking_id: targetId,
                business_context: businessContext,
                relation_type: BANQUET_LINK_RELATION_TYPE
            },
            businessContext
        );
        await client.query('COMMIT');
        const link = mapBanquetLinkRow(insertedLink, id);
        broadcastBookingEvent('booking:banquet-link-updated', source, req.user?.id?.toString(), { businessContext });
        res.json({ success: true, link });
    } catch (err) {
        await client.query('ROLLBACK').catch(rbErr => log.error('Rollback failed (banquet-link create)', rbErr));
        if (isBookingSubstitutionGuard(err)) return bookingSubstitutionConflict(res);
        if (isAfishaSubstitutionConflict(err)) return res.status(409).json({ success:false, code:'AFISHA_SUBSTITUTION_CONFLICT',error:err.message });
        log.error('Error creating banquet booking link', err);
        res.status(500).json({ success: false, error: 'Failed to create banquet link' });
    } finally {
        client.release();
    }
});

router.delete('/:id/banquet-links/:targetId', requireAction('edit_booking'), async (req, res) => {
    const { id, targetId } = req.params;
    const businessContext = timelineContextFromRequest(req);
    if (!requireTimelineContext(req, res, businessContext)) return;
    if (!requireTimelineAction(req, res, businessContext, 'edit')) return;
    if (!validateId(id) || !validateId(targetId)) {
        return res.status(400).json({ success: false, error: 'Invalid booking ID' });
    }
    const pair = normalizeBanquetLinkPair(id, targetId);
    if (!pair) {
        return res.status(400).json({ success: false, error: 'Invalid banquet link pair' });
    }
    const relationType = normalizeBookingLinkRelationType(req.query?.relationType || req.query?.relation_type, BANQUET_LINK_RELATION_TYPE);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const bookingResult = await client.query(
            `SELECT * FROM bookings
              WHERE id = ANY($1::text[])
                AND ${bookingContextSql('', '$2')}
              FOR UPDATE`,
            [[id, targetId], businessContext]
        );
        if (bookingResult.rows.length !== 2) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Бронювання для звʼязку не знайдено' });
        }
        const source = bookingResult.rows.find(row => String(row.id) === String(id));
        const target = bookingResult.rows.find(row => String(row.id) === String(targetId));
        if ((target.business_context || DEFAULT_TIMELINE_CONTEXT) !== businessContext) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: 'Бронювання з різних контекстів не можна змінити разом' });
        }
        if (!canEditBooking(req.user, source) || !canEditBooking(req.user, target)) {
            await client.query('ROLLBACK');
            return sendBookingDenied(req, res, source);
        }
        const deleted = await client.query(
            `DELETE FROM booking_banquet_links
              WHERE business_context = $1
                AND relation_type = $4
                AND (
                    (booking_a_id = $2 AND booking_b_id = $3)
                    OR (booking_a_id = $3 AND booking_b_id = $2)
                )
              RETURNING id, booking_a_id, booking_b_id, relation_type, label, created_at, created_by`,
            [businessContext, pair[0], pair[1], relationType]
        );
        await insertScopedHistory(client, 'booking_banquet_link_deleted', req.user?.username, {
                booking_id: id,
                target_booking_id: targetId,
                business_context: businessContext,
                relation_type: relationType,
                deleted: deleted.rowCount > 0
            },
            businessContext
        );
        await client.query('COMMIT');
        const link = deleted.rows[0] ? mapBanquetLinkRow(deleted.rows[0], id) : null;
        broadcastBookingEvent('booking:banquet-link-updated', source, req.user?.id?.toString(), { businessContext });
        res.json({ success: true, removed: deleted.rowCount > 0, link });
    } catch (err) {
        await client.query('ROLLBACK').catch(rbErr => log.error('Rollback failed (banquet-link delete)', rbErr));
        if (isBookingSubstitutionGuard(err)) return bookingSubstitutionConflict(res);
        log.error('Error deleting banquet booking link', err);
        res.status(500).json({ success: false, error: 'Failed to delete banquet link' });
    } finally {
        client.release();
    }
});

// Create booking — requires create_booking action permission
router.post('/', requireAction('create_booking'), async (req, res) => {
    // v39.9: Validate BEFORE pool.connect() to prevent connection leaks on early returns
    const businessContext = timelineContextFromRequest(req);
    const timelineView = timelineViewFromRequest(req);
    if (!requireTimelineContext(req, res, businessContext)) return;
    if (!requireTimelineAction(req, res, businessContext, 'create')) return;
    let b = await keepCopiedSums(pool, req.body, { user: req.user, businessContext });
    b.businessContext = businessContext;
    if (rejectBookingWriteAliasConflict(res, b)) return;
    if (rejectExplicitBanquetAddToExistingGenericCreate(res, b)) return;
    const banquetContract = validateBookingBanquetCreationContract(res, b.banquetContext);
    if (banquetContract.rejected) return;
    const banquetContext = banquetContract.context;
    if (!b.date || !b.time || !b.lineId) {
        return res.status(400).json({ error: 'Missing required fields: date, time, lineId' });
    }
    if (!validateDate(b.date)) { return res.status(400).json({ error: 'Invalid date format' }); }
    if (!validateTime(b.time)) { return res.status(400).json({ error: 'Invalid time format' }); }
    await hydrateBookingRoomFromTimelineResource(pool, b, businessContext);
    const roomResourceError = await validateBookingRoomResourceForWrite(pool, b, businessContext);
    if (roomResourceError) return res.status(roomResourceError.status).json(roomResourceError.body);
    const roomError = requireBookingRoom(b);
    if (roomError) { return res.status(400).json({ error: roomError }); }
    const capacityError = await validateBookingTimelineResourceCapacity(pool, b, businessContext);
    if (capacityError) { return res.status(409).json({ success: false, error: capacityError.error, resource: capacityError.resource }); }
    if (b.notes && b.notes.length > 2000) { return res.status(400).json({ error: 'Нотатки: макс. 2000 символів' }); }
    if (b.label && b.label.length > 200) { return res.status(400).json({ error: 'Назва: макс. 200 символів' }); }
    if (b.room && b.room.length > 100) { return res.status(400).json({ error: 'Кімната: макс. 100 символів' }); }
    if (b.groupName && b.groupName.length > 200) { return res.status(400).json({ error: 'Група: макс. 200 символів' }); }
    const lessonDurationError = educationDurationError(b);
    if (lessonDurationError) return res.status(400).json({ error: lessonDurationError });
    const dur = parseInt(b.duration) || 0;
    if (dur < 0 || dur > 1440) { return res.status(400).json({ error: 'Тривалість: 0-1440 хвилин' }); }
    if (b.time && dur > 0) {
        const [_hh, _mm] = b.time.split(':').map(Number);
        if (_hh * 60 + _mm + dur > 1440) {
            return res.status(400).json({ error: `Бронювання не може перевищувати опівніч. Макс: ${1440 - _hh * 60 - _mm} хв` });
        }
    }
    b.duration = dur;
    if (rejectBookingOutsideWorkingHours(res, b, { businessContext })) return;
    if (rejectClientTicketSnapshotPayload(res, b)) return;
    if (
        String(b.linkedTo || b.linked_to || '').trim()
        && hasAdmissionTicketPayload(b)
    ) {
        return res.status(422).json({
            success: false,
            code: 'TICKET_PACKAGE_OWNER_REQUIRED',
            error: 'Ticket snapshot can be saved only on the canonical package owner booking'
        });
    }
    if (businessContext === 'event_genix') {
        const reservationError = await validateRoomReservation(pool, b);
        if (reservationError) return res.status(422).json(reservationError);
    }
    let qaContext = { trusted: false, suppressSideEffects: false };
    const leadQa = require('../services/leadQaScope').inLeadQa();
    const bookingCreateSideEffectsAllowed = () => !leadQa && sideEffectsAllowedForContext(businessContext) && !qaContext.suppressSideEffects;
    const parkBookingCreateSideEffectsAllowed = () => !leadQa && parkSideEffectsAllowedForContext(businessContext) && !qaContext.suppressSideEffects;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const educationGroupError = await educationGroupWriteError(client, b, businessContext);
        if (educationGroupError) {
            await client.query('ROLLBACK');
            return res.status(educationGroupError.status).json(educationGroupError.body);
        }
        qaContext = await prepareTrustedQaBookingInput(client, req, b, businessContext);
        const receipt = (leadQa || bookingCreateSideEffectsAllowed()) && !b.linkedTo
            ? await prepareLeadWrite(client, b, businessContext, req.user) : null;
        if (receipt?.replayed) {
            await client.query('ROLLBACK');
            return res.json({ success: true, ...receipt });
        }
        await assertBookingLinkedParent(client, {
            childId: b.id,
            linkedTo: b.linkedTo,
            businessContext
        });
        if (!qaContext.trusted && !b.linkedTo) {
            const pastValidationError = bookingPastValidationError(b, { confirmedPastDate: req.body.confirmedPastDate });
            if (pastValidationError) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, error: pastValidationError });
            }
        }

        const pinataFields = applyPinataNormalization(b);
        if (pinataFields.error) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: pinataFields.error });
        }
        await resolveAndApplyAdmissionTicketQuote({
            queryable: client,
            businessContext,
            booking: b,
            newBanquetFlow: banquetContext?.mode === 'new'
        });
        sanitizeOffer(ensureBookingExtraDataObject(b));
        if (b.extraHost) {
            await client.query('ROLLBACK');
            return res.status(422).json({ error: 'Додайте ведучого разом із програмою у повній формі бронювання.' });
        }
        const priceSnapshot = await applyEffectiveBookingPrice(client, b, { businessContext });
        await applyBookingPackageEntryCharge(client, b, { businessContext, menuWorkflowActor: req.user });
        await snapshotBanquetTermsForBooking(client, b);
        normalizeBookingSecondAnimatorFields(b);
        if (applyBookingStatusForCreate(b) === 'invalid') {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: 'Invalid booking status' });
        }

        const ensuredPrimaryLine = await ensureBookingTimelineLine(client, b, businessContext, {
            name: b.lineName || b.animatorName || null
        });
        if (!ensuredPrimaryLine) {
            await client.query('ROLLBACK');
            return res.status(400).json(bookingLineUnavailablePayload());
        }

        let ensuredSecondAnimatorLine = null;
        if (!b.linkedTo && bookingRequiresSecondAnimatorLink(b)) {
            ensuredSecondAnimatorLine = await ensureSecondAnimatorLineForBooking(client, b, businessContext);
            if (!ensuredSecondAnimatorLine) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, error: 'Другого ведучого не знайдено серед активних аніматорів' });
            }
            b.secondAnimator = ensuredSecondAnimatorLine.name;
        }

        if (!b.linkedTo) {
            const lockTargets = [b];
            if (ensuredSecondAnimatorLine && String(ensuredSecondAnimatorLine.lineId) !== String(b.lineId)) {
                lockTargets.push({ ...b, lineId: ensuredSecondAnimatorLine.lineId });
            }
            await lockBookingConflictResources(client, lockTargets, businessContext);

            const conflict = await checkServerConflicts(client, b.date, b.lineId, b.time, b.duration || 0, null, businessContext);
            if (conflict.overlap) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false,
                    error: `Час зайнятий: ${conflict.conflictWith.label || conflict.conflictWith.program_code} о ${conflict.conflictWith.time}`
                });
            }

            if (ensuredSecondAnimatorLine && String(ensuredSecondAnimatorLine.lineId) !== String(b.lineId)) {
                const secondConflict = await checkServerConflicts(client, b.date, ensuredSecondAnimatorLine.lineId, b.time, b.duration || 0, null, businessContext);
                if (secondConflict.overlap) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({
                        success: false,
                        error: `Час зайнятий у другого ведучого: ${secondConflict.conflictWith.label || secondConflict.conflictWith.program_code}`
                    });
                }
            }

            const duplicate = await checkServerDuplicate(client, b.date, b.programId, b.time, b.duration || 0, null, businessContext);
            if (duplicate) {
                await client.query('ROLLBACK');
                return res.status(409).json({ success: false, error: 'Ця програма вже є в цей час' });
            }

            const roomConflict = await checkRoomConflict(
                client,
                b.date,
                b.room,
                b.time,
                b.duration || 0,
                bookingRoomConflictPolicyOptions(b),
                businessContext
            );
            if (roomConflict) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false,
                    error: `Кімната "${b.room}" зайнята: ${roomConflict.label || roomConflict.program_code} о ${roomConflict.time}`
                });
            }

            const teacherConflict = await validateEducationLessonTeacherConflict(client, b, businessContext);
            if (teacherConflict) {
                await client.query('ROLLBACK');
                return res.status(409).json({ success: false, error: teacherConflict.error, conflictBookingId: teacherConflict.conflict.id });
            }
        }

        // Validate price (prevent negative/NaN amounts)
        if (b.price != null) {
            b.price = parseFloat(b.price);
            if (!Number.isFinite(b.price) || b.price < 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Ціна не може бути від\'ємною або некоректною' });
            }
        }

        // CRM: resolve or create customer (v30.4: auto-link by phone)
        let customerId = b.customerId ? parseInt(b.customerId) : null;
        if ((leadQa || bookingCreateSideEffectsAllowed()) && b.customer && b.customer.name && !customerId) {
            const c = b.customer;
            // A detached lead draft already has an explicit customer choice.
            if (!receipt && b.leadAction !== 'skip' && c.phone && c.phone.trim()) {
                const existing = await bookingCustomerByPhone(client, c, businessContext);
                if (existing.rows.length > 0) {
                    customerId = existing.rows[0].id;
                }
            }
            // Create new customer only if not found
            if (!customerId) {
                const custResult = await client.query(
                    `INSERT INTO customers (business_context, name, phone, instagram, child_name, child_birthday, source)
                     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
                    [businessContext, c.name.trim(), c.phone || null, c.instagram || null, c.childName || null, c.childBirthday || null, normalizeCustomerSource(c.source)]
                );
                customerId = custResult.rows[0].id;
            }
        }
        if ((leadQa || bookingCreateSideEffectsAllowed()) && customerId) {
            const scopedCustomer = await client.query(
                "SELECT id FROM customers WHERE id = $1 AND COALESCE(business_context, 'event_genix') = $2 LIMIT 1",
                [customerId, businessContext]
            );
            if (!scopedCustomer.rows.length) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, error: 'Customer does not belong to this business context' });
            }
        }

        if (!b.id || !/^BK-\d{4}-\d{4,}$/.test(b.id)) {
            b.id = await generateBookingNumber(client);
        }

        // The booking, certificate and audit commit or roll back together.
        let certificateId = null;
        if (b.certificateCode) {
            const certificate = await redeemCertificateInTransaction(client, req, { code: b.certificateCode, bookingId: b.id });
            certificateId = certificate.id;
        }

        const insertResult = await client.query(
            `INSERT INTO bookings (id, business_context, date, time, line_id, program_id, program_code, label, program_name, category, duration, price, hosts, second_animator, pinata_filler, pinata_mode, pinata_number, pinata_filler_number, client_pinata_service_price, client_pinata_service_note, costume, room, room_resource_id, notes, created_by, linked_to, status, kids_count, group_name, extra_data, skip_notification, customer_id, payment_method, certificate_id, banquet_guests, banquet_adults, banquet_tables, banquet_menu, stock_allocation)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35, $36, $37, $38, $39::jsonb)
             RETURNING *`,
            [b.id, businessContext, b.date, b.time, b.lineId, b.programId, b.programCode, b.label, b.programName, b.category, b.duration, b.price, b.hosts, b.secondAnimator, b.pinataFiller, b.pinataMode, b.pinataNumber, b.pinataFillerNumber, b.clientPinataServicePrice, b.clientPinataServiceNote, b.costume || null, b.room, b.roomResourceId || null, b.notes, b.createdBy, b.linkedTo || null, b.status, nullableBookingCount(b.kidsCount), b.groupName || null, b.extraData ? JSON.stringify(b.extraData) : null, bookingCreateSideEffectsAllowed() ? (b.skipNotification || false) : true, customerId, b.paymentMethod || null, certificateId, nullableBookingCount(b.banquetGuests), nullableBookingCount(b.banquetAdults), nullableBookingCount(b.banquetTables), b.banquetMenu || null, parkBookingCreateSideEffectsAllowed() ? 'true' : null]
        );
        await syncOffer(client, insertResult.rows[0], req.user, b, priceSnapshot, businessContext);
        const managerDepositResult = bookingCreateSideEffectsAllowed()
            ? await syncManagerDepositForBooking(client, b, insertResult.rows[0], businessContext, req.user)
            : null;

        const linkedInsertedRows = [];
        if (ensuredSecondAnimatorLine && String(ensuredSecondAnimatorLine.lineId) !== String(b.lineId)) {
            const linkedId = await generateBookingNumber(client);
            const linkedInsert = await client.query(
                `INSERT INTO bookings (id, business_context, date, time, line_id, program_id, program_code, label, program_name, category, duration, price, hosts, second_animator, pinata_filler, pinata_mode, pinata_number, pinata_filler_number, client_pinata_service_price, client_pinata_service_note, costume, room, room_resource_id, notes, created_by, linked_to, status, kids_count, group_name, extra_data, skip_notification)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31)
                 RETURNING *`,
                [linkedId, businessContext, b.date, b.time, ensuredSecondAnimatorLine.lineId, b.programId, b.programCode,
                 b.label, b.programName, b.category, b.duration, 0, b.hosts,
                 b.secondAnimator, b.pinataFiller, b.pinataMode, b.pinataNumber,
                 b.pinataFillerNumber, b.clientPinataServicePrice,
                 b.clientPinataServiceNote, b.costume || null, b.room, b.roomResourceId || null, b.notes,
                 b.createdBy, b.id, b.status, nullableBookingCount(b.kidsCount), b.groupName || null,
                 bookingExtraDataSqlValue(b), bookingCreateSideEffectsAllowed() ? Boolean(b.skipNotification) : true]
            );
            if (linkedInsert.rows[0]) linkedInsertedRows.push(linkedInsert.rows[0]);
        }

        const sharedRoomLinkRows = await createSharedRoomActivityLinks(client, businessContext, insertResult.rows[0], req.user);

        const createdBanquetGroup = banquetContext?.mode === 'new'
            ? await createBanquetGroupInTransaction({
                db: client,
                primaryBooking: insertResult.rows[0],
                businessContext,
                user: req.user,
                groupName: b.groupName,
                source: 'booking_create',
                meta: { creationContract: 'banquet_context_v1' },
                banquetContext
            })
            : null;

        // v19.10: CRM aggregates now handled by DB trigger (trg_booking_customer_aggregates)
        // Update first_visit which is not covered by the trigger
        if (bookingCreateSideEffectsAllowed() && b.status !== 'preliminary' && !b.skipNotification && customerId) {
            await client.query(
                `UPDATE customers SET
                    first_visit = LEAST(COALESCE(first_visit, $1::date), $1::date),
                    updated_at = NOW()
                 WHERE id = $2 AND COALESCE(business_context, 'event_genix') = $3`,
                [b.date, customerId, businessContext]
            );
        }

        if (leadQa || bookingCreateSideEffectsAllowed()) {
            await syncBookingLeadHandoff(client, b, customerId, businessContext, 'Lead booking handoff');
            await recordLeadWrite(client, receipt, b.id, customerId);
        }

        await insertScopedHistory(client, 'create', b.createdBy || req.user?.username, b, businessContext);

        // Canonical ticket totals and their non-certificate finance row commit atomically.
        const createdBookingRow = insertResult.rows[0];
        if (bookingCreateSideEffectsAllowed()) {
            await syncBanquetActualMenuTask(client, createdBookingRow, { businessContext, actor: req.user });
        }
        const createdRows = [createdBookingRow, ...linkedInsertedRows];
        await settleFees(client, createdRows.map(row => row.id), {
            visit: req.bookingVisit, rows: createdRows, financeLater: [createdBookingRow.id], user: req.user, businessContext
        });
        if (travelFee(createdBookingRow)) b = withTravelFee(b, travelFee(createdBookingRow));
        // A certificate is how this booking is paid, not a second income: one row per booking.
        if (parkBookingCreateSideEffectsAllowed() && !b.linkedTo) {
            const strictTicketFinance = bookingRequiresStrictFinanceSync(createdBookingRow);
            const financeBooking = certificateId && !createdBookingRow.payment_method
                ? { ...createdBookingRow, payment_method: 'certificate' }
                : createdBookingRow;
            await syncBookingFinanceInTransaction(client, financeBooking, {
                businessContext,
                createdBy: b.createdBy || req.user?.username,
                optional: !strictTicketFinance,
                label: strictTicketFinance ? 'Admission ticket booking finance creation' : 'Booking finance creation'
            });
        }

        if (bookingCreateSideEffectsAllowed() && !b.linkedTo && b.status !== 'preliminary' && !b.skipNotification) {
            await queueBookingEventInTransaction(client, 'booking.created', {
                booking_id: b.id, business_context: businessContext, date: b.date, time: b.time, room: b.room,
                program_code: b.programCode, program_name: b.programName,
                status: b.status, price: b.price || 0,
                kids_count: b.kidsCount, created_by: b.createdBy
            }, b.id, `booking_created_${b.id}`);
        }

        for (const createdId of [b.id, ...linkedInsertedRows.map(row => row.id)]) {
            await registerQaEntity(client, qaContext, 'booking', createdId, {
                businessContext,
                date: b.date,
                status: b.status || 'confirmed',
                linkedTo: createdId === b.id ? (b.linkedTo || null) : b.id,
                source: 'bookings_single'
            });
        }
        if (createdBanquetGroup?.groupRow?.id) {
            await registerQaEntity(client, qaContext, 'banquet_group', createdBanquetGroup.groupRow.id, {
                businessContext,
                primaryBookingId: b.id,
                source: 'bookings_single'
            });
            for (const membership of [createdBanquetGroup.membershipRow, ...(createdBanquetGroup.memberRows || [])].filter(Boolean)) {
                await registerQaEntity(
                    client,
                    qaContext,
                    'banquet_membership',
                    `${membership.group_id}:${membership.booking_id}`,
                    { groupId: membership.group_id, bookingId: membership.booking_id, role: membership.role }
                );
            }
        }
        for (const link of sharedRoomLinkRows.filter(row => row?.id)) {
            await registerQaEntity(client, qaContext, 'booking_banquet_link', String(link.id), {
                bookingAId: link.booking_a_id,
                bookingBId: link.booking_b_id,
                relationType: link.relation_type
            });
        }

        await enqueueTrustedQaBookingDayTask(client, qaContext, b.id, businessContext);
        if (parkBookingCreateSideEffectsAllowed() && isStandaloneRoomBooking(b)) {
            await syncRoomReminder(client, b, null, req.user);
        }
        await settleVisits(client, { bookingIds: createdRows.map(row => row.id), rows: createdRows, user: req.user, businessContext });
        await commitBookingTransaction(client, 'booking create');

        const durableRows = await assertDurableCreatedBookings(
            client,
            [b.id, ...linkedInsertedRows.map(row => row.id)],
            businessContext,
            'booking create'
        );
        const durableById = new Map(durableRows.map(row => [String(row.id), row]));

        // v12.6: skip_notification flag — suppress all notifications
        if (bookingCreateSideEffectsAllowed() && !b.linkedTo && b.status !== 'preliminary' && !b.skipNotification) {
            getLineName(b.lineId, b.date, businessContext).then(lineName => notifyTelegram('create', {
                ...b, label: b.label, program_code: b.programCode,
                program_name: b.programName, kids_count: b.kidsCount,
                created_by: b.createdBy
            }, { username: b.createdBy || req.user?.username, lineName, businessContext }))
                .catch(err => log.error(`Telegram notify failed (create): ${err.message}`));
        }

        // v8.3: Run automation rules (fire-and-forget after commit)
        if (bookingCreateSideEffectsAllowed() && !b.linkedTo && b.status !== 'preliminary' && !b.skipNotification) {
            processBookingAutomation(b)
                .catch(err => log.error(`Automation failed (non-blocking): ${err.message}`));
        }

        const booking = durableById.has(String(b.id))
            ? mapBookingRowWithVersion(durableById.get(String(b.id)))
            : (insertResult.rows[0] ? mapBookingRowWithVersion(insertResult.rows[0]) : { id: b.id });
        booking.serverVerified = true;
        if (ensuredPrimaryLine) {
            booking.lineName = ensuredPrimaryLine.name || null;
            booking.resourceId = booking.lineId || ensuredPrimaryLine.lineId || null;
            booking.resourceType = b.resourceType || b.extraData?.timelineIdentity?.resourceType || (businessContext === DEFAULT_TIMELINE_CONTEXT ? 'animator' : 'specialist');
            booking.timelineIdentity = b.extraData?.timelineIdentity || null;
        }
        const linkedBookings = linkedInsertedRows.map(row => {
            const mapped = mapBookingRowWithVersion(durableById.get(String(row.id)) || row);
            mapped.serverVerified = true;
            return mapped;
        });
        if (bookingCreateSideEffectsAllowed()) {
            await reconcileBookingBanquetGroupsSafely(
                [
                    booking.id || b.id,
                    ...(createdBanquetGroup ? [] : linkedBookings.map(item => item.id))
                ],
                businessContext,
                req.user
            );
        }
        let allCreatedBookings = [booking, ...linkedBookings];
        await Promise.all(allCreatedBookings.map(async createdBooking => {
            createdBooking.timelineProjection = await bookingDayProjectionStatus(client, {
                id: createdBooking.id || b.id,
                date: createdBooking.linkedTo ? (createdBooking.date || b.date) : (b.date || createdBooking.date),
                businessContext,
                user: req.user
            });
            if (createdBooking.timelineProjection.visible === false) {
                log.warn(`Created booking ${createdBooking.id || b.id} is not visible in same day timeline projection`, {
                    date: createdBooking.timelineProjection.date,
                    businessContext: createdBooking.timelineProjection.businessContext,
                    userId: req.user?.id || null
                });
            }
        }));

        if (timelineView === 'rooms') {
            allCreatedBookings = await attachRoomTimelineResourceResolution(client, allCreatedBookings, businessContext);
        }
        let allBookings = projectCreatedBookingsForTimelineResponse(allCreatedBookings, timelineView);
        try {
            allBookings = await attachBanquetLinksToBookings(allBookings, businessContext);
        } catch (linkErr) {
            log.warn(`Created booking visual link enrichment failed: ${linkErr.message}`);
        }
        const responseBooking = allBookings.find(item => String(item.id) === String(booking.id)) || booking;
        if (managerDepositResult?.projection) responseBooking.banquetDeposit = managerDepositResult.projection;
        const linkedIdSet = new Set(linkedInsertedRows.map(row => String(row.id)));
        const responseLinkedBookings = allBookings.filter(item => linkedIdSet.has(String(item.id)));

        // WebSocket: notify other clients
        if (!leadQa) broadcastBookingEvent('booking:created', responseBooking, req.user?.id?.toString(), { businessContext });

        // ==========================================
        // v33.8.0: Post-commit integrations (all fire-and-forget)
        // ==========================================

        // Integration 2: HR shift warning (no block)
        // Note: bookings.hosts is INTEGER (animator count). Use second_animator for name matching.
        if (bookingCreateSideEffectsAllowed() && b.status !== 'preliminary' && !b.skipNotification && b.secondAnimator && b.date) {
            setImmediate(async () => {
                try {
                    const animName = String(b.secondAnimator).split(',')[0].trim();
                    const staffRow = await pool.query(
                        `SELECT id, name FROM staff
                         WHERE (display_name ILIKE $1 OR name ILIKE $1)
                           AND ${scheduleableStaffWhere('staff', { dateExpression: '$2' })}
                         LIMIT 1`,
                        [animName, b.date]
                    );
                    if (!staffRow.rowCount) return;
                    const shift = await pool.query(
                        `SELECT id FROM hr_shifts WHERE staff_id = $1 AND shift_date = $2`,
                        [staffRow.rows[0].id, b.date]
                    );
                    if (!shift.rowCount) {
                        const { sendTelegramMessage, getConfiguredChatId } = require('../services/telegram');
                        const chatId = await getConfiguredChatId();
                        if (chatId) {
                            await sendTelegramMessage(chatId,
                                `⚠️ Бронювання ${insertResult.rows[0].id} (${b.date} ${b.time}): ` +
                                `для аніматора "${b.secondAnimator}" не знайдено зміни в HR. Перевірте графік!`, { company: businessContext, standardNotice: true }
                            );
                        }
                    }
                } catch (e) { /* silent */ }
            });
        }

        // Integration 7: Loyalty tier auto-upgrade
        if (bookingCreateSideEffectsAllowed() && b.status !== 'preliminary' && !b.skipNotification && customerId) {
            setImmediate(async () => {
                try {
                    const cust = await pool.query(
                        `SELECT c.id, c.name, c.total_bookings, c.total_spent,
                                c.loyalty_tier_id, lt.name AS current_tier_name
                         FROM customers c
                         LEFT JOIN loyalty_tiers lt ON lt.id = c.loyalty_tier_id
                         WHERE c.id = $1 AND COALESCE(c.business_context, 'event_genix') = $2`,
                        [customerId, businessContext]
                    );
                    if (!cust.rowCount) return;
                    const c = cust.rows[0];
                    const tiers = await pool.query(
                        `SELECT * FROM loyalty_tiers
                         WHERE min_bookings <= $1 AND min_spent <= $2::numeric
                         ORDER BY min_bookings DESC, min_spent DESC LIMIT 1`,
                        [c.total_bookings, c.total_spent]
                    );
                    if (!tiers.rowCount) return;
                    const newTier = tiers.rows[0];
                    if (newTier.id !== c.loyalty_tier_id) {
                        await pool.query(
                            "UPDATE customers SET loyalty_tier_id = $1 WHERE id = $2 AND COALESCE(business_context, 'event_genix') = $3",
                            [newTier.id, customerId, businessContext]
                        );
                        const { sendTelegramMessage, getConfiguredChatId } = require('../services/telegram');
                        const chatId = await getConfiguredChatId();
                        if (chatId) {
                            await sendTelegramMessage(chatId,
                                `🏆 Клієнт <b>${c.name}</b> підвищено до tier <b>${newTier.name}</b>!\n` +
                                `Бронювань: ${c.total_bookings} | Сума: ${c.total_spent} грн`, { company: businessContext, standardNotice: true }
                            );
                        }
                        log.info(`[Loyalty] Customer ${customerId} upgraded: ${c.current_tier_name || 'none'} → ${newTier.name}`);
                    }
                } catch (e) { log.warn('[Loyalty] Tier update error:', e.message); }
            });
        }

        // Integration 10: Gamification achievements check
        if (bookingCreateSideEffectsAllowed() && b.status !== 'preliminary' && !b.skipNotification) setImmediate(async () => {
            try {
                const { checkAchievements } = require('../services/gamification');
                const hostUsername = b.hosts ? String(b.hosts).split(',')[0].trim() : null;
                if (hostUsername) {
                    const unlocked = await checkAchievements(hostUsername, { context: 'booking' });
                    if (unlocked.length > 0) {
                        log.info(`[Gamification] ${hostUsername} unlocked: ${unlocked.map(a => a.key).join(', ')}`);
                    }
                }
                if (b.createdBy && b.createdBy !== 'system') {
                    await checkAchievements(b.createdBy, { context: 'booking' }).catch(() => {});
                }
            } catch (e) { log.warn('[Gamification] Achievement check error:', e.message); }
        });

        // v33.9.0: Post message to room channel
        if (parkBookingCreateSideEffectsAllowed() && b.lineId && !b.linkedTo && b.status !== 'preliminary' && !b.skipNotification) {
            const trustedQaRunPublicId = trustedQaRunPublicIdFromBooking(b);
            setImmediate(async () => {
                try {
                    const roomChan = await pool.query(
                        "SELECT id FROM chat_channels WHERE line_id = $1 AND type = 'room' LIMIT 1", [b.lineId]
                    );
                    if (!roomChan.rowCount) return;
                    const sysUser = await pool.query("SELECT id FROM users WHERE username = 'system' LIMIT 1");
                    if (!sysUser.rowCount) return;
                    await inChatTransaction(pool, async client => client.query(
                        `INSERT INTO chat_messages (channel_id, user_id, seq, content, is_bot, created_at, trusted_qa_run_public_id)
                         VALUES ($1, $2, $3, $4, true, NOW(), $5)`,
                        [roomChan.rows[0].id, sysUser.rows[0].id, await nextChatSeq(client, roomChan.rows[0].id),
                         `📅 ${b.date} ${b.time} — ${b.programName || b.label}${b.kidsCount ? ' | 👶' + b.kidsCount : ''}`,
                         trustedQaRunPublicId]
                    ));
                } catch (e) { /* silent */ }
            });
        }

        res.set('X-Timeline-View', timelineView);
        res.json({
            success: true,
            booking: responseBooking,
            linkedBookings: responseLinkedBookings,
            sharedRoomLinks: sharedRoomLinkRows.map(row => mapBanquetLinkRow(row, b.id)),
            banquetGroup: createdBanquetGroup ? {
                group: createdBanquetGroup.group,
                membership: createdBanquetGroup.membership,
                members: createdBanquetGroup.members
            } : null,
            allBookings,
            projection: {
                main: responseBooking.timelineProjection || null,
                bookings: allBookings.map(item => bookingTimelineProjectionContract(item))
            },
            serverVerified: true
        });
    } catch (err) {
        await client.query('ROLLBACK').catch(rbErr => log.error('Rollback failed (create)', rbErr));
        if (isAfishaSubstitutionConflict(err)) return res.status(409).json({ success:false, code:'AFISHA_SUBSTITUTION_CONFLICT',error:err.message });
        log.error('Error creating booking', err);
        res.status(err.statusCode || err.status || 500).json({
            success: false,
            error: err.publicMessage || 'Internal server error',
            code: err.code || 'internal_error',
            details: err instanceof TrustedQaRunError ? qaPublicDetails(err.details) : (err.details || undefined),
            missingBookingIds: err.missingBookingIds || undefined
        });
    } finally {
        client.release();
    }
});

// Create an education lesson series atomically. The first occurrence behaves like
// a normal lesson booking; future occurrences stay quiet to avoid notification spam.
router.post('/education-series', requireAction('create_booking'), async (req, res) => {
    const main = req.body?.booking || req.body?.main || req.body || {};
    const businessContext = timelineContextFromRequest(req);
    if (!requireTimelineContext(req, res, businessContext)) return;
    if (!requireTimelineAction(req, res, businessContext, 'create')) return;
    if (hasAdmissionTicketPayload(main)) {
        return res.status(422).json({
            success: false,
            code: 'TICKET_RECURRING_UNSUPPORTED',
            error: 'Ticket snapshots are not supported for recurring bookings; quote each occurrence separately'
        });
    }
    main.businessContext = businessContext;

    if (!main.date || !main.time || !main.lineId) {
        return res.status(400).json({ success: false, error: 'Missing required fields: date, time, lineId' });
    }
    if (!validateDate(main.date)) return res.status(400).json({ success: false, error: 'Invalid date format' });
    if (!validateTime(main.time)) return res.status(400).json({ success: false, error: 'Invalid time format' });

    const lesson = educationLessonFromPayload(main);
    const lessonDurationError = educationDurationError(main);
    if (lessonDurationError) return res.status(400).json({ success: false, error: lessonDurationError });
    const requestedSize = parseInt(lesson?.seriesSize, 10) || 1;
    if (!lesson || requestedSize < 2) {
        return res.status(400).json({ success: false, error: 'Серія навчальних занять потребує щонайменше 2 заняття' });
    }
    if (main.notes && main.notes.length > 2000) return res.status(400).json({ success: false, error: 'Нотатки: макс. 2000 символів' });
    if (main.label && main.label.length > 200) return res.status(400).json({ success: false, error: 'Назва: макс. 200 символів' });
    if (main.groupName && main.groupName.length > 200) return res.status(400).json({ success: false, error: 'Група: макс. 200 символів' });

    const { seriesId, candidates } = buildEducationLessonSeriesCandidates(main, lesson);
    const today = bookingKyivClock();
    const confirmedHistoricalSeries = req.body.confirmedPastDate === main.date && main.date < today.date;
    for (const candidate of candidates) {
        candidate.businessContext = businessContext;
        sanitizeOffer(ensureBookingExtraDataObject(candidate));
        if (applyBookingStatusForCreate(candidate) === 'invalid') {
            return res.status(400).json({ success: false, error: 'Invalid booking status' });
        }
        if (!validateDate(candidate.date)) return res.status(400).json({ success: false, error: 'Invalid date format' });
        if (!validateTime(candidate.time)) return res.status(400).json({ success: false, error: 'Invalid time format' });
        const duration = parseInt(candidate.duration, 10) || 0;
        if (duration <= 0 || duration > 1440) {
            return res.status(400).json({ success: false, error: 'Тривалість заняття має бути від 1 до 1440 хвилин' });
        }
        candidate.duration = duration;
        const [hh, mm] = candidate.time.split(':').map(Number);
        if (hh * 60 + mm + duration > 1440) {
            return res.status(400).json({ success: false, error: 'Заняття не може переходити через опівніч' });
        }
        if (rejectBookingOutsideWorkingHours(res, candidate, { businessContext })) return;
        const pastValidationError = bookingPastValidationError(candidate, {
            today,
            confirmedPastDate: confirmedHistoricalSeries ? candidate.date : undefined
        });
        if (pastValidationError) {
            return res.status(400).json({ success: false, error: pastValidationError });
        }
        await hydrateBookingRoomFromTimelineResource(pool, candidate, businessContext);
        const roomResourceError = await validateBookingRoomResourceForWrite(pool, candidate, businessContext);
        if (roomResourceError) return res.status(roomResourceError.status).json(roomResourceError.body);
        const roomError = requireBookingRoom(candidate);
        if (roomError) return res.status(400).json({ success: false, error: roomError });
        const capacityError = await validateBookingTimelineResourceCapacity(pool, candidate, businessContext);
        if (capacityError) return res.status(409).json({ success: false, error: capacityError.error, resource: capacityError.resource });
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const educationGroupError = await educationGroupWriteError(client, main, businessContext);
        if (educationGroupError) {
            await client.query('ROLLBACK');
            return res.status(educationGroupError.status).json(educationGroupError.body);
        }
        if (lesson.mode === 'education_lesson') {
            applyEducationSeriesTeacher(candidates, educationLessonFromPayload(main), educationLessonFromPayload, setEducationLessonExtra);
        }
        if (lesson.groupId) {
            const canonicalName = educationLessonFromPayload(main).groupName;
            for (const candidate of candidates) {
                setEducationLessonExtra(candidate, { ...educationLessonFromPayload(candidate), groupName: canonicalName });
                candidate.groupName = canonicalName;
            }
        }

        const customerId = await resolveBookingCustomerId(client, main, businessContext);
        const insertedRows = [];
        const generatedIds = [];
        // Single lessons acquire conflict locks before reserving a booking number.
        // Keep the same order here so a racing series cannot deadlock with one.
        await lockBookingConflictResources(client, candidates, businessContext);
        for (const candidate of candidates) {
            candidate.id = await generateBookingNumber(client);
            generatedIds.push(candidate.id);
        }
        const rootBookingId = generatedIds[0];

        for (let index = 0; index < candidates.length; index += 1) {
            const candidate = candidates[index];
            const occurrenceLesson = educationLessonFromPayload(candidate);
            occurrenceLesson.seriesRootBookingId = rootBookingId;
            setEducationLessonExtra(candidate, occurrenceLesson);

            const pinataFields = applyPinataNormalization(candidate);
            if (pinataFields.error) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, error: pinataFields.error });
            }
            applyBookingPackage(candidate);
            await applyEffectiveBookingPrice(client, candidate, { businessContext });
            normalizeBookingSecondAnimatorFields(candidate);
            if (candidate.price != null) {
                candidate.price = parseFloat(candidate.price);
                if (!Number.isFinite(candidate.price) || candidate.price < 0) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ success: false, error: 'Ціна не може бути відʼємною або некоректною' });
                }
            }

            const localConflict = findEducationSeriesLocalConflict(candidates, index);
            if (localConflict) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false,
                    error: `Конфлікт у серії ${candidate.date} ${candidate.time}: ${localConflict.type}`
                });
            }

            const lineConflict = await checkServerConflicts(client, candidate.date, candidate.lineId, candidate.time, candidate.duration || 0, null, businessContext);
            if (lineConflict.overlap) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false,
                    conflictBookingId: lineConflict.conflictWith.id,
                    error: `Кабінет зайнятий ${candidate.date} о ${candidate.time}: ${lineConflict.conflictWith.label || lineConflict.conflictWith.program_code}`
                });
            }

            const duplicate = await checkServerDuplicate(client, candidate.date, candidate.programId, candidate.time, candidate.duration || 0, null, businessContext);
            if (duplicate) {
                await client.query('ROLLBACK');
                return res.status(409).json({ success: false, conflictBookingId: duplicate.id, error: `Ця програма вже є ${candidate.date} о ${candidate.time}` });
            }

            const roomConflict = await checkRoomConflict(
                client,
                candidate.date,
                candidate.room,
                candidate.time,
                candidate.duration || 0,
                bookingRoomConflictPolicyOptions(candidate),
                businessContext
            );
            if (roomConflict) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false,
                    conflictBookingId: roomConflict.id,
                    error: `Кабінет "${candidate.room}" зайнятий ${candidate.date} о ${candidate.time}: ${roomConflict.label || roomConflict.program_code}`
                });
            }

            const teacherConflict = await validateEducationLessonTeacherConflict(client, candidate, businessContext, generatedIds);
            if (teacherConflict) {
                await client.query('ROLLBACK');
                return res.status(409).json({ success: false, error: teacherConflict.error, conflictBookingId: teacherConflict.conflict.id });
            }

            const insertResult = await client.query(
                `INSERT INTO bookings (id, business_context, date, time, line_id, program_id, program_code, label, program_name, category, duration, price, hosts, second_animator, pinata_filler, pinata_mode, pinata_number, pinata_filler_number, client_pinata_service_price, client_pinata_service_note, costume, room, room_resource_id, notes, created_by, linked_to, status, kids_count, group_name, extra_data, skip_notification, customer_id, payment_method, banquet_guests, banquet_adults, banquet_tables, banquet_menu)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35, $36, $37)
                 RETURNING *`,
                [candidate.id, businessContext, candidate.date, candidate.time, candidate.lineId, candidate.programId, candidate.programCode, candidate.label, candidate.programName, candidate.category, candidate.duration, candidate.price, candidate.hosts, candidate.secondAnimator, candidate.pinataFiller, candidate.pinataMode, candidate.pinataNumber, candidate.pinataFillerNumber, candidate.clientPinataServicePrice, candidate.clientPinataServiceNote, candidate.costume || null, candidate.room, candidate.roomResourceId || null, candidate.notes, candidate.createdBy || req.user?.username, null, candidate.status, nullableBookingCount(candidate.kidsCount), candidate.groupName || null, candidate.extraData ? JSON.stringify(candidate.extraData) : null, sideEffectsAllowedForContext(businessContext) ? Boolean(candidate.skipNotification) : true, customerId, candidate.paymentMethod || null, nullableBookingCount(candidate.banquetGuests), nullableBookingCount(candidate.banquetAdults), nullableBookingCount(candidate.banquetTables), candidate.banquetMenu || null]
            );
            if (insertResult.rows[0]) insertedRows.push(insertResult.rows[0]);
        }

        if (sideEffectsAllowedForContext(businessContext) && customerId) {
            await client.query(
                `UPDATE customers SET
                    first_visit = LEAST(COALESCE(first_visit, $1::date), $1::date),
                    updated_at = NOW()
                 WHERE id = $2 AND COALESCE(business_context, 'event_genix') = $3`,
                [main.date, customerId, businessContext]
            );
        }

        const atomicLeadLink = await syncBookingLeadHandoff(
            client,
            { ...main, id: rootBookingId },
            customerId,
            businessContext,
            'Lead booking handoff (atomic)'
        );
        if (atomicLeadLink?.attached) main.leadId = atomicLeadLink.leadId;

        await insertScopedHistory(client, 'education_series_create', main.createdBy || req.user?.username, {
                seriesId,
                rootBookingId,
                count: insertedRows.length,
                businessContext,
                date: main.date,
                time: main.time,
                title: lesson.title,
                teacherId: lesson.teacherId || null,
                teacherName: lesson.teacherName || null
            },
            businessContext
        );
        // One planned task per lesson on its own day; the messages below stay with the first lesson.
        if (sideEffectsAllowedForContext(businessContext) && !main.skipNotification) {
            for (const row of insertedRows) await announceSeriesItem(client, row);
        }

        await client.query('COMMIT');

        const bookings = insertedRows.map(mapBookingRowWithVersion);
        bookings.forEach(booking => {
            broadcastBookingEvent('booking:created', booking, req.user?.id?.toString(), { businessContext });
        });

        if (sideEffectsAllowedForContext(businessContext) && bookings[0] && main.status !== 'preliminary' && !main.skipNotification) {
            getLineName(main.lineId, main.date, businessContext).then(lineName => notifyTelegram('create', {
                ...main,
                id: rootBookingId,
                program_code: main.programCode,
                program_name: main.programName,
                kids_count: main.kidsCount,
                created_by: main.createdBy || req.user?.username
            }, { username: main.createdBy || req.user?.username, lineName, businessContext }))
                .catch(err => log.error(`Telegram notify failed (education-series): ${err.message}`));
        }

        if (sideEffectsAllowedForContext(businessContext) && bookings[0]) {
            processBookingAutomation(bookings[0])
                .catch(err => log.error(`Automation failed (education-series): ${err.message}`));
        }

        // Like any other booking, a preliminary series is announced when its first lesson is confirmed.
        if (sideEffectsAllowedForContext(businessContext) && bookings[0] && bookings[0].status !== 'preliminary') {
            publishEvent('booking.created', {
                booking_id: rootBookingId,
                business_context: businessContext,
                date: main.date,
                time: main.time,
                room: main.room,
                program_code: main.programCode,
                program_name: main.programName,
                status: bookings[0]?.status || 'confirmed',
                price: main.price || 0,
                kids_count: main.kidsCount,
                created_by: main.createdBy || req.user?.username,
                education_series_id: seriesId,
                education_series_count: bookings.length
            }, `education_series_created_${seriesId}`);
        }

        res.json({
            success: true,
            seriesId,
            createdCount: bookings.length,
            mainBooking: bookings[0] || null,
            bookings
        });
    } catch (err) {
        await client.query('ROLLBACK').catch(rbErr => log.error('Rollback failed (education-series)', rbErr));
        log.error('Error creating education lesson series', err);
        res.status(err.statusCode || 500).json({ success: false, error: err.statusCode ? err.message : 'Internal server error' });
    } finally {
        client.release();
    }
});

// Create booking with linked bookings in one transaction
router.post('/full', requireAction('create_booking'), async (req, res) => {
    const client = await pool.connect();
    try {
        let { main } = req.body;
        const linked = Array.isArray(req.body?.linked) ? req.body.linked : [];
        const banquetActivities = Array.isArray(req.body?.banquetActivities) ? req.body.banquetActivities : [];
        if ([req.body, main, ...linked, ...banquetActivities].some(item => item?.certificateCode)) {
            return res.status(422).json({ success: false, code: 'certificate_single_booking_required', error: 'Сертифікат можна використати лише для окремого бронювання.' });
        }
        const banquetContract = validateBookingBanquetCreationContract(res, req.body?.banquetContext);
        if (banquetContract.rejected) return;
        const banquetContext = banquetContract.context;
        const businessContext = timelineContextFromRequest(req);
        const timelineView = timelineViewFromRequest(req);
        if (!requireTimelineContext(req, res, businessContext)) return;
        if (!requireTimelineAction(req, res, businessContext, 'create')) return;
        main = await keepCopiedSums(client, main, { user: req.user, businessContext });
        if (!main || !main.date || !main.time || !main.lineId) {
            return res.status(400).json({ error: 'Missing required fields: date, time, lineId' });
        }
        if (rejectBookingWriteAliasConflict(res, main)) return;
        if (businessContext === 'event_genix') {
            for (const item of [main, ...linked, ...banquetActivities]) {
                if (!item) continue;
                const reservationError = await validateRoomReservation(client, item);
                if (reservationError) return res.status(422).json(reservationError);
                if (isStandaloneRoomBooking(item)) {
                    return res.status(422).json({ success: false, code: 'ROOM_SINGLE_BOOKING_REQUIRED', error: 'Резерв та оренда оформлюються окремо.' });
                }
            }
        }
        if (hasAnyBanquetGroupPayload(main, linked, banquetActivities)) {
            return res.status(409).json({
                success: false,
                code: 'BANQUET_GROUP_ACTIVITY_REQUIRES_ATOMIC_ENDPOINT',
                error: 'Banquet group activity bookings must be created through /api/banquets/:groupId/activity-booking'
            });
        }
        if (
            [...linked, ...banquetActivities].some(booking => (
                hasAdmissionTicketPayload(booking)
                || bookingPackageHasBanquetData(booking)
            ))
        ) {
            return res.status(422).json({
                success: false,
                code: 'TICKET_PACKAGE_OWNER_REQUIRED',
                error: 'Only the canonical package owner may contain banquet package or ticket data'
            });
        }
        if (rejectClientTicketSnapshotPayload(res, main)) return;
        main.businessContext = businessContext;
        if (!validateDate(main.date)) { return res.status(400).json({ error: 'Invalid date format' }); }
        if (!validateTime(main.time)) { return res.status(400).json({ error: 'Invalid time format' }); }
        await hydrateBookingRoomFromTimelineResource(pool, main, businessContext);
        const mainRoomResourceError = await validateBookingRoomResourceForWrite(pool, main, businessContext);
        if (mainRoomResourceError) return res.status(mainRoomResourceError.status).json(mainRoomResourceError.body);
        const mainRoomError = requireBookingRoom(main);
        if (mainRoomError) { return res.status(400).json({ error: mainRoomError }); }
        const mainCapacityError = await validateBookingTimelineResourceCapacity(pool, main, businessContext);
        if (mainCapacityError) { return res.status(409).json({ success: false, error: mainCapacityError.error, resource: mainCapacityError.resource }); }
        const mainDuration = parseInt(main.duration, 10) || 0;
        if (mainDuration < 0 || mainDuration > 1440) {
            return res.status(400).json({ success: false, error: 'Duration must be between 0 and 1440 minutes' });
        }
        main.duration = mainDuration;
        if (rejectBookingOutsideWorkingHours(res, main, { businessContext })) return;
        const mainPinataFields = applyPinataNormalization(main);
        if (mainPinataFields.error) return res.status(400).json({ success: false, error: mainPinataFields.error });
        normalizeBookingSecondAnimatorFields(main);
        if (applyBookingStatusForCreate(main) === 'invalid') {
            return res.status(400).json({ success: false, error: 'Invalid booking status' });
        }
        if (Array.isArray(linked)) {
            for (const lb of linked) {
                // Host links use the full selected activity slot before overlapping minutes are removed.
                const owner = lb.programId === 'anim_extra' && Number.isInteger(lb.activityIndex) && lb.activityIndex > 0
                    ? banquetActivities[lb.activityIndex - 1] || main
                    : main;
                if (!lb.date) lb.date = owner.date || main.date;
                if (!lb.time) lb.time = owner.time || main.time;
                if (lb.duration === undefined) lb.duration = owner.duration;
                const linkedDuration = parseInt(lb.duration, 10) || 0;
                if (linkedDuration < 0 || linkedDuration > 1440) {
                    return res.status(400).json({ success: false, error: 'Linked booking duration must be between 0 and 1440 minutes' });
                }
                lb.duration = linkedDuration;
                if (rejectBookingOutsideWorkingHours(res, lb, { businessContext })) return;
                if (!String(lb.room || '').trim()) lb.room = owner.room || main.room;
                if (!String(lb.roomResourceId || lb.room_resource_id || '').trim()) {
                    lb.roomResourceId = owner.roomResourceId || owner.room_resource_id || main.roomResourceId || main.room_resource_id || null;
                }
                if (!String(lb.room || '').trim()) await hydrateBookingRoomFromTimelineResource(pool, lb, businessContext);
                const linkedRoomResourceError = await validateBookingRoomResourceForWrite(pool, lb, businessContext);
                if (linkedRoomResourceError) return res.status(linkedRoomResourceError.status).json(linkedRoomResourceError.body);
                const linkedRoomError = requireBookingRoom(lb);
                if (linkedRoomError) return res.status(400).json({ error: linkedRoomError });
                const linkedCapacityError = await validateBookingTimelineResourceCapacity(pool, lb, businessContext);
                if (linkedCapacityError) return res.status(409).json({ success: false, error: linkedCapacityError.error, resource: linkedCapacityError.resource });
                const linkedPinataFields = applyPinataNormalization(lb);
                if (linkedPinataFields.error) return res.status(400).json({ success: false, error: linkedPinataFields.error });
                if (applyBookingStatusForCreate(lb, normalizeBookingStatus(owner.status, main.status)) === 'invalid') {
                    return res.status(400).json({ success: false, error: 'Invalid linked booking status' });
                }
            }
        }
        for (const activity of banquetActivities) {
            if (!activity.date) activity.date = main.date;
            if (!activity.time) activity.time = main.time;
            if (!activity.lineId) activity.lineId = main.lineId;
            if (!String(activity.room || '').trim()) activity.room = main.room;
            if (!String(activity.roomResourceId || activity.room_resource_id || '').trim()) {
                activity.roomResourceId = main.roomResourceId || main.room_resource_id || null;
            }
            activity.businessContext = businessContext;
            if (!validateDate(activity.date)) return res.status(400).json({ success: false, error: 'Invalid activity date format' });
            if (!validateTime(activity.time)) return res.status(400).json({ success: false, error: 'Invalid activity time format' });
            const duration = parseInt(activity.duration, 10) || 0;
            if (duration <= 0 || duration > 1440) {
                return res.status(400).json({ success: false, error: 'Activity duration must be between 1 and 1440 minutes' });
            }
            activity.duration = duration;
            if (rejectBookingOutsideWorkingHours(res, activity, { businessContext })) return;
            await hydrateBookingRoomFromTimelineResource(pool, activity, businessContext);
            const activityRoomResourceError = await validateBookingRoomResourceForWrite(pool, activity, businessContext);
            if (activityRoomResourceError) return res.status(activityRoomResourceError.status).json(activityRoomResourceError.body);
            const activityRoomError = requireBookingRoom(activity);
            if (activityRoomError) return res.status(400).json({ error: activityRoomError });
            const activityCapacityError = await validateBookingTimelineResourceCapacity(pool, activity, businessContext);
            if (activityCapacityError) return res.status(409).json({ success: false, error: activityCapacityError.error, resource: activityCapacityError.resource });
            const activityPinataFields = applyPinataNormalization(activity);
            if (activityPinataFields.error) return res.status(400).json({ success: false, error: activityPinataFields.error });
            applyBookingPackage(activity);
            normalizeBookingSecondAnimatorFields(activity);
            if (applyBookingStatusForCreate(activity, main.status) === 'invalid') {
                return res.status(400).json({ success: false, error: 'Invalid activity booking status' });
            }
            if (activity.price != null) {
                activity.price = parseFloat(activity.price);
                if (!Number.isFinite(activity.price) || activity.price < 0) {
                    return res.status(400).json({ success: false, error: 'Activity price must be non-negative' });
                }
            }
        }

        let qaContext = { trusted: false, suppressSideEffects: false };
        const fullCreateSideEffectsAllowed = () => sideEffectsAllowedForContext(businessContext) && !qaContext.suppressSideEffects;
        const parkFullCreateSideEffectsAllowed = () => parkSideEffectsAllowedForContext(businessContext) && !qaContext.suppressSideEffects;

        await client.query('BEGIN');
        qaContext = await prepareTrustedQaBookingInput(client, req, main, businessContext);
        for (const qaCandidate of [...linked, ...banquetActivities]) {
            const childQaContext = await prepareTrustedQaBookingInput(client, req, qaCandidate, businessContext);
            if (childQaContext.trusted) qaContext = childQaContext;
        }
        const receipt = fullCreateSideEffectsAllowed() && !main.linkedTo
            ? await prepareLeadWrite(client, main, businessContext, req.user, { linked, banquetActivities, banquetContext }) : null;
        if (receipt?.replayed) {
            await client.query('ROLLBACK');
            return res.json({ success: true, ...receipt });
        }
        if (!qaContext.trusted) {
            const today = bookingKyivClock();
            const confirmedPastDate = req.body.confirmedPastDate === main.date ? main.date : undefined;
            const pastValidationOptions = { confirmedPastDate, today };
            const mainPastValidationError = bookingPastValidationError(main, pastValidationOptions);
            const activityPastValidationError = banquetActivities
                .map(activity => bookingPastValidationError(activity, pastValidationOptions))
                .find(Boolean);
            const pastValidationError = mainPastValidationError || activityPastValidationError;
            if (pastValidationError) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, error: pastValidationError });
            }
        }
        const activitySecondAnimatorLines = new Map();

        await resolveAndApplyAdmissionTicketQuote({
            queryable: client,
            businessContext,
            booking: main,
            newBanquetFlow: banquetContext?.mode === 'new'
        });
        sanitizeOffer(ensureBookingExtraDataObject(main));
        for (const row of [...linked, ...banquetActivities]) sanitizeOffer(ensureBookingExtraDataObject(row));
        // A single code is applied once to the explicitly chosen program.
        const targetIndex = main.promoActivityIndex ?? 0;
        const target = [main, ...banquetActivities][targetIndex];
        if (!Number.isInteger(targetIndex) || !target || banquetActivities.some(item => item.promoCode != null)) {
            await client.query('ROLLBACK');
            return res.status(422).json({ error: 'Оберіть одну програму для промокоду.' });
        }
        if (targetIndex) {
            target.promoCode = main.promoCode;
            target.promoExpectedPrice = main.promoExpectedPrice;
            delete main.promoCode;
            delete main.promoExpectedPrice;
        }
        const activitySnapshots = new Map();
        const mainSnapshot = await applyEffectiveBookingPrice(client, main, { businessContext });
        await applyBookingPackageEntryCharge(client, main, { businessContext, menuWorkflowActor: req.user });
        for (const activity of banquetActivities) {
            activitySnapshots.set(activity, await applyEffectiveBookingPrice(client, activity, { businessContext }));
            await applyBookingPackageEntryCharge(client, activity, { businessContext, menuWorkflowActor: req.user });
        }

        await snapshotBanquetTermsForBooking(client, main);
        for (const activity of banquetActivities) {
            await snapshotBanquetTermsForBooking(client, activity);
        }

        const ensuredMainLine = await ensureBookingTimelineLine(client, main, businessContext, {
            name: main.lineName || main.animatorName || null
        });
        if (!ensuredMainLine) {
            await client.query('ROLLBACK');
            return res.status(400).json(bookingLineUnavailablePayload());
        }

        for (const lb of linked) {
            if (!lb.date) lb.date = main.date;
            if (!lb.time) lb.time = main.time;
            const ensuredLinkedLine = await ensureBookingTimelineLine(client, lb, businessContext, {
                name: lb.lineName || lb.secondAnimator || null
            });
            if (!ensuredLinkedLine) {
                await client.query('ROLLBACK');
                return res.status(400).json(bookingLineUnavailablePayload());
            }
            if (lb.secondAnimator) lb.secondAnimator = ensuredLinkedLine.name || lb.secondAnimator;
            attachLinkedBookingTimelineIdentity(lb, businessContext, ensuredLinkedLine);
        }

        if (bookingRequiresSecondAnimatorLink(main)) {
            const hasSecondLinked = linked.some(lb => lb.secondAnimator === main.secondAnimator
                || (
                    lb.secondAnimator
                    && lb.programId === main.programId
                    && String(lb.date || main.date) === String(main.date)
                    && String(lb.time || main.time) === String(main.time)
                    && Number(lb.price || 0) === 0
                ));
            if (!hasSecondLinked) {
                const ensuredSecondLine = await ensureSecondAnimatorLineForBooking(client, main, businessContext);
                if (!ensuredSecondLine) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ success: false, error: 'Другого ведучого не знайдено серед активних аніматорів' });
                }
                linked.push({
                    date: main.date,
                    time: main.time,
                    lineId: ensuredSecondLine.lineId,
                    lineName: ensuredSecondLine.name,
                    programId: main.programId,
                    programCode: main.programCode,
                    label: main.label,
                    programName: main.programName,
                    category: main.category,
                    duration: main.duration,
                    price: 0,
                    hosts: main.hosts,
                    secondAnimator: ensuredSecondLine.name,
                    pinataFiller: main.pinataFiller,
                    pinataMode: main.pinataMode,
                    pinataNumber: main.pinataNumber,
                    pinataFillerNumber: main.pinataFillerNumber,
                    clientPinataServicePrice: main.clientPinataServicePrice,
                    clientPinataServiceNote: main.clientPinataServiceNote,
                    costume: main.costume || null,
                    room: main.room,
                    notes: main.notes,
                    createdBy: main.createdBy,
                    status: main.status,
                    kidsCount: nullableBookingCount(main.kidsCount),
                    groupName: main.groupName || null,
                    extraData: {}
                });
            }
        }

        for (const activity of banquetActivities) {
            const ensuredActivityLine = await ensureBookingTimelineLine(client, activity, businessContext, {
                name: activity.lineName || activity.animatorName || null
            });
            if (!ensuredActivityLine) {
                await client.query('ROLLBACK');
                return res.status(400).json(bookingLineUnavailablePayload());
            }
            attachLinkedBookingTimelineIdentity(activity, businessContext, {
                ...ensuredActivityLine,
                source: 'multi_activity_line'
            });
            if (bookingRequiresSecondAnimatorLink(activity)) {
                const ensuredSecondLine = await ensureSecondAnimatorLineForBooking(client, activity, businessContext);
                if (!ensuredSecondLine) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ success: false, error: 'Другого ведучого для активності не знайдено серед активних аніматорів' });
                }
                activity.secondAnimator = ensuredSecondLine.name || activity.secondAnimator;
                activity.secondAnimatorLineId = ensuredSecondLine.lineId;
                activity.secondAnimatorLineName = ensuredSecondLine.name;
                const activityExtra = ensureBookingExtraDataObject(activity);
                activityExtra.bookingWorkspace = {
                    ...(activityExtra.bookingWorkspace || {}),
                    secondAnimator: activity.secondAnimator,
                    secondAnimatorLineId: ensuredSecondLine.lineId,
                    secondAnimatorLineName: ensuredSecondLine.name
                };
                activitySecondAnimatorLines.set(activity, ensuredSecondLine);
            }
        }

        const paidHosts = await extraHostService.prepareHosts(client, [main, ...banquetActivities], linked, businessContext);
        refreshMultiActivityPriceTotals([main, ...banquetActivities]);
        const lockTargets = [main, ...linked, ...banquetActivities];
        for (const [activity, ensuredSecondLine] of activitySecondAnimatorLines.entries()) {
            lockTargets.push({
                ...activity,
                lineId: ensuredSecondLine.lineId,
                lineName: ensuredSecondLine.name,
                price: 0
            });
        }
        await lockBookingConflictResources(client, lockTargets, businessContext);

        const conflict = await checkServerConflicts(client, main.date, main.lineId, main.time, main.duration || 0, null, businessContext);
        if (conflict.overlap) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                error: `Час зайнятий: ${conflict.conflictWith.label || conflict.conflictWith.program_code} о ${conflict.conflictWith.time}`
            });
        }

        const duplicate = await checkServerDuplicate(client, main.date, main.programId, main.time, main.duration || 0, null, businessContext);
        if (duplicate) {
            await client.query('ROLLBACK');
            return res.status(409).json({ success: false, error: 'Ця програма вже є в цей час' });
        }

        const roomConflict = await checkRoomConflict(
            client,
            main.date,
            main.room,
            main.time,
            main.duration || 0,
            bookingRoomConflictPolicyOptions(main),
            businessContext
        );
        if (roomConflict) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                error: `Кімната "${main.room}" зайнята: ${roomConflict.label || roomConflict.program_code} о ${roomConflict.time}`
            });
        }

        const teacherConflict = await validateEducationLessonTeacherConflict(client, main, businessContext);
        if (teacherConflict) {
            await client.query('ROLLBACK');
            return res.status(409).json({ success: false, error: teacherConflict.error, conflictBookingId: teacherConflict.conflict.id });
        }

        // CRM: resolve or create customer
        let customerId = main.customerId ? parseInt(main.customerId) : null;
        if (fullCreateSideEffectsAllowed() && main.customer && main.customer.name && !customerId) {
            const c = main.customer;
            if (!receipt && main.leadAction !== 'skip' && c.phone && c.phone.trim()) {
                const existing = await bookingCustomerByPhone(client, c, businessContext);
                if (existing.rows.length > 0) customerId = existing.rows[0].id;
            }
            if (!customerId) {
                const custResult = await client.query(
                    `INSERT INTO customers (business_context, name, phone, instagram, child_name, child_birthday, source)
                     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
                    [businessContext, c.name.trim(), c.phone || null, c.instagram || null, c.childName || null, c.childBirthday || null, normalizeCustomerSource(c.source)]
                );
                customerId = custResult.rows[0].id;
            }
        }
        if (fullCreateSideEffectsAllowed() && customerId) {
            const scopedCustomer = await client.query(
                "SELECT id FROM customers WHERE id = $1 AND COALESCE(business_context, 'event_genix') = $2 LIMIT 1",
                [customerId, businessContext]
            );
            if (!scopedCustomer.rows.length) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, error: 'Customer does not belong to this business context' });
            }
        }

        if (!main.id || !/^BK-\d{4}-\d{4,}$/.test(main.id)) {
            main.id = await generateBookingNumber(client);
        }

        party.setPartyMembership([main, ...banquetActivities], businessContext === 'event_genix' && !banquetContext && fullCreateSideEffectsAllowed());
        const mainInsert = await client.query(
            `INSERT INTO bookings (id, business_context, date, time, line_id, program_id, program_code, label, program_name, category, duration, price, hosts, second_animator, pinata_filler, pinata_mode, pinata_number, pinata_filler_number, client_pinata_service_price, client_pinata_service_note, costume, room, room_resource_id, notes, created_by, linked_to, status, kids_count, group_name, extra_data, skip_notification, customer_id, payment_method, banquet_guests, banquet_adults, banquet_tables, banquet_menu, stock_allocation)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35, $36, $37, $38::jsonb)
             RETURNING *`,
            [main.id, businessContext, main.date, main.time, main.lineId, main.programId, main.programCode, main.label, main.programName, main.category, main.duration, main.price, main.hosts, main.secondAnimator, main.pinataFiller, main.pinataMode, main.pinataNumber, main.pinataFillerNumber, main.clientPinataServicePrice, main.clientPinataServiceNote, main.costume || null, main.room, main.roomResourceId || null, main.notes, main.createdBy, null, main.status, nullableBookingCount(main.kidsCount), main.groupName || null, main.extraData ? JSON.stringify(main.extraData) : null, fullCreateSideEffectsAllowed() ? (main.skipNotification || false) : true, customerId, main.paymentMethod || null, nullableBookingCount(main.banquetGuests), nullableBookingCount(main.banquetAdults), nullableBookingCount(main.banquetTables), main.banquetMenu || null, parkFullCreateSideEffectsAllowed() ? 'true' : null]
        );
        await syncOffer(client, mainInsert.rows[0], req.user, main, mainSnapshot, businessContext);
        const managerDepositResult = fullCreateSideEffectsAllowed()
            ? await syncManagerDepositForBooking(client, main, mainInsert.rows[0], businessContext, req.user)
            : null;

        // v19.10: CRM aggregates now handled by DB trigger
        if (fullCreateSideEffectsAllowed() && customerId) {
            await client.query(
                `UPDATE customers SET
                    first_visit = LEAST(COALESCE(first_visit, $1::date), $1::date),
                    updated_at = NOW()
                 WHERE id = $2 AND COALESCE(business_context, 'event_genix') = $3`,
                [main.date, customerId, businessContext]
            );
        }

        if (fullCreateSideEffectsAllowed()) {
            await syncBookingLeadHandoff(client, main, customerId, businessContext, 'Lead booking handoff (create/full)');
            await recordLeadWrite(client, receipt, main.id, customerId);
        }

        const linkedRows = [];
        if (Array.isArray(linked)) {
            for (const lb of linked) {
                if (lb.programId === 'anim_extra') continue;
                lb.price = 0;
                attachLinkedBookingTimelineIdentity(lb, businessContext, {
                    lineId: lb.lineId,
                    name: lb.lineName || lb.secondAnimator || null,
                    source: 'linked_booking_line'
                });
                const lConflict = await checkServerConflicts(client, lb.date, lb.lineId, lb.time, lb.duration || 0, null, businessContext);
                if (lConflict.overlap) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({
                        success: false,
                        error: `Час зайнятий у пов'язаного аніматора: ${lConflict.conflictWith.label || lConflict.conflictWith.program_code}`
                    });
                }

                const lbId = await generateBookingNumber(client);
                const lbInsert = await client.query(
                    `INSERT INTO bookings (id, business_context, date, time, line_id, program_id, program_code, label, program_name, category, duration, price, hosts, second_animator, pinata_filler, pinata_mode, pinata_number, pinata_filler_number, client_pinata_service_price, client_pinata_service_note, costume, room, room_resource_id, notes, created_by, linked_to, status, kids_count, group_name, extra_data, skip_notification)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31)
                     RETURNING *`,
                    [lbId, businessContext, lb.date, lb.time, lb.lineId, lb.programId, lb.programCode, lb.label, lb.programName, lb.category, lb.duration, lb.price, lb.hosts, lb.secondAnimator, lb.pinataFiller, lb.pinataMode, lb.pinataNumber, lb.pinataFillerNumber, lb.clientPinataServicePrice, lb.clientPinataServiceNote, lb.costume || null, lb.room, lb.roomResourceId || null, lb.notes, lb.createdBy, main.id, lb.status, nullableBookingCount(lb.kidsCount), lb.groupName || main.groupName || null, bookingExtraDataSqlValue(lb), fullCreateSideEffectsAllowed() ? Boolean(lb.skipNotification) : true]
                );
                if (lbInsert.rows[0]) linkedRows.push(lbInsert.rows[0]);
            }
        }

        const activityRows = [];
        const banquetLinkRows = [];
        for (const activity of banquetActivities) {
            const activityConflict = await checkServerConflicts(client, activity.date, activity.lineId, activity.time, activity.duration || 0, null, businessContext);
            if (activityConflict.overlap) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false,
                    conflictBookingId: activityConflict.conflictWith.id,
                    error: `Час зайнятий для активності: ${activityConflict.conflictWith.label || activityConflict.conflictWith.program_code} о ${activityConflict.conflictWith.time}`
                });
            }

            const activityDuplicate = await checkServerDuplicate(client, activity.date, activity.programId, activity.time, activity.duration || 0, null, businessContext);
            if (activityDuplicate) {
                await client.query('ROLLBACK');
                return res.status(409).json({ success: false, conflictBookingId: activityDuplicate.id, error: `Активність вже є ${activity.date} о ${activity.time}` });
            }

            const activityRoomConflict = await checkRoomConflict(
                client,
                activity.date,
                activity.room,
                activity.time,
                activity.duration || 0,
                bookingRoomConflictPolicyOptions(activity, { excludeIds: [main.id] }),
                businessContext
            );
            if (activityRoomConflict) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false,
                    conflictBookingId: activityRoomConflict.id,
                    error: `Кімната "${activity.room}" зайнята для активності: ${activityRoomConflict.label || activityRoomConflict.program_code} о ${activityRoomConflict.time}`
                });
            }

            const activityTeacherConflict = await validateEducationLessonTeacherConflict(client, activity, businessContext);
            if (activityTeacherConflict) {
                await client.query('ROLLBACK');
                return res.status(409).json({ success: false, error: activityTeacherConflict.error, conflictBookingId: activityTeacherConflict.conflict.id });
            }

            activity.id = await generateBookingNumber(client);
            const activityInsert = await client.query(
                `INSERT INTO bookings (id, business_context, date, time, line_id, program_id, program_code, label, program_name, category, duration, price, hosts, second_animator, pinata_filler, pinata_mode, pinata_number, pinata_filler_number, client_pinata_service_price, client_pinata_service_note, costume, room, room_resource_id, notes, created_by, linked_to, status, kids_count, group_name, extra_data, skip_notification, customer_id, payment_method, banquet_guests, banquet_adults, banquet_tables, banquet_menu, stock_allocation)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35, $36, $37, $38::jsonb)
                 RETURNING *`,
                [activity.id, businessContext, activity.date, activity.time, activity.lineId, activity.programId, activity.programCode, activity.label, activity.programName, activity.category, activity.duration, activity.price || 0, activity.hosts, activity.secondAnimator, activity.pinataFiller, activity.pinataMode, activity.pinataNumber, activity.pinataFillerNumber, activity.clientPinataServicePrice, activity.clientPinataServiceNote, activity.costume || null, activity.room, activity.roomResourceId || null, activity.notes, activity.createdBy || main.createdBy, null, activity.status || main.status, nullableBookingCount(activity.kidsCount), activity.groupName || main.groupName || null, activity.extraData ? JSON.stringify(activity.extraData) : null, fullCreateSideEffectsAllowed() ? Boolean(activity.skipNotification) : true, customerId, activity.paymentMethod || main.paymentMethod || null, nullableBookingCount(activity.banquetGuests), nullableBookingCount(activity.banquetAdults), nullableBookingCount(activity.banquetTables), activity.banquetMenu || null, parkFullCreateSideEffectsAllowed() ? 'true' : null]
            );
            if (activityInsert.rows[0]) {
                await syncOffer(client, activityInsert.rows[0], req.user, activity, activitySnapshots.get(activity), businessContext);
                activityRows.push(activityInsert.rows[0]);
                const linkRow = await upsertBanquetLink(client, businessContext, main.id, activity.id, main.groupName || activity.groupName || null, req.user);
                if (linkRow) banquetLinkRows.push(linkRow);
            }
            const ensuredSecondActivityLine = activitySecondAnimatorLines.get(activity);
            if (ensuredSecondActivityLine) {
                const secondActivityConflict = await checkServerConflicts(client, activity.date, ensuredSecondActivityLine.lineId, activity.time, activity.duration || 0, null, businessContext);
                if (secondActivityConflict.overlap) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({
                        success: false,
                        conflictBookingId: secondActivityConflict.conflictWith.id,
                        error: `Другий ведучий зайнятий для активності: ${secondActivityConflict.conflictWith.label || secondActivityConflict.conflictWith.program_code} о ${secondActivityConflict.conflictWith.time}`
                    });
                }
                const secondActivityRow = await insertSecondAnimatorLinkedBooking(client, {
                    booking: {
                        ...activity,
                        createdBy: activity.createdBy || main.createdBy,
                        groupName: activity.groupName || main.groupName || null
                    },
                    businessContext,
                    mainBookingId: activity.id,
                    status: activity.status || main.status,
                    ensuredLine: ensuredSecondActivityLine
                });
                if (secondActivityRow) linkedRows.push(secondActivityRow);
            }
        }

        if (banquetActivities.length && target.promoCode !== undefined) {
            const owners = [mainInsert.rows[0], ...activityRows];
            const total = Math.round(owners.reduce((sum, row) => sum + Number(row.price || 0) * 100, 0)) / 100;
            for (const row of owners) {
                if (!row.extra_data?.multiActivity) continue;
                row.extra_data.multiActivity.totalPrice = total;
                await client.query("UPDATE bookings SET extra_data=jsonb_set(extra_data,'{multiActivity,totalPrice}',to_jsonb($1::numeric)) WHERE id=$2 AND business_context=$3",
                    [total, row.id, businessContext]);
            }
        }
        for (const [owner, host] of paidHosts) {
            const row = await extraHostService.saveHost(client, owner, host, businessContext);
            if (row) linkedRows.push(row);
        }
        const sharedRoomLinkRows = [];
        for (const rootRow of [mainInsert.rows[0], ...activityRows].filter(Boolean)) {
            const createdRoomLinks = await createSharedRoomActivityLinks(client, businessContext, rootRow, req.user);
            sharedRoomLinkRows.push(...createdRoomLinks);
        }

        const createdBanquetGroup = banquetContext?.mode === 'new'
            ? await createBanquetGroupInTransaction({
                db: client,
                primaryBooking: mainInsert.rows[0],
                businessContext,
                user: req.user,
                groupName: main.groupName,
                source: 'booking_create_full',
                meta: { creationContract: 'banquet_context_v1' },
                banquetContext,
                members: activityRows.map(row => ({ bookingId: row.id, role: 'activity' }))
            })
            : null;
        if (createdBanquetGroup?.groupRow) {
            await persistDerivedBookingSetMetadata(
                client,
                createdBanquetGroup.groupRow,
                businessContext,
                { source: 'booking_create_full' }
            );
        }

        await insertScopedHistory(client, 'create', main.createdBy || req.user?.username, main, businessContext);
        for (const activityRow of activityRows) {
            await insertScopedHistory(
                client,
                'create',
                activityRow.created_by || main.createdBy || req.user?.username,
                mapBookingRowWithVersion(activityRow),
                businessContext
            );
        }

        if (fullCreateSideEffectsAllowed()) {
            await syncBanquetActualMenuTask(client, mainInsert.rows[0], { businessContext, actor: req.user });
            for (const activityRow of activityRows) {
                await syncBanquetActualMenuTask(client, activityRow, { businessContext, actor: req.user });
            }
        }

        const createdRows = [mainInsert.rows[0], ...activityRows, ...linkedRows];
        await settleFees(client, createdRows.map(row => row.id), {
            visit: req.bookingVisit, rows: createdRows, financeLater: [mainInsert.rows[0], ...activityRows].map(row => row.id), user: req.user, businessContext
        });
        if (travelFee(mainInsert.rows[0])) main = withTravelFee(main, travelFee(mainInsert.rows[0]));
        if (parkFullCreateSideEffectsAllowed()) {
            const strictMainTicketFinance = bookingRequiresStrictFinanceSync(mainInsert.rows[0]);
            await syncBookingFinanceInTransaction(client, mainInsert.rows[0], {
                businessContext,
                createdBy: main.createdBy || req.user?.username,
                optional: !strictMainTicketFinance,
                label: strictMainTicketFinance
                    ? 'Admission ticket full-booking finance creation'
                    : 'Full-booking finance creation'
            });
            for (const activityRow of activityRows) {
                await syncBookingFinanceInTransaction(client, {
                    ...activityRow,
                    payment_method: activityRow.payment_method || main.paymentMethod || null
                }, {
                    businessContext,
                    createdBy: activityRow.created_by || main.createdBy || req.user?.username,
                    optional: !bookingRequiresStrictFinanceSync(activityRow),
                    label: 'Full-booking activity finance creation'
                });
            }
        }

        if (fullCreateSideEffectsAllowed() && main.status !== 'preliminary' && !main.skipNotification) {
            await queueBookingEventInTransaction(client, 'booking.created', {
                booking_id: main.id, business_context: businessContext, date: main.date, time: main.time, room: main.room,
                program_code: main.programCode, program_name: main.programName,
                status: main.status, price: main.price || 0,
                kids_count: main.kidsCount, created_by: main.createdBy,
                linked_count: linkedRows.length,
                activity_count: activityRows.length,
                banquet_link_count: banquetLinkRows.length,
                shared_room_link_count: sharedRoomLinkRows.length
            }, main.id, `booking_created_${main.id}`);
            for (const activityRow of activityRows) {
                if (activityRow.status === 'preliminary') continue;
                await queueBookingEventInTransaction(client, 'booking.created', {
                    booking_id: activityRow.id,
                    business_context: businessContext,
                    date: activityRow.date,
                    time: activityRow.time,
                    room: activityRow.room,
                    program_code: activityRow.program_code,
                    program_name: activityRow.program_name,
                    status: activityRow.status,
                    price: Number(activityRow.price || 0),
                    kids_count: activityRow.kids_count,
                    created_by: activityRow.created_by || main.createdBy,
                    linked_count: 0,
                    activity_count: 0,
                    banquet_parent_id: main.id,
                    banquet_link_count: 1,
                    shared_room_link_count: sharedRoomLinkRows.filter(link =>
                        String(link.booking_a_id) === String(activityRow.id) || String(link.booking_b_id) === String(activityRow.id)
                    ).length
                }, activityRow.id, `booking_created_${activityRow.id}`);
            }
        }

        for (const createdId of [main.id, ...linkedRows.map(row => row.id), ...activityRows.map(row => row.id)]) {
            await registerQaEntity(client, qaContext, 'booking', createdId, {
                businessContext,
                date: main.date,
                status: main.status || 'confirmed',
                source: 'bookings_full'
            });
        }
        if (createdBanquetGroup?.groupRow?.id) {
            await registerQaEntity(client, qaContext, 'banquet_group', createdBanquetGroup.groupRow.id, {
                businessContext,
                primaryBookingId: main.id,
                source: 'bookings_full'
            });
            for (const membership of [createdBanquetGroup.membershipRow, ...(createdBanquetGroup.memberRows || [])].filter(Boolean)) {
                await registerQaEntity(
                    client,
                    qaContext,
                    'banquet_membership',
                    `${membership.group_id}:${membership.booking_id}`,
                    { groupId: membership.group_id, bookingId: membership.booking_id, role: membership.role }
                );
            }
        }
        for (const link of [...banquetLinkRows, ...sharedRoomLinkRows].filter(row => row?.id)) {
            await registerQaEntity(client, qaContext, 'booking_banquet_link', String(link.id), {
                bookingAId: link.booking_a_id,
                bookingBId: link.booking_b_id,
                relationType: link.relation_type
            });
        }

        await settleVisits(client, { bookingIds: createdRows.map(row => row.id), rows: createdRows, user: req.user, businessContext });
        await commitBookingTransaction(client, 'booking create/full');

        const durableRows = await assertDurableCreatedBookings(
            client,
            [main.id, ...linkedRows.map(row => row.id), ...activityRows.map(row => row.id)],
            businessContext,
            'booking create/full'
        );
        const durableById = new Map(durableRows.map(row => [String(row.id), row]));

        // v12.6: skip_notification flag — suppress all notifications
        if (fullCreateSideEffectsAllowed() && main.status !== 'preliminary' && !main.skipNotification) {
            getLineName(main.lineId, main.date, businessContext).then(lineName => notifyTelegram('create', {
                ...main, program_code: main.programCode, program_name: main.programName,
                kids_count: main.kidsCount, created_by: main.createdBy
            }, { username: main.createdBy || req.user?.username, lineName, businessContext }))
                .catch(err => log.error(`Telegram notify failed (create/full): ${err.message}`));
        }

        // v8.3: Run automation rules (fire-and-forget after commit)
        if (fullCreateSideEffectsAllowed() && main.status !== 'preliminary' && !main.skipNotification) {
            for (const row of activityRows) {
                processBookingAutomation(mapBookingRowWithVersion(row))
                    .catch(err => log.error('Activity automation failed', err));
            }
            processBookingAutomation(main)
                .catch(err => log.error(`Automation failed (non-blocking): ${err.message}`));
        }

        const mainBooking = durableById.has(String(main.id))
            ? mapBookingRowWithVersion(durableById.get(String(main.id)))
            : (mainInsert.rows[0] ? mapBookingRowWithVersion(mainInsert.rows[0]) : { id: main.id });
        mainBooking.serverVerified = true;
        const linkedBookings = linkedRows.map(row => {
            const mapped = mapBookingRowWithVersion(durableById.get(String(row.id)) || row);
            mapped.serverVerified = true;
            return mapped;
        });
        const activityBookings = activityRows.map(row => {
            const mapped = mapBookingRowWithVersion(durableById.get(String(row.id)) || row);
            mapped.serverVerified = true;
            return mapped;
        });
        if (fullCreateSideEffectsAllowed()) {
            await reconcileBookingBanquetGroupsSafely(
                [
                    mainBooking.id || main.id,
                    ...(createdBanquetGroup ? [] : linkedBookings.map(item => item.id)),
                    ...(createdBanquetGroup ? [] : activityBookings.map(item => item.id))
                ],
                businessContext,
                req.user
            );
        }
        let allBookings = [mainBooking, ...linkedBookings, ...activityBookings];
        await Promise.all(allBookings.map(async booking => {
            booking.timelineProjection = await bookingDayProjectionStatus(client, {
                id: booking.id,
                date: booking.linkedTo ? (booking.date || main.date) : (main.date || booking.date),
                businessContext,
                user: req.user
            });
            if (booking.timelineProjection.visible === false) {
                log.warn(`Created linked booking ${booking.id} is not visible in same day timeline projection`, {
                    date: booking.timelineProjection.date,
                    businessContext: booking.timelineProjection.businessContext,
                    userId: req.user?.id || null
                });
            }
        }));
        if (timelineView === 'rooms') {
            allBookings = await attachRoomTimelineResourceResolution(client, allBookings, businessContext);
        }
        allBookings = projectCreatedBookingsForTimelineResponse(allBookings, timelineView);
        try {
            allBookings = await attachBanquetLinksToBookings(allBookings, businessContext);
        } catch (linkErr) {
            log.warn(`Created booking banquet link enrichment failed: ${linkErr.message}`);
        }
        const linkedIdSet = new Set(linkedRows.map(row => String(row.id)));
        const activityIdSet = new Set(activityRows.map(row => String(row.id)));
        const responseMainBooking = allBookings.find(item => String(item.id) === String(mainBooking.id)) || mainBooking;
        if (managerDepositResult?.projection) responseMainBooking.banquetDeposit = managerDepositResult.projection;
        const responseLinkedBookings = allBookings.filter(item => linkedIdSet.has(String(item.id)));
        const responseActivityBookings = allBookings.filter(item => activityIdSet.has(String(item.id)));

        // WebSocket: notify other clients
        allBookings.forEach(booking => {
            broadcastBookingEvent('booking:created', booking, req.user?.id?.toString(), { businessContext });
        });

        res.set('X-Timeline-View', timelineView);
        res.json({
            success: true,
            mainBooking: responseMainBooking,
            linkedBookings: responseLinkedBookings,
            activityBookings: responseActivityBookings,
            banquetLinks: mapBookingVisualLinkRowsForResponse(banquetLinkRows, main.id),
            banquetGroup: createdBanquetGroup ? {
                group: createdBanquetGroup.group,
                membership: createdBanquetGroup.membership,
                members: createdBanquetGroup.members
            } : null,
            sharedRoomLinks: mapBookingVisualLinkRowsForResponse(
                sharedRoomLinkRows,
                main.id,
                [main.id, ...activityRows.map(row => row.id)]
            ),
            allBookings,
            projection: {
                main: responseMainBooking.timelineProjection || null,
                bookings: allBookings.map(item => bookingTimelineProjectionContract(item))
            },
            serverVerified: true
        });
    } catch (err) {
        await client.query('ROLLBACK').catch(rbErr => log.error('Rollback failed (create/full)', rbErr));
        if (isAfishaSubstitutionConflict(err)) return res.status(409).json({ success:false, code:'AFISHA_SUBSTITUTION_CONFLICT',error:err.message });
        log.error('Error creating full booking', err);
        res.status(err.statusCode || err.status || 500).json({
            success: false,
            error: err.publicMessage || 'Internal server error',
            code: err.code || 'internal_error',
            details: err instanceof TrustedQaRunError ? qaPublicDetails(err.details) : (err.details || undefined),
            missingBookingIds: err.missingBookingIds || undefined
        });
    } finally {
        client.release();
    }
});

router.post('/:id/menu-workflow/finalize', requireAction('edit_booking'), async (req, res) => {
    const client = await pool.connect();
    try {
        const { id } = req.params;
        if (!validateId(id)) return res.status(400).json({ success: false, error: 'Invalid booking ID' });
        const businessContext = timelineContextFromRequest(req);
        if (!requireTimelineContext(req, res, businessContext)) return;
        if (!requireTimelineAction(req, res, businessContext, 'edit')) return;
        const body = req.body && typeof req.body === 'object' ? req.body : {};

        await client.query('BEGIN');
        const banquetMembership = await getBanquetMembershipForDelete(client, id, businessContext);
        const booking = await getScopedBookingById(client, id, businessContext, { forUpdate: true });
        if (!booking) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Booking not found' });
        }
        if (!canEditBooking(req.user, booking)) {
            await client.query('ROLLBACK');
            return sendBookingDenied(req, res, booking);
        }

        let extraData = {};
        if (booking.extra_data && typeof booking.extra_data === 'object' && !Array.isArray(booking.extra_data)) {
            extraData = { ...booking.extra_data };
        } else if (typeof booking.extra_data === 'string' && booking.extra_data.trim()) {
            extraData = JSON.parse(booking.extra_data);
        }
        const netBooking = { ...withoutTravelFee({ ...booking, extra_data: extraData }) };
        extraData = netBooking.extra_data;
        const actualPositions = await keepHiddenDishPrices(client, body.actualMenuPositions || body.actual_menu_positions
            || body.menuPositions || body.menu_positions || [], booking, { user: req.user, businessContext });
        const finalizeResult = buildFinalizedBanquetMenuPackage({
            booking: { ...netBooking, extraData },
            actualPositions,
            actor: req.user,
            now: new Date(),
            allowBelowMinimumException: body.allowBelowMinimumException === true || body.allow_below_minimum_exception === true,
            exceptionReason: body.exceptionReason || body.exception_reason || null
        });

        if (!finalizeResult.idempotent) {
            const positions = finalizeResult.bookingPackage.menuPositions;
            await assertMenuPortions(client, { positions, savedPositions: savedMenuPositions(booking), businessContext });
            assertWholeMenuTotal(finalizeResult.nextTotal, positions);
        }
        if (finalizeResult.idempotent) {
            await client.query('COMMIT');
            return res.json({
                success: true,
                idempotent: true,
                booking: mapBookingRowWithVersion(booking),
                calculation: { ...finalizeResult.calculation, finalTotal: Number(booking.price) }
            });
        }

        const nextExtraData = {
            ...extraData,
            bookingPackage: finalizeResult.bookingPackage
        };
        if (kitchenServingChanged(req.user, businessContext, extraData, nextExtraData)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ error: 'Час видачі може змінити лише менеджер.' });
        }
        const updateResult = await client.query(
            `UPDATE bookings
                SET price = $1,
                    extra_data = $2::jsonb,
                    updated_at = NOW()
              WHERE id = $3
                AND ${bookingContextSql('', '$4')}
              RETURNING *`,
            [finalizeResult.nextTotal, JSON.stringify(nextExtraData), id, businessContext]
        );
        const updatedBooking = updateResult.rows[0];
        if (!updatedBooking) {
            await client.query('ROLLBACK');
            return res.status(409).json({ success: false, code: 'MENU_WORKFLOW_FINALIZE_UPDATE_CONFLICT', error: 'Booking changed during menu finalization' });
        }

        if (booking.extra_data?.promotion || booking.discount_code_id) {
            // Only menu items changed. The original product amount is still
            // the eligible portion; the menu and extra host are never discounted.
            const offer = booking.extra_data?.promotion;
            try {
                Object.assign(updatedBooking, await require('../services/promotions').syncBookingPromo(client, {
                    row: updatedBooking, user: req.user, businessContext,
                    originalPrice: finalizeResult.nextTotal,
                    eligiblePrice: offer?.eligiblePrice ?? finalizeResult.bookingPackage.programBasePrice,
                    category: offer?.category || booking.category
                }));
            } catch (err) {
                if (String(err.code).startsWith('promo_')) {
                    err.statusCode = err.status;
                    err.publicMessage = err.message;
                }
                throw err;
            }
            finalizeResult.nextTotal = Number(updatedBooking.price);
            finalizeResult.calculation.finalTotal = finalizeResult.nextTotal;
        }
        await settleFees(client, [id], { rows: [updatedBooking], financeLater: [id], user: req.user, businessContext });
        if (travelFee(updatedBooking)) {
            finalizeResult.previousTotal = Number(booking.price);
            finalizeResult.nextTotal = Number(updatedBooking.price);
            finalizeResult.calculation.finalTotal = finalizeResult.nextTotal;
        }
        await syncBookingFinanceInTransaction(client, updatedBooking, {
            businessContext,
            createdBy: req.user?.username,
            previousBooking: booking,
            optional: false,
            label: 'Actual banquet menu finalization finance synchronization'
        });

        if (banquetMembership?.group_id && String(banquetMembership.group_status || 'active').trim().toLowerCase() === 'active') {
            await client.query(
                `UPDATE banquet_groups
                    SET updated_at = NOW(),
                        updated_by = $3
                  WHERE id = $1
                    AND ${bookingContextSql('', '$2')}`,
                [banquetMembership.group_id, businessContext, req.user?.username || null]
            );
        }

        await insertScopedHistory(client, 'booking_menu_actual_finalized', req.user?.username, {
            booking_id: id,
            group_id: banquetMembership?.group_id || null,
            previous_total: finalizeResult.previousTotal,
            next_total: finalizeResult.nextTotal,
            positions_subtotal: finalizeResult.calculation.positionsSubtotal,
            minimum_amount: finalizeResult.calculation.minimumAmount,
            adjustment_amount: finalizeResult.calculation.adjustmentAmount,
            billing_basis: finalizeResult.calculation.billingBasis,
            creator_exception: finalizeResult.workflow?.creatorException || null,
            menu_minimum_adjustment: finalizeResult.adjustment || null
        }, businessContext);
        await syncBanquetActualMenuTask(client, updatedBooking, { businessContext, actor: req.user });

        await client.query('COMMIT');
        const mapped = mapBookingRowWithVersion(updatedBooking);
        broadcastBookingEvent('booking:updated', mapped, req.user?.id?.toString(), {
            businessContext,
            previousBooking: mapBookingRowWithVersion(booking)
        });
        res.json({
            success: true,
            booking: mapped,
            calculation: finalizeResult.calculation,
            adjustment: finalizeResult.adjustment || null
        });
    } catch (err) {
        await client.query('ROLLBACK').catch(rbErr => log.error('Rollback failed (menu finalize)', rbErr));
        log.error('POST /bookings/:id/menu-workflow/finalize error', err);
        res.status(err.statusCode || err.status || 500).json({
            success: false,
            error: err.publicMessage || 'Failed to finalize actual menu',
            code: err.code || 'internal_error',
            details: err.details || undefined
        });
    } finally {
        client.release();
    }
});
// Soft delete or permanent delete — requires delete_booking permission
router.delete('/:id', requireAction('delete_booking'), async (req, res) => {
    const client = await pool.connect();
    try {
        const { id } = req.params;
        const permanent = req.query.permanent === 'true';
        if (!validateId(id)) { return res.status(400).json({ error: 'Invalid booking ID' }); }
        if (permanent && !requirePermanentBookingDelete(req, res)) return;
        const businessContext = timelineContextFromRequest(req);
        if (!requireTimelineContext(req, res, businessContext)) return;
        if (!requireTimelineAction(req, res, businessContext, 'delete')) return;

        await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');

        const banquetMembership = await getBanquetMembershipForDelete(client, id, businessContext);
        const booking = await getScopedBookingById(client, id, businessContext, { forUpdate: true });
        if (!booking) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Бронювання не знайдено' });
        }
        if (!canViewBooking(req.user, booking)) {
            await client.query('ROLLBACK');
            return sendBookingDenied(req, res, booking);
        }
        const suppressTrustedQaSideEffects = hasTrustedQaBookingMarker(booking);
        const activeBanquetMembership = banquetMembership
            && String(banquetMembership.group_status || 'active').trim().toLowerCase() === 'active';
        let banquetCancellationPreflight = null;
        if (activeBanquetMembership) {
            const memberRole = String(banquetMembership.role || '').trim().toLowerCase() || null;
            const isPrimaryMember = String(banquetMembership.primary_booking_id || '') === String(id)
                || memberRole === 'primary';
            const readiness = {
                operation: isPrimaryMember ? 'banquet_group_cancel' : 'banquet_activity_cancel',
                memberRole,
                groupId: banquetMembership.group_id || null,
                primaryBookingId: banquetMembership.primary_booking_id || null,
                affectedBookingIds: [id, banquetMembership.primary_booking_id].filter(Boolean),
                affectedDates: [booking.date].filter(Boolean)
            };
            await client.query('ROLLBACK');
            return res.status(409).json(routeRequiredPayload(
                readiness,
                'Active banquet members must be cancelled through the canonical banquet cancellation endpoint'
            ));
        }

        if (req.query.partyId !== undefined) {
            if (permanent) party.fail('Для всього свята доступне лише скасування.');
            return await changeEntireParty(client, req, res, booking, req.query.partyId, businessContext);
        }
        const action = permanent ? 'permanent_delete' : 'delete';
        await insertScopedHistory(client, action, req.user?.username, mapBookingRowWithVersion(booking), businessContext);
        if (booking.discount_code_id || booking.extra_data?.promotion) {
            await require('../services/promotions').cancelBookingPromo(client, { row: booking, businessContext });
        }

        if (permanent) {
            const journal = await client.query(
                'SELECT 1 FROM education_attendance WHERE booking_id = $1 AND business_context = $2 LIMIT 1',
                [id, businessContext]
            );
            if (journal.rowCount) {
                await client.query('ROLLBACK');
                return res.status(409).json({ success: false, error: 'Attendance history prevents permanent deletion of this lesson' });
            }
            await syncBanquetActualMenuTask(client, { ...booking, status: 'cancelled' }, { businessContext, actor: req.user, cancel: true });
            await syncBookingPreparationTasks(client, { ...booking, status: 'cancelled' }, { businessContext, actor: req.user });
            if (booking.stock_allocation && booking.status === 'confirmed') {
                // The same allocation trigger handles soft and permanent cancellation.
                await client.query(
                    `UPDATE bookings SET status = 'cancelled' WHERE id = $1 AND ${bookingContextSql('', '$2')}`,
                    [id, businessContext]
                );
            }
            const heirId = await shareVisitBeforeLeaving(client, null, id, businessContext, { deleted: true });
            await client.query(
                `DELETE FROM bookings WHERE (id = $1 OR linked_to = $1) AND ${bookingContextSql('', '$2')}`,
                [id, businessContext]
            );
            await settleFees(client, [heirId], { user: req.user, businessContext });
        } else {
            const cancelledRows = await client.query(
                `UPDATE bookings SET status = 'cancelled', updated_at = NOW()
                 WHERE (id = $1 OR linked_to = $1) AND ${bookingContextSql('', '$2')}
                 RETURNING *`,
                [id, businessContext]
            );
            for (const cancelledBooking of cancelledRows.rows || []) {
                await syncBanquetActualMenuTask(client, cancelledBooking, { businessContext, actor: req.user, cancel: true });
                await syncBookingPreparationTasks(client, cancelledBooking, { businessContext, actor: req.user });
            }
            if (banquetCancellationPreflight) {
                await cancelBanquetGroupAfterPrimaryCancellation(
                    client,
                    banquetCancellationPreflight,
                    businessContext,
                    req.user
                );
            } else {
                // Keep inactive/legacy banquet read models consistent for old detached members.
                const { membership } = await detachBanquetMembershipOnSoftDelete(client, id, businessContext, req.user) || {};
                await settleFees(client, [id, membership?.primary_booking_id], { user: req.user, businessContext });
            }
        }
        // v19.10: CRM aggregates now handled by DB trigger (trg_booking_customer_aggregates)

        // v19.10: Remove auto-recorded finance transaction inside transaction.
        // Only the booking price goes. Payments and expenses are real money and stay.
        if (!suppressTrustedQaSideEffects && parkSideEffectsAllowedForContext(businessContext) && booking.price > 0 && !booking.linked_to) {
            try {
                await client.query(
                    "DELETE FROM finance_transactions WHERE booking_id = $1 AND COALESCE(business_context, 'event_genix') = $2 AND type = 'income' AND certificate_id IS NULL",
                    [id, businessContext]
                );
            } catch (finErr) {
                log.warn(`Finance auto-delete failed (non-critical): ${finErr.message}`);
            }
        }

        if (!suppressTrustedQaSideEffects && !booking.linked_to) {
            if (businessContext === 'event_genix' && isStandaloneRoomBooking(booking)) {
                await syncRoomReminder(client, null, booking, req.user);
            }
            await syncBookingLeadStagesAfterChange(client, id, businessContext, req.user,
                permanent ? 'booking_permanent_delete' : 'booking_cancel');
        }

        await client.query('COMMIT');

        const notifyCancellation = !suppressTrustedQaSideEffects && sideEffectsAllowedForContext(businessContext)
            && booking.status === 'confirmed' && !booking.skip_notification && !booking.linked_to;
        if (notifyCancellation) {
            getLineName(booking.line_id, booking.date, businessContext).then(lineName =>
                notifyTelegram('delete', booking, { username: req.user?.username, lineName, businessContext }))
                .catch(err => log.error(`Telegram notify failed (delete): ${err.message}`));
        }

        // WebSocket: notify other clients
        broadcastBookingEvent('booking:deleted', booking, req.user?.id?.toString(), { businessContext });

        // v19.1: Publish to event queue
        if (notifyCancellation) {
            publishEvent('booking.cancelled', {
                booking_id: id,
                booking_number: booking.booking_number || booking.id,
                business_context: businessContext,
                date: booking.date,
                time: booking.time || '',
                room: booking.room,
                label: booking.label || booking.program_code || '',
                program_code: booking.program_code,
                permanent,
                cancelled_by: req.user?.username
            }, `booking_cancelled_${id}`);
        }

        res.json({ success: true, permanent });
    } catch (err) {
        await client.query('ROLLBACK').catch(rbErr => log.error('Rollback failed (delete)', rbErr));
        if (isBookingSubstitutionGuard(err)) return bookingSubstitutionConflict(res);
        if (isAfishaSubstitutionConflict(err)) return res.status(409).json({ success:false, code:'AFISHA_SUBSTITUTION_CONFLICT',error:err.message });
        log.error('Error deleting booking', err);
        if (isBookingCancellationConcurrencyError(err)) {
            return res.status(409).json({
                success: false,
                code: 'BOOKING_CANCELLATION_CONCURRENT_UPDATE',
                error: 'Скасування зупинено через одночасну зміну даних. Оновіть сторінку та повторіть дію.'
            });
        }
        res.status(err.status || 500).json({
            success: false,
            error: err.publicMessage || 'Internal server error',
            code: err.code || 'internal_error',
            details: err.details || undefined
        });
    } finally {
        client.release();
    }
});

// Update booking — requires edit_booking action permission
router.post('/:id/linked-atomic', requireAction('edit_booking'), async (req, res) => {
    const { id } = req.params;
    const body = req.body || {};
    if (!validateId(id)) return res.status(400).json({ error: 'Invalid booking ID' });
    if (body.main && typeof body.main !== 'object') return res.status(400).json({ error: 'Invalid main payload' });
    if (body.linked !== undefined && !Array.isArray(body.linked)) {
        return res.status(400).json({ error: 'Invalid linked payload' });
    }
    if (body.historyAction && !ATOMIC_LINKED_HISTORY_ACTIONS.has(body.historyAction)) {
        return res.status(400).json({ error: 'Invalid history action' });
    }
    const businessContext = timelineContextFromRequest(req);
    if (!requireTimelineContext(req, res, businessContext)) return;
    if (!requireTimelineAction(req, res, businessContext, 'edit')) return;

    const mainPatch = pickAtomicLinkedPatch(body.main || {});
    const linkedInput = Array.isArray(body.linked) ? body.linked : [];
    const linkedPatches = linkedInput.map(item => ({
        id: item && item.id,
        patch: pickAtomicLinkedPatch(item)
    }));

    const hasMainPatch = Object.keys(mainPatch).length > 0;
    const hasLinkedPatch = linkedPatches.some(item => Object.keys(item.patch).length > 0);
    if (!hasMainPatch && !hasLinkedPatch) {
        return res.status(400).json({ error: 'No atomic booking fields to update' });
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const banquetMembership = await getBanquetMembershipForDelete(client, id, businessContext);
        const oldMain = await getScopedBookingById(client, id, businessContext, { forUpdate: true });
        if (!oldMain) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Booking not found' });
        }
        if (!canEditBooking(req.user, oldMain)) {
            await client.query('ROLLBACK');
            return sendBookingDenied(req, res, oldMain);
        }
        if (oldMain.linked_to) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Atomic linked update must target the main booking' });
        }
        if (body.partyId !== undefined) {
            if (Object.keys(mainPatch).some(key => !['date', 'time'].includes(key)) || linkedInput.length) {
                party.fail('Під час перенесення свята можна змінювати лише час і дату.');
            }
            return await changeEntireParty(client, req, res, oldMain, body.partyId, businessContext, mainPatch);
        }
        const existingTicketSnapshot = readAdmissionTicketSnapshot(oldMain);
        const ticketPricingIdentityChanged = Object.prototype.hasOwnProperty.call(mainPatch, 'date')
            || Object.prototype.hasOwnProperty.call(mainPatch, 'room')
            || Object.prototype.hasOwnProperty.call(mainPatch, 'roomResourceId')
            || Object.prototype.hasOwnProperty.call(mainPatch, 'room_resource_id');
        const activeBanquetMembership = banquetMembership
            && String(banquetMembership.group_status || 'active').trim().toLowerCase() === 'active';
        if (activeBanquetMembership && ticketPricingIdentityChanged) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                code: 'BANQUET_PACKAGE_OWNER_REQUIRES_ATOMIC_ENDPOINT',
                error: 'Grouped booking date and room changes must use the atomic banquet booking-set endpoint',
                details: {
                    groupId: banquetMembership.group_id || null,
                    bookingId: id
                }
            });
        }
        if (existingTicketSnapshot?.kind === 'v3' && ticketPricingIdentityChanged) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                code: 'TICKET_FULL_EDIT_REQUIRED',
                error: 'Ticketed booking date or room must be changed through full edit with a new ticket quote'
            });
        }

        const linkedResult = await client.query(
            `SELECT * FROM bookings
              WHERE linked_to = $1
                AND ${bookingContextSql('', '$2')}
                AND ${bookingActiveStatusSql()}
              FOR UPDATE`,
            [id, businessContext]
        );
        const linkedRows = linkedResult.rows;
        const linkedById = new Map(linkedRows.map(row => [row.id, row]));
        const linkedPatchById = new Map();
        for (const item of linkedPatches) {
            if (!validateId(item.id) || !linkedById.has(item.id)) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Linked booking does not belong to the main booking' });
            }
            linkedPatchById.set(item.id, item.patch);
        }
        if (Object.prototype.hasOwnProperty.call(mainPatch, 'room')) {
            for (const row of linkedRows) {
                const patch = linkedPatchById.get(row.id) || {};
                if (!Object.prototype.hasOwnProperty.call(patch, 'room')) {
                    patch.room = mainPatch.room;
                    linkedPatchById.set(row.id, patch);
                }
            }
        }

        if (linkedRows.some(row => row.program_id === 'anim_extra' && (
            Number(mainPatch.duration ?? oldMain.duration) !== Number(oldMain.duration)
            || ['duration', 'line_id'].some(key => Object.hasOwn(linkedPatchById.get(row.id) || {}, key)
                && String(linkedPatchById.get(row.id)[key]) !== String(row[key]))))) {
            await client.query('ROLLBACK');
            return res.status(409).json({ success: false, code: 'EXTRA_HOST_FULL_EDIT_REQUIRED', error: 'Змініть тривалість або ведучого у формі бронювання для перерахунку вартості.' });
        }
        const mainTimeShapeChanged = ['date', 'time', 'duration'].some(field =>
            Object.prototype.hasOwnProperty.call(mainPatch, field)
        );
        if (mainTimeShapeChanged && linkedRows.length > 0) {
            const requiredLinkedFields = ['date', 'time', 'duration'].filter(field =>
                Object.prototype.hasOwnProperty.call(mainPatch, field)
            );
            const oldMainStart = timeToMinutes(oldMain.time);
            const newMainStart = Object.prototype.hasOwnProperty.call(mainPatch, 'time')
                ? timeToMinutes(mainPatch.time)
                : oldMainStart;
            const timeDelta = Number.isFinite(oldMainStart) && Number.isFinite(newMainStart)
                ? newMainStart - oldMainStart
                : 0;
            for (const row of linkedRows) {
                const patch = linkedPatchById.get(row.id) || {};
                for (const field of requiredLinkedFields) {
                    if (Object.prototype.hasOwnProperty.call(patch, field)) continue;
                    if (field === 'time') {
                        patch.time = minutesToTime(timeToMinutes(row.time) + timeDelta);
                    } else {
                        patch[field] = mainPatch[field];
                    }
                }
                linkedPatchById.set(row.id, patch);
            }
        }
        if (mainTimeShapeChanged && linkedRows.length > 0 && linkedPatchById.size !== linkedRows.length) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'All linked bookings must be included for time or duration changes' });
        }
        if (mainTimeShapeChanged && linkedRows.length > 0) {
            const requiredLinkedFields = ['date', 'time', 'duration'].filter(field =>
                Object.prototype.hasOwnProperty.call(mainPatch, field)
            );
            for (const row of linkedRows) {
                const patch = linkedPatchById.get(row.id) || {};
                const missingField = requiredLinkedFields.find(field =>
                    !Object.prototype.hasOwnProperty.call(patch, field)
                );
                if (missingField) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ error: `Linked booking ${row.id} is missing ${missingField}` });
                }
            }
        }

        const groupIds = [oldMain.id, ...linkedRows.map(row => row.id)];
        const mainCandidate = buildAtomicLinkedCandidate(oldMain, mainPatch);
        if (businessContext === 'event_genix' && isStandaloneRoomBooking(oldMain)) {
            const reservationError = await validateRoomReservation(client, { ...oldMain, ...mainCandidate }, oldMain);
            if (reservationError) {
                await client.query('ROLLBACK');
                return res.status(422).json(reservationError);
            }
        }
        const mainValidationError = validateAtomicLinkedCandidate(mainCandidate);
        if (mainValidationError) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: mainValidationError });
        }
        const mainWorkingHoursValidation = validateBookingWorkingHoursForWrite(mainCandidate, {
            existingBooking: oldMain,
            allowUnchangedLegacy: true,
            businessContext
        });
        if (!mainWorkingHoursValidation.valid) {
            await client.query('ROLLBACK');
            return sendBookingWorkingHoursError(res, mainWorkingHoursValidation);
        }
        if (hasMainPatch) {
            const roomResourceError = await validateBookingRoomResourceForWrite(client, mainCandidate, businessContext, {
                allowInactiveResourceId: oldMain.room_resource_id || null
            });
            if (roomResourceError) {
                await client.query('ROLLBACK');
                return res.status(roomResourceError.status).json(roomResourceError.body);
            }
            mainPatch.room = mainCandidate.room;
            mainPatch.room_resource_id = mainCandidate.roomResourceId || mainCandidate.room_resource_id || null;
        }

        const linkedCandidates = [];
        const allLinkedCandidates = [];
        for (const row of linkedRows) {
            const patch = linkedPatchById.get(row.id) || {};
            const candidate = buildAtomicLinkedCandidate(row, patch);
            allLinkedCandidates.push(candidate);
            const validationError = validateAtomicLinkedCandidate(candidate);
            if (validationError) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: validationError, conflictBookingId: row.id });
            }
            const workingHoursValidation = validateBookingWorkingHoursForWrite(candidate, {
                existingBooking: row,
                allowUnchangedLegacy: true,
                businessContext
            });
            if (!workingHoursValidation.valid) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    ...bookingWorkingHoursErrorPayload(workingHoursValidation),
                    conflictBookingId: row.id
                });
            }
            if (Object.keys(patch).length > 0) {
                const roomResourceError = await validateBookingRoomResourceForWrite(client, candidate, businessContext, {
                    allowInactiveResourceId: row.room_resource_id || null
                });
                if (roomResourceError) {
                    await client.query('ROLLBACK');
                    return res.status(roomResourceError.status).json(roomResourceError.body);
                }
                patch.room = candidate.room;
                patch.room_resource_id = candidate.roomResourceId || candidate.room_resource_id || null;
                linkedCandidates.push(candidate);
            }
        }

        await lockBookingConflictResources(
            client,
            [oldMain, mainCandidate, ...linkedRows, ...linkedCandidates],
            businessContext
        );

        const atomicCandidates = [mainCandidate, ...allLinkedCandidates];
        await attachAtomicBanquetConflictMetadata(client, atomicCandidates, businessContext);
        const internalRoomConflict = findRoomConflictAmongCandidates(atomicCandidates);
        if (internalRoomConflict) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                error: `Кімната зайнята: ${internalRoomConflict.conflict.label || internalRoomConflict.conflict.program_code || internalRoomConflict.conflict.id}`,
                conflictBookingId: internalRoomConflict.conflict.id
            });
        }

        const mainLineConflict = await findAtomicLineConflict(client, mainCandidate, groupIds);
        if (mainLineConflict) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                error: `Час зайнятий: ${mainLineConflict.label || mainLineConflict.program_code || mainLineConflict.id}`,
                conflictBookingId: mainLineConflict.id
            });
        }

        const mainRoomConflict = await findAtomicRoomConflict(client, mainCandidate, groupIds);
        if (mainRoomConflict) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                error: `Кімната зайнята: ${mainRoomConflict.label || mainRoomConflict.program_code || mainRoomConflict.id}`,
                conflictBookingId: mainRoomConflict.id
            });
        }

        for (const candidate of linkedCandidates) {
            const linkedLineConflict = await findAtomicLineConflict(client, candidate, groupIds);
            if (linkedLineConflict) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false,
                    error: `Час зайнятий у пов'язаного бронювання: ${linkedLineConflict.label || linkedLineConflict.program_code || linkedLineConflict.id}`,
                    conflictBookingId: linkedLineConflict.id
                });
            }
            const linkedRoomConflict = await findAtomicRoomConflict(client, candidate, groupIds);
            if (linkedRoomConflict) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false,
                    error: `Кімната зайнята у пов’язаного бронювання: ${linkedRoomConflict.label || linkedRoomConflict.program_code || linkedRoomConflict.id}`,
                    conflictBookingId: linkedRoomConflict.id
                });
            }
        }

        if (oldMain.category === 'graduation' && oldMain.extra_data && hasMainPatch) {
            const extra = graduationExtra(oldMain);
            const place = { date: mainPatch.date, time: mainPatch.time, room: mainPatch.room, roomResourceId: mainPatch.room_resource_id || undefined };
            if (!moveGraduationExtra(oldMain, extra, place)) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, error: 'Сегмент виходить за межі дня' });
            }
            mainPatch.extra_data = JSON.stringify(extra);
        }

        const savedMainRow = await updateAtomicLinkedBookingFields(client, id, mainPatch, businessContext);
        const savedLinkedRows = [];
        const updatedLinkedRows = [];
        for (const row of linkedRows) {
            const patch = linkedPatchById.get(row.id) || {};
            const savedRow = await updateAtomicLinkedBookingFields(client, row.id, patch, businessContext);
            if (savedRow) savedLinkedRows.push(savedRow);
            if (savedRow && Object.keys(patch).length > 0) updatedLinkedRows.push(savedRow);
        }

        if (body.historyAction) {
            await insertScopedHistory(client, body.historyAction, req.user?.username, body.historyData || {
                    bookingId: id,
                    main: body.main || {},
                    linked: linkedInput
                },
                businessContext
            );
        }

        if (savedMainRow && businessContext === 'event_genix' && isStandaloneRoomBooking(oldMain) && !hasTrustedQaBookingMarker(oldMain)) {
            await syncRoomReminder(client, savedMainRow, oldMain, req.user);
        }
        if (savedMainRow && !hasTrustedQaBookingMarker(oldMain) && businessContext === 'event_genix') {
            await syncBookingPreparationTasks(client, savedMainRow, { businessContext, actor: req.user, previous: oldMain });
            if (savedMainRow.extra_data?.bookingPackage?.menuWorkflow?.mode === 'actual') {
                await syncBanquetActualMenuTask(client, savedMainRow, { businessContext, actor: req.user });
            }
            if (savedMainRow.date !== oldMain.date) {
                await syncDepositEventDate(client, oldMain, savedMainRow, businessContext);
                await syncBookingFinanceInTransaction(client, savedMainRow, { businessContext, previousBooking: oldMain, createdBy: req.user.username, optional: false });
            }
        }
        await settleVisits(client, { bookingIds: [id, ...savedLinkedRows.map(row => row.id)], visit: req.bookingVisit,
            rows: [savedMainRow, ...savedLinkedRows], user: req.user, businessContext });
        const changeSummary = await bookingNotifications.queueChange(client, oldMain, savedMainRow, req.user);
        await client.query('COMMIT');

        const mainBooking = savedMainRow ? mapBookingRowWithVersion(savedMainRow) : mapBookingRowWithVersion(oldMain);
        const linkedBookings = savedLinkedRows.map(mapBookingRowWithVersion);

        broadcastBookingEvent('booking:updated', mainBooking, req.user?.id?.toString(), {
            businessContext,
            previousBooking: mapBookingRowWithVersion(oldMain)
        });
        for (const linkedRow of updatedLinkedRows) {
            const linkedBooking = mapBookingRowWithVersion(linkedRow);
            const previousLinked = linkedRows.find(row => String(row.id) === String(linkedRow.id));
            broadcastBookingEvent('booking:updated', linkedBooking, req.user?.id?.toString(), {
                businessContext,
                previousBooking: previousLinked ? mapBookingRowWithVersion(previousLinked) : null
            });
        }

        if (sideEffectsAllowedForContext(businessContext) && !oldMain.skip_notification && mainBooking.status === 'confirmed' && (changeSummary || businessContext !== DEFAULT_TIMELINE_CONTEXT)) {
            getLineName(mainBooking.lineId, mainBooking.date, businessContext).then(lineName => notifyTelegram('edit', {
                ...mainBooking,
                program_code: mainBooking.programCode,
                program_name: mainBooking.programName,
                kids_count: mainBooking.kidsCount,
                created_by: mainBooking.createdBy
            }, { changes: changeSummary, username: req.user?.username, bookingId: id, lineName, businessContext }))
                .catch(err => log.error(`Telegram notify failed (linked-atomic): ${err.message}`));
        }

        res.json({ success: true, booking: mainBooking, linkedBookings });
    } catch (err) {
        await client.query('ROLLBACK').catch(rbErr => log.error('Rollback failed (linked-atomic)', rbErr));
        if (isBookingSubstitutionGuard(err)) return bookingSubstitutionConflict(res);
        if (err.publicMessage) return res.status(err.status || 409).json({ success: false, error: err.publicMessage, code: err.code });
        log.error('Error updating linked booking group atomically', err);
        res.status(500).json({ error: 'Failed to update linked bookings atomically' });
    } finally {
        client.release();
    }
});

router.post('/:id/confirm', requireAction('edit_booking'), async (req, res) => {
    const { id } = req.params;
    if (!validateId(id)) return res.status(400).json({ success: false, error: 'Invalid booking id' });

    const source = normalizeConfirmationSource(req.body?.source);
    const note = normalizeConfirmationNote(req.body?.note);
    const actor = req.user || {};
    const userId = actorUserId(actor);
    const businessContext = timelineContextFromRequest(req);
    if (!requireTimelineContext(req, res, businessContext)) return;
    if (!requireTimelineAction(req, res, businessContext, 'edit')) return;
    const client = await pool.connect();
    let confirmedRow = null;
    let confirmedRows = [];

    try {
        await client.query('BEGIN');

        let banquetMembership = await getBanquetMembershipForDelete(client, id, businessContext);
        const current = await getScopedBookingById(client, id, businessContext, { forUpdate: true });
        if (!current) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Booking not found' });
        }
        if (!canEditBooking(req.user, current)) {
            await client.query('ROLLBACK');
            return sendBookingDenied(req, res, current);
        }
        if (!banquetMembership && current.linked_to) {
            banquetMembership = await getBanquetMembershipForDelete(
                client,
                current.linked_to,
                businessContext
            );
        }

        if (current.status === 'confirmed') {
            await client.query('COMMIT');
            return res.json({
                success: true,
                ok: true,
                booking: mapBookingRowWithVersion(current),
                action: { type: 'booking_confirmed', source, idempotent: true, durableMutation: false }
            });
        }
        if (
            banquetMembership
            && String(banquetMembership.group_status || 'active').trim().toLowerCase() === 'active'
        ) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                code: 'BANQUET_PACKAGE_OWNER_REQUIRES_ATOMIC_ENDPOINT',
                error: 'Grouped booking status must be changed through the atomic banquet booking-set endpoint',
                details: {
                    groupId: banquetMembership.group_id || null,
                    bookingId: current.linked_to || id
                }
            });
        }

        if (businessContext === 'event_genix') {
            await checkStoredChildCount(client, current);
            const reservationError = await validateRoomReservation(client, { ...current, status: 'confirmed' });
            if (reservationError) {
                await client.query('ROLLBACK');
                return res.status(422).json(reservationError);
            }
        }
        if (current.status !== 'preliminary') {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                error: 'Only preliminary bookings can be confirmed through this action',
                currentStatus: current.status || null
            });
        }

        const updateResult = await client.query(
            `UPDATE bookings
             SET status = 'confirmed',
                 confirmed_at = NOW(),
                 confirmed_by = $1,
                 confirmation_note = $2,
                 confirmation_source = $3,
                 updated_at = NOW()
             WHERE (id = $4 OR linked_to = $4)
               AND ${bookingContextSql('', '$5')}
               AND status = 'preliminary'
             RETURNING *`,
            [userId, note, source, id, businessContext]
        );

        confirmedRows = updateResult.rows;
        confirmedRow = updateResult.rows.find(row => row.id === id) || updateResult.rows[0];
        if (!confirmedRow) {
            await client.query('ROLLBACK');
            return res.status(500).json({ success: false, error: 'Booking confirmation did not update a row' });
        }

        await insertBookingConfirmationHistory(client, {
            booking: confirmedRow,
            actor,
            source,
            note,
            confirmedAt: confirmedRow.confirmed_at
        });
        await syncOffer(client, confirmedRow, req.user, null, null, businessContext);
        if (confirmedRow.extra_data?.bookingPackage?.menuWorkflow?.mode === 'actual') {
            await syncBanquetActualMenuTask(client, confirmedRow, { businessContext, actor });
        }
        await syncBookingStatusFinance(client, confirmedRow, {
            businessContext, actor,
            strictLabel: 'Admission ticket confirmation finance synchronization',
            label: 'Booking confirmation finance synchronization'
        });
        await announceFirstConfirmation(client, current, confirmedRow);
        await settleVisits(client, { bookingIds: confirmedRows.map(row => row.id), rows: [confirmedRow, ...confirmedRows], user: actor, businessContext });
        if (!confirmedRow.linked_to) {
            await syncBookingLeadStagesAfterChange(client, confirmedRow.id, businessContext, actor, 'booking_confirm');
        }

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(rbErr => log.error('Rollback failed (confirm)', rbErr));
        log.error('Error confirming booking', err);
        if (err.publicMessage) return res.status(err.statusCode || 422).json({ success: false, error: err.publicMessage, code: err.code });
        return res.status(500).json({ success: false, error: 'Failed to confirm booking' });
    } finally {
        client.release();
    }

    if (sideEffectsAllowedForContext(confirmedRow.business_context || DEFAULT_TIMELINE_CONTEXT)) {
        runBookingConfirmationSideEffects(confirmedRow, actor, source, confirmedRows);
    }
    res.json({
        success: true,
        ok: true,
        booking: mapBookingRowWithVersion(confirmedRow),
        action: { type: 'booking_confirmed', source, durableMutation: true },
        cascade: { confirmedCount: confirmedRows.length }
    });
});

router.post('/:id/preliminary', requireAction('edit_booking'), async (req, res) => {
    const { id } = req.params;
    if (!validateId(id)) return res.status(400).json({ success: false, error: 'Invalid booking id' });

    const source = normalizeConfirmationSource(req.body?.source);
    const note = normalizeConfirmationNote(req.body?.note);
    const actor = req.user || {};
    const businessContext = timelineContextFromRequest(req);
    if (!requireTimelineContext(req, res, businessContext)) return;
    if (!requireTimelineAction(req, res, businessContext, 'edit')) return;
    const client = await pool.connect();
    let preliminaryRow = null;
    let preliminaryRows = [];
    let previousStatus = 'confirmed';

    try {
        await client.query('BEGIN');

        let banquetMembership = await getBanquetMembershipForDelete(client, id, businessContext);
        const current = await getScopedBookingById(client, id, businessContext, { forUpdate: true });
        if (!current) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Booking not found' });
        }
        if (!canEditBooking(req.user, current)) {
            await client.query('ROLLBACK');
            return sendBookingDenied(req, res, current);
        }

        let rootBooking = current;
        if (current.linked_to) {
            rootBooking = await getScopedBookingById(client, current.linked_to, businessContext, { forUpdate: true });
            if (!rootBooking) {
                await client.query('ROLLBACK');
                return res.status(404).json({ success: false, error: 'Root booking not found' });
            }
            if (!canEditBooking(req.user, rootBooking)) {
                await client.query('ROLLBACK');
                return sendBookingDenied(req, res, rootBooking);
            }
            if (!banquetMembership) {
                banquetMembership = await getBanquetMembershipForDelete(
                    client,
                    rootBooking.id,
                    businessContext
                );
            }
        }

        const currentStatus = normalizeBookingStatus(current.status, 'confirmed');
        const rootStatus = normalizeBookingStatus(rootBooking.status, 'confirmed');
        previousStatus = rootStatus || currentStatus || 'confirmed';

        if (currentStatus === 'cancelled' || rootStatus === 'cancelled') {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                error: 'Cancelled bookings cannot be marked preliminary',
                currentStatus: currentStatus === 'cancelled' ? currentStatus : rootStatus || null
            });
        }
        const statusWouldChange = currentStatus !== 'preliminary' || rootStatus !== 'preliminary';
        if (
            statusWouldChange
            && banquetMembership
            && String(banquetMembership.group_status || 'active').trim().toLowerCase() === 'active'
        ) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                code: 'BANQUET_PACKAGE_OWNER_REQUIRES_ATOMIC_ENDPOINT',
                error: 'Grouped booking status must be changed through the atomic banquet booking-set endpoint',
                details: {
                    groupId: banquetMembership.group_id || null,
                    bookingId: rootBooking.id
                }
            });
        }

        const rootId = rootBooking.id;
        const updateResult = await client.query(
            `UPDATE bookings
             SET status = 'preliminary',
                 confirmed_at = NULL,
                 confirmed_by = NULL,
                 confirmation_note = NULL,
                 confirmation_source = NULL,
                 updated_at = NOW()
             WHERE (id = $1 OR linked_to = $1)
               AND ${bookingContextSql('', '$2')}
               AND ${bookingActiveStatusSql()}
               AND LOWER(COALESCE(NULLIF(BTRIM(status), ''), 'confirmed')) != 'preliminary'
             RETURNING *`,
            [rootId, businessContext]
        );

        preliminaryRows = updateResult.rows;
        preliminaryRow = updateResult.rows.find(row => row.id === rootId)
            || {
                ...rootBooking,
                status: 'preliminary',
                confirmed_at: null,
                confirmed_by: null,
                confirmation_note: null,
                confirmation_source: null
            };

        if (!preliminaryRows.length) {
            await client.query('COMMIT');
            return res.json({
                success: true,
                ok: true,
                booking: mapBookingRowWithVersion(preliminaryRow),
                action: { type: 'booking_marked_preliminary', source, idempotent: true, durableMutation: false },
                cascade: { markedPreliminaryCount: 0 }
            });
        }

        await insertBookingMarkedPreliminaryHistory(client, {
            booking: preliminaryRow,
            actor,
            source,
            note,
            previousStatus,
            changedAt: preliminaryRows[0]?.updated_at || preliminaryRow.updated_at
        });
        await bookingNotifications.queueChange(client, rootBooking, preliminaryRow, actor);
        await syncOffer(client, preliminaryRow, req.user, null, null, businessContext);
        if (preliminaryRow.extra_data?.bookingPackage?.menuWorkflow?.mode === 'actual') {
            await syncBanquetActualMenuTask(client, preliminaryRow, { businessContext, actor });
        }
        await syncBookingPreparationTasks(client, preliminaryRow, { businessContext, actor, previous: rootBooking });
        await syncBookingStatusFinance(client, preliminaryRow, {
            businessContext, actor,
            strictLabel: 'Admission ticket preliminary finance synchronization',
            label: 'Booking preliminary finance synchronization'
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(rbErr => log.error('Rollback failed (preliminary)', rbErr));
        log.error('Error marking booking preliminary', err);
        if (err.publicMessage) return res.status(err.statusCode || 422).json({ success: false, error: err.publicMessage, code: err.code });
        return res.status(500).json({ success: false, error: 'Failed to mark booking preliminary' });
    } finally {
        client.release();
    }

    if (sideEffectsAllowedForContext(preliminaryRow.business_context || DEFAULT_TIMELINE_CONTEXT)) {
        runBookingPreliminarySideEffects(preliminaryRow, actor, source, preliminaryRows, previousStatus);
    }
    res.json({
        success: true,
        ok: true,
        booking: mapBookingRowWithVersion(preliminaryRow),
        action: { type: 'booking_marked_preliminary', source, durableMutation: true },
        cascade: { markedPreliminaryCount: preliminaryRows.length }
    });
});

router.put('/:id', requireAction('edit_booking'), async (req, res) => {
    const { id } = req.params;
    const graduationEdit = Object.hasOwn(req.body, 'graduationEdit');
    let b = graduationEdit ? { updatedAt: req.body.updatedAt, updatedAtVersion: req.body.updatedAtVersion } : req.body;
    const clientUpdatedAt = b.updatedAt || null;
    const clientUpdatedAtVersion = b.updatedAtVersion || null;
    if (!validateId(id)) { return res.status(400).json({ error: 'Invalid booking ID' }); }
    const businessContext = timelineContextFromRequest(req);
    if (!requireTimelineContext(req, res, businessContext)) return;
    if (!requireTimelineAction(req, res, businessContext, 'edit')) return;
    if (rejectBookingWriteAliasConflict(res, b)) return;

    // v40: Merge missing fields from existing booking (before pool.connect to avoid leaks)
    const old = await getScopedBookingById(pool, id, businessContext).then(withoutTravelFee);
    if (!old) { return res.status(404).json({ error: 'Booking not found' }); }
    // The form shows the programme of a booking or its kitchen, not always both. What it did not show stays as saved.
    const shownParts = readShownParts(b.shownParts) || shownInOldForm(b);
    if (!graduationEdit) b = await keepHiddenSums(pool, b, old, { user: req.user, businessContext });
    const formPatch = withoutHiddenParts(old, b, shownParts);
    delete formPatch.shownParts;
    b = { ...formPatch, businessContext };
    if (!canEditBooking(req.user, old)) {
        return sendBookingDenied(req, res, old);
    }
    if (graduationEdit) {
        if (!clientUpdatedAtVersion && !clientUpdatedAt) return res.status(409).json({ error: 'Оновіть версію бронювання' });
        const input = graduationCardInput(old, req.body.graduationEdit, {
            canUseCustomers: () => pageCapabilityDecision(req.user, '/customers', 'GET').allowed
        });
        if (input.error) return res.status(input.status).json({ success: false, error: input.error });
        Object.assign(b, input.data);
    }
    if (rejectClientTicketSnapshotPayload(res, b)) return;
    if (wouldPersistAdmissionTicketsOnLinkedBooking(b, old)) {
        return sendTicketPackageOwnerRequired(res);
    }
    const activitySetGuard = await validateSingleBookingActivitySetUpdate({
        bookingId: id,
        extraData: b.extraData || b.extra_data,
        businessContext
    });
    if (!activitySetGuard.allowed) {
        return res.status(409).json({
            success: false,
            code: 'BANQUET_ACTIVITY_SET_REQUIRES_ATOMIC_ENDPOINT',
            error: 'Banquet activity membership must be changed through the atomic banquet booking-set endpoint',
            groupId: activitySetGuard.groupId,
            requestedActivityIds: activitySetGuard.requestedActivityIds,
            actualActivityIds: activitySetGuard.actualActivityIds
        });
    }
    if (!b.date) b.date = old.date;
    if (!b.time) b.time = old.time;
    if (b.lineId === undefined) b.lineId = old.line_id;
    if (b.duration === undefined) b.duration = old.duration;
    if (b.room === undefined) b.room = old.room;
    if (b.label === undefined) b.label = old.label;
    if (b.status === undefined) b.status = old.status;
    b.linkedTo = old.linked_to || null;
    if (b.price === undefined) b.price = old.price;
    if (b.programId === undefined) b.programId = old.program_id;
    if (b.category === undefined) b.category = old.category;
    if (b.hosts === undefined) b.hosts = old.hosts;
    if (b.secondAnimator === undefined) b.secondAnimator = old.second_animator;
    if (b.programCode === undefined) b.programCode = old.program_code;
    if (b.programName === undefined) b.programName = old.program_name;
    if (b.createdBy === undefined) b.createdBy = old.created_by;
    if (old.program_id === 'anim_extra' && old.linked_to) {
        return res.status(409).json({ error: 'Змінюйте додаткового ведучого в основній броні.' });
    }
    if (b.kidsCount === undefined) b.kidsCount = old.kids_count;
    if (b.costume === undefined) b.costume = old.costume;
    if (b.notes === undefined) b.notes = old.notes;
    if (b.groupName === undefined) b.groupName = old.group_name;
    if (b.paymentMethod === undefined) b.paymentMethod = old.payment_method;
    if (b.banquetGuests === undefined) b.banquetGuests = old.banquet_guests;
    if (b.banquetAdults === undefined) b.banquetAdults = old.banquet_adults;
    if (b.banquetTables === undefined) b.banquetTables = old.banquet_tables;
    if (b.banquetMenu === undefined) b.banquetMenu = old.banquet_menu;
    if (b.roomResourceId === undefined && b.room_resource_id === undefined) {
        b.roomResourceId = old.room_resource_id || null;
    }

    if (!validateDate(b.date)) { return res.status(400).json({ error: 'Invalid date format' }); }
    if (!validateTime(b.time)) { return res.status(400).json({ error: 'Invalid time format' }); }
    await hydrateBookingRoomFromTimelineResource(pool, b, businessContext);
    const roomResourceError = await validateBookingRoomResourceForWrite(pool, b, businessContext, {
        allowInactiveResourceId: old.room_resource_id || null
    });
    if (roomResourceError) return res.status(roomResourceError.status).json(roomResourceError.body);
    const roomError = requireBookingRoom(b);
    if (roomError) { return res.status(400).json({ error: roomError }); }
    const capacityError = await validateBookingTimelineResourceCapacity(pool, b, businessContext);
    if (capacityError) { return res.status(409).json({ success: false, error: capacityError.error, resource: capacityError.resource }); }
    const lessonDurationError = educationDurationError(b);
    if (lessonDurationError) return res.status(400).json({ error: lessonDurationError });
    const existingLessonDurationError = educationDurationError({ ...b, extraData: old.extra_data });
    if (existingLessonDurationError) return res.status(400).json({ error: existingLessonDurationError });
    const workingHoursDuration = parseInt(b.duration, 10) || 0;
    if (workingHoursDuration < 0 || workingHoursDuration > 1440) {
        return res.status(400).json({ error: 'Duration must be between 0 and 1440 minutes' });
    }
    b.duration = workingHoursDuration;
    if (rejectBookingOutsideWorkingHours(res, b, { existingBooking: old, allowUnchangedLegacy: true, businessContext })) return;

    const client = await pool.connect();
    try {

        // v19.14: Input length validation
        if (b.notes && b.notes.length > 2000) { return res.status(400).json({ error: 'Нотатки: макс. 2000 символів' }); }
        if (b.label && b.label.length > 200) { return res.status(400).json({ error: 'Назва: макс. 200 символів' }); }
        if (b.room && b.room.length > 100) { return res.status(400).json({ error: 'Кімната: макс. 100 символів' }); }
        if (b.groupName && b.groupName.length > 200) { return res.status(400).json({ error: 'Група: макс. 200 символів' }); }
        const dur = parseInt(b.duration) || 0;
        if (dur < 0 || dur > 1440) { return res.status(400).json({ error: 'Тривалість: 0-1440 хвилин' }); }
        // v38.5.0: Prevent bookings spanning midnight
        if (b.time && dur > 0) {
            const [_hh, _mm] = b.time.split(':').map(Number);
            if (_hh * 60 + _mm + dur > 1440) {
                return res.status(400).json({ error: `Бронювання не може перевищувати опівніч. Макс: ${1440 - _hh * 60 - _mm} хв` });
            }
        }
        normalizeBookingSecondAnimatorFields(b);

        await client.query('BEGIN');

        const banquetMembership = await getBanquetMembershipForDelete(client, id, businessContext);
        const lockedBooking = await getScopedBookingById(client, id, businessContext, { forUpdate: true });
        if (!lockedBooking) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Бронювання не знайдено' });
        }
        // The price is counted without the travel fee; settleFees puts the fee back before the finance step.
        const oldBooking = withoutTravelFee(lockedBooking);
        if (graduationEdit && (oldBooking.category !== 'graduation' || oldBooking.status === 'cancelled'
            || String(oldBooking.updated_at) !== String(old.updated_at))) {
            await client.query('ROLLBACK');
            return res.status(409).json({ success: false, error: 'Запис уже змінено. Оновіть бронювання.' });
        }
        if (graduationEdit && b.customerId !== undefined) {
            const active = await client.query(
                "SELECT id FROM customers WHERE id=$1 AND archived_at IS NULL AND COALESCE(business_context, 'event_genix')=$2 FOR SHARE",
                [b.customerId, businessContext]
            );
            if (!active.rowCount) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, error: 'Виберіть доступного клієнта цього бізнесу' });
            }
        }
        // Omitted pinata fields must come from the same locked row as the saved price.
        if (b.pinataMode === undefined) b.pinataMode = oldBooking.pinata_mode;
        if (b.pinataNumber === undefined) b.pinataNumber = oldBooking.pinata_number;
        if (b.pinataFillerNumber === undefined) b.pinataFillerNumber = oldBooking.pinata_filler_number;
        if (b.pinataFiller === undefined) b.pinataFiller = oldBooking.pinata_filler;
        if (b.clientPinataServicePrice === undefined) b.clientPinataServicePrice = oldBooking.client_pinata_service_price;
        if (b.clientPinataServiceNote === undefined) b.clientPinataServiceNote = oldBooking.client_pinata_service_note;
        const pinataFields = applyPinataNormalization(b);
        if (pinataFields.error) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: pinataFields.error });
        }
        const activeBanquetMembership = banquetMembership
            && String(banquetMembership.group_status || 'active').trim().toLowerCase() === 'active';
        if (activeBanquetMembership) {
            await client.query('ROLLBACK');
            const cancellationRequested = String(b.status || '').trim().toLowerCase() === 'cancelled';
            return res.status(409).json({
                success: false,
                code: cancellationRequested
                    ? 'BANQUET_CANCELLATION_REQUIRES_DELETE'
                    : 'BANQUET_PACKAGE_OWNER_REQUIRES_ATOMIC_ENDPOINT',
                error: cancellationRequested
                    ? 'Скасування активного банкетного бронювання виконується лише через canonical cancellation flow'
                    : 'Grouped package and ticket bookings must be changed through the atomic banquet booking-set endpoint',
                details: {
                    groupId: banquetMembership.group_id || null,
                    bookingId: id
                }
            });
        }
        if (wouldPersistAdmissionTicketsOnLinkedBooking(b, oldBooking)) {
            await client.query('ROLLBACK');
            return sendTicketPackageOwnerRequired(res);
        }
        await assertBookingLinkedParent(client, {
            childId: id,
            linkedTo: b.linkedTo,
            businessContext
        });
        mergeExistingExtraDataForBookingUpdate(b, oldBooking);
        if (businessContext === 'event_genix') {
            const reservationError = await validateRoomReservation(client, b, oldBooking);
            if (reservationError) {
                await client.query('ROLLBACK');
                return res.status(422).json(reservationError);
            }
        }
        const educationJournalError = await educationJournalChangeError(client, b, oldBooking, businessContext);
        if (educationJournalError) {
            await client.query('ROLLBACK');
            return res.status(educationJournalError.status).json(educationJournalError.body);
        }
        const educationGroupError = await educationGroupWriteError(client, b, businessContext, oldBooking);
        if (educationGroupError) {
            await client.query('ROLLBACK');
            return res.status(educationGroupError.status).json(educationGroupError.body);
        }
        const ticketResolution = await quoteShownTickets(b, oldBooking, shownParts, () => resolveAndApplyAdmissionTicketQuote({
            queryable: client,
            businessContext,
            booking: b,
            existingBooking: oldBooking,
            newBanquetFlow: false
        }));
        await lockBookingConflictResources(client, [oldBooking, b], businessContext);
        if (!b.linkedTo || graduationEdit) {
            // v19.13: Skip conflict checks if date/time/line/duration unchanged
            const timeSlotChanged = oldBooking.date !== b.date || oldBooking.time !== b.time
                || oldBooking.line_id !== b.lineId || (oldBooking.duration || 0) !== (b.duration || 0);
            const roomChanged = oldBooking.room !== b.room || timeSlotChanged
                || (graduationEdit && b.roomResourceId !== oldBooking.room_resource_id);

            if (timeSlotChanged) {
                const conflict = await checkServerConflicts(client, b.date, b.lineId, b.time, b.duration || 0, id, businessContext);
                if (conflict.overlap) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({
                        success: false,
                        error: `Час зайнятий: ${conflict.conflictWith.label || conflict.conflictWith.program_code} о ${conflict.conflictWith.time}`
                    });
                }
            }

            if (roomChanged && b.room && b.room !== 'Інше') {
                // v12.6: Exclude linked bookings of this booking from room conflict check
                const linkedIds = await client.query(
                    `SELECT id FROM bookings WHERE linked_to = $1 AND ${bookingContextSql('', '$2')}`,
                    [id, businessContext]
                );
                const excludeIds = [id, ...linkedIds.rows.map(r => r.id)];
                const roomConflict = await checkRoomConflict(
                    client,
                    b.date,
                    b.room,
                    b.time,
                    b.duration || 0,
                    bookingRoomConflictPolicyOptions(b, { excludeIds }),
                    businessContext
                );
                if (roomConflict) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({
                        success: false,
                        error: `Кімната "${b.room}" зайнята: ${roomConflict.label || roomConflict.program_code} о ${roomConflict.time}`
                    });
                }
            }

            if (String(b.status || oldBooking.status || '').toLowerCase() !== 'cancelled') {
                const teacherExcludeRows = await client.query(
                    `SELECT id FROM bookings WHERE linked_to = $1 AND ${bookingContextSql('', '$2')}`,
                    [id, businessContext]
                );
                const teacherConflict = await validateEducationLessonTeacherConflict(
                    client,
                    b,
                    businessContext,
                    [id, ...teacherExcludeRows.rows.map(r => r.id)]
                );
                if (teacherConflict) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({ success: false, error: teacherConflict.error, conflictBookingId: teacherConflict.conflict.id });
                }
            }
        }

        // Primary animator occupancy is represented by line_id. Do not use
        // bookings.hosts here: in this CRM it is the host count from product
        // setup, so treating hosts=1 as staff id 1 creates false conflicts.

        // v38.5.0: Status whitelist — prevent invalid status values and transitions
        const VALID_STATUSES = ['confirmed', 'preliminary', 'cancelled'];
        const newStatus = VALID_STATUSES.includes(b.status) ? b.status : (oldBooking.status || 'confirmed');
        // Prevent cancelled → confirmed/preliminary (must create new booking)
        if (oldBooking.status === 'cancelled' && newStatus !== 'cancelled') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                code: 'cancelled_booking_cannot_be_restored',
                currentStatus: 'cancelled',
                error: 'Скасоване бронювання не можна відновити. Створіть нове.'
            });
        }

        // CRM: resolve customer_id for update
        const customerIdProvided = Object.prototype.hasOwnProperty.call(b, 'customerId')
            || Object.prototype.hasOwnProperty.call(b, 'customer_id');
        const rawCustomerId = Object.prototype.hasOwnProperty.call(b, 'customerId') ? b.customerId : b.customer_id;
        let providedCustomerId = null;
        if (customerIdProvided) {
            const rawText = rawCustomerId === null || rawCustomerId === undefined ? '' : String(rawCustomerId).trim();
            if (rawCustomerId === null) {
                providedCustomerId = null;
            } else if (!rawText) {
                providedCustomerId = oldBooking.customer_id || null;
            } else {
                providedCustomerId = parseInt(rawText, 10);
                if (!Number.isFinite(providedCustomerId)) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ success: false, error: 'Invalid customerId' });
                }
            }
        }
        let updateCustomerId = sideEffectsAllowedForContext(businessContext)
            ? (customerIdProvided
                ? providedCustomerId
                : (b.customer && b.customer.name ? null : (oldBooking.customer_id || null)))
            : null;
        if (sideEffectsAllowedForContext(businessContext) && !updateCustomerId && b.customer && b.customer.name) {
            const c = b.customer;
            if (c.phone && c.phone.trim()) {
                const existing = await bookingCustomerByPhone(client, c, businessContext);
                if (existing.rows.length > 0) {
                    updateCustomerId = existing.rows[0].id;
                }
            }
            if (!updateCustomerId) {
                const custResult = await client.query(
                    `INSERT INTO customers (business_context, name, phone, instagram, child_name, child_birthday, source)
                     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
                    [businessContext, c.name.trim(), c.phone || null, c.instagram || null, c.childName || null, c.childBirthday || null, normalizeCustomerSource(c.source)]
                );
                updateCustomerId = custResult.rows[0].id;
            }
        }
        if (updateCustomerId) {
            const scopedCustomer = await client.query(
                "SELECT id FROM customers WHERE id = $1 AND COALESCE(business_context, 'event_genix') = $2 LIMIT 1",
                [updateCustomerId, businessContext]
            );
            if (!scopedCustomer.rows.length) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, error: 'Customer does not belong to this business context' });
            }
        }
        b.customerId = updateCustomerId;

        sanitizeOffer(ensureBookingExtraDataObject(b), oldBooking, b.programId);
        // A client-supplied pinata service is priced independently of the catalog.
        // Its normalized amount replaces any earlier base, even if it equals the previous gross.
        const pinataServicePriced = pinataFields.pinataMode === 'client' || (pinataFields.pinataMode === 'none'
            && (b.category === 'pinata' || String(b.programId || '').startsWith('pinata')));
        if (pinataServicePriced && (b.extraData.bookingPackage || b.extraData.booking_package || b.programBasePrice != null)) {
            b.programBasePrice = b.price;
        }
        const priceProgramme = () => applyEffectiveBookingPrice(client, b, { businessContext, existingBooking: oldBooking });
        const pricePackage = () => applyBookingPackageEntryCharge(client, b, {
            businessContext,
            previousBooking: oldBooking,
            savedDeposit: sent => depositOfSavedBooking(client, id, businessContext, { user: req.user, sent }),
            preserveNoTicketPackage: ticketResolution.preserveNoTicketPackage === true,
            menuWorkflowActor: req.user
        });
        const hidden = hiddenParts(oldBooking, shownParts);
        const partlyShown = hidden.programme || hidden.kitchen;
        let priceSnapshot;
        if (partlyShown) {
            priceSnapshot = await priceShownParts(b, oldBooking, formPatch, shownParts, { priceProgramme, pricePackage });
        } else {
            priceSnapshot = await priceProgramme();
            await pricePackage();
        }
        if (!oldBooking.linked_to && businessContext === DEFAULT_TIMELINE_CONTEXT) {
            if (!partlyShown && !priceSnapshot && !pinataServicePriced && oldBooking.extra_data?.extraHost && b.programId === oldBooking.program_id
                && Number(b.price) === Number(oldBooking.price) && !b.extraData?.bookingPackage) {
                b.price = Number(oldBooking.price) - Number(oldBooking.extra_data.extraHost.amount);
            }
            await extraHostService.editHost(client, b, oldBooking, businessContext, ensureParkAnimatorLine);
        }
        if (graduationEdit && (Number(b.price) !== Number(oldBooking.price) || b.category !== oldBooking.category
            || Number(b.duration) !== Number(oldBooking.duration) || b.lineId !== oldBooking.line_id)) {
            await client.query('ROLLBACK');
            return res.status(409).json({ success: false, error: 'Потрібна окрема перевірка умов випускного' });
        }
        // The graduation card saves only what was changed in it: no default in an empty field, no new banquet terms.
        if (graduationEdit) b.pinataMode = oldBooking.pinata_mode;
        if (priceSnapshot) priceSnapshot.finalPrice = b.price;
        else if (hidden.programme && b.extraData?.priceSnapshot) b.extraData.priceSnapshot.finalPrice = b.price;
        if (!graduationEdit) await snapshotBanquetTermsForBooking(client, b);
        const updateExtraDataSql = bookingExtraDataSqlValue(b);
        if (kitchenServingChanged(req.user, businessContext, oldBooking.extra_data, updateExtraDataSql)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ error: 'Час видачі може змінити лише менеджер.' });
        }

        let ensuredSecondAnimatorLineForUpdate = null;
        if (!b.linkedTo && bookingRequiresSecondAnimatorLink(b)) {
            ensuredSecondAnimatorLineForUpdate = await ensureSecondAnimatorLineForBooking(client, b, businessContext);
            if (!ensuredSecondAnimatorLineForUpdate) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, error: 'Другого ведучого не знайдено серед активних аніматорів' });
            }
            if (String(ensuredSecondAnimatorLineForUpdate.lineId) === String(b.lineId)) {
                await client.query('ROLLBACK');
                return res.status(409).json({ success: false, error: 'Другий ведучий не може бути на тій самій лінії, що й основний аніматор' });
            }
            b.secondAnimator = ensuredSecondAnimatorLineForUpdate.name;
        }

        let updateResult;
        if (clientUpdatedAtVersion || clientUpdatedAt) {
            // Optimistic locking: check updated_at matches client's version
            // Use date_trunc('milliseconds', ...) because JS Date has only ms precision
            updateResult = await client.query(
                `UPDATE bookings SET date=$1, time=$2, line_id=$3, program_id=$4, program_code=$5,
                 label=$6, program_name=$7, category=$8, duration=$9, price=$10, hosts=$11,
                 second_animator=$12, pinata_filler=$13, costume=$14, room=$15, notes=$16, created_by=$17,
                 room_resource_id=$37,
                 linked_to=$18, status=$19, kids_count=$20, group_name=$21, extra_data=$22, customer_id=$25,
                 payment_method=$26, pinata_mode=$27, client_pinata_service_price=$28,
                 client_pinata_service_note=$29, pinata_number=$30, pinata_filler_number=$31,
                 banquet_guests=$32, banquet_adults=$33, banquet_tables=$34, banquet_menu=$35
                 WHERE id=$23
                   AND ${bookingContextSql('', '$36')}
                   AND ${clientUpdatedAtVersion
        ? `to_char(date_trunc('milliseconds', updated_at), 'YYYY-MM-DD HH24:MI:SS.MS') = $24`
        : `date_trunc('milliseconds', updated_at) = date_trunc('milliseconds', $24::timestamp)`}
                   RETURNING *, to_char(date_trunc('milliseconds', updated_at), 'YYYY-MM-DD HH24:MI:SS.MS') AS updated_at_version_token`,
                [b.date, b.time, b.lineId, b.programId, b.programCode, b.label, b.programName,
                 b.category, b.duration, b.price, b.hosts, b.secondAnimator, b.pinataFiller,
                 b.costume || null, b.room, b.notes, b.createdBy, b.linkedTo, newStatus,
                 nullableBookingCount(b.kidsCount), b.groupName || null, updateExtraDataSql,
                 id, clientUpdatedAtVersion || clientUpdatedAt, updateCustomerId, b.paymentMethod || null, b.pinataMode,
                 b.clientPinataServicePrice, b.clientPinataServiceNote, b.pinataNumber, b.pinataFillerNumber,
                 nullableBookingCount(b.banquetGuests), nullableBookingCount(b.banquetAdults), nullableBookingCount(b.banquetTables), b.banquetMenu || null, businessContext,
                 b.roomResourceId || b.room_resource_id || null]
            );
        } else {
            // Legacy: no optimistic locking (backward compatibility)
            updateResult = await client.query(
                `UPDATE bookings SET date=$1, time=$2, line_id=$3, program_id=$4, program_code=$5,
                 label=$6, program_name=$7, category=$8, duration=$9, price=$10, hosts=$11,
                 second_animator=$12, pinata_filler=$13, costume=$14, room=$15, notes=$16, created_by=$17,
                 room_resource_id=$36,
                 linked_to=$18, status=$19, kids_count=$20, group_name=$21, extra_data=$22, customer_id=$24,
                 payment_method=$25, pinata_mode=$26, client_pinata_service_price=$27,
                 client_pinata_service_note=$28, pinata_number=$29, pinata_filler_number=$30,
                 banquet_guests=$31, banquet_adults=$32, banquet_tables=$33, banquet_menu=$34
                 WHERE id=$23 AND ${bookingContextSql('', '$35')}
                 RETURNING *`,
                [b.date, b.time, b.lineId, b.programId, b.programCode, b.label, b.programName,
                 b.category, b.duration, b.price, b.hosts, b.secondAnimator, b.pinataFiller,
                 b.costume || null, b.room, b.notes, b.createdBy, b.linkedTo, newStatus,
                 nullableBookingCount(b.kidsCount), b.groupName || null, updateExtraDataSql, id, updateCustomerId,
                 b.paymentMethod || null, b.pinataMode, b.clientPinataServicePrice, b.clientPinataServiceNote,
                 b.pinataNumber, b.pinataFillerNumber, nullableBookingCount(b.banquetGuests), nullableBookingCount(b.banquetAdults), nullableBookingCount(b.banquetTables), b.banquetMenu || null, businessContext,
                 b.roomResourceId || b.room_resource_id || null]
            );
        }

        // Optimistic locking: conflict detected (0 rows updated)
        if (updateResult.rowCount === 0) {
            const currentResult = await client.query(
                `SELECT *, to_char(date_trunc('milliseconds', updated_at), 'YYYY-MM-DD HH24:MI:SS.MS') AS updated_at_version_token
                   FROM bookings WHERE id = $1 AND ${bookingContextSql('', '$2')}`,
                [id, businessContext]
            );
            await client.query('ROLLBACK');

            if (currentResult.rows.length === 0) {
                return res.status(404).json({ error: 'Бронювання не знайдено' });
            }

            const currentBooking = mapBookingRowWithVersion(currentResult.rows[0]);
            return res.status(409).json({
                success: false,
                error: 'Бронювання було змінено іншим користувачем',
                conflict: true,
                currentData: currentBooking
            });
        }

        const catalogSnapshot = priceSnapshot || (hidden.programme && await hiddenProgrammeSnapshot(client, oldBooking, businessContext));
        await syncOffer(client, updateResult.rows[0], req.user, b, catalogSnapshot, businessContext);
        await syncBanquetActualMenuTask(client, updateResult.rows[0], { businessContext, actor: req.user });
        await syncBookingPreparationTasks(client, updateResult.rows[0], { businessContext, actor: req.user, previous: oldBooking });
        if (readAdmissionTicketSnapshot(updateResult.rows[0])?.kind === 'v3') {
            const ticketMembership = await client.query(
                `SELECT group_id
                 FROM banquet_group_bookings
                 WHERE booking_id = $1
                   AND business_context = $2
                 LIMIT 1`,
                [id, businessContext]
            );
            if (ticketMembership.rows[0]?.group_id) {
                await lockAndResolveGroupTicketOwner(client, {
                    groupId: ticketMembership.rows[0].group_id,
                    businessContext,
                    preferredBookingId: id,
                    actor: req.user?.username
                });
            }
        }
        const managerDepositResult = await syncManagerDepositForBooking(client, b, updateResult.rows[0], businessContext, req.user);
        if (!managerDepositResult) await syncDepositEventDate(client, oldBooking, updateResult.rows[0], businessContext);

        // v8.7: Sync linked bookings when secondAnimator changes
        if (!b.linkedTo) {
            const linkedResult = await client.query(
                `SELECT id, line_id, second_animator, program_id, price
                   FROM bookings
                  WHERE linked_to = $1 AND program_id IS DISTINCT FROM 'anim_extra' AND ${bookingContextSql('', '$2')} AND ${bookingActiveStatusSql()}`,
                [id, businessContext]
            );
            const oldSecond = String(oldBooking.second_animator || '').trim();
            const newSecond = bookingSecondAnimatorName(b);
            const secondChanged = (oldSecond || '') !== (newSecond || '');
            const shouldHaveSecondLink = bookingRequiresSecondAnimatorLink(b);
            const secondLinks = linkedResult.rows.filter(link => link.second_animator && oldSecond
                && String(link.second_animator).trim() === oldSecond);
            if (!secondChanged && shouldHaveSecondLink && secondLinks.length &&
                (oldBooking.time !== b.time || oldBooking.date !== b.date || oldBooking.duration !== b.duration)) {
                const lineId = ensuredSecondAnimatorLineForUpdate.lineId;
                await lockBookingConflictResources(client, [{ ...b, lineId }], businessContext);
                const busy = await checkServerConflicts(client, b.date, lineId, b.time, b.duration, secondLinks.map(row => row.id), businessContext);
                if (busy.overlap) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({ error: 'Другий ведучий уже зайнятий у цей час.' });
                }
            }

            const ensureSecondAnimatorLinkedBooking = async () => {
                const ensuredLine = ensuredSecondAnimatorLineForUpdate
                    || await ensureSecondAnimatorLineForBooking(client, b, businessContext);
                if (!ensuredLine) {
                    const err = new Error('Другого ведучого не знайдено серед активних аніматорів');
                    err.statusCode = 400;
                    err.publicMessage = err.message;
                    throw err;
                }
                if (String(ensuredLine.lineId) === String(b.lineId)) {
                    const err = new Error('Другий ведучий не може бути на тій самій лінії, що й основний аніматор');
                    err.statusCode = 409;
                    err.publicMessage = err.message;
                    throw err;
                }
                await lockBookingConflictResources(client, [{ ...b, lineId: ensuredLine.lineId }], businessContext);
                const secondConflict = await checkServerConflicts(
                    client,
                    b.date,
                    ensuredLine.lineId,
                    b.time,
                    b.duration || 0,
                    id,
                    businessContext
                );
                if (secondConflict.overlap) {
                    const err = new Error(`Час зайнятий у другого ведучого: ${secondConflict.conflictWith.label || secondConflict.conflictWith.program_code}`);
                    err.statusCode = 409;
                    err.publicMessage = err.message;
                    throw err;
                }
                await insertSecondAnimatorLinkedBooking(client, {
                    booking: b,
                    businessContext,
                    mainBookingId: id,
                    status: newStatus,
                    ensuredLine
                });
            };

            if (secondChanged) {
                // Only replace the previous second animator. Other linked services are independent.
                for (const linked of secondLinks) {
                    await client.query(
                        `DELETE FROM bookings WHERE id = $1 AND ${bookingContextSql('', '$2')}`,
                        [linked.id, businessContext]
                    );
                }
                // Create new linked booking if secondAnimator is set
                if (shouldHaveSecondLink) await ensureSecondAnimatorLinkedBooking();
            } else if (secondLinks.length > 0) {
                // No change in secondAnimator — cascade basic fields to existing linked
                for (const linked of graduationEdit ? secondLinks : linkedResult.rows) {
                    await client.query(
                        `UPDATE bookings SET date=$1, time=$2, duration=$3, status=$4, room=$5,
                         pinata_filler=$6, pinata_mode=$7, client_pinata_service_price=$8,
                         client_pinata_service_note=$9, pinata_number=$10, pinata_filler_number=$11,
                         room_resource_id=$14,
                           updated_at=NOW() WHERE id=$12 AND ${bookingContextSql('', '$13')} AND ${bookingActiveStatusSql()}`,
                        [b.date, b.time, b.duration, newStatus, b.room, b.pinataFiller, b.pinataMode,
                         b.clientPinataServicePrice, b.clientPinataServiceNote, b.pinataNumber,
                         b.pinataFillerNumber, linked.id, businessContext, b.roomResourceId || b.room_resource_id || null]
                    );
                }
            } else if (shouldHaveSecondLink && secondLinks.length === 0) {
                // Was missing linked booking (old bug) — create it now
                await ensureSecondAnimatorLinkedBooking();
            }
        }

        const savedRow = updateResult.rows[0];
        // A cancelled booking keeps its sum, the other parts of its party may take the fee over.
        const cancelsBooking = newStatus === 'cancelled';
        const feeOptions = { rows: [savedRow], financeLater: [id], user: req.user, businessContext };
        if (cancelsBooking) Object.assign(savedRow, await setTravelFee(client, savedRow, travelFee(lockedBooking), feeOptions));
        await settleFees(client, [id], { ...feeOptions, visit: cancelsBooking ? null : req.bookingVisit });
        if (travelFee(savedRow)) b = withTravelFee(b, travelFee(savedRow));
        const savedBooking = mapBookingRowWithVersion(savedRow);

        await insertScopedHistory(client, 'edit', req.user?.username, {
                ...b,
                audit: bookingPackageAudit(lockedBooking, b)
            },
            businessContext
        );

        if (parkSideEffectsAllowedForContext(businessContext) && !b.linkedTo) {
            const strictUpdatedTicketFinance = bookingRequiresStrictFinanceSync(updateResult.rows[0]);
            await syncBookingFinanceInTransaction(client, updateResult.rows[0], {
                businessContext,
                createdBy: req.user?.username,
                previousBooking: lockedBooking,
                optional: !strictUpdatedTicketFinance,
                label: strictUpdatedTicketFinance
                    ? 'Admission ticket booking finance synchronization'
                    : 'Booking update finance synchronization'
            });
        }

        const changeSummary = await bookingNotifications.queueChange(client, lockedBooking, savedRow, req.user);
        if (businessContext === 'event_genix' && !hasTrustedQaBookingMarker(oldBooking)
            && (isStandaloneRoomBooking(oldBooking) || isStandaloneRoomBooking(b))) {
            await syncRoomReminder(client, { ...b, id, status: newStatus }, oldBooking, req.user);
        }
        await announceFirstConfirmation(client, oldBooking, updateResult.rows[0]);
        if (!cancelsBooking) await settleVisits(client, { bookingIds: [id], user: req.user, businessContext });
        if (!b.linkedTo && (oldBooking.status !== newStatus || String(oldBooking.date || '') !== String(b.date || ''))) {
            await syncBookingLeadStagesAfterChange(client, id, businessContext, req.user, 'booking_update');
        }

        await commitBookingTransaction(client, 'booking update');
        await reconcileBookingBanquetGroupsSafely([id], businessContext, req.user);

        const username = req.user?.username;
        const bookingForNotify = {
            ...b, id, label: b.label, program_code: b.programCode,
            program_name: b.programName, kids_count: b.kidsCount,
            status: newStatus,
            businessContext
        };

        const statusChanged = oldBooking.status !== newStatus;
        const notifyCatch = err => log.error(`Telegram notify failed (update): ${err.message}`);
        if (sideEffectsAllowedForContext(businessContext) && !oldBooking.skip_notification && !oldBooking.linked_to) {
            getLineName(b.lineId, b.date, businessContext).then(lineName => {
                if (statusChanged && oldBooking.status === 'preliminary' && newStatus === 'confirmed') {
                    notifyTelegram('create', bookingForNotify, { username, bookingId: id, lineName, businessContext }).catch(notifyCatch);
                } else if (statusChanged) {
                    notifyTelegram('status_change', bookingForNotify, { username, bookingId: id, lineName, businessContext }).catch(notifyCatch);
                } else if (!b.linkedTo && newStatus === 'confirmed' && (changeSummary || businessContext !== DEFAULT_TIMELINE_CONTEXT)) {
                    notifyTelegram('edit', bookingForNotify, { changes: changeSummary, username, bookingId: id, lineName, businessContext }).catch(notifyCatch);
                }
            }).catch(notifyCatch);
        }
        if (sideEffectsAllowedForContext(businessContext) && statusChanged && oldBooking.status === 'preliminary' && newStatus === 'confirmed') {
            // v8.3.2: Fetch fresh row from DB for automation (req.body may lack extra_data)
            pool.query(
                `SELECT * FROM bookings WHERE id = $1 AND ${bookingContextSql('', '$2')}`,
                [id, businessContext]
            )
                .then(r => r.rows[0] ? processBookingAutomation({ ...mapBookingRowWithVersion(r.rows[0]), _event: 'confirm' }) : null)
                .catch(err => log.error(`Automation failed (non-blocking): ${err.message}`));
        }

        // WebSocket: notify other clients
        if (managerDepositResult?.projection) savedBooking.banquetDeposit = managerDepositResult.projection;
        broadcastBookingEvent('booking:updated', savedBooking, req.user?.id?.toString(), {
            businessContext,
            previousBooking: mapBookingRowWithVersion(lockedBooking)
        });

        // v19.1: Publish status change events to event queue
        if (sideEffectsAllowedForContext(businessContext) && !oldBooking.skip_notification && !oldBooking.linked_to && statusChanged) {
            const eventType = newStatus === 'confirmed' ? 'booking.confirmed' : `booking.status_changed`;
            publishEvent(eventType, {
                booking_id: id, business_context: businessContext, date: b.date, time: b.time, room: b.room,
                program_code: b.programCode, program_name: b.programName, old_status: oldBooking.status,
                new_status: newStatus, updated_by: req.user?.username
            }, `booking_status_${id}_${Date.now()}`);
        }

        res.json({ success: true, booking: savedBooking });
    } catch (err) {
        await client.query('ROLLBACK').catch(rbErr => log.error('Rollback failed (update)', rbErr));
        if (isBookingSubstitutionGuard(err)) return bookingSubstitutionConflict(res);
        if (isAfishaSubstitutionConflict(err)) return res.status(409).json({ success:false, code:'AFISHA_SUBSTITUTION_CONFLICT',error:err.message });
        log.error('Error updating booking', err);
        res.status(err.statusCode || 500).json({
            success: false,
            error: err.publicMessage || 'Failed to update booking',
            code: err.code || 'internal_error',
            details: err.details || undefined
        });
    } finally {
        client.release();
    }
});

// v29.1.0: Checkbox MVP — update payment method
router.patch('/:id/payment', requireAction('edit_booking'), async (req, res) => {
    const client = await pool.connect();
    try {
        const { id } = req.params;
        const { payment_method, fiscal_required } = req.body;
        if (!validateId(id)) return res.status(400).json({ error: 'Invalid booking ID' });
        const businessContext = timelineContextFromRequest(req);
        if (!requireTimelineContext(req, res, businessContext)) return;
        if (!requireTimelineAction(req, res, businessContext, 'edit')) return;

        await client.query('BEGIN');
        let banquetMembership = await getBanquetMembershipForDelete(client, id, businessContext);
        const booking = await getScopedBookingById(client, id, businessContext, { forUpdate: true });
        if (!booking) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Booking not found' });
        }
        if (!canEditBooking(req.user, booking)) {
            await client.query('ROLLBACK');
            return sendBookingDenied(req, res, booking);
        }
        if (!banquetMembership && booking.linked_to) {
            banquetMembership = await getBanquetMembershipForDelete(
                client,
                booking.linked_to,
                businessContext
            );
        }

        const updates = ['updated_at = NOW()'];
        const params = [];

        if (payment_method !== undefined) {
            params.push(payment_method);
            updates.push(`payment_method = $${params.length}`);
        }
        if (fiscal_required !== undefined) {
            params.push(fiscal_required);
            updates.push(`fiscal_required = $${params.length}`);
        }

        if (params.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'No fields to update' });
        }

        params.push(id);
        params.push(businessContext);
        const result = await client.query(
            `UPDATE bookings SET ${updates.join(', ')}
             WHERE id = $${params.length - 1} AND ${bookingContextSql('', `$${params.length}`)}
             RETURNING *`,
            params
        );

        if (result.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Booking not found' });
        }

        const updatedBooking = result.rows[0];
        const activeBanquetMembership = Boolean(
            banquetMembership
            && String(banquetMembership.group_status || 'active').trim().toLowerCase() === 'active'
        );
        const strictPaymentFinance = bookingRequiresStrictFinanceSync(updatedBooking) || activeBanquetMembership;
        if (strictPaymentFinance || financeFollowsBooking(updatedBooking, businessContext)) {
            await syncBookingFinanceInTransaction(client, updatedBooking, {
                businessContext,
                createdBy: req.user?.username,
                previousBooking: booking,
                optional: !strictPaymentFinance,
                label: strictPaymentFinance
                    ? 'Admission ticket payment-method finance synchronization'
                    : 'Booking payment-method finance synchronization'
            });
        }
        if (activeBanquetMembership) {
            await client.query(
                `UPDATE banquet_groups
                    SET updated_at = NOW(),
                        updated_by = $3
                  WHERE id = $1
                    AND ${bookingContextSql('', '$2')}`,
                [
                    banquetMembership.group_id,
                    businessContext,
                    req.user?.username || null
                ]
            );
        }
        await client.query('COMMIT');
        res.json({ success: true, booking: mapBookingRowWithVersion(result.rows[0]) });
    } catch (err) {
        await client.query('ROLLBACK').catch(rbErr => log.error('Rollback failed (payment patch)', rbErr));
        log.error('PATCH /bookings/:id/payment error', err);
        res.status(err.statusCode || 500).json({
            success: false,
            error: err.publicMessage || 'Internal server error',
            code: err.code || 'internal_error',
            details: err.details || undefined
        });
    } finally {
        client.release();
    }
});

module.exports = router;
