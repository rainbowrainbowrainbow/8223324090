'use strict';

/**
 * Canonical communication-provider connection truth.
 *
 * Browser code consumes only normalized, masked account state from this module.
 * Raw provider secrets are accepted by management endpoints, encrypted before
 * storage, and never returned to the client.
 */

const crypto = require('crypto');
const https = require('https');
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const {
  DEFAULT_BUSINESS_CONTEXT,
  normalizeBusinessContext,
} = require('./businessContext');
const { createBinotelClient } = require('./binotel-client');
const {
  listSmsProviderDefinitions,
  getSmsProviderDefinition,
  normalizeSmsProvider,
  defaultSmsProvider,
  inferSmsProviderFromValues,
  smsEnvConfig,
  validateSmsRuntime,
  verifySmsRuntime,
} = require('./omni-sms-providers');

const log = createLogger('OmniAccounts');

const CONNECTION_TABLE = 'omni_provider_connections';
const SECRET_PREFIX = 'egx:v1:';
const SECRET_KEY_SOURCE = process.env.OMNI_CONNECTION_SECRET_KEY || process.env.JWT_SECRET || 'eventgenix-local-omni-connection-key';
const SECRET_KEY = crypto.createHash('sha256').update(String(SECRET_KEY_SOURCE)).digest();
const SAFE_HTTP_TIMEOUT_MS = 12000;

function omniBusinessContext(options = {}) {
  return normalizeBusinessContext(options.businessContext || options.business_context || DEFAULT_BUSINESS_CONTEXT);
}

function includeEnvironmentConfig(options = {}) {
  if (typeof options.includeEnvironment === 'boolean') return options.includeEnvironment;
  return omniBusinessContext(options) === DEFAULT_BUSINESS_CONTEXT;
}

const STATUS_COPY = {
  connected: 'Підключено',
  disconnected: 'Не підключено',
  limited: 'Працює частково',
  token_expired: 'Токен не приймається',
  misconfigured: 'Потрібне налаштування',
  webhook_missing: 'Прийом не налаштовано',
  history_only: 'Журнал дзвінків',
  provider_unreachable: 'Провайдер не відповів',
  needs_rebind: 'Потрібна перепривʼязка',
};

