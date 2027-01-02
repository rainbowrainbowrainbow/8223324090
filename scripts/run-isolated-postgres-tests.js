#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Client, Pool } = require('pg');
const {
    assertSafeTestDatabaseUrl,
    assertSafeIsolatedTestUrl
} = require('./test-db-safety');

const ROOT = path.resolve(__dirname, '..');
const configuredStartupTimeout = Number(process.env.ISOLATED_TEST_STARTUP_TIMEOUT_MS);
const STARTUP_TIMEOUT_MS = Number.isFinite(configuredStartupTimeout) && configuredStartupTimeout > 0
    ? configuredStartupTimeout : 180_000;
const SHUTDOWN_TIMEOUT_MS = 20_000;
const TEST_TIMEOUT_MS = Number(process.env.ISOLATED_TEST_TIMEOUT_MS) || 15 * 60_000;
const POLL_INTERVAL_MS = 500;
const ISOLATED_DATABASE_LOCK_NAMESPACE = 'eventgenix-isolated-postgres-runner-v1';
const MANUAL_MONEY_MODES = new Set(['all', 'lead-booking-browser', 'finance', 'finance-money', 'finance-money-browser', 'payroll', 'fullstack', 'freelance', 'payroll-compensation-browser']);
const EDUCATION_SERIES_ACCEPTANCE = 'tests/integration/education-series.integration-acceptance.test.js';
const HR_TIME_CORRECTION_BROWSER = 'tests/browser/hr-time-correction-actual-app-browser-smoke.js';
const MODES = {
    'hr-time-correction-browser': [HR_TIME_CORRECTION_BROWSER],
    'booking-number': ['tests/integration/booking-number-counter.integration.test.js'],
    'booking-shift-owner': ['tests/integration/booking-shift-owner-postgres.integration.test.js'],
    'task-outcomes': [
        'tests/integration/task-outcomes-postgres.integration.test.js',
        'tests/integration/task-outcome-chat-postgres.integration.test.js'
    ],
    'staff-pay-visibility': ['tests/integration/staff-pay-visibility.integration.test.js'],
    'task-created-once': ['tests/integration/task-created-once.integration.test.js'],
    'automatic-task-repairs': ['tests/integration/automatic-task-repairs-postgres.integration.test.js'],
    'booking-task-rules': ['tests/integration/booking-task-rules-postgres.integration.test.js'],
    'booking-confirmed-tasks': ['tests/integration/booking-confirmed-tasks.integration.test.js'],
    graduation: [
        'tests/integration/graduation-quotes.integration.test.js',
        'tests/integration/graduation-roster.integration.test.js',
        'tests/integration/graduation-booking.integration.test.js',
        'tests/integration/graduation-booking-number.integration.test.js',
        'tests/integration/graduation-group.integration.test.js'
    ],
    'graduation-browser': ['tests/browser/graduation-quote-actual-app.js'],
    'lead-booking-browser': ['tests/browser/lead-booking-handoff.test.js'],
    'booking-day-task-browser': ['tests/browser/booking-day-task-actual-app.test.js'],
    'booking-day-task-trusted-qa': ['tests/browser/trusted-qa-booking-day-task-actual-app.test.js'],
    'recurring-task-recovery': ['tests/integration/recurring-task-recovery.integration.test.js'],
    'legacy-task-rules': ['tests/automation.test.js', 'tests/task-templates.test.js'],
    'task-center-reschedule': ['tests/integration/task-center-reschedule.integration.test.js'],
    'task-center-operations-browser': ['tests/browser/task-center-operations-actual-app.test.js'],
    'game-zone-classification': ['tests/integration/game-zone-classification.test.js'],
    'baseline-qa-browser': ['tests/integration/baseline-access-qa-browser.test.js'],
    'baseline-qa': ['tests/integration/baseline-access-qa-lifecycle.test.js'],
    'frontline-pilot-qa': ['tests/integration/frontline-pilot-qa.integration.test.js'],
    'frontline-pilot-isolation': ['tests/integration/frontline-pilot-isolation.integration.test.js'],
    'park-chat-browser': ['tests/browser/park-chat-private-uploads.js'],
    'task-outcome-chat-browser': ['tests/browser/task-outcome-chat-actual-app.js'],
    'roadmap-browser': ['tests/browser/roadmap-profile-menu-actual-app.js'],
    'page-outage-browser': ['tests/browser/page-outage-actual-app.js'],
    'chat-recipient-browser': ['tests/browser/chat-recipient-actual-app.js'],
    'work-readiness': ['tests/integration/work-readiness-workflow.test.js'],
    'park-chat': ['tests/integration/park-chat-workflow.test.js'],
    'park-training': ['tests/integration/park-training-workflow.test.js'],
    'training-scope-audit': ['tests/integration/training-scope-migrated.test.js'],
    'staff-professions': ['tests/integration/park-hr-staff-professions.test.js'],
    'staff-professions-browser': ['tests/browser/staff-professions-actual-app-smoke.js'],
    'depremium': ['tests/integration/depremium.integration.test.js'],
    'depremium-browser': ['tests/browser/depremium-actual-app.js'],
    'payroll-configurable-rules': ['tests/integration/payroll-profiles-configurable-rules.integration.test.js'],
    'payroll-configurable-rules-browser': ['tests/browser/payroll-profiles-configurable-rules-actual-browser.js'],
    'payroll-compensation-browser': ['tests/browser/hr-pay-actual-app-browser-smoke.js', 'tests/browser/payroll-profiles-configurable-rules-actual-browser.js'],
    'baseline-access-browser': ['tests/browser/baseline-access-actual-app-smoke.js'],
    'game-zone-browser': ['tests/browser/game-zone-actual-app-smoke.js'],
    'game-zone-api': ['tests/integration/timeline-membership-postgres.test.js'],
    'telegram-crm': ['tests/integration/telegram-crm-fullstack.integration.test.js'],
    'hr-hiring': ['tests/integration/park-hr-hiring.integration.test.js'],
    substitutions: ['tests/integration/staff-substitution-actual-db.integration.test.js'],
    'attendance-ocr-browser': ['tests/browser/hr-attendance-ocr-actual-app-browser-smoke.js'],
    api: ['tests/api.test.js'],
    'pinata-history': ['tests/integration/pinata-pricing-history-postgres.test.js'],
    finance: [
        'tests/integration/analytics-reporting-postgres.test.js',
        'tests/integration/finance-reporting-local.integration.test.js',
        'tests/integration/finance-transactions-pnl.integration.test.js',
        'tests/integration/finance-money-movements.integration.test.js',
        'tests/integration/finance-money-qa.integration.test.js',
        'tests/finance-qa-report-scope.test.js',
        'tests/integration/costing-management-postgres.test.js'
    ],
    'fractional-money': [
        'tests/integration/fractional-money.integration.test.js',
        'tests/integration/discount-boundaries.test.js',
        'tests/integration/promotions.integration.test.js'
    ],
    'finance-money': ['tests/integration/finance-money-movements.integration.test.js', 'tests/integration/finance-money-qa.integration.test.js', 'tests/finance-qa-report-scope.test.js'],
    'finance-money-browser': ['tests/browser/finance-money-actual-app-browser-smoke.js'],
    attendance: [
        'tests/integration/attendance-lock-concurrency.integration.test.js',
        'tests/integration/hr-scheduler-jobs.integration.test.js',
        'tests/integration/hr-attendance-compensation-snapshot.integration.test.js',
        'tests/integration/attendance-historical-grace-datafix.integration.test.js',
        'tests/integration/attendance-backup-roundtrip.integration.test.js',
        'tests/integration/full-backup-recovery.integration.test.js'
    ],
    'attendance-datafix': [
        'tests/integration/attendance-historical-grace-datafix.integration.test.js'
    ],
    recovery: ['tests/integration/full-backup-recovery.integration.test.js'],
    'banquet-recovery': ['tests/integration/banquet-production-recovery.integration.test.js'],
    'banquet-save': ['tests/integration/banquet-save-keeps-parts.integration.test.js'],
    'menu-portions': ['tests/integration/menu-portions.integration.test.js'],
    'menu-portions-browser': ['tests/browser/menu-portions-actual-app.js'],
    'banquet-save-browser': ['tests/browser/banquet-save-keeps-parts-actual-app.js'],
    'agreed-price': ['tests/integration/agreed-price.integration.test.js'],
    'hidden-sums': ['tests/integration/hidden-sums-answers.integration.test.js'],
    'hidden-sums-browser': ['tests/browser/hidden-sums-actual-app.js'],
    'hidden-price-save': ['tests/integration/hidden-price-save.integration.test.js'],
    'hidden-price-save-browser': ['tests/browser/hidden-price-save-actual-app.js'],
    'agreed-price-browser': ['tests/browser/agreed-price-actual-app.js'],
    hr: ['tests/integration/hr-disposable.integration.test.js', 'tests/integration/staff-substitution-actual-db.integration.test.js'],
    'staff-deletion': ['tests/integration/park-hr-staff-deletion-migrated.test.js'],
    'job-instructions': ['tests/integration/job-instructions.test.js'],
    'data-visibility': ['tests/integration/private-data-visibility.integration.test.js'],
    'clean-install': ['tests/integration/clean-install-postgres.test.js'],
    'company-isolation': [
        'tests/integration/company-data-isolation.integration.test.js',
        'tests/integration/company-records-isolation.integration.test.js',
        'tests/integration/outgoing-company.integration.test.js'
    ],
    permissions: [
        'tests/integration/company-data-isolation.integration.test.js',
        'tests/integration/company-records-isolation.integration.test.js',
        'tests/integration/outgoing-company.integration.test.js',
        'tests/integration/park-procurement-access.integration.test.js',
        'tests/integration/suppliers.integration.test.js',
        'tests/integration/supplier-offers.integration.test.js',
        'tests/integration/procurement-orders.integration.test.js',
        'tests/integration/procurement-notices.integration.test.js',
        'tests/integration/low-stock-needs.integration.test.js',
        'tests/integration/supplier-agent-actions.integration.test.js',
        'tests/integration/supplier-chat.integration.test.js',
        'tests/integration/procurement-company-borders.integration.test.js',
        'tests/integration/private-data-visibility.integration.test.js',
        'tests/integration/permission-capabilities.integration.test.js',
        'tests/integration/timeline-membership-postgres.test.js',
        'tests/integration/park-training-workflow.test.js',
        'tests/integration/job-instructions.test.js',
        'tests/integration/park-chat-workflow.test.js',
        'tests/integration/chat-foreign-ids.test.js',
        'tests/integration/chat-comfort.test.js',
        'tests/integration/chat-parallel-messages.test.js',
        'tests/integration/chat-notes-archive.test.js',
        'tests/integration/chat-thread-saved.test.js',
        'tests/integration/event-guest-chat.integration.test.js',
        'tests/integration/business-general-chat.test.js',
        'tests/integration/work-readiness-workflow.test.js',
        'tests/integration/baseline-access-qa-lifecycle.test.js',
        'tests/integration/game-zone-classification.test.js',
        // A new seeded table must be classified for clean copies: the clean-install mode is not run in CI.
        'tests/integration/clean-install-postgres.test.js'
    ],
    payroll: [
        'tests/integration/payroll-profiles.integration.test.js',
        'tests/integration/payroll-profiles-conditions.integration.test.js',
        'tests/integration/payroll-simultaneous-additional.integration.test.js',
        'tests/integration/zrs-payroll-period-lock.integration.test.js',
        'tests/integration/payroll-installments.integration.test.js',
        'tests/integration/payroll-fullstack-settlement.integration.test.js',
        'tests/integration/analytics-reporting-postgres.test.js',
        'tests/integration/finance-reporting-local.integration.test.js',
        'tests/integration/finance-transactions-pnl.integration.test.js',
        'tests/integration/finance-money-movements.integration.test.js',
        'tests/integration/finance-money-qa.integration.test.js',
        'tests/finance-qa-report-scope.test.js',
        'tests/integration/costing-management-postgres.test.js',
        'tests/integration/payroll-profiles-configurable-rules.integration.test.js',
        'tests/integration/depremium.integration.test.js'
    ],
    'payroll-fullstack': [
        'tests/integration/payroll-fullstack-settlement.integration.test.js'
    ],
    'profile-employee': [
        'tests/integration/profile-employee-cabinet.integration.test.js'
    ],
    admission: [
        'tests/integration/admission-tickets.integration.test.js',
        // Cashier prices share this CI step: the catalog-sale mode is not run in CI.
        'tests/integration/catalog-price-dates.integration.test.js',
        'tests/integration/product-card-price-schedule.integration.test.js',
        // Promo codes and kopeck payments share it for the same reason: the fractional-money mode is not run in CI.
        'tests/integration/fractional-money.integration.test.js',
        'tests/integration/discount-boundaries.test.js',
        'tests/integration/promotions.integration.test.js'
    ],
    'education-series': [
        'tests/integration/education-series.integration.test.js',
        EDUCATION_SERIES_ACCEPTANCE
    ],
    'education-series-acceptance': [EDUCATION_SERIES_ACCEPTANCE],
    'education-context-browser': [
        'tests/browser/education-context-actual-app-browser-smoke.js'
    ],
    'education-navigation-browser': [
        'tests/browser/education-navigation-actual-app-browser-smoke.js'
    ],
    'education-group-submit-browser': [
        'tests/browser/education-group-submit-actual-app-browser-smoke.js'
    ],
    'education-modal-browser': [
        'tests/browser/education-modal-actual-app-browser-smoke.js'
    ],
    'catalog-sale': [
        'tests/integration/catalog-sale-migrations.integration.test.js'
    ],
    'catalog-sale-local-qa': [
        'tests/integration/catalog-sale-local-provider.integration.test.js'
    ],
    'vitalina-test-cashier': [
        'tests/integration/catalog-sale-vitalina-local-provider.integration.test.js'
    ],
    'my-day': [
        'tests/integration/my-day-park.integration.test.js',
        'tests/integration/telegram-crm-fullstack.integration.test.js',
        'tests/integration/task-reminder-sound.integration.test.js',
        'tests/integration/event-chat-backfill.integration.test.js',
        'tests/integration/chat-mention-ladder.integration.test.js',
        'tests/integration/chat-event-cards.integration.test.js',
        'tests/integration/chat-personal-cards.integration.test.js',
        'tests/integration/chat-record-cards.integration.test.js',
        'tests/integration/chat-daily-cards.integration.test.js',
        'tests/integration/repair-metric.integration.test.js',
        'tests/integration/schedule-wishes.integration.test.js',
        'tests/integration/dashboard-pages.integration.test.js',
        'tests/integration/dashboard-money.integration.test.js',
        'tests/integration/chat-albums.integration.test.js',
        'tests/integration/chat-multi-actions.integration.test.js',
        'tests/integration/chat-quiet-automatic.integration.test.js',
        'tests/integration/chat-global-search.integration.test.js',
        'tests/integration/booking-chat-notes.integration.test.js',
        'tests/integration/agent-work-gateway.integration.test.js',
        'tests/integration/agent-work-purchases.integration.test.js',
        'tests/integration/agent-work-safety.integration.test.js',
        'tests/integration/agent-work-schedule.integration.test.js',
        'tests/integration/agent-work.integration.test.js',
        // Booking tasks share this CI step: the booking-task-rules mode is not run in CI.
        'tests/integration/location-rounds.integration.test.js',
        'tests/integration/location-rounds-test-mode.integration.test.js',
        'tests/integration/booking-number-counter.integration.test.js',
        'tests/integration/booking-task-rules-postgres.integration.test.js',
        'tests/integration/booking-confirmed-tasks.integration.test.js',
        'tests/integration/graduation-quotes.integration.test.js',
        'tests/integration/graduation-roster.integration.test.js',
        'tests/integration/graduation-booking.integration.test.js',
        'tests/integration/graduation-booking-number.integration.test.js',
        'tests/integration/graduation-group.integration.test.js',
        'tests/integration/booking-shift-owner-postgres.integration.test.js',
        'tests/integration/task-outcomes-postgres.integration.test.js',
        'tests/integration/task-outcome-chat-postgres.integration.test.js',
        'tests/integration/task-created-once.integration.test.js',
        'tests/integration/staff-pay-visibility.integration.test.js',
        // A saved banquet shares this CI step: the banquet-save mode is not run in CI.
        'tests/integration/banquet-save-keeps-parts.integration.test.js',
        'tests/integration/agreed-price.integration.test.js',
        'tests/integration/hidden-sums-answers.integration.test.js',
        'tests/integration/hidden-price-save.integration.test.js',
        'tests/integration/menu-portions.integration.test.js',
        'tests/integration/automatic-task-repairs-postgres.integration.test.js',
        'tests/integration/recurring-task-recovery.integration.test.js'
    ],
    'location-rounds': [
        'tests/integration/location-rounds.integration.test.js',
        'tests/integration/location-rounds-test-mode.integration.test.js'
    ],
    'location-rounds-browser': ['tests/browser/location-rounds-actual-app.js'],
    'chat-mention-ladder': ['tests/integration/chat-mention-ladder.integration.test.js'],
    'chat-personal': ['tests/integration/chat-personal-cards.integration.test.js'],
    'dashboard-pages': ['tests/integration/dashboard-pages.integration.test.js', 'tests/integration/dashboard-money.integration.test.js'],
    'dashboard-money': ['tests/integration/dashboard-money.integration.test.js'],
    'dashboard-puzzle-browser': ['tests/browser/dashboard-puzzle-actual-app.js'],
    'schedule-wishes': ['tests/integration/schedule-wishes.integration.test.js'],
    'park-procurement-access': ['tests/integration/park-procurement-access.integration.test.js'],
    suppliers: ['tests/integration/suppliers.integration.test.js', 'tests/integration/supplier-offers.integration.test.js',
        'tests/integration/procurement-orders.integration.test.js', 'tests/integration/procurement-notices.integration.test.js', 'tests/integration/low-stock-needs.integration.test.js', 'tests/integration/supplier-agent-actions.integration.test.js', 'tests/integration/procurement-company-borders.integration.test.js',
        'tests/integration/supplier-chat.integration.test.js', 'tests/integration/procurement-partial-receipts.integration.test.js'],
    'supplier-offers': ['tests/integration/supplier-offers.integration.test.js'],
    'procurement-orders': ['tests/integration/procurement-orders.integration.test.js'],
    'low-stock-needs': ['tests/integration/low-stock-needs.integration.test.js'],
    'procurement-notices': ['tests/integration/procurement-notices.integration.test.js'],
    'supplier-agent-actions': ['tests/integration/supplier-agent-actions.integration.test.js'],
    'supplier-chat': ['tests/integration/supplier-chat.integration.test.js'],
    'procurement-receipts': ['tests/integration/procurement-partial-receipts.integration.test.js'],
    'procurement-borders': ['tests/integration/procurement-company-borders.integration.test.js'],
    'suppliers-browser': ['tests/browser/suppliers-actual-app.js'],
    'procurement-browser': ['tests/browser/procurement-actual-app.js'],
    'supplier-chat-browser': ['tests/browser/supplier-chat-actual-app.js'],
    'schedule-wishes-browser': ['tests/browser/schedule-wishes-actual-app.js'],
    'repair-metric': ['tests/integration/repair-metric.integration.test.js'],
    'chat-daily': ['tests/integration/chat-daily-cards.integration.test.js'],
    'chat-daily-browser': ['tests/browser/chat-daily-cards-actual-app.js'],
    'chat-personal-browser': ['tests/browser/chat-personal-cards-actual-app.js'],
    'chat-cards': ['tests/integration/chat-event-cards.integration.test.js', 'tests/integration/chat-record-cards.integration.test.js',
        'tests/integration/chat-event-finish.integration.test.js', 'tests/integration/chat-rule-seeds.integration.test.js'],
    'chat-cards-browser': ['tests/browser/chat-event-cards-actual-app.js', 'tests/browser/chat-record-cards-actual-app.js', 'tests/browser/chat-event-finish-actual-app.js'],
    'booking-chat-notes': ['tests/integration/booking-chat-notes.integration.test.js'],
    'booking-chat-notes-browser': ['tests/browser/booking-chat-notes-actual-app.js'],
    'chat-albums': ['tests/integration/chat-albums.integration.test.js'],
    'chat-multi-actions': ['tests/integration/chat-multi-actions.integration.test.js'],
    'chat-quiet-automatic': ['tests/integration/chat-quiet-automatic.integration.test.js'],
    'chat-global-search': ['tests/integration/chat-global-search.integration.test.js'],
    'chat-side-browser': ['tests/browser/chat-side-actual-app.js'],
    'chat-global-search-browser': ['tests/browser/chat-global-search-actual-app.js'],
    'chat-quiet-automatic-browser': ['tests/browser/chat-quiet-automatic-actual-app.js'],
    'chat-multi-actions-browser': ['tests/browser/chat-multi-actions-actual-app.js'],
    'chat-albums-browser': ['tests/browser/chat-albums-actual-app.js'],
    'agent-work': ['tests/integration/agent-work-gateway.integration.test.js', 'tests/integration/agent-work-purchases.integration.test.js', 'tests/integration/agent-work-safety.integration.test.js',
        'tests/integration/agent-work-schedule.integration.test.js', 'tests/integration/agent-work.integration.test.js'],
    'agent-work-browser': ['tests/browser/agent-work-actual-app.js'],
    'chat-parallel': ['tests/integration/chat-parallel-messages.test.js'],
    'chat-guests': ['tests/integration/event-guest-chat.integration.test.js'],
    'chat-guests-browser': ['tests/browser/event-guest-chat-actual-app.js'],
    'event-chat': ['tests/integration/event-chat-backfill.integration.test.js'],
    'my-day-full-edition': ['tests/integration/my-day-postgres.integration.test.js'],
    'my-day-park': ['tests/integration/my-day-park.integration.test.js'],
    'my-day-park-browser': ['tests/browser/my-day-park-actual-app-smoke.js'],
    'task-reminder-sound': ['tests/integration/task-reminder-sound.integration.test.js'],
    'task-cleanup-replay': ['tests/integration/task-cleanup-replay.integration.test.js'],
    'my-day-task-center-browser': ['tests/browser/my-day-task-center-browser-smoke.js'],
    'my-day-browser': ['tests/browser/my-day-park-actual-app-smoke.js', 'tests/browser/dashboard-puzzle-actual-app.js'],
    'my-day-task-audit-browser': ['tests/browser/my-day-task-center-browser-smoke.js'],
    'my-day-task-kpi-browser': ['tests/browser/my-day-park-actual-app-smoke.js'],
    'my-day-full-edition-browser': ['tests/browser/my-day-actual-app-browser-smoke.js'],
    'hr-reminders-browser': [
        'tests/browser/hr-reminders-actual-app-browser-smoke.js'
    ],
    'omni-links': [
        'tests/integration/lead-conversation-links-postgres.test.js',
        'tests/integration/customer-booking-metrics-postgres.test.js',
        'tests/integration/customer-birthday-segments-postgres.test.js',
        'tests/integration/customer-lead-business-isolation-postgres.test.js',
        'tests/integration/children-review.integration.test.js',
        'tests/integration/birthday-calls.integration.test.js',
        'tests/integration/customer-merge-preview-postgres.test.js',
        'tests/integration/customer-child-duplicates-postgres.test.js',
        'tests/integration/telegram-lead-capture-postgres.test.js',
        'tests/integration/customer-data-quality-postgres.test.js'
    ],
    'birthday-calls': [
        'tests/integration/children-review.integration.test.js',
        'tests/integration/birthday-calls.integration.test.js'
    ],
    'customer-data': [
        'tests/integration/customer-data-quality-postgres.test.js'
    ],
    'child-duplicates': ['tests/integration/customer-child-duplicates-postgres.test.js'],
    'customer-birthdays': [
        'tests/integration/customer-birthday-segments-postgres.test.js'
    ],
    'omni-links-browser': [
        'tests/browser/omni-lead-links-actual-app-browser-smoke.js'
    ],
    'park-manager-browser': [
        'tests/browser/park-manager-actual-app-browser-smoke.js'
    ],
    'staff-excel-import': ['tests/integration/staff-excel-import.integration.test.js'],
    'hr-staff-account': ['tests/integration/staff-account-boundary.integration.test.js'],
    'password-form-qa': ['tests/integration/password-form-qa.integration.test.js'],
    'hr-fixture-qa': ['tests/integration/hr-fixture-qa.integration.test.js'],
    'hr-resources': ['tests/integration/hr-staff-resources.integration.test.js'],
    'hr-staff-browser': [
        'tests/browser/hr-staff-creation-browser-smoke.js'
    ],
    'redirect-auth': [
        'tests/browser/redirect-auth-postgres-browser-smoke.js'
    ],
    'redirect-upgrade': [
        'tests/browser/redirect-old-tab-upgrade-browser-smoke.js'
    ],
    'cashier-smoke': [
        'tests/integration/checkbox-park-cashier-smoke.integration.test.js'
    ],
    'checkbox-config': [
        'tests/integration/checkbox-park-config.integration.test.js'
    ],
    'checkbox-x-report': [
        'tests/integration/checkbox-x-report-lifecycle.integration.test.js'
    ],
    'checkbox-ui-real': [
        'tests/browser/checkbox-cashier-real-routes-browser-smoke.js'
    ],
    'checkbox-ui-testmode-preflight': [
        'tests/browser/checkbox-cashier-real-testmode-browser-smoke.js'
    ],
    'checkbox-ui-testmode': [
        'tests/browser/checkbox-cashier-real-testmode-browser-smoke.js'
    ],
    'checkbox-ui-testmode-card-recovery': [
        'tests/browser/checkbox-cashier-real-testmode-browser-smoke.js'
    ],
    'checkbox-ui-testmode-final-card-close': [
        'tests/browser/checkbox-cashier-real-testmode-browser-smoke.js'
    ],
    onboarding: [
        'tests/integration/fresh-db-startup.integration.test.js',
        'tests/integration/hr-onboarding-hire.integration.test.js',
        'tests/integration/account-onboarding.integration.test.js'
    ],
    backfill: ['tests/integration/hr-legacy-hire-backfill.integration.test.js'],
    'upload-backfill': ['tests/integration/legacy-upload-backfill.integration.test.js'],
    freelance: ['tests/integration/freelance-shift-blocks.integration.test.js', 'tests/integration/schedule-clear.integration.test.js', 'tests/browser/freelance-shift-actual-app.js'],
    fullstack: ['tests/integration/staff-account-boundary.integration.test.js', 'tests/integration/hr-fixture-qa.integration.test.js',
        'tests/integration/freelance-shift-blocks.integration.test.js',
        'tests/integration/schedule-clear.integration.test.js',
        'tests/browser/hr-staff-creation-browser-smoke.js',
        'tests/browser/hr-onboarding-fullstack-browser-smoke.js', 'tests/browser/hr-pay-actual-app-browser-smoke.js',
        'tests/browser/payroll-profiles-configurable-rules-actual-browser.js',
        'tests/browser/hr-attendance-ocr-actual-app-browser-smoke.js', 'tests/browser/finance-money-actual-app-browser-smoke.js',
        'tests/browser/freelance-shift-actual-app.js', HR_TIME_CORRECTION_BROWSER,
        'tests/integration/profile-employee-cabinet.integration.test.js'],
    qa: [
        'tests/integration/live-multi-segment-qa.integration.test.js',
        'tests/integration/live-multi-segment-runner.integration.test.js'
    ]
};

