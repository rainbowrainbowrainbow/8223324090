'use strict';

const https = require('https');
const { URL } = require('url');
const { createLogger } = require('../utils/logger');

const log = createLogger('OmniSMSProviders');

const SOCKET_TIMEOUT = 15000;
const RESPONSE_TIMEOUT = 15000;
const FLYSMS_DEFAULT_API_URL = 'https://sms-fly.ua/api/v2/api.php';

const SMS_PROVIDER_DEFINITIONS = Object.freeze({
  turbosms: {
    provider: 'turbosms',
    label: 'TurboSMS',
    envKeys: ['TURBOSMS_TOKEN'],
    accountEnvKeys: ['TURBOSMS_SENDER'],
    credentialMap: {
      token: 'TURBOSMS_TOKEN',
      sender: 'TURBOSMS_SENDER',
      webhookSecret: 'SMS_WEBHOOK_SECRET',
    },
    fields: [
      { name: 'token', label: 'Токен TurboSMS', type: 'secret', required: true, placeholder: 'токен API', hint: 'Кабінет TurboSMS → API. Платну тестову СМС CRM сама не надсилає.' },
      { name: 'sender', label: 'Імʼя відправника (альфа-імʼя)', type: 'text', required: true, placeholder: 'EventGenix', hint: 'Імʼя, яке TurboSMS уже погодив у кабінеті.' },
      { name: 'webhookSecret', label: 'Секрет webhook', type: 'secret', required: false, placeholder: 'довгий випадковий рядок', hint: 'Не обовʼязково. Потрібен лише для звітів про доставку і вхідних СМС.' },
    ],
    webhookNote: 'Відправка працює без webhook. Адреса webhook потрібна лише для звітів про доставку.',
  },
  flysms: {
    provider: 'flysms',
    label: 'FlySMS',
    envKeys: ['FLYSMS_API_KEY', 'SMS_FLY_API_KEY', 'SMSFLY_API_KEY'],
    accountEnvKeys: ['FLYSMS_SENDER', 'SMS_FLY_SENDER', 'SMSFLY_SENDER'],
    credentialMap: {
      apiKey: ['FLYSMS_API_KEY', 'SMS_FLY_API_KEY', 'SMSFLY_API_KEY'],
      sender: ['FLYSMS_SENDER', 'SMS_FLY_SENDER', 'SMSFLY_SENDER'],
      webhookSecret: 'SMS_WEBHOOK_SECRET',
      apiUrl: ['FLYSMS_API_URL', 'SMS_FLY_API_URL'],
    },
    fields: [
      { name: 'apiKey', label: 'Ключ API FlySMS (SMS-fly)', type: 'secret', required: true, placeholder: 'ключ з кабінету SMS-fly', hint: 'Кабінет SMS-fly → налаштування API.' },
      { name: 'sender', label: 'Імʼя відправника (альфа-імʼя)', type: 'text', required: true, placeholder: 'EventGenix', hint: 'Імʼя, яке SMS-fly уже погодив у кабінеті.' },
      { name: 'webhookSecret', label: 'Секрет webhook', type: 'secret', required: false, placeholder: 'довгий випадковий рядок', hint: 'Не обовʼязково. Потрібен лише для звітів про доставку і вхідних СМС.' },
      { name: 'apiUrl', label: 'Адреса API', type: 'url', required: false, placeholder: FLYSMS_DEFAULT_API_URL, hint: 'Залиште порожнім: CRM візьме стандартну адресу SMS-fly.' },
    ],
    webhookNote: 'Відправка працює без webhook. Адреса webhook потрібна лише для звітів про доставку.',
  },
});

