/**
 * services/eventBus.js — Universal Event Publisher (v38.4.0)
 *
 * Bridge between application modules and the Event Queue.
 * Any module can publish events; the Rule Engine processes them.
 *
 * v38.4.0: Added transactional outbox support — publishInTransaction()
 *   allows writing events in the same DB transaction as business data,
 *   preventing dual-write issues.
 *
 * Usage:
 *   const { publish, publishInTransaction } = require('../services/eventBus');
 *
 *   // Simple (existing behavior):
 *   await publish('booking.created', { booking_id: 'BK-2026-0001', room: 'VIP' });
 *
 *   // Transactional outbox (new, for critical paths):
 *   const client = await pool.connect();
 *   try {
 *       await client.query('BEGIN');
 *       await client.query('INSERT INTO bookings ...');
 *       await publishInTransaction(client, 'booking.created', { booking_id: 'BK-2026-0001' }, 'booking', 'BK-2026-0001');
 *       await client.query('COMMIT');
 *   } catch (e) { await client.query('ROLLBACK'); throw e; }
 *   finally { client.release(); }
 */
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { isTrustedDisposableQaSource } = require('./disposableQa');
const { nextChatSeq } = require('./chatSeq');
const { assertFinanceIncomeNotificationScope } = require('./financeIncomeNotification');
const { recordCompatibilityTelemetrySafe } = require('./businessCutover');
const { createBookingActionOnce } = require('./bookingTaskOccurrence');
const { legacyTaskOperation, managedBookingRule } = require('./bookingLegacyActions');
const { eventBusinessSql, isBookingRuleEvent, legacyConfigBusinessSql, storedBookingRuleContext, deletedBookingRuleContext } = require('./legacyBookingRuleScope');
const { ensureBookingCleaningTask } = require('./bookingCleaningTask');
const { bookingPreparationOperation, ensureDayOfBookingPreparation } = require('./bookingDayPreparation');
const { formatChatSystemMessage } = require('./chatSystemMessage');
const { DEFAULT_BUSINESS_CONTEXT, companyGroup, isParkRule, ruleActionWritesToPark, sendsStandardNotices } = require('./outgoingCompany');
const {
    MACHINE_AUTO_ARCHIVE_POLICY_CANCELLED_BOOKING,
    buildMachineTaskControlMetaPatch
} = require('./taskAutomationPolicy');

const log = createLogger('EventBus');

class RuleActionFailure extends Error {
    constructor(message, details = {}) {
        super(message);
        this.name = 'RuleActionFailure';
        this.details = details;
    }
}

function trustedQaRunPublicIdFromPayload(payload = {}) {
    if (!payload || typeof payload !== 'object') return null;
    const direct = String(payload.trustedQaRunPublicId || payload.trusted_qa_run_public_id || '').trim();
    if (direct) return direct.slice(0, 100);
    const disposableQa = payload.disposableQa
        || payload.disposable_qa
        || payload.extraData?.disposableQa
        || payload.extra_data?.disposableQa;
    if (!disposableQa || !isTrustedDisposableQaSource(disposableQa.source)) return null;
    const runId = String(disposableQa.runId || disposableQa.run_id || '').trim();
    return runId ? runId.slice(0, 100) : null;
}

// The company an event comes from: the record it points to, then its own mark. Events of the CRM itself have
// neither and belong to Park.
async function eventCompany(payload) {
    const { rows } = await pool.query(`SELECT ${eventBusinessSql('event.payload')} AS company FROM (SELECT $1::jsonb AS payload) event`,
        [JSON.stringify(payload || {})]);
    return rows[0]?.company || DEFAULT_BUSINESS_CONTEXT;
}

async function bookingRuleContext(eventType, payload) {
    const stored = await storedBookingRuleContext(pool, payload);
    // The booking cancellation route journals permanent deletions before publishing.
    const context = stored || (eventType === 'booking.cancelled' && payload?.permanent === true
        ? await deletedBookingRuleContext(pool, payload) : null);
    if (typeof context !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(context)) return null;
    if ((payload?.business_context != null && payload.business_context !== context)
        || (payload?.businessContext != null && payload.businessContext !== context)) return null;
    return context;
}