const CHANNELS = [
  {
    channel: 'telegram',
    label: 'Telegram',
    provider: 'telegram',
    purpose: 'inbox',
    purposeLabel: 'Inbox Telegram',
    providerKind: 'bot',
    envKeys: ['TELEGRAM_BOT_TOKEN', 'OMNI_TELEGRAM_BRIDGE_URL', 'OMNI_TELEGRAM_BRIDGE_TOKEN'],
    accountEnvKeys: ['TELEGRAM_BOT_USERNAME', 'TELEGRAM_DEFAULT_CHAT_ID', 'OMNI_TELEGRAM_BRIDGE_URL'],
    sendSupported: true,
    receiveSupported: true,
    credentialMap: {
      botToken: 'TELEGRAM_BOT_TOKEN',
      botUsername: 'TELEGRAM_BOT_USERNAME',
      defaultChatId: 'TELEGRAM_DEFAULT_CHAT_ID',
      bridgeSendUrl: 'OMNI_TELEGRAM_BRIDGE_URL',
      bridgeSendToken: 'OMNI_TELEGRAM_BRIDGE_TOKEN',
      webhookSecret: 'OMNI_TELEGRAM_WEBHOOK_SECRET',
    },
    fields: [
      { name: 'botToken', label: 'Токен бота для переписки', type: 'secret', required: true, placeholder: '123456:ABC-DEF...', hint: 'Токен бота з @BotFather, якому пишуть клієнти. Токен бота звітів сюди не вставляйте.' },
      { name: 'webhookSecret', label: 'Секрет webhook', type: 'secret', required: false, receiveRequired: true, placeholder: 'секрет Telegram webhook', hint: 'Має збігатися з secret_token, який ви вказали, коли реєстрували webhook у Telegram. Без нього CRM не прийме повідомлення.' },
      { name: 'botUsername', label: 'Імʼя бота (username)', type: 'text', required: false, placeholder: '@eventgenix_inbox_bot', hint: 'Не обовʼязково: CRM сама дізнається імʼя бота під час перевірки.' },
      { name: 'defaultChatId', label: 'ID чату для тесту', type: 'text', required: false, placeholder: '-1001234567890', hint: 'Не обовʼязково. Якщо вказати, кнопка «Тест» надішле в цей чат одне тестове повідомлення.' },
    ],
    webhookPath: '/api/omni/webhook/telegram',
    webhookNote: 'Webhook бота для переписки має вести саме на /api/omni/webhook/telegram. Адреса /api/report-bot/webhook належить боту звітів.',
    businessImpact: 'Переписка з клієнтами в Telegram. Бот звітів підключається окремою карткою і цей канал не замінює.',
    localValidation: validateTelegram,
    verifier: verifyTelegram,
    envWarning: 'Telegram не підключено: немає токена бота.',
  },
  {
    channel: 'viber',
    label: 'Viber Bot API',
    provider: 'viber',
    purpose: 'inbox',
    purposeLabel: 'Viber bot inbox',
    providerKind: 'messenger',
    envKeys: ['VIBER_TOKEN'],
    accountEnvKeys: ['VIBER_SENDER_NAME'],
    sendSupported: true,
    receiveSupported: true,
    credentialMap: {
      token: 'VIBER_TOKEN',
      senderName: 'VIBER_SENDER_NAME',
    },
    fields: [
      { name: 'token', label: 'Токен Viber-бота', type: 'secret', required: true, placeholder: 'токен з Viber Admin Panel', hint: 'Токен бота з partners.viber.com.' },
      { name: 'senderName', label: 'Назва відправника', type: 'text', required: false, placeholder: 'EventGenix', hint: 'Показується як імʼя відправника у Viber.' },
      { name: 'senderAvatar', label: 'Аватар (посилання)', type: 'url', required: false, placeholder: 'https://...', hint: 'Не обовʼязково: HTTPS-посилання на картинку відправника.' },
    ],
    webhookPath: '/api/omni/webhook/viber',
    businessImpact: 'Офіційний Viber-бот. Для звичайного особистого Viber є окрема картка Viber Personal Bridge.',
    localValidation: validateViber,
    verifier: verifyViber,
    envWarning: 'Viber-бот не підключено: немає токена.',
  },
  {
    channel: 'viber_personal',
    label: 'Viber Personal Bridge',
    provider: 'viber',
    purpose: 'inbox',
    purposeLabel: 'Viber personal inbox',
    providerKind: 'personal_bridge',
    envKeys: [
      'OMNI_VIBER_PERSONAL_BRIDGE_ID',
      'OMNI_VIBER_PERSONAL_ACCOUNT_ID',
      'OMNI_VIBER_PERSONAL_ACCOUNT_EPOCH',
      'OMNI_VIBER_PERSONAL_BRIDGE_TOKEN',
    ],
    accountEnvKeys: ['OMNI_VIBER_PERSONAL_BRIDGE_ID'],
    sendSupported: true,
    receiveSupported: true,
    credentialMap: {
      bridgeId: 'OMNI_VIBER_PERSONAL_BRIDGE_ID',
      accountId: 'OMNI_VIBER_PERSONAL_ACCOUNT_ID',
      accountEpoch: 'OMNI_VIBER_PERSONAL_ACCOUNT_EPOCH',
      bridgeToken: 'OMNI_VIBER_PERSONAL_BRIDGE_TOKEN',
    },
    fields: [],
    businessImpact: 'Персональний Viber працює через окрему Windows-машину. CRM ставить відповіді в чергу; міст приймає та виконує їх без автоматичних відповідей.',
    webhookNote: 'Міст сам відкриває вихідне HTTPS-зʼєднання до CRM. Публічний Viber Bot webhook для цього конектора не потрібен.',
    localValidation: validateViberPersonal,
    verifier: verifyViberPersonal,
    envWarning: 'Viber Personal Bridge не налаштований',
  },
  {
    channel: 'sms',
    label: 'SMS',
    provider: 'sms',
    purpose: 'inbox',
    purposeLabel: 'SMS inbox',
    providerKind: 'sms',
    envKeys: ['FLYSMS_API_KEY', 'SMS_FLY_API_KEY', 'SMSFLY_API_KEY', 'TURBOSMS_TOKEN'],
    accountEnvKeys: ['FLYSMS_SENDER', 'SMS_FLY_SENDER', 'SMSFLY_SENDER', 'TURBOSMS_SENDER'],
    sendSupported: true,
    receiveSupported: true,
    credentialMap: {},
    fields: [],
    providerOptions: listSmsProviderDefinitions(),
    webhookPath: '/api/omni/webhook/sms',
    businessImpact: 'Без SMS CRM не зможе надсилати SMS-нагадування або відповіді через SMS-шлюз.',
    localValidation: validateSms,
    verifier: verifySms,
    envWarning: 'СМС не підключено: немає ключа провайдера.',
  },
  {
    channel: 'facebook',
    label: 'Facebook',
    provider: 'facebook',
    purpose: 'inbox',
    purposeLabel: 'Facebook inbox',
    providerKind: 'meta',
    envKeys: ['FB_PAGE_TOKEN'],
    accountEnvKeys: ['FB_PAGE_NAME', 'FB_PAGE_ID'],
    sendSupported: true,
    receiveSupported: true,
    credentialMap: {
      pageToken: 'FB_PAGE_TOKEN',
      pageId: 'FB_PAGE_ID',
      pageName: 'FB_PAGE_NAME',
      appSecret: 'META_APP_SECRET',
      verifyToken: 'META_VERIFY_TOKEN',
    },
    fields: [
      { name: 'pageToken', label: 'Токен сторінки Facebook', type: 'secret', required: true, placeholder: 'EAAB...', hint: 'Токен сторінки Facebook з дозволами для Messenger.' },
      { name: 'pageId', label: 'Page ID', type: 'text', required: true, placeholder: '1234567890', hint: 'ID сторінки привʼязує вхідні події до правильного бізнесу.' },
      { name: 'pageName', label: 'Назва сторінки', type: 'text', required: false, placeholder: 'Event Genix', hint: 'Людська назва для адмінів.' },
      { name: 'appSecret', label: 'Секрет застосунку Meta (App Secret)', type: 'secret', required: false, receiveRequired: true, placeholder: 'app secret', hint: 'Без нього CRM не може перевірити підпис Meta і не приймає повідомлення.' },
      { name: 'verifyToken', label: 'Токен перевірки webhook (Verify Token)', type: 'secret', required: false, receiveRequired: true, placeholder: 'verify token', hint: 'Придумайте довгий рядок і вкажіть той самий у кабінеті Meta під час підписки webhook.' },
    ],
    webhookPath: '/api/omni/webhook/meta',
    businessImpact: 'Без Facebook CRM не зможе відповідати у Messenger; без webhook можуть не приходити нові повідомлення.',
    localValidation: validateMeta,
    verifier: verifyMeta('facebook'),
    envWarning: 'Facebook не підключено: немає токена сторінки.',
  },
  {
    channel: 'instagram',
    label: 'Instagram',
    provider: 'instagram',
    purpose: 'inbox',
    purposeLabel: 'Instagram inbox',
    providerKind: 'meta',
    envKeys: ['IG_PAGE_TOKEN'],
    accountEnvKeys: ['IG_ACCOUNT_NAME', 'IG_PAGE_ID'],
    sendSupported: true,
    receiveSupported: true,
    credentialMap: {
      pageToken: 'IG_PAGE_TOKEN',
      pageId: 'IG_PAGE_ID',
      instagramAccountId: 'IG_ACCOUNT_ID',
      accountName: 'IG_ACCOUNT_NAME',
      appSecret: 'META_APP_SECRET',
      verifyToken: 'META_VERIFY_TOKEN',
    },
    fields: [
      { name: 'pageToken', label: 'Токен сторінки Facebook', type: 'secret', required: true, placeholder: 'EAAB...', hint: 'Токен Facebook Page, повʼязаної з професійним Instagram-акаунтом.' },
      { name: 'pageId', label: 'Facebook Page ID', type: 'text', required: true, placeholder: '1234567890', hint: 'ID повʼязаної сторінки Facebook.' },
      { name: 'instagramAccountId', label: 'Instagram account ID', type: 'text', required: true, placeholder: '1784...', hint: 'Окремий ID Instagram Business/Creator акаунта; використовується для перевірки власника вхідних подій.' },
      { name: 'accountName', label: 'Назва акаунта', type: 'text', required: false, placeholder: '@eventgenix', hint: 'Показується у CRM після підключення.' },
      { name: 'appSecret', label: 'Секрет застосунку Meta (App Secret)', type: 'secret', required: false, receiveRequired: true, placeholder: 'app secret', hint: 'Без нього CRM не може перевірити підпис Meta і не приймає повідомлення.' },
      { name: 'verifyToken', label: 'Токен перевірки webhook (Verify Token)', type: 'secret', required: false, receiveRequired: true, placeholder: 'verify token', hint: 'Придумайте довгий рядок і вкажіть той самий у кабінеті Meta під час підписки webhook.' },
    ],
    webhookPath: '/api/omni/webhook/meta',
    businessImpact: 'Без Instagram CRM не зможе відповідати у Direct; без webhook нові діалоги можуть не потрапити в Omni.',
    localValidation: validateMeta,
    verifier: verifyMeta('instagram'),
    envWarning: 'Instagram не підключено: немає токена сторінки.',
  },
  {
    channel: 'whatsapp',
    label: 'WhatsApp',
    provider: 'whatsapp_cloud_api',
    purpose: 'inbox',
    purposeLabel: 'WhatsApp inbox',
    providerKind: 'meta',
    envKeys: ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_WABA_ID'],
    accountEnvKeys: ['WHATSAPP_DISPLAY_PHONE_NUMBER', 'WHATSAPP_ACCOUNT_NAME'],
    sendSupported: true,
    receiveSupported: true,
    credentialMap: {
      accessToken: 'WHATSAPP_ACCESS_TOKEN',
      phoneNumberId: 'WHATSAPP_PHONE_NUMBER_ID',
      wabaId: 'WHATSAPP_WABA_ID',
      displayPhoneNumber: 'WHATSAPP_DISPLAY_PHONE_NUMBER',
      accountName: 'WHATSAPP_ACCOUNT_NAME',
      appSecret: 'WHATSAPP_APP_SECRET',
      verifyToken: 'WHATSAPP_VERIFY_TOKEN',
      apiVersion: 'WHATSAPP_GRAPH_API_VERSION',
    },
    fields: [
      { name: 'accessToken', label: 'WhatsApp access token', type: 'secret', required: true, placeholder: 'EAAG...', hint: 'Permanent або system user token для WhatsApp Cloud API.' },
      { name: 'phoneNumberId', label: 'Phone Number ID', type: 'text', required: true, placeholder: '1234567890', hint: 'ID номера з WhatsApp Business Platform; webhook прийматиме тільки події цього номера.' },
      { name: 'wabaId', label: 'WhatsApp Business Account ID', type: 'text', required: true, placeholder: '1234567890', hint: 'WABA ID потрібен, щоб відсікти події чужого акаунта до запису в CRM.' },
      { name: 'appSecret', label: 'Секрет застосунку Meta (App Secret)', type: 'secret', required: true, placeholder: 'app secret', hint: 'Потрібен для перевірки X-Hub-Signature-256 на webhook.' },
      { name: 'verifyToken', label: 'Токен перевірки webhook (Verify Token)', type: 'secret', required: true, placeholder: 'verify token', hint: 'Токен, який Meta перевіряє під час підписки webhook.' },
      { name: 'displayPhoneNumber', label: 'Display phone number', type: 'text', required: false, placeholder: '+380...', hint: 'Людський номер для адмінів; CRM не використовує його як секрет.' },
      { name: 'accountName', label: 'Назва акаунта', type: 'text', required: false, placeholder: 'Event Genix WhatsApp', hint: 'Показується в картці підключення.' },
      { name: 'apiVersion', label: 'Graph API version', type: 'text', required: false, placeholder: 'v21.0', hint: 'Опційно. За замовчуванням CRM використовує v21.0.' },
    ],
    webhookPath: '/api/omni/webhook/whatsapp',
    webhookNote: 'У Meta Webhooks підпишіть WhatsApp Business Account на messages. CRM приймає тільки підписані події з очікуваними WABA ID та Phone Number ID.',
    businessImpact: 'WhatsApp у CRM працює через офіційну WhatsApp Business Platform / Cloud API. Довільна відповідь можлива лише у 24-годинному customer service window; після його завершення Omni може надіслати схвалений у Meta шаблон.',
    localValidation: validateWhatsApp,
    verifier: verifyWhatsApp,
    envWarning: 'WhatsApp не підключено: немає даних WhatsApp Cloud API.',
  },
  {
    channel: 'binotel',
    label: 'Binotel',
    provider: 'binotel',
    purpose: 'history',
    purposeLabel: 'Журнал дзвінків',
    providerKind: 'telephony',
    envKeys: ['BINOTEL_WEBHOOK_SECRET', 'BINOTEL_API_KEY', 'BINOTEL_KEY'],
    accountEnvKeys: ['BINOTEL_ACCOUNT_NAME'],
    sendSupported: false,
    receiveSupported: true,
    inboundOnly: true,
    credentialMap: {
      webhookSecret: 'BINOTEL_WEBHOOK_SECRET',
      apiKey: 'BINOTEL_API_KEY',
      apiSecret: 'BINOTEL_KEY',
      accountName: 'BINOTEL_ACCOUNT_NAME',
    },
    fields: [
      { name: 'apiKey', label: 'Ключ API (key)', type: 'secret', required: true, placeholder: 'key від Binotel', hint: 'Видає підтримка Binotel на запит «доступ до API».' },
      { name: 'apiSecret', label: 'Секрет API (secret)', type: 'secret', required: true, placeholder: 'secret від Binotel', hint: 'Видають разом із ключем. З цією парою працюють журнал, поточні дзвінки й записи.' },
      { name: 'webhookSecret', label: 'Секрет webhook', type: 'secret', required: false, placeholder: 'секрет webhook', hint: 'Не обовʼязково. Потрібен лише для миттєвих подій; журнал дзвінків працює без нього.' },
      { name: 'accountName', label: 'Назва телефонії', type: 'text', required: false, placeholder: 'Binotel EventGenix', hint: 'Людська назва для адмінів.' },
    ],
    webhookPath: '/api/omni/webhook/binotel',
    businessImpact: 'Журнал дзвінків, пропущені, поточні розмови й записи з Binotel. Писати клієнтам через цей канал не можна.',
    localValidation: validateBinotel,
    verifier: verifyBinotel,
    envWarning: 'Binotel не підключено: немає ключа і секрета API.',
    limitedWarning: 'Binotel показує дзвінки. Повідомлення через нього не надсилаються.',
  },
  {
    channel: 'report_bot',
    label: 'Бот звітів',
    provider: 'telegram',
    purpose: 'reports',
    purposeLabel: 'Telegram reports',
    providerKind: 'bot',
    envKeys: ['REPORT_BOT_TOKEN'],
    accountEnvKeys: ['REPORT_BOT_USERNAME', 'REPORT_BOT_API_KEY'],
    sendSupported: true,
    receiveSupported: true,
    credentialMap: {
      botToken: 'REPORT_BOT_TOKEN',
      botUsername: 'REPORT_BOT_USERNAME',
      webhookSecret: 'REPORT_WEBHOOK_SECRET',
      apiKey: 'REPORT_BOT_API_KEY',
    },
    fields: [
      { name: 'botToken', label: 'Токен бота звітів', type: 'secret', required: true, placeholder: '123456:ABC-DEF...', hint: 'Окремий Telegram-бот для фінансових звітів.' },
      { name: 'botUsername', label: 'Username бота', type: 'text', required: false, placeholder: '@eventgenix_report_bot', hint: 'Не обовʼязково: CRM спробує отримати username через getMe.' },
      { name: 'webhookSecret', label: 'Секрет webhook', type: 'secret', required: true, placeholder: 'секрет Telegram webhook', hint: 'Має збігатися з secret_token, з яким зареєстровано webhook бота звітів.' },
      { name: 'apiKey', label: 'Ключ API для бота', type: 'secret', required: true, placeholder: 'довгий випадковий рядок', hint: 'З цим ключем бот звітів звертається до CRM.' },
    ],
    webhookPath: '/api/report-bot/webhook',
    webhookNote: 'Це окремий бот. Повідомлення клієнтів він не приймає.',
    businessImpact: 'Бот звітів приймає фінансові й службові звіти. Переписку з клієнтами він не вмикає.',
    localValidation: validateReportBot,
    verifier: verifyReportBot,
    envWarning: 'Бот звітів не підключено: немає токена.',
  },
];

const CHANNEL_MAP = new Map(CHANNELS.map(def => [def.channel, def]));
const SECRET_FIELD_TYPES = new Set(['secret', 'password', 'token']);
const WHATSAPP_ACTIVATION_PREFLIGHT = [
  { key: 'wabaId', label: 'WABA ID', source: 'WhatsApp Business Account', secret: false },
  { key: 'phoneNumberId', label: 'Phone Number ID', source: 'номер у WhatsApp Business Platform', secret: false },
  { key: 'accessToken', label: 'Постійний токен доступу', source: 'системний користувач Meta', secret: true },
  { key: 'appSecret', label: 'Секрет застосунку Meta (App Secret)', source: 'налаштування застосунку Meta', secret: true },
  { key: 'verifyToken', label: 'Токен перевірки webhook (Verify Token)', source: 'рядок, який ви придумали самі', secret: true },
];

