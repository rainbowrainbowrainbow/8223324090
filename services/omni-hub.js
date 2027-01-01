'use strict';

const { pool } = require('../db');
const { businessRecipientSql } = require('./businessUserAccess');
const { broadcastBusinessEvent } = require('./websocket');
const { sendTelegramMessage } = require('./telegram');
const { createLogger } = require('../utils/logger');
const {
  DEFAULT_BUSINESS_CONTEXT,
  normalizeBusinessContext,
  normalizeKnownBusinessContext,
} = require('./businessContext');
const { listConversationLeadLinks } = require('./leadConversationLinks');

const { sendViber } = require('./omni-viber');
const { sendSMS } = require('./omni-sms');
const { sendFacebook } = require('./omni-facebook');
const { sendInstagram } = require('./omni-instagram');
const {
  sendWhatsApp,
  sendWhatsAppTemplate,
  fetchApprovedWhatsAppTemplates,
  prepareWhatsAppTemplateRequest,
  whatsappReplyWindowState,
} = require('./omni-whatsapp');
const { sendTelegramBridgeMessage } = require('./omni-telegram-bridge');
const {
  getOmniAccountStatus,
  getOmniUnavailableMessage,
  getOmniAccountStatusAsync,
  getOmniUnavailableMessageAsync,
} = require('./omni-accounts');
const {
  booleanValue,
  deriveReplySlaState,
  isActiveWaitingReply,
  isDeliveryFailed: failedDeliveryStatus,
} = require('./replySla');
const {
  closeReplyEscalationForMessage,
  updateActiveReplyEscalationTaskForMessage,
} = require('./replyEscalation');

const { logReplyActionEvent, REPLY_ACTION_TYPES } = require('./replyActionHistory');

const logger = createLogger('omni-hub');

const VALID_CHANNELS = ['telegram', 'viber', 'sms', 'facebook', 'instagram', 'whatsapp', 'binotel'];
const VALID_STATUSES = ['open', 'closed', 'pending', 'spam'];
const REPLY_OWNER_ASSIGNABLE_ROLES = ['creator', 'director', 'vice_director', 'senior_manager', 'manager'];
const INBOUND_ONLY_CHANNELS = new Set(['binotel']);
const DELIVERY_STATUS = Object.freeze({
  SAVED: 'saved',
  ATTEMPTED: 'attempted',
  ACCEPTED: 'accepted',
  DELIVERED: 'delivered',
  READ: 'read',
  FAILED: 'failed',
  LATER_FAILED: 'later_failed',
  UNKNOWN: 'unknown',
});
const LIFECYCLE_SUPPORTED_CHANNELS = new Set(['viber', 'sms', 'whatsapp']);
const MAX_NAME_LEN = 255;
const MAX_SEARCH_LEN = 255;

function omniBusinessContext(options = {}) {
  return normalizeBusinessContext(options.businessContext || options.business_context || DEFAULT_BUSINESS_CONTEXT);
}

function scopedConversationCondition(params, businessContext, alias = '') {
  params.push(omniBusinessContext({ businessContext }));
  const column = alias ? `${alias}.business_context` : 'business_context';
  return `COALESCE(${column}, '${DEFAULT_BUSINESS_CONTEXT}') = $${params.length}`;
}

class ChannelUnavailableError extends Error {
  constructor(channel, message) {
    message = message || getOmniUnavailableMessage(channel);
    super(message);
    this.code = 'CHANNEL_UNAVAILABLE';
    this.statusCode = 400;
    this.sendTruth = buildSendTruth('channel_unavailable', {
      channel,
      savedInCrm: false,
      providerAttempted: false,
      providerAccepted: false,
      error: message,
      message,
    });
  }
}

function safeTruncate(str, maxLen) {
  if (!str || typeof str !== 'string') return str;
  return str.length > maxLen ? str.slice(0, maxLen) : str;
}

function normalizeOptionalTimestamp(value) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

function normalizeOptionalPositiveInt(value) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function normalizeReplyExpectationOptions(options = {}) {
  const replyExpected = booleanValue(options.replyExpected ?? options.reply_expected);
  if (!replyExpected) {
    return { replyExpected: false, replyOwner: null, replyOwnerUserId: null, replySlaAt: null };
  }

  return {
    replyExpected: true,
    replyOwner: safeTruncate(String(options.replyOwner || options.reply_owner || '').trim(), 100) || null,
    replyOwnerUserId: normalizeOptionalPositiveInt(options.replyOwnerUserId ?? options.reply_owner_user_id),
    replySlaAt: normalizeOptionalTimestamp(options.replySlaAt || options.reply_sla_at),
  };
}

function normalizeDigits(value) {
  return String(value || '').replace(/\D/g, '');
}

function normalizeChannel(channel) {
  return String(channel || '').toLowerCase();
}

function isSendCapableChannel(channel) {
  const normalized = normalizeChannel(channel);
  return VALID_CHANNELS.includes(normalized) && !INBOUND_ONLY_CHANNELS.has(normalized);
}

function isViberPersonalConversation(conversation) {
  return conversation?.channel === 'viber'
    && conversation?.meta?.connectorType === 'viber_personal_bridge';
}

async function assertRuntimeSendCapable(channel, options = {}) {
  const normalized = normalizeChannel(channel);
  if (!isSendCapableChannel(normalized)) {
    throw new ChannelUnavailableError(normalized);
  }
  const account = await getOmniAccountStatusAsync(normalized, { businessContext: omniBusinessContext(options) });
  if (!account || !account.connected || account.sendCapable === false) {
    throw new ChannelUnavailableError(
      normalized,
      await getOmniUnavailableMessageAsync(normalized, { businessContext: omniBusinessContext(options) })
    );
  }
  return account;
}

function sendTruthMessage(status, details = {}) {
  const channelLabel = details.channel ? String(details.channel) : 'канал';
  const error = details.error ? ` Причина: ${details.error}` : '';
  switch (status) {
    case 'saved':
      return 'Повідомлення збережено в CRM. Зовнішня доставка ще не підтверджена.';
    case 'provider_attempted':
      return 'Повідомлення збережено в CRM. Провайдер прийняв запит. Підтвердження доставки ще немає.';
    case 'provider_delivered':
      return 'Повідомлення доставлено за підтвердженням провайдера.';
    case 'provider_read':
      return 'Провайдер підтвердив перегляд повідомлення.';
    case 'provider_failed_immediate':
      return `Повідомлення збережено в CRM, але ${channelLabel} одразу відхилив або не прийняв відправку.${error}`;
    case 'provider_failed_later':
      return `Провайдер спершу прийняв запит, але пізніше повідомив про недоставку.${error}`;
    case 'provider_unknown':
      return `Повідомлення збережено в CRM. Статус ${channelLabel} невідомий, тому доставку не можна вважати підтвердженою.${error}`;
    case 'channel_unavailable':
      return `${channelLabel} доступний лише для перегляду або не налаштований для відправки з CRM.`;
    default:
      return 'Стан відправки невідомий. Не вважайте повідомлення доставленим без підтвердження.';
  }
}

function buildSendTruth(status, details = {}) {
  return {
    version: 1,
    status,
    channel: details.channel || null,
    savedInCrm: details.savedInCrm !== false,
    providerAttempted: details.providerAttempted === true,
    providerAccepted: details.providerAccepted ?? null,
    deliveryConfirmed: details.deliveryConfirmed === true,
    providerReference: details.providerReference || null,
    lifecycleStatus: details.lifecycleStatus || null,
    providerLifecycleAt: details.providerLifecycleAt || null,
    providerLifecycleEvent: details.providerLifecycleEvent || null,
    providerLifecycleSource: details.providerLifecycleSource || null,
    error: details.error || null,
    message: details.message || sendTruthMessage(status, details),
  };
}

function providerError(delivery) {
  return delivery?.error || delivery?.description || delivery?.status_message || delivery?.response_status || null;
}

function providerReference(delivery) {
  return delivery?.messageId
    || delivery?.messageToken
    || delivery?.commentId
    || delivery?.messages?.[0]?.id
    || delivery?.result?.messages?.[0]?.id
    || delivery?.result?.message_id
    || delivery?.result?.messageId
    || null;
}

function normalizeProviderResult(channel, delivery) {
  const normalized = normalizeChannel(channel);

  if (!isSendCapableChannel(normalized)) {
    return buildSendTruth('channel_unavailable', {
      channel: normalized,
      savedInCrm: false,
      providerAttempted: false,
      providerAccepted: false,
      message: getOmniUnavailableMessage(normalized),
    });
  }

  if (delivery && (delivery.success === true || delivery.ok === true)) {
    return buildSendTruth('provider_attempted', {
      channel: normalized,
      providerAttempted: true,
      providerAccepted: true,
      providerReference: providerReference(delivery),
    });
  }

  if (delivery && !delivery.uncertain && (delivery.success === false || delivery.ok === false)) {
    return buildSendTruth('provider_failed_immediate', {
      channel: normalized,
      providerAttempted: true,
      providerAccepted: false,
      error: providerError(delivery),
    });
  }

  return buildSendTruth('provider_unknown', {
    channel: normalized,
    providerAttempted: true,
    providerAccepted: null,
    error: providerError(delivery) || 'Провайдер не повернув однозначний immediate-result',
  });
}

// ---------------------------------------------------------------------------
// Helpers: snake_case DB rows → camelCase API objects
// ---------------------------------------------------------------------------

function deliveryStatusFromSendTruth(sendTruth) {
  switch (sendTruth?.status) {
    case 'saved':
      return DELIVERY_STATUS.SAVED;
    case 'provider_attempted':
      return DELIVERY_STATUS.ACCEPTED;
    case 'provider_delivered':
      return DELIVERY_STATUS.DELIVERED;
    case 'provider_read':
      return DELIVERY_STATUS.READ;
    case 'provider_failed_immediate':
    case 'channel_unavailable':
      return DELIVERY_STATUS.FAILED;
    case 'provider_failed_later':
      return DELIVERY_STATUS.LATER_FAILED;
    case 'provider_unknown':
      return DELIVERY_STATUS.UNKNOWN;
    default:
      return DELIVERY_STATUS.UNKNOWN;
  }
}

function attemptedDeliveryStatus(deliveryStatus) {
  return [
    DELIVERY_STATUS.ATTEMPTED,
    DELIVERY_STATUS.ACCEPTED,
    DELIVERY_STATUS.DELIVERED,
    DELIVERY_STATUS.READ,
    DELIVERY_STATUS.FAILED,
    DELIVERY_STATUS.LATER_FAILED,
    DELIVERY_STATUS.UNKNOWN,
  ].includes(deliveryStatus);
}

function lifecycleDeliveryStatus(deliveryStatus) {
  return [
    DELIVERY_STATUS.ACCEPTED,
    DELIVERY_STATUS.DELIVERED,
    DELIVERY_STATUS.READ,
    DELIVERY_STATUS.LATER_FAILED,
  ].includes(deliveryStatus);
}

