# Minimax SI for OpenClaw

Native OpenClaw tools for all 177 operations in the current [Minimax SI REST Swagger](https://moj.minimax.si/SI/API/swagger/docs/v1): 112 reads, 23 creates, 22 updates/actions and 20 deletes. The plugin also provides setup, authentication, operation search, exact-request preview, and a dedicated local PDF upload into Nabiralnik. It requires OpenClaw 2026.12.18 or later. No browser, command-line helper, or MCP server is needed.

## Setup

1. Follow [secure setup](skills/minimax/references/setup.md) to configure four SecretRefs. The plugin never reads a credential `.env` file or accepts tokens in tool arguments.
2. In an authorized session, use `minimax_si_config_status`; use `minimax_si_list_organisations` with `startRowIndex`, `endRowIndex` (at most 100 rows apart), and `searchString` to find the exact Minimax organisation ID when needed. A Gateway administrator sets `allowedOrganisationIds` before access to organisation records. Expose the integration only to users who are meant to use the configured shared Minimax API account. Broader account-wide profile/all-organisations/payroll reads require `allowAccountWideReads: true`.
3. For approved writes, set `writesEnabled: true` and use an interactive OpenClaw session with a Gateway approval route such as the Control UI. Writes are off by default. Configure a dedicated `attachmentRoots` directory only if you want to send local PDFs.
4. Open a new conversation and check `/tools verbose` if a specific tool is not visible. The `minimax_si_find_tools` helper and OpenClaw Tool Search help surface the right tool when the full catalog is deferred.

## First PDF upload

Use `minimax_si_upload_inbox_pdf` with the exact `organisationId` and absolute `pdfPath` under an approved Gateway staging directory. Select `receivedInvoice: true` when the user explicitly says it is a received invoice; otherwise the default is `Ostalo`. The tool reads a regular PDF (maximum 10 MiB), previews its identity and digest, and submits the approved bytes to `POST /api/orgs/{organisationId}/inbox`. It does not send email, create a received invoice, approve an inbox item, or post anything to the books. Read the resulting Inbox ID or verify in Minimax if the response has no ID.

PDF handling sends `AttachmentData` as base64 in JSON. Minimax's public Swagger labels the field `string` without an explicit wire-format annotation; the repository tests verify the request contract with mocked HTTP. A real write must be verified against a permissioned Minimax environment before relying on it in automation.

## Approval and API scope

- Native tools have fixed official HTTP methods and endpoints; no generic model-supplied REST path is exposed.
- `minimax_si_preview_change` produces a digest of the exact request, which the approval card displays. For sensitive or long requests, review the full payload in the originating authorized session or source document before approving; the compact approval card does not reveal the entire accounting payload. PDF cards identify the exact file and bytes without showing base64.
- OpenClaw's own approval system grants only `Allow once` or `Deny`. The plugin binds it to the originating session, run, tool call, parameters and frozen payload. No model-supplied confirmation flag, absent credential, missing reviewer route or repeated approval authorizes a write. Approval here does not replace Minimax privileges.
- Never blindly repeat a write after a timeout or interrupted response. Check whether it took effect first. The tool does not retry application logins or writes.
- The catalog reflects documented SI REST endpoints, not undocumented browser functions. Some endpoints require different Minimax permissions, module subscriptions, or valid resource IDs. Return data is size-bounded; request smaller pages where the endpoint supports pagination.

Run the offline suite with `node --test test/*.test.mjs`. It does not call Minimax or modify live accounting records.
