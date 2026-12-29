/**
 * services/bookingAutomation.js — Event-driven booking automation engine
 * v8.3: Creates tasks and sends Telegram messages based on automation rules
 * v12.6: Added notify_contractor action type with confirmation buttons
 *
 * Architecture: Observer pattern — when a booking is created, the engine
 * checks all active rules and executes matching actions.
 *
 * Principle: "Don't hardcode business logic" — rules stored in DB,
 * engine only knows HOW to execute actions, not WHAT to execute.
 */
const { pool } = require('../db');
const { sendTelegramMessage, getConfiguredChatId, telegramRequest } = require('./telegram');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { legacyConfigBusinessSql } = require('./legacyBookingRuleScope');
const { insertHistory } = require('./historyLog');
const { createLogger } = require('../utils/logger');
const { bookingTshirtSizes } = require('./bookingTshirtSizes');
const { hasConfirmedTshirtSizes } = require('./bookingTshirtTaskSync');
const { createBookingActionOnce } = require('./bookingTaskOccurrence');
const { legacyGroupOperation, legacyTaskOperation, managedBookingRule, matchesCondition } = require('./bookingLegacyActions');
const { CLIENT_PINATA_FILLER_LABEL, isClientOwnedPinataFiller } = require('./pinataMode');
const {
    MACHINE_AUTO_ARCHIVE_POLICY_CANCELLED_BOOKING,
    buildMachineTaskControlMetaPatch
} = require('./taskAutomationPolicy');

const log = createLogger('Automation');

function getTaskEngine() {
    return require('./taskEngine');
}

function formatPinataFillerPlaceholder(booking = {}) {
    const fillerNumber = booking.pinataFillerNumber || booking.pinata_filler_number;
    const filler = booking.pinataFiller || booking.pinata_filler;
    if (isClientOwnedPinataFiller(fillerNumber) || isClientOwnedPinataFiller(filler)) {
        return CLIENT_PINATA_FILLER_LABEL;
    }
    if (filler) return filler;
    return fillerNumber ? `№${fillerNumber}` : '';
}

function bookingBusinessContext(booking) {
    return booking?.businessContext || booking?.business_context || DEFAULT_BUSINESS_CONTEXT;
}

async function businessContextForBookingId(bookingId) {
    try {
        const result = await pool.query(
            "SELECT COALESCE(business_context, 'event_genix') AS business_context FROM bookings WHERE id = $1 LIMIT 1",
            [bookingId]
        );
        return result.rows[0]?.business_context || DEFAULT_BUSINESS_CONTEXT;
    } catch {
        return DEFAULT_BUSINESS_CONTEXT;
    }
}

async function clearContractorInlineKeyboard(chatId, messageId) {
    if (!chatId || !messageId) return;
    try {
        await telegramRequest('editMessageReplyMarkup', {
            chat_id: chatId,
            message_id: messageId,
            reply_markup: { inline_keyboard: [] }
        });
    } catch (err) {
        log.warn(`Contractor callback reply markup cleanup failed: ${err.message}`);
    }
}

/**
 * Replace placeholders in template strings with booking data.
 * Placeholders: {date}, {time}, {programName}, {pinataFiller}, {kidsCount},
 *               {room}, {groupName}, {createdBy}, {label}, {notes}, {tshirtSizes}
 */
function interpolate(template, booking) {
    if (!template) return '';

    const sizes = bookingTshirtSizes(booking.extraData ?? booking.extra_data);
    const tshirtStr = Array.from(sizes, ([size, count]) => `${size}×${count}`).join(', ') || 'не вказано';

    return template
        .replace(/\{date\}/g, booking.date || '')
        .replace(/\{time\}/g, booking.time || '')
        .replace(/\{programName\}/g, booking.programName || booking.program_name || '')
        .replace(/\{pinataFiller\}/g, formatPinataFillerPlaceholder(booking))
        .replace(/\{kidsCount\}/g, booking.kidsCount || booking.kids_count || '?')
        .replace(/\{room\}/g, booking.room || '')
        .replace(/\{groupName\}/g, booking.groupName || booking.group_name || '')
        .replace(/\{createdBy\}/g, booking.createdBy || booking.created_by || '')
        .replace(/\{label\}/g, booking.label || '')
        .replace(/\{notes\}/g, booking.notes || '')
        .replace(/\{tshirtSizes\}/g, tshirtStr);
}

/**
 * Calculate the task date based on booking date and days_before offset.
 * If days_before=3 and booking is on 2024-02-15, task date is 2024-02-12.
 */