function normalizeSmsProvider(provider) {
  const value = String(provider || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (['flysms', 'smsfly', 'fly'].includes(value)) return 'flysms';
  if (['turbosms', 'turbo'].includes(value)) return 'turbosms';
  return null;
}

function listSmsProviderDefinitions() {
  return Object.values(SMS_PROVIDER_DEFINITIONS);
}

function getSmsProviderDefinition(provider) {
  return SMS_PROVIDER_DEFINITIONS[normalizeSmsProvider(provider)] || null;
}

function hasAnyEnv(keys = []) {
  return keys.some(key => String(process.env[key] || '').trim());
}

function firstEnv(keys = []) {
  for (const key of keys) {
    const value = String(process.env[key] || '').trim();
    if (value) return value;
  }
  return '';
}

function defaultSmsProvider() {
  if (hasAnyEnv(SMS_PROVIDER_DEFINITIONS.flysms.envKeys)) return 'flysms';
  if (hasAnyEnv(SMS_PROVIDER_DEFINITIONS.turbosms.envKeys)) return 'turbosms';
  return 'flysms';
}

function inferSmsProviderFromValues(values = {}, secrets = {}) {
  const explicit = normalizeSmsProvider(values.provider || values.smsProvider || values.providerKey);
  if (explicit) return explicit;
  if (values.apiKey || secrets.apiKey || hasAnyEnv(SMS_PROVIDER_DEFINITIONS.flysms.envKeys)) return 'flysms';
  if (values.token || secrets.token || hasAnyEnv(SMS_PROVIDER_DEFINITIONS.turbosms.envKeys)) return 'turbosms';
  return defaultSmsProvider();
}

function smsEnvConfig(provider) {
  const def = getSmsProviderDefinition(provider) || SMS_PROVIDER_DEFINITIONS[defaultSmsProvider()];
  const values = { provider: def.provider };
  Object.entries(def.credentialMap || {}).forEach(([field, envKey]) => {
    const candidates = Array.isArray(envKey) ? envKey : [envKey];
    const value = firstEnv(candidates);
    if (value) values[field] = value;
  });
  if (def.provider === 'flysms' && !values.apiUrl) values.apiUrl = FLYSMS_DEFAULT_API_URL;
  return values;
}

function validateSmsRuntime(runtime = {}) {
  const provider = normalizeSmsProvider(runtime.provider) || defaultSmsProvider();
  if (provider === 'flysms') return validateFlySms(runtime);
  return validateTurboSms(runtime);
}

function validateTurboSms(runtime = {}) {
  const errors = [];
  if (!runtime.token || String(runtime.token).length < 12) errors.push('Вкажіть токен TurboSMS.');
  if (!runtime.sender || String(runtime.sender).length < 2) errors.push('Вкажіть імʼя відправника TurboSMS.');
  return errors;
}

function validateFlySms(runtime = {}) {
  const errors = [];
  if (!runtime.apiKey || String(runtime.apiKey).length < 12) errors.push('Вкажіть ключ API SMS-fly.');
  if (!runtime.sender || String(runtime.sender).length < 2) errors.push('Вкажіть імʼя відправника SMS-fly.');
  if (runtime.apiUrl && !/^https:\/\//i.test(String(runtime.apiUrl))) errors.push('Адреса API SMS-fly має починатися з https://.');
  return errors;
}

async function verifySmsRuntime(runtime = {}, { smsTransport = httpsJsonRequest } = {}) {
  const provider = normalizeSmsProvider(runtime.provider) || defaultSmsProvider();
  const providerDef = getSmsProviderDefinition(provider);
  const errors = validateSmsRuntime({ ...runtime, provider });
  if (errors.length) {
    return {
      status: 'missing_config',
      message: errors.join(' '),
      warning: errors.join(' '),
      displayName: providerDef?.label || 'SMS',
    };
  }
  const displayName = runtime.sender || providerDef.label;
  if (provider === 'flysms') return verifyFlySmsKey(runtime, displayName, smsTransport);
  return {
    status: 'partial',
    message: 'Токен TurboSMS збережено, але доступ і доставка ще не підтверджені: покаже перша СМС.',
    warning: 'Токен і імʼя відправника ще не перевірені. Надішліть одну СМС на свій номер.',
    displayName,
    details: { provider },
  };
}

// Asks for the balance only, so the key is checked without sending a paid SMS.
async function verifyFlySmsKey(runtime, displayName, transport) {
  const details = { provider: 'flysms' };
  let response;
  try {
    response = await transport(runtime.apiUrl || FLYSMS_DEFAULT_API_URL, { auth: { key: runtime.apiKey }, action: 'GETBALANCE' });
  } catch {
    return {
      status: 'provider_unreachable',
      message: 'SMS-fly зараз не відповідає. Дані збережено, СМС не надсилалися.',
      warning: 'SMS-fly не відповів під час перевірки ключа.',
      displayName,
      details,
    };
  }
  if (Number(response?.success) === 1) {
    return {
      status: 'success',
      message: 'SMS-fly прийняв ключ. Імʼя відправника перевіриться під час першої СМС: надішліть її на свій номер.',
      warning: null,
      displayName,
      details: { ...details, sendCapable: true, receiveCapable: false },
    };
  }
  const code = String(response?.error?.code || '');
  if (/auth|key/i.test(code)) {
    return {
      status: 'failed_auth',
      message: 'SMS-fly не прийняв ключ API. Перевірте його в кабінеті SMS-fly.',
      warning: 'SMS-fly не приймає ключ API.',
      displayName,
      details,
    };
  }
  return {
    status: 'partial',
    message: 'SMS-fly відповів, але не підтвердив ключ. СМС не надсилалися.',
    warning: 'Ключ ще не підтверджено. Надішліть одну СМС на свій номер.',
    displayName,
    details,
  };
}

function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '').slice(0, 15);
  if (!digits || digits.length < 7) {
    throw new Error(`Invalid phone number: too short (${digits.length} digits)`);
  }
  if (digits.startsWith('380') && digits.length === 12) return `+${digits}`;
  if (digits.startsWith('0') && digits.length === 10) return `+38${digits}`;
  if (digits.startsWith('80') && digits.length === 11) return `+3${digits}`;
  return `+${digits}`;
}

