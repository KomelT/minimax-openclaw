import { createRequire } from 'node:module';
import path from 'node:path';
import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';
import { getPreparedPluginSecretInput } from 'openclaw/plugin-sdk/secret-input-runtime';
import { catalog, prepareOperation } from './lib/operations.mjs';
import { schema as pdfSchema, prepare as prepareInboxPdf } from './lib/inbox-pdf.mjs';
import { createWriteApprovals, fingerprint } from './lib/approvals.mjs';

const require = createRequire(import.meta.url);
const core = require('./lib/minimax.cjs');
const SECRET_NAMES = ['clientId', 'clientSecret', 'username', 'password'];
const PDF = 'minimax_si_upload_inbox_pdf';
const PDF_LIMIT = 10 * 1024 * 1024;
const ACCOUNT_WIDE_READS = new Set(['/api/orgs/allOrgs', '/api/currentuser/profile', '/api/payrollsettings/{payrollSettingCode}']);
const EMPTY = { type: 'object', additionalProperties: false, properties: {} };
const PDF_OPERATION = {
  name: PDF, mutation: true, method: 'POST', route: '/api/orgs/{organisationId}/inbox', parameters: pdfSchema,
  description: 'Naloži lokalni PDF neposredno v Minimax Nabiralnik (inbox) kot vhodni dokument. Use for “naloži PDF v Nabiralnik”. No browser, email, bookkeeping, received-invoice creation, or provider approval. The Gateway asks for one-time approval.',
};
const operations = [...catalog, PDF_OPERATION];
const byName = new Map(operations.map(operation => [operation.name, operation]));
const schema = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });

function preparedInputs() {
  const values = {};
  for (const name of SECRET_NAMES) {
    try {
      const input = getPreparedPluginSecretInput('minimax-si', name);
      if (typeof input?.value === 'string' && input.value) values[name] = input.value;
    } catch { /* Treat unavailable SecretRefs as missing, not as provider errors. */ }
  }
  return values;
}

function output(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
}
function fail(code, message) { throw new core.MinimaxError(code, message); }
function failure(error) {
  return output(error instanceof core.MinimaxError
    ? { ok: false, code: error.code, error: error.message, ...(error.status ? { status: error.status } : {}) }
    : { ok: false, code: 'MINIMAX_OPERATION_FAILED', error: 'Minimax SI operation failed before verification. Do not retry an uncertain write.' });
}
function inputOnly(params, keys) {
  if (!params || typeof params !== 'object' || Array.isArray(params) || Object.keys(params).some(key => !keys.includes(key))) {
    fail('MINIMAX_INVALID_ARGUMENTS', 'Tool arguments do not match the documented operation.');
  }
  return params;
}
const safeId = value => (typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) || typeof value === 'number') &&
  Number.isSafeInteger(Number(value)) && Number(value) > 0 ? String(Number(value)) : null;
const ORGANISATION_LIST = 'minimax_si_list_organisations';
const ORGANISATION_LIST_MAX_PAGE = 100;
const ORGANISATION_LIST_MAX_INDEX = 10000;
function validateOrganisationListParams(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)
      || !Number.isSafeInteger(params.startRowIndex) || !Number.isSafeInteger(params.endRowIndex)
      || params.startRowIndex < 0 || params.endRowIndex < 1
      || params.startRowIndex > ORGANISATION_LIST_MAX_INDEX
      || params.endRowIndex > ORGANISATION_LIST_MAX_INDEX
      || params.endRowIndex <= params.startRowIndex
      || params.endRowIndex - params.startRowIndex > ORGANISATION_LIST_MAX_PAGE
      || typeof params.searchString !== 'string' || params.searchString.length > 120) {
    fail('MINIMAX_INVALID_ARGUMENTS', 'Use integer startRowIndex/endRowIndex for a page of at most 100 rows and a searchString of at most 120 characters.');
  }
  return params;
}

