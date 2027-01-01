const test = require('node:test');
const { mock } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '..');

function read(...segments) {
    return fs.readFileSync(path.join(repoRoot, ...segments), 'utf8');
}

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    [
        '../db',
        '../middleware/auth',
        '../services/booking',
        '../services/bookingExtraHost',
        '../services/timelineResources',
        '../services/telegram',
        '../services/bookingAutomation',
        '../services/leadBookingLink',
        '../services/bookingPackage',
        '../services/banquetGroups',
        '../services/banquetTerms',
        '../services/websocket',
        '../services/eventBus',
        '../routes/dashboard',
        '../routes/bookings'
    ].forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

function mapBookingRow(row = {}) {
    const extraData = typeof row.extra_data === 'string'
        ? JSON.parse(row.extra_data || '{}')
        : (row.extra_data || null);
    return {
        id: row.id,
        businessContext: row.business_context || 'event_genix',
        date: row.date,
        time: row.time,
        lineId: row.line_id,
        programId: row.program_id,
        programCode: row.program_code,
        label: row.label,
        programName: row.program_name,
        category: row.category,
        duration: row.duration,
        price: row.price,
        room: row.room,
        roomResourceId: row.room_resource_id || null,
        status: row.status,
        createdBy: row.created_by,
        linkedTo: row.linked_to || null,
        hosts: row.hosts,
        secondAnimator: row.second_animator || null,
        pinataMode: row.pinata_mode || null,
        pinataNumber: row.pinata_number || null,
        pinataFillerNumber: row.pinata_filler_number || null,
        pinataFiller: row.pinata_filler || null,
        clientPinataServicePrice: row.client_pinata_service_price ?? null,
        clientPinataServiceNote: row.client_pinata_service_note || null,
        extraData,
        bookingPackage: extraData?.bookingPackage || null,
        banquetGuests: row.banquet_guests || null,
        banquetAdults: row.banquet_adults || null,
        banquetTables: row.banquet_tables || null,
        banquetMenu: row.banquet_menu || null
    };
}

function bookingRowFromInsert(sql, params) {
    const match = String(sql).match(/INSERT INTO bookings\s*\(([\s\S]*?)\)\s*VALUES\s*\(([\s\S]*?)\)/i);
    assert.ok(match, 'booking insert columns and values must be parseable');
    const columns = match[1].split(',').map(value => value.trim());
    const values = match[2].split(',').map(value => value.trim());
    const row = {};
    columns.forEach((column, index) => {
        const token = values[index] || 'NULL';
        const placeholder = token.match(/^\$(\d+)$/);
        if (placeholder) row[column] = params[Number(placeholder[1]) - 1];
        else if (/^NULL$/i.test(token)) row[column] = null;
        else if (/^'.*'$/.test(token)) row[column] = token.slice(1, -1);
        else row[column] = token;
    });
    return {
        ...row,
        status: row.status || 'confirmed',
        created_at: '2099-01-01T00:00:00.000Z',
        updated_at: '2099-01-01T00:00:00.000Z'
    };
}

function normalizeContext(value) {
    const raw = String(value || 'event_genix').trim().toLowerCase();
    return ['park_zakrevsky', 'park', 'pzp'].includes(raw) ? 'event_genix' : raw;
}

function testTimeToMinutes(value) {
    const [hours, minutes] = String(value || '00:00').slice(0, 5).split(':').map(Number);
    return (hours * 60) + minutes;
}

function testIntervalsOverlap(leftTime, leftDuration, rightTime, rightDuration) {
    const leftStart = testTimeToMinutes(leftTime);
    const leftEnd = leftStart + (parseInt(leftDuration, 10) || 0);
    const rightStart = testTimeToMinutes(rightTime);
    const rightEnd = rightStart + (parseInt(rightDuration, 10) || 0);
    return leftStart < rightEnd && leftEnd > rightStart;
}

function testExcludeIdSet(value) {
    const raw = [];
    if (Array.isArray(value)) {
        raw.push(...value);
    } else if (value && typeof value === 'object') {
        if (Array.isArray(value.excludeIds)) raw.push(...value.excludeIds);
        if (value.excludeId) raw.push(value.excludeId);
        if (value.sourceBookingId) raw.push(value.sourceBookingId);
    } else if (value) {
        raw.push(value);
    }
    return new Set(raw.map(item => String(item || '').trim()).filter(Boolean));
}

function testExtraData(value) {
    if (!value) return {};
    if (typeof value === 'object' && !Array.isArray(value)) return value;
    if (typeof value === 'string' && value.trim()) {
        try {
            const parsed = JSON.parse(value);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        } catch {
            return {};
        }
    }
    return {};
}

function testBanquetGroupId(booking = {}) {
    const extra = testExtraData(booking.extraData ?? booking.extra_data);
    const group = extra.banquetGroup || extra.banquet_group || booking.banquetGroup || booking.banquet_group || {};
    const workspace = extra.bookingWorkspace || extra.booking_workspace || {};
    return String(
        booking.banquetGroupId
        || booking.banquet_group_id
        || group.groupId
        || group.group_id
        || group.id
        || workspace.banquetGroupId
        || workspace.banquet_group_id
        || ''
    ).trim();
}

function testBanquetRole(booking = {}) {
    const extra = testExtraData(booking.extraData ?? booking.extra_data);
    const group = extra.banquetGroup || extra.banquet_group || {};
    const role = String(booking.banquetGroupRole || booking.banquet_group_role || group.role || '').trim().toLowerCase();
    if (role) return role;
    const programCode = String(booking.programCode || booking.program_code || '').trim().toUpperCase();
    const category = String(booking.category || '').trim().toLowerCase();
    if (programCode === 'KITCHEN' || category === 'kitchen') return 'kitchen';
    if (['animation', 'activity', 'custom', 'quest', 'show', 'masterclass', 'workshop'].includes(category)) return 'activity';
    return 'generic';
}

function testRoomPolicyAllowsOverlap(candidate, conflict, excludeArg) {
    if (!excludeArg?.allowSameBanquetOperationalOverlap) return false;
    const candidateGroupId = testBanquetGroupId(candidate) || String(excludeArg.banquetGroupId || '').trim();
    const conflictGroupId = testBanquetGroupId(conflict);
    if (!candidateGroupId || candidateGroupId !== conflictGroupId) return false;
    const candidateRole = testBanquetRole(candidate);
    const conflictRole = testBanquetRole(conflict);
    const candidateActivity = candidateRole === 'activity';
    const conflictActivity = conflictRole === 'activity';
    const candidateOperational = ['kitchen', 'service', 'manual'].includes(candidateRole);
    const conflictOperational = ['kitchen', 'service', 'manual'].includes(conflictRole);
    return (candidateActivity && conflictOperational) || (candidateOperational && conflictActivity);
}

function banquetTermsPriceRuleRows() {
    return [
        { code: 'banquet_own_cake_fee', value: 500 },
        { code: 'banquet_cork_fee', value: 100 },
        { code: 'banquet_menu_correction_deadline_days', value: 3 },
        { code: 'banquet_date_change_deadline_days', value: 5 }
    ];
}

function stateBackedRoomConflict(state) {
    return async (_client, date, room, time, duration, excludeArg = null, businessContext = 'event_genix') => {
        const excluded = testExcludeIdSet(excludeArg);
        const candidate = excludeArg?.candidateBooking || {};
        return state.rows.find(row => {
            const conflicts = row.date === date &&
                row.room === room &&
                normalizeContext(row.business_context) === normalizeContext(businessContext) &&
                String(row.status || 'confirmed').toLowerCase() !== 'cancelled' &&
                !excluded.has(String(row.id)) &&
                testIntervalsOverlap(time, duration, row.time, row.duration);
            if (!conflicts) return false;
            return !testRoomPolicyAllowsOverlap({ ...candidate, date, room, time, duration }, row, excludeArg);
        }) || null;
    };
}

function stateBackedLineConflict(state) {
    return async (_client, date, lineId, time, duration, excludeArg = null, businessContext = 'event_genix') => {
        const normalizedLine = String(lineId || '').trim().toLowerCase();
        if (!normalizedLine || normalizedLine === 'banquet-service' || normalizedLine === 'room-takeaway') {
            return { overlap: false, noPause: false, conflictWith: null };
        }
        const excluded = testExcludeIdSet(excludeArg);
        const conflictWith = state.rows.find(row =>
            row.date === date &&
            String(row.line_id || '').trim() === String(lineId || '').trim() &&
            normalizeContext(row.business_context) === normalizeContext(businessContext) &&
            String(row.status || 'confirmed').toLowerCase() !== 'cancelled' &&
            !excluded.has(String(row.id)) &&
            testIntervalsOverlap(time, duration, row.time, row.duration)
        ) || null;
        return { overlap: Boolean(conflictWith), noPause: false, conflictWith };
    };
}

