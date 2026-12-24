## 1.2.2

- Use least-privilege organisation discovery through the current-user endpoint; broader all-organisations reads remain administrator-enabled only.
- Correct the Minimax API URL base while leaving the existing OAuth token flow and fixed token endpoint unchanged.

## 1.2.1

- Fix organisation discovery to use the bounded `/api/orgs/allOrgs` endpoint with validated pagination and search parameters.

## 1.2.0

- Export all 177 official Slovenian Minimax REST operations as native OpenClaw agent tools.
- Add direct PDF upload to Nabiralnik, tool search, and exact-request preview.
- Require allowlisted organisations and one-time Gateway approval for writes; no model-supplied confirmation flags or generic REST paths.

# Minimax SI 1.1.0

- Guided credential setup in a private terminal, with hidden input and a protected local file. Existing credentials continue to work; no re-entry is needed.
- `config-status` reports missing fields and credential sources without displaying values or contacting Minimax.
- The agent directs users to local setup and keeps sign-in checks separate. No credentials are collected in chat.

## Unreleased — breaking credential setup change

- Credentials are supplied exclusively through OpenClaw SecretRefs. The legacy `.env` reader and terminal credential wizard have been removed.
- Minimax API calls run as Gateway tools; use `minimax_si_config_status` to check the four references without authenticating.