/**
 * Publish an event to the event queue.
 * Idempotency key is auto-generated if not provided.
 * Returns the created event row (or null if duplicate).
 */
async function publish(eventType, payload, idempotencyKey) {
    try {
        const key = idempotencyKey || `${eventType}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

        const result = await pool.query(
            `INSERT INTO event_queue (event_type, payload, idempotency_key)
             VALUES ($1, $2, $3)
             ON CONFLICT (idempotency_key) DO NOTHING
             RETURNING *`,
            [eventType, JSON.stringify(payload || {}), key]
        );

        if (result.rows.length === 0) {
            log.debug(`Event duplicate skipped: ${eventType} (key: ${key})`);
            return null;
        }

        const event = result.rows[0];

        // Process rules for this event (fire-and-forget)
        processEventRules(event).catch(err =>
            log.error(`Rule processing failed for event ${event.id}: ${err.message}`)
        );

        log.info(`Event published: ${eventType} (id: ${event.id})`);
        return event;
    } catch (err) {
        log.error(`Publish failed: ${eventType} — ${err.message}`);
        return null;
    }
}

/**
 * Process rules matching an event. Executes real actions.
 */
async function processEventRules(event) {
    let applied = 0;
    let acceptedActions = 0;
    let sawNoop = false;
    try {
        const telemetryPayload = typeof event?.payload === 'string' ? safeParseJson(event.payload) : (event?.payload || {});
        const telemetryContext = String(telemetryPayload?.businessContext || telemetryPayload?.business_context || '').trim();
        if (telemetryContext) recordCompatibilityTelemetrySafe(pool, { businessContext: telemetryContext,
            entryFamily: 'job', decisionStage: 'execution', authoritySource: 'membership', outcome: 'allowed' }, log);
        if (event?.event_type === 'finance.income') {
            await assertFinanceIncomeNotificationScope(pool, event.payload);
        }
        let internalResult = null;
        const internalApplied = await processInternalEventHandler(event);
        if (internalApplied) {
            applied++;
            internalResult = typeof internalApplied === 'object'
                ? internalApplied
                : { outcome: 'processed' };
        }

        const bookingEvent = isBookingRuleEvent(event.event_type);
        const bookingContext = bookingEvent ? await bookingRuleContext(event.event_type, telemetryPayload) : null;
        // A confirmation announces a booking for its day tasks (services/bookingDayTaskRuns.js). The rules of a new booking
        // were written for the moment of creation, and their texts may name a price that it does not carry: they stay silent.
        const confirmedLater = event.event_type === 'booking.created' && telemetryPayload.announced_by === 'confirmation';
        const rules = confirmedLater || (bookingEvent && !bookingContext) ? { rows: [] } : await pool.query(
            `SELECT * FROM rule_definitions WHERE trigger_event = $1 AND is_active = true
             ${bookingEvent ? `AND ${legacyConfigBusinessSql('conditions')} = $2` : ''}
             ORDER BY priority DESC`,
            bookingEvent ? [event.event_type, bookingContext] : [event.event_type]
        );
        const rawPayload = typeof event.payload === 'string' ? JSON.parse(event.payload) : (event.payload || {});
        const eventPayload = bookingContext ? { ...rawPayload, business_context: bookingContext, businessContext: bookingContext } : rawPayload;
        const trustedQaRunPublicId = trustedQaRunPublicIdFromPayload(eventPayload);

        for (const rule of rules.rows) {
            try {
                // Check conditions against payload
                const payload = eventPayload;
                if (rule.conditions && Object.keys(rule.conditions).length > 0) {
                    const conditions = typeof rule.conditions === 'string' ? JSON.parse(rule.conditions) : rule.conditions;
                    const match = Object.entries(conditions).every(([k, v]) => payload[k] === v);
                    if (!match) continue;
                }

                // Execute actions
                const actions = typeof rule.actions === 'string' ? JSON.parse(rule.actions) : (rule.actions || []);
                const completedActionIndexes = await getCompletedRuleActionIndexes(rule.id, event.id);
                let actionsExecuted = 0;
                const skippedActionIndexes = [];
                const newlyCompletedActionIndexes = [];

                for (const [actionIndex, action] of actions.entries()) {
                    if (completedActionIndexes.has(actionIndex)) {
                        skippedActionIndexes.push(actionIndex);
                        continue;
                    }
                    try {
                        await executeAction(action, payload, event, rule);
                        actionsExecuted++;
                        acceptedActions++;
                        completedActionIndexes.add(actionIndex);
                        newlyCompletedActionIndexes.push(actionIndex);
                    } catch (actionErr) {
                        log.error(`Action ${action.type} failed for rule ${rule.code}: ${actionErr.message}`);
                        const failureOutput = {
                            actions_count: actionsExecuted,
                            actions_total: actions.length,
                            failed_actions: 1,
                            failed_action_indexes: [actionIndex],
                            completed_action_indexes: [...completedActionIndexes].sort((a, b) => a - b),
                            skipped_action_indexes: skippedActionIndexes,
                            newly_completed_action_indexes: newlyCompletedActionIndexes,
                            event_id: event.id
                        };
                        await pool.query(
                            `INSERT INTO rule_execution_log (rule_id, event_id, trigger_event, result, error, output, trusted_qa_run_public_id, business_context)
                             VALUES ($1, $2, $3, 'error', $4, $5, $6, $7)`,
                            [
                                rule.id,
                                event.id,
                                event.event_type,
                                actionErr.message,
                                JSON.stringify(failureOutput),
                                trustedQaRunPublicId, bookingContext
                            ]
                        );
                        throw new RuleActionFailure(
                            `Rule ${rule.code || rule.id} action ${action.type || actionIndex} failed: ${actionErr.message}`,
                            {
                                ruleId: rule.id,
                                ruleCode: rule.code,
                                actionIndex,
                                completedActionIndexes: failureOutput.completed_action_indexes
                            }
                        );
                    }
                }

                const allActionsAlreadyCompleted = actions.length > 0 && skippedActionIndexes.length === actions.length;
                if (allActionsAlreadyCompleted) {
                    acceptedActions++;
                }
                if (actions.length === 0) {
                    sawNoop = true;
                }

                await pool.query(
                    `INSERT INTO rule_execution_log (rule_id, event_id, trigger_event, result, output, trusted_qa_run_public_id, business_context)
                     VALUES ($1, $2, $3, 'success', $4, $5, $6)`,
                    [
                        rule.id,
                        event.id,
                        event.event_type,
                        JSON.stringify({
                            actions_count: actionsExecuted,
                            actions_total: actions.length,
                            skipped_action_indexes: skippedActionIndexes,
                            completed_action_indexes: [...completedActionIndexes].sort((a, b) => a - b),
                            outcome: actions.length === 0 ? 'no_action' : 'accepted',
                            event_id: event.id
                        }),
                        trustedQaRunPublicId, bookingContext
                    ]
                );
                applied++;
            } catch (ruleErr) {
                if (!(ruleErr instanceof RuleActionFailure)) {
                    await pool.query(
                        `INSERT INTO rule_execution_log (rule_id, event_id, trigger_event, result, error, output, trusted_qa_run_public_id, business_context)
                         VALUES ($1, $2, $3, 'error', $4, $5, $6, $7)`,
                        [
                            rule.id,
                            event.id,
                            event.event_type,
                            ruleErr.message,
                            JSON.stringify({ event_id: event.id }),
                            trustedQaRunPublicId, bookingContext
                        ]
                    );
                }
                throw ruleErr;
            }
        }

        // Mark event as processed
        const convergenceOutcome = internalResult?.outcome
            || (acceptedActions > 0 ? 'accepted' : (sawNoop || applied === 0 ? 'no_action' : 'processed'));
        await pool.query(
            `UPDATE event_queue
             SET status = 'processed',
                 processed_at = NOW(),
                 convergence_status = COALESCE($2, convergence_status, 'processed'),
                 failure_class = NULL,
                 terminal_at = NULL,
                 last_error = NULL,
                 last_convergence_at = NOW()
             WHERE id = $1`,
            [event.id, convergenceOutcome]
        );
    } catch (err) {
        log.error('Process rules error', err);
        const classification = classifyEventProcessingError(event, err);
        const status = classification.terminal ? 'terminal_failed' : 'failed';
        const convergenceStatus = classification.terminal ? 'terminal_failed' : 'retryable_failed';
        await pool.query(
            `UPDATE event_queue
             SET status = $1,
                 convergence_status = $2,
                 failure_class = $3,
                 last_error = $4,
                 attempts = attempts + 1,
                 terminal_at = CASE WHEN $5 THEN NOW() ELSE terminal_at END,
                 last_convergence_at = NOW()
             WHERE id = $6`,
            [
                status,
                convergenceStatus,
                classification.failureClass,
                classification.message,
                classification.terminal,
                event.id
            ]
        ).catch(() => {});
    }
    return applied;
}

async function getCompletedRuleActionIndexes(ruleId, eventId) {
    if (!ruleId || !eventId) return new Set();
    const completed = new Set();
    const result = await pool.query(
        `SELECT output
         FROM rule_execution_log
         WHERE rule_id = $1 AND event_id = $2
         ORDER BY executed_at ASC, id ASC`,
        [ruleId, eventId]
    );
    for (const row of result.rows || []) {
        const output = typeof row.output === 'string' ? safeParseJson(row.output) : row.output;
        const indexes = Array.isArray(output?.completed_action_indexes)
            ? output.completed_action_indexes
            : [];
        for (const index of indexes) {
            const numeric = Number(index);
            if (Number.isInteger(numeric) && numeric >= 0) completed.add(numeric);
        }
    }
    return completed;
}

function safeParseJson(value) {
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
}

async function processInternalEventHandler(event) {
    if (!event?.event_type || !event.event_type.startsWith('guardian.')) return false;
    const { processGuardianDeliveryEvent } = require('./guardianDelivery');
    return processGuardianDeliveryEvent(event);
}

function classifyEventProcessingError(event, err) {
    if (event?.event_type === 'finance.income' && ['finance_notifications_not_migrated',
        'finance_notification_scope_unavailable'].includes(err?.code)) {
        const terminal = err.code === 'finance_notifications_not_migrated';
        return { retryable: !terminal, terminal, failureClass: err.code, message: err.message };
    }
    if (event?.event_type?.startsWith('guardian.')) {
        const { classifyGuardianDeliveryError } = require('./guardianDelivery');
        return classifyGuardianDeliveryError(err);
    }
    return {
        retryable: true,
        terminal: false,
        failureClass: 'rule_processing_failed',
        message: err?.message || 'Event processing failed'
    };
}

// The action fails, so the queue of events runs it again when the groups of the companies can be read.
function assertGroupKnown(result) {
    if (result?.retryable) throw new Error('The group of the company is not known');
}

/**
 * Execute a single rule action.
 * Supported types: create_task, send_telegram, create_print_job, escalate, log
 */
async function executeAction(action, payload, event, rule) {
    const type = action.type;
    const trustedQaRunPublicId = trustedQaRunPublicIdFromPayload(payload);
    const company = ['create_task', 'log', 'event_card'].includes(type) ? null : await eventCompany(payload);
    // A common rule of Park about an event of the CRM is a standard notice, a rule of the other company is not.
    const standardNotice = isParkRule(rule);
    if (company && ruleActionWritesToPark(action) && company !== DEFAULT_BUSINESS_CONTEXT
        && !(standardNotice && sendsStandardNotices(company)
            // A company with an own group gets the notice there and nothing in the chat or the print queue of Park.
            && (['send_telegram', 'escalate'].includes(type) || !(await companyGroup(company))))) {
        log.info(`Action ${type} skipped: the event belongs to another company`);
        return;
    }

    switch (type) {
        case 'create_task': {
            const title = interpolate(action.title || 'Auto-task', payload);
            const description = interpolate(action.description || '', payload);
            const bookingSourceId = payload?.booking_id || payload?.bookingId || null;
            const { createTask } = require('./taskEngine');
            const fields = {
                title,
                description,
                date: new Date().toISOString().slice(0, 10),
                priority: action.priority || 'normal',
                assigned_to: action.assigned_to || null,
                created_by: 'rule_engine',
                created_by_user_id: null,
                category: action.category || 'admin',
                source_type: bookingSourceId ? 'booking' : 'manual',
                source_id: bookingSourceId ? String(bookingSourceId) : null,
                control_meta: buildMachineTaskControlMetaPatch('event_rule_engine', {
                    ruleCode: action.rule_code || event?.event_type || null,
                    eventId: event?.id || null,
                    lifecycleAutoArchivePolicy: bookingSourceId ? MACHINE_AUTO_ARCHIVE_POLICY_CANCELLED_BOOKING : null
                }),
                duplicateMode: 'skip'
            };
            const operation = event?.event_type?.startsWith('booking.') && legacyTaskOperation(action);
            const context = payload.business_context || payload.businessContext || 'event_genix';
            if (bookingSourceId && event?.event_type?.startsWith('booking.')) fields.businessContext = context;
            const preparation = bookingSourceId && bookingPreparationOperation(action, event?.event_type, rule?.code);
            if (preparation && context === 'event_genix') {
                const claimedContext = payload.business_context || payload.businessContext;
                const stored = claimedContext ? null : await pool.query(
                    "SELECT COALESCE(business_context, 'event_genix') AS business_context FROM bookings WHERE id = $1", [bookingSourceId]
                );
                if (claimedContext || stored.rows[0]?.business_context === context) {
                    if (event.event_type !== 'booking.day_of') return;
                    return ensureDayOfBookingPreparation(pool, {
                        businessContext: context, bookingId: bookingSourceId,
                        bookingDate: payload.bookingDate, operation: preparation, fields: booking => {
                            const current = { ...payload, room: booking.room, label: booking.label,
                                programName: booking.program_name, time: booking.time, date: booking.date };
                            return {
                                ...fields, title: interpolate(action.title || 'Auto-task', current),
                                description: interpolate(action.description || '', current).replace(/\\n/g, '\n')
                            };
                        }
                    }, createTask);
                }
            }
            if (bookingSourceId && rule?.code === 'booking_cleaning_auto' && operation === 'cleaning') {
                const result = await ensureBookingCleaningTask(pool, { bookingId: bookingSourceId, businessContext: context, fields }, createTask);
                return result.task;
            }
            if (bookingSourceId && operation) {
                const result = await createBookingActionOnce(pool, {
                    operation, businessContext: context, bookingId: bookingSourceId, fields,
                    defer: (client, canonical) => managedBookingRule(client, context, operation, canonical)
                }, createTask);
                return result.task;
            }
            const task = await createTask(fields);
            if (task?.duplicateSkipped) {
                log.info(`Action: skip duplicate task "${title}" (exists: #${task.id})`);
                break;
            }
            log.info(`Action: created task "${title}"`);
            break;
        }

        case 'send_telegram': {
            const { sendTelegramMessage, getConfiguredChatId } = require('./telegram');
            const message = interpolate(action.template || action.message || '', payload);
            const usesCustomerChat = action.use_customer_chat === true;
            const customerChatId = usesCustomerChat ? customerTelegramChatIdFromPayload(payload) : null;
            const chatId = action.chat_id || customerChatId || (!usesCustomerChat ? await getConfiguredChatId() : null);
            if (chatId && message) {
                assertGroupKnown(await sendTelegramMessage(chatId, message, {
                    company, standardNotice, ...(customerChatId && chatId === customerChatId ? { purpose: 'customer' } : {})
                }));
                log.info(usesCustomerChat ? 'Action: sent Telegram message to customer chat' : `Action: sent Telegram message to ${chatId}`);
            }
            break;
        }

        case 'create_print_job': {
            const templateCode = action.template_code;
            if (!templateCode) break;
            const tpl = await pool.query('SELECT id FROM print_templates WHERE code = $1 AND is_active = true', [templateCode]);
            if (tpl.rows.length > 0) {
                await pool.query(
                    `INSERT INTO print_jobs (template_id, job_type, status, data, printed_by)
                     VALUES ($1, $2, 'queued', $3, 'rule_engine')`,
                    [tpl.rows[0].id, action.job_type || 'print', JSON.stringify(payload)]
                );
                log.info(`Action: created print job for template ${templateCode}`);
            }
            break;
        }

        case 'escalate': {
            const { sendTelegramMessage, getConfiguredChatId } = require('./telegram');
            const chatId = await getConfiguredChatId();
            if (chatId) {
                const severity = action.severity || 'medium';
                const icon = severity === 'high' ? '🔴' : severity === 'critical' ? '🚨' : '⚠️';
                const msg = `${icon} <b>Ескалація</b>\n\nПодія: ${event.event_type}\nСерйозність: ${severity}\n${action.message || ''}`;
                assertGroupKnown(await sendTelegramMessage(chatId, msg, { company, standardNotice }));
            }
            break;
        }

        case 'log': {
            const message = interpolate(action.message || '', payload);
            log.info(`Rule log: ${message}`);
            break;
        }

        case 'event_card':
            await require('./chatCards/cards').runCardAction(action, payload, event);
            break;

        case 'chat_message': {
            // A confirmation has its own chat message (booking.confirmed).
            if (event.event_type === 'booking.created' && (payload.banquet_parent_id || payload.status === 'preliminary'
                || payload.announced_by === 'confirmation')) break;
            const channelId = action.channel_id
                || (action.channel_name
                    ? (await pool.query(`SELECT id FROM chat_channels WHERE name ILIKE $1 LIMIT 1`,
                                        [`%${action.channel_name}%`])).rows[0]?.id
                    : null);
            if (!channelId) { log.warn('chat_message: channel not found'); break; }
            const sysRes = await pool.query(`SELECT id FROM users WHERE username = 'system' LIMIT 1`);
            const sysUserId = sysRes.rows[0]?.id;
            if (!sysUserId) { log.warn('chat_message: system user not found'); break; }
            const message = formatChatSystemMessage(action.template || action.message || '', payload, interpolate);
            if (!message.trim()) break;
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const seq = await nextChatSeq(client, channelId);
                await client.query(
                    `INSERT INTO chat_messages (channel_id, user_id, seq, content, created_at, trusted_qa_run_public_id)
                     VALUES ($1, $2, $3, $4, NOW(), $5)`,
                    [channelId, sysUserId, seq, message, trustedQaRunPublicId]
                );
                await client.query('COMMIT');
                log.info(`chat_message: #${channelId} seq=${seq} "${message.slice(0, 50)}"`);
            } catch (e) {
                await client.query('ROLLBACK');
                log.error(`chat_message insert failed: ${e.message}`);
            } finally {
                client.release();
            }
            break;
        }

        default:
            log.warn(`Unknown action type: ${type}`);
    }
}