function makeDb({ commitCommand = 'COMMIT', failBanquetGroupInsert = false, failBanquetMembershipInsert = false } = {}) {
    const state = {
        rows: [],
        queries: [],
        lines: [
            { business_context: 'event_genix', date: '2099-02-10', line_id: 'line-1', name: 'Line One', color: '#123456' },
            { business_context: 'event_genix', date: '2099-02-13', line_id: 'line-main', name: 'Anna', color: '#123456' },
            { business_context: 'event_genix', date: '2099-02-13', line_id: 'line-second', name: 'Second Animator', color: '#3B82F6' },
            { business_context: 'dar', date: '2099-02-12', line_id: 'specialist-main', name: 'Specialist', color: '#0EA586' }
        ],
        tx: [],
        histories: [],
        links: [],
        banquetGroups: [],
        banquetMemberships: [],
        customers: [],
        nextCustomerId: 701,
        nextBookingSeq: 1,
        leadAttempts: 0,
        financeAttempts: 0,
        released: 0,
        timelineLineResolveSelects: 0,
        txSnapshot: null
    };

    async function query(text, params = []) {
        const sql = String(text).replace(/\s+/g, ' ').trim();
        state.queries.push({ sql, params });
        if (String(sql).startsWith('SELECT * FROM users WHERE id = $1 AND is_active IS TRUE FOR SHARE')) {
            return { rows: [], rowCount: 0 };
        }
        if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql === 'SAVEPOINT booking_optional_step'
            || sql === 'RELEASE SAVEPOINT booking_optional_step'
            || sql === 'ROLLBACK TO SAVEPOINT booking_optional_step'
            || /^(?:SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) booking_finance_optional_step$/.test(sql)) {
            state.tx.push(sql);
            if (sql === 'BEGIN') {
                state.txSnapshot = {
                    rows: state.rows.length,
                    groups: state.banquetGroups.length,
                    memberships: state.banquetMemberships.length,
                    histories: state.histories.length,
                    links: state.links.length
                };
            } else if (sql === 'ROLLBACK' && state.txSnapshot) {
                state.rows.length = state.txSnapshot.rows;
                state.banquetGroups.length = state.txSnapshot.groups;
                state.banquetMemberships.length = state.txSnapshot.memberships;
                state.histories.length = state.txSnapshot.histories;
                state.links.length = state.txSnapshot.links;
                state.txSnapshot = null;
            }
            return { rows: [], rowCount: 0, command: sql.split(' ')[0] };
        }
        if (sql === 'COMMIT') {
            state.tx.push(sql);
            state.txSnapshot = null;
            return { rows: [], rowCount: 0, command: commitCommand };
        }
        if (/SELECT line_id, name, color FROM lines_by_date/i.test(sql)) {
            state.timelineLineResolveSelects += 1;
            const [date, businessContext, lineId, name] = params;
            const normalizedName = String(name || '').trim().toLowerCase();
            const rows = state.lines.filter(line =>
                line.date === date &&
                normalizeContext(line.business_context) === normalizeContext(businessContext) &&
                (
                    (lineId && String(line.line_id) === String(lineId)) ||
                    (normalizedName && String(line.name || '').trim().toLowerCase() === normalizedName)
                )
            );
            return { rows: rows.map(row => ({ line_id: row.line_id, name: row.name, color: row.color })), rowCount: rows.length };
        }
        if (/SELECT name FROM lines_by_date WHERE line_id = \$1 AND date = \$2/i.test(sql)) {
            return { rows: [{ name: 'Line One' }], rowCount: 1 };
        }
        if (/SELECT psr\.stock_id, psr\.quantity, ws\.name, ws\.quantity AS current_qty/i.test(sql)) {
            return { rows: [], rowCount: 0 };
        }
        if (/^SELECT id, category, code, label, name FROM products WHERE id = \$1/i.test(sql)) {
            const id = String(params[0]);
            return { rows: [{ id, category: /pinata/i.test(id) ? 'pinata' : 'animation', code: id, label: id, name: id }], rowCount: 1 };
        }
        if (/FROM products p/i.test(sql) && /FROM price_rules pr/i.test(sql) && /WHERE p\.id = \$1/i.test(sql)) {
            const productId = String(params[0] || '');
            const priceDate = params[1] || null;
            const businessContext = params[2] || 'event_genix';
            const prices = {
                'anim-60': 1500,
                'paper-show': 1600,
                'workshop-test': 540,
                'quest-60': 0
            };
            if (!Object.prototype.hasOwnProperty.call(prices, productId)) {
                return { rows: [], rowCount: 0 };
            }
            return {
                rows: [{
                    id: productId,
                    business_context: businessContext,
                    price: prices[productId],
                    is_per_child: productId === 'workshop-test',
                    price_query_date: priceDate,
                    price_rule_code: `${productId}_price`,
                    price_rule_name: productId,
                    price_rule_value: prices[productId],
                    price_rule_unit: 'грн',
                    price_rule_category: 'test',
                    price_rule_effective_from: '2099-01-01',
                    next_price_rule_value: null,
                    next_price_rule_effective_from: null
                }],
                rowCount: 1
            };
        }
        if (/FROM price_rules\s+WHERE code = ANY\(\$1::text\[\]\)/i.test(sql)) {
            const requested = new Set(params[0] || []);
            return {
                rows: banquetTermsPriceRuleRows().filter(row => requested.has(row.code)),
                rowCount: requested.size
            };
        }
        if (sql === 'SELECT pg_advisory_xact_lock(hashtext($1))' && params[0].startsWith('booking-phone:')) return { rows: [{}] };
        if (/SELECT id FROM customers WHERE \(CASE .+archived_at IS NULL ORDER BY id LIMIT 2/i.test(sql)) {
            const { normalizePhone } = require('../services/phone');
            const rows = state.customers.filter(item => !item.archived_at && normalizePhone(item.phone).digits === params[0]
                && normalizeContext(item.business_context) === normalizeContext(params[1])).slice(0, 2);
            return { rows, rowCount: rows.length };
        }
        if (/SELECT id FROM customers WHERE phone = \$1/i.test(sql)) {
            const [phone, businessContext] = params;
            const row = state.customers.find(item =>
                item.phone === phone &&
                normalizeContext(item.business_context) === normalizeContext(businessContext)
            );
            return { rows: row ? [{ id: row.id }] : [], rowCount: row ? 1 : 0 };
        }
        if (/^INSERT INTO customers \(business_context, name, phone, instagram, child_name, child_birthday, source\)/i.test(sql)) {
            const row = {
                id: state.nextCustomerId++,
                business_context: params[0],
                name: params[1],
                phone: params[2] || null
            };
            state.customers.push(row);
            return { rows: [{ id: row.id }], rowCount: 1 };
        }
        if (/SELECT id FROM customers WHERE id = \$1 AND (?:COALESCE\(business_context, 'event_genix'\)|CASE WHEN LOWER\(COALESCE\(NULLIF\(BTRIM\(business_context\), ''\), 'event_genix'\)\) IN \('park_zakrevsky', 'park', 'pzp'\) THEN 'event_genix' ELSE LOWER\(COALESCE\(NULLIF\(BTRIM\(business_context\), ''\), 'event_genix'\)\) END) = \$2 LIMIT 1/i.test(sql)) {
            const [id, businessContext] = params;
            const row = state.customers.find(item =>
                Number(item.id) === Number(id) &&
                normalizeContext(item.business_context) === normalizeContext(businessContext)
            );
            return { rows: row ? [{ id: row.id }] : [], rowCount: row ? 1 : 0 };
        }
        if (/^UPDATE customers SET first_visit = LEAST/i.test(sql)) {
            return { rows: [], rowCount: 1 };
        }
        if (sql === "SELECT value FROM price_rules WHERE code='second_host'") {
            return { rows: [{ value: 700 }], rowCount: 1 };
        }
        if (/^INSERT INTO bookings\(id,business_context,linked_to,/i.test(sql) && sql.includes("'anim_extra'")
            || /^UPDATE bookings SET date=\$4, time=\$5, duration=\$6/i.test(sql) && sql.includes("program_id='anim_extra'")) {
            const [id, business_context, linked_to, date, time, duration, line_id, price, room, room_resource_id, status, created_by, extra_data] = params;
            const row = { id, business_context, linked_to, date, time, duration, line_id, price, room, room_resource_id, status, created_by,
                extra_data: testExtraData(extra_data), program_id: 'anim_extra', program_name: 'Extra host', program_code: '+Host', hosts: 1, category: 'animation' };
            if (sql.startsWith('UPDATE')) {
                const previous = state.rows.find(item => item.id === id && item.business_context === business_context
                    && item.linked_to === linked_to && item.program_id === 'anim_extra');
                if (!previous) return { rows: [], rowCount: 0 };
                Object.assign(previous, row);
            } else state.rows.push(row);
            return { rows: [{ ...row }], rowCount: 1 };
        }
        if (/^INSERT INTO bookings /i.test(sql) && /RETURNING \*/i.test(sql)) {
            const row = bookingRowFromInsert(sql, params);
            state.rows.push(row);
            return { rows: [{ ...row }], rowCount: 1 };
        }
        if (/^INSERT INTO bookings /i.test(sql)) {
            const row = bookingRowFromInsert(sql, params);
            state.rows.push(row);
            return { rows: [], rowCount: 1 };
        }
        if (/^INSERT INTO banquet_groups/i.test(sql) && /RETURNING \*/i.test(sql)) {
            if (failBanquetGroupInsert) throw new Error('simulated banquet group insert failure');
            const row = {
                id: params[0],
                business_context: params[1],
                primary_booking_id: params[2],
                customer_id: params[3],
                date: params[4],
                room: params[5],
                guest_arrival_time: params[6],
                group_name: params[7],
                status: 'active',
                source: params[8],
                meta: JSON.parse(params[9] || '{}'),
                created_by_user_id: params[10],
                created_by: params[11],
                updated_by: params[11],
                created_at: '2099-01-01T00:00:00.000Z',
                updated_at: '2099-01-01T00:00:00.000Z'
            };
            state.banquetGroups.push(row);
            return { rows: [{ ...row }], rowCount: 1 };
        }
        if (/^INSERT INTO banquet_group_bookings/i.test(sql) && /RETURNING \*/i.test(sql)) {
            if (failBanquetMembershipInsert) throw new Error('simulated banquet membership insert failure');
            const constantRole = sql.match(/VALUES \(\$1, \$2, \$3, '([^']+)',\s*(\d+)/i);
            const duplicate = state.banquetMemberships.find(item =>
                item.group_id === params[0]
                && normalizeContext(item.business_context) === normalizeContext(params[1])
                && item.booking_id === params[2]
            );
            if (duplicate && /ON CONFLICT DO NOTHING/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            const row = {
                id: state.banquetMemberships.length + 1,
                group_id: params[0],
                business_context: params[1],
                booking_id: params[2],
                role: constantRole ? constantRole[1] : params[3],
                sort_order: constantRole ? Number(constantRole[2]) : params[4],
                created_by_user_id: constantRole ? params[3] : params[5],
                created_by: constantRole ? params[4] : params[6],
                created_at: '2099-01-01T00:00:00.000Z'
            };
            state.banquetMemberships.push(row);
            return { rows: [{ ...row }], rowCount: 1 };
        }
        if (/SELECT b\.\* FROM bookings b WHERE b\.id = \$1/i.test(sql) && /FOR UPDATE/i.test(sql)) {
            const [id, businessContext] = params;
            const row = state.rows.find(item =>
                item.id === id
                && normalizeContext(item.business_context) === normalizeContext(businessContext)
            );
            return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
        }
        if (/SELECT b\.\* FROM bookings b WHERE/i.test(sql)
            && /b\.date = \$2/i.test(sql)
            && /b\.customer_id = \$4/i.test(sql)
            && /FOR UPDATE/i.test(sql)) {
            const [businessContext, date, room, customerId, banquetServiceLineId] = params;
            const rows = state.rows
                .filter(row =>
                    normalizeContext(row.business_context) === normalizeContext(businessContext)
                    && row.date === date
                    && String(row.room || '').trim() === String(room || '').trim()
                    && Number(row.customer_id) === Number(customerId)
                    && String(row.status || 'confirmed').toLowerCase() !== 'cancelled'
                    && !String(row.linked_to || '').trim()
                )
                .sort((left, right) => {
                    const leftPriority = left.line_id === banquetServiceLineId ? 0 : 2;
                    const rightPriority = right.line_id === banquetServiceLineId ? 0 : 2;
                    return leftPriority - rightPriority
                        || String(left.time || '').localeCompare(String(right.time || ''))
                        || String(left.id || '').localeCompare(String(right.id || ''));
                });
            return { rows: rows.map(row => ({ ...row })), rowCount: rows.length };
        }
        if (/SELECT bgb\.id, bgb\.group_id/i.test(sql)
            && /JOIN banquet_groups bg ON bg\.id = bgb\.group_id/i.test(sql)
            && /bgb\.booking_id = ANY\(\$1::text\[\]\)/i.test(sql)) {
            const ids = new Set((params[0] || []).map(String));
            const businessContext = params[1];
            const rows = state.banquetMemberships.flatMap(membership => {
                if (!ids.has(String(membership.booking_id))
                    || normalizeContext(membership.business_context) !== normalizeContext(businessContext)) {
                    return [];
                }
                const group = state.banquetGroups.find(item =>
                    item.id === membership.group_id
                    && normalizeContext(item.business_context) === normalizeContext(businessContext)
                );
                if (!group) return [];
                return [{
                    ...membership,
                    primary_booking_id: group.primary_booking_id,
                    group_status: group.status
                }];
            });
            return { rows, rowCount: rows.length };
        }
        if (/SELECT bg\.\* FROM banquet_groups bg WHERE bg\.id = \$1/i.test(sql) && /FOR UPDATE/i.test(sql)) {
            const [id, businessContext] = params;
            const row = state.banquetGroups.find(item =>
                item.id === id
                && normalizeContext(item.business_context) === normalizeContext(businessContext)
            );
            return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
        }
        if (/SELECT bgb\.\* FROM banquet_group_bookings bgb WHERE bgb\.group_id = \$1/i.test(sql)) {
            const [groupId, businessContext] = params;
            const rows = state.banquetMemberships
                .filter(row => row.group_id === groupId && normalizeContext(row.business_context) === normalizeContext(businessContext))
                .sort((left, right) => Number(left.sort_order || 0) - Number(right.sort_order || 0));
            return { rows: rows.map(row => ({ ...row })), rowCount: rows.length };
        }
        if (/SELECT b\.\* FROM bookings b WHERE b\.id = ANY\(\$1::text\[\]\)/i.test(sql)) {
            const ids = new Set((params[0] || []).map(String));
            const businessContext = params[1];
            const rows = state.rows.filter(row =>
                ids.has(String(row.id))
                && normalizeContext(row.business_context) === normalizeContext(businessContext)
            );
            return { rows: rows.map(row => ({ ...row })), rowCount: rows.length };
        }
        if (/^UPDATE bookings SET extra_data=\$1, updated_at=NOW\(\) WHERE id=\$2/i.test(sql)) {
            const [extraData, id, businessContext] = params;
            const row = state.rows.find(item =>
                String(item.id) === String(id)
                && normalizeContext(item.business_context) === normalizeContext(businessContext)
            );
            if (row) {
                row.extra_data = extraData;
                row.updated_at = '2099-01-02T00:00:00.000Z';
            }
            return { rows: [], rowCount: row ? 1 : 0 };
        }
        if (/SELECT \* FROM bookings WHERE id = \$1 AND (?:COALESCE\(business_context, 'event_genix'\)|CASE WHEN LOWER\(COALESCE\(NULLIF\(BTRIM\(business_context\), ''\), 'event_genix'\)\) IN \('park_zakrevsky', 'park', 'pzp'\) THEN 'event_genix' ELSE LOWER\(COALESCE\(NULLIF\(BTRIM\(business_context\), ''\), 'event_genix'\)\) END) = \$2(?: FOR UPDATE)?/i.test(sql)) {
            const [id, businessContext] = params;
            const row = state.rows.find(item =>
                item.id === id &&
                normalizeContext(item.business_context) === normalizeContext(businessContext)
            );
            return { rows: row ? [{ ...row, extra_data: testExtraData(row.extra_data) }] : [], rowCount: row ? 1 : 0 };
        }
        if (/^SELECT \*, to_char\(date_trunc\('milliseconds', updated_at\)/i.test(sql)) {
            const [id, businessContext] = params;
            const row = state.rows.find(item => item.id === id
                && normalizeContext(item.business_context) === normalizeContext(businessContext));
            return { rows: row ? [{ ...row, updated_at_version_token: String(row.updated_at).replace('T', ' ').slice(0, 23) }] : [], rowCount: row ? 1 : 0 };
        }
        if (/SELECT id, business_context, date, time, line_id, program_id, program_code, label, program_name/i.test(sql) && /FROM bookings b WHERE b\.date = \$1/i.test(sql)) {
            const [date, businessContext] = params;
            const rows = state.rows
                .filter(row =>
                    row.date === date &&
                    normalizeContext(row.business_context) === normalizeContext(businessContext) &&
                    String(row.status || 'confirmed').toLowerCase() !== 'cancelled'
                )
                .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
            return { rows: rows.map(row => ({ ...row })), rowCount: rows.length };
        }
        if (/^UPDATE bookings SET date=\$1, time=\$2, line_id=\$3/i.test(sql) && /RETURNING \*/i.test(sql)) {
            const optimistic = sql.includes("date_trunc('milliseconds'");
            const tailOffset = optimistic ? 1 : 0;
            const id = params[22];
            const businessContext = params[34 + tailOffset];
            const row = state.rows.find(item =>
                item.id === id &&
                normalizeContext(item.business_context) === normalizeContext(businessContext)
            );
            if (!row) return { rows: [], rowCount: 0 };
            if (optimistic) {
                const storedVersion = String(row.updated_at).replace('T', ' ').slice(0, 23);
                const suppliedVersion = String(params[23]).replace('T', ' ').slice(0, 23);
                if (storedVersion !== suppliedVersion) return { rows: [], rowCount: 0 };
            }
            Object.assign(row, {
                date: params[0],
                time: params[1],
                line_id: params[2],
                program_id: params[3],
                program_code: params[4],
                label: params[5],
                program_name: params[6],
                category: params[7],
                duration: params[8],
                price: params[9],
                hosts: params[10],
                second_animator: params[11],
                pinata_filler: params[12],
                costume: params[13],
                room: params[14],
                notes: params[15],
                created_by: params[16],
                linked_to: params[17],
                status: params[18],
                kids_count: params[19],
                group_name: params[20],
                extra_data: params[21],
                customer_id: params[23 + tailOffset],
                payment_method: params[24 + tailOffset],
                pinata_mode: params[25 + tailOffset],
                client_pinata_service_price: params[26 + tailOffset],
                client_pinata_service_note: params[27 + tailOffset],
                pinata_number: params[28 + tailOffset],
                pinata_filler_number: params[29 + tailOffset],
                banquet_guests: params[30 + tailOffset],
                banquet_adults: params[31 + tailOffset],
                banquet_tables: params[32 + tailOffset],
                banquet_menu: params[33 + tailOffset],
                room_resource_id: params[35 + tailOffset],
                updated_at: '2099-01-02T00:00:00.000Z'
            });
            const returned = { ...row };
            if (/AS updated_at_version_token/i.test(sql)) {
                returned.updated_at_version_token = String(row.updated_at).replace('T', ' ').slice(0, 23);
            }
            return { rows: [returned], rowCount: 1 };
        }
        if (/^SELECT id, line_id, price, time, duration FROM bookings WHERE linked_to=\$1 AND business_context=\$2 AND program_id='anim_extra'/i.test(sql)) {
            const rows = state.rows.filter(row => row.linked_to === params[0] && row.program_id === 'anim_extra'
                && normalizeContext(row.business_context) === normalizeContext(params[1]) && row.status !== 'cancelled');
            return { rows, rowCount: rows.length };
        }
        if (/SELECT id, line_id, second_animator, program_id, price FROM bookings WHERE linked_to = \$1/i.test(sql)) {
            const [linkedTo, businessContext] = params;
            const rows = state.rows.filter(row =>
                row.linked_to === linkedTo &&
                (!sql.includes("program_id IS DISTINCT FROM 'anim_extra'") || row.program_id !== 'anim_extra') &&
                normalizeContext(row.business_context) === normalizeContext(businessContext) &&
                row.status !== 'cancelled'
            );
            return { rows: rows.map(row => ({ ...row })), rowCount: rows.length };
        }
        if (/SELECT id FROM bookings WHERE linked_to = \$1 AND (?:COALESCE\(business_context, 'event_genix'\)|CASE WHEN LOWER\(COALESCE\(NULLIF\(BTRIM\(business_context\), ''\), 'event_genix'\)\) IN \('park_zakrevsky', 'park', 'pzp'\) THEN 'event_genix' ELSE LOWER\(COALESCE\(NULLIF\(BTRIM\(business_context\), ''\), 'event_genix'\)\) END) = \$2/i.test(sql)) {
            const [linkedTo, businessContext] = params;
            const rows = state.rows.filter(row =>
                row.linked_to === linkedTo &&
                normalizeContext(row.business_context) === normalizeContext(businessContext) &&
                row.status !== 'cancelled'
            );
            return { rows: rows.map(row => ({ id: row.id })), rowCount: rows.length };
        }
        if (/^DELETE FROM bookings WHERE id = \$1/i.test(sql)) {
            const [id, businessContext] = params;
            const before = state.rows.length;
            state.rows = state.rows.filter(row =>
                !(row.id === id && normalizeContext(row.business_context) === normalizeContext(businessContext))
            );
            return { rows: [], rowCount: before - state.rows.length };
        }
        if (/^UPDATE bookings SET date=\$1, time=\$2, duration=\$3, status=\$4, room=\$5/i.test(sql)) {
            const id = params[11];
            const businessContext = params[12];
            const row = state.rows.find(item =>
                item.id === id &&
                normalizeContext(item.business_context) === normalizeContext(businessContext) &&
                item.status !== 'cancelled'
            );
            if (row) {
                Object.assign(row, {
                    date: params[0],
                    time: params[1],
                    duration: params[2],
                    status: params[3],
                    room: params[4],
                    pinata_filler: params[5],
                    pinata_mode: params[6],
                    client_pinata_service_price: params[7],
                    client_pinata_service_note: params[8],
                    pinata_number: params[9],
                    pinata_filler_number: params[10],
                    room_resource_id: params[13],
                    updated_at: '2099-01-02T00:00:00.000Z'
                });
            }
            return { rows: [], rowCount: row ? 1 : 0 };
        }
        if (/^INSERT INTO history/i.test(sql)) {
            const scoped = params.length === 4;
            state.histories.push({
                businessContext: scoped ? params[0] : 'event_genix',
                action: scoped ? params[1] : params[0],
                username: scoped ? params[2] : params[1],
                data: JSON.parse(scoped ? params[3] : params[2])
            });
            return { rows: [], rowCount: 1 };
        }
        if (/^(?:SELECT id, amount, description, date, payment_method|UPDATE|DELETE).*finance_transactions/i.test(sql)) {
            return { rows: [], rowCount: 0 };
        }
        if (/^SELECT pg_advisory_xact_lock\( hashtextextended\(\$1::text, 0\) \)$/.test(sql)
            && /finance/i.test(String(params[0]))) {
            return { rows: [], rowCount: 1 };
        }
        if (/FROM finance_categories/i.test(sql)) {
            return { rows: [{ id: 5 }], rowCount: 1 };
        }
        if (/^INSERT INTO finance_transactions/i.test(sql)) {
            state.financeAttempts += 1;
            throw new Error('missing finance category');
        }
        if (/SELECT \* FROM bookings b WHERE b\.id = ANY\(\$1::text\[\]\)/i.test(sql)) {
            const ids = new Set((params[0] || []).map(String));
            const businessContext = params[1];
            const rows = state.rows.filter(row =>
                ids.has(String(row.id)) &&
                normalizeContext(row.business_context) === normalizeContext(businessContext) &&
                row.status !== 'cancelled'
            );
            return { rows: rows.map(row => ({ ...row })), rowCount: rows.length };
        }
        if (/SELECT b\.id FROM bookings b WHERE b\.date = \$1/i.test(sql)) {
            const [date, businessContext, id] = params;
            const row = state.rows.find(item =>
                item.date === date &&
                normalizeContext(item.business_context) === normalizeContext(businessContext) &&
                item.id === id &&
                item.status !== 'cancelled'
            );
            return { rows: row ? [{ id: row.id }] : [], rowCount: row ? 1 : 0 };
        }
        if (/SELECT id, date, time, duration, room, status, linked_to, label, program_code, program_name, group_name FROM bookings WHERE date = \$1 AND room = \$2/i.test(sql)) {
            const [date, room, businessContext, excludedId] = params;
            const rows = state.rows.filter(row =>
                row.date === date &&
                row.room === room &&
                normalizeContext(row.business_context) === normalizeContext(businessContext) &&
                row.status !== 'cancelled' &&
                row.id !== excludedId &&
                !String(row.linked_to || '').trim()
            );
            return { rows: rows.map(row => ({ ...row })), rowCount: rows.length };
        }
        if (/SELECT id, time, duration, label, program_code FROM bookings\s+WHERE date = \$1 AND room = \$2/i.test(sql)) {
            const [date, room, businessContext, excludeIds] = params;
            const excluded = testExcludeIdSet(excludeIds || []);
            const rows = state.rows.filter(row =>
                row.date === date &&
                row.room === room &&
                normalizeContext(row.business_context) === normalizeContext(businessContext) &&
                row.status !== 'cancelled' &&
                !excluded.has(String(row.id))
            );
            return { rows: rows.map(row => ({ ...row })), rowCount: rows.length };
        }
        if (/SELECT 1 FROM booking_banquet_links/i.test(sql)) {
            const [businessContext, bookingA, bookingB, relationTypes] = params;
            const relationSet = new Set(Array.isArray(relationTypes) ? relationTypes : [relationTypes]);
            const found = state.links.find(link =>
                link.business_context === businessContext &&
                link.booking_a_id === bookingA &&
                link.booking_b_id === bookingB &&
                relationSet.has(link.relation_type)
            );
            return { rows: found ? [{ '?column?': 1 }] : [], rowCount: found ? 1 : 0 };
        }
        if (/^DELETE FROM booking_banquet_links/i.test(sql)) {
            const [businessContext, bookingA, bookingB, relationType] = params;
            const before = state.links.length;
            state.links = state.links.filter(link =>
                !(link.business_context === businessContext
                    && link.booking_a_id === bookingB
                    && link.booking_b_id === bookingA
                    && link.relation_type === relationType)
            );
            return { rows: [], rowCount: before - state.links.length };
        }
        if (/INSERT INTO booking_banquet_links/i.test(sql)) {
            const [businessContext, bookingA, bookingB, relationType, label, createdByUserId, createdBy] = params;
            const existing = state.links.find(link =>
                link.business_context === businessContext
                && link.booking_a_id === bookingA
                && link.booking_b_id === bookingB
                && link.relation_type === relationType
            );
            if (existing) {
                existing.label = label || existing.label;
                return { rows: [{ ...existing }], rowCount: 1 };
            }
            const row = {
                id: state.links.length + 1,
                business_context: businessContext,
                booking_a_id: bookingA,
                booking_b_id: bookingB,
                relation_type: relationType,
                label,
                created_by_user_id: createdByUserId,
                created_by: createdBy,
                created_at: '2099-01-01T00:00:00.000Z'
            };
            state.links.push(row);
            return { rows: [{ ...row }], rowCount: 1 };
        }
        if (/^UPDATE banquet_groups SET updated_at = NOW\(\), updated_by = \$3/i.test(sql)) {
            const [groupId, businessContext, updatedBy] = params;
            const row = state.banquetGroups.find(item =>
                item.id === groupId
                && normalizeContext(item.business_context) === normalizeContext(businessContext)
            );
            if (row) {
                row.updated_at = '2099-01-02T00:00:00.000Z';
                row.updated_by = updatedBy;
            }
            return { rows: [], rowCount: row ? 1 : 0 };
        }
        if (/^INSERT INTO lines_by_date \(business_context, date, line_id, name, color, from_sheet\)/i.test(sql)) {
            return { rows: [], rowCount: 1 };
        }
        if (/FROM tasks WHERE COALESCE\(business_context, 'event_genix'\) = \$1/i.test(sql)
            && /source_module = \$4/i.test(sql)) {
            return { rows: [], rowCount: 0 };
        }
        if (/FROM booking_banquet_links WHERE business_context = \$1/i.test(sql)) {
            const [businessContext, relationTypes, ids] = params;
            const relationSet = new Set(Array.isArray(relationTypes) ? relationTypes : [relationTypes]);
            const visible = new Set(Array.isArray(ids) ? ids.map(String) : []);
            const rows = state.links.filter(link =>
                link.business_context === businessContext &&
                relationSet.has(link.relation_type) &&
                visible.has(String(link.booking_a_id)) &&
                visible.has(String(link.booking_b_id))
            );
            return { rows: rows.map(row => ({ ...row })), rowCount: rows.length };
        }
        // The chat card of a changed event is switched off by default.
        if (/^SELECT 1 FROM rule_definitions WHERE code = \$1 AND is_active$/.test(sql.trim())) return { rows: [] };
        throw new Error(`Unexpected booking create durability query: ${sql}`);
    }

    return {
        state,
        pool: {
            query,
            connect: async () => ({
                query,
                release: () => { state.released += 1; }
            })
        }
    };
}

async function listen(app) {
    return new Promise(resolve => {
        const server = app.listen(0, () => {
            resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
        });
    });
}

async function withApp(dbOptions, fn) {
    clearModules();
    const { pool, state } = makeDb(dbOptions);
    const checkRoomConflict = dbOptions.checkRoomConflict
        || (dbOptions.stateBackedRoomConflicts ? stateBackedRoomConflict(state) : async () => null);
    const checkServerConflicts = dbOptions.checkServerConflicts
        || (dbOptions.stateBackedLineConflicts ? stateBackedLineConflict(state) : async () => ({ overlap: false }));
    installMock('../db', {
        pool,
        generateBookingNumber: async () => `BK-2099-${String(state.nextBookingSeq++).padStart(4, '0')}`
    });
    installMock('../middleware/auth', {
        authenticateToken: (req, _res, next) => {
            req.user = { id: 1, username: 'creator-user', role: 'creator' };
            next();
        },
        requireAction: () => (_req, _res, next) => next()
    });
    installMock('../services/booking', {
        validateDate: value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')),
        validateTime: value => /^\d{2}:\d{2}$/.test(String(value || '')),
        validateId: value => Boolean(value),
        validateBanquetCreationContext: value => {
            if (!value) return { valid: true, context: null, code: null, error: null };
            const mode = String(value.mode || '').trim().toLowerCase();
            const groupId = String(value.groupId || '').trim() || null;
            const guestArrivalTime = String(value.guestArrivalTime || '').trim() || null;
            if (!['new', 'existing'].includes(mode)) {
                return { valid: false, context: null, code: 'BANQUET_CONTEXT_MODE_INVALID', error: 'Invalid banquet context mode' };
            }
            if (mode === 'new' && !/^\d{2}:\d{2}$/.test(guestArrivalTime || '')) {
                return { valid: false, context: null, code: 'GUEST_ARRIVAL_TIME_REQUIRED', error: 'guestArrivalTime is required' };
            }
            if (mode === 'existing' && !groupId) {
                return { valid: false, context: null, code: 'BANQUET_GROUP_ID_REQUIRED', error: 'groupId is required' };
            }
            return { valid: true, context: { mode, groupId, guestArrivalTime }, code: null, error: null };
        },
        mapBookingRow,
        normalizeBookingStatus: (value, fallback = 'confirmed') => {
            if (value === undefined || value === null || value === '') return fallback;
            return ['confirmed', 'preliminary', 'cancelled'].includes(String(value).trim().toLowerCase())
                ? String(value).trim().toLowerCase()
                : null;
        },
        lockBookingConflictResources: dbOptions.lockBookingConflictResources || (async () => []),
        isLineConflictBlockingLine: value => {
            const lineId = String(value || '').trim().toLowerCase();
            return Boolean(lineId && lineId !== 'banquet-service' && lineId !== 'room-takeaway');
        },
        isRoomConflictBlockingRoom: value => {
            const room = String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
            return Boolean(room && room !== 'інше' && room !== 'other' && room !== 'на виніс' && room !== 'room-takeaway');
        },
        BANQUET_SERVICE_LINE_ID: 'banquet-service',
        checkServerConflicts,
        checkServerDuplicate: async () => null,
        checkRoomConflict,
        timeToMinutes: value => {
            const [h, m] = String(value).split(':').map(Number);
            return h * 60 + m;
        },
        minutesToTime: value => {
            const minutes = Number(value) || 0;
            return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
        },
        validateBookingWithinWorkingHours: (booking = {}, options = {}) => {
            const date = String(booking.date || '').slice(0, 10);
            const time = String(booking.time || '').slice(0, 5);
            const duration = Number(booking.duration || 0);
            const existing = options.existingBooking || null;
            if (
                options.allowUnchangedLegacy
                && existing
                && String(existing.date || '').slice(0, 10) === date
                && String(existing.time || '').slice(0, 5) === time
                && Number(existing.duration || 0) === duration
            ) {
                return { valid: true };
            }
            const [year, month, day] = date.split('-').map(Number);
            const weekend = [0, 6].includes(new Date(Date.UTC(year, month - 1, day)).getUTCDay());
            const start = weekend ? 600 : 720;
            const end = 1200;
            const [hours, minutes] = time.split(':').map(Number);
            const startMinutes = (hours * 60) + minutes;
            if (startMinutes < start || startMinutes > end || startMinutes + duration > end) {
                return {
                    valid: false,
                    code: 'BOOKING_OUTSIDE_WORKING_HOURS',
                    error: `Booking must be within working hours ${weekend ? '10:00' : '12:00'}-20:00`,
                    details: { date, time, duration }
                };
            }
            return { valid: true };
        }
    });
    installMock('../services/timelineResources', {
        listTimelineResources: async () => ([
            { resourceId: 'room-a', type: 'room', name: 'Room A', isActive: true, metadata: {} },
            { resourceId: 'room-pony', type: 'room', name: '\u041f\u043e\u043d\u0456', isActive: true, metadata: {} }
        ]),
        canonicalizeBookingRoomResource: async (_queryable, businessContext, booking, options = {}) => {
            if (businessContext !== 'event_genix') return null;
            const resources = [
                { resourceId: 'room-a', type: 'room', name: 'Room A', isActive: true },
                { resourceId: 'room-pony', type: 'room', name: '\u041f\u043e\u043d\u0456', isActive: true }
            ];
            const requestedId = booking.roomResourceId || booking.room_resource_id || '';
            const resource = resources.find(item => item.resourceId === requestedId || item.name === booking.room)
                || (requestedId && booking.room ? {
                    resourceId: requestedId,
                    type: 'room',
                    name: booking.room,
                    isActive: true
                } : null)
                || (!requestedId && booking.room ? {
                    resourceId: `room-${String(booking.room).toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'legacy'}`,
                    type: 'room',
                    name: booking.room,
                    isActive: true
                } : null);
            if (!resource) {
                if (!options.required) return null;
                const error = new Error('Room must be selected from the active room catalog');
                error.code = 'ROOM_RESOURCE_UNRESOLVED';
                error.statusCode = 400;
                throw error;
            }
            booking.room = resource.name;
            booking.roomResourceId = resource.resourceId;
            booking.room_resource_id = resource.resourceId;
            return resource;
        },
        activeEventGenixRoomIdentityRequired: (booking = {}, businessContext = 'event_genix') => (
            businessContext === 'event_genix'
            && String(booking.status || 'confirmed').trim().toLowerCase() !== 'cancelled'
        ),
        resolveRoomTimelineResourceIdentity: (resources, booking) => {
            const room = String(booking.room || '').trim();
            const resource = resources.find(item => item.name === room);
            return resource
                ? {
                    resourceId: resource.resourceId,
                    resourceName: resource.name,
                    legacyRoomName: room,
                    status: 'active',
                    diagnosticReason: null,
                    assignmentAllowed: true
                }
                : {
                    resourceId: 'room-quarantine',
                    resourceName: 'Невідома / неактивна кімната',
                    legacyRoomName: room,
                    status: 'custom',
                    diagnosticReason: 'custom_room',
                    assignmentAllowed: false
                };
        },
        findTimelineResource: async (_queryable, businessContext, resourceId) => {
            if (businessContext === 'maysternya_doli' && resourceId === 'md-consult-room') {
                return {
                    resourceId: 'md-consult-room',
                    type: 'specialist',
                    name: 'Онлайн',
                    color: '#14b8a6',
                    capacity: 1
                };
            }
            if (businessContext === 'dar' && resourceId === 'specialist-main') {
                return {
                    resourceId: 'specialist-main',
                    type: 'specialist',
                    name: 'Specialist',
                    color: '#0EA586',
                    capacity: 1
                };
            }
            return null;
        },
        findTimelineResourceByName: async () => null,
        getTimelineDisplaySettings: async (_queryable, businessContext) => (
            businessContext === 'maysternya_doli' || businessContext === 'dar'
                ? { mode: 'simple', resourceModel: 'specialist' }
                : { mode: 'park' }
        ),
        resourceTypeForDisplayMode: mode => (mode === 'simple' ? 'specialist' : null)
    });
    installMock('../services/telegram', { notifyTelegram: async () => null });
    installMock('../services/bookingAutomation', { processBookingAutomation: async () => null });
    installMock('../services/leadBookingLink', {
        attachLeadBookingLink: async () => null,
        ensureLeadForBooking: async () => {
            state.leadAttempts += 1;
            if (dbOptions?.leadHandoffError) throw dbOptions.leadHandoffError;
            if (dbOptions?.leadHandoffFails) throw new Error('legacy leads schema mismatch');
            return { attached: false };
        }
    });
    installMock('../services/banquetMenuTaskSync', {
        syncBanquetActualMenuTask: async () => ({ action: 'skipped_by_booking_create_durability_harness' })
    });
    if (!dbOptions.realPackage) installMock('../services/bookingPackage', {
        normalizeMenuPosition: require('../services/bookingPackage').normalizeMenuPosition,
        applyBookingPackage: booking => booking,
        applyBookingPackageEntryCharge: async (_queryable, booking) => booking,
        hasBookingPackageInput: () => false,
        bookingPackageAudit: () => ({})
    });
    installMock('../services/websocket', { broadcastBookingEvent: () => null });
    installMock('../services/eventBus', { publish: () => null, publishInTransaction: async () => null });
    installMock('../routes/dashboard', { triggerAlertBroadcast: () => null });

    const app = express();
    app.use(express.json());
    app.use('/api/bookings', require('../routes/bookings'));
    const { server, baseUrl } = await listen(app);
    try {
        await fn({ baseUrl, state });
    } finally {
        await new Promise(resolve => server.close(resolve));
        clearModules();
    }
}

async function createBooking(baseUrl, overrides = {}, options = {}) {
    const payload = {
        businessContext: 'event_genix',
        date: '2099-02-10',
        time: '15:30',
        lineId: 'line-1',
        room: 'Room A',
        programId: 'anim-60',
        programCode: 'AN',
        label: 'AN(60)',
        programName: 'Animation',
        category: 'animation',
        duration: 60,
        price: 1500,
        status: 'confirmed',
        createdBy: 'creator-user',
        ...overrides
    };
    const url = new URL(`${baseUrl}/api/bookings`);
    if (options.timelineView) url.searchParams.set('timelineView', options.timelineView);
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data, timelineView: res.headers.get('x-timeline-view') };
}

async function withMockedKyivNow(iso, fn) {
    mock.timers.enable({ apis: ['Date'], now: new Date(iso) });
    try {
        return await fn();
    } finally {
        mock.timers.reset();
    }
}

function kitchenOperationalTimePayload(overrides = {}) {
    return {
        date: '2026-06-18',
        time: '12:15',
        lineId: 'banquet-service',
        room: 'Room A',
        programId: null,
        programCode: 'KITCHEN',
        label: 'Kitchen',
        programName: 'Kitchen order',
        category: 'custom',
        duration: 60,
        price: 1340,
        hosts: 0,
        banquetGuests: 22,
        banquetMenu: 'Kitchen order',
        extraData: {
            bookingWorkspace: { scenario: 'kitchen_only' },
            bookingPackage: {
                schemaVersion: 2,
                programBasePrice: 0,
                positionsSubtotal: 1340,
                finalTotal: 1340,
                menuPositions: [
                    { id: 'item-1', title: 'Fruit plate', quantity: 2, unitPrice: 400, subtotal: 800, servingTime: '18:18' }
                ],
                serviceEvents: [
                    { id: 'service-event-1', type: 'drinks', title: 'Напої', time: '19:15' }
                ]
            }
        },
        ...overrides
    };
}

async function createFullBooking(baseUrl, overrides = {}, options = {}) {
    const main = {
        businessContext: 'event_genix',
        date: '2099-02-13',
        time: '13:00',
        lineId: 'line-main',
        lineName: 'Anna',
        room: 'Room A',
        programId: 'paper-show',
        programCode: 'PAPER',
        label: 'Paper(30)',
        programName: 'Paper Show',
        category: 'show',
        duration: 30,
        price: 1600,
        hosts: 2,
        secondAnimator: 'Second Animator',
        status: 'confirmed',
        createdBy: 'creator-user',
        extraData: {
            timelineIdentity: {
                businessContext: 'event_genix',
                resourceId: 'line-main',
                lineId: 'line-main',
                resourceType: 'animator',
                resourceName: 'Anna',
                source: 'booking_form'
            }
        },
        ...overrides.main
    };
    const linked = overrides.linked ?? [{
        date: main.date,
        time: main.time,
        lineId: 'line-second',
        lineName: 'Second Animator',
        programId: main.programId,
        programCode: main.programCode,
        label: main.label,
        programName: main.programName,
        category: main.category,
        duration: main.duration,
        price: 0,
        hosts: main.hosts,
        secondAnimator: 'Second Animator',
        room: main.room,
        status: main.status,
        createdBy: main.createdBy
    }];
    const body = { main, linked, confirmedPastDate: overrides.confirmedPastDate };
    if (Array.isArray(overrides.banquetActivities)) {
        body.banquetActivities = overrides.banquetActivities;
    }
    if (overrides.banquetContext) body.banquetContext = overrides.banquetContext;
    const url = new URL(`${baseUrl}/api/bookings/full`);
    if (options.timelineView) url.searchParams.set('timelineView', options.timelineView);
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data, timelineView: res.headers.get('x-timeline-view') };
}

test('per-child programs reject invalid input before insert, including a second activity', async () => {
    const workshop = {
        programId: 'workshop-test', programName: 'Workshop', category: 'masterclass',
        programCode: 'MK', label: 'Workshop', price: 540, hosts: 1, duration: 30
    };
    await withApp({}, async ({ baseUrl, state }) => {
        for (const kidsCount of [null, '', 0, -1, 2.5, '8abc', true, 51, 999]) {
            const response = await createBooking(baseUrl, { ...workshop, kidsCount });
            assert.equal(response.status, 422, JSON.stringify(response));
            assert.equal(response.data.code, 'BOOKING_CHILD_COUNT_REQUIRED');
        }
        const response = await createFullBooking(baseUrl, {
            main: { programId: 'anim-60', hosts: 1, secondAnimator: null },
            linked: [],
            banquetActivities: [{
                ...workshop, date: '2099-02-13', time: '14:00', lineId: 'line-second',
                lineName: 'Second Animator', room: 'Room A', status: 'confirmed', createdBy: 'creator-user'
            }]
        });
        assert.equal(response.status, 422, JSON.stringify(response));
        assert.equal(response.data.code, 'BOOKING_CHILD_COUNT_REQUIRED');
        assert.equal(state.rows.length, 0);
    });
    for (const count of [1, 8, 50]) {
        await withApp({}, async ({ baseUrl, state }) => {
            const result = await createBooking(baseUrl, { ...workshop, kidsCount: String(count) });
            assert.equal(result.status, 200, JSON.stringify(result));
            assert.equal(state.rows[0].kids_count, count);
            assert.equal(state.rows[0].price, 540 * count);
        });
    }
});

function earlierPinataRow(overrides = {}) {
    return {
        id: 'BK-2099-PINATA-EARLIER',
        business_context: 'event_genix',
        date: '2099-02-13',
        time: '13:40',
        line_id: 'line-second',
        program_id: 'pinata',
        program_code: 'PIN',
        label: 'Pinata',
        program_name: 'Pinata',
        category: 'pinata',
        duration: 15,
        price: 700,
        hosts: 1,
        second_animator: null,
        pinata_filler: null,
        pinata_mode: 'park',
        pinata_number: 'QA-EARLIER-01',
        pinata_filler_number: null,
        client_pinata_service_price: null,
        client_pinata_service_note: null,
        room: 'Room A',
        notes: null,
        created_by: 'creator-user',
        linked_to: null,
        status: 'confirmed',
        kids_count: null,
        group_name: null,
        extra_data: null,
        customer_id: 701,
        payment_method: null,
        banquet_guests: null,
        banquet_adults: null,
        banquet_tables: null,
        banquet_menu: null,
        created_at: '2099-01-01T00:00:00.000Z',
        updated_at: '2099-01-01T00:00:00.000Z',
        ...overrides
    };
}

async function updateBooking(baseUrl, id, payload) {
    const res = await fetch(`${baseUrl}/api/bookings/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
}

test('booking token-only update locks atomically and rejects reuse of its stale token', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const created = await createBooking(baseUrl);
        assert.equal(created.status, 200, JSON.stringify(created.data));
        const id = created.data.booking.id;
        const token = '2099-01-01 00:00:00.000';
        const saved = await updateBooking(baseUrl, id, { notes: 'first token edit', updatedAtVersion: token });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        assert.equal(saved.data.booking.updatedAtVersion, '2099-01-02 00:00:00.000');
        const write = state.queries.find(item => /^UPDATE bookings SET date=/.test(item.sql));
        assert.match(write.sql, /to_char\(date_trunc\('milliseconds', updated_at\)/);
        assert.equal(write.params[23], token);
        assert.equal(write.params[35], 'event_genix');
        const stale = await updateBooking(baseUrl, id, { notes: 'stale overwrite', updatedAtVersion: token });
        assert.equal(stale.status, 409, JSON.stringify(stale.data));
        assert.equal(stale.data.conflict, true);
        assert.equal(stale.data.currentData.updatedAtVersion, '2099-01-02 00:00:00.000');
        assert.equal(state.rows.find(row => row.id === id).notes, 'first token edit');
    });
});

test('booking version token takes precedence over a legacy ISO timestamp', async () => {
    await withApp({}, async ({ baseUrl }) => {
        const created = await createBooking(baseUrl);
        const saved = await updateBooking(baseUrl, created.data.booking.id, {
            notes: 'raw timestamp token wins',
            updatedAtVersion: '2099-01-01 00:00:00.000',
            updatedAt: '1999-01-01T00:00:00.000Z'
        });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
    });
});

test('legacy booking ISO locking still rejects stale writes and token writes stay tenant scoped', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const created = await createBooking(baseUrl);
        const id = created.data.booking.id;
        const saved = await updateBooking(baseUrl, id, { notes: 'legacy edit', updatedAt: '2099-01-01T00:00:00.000Z' });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        const stale = await updateBooking(baseUrl, id, { notes: 'legacy stale', updatedAt: '2099-01-01T00:00:00.000Z' });
        assert.equal(stale.status, 409, JSON.stringify(stale.data));
        state.rows.find(row => row.id === id).business_context = 'dar';
        const tenantDenied = await updateBooking(baseUrl, id, { notes: 'wrong tenant', updatedAtVersion: '2099-01-02 00:00:00.000' });
        assert.equal(tenantDenied.status, 404, JSON.stringify(tenantDenied.data));
        assert.equal(state.rows.find(row => row.id === id).notes, 'legacy edit');
    });
});

function timelineProjectionSnapshot(booking = {}) {
    const projection = booking.timelineProjection || {};
    return {
        timelineView: projection.timelineView || null,
        resourceType: projection.resourceType || null,
        resourceId: projection.resourceId || null,
        resourceName: projection.resourceName || null,
        lineId: projection.lineId || null,
        visibleInAnimatorTimeline: projection.visibleInAnimatorTimeline,
        visibleInRoomTimeline: projection.visibleInRoomTimeline,
        displaySurface: projection.displaySurface || null,
        hiddenReason: projection.hiddenReason || null,
        businessContext: projection.businessContext || null,
        date: projection.date || null
    };
}

test('booking create response projection is derived from the request timeline view', () => {
    const source = read('routes', 'bookings.js');

    assert.match(source, /function timelineViewFromRequest\(req, fallback = 'animators'\)/);
    assert.match(source, /let allCreatedBookings = \[booking, \.\.\.linkedBookings\]/);
    assert.match(source, /allCreatedBookings = await attachRoomTimelineResourceResolution\(client, allCreatedBookings, businessContext\)/);
    assert.match(source, /allBookings = await attachRoomTimelineResourceResolution\(client, allBookings, businessContext\)/);
    assert.match(source, /projectCreatedBookingsForTimelineResponse\(allCreatedBookings, timelineView\)/);
    assert.match(source, /projectCreatedBookingsForTimelineResponse\(allBookings, timelineView\)/);
    assert.doesNotMatch(source, /projectCreatedBookingsForTimelineResponse\(allBookings,\s*['"]animators['"]\)/);
});

test('POST /api/bookings keeps booking durable when optional finance write fails', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createBooking(baseUrl);

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.serverVerified, true);
        assert.equal(res.data.booking.id, 'BK-2099-0001');
        assert.equal(res.data.booking.serverVerified, true);
        assert.deepEqual(res.data.allBookings.map(item => item.id), ['BK-2099-0001']);
        assert.equal(res.data.projection.bookings[0].resourceId, 'line-1');
        assert.equal(state.rows.length, 1);
        assert.equal(state.financeAttempts, 1);
        assert.ok(state.tx.includes('SAVEPOINT booking_finance_optional_step'));
        assert.ok(state.tx.includes('ROLLBACK TO SAVEPOINT booking_finance_optional_step'));
        assert.ok(state.tx.includes('RELEASE SAVEPOINT booking_finance_optional_step'));
        assert.ok(state.tx.includes('COMMIT'));
    });
});

test('POST /api/bookings with a certificate code denies a missing current principal before creating a booking', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createBooking(baseUrl, { certificateCode: 'CERT-2099-00001' });

        assert.equal(res.status, 403, JSON.stringify(res.data));
        assert.equal(res.data.code, 'certificate_redemption_denied');
        assert.equal(state.rows.length, 0);
        assert.ok(state.tx.includes('BEGIN'));
        assert.ok(state.tx.includes('ROLLBACK'));
        assert.ok(
            state.queries.every(query => !/^UPDATE certificates SET/i.test(query.sql)),
            'booking creation must not redeem a certificate directly'
        );
    });
});

test('POST /api/bookings/full rejects a certificate instead of silently dropping it', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createFullBooking(baseUrl, { main: { certificateCode: 'CERT-2099-00001' } });
        assert.equal(res.status, 422);
        assert.equal(res.data.code, 'certificate_single_booking_required');
        assert.equal(state.rows.length, 0);
    });
});

test('POST /api/bookings creates booking and banquet arrival atomically from explicit new context', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createBooking(baseUrl, {
            time: '13:00',
            banquetContext: { mode: 'new', groupId: null, guestArrivalTime: '12:30' }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.booking.time, '13:00');
        assert.equal(res.data.banquetGroup.group.guestArrivalTime, '12:30');
        assert.equal(state.rows.length, 1);
        assert.equal(state.banquetGroups.length, 1);
        assert.equal(state.banquetGroups[0].guest_arrival_time, '12:30');
        assert.equal(state.banquetMemberships.length, 1);
        assert.equal(state.banquetMemberships[0].booking_id, res.data.booking.id);
        assert.equal(state.banquetMemberships[0].role, 'primary');
        assert.ok(state.tx.includes('COMMIT'));
    });
});

test('POST /api/bookings persists edited bookingTime 12:30 while keeping guest arrival independent', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createBooking(baseUrl, {
            time: '12:30',
            notes: 'Operator note survives time edit',
            banquetContext: { mode: 'new', groupId: null, guestArrivalTime: '11:45' }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.booking.time, '12:30');
        assert.equal(res.data.banquetGroup.group.guestArrivalTime, '11:45');
        assert.equal(state.rows.length, 1);
        assert.equal(state.rows[0].time, '12:30');
        assert.equal(state.rows[0].notes, 'Operator note survives time edit');
        assert.equal(state.banquetGroups.length, 1);
        assert.equal(state.banquetGroups[0].guest_arrival_time, '11:45');
    });
});

test('POST /api/bookings rejects weekday booking before opening hours', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createBooking(baseUrl, {
            date: '2099-02-13',
            time: '11:45',
            duration: 15
        });

        assert.equal(res.status, 400, JSON.stringify(res.data));
        assert.equal(res.data.code, 'BOOKING_OUTSIDE_WORKING_HOURS');
        assert.equal(state.rows.length, 0);
    });
});

test('POST /api/bookings accepts the last valid weekday slot', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createBooking(baseUrl, {
            date: '2099-02-13',
            time: '19:30',
            duration: 30,
            lineId: 'line-main',
            lineName: 'Anna'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(state.rows[0].time, '19:30');
        assert.equal(state.rows[0].duration, 30);
    });
});

test('POST /api/bookings/full rejects linked booking ending after closing hours', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createFullBooking(baseUrl, {
            main: {
                date: '2099-02-14',
                time: '19:00',
                duration: 30
            },
            linked: [{
                date: '2099-02-14',
                time: '19:45',
                lineId: 'line-second',
                room: 'Room A',
                programId: 'paper-show',
                programCode: 'PAPER',
                label: 'Paper(30)',
                programName: 'Paper Show',
                category: 'show',
                duration: 30,
                price: 0,
                hosts: 1,
                status: 'confirmed',
                createdBy: 'creator-user'
            }]
        });

        assert.equal(res.status, 400, JSON.stringify(res.data));
        assert.equal(res.data.code, 'BOOKING_OUTSIDE_WORKING_HOURS');
        assert.equal(state.rows.length, 0);
    });
});

test('PUT /api/bookings/:id allows unchanged legacy out-of-hours booking metadata edit', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        state.customers.push({
            id: 701,
            business_context: 'event_genix',
            name: 'Legacy Customer',
            phone: '+380000000701'
        });
        state.rows.push(earlierPinataRow({
            id: 'BK-2099-LEGACY',
            date: '2099-02-13',
            time: '10:00',
            duration: 60,
            line_id: 'line-main',
            room: 'Room A',
            category: 'animation',
            program_id: 'anim-60',
            program_code: 'AN',
            label: 'Legacy booking',
            program_name: 'Legacy booking',
            extra_data: null
        }));

        const res = await updateBooking(baseUrl, 'BK-2099-LEGACY', {
            notes: 'metadata-only legacy edit',
            room: 'Room A'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(state.rows.find(row => row.id === 'BK-2099-LEGACY').time, '10:00');
        assert.equal(state.rows.find(row => row.id === 'BK-2099-LEGACY').notes, 'metadata-only legacy edit');
    });
});

test('PUT /api/bookings/:id blocks changed legacy out-of-hours time', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        state.rows.push(earlierPinataRow({
            id: 'BK-2099-LEGACY',
            date: '2099-02-13',
            time: '10:00',
            duration: 60,
            line_id: 'line-main',
            room: 'Room A',
            category: 'animation',
            program_id: 'anim-60',
            program_code: 'AN',
            label: 'Legacy booking',
            program_name: 'Legacy booking',
            extra_data: null
        }));

        const res = await updateBooking(baseUrl, 'BK-2099-LEGACY', {
            time: '10:15',
            room: 'Room A'
        });

        assert.equal(res.status, 400, JSON.stringify(res.data));
        assert.equal(res.data.code, 'BOOKING_OUTSIDE_WORKING_HOURS');
        assert.equal(state.rows.find(row => row.id === 'BK-2099-LEGACY').time, '10:00');
    });
});

test('POST /api/bookings/full persists the complete 12:15 to 12:30 multi-activity shift payload', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createFullBooking(baseUrl, {
            main: {
                time: '12:30',
                duration: 30,
                hosts: 1,
                secondAnimator: null,
                notes: 'Draft survives the 12:15 to 12:30 shift',
                extraData: {
                    multiActivity: {
                        shiftedFrom: '12:15',
                        shiftedTo: '12:30',
                        schedule: [
                            { programId: 'paper-show', startTime: '12:30', duration: 30 },
                            { programId: 'quest-60', startTime: '13:00', duration: 45 },
                            { programId: 'anim-60', startTime: '13:45', duration: 15 }
                        ]
                    }
                }
            },
            linked: [],
            banquetActivities: [
                {
                    date: '2099-02-13',
                    time: '13:00',
                    lineId: 'line-second',
                    lineName: 'Second Animator',
                    room: 'Room A',
                    programId: 'quest-60',
                    programCode: 'QUEST',
                    label: 'Quest shifted',
                    programName: 'Quest shifted',
                    category: 'quest',
                    duration: 45,
                    price: 0,
                    hosts: 1,
                    status: 'confirmed',
                    createdBy: 'creator-user'
                },
                {
                    date: '2099-02-13',
                    time: '13:45',
                    lineId: 'line-main',
                    lineName: 'Anna',
                    room: 'Room A',
                    programId: 'anim-60',
                    programCode: 'ANIM',
                    label: 'Animation shifted',
                    programName: 'Animation shifted',
                    category: 'animation',
                    duration: 15,
                    price: 1500,
                    hosts: 1,
                    status: 'confirmed',
                    createdBy: 'creator-user'
                }
            ],
            banquetContext: {
                mode: 'new',
                groupId: null,
                guestArrivalTime: '11:45'
            }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.mainBooking.time, '12:30');
        assert.deepEqual(res.data.activityBookings.map(item => item.time), ['13:00', '13:45']);
        assert.equal(res.data.banquetGroup.group.guestArrivalTime, '11:45');
        assert.deepEqual(state.rows.map(item => item.time), ['12:30', '13:00', '13:45']);
        assert.equal(state.rows[0].notes, 'Draft survives the 12:15 to 12:30 shift');
        assert.deepEqual(JSON.parse(state.rows[0].extra_data).multiActivity.schedule.map(item => item.time), [
            '12:30',
            '13:00',
            '13:45'
        ]);
        assert.equal(state.banquetGroups[0].guest_arrival_time, '11:45');
    });
});

test('POST /api/bookings rejects edited bookingTime in the past before persisting banquet context', async () => {
    await withMockedKyivNow('2026-06-18T11:58:30.000Z', async () => {
        await withApp({}, async ({ baseUrl, state }) => {
            const res = await createBooking(baseUrl, {
                date: '2026-06-18',
                time: '12:15',
                banquetContext: { mode: 'new', groupId: null, guestArrivalTime: '11:45' }
            });

            assert.equal(res.status, 400, JSON.stringify(res.data));
            assert.match(res.data.error || '', /12:15/);
            assert.equal(state.rows.length, 0);
            assert.equal(state.banquetGroups.length, 0);
            assert.equal(state.banquetMemberships.length, 0);
        });
    });
});

test('POST /api/bookings rejects occupied edited slot and rolls back draft payload', async () => {
    await withApp({ stateBackedLineConflicts: true }, async ({ baseUrl, state }) => {
        state.rows.push(earlierPinataRow({
            id: 'BK-2099-BUSY-LINE',
            date: '2099-02-10',
            time: '12:15',
            duration: 60,
            line_id: 'line-1',
            room: 'Other room',
            label: 'Busy line'
        }));

        const res = await createBooking(baseUrl, {
            time: '12:30',
            duration: 30,
            lineId: 'line-1',
            room: 'Room A',
            notes: 'Draft data must remain client-side after conflict'
        });

        assert.equal(res.status, 409, JSON.stringify(res.data));
        assert.equal(res.data.success, false);
        assert.match(res.data.error || '', /12:15/);
        assert.equal(state.rows.length, 1);
        assert.equal(state.rows[0].id, 'BK-2099-BUSY-LINE');
        assert.ok(state.tx.includes('ROLLBACK'));
    });
});

test('POST /api/bookings reconciles an earlier exact-match pinata after explicit banquet creation', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        state.customers.push({
            id: 701,
            business_context: 'event_genix',
            name: 'Banquet Test Customer',
            phone: '+380990000701'
        });
        state.nextCustomerId = 702;
        state.rows.push(
            earlierPinataRow({
                date: '2099-02-10',
                time: '16:45',
                room: 'Ніндзя'
            }),
            earlierPinataRow({
                id: 'BK-2099-PINATA-UNICODE-OTHER-ROOM',
                date: '2099-02-10',
                time: '17:10',
                room: 'Ельза',
                pinata_number: 'QA-ELZA'
            }),
            earlierPinataRow({
                id: 'BK-2099-PINATA-UNICODE-LOWER-ROOM',
                date: '2099-02-10',
                time: '17:30',
                room: 'ніндзя',
                pinata_number: 'QA-LOWER-NINJA'
            })
        );

        const res = await createBooking(baseUrl, {
            customerId: 701,
            time: '16:00',
            room: '  Ніндзя  ',
            programId: 'bubble',
            programCode: 'BUBBLE',
            label: 'Bubble show',
            programName: 'Bubble show',
            category: 'show',
            banquetContext: { mode: 'new', groupId: null, guestArrivalTime: '15:30' }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        const groupId = res.data.banquetGroup?.group?.id;
        assert.ok(groupId);
        assert.deepEqual(
            state.banquetMemberships
                .filter(row => row.group_id === groupId)
                .map(row => `${row.booking_id}:${row.role}`)
                .sort(),
            [`${res.data.booking.id}:primary`, 'BK-2099-PINATA-EARLIER:activity'].sort()
        );
        for (const excludedId of [
            'BK-2099-PINATA-UNICODE-OTHER-ROOM',
            'BK-2099-PINATA-UNICODE-LOWER-ROOM'
        ]) {
            assert.equal(
                state.banquetMemberships.some(row => row.group_id === groupId && row.booking_id === excludedId),
                false,
                `${excludedId} must remain outside the new group`
            );
        }
    });
});

test('POST /api/bookings requires arrival for mode=new before persistence', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createBooking(baseUrl, {
            banquetContext: { mode: 'new', groupId: null, guestArrivalTime: '' }
        });

        assert.equal(res.status, 400, JSON.stringify(res.data));
        assert.equal(res.data.code, 'GUEST_ARRIVAL_TIME_REQUIRED');
        assert.equal(state.rows.length, 0);
        assert.equal(state.banquetGroups.length, 0);
    });
});

test('POST /api/bookings rolls back booking when atomic banquet membership creation fails', async () => {
    await withApp({ failBanquetMembershipInsert: true }, async ({ baseUrl, state }) => {
        const res = await createBooking(baseUrl, {
            banquetContext: { mode: 'new', groupId: null, guestArrivalTime: '12:30' }
        });

        assert.equal(res.status, 500, JSON.stringify(res.data));
        assert.equal(state.rows.length, 0);
        assert.equal(state.banquetGroups.length, 0);
        assert.equal(state.banquetMemberships.length, 0);
        assert.ok(state.tx.includes('ROLLBACK'));
        assert.equal(state.tx.includes('COMMIT'), false);
    });
});

test('POST /api/bookings projects created response for requested room timeline view', async () => {
    await withApp({}, async ({ baseUrl }) => {
        const res = await createBooking(baseUrl, {}, { timelineView: 'rooms' });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.timelineView, 'rooms');
        assert.equal(res.data.success, true);
        assert.equal(res.data.booking.id, 'BK-2099-0001');
        assert.equal(res.data.booking.resourceId, 'room-a');
        assert.equal(res.data.booking.resourceType, 'room');
        assert.equal(res.data.booking.timelineProjection.view, 'rooms');
        assert.equal(res.data.booking.timelineProjection.resourceId, 'room-a');
        assert.equal(res.data.booking.timelineProjection.resourceType, 'room');
        assert.equal(res.data.booking.timelineVisibility.visible, true);
        assert.deepEqual(res.data.allBookings.map(item => item.id), ['BK-2099-0001']);
        assert.deepEqual(res.data.projection.bookings.map(item => item.resourceId), ['room-a']);
    });
});

test('POST /api/bookings keeps standalone second animator response fully projected for animator timeline', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createBooking(baseUrl, {
            date: '2099-02-13',
            lineId: 'line-main',
            lineName: 'Anna',
            secondAnimator: 'Second Animator',
            secondAnimatorLineId: 'line-second',
            hosts: 2
        }, { timelineView: 'animators' });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.timelineView, 'animators');
        assert.equal(res.data.success, true);
        assert.equal(res.data.linkedBookings.length, 1);
        assert.deepEqual(res.data.allBookings.map(item => item.id), ['BK-2099-0001', 'BK-2099-0002']);
        assert.deepEqual(res.data.allBookings.map(item => item.timelineProjection.lineId), ['line-main', 'line-second']);
        assert.deepEqual(res.data.allBookings.map(item => item.timelineVisibility.visible), [true, true]);
        assert.equal(res.data.linkedBookings[0].linkedTo, res.data.booking.id);
        assert.equal(res.data.linkedBookings[0].timelineProjection.lineId, 'line-second');
        assert.equal(res.data.linkedBookings[0].timelineVisibility.visible, true);

        const linkedRow = state.rows.find(row => row.linked_to === res.data.booking.id);
        assert.ok(linkedRow, 'simple create inserts second animator linked row');
        assert.equal(linkedRow.line_id, 'line-second');
    });
});

test('POST /api/bookings allows same-banquet activity over existing kitchen room slot', async () => {
    await withApp({ stateBackedRoomConflicts: true }, async ({ baseUrl, state }) => {
        state.rows.push({
            id: 'BK-2099-KITCHEN',
            business_context: 'event_genix',
            date: '2099-02-10',
            time: '15:30',
            line_id: 'banquet-service',
            program_id: null,
            program_code: 'KITCHEN',
            label: 'Kitchen',
            program_name: 'Kitchen',
            category: 'kitchen',
            duration: 60,
            price: 0,
            hosts: 0,
            room: 'Room A',
            notes: null,
            created_by: 'creator-user',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: null,
            extra_data: JSON.stringify({ banquetGroup: { groupId: 'BQ-ROOM-1', role: 'kitchen' } }),
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        });

        const res = await createBooking(baseUrl, {
            room: 'Room A',
            time: '15:30',
            lineId: 'line-1',
            programId: 'anim-60',
            programCode: 'AN',
            label: 'AN(60)',
            programName: 'Animation',
            category: 'animation',
            extraData: {
                banquetGroup: {
                    groupId: 'BQ-ROOM-1',
                    sourceBookingId: 'BK-2099-ROOT',
                    role: 'activity',
                    source: 'room_booking_animation_bridge'
                }
            }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(state.rows.length, 2);
        assert.equal(state.rows[1].room, 'Room A');
    });
});

test('POST /api/bookings keeps strict room conflict without banquet group context', async () => {
    await withApp({ stateBackedRoomConflicts: true }, async ({ baseUrl, state }) => {
        state.rows.push({
            id: 'BK-2099-KITCHEN',
            business_context: 'event_genix',
            date: '2099-02-10',
            time: '15:30',
            line_id: 'banquet-service',
            program_id: null,
            program_code: 'KITCHEN',
            label: 'Kitchen',
            program_name: 'Kitchen',
            category: 'kitchen',
            duration: 60,
            price: 0,
            hosts: 0,
            room: 'Room A',
            notes: null,
            created_by: 'creator-user',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: null,
            extra_data: null,
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        });

        const res = await createBooking(baseUrl, {
            room: 'Room A',
            time: '15:30',
            lineId: 'line-1',
            programId: 'anim-60',
            programCode: 'AN',
            label: 'AN(60)',
            programName: 'Animation',
            category: 'animation'
        });

        assert.equal(res.status, 409, JSON.stringify(res.data));
        assert.equal(res.data.success, false);
        assert.equal(state.rows.length, 1);
    });
});

test('POST /api/bookings ignores cancelled kitchen member room slot', async () => {
    await withApp({ stateBackedRoomConflicts: true }, async ({ baseUrl, state }) => {
        state.rows.push({
            id: 'BK-2099-CANCELLED-KITCHEN',
            business_context: 'event_genix',
            date: '2099-02-10',
            time: '15:30',
            line_id: 'banquet-service',
            program_id: null,
            program_code: 'KITCHEN',
            label: 'Kitchen',
            program_name: 'Kitchen',
            category: 'kitchen',
            duration: 60,
            price: 0,
            hosts: 0,
            room: 'Room A',
            notes: null,
            created_by: 'creator-user',
            linked_to: null,
            status: 'cancelled',
            kids_count: null,
            group_name: null,
            extra_data: JSON.stringify({ banquetGroup: { groupId: 'BQ-CANCELLED-1', role: 'kitchen' } }),
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        });

        const res = await createBooking(baseUrl, {
            room: 'Room A',
            time: '15:30',
            lineId: 'line-1',
            programId: 'anim-60',
            programCode: 'AN',
            label: 'AN(60)',
            programName: 'Animation',
            category: 'animation'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(state.rows.length, 2);
        assert.equal(state.rows[0].status, 'cancelled');
    });
});

test('POST /api/bookings allows room kitchen booking when anchor is past but operational times are future', async () => {
    await withMockedKyivNow('2026-06-18T11:58:30.000Z', async () => {
        await withApp({}, async ({ baseUrl, state }) => {
            const res = await createBooking(baseUrl, kitchenOperationalTimePayload());

            assert.equal(res.status, 200, JSON.stringify(res.data));
            assert.equal(res.data.success, true);
            assert.equal(state.rows.length, 1);
            assert.equal(state.rows[0].time, '12:15');
            const extra = typeof state.rows[0].extra_data === 'string'
                ? JSON.parse(state.rows[0].extra_data)
                : state.rows[0].extra_data;
            assert.equal(extra.bookingPackage.menuPositions[0].servingTime, '18:18');
            assert.equal(extra.bookingPackage.serviceEvents[0].time, '19:15');
            assert.equal(Array.isArray(extra.banquetTerms), true);
            assert.equal(extra.banquetTerms.some(item => item.includes('500') && item.includes('100')), true);
            assert.equal(extra.banquetTermsSnapshot.source, 'price_rules');
        });
    });
});

test('PUT /api/bookings/:id keeps manual banquet terms instead of overwriting snapshot from price rules', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        state.rows.push({
            id: 'BK-2099-MANUAL',
            business_context: 'event_genix',
            date: '2099-02-10',
            time: '12:15',
            line_id: 'banquet-service',
            program_id: null,
            program_code: 'KITCHEN',
            label: 'Kitchen order',
            program_name: 'Kitchen',
            category: 'kitchen',
            duration: 30,
            price: 800,
            hosts: 0,
            second_animator: null,
            room: 'Marvel Room',
            notes: null,
            created_by: 'creator-user',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: 'Manual terms',
            extra_data: {
                banquetTerms: ['Manual terms stay locked.'],
                bookingWorkspace: { scenario: 'kitchen_only', hasEvent: false },
                bookingPackage: {
                    menuPositions: [
                        { id: 'menu-1', title: 'Fruit plate', quantity: 2, unitPrice: 400, subtotal: 800, servingTime: '18:18' }
                    ],
                    serviceEvents: []
                }
            },
            customer_id: null,
            payment_method: null,
            banquet_guests: 8,
            banquet_adults: null,
            banquet_tables: null,
            banquet_menu: 'Fruit plate - 2',
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        });

        const res = await fetch(`${baseUrl}/api/bookings/BK-2099-MANUAL`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                date: '2099-02-10',
                time: '12:30',
                lineId: 'banquet-service',
                room: 'Marvel Room',
                programCode: 'KITCHEN',
                category: 'kitchen',
                duration: 30,
                price: 800,
                status: 'confirmed',
                extraData: {
                    bookingWorkspace: { scenario: 'kitchen_only', hasEvent: false },
                    bookingPackage: {
                        menuPositions: [
                            { id: 'menu-1', title: 'Fruit plate', quantity: 2, unitPrice: 400, subtotal: 800, servingTime: '18:18' }
                        ],
                        serviceEvents: []
                    }
                }
            })
        });

        assert.equal(res.status, 200, JSON.stringify(await res.json().catch(() => ({}))));
        const row = state.rows.find(item => item.id === 'BK-2099-MANUAL');
        const extra = typeof row.extra_data === 'string' ? JSON.parse(row.extra_data) : row.extra_data;
        assert.deepEqual(extra.banquetTerms, ['Manual terms stay locked.']);
        assert.equal(extra.banquetTermsSnapshot, undefined);
    });
});

test('POST /api/bookings rejects room kitchen booking when serving time is past', async () => {
    await withMockedKyivNow('2026-06-18T11:58:30.000Z', async () => {
        await withApp({}, async ({ baseUrl }) => {
            const res = await createBooking(baseUrl, kitchenOperationalTimePayload({
                extraData: {
                    bookingWorkspace: { scenario: 'kitchen_only' },
                    bookingPackage: {
                        schemaVersion: 2,
                        programBasePrice: 0,
                        positionsSubtotal: 800,
                        finalTotal: 800,
                        menuPositions: [
                            { id: 'item-1', title: 'Fruit plate', quantity: 2, unitPrice: 400, subtotal: 800, servingTime: '12:30' }
                        ],
                        serviceEvents: []
                    }
                }
            }));

            assert.equal(res.status, 400, JSON.stringify(res.data));
            assert.match(res.data.error, /Час видачі 12:30 вже в минулому/);
        });
    });
});

test('POST /api/bookings falls back to anchor time for room kitchen booking without operational times', async () => {
    await withMockedKyivNow('2026-06-18T11:58:30.000Z', async () => {
        await withApp({}, async ({ baseUrl }) => {
            const res = await createBooking(baseUrl, kitchenOperationalTimePayload({
                extraData: {
                    bookingWorkspace: { scenario: 'kitchen_only' },
                    bookingPackage: {
                        schemaVersion: 2,
                        programBasePrice: 0,
                        positionsSubtotal: 800,
                        finalTotal: 800,
                        menuPositions: [
                            { id: 'item-1', title: 'Fruit plate', quantity: 2, unitPrice: 400, subtotal: 800 }
                        ],
                        serviceEvents: []
                    }
                }
            }));

            assert.equal(res.status, 400, JSON.stringify(res.data));
            assert.match(res.data.error, /Час бронювання 12:15 вже в минулому/);
        });
    });
});

test('POST /api/bookings keeps normal event past-time guard by booking time', async () => {
    await withMockedKyivNow('2026-06-18T11:58:30.000Z', async () => {
        await withApp({}, async ({ baseUrl }) => {
            const res = await createBooking(baseUrl, {
                date: '2026-06-18',
                confirmedPastDate: '2026-06-18',
                time: '12:15',
                lineId: 'line-1',
                room: 'Room A',
                programId: 'anim-60',
                programCode: 'AN',
                label: 'AN(60)',
                programName: 'Animation',
                category: 'animation',
                duration: 60,
                price: 1500,
                hosts: 1,
                extraData: null
            });

            assert.equal(res.status, 400, JSON.stringify(res.data));
            assert.match(res.data.error, /Час бронювання 12:15 вже в минулому/);
        });
    });
});

test('POST /api/bookings only accepts a past day with confirmation for that exact Kyiv date', async () => {
    // UTC is still June 17, but it is already June 18 in Kyiv.
    await withMockedKyivNow('2026-06-17T21:05:00.000Z', async () => {
        await withApp({}, async ({ baseUrl, state }) => {
            const date = '2026-06-17';
            state.lines[0].date = date;
            for (const confirmedPastDate of [undefined, true, '2026-06-16']) {
                const rejected = await createBooking(baseUrl, { date, confirmedPastDate });
                assert.equal(rejected.status, 400, JSON.stringify(rejected.data));
                assert.equal(state.rows.length, 0);
            }

            const created = await createBooking(baseUrl, { date, confirmedPastDate: date });
            assert.equal(created.status, 200, JSON.stringify(created.data));
            assert.equal(created.data.success, true);
            assert.equal(state.rows[0].date, date);
        });
    });
});

test('POST /api/bookings/full requires confirmation before writing a past booking and its linked rows', async () => {
    await withMockedKyivNow('2026-06-18T11:58:30.000Z', async () => {
        await withApp({}, async ({ baseUrl, state }) => {
            const date = '2026-06-17';
            for (const line of state.lines.filter(item => ['line-main', 'line-second'].includes(item.line_id))) {
                line.date = date;
            }
            const rejected = await createFullBooking(baseUrl, { main: { date } });
            assert.equal(rejected.status, 400, JSON.stringify(rejected.data));
            assert.equal(state.rows.length, 0);

            const created = await createFullBooking(baseUrl, { main: { date }, confirmedPastDate: date });
            assert.equal(created.status, 200, JSON.stringify(created.data));
            assert.equal(created.data.serverVerified, true);
            assert.equal(state.rows.length, 2);
            assert.ok(state.rows.every(row => row.date === date));
        });
    });
});

test('GET /api/bookings room view projects banquet service root with persisted serving time', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const roomName = '\u041f\u043e\u043d\u0456';
        state.rows.push({
            id: 'BK-2099-0200',
            business_context: 'event_genix',
            date: '2099-02-14',
            time: '15:00',
            line_id: 'banquet-service',
            program_id: null,
            program_code: 'KITCHEN',
            label: 'Kitchen',
            program_name: 'Kitchen order',
            category: 'custom',
            duration: 60,
            price: 600,
            hosts: 0,
            second_animator: null,
            pinata_filler: null,
            pinata_mode: 'none',
            pinata_number: null,
            pinata_filler_number: null,
            client_pinata_service_price: null,
            client_pinata_service_note: null,
            costume: null,
            room: roomName,
            notes: null,
            created_by: 'creator-user',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: null,
            extra_data: {
                bookingPackage: {
                    schemaVersion: 2,
                    programBasePrice: 0,
                    positionsSubtotal: 600,
                    finalTotal: 600,
                    menuPositions: [
                        { id: 'item-1', title: 'Pizza', quantity: 2, unitPrice: 300, subtotal: 600, servingTime: '15:30' }
                    ],
                    serviceEvents: []
                },
                bookingWorkspace: { scenario: 'kitchen_only' }
            },
            banquet_guests: 8,
            banquet_adults: null,
            banquet_tables: null,
            banquet_menu: 'Pizza',
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        });

        const res = await fetch(`${baseUrl}/api/bookings/2099-02-14?timelineView=rooms`);
        const data = await res.json().catch(() => []);

        assert.equal(res.status, 200, JSON.stringify(data));
        assert.equal(res.headers.get('x-timeline-view'), 'rooms');
        assert.equal(data.length, 1);
        assert.equal(data[0].id, 'BK-2099-0200');
        assert.equal(data[0].lineId, 'banquet-service');
        assert.equal(data[0].resourceId, 'room-pony');
        assert.equal(data[0].resourceType, 'room');
        assert.equal(data[0].timelineProjection.view, 'rooms');
        assert.equal(data[0].timelineProjection.sourceLineId, 'banquet-service');
        assert.equal(data[0].extraData.bookingPackage.menuPositions[0].servingTime, '15:30');
    });
});

test('PUT /api/bookings/:id still rejects unrelated room conflict when rescheduled', async () => {
    await withApp({ stateBackedRoomConflicts: true }, async ({ baseUrl, state }) => {
        state.rows.push({
            id: 'BK-2099-EDIT',
            business_context: 'event_genix',
            date: '2099-02-10',
            time: '14:00',
            line_id: 'line-1',
            program_id: 'anim-60',
            program_code: 'AN',
            label: 'AN(60)',
            program_name: 'Animation',
            category: 'animation',
            duration: 60,
            price: 1500,
            hosts: 1,
            second_animator: null,
            room: 'Room B',
            notes: null,
            created_by: 'creator-user',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: null,
            extra_data: null,
            customer_id: null,
            payment_method: null,
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        }, {
            id: 'BK-2099-OTHER',
            business_context: 'event_genix',
            date: '2099-02-10',
            time: '15:30',
            line_id: 'line-other',
            program_id: 'quest-60',
            program_code: 'QS',
            label: 'Quest(60)',
            program_name: 'Quest',
            category: 'animation',
            duration: 60,
            price: 0,
            hosts: 1,
            second_animator: null,
            room: 'Room A',
            notes: null,
            created_by: 'other-user',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: null,
            extra_data: null,
            customer_id: null,
            payment_method: null,
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        });

        const res = await updateBooking(baseUrl, 'BK-2099-EDIT', {
            date: '2099-02-10',
            time: '15:30',
            lineId: 'line-1',
            room: 'Room A',
            programId: 'anim-60',
            programCode: 'AN',
            label: 'AN(60)',
            programName: 'Animation',
            category: 'animation',
            duration: 60,
            price: 1500,
            hosts: 1,
            status: 'confirmed'
        });

        assert.equal(res.status, 409, JSON.stringify(res.data));
        assert.equal(res.data.success, false);
        assert.equal(state.rows.find(row => row.id === 'BK-2099-EDIT').room, 'Room B');
    });
});

test('PUT /api/bookings/:id allows same-banquet activity over kitchen room slot when rescheduled', async () => {
    await withApp({ stateBackedRoomConflicts: true }, async ({ baseUrl, state }) => {
        state.rows.push({
            id: 'BK-2099-EDIT-ACTIVITY',
            business_context: 'event_genix',
            date: '2099-02-10',
            time: '14:00',
            line_id: 'line-1',
            program_id: 'anim-60',
            program_code: 'AN',
            label: 'AN(60)',
            program_name: 'Animation',
            category: 'animation',
            duration: 60,
            price: 1500,
            hosts: 1,
            second_animator: null,
            room: 'Room B',
            notes: null,
            created_by: 'creator-user',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: null,
            extra_data: JSON.stringify({ banquetGroup: { groupId: 'BQ-UPDATE-1', role: 'activity' } }),
            customer_id: null,
            payment_method: null,
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        }, {
            id: 'BK-2099-UPDATE-KITCHEN',
            business_context: 'event_genix',
            date: '2099-02-10',
            time: '15:30',
            line_id: 'banquet-service',
            program_id: null,
            program_code: 'KITCHEN',
            label: 'Kitchen',
            program_name: 'Kitchen',
            category: 'kitchen',
            duration: 60,
            price: 0,
            hosts: 0,
            second_animator: null,
            room: 'Room A',
            notes: null,
            created_by: 'creator-user',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: null,
            extra_data: JSON.stringify({ banquetGroup: { groupId: 'BQ-UPDATE-1', role: 'kitchen' } }),
            customer_id: null,
            payment_method: null,
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        });

        const res = await updateBooking(baseUrl, 'BK-2099-EDIT-ACTIVITY', {
            date: '2099-02-10',
            time: '15:30',
            lineId: 'line-1',
            room: 'Room A',
            programId: 'anim-60',
            programCode: 'AN',
            label: 'AN(60)',
            programName: 'Animation',
            category: 'animation',
            duration: 60,
            price: 1500,
            hosts: 1,
            status: 'confirmed',
            extraData: { banquetGroup: { groupId: 'BQ-UPDATE-1', role: 'activity' } }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        const updated = state.rows.find(row => row.id === 'BK-2099-EDIT-ACTIVITY');
        assert.equal(updated.room, 'Room A');
        assert.equal(updated.time, '15:30');
    });
});

test('PUT /api/bookings creates missing linked row when edit adds second animator', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        state.rows.push({
            id: 'BK-2099-0100',
            business_context: 'event_genix',
            date: '2099-02-13',
            time: '14:30',
            line_id: 'line-main',
            program_id: 'quest-60',
            program_code: 'KV4',
            label: 'KV4(60)',
            program_name: 'Quest',
            category: 'quest',
            duration: 60,
            price: 0,
            hosts: 1,
            second_animator: null,
            pinata_filler: null,
            pinata_mode: 'none',
            pinata_number: null,
            pinata_filler_number: null,
            client_pinata_service_price: null,
            client_pinata_service_note: null,
            costume: null,
            room: 'Room A',
            notes: null,
            created_by: 'creator-user',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: null,
            extra_data: null,
            customer_id: null,
            payment_method: null,
            banquet_guests: null,
            banquet_adults: null,
            banquet_tables: null,
            banquet_menu: null,
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        });

        const res = await updateBooking(baseUrl, 'BK-2099-0100', {
            businessContext: 'event_genix',
            date: '2099-02-13',
            time: '14:30',
            lineId: 'line-main',
            lineName: 'Anna',
            room: 'Room A',
            programId: 'quest-60',
            programCode: 'KV4',
            label: 'KV4(60)',
            programName: 'Quest',
            category: 'quest',
            duration: 60,
            price: 0,
            hosts: 1,
            secondAnimator: 'Second Animator',
            secondAnimatorLineId: 'line-second',
            status: 'confirmed',
            createdBy: 'creator-user',
            pinataMode: 'none'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);

        const mainRow = state.rows.find(row => row.id === 'BK-2099-0100');
        const linkedRow = state.rows.find(row => row.linked_to === 'BK-2099-0100');
        assert.ok(mainRow, 'main booking still exists');
        assert.ok(linkedRow, 'second animator linked booking was created');
        assert.equal(mainRow.hosts, 2);
        assert.equal(mainRow.second_animator, 'Second Animator');
        assert.equal(linkedRow.line_id, 'line-second');
        assert.equal(linkedRow.second_animator, 'Second Animator');
        assert.equal(linkedRow.price, 0);
        assert.ok(linkedRow.extra_data, 'linked row keeps second-line timeline identity');
        const linkedExtra = JSON.parse(linkedRow.extra_data);
        assert.equal(linkedExtra.timelineIdentity.resourceId, 'line-second');
    });
});

test('PUT /api/bookings no-op edit preserves the existing second animator linked row', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const mainId = 'BK-2099-NOOP-MAIN';
        const linkedId = 'BK-2099-NOOP-LINKED';
        state.rows.push(
            earlierPinataRow({
                id: mainId,
                date: '2099-02-13',
                time: '14:30',
                line_id: 'line-main',
                program_id: 'paper-show',
                program_code: 'PAPER',
                label: 'Paper(30)',
                program_name: 'Paper Show',
                category: 'show',
                duration: 30,
                price: 1600,
                hosts: 2,
                second_animator: 'Second Animator',
                pinata_mode: 'none',
                room: 'Room A',
                customer_id: null,
                extra_data: JSON.stringify({
                    bookingWorkspace: { secondAnimatorLineId: 'line-second' },
                    timelineIdentity: { resourceId: 'line-main', lineId: 'line-main', resourceType: 'animator' }
                })
            }),
            earlierPinataRow({
                id: linkedId,
                date: '2099-02-13',
                time: '14:30',
                line_id: 'line-second',
                program_id: 'paper-show',
                program_code: 'PAPER',
                label: 'Paper(30)',
                program_name: 'Paper Show',
                category: 'show',
                duration: 30,
                price: 0,
                hosts: 2,
                second_animator: 'Second Animator',
                pinata_mode: 'none',
                room: 'Room A',
                linked_to: mainId,
                customer_id: null,
                extra_data: JSON.stringify({
                    timelineIdentity: { resourceId: 'line-second', lineId: 'line-second', resourceType: 'animator' }
                })
            })
        );

        const res = await updateBooking(baseUrl, mainId, {
            businessContext: 'event_genix',
            date: '2099-02-13',
            time: '14:30',
            lineId: 'line-main',
            lineName: 'Anna',
            room: 'Room A',
            programId: 'paper-show',
            programCode: 'PAPER',
            label: 'Paper(30)',
            programName: 'Paper Show',
            category: 'show',
            duration: 30,
            price: 1600,
            hosts: 2,
            secondAnimator: 'Second Animator',
            secondAnimatorLineId: 'line-second',
            status: 'confirmed',
            createdBy: 'creator-user',
            pinataMode: 'none'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        const linkedRows = state.rows.filter(row => row.linked_to === mainId && row.status !== 'cancelled');
        assert.equal(linkedRows.length, 1);
        assert.equal(linkedRows[0].id, linkedId);
        assert.equal(linkedRows[0].line_id, 'line-second');
        assert.equal(linkedRows[0].second_animator, 'Second Animator');
    });
});

test('PUT /api/bookings preserves booking package during unrelated edits', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        state.rows.push({
            id: 'BK-2099-0300',
            business_context: 'event_genix',
            date: '2099-02-15',
            time: '16:00',
            line_id: 'banquet-service',
            program_id: null,
            program_code: 'KITCHEN',
            label: 'Kitchen',
            program_name: 'Kitchen order',
            category: 'custom',
            duration: 60,
            price: 600,
            hosts: 0,
            second_animator: null,
            pinata_filler: null,
            pinata_mode: 'none',
            pinata_number: null,
            pinata_filler_number: null,
            client_pinata_service_price: null,
            client_pinata_service_note: null,
            costume: null,
            room: 'Room A',
            notes: null,
            created_by: 'creator-user',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: null,
            extra_data: {
                timelineIdentity: {
                    businessContext: 'event_genix',
                    resourceId: 'banquet-service',
                    lineId: 'banquet-service',
                    resourceType: 'service',
                    source: 'booking_form'
                },
                bookingPackage: {
                    schemaVersion: 2,
                    programBasePrice: 0,
                    positionsSubtotal: 600,
                    finalTotal: 600,
                    menuPositions: [
                        { id: 'item-1', title: 'Pizza', quantity: 2, unitPrice: 300, subtotal: 600, servingTime: '15:30' }
                    ],
                    serviceEvents: [{ id: 'service-event-1', type: 'food_service', title: 'Serve food', time: '15:30' }]
                }
            },
            customer_id: null,
            payment_method: null,
            banquet_guests: 8,
            banquet_adults: null,
            banquet_tables: null,
            banquet_menu: 'Pizza',
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        });

        const res = await updateBooking(baseUrl, 'BK-2099-0300', {
            businessContext: 'event_genix',
            label: 'Kitchen updated',
            notes: 'unrelated edit'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        const row = state.rows.find(item => item.id === 'BK-2099-0300');
        const extra = typeof row.extra_data === 'string' ? JSON.parse(row.extra_data) : row.extra_data;
        assert.equal(row.label, 'Kitchen updated');
        assert.equal(row.banquet_menu, 'Pizza');
        assert.equal(extra.timelineIdentity.resourceId, 'banquet-service');
        assert.equal(extra.bookingPackage.menuPositions[0].servingTime, '15:30');
        assert.equal(extra.bookingPackage.serviceEvents[0].time, '15:30');
    });
});

test('PUT /api/bookings allows explicit booking package clear without dropping other extra data', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        state.rows.push({
            id: 'BK-2099-0301',
            business_context: 'event_genix',
            date: '2099-02-15',
            time: '17:00',
            line_id: 'banquet-service',
            program_id: null,
            program_code: 'KITCHEN',
            label: 'Kitchen',
            program_name: 'Kitchen order',
            category: 'custom',
            duration: 60,
            price: 600,
            hosts: 0,
            second_animator: null,
            pinata_filler: null,
            pinata_mode: 'none',
            pinata_number: null,
            pinata_filler_number: null,
            client_pinata_service_price: null,
            client_pinata_service_note: null,
            costume: null,
            room: 'Room A',
            notes: null,
            created_by: 'creator-user',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: null,
            extra_data: {
                timelineIdentity: {
                    businessContext: 'event_genix',
                    resourceId: 'banquet-service',
                    lineId: 'banquet-service',
                    resourceType: 'service',
                    source: 'booking_form'
                },
                bookingWorkspace: { scenario: 'kitchen_only' },
                bookingPackage: {
                    schemaVersion: 2,
                    programBasePrice: 0,
                    positionsSubtotal: 600,
                    finalTotal: 600,
                    menuPositions: [
                        { id: 'item-1', title: 'Pizza', quantity: 2, unitPrice: 300, subtotal: 600, servingTime: '15:30' }
                    ],
                    serviceEvents: [{ id: 'service-event-1', type: 'food_service', title: 'Serve food', time: '15:30' }]
                }
            },
            customer_id: null,
            payment_method: null,
            banquet_guests: 8,
            banquet_adults: null,
            banquet_tables: null,
            banquet_menu: 'Pizza',
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        });

        const res = await updateBooking(baseUrl, 'BK-2099-0301', {
            businessContext: 'event_genix',
            extraData: { bookingPackage: null },
            banquetMenu: null,
            banquetGuests: null,
            banquetAdults: null,
            banquetTables: null
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        const row = state.rows.find(item => item.id === 'BK-2099-0301');
        const extra = typeof row.extra_data === 'string' ? JSON.parse(row.extra_data) : row.extra_data;
        assert.equal(row.banquet_menu, null);
        assert.equal(row.banquet_guests, null);
        assert.equal(extra.timelineIdentity.resourceId, 'banquet-service');
        assert.equal(extra.bookingWorkspace.scenario, 'kitchen_only');
        assert.equal(extra.bookingPackage, null);
    });
});

function extraHostBooking(duration = 60) {
    return {
        main: {
            programId: 'anim-60', category: 'animation', duration, hosts: 1,
            price: 1500, secondAnimator: null,
            extraData: { bookingPackage: { programBasePrice: 1500, finalTotal: 1500 } }
        },
        linked: [{
            lineId: 'line-second', lineName: 'Second Animator', programId: 'anim_extra',
            category: 'animation', label: '+Вед', duration, price: 1, hosts: 1
        }]
    };
}

test('POST /api/bookings/full charges the hourly extra host once on the main program and preserves it on edit', async () => {
    await withApp({ realPackage: true }, async ({ baseUrl, state }) => {
        const res = await createFullBooking(baseUrl, extraHostBooking(30));
        assert.equal(res.status, 200, JSON.stringify(res.data));
        const main = res.data.mainBooking;
        assert.equal(main.price, 1850);
        assert.equal(main.bookingPackage.programBasePrice, 1500);
        assert.equal(main.bookingPackage.finalTotal, 1850);
        assert.equal(main.extraData.priceSnapshot.finalPrice, 1850);
        assert.equal(main.extraData.extraHost.amount, 350);
        assert.equal(res.data.linkedBookings[0].price, 350);
        assert.equal(state.rows.filter(row => !row.linked_to).reduce((total, row) => total + row.price, 0), 1850);
        const edit = await updateBooking(baseUrl, main.id, { businessContext: 'event_genix', notes: 'Keep host' });
        assert.equal(edit.status, 200, JSON.stringify(edit.data));
        assert.equal(state.rows.find(row => row.id === main.id).price, 1850);
        assert.equal(state.rows.filter(row => row.linked_to === main.id).length, 1);
    });
});

for (const mode of ['client', 'none']) {
    test(`PUT keeps a single host charge for pinata mode ${mode} on partial edits`, async () => {
        await withApp({ realPackage: true }, async ({ baseUrl, state }) => {
            const request = extraHostBooking();
            const servicePrice = mode === 'client' ? 1000 : 0;
            Object.assign(request.main, {
                programId: 'pinata', category: 'pinata', pinataMode: mode,
                price: servicePrice, programBasePrice: servicePrice,
                clientPinataServicePrice: mode === 'client' ? servicePrice : null,
                extraData: { bookingPackage: { programBasePrice: servicePrice, finalTotal: servicePrice } }
            });
            const created = await createFullBooking(baseUrl, request);
            assert.equal(created.status, 200, JSON.stringify(created.data));
            const main = created.data.mainBooking;
            assert.equal(main.price, servicePrice + 700);
            const edit = await updateBooking(baseUrl, main.id, { businessContext: 'event_genix', notes: 'Same host' });
            assert.equal(edit.status, 200, JSON.stringify(edit.data));
            const saved = state.rows.find(row => row.id === main.id);
            assert.equal(saved.price, servicePrice + 700);
            const pkg = testExtraData(saved.extra_data).bookingPackage;
            assert.equal(pkg.programBasePrice, servicePrice);
            assert.equal(pkg.finalTotal, servicePrice + 700);
            if (mode === 'client') {
                const changed = await updateBooking(baseUrl, main.id, { businessContext: 'event_genix', clientPinataServicePrice: 1700 });
                assert.equal(changed.status, 200, JSON.stringify(changed.data));
                assert.equal(saved.price, 2400);
                assert.equal(testExtraData(saved.extra_data).bookingPackage.programBasePrice, 1700);
            }
        });
    });
}

test('PUT checks and locks the paid host slot before extending or moving the main booking', async () => {
    const locks = [];
    await withApp({
        stateBackedLineConflicts: true,
        lockBookingConflictResources: async (_client, targets) => locks.push(targets)
    }, async ({ baseUrl, state }) => {
        const created = await createFullBooking(baseUrl, extraHostBooking(60));
        assert.equal(created.status, 200, JSON.stringify(created.data));
        const mainId = created.data.mainBooking.id;
        const hostId = created.data.linkedBookings[0].id;
        state.rows.push({
            ...state.rows.find(row => row.id === hostId),
            id: 'BK-OTHER', linked_to: null, room: 'Room B', time: '14:15', duration: 60
        });
        const before = JSON.stringify(state.rows);
        locks.length = 0;
        const blocked = await updateBooking(baseUrl, mainId, { businessContext: 'event_genix', duration: 90 });
        assert.equal(blocked.status, 409, JSON.stringify(blocked.data));
        assert.equal(blocked.data.code, 'EXTRA_HOST_INVALID');
        assert.equal(JSON.stringify(state.rows), before);
        assert.ok(locks.some(targets => targets.some(slot => slot.lineId === 'line-second' && slot.duration === 90)));

        const moved = await updateBooking(baseUrl, mainId, { businessContext: 'event_genix', time: '12:45', duration: 90 });
        assert.equal(moved.status, 200, JSON.stringify(moved.data));
        assert.equal(state.rows.find(row => row.id === hostId).time, '12:45');
        assert.equal(state.rows.find(row => row.id === hostId).duration, 90);
        assert.equal(state.rows.find(row => row.id === mainId).price, 1500 + 1050);
    });
});

test('POST /api/bookings/full gives a sparse host the selected activity slot and status', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const request = extraHostBooking(60);
        request.linked = [{ programId: 'anim_extra', lineId: 'line-second', activityIndex: 1 }];
        request.banquetActivities = [{
            lineId: 'line-main', programId: 'paper-show', programName: 'Show', programCode: 'PAPER',
            category: 'show', time: '14:15', duration: 30, price: 1600, hosts: 1, status: 'preliminary'
        }];
        const created = await createFullBooking(baseUrl, request);
        assert.equal(created.status, 200, JSON.stringify(created.data));
        const host = state.rows.find(row => row.program_id === 'anim_extra');
        const activity = state.rows.find(row => row.program_id === 'paper-show');
        assert.equal(host.linked_to, activity.id);
        assert.equal(host.date, '2099-02-13');
        assert.equal(host.time, '14:15');
        assert.equal(host.duration, 30);
        assert.equal(host.status, 'preliminary');
        assert.equal(host.price, 350);
        assert.equal(activity.price, 1950);
        assert.equal(created.data.mainBooking.price, 1500);
    });
});

test('POST /api/bookings/full rejects duplicate or misaligned extra hosts before saving', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const duplicate = extraHostBooking();
        duplicate.linked.push({ ...duplicate.linked[0], lineId: 'other-line' });
        const wrongDuration = extraHostBooking();
        wrongDuration.linked[0].duration = 30;
        const sameLine = extraHostBooking();
        sameLine.linked[0].lineId = 'line-main';
        for (const value of [duplicate, wrongDuration, sameLine]) {
            const res = await createFullBooking(baseUrl, value);
            assert.equal(res.status, value === sameLine ? 409 : 422, JSON.stringify(res.data));
            assert.equal(res.data.code, 'EXTRA_HOST_INVALID');
            assert.equal(state.rows.length, 0);
        }
    });
});

test('POST /api/bookings/full keeps second animator linked booking on its own timeline line', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createFullBooking(baseUrl);

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.serverVerified, true);
        assert.equal(res.data.mainBooking.lineId, 'line-main');
        assert.equal(res.data.linkedBookings.length, 1);
        assert.equal(res.data.linkedBookings[0].lineId, 'line-second');
        assert.equal(res.data.mainBooking.price, 1600);
        assert.equal(res.data.linkedBookings[0].price, 0);
        assert.deepEqual(res.data.allBookings.map(item => item.id), [res.data.mainBooking.id, res.data.linkedBookings[0].id]);
        assert.deepEqual(res.data.allBookings.map(item => item.timelineProjection.lineId), ['line-main', 'line-second']);
        assert.deepEqual(res.data.allBookings.map(item => item.timelineProjection.hiddenReason), [null, null]);
        assert.deepEqual(res.data.projection.bookings.map(item => item.resourceId), ['line-main', 'line-second']);
        assert.equal(state.timelineLineResolveSelects, 2, 'main and linked rows should each resolve their timeline line once');

        const linkedRow = state.rows.find(row => row.linked_to === res.data.mainBooking.id);
        assert.ok(linkedRow, 'second animator linked row must be inserted');
        assert.equal(linkedRow.line_id, 'line-second');
        assert.notEqual(linkedRow.line_id, res.data.mainBooking.lineId);
        assert.ok(linkedRow.extra_data, 'linked row keeps its own timeline identity metadata');

        const linkedExtra = typeof linkedRow.extra_data === 'string'
            ? JSON.parse(linkedRow.extra_data)
            : linkedRow.extra_data;
        assert.equal(linkedExtra.timelineIdentity.resourceId, 'line-second');
        assert.equal(linkedExtra.timelineIdentity.lineId, 'line-second');
        assert.notEqual(linkedExtra.timelineIdentity.resourceId, 'line-main');

        const reload = await fetch(`${baseUrl}/api/bookings/2099-02-13?timelineView=animators&businessContext=event_genix`);
        const reloadData = await reload.json();
        assert.equal(reload.status, 200, JSON.stringify(reloadData));
        const reloadedMain = reloadData.find(item => item.id === res.data.mainBooking.id);
        const reloadedLinked = reloadData.find(item => item.id === res.data.linkedBookings[0].id);
        assert.ok(reloadedMain, 'main booking must be present after date reload');
        assert.ok(reloadedLinked, 'linked animator booking must be present after date reload');
        assert.equal(res.data.linkedBookings[0].linkedTo, res.data.mainBooking.id);
        assert.equal(res.data.linkedBookings[0].lineId, 'line-second');
        assert.equal(res.data.linkedBookings[0].timelineIdentity.lineId, 'line-second');
        assert.equal(res.data.linkedBookings[0].timelineProjection.lineId, 'line-second');
        assert.equal(res.data.linkedBookings[0].timelineProjection.hiddenReason, null);
        assert.equal(res.data.linkedBookings[0].timelineProjection.visibleInAnimatorTimeline, true);
        assert.equal(res.data.linkedBookings[0].timelineVisibility.visible, true);
        assert.equal(reloadedLinked.timelineProjection.lineId, 'line-second');
        assert.equal(reloadedLinked.timelineProjection.resourceId, 'line-second');
        assert.equal(reloadedLinked.timelineProjection.visibleInAnimatorTimeline, true);
        assert.equal(reloadedLinked.timelineProjection.hiddenReason, null);
        assert.notEqual(reloadedLinked.timelineProjection.hiddenReason, 'missing_animator_resource');
        assert.deepEqual(timelineProjectionSnapshot(res.data.mainBooking), timelineProjectionSnapshot(reloadedMain));
        assert.deepEqual(timelineProjectionSnapshot(res.data.linkedBookings[0]), timelineProjectionSnapshot(reloadedLinked));
    });
});

test('POST /api/bookings/full creates second animator linked row for additional activity', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createFullBooking(baseUrl, {
            main: {
                programId: 'anim-60',
                programCode: 'AN',
                label: 'Anim(30)',
                programName: 'Animation',
                category: 'animation',
                duration: 30,
                price: 1500,
                hosts: 1,
                secondAnimator: null
            },
            linked: [],
            banquetActivities: [
                {
                    date: '2099-02-13',
                    time: '13:30',
                    lineId: 'line-main',
                    lineName: 'Anna',
                    room: 'Room A',
                    programId: 'paper-show',
                    programCode: 'PAPER',
                    label: 'Paper(30)',
                    programName: 'Paper Show',
                    category: 'show',
                    duration: 30,
                    price: 1600,
                    hosts: 2,
                    secondAnimator: 'Second Animator',
                    secondAnimatorLineId: 'line-second',
                    status: 'confirmed',
                    createdBy: 'creator-user',
                    extraData: {
                        bookingWorkspace: {
                            secondAnimatorLineId: 'line-second',
                            secondAnimatorLineName: 'Second Animator'
                        }
                    }
                },
                {
                    date: '2099-02-13',
                    time: '14:00',
                    lineId: 'line-main',
                    lineName: 'Anna',
                    room: 'Room A',
                    programId: 'quest-60',
                    programCode: 'Q',
                    label: 'Quest(30)',
                    programName: 'Quest',
                    category: 'quest',
                    duration: 30,
                    price: 0,
                    hosts: 1,
                    secondAnimator: null,
                    status: 'confirmed',
                    createdBy: 'creator-user'
                }
            ]
        }, { timelineView: 'animators' });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.activityBookings.length, 2);
        assert.equal(res.data.linkedBookings.length, 1);

        const multiHostActivity = res.data.activityBookings.find(item => item.programId === 'paper-show');
        assert.ok(multiHostActivity, 'multi-host activity must be created as an activity row');
        const activitySecondAnimator = res.data.linkedBookings.find(item => item.linkedTo === multiHostActivity.id);
        assert.ok(activitySecondAnimator, 'second animator linked row must point to the multi-host activity');
        assert.equal(activitySecondAnimator.lineId, 'line-second');
        assert.equal(activitySecondAnimator.secondAnimator, 'Second Animator');
        assert.equal(activitySecondAnimator.timelineProjection.lineId, 'line-second');
        assert.equal(activitySecondAnimator.timelineVisibility.visible, true);

        const linkedRow = state.rows.find(row => row.linked_to === multiHostActivity.id);
        assert.ok(linkedRow, 'database row is linked to activity id, not to main booking');
        assert.equal(linkedRow.line_id, 'line-second');
        assert.equal(linkedRow.price, 0);
        assert.notEqual(linkedRow.linked_to, res.data.mainBooking.id);
    });
});

test('POST /api/bookings/full projects created response for requested room timeline view', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createFullBooking(baseUrl, {}, { timelineView: 'rooms' });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.timelineView, 'rooms');
        assert.equal(res.data.success, true);
        assert.equal(res.data.serverVerified, true);
        assert.equal(res.data.mainBooking.id, 'BK-2099-0001');
        assert.equal(res.data.mainBooking.resourceId, 'room-a');
        assert.equal(res.data.mainBooking.resourceType, 'room');
        assert.equal(res.data.mainBooking.timelineProjection.view, 'rooms');
        assert.equal(res.data.mainBooking.timelineProjection.resourceId, 'room-a');
        assert.equal(res.data.mainBooking.timelineProjection.resourceType, 'room');
        assert.equal(res.data.mainBooking.timelineVisibility.visible, true);
        assert.deepEqual(res.data.linkedBookings, []);
        assert.deepEqual(res.data.allBookings.map(item => item.id), ['BK-2099-0001']);
        assert.deepEqual(res.data.projection.bookings.map(item => item.resourceId), ['room-a']);

        const linkedRow = state.rows.find(row => row.linked_to === res.data.mainBooking.id);
        assert.ok(linkedRow, 'linked animator row must still be inserted even when room response filters it out');

        const reload = await fetch(`${baseUrl}/api/bookings/2099-02-13?timelineView=rooms&businessContext=event_genix`);
        const reloadData = await reload.json();
        assert.equal(reload.status, 200, JSON.stringify(reloadData));
        assert.deepEqual(reloadData.map(item => item.id), [res.data.mainBooking.id]);
        assert.equal(reloadData[0].timelineProjection.view, 'rooms');
        assert.equal(reloadData[0].timelineProjection.resourceId, 'room-a');
    });
});

test('POST /api/bookings/full maps shared-room activity links relative to the activity booking', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        state.rows.push({
            id: 'BK-2099-0999',
            business_context: 'event_genix',
            date: '2099-02-13',
            time: '10:00',
            line_id: 'line-1',
            program_id: 'quest-60',
            program_code: 'QS',
            label: 'Existing(60)',
            program_name: 'Existing activity',
            category: 'quest',
            duration: 60,
            price: 0,
            hosts: 1,
            second_animator: null,
            room: 'Shared Room',
            notes: null,
            created_by: 'creator-user',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: null,
            extra_data: null,
            customer_id: null,
            payment_method: null,
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        });

        const res = await createFullBooking(baseUrl, {
            main: {
                date: '2099-02-13',
                time: '13:00',
                room: 'Main Room',
                hosts: 1,
                secondAnimator: null
            },
            linked: [],
            banquetActivities: [{
                date: '2099-02-13',
                time: '16:00',
                lineId: 'line-second',
                room: 'Shared Room',
                programId: 'quest-60',
                programCode: 'QS',
                label: 'Activity(60)',
                programName: 'Activity',
                category: 'quest',
                duration: 60,
                price: 0,
                hosts: 1,
                status: 'confirmed',
                createdBy: 'creator-user'
            }]
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.activityBookings.length, 1);
        const activityId = res.data.activityBookings[0].id;
        const roomLink = res.data.sharedRoomLinks.find(link => link.relationType === 'shared_room_activity');
        assert.ok(roomLink, 'shared-room activity link should be returned');
        assert.equal(roomLink.bookingId, activityId);
        assert.equal(roomLink.targetId, 'BK-2099-0999');
        assert.notEqual(roomLink.bookingId, res.data.mainBooking.id);
    });
});

test('POST /api/bookings/full persists separate pinata fields for main and activity bookings', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createFullBooking(baseUrl, {
            main: {
                date: '2099-02-13',
                time: '13:00',
                lineId: 'line-main',
                lineName: 'Anna',
                room: 'Room A',
                programId: 'pinata_15',
                programCode: 'ПІН',
                label: 'Пін+1M',
                programName: 'Піньята',
                category: 'pinata',
                duration: 15,
                price: 700,
                hosts: 1,
                secondAnimator: null,
                pinataMode: 'park',
                pinataNumber: '501',
                pinataFiller: '1M',
                pinataFillerNumber: '1M',
                status: 'confirmed',
                createdBy: 'creator-user'
            },
            linked: [],
            banquetActivities: [{
                date: '2099-02-13',
                time: '13:20',
                lineId: 'line-second',
                lineName: 'Second Animator',
                room: 'Room A',
                programId: 'pinata_pro_15',
                programCode: 'ПІНН',
                label: 'Пін+свій',
                programName: 'Піньята PRO',
                category: 'pinata',
                duration: 15,
                price: 1000,
                hosts: 1,
                secondAnimator: null,
                pinataMode: 'park',
                pinataNumber: '512',
                pinataFiller: null,
                pinataFillerNumber: 'client_filler',
                status: 'confirmed',
                createdBy: 'creator-user'
            }]
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.activityBookings.length, 1);

        assert.equal(res.data.mainBooking.pinataMode, 'park');
        assert.equal(res.data.mainBooking.pinataNumber, '501');
        assert.equal(res.data.mainBooking.pinataFiller, '1M');
        assert.equal(res.data.mainBooking.pinataFillerNumber, '1M');
        assert.equal(res.data.activityBookings[0].pinataMode, 'park');
        assert.equal(res.data.activityBookings[0].pinataNumber, '512');
        assert.equal(res.data.activityBookings[0].pinataFiller, null);
        assert.equal(res.data.activityBookings[0].pinataFillerNumber, 'client_filler');

        const mainRow = state.rows.find(row => row.id === res.data.mainBooking.id);
        const activityRow = state.rows.find(row => row.id === res.data.activityBookings[0].id);
        assert.equal(mainRow.pinata_number, '501');
        assert.equal(mainRow.pinata_filler, '1M');
        assert.equal(mainRow.pinata_filler_number, '1M');
        assert.equal(activityRow.pinata_number, '512');
        assert.equal(activityRow.pinata_filler, null);
        assert.equal(activityRow.pinata_filler_number, 'client_filler');
    });
});

test('POST /api/bookings/full allows same-banquet activity to overlap its own kitchen room root', async () => {
    await withApp({ stateBackedRoomConflicts: true }, async ({ baseUrl }) => {
        const res = await createFullBooking(baseUrl, {
            main: {
                date: '2099-02-13',
                time: '12:45',
                lineId: 'banquet-service',
                lineName: 'Banquet service',
                room: 'Marvel Room',
                programId: null,
                programCode: 'KITCHEN',
                label: 'Kitchen order',
                programName: 'Kitchen',
                category: 'kitchen',
                duration: 120,
                price: 0,
                hosts: 0,
                secondAnimator: null,
                extraData: {
                    bookingWorkspace: { scenario: 'kitchen_only' },
                    bookingPackage: {
                        menuPositions: [
                            { id: 'menu-1', title: 'Fruit plate', quantity: 2, servingTime: '12:45' }
                        ],
                        serviceEvents: []
                    }
                }
            },
            linked: [],
            banquetActivities: [{
                date: '2099-02-13',
                time: '12:45',
                lineId: 'line-main',
                room: 'Marvel Room',
                programId: 'quest-60',
                programCode: 'QS',
                label: 'Activity(60)',
                programName: 'Activity',
                category: 'quest',
                duration: 60,
                price: 0,
                hosts: 1,
                status: 'confirmed',
                createdBy: 'creator-user'
            }]
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.mainBooking.lineId, 'banquet-service');
        assert.equal(res.data.activityBookings.length, 1);
        assert.equal(res.data.activityBookings[0].lineId, 'line-main');
        assert.equal(res.data.activityBookings[0].room, 'Marvel Room');
    });
});

test('POST /api/bookings/full still rejects banquet activity when an unrelated room booking overlaps', async () => {
    await withApp({ stateBackedRoomConflicts: true }, async ({ baseUrl, state }) => {
        state.rows.push({
            id: 'BK-2099-ROOM',
            business_context: 'event_genix',
            date: '2099-02-13',
            time: '12:45',
            line_id: 'line-other',
            program_id: 'anim-60',
            program_code: 'AN',
            label: 'Other booking',
            program_name: 'Other booking',
            category: 'animation',
            duration: 60,
            price: 0,
            hosts: 1,
            second_animator: null,
            room: 'Marvel Room',
            notes: null,
            created_by: 'other-user',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: null,
            extra_data: null,
            customer_id: null,
            payment_method: null,
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        });

        const res = await createFullBooking(baseUrl, {
            main: {
                date: '2099-02-13',
                time: '12:00',
                lineId: 'banquet-service',
                lineName: 'Banquet service',
                room: 'Prep Room',
                programId: null,
                programCode: 'KITCHEN',
                label: 'Kitchen order',
                programName: 'Kitchen',
                category: 'kitchen',
                duration: 30,
                price: 0,
                hosts: 0,
                secondAnimator: null,
                extraData: {
                    bookingWorkspace: { scenario: 'kitchen_only' },
                    bookingPackage: { menuPositions: [], serviceEvents: [] }
                }
            },
            linked: [],
            banquetActivities: [{
                date: '2099-02-13',
                time: '12:45',
                lineId: 'line-main',
                room: 'Marvel Room',
                programId: 'quest-60',
                programCode: 'QS',
                label: 'Activity(60)',
                programName: 'Activity',
                category: 'quest',
                duration: 60,
                price: 0,
                hosts: 1,
                status: 'confirmed',
                createdBy: 'creator-user'
            }]
        });

        assert.equal(res.status, 409, JSON.stringify(res.data));
        assert.equal(res.data.success, false);
        assert.equal(res.data.conflictBookingId, 'BK-2099-ROOM');
    });
});

test('POST /api/bookings/full still rejects banquet activity on a busy animator line', async () => {
    await withApp({ stateBackedLineConflicts: true }, async ({ baseUrl, state }) => {
        state.rows.push({
            id: 'BK-2099-LINE',
            business_context: 'event_genix',
            date: '2099-02-13',
            time: '12:45',
            line_id: 'line-main',
            program_id: 'anim-60',
            program_code: 'AN',
            label: 'Existing line booking',
            program_name: 'Existing line booking',
            category: 'animation',
            duration: 60,
            price: 0,
            hosts: 1,
            second_animator: null,
            room: 'Another Room',
            notes: null,
            created_by: 'other-user',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: null,
            extra_data: null,
            customer_id: null,
            payment_method: null,
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        });

        const res = await createFullBooking(baseUrl, {
            main: {
                date: '2099-02-13',
                time: '12:00',
                lineId: 'banquet-service',
                lineName: 'Banquet service',
                room: 'Prep Room',
                programId: null,
                programCode: 'KITCHEN',
                label: 'Kitchen order',
                programName: 'Kitchen',
                category: 'kitchen',
                duration: 30,
                price: 0,
                hosts: 0,
                secondAnimator: null,
                extraData: {
                    bookingWorkspace: { scenario: 'kitchen_only' },
                    bookingPackage: { menuPositions: [], serviceEvents: [] }
                }
            },
            linked: [],
            banquetActivities: [{
                date: '2099-02-13',
                time: '12:45',
                lineId: 'line-main',
                room: 'Marvel Room',
                programId: 'quest-60',
                programCode: 'QS',
                label: 'Activity(60)',
                programName: 'Activity',
                category: 'quest',
                duration: 60,
                price: 0,
                hosts: 1,
                status: 'confirmed',
                createdBy: 'creator-user'
            }]
        });

        assert.equal(res.status, 409, JSON.stringify(res.data));
        assert.equal(res.data.success, false);
        assert.equal(res.data.conflictBookingId, 'BK-2099-LINE');
    });
});

test('POST /api/bookings keeps Maysternya booking durable when automatic lead handoff fails', async () => {
    await withApp({ leadHandoffFails: true }, async ({ baseUrl, state }) => {
        const res = await createBooking(baseUrl, {
            businessContext: 'maysternya_doli',
            date: '2099-02-11',
            time: '14:30',
            lineId: 'md-consult-room',
            room: 'Онлайн',
            programId: 'md_full_consult_90',
            programCode: 'FULL',
            label: 'Повна консультація',
            programName: 'Повна консультація',
            category: 'consultation',
            duration: 90,
            price: 0,
            customer: {
                name: 'Клієнт Майстерні',
                phone: '+380991111111'
            }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.serverVerified, true);
        assert.equal(res.data.booking.businessContext, 'maysternya_doli');
        assert.equal(state.rows.length, 1);
        assert.equal(state.rows[0].business_context, 'maysternya_doli');
        assert.equal(state.rows[0].customer_id, 701);
        assert.equal(state.leadAttempts, 1);
        assert.ok(state.tx.includes('SAVEPOINT booking_optional_step'));
        assert.ok(state.tx.includes('ROLLBACK TO SAVEPOINT booking_optional_step'));
        assert.ok(state.tx.includes('RELEASE SAVEPOINT booking_optional_step'));
        assert.ok(state.tx.includes('COMMIT'));
    });
});

test('POST /api/bookings rolls back the entire booking when its lead handoff reports a PostgreSQL deadlock', async () => {
    const deadlock = Object.assign(new Error('Synthetic handoff deadlock'), { code: '40P01' });
    await withApp({ leadHandoffError: deadlock }, async ({ baseUrl, state }) => {
        const response = await createBooking(baseUrl, {
            businessContext: 'dar',
            date: '2099-02-12',
            time: '15:30',
            lineId: 'specialist-main',
            room: 'Specialist',
            programId: 'dar-consultation',
            programCode: 'CONSULT',
            label: 'Fixture consultation',
            programName: 'Fixture consultation',
            category: 'consultation',
            duration: 60,
            price: 0,
            customer: { name: 'Synthetic fixture', phone: '+380000000011' }
        });
        assert.equal(response.status, 409, JSON.stringify(response.data));
        assert.equal(response.data.success, false);
        assert.equal(response.data.code, 'lead_transaction_conflict');
        assert.equal(state.leadAttempts, 1);
        assert.ok(state.tx.includes('ROLLBACK TO SAVEPOINT booking_optional_step'));
        assert.ok(state.tx.includes('RELEASE SAVEPOINT booking_optional_step'));
        assert.ok(state.tx.includes('ROLLBACK'));
        assert.equal(state.tx.includes('COMMIT'), false);
        assert.equal(state.rows.length, 0);
    });
});

test('POST /api/bookings creates Dar simple-timeline bookings with scoped context', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createBooking(baseUrl, {
            businessContext: 'dar',
            date: '2099-02-12',
            time: '15:30',
            lineId: 'specialist-main',
            room: 'Cabinet',
            programId: 'specialist_service_30',
            programCode: 'SERVICE',
            label: 'Service(30)',
            programName: 'Service 30',
            category: 'custom',
            duration: 30,
            price: 0,
            customer: {
                name: 'Dar Client',
                phone: '+380992222222'
            }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.serverVerified, true);
        assert.equal(res.data.booking.businessContext, 'dar');
        assert.equal(state.rows.length, 1);
        assert.equal(state.rows[0].business_context, 'dar');
        assert.equal(state.rows[0].line_id, 'specialist-main');
        assert.equal(state.rows[0].customer_id, 701);
        assert.equal(state.customers[0].business_context, 'dar');
        assert.equal(state.histories[0].businessContext, 'dar');
    });
});

test('POST /api/bookings rejects explicit invalid create status before persistence', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createBooking(baseUrl, {
            status: 'hacked_status'
        });

        assert.equal(res.status, 400);
        assert.equal(res.data.success, false);
        assert.equal(res.data.error, 'Invalid booking status');
        assert.equal(state.rows.length, 0);
        assert.equal(state.histories.length, 0);
    });
});

test('POST /api/bookings fails closed when PostgreSQL reports rollback on commit', async () => {
    await withApp({ commitCommand: 'ROLLBACK' }, async ({ baseUrl, state }) => {
        const res = await createBooking(baseUrl);

        assert.equal(res.status, 500);
        assert.equal(res.data.success, false);
        assert.equal(res.data.code, 'booking_commit_not_verified');
        assert.match(res.data.error, /не підтвердив збереження/);
        assert.ok(state.tx.includes('COMMIT'));
    });
});

test('banquet member booking keeps booking insert and membership insert in one rollbackable transaction', () => {
    const service = read('services', 'banquetGroups.js');
    const start = service.indexOf('async function createMemberBookingInBanquetGroup');
    const end = service.indexOf('async function createActivityBookingInBanquetGroup');
    assert.ok(start >= 0 && end > start, 'createMemberBookingInBanquetGroup service slice exists');
    const slice = service.slice(start, end);

    assert.match(slice, /await client\.query\('BEGIN'\)/);
    assert.ok(
        slice.indexOf('const memberRow = await insertRootMemberBooking') < slice.indexOf('INSERT INTO banquet_group_bookings'),
        'booking row is created before membership insert inside the same transaction'
    );
    assert.ok(
        slice.indexOf('INSERT INTO banquet_group_bookings') < slice.indexOf("await client.query('COMMIT')"),
        'membership insert happens before commit'
    );
    assert.match(slice, /await client\.query\('ROLLBACK'\)\.catch\(\(\) => \{\}\)/);
    assert.match(service, /groupName: null/);
    assert.match(service, /const ATOMIC_MEMBER_BOOKING_ROLES = new Set\(\['kitchen', 'service', 'manual'\]\)/);
    assert.match(service, /function resolveAtomicBanquetCustomerId/);
    assert.match(service, /CUSTOMER_BANQUET_MISMATCH/);
    assert.doesNotMatch(service, /normalizeShortText\(primary\.group_name/);
});

test('booking read compatibility prefers workspace comments and sanitizes recurring legacy fields', () => {
    const bookingJs = read('js', 'booking.js');
    const detailStart = bookingJs.indexOf('async function showBookingDetails');
    const detailEnd = bookingJs.indexOf('// v24.3.1: CRM');
    const detailSlice = bookingJs.slice(detailStart, detailEnd);
    const recurringStart = bookingJs.indexOf('// Form submit handler');
    const recurringEnd = bookingJs.indexOf('// ==========================================\r\n// v30.3: BULK OPERATIONS');
    const recurringSlice = bookingJs.slice(recurringStart, recurringEnd);

    assert.match(bookingJs, /function bookingWorkspaceCommentForDisplay/);
    assert.match(bookingJs, /workspaceComment\s*\|\|\s*legacyComment/);
    assert.match(detailSlice, /renderBookingCommentDetailRow\(booking/);
    assert.doesNotMatch(detailSlice, /booking\.notes \? `<div class="booking-detail-row"><span class="label">Примітки:/);
    assert.match(bookingJs, /bookingCommentValueForType\(editComments, editCommentType\) \|\| booking\.notes/);
    assert.match(bookingJs, /bookingCommentValueForType\(duplicateComments, duplicateCommentType\) \|\| booking\.notes/);
    assert.match(recurringSlice, /groupName: recurringLegacyGroupNameForBooking\(booking\)/);
    assert.match(recurringSlice, /notes: recurringLegacyNotesForBooking\(booking\)/);
    assert.match(recurringSlice, /extraData: recurringExtraDataForBooking\(booking\)/);
    assert.doesNotMatch(recurringSlice, /notes: booking\.notes \|\| null/);
    assert.match(bookingJs, /function recurringExtraDataForBooking[\s\S]*return \{ bookingWorkspace: recurringWorkspace \};/);
});

