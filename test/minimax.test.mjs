import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import test from 'node:test';

const credentials = Object.freeze({ clientId: 'regression-client-id', clientSecret: 'regression-client-secret', username: 'regression-username', password: 'regression-password' });
let prepared = {};
let reads = [];
const globals = Symbol.for('minimax-test-sdk');
globalThis[globals] = {
  getPreparedPluginSecretInput(pluginId, path) {
    assert.equal(pluginId, 'minimax-si');
    reads.push(path);
    return Object.hasOwn(prepared, path) ? { value: prepared[path] } : {};
  },
  jsonResult(result) { return { content: [{ type: 'text', text: JSON.stringify(result) }], details: result }; },
};
const sdk = {
  'openclaw/plugin-sdk/plugin-entry': 'export const definePluginEntry = value => value;',
  'openclaw/plugin-sdk/secret-input-runtime': `export const getPreparedPluginSecretInput = globalThis[Symbol.for('minimax-test-sdk')].getPreparedPluginSecretInput;`,
  'openclaw/plugin-sdk/core': `export const jsonResult = globalThis[Symbol.for('minimax-test-sdk')].jsonResult;`,
};
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (Object.hasOwn(sdk, specifier)) return { url: `data:text/javascript,${encodeURIComponent(sdk[specifier])}`, shortCircuit: true };
  return next(specifier, context);
} });
let entry;
try { ({ default: entry } = await import('../index.mjs')); } finally { hooks.deregister(); }
const manifest = JSON.parse(await readFile(new URL('../openclaw.plugin.json', import.meta.url), 'utf8'));

const session = { sessionKey: 'agent:main:test', sessionId: 'generation', runId: 'run', assertInvocationCurrent() {} };
function toolsFor(pluginConfig = {}, hooks = {}, context = session) {
  const tools = {};
  entry.register({ pluginConfig, registerTool(tool, options) {
    if (tool.contextVersion === 2) {
      const built = tool.create(context);
      if (built) tools[options.name] = built;
    } else tools[tool.name] = tool;
  }, on(name, hook) { hooks[name] = hook; } });
  return tools;
}

const output = result => JSON.stringify(result);
const assertNoSecrets = text => {
  for (const secret of Object.values(credentials)) assert.ok(!text.includes(secret), 'credential value leaked');
  assert.ok(!text.includes('dummy-access-token'), 'access token leaked');
};

test('manifest accepts SecretRef objects only and declares each credential as a capability input', () => {
  const fields = Object.keys(credentials);
  assert.deepEqual(Object.keys(manifest.configSchema.properties).slice(0, fields.length), fields);
  assert.equal(manifest.configSchema.additionalProperties, false);
  for (const schema of fields.map(name => manifest.configSchema.properties[name])) {
    assert.equal(schema.type, 'object');
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, ['source', 'provider', 'id']);
    assert.ok(schema.properties.source.enum.includes('store'));
  }
  assert.deepEqual(manifest.configContracts.secretInputs.paths,
    fields.map(path => ({ path, expected: 'string', ownerKind: 'capability' })));
  assert.deepEqual(Object.keys(toolsFor()).sort(), [...manifest.contracts.tools].sort());
});

test('status checks prepared input only, not plaintext config or environment; no network', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected network call'); });
  const env = ['MINIMAX_CLIENT_ID', 'MINIMAX_CLIENT_SECRET', 'MINIMAX_USERNAME', 'MINIMAX_PASSWORD'];
  const saved = env.map(key => process.env[key]);
  const legacyPath = process.env.MINIMAX_ENV_FILE;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'minimax-ref-test-'));
  const legacyFile = path.join(directory, 'minimax.env');
  try {
    await writeFile(legacyFile, env.map((key, index) => `${key}=${Object.values(credentials)[index]}`).join('\n'), { mode: 0o600 });
    process.env.MINIMAX_ENV_FILE = legacyFile;
    env.forEach((key, index) => { process.env[key] = Object.values(credentials)[index]; });
    prepared = {};
    reads = [];
    const tools = toolsFor(credentials);
    const absent = output(await tools.minimax_si_config_status.execute('id', {}));
    for (const field of Object.keys(credentials)) assert.match(absent, new RegExp(field, 'i'));
    assert.deepEqual([...new Set(reads)].sort(), Object.keys(credentials).sort());
    assertNoSecrets(absent);
    prepared = credentials;
    const ready = output(await tools.minimax_si_config_status.execute('id', {}));
    assertNoSecrets(ready);
    assert.notEqual(ready, absent);
    assert.equal(fetch.mock.callCount(), 0);
  } finally {
    prepared = {};
    env.forEach((key, index) => { if (saved[index] === undefined) delete process.env[key]; else process.env[key] = saved[index]; });
    if (legacyPath === undefined) delete process.env.MINIMAX_ENV_FILE; else process.env.MINIMAX_ENV_FILE = legacyPath;
    await rm(directory, { recursive: true, force: true });
  }
});

