'use strict';
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const log = createLogger('OmniHealth');

async function saveCheck(channel, businessContext, check, client = pool) {
  const details = check.details || {};
  const bridgeCapabilities = details.capabilities && typeof details.capabilities === 'object'
    ? details.capabilities : {};
  const firstBoolean = values => values.find(value => typeof value === 'boolean') ?? null;
  const bridgeSafe = channel === 'viber_personal' ? {
    online: typeof details.online === 'boolean' ? details.online : null,
    transportHeartbeat: firstBoolean([details.transportHeartbeat, details.transport_heartbeat, details.online]),
    receiveHealth: firstBoolean([details.receiveHealth, details.receive_health]),
    receiveCapability: firstBoolean([details.receiveCapability, details.receive_capability, details.receiveCapable]),
    sendCapability: firstBoolean([details.sendCapability, details.send_capability, details.sendCapable]),
    desktopVerified: firstBoolean([details.desktopVerified, details.desktop_verified]),
    scanHealthy: firstBoolean([details.scanHealthy, details.scan_healthy]),
    bindingReady: firstBoolean([details.bindingReady, details.binding_ready]),
    waitingForEnrollment: firstBoolean([details.waitingForEnrollment, details.waiting_for_enrollment]),
    lastHeartbeatAt: details.lastHeartbeatAt || null,
    lastReceiveAt: details.lastReceiveAt || null,
    lastScanAt: details.lastScanAt || details.last_scan_at || bridgeCapabilities.last_scan_at || bridgeCapabilities.lastScanAt || null,
    lastSuccessAt: details.lastSuccessAt || details.last_success_at || bridgeCapabilities.lastSuccessAt || bridgeCapabilities.last_success_at || null,
    lastErrorAt: details.lastErrorAt || details.last_error_at || bridgeCapabilities.lastErrorAt || bridgeCapabilities.last_error_at || null,
    lastPendingAt: details.lastPendingAt || details.last_pending_at || bridgeCapabilities.lastPendingAt || bridgeCapabilities.last_pending_at || null,
    lastImportAt: details.lastImportAt || details.last_import_at || bridgeCapabilities.lastImportAt || bridgeCapabilities.last_import_at || null,
    lastAckAt: details.lastAckAt || details.last_ack_at || bridgeCapabilities.lastAckAt || bridgeCapabilities.last_ack_at || null,
    cycleStatus: details.cycleStatus || details.cycle_status || bridgeCapabilities.cycleStatus || bridgeCapabilities.cycle_status || null,
    enrollmentStatus: details.enrollmentStatus || details.enrollment_status || bridgeCapabilities.enrollmentStatus || bridgeCapabilities.enrollment_status || null,
    viberDesktopVersion: details.viberDesktopVersion || details.viber_desktop_version
      || bridgeCapabilities.viberDesktopVersion || bridgeCapabilities.viber_desktop_version || null,
    desktopAuthorized: firstBoolean([
      details.desktopAuthorized,
      details.desktop_authorized,
      bridgeCapabilities.desktopAuthorized,
      bridgeCapabilities.desktop_authorized,
      bridgeCapabilities.viberDesktopAuthorized,
      bridgeCapabilities.viber_desktop_authorized,
    ]),
    serviceRunning: firstBoolean([details.serviceRunning, details.service_running, details.online]),
    captureGap: firstBoolean([details.captureGap, details.capture_gap, bridgeCapabilities.captureGap, bridgeCapabilities.capture_gap]),
    adapterError: details.adapterError || details.adapter_error || details.lastErrorCode || details.last_error_code
      || bridgeCapabilities.adapterError || bridgeCapabilities.adapter_error || null,
    blockReason: details.blockReason || details.block_reason || bridgeCapabilities.blockReason || bridgeCapabilities.block_reason || null,
  } : null;
  const safe = {
    status: check.status,
    pendingUpdates: Number.isFinite(details.pendingUpdates) ? details.pendingUpdates : null,
    lastProviderErrorAt: details.lastProviderErrorAt || null,
    providerError: details.providerError || null,
    sendCapable: firstBoolean([details.sendCapable, details.sendCapability, bridgeSafe?.sendCapability]),
    receiveCapable: firstBoolean([details.receiveCapable, details.receiveCapability, details.receiveHealth, bridgeSafe?.receiveCapability, bridgeSafe?.receiveHealth]),
    ...(bridgeSafe ? { bridge: bridgeSafe } : {}),
  };
  await client.query(
    `INSERT INTO omni_channel_health (business_context, channel, checked_at, check_result)
     VALUES ($1, $2, NOW(), $3::jsonb)
     ON CONFLICT (business_context, channel) DO UPDATE
       SET checked_at = EXCLUDED.checked_at, check_result = EXCLUDED.check_result`,
    [businessContext, channel, JSON.stringify(safe)]
  );
}