function sendTruthStatusFromDeliveryStatus(deliveryStatus) {
  switch (deliveryStatus) {
    case DELIVERY_STATUS.DELIVERED:
      return 'provider_delivered';
    case DELIVERY_STATUS.READ:
      return 'provider_read';
    case DELIVERY_STATUS.LATER_FAILED:
      return 'provider_failed_later';
    case DELIVERY_STATUS.FAILED:
      return 'provider_failed_immediate';
    case DELIVERY_STATUS.ACCEPTED:
      return 'provider_attempted';
    case DELIVERY_STATUS.SAVED:
      return 'saved';
    default:
      return 'provider_unknown';
  }
}

function sendTruthFromDurableRow(row) {
  if (!row || !row.delivery_status) return null;

  switch (row.delivery_status) {
    case DELIVERY_STATUS.SAVED:
      return buildSendTruth('saved', {
        providerAttempted: false,
        providerAccepted: null,
        providerReference: row.provider_message_id || null,
        error: row.delivery_error || null,
      });
    case DELIVERY_STATUS.ACCEPTED:
      return buildSendTruth('provider_attempted', {
        providerAttempted: true,
        providerAccepted: true,
        providerReference: row.provider_message_id || null,
        error: row.delivery_error || null,
      });
    case DELIVERY_STATUS.DELIVERED:
      return buildSendTruth('provider_delivered', {
        providerAttempted: true,
        providerAccepted: true,
        deliveryConfirmed: true,
        providerReference: row.provider_message_id || null,
        lifecycleStatus: row.delivery_status,
        providerLifecycleAt: row.provider_lifecycle_at || null,
        providerLifecycleEvent: row.provider_lifecycle_event || null,
        providerLifecycleSource: row.provider_lifecycle_source || null,
        error: row.delivery_error || null,
      });
    case DELIVERY_STATUS.READ:
      return buildSendTruth('provider_read', {
        providerAttempted: true,
        providerAccepted: true,
        deliveryConfirmed: true,
        providerReference: row.provider_message_id || null,
        lifecycleStatus: row.delivery_status,
        providerLifecycleAt: row.provider_lifecycle_at || null,
        providerLifecycleEvent: row.provider_lifecycle_event || null,
        providerLifecycleSource: row.provider_lifecycle_source || null,
        error: row.delivery_error || null,
      });
    case DELIVERY_STATUS.FAILED:
      return buildSendTruth('provider_failed_immediate', {
        providerAttempted: true,
        providerAccepted: false,
        providerReference: row.provider_message_id || null,
        error: row.delivery_error || null,
      });
    case DELIVERY_STATUS.LATER_FAILED:
      return buildSendTruth('provider_failed_later', {
        providerAttempted: true,
        providerAccepted: true,
        providerReference: row.provider_message_id || null,
        lifecycleStatus: row.delivery_status,
        providerLifecycleAt: row.provider_lifecycle_at || null,
        providerLifecycleEvent: row.provider_lifecycle_event || null,
        providerLifecycleSource: row.provider_lifecycle_source || null,
        error: row.delivery_error || null,
      });
    case DELIVERY_STATUS.ATTEMPTED:
    case DELIVERY_STATUS.UNKNOWN:
      return buildSendTruth('provider_unknown', {
        providerAttempted: true,
        providerAccepted: null,
        providerReference: row.provider_message_id || null,
        error: row.delivery_error || null,
      });
    default:
      return null;
  }
}

function mergeSendTruthMeta(row) {
  const meta = row?.meta || {};
  if (meta.sendTruth && row?.delivery_status !== DELIVERY_STATUS.ATTEMPTED && !lifecycleDeliveryStatus(row?.delivery_status)) return meta;

  const sendTruth = sendTruthFromDurableRow(row);
  return sendTruth ? { ...meta, sendTruth } : meta;
}

function mapConversationRow(row) {
  if (!row) return null;
  const businessContext = row.business_context || DEFAULT_BUSINESS_CONTEXT;
  const replyExpected = booleanValue(row.reply_expected);
  const waitingReply = isActiveWaitingReply(row);
  const replySlaState = deriveReplySlaState(row);
  const accountStatus = getOmniAccountStatus(row.channel, { businessContext });
  const channelSendCapable = isSendCapableChannel(row.channel);
  const accountSendCapable = accountStatus
    ? accountStatus.connected && accountStatus.sendCapable
    : channelSendCapable;
  const whatsappReplyWindow = row.channel === 'whatsapp'
    ? whatsappReplyWindowState(row.last_inbound_at)
    : null;
  return {
    id: row.id,
    businessContext,
    channel: row.channel,
    externalId: row.external_id,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    customerId: row.customer_id,
    status: row.status,
    assignedTo: row.assigned_to,
    ...(Object.hasOwn(row, 'owner_substitution') ? { ownerSubstitution: row.owner_substitution } : {}),
    lastMessageAt: row.last_message_at,
    lastInboundAt: row.last_inbound_at,
    lastOutboundAt: row.last_outbound_at,
    replyExpected,
    awaitingReplySince: row.awaiting_reply_since || null,
    replyExpectedMessageId: row.reply_expected_message_id || null,
    replyOwner: row.reply_owner || null,
    replyOwnerUserId: row.reply_owner_user_id || null,
    replySlaAt: row.reply_sla_at || null,
    replySlaState,
    waitingReply,
    replyExpectation: {
      expected: replyExpected,
      active: waitingReply,
      awaitingReplySince: row.awaiting_reply_since || null,
      expectedMessageId: row.reply_expected_message_id || null,
      owner: row.reply_owner || null,
      ownerUserId: row.reply_owner_user_id || null,
      slaAt: row.reply_sla_at || null,
      slaState: replySlaState,
      blockedByDeliveryFailure: failedDeliveryStatus(row.reply_expected_delivery_status ?? row.delivery_status),
    },
    lastMessage: row.last_message || null,
    unreadCount: row.unread_count,
    meta: row.meta,
    accountStatus,
    sendCapable: channelSendCapable && accountSendCapable,
    sendReadiness: channelSendCapable && accountSendCapable
      ? 'send_capable'
      : (accountStatus?.status || 'inbound_only'),
    whatsappReplyWindow,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMessageRow(row) {
  if (!row) return null;
  const meta = mergeSendTruthMeta(row);
  return {
    id: row.id,
    conversationId: row.conversation_id,
    direction: row.direction,
    ...(Object.hasOwn(row, 'reply_substitution') ? { replySubstitution: row.reply_substitution } : {}),
    senderName: row.sender_name,
    content: row.content,
    contentType: row.content_type,
    mediaUrl: row.media_url,
    externalMessageId: row.external_message_id,
    providerMessageId: row.provider_message_id,
    deliveryStatus: row.delivery_status,
    deliveryError: row.delivery_error,
    sendAttemptedAt: row.send_attempted_at,
    providerAcceptedAt: row.provider_accepted_at,
    failedAt: row.failed_at,
    providerLifecycleAt: row.provider_lifecycle_at,
    providerLifecycleEvent: row.provider_lifecycle_event,
    providerLifecycleSource: row.provider_lifecycle_source,
    sendTruth: meta.sendTruth || null,
    aiGenerated: row.ai_generated,
    readAt: row.read_at,
    meta,
    createdAt: row.created_at,
  };
}

function mapContextCustomer(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    instagram: row.instagram,
    childName: row.child_name,
    source: row.source,
    leadId: row.lead_id,
    totalBookings: row.total_bookings,
    totalSpent: row.total_spent == null ? row.total_spent : Number(row.total_spent),
    lastVisit: row.last_visit,
  };
}

function mapContextLead(row) {
  if (!row) return null;
  return {
    id: row.id,
    clientName: row.client_name,
    phone: row.phone,
    instagram: row.instagram,
    source: row.source,
    sourceChannel: row.source_channel,
    status: row.status,
    pipelineStage: row.pipeline_stage,
    bookingId: row.booking_id,
    eventDate: row.event_date,
    assignedName: row.assigned_name,
  };
}

function buildInboundMessageMeta(normalized) {
  const base = normalized && typeof normalized.meta === 'object' && normalized.meta !== null
    ? { ...normalized.meta }
    : {};
  if (normalized && normalized.rawEvent !== undefined) {
    base.rawEvent = normalized.rawEvent;
  }
  return base;
}

function buildBotMilestoneMessageMeta(normalized) {
  const base = normalized && typeof normalized.meta === 'object' && normalized.meta !== null
    ? { ...normalized.meta }
    : {};
  base.botEvent = true;
  base.direction = 'bot_outbound';
  if (normalized && normalized.rawEvent !== undefined) {
    base.rawEvent = normalized.rawEvent;
  }
  return base;
}

function mapContextBooking(row) {
  if (!row) return null;
  return {
    id: row.id,
    date: row.date,
    time: row.time,
    status: row.status,
    programName: row.program_name,
    category: row.category,
    label: row.label,
    room: row.room,
    customerId: row.customer_id,
  };
}

function buildTimelineLink(booking) {
  if (!booking || !booking.id || !booking.date) return null;
  return `/?date=${encodeURIComponent(String(booking.date).slice(0, 10))}&highlight=${encodeURIComponent(booking.id)}`;
}

async function findLeadById(leadId, businessContext = DEFAULT_BUSINESS_CONTEXT) {
  if (!leadId) return null;
  const result = await pool.query(
    `SELECT l.*, u.name AS assigned_name
     FROM leads l
     LEFT JOIN users u ON l.assigned_to = u.id
     WHERE l.id = $1
       AND COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
     LIMIT 1`,
    [leadId, omniBusinessContext({ businessContext })]
  );
  return mapContextLead(result.rows[0]);
}

async function findBookingById(bookingId, businessContext = DEFAULT_BUSINESS_CONTEXT) {
  if (!bookingId) return null;
  const result = await pool.query(
    `SELECT * FROM bookings
      WHERE id = $1
        AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
      LIMIT 1`,
    [bookingId, omniBusinessContext({ businessContext })]
  );
  return mapContextBooking(result.rows[0]);
}

async function findRelatedBookings(customerId, businessContext = DEFAULT_BUSINESS_CONTEXT) {
  if (!customerId) return [];
  const result = await pool.query(
    `SELECT *
     FROM bookings
     WHERE customer_id = $1
       AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
       AND status != 'cancelled'
       AND NULLIF(linked_to, '') IS NULL
     ORDER BY date DESC NULLS LAST, time DESC NULLS LAST
     LIMIT 3`,
    [customerId, omniBusinessContext({ businessContext })]
  );
  return result.rows.map(mapContextBooking);
}

async function findSuggestedCustomer(conversation, businessContext = DEFAULT_BUSINESS_CONTEXT) {
  const phoneDigits = normalizeDigits(conversation.customer_phone);
  const namePattern = conversation.customer_name ? `%${conversation.customer_name}%` : '';
  if (!phoneDigits && !namePattern) return null;
  const result = await pool.query(
    `SELECT *
     FROM customers
     WHERE COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3
       AND archived_at IS NULL
       AND (($1 <> '' AND regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') = $1)
        OR ($2 <> '' AND name ILIKE $2))
     ORDER BY
       CASE
         WHEN $1 <> '' AND regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') = $1 THEN 0
         ELSE 1
       END,
       updated_at DESC NULLS LAST
     LIMIT 1`,
    [phoneDigits, namePattern, omniBusinessContext({ businessContext })]
  );
  return mapContextCustomer(result.rows[0]);
}

async function findSuggestedLead(conversation, businessContext = DEFAULT_BUSINESS_CONTEXT) {
  const phoneDigits = normalizeDigits(conversation.customer_phone);
  const namePattern = conversation.customer_name ? `%${conversation.customer_name}%` : '';
  if (!phoneDigits && !namePattern) return null;
  const result = await pool.query(
    `SELECT l.*, u.name AS assigned_name
     FROM leads l
     LEFT JOIN users u ON l.assigned_to = u.id
     WHERE COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3
       AND l.archived_at IS NULL
       AND (($1 <> '' AND regexp_replace(COALESCE(l.phone, ''), '\\D', '', 'g') = $1)
        OR ($2 <> '' AND l.client_name ILIKE $2))
     ORDER BY
       CASE
         WHEN $1 <> '' AND regexp_replace(COALESCE(l.phone, ''), '\\D', '', 'g') = $1 THEN 0
         ELSE 1
       END,
       l.updated_at DESC NULLS LAST
     LIMIT 1`,
    [phoneDigits, namePattern, omniBusinessContext({ businessContext })]
  );
  return mapContextLead(result.rows[0]);
}

// X-15: one link format for leads and customers, always with the business.
function buildCaseLinks(exact, suggestions, businessContext = DEFAULT_BUSINESS_CONTEXT) {
  const context = encodeURIComponent(omniBusinessContext({ businessContext }));
  const leadHref = lead => `/sales-funnel?lead=${encodeURIComponent(lead.id)}&businessContext=${context}`;
  const customerHref = customer => `/customers?open=${encodeURIComponent(customer.id)}&businessContext=${context}`;
  const links = {
    leadWorkspace: exact.lead ? leadHref(exact.lead) : null,
    customer: exact.customer ? customerHref(exact.customer) : null,
    booking: exact.booking ? buildTimelineLink(exact.booking) : null,
  };
  const suggestedLinks = {
    leadWorkspace: suggestions.lead ? leadHref(suggestions.lead) : null,
    customer: suggestions.customer ? customerHref(suggestions.customer) : null,
    booking: suggestions.booking ? buildTimelineLink(suggestions.booking) : null,
  };
  return { links, suggestedLinks };
}

const OMNI_OWNER_SUBSTITUTION_SELECT = `(
  SELECT jsonb_build_object('id', s.id::text, 'state', s.state)
  FROM staff_substitutions s
  WHERE s.business_context = COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
    AND s.source_type = 'inbox' AND s.source_id = c.id::text AND s.state <> 'cancelled'
  ORDER BY (s.state = 'active') DESC, s.work_date DESC, s.id DESC
  LIMIT 1
) AS owner_substitution`;

async function resolveConversationContext(conversationId, options = {}) {
  const id = Number.parseInt(conversationId, 10);
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error('Invalid conversation id');
  }

  const params = [id];
  const businessCondition = options.businessContext
    ? ` AND ${scopedConversationCondition(params, options.businessContext, 'c')}`
    : '';
  const conversationResult = await pool.query(
    `SELECT c.*, ${OMNI_OWNER_SUBSTITUTION_SELECT} FROM conversations c WHERE c.id = $1${businessCondition} LIMIT 1`,
    params
  );
  const rawConversation = conversationResult.rows[0];
  if (!rawConversation) return null;
  const businessContext = rawConversation.business_context || omniBusinessContext(options);

  const exact = { customer: null, lead: null, booking: null };
  const suggestions = { customer: null, lead: null, booking: null };
  const reasons = [];
  const canonicalLinks = await listConversationLeadLinks({ businessContext, conversationId: id });
  const confirmedLeads = [];
  for (const link of canonicalLinks) {
    const lead = await findLeadById(link.leadId, businessContext);
    if (lead) {
      confirmedLeads.push({
        lead,
        link: {
          id: link.id,
          isOrigin: link.isOrigin,
          isPrimary: link.isPrimary,
          source: link.source,
        },
      });
    }
  }
  if (confirmedLeads.length) {
    exact.lead = confirmedLeads[0].lead;
    reasons.push('lead_conversation_links');
  }

  if (rawConversation.customer_id) {
    const customerResult = await pool.query(
      `SELECT * FROM customers
        WHERE id = $1
          AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
        LIMIT 1`,
      [rawConversation.customer_id, businessContext]
    );
    exact.customer = mapContextCustomer(customerResult.rows[0]);
    if (exact.customer) reasons.push('conversation.customer_id');
  }

  if (!exact.lead) {
    const metaLeadId = normalizeOptionalPositiveInt(
      rawConversation.meta?.lead_id
      || rawConversation.meta?.leadId
      || rawConversation.meta?.crm?.leadId
      || rawConversation.meta?.leadAssistant?.leadId
    );
    if (metaLeadId) {
      exact.lead = await findLeadById(metaLeadId, businessContext);
      if (exact.lead) reasons.push('conversation.meta.lead_id');
    }
  }

  if (!exact.lead && exact.customer?.leadId) {
    exact.lead = await findLeadById(exact.customer.leadId, businessContext);
    if (exact.lead) reasons.push('customers.lead_id');
  }

  if (exact.lead?.bookingId) {
    exact.booking = await findBookingById(exact.lead.bookingId, businessContext);
    if (exact.booking) reasons.push('leads.booking_id');
  }

  if (!exact.customer) {
    suggestions.customer = await findSuggestedCustomer(rawConversation, businessContext);
    if (suggestions.customer) reasons.push('suggested customer by phone/name');
  }

  if (!exact.lead) {
    if (suggestions.customer?.leadId) {
      suggestions.lead = await findLeadById(suggestions.customer.leadId, businessContext);
      if (suggestions.lead) reasons.push('suggested customers.lead_id');
    }
    if (!suggestions.lead) {
      suggestions.lead = await findSuggestedLead(rawConversation, businessContext);
      if (suggestions.lead) reasons.push('suggested lead by phone/name');
    }
  }

  if (!exact.booking && suggestions.lead?.bookingId) {
    suggestions.booking = await findBookingById(suggestions.lead.bookingId, businessContext);
  }

  const relatedBookings = await findRelatedBookings(exact.customer?.id || null, businessContext);
  const { links, suggestedLinks } = buildCaseLinks(exact, suggestions, businessContext);
  const confidence = exact.lead || exact.customer || exact.booking
    ? 'exact'
    : (suggestions.lead || suggestions.customer || suggestions.booking ? 'suggested' : 'unresolved');

  return {
    conversation: mapConversationRow(rawConversation),
    confidence,
    confirmed: { leads: confirmedLeads },
    exact,
    suggestions,
    relatedBookings,
    links,
    suggestedLinks,
    reasons,
  };
}