function usage() {
    return `Usage: node scripts/run-isolated-postgres-tests.js <${[...Object.keys(MODES), 'all'].join('|')}>`;
}

function isCheckboxPaymentAcceptanceEnabledForParent(value) {
    return /^(1|true)$/i.test(String(value || '').trim());
}

function createPool(testDb) {
    return new Pool({
        connectionString: testDb.url.toString(),
        ssl: testDb.isLocal ? false : { rejectUnauthorized: false },
        max: 4,
        connectionTimeoutMillis: 10_000
    });
}

async function acquireIsolatedDatabaseLock(testDb, {
    poolFactory = createPool,
    write = message => process.stdout.write(message)
} = {}) {
    const lockPool = poolFactory(testDb);
    let lockClient = null;
    const lockParams = [ISOLATED_DATABASE_LOCK_NAMESPACE];
    const acquireSql = 'SELECT pg_advisory_lock(hashtext($1), hashtext(current_database()))';
    const releaseSql = 'SELECT pg_advisory_unlock(hashtext($1), hashtext(current_database()))';
    const safeTarget = `${testDb.hostname}/${testDb.databaseName}`;

    try {
        lockClient = await lockPool.connect();
        write(`[isolated-db] Waiting for exclusive disposable database lock: ${safeTarget}\n`);
        await lockClient.query(acquireSql, lockParams);
        write(`[isolated-db] Acquired exclusive disposable database lock: ${safeTarget}\n`);
    } catch (error) {
        if (lockClient) lockClient.release();
        await lockPool.end().catch(() => {});
        throw error;
    }

    let released = false;
    return {
        async release() {
            if (released) return;
            released = true;
            try {
                await lockClient.query(releaseSql, lockParams);
            } finally {
                lockClient.release();
                await lockPool.end();
            }
        }
    };
}

