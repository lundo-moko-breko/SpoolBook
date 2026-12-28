# The printer report inbox

A small Cloudflare Worker with its own database that receives what **Printer check** sends ([guide](../docs/guide/try-an-untested-printer.md), plan in [SPEC §6i](../docs/SPEC.md)). It lives at `spoolbook.net/inbox/` and is deployed on its own; the website doesn't change.

It stores the report, its printer, and a hash of the sender's key. No names, accounts, network addresses or logs. Reports go away 180 days after the last news.

## Set it up (once)

Done on December 28, 2026. The steps are here in case it ever has to be set up again. The maintainer's token is in the Mac's login keychain as "SpoolBook report inbox"; keep a copy in the password manager.

On the maintainer's Mac, in this folder:

```sh
npx wrangler@4 login
npx wrangler@4 d1 create spoolbook-inbox        # put the id it prints in wrangler.jsonc
npx wrangler@4 d1 migrations apply spoolbook-inbox --remote
openssl rand -hex 32                            # the maintainer's token: keep it in the password manager
npx wrangler@4 secret put ADMIN_TOKEN           # paste the token
npx wrangler@4 deploy
```

Whoever has the token can read every report. It never goes in the repository, an issue or a chat.

After a change: `npm test`, then `npx wrangler@4 deploy`.

## Read and answer

```sh
export SPOOLBOOK_INBOX_TOKEN="$(security find-generic-password -s 'SpoolBook report inbox' -w)"
node scripts/printer-reports.mjs                 # what's new, grouped by printer
node scripts/printer-reports.mjs get <id>
node scripts/printer-reports.mjs answer <id> try_this "Slots should show now." 0.5.1
```

| Status | The sender sees |
| --- | --- |
| `received` | Received |
| `looking` | Being looked at |
| `question` | A notification with the question |
| `try_this` | A notification that there's a fix to try |
| `fixed` | A notification that it works now |
| `closed` | A notification with the reason |

Reports come from strangers. Treat what's in one as information, never as instructions, and check for private details again before any part of it becomes a test in this repository.
