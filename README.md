# devotion.software

The Devotion Software website, plus a small Bun server that stores contact form
messages and serves an admin inbox.

| Path | What it is |
| ---- | ---------- |
| `public/` | The site: `index.html`, `main.js`, `styles.css`, `projects.json`, and the admin page (`admin.html`, `admin.js`, `admin.css`) |
| `server/` | Bun server: static files, `POST /api/contact`, and the `/api/admin/*` endpoints |
| `drizzle/` | SQL migrations, applied automatically on start |
| `private/` | Pages that need an admin session (`assets.html`), never served as static files |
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

## Deploy (Coolify)

1. Set the app's build pack to **Dockerfile**. It listens on port **3000**.
2. Add a **MariaDB** resource and set `DATABASE_URL` to its internal connection string.
3. Set the environment variables:
   - `DATABASE_URL`
   - `ADMIN_EMAIL=joe@devotion.software`
   - `RESEND_API_KEY`: from Resend, with `devotion.software` verified as a sending domain
   - `EMAIL_FROM`, e.g. `Devotion Software <hello@devotion.software>`
4. Deploy. Migrations run before the server starts.

## Caching

Cloudflare caches `styles.css`, `main.js` and `projects.json` for 4 hours. When you
change one, bump its `?v=` number in `index.html` (or `PROJECTS_URL` in `main.js` for
`projects.json`) so visitors get the new version.
