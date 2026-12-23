'use strict';

const crypto = require('node:crypto');
const { createLogger } = require('../utils/logger');
const { kyivDays } = require('./binotel-calendar');
const { mapCanonicalBinotelCall } = require('./binotel-call-mapper');
const { parseProviderJson } = require('./omni-webhook-payload');

const log = createLogger('BinotelClient');

// Binotel API 4.0. The method list and field names come from public client
// libraries (docs/integrations/binotel/CONTRACT.md), not from a vendor spec.
const BASE_URL = 'https://api.binotel.com/api/4.0/';
const REQUEST_TIMEOUT_MS = 12_000;
const MIN_REQUEST_GAP_MS = 1_100;
const RATE_LIMIT_RETRY_MS = 5_300;
const READ_BUDGET_MS = 25_000;
const TODAY_CACHE_MS = 30_000;
const PAST_DAY_CACHE_MS = 10 * 60_000;
const MAX_CACHED_DAYS = 200;
const PROVIDER_ROW_CAP = 2_000;
const NO_RECORDING_CODE = '104';
const RATE_LIMIT_CODE = '106';

const ANSWERED = new Set(['ANSWER', 'TRANSFER', 'SUCCESS']);
const MISSED = new Set(['NOANSWER', 'BUSY', 'CANCEL', 'CONGESTION', 'CHANUNAVAIL', 'FAILED', 'VM', 'VM-SUCCESS']);

