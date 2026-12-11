# Deploying Remi

Two deployables:

- **client** — a static Vite build (`client/dist`) served to browsers.
- **server** — a Node.js process serving the API, Socket.IO and the built client.

## 1. Prepare the database

Provide a Postgres instance and set `DATABASE_URL` (include `?sslmode=require`
in production — the server refuses to boot otherwise). Apply migrations:

```bash
npm run db:migrate --workspace=server
```

## 2. Build

```bash
npm ci
npm run build        # builds shared, then server (tsc) and client (vite)
```

## 3. Run the server

The server reads `server/.env` (or real environment variables) and starts an
HTTP + Socket.IO listener.

```bash
NODE_ENV=production node server/dist/server/src/index.js
```

### Docker

`server/Dockerfile` builds the server and bundles the client bundle. It is
wired into `docker-compose.yaml` behind an opt-in profile:

```bash
# Set a secret first
export JWT_SECRET="$(openssl rand -hex 32)"

docker compose --profile app up -d --build

# Apply migrations once against the running Postgres
docker compose exec app npm run db:migrate --workspace=server
```

Migrations are never applied automatically at boot.

Production environment checklist:

- `JWT_SECRET` — a fresh 32+ char random value (`openssl rand -hex 32`).
- `DATABASE_URL` — with `?sslmode=require`.
- `CORS_ORIGIN` — the exact public origin(s); never `*`.
- `TRUST_PROXY_HOPS` — the **exact** number of reverse proxies in front of the
  process (e.g. `1` behind one Cloudflare/nginx layer). Wrong values allow
  `X-Forwarded-For` spoofing.
- `NODE_ENV=production`.
- `ADMIN_ACCOUNT_IDS` — optional. Comma-separated **account** ids allowed into the read-only
  `/admin` diagnostics panel; unset or empty disables it entirely (it never opens access). See
  [admin.md](./admin.md).

Terminate TLS at your reverse proxy and forward WebSocket upgrades to the
server for `/socket.io`.

### Hardening checklist

Example systemd, nginx and backup files live in [`deploy/`](../deploy/README.md),
together with install steps and the manual server checklist. In particular,
when nginx runs on the same host, set `HOST=127.0.0.1` in `server/.env` so the
app does not listen on `0.0.0.0`; keep `TRUST_PROXY_HOPS=1` paired with the
nginx config, which overwrites `X-Forwarded-For`.

## 4. Deploy the client

The client builds to `client/dist`. It can be served as static files by the
server itself (the server already serves `client/dist`), or deployed
separately to Cloudflare:

```bash
npm run build --workspace=client
npx wrangler deploy --config client/wrangler.json
```

When the client is hosted separately from the server, point the client at the
API origin and make sure that origin is listed in the server's `CORS_ORIGIN`.

## Scaling

Live rooms, sessions and game state live in the server process. **Run a single
instance.** If you need more, use sticky sessions so a player's socket always
lands on the instance holding their game, and drain (stop accepting new
connections) before replacing an instance. True horizontal scaling needs the
state externalised (Redis adapter / shared store) — future work.