test('booking drawer source bridge cannot bypass stale context validation into normal create', () => {
    const bookingJs = read('js', 'booking.js');
    const createFlowBlock = bookingJs.slice(
        bookingJs.indexOf('const activityFirstKitchenBridge = validateActivityFirstKitchenBridge'),
        bookingJs.indexOf('if (createResult && createResult.success === false)')
    );
    const sourceContextBlock = bookingJs.slice(
        bookingJs.indexOf('function buildBookingRoomSourceContext'),
        bookingJs.indexOf('function clearAutoFilledBanquetFromRoomSelection')
    );

    assert.match(sourceContextBlock, /generationId/);
    assert.match(sourceContextBlock, /drawerGenerationId/);
    assert.match(sourceContextBlock, /function bookingRoomSourceContextStaleReason/);
    assert.match(createFlowBlock, /if \(createPath\.blocked\)[\s\S]*unlockSubmitBtn\(\);\s*return;/);
    assert.ok(
        createFlowBlock.indexOf('if (createPath.blocked)') <
            createFlowBlock.indexOf('apiCreateBanquetMemberBookingFromSource'),
        'activity-first source API stays behind stale-context guard'
    );
    assert.ok(
        createFlowBlock.indexOf('if (createPath.blocked)') <
            createFlowBlock.indexOf('apiCreateBanquetActivityBookingFromSource'),
        'kitchen-first source API stays behind stale-context guard'
    );
    assert.ok(
        createFlowBlock.indexOf('apiCreateBanquetMemberBookingFromSource') <
            createFlowBlock.indexOf('createResult = await apiCreateBooking(booking,'),
        'normal create remains only after source bridge branches'
    );
});