function settings(config = {}) {
  return {
    writesEnabled: config.writesEnabled === true,
    allowAccountWideReads: config.allowAccountWideReads === true,
    orgs: new Set(Array.isArray(config.allowedOrganisationIds) ? config.allowedOrganisationIds.map(safeId).filter(Boolean) : []),
    attachmentRoots: Array.isArray(config.attachmentRoots)
      ? config.attachmentRoots.filter(root => typeof root === 'string' && path.isAbsolute(root) && root !== path.parse(root).root).slice(0, 8)
      : [],
  };
}

function providerResult(result, operation) {
  if (result.ok) return result;
  const hints = {
    400: 'Minimax rejected the submitted fields.', 401: 'Minimax rejected the API credential.',
    403: 'Minimax denied this action for the configured API account or organisation.',
    404: 'Minimax did not find the requested record.', 409: 'The record changed or conflicts with an existing record; read it again before any new write.',
    429: 'Minimax rate limit reached. Do not retry automatically.',
  };
  return { ...result, code: `MINIMAX_HTTP_${result.status}`, error: hints[result.status]
    ?? (operation.method === 'GET' ? 'Minimax returned an error.' : 'Minimax did not confirm the write; verify before retrying.') };
}

function requestOnly(operation) {
  const { method, path: requestPath, body } = operation;
  return { method, path: requestPath, ...(body !== undefined ? { body } : {}) };
}

