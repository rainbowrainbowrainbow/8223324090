'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const frontline = require('./frontline-pilot-first-release');

const SCHEMA_VERSION = 1;
const MAX_VALIDITY_MS = 6 * 60 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 3;
const SANTA_SCHEDULE_MIGRATION = Object.freeze({
    file: 'db/migrations/456_secret_santa_same_day.sql',
    sqlHash: '1f6f97c135f0f97cbcc1ed571c9c5580573e4ffd267dbfe9c21091b1eb9f052e'
});
const TARGET = Object.freeze({
    branch: 'codex/eventgenix-production',
    railwayProjectId: 'bc28b46c-d4bc-491c-893a-d8401c633668',
    railwayEnvironment: 'production',
    railwayServiceId: '8223324090',
    liveUrl: 'https://8223324090-production.up.railway.app'
});
const TASK_KPI_CI_BASE = Object.freeze({
    liveSha: '5bb94702ae0a9085a9178cc18075978951e2d0c2',
    gitSha: 'b25f79cbd318c7c81b9431852686e96e89ad2a2d'
});
const SCHEDULE_CI_RECOVERY = Object.freeze({
    liveSha: '1f823a4b4cd8c55c17688d6f0d10f332ebf201ce',
    gitSha: 'a56d2dc31d0fed018162b0954af9b9e984c4b6d8',
    failedRun: '47517418799',
    featureSha: '644c96cf2c6db04f45fd82e6e5f63de5eedf7308',
    correctedRun: '47518583407',
    label: 'До мого рядка в графіку',
    paths: Object.freeze([
        'scripts/production-block-controller.js',
        'scripts/production-block-policy.js',
        'tests/browser/hr-onboarding-fullstack-browser-smoke.js',
        'tests/production-block-controller.test.js'
    ])
});
const SHA_PATTERN = /^[a-f0-9]{40}$/;
const BLOCK_ID_PATTERN = /^EG-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}$/;
const SENSITIVE_KEY = /(secret|token|password|database.?url|authorization|cookie)/i;
const PASSWORD_RULES_BASE = '696507e179b44dd2c2dc7107966002a9783ad4e5';
const PASSWORD_RULES_CI_RECOVERY = Object.freeze({
    functionalSha: 'cf260849a29274e4ab4f4d44432bd06e9851e604',
    failedSha: '65112ddc6dfcaa273570f2519e893e0e56681644',
    failedRun: 47541757504,
    paths: Object.freeze([
        'docs/PASSWORD_RULES_RELEASE.md',
        'scripts/production-block-controller.js',
        'scripts/production-block-policy.js',
        'scripts/trusted-qa-password-account.js',
        'tests/browser/hr-account-onboarding-receipt-smoke.js',
        'tests/production-block-controller.test.js'
    ])
});
const PASSWORD_RULES_PATHS = Object.freeze([
    "docs/PASSWORD_RULES_RELEASE.md",
    "js/app.js",
    "js/hr-page.js",
    "js/profile-page.js",
    "js/staff-account-form.js",
    "js/staff-page.js",
    "js/telegram-crm-profile.js",
    "js/ui.js",
    "routes/auth.js",
    "routes/users.js",
    "scripts/production-block-controller.js",
    "scripts/production-block-policy.js",
    "scripts/trusted-qa-password-account.js",
    "services/accountLinking.js",
    "services/accountOnboarding.js",
    "services/accountPassword.js",
    "services/credentialInput.js",
    "services/passwordAccountQa.js",
    "services/telegramCrmIdentity.js",
    "services/trustedQaRuns.js",
    "tests/account-center-contract.test.js",
    "tests/account-issued-credential.test.js",
    "tests/account-onboarding-service.test.js",
    "tests/auth-account-lifecycle.test.js",
    "tests/auth-api-session-hardening.test.js",
    "tests/hr-truthful-states-ui.test.js",
    "tests/production-block-controller.test.js",
    "tests/ui-check.js"
]);

const PROTECTED_WORKFLOWS = Object.freeze({
    BOOKING_PROFILE_08655: 'booking-profile-08655',
    PASSWORD_RULES_RELEASE: 'password-rules-release',
    PASSWORD_RULES_CI_RECOVERY: 'password-rules-ci-recovery',
    FRONTLINE_PILOT_FIRST_RELEASE: frontline.WORKFLOW,
    PROFILE_EMPLOYEE_RELEASE: 'profile-employee-release',
    AUDIT_RED_2B: 'audit-red-2b',
    ACCESS_AUDIT_BUNDLE: 'access-audit-bundle',
    ACCESS_LEGACY_ROLES: 'access-legacy-roles',
    KLESHNYA_TABLES_DROP: 'kleshnya-tables-drop',
    MY_DAY_PROFILE_RELEASE: 'my-day-profile-release-083100',
    TASK_KPI_08421: 'task-kpi-release-08421',
    TASK_KPI_08424_RECOVERY: 'task-kpi-recovery-08424',
    KPI_PROFILE_08432: 'kpi-profile-08432',
    EVENTGENIX_REMEDIATION: 'eventgenix-remediation-08417',
    EVENTGENIX_REMEDIATION_RETRY: 'eventgenix-remediation-08417-retry',
    EVENTGENIX_REMEDIATION_HR_RETRY: 'eventgenix-remediation-08417-hr-retry',
    PARK_TIMER_08443_RECOVERY: 'park-timer-recovery-08443',
    TASK_MODE_08500_RECOVERY: 'task-mode-recovery-08500',
    TASK_MODE_08500_EDUCATION_CI: 'task-mode-recovery-08500-education-ci',
    SYS_MB_AUTH_CUTOVER: 'sys-mb-auth-cutover',
    CERTIFICATE_QA_ISOLATION: 'certificate-qa-isolation',
    CERTIFICATE_CI_GATE: 'certificate-ci-gate',
    LEAD_UI_CI_GATE: 'lead-ui-ci-gate',
    CI_COST_GATE: 'ci-cost-gate',
    TASK_CENTER_CI_BASE: 'task-center-ci-base-b25f79cb',
    PERFORMANCE_CI_RELEASE: 'performance-ci-release',
    STAFF_DELETION_CI: 'staff-deletion-ci',
    HR_PAYROLL: 'hr-payroll',
    FREELANCE_SHIFT_BLOCKS: 'freelance-shift-blocks',
    FREELANCE_CANCEL_424: 'freelance-cancel-424',
    PAYROLL_425_426: 'payroll-425-426',
    FREELANCE_SCHEDULE_RELEASE: 'freelance-schedule-release-083117',
    FREELANCE_SCHEDULE_CI_RECOVERY: 'freelance-schedule-ci-recovery-083118',
    FINANCE_MANUAL_QA: 'finance-manual-qa'
});
// One reviewed payload on 0.86.54. Its only protected diff adds linked_to
// IS NULL to the two profile booking aggregates. No other auth blob is valid.
const BOOKING_PROFILE_08655 = Object.freeze({
    baseSha: 'e12c44d6a93625c2060270a67fd7769f528940bd',
    candidate: '860cb19ed125cad225f02baf51c97f86b744583b',
    payloadTree: 'bcf923382098ba87475270421c75a15d9c431baa',
    authBlob: '880b1a4f94e0a109ae97c6841f0785bdb73e8f01',
    controllerPaths: Object.freeze([
        'scripts/production-block-controller.js',
        'scripts/production-block-lock.js',
        'scripts/production-block-policy.js',
        'scripts/production-release-evidence.js',
        'tests/production-block-controller.test.js'
    ]),
    migrationHashes: Object.freeze({
        'db/migrations/513_booking_stock_allocation.sql': 'e7c961c38e2a34951b8d0ee459244e59b66d4ce7391c58ab9ba0fc6b4aa91b82',
        'db/migrations/514_promotion_rules.sql': 'c0928af7c835b868aec951e43ee65bb5af9912a8b6914ee279e377c334e6b208',
        'db/migrations/515_booking_birthday.sql': 'b36c13c948d334751b1731e8008e373885c8033123af1cd8c662d89979e37dba',
        'db/migrations/516_booking_chat_rules.sql': 'e9a3c1a2fe4d62a6c322902679d03825969564294ca8450aecf7cb497b6e6bda'
    })
});

const TASK_CENTER_CI_BASE = Object.freeze({
    baseSha: '5bb94702ae0a9085a9178cc18075978951e2d0c2',
    remoteSha: 'b25f79cbd318c7c81b9431852686e96e89ad2a2d',
    payloadSha: '5802b34800792bbb35eb2dd25bb4b73787a250a6',
    baseVersion: '0.85.6',
    version: '0.85.7',
    label: 'Автоматизація Центру задач',
    inheritedBlobs: Object.freeze({
        '.github/workflows/ci.yml': 'a88008dccb17d294835d0bc32590a348208cd44f',
        'tests/integration/hr-fixture-qa.integration.test.js': '2f52e355397d42b9ce57d07439722be5ae52917c'
    }),
    controllerPaths: Object.freeze([
        'docs/CODEX_PRODUCTION_AUTONOMY.md',
        'scripts/production-block-controller.js',
        'scripts/production-block-policy.js',
        'tests/production-block-controller.test.js'
    ]),
    migrationHashes: Object.freeze({
        'db/migrations/435_booking_day_task_runs.sql': 'd8a1508e1060c25735c28b96fe1edfd6436ec8edbe3f3fed60584a06f5207ce1',
        'db/migrations/436_recurring_task_occurrences.sql': '80a2f0cc53a617561caf214e3374e13aab5c3756c6dd48394f71de74bdbb361b',
        'db/migrations/437_legacy_booking_rule_business_scope.sql': 'c7f05c1fa80fa3b517a26548230d96cdaaedb15f8dde256e53bf0ae3803366c9'
    })
});
const PAYROLL_425_426_SQL = Object.freeze([
    {
        file: 'db/migrations/425_payroll_commission_basis_keys.sql',
        kind: 'cleanup',
        red: true,
        sqlHash: '653dd3645bc642009b5a3bab62cf1b6a1b5929a5ea54834cbfd64a2c636bf4aa'
    },
    {
        file: 'db/migrations/426_payroll_monthly_reviews.sql',
        kind: 'schema',
        red: false,
        sqlHash: '70e9e3e2b2a3578013601a98f15a9fc7e73250214ed07f326544cb8840c529f2'
    }
]);
const FREELANCE_SCHEDULE_RELEASE = Object.freeze({
    baseSha: '566c4efedef069d595fbd43071b6eb3adf68c0bf',
    baseVersion: '0.83.116',
    version: '0.83.117',
    payloadSha: 'b26ef8cc898b9386228601cffeff9d137ad515cc',
    controllerPaths: Object.freeze([
        'scripts/production-block-controller.js',
        'scripts/production-block-policy.js',
        'tests/production-block-controller.test.js'
    ])
});
const FREELANCE_SCHEDULE_CI_RECOVERY = Object.freeze({
    ...FREELANCE_SCHEDULE_RELEASE,
    version: '0.83.118',
    payloadSha: '2b573190e4f573b77125b4451652f422153e48bf',
    failedPredecessorSha: 'd58f7aaa00da96ed911def84f5c5360aedf7b1f8',
    failedCiRunId: '44208720357'
});
const TASK_KPI_08421 = Object.freeze({
    baseSha: '6012f1ccacb2f80a6354dd70fbe51bbd6cb83e16',
    baseVersion: '0.84.20',
    version: '0.84.21',
    payloadSha: '9d309347f91f0984d00f578a5ee9e04c096794e0',
    controllerPaths: Object.freeze([
        'scripts/production-block-controller.js',
        'scripts/production-block-policy.js',
        'tests/production-block-controller.test.js'
    ]),
    migrationHashes: Object.freeze({
        'db/migrations/429_freelance_cancellation_block_attendance.sql': 'e80603e759b95e6971a2df1b94435252130d54ea76ee532652dff2715c3b8d1f',
        'db/migrations/430_task_cancellation_delivery.sql': '0ff806ab975aa8470559e1f907ce10179309b410814b36b9e4d43337dbc5f51b',
        'db/migrations/431_staff_substitution_freelance_link.sql': '1f43bf4377ff6d687d1ef794e986cb60d66ab81067869c26c547c59901be256b'
    })
});
const TASK_KPI_08424_RECOVERY = Object.freeze({
    ...TASK_KPI_08421,
    version: '0.84.24',
    payloadSha: 'ed9d6f6a4031c0195f25c3d74513dbfa6fa5a11e',
    failedPredecessorSha: '26a6f00b248c78499131805e63ff704475c90987',
    failedCiRunId: '44965966334',
    failedJobs: Object.freeze(['My Day browser interactions']),
    controllerPaths: Object.freeze(['scripts/production-block-policy.js', 'tests/production-block-controller.test.js'])
});

const KPI_PROFILE_08432 = Object.freeze({
    baseSha: '179f63051ddc5763d2847b421f51a96cf3d4d0e1',
    baseVersion: '0.84.31',
    version: '0.84.32',
    payloadSha: 'd7d2f9252a5db968f927ab70b8739250d56099a6',
    authBlob: 'ad016bdf0e372b0c5cce1427d7d8e10385ef53a5',
    controllerPaths: TASK_KPI_08421.controllerPaths,
    migrationHashes: Object.freeze({})
});

function taskKpiReleaseFor(workflow) {
    if (workflow === PROTECTED_WORKFLOWS.TASK_KPI_08421) return TASK_KPI_08421;
    if (workflow === PROTECTED_WORKFLOWS.TASK_KPI_08424_RECOVERY) return TASK_KPI_08424_RECOVERY;
    if (workflow === PROTECTED_WORKFLOWS.KPI_PROFILE_08432) return KPI_PROFILE_08432;
    return null;
}

