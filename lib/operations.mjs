/**
 * Generated, bounded Minimax SI operation catalog.
 * Source: https://moj.minimax.si/SI/API/swagger/docs/v1 (Swagger 2.0).
 * This module is deliberately data-only: it never performs network I/O.
 */
import data from './operations-data.json' with { type: 'json' };

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function copySchema(schema) {
  return schema && typeof schema === 'object' ? structuredClone(schema) : undefined;
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function operationSchema(operation) {
  const schema = copySchema(operation.parameters) || {
    type: 'object', additionalProperties: false, properties: {}, required: [],
  };
  // IDs in routes, especially organisationId, must never be zero, negative,
  // fractional, or coerced from an arbitrary path fragment.
  for (const name of operation.pathParams || []) {
    if (schema.properties?.[name]?.type === 'integer') {
      schema.properties[name] = { ...schema.properties[name], minimum: 1 };
    }
  }
  return schema;
}

function makeCatalogItem(raw) {
  const pathParams = [...(raw.pathParams || [])];
  const queryParams = [...(raw.queryParams || [])];
  const mutation = raw.mutation === true;
  return deepFreeze({
    name: raw.name,
    method: raw.method,
    route: raw.route,
    description: raw.description,
    parameters: operationSchema(raw),
    pathParams,
    queryParams,
    bodySchema: copySchema(raw.bodySchema),
    responseSchema: copySchema(raw.responseSchema),
    consumes: [...(raw.consumes || [])],
    produces: [...(raw.produces || [])],
    // Safe, non-secret metadata for the parent approval/gating layer.
    mutation,
    safety: {
      classification: mutation ? (raw.method === 'DELETE' ? 'destructive' : 'mutation') : 'read',
      requiresApproval: mutation,
      destructive: raw.method === 'DELETE',
      network: true,
      contentType: raw.bodySchema ? 'application/json' : null,
    },
  });
}

const items = data.operations.map(makeCatalogItem);
const byName = new Map(items.map(item => [item.name, item]));
if (byName.size !== items.length) throw new Error('Minimax operation catalog contains duplicate names');

/** A bounded list of every HTTP operation documented by the pinned Swagger export. */
export const catalog = Object.freeze(items);
export const operations = catalog;
export const operationCatalog = catalog;
export const catalogSource = data.source;

function rejectUnknown(params, operation) {
  const allowed = new Set(Object.keys(operation.parameters.properties));
  for (const key of Object.keys(params)) if (!allowed.has(key)) throw new TypeError(`unknown parameter: ${key}`);
}

function scalar(value, name, schema, { path = false } = {}) {
  if (value === undefined || value === null || (typeof value === 'string' && value.length === 0)) {
    throw new TypeError(`${name} is required`);
  }
  if (schema?.type === 'integer') {
    if (!Number.isSafeInteger(value) || (path && value < 1)) throw new TypeError(`${name} must be ${path ? 'a positive integer' : 'an integer'}`);
    if (typeof schema.minimum === 'number' && value < schema.minimum || typeof schema.maximum === 'number' && value > schema.maximum) {
      throw new TypeError(`${name} is outside the documented range`);
    }
    return String(value);
  }
  if (schema?.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) {
    throw new TypeError(`${name} must be a number`);
  }
  if (schema?.type === 'boolean' && typeof value !== 'boolean') throw new TypeError(`${name} must be boolean`);
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    throw new TypeError(`${name} must be scalar`);
  }
  const result = String(value);
  if (result.length > 2048) throw new TypeError(`${name} is too long`);
  if (path && typeof value === 'string' &&
      (value === '.' || value === '..' || /[%/\\\u0000-\u001f\u007f]/.test(value))) {
    throw new TypeError(`${name} contains unsafe path characters`);
  }
  // encodeURIComponent makes slash, dot-dot, query delimiters and backslashes data.
  return path ? encodeURIComponent(result) : result;
}

function prepare(operation, input = {}) {
  // Never trust a caller-provided/cloned catalog object for routing metadata.
  // The name is only a lookup key into the immutable in-module catalog.
  const definition = typeof operation === 'string' ? byName.get(operation) : byName.get(operation?.name);
  if (!definition) throw new TypeError('unknown Minimax operation');
  operation = definition;
  if (!isRecord(input)) throw new TypeError('operation parameters must be an object');
  rejectUnknown(input, operation);

  let route = operation.route;
  for (const name of operation.pathParams) {
    const schema = operation.parameters.properties[name];
    if (!Object.hasOwn(input, name)) throw new TypeError(`${name} is required`);
    route = route.replace(`{${name}}`, scalar(input[name], name, schema, { path: true }));
  }
  const query = [];
  for (const name of operation.queryParams) {
    if (input[name] === undefined) {
      if (operation.parameters.required.includes(name)) throw new TypeError(`${name} is required`);
      continue;
    }
    const schema = operation.parameters.properties[name];
    query.push(`${encodeURIComponent(name)}=${encodeURIComponent(scalar(input[name], name, schema))}`);
  }
  if (query.length) route += `?${query.join('&')}`;

  let body;
  if (operation.bodySchema) {
    const bodyAllowed = operation.bodySchema.type === 'array'
      ? Array.isArray(input.body)
      : isRecord(input.body);
    if (!bodyAllowed) throw new TypeError(`body must be a JSON ${operation.bodySchema.type === 'array' ? 'array' : 'object'}`);
    try { body = structuredClone(input.body); JSON.stringify(body); } catch { throw new TypeError('body must be JSON serializable'); }
  } else if (Object.hasOwn(input, 'body')) {
    throw new TypeError(`${operation.method} does not accept a body`);
  }
  return {
    method: operation.method,
    path: route,
    body,
    operationName: operation.name,
    description: operation.description,
    mutation: operation.mutation,
    safety: operation.safety,
  };
}

/** Resolve only a catalog item; callers cannot supply an arbitrary URL or method. */
export function prepareOperation(operationOrName, params = {}) {
  const operation = typeof operationOrName === 'string' ? byName.get(operationOrName) : operationOrName;
  return prepare(operation, params);
}

export function getOperation(name) { return byName.get(name); }
