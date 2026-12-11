'use strict';

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');

// Must match the unique index from migration 207:
// idx_leads_business_external_id ON leads(business_context, source_channel, external_id)
// WHERE external_id IS NOT NULL
const LEAD_EXTERNAL_ID_CONFLICT_TARGET = '(business_context, source_channel, external_id) WHERE external_id IS NOT NULL';

const CLOSED_LEAD_STATUSES = ['booked', 'closed', 'lost'];

/**
 * Store a private Telegram message as a lead.
 * - an open lead of the same Telegram user in the same business gets the message appended;
 * - otherwise a new lead is inserted (idempotent on external_id = tg_<id>).
 * Returns { status: 'ignored' | 'appended' | 'created' | 'duplicate', lead? }.
 */
async function captureTelegramLead(db, message, options = {}) {
    const msg = message;
    if (!msg || msg.chat?.type !== 'private') return { status: 'ignored' };
    if (msg.text?.startsWith('/')) return { status: 'ignored' };

    const user = msg.from;
    const telegramId = user?.id;
    if (!telegramId) return { status: 'ignored' };

    const businessContext = options.businessContext || DEFAULT_BUSINESS_CONTEXT;
    const text = msg.text || msg.caption || '';

    const existing = await db.query(
        `SELECT id FROM leads
         WHERE business_context = $1
           AND telegram_id = $2
           AND status <> ALL($3::text[])
         ORDER BY created_at DESC NULLS LAST, id DESC
         LIMIT 1`,
        [businessContext, String(telegramId), CLOSED_LEAD_STATUSES]
    );

    if (existing.rows.length > 0) {
        const leadId = existing.rows[0].id;
        if (text) {
            await db.query(
                `UPDATE leads
                   SET notes = COALESCE(notes,'') || E'\\n[TG] ' || $1,
                       last_contact_at = NOW()
                 WHERE id = $2 AND business_context = $3`,
                [text.slice(0, 500), leadId, businessContext]
            );
        }
        return { status: 'appended', lead: { id: leadId } };
    }

    const externalId = `tg_${telegramId}`;
    const clientName = [user.first_name, user.last_name].filter(Boolean).join(' ')
        || `TG_${telegramId}`;

    const result = await db.query(
        `INSERT INTO leads
           (business_context, client_name, telegram_id, source, source_channel, external_id, notes, raw_payload, status)
         VALUES ($1, $2, $3, 'telegram', 'telegram', $4, $5, $6, 'new')
         ON CONFLICT ${LEAD_EXTERNAL_ID_CONFLICT_TARGET} DO NOTHING
         RETURNING *`,
        [
            businessContext,
            clientName,
            String(telegramId),
            externalId,
            text.slice(0, 1000) || null,
            JSON.stringify({ from: user, message_id: msg.message_id, text }),
        ]
    );

    if (result.rows.length > 0) return { status: 'created', lead: result.rows[0] };
    return { status: 'duplicate' };
}

module.exports = {
    captureTelegramLead,
    LEAD_EXTERNAL_ID_CONFLICT_TARGET,
};