test('booking drawer keeps timeline arrival draft separate from activity booking time', () => {
    const bookingJs = read('js', 'booking.js');
    const apiJs = read('js', 'api.js');
    const indexHtml = read('index.html');
    const arrivalDraftBlock = bookingJs.slice(
        bookingJs.indexOf('function initializeBookingArrivalDraft'),
        bookingJs.indexOf('async function openBookingPanel')
    );
    const openBlock = bookingJs.slice(
        bookingJs.indexOf('async function openBookingPanel'),
        bookingJs.indexOf('// Скинути toggle додаткового ведучого')
    );

    assert.match(arrivalDraftBlock, /guestArrivalTime:[\s\S]*timeline_click/);
    assert.match(openBlock, /initializeBookingArrivalDraft\(time, options\.banquetContext\)/);
    assert.match(openBlock, /document\.getElementById\('bookingTime'\)\.value = time/);
    assert.match(indexHtml, /id="bookingGuestArrivalTime"/);
    assert.match(indexHtml, /Старт активності:/);
    assert.match(indexHtml, /Незалежний час приходу гостей\. Старт активності не змінюється\./);
    assert.match(bookingJs, /function syncBookingGuestArrivalField/);
    assert.match(bookingJs, /visibleArrivalInput \? arrivalInput\.value/);
    assert.match(bookingJs, /BookingDrawerState\.arrivalDraft = \{[\s\S]*source: 'arrival_input'/);
    assert.match(bookingJs, /apiCreateBooking\(booking, \{ banquetContext, confirmedPastDate \}\)/);
    assert.match(bookingJs, /apiCreateBookingFull\(booking, linked, \{ banquetActivities, banquetContext, confirmedPastDate \}\)/);
    assert.match(apiJs, /if \(options\.banquetContext\) payload\.banquetContext = options\.banquetContext/);
});

test('bookingTime remains the only editable activity start source for create payload', () => {
    const bookingJs = read('js', 'booking.js');
    const indexHtml = read('index.html');
    const formDataBlock = bookingJs.slice(
        bookingJs.indexOf('function getBookingFormData'),
        bookingJs.indexOf('async function validateBookingConflicts')
    );
    const bookingObjectBlock = bookingJs.slice(
        bookingJs.indexOf('function buildBookingObject'),
        bookingJs.indexOf('async function buildSecondAnimatorBooking')
    );
    const timeChangeBlock = bookingJs.slice(
        bookingJs.indexOf('function refreshBookingTimeDependentsAfterChange'),
        bookingJs.indexOf('function stepBookingTimeControl')
    );

    assert.match(indexHtml, /<select[^>]+id="bookingTime"/);
    assert.doesNotMatch(indexHtml, /<input[^>]+id="bookingTime"/);
    assert.match(formDataBlock, /const time = document\.getElementById\('bookingTime'\)\?\.value/);
    assert.match(formDataBlock, /time, lineId, lineName/);
    assert.match(bookingObjectBlock, /time:\s*formData\.time/);
    assert.doesNotMatch(timeChangeBlock, /bookingGuestArrivalTime|arrivalDraft|syncBookingGuestArrivalField/);
});

test('booking create failure keeps drawer open and draft data in place', () => {
    const bookingJs = read('js', 'booking.js');
    const failureBlock = bookingJs.slice(
        bookingJs.indexOf('if (createResult && createResult.success === false)'),
        bookingJs.indexOf('if (!createResultConfirmed(createResult))')
    );

    assert.match(failureBlock, /showNotification\(createResult\.error \|\| 'Помилка створення бронювання', 'error'\)/);
    assert.match(failureBlock, /unlockSubmitBtn\(\);\s*return;/);
    assert.doesNotMatch(failureBlock, /closeBookingPanel\(|resetBookingDrawerStateForOpen|bookingTime'\)\.value\s*=/);
});

test('active add-to-existing create path only resolves atomic endpoints or blocked states', () => {
    const savePath = read('js', 'booking-save-path.js');
    const bookingJs = read('js', 'booking.js');
    const endpointBlock = savePath.slice(
        savePath.indexOf('function bookingCreatePathEndpoint'),
        savePath.indexOf('function buildBookingCreatePath')
    );
    const resolverBlock = savePath.slice(
        savePath.indexOf('function resolveBookingCreatePath'),
        savePath.indexOf("if (typeof window !== 'undefined')")
    );
    const createFlowBlock = bookingJs.slice(
        bookingJs.indexOf('const createPath = resolveBookingCreatePath'),
        bookingJs.indexOf('if (createResult && createResult.success === false)')
    );
    const activeGuardIndex = resolverBlock.indexOf('activeBanquetIntent && !standaloneBookingOverride');
    const finalNormalFallbackIndex = resolverBlock.indexOf("return buildBookingCreatePath(normalKind || 'normal_booking'");

    assert.match(endpointBlock, /case 'existing_group_member':[\s\S]*\/api\/banquets\/\$\{encodeURIComponent\(safeGroupId\)\}\/member-booking/);
    assert.match(endpointBlock, /case 'existing_group_activity':[\s\S]*\/api\/banquets\/\$\{encodeURIComponent\(safeGroupId\)\}\/activity-booking/);
    assert.match(endpointBlock, /case 'normal_booking':[\s\S]*return '\/api\/bookings'/);
    assert.ok(activeGuardIndex >= 0, 'resolver should have active add-to-existing guard');
    assert.ok(finalNormalFallbackIndex > activeGuardIndex, 'normal create fallback should be after active guard');
    assert.match(
        resolverBlock.slice(activeGuardIndex, finalNormalFallbackIndex),
        /active_banquet_context_requires_source_booking[\s\S]*blocked: true/,
        'missing source booking should block before normal fallback'
    );
    assert.match(
        resolverBlock.slice(activeGuardIndex, finalNormalFallbackIndex),
        /active_banquet_context_member[\s\S]*existing_group_member/,
        'active kitchen/member intent should resolve to group member path'
    );
    assert.match(
        resolverBlock.slice(activeGuardIndex, finalNormalFallbackIndex),
        /active_banquet_context_activity[\s\S]*existing_group_activity/,
        'active activity intent should resolve to group activity path'
    );
    assert.match(createFlowBlock, /if \(createPath\.blocked\)[\s\S]*return;/);
    assert.match(createFlowBlock, /if \(finalCreatePath\.blocked\)[\s\S]*return;/);
    assert.ok(
        createFlowBlock.indexOf('if (finalCreatePath.blocked)') <
            createFlowBlock.indexOf('apiCreateBooking(booking,'),
        'final active-context block should run before generic apiCreateBooking'
    );
});

test('POST /api/bookings/full creates Bubble and Pinata in one new banquet membership snapshot', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        const res = await createFullBooking(baseUrl, {
            main: {
                programId: 'bubble',
                programCode: 'BUBBLE',
                label: 'Bubble show',
                programName: 'Bubble show',
                category: 'show',
                duration: 30,
                price: 2400,
                hosts: 1,
                secondAnimator: null
            },
            linked: [],
            banquetActivities: [{
                date: '2099-02-13',
                time: '13:40',
                lineId: 'line-second',
                lineName: 'Second Animator',
                room: 'Room A',
                programId: 'pinata',
                programCode: 'PIN',
                label: 'Pinata',
                programName: 'Pinata',
                category: 'pinata',
                duration: 15,
                price: 700,
                hosts: 1,
                pinataMode: 'park',
                pinataNumber: 'QA-NEW-01',
                pinataFiller: '2XL',
                pinataFillerNumber: 'QA-FILL-01',
                status: 'confirmed',
                createdBy: 'creator-user'
            }],
            banquetContext: {
                mode: 'new',
                groupId: null,
                guestArrivalTime: '12:30'
            }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.activityBookings.length, 1);
        assert.ok(res.data.banquetGroup?.group?.id);
        const groupId = res.data.banquetGroup.group.id;
        const mainId = res.data.mainBooking.id;
        const pinataId = res.data.activityBookings[0].id;
        assert.deepEqual(
            state.banquetMemberships
                .filter(row => row.group_id === groupId)
                .map(row => `${row.booking_id}:${row.role}`).sort(),
            [`${mainId}:primary`, `${pinataId}:activity`].sort()
        );
        assert.equal(res.data.banquetGroup.membership.bookingId, mainId);
        assert.equal(res.data.banquetGroup.membership.role, 'primary');
        assert.deepEqual(
            res.data.banquetGroup.members.map(row => `${row.bookingId}:${row.role}`),
            [`${pinataId}:activity`]
        );
        assert.equal(res.data.activityBookings[0].pinataNumber, 'QA-NEW-01');
        assert.equal(state.rows.find(row => row.id === pinataId).pinata_number, 'QA-NEW-01');
        const mainExtra = JSON.parse(state.rows.find(row => row.id === mainId).extra_data);
        const pinataExtra = JSON.parse(state.rows.find(row => row.id === pinataId).extra_data);
        assert.deepEqual(mainExtra.multiActivity.activityIds, ['bubble', 'pinata']);
        assert.deepEqual(pinataExtra.multiActivity.activityIds, ['bubble', 'pinata']);
        assert.ok(state.tx.filter(item => item === 'BEGIN').length >= 1);
        assert.ok(state.tx.filter(item => item === 'COMMIT').length >= 1);
    });
});

test('POST /api/bookings/full reconciles an earlier exact-match pinata into a newly created banquet group', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        state.customers.push({
            id: 701,
            business_context: 'event_genix',
            name: 'Banquet Test Customer',
            phone: '+380990000701'
        });
        state.nextCustomerId = 702;
        state.rows.push(
            earlierPinataRow({
                room: 'Ніндзя'
            }),
            earlierPinataRow({
                id: 'BK-2099-PINATA-OTHER-ROOM',
                room: 'Ельза',
                pinata_number: 'QA-OTHER-ROOM'
            }),
            earlierPinataRow({
                id: 'BK-2099-PINATA-LOWER-ROOM',
                room: 'ніндзя',
                pinata_number: 'QA-LOWER-ROOM'
            }),
            earlierPinataRow({
                id: 'BK-2099-PINATA-OTHER-CUSTOMER',
                customer_id: 702,
                pinata_number: 'QA-OTHER-CUSTOMER'
            }),
            earlierPinataRow({
                id: 'BK-2099-PINATA-OTHER-DATE',
                date: '2099-02-14',
                pinata_number: 'QA-OTHER-DATE'
            }),
            earlierPinataRow({
                id: 'BK-2099-PINATA-CANCELLED',
                status: 'cancelled',
                pinata_number: 'QA-CANCELLED'
            })
        );

        const res = await createFullBooking(baseUrl, {
            main: {
                customerId: 701,
                room: '  Ніндзя  ',
                programId: 'bubble',
                programCode: 'BUBBLE',
                label: 'Bubble show',
                programName: 'Bubble show',
                category: 'show',
                duration: 30,
                price: 2400,
                hosts: 1,
                secondAnimator: null
            },
            linked: [],
            banquetActivities: [],
            banquetContext: {
                mode: 'new',
                groupId: null,
                guestArrivalTime: '12:30'
            }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        const groupId = res.data.banquetGroup?.group?.id;
        const mainId = res.data.mainBooking.id;
        assert.ok(groupId);
        assert.deepEqual(
            state.banquetMemberships
                .filter(row => row.group_id === groupId)
                .map(row => `${row.booking_id}:${row.role}`)
                .sort(),
            [`${mainId}:primary`, 'BK-2099-PINATA-EARLIER:activity'].sort()
        );
        for (const excludedId of [
            'BK-2099-PINATA-OTHER-ROOM',
            'BK-2099-PINATA-LOWER-ROOM',
            'BK-2099-PINATA-OTHER-CUSTOMER',
            'BK-2099-PINATA-OTHER-DATE',
            'BK-2099-PINATA-CANCELLED'
        ]) {
            assert.equal(
                state.banquetMemberships.some(row => row.group_id === groupId && row.booking_id === excludedId),
                false,
                `${excludedId} must remain outside the new group`
            );
        }

        const { reconcileBanquetGroupForBooking } = require('../services/banquetGroups');
        const repeated = await reconcileBanquetGroupForBooking({
            bookingId: mainId,
            businessContext: 'event_genix',
            user: { id: 1, username: 'creator-user' },
            source: 'booking_write_auto_group'
        });
        assert.equal(repeated.groupId, groupId);
        assert.deepEqual(repeated.attachedBookingIds, []);
        assert.equal(
            state.banquetMemberships.filter(row =>
                row.group_id === groupId
                && row.booking_id === 'BK-2099-PINATA-EARLIER'
            ).length,
            1
        );
    });
});