function calculateTaskDate(bookingDate, daysBefore) {
    if (!daysBefore || daysBefore <= 0) return bookingDate;
    const date = new Date(bookingDate + 'T12:00:00');
    date.setDate(date.getDate() - daysBefore);
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/**
 * Execute a single action for a matched rule.
 * Action types: create_task, telegram_group, notify_contractor
 */
async function executeAction(action, booking, rule) {
    switch (action.type) {
        case 'create_task':
            return executeCreateTask(action, booking, rule);
        case 'telegram_group':
            return executeTelegramGroup(action, booking);
        case 'notify_contractor':
            return executeNotifyContractor(action, booking, rule);
        default:
            log.warn(`Unknown action type: ${action.type}`);
            return false;
    }
}

/**
 * Action: create_task — insert a task into the tasks table
 */
function positiveIntegerOrNull(value) {
    if (value === null || value === undefined || value === '') return null;
    const numeric = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isInteger(numeric) || numeric <= 0) return null;
    return numeric;
}

function pickDefined(source, keys) {
    for (const key of keys) {
        if (source[key] !== undefined) return source[key];
    }
    return undefined;
}

function mergeControlMeta(base, patch) {
    const normalizedBase = base && typeof base === 'object' && !Array.isArray(base) ? base : {};
    return { ...normalizedBase, ...patch };
}

async function executeCreateTask(action, booking, rule, operation = null) {
    const title = interpolate(action.title, booking);
    const taskDate = calculateTaskDate(booking.date, rule.days_before);
    const bookingId = booking.id || null;
    const businessContext = bookingBusinessContext(booking);
    const requestedContext = pickDefined(action, ['businessContext', 'business_context']);
    if (bookingId && requestedContext && requestedContext !== businessContext) {
        log.warn('Booking task skipped for a mismatched business', { ruleId: rule.id });
        return { disposition: 'context_mismatch' };
    }
    const ownerUserId = positiveIntegerOrNull(pickDefined(action, ['owner_user_id', 'ownerUserId']));
    const triggerActor = booking.createdBy || booking.created_by || null;
    const controlMeta = mergeControlMeta(action.control_meta, buildMachineTaskControlMetaPatch('booking_automation', {
        triggerActor,
        ruleCode: rule.code || rule.name || null,
        ruleId: rule.id || null,
        lifecycleAutoArchivePolicy: bookingId ? MACHINE_AUTO_ARCHIVE_POLICY_CANCELLED_BOOKING : null
    }));

    const taskPayload = {
        title,
        date: taskDate,
        status: 'todo',
        priority: action.priority || 'normal',
        category: action.category || 'purchase',
        created_by: 'rule_engine',
        created_by_user_id: null,
        type: 'auto_complete',
        source_type: bookingId ? 'booking' : 'manual',
        source_id: bookingId ? String(bookingId) : null,
        businessContext,
        control_meta: controlMeta,
        duplicateMode: 'skip'
    };

    const passthroughFields = [
        'assigned_to', 'owner', 'deadline', 'time_window_start', 'time_window_end',
        'visibility', 'task_type', 'task_mode', 'task_kind', 'control_policy',
        'source_entity_type', 'source_entity_id', 'source_module'
    ];
    for (const field of passthroughFields) {
        if (action[field] !== undefined) taskPayload[field] = action[field];
    }
    if (ownerUserId) taskPayload.owner_user_id = ownerUserId;

    if (operation && bookingId) {
        const preparation = ['pinata_print', 'tshirt_sizes', 'tshirt_order'].includes(operation);
        return createBookingActionOnce(pool, {
            operation, businessContext, bookingId,
            // A delayed confirmation can finish after the booking moved, was
            // cancelled or went back to preliminary. Read it under the task lock.
            fields: canonical => preparation ? {
                ...taskPayload,
                date: calculateTaskDate(canonical.date, rule.days_before),
                title: interpolate(action.title, { ...booking, date: canonical.date, time: canonical.time })
            } : taskPayload,
            defer: (client, canonical) => {
                if (preparation && (canonical.status !== 'confirmed' || !matchesCondition(rule.trigger_condition, canonical))) return true;
                return operation === 'tshirt_sizes'
                    ? hasConfirmedTshirtSizes(canonical) : managedBookingRule(client, businessContext, operation, canonical);
            }
        }, getTaskEngine().createTask);
    }
    const task = await getTaskEngine().createTask(taskPayload);
    log.info(`Auto-task created: "${title}" for ${taskDate} (rule: ${rule.name})`);
    return { disposition: task?.duplicateSkipped ? 'existing' : 'created', task };
}

/**
 * Action: telegram_group — send a message to the configured Telegram group
 */
