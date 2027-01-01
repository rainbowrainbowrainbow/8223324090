/**
 * Timeline and booking protected-surface manifest.
 *
 * These entries intentionally hash the critical source-of-truth blocks. If a
 * block changes, update the hash only after explicit product/owner approval and
 * record the reason in this manifest and docs/TIMELINE_PROTECTED_SURFACE.md.
 */

const PROTECTED_TIMELINE_BLOCKS = [
    {
        id: 'afisha-greeting-animator-projection',
        owner: 'timeline',
        file: 'js/timeline.js',
        start: '    const allAfisha = showAfisha ? (afishaEvents || []) : [];',
        end: '    // The Afisha row remains the canonical visual anchor even when staff are assigned.',
        sha256: '72f3b4c5efe9635ac44c1bbe8743094a079530d0f034a24962b8e9a42f90ee43',
        approval: {
            approvedBy: 'Product owner (RED-SUBSTITUTION-AFISHA-LOCAL-05)',
            approvedOn: '2026-11-14',
            reason: 'Park Afisha greeting projection and collision checks use the animator assigned to the individual occurrence.'
        },
        requiredNeedles: ['ev.birthday_slots.flatMap(slot => slot.line_ids']
    },
    {
        id: 'booking-afisha-occurrence-conflict',
        owner: 'booking-service',
        file: 'services/booking.js',
        start: 'async function checkServerConflicts(client, date, lineId, time, duration, excludeId = null, businessContext = DEFAULT_TIMELINE_CONTEXT)',
        end: 'async function checkServerDuplicate(client',
        sha256: '2c543dba32483172593bed6d64155469b5cb8d0fc80a11a4d01e79fe65331585',
        approval: {
            approvedBy: 'Product owner (RED-SUBSTITUTION-AFISHA-LOCAL-05)',
            approvedOn: '2026-11-14',
            reason: 'Park Afisha greeting projection and collision checks use the animator assigned to the individual occurrence.'
        },
        requiredNeedles: ['eventLineIds(event,occurrence.slot)']
    },
    {
        id: 'booking-detail-identity',
        owner: 'booking-detail',
        file: 'js/booking.js',
        start: 'function bookingDetailTimelineIdentity(booking = {})',
        end: 'function renderFullBanquetDetail(anchorBooking = {}, allBookings = [], snapshot = null)',
        sha256: '5f0d5d22ad9b657307e4e392313abf40071c84b6e1f14342723d3c18fe404c44',
        approval: {
            approvedBy: 'Product owner (explicit Codex Task 5 approval)',
            approvedOn: '2026-08-02',
            reason: 'Revenue access hardening adds a capability guard to canonical banquet deposit details; booking identity priorities, endpoint sources, and modal ownership are unchanged.'
        },
        requiredNeedles: [
            'function bookingDetailTimelineIdentity(booking = {})',
            'function bookingDetailLineIdentityValues(booking = {}, identity = bookingDetailTimelineIdentity(booking))',
            'booking.resourceId',
            'identity.resourceId',
            'booking.lineId',
            'identity.lineId'
        ]
    },
    {
        id: 'booking-detail-safe-open',
        owner: 'booking-detail',
        file: 'js/booking.js',
        start: "function bookingDetailSafeRender(section, booking = {}, renderFn, fallback = '')",
        end: 'function selectedBanquetCandidateRole(bookingId)',
        sha256: 'e1a1f689176a3abdaed900b96a2931c5243b556829f1081af87bf02009220ee0',
        approval: {
            approvedBy: 'Product owner (explicit AGENCY-CARD-ADDRESS-1, CHAT-NOTES-IN-BOOKING and CHAT-SHARE-BUTTON approvals)',
            approvedOn: '2027-01-01',
            reason: 'Three approved lines: the address of a party after the comment, only in the agency mode (2027-01-01), a place for the block «З чату» after the comment (2026-12-31) and the button «У чат» in the menu «Ще» next to «Чат команди» (2026-12-29). Identity, sources, prices, order of fields, saving and modal ownership remain unchanged.'
        },
        requiredNeedles: [
            "function bookingDetailSafeRender(section, booking = {}, renderFn, fallback = '')",
            'async function resolveBookingDetailsRecord(cleanBookingId, options = {})',
            'apiGetBookingById(cleanBookingId, { fresh: true })',
            'async function showBookingDetails(bookingId, options = {})',
            "bookingDetailSafeRender('full-banquet-detail'",
            "bookingDetailSafeRender('event-card-image'",
            'bookingDetailsMissingDiagnostic(cleanBookingId, detailRecord, options)',
            'emitBookingDetailsMissingDiagnostic(diagnostic, options)'
        ]
    },
    {
        id: 'timeline-open-diagnostics',
        owner: 'timeline',
        file: 'js/timeline.js',
        start: 'function timelineBookingDetailModalIsOpen()',
        end: 'function normalizeTimelineLinesForContext(lines = [])',
        sha256: 'd7bf13795179cf8cecdc3d4e7e07a7c84908d420b3f54294deb605ad2456676d',
        approval: {
            approvedBy: 'Product owner (explicit TIMELINE-ERROR-TEXTS-2 approval)',
            approvedOn: '2026-12-10',
            reason: 'Only the user-facing booking-open failure texts, the fallback text and the notification tail changed; diagnostic codes, detail sources, linked-booking fallback, focus return and modal ownership remain unchanged.'
        },
        requiredNeedles: [
            'function timelineBookingDetailModalIsOpen()',
            'async function timelineProbeBookingOpenDiagnostic(bookingId',
            'async function openTimelineBookingDetailsFromBlock(renderBooking = {}, triggerEl = null)',
            'await showBookingDetails(targetId',
            'await showBookingDetails(linkedId',
            "source: 'timeline_block_click_parent_fallback'",
            'TL-BK-DETAIL-OK-OPEN-FAILED',
            'timelineBookingDetailModalIsOpen()'
        ]
    },
    {
        id: 'route-attach-timeline-identity',
        owner: 'bookings-api',
        file: 'routes/bookings.js',
        start: 'function attachTimelineIdentityToBooking(booking, identity = {})',
        end: 'function bookingExtraDataSqlValue(booking = {})',
        sha256: 'c3f05fb271713d9326033cd85229a4b697f21a7b10cb5f83d96d0427acde8ab2',
        approval: {
            approvedBy: 'Serhii',
            approvedOn: '2026-07-03',
            reason: 'Backend must preserve resourceId/lineId identity when creating linked bookings.'
        },
        requiredNeedles: [
            'function attachTimelineIdentityToBooking(booking, identity = {})',
            'resourceId: identity.resourceId || identity.lineId || booking.lineId || null',
            'lineId: identity.lineId || identity.resourceId || booking.lineId || null',
            'function attachLinkedBookingTimelineIdentity(booking, businessContext, identity = {})',
            "source: identity.source || booking.resourceSource || 'linked_booking_line'"
        ]
    },
    {
        id: 'route-project-timeline-identity',
        owner: 'bookings-api',
        file: 'routes/bookings.js',
        start: 'function bookingTimelineIdentity(booking = {})',
        end: "function projectBookingForTimelineView(booking = {}, timelineView = 'animators')",
        sha256: '5578c4feda4f358ce32c7fb3f0633e11809176c98ab6375c89a7a854b017a850',
        approval: {
            approvedBy: 'Product owner (explicit Codex task approval)',
            approvedOn: '2026-07-17',
            reason: 'Room identity Task 3 makes room_resource_id the first timeline projection identity while retaining the legacy room resolver as a recovery path.'
        },
        requiredNeedles: [
            'function bookingTimelineIdentity(booking = {})',
            'function bookingSourceLineId(booking = {})',
            'function bookingSourceResourceId(booking = {})',
            'const roomResolution = booking.roomTimelineResolution || booking.room_timeline_resolution || null',
            'const roomResourceId = booking.roomResourceId',
            'diagnosticReason: view === \'rooms\' ? (roomResolution?.diagnosticReason || null) : null',
            'const linkedChild = Boolean(String(booking.linkedTo || booking.linked_to ||',
            "hiddenReason = 'linked_child_hidden_from_room_timeline'",
            'resourceId,',
            'lineId: sourceLineId'
        ]
    },
    {
        id: 'service-booking-row-map',
        owner: 'booking-service',
        file: 'services/booking.js',
        start: 'function mapBookingRow(row)',
        end: 'function lineColorForIndex(index, fallback)',
        sha256: '30c286700b6f5634978661449f142b24421a739dca63c060ef58ee410f6e2364',
        approval: {
            approvedBy: 'Product owner (explicit RED-EG-MAPPER-02 approval)',
            approvedOn: '2027-01-01',
            reason: 'The price is read as a number, also when the column keeps kopecks; empty stays empty, zero stays zero, a hidden price stays hidden. The mapper still preserves explicit zero banquet ticket counts.'
        },
        requiredNeedles: [
            'function mapBookingRow(row)',
            'resourceId: row.resource_id',
            '|| row.line_id',
            'businessContext: extraData?.timelineIdentity?.businessContext',
            'lineId: row.line_id',
            'roomResourceId: row.room_resource_id || null',
            'timelineIdentity,',
            'linkedTo: row.linked_to'
        ]
    }
];