/**
 * Simple template interpolation: replaces {key} with payload values.
 */
function interpolate(template, payload) {
    const source = payload?.nps_score !== undefined
        ? String(template).replace(/\{rating\}\/5/g, '{nps_score}/10')
        : String(template);
    return source.replace(/\{(\w+)\}/g, (_, key) => {
        return payload[key] !== undefined ? String(payload[key]) : `{${key}}`;
    });
}

function customerTelegramChatIdFromPayload(payload) {
    const text = String(payload?.telegramChatId || payload?.telegram_chat_id || '').trim();
    return /^[0-9]{5,20}$/.test(text) ? text : null;
}

/**
 * Take a failed event by hand and run it now. The claim is atomic, so repeated clicks and the
 * scheduler never run it twice; actions that already succeeded are skipped by processEventRules.
 * If it fails again, the scheduler continues with the usual attempts.
 * Returns the event after the run, or null when it is not in the failed state.
 */
async function retryFailedEvent(id) {
    const claimed = await pool.query(
        `UPDATE event_queue
         SET status = 'pending',
             convergence_status = 'retry_scheduled',
             attempts = 0,
             last_error = NULL,
             next_retry_at = NOW() + INTERVAL '1 minute',
             last_convergence_at = NOW()
         WHERE id = $1 AND status = 'failed'
         RETURNING *`,
        [id]
    );
    if (!claimed.rows.length) return null;
    await processEventRules(claimed.rows[0]);
    const current = await pool.query('SELECT * FROM event_queue WHERE id = $1', [id]);
    return current.rows[0] || claimed.rows[0];
}

