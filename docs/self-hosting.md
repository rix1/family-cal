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
a systemd unit with `Restart=always`. Deploy updates with `deno task deploy` —
it type-checks, tests, builds to `_prod/`, backs up the database, restarts the
service, and gates on `/health` (edit the `deploy` task in `deno.json` to match
your service name). If the check, the build or the backup fails, the service is
not restarted.

`deno task start` listens on `127.0.0.1` only, so the calendar is reachable
through the HTTPS origin in section 4 and not directly from the local network.
If your service runs `deno serve` itself, give it `--host 127.0.0.1` too.

Two scheduled jobs are worth adding (launchd calendar jobs or systemd timers —
prefer schedulers that catch up runs missed while the machine slept, which cron
does not):

- **Nightly backup** — an online `sqlite3 .backup` of `.data/kv.sqlite3` into
  any synced/offsite folder, pruned to the last ~30 copies. The backups a deploy
  takes are on the same disk as the database, so they do not replace this.
- **Monthly newsletter prepare** (optional) — `deno task prepare-newsletter`
  drafts the newsletter and emails admins a review link. Sending stays manual
  in `/admin/newsletters/`. It follows the newsletter's stage in
  `/admin/features/`: nothing happens while that is off.

The [birthday reminders](reminders.md) need no job: the running server sends them.

### Rolling back

A new version may upgrade the database when it starts, and an older version may
not understand the result. So going back means putting back both the code and the
data. Anything added to the calendar after the deploy is lost.

Each deploy leaves `.data/backups/deploy-<time>-from-<commit>.sqlite3`, where
`<commit>` is the version that was running until then. The newest 10 are kept.
Pick the one from before the bad deploy, then:

```sh
# 1. Stop the service, so nothing writes to the database.
launchctl bootout gui/$(id -u)/<your service>

# 2. Move the current database aside. All three files belong together.
mkdir -p .data/rolled-back
mv .data/kv.sqlite3* .data/rolled-back/

# 3. Put the backup in its place. Copy it, so the backup itself stays intact.
cp .data/backups/deploy-<time>-from-<commit>.sqlite3 .data/kv.sqlite3

# 4. Build the version that wrote it.
git switch --detach <commit>
deno install
DEPLOY_COMMIT=$(git describe --always) deno task build --outDir _prod

# 5. Start again and check that it answers with that commit.
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<your service>.plist
curl http://localhost:8000/health
```

If only the code is bad and the new version did not change how data is stored,
skip steps 2 and 3 and nothing is lost. The release notes in the pull request say
whether it did.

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

## Upgrading

A new version may change the database format. The server does that itself the
first time it starts; scripts refuse to run until it has. The older version can't
read the new format, so going back means restoring a backup: keep the one that
`deno task deploy` takes, or run `deno task backup` first.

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
