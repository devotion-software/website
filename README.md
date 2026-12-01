# devotion.software

The Devotion Software website, plus a small Bun server that stores contact form
messages and serves an admin inbox.

| Path | What it is |
| ---- | ---------- |
| `public/` | The site: `index.html`, `main.js`, `styles.css`, `projects.json`, and the admin page (`admin.html`, `admin.js`, `admin.css`) |
| `server/` | Bun server: static files, `POST /api/contact`, and the `/api/admin/*` endpoints |
| `drizzle/` | SQL migrations, applied automatically on start |

## How it works

- **Contact form**: posts to `/api/contact`. The message is saved to MariaDB and
  emailed to `ADMIN_EMAIL`, with reply-to set to the sender. A hidden honeypot
  field and a per-IP limit (5 per 10 minutes) keep spam down.
- **Admin**: `/admin`. Click "Email me a code" and a 6-digit code is sent to
  `ADMIN_EMAIL`. It lasts 10 minutes, allows 5 tries, and signing in gives a
  30-day session cookie. From there you can read, reply to and delete messages.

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
