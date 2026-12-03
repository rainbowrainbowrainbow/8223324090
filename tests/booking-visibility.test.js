const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    BOOKING_VISIBILITY_MATRIX,
    BOOKING_VISIBILITY_REASON_CODES,
    bookingVisibilityReasonCode,
    buildBookingVisibilityScope,
    buildTimelineBookingVisibilityScope,
    canDeleteBooking,
    canEditBooking,
    canViewBooking,
    canViewTimelineBooking,
    classifyBookingVisibility,
    getVisibleBookingScope,
    resolveBookingDerivedLinkedRoute,
    userStaffIds
} = require('../services/bookingVisibility');

test('booking visibility matrix documents real durable and missing scope dimensions', () => {
    assert.ok(BOOKING_VISIBILITY_MATRIX.some(row => row.scopeSource === 'full-role' && row.view === true));
    assert.ok(BOOKING_VISIBILITY_MATRIX.some(row => row.scopeSource === 'booking-operational-role'));
    assert.ok(BOOKING_VISIBILITY_MATRIX.some(row => row.scopeSource === 'staff-host-assignment' && row.view === true && row.edit === false));
    assert.ok(BOOKING_VISIBILITY_MATRIX.some(row => row.scopeSource === 'missing-durable-booking-line-scope' && row.view === false));
    assert.ok(BOOKING_VISIBILITY_MATRIX.every(row => row.reasonCode), 'matrix rows should carry stable internal reason codes');
});

test('booking visibility exposes stable internal reason codes without fake team line location promotion', () => {
    assert.equal(BOOKING_VISIBILITY_REASON_CODES.FULL_ROLE, 'full_role');
    assert.equal(BOOKING_VISIBILITY_REASON_CODES.STAFF_HOST_SCOPE, 'staff_host_scope');
    assert.equal(BOOKING_VISIBILITY_REASON_CODES.CREATOR_SCOPE, 'creator_scope');
    assert.equal(BOOKING_VISIBILITY_REASON_CODES.DENY_NO_SCOPE, 'deny_no_scope');
    assert.equal(bookingVisibilityReasonCode('full-role'), 'full_role');
    assert.equal(bookingVisibilityReasonCode('staff-host-assignment'), 'staff_host_scope');
    assert.equal(bookingVisibilityReasonCode('legacy-created-by'), 'creator_scope');
    assert.equal(bookingVisibilityReasonCode('deny'), 'deny_no_scope');

    const root = path.resolve(__dirname, '..');
    const source = fs.readFileSync(path.join(root, 'services/bookingVisibility.js'), 'utf8');
    assert.doesNotMatch(source, /team_scope|line_scope|location_scope/, 'team/line/location must not be promoted without durable truth');
});

test('creator/director have fully classified booking scope', () => {
    const actor = { id: 1, username: 'owner', role: 'creator' };
    const booking = { id: 'BK-1', created_by: 'other' };

    const decision = classifyBookingVisibility(actor, booking);
    assert.equal(decision.canView, true);
    assert.equal(decision.canEdit, true);
    assert.equal(decision.classification, 'fully-classified');
    assert.equal(decision.scopeSource, 'full-role');
    assert.equal(decision.reasonCode, 'full_role');

    const params = [];
    const scope = getVisibleBookingScope(actor, params, 'b');
    assert.equal(scope.sql, '');
    assert.equal(scope.condition, 'TRUE');
    assert.equal(scope.reasonCode, 'full_role');
    assert.deepEqual(params, []);
});

test('view_all plus edit_booking grants fully classified capability scope without N+1 checks', () => {
    const actor = { id: 20, username: 'manager-user', name: 'Manager User', role: 'manager' };
    const booking = { id: 'BK-2', created_by: 'someone-else' };

    const decision = classifyBookingVisibility(actor, booking);
    assert.equal(decision.canView, true);
    assert.equal(decision.canEdit, true);
    assert.equal(decision.classification, 'fully-classified');
    assert.equal(decision.scopeSource, 'full-role');
    assert.equal(decision.reasonCode, 'full_role');
    assert.equal(canViewBooking(actor, booking), true);
    assert.equal(canEditBooking(actor, booking), true);

    const params = [];
    assert.equal(buildBookingVisibilityScope(actor, params, 'b'), '');
    assert.deepEqual(params, []);
});