const DROP_BATCH = 50;

async function resetPublicSchema(testDb) {
    const pool = createPool(testDb);
    try {
        // One DROP of the whole schema locks every table, index and sequence at once and outgrows the lock
        // table of a default PostgreSQL ("out of shared memory"). Each batch here is its own transaction.
        const { rows } = await pool.query("SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname = 'public'");
        for (let from = 0; from < rows.length; from += DROP_BATCH) {
            await pool.query(`DROP TABLE IF EXISTS ${rows.slice(from, from + DROP_BATCH).map(row => row.name).join(', ')} CASCADE`);
        }
        await pool.query('DROP SCHEMA IF EXISTS public CASCADE');
        await pool.query('CREATE SCHEMA public');
        await pool.query('GRANT ALL ON SCHEMA public TO PUBLIC');
    } finally {
        await pool.end();
    }
}

async function assertNoPreservedCheckboxMutationState(testDb, {
    poolFactory = createPool
} = {}) {
    const tableNames = [
        'payment_orders',
        'fiscal_operations',
        'payment_outbox_jobs',
        'fiscal_shifts'
    ];
    const pool = poolFactory(testDb);
    try {
        const preserved = [];
        for (const tableName of tableNames) {
            const exists = await pool.query('SELECT to_regclass($1)::text AS table_name', [`public.${tableName}`]);
            if (!exists.rows[0]?.table_name) continue;
            const count = await pool.query(`SELECT COUNT(*)::int AS count FROM ${tableName}`);
            if (count.rows[0].count > 0) preserved.push({ tableName, count: count.rows[0].count });
        }
        if (preserved.length) {
            const summary = preserved.map(item => `${item.tableName}=${item.count}`).join(', ');
            throw new Error(
                `Preserved Checkbox mutation state exists (${summary}). `
                + 'Automatic reset/retry is forbidden; inspect and recover the existing UUIDs first.'
            );
        }
    } finally {
        await pool.end();
    }
}

