# Self-hosting guide

How to run Family Calendar for real: an always-on machine, a public HTTPS
origin, email, and backups. The examples below use macOS with launchd and a
Cloudflare Tunnel because that's what the author runs; every piece has an
equivalent on Linux (systemd, any reverse proxy/tunnel).

Nothing here requires opening a port to the internet, renting a server, or
sending family data to a third party — the app, its database, and the
newsletter model all run on your own machine.

## 1. Prerequisites

```sh
brew install deno          # or https://deno.land for other platforms
brew install cloudflared   # if you'll publish via a Cloudflare Tunnel
brew install ollama        # optional: local model for newsletter prose
```

## 2. Environment

```sh
cp .env.template .env    # then fill in
```

Production needs `ENVIRONMENT=PROD` and `BASE_URL=https://cal.example.com`
(your public origin — emailed links and iCal feed URLs break without it), plus
the `RESEND_*` keys if you want real email. Every key is explained in the
template.

Passkeys are bound to the hostname in `BASE_URL`. If you move the calendar to
another domain, everyone's passkeys stop working there and have to be added
again from the profile page; the emailed sign-in link keeps working.

## 3. Run as a service

Build once, then keep `deno task start` (serves `_prod/` on `:8000`) alive with
your init system. On macOS that's a per-user LaunchAgent, roughly:

```xml
<key>ProgramArguments</key>
<array>
  <string>/opt/homebrew/bin/deno</string>
  <string>task</string><string>start</string>
</array>
<key>WorkingDirectory</key><string>/path/to/family-cal</string>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
```