test('reception preset preserves full booking scope without a hardcoded role fallback', () => {
    const actor = { id: 21, username: 'reception-user', name: 'Reception User', role: 'reception' };
    const booking = { id: 'BK-RECEPTION', created_by: 'someone-else' };

    const decision = classifyBookingVisibility(actor, booking);
    assert.equal(decision.canView, true);
    assert.equal(decision.canEdit, true);
    assert.equal(decision.scopeSource, 'full-role');
    assert.equal(canViewBooking(actor, booking), true);
    assert.equal(canEditBooking(actor, booking), true);
    assert.equal(buildBookingVisibilityScope(actor, [], 'b'), '');
});

test('operational booking roles can edit and soft-delete through the shared visibility contract', () => {
    const booking = { id: 'BK-OPS', created_by: 'someone-else', linked_to: null };
    const roles = ['manager', 'senior_manager', 'vice_director', 'director', 'admin'];

    for (const role of roles) {
        const actor = { id: 100, username: `${role}-user`, name: role, role };
        const decision = classifyBookingVisibility(actor, booking);
        assert.equal(decision.canView, true, `${role} can view bookings`);
        assert.equal(decision.canEdit, true, `${role} can edit/delete bookings`);
        assert.equal(canEditBooking(actor, booking), true, `${role} passes canEditBooking guard`);
        assert.equal(buildBookingVisibilityScope(actor, [], 'b'), '', `${role} gets operational query scope`);
    }
});

test('explicit booking action allow and deny control object visibility and mutations', () => {
    const booking = { id: 'BK-CAP', line_id: '501', created_by: 'host-user' };
    const deniedManager = { role: 'manager', action_denylist: ['edit_booking'] };
    assert.equal(canViewBooking(deniedManager, booking), true);
    assert.equal(canEditBooking(deniedManager, booking), false);

    const scopedEditor = { role: 'animator', username: 'host-user', staffIds: [501], action_allowlist: ['edit_booking'] };
    assert.equal(canViewBooking(scopedEditor, booking), true);
    assert.equal(canEditBooking(scopedEditor, booking), true);
    assert.equal(canDeleteBooking(scopedEditor, booking), false);

    const scopedDeleter = { ...scopedEditor, action_allowlist: ['delete_booking'] };
    assert.equal(canDeleteBooking(scopedDeleter, booking), true);
});
test('legacy created_by and second_animator matches are exact compatible fallbacks only', () => {
    const actor = { id: 44, username: 'animator-one', name: 'Animator One', role: 'animator' };

    const created = classifyBookingVisibility(actor, { created_by: 'animator-one' });
    assert.equal(created.canView, true);
    assert.equal(created.canEdit, false);
    assert.equal(created.scopeSource, 'legacy-created-by');

    const secondAnimator = classifyBookingVisibility(actor, { second_animator: 'Animator One' });
    assert.equal(secondAnimator.canView, true);
    assert.equal(secondAnimator.canEdit, false);
    assert.equal(secondAnimator.scopeSource, 'legacy-second-animator');

    const params = [];
    const scope = getVisibleBookingScope(actor, params, 'b');
    assert.match(scope.sql, /employee_profiles ep/);
    assert.match(scope.sql, /b\.line_id = ep\.staff_id::text/);
    assert.doesNotMatch(scope.sql, /b\.hosts = ep\.staff_id/);
    assert.match(scope.sql, /b\.created_by IN \(\$2,\$3\)/);
    assert.match(scope.sql, /b\.second_animator IN \(\$2,\$3\)/);
    assert.deepEqual(params, [44, 'animator-one', 'Animator One']);
});

test('durable staff line assignment promotes booking visibility without edit rights', () => {
    const actor = { id: 77, username: 'host-user', role: 'animator', staffIds: [501] };
    const booking = { id: 'BK-STAFF', line_id: '501', hosts: 1, created_by: 'someone-else' };

    assert.deepEqual(userStaffIds(actor), [501]);
    const decision = classifyBookingVisibility(actor, booking);
    assert.equal(decision.canView, true);
    assert.equal(decision.canEdit, false);
    assert.equal(decision.classification, 'fully-classified');
    assert.equal(decision.scopeSource, 'staff-host-assignment');
    assert.equal(decision.reasonCode, 'staff_host_scope');

    const secondAnimator = classifyBookingVisibility(actor, { second_animator: '501' });
    assert.equal(secondAnimator.canView, true);
    assert.equal(secondAnimator.scopeSource, 'staff-host-assignment');
});