const FORBIDDEN_TIMELINE_NEEDLES = [
    {
        file: 'js/timeline.js',
        needle: 'TL-BK-DETAIL-RECOVERY-OPENED',
        reason: 'Timeline must not ship an alternate recovery details UI.'
    },
    {
        file: 'js/timeline.js',
        needle: 'Recovery \u043f\u0456\u0441\u043b\u044f detail API',
        reason: 'Timeline must not display recovery detail cards.'
    },
    {
        file: 'js/timeline.js',
        needle: "getElementById('bookingDetails').innerHTML",
        reason: 'Only canonical booking modules may render booking details markup.'
    },
    {
        file: 'js/timeline.js',
        needle: 'getElementById("bookingDetails").innerHTML',
        reason: 'Only canonical booking modules may render booking details markup.'
    }
];

const REQUIRED_REGRESSION_TEST_NEEDLES = [
    {
        file: 'tests/timeline-resources.test.js',
        needles: [
            'timeline block click opens the canonical booking.js details modal',
            'primary banquet optional renderer failed',
            'optional banquet renderer failure is logged without blocking the canonical modal'
        ]
    },
    {
        file: 'tests/ui-check.js',
        needles: [
            "const bookingInviteParamsBlock = sourceBlock(bookingCode, \"const inviteModel = bookingDetailSafeRender('invite-model'\"",
            "bookingDetailSafeRender('full-banquet-detail'",
            "bookingDetailSafeRender('banquet-header-package'",
            "bookingDetailSafeRender('comment-detail'"
        ]
    }
];

module.exports = {
    PROTECTED_TIMELINE_BLOCKS,
    FORBIDDEN_TIMELINE_NEEDLES,
    REQUIRED_REGRESSION_TEST_NEEDLES
};