async function executeTelegramGroup(action, booking) {
    const text = interpolate(action.template, booking);
    const chatId = await getConfiguredChatId();
    if (!chatId) {
        log.warn('No Telegram chat configured, skipping group message');
        return;
    }
    const result = await sendTelegramMessage(chatId, text, { company: bookingBusinessContext(booking), parse_mode: 'HTML' });
    if (result && result.ok) {
        log.info(`Auto-telegram sent for booking ${booking.id}`);
    }
    if (result?.reason === 'other_company') return false;
}

/**
 * Action: notify_contractor — send a personal Telegram message to a contractor
 * with inline confirmation buttons (Прийнято / Відхилено)
 */
async function executeNotifyContractor(action, booking, rule) {
    const contractorId = action.contractor_id;
    if (!contractorId) {
        log.warn(`notify_contractor action has no contractor_id (rule: ${rule.name})`);
        return;
    }

    const contractorResult = await pool.query(
        'SELECT * FROM contractors WHERE id = $1 AND is_active = true',
        [contractorId]
    );

    if (contractorResult.rows.length === 0) {
        log.warn(`Contractor ${contractorId} not found or inactive (rule: ${rule.name})`);
        return;
    }

    const contractor = contractorResult.rows[0];
    if (!contractor.telegram_chat_id) {
        log.warn(`Contractor "${contractor.name}" has no Telegram chat_id (rule: ${rule.name})`);
        return;
    }

    const text = interpolate(action.template, booking);

    // Send message with inline confirmation buttons
    const payload = {
        chat_id: contractor.telegram_chat_id,
        text: text,
        parse_mode: 'HTML',
        reply_markup: {
            inline_keyboard: [[
                { text: '✅ Прийнято', callback_data: `ctr_accept:${booking.id}:${contractorId}` },
                { text: '❌ Відхилено', callback_data: `ctr_reject:${booking.id}:${contractorId}` }
            ]]
        }
    };

    // The contractors are records of Park.
    const result = await telegramRequest('sendMessage', payload,
        { company: bookingBusinessContext(booking), recipientCompany: DEFAULT_BUSINESS_CONTEXT });

    if (result && result.ok) {
        // Log notification
        await pool.query(
            `INSERT INTO contractor_notifications (contractor_id, booking_id, rule_id, message_id, status)
             VALUES ($1, $2, $3, $4, 'sent')`,
            [contractorId, booking.id, rule.id, result.result?.message_id || null]
        );
        log.info(`Contractor "${contractor.name}" notified for booking ${booking.id} (rule: ${rule.name})`);
    } else {
        log.warn(`Failed to notify contractor "${contractor.name}" for booking ${booking.id}`);
    }
    if (result?.reason === 'other_company') return false;
}

/**
 * Handle contractor callback response (accept/reject)
 * Called from webhook handler when contractor presses inline button
 */
async function handleContractorCallback(action, bookingId, contractorId, callbackQueryId, chatId, messageId) {
    try {
        const status = action === 'ctr_accept' ? 'accepted' : 'rejected';
        const statusText = action === 'ctr_accept' ? '✅ Прийнято' : '❌ Відхилено';

        // The answer counts only from the chat where this contractor receives orders.
        const contractorResult = await pool.query('SELECT name, telegram_chat_id FROM contractors WHERE id = $1', [contractorId]);
        const contractor = contractorResult.rows[0];
        if (!contractor?.telegram_chat_id || String(contractor.telegram_chat_id) !== String(chatId)) {
            await telegramRequest('answerCallbackQuery', {
                callback_query_id: callbackQueryId,
                text: 'Ця кнопка лише для підрядника',
                show_alert: true
            });
            return;
        }

        // Update notification status
        const updateResult = await pool.query(
            `UPDATE contractor_notifications SET status = $1, responded_at = NOW()
             WHERE contractor_id = $2 AND booking_id = $3 AND status = 'sent'
             RETURNING id`,
            [status, contractorId, bookingId]
        );
        const updatedCount = updateResult?.rowCount ?? updateResult?.rows?.length ?? 0;
        if (updatedCount === 0) {
            await telegramRequest('answerCallbackQuery', {
                callback_query_id: callbackQueryId,
                text: 'Запит вже оброблено'
            });
            await clearContractorInlineKeyboard(chatId, messageId);
            return;
        }

        const contractorName = contractor.name || 'Підрядник';

        // Answer callback
        await telegramRequest('answerCallbackQuery', {
            callback_query_id: callbackQueryId,
            text: statusText
        });

        await clearContractorInlineKeyboard(chatId, messageId);

        // Notify admin group about contractor response
        const groupChatId = await getConfiguredChatId();
        if (groupChatId) {
            const notifText = action === 'ctr_accept'
                ? `✅ <b>Підрядник ${contractorName}</b> прийняв замовлення для бронювання ${bookingId}`
                : `❌ <b>Підрядник ${contractorName}</b> відхилив замовлення для бронювання ${bookingId}`;
            await sendTelegramMessage(groupChatId, notifText, { company: await businessContextForBookingId(bookingId), standardNotice: true, parse_mode: 'HTML' });
        }

        // Log to history
        await insertHistory(pool, {
            businessContext: await businessContextForBookingId(bookingId),
            action: 'contractor_response',
            username: contractorName,
            data: { contractor_id: contractorId, booking_id: bookingId, status }
        }).catch(err => log.error('History log error', err));

        log.info(`Contractor ${contractorName} ${status} booking ${bookingId}`);
    } catch (err) {
        log.error('handleContractorCallback error', err);
        await telegramRequest('answerCallbackQuery', {
            callback_query_id: callbackQueryId,
            text: 'Помилка обробки відповіді',
            show_alert: true
        }).catch(() => {});
    }
}