test('booking hosts count alone does not grant staff visibility', () => {
    const actor = { id: 77, username: 'host-user', role: 'animator', staffIds: [501] };
    const booking = { id: 'BK-HOST-COUNT', line_id: '777', hosts: 501, created_by: 'someone-else' };

    const decision = classifyBookingVisibility(actor, booking);
    assert.equal(decision.canView, false);
    assert.equal(decision.canEdit, false);
    assert.equal(decision.scopeSource, 'deny');
});

test('durable staff primary line assignment makes animator timeline bookings visible', () => {
    const actor = { id: 88, username: 'Zhenya', name: 'Женя', role: 'animator', staffIds: [501] };
    const booking = {
        id: 'BK-ZHENYA',
        line_id: '501',
        hosts: 2,
        created_by: 'manager',
        second_animator: null
    };

    const decision = classifyBookingVisibility(actor, booking);
    assert.equal(decision.canView, true);
    assert.equal(decision.canEdit, false);
    assert.equal(decision.scopeSource, 'staff-host-assignment');
    assert.equal(decision.reasonCode, 'staff_host_scope');
});

test('linked animator rows stay scoped to the assigned animator without broad animator access', () => {
    const linkedBooking = {
        id: 'BK-LINKED-ANIMATOR',
        linked_to: 'BK-PARENT',
        line_id: '502',
        second_animator: '502',
        created_by: 'manager-user'
    };
    const assignedAnimator = { id: 5020, username: 'assigned-host', role: 'animator', staffIds: [502] };
    const otherAnimator = { id: 5030, username: 'other-host', name: 'Other Host', role: 'animator', staffIds: [503] };

    const assignedDecision = classifyBookingVisibility(assignedAnimator, linkedBooking);
    assert.equal(assignedDecision.canView, true);
    assert.equal(assignedDecision.canEdit, false);
    assert.equal(assignedDecision.scopeSource, 'staff-host-assignment');
    assert.equal(assignedDecision.reasonCode, 'staff_host_scope');
    assert.equal(canViewBooking(assignedAnimator, linkedBooking), true);

    const otherDecision = classifyBookingVisibility(otherAnimator, linkedBooking);
    assert.equal(otherDecision.canView, false);
    assert.equal(otherDecision.canEdit, false);
    assert.equal(otherDecision.scopeSource, 'deny');
    assert.equal(canViewBooking(otherAnimator, linkedBooking), false);

    for (const role of ['manager', 'director']) {
        const operator = { id: 900, username: `${role}-user`, role };
        const decision = classifyBookingVisibility(operator, linkedBooking);
        assert.equal(decision.canView, true, `${role} can view linked animator rows`);
        assert.equal(decision.canEdit, true, `${role} keeps operational/full edit access`);
    }
});

