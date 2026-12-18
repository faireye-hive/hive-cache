# Hive Moderation Dashboard

Responsive moderation workspace for reviewing Hive posts, investigating flagged content, managing moderation lists, and syncing fresh data from HAFSQL or Hive RPC.

The Statistics view combines local moderation/cache indicators with read-only network analytics fetched directly from Hive's HAF Stats API at `https://api.hive.blog/haf-stats-api/`. The daily-active-users route uses its endpoint-specific `from_date`, `granularity`, and `operation_types` parameters. The view also shows content and vote trends, engagement, active accounts, and HP concentration.

## Review workflow

- **Recent Posts:** switch between grid and list, or filter across the local cache.
  Press **Ctrl+K** (Windows/Linux) or **Command+K** (macOS) to jump to search.
- **Flagged:** flags are a per-post review queue stored in the current browser.
  You can review an item even after it ages out of the server's cache.
- **Account Investigation:** open an author's name to see public Hive evidence.
  Independent sources can load or be retried separately.
- **Cache tools:** temporary post refresh and browser reputation lookups are
  separate actions. **Reset local workspace** asks before clearing your local
  flags, hidden users and moderation settings. It does not clear the bundled snapshot.
- Hive writes such as downvotes and blacklist broadcasts still require an
  explicit review and approval in Hive Keychain, not a dashboard click alone.

## Development

Use Node.js 24 LTS. Install the locked dependencies, then start the dashboard:

```sh
npm ci
npm run dev
```

Open `http://localhost:5174` (Vite). Express listens on port `3000` by default.
Vite proxies API and cache requests to Express. Both development listeners bind to
loopback by default; do not expose the Vite development server to the Internet.

```sh
npm run lint
npm test
npm run build
```

Charts and dashboard icons are bundled locally. Charts load only when there is
a dataset to display, so the moderation interface does not wait for a script CDN.

## Production

```sh
npm run build
npm start
```

Express serves the dashboard and the optional HAFSQL read API. Set `PORT`
or `HIVE_CACHE_HOST` to change the listener. On Render, the service binds to
the public interface when `RENDER=true`.

- **Hive RPC:** the browser calls public read-only Hive methods directly. The
  RPC protocol uses HTTP POST for these queries; it does not sign or broadcast
  any operation. This mode does not need Express.
- **HAFSQL:** the browser calls `GET /api/hafsql/posts` on Express. Express
  runs a fixed, bounded PostgreSQL SELECT and returns the rows. Connection
  details live only on the server. Static-only hosting such as GitHub Pages
  cannot run this API; use the built dashboard served by Express for HAFSQL.
- Neither path requires Keychain or an admin token. Neither writes
  `data.json`, `reputations.json`, or anything to Hive. There is no scheduled
  server sync. The old write routes are retired.

## Temporary browser cache

Post refreshes merge by author and permlink, keeping existing local moderation
IDs and the last seven days of posts. A successful refresh writes one snapshot
to IndexedDB in the current browser; it expires after **one hour**. On expiry
the dashboard falls back to the read-only bundled snapshot. The local snapshot
is used across reloads, and a failed fetch or database transaction preserves
the previous valid snapshot. HAFSQL responses and browser snapshots are bounded
in size; the interface identifies partial results.