test('POST /api/bookings/full leaves an exact-match pinata in place when canonical groups are ambiguous', async () => {
    await withApp({}, async ({ baseUrl, state }) => {
        state.customers.push({
            id: 701,
            business_context: 'event_genix',
            name: 'Banquet Test Customer',
            phone: '+380990000701'
        });
        state.nextCustomerId = 702;
        state.rows.push(earlierPinataRow());
        state.banquetGroups.push({
            id: 'BQ-EXISTING',
            business_context: 'event_genix',
            primary_booking_id: 'BK-2099-OTHER-PRIMARY',
            customer_id: 701,
            date: '2099-02-13',
            room: 'Room A',
            guest_arrival_time: '12:00',
            group_name: 'Existing banquet',
            status: 'active',
            source: 'test',
            meta: {},
            created_by_user_id: 1,
            created_by: 'creator-user',
            updated_by: 'creator-user',
            created_at: '2099-01-01T00:00:00.000Z',
            updated_at: '2099-01-01T00:00:00.000Z'
        });
        state.banquetMemberships.push({
            id: 1,
            group_id: 'BQ-EXISTING',
            business_context: 'event_genix',
            booking_id: 'BK-2099-PINATA-EARLIER',
            role: 'activity',
            sort_order: 100,
            created_by_user_id: 1,
            created_by: 'creator-user',
            created_at: '2099-01-01T00:00:00.000Z'
        });

        const res = await createFullBooking(baseUrl, {
            main: {
                customerId: 701,
                programId: 'bubble',
                programCode: 'BUBBLE',
                label: 'Bubble show',
                programName: 'Bubble show',
                category: 'show',
                duration: 30,
                price: 2400,
                hosts: 1,
                secondAnimator: null
            },
            linked: [],
            banquetActivities: [],
            banquetContext: {
                mode: 'new',
                groupId: null,
                guestArrivalTime: '12:30'
            }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        const newGroupId = res.data.banquetGroup?.group?.id;
        assert.ok(newGroupId);
        assert.equal(
            state.banquetMemberships.some(row =>
                row.group_id === newGroupId
                && row.booking_id === 'BK-2099-PINATA-EARLIER'
            ),
            false
        );
        assert.equal(
            state.banquetMemberships.some(row =>
                row.group_id === 'BQ-EXISTING'
                && row.booking_id === 'BK-2099-PINATA-EARLIER'
            ),
            true
        );
        assert.equal(
            state.banquetMemberships.filter(row => row.booking_id === 'BK-2099-PINATA-EARLIER').length,
            1
        );
    });
});

test('banquet edit path resolves only to the atomic booking-set endpoint when snapshot context exists', () => {
    const savePath = read('js', 'booking-save-path.js');
    const window = {};
    const resolveBookingEditPath = new Function('window', `${savePath}; return window.resolveBookingEditPath;`)(window);

    assert.deepEqual(
        resolveBookingEditPath({ editingBookingId: 'BK-1', banquetEditContext: null }),
        {
            kind: 'single_booking_update',
            endpoint: '/api/bookings/BK-1',
            blocked: false,
            error: null
        }
    );
    assert.deepEqual(
        resolveBookingEditPath({
            editingBookingId: 'BK-1',
            banquetEditContext: {
                groupId: 'BQ-1',
                primaryBookingId: 'BK-1',
                expectedGroupUpdatedAt: '2099-01-01T00:00:00.000Z'
            }
        }),
        {
            kind: 'banquet_booking_set',
            endpoint: '/api/banquets/BQ-1/booking-set',
            groupId: 'BQ-1',
            primaryBookingId: 'BK-1',
            expectedGroupUpdatedAt: '2099-01-01T00:00:00.000Z',
            blocked: false,
            error: null
        }
    );
    const incomplete = resolveBookingEditPath({
        editingBookingId: 'BK-1',
        banquetEditContext: { groupId: 'BQ-1', primaryBookingId: 'BK-1' }
    });
    assert.equal(incomplete.kind, 'banquet_booking_set');
    assert.equal(incomplete.blocked, true);
    assert.match(incomplete.error, /expectedGroupUpdatedAt/);
});

test('legacy banquet integrity guard blocks mutation and opens only a clean canonical replacement form', () => {
    const bookingJs = read('js', 'booking.js');
    const selectorJs = read('js', 'booking-banquet-selector.js');
    const drawerStateJs = read('js', 'booking-drawer-state.js');
    const timelineCss = read('css', 'timeline.css');
    const darkModeCss = read('css', 'dark-mode.css');
    const detailsBlock = bookingJs.slice(
        bookingJs.indexOf('async function showBookingDetails'),
        bookingJs.indexOf('async function createLegacyBanquetReplacement')
    );
    const replacementBlock = bookingJs.slice(
        bookingJs.indexOf('async function createLegacyBanquetReplacement'),
        bookingJs.indexOf('async function editBooking')
    );
    const editBlock = bookingJs.slice(
        bookingJs.indexOf('async function editBooking'),
        bookingJs.indexOf('// DUPLICATE BOOKING')
    );

    assert.match(bookingJs, /const INCOMPLETE_HISTORICAL_BANQUET_WARNING_CODE = 'incomplete_historical_banquet_record'/);
    assert.match(bookingJs, /function banquetSnapshotEditIntegrityIssue/);
    assert.match(bookingJs, /groupStatus === 'active'/);
    assert.match(bookingJs, /primaryStatus === 'cancelled'/);
    assert.match(detailsBlock, /renderLegacyBanquetEditIntegrityGuard\(banquetEditIntegrityIssue\)/);
    assert.match(bookingJs, /role="alert"/);
    assert.match(bookingJs, /tabindex="-1"/);
    assert.match(bookingJs, /aria-describedby="bookingLegacyBanquetEditGuardMessage"/);
    assert.match(detailsBlock, /canEditTimelineBooking\(\) && !banquetEditIntegrityIssue/);
    assert.match(detailsBlock, /banquetEditIntegrityIssue[\s\S]*createLegacyBanquetReplacement/);
    assert.match(editBlock, /banquetSnapshotEditIntegrityIssue\(banquetSnapshot \|\| \{\}\)/);
    assert.ok(
        editBlock.indexOf('banquetSnapshotEditIntegrityIssue') < editBlock.indexOf('shouldRouteBookingEditToAnimatorView'),
        'fresh integrity guard must run before any edit-mode redirect'
    );
    assert.match(editBlock, /focusIntegrityGuard: true/);

    assert.match(replacementBlock, /apiGetBanquetByBooking\(cleanBookingId\)/);
    assert.match(replacementBlock, /legacyReplacementMode: true/);
    assert.match(replacementBlock, /drawerMode: BOOKING_DRAWER_MODES\.CREATE_KITCHEN/);
    assert.match(replacementBlock, /BookingDrawerState\.standaloneBookingOverride = true/);
    assert.match(replacementBlock, /Клієнт і завдаток не перенесені/);
    assert.doesNotMatch(replacementBlock, /duplicateBooking|apiUpdateBooking|apiUpdateBanquetBookingSet|apiCreateBanquetMemberBooking/);
    assert.match(bookingJs, /if \(!BookingDrawerState\.legacyReplacementMode\) \{\s*await applyLeadConversionContextToBookingForm\(\)/);
    assert.match(bookingJs, /!appliedExplicitBanquetContext && !BookingDrawerState\.legacyReplacementMode/);
    assert.match(bookingJs, /if \(BookingDrawerState\.legacyReplacementMode\) \{[\s\S]*clearAutoFilledBanquetFromRoomSelection\(\)/);
    assert.match(selectorJs, /if \(BookingDrawerState\.legacyReplacementMode\) return ''/);
    assert.match(selectorJs, /!BookingDrawerState\.legacyReplacementMode/);
    assert.match(drawerStateJs, /legacyReplacementMode: false/);
    assert.match(timelineCss, /\.booking-legacy-integrity-guard:focus-visible/);
    assert.match(timelineCss, /@media \(max-width: 640px\)[\s\S]*booking-actions--legacy-replacement/);
    assert.match(darkModeCss, /body\.dark-mode \.booking-legacy-integrity-guard/);
});

test('banquet edit frontend hydrates membership snapshot and keeps optimistic conflicts inside the form', () => {
    const bookingJs = read('js', 'booking.js');
    const apiJs = read('js', 'api.js');
    const editBlock = bookingJs.slice(
        bookingJs.indexOf('async function editBooking'),
        bookingJs.indexOf('// ==========================================\n// DUPLICATE BOOKING')
    );
    const hydrationBlock = bookingJs.slice(
        bookingJs.indexOf('function hydrateBanquetEditActivityState'),
        bookingJs.indexOf('function bookingEditConflictExcludeIds')
    );
    const submitBlock = bookingJs.slice(
        bookingJs.indexOf('async function handleBookingSubmit'),
        bookingJs.indexOf('if (typeof window !== \'undefined\') window.handleBookingSubmit')
    );
    const conflictBlock = bookingJs.slice(
        bookingJs.indexOf('async function handleBanquetBookingSetConflict'),
        bookingJs.indexOf('async function handleOptimisticLockConflict')
    );
    const refreshBlock = bookingJs.slice(
        bookingJs.indexOf('async function refreshBanquetEditContextAfterSave'),
        bookingJs.indexOf('function hydrateBanquetEditActivityState')
    );
    const packageOwnerResolutionBlock = bookingJs.slice(
        bookingJs.indexOf('function banquetSnapshotPackageOwnerResolution'),
        bookingJs.indexOf('function createBanquetEditContext')
    );
    const bookingSetPayloadBlock = bookingJs.slice(
        bookingJs.indexOf('function buildBanquetPackageOwnerPatch'),
        bookingJs.indexOf('function banquetEditBookingProgramId')
    );
    const conflictRefreshBlock = bookingJs.slice(
        bookingJs.indexOf('function scheduleSelectedActivityConflictRefresh'),
        bookingJs.indexOf('async function validateSelectedActivityScheduleBeforeSubmit')
    );

    assert.match(bookingJs, /async function resolveBanquetEditSnapshotForOpen[\s\S]*apiGetBanquetByBooking\(candidateId\)/);
    assert.match(editBlock, /resolveBanquetEditSnapshotForOpen\(anchorBooking, options\)/);
    assert.match(editBlock, /banquetSnapshotResolution\.issue[\s\S]*return false/);
    assert.match(editBlock, /banquetEditContext\?\.primaryBooking \|\| anchorBooking/);
    assert.match(editBlock, /banquetEditContext\?\.packageOwnerBooking \|\| booking/);
    assert.match(editBlock, /ticketOwnerBookingId:\s*banquetEditContext\?\.ticketOwnerBookingId/);
    assert.doesNotMatch(editBlock, /multiActivity\?\.activityIds|multi_activity\?\.activityIds/);
    assert.match(packageOwnerResolutionBlock, /ticketSnapshotMembers\.length > 1/);
    assert.match(packageOwnerResolutionBlock, /materialPackageMembers\.length > 1/);
    assert.match(packageOwnerResolutionBlock, /actualPackageOwner[\s\S]*explicitPackageOwner[\s\S]*primaryOwner/);
    assert.match(packageOwnerResolutionBlock, /explicitTicketBookingId && !actualTicketOwner/);
    assert.match(bookingJs, /packageOwnerBookingId:\s*packageOwner\.packageOwnerBookingId/);
    assert.match(bookingSetPayloadBlock, /packageOwnerBookingId/);
    assert.match(bookingSetPayloadBlock, /packageOwnerPatch/);
    assert.match(bookingSetPayloadBlock, /buildBanquetPrimaryPatchWithoutPackageOwnerData/);
    assert.match(bookingSetPayloadBlock, /delete patch\[field\]/);
    assert.match(bookingSetPayloadBlock, /primaryBookingPackage/);
    assert.match(bookingSetPayloadBlock, /storedProgramBasePrice/);
    assert.match(bookingSetPayloadBlock, /date:\s*baseBooking\.date \|\| context\?\.primaryBooking\?\.date/);
    assert.match(bookingSetPayloadBlock, /room:\s*baseBooking\.room \|\| context\?\.primaryBooking\?\.room/);
    assert.match(bookingSetPayloadBlock, /roomResourceId:\s*baseBooking\.roomResourceId/);
    assert.match(bookingSetPayloadBlock, /customerId:\s*baseBooking\.customerId/);
    assert.doesNotMatch(
        bookingSetPayloadBlock.slice(
            bookingSetPayloadBlock.indexOf('function buildBanquetPackageOwnerPatch'),
            bookingSetPayloadBlock.indexOf('function buildBanquetPrimaryPatchWithoutPackageOwnerData')
        ),
        /\btime:\s*baseBooking|\blineId:\s*baseBooking/
    );
    assert.match(hydrationBlock, /context\.activities/);
    assert.match(hydrationBlock, /existingActivityBookingId/);
    assert.match(hydrationBlock, /selectedActivityScheduleTimes/);
    assert.match(hydrationBlock, /selectedActivityPinataFields/);
    assert.match(hydrationBlock, /selectedActivitySecondAnimatorFields/);
    assert.match(bookingJs, /bookingId: persistedFields\.existingActivityBookingId/);
    assert.match(bookingJs, /lineId: persistedFields\.lineId \|\| baseBooking\.lineId/);
    assert.match(bookingJs, /const desiredRows = context\.primaryIsActivity \? scheduleRows\.slice\(1\) : scheduleRows/);
    assert.match(bookingJs, /function applyBanquetPrimaryActivitySelection/);
    assert.match(bookingSetPayloadBlock, /applyBanquetPrimaryActivitySelection\(baseBooking, scheduleRows\[0\], programs, context\)/);
    const primaryActivitySelectionStart = bookingJs.indexOf('function applyBanquetPrimaryActivitySelection');
    const primaryActivitySelectionEnd = bookingJs.indexOf('function buildBanquetPackageOwnerPatch', primaryActivitySelectionStart);
    const primaryActivitySelectionBlock = bookingJs.slice(primaryActivitySelectionStart, primaryActivitySelectionEnd);
    assert.match(primaryActivitySelectionBlock, /buildMultiActivityBookingFromProgram/);
    assert.match(primaryActivitySelectionBlock, /'programId'/);
    assert.match(primaryActivitySelectionBlock, /'programName'/);
    assert.match(primaryActivitySelectionBlock, /adjusted\.programBasePrice = programBasePrice/);
    assert.match(primaryActivitySelectionBlock, /adjusted\.price = finalTotal/);
    assert.match(primaryActivitySelectionBlock, /if \(existingPackage\)[\s\S]*programBasePrice,[\s\S]*finalTotal/);
    assert.match(submitBlock, /apiUpdateBanquetBookingSet/);
    assert.match(submitBlock, /buildBanquetBookingSetPayload/);
    assert.match(submitBlock, /BANQUET_BOOKING_SET_VERSION_CONFLICT/);
    assert.match(submitBlock, /refreshBanquetEditContextAfterSave\(updateResult, banquetEditContext\)/);
    assert.match(submitBlock, /if \(!refreshedContext\)[\s\S]*return;[\s\S]*closeBookingPanel\(true\)[\s\S]*showNotification\(editPath\.kind === 'banquet_booking_set'/);
    assert.match(refreshBlock, /updateResult\?\.banquetGroup/);
    assert.match(refreshBlock, /apiGetBanquetByBooking\(bookingId\)/);
    assert.match(refreshBlock, /if \(!snapshot \|\| snapshot\.success === false \|\| !freshContext\)/);
    assert.match(refreshBlock, /hydrateBanquetEditActivityState\(responseContext\)/);
    assert.match(conflictRefreshBlock, /excludeId:\s*bookingEditConflictExcludeIds\(\)/);
    assert.doesNotMatch(refreshBlock, /'success'/);
    assert.match(conflictBlock, /Залишитись у формі/);
    assert.match(conflictBlock, /if \(!reload\)[\s\S]*return false/);
    assert.match(conflictBlock, /apiGetBanquetByBooking\(bookingId\)/);
    assert.match(apiJs, /async function apiUpdateBanquetBookingSet/);
    assert.match(apiJs, /method: 'PUT'/);
    assert.match(apiJs, /\/banquets\/\$\{encodeURIComponent\(groupId\)\}\/booking-set/);
});

test('banquet primary activity merge preserves the selected program and package totals', () => {
    const bookingJs = read('js/booking.js');
    const helperStart = bookingJs.indexOf('function applyBanquetPrimaryActivitySelection');
    const helperEnd = bookingJs.indexOf('function buildBanquetPackageOwnerPatch', helperStart);
    assert.ok(helperStart >= 0 && helperEnd > helperStart, 'primary activity merge helper exists');

    const context = {
        BookingDrawerState: { banquetEditContext: null },
        buildMultiActivityBookingFromProgram: () => ({
            time: '20:00',
            lineId: 'animator-1',
            programId: 'bubble-show',
            programCode: 'BUBBLE',
            label: 'Бульб(30)',
            programName: 'Бульбашкове шоу',
            category: 'wow',
            duration: 30,
            price: 2700,
            hosts: 1,
            extraData: {
                bookingPackage: {
                    schemaVersion: 1,
                    programBasePrice: 2700,
                    positionsSubtotal: 0,
                    finalTotal: 2700,
                    menuPositions: []
                },
                bookingWorkspace: { secondAnimator: null },
                multiActivity: { role: 'activity', activityCount: 1 }
            }
        }),
        bookingExtraDataObjectFromBooking: booking => booking.extraData || {},
        toBookingMoney: value => Math.round((Number(value) || 0) * 100) / 100
    };
    vm.createContext(context);
    vm.runInContext(
        bookingJs.slice(helperStart, helperEnd)
            + '\nthis.__applyBanquetPrimaryActivitySelection = applyBanquetPrimaryActivitySelection;',
        context
    );

    const result = context.__applyBanquetPrimaryActivitySelection({
        customerId: 77,
        room: 'Міньйон',
        programId: null,
        programBasePrice: 0,
        price: 500,
        extraData: {
            bookingPackage: {
                schemaVersion: 2,
                programBasePrice: 0,
                positionsSubtotal: 400,
                entrySubtotal: 100,
                finalTotal: 500,
                menuPositions: [{ title: 'Тестове меню', quantity: 1, unitPrice: 400 }]
            },
            bookingWorkspace: { comments: { internal: 'keep' } }
        }
    }, {
        index: 0,
        time: '20:00',
        programId: 'bubble-show',
        program: { id: 'bubble-show' }
    }, [{ id: 'bubble-show' }], { primaryIsActivity: true });

    assert.equal(result.programId, 'bubble-show');
    assert.equal(result.programName, 'Бульбашкове шоу');
    assert.equal(result.programBasePrice, 2700);
    assert.equal(result.price, 3200);
    assert.equal(result.customerId, 77);
    assert.equal(result.room, 'Міньйон');
    assert.equal(result.extraData.bookingPackage.finalTotal, 3200);
    assert.equal(result.extraData.bookingPackage.menuPositions[0].title, 'Тестове меню');
    assert.equal(result.extraData.bookingWorkspace.comments.internal, 'keep');
    assert.equal(result.extraData.multiActivity.activityCount, 1);
});
test('booking edit restores the current second animator before availability filtering', () => {
    const bookingJs = read('js', 'booking.js');
    const selectBlock = bookingJs.slice(
        bookingJs.indexOf('async function getAnimatorLinesForBookingDate'),
        bookingJs.indexOf('function selectedSecondAnimatorLineCandidate')
    );
    const resolverBlock = bookingJs.slice(
        bookingJs.indexOf('async function resolveSecondAnimatorSelectionCandidate'),
        bookingJs.indexOf('function selectedAnimatorLineCandidate')
    );
    const editBlock = bookingJs.slice(
        bookingJs.indexOf('async function editBooking'),
        bookingJs.indexOf('// DUPLICATE BOOKING')
    );
    const activitySelectBlock = bookingJs.slice(
        bookingJs.indexOf('async function populateSelectedActivitySecondAnimatorSelects'),
        bookingJs.indexOf('function setSelectedActivityPinataField')
    );

    assert.match(selectBlock, /getAnimatorLinesForBookingDate\(\{ forceAnimatorView: true/);
    assert.match(selectBlock, /async function getAnimatorBookingsForBookingDate/);
    assert.match(selectBlock, /apiGetBookings\(dateStr, \{ timelineView: 'animators'/);
    assert.match(resolverBlock, /secondAnimatorLineId[\s\S]*findLinkedSecondAnimatorBooking[\s\S]*byName/);
    assert.match(selectBlock, /selectedLineId/);
    assert.match(selectBlock, /animatorSelectConflictExcludeIds\(bookings, candidate\.id, options\)/);
    assert.match(selectBlock, /checkConflicts\(candidate\.id, time, duration, excludeId\)/);
    assert.match(activitySelectBlock, /selectedCandidate[\s\S]*excludeBookingIds:\s*bookingEditConflictExcludeIds\(\)/);
    assert.match(editBlock, /resolveSecondAnimatorSelectionCandidate\(\{[\s\S]*secondAnimatorLineId:\s*storedSecondAnimatorLineId[\s\S]*hydrateStandaloneEditSecondAnimatorActivityState\(booking, secondAnimatorCandidate\)/);
    assert.match(editBlock, /populateSecondAnimatorSelect\(\{[\s\S]*populateSelectedActivitySecondAnimatorSelects\(\{ fresh: false \}\)/);
    assert.match(bookingJs, /getSelectedActivitySecondAnimatorFields\(\)\[String\(programId\)\] = state/);
    assert.match(bookingJs, /selectedAnimatorSelectHasUnresolvedLine/);
    assert.match(bookingJs, /second_animator_unresolved/);
    assert.match(bookingJs, /const banquetEditActive = Boolean\(BookingDrawerState\.banquetEditContext\?\.groupId\)/);
    assert.match(bookingJs, /const programs = formPrograms\.length \? formPrograms : getSelectedActivityPrograms\(\)/);
    assert.doesNotMatch(bookingJs.slice(bookingJs.indexOf('async function resolveSecondAnimatorSelect'), bookingJs.indexOf('function updateCustomDuration')), /showNotification\(/);
});
test('booking templates use the shared authenticated request headers', () => {
    const bookingForm = read('js', 'booking-form.js');
    const templateBlock = bookingForm.slice(
        bookingForm.indexOf('// v30.3: BOOKING TEMPLATES'),
        bookingForm.indexOf('// v30.4: PRELIMINARY BOOKING EXPIRY')
    );

    assert.match(templateBlock, /function bookingTemplateAuthHeaders/);
    assert.match(templateBlock, /getAuthHeaders\(withContentType\)/);
    assert.match(templateBlock, /headers: bookingTemplateAuthHeaders\(false\)/);
    assert.match(templateBlock, /headers: bookingTemplateAuthHeaders\(true\)/);
    assert.doesNotMatch(templateBlock, /localStorage\.getItem\(['"]token['"]\)/);
});

test('booking conflict locks serialize line and room resources in deterministic order', async () => {
    clearModules();
    const { lockBookingConflictResources } = require('../services/booking');
    const calls = [];
    const client = {
        query: async (sql, params) => {
            calls.push({ sql, params });
            return { rows: [], rowCount: 1 };
        }
    };

    const keys = await lockBookingConflictResources(client, [
        { businessContext: 'dar', date: '2099-02-12', lineId: 'specialist-main', room: 'Cabinet' },
        { businessContext: 'dar', date: '2099-02-12', lineId: 'specialist-main', room: 'Cabinet' }
    ], 'dar');

    assert.deepEqual(keys, [
        'line:dar:2099-02-12:specialist-main',
        'room:dar:2099-02-12:cabinet'
    ]);
    const lockCalls = calls.filter(call => /pg_advisory_xact_lock/i.test(call.sql));
    assert.equal(lockCalls.length, 2);
    assert.ok(calls.some(call => /FROM timeline_resources/i.test(call.sql)));
    assert.deepEqual(lockCalls.map(call => call.params[0]), ['booking_conflict_v1', 'booking_conflict_v1']);
});