/**
 * Retry failed events that haven't exceeded max_attempts.
 * Called by the scheduler every minute.
 */
async function processFailedEvents() {
    const result = await pool.query(
        `SELECT * FROM event_queue
         WHERE status = 'failed'
           AND attempts < max_attempts
           AND (next_retry_at IS NULL OR next_retry_at <= NOW())
         ORDER BY created_at ASC
         LIMIT 10`
    );

    for (const event of result.rows) {
        // Exponential backoff: 2^attempts minutes
        const backoffMinutes = Math.pow(2, event.attempts);
        const claimed = await pool.query(
            `UPDATE event_queue
             SET status = 'pending',
                 convergence_status = 'retry_scheduled',
                 next_retry_at = NOW() + INTERVAL '1 minute' * $1,
                 last_convergence_at = NOW()
             WHERE id = $2 AND status = 'failed'
               AND (next_retry_at IS NULL OR next_retry_at <= NOW())`,
            [backoffMinutes, event.id]
        );
        // A manual retry took it first.
        if (claimed.rowCount === 0) continue;

        // Re-process
        processEventRules(event).catch(err =>
            log.error(`Retry failed for event ${event.id}: ${err.message}`)
        );
    }

    const deadLetterMoved = await moveFailedEventsToDeadLetter();

    if (result.rows.length > 0 || deadLetterMoved > 0) {
        log.info(`Event queue: ${result.rows.length} retried, ${deadLetterMoved} moved to DLQ`);
    }
}