test('live tools fail closed without prepared references or valid arguments', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected network call'); });
  const tools = toolsFor(credentials);
  prepared = {};
  try {
    await tools.minimax_si_auth_check.execute('id', {});
    await tools.minimax_si_list_organisations.execute('id', { startRowIndex: 0, endRowIndex: 100, searchString: '' });
    prepared = credentials;
    await tools.minimax_si_list_organisations.execute('id', { path: 'https://example.invalid/' });
    await tools.minimax_si_list_organisations.execute('id', { method: 'DELETE' });
    await tools.minimax_si_create_inbox_item.execute('id', { organisationId: 7, body: {}, confirmed: true });
    await tools.minimax_si_list_inbox.execute('id', { organisationId: 7 });
    await tools.minimax_si_auth_check.execute('id', { password: 'not-a-tool-parameter' });
    assert.equal(fetch.mock.callCount(), 0);
  } finally { prepared = {}; }
});

test('read uses prepared credentials only at the fixed OAuth endpoint and redacts the provider result', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: String(url), options });
    if (calls.length === 1) return Response.json({ access_token: 'dummy-access-token' });
    return Response.json({ value: credentials.password, nested: 'Bearer dummy-access-token', normal: 'visible' });
  });
  prepared = credentials;
  try {
    const result = await toolsFor({ allowAccountWideReads: true }).minimax_si_list_organisations.execute('id', {
      startRowIndex: 0, endRowIndex: 100, searchString: 'Podjetje',
    });
    assertNoSecrets(output(result));
    assert.match(output(result), /visible/);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://moj.minimax.si/si/aut/oauth20/token');
    assert.equal(calls[0].options.body.get('client_secret'), credentials.clientSecret);
    assert.equal(calls[0].options.body.get('password'), credentials.password);
    assert.equal(calls[0].options.body.get('scope'), 'minimax.si');
    assert.equal(calls[1].url, 'https://moj.minimax.si/si/api/orgs/allOrgs?startRowIndex=0&endRowIndex=100&searchString=Podjetje');
    assert.equal(calls[1].options.method, 'GET');
    assert.equal(calls[1].options.headers.authorization, 'Bearer dummy-access-token');
    assert.equal(calls[1].options.headers.accept, 'application/json');
    assert.equal(calls[0].options.redirect, 'manual');
    assert.equal(calls[1].options.redirect, 'manual');
  } finally { prepared = {}; }
});

test('authentication fails without retry and provider error details never disclose a token', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ error_description: credentials.password }, { status: 401 }));
  prepared = credentials;
  try {
    const result = await toolsFor().minimax_si_auth_check.execute('id', {});
    assertNoSecrets(output(result));
    assert.equal(fetch.mock.callCount(), 1);
  } finally { prepared = {}; }
});

test('approved inbox writes are sent once with an API Location receipt', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.headers.authorization) return new Response(null, {
      status: 201,
      headers: { location: 'https://moj.minimax.si/si/api/orgs/7/inbox/12?access_token=dummy-access-token' },
    });
    return Response.json({ access_token: 'dummy-access-token' });
  });
  prepared = credentials;
  try {
    const hooks = {};
    const tools = toolsFor({ writesEnabled: true, allowedOrganisationIds: [7] }, hooks);
    const name = 'minimax_si_create_inbox_item';
    const params = { organisationId: 7, body: { InboxType: 'Ostalo' } };
    const pending = await hooks.before_tool_call({ toolName: name, toolCallId: 'id', params }, session);
    assert.ok(pending.requireApproval);
    assert.equal(fetch.mock.callCount(), 0);
    assert.match(output(await tools[name].execute('id', params)), /MINIMAX_APPROVAL_REQUIRED/);
    pending.requireApproval.onResolution('allow-once');
    const result = await tools[name].execute('id', params);
    assert.equal(fetch.mock.callCount(), 2);
    assert.equal(fetch.mock.calls[1].arguments[1].method, 'POST');
    assert.match(output(result), /inbox\/12/);
    assertNoSecrets(output(result));
    assert.match(output(await tools[name].execute('id', params)), /MINIMAX_APPROVAL_REQUIRED/);
    assert.equal(fetch.mock.callCount(), 2);
  } finally { prepared = {}; }
});

