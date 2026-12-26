const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    [
        '../db',
        '../middleware/auth',
        '../services/bookingVisibility',
        '../services/booking',
        '../services/telegram',
        '../services/bookingAutomation',
        '../services/websocket',
        '../services/eventBus',
        '../routes/dashboard',
        '../routes/bookings'
    ].forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

function bookingRow(overrides = {}) {
    return {
        id: 'BK-2026-0001',
        date: '2099-02-14',
        time: '10:00',
        line_id: 'line-1',
        program_id: 'custom',
        program_code: 'TEST',
        label: 'Test booking',
        program_name: 'Test booking',
        category: 'custom',
        duration: 60,
        price: 0,
        hosts: null,
        second_animator: null,
        pinata_filler: null,
        costume: null,
        room: 'Room A',
        notes: null,
        created_by: 'tester',
        created_at: new Date('2099-01-01T00:00:00Z').toISOString(),
        linked_to: null,
        status: 'confirmed',
        kids_count: null,
        updated_at: new Date('2099-01-01T00:00:00Z').toISOString(),
        group_name: null,
        extra_data: null,
        business_context: 'event_genix',
        skip_notification: false,
        customer_id: null,
        payment_method: null,
        certificate_id: null,
        ...overrides
    };
}

function makeDb(initialRows) {
    const state = {
        rows: initialRows.map(row => ({ ...row })),
        tx: [],
        histories: [],
        released: 0
    };

    const normalizeContext = value => {
        const raw = String(value || 'event_genix').trim().toLowerCase();
        return ['park_zakrevsky', 'park', 'pzp'].includes(raw) ? 'event_genix' : raw;
    };
    const roomConflictMatches = (row, roomParam, resourceIdsParam = []) => {
        const rooms = new Set((Array.isArray(roomParam) ? roomParam : [roomParam]).map(String));
        const resourceIds = new Set((Array.isArray(resourceIdsParam) ? resourceIdsParam : [resourceIdsParam]).filter(Boolean).map(String));
        if (String(row.room_resource_id || '').trim()) {
            return resourceIds.has(String(row.room_resource_id));
        }
        return rooms.has(String(row.room || '')) || resourceIds.has(String(row.line_id || ''));
    };
    const hasScopedBusinessContext = sql =>
        sql.includes('business_context = $') ||
        sql.includes("COALESCE(business_context, 'event_genix')") ||
        sql.includes('CASE WHEN LOWER(COALESCE(NULLIF(BTRIM(business_context)');

    async function query(text, params = []) {
        const sql = String(text).replace(/\s+/g, ' ').trim();
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
            state.tx.push(sql);
            return { rows: [], rowCount: 0 };
        }

        if (/pg_advisory_xact_lock/i.test(sql)) {
            return { rows: [{ pg_advisory_xact_lock: true }], rowCount: 1 };
        }

        if (/SELECT name FROM lines_by_date/i.test(sql)) {
            return { rows: [] };
        }

        if (/FROM timeline_resources/i.test(sql)) {
            const roomNames = [...new Set([
                ...state.rows.map(row => row.room).filter(Boolean),
                'Room A',
                'Room B',
                'Shared Room'
            ])];
            return {
                rows: roomNames.map((name, index) => ({
                    id: index + 1,
                    business_context: 'event_genix',
                    resource_id: `room-${String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
                    type: 'room',
                    name,
                    short_name: null,
                    color: '#123456',
                    capacity: null,
                    equipment: [],
                    is_active: true,
                    sort_order: index + 1,
                    metadata: {}
                })),
                rowCount: roomNames.length
            };
        }

        if (/SELECT \* FROM bookings WHERE id = \$1(?: AND (?:COALESCE\(business_context, 'event_genix'\)|CASE WHEN LOWER\(COALESCE\(NULLIF\(BTRIM\(business_context\), ''\), 'event_genix'\)\)[\s\S]+?END) = \$2)?(?: FOR UPDATE)?$/i.test(sql)) {
            const businessContext = params.length > 1 ? params[1] : null;
            return {
                rows: state.rows.filter(row =>
                    row.id === params[0] &&
                    (!businessContext || normalizeContext(row.business_context) === normalizeContext(businessContext))
                )
            };
        }

        if (/SELECT \* FROM bookings WHERE linked_to = \$1(?: AND (?:business_context|COALESCE\(business_context, 'event_genix'\)|CASE WHEN LOWER\(COALESCE\(NULLIF\(BTRIM\(business_context\), ''\), 'event_genix'\)\)[\s\S]+?END) = \$2)? AND (?:status != 'cancelled'|LOWER\(COALESCE\(NULLIF\(BTRIM\(status\), ''\), 'confirmed'\)\) != 'cancelled') FOR UPDATE/i.test(sql)) {
            const businessContext = params[1];
            return {
                rows: state.rows.filter(row =>
                    row.linked_to === params[0] &&
                    (!businessContext || normalizeContext(row.business_context) === normalizeContext(businessContext)) &&
                    row.status !== 'cancelled'
                )
            };
        }

        if (/FROM bookings WHERE date = \$1 AND line_id = \$2/i.test(sql)) {
            const hasBusinessContext = hasScopedBusinessContext(sql);
            const businessContext = hasBusinessContext ? params[2] : null;
            const exclude = new Set((businessContext ? params[3] : params[2]) || []);
            return {
                rows: state.rows.filter(row =>
                    row.date === params[0] &&
                    row.line_id === params[1] &&
                    (!businessContext || normalizeContext(row.business_context) === normalizeContext(businessContext)) &&
                    row.status !== 'cancelled' &&
                    !exclude.has(row.id)
                )
            };
        }

        if (/FROM bookings b LEFT JOIN banquet_group_bookings/i.test(sql)) {
            const aliasMode = Array.isArray(params[1]);
            const exclude = new Set((aliasMode ? params[4] : params[3]) || []);
            const resourceIds = aliasMode ? params[3] : [];
            return {
                rows: state.rows
                    .filter(row =>
                        row.date === params[0] &&
                        roomConflictMatches(row, params[1], resourceIds) &&
                        normalizeContext(row.business_context) === normalizeContext(params[2]) &&
                        row.status !== 'cancelled' &&
                        !exclude.has(row.id)
                    )
                    .map(row => ({
                        ...row,
                        banquet_group_id: row.banquet_group_id || null,
                        banquet_group_role: row.banquet_group_role || null
                    }))
            };
        }

        if (/FROM bookings\s+WHERE date = \$1\s+AND \(\s+room_resource_id = ANY\(\$4::text\[\]\)/i.test(sql)
            || /FROM bookings WHERE date = \$1 AND room = \$2/i.test(sql)) {
            const hasBusinessContext = hasScopedBusinessContext(sql);
            const businessContext = hasBusinessContext ? params[2] : null;
            const aliasMode = Array.isArray(params[1]);
            const resourceIds = aliasMode ? params[3] : [];
            const exclude = new Set((businessContext ? (aliasMode ? params[4] : params[3]) : params[2]) || []);
            return {
                rows: state.rows.filter(row =>
                    row.date === params[0] &&
                    roomConflictMatches(row, params[1], resourceIds) &&
                    (!businessContext || normalizeContext(row.business_context) === normalizeContext(businessContext)) &&
                    row.status !== 'cancelled' &&
                    !exclude.has(row.id)
                )
            };
        }

        if (/FROM banquet_group_bookings/i.test(sql) && /booking_id = ANY\(\$1::text\[\]\)/i.test(sql)) {
            const bookingIds = new Set((params[0] || []).map(String));
            return {
                rows: state.rows
                    .filter(row => bookingIds.has(String(row.id)) && row.banquet_group_id)
                    .map(row => ({
                        booking_id: row.id,
                        group_id: row.banquet_group_id,
                        role: row.banquet_group_role || null
                    }))
            };
        }

        if (/WHERE \(hosts = \$1 OR second_animator = \$1::text\)/i.test(sql)) {
            const hasBusinessContext = hasScopedBusinessContext(sql);
            const businessContext = hasBusinessContext ? params[2] : null;
            const exclude = new Set((businessContext ? params[3] : params[2]) || []);
            return {
                rows: state.rows.filter(row =>
                    row.date === params[1] &&
                    (!businessContext || normalizeContext(row.business_context) === normalizeContext(businessContext)) &&
                    row.status !== 'cancelled' &&
                    !row.linked_to &&
                    !exclude.has(row.id) &&
                    (String(row.hosts || '') === String(params[0]) || String(row.second_animator || '') === String(params[0]))
                )
            };
        }

        if (/^UPDATE bookings SET /i.test(sql)) {
            const scoped = hasScopedBusinessContext(sql);
            const id = scoped ? params[params.length - 2] : params[params.length - 1];
            const businessContext = scoped ? params[params.length - 1] : null;
            const row = state.rows.find(item => item.id === id);
            if (!row) return { rows: [], rowCount: 0 };
            if (businessContext && normalizeContext(row.business_context) !== normalizeContext(businessContext)) {
                return { rows: [], rowCount: 0 };
            }
            const setClause = sql.match(/^UPDATE bookings SET (.+) WHERE id =/i)[1];
            let paramIndex = 0;
            for (const assignment of setClause.split(',')) {
                const field = assignment.split('=')[0].trim();
                if (field === 'updated_at') {
                    row.updated_at = new Date('2099-01-01T00:01:00Z').toISOString();
                } else {
                    row[field] = params[paramIndex++];
                }
            }
            return { rows: [{ ...row }], rowCount: 1 };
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

        throw new Error(`Unexpected booking-linked-atomic query: ${sql}`);
    }

    const pool = {
        query,
        connect: async () => ({
            query,
            release: () => { state.released += 1; }
        })
    };
    return { pool, state };
}

async function listen(app) {
    return new Promise(resolve => {
        const server = app.listen(0, () => {
            resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
        });
    });
}

async function request(baseUrl, body) {
    const res = await fetch(`${baseUrl}/api/bookings/BK-2026-0001/linked-atomic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
}

async function withApp(rows, fn) {
    clearModules();
    const { pool, state } = makeDb(rows);
    installMock('../db', { pool, generateBookingNumber: async () => 'BK-2026-9999' });
    installMock('../middleware/auth', {
        authenticateToken: (req, _res, next) => {
            req.user = { id: 1, username: 'atomic-test', role: 'creator' };
            next();
        },
        requireAction: () => (_req, _res, next) => next()
    });
    installMock('../services/telegram', { notifyTelegram: async () => null });
    installMock('../services/bookingAutomation', { processBookingAutomation: async () => null });
    installMock('../services/websocket', { broadcastBookingEvent: () => null });
    installMock('../services/eventBus', { publish: () => null });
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

test('linked-atomic requires a full edit to reprice a paid host on resize', async () => {
    await withApp([
        bookingRow({ extra_data: { extraHost: { amount: 700, hourlyRate: 700, minutes: 60, lineId: 'line-2' } } }),
        bookingRow({ id: 'BK-2026-0002', line_id: 'line-2', program_id: 'anim_extra', linked_to: 'BK-2026-0001' })
    ], async ({ baseUrl, state }) => {
        const res = await request(baseUrl, {
            main: { duration: 90 },
            linked: [{ id: 'BK-2026-0002', duration: 90 }],
            historyAction: 'resize'
        });
        assert.equal(res.status, 409);
        assert.equal(res.data.code, 'EXTRA_HOST_FULL_EDIT_REQUIRED');
        assert.deepEqual(state.tx, ['BEGIN', 'ROLLBACK']);
    });
});

test('linked-atomic updates main and linked bookings in one committed transaction', async () => {
    await withApp([
        bookingRow({ id: 'BK-2026-0001', time: '10:00', line_id: 'line-1' }),
        bookingRow({ id: 'BK-2026-0002', time: '10:15', line_id: 'line-2', linked_to: 'BK-2026-0001' })
    ], async ({ baseUrl, state }) => {
        const res = await request(baseUrl, {
            main: { time: '11:00', lineId: 'line-3' },
            linked: [{ id: 'BK-2026-0002', time: '11:15' }],
            historyAction: 'drag',
            historyData: { reason: 'unit-test' }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.deepEqual(state.tx, ['BEGIN', 'COMMIT']);
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').time, '11:00');
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').line_id, 'line-3');
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0002').time, '11:15');
        assert.equal(state.histories[0].action, 'drag');
    });
});

test('linked-atomic rejects a weekday move before opening hours', async () => {
    await withApp([
        bookingRow({ id: 'BK-2026-0001', date: '2099-02-13', time: '12:00', duration: 60, line_id: 'line-1' })
    ], async ({ baseUrl, state }) => {
        const res = await request(baseUrl, {
            main: { time: '11:45' },
            historyAction: 'drag',
            historyData: { reason: 'before-opening' }
        });

        assert.equal(res.status, 400, JSON.stringify(res.data));
        assert.equal(res.data.code, 'BOOKING_OUTSIDE_WORKING_HOURS');
        assert.deepEqual(state.tx, ['BEGIN', 'ROLLBACK']);
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').time, '12:00');
    });
});

test('linked-atomic rejects a weekend move that ends after closing hours', async () => {
    await withApp([
        bookingRow({ id: 'BK-2026-0001', date: '2099-02-14', time: '19:00', duration: 30, line_id: 'line-1' })
    ], async ({ baseUrl, state }) => {
        const res = await request(baseUrl, {
            main: { time: '19:45', duration: 30 },
            historyAction: 'drag',
            historyData: { reason: 'after-closing' }
        });

        assert.equal(res.status, 400, JSON.stringify(res.data));
        assert.equal(res.data.code, 'BOOKING_OUTSIDE_WORKING_HOURS');
        assert.deepEqual(state.tx, ['BEGIN', 'ROLLBACK']);
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').time, '19:00');
    });
});

test('linked-atomic allows unchanged legacy out-of-hours booking when editing non-time fields', async () => {
    await withApp([
        bookingRow({ id: 'BK-2026-0001', date: '2099-02-13', time: '10:00', duration: 60, line_id: 'line-1', room: 'Room A' })
    ], async ({ baseUrl, state }) => {
        const res = await request(baseUrl, {
            main: { room: 'Room B' },
            historyAction: 'drag',
            historyData: { reason: 'legacy-room-only' }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.deepEqual(state.tx, ['BEGIN', 'COMMIT']);
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').time, '10:00');
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').room, 'Room B');
    });
});

test('linked-atomic blocks changed legacy out-of-hours time', async () => {
    await withApp([
        bookingRow({ id: 'BK-2026-0001', date: '2099-02-13', time: '10:00', duration: 60, line_id: 'line-1', room: 'Room A' })
    ], async ({ baseUrl, state }) => {
        const res = await request(baseUrl, {
            main: { time: '10:15' },
            historyAction: 'drag',
            historyData: { reason: 'legacy-time-change' }
        });

        assert.equal(res.status, 400, JSON.stringify(res.data));
        assert.equal(res.data.code, 'BOOKING_OUTSIDE_WORKING_HOURS');
        assert.deepEqual(state.tx, ['BEGIN', 'ROLLBACK']);
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').time, '10:00');
    });
});

test('linked-atomic room move syncs linked rows without changing animator line ids', async () => {
    await withApp([
        bookingRow({ id: 'BK-2026-0001', time: '10:00', line_id: 'line-1', room: 'Room A' }),
        bookingRow({ id: 'BK-2026-0002', time: '10:15', line_id: 'line-2', room: 'Room A', linked_to: 'BK-2026-0001' })
    ], async ({ baseUrl, state }) => {
        const res = await request(baseUrl, {
            main: { room: 'Room B' },
            linked: [],
            historyAction: 'drag',
            historyData: { reason: 'room-first-drag' }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.deepEqual(state.tx, ['BEGIN', 'COMMIT']);
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').room, 'Room B');
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').line_id, 'line-1');
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0002').room, 'Room B');
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0002').line_id, 'line-2');
        assert.equal(state.histories[0].data.reason, 'room-first-drag');
    });
});

test('linked-atomic allows same-banquet activity and kitchen overlap', async () => {
    await withApp([
        bookingRow({
            id: 'BK-2026-0001',
            time: '10:00',
            line_id: 'banquet-service',
            room: 'Room A',
            category: 'kitchen',
            program_code: 'KITCHEN',
            banquet_group_id: 'BG-1',
            banquet_group_role: 'kitchen'
        }),
        bookingRow({
            id: 'BK-2026-0002',
            time: '10:15',
            line_id: 'line-2',
            room: 'Room A',
            category: 'animation',
            linked_to: 'BK-2026-0001',
            banquet_group_id: 'BG-1',
            banquet_group_role: 'activity'
        })
    ], async ({ baseUrl, state }) => {
        const res = await request(baseUrl, {
            main: { duration: 90 },
            linked: [{ id: 'BK-2026-0002', duration: 90 }],
            historyAction: 'resize'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.deepEqual(state.tx, ['BEGIN', 'COMMIT']);
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').duration, 90);
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0002').duration, 90);
    });
});

test('linked-atomic blocks same-banquet activity overlap and returns the conflicting booking id', async () => {
    await withApp([
        bookingRow({
            id: 'BK-2026-0001',
            time: '10:00',
            room: 'Room A',
            category: 'animation',
            banquet_group_id: 'BG-1',
            banquet_group_role: 'activity'
        }),
        bookingRow({
            id: 'BK-2026-0002',
            time: '10:15',
            line_id: 'line-2',
            room: 'Room A',
            category: 'quest',
            linked_to: 'BK-2026-0001',
            banquet_group_id: 'BG-1',
            banquet_group_role: 'activity'
        })
    ], async ({ baseUrl, state }) => {
        const res = await request(baseUrl, {
            main: { duration: 90 },
            linked: [{ id: 'BK-2026-0002', duration: 90 }],
            historyAction: 'resize'
        });

        assert.equal(res.status, 409, JSON.stringify(res.data));
        assert.equal(res.data.conflictBookingId, 'BK-2026-0002');
        assert.deepEqual(state.tx, ['BEGIN', 'ROLLBACK']);
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').duration, 60);
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0002').duration, 60);
    });
});

test('linked-atomic cross-line move does not treat hosts count as animator identity', async () => {
    await withApp([
        bookingRow({ id: 'BK-2026-0001', time: '14:00', line_id: 'line-1', room: 'Room A', hosts: 1 }),
        bookingRow({ id: 'BK-2026-0002', time: '14:15', line_id: 'line-2', room: 'Room A', linked_to: 'BK-2026-0001', hosts: 1 }),
        bookingRow({ id: 'BK-2026-0003', time: '14:00', line_id: 'line-99', room: 'Room B', label: 'Pin+1L', hosts: 1 })
    ], async ({ baseUrl, state }) => {
        const res = await request(baseUrl, {
            main: { lineId: 'line-3' },
            linked: [],
            historyAction: 'drag',
            historyData: { reason: 'hosts-is-count-regression' }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.deepEqual(state.tx, ['BEGIN', 'COMMIT']);
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').line_id, 'line-3');
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0003').line_id, 'line-99');
        assert.equal(state.histories[0].action, 'drag');
    });
});

test('linked-atomic Maysternya drag ignores same-time blockers from another timeline context', async () => {
    await withApp([
        bookingRow({
            id: 'BK-2026-0001',
            business_context: 'maysternya_doli',
            time: '14:00',
            line_id: 'line-1',
            room: 'Room A',
            hosts: 1
        }),
        bookingRow({
            id: 'BK-2026-0002',
            business_context: 'maysternya_doli',
            time: '14:15',
            line_id: 'line-2',
            room: 'Room A',
            linked_to: 'BK-2026-0001',
            hosts: 1
        }),
        bookingRow({
            id: 'BK-2026-0003',
            business_context: 'event_genix',
            time: '14:00',
            line_id: 'line-3',
            room: 'Room B',
            label: 'Event Genix blocker',
            hosts: 1
        })
    ], async ({ baseUrl, state }) => {
        const res = await request(baseUrl, {
            businessContext: 'maysternya_doli',
            main: { lineId: 'line-3' },
            linked: [],
            historyAction: 'drag',
            historyData: { reason: 'context-isolation-regression' }
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.deepEqual(state.tx, ['BEGIN', 'COMMIT']);
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').line_id, 'line-3');
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0003').business_context, 'event_genix');
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0003').line_id, 'line-3');
        assert.equal(state.histories[0].data.reason, 'context-isolation-regression');
    });
});

test('linked-atomic rolls back before any update when a linked target conflicts', async () => {
    await withApp([
        bookingRow({ id: 'BK-2026-0001', time: '10:00', line_id: 'line-1' }),
        bookingRow({ id: 'BK-2026-0002', time: '10:15', line_id: 'line-2', linked_to: 'BK-2026-0001' }),
        bookingRow({ id: 'BK-2026-0003', time: '11:00', line_id: 'line-2', label: 'Blocker' })
    ], async ({ baseUrl, state }) => {
        const res = await request(baseUrl, {
            main: { time: '11:00' },
            linked: [{ id: 'BK-2026-0002', time: '11:15' }],
            historyAction: 'shift'
        });

        assert.equal(res.status, 409, JSON.stringify(res.data));
        assert.deepEqual(state.tx, ['BEGIN', 'ROLLBACK']);
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').time, '10:00');
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0002').time, '10:15');
        assert.equal(state.histories.length, 0);
    });
});

test('linked-atomic auto-syncs omitted linked bookings while preserving their time offset', async () => {
    await withApp([
        bookingRow({ id: 'BK-2026-0001', time: '10:00', line_id: 'line-1' }),
        bookingRow({ id: 'BK-2026-0002', time: '10:15', line_id: 'line-2', linked_to: 'BK-2026-0001' })
    ], async ({ baseUrl, state }) => {
        const res = await request(baseUrl, {
            main: { time: '11:00' },
            linked: [],
            historyAction: 'shift'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.deepEqual(state.tx, ['BEGIN', 'COMMIT']);
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0001').time, '11:00');
        assert.equal(state.rows.find(row => row.id === 'BK-2026-0002').time, '11:15');
    });
});