async function assertExactCheckboxFinalDraftState(testDb) {
    const pool = createPool(testDb);
    try {
        const result = await pool.query(`
            SELECT
                (SELECT COUNT(*)::int FROM payment_orders) AS orders,
                (SELECT COUNT(*)::int FROM payment_orders
                  WHERE status = 'draft' AND payment_status = 'unpaid'
                    AND payment_method = 'card_terminal'
                    AND sealed_at IS NULL AND cancelled_at IS NULL) AS resumable_drafts,
                (SELECT COUNT(*)::int FROM payment_attempts) AS attempts,
                (SELECT COUNT(*)::int FROM payment_allocations) AS allocations,
                (SELECT COUNT(*)::int FROM fiscal_operations) AS operations,
                (SELECT COUNT(*)::int FROM fiscal_receipts) AS receipts,
                (SELECT COUNT(*)::int FROM payment_outbox_jobs) AS jobs,
                (SELECT COUNT(*)::int FROM fiscal_shifts) AS shifts
        `);
        const expected = {
            orders: 1,
            resumable_drafts: 1,
            attempts: 0,
            allocations: 0,
            operations: 0,
            receipts: 0,
            jobs: 0,
            shifts: 0
        };
        if (JSON.stringify(result.rows[0]) !== JSON.stringify(expected)) {
            throw new Error('Disposable PostgreSQL is not in the exact one-card-draft pre-mutation state');
        }
    } finally {
        await pool.end();
    }
}

async function assertExactCheckboxCardRecoveryState(testDb) {
    const pool = createPool(testDb);
    try {
        const result = await pool.query(`
            SELECT
                (SELECT COUNT(*)::int FROM payment_orders) AS orders,
                (SELECT COUNT(*)::int FROM payment_orders WHERE payment_method = 'cash') AS cash_orders,
                (SELECT COUNT(*)::int FROM payment_orders WHERE payment_method = 'card_terminal') AS card_orders,
                (SELECT COUNT(*)::int FROM payment_orders
                  WHERE status = 'payment_recorded' AND payment_status = 'confirmed'
                    AND fiscal_status = 'fiscalized' AND sealed_at IS NOT NULL) AS completed_orders,
                (SELECT COUNT(*)::int FROM fiscal_operations) AS operations,
                (SELECT COUNT(*)::int FROM fiscal_operations WHERE operation_type = 'sale') AS sale_operations,
                (SELECT COUNT(*)::int FROM fiscal_operations WHERE operation_type = 'shift_open') AS shift_open_operations,
                (SELECT COUNT(*)::int FROM fiscal_operations WHERE operation_type = 'shift_close') AS shift_close_operations,
                (SELECT COUNT(*)::int FROM fiscal_receipts) AS receipts,
                (SELECT COUNT(*)::int FROM fiscal_receipts
                  WHERE receipt_type = 'sale' AND status = 'fiscalized') AS fiscalized_sale_receipts,
                (SELECT COUNT(*)::int FROM payment_outbox_jobs) AS jobs,
                (SELECT COUNT(*)::int FROM payment_outbox_jobs WHERE status = 'succeeded') AS succeeded_jobs,
                (SELECT COUNT(*)::int FROM payment_outbox_jobs WHERE job_type = 'receipt_sell') AS sell_jobs,
                (SELECT COUNT(*)::int FROM payment_outbox_jobs WHERE job_type = 'shift_open') AS shift_open_jobs,
                (SELECT COUNT(*)::int FROM payment_outbox_jobs WHERE job_type = 'shift_close') AS shift_close_jobs,
                (SELECT COUNT(*)::int FROM payment_attempts) AS attempts,
                (SELECT COUNT(*)::int FROM payment_allocations) AS allocations,
                (SELECT COUNT(*)::int FROM payment_refunds) AS refunds,
                (SELECT COUNT(*)::int FROM fiscal_shifts) AS shifts,
                (SELECT COUNT(*)::int FROM fiscal_shifts
                  WHERE status = 'closed' AND lifecycle_stage = 'CLOSED'
                    AND provider_shift_id IS NOT NULL) AS closed_shifts,
                (SELECT COUNT(*)::int FROM payment_orders
                  WHERE payment_status = 'confirmed' AND fiscal_status <> 'fiscalized') AS unresolved_orders,
                (SELECT COUNT(*)::int FROM payment_outbox_jobs WHERE status <> 'succeeded') AS unresolved_jobs
        `);
        const expected = {
            orders: 1,
            cash_orders: 1,
            card_orders: 0,
            completed_orders: 1,
            operations: 2,
            sale_operations: 1,
            shift_open_operations: 1,
            shift_close_operations: 0,
            receipts: 1,
            fiscalized_sale_receipts: 1,
            jobs: 2,
            succeeded_jobs: 2,
            sell_jobs: 1,
            shift_open_jobs: 1,
            shift_close_jobs: 0,
            attempts: 1,
            allocations: 1,
            refunds: 0,
            shifts: 1,
            closed_shifts: 1,
            unresolved_orders: 0,
            unresolved_jobs: 0
        };
        if (JSON.stringify(result.rows[0]) !== JSON.stringify(expected)) {
            throw new Error('Disposable PostgreSQL does not match the exact one-cash/closed-shift card-recovery baseline');
        }
    } finally {
        await pool.end();
    }
}

async function verifyAllMigrationsApplied(testDb) {
    const expected = fs.readdirSync(path.join(ROOT, 'db', 'migrations'))
        .filter(file => file.endsWith('.sql'))
        .map(file => file.slice(0, -4));
    const pool = createPool(testDb);
    try {
        const result = await pool.query('SELECT version FROM schema_migrations');
        const applied = new Set(result.rows.map(row => row.version));
        const missing = expected.filter(version => !applied.has(version));
        return missing;
    } finally {
        await pool.end();
    }
}

async function loadMigrationLedger(testDb) {
    const pool = createPool(testDb);
    try {
        const result = await pool.query(
            `SELECT version, applied_at::text AS applied_at
             FROM schema_migrations
             ORDER BY version`
        );
        return result.rows;
    } finally {
        await pool.end();
    }
}

async function reservePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const port = server.address().port;
            server.close(error => error ? reject(error) : resolve(port));
        });
    });
}

function buildServerEnvironment(testDb, port, credentials) {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
        if (key.startsWith('RAILWAY_')
            || /(TOKEN|SECRET|API[_-]?KEY|WEBHOOK|SMTP|SENDGRID|TWILIO|STRIPE|OPENAI|ANTHROPIC|GEMINI|PINATA|CLOUDINARY|S3_|AWS_|OMNI|TELEGRAM|REPORT_BOT|KLESHNYA)/i.test(key)) {
            delete env[key];
        }
    }

    Object.assign(env, {
        NODE_ENV: 'test',
        PORT: String(port),
        LOG_LEVEL: 'warn',
        JWT_SECRET: crypto.randomBytes(64).toString('hex'),
        BOOTSTRAP_CREATOR_USERNAME: credentials.username,
        BOOTSTRAP_CREATOR_PASSWORD: credentials.password,
        BOOTSTRAP_CREATOR_NAME: 'Isolated DB Test Creator',
        RAILWAY_PUBLIC_DOMAIN: '',
        RAILWAY_ENVIRONMENT: '',
        RAILWAY_PROJECT_ID: '',
        RAILWAY_SERVICE_ID: '',
        TELEGRAM_BOT_TOKEN: '',
        TELEGRAM_DEFAULT_CHAT_ID: '',
        REPORT_BOT_TOKEN: '',
        KLESHNYA_WEBHOOK_SECRET: '',
        HERMES_API_KEY: 'isolated-telegram-crm-fixture-only',
        RATE_LIMIT_MAX: '10000',
        LOGIN_RATE_LIMIT_MAX: '1000'
    });

    if (testDb.isLocal) {
        env.DATABASE_URL = '';
        env.PGHOST = testDb.url.searchParams.get('host') || testDb.hostname;
        env.PGPORT = testDb.url.port || '5432';
        env.PGDATABASE = testDb.databaseName;
        env.PGUSER = decodeURIComponent(testDb.url.username || '');
        env.PGPASSWORD = decodeURIComponent(testDb.url.password || '');
        env.PGSSLMODE = 'disable';
    } else {
        env.DATABASE_URL = testDb.url.toString();
        delete env.PGHOST;
        delete env.PGPORT;
        delete env.PGDATABASE;
        delete env.PGUSER;
        delete env.PGPASSWORD;
    }
    return env;
}

function appendOutput(buffer, chunk) {
    const rendered = String(chunk);
    const dbErrors = rendered.split(/\r?\n/).filter(line => (
        /\[Migrate\] Migration failed:/.test(line)
        || /column "updated_at" of relation "leads" does not exist/.test(line)
        || /relation "procurement_(?:items|lists)" does not exist/.test(line)
    ));
    buffer.dbErrors.push(...dbErrors);
    const lines = `${buffer.text}${rendered}`.split(/\r?\n/);
    buffer.text = lines.slice(-80).join('\n');
}

