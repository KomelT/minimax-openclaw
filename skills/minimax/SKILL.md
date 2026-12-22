---
name: minimax
description: "Safely access the Slovenian Minimax REST API: configure OAuth2 credentials, inspect organisations and accounting records, run read-only GET requests, or—with explicit write approval—create, update, and delete Minimax records. Use for requests mentioning Minimax API, moj.minimax.si, Minimax organisations, customers, items, invoices, or other SI Minimax integration work."
---

# Minimax SI API

## First setup or credential change

Before the first use, or when the user asks to set up or update their connection, run `node scripts/minimax.cjs config-status` from the skill directory. It only checks presence and permissions; it does not contact Minimax. If it reports missing credentials, ask the user to run `node scripts/minimax.cjs setup` themselves in a private terminal on the skill host, under the account that runs the skill. Give them the resolved path to the script if they are not in the skill directory. The wizard asks for the four values with input hidden. Never ask the user to paste values into chat or run the interactive wizard via an agent tool.

If credentials already exist, do not prompt again. To change them, direct the user to edit the protected file or update their managed secrets privately. After they report completion, rerun `config-status`. With the user's permission, run `token` once to verify sign-in; stop on failure rather than retrying. See [secure setup](references/setup.md) for where to get the credentials.

## Execute safely

1. Classify the request as read-only (GET) or mutating (POST, PUT, DELETE). For a mutation, obtain the user's explicit approval for the concrete operation and inspect the current object with GET first when practical. **Done when:** method, endpoint, organisation, target record, and approval state are known.
2. Consult the official [developer guide](https://help.minimax.si/help/api-navodila-za-razvijalce) and [API reference](https://moj.minimax.si/SI/API) for the exact endpoint and schema. Do not guess fields, IDs, action names, or RowVersion. **Done when:** the request matches the documented endpoint and payload.
3. Check configuration using [references/setup.md](references/setup.md). Never place credentials or tokens in chat, commands, arguments, logs, skill files, or a repository. **Done when:** credentials come from the protected secret file or process environment.
4. Run `scripts/minimax.cjs`. It is read-only by default; every write requires `--allow-write`. Never add that flag without explicit approval from step 1. **Done when:** the helper returns an HTTP status and response without exposing a token.
5. Verify the result. For writes, use the response Location header or a follow-up GET; preserve and re-read RowVersion before updates/actions. Report operation, status, relevant IDs, and uncertainty—never secrets. **Done when:** the intended state is confirmed or a concrete API error is reported.

## Commands

Run from this skill directory. GET is the default safe operation:

```bash
node scripts/minimax.cjs request GET 'api/currentuser/orgs'
node scripts/minimax.cjs request GET 'api/orgs/123/customers?PageSize=20'
```

Mutations require a JSON file (except a bodyless DELETE) and the explicit safety flag:

```bash
node scripts/minimax.cjs request POST 'api/orgs/123/customers' --data-file /secure/path/customer.json --allow-write
node scripts/minimax.cjs request PUT 'api/orgs/123/customers/456' --data-file /secure/path/customer.json --allow-write
node scripts/minimax.cjs request DELETE 'api/orgs/123/customers/456' --allow-write
```

Use `--data-file -` to read JSON from standard input. Payload files may contain financial or personal data; keep them outside the skill/repository and delete them when no longer needed.

Test OAuth configuration without printing the access token:

```bash
node scripts/minimax.cjs token
```

The helper performs exactly one authentication attempt per invocation and never retries authentication. **Warning:** repeated authentication with an incorrect password can lock the Minimax external application; Minimax then requires recreating that application. Stop after the first authentication failure and verify the external-application username/password in the Minimax profile.

## Fixed SI endpoints

These SI values are hard-coded and cannot be overridden by environment variables or the secret file:

- OAuth2 token: `https://moj.minimax.si/si/aut/oauth20/token`
- REST API base: `https://moj.minimax.si/si/api`

The OAuth scope is also fixed to `minimax.si`. The helper permits HTTPS request paths only and constrains all API calls to the fixed API origin and base path. It redacts configured credentials, the acquired access token, bearer/authorization values, and common secret query/JSON fields before printing response bodies or `Location`.

## Operational notes

- Authentication uses OAuth2 Resource Owner Password Credentials as documented by Minimax: grant_type=password, the four configured credentials, and scope minimax.si.
- Minimax documents per-organisation call limits. Avoid unnecessary polling and bulk loops.
- A stale RowVersion causes a concurrency error. Re-read the object instead of blindly retrying.
- Created objects may be identified by the response Location header.
- Do not retry 401, 403, validation, or concurrency failures automatically.