// ---------------------------------------------------------------------------
// 1. findOrCreateConversation
// ---------------------------------------------------------------------------

async function findOrCreateConversation(channel, externalId, senderName, phone, options = {}) {
  const businessContext = omniBusinessContext(options);
  const safeName = safeTruncate(senderName, MAX_NAME_LEN);
  const safePhone = safeTruncate(phone, 50);

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(["omni-conversation", businessContext, channel, externalId])]);

    const existing = await client.query(
      `SELECT * FROM conversations
        WHERE channel = $1
          AND external_id = $2
          AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3`,
      [channel, externalId, businessContext]
    );

    if (existing.rows.length > 0) {
      const conv = existing.rows[0];
      if (
        (safeName && safeName !== conv.customer_name) ||
        (safePhone && safePhone !== conv.customer_phone)
      ) {
        const updated = await client.query(
          `UPDATE conversations
             SET customer_name  = COALESCE($1, customer_name),
                 customer_phone = COALESCE($2, customer_phone),
                 updated_at     = NOW()
           WHERE id = $3
           RETURNING *`,
          [safeName || conv.customer_name, safePhone || conv.customer_phone, conv.id]
        );
        await client.query('COMMIT');
        return mapConversationRow(updated.rows[0]);
      }

      await client.query('COMMIT');
      return mapConversationRow(conv);
    }

    const inserted = await client.query(
      `INSERT INTO conversations
         (business_context, channel, external_id, customer_name, customer_phone, status, unread_count, meta, last_message_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'open', 0, '{}'::jsonb, NOW(), NOW(), NOW())
       RETURNING *`,
      [businessContext, channel, externalId, safeName || 'Unknown', safePhone || null]
    );

    await client.query('COMMIT');
    logger.info(`New conversation created: channel=${channel} externalId=${externalId}`);
    return mapConversationRow(inserted.rows[0]);
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    logger.error('findOrCreateConversation error', e);
    throw e;
  } finally {
    if (client) client.release();
  }
}

// ---------------------------------------------------------------------------
// 2. saveInboundMessage
// ---------------------------------------------------------------------------