const MY_DAY_PROFILE_RELEASE = Object.freeze({
    baseSha: '125b01b21d1b62ec8d82449115044933d855503c',
    baseVersion: '0.83.99',
    version: '0.83.100',
    payloadSha: '4909bb74a5b5a4d173b3d20936347f264e0d8166',
    controllerPaths: Object.freeze([
        'scripts/production-block-controller.js',
        'scripts/production-block-policy.js',
        'tests/production-block-controller.test.js'
    ])
});
const EVENTGENIX_REMEDIATION = Object.freeze({
    baseSha: '125fe5dc6d672a0ae96f441c2fe08fde29086bf7',
    baseVersion: '0.84.16',
    version: '0.84.17',
    payloadSha: 'f9b4a86bdf70f4412d1e08dba6e9b86fbbdee0ec',
    controllerPaths: MY_DAY_PROFILE_RELEASE.controllerPaths
});
const EVENTGENIX_REMEDIATION_RETRY = Object.freeze({
    ...EVENTGENIX_REMEDIATION,
    payloadSha: 'ed65780ac52a6e856175dc46b4513c7c9699b543',
    failedPredecessorSha: 'dfcf70eb6c3bbed01316b554ddeeea79988c915a',
    failedCiRunId: '44724593284',
    failedJobs: Object.freeze(['HR and payroll PostgreSQL integration', 'My Day browser interactions'])
});
const EVENTGENIX_REMEDIATION_HR_RETRY = Object.freeze({
    ...EVENTGENIX_REMEDIATION,
    payloadSha: '3469923e9bed7ce29c0080206f1e4c03b7d049ce',
    failedPredecessorSha: '001c381e97fe3f2bab5d6da30300ba5d160db3b3',
    failedCiRunId: '44780086004',
    failedJobs: Object.freeze(['HR and payroll PostgreSQL integration']),
    controllerPaths: Object.freeze(['scripts/production-block-policy.js', 'tests/production-block-controller.test.js'])
});
const PARK_TIMER_08443_RECOVERY = Object.freeze({
    baseSha: '59a27e208afc3cdb9a6ec8438200a41ac41259b2',
    baseVersion: '0.84.42',
    version: '0.84.43',
    payloadSha: 'bb1383e5b78a8e7258f23f94b72225d94bf264d7',
    failedPredecessorSha: '23b8700d0f2887db7c303946cc82f6bc314212db',
    failedCiRunId: '45824126481',
    failedJobs: Object.freeze([
        'Education shard chromium-core (chromium)',
        'Education shard chromium-journey (chromium)',
        'Education shard webkit-flow (webkit)',
        'HR Team browser smoke'
    ]),
    redPaths: Object.freeze([]),
    controllerPaths: Object.freeze([
        'docs/integrations/checkbox/IMPLEMENTATION_STATUS.md',
        'index.html',
        'package.json',
        'scripts/production-block-policy.js',
        'tests/production-block-controller.test.js'
    ])
});
const TASK_MODE_08500_RECOVERY = Object.freeze({
    baseSha: '5ae0d54ed44cfe4cb3c7c39fe3b78861ea83d076',
    baseVersion: '0.84.114',
    version: '0.85.0',
    payloadSha: '2768ee930eb9d201070006aaadecde682d84c4ce',
    failedPredecessorSha: 'c4a5572800537c1bbe2d0f8a676ce3de0ceddd7d',
    failedCiRunId: '46288781148',
    failedJobs: Object.freeze(['HR Team browser smoke']),
    redPaths: Object.freeze([]),
    controllerPaths: Object.freeze([
        'docs/CODEX_PRODUCTION_AUTONOMY.md',
        'scripts/production-block-policy.js',
        'tests/production-block-controller.test.js'
    ])
});
const TASK_MODE_08500_EDUCATION_CI = Object.freeze({
    ...TASK_MODE_08500_RECOVERY,
    payloadSha: '55c20ac66e01e86c057b3519ad6d1d094456c343',
    failedPredecessorSha: '632ebd319a4193e8ca5e7bfe75b07cae14b43d90',
    failedCiRunId: '46719763836',
    failedJobs: Object.freeze(['Education shard chromium-lifecycle (chromium)'])
});
const FREELANCE_BASE = '46df02047c196dfa5159e27f6cfb09fe6e907b11';
const FREELANCE_RECOVERY_PARENT = 'b67cbe8998e13bf762792361bad31534e36e2e88';
const FREELANCE_RECOVERY_CI_RUN = '43521534310';
const FREELANCE_RECOVERY_PATHS = Object.freeze(normalizePathList([
    'CHANGELOG.md',
    'accounting-deposits.html',
    'afisha.html',
    'art-director.html',
    'attendance-upload.html',
    'booking-summary.html',
    'cashier-payments.html',
    'center.html',
    'certificates.html',
    'chat-settings.html',
    'chat.html',
    'checkin.html',
    'content.html',
    'copilot.html',
    'css/assistant-rail.css',
    'css/pages-shell.css',
    'css/pages.css',
    'css/sidebar-aurora.css',
    'customers.html',
    'dashboard.html',
    'data-deletion.html',
    'demo.html',
    'designer.html',
    'designs.html',
    'docs/integrations/checkbox/IMPLEMENTATION_STATUS.md',
    'finance.html',
    'game.html',
    'graduation.html',
    'guardian-ops.html',
    'hermes-studio.html',
    'hr.html',
    'index.html',
    'invite.html',
    'js/designs-page.js',
    'landing/index.html',
    'leads.html',
    'omni.html',
    'package-lock.json',
    'package.json',
    'privacy-policy.html',
    'profile.html',
    'programs.html',
    'quiz.html',
    'report-agent.html',
    'reports.html',
    'room.html',
    'scripts/production-block-controller.js',
    'scripts/production-block-policy.js',
    'server.js',
    'shop.html',
    'sound.html',
    'staff.html',
    'status.html',
    'sw.js',
    'tasks.html',
    'terms-of-service.html',
    'tests/production-block-controller.test.js',
    'tests/ui-check.js',
    'timeline-settings.html',
    'training.html',
    'warehouse.html'
]));
const FREELANCE_ATTENDANCE_RECOVERY_PATHS = Object.freeze([
    'services/backupRecovery.js',
    'tests/integration/attendance-backup-roundtrip.integration.test.js'
]);
const FREELANCE_RED_PATHS = Object.freeze(['routes/finance.js', 'routes/payroll.js']);
const FREELANCE_SQL_HASHES = Object.freeze({
    'db/migrations/395_hr_shift_segment_work_mode.sql': '3e6bac7d0515d514ba1764facb8f3e9d3a2737eb7b2b6f811971effcdd015077',
    'db/migrations/396_freelance_work_terms_and_facts.sql': '27f0b8cc1cee6a43aced5574f8632023bcfd692ff45efd586b3f18a8e5cb777e',
    'db/migrations/397_freelance_finance_movements.sql': '4f0ce8e12922cb7cad3ea32b5e7ef706c2eadc898cd90600b663fc07d596e9b9'
});
const FREELANCE_PATHS = Object.freeze(normalizePathList([
    'CHANGELOG.md',
    'accounting-deposits.html',
    'afisha.html',
    'art-director.html',
    'attendance-upload.html',
    'booking-summary.html',
    'cashier-payments.html',
    'center.html',
    'certificates.html',
    'chat-settings.html',
    'chat.html',
    'checkin.html',
    'content.html',
    'copilot.html',
    'css/assistant-rail.css',
    'css/pages-hr-staff.css',
    'css/pages-shell.css',
    'css/pages.css',
    'css/sidebar-aurora.css',
    'customers.html',
    'dashboard.html',
    'data-deletion.html',
    'db/migrations/395_hr_shift_segment_work_mode.sql',
    'db/migrations/396_freelance_work_terms_and_facts.sql',
    'db/migrations/397_freelance_finance_movements.sql',
    'demo.html',
    'designer.html',
    'designs.html',
    'docs/FREELANCE_SHIFT_BLOCKS.md',
    'docs/integrations/checkbox/IMPLEMENTATION_STATUS.md',
    'finance.html',
    'game.html',
    'graduation.html',
    'guardian-ops.html',
    'hermes-studio.html',
    'hr.html',
    'index.html',
    'invite.html',
    'js/designs-page.js',
    'js/finance-page.js',
    'js/staff-page.js',
    'js/staff-schedule-shell.js',
    'landing/index.html',
    'leads.html',
    'omni.html',
    'package-lock.json',
    'package.json',
    'privacy-policy.html',
    'profile.html',
    'programs.html',
    'quiz.html',
    'report-agent.html',
    'reports.html',
    'room.html',
    'routes/finance.js',
    'routes/hr.js',
    'routes/payroll.js',
    'routes/staff.js',
    'scripts/production-block-controller.js',
    'scripts/production-block-policy.js',
    'server.js',
    'services/hrAttendance.js',
    'services/hrFreelanceWork.js',
    'services/hrShiftSegments.js',
    'services/parkHrPayrollAccess.js',
    'services/parkStaffScheduleProjection.js',
    'services/payroll.js',
    'services/staffScheduleMutations.js',
    'services/staffSubstitutionSources.js',
    'shop.html',
    'sound.html',
    'staff.html',
    'status.html',
    'sw.js',
    'tasks.html',
    'terms-of-service.html',
    'tests/browser/freelance-shift-actual-app.js',
    'tests/hr-shift-segments-service.test.js',
    'tests/integration/freelance-shift-blocks.integration.test.js',
    'tests/park-hr-payroll-access.test.js',
    'tests/park-staff-schedule-projection.test.js',
    'tests/park-staff-schedule-routes.test.js',
    'tests/payroll-finance-workflow-contract.test.js',
    'tests/production-block-controller.test.js',
    'tests/ui-check.js',
    'timeline-settings.html',
    'training.html',
    'warehouse.html'
]));
const STAFF_DELETION_BASE = 'a6e37b311202fbe7929118aa9c5c3c0422ab0211';
const STAFF_DELETION_REVIEWED_PARENT = '8290ba7705971a94c0e9b1a1062993b25ce2037c';
const STAFF_DELETION_GATE_PATHS = Object.freeze(normalizePathList([
    'docs/STAFF_DELETION_RELEASE_REVIEW_2026-11-12.md',
    'scripts/production-block-controller.js', 'scripts/production-block-policy.js',
    'tests/production-block-controller.test.js'
]));
const STAFF_DELETION_CI_HASH = 'f7a65094771e813aaff9155cbdae44e20278f42dfa99863a49db3df5b065a54c';
const STAFF_DELETION_PATHS = Object.freeze(normalizePathList([
    ".github/workflows/ci.yml",
    "CHANGELOG.md",
    "accounting-deposits.html",
    "afisha.html",
    "art-director.html",
    "attendance-upload.html",
    "booking-summary.html",
    "cashier-payments.html",
    "center.html",
    "certificates.html",
    "chat-settings.html",
    "chat.html",
    "checkin.html",
    "content.html",
    "copilot.html",
    "css/assistant-rail.css",
    "css/hr-page.css",
    "css/pages-hr-staff.css",
    "css/pages-shell.css",
    "css/pages.css",
    "css/sidebar-aurora.css",
    "customers.html",
    "dashboard.html",
    "data-deletion.html",
    "demo.html",
    "designer.html",
    "designs.html",
    "docs/STAFF_DELETE_BUSINESS_BOUNDARY_AUDIT_2026-11-12.md",
    "docs/STAFF_DELETION_RELEASE_REVIEW_2026-11-12.md",
    "docs/integrations/checkbox/IMPLEMENTATION_STATUS.md",
    "docs/release-notes-staff-deletion.json",
    "finance.html",
    "game.html",
    "graduation.html",
    "guardian-ops.html",
    "hermes-studio.html",
    "hr.html",
    "index.html",
    "invite.html",
    "js/designs-page.js",
    "js/hr-page.js",
    "landing/index.html",
    "leads.html",
    "omni.html",
    "package-lock.json",
    "package.json",
    "privacy-policy.html",
    "profile.html",
    "programs.html",
    "quiz.html",
    "report-agent.html",
    "reports.html",
    "room.html",
    "routes/hr.js",
    "scripts/production-block-controller.js",
    "scripts/production-block-policy.js",
    "scripts/run-isolated-postgres-tests.js",
    "server.js",
    "services/legacyBusinessSurface.js",
    "services/parkHrStaffDeletionAccess.js",
    "services/staffDeletionReferences.js",
    "shop.html",
    "sound.html",
    "staff.html",
    "status.html",
    "sw.js",
    "tasks.html",
    "terms-of-service.html",
    "tests/browser/hr-staff-deletion-browser-smoke.js",
    "tests/browser/hr-team-browser-smoke.js",
    "tests/browser/hr-team-menu-browser-smoke.js",
    "tests/helpers/park-hr-deletion-router.js",
    "tests/integration/park-hr-staff-deletion-migrated.test.js",
    "tests/integration/park-hr-staff-deletion-postgres.test.js",
    "tests/park-hr-staff-card-routes.test.js",
    "tests/park-hr-staff-deletion.test.js",
    "tests/production-block-controller.test.js",
    "tests/ui-check.js",
    "timeline-settings.html",
    "training.html",
    "warehouse.html"
]));
const PERFORMANCE_CI_BASE = '8e5c312d73e9e92f9b81b0e233678b5e0d542238';
const PERFORMANCE_CI_FAILED_SHA = 'c5204dfb508a0fea8fb52be0075349015b925e24';
const PERFORMANCE_CI_FAILED_RUN = '42490074963';
const PERFORMANCE_CI_RECOVERY_PATHS = Object.freeze(normalizePathList([
    'docs/CODEX_PRODUCTION_AUTONOMY.md',
    'scripts/production-block-controller.js',
    'scripts/production-block-policy.js',
    'tests/benchmarks/runtime-artifact-smoke.js',
    'tests/production-block-controller.test.js'
]));
const PERFORMANCE_CI_WORKFLOW_HASHES = Object.freeze({
    '.github/workflows/ci.yml': 'cabaccf5d3589b42c47204c82bbc040fc2afd2737bc3e53538b9f7d074279610',
    '.github/workflows/runtime-artifact.yml': '4ccc691cd13e2bb70429ca1630fb2cc7aa332b549df8c91ff464fc9a762c0b65'
});
const PERFORMANCE_CI_CHANGED_PATHS = Object.freeze(normalizePathList([
    ...Object.keys(PERFORMANCE_CI_WORKFLOW_HASHES),
    'docs/CODEX_PRODUCTION_AUTONOMY.md',
    'scripts/production-block-controller.js',
    'scripts/production-block-policy.js',
    'scripts/runtime-artifact-inputs.js',
    'tests/benchmarks/runtime-artifact-smoke.js',
    'tests/browser/education-close-ux-browser.js',
    'tests/payment-readiness.test.js',
    'tests/production-block-controller.test.js',
    // Exact generated release markers for the prepared 0.83.23 patch.
    'CHANGELOG.md', 'accounting-deposits.html', 'afisha.html', 'art-director.html',
    'attendance-upload.html', 'booking-summary.html', 'cashier-payments.html', 'center.html',
    'certificates.html', 'chat-settings.html', 'chat.html', 'checkin.html', 'content.html',
    'copilot.html', 'css/assistant-rail.css', 'css/pages-shell.css', 'css/pages.css',
    'css/sidebar-aurora.css', 'customers.html', 'dashboard.html', 'data-deletion.html',
    'demo.html', 'designer.html', 'designs.html', 'docs/integrations/checkbox/IMPLEMENTATION_STATUS.md',
    'finance.html', 'game.html', 'graduation.html', 'guardian-ops.html', 'hermes-studio.html',
    'hr.html', 'index.html', 'invite.html', 'js/designs-page.js', 'landing/index.html', 'leads.html',
    'omni.html', 'package-lock.json', 'package.json', 'privacy-policy.html', 'profile.html',
    'programs.html', 'quiz.html', 'report-agent.html', 'reports.html', 'room.html', 'server.js',
    'shop.html', 'sound.html', 'staff.html', 'status.html', 'sw.js', 'tasks.html',
    'terms-of-service.html', 'tests/ui-check.js', 'timeline-settings.html', 'training.html', 'warehouse.html'
]));
const CERTIFICATE_QA_RED_PATHS = Object.freeze(['routes/auth.js', 'routes/finance.js']);
const CERTIFICATE_QA_MIGRATION = 'db/migrations/371_trusted_qa_certificate_lookup.sql';
const CERTIFICATE_CI_RED_PATHS = Object.freeze(['.github/workflows/ci.yml']);
const CERTIFICATE_CI_CHANGED_PATHS = Object.freeze([
    '.github/workflows/ci.yml',
    'config/schedulerSurface.js',
    'docs/CERTIFICATE_CI_GATE.md',
    'docs/CERTIFICATE_POST_02_READ_ONLY_AUDIT_2026-09-26.md',
    'docs/CERT_POST_FIX_01_RELEASE_NOTES.json',
    'docs/CODEX_PRODUCTION_AUTONOMY.md',
    'docs/SCHEDULER_SURFACE.md',
    'package.json',
    'scripts/production-block-policy.js',
    'server.js',
    'services/scheduler.js',
    'tests/browser/certificate-booking-precheck-app-smoke.js',
    'tests/integration/certificate-redemption-postgres.test.js',
    'tests/production-block-controller.test.js',
    'tests/scheduler-guard-contract.test.js',
    'tests/scheduler-notification-jobs-hardening.test.js'
]);
// 2026-12-17: one pack on the exact live base. PR 83 (CI cost gate, the only Red path),
// PR 82 (working agreement and agent permission settings), PR 81 (skill texts) and the
// Secret Santa canonical domain. No migration and no QA records.
const CI_COST_GATE = Object.freeze({
    baseSha: '376a2c46d2a156197c446523b16c0dc58523d0d3',
    baseVersion: '0.86.7',
    redPaths: Object.freeze(['.github/workflows/ci.yml']),
    paths: Object.freeze([
        '.claude/commands/code-review.md',
        '.claude/settings.json',
        '.claude/skills/frontend-design/SKILL.md',
        '.github/workflows/ci.yml',
        'AGENTS.md',
        'CLAUDE.md',
        'docs/CODEX_PRODUCTION_AUTONOMY.md',
        'docs/release-notes-ci-cost-gate.json',
        'js/secret-santa.js',
        'scripts/production-block-policy.js',
        'services/secretSanta.js',
        'services/secretSantaHttp.js',
        'services/secretSantaTelegram.js',
        'tests/production-block-controller.test.js',
        'tests/secret-santa.test.js',
        'tests/static-doc-guard.test.js'
    ])
});
const LEAD_UI_CI_RED_PATHS = Object.freeze(['.github/workflows/ci.yml']);
const LEAD_UI_CI_CHANGED_PATHS = Object.freeze([
    '.github/workflows/ci.yml',
    'css/omni-workspace.css',
    'css/pages-leads.css',
    'docs/CERTIFICATE_CLOSE_03_RELEASE_PLAN.md',
    'docs/CODEX_PRODUCTION_AUTONOMY.md',
    'docs/LEAD_UI_1_HANDOFF_2026-09-27.md',
    'docs/LEAD_UI_2_HANDOFF_2026-09-27.md',
    'docs/LEAD_UI_3_HANDOFF_2026-09-27.md',
    'docs/LEAD_UI_4_RELEASE_NOTES.json',
    'docs/LEAD_UI_4_CI_PROPOSAL.patch',
    'docs/LEAD_WORKSPACE_UI_CONTRACT.md',
    'docs/OMNI_LEAD_CONVERSATION_LINKS.md',
    'js/customers-page.js',
    'js/leads-page.js',
    'leads.html',
    'omni.html',
    'package.json',
    'scripts/production-block-policy.js',
    'services/taskDetailContract.js',
    'tests/browser/checkin-journal-browser-smoke.js',
    'tests/browser/lead-communication-selection-fixtures.js',
    'tests/browser/lead-editor-mode-fixtures.js',
    'tests/browser/lead-editor-navigation-fixtures.js',
    'tests/browser/lead-unified-card-live-readonly.js',
    'tests/browser/omni-layout.checks.cjs',
    'tests/browser/omni-lead-links-actual-app-browser-smoke.js',
    'tests/browser/omni-native-zoom.cjs',
    'tests/browser/omni-workspace-navigation-fixtures.js',
    'tests/browser/task-center-parity-browser-smoke.js',
    'tests/dashboard-leads-drilldown.test.js',
    'tests/lead-workspace-navigation.test.js',
    'tests/production-block-controller.test.js',
    'tests/task-detail-drawer.test.js',
    'tests/ui-check.js'
]);
// Audit 2026-12-09, part 2b: the owner-approved booking-open error texts in the protected
// timeline block (TIMELINE-ERROR-TEXTS-2) and the period-task overdue SQL of GET /profile.
// Exact live base, exact path inventory, one attempt, no migrations, read-only QA.
const AUDIT_RED_2B = Object.freeze({
    baseSha: 'c6af19b5945058ec320cd55d58c88ab55af61fd0',
    baseVersion: '0.85.85',
    redPaths: Object.freeze(['config/timelineProtectedSurface.js', 'routes/auth.js']),
    paths: Object.freeze([
        'config/timelineProtectedSurface.js',
        'docs/CODEX_PRODUCTION_AUTONOMY.md',
        'docs/release-notes-audit-2b.json',
        'docs/TIMELINE_PROTECTED_SURFACE.md',
        'js/timeline.js',
        'routes/auth.js',
        'scripts/production-block-controller.js',
        'scripts/production-block-policy.js',
        'tests/production-block-controller.test.js'
    ])
});
// Access audit 2026-12-11 bundle (streams S1-S9): registry rights replace hardcoded role checks
// in auth middleware, finance and payroll routes. Exact live base, exact path inventory
// (regenerate with git diff --name-only <base>...HEAD), up to three attempts, no QA, and exactly one
// reviewed Red data migration: 468 grants hr.schedule.supervise to the two named schedule supervisors and
// switches park_schedule_task_supervisors() to that grant (AC-18). It cannot ship apart from the S4 task
// code; its operator approval is the owner's Red block for this bundle.
const ACCESS_AUDIT_BUNDLE = Object.freeze({
    // access-audit-bundle:base begin
    baseSha: 'e9770c482021efd4aff9eb5e2955b3ffd1686597',
    baseVersion: '0.85.104',
    // access-audit-bundle:base end
    maxReleaseAttempts: 3,
    migrations: Object.freeze([Object.freeze({
        file: 'db/migrations/468_park_schedule_supervise_right.sql',
        kind: 'mixed',
        red: true,
        destructive: false,
        sqlHash: '5b09311bb2d44e44a28d967793fa975ddc5eb89e9a0fd76ff8ee5b520f272e91'
    })]),
    redPaths: Object.freeze(['middleware/auth.js', 'routes/auth.js', 'routes/finance.js', 'routes/payroll.js']),
    paths: Object.freeze([
        // access-audit-bundle:paths begin
        'AGENTS.md',
        'config/permissionRegistry.js',
        'config/permissionTestContracts.js',
        'config/roles.js',
        'css/account-access-editor.css',
        'db/migrations/468_park_schedule_supervise_right.sql',
        'docs/ACCESS_SURFACE.md',
        'docs/TASK_PERMISSIONS_AND_LEGACY_AUDIT.md',
        'docs/access-baseline/MATRIX.md',
        'docs/access-baseline/effective-allowlist.json',
        'docs/access-baseline/effective.json',
        'docs/access-baseline/forbidden-test-allowlist.json',
        'docs/access-baseline/matrix.json',
        'docs/access-decisions/AC-01.md',
        'docs/access-decisions/AC-02.md',
        'docs/access-decisions/AC-03.md',
        'docs/access-decisions/AC-04.md',
        'docs/access-decisions/AC-05.md',
        'docs/access-decisions/AC-06.md',
        'docs/access-decisions/AC-07.md',
        'docs/access-decisions/AC-08.md',
        'docs/access-decisions/AC-09.md',
        'docs/access-decisions/AC-10.md',
        'docs/access-decisions/AC-11.md',
        'docs/access-decisions/AC-12.md',
        'docs/access-decisions/AC-13.md',
        'docs/access-decisions/AC-14.md',
        'docs/access-decisions/AC-15.md',
        'docs/access-decisions/AC-16.md',
        'docs/access-decisions/AC-17.md',
        'docs/access-decisions/AC-18.md',
        'docs/access-decisions/AC-19.md',
        'docs/access-decisions/AC-20.md',
        'docs/access-decisions/AC-21.md',
        'docs/access-decisions/AC-22.md',
        'docs/access-decisions/AC-23.md',
        'docs/access-decisions/AC-24.md',
        'docs/access-decisions/AC-25.md',
        'docs/access-decisions/AC-26.md',
        'docs/access-decisions/AC-27.md',
        'docs/access-decisions/AC-28.md',
        'docs/access-decisions/AC-29.md',
        'docs/access-decisions/AC-30.md',
        'docs/access-decisions/AC-31.md',
        'docs/access-decisions/AC-32.md',
        'docs/access-decisions/AC-33.md',
        'docs/access-decisions/AC-34.md',
        'docs/access-decisions/AC-35.md',
        'docs/access-decisions/AC-36.md',
        'docs/access-decisions/AC-37.md',
        'docs/access-decisions/AC-38.md',
        'docs/access-decisions/README.md',
        'js/account-access-editor.js',
        'js/auth.js',
        'js/center-page.js',
        'js/certificates-page.js',
        'js/chat-page.js',
        'js/components/sidebar.js',
        'js/customers-page.js',
        'js/dashboard-page.js',
        'js/finance-page.js',
        'js/graduation.js',
        'js/hr-page.js',
        'js/hr-team/list.js',
        'js/profile-page.js',
        'js/programs-page.js',
        'js/reports-page.js',
        'js/settings.js',
        'js/staff-page.js',
        'js/timeline-context.js',
        'js/warehouse-page.js',
        'js/ws.js',
        'middleware/auth.js',
        'package.json',
        'routes/art-director.js',
        'routes/auth.js',
        'routes/banquet-deposits.js',
        'routes/center.js',
        'routes/certificates.js',
        'routes/chat.js',
        'routes/customers.js',
        'routes/dashboard.js',
        'routes/designs.js',
        'routes/employees.js',
        'routes/finance.js',
        'routes/graduation.js',
        'routes/guardian.js',
        'routes/hermes-schedule.js',
        'routes/hermes-studio.js',
        'routes/hr.js',
        'routes/kitchen-queue.js',
        'routes/leads.js',
        'routes/payroll.js',
        'routes/products.js',
        'routes/reports.js',
        'routes/staff.js',
        'routes/tasks.js',
        'routes/timeline-resources.js',
        'routes/users.js',
        'routes/warehouse.js',
        'scripts/audit-baseline-access.js',
        'scripts/baseline-access-matrix.js',
        'scripts/check-access-matrix.js',
        'scripts/check-action-permissions.js',
        'scripts/check-hardcoded-roles.js',
        'scripts/hardcoded-roles-allowlist.json',
        'scripts/lib/effective-access-matrix.js',
        'scripts/production-block-controller.js',
        'scripts/production-block-policy.js',
        'scripts/trusted-qa-baseline-access-run.js',
        'scripts/version-access-changes.js',
        'scripts/version-sync.js',
        'services/accessExplain.js',
        'services/accountAccessPolicy.js',
        'services/baselineAccessAudit.js',
        'services/businessContext.js',
        'services/businessUserAccess.js',
        'services/chatService.js',
        'services/dashboardWidgetAccess.js',
        'services/effectiveAccess.js',
        'services/effectiveAccessMatrix.js',
        'services/graduationOpsAutomation.js',
        'services/guardian.js',
        'services/guardianDelivery.js',
        'services/kitchenQueue.js',
        'services/leadNotifier.js',
        'services/legacyBusinessSurface.js',
        'services/omni-hub.js',
        'services/omniLeadAssistant.js',
        'services/organizationLifecycle.js',
        'services/parkHrPayrollAccess.js',
        'services/parkScheduleDeadlineTasks.js',
        'services/parkScheduleResponsibilities.js',
        'services/parkStaffScheduleAccess.js',
        'services/staffOperationAccess.js',
        'services/staffScheduleScope.js',
        'services/taskExecution.js',
        'services/taskPolicy.js',
        'services/timelineContext.js',
        'tests/access-effective-matrix.test.js',
        'tests/access-fix-registry.test.js',
        'tests/access-frontend-s6b.test.js',
        'tests/access-guards-s6a.test.js',
        'tests/access-hr-routes.test.js',
        'tests/access-membership-effective.test.js',
        'tests/access-tasks-s4.test.js',
        'tests/account-access-editor.test.js',
        'tests/account-access-policy.test.js',
        'tests/admission-ticket-ui.test.js',
        'tests/auth-account-lifecycle.test.js',
        'tests/auth-quick-status.test.js',
        'tests/backoffice-foundation-v2.test.js',
        'tests/banquet-deposit-revenue-access.test.js',
        'tests/banquet-deposit-routes.test.js',
        'tests/baseline-access.test.js',
        'tests/booking-package-contract.test.js',
        'tests/browser/account-access-editor.spec.js',
        'tests/browser/certificates-layout-browser-smoke.js',
        'tests/browser/freelance-shift-actual-app.js',
        'tests/browser/staff-schedule-custom-range-browser-smoke.js',
        'tests/business-context.test.js',
        'tests/business-membership-organization-guards.test.js',
        'tests/business-split-followup-ui.test.js',
        'tests/capability-parity-contract.test.js',
        'tests/center-revenue-permission.test.js',
        'tests/certificates-contract.test.js',
        'tests/chat-channel-manage-authz.test.js',
        'tests/chat-touch-mute.test.js',
        'tests/chat-unread-availability.test.js',
        'tests/customer-bulk-preview.test.js',
        'tests/customer-list-s3.test.js',
        'tests/dashboard-board-ergonomics.test.js',
        'tests/dashboard-hydration-request-budget.test.js',
        'tests/dashboard-widgets-recovery.test.js',
        'tests/design-board-isolation.test.js',
        'tests/finance-permission-contract.test.js',
        'tests/graduation-numeric-inputs.test.js',
        'tests/guardian-delivery.test.js',
        'tests/hermes-attendance-import.test.js',
        'tests/hr-shift-segments-routes.test.js',
        'tests/integration/baseline-access-qa-lifecycle.test.js',
        'tests/integration/hr-fixture-qa.integration.test.js',
        'tests/integration/multibusiness-profile-postgres.test.js',
        'tests/integration/my-day-park.integration.test.js',
        'tests/integration/organization-lifecycle-postgres.test.js',
        'tests/integration/recurring-task-recovery.integration.test.js',
        'tests/lead-deposit-hook.test.js',
        'tests/manage-settings-system-surfaces.test.js',
        'tests/organization-lifecycle.test.js',
        'tests/park-hr-payroll-access.test.js',
        'tests/park-staff-schedule-routes.test.js',
        'tests/park-staff-schedule-scope.test.js',
        'tests/payroll-hr-export-permissions.test.js',
        'tests/payroll-permissions-contract.test.js',
        'tests/payroll-profession-allocation.test.js',
        'tests/permission-executable-contract.test.js',
        'tests/permission-registry-contract.test.js',
        'tests/production-block-controller.test.js',
        'tests/products-ia.test.js',
        'tests/products-menu-image-lifecycle.test.js',
        'tests/products-menu-rendering.test.js',
        'tests/reporting-visibility-scope.test.js',
        'tests/revenue-access-group-b.test.js',
        'tests/revenue-access-surface-contract.test.js',
        'tests/route-smoke.test.js',
        'tests/sidebar-director-navigation.test.js',
        'tests/sound-admin-access.test.js',
        'tests/task-private-handoff.test.js',
        'tests/timeline-context.test.js',
        'tests/timeline-membership-isolation.test.js',
        'tests/timeline-resources.test.js',
        'tests/ui-check.js',
        'tests/warehouse-photo-intake.test.js',
        'tests/warehouse-product-isolation.test.js',
        'tests/work-queue.test.js'
        // access-audit-bundle:paths end
    ])
});
// Access follow-up 2026-12-16 (AC-21/AC-37): removes LEGACY_ROLE_MAP, requireRole and requireMinRole
// and moves their 185 route gates to registry actions with identical default roles. Exact live base,
// exact path inventory (regenerate with git diff --name-only <base>...HEAD), up to three attempts,
// no QA and no migration. Red paths are the auth middleware and the finance router; the owner
// approves the block himself.
const ACCESS_LEGACY_ROLES = Object.freeze({
    // access-legacy-roles:base begin
    baseSha: '5c72fc50781564c073374c3ec8f9e47c9e670303',
    baseVersion: '0.86.6',
    // access-legacy-roles:base end
    maxReleaseAttempts: 3,
    redPaths: Object.freeze(['middleware/auth.js', 'routes/finance.js']),
    paths: Object.freeze([
        // access-legacy-roles:paths begin
        'config/permissionRegistry.js',
        'config/permissionTestContracts.js',
        'docs/access-baseline/MATRIX.md',
        'docs/access-baseline/effective.json',
        'docs/access-baseline/matrix.json',
        'docs/access-legacy-roles-release-notes.json',
        'middleware/auth.js',
        'routes/achievements.js',
        'routes/analytics.js',
        'routes/backup.js',
        'routes/business-cards.js',
        'routes/catalogs.js',
        'routes/chat.js',
        'routes/content.js',
        'routes/contractors.js',
        'routes/demo.js',
        'routes/finance.js',
        'routes/gamification.js',
        'routes/hr.js',
        'routes/leads.js',
        'routes/marketing-agent.js',
        'routes/minigame.js',
        'routes/music.js',
        'routes/notes.js',
        'routes/omnichannel.js',
        'routes/page-statuses.js',
        'routes/procurement.js',
        'routes/products.js',
        'routes/quests.js',
        'routes/quiz.js',
        'routes/room.js',
        'routes/sales.js',
        'routes/scripts.js',
        'routes/settings.js',
        'routes/shop.js',
        'routes/stats.js',
        'routes/streaks.js',
        'routes/support.js',
        'routes/tasks.js',
        'routes/wallet.js',
        'routes/work-queue.js',
        'routes/workers.js',
        'scripts/hardcoded-roles-allowlist.json',
        'scripts/lib/effective-access-matrix.js',
        'scripts/production-block-controller.js',
        'scripts/production-block-policy.js',
        'server.js',
        'services/staffSubstitutionReply.js',
        'services/staffSubstitutionSources.js',
        'tests/access-effective-matrix.test.js',
        'tests/access-guards-s6a.test.js',
        'tests/access-legacy-roles.test.js',
        'tests/capability-parity-contract.test.js',
        'tests/finance-permission-contract.test.js',
        'tests/live-multi-segment-qa.test.js',
        'tests/location-console-announcement-library.test.js',
        'tests/manage-settings-system-surfaces.test.js',
        'tests/music-upload-route.test.js',
        'tests/omni-send-truth.test.js',
        'tests/payroll-permissions-contract.test.js',
        'tests/production-block-controller.test.js',
        'tests/products-ia.test.js',
        'tests/reporting-visibility-scope.test.js',
        'tests/revenue-access-surface-contract.test.js',
        'tests/task-achievements-integration.test.js',
        'tests/task-ai-draft-preview.test.js',
        'tests/task-ai-draft-route-contract.test.js',
        'tests/timeline-settings-page.test.js',
        'tests/wallet-resilience.test.js',
        'tests/warehouse-photo-intake.test.js'
        // access-legacy-roles:paths end
    ])
});
// Kleshnya retirement, stage 4: the owner-approved drop of the Kleshnya chat history tables
// (decision 2026-12-12). Exact live base and version, exact path inventory, one cleanup
// migration pinned to its reviewed SQL hash, no other migration, read-only QA, at most
// three attempts. The migration stays classified as cleanup/Red; the owner still approves
// the prepared block separately.
const KLESHNYA_TABLES_DROP = Object.freeze({
    baseSha: '8a3f4145893ecec661658a3e748c298900046cd3',
    baseVersion: '0.85.102',
    migrationFile: 'db/migrations/467_retire_kleshnya_tables.sql',
    sqlHash: 'fbee7fa523db4cd4e7b6715a95abbb9c982cc2d7740e573e748c2fef91033b8d',
    paths: Object.freeze([
        'db/migrations/467_retire_kleshnya_tables.sql',
        'docs/CODEX_PRODUCTION_AUTONOMY.md',
        'docs/audits/kleshnya-retirement-plan.md',
        'docs/release-notes-kleshnya-tables.json',
        'routes/support.js',
        'scripts/production-block-controller.js',
        'scripts/production-block-policy.js',
        'services/kleshnya.js',
        'services/scheduler.js',
        'tests/integration/fresh-db-startup.integration.test.js',
        'tests/integration/legacy-business-containment-postgres.test.js',
        'tests/production-block-controller.test.js'
    ])
});
function validateKleshnyaTablesDropScope(base, baseVersion, version, qa, migrations, attempts) {
    const item = migrations[0];
    fail(base === KLESHNYA_TABLES_DROP.baseSha && baseVersion === KLESHNYA_TABLES_DROP.baseVersion
        && version === KLESHNYA_TABLES_DROP.baseVersion
        && qa.enabled === false && attempts >= 1 && attempts <= 3 && migrations.length === 1
        && item.file === KLESHNYA_TABLES_DROP.migrationFile
        && item.kind === 'cleanup' && item.red === true && item.destructive === true
        && item.sqlHash === KLESHNYA_TABLES_DROP.sqlHash,
    'Kleshnya tables drop scope or migration hash differs', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
}
const PROFILE_EMPLOYEE_BASE_SHA = '81a5719104948e54225616990924fab60502f0db';
const PROFILE_EMPLOYEE_AUTH_BLOB = '3b41051d26e2f584d0ed2cea026db9fa5a3e4416';
// 0.85.82 (a791c433) reached the production branch but its production-push CI failed on
// the shared flaky My Day browser job, so it was never deployed. The retry fast-forwards
// from it; after a flaky failure of its own push CI and a green job rerun, the exact
// candidate itself may already be the remote tip.
const PROFILE_EMPLOYEE_FAILED_PREDECESSOR_SHA = 'a791c43359216390e99b72150e834ff45608416c';
const PROFILE_EMPLOYEE_RELEASE_PATHS = Object.freeze([
    'accounting-deposits.html', 'afisha.html', 'art-director.html',
    'attendance-upload.html', 'booking-summary.html', 'cashier-payments.html',
    'center.html', 'certificates.html', 'chat-settings.html',
    'chat.html', 'checkin.html', 'config/cssSurface.js',
    'config/knip.js', 'config/themeSurface.js', 'content.html',
    'css/assistant-rail.css', 'css/pages-cabinet.css', 'css/pages-profile.css',
    'css/pages-shell.css', 'css/pages-tasks.css', 'css/pages.css',
    'css/profile-my-day.css', 'css/profile-page.css', 'css/responsive.css',
    'css/sidebar-aurora.css', 'customers.html', 'dashboard.html',
    'data-deletion.html', 'demo.html', 'designer.html',
    'designs.html', 'docs/CODEX_PRODUCTION_AUTONOMY.md', 'docs/CSS_SURFACE.md',
    'docs/audits/profile-before-after.html', 'docs/audits/profile-cleanup-plan.md', 'docs/audits/profile-cleanup-report.md',
    'docs/audits/profile-control-ui-audit.md', 'docs/audits/profile-frame-ui-audit.md', 'docs/audits/profile-results-ui-audit.md',
    'docs/audits/profile-salary-ui-audit.md', 'docs/audits/profile-settings-ui-audit.md', 'docs/audits/profile-workbase-ui-audit.md',
    'docs/audits/screenshots/profile-after/control-dark-375.jpg', 'docs/audits/screenshots/profile-after/control-dark-800.jpg', 'docs/audits/screenshots/profile-after/control-light-375.jpg',
    'docs/audits/screenshots/profile-after/control-light-800.jpg', 'docs/audits/screenshots/profile-after/myday-dark-375.jpg', 'docs/audits/screenshots/profile-after/myday-dark-800.jpg',
    'docs/audits/screenshots/profile-after/myday-light-375.jpg', 'docs/audits/screenshots/profile-after/myday-light-800.jpg', 'docs/audits/screenshots/profile-after/results-dark-375.jpg',
    'docs/audits/screenshots/profile-after/results-dark-800.jpg', 'docs/audits/screenshots/profile-after/results-light-375.jpg', 'docs/audits/screenshots/profile-after/results-light-800.jpg',
    'docs/audits/screenshots/profile-after/salary-dark-375.jpg', 'docs/audits/screenshots/profile-after/salary-dark-800.jpg', 'docs/audits/screenshots/profile-after/salary-light-375.jpg',
    'docs/audits/screenshots/profile-after/salary-light-800.jpg', 'docs/audits/screenshots/profile-after/settings-dark-375.jpg', 'docs/audits/screenshots/profile-after/settings-dark-800.jpg',
    'docs/audits/screenshots/profile-after/settings-light-375.jpg', 'docs/audits/screenshots/profile-after/settings-light-800.jpg', 'docs/audits/screenshots/profile-after/workbase-dark-375.jpg',
    'docs/audits/screenshots/profile-after/workbase-dark-800.jpg', 'docs/audits/screenshots/profile-after/workbase-light-375.jpg', 'docs/audits/screenshots/profile-after/workbase-light-800.jpg',
    'docs/audits/screenshots/profile-before/control-375.jpg', 'docs/audits/screenshots/profile-before/control-dark-list-stale-header.jpg', 'docs/audits/screenshots/profile-before/control-task-opens-in-myday.jpg',
    'docs/audits/screenshots/profile-before/frame-375-header-and-tabs.jpg', 'docs/audits/screenshots/profile-before/frame-work-access-check.jpg', 'docs/audits/screenshots/profile-before/frame-working-role-panel-english.jpg',
    'docs/audits/screenshots/profile-before/results-375.jpg', 'docs/audits/screenshots/profile-before/results-dark-month-picker-stuck.jpg', 'docs/audits/screenshots/profile-before/results-dark.jpg',
    'docs/audits/screenshots/profile-before/salary-375.jpg', 'docs/audits/screenshots/profile-before/salary-dark-details-open.jpg', 'docs/audits/screenshots/profile-before/salary-dark-stale-header.jpg',
    'docs/audits/screenshots/profile-before/salary-light-full-header.jpg', 'docs/audits/screenshots/profile-before/settings-dark-avatar-save-500.jpg', 'docs/audits/screenshots/profile-before/settings-dark.jpg',
    'docs/audits/screenshots/profile-before/settings-light.jpg', 'docs/audits/screenshots/profile-before/workbase-dark.jpg', 'docs/audits/screenshots/profile-before/workbase-light.jpg',
    'docs/audits/screenshots/profile-compare/avatar-editor-375.jpg', 'docs/audits/screenshots/profile-compare/control-after.jpg', 'docs/audits/screenshots/profile-compare/control-before.jpg',
    'docs/audits/screenshots/profile-compare/control-done-after.jpg', 'docs/audits/screenshots/profile-compare/control-done-before.jpg', 'docs/audits/screenshots/profile-compare/month-picker-after.jpg',
    'docs/audits/screenshots/profile-compare/month-picker-before.jpg', 'docs/audits/screenshots/profile-compare/myday-after.jpg', 'docs/audits/screenshots/profile-compare/myday-before.jpg',
    'docs/audits/screenshots/profile-compare/phone-header-after.jpg', 'docs/audits/screenshots/profile-compare/phone-header-before.jpg', 'docs/audits/screenshots/profile-compare/results-after.jpg',
    'docs/audits/screenshots/profile-compare/results-before.jpg', 'docs/audits/screenshots/profile-compare/results-comparison-800.jpg', 'docs/audits/screenshots/profile-compare/salary-after.jpg',
    'docs/audits/screenshots/profile-compare/salary-before.jpg', 'docs/audits/screenshots/profile-compare/salary-hidden-heading-800.jpg', 'docs/audits/screenshots/profile-compare/settings-after.jpg',
    'docs/audits/screenshots/profile-compare/settings-before.jpg', 'docs/audits/screenshots/profile-compare/settings-loading-800.jpg', 'docs/audits/screenshots/profile-compare/workbase-after.jpg',
    'docs/audits/screenshots/profile-compare/workbase-before.jpg', 'docs/integrations/checkbox/IMPLEMENTATION_STATUS.md', 'docs/release-notes-profile-cleanup.json',
    'finance.html', 'game.html', 'graduation.html',
    'guardian-ops.html', 'hermes-studio.html', 'hr.html',
    'index.html', 'invite.html', 'js/alerts.js',
    'js/components/sidebar.js', 'js/designs-page.js', 'js/profile-employee-views.js',
    'js/profile-game-legacy.js', 'js/profile-page.js', 'js/telegram-crm-profile.js',
    'js/training-page.js', 'kitchen-queue.html', 'landing/index.html',
    'leads.html', 'omni.html', 'package-lock.json',
    'package.json', 'privacy-policy.html', 'profile.html',
    'programs.html', 'quiz.html', 'report-agent.html',
    'reports.html', 'room.html', 'routes/auth.js',
    'scripts/production-block-controller.js', 'scripts/production-block-policy.js', 'secret-santa-guest.html',
    'secret-santa-organizer.html', 'secret-santa.html', 'server.js',
    'services/profileEmployee.js', 'services/taskCabinetProjection.js', 'shop.html',
    'sound.html', 'staff.html', 'status.html',
    'sw.js', 'tasks.html', 'terms-of-service.html',
    'tests/browser/baseline-access-actual-app-smoke.js', 'tests/browser/business-cabinet-manager.spec.js', 'tests/browser/my-day-park-actual-app-smoke.js',
    'tests/browser/profile-cleanup-checks.js', 'tests/browser/profile-employee-cabinet-browser-smoke.js', 'tests/customers-profile-async.test.js',
    'tests/integration/my-day-park.integration.test.js', 'tests/integration/profile-employee-cabinet.integration.test.js', 'tests/production-block-controller.test.js',
    'tests/profile-employee-months.test.js', 'tests/profile-hr-professions-foundation.test.js', 'tests/profile-tasker-segments.test.js',
    'tests/route-smoke.test.js', 'tests/sidebar-director-navigation.test.js', 'tests/task-achievements-integration.test.js',
    'tests/ui-check.js', 'timeline-settings.html', 'training.html',
    'warehouse.html',
].sort());

const HR_PAYROLL_MIGRATION = 'db/migrations/374_payroll_day_exceptions.sql';
const HR_PAYROLL_RED_PATHS = Object.freeze(['.github/workflows/ci.yml', 'routes/payroll.js']);
// Exact reviewed HR implementation and generated release inventory; no path prefixes or globs.
const HR_PAYROLL_CHANGED_PATHS = Object.freeze([
    // Exact v0.82.57 generated release/cache files, reviewed separately from HR runtime.
    "CHANGELOG.md",
    "accounting-deposits.html",
    "afisha.html",
    "art-director.html",
    "booking-summary.html",
    "cashier-payments.html",
    "center.html",
    "certificates.html",
    "chat-settings.html",
    "chat.html",
    "checkin.html",
    "content.html",
    "copilot.html",
    "css/assistant-rail.css",
    "css/pages-shell.css",
    "css/pages.css",
    "css/sidebar-aurora.css",
    "customers.html",
    "dashboard.html",
    "data-deletion.html",
    "demo.html",
    "designer.html",
    "designs.html",
    "docs/integrations/checkbox/IMPLEMENTATION_STATUS.md",
    "finance.html",
    "game.html",
    "graduation.html",
    "guardian-ops.html",
    "hermes-studio.html",
    "index.html",
    "invite.html",
    "js/designs-page.js",
    "landing/index.html",
    "leads.html",
    "omni.html",
    "package-lock.json",
    "privacy-policy.html",
    "profile.html",
    "programs.html",
    "quiz.html",
    "report-agent.html",
    "reports.html",
    "room.html",
    "server.js",
    "shop.html",
    "sound.html",
    "staff.html",
    "status.html",
    "sw.js",
    "tasks.html",
    "terms-of-service.html",
    "tests/ui-check.js",
    "timeline-settings.html",
    "training.html",
    "warehouse.html",
    "docs/HR_PAY_RELEASE_NOTES.json",

    "services/parkHrPayrollAccess.js",
    "tests/park-hr-payroll-access.test.js",
    "tests/park-hr-staff-card-routes.test.js",
    "tests/park-hr-today-routes.test.js",
    "tests/park-staff-schedule-routes.test.js",
    ".github/workflows/ci.yml",
    "tests/browser/hr-pay-actual-app-browser-smoke.js",
    "css/hr-page.css",
    "css/pages-hr-staff.css",
    "db/migrations/374_payroll_day_exceptions.sql",
    "docs/CODEX_PRODUCTION_AUTONOMY.md",
    "docs/HR_PAY_PROTECTED_RELEASE.md",
    "docs/HR_PAY_RELEASE_READINESS_2026-10-03.md",
    "hr.html",
    "js/finance-page.js",
    "js/hr-page.js",
    "js/staff-page.js",
    "package.json",
    "routes/hr.js",
    "routes/payroll.js",
    "routes/staff.js",
    "scripts/audit-hr-pay-readiness.js",
    "scripts/production-block-controller.js",
    "scripts/production-block-policy.js",
    "scripts/run-isolated-postgres-tests.js",
    "services/hrAttendance.js",
    "services/hrPayReadiness.js",
    "services/hrPayrollConditions.js",
    "services/hrPayrollProfiles.js",
    "services/hrShiftSegments.js",
    "services/parkStaffScheduleProjection.js",
    "services/payroll.js",
    "services/payrollConditionCalculation.js",
    "services/professions.js",
    "tests/backoffice-foundation.test.js",
    "tests/browser/hr-team-browser-smoke.js",
    "tests/browser/staff-schedule-custom-range-browser-smoke.js",
    "tests/hr-attendance-clock-in.test.js",
    "tests/hr-attendance-segments.test.js",
    "tests/hr-pay-conditions-server.test.js",
    "tests/hr-pay-conditions-ui.test.js",
    "tests/hr-pay-rate-safety.test.js",
    "tests/hr-pay-readiness.test.js",
    "tests/hr-pay-schedule-draft.test.js",
    "tests/hr-payroll-profiles-service.test.js",
    "tests/hr-profession-readiness-static.test.js",
    "tests/hr-shift-segments-service.test.js",
    "tests/integration/hr-attendance-compensation-snapshot.integration.test.js",
    "tests/integration/payroll-profiles-conditions.integration.test.js",
    "tests/integration/payroll-profiles.integration.test.js",
    "tests/integration/payroll-fullstack-settlement.integration.test.js",
    "tests/isolated-postgres-test-flow.test.js",
    "tests/integration/payroll-simultaneous-additional.integration.test.js",
    "tests/payroll-profession-allocation.test.js",
    "tests/payroll-reporting-routes.contract.js",
    "tests/production-block-controller.test.js",
    "tests/staff-schedule-business-context.test.js",
    "tests/staff-schedule-history-static.test.js",
    "tests/staff-schedule-segments-ui.test.js"
]);
const SYS_MB_PROTECTED_PATH_PATTERNS = Object.freeze([
    /^config\/permissionRegistry\.js$/,
    /^middleware\/auth\.js$/,
    /^routes\/(?:auth|organizations|finance|payroll)\.js$/,
    /^services\/(?:accountAccessPolicy|businessContext|businessCutover|businessMembership|businessModuleRegistry|businessUserAccess|legacyBusinessSurface|websocketEventAccess)\.js$/,
    /^db\/migrations\/(?:357_organizations_business_memberships|363_multibusiness_cutover_journal_telemetry|364_catalog_ownership_markers|365_business_cutover_journal_approval_receipts)\.sql$/,
    /^scripts\/(?:audit-multibusiness-ownership|production-block-controller|production-block-policy|sys-mb-[a-z0-9-]+)\.cjs$/,
    /^tests\/(?:business-cutover|business-membership-security|business-module-registry|legacy-business-surface|multibusiness-ownership-preflight|production-block-controller)\.test\.js$/,
    /^tests\/integration\/(?:business-cutover-journal-postgres|sys-mb-[a-z0-9-]+)\.test\.js$/,
    /^docs\/workstreams\/sys-multibusiness\//
]);
const RED_PATH_PATTERNS = Object.freeze([
    /^\.github\/workflows\//,
    /(^|\/)railway(?:\.json|\.toml|\/)/i,
    /(^|\/)(?:\.env|secrets?)(?:\.|$)/i,
    /^config\/timelineProtectedSurface\.js$/,
    /^middleware\/auth\.js$/,
    /^routes\/(?:auth|payments?|payroll|finance)\.js$/
]);

// Exact finance implementation and release markers; no auth, provider, CI or settings paths.
const FINANCE_MANUAL_RED_PATHS = Object.freeze(['routes/finance.js', 'routes/payroll.js']);
const FINANCE_MANUAL_CHANGED_PATHS = Object.freeze([
    'config/cssSurface.js', 'css/dark-mode.css', 'css/finance-money.css', 'css/finance-redesign.css',
    'db/migrations/381_finance_manual_money.sql', 'db/migrations/382_finance_trusted_qa.sql',
    'docs/CSS_SURFACE.md', 'docs/FINANCE_MONEY_FLOW_CONTRACT_DRAFT.md',
    'docs/FINANCE_MONEY_LOCAL_STATUS_2026-10-07.md', 'docs/FINANCE_PRODUCTION_QA_PLAN_2026-10-07.md',
    'docs/FINANCE_WORKFLOW_WAVE1_STATUS_2026-10-07.md', 'docs/CODEX_PRODUCTION_AUTONOMY.md',
    'docs/FINANCE_PRODUCTION_QA_STATUS_2026-10-08.md', 'docs/FINANCE_PRODUCTION_QA_RELEASE_NOTES.json',
    'js/analytics-page.js', 'js/finance-money.js', 'js/finance-page.js',
    'routes/finance.js', 'routes/analytics.js', 'routes/payroll.js', 'routes/report-bot.js',
    'routes/dashboard.js', 'routes/stats.js', 'routes/board.js', 'routes/center.js',
    'services/financeMoneyMovements.js', 'services/financeMoneyQa.js', 'services/trustedQaRuns.js',
    'services/financeQaReadScope.js',
    'scripts/production-block-policy.js', 'scripts/production-block-controller.js',
    'scripts/run-isolated-postgres-tests.js', 'scripts/trusted-qa-finance-run.js',
    'tests/analytics-widgets-ui.test.js', 'tests/browser/finance-money-actual-app-browser-smoke.js',
    'tests/browser/finance-money-production-qa.js', 'tests/finance-money-production-qa.test.js',
    'tests/browser/finance-workflow-fixture.js', 'tests/chat-task-authz.test.js',
    'tests/finance-money-service-boundaries.test.js', 'tests/finance-money-ui.test.js',
    'tests/finance-money-qa-ui.test.js', 'tests/finance-money-qa.test.js',
    'tests/finance-qa-read-scope.test.js', 'tests/finance-business-isolation.test.js',
    'tests/finance-qa-report-scope.test.js',
    'tests/finance-workflow-ui.test.js', 'tests/integration/finance-money-movements.integration.test.js',
    'tests/integration/finance-money-qa.integration.test.js', 'tests/integration/finance-transactions-pnl.integration.test.js',
    'tests/integration/costing-management-postgres.test.js',
    'tests/isolated-postgres-test-flow.test.js', 'tests/operational-business-context.test.js',
    'tests/payroll-finance-workflow-contract.test.js', 'tests/production-block-controller.test.js', 'tests/route-smoke.test.js',
    // Generated version/cache inventory is enumerated independently of other protected workflows.
    'CHANGELOG.md', 'accounting-deposits.html', 'afisha.html', 'art-director.html', 'booking-summary.html',
    'cashier-payments.html', 'center.html', 'certificates.html', 'chat-settings.html', 'chat.html',
    'checkin.html', 'content.html', 'copilot.html', 'css/assistant-rail.css', 'css/pages-shell.css',
    'css/pages.css', 'css/sidebar-aurora.css', 'customers.html', 'dashboard.html', 'data-deletion.html',
    'demo.html', 'designer.html', 'designs.html', 'docs/integrations/checkbox/IMPLEMENTATION_STATUS.md',
    'finance.html', 'game.html', 'graduation.html', 'guardian-ops.html', 'hermes-studio.html', 'hr.html',
    'index.html', 'invite.html', 'js/designs-page.js', 'landing/index.html', 'leads.html', 'omni.html',
    'package-lock.json', 'package.json', 'privacy-policy.html', 'profile.html', 'programs.html', 'quiz.html',
    'report-agent.html', 'reports.html', 'room.html', 'server.js', 'shop.html', 'sound.html', 'staff.html',
    'status.html', 'sw.js', 'tasks.html', 'terms-of-service.html', 'tests/ui-check.js',
    'timeline-settings.html', 'training.html', 'warehouse.html'
]);
const FINANCE_MANUAL_REQUIRED_PATHS = Object.freeze([
    'routes/finance.js', 'services/financeMoneyMovements.js', 'services/financeMoneyQa.js',
    'services/trustedQaRuns.js', 'scripts/trusted-qa-finance-run.js', 'scripts/run-isolated-postgres-tests.js',
    'db/migrations/381_finance_manual_money.sql', 'db/migrations/382_finance_trusted_qa.sql',
    'tests/integration/finance-money-movements.integration.test.js',
    'tests/integration/finance-money-qa.integration.test.js', 'tests/browser/finance-money-actual-app-browser-smoke.js'
]);
// Hash the exact reviewed SQL after CRLF -> LF only; preserve every other byte.
const FINANCE_MANUAL_SQL_HASHES = Object.freeze({
    'db/migrations/381_finance_manual_money.sql': '087fd042bc05ba204157757bedb8404f4eee826974a38615680a54abd97c39aa',
    'db/migrations/382_finance_trusted_qa.sql': '019eb1422489f2f25c091bbe0b18b31a86a6b73db9d58b3538abe0511253ef05'
});
const FINANCE_SQL_EXCEPTION = 'finance-manual-qa:reviewed-exact-sql';

class ProductionBlockError extends Error {
    constructor(message, code = 'PRODUCTION_BLOCK_FAILED', details = {}) {
        super(message);
        this.name = 'ProductionBlockError';
        this.code = code;
        this.details = details;
    }
}

function fail(condition, message, code, details = {}) {
    if (!condition) throw new ProductionBlockError(message, code, details);
}

function stableValue(value) {
    if (Array.isArray(value)) return value.map(stableValue);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
}

function stableJson(value) {
    return `${JSON.stringify(stableValue(value), null, 2)}\n`;
}

function hashValue(value) {
    return crypto.createHash('sha256').update(stableJson(value)).digest('hex');
}

function hashableManifest(manifest) {
    const { manifestHash, runtimeState, ...signed } = manifest || {};
    return signed;
}

function manifestHash(manifest) {
    return hashValue(hashableManifest(manifest));
}

function sanitize(value, key = '') {
    if (SENSITIVE_KEY.test(key)) return '[redacted]';
    if (Array.isArray(value)) return value.map(item => sanitize(item));
    if (value && typeof value === 'object') {
        if (value instanceof Date) return value.toISOString();
        return Object.fromEntries(Object.entries(value).map(([nextKey, nextValue]) => [nextKey, sanitize(nextValue, nextKey)]));
    }
    if (typeof value === 'string') {
        return value
            .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
            .replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted-database-url]');
    }
    return value;
}

