const GUARDED_SCHEDULER_JOBS = [
    { name: 'checkBookingTaskRules', functionName: 'checkBookingTaskRules', sourceFile: 'services/bookingTaskRuleWorker.js', owner: 'tasks', interval: '60000', dedup: null, sideEffects: ['database', 'notifications'], tests: ['tests/integration/booking-task-rules-postgres.integration.test.js'] },
    { name: 'checkAfishaAnnouncements', functionName: 'checkAfishaAnnouncements', sourceFile: 'services/afishaAnnouncementWorker.js', owner: 'afisha', interval: '30000', dedup: null, sideEffects: ['telegram', 'google-chat', 'database'], tests: ['tests/afisha-announcement-delivery.test.js'] },
    { name: 'recheckActiveOmniConnections', functionName: 'recheckActiveOmniConnections', sourceFile: 'services/omni-health.js', owner: 'omni', interval: '5 * 60 * 1000', dedup: null, sideEffects: ['database', 'provider-read'], tests: ['tests/omni-completion.test.js'] },
    { name: 'checkAutoDigest', functionName: 'checkAutoDigest', sourceFile: 'services/scheduler.js', owner: 'bookings', interval: '60000', dedup: 'daily', sideEffects: ['telegram', 'settings', 'bookings'], tests: ['tests/scheduler-notification-jobs-hardening.test.js'] },
    { name: 'checkAutoReminder', functionName: 'checkAutoReminder', sourceFile: 'services/scheduler.js', owner: 'bookings', interval: '60000', dedup: 'daily', sideEffects: ['telegram', 'settings', 'bookings'], tests: ['tests/scheduler-notification-jobs-hardening.test.js'] },
    { name: 'checkAutoBackup', functionName: 'checkAutoBackup', sourceFile: 'services/scheduler.js', owner: 'backup', interval: '60000', dedup: null, sideEffects: ['telegram', 'settings'], tests: ['tests/scheduler-notification-jobs-hardening.test.js'] },
    { name: 'checkRecurringTasks', functionName: 'checkRecurringTasks', sourceFile: 'services/recurringTaskWorker.js', owner: 'tasks', interval: '60000', dedup: null, sideEffects: ['database'], tests: ['tests/scheduler-static-jobs-behavior.test.js', 'tests/integration/recurring-task-recovery.integration.test.js'] },
    { name: 'checkRecurringAfisha', functionName: 'checkRecurringAfisha', sourceFile: 'services/scheduler.js', owner: 'afisha', interval: '60000', dedup: 'daily', sideEffects: ['database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkScheduledDeletions', functionName: 'checkScheduledDeletions', sourceFile: 'services/scheduler.js', owner: 'telegram', interval: '60000', dedup: 'daily', sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-notification-jobs-hardening.test.js'] },
    { name: 'checkCertificateExpiry', functionName: 'checkCertificateExpiry', sourceFile: 'services/scheduler.js', owner: 'certificates', interval: '60000', dedup: 'hourly', sideEffects: ['database'], tests: ['tests/scheduler-notification-jobs-hardening.test.js'] },
    { name: 'checkReplyAutoEscalations', functionName: 'checkReplyAutoEscalations', sourceFile: 'services/scheduler.js', owner: 'tasks', interval: '60000', dedup: 'hourly', sideEffects: ['database'], tests: ['tests/reply-escalation.test.js'] },
    { name: 'checkWorkDayTriggers', functionName: 'checkWorkDayTriggers', sourceFile: 'services/scheduler.js', owner: 'staff', interval: '60000', dedup: 'daily', sideEffects: ['database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkHrAutoClose', functionName: 'checkHrAutoClose', sourceFile: 'services/hr.js', owner: 'hr', interval: '60000', dedup: null, sideEffects: ['database'], tests: ['tests/integration/hr-scheduler-jobs.integration.test.js'] },
    { name: 'checkHrNoShow', functionName: 'checkHrNoShow', sourceFile: 'services/hr.js', owner: 'hr', interval: '60000', dedup: null, sideEffects: ['database', 'telegram'], tests: ['tests/integration/hr-scheduler-jobs.integration.test.js'] },
    { name: 'checkStreakUpdates', functionName: 'checkStreakUpdates', sourceFile: 'services/scheduler.js', owner: 'gamification', interval: '60000', dedup: 'daily', sideEffects: ['database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkBirthdayGreetings', functionName: 'checkBirthdayGreetings', sourceFile: 'services/scheduler.js', owner: 'customers', interval: '60000', dedup: 'daily', sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkBirthdayReminders', functionName: 'checkBirthdayReminders', sourceFile: 'services/scheduler.js', owner: 'customers', interval: '60000', dedup: 'daily', sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkBirthdayTagSync', functionName: 'checkBirthdayTagSync', sourceFile: 'services/scheduler.js', owner: 'customers', interval: '60000', dedup: 'daily', sideEffects: ['database', 'settings'], tests: ['tests/customer-birthday-tags.test.js'] },
    { name: 'checkDormantCustomers', functionName: 'checkDormantCustomers', sourceFile: 'services/scheduler.js', owner: 'customers', interval: '60000', dedup: 'daily', sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkUpcomingBookings', functionName: 'checkUpcomingBookings', sourceFile: 'services/scheduler.js', owner: 'bookings', interval: '60000', dedup: 'daily', sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-notification-jobs-hardening.test.js'] },
    { name: 'checkEventQueue', functionName: 'checkEventQueue', sourceFile: 'services/scheduler.js', owner: 'event-queue', interval: '60000', dedup: null, sideEffects: ['database', 'events'], tests: ['tests/event-queue.test.js'] },
    { name: 'checkSLABreach', functionName: 'checkSLABreach', sourceFile: 'services/scheduler.js', owner: 'sla', interval: '60000', dedup: 'hourly', sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-notification-jobs-hardening.test.js'] },
    { name: 'checkScheduledAnnouncements', functionName: 'checkScheduledAnnouncements', sourceFile: 'services/scheduler.js', owner: 'announcements', interval: '60000', dedup: 'hourly', sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-notification-jobs-hardening.test.js'] },
    { name: 'checkTaskOverdue', functionName: 'checkTaskOverdue', sourceFile: 'services/scheduler.js', owner: 'tasks', interval: '60000', dedup: 'hourly', sideEffects: ['database'], tests: ['tests/scheduler-notification-jobs-hardening.test.js'] },
    { name: 'runTaskLifecycle', functionName: 'runTaskLifecycle', sourceFile: 'services/taskLifecycle.js', owner: 'tasks', interval: '60 * 1000', dedup: 'daily', sideEffects: ['database'], tests: ['tests/task-lifecycle-scheduler-hardening.test.js'] },
    { name: 'checkCustomerRetention', functionName: 'checkCustomerRetention', sourceFile: 'services/scheduler.js', owner: 'customers', interval: '60000', dedup: 'daily', sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkAutoReport', functionName: 'checkAutoReport', sourceFile: 'services/scheduler.js', owner: 'reports', interval: '60000', dedup: 'daily', sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkHotLeads', functionName: 'checkHotLeads', sourceFile: 'services/scheduler.js', owner: 'leads', interval: '60000', dedup: 'hourly', sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkScheduledChatMessages', functionName: 'checkScheduledChatMessages', sourceFile: 'services/scheduler.js', owner: 'chat', interval: '30000', dedup: null, sideEffects: ['websocket', 'database'], tests: ['tests/scheduled-chat-dispatch.test.js'] },
    { name: 'checkPersonalCards', functionName: 'checkPersonalCards', sourceFile: 'services/chatCards/personal.js', owner: 'chat', interval: '60000', dedup: null, sideEffects: ['database', 'websocket', 'push', 'notifications'], tests: ['tests/chat-personal-cards.test.js', 'tests/integration/chat-personal-cards.integration.test.js'] },
    { name: 'checkDailyCards', functionName: 'checkDailyCards', sourceFile: 'services/chatCards/daily.js', owner: 'chat', interval: '60000', dedup: null, sideEffects: ['database', 'websocket', 'push', 'notifications'], tests: ['tests/chat-daily-cards.test.js', 'tests/integration/chat-daily-cards.integration.test.js'] },
    { name: 'checkAgentWork', functionName: 'checkAgentWork', sourceFile: 'services/agentWork/dispatcher.js', owner: 'agents', interval: '60000', dedup: null, sideEffects: ['database', 'websocket', 'push', 'notifications'], tests: ['tests/agent-work.test.js', 'tests/integration/agent-work.integration.test.js'] },
    { name: 'checkChatEventCards', functionName: 'checkChatEventCards', sourceFile: 'services/chatCards/cards.js', owner: 'chat', interval: '60000', dedup: null, sideEffects: ['database', 'websocket', 'push', 'notifications'], tests: ['tests/chat-event-cards.test.js', 'tests/integration/chat-event-cards.integration.test.js', 'tests/integration/chat-record-cards.integration.test.js'] },
    { name: 'checkChatMentionLadder', functionName: 'checkChatMentionLadder', sourceFile: 'services/chatMentionLadder.js', owner: 'chat', interval: '30000', dedup: null, sideEffects: ['database', 'push', 'telegram'], tests: ['tests/chat-mention-ladder.test.js', 'tests/integration/chat-mention-ladder.integration.test.js'] },
    { name: 'checkExpiredChatMessages', functionName: 'checkExpiredChatMessages', sourceFile: 'services/scheduler.js', owner: 'chat', interval: '60000', dedup: null, sideEffects: ['websocket', 'database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkAutoReviewRequests', functionName: 'checkAutoReviewRequests', sourceFile: 'services/scheduler.js', owner: 'reviews', interval: '60000', dedup: 'hourly', sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkTeamPulseReminder', functionName: 'checkTeamPulseReminder', sourceFile: 'services/scheduler.js', owner: 'team-pulse', interval: '60000', dedup: 'daily', sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkAutoOrdering', functionName: 'checkAutoOrdering', sourceFile: 'services/scheduler.js', owner: 'warehouse', interval: '60000', dedup: 'hourly', sideEffects: ['database'], tests: ['tests/integration/low-stock-needs.integration.test.js'] },
    { name: 'checkBookingPushReminders', functionName: 'checkBookingPushReminders', sourceFile: 'services/scheduler.js', owner: 'bookings', interval: '60000', dedup: null, sideEffects: ['telegram', 'database'], tests: ['tests/booking-push-reminders.test.js'] },
    { name: 'checkCertExpiryReminders', functionName: 'checkCertExpiryReminders', sourceFile: 'services/scheduler.js', owner: 'staff', interval: '60000', dedup: 'daily', sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-notification-jobs-hardening.test.js'] },
    { name: 'checkChatDailyDigest', functionName: 'checkChatDailyDigest', sourceFile: 'services/scheduler.js', owner: 'chat', interval: '60000', dedup: 'daily', sideEffects: ['chat', 'database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkRecurringAnnouncements', functionName: 'checkRecurringAnnouncements', sourceFile: 'services/scheduler.js', owner: 'announcements', interval: '60000', dedup: null, sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkEventPipeline', functionName: 'checkEventPipeline', sourceFile: 'services/scheduler.js', owner: 'events', interval: '60000', dedup: '5min', sideEffects: ['database', 'events'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkNpsFollowUp', functionName: 'checkNpsFollowUp', sourceFile: 'services/scheduler.js', owner: 'customers', interval: '60000', dedup: 'hourly', sideEffects: ['telegram', 'database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkCleaningTasks', functionName: 'checkCleaningTasks', sourceFile: 'services/scheduler.js', owner: 'tasks', interval: '60000', dedup: '5min', sideEffects: ['database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'checkGraduationOpsAutomation', functionName: 'checkGraduationOpsAutomation', sourceFile: 'services/scheduler.js', owner: 'graduation', interval: '60000', dedup: 'hourly', sideEffects: ['telegram', 'database'], tests: ['tests/graduation-ops-automation.test.js'] },
    { name: 'checkSecretSantaDraws', functionName: 'checkSecretSantaDraws', sourceFile: 'services/secretSanta.js', owner: 'tasks', interval: '60000', dedup: null, sideEffects: ['database', 'tasks', 'telegram'], tests: ['tests/secret-santa.test.js'] },
    { name: 'checkLeadBookingStageSync', functionName: 'checkLeadBookingStageSync', sourceFile: 'services/leadBookingStageSync.js', owner: 'leads', interval: '60000', dedup: 'hourly', sideEffects: ['database'], tests: ['tests/lead-booking-stage-sync.test.js'] },
    { name: 'checkEventChats', functionName: 'checkEventChats', sourceFile: 'services/eventChatSync.js', owner: 'chat', interval: '60000', dedup: null, sideEffects: ['database', 'chat'], tests: ['tests/event-chat-sync.test.js'] },
    { name: 'checkBusinessGeneralChat', functionName: 'checkBusinessGeneralChat', sourceFile: 'services/businessGeneralChat.js', owner: 'chat', interval: '60000', dedup: null, sideEffects: ['database', 'chat'], tests: ['tests/business-general-chat.test.js'] },
    { name: 'checkTaskKpiReminders', functionName: 'checkTaskKpiReminders', sourceFile: 'services/taskKpiReminder.js', owner: 'tasks', interval: '60000', dedup: null, sideEffects: ['database', 'chat', 'telegram'], tests: ['tests/task-kpi-reminder.test.js'] },
    { name: 'checkTaskOverdueSignals', functionName: 'checkTaskOverdueSignals', sourceFile: 'services/taskOverdueSignals.js', owner: 'tasks', interval: '60000', dedup: null, sideEffects: ['database', 'chat', 'telegram'], tests: ['tests/task-overdue-signals.test.js'] },
    { name: 'checkTaskReminderSounds', functionName: 'checkTaskReminderSounds', sourceFile: 'services/taskReminderSound.js', owner: 'tasks', interval: '60000', dedup: null, sideEffects: ['database', 'websocket'], tests: ['tests/sound-prism-policy.test.js'] },
    { name: 'checkBirthdayCalls', functionName: 'checkBirthdayCalls', sourceFile: 'services/scheduler.js', owner: 'customers', interval: '10 * 60000', dedup: null, sideEffects: ['database', 'tasks'], tests: ['tests/integration/birthday-calls.integration.test.js'] },
    { name: 'checkAttendanceReviewTasks', functionName: 'checkAttendanceReviewTasks', sourceFile: 'services/scheduler.js', owner: 'hr', interval: '60000', dedup: null, sideEffects: ['database', 'tasks'], tests: ['tests/attendance-review-tasks.test.js'] },
    { name: 'checkTrainingPrompts', functionName: 'checkTrainingPrompts', sourceFile: 'server.js:inline', owner: 'training', interval: '60000', dedup: 'daily', sideEffects: ['telegram', 'database'], tests: ['tests/training.test.js'] },
    { name: 'checkTrainingSummary', functionName: 'checkTrainingSummary', sourceFile: 'server.js:inline', owner: 'training', interval: '60000', dedup: 'daily', sideEffects: ['telegram', 'database'], tests: ['tests/training.test.js'] },
    { name: 'checkGuardianReports', functionName: 'checkGuardianReports', sourceFile: 'server.js:inline', owner: 'guardian', interval: '60000', dedup: 'daily', sideEffects: ['telegram', 'database'], tests: ['tests/guardian-ops.test.js'] },
    { name: 'syncAgentActivities', functionName: 'syncAgentActivities', sourceFile: 'services/agentTracker.js', owner: 'agent-tracker', interval: '30 * 60 * 1000', dedup: 'hourly', sideEffects: ['filesystem', 'database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] },
    { name: 'runCheckboxReadinessProbeScheduler', functionName: 'runCheckboxReadinessProbeScheduler', sourceFile: 'services/payments/paymentReadinessService.js', owner: 'payments', interval: '60000', dedup: null, sideEffects: ['database', 'checkbox'], tests: ['tests/payment-readiness.test.js'] },
    { name: 'processPaymentOutboxJobs', functionName: 'processPaymentOutboxJobs', sourceFile: 'services/payments/paymentOutboxWorker.js', owner: 'payments', interval: '30000', dedup: null, sideEffects: ['database', 'checkbox'], tests: ['tests/checkbox-webhook-reconciliation.test.js'] },
    { name: 'runTrustedQaCleanupWatchdog', functionName: 'runTrustedQaCleanupWatchdog', sourceFile: 'services/trustedQaRuns.js', owner: 'trusted-qa', interval: '60000', dedup: '5min', sideEffects: ['database', 'bookings', 'tasks', 'history'], tests: ['tests/trusted-qa-runs.test.js'] },
    { name: 'cleanupOutbox', functionName: 'cleanupOutbox', sourceFile: 'services/eventBus.js', owner: 'event-bus', interval: '60000', dedup: 'daily', sideEffects: ['database'], tests: ['tests/event-queue.test.js'] },
    { name: 'cleanupRefreshTokens', functionName: 'cleanupRefreshTokens', sourceFile: 'middleware/auth.js', owner: 'auth', interval: '60000', dedup: 'daily', sideEffects: ['database'], tests: ['tests/scheduler-static-jobs-behavior.test.js'] }
];

// These jobs already claim durable work inside their owner implementation. The
// outer guard must retain pause/error accounting without serializing the
// owner's SKIP LOCKED, advisory-lock, or lease-based concurrency.
const OWNER_MANAGED_SCHEDULER_CLAIMS = Object.freeze({
    checkAfishaAnnouncements: 'for_update_skip_locked_and_lease',
    recheckActiveOmniConnections: 'session_advisory_lock',
    checkScheduledChatMessages: 'for_update_skip_locked',
    checkChatMentionLadder: 'for_update_skip_locked',
    checkSecretSantaDraws: 'for_update_skip_locked',
    checkAttendanceReviewTasks: 'transaction_advisory_lock_and_source_key',
    processPaymentOutboxJobs: 'for_update_skip_locked_and_lease',
    runTrustedQaCleanupWatchdog: 'for_update_skip_locked'
});

// These runners can legitimately cross the default lease window. Guard-owned
// claims use a longer recovery lease plus heartbeat; owner-managed jobs retain
// their own lease/retry policy.
const LONG_RUNNING_SCHEDULER_JOBS = new Set([
    'checkAutoBackup',
    'checkAutoDigest',
    'checkAutoReminder',
    'checkRecurringAnnouncements',
    'checkGraduationOpsAutomation',
    'checkTrainingPrompts',
    'checkTrainingSummary',
    'checkGuardianReports',
    'syncAgentActivities',
    'runCheckboxReadinessProbeScheduler',
    'processPaymentOutboxJobs',
    'runTrustedQaCleanupWatchdog'
]);

const DEFAULT_SCHEDULER_LEASE_MS = 5 * 60 * 1000;
const LONG_RUNNING_SCHEDULER_LEASE_MS = 30 * 60 * 1000;

function schedulerExecutionPolicy(name) {
    const ownerClaim = OWNER_MANAGED_SCHEDULER_CLAIMS[name] || null;
    return {
        claimMode: ownerClaim ? 'owner' : 'lease',
        ownerClaim,
        longRunning: LONG_RUNNING_SCHEDULER_JOBS.has(name),
        leaseMs: LONG_RUNNING_SCHEDULER_JOBS.has(name)
            ? LONG_RUNNING_SCHEDULER_LEASE_MS
            : DEFAULT_SCHEDULER_LEASE_MS
    };
}

const RAW_SCHEDULER_INTERVALS = [
    { name: 'telegramRetryQueue', kind: 'setInterval', sourceFile: 'server.js', functionName: 'processRetryQueue', interval: '30000', owner: 'telegram', fragment: 'processRetryQueue().catch', tests: ['tests/telegram-retry-queue-hardening.test.js'] },
    { name: 'eventBusProcessOutbox', kind: 'setInterval', sourceFile: 'server.js', functionName: 'processOutbox', interval: '5000', owner: 'event-bus', fragment: 'await processOutbox();', tests: ['tests/event-bus-outbox-hardening.test.js'] },
    { name: 'marketingPublishScheduled', kind: 'setInterval', sourceFile: 'server.js', functionName: 'runMarketingScheduledPublish', interval: '5 * 60 * 1000', owner: 'marketing', fragment: 'await runMarketingScheduledPublish();', tests: ['tests/marketing-scheduler-hardening.test.js'] },
    { name: 'taskLifecycleStartup', kind: 'setTimeout', sourceFile: 'server.js', functionName: 'guardedTaskLifecycle', interval: '30000', owner: 'tasks', fragment: 'setTimeout(() => guardedTaskLifecycle().catch(() => {}), 30000)', tests: ['tests/task-lifecycle-scheduler-hardening.test.js'] }
];

const STATIC_ONLY_SCHEDULER_JOBS = [];

const SCHEDULER_SURFACE_DOC = 'docs/SCHEDULER_SURFACE.md';

module.exports = {
    GUARDED_SCHEDULER_JOBS,
    OWNER_MANAGED_SCHEDULER_CLAIMS,
    RAW_SCHEDULER_INTERVALS,
    STATIC_ONLY_SCHEDULER_JOBS,
    SCHEDULER_SURFACE_DOC,
    schedulerExecutionPolicy
};
