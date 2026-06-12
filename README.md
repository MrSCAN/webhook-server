# webhook-server

A self-hosted webhook server. Captures any HTTP request sent to
`/api/webhook` and streams it to a live dashboard in your browser.
One Node file. No external services. Zero npm dependencies.

- Accepts any method (GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD)
- Accepts any content-type and any body up to 1 MB
- Live updates over Server-Sent Events
- Browser holds the last 25 requests in memory; nothing stored server-side
- Sensitive headers redacted before display

## Free hosted instance

A public instance is available for free at
**<https://webhook-server-blue.vercel.app/>** — use it to test webhooks
without any limits, signups, rate caps, or hidden gotchas. Point any
provider (Stripe, GitHub, Shopify, your own service, …) at
`https://webhook-server-blue.vercel.app/api/webhook` and watch requests
land on the dashboard in real time.

> Heads up: the hosted instance is public and unauthenticated. Don't send
> production secrets or PII through it — spin up your own copy (see below)
> for anything sensitive.

## Contributing

Contributions are welcome via the standard GitHub flow:

1. Fork the repository
2. Create a feature branch (`git checkout -b my-change`)
3. Commit your changes with a clear message
4. Push to your fork and open a pull request against `main`
5. Respond to review feedback; once approved it gets merged

Bug reports and feature requests are equally welcome — open a GitHub
issue with steps to reproduce or a short description of the use case.

## Project layout

```
src/
└── server.js               full server: webhook capture, SSE bus, dashboard
scripts/
├── send-test-webhook.mjs   curl-style helper for one-off requests
└── send-demo-events.mjs    fire a batch of mixed-method demo requests
openapi.yaml                full API schema
.env.example                copy to .env
```

## Run locally

```bash
cd webhook-server
npm start
```

You'll see:

```
Dashboard: http://localhost:3000/
Webhook:   http://localhost:3000/api/webhook
Stream:    http://localhost:3000/api/stream
Health:    http://localhost:3000/api/healthz
```

Open <http://localhost:3000/> in your browser. No login required.

For dev with auto-reload on changes:

```bash
npm run dev
```

## Send test requests

The webhook endpoint accepts anything — no signing, no shared secret. Use
`curl`, the helper scripts, or any tool you like.

```bash
# Plain JSON POST
curl -X POST http://localhost:3000/api/webhook \
  -H 'content-type: application/json' \
  -d '{"hello":"world"}'

# Using the helper (defaults to JSON POST)
node scripts/send-test-webhook.mjs http://localhost:3000/api/webhook

# GET with query params
node scripts/send-test-webhook.mjs http://localhost:3000/api/webhook \
  --method GET --query source=stripe --query event=charge.succeeded

# DELETE with a custom header
node scripts/send-test-webhook.mjs http://localhost:3000/api/webhook \
  --method DELETE --header "X-Customer-ID: cus_123"

# Form-encoded POST
node scripts/send-test-webhook.mjs http://localhost:3000/api/webhook \
  --content-type "application/x-www-form-urlencoded" \
  --data '"name=alice&action=signup"'

# Fire 10 mixed demo requests
node scripts/send-demo-events.mjs http://localhost:3000/api/webhook 10
```

Each request pops into the dashboard within ~50 ms with method, path, query,
headers (sensitive ones redacted), and body (pretty-printed if JSON).

## Environment variables

| Name | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | Bind port |
| `HOST` | `0.0.0.0` | Bind host |
| `MAX_BODY_BYTES` | `1048576` | Max accepted body size in bytes |

## API

The full contract lives in [`openapi.yaml`](./openapi.yaml). Quick reference:

| Method | Path | Purpose |
| --- | --- | --- |
| `*` | `/api/webhook` | Capture any incoming request |
| `GET` | `/api/healthz` | Liveness probe |
| `GET` | `/api/stream` | SSE stream of captured requests |
| `GET` | `/` | Live HTML dashboard |

Captured-request shape emitted on `/api/stream`:

```json
{
  "requestId": "8214d37a-e84b-498b-b7a9-b732a2c3e458",
  "receivedAt": 1781180039668,
  "method": "POST",
  "path": "/api/webhook",
  "query": { "source": "stripe" },
  "headers": {
    "content-type": "application/json",
    "authorization": "[REDACTED]"
  },
  "bodyText": "{\"hello\":\"world\"}",
  "bodyJson": { "hello": "world" },
  "bytes": 17,
  "remoteAddress": "203.0.113.42"
}
```

## Deploy anywhere that runs Node

This is a plain Node 20+ app with no dependencies. Examples:

**systemd service**

```ini
[Service]
ExecStart=/usr/bin/node /opt/webhook-server/src/server.js
Environment=PORT=3000
Restart=always
User=webhook
```

**Docker (one-liner)**

```bash
docker run --rm -it -p 3000:3000 \
  -v "$PWD:/app" -w /app node:20-alpine \
  node src/server.js
```

**PM2**

```bash
pm2 start src/server.js --name webhook-server
```

**Behind a reverse proxy (Caddy)**

```
webhooks.example.com {
  reverse_proxy localhost:3000 {
    flush_interval -1
  }
}
```

The `flush_interval -1` line is important — it disables proxy buffering so
SSE events arrive in real-time. Equivalent for nginx is
`proxy_buffering off;` and `proxy_set_header Connection '';`.

## Security model

All endpoints — ingest, dashboard, and SSE stream — are unauthenticated.
This is fine for local development or behind a trusted network, but **do
not expose this directly to the internet** without putting a reverse proxy
with auth and/or IP allow-listing in front of it.

Specific protections still in place:

- Strict CSP with a per-response nonce on the dashboard HTML; no external
  scripts or styles
- Security headers on every response: `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`
- Sensitive headers redacted before broadcast: `authorization`, `cookie`,
  `x-api-key`, `x-auth-token`, `proxy-authorization`,
  `x-webhook-signature`
- Body size cap (default 1 MB) enforced as the stream is being read; the
  full body is never materialised if it exceeds the limit
- Nothing is logged to disk by default; structured JSON logs go to stdout
  with no body content

If you need to restrict access, put the service behind a reverse proxy with
basic auth, OAuth, or IP allow-listing.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Requests succeed but don't appear in dashboard | Refresh the dashboard tab — SSE may have disconnected |
| SSE never delivers behind nginx/Caddy | Disable proxy buffering (see deploy notes) |
| `Cannot find module` errors | Requires Node 20+ for `--watch` and built-in fetch |
| `EADDRINUSE` on port 3000 | `lsof -ti:3000 \| xargs kill` or set `PORT=3001` |