test('native PDF tool uploads the exact approved bytes and returns an Inbox ID without booking', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'minimax-native-pdf-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pdfPath = path.join(dir, 'invoice.pdf');
  const original = Buffer.from('%PDF-1.6\nreviewed PDF only\n');
  await writeFile(pdfPath, original);
  const fetch = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (!opts.headers.authorization) return Response.json({ access_token: 'dummy-access-token' });
    assert.equal(String(url), 'https://moj.minimax.si/si/api/orgs/7/inbox');
    assert.equal(opts.method, 'POST');
    const body = JSON.parse(opts.body);
    assert.equal(body.InboxType, 'PR');
    assert.equal(body.Attachments[0].AttachmentData, original.toString('base64'));
    return new Response(null, { status: 201, headers: { location: '/si/api/orgs/7/inbox/42' } });
  });
  const name = 'minimax_si_upload_inbox_pdf';
  const params = { organisationId: 7, pdfPath, receivedInvoice: true };
  prepared = credentials;
  try {
    const hooks = {};
    const tools = toolsFor({ writesEnabled: true, allowedOrganisationIds: [7], attachmentRoots: [dir] }, hooks);
    const pending = await hooks.before_tool_call({ toolName: name, toolCallId: 'pdf', params }, session);
    assert.match(pending.requireApproval.description, /invoice.pdf/);
    assert.equal(fetch.mock.callCount(), 0);
    await writeFile(pdfPath, '%PDF-1.6\nchanged after review');
    pending.requireApproval.onResolution('allow-once');
    const result = await tools[name].execute('pdf', params);
    assert.equal(fetch.mock.callCount(), 2);
    assert.equal(result.structuredContent.inboxId, '42');
  } finally { prepared = {}; }
});

test('sandboxed preview and account-wide reads fail closed without external side effects', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected network call'); });
  const tools = toolsFor({ writesEnabled: true, allowedOrganisationIds: [7], attachmentRoots: ['/not-existing'] }, {}, { ...session, sandboxed: true });
  assert.equal(tools.minimax_si_upload_inbox_pdf, undefined);
  const preview = await tools.minimax_si_preview_change.execute('p', {
    operation: 'minimax_si_upload_inbox_pdf', arguments: { organisationId: 7, pdfPath: '/not-existing/file.pdf' },
  });
  assert.equal(preview.structuredContent.code, 'MINIMAX_PDF_HOST_ACCESS_REQUIRED');
  const allOrgs = await tools.minimax_si_get_orgs_all_orgs.execute('id', {});
  assert.equal(allOrgs.structuredContent.code, 'MINIMAX_ACCOUNT_WIDE_READ_DISABLED');
  assert.equal(fetch.mock.callCount(), 0);
});

test('organisation listing is account-wide default-deny and validates bounded queries before OAuth', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected network call'); });
  prepared = credentials;
  try {
    const tools = toolsFor();
    const params = { startRowIndex: 0, endRowIndex: 100, searchString: '' };
    const denied = await tools.minimax_si_list_organisations.execute('id', params);
    assert.equal(denied.structuredContent.code, 'MINIMAX_ACCOUNT_WIDE_READ_DISABLED');
    assert.equal(fetch.mock.callCount(), 0);

    const invalid = await toolsFor({ allowAccountWideReads: true }).minimax_si_list_organisations.execute('id', {
      startRowIndex: 0, endRowIndex: 101, searchString: '',
    });
    assert.equal(invalid.structuredContent.code, 'MINIMAX_INVALID_ARGUMENTS');
    assert.equal(fetch.mock.callCount(), 0);
  } finally { prepared = {}; }
});
