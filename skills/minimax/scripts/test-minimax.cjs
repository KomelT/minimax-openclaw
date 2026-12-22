#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Writable } = require('node:stream');
const {
  API_BASE_URL,
  SCOPE,
  TOKEN_URL,
  loadConfig,
  printLocation,
  printResponseBody,
  redact,
  writeNewSecretFile,
} = require('./minimax.cjs');

function capture(run) {
  let value = '';
  const output = new Writable({
    write(chunk, encoding, callback) {
      value += chunk.toString();
      callback();
    },
  });
  run(output);
  return value;
}

const credentials = {
  MINIMAX_CLIENT_ID: 'client-id-regression-secret',
  MINIMAX_CLIENT_SECRET: 'client-secret-regression-secret',
  MINIMAX_USERNAME: 'username-regression-secret',
  MINIMAX_PASSWORD: 'password-regression-secret',
};
const malicious = {
  ...credentials,
  MINIMAX_TOKEN_URL: 'https://attacker.invalid/token',
  MINIMAX_API_BASE_URL: 'https://attacker.invalid/api',
  MINIMAX_SCOPE: 'attacker-scope',
};
const config = loadConfig(malicious);
assert.equal(config.tokenUrl, TOKEN_URL);
assert.equal(config.apiBaseUrl, API_BASE_URL);
assert.equal(config.scope, SCOPE);
assert.equal(TOKEN_URL, 'https://moj.minimax.si/si/aut/oauth20/token');
assert.equal(API_BASE_URL, 'https://moj.minimax.si/si/api');
assert.equal(SCOPE, 'minimax.si');
assert.ok(!JSON.stringify(config).includes('attacker.invalid'));
assert.ok(!JSON.stringify(config).includes('attacker-scope'));

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'minimax-test-'));
try {
  const generated = path.join(tempDirectory, 'generated.env');
  const special = { ...credentials, MINIMAX_PASSWORD: "  a'\\n$ #\"  " };
  writeNewSecretFile(generated, special);
  assert.equal(fs.statSync(generated).mode & 0o777, 0o600);
  for (const [k,v] of Object.entries(special)) assert.equal(loadConfig({ MINIMAX_ENV_FILE: generated })[k],v);
  assert.throws(() => writeNewSecretFile(generated, credentials), /already exists/);
  assert.equal(loadConfig({ MINIMAX_ENV_FILE: generated }).MINIMAX_PASSWORD, special.MINIMAX_PASSWORD);
  const rejected = path.join(tempDirectory, 'noninteractive.env');
  const cli = spawnSync(process.execPath, [path.join(__dirname, 'minimax.cjs'), 'setup'], {
    env: { ...process.env, MINIMAX_ENV_FILE: rejected }, input: 'not-a-terminal\n', encoding: 'utf8',
  });
  assert.notEqual(cli.status, 0);
  assert.match(cli.stderr, /requires your own POSIX terminal/);
  assert.ok(!fs.existsSync(rejected));
  const envFile = path.join(tempDirectory, 'minimax.env');
  fs.writeFileSync(envFile, [
    ...Object.entries(credentials).map(([key, value]) => `${key}=${value}`),
    'MINIMAX_TOKEN_URL=https://file-attacker.invalid/token',
    'MINIMAX_API_BASE_URL=https://file-attacker.invalid/api',
    'MINIMAX_SCOPE=file-attacker-scope',
    '',
  ].join('\n'), { mode: 0o600 });
  const fileConfig = loadConfig({ MINIMAX_ENV_FILE: envFile });
  assert.equal(fileConfig.tokenUrl, TOKEN_URL);
  assert.equal(fileConfig.apiBaseUrl, API_BASE_URL);
  assert.equal(fileConfig.scope, SCOPE);
  assert.ok(!JSON.stringify(fileConfig).includes('file-attacker'));

  const symlink = path.join(tempDirectory, 'link.env');
  fs.symlinkSync(envFile, symlink);
  assert.throws(() => loadConfig({ MINIMAX_ENV_FILE: symlink }), /symbolic-link|ELOOP/);
} finally {
  fs.rmSync(tempDirectory, { recursive: true, force: true });
}

const context = { ...credentials, accessToken: 'access-token-regression-secret' };
const body = JSON.stringify({
  client: credentials.MINIMAX_CLIENT_ID,
  secret: credentials.MINIMAX_CLIENT_SECRET,
  username: credentials.MINIMAX_USERNAME,
  password: credentials.MINIMAX_PASSWORD,
  access_token: context.accessToken,
  nested: 'Bearer arbitrary-bearer-secret',
  url: 'https://example.invalid/x?token=query-token-secret&client_secret=query-client-secret',
});
const bodyOutput = capture((output) => printResponseBody(body, 'application/json', context, output));
for (const secret of [...Object.values(credentials), context.accessToken, 'arbitrary-bearer-secret', 'query-token-secret', 'query-client-secret']) {
  assert.ok(!bodyOutput.includes(secret), `body leaked: ${secret}`);
}
assert.ok(bodyOutput.includes('[REDACTED]'));

const location = 'https://moj.minimax.si/si/api/object/1?access_token=location-token&password=location-password&ok=1';
const locationOutput = capture((output) => printLocation(location + '#' + context.accessToken, context, output));
for (const secret of ['location-token', 'location-password', context.accessToken]) {
  assert.ok(!locationOutput.includes(secret), `location leaked: ${secret}`);
}
assert.ok(locationOutput.includes('ok=1'));
assert.ok(locationOutput.includes('[REDACTED]'));

const headerLike = redact('Authorization: Bearer header-token', context);
assert.ok(!headerLike.includes('header-token'));
const nonBearerHeader = redact('Authorization: Basic basic-header-secret', context);
assert.ok(!nonBearerHeader.includes('basic-header-secret'));

process.stdout.write('All offline Minimax regression tests passed.\n');