`RunAtLoad` + `KeepAlive` give start-at-login and restart-on-crash; on Linux use
a systemd unit with `Restart=always`. New versions go in with `deno task deploy`,
described under [Upgrading](#upgrading). It restarts the launchd service named in the
`deploy` task in `deno.json`, so put your own service name there.

`deno task start` listens on `127.0.0.1` only, so the calendar is reachable
through the HTTPS origin in section 4 and not directly from the local network.
If your service runs `deno serve` itself, give it `--host 127.0.0.1` too.

Two scheduled jobs are worth adding (launchd calendar jobs or systemd timers —
prefer schedulers that catch up runs missed while the machine slept, which cron
does not):

- **Nightly backup** (the help page tells members about it, under "Hvor er opplysningene
  lagret", so change that text if you do it another way) — an online `sqlite3 .backup` of `.data/kv.sqlite3` into
  any synced/offsite folder, pruned to the last ~30 copies. The backups a deploy
  takes are on the same disk as the database, so they do not replace this.
- **Monthly newsletter prepare** (optional) — `deno task prepare-newsletter`
  drafts the newsletter and emails admins a review link. Sending stays manual
  in `/admin/newsletters/`. It follows the newsletter's stage in
  `/admin/features/`: nothing happens while that is off.

The [birthday reminders](reminders.md) need no job: the running server sends them.

### Upgrading

A new version may change how data is stored. The server does that itself, once, the
first time it starts, and scripts refuse to run until it has. In the checkout the
service runs from:

1. **Get the new version and what it depends on.** The running calendar is not
   affected.

   ```sh
   git pull
   deno install --frozen
   ```

2. **Add new settings** to `.env`. They take effect at the restart in step 4.
   `.env.template` explains each one; these three matter in production:

   | Setting | Value |
   | --- | --- |
   | `BASE_URL` | The public address, `https://cal.example.com`. Mails, calendar addresses and passkeys use it. |
   | `TRUSTED_IP_HEADER` | The header your proxy puts the visitor's address in, `cf-connecting-ip` behind Cloudflare. See section 4. |
   | `LINK_SECRET` | The output of `openssl rand -base64 32`. The newsletter and the birthday reminders are not sent without it. |

   If your service runs `deno serve` itself instead of `deno task start`, check that it
   has `--host 127.0.0.1` and starts `_prod/server.js`.

3. **Rehearse** on a copy of the production database:

   ```sh
   deno task rehearse-upgrade --prod
   ```

   It asks you to type `production`, but only reads the database. It upgrades the copy,
   compares it with the original and deletes it. The report holds numbers and no names.
   Go on when the last line says `READY`. If it says `NOT READY`, the lines marked
   `PROBLEM` say what would be lost and for how many. Correct that in the version
   that is running, and rehearse again. `--keep` leaves the copy for a closer look.

4. **Deploy:**

   ```sh
   deno task deploy
   ```

   It installs dependencies, runs the tests and builds in a folder of its own. It
   then tries that build (`deno task smoke`): starts it on a free port, with made-up
   people in a temporary database, and uses it as a family would. Your own database
   and settings are not touched. Last it backs up the database. If any of that
   fails, the calendar goes on as before. Then it
   puts the build in `_prod`, keeps the one before in `_prod_previous`, restarts the
   service, and waits up to two minutes for the new version to answer. It is done when it
   prints `Deployed <commit>`. Otherwise it prints the commands for going back.

5. **Check** that you are still signed in, that the calendar shows the people you
   expect, and that a phone subscribed to the calendar still updates. The server log
   has a line for each upgrade it did. New features that send mail start out visible to
   admins only; open them to everyone in `/admin/features/`.

### Going back

An older version does not understand a database that a newer one has upgraded, and
does not always say so. So going back means putting back both the build and the data.
Anything added to the calendar since the deploy is lost.

The backup is `.data/backups/deploy-<time>-from-<commit>.sqlite3`, where `<commit>`
is the version that ran until then. The newest 10 are kept.

```sh
# 1. Stop the service, so nothing writes to the database.
launchctl bootout gui/$(id -u)/<your service>

# 2. Move the current database aside. The files belong together.
mkdir -p .data/rolled-back
mv .data/kv.sqlite3* .data/rolled-back/

# 3. Put the backup in its place. Copy it, so the backup itself stays intact.
cp .data/backups/deploy-<time>-from-<commit>.sqlite3 .data/kv.sqlite3

# 4. Put back the build from before.
mv _prod _prod_failed
mv _prod_previous _prod

# 5. Start again, and check that it answers with the commit from before.
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<your service>.plist
curl http://localhost:8000/health
```

To go further back than one version, build it instead of step 4:
`git switch --detach <commit>`, `deno install --frozen`, then
`DEPLOY_COMMIT=$(git describe --always) deno task build --outDir _prod`.

If only the code is bad and the new version did not change how data is stored,
skip steps 2 and 3 and nothing is lost. The server log says whether it did:
`Upgraded the database to format <number>`.

If the new version never came up, nothing is lost either way. An upgrade that fails
leaves people, events and members as they were and is tried again at every start, so the
calendar stays down until you go back or fix the cause.

To look at a backup without touching the live calendar, copy it somewhere else
and point `KV_PATH` at the copy.

## 4. Public HTTPS origin

A Cloudflare Tunnel publishes `localhost:8000` without opening any inbound
port and without exposing your IP:

```sh
cloudflared tunnel login
cloudflared tunnel create family-cal
cloudflared tunnel route dns family-cal cal.example.com
```

`~/.cloudflared/config.yml`:

```yaml
tunnel: family-cal
credentials-file: /path/to/.cloudflared/<tunnel-id>.json
ingress:
  - hostname: cal.example.com
    service: http://localhost:8000
  - service: http_status:404
```

Then `cloudflared service install`. Any other HTTPS front (Tailscale Funnel, a
VPS reverse proxy, Caddy on a home IP) works too — the app only needs to be
reached over HTTPS at `BASE_URL`.

Set `TRUSTED_IP_HEADER` in `.env` to the header in which your proxy reports the
visitor's address: `cf-connecting-ip` behind Cloudflare. Without it everyone
behind the proxy shares one rate limit for signing in and joining. Leave it
unset when nothing sits in front of the app, and never name a header your proxy
passes on from the visitor.

## 5. Email (Resend)

1. In Resend: Domains → Add Domain — use a subdomain like `updates.example.com`
   so sending reputation is isolated from the app hostname.
2. Add the SPF + DKIM records Resend shows (DMARC recommended).
3. Create an API key and set `RESEND_API_KEY` / `RESEND_FROM` in `.env`
   (`RESEND_FROM` must use the verified domain).
4. Test: open a newsletter draft, **Send test** delivers a preview to the email on your own profile.

Without these keys the app still works; mail is logged to the console.

The newsletter and the birthday reminders also need `LINK_SECRET` in `.env`, which
signs the unsubscribe link in each mail. Make one with `openssl rand -base64 32`,
keep it, and restart the app. Nothing else depends on it.

## 6. Observability (optional)

Grafana + Loki + Tempo + Prometheus with an OTLP receiver, one container:

```sh
docker run -d --name lgtm --restart unless-stopped \
  -p 127.0.0.1:8317:3300 -p 127.0.0.1:4317:4317 -p 127.0.0.1:4318:4318 \
  -v lgtm-grafana:/data/grafana -v lgtm-prometheus:/data/prometheus -v lgtm-loki:/data/loki \
  -e GF_PATHS_DATA=/data/grafana \
  -e GF_SERVER_HTTP_PORT=3300 \
  grafana/otel-lgtm
```

Bind to `127.0.0.1` as above — a bare `-p 8317:…` exposes Grafana (default
login admin/admin) to your whole LAN. Change the admin password on first login.
`GF_SERVER_HTTP_PORT` moves Grafana off its default `:3000` inside the
container, so it never collides with a dev server (`deno task dev` also uses
`:3000`) under host-visible container networking like OrbStack's.

Enable Deno's built-in OTel on the server process (`--unstable-otel` plus
`OTEL_DENO=true`, `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` in the
service environment — Deno reads these at startup, before `--env-file` loads).
A ready-made dashboard (traffic, error rate, latency quantiles, deploy info,
live logs) is in `deploy/grafana-dashboard-family-cal.json`.

## 7. Seed data & access links

`seed/people.csv` is gitignored — your real family data stays local. Place your
CSVs under `seed/` (see the tracked `seed/groups.csv` / `seed/viewers.csv` for
the format, or `seed/demo/` for a complete fictional example) and run
`deno task seed --prod` once. Add yourself as the first admin with
`deno task issue-link --name "Your name" --email you@example.com --admin --prod`
and open the link it prints.

## 8. Resilience checklist

- Power: on a Mac, `sudo pmset -a autorestart 1 sleep 0 womp 1`; enable
  automatic login so user agents start after an unattended reboot.
- Log rotation for the service logs (macOS: a `newsyslog.d` entry; Linux:
  `logrotate`).
- External uptime monitor (UptimeRobot, Cloudflare Health Checks) pointed at
  `https://cal.example.com/health` — the one failure local telemetry can't see
  is the whole box being down.
- Occasionally verify a backup actually boots: point `KV_PATH` at a copy and
  run `deno task start`.