async function saveInboundMessage(conversationId, normalized) {
  let client;
  let clearedReplyMessageId = null;
  const externalMessageId = normalized.externalMessageId
    ? String(normalized.externalMessageId)
    : null;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ["omni-message:" + conversationId]);

    if (externalMessageId) {
      const duplicate = await client.query(
        `SELECT *
           FROM conversation_messages
          WHERE conversation_id = $1
            AND direction = 'inbound'
            AND external_message_id = $2
          LIMIT 1`,
        [conversationId, externalMessageId]
      );
      if (duplicate.rows.length > 0) {
        const previous = duplicate.rows[0];
        if (Number(normalized.meta?.editedAt) > Number(previous.meta?.editedAt || 0)) {
          const edited = await client.query(
            `UPDATE conversation_messages SET content = $2, content_type = $3, media_url = $4,
                meta = COALESCE(meta, '{}'::jsonb) || $5::jsonb
              WHERE id = $1 RETURNING *`,
            [previous.id, normalized.content || '', normalized.contentType || 'text', normalized.mediaUrl || null,
              JSON.stringify(buildInboundMessageMeta(normalized))]
          );
          await client.query('COMMIT');
          return { ...mapMessageRow(edited.rows[0]), edited: true };
        }
        await client.query('COMMIT');
        if (normalized.channel === 'telegram') {
          logger.info('omni.telegram.message.duplicate', {
            conversationId,
            externalId: normalized.externalId || null,
            externalMessageId,
            direction: 'inbound',
          });
        }
        logger.info('Duplicate inbound message skipped', { conversationId, externalMessageId });
        return { ...mapMessageRow(duplicate.rows[0]), duplicate: true };
      }
    }

    const activeReply = await client.query(
      `SELECT CASE WHEN reply_expected IS TRUE AND awaiting_reply_since <= NOW()
              THEN reply_expected_message_id END AS reply_expected_message_id
         FROM conversations WHERE id = $1 FOR NO KEY UPDATE`,
      [conversationId]
    );
    clearedReplyMessageId = activeReply.rows[0]?.reply_expected_message_id || null;

    const msg = await client.query(
      `INSERT INTO conversation_messages
         (conversation_id, direction, sender_name, content, content_type, media_url, external_message_id, ai_generated, meta, created_at)
       VALUES ($1, 'inbound', $2, $3, $4, $5, $6, false, $7, NOW())
       RETURNING *`,
      [
        conversationId,
        normalized.senderName || null,
        normalized.content || '',
        normalized.contentType || 'text',
        normalized.mediaUrl || null,
        externalMessageId,
        JSON.stringify(buildInboundMessageMeta(normalized)),
      ]
    );

    await client.query(
      `UPDATE conversations
         SET last_message_at = NOW(),
             last_inbound_at = NOW(),
             unread_count    = unread_count + 1,
             reply_expected  = CASE
               WHEN reply_expected IS TRUE
                AND awaiting_reply_since IS NOT NULL
                AND awaiting_reply_since <= NOW()
               THEN false
               ELSE reply_expected
             END,
             awaiting_reply_since = CASE
               WHEN reply_expected IS TRUE
                AND awaiting_reply_since IS NOT NULL
                AND awaiting_reply_since <= NOW()
               THEN NULL
               ELSE awaiting_reply_since
             END,
             reply_expected_message_id = CASE
               WHEN reply_expected IS TRUE
                AND awaiting_reply_since IS NOT NULL
                AND awaiting_reply_since <= NOW()
               THEN NULL
               ELSE reply_expected_message_id
             END,
             reply_owner = CASE
               WHEN reply_expected IS TRUE
                AND awaiting_reply_since IS NOT NULL
                AND awaiting_reply_since <= NOW()
               THEN NULL
               ELSE reply_owner
             END,
             reply_owner_user_id = CASE
               WHEN reply_expected IS TRUE
                AND awaiting_reply_since IS NOT NULL
                AND awaiting_reply_since <= NOW()
               THEN NULL
               ELSE reply_owner_user_id
             END,
             reply_sla_at = CASE
               WHEN reply_expected IS TRUE
                AND awaiting_reply_since IS NOT NULL
                AND awaiting_reply_since <= NOW()
               THEN NULL
               ELSE reply_sla_at
             END,
             status          = CASE WHEN status = 'closed' THEN 'open' ELSE status END,
             updated_at      = NOW()
       WHERE id = $1`,
      [conversationId]
    );

    if (clearedReplyMessageId && (await client.query(
      `SELECT 1 FROM staff_substitutions WHERE business_context = 'event_genix'
          AND source_type = 'inbox_reply' AND source_id = $1 AND state = 'active'
          AND source_snapshot->>'conversationId' = $2 AND source_snapshot->>'taskId' IS NULL`,
      [String(clearedReplyMessageId), String(conversationId)]
    )).rowCount) {
      await logReplyActionEvent({
        conversationId, replyExpectedMessageId: clearedReplyMessageId,
        actionType: REPLY_ACTION_TYPES.EXPECTATION_CLEARED, sourceSurface: 'omni_inbound',
        meta: { reason: 'inbound_reply', inboundMessageId: msg.rows[0].id },
      }, { pool: client });
    }
    await client.query('COMMIT');
    if (clearedReplyMessageId) {
      await closeReplyEscalationForMessage(clearedReplyMessageId, { pool, reason: 'inbound_reply' })
        .catch(err => logger.warn(`Reply escalation close after inbound skipped: ${err.message}`));
    }
    if (normalized.channel === 'telegram') {
      logger.info('omni.telegram.message.created', {
        conversationId,
        messageId: msg.rows[0]?.id || null,
        externalId: normalized.externalId || null,
        externalMessageId,
        contentType: normalized.contentType || 'text',
        direction: 'inbound',
      });
    }
    return mapMessageRow(msg.rows[0]);
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    logger.error('saveInboundMessage error', e);
    throw e;
  } finally {
    if (client) client.release();
  }
}

async function saveBotMilestoneMessage(conversationId, normalized) {
  let client;
  const externalMessageId = normalized.externalMessageId
    ? String(normalized.externalMessageId)
    : null;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ["omni-message:" + conversationId]);

    if (externalMessageId) {
      const duplicate = await client.query(
        `SELECT *
           FROM conversation_messages
          WHERE conversation_id = $1
            AND direction = 'outbound'
            AND external_message_id = $2
          LIMIT 1`,
        [conversationId, externalMessageId]
      );
      if (duplicate.rows.length > 0) {
        await client.query('COMMIT');
        if (normalized.channel === 'telegram') {
          logger.info('omni.telegram.message.duplicate', {
            conversationId,
            externalId: normalized.externalId || null,
            externalMessageId,
            direction: 'bot_outbound',
          });
        }
        logger.info('Duplicate bot milestone skipped', { conversationId, externalMessageId });
        return mapMessageRow(duplicate.rows[0]);
      }
    }

    const msg = await client.query(
      `INSERT INTO conversation_messages
         (conversation_id, direction, sender_name, content, content_type, media_url, external_message_id, ai_generated, meta, created_at)
       VALUES ($1, 'outbound', $2, $3, $4, $5, $6, false, $7, NOW())
       RETURNING *`,
      [
        conversationId,
        safeTruncate(normalized.senderName || 'Maysternya Bot', MAX_NAME_LEN),
        normalized.content || '',
        normalized.contentType || 'text',
        normalized.mediaUrl || null,
        externalMessageId,
        JSON.stringify(buildBotMilestoneMessageMeta(normalized)),
      ]
    );

    await client.query(
      `UPDATE conversations
         SET last_message_at = NOW(),
             last_outbound_at = NOW(),
             status          = CASE WHEN status = 'closed' THEN 'open' ELSE status END,
             updated_at      = NOW()
       WHERE id = $1`,
      [conversationId]
    );

    await client.query('COMMIT');
    return mapMessageRow(msg.rows[0]);
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    logger.error('saveBotMilestoneMessage error', e);
    throw e;
  } finally {
    if (client) client.release();
  }
}

async function getConversationById(conversationId, options = {}) {
  const params = [conversationId];
  const businessCondition = options.businessContext
    ? ` AND ${scopedConversationCondition(params, options.businessContext)}`
    : '';
  const result = await pool.query(
    `SELECT * FROM conversations WHERE id = $1${businessCondition} LIMIT 1`,
    params
  );
  return mapConversationRow(result.rows[0]);
}

async function setReplyExpectation(conversationId, messageId, options = {}) {
  const expectation = normalizeReplyExpectationOptions(options);
  if (!expectation.replyExpected || !conversationId || !messageId) return null;

  const result = await pool.query(
    `UPDATE conversations
        SET reply_expected = true,
            awaiting_reply_since = NOW(),
            reply_expected_message_id = $2,
            reply_owner = $3,
            reply_owner_user_id = $4,
            reply_sla_at = $5::timestamp,
            updated_at = NOW()
      WHERE id = $1
      RETURNING *`,
    [conversationId, messageId, expectation.replyOwner, expectation.replyOwnerUserId, expectation.replySlaAt]
  );
  return mapConversationRow(result.rows[0]);
}

async function clearReplyExpectationForMessage(conversationId, messageId) {
  if (!conversationId || !messageId) return null;

  const result = await pool.query(
    `UPDATE conversations
        SET reply_expected = false,
            awaiting_reply_since = NULL,
            reply_expected_message_id = NULL,
            reply_owner = NULL,
            reply_owner_user_id = NULL,
            reply_sla_at = NULL,
            updated_at = NOW()
      WHERE id = $1
        AND reply_expected IS TRUE
        AND reply_expected_message_id = $2
      RETURNING *`,
    [conversationId, messageId]
  );
  const conversation = mapConversationRow(result.rows[0]);
  if (conversation) {
    await closeReplyEscalationForMessage(messageId, { pool, reason: 'reply_expectation_cleared' })
      .catch(err => logger.warn(`Reply escalation close after expectation clear skipped: ${err.message}`));
  }
  return conversation;
}

