# Secure setup

## Where to obtain the credentials

Use the official [Minimax developer instructions](https://help.minimax.si/help/api-navodila-za-razvijalce) and [SI API reference](https://moj.minimax.si/SI/API). The client ID and secret come from Minimax support. Create the application-specific username and password under **GESLA ZA DOSTOP ZUNANJIH APLIKACIJ** in the Minimax profile. Do not enter your personal Minimax password.

## Configure four OpenClaw SecretRefs

The Gateway administrator configures `plugins.entries.minimax-si.config`. Each field must be an OpenClaw SecretRef. The recommended provider is the OpenClaw secret store (`source: store`, `provider: default`). OpenClaw can also resolve explicit file, env or exec SecretRefs; the plugin itself never reads those sources directly or falls back to them. Never put credential values in `openclaw.json`, chat, arguments, or logs.

For the default store, open a private Bash terminal on the Gateway host under the Gateway administrator's account. This prompts without echo, passes each value through stdin, and stops if a store command fails:

```bash
(
  set -e
  for name in MINIMAX_CLIENT_ID MINIMAX_CLIENT_SECRET MINIMAX_USERNAME MINIMAX_PASSWORD; do
    IFS= read -rsp "$name: " value
    printf '\n'
    [ -n "$value" ] || exit 1
    printf '%s' "$value" | openclaw secrets store set "$name" --kind secret --value-file -
    unset value
  done
)
```

Run this only for entries you intend to create or rotate. Use the regular OpenClaw config interface to save the four **references**, together in a merge patch. Preview with `openclaw config patch --stdin --dry-run` and apply the same JSON with `openclaw config patch --stdin`:

```json
{
  "plugins": {
    "entries": {
      "minimax-si": {
        "config": {
          "clientId": { "source": "store", "provider": "default", "id": "MINIMAX_CLIENT_ID" },
          "clientSecret": { "source": "store", "provider": "default", "id": "MINIMAX_CLIENT_SECRET" },
          "username": { "source": "store", "provider": "default", "id": "MINIMAX_USERNAME" },
          "password": { "source": "store", "provider": "default", "id": "MINIMAX_PASSWORD" }
        }
      }
    }
  }
}
```

Follow the CLI's apply guidance. Use `minimax_si_config_status` to check which inputs the Gateway could prepare. This does not contact Minimax. With administrator or authorized user approval, run `minimax_si_auth_check` once, which never returns the access token. On failure, verify credentials before trying again; repeatedly sending the wrong password can lock the external application.

## Enable the exact organisations and optional writes

After credential setup, get the correct numeric organisation ID with `minimax_si_list_organisations` (no arguments). This lists organisations available to the current API user; the broader `minimax_si_get_orgs_all_orgs` endpoint remains administrator-enabled only. A Gateway administrator then sets `allowedOrganisationIds` in `plugins.entries.minimax-si.config`. No organisation record tool can use an ID outside that list. Keep the tool access limited to users authorized for the shared Minimax credentials.

Write operations require `writesEnabled: true` as well as a one-time Gateway approval for each exact action. Leave write mode off until approved. For local PDF uploads, stage only verified documents in a private, Gateway-readable directory such as `/var/lib/openclaw/minimax-inbox`, and set the directory in `attachmentRoots`. Use neither a home directory nor a general-purpose shared upload directory. Example options below; replace `123` with the exact verified organisation and the path with the dedicated staging root:

```json
{
  "allowedOrganisationIds": [123],
  "writesEnabled": true,
  "attachmentRoots": ["/var/lib/openclaw/minimax-inbox"]
}
```

Apply via OpenClaw's validated configuration workflow and open a fresh conversation in the Control UI. Run `minimax_si_config_status`. A missing organisation configuration or a missing staging directory is not a Minimax permission refusal. If Minimax actually returns `403`, verify the external-application account's access and action privileges in Minimax.

## Upgrade from 1.1.x or rotate credentials

Before switching versions, have the four values ready in your secret provider. The previous terminal wizard, `MINIMAX_ENV_FILE`, and the default `~/.config/openclaw/secrets/minimax.env` are no longer read by the plugin. Nothing is imported or deleted automatically. Set the four references after upgrade, confirm that the new status tool can resolve them, then review what to do with the old file according to your retention policy. Updating a secret later does not require changing its reference; run `openclaw secrets reload` if the Gateway has not applied the new value and recheck status before attempting authentication.