export default definePluginEntry({
  id: 'minimax-si', name: 'Minimax SI API',
  description: 'Official Minimax SI REST operations, PDF uploads to Nabiralnik, and Gateway-approved writes.',
  register(api) {
    const cfg = settings(api.pluginConfig);
    const approvals = createWriteApprovals();
    const registerRead = (name, description, parameters, execute, source = 'network') => api.registerTool({
      name, description, parameters, ...(source ? { resultContentSource: source } : {}),
      execute: async (_callId, params, signal) => {
        try { return output(await execute(params, signal)); }
        catch (error) { return failure(error); }
      },
    });

    function checkScope(operation, params) {
      if (ACCOUNT_WIDE_READS.has(operation.route) && !cfg.allowAccountWideReads) {
        fail('MINIMAX_ACCOUNT_WIDE_READ_DISABLED', 'A Gateway administrator must explicitly enable allowAccountWideReads for this account-wide endpoint.');
      }
      if ((operation === PDF_OPERATION || operation.pathParams?.includes('organisationId')) && !cfg.orgs.has(safeId(params?.organisationId))) {
        fail('MINIMAX_ORG_NOT_CONFIGURED', 'Select the exact organisation returned by minimax_si_list_organisations. An administrator must enable that ID in allowedOrganisationIds.');
      }
    }

    async function prepare(operation, params) {
      if (operation.name === ORGANISATION_LIST) validateOrganisationListParams(params);
      checkScope(operation, params);
      if (operation === PDF_OPERATION) {
        if (!cfg.attachmentRoots.length) fail('MINIMAX_ATTACHMENT_ROOTS_REQUIRED', 'An administrator must configure an allowed PDF staging directory in attachmentRoots.');
        let prepared;
        try {
          prepared = await prepareInboxPdf(params, { organisationId: params.organisationId, allowedDirectories: cfg.attachmentRoots, maxBytes: PDF_LIMIT });
        } catch (error) {
          if (error?.code === 'ENOENT') fail('MINIMAX_PDF_NOT_FOUND', 'The PDF or configured staging directory is missing on the Gateway host.');
          if (error?.code === 'EACCES' || error?.code === 'EPERM') fail('MINIMAX_PDF_ACCESS_DENIED', 'The Gateway could not read the PDF or staging directory.');
          fail('MINIMAX_INVALID_PDF', 'Use a readable local PDF up to 10 MiB in an approved staging directory, with a supported Nabiralnik category.');
        }
        const request = requestOnly(prepared);
        core.validateRequestInput(request);
        return { request, evidence: { ...prepared.metadata, description: request.body.Description ?? null } };
      }
      try {
        const request = requestOnly(prepareOperation(operation, params));
        core.validateRequestInput(request);
        return { request };
      } catch {
        fail('MINIMAX_INVALID_ARGUMENTS', 'Arguments do not match the documented Minimax operation or supported request size. Check its schema.');
      }
    }

    registerRead('minimax_si_config_status', 'Verifies local Minimax setup: SecretRefs, approved organisations, write mode and PDF-directory readiness. No network, secrets or files.', EMPTY, params => {
      inputOnly(params, []);
      return { ...core.configStatus(preparedInputs()), allowedOrganisationIds: [...cfg.orgs], writesEnabled: cfg.writesEnabled, accountWideReadsEnabled: cfg.allowAccountWideReads,
        pdfStagingConfigured: cfg.attachmentRoots.length > 0, gatewayApprovalHookAvailable: typeof api.on === 'function', interactiveApprovalRouteChecked: false };
    }, null);
    registerRead('minimax_si_auth_check', 'Make one live Minimax SI OAuth check. Does not verify organisation-specific access or expose the token.', EMPTY,
      (params, signal) => { inputOnly(params, []); return core.authenticate(preparedInputs(), { signal }); });

    registerRead('minimax_si_find_tools', 'Find documented Minimax accounting tools without calling Minimax. Search e.g. nabiralnik, račun, stranka, zaloga, warehouse. Then use the named tool, not a browser or raw HTTP.',
      schema({ query: { type: 'string', minLength: 1, maxLength: 120 } }, ['query']), params => {
        const { query } = inputOnly(params, ['query']);
        if (typeof query !== 'string' || !query.trim() || query.length > 120) fail('MINIMAX_INVALID_ARGUMENTS', 'Provide a search term.');
        const tokens = query.toLowerCase().trim().split(/\s+/).map(term => ({ nabiralnik: 'inbox', račun: 'invoice', računi: 'invoice', stranka: 'customer', zaloga: 'stock', skladišče: 'warehouse', organizacija: 'organisation' })[term] ?? term);
        const results = [...operations].reverse().filter(o => {
          const text = `${o.name} ${o.route} ${o.description}`.toLowerCase();
          return tokens.every(token => text.includes(token));
        }).slice(0, 20).map(o => ({ name: o.name, method: o.method, description: o.description, requiresApproval: o.mutation }));
        return { results, availableOperations: operations.length };
      }, null);

    api.registerTool({
      contextVersion: 2,
      create(context) {
        return {
          name: 'minimax_si_preview_change',
          description: 'Show an exact proposed Minimax change with its digest, without calling Minimax. Compare the digest with the approval card. A preview is not permission to write.',
          parameters: schema({ operation: { type: 'string' }, arguments: { type: 'object', additionalProperties: true } }, ['operation', 'arguments']),
          execute: async (_callId, params, signal) => {
            try {
              const selected = inputOnly(params, ['operation', 'arguments']);
              const operation = byName.get(selected.operation);
              if (!operation?.mutation) fail('MINIMAX_INVALID_ARGUMENTS', 'Select a documented Minimax write tool.');
              if (operation === PDF_OPERATION && context.sandboxed) fail('MINIMAX_PDF_HOST_ACCESS_REQUIRED', 'PDF preparation is not available from a sandboxed session. Use an approved Gateway staging directory and an authorized host session.');
              context.assertInvocationCurrent();
              signal?.throwIfAborted();
              const { request, evidence } = await prepare(operation, selected.arguments);
              context.assertInvocationCurrent();
              signal?.throwIfAborted();
              const json = JSON.stringify(request.body ?? null);
              return output({ operation: operation.name, method: request.method, path: request.path, sha256: fingerprint(request),
                ...(evidence ? { file: evidence } : json.length <= 16000 ? { body: request.body ?? null } : { bodyOmitted: true, bodyBytes: Buffer.byteLength(json) }) });
            } catch (error) { return failure(error); }
          },
        };
      },
    }, { name: 'minimax_si_preview_change', workspaceAccess: 'execute' });

    const writeUnavailable = () => {
      if (!cfg.writesEnabled) fail('MINIMAX_WRITES_DISABLED', 'A Gateway administrator must explicitly enable writesEnabled for this plugin.');
      if (typeof api.on !== 'function') fail('MINIMAX_APPROVAL_UNAVAILABLE', 'Use an OpenClaw Gateway version and interactive session that support plugin approvals.');
    };

    api.on?.('before_tool_call', async (event, ctx) => {
      const operation = byName.get(event.toolName);
      if (!operation?.mutation) return;
      try {
        writeUnavailable();
        const auth = core.configStatus(preparedInputs());
        if (!auth.configured) fail('MINIMAX_CREDENTIALS_MISSING', `Missing prepared credentials: ${auth.missing.join(', ')}. Use minimax_si_config_status.`);
        const { request, evidence } = await prepare(operation, event.params);
        const safePreview = evidence ?? { fields: Object.keys(request.body ?? {}).slice(0, 12), targetOrganisation: event.params.organisationId ?? null };
        return { requireApproval: approvals.reserve(ctx, operation.name, event.toolCallId ?? ctx.toolCallId, event.params, request,
          operation === PDF_OPERATION ? 'Minimax: uvoz PDF-ja v Nabiralnik' : `Minimax: ${operation.method} ${operation.name.slice('minimax_si_'.length)}`, safePreview) };
      } catch (error) {
        return { block: true, blockReason: error instanceof core.MinimaxError ? `${error.code}: ${error.message}`
          : 'Minimax requires a current interactive approval. Use the OpenClaw Control UI; no write has run.' };
      }
    });

    for (const operation of operations) {
      const description = `${operation.description} (${operation.method} ${operation.route}).${operation.mutation ? ' Requires one-time Gateway approval for the exact change. Preview first; never retry an uncertain write.' : ''}`;
      if (!operation.mutation) {
        registerRead(operation.name, description, operation.parameters, async (params, signal) => {
          const { request } = await prepare(operation, params);
          return providerResult(await core.request(preparedInputs(), request, { signal }), operation);
        });
        continue;
      }
      api.registerTool({
        contextVersion: 2,
        create(context) {
          if (operation === PDF_OPERATION && context.sandboxed) return null;
          return { name: operation.name, description, parameters: operation.parameters, resultContentSource: 'network',
            execute: async (toolCallId, params, signal) => {
              try {
                writeUnavailable();
                const request = approvals.take(context, operation.name, toolCallId, params);
                if (!request) fail('MINIMAX_APPROVAL_REQUIRED', 'There is no current, matching one-time Gateway approval. No Minimax write was attempted.');
                const assertCurrent = () => { signal?.throwIfAborted(); context.assertInvocationCurrent(); };
                assertCurrent();
                const result = providerResult(await core.request(preparedInputs(), request, { signal, assertCurrent }), operation);
                if (operation !== PDF_OPERATION || !result.ok) return output(result);
                let receiptPath;
                try { receiptPath = result.location && new URL(result.location, 'https://moj.minimax.si').pathname; } catch { /* No verifiable location. */ }
                const org = safeId(params.organisationId);
                const receipt = receiptPath?.match(new RegExp(`/orgs/${org}/inbox/([1-9]\\d*)/?$`, 'i'))?.[1];
                const inboxId = receipt ?? safeId(result.data?.InboxId ?? result.data?.inboxId);
                return output({ ok: true, status: result.status, inboxId: inboxId ?? null, location: result.location,
                  ...(inboxId ? {} : { guidance: 'Minimax accepted the upload but returned no item ID. Verify in Nabiralnik before sending it again.' }) });
              } catch (error) { return failure(error); }
            },
          };
        },
      }, { name: operation.name, ...(operation === PDF_OPERATION ? { workspaceAccess: 'execute' } : {}) });
    }
  },
});
