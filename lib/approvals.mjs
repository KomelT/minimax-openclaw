import { createHash } from 'node:crypto';

const APPROVAL_MS = 120_000;
const READY_MS = 15_000;
const MAX_PENDING = 8;

// Identity comes from the gateway and the tool factory, never tool parameters.
function identity({ sessionKey, sessionId, runId } = {}, toolName, toolCallId) {
  if (![sessionKey, runId, toolName, toolCallId].every(value => typeof value === 'string' && value.length)) return null;
  return JSON.stringify([sessionKey, sessionId ?? '', runId, toolName, toolCallId]);
}

function normalizedJson(value) {
  if (Array.isArray(value)) return value.map(normalizedJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalizedJson(value[key])]));
  }
  return value;
}

export function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(normalizedJson(value))).digest('hex');
}

const clean = value => String(value).replace(/[\p{Cc}\p{Cf}]/gu, ' ');

export function createWriteApprovals({ now = Date.now } = {}) {
  const pending = new Map();
  const forget = (key, record) => {
    clearTimeout(record.timer);
    if (pending.get(key) === record) pending.delete(key);
  };
  const schedule = (key, record, delay) => {
    clearTimeout(record.timer);
    record.timer = setTimeout(() => forget(key, record), delay);
    record.timer.unref();
  };
  const prune = time => {
    for (const [key, record] of pending) if (record.expiresAt <= time) forget(key, record);
  };

  function reserve(context, name, toolCallId, params, operation, label, preview) {
    const key = identity(context, name, toolCallId);
    if (!key || context.abortSignal?.aborted) throw new Error('INTERACTIVE_APPROVAL_REQUIRED');
    const time = now();
    prune(time);
    // Never let one pending call overwrite another call's approval or PDF bytes.
    if (pending.has(key) || pending.size >= MAX_PENDING) throw new Error('APPROVAL_BUSY');
    const request = structuredClone(operation);
    const record = { expiresAt: time + APPROVAL_MS, state: 'pending', params: fingerprint(params), request };
    pending.set(key, record);
    schedule(key, record, APPROVAL_MS);
    const target = clean(`${operation.method} ${operation.path}`).slice(0, 215);
    const digest = fingerprint(request);
    const evidence = clean(JSON.stringify(preview ?? operation.body ?? {}));
    const room = 510 - `\n${target}\nSHA-256: ${digest}\n`.length;
    const summary = evidence.length <= room ? evidence : `${evidence.slice(0, Math.max(0, room - 24))}… (skrajšan predogled)`;
    return {
      title: clean(label).slice(0, 80),
      description: `${target}\nSHA-256: ${digest}\n${summary}`,
      severity: operation.method === 'DELETE' ? 'critical' : 'warning',
      allowedDecisions: ['allow-once', 'deny'],
      timeoutMs: APPROVAL_MS,
      onResolution(decision) {
        if (pending.get(key) !== record) return;
        if (record.state !== 'pending') return;
        if (decision !== 'allow-once' || record.expiresAt <= now() || context.abortSignal?.aborted) {
          forget(key, record);
          return;
        }
        record.state = 'approved';
        record.expiresAt = now() + READY_MS;
        schedule(key, record, READY_MS);
      },
    };
  }

  function take(context, toolName, toolCallId, params) {
    const key = identity(context, toolName, toolCallId);
    const time = now();
    prune(time);
    const record = key && pending.get(key);
    if (!record || record.state !== 'approved') return null;
    // Consume on mismatch too; stale evidence must never unlock a later call.
    forget(key, record);
    if (record.params !== fingerprint(params)) return null;
    return record.request;
  }

  return { reserve, take };
}