function replyActionError(code, message, statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

function normalizeOwnerLabel(user) {
  return safeTruncate(String(user?.name || user?.username || '').trim(), 100) || null;
}

async function findActiveReplyOwnerUser(userId, db = pool, options = {}) {
  const ownerUserId = normalizeOptionalPositiveInt(userId);
  if (!ownerUserId) {
    throw replyActionError('INVALID_REPLY_OWNER', 'Valid ownerUserId is required', 400);
  }

  // AC-30: with a business, the owner must be a member of it (role in that business).
  const params = [ownerUserId, REPLY_OWNER_ASSIGNABLE_ROLES];
  const scope = replyOwnerBusinessScope(options, params);
  const result = await db.query(
    `SELECT id, username, name, ${scope.roleSql} AS role, is_active
       FROM users
      WHERE id = $1
        AND COALESCE(is_active, true) = true
        AND ${scope.roleSql} = ANY($2::text[])${scope.condition}
      LIMIT 1`,
    params
  );
  const user = result.rows[0];
  if (!user) {
    throw replyActionError('REPLY_OWNER_NOT_ASSIGNABLE', 'Reply owner user was not found, inactive, or not assignable', 404);
  }
  return user;
}

function replyOwnerBusinessScope(options, params) {
  const businessContext = options?.businessContext || options?.business_context;
  if (!businessContext) return { roleSql: 'role', condition: '' };
  const access = businessRecipientSql(businessContext, params, 'users');
  return { roleSql: access.roleSql, condition: `\n        ${access.condition}` };
}

async function listReplyOwnerCandidates(options = {}) {
  const params = [REPLY_OWNER_ASSIGNABLE_ROLES];
  const scope = replyOwnerBusinessScope(options, params);
  const result = await pool.query(
    `SELECT id, username, name, ${scope.roleSql} AS role
       FROM users
      WHERE COALESCE(is_active, true) = true
        AND ${scope.roleSql} = ANY($1::text[])${scope.condition}
      ORDER BY COALESCE(NULLIF(name, ''), username), id`,
    params
  );
  return (result.rows || []).map(user => ({
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
    label: normalizeOwnerLabel(user),
  }));
}

async function reassignReplyExpectationOwner(conversationId, ownerUserId, options = {}) {
  const conversationRef = normalizeOptionalPositiveInt(conversationId);
  if (!conversationRef) {
    throw replyActionError('INVALID_CONVERSATION_ID', 'Valid conversationId is required', 400);
  }

  const db = options.client || pool;
  const ownerUser = await findActiveReplyOwnerUser(ownerUserId, db, { businessContext: options.businessContext });
  const ownerLabel = normalizeOwnerLabel(ownerUser);
  const params = [conversationRef, ownerUser.id, ownerLabel];
  let expected = '';
  if (options.client) {
    params.push(options.messageId, options.currentOwnerId, options.businessContext);
    expected = "AND reply_expected_message_id=$4 AND reply_owner_user_id=$5 AND COALESCE(business_context,'event_genix')=$6";
  }
  const result = await db.query(
    `UPDATE conversations
        SET reply_owner_user_id = $2,
            reply_owner = $3,
            updated_at = NOW()
      WHERE id = $1
        AND reply_expected IS TRUE
        AND awaiting_reply_since IS NOT NULL
        AND (last_inbound_at IS NULL OR last_inbound_at <= awaiting_reply_since)
        AND NOT EXISTS (
          SELECT 1
            FROM conversation_messages cm
           WHERE cm.id = conversations.reply_expected_message_id
             AND COALESCE(cm.delivery_status, '') IN ('failed', 'later_failed')
        )
        ${expected}
      RETURNING *`,
    params
  );
  const conversation = mapConversationRow(result.rows[0]);
  if (!conversation) {
    throw replyActionError('REPLY_EXPECTATION_NOT_FOUND', 'Active reply expectation was not found', 404);
  }

  if (conversation.replyExpectedMessageId) {
    const sync = updateActiveReplyEscalationTaskForMessage(
      conversation.replyExpectedMessageId,
      { assignee: ownerLabel, ownerUserId: ownerUser.id },
      { pool:db, reason:'reply_owner_reassigned', businessContext:options.businessContext }
    );
    if (options.client) {
      const updated = await sync;
      if (options.taskId == null ? updated.length !== 0
        : updated.length !== 1 || Number(updated[0].id) !== Number(options.taskId)) {
        throw replyActionError('SUBSTITUTION_SOURCE_STALE', 'Задача ескалації вже змінилася', 409);
      }
    } else await sync.catch(err => logger.warn(`Reply escalation owner sync skipped: ${err.message}`));
  }

  return {
    conversation,
    owner: {
      id: ownerUser.id,
      username: ownerUser.username,
      name: ownerUser.name,
      label: ownerLabel,
    },
  };
}

async function clearReplyExpectation(conversationId) {
  const conversationRef = normalizeOptionalPositiveInt(conversationId);
  if (!conversationRef) {
    throw replyActionError('INVALID_CONVERSATION_ID', 'Valid conversationId is required', 400);
  }

  const result = await pool.query(
    `WITH target AS (
        SELECT reply_expected_message_id
          FROM conversations
         WHERE id = $1
           AND reply_expected IS TRUE
           AND awaiting_reply_since IS NOT NULL
         LIMIT 1
      ),
      updated AS (
        UPDATE conversations
           SET reply_expected = false,
               awaiting_reply_since = NULL,
               reply_expected_message_id = NULL,
               reply_owner = NULL,
               reply_owner_user_id = NULL,
               reply_sla_at = NULL,
               updated_at = NOW()
         WHERE id = $1
           AND EXISTS (SELECT 1 FROM target)
         RETURNING conversations.*
      )
      SELECT updated.*, target.reply_expected_message_id AS cleared_reply_expected_message_id
        FROM updated
        CROSS JOIN target`,
    [conversationRef]
  );
  const row = result.rows[0];
  const conversation = mapConversationRow(row);
  if (!conversation) {
    throw replyActionError('REPLY_EXPECTATION_NOT_FOUND', 'Active reply expectation was not found', 404);
  }

  if (row.cleared_reply_expected_message_id) {
    await closeReplyEscalationForMessage(row.cleared_reply_expected_message_id, { pool, reason: 'reply_expectation_cleared_by_manager' })
      .catch(err => logger.warn(`Reply escalation close after manager clear skipped: ${err.message}`));
  }

  return conversation;
}

async function updateReplyExpectationSla(conversationId, replySlaAt) {
  const conversationRef = normalizeOptionalPositiveInt(conversationId);
  if (!conversationRef) {
    throw replyActionError('INVALID_CONVERSATION_ID', 'Valid conversationId is required', 400);
  }
  const normalizedSlaAt = normalizeOptionalTimestamp(replySlaAt);
  if (!normalizedSlaAt) {
    throw replyActionError('INVALID_REPLY_SLA_AT', 'Valid replySlaAt timestamp is required', 400);
  }

  const result = await pool.query(
    `UPDATE conversations
        SET reply_sla_at = $2::timestamp,
            updated_at = NOW()
      WHERE id = $1
        AND reply_expected IS TRUE
        AND awaiting_reply_since IS NOT NULL
        AND (last_inbound_at IS NULL OR last_inbound_at <= awaiting_reply_since)
        AND NOT EXISTS (
          SELECT 1
            FROM conversation_messages cm
           WHERE cm.id = conversations.reply_expected_message_id
             AND COALESCE(cm.delivery_status, '') IN ('failed', 'later_failed')
        )
      RETURNING *`,
    [conversationRef, normalizedSlaAt]
  );
  const conversation = mapConversationRow(result.rows[0]);
  if (!conversation) {
    throw replyActionError('REPLY_EXPECTATION_NOT_FOUND', 'Active reply expectation was not found', 404);
  }

  if (conversation.replyExpectedMessageId) {
    const sync = updateActiveReplyEscalationTaskForMessage(
      conversation.replyExpectedMessageId,
      { deadline: normalizedSlaAt },
      { pool, reason: 'reply_sla_moved' }
    ).catch(err => logger.warn(`Reply escalation SLA sync skipped: ${err.message}`));
  }

  return conversation;
}

// ---------------------------------------------------------------------------
// 3. saveOutboundMessage
// ---------------------------------------------------------------------------


function durableSendTruthValues(sendTruth, options = {}) {
  const deliveryStatus = options.deliveryStatus || deliveryStatusFromSendTruth(sendTruth);
  const providerMessageId = sendTruth?.providerReference
    ? safeTruncate(String(sendTruth.providerReference), 255)
    : null;
  const deliveryError = sendTruth?.error || null;
  const providerAttempted = options.providerAttempted ?? (sendTruth?.providerAttempted === true || attemptedDeliveryStatus(deliveryStatus));
  const providerAccepted = options.providerAccepted ?? [
    DELIVERY_STATUS.ACCEPTED,
    DELIVERY_STATUS.DELIVERED,
    DELIVERY_STATUS.READ,
    DELIVERY_STATUS.LATER_FAILED,
  ].includes(deliveryStatus);
  const failed = options.failed ?? [
    DELIVERY_STATUS.FAILED,
    DELIVERY_STATUS.LATER_FAILED,
  ].includes(deliveryStatus);

  return {
    providerMessageId,
    deliveryStatus,
    deliveryError,
    providerAttempted,
    providerAccepted,
    failed,
  };
}

async function saveMessageSendTruth(messageId, sendTruth, options = {}) {
  if (!messageId || !sendTruth) return null;
  const durable = durableSendTruthValues(sendTruth, options);
  const result = await pool.query(
    `UPDATE conversation_messages
       SET meta = CASE WHEN delivery_status IN ('read', 'delivered', 'later_failed') THEN meta ELSE COALESCE(meta, '{}'::jsonb) || $2::jsonb END,
           provider_message_id = COALESCE($3, provider_message_id),
           delivery_status = CASE WHEN delivery_status IN ('read', 'delivered', 'later_failed') THEN delivery_status ELSE $4 END,
           delivery_error = CASE WHEN delivery_status IN ('read', 'delivered', 'later_failed') THEN delivery_error ELSE $5 END,
           send_attempted_at = CASE WHEN $6::boolean THEN COALESCE(send_attempted_at, NOW()) ELSE send_attempted_at END,
           provider_accepted_at = CASE WHEN $7::boolean THEN COALESCE(provider_accepted_at, NOW()) ELSE provider_accepted_at END,
           failed_at = CASE WHEN $8::boolean THEN COALESCE(failed_at, NOW()) ELSE failed_at END
     WHERE id = $1
     RETURNING *`,
    [
      messageId,
      JSON.stringify({ sendTruth }),
      durable.providerMessageId,
      durable.deliveryStatus,
      durable.deliveryError,
      durable.providerAttempted,
      durable.providerAccepted,
      durable.failed,
    ]
  );
  return mapMessageRow(result.rows[0]);
}

async function markMessageSendAttempted(messageId, sendTruth) {
  return saveMessageSendTruth(messageId, sendTruth, {
    deliveryStatus: DELIVERY_STATUS.ATTEMPTED,
    providerAttempted: true,
    providerAccepted: null,
    failed: false,
  });
}

function normalizeProviderLifecycleReceipt(receipt = {}) {
  const channel = normalizeChannel(receipt.channel || receipt.provider);
  if (!LIFECYCLE_SUPPORTED_CHANNELS.has(channel)) return null;

  const deliveryStatus = receipt.deliveryStatus || receipt.delivery_status;
  if (!lifecycleDeliveryStatus(deliveryStatus)) return null;

  const providerMessageId = receipt.providerMessageId || receipt.provider_message_id || receipt.messageToken || receipt.message_id;
  if (!providerMessageId) return null;

  let providerLifecycleAt = receipt.providerLifecycleAt || receipt.provider_lifecycle_at || receipt.timestamp || null;
  if (providerLifecycleAt) {
    const parsed = new Date(providerLifecycleAt);
    providerLifecycleAt = Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
  }

  return {
    channel,
    providerMessageId: safeTruncate(String(providerMessageId), 255),
    deliveryStatus,
    deliveryError: receipt.deliveryError || receipt.delivery_error || receipt.error || null,
    providerLifecycleAt,
    providerLifecycleEvent: safeTruncate(String(receipt.providerLifecycleEvent || receipt.provider_lifecycle_event || receipt.event || deliveryStatus), 60),
    providerLifecycleSource: safeTruncate(String(receipt.providerLifecycleSource || receipt.provider_lifecycle_source || `${channel}_webhook`), 40),
  };
}

function buildLifecycleSendTruth(receipt) {
  const deliveryConfirmed = [
    DELIVERY_STATUS.DELIVERED,
    DELIVERY_STATUS.READ,
  ].includes(receipt.deliveryStatus);

  return buildSendTruth(sendTruthStatusFromDeliveryStatus(receipt.deliveryStatus), {
    channel: receipt.channel,
    providerAttempted: true,
    providerAccepted: true,
    deliveryConfirmed,
    providerReference: receipt.providerMessageId,
    lifecycleStatus: receipt.deliveryStatus,
    providerLifecycleAt: receipt.providerLifecycleAt,
    providerLifecycleEvent: receipt.providerLifecycleEvent,
    providerLifecycleSource: receipt.providerLifecycleSource,
    error: receipt.deliveryError,
  });
}

async function applyProviderLifecycleReceipt(receiptPayload, options = {}) {
  const receipt = normalizeProviderLifecycleReceipt(receiptPayload);
  if (!receipt) {
    logger.warn('Ignoring unsupported provider lifecycle receipt', {
      channel: receiptPayload?.channel || receiptPayload?.provider || null,
      deliveryStatus: receiptPayload?.deliveryStatus || receiptPayload?.delivery_status || null,
    });
    return null;
  }

  const sendTruth = buildLifecycleSendTruth(receipt);
  const providerLifecycle = {
    version: 1,
    channel: receipt.channel,
    providerMessageId: receipt.providerMessageId,
    deliveryStatus: receipt.deliveryStatus,
    deliveryError: receipt.deliveryError,
    event: receipt.providerLifecycleEvent,
    source: receipt.providerLifecycleSource,
    at: receipt.providerLifecycleAt,
  };

  const result = await pool.query(
    `UPDATE conversation_messages cm
        SET meta = COALESCE(cm.meta, '{}'::jsonb) || $4::jsonb,
            delivery_status = CASE
              WHEN cm.delivery_status = 'read' AND $3 = 'delivered' THEN cm.delivery_status
              ELSE $3
            END,
            delivery_error = CASE WHEN $3 = 'later_failed' THEN $8 ELSE NULL END,
            provider_lifecycle_at = COALESCE($5::timestamp, NOW()),
            provider_lifecycle_event = $6,
            provider_lifecycle_source = $7,
            send_attempted_at = COALESCE(cm.send_attempted_at, NOW()),
            provider_accepted_at = COALESCE(cm.provider_accepted_at, NOW()),
            failed_at = CASE
              WHEN $3 = 'later_failed' THEN COALESCE(cm.failed_at, COALESCE($5::timestamp, NOW()))
              ELSE cm.failed_at
            END
       FROM conversations c
      WHERE cm.conversation_id = c.id
        AND c.channel = $1
        AND COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $9
        AND cm.direction = 'outbound'
        AND cm.provider_message_id = $2
        AND ($10::bigint IS NULL OR cm.id = $10)
        AND (NOT $11::boolean OR COALESCE(cm.delivery_status, '') NOT IN ('delivered', 'read', 'later_failed'))
        AND NOT (COALESCE(cm.delivery_status, '') IN ('read', 'delivered', 'later_failed') AND $3 = 'accepted')
        AND NOT (COALESCE(cm.delivery_status, '') = 'read' AND $3 = 'delivered')
        AND ($5::timestamp IS NULL OR cm.provider_lifecycle_at IS NULL OR cm.provider_lifecycle_at <= $5::timestamp)
      RETURNING cm.*`,
    [
      receipt.channel,
      receipt.providerMessageId,
      receipt.deliveryStatus,
      JSON.stringify({ sendTruth, providerLifecycle }),
      receipt.providerLifecycleAt,
      receipt.providerLifecycleEvent,
      receipt.providerLifecycleSource,
      receipt.deliveryError,
      omniBusinessContext(options),
      options.messageId || null,
      options.reconcileOnly === true,
    ]
  );

  if (!result.rows.length) {
    logger.warn('Provider lifecycle receipt did not match an outbound message', {
      channel: receipt.channel,
      providerMessageId: receipt.providerMessageId,
      deliveryStatus: receipt.deliveryStatus,
    });
    return null;
  }

  const message = mapMessageRow(result.rows[0]);
  if (message.deliveryStatus === DELIVERY_STATUS.LATER_FAILED) {
    const clearedConversation = await clearReplyExpectationForMessage(message.conversationId, message.id);
    if (clearedConversation) {
      notifyCRM('omni:conversation', { conversation: clearedConversation });
    }
  }
  notifyCRM('omni:message', { businessContext: omniBusinessContext(options), message });
  return message;
}

// ---------------------------------------------------------------------------
// 4. processInboundMessage
// ---------------------------------------------------------------------------

async function processInboundMessage(normalized, options = {}) {
  const businessContext = omniBusinessContext(options);
  const conversation = await findOrCreateConversation(
    normalized.channel,
    normalized.externalId,
    normalized.senderName,
    normalized.phone,
    { businessContext }
  );

  let message = await saveInboundMessage(conversation.id, normalized);
  if (normalized.mediaUrl && (['image', 'file'].includes(normalized.contentType) || normalized.meta?.isStoryReply)) {
    message = await require('./omni-attachments').preserveInbound(message, normalized, businessContext);
  }
  if (message.duplicate) return { conversation, message, duplicate: true };
  const updatedConversation = await getConversationById(conversation.id, { businessContext }) || conversation;

  notifyCRM('omni:message', { conversation: updatedConversation, message });
  notifyCRM('omni:conversation', { conversation: updatedConversation });

  // Optional enrichment must never delay persistence or Meta's webhook acknowledgement.
  if (normalized.channel === 'facebook' || normalized.channel === 'instagram') {
    require('./omni-facebook-profile').enrichMetaConversation(updatedConversation, businessContext)
      .then(updated => {
        if (updated) return notifyCRM('omni:conversation', { conversation: updated });
      }).catch(() => logger.warn('Meta profile update notification failed'));
  }

  // Omni is a human-operated inbox. AI suggestions require an explicit manager action.

  return { conversation: updatedConversation, message };
}

async function processBotMilestone(normalized, options = {}) {
  const businessContext = omniBusinessContext(options);
  const conversation = await findOrCreateConversation(
    normalized.channel,
    normalized.externalId,
    normalized.senderName,
    normalized.phone,
    { businessContext }
  );

  const message = await saveBotMilestoneMessage(conversation.id, normalized);
  const updatedConversation = await getConversationById(conversation.id, { businessContext }) || conversation;

  notifyCRM('omni:message', { conversation: updatedConversation, message });
  notifyCRM('omni:conversation', { conversation: updatedConversation });

  return { conversation: updatedConversation, message };
}

// ---------------------------------------------------------------------------
// 5. Provider dispatch
// ---------------------------------------------------------------------------

async function sendToChannel(channel, externalId, text, meta) {
  const businessContext = omniBusinessContext(meta || {});
  const scopedMeta = businessContext === DEFAULT_BUSINESS_CONTEXT
    ? { ...(meta || {}) }
    : { ...(meta || {}), businessContext };
  switch (channel) {
    case 'telegram':
      {
        const bridgeResult = await sendTelegramBridgeMessage(externalId, text, scopedMeta);
        if (bridgeResult) return bridgeResult;
      }
      return sendTelegramMessage(externalId, text, businessContext === DEFAULT_BUSINESS_CONTEXT
        ? { company: businessContext, purpose: 'customer', skipThread: true, plainText: true, retries: 1 }
        : { company: businessContext, purpose: 'customer', skipThread: true, plainText: true, retries: 1, businessContext });
    case 'viber':
      return sendViber(externalId, text, scopedMeta);
    case 'sms':
      return sendSMS(externalId, text, businessContext === DEFAULT_BUSINESS_CONTEXT ? {} : { businessContext });
    case 'facebook':
      return sendFacebook(externalId, text, scopedMeta);
    case 'instagram':
      return sendInstagram(externalId, text, businessContext === DEFAULT_BUSINESS_CONTEXT ? {} : { businessContext });
    case 'whatsapp':
      return sendWhatsApp(externalId, text, scopedMeta);
    case 'binotel':
      logger.info(`Binotel is inbound-only, skipping outbound to ${externalId}`);
      return { success: false, error: 'Binotel is inbound-only', code: 'channel_unavailable' };
    default:
      logger.warn(`Unknown channel: ${channel}`);
      throw new Error(`Unsupported channel: ${channel}`);
  }
}

// ---------------------------------------------------------------------------
// 7. getConversations
// ---------------------------------------------------------------------------

// The customer wrote last and nobody has answered yet. A failed send and an automatic
// bot notice are not answers; phone calls cannot be answered in the conversation.
// The list filter and the counter share this condition, so their numbers always match.
const NEEDS_REPLY_SQL = `(c.status IN ('open', 'pending')
      AND c.channel <> 'binotel'
      AND c.last_inbound_at IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM conversation_messages answer
         WHERE answer.conversation_id = c.id
           AND answer.direction = 'outbound'
           AND answer.created_at >= c.last_inbound_at
           AND COALESCE(answer.delivery_status, '') NOT IN ('failed', 'later_failed')
           AND COALESCE(answer.meta->>'botEvent', '') <> 'true'
      ))`;

async function getConversations(filters = {}) {
  let { status, channel, search, limit = 50, offset = 0 } = filters;
  const businessContext = filters.businessContext ? omniBusinessContext(filters) : null;

  // Validate and sanitize inputs
  if (status && !VALID_STATUSES.includes(status)) status = null;
  if (channel && !VALID_CHANNELS.includes(channel)) channel = null;
  if (search) search = safeTruncate(String(search), MAX_SEARCH_LEN);
  limit = Math.max(1, Math.min(Number(limit) || 50, 200));
  offset = Math.max(0, Number(offset) || 0);

  const conditions = [];
  const params = [];
  let idx = 1;

  if (businessContext) {
    conditions.push(`COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $${idx++}`);
    params.push(businessContext);
  }

  if (status) {
    conditions.push(`c.status = $${idx++}`);
    params.push(status);
  }
  if (channel) {
    conditions.push(`c.channel = $${idx++}`);
    params.push(channel);
  }
  if (search) {
    conditions.push(`(c.customer_name ILIKE $${idx} OR c.customer_phone ILIKE $${idx} OR c.external_id ILIKE $${idx} OR EXISTS (SELECT 1 FROM conversation_messages search_message WHERE search_message.conversation_id = c.id AND search_message.content ILIKE $${idx}))`);
    params.push(`%${search}%`);
    idx++;
  }

  if (filters.assignedTo) {
    conditions.push(`c.assigned_to = $${idx++}`);
    params.push(String(filters.assignedTo));
  }
  if (filters.needsReply === true) conditions.push(NEEDS_REPLY_SQL);
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';

  params.push(limit);
  const limitIdx = idx++;
  params.push(offset);
  const offsetIdx = idx++;

  const result = await pool.query(
    `SELECT c.*, ${OMNI_OWNER_SUBSTITUTION_SELECT},
            (SELECT cm.content FROM conversation_messages cm
             WHERE cm.conversation_id = c.id
             ORDER BY cm.created_at DESC LIMIT 1) AS last_message
     FROM conversations c
     ${where}
     ORDER BY c.last_message_at DESC NULLS LAST
     LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    params
  );

  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total FROM conversations c ${where}`,
    params.slice(0, params.length - 2)
  );

  return {
    conversations: result.rows.map(mapConversationRow),
    total: countResult.rows[0].total,
  };
}

// ---------------------------------------------------------------------------
// 8. getMessages
// ---------------------------------------------------------------------------

async function getMessages(conversationId, limit = 50, offset = 0, options = {}) {
  const businessContext = options.businessContext ? omniBusinessContext(options) : null;
  const latest = options.latest === true;
  const requestedLimit = Number(limit) || 50;
  const requestedOffset = Number(offset) || 0;
  limit = Math.max(1, Math.min(Number.isFinite(requestedLimit) ? Math.trunc(requestedLimit) : 50, 200));
  offset = Math.max(0, Math.min(Number.isFinite(requestedOffset) ? Math.trunc(requestedOffset) : 0, Number.MAX_SAFE_INTEGER));
  const params = [conversationId, limit, offset];
  const businessCondition = businessContext
    ? ` AND ${scopedConversationCondition(params, businessContext, 'c')}`
    : '';
  const result = await pool.query(
    `SELECT cm.*,
            (
              SELECT jsonb_build_object('id', s.id::text, 'state', s.state)
              FROM staff_substitutions s
              WHERE cm.direction = 'outbound'
                AND s.business_context = COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
                AND s.source_type = 'inbox_reply' AND s.source_id = cm.id::text AND s.state <> 'cancelled'
              LIMIT 1
            ) AS reply_substitution
       FROM conversation_messages cm
       JOIN conversations c ON c.id = cm.conversation_id
      WHERE cm.conversation_id = $1${businessCondition}
      ORDER BY cm.created_at ${latest ? 'DESC' : 'ASC'}, cm.id ${latest ? 'DESC' : 'ASC'}
      LIMIT $2 OFFSET $3`,
    params
  );

  const countParams = [conversationId];
  const countBusinessCondition = businessContext
    ? ` AND ${scopedConversationCondition(countParams, businessContext, 'c')}`
    : '';
  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total
       FROM conversation_messages cm
       JOIN conversations c ON c.id = cm.conversation_id
      WHERE cm.conversation_id = $1${countBusinessCondition}`,
    countParams
  );

  return {
    messages: (latest ? result.rows.slice().reverse() : result.rows).map(mapMessageRow),
    total: countResult.rows[0].total,
  };
}

// ---------------------------------------------------------------------------
// 9. sendManualMessage
// ---------------------------------------------------------------------------

async function sendManualMessage(conversationId, text, senderName, options = {}) {
  const businessContext = options.businessContext ? omniBusinessContext(options) : null;
  const convParams = [conversationId];
  const businessCondition = businessContext
    ? ` AND ${scopedConversationCondition(convParams, businessContext)}`
    : '';
  const convResult = await pool.query(
    `SELECT * FROM conversations WHERE id = $1${businessCondition}`,
    convParams
  );

  if (convResult.rows.length === 0) {
    throw Object.assign(new Error(`Conversation ${conversationId} not found`), { statusCode: 404 });
  }

  const conversation = mapConversationRow(convResult.rows[0]);
  const viberPersonal = isViberPersonalConversation(conversation);
  if (viberPersonal) {
    await require('./omni-viber-personal-bridge').createService().assertSendCapable(conversation);
  } else {
    await assertRuntimeSendCapable(conversation.channel, { businessContext: conversation.businessContext || businessContext || DEFAULT_BUSINESS_CONTEXT });
  }
  let whatsappTemplate = null;
  if (options.whatsappTemplate) {
    if (conversation.channel !== 'whatsapp') {
      throw Object.assign(new Error('WhatsApp template можна надіслати лише у WhatsApp-діалог.'), {
        statusCode: 400,
        code: 'WHATSAPP_TEMPLATE_WRONG_CHANNEL',
      });
    }
    if (options.attachmentId || options.replyToMessageId) {
      throw Object.assign(new Error('WhatsApp template не можна поєднати з вкладенням або відповіддю на коментар.'), {
        statusCode: 400,
        code: 'WHATSAPP_TEMPLATE_INVALID_REQUEST',
      });
    }
    whatsappTemplate = await prepareWhatsAppTemplateRequest(options.whatsappTemplate, {
      businessContext: conversation.businessContext || businessContext || DEFAULT_BUSINESS_CONTEXT,
    });
    text = whatsappTemplate.preview;
  } else if (conversation.channel === 'whatsapp') {
    const windowState = whatsappReplyWindowState(conversation.lastInboundAt);
    if (!windowState.open) {
      throw Object.assign(new Error(windowState.message), {
        statusCode: 400,
        code: 'WHATSAPP_REPLY_WINDOW_CLOSED',
        sendTruth: buildSendTruth('channel_unavailable', {
          channel: 'whatsapp',
          savedInCrm: false,
          providerAttempted: false,
          providerAccepted: false,
          error: windowState.message,
          message: windowState.message,
        }),
      });
    }
  }
  const commentReply = options.replyToMessageId ? await require('./omni-meta-events').replyTarget(conversationId, conversation.businessContext, options.replyToMessageId, options.replyMode) : null;
  if (String(conversation.externalId).startsWith('comment:') && !commentReply) throw Object.assign(new Error('Для коментаря оберіть публічну або приватну відповідь.'), { statusCode: 400 });
  if (commentReply && options.attachmentId) throw Object.assign(new Error('Відповіді на коментарі наразі підтримують текст.'), { statusCode: 400 });
  let attachment = null;
  if (options.attachmentId) {
    if (viberPersonal) {
      throw Object.assign(new Error('Viber Personal Bridge у цьому релізі підтримує лише текст.'), {
        statusCode: 400,
        code: 'VIBER_PERSONAL_ATTACHMENT_UNSUPPORTED',
      });
    }
    attachment = await require('./omni-attachments').getFile(options.attachmentId, conversationId, conversation.businessContext);
    require('./omni-attachments').validateFile({ buffer: attachment.content, mimetype: attachment.mime_type, originalname: attachment.filename }, conversation.channel);
    const captionLimit = ['telegram', 'whatsapp'].includes(conversation.channel) ? 1024
      : conversation.channel === 'viber' && attachment.mime_type.startsWith('image/') ? 768 : 0;
    if (text.length > captionLimit) throw Object.assign(new Error(captionLimit ? 'Підпис завеликий: максимум ' + captionLimit + ' символів.' : 'Цей формат не підтримує підпис. Надішліть текст окремим повідомленням.'), { statusCode: 400 });
  }
  const replyExpectation = normalizeReplyExpectationOptions(options);

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');

    if (options.clientRequestId) {
      const requestKey = JSON.stringify(['omni-send', conversation.businessContext, conversationId, senderName, options.clientRequestId]);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [requestKey]);
      const prior = await client.query(
        `SELECT * FROM conversation_messages WHERE conversation_id = $1 AND direction = 'outbound'
          AND meta->>'clientRequestId' = $2 AND sender_name = $3 ORDER BY id DESC LIMIT 1`,
        [conversationId, options.clientRequestId, safeTruncate(senderName, MAX_NAME_LEN) || 'Operator']
      );
      if (prior.rows.length) {
        if (prior.rows[0].content !== text || (prior.rows[0].meta?.attachment?.checksum || null) !== (attachment?.checksum || null)) throw Object.assign(new Error('Цей ідентифікатор вже використаний для іншого повідомлення'), { statusCode: 409 });
        if (JSON.stringify(prior.rows[0].meta?.commentReply || null) !== JSON.stringify(commentReply)) throw Object.assign(new Error('Цей запит уже використаний для іншого типу відповіді.'), { statusCode: 409 });
        const priorTemplateMeta = prior.rows[0].meta?.whatsappTemplate || null;
        const priorTemplate = priorTemplateMeta ? { name: priorTemplateMeta.name, language: priorTemplateMeta.language } : null;
        const requestedTemplate = whatsappTemplate ? { name: whatsappTemplate.name, language: whatsappTemplate.language } : null;
        if (JSON.stringify(priorTemplate) !== JSON.stringify(requestedTemplate)) throw Object.assign(new Error('Цей запит уже використаний для іншого WhatsApp template.'), { statusCode: 409 });
        await client.query('COMMIT');
        const message = mapMessageRow(prior.rows[0]);
        const sendTruth = message.meta?.sendTruth || buildSendTruth('provider_unknown', {
          channel: conversation.channel, providerAttempted: null, providerAccepted: null,
          message: 'Відправку вже зареєстровано. Перевірте історію; повторно провайдеру її не надсилаємо.',
        });
        return { message, sendTruth, conversation, duplicate: true };
      }
    }

    const msg = await client.query(
      `INSERT INTO conversation_messages
         (conversation_id, direction, sender_name, content, content_type, ai_generated, meta, created_at)
       VALUES ($1, 'outbound', $2, $3, 'text', false, $4::jsonb, NOW())
       RETURNING *`,
      [conversationId, safeTruncate(senderName, MAX_NAME_LEN) || 'Operator', text,
        JSON.stringify({ ...(options.clientRequestId ? { clientRequestId: options.clientRequestId } : {}),
          ...(attachment ? { attachment: require('./omni-attachments').metadata(attachment) } : {}),
          ...(commentReply ? { commentReply } : {}),
          ...(whatsappTemplate ? { whatsappTemplate: { name: whatsappTemplate.name, language: whatsappTemplate.language, category: whatsappTemplate.category } } : {}) })]
    );

    await client.query(
      `UPDATE conversations
         SET last_message_at = NOW(),
             last_outbound_at = NOW(),
             status = CASE WHEN status = 'closed' THEN 'open' ELSE status END,
             updated_at = NOW()
       WHERE id = $1`,
      [conversationId]
    );

    await client.query('COMMIT');
    client.release();
    client = null;

    const saved = mapMessageRow(msg.rows[0]);
    let sendTruth = buildSendTruth('saved', {
      channel: conversation.channel,
      providerAttempted: false,
      providerAccepted: null,
    });
    let messageWithTruth = await saveMessageSendTruth(saved.id, sendTruth) || saved;

    if (viberPersonal) {
      const queued = await require('./omni-viber-personal-bridge').createService()
        .enqueue(conversation, saved.id, text, options.clientRequestId);
      sendTruth = buildSendTruth('saved', {
        channel: conversation.channel,
        providerAttempted: false,
        providerAccepted: null,
        providerReference: queued.commandId,
        message: 'Повідомлення збережено та поставлено в чергу Viber Personal Bridge.',
      });
      messageWithTruth = await saveMessageSendTruth(saved.id, sendTruth) || messageWithTruth;
    } else try {
      messageWithTruth = await markMessageSendAttempted(saved.id, sendTruth) || messageWithTruth;
      const delivery = whatsappTemplate ? await sendWhatsAppTemplate(conversation.externalId, whatsappTemplate, {
        businessContext: conversation.businessContext || businessContext || DEFAULT_BUSINESS_CONTEXT,
      })
        : commentReply ? await require('./omni-meta-events').sendReply(commentReply, text, conversation.businessContext)
        : attachment ? await require('./omni-attachments').sendAttachment(conversation.channel, conversation.externalId, text, attachment, conversation.businessContext)
        : await sendToChannel(conversation.channel, conversation.externalId, text, {
        businessContext: conversation.businessContext || businessContext || DEFAULT_BUSINESS_CONTEXT
      });
      sendTruth = normalizeProviderResult(conversation.channel, delivery);
      messageWithTruth = await saveMessageSendTruth(saved.id, sendTruth) || messageWithTruth;
      if (sendTruth.status === 'provider_failed_immediate' || sendTruth.status === 'provider_unknown') {
        if (conversation.channel === 'telegram') {
          logger.warn('omni.telegram.reply.failed', {
            conversationId,
            messageId: saved.id,
            externalId: conversation.externalId,
            status: sendTruth.status,
            deliveryStatus: messageWithTruth.deliveryStatus || null,
            error: sendTruth.error || null,
          });
        }
        logger.warn(`Manual message delivery not confirmed via ${conversation.channel}: ${sendTruth.error || sendTruth.status}`);
      } else if (conversation.channel === 'telegram' && sendTruth.providerAccepted) {
        logger.info('omni.telegram.reply.sent', {
          conversationId,
          messageId: saved.id,
          externalId: conversation.externalId,
          status: sendTruth.status,
          deliveryStatus: messageWithTruth.deliveryStatus || null,
          providerReference: sendTruth.providerReference || null,
        });
      }
    } catch (err) {
      if (conversation.channel === 'telegram') {
        logger.warn('omni.telegram.reply.failed', {
          conversationId,
          messageId: saved.id,
          externalId: conversation.externalId,
          status: 'exception',
          error: err.message,
        });
      }
      logger.error(`Failed to deliver manual message via ${conversation.channel}`, err);
      // A provider acceptance followed by a DB error is still an acceptance.
      // Transport exceptions are ambiguous: never encourage an automatic resend.
      if (sendTruth.providerAccepted !== true) {
        sendTruth = buildSendTruth('provider_unknown', {
          channel: conversation.channel, providerAttempted: true, providerAccepted: null,
          error: 'Не вдалося підтвердити результат. Перевірте діалог перед новою відправкою.',
        });
      }
      messageWithTruth = { ...messageWithTruth, meta: { ...messageWithTruth.meta, sendTruth },
        deliveryStatus: deliveryStatusFromSendTruth(sendTruth), providerMessageId: sendTruth.providerReference || messageWithTruth.providerMessageId };
      try {
        messageWithTruth = await saveMessageSendTruth(saved.id, sendTruth) || messageWithTruth;
      } catch (persistError) {
        logger.error('Omni send result could not be persisted', { messageId: saved.id, status: sendTruth.status });
        sendTruth = { ...sendTruth, persistencePending: true, message: 'Результат провайдера отримано, але CRM не змогла зберегти статус. Не надсилайте повторно.' };
      }
    }

    let conversationWithReplyExpectation = conversation;
    if (replyExpectation.replyExpected) {
      if (failedDeliveryStatus(messageWithTruth.deliveryStatus)) {
        logger.warn('Reply expectation was requested but immediate delivery failed; waiting_reply was not set', {
          conversationId,
          messageId: saved.id,
          channel: conversation.channel,
          deliveryStatus: messageWithTruth.deliveryStatus,
        });
      } else {
        conversationWithReplyExpectation = await setReplyExpectation(
          conversation.id,
          saved.id,
          replyExpectation
        ) || conversation;
        notifyCRM('omni:conversation', { conversation: conversationWithReplyExpectation });
      }
    }

    notifyCRM('omni:message', {
      conversation: conversationWithReplyExpectation,
      message: messageWithTruth,
      sendTruth
    });

    return {
      message: messageWithTruth,
      sendTruth,
      conversation: conversationWithReplyExpectation,
      replyExpectation: conversationWithReplyExpectation.replyExpectation || null,
    };
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    logger.error('sendManualMessage error', e);
    throw e;
  } finally {
    if (client) client.release();
  }
}

async function getWhatsAppTemplatesForConversation(conversationId, options = {}) {
  const businessContext = options.businessContext ? omniBusinessContext(options) : null;
  const params = [conversationId];
  const businessCondition = businessContext
    ? ` AND ${scopedConversationCondition(params, businessContext)}`
    : '';
  const result = await pool.query(`SELECT * FROM conversations WHERE id = $1${businessCondition}`, params);
  if (!result.rows.length) throw Object.assign(new Error(`Conversation ${conversationId} not found`), { statusCode: 404 });
  const conversation = mapConversationRow(result.rows[0]);
  if (conversation.channel !== 'whatsapp') {
    throw Object.assign(new Error('Templates доступні лише для WhatsApp-діалогів.'), {
      statusCode: 400,
      code: 'WHATSAPP_TEMPLATE_WRONG_CHANNEL',
    });
  }
  await assertRuntimeSendCapable('whatsapp', {
    businessContext: conversation.businessContext || businessContext || DEFAULT_BUSINESS_CONTEXT,
  });
  const templates = await fetchApprovedWhatsAppTemplates({
    businessContext: conversation.businessContext || businessContext || DEFAULT_BUSINESS_CONTEXT,
    refresh: options.refresh === true,
  });
  return { conversation, templates, replyWindow: conversation.whatsappReplyWindow };
}

async function sendWhatsAppTemplateMessage(conversationId, request, senderName, options = {}) {
  return sendManualMessage(conversationId, '', senderName, {
    ...options,
    whatsappTemplate: request,
  });
}

// ---------------------------------------------------------------------------
// 10. updateConversationStatus
// ---------------------------------------------------------------------------

async function updateConversationStatus(conversationId, status, assignedTo, metaUpdate, options = {}) {
  const businessContext = options.businessContext ? omniBusinessContext(options) : null;
  const sets = [];
  const params = [];
  let idx = 1;

  if (status) {
    if (!VALID_STATUSES.includes(status)) {
      throw new Error(`Invalid status: ${status}. Must be one of: ${VALID_STATUSES.join(', ')}`);
    }
    sets.push(`status = $${idx++}`);
    params.push(status);
  }
  if (assignedTo !== undefined) {
    if (assignedTo !== null && (typeof assignedTo !== 'string' || assignedTo.length > 100)) {
      throw new Error('Invalid assignedTo: must be a string up to 100 characters or null');
    }
    sets.push(`assigned_to = $${idx++}`);
    params.push(assignedTo);
  }
  if (metaUpdate && typeof metaUpdate === 'object') {
    sets.push(`meta = meta || $${idx++}::jsonb`);
    params.push(JSON.stringify(metaUpdate));
  }

  if (sets.length === 0) {
    throw new Error('Nothing to update');
  }

  sets.push('updated_at = NOW()');
  params.push(conversationId);

  const ownsTransaction = !options.client;
  let client;
  try {
    client = options.client || await pool.connect();
    if (ownsTransaction) await client.query('BEGIN');

    const businessCondition = businessContext
      ? ` AND ${scopedConversationCondition(params, businessContext)}`
      : '';
    let expectedCondition = '';
    if (options.expected && status !== undefined && Object.hasOwn(options.expected, 'status')) {
      params.push(options.expected.status);
      expectedCondition += ` AND status IS NOT DISTINCT FROM $${params.length}::text`;
    }
    if (options.expected && assignedTo !== undefined && Object.hasOwn(options.expected, 'assigned_to')) {
      params.push(options.expected.assigned_to);
      expectedCondition += ` AND assigned_to IS NOT DISTINCT FROM $${params.length}::text`;
    }
    const result = await client.query(
      `UPDATE conversations SET ${sets.join(', ')} WHERE id = $${idx}${businessCondition}${expectedCondition} RETURNING *`,
      params
    );

    if (result.rows.length === 0) {
      const currentParams = [conversationId];
      const scope = businessContext ? ' AND ' + scopedConversationCondition(currentParams, businessContext) : '';
      const current = await client.query(`SELECT * FROM conversations WHERE id = $1${scope}`, currentParams);
      if (current.rows[0] && expectedCondition) {
        throw Object.assign(new Error('Інший менеджер уже змінив це поле. Перевірте актуальний стан.'), {
          statusCode: 409, code: 'OMNI_CONVERSATION_CONFLICT', current: mapConversationRow(current.rows[0]),
        });
      }
      throw Object.assign(new Error('Розмову не знайдено'), { statusCode: 404 });
    }

    if (ownsTransaction) await client.query('COMMIT');

    const conversation = mapConversationRow(result.rows[0]);
    if (ownsTransaction) notifyCRM('omni:conversation', { conversation });
    else options.afterCommit?.push(() => notifyCRM('omni:conversation', { conversation }));

    return conversation;
  } catch (e) {
    if (ownsTransaction && client) await client.query('ROLLBACK').catch(() => {});
    logger.error('updateConversationStatus error', { code: e.code || null, message: e.message });
    throw e;
  } finally {
    if (ownsTransaction && client) client.release();
  }
}

// ---------------------------------------------------------------------------
// 11. getStats
// ---------------------------------------------------------------------------

async function getStats(options = {}) {
  const businessContext = options.businessContext ? omniBusinessContext(options) : null;
  const params = [];
  const where = businessContext
    ? `WHERE ${scopedConversationCondition(params, businessContext)}`
    : '';
  const channelCounts = await pool.query(
    `SELECT channel, COUNT(*)::int AS count FROM conversations ${where} GROUP BY channel ORDER BY count DESC`,
    params
  );

  const statusCounts = await pool.query(
    `SELECT status, COUNT(*)::int AS count FROM conversations ${where} GROUP BY status`,
    params
  );

  const needsReply = await pool.query(
    `SELECT COUNT(*)::int AS count FROM conversations c ${where ? `${where} AND` : 'WHERE'} ${NEEDS_REPLY_SQL}`,
    params
  );

  const channelMap = {};
  for (const row of channelCounts.rows) {
    channelMap[row.channel] = row.count;
  }

  const statusMap = {};
  for (const row of statusCounts.rows) {
    statusMap[row.status] = row.count;
  }

  return {
    byChannel: channelMap,
    byStatus: statusMap,
    needsReply: needsReply.rows[0]?.count || 0,
    total: Object.values(statusMap).reduce((a, b) => a + b, 0),
  };
}

// ---------------------------------------------------------------------------
// 12. getQuickReplies
// ---------------------------------------------------------------------------

async function getQuickReplies(options = {}) {
  const businessContext = options.businessContext ? omniBusinessContext(options) : null;
  const params = [];
  const where = businessContext
    ? `WHERE ${scopedConversationCondition(params, businessContext)}`
    : '';
  const result = await pool.query(
    `SELECT * FROM quick_replies ${where} ORDER BY sort_order ASC, created_at ASC LIMIT 500`,
    params
  );

  return result.rows.map((r) => ({
    id: r.id,
    title: r.title,
    content: r.content,
    category: r.category,
    sortOrder: r.sort_order,
    createdAt: r.created_at,
  }));
}

// ---------------------------------------------------------------------------
// 13. notifyCRM
// ---------------------------------------------------------------------------

async function notifyCRM(type, data) {
  try {
    const businessContext = normalizeKnownBusinessContext(data?.conversation?.businessContext || data?.businessContext);
    if (!businessContext) return 0;
    // Invalidate the authorized inbox; message content is fetched through HTTP
    // with fresh access checks instead of broadcasting customer data.
    return await broadcastBusinessEvent(type, {
      businessContext,
      conversationId: data?.conversation?.id || data?.message?.conversationId,
    }, { businessContext, page: '/omni', envelope: 'data' });
  } catch (err) {
    logger.error('notifyCRM broadcast error', { code: err.code || err.name });
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  findOrCreateConversation,
  saveInboundMessage,
  saveBotMilestoneMessage,
  processInboundMessage,
  processBotMilestone,
  getConversations,
  getMessages,
  sendManualMessage,
  getWhatsAppTemplatesForConversation,
  sendWhatsAppTemplateMessage,
  saveMessageSendTruth,
  applyProviderLifecycleReceipt,
  reassignReplyExpectationOwner,
  findActiveReplyOwnerUser,
  listReplyOwnerCandidates,
  clearReplyExpectation,
  updateReplyExpectationSla,
  updateConversationStatus,
  getStats,
  getQuickReplies,
  resolveConversationContext,
  notifyCRM,
  mapMessageRow,
  buildSendTruth,
  normalizeProviderResult,
};
