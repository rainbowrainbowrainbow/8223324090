/**
 * services/leadNotifier.js — Notify managers about new leads via Telegram
 * v23.4.0: Lead Capture Integration
 */
const { pool } = require('../db');
const { sendTelegramMessage } = require('./telegram');
const { businessRecipientSql } = require('./businessUserAccess');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { createLogger } = require('../utils/logger');
const { resolveSourceKey, sourceLabel } = require('./sourceCatalog');

const log = createLogger('LeadNotifier');

// Lead fields come from public forms and webhooks. Telegram rejects a message
// with parse_mode HTML when it contains an unknown tag, so they are escaped.
function escapeTelegramHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildNewLeadText(lead) {
  // Source names come from the shared catalog (L-13); unknown keys read «Інше», never the raw value.
  const src   = resolveSourceKey(lead.source_channel) ? escapeTelegramHtml(sourceLabel(lead.source_channel)) : 'Інше';
  const name  = escapeTelegramHtml(lead.client_name || 'Без імені');
  const phone = lead.phone     ? `\n📞 ${escapeTelegramHtml(lead.phone)}`                       : '';
  const ig    = lead.instagram ? `\n📸 @${escapeTelegramHtml(lead.instagram)}`                  : '';
  const notes = lead.notes     ? `\n💬 ${escapeTelegramHtml(String(lead.notes).slice(0, 200))}` : '';

  return `🔥 <b>Новий лід</b> [${src}]\n\n`
    + `👤 <b>${name}</b>${phone}${ig}${notes}\n\n`
    + `<a href="https://${process.env.RAILWAY_PUBLIC_DOMAIN || 'localhost:3000'}/leads">Відкрити в CRM →</a>`;
}

function buildHotLeadsAlertText(leads) {
  const rows = Array.isArray(leads) ? leads : [];
  return `🔥 <b>Гарячі ліди: ${rows.length}</b>\n`
    + rows.slice(0, 5).map(l =>
      `• ${escapeTelegramHtml(l.client_name || 'Без імені')}${l.program_name ? ' — ' + escapeTelegramHtml(l.program_name) : ''}`
    ).join('\n')
    + (rows.length > 5 ? `\n... та ще ${rows.length - 5}` : '');
}

// Product requests from the Event Genix landing are not park leads (L-19).
function buildProductRequestText(request) {
  const name    = escapeTelegramHtml(request.client_name || 'Без імені');
  const phone   = request.phone ? `\nТелефон: ${escapeTelegramHtml(request.phone)}` : '';
  const details = request.notes ? `\n${escapeTelegramHtml(String(request.notes).slice(0, 300))}` : '';
  return `<b>Запит на продукт</b> №${Number(request.id) || ''}\n\n`
    + `<b>${name}</b>${phone}${details}`;
}

const LEAD_MANAGER_ROLES = Object.freeze(['manager', 'director', 'creator']);
const PRODUCT_REQUEST_ROLES = Object.freeze(['creator']);

function roleListSql(roles) {
  return roles.map(role => `'${String(role).replace(/[^a-z_]/g, '')}'`).join(', ');
}

// X-14 (LEAD-NOTIFY-SCOPE): a park lead goes only to managers of the lead's own
// business, with their role in that business (AC-30 membership rules).
async function selectLeadRecipients(businessContext, db = pool) {
  const params = [];
  const recipients = businessRecipientSql(businessContext || DEFAULT_BUSINESS_CONTEXT, params);
  const result = await db.query(
    `SELECT telegram_chat_id FROM users
     WHERE ${recipients.roleSql} IN (${roleListSql(LEAD_MANAGER_ROLES)})
       AND telegram_chat_id IS NOT NULL
       AND is_active = true
       ${recipients.condition}`,
    params
  );
  return result.rows;
}

// L-19: Event Genix product requests belong to the platform owner, the only
// role that can open them (GET /api/leads/product-requests is creator-only).
async function selectProductRequestRecipients(db = pool) {
  const result = await db.query(
    `SELECT telegram_chat_id FROM users
     WHERE role IN (${roleListSql(PRODUCT_REQUEST_ROLES)})
       AND telegram_chat_id IS NOT NULL
       AND is_active = true`
  );
  return result.rows;
}

function deliver(rows, text, kind, company) {
  if (!rows.length) {
    log.warn(`No recipients with telegram_chat_id for ${kind} notification`);
    return 0;
  }
  for (const row of rows) {
    sendTelegramMessage(row.telegram_chat_id, text, { company, parse_mode: 'HTML' })
      .catch(e => log.warn(`${kind} notification failed: ${e.message}`));
  }
  return rows.length;
}

async function notifyNewLead(lead) {
  try {
    const businessContext = lead?.business_context || lead?.businessContext || DEFAULT_BUSINESS_CONTEXT;
    return deliver(await selectLeadRecipients(businessContext), buildNewLeadText(lead), 'lead', businessContext);
  } catch (err) {
    log.error('notifyNewLead error', err);
    return 0;
  }
}

async function notifyProductRequest(request) {
  try {
    return deliver(await selectProductRequestRecipients(), buildProductRequestText(request), 'product request', DEFAULT_BUSINESS_CONTEXT);
  } catch (err) {
    log.error('notifyProductRequest error', err);
    return 0;
  }
}

module.exports = {
  notifyNewLead,
  notifyProductRequest,
  selectLeadRecipients,
  selectProductRequestRecipients,
  LEAD_MANAGER_ROLES,
  PRODUCT_REQUEST_ROLES,
  buildNewLeadText,
  buildProductRequestText,
  buildHotLeadsAlertText,
  escapeTelegramHtml
};