async function moveFailedEventsToDeadLetter() {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const deadResult = await client.query(
            `SELECT id, event_type, payload, last_error, idempotency_key,
                    attempts, max_attempts, failure_class, status
             FROM event_queue
             WHERE status = 'terminal_failed'
                OR (status = 'failed' AND attempts >= max_attempts)
             ORDER BY created_at ASC
             LIMIT 100
             FOR UPDATE SKIP LOCKED`
        );

        for (const dead of deadResult.rows) {
            const failureClass = dead.failure_class
                || (dead.status === 'failed' ? 'max_attempts_exceeded' : 'terminal_failed');
            await client.query(
                `INSERT INTO event_dead_letter (
                    original_event_id, event_type, payload, error, idempotency_key,
                    attempts, max_attempts, failure_class, terminal_reason
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
                [
                    dead.id,
                    dead.event_type,
                    dead.payload,
                    dead.last_error,
                    dead.idempotency_key,
                    dead.attempts || 0,
                    dead.max_attempts || 0,
                    failureClass,
                    dead.last_error || failureClass
                ]
            );
            await client.query('DELETE FROM event_queue WHERE id = $1', [dead.id]);
            log.warn(`Event ${dead.id} moved to dead letter: ${dead.event_type}`);
        }

        await client.query('COMMIT');
        return deadResult.rows.length;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

/**
 * v38.4.0: Publish event within an existing DB transaction (outbox pattern).
 * The event is written to outbox_events in the same transaction as business data.
 * A relay worker (processOutbox) will later deliver it to the event queue.
 *
 * @param {import('pg').PoolClient} client - Active DB client with open transaction
 * @param {string} eventType - Event type (e.g., 'booking.created')
 * @param {object} payload - Event payload
 * @param {string} aggregateType - Domain entity type (e.g., 'booking', 'review')
 * @param {string} aggregateId - Entity ID (e.g., 'BK-2026-0001')
 * @param {string} [idempotencyKey] - Optional dedup key
 */
async function publishInTransaction(client, eventType, payload, aggregateType, aggregateId, idempotencyKey) {
    const key = idempotencyKey || `${eventType}_${aggregateId}_${Date.now()}`;
    await client.query(
        `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload, idempotency_key)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [aggregateType, aggregateId, eventType, JSON.stringify(payload || {}), key]
    );
}

