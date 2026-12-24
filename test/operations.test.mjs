import assert from 'node:assert/strict';
import test from 'node:test';
import { catalog, prepareOperation } from '../lib/operations.mjs';

test('catalog contains every documented operation with distinct native names', () => {
  assert.equal(catalog.length, 177);
  assert.deepEqual(catalog.reduce((counts, operation) => {
    counts[operation.method] = (counts[operation.method] || 0) + 1;
    return counts;
  }, {}), { GET: 112, POST: 23, PUT: 22, DELETE: 20 });
  assert.equal(new Set(catalog.map(operation => operation.name)).size, catalog.length);
  for (const operation of catalog) {
    assert.match(operation.name, /^minimax_si_[a-z0-9]+(?:_[a-z0-9]+)*$/);
    assert.ok(operation.name.length <= 64);
    assert.match(operation.route, /^\/api\//);
    assert.equal(operation.parameters.type, 'object');
    assert.equal(operation.parameters.additionalProperties, false);
    assert.equal(operation.safety.network, true);
  }
});

test('organisation routes require positive integer IDs and encode path data', () => {
  const operation = catalog.find(item => item.route === '/api/orgs/{organisationId}/customers/{customerId}/contacts');
  assert.ok(operation);
  assert.throws(() => prepareOperation(operation, { organisationId: 0, customerId: 2 }), /positive integer/);
  assert.throws(() => prepareOperation(operation, { organisationId: 1 }), /customerId is required/);

  const byCode = catalog.find(item => item.route === '/api/orgs/{organisationId}/accounts/code({code})');
  const prepared = prepareOperation(byCode, { organisationId: 7, code: 'ABC 123' });
  assert.equal(prepared.method, 'GET');
  assert.equal(prepared.path, '/api/orgs/7/accounts/code(ABC%20123)');
  assert.equal(prepared.body, undefined);
  assert.equal(prepared.mutation, false);
  assert.throws(() => prepareOperation(byCode, { organisationId: 7, code: '..' }), /unsafe path/);
  assert.throws(() => prepareOperation(byCode, { organisationId: 7, code: 'a/b' }), /unsafe path/);
});

test('query parameters are allowlisted and encoded without network access', () => {
  const operation = catalog.find(item => item.route === '/api/orgs/{organisationId}/vatrates');
  const prepared = prepareOperation(operation, { organisationId: 4, date: '2024-01-01&x=bad', countryID: 705 });
  assert.equal(prepared.path, '/api/orgs/4/vatrates?date=2024-01-01%26x%3Dbad&countryID=705');
  assert.throws(() => prepareOperation(operation, { organisationId: 4, arbitrary: 'nope' }), /unknown parameter/);
});

test('mutations expose approval metadata and require documented JSON bodies', () => {
  const operation = catalog.find(item => item.method === 'POST' && item.bodySchema);
  const params = Object.fromEntries(operation.pathParams.map(name => [name, 3]));
  params.body = { Name: 'local-test-only' };
  const prepared = prepareOperation(operation, params);
  assert.equal(prepared.method, 'POST');
  assert.deepEqual(prepared.body, { Name: 'local-test-only' });
  assert.equal(prepared.mutation, true);
  assert.equal(prepared.safety.requiresApproval, true);
  assert.equal(prepared.safety.contentType, 'application/json');
  assert.throws(() => prepareOperation(operation, { ...params, body: undefined }), /body must be a JSON object/);
});

test('documented JSON array bodies remain supported and cloned metadata cannot reroute', () => {
  const operation = catalog.find(item => item.bodySchema?.type === 'array');
  assert.ok(operation);
  const params = Object.fromEntries(operation.pathParams.map(name => [name, 2]));
  params.body = [{ FileName: 'local-test-only', Content: 'dGVzdA==' }];
  const prepared = prepareOperation({ ...operation, route: '/not-the-catalog-route' }, params);
  assert.equal(prepared.path, operation.route.replace('{organisationId}', '2').replace('{inboxId}', '2'));
  assert.deepEqual(prepared.body, params.body);
  assert.equal(prepared.safety.contentType, 'application/json');
});

test('provider-portable tool schemas inline request models and accept documented zero indexes', () => {
  const inbox = catalog.find(o => o.name === 'minimax_si_create_inbox_item');
  assert.equal(inbox.parameters.properties.body.type, 'object');
  assert.equal(inbox.parameters.properties.body.properties.Attachments.type, 'array');
  assert.doesNotMatch(JSON.stringify(catalog.map(o => o.parameters)), /"\$ref"/);
  const o = catalog.find(x => x.route === '/api/orgs/allOrgs');
  assert.ok(o);
  assert.match(prepareOperation(o, { startRowIndex: 0, endRowIndex: 50, searchString: 'Zavod' }).path, /startRowIndex=0/);
});

test('organisation discovery uses current-user endpoint without pagination arguments', () => {
  const operation = catalog.find(x => x.name === 'minimax_si_list_organisations');
  assert.ok(operation);
  assert.equal(operation.route, '/api/currentuser/orgs');
  assert.deepEqual(prepareOperation(operation, {}).path, '/api/currentuser/orgs');
  assert.throws(() => prepareOperation(operation, { startRowIndex: 0 }), /unknown parameter/);
});
