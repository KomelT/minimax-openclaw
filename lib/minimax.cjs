'use strict';

const TOKEN_URL = 'https://moj.minimax.si/si/aut/oauth20/token';
const API_BASE_URL = 'https://moj.minimax.si/SI/API';
const SCOPE = 'minimax.si';
const REQUIRED = ['clientId', 'clientSecret', 'username', 'password'];

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_JSON_REQUEST_BYTES = 15 * 1024 * 1024;

class MinimaxError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

function redact(text, context = {}) {
  let output = String(text);
  const values = [...REQUIRED.map((key) => context[key]), context.accessToken]
    .filter((value) => typeof value === 'string' && value.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const value of values) {
    output = output.split(value).join('[REDACTED]');
    const escaped = JSON.stringify(value).slice(1, -1);
    if (escaped !== value) output = output.split(escaped).join('[REDACTED]');
  }
  return output
    .replace(/(\bAuthorization\s*[:=]\s*)(?:Bearer\s+)?[^\r\n,;}]+/gi, '$1[REDACTED]')
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+\/-]+=*/gi, '$1[REDACTED]')
    .replace(/([?&](?:access_token|refresh_token|token|client_secret|password|passwd|api_key|apikey|authorization)=)[^&#\s]*/gi, '$1[REDACTED]')
    .replace(/(["']?(?:access_token|refresh_token|token|client_secret|password|passwd|api_key|apikey|authorization)["']?\s*:\s*["'])[^"']*/gi, '$1[REDACTED]');
}

function configStatus(prepared) {
  const missing = REQUIRED.filter((name) => typeof prepared?.[name] !== 'string' || !prepared[name]);
  return { configured: missing.length === 0, present: REQUIRED.filter((name) => !missing.includes(name)), missing, authenticationAttempted: false };
}

function loadConfig(prepared) {
  const status = configStatus(prepared);
  if (status.missing.length) throw new MinimaxError('MINIMAX_CREDENTIALS_MISSING', `Missing prepared Minimax credentials: ${status.missing.join(', ')}. Use minimax_si_config_status for setup.`);
  return {
    clientId: prepared.clientId,
    clientSecret: prepared.clientSecret,
    username: prepared.username,
    password: prepared.password,
    tokenUrl: TOKEN_URL,
    apiBaseUrl: API_BASE_URL,
    scope: SCOPE,
  };
}

async function readBounded(response, limit) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, length).toString('utf8');
      length += value.byteLength;
      if (length > limit) throw new MinimaxError('MINIMAX_RESPONSE_TOO_LARGE', 'Minimax returned more data than this tool can display. For lists, request a smaller page.');
      chunks.push(Buffer.from(value));
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function fetchOnce(url, options, { signal, limit = MAX_RESPONSE_BYTES, phase = 'read', assertCurrent } = {}) {
  const deadline = AbortSignal.timeout(30000);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    combined.throwIfAborted();
    assertCurrent?.();
    const response = await fetch(url, { ...options, redirect: 'manual', signal: combined });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new MinimaxError('MINIMAX_UNEXPECTED_REDIRECT', 'Minimax returned an unexpected redirect; it was not followed.', response.status);
    }
    const raw = await readBounded(response, limit);
    return { response, raw };
  } catch (error) {
    if (phase === 'write') {
      throw new MinimaxError('MINIMAX_WRITE_OUTCOME_UNKNOWN', 'The write could not be verified. Check Minimax before retrying; the request may already have taken effect.');
    }
    if (error instanceof MinimaxError) throw error;
    if (signal?.aborted) throw new MinimaxError('MINIMAX_CANCELLED', 'The Minimax request was cancelled.');
    if (deadline.aborted) throw new MinimaxError('MINIMAX_TIMEOUT', 'Minimax did not respond within the time limit.');
    throw new MinimaxError('MINIMAX_CONNECTION_FAILED', 'Could not reach the Minimax SI API.');
  }
}