async function waitForServer(baseUrl, child, output, getSpawnError) {
    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    while (Date.now() < deadline) {
        const spawnError = getSpawnError?.();
        if (spawnError) throw new Error(`Could not start isolated server: ${spawnError.message}`);
        if (child.exitCode !== null) {
            throw new Error(`Isolated server exited during startup (${child.exitCode})\n${output.text}`);
        }
        try {
            const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2_000) });
            if (response.ok) return;
        } catch {
            // Server is still applying initialization/migrations.
        }
        await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
    }
    throw new Error(`Isolated server did not become healthy in ${STARTUP_TIMEOUT_MS}ms\n${output.text}`);
}

async function stopServer(child) {
    if (!child) return;
    if (child.exitCode !== null) return;
    // `close` is emitted after the process exits and its stdio streams close.
    // Waiting for it keeps a restarted suite from mixing late output from the
    // previous server process into the next startup diagnostics.
    const closed = new Promise(resolve => child.once('close', resolve));
    child.kill('SIGTERM');
    let timeoutId;
    const timeout = new Promise(resolve => {
        timeoutId = setTimeout(() => resolve('timeout'), SHUTDOWN_TIMEOUT_MS);
    });
    const outcome = await Promise.race([closed, timeout]);
    clearTimeout(timeoutId);
    if (outcome === 'timeout' && child.exitCode === null) {
        child.kill('SIGKILL');
        await closed;
    }
}

async function runNodeProcess(testFile, args, env) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const child = spawn(process.execPath, args, {
            cwd: ROOT,
            env,
            stdio: 'inherit',
            windowsHide: true
        });
        const timeout = setTimeout(() => {
            if (settled) return;
            settled = true;
            child.kill('SIGKILL');
            reject(new Error(`${testFile} exceeded isolated test timeout ${TEST_TIMEOUT_MS}ms`));
        }, TEST_TIMEOUT_MS);
        child.once('error', error => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            reject(error);
        });
        child.once('exit', (code, signal) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            if (code === 0) return resolve();
            reject(new Error(`${testFile} failed (${signal || `exit ${code}`})`));
        });
    });
}

async function runNodeTest(testFile, env) {
    const args = ['--test', '--test-concurrency=1'];
    if (env.ISOLATED_TEST_NAME_PATTERN) {
        args.push('--test-name-pattern', env.ISOLATED_TEST_NAME_PATTERN);
    }
    args.push(testFile);
    return runNodeProcess(testFile, args, env);
}

async function runBrowserScript(testFile, env) {
    return runNodeProcess(testFile, [testFile], env);
}

function runsAgainstDatabaseOnly(testFile) {
    return testFile.includes('checkbox-park-cashier-smoke.integration')
        || testFile.includes('checkbox-park-config.integration')
        || testFile.includes('checkbox-x-report-lifecycle.integration')
        || testFile.includes('lead-conversation-links-postgres.test')
        || testFile.includes('costing-management-postgres.test')
        || testFile.includes('customer-birthday-segments-postgres.test')
        || testFile.includes('customer-merge-preview-postgres.test')
        || testFile.includes('customer-data-quality-postgres.test')
        || testFile.includes('clean-install-postgres.test')
        || testFile.includes('legacy-upload-backfill.integration')
        // Beside a live app its minute job could take the work these tests put in the queue.
        || /agent-work-(gateway|purchases|safety|schedule)\.integration/.test(testFile);
}

function assertLocalManualMoneyDatabase(testDb) {
    // Validate the effective pg target without connecting: URL query parameters can
    // override the hostname that the general disposable-URL check has inspected.
    const parameters = new Client({ connectionString: testDb.url.toString() }).connectionParameters;
    const hostname = String(parameters.host || '').replace(/^\[|\]$/g, '').toLowerCase();
    if (!testDb.isLocal || !['localhost', '127.0.0.1', '::1'].includes(hostname)
        || parameters.database !== testDb.databaseName) {
        throw new Error('Manual finance QA requires an effective loopback disposable PostgreSQL target');
    }
}

