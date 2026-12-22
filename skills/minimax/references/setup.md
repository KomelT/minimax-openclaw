# Secure setup

## Official sources

- [Minimax API – developer instructions](https://help.minimax.si/help/api-navodila-za-razvijalce)
- [Minimax SI API reference and Swagger UI](https://moj.minimax.si/SI/API)

The developer guide specifies these Slovenian endpoints:

- `https://moj.minimax.si/si/aut/oauth20/token`
- `https://moj.minimax.si/si/api`

It explains that the client ID and secret come from Minimax support, while the username and password are application-specific credentials created under **GESLA ZA DOSTOP ZUNANJIH APLIKACIJ** in the Minimax user profile.

## Enter credentials in your own terminal

On the host and as the OS account that runs the skill, open a private terminal and run the following from the skill directory:

```bash
node scripts/minimax.cjs setup
```

The wizard prompts for all four values with echo disabled and saves them to `~/.config/openclaw/secrets/minimax.env` (mode `600`). It does not authenticate or overwrite an existing file. Never paste the values into an agent conversation or pass them as command arguments. Do not source the helper's secret file as shell code.

To rotate existing credentials, edit that same file privately using a local editor; preserve permissions and the four variable names from `.env.example`. For service-managed credentials, change the injected environment or secret file at its source instead. Check completeness without contacting Minimax. The status shows only field names, their sources, and any missing fields; it never prints values:

```bash
node scripts/minimax.cjs config-status
```

The helper opens the secret file without following symbolic links, checks the opened file is regular, owned by the current user, and inaccessible to group/others, then reads from that same file descriptor. Existing credential environment variables override file values. Set `MINIMAX_ENV_FILE` in the environment to use another protected file outside the repository.

Only the four credential names in `.env.example` are configurable. The SI token URL (`https://moj.minimax.si/si/aut/oauth20/token`), API base URL (`https://moj.minimax.si/si/api`), and OAuth scope (`minimax.si`) are fixed in the helper. Variables such as `MINIMAX_TOKEN_URL`, `MINIMAX_API_BASE_URL`, and `MINIMAX_SCOPE` are ignored, including if present in the environment or secret file.

## First check

```bash
node scripts/minimax.cjs token
```

Success reports only token metadata (for example expiry), never the token itself. The helper does not persist the token.

**Important:** it performs no automatic authentication retry. Repeated consecutive authentication calls with an incorrect password can lock the external application, after which Minimax says it must be recreated. After one failure, stop and verify all four credentials before trying again.
