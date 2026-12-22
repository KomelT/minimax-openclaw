#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const readline = require('node:readline/promises');

const DEFAULT_ENV_FILE = path.join(os.homedir(), '.config', 'openclaw', 'secrets', 'minimax.env');
const TOKEN_URL = 'https://moj.minimax.si/si/aut/oauth20/token';
const API_BASE_URL = 'https://moj.minimax.si/si/api';
const SCOPE = 'minimax.si';
const REQUIRED = ['MINIMAX_CLIENT_ID', 'MINIMAX_CLIENT_SECRET', 'MINIMAX_USERNAME', 'MINIMAX_PASSWORD'];

const HELP = `Usage:
  minimax.cjs setup
  minimax.cjs config-status
  minimax.cjs token
  minimax.cjs request GET <relative-path>
  minimax.cjs request POST <relative-path> --data-file <file|-> --allow-write
  minimax.cjs request PUT <relative-path> --data-file <file|-> --allow-write
  minimax.cjs request DELETE <relative-path> [--data-file <file|->] --allow-write
  minimax.cjs --help

Credentials are read from the process environment or from:
  ~/.config/openclaw/secrets/minimax.env
Override that location only with the MINIMAX_ENV_FILE environment variable.

Safety:
  GET is the only method allowed without --allow-write.
  Secrets and access tokens are never printed or accepted as arguments.
  The SI token URL, API base URL, and OAuth scope are fixed and cannot be overridden.
  Authentication is attempted once and is never retried automatically.
`;

function fail(message, code = 1) {
  process.stderr.write(`Error: ${message}\n`);
  process.exit(code);
}

function parseEnvFile(text, fileName) {
  const values = {};
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index].trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) throw new Error(`invalid environment syntax in ${fileName}:${index + 1}`);
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') {
        value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r')
          .replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
    } else {
      const comment = value.search(/\s+#/);
      if (comment >= 0) value = value.slice(0, comment).trimEnd();
    }
    values[match[1]] = value;
  }
  return values;
}

function readProtectedEnv(fileName, required) {
  let fd;
  try {
    const noFollow = fs.constants.O_NOFOLLOW || 0;
    fd = fs.openSync(fileName, fs.constants.O_RDONLY | noFollow);
  } catch (error) {
    if (error.code === 'ENOENT' && !required) return {};
    if (error.code === 'ENOENT') throw new Error(`secret file not found: ${fileName}`);
    if (error.code === 'ELOOP') throw new Error(`refusing symbolic-link secret file: ${fileName}`);
    throw error;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error(`secret path is not a regular file: ${fileName}`);
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
      throw new Error(`secret file is not owned by the current user: ${fileName}`);
    }
    if ((stat.mode & 0o077) !== 0) {
      throw new Error(`secret file permissions are too open; run: chmod 600 ${fileName}`);
    }
    return parseEnvFile(fs.readFileSync(fd, 'utf8'), fileName);
  } finally {
    fs.closeSync(fd);
  }
}

function validateHttpsUrl(value, name) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`${name} must be a valid URL`); }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error(`${name} must be an HTTPS URL without embedded credentials`);
  }
  return url;
}

function inspectConfig(environment = process.env, requireCustomFile = true) {
  const customFile = environment.MINIMAX_ENV_FILE;
  const fileName = customFile ? path.resolve(customFile) : DEFAULT_ENV_FILE;
  const processValues = Object.fromEntries(
    REQUIRED.filter((key) => environment[key] !== undefined).map((key) => [key, environment[key]]),
  );
  const environmentHasCredentials = REQUIRED.every((key) => processValues[key]);
  const fileValues = (environmentHasCredentials && !customFile)
    ? {}
    : readProtectedEnv(fileName, Boolean(customFile) && requireCustomFile);
  const fromFile = Object.fromEntries(
    REQUIRED.filter((key) => fileValues[key] !== undefined).map((key) => [key, fileValues[key]]),
  );
  const config = { ...fromFile, ...processValues };
  const missing = REQUIRED.filter((key) => !config[key]);
  const sources = Object.fromEntries(REQUIRED.filter((key) => config[key]).map((key) => [key,
    Object.hasOwn(processValues, key) ? 'environment' : 'protected-file',
  ]));
  return { config, missing, sources, fileName };
}

function loadConfig(environment = process.env) {
  const { config, missing, fileName } = inspectConfig(environment);
  if (missing.length) {
    throw new Error(`missing configuration: ${missing.join(', ')}. Run minimax.cjs setup in your own terminal or edit ${fileName} with mode 600`);
  }
  config.tokenUrl = TOKEN_URL;
  config.apiBaseUrl = API_BASE_URL;
  config.scope = SCOPE;
  return config;
}