async function recordWebhook(channel, businessContext, { inbound = false, processed = inbound, errorCode = null } = {}) {
  if (!processed && !inbound && !errorCode) return;
  const allowed = ['processing_failed', 'invalid_signature', 'unsupported_event'];
  const error = allowed.includes(errorCode) ? errorCode : null;
  await pool.query(
    `INSERT INTO omni_channel_health (business_context, channel, last_inbound_at, last_error_at, last_error_code, failed_events)
     VALUES ($1, $2, CASE WHEN $3 THEN NOW() END, CASE WHEN $4::text IS NOT NULL THEN NOW() END, $4, CASE WHEN $4::text IS NOT NULL THEN 1 ELSE 0 END)
     ON CONFLICT (business_context, channel) DO UPDATE SET
       last_inbound_at = COALESCE(EXCLUDED.last_inbound_at, omni_channel_health.last_inbound_at),
       last_error_at = COALESCE(EXCLUDED.last_error_at, omni_channel_health.last_error_at),
       last_error_code = CASE WHEN $5::boolean AND $4::text IS NULL THEN NULL ELSE COALESCE(EXCLUDED.last_error_code, omni_channel_health.last_error_code) END,
       failed_events = omni_channel_health.failed_events + EXCLUDED.failed_events`,
    [businessContext, channel, inbound, error, channel === 'whatsapp' ? inbound : processed || inbound]
  );
  if (error) await pool.query(
    'INSERT INTO omni_channel_errors (business_context, channel, error_code) VALUES ($1, $2, $3)',
    [businessContext, channel, error]
  );
}

// Meta channels have no API answer that proves delivery to the CRM, so a customer message
// received after the last configuration change is the only accepted proof.
const INBOUND_PROOF_LABELS = { whatsapp: 'WhatsApp', facebook: 'Facebook', instagram: 'Instagram' };

// An unsupported event (reaction, read receipt, story mention) still arrived and passed the
// signature check, so it is history, not a fault.
function isWebhookFault(errorCode) {
  return Boolean(errorCode) && errorCode !== 'unsupported_event';
}

function inboundProofHealth(account, health) {
  const label = INBOUND_PROOF_LABELS[account.channel];
  const timestamp = value => value ? Date.parse(value) : NaN;
  const changedAt = timestamp(account.lastChangedAt);
  const checkedAt = timestamp(health?.checked_at);
  const inboundAt = timestamp(health?.last_inbound_at);
  const errorAt = timestamp(health?.last_error_at);
  // Database configuration changes advance lastChangedAt; a routine recheck does not.
  // Environment-only bindings have no configuration generation, so old inbound is not proof.
  const currentCheck = Number.isFinite(changedAt) && checkedAt >= changedAt;
  const verifiedInbound = account.source === 'database' && Number.isFinite(changedAt) && inboundAt > changedAt;
  const activeError = Boolean(isWebhookFault(health?.last_error_code) && errorAt >= changedAt
    && (!verifiedInbound || errorAt >= inboundAt));
  const providerStatus = currentCheck || account.source === 'environment' ? health?.check_result?.status : null;
  const failures = { failed_auth: 'token_expired', missing_config: 'misconfigured',
    provider_unreachable: 'provider_unreachable', webhook_missing: 'webhook_missing' };
  const providerFailure = failures[providerStatus];
  if (!account.configured || ['disconnected', 'needs_rebind'].includes(account.status)) {
    return { ...account, receiveCapable: false };
  }
  if (!currentCheck && ['token_expired', 'misconfigured', 'provider_unreachable'].includes(account.status)) {
    return { ...account, receiveCapable: false };
  }
  if (providerFailure) {
    const labels = { token_expired: 'Токен недійсний', misconfigured: 'Перевірте налаштування',
      provider_unreachable: 'Провайдер недоступний', webhook_missing: 'Прийом не налаштовано' };
    return { ...account, status: providerFailure, statusLabel: labels[providerFailure], limited: true,
      connected: !['token_expired', 'misconfigured'].includes(providerFailure),
      sendCapable: providerFailure === 'webhook_missing' && account.sendCapable,
      receiveCapable: false, warning: account.warning || `${label}: ${labels[providerFailure]}.`,
      nextActionHint: account.status === providerFailure ? account.nextActionHint
        : 'Перевірте діагностику каналу; попередній прийом не скасовує нову помилку провайдера.' };
  }
  const receiveCapable = Boolean(account.connected && verifiedInbound && !activeError
    && ['success', 'partial'].includes(providerStatus));
  return { ...account, receiveCapable, status: receiveCapable ? 'connected' : 'limited',
    statusLabel: receiveCapable ? 'Підключено' : 'Працює частково', limited: !receiveCapable,
    warning: receiveCapable ? null : activeError
      ? `${label}: нова помилка обробки webhook; прийом потребує перевірки.`
      : `${label}: прийом для поточного підключення ще не підтверджено.`,
    nextActionHint: receiveCapable
      ? 'Прийом підтверджено вхідним повідомленням після зміни підключення. Відсутність нових повідомлень не є помилкою.'
      : `Напишіть у ${label} тестове повідомлення з іншого акаунта: після нього канал стане «Підключено». Перепідключати його не потрібно.` };
}