test('query scope adds batch-safe employee profile staff assignment condition', () => {
    const actor = { id: 77, username: 'host-user', role: 'animator' };
    const params = [];
    const scope = getVisibleBookingScope(actor, params, 'b');

    assert.match(scope.condition, /EXISTS \(/);
    assert.match(scope.condition, /FROM employee_profiles ep/);
    assert.match(scope.condition, /ep\.user_id = \$1/);
    assert.match(scope.condition, /b\.line_id = ep\.staff_id::text/);
    assert.doesNotMatch(scope.condition, /b\.hosts = ep\.staff_id/);
    assert.match(scope.condition, /b\.second_animator = ep\.staff_id::text/);
    assert.match(scope.condition, /FROM users u/);
    assert.match(scope.condition, /JOIN staff s/);
    assert.match(scope.condition, /b\.line_id = s\.id::text/);
    assert.doesNotMatch(scope.condition, /b\.hosts = s\.id/);
    assert.match(scope.scopeSource, /staff-host/);
    assert.deepEqual(params, [77, 'host-user']);
});

test('query scope accepts proven staffIds when actor is resolved outside users table', () => {
    const actor = { username: 'telegram-host', role: 'animator', staffIds: [501] };
    const params = [];
    const scope = getVisibleBookingScope(actor, params, 'b');

    assert.match(scope.condition, /b\.line_id IN \(\$1\)/);
    assert.doesNotMatch(scope.condition, /b\.hosts IN/);
    assert.match(scope.condition, /b\.second_animator IN \(\$2\)/);
    assert.equal(scope.scopeSource, 'staff-host-or-legacy-token-match');
    assert.equal(scope.reasonCode, 'staff_host_scope');
    assert.deepEqual(params, ['501', '501', 'telegram-host']);
});

test('booking-derived linked routes prefer exact visible child route then parent booking fallback', () => {
    const actor = { id: 1, username: 'manager', role: 'manager' };
    const booking = { id: 'BK-10', date: '2026-05-14', visible: true };

    const taskRoute = resolveBookingDerivedLinkedRoute(actor, booking, { type: 'task', id: 991, visible: true });
    assert.equal(taskRoute.allowed, true);
    assert.equal(taskRoute.href, '/profile?tab=myday&open=991');
    assert.equal(taskRoute.fallbackHref, '/?date=2026-05-14&highlight=BK-10');
    assert.equal(taskRoute.routeKind, 'linked-task');
    const scopedTaskRoute = resolveBookingDerivedLinkedRoute(actor, booking, { type: 'task', id: 992, visible: true, business_context: 'dar' });
    assert.equal(scopedTaskRoute.href, '/profile?tab=myday&open=992&businessContext=dar');

    const leadFallback = resolveBookingDerivedLinkedRoute(actor, booking, { type: 'lead', id: 55, visible: false });
    assert.equal(leadFallback.allowed, true);
    assert.equal(leadFallback.href, '/?date=2026-05-14&highlight=BK-10');
    assert.equal(leadFallback.routeKind, 'parent-booking-fallback');
    assert.equal(leadFallback.reason, 'linked-entity-visibility-not-proven');

    const denied = resolveBookingDerivedLinkedRoute({ role: 'cook' }, { id: 'BK-HIDDEN', date: '2026-05-14' }, { type: 'task', id: 10, visible: true });
    assert.equal(denied.allowed, false);
    assert.equal(denied.href, null);
    assert.equal(denied.reason, 'booking-not-visible');
});

test('booking details can fall back to id read when current timeline projection misses', () => {
    const root = path.resolve(__dirname, '..');
    const routes = fs.readFileSync(path.join(root, 'routes', 'bookings.js'), 'utf8');
    const api = fs.readFileSync(path.join(root, 'js', 'api.js'), 'utf8');
    const booking = fs.readFileSync(path.join(root, 'js', 'booking.js'), 'utf8');

    const detailRouteIndex = routes.indexOf("router.get('/detail/:id'");
    const dateRouteIndex = routes.indexOf("router.get('/:date'");
    assert.ok(detailRouteIndex >= 0, 'booking detail-by-id route exists');
    assert.ok(dateRouteIndex > detailRouteIndex, 'detail-by-id route must be registered before date route');
    const detailRouteBlock = routes.slice(detailRouteIndex, dateRouteIndex);
    assert.match(detailRouteBlock, /const businessContext = timelineContextFromRequest\(req\)/);
    assert.match(detailRouteBlock, /requireTimelineContext\(req, res, businessContext\)/);
    assert.match(detailRouteBlock, /bookingContextSql\('b', '\$2'\)/);
    assert.match(detailRouteBlock, /bookingActiveStatusSql\('b'\)/);
    assert.match(detailRouteBlock, /buildParkInstructorAssignmentScope\(req\.user, params, 'b'\)/);
    assert.match(detailRouteBlock, /requireTimelineView\(req, res, businessContext\)/);
    assert.match(detailRouteBlock, /canViewTimelineBooking\(req\.user, row\)/);
    assert.match(detailRouteBlock, /sendBookingDenied\(req, res, row\)/);
    assert.match(detailRouteBlock, /Booking not found/);
    assert.match(detailRouteBlock, /attachBanquetLinksToBookings\(\[mapBookingRowWithVersion\(row\)\], businessContext\)/);

    assert.match(api, /async function apiGetBookingById\(id, options = \{\}\)/);
    assert.match(api, /\/bookings\/detail\/\$\{encodeURIComponent\(cleanId\)\}/);
    assert.match(api, /getTimelineAuthHeaders\(false\)/);

    assert.match(booking, /async function resolveBookingDetailsRecord\(cleanBookingId, options = \{\}\)/);
    assert.match(booking, /const currentDateBookings = await getBookingsForDate\(AppState\.selectedDate\)/);
    assert.match(booking, /apiGetBookingById\(cleanBookingId, \{ fresh: true \}\)/);
    assert.match(booking, /\[fetchedBooking, \.\.\.bookings\.filter\(b => String\(b\.id\) !== cleanBookingId\)\]/);
    assert.match(booking, /lookupSource: detailRecord\.source/);
    assert.doesNotMatch(booking, /Бронювання не знайдено в поточному режимі таймлайну\. Оновіть сторінку або перемкніть режим\./);
});

test('no parallel booking visibility system is introduced in services or routes', () => {
    const root = path.resolve(__dirname, '..');
    const forbidden = /\b(bookingVisibilityV2|bookingScopeHelper|queueBookingScope)\b/;
    const stack = ['services', 'routes'].map(dir => path.join(root, dir));
    const matches = [];
    while (stack.length) {
        const current = stack.pop();
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const fullPath = path.join(current, entry.name);
            if (entry.isDirectory()) {
                stack.push(fullPath);
            } else if (entry.isFile() && entry.name.endsWith('.js')) {
                const body = fs.readFileSync(fullPath, 'utf8');
                if (forbidden.test(body)) matches.push(path.relative(root, fullPath));
            }
        }
    }
    assert.deepEqual(matches, []);
});