/**
 * v38.4.0: Outbox relay — pick unpublished events from outbox, publish to event queue.
 * Should be called by scheduler every few seconds.
 * Uses SELECT ... FOR UPDATE SKIP LOCKED for safe concurrent processing.
 */
async function processOutbox() {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const result = await client.query(
            `SELECT id, event_type, payload, idempotency_key, aggregate_type, aggregate_id,
                    occurred_at AT TIME ZONE current_setting('TimeZone') AS occurred_at
             FROM outbox_events
             WHERE published_at IS NULL AND publish_attempts < 5
             ORDER BY occurred_at ASC, id ASC
             LIMIT 20
             FOR UPDATE SKIP LOCKED`
        );

        if (result.rows.length === 0) {
            await client.query('COMMIT');
            return 0;
        }

        let published = 0;
        const eventsToProcess = [];
        const { DAY_TASK_EVENTS, enqueueBookingDayTaskRuns } = require('./bookingDayTaskRuns');
        const bookingRows = result.rows.filter(row => DAY_TASK_EVENTS.includes(row.event_type) && row.aggregate_type === 'booking'
            && row.payload?.booking_id && /^[a-z0-9_-]{1,64}$/.test(row.payload?.business_context || ''));
        if (bookingRows.length) {
            const { storeKey } = require('./bookingTaskRuleStore');
            // Keep rule activation, relay snapshots and worker ownership serialized per business.
            // Ordering the locks prevents two relay batches from taking business locks in reverse order.
            const contexts = [...new Set(bookingRows.map(row => row.payload.business_context))].sort();
            for (const context of contexts) {
                await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [storeKey(context)]);
            }
        }
        for (const row of result.rows) {
            const schedulesBookingDayTask = bookingRows.includes(row);
            // A failed SQL statement aborts the transaction until this row is rolled back.
            await client.query('SAVEPOINT outbox_row');
            try {
                if (schedulesBookingDayTask) {
                    await enqueueBookingDayTaskRuns(client, row);
                }
                // Publish to event_queue (the actual event store)
                const eqResult = await client.query(
                    `INSERT INTO event_queue (event_type, payload, idempotency_key)
                     VALUES ($1, $2, $3)
                     ON CONFLICT (idempotency_key) DO NOTHING
                     RETURNING id`,
                    [row.event_type, row.payload, row.idempotency_key]
                );

                // Mark as published
                await client.query(
                    'UPDATE outbox_events SET published_at = NOW() WHERE id = $1',
                    [row.id]
                );

                await client.query('RELEASE SAVEPOINT outbox_row');
                if (eqResult.rows.length > 0) {
                    eventsToProcess.push({
                        id: eqResult.rows[0].id,
                        event_type: row.event_type,
                        payload: row.payload,
                        idempotency_key: row.idempotency_key
                    });
                }

                published++;
            } catch (err) {
                await client.query('ROLLBACK TO SAVEPOINT outbox_row');
                await client.query('RELEASE SAVEPOINT outbox_row');
                await client.query(
                    'UPDATE outbox_events SET publish_attempts = publish_attempts + 1, last_error = $1 WHERE id = $2',
                    [err.message.slice(0, 500), row.id]
                );
                log.error(`Outbox relay failed for event ${row.id}: ${err.message}`);
            }
        }

        await client.query('COMMIT');
        for (const event of eventsToProcess) {
            setImmediate(() => {
                processEventRules(event).catch(err =>
                    log.error(`Outbox rule processing failed for event ${event.id}: ${err.message}`)
                );
            });
        }
        if (published > 0) {
            log.info(`Outbox relay: ${published}/${result.rows.length} events published`);
        }
        return published;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        log.error('processOutbox error', err);
        return 0;
    } finally {
        client.release();
    }
}

/**
 * v38.4.0: Cleanup old published outbox events (retention: 7 days)
 */
async function cleanupOutbox() {
    try {
        const result = await pool.query(
            `DELETE FROM outbox_events
             WHERE published_at IS NOT NULL AND published_at < NOW() - INTERVAL '7 days'
             RETURNING id`
        );
        if (result.rowCount > 0) {
            log.info(`Outbox cleanup: ${result.rowCount} old events removed`);
        }
        return result.rowCount;
    } catch (err) {
        if (!err.message.includes('does not exist')) {
            log.error('cleanupOutbox error', err);
        }
        return 0;
    }
}

module.exports = { publish, publishInTransaction, processEventRules, processFailedEvents, retryFailedEvent, processOutbox, cleanupOutbox };
