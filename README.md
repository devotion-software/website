# devotion.software

The Devotion Software website, plus a small Bun server that stores contact form
messages and serves an admin inbox.

| Path | What it is |
| ---- | ---------- |
| `public/` | The site: `index.html`, `main.js`, `styles.css`, `projects.json`, and the admin page (`admin.html`, `admin.js`, `admin.css`) |
| `server/` | Bun server: static files, `POST /api/contact`, the `/api/admin/*` endpoints, and the monitor (`server/monitor/`) |
| `drizzle/` | SQL migrations, applied automatically on start |
| `private/` | Pages that need an admin session (`assets.html`, `monitor.html`), never served as static files |
| `brand-assets/` | The brand icons served by `/assets` (copied from `../devotion-assets`) |

## How it works

- **Contact form**: posts to `/api/contact`. The message is saved to MariaDB and
  emailed to `ADMIN_EMAIL`, with reply-to set to the sender. Spam is kept down by a
  hidden honeypot field, a per-IP limit (5 per 10 minutes), a signed form token the
  page fetches with JavaScript (no token, or sending under 3 seconds after getting it,
  is refused; see `server/spam.ts`), and a limit of 3 links per message. Set
  `CONTACT_FORM_SECRET` in production so tokens survive restarts.
- **Admin**: `/admin`. Click "Email me a code" and a 6-digit code is sent to
  `ADMIN_EMAIL`. It lasts 10 minutes, allows 5 tries, and signing in gives a
  30-day session cookie. From there you can read, reply to and delete messages.

- **Monitor**: `/admin/monitor`, admin only. Watches every project and alerts by
  email (to `ADMIN_EMAIL`) and phone push (ntfy). Projects are added and edited on
  the page; "Add the site's projects" fills in the list from `projects.json`.
  - **Health**: each project's health URL is checked every minute. Any 2xx is up.
    Two failures in a row send a "down" alert, and recovery sends another.
    For a project linked to a Coolify app, a failure while that app is deploying
    (or in the 5 minutes after) is recorded as "deploying": it isn't counted in
    uptime and doesn't alert, unless the failing lasts more than 10 minutes. Checks
    are kept for 30 days for the uptime figures and the 24-hour strip. Apps using
    [@devotion/monitor](https://github.com/devotion-software/monitor) with their
    `MONITOR_TOKEN` saved on the project also show version, commit and each check.
  - **Dependencies**: once a day each project's GitHub repo is read (`bun.lock`,
    `package-lock.json`, `Cargo.lock`, or a bare `package.json`). Direct
    dependencies are compared with the latest on npm and crates.io, and every
    installed package is checked against [OSV.dev](https://osv.dev). New critical
    or high vulnerabilities send an alert. This covers the desktop apps too.
  - **Sentry**: unresolved issues and the last 24 hours of events, every 10 minutes.
    A project can list several Sentry projects, separated by commas (an app's web,
    Android and iOS projects, say): the card adds them up and splits the count by
    project, and Details shows each one.
  - **Coolify**: each linked app's container status and recent deployments, every
    5 minutes, plus whether the servers are reachable. A failed deploy sends an alert.
    The project editor lists Coolify's apps and fills in their URL and repo.
  - Settings are environment variables, all optional: see the Monitor section of
    `.env.example`. "Send a test alert" checks email and push. The checks assume one
    instance of the site; set `MONITOR_ENABLED=false` on any extra instance.

- **Health**: `GET /health`, served by
  [@devotion/monitor](https://github.com/devotion-software/monitor) with a database
  check. Anyone gets `{ ok, status }` (HTTP 503 if the database is down); a request
  with `Authorization: Bearer $MONITOR_TOKEN` also gets the version, commit and checks.

- **Brand assets**: `/assets`, admin only (signed-out visitors are sent to sign in
  and back). Guidelines, colours, typography and every icon, with downloads as SVG,
  PNG (16 to 1024 px), ICO, ICNS, and a ZIP per project or of everything. PNGs, ICOs,
  ICNSs and ZIPs are made from the SVGs on request (with sharp) and cached in memory.
  To update the icons, change them in `../devotion-assets`, then run
  `scripts/sync-brand-assets.sh` and commit `brand-assets/`.

## Develop

```sh
cp .env.example .env
bun install
bun run db:up        # MariaDB on :3314, Mailpit on :8029
bun run db:migrate
bun run dev          # http://localhost:5183
```

Email in development goes to Mailpit: open http://localhost:8029 to see the
messages and admin codes.

After changing `server/schema.ts`, run `bun run db:generate` to create a migration.

`bun test` runs the tests (the monitor's lockfile parsers).

## Deploy (Coolify)

1. Set the app's build pack to **Dockerfile**. It listens on port **3000**.
2. Add a **MariaDB** resource and set `DATABASE_URL` to its internal connection string.
3. Set the environment variables:
   - `DATABASE_URL`
   - `ADMIN_EMAIL=joe@devotion.software`
   - `RESEND_API_KEY`: from Resend, with `devotion.software` verified as a sending domain
   - `EMAIL_FROM`, e.g. `Devotion Software <hello@devotion.software>`
   - `MONITOR_TOKEN` (`openssl rand -hex 32`): unlocks the details on `/health`.
     Save the same token on the website's project in the monitor, with its health
     URL set to `https://devotion.software/health`.
   - For the monitor (optional): `SITE_URL`, `GITHUB_TOKEN`, `SENTRY_AUTH_TOKEN`,
     `SENTRY_ORG`, `SENTRY_URL`, `COOLIFY_URL`, `COOLIFY_TOKEN`, `NTFY_URL`, `NTFY_TOKEN`
4. Leave Coolify's own health check **off**: the Dockerfile's `HEALTHCHECK` asks
   `/health` with Bun, because the image has no curl or wget for Coolify's check.
   Turn on **Include Source Commit in Build** so `SOURCE_COMMIT` reaches the
   container and `/health` shows it.
5. Deploy. Migrations run before the server starts.

## Caching

Cloudflare caches `styles.css`, `main.js` and `projects.json` for 4 hours. When you
change one, bump its `?v=` number in `index.html` (or `PROJECTS_URL` in `main.js` for
`projects.json`) so visitors get the new version.