test('unknown or ambiguous booking scope fails closed', () => {
    const actor = { id: 55, username: 'cook-one', name: 'Cook One', role: 'cook' };
    const booking = { id: 'BK-3', created_by: 'other', second_animator: 'Other' };

    const decision = classifyBookingVisibility(actor, booking);
    assert.equal(decision.canView, false);
    assert.equal(decision.canEdit, false);
    assert.equal(decision.classification, 'ambiguous-legacy');
    assert.equal(decision.scopeSource, 'deny');

    const params = [];
    const scope = getVisibleBookingScope({ role: 'waiter' }, params, 'b');
    assert.equal(scope.sql, 'AND 1 = 0');
    assert.equal(scope.condition, 'FALSE');
});

test('Park animators read unassigned timeline bookings without widening personal scope or mutations', () => {
    const actor = { id: 49, username: 'fixture-animator', role: 'animator', staffIds: [932] };
    const booking = { id: 'BK-OTHER', business_context: 'event_genix', line_id: '22', created_by: 'manager' };
    const params = ['2099-01-14', 'event_genix'];

    assert.equal(buildTimelineBookingVisibilityScope(actor, params, 'b', 'event_genix'), '');
    assert.deepEqual(params, ['2099-01-14', 'event_genix']);
    assert.equal(canViewTimelineBooking(actor, booking), true);
    assert.equal(canViewTimelineBooking({ ...actor, staffIds: [] }, booking), true);
    assert.equal(canViewBooking(actor, booking), false, 'personal queues and reminders stay assignment-scoped');
    assert.notEqual(buildBookingVisibilityScope(actor, [], 'b'), '');
    assert.equal(canEditBooking(actor, booking), false);
    assert.equal(canDeleteBooking(actor, booking), false);
});

test('shared timeline reads respect business boundaries, effective roles and explicit denies', () => {
    const booking = { id: 'BK-OTHER', businessContext: 'event_genix', lineId: '22', createdBy: 'manager' };
    const animator = { id: 49, username: 'fixture-animator', role: 'animator', staffIds: [932] };
    for (const actor of [null, { ...animator, role: 'cook' },
        { ...animator, action_denylist: ['view_all'] },
        { ...animator, page_denylist: ['/'] }]) {
        assert.equal(canViewTimelineBooking(actor, booking), false);
        assert.notEqual(buildTimelineBookingVisibilityScope(actor, [], 'b', 'event_genix'), '');
    }
    for (const businessContext of ['dar', 'maysternya_doli', 'unknown', undefined]) {
        assert.notEqual(buildTimelineBookingVisibilityScope(animator, [], 'b', businessContext), '');
        if (businessContext) assert.equal(canViewTimelineBooking(animator, { ...booking, businessContext }), false);
    }
    assert.equal(canViewTimelineBooking(animator, null), false);
    assert.equal(canViewTimelineBooking({ ...animator, role: 'waiter', extra_roles: ['animator'] }, booking), true);
    assert.equal(canViewTimelineBooking({ ...animator, role: 'waiter', extra_roles: [] }, booking), false);
    assert.equal(canViewTimelineBooking({ role: 'manager' }, booking), true);
});