/**
 * Main entry point: process all automation rules for a new booking.
 * Called after booking INSERT + COMMIT (fire-and-forget pattern).
 */
async function processBookingAutomation(booking) {
    if (!booking || !booking.date || ['preliminary', 'cancelled'].includes(booking.status)) return;

    // v12.6: Skip automation if skip_notification flag is set
    if (booking.skipNotification || booking.skip_notification) {
        log.info(`Automation skipped for booking ${booking.id} (skip_notification=true)`);
        return;
    }

    try {
        const rules = await pool.query(
            `SELECT * FROM automation_rules WHERE is_active = true AND ${legacyConfigBusinessSql('trigger_condition')} = $1`,
            [bookingBusinessContext(booking)]
        );

        let triggered = 0;
        const event = booking._event || 'create';
        for (const rule of rules.rows) {
            // Filter by trigger_type vs event
            if (rule.trigger_type === 'booking_create' && !['create', 'confirm'].includes(event)) continue;
            if (rule.trigger_type === 'booking_confirm' && event !== 'confirm') continue;

            if (matchesCondition(rule.trigger_condition, booking)) {
                const actions = Array.isArray(rule.actions) ? rule.actions : [];
                const typed = new Map(actions.map(action => [action, legacyTaskOperation(action)]).filter(([, operation]) => operation));
                const operations = new Set(typed.values());
                const outcomes = new Map();
                const grouped = [];
                let actionsSucceeded = 0;
                let actionsFailed = 0;
                let actionsSkipped = 0;
                for (const action of actions) {
                    const groupOperation = legacyGroupOperation(action, operations);
                    if (groupOperation) {
                        grouped.push([action, groupOperation]);
                        continue;
                    }
                    try {
                        const operation = typed.get(action);
                        const result = operation
                            ? await executeCreateTask(action, booking, rule, operation)
                            : await executeAction(action, booking, rule);
                        if (operation && (!outcomes.has(operation) || result.disposition === 'created')) {
                            outcomes.set(operation, result.disposition);
                        }
                        if (result === false || result?.disposition === 'context_mismatch') actionsSkipped++;
                        else actionsSucceeded++;
                    } catch (actionErr) {
                        actionsFailed++;
                        log.error(`Action failed (rule: ${rule.name}, type: ${action.type})`, actionErr);
                    }
                }
                for (const [action, operation] of grouped) {
                    if (outcomes.get(operation) !== 'created') {
                        actionsSkipped++;
                        continue;
                    }
                    outcomes.set(operation, 'notified');
                    try {
                        await executeAction(action, booking, rule);
                        actionsSucceeded++;
                    } catch (error) {
                        actionsFailed++;
                        log.error(`Action failed (rule: ${rule.name}, type: ${action.type})`, error);
                    }
                }
                triggered++;

                // Log to history
                await insertHistory(pool, {
                    businessContext: bookingBusinessContext(booking),
                    action: 'automation_triggered',
                    username: booking.createdBy || booking.created_by || 'system',
                    data: {
                        rule_id: rule.id, rule_name: rule.name, booking_id: booking.id,
                        result: actionsFailed ? (actionsSucceeded ? 'partial_failure' : 'failed') : actionsSucceeded ? 'processed' : 'skipped',
                        actions_succeeded: actionsSucceeded, actions_failed: actionsFailed, actions_skipped: actionsSkipped
                    }
                }).catch(err => log.error('History log error', err));
            }
        }

        if (triggered > 0) {
            log.info(`Automation: ${triggered} rule(s) triggered for booking ${booking.id}`);
        }
    } catch (err) {
        // Non-blocking: automation errors should never break booking creation
        log.error('Automation processing error (non-blocking)', err);
    }
}

module.exports = { processBookingAutomation, handleContractorCallback, interpolate, matchesCondition, calculateTaskDate };