async function attachHealth(accounts, businessContext, now = new Date()) {
  const result = await pool.query('SELECT * FROM omni_channel_health WHERE business_context = $1', [businessContext]);
  return accounts.map(account => {
    const health = result.rows.find(row => row.channel === account.channel);
    const checkedAt = health?.checked_at || account.lastCheckedAt;
    const checkedMs = checkedAt ? new Date(checkedAt).getTime() : null;
    const checkedSend = health?.check_result?.sendCapable;
    const checkedReceive = health?.check_result?.receiveCapable;
    const hasVerifiedDirections = typeof checkedSend === 'boolean' || typeof checkedReceive === 'boolean';
    if (INBOUND_PROOF_LABELS[account.channel]) {
      account = inboundProofHealth(account, health);
    } else if ((account.source === 'environment' || hasVerifiedDirections) && health?.checked_at) {
      const statuses = { success: 'connected', partial: 'limited', webhook_missing: 'webhook_missing', failed_auth: 'token_expired', missing_config: 'misconfigured', provider_unreachable: 'provider_unreachable' };
      const status = account.status === 'history_only' && health.check_result?.status === 'success' ? 'history_only' : statuses[health.check_result?.status] || 'limited';
      const configured = account.configured;
      const labels = { connected: 'Підключено', limited: 'Працює частково', webhook_missing: 'Прийом не налаштовано', token_expired: 'Токен недійсний', misconfigured: 'Перевірте налаштування', provider_unreachable: 'Провайдер недоступний', history_only: 'Журнал дзвінків' };
      account = { ...account, status, statusLabel: labels[status], warning: status === 'connected' ? null : account.warning,
        nextActionHint: status === 'connected' ? 'Канал перевірено. Нові події відображатимуться в діагностиці.' : account.nextActionHint,
        connected: configured && !['token_expired', 'misconfigured'].includes(status),
        sendCapable: configured && account.requiredDirections?.send
          && (typeof checkedSend === 'boolean' ? checkedSend : ['connected', 'limited', 'webhook_missing'].includes(status)),
        receiveCapable: configured && account.requiredDirections?.receive
          && (typeof checkedReceive === 'boolean' ? checkedReceive : ['connected', 'history_only'].includes(status)),
        limited: status !== 'connected' };
    }
    return { ...account, lastCheckedAt: checkedAt ? new Date(checkedAt).toISOString() : null,
      diagnostics: {
        checked: checkedMs !== null, stale: checkedMs === null || now.getTime() - checkedMs > 15 * 60 * 1000,
        lastInboundAt: health?.last_inbound_at || null,
        lastErrorAt: health?.last_error_at || null,
        lastErrorCode: health?.last_error_code || null,
        activeProcessingError: Boolean(isWebhookFault(health?.last_error_code) && health?.last_error_at && (!health.last_inbound_at || new Date(health.last_error_at) > new Date(health.last_inbound_at))),
        failedEvents: Number(health?.failed_events) || 0,
        ...(health?.check_result || {}),
      } };
  });
}

async function recheckActiveOmniConnections() {
  const client = await pool.connect();
  let locked = false;
  try {
    const lock = await client.query('SELECT pg_try_advisory_lock(187188, 2) AS acquired');
    locked = lock.rows[0]?.acquired === true;
    if (!locked) return;
    const rows = await client.query("SELECT business_context, channel FROM omni_provider_connections WHERE status NOT IN ('disconnected', 'needs_rebind')");
    const environment = require('./omni-accounts').getOmniAccountStatuses().filter(account => account.configured);
    const allRows = await client.query('SELECT business_context, channel FROM omni_provider_connections');
    for (const account of environment) if (!allRows.rows.some(row => row.business_context === 'event_genix' && row.channel === account.channel)) rows.rows.push({ business_context: 'event_genix', channel: account.channel });
    for (const row of rows.rows) {
      try {
        await require('./omni-accounts').recheckOmniConnection(row.channel, {}, { businessContext: row.business_context, mode: 'recheck' });
      } catch { log.warn('Channel diagnostic check failed', { channel: row.channel }); }
    }
  } finally {
    let releaseError;
    try { if (locked) await client.query('SELECT pg_advisory_unlock(187188, 2)'); }
    catch (error) { releaseError = error; throw error; }
    finally { client.release(releaseError); }
  }
}
module.exports = { saveCheck, recordWebhook, attachHealth, recheckActiveOmniConnections };