class BinotelCapabilityError extends Error {
  constructor(code, message, details = {}, statusCode = 503) {
    super(message);
    this.name = 'BinotelCapabilityError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

function requiredBusinessContext(value) {
  const normalized = String(value || '').trim();
  if (!normalized) {
    throw new BinotelCapabilityError(
      'BINOTEL_BUSINESS_CONTEXT_REQUIRED',
      'Binotel requests require an explicit business context'
    );
  }
  return normalized;
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function wholeNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

// Binotel stores Ukrainian numbers as 0XXXXXXXXX.
function providerPhone(value) {
  const number = digits(value);
  return number.length === 12 && number.startsWith('380') ? number.slice(2) : number;
}

function callStatus(disposition, live) {
  const code = String(disposition || '').trim().toUpperCase();
  if (ANSWERED.has(code)) return live ? 'answered' : 'completed';
  if (live && ['', 'ONLINE', 'CALLING'].includes(code)) return code === 'ONLINE' ? 'answered' : 'ringing';
  if (MISSED.has(code)) return 'missed';
  return 'unknown';
}

function iso(seconds) {
  return seconds === null ? null : new Date(seconds * 1000).toISOString();
}

function binotelCallToCanonical(raw, { live = false } = {}) {
  const startedAt = wholeNumber(raw.startTime);
  const waitingSeconds = wholeNumber(raw.waitsec);
  const talkSeconds = wholeNumber(raw.billsec);
  const status = callStatus(raw.disposition, live);
  const direction = { 0: 'incoming', 1: 'outgoing' }[String(raw.callType ?? '').trim()] || 'unknown';
  const employee = plainObject(raw.employeeData);
  const pbxNumber = plainObject(raw.pbxNumberData);
  const customer = plainObject(raw.customerData);
  const callId = raw.generalCallID ?? raw.callID;
  const finished = !live && startedAt !== null && waitingSeconds !== null && talkSeconds !== null;
  return {
    callId: typeof callId === 'number' ? String(callId) : callId,
    direction,
    status,
    customerPhone: raw.externalNumber,
    companyPhone: pbxNumber.number,
    agent: { internalNumber: raw.internalNumber || employee.internalNumber, name: employee.name, group: null },
    startedAt: iso(startedAt),
    answeredAt: finished && status === 'completed' ? iso(startedAt + waitingSeconds) : null,
    endedAt: finished ? iso(startedAt + waitingSeconds + talkSeconds) : null,
    waitingSeconds,
    talkSeconds,
    recording: { available: raw.recordingStatus === 'uploaded', callRecordId: raw.recordingStatus === 'uploaded' ? callId : null },
    // customerData.id belongs to Binotel's own address book, never to a CRM customer.
    customer: { id: null, name: customer.name },
    capability: 'confirmed',
  };
}

function callRows(response) {
  const details = response.callDetails;
  if (details === undefined || details === null || details === '') return [];
  if (typeof details !== 'object') {
    throw new BinotelCapabilityError('BINOTEL_PROVIDER_RESPONSE_MALFORMED', 'Binotel call list is malformed', {}, 502);
  }
  return Object.values(details);
}

function compareIds(left, right) {
  return left.length - right.length || (left < right ? -1 : left > right ? 1 : 0);
}

function startSeconds(call) {
  return call.startedAt ? Math.floor(new Date(call.startedAt).getTime() / 1000) : 0;
}

function newestFirst(left, right) {
  return startSeconds(right) - startSeconds(left) || compareIds(right.callId, left.callId);
}

function parseCursor(value) {
  if (!value) return null;
  const match = String(value).match(/^(\d{1,12}):(\d*)$/);
  if (!match) throw new BinotelCapabilityError('BINOTEL_CURSOR_INVALID', 'Binotel journal cursor is invalid', {}, 400);
  return { seconds: Number(match[1]), callId: match[2] };
}

function isAfterCursor(call, cursor) {
  if (!cursor) return true;
  const seconds = startSeconds(call);
  if (seconds !== cursor.seconds) return seconds < cursor.seconds;
  return Boolean(cursor.callId) && compareIds(call.callId, cursor.callId) < 0;
}

function textMatches(value, needle) {
  return String(value || '').toLowerCase().includes(needle.toLowerCase());
}

function phoneMatches(value, needle) {
  const wanted = providerPhone(needle);
  return Boolean(wanted) && providerPhone(value).includes(wanted);
}

function matchesQuery(call, query) {
  if (query.view === 'incoming' && call.direction !== 'incoming') return false;
  if (query.view === 'outgoing' && call.direction !== 'outgoing') return false;
  // «Пропущені» are the customer calls nobody answered, not our unanswered outgoing ones.
  if (query.view === 'missed' && (call.status !== 'missed' || call.direction !== 'incoming')) return false;
  if (query.status && call.status !== query.status) return false;
  if (query.agent && call.agent.internalNumber !== query.agent && !textMatches(call.agent.name, query.agent)) return false;
  if (query.companyNumber && !phoneMatches(call.companyPhone, query.companyNumber)) return false;
  if (query.customerNumber && !phoneMatches(call.customerPhone, query.customerNumber)) return false;
  return true;
}

async function fetchTransport(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return { status: response.status, text: await response.text() };
}

function createBinotelClient(options = {}) {
  const runtimeResolver = options.runtimeResolver || require('./omni-accounts').resolveOmniRuntimeConfig;
  const transport = options.transport || fetchTransport;
  const now = options.now || Date.now;
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const queueTails = new Map();
  const dayCache = new Map();

  async function runtimeFor(scope = {}) {
    const businessContext = requiredBusinessContext(scope.businessContext);
    const runtime = await runtimeResolver('binotel', { businessContext });
    if (!runtime || !nonEmpty(runtime.apiKey) || !nonEmpty(runtime.apiSecret)) {
      throw new BinotelCapabilityError(
        'BINOTEL_NOT_CONFIGURED',
        'Binotel read API credentials are not configured for this business',
        { businessContext, capability: 'not_configured' }
      );
    }
    return {
      businessContext,
      accountId: nonEmpty(runtime.accountId) ? runtime.accountId : null,
      credentials: { key: runtime.apiKey.trim(), secret: runtime.apiSecret.trim() },
      // Changing the key must never expose the previous account's cached calls.
      cacheScope: `${businessContext}:${crypto.createHash('sha256').update(`${runtime.apiKey}:${runtime.apiSecret}`).digest('hex')}`,
    };
  }

  // Provider requests of one account go one by one with a gap between them.
  function enqueue(cacheScope, task) {
    const previous = queueTails.get(cacheScope) || Promise.resolve();
    const run = previous.then(task);
    const tail = run.catch(() => {}).then(() => sleep(MIN_REQUEST_GAP_MS));
    queueTails.set(cacheScope, tail);
    tail.then(() => { if (queueTails.get(cacheScope) === tail) queueTails.delete(cacheScope); });
    return run;
  }

  async function send(runtime, method, params) {
    let response;
    try {
      response = await transport(`${BASE_URL}${method}.json`, { ...params, ...runtime.credentials });
    } catch (error) {
      log.warn('Binotel request failed', { method, reason: error?.name || 'network_error' });
      throw new BinotelCapabilityError('BINOTEL_PROVIDER_UNREACHABLE', 'Binotel API is unreachable', { method });
    }
    if (response.status >= 500) {
      throw new BinotelCapabilityError('BINOTEL_PROVIDER_UNREACHABLE', 'Binotel API is unavailable', { method, httpStatus: response.status });
    }
    let payload;
    try { payload = parseProviderJson(response.text); } catch { payload = null; }
    if (!payload || typeof payload !== 'object' || !['success', 'error'].includes(payload.status)) {
      throw new BinotelCapabilityError(
        'BINOTEL_PROVIDER_RESPONSE_MALFORMED', 'Binotel API returned an unexpected response', { method, httpStatus: response.status }, 502
      );
    }
    return payload;
  }

  async function request(runtime, method, params = {}) {
    return enqueue(runtime.cacheScope, async () => {
      let payload = await send(runtime, method, params);
      if (payload.status === 'error' && String(payload.code) === RATE_LIMIT_CODE) {
        await sleep(RATE_LIMIT_RETRY_MS);
        payload = await send(runtime, method, params);
      }
      if (payload.status === 'success') return payload;
      const providerCode = /^\w{1,16}$/.test(String(payload.code ?? '')) ? String(payload.code) : null;
      const limited = providerCode === RATE_LIMIT_CODE;
      throw new BinotelCapabilityError(
        limited ? 'BINOTEL_RATE_LIMITED' : 'BINOTEL_PROVIDER_REJECTED',
        limited ? 'Binotel API rate limit reached' : 'Binotel API rejected the request',
        { method, providerCode },
        limited ? 503 : 502
      );
    });
  }

  function mapRows(runtime, rows, mapOptions) {
    const calls = [];
    let skipped = 0;
    for (const raw of rows) {
      if (/^SMS/i.test(String(raw?.disposition || ''))) continue;
      try {
        calls.push(mapCanonicalBinotelCall(binotelCallToCanonical(raw || {}, mapOptions), {
          businessContext: runtime.businessContext, accountId: runtime.accountId, source: 'provider_history',
        }));
      } catch { skipped += 1; }
    }
    if (skipped) log.warn('Binotel rows skipped as malformed', { skipped, total: rows.length });
    if (skipped && !calls.length) {
      throw new BinotelCapabilityError('BINOTEL_PROVIDER_RESPONSE_MALFORMED', 'Binotel call list is malformed', {}, 502);
    }
    return { calls, partial: skipped > 0 || rows.length >= PROVIDER_ROW_CAP };
  }

  function dayCalls(runtime, day) {
    const key = `${runtime.cacheScope}:${day.start}`;
    const cached = dayCache.get(key);
    if (cached && cached.expiresAt > now()) return cached.value;
    const finished = day.end * 1000 <= now();
    const value = request(runtime, 'stats/list-of-calls-per-day', { dayInTimestamp: day.start }).then(response => {
      const mapped = mapRows(runtime, callRows(response));
      return {
        partial: mapped.partial,
        calls: mapped.calls
          .filter(call => startSeconds(call) >= day.start && startSeconds(call) < day.end)
          .sort(newestFirst),
      };
    });
    dayCache.set(key, { value, expiresAt: now() + (finished ? PAST_DAY_CACHE_MS : TODAY_CACHE_MS) });
    value.catch(() => { if (dayCache.get(key)?.value === value) dayCache.delete(key); });
    while (dayCache.size > MAX_CACHED_DAYS) dayCache.delete(dayCache.keys().next().value);
    return value;
  }

  // Days are read newest first and only until the requested page is full. When
  // the time budget runs out the cursor lets the next request continue.
  async function listByDays(runtime, { query, aggregate }) {
    const startedAt = now();
    const cursor = parseCursor(query.cursor);
    const days = kyivDays(query.startAt, query.endAt)
      .filter(day => day.start * 1000 <= now() && (!cursor || day.start <= cursor.seconds))
      .reverse();
    const found = [];
    let partial = false;
    let resumeCursor = null;
    for (const [index, day] of days.entries()) {
      if (index > 0 && now() - startedAt > READ_BUDGET_MS) {
        resumeCursor = `${day.end}:`;
        break;
      }
      const result = await dayCalls(runtime, day);
      partial = partial || result.partial;
      found.push(...result.calls.filter(call => matchesQuery(call, query) && isAfterCursor(call, cursor)));
      if (!aggregate && found.length > query.limit) break;
    }
    return page(found, { limit: query.limit, aggregate, partial, resumeCursor });
  }

  function page(found, { limit, aggregate, partial, resumeCursor = null }) {
    const base = { freshness: 'provider', capabilities: { historical: 'confirmed' } };
    if (aggregate) return { ...base, calls: found, complete: !partial && !resumeCursor, cursor: null };
    const calls = found.slice(0, limit);
    const last = calls.at(-1);
    const cursor = found.length > limit ? `${startSeconds(last)}:${last.callId}` : resumeCursor;
    return { ...base, calls, complete: !cursor, cursor };
  }

  async function listCalls(scope = {}) {
    return listByDays(await runtimeFor(scope), scope);
  }

  async function listCallsByNumber(scope = {}) {
    const runtime = await runtimeFor(scope);
    const number = providerPhone(scope.query.customerNumber);
    // A complete customer number has its own provider method; a fragment does not.
    if (!/^0\d{9}$/.test(number)) return listByDays(runtime, scope);
    const { query, aggregate } = scope;
    const cursor = parseCursor(query.cursor);
    const response = await request(runtime, 'stats/history-by-external-number', { externalNumbers: [number] });
    const mapped = mapRows(runtime, callRows(response));
    const start = new Date(query.startAt).getTime() / 1000;
    const end = new Date(query.endAt).getTime() / 1000;
    const found = mapped.calls
      .filter(call => startSeconds(call) >= start && startSeconds(call) < end && matchesQuery(call, query) && isAfterCursor(call, cursor))
      .sort(newestFirst);
    return page(found, { limit: query.limit, aggregate, partial: mapped.partial });
  }

  async function listLiveCalls(scope = {}) {
    const runtime = await runtimeFor(scope);
    const response = await request(runtime, 'stats/online-calls');
    const { calls, partial } = mapRows(runtime, callRows(response), { live: true });
    return { calls: calls.sort(newestFirst), complete: !partial, freshness: 'provider', capabilities: { live: 'confirmed' } };
  }

  async function getRecording(scope = {}) {
    const runtime = await runtimeFor(scope);
    let response;
    try {
      response = await request(runtime, 'stats/call-record', { generalCallID: scope.callId });
    } catch (error) {
      if (error.details?.providerCode !== NO_RECORDING_CODE) throw error;
      throw new BinotelCapabilityError('BINOTEL_RECORDING_NOT_FOUND', 'Binotel has no recording for this call', {}, 404);
    }
    if (!/^https:\/\//i.test(String(response.url || ''))) {
      throw new BinotelCapabilityError('BINOTEL_PROVIDER_RESPONSE_MALFORMED', 'Binotel recording link is malformed', {}, 502);
    }
    return { url: String(response.url) };
  }

  // Cheapest read-only request that proves the key and secret are accepted.
  async function verifyCredentials(scope = {}) {
    const runtime = await runtimeFor(scope);
    callRows(await request(runtime, 'stats/online-calls'));
    return true;
  }

  return Object.freeze({
    listCalls,
    listCallsByAgent: listCalls,
    listCallsByNumber,
    listLostCalls: listCalls,
    listLiveCalls,
    getRecording,
    verifyCredentials,
  });
}

module.exports = { BinotelCapabilityError, binotelCallToCanonical, createBinotelClient };