async function acquireToken(config, options = {}) {
  const form = new URLSearchParams({
    client_id: config.clientId, client_secret: config.clientSecret,
    grant_type: 'password', username: config.username, password: config.password, scope: SCOPE,
  });
  const { response, raw } = await fetchOnce(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form,
  }, { ...options, limit: 64 * 1024, phase: 'auth' });
  let payload; try { payload = JSON.parse(raw); } catch { payload = null; }
  if (!response.ok || typeof payload?.access_token !== 'string' || !payload.access_token) {
    throw new MinimaxError('MINIMAX_AUTH_FAILED', `Minimax SI API authentication failed (HTTP ${response.status}). Verify the external application credentials; do not retry automatically.`, response.status);
  }
  return payload;
}

function resolveApiUrl(requested) {
  if (typeof requested !== 'string' || !requested.trim()) throw new Error('an API path is required');
  const base = new URL(API_BASE_URL);
  // Swagger routes include /api.  Join them to the documented /SI/API base
  // without treating the route as a replacement for the base path.
  const value = requested.trim();
  const candidate = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)
    ? new URL(value, base.origin)
    : new URL(`${base.pathname.replace(/\/+$/, '')}/${value.replace(/^\/+/, '')}`, base.origin);
  const basePath = base.pathname.replace(/\/+$/, '');
  const candidatePath = candidate.pathname.replace(/\/+$/, '');
  if (candidate.origin !== base.origin || !(candidatePath === basePath || candidatePath.startsWith(`${basePath}/`))) {
    throw new Error('API path must remain under the Minimax API base URL');
  }
  if (candidate.username || candidate.password || candidate.hash) throw new Error('API path must not contain credentials or a fragment');
  return candidate;
}

function parseBody(body) {
  if (body === undefined) return undefined;
  if (!body || typeof body !== 'object') throw new Error('body must be a JSON object or array');
  const serialized = JSON.stringify(body);
  if (typeof serialized !== 'string' || Buffer.byteLength(serialized) > MAX_JSON_REQUEST_BYTES) throw new Error('JSON request exceeds the supported size');
  return serialized;
}

function validateRequestInput(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('request input must be an object');
  const allowed = new Set(['method', 'path', 'body']);
  if (Object.keys(input).some((key) => !allowed.has(key))) throw new Error('request input contains an unknown field');
  const { method, path, body } = input;
  const upper = typeof method === 'string' ? method.toUpperCase() : '';
  if (!new Set(['GET', 'POST', 'PUT', 'DELETE']).has(upper)) throw new Error('method must be GET, POST, PUT, or DELETE');
  if (typeof path !== 'string' || !path.trim() || path.length > 2048) throw new Error('path must be a nonempty string of at most 2048 characters');
  if (upper === 'GET' && body !== undefined) throw new Error('GET does not accept a body');
  const url = resolveApiUrl(path);
  const serialized = parseBody(body);
  return { upper, url, serialized };
}

async function request(prepared, input = {}, options = {}) {
  // Everything below this line happens only after all caller-controlled
  // arguments have been validated, so invalid calls cannot authenticate.
  const { upper, url, serialized } = validateRequestInput(input);
  const config = loadConfig(prepared);
  if (upper !== 'GET' && typeof options.assertCurrent !== 'function') throw new MinimaxError('MINIMAX_APPROVAL_REQUIRED', 'No current approval was provided for this write.');
  const token = await acquireToken(config, options);
  const context = { ...config, accessToken: token.access_token };
  options.signal?.throwIfAborted();
  options.assertCurrent?.();
  const { response, raw } = await fetchOnce(url, {
    method: upper,
    headers: {
      authorization: `Bearer ${token.access_token}`,
      accept: 'application/json',
      ...(serialized === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: serialized,
  }, { ...options, phase: upper === 'GET' ? 'read' : 'write' });
  const safe = redact(raw, context);
  let data = safe;
  const contentType = redact(response.headers.get('content-type') || '', context);
  if (contentType.includes('json')) {
    try { data = JSON.parse(safe); } catch { /* retain sanitized text */ }
  }
  return {
    ok: response.ok,
    status: response.status,
    statusText: redact(response.statusText || '', context),
    location: redact(response.headers.get('location') || '', context) || null,
    data,
  };
}

async function authenticate(prepared, options = {}) {
  await acquireToken(loadConfig(prepared), options);
  return { ok: true, scope: SCOPE, authenticationAttempted: true };
}

module.exports = { configStatus, authenticate, request, validateRequestInput, MinimaxError };