function httpsJsonRequest(urlLike, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlLike);
    const payload = JSON.stringify(body);
    const req = https.request({
      hostname: url.hostname,
      port: url.port || 443,
      path: `${url.pathname}${url.search}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        ...headers,
      },
    }, (httpRes) => {
      let data = '';
      httpRes.on('data', chunk => { data += chunk; });
      httpRes.on('end', () => {
        let parsed = {};
        try { parsed = data ? JSON.parse(data) : {}; } catch { parsed = { raw: data }; }
        if (httpRes.statusCode >= 400) {
          const message = parsed.description || parsed.error?.description || parsed.error?.message || parsed.response_status || data.slice(0, 200) || `HTTP ${httpRes.statusCode}`;
          reject(new Error(message));
          return;
        }
        resolve(parsed);
      });
    });

    req.setTimeout(SOCKET_TIMEOUT, () => req.destroy(new Error('SMS provider socket timeout')));
    const responseTimer = setTimeout(() => req.destroy(new Error('SMS provider response timeout')), RESPONSE_TIMEOUT);
    req.on('close', () => clearTimeout(responseTimer));
    req.on('error', err => {
      clearTimeout(responseTimer);
      reject(err);
    });
    req.write(payload);
    req.end();
  });
}

async function sendSmsViaProvider(runtime = {}, phone, text) {
  const provider = normalizeSmsProvider(runtime.provider) || defaultSmsProvider();
  if (provider === 'flysms') return sendFlySms(runtime, phone, text);
  return sendTurboSms(runtime, phone, text);
}

async function getTurboSmsDeliveryStatus(runtime, messageId, recipient) {
  if (runtime.provider !== 'turbosms' || !runtime.token) {
    throw Object.assign(new Error('Для звірки потрібне активне підключення TurboSMS.'), { statusCode: 409 });
  }
  const response = await httpsJsonRequest('https://api.turbosms.ua/message/status.json',
    { messages: [String(messageId)] }, { Authorization: `Bearer ${runtime.token}` });
  const item = Array.isArray(response.response_result)
    ? response.response_result.find(row => String(row.message_id) === String(messageId)) : null;
  if (Number(response.response_code) !== 0 || !item || Number(item.response_code) !== 0 || item.type !== 'sms'
      || !item.recipient || normalizePhone(item.recipient) !== normalizePhone(recipient)) {
    throw Object.assign(new Error('TurboSMS не підтвердив статус саме цього SMS. Звірте його в кабінеті провайдера.'), { statusCode: 502 });
  }
  const statuses = { Queued: 'accepted', Accepted: 'accepted', Sent: 'accepted', Delivered: 'delivered', Read: 'read',
    Expired: 'later_failed', Undelivered: 'later_failed', Rejected: 'later_failed', Failed: 'later_failed', Cancelled: 'later_failed' };
  return { deliveryStatus: statuses[item.status] || null, providerStatus: String(item.status || 'Unknown') };
}

async function sendTurboSms(runtime = {}, phone, text) {
  // Environment fallback belongs to the scoped account resolver, not transport.
  const token = runtime.token;
  const sender = runtime.sender || 'EventGenix';
  if (!token) return { success: false, error: 'Немає токена TurboSMS' };
  if (!phone || !text) return { success: false, error: 'phone and text are required' };

  const normalizedPhone = normalizePhone(phone);
  const body = {
    recipients: [normalizedPhone],
    sms: { sender, text },
  };
  const response = await httpsJsonRequest('https://api.turbosms.ua/message/send.json', body, {
    Authorization: `Bearer ${token}`,
  });

  if ([0, 800, 801, 802, 803].includes(Number(response.response_code)) && Array.isArray(response.response_result)) {
    const result = response.response_result.find(item => !item.phone || normalizePhone(item.phone) === normalizedPhone);
    if (result && [0, 800, 801, 802].includes(Number(result.response_code)) && result.message_id) {
      log.info('TurboSMS sent', { phone: normalizedPhone, messageId: result.message_id });
      return { success: true, provider: 'turbosms', messageId: result.message_id };
    }
    return { success: false, provider: 'turbosms', error: result ? result.response_status : 'Unknown TurboSMS send error' };
  }

  return {
    success: false,
    provider: 'turbosms',
    error: response.response_status || `TurboSMS code ${response.response_code}`,
  };
}

async function sendFlySms(runtime = {}, phone, text) {
  const apiKey = runtime.apiKey;
  const sender = runtime.sender || 'EventGenix';
  if (!apiKey) return { success: false, provider: 'flysms', error: 'Немає ключа API SMS-fly' };
  if (!phone || !text) return { success: false, provider: 'flysms', error: 'phone and text are required' };

  const recipient = normalizePhone(phone).replace(/^\+/, '');
  const apiUrl = runtime.apiUrl || FLYSMS_DEFAULT_API_URL;
  const body = {
    auth: { key: apiKey },
    action: 'SENDMESSAGE',
    data: {
      recipient,
      channels: ['sms'],
      sms: {
        source: sender,
        ttl: Number(runtime.ttl || 300),
        text,
      },
    },
  };
  const response = await httpsJsonRequest(apiUrl, body);
  if (Number(response.success) === 1) {
    const messageId = response.data?.messageID || response.data?.messageId || response.data?.id || null;
    log.info('FlySMS sent', { phone: recipient, messageId });
    return { success: true, provider: 'flysms', messageId };
  }
  return {
    success: false,
    provider: 'flysms',
    error: response.error?.description || response.error?.code || 'SMS-fly відхилив запит',
  };
}


module.exports = {
  listSmsProviderDefinitions,
  getSmsProviderDefinition,
  normalizeSmsProvider,
  defaultSmsProvider,
  inferSmsProviderFromValues,
  smsEnvConfig,
  validateSmsRuntime,
  verifySmsRuntime,
  sendSmsViaProvider,
  getTurboSmsDeliveryStatus,
};
