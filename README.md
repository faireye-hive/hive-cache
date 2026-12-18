# Hive Moderation Dashboard

Responsive moderation workspace for reviewing Hive posts, investigating flagged content, managing moderation lists, and syncing fresh data from HAFSQL or Hive RPC.

The Statistics view combines local moderation/cache indicators with read-only network analytics fetched directly from Hive's HAF Stats API at `https://api.hive.blog/haf-stats-api/`. The daily-active-users route uses its endpoint-specific `from_date`, `granularity`, and `operation_types` parameters. The view also shows content and vote trends, engagement, active accounts, and HP concentration.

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

Express serves the built dashboard and its API/cache files. Set `PORT` or
`HIVE_CACHE_HOST` in the service environment to change the listener. Render
uses a public listener by default when `RENDER=true`. Use
`HIVE_CACHE_AUTO_SYNC=false` for an offline smoke test with the bundled cache.

- Public visitors can read and filter the cache. Remote writes to the shared
  server cache are disabled unless an operator authenticates separately.
- On a directly connected loopback dashboard, same-origin cache sync is
  available without publishing a secret. Do not use a public development proxy
  to expose that interface.
- Set `HIVE_CACHE_ADMIN_TOKEN` only in the server environment if remote operator
  writes are needed. A random 32-byte value (for example, from
  `openssl rand -hex 32`) is suitable. Send it as an Authorization Bearer
  token from a trusted operator client over HTTPS; never add it to browser
  storage, Vite environment variables, or this repository.
- Hive Keychain is used for Hive actions. It does not give a browser permission
  to write the server's shared cache.

## Cache retention

A successful RPC sync merges recent posts with existing ones and retains a
rolling 168-hour window. Posts outside that window are discarded at sync time,
not at startup; a failed fetch or write leaves the existing file untouched.
HAFSQL refreshes the selected recent window (at most seven days). The bundled
snapshot is a starting point, not a live backup.

A static-only host does not run the Express API. Use an Express deployment for
server-side cache synchronization.