function normalizeChannel(channel) {
  return String(channel || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
}

function providerDefinition(channel) {
  return CHANNEL_MAP.get(normalizeChannel(channel)) || null;
}

function isTelegramBridgeEnvKey(key) {
  return String(key || '').startsWith('OMNI_TELEGRAM_BRIDGE_')
    || String(key || '') === 'OMNI_TELEGRAM_WEBHOOK_SECRET';
}

function envKeysForContext(def, keys = [], options = {}) {
  if (!def || def.channel !== 'telegram' || telegramBridgeEnvAllowed(options)) return keys;
  return keys.filter(key => !isTelegramBridgeEnvKey(key));
}

function shouldUseCredentialEnv(def, envKey, options = {}) {
  return !def || def.channel !== 'telegram' || !isTelegramBridgeEnvKey(envKey) || telegramBridgeEnvAllowed(options);
}

function hasEnv(keys = [], options = {}, def = null) {
  if (!includeEnvironmentConfig(options)) return false;
  return envKeysForContext(def, keys, options).some(key => String(process.env[key] || '').trim());
}

function firstEnv(keys = [], options = {}, def = null) {
  if (!includeEnvironmentConfig(options)) return null;
  for (const key of envKeysForContext(def, keys, options)) {
    const value = String(process.env[key] || '').trim();
    if (value) return value;
  }
  return null;
}

function telegramBridgeEnvAllowed(options = {}) {
  const configuredContext = String(process.env.OMNI_TELEGRAM_BRIDGE_BUSINESS_CONTEXT || '').trim();
  if (!configuredContext) return includeEnvironmentConfig(options);
  return normalizeBusinessContext(configuredContext) === omniBusinessContext(options);
}

function envConfig(def, options = {}) {
  if (!includeEnvironmentConfig(options)) {
    if (def.channel === 'telegram' && telegramBridgeEnvAllowed(options)) {
      const bridgeValues = {};
      for (const [field, envKey] of Object.entries(def.credentialMap || {})) {
        if (!String(field).startsWith('bridge') && field !== 'webhookSecret') continue;
        const value = String(process.env[envKey] || '').trim();
        if (value) bridgeValues[field] = value;
      }
      return bridgeValues;
    }
    return {};
  }
  if (isSmsDefinition(def)) return smsEnvConfig(def.provider || defaultSmsProvider());
  const values = {};
  Object.entries(def.credentialMap || {}).forEach(([field, envKey]) => {
    if (!shouldUseCredentialEnv(def, envKey, options)) return;
    const value = String(process.env[envKey] || '').trim();
    if (value) values[field] = value;
  });
  return values;
}

function fieldByName(def, name) {
  return (def.fields || []).find(field => field.name === name) || null;
}

function isSecretField(def, fieldName) {
  const field = fieldByName(def, fieldName);
  return Boolean(field && SECRET_FIELD_TYPES.has(field.type));
}

function encryptSecret(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', SECRET_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${SECRET_PREFIX}${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

function decryptSecret(value) {
  if (!value || typeof value !== 'string') return '';
  if (!value.startsWith(SECRET_PREFIX)) return value;
  const raw = value.slice(SECRET_PREFIX.length);
  const [ivB64, tagB64, dataB64] = raw.split('.');
  if (!ivB64 || !tagB64 || !dataB64) return '';
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', SECRET_KEY, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch (err) {
    log.warn('Failed to decrypt Omni provider secret', { reason: err.message });
    return '';
  }
}

function maskSecret(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  if (text.length <= 8) return `${text.slice(0, 2)}••••${text.slice(-2)}`;
  return `${text.slice(0, 4)}••••${text.slice(-4)}`;
}

function maskIdentifier(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  if (text.startsWith('@')) return text;
  if (text.length <= 6) return text;
  return `${text.slice(0, 3)}…${text.slice(-3)}`;
}

function safeJson(value, fallback = {}) {
  if (!value) return fallback;
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function normalizeCredentialsFromRow(row) {
  const config = safeJson(row?.credentials, {});
  return {
    values: safeJson(config.values, {}),
    secrets: safeJson(config.secrets, {}),
    masks: safeJson(config.masks, {}),
  };
}

function isSmsDefinition(def) {
  return def && def.channel === 'sms';
}

function smsProviderFromRow(row) {
  const config = normalizeCredentialsFromRow(row);
  return inferSmsProviderFromValues(config.values, config.secrets);
}

function smsProviderFromPayload(payload = {}, existingRow = null) {
  const incoming = payload.fields && typeof payload.fields === 'object' ? payload.fields : payload;
  const selected = normalizeSmsProvider(incoming.provider || payload.provider || incoming.smsProvider);
  return selected || smsProviderFromRow(existingRow);
}

function withSmsProviderDefinition(def, provider) {
  if (!isSmsDefinition(def)) return def;
  const providerDef = getSmsProviderDefinition(provider) || getSmsProviderDefinition(defaultSmsProvider());
  return {
    ...def,
    provider: providerDef.provider,
    providerLabel: providerDef.label,
    providerKind: 'sms',
    envKeys: providerDef.envKeys,
    accountEnvKeys: providerDef.accountEnvKeys,
    credentialMap: providerDef.credentialMap,
    fields: providerDef.fields,
    webhookNote: providerDef.webhookNote,
  };
}

function activeDefinitionForRow(def, row) {
  return isSmsDefinition(def) ? withSmsProviderDefinition(def, smsProviderFromRow(row)) : def;
}

function activeDefinitionForPayload(def, payload = {}, existingRow = null) {
  return isSmsDefinition(def) ? withSmsProviderDefinition(def, smsProviderFromPayload(payload, existingRow)) : def;
}

function runtimeValuesFromConnection(def, row) {
  const config = normalizeCredentialsFromRow(row);
  const values = { ...config.values };
  Object.entries(config.secrets).forEach(([field, encrypted]) => {
    const secret = decryptSecret(encrypted);
    if (secret) values[field] = secret;
  });
  return values;
}

function mergeRuntimeConfig(def, row, options = {}) {
  if (row && (row.status === 'disconnected' || row.status === 'needs_rebind')) return {};
  return {
    ...envConfig(def, options),
    ...(row ? runtimeValuesFromConnection(def, row) : {}),
  };
}

function setupFieldsForClient(def, row, options = {}) {
  const config = normalizeCredentialsFromRow(row);
  const envValues = envConfig(def, options);
  return (def.fields || []).map(field => {
    const hasSavedSecret = isSecretField(def, field.name) && Boolean(config.secrets[field.name]);
    const hasEnvValue = Boolean(envValues[field.name]);
    const savedValue = !isSecretField(def, field.name) ? config.values[field.name] || '' : '';
    return {
      ...field,
      value: savedValue,
      hasSavedValue: hasSavedSecret || hasEnvValue || Boolean(savedValue),
      maskedValue: isSecretField(def, field.name)
        ? (config.masks[field.name] || (hasEnvValue ? maskSecret(envValues[field.name]) : null))
        : (savedValue || (hasEnvValue ? maskIdentifier(envValues[field.name]) : null)),
    };
  });
}

// Names only: this list tells the operator what to add, never what is stored.
function missingFieldsForClient(def, runtime = {}) {
  const bridged = def.channel === 'telegram' && telegramBridgeRuntimeConfigured(runtime);
  return (def.fields || [])
    .filter(field => (field.required || field.receiveRequired) && !runtime[field.name])
    .filter(field => !(bridged && field.name === 'botToken'))
    .map(field => {
      const envKey = def.credentialMap?.[field.name];
      return {
        name: field.name,
        label: field.label,
        env: (Array.isArray(envKey) ? envKey[0] : envKey) || null,
        blocks: field.required ? 'channel' : 'receive',
      };
    });
}

function telegramBridgeRuntimeConfigured(runtime = {}) {
  return Boolean(runtime.bridgeSendUrl && runtime.bridgeSendToken && runtime.webhookSecret);
}

function publicConnectionSummary(def, row, runtime = {}, options = {}) {
  const envConnected = def.channel === 'telegram'
    ? Boolean(runtime.botToken || telegramBridgeRuntimeConfigured(runtime))
    : hasEnv(def.envKeys, options, def);
  const connected = envConnected || Boolean(row && row.status !== 'disconnected' && row.status !== 'needs_rebind');
  const accountName =
    row?.account_display_name
    || runtime.botUsername
    || runtime.accountName
    || runtime.displayPhoneNumber
    || runtime.pageName
    || runtime.senderName
    || runtime.sender
    || (telegramBridgeRuntimeConfigured(runtime) ? 'Telegram bot bridge' : null)
    || firstEnv(def.accountEnvKeys, options, def)
    || (connected ? `${def.label}: налаштовано` : null);
  return {
    connected,
    accountName,
    maskedIdentifier: row?.masked_identifier || maskIdentifier(
      runtime.defaultChatId || runtime.pageId || runtime.phoneNumberId || runtime.displayPhoneNumber || runtime.sender || runtime.apiKey || runtime.botUsername || runtime.bridgeSendUrl || firstEnv(def.accountEnvKeys, options, def)
    ),
  };
}

function providerOptionsForClient(def, row, options = {}) {
  if (!isSmsDefinition(def)) return [];
  const base = CHANNEL_MAP.get('sms') || def;
  return listSmsProviderDefinitions().map(option => {
    const optionDef = withSmsProviderDefinition(base, option.provider);
    return {
      value: option.provider,
      label: option.label,
      fields: setupFieldsForClient(optionDef, row, options),
      setupSteps: setupSteps(optionDef, options),
      webhookUrl: publicWebhookUrl(optionDef, options),
      webhookNote: option.webhookNote || null,
      businessImpact: optionDef.businessImpact,
    };
  });
}

function statusFromRowOrEnv(def, row, now = new Date(), options = {}) {
  def = activeDefinitionForRow(def, row);
  const businessContext = omniBusinessContext(options);
  const scopedOptions = { ...options, businessContext };
  const runtime = mergeRuntimeConfig(def, row, scopedOptions);
  const summary = publicConnectionSummary(def, row, runtime, scopedOptions);
  const activationPreflight = whatsappActivationPreflight(def, runtime, scopedOptions);
  let status = row?.status || (summary.connected ? (def.inboundOnly ? 'history_only' : 'limited') : 'disconnected');
  if (activationPreflight && !activationPreflight.ready) status = 'disconnected';

  if (status === 'connected' && def.inboundOnly) status = 'history_only';
  const connected = status !== 'disconnected'
    && status !== 'token_expired'
    && status !== 'misconfigured'
    && status !== 'needs_rebind'
    && Boolean(summary.connected)
    && (!activationPreflight || activationPreflight.ready);
  const configured = activationPreflight ? activationPreflight.ready : Boolean(summary.connected);
  let sendCapable = Boolean(connected && def.sendSupported && status !== 'history_only' && status !== 'provider_unreachable');
  let receiveCapable = Boolean(connected && def.receiveSupported && !['webhook_missing', 'limited', 'provider_unreachable'].includes(status));
  if (def.channel === 'binotel' && !(runtime.apiKey && runtime.apiSecret)) receiveCapable = false;
  if (def.channel === 'viber_personal' && connected) {
    status = status === 'connected' ? 'limited' : status;
    sendCapable = false;
    receiveCapable = false;
  }
  const limited = status === 'limited' || status === 'webhook_missing' || status === 'history_only' || status === 'provider_unreachable';

  const warning = row?.warning
    || warningForStatus(def, status, connected, sendCapable, receiveCapable);
  const nextActionHint = nextActionForStatus(def, status, connected, sendCapable, receiveCapable);

  return {
    channel: def.channel,
    key: def.channel,
    label: def.label,
    providerKind: def.providerKind,
    provider: row?.provider || def.provider || def.channel,
    providerLabel: def.providerLabel || def.label,
    purpose: row?.purpose || def.purpose || 'primary',
    purposeLabel: def.purposeLabel || row?.purpose || 'Primary',
    businessContext,
    status,
    statusLabel: STATUS_COPY[status] || status,
    connected,
    configured,
    requiredDirections: { send: Boolean(def.sendSupported), receive: Boolean(def.receiveSupported && def.channel !== 'sms') },
    sendCapable,
    receiveCapable,
    limited,
    accountName: summary.accountName,
    maskedIdentifier: summary.maskedIdentifier,
    warning,
    nextActionHint,
    businessImpact: def.businessImpact,
    webhookNote: def.webhookNote || null,
    lastCheckedAt: row?.last_checked_at ? new Date(row.last_checked_at).toISOString() : null,
    lastChangedAt: row?.last_changed_at ? new Date(row.last_changed_at).toISOString() : null,
    changedBy: row?.changed_by || null,
    lastTestAt: row?.last_test_at ? new Date(row.last_test_at).toISOString() : null,
    lastTestStatus: row?.last_test_status || null,
    lastTestMessage: row?.last_test_message || null,
    supportedActions: supportedActionsForStatus(status, def, scopedOptions),
    setupFields: setupFieldsForClient(def, row, scopedOptions),
    providerOptions: providerOptionsForClient(def, row, scopedOptions),
    setupSteps: setupSteps(def, scopedOptions),
    webhookUrl: publicWebhookUrl(def, scopedOptions),
    connectAvailable: true,
    activationPreflight,
    disabledByUser: row?.status === 'disconnected',
    missingFields: missingFieldsForClient(def, runtime),
    source: row ? 'database' : (summary.connected ? 'environment' : 'none'),
  };
}

function applyVerifiedDirections(account, check) {
  const details = check?.details || {};
  const sendCapable = typeof details.sendCapable === 'boolean'
    ? details.sendCapable
    : (typeof details.sendCapability === 'boolean' ? details.sendCapability : null);
  const receiveCapable = typeof details.receiveCapable === 'boolean'
    ? details.receiveCapable
    : (typeof details.receiveCapability === 'boolean'
      ? details.receiveCapability
      : (typeof details.receiveHealth === 'boolean' ? details.receiveHealth : null));
  if (typeof sendCapable !== 'boolean' && typeof receiveCapable !== 'boolean') return account;
  return {
    ...account,
    sendCapable: typeof sendCapable === 'boolean' ? sendCapable : account.sendCapable,
    receiveCapable: typeof receiveCapable === 'boolean' ? receiveCapable : account.receiveCapable,
  };
}

function warningForStatus(def, status, connected, sendCapable, receiveCapable) {
  if (status === 'needs_rebind') return `${def.label}: збережена привʼязка застаріла або помилкова. Підключіть канал заново.`;
  if (!connected) return def.envWarning || `${def.label} не налаштований`;
  if (status === 'token_expired') return `${def.label}: токен не приймається провайдером. Оновіть токен і перевірте знову.`;
  if (status === 'misconfigured') return `${def.label}: бракує обовʼязкових полів або налаштування неповне.`;
  if (status === 'webhook_missing') return `${def.label}: відправляти можна, але повідомлення від клієнтів не приходять: webhook не налаштовано.`;
  if (status === 'provider_unreachable') return `${def.label}: налаштування збережено, але провайдер не відповів під час перевірки.`;
  if (def.channel === 'binotel' && !receiveCapable) return `${def.label}: журнал дзвінків не працює. Потрібні ключ і секрет API, які приймає Binotel.`;
  if (def.channel === 'viber_personal' && (!sendCapable || !receiveCapable)) return `${def.label}: канал запрацює після перевірки моста, Viber Desktop, привʼязаного чату, приймання і відправлення.`;
  if (!sendCapable && def.inboundOnly) return def.limitedWarning || `${def.label} працює тільки на прийом/історію.`;
  if (!sendCapable && def.sendSupported) return `${def.label}: відправка з CRM зараз недоступна.`;
  if (!receiveCapable && def.receiveSupported) return `${def.label}: прийом повідомлень ще не підтверджено.`;
  return null;
}

function nextActionForStatus(def, status, connected, sendCapable, receiveCapable) {
  if (status === 'needs_rebind') return `Натисніть «Підключити» і введіть дані ${def.label} ще раз.`;
  if (!connected || status === 'misconfigured') return `Натисніть «Підключити» і заповніть обовʼязкові поля для ${def.label}.`;
  if (status === 'token_expired') return 'Відкрийте налаштування, вставте новий токен і запустіть перевірку.';
  if (status === 'webhook_missing' && def.channel === 'viber') return 'Натисніть «Увімкнути прийом»: CRM сама передасть Viber свою адресу.';
  if (status === 'webhook_missing') return 'Вкажіть адресу webhook у кабінеті провайдера і натисніть «Перевірити».';
  if (status === 'provider_unreachable') return 'Зачекайте кілька хвилин і натисніть «Перевірити» ще раз.';
  if (def.channel === 'binotel' && !receiveCapable) return 'Відкрийте налаштування Binotel, вставте ключ і секрет API та натисніть «Перевірити».';
  if (def.channel === 'viber_personal' && (!sendCapable || !receiveCapable)) return 'Відкрийте «Налаштувати міст» і пройдіть перевірки по черзі.';
  if (!sendCapable && def.inboundOnly) return 'Дзвінки видно на вкладці «Телефонія».';
  if (!receiveCapable && def.receiveSupported) return 'Напишіть у цей канал тестове повідомлення і перевірте, чи зʼявилося воно в CRM.';
  return 'Можна працювати. Для контролю натисніть «Перевірити».';
}

function supportedActionsForStatus(status, def, options = {}) {
  const actions = ['connect', 'recheck', 'test'];
  if (status !== 'disconnected' || hasEnv(def.envKeys, options, def)) actions.push('disconnect');
  return actions;
}

function publicWebhookUrl(def, options = {}) {
  if (!def.webhookPath) return null;
  const explicit = process.env.PUBLIC_APP_URL || process.env.APP_URL || null;
  const railway = process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : null;
  const base = explicit || railway || '';
  const path = def.webhookPath;
  const businessContext = omniBusinessContext(options);
  const scopedPath = businessContext === DEFAULT_BUSINESS_CONTEXT
    ? path
    : `${path}${path.includes('?') ? '&' : '?'}business_context=${encodeURIComponent(businessContext)}`;
  return base ? `${base.replace(/\/$/, '')}${scopedPath}` : scopedPath;
}

function whatsappActivationPreflight(def, runtime = {}, options = {}) {
  if (!def || def.channel !== 'whatsapp') return null;
  const callbackUrl = publicWebhookUrl(def, options);
  const checks = WHATSAPP_ACTIVATION_PREFLIGHT.map(item => ({
    key: item.key,
    label: item.label,
    source: item.source,
    required: true,
    secret: item.secret === true,
    status: String(runtime[item.key] || '').trim() ? 'present' : 'missing',
  }));
  checks.push({
    key: 'callbackUrl',
    label: 'Callback URL',
    source: 'CRM public HTTPS URL for Meta Webhooks',
    required: true,
    secret: false,
    status: /^https:\/\//i.test(String(callbackUrl || '').trim()) ? 'present' : 'missing',
  });
  const missing = checks.filter(check => check.status !== 'present').map(check => check.key);
  return {
    provider: 'whatsapp_cloud_api',
    readOnly: true,
    redacted: true,
    ready: missing.length === 0,
    missing,
    checks,
    note: missing.length
      ? 'WhatsApp activation is pending. CRM shows only present/missing categories and does not expose secret values.'
      : 'WhatsApp activation prerequisites are present. Meta subscription and controlled live test are still operator actions.',
  };
}

function setupSteps(def, options = {}) {
  if (def.channel === 'viber_personal') {
    return [
      'Запустіть встановлений Viber Personal Bridge на Windows-машині з авторизованим Viber Desktop.',
      'Натисніть «Перевірити Viber Desktop», щоб CRM побачила міст на звʼязку і версію Viber.',
      'Привʼяжіть один тестовий чат контрольними повідомленнями з телефона і з компʼютера у програмі моста.',
      'Натисніть «Перевірити приймання» після тестового повідомлення з привʼязаного чату.',
      'Відправлення з CRM вмикається тільки після окремої перевірки відправлення. Webhook Viber-бота тут не потрібен.',
    ];
  }
  const steps = [
    `Вставте обовʼязкові дані для ${def.label}.`,
    'Збережіть підключення. CRM не покаже секрети назад у браузері.',
    'Після збереження CRM сама перевірить дані. Повторити можна кнопкою «Перевірити».',
  ];
  if (def.webhookPath) {
    steps.push(`Адреса webhook для кабінету провайдера: ${publicWebhookUrl(def, options)}`);
  }
  if (def.webhookNote) {
    steps.push(def.webhookNote);
  }
  if (def.inboundOnly) {
    steps.push('Канал тільки показує дзвінки, писати через нього не можна.');
  }
  return steps;
}

function buildAccountStatus(def, now = new Date(), options = {}) {
  return statusFromRowOrEnv(def, null, now, options);
}

function getOmniAccountStatuses(options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  return CHANNELS.map(def => buildAccountStatus(def, now, options));
}

function getOmniAccountStatus(channel, options = {}) {
  const normalized = normalizeChannel(channel);
  return getOmniAccountStatuses(options).find(acc => acc.channel === normalized) || null;
}

function isOmniChannelSendCapable(channel, options = {}) {
  const account = getOmniAccountStatus(channel, options);
  return Boolean(account && account.connected && account.sendCapable);
}

function getOmniUnavailableMessage(channel, options = {}) {
  const account = getOmniAccountStatus(channel, options);
  return unavailableMessageFromAccount(account, channel);
}

function unavailableMessageFromAccount(account, channel) {
  const label = account?.label || channel || 'Канал';
  if (!account) return `${label} не підтримується Omni.`;
  if (!account.connected) {
    return `${label} не підключений. Відкрийте Omni → Підключення каналів і підключіть акаунт, щоб увімкнути відправку.`;
  }
  if (account.sendCapable === false) {
    return `${label} зараз не може відправляти з CRM. Перевірте стан у Omni → Підключення каналів.`;
  }
  return `${label} тимчасово недоступний для відправки з CRM.`;
}

function getOmniAccountAlerts(options = {}) {
  return getOmniAccountStatuses(options)
    .filter(acc => !acc.connected || acc.sendCapable === false || acc.status === 'webhook_missing' || acc.status === 'provider_unreachable')
    .map(accountToAlert);
}

function accountToAlert(acc) {
  const critical = !acc.connected || acc.status === 'token_expired' || acc.status === 'misconfigured';
  return {
    id: `omni_${acc.channel}_${acc.status}`,
    level: critical ? 'critical' : 'warning',
    icon: critical ? '🔌' : '⚠️',
    title: critical
      ? `Omni: ${acc.label} потребує підключення`
      : `Omni: ${acc.label} працює частково`,
    link: `/omni?panel=accounts&channel=${encodeURIComponent(acc.channel)}`,
    source: 'omni_accounts',
    action: {
      label: critical ? 'Підключити канал' : 'Перевірити канал',
      prompt: acc.warning || unavailableMessageFromAccount(acc, acc.channel),
    },
  };
}

function isReportBotShapedConnection(row) {
  if (!row || normalizeChannel(row.channel) !== 'telegram') return false;
  const config = normalizeCredentialsFromRow(row);
  const values = config.values || {};
  const secrets = config.secrets || {};
  const text = [
    row.account_display_name,
    row.masked_identifier,
    row.warning,
    values.botUsername,
  ].filter(Boolean).join(' ').toLowerCase();
  return Boolean(
    values.apiKey
    || secrets.apiKey
    || ((values.webhookSecret || secrets.webhookSecret) && !(values.botToken || secrets.botToken))
    || /report|звіт|zvit|alerts?/.test(text)
  );
}

async function repairTelegramLegacyBindings(rows, options = {}) {
  const businessContext = omniBusinessContext(options);
  const telegramRow = rows.get('telegram');
  if (!isReportBotShapedConnection(telegramRow)) return false;
  try {
    await pool.query(
      `INSERT INTO ${CONNECTION_TABLE}
         (business_context, channel, provider, purpose, provider_kind, status, credentials, account_display_name, masked_identifier,
          send_enabled, receive_enabled, warning, last_checked_at, last_changed_at, changed_by_user_id,
          changed_by, last_test_at, last_test_status, last_test_message, disconnected_at, created_at, updated_at)
       SELECT
          $1,
          'report_bot',
          'telegram',
          'reports',
          provider_kind,
          status,
          credentials,
          COALESCE(account_display_name, 'Бот звітів'),
          masked_identifier,
          send_enabled,
          receive_enabled,
          COALESCE(warning, 'Legacy Telegram binding reclassified as report bot.'),
          last_checked_at,
          NOW(),
          changed_by_user_id,
          COALESCE(changed_by, 'legacy repair'),
          last_test_at,
          last_test_status,
          last_test_message,
          disconnected_at,
          NOW(),
          NOW()
         FROM ${CONNECTION_TABLE}
        WHERE channel = 'telegram'
          AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
          AND NOT EXISTS (
              SELECT 1 FROM ${CONNECTION_TABLE}
               WHERE channel = 'report_bot'
                 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
          )
       ON CONFLICT (business_context, channel) DO NOTHING`,
      [businessContext]
    );
    await pool.query(
      `UPDATE ${CONNECTION_TABLE}
          SET provider = 'telegram',
              purpose = 'inbox',
              status = 'needs_rebind',
              credentials = '{}'::jsonb,
              account_display_name = NULL,
              masked_identifier = NULL,
              send_enabled = false,
              receive_enabled = false,
              warning = 'У старому записі був бот звітів, а не бот для клієнтів. Запис відокремлено: підключіть бота, якому пишуть клієнти.',
              last_changed_at = NOW(),
              disconnected_at = NOW(),
              updated_at = NOW()
        WHERE channel = 'telegram'
          AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1`,
      [businessContext]
    );
    log.warn('Reclassified legacy Telegram report-bot binding away from inbox');
    return true;
  } catch (err) {
    log.warn('Unable to repair legacy Telegram binding', { error: err.message });
    return false;
  }
}

async function loadConnectionRows(options = {}) {
  const businessContext = omniBusinessContext(options);
  try {
    const result = await pool.query(
      `SELECT * FROM ${CONNECTION_TABLE} WHERE COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1`,
      [businessContext]
    );
    const rows = new Map();
    result.rows.forEach(row => rows.set(normalizeChannel(row.channel), row));
    if (await repairTelegramLegacyBindings(rows, { businessContext })) {
      const refreshed = await pool.query(
        `SELECT * FROM ${CONNECTION_TABLE} WHERE COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1`,
        [businessContext]
      );
      const refreshedRows = new Map();
      refreshed.rows.forEach(row => refreshedRows.set(normalizeChannel(row.channel), row));
      return refreshedRows;
    }
    return rows;
  } catch (err) {
    if (!/omni_provider_connections|does not exist|relation/i.test(err.message || '')) {
      log.warn('Unable to load Omni provider connections', { error: err.message });
    }
    return new Map();
  }
}

async function loadConnectionRow(channel, options = {}) {
  const businessContext = omniBusinessContext(options);
  try {
    const result = await (options.ownershipClient || pool).query(
      `SELECT * FROM ${CONNECTION_TABLE}
        WHERE channel = $1
          AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
        LIMIT 1`,
      [normalizeChannel(channel), businessContext]
    );
    return result.rows[0] || null;
  } catch (err) {
    if (options.strict === true) throw err;
    if (!/omni_provider_connections|does not exist|relation/i.test(err.message || '')) {
      log.warn('Unable to load Omni provider connection', { channel, error: err.message });
    }
    return null;
  }
}

async function getOmniAccountStatusesAsync(options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const rows = await loadConnectionRows(options);
  const accounts = CHANNELS.map(def => ({ ...statusFromRowOrEnv(def, rows.get(def.channel), now, options),
    attachmentTypes: require('./omni-attachments').capabilities(def.channel) }));
  return require('./omni-health').attachHealth(accounts, omniBusinessContext(options), now);
}

async function getOmniAccountStatusAsync(channel, options = {}) {
  const def = providerDefinition(channel);
  if (!def) return null;
  const row = await loadConnectionRow(def.channel, options);
  const now = options.now instanceof Date ? options.now : new Date();
  const account = statusFromRowOrEnv(def, row, now, options);
  const [withHealth] = await require('./omni-health')
    .attachHealth([account], omniBusinessContext(options), now);
  return withHealth;
}

async function getOmniAccountAlertsAsync(options = {}) {
  const accounts = await getOmniAccountStatusesAsync(options);
  return accounts
    .filter(acc => !acc.connected || acc.sendCapable === false || acc.status === 'webhook_missing' || acc.status === 'provider_unreachable')
    .map(accountToAlert);
}

async function isOmniChannelSendCapableAsync(channel, options = {}) {
  const account = await getOmniAccountStatusAsync(channel, options);
  return Boolean(account && account.connected && account.sendCapable);
}

async function getOmniUnavailableMessageAsync(channel, options = {}) {
  const account = await getOmniAccountStatusAsync(channel, options);
  return unavailableMessageFromAccount(account, channel);
}

async function resolveOmniRuntimeConfig(channel, options = {}) {
  const def = providerDefinition(channel);
  if (!def) return {};
  const row = await loadConnectionRow(def.channel, options);
  return mergeRuntimeConfig(activeDefinitionForRow(def, row), row, options);
}


function tokenFromAuthorizationHeader(header) {
  const match = String(header || '').match(/^Bearer ([A-Za-z0-9_-]{24,256})$/);
  return match ? match[1] : '';
}

function safeSecretEqual(left, right) {
  const a = Buffer.from(String(left || ''), 'utf8');
  const b = Buffer.from(String(right || ''), 'utf8');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

async function resolveOmniRuntimeConfigByBearer(channel, authorization, options = {}) {
  const def = providerDefinition(channel);
  const token = tokenFromAuthorizationHeader(authorization);
  if (!def || !token) return {};
  try {
    const result = await (options.ownershipClient || pool).query(
      `SELECT * FROM ${CONNECTION_TABLE}
        WHERE channel = $1
          AND status NOT IN ('disconnected', 'needs_rebind')`,
      [normalizeChannel(def.channel)]
    );
    for (const row of result.rows || []) {
      const scopedOptions = { ...options, businessContext: row.business_context || DEFAULT_BUSINESS_CONTEXT };
      const active = activeDefinitionForRow(def, row);
      const runtime = mergeRuntimeConfig(active, row, scopedOptions);
      if (safeSecretEqual(runtime.bridgeToken, token)) {
        return { ...runtime, businessContext: row.business_context || DEFAULT_BUSINESS_CONTEXT };
      }
    }
  } catch (err) {
    if (options.strict === true) throw err;
    if (!/omni_provider_connections|does not exist|relation/i.test(err.message || '')) {
      log.warn('Unable to resolve Omni runtime by Bearer token', { channel, error: err.message });
    }
  }
  const fallback = mergeRuntimeConfig(def, null, options);
  return safeSecretEqual(fallback.bridgeToken, token)
    ? { ...fallback, businessContext: omniBusinessContext(options) }
    : {};
}


async function isTelegramInboxConnectionUsingToken(botToken, options = {}) {
  const owners = await getTelegramTokenOwners(botToken, options.client || pool);
  return owners.some(owner => owner.channel === 'telegram');
}

function telegramBotIdentity(token) {
  const value = String(token || '').trim();
  return /^\d{6,}:/.test(value) ? value.split(':')[0] : value;
}

async function getTelegramTokenOwners(token, client = pool) {
  const identity = telegramBotIdentity(token);
  if (!identity) return [];
  const result = await client.query(
    `SELECT * FROM ${CONNECTION_TABLE} WHERE channel IN ('telegram', 'report_bot')
       AND status NOT IN ('disconnected', 'needs_rebind')`
  );
  return result.rows.filter(row => {
    const def = providerDefinition(row.channel);
    return telegramBotIdentity(runtimeValuesFromConnection(activeDefinitionForRow(def, row), row).botToken) === identity;
  }).map(row => ({ channel: row.channel, businessContext: row.business_context || DEFAULT_BUSINESS_CONTEXT }));
}

async function withTelegramOwnership(token, owner, action) {
  if (!token) return action(null);
  const client = await pool.connect();
  let locked = false;
  try {
    // One lock also serializes token rotation and bindings across businesses.
    await client.query('SELECT pg_advisory_lock(187188, 1)');
    locked = true;
    const owners = await getTelegramTokenOwners(token, client);
    const identity = telegramBotIdentity(token);
    if (process.env.REPORT_BOT_TOKEN && telegramBotIdentity(process.env.REPORT_BOT_TOKEN) === identity) {
      owners.push({ channel: 'report_bot', businessContext: DEFAULT_BUSINESS_CONTEXT });
    }
    const conflict = owners.some(item => item.channel !== owner.channel || item.businessContext !== owner.businessContext);
    if (conflict) {
      throw Object.assign(new Error('Цей Telegram-бот уже має іншого власника webhook. Використайте окремого бота.'), {
        statusCode: 409, code: 'TELEGRAM_OWNER_CONFLICT',
      });
    }
    return await action(client);
  } finally {
    let releaseError;
    try { if (locked) await client.query('SELECT pg_advisory_unlock(187188, 1)'); }
    catch (error) { releaseError = error; throw error; }
    finally { client.release(releaseError); }
  }
}

async function hasActiveTelegramInboxConnection() {
  const row = await loadConnectionRow('telegram');
  if (!row || row.status === 'disconnected' || row.status === 'needs_rebind') return false;
  if (isReportBotShapedConnection(row)) return false;
  return true;
}

function userLabel(user = {}) {
  return user.name || user.username || user.role || 'system';
}

function normalizePayloadFields(def, payload = {}, existingRow = null, options = {}) {
  const incoming = payload.fields && typeof payload.fields === 'object' ? payload.fields : payload;
  const current = normalizeCredentialsFromRow(existingRow);
  const previousProvider = isSmsDefinition(def) ? smsProviderFromRow(existingRow) : null;
  const providerChanged = isSmsDefinition(def) && previousProvider !== def.provider;
  const values = providerChanged ? {} : { ...current.values };
  const secrets = providerChanged ? {} : { ...current.secrets };
  const masks = providerChanged ? {} : { ...current.masks };
  const runtime = mergeRuntimeConfig(def, existingRow, options);
  const errors = [];
  if (isSmsDefinition(def)) values.provider = def.provider;

  for (const field of def.fields || []) {
    const raw = incoming[field.name];
    const provided = raw !== undefined && raw !== null && String(raw).trim() !== '';
    const hasExisting = Boolean(runtime[field.name] || current.secrets[field.name] || current.values[field.name]);

    if (field.required && !provided && !hasExisting) {
      errors.push(`${field.label}: обовʼязкове поле`);
      continue;
    }

    if (!provided) continue;
    const value = normalizeFieldValue(field, raw);
    const validationError = validateField(field, value);
    if (validationError) {
      errors.push(`${field.label}: ${validationError}`);
      continue;
    }

    if (isSecretField(def, field.name)) {
      secrets[field.name] = encryptSecret(value);
      masks[field.name] = maskSecret(value);
      delete values[field.name];
    } else {
      values[field.name] = value;
    }
  }

  return {
    credentials: { values, secrets, masks },
    runtime: mergePlainRuntime(def, values, secrets, options),
    errors,
  };
}

function mergePlainRuntime(def, values, secrets, options = {}) {
  const runtime = { ...envConfig(def, options), ...values };
  Object.entries(secrets || {}).forEach(([field, encrypted]) => {
    const value = decryptSecret(encrypted);
    if (value) runtime[field] = value;
  });
  return runtime;
}

function normalizeFieldValue(field, raw) {
  let value = String(raw || '').trim();
  if (field.name.toLowerCase().includes('username') && value && !value.startsWith('@')) value = `@${value}`;
  return value;
}

function validateField(field, value) {
  if (!value && field.required) return 'заповніть значення';
  if (!value) return null;
  if (field.type === 'url' && !/^https:\/\//i.test(value)) return 'має бути HTTPS URL';
  if (field.name.toLowerCase().includes('token') && value.length < 12) return 'схоже на занадто короткий токен';
  if (field.name.toLowerCase().includes('secret') && value.length < 8) return 'секрет має бути довшим';
  return null;
}

async function upsertOmniConnection(channel, payload = {}, user = {}, options = {}) {
  const businessContext = omniBusinessContext(options);
  const scopedOptions = { ...options, businessContext };
  const baseDef = providerDefinition(channel);
  if (!baseDef) {
    const err = new Error('Канал Omni не знайдено');
    err.statusCode = 404;
    throw err;
  }

  const existingRow = await loadConnectionRow(baseDef.channel, scopedOptions);
  const def = activeDefinitionForPayload(baseDef, payload, existingRow);
  const normalized = normalizePayloadFields(def, payload, existingRow, scopedOptions);
  if (['telegram', 'report_bot'].includes(def.channel) && normalized.runtime.botToken && !options.ownershipClient) {
    return withTelegramOwnership(normalized.runtime.botToken, { channel: def.channel, businessContext },
      client => upsertOmniConnection(channel, payload, user, { ...options, ownershipClient: client }));
  }
  const providerErrors = [
    ...normalized.errors,
    ...(def.localValidation ? def.localValidation(normalized.runtime) : []),
  ];
  if (providerErrors.length) {
    const err = new Error(providerErrors.join('; '));
    err.statusCode = 400;
    err.details = providerErrors;
    throw err;
  }

  const check = await verifyProvider(def, normalized.runtime, { mode: 'connect', businessContext, expectedWebhookUrl: publicWebhookUrl(def, scopedOptions), ...providerTransports(options) });
  const status = statusFromVerification(def, check);
  const display = displayNameFromRuntime(def, normalized.runtime, check);
  const masked = maskedIdentifierFromRuntime(def, normalized.runtime);
  const changedBy = userLabel(user);

  const result = await (options.ownershipClient || pool).query(
    `INSERT INTO ${CONNECTION_TABLE}
       (business_context, channel, provider, purpose, provider_kind, status, credentials, account_display_name, masked_identifier,
        send_enabled, receive_enabled, warning, last_checked_at, last_changed_at, changed_by_user_id,
        changed_by, last_test_at, last_test_status, last_test_message, disconnected_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,NOW(),NOW(),$13,$14,NOW(),$15,$16,NULL,NOW())
     ON CONFLICT (business_context, channel) DO UPDATE SET
        provider = EXCLUDED.provider,
        purpose = EXCLUDED.purpose,
        provider_kind = EXCLUDED.provider_kind,
        status = EXCLUDED.status,
        credentials = EXCLUDED.credentials,
        account_display_name = EXCLUDED.account_display_name,
        masked_identifier = EXCLUDED.masked_identifier,
        send_enabled = EXCLUDED.send_enabled,
        receive_enabled = EXCLUDED.receive_enabled,
        warning = EXCLUDED.warning,
        last_checked_at = NOW(),
        last_changed_at = NOW(),
        changed_by_user_id = EXCLUDED.changed_by_user_id,
        changed_by = EXCLUDED.changed_by,
        last_test_at = NOW(),
        last_test_status = EXCLUDED.last_test_status,
        last_test_message = EXCLUDED.last_test_message,
        disconnected_at = NULL,
        updated_at = NOW()
     RETURNING *`,
    [
      businessContext,
      def.channel,
      def.provider || def.channel,
      def.purpose || 'primary',
      def.providerKind,
      status,
      JSON.stringify(normalized.credentials),
      display,
      masked,
      sendEnabledForStatus(def, status),
      receiveEnabledForStatus(def, status),
      check.warning || null,
      user.id || null,
      changedBy,
      check.status,
      check.message,
    ]
  );

  const account = applyVerifiedDirections(
    statusFromRowOrEnv(def, result.rows[0], new Date(), scopedOptions),
    check
  );
  await require('./omni-health').saveCheck(def.channel, businessContext, check, options.ownershipClient || pool);
  return {
    account,
    result: safeVerificationResult(check),
    message: messageForVerification(def, check, 'Підключення збережено.'),
  };
}

async function recheckOmniConnection(channel, user = {}, options = {}) {
  const businessContext = omniBusinessContext(options);
  const scopedOptions = { ...options, businessContext };
  const baseDef = providerDefinition(channel);
  if (!baseDef) {
    const err = new Error('Канал Omni не знайдено');
    err.statusCode = 404;
    throw err;
  }
  const row = await loadConnectionRow(baseDef.channel, scopedOptions);
  const def = activeDefinitionForRow(baseDef, row);
  const runtime = mergeRuntimeConfig(def, row, scopedOptions);
  const check = await verifyProvider(def, runtime, { mode: options.mode || 'recheck', businessContext, expectedWebhookUrl: publicWebhookUrl(def, scopedOptions), ...providerTransports(options) });
  const status = statusFromVerification(def, check);
  const display = displayNameFromRuntime(def, runtime, check);
  const masked = maskedIdentifierFromRuntime(def, runtime);

  let updatedRow = row;
  if (row) {
    const result = await pool.query(
      `UPDATE ${CONNECTION_TABLE}
          SET status = $2,
              account_display_name = COALESCE($3, account_display_name),
              masked_identifier = COALESCE($4, masked_identifier),
              send_enabled = $5,
              receive_enabled = $6,
              warning = $7,
              last_checked_at = NOW(),
              last_test_at = CASE WHEN $8 = 'test' THEN NOW() ELSE last_test_at END,
              last_test_status = CASE WHEN $8 = 'test' THEN $9 ELSE last_test_status END,
              last_test_message = CASE WHEN $8 = 'test' THEN $10 ELSE last_test_message END,
              updated_at = NOW()
        WHERE channel = $1
          AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $11
        RETURNING *`,
      [
        def.channel,
        status,
        display,
        masked,
        sendEnabledForStatus(def, status),
        receiveEnabledForStatus(def, status),
        check.warning || null,
        options.mode || 'recheck',
        check.status,
        check.message,
        businessContext,
      ]
    );
    updatedRow = result.rows[0] || row;
  }

  let account = applyVerifiedDirections(
    statusFromRowOrEnv(def, updatedRow, new Date(), scopedOptions),
    check
  );
  await require('./omni-health').saveCheck(def.channel, businessContext, check);
  if (def.channel === 'whatsapp') {
    [account] = await require('./omni-health').attachHealth([account], businessContext);
  }
  return {
    account,
    result: safeVerificationResult(def.channel === 'whatsapp' && account.receiveCapable
      ? { ...check, status: 'success', warning: null, message: account.nextActionHint } : check),
    message: def.channel === 'whatsapp' ? account.warning || account.nextActionHint
      : messageForVerification(def, check, options.mode === 'test' ? 'Тест виконано.' : 'Статус перевірено.'),
  };
}

async function testOmniConnection(channel, user = {}, options = {}) {
  return recheckOmniConnection(channel, user, { ...options, mode: 'test' });
}

async function disconnectOmniConnection(channel, user = {}, options = {}) {
  const businessContext = omniBusinessContext(options);
  const scopedOptions = { ...options, businessContext };
  const def = providerDefinition(channel);
  if (!def) {
    const err = new Error('Канал Omni не знайдено');
    err.statusCode = 404;
    throw err;
  }
  const changedBy = userLabel(user);
  const result = await pool.query(
    `INSERT INTO ${CONNECTION_TABLE}
       (business_context, channel, provider, purpose, provider_kind, status, credentials, account_display_name, masked_identifier,
        send_enabled, receive_enabled, warning, last_checked_at, last_changed_at, changed_by_user_id,
        changed_by, disconnected_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,'disconnected','{}'::jsonb,NULL,NULL,false,false,$6,NOW(),NOW(),$7,$8,NOW(),NOW())
     ON CONFLICT (business_context, channel) DO UPDATE SET
        provider = EXCLUDED.provider,
        purpose = EXCLUDED.purpose,
        provider_kind = EXCLUDED.provider_kind,
        status = 'disconnected',
        credentials = '{}'::jsonb,
        account_display_name = NULL,
        masked_identifier = NULL,
        send_enabled = false,
        receive_enabled = false,
        warning = EXCLUDED.warning,
        last_checked_at = NOW(),
        last_changed_at = NOW(),
        changed_by_user_id = EXCLUDED.changed_by_user_id,
        changed_by = EXCLUDED.changed_by,
        disconnected_at = NOW(),
        updated_at = NOW()
     RETURNING *`,
    [
      businessContext,
      def.channel,
      def.provider || def.channel,
      def.purpose || 'primary',
      def.providerKind,
      def.envWarning || `${def.label} відключено`,
      user.id || null,
      changedBy,
    ]
  );
  return {
    account: statusFromRowOrEnv(def, result.rows[0], new Date(), scopedOptions),
    message: `${def.label} відключено. Відправка з цього каналу зупинена, доки його не підключать знову.`,
  };
}

function sendEnabledForStatus(def, status) {
  return Boolean(def.sendSupported && status === 'connected');
}

function receiveEnabledForStatus(def, status) {
  if (!def.receiveSupported) return false;
  return ['connected', 'limited', 'history_only', 'webhook_missing', 'provider_unreachable'].includes(status);
}

function statusFromVerification(def, check) {
  if (!check || check.status === 'failed_auth') return 'token_expired';
  if (check.status === 'missing_config') return 'misconfigured';
  if (def.inboundOnly && (check.status === 'success' || check.status === 'partial')) return 'history_only';
  if (check.status === 'webhook_missing') return 'webhook_missing';
  if (check.status === 'provider_unreachable') return 'provider_unreachable';
  if (check.status === 'partial') return 'limited';
  if (check.status === 'success') return 'connected';
  return 'misconfigured';
}

function safeVerificationResult(check) {
  return {
    status: check.status,
    message: check.message,
    checkedAt: new Date().toISOString(),
    details: check.details || null,
  };
}

function messageForVerification(def, check, prefix) {
  const label = def.providerLabel ? `${def.label} / ${def.providerLabel}` : def.label;
  return `${prefix} ${label}: ${check.message}`;
}

// Tests substitute the provider here; production always uses the default transports.
function providerTransports({ binotelTransport, smsTransport } = {}) {
  return { binotelTransport, smsTransport };
}

async function verifyProvider(def, runtime, context = {}) {
  const missing = [];
  for (const field of def.fields || []) {
    if (field.required && !runtime[field.name]) missing.push(field.label);
  }
  if (missing.length) {
    return {
      status: 'missing_config',
      message: `Бракує обовʼязкових полів: ${missing.join(', ')}.`,
      warning: `Бракує обовʼязкових полів: ${missing.join(', ')}.`,
    };
  }
  if (def.verifier) return def.verifier(runtime, context);
  return { status: 'partial', message: 'CRM перевірила локальну конфігурацію. Автоматична зовнішня перевірка для цього провайдера не підтримується.' };
}

function displayNameFromRuntime(def, runtime, check) {
  return check?.displayName
    || runtime.botUsername
    || (telegramBridgeRuntimeConfigured(runtime) ? 'Telegram bot bridge' : null)
    || runtime.accountName
    || runtime.displayPhoneNumber
    || runtime.pageName
    || runtime.senderName
    || runtime.sender
    || runtime.accountLabel
    || def.label;
}

function maskedIdentifierFromRuntime(def, runtime) {
  return maskIdentifier(
    runtime.defaultChatId
    || runtime.pageId
    || runtime.phoneNumberId
    || runtime.displayPhoneNumber
    || runtime.sender
    || runtime.apiKey
    || runtime.botUsername
    || runtime.bridgeSendUrl
    || runtime.accountName
    || runtime.displayPhoneNumber
    || runtime.pageName
    || def.channel
  );
}

function validateTelegram(runtime) {
  const errors = [];
  const hasBridgeConfig = telegramBridgeRuntimeConfigured(runtime);
  if (!runtime.botToken && !hasBridgeConfig) {
    errors.push('Вкажіть токен бота або повні дані моста: адресу відправки, токен відправки і секрет webhook.');
  }
  if (runtime.botToken && !/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(runtime.botToken)) {
    errors.push('Токен Telegram не схожий на токен з @BotFather.');
  }
  if (runtime.bridgeSendUrl && !/^https:\/\//i.test(String(runtime.bridgeSendUrl))) {
    errors.push('Адреса відправки моста має починатися з https://.');
  }
  return errors;
}

function validateReportBot(runtime) {
  const errors = validateTelegram(runtime);
  if (!runtime.webhookSecret || String(runtime.webhookSecret).length < 8) errors.push('Webhook secret обовʼязковий для Report Bot.');
  if (!runtime.apiKey || String(runtime.apiKey).length < 12) errors.push('Bot API key обовʼязковий і має бути довгим.');
  return errors;
}

function validateViber(runtime) {
  return runtime.token && String(runtime.token).length >= 20 ? [] : ['Viber token має бути довшим і схожим на auth token.'];
}

function validateViberPersonal(runtime) {
  const errors = [];
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuid.test(String(runtime.bridgeId || ''))) errors.push('Bridge ID має бути UUID.');
  if (!uuid.test(String(runtime.accountId || ''))) errors.push('Account ID має бути UUID.');
  if (!/^\d+$/.test(String(runtime.accountEpoch || '')) || Number(runtime.accountEpoch) < 1) errors.push('Account epoch має бути додатним цілим числом.');
  if (String(runtime.bridgeToken || '').length < 24) errors.push('Bridge token має містити щонайменше 24 символи.');
  return errors;
}

function validateSms(runtime) {
  return validateSmsRuntime(runtime);
}

function validateMeta(runtime) {
  const token = runtime.pageToken || runtime.token;
  return token && String(token).length >= 20 ? [] : ['Meta page token має бути довшим і схожим на access token.'];
}

function validateWhatsApp(runtime) {
  const errors = [];
  if (!runtime.accessToken || String(runtime.accessToken).length < 20) errors.push('WhatsApp access token має бути довшим і схожим на Meta token.');
  if (!/^\d{6,}$/.test(String(runtime.phoneNumberId || ''))) errors.push('WhatsApp Phone Number ID має бути числовим ID з Meta.');
  if (!/^\d{6,}$/.test(String(runtime.wabaId || ''))) errors.push('WhatsApp Business Account ID має бути числовим ID з Meta.');
  if (!runtime.appSecret || String(runtime.appSecret).length < 8) errors.push('Вкажіть App Secret застосунку Meta.');
  if (!runtime.verifyToken || String(runtime.verifyToken).length < 8) errors.push('Вкажіть Verify Token для webhook.');
  if (runtime.apiVersion && !/^v\d+\.\d+$/.test(String(runtime.apiVersion))) errors.push('Graph API version має формат v21.0.');
  return errors;
}

function validateBinotel(runtime) {
  const errors = [];
  if (!runtime.apiKey) errors.push('Вкажіть ключ API Binotel.');
  if (!runtime.apiSecret) errors.push('Вкажіть секрет API Binotel.');
  if (runtime.webhookSecret && String(runtime.webhookSecret).length < 8) errors.push('Секрет webhook Binotel має бути не коротшим за 8 символів.');
  return errors;
}

async function httpsJson(options, body = null) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = https.request({
      ...options,
      timeout: SAFE_HTTP_TIMEOUT_MS,
      headers: {
        ...(options.headers || {}),
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
      },
    }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let parsed = {};
        try { parsed = data ? JSON.parse(data) : {}; } catch { parsed = { raw: data }; }
        if (res.statusCode >= 400) {
          const err = new Error(parsed.description || parsed.error?.message || parsed.response_status || `HTTP ${res.statusCode}`);
          err.statusCode = res.statusCode;
          err.payload = parsed;
          reject(err);
          return;
        }
        resolve(parsed);
      });
    });
    req.on('timeout', () => req.destroy(new Error('provider verification timeout')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function matchesInboxWebhook(actual, expected, businessContext) {
  try {
    if (!actual || !expected) return false;
    const target = new URL(actual);
    const wanted = new URL(expected, target.origin);
    return target.protocol === 'https:' && !target.username && !target.password
      && target.origin === wanted.origin && target.pathname === wanted.pathname
      && omniBusinessContext({ businessContext: target.searchParams.get('businessContext') || target.searchParams.get('business_context') }) === omniBusinessContext({ businessContext });
  } catch { return false; }
}

async function verifyTelegram(runtime, context = {}) {
  if (!runtime.botToken && telegramBridgeRuntimeConfigured(runtime)) {
    return {
      status: 'success',
      message: 'Telegram підключено через міст бота: CRM приймає його події й відповідає через той самий міст.',
      displayName: runtime.botUsername || 'Telegram bot bridge',
      details: { bridgeSendUrl: runtime.bridgeSendUrl },
    };
  }
  try {
    const result = await httpsJson({
      hostname: 'api.telegram.org',
      path: `/bot${runtime.botToken}/getMe`,
      method: 'GET',
    });
    if (result.ok && result.result) {
      const username = result.result.username ? `@${result.result.username}` : runtime.botUsername || 'Telegram bot';
      const needsReadinessCheck = !context.reportBot;
      if (!needsReadinessCheck) {
        return { status: 'success', message: `Токен дійсний. Бот: ${username}.`, displayName: username };
      }

      const webhook = await httpsJson({
        hostname: 'api.telegram.org',
        path: `/bot${runtime.botToken}/getWebhookInfo`,
        method: 'GET',
      });
      const webhookUrl = String(webhook?.result?.url || '').trim();
      const expectedPath = '/api/omni/webhook/telegram';
      if (!webhookUrl) {
        return {
          status: 'webhook_missing',
          message: `Токен дійсний. Бот: ${username}. Але Telegram webhook для inbox ще не встановлений.`,
          warning: 'Telegram: webhook не вказано, повідомлення від клієнтів не приходять.',
          displayName: username,
          details: { webhookUrl: null, expectedPath },
        };
      }
      if (!matchesInboxWebhook(webhookUrl, context.expectedWebhookUrl || expectedPath, context.businessContext)) {
        return {
          status: 'webhook_missing',
          message: `Токен дійсний. Бот: ${username}. Але webhook веде не в Omni inbox (${webhookUrl}). Report Bot webhook не замінює /api/omni/webhook/telegram.`,
          warning: 'Telegram передає повідомлення не в CRM',
          displayName: username,
          details: { webhookUrl, expectedPath },
        };
      }

      const pendingUpdates = Math.max(0, Number(webhook.result?.pending_update_count) || 0);
      const errorSeconds = Number(webhook.result?.last_error_date) || 0;
      const recentError = errorSeconds > 0 && Date.now() / 1000 - errorSeconds < 15 * 60;
      const diagnostics = {
        pendingUpdates,
        lastProviderErrorAt: errorSeconds ? new Date(errorSeconds * 1000).toISOString() : null,
        providerError: webhook.result?.last_error_message
          ? ('Telegram webhook' + (String(webhook.result.last_error_message).match(/\b[45]\d{2}\b/)?.[0] ? ' HTTP ' + String(webhook.result.last_error_message).match(/\b[45]\d{2}\b/)[0] : ' error'))
          : null,
      };
      if (pendingUpdates > 0 && recentError && diagnostics.providerError) {
        return { status: 'partial', displayName: username,
          message: 'Telegram не може передати вхідні події. Перевірте журнал webhook і повторіть перевірку.',
          warning: 'Помилка приймання Telegram; події очікують доставки.',
          details: { ...diagnostics, webhookUrl, expectedPath } };
      }
      let outboundNote = 'Тестову відправку пропущено: тестовий chat ID не вказаний.';
      let outboundOk = null;
      if (context.mode === 'test' && runtime.defaultChatId) {
        try {
          const company = context.businessContext || DEFAULT_BUSINESS_CONTEXT;
          const refused = await require('./outgoingCompany').refuseOtherCompany({ company, chatId: runtime.defaultChatId,
            botCompany: runtime.botToken === process.env.TELEGRAM_BOT_TOKEN ? null : company });
          const sendResult = refused || await httpsJson({
            hostname: 'api.telegram.org',
            path: `/bot${runtime.botToken}/sendMessage`,
            method: 'POST',
          }, {
            chat_id: runtime.defaultChatId,
            text: 'Event Genix: тестове повідомлення. Telegram підключено.',
            disable_notification: true,
          });
          outboundOk = sendResult?.ok === true;
          outboundNote = outboundOk
            ? `Тестове повідомлення надіслано в ${maskIdentifier(runtime.defaultChatId)}.`
            : `Telegram не підтвердив тестову відправку: ${sendResult?.description || 'unknown error'}.`;
        } catch (sendErr) {
          outboundOk = false;
          outboundNote = `Тестова відправка не пройшла: ${sendErr.message}.`;
        }
      }

      if (outboundOk === false) {
        return {
          status: 'partial',
          message: `Webhook inbox готовий. ${outboundNote}`,
          warning: 'Telegram: тестове повідомлення не відправилося.',
          displayName: username,
          details: { webhookUrl, expectedPath, outboundOk },
        };
      }
      return {
        status: 'success',
        message: `Токен дійсний. Бот: ${username}. Webhook inbox готовий. ${outboundNote}`,
        displayName: username,
        details: { ...diagnostics, webhookUrl, expectedPath, outboundOk },
      };
    }
    return { status: 'failed_auth', message: result.description || 'Telegram не підтвердив токен.', warning: result.description || 'Telegram token invalid' };
  } catch (err) {
    return verificationErrorToStatus('Telegram', err);
  }
}

async function verifyReportBot(runtime) {
  const base = await verifyTelegram({ botToken: runtime.botToken, botUsername: runtime.botUsername }, { mode: 'connect', reportBot: true });
  if (base.status !== 'success') return base;
  return {
    ...base,
    message: `${base.message} Webhook secret і API key збережені для Report Bot.`,
  };
}

async function verifyViber(runtime, context = {}) {
  try {
    const result = await httpsJson({
      hostname: 'chatapi.viber.com',
      path: '/pa/get_account_info',
      method: 'POST',
      headers: { 'X-Viber-Auth-Token': runtime.token },
    }, {});
    if (result.status === 0) {
      const ready = matchesInboxWebhook(result.webhook, context.expectedWebhookUrl || '/api/omni/webhook/viber', context.businessContext);
      return { status: ready ? 'success' : 'webhook_missing', message: ready ? 'Viber токен і адреса webhook перевірені.' : 'Viber токен дійсний, але адреса webhook не відповідає цьому бізнесу CRM.', displayName: result.name || runtime.senderName || 'Viber bot' };
    }
    return { status: 'failed_auth', message: result.status_message || `Viber status ${result.status}`, warning: result.status_message || 'Viber token invalid' };
  } catch (err) {
    return verificationErrorToStatus('Viber', err);
  }
}

async function verifyViberPersonal(runtime, context = {}) {
  try {
    const state = await require('./omni-viber-personal-bridge')
      .createService()
      .status(runtime, omniBusinessContext(context));
    if (!state.online) {
      return {
        status: 'partial',
        message: state.lastHeartbeatAt
          ? `Міст налаштований, але heartbeat застарів (${state.lastHeartbeatAt}). Запустіть Windows-службу моста.`
          : 'Міст налаштований, але ще не підключався. Запустіть Windows-службу моста.',
        warning: 'Viber Personal Bridge offline',
        displayName: 'Viber Personal Bridge',
        details: state,
      };
    }
    const receiveCapable = state.receiveCapability === true;
    const sendCapable = state.sendCapability === true;
    if (!receiveCapable || !sendCapable) {
      const missing = [
        !receiveCapable ? 'приймання' : null,
        !sendCapable ? 'відправлення' : null,
      ].filter(Boolean).join(' та ');
      return {
        status: 'partial',
        message: state.blockReason
          ? `Transport моста підключений, але ${missing} ще не підтверджено локальним адаптером. Блокер: ${state.blockReason}.`
          : `Transport моста підключений, але ${missing} ще не підтверджено локальним адаптером.`,
        warning: state.blockReason || `Viber Personal Bridge: ${missing} недоступне`,
        displayName: 'Viber Personal Bridge',
        details: { ...state, receiveCapable, sendCapable },
      };
    }
    return {
      status: 'success',
      message: 'Міст підключений. Heartbeat актуальний; приймання підтверджується окремим часом останнього успішного scan.',
      displayName: 'Viber Personal Bridge',
      details: { ...state, receiveCapable, sendCapable },
    };
  } catch (error) {
    return {
      status: 'provider_unreachable',
      message: 'Не вдалося прочитати стан Viber Personal Bridge.',
      warning: 'Viber Personal Bridge diagnostics unavailable',
      details: { errorCode: 'BRIDGE_STATUS_UNAVAILABLE' },
    };
  }
}

async function verifySms(runtime, context = {}) {
  return verifySmsRuntime(runtime, { smsTransport: context.smsTransport });
}

// Meta delivers nothing until the page or WABA is subscribed to the app, even when the
// token and the webhook URL are valid. An unreadable list stays unknown, never a failure.
async function metaSubscriptionMissing(version, objectId, token, requiredField) {
  if (!objectId) return false;
  try {
    const result = await httpsJson({
      hostname: 'graph.facebook.com',
      path: `/${version}/${encodeURIComponent(objectId)}/subscribed_apps`,
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!Array.isArray(result.data)) return false;
    if (!result.data.length) return true;
    return Boolean(requiredField && result.data.every(app => Array.isArray(app.subscribed_fields)
      && !app.subscribed_fields.includes(requiredField)));
  } catch {
    return false;
  }
}

function verifyMeta(kind) {
  return async runtime => {
    const token = runtime.pageToken || runtime.token;
    try {
      const result = await httpsJson({
        hostname: 'graph.facebook.com',
        path: '/v21.0/me?fields=' + (kind === 'instagram' ? 'id,name,instagram_business_account' : 'id,name'),
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (runtime.pageId && String(result.id) !== String(runtime.pageId)) return { status: 'missing_config', message: 'Facebook Page ID не відповідає токену сторінки.', warning: 'Звірте Facebook Page ID.' };
      if (kind === 'instagram' && (!result.instagram_business_account?.id || (runtime.instagramAccountId && String(result.instagram_business_account.id) !== String(runtime.instagramAccountId)))) {
        return { status: 'missing_config', message: 'До Facebook Page не привʼязаний указаний Instagram Business/Creator акаунт.', warning: 'Перевірте звʼязок Facebook Page та Instagram.' };
      }
      const hasWebhookSetup = Boolean(runtime.verifyToken && runtime.appSecret);
      if (hasWebhookSetup && await metaSubscriptionMissing('v21.0', result.id, token, kind === 'facebook' ? 'messages' : null)) {
        return {
          status: 'webhook_missing',
          message: 'Токен дійсний, але сторінку не підписано на повідомлення застосунку Meta.',
          warning: 'У кабінеті Meta підпишіть сторінку на подію messages, інакше повідомлення не приходять.',
          displayName: result.name || runtime.pageName || runtime.accountName || kind,
          details: { id: result.id || runtime.pageId || null },
        };
      }
      const status = hasWebhookSetup ? 'partial' : 'webhook_missing';
      const message = hasWebhookSetup
        ? 'Токен дійсний. Прийом підтвердиться, коли прийде перше повідомлення від клієнта.'
        : 'Токен дійсний, але для прийому бракує App Secret або Verify Token.';
      return {
        status,
        message,
        warning: status === 'webhook_missing' ? 'Додайте App Secret і Verify Token: без них повідомлення від клієнтів не приходять.' : 'Токен дійсний, прийом ще не підтверджено вхідним повідомленням.',
        displayName: result.name || runtime.pageName || runtime.accountName || kind,
        details: { id: result.id || runtime.pageId || null },
      };
    } catch (err) {
      return verificationErrorToStatus(kind === 'instagram' ? 'Instagram' : 'Facebook', err);
    }
  };
}

async function verifyWhatsApp(runtime) {
  const version = /^v\d+\.\d+$/.test(String(runtime.apiVersion || '')) ? runtime.apiVersion : 'v21.0';
  try {
    const result = await httpsJson({
      hostname: 'graph.facebook.com',
      path: `/${version}/${encodeURIComponent(runtime.phoneNumberId)}?fields=id,display_phone_number,verified_name`,
      method: 'GET',
      headers: { Authorization: `Bearer ${runtime.accessToken}` },
    });
    if (runtime.phoneNumberId && String(result.id) !== String(runtime.phoneNumberId)) {
      return { status: 'missing_config', message: 'WhatsApp Phone Number ID не відповідає токену.', warning: 'Звірте Phone Number ID у WhatsApp Business Platform.' };
    }
    const hasWebhookSetup = Boolean(runtime.verifyToken && runtime.appSecret && runtime.wabaId);
    if (hasWebhookSetup && await metaSubscriptionMissing(version, runtime.wabaId, runtime.accessToken)) {
      return {
        status: 'webhook_missing',
        message: 'Токен дійсний, але акаунт WhatsApp Business не підписано на застосунок Meta.',
        warning: 'У кабінеті Meta підпишіть WhatsApp Business на webhook застосунку, інакше повідомлення не приходять.',
        displayName: runtime.accountName || result.verified_name || result.display_phone_number || 'WhatsApp',
        details: { id: result.id || runtime.phoneNumberId || null, displayPhoneNumber: result.display_phone_number || runtime.displayPhoneNumber || null },
      };
    }
    return {
      status: hasWebhookSetup ? 'partial' : 'webhook_missing',
      message: hasWebhookSetup
        ? 'Токен і номер підтверджені. Прийом підтвердиться, коли прийде перше повідомлення від клієнта.'
        : 'Токен дійсний, але для прийому бракує Verify Token, App Secret або WABA ID.',
      warning: hasWebhookSetup ? 'Токен дійсний, прийом ще не підтверджено вхідним повідомленням.' : 'Додайте WABA ID, Verify Token і App Secret.',
      displayName: runtime.accountName || result.verified_name || result.display_phone_number || 'WhatsApp',
      details: { id: result.id || runtime.phoneNumberId || null, displayPhoneNumber: result.display_phone_number || runtime.displayPhoneNumber || null },
    };
  } catch (err) {
    return verificationErrorToStatus('WhatsApp', err);
  }
}

const BINOTEL_CHECK_FAILURES = {
  BINOTEL_NOT_CONFIGURED: ['missing_config', 'Вкажіть ключ і секрет API Binotel.'],
  BINOTEL_PROVIDER_REJECTED: ['failed_auth', 'Binotel не прийняв ключ або секрет API. Перевірте їх або уточніть у підтримки Binotel, чи ввімкнено доступ до API.'],
  BINOTEL_RATE_LIMITED: ['provider_unreachable', 'Binotel обмежив кількість запитів. Повторіть перевірку за хвилину.'],
};

async function verifyBinotel(runtime, context = {}) {
  const displayName = runtime.accountName || 'Binotel';
  try {
    // Reads the list of current calls: it starts no call and changes nothing in Binotel.
    await createBinotelClient({ runtimeResolver: async () => runtime, transport: context.binotelTransport })
      .verifyCredentials({ businessContext: context.businessContext || DEFAULT_BUSINESS_CONTEXT });
    return {
      status: 'success',
      message: 'Binotel прийняв ключ. Журнал дзвінків, поточні розмови й записи доступні на вкладці «Телефонія».',
      warning: null,
      displayName,
      details: { sendCapable: false, receiveCapable: true },
    };
  } catch (error) {
    const [status, message] = BINOTEL_CHECK_FAILURES[error?.code]
      || ['provider_unreachable', 'Binotel зараз не відповідає. Повторіть перевірку за кілька хвилин.'];
    return { status, message, warning: message, displayName, details: { sendCapable: false, receiveCapable: false } };
  }
}

function verificationErrorToStatus(label, err) {
  const message = err.message || 'невідома помилка';
  if (err.statusCode === 401 || err.statusCode === 403 || /unauthorized|invalid|forbidden|token/i.test(message)) {
    return { status: 'failed_auth', message: `${label} не прийняв токен: ${message}`, warning: `${label}: токен не приймається. Оновіть його в налаштуваннях.` };
  }
  return {
    status: 'provider_unreachable',
    message: `${label} не відповів на перевірку: ${message}. Нічого не надсилалося.`,
    warning: `${label}: провайдер не відповів під час перевірки.`,
  };
}

module.exports = {
  encryptSecret,
  decryptSecret,
  CHANNELS,
  STATUS_COPY,
  getOmniAccountStatuses,
  getOmniAccountStatus,
  isOmniChannelSendCapable,
  getOmniUnavailableMessage,
  getOmniAccountAlerts,
  getOmniAccountStatusesAsync,
  getOmniAccountStatusAsync,
  getOmniAccountAlertsAsync,
  isOmniChannelSendCapableAsync,
  getOmniUnavailableMessageAsync,
  resolveOmniRuntimeConfig,
  resolveOmniRuntimeConfigByBearer,
  isTelegramInboxConnectionUsingToken,
  withTelegramOwnership,
  getTelegramTokenOwners,
  publicWebhookUrl,
  hasActiveTelegramInboxConnection,
  upsertOmniConnection,
  recheckOmniConnection,
  testOmniConnection,
  disconnectOmniConnection,
  providerDefinition,
  maskSecret,
  whatsappActivationPreflight,
};