async function runSuite(testDb, testFile, suiteMode) {
    const freelanceBrowser = testFile === 'tests/browser/freelance-shift-actual-app.js';
    const freelanceIntegration = testFile === 'tests/integration/freelance-shift-blocks.integration.test.js'
        || testFile === 'tests/integration/schedule-clear.integration.test.js';
    if (suiteMode === 'lead-booking-browser'
        || testFile.includes('finance-money-movements.integration.test.js')
        || testFile.includes('finance-money-qa.integration.test.js')
        || testFile.includes('finance-qa-report-scope.test.js')
        || testFile.includes('finance-money-actual-app-browser-smoke.js')
        || freelanceBrowser || freelanceIntegration) {
        assertLocalManualMoneyDatabase(testDb);
    }
    const port = await reservePort();
    const vitalinaTestCashier = testFile.includes('catalog-sale-vitalina-local-provider.integration');
    const catalogSaleLocalQa = testFile.includes('catalog-sale-local-provider.integration') || vitalinaTestCashier;
    const checkboxBrowserMockPort = (testFile.includes('checkbox-cashier-real-routes-browser-smoke') || catalogSaleLocalQa) ? await reservePort() : null;
    const myDayOpenAiMockPort = (testFile.includes('my-day-postgres.integration') || testFile.includes('my-day-actual-app-browser-smoke')) ? await reservePort() : null;
    const baseUrl = `http://127.0.0.1:${port}`;
    assertSafeIsolatedTestUrl(baseUrl);
    const credentials = {
        username: `codex_db_test_${process.pid}_${crypto.randomBytes(3).toString('hex')}`,
        password: crypto.randomBytes(24).toString('base64url')
    };
    const serverEnv = buildServerEnvironment(testDb, port, credentials);
    if (suiteMode === 'frontline-pilot-isolation') {
        const target = /^frontline_pilot_([a-f0-9]{12})_test$/.exec(testDb.databaseName);
        if (!target || !testDb.isLocal) throw new Error('Use a dedicated frontline_pilot_<12 hex digits>_test database');
        Object.assign(serverEnv, {
            FRONTLINE_PILOT_MODE: 'local', FRONTLINE_PILOT_TARGET_ID: target[1], FRONTLINE_PILOT_ORIGIN: baseUrl,
            BACKUP_OUTBOUND_HOLD: 'true', PAYMENT_OUTBOX_WAKEUP_DISABLED: 'true', TEST_MODE: 'true'
        });
    }
    const taskKpiBrowser = suiteMode === 'my-day-task-kpi-browser' || (suiteMode === 'my-day-browser' && process.env.MY_DAY_TASK_KPI_ONLY === '1');
    const originalNodeOptions = serverEnv.NODE_OPTIONS || '';
    if (taskKpiBrowser) {
        serverEnv.NODE_OPTIONS = [originalNodeOptions, '--require=./tests/helpers/my-day-task-kpi-clock.js'].join(' ').trim();
    }
    // The Telegram bot is switched off on the site (services/telegramWork.js); these suites cover it switched on.
    if (['telegram-crm-fullstack', 'company-records-isolation', 'booking-confirmed-tasks']
        .some(name => testFile.includes(`${name}.integration`))) serverEnv.TELEGRAM_WORK = 'on';
    const telegramCrmFixture = testFile === 'tests/integration/telegram-crm-fullstack.integration.test.js';
    if (telegramCrmFixture) {
        if (!testDb.isLocal) throw new Error('Telegram CRM fixtures require disposable loopback PostgreSQL');
        serverEnv.NODE_OPTIONS = [serverEnv.NODE_OPTIONS || '', '--require=./tests/helpers/telegram-crm-loopback.cjs'].join(' ').trim();
    }
    if (testFile.includes('hr-fixture-qa.integration')) {
        serverEnv.RELEASE_DEPLOY_COMMIT = 'a'.repeat(40);
        serverEnv.RELEASE_DEPLOY_BRANCH = 'codex/isolated-hr-fixture-qa';
    }
    if (testFile.includes('hr-attendance-ocr-actual-app-browser-smoke')) {
        assertLocalManualMoneyDatabase(testDb);
        Object.assign(serverEnv, {
            CRM_ATTENDANCE_OCR_ENABLED: 'true', CRM_ATTENDANCE_UPLOAD_LINKS_ENABLED:'true', CRM_ATTENDANCE_OCR_MODEL: 'gemini-3-8-flash-openai', KIE_API_KEY: 'synthetic-key',
            RUN_CRM_ATTENDANCE_ACTUAL_APP: 'true', REQUIRE_ISOLATED_TEST_TARGET: 'true', ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER: 'true',
            ...(suiteMode === 'fullstack' ? { CRM_ATTENDANCE_BROWSER_OUTPUT: path.join(ROOT, 'output/playwright/hr-pay-actual-app/attendance-ocr') } : {}),
            NODE_OPTIONS: [serverEnv.NODE_OPTIONS || '', '--require=./tests/helpers/attendance-ocr-provider-shim.js'].join(' ').trim()
        });
    }
    const educationSeriesDirect = (suiteMode === 'education-series' || suiteMode === 'education-series-acceptance')
        && MODES[suiteMode].includes(testFile);
    const educationSeriesCi = suiteMode === 'education-close-series'
        && testFile === 'tests/browser/education-close-pg-wrapper.js'
        && process.env.EDU_CLOSE_PG_FILE === 'tests/integration/education-series.integration.test.js';
    if (educationSeriesDirect || educationSeriesCi) {
        serverEnv.TZ = 'UTC';
        serverEnv.EDUCATION_SERIES_TEST_NOW = '2026-10-13T10:00:00.000Z';
        // The CI wrapper inherits a report-only clock; series app/tests need one shared clock.
        const nodeOptions = (serverEnv.NODE_OPTIONS || '').replace(
            /(?:^|\s)--require=(?:"[^"]*education-ready-report-clock\.js"|[^\s"]*education-ready-report-clock\.js)(?=\s|$)/g,
            ' '
        ).trim();
        serverEnv.NODE_OPTIONS = [
            nodeOptions,
            '--require=./tests/helpers/education-series-test-clock.js'
        ].filter(Boolean).join(' ');
    }
    if (testFile.includes('finance-money-movements.integration.test.js')
        || testFile.includes('finance-money-qa.integration.test.js')
        || testFile.includes('finance-qa-report-scope.test.js')
        || testFile.includes('finance-money-actual-app-browser-smoke.js')) {
        serverEnv.REQUIRE_ISOLATED_TEST_TARGET = 'true';
        serverEnv.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER = 'true';
        serverEnv.PAYMENT_OUTBOX_WAKEUP_DISABLED = 'true';
        serverEnv.BACKUP_OUTBOUND_HOLD = 'true';
    }
    delete serverEnv.PAYROLL_INSTALLMENTS_ACTIVATION_MONTH;
    if (testFile.includes('payroll-')) {
        serverEnv.PAYROLL_INSTALLMENTS_ACTIVATION_MONTH = '2000-01';
    }
    if (testFile.includes('payroll-fullstack-settlement.integration')) {
        serverEnv.PAYROLL_FULLSTACK_TEST_NOW = '2026-09-15T12:00:00.000Z';
        serverEnv.NODE_OPTIONS = [
            serverEnv.NODE_OPTIONS || '',
            '--require=./tests/helpers/payroll-fullstack-test-clock.js'
        ].filter(Boolean).join(' ');
    }
    if (myDayOpenAiMockPort) {
        serverEnv.OPENAI_API_KEY = 'isolated-my-day-openai-mock-key';
        serverEnv.OPENAI_API_BASE_URL = `http://127.0.0.1:${myDayOpenAiMockPort}/v1`;
        serverEnv.MY_DAY_OPENAI_MOCK_PORT = String(myDayOpenAiMockPort);
        serverEnv.MY_DAY_CLASSIFICATION_TIMEOUT_MS = '250';
        serverEnv.TASK_AI_DRAFT_BUNDLE_ENABLED = 'true';
    }
    if (checkboxBrowserMockPort && !catalogSaleLocalQa) {
        const ref = 'PARK_MIDDLE_BROWSER';
        serverEnv.NODE_OPTIONS = [
            serverEnv.NODE_OPTIONS || '',
            '--require=./tests/helpers/checkbox-browser-fetch-shim.js'
        ].filter(Boolean).join(' ');
        serverEnv.REQUIRE_ISOLATED_TEST_TARGET = 'true';
        serverEnv.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER = 'true';
        serverEnv.CHECKBOX_INTEGRATION_ENABLED = 'true';
        serverEnv.CHECKBOX_ACCEPT_PAYMENTS_ENABLED = 'true';
        serverEnv.EVENTGENIX_CASHIER_PRO_ENABLED = 'false';
        serverEnv.CHECKBOX_EXPECT_IS_TEST = 'true';
        serverEnv.CHECKBOX_BROWSER_MOCK_PORT = String(checkboxBrowserMockPort);
        serverEnv.PAYMENT_OUTBOX_WAKEUP_DISABLED = 'true';
        serverEnv[`CHECKBOX_${ref}_BASE_URL`] = 'https://api.checkbox.ua';
        serverEnv[`CHECKBOX_${ref}_LOGIN`] = 'mock-login';
        serverEnv[`CHECKBOX_${ref}_PASSWORD`] = 'mock-password';
        serverEnv[`CHECKBOX_${ref}_LICENSE_KEY`] = 'mock-license';
        serverEnv[`CHECKBOX_${ref}_ACCESS_KEY`] = 'mock-access';
        serverEnv[`CHECKBOX_${ref}_DEVICE_ID`] = 'eventgenix-browser-smoke-device';
    }
    if (catalogSaleLocalQa) {
        const sharedRef = 'SHARED_TEST_LOCAL_QA';
        serverEnv.NODE_OPTIONS = [
            String(serverEnv.NODE_OPTIONS || '').replace(/--require=\.\/tests\/helpers\/checkbox-browser-fetch-shim\.js/g, '').trim(),
            '--require=./tests/helpers/checkbox-loopback-only-fetch-shim.js'
        ].filter(Boolean).join(' ');
        serverEnv.REQUIRE_ISOLATED_TEST_TARGET = 'true';
        serverEnv.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER = 'true';
        serverEnv.CHECKBOX_LOCAL_QA_MOCK_PORT = String(checkboxBrowserMockPort);
        serverEnv.CHECKBOX_INTEGRATION_ENABLED = 'true';
        serverEnv.CHECKBOX_ACCEPT_PAYMENTS_ENABLED = 'true';
        serverEnv.CHECKBOX_EXPECT_IS_TEST = 'true';
        serverEnv.CHECKBOX_WEBHOOK_ENABLED = 'false';
        serverEnv.EVENTGENIX_CASHIER_PRO_ENABLED = 'false';
        if (vitalinaTestCashier) {
            serverEnv.PARK_DAR_TEST_SERVICE_OUT_ENABLED = 'true';
            serverEnv.PARK_DAR_TEST_XZ_ENABLED = 'true';
        }
        serverEnv.PAYMENT_OUTBOX_WAKEUP_DISABLED = 'true';
        serverEnv.BACKUP_OUTBOUND_HOLD = 'true';
        const prefix = `CHECKBOX_${sharedRef}`;
        serverEnv[`${prefix}_BASE_URL`] = 'https://api.checkbox.ua';
        serverEnv[`${prefix}_LOGIN`] = 'local-qa-shared';
        serverEnv[`${prefix}_PASSWORD`] = 'local-qa-shared-password';
        serverEnv[`${prefix}_LICENSE_KEY`] = 'local-qa-shared-license';
        serverEnv[`${prefix}_ACCESS_KEY`] = 'local-qa-shared-access';
        serverEnv[`${prefix}_DEVICE_ID`] = 'local-qa-shared-device';
    }
    const realCheckboxTestMode = testFile.includes('checkbox-cashier-real-testmode-browser-smoke');
    if (realCheckboxTestMode) {
        const stage = suiteMode === 'checkbox-ui-testmode'
            ? 'mutations'
            : suiteMode === 'checkbox-ui-testmode-card-recovery'
                ? 'card_recovery'
                : suiteMode === 'checkbox-ui-testmode-final-card-close'
                    ? 'final_card_close'
                : 'preflight';
        serverEnv.NODE_ENV = 'test';
        serverEnv.BACKUP_OUTBOUND_HOLD = 'true';
        serverEnv.REQUIRE_ISOLATED_TEST_TARGET = 'true';
        serverEnv.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER = 'true';
        serverEnv.CHECKBOX_INTEGRATION_ENABLED = 'true';
        serverEnv.CHECKBOX_ACCEPT_PAYMENTS_ENABLED = stage === 'preflight' ? 'false' : 'true';
        serverEnv.CHECKBOX_WEBHOOK_ENABLED = 'false';
        serverEnv.EVENTGENIX_CASHIER_PRO_ENABLED = 'false';
        serverEnv.PAYMENT_OUTBOX_WAKEUP_DISABLED = 'true';
        serverEnv.CHECKBOX_FULLSTACK_TESTMODE_STAGE = stage;
        serverEnv.CHECKBOX_FULLSTACK_TESTMODE_CONFIG_FILE = String(process.env.CHECKBOX_FULLSTACK_TESTMODE_CONFIG_FILE || process.env.CHECKBOX_PILOT_CONFIG_FILE || '').trim();
    }
    if (testFile.includes('checkbox-park-cashier-smoke.integration')) {
        serverEnv.PARK_DAR_TEST_SERVICE_OUT_ENABLED = 'true';
    }
    if (suiteMode === 'lead-booking-browser') serverEnv.TZ = 'Europe/Kyiv';
    const testEnv = {
        ...serverEnv,
        ...(taskKpiBrowser ? { MY_DAY_TASK_KPI_ONLY: '1', NODE_OPTIONS: originalNodeOptions } : {}),
        ...(suiteMode === 'my-day-task-audit-browser' ? { MY_DAY_TASK_CENTER_AUDIT_ONLY: '1' } : {}),
        TEST_URL: baseUrl,
        TEST_USER: credentials.username,
        TEST_PASS: credentials.password,
        REQUIRE_ISOLATED_TEST_TARGET: 'true',
        ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER: 'true',
        ...(testFile.includes('profile-employee-cabinet') && suiteMode === 'fullstack'
            ? { HR_EMPLOYEE_SALARY_BROWSER_OUTPUT: path.join(ROOT, 'output/playwright/hr-pay-actual-app/employee-salary') } : {}),
        RUN_HR_DISPOSABLE_INTEGRATION: testFile.includes('hr-disposable') ? 'true' : 'false',
        RUN_HR_RESOURCE_INTEGRATION: testFile.includes('hr-staff-resources.integration') ? 'true' : 'false',
        RUN_SUBSTITUTION_ACTUAL_DB: testFile.includes('staff-substitution-actual-db') ? 'true' : 'false',
        RUN_PERMISSION_CAPABILITIES_INTEGRATION: testFile.includes('permission-capabilities') ? 'true' : 'false',
        RUN_ATTENDANCE_LOCK_INTEGRATION: testFile.includes('attendance-lock-concurrency') ? 'true' : 'false',
        RUN_HR_SCHEDULER_JOBS_INTEGRATION: testFile.includes('hr-scheduler-jobs') ? 'true' : 'false',
        RUN_ATTENDANCE_DATAFIX_INTEGRATION: testFile.includes('attendance-historical-grace-datafix') ? 'true' : 'false',
        RUN_HR_ATTENDANCE_COMPENSATION_INTEGRATION: testFile.includes('hr-attendance-compensation-snapshot') ? 'true' : 'false',
        RUN_ATTENDANCE_BACKUP_INTEGRATION: testFile.includes('attendance-backup-roundtrip') ? 'true' : 'false',
        RUN_FULL_BACKUP_RECOVERY_INTEGRATION: testFile.includes('full-backup-recovery') ? 'true' : 'false',
        RUN_BANQUET_PRODUCTION_RECOVERY_INTEGRATION: testFile.includes('banquet-production-recovery.integration') ? 'true' : 'false',
        RUN_PAYROLL_PROFILES_INTEGRATION: testFile.includes('payroll-profiles') ? 'true' : 'false',
        RUN_PAYROLL_SIMULTANEOUS_ADDITIONAL_INTEGRATION: testFile.includes('payroll-simultaneous-additional') ? 'true' : 'false',
        RUN_ZRS_PAYROLL_PERIOD_LOCK_INTEGRATION: testFile.includes('zrs-payroll-period-lock') ? 'true' : 'false',
        RUN_DEPREMIUM_INTEGRATION: testFile.includes('depremium') ? 'true' : 'false',
        RUN_PAYROLL_INSTALLMENTS_INTEGRATION: testFile.includes('payroll-installments') ? 'true' : 'false',
        RUN_PAYROLL_FULLSTACK_SETTLEMENT_INTEGRATION: testFile.includes('payroll-fullstack-settlement') ? 'true' : 'false',
        COSTING_TEST_PG_REQUIRED: testFile.includes('costing-management-postgres.test') ? 'true' : 'false',
        RUN_ADMISSION_TICKETS_INTEGRATION: testFile.includes('admission-tickets') ? 'true' : 'false',
        RUN_EDUCATION_SERIES_INTEGRATION: testFile.includes('education-series.integration') ? 'true' : 'false',
        RUN_CATALOG_SALE_MIGRATIONS_INTEGRATION: testFile.includes('catalog-sale-migrations') ? 'true' : 'false',
        RUN_CATALOG_SALE_LOCAL_QA_INTEGRATION: catalogSaleLocalQa ? 'true' : 'false',
        RUN_MY_DAY_PARK_ACTUAL_BROWSER: testFile.includes('my-day-park-actual-app-smoke') ? 'true' : 'false',
        RUN_MY_DAY_PARK_INTEGRATION: testFile.includes('my-day-park.integration') ? 'true' : 'false',
        RUN_MY_DAY_POSTGRES_INTEGRATION: testFile.includes('my-day-postgres.integration') ? 'true' : 'false',
        RUN_TASK_REMINDER_SOUND_INTEGRATION: testFile.includes('task-reminder-sound.integration') ? 'true' : 'false',
        RUN_LOCATION_ROUNDS_INTEGRATION: testFile.includes('integration/location-rounds') ? 'true' : 'false',
        RUN_CHAT_MENTION_LADDER_INTEGRATION: testFile.includes('chat-mention-ladder.integration') ? 'true' : 'false',
        RUN_EVENT_CHAT_BACKFILL_INTEGRATION: testFile.includes('event-chat-backfill.integration') ? 'true' : 'false',
        RUN_TELEGRAM_CRM_FULLSTACK: testFile.includes('telegram-crm-fullstack.integration') ? 'true' : 'false',
        RUN_MY_DAY_ACTUAL_APP_BROWSER_SMOKE: testFile.includes('my-day-actual-app-browser-smoke') ? 'true' : 'false',
        RUN_OMNI_LEAD_LINKS_BROWSER: testFile.includes('omni-lead-links-actual-app-browser-smoke') ? 'true' : 'false',
        RUN_PARK_MANAGER_BROWSER_SMOKE: testFile.includes('park-manager-actual-app-browser-smoke') ? 'true' : 'false',
        PARK_MANAGER_BROWSER_DATABASE_URL: testFile.includes('park-manager-actual-app-browser-smoke')
            ? testDb.url.toString()
            : '',
        OMNI_LINKS_BROWSER_DATABASE_URL: testFile.includes('omni-lead-links-actual-app-browser-smoke')
            ? testDb.url.toString()
            : '',
        LEAD_CONVERSATION_LINKS_TEST_DATABASE_URL: testFile.includes('lead-conversation-links-postgres.test')
            ? testDb.url.toString()
            : '',
        TELEGRAM_LEAD_CAPTURE_TEST_DATABASE_URL: testFile.includes('telegram-lead-capture-postgres.test')
            ? testDb.url.toString()
            : '',
        CUSTOMER_BIRTHDAYS_TEST_DATABASE_URL: testFile.includes('customer-birthday-segments-postgres.test')
            ? testDb.url.toString()
            : '',
        CUSTOMER_MERGE_TEST_DATABASE_URL: testFile.includes('customer-merge-preview-postgres.test')
            ? testDb.url.toString()
            : '',
        CHILD_DUPLICATES_TEST_DATABASE_URL: testFile.includes('customer-child-duplicates-postgres.test')
            ? testDb.url.toString()
            : '',
        CUSTOMER_DATA_TEST_DATABASE_URL: testFile.includes('customer-data-quality-postgres.test')
            ? testDb.url.toString()
            : '',
        CUSTOMER_METRICS_TEST_DATABASE_URL: testFile.includes('customer-booking-metrics-postgres.test')
            ? testDb.url.toString()
            : '',
        BUSINESS_MEMBERSHIP_TEST_DATABASE_URL: (testFile.includes('customer-lead-business-isolation-postgres.test')
            || testFile.includes('timeline-membership-postgres.test'))
            ? testDb.url.toString()
            : '',
        RUN_REDIRECT_AUTH_POSTGRES_BROWSER: testFile.includes('redirect-auth-postgres-browser-smoke') ? 'true' : 'false',
        RUN_REDIRECT_OLD_TAB_UPGRADE_BROWSER: testFile.includes('redirect-old-tab-upgrade-browser-smoke') ? 'true' : 'false',
        RUN_CHECKBOX_PARK_CASHIER_SMOKE_INTEGRATION: testFile.includes('checkbox-park-cashier-smoke') ? 'true' : 'false',
        RUN_CHECKBOX_PARK_CONFIG_INTEGRATION: testFile.includes('checkbox-park-config') ? 'true' : 'false',
        RUN_CHECKBOX_X_REPORT_LIFECYCLE_INTEGRATION: testFile.includes('checkbox-x-report-lifecycle') ? 'true' : 'false',
        RUN_HR_ONBOARDING_INTEGRATION: testFile.includes('hr-onboarding-hire') ? 'true' : 'false',
        RUN_ACCOUNT_ONBOARDING_INTEGRATION: testFile.includes('account-onboarding.integration') ? 'true' : 'false',
        RUN_HR_LEGACY_BACKFILL_INTEGRATION: testFile.includes('hr-legacy-hire-backfill') ? 'true' : 'false',
        RUN_LEGACY_UPLOAD_BACKFILL_INTEGRATION: testFile.includes('legacy-upload-backfill.integration') ? 'true' : 'false',
        RUN_HR_PAY_ACTUAL_APP_BROWSER: testFile.includes('hr-pay-actual-app-browser-smoke') ? 'true' : 'false',
        ...(suiteMode === 'fullstack' && testFile.includes('payroll-profiles-configurable-rules-actual-browser')
            ? { PAY_RULES_BROWSER_OUTPUT: path.join(ROOT, 'output/playwright/hr-pay-actual-app/configurable-rules') } : {}),
        RUN_HR_ONBOARDING_FULLSTACK_BROWSER: testFile.includes('hr-onboarding-fullstack-browser-smoke') ? 'true' : 'false',
        RUN_FREELANCE_SHIFT_INTEGRATION: freelanceIntegration ? 'true' : 'false',
        ...(freelanceBrowser ? { RUN_FREELANCE_SHIFT_BROWSER: 'true', FREELANCE_BROWSER_MEMBERSHIP: 'true' } : {}),
        RUN_FRESH_DB_STARTUP_INTEGRATION: testFile.includes('fresh-db-startup') ? 'true' : 'false',
        RUN_LIVE_MULTI_SEGMENT_QA_INTEGRATION: testFile.includes('live-multi-segment') ? 'true' : 'false'
    };
    const output = { text: '', dbErrors: [] };
    let server;
    let serverSpawnError = null;
    let primaryError = null;
    let cleanupError = null;
    const preserveFailedCheckboxMutationState = suiteMode === 'checkbox-ui-testmode'
        || suiteMode === 'checkbox-ui-testmode-final-card-close';
    const preserveCheckboxRecoveryState = suiteMode === 'checkbox-ui-testmode-card-recovery';
    const preserveCheckboxFinalProofState = suiteMode === 'checkbox-ui-testmode-final-card-close';
    const resumeCheckboxFinalDraft = preserveCheckboxFinalProofState
        && String(process.env.CHECKBOX_FULLSTACK_TESTMODE_RESUME_DRAFT_CONFIRM || '').trim().toLowerCase() === 'resume-one-local-unpaid-draft';
    let initialSchemaResetAuthorized = false;

    let telegramEpochs = [];
    const launchServerOnce = async () => {
        serverSpawnError = null;
        telegramEpochs = [];
        server = spawn(process.execPath, ['server.js'], {
            cwd: ROOT,
            env: serverEnv,
            stdio: telegramCrmFixture ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
            windowsHide: true
        });
        if (telegramCrmFixture) server.on('message', ({ telegramFixtureEpoch } = {}) => {
            if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(telegramFixtureEpoch || '')) {
                telegramEpochs.push(telegramFixtureEpoch);
            }
        });
        server.once('error', error => { serverSpawnError = error; });
        server.stdout.on('data', chunk => appendOutput(output, chunk));
        server.stderr.on('data', chunk => appendOutput(output, chunk));
        await waitForServer(baseUrl, server, output, () => serverSpawnError);

        const missingMigrations = await verifyAllMigrationsApplied(testDb);
        if (missingMigrations.length) {
            throw new Error(
                `Single fresh startup left ${missingMigrations.length} migration(s) pending: ${missingMigrations.slice(0, 5).join(', ')}`
            );
        }
        if (output.dbErrors.length) {
            throw new Error(`PostgreSQL startup errors detected:\n${output.dbErrors.join('\n')}`);
        }
    };

    try {
        if (preserveCheckboxRecoveryState) {
            await assertExactCheckboxCardRecoveryState(testDb);
        } else if (resumeCheckboxFinalDraft) {
            await assertExactCheckboxFinalDraftState(testDb);
        } else {
            await assertNoPreservedCheckboxMutationState(testDb);
            initialSchemaResetAuthorized = true;
            await resetPublicSchema(testDb);
        }
        await launchServerOnce();

        const verifyInitializedDatabaseRestart = testFile.includes('fresh-db-startup')
            || testFile.includes('payroll-installments.integration');
        if (verifyInitializedDatabaseRestart) {
            const firstLedger = await loadMigrationLedger(testDb);
            await stopServer(server);
            server = null;
            output.text = '';
            output.dbErrors = [];
            await launchServerOnce();
            const secondLedger = await loadMigrationLedger(testDb);
            if (JSON.stringify(secondLedger) !== JSON.stringify(firstLedger)) {
                throw new Error('Migration ledger changed during idempotent initialized-DB restart');
            }
        }
        if (runsAgainstDatabaseOnly(testFile)) {
            await stopServer(server);
            server = null;
            output.text = '';
            output.dbErrors = [];
        }
        if (telegramCrmFixture) {
            if (telegramEpochs.length !== 1) throw new Error('Expected exactly one Telegram CRM fixture generation');
            testEnv.TEST_TELEGRAM_QUEUE_EPOCH = telegramEpochs[0];
        }
        if (testFile.startsWith('tests/browser/')) await runBrowserScript(testFile, testEnv);
        else await runNodeTest(testFile, testEnv);
    } catch (error) {
        primaryError = new Error(`${error.message}\nIsolated server tail:\n${output.text}`);
    } finally {
        try {
            await stopServer(server);
            if (preserveCheckboxRecoveryState || preserveCheckboxFinalProofState) {
                process.stderr.write(
                    preserveCheckboxFinalProofState
                        ? '[isolated-db] Preserving disposable Checkbox final card-close proof for exact post-run inspection.\n'
                        : '[isolated-db] Preserving disposable Checkbox card-recovery proof for exact post-run inspection.\n'
                );
            } else if (!initialSchemaResetAuthorized) {
                process.stderr.write(
                    '[isolated-db] Initial schema reset was not authorized; preserved Checkbox state remains untouched.\n'
                );
            } else if (!primaryError || !preserveFailedCheckboxMutationState) {
                await resetPublicSchema(testDb);
            } else {
                process.stderr.write(
                    '[isolated-db] Preserving disposable Checkbox database after an ambiguous mutation-stage failure; automatic retry is blocked.\n'
                );
            }
        } catch (error) {
            cleanupError = error;
        }
    }

    if (cleanupError) {
        const detail = primaryError ? `; original failure: ${primaryError.message}` : '';
        throw new Error(`Isolated DB cleanup failed: ${cleanupError.message}${detail}`);
    }
    if (primaryError) throw primaryError;
}

