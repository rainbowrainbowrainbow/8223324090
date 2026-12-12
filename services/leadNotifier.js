/**
 * services/leadNotifier.js — Notify managers about new leads via Telegram
 * v23.4.0: Lead Capture Integration
 */
const { pool } = require('../db');
const { sendTelegramMessage } = require('./telegram');
const { businessRecipientSql } = require('./businessUserAccess');
const { createLogger } = require('../utils/logger');

const log = createLogger('LeadNotifier');

const SOURCE_LABELS = {
  telegram:       '🔵 Telegram',
  facebook:       '🔷 Facebook',
  instagram:      '🟣 Instagram',
  viber:          '🟢 Viber',
  tiktok:         '⚫ TikTok',
  turbo:          '🟠 Turbo',
  bnderoga:       '🟡 BnD',
  universal:      '🌐 Universal',
  manual:         '✏️ Ручний',
  landing:        '🌐 Лендінг',
};

// Lead fields come from public forms and webhooks. Telegram rejects a message
// with parse_mode HTML when it contains an unknown tag, so they are escaped.
function escapeTelegramHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildNewLeadText(lead) {
  const src   = SOURCE_LABELS[lead.source_channel] || `📥 ${escapeTelegramHtml(lead.source_channel || '?')}`;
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

async function notifyNewLead(lead) {
  try {
    // AC-30: only members of the lead's business, with their role in that business.
    const params = [];
    const recipients = businessRecipientSql(lead?.business_context || lead?.businessContext, params);
    const managers = await pool.query(
      `SELECT telegram_chat_id FROM users
       WHERE ${recipients.roleSql} IN ('manager', 'director', 'creator')
         AND telegram_chat_id IS NOT NULL
         AND is_active = true
         ${recipients.condition}`,
      params
    );

    if (managers.rows.length === 0) {
      log.warn('No managers with telegram_chat_id for lead notification');
      return;
    }

    const text = buildNewLeadText(lead);

    for (const row of managers.rows) {
      sendTelegramMessage(row.telegram_chat_id, text, { parse_mode: 'HTML' })
        .catch(e => log.warn(`Notify failed for ${row.telegram_chat_id}: ${e.message}`));
    }
  } catch (err) {
    log.error('notifyNewLead error', err);
  }
}

module.exports = { notifyNewLead, buildNewLeadText, buildHotLeadsAlertText, escapeTelegramHtml };
