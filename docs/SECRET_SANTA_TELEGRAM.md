# Secret Santa Telegram delivery

The public form uses @EventGenixSantaPostBot. Set SANTA_TELEGRAM_BOT_TOKEN and
SANTA_TELEGRAM_WEBHOOK_SECRET on the target CRM service. The latter must be a
Telegram-compatible webhook secret. PUBLIC_BASE_URL must point to that
environment's public HTTPS origin.

For a production cutover, deploy the candidate and verify its public health
before changing the bot's webhook. Verify getMe returns EventGenixSantaPostBot,
then use Telegram setWebhook with the target origin plus /santa/telegram/webhook,
the matching secret_token and allowed_updates containing message. Verify the
URL with getWebhookInfo. Keep the token and webhook secret out of logs.

Telegram delivers updates for a bot to one webhook at a time. Complete the two
QA games before switching this bot to production. Old QA invitations and
unredeemed codes belong to the QA database. To return the bot to QA, restore
its QA webhook URL and matching QA secret. Disable code issuance in the
environment that no longer owns the webhook.

Migration 457 distinguishes existing CRM-bot bindings from new dedicated-bot
bindings. Previously registered participants retain their original delivery
channel. A plain start gives instructions. A start from an invitation issues
a game-scoped 30-minute code in a private chat.
