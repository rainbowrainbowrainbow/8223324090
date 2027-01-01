const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { apiAuthBoundary } = require('../middleware/apiAuthBoundary');
const pkg = require('../package.json');

const TEST_JWT_SECRET = 'route-smoke-jwt-secret';
const TEST_REPORT_KEY = 'route-smoke-report-key';
const TEST_REPORT_SECRET = 'route-smoke-report-secret';
const TEST_TELEGRAM_SECRET = 'route-smoke-telegram-secret';
const TEST_UNIVERSAL_WEBHOOK_TOKEN = 'route-smoke-universal-webhook-token';
const FINANCE_QA_BOOKING_FILTER = "NOT EXISTS (SELECT 1 FROM trusted_qa_run_entities finance_qa_booking JOIN finance_money_qa_runs finance_qa_run ON finance_qa_run.run_id = finance_qa_booking.run_id WHERE finance_qa_booking.entity_type = 'booking' AND finance_qa_booking.entity_id = b.id::text)";

let server;
let baseUrl;
let authToken;
let queries;
let notifiedLeads;
let notifiedProductRequests;
let missingSchemaMigrations;
let missingSchemaColumns;
let routeSmokeAutoBanquetSummaryGroup = false;
let routeSmokeCancelledBookingIds = new Set();
let routeSmokeOnboardingHandlerMode = false;

const originalEnv = {
    JWT_SECRET: process.env.JWT_SECRET,
    REPORT_BOT_API_KEY: process.env.REPORT_BOT_API_KEY,
    REPORT_WEBHOOK_SECRET: process.env.REPORT_WEBHOOK_SECRET,
    WEBHOOK_SECRET: process.env.WEBHOOK_SECRET,
    UNIVERSAL_WEBHOOK_TOKEN: process.env.UNIVERSAL_WEBHOOK_TOKEN,
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    HR_VACANCY_AI_MODEL: process.env.HR_VACANCY_AI_MODEL
};

function banquetTermsPriceRuleRows() {
    return [
        { code: 'banquet_own_cake_fee', value: 500 },
        { code: 'banquet_cork_fee', value: 100 },
        { code: 'banquet_menu_correction_deadline_days', value: 3 },
        { code: 'banquet_date_change_deadline_days', value: 5 }
    ];
}

function listen(app) {
    return new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => {
            const { port } = s.address();
            resolve({ server: s, baseUrl: `http://127.0.0.1:${port}` });
        });
    });
}

function close(s) {
    return new Promise((resolve, reject) => {
        s.close(err => err ? reject(err) : resolve());
    });
}

async function request(method, path, body, headers = {}) {
    const reqHeaders = { ...headers };
    if (body !== undefined && !reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: reqHeaders,
        body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data, text };
}

async function requestMultipart(path, formData, headers = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers,
        body: formData
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data, text };
}

function tokenFor(role = 'creator') {
    return jwt.sign(
        {
            id: role === 'creator' ? 1 : role.length + 10,
            username: role === 'creator' ? 'route-smoke' : `${role}-user`,
            name: role === 'creator' ? 'Route Smoke' : `${role} user`,
            role
        },
        TEST_JWT_SECRET,
        { expiresIn: '1h' }
    );
}

function withAuth(headers = {}, role = 'creator') {
    return { ...headers, Authorization: `Bearer ${role === 'creator' ? authToken : tokenFor(role)}` };
}

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    [
        '../db',
        '../middleware/auth',
        '../services/taskEngine',
        '../services/leadNotifier',
        '../services/report-bot',
        '../services/telegram',
        '../services/chatService',
        '../services/websocket',
        '../services/chat-bot',
        '../services/guardian',
        '../services/linkPreview',
        '../services/profileAvatarStorage',
        '../routes/auth',
        '../routes/settings',
        '../routes/bookings',
        '../routes/banquets',
        '../routes/leads',
        '../routes/packages',
        '../routes/tasks',
        '../routes/users',
        '../routes/designs',
        '../routes/art-director',
        '../routes/warehouse',
        '../routes/hr',
        '../routes/music',
        '../routes/reports',
        '../routes/dashboard',
        '../routes/analytics',
        '../routes/chat',
        '../routes/report-bot',
        '../routes/telegram',
        '../services/maysternyaBookingWebhook',
        '../services/banquetSummary',
        '../services/banquetGroups',
        '../services/booking',
        '../services/timelineResources',
        '../services/leadBookingLink',
        '../services/historyLog',
        '../services/eventBus',
        '../services/costumeInventory'
    ].forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

function createFakePool() {
    const hrState = {
        staff: new Map([
            [42, {
                id: 42,
                name: 'HR Offboard Normal',
                is_active: true,
                hr_pool_status: 'core',
                blacklist_reason: null,
                notes: ''
            }],
            [43, {
                id: 43,
                name: 'HR Offboard Creator',
                is_active: true,
                hr_pool_status: 'core',
                blacklist_reason: null,
                notes: ''
            }],
            [44, {
                id: 44,
                name: 'HR Offboard Current',
                is_active: true,
                hr_pool_status: 'core',
                blacklist_reason: null,
                notes: ''
            }],
            [45, {
                id: 45,
                name: 'HR Onboarding Newbie',
                is_active: true,
                hr_pool_status: 'core',
                blacklist_reason: null,
                notes: '',
                department: 'Operations',
                position: 'Trainee',
                role_type: 'animator',
                secondary_professions: ['barista']
            }],
            [46, {
                id: 46,
                name: 'Dismissed HR Reactivation',
                is_active: false,
                hr_pool_status: 'dismissed',
                blacklist_reason: null,
                notes: '',
                department: 'Operations',
                position: 'Animator',
                role_type: 'animator',
                termination_date: '2099-05-30',
                termination_reason: 'Former employee'
            }],
            [47, {
                id: 47,
                name: 'Dismissed Creator Reactivation',
                is_active: false,
                hr_pool_status: 'dismissed',
                blacklist_reason: null,
                notes: '',
                department: 'Operations',
                position: 'Animator',
                role_type: 'animator',
                termination_date: '2099-05-30',
                termination_reason: 'Former employee'
            }],
            [48, {
                id: 48,
                name: 'HR Offboard No Account None',
                is_active: true,
                hr_pool_status: 'core',
                blacklist_reason: null,
                notes: ''
            }],
            [49, {
                id: 49,
                name: 'HR Offboard No Account Review',
                is_active: true,
                hr_pool_status: 'core',
                blacklist_reason: null,
                notes: ''
            }],
            [50, {
                id: 50,
                name: 'HR Offboard No Account Disable',
                is_active: true,
                hr_pool_status: 'core',
                blacklist_reason: null,
                notes: ''
            }],
            [51, {
                id: 51,
                name: 'Inactive ZRS Fixture',
                is_active: false,
                hr_pool_status: 'dismissed',
                blacklist_reason: null,
                notes: '',
                department: 'Operations',
                position: 'Animator',
                role_type: 'animator'
            }],
            [52, {
                id: 52,
                name: 'HR Onboarding Newbie',
                is_active: true,
                hr_pool_status: 'core',
                blacklist_reason: null,
                notes: '',
                department: 'Finance',
                position: 'Accountant',
                role_type: 'admin'
            }]
        ]),
        salaryAdjustments: new Map([
            [901, { id: 901, staff_id: 45, month: '2026-05', type: 'advance', amount: 100, reason: 'Existing ZRS', created_by: 'route-smoke', created_by_role: 'creator', status: 'applied', created_at: '2026-05-12T10:00:00Z' }],
            [902, { id: 902, staff_id: 45, month: '2026-05', type: 'bonus', amount: 25, reason: 'Existing bonus', created_by: 'route-smoke', status: 'applied', created_at: '2026-05-13T10:00:00Z' }],
            [903, { id: 903, staff_id: 45, month: '2026-04', type: 'advance', amount: 75, reason: 'Locked ZRS', created_by: 'route-smoke', status: 'applied', created_at: '2026-04-12T10:00:00Z' }],
            [904, { id: 904, staff_id: 45, month: '2026-05', type: 'advance', amount: 40, reason: 'Duplicate ZRS', created_by: 'route-smoke', status: 'voided', created_at: '2026-05-11T10:00:00Z', approved_by: 'route-voider', approved_at: '2026-05-11T11:00:00Z', voided_by: 'route-voider', voided_at: '2026-05-11T11:00:00Z', void_reason: 'Duplicate entry', voided_by_role: 'admin' }],
            [905, { id: 905, staff_id: 45, month: '2026-05', type: 'advance', amount: 200, reason: 'Pending ZRS', created_by: 'route-smoke', status: 'pending_review', created_at: '2026-05-10T10:00:00Z' }],
            [906, { id: 906, staff_id: 51, month: '2024-01', type: 'advance', amount: 60, reason: 'Old ZRS history', created_by: 'route-smoke', status: 'applied', created_at: '2024-01-12T10:00:00Z' }],
            [907, { id: 907, staff_id: 45, month: '2023-02', type: 'bonus', amount: 25, reason: 'Bonus-only old month', created_by: 'route-smoke', status: 'applied', created_at: '2023-02-12T10:00:00Z' }],
            [908, { id: 908, staff_id: 52, month: '2026-05', type: 'advance', amount: 30, reason: 'Duplicate name ZRS', created_by: 'director-user', created_by_role: 'director', status: 'applied', created_at: '2026-05-12T09:30:00Z' }]
        ]),
        nextSalaryAdjustmentId: 909,
        payrollPeriodLocks: new Map([
            ['2026-04', { period_month: '2026-04', is_locked: true, locked_at: '2026-04-30T20:00:00Z', locked_by: 'route-smoke', unlocked_at: null, unlocked_by: null, note: 'Route smoke locked period', meta_json: {} }]
        ]),        resourcesByStaff: new Map([
            [42, [{
                id: 501,
                resource_kind: 'warehouse_stock',
                title: 'Радіостанція',
                quantity: '1.00',
                issued_at: '2099-05-01',
                due_return_at: '2099-06-01',
                warehouse_stock_name: 'Рація складу',
                costume_name: null,
                total_count: 1
            }]]
        ]),
        accountsByStaff: new Map([
            [42, [{
                id: 77,
                username: 'offboard.employee',
                name: 'Offboard Employee',
                role: 'animator',
                extra_roles: [],
                profile_id: 770,
                full_name: 'Offboard Employee',
                is_active: true,
                profile_active: true
            }]],
            [43, [{
                id: 78,
                username: 'protected.creator',
                name: 'Protected Creator',
                role: 'creator',
                extra_roles: [],
                profile_id: 780,
                full_name: 'Protected Creator',
                is_active: true,
                profile_active: true
            }]],
            [44, [{
                id: 1,
                username: 'route-smoke',
                name: 'Route Smoke',
                role: 'creator',
                extra_roles: [],
                profile_id: 790,
                full_name: 'Route Smoke',
                is_active: true,
                profile_active: true
            }]],
            [46, [{
                id: 79,
                username: 'rehire.hr.blocked',
                name: 'Rehire HR Blocked',
                role: 'animator',
                extra_roles: [],
                profile_id: 791,
                full_name: 'Rehire HR Blocked',
                is_active: false,
                profile_active: false
            }]],
            [47, [{
                id: 80,
                username: 'rehire.creator.allowed',
                name: 'Rehire Creator Allowed',
                role: 'animator',
                extra_roles: [],
                profile_id: 792,
                full_name: 'Rehire Creator Allowed',
                is_active: false,
                profile_active: false
            }]]
        ]),
        users: new Map([
            [1, { id: 1, username: 'route-smoke', name: 'Route Smoke', role: 'creator', is_active: true }],
            [2, { id: 2, username: 'dasha', name: 'Dasha', role: 'manager', is_active: true }],
            [3, { id: 3, username: 'mentor', name: 'Mentor HR', role: 'hr', is_active: true }]
        ]),
        onboardingTemplates: new Map([
            [11, {
                id: 11,
                name: 'Відповідальний онбординг',
                department: null,
                items: [
                    { key: 'role_intro', title: 'Вступ у роль' },
                    { key: 'access_tools', title: 'Доступи та інструменти' },
                    { key: 'readiness', title: 'Підтвердження готовності' }
                ]
            }]
        ]),
        onboardingProgress: new Map(),
        hrProfessions: new Map([
            ['animator', {
                id: 201,
                key: 'animator',
                title: 'Аніматор',
                checklist: ['Вступ у роль аніматора', 'Пробна зміна аніматора'],
                is_active: true
            }],
            ['barista', {
                id: 202,
                key: 'barista',
                title: 'Бариста',
                checklist: ['Вступ у роль бариста', 'Пробна зміна бариста'],
                is_active: true
            }],
            ['cook', {
                id: 203,
                key: 'cook',
                title: 'Кухар',
                checklist: ['Вступ у роль кухаря'],
                is_active: true
            }],
            ['archived_role', {
                id: 204,
                key: 'archived_role',
                title: 'Архівна професія',
                checklist: [],
                is_active: false
            }]
        ]),
        staffRoleAssignments: new Map([
            ['45:animator', {
                staff_id: 45,
                profession_key: 'animator',
                is_primary: true,
                status: 'active',
                admission_status: 'approved',
                internship_status: 'none'
            }],
            ['45:barista', {
                staff_id: 45,
                profession_key: 'barista',
                is_primary: false,
                status: 'active',
                admission_status: 'pending',
                internship_status: 'in_progress'
            }]
        ]),
        staffProfessionRates: new Map([
            ['45:animator', 175],
            ['45:barista', 150]
        ]),
        staffShiftPreferences: new Map([
            ['45:animator:weekday', { day_type: 'weekday', start_time: '10:00', end_time: '18:00', is_active: true }]
        ]),
        professionChecklistItems: new Map([
            [301, {
                id: 301,
                profession_id: 201,
                item_key: 'chk_animator_intro',
                title: 'Animator role introduction',
                sort_order: 10,
                is_active: true,
                legacy_position: 1,
                created_by: 'migration_294',
                updated_by: 'migration_294',
                created_at: '2099-06-06T11:00:00Z',
                updated_at: '2099-06-06T11:00:00Z'
            }],
            [302, {
                id: 302,
                profession_id: 201,
                item_key: 'chk_animator_trial',
                title: 'Animator trial shift',
                sort_order: 20,
                is_active: true,
                legacy_position: 2,
                created_by: 'migration_294',
                updated_by: 'migration_294',
                created_at: '2099-06-06T11:00:00Z',
                updated_at: '2099-06-06T11:00:00Z'
            }],
            [303, {
                id: 303,
                profession_id: 202,
                item_key: 'chk_barista_intro',
                title: 'Barista role introduction',
                sort_order: 10,
                is_active: true,
                legacy_position: 1,
                created_by: 'migration_294',
                updated_by: 'migration_294',
                created_at: '2099-06-06T11:00:00Z',
                updated_at: '2099-06-06T11:00:00Z'
            }],
            [304, {
                id: 304,
                profession_id: 202,
                item_key: 'chk_barista_trial',
                title: 'Barista trial shift',
                sort_order: 20,
                is_active: true,
                legacy_position: 2,
                created_by: 'migration_294',
                updated_by: 'migration_294',
                created_at: '2099-06-06T11:00:00Z',
                updated_at: '2099-06-06T11:00:00Z'
            }],
            [305, {
                id: 305,
                profession_id: 203,
                item_key: 'chk_cook_intro',
                title: 'Cook role introduction',
                sort_order: 10,
                is_active: true,
                legacy_position: 1,
                created_by: 'migration_294',
                updated_by: 'migration_294',
                created_at: '2099-06-06T11:00:00Z',
                updated_at: '2099-06-06T11:00:00Z'
            }]
        ]),
        professionChecklistProgress: new Map(),
        jobVacancies: new Map([
            [55, { id: 55, business_context: 'event_genix' }],
            [56, { id: 56, business_context: 'event_genix', title: 'Кухар', role_type: 'cook', department: 'cafe', status: 'open' }],
            [57, { id: 57, business_context: 'event_genix', title: 'Бариста', role_type: 'barista', department: 'cafe', status: 'open' }],
            [58, { id: 58, business_context: 'event_genix', title: 'Headcount smoke', role_type: 'animator', department: 'qa', status: 'open', target_hires: 2 }],
            [59, { id: 59, business_context: 'event_genix', title: 'Closed headcount smoke', role_type: 'animator', department: 'qa', status: 'filled', target_hires: 1 }]
        ]),
        jobApplications: new Map([
            [703, { id: 703, vacancy_id: 56, name: 'Кандидат на додаткову професію', status: 'offer', staff_id: null, profession_key: null, onboarding_progress_id: null }],
            [704, { id: 704, vacancy_id: 57, name: 'Новий кандидат вакансії', phone: '+380500000704', birth_date: '2000-04-17', status: 'offer', staff_id: null, profession_key: null, onboarding_progress_id: null }],
            [705, { id: 705, vacancy_id: 58, name: 'Durable headcount hire', status: 'hired', staff_id: 45, profession_key: 'animator', onboarding_progress_id: null }],
            [706, { id: 706, vacancy_id: 59, name: 'Closed durable hire', status: 'hired', staff_id: 45, profession_key: 'animator', onboarding_progress_id: null }]
        ]),
        nextStaffId: 60,
        tasks: [],
        bookings: [],
        bookingLeads: new Map([[777, { id: 777, business_context: 'maysternya_doli', external_id: 'existing-external', source_channel: 'maysternya_bot' }]]),
        leadReferenceProducts: [
            { id: 'natal-chart', business_context: 'maysternya_doli' },
            { id: 'foreign-park-product', business_context: 'event_genix' },
            { id: `program-${'i'.repeat(80)}`.slice(0, 50), business_context: 'maysternya_doli' }
        ],
        customerChildren: [{
            id: 1001,
            business_context: 'event_genix',
            customer_id: 701,
            lead_id: 501,
            booking_id: null,
            name: 'Mia',
            birthday: '2099-05-12',
            age_snapshot: 7,
            note: 'Allergic to peanuts',
            source_kind: 'lead_celebrant',
            source_payload: { source: 'route_smoke_workspace' },
            sort_order: 10,
            created_at: '2099-05-01T10:00:00Z',
            updated_at: '2099-05-01T10:00:00Z'
        }, {
            id: 1002,
            business_context: 'event_genix',
            customer_id: 701,
            lead_id: 501,
            booking_id: null,
            name: 'Leo',
            birthday: '2099-05-14',
            age_snapshot: 5,
            note: 'Prefers Spider-Man',
            source_kind: 'lead_celebrant',
            source_payload: { source: 'route_smoke_workspace' },
            sort_order: 11,
            created_at: '2099-05-01T10:00:00Z',
            updated_at: '2099-05-01T10:00:00Z'
        }],
        banquetGroups: new Map(),
        banquetMemberships: [],
        banquetDeposits: [],
        profileAvatarUrls: new Map(),
        profileAvatarBlobs: new Map(),
        banquetLinks: [{
            id: 31,
            business_context: 'event_genix',
            booking_a_id: 'BK-SUMMARY',
            booking_b_id: 'BK-ACTIVITY',
            relation_type: 'banquet_activity',
            label: 'extra activity',
            created_by: 'route-smoke',
            created_at: '2099-06-01T11:00:00.000Z'
        }],
        customers: [],
        historyRows: [],
        outboxEvents: [],
        nextOnboardingTemplateId: 12,
        nextOnboardingProgressId: 1001,
        nextTaskId: 880,
        nextCustomerChildId: 2000,
        nextBookingSeq: 1,
        nextBanquetMembershipId: 1,
        nextBanquetLinkId: 32,
        nextCustomerId: 970,
        documentAlertsByStaff: new Map([
            [42, [{
                source: 'document',
                id: 301,
                type: 'medical_book',
                title: 'Медкнижка 2026',
                expires_at: '2099-06-02',
                status: 'active',
                total_count: 1
            }]]
        ]),
        nextOffboardingEventId: 900
    };
    const activeTaskStatuses = new Set(['done', 'completed', 'archived', 'cancelled']);
    const routeSmokeBookingRows = () => [
        {
            id: 'BK-SUMMARY',
            business_context: 'event_genix',
            date: '2099-06-20',
            time: '14:00',
            line_id: 'room-marvel',
            program_id: 'birthday_90',
            program_code: 'BD90',
            label: 'Birthday',
            program_name: 'Birthday package',
            category: 'birthday',
            duration: 90,
            price: 3700,
            hosts: 1,
            second_animator: null,
            costume: null,
            room: 'Marvel',
            notes: 'No mushrooms',
            created_by: 'route-smoke',
            linked_to: null,
            status: 'confirmed',
            kids_count: 8,
            group_name: 'Mia birthday',
            customer_id: 701,
            payment_method: 'cash',
            payment_status: null,
            paid_amount: null,
            banquet_guests: 12,
            banquet_adults: 4,
            banquet_tables: 2,
            banquet_menu: 'Legacy should be ignored',
            extra_data: {
                bookingPackage: {
                    programBasePrice: 2500,
                    positionsSubtotal: 1200,
                    finalTotal: 3700,
                    menuPositions: [
                        { productId: 'pizza', title: 'Pizza', quantity: 2, unitPrice: 300, subtotal: 600 },
                        { productId: 'juice', title: 'Juice', quantity: 3, unitPrice: 200, subtotal: 600 }
                    ]
                }
            },
            created_at: '2099-06-01T10:00:00.000Z',
            updated_at: '2099-06-01T10:00:00.000Z'
        },
        {
            id: 'BK-ACTIVITY',
            business_context: 'event_genix',
            date: '2099-06-20',
            time: '15:30',
            line_id: 'animator-1',
            program_name: 'Face painting',
            label: 'Face painting',
            category: 'activity',
            duration: 30,
            price: 700,
            room: 'Marvel',
            notes: 'After cake',
            created_by: 'route-smoke',
            linked_to: null,
            status: routeSmokeCancelledBookingIds.has('BK-ACTIVITY') ? 'cancelled' : 'confirmed',
            extra_data: {},
            created_at: '2099-06-01T10:30:00.000Z',
            updated_at: '2099-06-01T10:30:00.000Z'
        },
        {
            id: 'BK-ACTIVITY-CHILD',
            business_context: 'event_genix',
            date: '2099-06-20',
            time: '15:30',
            line_id: 'animator-2',
            program_name: 'Face painting second host',
            label: 'Second host',
            category: 'activity',
            duration: 30,
            price: 0,
            room: 'Marvel',
            notes: 'Second animator',
            created_by: 'route-smoke',
            linked_to: 'BK-ACTIVITY',
            status: 'confirmed',
            extra_data: {},
            created_at: '2099-06-01T10:35:00.000Z',
            updated_at: '2099-06-01T10:35:00.000Z'
        },
        {
            id: 'BK-AUTO-KITCHEN',
            business_context: 'event_genix',
            date: '2099-06-22',
            time: '12:00',
            line_id: 'banquet-service',
            program_id: null,
            program_code: null,
            label: 'Кухня',
            program_name: 'Banquet kitchen',
            category: 'custom',
            duration: 240,
            price: 0,
            hosts: null,
            second_animator: null,
            costume: null,
            room: 'Марвел',
            room_resource_id: 'room-marvel',
            notes: null,
            created_by: 'route-smoke',
            linked_to: null,
            status: 'confirmed',
            kids_count: null,
            group_name: 'Auto banquet',
            customer_id: 704,
            payment_method: null,
            banquet_guests: null,
            banquet_adults: null,
            banquet_tables: null,
            banquet_menu: null,
            extra_data: {
                bookingPackage: {
                    menuPositions: [
                        { productId: 'menu_pizza', title: 'Pizza', quantity: 4, unitPrice: 300, subtotal: 1200 }
                    ],
                    serviceEvents: [
                        { type: 'room_setup', time: '12:00' },
                        { type: 'food_service', time: '12:45', count: 4 }
                    ]
                }
            },
            created_at: '2099-06-01T11:00:00.000Z',
            updated_at: '2099-06-01T11:00:00.000Z'
        },
        {
            id: 'BK-AUTO-ACTIVITY',
            business_context: 'event_genix',
            date: '2099-06-22',
            time: '13:45',
            line_id: 'animator-7',
            program_id: 'anim_60',
            program_code: 'AN60',
            label: 'AN(60)',
            program_name: 'Animation 60',
            category: 'animation',
            duration: 60,
            price: 900,
            hosts: 1,
            second_animator: null,
            costume: null,
            room: 'Марвел',
            room_resource_id: 'room-marvel',
            notes: null,
            created_by: 'route-smoke',
            linked_to: null,
            status: 'confirmed',
            kids_count: 8,
            group_name: 'Auto banquet',
            customer_id: 704,
            payment_method: null,
            extra_data: {
                bookingPackage: {
                    programBasePrice: 900,
                    positionsSubtotal: 900,
                    finalTotal: 900,
                    menuPositions: [],
                    serviceEvents: []
                }
            },
            created_at: '2099-06-01T11:05:00.000Z',
            updated_at: '2099-06-01T11:05:00.000Z'
        },
        {
            id: 'BK-AUTO-ACTIVITY-SECOND',
            business_context: 'event_genix',
            date: '2099-06-22',
            time: '14:45',
            line_id: 'animator-8',
            program_id: 'bubble_30',
            program_code: 'BUB30',
            label: 'Bubble show',
            program_name: 'Bubble show',
            category: 'show',
            duration: 30,
            price: 800,
            hosts: 1,
            second_animator: null,
            costume: null,
            room: 'Марвел',
            room_resource_id: 'room-marvel',
            notes: null,
            created_by: 'route-smoke',
            linked_to: null,
            status: 'confirmed',
            kids_count: 8,
            group_name: 'Auto banquet',
            customer_id: 704,
            payment_method: null,
            extra_data: {
                bookingPackage: {
                    programBasePrice: 800,
                    positionsSubtotal: 800,
                    finalTotal: 800,
                    menuPositions: [],
                    serviceEvents: []
                }
            },
            created_at: '2099-06-01T11:10:00.000Z',
            updated_at: '2099-06-01T11:10:00.000Z'
        },
        {
            id: 'BK-AUTO-DIFFERENT-CUSTOMER',
            business_context: 'event_genix',
            date: '2099-06-22',
            time: '15:30',
            line_id: 'animator-9',
            program_id: 'anim_30',
            program_code: 'AN30',
            label: 'Different customer activity',
            program_name: 'Different customer activity',
            category: 'animation',
            duration: 30,
            price: 500,
            hosts: 1,
            second_animator: null,
            costume: null,
            room: 'Марвел',
            room_resource_id: 'room-marvel',
            notes: null,
            created_by: 'route-smoke',
            linked_to: null,
            status: 'confirmed',
            kids_count: 5,
            group_name: 'Different customer',
            customer_id: 705,
            payment_method: null,
            extra_data: {},
            created_at: '2099-06-01T11:15:00.000Z',
            updated_at: '2099-06-01T11:15:00.000Z'
        },
        {
            id: 'BK-AUTO-DIFFERENT-ROOM',
            business_context: 'event_genix',
            date: '2099-06-22',
            time: '16:00',
            line_id: 'animator-10',
            program_id: 'quest_30',
            program_code: 'Q30',
            label: 'Different room activity',
            program_name: 'Different room activity',
            category: 'quest',
            duration: 30,
            price: 600,
            hosts: 1,
            second_animator: null,
            costume: null,
            room: 'Ніндзя',
            room_resource_id: 'room-ninja',
            notes: null,
            created_by: 'route-smoke',
            linked_to: null,
            status: 'confirmed',
            kids_count: 8,
            group_name: 'Different room',
            customer_id: 704,
            payment_method: null,
            extra_data: {},
            created_at: '2099-06-01T11:20:00.000Z',
            updated_at: '2099-06-01T11:20:00.000Z'
        },
        {
            id: 'BK-AUTO-DIFFERENT-DATE',
            business_context: 'event_genix',
            date: '2099-06-23',
            time: '13:45',
            line_id: 'animator-11',
            program_id: 'photo_30',
            program_code: 'PHOTO30',
            label: 'Different date activity',
            program_name: 'Different date activity',
            category: 'photo',
            duration: 30,
            price: 600,
            hosts: 1,
            second_animator: null,
            costume: null,
            room: 'Марвел',
            room_resource_id: 'room-marvel',
            notes: null,
            created_by: 'route-smoke',
            linked_to: null,
            status: 'confirmed',
            kids_count: 8,
            group_name: 'Different date',
            customer_id: 704,
            payment_method: null,
            extra_data: {},
            created_at: '2099-06-01T11:25:00.000Z',
            updated_at: '2099-06-01T11:25:00.000Z'
        },
        {
            id: 'BK-AUTO-CANCELLED',
            business_context: 'event_genix',
            date: '2099-06-22',
            time: '17:00',
            line_id: 'animator-12',
            program_id: 'cancelled_30',
            program_code: 'CANCELLED30',
            label: 'Cancelled activity',
            program_name: 'Cancelled activity',
            category: 'animation',
            duration: 30,
            price: 600,
            hosts: 1,
            second_animator: null,
            costume: null,
            room: 'Марвел',
            room_resource_id: 'room-marvel',
            notes: null,
            created_by: 'route-smoke',
            linked_to: null,
            status: 'cancelled',
            kids_count: 8,
            group_name: 'Auto banquet',
            customer_id: 704,
            payment_method: null,
            extra_data: {},
            created_at: '2099-06-01T11:30:00.000Z',
            updated_at: '2099-06-01T11:30:00.000Z'
        },
        {
            id: 'BK-GROUP-PRIMARY',
            business_context: 'event_genix',
            date: '2099-06-21',
            time: '12:00',
            line_id: 'room-marvel',
            label: 'Controlled banquet',
            program_name: 'Birthday room',
            category: 'birthday',
            duration: 90,
            price: 2500,
            room: 'Marvel',
            created_by: 'route-smoke',
            linked_to: null,
            status: 'confirmed',
            customer_id: 702,
            group_name: 'Controlled banquet',
            extra_data: {},
            created_at: '2099-06-01T12:00:00.000Z',
            updated_at: '2099-06-01T12:00:00.000Z'
        },
        {
            id: 'BK-GROUP-TARGET',
            business_context: 'event_genix',
            date: '2099-06-21',
            time: '13:30',
            line_id: 'animator-3',
            label: 'Controlled activity',
            program_name: 'Animator activity',
            category: 'activity',
            duration: 45,
            price: 900,
            room: 'Marvel',
            created_by: 'route-smoke',
            linked_to: null,
            status: 'confirmed',
            extra_data: {},
            created_at: '2099-06-01T12:10:00.000Z',
            updated_at: '2099-06-01T12:10:00.000Z'
        },
        {
            id: 'BK-GROUP-CHILD',
            business_context: 'event_genix',
            date: '2099-06-21',
            time: '13:30',
            line_id: 'animator-4',
            label: 'Controlled child',
            program_name: 'Second animator',
            category: 'activity',
            duration: 45,
            price: 0,
            room: 'Marvel',
            created_by: 'route-smoke',
            linked_to: 'BK-GROUP-TARGET',
            status: 'confirmed',
            extra_data: {},
            created_at: '2099-06-01T12:15:00.000Z',
            updated_at: '2099-06-01T12:15:00.000Z'
        },
        {
            id: 'BK-GROUP-OTHER-PRIMARY',
            business_context: 'event_genix',
            date: '2099-06-21',
            time: '15:00',
            line_id: 'room-ninja',
            label: 'Second controlled banquet',
            program_name: 'Second room',
            category: 'birthday',
            duration: 90,
            price: 2400,
            room: 'Ninja',
            created_by: 'route-smoke',
            linked_to: null,
            status: 'confirmed',
            customer_id: 703,
            group_name: 'Second controlled banquet',
            extra_data: {},
            created_at: '2099-06-01T12:20:00.000Z',
            updated_at: '2099-06-01T12:20:00.000Z'
        }
    ];
    const routeSmokeBookingById = id => routeSmokeBookingRows().find(row => row.id === id) || null;
    const ownerRows = () => Array.from(hrState.users.values())
        .filter(user => user.is_active !== false)
        .map(({ id, username, name, role }) => ({ id, username, name, role }));
    const taskRowsForProgress = progressId => hrState.tasks.filter(task =>
        task.source_type === 'onboarding'
        && String(task.source_id || '').startsWith(`${progressId}:`)
    );
    const defaultRouteSmokeTask = id => ({
        id: Number(id),
        title: 'Route smoke task',
        status: 'todo',
        workflow_state: 'todo',
        schedule_status: 'unscheduled',
        priority: 'high',
        deadline: '2099-05-02T12:00:00Z',
        owner_user_id: 1,
        assigned_to: 'Route Smoke',
        owner: null,
        owner_name: 'Route Smoke',
        owner_username: 'route-smoke',
        visibility: 'team',
        version: 1,
        active: true,
        business_context: 'event_genix',
        created_at: '2099-05-01T10:00:00Z',
        completed_at: null
    });
    const routeSmokeReportTask = id => ({
        ...defaultRouteSmokeTask(id),
        title: 'Report required task',
        control_meta: { reportRequired: true }
    });
    const routeSmokeTask = id => {
        if (String(id) === '99') return routeSmokeReportTask(id);
        const stored = hrState.tasks.find(task => Number(task.id) === Number(id));
        if (!stored && String(id) !== '1') return null;
        return {
            ...defaultRouteSmokeTask(id),
            ...(stored || {}),
            owner_name: stored?.owner_name || 'Route Smoke',
            owner_username: stored?.owner_username || 'route-smoke',
            owner_user_id: stored?.owner_user_id || 1,
            assigned_to: stored?.assigned_to || 'Route Smoke',
            business_context: stored?.business_context || 'event_genix',
            version: stored?.version || 1
        };
    };
    const saveRouteSmokeTask = task => {
        const index = hrState.tasks.findIndex(item => Number(item.id) === Number(task.id));
        if (index >= 0) hrState.tasks[index] = { ...hrState.tasks[index], ...task };
        else hrState.tasks.push(task);
        return hrState.tasks[index >= 0 ? index : hrState.tasks.length - 1];
    };
    const onboardingRow = progress => {
        const staff = hrState.staff.get(Number(progress.staff_id)) || {};
        const template = hrState.onboardingTemplates.get(Number(progress.template_id)) || {};
        const responsible = hrState.users.get(Number(progress.responsible_user_id)) || {};
        const tasks = taskRowsForProgress(progress.id);
        return {
            ...progress,
            staff_name: staff.name || null,
            department: staff.department || null,
            template_name: template.name || null,
            responsible_name: responsible.name || null,
            responsible_username: responsible.username || null,
            responsible_role: responsible.role || null,
            generated_task_count: tasks.length,
            active_task_count: tasks.filter(task => !activeTaskStatuses.has(task.status || 'todo')).length,
            completed_task_count: tasks.filter(task => ['done', 'completed'].includes(task.status || 'todo')).length
        };
    };
    const professionById = professionId => Array.from(hrState.hrProfessions.values())
        .find(profession => Number(profession.id) === Number(professionId)) || null;
    const checklistItemsForProfession = (professionId, includeArchived = true) => Array.from(hrState.professionChecklistItems.values())
        .filter(item => Number(item.profession_id) === Number(professionId))
        .filter(item => includeArchived || item.is_active !== false)
        .sort((left, right) => Number(right.is_active !== false) - Number(left.is_active !== false)
            || Number(left.sort_order) - Number(right.sort_order)
            || Number(left.id) - Number(right.id));
    const lastLeadWrite = new Map();
    const checklistProgressKey = (staffId, checklistItemId) => `${Number(staffId)}:${Number(checklistItemId)}`;
    const checklistProgressForProfession = professionKey => Array.from(hrState.professionChecklistProgress.values())
        .filter(row => String(row.profession_key) === String(professionKey));

    return {
        totalCount: 1,
        idleCount: 1,
        waitingCount: 0,
        generateBookingNumber: async () => `BK-2099-${String(hrState.nextBookingSeq++).padStart(4, '0')}`,
        connect: async function() {
            return {
                query: this.query.bind(this),
                release() {}
            };
        },
        query: async (sql, params = []) => {
            const text = String(sql).replace(/\s+/g, ' ').trim();
            queries.push({ text, params });

            if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT\s+\w+|RELEASE SAVEPOINT\s+\w+|ROLLBACK TO SAVEPOINT\s+\w+)$/i.test(text)) {
                return { rows: [], rowCount: 0, command: text.split(/\s+/)[0].toUpperCase() };
            }
            if (/^BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY$/i.test(text)) {
                return { rows: [], rowCount: 0, command: 'BEGIN' };
            }
            if (/^SET LOCAL search_path = pg_catalog, public$/i.test(text)) {
                return { rows: [], rowCount: 0, command: 'SET' };
            }
            if (/FROM pg_catalog\.pg_database database_record\s+CROSS JOIN pg_catalog\.pg_control_system\(\) control_record/i.test(text)) {
                return {
                    rows: [{
                        transaction_read_only: 'on',
                        database_name: 'route_smoke_database',
                        database_oid: '9876',
                        system_identifier: '7681708227381576429',
                        database_owner_oid: '10',
                        database_encoding: 'UTF8',
                        database_collate: 'C',
                        database_ctype: 'C',
                        server_version_num: '160000'
                    }],
                    rowCount: 1
                };
            }
            if (/^SET LOCAL (lock_timeout|statement_timeout|idle_in_transaction_session_timeout) = /i.test(text)) {
                return { rows: [], rowCount: 0, command: 'SET' };
            }
            if (/SELECT pg_advisory_xact_lock/i.test(text)) {
                return { rows: [], rowCount: 1 };
            }
            if (/^SELECT om\.organization_id FROM organization_memberships om /i.test(text)
                && /HAVING COUNT\(\*\) FILTER/i.test(text)) {
                // This legacy route fixture has no organization ownership records.
                return { rows: [], rowCount: 0 };
            }
            if (/^SELECT 1\b/i.test(text)) {
                return { rows: [{ ok: 1 }] };
            }
            if (/INSERT INTO profile_avatar_blobs/i.test(text)) {
                const [username, storageKey, originalName, contentType, fileSize, data, checksum] = params;
                hrState.profileAvatarBlobs.set(storageKey, {
                    id: hrState.profileAvatarBlobs.size + 1,
                    username,
                    storage_key: storageKey,
                    original_name: originalName,
                    content_type: contentType,
                    file_size: fileSize,
                    data,
                    checksum_sha256: checksum
                });
                return { rows: [], rowCount: 1 };
            }
            if (/INSERT INTO user_profiles_ext \(username, avatar_url, avatar_style\)/i.test(text)) {
                hrState.profileAvatarUrls.set(String(params[0]), params[1]);
                return { rows: [], rowCount: 1 };
            }
            if (/UPDATE users\s+SET avatar_emoji = \$1,\s+avatar_color = \$2\s+WHERE username = \$3/i.test(text)) {
                const user = Array.from(hrState.users.values()).find(row => row.username === params[2]);
                if (user) {
                    user.avatar_emoji = params[0];
                    user.avatar_color = params[1];
                }
                return { rows: [], rowCount: user ? 1 : 0 };
            }
            if (/UPDATE users\s+SET avatar_emoji = NULL,\s+avatar_color = NULL\s+WHERE username = \$1/i.test(text)) {
                const user = Array.from(hrState.users.values()).find(row => row.username === params[0]);
                if (user) {
                    user.avatar_emoji = null;
                    user.avatar_color = null;
                }
                return { rows: [], rowCount: user ? 1 : 0 };
            }
            if (/SELECT id, username, storage_key, original_name, content_type, file_size, data, checksum_sha256, created_at, updated_at\s+FROM profile_avatar_blobs/i.test(text)) {
                const row = hrState.profileAvatarBlobs.get(String(params[0]));
                return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
            }
            if (/SELECT u\.id, u\.username, u\.name, u\.role, u\.avatar_emoji, u\.avatar_color, upe\.avatar_url\s+FROM users u\s+LEFT JOIN user_profiles_ext upe ON upe\.username = u\.username\s+WHERE u\.username = \$1/i.test(text)) {
                const user = Array.from(hrState.users.values()).find(row => row.username === params[0]);
                if (!user) return { rows: [], rowCount: 0 };
                return {
                    rows: [{
                        id: user.id,
                        username: user.username,
                        name: user.name,
                        role: user.role,
                        avatar_emoji: user.avatar_emoji || null,
                        avatar_color: user.avatar_color || null,
                        avatar_url: hrState.profileAvatarUrls.get(user.username) || null
                    }],
                    rowCount: 1
                };
            }
            if (/SELECT bgb\.id, bgb\.group_id, bgb\.business_context, bgb\.booking_id/i.test(text)
                && /FROM banquet_group_bookings bgb\s+JOIN banquet_groups bg/i.test(text)
                && /bgb\.booking_id = ANY\(\$1::text\[\]\)/i.test(text)) {
                const ids = new Set(Array.isArray(params[0]) ? params[0].map(String) : []);
                const rows = hrState.banquetMemberships
                    .filter(item => ids.has(String(item.booking_id)))
                    .map(item => {
                        const group = hrState.banquetGroups.get(item.group_id);
                        return group ? {
                            ...item,
                            primary_booking_id: group.primary_booking_id,
                            group_status: group.status
                        } : null;
                    })
                    .filter(Boolean);
                return { rows, rowCount: rows.length };
            }
            if (/SELECT bgb\.\*, bg\.primary_booking_id/i.test(text) && /FROM banquet_group_bookings bgb JOIN banquet_groups bg/i.test(text)) {
                const membership = hrState.banquetMemberships.find(item => item.booking_id === params[0]);
                if (!membership) return { rows: [], rowCount: 0 };
                const group = hrState.banquetGroups.get(membership.group_id);
                return {
                    rows: group ? [{
                        ...membership,
                        primary_booking_id: group.primary_booking_id,
                        group_status: group.status
                    }] : [],
                    rowCount: group ? 1 : 0
                };
            }
            if (/SELECT bg\.\* FROM banquet_group_bookings bgb JOIN banquet_groups bg/i.test(text)) {
                if (routeSmokeAutoBanquetSummaryGroup && ['BK-SUMMARY', 'BK-ACTIVITY'].includes(String(params[0]))) {
                    return {
                        rows: [{
                            id: 'BQ-SMOKE',
                            business_context: params[1] || 'event_genix',
                            primary_booking_id: 'BK-SUMMARY',
                            customer_id: 701,
                            date: '2099-06-20',
                            room: 'Marvel',
                            group_name: 'Mia birthday',
                            status: 'active',
                            source: 'route_smoke',
                            meta: {},
                            created_by_user_id: 1,
                            created_by: 'route-smoke',
                            updated_by: null,
                            created_at: '2099-06-01T10:00:00.000Z',
                            updated_at: '2099-06-01T10:00:00.000Z'
                        }],
                        rowCount: 1
                    };
                }
                const membership = hrState.banquetMemberships.find(item => item.booking_id === params[0]);
                if (!membership) return { rows: [], rowCount: 0 };
                const group = hrState.banquetGroups.get(membership.group_id);
                return { rows: group ? [{ ...group }] : [], rowCount: group ? 1 : 0 };
            }
            if (/FROM banquet_groups bg(?: LEFT JOIN customers c ON .+)? WHERE bg\.id = \$1/i.test(text)) {
                const dynamicGroup = hrState.banquetGroups.get(params[0]);
                if (dynamicGroup) {
                    return {
                        rows: [{
                            ...dynamicGroup,
                            resolved_customer_name: Number(dynamicGroup.customer_id) === 701
                                ? 'Route Smoke Customer'
                                : null
                        }],
                        rowCount: 1
                    };
                }
                if (params[0] !== 'BQ-SMOKE') return { rows: [], rowCount: 0 };
                return {
                    rows: [{
                        id: 'BQ-SMOKE',
                        business_context: params[1] || 'event_genix',
                        primary_booking_id: 'BK-SUMMARY',
                        customer_id: 701,
                        date: '2099-06-20',
                        room: 'Marvel',
                        group_name: 'Mia birthday',
                        resolved_customer_name: 'Route Smoke Customer',
                        status: 'active',
                        source: 'route_smoke',
                        meta: {},
                        created_by_user_id: 1,
                        created_by: 'route-smoke',
                        updated_by: null,
                        created_at: '2099-06-01T10:00:00.000Z',
                        updated_at: '2099-06-01T10:00:00.000Z'
                    }],
                    rowCount: 1
                };
            }
            if (/FROM banquet_group_bookings bgb WHERE bgb\.group_id = \$1 AND bgb\.booking_id = \$2/i.test(text)) {
                const row = hrState.banquetMemberships.find(item => item.group_id === params[0] && item.booking_id === params[1]);
                return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
            }
            if (/FROM banquet_group_bookings bgb WHERE bgb\.group_id = \$1/i.test(text)) {
                if (params[0] !== 'BQ-SMOKE') {
                    const rows = hrState.banquetMemberships.filter(item => item.group_id === params[0]);
                    return { rows: rows.map(row => ({ ...row })), rowCount: rows.length };
                }
                return {
                    rows: [
                        {
                            id: 1,
                            group_id: 'BQ-SMOKE',
                            business_context: params[1] || 'event_genix',
                            booking_id: 'BK-SUMMARY',
                            role: 'primary',
                            sort_order: 10,
                            created_by_user_id: 1,
                            created_by: 'route-smoke',
                            created_at: '2099-06-01T10:00:00.000Z',
                            updated_at: '2099-06-01T10:00:00.000Z'
                        },
                        {
                            id: 2,
                            group_id: 'BQ-SMOKE',
                            business_context: params[1] || 'event_genix',
                            booking_id: 'BK-ACTIVITY',
                            role: 'activity',
                            sort_order: 20,
                            created_by_user_id: 1,
                            created_by: 'route-smoke',
                            created_at: '2099-06-01T10:00:00.000Z',
                            updated_at: '2099-06-01T10:00:00.000Z'
                        }
                    ],
                    rowCount: 2
                };
            }
            if (/INSERT INTO banquet_groups/i.test(text)) {
                const row = {
                    id: params[0],
                    business_context: params[1] || 'event_genix',
                    primary_booking_id: params[2],
                    customer_id: params[3],
                    date: params[4],
                    room: params[5],
                    guest_arrival_time: params[6],
                    group_name: params[7],
                    status: 'active',
                    source: params[8] || 'manual',
                    meta: typeof params[9] === 'string' ? JSON.parse(params[9] || '{}') : (params[9] || {}),
                    created_by_user_id: params[10],
                    created_by: params[11],
                    updated_by: params[11],
                    created_at: '2099-06-01T13:00:00.000Z',
                    updated_at: '2099-06-01T13:00:00.000Z'
                };
                hrState.banquetGroups.set(row.id, row);
                return { rows: [{ ...row }], rowCount: 1 };
            }
            if (/INSERT INTO banquet_group_bookings/i.test(text)) {
                const primaryInsert = /VALUES\s*\(\$1,\s*\$2,\s*\$3,\s*'primary'/i.test(text);
                const activityInsert = /VALUES\s*\(\$1,\s*\$2,\s*\$3,\s*'activity'/i.test(text);
                const literalRoleInsert = primaryInsert || activityInsert;
                const row = {
                    id: hrState.nextBanquetMembershipId++,
                    group_id: params[0],
                    business_context: params[1] || 'event_genix',
                    booking_id: params[2],
                    role: primaryInsert ? 'primary' : (activityInsert ? 'activity' : (params[3] || 'manual')),
                    sort_order: primaryInsert ? 10 : (activityInsert ? 100 : (params[4] ?? 100)),
                    created_by_user_id: literalRoleInsert ? params[3] : params[5],
                    created_by: literalRoleInsert ? params[4] : params[6],
                    created_at: '2099-06-01T13:01:00.000Z',
                    updated_at: '2099-06-01T13:01:00.000Z'
                };
                if (hrState.banquetMemberships.some(item => item.booking_id === row.booking_id)) {
                    const err = new Error('duplicate banquet membership');
                    err.code = '23505';
                    throw err;
                }
                hrState.banquetMemberships.push(row);
                return { rows: [{ ...row }], rowCount: 1 };
            }
            if (/DELETE FROM banquet_group_bookings/i.test(text)) {
                const row = hrState.banquetMemberships.find(item => item.group_id === params[0] && item.booking_id === params[1]);
                hrState.banquetMemberships = hrState.banquetMemberships.filter(item => item !== row);
                return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
            }
            if (/UPDATE banquet_groups\s+SET updated_at = NOW\(\), updated_by = \$3\s+WHERE id = \$1/i.test(text)) {
                const row = hrState.banquetGroups.get(params[0]);
                if (row) {
                    row.updated_at = '2099-06-01T13:03:00.000Z';
                    row.updated_by = params[2] || row.updated_by;
                }
                return { rows: [], rowCount: row || params[0] === 'BQ-SMOKE' ? 1 : 0 };
            }
            if (/UPDATE banquet_groups\s+SET guest_arrival_time = \$3,\s+updated_at = NOW\(\),\s+updated_by = \$4/i.test(text)) {
                const row = hrState.banquetGroups.get(params[0]);
                if (!row || String(row.business_context || 'event_genix') !== String(params[1])) {
                    return { rows: [], rowCount: 0 };
                }
                row.guest_arrival_time = params[2];
                row.updated_by = params[3];
                row.updated_at = '2099-06-01T14:00:00.000Z';
                return { rows: [{ ...row }], rowCount: 1 };
            }
            if (/SELECT b\.\*\s+FROM bookings b/i.test(text)
                && /b\.customer_id = \$4/i.test(text)
                && /NULLIF\(COALESCE\(b\.linked_to, ''\), ''\) IS NULL/i.test(text)
                && /FOR UPDATE/i.test(text)) {
                const context = params[0] || 'event_genix';
                const date = params[1];
                const room = String(params[2] || '').trim();
                const customerId = params[3];
                const rowsById = new Map();
                for (const row of [...routeSmokeBookingRows(), ...hrState.bookings]) {
                    if ((row.business_context || 'event_genix') !== context) continue;
                    if (row.date !== date) continue;
                    if (String(row.room || '').trim() !== room) continue;
                    if (String(row.customer_id ?? '') !== String(customerId)) continue;
                    if (String(row.status || 'confirmed').toLowerCase() === 'cancelled') continue;
                    if (String(row.linked_to || '').trim()) continue;
                    rowsById.set(row.id, { ...row, business_context: context });
                }
                const rows = Array.from(rowsById.values()).sort((a, b) => {
                    const priorityA = a.line_id === params[4] ? 0 : 1;
                    const priorityB = b.line_id === params[4] ? 0 : 1;
                    return priorityA - priorityB || String(a.time || '').localeCompare(String(b.time || '')) || String(a.id).localeCompare(String(b.id));
                });
                return { rows, rowCount: rows.length };
            }
            if (/SELECT b\.\*(?:,\s+to_char\(date_trunc\('milliseconds', b\.updated_at\), 'YYYY-MM-DD HH24:MI:SS\.MS'\) AS updated_at_version_token)?\s+FROM bookings b WHERE b\.id = \$1 AND CASE/i.test(text)) {
                const row = routeSmokeBookingById(params[0]) || hrState.bookings.find(booking => booking.id === params[0]);
                return { rows: row ? [{ ...row, business_context: params[1] || row.business_context }] : [], rowCount: row ? 1 : 0 };
            }
            if (/SELECT id, business_context, name, phone, instagram, child_name, child_birthday, source, notes,/i.test(text) && /FROM customers WHERE id = \$1/i.test(text)) {
                if (Number(params[0]) !== 701) return { rows: [], rowCount: 0 };
                return {
                    rows: [{
                        id: 701,
                        business_context: params[1] || 'event_genix',
                        name: 'Route Smoke Customer',
                        phone: '+380000000001',
                        instagram: 'route_customer',
                        child_name: 'Mia',
                        child_birthday: '2020-06-01',
                        source: 'site',
                        notes: 'Customer note'
                    }],
                    rowCount: 1
                };
            }
            if (/INSERT INTO booking_banquet_links/i.test(text)) {
                const [businessContext, bookingA, bookingB, relationType, label, createdByUserId, createdBy] = params;
                let link = hrState.banquetLinks.find(item =>
                    item.business_context === businessContext
                    && item.booking_a_id === bookingA
                    && item.booking_b_id === bookingB
                    && item.relation_type === relationType
                );
                if (!link) {
                    link = {
                        id: hrState.nextBanquetLinkId++,
                        business_context: businessContext,
                        booking_a_id: bookingA,
                        booking_b_id: bookingB,
                        relation_type: relationType,
                        label,
                        created_by_user_id: createdByUserId,
                        created_by: createdBy,
                        created_at: '2099-06-01T13:02:00.000Z'
                    };
                    hrState.banquetLinks.push(link);
                } else if (label) {
                    link.label = label;
                }
                return { rows: [{ ...link }], rowCount: 1 };
            }
            if (/DELETE FROM booking_banquet_links/i.test(text)) {
                const [businessContext, bookingA, bookingB, relationType] = params;
                const row = hrState.banquetLinks.find(link =>
                    link.business_context === businessContext
                    && link.relation_type === relationType
                    && (
                        (link.booking_a_id === bookingA && link.booking_b_id === bookingB)
                        || (link.booking_a_id === bookingB && link.booking_b_id === bookingA)
                    )
                );
                hrState.banquetLinks = hrState.banquetLinks.filter(link => link !== row);
                return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
            }
            if (/FROM booking_banquet_links WHERE business_context = \$1 AND relation_type = \$2/i.test(text)) {
                if (params.length > 2 && params[2] !== 'BK-SUMMARY') return { rows: [], rowCount: 0 };
                const rows = hrState.banquetLinks.filter(link =>
                    link.business_context === params[0]
                    && link.relation_type === params[1]
                    && (params.length <= 2 || link.booking_a_id === params[2] || link.booking_b_id === params[2])
                );
                return {
                    rows: rows.map(link => ({ ...link })),
                    rowCount: rows.length
                };
            }
            if (/FROM booking_banquet_links\s+WHERE business_context = \$1\s+AND relation_type = ANY\(\$2::text\[\]\)\s+AND booking_a_id = ANY\(\$3::text\[\]\)\s+AND booking_b_id = ANY\(\$3::text\[\]\)/i.test(text)) {
                const relationTypes = new Set(Array.isArray(params[1]) ? params[1].map(String) : []);
                const ids = new Set(Array.isArray(params[2]) ? params[2].map(String) : []);
                const rows = hrState.banquetLinks.filter(link =>
                    link.business_context === params[0]
                    && relationTypes.has(String(link.relation_type))
                    && ids.has(String(link.booking_a_id))
                    && ids.has(String(link.booking_b_id))
                );
                return { rows: rows.map(link => ({ ...link })), rowCount: rows.length };
            }
            if (/SELECT b\.\* FROM bookings b WHERE b\.id = ANY\(\$1::text\[\]\)/i.test(text)) {
                const ids = Array.isArray(params[0]) ? params[0].map(String) : [];
                const activeOnly = /LOWER\(COALESCE\(NULLIF\(BTRIM\(b\.status\), ''\), 'confirmed'\)\) != 'cancelled'/i.test(text);
                const allowedCancelledIds = new Set(Array.isArray(params[2]) ? params[2].map(String) : []);
                const rows = routeSmokeBookingRows()
                    .filter(row => ids.includes(row.id))
                    .filter(row => (
                        !activeOnly
                        || String(row.status || '').toLowerCase() !== 'cancelled'
                        || allowedCancelledIds.has(String(row.id))
                    ))
                    .map(row => ({ ...row, business_context: params[1] || row.business_context }));
                return { rows, rowCount: rows.length };
            }
            if (/NULLIF\(COALESCE\(b\.linked_to, ''\), ''\) = ANY\(\$1::text\[\]\)/i.test(text)) {
                const rootIds = new Set(Array.isArray(params[0]) ? params[0].map(String) : []);
                const rows = routeSmokeBookingRows()
                    .filter(row => row.linked_to && rootIds.has(String(row.linked_to)))
                    .map(row => ({ ...row, business_context: params[1] || row.business_context }));
                return { rows, rowCount: rows.length };
            }
            if (/SELECT \* FROM bookings WHERE COALESCE\(business_context, 'event_genix'\) = \$1 AND COALESCE\(extra_data->>'externalId'/i.test(text)) {
                const row = hrState.bookings.find(booking =>
                    booking.business_context === params[0]
                    && booking.extra_data?.externalId === params[1]
                    && booking.status !== 'cancelled'
                );
                return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
            }
            if (/^SELECT \* FROM bookings WHERE id = \$1 AND COALESCE\(business_context, 'event_genix'\) = \$2 FOR SHARE$/i.test(text)) {
                const row = hrState.bookings.find(booking => String(booking.id) === String(params[0])
                    && (booking.business_context || 'event_genix') === params[1]);
                return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
            }
            if (/^SELECT \* FROM customers WHERE id = \$1 AND COALESCE\(business_context, 'event_genix'\) = \$2 FOR (SHARE|UPDATE)$/i.test(text)) {
                const row = hrState.customers.find(customer => Number(customer.id) === Number(params[0])
                    && (customer.business_context || 'event_genix') === params[1]);
                return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
            }
            if (/FROM products p/i.test(text) && /WHERE p\.id = \$1/i.test(text)) {
                const row = hrState.leadReferenceProducts.find(product => product.id === params[0] && product.business_context === params[2]);
                return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
            }
            if (/^SELECT \* FROM products WHERE id = \$1 AND COALESCE\(business_context, 'event_genix'\) = \$2 FOR SHARE$/i.test(text)) {
                const row = hrState.leadReferenceProducts.find(product => product.id === params[0] && product.business_context === params[1]);
                return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
            }
            if (/^SELECT id, business_context FROM products WHERE id = \$1 FOR SHARE$/i.test(text)) {
                const row = hrState.leadReferenceProducts.find(product => product.id === params[0]);
                return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
            }
            if (/^SELECT access_mode FROM businesses WHERE context_key = \$1 FOR SHARE$/i.test(text)
                && params[0] === 'maysternya_doli') {
                // This legacy route fixture predates the Maysternya registry cutover.
                return { rows: [], rowCount: 0 };
            }
            if (/SELECT value FROM settings WHERE key = \$1/i.test(text)) {
                return { rows: [{ value: JSON.stringify({ mode: 'simple', resourceModel: 'specialist' }) }], rowCount: 1 };
            }
            if (/SELECT resource_id, name, short_name, metadata\s+FROM timeline_resources/i.test(text)) {
                return { rows: [], rowCount: 0 };
            }
            if (/SELECT \* FROM timeline_resources WHERE business_context = \$1 AND type = \$2/i.test(text)) {
                if (params[0] === 'event_genix' && params[1] === 'room') {
                    return {
                        rows: [{
                            id: 2001,
                            business_context: 'event_genix',
                            resource_id: 'room-marvel',
                            type: 'room',
                            name: 'Marvel',
                            short_name: 'Marvel',
                            color: '#6366F1',
                            capacity: null,
                            equipment: [],
                            is_active: true,
                            sort_order: 10,
                            metadata: { aliases: [] },
                            created_at: '2099-01-01T00:00:00.000Z',
                            updated_at: '2099-01-01T00:00:00.000Z'
                        }],
                        rowCount: 1
                    };
                }
                return { rows: [], rowCount: 0 };
            }
            if (/SELECT \* FROM timeline_resources WHERE business_context = \$1 AND resource_id = \$2/i.test(text)) {
                const resourceId = String(params[1] || '');
                if (params[0] === 'maysternya_doli' && resourceId === 'md-consult-room') {
                    return {
                        rows: [{
                            id: 1001,
                            business_context: 'maysternya_doli',
                            resource_id: 'md-consult-room',
                            type: 'specialist',
                            name: 'Олександр',
                            short_name: 'Олександр',
                            color: '#0EA586',
                            capacity: 1,
                            equipment: ['online'],
                            is_active: true,
                            sort_order: 10,
                            metadata: { source: 'maysternya_default', online: true },
                            created_at: '2099-01-01T00:00:00.000Z',
                            updated_at: '2099-01-01T00:00:00.000Z'
                        }],
                        rowCount: 1
                    };
                }
                return { rows: [], rowCount: 0 };
            }
            if (/SELECT \* FROM timeline_resources WHERE business_context = \$1 AND \(LOWER\(BTRIM\(name\)\)/i.test(text)) {
                if (params[0] === 'maysternya_doli' && ['олександр', 'онлайн консультація'].includes(String(params[1] || '').toLowerCase())) {
                    return {
                        rows: [{
                            id: 1001,
                            business_context: 'maysternya_doli',
                            resource_id: 'md-consult-room',
                            type: 'specialist',
                            name: 'Олександр',
                            short_name: 'Олександр',
                            color: '#0EA586',
                            capacity: 1,
                            equipment: ['online'],
                            is_active: true,
                            sort_order: 10,
                            metadata: { source: 'maysternya_default', online: true },
                            created_at: '2099-01-01T00:00:00.000Z',
                            updated_at: '2099-01-01T00:00:00.000Z'
                        }],
                        rowCount: 1
                    };
                }
                return { rows: [], rowCount: 0 };
            }
            if (/SELECT id, time, duration, label, program_code FROM bookings WHERE date = \$1 AND line_id = \$2/i.test(text)) {
                const rows = hrState.bookings.filter(booking =>
                    booking.date === params[0]
                    && booking.line_id === params[1]
                    && booking.business_context === params[2]
                    && booking.status !== 'cancelled'
                );
                return { rows: rows.map(row => ({ ...row })), rowCount: rows.length };
            }
            if (/SELECT id, date, time, original_time, duration, title, type, line_id, second_line_id FROM afisha/i.test(text)) {
                return { rows: [], rowCount: 0 };
            }
            if (/SELECT id, category, time, duration FROM bookings WHERE date = \$1 AND program_id = \$2/i.test(text)) {
                const rows = hrState.bookings.filter(booking =>
                    booking.date === params[0]
                    && booking.program_id === params[1]
                    && booking.business_context === params[2]
                    && booking.status !== 'cancelled'
                );
                return { rows: rows.map(row => ({ ...row })), rowCount: rows.length };
            }
            if (/SELECT b\.id, b\.time, b\.duration, b\.label, b\.program_code, b\.program_name, b\.category, b\.extra_data, b\.line_id, b\.room_resource_id,\s+bgb\.group_id AS banquet_group_id, bgb\.role AS banquet_group_role\s+FROM bookings b\s+LEFT JOIN banquet_group_bookings bgb/i.test(text)) {
                const roomValues = new Set((Array.isArray(params[1]) ? params[1] : [params[1]]).map(String));
                const resourceIds = new Set((Array.isArray(params[3]) ? params[3] : []).filter(Boolean).map(String));
                const excluded = new Set((Array.isArray(params[4]) ? params[4] : []).map(String));
                const rows = hrState.bookings
                    .filter(booking =>
                        booking.date === params[0]
                        && (String(booking.room_resource_id || '').trim()
                            ? resourceIds.has(String(booking.room_resource_id))
                            : (
                                roomValues.has(String(booking.room || ''))
                                || resourceIds.has(String(booking.line_id || ''))
                            ))
                        && booking.business_context === params[2]
                        && booking.status !== 'cancelled'
                        && !excluded.has(String(booking.id))
                    )
                    .map(booking => {
                        const membership = hrState.banquetMemberships.find(item =>
                            item.booking_id === booking.id
                            && item.business_context === params[2]
                        );
                        return {
                            id: booking.id,
                            time: booking.time,
                            duration: booking.duration,
                            label: booking.label,
                            program_code: booking.program_code,
                            program_name: booking.program_name,
                            category: booking.category,
                            extra_data: booking.extra_data,
                            line_id: booking.line_id,
                            room_resource_id: booking.room_resource_id || null,
                            banquet_group_id: membership?.group_id || null,
                            banquet_group_role: membership?.role || null
                        };
                    });
                return { rows, rowCount: rows.length };
            }
            if (/SELECT group_id(?:, role)?\s+FROM banquet_group_bookings\s+WHERE booking_id = \$1/i.test(text)) {
                const rows = hrState.banquetMemberships
                    .filter(item => item.booking_id === params[0] && item.business_context === params[1])
                    .map(item => ({ group_id: item.group_id, role: item.role }));
                return { rows, rowCount: rows.length };
            }
            if (/SELECT id, time, duration, label, program_code\s+FROM bookings\s+WHERE date = \$1\s+AND \(\s+room_resource_id = ANY\(\$4::text\[\]\)/i.test(text)
                || /SELECT id, time, duration, label, program_code FROM bookings WHERE date = \$1 AND room = \$2/i.test(text)) {
                const roomValues = new Set((Array.isArray(params[1]) ? params[1] : [params[1]]).map(String));
                const resourceIds = new Set((Array.isArray(params[3]) ? params[3] : []).filter(Boolean).map(String));
                const rows = hrState.bookings.filter(booking =>
                    booking.date === params[0]
                    && (String(booking.room_resource_id || '').trim()
                        ? resourceIds.has(String(booking.room_resource_id))
                        : (
                            roomValues.has(String(booking.room || ''))
                            || resourceIds.has(String(booking.line_id || ''))
                        ))
                    && booking.business_context === params[2]
                    && booking.status !== 'cancelled'
                );
                return { rows: rows.map(row => ({ ...row })), rowCount: rows.length };
            }
            if (/SELECT id FROM customers WHERE phone = \$1 AND COALESCE\(business_context, 'event_genix'\) = \$2 AND archived_at IS NULL LIMIT 1/i.test(text)) {
                const row = hrState.customers.find(customer =>
                    customer.phone === params[0] && customer.business_context === params[1]
                );
                return { rows: row ? [{ id: row.id }] : [], rowCount: row ? 1 : 0 };
            }
            if (/INSERT INTO customers \(business_context, name, phone, instagram, child_name, child_birthday, source\)/i.test(text)) {
                const row = {
                    id: hrState.nextCustomerId++,
                    business_context: params[0],
                    name: params[1],
                    phone: params[2] || null,
                    instagram: params[3] || null,
                    child_name: params[4] || null,
                    child_birthday: params[5] || null,
                    source: params[6] || null
                };
                hrState.customers.push(row);
                return { rows: [{ id: row.id }], rowCount: 1 };
            }
            if (/INSERT INTO bookings\s+\(id, business_context, date, time, line_id/i.test(text)) {
                const linkedChildInsert = /\$11,\s*0,\s*\$12/i.test(text) && params.length === 29;
                const banquetRootInsert = params.length === 32 && /room_resource_id/i.test(text);
                const row = linkedChildInsert ? {
                    id: params[0],
                    business_context: params[1],
                    date: params[2],
                    time: params[3],
                    line_id: params[4],
                    program_id: params[5],
                    program_code: params[6],
                    label: params[7],
                    program_name: params[8],
                    category: params[9],
                    duration: params[10],
                    price: 0,
                    hosts: params[11],
                    second_animator: params[12],
                    pinata_filler: params[13],
                    pinata_mode: params[14],
                    pinata_number: params[15],
                    pinata_filler_number: params[16],
                    client_pinata_service_price: params[17],
                    client_pinata_service_note: params[18],
                    costume: params[19],
                    room: params[20],
                    room_resource_id: params[28],
                    notes: params[21],
                    created_by: params[22],
                    linked_to: params[23],
                    status: params[24],
                    kids_count: params[25],
                    group_name: params[26],
                    extra_data: JSON.parse(params[27] || '{}'),
                    created_at: '2099-01-01T00:00:00.000Z',
                    updated_at: '2099-01-01T00:00:00.000Z'
                } : {
                    id: params[0],
                    business_context: params[1],
                    date: params[2],
                    time: params[3],
                    line_id: params[4],
                    program_id: params[5],
                    program_code: params[6],
                    label: params[7],
                    program_name: params[8],
                    category: params[9],
                    duration: params[10],
                    price: params[11],
                    hosts: params[12],
                    second_animator: params[13],
                    pinata_filler: params[14],
                    pinata_mode: params[15],
                    pinata_number: params[16],
                    pinata_filler_number: params[17],
                    client_pinata_service_price: params[18],
                    client_pinata_service_note: params[19],
                    costume: params[20],
                    room: params[21],
                    room_resource_id: banquetRootInsert ? params[31] : null,
                    notes: params[22],
                    created_by: params[23],
                    linked_to: params[24],
                    status: params[25],
                    kids_count: params[26],
                    group_name: params[27],
                    extra_data: JSON.parse(params[banquetRootInsert ? 27 : 28] || '{}'),
                    skip_notification: params[banquetRootInsert ? 28 : 29],
                    customer_id: params[banquetRootInsert ? 29 : 30],
                    payment_method: params[banquetRootInsert ? 30 : 31],
                    created_at: '2099-01-01T00:00:00.000Z',
                    updated_at: '2099-01-01T00:00:00.000Z'
                };
                hrState.bookings.push(row);
                return { rows: [{ ...row }], rowCount: 1 };
            }
            if (/UPDATE customers SET\s+first_visit = LEAST/i.test(text)) {
                return { rows: [], rowCount: 1 };
            }
            if (/SELECT id FROM leads WHERE COALESCE\(business_context, \$1\) = \$1/i.test(text)) {
                return { rows: [], rowCount: 0 };
            }
            if (/^SELECT id FROM leads WHERE COALESCE\(business_context, 'event_genix'\) = \$1/i.test(text)
                && /booking_id = \$2/i.test(text) && /LIMIT 1 FOR UPDATE$/i.test(text)) {
                const row = Array.from(hrState.bookingLeads.values()).find(lead => lead.business_context === params[0]
                    && (lead.booking_id === params[1] || (params[4] && lead.external_id === params[4] && lead.source_channel === params[5])));
                return { rows: row ? [{ id: row.id }] : [], rowCount: row ? 1 : 0 };
            }
            if (/UPDATE customers SET lead_id = COALESCE\(lead_id, \$1\)/i.test(text)) {
                const row = hrState.customers.find(customer => Number(customer.id) === Number(params[1])
                    && (customer.business_context || 'event_genix') === params[2]);
                if (!row) return { rows: [], rowCount: 0 };
                row.lead_id ??= params[0];
                if (!row.source) row.source = params[3];
                return { rows: [], rowCount: 1 };
            }
            if (/INSERT INTO history \(business_context, action, username, data\)/i.test(text)) {
                hrState.historyRows.push({
                    business_context: params[0],
                    action: params[1],
                    username: params[2],
                    data: JSON.parse(params[3] || '{}')
                });
                return { rows: [], rowCount: 1 };
            }
            if (/INSERT INTO outbox_events \(aggregate_type, aggregate_id, event_type, payload, idempotency_key\)/i.test(text)) {
                hrState.outboxEvents.push({
                    aggregate_type: params[0],
                    aggregate_id: params[1],
                    event_type: params[2],
                    payload: JSON.parse(params[3] || '{}'),
                    idempotency_key: params[4]
                });
                return { rows: [], rowCount: 1 };
            }
            if (/SELECT version FROM schema_migrations WHERE version = ANY\(\$1::text\[\]\)/i.test(text)) {
                return {
                    rows: (params[0] || [])
                        .filter(version => !missingSchemaMigrations.has(String(version)))
                        .map(version => ({ version }))
                };
            }
            if (/FROM information_schema\.columns/i.test(text)) {
                const values = Array.isArray(params) ? params : [];
                const rows = [];
                for (let i = 0; i < values.length; i += 2) {
                    const key = `${values[i]}.${values[i + 1]}`;
                    if (!missingSchemaColumns.has(key)) {
                        rows.push({ table_name: values[i], column_name: values[i + 1] });
                    }
                }
                return { rows };
            }
            if (/SELECT COUNT\(\*\)::int as c FROM users/i.test(text)) {
                return { rows: [{ c: 2 }] };
            }
            if (/SELECT is_active, session_revoked_at,/i.test(text)) {
                return { rows: [{ is_active: true, session_revoked_at: null }] };
            }
            if (/SELECT id, username, name FROM users WHERE id = \$1 AND COALESCE\(is_active, true\) = true LIMIT 1/i.test(text)) {
                const user = hrState.users.get(Number(params[0]));
                return { rows: user ? [{ id: user.id, username: user.username, name: user.name }] : [] };
            }
            if (/SELECT id, username, name FROM users WHERE COALESCE\(is_active, true\) = true AND \(LOWER\(username\) = LOWER\(\$1\) OR LOWER\(COALESCE\(name, ''\)\) = LOWER\(\$1\)\)/i.test(text)) {
                const needle = String(params[0] || '').toLowerCase();
                const user = Array.from(hrState.users.values()).find(row =>
                    String(row.username || '').toLowerCase() === needle
                    || String(row.name || '').toLowerCase() === needle
                );
                return { rows: user ? [{ id: user.id, username: user.username, name: user.name }] : [] };
            }
            if (/^SELECT id, name, is_active, hr_pool_status, blacklist_reason, notes\b/i.test(text)
                && /FROM staff WHERE id = \$1(?: FOR UPDATE)?$/i.test(text)) {
                const staff = hrState.staff.get(Number(params[0]));
                return { rows: staff ? [staff] : [] };
            }
            if (/SELECT \*(?:, xmin::text AS profile_revision)? FROM staff WHERE id = \$1 FOR UPDATE/i.test(text)) {
                const staff = hrState.staff.get(Number(params[0]));
                return { rows: staff ? [staff] : [], rowCount: staff ? 1 : 0 };
            }
            if (/SELECT id, name, department, position, role_type, is_active FROM staff WHERE id = \$1/i.test(text)) {
                const staff = hrState.staff.get(Number(params[0]));
                return { rows: staff ? [{
                    id: staff.id,
                    name: staff.name,
                    department: staff.department || 'HR',
                    position: staff.position || 'Animator',
                    role_type: staff.role_type || 'animator',
                    is_active: staff.is_active
                }] : [] };
            }
            if (/SELECT id, name, role_type, COALESCE\(secondary_professions, '\[\]'::jsonb\) AS secondary_professions, is_active FROM staff WHERE id = \$1/i.test(text)) {
                const staff = hrState.staff.get(Number(params[0]));
                return { rows: staff ? [{
                    id: staff.id,
                    name: staff.name,
                    role_type: staff.role_type || null,
                    secondary_professions: staff.secondary_professions || [],
                    is_active: staff.is_active
                }] : [] };
            }
            if (/SELECT id, name, role_type, COALESCE\(secondary_professions, '\[\]'::jsonb\) AS secondary_professions, COALESCE\(is_active, true\) AS is_active, hourly_rate, COALESCE\(rate_unit, 'hour'\) AS rate_unit FROM staff WHERE id = \$1/i.test(text)) {
                const staff = hrState.staff.get(Number(params[0]));
                return { rows: staff ? [{
                    id: staff.id,
                    name: staff.name,
                    role_type: staff.role_type || null,
                    secondary_professions: staff.secondary_professions || [],
                    is_active: staff.is_active,
                    hourly_rate: staff.hourly_rate ?? 140,
                    rate_unit: staff.rate_unit || 'hour'
                }] : [], rowCount: staff ? 1 : 0 };
            }
            if (/SELECT id, key, title, department, is_active FROM hr_professions WHERE \(\$1::integer\[\] IS NULL OR id = ANY\(\$1::integer\[\]\)\)/i.test(text)) {
                const professionIds = Array.isArray(params[0]) ? new Set(params[0].map(Number)) : null;
                const professionKeys = Array.isArray(params[1]) ? new Set(params[1].map(String)) : null;
                const includeInactive = params[2] === true;
                const rows = Array.from(hrState.hrProfessions.values())
                    .filter(profession => !professionIds || professionIds.has(Number(profession.id)))
                    .filter(profession => !professionKeys || professionKeys.has(String(profession.key)))
                    .filter(profession => includeInactive || profession.is_active !== false)
                    .map(profession => ({
                        id: profession.id,
                        key: profession.key,
                        title: profession.title,
                        department: profession.department || 'Operations',
                        is_active: profession.is_active
                    }));
                return { rows, rowCount: rows.length };
            }
            if (/SELECT id, key, title, department, is_active FROM hr_professions WHERE (?:id|key) = \$1(?: FOR UPDATE)?$/i.test(text)) {
                const byId = /WHERE id = \$1/i.test(text);
                const profession = byId
                    ? professionById(params[0])
                    : hrState.hrProfessions.get(String(params[0]));
                return {
                    rows: profession ? [{
                        id: profession.id,
                        key: profession.key,
                        title: profession.title,
                        department: profession.department || 'Operations',
                        is_active: profession.is_active
                    }] : [],
                    rowCount: profession ? 1 : 0
                };
            }
            if (/FROM hr_profession_checklist_items WHERE profession_id = ANY\(\$1::integer\[\]\)/i.test(text)) {
                const professionIds = new Set((params[0] || []).map(Number));
                const includeArchived = params[1] === true;
                const rows = Array.from(hrState.professionChecklistItems.values())
                    .filter(item => professionIds.has(Number(item.profession_id)))
                    .filter(item => includeArchived || item.is_active !== false)
                    .sort((left, right) => Number(left.profession_id) - Number(right.profession_id)
                        || Number(right.is_active !== false) - Number(left.is_active !== false)
                        || Number(left.sort_order) - Number(right.sort_order)
                        || Number(left.id) - Number(right.id))
                    .map(item => ({ ...item }));
                return { rows, rowCount: rows.length };
            }
            if (/FROM hr_profession_checklist_items ORDER BY profession_id, is_active DESC, sort_order, id$/i.test(text)) {
                const rows = Array.from(hrState.professionChecklistItems.values())
                    .sort((left, right) => Number(left.profession_id) - Number(right.profession_id)
                        || Number(right.is_active !== false) - Number(left.is_active !== false)
                        || Number(left.sort_order) - Number(right.sort_order)
                        || Number(left.id) - Number(right.id))
                    .map(item => ({ ...item }));
                return { rows, rowCount: rows.length };
            }
            if (/FROM hr_profession_checklist_items WHERE profession_id = \$1 AND item_key = \$2(?: FOR UPDATE)?$/i.test(text)) {
                const item = Array.from(hrState.professionChecklistItems.values()).find(row =>
                    Number(row.profession_id) === Number(params[0]) && row.item_key === String(params[1])
                );
                return { rows: item ? [{ ...item }] : [], rowCount: item ? 1 : 0 };
            }
            if (/SELECT id, name, is_active FROM staff WHERE id = \$1(?: FOR UPDATE)?$/i.test(text)) {
                const staff = hrState.staff.get(Number(params[0]));
                return { rows: staff ? [{ id: staff.id, name: staff.name, is_active: staff.is_active }] : [], rowCount: staff ? 1 : 0 };
            }
            if (/FROM payroll_period_locks\s+WHERE period_month = \$1/i.test(text)) {
                const lock = hrState.payrollPeriodLocks.get(String(params[0]));
                return { rows: lock ? [{ ...lock }] : [], rowCount: lock ? 1 : 0 };
            }
            const salaryAdjustmentRowsForQuery = () => {
                let rows = Array.from(hrState.salaryAdjustments.values());
                const explicitStaffFilter = text.match(/WHERE\s+sa\.staff_id = \$(\d+)/i);
                if (explicitStaffFilter) {
                    const index = Number(explicitStaffFilter[1]) - 1;
                    rows = rows.filter(row => Number(row.staff_id) === Number(params[index]));
                }
                if (/sa\.month = \$\d+/i.test(text)) {
                    const index = Number(text.match(/sa\.month = \$(\d+)/i)[1]) - 1;
                    rows = rows.filter(row => String(row.month) === String(params[index]));
                }
                if (/sa\.type = \$\d+/i.test(text)) {
                    const index = Number(text.match(/sa\.type = \$(\d+)/i)[1]) - 1;
                    rows = rows.filter(row => String(row.type) === String(params[index]));
                }
                if (/sa\.type IN \('zrs', 'advance'\)/i.test(text)) {
                    rows = rows.filter(row => ['zrs', 'advance'].includes(String(row.type)));
                }
                if (/s\.name ILIKE \$\d+/i.test(text) || /COALESCE\(sa\.reason, ''\) ILIKE \$\d+/i.test(text)) {
                    const likeMatch = text.match(/s\.name ILIKE \$(\d+)/i) || text.match(/COALESCE\(sa\.reason, ''\) ILIKE \$(\d+)/i);
                    const index = Number(likeMatch[1]) - 1;
                    const needle = String(params[index] || '')
                        .replace(/^%|%$/g, '')
                        .replace(/\\([\\%_])/g, '$1')
                        .toLowerCase();
                    const exactMatch = text.match(/sa\.id = \$(\d+)\s+OR\s+sa\.staff_id = \$\d+/i);
                    const exactValue = exactMatch ? Number(params[Number(exactMatch[1]) - 1]) : null;
                    rows = rows.filter(row => {
                        const staff = hrState.staff.get(Number(row.staff_id)) || {};
                        const name = String(staff.name || row.staff_name || '').toLowerCase();
                        const reason = String(row.reason || '').toLowerCase();
                        return (needle && (name.includes(needle) || reason.includes(needle)))
                            || (Number.isFinite(exactValue) && (Number(row.id) === exactValue || Number(row.staff_id) === exactValue));
                    });
                }
                const lastWhereIndex = text.toUpperCase().lastIndexOf('WHERE');
                const whereText = lastWhereIndex >= 0 ? text.slice(lastWhereIndex) : '';
                if (/COALESCE\(sa\.status, 'applied'\) = 'applied'/i.test(whereText)) {
                    rows = rows.filter(row => String(row.status || 'applied') === 'applied');
                }
                if (/COALESCE\(sa\.status, 'applied'\) = 'voided'/i.test(whereText)) {
                    rows = rows.filter(row => String(row.status || 'applied') === 'voided');
                }
                return rows;
            };
            if (/SELECT COUNT\(\*\)::int AS total\s+FROM salary_adjustments sa/i.test(text)) {
                const rows = salaryAdjustmentRowsForQuery();
                return { rows: [{ total: rows.length }], rowCount: 1 };
            }
            if (/SELECT DISTINCT sa\.month\s+FROM salary_adjustments sa/i.test(text)) {
                const rows = /sa\.type (?:= 'advance'|IN \('zrs', 'advance'\))/i.test(text)
                    ? Array.from(hrState.salaryAdjustments.values()).filter(row => ['advance', 'zrs'].includes(row.type))
                    : salaryAdjustmentRowsForQuery();
                const months = Array.from(new Set(rows.map(row => row.month).filter(Boolean))).sort().reverse();
                return { rows: months.map(month => ({ month })), rowCount: months.length };
            }
            if (/AS active_amount/i.test(text) && /AS voided_amount/i.test(text) && /AS pending_count/i.test(text)) {
                const rows = salaryAdjustmentRowsForQuery();
                const totalFor = status => rows
                    .filter(row => String(row.status || 'applied') === status)
                    .reduce((sum, row) => sum + Number(row.amount || 0), 0);
                const countFor = status => rows.filter(row => String(row.status || 'applied') === status).length;
                return { rows: [{
                    active_amount: totalFor('applied'),
                    active_count: countFor('applied'),
                    voided_amount: totalFor('voided'),
                    voided_count: countFor('voided'),
                    pending_count: countFor('pending_review')
                }], rowCount: 1 };
            }
            if (/SELECT sa\.staff_id,[\s\S]+SUM\(sa\.amount\)::numeric AS zrs_amount/i.test(text)) {
                const rows = salaryAdjustmentRowsForQuery();
                const byStaff = new Map();
                rows.forEach(row => {
                    const key = Number(row.staff_id);
                    const current = byStaff.get(key) || { staff_id: key, staff_name: hrState.staff.get(key)?.name || row.staff_name || null, zrs_amount: 0, active_entry_count: 0 };
                    current.zrs_amount += Number(row.amount || 0);
                    current.active_entry_count += 1;
                    byStaff.set(key, current);
                });
                const resultRows = Array.from(byStaff.values()).sort((left, right) => String(left.staff_name || '').localeCompare(String(right.staff_name || '')));
                return { rows: resultRows, rowCount: resultRows.length };
            }
            if (/SELECT sa\.\*[\s\S]+s\.name AS staff_name/i.test(text) && /FROM salary_adjustments sa/i.test(text)) {
                let rows = salaryAdjustmentRowsForQuery();
                const limitIndex = text.match(/LIMIT \$(\d+)/i) ? Number(text.match(/LIMIT \$(\d+)/i)[1]) - 1 : -1;
                const offsetIndex = text.match(/OFFSET \$(\d+)/i) ? Number(text.match(/OFFSET \$(\d+)/i)[1]) - 1 : -1;
                const limit = limitIndex >= 0 ? Number(params[limitIndex]) : rows.length;
                const offset = offsetIndex >= 0 ? Number(params[offsetIndex]) : 0;
                rows = rows
                    .map(row => ({
                        ...row,
                        staff_name: hrState.staff.get(Number(row.staff_id))?.name || null,
                        staff_role: hrState.staff.get(Number(row.staff_id))?.role_type || null,
                        staff_department: hrState.staff.get(Number(row.staff_id))?.department || null,
                        adjustment_id: row.id,
                        created_by_role: row.created_by_role || null,
                        voided_by: row.voided_by || row.approved_by || null,
                        voided_by_role: row.voided_by_role || null,
                        voided_at: row.voided_at || row.approved_at || null,
                        void_reason: row.void_reason || null,
                        affects_payroll: ['advance', 'zrs'].includes(row.type) && String(row.status || 'applied') === 'applied'
                    }))
                    .sort((left, right) => String(right.created_at || '').localeCompare(String(left.created_at || '')) || Number(right.id) - Number(left.id))
                    .slice(offset, offset + limit);
                return { rows, rowCount: rows.length };
            }
            if (/INSERT INTO salary_adjustments \(staff_id, month, type, amount, reason, created_by,/i.test(text)) {
                const id = hrState.nextSalaryAdjustmentId++;
                const literalZrs = /VALUES \(\$1,\$2,'zrs',\$3,\$4,\$5/i.test(text);
                const row = literalZrs ? {
                    id,
                    staff_id: Number(params[0]),
                    month: params[1],
                    type: 'zrs',
                    amount: Number(params[2]),
                    reason: params[3] || null,
                    created_by: params[4] || null,
                    template_id: null,
                    rule_code: null,
                    discipline_category: null,
                    severity: null,
                    repeat_index: 0,
                    decision_mode: 'custom',
                    status: 'applied',
                    violation_date: null,
                    evidence_note: null,
                    evidence_url: null,
                    created_at: '2026-05-14T10:00:00Z'
                } : {
                    id,
                    staff_id: Number(params[0]),
                    month: params[1],
                    type: params[2],
                    amount: Number(params[3]),
                    reason: params[4] || null,
                    created_by: params[5] || null,
                    template_id: params[6] || null,
                    rule_code: params[7] || null,
                    discipline_category: params[8] || null,
                    severity: params[9] || null,
                    repeat_index: params[10] || 0,
                    decision_mode: params[11] || 'custom',
                    status: params[12] || 'applied',
                    violation_date: params[13] || null,
                    evidence_note: params[14] || null,
                    evidence_url: params[15] || null,
                    created_at: '2026-05-14T10:00:00Z'
                };
                hrState.salaryAdjustments.set(id, row);
                return { rows: [{ ...row }], rowCount: 1 };
            }
            if (/SELECT id, month FROM salary_adjustments WHERE id = \$1/i.test(text)) {
                const row = hrState.salaryAdjustments.get(Number(params[0]));
                return { rows: row ? [{ id: row.id, month: row.month }] : [], rowCount: row ? 1 : 0 };
            }
            if (/SELECT \* FROM salary_adjustments WHERE id = \$1 FOR UPDATE/i.test(text)) {
                const row = hrState.salaryAdjustments.get(Number(params[0]));
                return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
            }
            if (/UPDATE salary_adjustments SET status = 'voided'/i.test(text)) {
                const row = hrState.salaryAdjustments.get(Number(params[1]));
                if (!row) return { rows: [], rowCount: 0 };
                row.status = 'voided';
                row.approved_by = params[0] || null;
                row.approved_at = '2026-05-14T10:05:00Z';
                return { rows: [{ ...row }], rowCount: 1 };
            }
            if (/INSERT INTO discipline_actions_log/i.test(text)) {
                if (params.some(param => String(param || '').includes('ROUTE_SMOKE_AUDIT_FAIL'))) throw new Error('route smoke ZRS discipline audit failure');
                return { rows: [], rowCount: 1 };
            }
            if (/SELECT id, staff_id, profession_key, is_primary, status, admission_status, internship_status FROM staff_role_assignments WHERE staff_id = \$1 AND profession_key = \$2(?: FOR SHARE)?$/i.test(text)) {
                const assignment = hrState.staffRoleAssignments.get(`${Number(params[0])}:${String(params[1])}`);
                return { rows: assignment ? [{ id: assignment.id || 1, ...assignment }] : [], rowCount: assignment ? 1 : 0 };
            }
            if (/SELECT id AS progress_id, staff_id, profession_key, checklist_item_id AS progress_checklist_item_id,[\s\S]+FROM hr_staff_profession_checklist_progress WHERE staff_id = \$1 AND checklist_item_id = \$2 FOR UPDATE/i.test(text)) {
                const row = hrState.professionChecklistProgress.get(checklistProgressKey(params[0], params[1]));
                return {
                    rows: row ? [{
                        progress_id: row.id,
                        staff_id: row.staff_id,
                        profession_key: row.profession_key,
                        progress_checklist_item_id: row.checklist_item_id,
                        progress_checklist_key: row.checklist_key,
                        legacy_checklist_key: row.legacy_checklist_key || null,
                        progress_title: row.title,
                        completed_at: row.completed_at,
                        completed_by: row.completed_by,
                        notes: row.notes,
                        progress_created_at: row.created_at,
                        progress_updated_at: row.updated_at
                    }] : [],
                    rowCount: row ? 1 : 0
                };
            }
            if (/INSERT INTO hr_staff_profession_checklist_progress/i.test(text) && /ON CONFLICT \(staff_id, checklist_item_id\)/i.test(text)) {
                const [staffId, professionKey, itemKey, checklistItemId, title, completed, completedBy, notes] = params;
                const key = checklistProgressKey(staffId, checklistItemId);
                const existing = hrState.professionChecklistProgress.get(key);
                const row = {
                    id: existing?.id || hrState.professionChecklistProgress.size + 1,
                    staff_id: Number(staffId),
                    profession_key: String(professionKey),
                    checklist_item_id: Number(checklistItemId),
                    checklist_key: String(itemKey),
                    legacy_checklist_key: existing?.legacy_checklist_key || null,
                    title: String(title),
                    completed_at: completed ? (existing?.completed_at || '2099-06-06T12:45:00Z') : null,
                    completed_by: completed ? (completedBy || null) : null,
                    notes: notes || null,
                    created_at: existing?.created_at || '2099-06-06T11:50:00Z',
                    updated_at: '2099-06-06T12:45:00Z'
                };
                hrState.professionChecklistProgress.set(key, row);
                return {
                    rows: [{
                        progress_id: row.id,
                        staff_id: row.staff_id,
                        profession_key: row.profession_key,
                        progress_checklist_item_id: row.checklist_item_id,
                        progress_checklist_key: row.checklist_key,
                        legacy_checklist_key: row.legacy_checklist_key,
                        progress_title: row.title,
                        completed_at: row.completed_at,
                        completed_by: row.completed_by,
                        notes: row.notes,
                        progress_created_at: row.created_at,
                        progress_updated_at: row.updated_at
                    }],
                    rowCount: 1
                };
            }
            if (/WITH requested AS \( SELECT staff_id, profession_key FROM jsonb_to_recordset\(\$1::jsonb\)/i.test(text)
                && /JOIN hr_profession_checklist_items item ON item\.profession_id = profession\.id/i.test(text)) {
                const assignments = JSON.parse(params[0] || '[]');
                const includeArchived = params[1] === true;
                const rows = [];
                assignments.forEach(assignment => {
                    const profession = hrState.hrProfessions.get(String(assignment.profession_key));
                    if (!profession) return;
                    checklistItemsForProfession(profession.id, includeArchived).forEach(item => {
                        const progress = hrState.professionChecklistProgress.get(checklistProgressKey(assignment.staff_id, item.id));
                        rows.push({
                            staff_id: Number(assignment.staff_id),
                            profession_id: profession.id,
                            profession_key: profession.key,
                            profession_title: profession.title,
                            department: profession.department || 'Operations',
                            profession_is_active: profession.is_active,
                            item_id: item.id,
                            item_key: item.item_key,
                            item_title: item.title,
                            sort_order: item.sort_order,
                            item_is_active: item.is_active,
                            legacy_position: item.legacy_position,
                            progress_id: progress?.id || null,
                            progress_checklist_item_id: progress?.checklist_item_id || null,
                            progress_checklist_key: progress?.checklist_key || null,
                            legacy_checklist_key: progress?.legacy_checklist_key || null,
                            progress_title: progress?.title || null,
                            completed_at: progress?.completed_at || null,
                            completed_by: progress?.completed_by || null,
                            notes: progress?.notes || null,
                            progress_created_at: progress?.created_at || null,
                            progress_updated_at: progress?.updated_at || null
                        });
                    });
                });
                return { rows, rowCount: rows.length };
            }
            if (/WITH requested AS \( SELECT staff_id, profession_key FROM jsonb_to_recordset\(\$1::jsonb\)/i.test(text)
                && /JOIN hr_staff_profession_checklist_progress progress/i.test(text)
                && /LEFT JOIN hr_profession_checklist_migration_issues issue/i.test(text)) {
                const assignments = JSON.parse(params[0] || '[]');
                const requested = new Set(assignments.map(row => `${Number(row.staff_id)}:${String(row.profession_key)}`));
                const rows = Array.from(hrState.professionChecklistProgress.values())
                    .filter(progress => requested.has(`${Number(progress.staff_id)}:${String(progress.profession_key)}`))
                    .filter(progress => !progress.checklist_item_id || !hrState.professionChecklistItems.has(Number(progress.checklist_item_id)))
                    .map(progress => ({
                        progress_id: progress.id,
                        staff_id: progress.staff_id,
                        profession_key: progress.profession_key,
                        progress_checklist_item_id: progress.checklist_item_id || null,
                        progress_checklist_key: progress.checklist_key,
                        legacy_checklist_key: progress.legacy_checklist_key || null,
                        progress_title: progress.title,
                        completed_at: progress.completed_at,
                        completed_by: progress.completed_by,
                        notes: progress.notes,
                        progress_created_at: progress.created_at,
                        progress_updated_at: progress.updated_at,
                        issue_reason: 'unmapped_legacy_progress',
                        candidate_item_keys: []
                    }));
                return { rows, rowCount: rows.length };
            }
            if (/WITH requested AS \( SELECT staff_id, profession_key FROM jsonb_to_recordset\(\$1::jsonb\)/i.test(text)
                && /LEFT JOIN hr_professions hp ON hp\.key = requested\.profession_key/i.test(text)) {
                const assignments = JSON.parse(params[0] || '[]');
                const rows = assignments.map(requested => {
                    const profession = hrState.hrProfessions.get(String(requested.profession_key));
                    const assignment = hrState.staffRoleAssignments.get(`${Number(requested.staff_id)}:${String(requested.profession_key)}`);
                    return {
                        staff_id: Number(requested.staff_id),
                        profession_key: String(requested.profession_key),
                        profession_title: profession?.title || null,
                        profession_is_active: profession?.is_active ?? null,
                        is_primary: assignment?.is_primary ?? null,
                        assignment_status: assignment?.status || null,
                        admission_status: assignment?.admission_status || null,
                        internship_status: assignment?.internship_status || null
                    };
                });
                return { rows, rowCount: rows.length };
            }
            if (/WITH item_counts AS \(/i.test(text) && /FROM hr_professions profession LEFT JOIN item_counts/i.test(text)) {
                const includeInactiveProfessions = params[3] === true;
                const rows = Array.from(hrState.hrProfessions.values())
                    .filter(profession => includeInactiveProfessions || profession.is_active !== false)
                    .map(profession => {
                        const items = checklistItemsForProfession(profession.id, true);
                        const assignedStaff = Array.from(hrState.staffRoleAssignments.values())
                            .filter(assignment => assignment.profession_key === profession.key)
                            .filter(assignment => hrState.staff.get(Number(assignment.staff_id))?.is_active !== false)
                            .length;
                        return {
                            id: profession.id,
                            key: profession.key,
                            title: profession.title,
                            department: profession.department || 'Operations',
                            is_active: profession.is_active,
                            active_items: items.filter(item => item.is_active !== false).length,
                            archived_items: items.filter(item => item.is_active === false).length,
                            assigned_staff: assignedStaff,
                            orphaned_progress: checklistProgressForProfession(profession.key)
                                .filter(progress => !progress.checklist_item_id).length
                        };
                    });
                return { rows, rowCount: rows.length };
            }
            if (/WITH classified AS \(/i.test(text) && /AS checklist_status/i.test(text) && /FROM with_status/i.test(text)) {
                const rows = Array.from(hrState.staffRoleAssignments.values())
                    .map((assignment, index) => {
                        const staff = hrState.staff.get(Number(assignment.staff_id));
                        const profession = hrState.hrProfessions.get(String(assignment.profession_key));
                        if (!staff || !profession || (params[3] !== true && profession.is_active === false)) return null;
                        if (params[4] !== true && staff.is_active === false) return null;
                        const items = checklistItemsForProfession(profession.id, false);
                        const completedItems = items.filter(item =>
                            hrState.professionChecklistProgress.get(checklistProgressKey(staff.id, item.id))?.completed_at
                        ).length;
                        const checklistStatus = items.length === 0
                            ? 'without_template'
                            : completedItems >= items.length
                                ? 'completed'
                                : completedItems > 0 ? 'in_progress' : 'not_started';
                        return {
                            assignment_id: assignment.id || index + 1,
                            staff_id: staff.id,
                            staff_name: staff.name,
                            staff_is_active: staff.is_active,
                            assignment_status: assignment.status,
                            is_primary: assignment.is_primary,
                            admission_status: assignment.admission_status,
                            internship_status: assignment.internship_status,
                            profession_id: profession.id,
                            profession_key: profession.key,
                            profession_title: profession.title,
                            department: profession.department || 'Operations',
                            total_items: items.length,
                            completed_items: completedItems,
                            checklist_status: checklistStatus
                        };
                    })
                    .filter(Boolean);
                const filtered = Array.isArray(params[7])
                    ? rows.filter(row => params[7].includes(row.checklist_status))
                    : rows;
                const counts = {
                    filtered_total: filtered.length,
                    without_template_total: filtered.filter(row => row.checklist_status === 'without_template').length,
                    not_started_total: filtered.filter(row => row.checklist_status === 'not_started').length,
                    in_progress_total: filtered.filter(row => row.checklist_status === 'in_progress').length,
                    completed_total: filtered.filter(row => row.checklist_status === 'completed').length
                };
                const offset = Number(params[9]) || 0;
                const limit = Number(params[8]) || 200;
                const page = filtered.slice(offset, offset + limit).map(row => ({ ...row, ...counts }));
                return { rows: page, rowCount: page.length };
            }
            if (/FROM hr_staff_profession_checklist_progress progress JOIN hr_profession_checklist_items item[\s\S]+item\.is_active = false/i.test(text)) {
                return { rows: [], rowCount: 0 };
            }
            if (/FROM hr_staff_profession_checklist_progress progress JOIN staff member[\s\S]+LEFT JOIN hr_profession_checklist_migration_issues issue/i.test(text)) {
                return { rows: [], rowCount: 0 };
            }
            if (/SELECT id, key, title, is_active FROM hr_professions WHERE key = \$1/i.test(text)) {
                const profession = hrState.hrProfessions.get(String(params[0]));
                return { rows: profession ? [{ ...profession }] : [], rowCount: profession ? 1 : 0 };
            }
            if (/SELECT id, is_primary, status, admission_status, internship_status FROM staff_role_assignments WHERE staff_id = \$1 AND profession_key = \$2/i.test(text)) {
                const assignment = hrState.staffRoleAssignments.get(`${Number(params[0])}:${String(params[1])}`);
                return { rows: assignment ? [{ id: assignment.id || 1, ...assignment }] : [], rowCount: assignment ? 1 : 0 };
            }
            if (/SELECT hourly_rate FROM staff_profession_rates WHERE staff_id = \$1 AND profession_key = \$2/i.test(text)) {
                const rate = hrState.staffProfessionRates.get(`${Number(params[0])}:${String(params[1])}`);
                return { rows: rate == null ? [] : [{ hourly_rate: rate }], rowCount: rate == null ? 0 : 1 };
            }
            if (/SELECT day_type, start_time, end_time, is_active FROM staff_shift_preferences WHERE staff_id = \$1 AND profession_key = \$2/i.test(text)) {
                const prefix = `${Number(params[0])}:${String(params[1])}:`;
                const rows = Array.from(hrState.staffShiftPreferences.entries())
                    .filter(([key]) => key.startsWith(prefix))
                    .map(([, row]) => ({ ...row }));
                return { rows, rowCount: rows.length };
            }
            if (/INSERT INTO staff_profession_rates \(staff_id, profession_key, hourly_rate, updated_at\)/i.test(text)) {
                hrState.staffProfessionRates.set(`${Number(params[0])}:${String(params[1])}`, Number(params[2]));
                return { rows: [], rowCount: 1 };
            }
            if (/DELETE FROM staff_profession_rates WHERE staff_id = \$1 AND profession_key = \$2/i.test(text)) {
                const deleted = hrState.staffProfessionRates.delete(`${Number(params[0])}:${String(params[1])}`);
                return { rows: [], rowCount: deleted ? 1 : 0 };
            }
            if (/UPDATE staff_role_assignments SET hourly_rate = \$3/i.test(text)) {
                const assignment = hrState.staffRoleAssignments.get(`${Number(params[0])}:${String(params[1])}`);
                if (assignment) assignment.hourly_rate = params[2];
                return { rows: [], rowCount: assignment ? 1 : 0 };
            }
            if (/INSERT INTO staff_shift_preferences \(staff_id, profession_key, day_type, start_time, end_time, is_active, created_by, updated_by\)/i.test(text)) {
                hrState.staffShiftPreferences.set(`${Number(params[0])}:${String(params[1])}:${String(params[2])}`, {
                    day_type: params[2], start_time: params[3], end_time: params[4], is_active: true
                });
                return { rows: [], rowCount: 1 };
            }
            if (/DELETE FROM staff_shift_preferences WHERE staff_id = \$1 AND profession_key = \$2 AND day_type = \$3/i.test(text)) {
                const deleted = hrState.staffShiftPreferences.delete(`${Number(params[0])}:${String(params[1])}:${String(params[2])}`);
                return { rows: [], rowCount: deleted ? 1 : 0 };
            }
            if (/FROM hr_professions hp LEFT JOIN staff_role_assignments sra ON sra\.staff_id = \$1 AND sra\.profession_key = hp\.key WHERE hp\.key = \$2/i.test(text)) {
                const profession = hrState.hrProfessions.get(String(params[1]));
                const assignment = hrState.staffRoleAssignments.get(`${Number(params[0])}:${String(params[1])}`);
                return { rows: profession ? [{
                    profession_key: profession.key,
                    profession_title: profession.title,
                    checklist: profession.checklist,
                    profession_is_active: profession.is_active,
                    is_primary: assignment?.is_primary || false,
                    assignment_status: assignment?.status || null,
                    admission_status: assignment?.admission_status || null,
                    internship_status: assignment?.internship_status || null
                }] : [] };
            }
            if (/INSERT INTO hr_staff_profession_checklist_progress/i.test(text) && /ON CONFLICT \(staff_id, profession_key, checklist_key\) DO NOTHING/i.test(text)) {
                const key = `${Number(params[0])}:${String(params[1])}:${String(params[2])}`;
                if (!hrState.professionChecklistProgress.has(key)) {
                    hrState.professionChecklistProgress.set(key, {
                        id: hrState.professionChecklistProgress.size + 1,
                        staff_id: Number(params[0]),
                        profession_key: String(params[1]),
                        checklist_key: String(params[2]),
                        title: String(params[3]),
                        completed_at: null,
                        completed_by: null,
                        notes: null,
                        created_at: '2099-06-06T11:50:00Z'
                    });
                    return { rows: [], rowCount: 1 };
                }
                return { rows: [], rowCount: 0 };
            }
            if (/INSERT INTO hr_staff_profession_checklist_progress/i.test(text) && /ON CONFLICT \(staff_id, profession_key, checklist_key\) DO UPDATE SET/i.test(text)) {
                const key = `${Number(params[0])}:${String(params[1])}:${String(params[2])}`;
                const existing = hrState.professionChecklistProgress.get(key) || {
                    id: hrState.professionChecklistProgress.size + 1,
                    staff_id: Number(params[0]),
                    profession_key: String(params[1]),
                    checklist_key: String(params[2]),
                    created_at: '2099-06-06T11:50:00Z'
                };
                const row = {
                    ...existing,
                    title: String(params[3]),
                    completed_at: params[4] ? (existing.completed_at || '2099-06-06T12:45:00Z') : null,
                    completed_by: params[4] ? (params[5] || null) : null,
                    notes: params[6] || null
                };
                hrState.professionChecklistProgress.set(key, row);
                return { rows: [row], rowCount: 1 };
            }
            if (/SELECT checklist_key, title, completed_at, completed_by, notes FROM hr_staff_profession_checklist_progress/i.test(text)) {
                const rows = Array.from(hrState.professionChecklistProgress.values())
                    .filter(row => Number(row.staff_id) === Number(params[0]) && row.profession_key === String(params[1]));
                return { rows };
            }
            if (/SELECT \* FROM onboarding_templates ORDER BY name/i.test(text)) {
                return { rows: Array.from(hrState.onboardingTemplates.values()) };
            }
            if (/SELECT \* FROM onboarding_templates WHERE id = \$1/i.test(text)) {
                const template = hrState.onboardingTemplates.get(Number(params[0]));
                return { rows: template ? [template] : [] };
            }
            if (/SELECT id, name, items FROM onboarding_templates WHERE id = \$1/i.test(text)) {
                const template = hrState.onboardingTemplates.get(Number(params[0]));
                return { rows: template ? [template] : [] };
            }
            if (/SELECT id, name, items FROM onboarding_templates WHERE name = \$1/i.test(text)) {
                const template = Array.from(hrState.onboardingTemplates.values()).find(row => row.name === params[0]);
                return { rows: template ? [template] : [] };
            }
            if (/INSERT INTO onboarding_templates \(name, department, items\)/i.test(text)) {
                const id = hrState.nextOnboardingTemplateId++;
                const template = {
                    id,
                    name: params[0],
                    department: params[1] || null,
                    items: typeof params[2] === 'string' ? JSON.parse(params[2]) : params[2]
                };
                hrState.onboardingTemplates.set(id, template);
                return { rows: [template], rowCount: 1 };
            }
            if (/FROM onboarding_progress op LEFT JOIN onboarding_templates ot ON ot\.id = op\.template_id LEFT JOIN users u ON u\.id = op\.responsible_user_id LEFT JOIN tasks t ON t\.source_type = \$2/i.test(text) && /WHERE op\.staff_id = \$1/i.test(text) && /LIMIT 1\s*$/i.test(text)) {
                const professionKey = /op\.profession_key = \$3/i.test(text) ? String(params[2]) : null;
                const progress = Array.from(hrState.onboardingProgress.values())
                    .filter(row => Number(row.staff_id) === Number(params[0])
                        && (row.profession_key || null) === professionKey
                        && !['completed', 'cancelled'].includes(row.status))
                    .sort((a, b) => Number(b.id) - Number(a.id))[0];
                return { rows: progress ? [onboardingRow(progress)] : [] };
            }
            if (/SELECT \* FROM onboarding_progress WHERE staff_id = \$1 AND profession_key = \$2 ORDER BY started_at DESC/i.test(text)) {
                const progress = Array.from(hrState.onboardingProgress.values())
                    .filter(row => Number(row.staff_id) === Number(params[0]) && row.profession_key === String(params[1]))
                    .sort((a, b) => Number(b.id) - Number(a.id))[0];
                return { rows: progress ? [progress] : [] };
            }
            if (/SELECT \* FROM onboarding_progress WHERE staff_id = \$1 AND profession_key IS NULL AND status NOT IN \('completed', 'cancelled'\)/i.test(text)) {
                const progress = Array.from(hrState.onboardingProgress.values())
                    .filter(row => Number(row.staff_id) === Number(params[0]) && !row.profession_key
                        && !['completed', 'cancelled'].includes(row.status))
                    .sort((a, b) => Number(b.id) - Number(a.id))[0];
                return { rows: progress ? [progress] : [] };
            }
            if (/INSERT INTO onboarding_progress/i.test(text)) {
                const id = hrState.nextOnboardingProgressId++;
                const hasProfessionScope = text.includes('profession_key');
                const hasResponsible = text.includes('responsible_user_id');
                const row = hasResponsible ? {
                    id,
                    staff_id: Number(params[0]),
                    template_id: params[1] === null ? null : Number(params[1]),
                    profession_key: hasProfessionScope ? (params[2] || null) : null,
                    items: typeof params[hasProfessionScope ? 3 : 2] === 'string' ? JSON.parse(params[hasProfessionScope ? 3 : 2]) : params[hasProfessionScope ? 3 : 2],
                    total_items: Number(params[hasProfessionScope ? 4 : 3]),
                    completed_items: 0,
                    status: 'in_progress',
                    started_at: '2099-06-06T12:00:00Z',
                    completed_at: null,
                    responsible_user_id: Number(params[hasProfessionScope ? 5 : 4]),
                    assigned_by_user_id: params[hasProfessionScope ? 6 : 5],
                    assigned_by_username: params[hasProfessionScope ? 7 : 6],
                    assigned_at: '2099-06-06T12:00:00Z',
                    reassigned_at: null,
                    training_status: 'not_started',
                    assignment_history: typeof params[hasProfessionScope ? 8 : 7] === 'string' ? JSON.parse(params[hasProfessionScope ? 8 : 7]) : params[hasProfessionScope ? 8 : 7],
                    checklist_template_key: params[hasProfessionScope ? 9 : 8],
                    last_task_sync_at: null
                } : {
                    id,
                    staff_id: Number(params[0]),
                    template_id: Number(params[1]),
                    items: typeof params[2] === 'string' ? JSON.parse(params[2]) : params[2],
                    total_items: Number(params[3]),
                    completed_items: 0,
                    status: 'in_progress',
                    started_at: '2099-06-06T12:00:00Z',
                    completed_at: null,
                    training_status: params[4] || 'not_started',
                    checklist_template_key: params[4] || null,
                    assignment_history: []
                };
                hrState.onboardingProgress.set(id, row);
                return { rows: [row], rowCount: 1 };
            }
            if (/UPDATE onboarding_progress SET responsible_user_id = \$2/i.test(text)) {
                const row = hrState.onboardingProgress.get(Number(params[0]));
                if (!row) return { rows: [], rowCount: 0 };
                Object.assign(row, {
                    responsible_user_id: Number(params[1]),
                    assigned_by_user_id: params[2],
                    assigned_by_username: params[3],
                    reassigned_at: params[4] ? '2099-06-06T12:10:00Z' : row.reassigned_at,
                    training_status: params[5],
                    status: params[6],
                    assignment_history: typeof params[7] === 'string' ? JSON.parse(params[7]) : params[7],
                    checklist_template_key: row.checklist_template_key || params[8],
                    total_items: row.total_items || Number(params[9]),
                    completed_items: Number(params[10])
                });
                return { rows: [row], rowCount: 1 };
            }
            if (/UPDATE onboarding_progress SET status = \$2(?:::text)?, training_status = \$3(?:::text)?,/i.test(text)) {
                const row = hrState.onboardingProgress.get(Number(params[0]));
                if (!row) return { rows: [], rowCount: 0 };
                row.status = params[1];
                row.training_status = params[2];
                row.completed_at = params[1] === 'completed' ? (row.completed_at || '2099-06-06T13:00:00Z') : null;
                return { rows: [row], rowCount: 1 };
            }
            if (/UPDATE onboarding_progress SET last_task_sync_at = NOW\(\) WHERE id = \$1/i.test(text)) {
                const row = hrState.onboardingProgress.get(Number(params[0]));
                if (row) row.last_task_sync_at = '2099-06-06T12:05:00Z';
                return { rows: [], rowCount: row ? 1 : 0 };
            }
            if (/SELECT op\.\*, s\.name AS staff_name, s\.department, ot\.name AS template_name/i.test(text) && /FROM onboarding_progress op JOIN staff s ON s\.id = op\.staff_id/i.test(text)) {
                return { rows: Array.from(hrState.onboardingProgress.values()).map(onboardingRow) };
            }
            if (/FROM onboarding_progress op LEFT JOIN onboarding_templates ot ON ot\.id = op\.template_id LEFT JOIN users u ON u\.id = op\.responsible_user_id LEFT JOIN tasks t ON t\.source_type = \$2/i.test(text) && /WHERE op\.staff_id = \$1/i.test(text)) {
                return { rows: Array.from(hrState.onboardingProgress.values())
                    .filter(row => Number(row.staff_id) === Number(params[0]))
                    .map(onboardingRow) };
            }
            if (/SELECT \* FROM tasks WHERE source_type = \$1 AND source_id = \$2/i.test(text)) {
                const row = hrState.tasks.find(task => task.source_type === params[0] && String(task.source_id) === String(params[1]));
                return { rows: row ? [row] : [] };
            }
            if (/SELECT t\.\* FROM tasks t WHERE COALESCE\(t\.status, 'todo'\) NOT IN \('done','archived','cancelled'\)/i.test(text)) {
                if (params[0] === 'duplicate collaboration handoff') {
                    return {
                        rows: [{
                            id: 888,
                            title: 'Duplicate collaboration handoff',
                            status: 'todo',
                            priority: 'normal',
                            owner_user_id: 2,
                            source_type: 'lead',
                            source_id: '502'
                        }]
                    };
                }
                return { rows: [] };
            }
            if (/UPDATE tasks SET title = \$2,/i.test(text) && /WHERE id = \$1 AND COALESCE\(business_context, 'event_genix'\) = 'event_genix' RETURNING \*/i.test(text)) {
                const row = hrState.tasks.find(task => Number(task.id) === Number(params[0]));
                if (!row) return { rows: [], rowCount: 0 };
                Object.assign(row, {
                    title: params[1],
                    description: params[2],
                    priority: params[3],
                    assigned_to: params[4],
                    owner: params[4],
                    owner_user_id: params[5],
                    related_entity_id: params[6],
                    checklist_template_key: params[7],
                    updated_at: '2099-06-06T12:10:00Z',
                    version: Number(row.version || 1) + 1
                });
                return { rows: [row], rowCount: 1 };
            }
            if (/FROM staff_resource_assignments sra LEFT JOIN warehouse_stock ws ON ws\.id = sra\.warehouse_stock_id AND COALESCE\(ws\.business_context, 'event_genix'\) = 'event_genix' LEFT JOIN costumes c ON c\.id = sra\.costume_id WHERE sra\.staff_id = \$1 AND sra\.status = 'issued'/i.test(text)) {
                return { rows: hrState.resourcesByStaff.get(Number(params[0])) || [] };
            }
            if (/^SELECT EXISTS \( SELECT 1 FROM employee_profiles WHERE user_id = \$1 AND staff_id = \$2 AND is_active IS TRUE \) AS own_card$/i.test(text)) {
                // AC-10 own-card lookup: only cards listed in globalThis.__routeSmokeOwnStaffCards belong to the actor.
                const owned = (globalThis.__routeSmokeOwnStaffCards || []).some(([userId, staffId]) => userId === Number(params[0]) && staffId === Number(params[1]));
                return { rows: [{ own_card: owned }], rowCount: 1 };
            }
            if (/FROM employee_profiles ep JOIN users u ON u\.id = ep\.user_id WHERE ep\.staff_id = \$1/i.test(text) && !/FOR UPDATE OF ep, u/i.test(text)) {
                const rows = (hrState.accountsByStaff.get(Number(params[0])) || [])
                    .filter(row => row.is_active !== false && (!/COALESCE\(ep\.is_active, true\) = true/i.test(text) || row.profile_active !== false))
                    .map(row => ({
                        id: row.id,
                        username: row.username,
                        name: row.name,
                        role: row.role,
                        extra_roles: row.extra_roles || [],
                        profile_id: row.profile_id,
                        full_name: row.full_name
                    }));
                return { rows, rowCount: rows.length };
            }
            if (/FROM \( SELECT 'document'::text AS source/i.test(text) && /FROM staff_documents sd/i.test(text) && /FROM staff_certifications sc/i.test(text)) {
                return { rows: hrState.documentAlertsByStaff.get(Number(params[0])) || [] };
            }
            if (/FROM staff_offboarding_events WHERE staff_id = \$1/i.test(text)) {
                return { rows: [] };
            }
            if (/INSERT INTO staff_offboarding_events/i.test(text)) {
                return {
                    rows: [{
                        id: hrState.nextOffboardingEventId++,
                        staff_id: Number(params[0]),
                        status: 'completed',
                        effective_date: params[1],
                        reason: params[2],
                        target_pool_status: params[3],
                        account_action: params[4],
                        open_resource_count: params[5],
                        notes: params[6],
                        created_by: params[7],
                        completed_by: params[7],
                        created_at: '2099-06-06T12:00:00Z',
                        completed_at: '2099-06-06T12:00:00Z'
                    }],
                    rowCount: 1
                };
            }
            if (/UPDATE staff SET is_active = false,/i.test(text) && /termination_recorded_by = \$5::text\s+WHERE id = \$1::int\s+RETURNING \*/i.test(text)) {
                const id = Number(params[0]);
                const staff = hrState.staff.get(id);
                if (!staff) return { rows: [], rowCount: 0 };
                const updated = {
                    ...staff,
                    is_active: false,
                    hr_pool_status: params[1],
                    blacklist_reason: params[1] === 'blacklisted' ? params[2] : null,
                    termination_date: params[3],
                    termination_reason: params[2],
                    termination_recorded_by: params[4]
                };
                hrState.staff.set(id, updated);
                return { rows: [updated], rowCount: 1 };
            }
            if (/UPDATE staff SET is_active = true,/i.test(text) && /termination_date = NULL/i.test(text) && /WHERE id = \$1 RETURNING \*/i.test(text)) {
                const id = Number(params[0]);
                const staff = hrState.staff.get(id);
                if (!staff) return { rows: [], rowCount: 0 };
                const updated = {
                    ...staff,
                    is_active: true,
                    termination_date: null,
                    termination_reason: null,
                    termination_recorded_at: null,
                    termination_recorded_by: null
                };
                hrState.staff.set(id, updated);
                return { rows: [updated], rowCount: 1 };
            }
            if (/FROM employee_profiles ep\s+JOIN users u ON u\.id = ep\.user_id\s+WHERE ep\.staff_id = \$1\s+AND ep\.user_id IS NOT NULL\s+AND COALESCE\(u\.is_active, true\) = true\s+FOR UPDATE OF ep, u/i.test(text)) {
                const rows = (hrState.accountsByStaff.get(Number(params[0])) || [])
                    .filter(row => row.is_active !== false && (!/COALESCE\(ep\.is_active, true\) = true/i.test(text) || row.profile_active !== false))
                    .map(row => ({
                        id: row.id,
                        username: row.username,
                        name: row.name,
                        role: row.role,
                        extra_roles: row.extra_roles || [],
                        profile_id: row.profile_id,
                        full_name: row.full_name
                    }));
                return { rows, rowCount: rows.length };
            }
            if (/UPDATE employee_profiles SET is_active = false WHERE staff_id = \$1 AND COALESCE\(is_active, true\) = true RETURNING id, user_id/i.test(text)) {
                const accounts = hrState.accountsByStaff.get(Number(params[0])) || [];
                const rows = [];
                for (const account of accounts) {
                    if (account.profile_active !== false) {
                        account.profile_active = false;
                        rows.push({ id: account.profile_id, user_id: account.id });
                    }
                }
                return { rows, rowCount: rows.length };
            }
            if (/FROM employee_profiles ep JOIN users u ON u\.id = ep\.user_id WHERE ep\.staff_id = \$1 AND ep\.user_id IS NOT NULL FOR UPDATE OF ep, u/i.test(text)) {
                const rows = (hrState.accountsByStaff.get(Number(params[0])) || []).map(row => ({
                    id: row.id,
                    username: row.username,
                    name: row.name,
                    role: row.role,
                    extra_roles: row.extra_roles || [],
                    profile_id: row.profile_id,
                    full_name: row.full_name
                }));
                return { rows, rowCount: rows.length };
            }
            if (/UPDATE employee_profiles SET is_active = true WHERE staff_id = \$1 AND user_id = ANY\(\$2::int\[\]\) RETURNING user_id/i.test(text)) {
                const ids = Array.isArray(params[1]) ? params[1].map(Number) : [];
                const accounts = hrState.accountsByStaff.get(Number(params[0])) || [];
                const rows = [];
                for (const account of accounts) {
                    if (ids.includes(Number(account.id))) {
                        account.profile_active = true;
                        rows.push({ user_id: account.id });
                    }
                }
                return { rows, rowCount: rows.length };
            }
            if (/SELECT id FROM hr_shifts WHERE staff_id = \$1 AND shift_date >= \$2::date ORDER BY shift_date, id FOR UPDATE/i.test(text)) {
                return { rows: [], rowCount: 0 };
            }
            if (/DELETE FROM hr_shifts hs WHERE hs\.staff_id = \$1/i.test(text)) {
                return { rows: [], rowCount: 2 };
            }
            if (/DELETE FROM staff_schedule ss WHERE ss\.staff_id = \$1/i.test(text)) {
                return { rows: [], rowCount: 3 };
            }
            if (/UPDATE users SET is_active = true WHERE id = ANY\(\$1::int\[\]\) RETURNING id, username, name, role/i.test(text)) {
                const ids = Array.isArray(params[0]) ? params[0].map(Number) : [];
                const rows = [];
                for (const accounts of hrState.accountsByStaff.values()) {
                    for (const account of accounts) {
                        if (ids.includes(Number(account.id))) {
                            account.is_active = true;
                            rows.push({
                                id: account.id,
                                username: account.username,
                                name: account.name,
                                role: account.role
                            });
                        }
                    }
                }
                return { rows, rowCount: rows.length };
            }
            if (/UPDATE users SET is_active = false, session_revoked_at = GREATEST\(clock_timestamp\(\), session_revoked_at \+ INTERVAL '1 microsecond'\) WHERE id = ANY\(\$1::int\[\]\) RETURNING id, username, name, role/i.test(text)) {
                const ids = Array.isArray(params[0]) ? params[0].map(Number) : [];
                const rows = [];
                for (const accounts of hrState.accountsByStaff.values()) {
                    for (const account of accounts) {
                        if (ids.includes(Number(account.id)) && account.is_active !== false) {
                            account.is_active = false;
                            rows.push({
                                id: account.id,
                                username: account.username,
                                name: account.name,
                                role: account.role
                            });
                        }
                    }
                }
                return { rows, rowCount: rows.length };
            }
            if (/UPDATE employee_profiles SET is_active = false WHERE staff_id = \$1 AND user_id = ANY\(\$2::int\[\]\)/i.test(text)) {
                const ids = Array.isArray(params[1]) ? params[1].map(Number) : [];
                const accounts = hrState.accountsByStaff.get(Number(params[0])) || [];
                let rowCount = 0;
                for (const account of accounts) {
                    if (ids.includes(Number(account.id)) && account.profile_active !== false) {
                        account.profile_active = false;
                        rowCount += 1;
                    }
                }
                return { rows: [], rowCount };
            }
            if (/UPDATE refresh_tokens SET revoked_at = NOW\(\) WHERE user_id = ANY\(\$1::int\[\]\) AND revoked_at IS NULL/i.test(text)) {
                const ids = Array.isArray(params[0]) ? params[0] : [];
                return { rows: [], rowCount: ids.length };
            }
            if (/INSERT INTO account_security_events/i.test(text)) {
                return { rows: [{ id: 990 }], rowCount: 1 };
            }
            if (/INSERT INTO hr_audit_log/i.test(text)) {
                if (params.some(param => String(param || '').includes('ROUTE_SMOKE_AUDIT_FAIL'))) throw new Error('route smoke ZRS HR audit failure');
                return { rows: [{ id: 991 }], rowCount: 1 };
            }
            if (/SELECT id FROM leads/i.test(text) && /external_id = \$2/i.test(text)) {
                return { rows: params[1] === 'existing-external' && params[2] === 'maysternya_bot' ? [{ id: 777 }] : [] };
            }
            if (/SELECT id FROM leads/i.test(text) && /telegram_id = \$2::bigint/i.test(text)) {
                return { rows: [] };
            }
            if (/SELECT id FROM product_requests/i.test(text)) {
                const prior = ['380000000099', 10, 'Lead Smoke', 'Базовий', 'Test Park', 'Telegram', true];
                return { rows: prior.every((value, index) => params[index] === value) ? [{ id: 612 }] : [] };
            }
            if (/INSERT INTO product_requests/i.test(text)) {
                return { rows: [{ id: 501, client_name: params[0], phone: params[1], package_label: params[2], park_name: params[3], contact_method: params[4], source_label: params[5], consent: params[6], notes: params[7], status: 'new', created_at: new Date('2026-12-11T00:00:00Z').toISOString() }] };
            }
            if (/FROM product_requests/i.test(text)) {
                return { rows: [{ id: 701, client_name: 'Fixture Park Owner', phone: '+380000000001', package_label: 'Базовий', park_name: 'Fixture Park', contact_method: 'Telegram', source_label: null, consent: true, notes: 'Пакет: Базовий', status: 'new', created_at: new Date('2026-12-11T00:00:00Z').toISOString() }] };
            }
            if (/SELECT id FROM leads/i.test(text) && /regexp_replace\(COALESCE\(phone/i.test(text)) {
                return { rows: params[0] === 'maysternya_doli' && params[1] === '380501119999' ? [{ id: 777 }] : [] };
            }
            if (/SELECT COUNT\(\*\)::int AS total\s+FROM leads l/i.test(text) && params.includes('%LinkedCustomerNeedle%')) {
                return { rows: [{ total: 1 }] };
            }
            if (/SELECT COUNT\(\*\)::int AS total\s+FROM leads l/i.test(text)) {
                return { rows: [{ total: 650 }] };
            }
            if (/SELECT l\.\*, u\.name AS assigned_name, p\.label AS program_name,\s+COALESCE\(l\.potential_value, latest_card\.budget_approx\) AS budget_approx/i.test(text)) {
                if (params.includes('%LinkedCustomerNeedle%')) {
                    return {
                        rows: [{
                            id: 901,
                            business_context: 'event_genix',
                            client_name: 'Lead with linked customer data',
                            phone: '+380000000901',
                            source: 'manual',
                            source_channel: 'manual',
                            status: 'new',
                            pipeline_stage: 'new',
                            potential_value: 900,
                            budget_approx: 900,
                            created_at: '2099-05-01T10:00:00Z',
                            updated_at: '2099-05-02T10:00:00Z'
                        }]
                    };
                }
                const limit = Number(params[params.length - 2]) || 100;
                const offset = Number(params[params.length - 1]) || 0;
                const count = offset >= 500 ? 150 : Math.min(limit, 500);
                return {
                    rows: Array.from({ length: count }, (_, index) => ({
                        id: offset + index + 1,
                        business_context: 'event_genix',
                        client_name: `Lead ${offset + index + 1}`,
                        phone: '+380000000001',
                        source: 'instagram',
                        source_channel: 'instagram',
                        status: 'new',
                        pipeline_stage: 'new',
                        potential_value: 1200,
                        budget_approx: 1200,
                        created_at: '2099-05-01T10:00:00Z',
                        updated_at: '2099-05-02T10:00:00Z'
                    }))
                };
            }
            if (/INSERT INTO leads/i.test(text) && /booking_id/i.test(text) && params[1] === 'Lead Side Effect Fails') {
                throw new Error('synthetic lead handoff failure');
            }
            if (/INSERT INTO leads/i.test(text) && /booking_id/i.test(text) && /raw_payload/i.test(text)) {
                const row = {
                        id: 602,
                        business_context: params[0] || 'event_genix',
                        client_name: params[1],
                        phone: params[2],
                        telegram_id: params[3],
                        instagram: params[4],
                        source: params[5],
                        source_channel: params[6],
                        external_id: params[7],
                        program_id: params[8],
                        event_date: params[9],
                        notes: params[11],
                        raw_payload: JSON.parse(params[12] || '{}'),
                        status: params[13],
                        pipeline_stage: params[14],
                        booking_id: params[15],
                        created_at: new Date('2026-05-11T00:00:00Z').toISOString()
                    };
                hrState.bookingLeads.set(Number(row.id), row);
                return { rows: [{ ...row }], rowCount: 1 };
            }
            if (/INSERT INTO leads/i.test(text) && /source_channel/i.test(text) && /raw_payload/i.test(text)) {
                return {
                    rows: [{
                        id: 601,
                        business_context: params[0] || 'event_genix',
                        client_name: params[1],
                        phone: params[2],
                        telegram_id: params[3],
                        instagram: params[4],
                        source: params[5],
                        source_channel: params[5],
                        external_id: params[6],
                        notes: params[7],
                        raw_payload: JSON.parse(params[8] || '{}'),
                        event_date: params[9],
                        quality_category: params[10],
                        status: 'new',
                        created_at: new Date('2026-05-11T00:00:00Z').toISOString()
                    }]
                };
            }
            if (/INSERT INTO leads/i.test(text)) {
                return {
                    rows: [{
                        id: 501,
                        business_context: params[0] || 'event_genix',
                        client_name: params[1],
                        phone: params[2],
                        source: params.length > 4 ? params[5] : 'landing',
                        event_date: params[7] || null,
                        children_count: params[8] || null,
                        notes: params[10] || params[3] || null,
                        assigned_to: params[11] || null,
                        status: 'new',
                        created_at: new Date('2026-05-11T00:00:00Z').toISOString()
                    }]
                };
            }
            if (/INSERT INTO lead_event_preferences/i.test(text)) {
                return {
                    rows: [{
                        event_preference: {
                            id: 701,
                            lead_id: params[0],
                            business_context: params[1] || 'event_genix',
                            preferred_date: params[2],
                            children_count: params[3],
                            adults_count: params[4],
                            notes: params[5] || null,
                            created_at: '2099-05-01T10:00:00Z',
                            updated_at: '2099-05-02T10:00:00Z'
                        }
                    }],
                    rowCount: 1
                };
            }
            if (/DELETE FROM lead_event_preferences/i.test(text)) {
                return { rows: [], rowCount: 1 };
            }
            if (/SELECT id, username, name, users\.role AS role FROM users WHERE is_active = true AND users\.role = ANY\(\$1::text\[\]\)/i.test(text)) {
                return {
                    rows: ownerRows().filter(user => user.id !== 1)
                };
            }
            if (/SELECT id, username, name, users\.role AS role FROM users WHERE COALESCE\(is_active, true\) = true AND users\.role = ANY\(\$1::text\[\]\)/i.test(text)) {
                return {
                    rows: ownerRows().filter(user => user.id !== 1)
                };
            }
            if (/SELECT id, username, name, users\.role AS role FROM users WHERE users\.id = \$1 AND COALESCE\(is_active, true\) = true AND users\.role = ANY\(\$2::text\[\]\)/i.test(text)) {
                const user = hrState.users.get(Number(params[0]));
                return { rows: user ? [{ id: user.id, username: user.username, name: user.name, role: user.role }] : [] };
            }
            if (/SELECT id, username, name FROM users WHERE id = \$1 AND COALESCE\(is_active, true\) = true LIMIT 1/i.test(text)) {
                const user = hrState.users.get(Number(params[0]));
                return { rows: user ? [{ id: user.id, username: user.username, name: user.name }] : [] };
            }
            if (/FROM task_action_history/i.test(text)) {
                return { rows: [{
                    id: 41,
                    task_id: params[0],
                    action_type: 'task_completed',
                    actor_user_id: 1,
                    actor_name_snapshot: 'Route Smoke',
                    source_surface: 'task_page',
                    old_value_json: { status: 'todo' },
                    new_value_json: { status: 'done' },
                    meta_json: { route: 'tasks_task_complete' },
                    summary: 'Task completed',
                    created_at: '2099-05-02T12:00:00Z'
                }] };
            }
            if (/INSERT INTO task_action_history/i.test(text)) {
                return { rows: [{
                    id: 42,
                    task_id: params[0],
                    action_type: params[1],
                    actor_user_id: params[2],
                    actor_name_snapshot: params[3],
                    source_surface: params[4],
                    old_value_json: params[5] ? JSON.parse(params[5]) : null,
                    new_value_json: params[6] ? JSON.parse(params[6]) : null,
                    meta_json: params[7] ? JSON.parse(params[7]) : null,
                    summary: params[8],
                    created_at: '2099-05-02T12:05:00Z'
                }] };
            }
            if (/FROM tasks t LEFT JOIN users u ON u\.id = t\.owner_user_id WHERE t\.id = \$1/i.test(text)) {
                const task = routeSmokeTask(params[0]);
                return { rows: task ? [task] : [] };
            }
            if (/SELECT id FROM reports WHERE id = \$1 LIMIT 1/i.test(text)) {
                return { rows: Number(params[0]) === 701 ? [{ id: 701 }] : [] };
            }
            if (/SELECT id FROM reports WHERE id = \$1 AND COALESCE\(business_context, 'event_genix'\) = \$2 LIMIT 1/i.test(text)) {
                return { rows: Number(params[0]) === 701 ? [{ id: 701 }] : [] };
            }
            if (/FROM task_subtasks/i.test(text) && /WHERE task_id = \$1/i.test(text)) {
                return { rows: [{ total: 0, done: 0 }] };
            }
            if (/SELECT t\.id FROM tasks t WHERE t\.id = \$1/i.test(text)) {
                return { rows: [{ id: params[0] }] };
            }
            if (/UPDATE tasks/i.test(text) && /SET status = 'done'/i.test(text) && /RETURNING \*/i.test(text)) {
                const current = routeSmokeTask(params[0]);
                if (!current) return { rows: [], rowCount: 0 };
                const updated = saveRouteSmokeTask({
                    ...current,
                    status: 'done',
                    workflow_state: 'done',
                    schedule_status: current.scheduled_start_at ? 'completed' : current.schedule_status,
                    completed_at: '2099-05-02T12:05:00Z',
                    version: Number(current.version || 1) + 1
                });
                return { rows: [updated] };
            }
            if (/UPDATE my_day_time_entries SET ended_at = NOW\(\)/i.test(text)) {
                return { rows: [], rowCount: 0 };
            }
            if (/SELECT t\.\*(?:, ARRAY\(SELECT ca\.user_id FROM task_co_assignees ca WHERE ca\.task_id = t\.id\) AS co_assignee_user_ids)? FROM tasks t WHERE t\.id = \$1/i.test(text)) {
                const task = routeSmokeTask(params[0]);
                return { rows: task ? [task] : [] };
            }
            if (/^SELECT \* FROM tasks WHERE id = \$1/i.test(text)) {
                const task = routeSmokeTask(params[0]);
                return { rows: task ? [task] : [] };
            }
            if (/^UPDATE tasks SET status=\$1/i.test(text)) {
                const current = routeSmokeTask(params[1]);
                if (!current) return { rows: [], rowCount: 0 };
                const nextStatus = params[0];
                const updated = saveRouteSmokeTask({
                    ...current,
                    status: nextStatus,
                    workflow_state: nextStatus === 'done' ? 'done' : (nextStatus === 'in_progress' ? 'in_progress' : 'todo'),
                    schedule_status: nextStatus === 'done' && current.scheduled_start_at
                        ? 'completed'
                        : (nextStatus !== 'done' && current.scheduled_start_at && current.schedule_status === 'completed' ? 'scheduled' : current.schedule_status),
                    completed_at: nextStatus === 'done' ? '2099-05-02T12:05:00Z' : null,
                    version: Number(current.version || 1) + 1
                });
                return { rows: [], rowCount: 1 };
            }
            if (/FROM leads l LEFT JOIN users u ON l\.assigned_to = u\.id LEFT JOIN products p ON l\.program_id = p\.id[\s\S]*WHERE l\.id = \$1(?: AND COALESCE\(l\.business_context, 'event_genix'\) = \$2)? LIMIT 1/i.test(text)) {
                return {
                    rows: [{
                        id: params[0],
                        client_name: 'Workspace Lead',
                        phone: '+380000000001',
                        instagram: 'workspace_lead',
                        source: 'instagram',
                        source_channel: 'instagram',
                        external_id: 'workspace-external',
                        raw_payload: {
                            inquiryId: 'workspace-inquiry',
                            email: 'workspace@example.com',
                            page: 'https://www.maisterniadoli.com/',
                            topic: 'Натальна консультація',
                            message: 'Хочу запис у Майстерні',
                            session_type: 'full',
                            contact_channels: ['site_form', 'whatsapp'],
                            utm: { source: 'google', campaign: 'natal' }
                        },
                        notes: 'Needs follow-up',
                        status: 'contact',
                        pipeline_stage: 'contacted',
                        assigned_to: 2,
                        assigned_name: 'Dasha Manager',
                        lead_type: 'quality',
                        quality_category: 'birthday',
                        event_date: '2099-05-12',
                        children_count: 12,
                        event_preference: {
                            id: 702,
                            lead_id: params[0],
                            business_context: params[1] || 'event_genix',
                            preferred_date: '2099-05-12',
                            children_count: 12,
                            adults_count: 8,
                            notes: null
                        },
                        program_name: 'Quest',
                        booking_id: null,
                        created_at: '2099-05-01T10:00:00Z',
                        updated_at: '2099-05-01T10:00:00Z',
                        last_contact_at: '2099-05-02T10:00:00Z'
                    }]
                };
            }
            if (/FROM customer_cards WHERE lead_id = \$1(?: AND COALESCE\(business_context, 'event_genix'\) = \$2)? LIMIT 1/i.test(text)) {
                return { rows: [{ lead_id: params[0], event_type: 'birthday', event_date: '2099-05-12', guest_count: 20, notes: 'Card note' }] };
            }
            // Customer sync re-locks the saved lead. The workspace fixture below
            // represents an already linked customer, not this first conversion.
            if (/^SELECT l\.\*, l\.event_date::text AS event_date FROM leads l .*FOR UPDATE$/i.test(text)) {
                const row = lastLeadWrite.get(Number(params[0]));
                return { rows: row?.business_context === params[1] ? [row] : [] };
            }
            if (/^WITH candidates AS .*SELECT \* FROM candidates WHERE linked OR phone_match OR instagram_match/i.test(text)) {
                if (/^SELECT l\.\*, l\.event_date::text AS event_date FROM leads l .*FOR UPDATE$/i.test(queries.at(-2)?.text)) {
                    return { rows: [] };
                }
                assert.equal(Number(params[0]), 501);
                assert.equal(params[1], 'event_genix');
                return { rows: [{ id: 701, name: 'Workspace Customer', linked: true, phone_match: true, instagram_match: true }] };
            }
            if (/^SELECT details FROM lead_interactions WHERE lead_id = \$1 AND type = 'booking_handoff'/i.test(text)) {
                assert.equal(Number(params[0]), 501);
                assert.equal(params[1], 'event_genix');
                return { rows: [{ details: { bookingId: 'BK-WS', businessContext: params[1] } }] };
            }
            if (/FROM customers c LEFT JOIN \( SELECT (?:b\.)?customer_id,/i.test(text)) {
                return {
                    rows: [{
                        id: 701,
                        name: 'Workspace Customer',
                        phone: '+380000000001',
                        instagram: 'workspace_lead',
                        child_name: 'Mia',
                        source: 'lead',
                        notes: 'Customer note',
                        real_total_bookings: 1,
                        real_total_spent: 2500,
                        real_last_visit: '2099-05-12',
                        created_at: '2099-05-01T10:00:00Z',
                        updated_at: '2099-05-01T10:00:00Z'
                    }]
                };
            }
            if (/FROM bookings b WHERE \(b\.customer_id = \$1 OR b\.id = ANY\(\$2::text\[\]\)\) AND COALESCE\(b\.business_context, 'event_genix'\) = \$3 AND NULLIF\(b\.linked_to, ''\) IS NULL/i.test(text)) {
                assert.deepEqual(params.slice(0, 3), [701, ['BK-WS'], 'event_genix']);
                return {
                    rows: [{
                        id: 'BK-WS',
                        date: '2099-05-12',
                        time: '14:00',
                        status: 'confirmed',
                        program_name: 'Quest',
                        category: 'quest',
                        price: 2500,
                        room: 'Room 1',
                        kids_count: 12,
                        customer_id: 701,
                        notes: 'Booking note'
                    }]
                };
            }
            if (/FROM tasks t/i.test(text) && /t\.source_type = 'lead' AND t\.source_id = \$1/i.test(text)) {
                return {
                    rows: [{
                        id: 801,
                        title: 'Call Workspace Customer',
                        description: 'Follow-up for Workspace Lead',
                        status: 'todo',
                        priority: 'high',
                        assigned_to: 'Dasha Manager',
                        owner: 'Dasha Manager',
                        deadline: '2099-05-10T12:00:00Z',
                        category: 'admin',
                        task_type: 'human',
                        source_type: 'lead',
                        source_id: '501',
                        created_at: '2099-05-01T10:00:00Z'
                    }]
                };
            }
            if (/FROM lead_interactions li LEFT JOIN users u ON li\.user_id = u\.id WHERE li\.lead_id = \$1/i.test(text)) {
                return { rows: [{ id: 901, lead_id: params[0], type: 'call', summary: 'Called client', details: 'Asked for date', manager_name: 'Dasha Manager', created_at: '2099-05-02T10:00:00Z' }] };
            }
            if (/FROM communication_log cl LEFT JOIN users u ON cl\.created_by = u\.id WHERE cl\.customer_id = \$1/i.test(text)) {
                return { rows: [{ id: 902, customer_id: params[0], type: 'note', direction: 'internal', summary: 'Customer prefers Telegram', created_by_name: 'Dasha Manager', created_at: '2099-05-02T11:00:00Z' }] };
            }
            if (/FROM lead_conversation_links lcl[\s\S]*JOIN conversations c/i.test(text)) {
                return {
                    rows: [{
                        id: 9031,
                        business_context: 'event_genix',
                        lead_id: params[1],
                        conversation_id: 903,
                        is_origin: true,
                        is_primary: true,
                        source: 'omni_lead_manual',
                        metadata: {},
                        channel: 'telegram',
                        customer_name: 'Workspace Customer',
                        customer_phone: '+380000000001',
                        customer_id: 701,
                        conversation_status: 'open',
                        assigned_to: 'Dasha Manager',
                        unread_count: 1,
                        last_message_at: '2099-05-02T12:00:00Z',
                        last_inbound_at: '2099-05-01T12:00:00Z',
                        last_outbound_at: '2099-05-02T12:00:00Z',
                        reply_expected: true,
                        awaiting_reply_since: '2099-05-02T12:00:00Z',
                        reply_expected_message_id: 1203,
                        reply_owner: 'Dasha Manager',
                        reply_owner_user_id: 2,
                        reply_sla_at: '2099-05-03T12:00:00Z',
                        reply_expected_delivery_status: 'accepted',
                        last_message: 'Hello'
                    }]
                };
            }
            if (/SELECT c\.id, c\.channel[\s\S]*AS customer_linked[\s\S]*FROM conversations c/i.test(text)) {
                return {
                    rows: [{
                        id: 904,
                        channel: 'telegram',
                        customer_name: 'Workspace Customer',
                        customer_phone: '+380000000001',
                        status: 'open',
                        last_message_at: '2099-05-02T12:00:00Z',
                        customer_linked: true
                    }]
                };
            }
            if (/FROM conversations c .*LEFT JOIN LATERAL/i.test(text)) {
                return {
                    rows: [{
                        id: 903,
                        channel: 'telegram',
                        customer_name: 'Workspace Customer',
                        customer_phone: '+380000000001',
                        customer_id: 701,
                        status: 'open',
                        assigned_to: 'Dasha Manager',
                        unread_count: 1,
                        last_message_at: '2099-05-02T12:00:00Z',
                        last_inbound_at: '2099-05-01T12:00:00Z',
                        last_outbound_at: '2099-05-02T12:00:00Z',
                        reply_expected: true,
                        awaiting_reply_since: '2099-05-02T12:00:00Z',
                        reply_expected_message_id: 1203,
                        reply_owner: 'Dasha Manager',
                        reply_owner_user_id: 2,
                        reply_sla_at: '2099-05-03T12:00:00Z',
                        reply_expected_delivery_status: 'accepted',
                        last_message: 'Hello'
                    }]
                };
            }
            if (/SELECT t\.\* FROM tasks t WHERE/i.test(text) && /lower\(regexp_replace\(trim\(COALESCE\(t\.title, ''\)\)/i.test(text)) {
                if (params[0] === 'duplicate collaboration handoff') {
                    return {
                        rows: [{
                            id: 888,
                            title: 'Duplicate collaboration handoff',
                            status: 'todo',
                            priority: 'normal',
                            owner_user_id: 2,
                            source_type: 'lead',
                            source_id: '502'
                        }]
                    };
                }
                return { rows: [] };
            }
            if (/INSERT INTO tasks \((?:business_context, )?title, description, date, priority, assigned_to, owner, owner_user_id, created_by,/i.test(text)) {
                const offset = /^INSERT INTO tasks \(business_context,/i.test(text.trim()) ? 1 : 0;
                const task = {
                    id: hrState.nextTaskId++,
                    business_context: offset ? params[0] : 'event_genix',
                    title: params[offset + 0],
                    description: params[offset + 1],
                    date: params[offset + 2],
                    priority: params[offset + 3],
                    assigned_to: params[offset + 4],
                    owner: params[offset + 5],
                    owner_user_id: params[offset + 6],
                    created_by: params[offset + 7],
                    task_type: params[offset + 8],
                    deadline: params[offset + 9],
                    source_type: params[offset + 14],
                    source_id: params[offset + 15],
                    category: params[offset + 16],
                    checklist_template_key: params[offset + 18] || null,
                    related_entity_type: params[offset + 39] || null,
                    related_entity_id: params[offset + 40] || null,
                    source_module: params[offset + 41] || null,
                    control_meta: params[offset + 43] ? JSON.parse(params[offset + 43]) : {},
                    created_by_user_id: params[offset + 44] || null,
                    status: 'todo',
                    workflow_state: params[offset + 32] || 'todo',
                    version: 1,
                    created_at: '2099-06-06T12:00:00Z'
                };
                hrState.tasks.push(task);
                return {
                    rows: [task]
                };
            }
            if (/INSERT INTO task_logs \(task_id, action, old_value, new_value, actor\)/i.test(text)) {
                return { rows: [], rowCount: 1 };
            }
            if (/SELECT id FROM users WHERE id = \$1 AND is_active = true AND users\.role = ANY\(\$2::text\[\]\)/i.test(text)) {
                return { rows: params[0] === 2 ? [{ id: 2 }] : [] };
            }
            if (/^SELECT archived_at FROM leads WHERE id = \$1 AND COALESCE\(business_context, 'event_genix'\) = \$2$/i.test(text)) {
                const stored = hrState.bookingLeads.get(Number(params[0]));
                if (stored && stored.business_context !== params[1]) return { rows: [] };
                return { rows: [{ archived_at: stored?.archived_at ?? null }] };
            }
            if (/SELECT \* FROM leads WHERE id = \$1 AND COALESCE\(business_context, 'event_genix'\) = \$2 FOR UPDATE/i.test(text)) {
                const stored = hrState.bookingLeads.get(Number(params[0]));
                if (stored) return { rows: stored.business_context === params[1] ? [{ ...stored }] : [], rowCount: stored.business_context === params[1] ? 1 : 0 };
                if (params[1] !== 'event_genix' || ![501, 502, 503, 504, 505, 506, 507, 508].includes(Number(params[0]))) {
                    return { rows: [], rowCount: 0 };
                }
                if ([504, 507].includes(Number(params[0]))) {
                    const err = new Error('canceling statement due to lock timeout');
                    err.code = '55P03';
                    throw err;
                }
                return {
                    rows: [{
                        id: params[0],
                        business_context: params[1] || 'event_genix',
                        client_name: 'Lead Smoke',
                        phone: '+380000000009',
                        instagram: 'lead_smoke',
                        source: 'instagram',
                        source_channel: 'instagram',
                        assigned_to: null,
                        status: 'new',
                        pipeline_stage: 'new',
                        lead_type: 'quality',
                        lost_reason: null,
                        children_count: 3,
                        child_age: null,
                        celebrants: [
                            { name: 'Anna', age: 8, birthday: '2018-01-01' },
                            { name: 'Bohdan', age: 6 },
                            { name: 'Sofia', birthday: '2020-03-04' }
                        ],
                        notes: 'Lead note',
                        created_at: '2099-05-01T10:00:00Z',
                        updated_at: '2099-05-02T10:00:00Z'
                    }]
                };
            }
            if (/SELECT id, pipeline_stage, status(?:, updated_at)?\s+FROM leads\s+WHERE id = \$1(?:\s+AND COALESCE\(business_context, 'event_genix'\) = \$2)?\s+FOR UPDATE/i.test(text)) {
                if (Number(params[0]) === 504) {
                    const err = new Error('canceling statement due to lock timeout');
                    err.code = '55P03';
                    throw err;
                }
                return { rows: [{ id: params[0], pipeline_stage: 'new', status: 'new', updated_at: '2099-05-02T10:00:00.000Z' }] };
            }
            if (/WITH ordered\(id, position\) AS/i.test(text) && /SET kanban_position = ordered\.position/i.test(text)) {
                if ((params || []).some(value => Number(value) === 506)) {
                    const err = new Error('canceling statement due to lock timeout');
                    err.code = '55P03';
                    throw err;
                }
                return { rows: [], rowCount: 1 };
            }
            if (/UPDATE leads SET .* WHERE id = \$\d+(?: AND COALESCE\(business_context, 'event_genix'\) = \$\d+)? RETURNING \*/i.test(text)) {
                const paramFor = column => {
                    const match = text.match(new RegExp(`${column} = \\$(\\d+)`, 'i'));
                    return match ? params[Number(match[1]) - 1] : undefined;
                };
                const whereParamFor = pattern => {
                    const match = text.match(pattern);
                    return match ? params[Number(match[1]) - 1] : undefined;
                };
                const updateId = whereParamFor(/WHERE id = \$(\d+)/i) || params[params.length - 2] || params[params.length - 1];
                const updateBusinessContext = whereParamFor(/COALESCE\(business_context, 'event_genix'\) = \$(\d+)/i) || params[params.length - 1] || 'event_genix';
                const storedLead = hrState.bookingLeads.get(Number(updateId));
                const seededLeadExists = updateBusinessContext === 'event_genix' && [501, 502, 503, 504, 505, 506, 507, 508].includes(Number(updateId));
                if (!seededLeadExists && storedLead?.business_context !== updateBusinessContext) {
                    return { rows: [], rowCount: 0 };
                }
                const row = {
                    id: updateId,
                    business_context: updateBusinessContext,
                    client_name: 'Lead Smoke',
                    phone: '+380000000009',
                    instagram: 'lead_smoke',
                    source: 'instagram',
                    source_channel: 'instagram',
                    assigned_to: null,
                    status: 'new',
                    pipeline_stage: 'new',
                    lead_type: 'quality',
                    lost_reason: null,
                    children_count: 3,
                    child_age: null,
                    celebrants: [
                        { name: 'Anna', age: 8, birthday: '2018-01-01' },
                        { name: 'Bohdan', age: 6 },
                        { name: 'Sofia', birthday: '2020-03-04' }
                    ],
                    notes: 'Lead note',
                    created_at: '2099-05-01T10:00:00Z',
                    updated_at: '2099-05-02T10:00:00Z'
                };
                if (Number(row.id) === 508) {
                    row.children_count = 2;
                    row.child_age = null;
                    row.celebrants = [];
                }
                const assignedTo = paramFor('assigned_to');
                const pipelineStage = paramFor('pipeline_stage');
                const status = paramFor('status');
                const leadType = paramFor('lead_type');
                const previousLeadType = queries.slice(0, -1).reverse().map(query => {
                    if (!/UPDATE leads SET/i.test(query.text) || !/lead_type = \$\d+/i.test(query.text)) return undefined;
                    const queryIdMatch = query.text.match(/WHERE id = \$(\d+)/i);
                    const queryId = queryIdMatch ? query.params[Number(queryIdMatch[1]) - 1] : undefined;
                    if (String(queryId) !== String(updateId)) return undefined;
                    const leadTypeMatch = query.text.match(/lead_type = \$(\d+)/i);
                    return leadTypeMatch ? query.params[Number(leadTypeMatch[1]) - 1] : undefined;
                }).find(value => value !== undefined);
                const lostReason = paramFor('lost_reason');
                if (assignedTo !== undefined) row.assigned_to = assignedTo;
                if (pipelineStage !== undefined) row.pipeline_stage = pipelineStage;
                if (status !== undefined) row.status = status;
                if (leadType !== undefined) row.lead_type = leadType;
                else if (previousLeadType !== undefined) row.lead_type = previousLeadType;
                if (lostReason !== undefined) row.lost_reason = lostReason;
                lastLeadWrite.set(Number(row.id), { ...row });
                return {
                    rows: [row], rowCount: 1
                };
            }
            if (/INSERT INTO lead_interactions \(lead_id, user_id, type, summary, details, created_at\)/i.test(text)) {
                if (String(params[0]) === '501' && String(params[2] || '').includes('new -> lost')) {
                    throw new Error('route smoke interaction insert failure');
                }
                if (String(params[0]) === '503' && String(params[3] || '').includes('leads.collaboration_task')) {
                    throw new Error('route smoke collaboration audit insert failure');
                }
                return { rows: [], rowCount: 1 };
            }
            if (/^UPDATE leads SET booking_id = CASE WHEN \(leads\.booking_id IS NULL OR EXISTS/i.test(text)
                && /WHERE id = \$16 AND COALESCE\(business_context, 'event_genix'\) = \$17$/i.test(text)) {
                const row = hrState.bookingLeads.get(Number(params[15]));
                if (!row || row.business_context !== params[16]) return { rows: [], rowCount: 0 };
                row.booking_id ??= params[0];
                row.program_id ??= params[8];
                return { rows: [], rowCount: 1 };
            }
            if (/FROM customers WHERE lead_id = \$1 AND COALESCE\(business_context, 'event_genix'\) = \$2 ORDER BY updated_at DESC NULLS LAST, id DESC LIMIT 1/i.test(text)) {
                return { rows: [] };
            }
            if (/FROM lead_customer_links lcl\s+JOIN customers c ON c\.id = lcl\.customer_id/i.test(text)) {
                return { rows: [] };
            }
            if (/FROM customers WHERE COALESCE\(business_context, 'event_genix'\) = \$1 AND \(/i.test(text) && /regexp_replace\(COALESCE\(phone, ''\)/i.test(text)) {
                return { rows: [] };
            }
            if (/INSERT INTO customers \(business_context, name, phone, instagram, child_name, source, notes, lead_id, social_identities\)/i.test(text)) {
                if (Number(params[7]) === 505) {
                    const err = new Error('route smoke customer sync failure');
                    err.code = '55P03';
                    throw err;
                }
                return {
                    rows: [{
                        id: Number(params[7]) === 508 ? 8708 : 8701,
                        business_context: params[0],
                        name: params[1],
                        phone: params[2],
                        instagram: params[3],
                        child_name: params[4],
                        source: params[5],
                        notes: params[6],
                        lead_id: params[7],
                        social_identities: params[8] ? JSON.parse(params[8]) : [],
                        created_at: '2099-05-02T10:05:00Z',
                        updated_at: '2099-05-02T10:05:00Z'
                    }]
                };
            }
            if (/INSERT INTO lead_customer_links \(business_context, lead_id, customer_id, link_type, source, metadata, created_by, updated_at\)/i.test(text)) {
                return {
                    rows: [{
                        id: 9901,
                        business_context: params[0],
                        lead_id: params[1],
                        customer_id: params[2],
                        link_type: params[3],
                        source: params[4],
                        metadata: params[5] ? JSON.parse(params[5]) : {},
                        created_by: params[6] || null,
                        created_at: '2099-05-02T10:05:00Z',
                        updated_at: '2099-05-02T10:05:00Z'
                    }],
                    rowCount: 1
                };
            }
            if (/INSERT INTO lead_customer_links \(business_context, lead_id, customer_id, link_type, source, metadata, updated_at\)/i.test(text)) {
                if (/^WITH scoped_parents AS/i.test(text)) {
                    const lead = hrState.bookingLeads.get(Number(params[1]));
                    const customer = hrState.customers.find(row => Number(row.id) === Number(params[2])
                        && (row.business_context || 'event_genix') === params[0]);
                    const primaryLead = customer?.lead_id ? hrState.bookingLeads.get(Number(customer.lead_id)) : null;
                    if (!lead || lead.business_context !== params[0] || !customer
                        || (customer.lead_id && (!primaryLead || primaryLead.business_context !== params[0]))) {
                        return { rows: [], rowCount: 0 };
                    }
                }
                return {
                    rows: [{
                        id: 9902,
                        business_context: params[0],
                        lead_id: params[1],
                        customer_id: params[2],
                        link_type: 'booking_customer',
                        source: params[3],
                        metadata: params[4] ? JSON.parse(params[4]) : {},
                        created_by: null,
                        created_at: '2099-05-02T10:05:00Z',
                        updated_at: '2099-05-02T10:05:00Z'
                    }],
                    rowCount: 1
                };
            }
            if (/SELECT id FROM customers[\s\S]*FOR NO KEY UPDATE/i.test(text)) return { rows: [{ id: params[0] }], rowCount: 1 };
            if (/FROM customer_child_removals/i.test(text)) return { rows: [], rowCount: 0 };
            if (/DELETE FROM customer_children[\s\S]*AND source_kind = \$3[\s\S]*AND lead_id = \$4/i.test(text)) {
                hrState.customerChildren = hrState.customerChildren.filter(row =>
                    !(Number(row.customer_id) === Number(params[0])
                        && (row.business_context || 'event_genix') === (params[1] || 'event_genix')
                        && row.source_kind === params[2]
                        && Number(row.lead_id) === Number(params[3]))
                );
                return { rows: [], rowCount: 1 };
            }
            if (/INSERT INTO customer_children/i.test(text)) {
                const row = {
                    id: hrState.nextCustomerChildId++,
                    business_context: params[0],
                    customer_id: params[1],
                    lead_id: params[2],
                    booking_id: params[3],
                    name: params[4],
                    birthday: params[5],
                    age_snapshot: params[6],
                    note: params[7],
                    source_kind: params[8],
                    source_payload: params[9] ? JSON.parse(params[9]) : {},
                    sort_order: params[10],
                    created_at: '2099-05-02T10:05:00Z',
                    updated_at: '2099-05-02T10:05:00Z'
                };
                hrState.customerChildren.push(row);
                return { rows: [], rowCount: 1 };
            }
            if (/UPDATE customer_children\s+SET name = \$4/i.test(text)) {
                const row = hrState.customerChildren.find(item => Number(item.id) === Number(params[0])
                    && Number(item.customer_id) === Number(params[1])
                    && (item.business_context || 'event_genix') === params[2]);
                if (row) {
                    Object.assign(row, {
                        name: params[3], birthday: params[4], age_snapshot: params[5], note: params[6],
                        source_payload: JSON.parse(params[7]), sort_order: params[8]
                    });
                }
                return { rows: [], rowCount: row ? 1 : 0 };
            }
            if (/FROM customer_children/i.test(text)) {
                const rows = hrState.customerChildren
                    .filter(row => Number(row.customer_id) === Number(params[0]))
                    .filter(row => (row.business_context || 'event_genix') === (params[1] || 'event_genix'))
                    .slice()
                    .sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id));
                return { rows, rowCount: rows.length };
            }
            if (/UPDATE customers\s+SET child_name = CASE/i.test(text)) {
                return {
                    rows: [{
                        id: params[1],
                        business_context: params[2] || 'event_genix',
                        name: 'Lead Smoke',
                        phone: '+380000000009',
                        instagram: 'lead_smoke',
                        child_name: params[0],
                        source: 'instagram',
                        notes: 'Lead note',
                        lead_id: params[3],
                        social_identities: [],
                        created_at: '2099-05-02T10:05:00Z',
                        updated_at: '2099-05-02T10:05:00Z'
                    }],
                    rowCount: 1
                };
            }
            if (/SELECT \* FROM packages WHERE is_active = true/i.test(text)) {
                return {
                    rows: [
                        { id: 1, code: 'demo', name: 'Demo', is_active: true, sort_order: 1 }
                    ]
                };
            }
            if (/SELECT tag, COUNT\(\*\) as count FROM design_tags GROUP BY tag ORDER BY count DESC, tag ASC/i.test(text)) {
                return { rows: [] };
            }
            if (/FROM design_tags dt\s+JOIN designs d ON d\.id = dt\.design_id\s+WHERE d\.business_context = \$1/i.test(text)) {
                return { rows: [] };
            }
            if (/FROM costumes c LEFT JOIN staff s ON s\.id = c\.assigned_to ORDER BY c\.name/i.test(text)) {
                return {
                    rows: [{
                        id: 301,
                        name: 'Пірат Джек',
                        category: 'піратський',
                        size: 'M',
                        condition: 'good',
                        assigned_to: null,
                        assigned_name: null,
                        notes: null
                    }]
                };
            }
            if (/INSERT INTO costumes \(name, category, size, condition, assigned_to, assigned_at, notes\)/i.test(text)) {
                return {
                    rows: [{
                        id: 302,
                        name: params[0],
                        category: params[1],
                        size: params[2],
                        condition: params[3],
                        assigned_to: params[4],
                        assigned_at: params[5],
                        notes: params[6]
                    }]
                };
            }
            if (/SELECT id FROM job_vacancies WHERE id = \$1 AND business_context = \$2/i.test(text)) {
                const vacancy = hrState.jobVacancies.get(Number(params[0]));
                return { rows: vacancy?.business_context === params[1] ? [{ id: vacancy.id }] : [] };
            }
            if (/SELECT a\.id FROM job_applications a JOIN job_vacancies v ON v\.id = a\.vacancy_id WHERE a\.id = \$1 AND v\.business_context = \$2/i.test(text)) {
                const id = Number(params[0]);
                const application = hrState.jobApplications.get(id) || ([701, 702].includes(id) ? { vacancy_id: 55 } : null);
                const vacancy = hrState.jobVacancies.get(application?.vacancy_id);
                const fileMatches = params.length === 2 || (id === 701 && Number(params[2]) === 801);
                return { rows: vacancy?.business_context === params[1] && fileMatches ? [{ id }] : [] };
            }
            if (/SELECT a\.\*, v\.role_type AS vacancy_role_type, v\.title AS vacancy_title, v\.department AS vacancy_department, v\.target_hires AS vacancy_target_hires, a\.interview_date::date::text AS interview_day FROM job_applications a JOIN job_vacancies v ON v\.id = a\.vacancy_id WHERE a\.vacancy_id=\$1/i.test(text)) {
                const rows = Array.from(hrState.jobApplications.values())
                    .filter(row => Number(row.vacancy_id) === Number(params[0]))
                    .map(row => {
                        const vacancy = hrState.jobVacancies.get(Number(row.vacancy_id)) || {};
                        return { ...row, vacancy_role_type: vacancy.role_type, vacancy_title: vacancy.title, vacancy_department: vacancy.department, vacancy_target_hires: vacancy.target_hires ?? null,
                            interview_day: row.interview_date?.slice(0, 10) ?? null };
                    });
                if (Number(params[0]) === 55) rows.push({
                    id: 701,
                    interview_date: '2026-07-16 11:00:00',
                    interview_day: '2026-07-16',
                    vacancy_id: 55,
                    name: 'РђРЅРЅР° РљР°РЅРґРёРґР°С‚',
                    phone: '+380501112233',
                    telegram_username: 'anna_hr',
                    status: 'new',
                    raw_application_text: 'РџР°СЃС‚РµРґ CV',
                    experience: 'РђРЅС–РјР°С†С–СЏ',
                    interview_notes: 'Р”РѕРґР°С‚Рё С‚РµСЃС‚',
                    vacancy_role_type: 'animator',
                    vacancy_title: 'Аніматор',
                    vacancy_department: 'animators',
                    vacancy_target_hires: null
                });
                return { rows };
            }
            if (/SELECT \* FROM job_vacancies WHERE id = \$1 FOR UPDATE/i.test(text)) {
                const vacancy = hrState.jobVacancies.get(Number(params[0]));
                return { rows: vacancy ? [{ ...vacancy }] : [], rowCount: vacancy ? 1 : 0 };
            }
            if (/SELECT COUNT\(\*\)::int AS hired_count FROM job_applications WHERE vacancy_id = \$1 AND status = 'hired' AND staff_id IS NOT NULL/i.test(text)) {
                const hiredCount = Array.from(hrState.jobApplications.values())
                    .filter(row => Number(row.vacancy_id) === Number(params[0]) && row.status === 'hired' && row.staff_id != null)
                    .length;
                return { rows: [{ hired_count: hiredCount }], rowCount: 1 };
            }
            if (/UPDATE job_vacancies SET .+ WHERE id=\$\d+ RETURNING \*/i.test(text)) {
                const idParam = Number(text.match(/WHERE id=\$(\d+) RETURNING \*/i)?.[1]);
                const vacancyId = Number(params[idParam - 1]);
                const vacancy = hrState.jobVacancies.get(vacancyId);
                if (!vacancy) return { rows: [], rowCount: 0 };
                for (const match of text.matchAll(/\b([a-z_]+)=\$(\d+)/gi)) {
                    vacancy[match[1]] = params[Number(match[2]) - 1];
                }
                if (/closed_at=NOW\(\)/i.test(text)) vacancy.closed_at = '2099-06-06T14:00:00Z';
                return { rows: [{ ...vacancy }], rowCount: 1 };
            }
            if (/SELECT a\.\*, a\.birth_date::text AS application_birth_date, v\.role_type, v\.department AS vacancy_department, v\.title AS vac_title, v\.status AS vacancy_status, v\.target_hires FROM job_applications a JOIN job_vacancies v ON v\.id = a\.vacancy_id WHERE a\.id=\$1 FOR UPDATE OF a, v/i.test(text)) {
                const application = hrState.jobApplications.get(Number(params[0]));
                if (!application) return { rows: [] };
                const vacancy = hrState.jobVacancies.get(Number(application.vacancy_id));
                return { rows: [{ ...application, application_birth_date: application.birth_date ?? null, role_type: vacancy.role_type, vacancy_department: vacancy.department, vac_title: vacancy.title, vacancy_status: vacancy.status, target_hires: vacancy.target_hires ?? null }] };
            }
            if (/SELECT id, key, title, department, short_info, responsibilities, checklist,[\s\S]+FROM hr_professions[\s\S]+ORDER BY is_active DESC, sort_order ASC, title ASC/i.test(text)) {
                return {
                    rows: Array.from(hrState.hrProfessions.values()).map((row, index) => ({
                        id: row.id || 200 + index,
                        department: row.department || 'Operations',
                        short_info: row.short_info || `${row.title} workspace`,
                        responsibilities: row.responsibilities || [],
                        color: row.color || '#10b981',
                        structure_node_id: row.key === 'animator' ? 'director' : null,
                        sort_order: index + 1,
                        ...row
                    }))
                };
            }
            if (/WITH profession_assignments AS/i.test(text)) {
                return { rows: [
                    { profession_key: 'animator', staff_id: 45, staff_name: 'HR Onboarding Newbie', department: 'Operations', is_active: true, is_primary: true, explicit_hourly_rate: 175, fallback_hourly_rate: 140, rate_unit: 'hour', assignment_status: 'active', admission_status: 'approved', internship_status: 'none', company_structure_node_id: 'director' },
                    { profession_key: 'animator', staff_id: 46, staff_name: 'Dismissed HR Reactivation', department: 'Operations', is_active: false, is_primary: true, explicit_hourly_rate: null, fallback_hourly_rate: 100, rate_unit: 'hour', assignment_status: 'inactive', admission_status: 'approved', internship_status: 'completed', company_structure_node_id: null },
                    { profession_key: 'barista', staff_id: 45, staff_name: 'HR Onboarding Newbie', department: 'Operations', is_active: true, is_primary: false, explicit_hourly_rate: 150, fallback_hourly_rate: 140, rate_unit: 'hour', assignment_status: 'active', admission_status: 'pending', internship_status: 'in_progress', company_structure_node_id: 'director' }
                ] };
            }
            if (/FROM staff_shift_preferences[\s\S]+ORDER BY profession_key, staff_id, day_type/i.test(text)) {
                return { rows: [{ staff_id: 45, profession_key: 'animator', day_type: 'weekday', start_time: '10:00', end_time: '18:00' }] };
            }
            if (/FROM hr_staff_profession_checklist_progress progress[\s\S]+GROUP BY progress\.profession_key/i.test(text)) {
                return { rows: [{
                    profession_key: 'animator',
                    active_progress_records: 2,
                    active_completed_records: 1,
                    active_staff_with_progress: 1,
                    historical_progress_records: 3,
                    historical_completed_records: 2,
                    archived_progress_records: 1,
                    orphaned_progress_records: 0
                }] };
            }
            if (/FROM training_courses[\s\S]+WHERE profession_key IS NOT NULL[\s\S]+GROUP BY profession_key/i.test(text)) {
                return { rows: [{ profession_key: 'animator', course_count: 2, active_course_count: 1 }] };
            }
            if (/SELECT key, title FROM hr_professions WHERE key = \$1 AND is_active = true LIMIT 1/i.test(text)) {
                const profession = hrState.hrProfessions.get(String(params[0]));
                return { rows: profession?.is_active === false || !profession ? [] : [{ key: profession.key, title: profession.title }] };
            }
            if (/SELECT id, name, department, position, role_type, COALESCE\(secondary_professions, '\[\]'::jsonb\) AS secondary_professions, is_active FROM staff WHERE id = \$1 FOR UPDATE/i.test(text)) {
                const staff = hrState.staff.get(Number(params[0]));
                return { rows: staff ? [{ ...staff, secondary_professions: staff.secondary_professions || [] }] : [] };
            }
            if (/UPDATE staff SET secondary_professions = \$2::jsonb WHERE id = \$1/i.test(text)) {
                const staff = hrState.staff.get(Number(params[0]));
                if (staff) staff.secondary_professions = JSON.parse(params[1]);
                return { rows: [], rowCount: staff ? 1 : 0 };
            }
            if (/SELECT sra\.\*, hp\.title AS profession_title, ps\.title AS payroll_scheme_title, ps\.scheme_type AS payroll_scheme_type FROM staff_role_assignments sra/i.test(text)) {
                const rows = Array.from(hrState.staffRoleAssignments.values())
                    .filter(row => Number(row.staff_id) === Number(params[0]))
                    .map((row, index) => ({ ...row, id: row.id || index + 1, profession_title: hrState.hrProfessions.get(row.profession_key)?.title || row.profession_key }));
                return { rows };
            }
            if (/DELETE FROM staff_role_assignments WHERE staff_id = \$1/i.test(text)) {
                Array.from(hrState.staffRoleAssignments.keys()).forEach(key => {
                    if (key.startsWith(`${Number(params[0])}:`)) hrState.staffRoleAssignments.delete(key);
                });
                return { rows: [], rowCount: 1 };
            }
            if (/INSERT INTO staff_role_assignments/i.test(text)) {
                const row = {
                    id: hrState.staffRoleAssignments.size + 1,
                    staff_id: Number(params[0]),
                    profession_key: String(params[1]),
                    is_primary: params[2] === true,
                    status: params[3],
                    admission_status: params[4],
                    internship_status: params[5],
                    hourly_rate: params[6],
                    payroll_scheme_id: params[7],
                    notes: params[8]
                };
                hrState.staffRoleAssignments.set(`${row.staff_id}:${row.profession_key}`, row);
                return { rows: [row], rowCount: 1 };
            }
            if (/INSERT INTO staff \(name, department, position, phone, role_type, secondary_professions, hire_date,/i.test(text)) {
                const id = hrState.nextStaffId++;
                const row = {
                    id,
                    name: params[0],
                    department: params[1],
                    position: params[2],
                    phone: params[3],
                    role_type: params[4],
                    secondary_professions: [],
                    is_active: true
                };
                hrState.staff.set(id, row);
                return { rows: [row], rowCount: 1 };
            }
            if (/UPDATE job_applications SET status = 'hired', staff_id = \$2, profession_key = \$3, onboarding_progress_id = \$4,/i.test(text)) {
                const row = hrState.jobApplications.get(Number(params[0]));
                if (row) Object.assign(row, { status: 'hired', staff_id: Number(params[1]), profession_key: params[2], onboarding_progress_id: params[3] || null, hired_by: params[4] });
                return { rows: [], rowCount: row ? 1 : 0 };
            }
            if (/UPDATE job_vacancies SET status = 'filled', closed_at = NOW\(\) WHERE id = \$1/i.test(text)) {
                const row = hrState.jobVacancies.get(Number(params[0]));
                if (row) row.status = 'filled';
                return { rows: [], rowCount: row ? 1 : 0 };
            }
            if (/SELECT a\.id, a\.vacancy_id, a\.status, a\.profession_key, a\.hired_at, a\.hired_by, v\.title AS vacancy_title FROM job_applications a JOIN job_vacancies v ON v\.id = a\.vacancy_id WHERE a\.staff_id = \$1/i.test(text)) {
                const application = Array.from(hrState.jobApplications.values()).find(row => Number(row.staff_id) === Number(params[0]));
                const vacancy = application ? hrState.jobVacancies.get(Number(application.vacancy_id)) : null;
                return { rows: application ? [{ ...application, vacancy_title: vacancy?.title || null }] : [] };
            }
            if (/SELECT \* FROM job_applications WHERE vacancy_id=\$1 ORDER BY created_at DESC/i.test(text)) {
                return {
                    rows: [{
                        id: 701,
                        vacancy_id: Number(params[0]),
                        name: 'РђРЅРЅР° РљР°РЅРґРёРґР°С‚',
                        phone: '+380501112233',
                        telegram_username: 'anna_hr',
                        status: 'new',
                        raw_application_text: 'РџР°СЃС‚РµРґ CV',
                        experience: 'РђРЅС–РјР°С†С–СЏ',
                        interview_notes: 'Р”РѕРґР°С‚Рё С‚РµСЃС‚'
                    }]
                };
            }
            if (/FROM job_application_resume_files WHERE application_id = ANY\(\$1::int\[\]\)/i.test(text)) {
                return {
                    rows: [{
                        id: 801,
                        application_id: 701,
                        original_name: 'anna-resume.txt',
                        mime_type: 'text/plain',
                        file_ext: '.txt',
                        file_size: 42,
                        extracted_text: 'РўРµРєСЃС‚ СЂРµР·СЋРјРµ',
                        extraction_status: 'extracted',
                        extraction_note: 'РўРµРєСЃС‚ С–РјРїРѕСЂС‚РѕРІР°РЅРѕ',
                        uploaded_by: 'route-smoke',
                        created_at: '2099-05-02T12:00:00Z'
                    }]
                };
            }
            if (/INSERT INTO job_applications/i.test(text)) {
                return {
                    rows: [{
                        id: 702,
                        vacancy_id: params[0],
                        name: params[1],
                        phone: params[2],
                        telegram_username: params[3],
                        source: params[5],
                        status: 'new',
                        raw_application_text: params[15]
                    }]
                };
            }
            if (/SELECT id, raw_application_text, cv_url FROM job_applications WHERE id=\$1 LIMIT 1/i.test(text)) {
                return { rows: [{ id: params[0], raw_application_text: null, cv_url: null }] };
            }
            if (/SELECT id FROM job_applications WHERE id=\$1 LIMIT 1/i.test(text)) {
                return { rows: [{ id: params[0] }] };
            }
            if (/INSERT INTO job_application_resume_files/i.test(text)) {
                return {
                    rows: [{
                        id: 802,
                        application_id: params[0],
                        original_name: params[1],
                        mime_type: params[2],
                        file_ext: params[3],
                        file_size: params[4],
                        extracted_text: params[6],
                        extraction_status: params[7],
                        extraction_note: params[8],
                        uploaded_by: params[9],
                        created_at: '2099-05-02T12:05:00Z'
                    }]
                };
            }
            if (/UPDATE job_applications SET raw_application_text = CASE/i.test(text)) {
                return { rows: [], rowCount: 1 };
            }
            if (/FROM job_application_resume_files WHERE id=\$1 AND application_id=\$2/i.test(text)) {
                return {
                    rows: [{
                        id: params[0],
                        application_id: params[1],
                        original_name: 'anna-resume.txt',
                        mime_type: 'text/plain',
                        file_size: 18,
                        file_data: Buffer.from('resume text content', 'utf8')
                    }]
                };
            }
            if (/SELECT value FROM settings WHERE key = 'hr_company_structure'/i.test(text)) {
                return {
                    rows: [{
                        value: JSON.stringify({
                            schemaVersion: 1,
                            structure: 'Saved structure notes',
                            instructions: 'Saved HR instructions',
                            nodes: [
                                {
                                    id: 'director',
                                    title: 'Директор',
                                    description: 'Root node',
                                    tone: 'gold',
                                    lane: 'root',
                                    parentId: null,
                                    order: 1,
                                    meta: 'center'
                                }
                            ],
                            updatedBy: 'hr_editor',
                            updatedAt: '2099-05-02T12:00:00Z'
                        })
                    }]
                };
            }
            if (/SELECT value FROM settings WHERE key = 'telegram_chat_id'/i.test(text)) {
                return { rows: [], rowCount: 0 };
            }
            if (/INSERT INTO settings \(key, value\) VALUES \('hr_company_structure', \$1\)/i.test(text)) {
                return { rows: [], rowCount: 1 };
            }
            if (/UPDATE staff SET company_structure_node_id = NULL/i.test(text)) {
                return { rows: [], rowCount: 0 };
            }
            if (/UPDATE hr_professions SET structure_node_id = NULL, updated_at = NOW\(\)/i.test(text)) {
                return { rows: [], rowCount: 0 };
            }
            if (/INSERT INTO hr_audit_log \(action, staff_id, performed_by, details, ip_address\)/i.test(text)) {
                return { rows: [], rowCount: 1 };
            }
            if (/FROM announcements/i.test(text) && /total_plays/i.test(text)) {
                return { rows: [{ active: 0, draft: 0, scheduled: 0, total_plays: 0 }] };
            }
            if (/FROM playlists/i.test(text) && /COUNT\(\*\)::int AS total/i.test(text)) {
                return { rows: [{ active: 0, total: 0 }] };
            }
            if (/FROM music_log WHERE action='play' AND created_at>CURRENT_DATE/i.test(text)) {
                return { rows: [{ plays_today: 0 }] };
            }
            if (/SELECT \* FROM accountants ORDER BY is_on_duty DESC, name/i.test(text)) {
                return { rows: [] };
            }
            if (/FROM bookings b LEFT JOIN products p ON p\.id = NULLIF\(b\.program_id, ''\)/i.test(text) && /GROUP BY 1, 2, 3, 4, 5/i.test(text)) {
                return {
                    rows: [
                        {
                            program_key: 'pinata_1',
                            program_id: 'pinata_1',
                            code: 'PIN',
                            name: 'Піньята',
                            category: 'pinata',
                            count: 1,
                            revenue: 1500,
                            paid_amount: 1500,
                            unpaid_amount: 0,
                            avg_price: 1500
                        },
                        {
                            program_key: 'quest_1',
                            program_id: 'quest_1',
                            code: 'Q1',
                            name: 'Квест',
                            category: 'quest',
                            count: 1,
                            revenue: 2200,
                            paid_amount: 1200,
                            unpaid_amount: 1000,
                            avg_price: 2200
                        }
                    ]
                };
            }
            if (/SELECT b\.id, b\.date, b\.time/i.test(text) && /FROM bookings b LEFT JOIN products p ON p\.id = NULLIF\(b\.program_id, ''\)/i.test(text)) {
                return {
                    rows: [
                        {
                            id: 'B1',
                            date: '2099-05-02',
                            time: '12:00',
                            program_key: 'pinata_1',
                            program_id: 'pinata_1',
                            code: 'PIN',
                            name: 'Піньята',
                            category: 'pinata',
                            group_name: 'Свято',
                            customer_name: 'Олена',
                            customer_phone: '+380000000001',
                            room: 'Зал 1',
                            kids_count: 10,
                            price: 1500,
                            paid_amount: 1500,
                            unpaid_amount: 0,
                            payment_status: 'paid',
                            payment_method: 'cash',
                            created_by: 'manager'
                        },
                        {
                            id: 'B2',
                            date: '2099-05-03',
                            time: '14:00',
                            program_key: 'quest_1',
                            program_id: 'quest_1',
                            code: 'Q1',
                            name: 'Квест',
                            category: 'quest',
                            group_name: '',
                            customer_name: 'Ірина',
                            customer_phone: '+380000000002',
                            room: 'Зал 2',
                            kids_count: 8,
                            price: 2200,
                            paid_amount: 1200,
                            unpaid_amount: 1000,
                            payment_status: 'partial',
                            payment_method: 'card',
                            created_by: 'manager'
                        }
                    ]
                };
            }
            // Empty aggregate fixtures retain the exact QA exclusion in captured SQL.
            const bookingAggregateText = text.replace(`WHERE ${FINANCE_QA_BOOKING_FILTER} AND `, 'WHERE ');
            if (/FROM bookings(?: b)? WHERE (?:b\.)?date::date >= \$1::date AND (?:b\.)?date::date <= \$2::date/i.test(bookingAggregateText)) {
                return {
                    rows: [{
                        revenue: 0,
                        total: 0,
                        confirmed: 0,
                        preliminary: 0,
                        avg_check: 0
                    }]
                };
            }
            // Held bookings, received money and other income of a period (readMoneySummary).
            if (/^SELECT b\.date::date::text AS date, b\.date::date > .+ AS planned/i.test(text)
                || /\) received WHERE day >= \$1::date AND day <= \$2::date/i.test(text)
                || /FROM finance_transactions ft WHERE ft\.type = 'income' AND ft\.booking_id IS NULL AND ft\.certificate_id IS NULL/i.test(text)) {
                return { rows: [] };
            }
            if (/FROM finance_transactions WHERE date::date >= \$1::date AND date::date <= \$2::date/i.test(text)) {
                return {
                    rows: [{
                        income: 0,
                        expense: 0,
                        income_count: 0,
                        expense_count: 0
                    }]
                };
            }
            if (/FROM customers WHERE created_at::date >= \$1::date AND created_at::date <= \$2::date/i.test(text)) {
                return { rows: [{ new_customers: 0 }] };
            }
            if (/FROM hr_time_records WHERE record_date >= \$1 AND record_date <= \$2/i.test(text)) {
                return { rows: [{ total_minutes: 0, active_staff: 0 }] };
            }
            if (/SELECT COALESCE\(SUM\((?:b\.)?price\), 0\) as total FROM bookings(?: b)? WHERE (?:b\.)?date = \$1 AND (?:b\.)?status = 'confirmed'/i.test(bookingAggregateText)) {
                return { rows: [{ total: 0 }] };
            }
            if (/SELECT COALESCE\(SUM\((?:ft\.)?amount\), 0\) as total FROM finance_transactions(?: ft)? WHERE (?:ft\.)?date = \$1 AND (?:ft\.)?type = 'expense'/i.test(text)) {
                return { rows: [{ total: 0 }] };
            }
            if (/SELECT COUNT\(\*\) as count FROM bookings(?: b)? WHERE (?:b\.)?date = \$1 AND (?:(?:b\.)?status != 'cancelled'|LOWER\(COALESCE\(NULLIF\(BTRIM\(b\.status\), ''\), 'confirmed'\)\) != 'cancelled')/i.test(bookingAggregateText)) {
                return { rows: [{ count: 0 }] };
            }
            if (/FROM tasks t\s+WHERE COALESCE\(t\.status, 'todo'\) NOT IN \('done','archived','cancelled'\)\s+AND lower\(regexp_replace/i.test(text)) {
                if (params[0] === 'duplicate collaboration handoff') {
                    return {
                        rows: [{
                            id: 888,
                            title: 'Duplicate collaboration handoff',
                            status: 'todo',
                            priority: 'normal',
                            owner_user_id: 2,
                            source_type: 'lead',
                            source_id: '502'
                        }]
                    };
                }
                return { rows: [] };
            }
            if (/FROM price_rules\s+WHERE code = ANY\(\$1::text\[\]\)/i.test(text)) {
                const requested = new Set(params[0] || []);
                return {
                    rows: banquetTermsPriceRuleRows().filter(row => requested.has(row.code))
                };
            }
            if (/FROM banquet_deposits/i.test(text)) {
                const [businessContext, identityValue] = params;
                const byGroup = /banquet_group_id = \$2/i.test(text);
                const byGroupOrBooking = byGroup && /primary_booking_id = \$3/i.test(text);
                const statusRank = status => ({
                    accountant_verified: 0,
                    corrected: 1,
                    manager_reported: 2,
                    needs_booking_link: 3
                }[status] ?? 9);
                const rows = hrState.banquetDeposits
                    .filter(row => (row.business_context || 'event_genix') === (businessContext || 'event_genix'))
                    .filter(row => byGroupOrBooking
                        ? String(row.banquet_group_id) === String(params[1]) || String(row.primary_booking_id) === String(params[2])
                        : String(byGroup ? row.banquet_group_id : row.primary_booking_id) === String(identityValue))
                    .sort((a, b) =>
                        (byGroupOrBooking ? Number(String(a.banquet_group_id) !== String(params[1])) - Number(String(b.banquet_group_id) !== String(params[1])) : 0)
                        ||
                        statusRank(a.status) - statusRank(b.status)
                        || String(b.updated_at || '').localeCompare(String(a.updated_at || ''))
                        || Number(b.id || 0) - Number(a.id || 0)
                    );
                return { rows: rows.slice(0, 1).map(row => ({ ...row })), rowCount: rows.length ? 1 : 0 };
            }
            if (/to_regclass\('public\.payroll_reports'\)/i.test(text)
                && /to_regclass\('public\.payroll_installments'\)/i.test(text)
                && /to_regclass\('public\.payroll_payment_movements'\)/i.test(text)) {
                return {
                    rows: [{
                        reports_rel: null,
                        installments_rel: null,
                        movements_rel: null
                    }]
                };
            }

            throw new Error(`Unexpected route-smoke DB query: ${text}`);
        }
    };
}

function avatarPngBytes(label) {
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(label)]);
}

describe('route-level API safety smoke', () => {
    before(async () => {
        process.env.JWT_SECRET = TEST_JWT_SECRET;
        process.env.REPORT_BOT_API_KEY = TEST_REPORT_KEY;
        process.env.REPORT_WEBHOOK_SECRET = TEST_REPORT_SECRET;
        process.env.WEBHOOK_SECRET = TEST_TELEGRAM_SECRET;
        process.env.UNIVERSAL_WEBHOOK_TOKEN = TEST_UNIVERSAL_WEBHOOK_TOKEN;
        delete process.env.TELEGRAM_BOT_TOKEN;
        delete process.env.OPENAI_API_KEY;
        process.env.HR_VACANCY_AI_MODEL = 'route-smoke-mini';

        clearModules();
        queries = [];
        notifiedLeads = [];
        notifiedProductRequests = [];
        missingSchemaMigrations = new Set();
        missingSchemaColumns = new Set();

        const fakePool = createFakePool();
        installMock('../db', {
            pool: fakePool,
            query: fakePool.query.bind(fakePool),
            generateBookingNumber: fakePool.generateBookingNumber
        });
        // Keep legacy onboarding handler assertions isolated from the newer Park
        // membership guard. The real guard is tested by park-hr-onboarding-routes.
        const legacySurface = require('../services/legacyBusinessSurface');
        installMock('../services/legacyBusinessSurface', {
            ...legacySurface,
            requireLegacyBusinessSurface(surface, options) {
                const guard = legacySurface.requireLegacyBusinessSurface(surface, options);
                if (surface !== 'staff' || options?.parkHrOnboardingRead !== true) return guard;
                return (req, res, next) => {
                    if (routeSmokeOnboardingHandlerMode
                        && (req.path.startsWith('/onboarding')
                            || /^\/staff\/\d+\/onboarding-(?:assignment|processes)$/.test(req.path))) return next();
                    return guard(req, res, next);
                };
            }
        });
        installMock('../services/leadNotifier', {
            notifyNewLead: async lead => { notifiedLeads.push(lead); },
            notifyProductRequest: async productRequest => { notifiedProductRequests.push(productRequest); }
        });
        installMock('../services/chatService', {
            ensureDefaultMemberships: async () => {},
            getChannels: async () => [{ id: 1, name: 'General', unread: 0 }]
        });
        installMock('../services/websocket', {
            broadcast: () => {},
            broadcastBookingEvent: () => {},
            broadcastLineEvent: () => {},
            broadcastToChannel: () => {},
            sendToUser: () => {}
        });
        installMock('../services/chat-bot', { processMessage: async () => null });
        installMock('../services/guardian', {});
        installMock('../services/linkPreview', {});

        const { authenticateToken } = require('../middleware/auth');
        const { buildProfileAvatarBlobFallbackHandler } = require('../services/profileAvatarStorage');
        authToken = tokenFor('creator');

        const app = express();
        app.use(express.json());
        app.get('/uploads/profile-avatars/*', buildProfileAvatarBlobFallbackHandler(fakePool));
        app.get('/uploads/profile-avatars/*', (req, res) => res.status(404).json({ error: 'avatar-not-found' }));
        app.use('/api', apiAuthBoundary(authenticateToken));
        app.use('/api/auth', require('../routes/auth'));
        app.use('/api/bookings', require('../routes/bookings'));
        app.use('/api/banquets', require('../routes/banquets'));
        app.use('/api/leads', require('../routes/leads'));
        app.use('/api/packages', require('../routes/packages'));
        app.use('/api/tasks', require('../routes/tasks'));
        app.use('/api/users', require('../routes/users'));
        app.use('/api/designs', require('../routes/designs'));
        app.use('/api/art-director', require('../routes/art-director'));
        app.use('/api/warehouse', require('../routes/warehouse'));
        app.use('/api/hr', require('../routes/hr'));
        app.use('/api/music', require('../routes/music'));
        app.use('/api/reports', require('../routes/reports'));
        app.use('/api/dashboard', require('../routes/dashboard'));
        app.use('/api/analytics', require('../routes/analytics'));
        app.use('/api/chat-real', require('../routes/chat'));
        app.use('/api/report-bot', require('../routes/report-bot'));
        app.use('/api/telegram', require('../routes/telegram'));

        // Boundary-only chat smoke: the full chat router is DB/WebSocket heavy and
        // remains outside the fast baseline.
        app.get('/api/chat/channels', (req, res) => res.json({ ok: true, user: req.user.username }));

        // Match server.js ordering: generic /api settings routes come after
        // mounted feature routers so their auth wall does not catch public
        // feature endpoints first.
        app.use('/api', require('../routes/settings'));

        ({ server, baseUrl } = await listen(app));
    });

    beforeEach(() => {
        queries.length = 0;
        routeSmokeOnboardingHandlerMode = false;
        notifiedLeads.length = 0;
        notifiedProductRequests.length = 0;
        missingSchemaMigrations.clear();
        missingSchemaColumns.clear();
    });

    after(async () => {
        if (server) await close(server);
        for (const [key, value] of Object.entries(originalEnv)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        clearModules();
    });

    it('requires auth for banquet summary endpoint', async () => {
        const res = await request('GET', '/api/bookings/BK-SUMMARY/banquet-summary?businessContext=event_genix');

        assert.equal(res.status, 401);
    });

    it('serves booking details by id without falling through to date projection route', async () => {
        const res = await request(
            'GET',
            '/api/bookings/detail/BK-ACTIVITY?businessContext=event_genix',
            undefined,
            withAuth()
        );

        assert.equal(res.status, 200);
        assert.equal(res.data.success, true);
        assert.equal(res.data.booking.id, 'BK-ACTIVITY');
        assert.equal(res.data.booking.date, '2099-06-20');
        assert.equal(res.data.booking.programName, 'Face painting');
        assert.equal(res.data.booking.businessContext, 'event_genix');
        assert.ok(queries.some(q => /FROM bookings b\s+WHERE b\.id = \$1/i.test(q.text)));
        assert.equal(res.text.includes('Invalid date format'), false);
    });

    it('returns structured banquet summary rows with adults, linked activities, and zero deposit row', async () => {
        const res = await request(
            'GET',
            '/api/bookings/BK-SUMMARY/banquet-summary?businessContext=event_genix',
            undefined,
            withAuth()
        );

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.schemaVersion, 1);
        assert.equal(res.data.bookingId, 'BK-SUMMARY');
        assert.equal(res.data.businessContext, 'event_genix');
        assert.equal(res.data.counts.children, 8);
        assert.equal(res.data.counts.adults, 4);
        assert.equal(res.data.counts.guests, null);
        assert.equal(res.data.customer.name, 'Route Smoke Customer');
        assert.equal(res.data.celebrant.name, 'Mia');
        assert.equal(res.data.orderRows.some(row => row.type === 'activity' && row.bookingId === 'BK-ACTIVITY'), true);
        assert.equal(res.data.orderRows.filter(row => row.type === 'menu').length, 2);
        assert.equal(res.data.totals.currency, 'UAH');
        assert.equal(res.data.deposit.amount, null);
        assert.equal(res.data.finance.rows.find(row => row.key === 'deposit')?.amount, 0);
        assert.equal(res.data.warnings.some(warning => warning.code === 'deposit_not_specified'), false);
        assert.ok(queries.some(q => /FROM booking_banquet_links/i.test(q.text)));
        const writeQueries = queries.filter(q => /\bINSERT\s+INTO\b|\bUPDATE\b|\bDELETE\b/i.test(q.text));
        const dataWriteQueries = writeQueries.filter(q =>
            !/^UPDATE employee_profiles SET last_activity_at = NOW\(\) WHERE user_id = \$1$/i.test(q.text)
            && !/^UPDATE users SET last_seen_at = NOW\(\) WHERE id = \$1$/i.test(q.text)
        );
        assert.deepEqual(dataWriteQueries.map(q => q.text), []);
    });

    it('returns banquet summary from banquet group when groupId is supplied', async () => {
        const res = await request(
            'GET',
            '/api/bookings/BK-SUMMARY/banquet-summary?businessContext=event_genix&groupId=BQ-SMOKE',
            undefined,
            withAuth()
        );

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.bookingId, 'BK-SUMMARY');
        assert.equal(res.data.group.id, 'BQ-SMOKE');
        assert.equal(res.data.orderRows.some(row => row.type === 'activity' && row.bookingId === 'BK-ACTIVITY'), true);
        assert.equal(res.data.orderRows.some(row => row.bookingId === 'BK-ACTIVITY-CHILD'), false);
        assert.equal(res.data.totals.activitySubtotal, 700);
        assert.equal(res.data.totals.orderTotal, 4400);
        assert.ok(queries.some(q => (
            /FROM banquet_groups bg/i.test(q.text)
            && /LEFT JOIN customers c/i.test(q.text)
            && /WHERE bg\.id = \$1/i.test(q.text)
        )));
        const dataWriteQueries = queries.filter(q =>
            /\bINSERT\s+INTO\b|\bUPDATE\b|\bDELETE\b/i.test(q.text)
            && !/^UPDATE employee_profiles SET last_activity_at = NOW\(\) WHERE user_id = \$1$/i.test(q.text)
            && !/^UPDATE users SET last_seen_at = NOW\(\) WHERE id = \$1$/i.test(q.text)
        );
        assert.deepEqual(dataWriteQueries.map(q => q.text), []);
    });

    it('auto-resolves banquet summary from an existing group by booking id', async () => {
        routeSmokeAutoBanquetSummaryGroup = true;
        try {
            queries.length = 0;
            const res = await request(
                'GET',
                '/api/bookings/BK-ACTIVITY/banquet-summary?businessContext=event_genix',
                undefined,
                withAuth()
            );

            assert.equal(res.status, 200, JSON.stringify(res.data));
            assert.equal(res.data.success, true);
            assert.equal(res.data.bookingId, 'BK-SUMMARY');
            assert.equal(res.data.group.id, 'BQ-SMOKE');
            assert.equal(res.data.orderRows.some(row => row.type === 'activity' && row.bookingId === 'BK-ACTIVITY'), true);
            assert.equal(res.data.orderRows.some(row => row.bookingId === 'BK-ACTIVITY-CHILD'), false);
            assert.equal(res.data.totals.menuSubtotal, 1200);
            assert.equal(res.data.totals.activitySubtotal, 700);
            assert.equal(res.data.totals.orderTotal, 4400);
            assert.ok(queries.some(q => /FROM banquet_group_bookings bgb JOIN banquet_groups bg/i.test(q.text)));
            assert.equal(queries.some(q => /FROM booking_banquet_links/i.test(q.text)), false);
        } finally {
            routeSmokeAutoBanquetSummaryGroup = false;
        }
    });

    it('requires auth for banquet group read endpoint', async () => {
        const res = await request('GET', '/api/banquets/by-booking/BK-SUMMARY?businessContext=event_genix');

        assert.equal(res.status, 401);
    });

    it('reads banquet group memberships without treating linked children as paid activities', async () => {
        const res = await request(
            'GET',
            '/api/banquets/BQ-SMOKE?businessContext=event_genix',
            undefined,
            withAuth()
        );

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.source, 'banquet_group');
        assert.equal(res.data.legacyFallback, false);
        assert.equal(res.data.groupId, 'BQ-SMOKE');
        assert.equal(res.data.group.primaryBookingId, 'BK-SUMMARY');
        assert.equal(res.data.bookings.primary.id, 'BK-SUMMARY');
        assert.equal(res.data.bookings.kitchen.some(booking => booking.id === 'BK-SUMMARY'), true);
        assert.equal(res.data.bookings.activities.some(booking => booking.id === 'BK-ACTIVITY'), true);
        assert.equal(res.data.bookings.activities.some(booking => booking.id === 'BK-ACTIVITY-CHILD'), false);
        assert.equal(res.data.bookings.technicalChildrenByParentId['BK-ACTIVITY'][0].id, 'BK-ACTIVITY-CHILD');
        assert.equal(res.data.members.some(member => member.bookingId === 'BK-ACTIVITY-CHILD'), false);

        const dataWriteQueries = queries.filter(q =>
            /\bINSERT\s+INTO\b|\bUPDATE\b|\bDELETE\b/i.test(q.text)
            && !/^UPDATE employee_profiles SET last_activity_at = NOW\(\) WHERE user_id = \$1$/i.test(q.text)
            && !/^UPDATE users SET last_seen_at = NOW\(\) WHERE id = \$1$/i.test(q.text)
        );
        assert.deepEqual(dataWriteQueries.map(q => q.text), []);
    });

    it('banquet group read excludes cancelled activity members while keeping primary root', async () => {
        routeSmokeCancelledBookingIds = new Set(['BK-ACTIVITY']);
        try {
            const res = await request(
                'GET',
                '/api/banquets/BQ-SMOKE?businessContext=event_genix',
                undefined,
                withAuth()
            );

            assert.equal(res.status, 200, JSON.stringify(res.data));
            assert.equal(res.data.bookings.primary.id, 'BK-SUMMARY');
            assert.equal(res.data.bookings.activities.some(booking => booking.id === 'BK-ACTIVITY'), false);
            assert.equal(res.data.members.some(member => member.bookingId === 'BK-ACTIVITY'), false);
        } finally {
            routeSmokeCancelledBookingIds = new Set();
        }
    });

    it('banquet by-booking read excludes cancelled activity members while keeping primary root', async () => {
        routeSmokeCancelledBookingIds = new Set(['BK-ACTIVITY']);
        try {
            const res = await request(
                'GET',
                '/api/banquets/by-booking/BK-SUMMARY?businessContext=event_genix',
                undefined,
                withAuth()
            );

            assert.equal(res.status, 200, JSON.stringify(res.data));
            assert.equal(res.data.bookings.primary.id, 'BK-SUMMARY');
            assert.equal(res.data.bookings.activities.some(booking => booking.id === 'BK-ACTIVITY'), false);
            assert.equal(res.data.members.some(member => member.bookingId === 'BK-ACTIVITY'), false);
        } finally {
            routeSmokeCancelledBookingIds = new Set();
        }
    });

    it('falls back to legacy banquet links when a booking has no banquet group', async () => {
        const res = await request(
            'GET',
            '/api/banquets/by-booking/BK-SUMMARY?businessContext=event_genix',
            undefined,
            withAuth()
        );

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.source, 'legacy_booking_banquet_links');
        assert.equal(res.data.legacyFallback, true);
        assert.equal(res.data.group, null);
        assert.equal(res.data.anchorBookingId, 'BK-SUMMARY');
        assert.equal(res.data.bookings.primary.id, 'BK-SUMMARY');
        assert.equal(res.data.bookings.kitchen.some(booking => booking.id === 'BK-SUMMARY'), true);
        assert.equal(res.data.bookings.activities.some(booking => booking.id === 'BK-ACTIVITY'), true);
        assert.equal(res.data.bookings.activities.some(booking => booking.id === 'BK-ACTIVITY-CHILD'), false);
        assert.equal(res.data.bookings.technicalChildrenByParentId['BK-ACTIVITY'][0].id, 'BK-ACTIVITY-CHILD');
        assert.equal(res.data.legacyLinks.length, 1);
        assert.ok(res.data.warnings.some(warning => warning.code === 'legacy_banquet_links_fallback'));
        assert.ok(queries.some(q => /FROM booking_banquet_links/i.test(q.text)));
    });

    it('reconciles same customer date Марвел room bookings into one durable banquet group and keeps by-booking reads read-only', async () => {
        const groupedIds = ['BK-AUTO-KITCHEN', 'BK-AUTO-ACTIVITY', 'BK-AUTO-ACTIVITY-SECOND'];
        const { reconcileBanquetGroupForBooking } = require('../services/banquetGroups');
        const reconciled = await reconcileBanquetGroupForBooking({
            bookingId: 'BK-AUTO-KITCHEN',
            businessContext: 'event_genix',
            user: { id: 1, username: 'route-smoke', name: 'Route Smoke' },
            source: 'route_smoke_auto_group'
        });
        assert.ok(reconciled.group.id);
        assert.equal(reconciled.attachedBookingIds.length, 3);
        const membershipInserts = queries.filter(q => /INSERT INTO banquet_group_bookings/i.test(q.text));
        assert.equal(membershipInserts.length, 3);
        assert.equal(new Set(membershipInserts.map(q => q.params[2])).size, 3);
        assert.ok(queries.some(q => /INSERT INTO banquet_groups/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO booking_banquet_links/i.test(q.text)));
        assert.ok(queries.some(q => /^INSERT INTO history/i.test(q.text) && q.params[1] === 'banquet_group_auto_reconciled'));
        queries.length = 0;

        const readBanquet = bookingId => request(
            'GET',
            `/api/banquets/by-booking/${bookingId}?businessContext=event_genix`,
            undefined,
            withAuth()
        );

        const kitchen = await readBanquet('BK-AUTO-KITCHEN');
        assert.equal(kitchen.status, 200, JSON.stringify(kitchen.data));
        assert.equal(kitchen.data.success, true);
        assert.equal(kitchen.data.source, 'banquet_group');
        assert.ok(kitchen.data.groupId);
        assert.equal(kitchen.data.group.primaryBookingId, 'BK-AUTO-KITCHEN');
        assert.equal(kitchen.data.bookings.primary.id, 'BK-AUTO-KITCHEN');
        assert.equal(kitchen.data.bookings.kitchen.some(booking => booking.id === 'BK-AUTO-KITCHEN'), true);
        assert.equal(kitchen.data.bookings.activities.some(booking => booking.id === 'BK-AUTO-ACTIVITY'), true);
        assert.equal(kitchen.data.bookings.activities.some(booking => booking.id === 'BK-AUTO-ACTIVITY-SECOND'), true);
        assert.equal(kitchen.data.bookings.kitchen.some(booking => booking.id === 'BK-AUTO-ACTIVITY'), false);
        assert.equal(kitchen.data.bookings.kitchen.some(booking => booking.id === 'BK-AUTO-ACTIVITY-SECOND'), false);

        const groupId = kitchen.data.groupId;
        const activity = await readBanquet('BK-AUTO-ACTIVITY');
        const secondActivity = await readBanquet('BK-AUTO-ACTIVITY-SECOND');
        const repeatedKitchen = await readBanquet('BK-AUTO-KITCHEN');

        for (const response of [activity, secondActivity, repeatedKitchen]) {
            assert.equal(response.status, 200, JSON.stringify(response.data));
            assert.equal(response.data.groupId, groupId);
            assert.equal(response.data.group.primaryBookingId, 'BK-AUTO-KITCHEN');
        }

        const membersById = new Map(kitchen.data.members.map(member => [member.bookingId, member]));
        assert.equal(membersById.get('BK-AUTO-KITCHEN')?.membershipRole, 'primary');
        assert.equal(membersById.get('BK-AUTO-ACTIVITY')?.membershipRole, 'activity');
        assert.equal(membersById.get('BK-AUTO-ACTIVITY-SECOND')?.membershipRole, 'activity');
        const effectiveRoles = groupedIds.map(bookingId => {
            const member = membersById.get(bookingId);
            return member?.isKitchenCandidate ? 'kitchen' : member?.role;
        });
        assert.deepEqual(effectiveRoles, ['kitchen', 'activity', 'activity']);

        assert.equal(queries.some(q => /INSERT INTO banquet_groups/i.test(q.text)), false);
        assert.equal(queries.some(q => /INSERT INTO banquet_group_bookings/i.test(q.text)), false);
        assert.equal(queries.some(q => /INSERT INTO booking_banquet_links/i.test(q.text)), false);
        assert.equal(queries.some(q => /^INSERT INTO history/i.test(q.text)), false);

        queries.length = 0;
        const idempotent = await reconcileBanquetGroupForBooking({
            bookingId: 'BK-AUTO-KITCHEN',
            businessContext: 'event_genix',
            user: { id: 1, username: 'route-smoke', name: 'Route Smoke' },
            source: 'route_smoke_auto_group'
        });
        assert.equal(idempotent.groupId, groupId);
        assert.deepEqual(idempotent.attachedBookingIds, []);
        assert.equal(queries.some(q => /INSERT INTO banquet_group_bookings/i.test(q.text)), false);

        queries.length = 0;
        const afterRepeat = await readBanquet('BK-AUTO-KITCHEN');
        assert.equal(afterRepeat.status, 200, JSON.stringify(afterRepeat.data));
        const memberRows = afterRepeat.data.members.filter(member => groupedIds.includes(member.bookingId));
        assert.equal(memberRows.length, 3);
        assert.equal(afterRepeat.data.bookings.kitchen.filter(booking => groupedIds.includes(booking.id)).length, 1);
        assert.equal(afterRepeat.data.bookings.activities.filter(booking => groupedIds.includes(booking.id)).length, 2);
    });

    it('keeps different customer room date and cancelled bookings out of auto banquet grouping', async () => {
        const { reconcileBanquetGroupForBooking } = require('../services/banquetGroups');
        await reconcileBanquetGroupForBooking({
            bookingId: 'BK-AUTO-KITCHEN',
            businessContext: 'event_genix',
            user: { id: 1, username: 'route-smoke', name: 'Route Smoke' },
            source: 'route_smoke_auto_group'
        });
        queries.length = 0;

        const seed = await request(
            'GET',
            '/api/banquets/by-booking/BK-AUTO-KITCHEN?businessContext=event_genix',
            undefined,
            withAuth()
        );
        assert.equal(seed.status, 200, JSON.stringify(seed.data));
        assert.ok(seed.data.groupId);

        const groupedIds = new Set(seed.data.members.map(member => member.bookingId));
        for (const bookingId of [
            'BK-AUTO-DIFFERENT-CUSTOMER',
            'BK-AUTO-DIFFERENT-ROOM',
            'BK-AUTO-DIFFERENT-DATE',
            'BK-AUTO-CANCELLED'
        ]) {
            assert.equal(groupedIds.has(bookingId), false, `${bookingId} must not be attached to the Марвел banquet group`);
        }

        const readSingle = async bookingId => {
            const response = await request(
                'GET',
                `/api/banquets/by-booking/${bookingId}?businessContext=event_genix`,
                undefined,
                withAuth()
            );
            assert.equal(response.status, 200, JSON.stringify(response.data));
            assert.equal(response.data.source, 'single_booking');
            assert.equal(response.data.groupId, null);
            assert.equal(response.data.anchorBookingId, bookingId);
            assert.equal(response.data.members.length, 1);
            assert.equal(response.data.members[0].bookingId, bookingId);
        };

        await readSingle('BK-AUTO-DIFFERENT-CUSTOMER');
        await readSingle('BK-AUTO-DIFFERENT-ROOM');
        await readSingle('BK-AUTO-DIFFERENT-DATE');
        await readSingle('BK-AUTO-CANCELLED');
    });

    it('controls banquet group creation, root attach, duplicate protection, and detach', async () => {
        const created = await request(
            'POST',
            '/api/banquets?businessContext=event_genix',
            {
                primaryBookingId: 'BK-GROUP-PRIMARY',
                groupName: 'Controlled banquet',
                banquetContext: { mode: 'new', groupId: null, guestArrivalTime: '13:00' }
            },
            withAuth()
        );

        assert.equal(created.status, 201, JSON.stringify(created.data));
        assert.equal(created.data.success, true);
        assert.match(created.data.group.id, /^BQ-/);
        assert.equal(created.data.group.primaryBookingId, 'BK-GROUP-PRIMARY');
        assert.equal(created.data.membership.role, 'primary');
        const groupId = created.data.group.id;

        const unauthorizedArrivalUpdate = await request(
            'PATCH',
            `/api/banquets/${encodeURIComponent(groupId)}/arrival?businessContext=event_genix`,
            { guestArrivalTime: '12:20', updatedAt: created.data.group.updatedAt },
            withAuth({}, 'animator')
        );
        assert.equal(unauthorizedArrivalUpdate.status, 403, JSON.stringify(unauthorizedArrivalUpdate.data));

        const arrivalUpdated = await request(
            'PATCH',
            `/api/banquets/${encodeURIComponent(groupId)}/arrival?businessContext=event_genix`,
            { guestArrivalTime: '12:30', updatedAt: created.data.group.updatedAt },
            withAuth()
        );
        assert.equal(arrivalUpdated.status, 200, JSON.stringify(arrivalUpdated.data));
        assert.equal(arrivalUpdated.data.guestArrivalTime, '12:30');
        assert.equal(arrivalUpdated.data.updatedAt, '2099-06-01T14:00:00.000Z');
        assert.ok(queries.some(q => /UPDATE banquet_groups[\s\S]*guest_arrival_time/i.test(q.text)));
        assert.equal(queries.some(q => /UPDATE bookings[\s\S]*guest_arrival_time/i.test(q.text)), false);

        const attached = await request(
            'POST',
            `/api/banquets/${encodeURIComponent(groupId)}/bookings?businessContext=event_genix`,
            { bookingId: 'BK-GROUP-TARGET', role: 'activity', label: 'Controlled banquet activity' },
            withAuth()
        );

        assert.equal(attached.status, 200, JSON.stringify(attached.data));
        assert.equal(attached.data.success, true);
        assert.equal(attached.data.membership.bookingId, 'BK-GROUP-TARGET');
        assert.equal(attached.data.membership.role, 'activity');
        assert.equal(attached.data.compatibilityLink.relationType, 'banquet_activity');

        const duplicateSameGroup = await request(
            'POST',
            `/api/banquets/${encodeURIComponent(groupId)}/bookings?businessContext=event_genix`,
            { bookingId: 'BK-GROUP-TARGET', role: 'activity' },
            withAuth()
        );
        assert.equal(duplicateSameGroup.status, 409, JSON.stringify(duplicateSameGroup.data));
        assert.equal(duplicateSameGroup.data.code, 'BOOKING_ALREADY_IN_GROUP');

        const secondCreated = await request(
            'POST',
            '/api/banquets?businessContext=event_genix',
            {
                primaryBookingId: 'BK-GROUP-OTHER-PRIMARY',
                groupName: 'Second controlled banquet',
                banquetContext: { mode: 'new', groupId: null, guestArrivalTime: '14:00' }
            },
            withAuth()
        );
        assert.equal(secondCreated.status, 201, JSON.stringify(secondCreated.data));
        const duplicateOtherGroup = await request(
            'POST',
            `/api/banquets/${encodeURIComponent(secondCreated.data.group.id)}/bookings?businessContext=event_genix`,
            { bookingId: 'BK-GROUP-TARGET', role: 'activity' },
            withAuth()
        );
        assert.equal(duplicateOtherGroup.status, 409, JSON.stringify(duplicateOtherGroup.data));
        assert.equal(duplicateOtherGroup.data.code, 'BOOKING_IN_OTHER_GROUP');

        const linkedChild = await request(
            'POST',
            `/api/banquets/${encodeURIComponent(groupId)}/bookings?businessContext=event_genix`,
            { bookingId: 'BK-GROUP-CHILD', role: 'activity' },
            withAuth()
        );
        assert.equal(linkedChild.status, 400, JSON.stringify(linkedChild.data));
        assert.equal(linkedChild.data.code, 'BOOKING_MUST_BE_ROOT');

        const detached = await request(
            'DELETE',
            `/api/banquets/${encodeURIComponent(groupId)}/bookings/BK-GROUP-TARGET?businessContext=event_genix`,
            undefined,
            withAuth()
        );
        assert.equal(detached.status, 200, JSON.stringify(detached.data));
        assert.equal(detached.data.success, true);
        assert.equal(detached.data.removed, true);
        assert.equal(detached.data.compatibilityLinkRemoved, true);

        const primaryDetach = await request(
            'DELETE',
            `/api/banquets/${encodeURIComponent(groupId)}/bookings/BK-GROUP-PRIMARY?businessContext=event_genix`,
            undefined,
            withAuth()
        );
        assert.equal(primaryDetach.status, 400, JSON.stringify(primaryDetach.data));
        assert.equal(primaryDetach.data.code, 'CANNOT_DETACH_PRIMARY');

        const historyActions = queries
            .filter(q => /^INSERT INTO history/i.test(q.text))
            .map(q => q.params[1]);
        assert.ok(historyActions.includes('banquet_group_created'));
        assert.ok(historyActions.includes('banquet_group_booking_attached'));
        assert.ok(historyActions.includes('banquet_group_booking_detached'));
        assert.ok(queries.some(q => /INSERT INTO booking_banquet_links/i.test(q.text)));
        assert.ok(queries.some(q => /DELETE FROM booking_banquet_links/i.test(q.text)));
    });

    it('keeps version, light health, readiness, and deep health public through the actual settings router', async () => {
        const previousCommitSha = process.env.RAILWAY_GIT_COMMIT_SHA;
        const previousSourceBranch = process.env.RAILWAY_GIT_BRANCH;
        const previousReleaseCommit = process.env.RELEASE_DEPLOY_COMMIT;
        const previousReleaseBranch = process.env.RELEASE_DEPLOY_BRANCH;
        try {
            delete process.env.RAILWAY_GIT_COMMIT_SHA;
            delete process.env.RAILWAY_GIT_BRANCH;
            delete process.env.RELEASE_DEPLOY_COMMIT;
            delete process.env.RELEASE_DEPLOY_BRANCH;
            const version = await request('GET', '/api/version');
            assert.equal(version.status, 200, JSON.stringify(version.data));
            assert.equal(version.data.success, true);
            assert.equal(version.data.version, pkg.version);
            assert.equal(version.data.releaseLabel, pkg.eventGenix.releaseLabel);
            assert.equal(version.data.name, 'Event Genix');
            assert.equal(version.data.commitSha, null);
            assert.equal(version.data.sourceBranch, null);
            assert.equal(version.data.deploymentMetadata.status, 'unavailable');
            assert.equal(version.data.deploymentMetadata.complete, false);

            const nonceOnlyVersion = await request('GET', '/api/version?nonce=ordinary-cache-buster');
            assert.equal(nonceOnlyVersion.status, 200, JSON.stringify(nonceOnlyVersion.data));
            assert.equal(nonceOnlyVersion.data.version, pkg.version);

            const invalidAttestationMarker = await request('GET', '/api/version?parkDarProductionAttestation=0');
            assert.equal(invalidAttestationMarker.status, 400, JSON.stringify(invalidAttestationMarker.data));
            assert.equal(invalidAttestationMarker.data.code, 'park_dar_attestation_marker_invalid');

            const attestationEnv = {
                NODE_ENV: 'production',
                TEST_MODE: 'false',
                RAILWAY_PROJECT_ID: 'bc28b46c-d4bc-491c-893a-d8401c633668',
                RAILWAY_PROJECT_NAME: 'fortunate-appreciation',
                RAILWAY_ENVIRONMENT_ID: 'd9f9b984-d54d-4620-a8bf-c48882ad5158',
                RAILWAY_ENVIRONMENT_NAME: 'production',
                RAILWAY_SERVICE_ID: '3fb62d4c-2dc2-4701-8e2b-09ce16e188ee',
                RAILWAY_SERVICE_NAME: '8223324090',
                RAILWAY_PUBLIC_DOMAIN: '8223324090-production.up.railway.app',
                RAILWAY_GIT_COMMIT_SHA: 'abcdef0123456789abcdef0123456789abcdef01',
                RAILWAY_GIT_BRANCH: 'codex/eventgenix-production',
                CHECKBOX_INTEGRATION_ENABLED: 'false',
                CHECKBOX_ACCEPT_PAYMENTS_ENABLED: 'false',
                CHECKBOX_WEBHOOK_ENABLED: 'false',
                CHECKBOX_TEST_ALLOW_UNREPORTED_PAYMENT_PERMISSIONS: 'false',
                EVENTGENIX_CASHIER_PRO_ENABLED: 'false'
            };
            const attestationPreviousEnv = Object.fromEntries(
                Object.keys(attestationEnv).map(key => [key, process.env[key]])
            );
            try {
                Object.assign(process.env, attestationEnv);
                const challengePath = '/api/version?parkDarProductionAttestation=1'
                    + '&blockId=PARK-DAR-PRODUCTION-CONFIG-PLAN'
                    + '&manifestSha256=' + 'b'.repeat(64)
                    + '&nonce=123e4567-e89b-42d3-a456-426614174000';
                const attestation = await request('GET', challengePath);
                assert.equal(attestation.status, 200, JSON.stringify(attestation.data));
                assert.equal(attestation.data.liveSha, attestationEnv.RAILWAY_GIT_COMMIT_SHA);
                assert.equal(attestation.data.branch, attestationEnv.RAILWAY_GIT_BRANCH);
                assert.equal(attestation.data.globalGates.CHECKBOX_ACCEPT_PAYMENTS_ENABLED, false);
                assert.equal(attestation.data.database_name, undefined);

                // The earlier invalid marker consumed one of the ten per-IP requests.
                for (let index = 0; index < 8; index += 1) {
                    const allowed = await request('GET', challengePath);
                    assert.equal(allowed.status, 200, JSON.stringify(allowed.data));
                }
                const rateLimited = await request('GET', challengePath);
                assert.equal(rateLimited.status, 429, JSON.stringify(rateLimited.data));
            } finally {
                for (const [key, value] of Object.entries(attestationPreviousEnv)) {
                    if (value === undefined) delete process.env[key];
                    else process.env[key] = value;
                }
            }

            process.env.RAILWAY_GIT_COMMIT_SHA = 'abcdef0123456789abcdef0123456789abcdef01';
            process.env.RAILWAY_GIT_BRANCH = 'codex/production';
            const deployedVersion = await request('GET', '/api/version');
            assert.equal(deployedVersion.status, 200, JSON.stringify(deployedVersion.data));
            assert.equal(deployedVersion.data.commitSha, process.env.RAILWAY_GIT_COMMIT_SHA);
            assert.equal(deployedVersion.data.sourceBranch, process.env.RAILWAY_GIT_BRANCH);
            assert.equal(deployedVersion.data.deploymentMetadata.status, 'railway');
            assert.equal(deployedVersion.data.deploymentMetadata.complete, true);
        } finally {
            if (previousCommitSha === undefined) delete process.env.RAILWAY_GIT_COMMIT_SHA;
            else process.env.RAILWAY_GIT_COMMIT_SHA = previousCommitSha;
            if (previousSourceBranch === undefined) delete process.env.RAILWAY_GIT_BRANCH;
            else process.env.RAILWAY_GIT_BRANCH = previousSourceBranch;
            if (previousReleaseCommit === undefined) delete process.env.RELEASE_DEPLOY_COMMIT;
            else process.env.RELEASE_DEPLOY_COMMIT = previousReleaseCommit;
            if (previousReleaseBranch === undefined) delete process.env.RELEASE_DEPLOY_BRANCH;
            else process.env.RELEASE_DEPLOY_BRANCH = previousReleaseBranch;
        }

        const health = await request('GET', '/api/health');
        assert.equal(health.status, 200, JSON.stringify(health.data));
        assert.equal(health.data.version, pkg.version);
        assert.equal(health.data.releaseLabel, pkg.eventGenix.releaseLabel);
        assert.equal(health.data.status, 'ok');
        assert.equal(health.data.database, 'connected');
        assert.equal(health.data.schema, undefined);

        const ready = await request('GET', '/api/ready');
        assert.equal(ready.status, 200, JSON.stringify(ready.data));
        assert.equal(ready.data.status, 'ok');
        assert.equal(ready.data.schema.status, 'ok');
        assert.equal(ready.data.schema.dataMigrations['261_leads_customer_card_canonical_customers'], true);
        assert.deepEqual(ready.data.schema.pendingDataMigrations, []);

        const deep = await request('GET', '/api/health/deep');
        assert.equal(deep.status, 200, JSON.stringify(deep.data));
        assert.equal(deep.data.status, 'ok');
        assert.equal(deep.data.schema.status, 'ok');
    });

    it('stores uploaded profile avatars in Postgres and returns a durable public avatar URL', async () => {
        const form = new FormData();
        form.append('file', new Blob([avatarPngBytes('profile-avatar-route-smoke')], { type: 'image/png' }), 'profile-avatar.png');

        const uploaded = await requestMultipart('/api/auth/profile/avatar/upload', form, withAuth());

        assert.equal(uploaded.status, 200, JSON.stringify(uploaded.data));
        assert.equal(uploaded.data.success, true);
        assert.equal(uploaded.data.storage.provider, 'postgres');
        assert.equal(uploaded.data.storage.bucket, 'profile_avatar_blobs');
        assert.match(uploaded.data.storage.key, /^users\/route-smoke\/.+-profile-avatar\.png$/);
        assert.match(uploaded.data.user.avatar_url, /^\/uploads\/profile-avatars\/users\/route-smoke\/.+-profile-avatar\.png$/);
        assert.ok(queries.some(q => /BEGIN/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO profile_avatar_blobs/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO user_profiles_ext \(username, avatar_url, avatar_style\)/i.test(q.text)));
        assert.ok(queries.some(q => /COMMIT/i.test(q.text)));
    });

    it('accepts an iOS-style IMG_1234.HEIC upload that really contains JPEG bytes and rejects non-image bytes', async () => {
        const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('route-smoke-jpeg-bytes')]);
        const ok = new FormData();
        ok.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'IMG_1234.HEIC');
        const uploaded = await requestMultipart('/api/auth/profile/avatar/upload', ok, withAuth());
        assert.equal(uploaded.status, 200, JSON.stringify(uploaded.data));
        assert.match(uploaded.data.storage.key, /-IMG_1234\.jpg$/);

        const bad = new FormData();
        bad.append('file', new Blob([Buffer.from('definitely not an image')], { type: 'image/jpeg' }), 'IMG_1.jpg');
        const rejected = await requestMultipart('/api/auth/profile/avatar/upload', bad, withAuth());
        assert.equal(rejected.status, 400);
        assert.match(rejected.data.error, /JPG, PNG, WebP або GIF/);
    });

    it('saves the initials avatar colour without a server error', async () => {
        const saved = await request('PATCH', '/api/auth/profile/avatar', {
            avatarType: 'initials', avatarColor: '#10b981', avatarEmoji: '', avatarUrl: ''
        }, withAuth());

        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        assert.equal(saved.data.success, true);
        assert.equal(saved.data.user.username, 'route-smoke');
        assert.ok(queries.some(q => /UPDATE users\s+SET avatar_emoji = \$1,\s+avatar_color = \$2/i.test(q.text)
            && q.params?.[1] === '#10b981'));
    });

    it('serves Postgres-backed profile avatar uploads before falling back to legacy local files', async () => {
        const form = new FormData();
        form.append('file', new Blob([avatarPngBytes('profile-avatar-public-read')], { type: 'image/png' }), 'public-avatar.png');

        const uploaded = await requestMultipart('/api/auth/profile/avatar/upload', form, withAuth());
        assert.equal(uploaded.status, 200, JSON.stringify(uploaded.data));

        const served = await request('GET', uploaded.data.user.avatar_url);
        assert.equal(served.status, 200, JSON.stringify(served.data));
        assert.equal(served.text.slice(8), 'profile-avatar-public-read');

        const missing = await request('GET', '/uploads/profile-avatars/missing-avatar.png');
        assert.equal(missing.status, 404);
        assert.equal(missing.data.error, 'avatar-not-found');
    });

    it('reports pending data-only migrations without failing readiness', async () => {
        missingSchemaMigrations.add('261_leads_customer_card_canonical_customers');

        const ready = await request('GET', '/api/ready');
        assert.equal(ready.status, 200, JSON.stringify(ready.data));
        assert.equal(ready.data.status, 'ok');
        assert.equal(ready.data.schema.status, 'ok');
        assert.equal(ready.data.schema.dataMigrations['261_leads_customer_card_canonical_customers'], false);
        assert.deepEqual(ready.data.schema.pendingDataMigrations, ['261_leads_customer_card_canonical_customers']);
        assert.ok(ready.data.schema.warnings.includes('pending-data-migration:261_leads_customer_card_canonical_customers'));
        assert.deepEqual(ready.data.schema.missing, []);
    });

    it('reports degraded schema health when required timeline/lead columns are missing', async () => {
        missingSchemaColumns.add('booking_banquet_links.relation_type');
        missingSchemaMigrations.add('262_leads_customer_links_and_value');

        const health = await request('GET', '/api/health');
        assert.equal(health.status, 200, JSON.stringify(health.data));
        assert.equal(health.data.database, 'connected');
        assert.equal(health.data.status, 'ok');
        assert.equal(health.data.schema, undefined);

        const ready = await request('GET', '/api/ready');
        assert.equal(ready.status, 503, JSON.stringify(ready.data));
        assert.equal(ready.data.status, 'degraded');
        assert.equal(ready.data.schema.status, 'degraded');
        assert.ok(ready.data.schema.missing.includes('column:booking_banquet_links.relation_type'));
        assert.ok(ready.data.schema.missing.includes('migration:262_leads_customer_links_and_value'));

        const deep = await request('GET', '/api/health/deep');
        assert.equal(deep.status, 200, JSON.stringify(deep.data));
        assert.equal(deep.data.status, 'degraded');
        assert.equal(deep.data.schema.status, 'degraded');
        assert.ok(deep.data.schema.missing.includes('column:booking_banquet_links.relation_type'));
        assert.ok(deep.data.schema.missing.includes('migration:262_leads_customer_links_and_value'));
    });

    it('no longer serves the retired landing demo request route', async () => {
        const res = await request('POST', '/api/landing/demo-request', {
            name: 'Landing Smoke',
            contact: '@route_smoke',
            package: 'demo'
        });
        assert.notEqual(res.status, 200, JSON.stringify(res.data));
        assert.notEqual(res.data?.ok, true);
        const nodePath = require('node:path');
        const nodeFs = require('node:fs');
        const repoRoot = nodePath.join(__dirname, '..');
        assert.ok(!nodeFs.existsSync(nodePath.join(repoRoot, 'routes', 'landing.js')), 'routes/landing.js is removed');
        assert.ok(!nodeFs.readFileSync(nodePath.join(repoRoot, 'server.js'), 'utf8').includes("require('./routes/landing')"),
            'server.js no longer mounts routes/landing');
    });

    it('stores landing requests as product requests outside the sales funnel', async () => {
        const res = await request('POST', '/api/leads/landing', {
            name: 'Lead Smoke',
            phone: '+380000000001',
            package: 'demo'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.lead.id, 501);
        assert.equal(res.data.request.id, 501);
        assert.equal(res.data.created, true);
        assert.equal(notifiedProductRequests.length, 1);
        assert.equal(notifiedLeads.length, 0, 'a product request is not announced as a park lead');
        assert.ok(queries.some(q => /INSERT INTO product_requests/i.test(q.text)));
        assert.ok(!queries.some(q => /INSERT INTO leads|FROM leads/i.test(q.text)), 'the landing never writes to leads');
    });

    it('rejects landing lead contacts that are not a plain name and phone with 400', async () => {
        const rejected = [
            { name: 'Lead Smoke', phone: '"><img src=x onerror=alert(1)>' },
            { name: 'Lead Smoke', phone: 'call me maybe' },
            { name: 'Lead Smoke', phone: '+380 67 123 45 67 ext. 12345678901234567890123456789012345678' },
            { name: 'Lead Smoke', phone: '+3806712345678901234567' },
            { name: 'Lead Smoke', phone: '(((((-)))))' },
            { name: 'Lead Smoke', phone: '123' },
            { name: 'Lead Smoke', phone: { $ne: null } },
            { name: 'Lead Smoke', phone: ['+380000000001'] },
            { name: 'Lead Smoke', phone: 380000000001 },
            { name: { first: 'Lead' }, phone: '+380000000001' },
            { name: ['Lead'], phone: '+380000000001' },
            { name: '   ', phone: '   ' },
            {},
            []
        ];

        for (const body of rejected) {
            const res = await request('POST', '/api/leads/landing', body);

            assert.equal(res.status, 400, JSON.stringify({ body, data: res.data }));
            assert.equal(res.data.success, false);
            assert.match(res.data.error, /[А-Яа-яІіЇїЄєҐґ]/, 'the refusal is written in Ukrainian');
        }
        assert.equal(notifiedProductRequests.length, 0);
        assert.ok(!queries.some(q => /INSERT INTO (leads|product_requests)/i.test(q.text)), 'a rejected landing request is never stored');
    });

    it('normalises landing name and phone before storing them', async () => {
        const res = await request('POST', '/api/leads/landing', {
            name: `  Lead   <b>Smoke</b>\n${'x'.repeat(200)}  `,
            phone: '  +38 (067)  123-45-67 ',
            package: 'demo'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.deepEqual(res.data, { success: true, created: true, lead: { id: 501 }, request: { id: 501 } });
        const insert = queries.find(q => /INSERT INTO product_requests/i.test(q.text));
        assert.equal(insert.params[0].length, 80);
        assert.ok(insert.params[0].startsWith('Lead <b>Smoke</b> xxx'));
        assert.equal(insert.params[1], '+38 (067) 123-45-67');

        queries.length = 0;
        const nameOnly = await request('POST', '/api/leads/landing', { name: 'Lead Smoke' });
        assert.equal(nameOnly.status, 200, JSON.stringify(nameOnly.data));
        assert.equal(queries.find(q => /INSERT INTO product_requests/i.test(q.text)).params[1], null);

        queries.length = 0;
        const phoneOnly = await request('POST', '/api/leads/landing', { phone: '0671234567' });
        assert.equal(phoneOnly.status, 200, JSON.stringify(phoneOnly.data));
        assert.equal(queries.find(q => /INSERT INTO product_requests/i.test(q.text)).params[0], 'Невідомий');
    });

    it('ignores any business chosen by the landing client', async () => {
        const res = await request('POST', '/api/leads/landing?businessContext=crm', {
            name: 'Lead Smoke',
            phone: '+380000000002',
            businessContext: 'maysternya_doli',
            business_context: 'dar'
        }, { 'x-business-context': 'some_other_business' });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        const insert = queries.find(q => /INSERT INTO product_requests/i.test(q.text));
        assert.doesNotMatch(insert.text, /business_context/i);
        assert.ok(!insert.params.includes('maysternya_doli') && !insert.params.includes('dar'));
    });

    it('stores package, park, contact method and source of the landing request', async () => {
        const res = await request('POST', '/api/leads/landing', {
            name: 'Lead Smoke',
            phone: '+380000000003',
            package: 'kleshnya',
            park: 'Fixture Park',
            contactMethod: 'Telegram',
            source: 'utm-fixture',
            consent: true
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        const insert = queries.find(q => /INSERT INTO product_requests/i.test(q.text));
        assert.deepEqual(insert.params.slice(2, 7), ['Автоматизація парку', 'Fixture Park', 'Telegram', 'utm-fixture', true]);
        assert.equal(insert.params[7], 'Пакет: Автоматизація парку · Парк: Fixture Park · Зв\'язок: Telegram · Джерело: utm-fixture · Згода на обробку даних: так');
        assert.ok(!insert.params.some(value => String(value).includes('kleshnya')), 'the internal package code stays out of the request');
        assert.equal(notifiedProductRequests.length, 1);
        assert.equal(notifiedProductRequests[0].notes, insert.params[7]);
    });

    it('maps every landing package code to its name and keeps unknown codes short', async () => {
        const expected = { basic: 'Базовий', hr: 'HR-модуль', accounting: 'Бухгалтерія', kleshnya: 'Автоматизація парку' };
        let phoneSuffix = 10;
        for (const [code, label] of Object.entries(expected)) {
            queries.length = 0;
            const res = await request('POST', '/api/leads/landing', { name: 'Lead Smoke', phone: `+3800000000${phoneSuffix++}`, package: code });
            assert.equal(res.status, 200, JSON.stringify(res.data));
            const insert = queries.find(q => /INSERT INTO product_requests/i.test(q.text));
            assert.equal(insert.params[2], label);
            assert.ok(insert.params[7].startsWith(`Пакет: ${label}`));
        }
        queries.length = 0;
        await request('POST', '/api/leads/landing', { name: 'Lead Smoke', phone: '+380000000020', package: 'x'.repeat(90) });
        assert.equal(queries.find(q => /INSERT INTO product_requests/i.test(q.text)).params[7], `Пакет: ${'x'.repeat(40)}`);
    });

    it('answers a filled honeypot like an accepted request and stores nothing', async () => {
        for (const website of ['https://spam.example', ' x ', 1, ['a']]) {
            const res = await request('POST', '/api/leads/landing', {
                name: 'Lead Smoke',
                phone: '+380000000004',
                website
            });

            assert.equal(res.status, 200, JSON.stringify(res.data));
            assert.equal(res.data.success, true);
        }
        const bot = await request('POST', '/api/leads/landing', { phone: '<b>', website: 'filled' });
        assert.equal(bot.status, 200, 'the honeypot answer does not depend on the other fields');
        assert.equal(notifiedProductRequests.length, 0);
        assert.ok(!queries.some(q => /product_requests|FROM leads|INSERT INTO leads/i.test(q.text)), 'a honeypot hit never touches storage');

        const human = await request('POST', '/api/leads/landing', { name: 'Lead Smoke', phone: '+380000000005', website: '' });
        assert.equal(human.status, 200, JSON.stringify(human.data));
        assert.equal(notifiedProductRequests.length, 1, 'an empty honeypot is a normal request');
    });

    it('keeps one identical landing request within 10 minutes across formatting and attribution changes', async () => {
        const res = await request('POST', '/api/leads/landing', {
            name: '  Lead   Smoke ', phone: '+38 (000) 000-00-99', package: 'basic',
            park: 'Test   Park', contactMethod: 'Telegram ', consent: true, source: 'new-referrer'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.deepEqual(res.data, { success: true, created: false, lead: { id: 612 }, request: { id: 612 } });
        const lock = queries.find(q => /pg_advisory_xact_lock/i.test(q.text));
        assert.deepEqual(lock.params, ['landing-lead:380000000099']);
        const recent = queries.find(q => /SELECT id FROM product_requests/i.test(q.text));
        assert.deepEqual(recent.params, ['380000000099', 10, 'Lead Smoke', 'Базовий', 'Test Park', 'Telegram', true]);
        assert.match(recent.text, /client_name = \$3\s+AND package_label IS NOT DISTINCT FROM \$4\s+AND park_name IS NOT DISTINCT FROM \$5\s+AND contact_method IS NOT DISTINCT FROM \$6\s+AND consent = \$7/i);
        assert.ok(queries.indexOf(lock) < queries.indexOf(recent), 'the phone lock is taken before the repeat check');
        assert.ok(!queries.some(q => /INSERT INTO product_requests/i.test(q.text)));
        assert.ok(queries.some(q => q.text === 'COMMIT'));
        assert.equal(notifiedProductRequests.length, 0);
    });

    it('preserves a changed landing request from the same phone as a separate submission', async () => {
        const original = {
            name: 'Lead Smoke', phone: '+380000000099', package: 'basic',
            park: 'Test Park', contactMethod: 'Telegram', consent: true
        };
        for (const changes of [
            { name: 'Second person' }, { park: 'Other Park' }, { package: 'hr' },
            { contactMethod: 'Viber' }, { consent: false }, { park: '' }
        ]) {
            queries.length = 0;
            notifiedProductRequests.length = 0;
            const res = await request('POST', '/api/leads/landing', { ...original, ...changes });
            assert.equal(res.status, 200);
            assert.equal(res.data.created, true);
            assert.equal(res.data.request.id, 501);
            assert.equal(notifiedProductRequests.length, 1);
            const insert = queries.find(q => /INSERT INTO product_requests/i.test(q.text));
            const recent = queries.find(q => /SELECT id FROM product_requests/i.test(q.text));
            assert.deepEqual(recent.params.slice(2), [insert.params[0], ...insert.params.slice(2, 5), insert.params[6]]);
            assert.ok(!queries.some(q => /UPDATE product_requests/i.test(q.text)));
        }
    });

    it('lists product requests only for the platform owner (creator)', async () => {
        const anonymous = await request('GET', '/api/leads/product-requests');
        assert.equal(anonymous.status, 401, JSON.stringify(anonymous.data));

        const res = await request('GET', '/api/leads/product-requests', undefined, withAuth());
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.requests[0].id, 701);
        assert.equal(res.data.requests[0].packageLabel, 'Базовий');
        const list = queries.find(q => /FROM product_requests/i.test(q.text));
        assert.deepEqual(list.params, [200]);

        for (const role of ['manager', 'marketer']) {
            queries.length = 0;
            const denied = await request('GET', '/api/leads/product-requests', undefined, withAuth({}, role));
            assert.equal(denied.status, 403, `${role}: ${JSON.stringify(denied.data)}`);
            assert.ok(!queries.some(q => /product_requests/i.test(q.text)), `${role} never reads product requests`);
        }
    });

    it('keeps universal webhook readiness status public and read-only', async () => {
        const res = await request('GET', '/api/leads/webhook/status');

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.webhooks.universal.configured, true);
        assert.equal(res.data.webhooks.universal.endpoint, '/api/leads/webhook/universal?source=<name>');
        assert.ok(res.data.webhooks.universal.sources.includes('maysternya_bot'));
        assert.ok(res.data.webhooks.universal.sources.includes('maysternya_site'));
        assert.match(res.data.webhooks.universal.dryRun, /dryRun=true/);
        assert.equal(res.data.webhooks.maysternyaBooking.endpoint, '/api/leads/webhook/maysternya-booking');
        assert.equal(res.data.webhooks.maysternyaBooking.businessContext, 'maysternya_doli');
        assert.equal(res.data.webhooks.maysternyaAvailability.endpoint, '/api/leads/webhook/maysternya-availability');
        assert.equal(res.data.webhooks.maysternyaAvailability.businessContext, 'maysternya_doli');
        // L-18: the dead Facebook/Instagram/Viber lead webhooks are gone; Omni owns these channels.
        for (const channel of ['facebook', 'instagram', 'viber']) {
            assert.equal(channel in res.data.webhooks, false, channel);
        }
        assert.equal(queries.length, 0);
    });

    it('no longer serves the removed legacy lead webhooks (L-18)', async () => {
        for (const [method, path] of [
            ['GET', '/api/leads/webhook/facebook'],
            ['POST', '/api/leads/webhook/facebook'],
            ['GET', '/api/leads/webhook/instagram'],
            ['POST', '/api/leads/webhook/instagram'],
            ['POST', '/api/leads/webhook/viber']
        ]) {
            queries.length = 0;
            const res = await request(method, path, method === 'POST' ? { object: 'page', entry: [] } : undefined, withAuth({}, 'admin'));
            assert.notEqual(res.status, 200, `${method} ${path}`);
            assert.ok(!queries.some(q => /INSERT INTO leads/i.test(q.text)), `${method} ${path} never writes a lead`);
        }
    });

    it('creates Maysternya Doli timeline bookings through the token-guarded booking webhook', async () => {
        const res = await request('POST', '/api/leads/webhook/maysternya-booking', {
            external_id: 'md-booking-1',
            date: '2099-06-14',
            time: '14:00',
            duration: 60,
            resource_id: 'md-consult-room',
            programId: 'natal-chart',
            programCode: 'NATAL',
            programName: 'Натальна карта',
            category: 'consultation',
            price: 1800,
            customer: {
                name: 'Марія Тест',
                phone: '+380501112233',
                email: 'maria@example.com',
                whatsapp: '+380501112244',
                contactChannels: ['telegram', 'whatsapp', 'email']
            },
            telegram: {
                id: '123456789',
                username: 'maria_test'
            },
            notes: 'Оплата в боті'
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.created, true);
        assert.equal(res.data.businessContext, 'maysternya_doli');
        assert.equal(res.data.resourceId, 'md-consult-room');
        assert.equal(res.data.resourceName, 'Олександр');
        assert.equal(res.data.leadId, 602);
        assert.equal(res.data.leadCreated, true);
        assert.equal(res.data.customerLinked, true);
        assert.equal(res.data.lead.id, 602);
        assert.equal(res.data.lead.created, true);
        assert.equal(res.data.lead.attached, true);
        assert.equal(res.data.lead.customerLinked, true);
        assert.equal(res.data.booking.businessContext, 'maysternya_doli');
        assert.equal(res.data.booking.status, 'confirmed');
        assert.equal(res.data.booking.createdBy, 'maysternya_bot');
        assert.equal(res.data.booking.lineId, 'md-consult-room');
        assert.equal(res.data.booking.lineName, 'Олександр');

        const insert = queries.find(q => /INSERT INTO bookings\s+\(id, business_context, date, time, line_id/i.test(q.text));
        assert.ok(insert);
        assert.equal(insert.params[1], 'maysternya_doli');
        assert.equal(insert.params[4], 'md-consult-room');
        assert.equal(insert.params[23], 'maysternya_bot');
        assert.equal(insert.params[25], 'confirmed');
        const extraData = JSON.parse(insert.params[28]);
        assert.equal(extraData.source, 'maysternya_bot');
        assert.equal(extraData.externalId, 'md-booking-1');
        assert.equal(extraData.timelineIdentity.resourceName, 'Олександр');

        assert.ok(queries.some(q => /INSERT INTO customers \(business_context, name, phone/i.test(q.text)));
        const leadInsert = queries.find(q => /INSERT INTO leads/i.test(q.text) && /booking_id/i.test(q.text) && /raw_payload/i.test(q.text));
        assert.ok(leadInsert);
        assert.equal(leadInsert.params[3], '123456789');
        assert.equal(leadInsert.params[5], 'maysternya_bot');
        assert.equal(leadInsert.params[6], 'maysternya_bot');
        assert.equal(leadInsert.params[7], 'md-booking-1');
        assert.equal(leadInsert.params[13], 'new');
        assert.equal(leadInsert.params[14], 'new');
        const leadRawPayload = JSON.parse(leadInsert.params[12]);
        assert.equal(leadRawPayload.email, 'maria@example.com');
        assert.equal(leadRawPayload.whatsapp, '+380501112244');
        assert.ok(leadRawPayload.contact_channels.includes('telegram'));
        assert.ok(leadRawPayload.contact_channels.includes('whatsapp'));
        assert.ok(leadRawPayload.contact_channels.includes('email'));
        assert.equal(leadRawPayload.normalized.source_channel, 'maysternya_bot');
        assert.equal(leadRawPayload.normalized.telegram_username, 'maria_test');
        assert.ok(queries.some(q => /INSERT INTO history \(business_context, action, username, data\)/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO outbox_events/i.test(q.text)));
    });

    it('keeps Maysternya bot booking webhook idempotent by external id', async () => {
        const res = await request('POST', '/api/leads/webhook/maysternya-booking', {
            external_id: 'md-booking-1',
            date: '2099-06-14',
            time: '14:00',
            duration: 60,
            resource_id: 'md-consult-room',
            programName: 'Натальна карта',
            customer: { name: 'Марія Тест' }
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.created, false);
        assert.equal(res.data.bookingId, 'BK-2099-0001');
        assert.equal(res.data.leadId, 602);
        assert.equal(res.data.lead?.attached, true);
        assert.ok(!queries.some(q => /INSERT INTO bookings\s+\(id, business_context, date, time, line_id/i.test(q.text)));
        assert.ok(queries.some(q => /^UPDATE leads SET booking_id = CASE WHEN \(leads\.booking_id IS NULL/i.test(q.text) && /raw_payload/i.test(q.text)));
        assert.ok(!queries.some(q => /INSERT INTO leads/i.test(q.text)), 'replay must reuse the persisted scoped lead');
    });

    it('validates Maysternya bot booking webhook in dry-run mode without writing', async () => {
        const res = await request('POST', '/api/leads/webhook/maysternya-booking?dryRun=true', {
            external_id: 'md-booking-dry',
            date: '2099-06-15',
            time: '10:00',
            duration: 45,
            resource_name: 'Олександр',
            service: { name: 'Таро консультація', code: 'TARO', price: 1200 },
            customer: { name: 'Dry Run' }
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.dryRun, true);
        assert.equal(res.data.created, false);
        assert.equal(res.data.resourceId, 'md-consult-room');
        assert.equal(res.data.resourceName, res.data.preview.resourceName);
        assert.equal(res.data.preview.resourceId, 'md-consult-room');
        assert.equal(res.data.preview.resourceName, 'Олександр');
        assert.equal(res.data.preview.programName, 'Таро консультація');
        assert.equal(res.data.preview.programCode, 'TARO');
        assert.ok(!queries.some(q => /INSERT INTO bookings\s+\(id, business_context, date, time, line_id/i.test(q.text)));
    });

    it('rejects Maysternya bot booking when required lead handoff fails', async () => {
        const res = await request('POST', '/api/leads/webhook/maysternya-booking', {
            external_id: 'md-booking-lead-side-effect-fail',
            date: '2099-06-16',
            time: '09:00',
            duration: 60,
            resource_id: 'md-consult-room',
            programId: 'natal-chart',
            programName: 'Side Effect Smoke',
            customer: { name: 'Lead Side Effect Fails' }
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`
        });

        assert.equal(res.status, 500, JSON.stringify(res.data));
        assert.equal(res.data.success, false);
        assert.equal(res.data.code, 'booking_lead_handoff_failed');
        assert.ok(queries.some(q => /INSERT INTO bookings\s+\(id, business_context, date, time, line_id/i.test(q.text)));
        assert.ok(queries.some(q => /^ROLLBACK$/i.test(q.text)));
        assert.ok(!queries.some(q => /^COMMIT$/i.test(q.text)));
        assert.ok(!queries.some(q => /INSERT INTO history \(business_context, action, username, data\)/i.test(q.text)));
    });

    it('preserves opaque name-only and code-only Maysternya inputs on the compatibility path without inventing products', async () => {
        // Existing callers synthesize program_id from a code or MD. Those values
        // are not product records and must not be invented in this fixture.
        for (const [index, fields, expectedId] of [
            [0, { programName: 'Synthetic consultation' }, 'MD'],
            [1, { programName: 'Synthetic consultation', programCode: 'CONSULT-CODE' }, 'CONSULT-CODE']
        ]) {
            queries.length = 0;
            const res = await request('POST', '/api/leads/webhook/maysternya-booking', {
                external_id: `md-unmapped-program-${index}`,
                date: `2099-06-${21 + index}`, time: '10:00', duration: 60,
                resource_id: 'md-consult-room', ...fields,
                customer: { name: 'Synthetic unconfigured product' }
            }, { Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}` });
            assert.equal(res.status, 200, JSON.stringify(res.data));
            assert.equal(res.data.success, true);
            assert.equal(res.data.booking.programId, expectedId);
            assert.ok(queries.some(query => /^SELECT id, business_context FROM products /i.test(query.text)
                && query.params[0] === expectedId));
            assert.ok(queries.some(query => /^COMMIT$/i.test(query.text)));
            assert.ok(!queries.some(query => /INSERT INTO products/i.test(query.text)));
        }
    });

    it('rejects an actual foreign product on the Maysternya compatibility booking path', async () => {
        const res = await request('POST', '/api/leads/webhook/maysternya-booking', {
            external_id: 'md-real-foreign-product', date: '2099-06-24', time: '10:00', duration: 60,
            resource_id: 'md-consult-room', programId: 'foreign-park-product',
            customer: { name: 'Synthetic foreign product denial' }
        }, { Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}` });
        assert.equal(res.status, 404, JSON.stringify(res.data));
        assert.equal(res.data.code, 'lead_reference_unavailable');
        assert.ok(queries.some(query => /^SELECT id, business_context FROM products /i.test(query.text)
            && query.params[0] === 'foreign-park-product'));
        assert.ok(queries.some(query => /^ROLLBACK$/i.test(query.text)));
        assert.ok(!queries.some(query => /^COMMIT$/i.test(query.text)));
    });

    it('truncates Maysternya bot booking payload fields to CRM column limits', async () => {
        const longCustomerName = `Long Customer ${'x'.repeat(260)}`;
        const longProgramName = `Long Program ${'p'.repeat(160)}`;
        const longProgramId = `program-${'i'.repeat(80)}`;
        const longProgramCode = `CODE-${'c'.repeat(40)}`;
        const longCategory = `category-${'c'.repeat(80)}`;
        const longRoom = `Room ${'r'.repeat(140)}`;
        const longPaymentMethod = `method-${'m'.repeat(50)}`;
        const longPhone = `+${'3'.repeat(80)}`;

        const res = await request('POST', '/api/leads/webhook/maysternya-booking', {
            external_id: 'md-booking-long-fields',
            date: '2099-06-17',
            time: '11:00',
            duration: 60,
            resource_id: 'md-consult-room',
            programId: longProgramId,
            programCode: longProgramCode,
            programName: longProgramName,
            category: longCategory,
            room: longRoom,
            payment_method: longPaymentMethod,
            customer: {
                name: longCustomerName,
                phone: longPhone
            }
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));

        const bookingInsert = queries.find(q => {
            if (!/INSERT INTO bookings\s+\(id, business_context, date, time, line_id/i.test(q.text)) return false;
            return JSON.parse(q.params[28] || '{}').externalId === 'md-booking-long-fields';
        });
        const customerInsert = queries.find(q =>
            /INSERT INTO customers \(business_context, name, phone, instagram, child_name, child_birthday, source\)/i.test(q.text)
            && String(q.params[1] || '').startsWith('Long Customer')
        );

        assert.ok(bookingInsert);
        assert.ok(customerInsert);
        assert.equal(customerInsert.params[1].length, 200);
        assert.equal(customerInsert.params[2].length, 30);
        assert.equal(bookingInsert.params[5].length, 50);
        assert.equal(bookingInsert.params[6].length, 20);
        assert.equal(bookingInsert.params[7].length, 100);
        assert.equal(bookingInsert.params[8].length, 100);
        assert.equal(bookingInsert.params[9].length, 50);
        assert.equal(bookingInsert.params[21].length, 100);
        assert.equal(bookingInsert.params[27].length, 100);
        assert.equal(bookingInsert.params[31].length, 30);
    });

    it('rejects Maysternya bot booking webhook without provider token', async () => {
        const res = await request('POST', '/api/leads/webhook/maysternya-booking', {
            external_id: 'md-no-token'
        });

        assert.equal(res.status, 401);
    });

    it('rejects incomplete Maysternya bot booking payloads with missing fields', async () => {
        const res = await request('POST', '/api/leads/webhook/maysternya-booking', {
            external_id: 'md-missing-fields',
            date: '2099-06-14'
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`
        });

        assert.equal(res.status, 400, JSON.stringify(res.data));
        assert.equal(res.data.success, false);
        assert.equal(res.data.code, 'missing_fields');
        assert.ok(res.data.missingFields.includes('time'));
        assert.ok(res.data.missingFields.includes('resource_id'));
        assert.ok(res.data.missingFields.includes('customer'));
    });

    it('returns conflict details when Maysternya bot booking slot is occupied', async () => {
        const res = await request('POST', '/api/leads/webhook/maysternya-booking', {
            external_id: 'md-booking-conflict',
            date: '2099-06-14',
            time: '14:30',
            duration: 30,
            resource_id: 'md-consult-room',
            programName: 'Повторна консультація',
            customer: { name: 'Конфлікт' }
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`
        });

        assert.equal(res.status, 409, JSON.stringify(res.data));
        assert.equal(res.data.success, false);
        assert.equal(res.data.code, 'booking_time_conflict');
        assert.equal(res.data.conflictBookingId, 'BK-2099-0001');
    });

    it('returns Maysternya availability slots with conflict booking ids', async () => {
        const res = await request('POST', '/api/leads/webhook/maysternya-availability', {
            date_from: '2099-06-14',
            date_to: '2099-06-14',
            duration: 60,
            resource_id: 'md-consult-room',
            timezone: 'Europe/Kyiv',
            business_context: 'maysternya_doli'
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.businessContext, 'maysternya_doli');
        assert.equal(res.data.resourceId, 'md-consult-room');
        assert.equal(res.data.resourceName, 'Олександр');
        assert.equal(res.data.duration, 60);
        assert.ok(Array.isArray(res.data.slots));
        assert.ok(res.data.slots.length > 0);

        const occupied = res.data.slots.find(slot => slot.date === '2099-06-14' && slot.time === '14:00');
        assert.ok(occupied, '14:00 slot should be present');
        assert.equal(occupied.available, false);
        assert.equal(occupied.conflictBookingId, 'BK-2099-0001');

        const free = res.data.slots.find(slot => slot.date === '2099-06-14' && slot.time === '15:00');
        assert.ok(free, '15:00 slot should be present');
        assert.equal(free.available, true);
        assert.equal(free.conflictBookingId, null);
        assert.equal(res.data.days[0].date, '2099-06-14');
    });

    it('rejects Maysternya availability webhook without provider token', async () => {
        const res = await request('POST', '/api/leads/webhook/maysternya-availability', {
            date_from: '2099-06-14',
            date_to: '2099-06-14',
            duration: 60,
            resource_id: 'md-consult-room'
        });

        assert.equal(res.status, 401);
    });

    it('creates room-bridge activity booking inside an existing banquet group atomically', async () => {
        const res = await request(
            'POST',
            '/api/banquets/BQ-SMOKE/activity-booking?businessContext=event_genix',
            {
                sourceBookingId: 'BK-SUMMARY',
                booking: {
                    date: '2099-06-20',
                    time: '16:15',
                    lineId: 'animator-3',
                    programId: 'quest_30',
                    programCode: 'Q30',
                    label: 'Quest(30)',
                    programName: 'Quest',
                    category: 'quest',
                    duration: 30,
                    price: 900,
                    hosts: 1,
                    room: 'Marvel',
                    status: 'confirmed',
                    kidsCount: 8,
                    groupName: 'Mia birthday',
                    extraData: { bookingPackage: { finalTotal: 900, menuPositions: [] } }
                },
                linkedBookings: [{
                    date: '2099-06-20',
                    time: '16:15',
                    lineId: 'animator-4',
                    programId: 'quest_30',
                    programCode: 'Q30',
                    label: 'Quest second host',
                    programName: 'Quest',
                    category: 'quest',
                    duration: 30,
                    price: 0,
                    hosts: 1,
                    secondAnimator: 'Animator 4',
                    room: 'Marvel',
                    status: 'confirmed',
                    groupName: 'Mia birthday'
                }]
            },
            withAuth()
        );

        assert.equal(res.status, 201, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.booking.serverVerified, true);
        assert.equal(res.data.booking.programId, 'quest_30');
        assert.equal(res.data.membership.role, 'activity');
        assert.equal(res.data.membership.bookingId, res.data.booking.id);
        assert.equal(res.data.linkedBookings.length, 1);
        assert.equal(res.data.linkedBookings[0].linkedTo, res.data.booking.id);
        assert.equal(res.data.compatibilityLink.relationType, 'banquet_activity');

        const membershipInsert = queries.find(q => /INSERT INTO banquet_group_bookings/i.test(q.text) && q.params[0] === 'BQ-SMOKE');
        assert.ok(membershipInsert);
        assert.equal(membershipInsert.params[2], res.data.booking.id);
        assert.notEqual(membershipInsert.params[2], res.data.linkedBookings[0].id);
        assert.ok(queries.some(q => /INSERT INTO booking_banquet_links/i.test(q.text)));
        const historyActions = queries
            .filter(q => /^INSERT INTO history/i.test(q.text))
            .map(q => q.params[1]);
        assert.ok(historyActions.includes('banquet_group_activity_booking_created'));
    });

    it('rejects banquet group payloads on legacy full booking create route', async () => {
        const res = await request(
            'POST',
            '/api/bookings/full?businessContext=event_genix',
            {
                main: {
                    date: '2099-06-20',
                    time: '16:15',
                    lineId: 'animator-3',
                    programId: 'quest_30',
                    programCode: 'Q30',
                    label: 'Quest(30)',
                    programName: 'Quest',
                    category: 'quest',
                    duration: 30,
                    price: 900,
                    hosts: 1,
                    room: 'Marvel',
                    status: 'confirmed',
                    extraData: {
                        banquetGroup: {
                            groupId: 'BQ-SMOKE',
                            sourceBookingId: 'BK-SUMMARY',
                            role: 'activity',
                            source: 'room_booking_animation_bridge'
                        }
                    }
                },
                linked: [],
                banquetActivities: []
            },
            withAuth()
        );

        assert.equal(res.status, 409, JSON.stringify(res.data));
        assert.equal(res.data.code, 'BANQUET_GROUP_ACTIVITY_REQUIRES_ATOMIC_ENDPOINT');
        assert.equal(queries.some(q => /INSERT INTO bookings/i.test(q.text)), false);
        assert.equal(queries.some(q => /INSERT INTO booking_banquet_links/i.test(q.text)), false);
    });

    it('accepts Maysternya Doli bot leads through the token-guarded universal webhook', async () => {
        const res = await request('POST', '/api/leads/webhook/universal?source=maysternya_bot', {
            external_id: '123456789',
            name: 'Марія Тест',
            phone: '+380501112233',
            telegram_id: '123456789',
            telegram_username: 'maria_test',
            whatsapp: '+380501112233',
            contact_channels: ['telegram', 'whatsapp'],
            request_topic: 'Натальна карта',
            session_type: 'повна сесія',
            booking_date: '2026-05-30',
            booking_time: '14:00',
            message: 'Хоче консультацію після оплати'
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`,
            'X-Business-Context': 'maysternya_doli'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.created, true);
        assert.equal(res.data.lead.id, 601);
        assert.equal(notifiedLeads.length, 1);

        const insert = queries.find(q => /INSERT INTO leads/i.test(q.text) && /source_channel/i.test(q.text));
        assert.ok(insert);
        assert.equal(insert.params[0], 'maysternya_doli');
        assert.equal(insert.params[3], '123456789');
        assert.equal(insert.params[5], 'maysternya_bot');
        assert.equal(insert.params[6], '123456789');
        assert.match(insert.params[7], /Тип сесії: повна сесія/);
        assert.match(insert.params[7], /Запис: 2026-05-30 14:00/);
    });

    it('accepts Maysternya Doli bot CRM event envelopes and preserves hook metadata', async () => {
        const res = await request('POST', '/api/leads/webhook/universal?source=maysternya_bot', {
            event_type: 'lead_submitted',
            event_id: 'evt-md-1',
            payload: {
                lead: {
                    external_id: 'bot-envelope-1',
                    name: 'Олена Бот',
                    telegram: {
                        id: '987654321',
                        username: 'olena_bot'
                    }
                },
                booking: {
                    id: 'bk-101',
                    date: '2026-06-20',
                    time: '15:30',
                    service: 'Натальна карта'
                },
                request_topic: 'Натальна карта',
                message: 'Прийшло з бота'
            }
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.created, true);

        const insert = queries.find(q => /INSERT INTO leads/i.test(q.text) && /source_channel/i.test(q.text));
        assert.ok(insert);
        assert.equal(insert.params[0], 'maysternya_doli');
        assert.equal(insert.params[1], 'Олена Бот');
        assert.equal(insert.params[3], '987654321');
        assert.equal(insert.params[5], 'maysternya_bot');
        assert.equal(insert.params[6], 'bot-envelope-1');
        assert.match(insert.params[7], /CRM event: lead_submitted/);
        assert.match(insert.params[7], /Booking ID: bk-101/);
        assert.match(insert.params[7], /Запис: 2026-06-20 15:30/);
        const rawPayload = JSON.parse(insert.params[8]);
        assert.equal(rawPayload.event_type, 'lead_submitted');
        assert.equal(rawPayload.normalized.crm_event_type, 'lead_submitted');
        assert.equal(rawPayload.normalized.crm_event_id, 'evt-md-1');
        assert.equal(rawPayload.normalized.crm_booking_id, 'bk-101');
        assert.equal(rawPayload.normalized.booking_date, '2026-06-20');
        assert.equal(rawPayload.normalized.booking_time, '15:30');
    });

    it('routes Maysternya Doli website leads into the Maysternya business context', async () => {
        const res = await request('POST', '/api/leads/webhook/universal?source=maysternya_site', {
            external_id: 'site-inquiry-1',
            name: 'Site Lead',
            contact: '+380501112255',
            email: 'site@example.com',
            page: 'https://www.maisterniadoli.com/',
            contact_channels: ['site_form', 'whatsapp'],
            utm: {
                source: 'google',
                medium: 'cpc',
                campaign: 'natal'
            },
            message: 'Website inquiry'
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`,
            'X-Business-Context': 'event_genix'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.created, true);

        const insert = queries.find(q => /INSERT INTO leads/i.test(q.text) && /source_channel/i.test(q.text));
        assert.ok(insert);
        assert.equal(insert.params[0], 'maysternya_doli');
        assert.equal(insert.params[2], '+380501112255');
        assert.equal(insert.params[5], 'maysternya_site');
        assert.equal(insert.params[6], 'site-inquiry-1');
        const rawPayload = JSON.parse(insert.params[8]);
        assert.equal(rawPayload.contact, '+380501112255');
        assert.equal(rawPayload.page, 'https://www.maisterniadoli.com/');
        assert.deepEqual(rawPayload.contact_channels, ['site_form', 'whatsapp']);
        assert.deepEqual(rawPayload.utm, { source: 'google', medium: 'cpc', campaign: 'natal' });
    });

    it('creates a website lead when no open lead has the phone in the last 7 days', async () => {
        const res = await request('POST', '/api/leads/webhook/universal?source=maysternya_site', {
            name: 'New Phone Lead',
            contact: '+380501112255',
            message: 'First inquiry from this phone'
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.created, true);

        const lock = queries.find(q => /pg_advisory_xact_lock/i.test(q.text));
        assert.deepEqual(lock.params, ['lead-intake:maysternya_doli:380501112255']);
        const phoneLookup = queries.find(q => /SELECT id FROM leads/i.test(q.text) && /regexp_replace\(COALESCE\(phone/i.test(q.text));
        assert.ok(phoneLookup, 'webhook dedup checks the normalized phone');
        assert.deepEqual(phoneLookup.params, ['maysternya_doli', '380501112255', ['booked', 'closed', 'lost'], 7]);
        const insert = queries.find(q => /INSERT INTO leads/i.test(q.text) && /source_channel/i.test(q.text));
        assert.ok(insert);
        assert.equal(insert.params[2], '+380501112255');
        assert.equal(insert.params[6], null);
        assert.ok(queries.indexOf(lock) < queries.indexOf(phoneLookup), 'the phone lock is taken before the lookup');
        assert.ok(queries.some(q => q.text === 'COMMIT'));
    });

    it('updates the open lead when the same phone repeats within 7 days', async () => {
        const res = await request('POST', '/api/leads/webhook/universal?source=maysternya_site', {
            name: 'Repeat Phone Lead',
            contact: '050 111 99 99',
            message: 'Second inquiry from the same phone'
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.created, false);
        assert.equal(res.data.updated, true);
        assert.equal(res.data.lead.id, 777);
        assert.equal(notifiedLeads.length, 0, 'a repeat request is not announced as a new lead');
        assert.ok(!queries.some(q => /INSERT INTO leads/i.test(q.text)));

        const update = queries.find(q => /UPDATE leads/i.test(q.text) && /raw_payload/i.test(q.text));
        assert.ok(update);
        assert.equal(update.params[11], 777);
        assert.equal(update.params[12], 'maysternya_doli');
        assert.equal(update.params[13], true, 'a phone match keeps the lead channel and external id');
        assert.match(update.params[9], /Second inquiry from the same phone/);
    });

    it('takes the webhook business from the token, never from the request', async () => {
        const res = await request('POST', '/api/leads/webhook/universal?source=tiktok&businessContext=dar', {
            name: 'Token Business Lead',
            external_id: 'token-business-1',
            businessContext: 'maysternya_doli',
            business_context: 'dar'
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`,
            'x-business-context': 'dar'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        const insert = queries.find(q => /INSERT INTO leads/i.test(q.text) && /source_channel/i.test(q.text));
        assert.ok(insert);
        assert.equal(insert.params[0], 'event_genix');
    });

    it('validates universal website leads in dry-run mode without writing to the CRM', async () => {
        const res = await request('POST', '/api/leads/webhook/universal?source=maysternya_site&dryRun=true', {
            external_id: 'site-dry-run',
            name: 'Dry Run Lead',
            phone: '+380501112266',
            topic: 'Dry topic',
            message: 'Dry message',
            page: 'https://www.maisterniadoli.com/',
            contact_channels: ['site_form'],
            utm: { source: 'codex' }
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.dryRun, true);
        assert.equal(res.data.created, false);
        assert.equal(res.data.lead, null);
        assert.equal(res.data.preview.businessContext, 'maysternya_doli');
        assert.equal(res.data.preview.sourceChannel, 'maysternya_site');
        assert.equal(res.data.preview.externalId, 'site-dry-run');
        assert.equal(res.data.preview.topic, 'Dry topic');
        assert.equal(res.data.preview.message, 'Dry message');
        assert.deepEqual(res.data.preview.contactChannels, ['site_form']);
        assert.deepEqual(res.data.preview.utm, { source: 'codex' });
        assert.equal(queries.length, 0);
        assert.equal(notifiedLeads.length, 0);
    });

    it('rejects the universal lead webhook without the shared webhook token', async () => {
        const res = await request('POST', '/api/leads/webhook/universal?source=maysternya_bot', {
            external_id: 'missing-token',
            name: 'No Token'
        });

        assert.equal(res.status, 401);
    });

    it('upserts Maysternya Doli bot leads by external_id without mixing business contexts', async () => {
        const res = await request('POST', '/api/leads/webhook/universal?source=maysternya_bot', {
            external_id: 'existing-external',
            name: 'Existing MD Lead',
            phone: '+380501112244',
            telegram_id: '123456780',
            request_topic: 'Updated topic',
            session_type: 'znaiomstvo',
            booking_date: '2026-05-31',
            booking_time: '12:00',
            message: 'Updated comment'
        }, {
            Authorization: `Bearer ${TEST_UNIVERSAL_WEBHOOK_TOKEN}`,
            'X-Business-Context': 'event_genix'
        });

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.created, false);
        assert.equal(res.data.updated, true);
        assert.equal(notifiedLeads.length, 0);

        const lookup = queries.find(q => /SELECT id FROM leads/i.test(q.text) && /external_id = \$2/i.test(q.text));
        assert.ok(lookup);
        assert.equal(lookup.params[0], 'maysternya_doli');
        assert.equal(lookup.params[1], 'existing-external');
        assert.equal(lookup.params[2], 'maysternya_bot');

        const update = queries.find(q => /UPDATE leads/i.test(q.text) && /raw_payload/i.test(q.text));
        assert.ok(update);
        assert.equal(update.params[11], 777);
        assert.equal(update.params[12], 'maysternya_doli');
        assert.match(update.params[9], /Updated topic/);
    });

    it('requires bearer auth for package catalog reads and mutations', async () => {
        const noAuthRead = await request('GET', '/api/packages');
        assert.equal(noAuthRead.status, 401);

        const list = await request('GET', '/api/packages', undefined, withAuth());
        assert.equal(list.status, 200, JSON.stringify(list.data));
        assert.equal(list.data.success, true);
        assert.equal(list.data.packages[0].code, 'demo');

        const noAuthPost = await request('POST', '/api/packages', { code: 'x', name: 'X' });
        assert.equal(noAuthPost.status, 401);

        const queryTokenRead = await request('GET', `/api/packages?token=${authToken}`);
        assert.equal(queryTokenRead.status, 401);

        const queryTokenPost = await request('POST', `/api/packages?token=${authToken}`, { code: 'x', name: 'X' });
        assert.equal(queryTokenPost.status, 401);
    });

    it('keeps protected task/user route smoke behind bearer auth', async () => {
        const blocked = await request('GET', '/api/tasks/permissions');
        assert.equal(blocked.status, 401);

        const taskPerms = await request('GET', '/api/tasks/permissions', undefined, withAuth());
        assert.equal(taskPerms.status, 200, JSON.stringify(taskPerms.data));
        assert.equal(taskPerms.data.success, true);
        assert.equal(taskPerms.data.role, 'creator');
        assert.equal(taskPerms.data.permissions.canCreateTasks, true);

        const roles = await request('GET', '/api/users/roles', undefined, withAuth());
        assert.equal(roles.status, 200, JSON.stringify(roles.data));
        assert.ok(roles.data.hierarchy.includes('creator'));
        assert.ok(roles.data.hierarchy.includes('security'));
        assert.ok(roles.data.pageAccess['/dashboard']);
        assert.ok(roles.data.pageAccess['/sales-funnel']);
        assert.equal(roles.data.pageAccess['/leads'], undefined);
        assert.ok(roles.data.pageAccess['/staff'].includes('security'));
        assert.ok(roles.data.pageAccess['/tasks'].includes('waiter'));
        assert.ok(roles.data.actionPermissions.create_booking);
    });

    it('keeps HR offboarding readiness connected to resources, accounts, and document alerts', async () => {
        const res = await request('GET', '/api/hr/staff/42/offboarding-readiness', undefined, withAuth());
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.data.open_resource_count, 1);
        assert.equal(res.data.data.active_account_count, 1);
        assert.equal(res.data.data.document_alert_count, 1);
        assert.equal(res.data.data.disable_available, true);
        assert.equal(res.data.data.open_resources[0].title, 'Рація складу');
        assert.equal(res.data.data.active_accounts[0].username, 'offboard.employee');
        assert.equal(res.data.data.document_alerts[0].title, 'Медкнижка 2026');
    });

    it('completes HR offboarding without active CRM accounts for none, review, and disable actions', async () => {
        const readiness = await request('GET', '/api/hr/staff/48/offboarding-readiness', undefined, withAuth());
        assert.equal(readiness.status, 200, JSON.stringify(readiness.data));
        assert.equal(readiness.data.success, true);
        assert.equal(readiness.data.data.active_account_count, 0);
        assert.equal(readiness.data.data.disable_available, true);
        assert.equal(readiness.data.data.disable_requires_manage_accounts, false);

        for (const scenario of [
            { staffId: 48, accountAction: 'none', reason: 'Завершення за домовленістю' },
            { staffId: 49, accountAction: 'review', reason: 'Не пройшов випробувальний термін' },
            { staffId: 50, accountAction: 'disable', reason: 'Завершення без активного CRM-акаунта' }
        ]) {
            queries.length = 0;
            const res = await request('POST', `/api/hr/staff/${scenario.staffId}/offboarding`, {
                effective_date: '2099-06-06',
                target_pool_status: 'reserve',
                account_action: scenario.accountAction,
                reason: scenario.reason
            }, withAuth());

            assert.equal(res.status, 200, JSON.stringify(res.data));
            assert.equal(res.data.success, true);
            assert.equal(res.data.data.account_action, 'disable');
            assert.equal(res.data.staff.is_active, false);
            assert.equal(res.data.staff.termination_reason, scenario.reason);
            assert.equal(res.data.disabled_accounts, 0);
            assert.ok(queries.some(q => /INSERT INTO staff_offboarding_events[\s\S]*VALUES \(\$1::int, 'completed', \$2::date, \$3::text, \$4::text, \$5::text, true, \$6::int, \$7::text, \$8::text, \$8::text\)/i.test(q.text)));
            assert.ok(queries.some(q => /hr_pool_status = \$2::text[\s\S]*blacklist_reason = CASE WHEN \$2::text = 'blacklisted' THEN \$3::text ELSE NULL END[\s\S]*termination_date = \$4::date/i.test(q.text)));
            assert.equal(queries.some(q => /UPDATE users SET is_active = false/i.test(q.text)), false);
        }
    });

    it('blocks HR-only offboarding from disabling linked CRM accounts without manage_accounts', async () => {
        queries.length = 0;
        const res = await request('POST', '/api/hr/staff/42/offboarding', {
            effective_date: '2099-06-06',
            target_pool_status: 'reserve',
            account_action: 'none',
            reason: 'HR cannot disable CRM account directly'
        }, withAuth({}, 'hr'));

        assert.equal(res.status, 403, JSON.stringify(res.data));
        assert.match(res.data.error, /manage_accounts/);
        assert.equal(queries.some(q => /UPDATE users SET is_active = false/i.test(q.text)), false);
        assert.equal(queries.some(q => /INSERT INTO staff_offboarding_events/i.test(q.text)), false);
    });

    it('automatically deactivates linked CRM account, profile, tokens, and audit when HR offboarding omits account action', async () => {
        const res = await request('POST', '/api/hr/staff/42/offboarding', {
            effective_date: '2099-06-06',
            target_pool_status: 'reserve',
            reason: 'Завершення тестової співпраці',
            notes: 'route smoke'
        }, withAuth());

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.open_resource_count, 1);
        assert.equal(res.data.disabled_accounts, 1);
        assert.deepEqual(res.data.disabled_account_usernames, ['offboard.employee']);
        assert.deepEqual(res.data.schedule_cleanup, {
            hr_shifts: 2,
            staff_schedule: 3,
            from_date: '2099-06-06',
            dates: [],
            roster_reconciliation: []
        });
        assert.ok(queries.some(q => /UPDATE users SET is_active = false, session_revoked_at = GREATEST\(clock_timestamp\(\), session_revoked_at \+ INTERVAL '1 microsecond'\)/i.test(q.text)));
        assert.ok(queries.some(q => /UPDATE employee_profiles SET is_active = false WHERE staff_id = \$1 AND COALESCE\(is_active, true\) = true RETURNING id, user_id/i.test(q.text)));
        assert.ok(queries.some(q => /UPDATE refresh_tokens SET revoked_at = NOW\(\)/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO account_security_events/i.test(q.text) && q.params[4] === 'account_deactivated' && q.params[5] === 'hr_offboarding'));
        assert.ok(queries.some(q => /INSERT INTO hr_audit_log/i.test(q.text) && q.params[0] === 'staff_offboarding_complete'));
    });

    it('blocks HR offboarding from disabling protected creator or current CRM accounts', async () => {
        const protectedCreator = await request('POST', '/api/hr/staff/43/offboarding', {
            effective_date: '2099-06-06',
            target_pool_status: 'reserve',
            account_action: 'review',
            reason: 'Creator should stay protected'
        }, withAuth());
        assert.equal(protectedCreator.status, 409, JSON.stringify(protectedCreator.data));
        assert.match(protectedCreator.data.error, /Creator-акаунт/);

        queries.length = 0;
        const currentUser = await request('POST', '/api/hr/staff/44/offboarding', {
            effective_date: '2099-06-06',
            target_pool_status: 'reserve',
            account_action: 'disable',
            reason: 'Current user should stay protected'
        }, withAuth());
        assert.equal(currentUser.status, 409, JSON.stringify(currentUser.data));
        assert.match(currentUser.data.error, /власний CRM-акаунт/);
        assert.equal(queries.some(q => /UPDATE users SET is_active = false/i.test(q.text)), false);
        assert.equal(queries.some(q => /INSERT INTO staff_offboarding_events/i.test(q.text)), false);
    });

    it('keeps HR-only rehire from reactivating linked CRM accounts without manage_accounts', async () => {
        queries.length = 0;
        const res = await request('PUT', '/api/hr/staff/46/status', {
            is_active: true
        }, withAuth({}, 'hr'));

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.reactivated_accounts, 0);
        assert.equal(res.data.account_reactivation_blocked, true);
        assert.equal(res.data.account_reactivation_blockers[0].block_reason, 'requires_manage_accounts');
        assert.equal(queries.some(q => /UPDATE users SET is_active = true/i.test(q.text)), false);
        assert.equal(queries.some(q => /UPDATE employee_profiles SET is_active = true/i.test(q.text)), false);
    });

    it('lets account managers reactivate linked CRM accounts during staff rehire', async () => {
        queries.length = 0;
        const res = await request('PUT', '/api/hr/staff/47/status', {
            is_active: true
        }, withAuth());

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.reactivated_accounts, 1);
        assert.deepEqual(res.data.reactivated_account_usernames, ['rehire.creator.allowed']);
        assert.equal(res.data.account_reactivation_blocked, false);
        assert.ok(queries.some(q => /UPDATE employee_profiles SET is_active = true WHERE staff_id = \$1 AND user_id = ANY\(\$2::int\[\]\)/i.test(q.text)));
        assert.ok(queries.some(q => /UPDATE users SET is_active = true WHERE id = ANY\(\$1::int\[\]\)/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO account_security_events/i.test(q.text) && q.params[4] === 'account_activated' && q.params[5] === 'hr_rehire'));
    });

    it('assigns HR onboarding responsible owners and syncs canonical tasks without duplicates', async () => {
        const guarded = await request('GET', '/api/hr/onboarding', undefined, withAuth());
        assert.equal(guarded.status, 403);
        routeSmokeOnboardingHandlerMode = true;
        const owners = await request('GET', '/api/hr/onboarding/responsible-candidates', undefined, withAuth());
        assert.equal(owners.status, 200, JSON.stringify(owners.data));
        assert.equal(owners.data.success, true);
        assert.deepEqual(owners.data.data.map(user => user.id), [2, 3]);
        assert.equal(owners.data.meta.canonicalOwnerField, 'tasks.owner_user_id');

        queries.length = 0;
        const rejectedStart = await request('POST', '/api/hr/onboarding/start', {
            staff_id: 45,
            template_id: 11
        }, withAuth());
        assert.equal(rejectedStart.status, 400, JSON.stringify(rejectedStart.data));
        assert.match(rejectedStart.data.error, /responsible_user_id/);
        assert.equal(queries.some(q => /INSERT INTO onboarding_progress/i.test(q.text)), false);
        assert.equal(queries.some(q => /INSERT INTO tasks \((?:business_context, )?title, description, date, priority/i.test(q.text)), false);

        queries.length = 0;
        const assigned = await request('PUT', '/api/hr/staff/45/onboarding-assignment', {
            responsible_user_id: 2,
            template_id: 11
        }, withAuth());
        assert.equal(assigned.status, 200, JSON.stringify(assigned.data));
        assert.equal(assigned.data.success, true);
        assert.equal(assigned.data.progress.responsible_user_id, 2);
        assert.equal(assigned.data.taskSync.created_count, 4);
        assert.equal(assigned.data.progress.active_task_count, 4);
        assert.ok(queries.some(q => /^BEGIN$/i.test(q.text)));
        assert.ok(queries.some(q => /^COMMIT$/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO onboarding_progress/i.test(q.text)));
        assert.equal(queries.filter(q => /INSERT INTO tasks \((?:business_context, )?title, description, date, priority/i.test(q.text)).length, 4);

        queries.length = 0;
        const repeated = await request('PUT', '/api/hr/staff/45/onboarding-assignment', {
            responsible_user_id: 2,
            template_id: 11
        }, withAuth());
        assert.equal(repeated.status, 200, JSON.stringify(repeated.data));
        assert.equal(repeated.data.success, true);
        assert.equal(repeated.data.action, 'confirmed');
        assert.equal(repeated.data.taskSync.created_count, 0);
        assert.equal(repeated.data.taskSync.updated_count, 4);
        assert.equal(queries.filter(q => /INSERT INTO tasks \((?:business_context, )?title, description, date, priority/i.test(q.text)).length, 0);

        queries.length = 0;
        const reassigned = await request('PUT', '/api/hr/staff/45/onboarding-assignment', {
            responsible_user_id: 3,
            template_id: 11
        }, withAuth());
        assert.equal(reassigned.status, 200, JSON.stringify(reassigned.data));
        assert.equal(reassigned.data.success, true);
        assert.equal(reassigned.data.action, 'reassigned');
        assert.equal(reassigned.data.progress.responsible_user_id, 3);
        assert.equal(reassigned.data.taskSync.created_count, 0);
        assert.equal(reassigned.data.taskSync.updated_count, 4);
        assert.ok(queries.some(q => /UPDATE tasks SET title = \$2,/i.test(q.text)));
        assert.equal(queries.filter(q => /INSERT INTO task_action_history/i.test(q.text) && q.params[1] === 'task_owner_reassigned').length, 4);

        const list = await request('GET', '/api/hr/onboarding', undefined, withAuth());
        assert.equal(list.status, 200, JSON.stringify(list.data));
        assert.equal(list.data.success, true);
        assert.equal(list.data.data[0].responsible_username, 'mentor');
        assert.equal(list.data.data[0].generated_task_count, 4);
        assert.equal(list.data.data[0].active_task_count, 4);
    });

    it('keeps general and profession-scoped onboarding independent and profession checklist canonical', async () => {
        routeSmokeOnboardingHandlerMode = true;
        queries.length = 0;
        const animator = await request('POST', '/api/hr/onboarding/start', {
            staff_id: 45,
            profession_key: 'animator',
            responsible_user_id: 2
        }, withAuth());
        assert.equal(animator.status, 200, JSON.stringify(animator.data));
        assert.equal(animator.data.progress.scope, 'profession');
        assert.equal(animator.data.progress.profession_key, 'animator');
        assert.equal(animator.data.progress.items.length, 2);
        assert.equal(animator.data.progress.total_items, 2);
        assert.equal(animator.data.taskSync.created_count, 4);
        assert.ok(queries.some(q => /INSERT INTO onboarding_progress/i.test(q.text) && q.params[2] === 'animator' && q.params[3] === '[]'));
        assert.ok(queries.some(q => {
            if (!/INSERT INTO tasks/i.test(q.text)) return false;
            const titleIndex = /^INSERT INTO tasks \(business_context,/i.test(q.text.trim()) ? 1 : 0;
            return String(q.params[titleIndex]).includes('(Аніматор)');
        }));

        queries.length = 0;
        const barista = await request('POST', '/api/hr/onboarding/start', {
            staff_id: 45,
            profession_key: 'barista',
            responsible_user_id: 3
        }, withAuth());
        assert.equal(barista.status, 200, JSON.stringify(barista.data));
        assert.equal(barista.data.progress.profession_key, 'barista');
        assert.equal(barista.data.progress.responsible_user_id, 3);
        assert.equal(barista.data.taskSync.created_count, 4);

        queries.length = 0;
        const repeated = await request('POST', '/api/hr/onboarding/start', {
            staff_id: 45,
            profession_key: 'animator',
            responsible_user_id: 2
        }, withAuth());
        assert.equal(repeated.status, 200, JSON.stringify(repeated.data));
        assert.equal(repeated.data.action, 'confirmed');
        assert.equal(repeated.data.taskSync.created_count, 0);
        assert.equal(queries.some(q => /INSERT INTO onboarding_progress/i.test(q.text)), false);

        const rejected = await request('POST', '/api/hr/onboarding/start', {
            staff_id: 45,
            profession_key: 'cook',
            responsible_user_id: 2
        }, withAuth());
        assert.equal(rejected.status, 409, JSON.stringify(rejected.data));
        assert.equal(rejected.data.code, 'PROFESSION_NOT_ASSIGNED');

        const checked = await request('PUT', '/api/hr/staff/45/profession-checklist', {
            profession_key: 'animator',
            checklist_key: 'chk_animator_intro',
            title: 'Вступ у роль аніматора',
            completed: true
        }, withAuth());
        assert.equal(checked.status, 200, JSON.stringify(checked.data));
        assert.equal(checked.data.item.itemKey, 'chk_animator_intro');
        assert.equal(checked.data.item.title, 'Animator role introduction');
        assert.equal(checked.data.onboarding.profession_key, 'animator');
        assert.equal(checked.data.onboarding.completed_items, 1);
        assert.equal(checked.data.onboarding.status, 'in_progress');

        const processes = await request('GET', '/api/hr/staff/45/onboarding-processes', undefined, withAuth());
        assert.equal(processes.status, 200, JSON.stringify(processes.data));
        assert.equal(processes.data.data.general.responsible_user_id, 3);
        assert.deepEqual(processes.data.data.professions.map(item => item.profession_key).sort(), ['animator', 'barista']);
        const animatorProcess = processes.data.data.professions.find(item => item.profession_key === 'animator');
        const baristaProcess = processes.data.data.professions.find(item => item.profession_key === 'barista');
        assert.equal(animatorProcess.completed_items, 1);
        assert.equal(baristaProcess.completed_items, 0);
        assert.equal(baristaProcess.responsible_user_id, 3);

        queries.length = 0;
        const completed = await request('PUT', '/api/hr/staff/45/profession-checklist', {
            profession_key: 'animator',
            checklist_key: 'chk_animator_trial',
            title: 'Пробна зміна аніматора',
            completed: true
        }, withAuth());
        assert.equal(completed.status, 200, JSON.stringify(completed.data));
        assert.equal(completed.data.item.itemKey, 'chk_animator_trial');
        assert.equal(completed.data.onboarding.status, 'completed');
        assert.ok(queries.some(q => /INSERT INTO hr_audit_log/i.test(q.text) && q.params[0] === 'profession_onboarding_completed'));
    });

    it('exposes typed task operations endpoints behind object visibility', async () => {
        const owners = await request('GET', '/api/tasks/owners', undefined, withAuth({}, 'manager'));
        assert.equal(owners.status, 200, JSON.stringify(owners.data));
        assert.equal(owners.data.success, true);
        assert.deepEqual(owners.data.users.map(user => user.id), [2, 3]);
        assert.equal(owners.data.meta.canonicalField, 'tasks.owner_user_id');

        const history = await request('GET', '/api/tasks/1/history?limit=5', undefined, withAuth());
        assert.equal(history.status, 200, JSON.stringify(history.data));
        assert.equal(history.data.success, true);
        assert.equal(history.data.meta.source, 'task_action_history');
        assert.equal(history.data.history[0].actionType, 'task_completed');

        queries.length = 0;
        const completed = await request('POST', '/api/tasks/1/complete', { sourceSurface: 'task_page' }, withAuth());
        assert.equal(completed.status, 200, JSON.stringify(completed.data));
        assert.equal(completed.data.success, true);
        assert.equal(completed.data.historyEvent.actionType, 'task_completed');
        assert.ok(queries.some(q => /UPDATE tasks/i.test(q.text) && /SET status = 'done'/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO task_action_history/i.test(q.text)));

        const completedLegacy = await request('POST', '/api/tasks/99/complete', { sourceSurface: 'task_page' }, withAuth());
        assert.equal(completedLegacy.status, 200, JSON.stringify(completedLegacy.data));
        assert.equal(completedLegacy.data.task.status, 'done');
        assert.equal(completedLegacy.data.task.reportId, null);
        assert.equal(completedLegacy.data.task.control_meta.reportRequired, true);
    });

    it('regresses Profile My Day complete -> undo through canonical task status', async () => {
        queries.length = 0;
        const created = await request('POST', '/api/tasks', {
            title: 'Profile My Day undo regression',
            ownerUserId: 1,
            category: 'personal',
            task_mode: 'personal',
            task_kind: 'action',
            visibility: 'me_only',
            date: '2099-06-03',
            source_type: 'manual',
            source_module: 'profile_my_cabinet',
            source_surface: 'profile_my_cabinet'
        }, withAuth({}, 'creator'));
        assert.equal(created.status, 200, JSON.stringify(created.data));
        assert.equal(created.data.success, true);
        assert.equal(created.data.task.status, 'todo');

        const taskId = created.data.task.id;
        const completed = await request('POST', `/api/tasks/${taskId}/complete`, {
            sourceSurface: 'profile_my_cabinet'
        }, withAuth({}, 'creator'));
        assert.equal(completed.status, 200, JSON.stringify(completed.data));
        assert.equal(completed.data.success, true);
        assert.equal(completed.data.task.status, 'done');
        assert.ok(completed.data.task.completedAt, 'complete should set completedAt');
        assert.equal(completed.data.meta.canonicalField, 'tasks.status');

        const undone = await request('PATCH', `/api/tasks/${taskId}/status`, {
            status: 'todo',
            sourceSurface: 'profile_my_cabinet'
        }, withAuth({}, 'creator'));
        assert.equal(undone.status, 200, JSON.stringify(undone.data));
        assert.equal(undone.data.success, true);
        assert.equal(undone.data.task.status, 'todo');
        assert.equal(undone.data.task.completedAt, null);
        assert.notEqual(undone.data.task.workflowState, 'done');
        assert.equal(undone.data.meta.canonicalField, 'tasks.status');
        assert.ok(queries.some(q => /^UPDATE tasks SET status=\$1/i.test(q.text) && q.params[0] === 'todo'));
    });

    it('lets lead roles load assignable users without opening user management', async () => {
        const assignees = await request('GET', '/api/leads/assignees', undefined, withAuth({}, 'manager'));
        assert.equal(assignees.status, 200, JSON.stringify(assignees.data));
        assert.equal(assignees.data.success, true);
        assert.deepEqual(assignees.data.users.map(u => u.id), [2, 3]);

        const users = await request('GET', '/api/users', undefined, withAuth({}, 'manager'));
        assert.equal(users.status, 403);
    });

    it('paginates lead kanban rows beyond the old 200 hard cap and keeps budget metadata', async () => {
        queries.length = 0;
        const res = await request('GET', '/api/leads?order=kanban&limit=999&offset=500', undefined, withAuth({}, 'manager'));
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.leads.length, 150);
        assert.equal(res.data.leads[0].budget_approx, 1200);
        assert.deepEqual(res.data.pagination, {
            total: 650,
            limit: 500,
            offset: 500,
            nextOffset: 650,
            hasMore: false
        });
        const listQuery = queries.find(q => /COALESCE\(l\.potential_value, latest_card\.budget_approx\) AS budget_approx/i.test(q.text));
        assert.ok(listQuery);
        assert.equal(listQuery.params.at(-2), 500);
        assert.equal(listQuery.params.at(-1), 500);
    });

    it('treats empty lead_type as quality in the lead list filter', async () => {
        queries.length = 0;
        const res = await request('GET', '/api/leads?lead_type=quality&limit=500&offset=0', undefined, withAuth({}, 'manager'));

        assert.equal(res.status, 200, JSON.stringify(res.data));
        const listQuery = queries.find(q => /FROM leads l/i.test(q.text) && /ORDER BY l\.created_at DESC/i.test(q.text));
        assert.ok(listQuery);
        assert.match(listQuery.text, /COALESCE\(NULLIF\(l\.lead_type, ''\), 'quality'\) = \$\d+/i);
    });

    it('filters unrated leads by the marker and keeps them inside quality (EG-L10)', async () => {
        queries.length = 0;
        const res = await request('GET', '/api/leads?lead_type=unrated&limit=500&offset=0', undefined, withAuth({}, 'manager'));

        assert.equal(res.status, 200, JSON.stringify(res.data));
        const listQuery = queries.find(q => /FROM leads l/i.test(q.text) && /ORDER BY l\.created_at DESC/i.test(q.text));
        assert.ok(listQuery);
        assert.match(listQuery.text, /COALESCE\(NULLIF\(l\.lead_type, ''\), 'quality'\) = \$\d+ AND l\.lead_type_unrated/i);
        assert.ok(listQuery.params.includes('quality'));
        assert.ok(!listQuery.params.includes('unrated'));
    });

    it('searches lead rows through linked customers without duplicating pagination', async () => {
        queries.length = 0;
        const res = await request('GET', '/api/leads?search=LinkedCustomerNeedle&limit=10&offset=0', undefined, withAuth({}, 'manager'));

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.deepEqual(res.data.leads.map(lead => lead.id), [901]);
        assert.deepEqual(res.data.pagination, {
            total: 1,
            limit: 10,
            offset: 0,
            nextOffset: 1,
            hasMore: false
        });

        const countQuery = queries.find(q => /SELECT COUNT\(\*\)::int AS total\s+FROM leads l/i.test(q.text) && q.params.includes('%LinkedCustomerNeedle%'));
        const listQuery = queries.find(q => /COALESCE\(l\.potential_value, latest_card\.budget_approx\) AS budget_approx/i.test(q.text) && q.params.includes('%LinkedCustomerNeedle%'));
        assert.ok(countQuery, 'lead search should count against the canonical leads table');
        assert.ok(listQuery, 'lead search should list canonical lead rows');
        for (const query of [countQuery, listQuery]) {
            assert.match(query.text, /EXISTS \( SELECT 1 FROM customers c WHERE c\.lead_id = l\.id/i);
            assert.match(query.text, /EXISTS \( SELECT 1 FROM lead_customer_links lcl JOIN customers c ON c\.id = lcl\.customer_id WHERE lcl\.lead_id = l\.id/i);
            assert.doesNotMatch(query.text, /FROM leads l\s+(?:INNER\s+|LEFT\s+)?JOIN\s+(?:customers|lead_customer_links)/i);
        }
    });

    it('composes the lead manager workspace from the canonical pipeline stage', async () => {
        const res = await request('GET', '/api/leads/501/workspace', undefined, withAuth({}, 'manager'));
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.workspace.contract.version, 'lead_workspace_v1');
        assert.equal(res.data.workspace.contract.schemaChangeRequired, false);
        assert.deepEqual(res.data.workspace.contract.children.sourceOrder, [
            'customer.children',
            'lead.celebrants',
            'customer.childName'
        ]);
        assert.equal(res.data.workspace.contract.children.canonicalSource, 'customer_children');
        assert.equal(res.data.workspace.contract.notes.mergePolicy, 'render_as_separate_sections');
        assert.deepEqual(res.data.workspace.contract.notes.childNotePaths, [
            'customer.children[].note',
            'lead.celebrants[].notes'
        ]);
        assert.equal(res.data.workspace.canonical.statusField, 'pipeline_stage');
        assert.equal(res.data.workspace.canonical.stage, 'contacted');
        assert.equal(res.data.workspace.canonical.aggregateStatus, 'contact');
        assert.equal(res.data.workspace.lead.businessContext, 'event_genix');
        assert.equal(res.data.workspace.lead.externalId, 'workspace-external');
        assert.equal(res.data.workspace.lead.inquiryId, 'workspace-inquiry');
        assert.equal(res.data.workspace.lead.page, 'https://www.maisterniadoli.com/');
        assert.equal(res.data.workspace.lead.topic, 'Натальна консультація');
        assert.equal(res.data.workspace.lead.message, 'Хочу запис у Майстерні');
        assert.equal(res.data.workspace.lead.sessionType, 'full');
        assert.deepEqual(res.data.workspace.lead.contactChannels, ['site_form', 'whatsapp']);
        assert.deepEqual(res.data.workspace.lead.utm, { source: 'google', campaign: 'natal' });
        assert.equal(res.data.workspace.customer.id, 701);
        assert.equal(res.data.workspace.customer.children.length, 2);
        assert.deepEqual(res.data.workspace.customer.children.map(child => child.name), ['Mia', 'Leo']);
        assert.deepEqual(res.data.workspace.customer.children.map(child => child.note), ['Allergic to peanuts', 'Prefers Spider-Man']);
        assert.equal(res.data.workspace.customer.childName, 'Mia');
        assert.equal(res.data.workspace.customer.childBirthday, '2099-05-12');
        assert.equal(res.data.workspace.customer.childNameDisplay, 'Mia, Leo');
        assert.equal(res.data.workspace.customer.childBirthdayDisplay, '2099-05-12, 2099-05-14');
        assert.ok(queries.some(q => /FROM customer_children/i.test(q.text) && Number(q.params[0]) === 701));
        assert.equal(res.data.workspace.bookings[0].id, 'BK-WS');
        assert.equal(res.data.workspace.bookings[0].isLeadBooking, true);
        assert.equal(res.data.workspace.customerChoices[0].linked, true);
        assert.equal(res.data.workspace.tasks[0].sourceType, 'lead');
        assert.equal(res.data.workspace.conversations[0].channel, 'telegram');
        assert.equal(res.data.workspace.conversations[0].confidence, 'confirmed');
        assert.equal(res.data.workspace.conversationContext.resolution.reason, 'primary');
        assert.equal(res.data.workspace.conversations[0].replyOwner, 'Dasha Manager');
        assert.equal(res.data.workspace.conversations[0].replyOwnerUserId, 2);
    });

    it('creates and returns a customer card when a lead moves to deal', async () => {
        queries.length = 0;
        const res = await request('PATCH', '/api/leads/501', { pipeline_stage: 'deal' }, withAuth({}, 'manager'));
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.lead.pipeline_stage, 'deal');
        assert.equal(res.data.customer.id, 8701);
        assert.equal(res.data.customer.name, 'Lead Smoke');
        assert.equal(res.data.customer.leadId, 501);
        assert.equal(res.data.customerLinkMode, 'created_new');
        assert.ok(queries.some(q => /^BEGIN$/i.test(q.text)));
        assert.ok(queries.some(q => /^COMMIT$/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO customers \(business_context, name, phone, instagram, child_name, source, notes, lead_id, social_identities\)/i.test(q.text)));
        const childInserts = queries.filter(q => /INSERT INTO customer_children/i.test(q.text));
        assert.equal(childInserts.length, 3);
        assert.deepEqual(childInserts.map(q => q.params[4]), ['Anna', 'Bohdan', 'Sofia']);
        assert.deepEqual(childInserts.map(q => q.params[2]), [501, 501, 501]);
        assert.ok(queries.some(q => /DELETE FROM customer_children[\s\S]*AND source_kind = \$3[\s\S]*AND lead_id = \$4/i.test(q.text)), 'lead celebrant sync should only replace rows for this lead');
        const linkInsert = queries.find(q => /INSERT INTO lead_customer_links \(business_context, lead_id, customer_id, link_type, source, metadata, created_by, updated_at\)/i.test(q.text));
        assert.ok(linkInsert, 'deal conversion should persist durable lead/customer link');
        assert.equal(linkInsert.params[1], 501);
        assert.equal(linkInsert.params[2], 8701);
        assert.equal(linkInsert.params[3], 'deal_customer');
        const stageLog = queries.find(q => /INSERT INTO lead_interactions \(lead_id, user_id, type, summary, details, created_at\)/i.test(q.text));
        assert.ok(stageLog, 'stage change should be written to lead_interactions');
        assert.equal(stageLog.params[0], 501);
        assert.equal(stageLog.params[2], 'Pipeline: new -> deal');
        assert.deepEqual(JSON.parse(stageLog.params[3]), {
            oldStage: 'new',
            newStage: 'deal',
            oldStatus: 'new',
            newStatus: 'proposal',
            source: 'leads.patch'
        });
    });

    it('does not sync a phantom age-zero child from children-count-only leads', async () => {
        queries.length = 0;
        const res = await request('PATCH', '/api/leads/508', { pipeline_stage: 'deal' }, withAuth({}, 'manager'));
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.customer.id, 8708);
        assert.deepEqual(res.data.customer.children, []);

        const childInserts = queries.filter(q =>
            /INSERT INTO customer_children/i.test(q.text)
            && Number(q.params[2]) === 508
        );
        assert.equal(childInserts.length, 0, 'children_count without child_age must not create an age 0 child');
        assert.ok(queries.some(q =>
            /DELETE FROM customer_children[\s\S]*AND source_kind = \$3[\s\S]*AND lead_id = \$4/i.test(q.text)
            && Number(q.params[3]) === 508
        ), 'sync should still clear stale lead-owned child rows');
    });

    it('returns retryable conflict metadata when the customer card lead row is locked', async () => {
        queries.length = 0;
        const res = await request(
            'POST',
            '/api/leads/507/card',
            { event_type: 'birthday', budget_approx: 1200 },
            withAuth({ 'x-request-id': 'route-smoke-card-lock' }, 'manager')
        );
        assert.equal(res.status, 409, JSON.stringify(res.data));
        assert.equal(res.data.success, false);
        assert.equal(res.data.code, 'lead_write_locked');
        assert.equal(res.data.reason, 'lock_timeout');
        assert.equal(res.data.retryable, true);
        assert.equal(res.data.requestId, 'route-smoke-card-lock');
        assert.ok(queries.some(q => /^BEGIN$/i.test(q.text)));
        assert.ok(queries.some(q => /^SET LOCAL lock_timeout = '2500ms'$/i.test(q.text)));
        assert.ok(queries.some(q => /^SET LOCAL statement_timeout = '10000ms'$/i.test(q.text)));
        assert.ok(queries.some(q => /^SET LOCAL idle_in_transaction_session_timeout = '5000ms'$/i.test(q.text)));
        assert.ok(queries.some(q => /SELECT \* FROM leads/i.test(q.text) && /FOR UPDATE/i.test(q.text)));
        assert.ok(queries.some(q => /^ROLLBACK$/i.test(q.text)));
        assert.ok(!queries.some(q => /UPDATE leads/i.test(q.text)));
        assert.ok(!queries.some(q => /^COMMIT$/i.test(q.text)));
    });

    it('rolls back a lead stage change when the interaction audit cannot be written', async () => {
        queries.length = 0;
        const res = await request('PATCH', '/api/leads/501', { pipeline_stage: 'lost', lost_reason: 'Audit failure smoke' }, withAuth({}, 'manager'));
        assert.equal(res.status, 500, JSON.stringify(res.data));
        assert.ok(queries.some(q => /^BEGIN$/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO lead_interactions \(lead_id, user_id, type, summary, details, created_at\)/i.test(q.text)));
        assert.ok(queries.some(q => /^ROLLBACK$/i.test(q.text)));
        assert.ok(!queries.some(q => /^COMMIT$/i.test(q.text)));
    });

    it('commits the dedicated stage move before post-commit customer sync failures', async () => {
        queries.length = 0;
        const res = await request('PATCH', '/api/leads/505/stage', {
            pipeline_stage: 'deal',
            updated_at: '2099-05-02T10:00:00.000Z'
        }, withAuth({}, 'manager'));
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.lead.pipeline_stage, 'deal');
        assert.equal(res.data.customer, undefined);

        const updateIndex = queries.findIndex(q => /UPDATE leads SET .*pipeline_stage = \$\d+.*status = \$\d+.*updated_at = NOW\(\)/i.test(q.text));
        const auditIndex = queries.findIndex(q => /INSERT INTO lead_interactions \(lead_id, user_id, type, summary, details, created_at\)/i.test(q.text));
        const firstCommitIndex = queries.findIndex(q => /^COMMIT$/i.test(q.text));
        const customerInsertIndex = queries.findIndex(q => /INSERT INTO customers \(business_context, name, phone, instagram, child_name, source, notes, lead_id, social_identities\)/i.test(q.text));
        const postCommitRollbackIndex = queries.findIndex((q, index) => index > firstCommitIndex && /^ROLLBACK$/i.test(q.text));

        assert.ok(updateIndex >= 0, 'stage move should update leads');
        assert.ok(auditIndex > updateIndex, 'audit log should be inside the critical transaction');
        assert.ok(firstCommitIndex > auditIndex, 'critical transaction should commit after audit');
        assert.ok(customerInsertIndex > firstCommitIndex, 'customer sync must run only after stage commit');
        assert.ok(postCommitRollbackIndex > customerInsertIndex, 'post-commit customer sync may roll back independently');
        assert.deepEqual(JSON.parse(queries[auditIndex].params[3]), {
            oldStage: 'new',
            newStage: 'deal',
            oldStatus: 'new',
            newStatus: 'proposal',
            source: 'leads.stage_patch'
        });
    });

    it('keeps dedicated stage success when kanban order sync is locked', async () => {
        queries.length = 0;
        const res = await request('PATCH', '/api/leads/506/stage', {
            pipeline_stage: 'deal',
            updated_at: '2099-05-02T10:00:00.000Z',
            kanban_order: [506, 501]
        }, withAuth({}, 'manager'));
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.lead.pipeline_stage, 'deal');
        assert.deepEqual(res.data.warnings, [{
            code: 'kanban_order_not_saved',
            retryable: true
        }]);

        const stageCommitIndex = queries.findIndex(q => /^COMMIT$/i.test(q.text));
        const orderSyncIndex = queries.findIndex(q => /SET kanban_position = ordered\.position/i.test(q.text));
        const orderRollbackIndex = queries.findIndex((q, index) => index > orderSyncIndex && /^ROLLBACK$/i.test(q.text));
        assert.ok(stageCommitIndex >= 0, 'stage move should commit');
        assert.ok(orderSyncIndex > stageCommitIndex, 'kanban order sync must run after stage commit');
        assert.ok(orderRollbackIndex > orderSyncIndex, 'failed order sync rolls back independently');
        assert.ok(!res.data.error, 'order warning must not turn the stage move into an error');
    });

    it('rolls back the dedicated stage move when the interaction audit cannot be written', async () => {
        queries.length = 0;
        const res = await request('PATCH', '/api/leads/501/stage', {
            pipeline_stage: 'lost',
            lost_reason: 'Audit failure smoke',
            updated_at: '2099-05-02T10:00:00.000Z'
        }, withAuth({}, 'manager'));
        assert.equal(res.status, 500, JSON.stringify(res.data));
        assert.ok(queries.some(q => /^BEGIN$/i.test(q.text)));
        assert.ok(queries.some(q => /UPDATE leads SET .*pipeline_stage = \$\d+.*status = \$\d+.*updated_at = NOW\(\)/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO lead_interactions \(lead_id, user_id, type, summary, details, created_at\)/i.test(q.text)));
        assert.ok(queries.some(q => /^ROLLBACK$/i.test(q.text)));
        assert.ok(!queries.some(q => /^COMMIT$/i.test(q.text)));
    });

    it('rejects stale dedicated stage moves with the current lead snapshot', async () => {
        queries.length = 0;
        const res = await request(
            'PATCH',
            '/api/leads/508/stage',
            {
                pipeline_stage: 'deal',
                updated_at: '2099-05-02T09:59:59.000Z'
            },
            withAuth({ 'x-request-id': 'route-smoke-lead-stale' }, 'manager')
        );
        assert.equal(res.status, 409, JSON.stringify(res.data));
        assert.equal(res.data.success, false);
        assert.equal(res.data.code, 'lead_version_conflict');
        assert.equal(res.data.retryable, false);
        assert.equal(res.data.error, 'Лід уже змінили в іншому місці. Оновлюю дошку.');
        assert.deepEqual(res.data.currentLead, {
            id: 508,
            pipeline_stage: 'new',
            status: 'new',
            updated_at: '2099-05-02T10:00:00.000Z'
        });
        assert.equal(res.data.requestId, 'route-smoke-lead-stale');
        assert.ok(queries.some(q => /^BEGIN$/i.test(q.text)));
        assert.ok(queries.some(q => /SELECT id, pipeline_stage, status, updated_at FROM leads/i.test(q.text) && /FOR UPDATE/i.test(q.text)));
        assert.ok(queries.some(q => /^ROLLBACK$/i.test(q.text)));
        assert.ok(!queries.some(q => /UPDATE leads SET/i.test(q.text)));
        assert.ok(!queries.some(q => /^COMMIT$/i.test(q.text)));
    });

    it('requires a lead updated_at version for dedicated stage moves', async () => {
        queries.length = 0;
        const res = await request('PATCH', '/api/leads/509/stage', { pipeline_stage: 'deal' }, withAuth({}, 'manager'));
        assert.equal(res.status, 400, JSON.stringify(res.data));
        assert.equal(res.data.success, false);
        assert.equal(res.data.code, 'lead_version_required');
        assert.ok(!queries.some(q => /^BEGIN$/i.test(q.text)));
        assert.ok(!queries.some(q => /UPDATE leads/i.test(q.text)));
    });

    it('returns retryable conflict metadata when lead stage row is locked', async () => {
        queries.length = 0;
        const res = await request(
            'PATCH',
            '/api/leads/504',
            { pipeline_stage: 'deal' },
            withAuth({ 'x-request-id': 'route-smoke-lead-lock' }, 'manager')
        );
        assert.equal(res.status, 409, JSON.stringify(res.data));
        assert.deepEqual(res.data, {
            success: false,
            code: 'lead_write_locked',
            reason: 'lock_timeout',
            retryable: true,
            error: 'Лід зараз оновлюється. Спробуйте ще раз через кілька секунд.',
            requestId: 'route-smoke-lead-lock'
        });
        assert.ok(queries.some(q => /^BEGIN$/i.test(q.text)));
        assert.ok(queries.some(q => /SELECT \* FROM leads/i.test(q.text) && /FOR UPDATE/i.test(q.text)));
        assert.ok(queries.some(q => /^ROLLBACK$/i.test(q.text)));
        assert.ok(!queries.some(q => /UPDATE leads SET/i.test(q.text)));
        assert.ok(!queries.some(q => /^COMMIT$/i.test(q.text)));
    });

    it('keeps pipeline_stage canonical when legacy status conflicts', async () => {
        queries.length = 0;
        const res = await request('PATCH', '/api/leads/501', { pipeline_stage: 'contacted', status: 'lost' }, withAuth({}, 'manager'));
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.lead.pipeline_stage, 'contacted');
        assert.equal(res.data.lead.status, 'contact');
    });

    it('stores lead event preference separately from lead notes on create', async () => {
        queries.length = 0;
        const res = await request('POST', '/api/leads', {
            client_name: 'Preference Smoke',
            phone: '+380000000777',
            source: 'facebook',
            event_date: '2099-07-14',
            children_count: 7,
            notes: 'Manager note only\nГості на бажану дату: дітей - 7, дорослих - 4, разом - 11.',
            eventPreference: {
                preferredDate: '2099-07-14',
                childrenCount: 7,
                adultsCount: 4
            }
        }, withAuth({}, 'manager'));

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.lead.notes, 'Manager note only');
        assert.equal(res.data.lead.eventPreference.preferredDate, '2099-07-14');
        assert.equal(res.data.lead.eventPreference.childrenCount, 7);
        assert.equal(res.data.lead.eventPreference.adultsCount, 4);
        assert.ok(queries.some(q => /^BEGIN$/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO lead_event_preferences/i.test(q.text)));
        assert.ok(queries.some(q => /^COMMIT$/i.test(q.text)));
        assert.ok(!queries.some(q => /Гості на бажану дату/i.test(JSON.stringify(q.params || []))));
    });

    it('upserts lead event preference on lead patch', async () => {
        queries.length = 0;
        const res = await request('PATCH', '/api/leads/501', {
            notes: 'Updated note only\nГості на бажану дату: дітей - 8, дорослих - 5, разом - 13.',
            eventPreference: {
                preferredDate: '2099-08-15',
                childrenCount: 8,
                adultsCount: 5
            }
        }, withAuth({}, 'manager'));

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.lead.eventPreference.preferredDate, '2099-08-15');
        assert.equal(res.data.lead.eventPreference.childrenCount, 8);
        assert.equal(res.data.lead.eventPreference.adultsCount, 5);
        assert.ok(queries.some(q => /^BEGIN$/i.test(q.text)));
        assert.ok(queries.some(q => /UPDATE leads SET/i.test(q.text) && /event_date = /i.test(q.text) && /children_count = /i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO lead_event_preferences/i.test(q.text)));
        assert.ok(queries.some(q => /^COMMIT$/i.test(q.text)));
        assert.ok(!queries.some(q => /Гості на бажану дату/i.test(JSON.stringify(q.params || []))));
    });

    it('maps legacy lead status updates to canonical pipeline stages', async () => {
        queries.length = 0;
        const res = await request('PATCH', '/api/leads/501', { status: 'booked' }, withAuth({}, 'manager'));
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.lead.pipeline_stage, 'deposit_received');
        assert.equal(res.data.lead.status, 'booked');
        assert.equal(res.data.customer.id, 8701);
        assert.equal(res.data.customer.name, 'Lead Smoke');
        assert.equal(res.data.customerLinkMode, 'created_new');
    });

    it('rejects unknown lead status values instead of storing arbitrary statuses', async () => {
        const res = await request('PATCH', '/api/leads/501', { status: 'whatever' }, withAuth({}, 'manager'));
        assert.equal(res.status, 400, JSON.stringify(res.data));
    });

    it('rejects unknown lead_type values instead of storing arbitrary classifications', async () => {
        const res = await request('PATCH', '/api/leads/501', { lead_type: 'maybe_spam' }, withAuth({}, 'manager'));
        assert.equal(res.status, 400, JSON.stringify(res.data));
    });

    it('rating a lead clears the unrated marker, other edits keep it, and nobody can set it back (EG-L10)', async () => {
        const patch = async body => {
            queries.length = 0;
            const res = await request('PATCH', '/api/leads/501', body, withAuth({}, 'manager'));
            return { res, update: queries.find(q => /UPDATE leads SET/i.test(q.text)) };
        };
        const rated = await patch({ lead_type: 'quality' });
        assert.equal(rated.res.status, 200, JSON.stringify(rated.res.data));
        assert.match(rated.update.text, /lead_type_unrated = false/i);
        const renamed = await patch({ notes: 'Synthetic note' });
        assert.equal(renamed.res.status, 200, JSON.stringify(renamed.res.data));
        assert.doesNotMatch(renamed.update.text, /lead_type_unrated/i);
        const unrated = await patch({ lead_type: 'unrated' });
        assert.equal(unrated.res.status, 400);
        assert.equal(unrated.update, undefined);

        const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../routes/leads.js'), 'utf8');
        assert.match(source, /SET lead_type = \$1,\s+pipeline_stage = \$2,\s+status = \$3,\s+lead_type_unrated = false/, 'a collaboration handoff rates the lead too');
    });

    it('routes spam leads out of the active pipeline without adding them to mailing', async () => {
        queries.length = 0;
        const res = await request('PATCH', '/api/leads/502', { lead_type: 'spam' }, withAuth({}, 'manager'));
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.lead.lead_type, 'spam');
        assert.equal(res.data.lead.pipeline_stage, 'lost');
        assert.equal(res.data.lead.status, 'lost');
        assert.equal(res.data.lead.lost_reason, 'Спам');
        assert.ok(!queries.some(q => /INSERT INTO mailing_list/i.test(q.text)));
    });

    it('preserves explicit lead_type workflow lost_reason from the manager reason modal', async () => {
        queries.length = 0;
        const res = await request('PATCH', '/api/leads/502', {
            lead_type: 'spam',
            lost_reason: 'Дубль'
        }, withAuth({}, 'manager'));
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.lead.lead_type, 'spam');
        assert.equal(res.data.lead.pipeline_stage, 'lost');
        assert.equal(res.data.lead.status, 'lost');
        assert.equal(res.data.lead.lost_reason, 'Дубль');
    });

    it('skips backend collaboration auto-task when the frontend already created the linked task', async () => {
        queries.length = 0;
        const res = await request('PATCH', '/api/leads/502', {
            lead_type: 'collaboration',
            collaboration_task_created: true,
            collaboration_task_id: 880
        }, withAuth({}, 'manager'));
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.lead.lead_type, 'collaboration');
        assert.equal(res.data.lead.pipeline_stage, 'contacted');
        assert.equal(res.data.lead.status, 'contact');
        assert.ok(!queries.some(q => /INSERT INTO tasks/i.test(q.text)), 'backend fallback must not create a duplicate collaboration task');
    });

    it('atomically creates a collaboration task and moves the lead in one transaction', async () => {
        queries.length = 0;
        const res = await request('POST', '/api/leads/502/collaboration-task', {
            title: 'Atomic collaboration handoff',
            ownerUserId: 2,
            deadline: '2099-05-03T12:00',
            priority: 'high',
            comment: 'Partner request'
        }, withAuth({}, 'manager'));

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.meta.atomic, true);
        assert.equal(res.data.meta.taskCreatedBy, 'backend');
        assert.equal(res.data.task.source_type, 'lead');
        assert.equal(res.data.task.source_id, '502');
        assert.equal(res.data.task.owner_user_id, 2);
        assert.equal(res.data.lead.lead_type, 'collaboration');
        assert.equal(res.data.lead.pipeline_stage, 'contacted');
        assert.equal(res.data.lead.status, 'contact');
        assert.ok(queries.some(q => /^BEGIN$/i.test(q.text)));
        assert.ok(queries.some(q => /^COMMIT$/i.test(q.text)));
        assert.ok(!queries.some(q => /^ROLLBACK$/i.test(q.text)));

        const taskInsertIndex = queries.findIndex(q => /INSERT INTO tasks \((?:business_context, )?title, description, date, priority/i.test(q.text));
        const leadUpdateIndex = queries.findIndex(q => /UPDATE leads SET lead_type = \$1, pipeline_stage = \$2, status = \$3/i.test(q.text));
        const interactionIndex = queries.findIndex(q => /INSERT INTO lead_interactions \(lead_id, user_id, type, summary, details, created_at\)/i.test(q.text)
            && q.params[2] === 'Lead type workflow: quality -> collaboration');
        assert.ok(taskInsertIndex >= 0, 'collaboration task should be inserted');
        assert.ok(leadUpdateIndex > taskInsertIndex, 'lead update should happen after task insert in the same transaction');
        assert.ok(interactionIndex > leadUpdateIndex, 'workflow audit should be logged after lead update');
        const details = JSON.parse(queries[interactionIndex].params[3]);
        assert.equal(details.source, 'leads.collaboration_task');
        assert.equal(details.taskId, res.data.task.id);
        assert.equal(details.newLeadType, 'collaboration');
    });

    it('rejects duplicate collaboration tasks without changing the lead', async () => {
        queries.length = 0;
        const res = await request('POST', '/api/leads/502/collaboration-task', {
            title: 'Duplicate collaboration handoff',
            ownerUserId: 2,
            deadline: '2099-05-03T12:00'
        }, withAuth({}, 'manager'));

        assert.equal(res.status, 409, JSON.stringify(res.data));
        assert.equal(res.data.success, false);
        assert.equal(res.data.code, 'TASK_DUPLICATE_ACTIVE');
        assert.equal(res.data.existingId, 888);
        assert.ok(queries.some(q => /^BEGIN$/i.test(q.text)));
        assert.ok(queries.some(q => /^ROLLBACK$/i.test(q.text)));
        assert.ok(!queries.some(q => /^COMMIT$/i.test(q.text)));
        assert.ok(!queries.some(q => /INSERT INTO tasks/i.test(q.text)));
        assert.ok(!queries.some(q => /UPDATE leads SET lead_type = \$1, pipeline_stage = \$2, status = \$3/i.test(q.text)));
    });

    it('rolls back collaboration handoff when the workflow audit cannot be written', async () => {
        queries.length = 0;
        const res = await request('POST', '/api/leads/503/collaboration-task', {
            title: 'Collaboration audit rollback',
            ownerUserId: 2,
            deadline: '2099-05-03T12:00'
        }, withAuth({}, 'manager'));

        assert.equal(res.status, 500, JSON.stringify(res.data));
        assert.equal(res.data.success, false);
        assert.ok(queries.some(q => /^BEGIN$/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO tasks \((?:business_context, )?title, description, date, priority/i.test(q.text)));
        assert.ok(queries.some(q => /UPDATE leads SET lead_type = \$1, pipeline_stage = \$2, status = \$3/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO lead_interactions \(lead_id, user_id, type, summary, details, created_at\)/i.test(q.text)));
        assert.ok(queries.some(q => /^ROLLBACK$/i.test(q.text)));
        assert.ok(!queries.some(q => /^COMMIT$/i.test(q.text)));
    });

    it('preserves exact lead source linkage when creating manager callback tasks', async () => {
        const res = await request('POST', '/api/tasks', {
            title: 'Передзвонити клієнту',
            source_type: 'lead',
            source_id: '501',
            category: 'operational',
            priority: 'high'
        }, withAuth({}, 'manager'));
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.task.source_type, 'lead');
        assert.equal(res.data.task.source_id, '501');
        assert.ok(queries.some(q => /INSERT INTO tasks \((?:business_context, )?title, description, date, priority/i.test(q.text)
            && q.params[/^INSERT INTO tasks \(business_context,/i.test(q.text.trim()) ? 15 : 14] === 'lead'
            && q.params[/^INSERT INTO tasks \(business_context,/i.test(q.text.trim()) ? 16 : 15] === '501'));
    });

    it('creates URL-first Profile My Day tasks through the canonical task route', async () => {
        const title = 'https://example.com перевірити';
        const res = await request('POST', '/api/tasks', {
            title,
            ownerUserId: 1,
            category: 'personal',
            task_mode: 'personal',
            task_kind: 'action',
            visibility: 'me_only',
            workflow_state: 'inbox',
            date: '2099-05-31',
            source_type: 'manual',
            source_module: 'profile_my_cabinet',
            source_surface: 'profile_my_cabinet'
        }, withAuth({}, 'creator'));

        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.success, true);
        assert.equal(res.data.task.title, title);
        assert.equal(res.data.task.ownerUserId, 1);
        assert.ok(queries.some(q => /INSERT INTO tasks \((?:business_context, )?title, description, date, priority/i.test(q.text)
            && q.params[/^INSERT INTO tasks \(business_context,/i.test(q.text.trim()) ? 1 : 0] === title));
    });

    it('validates and applies lead assignee updates', async () => {
        const invalid = await request('PATCH', '/api/leads/501', { assigned_to: 'not-a-user' }, withAuth({}, 'manager'));
        assert.equal(invalid.status, 400, JSON.stringify(invalid.data));
        assert.match(invalid.data.error, /assigned_to/);

        const missing = await request('PATCH', '/api/leads/501', { assigned_to: 999 }, withAuth({}, 'manager'));
        assert.equal(missing.status, 400, JSON.stringify(missing.data));
        assert.match(missing.data.error, /Відповідального/);

        const valid = await request('PATCH', '/api/leads/501', { assigned_to: '2' }, withAuth({}, 'manager'));
        assert.equal(valid.status, 200, JSON.stringify(valid.data));
        assert.equal(valid.data.success, true);
        assert.equal(valid.data.lead.assigned_to, 2);
        assert.ok(queries.some(q =>
            /UPDATE leads SET assigned_to = \$1 WHERE id = \$2(?: AND COALESCE\(business_context, 'event_genix'\) = \$3)? RETURNING \*/i.test(q.text)
            && q.params[0] === 2
            && (q.params[2] === undefined || q.params[2] === 'event_genix')
        ));
    });

    it('keeps analytics API access aligned to manager-up roles', async () => {
        const path = '/api/analytics/overview?from=2099-01-01&to=2099-01-01';

        const blocked = await request('GET', path, undefined, withAuth({}, 'admin'));
        assert.equal(blocked.status, 403, JSON.stringify(blocked.data));

        const manager = await request('GET', path, undefined, withAuth({}, 'manager'));
        assert.equal(manager.status, 200, JSON.stringify(manager.data));
        assert.ok(manager.data.bookings, 'manager should receive analytics data');
        assert.ok(queries.some(q => q.text.includes(FINANCE_QA_BOOKING_FILTER) && q.text.includes('b.date::date >= $1::date')));
        assert.ok(manager.data.finance, 'manager should receive finance analytics section');
    });

    it('serves product sales only to manager-up roles and excludes linked bookings', async () => {
        const blocked = await request('GET', '/api/analytics/product-sales?month=2099-05', undefined, withAuth({}, 'admin'));
        assert.equal(blocked.status, 403, JSON.stringify(blocked.data));

        const invalid = await request('GET', '/api/analytics/product-sales?month=bad', undefined, withAuth({}, 'manager'));
        assert.equal(invalid.status, 400, JSON.stringify(invalid.data));

        queries.length = 0;
        const manager = await request('GET', '/api/analytics/product-sales?month=2099-05', undefined, withAuth({}, 'manager'));
        assert.equal(manager.status, 200, JSON.stringify(manager.data));
        assert.equal(manager.data.success, true);
        assert.equal(manager.data.period.month, '2099-05');
        assert.equal(manager.data.totals.count, 2);
        assert.equal(manager.data.totals.revenue, 3700);
        assert.equal(manager.data.totals.programCount, 2);
        assert.equal(manager.data.totals.avgPrice, 1850);
        assert.equal(manager.data.summary[0].category, 'pinata');
        assert.equal(manager.data.details[0].date, '2099-05-02');
        assert.equal(manager.data.summary[0].paidAmount, undefined);
        assert.equal(manager.data.details[0].paymentStatus, undefined);
        assert.ok(queries.some(q => q.text.includes("b.status = 'confirmed'")));
        assert.ok(queries.some(q => q.text.includes("NULLIF(b.linked_to, '') IS NULL")));
    });

    it('exports product sales CSV and XLSX with attachment headers', async () => {
        const csv = await fetch(`${baseUrl}/api/analytics/product-sales/export?month=2099-05&format=csv`, {
            headers: withAuth({}, 'manager')
        });
        assert.equal(csv.status, 200);
        assert.match(csv.headers.get('content-type'), /text\/csv/);
        assert.match(csv.headers.get('content-disposition'), /product_sales_2099-05\.csv/);
        const csvText = await csv.text();
        assert.match(csvText, /"Дата";"Час";"Програма";"Код";"Категорія";"Клієнт\/група";"Кімната";"Дітей";"Сума";"ID бронювання";"Створив"/);
        assert.ok(!csvText.includes('Оплачено'));
        assert.ok(!csvText.includes('Борг'));
        assert.ok(!csvText.includes('Підсумок за'));

        const xlsx = await fetch(`${baseUrl}/api/analytics/product-sales/export?month=2099-05&format=xlsx`, {
            headers: withAuth({}, 'manager')
        });
        assert.equal(xlsx.status, 200);
        assert.match(xlsx.headers.get('content-type'), /spreadsheetml\.sheet/);
        assert.match(xlsx.headers.get('content-disposition'), /product_sales_2099-05\.xlsx/);
        const body = await xlsx.arrayBuffer();
        assert.ok(body.byteLength > 1000);
        const ExcelJS = require('exceljs');
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(Buffer.from(body));
        const summaryHeaders = workbook.getWorksheet('Підсумок').getRow(1).values.join('|');
        const detailHeaders = workbook.getWorksheet('Виписка').getRow(1).values.join('|');
        assert.ok(summaryHeaders.includes('Середній чек'));
        assert.ok(detailHeaders.includes('Клієнт/група'));
        assert.ok(!summaryHeaders.includes('Оплачено'));
        assert.ok(!detailHeaders.includes('Борг'));
    });

    it('enforces sensitive dashboard widget permissions server-side', async () => {
        const managerFinance = await request('GET', '/api/dashboard/widgets/finance_today', undefined, withAuth({}, 'manager'));
        assert.equal(managerFinance.status, 403, JSON.stringify(managerFinance.data));

        const managerDirectorPnl = await request('GET', '/api/dashboard/widgets/director_pnl', undefined, withAuth({}, 'manager'));
        assert.equal(managerDirectorPnl.status, 403, JSON.stringify(managerDirectorPnl.data));

        const accountantFinance = await request('GET', '/api/dashboard/widgets/finance_today', undefined, withAuth({}, 'accountant'));
        assert.equal(accountantFinance.status, 200, JSON.stringify(accountantFinance.data));
        assert.equal(accountantFinance.data.success, true);
        assert.equal(accountantFinance.data.data.bookingValue, 0);
        assert.equal(accountantFinance.data.data.expenses, 0);
        assert.equal('profit' in accountantFinance.data.data, false);
        assert.deepEqual(accountantFinance.data.data.meta.sourceStates, {
            bookingValue: 'ready', expenses: 'ready', bookings: 'ready'
        });
        assert.equal(accountantFinance.data.data.meta.partial, false);
        const bookingAggregates = queries.filter(q => /FROM bookings b WHERE/.test(q.text));
        assert.equal(bookingAggregates.length, 3, 'the day total, the number of bookings and the day by the clock');
        assert.ok(bookingAggregates.every(q => q.text.includes(FINANCE_QA_BOOKING_FILTER)));
    });

    it('supports HR vacancy resume intake with pasted text, file upload, and download metadata', async () => {
        const created = await request('POST', '/api/hr/vacancies/55/applications', {
            name: 'РђРЅРЅР° РљР°РЅРґРёРґР°С‚',
            phone: '+380501112233',
            raw_application_text: 'РџР°СЃС‚РµРґ CV'
        }, withAuth());
        assert.equal(created.status, 200, JSON.stringify(created.data));
        assert.equal(created.data.success, true);
        assert.equal(created.data.application.raw_application_text, 'РџР°СЃС‚РµРґ CV');

        const listed = await request('GET', '/api/hr/vacancies/55/applications', undefined, withAuth());
        assert.equal(listed.status, 200, JSON.stringify(listed.data));
        assert.equal(listed.data.applications.find(row => row.id === 701).interview_day, '2026-07-16');
        assert.equal(listed.data.applications[0].resume_files[0].original_name, 'anna-resume.txt');
        assert.equal(listed.data.applications[0].resume_files[0].download_url, '/api/hr/applications/701/resume-files/801/download');

        const form = new FormData();
        form.append('files', new Blob(['РўРµРєСЃС‚ СЂРµР·СЋРјРµ'], { type: 'text/plain' }), 'resume.txt');
        const uploaded = await requestMultipart('/api/hr/applications/702/resume-files', form, withAuth());
        assert.equal(uploaded.status, 200, JSON.stringify(uploaded.data));
        assert.equal(uploaded.data.success, true);
        assert.equal(uploaded.data.files[0].extraction_status, 'extracted');
        assert.equal(uploaded.data.extracted_text_appended, true);

        const download = await fetch(`${baseUrl}/api/hr/applications/701/resume-files/801/download`, { headers: withAuth() });
        assert.equal(download.status, 200);
        assert.match(download.headers.get('content-disposition') || '', /filename=/);
        assert.equal(await download.text(), 'resume text content');
    });

    it('AC-10: refuses adding a profession to the actor\'s own card through hiring', async () => {
        globalThis.__routeSmokeOwnStaffCards = [[1, 45]];
        try {
            const own = await request('POST', '/api/hr/applications/703/hire', {
                hire_mode: 'existing_staff',
                existing_staff_id: 45,
                vacancy_action: 'keep_open'
            }, withAuth());
            assert.equal(own.status, 403, JSON.stringify(own.data));
            assert.match(own.data.error, /власній картці/);
        } finally {
            delete globalThis.__routeSmokeOwnStaffCards;
        }
    });

    it('hires vacancy applications into new staff or an explicit existing staff profession atomically', async () => {
        queries.length = 0;
        const existing = await request('POST', '/api/hr/applications/703/hire', {
            hire_mode: 'existing_staff',
            existing_staff_id: 45,
            vacancy_action: 'keep_open',
            start_profession_onboarding: true,
            responsible_user_id: 2
        }, withAuth());
        assert.equal(existing.status, 200, JSON.stringify(existing.data));
        assert.equal(existing.data.staff_id, 45);
        assert.equal(existing.data.profession_key, 'cook');
        assert.ok(existing.data.onboarding_progress_id);
        assert.equal(existing.data.vacancy_status, 'open');
        assert.ok(queries.some(q => /UPDATE staff SET secondary_professions/i.test(q.text) && JSON.parse(q.params[1]).includes('cook')));
        assert.ok(queries.some(q => /INSERT INTO staff_role_assignments/i.test(q.text) && q.params[1] === 'cook' && q.params[4] === 'pending' && q.params[5] === 'in_progress'));
        assert.ok(queries.some(q => /INSERT INTO hr_audit_log/i.test(q.text) && q.params[0] === 'application_hired_existing_staff_profession'));
        assert.equal(queries.some(q => /UPDATE job_vacancies SET status = 'filled'/i.test(q.text)), false);
        assert.ok(queries.some(q => /^COMMIT$/i.test(q.text)));

        const linked = await request('GET', '/api/hr/vacancies/56/applications', undefined, withAuth());
        assert.equal(linked.status, 200, JSON.stringify(linked.data));
        assert.equal(linked.data.applications[0].interview_day, null);
        assert.equal(linked.data.applications[0].staff_id, 45);
        assert.equal(linked.data.applications[0].profession_key, 'cook');
        assert.equal(linked.data.applications[0].onboarding_progress_id, existing.data.onboarding_progress_id);

        queries.length = 0;
        const repeated = await request('POST', '/api/hr/applications/703/hire', {
            hire_mode: 'existing_staff',
            existing_staff_id: 46,
            vacancy_action: 'keep_open',
            start_profession_onboarding: false
        }, withAuth());
        assert.equal(repeated.status, 409, JSON.stringify(repeated.data));
        assert.equal(repeated.data.code, 'APPLICATION_ALREADY_HIRED');
        assert.ok(queries.some(q => /^ROLLBACK$/i.test(q.text)));

        queries.length = 0;
        const created = await request('POST', '/api/hr/applications/704/hire', {
            hire_mode: 'new_staff',
            vacancy_action: 'mark_filled',
            start_profession_onboarding: false,
            department: 'cafe',
            salary: 18000
        }, withAuth());
        assert.equal(created.status, 200, JSON.stringify(created.data));
        assert.notEqual(created.data.staff_id, 45);
        assert.equal(created.data.profession_key, 'barista');
        assert.equal(created.data.vacancy_status, 'filled');
        const insertStaff = queries.find(q => /INSERT INTO staff \(name, department, position/i.test(q.text));
        assert.ok(insertStaff);
        assert.equal(insertStaff.params[9], '2000-04-17');
        assert.ok(queries.some(q => /UPDATE job_vacancies SET status = 'filled'/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO hr_audit_log/i.test(q.text) && q.params[0] === 'application_hired_new_staff'));
    });

    it('recalculates edited vacancy headcount atomically without reopening closed vacancies', async () => {
        const reached = await request('PATCH', '/api/hr/vacancies/58', {
            target_hires: 1
        }, withAuth());
        assert.equal(reached.status, 200, JSON.stringify(reached.data));
        assert.equal(reached.data.success, true);
        assert.equal(reached.data.target_hires, 1);
        assert.equal(reached.data.hired_count, 1);
        assert.equal(reached.data.headcount_reached, true);
        assert.equal(reached.data.auto_filled_by_headcount, true);
        assert.equal(reached.data.status, 'filled');
        assert.ok(queries.some(q => /SELECT \* FROM job_vacancies WHERE id = \$1 FOR UPDATE/i.test(q.text)));
        assert.ok(queries.some(q => /status = 'hired' AND staff_id IS NOT NULL/i.test(q.text)));
        assert.ok(queries.some(q => /^COMMIT$/i.test(q.text)));

        queries.length = 0;
        const increased = await request('PATCH', '/api/hr/vacancies/59', {
            target_hires: 3
        }, withAuth());
        assert.equal(increased.status, 200, JSON.stringify(increased.data));
        assert.equal(increased.data.target_hires, 3);
        assert.equal(increased.data.headcount_reached, false);
        assert.equal(increased.data.auto_filled_by_headcount, false);
        assert.equal(increased.data.status, 'filled', 'increasing headcount never reopens a closed vacancy');

        queries.length = 0;
        const manual = await request('PATCH', '/api/hr/vacancies/59', {
            target_hires: null
        }, withAuth());
        assert.equal(manual.status, 200, JSON.stringify(manual.data));
        assert.equal(manual.data.target_hires, null);
        assert.equal(manual.data.headcount_reached, false);
        assert.equal(manual.data.auto_filled_by_headcount, false);
        assert.equal(manual.data.status, 'filled', 'headcount edits never reopen a closed vacancy');

        const invalid = await request('PATCH', '/api/hr/vacancies/58', {
            target_hires: 0
        }, withAuth());
        assert.equal(invalid.status, 400, JSON.stringify(invalid.data));
    });

    it('prepares HR vacancy platform templates and AI formatting preview', async () => {
        const templates = await request('GET', '/api/hr/vacancy-platforms', undefined, withAuth());
        assert.equal(templates.status, 200, JSON.stringify(templates.data));
        assert.equal(templates.data.success, true);
        assert.equal(templates.data.ai.model, 'route-smoke-mini');
        assert.equal(templates.data.ai.configured, false);
        assert.ok(templates.data.templates.some(template => template.id === 'workua'));
        assert.ok(templates.data.templates.some(template => template.id === 'instagram'));

        const preview = await request('POST', '/api/hr/vacancy-platforms/format-preview', {
            platform: 'telegram',
            vacancy: {
                title: 'Офіціант',
                role_type: 'waiter',
                schedule: '4-8 год/день',
                salary_from: 12000,
                salary_to: 18000,
                description: 'Гості, сервіс, робота в команді'
            },
            source_text: 'Потрібна людина на вихідні.'
        }, withAuth());
        assert.equal(preview.status, 200, JSON.stringify(preview.data));
        assert.equal(preview.data.success, true);
        assert.equal(preview.data.platform, 'telegram');
        assert.equal(preview.data.ai_used, false);
        assert.equal(preview.data.ai_model, 'deterministic-template');
        assert.match(preview.data.formatted_text, /Офіціант/);
        assert.match(preview.data.prompt, /Telegram/);
    });

    it('returns one aggregated profession workspace for DB, archived, and system professions', async () => {
        const catalog = await request('GET', '/api/hr/professions', undefined, withAuth());
        assert.equal(catalog.status, 200, JSON.stringify(catalog.data));
        assert.equal(catalog.data.success, true);
        assert.equal(catalog.data.data.find(item => item.key === 'animator').staffCount, 2);
        assert.equal(catalog.data.data.find(item => item.key === 'barista').staffCount, 1);
        assert.equal(catalog.data.data.find(item => item.key === 'cook').staffCount, 0);
        assert.equal(catalog.data.data.find(item => item.key === 'archived_role').isActive, false);
        assert.equal(catalog.data.data.find(item => item.key === 'pizzaiolo').isReadonly, true);
        assert.deepEqual(catalog.data.inventory.virtual, ['pizzaiolo']);

        const animator = await request('GET', '/api/hr/professions/workspace/animator', undefined, withAuth());
        assert.equal(animator.status, 200, JSON.stringify(animator.data));
        assert.equal(animator.data.data.profession.key, 'animator');
        assert.equal(animator.data.data.people.length, 2);
        assert.equal(animator.data.data.people[0].shiftPreferences[0].startTime, '10:00');
        assert.equal(animator.data.data.people[0].rateSource, 'staff_profession_rates.hourly_rate');
        assert.equal(animator.data.data.people[1].rateSource, 'staff.hourly_rate');
        assert.equal(animator.data.data.structureNode.title, 'Директор');
        assert.deepEqual(animator.data.data.trainingUsage, { courses: 2, activeCourses: 1 });

        const archived = await request('GET', '/api/hr/professions/workspace/204', undefined, withAuth());
        assert.equal(archived.status, 200, JSON.stringify(archived.data));
        assert.equal(archived.data.data.profession.isActive, false);

        const system = await request('GET', '/api/hr/professions/workspace/pizzaiolo', undefined, withAuth());
        assert.equal(system.status, 200, JSON.stringify(system.data));
        assert.equal(system.data.data.profession.source, 'system');
        assert.equal(system.data.data.profession.isReadonly, true);
    });

    it('serves normalized profession checklist reads while protecting mutations by manage_staff', async () => {
        const readonlyHeaders = withAuth({}, 'security');
        const template = await request('GET', '/api/hr/professions/animator/checklist', undefined, readonlyHeaders);
        assert.equal(template.status, 200, JSON.stringify(template.data));
        assert.deepEqual(
            template.data.data.activeItems.map(item => item.itemKey),
            ['chk_animator_intro', 'chk_animator_trial']
        );
        assert.equal(template.data.data.source, 'hr_profession_checklist_items');

        const progress = await request(
            'GET',
            '/api/hr/professions/animator/staff/45/checklist',
            undefined,
            readonlyHeaders
        );
        assert.equal(progress.status, 200, JSON.stringify(progress.data));
        assert.equal(progress.data.data.summary.total, 2);
        assert.equal(progress.data.data.summary.completed, 2);

        const dashboard = await request('GET', '/api/hr/checklists/dashboard', undefined, readonlyHeaders);
        assert.equal(dashboard.status, 200, JSON.stringify(dashboard.data));
        assert.equal(dashboard.data.data.summary.completed >= 1, true);
        assert.equal(dashboard.data.data.professions.find(item => item.key === 'animator').activeItems, 2);

        const deniedMutation = await request('POST', '/api/hr/professions/animator/checklist/items', {
            title: 'Must stay blocked'
        }, readonlyHeaders);
        assert.equal(deniedMutation.status, 403, JSON.stringify(deniedMutation.data));
        assert.equal(deniedMutation.data.error, 'Insufficient permissions');
    });

    it('keeps HR salary and reconciliation unavailable without payroll-specific actions', async () => {
        for (const role of ['manager', 'security', 'admin']) {
            const headers = withAuth({}, role);
            const salary = await request(
                'GET',
                '/api/hr/salary?month=2026-05',
                undefined,
                headers
            );
            assert.equal(salary.status, 403, `${role}: ${JSON.stringify(salary.data)}`);
            assert.equal(salary.data.error, 'Insufficient permissions');

            const reconciliation = await request(
                'GET',
                '/api/hr/salary/reconciliation?month=2026-05',
                undefined,
                headers
            );
            assert.equal(reconciliation.status, 403, `${role}: ${JSON.stringify(reconciliation.data)}`);
            assert.equal(reconciliation.data.error, 'Insufficient permissions');

            const zrsJournal = await request(
                'GET',
                '/api/hr/salary/adjustments?month=2026-05&type=advance',
                undefined,
                headers
            );
            assert.equal(zrsJournal.status, 403, `${role}: ${JSON.stringify(zrsJournal.data)}`);
            assert.equal(zrsJournal.data.error, 'Insufficient permissions');
        }

        for (const role of ['creator', 'director', 'hr']) {
            const zrsJournal = await request(
                'GET',
                '/api/hr/salary/adjustments?month=2026-05&type=advance',
                undefined,
                withAuth({}, role)
            );
            assert.equal(zrsJournal.status, 200, `${role}: ${JSON.stringify(zrsJournal.data)}`);
            assert.equal(zrsJournal.data.success, true);
            assert.equal(zrsJournal.data.period_lock.period_month, '2026-05');
            assert.equal(zrsJournal.data.period_lock.is_locked, false);
            assert.equal(zrsJournal.data.data.every(row => row.type === 'advance'), true);
            assert.equal(zrsJournal.data.data.every(row => row.status !== 'voided'), true);
        }

        const voidedJournal = await request(
            'GET',
            '/api/hr/salary/adjustments?month=2026-05&type=advance&status=voided&search=Onboarding&include_periods=1&limit=1',
            undefined,
            withAuth({}, 'creator')
        );
        assert.equal(voidedJournal.status, 200, JSON.stringify(voidedJournal.data));
        assert.equal(voidedJournal.data.data.length, 1);
        assert.equal(voidedJournal.data.data[0].status, 'voided');
        assert.equal(voidedJournal.data.data[0].voided_by, 'route-voider');
        assert.equal(voidedJournal.data.data[0].void_reason, 'Duplicate entry');
        assert.equal(voidedJournal.data.pagination.total, 1);
        assert.deepEqual(voidedJournal.data.periods, ['2026-05', '2026-04', '2024-01']);
        assert.equal(voidedJournal.data.summary_rows[0].staff_id, 45);
        assert.equal(Number(voidedJournal.data.summary_rows[0].zrs_amount), 100);
        assert.equal(voidedJournal.data.data[0].adjustment_id, 904);
        assert.equal(voidedJournal.data.data[0].staff_id, 45);
        assert.equal(voidedJournal.data.data[0].staff_role, 'animator');
        assert.equal(voidedJournal.data.data[0].staff_department, 'Operations');
        assert.equal(voidedJournal.data.data[0].voided_by_role, 'admin');
        assert.equal(voidedJournal.data.data[0].affects_payroll, false);
        assert.equal(Number(voidedJournal.data.totals.active_amount), 130);
        assert.equal(Number(voidedJournal.data.totals.voided_amount), 40);
        assert.equal(Number(voidedJournal.data.totals.voided_count), 1);
        assert.equal(Number(voidedJournal.data.totals.pending_count), 1);

        const allJournal = await request(
            'GET',
            '/api/hr/salary/adjustments?month=2026-05&type=advance&status=all&search=Onboarding',
            undefined,
            withAuth({}, 'creator')
        );
        assert.equal(allJournal.status, 200, JSON.stringify(allJournal.data));
        assert.ok(allJournal.data.data.some(row => row.status === 'pending_review'));
        assert.equal(Number(allJournal.data.summary_rows[0].zrs_amount), 100);
        const byAdjustmentId = await request(
            'GET',
            '/api/hr/salary/adjustments?month=2026-05&type=advance&status=all&search=%23904',
            undefined,
            withAuth({}, 'creator')
        );
        assert.equal(byAdjustmentId.status, 200, JSON.stringify(byAdjustmentId.data));
        assert.equal(byAdjustmentId.data.data.length, 1);
        assert.equal(byAdjustmentId.data.data[0].adjustment_id, 904);

        const byStaffId = await request(
            'GET',
            '/api/hr/salary/adjustments?month=2026-05&type=advance&status=all&search=52',
            undefined,
            withAuth({}, 'creator')
        );
        assert.equal(byStaffId.status, 200, JSON.stringify(byStaffId.data));
        assert.equal(byStaffId.data.data.length, 1);
        assert.equal(byStaffId.data.data[0].staff_id, 52);
        assert.equal(byStaffId.data.data[0].staff_role, 'admin');
        assert.equal(byStaffId.data.data[0].staff_department, 'Finance');

        const byReason = await request(
            'GET',
            '/api/hr/salary/adjustments?month=2026-05&type=advance&status=all&search=Pending',
            undefined,
            withAuth({}, 'creator')
        );
        assert.equal(byReason.status, 200, JSON.stringify(byReason.data));
        assert.ok(byReason.data.data.some(row => row.adjustment_id === 905));

        const duplicateNames = await request(
            'GET',
            '/api/hr/salary/adjustments?month=2026-05&type=advance&status=active&search=Onboarding',
            undefined,
            withAuth({}, 'creator')
        );
        assert.equal(duplicateNames.status, 200, JSON.stringify(duplicateNames.data));
        assert.ok(duplicateNames.data.data.some(row => row.staff_id === 45 && row.staff_role === 'animator' && row.staff_department === 'Operations'));
        assert.ok(duplicateNames.data.data.some(row => row.staff_id === 52 && row.staff_role === 'admin' && row.staff_department === 'Finance'));
        assert.equal(Number(duplicateNames.data.totals.active_amount), 130);
        assert.equal(Number(duplicateNames.data.totals.voided_amount), 40);
    });

    it('keeps ZRS read/create/void inside the payroll role matrix', async () => {
        const allowedRoles = ['creator', 'director', 'vice_director', 'hr'];
        for (const role of allowedRoles) {
            const headers = withAuth({}, role);
            const journal = await request('GET', '/api/hr/salary/adjustments?month=2026-05&type=advance', undefined, headers);
            assert.equal(journal.status, 200, `${role} GET: ${JSON.stringify(journal.data)}`);

            const createGuardProbe = await request('POST', '/api/hr/salary/adjustment', {
                staff_id: 'not-a-number',
                month: '2026-05',
                type: 'zrs',
                amount: 10
            }, headers);
            assert.equal(createGuardProbe.status, 400, `${role} POST: ${JSON.stringify(createGuardProbe.data)}`);
            assert.equal(createGuardProbe.data.code, 'ZRS_INVALID_STAFF_ID');

            const voidGuardProbe = await request('PUT', '/api/hr/salary/adjustment/999999/void', {
                reason: 'Guard probe'
            }, headers);
            assert.equal(voidGuardProbe.status, 404, `${role} PUT: ${JSON.stringify(voidGuardProbe.data)}`);
        }

        for (const role of ['manager', 'senior_manager', 'admin', 'security', 'animator']) {
            const headers = withAuth({}, role);
            const journal = await request('GET', '/api/hr/salary/adjustments?month=2026-05&type=advance', undefined, headers);
            assert.equal(journal.status, 403, `${role} GET: ${JSON.stringify(journal.data)}`);
            assert.equal(journal.data.error, 'Insufficient permissions');

            for (const type of ['advance', 'zrs']) {
                const create = await request('POST', '/api/hr/salary/adjustment', {
                    staff_id: 45,
                    month: '2026-05',
                    type,
                    amount: 10
                }, headers);
                assert.equal(create.status, 403, `${role} POST ${type}: ${JSON.stringify(create.data)}`);
                assert.equal(create.data.error, 'Insufficient permissions');
            }

            const voided = await request('PUT', '/api/hr/salary/adjustment/901/void', {
                reason: 'Should stay blocked'
            }, headers);
            assert.equal(voided.status, 403, `${role} PUT: ${JSON.stringify(voided.data)}`);
            assert.equal(voided.data.error, 'Insufficient permissions');
        }

        for (const role of ['hr']) {
            const bonusCreate = await request('POST', '/api/hr/salary/adjustment', {
                staff_id: 45,
                month: '2026-05',
                type: 'bonus',
                amount: 5
            }, withAuth({}, role));
            assert.equal(bonusCreate.status, 200, `${role} bonus: ${JSON.stringify(bonusCreate.data)}`);
            assert.equal(bonusCreate.data.data.type, 'bonus');
        }

        for (const role of ['manager', 'senior_manager', 'admin', 'security']) {
            const deniedBonus = await request('POST', '/api/hr/salary/adjustment', {
                staff_id: 45,
                month: '2026-05',
                type: 'bonus',
                amount: 5
            }, withAuth({}, role));
            assert.equal(deniedBonus.status, 403, `${role}: ${JSON.stringify(deniedBonus.data)}`);
            assert.equal(deniedBonus.data.error, 'Insufficient permissions');
        }
    });

    it('hardens ZRS create and void validation without breaking other salary adjustments', async () => {
        const securityCreate = await request('POST', '/api/hr/salary/adjustment', {
            staff_id: 45,
            month: '2026-05',
            type: 'advance',
            amount: 10
        }, withAuth({}, 'security'));
        assert.equal(securityCreate.status, 403, JSON.stringify(securityCreate.data));

        const legacyAdvanceCreate = await request('POST', '/api/hr/salary/adjustment', {
            staff_id: 45,
            month: '2026-05',
            type: 'advance',
            amount: 10
        }, withAuth());
        assert.equal(legacyAdvanceCreate.status, 400, JSON.stringify(legacyAdvanceCreate.data));
        assert.equal(legacyAdvanceCreate.data.code, 'PAYROLL_LEGACY_ADVANCE_WRITE_BLOCKED');
        assert.equal(legacyAdvanceCreate.data.replacementType, 'zrs');

        const invalidStaff = await request('POST', '/api/hr/salary/adjustment', {
            staff_id: 'not-a-number',
            month: '2026-05',
            type: 'zrs',
            amount: 10
        }, withAuth());
        assert.equal(invalidStaff.status, 400, JSON.stringify(invalidStaff.data));
        assert.equal(invalidStaff.data.code, 'ZRS_INVALID_STAFF_ID');

        const missingStaff = await request('POST', '/api/hr/salary/adjustment', {
            staff_id: 999,
            month: '2026-05',
            type: 'zrs',
            amount: 10
        }, withAuth());
        assert.equal(missingStaff.status, 404, JSON.stringify(missingStaff.data));
        assert.equal(missingStaff.data.code, 'ZRS_STAFF_NOT_FOUND');

        const inactiveStaff = await request('POST', '/api/hr/salary/adjustment', {
            staff_id: 51,
            month: '2026-05',
            type: 'zrs',
            amount: 10
        }, withAuth());
        assert.equal(inactiveStaff.status, 409, JSON.stringify(inactiveStaff.data));
        assert.equal(inactiveStaff.data.code, 'ZRS_STAFF_INACTIVE');

        const invalidAmount = await request('POST', '/api/hr/salary/adjustment', {
            staff_id: 45,
            month: '2026-05',
            type: 'zrs',
            amount: -10
        }, withAuth());
        assert.equal(invalidAmount.status, 400, JSON.stringify(invalidAmount.data));
        assert.equal(invalidAmount.data.code, 'ZRS_INVALID_AMOUNT');

        const lockedCreate = await request('POST', '/api/hr/salary/adjustment', {
            staff_id: 45,
            month: '2026-04',
            type: 'zrs',
            amount: 10
        }, withAuth());
        assert.equal(lockedCreate.status, 423, JSON.stringify(lockedCreate.data));
        assert.equal(lockedCreate.data.code, 'PAYROLL_PERIOD_LOCKED');
        assert.equal(lockedCreate.data.period_lock.is_locked, true);

        queries.length = 0;
        const validCreate = await request('POST', '/api/hr/salary/adjustment', {
            staff_id: 45,
            month: '2026-05',
            type: 'zrs',
            amount: 10,
            reason: ''
        }, withAuth());
        assert.equal(validCreate.status, 200, JSON.stringify(validCreate.data));
        assert.equal(validCreate.data.success, true);
        assert.equal(validCreate.data.data.staff_id, 45);
        assert.equal(Number(validCreate.data.data.amount), 10);
        assert.equal(validCreate.data.data.type, 'zrs');
        assert.equal(validCreate.data.data.status, 'applied');
        assert.equal(validCreate.data.data.reason, 'ЗРС під зарплату');
        const zrsCreateBeginIndex = queries.findIndex(q => /^BEGIN$/i.test(q.text));
        const zrsCreateLockIndex = queries.findIndex(q => /pg_advisory_xact_lock\(hashtextextended/i.test(q.text));
        const zrsCreateStaffIndex = queries.findIndex(q => /SELECT id, name, is_active FROM staff WHERE id = \$1 FOR UPDATE/i.test(q.text));
        const zrsCreateInsertIndex = queries.findIndex(q => /INSERT INTO salary_adjustments/i.test(q.text));
        const zrsCreateDisciplineIndex = queries.findIndex(q => /INSERT INTO discipline_actions_log/i.test(q.text));
        const zrsCreateAuditIndex = queries.findIndex(q => /INSERT INTO hr_audit_log/i.test(q.text));
        const zrsCreateCommitIndex = queries.findIndex(q => /^COMMIT$/i.test(q.text));
        assert.ok(zrsCreateBeginIndex >= 0, 'ZRS create starts a transaction');
        assert.ok(zrsCreateLockIndex > zrsCreateBeginIndex, 'ZRS create acquires month advisory lock inside transaction');
        assert.ok(zrsCreateStaffIndex > zrsCreateLockIndex, 'ZRS create checks staff after the month lock');
        assert.ok(zrsCreateInsertIndex > zrsCreateStaffIndex, 'ZRS create inserts after staff validation');
        assert.ok(zrsCreateDisciplineIndex > zrsCreateInsertIndex, 'ZRS create writes discipline audit after insert');
        assert.ok(zrsCreateAuditIndex > zrsCreateDisciplineIndex, 'ZRS create writes HR audit before commit');
        assert.ok(zrsCreateCommitIndex > zrsCreateAuditIndex, 'ZRS create commits only after required audit');

        queries.length = 0;
        const createAuditFailure = await request('POST', '/api/hr/salary/adjustment', {
            staff_id: 45,
            month: '2026-05',
            type: 'zrs',
            amount: 11,
            reason: 'ROUTE_SMOKE_AUDIT_FAIL create'
        }, withAuth());
        assert.equal(createAuditFailure.status, 500, JSON.stringify(createAuditFailure.data));
        assert.equal(queries.some(q => /^ROLLBACK$/i.test(q.text)), true, 'ZRS create audit failure rolls back');
        assert.equal(queries.some(q => /^COMMIT$/i.test(q.text)), false, 'ZRS create audit failure does not commit');
        const bonusCreate = await request('POST', '/api/hr/salary/adjustment', {
            staff_id: 45,
            month: '2026-05',
            type: 'bonus',
            amount: -25
        }, withAuth());
        assert.equal(bonusCreate.status, 200, JSON.stringify(bonusCreate.data));
        assert.equal(bonusCreate.data.data.type, 'bonus');
        assert.equal(Number(bonusCreate.data.data.amount), 25);

        const voidOtherType = await request('PUT', '/api/hr/salary/adjustment/902/void', {
            reason: 'Wrong type route smoke'
        }, withAuth());
        assert.equal(voidOtherType.status, 400, JSON.stringify(voidOtherType.data));
        assert.equal(voidOtherType.data.code, 'ZRS_VOID_TYPE_MISMATCH');

        const lockedVoid = await request('PUT', '/api/hr/salary/adjustment/903/void', {
            reason: 'Locked period route smoke'
        }, withAuth());
        assert.equal(lockedVoid.status, 423, JSON.stringify(lockedVoid.data));
        assert.equal(lockedVoid.data.code, 'PAYROLL_PERIOD_LOCKED');

        queries.length = 0;
        const missingVoidReason = await request('PUT', '/api/hr/salary/adjustment/901/void', {}, withAuth());
        assert.equal(missingVoidReason.status, 400, JSON.stringify(missingVoidReason.data));
        assert.equal(missingVoidReason.data.code, 'ZRS_VOID_REASON_REQUIRED');
        assert.equal(queries.some(q => /^BEGIN$/i.test(q.text)), false, 'missing void reason is rejected before transaction');

        queries.length = 0;
        const validVoid = await request('PUT', '/api/hr/salary/adjustment/901/void', {
            reason: 'Valid void route smoke'
        }, withAuth());
        assert.equal(validVoid.status, 200, JSON.stringify(validVoid.data));
        assert.equal(validVoid.data.success, true);
        assert.equal(validVoid.data.data.status, 'voided');
        assert.equal(validVoid.data.data.approved_by, 'route-smoke');
        const zrsVoidBeginIndex = queries.findIndex(q => /^BEGIN$/i.test(q.text));
        const zrsVoidProbeIndex = queries.findIndex(q => /SELECT id, month FROM salary_adjustments WHERE id = \$1/i.test(q.text));
        const zrsVoidLockIndex = queries.findIndex(q => /pg_advisory_xact_lock\(hashtextextended/i.test(q.text));
        const zrsVoidForUpdateIndex = queries.findIndex(q => /SELECT \* FROM salary_adjustments WHERE id = \$1 FOR UPDATE/i.test(q.text));
        const zrsVoidUpdateIndex = queries.findIndex(q => /UPDATE salary_adjustments SET status = 'voided'/i.test(q.text));
        const zrsVoidDisciplineIndex = queries.findIndex(q => /INSERT INTO discipline_actions_log/i.test(q.text));
        const zrsVoidAuditIndex = queries.findIndex(q => /INSERT INTO hr_audit_log/i.test(q.text));
        const zrsVoidCommitIndex = queries.findIndex(q => /^COMMIT$/i.test(q.text));
        assert.ok(zrsVoidBeginIndex >= 0, 'ZRS void starts a transaction');
        assert.ok(zrsVoidProbeIndex > zrsVoidBeginIndex, 'ZRS void probes month inside transaction');
        assert.ok(zrsVoidLockIndex > zrsVoidProbeIndex, 'ZRS void locks month before row update');
        assert.ok(zrsVoidForUpdateIndex > zrsVoidLockIndex, 'ZRS void locks adjustment row after month lock');
        assert.ok(zrsVoidUpdateIndex > zrsVoidForUpdateIndex, 'ZRS void updates after row lock');
        assert.ok(zrsVoidDisciplineIndex > zrsVoidUpdateIndex, 'ZRS void writes discipline audit after update');
        assert.ok(zrsVoidAuditIndex > zrsVoidDisciplineIndex, 'ZRS void writes HR audit before commit');
        assert.ok(zrsVoidCommitIndex > zrsVoidAuditIndex, 'ZRS void commits only after required audit');

        queries.length = 0;
        const voidAuditFailure = await request('PUT', `/api/hr/salary/adjustment/${validCreate.data.data.id}/void`, {
            reason: 'ROUTE_SMOKE_AUDIT_FAIL void'
        }, withAuth());
        assert.equal(voidAuditFailure.status, 500, JSON.stringify(voidAuditFailure.data));
        assert.equal(queries.some(q => /^ROLLBACK$/i.test(q.text)), true, 'ZRS void audit failure rolls back');
        assert.equal(queries.some(q => /^COMMIT$/i.test(q.text)), false, 'ZRS void audit failure does not commit');
        queries.length = 0;
        const duplicateVoid = await request('PUT', '/api/hr/salary/adjustment/901/void', {
            reason: 'Duplicate void route smoke'
        }, withAuth());
        assert.equal(duplicateVoid.status, 409, JSON.stringify(duplicateVoid.data));
        assert.equal(duplicateVoid.data.code, 'ZRS_VOID_ALREADY_PROCESSED');
        assert.equal(queries.some(q => /INSERT INTO discipline_actions_log/i.test(q.text)), false, 'duplicate void does not write another discipline audit');
        assert.equal(queries.some(q => /INSERT INTO hr_audit_log/i.test(q.text)), false, 'duplicate void does not write another HR audit');
    });

    it('persists HR company structure as editable org chart nodes', async () => {
        const loaded = await request('GET', '/api/hr/company-structure', undefined, withAuth());
        assert.equal(loaded.status, 403, 'legacy creator token without current Park membership cannot read structure');

        const insertsBeforeConflict = queries.filter(q => /INSERT INTO settings \(key, value\)/i.test(q.text)).length;
        const conflict = await request('PUT', '/api/hr/company-structure', {
            schemaVersion: 1,
            baseUpdatedAt: '2099-05-02T11:59:59Z',
            nodes: [
                { id: 'director', title: 'Stale local title', tone: 'gold', lane: 'root', order: 1 }
            ]
        }, withAuth());
        assert.equal(conflict.status, 409, JSON.stringify(conflict.data));
        assert.equal(conflict.data.success, false);
        assert.equal(conflict.data.current.updatedAt, '2099-05-02T12:00:00Z');
        assert.equal(conflict.data.current.updatedBy, 'hr_editor');

        const concurrentInitialSave = await request('PUT', '/api/hr/company-structure', {
            schemaVersion: 1,
            baseUpdatedAt: null,
            nodes: [
                { id: 'director', title: 'Created from an empty draft', tone: 'gold', lane: 'root', order: 1 }
            ]
        }, withAuth());
        assert.equal(concurrentInitialSave.status, 409, JSON.stringify(concurrentInitialSave.data));
        assert.equal(
            queries.filter(q => /INSERT INTO settings \(key, value\)/i.test(q.text)).length,
            insertsBeforeConflict,
            'stale baseUpdatedAt must not overwrite settings.hr_company_structure'
        );

        const saved = await request('PUT', '/api/hr/company-structure', {
            schemaVersion: 1,
            baseUpdatedAt: '2099-05-02T12:00:00Z',
            structure: 'оновлені нотатки',
            instructions: 'нова інструкція',
            nodes: [
                { id: 'director', title: 'Директор без корони', description: 'Root', tone: 'gold', lane: 'root', order: 1, x: 180, y: 40 },
                { id: 'ops', title: 'Операційний вузол', description: 'Ops', tone: 'bad-tone', lane: 'bad-lane', parentId: 'director', displayGroup: 'tech', order: 2, stack: 'ops-stack', meta: 'dispatch', x: 340, y: 210, collapsed: true, archived: true }
            ]
        }, withAuth());
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        assert.equal(saved.data.success, true);
        assert.equal(saved.data.data.schemaVersion, 1);
        assert.equal(saved.data.data.nodes.length, 2);
        assert.equal(saved.data.data.nodes[0].title, 'Директор без корони');
        assert.equal(saved.data.data.nodes[1].tone, 'blue');
        assert.equal(saved.data.data.nodes[1].lane, 'leadership');
        assert.equal(saved.data.data.nodes[1].parentId, 'director');
        assert.equal(saved.data.data.nodes[1].id, 'ops');
        assert.equal(saved.data.data.nodes[1].title, 'Операційний вузол');
        assert.equal(saved.data.data.nodes[1].description, 'Ops');
        assert.equal(saved.data.data.nodes[1].order, 2);
        assert.equal(saved.data.data.nodes[1].stack, 'ops-stack');
        assert.equal(saved.data.data.nodes[1].meta, 'dispatch');
        assert.equal(saved.data.data.nodes[0].displayGroup, 'admin');
        assert.equal(saved.data.data.nodes[1].displayGroup, 'tech');
        assert.equal(saved.data.data.nodes[0].x, 180);
        assert.equal(saved.data.data.nodes[0].y, 40);
        assert.equal(saved.data.data.nodes[1].x, 340);
        assert.equal(saved.data.data.nodes[1].y, 210);
        assert.equal(saved.data.data.nodes[1].collapsed, true);
        assert.equal(saved.data.data.nodes[1].archived, true);
        const invalidGroup = await request('PUT', '/api/hr/company-structure', {
            schemaVersion: 1,
            nodes: [
                { id: 'custom_ops', title: 'Custom ops', displayGroup: 'security', order: 1 }
            ]
        }, withAuth());
        assert.equal(invalidGroup.status, 200, JSON.stringify(invalidGroup.data));
        assert.equal(invalidGroup.data.success, true);
        assert.equal(invalidGroup.data.data.nodes[0].displayGroup, null);
        assert.deepEqual(invalidGroup.data.displayGroups.map(group => group.key), [
            'animators', 'trampoline', 'reception', 'admin', 'cafe', 'tech', 'cleaning', 'ungrouped'
        ]);
        assert.ok(queries.some(q => /INSERT INTO settings \(key, value\)/i.test(q.text)));
        assert.ok(queries.some(q => /INSERT INTO hr_audit_log/i.test(q.text)));
    });

    it('keeps exposed module APIs aligned with page-level role access', async () => {
        const waiterDesigns = await request('GET', '/api/designs/tags', undefined, withAuth({}, 'waiter'));
        assert.equal(waiterDesigns.status, 403, JSON.stringify(waiterDesigns.data));
        const artDesigns = await request('GET', '/api/designs/tags', undefined, withAuth({}, 'art_director'));
        assert.equal(artDesigns.status, 200, JSON.stringify(artDesigns.data));
        assert.deepEqual(artDesigns.data, []);

        const waiterCostumes = await request('GET', '/api/art-director/costumes', undefined, withAuth({}, 'waiter'));
        assert.equal(waiterCostumes.status, 403, JSON.stringify(waiterCostumes.data));
        const artCostumes = await request('GET', '/api/art-director/costumes', undefined, withAuth({}, 'art_director'));
        assert.equal(artCostumes.status, 200, JSON.stringify(artCostumes.data));
        assert.equal(artCostumes.data.success, true);
        assert.equal(artCostumes.data.data[0].name, 'Пірат Джек');
        const createdCostume = await request('POST', '/api/art-director/costumes', { name: 'Космонавт', category: 'sci-fi', size: 'L' }, withAuth({}, 'art_director'));
        assert.equal(createdCostume.status, 200, JSON.stringify(createdCostume.data));
        assert.equal(createdCostume.data.data.name, 'Космонавт');
        const hrCostumesCompatibility = await request('GET', '/api/hr/costumes', undefined, withAuth({}, 'manager'));
        assert.equal(hrCostumesCompatibility.status, 200, JSON.stringify(hrCostumesCompatibility.data));
        assert.equal(hrCostumesCompatibility.data.data[0].name, 'Пірат Джек');
        assert.equal(hrCostumesCompatibility.data.deprecated, true);
        assert.equal(hrCostumesCompatibility.data.replacement, '/api/warehouse/costumes');
        const warehouseCostumes = await request('GET', '/api/warehouse/costumes', undefined, withAuth({}, 'manager'));
        assert.equal(warehouseCostumes.status, 200, JSON.stringify(warehouseCostumes.data));
        assert.equal(warehouseCostumes.data.success, true);
        assert.equal(warehouseCostumes.data.data[0].name, 'Пірат Джек');

        const waiterMusic = await request('GET', '/api/music/overview', undefined, withAuth({}, 'waiter'));
        assert.equal(waiterMusic.status, 403, JSON.stringify(waiterMusic.data));
        const artMusic = await request('GET', '/api/music/overview', undefined, withAuth({}, 'art_director'));
        assert.equal(artMusic.status, 200, JSON.stringify(artMusic.data));
        assert.equal(artMusic.data.success, true);

        const managerReports = await request('GET', '/api/reports/accountants', undefined, withAuth({}, 'manager'));
        assert.equal(managerReports.status, 403, JSON.stringify(managerReports.data));
        const accountantReports = await request('GET', '/api/reports/accountants', undefined, withAuth({}, 'accountant'));
        assert.equal(accountantReports.status, 200, JSON.stringify(accountantReports.data));
        assert.deepEqual(accountantReports.data, []);

        const waiterChat = await request('GET', '/api/chat-real/channels', undefined, withAuth({}, 'waiter'));
        // This legacy fixture has no current Park membership. A page preset must
        // not reopen the namespace; positive member reads use actual-app tests.
        assert.equal(waiterChat.status, 403, JSON.stringify(waiterChat.data));
        assert.equal(waiterChat.data.code, 'chat_not_migrated');
        const animatorChat = await request('GET', '/api/chat-real/channels', undefined, withAuth({}, 'animator'));
        assert.equal(animatorChat.status, 403, JSON.stringify(animatorChat.data));
        assert.equal(animatorChat.data.code, 'chat_not_migrated');
    });

    it('does not allow broad query-token fallback on chat-adjacent protected routes', async () => {
        const noAuth = await request('GET', '/api/chat/channels');
        assert.equal(noAuth.status, 401);

        const queryToken = await request('GET', `/api/chat/channels?token=${authToken}`);
        assert.equal(queryToken.status, 401);

        const allowed = await request('GET', '/api/chat/channels', undefined, withAuth());
        assert.equal(allowed.status, 200, JSON.stringify(allowed.data));
        assert.equal(allowed.data.user, 'route-smoke');
    });

    it('keeps custom-secret Telegram and report-bot routes secret-gated', async () => {
        const reportMissing = await request('POST', '/api/report-bot/webhook', {});
        assert.equal(reportMissing.status, 403);

        const reportWrong = await request('POST', '/api/report-bot/webhook', {}, {
            'x-telegram-bot-api-secret-token': 'wrong'
        });
        assert.equal(reportWrong.status, 403);

        const reportOk = await request('POST', '/api/report-bot/webhook', {}, {
            'x-telegram-bot-api-secret-token': TEST_REPORT_SECRET
        });
        assert.equal(reportOk.status, 200);

        const telegramWrong = await request('POST', '/api/telegram/webhook', {}, {
            'x-telegram-bot-api-secret-token': 'wrong'
        });
        assert.equal(telegramWrong.status, 403);

        const telegramOk = await request('POST', '/api/telegram/webhook', {}, {
            'x-telegram-bot-api-secret-token': TEST_TELEGRAM_SECRET
        });
        assert.equal(telegramOk.status, 200);
    });

    it('keeps report-bot API-key routes behind the bot API key', async () => {
        const missing = await request('POST', '/api/report-bot/submit', {});
        assert.equal(missing.status, 403);

        const wrong = await request('POST', '/api/report-bot/submit', {}, { 'x-api-key': 'wrong' });
        assert.equal(wrong.status, 403);

        const acceptedKeyInvalidPayload = await request('POST', '/api/report-bot/submit', {}, {
            'x-api-key': TEST_REPORT_KEY
        });
        assert.equal(acceptedKeyInvalidPayload.status, 400);
    });
});
