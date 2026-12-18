# Secure setup

## Official sources

- [Minimax API – developer instructions](https://help.minimax.si/help/api-navodila-za-razvijalce)
- [Minimax SI API reference and Swagger UI](https://moj.minimax.si/SI/API)

The developer guide specifies these Slovenian endpoints:

- `https://moj.minimax.si/si/aut/oauth20/token`
- `https://moj.minimax.si/si/api`

It explains that the client ID and secret come from Minimax support, while the username and password are application-specific credentials created under **GESLA ZA DOSTOP ZUNANJIH APLIKACIJ** in the Minimax user profile.

## Create the secret file

Do not copy `.env.example` into this skill or any repository. Create the recommended external file with restrictive permissions:

```bash
install -d -m 700 ~/.config/openclaw/secrets
install -m 600 /dev/null ~/.config/openclaw/secrets/minimax.env
```

Edit `~/.config/openclaw/secrets/minimax.env` locally and add the four MINIMAX variables shown in `.env.example`. Then verify permissions:

```bash
chmod 600 ~/.config/openclaw/secrets/minimax.env
stat -c '%a %n' ~/.config/openclaw/secrets/minimax.env
```

The helper opens the secret file without following symbolic links, checks the opened file is regular, owned by the current user, and inaccessible to group/others, then reads from that same file descriptor. Existing credential environment variables override file values. Set `MINIMAX_ENV_FILE` in the environment to use another protected file outside the repository.

Only the four credential names in `.env.example` are configurable. The SI token URL (`https://moj.minimax.si/si/aut/oauth20/token`), API base URL (`https://moj.minimax.si/si/api`), and OAuth scope (`minimax.si`) are fixed in the helper. Variables such as `MINIMAX_TOKEN_URL`, `MINIMAX_API_BASE_URL`, and `MINIMAX_SCOPE` are ignored, including if present in the environment or secret file.

## First check

```bash
node scripts/minimax.cjs token
```

Success reports only token metadata (for example expiry), never the token itself. The helper does not persist the token.

**Important:** it performs no automatic authentication retry. Repeated consecutive authentication calls with an incorrect password can lock the external application, after which Minimax says it must be recreated. After one failure, stop and verify all four credentials before trying again.