function writeNewSecretFile(fileName, values) {
  const parent = path.dirname(fileName);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(parent);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
    throw new Error('the secret directory must be owned by the current user, private (mode 700), and not a symlink');
  }
  const text = REQUIRED.map((key) => {
    const value = values[key];
    if (typeof value !== 'string' || !value.trim() || /[\r\n\0]/.test(value)) {
      throw new Error(`${key} must have a nonempty single-line value`);
    }
    // This is the helper's env-file format, deliberately not sourced by a shell.
    return `${key}='${value}'`;
  }).join('\n') + '\n';
  const staging = fs.mkdtempSync(path.join(parent, '.minimax-setup-'));
  try {
    const staged = path.join(staging, 'credentials');
    fs.writeFileSync(staged, text, { flag: 'wx', mode: 0o600 });
    try { fs.linkSync(staged, fileName); }
    catch (error) {
      if (error.code === 'EEXIST') throw new Error('the secret file already exists; edit it privately instead of overwriting it');
      throw error;
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function setup() {
  if (!process.stdin.isTTY || !process.stderr.isTTY || typeof process.getuid !== 'function') {
    throw new Error('setup requires your own POSIX terminal (not chat, a pipe, or a background process)');
  }
  const fileName = process.env.MINIMAX_ENV_FILE ? path.resolve(process.env.MINIMAX_ENV_FILE) : DEFAULT_ENV_FILE;
  try {
    fs.lstatSync(fileName);
    throw new Error('the secret file already exists; edit it privately to change credentials');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const terminal = (...args) => spawnSync('stty', args, { stdio: [process.stdin, 'pipe', 'ignore'], encoding: 'utf8' });
  const previous = terminal('-g');
  if (previous.status !== 0 || !previous.stdout?.trim()) throw new Error('cannot read terminal settings; no credentials were requested');
  const restore = () => terminal(previous.stdout.trim());
  process.once('exit', restore);
  const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
  const interrupt = Object.fromEntries(Object.entries(signals).map(([signal, code]) => [signal, () => process.exit(code)]));
  for (const [signal, handler] of Object.entries(interrupt)) process.once(signal, handler);
  let input;
  try {
    if (terminal('-echo').status !== 0) throw new Error('cannot disable terminal echo; no credentials were requested');
    input = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: false });
    const closed = new AbortController();
    input.once('close', () => closed.abort());
    const values = {};
    for (const key of REQUIRED) {
      try { values[key] = await input.question(`${key} (hidden): `, { signal: closed.signal }); }
      catch (error) {
        if (closed.signal.aborted) throw new Error('setup cancelled: terminal input closed');
        throw error;
      }
      process.stderr.write('\n');
      if (!values[key].trim()) throw new Error('setup cancelled: empty input');
    }
    writeNewSecretFile(fileName, values);
    process.stdout.write(`Saved credentials to ${fileName} (mode 600). No authentication attempted.\n`);
  } finally {
    input?.close();
    restore();
    process.removeListener('exit', restore);
    for (const [signal, handler] of Object.entries(interrupt)) process.removeListener(signal, handler);
  }
}

function redact(text, context = {}) {
  let output = String(text);
  const exactSecrets = [
    ...REQUIRED.map((key) => context[key]),
    context.accessToken,
  ].filter((value) => typeof value === 'string' && value.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const value of exactSecrets) output = output.split(value).join('[REDACTED]');
  return output
    .replace(/(\bAuthorization\s*[:=]\s*)(?:Bearer\s+)?[^\r\n,;}]+/gi, '$1[REDACTED]')
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+\/-]+=*/gi, '$1[REDACTED]')
    .replace(/([?&](?:access_token|refresh_token|token|client_secret|password|passwd|api_key|apikey|authorization)=)[^&#\s]*/gi, '$1[REDACTED]')
    .replace(/(["']?(?:access_token|refresh_token|token|client_secret|password|passwd|api_key|apikey|authorization)["']?\s*:\s*["'])[^"']*/gi, '$1[REDACTED]');
}

async function fetchOnce(url, options, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, redirect: 'manual', signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function acquireToken(config) {
  process.stderr.write('Authenticating once; repeated wrong passwords can lock the Minimax external application.\n');
  const form = new URLSearchParams({
    client_id: config.MINIMAX_CLIENT_ID,
    client_secret: config.MINIMAX_CLIENT_SECRET,
    grant_type: 'password',
    username: config.MINIMAX_USERNAME,
    password: config.MINIMAX_PASSWORD,
    scope: SCOPE,
  });
  const response = await fetchOnce(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form,
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error(`token endpoint redirected (HTTP ${response.status}); refusing redirect`);
  }
  const raw = await response.text();
  let payload;
  try { payload = JSON.parse(raw); } catch { payload = null; }
  if (!response.ok || !payload?.access_token) {
    const detail = payload?.error_description || payload?.error || `HTTP ${response.status}`;
    throw new Error(`authentication failed: ${redact(detail, config)}. Stop and verify credentials before another attempt`);
  }
  return payload;
}

function resolveApiUrl(config, requested) {
  if (!requested) throw new Error('an API path is required');
  const base = new URL(API_BASE_URL);
  const basePath = base.pathname.replace(/\/+$/, '');
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(requested)
    ? validateHttpsUrl(requested, 'API URL')
    : new URL(requested.replace(/^\/+/, ''), `${base.origin}${basePath}/`);
  const candidatePath = candidate.pathname.replace(/\/+$/, '');
  if (candidate.origin !== base.origin || !(candidatePath === basePath || candidatePath.startsWith(`${basePath}/`))) {
    throw new Error('API URL must remain under the configured Minimax API base URL');
  }
  if (candidate.username || candidate.password || candidate.hash) {
    throw new Error('API URL must not contain credentials or a fragment');
  }
  return candidate;
}

function parseRequestArgs(args) {
  if (args.length < 2) throw new Error('request requires METHOD and relative-path');
  const method = args[0].toUpperCase();
  if (!new Set(['GET', 'POST', 'PUT', 'DELETE']).has(method)) {
    throw new Error('method must be GET, POST, PUT, or DELETE');
  }
  const requested = args[1];
  let dataFile;
  let allowWrite = false;
  for (let index = 2; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--allow-write') {
      allowWrite = true;
    } else if (arg === '--data-file') {
      index += 1;
      if (index >= args.length) throw new Error('--data-file requires a file path or -');
      dataFile = args[index];
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (method === 'GET' && allowWrite) throw new Error('--allow-write is not valid for GET');
  if (method === 'GET' && dataFile) throw new Error('GET does not accept --data-file');
  if (method !== 'GET' && !allowWrite) {
    throw new Error(`${method} is blocked by default; repeat with --allow-write only after explicit approval`);
  }
  if ((method === 'POST' || method === 'PUT') && !dataFile) {
    throw new Error(`${method} requires --data-file <file|->`);
  }
  return { method, requested, dataFile };
}

function readJsonBody(dataFile) {
  if (!dataFile) return undefined;
  const raw = dataFile === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(dataFile, 'utf8');
  try { JSON.parse(raw); } catch { throw new Error('request body is not valid JSON'); }
  return raw;
}

function printResponseBody(raw, contentType, context, output = process.stdout) {
  if (!raw) return;
  const safeRaw = redact(raw, context);
  if (contentType.includes('json')) {
    try {
      output.write(`${JSON.stringify(JSON.parse(safeRaw), null, 2)}\n`);
      return;
    } catch { /* print as text below */ }
  }
  output.write(safeRaw.endsWith('\n') ? safeRaw : `${safeRaw}\n`);
}

function printLocation(location, context, output = process.stderr) {
  if (location) output.write(`Location: ${redact(location, context)}\n`);
}

let activeConfig;

async function run() {
  const args = process.argv.slice(2);
  if (!args.length || args[0] === '--help' || args[0] === '-h' || args[0] === 'help') {
    process.stdout.write(HELP);
    return;
  }
  const command = args.shift();
  if (command === 'setup' || command === 'config-status') {
    if (args.length) throw new Error(`${command} takes no arguments`);
    if (command === 'setup') return setup();
    const { missing, sources } = inspectConfig(process.env, false);
    process.stdout.write(`${JSON.stringify({ configured: missing.length === 0, sources, missing, authenticationAttempted: false }, null, 2)}\n`);
    if (missing.length) process.exitCode = 2;
    return;
  }
  if (!['token', 'request'].includes(command)) throw new Error(`unknown command: ${command}`);
  if (command === 'token' && args.length) throw new Error('token takes no arguments');

  const request = command === 'request' ? parseRequestArgs(args) : null;
  const body = request ? readJsonBody(request.dataFile) : undefined;
  const config = loadConfig();
  activeConfig = config;
  const apiUrl = request ? resolveApiUrl(config, request.requested) : null;
  const token = await acquireToken(config);
  activeConfig.accessToken = token.access_token;

  if (command === 'token') {
    process.stdout.write(`${JSON.stringify({
      ok: true,
      token_type: token.token_type || 'Bearer',
      expires_in: token.expires_in ?? null,
      scope: SCOPE,
    }, null, 2)}\n`);
    return;
  }

  const headers = { authorization: `Bearer ${token.access_token}`, accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetchOnce(apiUrl, { method: request.method, headers, body });
  if (response.status >= 300 && response.status < 400) {
    throw new Error(`API redirected (HTTP ${response.status}); refusing to forward authorization`);
  }
  const raw = await response.text();
  process.stderr.write(`HTTP ${response.status} ${response.statusText}\n`);
  const location = response.headers.get('location');
  printLocation(location, activeConfig);
  printResponseBody(raw, response.headers.get('content-type') || '', activeConfig);
  if (!response.ok) process.exitCode = 2;
}

if (require.main === module) {
  run().catch((error) => {
    fail(redact(error?.message || error, activeConfig));
  });
}

module.exports = { API_BASE_URL, SCOPE, TOKEN_URL, loadConfig, printLocation, printResponseBody, redact, writeNewSecretFile };