async function timeIsolatedSuite(testFile, run, write = line => process.stdout.write(line)) {
    const start = performance.now();
    let status = 'failed';
    try {
        const result = await run();
        status = 'passed';
        return result;
    } finally {
        try {
            write(`[isolated-timing] ${testFile} ${status} ${Math.round(performance.now() - start)}ms\n`);
        } catch {
            // Optional diagnostics must not replace the suite result.
        }
    }
}

async function main() {
    const mode = String(process.argv[2] || '').toLowerCase();
    if (mode !== 'all' && !Object.prototype.hasOwnProperty.call(MODES, mode)) throw new Error(usage());
    if (mode === 'my-day-full-edition' || mode === 'my-day-full-edition-browser') {
        const { PARK_PROFILE_MODULES } = require('../services/parkProfileModules');
        const missing = ['gamification', 'habits', 'impacts', 'contribution', 'timeTracking']
            .filter(module => PARK_PROFILE_MODULES[module] !== 'active');
        if (missing.length) {
            throw new Error(`${mode} requires a full-edition checkout with active modules: ${missing.join(', ')}. Use my-day-park or my-day-park-browser for this checkout.`);
        }
    }
    const testDb = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, process.env);
    if (MANUAL_MONEY_MODES.has(mode)) assertLocalManualMoneyDatabase(testDb);
    const checkboxTestMode = mode === 'checkbox-ui-testmode-preflight'
        || mode === 'checkbox-ui-testmode'
        || mode === 'checkbox-ui-testmode-card-recovery'
        || mode === 'checkbox-ui-testmode-final-card-close';
    const checkboxMutationMode = mode === 'checkbox-ui-testmode'
        || mode === 'checkbox-ui-testmode-card-recovery'
        || mode === 'checkbox-ui-testmode-final-card-close';
    if (mode === 'catalog-sale-local-qa' || mode === 'vitalina-test-cashier') {
        if (!testDb.isLocal) throw new Error('Catalog-sale local QA requires loopback disposable PostgreSQL');
        if (isCheckboxPaymentAcceptanceEnabledForParent(process.env.CHECKBOX_ACCEPT_PAYMENTS_ENABLED)) {
            throw new Error('Catalog-sale local QA refuses a pre-enabled parent payment acceptance flag');
        }
    }
    if (checkboxTestMode) {
        if (!testDb.isLocal) throw new Error('Real Checkbox test-mode full-stack proof requires loopback disposable PostgreSQL');
        if (String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production'
            || Object.entries(process.env).some(([key, value]) => key.startsWith('RAILWAY_') && String(value || '').trim())) {
            throw new Error('Real Checkbox test-mode full-stack proof is forbidden in production or Railway');
        }
        if (String(process.env.CHECKBOX_EXPECT_IS_TEST || '').trim().toLowerCase() !== 'true') {
            throw new Error('CHECKBOX_EXPECT_IS_TEST=true is required before starting the isolated server');
        }
        if (!String(process.env.CHECKBOX_FULLSTACK_TESTMODE_CONFIG_FILE || process.env.CHECKBOX_PILOT_CONFIG_FILE || '').trim()) {
            throw new Error('CHECKBOX_FULLSTACK_TESTMODE_CONFIG_FILE is required before starting the isolated server');
        }
        if (checkboxMutationMode
            && String(process.env.CHECKBOX_FULLSTACK_TESTMODE_CONFIRM_MUTATIONS || '').trim().toLowerCase() !== 'sandbox') {
            throw new Error('Explicit CHECKBOX_FULLSTACK_TESTMODE_CONFIRM_MUTATIONS=sandbox is required before starting the mutation proof');
        }
        if (checkboxMutationMode
            && String(process.env.CHECKBOX_FULLSTACK_TESTMODE_CLOSE_SHIFT || '').trim().toLowerCase() !== 'true') {
            throw new Error('CHECKBOX_FULLSTACK_TESTMODE_CLOSE_SHIFT=true is required before starting the mutation proof');
        }
        if (checkboxMutationMode
            && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(process.env.CHECKBOX_FULLSTACK_TESTMODE_RUN_ID || '').trim())) {
            throw new Error('A single-use CHECKBOX_FULLSTACK_TESTMODE_RUN_ID UUID is required before starting the mutation proof');
        }
        if (checkboxMutationMode
            && !String(process.env.CHECKBOX_FULLSTACK_TESTMODE_RUN_LEDGER_DIR || '').trim()) {
            throw new Error('CHECKBOX_FULLSTACK_TESTMODE_RUN_LEDGER_DIR is required before starting the mutation proof');
        }
        if (mode === 'checkbox-ui-testmode-card-recovery'
            && String(process.env.CHECKBOX_FULLSTACK_TESTMODE_RECOVERY_CONFIRM || '').trim().toLowerCase() !== 'card-only-after-fiscalized-cash') {
            throw new Error('Exact card-only recovery confirmation is required before starting the recovery proof');
        }
        if (mode === 'checkbox-ui-testmode-final-card-close'
            && String(process.env.CHECKBOX_FULLSTACK_TESTMODE_FINAL_CLOSE_CONFIRM || '').trim().toLowerCase() !== 'one-card-canonical-close') {
            throw new Error('Exact one-card canonical-close confirmation is required before starting the final proof');
        }
        if (mode === 'checkbox-ui-testmode-final-card-close'
            && String(process.env.CHECKBOX_FULLSTACK_TESTMODE_RESUME_DRAFT_CONFIRM || '').trim()
            && String(process.env.CHECKBOX_FULLSTACK_TESTMODE_RESUME_DRAFT_CONFIRM || '').trim().toLowerCase() !== 'resume-one-local-unpaid-draft') {
            throw new Error('Exact one-card draft-resume confirmation is invalid');
        }
    }
    const files = mode === 'all'
        ? [...MODES.api, ...MODES.attendance, ...MODES.hr, ...MODES.permissions, ...MODES.payroll, ...MODES.admission, ...MODES['my-day'], ...MODES['my-day-browser'], ...MODES['cashier-smoke'], ...MODES['checkbox-config'], ...MODES['checkbox-ui-real'], ...MODES.onboarding, ...MODES.backfill, ...MODES['upload-backfill']]
        : MODES[mode];

    const databaseLock = await acquireIsolatedDatabaseLock(testDb);
    try {
        for (const testFile of files) {
            process.stdout.write(`\n[isolated-db] Running ${testFile} against ${testDb.hostname}/${testDb.databaseName}\n`);
            if (process.env.ISOLATED_TEST_TIMINGS === '1') {
                await timeIsolatedSuite(testFile, () => runSuite(testDb, testFile, mode));
            } else {
                await runSuite(testDb, testFile, mode);
            }
        }
    } finally {
        await databaseLock.release();
    }
}

if (require.main === module) {
    main().catch(error => {
        process.stderr.write(`[isolated-db] ${error.message}\n`);
        process.exitCode = 1;
    });
}

module.exports = {
    timeIsolatedSuite,
    acquireIsolatedDatabaseLock,
    assertLocalManualMoneyDatabase,
    assertExactCheckboxCardRecoveryState,
    assertExactCheckboxFinalDraftState,
    assertNoPreservedCheckboxMutationState,
    runSuite
};
