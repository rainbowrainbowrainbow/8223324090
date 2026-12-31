/**
 * lib/social-publishers/telegram.js — Telegram channel publisher (v42.3)
 */
const BasePublisher = require('./base');
const { createLogger } = require('../../utils/logger');
const log = createLogger('TelegramPublisher');

class TelegramPublisher extends BasePublisher {
    constructor() { super('telegram'); }

    format(post) {
        let text = post.body || '';
        if (text.length > 4096) text = text.substring(0, 4090) + '...';
        return { text, photo: post.media_urls?.[0] || null };
    }

    async receipt(res) {
        const data = await res.json();
        if (data?.ok === false && data.result == null && res.status < 500) {
            throw this.rejected('Telegram API error', res.status === 429);
        }
        // sendMessage and sendPhoto return a Message. Validate its integer ID
        // before string conversion. An ambiguous response must not trigger a resend.
        const id = data?.result?.message_id;
        if (res.ok !== true || res.status !== 200 || data?.ok !== true ||
            data.error_code != null || data.error != null || !Number.isSafeInteger(id) || id <= 0) {
            return { status: 'pending' };
        }
        log.info(`Published to Telegram: msg ${id}`);
        return { id: String(id), url: null };
    }

    async send(formatted, account) {
        const botToken = account.config?.bot_token || process.env.TELEGRAM_BOT_TOKEN;
        const chatId = account.account_id;
        if (!botToken) throw this.rejected('Telegram bot token не налаштований');
        if (!chatId) throw this.rejected('Telegram channel ID не вказаний');

        const baseUrl = `https://api.telegram.org/bot${botToken}`;

        if (formatted.photo) {
            const res = await fetch(`${baseUrl}/sendPhoto`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    chat_id: chatId,
                    photo: formatted.photo,
                    caption: formatted.text,
                    parse_mode: 'Markdown'
                })
            });
            return this.receipt(res);
        }

        const res = await fetch(`${baseUrl}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: chatId,
                text: formatted.text,
                parse_mode: 'Markdown'
            })
        });
        return this.receipt(res);
    }
}

module.exports = TelegramPublisher;