function migrationNumber(file) {
    const match = path.basename(file).match(/^(\d{3})_/);
    return match ? Number(match[1]) : null;
}

function migrationSqlHash(sql) {
    return crypto.createHash('sha256').update(String(sql).replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

function isPreparedProtectedWorkflow(kind) {
    if (kind === PROTECTED_WORKFLOWS.BOOKING_PROFILE_08655) return true;
    return [PROTECTED_WORKFLOWS.HR_PAYROLL, PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA,
        PROTECTED_WORKFLOWS.PERFORMANCE_CI_RELEASE, PROTECTED_WORKFLOWS.STAFF_DELETION_CI,
        PROTECTED_WORKFLOWS.PROFILE_EMPLOYEE_RELEASE, PROTECTED_WORKFLOWS.MY_DAY_PROFILE_RELEASE,
        PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS, PROTECTED_WORKFLOWS.FREELANCE_CANCEL_424,
        PROTECTED_WORKFLOWS.PAYROLL_425_426, PROTECTED_WORKFLOWS.TASK_CENTER_CI_BASE, frontline.WORKFLOW]
        .includes(kind) || Boolean(freelanceScheduleReleaseFor(kind) || eventGenixRemediationFor(kind) || taskKpiReleaseFor(kind));
}

function isPreparedProtectedRelease(manifest) {
    return isPreparedProtectedWorkflow(manifest.allowedProtectedWorkflow?.kind);
}

function assertTaskCenterCiPayload(proof) {
    fail(proof?.payloadSha === TASK_CENTER_CI_BASE.payloadSha
        && stableJson(proof.inheritedBlobs) === stableJson(TASK_CENTER_CI_BASE.inheritedBlobs),
        'Task Center release differs from its reviewed payload or inherited CI files',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
}

function validateTaskCenterCiScope({ baseSha, baseVersion, version, remoteSha, qaScope, migrations, attempts, label }) {
    const reviewed = TASK_CENTER_CI_BASE;
    fail(baseSha === reviewed.baseSha && baseVersion === reviewed.baseVersion && version === reviewed.version
        && qaScope.enabled === false && attempts === 1 && label === reviewed.label
        && stableJson(migrations.map(item => item.file).sort()) === stableJson(Object.keys(reviewed.migrationHashes)),
        'Task Center requires its exact base, patch, migrations, one attempt and read-only QA',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    fail(remoteSha === reviewed.remoteSha, 'Task Center requires the exact inherited production ref',
        'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    for (const item of migrations) {
        fail(item.kind === 'schema' && item.red === false && item.destructive === false
            && item.sqlHash === reviewed.migrationHashes[item.file],
        'Task Center migration differs from the reviewed additive SQL', 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT', { file: item.file });
    }
}

function assertPerformanceCiWorkflowHashes(hashes = {}) {
    fail(stableJson(hashes) === stableJson(PERFORMANCE_CI_WORKFLOW_HASHES),
        'Performance CI workflow contents differ from the reviewed files',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
}

function assertPerformanceCiRecovery({ parent, changedPaths } = {}) {
    fail(parent === PERFORMANCE_CI_FAILED_SHA
        && stableJson(normalizePathList(changedPaths)) === stableJson(PERFORMANCE_CI_RECOVERY_PATHS),
    'Performance CI recovery must be one direct correction of the exact failed candidate',
    'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
}

function validatePerformanceCiScope(baseSha, baseVersion, version, qa, migrations, attempts) {
    fail(baseSha === PERFORMANCE_CI_BASE && baseVersion === '0.83.22' && version === '0.83.23',
        'Performance CI release requires the reviewed base and prepared patch',
        'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    fail(qa.enabled === false && migrations.length === 0 && attempts === 1,
        'Performance CI release permits one attempt without migrations or QA records',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
}

function migrationHeader(sql, name) {
    const match = String(sql || '').match(new RegExp(`^\\s*--\\s*${name}:\\s*(.+)$`, 'im'));
    return match ? match[1].trim() : '';
}

function classifyMigration(file, sql) {
    const headerKind = migrationHeader(sql, 'MIGRATION_KIND').toLowerCase();
    const normalized = String(sql || '')
        .replace(/--.*$/gm, '')
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .toLowerCase();
    const destructive = /\b(drop|truncate|delete\s+from)\b/.test(normalized)
        || /\balter\s+table\b[\s\S]*?\bdrop\b/.test(normalized);
    const dataMutation = /\b(insert\s+into|update\s+|delete\s+from|merge\s+into)\b/.test(normalized);
    const schemaMutation = /\b(create|alter|drop)\s+(table|index|type|function|trigger|view|extension)\b/.test(normalized);
    let kind = headerKind || (schemaMutation && dataMutation ? 'mixed' : schemaMutation ? 'schema' : dataMutation ? 'data-fix' : 'unknown');
    // This reviewed SQL replaces the schedule constraint and preserves existing rows.
    const scheduleMigration = file === SANTA_SCHEDULE_MIGRATION.file;
    const sqlHash = scheduleMigration ? migrationSqlHash(sql) : null;
    if (destructive && sqlHash !== SANTA_SCHEDULE_MIGRATION.sqlHash) kind = 'cleanup';
    const safety = migrationHeader(sql, 'SAFETY');
    const rollback = migrationHeader(sql, 'ROLLBACK');
    const dataScope = migrationHeader(sql, 'DATA_SCOPE');
    const sensitiveDataScope = /\b(customer|client|booking|staff|employee|finance|payroll|payment|auth|session|role|permission)\b/i.test(dataScope);
    const incompleteDataFix = kind === 'data-fix' && (!safety || !rollback || !dataScope);
    const redReason = kind === 'cleanup'
        ? 'cleanup/destructive migration'
        : (kind === 'mixed'
            ? 'mixed schema/data migration'
            : (kind === 'unknown'
                ? 'unknown migration classification'
                : (sensitiveDataScope
                    ? 'real or protected data scope'
                    : (incompleteDataFix ? 'data-fix migration lacks SAFETY, ROLLBACK, or DATA_SCOPE evidence' : ''))));
    return {
        file: file.replaceAll('\\', '/'),
        number: migrationNumber(file),
        kind,
        safety,
        rollback,
        dataScope: dataScope || null,
        destructive,
        ...(scheduleMigration && { sqlHash }),
        red: Boolean(redReason) || (scheduleMigration && sqlHash !== SANTA_SCHEDULE_MIGRATION.sqlHash),
        redReason: redReason || (scheduleMigration && sqlHash !== SANTA_SCHEDULE_MIGRATION.sqlHash
            ? 'reviewed Secret Santa migration differs' : null)
    };
}

function normalizePathList(paths = []) {
    return [...new Set(paths.map(file => String(file || '').replaceAll('\\', '/')).filter(Boolean))].sort();
}

function redChangedPaths(paths = []) {
    return normalizePathList(paths).filter(file => RED_PATH_PATTERNS.some(pattern => pattern.test(file)));
}

function isSysMbProtectedPath(file) {
    const normalized = String(file || '').replaceAll('\\', '/');
    return SYS_MB_PROTECTED_PATH_PATTERNS.some(pattern => pattern.test(normalized));
}

function validateProtectedWorkflow(workflow, changedPaths = [], redPaths = []) {
    if (!workflow || workflow === 'none') {
        fail(redPaths.length === 0, 'Candidate changes include Red protected paths', 'PRODUCTION_BLOCK_RED_PATHS', { paths: redPaths });
        return { enabled: false, kind: null, protectedChangedPaths: [] };
    }
    fail(Object.values(PROTECTED_WORKFLOWS).includes(workflow),
        'Unsupported protected production workflow', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_INVALID');
    if (workflow === PROTECTED_WORKFLOWS.BOOKING_PROFILE_08655) {
        const reviewed = BOOKING_PROFILE_08655;
        fail(stableJson(redPaths) === stableJson(['routes/auth.js'])
            && reviewed.controllerPaths.every(file => changedPaths.includes(file))
            && stableJson(normalizePathList(changedPaths.filter(file => file.startsWith('db/migrations/'))))
                === stableJson(Object.keys(reviewed.migrationHashes)),
        'Booking profile release differs from the reviewed paths', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: ['routes/auth.js'] };
    }
    if (workflow === PROTECTED_WORKFLOWS.KLESHNYA_TABLES_DROP) {
        fail(redPaths.length === 0
            && stableJson(normalizePathList(changedPaths)) === stableJson(normalizePathList(KLESHNYA_TABLES_DROP.paths)),
        'Kleshnya tables drop requires its exact reviewed path inventory', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: [] };
    }
    if (workflow === PROTECTED_WORKFLOWS.AUDIT_RED_2B) {
        fail(stableJson(redPaths) === stableJson(AUDIT_RED_2B.redPaths)
            && stableJson(normalizePathList(changedPaths)) === stableJson(normalizePathList(AUDIT_RED_2B.paths)),
        'Audit 2b release requires its exact reviewed path inventory', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: [...AUDIT_RED_2B.redPaths] };
    }
    if (workflow === PROTECTED_WORKFLOWS.ACCESS_LEGACY_ROLES) {
        fail(stableJson(redPaths) === stableJson(ACCESS_LEGACY_ROLES.redPaths)
            && stableJson(normalizePathList(changedPaths)) === stableJson(normalizePathList(ACCESS_LEGACY_ROLES.paths)),
        'Access legacy roles release requires its exact reviewed path inventory', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: [...ACCESS_LEGACY_ROLES.redPaths] };
    }
    if (workflow === PROTECTED_WORKFLOWS.ACCESS_AUDIT_BUNDLE) {
        fail(stableJson(redPaths) === stableJson(ACCESS_AUDIT_BUNDLE.redPaths)
            && stableJson(normalizePathList(changedPaths)) === stableJson(normalizePathList(ACCESS_AUDIT_BUNDLE.paths)),
        'Access audit bundle release requires its exact reviewed path inventory', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: [...ACCESS_AUDIT_BUNDLE.redPaths] };
    }
    if ([PROTECTED_WORKFLOWS.PASSWORD_RULES_RELEASE, PROTECTED_WORKFLOWS.PASSWORD_RULES_CI_RECOVERY].includes(workflow)) {
        const reviewedPaths = workflow === PROTECTED_WORKFLOWS.PASSWORD_RULES_CI_RECOVERY
            ? [...PASSWORD_RULES_PATHS, ...PASSWORD_RULES_CI_RECOVERY.paths] : PASSWORD_RULES_PATHS;
        fail(stableJson(redPaths) === stableJson(['routes/auth.js'])
            && stableJson(normalizePathList(changedPaths)) === stableJson(normalizePathList(reviewedPaths)),
        'Password rules release requires its exact reviewed path inventory', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: ['routes/auth.js'] };
    }
    if (workflow === frontline.WORKFLOW) {
        const expected = normalizePathList([...frontline.SOURCE_PATHS, ...frontline.VERSION_PATHS]);
        fail(stableJson(normalizePathList(changedPaths)) === stableJson(expected)
            && stableJson(redPaths) === stableJson(['routes/auth.js']),
        'Frontline pilot requires its exact reviewed release paths', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: ['routes/auth.js'],
            pilotTarget: { projectId: frontline.PILOT.projectId, environmentId: frontline.PILOT.environmentId,
                serviceId: frontline.PILOT.serviceId, origin: frontline.PILOT.origin } };
    }
    const taskKpiRelease = taskKpiReleaseFor(workflow);
    if (taskKpiRelease) {
        fail(stableJson(redPaths) === stableJson(['routes/auth.js'])
            && taskKpiRelease.controllerPaths.every(file => changedPaths.includes(file))
            && stableJson(normalizePathList(changedPaths.filter(file => file.startsWith('db/migrations/'))))
                === stableJson(Object.keys(taskKpiRelease.migrationHashes)),
        'Task KPI release must match the protected route, controller and migration inventory',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: ['routes/auth.js'] };
    }
    if (workflow === PROTECTED_WORKFLOWS.FREELANCE_CANCEL_424) {
        fail(redPaths.length === 0, 'Freelance cancellation cannot change protected paths', 'PRODUCTION_BLOCK_RED_PATHS');
        return { enabled: true, kind: workflow, protectedChangedPaths: [] };
    }
    if (workflow === PROTECTED_WORKFLOWS.PAYROLL_425_426) {
        fail(redPaths.length === 0, 'Payroll schema release cannot change other protected paths', 'PRODUCTION_BLOCK_RED_PATHS');
        fail(stableJson(normalizePathList(changedPaths).filter(file => file.startsWith('db/migrations/')))
            === stableJson(PAYROLL_425_426_SQL.map(item => item.file)),
        'Payroll schema release requires exactly the two reviewed migration files',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: [] };
    }
    if (workflow === PROTECTED_WORKFLOWS.MY_DAY_PROFILE_RELEASE) {
        fail(stableJson(redPaths) === stableJson(['routes/auth.js'])
            && MY_DAY_PROFILE_RELEASE.controllerPaths.every(file => changedPaths.includes(file)),
        'My Day profile release requires its scoped controller and profile route',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: ['routes/auth.js'] };
    }
    const eventGenixRemediation = eventGenixRemediationFor(workflow);
    if (eventGenixRemediation) {
        const protectedPaths = eventGenixRemediation.redPaths || ['.github/workflows/ci.yml'];
        fail(stableJson(redPaths) === stableJson(protectedPaths)
            && eventGenixRemediation.controllerPaths.every(file => changedPaths.includes(file)),
        'EventGenix recovery requires its scoped controller and reviewed paths',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: protectedPaths };
    }
    if (workflow === PROTECTED_WORKFLOWS.PROFILE_EMPLOYEE_RELEASE) {
        fail(stableJson(redPaths) === stableJson(['routes/auth.js'])
            && stableJson(normalizePathList(changedPaths)) === stableJson(PROFILE_EMPLOYEE_RELEASE_PATHS),
        'Employee profile release paths differ from the reviewed inventory', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: ['routes/auth.js'] };
    }
    if (workflow === PROTECTED_WORKFLOWS.TASK_CENTER_CI_BASE) {
        fail(stableJson(redPaths) === stableJson(['.github/workflows/ci.yml'])
            && TASK_CENTER_CI_BASE.controllerPaths.every(file => changedPaths.includes(file))
            && Object.keys(TASK_CENTER_CI_BASE.inheritedBlobs).every(file => changedPaths.includes(file))
            && stableJson(normalizePathList(changedPaths).filter(file => file.startsWith('db/migrations/')))
                === stableJson(Object.keys(TASK_CENTER_CI_BASE.migrationHashes)),
        'Task Center requires its exact inherited CI, controller and migration inventory',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: redPaths };
    }
    if (workflow === PROTECTED_WORKFLOWS.STAFF_DELETION_CI) {
        fail(stableJson(redPaths) === stableJson(['.github/workflows/ci.yml'])
            && stableJson(normalizePathList(changedPaths)) === stableJson(STAFF_DELETION_PATHS),
        'Staff deletion release paths differ from the reviewed inventory', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: ['.github/workflows/ci.yml'] };
    }
    if (workflow === PROTECTED_WORKFLOWS.PERFORMANCE_CI_RELEASE) {
        const expected = Object.keys(PERFORMANCE_CI_WORKFLOW_HASHES);
        fail(stableJson(redPaths) === stableJson(expected), 'Performance CI permits only its two reviewed workflows',
            'PRODUCTION_BLOCK_RED_PATHS', { paths: redPaths });
        fail(stableJson(normalizePathList(changedPaths)) === stableJson(PERFORMANCE_CI_CHANGED_PATHS),
            'Performance CI release file inventory differs', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: expected };
    }
    if (workflow === PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA) {
        const changed = normalizePathList(changedPaths);
        fail(redPaths.includes('routes/finance.js') && redPaths.every(file => FINANCE_MANUAL_RED_PATHS.includes(file)),
            'Finance permits only its finance route and payroll selector guard', 'PRODUCTION_BLOCK_RED_PATHS', { paths: redPaths });
        fail(changed.every(file => FINANCE_MANUAL_CHANGED_PATHS.includes(file))
            && FINANCE_MANUAL_REQUIRED_PATHS.every(file => changed.includes(file)),
            'Finance requires the exact journal, QA isolation, migrations and actual PostgreSQL/browser regressions',
            'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: [...redPaths] };
    }
    if (workflow === PROTECTED_WORKFLOWS.HR_PAYROLL) {
        const changed = normalizePathList(changedPaths);
        fail(redPaths.includes('routes/payroll.js') && redPaths.every(file => HR_PAYROLL_RED_PATHS.includes(file)),
            'HR/payroll permits only its exact payroll route and optional HR CI gate', 'PRODUCTION_BLOCK_RED_PATHS', { paths: redPaths });
        fail(changed.every(file => HR_PAYROLL_CHANGED_PATHS.includes(file))
            && ['services/hrPayrollConditions.js', 'services/payrollConditionCalculation.js',
                'tests/integration/payroll-profiles-conditions.integration.test.js', HR_PAYROLL_MIGRATION].every(file => changed.includes(file)),
            'HR/payroll requires its exact implementation, isolated regressions and additive migration',
            'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: [...redPaths] };
    }
    const freelanceSchedule = freelanceScheduleReleaseFor(workflow);
    if (freelanceSchedule) {
        fail(stableJson(redPaths) === stableJson(['routes/payroll.js'])
            && freelanceSchedule.controllerPaths.every(file => changedPaths.includes(file)),
        'Freelance schedule requires its exact payroll route and controller scope',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: ['routes/payroll.js'] };
    }
    if (workflow === PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS) {
        fail(stableJson(normalizePathList(redPaths)) === stableJson(FREELANCE_RED_PATHS)
            && stableJson(normalizePathList(changedPaths)) === stableJson(normalizePathList([...FREELANCE_PATHS, ...FREELANCE_ATTENDANCE_RECOVERY_PATHS])),
        'Freelance release paths differ from the reviewed inventory', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: [...FREELANCE_RED_PATHS] };
    }
    if (workflow === PROTECTED_WORKFLOWS.CI_COST_GATE) {
        fail(stableJson(redPaths) === stableJson(CI_COST_GATE.redPaths),
            'CI cost gate permits only its approved Red path', 'PRODUCTION_BLOCK_RED_PATHS', { paths: redPaths });
        fail(stableJson(normalizePathList(changedPaths)) === stableJson(normalizePathList(CI_COST_GATE.paths)),
            'CI cost gate release paths differ from the reviewed inventory',
            'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: [...CI_COST_GATE.redPaths] };
    }
    if (workflow === PROTECTED_WORKFLOWS.LEAD_UI_CI_GATE) {
        const changed = normalizePathList(changedPaths);
        fail(JSON.stringify(redPaths) === JSON.stringify(LEAD_UI_CI_RED_PATHS),
            'Lead UI CI workflow permits only its approved Red path',
            'PRODUCTION_BLOCK_RED_PATHS', { paths: redPaths });
        fail(changed.every(file => LEAD_UI_CI_CHANGED_PATHS.includes(file))
            && !changed.some(file => file.startsWith('db/migrations/'))
            && changed.includes('js/leads-page.js')
            && changed.includes('leads.html')
            && changed.includes('tests/browser/omni-lead-links-actual-app-browser-smoke.js')
            && changed.includes('tests/browser/omni-workspace-navigation-fixtures.js'),
        'Lead UI CI workflow is limited to the unified lead card and Omni regression release',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: [...LEAD_UI_CI_RED_PATHS] };
    }
    if (workflow === PROTECTED_WORKFLOWS.CERTIFICATE_CI_GATE) {
        const changed = normalizePathList(changedPaths);
        fail(JSON.stringify(redPaths) === JSON.stringify(CERTIFICATE_CI_RED_PATHS),
            'Certificate CI workflow permits only its approved Red path',
            'PRODUCTION_BLOCK_RED_PATHS', { paths: redPaths });
        fail(changed.every(file => CERTIFICATE_CI_CHANGED_PATHS.includes(file))
            && !changed.some(file => file.startsWith('db/migrations/'))
            && changed.includes('services/scheduler.js')
            && changed.includes('tests/browser/certificate-booking-precheck-app-smoke.js'),
        'Certificate CI workflow is limited to the expiry and booking precheck release',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: [...CERTIFICATE_CI_RED_PATHS] };
    }
    if (workflow === PROTECTED_WORKFLOWS.CERTIFICATE_QA_ISOLATION) {
        const changed = normalizePathList(changedPaths);
        fail(JSON.stringify(redPaths) === JSON.stringify(CERTIFICATE_QA_RED_PATHS),
            'Certificate QA workflow permits only its two approved Red paths',
            'PRODUCTION_BLOCK_RED_PATHS', { paths: redPaths });
        fail(changed.includes('services/certificateQa.js')
            && changed.includes('scripts/trusted-qa-certificate-run.js')
            && JSON.stringify(changed.filter(file => /^db\/migrations\//.test(file)))
                === JSON.stringify([CERTIFICATE_QA_MIGRATION]),
        'Certificate QA workflow requires its exact implementation and additive migration',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        return { enabled: true, kind: workflow, protectedChangedPaths: [...CERTIFICATE_QA_RED_PATHS] };
    }
    const protectedChangedPaths = normalizePathList(changedPaths).filter(isSysMbProtectedPath);
    const unauthorizedRedPaths = redPaths.filter(file => !isSysMbProtectedPath(file));
    fail(unauthorizedRedPaths.length === 0,
        'Protected SYS-MB workflow cannot authorize these Red paths',
        'PRODUCTION_BLOCK_RED_PATHS', { paths: unauthorizedRedPaths });
    fail(protectedChangedPaths.length > 0,
        'Protected SYS-MB workflow requires a concrete protected path in the candidate',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_EMPTY');
    return {
        enabled: true,
        kind: PROTECTED_WORKFLOWS.SYS_MB_AUTH_CUTOVER,
        protectedChangedPaths
    };
}

function validateQaScope(scope) {
    const value = scope || { enabled: false };
    fail(value && typeof value === 'object' && !Array.isArray(value),
        'QA scope must be an object', 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
    if (value.enabled !== true) {
        fail(value.enabled === false && Object.keys(value).length === 1,
            'Disabled QA scope may not contain executable options', 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
        return value;
    }
    const allowedKeys = new Set(['enabled', 'kind', 'date', 'ttlMinutes', 'animators', 'fixtureLimit',
        'runId', 'testAccountId', 'businessContext', 'planFile', 'planHash']);
    fail(Object.keys(value).every(key => allowedKeys.has(key)),
        'QA scope contains unsupported options', 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
    fail(['timeline', 'canary', 'certificate', 'finance'].includes(value.kind),
        'QA kind must be timeline, canary, certificate, or finance', 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
    if (value.kind === 'finance') {
        fail(Object.keys(value).every(key => ['enabled', 'kind', 'runId', 'testAccountId',
            'businessContext', 'ttlMinutes', 'planFile', 'planHash'].includes(key))
            && /^[a-zA-Z0-9_-]{8,64}$/.test(String(value.runId || ''))
            && Number.isSafeInteger(value.testAccountId) && value.testAccountId > 0
            && value.businessContext === 'event_genix'
            && Number.isInteger(value.ttlMinutes) && value.ttlMinutes >= 1 && value.ttlMinutes <= 30
            && /^[a-f0-9]{64}$/.test(String(value.planHash || ''))
            && typeof value.planFile === 'string' && value.planFile.length <= 2000
            && value.planFile === value.planFile.trim() && !/[\u0000-\u001f]/.test(value.planFile)
            && /\.json$/i.test(value.planFile)
            && (/^[a-zA-Z]:[\\/]/.test(value.planFile) || /^\/(?!\/)/.test(value.planFile)),
        'Finance QA requires one exact Park account, bounded run, 1-30 minute TTL and a local absolute hash-bound JSON plan',
        'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
        return value;
    }
    if (value.kind === 'certificate') {
        fail(Object.keys(value).every(key => ['enabled', 'kind', 'runId', 'testAccountId',
            'businessContext', 'ttlMinutes', 'fixtureLimit'].includes(key))
            && /^[a-zA-Z0-9_-]{8,80}$/.test(String(value.runId || ''))
            && Number.isSafeInteger(value.testAccountId) && value.testAccountId > 0
            && value.businessContext === 'event_genix'
            && Number.isInteger(value.ttlMinutes) && value.ttlMinutes >= 1 && value.ttlMinutes <= 30
            && value.fixtureLimit === 1,
        'Certificate QA requires one exact Park account, run, certificate, and 1-30 minute TTL',
        'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
        return value;
    }
    fail(!Object.keys(value).some(key => ['runId', 'testAccountId', 'businessContext', 'planFile', 'planHash'].includes(key)),
        'Timeline QA does not accept certificate options', 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
    fail(/^\d{4}-\d{2}-\d{2}$/.test(String(value.date || '')),
        'QA scope requires an exact YYYY-MM-DD date', 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
    fail(Number.isInteger(value.ttlMinutes) && value.ttlMinutes >= 5 && value.ttlMinutes <= 240,
        'QA TTL must be 5-240 minutes', 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
    fail(/^[1-5](?:,[1-5]){0,4}$/.test(String(value.animators || ''))
        && new Set(String(value.animators).split(',')).size === String(value.animators).split(',').length,
    'QA animators must be a unique comma-separated subset of 1-5', 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
    if (value.kind === 'canary') fail(value.fixtureLimit === 1,
        'Canary QA scope must be limited to exactly one fixture', 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
    if (value.kind === 'timeline') fail(value.fixtureLimit === undefined,
        'Timeline QA scope does not accept a fixture limit', 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
    return value;
}

function validateReleaseNotes(notes = []) {
    fail(Array.isArray(notes) && notes.length <= 6,
        'Release notes must contain at most six items', 'PRODUCTION_BLOCK_RELEASE_NOTES_INVALID');
    for (const item of notes) {
        fail(item && typeof item === 'object' && !Array.isArray(item)
            && Object.keys(item).sort().join(',') === 'text,title'
            && typeof item.title === 'string' && item.title === item.title.trim()
            && item.title.length >= 1 && item.title.length <= 80
            && typeof item.text === 'string' && item.text === item.text.trim()
            && item.text.length >= 1 && item.text.length <= 260
            && !/[<>\r\n]/.test(item.title + item.text),
        'Release notes contain an unsupported item', 'PRODUCTION_BLOCK_RELEASE_NOTES_INVALID');
    }
    return notes;
}

function buildBlockId(now, head) {
    const timestamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    return `EG-${timestamp}-${head.slice(0, 8)}`;
}

function assertProfileEmployeeAuthBlob(blob) {
    fail(blob === PROFILE_EMPLOYEE_AUTH_BLOB, 'Employee profile auth differs from the reviewed Git blob',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
}

function assertProfileEmployeeReleaseScope(base, baseVersion, version, qa, migrations, attempts) {
    fail(base === PROFILE_EMPLOYEE_BASE_SHA && baseVersion === '0.85.80' && version === '0.85.83'
        && qa.enabled === false && migrations.length === 0 && attempts === 1,
    'Employee profile release base, version, QA, migrations or attempt count differ',
    'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
}

function assertMyDayProfilePayload(payloadSha) {
    fail(payloadSha === MY_DAY_PROFILE_RELEASE.payloadSha,
        'My Day release differs from its reviewed payload', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
}

function assertMyDayProfileReleaseScope(base, baseVersion, version, qa, migrations, attempts) {
    const reviewed = MY_DAY_PROFILE_RELEASE;
    fail(base === reviewed.baseSha && baseVersion === reviewed.baseVersion && version === reviewed.version
        && qa.enabled === false && migrations.length === 0 && attempts === 1,
    'My Day release requires its exact base and version, one attempt, and read-only QA',
    'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
}

function eventGenixRemediationFor(workflow) {
    if (workflow === PROTECTED_WORKFLOWS.EVENTGENIX_REMEDIATION) return EVENTGENIX_REMEDIATION;
    if (workflow === PROTECTED_WORKFLOWS.EVENTGENIX_REMEDIATION_RETRY) return EVENTGENIX_REMEDIATION_RETRY;
    if (workflow === PROTECTED_WORKFLOWS.EVENTGENIX_REMEDIATION_HR_RETRY) return EVENTGENIX_REMEDIATION_HR_RETRY;
    if (workflow === PROTECTED_WORKFLOWS.PARK_TIMER_08443_RECOVERY) return PARK_TIMER_08443_RECOVERY;
    if (workflow === PROTECTED_WORKFLOWS.TASK_MODE_08500_RECOVERY) return TASK_MODE_08500_RECOVERY;
    if (workflow === PROTECTED_WORKFLOWS.TASK_MODE_08500_EDUCATION_CI) return TASK_MODE_08500_EDUCATION_CI;
    return null;
}

function assertEventGenixRemediationPayload(payloadSha, reviewed) {
    fail(payloadSha === reviewed.payloadSha,
        'EventGenix recovery differs from its reviewed payload', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
}

function assertEventGenixRemediationScope(reviewed, base, baseVersion, version, qa, migrations, attempts) {
    fail(base === reviewed.baseSha && baseVersion === reviewed.baseVersion && version === reviewed.version
        && qa.enabled === false && migrations.length === 0 && attempts === 1,
    'EventGenix recovery requires its exact base and version, one attempt, and read-only QA',
    'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
}

function assertEventGenixRemediationFailedCi(run, reviewed) {
    if (!reviewed.failedCiRunId) return;
    const failedJobs = run?.jobs?.filter(job => job.conclusion === 'failure').map(job => job.name).sort();
    fail(String(run?.databaseId) === reviewed.failedCiRunId
        && run.headSha === reviewed.failedPredecessorSha && run.headBranch === TARGET.branch
        && run.workflowName === 'CI' && run.event === 'push' && run.status === 'completed'
        && run.conclusion === 'failure' && stableJson(failedJobs || []) === stableJson(reviewed.failedJobs),
    'EventGenix retry requires the reviewed failed production CI and its exact failed jobs',
    'PRODUCTION_BLOCK_CI_IDENTITY_INVALID');
}

function freelanceScheduleReleaseFor(workflow) {
    if (workflow === PROTECTED_WORKFLOWS.FREELANCE_SCHEDULE_RELEASE) return FREELANCE_SCHEDULE_RELEASE;
    if (workflow === PROTECTED_WORKFLOWS.FREELANCE_SCHEDULE_CI_RECOVERY) return FREELANCE_SCHEDULE_CI_RECOVERY;
    return null;
}

function assertFreelanceScheduleFailedCi(run, reviewed) {
    if (!reviewed.failedCiRunId) return;
    fail(String(run?.databaseId) === reviewed.failedCiRunId
        && run.headSha === reviewed.failedPredecessorSha && run.headBranch === TARGET.branch
        && run.workflowName === 'CI' && run.event === 'push'
        && run.status === 'completed' && run.conclusion === 'failure'
        && run.jobs?.some(job => job.name === 'HR Team browser smoke' && job.conclusion === 'failure'),
    'Freelance recovery requires the exact failed production CI and HR Team job',
    'PRODUCTION_BLOCK_CI_IDENTITY_INVALID');
}

function assertFreelanceSchedulePayload(payloadSha, reviewed) {
    fail(payloadSha === reviewed.payloadSha,
        'Freelance schedule release differs from the reviewed payload', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
}

function assertFreelanceScheduleScope(reviewed, base, baseVersion, version, qa, migrations, attempts) {
    fail(base === reviewed.baseSha && baseVersion === reviewed.baseVersion && version === reviewed.version
        && qa.enabled === false && migrations.length === 0 && attempts === 1,
    'Freelance schedule release requires its exact base and version, one attempt, no migrations and read-only QA',
    'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
}

function validateMinorReleaseBump(bump) {
    fail(bump && typeof bump === 'object' && !Array.isArray(bump)
        && Object.keys(bump).sort().join(',') === 'from,to,type'
        && bump.type === 'minor' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(bump.from || ''),
    'Minor release needs one signed semantic-version transition', 'PRODUCTION_BLOCK_VERSION_BUMP_INVALID');
    const [major, minor] = bump.from.split('.').map(Number);
    fail(Number.isSafeInteger(major) && Number.isSafeInteger(minor + 1)
        && bump.to === major + '.' + (minor + 1) + '.0',
    'Minor release target differs from the signed transition', 'PRODUCTION_BLOCK_VERSION_BUMP_INVALID');
    return bump;
}

function assertTaskKpiReleaseScope(reviewed, { baseSha, baseVersion, version, payloadSha, authBlob, qaScope, migrations, attempts }) {
    fail(baseSha === reviewed.baseSha && baseVersion === reviewed.baseVersion
        && version === reviewed.version && payloadSha === reviewed.payloadSha
        && (!reviewed.authBlob || authBlob === reviewed.authBlob)
        && qaScope.enabled === false && attempts === 1
        && migrations.every(item => item.kind === 'schema' && !item.red)
        && migrations.length === Object.keys(reviewed.migrationHashes).length
        && stableJson(Object.fromEntries(migrations.map(item => [item.file, item.sqlHash])))
            === stableJson(reviewed.migrationHashes),
    'Task KPI release base, payload, migration contents, QA or attempt scope differs',
    'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
}

function validateBaseGitSha(manifest) {
    if (manifest.baseGitSha === undefined) return;
    const taskKpiBase = manifest.baseLiveSha === TASK_KPI_CI_BASE.liveSha && manifest.baseGitSha === TASK_KPI_CI_BASE.gitSha;
    const scheduleBase = manifest.baseLiveSha === SCHEDULE_CI_RECOVERY.liveSha && manifest.baseGitSha === SCHEDULE_CI_RECOVERY.gitSha
        && manifest.releaseLabel === SCHEDULE_CI_RECOVERY.label && manifest.maxReleaseAttempts === 1
        && !manifest.retryFrom && !manifest.renewalFrom && !manifest.versionBump
        && stableJson(manifest.changedPaths) === stableJson(SCHEDULE_CI_RECOVERY.paths);
    fail((taskKpiBase || scheduleBase)
        && manifest.allowedProtectedWorkflow?.enabled === false && manifest.allowedQaScope?.enabled === false
        && Array.isArray(manifest.allowedMigrationFiles) && manifest.allowedMigrationFiles.length === 0,
    'The separate Git base must match a reviewed CI handoff and its release scope',
    'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
}

function assertPasswordRulesFailedCi(run = {}) {
    const failed = (run.jobs || []).filter(job => job.conclusion !== 'success');
    fail(String(run.databaseId) === String(PASSWORD_RULES_CI_RECOVERY.failedRun)
        && run.headSha === PASSWORD_RULES_CI_RECOVERY.failedSha && run.headBranch === TARGET.branch
        && run.workflowName === 'CI' && run.event === 'push' && run.status === 'completed' && run.conclusion === 'failure'
        && failed.length === 1 && failed[0].name === 'HR Team browser smoke' && failed[0].conclusion === 'failure'
        && failed[0].steps.some(step => step.name === 'Run HR Team browser smoke' && step.conclusion === 'failure'),
    'Password recovery requires the exact failed HR Team smoke check', 'PRODUCTION_BLOCK_CI_INCOMPLETE');
}

function assertBookingProfileScope(manifest) {
    const reviewed = BOOKING_PROFILE_08655;
    const release = manifest.preparedRelease;
    const files = Object.keys(reviewed.migrationHashes);
    fail(manifest.baseLiveSha === reviewed.baseSha && !manifest.baseGitSha
        && release?.baseVersion === '0.86.54' && release.version === '0.86.55'
        && release.sha === manifest.initialHeadSha && release.authBlob === reviewed.authBlob
        && release.payloadTree === reviewed.payloadTree
        && manifest.maxReleaseAttempts === 1 && manifest.allowedQaScope.enabled === false
        && !manifest.retryFrom && !manifest.renewalFrom && !manifest.versionBump
        && stableJson(manifest.allowedMigrationFiles) === stableJson(files)
        && manifest.migrationClassifications.length === files.length
        && manifest.migrationClassifications.every((item, i) =>
            item.file === files[i] && item.sqlHash === reviewed.migrationHashes[item.file]
            && item.kind === (item.number === 516 ? 'seed' : 'schema')
            && item.red === false && item.destructive === false),
    'Booking profile release requires the exact base, payload, auth, SQL, one attempt and read-only QA',
    'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
}

function buildManifest(facts, options = {}) {
    const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
    const validityMinutes = Number(options.validityMinutes || 360);
    fail(Number.isInteger(validityMinutes) && validityMinutes >= 5 && validityMinutes <= 360,
        'Production block validity must be 5-360 minutes', 'PRODUCTION_BLOCK_VALIDITY_INVALID');
    const head = String(facts.head || '').toLowerCase();
    const baseLiveSha = String(facts.live?.commitSha || facts.baseLiveSha || '').toLowerCase();
    fail(SHA_PATTERN.test(head) && SHA_PATTERN.test(baseLiveSha),
        'Prepare requires exact candidate and live SHAs', 'PRODUCTION_BLOCK_SHA_INVALID');
    const migrations = (facts.migrations || []).map(item => classifyMigration(item.file, item.sql));
    const changed = normalizePathList(facts.changedPaths || []);
    const redPaths = redChangedPaths(changed);
    const protectedWorkflow = validateProtectedWorkflow(options.protectedWorkflow || 'none', changed, redPaths);
    const qaScope = validateQaScope(options.qaScope || { enabled: false });
    const releaseBump = options.releaseBump || 'patch';
    fail(['patch', 'minor'].includes(releaseBump), 'Unsupported release bump', 'PRODUCTION_BLOCK_VERSION_BUMP_INVALID');
    let versionBump;
    if (releaseBump === 'minor') {
        fail(!protectedWorkflow.enabled && facts.releaseVersion === facts.live?.version,
            'Minor bump requires an ordinary release with unchanged base version', 'PRODUCTION_BLOCK_VERSION_BUMP_INVALID');
        const parts = String(facts.releaseVersion || '').split('.');
        versionBump = validateMinorReleaseBump({ type: 'minor', from: facts.releaseVersion,
            to: parts[0] + '.' + (Number(parts[1]) + 1) + '.0' });
    }
    const maxReleaseAttempts = Number(options.maxReleaseAttempts || DEFAULT_MAX_ATTEMPTS);
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.BOOKING_PROFILE_08655) {
        fail(facts.remoteSha === baseLiveSha && facts.live?.sourceBranch === TARGET.branch
            && facts.live?.deploymentMetadata?.complete === true && facts.live.testMode === false,
        'Booking profile release requires verified production identity', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
        migrations.forEach((item, index) => { item.sqlHash = migrationSqlHash(facts.migrations[index].sql); });
    }
    if (protectedWorkflow.kind === frontline.WORKFLOW) {
        fail(baseLiveSha === frontline.APPROVED_BASE && facts.remoteSha === baseLiveSha
            && facts.live?.sourceBranch === TARGET.branch && facts.live?.deploymentMetadata?.complete === true
            && facts.live.testMode === false && facts.live.version === frontline.BASE_VERSION
            && facts.releaseVersion === frontline.RELEASE_VERSION && options.releaseLabel === frontline.RELEASE_LABEL
            && facts.frontlineAuthBlob === frontline.AUTH_BLOB && frontline.HASH.test(facts.frontlineSourceArchiveSha256 || '')
            && qaScope.enabled === false && migrations.length === 0 && maxReleaseAttempts === 1,
        'Frontline pilot release differs from the approved base, artifact, or scope', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.TASK_CENTER_CI_BASE) {
        migrations.forEach((item, index) => { item.sqlHash = migrationSqlHash(facts.migrations[index].sql); });
        validateTaskCenterCiScope({ baseSha: baseLiveSha, baseVersion: facts.live?.version,
            version: facts.releaseVersion, remoteSha: facts.remoteSha, qaScope, migrations,
            attempts: maxReleaseAttempts, label: options.releaseLabel });
        assertTaskCenterCiPayload(facts.taskCenterCiPayload);
        fail(facts.live?.sourceBranch === TARGET.branch && facts.live?.deploymentMetadata?.complete === true,
            'Task Center requires verified live production identity', 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT');
    }
    const taskKpiRelease = taskKpiReleaseFor(protectedWorkflow.kind);
    if (taskKpiRelease) {
        migrations.forEach((item, index) => { item.sqlHash = migrationSqlHash(facts.migrations[index].sql); });
        assertTaskKpiReleaseScope(taskKpiRelease, { baseSha: baseLiveSha, baseVersion: facts.live?.version,
            version: facts.releaseVersion, payloadSha: facts.taskKpi08421PayloadSha, authBlob: facts.taskKpiProfileAuthBlob,
            qaScope, migrations, attempts: maxReleaseAttempts });
        fail(facts.remoteSha === (taskKpiRelease.failedPredecessorSha || baseLiveSha) && facts.live?.sourceBranch === TARGET.branch
            && facts.live?.deploymentMetadata?.complete === true,
        'Task KPI release requires verified live and remote production at its exact base',
        'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
        assertEventGenixRemediationFailedCi(facts.taskKpi08421FailedCi, taskKpiRelease);
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.PROFILE_EMPLOYEE_RELEASE) {
        assertProfileEmployeeReleaseScope(baseLiveSha, facts.live?.version, facts.releaseVersion,
            qaScope, migrations, maxReleaseAttempts);
        assertProfileEmployeeAuthBlob(facts.profileEmployeeAuthBlob);
        fail([PROFILE_EMPLOYEE_FAILED_PREDECESSOR_SHA, facts.head].includes(facts.remoteSha) && facts.live?.deploymentMetadata?.complete === true,
            'Employee profile preparation requires verified live production and the failed predecessor on the remote',
            'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    }
    const freelanceSchedule = freelanceScheduleReleaseFor(protectedWorkflow.kind);
    if (freelanceSchedule) {
        assertFreelanceScheduleScope(freelanceSchedule, baseLiveSha, facts.live?.version, facts.releaseVersion,
            qaScope, migrations, maxReleaseAttempts);
        assertFreelanceSchedulePayload(facts.freelanceSchedulePayloadSha, freelanceSchedule);
        fail(facts.remoteSha === (freelanceSchedule.failedPredecessorSha || baseLiveSha)
            && facts.live?.deploymentMetadata?.complete === true,
        'Freelance schedule preparation requires its exact live and remote production SHAs',
        'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
        assertFreelanceScheduleFailedCi(facts.freelanceScheduleFailedCi, freelanceSchedule);
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.MY_DAY_PROFILE_RELEASE) {
        assertMyDayProfileReleaseScope(baseLiveSha, facts.live?.version, facts.releaseVersion,
            qaScope, migrations, maxReleaseAttempts);
        assertMyDayProfilePayload(facts.myDayProfilePayloadSha);
        fail(facts.remoteSha === baseLiveSha && facts.live?.deploymentMetadata?.complete === true,
            'My Day release requires matching and verified live and remote production',
            'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    }
    const eventGenixRemediation = eventGenixRemediationFor(protectedWorkflow.kind);
    if (eventGenixRemediation) {
        assertEventGenixRemediationScope(eventGenixRemediation, baseLiveSha, facts.live?.version, facts.releaseVersion,
            qaScope, migrations, maxReleaseAttempts);
        assertEventGenixRemediationPayload(facts.eventGenixRemediationPayloadSha, eventGenixRemediation);
        fail(facts.remoteSha === (eventGenixRemediation.failedPredecessorSha || baseLiveSha)
            && facts.live?.deploymentMetadata?.complete === true,
            'EventGenix recovery requires its exact live and remote production SHAs',
            'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
        assertEventGenixRemediationFailedCi(facts.eventGenixRemediationFailedCi, eventGenixRemediation);
    }
    fail(qaScope.kind !== 'finance' || protectedWorkflow.kind === PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA,
        'Finance QA scope requires the dedicated finance workflow', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.STAFF_DELETION_CI) {
        fail(baseLiveSha === STAFF_DELETION_BASE && facts.live?.version === '0.83.40'
            && facts.releaseVersion === '0.83.41' && qaScope.enabled === false
            && migrations.length === 0 && facts.workflowHashes?.['.github/workflows/ci.yml'] === STAFF_DELETION_CI_HASH
            && facts.staffDeletionGate?.parent === STAFF_DELETION_REVIEWED_PARENT
            && stableJson(normalizePathList(facts.staffDeletionGate?.changedPaths)) === stableJson(STAFF_DELETION_GATE_PATHS),
        'Staff deletion release base, version, CI hash, QA or migrations differ', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.CERTIFICATE_CI_GATE) {
        fail(qaScope.enabled === false && migrations.length === 0,
            'Certificate CI release cannot include migrations or QA records',
            'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.CI_COST_GATE) {
        fail(baseLiveSha === CI_COST_GATE.baseSha && facts.live?.version === CI_COST_GATE.baseVersion
            && qaScope.enabled === false && migrations.length === 0,
            'CI cost gate release requires its exact production base, no migrations and no QA records',
            'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.LEAD_UI_CI_GATE) {
        fail(qaScope.enabled === false && migrations.length === 0,
            'Lead UI CI release cannot include migrations or production QA records',
            'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.PERFORMANCE_CI_RELEASE) {
        validatePerformanceCiScope(baseLiveSha, facts.live?.version, facts.releaseVersion,
            qaScope, migrations, maxReleaseAttempts);
        assertPerformanceCiWorkflowHashes(facts.workflowHashes);
        assertPerformanceCiRecovery(facts.performanceCiRecovery);
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.HR_PAYROLL) {
        validateHrPayrollScope(qaScope, migrations);
        fail(isNewerVersion(facts.releaseVersion, facts.live?.version),
            'HR/payroll needs a prepared release commit newer than live', 'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS) {
        migrations.forEach((item, index) => { item.sqlHash = migrationSqlHash(facts.migrations[index].sql); });
        validateFreelanceScope(baseLiveSha, facts.live?.version, facts.releaseVersion, qaScope, migrations, maxReleaseAttempts);
        assertFreelanceRecovery(facts.freelanceRecovery);
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.FREELANCE_CANCEL_424) {
        migrations.forEach((item, index) => { item.sqlHash = migrationSqlHash(facts.migrations[index].sql); });
        validateFreelanceCancel424(baseLiveSha, facts.live?.version, facts.releaseVersion, qaScope, migrations, maxReleaseAttempts);
        fail(facts.remoteSha === '60c9f296d93a9a8ce4b8a2f374d41085c4dd32e9' && facts.live?.deploymentMetadata?.complete === true
            && facts.freelanceCancelFailedCi?.headSha === facts.remoteSha
            && facts.freelanceCancelFailedCi?.headBranch === TARGET.branch
            && facts.freelanceCancelFailedCi?.workflowName === 'CI'
            && facts.freelanceCancelFailedCi?.status === 'completed'
            && facts.freelanceCancelFailedCi?.conclusion === 'failure',
            'Freelance cancellation requires the exact failed predecessor and live base', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA) {
        migrations.forEach((item, index) => {
            item.sqlHash = migrationSqlHash(facts.migrations[index].sql);
            item.protectedException = FINANCE_SQL_EXCEPTION;
        });
        validateFinanceScope(qaScope, migrations);
        fail(isNewerVersion(facts.releaseVersion, facts.live?.version),
            'Finance needs a prepared release commit newer than live', 'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.PAYROLL_425_426) {
        migrations.forEach((item, index) => { item.sqlHash = migrationSqlHash(facts.migrations[index].sql); });
        validatePayroll425426(facts.live?.version, facts.releaseVersion, qaScope, migrations, maxReleaseAttempts);
        fail(facts.remoteSha === baseLiveSha && facts.live?.sourceBranch === TARGET.branch
            && facts.live?.deploymentMetadata?.complete === true,
        'Payroll schema release requires the production ref and live artifact to match',
        'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.PASSWORD_RULES_RELEASE) {
        fail(baseLiveSha === PASSWORD_RULES_BASE && facts.remoteSha === baseLiveSha
            && facts.live?.version === '0.85.35' && facts.releaseVersion === '0.85.35'
            && facts.live?.sourceBranch === TARGET.branch && facts.live?.deploymentMetadata?.complete === true
            && !qaScope.enabled && migrations.length === 0 && maxReleaseAttempts === 1,
        'Password rules release requires its exact production base, no migrations and one attempt', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.AUDIT_RED_2B) {
        fail(baseLiveSha === AUDIT_RED_2B.baseSha && facts.remoteSha === baseLiveSha
            && facts.live?.version === AUDIT_RED_2B.baseVersion && facts.releaseVersion === AUDIT_RED_2B.baseVersion
            && facts.live?.sourceBranch === TARGET.branch && facts.live?.deploymentMetadata?.complete === true
            && !qaScope.enabled && migrations.length === 0 && maxReleaseAttempts === 1,
        'Audit 2b release requires its exact production base, no migrations and one attempt', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.ACCESS_LEGACY_ROLES) {
        fail(baseLiveSha === ACCESS_LEGACY_ROLES.baseSha && facts.remoteSha === baseLiveSha
            && facts.live?.version === ACCESS_LEGACY_ROLES.baseVersion && facts.releaseVersion === ACCESS_LEGACY_ROLES.baseVersion
            && facts.live?.sourceBranch === TARGET.branch && facts.live?.deploymentMetadata?.complete === true
            && !qaScope.enabled && migrations.length === 0 && maxReleaseAttempts === ACCESS_LEGACY_ROLES.maxReleaseAttempts,
        'Access legacy roles release requires its exact production base, no QA, no migrations and three attempts', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.ACCESS_AUDIT_BUNDLE) {
        migrations.forEach((item, index) => { item.sqlHash = migrationSqlHash(facts.migrations[index].sql); });
        fail(baseLiveSha === ACCESS_AUDIT_BUNDLE.baseSha && facts.remoteSha === baseLiveSha
            && facts.live?.version === ACCESS_AUDIT_BUNDLE.baseVersion && facts.releaseVersion === ACCESS_AUDIT_BUNDLE.baseVersion
            && facts.live?.sourceBranch === TARGET.branch && facts.live?.deploymentMetadata?.complete === true
            && !qaScope.enabled && maxReleaseAttempts === ACCESS_AUDIT_BUNDLE.maxReleaseAttempts,
        'Access audit bundle release requires its exact production base, no QA and three attempts', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        validateAccessAuditBundleMigrations(migrations);
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.PASSWORD_RULES_CI_RECOVERY) {
        fail(baseLiveSha === PASSWORD_RULES_BASE && facts.remoteSha === PASSWORD_RULES_CI_RECOVERY.failedSha
            && facts.live?.version === '0.85.35' && facts.releaseVersion === '0.85.36'
            && facts.live?.sourceBranch === TARGET.branch && facts.live?.deploymentMetadata?.complete === true
            && !qaScope.enabled && migrations.length === 0 && maxReleaseAttempts === 1,
        'Password CI recovery requires its exact live and failed production bases', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        assertPasswordRulesFailedCi(facts.passwordRulesFailedCi);
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.KLESHNYA_TABLES_DROP) {
        migrations.forEach((item, index) => { item.sqlHash = migrationSqlHash(facts.migrations[index].sql); });
        validateKleshnyaTablesDropScope(baseLiveSha, facts.live?.version, facts.releaseVersion, qaScope, migrations, maxReleaseAttempts);
        fail(facts.remoteSha === baseLiveSha && facts.live?.sourceBranch === TARGET.branch
            && facts.live?.deploymentMetadata?.complete === true,
        'Kleshnya tables drop requires the production ref and live artifact to match', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    }
    const redMigrations = migrations.filter(item => item.red
        && !(protectedWorkflow.kind === PROTECTED_WORKFLOWS.KLESHNYA_TABLES_DROP && item.file === KLESHNYA_TABLES_DROP.migrationFile)
        && !(protectedWorkflow.kind === PROTECTED_WORKFLOWS.PAYROLL_425_426 && item.file === PAYROLL_425_426_SQL[0].file)
        && !(protectedWorkflow.kind === PROTECTED_WORKFLOWS.ACCESS_AUDIT_BUNDLE
            && ACCESS_AUDIT_BUNDLE.migrations.some(reviewed => reviewed.file === item.file && reviewed.sqlHash === item.sqlHash))
        && ![PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA, PROTECTED_WORKFLOWS.FREELANCE_CANCEL_424].includes(protectedWorkflow.kind));
    fail(facts.descendsFromLive === true, 'Candidate HEAD is not a descendant of live SHA', 'PRODUCTION_BLOCK_NOT_DESCENDANT');
    fail(redMigrations.length === 0, 'Candidate includes a Red migration', 'PRODUCTION_BLOCK_RED_MIGRATION', {
        migrations: redMigrations.map(item => ({ file: item.file, reason: item.redReason }))
    });
    const manifest = {
        schemaVersion: SCHEMA_VERSION,
        blockId: buildBlockId(now, head),
        createdAt: now.toISOString(),
        validUntil: new Date(now.valueOf() + (validityMinutes * 60_000)).toISOString(),
        baseLiveSha,
        ...(facts.baseGitSha !== undefined ? { baseGitSha: facts.baseGitSha } : {}),
        initialHeadSha: head,
        allowedBranch: TARGET.branch,
        railwayProjectId: TARGET.railwayProjectId,
        railwayEnvironment: TARGET.railwayEnvironment,
        railwayServiceId: TARGET.railwayServiceId,
        liveUrl: TARGET.liveUrl,
        allowedMigrationFiles: migrations.map(item => item.file).sort(),
        migrationClassifications: migrations.sort((left, right) => left.file.localeCompare(right.file)),
        allowedQaScope: qaScope,
        allowedProtectedWorkflow: protectedWorkflow,
        releaseLabel: String(options.releaseLabel || 'Autonomy Hardening').trim().slice(0, 120),
        releaseNotes: validateReleaseNotes(options.releaseNotes || []),
        ...(versionBump ? { versionBump } : {}),
        maxReleaseAttempts,
        realDataMutationAllowed: false,
        settingsMutationAllowed: false,
        secretsMutationAllowed: false,
        protectedContractMutationAllowed: false,
        rollbackReference: options.rollbackReference || {
            previousProductionSha: baseLiveSha,
            ...(protectedWorkflow.kind === PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS
                ? { compatibleBinaryRequired: true, preserveFreelanceHistory: true } : {}),
            ...(protectedWorkflow.kind === PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA
                ? { compatibleBinaryRequired: true, pre381RollbackProhibited: true, preserveJournalEvidence: true } : {}),
            ...(protectedWorkflow.kind === PROTECTED_WORKFLOWS.PAYROLL_425_426
                ? { compatibleBinaryRequired: true, preservePayrollSchema: true } : {}),
            migrations: Object.fromEntries(migrations.map(item => [item.file, item.rollback || 'No automatic rollback documented']))
        },
        changedPaths: changed,
        ...(isPreparedProtectedWorkflow(protectedWorkflow.kind) ? {
            preparedRelease: {
                sha: head, version: facts.releaseVersion, baseVersion: facts.live.version,
                ...(protectedWorkflow.kind === PROTECTED_WORKFLOWS.BOOKING_PROFILE_08655
                    ? { payloadTree: facts.bookingProfileTree, authBlob: facts.bookingProfileAuthBlob } : {}),
                ...(protectedWorkflow.kind === frontline.WORKFLOW ? {
                    sourceArchiveSha256: facts.frontlineSourceArchiveSha256, authBlob: facts.frontlineAuthBlob
                } : {}),
                ...(protectedWorkflow.kind === PROTECTED_WORKFLOWS.TASK_CENTER_CI_BASE
                    ? { remoteBaseSha: facts.remoteSha, taskCenterCiPayload: facts.taskCenterCiPayload } : {}),
                ...(taskKpiRelease ? { taskKpi08421PayloadSha: facts.taskKpi08421PayloadSha } : {}),
                ...(taskKpiRelease?.authBlob ? { taskKpiProfileAuthBlob: facts.taskKpiProfileAuthBlob } : {}),
                ...(taskKpiRelease?.failedPredecessorSha ? {
                    failedPredecessorSha: taskKpiRelease.failedPredecessorSha, failedCiRunId: taskKpiRelease.failedCiRunId
                } : {}),
                ...(protectedWorkflow.kind === PROTECTED_WORKFLOWS.PROFILE_EMPLOYEE_RELEASE
                    ? { profileEmployeeAuthBlob: facts.profileEmployeeAuthBlob } : {}),
                ...(protectedWorkflow.kind === PROTECTED_WORKFLOWS.MY_DAY_PROFILE_RELEASE
                    ? { myDayProfilePayloadSha: facts.myDayProfilePayloadSha } : {}),
                ...(eventGenixRemediation
                    ? { eventGenixRemediationPayloadSha: facts.eventGenixRemediationPayloadSha } : {}),
                ...(eventGenixRemediation?.failedPredecessorSha ? {
                    failedPredecessorSha: eventGenixRemediation.failedPredecessorSha,
                    failedCiRunId: eventGenixRemediation.failedCiRunId
                } : {}),
                ...(freelanceSchedule ? { freelanceSchedulePayloadSha: facts.freelanceSchedulePayloadSha } : {}),
                ...(freelanceSchedule?.failedPredecessorSha ? {
                    failedPredecessorSha: freelanceSchedule.failedPredecessorSha, failedCiRunId: freelanceSchedule.failedCiRunId
                } : {}),
                ...(protectedWorkflow.kind === PROTECTED_WORKFLOWS.PERFORMANCE_CI_RELEASE
                    ? { failedPredecessorSha: PERFORMANCE_CI_FAILED_SHA, failedArtifactRun: PERFORMANCE_CI_FAILED_RUN } : {})
            }
        } : {}),
        runtimeState: {
            releaseAttempts: 0,
            lastAttemptAt: null,
            lastFailureCode: null,
            releaseSha: null,
            releaseCompletedAt: null,
            qa: null
        }
    };
    fail(Number.isInteger(manifest.maxReleaseAttempts) && manifest.maxReleaseAttempts >= 1 && manifest.maxReleaseAttempts <= 3,
        'Release attempt budget must be 1-3', 'PRODUCTION_BLOCK_ATTEMPTS_INVALID');
    validateBaseGitSha(manifest);
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.BOOKING_PROFILE_08655) assertBookingProfileScope(manifest);
    manifest.manifestHash = manifestHash(manifest);
    return manifest;
}

function validateManifest(manifest, options = {}) {
    fail(manifest && typeof manifest === 'object' && !Array.isArray(manifest),
        'Production block manifest is invalid', 'PRODUCTION_BLOCK_MANIFEST_INVALID');
    fail(manifest.schemaVersion === SCHEMA_VERSION && BLOCK_ID_PATTERN.test(String(manifest.blockId || '')),
        'Production block schema or block ID is invalid', 'PRODUCTION_BLOCK_MANIFEST_INVALID');
    fail(manifest.manifestHash === manifestHash(manifest),
        'Production block manifest hash differs', 'PRODUCTION_BLOCK_HASH_MISMATCH');
    validateBaseGitSha(manifest);
    const createdAt = new Date(manifest.createdAt);
    const validUntil = new Date(manifest.validUntil);
    fail(!Number.isNaN(createdAt.valueOf()) && !Number.isNaN(validUntil.valueOf())
        && validUntil > createdAt && validUntil.valueOf() - createdAt.valueOf() <= MAX_VALIDITY_MS,
    'Production block validity envelope is invalid', 'PRODUCTION_BLOCK_VALIDITY_INVALID');
    const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
    if (options.requireUnexpired !== false) fail(now <= validUntil,
        'Production block has expired', 'PRODUCTION_BLOCK_EXPIRED');
    fail(manifest.allowedBranch === TARGET.branch
        && manifest.railwayProjectId === TARGET.railwayProjectId
        && manifest.railwayEnvironment === TARGET.railwayEnvironment
        && manifest.railwayServiceId === TARGET.railwayServiceId
        && manifest.liveUrl === TARGET.liveUrl,
    'Production target differs from the fixed EventGenix envelope', 'PRODUCTION_BLOCK_TARGET_MISMATCH');
    fail(manifest.realDataMutationAllowed === false
        && manifest.settingsMutationAllowed === false
        && manifest.secretsMutationAllowed === false
        && manifest.protectedContractMutationAllowed === false,
    'Production block attempts to permit a Red action', 'PRODUCTION_BLOCK_RED_PERMISSION');
    const qaScope = validateQaScope(manifest.allowedQaScope);
    validateReleaseNotes(manifest.releaseNotes);
    if (manifest.versionBump !== undefined) {
        validateMinorReleaseBump(manifest.versionBump);
        fail(!manifest.allowedProtectedWorkflow?.enabled,
            'Minor bump cannot override a prepared protected release', 'PRODUCTION_BLOCK_VERSION_BUMP_INVALID');
    }
    const changed = normalizePathList(manifest.changedPaths || []);
    const protectedWorkflow = manifest.allowedProtectedWorkflow || { enabled: false, kind: null, protectedChangedPaths: [] };
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.BOOKING_PROFILE_08655) assertBookingProfileScope(manifest);
    fail(qaScope.kind !== 'finance' || protectedWorkflow.kind === PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA,
        'Finance QA scope requires the dedicated finance workflow', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    const validatedProtectedWorkflow = validateProtectedWorkflow(
        protectedWorkflow.enabled ? protectedWorkflow.kind : 'none',
        changed,
        redChangedPaths(changed)
    );
    fail((protectedWorkflow.kind === frontline.WORKFLOW ? stableJson(validatedProtectedWorkflow) === stableJson(protectedWorkflow)
        : JSON.stringify(validatedProtectedWorkflow) === JSON.stringify(protectedWorkflow)),
        'Protected workflow envelope differs from candidate paths', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
    if ([PROTECTED_WORKFLOWS.PASSWORD_RULES_RELEASE, PROTECTED_WORKFLOWS.PASSWORD_RULES_CI_RECOVERY].includes(protectedWorkflow.kind)) {
        fail(manifest.baseLiveSha === PASSWORD_RULES_BASE && manifest.maxReleaseAttempts === 1
            && !qaScope.enabled && !manifest.baseGitSha && !manifest.retryFrom && !manifest.renewalFrom
            && manifest.allowedMigrationFiles.length === 0 && manifest.migrationClassifications.length === 0,
        'Password rules manifest exceeds its approved envelope', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.KLESHNYA_TABLES_DROP) {
        fail(manifest.baseLiveSha === KLESHNYA_TABLES_DROP.baseSha && !manifest.baseGitSha
            && !manifest.retryFrom && !manifest.renewalFrom
            && stableJson(manifest.allowedMigrationFiles) === stableJson([KLESHNYA_TABLES_DROP.migrationFile]),
        'Kleshnya tables drop manifest exceeds its approved envelope', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        validateKleshnyaTablesDropScope(manifest.baseLiveSha, KLESHNYA_TABLES_DROP.baseVersion, KLESHNYA_TABLES_DROP.baseVersion,
            qaScope, manifest.migrationClassifications, manifest.maxReleaseAttempts);
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.AUDIT_RED_2B) {
        fail(manifest.baseLiveSha === AUDIT_RED_2B.baseSha && manifest.maxReleaseAttempts === 1
            && !qaScope.enabled && !manifest.baseGitSha && !manifest.retryFrom && !manifest.renewalFrom
            && manifest.allowedMigrationFiles.length === 0 && manifest.migrationClassifications.length === 0,
        'Audit 2b manifest exceeds its approved envelope', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.ACCESS_LEGACY_ROLES) {
        fail(manifest.baseLiveSha === ACCESS_LEGACY_ROLES.baseSha && manifest.maxReleaseAttempts === ACCESS_LEGACY_ROLES.maxReleaseAttempts
            && !qaScope.enabled && !manifest.baseGitSha && !manifest.retryFrom && !manifest.renewalFrom
            && manifest.allowedMigrationFiles.length === 0 && manifest.migrationClassifications.length === 0,
        'Access legacy roles manifest exceeds its approved envelope', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.ACCESS_AUDIT_BUNDLE) {
        fail(manifest.baseLiveSha === ACCESS_AUDIT_BUNDLE.baseSha && manifest.maxReleaseAttempts === ACCESS_AUDIT_BUNDLE.maxReleaseAttempts
            && !qaScope.enabled && !manifest.baseGitSha && !manifest.retryFrom && !manifest.renewalFrom
            && stableJson(manifest.allowedMigrationFiles) === stableJson(ACCESS_AUDIT_BUNDLE.migrations.map(item => item.file)),
        'Access audit bundle manifest exceeds its approved envelope', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        validateAccessAuditBundleMigrations(manifest.migrationClassifications);
    }
    if (protectedWorkflow.kind === frontline.WORKFLOW) {
        const release = manifest.preparedRelease;
        fail(manifest.baseLiveSha === frontline.APPROVED_BASE && release?.sha === manifest.initialHeadSha
            && release.version === frontline.RELEASE_VERSION && release.baseVersion === frontline.BASE_VERSION
            && release.authBlob === frontline.AUTH_BLOB && frontline.HASH.test(release.sourceArchiveSha256 || '')
            && manifest.rollbackReference?.previousProductionSha === manifest.baseLiveSha
            && manifest.releaseLabel === frontline.RELEASE_LABEL && manifest.maxReleaseAttempts === 1
            && !manifest.baseGitSha && !manifest.retryFrom && !manifest.renewalFrom && qaScope.enabled === false
            && manifest.allowedMigrationFiles.length === 0 && manifest.migrationClassifications.length === 0,
        'Frontline pilot manifest differs from the exact release envelope', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.TASK_CENTER_CI_BASE) {
        const prepared = manifest.preparedRelease;
        validateTaskCenterCiScope({ baseSha: manifest.baseLiveSha, baseVersion: prepared?.baseVersion,
            version: prepared?.version, remoteSha: prepared?.remoteBaseSha, qaScope,
            migrations: manifest.migrationClassifications, attempts: manifest.maxReleaseAttempts, label: manifest.releaseLabel });
        assertTaskCenterCiPayload(prepared?.taskCenterCiPayload);
        fail(prepared.sha === manifest.initialHeadSha
            && stableJson(manifest.allowedMigrationFiles) === stableJson(Object.keys(TASK_CENTER_CI_BASE.migrationHashes))
            && manifest.rollbackReference?.previousProductionSha === manifest.baseLiveSha
            && !manifest.retryFrom && !manifest.renewalFrom,
        'Task Center requires one prepared SHA and its exact rollback and migration inventory',
        'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    }
    const taskKpiRelease = taskKpiReleaseFor(protectedWorkflow.kind);
    if (taskKpiRelease) {
        assertTaskKpiReleaseScope(taskKpiRelease, { baseSha: manifest.baseLiveSha, baseVersion: manifest.preparedRelease?.baseVersion,
            version: manifest.preparedRelease?.version, payloadSha: manifest.preparedRelease?.taskKpi08421PayloadSha,
            authBlob: manifest.preparedRelease?.taskKpiProfileAuthBlob, qaScope,
            migrations: manifest.migrationClassifications, attempts: manifest.maxReleaseAttempts });
        fail(manifest.preparedRelease?.sha === manifest.initialHeadSha
            && manifest.preparedRelease?.failedPredecessorSha === taskKpiRelease.failedPredecessorSha
            && manifest.preparedRelease?.failedCiRunId === taskKpiRelease.failedCiRunId
            && stableJson(manifest.allowedMigrationFiles) === stableJson(Object.keys(taskKpiRelease.migrationHashes))
            && !manifest.retryFrom && !manifest.renewalFrom,
        'Task KPI release requires one exact prepared SHA and migration inventory',
        'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.PROFILE_EMPLOYEE_RELEASE) {
        assertProfileEmployeeReleaseScope(manifest.baseLiveSha, manifest.preparedRelease?.baseVersion,
            manifest.preparedRelease?.version, qaScope, manifest.migrationClassifications, manifest.maxReleaseAttempts);
        assertProfileEmployeeAuthBlob(manifest.preparedRelease?.profileEmployeeAuthBlob);
        fail(manifest.preparedRelease?.sha === manifest.initialHeadSha && manifest.allowedMigrationFiles.length === 0
            && !manifest.retryFrom && !manifest.renewalFrom,
        'Employee profile release requires one exact prepared SHA without migrations or retries',
        'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    }
    const freelanceSchedule = freelanceScheduleReleaseFor(protectedWorkflow.kind);
    if (freelanceSchedule) {
        assertFreelanceScheduleScope(freelanceSchedule, manifest.baseLiveSha, manifest.preparedRelease?.baseVersion,
            manifest.preparedRelease?.version, qaScope, manifest.migrationClassifications, manifest.maxReleaseAttempts);
        assertFreelanceSchedulePayload(manifest.preparedRelease?.freelanceSchedulePayloadSha, freelanceSchedule);
        fail(manifest.preparedRelease?.failedPredecessorSha === freelanceSchedule.failedPredecessorSha
            && manifest.preparedRelease?.failedCiRunId === freelanceSchedule.failedCiRunId,
        'Freelance recovery manifest differs from the reviewed predecessor and CI run',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        fail(manifest.preparedRelease?.sha === manifest.initialHeadSha && manifest.allowedMigrationFiles.length === 0
            && !manifest.retryFrom && !manifest.renewalFrom,
        'Freelance schedule release requires one exact prepared SHA without migrations',
        'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.MY_DAY_PROFILE_RELEASE) {
        assertMyDayProfileReleaseScope(manifest.baseLiveSha, manifest.preparedRelease?.baseVersion,
            manifest.preparedRelease?.version, qaScope, manifest.migrationClassifications, manifest.maxReleaseAttempts);
        assertMyDayProfilePayload(manifest.preparedRelease?.myDayProfilePayloadSha);
        fail(manifest.preparedRelease?.sha === manifest.initialHeadSha && manifest.allowedMigrationFiles.length === 0
            && !manifest.retryFrom && !manifest.renewalFrom,
        'My Day release requires one exact prepared SHA without migrations or retries',
        'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    }
    const eventGenixRemediation = eventGenixRemediationFor(protectedWorkflow.kind);
    if (eventGenixRemediation) {
        assertEventGenixRemediationScope(eventGenixRemediation, manifest.baseLiveSha, manifest.preparedRelease?.baseVersion,
            manifest.preparedRelease?.version, qaScope, manifest.migrationClassifications, manifest.maxReleaseAttempts);
        assertEventGenixRemediationPayload(manifest.preparedRelease?.eventGenixRemediationPayloadSha, eventGenixRemediation);
        fail(manifest.preparedRelease?.failedPredecessorSha === eventGenixRemediation.failedPredecessorSha
            && manifest.preparedRelease?.failedCiRunId === eventGenixRemediation.failedCiRunId,
        'EventGenix release failed-CI binding differs from the reviewed scope',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
        fail(manifest.preparedRelease?.sha === manifest.initialHeadSha && manifest.allowedMigrationFiles.length === 0
            && !manifest.retryFrom && !manifest.renewalFrom,
        'EventGenix recovery requires one exact prepared SHA without migrations or retries',
        'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.STAFF_DELETION_CI) {
        fail(manifest.baseLiveSha === STAFF_DELETION_BASE && manifest.preparedRelease?.sha === manifest.initialHeadSha
            && manifest.preparedRelease?.baseVersion === '0.83.40' && manifest.preparedRelease?.version === '0.83.41'
            && qaScope.enabled === false && manifest.allowedMigrationFiles.length === 0
            && manifest.migrationClassifications.length === 0,
        'Staff deletion release envelope differs from the approved scope', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.CERTIFICATE_CI_GATE) {
        fail(qaScope.enabled === false && manifest.allowedMigrationFiles.length === 0
            && manifest.migrationClassifications.length === 0,
            'Certificate CI release cannot include migrations or QA records',
            'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.CI_COST_GATE) {
        fail(manifest.baseLiveSha === CI_COST_GATE.baseSha && qaScope.enabled === false
            && manifest.allowedMigrationFiles.length === 0 && manifest.migrationClassifications.length === 0,
            'CI cost gate release requires its exact production base, no migrations and no QA records',
            'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.LEAD_UI_CI_GATE) {
        fail(qaScope.enabled === false && manifest.allowedMigrationFiles.length === 0
            && manifest.migrationClassifications.length === 0,
            'Lead UI CI release cannot include migrations or production QA records',
            'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.PERFORMANCE_CI_RELEASE) {
        validatePerformanceCiScope(manifest.baseLiveSha, manifest.preparedRelease?.baseVersion,
            manifest.preparedRelease?.version, qaScope, manifest.migrationClassifications, manifest.maxReleaseAttempts);
        fail(manifest.preparedRelease?.sha === manifest.initialHeadSha && manifest.allowedMigrationFiles.length === 0
            && manifest.preparedRelease.failedPredecessorSha === PERFORMANCE_CI_FAILED_SHA
            && manifest.preparedRelease.failedArtifactRun === PERFORMANCE_CI_FAILED_RUN,
            'Performance CI requires its exact prepared SHA and empty migration inventory',
            'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.HR_PAYROLL) {
        validateHrPayrollScope(qaScope, manifest.migrationClassifications);
        fail(JSON.stringify(manifest.allowedMigrationFiles) === JSON.stringify([HR_PAYROLL_MIGRATION]),
            'HR/payroll migration inventory differs', 'PRODUCTION_BLOCK_MIGRATION_DRIFT');
        fail(manifest.preparedRelease?.sha === manifest.initialHeadSha
            && isNewerVersion(manifest.preparedRelease?.version, manifest.preparedRelease?.baseVersion),
            'HR/payroll requires an exact prepared release SHA', 'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS) {
        validateFreelanceScope(manifest.baseLiveSha, manifest.preparedRelease?.baseVersion, manifest.preparedRelease?.version,
            qaScope, manifest.migrationClassifications, manifest.maxReleaseAttempts);
        fail(manifest.preparedRelease?.sha === manifest.initialHeadSha
            && stableJson(manifest.allowedMigrationFiles) === stableJson(Object.keys(FREELANCE_SQL_HASHES)),
        'Freelance requires the exact prepared SHA and migration inventory', 'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.FREELANCE_CANCEL_424) {
        validateFreelanceCancel424(manifest.baseLiveSha, manifest.preparedRelease?.baseVersion, manifest.preparedRelease?.version,
            qaScope, manifest.migrationClassifications, manifest.maxReleaseAttempts);
        fail(manifest.preparedRelease?.sha === manifest.initialHeadSha
            && stableJson(manifest.allowedMigrationFiles) === stableJson(['db/migrations/424_freelance_segment_cancellation.sql']),
            'Freelance cancellation requires the exact prepared SHA and migration', 'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.PAYROLL_425_426) {
        validatePayroll425426(manifest.preparedRelease?.baseVersion, manifest.preparedRelease?.version,
            qaScope, manifest.migrationClassifications, manifest.maxReleaseAttempts);
        fail(SHA_PATTERN.test(manifest.baseLiveSha) && SHA_PATTERN.test(manifest.initialHeadSha)
            && manifest.baseLiveSha !== manifest.initialHeadSha && manifest.preparedRelease?.sha === manifest.initialHeadSha
            && stableJson(manifest.allowedMigrationFiles) === stableJson(PAYROLL_425_426_SQL.map(item => item.file))
            && !manifest.retryFrom && !manifest.renewalFrom,
        'Payroll schema release requires its exact prepared candidate and migration inventory',
        'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    }
    if (protectedWorkflow.kind === PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA) {
        validateFinanceScope(qaScope, manifest.migrationClassifications);
        fail(JSON.stringify(manifest.allowedMigrationFiles) === JSON.stringify(Object.keys(FINANCE_MANUAL_SQL_HASHES).sort()),
            'Finance migration inventory differs', 'PRODUCTION_BLOCK_MIGRATION_DRIFT');
        fail(manifest.preparedRelease?.sha === manifest.initialHeadSha
            && isNewerVersion(manifest.preparedRelease?.version, manifest.preparedRelease?.baseVersion),
            'Finance requires an exact prepared release SHA', 'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
        fail(Number.isInteger(manifest.maxReleaseAttempts) && manifest.maxReleaseAttempts >= 1 && manifest.maxReleaseAttempts <= 3,
            'Finance release attempt budget must be 1-3', 'PRODUCTION_BLOCK_ATTEMPTS_INVALID');
    }
    return manifest;
}

function validateAccessAuditBundleMigrations(migrations) {
    fail(Array.isArray(migrations) && migrations.length === ACCESS_AUDIT_BUNDLE.migrations.length
        && ACCESS_AUDIT_BUNDLE.migrations.every(expected => {
            const item = migrations.find(migration => migration.file === expected.file);
            return item?.sqlHash === expected.sqlHash && item.kind === expected.kind
                && item.red === expected.red && item.destructive === expected.destructive;
        }), 'Access audit bundle permits only the reviewed migration 468 with its exact SQL',
    'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
}

function validatePayroll425426(baseVersion, version, qa, migrations, attempts) {
    const base = /^(\d+\.\d+\.)(\d+)$/.exec(baseVersion);
    fail(base && Number.isSafeInteger(Number(base[2]) + 1)
        && version === base[1] + (Number(base[2]) + 1),
    'Payroll schema release requires the next prepared patch after live', 'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    fail(qa.enabled === false && attempts === 1 && Array.isArray(migrations)
        && migrations.length === PAYROLL_425_426_SQL.length && PAYROLL_425_426_SQL.every(expected => {
            const item = migrations.find(migration => migration.file === expected.file);
            return item?.sqlHash === expected.sqlHash && item.kind === expected.kind
                && item.red === expected.red && item.destructive === expected.red;
        }), 'Payroll schema release permits one attempt with only the reviewed SQL and read-only QA',
    'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
}

function isNewerVersion(candidate, base) {
    if (!/^\d+\.\d+\.\d+$/.test(String(candidate)) || !/^\d+\.\d+\.\d+$/.test(String(base))) return false;
    const left = candidate.split('.').map(Number), right = base.split('.').map(Number);
    const first = left.findIndex((value, index) => value !== right[index]);
    return first >= 0 && left[first] > right[first];
}
function validateFreelanceCancel424(base, baseVersion, version, qa, migrations, attempts) {
    const item = migrations[0];
    fail(base === '74e676086cee83ab33f80c60649e2696e3573d58'
        && baseVersion === '0.84.12' && version === '0.84.13'
        && qa.enabled === false && attempts >= 1 && attempts <= 3 && migrations.length === 1
        && item.file === 'db/migrations/424_freelance_segment_cancellation.sql'
        && item.kind === 'cleanup' && item.red === true && item.destructive === true
        && item.sqlHash === '1dab0e138ed8caaf7e22ac88acb27cccfc76e5bf17665ddaa0cb0b6b0478e21e',
    'Freelance cancellation scope or migration hash differs', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
}

function validateHrPayrollScope(qa, migrations) {
    fail(qa.enabled === false && migrations.length === 1 && migrations[0].file === HR_PAYROLL_MIGRATION
        && migrations[0].kind === 'schema' && migrations[0].red === false,
        'HR/payroll permits only migration 374 schema and read-only production QA',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
}

function validateFreelanceScope(base, baseVersion, version, qa, migrations, attempts) {
    fail(base === FREELANCE_BASE && baseVersion === '0.83.53' && version === '0.83.55'
        && qa.enabled === false && attempts === 1
        && stableJson(migrations.map(item => item.file).sort()) === stableJson(Object.keys(FREELANCE_SQL_HASHES)),
    'Freelance requires its exact base, patch, migrations, one attempt and read-only QA',
    'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    for (const item of migrations) {
        fail(item.kind === 'schema' && item.red === false && item.destructive === false
            && item.sqlHash === FREELANCE_SQL_HASHES[item.file],
        'Freelance migration differs from the reviewed additive SQL', 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT', { file: item.file });
    }
}

function assertFreelanceRecovery(recovery) {
    fail(recovery?.parent === FREELANCE_RECOVERY_PARENT
        && stableJson(normalizePathList(recovery.changedPaths)) === stableJson(FREELANCE_RECOVERY_PATHS),
    'Freelance correction must be one direct commit with the reviewed recovery inventory',
    'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
}

function validateFinanceScope(qa, migrations) {
    const files = Object.keys(FINANCE_MANUAL_SQL_HASHES).sort();
    fail((qa.enabled === false || qa.kind === 'finance') && Array.isArray(migrations)
        && JSON.stringify(migrations.map(item => item.file).sort()) === JSON.stringify(files),
    'Finance permits only the two exact reviewed migrations and optional bounded manual finance QA',
    'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    for (const item of migrations) {
        const isJournal = item.file === 'db/migrations/381_finance_manual_money.sql';
        fail(item.sqlHash === FINANCE_MANUAL_SQL_HASHES[item.file],
            'Finance migration SQL differs from the reviewed hash', 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT', { file: item.file });
        fail(item.protectedException === FINANCE_SQL_EXCEPTION
            && item.number === (isJournal ? 381 : 382)
            && (isJournal
                ? item.kind === 'cleanup' && item.red === true && item.destructive === true
                : item.kind === 'schema' && item.red === false && item.destructive === false),
        'Finance migration must retain its exact classification and explicit SQL exception',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
}

function confirmationValue(manifest) {
    validateManifest(manifest, { requireUnexpired: false });
    return `ALLOW_PRODUCTION_BLOCK:${manifest.blockId}:${manifest.manifestHash.slice(0, 12)}`;
}

function warningText(manifest) {
    const migrations = manifest.allowedMigrationFiles.length ? manifest.allowedMigrationFiles.join(', ') : 'none';
    const qa = manifest.allowedQaScope?.kind === 'finance'
        ? `finance: manual-only, run ${manifest.allowedQaScope.runId}, account ${manifest.allowedQaScope.testAccountId}, TTL ${manifest.allowedQaScope.ttlMinutes} хв; plan hash ${manifest.allowedQaScope.planHash}; controller не створює записи`
        : manifest.allowedQaScope?.kind === 'certificate'
        ? `certificate: 1 запис, run ${manifest.allowedQaScope.runId}, account ${manifest.allowedQaScope.testAccountId}, TTL ${manifest.allowedQaScope.ttlMinutes} хв`
        : manifest.allowedQaScope?.enabled
            ? `${manifest.allowedQaScope.kind || 'trusted QA'}, TTL ${manifest.allowedQaScope.ttlMinutes || '?'} хв`
            : 'none';
    const protectedWorkflow = manifest.allowedProtectedWorkflow?.enabled
        ? `${manifest.allowedProtectedWorkflow.kind}; protected paths: ${manifest.allowedProtectedWorkflow.protectedChangedPaths.join(', ')}`
        : 'none';
    return [
        `УВАГА · ${manifest.blockId}`,
        '',
        `Дія: випуск ${manifest.releaseLabel}.`,
        '',
        'Наслідки:',
        manifest.preparedRelease
            ? `1. Точний готовий release SHA ${manifest.initialHeadSha} буде запушено у ${manifest.allowedBranch}.`
            : `1. Release commit — descendant candidate SHA ${manifest.initialHeadSha} — буде запушено у ${manifest.allowedBranch}.`,
        '2. Запуск exact-SHA GitHub CI.',
        `3. Deploy у Railway service ${manifest.railwayServiceId}.`,
        `4. Застосування migrations: ${migrations}.`,
        `5. Disposable QA: ${qa}.`,
        `6. Protected workflow: ${protectedWorkflow}.`,
        ...(manifest.allowedProtectedWorkflow?.kind === frontline.WORKFLOW
            ? [`7. Після підтвердження production той самий архів завантажиться лише в пілотний сервіс ${frontline.PILOT.serviceId}.`]
            : []),
        `7. Release notes: ${manifest.releaseNotes.length} підписаних пунктів.`,
        ...(manifest.renewalFrom
            ? [`8. Окремо погоджений ${manifest.renewalFrom.humanBlockId}: одна нова спроба до ${manifest.validUntil}; історія ${manifest.renewalFrom.attemptsUsed} попередніх спроб збережена.`]
            : []),
        ...(manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.CERTIFICATE_CI_GATE
            ? ['8. Окремий Red-ефект після deploy: scheduler може перевести лише active із valid_until < поточної київської дати в expired (до 1000 записів); потрібні свіжий read-only підрахунок і прямий дозвіл власника.']
            : []),
        '',
        'Межі: тільки зафіксовані branch/service/migrations/QA scope/protected workflow; прямі зміни реальних даних через controller, налаштувань і секретів заборонені.',
        manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA
            ? 'Відкат фінансів: тільки сумісний binary зі збереженими журналом, ownership guards і поділом змін. Після записів відкат на pre381 SHA та видалення журналу заборонені; QA завершення зберігає evidence.'
            : manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS
                ? 'Відкат фрілансу після першого запису потребує сумісної версії зі збереженими міграціями, історією виплат і правилами звичайної зарплати.'
                : `Відкат: production SHA ${manifest.baseLiveSha}; migration mapping у block manifest; exact QA cleanup.`,
        `Потрібний дозвіл: «Дозволяю блок ${manifest.blockId}» або exact controller confirmation ${confirmationValue(manifest)}.`
    ].join('\n');
}

module.exports = {
    BOOKING_PROFILE_08655,
    TASK_KPI_CI_BASE,
    SCHEDULE_CI_RECOVERY,
    MY_DAY_PROFILE_RELEASE,
    TASK_KPI_08421,
    KPI_PROFILE_08432,
    taskKpiReleaseFor,
    EVENTGENIX_REMEDIATION,
    EVENTGENIX_REMEDIATION_RETRY,
    EVENTGENIX_REMEDIATION_HR_RETRY,
    eventGenixRemediationFor,
    assertEventGenixRemediationFailedCi,
    assertEventGenixRemediationPayload,
    assertMyDayProfilePayload,
    FREELANCE_SCHEDULE_RELEASE,
    FREELANCE_SCHEDULE_CI_RECOVERY,
    freelanceScheduleReleaseFor,
    assertFreelanceSchedulePayload,
    assertFreelanceScheduleFailedCi,
    PROFILE_EMPLOYEE_RELEASE_PATHS,
    PROFILE_EMPLOYEE_FAILED_PREDECESSOR_SHA,
    PROFILE_EMPLOYEE_AUTH_BLOB,
    assertProfileEmployeeAuthBlob,
    TASK_CENTER_CI_BASE,
    assertTaskCenterCiPayload,
    DEFAULT_MAX_ATTEMPTS,
    MAX_VALIDITY_MS,
    ProductionBlockError,
    PROTECTED_WORKFLOWS,
    FREELANCE_PATHS,
    FREELANCE_SQL_HASHES,
    FREELANCE_RECOVERY_PARENT,
    FREELANCE_RECOVERY_CI_RUN,
    FREELANCE_RECOVERY_PATHS,
    FREELANCE_ATTENDANCE_RECOVERY_PATHS,
    assertFreelanceRecovery,
    STAFF_DELETION_PATHS,
    STAFF_DELETION_CI_HASH,
    PERFORMANCE_CI_CHANGED_PATHS,
    PERFORMANCE_CI_WORKFLOW_HASHES,
    PERFORMANCE_CI_FAILED_SHA,
    PERFORMANCE_CI_FAILED_RUN,
    PERFORMANCE_CI_RECOVERY_PATHS,
    assertPerformanceCiRecovery,
    assertPerformanceCiWorkflowHashes,
    RED_PATH_PATTERNS,
    PASSWORD_RULES_PATHS,
    AUDIT_RED_2B,
    ACCESS_AUDIT_BUNDLE,
    ACCESS_LEGACY_ROLES,
    CI_COST_GATE,
    KLESHNYA_TABLES_DROP,
    PASSWORD_RULES_CI_RECOVERY,
    assertPasswordRulesFailedCi,
    SCHEMA_VERSION,
    TARGET,
    buildManifest,
    classifyMigration,
    SANTA_SCHEDULE_MIGRATION,
    confirmationValue,
    manifestHash,
    migrationSqlHash,
    isPreparedProtectedRelease,
    isSysMbProtectedPath,
    redChangedPaths,
    sanitize,
    stableJson,
    validateManifest,
    validateProtectedWorkflow,
    validateQaScope,
    validateReleaseNotes,
    warningText
};
