# Setting up Cloudflare

My Media Shelf will run entirely on Cloudflare: one **Worker** serves the site and the `/api` routes,
**D1** holds accounts, profiles, friends, the title catalog, imports and summaries, and **R2** holds each
person's minimized history files (`history/<user_id>/<app>.json.gz`) and profile pictures.

The Worker lives in [`worker/`](../worker); the record shapes it accepts live in [`shared/`](../shared).
So far it stores history files, looks up YouTube titles, and serves the cloud build of the site, whose YouTube
stats are computed in the browser. The rest arrives as the Python backend is ported.

Run every command below from the `worker` folder:

```
cd worker
npm ci
```

## Part A: set up the account (do this now)

1. **Create the account** at <https://dash.cloudflare.com/sign-up>. The free plan is enough to start.

2. **Turn on R2.** In the dashboard, open **R2 Object Storage** and follow the steps to enable it.
   Cloudflare asks for a payment method even on the free tier (10 GB stored and generous reads/writes
   free each month).

3. **Sign Wrangler in:**

   ```
   npx wrangler login
   ```

   A browser window opens; click **Allow**. Check it worked with `npx wrangler whoami`.

4. **Create the database.** Pick the location nearest most of your users (`enam` = eastern North America):

   ```
   npx wrangler d1 create my-media-shelf --location enam
   ```

   It prints a `database_id`. Open [`worker/wrangler.toml`](../worker/wrangler.toml) and replace the
   placeholder `00000000-0000-0000-0000-000000000000` with it. (If Wrangler offers to add the binding
   to your config for you, say no: it's already there.)

5. **Create the tables** in the real database:

   ```
   npx wrangler d1 migrations apply DB --remote
   ```

   It lists `0001_accounts.sql`, `0002_profiles_social.sql`, `0003_catalog_imports_summaries.sql`; type `y`.

6. **Create the bucket:**

   ```
   npx wrangler r2 bucket create my-media-shelf
   ```

   Leave it private: don't turn on public access or an `r2.dev` URL. Only the Worker reads it.

7. **Commit the `database_id` change** in `wrangler.toml` (it's an id, not a secret).

That's everything the account needs for now.

## Part B: the first deploy (wait until the API is ported)

Deploying puts the site on a public `https://my-media-shelf.<your-subdomain>.workers.dev` address.
Until the API is ported, its pages will load but show errors, so there's no need to deploy yet.
When it's time:

```
cd ../frontend && npm ci && npm run build:cloud && cd ../worker
npx wrangler deploy
```

Check it: `https://my-media-shelf.<your-subdomain>.workers.dev/api/health` should say `{"ok":true}`.
To take it down again: `npx wrangler delete`.

### Before the first deploy: accounts

Accounts need the site's own domain (for email links and the sender address) and four secrets.

1. **Domain and email.** Add your domain to Cloudflare, then dashboard → **Email Service** → set up sending
   for it. In [`worker/wrangler.toml`](../worker/wrangler.toml) fill in `SITE_URL` (e.g. `https://example.com`)
   and `MAIL_FROM` (e.g. `no-reply@example.com`).
2. **Secrets** (typed into the prompt; never in a file, chat or commit):

   | Secret | What it is |
   |---|---|
   | `ACCOUNTS_KEY` | 32 random bytes, base64url: encrypts 2FA secrets. Make a new one for production, never reuse the local one |
   | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | "Continue with Google" (the same Google client as local) |
   | `YOUTUBE_API_KEY` | YouTube title lookups |

   ```
   npx wrangler secret put ACCOUNTS_KEY
   ```
3. **Google console** → APIs & Services → Credentials → your OAuth client → Authorized redirect URIs:
   add `https://<your domain>/api/account/google/callback` (and `http://localhost:8787/api/account/google/callback`
   for local runs).

### Later, as features move over

- **Other site keys** (TMDB, Steam, Last.fm) go in the same way: `npx wrangler secret put TMDB_TOKEN`.

- **New migration files** (`worker/migrations/0004_...` and later) must reach the real database before the
  Worker that needs them is deployed. The GitHub Actions deploy will do this; until it exists, nothing
  uses the real database, so there's nothing to run by hand.
- **Your own domain:** dashboard → **Workers & Pages** → `my-media-shelf` → **Settings** → **Domains & Routes**.
- **Logs:** leave Workers Logs off unless you're debugging; the Worker never logs tokens, emails, IPs or
  request bodies, and logs shouldn't either.
- **GitHub:** add the new `worker` CI check to the required checks for `main` (Settings → Branches).

## Working locally (no account needed)

```
python ../scripts/worker_dev.py   # builds the site, applies the migrations to a local D1, serves it at http://localhost:8787
npm test        # runs the Worker tests inside the Workers runtime with a throwaway D1 and R2
```

`scripts/worker_dev.py` is `npm run dev` plus the site's secrets (`ACCOUNTS_KEY`, the Google client, the YouTube
key), read from your keychain and handed to Wrangler for that run only (never written to a file). After changing
frontend code, stop it (Ctrl+C) and run it again: Wrangler reads the site's file list when it starts.

Locally, account emails aren't sent: the terminal shows each one's address and subject, and a `Text:` line with
the path of a file holding the email (open it for the confirmation or reset link). For frontend work,
`npm run dev:cloud` in `frontend/` serves the cloud build with hot reload against that Worker.

In the cloud build your browser does the work: Add an app reads the Takeout .zip in the page, only the
minimized history file is uploaded, and the stats are computed in a Web Worker and kept in the browser
(IndexedDB) for up to 30 days so the next visit opens quickly.

Local data lives in `worker/.wrangler/` (gitignored). Delete that folder to start fresh.

Sign up on the local site like anyone would; the confirmation link appears in the Worker's terminal.
