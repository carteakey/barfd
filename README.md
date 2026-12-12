# barfd — Better Alternative RFD

**barfd** is a fast, less-distracting frontend for Hot Deals posted on <https://forums.redflagdeals.com>, with a built-in deal follow-up tracker and a native [Model Context Protocol](https://modelcontextprotocol.io) endpoint.

It is a fork of [`davegallant/rfd-fyi`](https://github.com/davegallant/rfd-fyi), and the standalone MCP server that used to live in `carteakey/rfd-mcp` has been merged into this repository as the `/mcp` Pages Function.

The frontend is a Vite/Vue 3 app. Cloudflare Pages serves the static output, Pages Functions serve `/topics.json`, `/enrichment.json`, `/activity.json`, `/html`, `/health.json`, `/mcp`, `/api/tracker`, `/api/pins`, `/admin/refresh`, and `/admin/enrich` from Cloudflare KV, and a scheduled Cloudflare Worker refreshes cached topics to avoid excessive requests to RedFlagDeals itself.

## Features

### Deal table and mobile cards

- **Desktop:** a dense, sortable table that fills wide screens (fluid by default; *wide* and *compact* widths in Settings). Optional `Expires`, `Tags` and `Votes` columns, plus a `Track` action in the links column, appear progressively as the window gets wider and drop out as it narrows, so the table never scrolls sideways on a laptop.
- **Mobile (≤768px):** each deal is a card with score, retailer, freshness and expiry, a wrapping title, tags, and compact stats, with no horizontal scrolling down to 320px.
- **Hot / Buzzing right now:** the scheduled refresh tracks rolling 3-hour reply velocity into `/activity.json` (with an instant velocity heuristic fallback). Actively discussed deals show a **Hot** status badge (with recent reply burst, e.g. `+24`), can be filtered with the **Hot now** status-bar pill, and can be ranked first with **Sort: Buzzing**.
- **Keyboard:** `/` filter, `j`/`k` move the selection, `o` open, `p` pin/unpin, `P` pinned-only view, `t` log/track, `a` archive, `b` My deals, `?` help.

### Pinned deals

Pin interesting deals in one click (or press `p`) to keep them highlighted at the top of the feed, immune to **Hide seen**, and filterable via the header pin button (`P`). Each pin stores a lightweight snapshot (`barfd-pinned-deals-v1`) so deals remain clickable as an **Off feed** row even after they age off `/topics.json`. When `MCP_AUTH_TOKEN` is configured, pins sync across devices via `/api/pins` and are available to the MCP pin tools.

### My deals & follow-up tracker

Log deals you bought/used in two seconds — enter optional **Spent ($)** and **Saved ($)** and auto-archive (and unpin) from the feed in one shot — or switch to **Follow up** for cashback, sign-up bonuses, bill credits, rebates, gift-card bonuses, trials to cancel, and price matches. The **My deals** drawer (`b`) shows **Due**, **Waiting ($)**, **Saved ($)**, and **Spent ($)** totals across All time, This month, or This year.

- **Local by default:** the list lives in your browser's `localStorage` (`barfd-tracked-deals-v1`) and works with no server configuration.
- **Optional sync:** when the server has `MCP_AUTH_TOKEN` set, paste the same token into Settings and the list is merged with `/api/tracker` in KV, so it follows you across devices and is visible to the MCP tracker tools.
- **Calendar export:** download any follow-up as an `.ics` event.

### Native MCP endpoint (`/mcp`)

barfd speaks MCP over **Streamable HTTP** at `/mcp` (JSON-RPC over `POST`; `GET /mcp` returns discovery metadata). It reads the same cached topics and tags as the web app, so it never calls RedFlagDeals itself.

| Tools | Access | Purpose |
| --- | --- | --- |
| `search_deals`, `get_deal`, `list_top_dealers`, `deal_stats` | Public, read-only | Search and inspect current deals, filter by text, retailer, tag, freshness and score |
| `monitor_search`, `check_monitors`, `list_monitors`, `delete_monitor` | Bearer token | Saved searches you can re-check for new matches |
| `track_deal`, `log_used_deal`, `list_tracked_deals`, `update_tracked_deal`, `delete_tracked_deal` | Bearer token | Log used deals (spent/saved) and manage follow-ups |
| `pin_deal`, `list_pinned_deals`, `unpin_deal` | Bearer token | Pin, list, and unpin deals shared with the web UI |

Personal tools are only listed, and only run, for requests carrying `Authorization: Bearer <MCP_AUTH_TOKEN>`; without a token they stay hidden. Regex search (`/pattern/flags`) is likewise limited to authenticated callers — others get a literal match. Settings → MCP in the app generates these snippets for your own origin and token.

**Claude Code**

```sh
claude mcp add --transport http barfd https://<your-domain>/mcp
# with personal tools:
claude mcp add --transport http barfd https://<your-domain>/mcp \
  --header "Authorization: Bearer $MCP_AUTH_TOKEN"
```

**Antigravity** (`mcp_config.json`)

```json
{
  "mcpServers": {
    "barfd": {
      "serverUrl": "https://<your-domain>/mcp",
      "headers": { "Authorization": "Bearer <MCP_AUTH_TOKEN>" }
    }
  }
}
```

**Cursor** (`~/.cursor/mcp.json` or `.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "barfd": {
      "url": "https://<your-domain>/mcp",
      "headers": { "Authorization": "Bearer <MCP_AUTH_TOKEN>" }
    }
  }
}
```

Drop the `headers` entry to use only the public tools.

### Optional configuration

| Variable | Where | Effect |
| --- | --- | --- |
| `MCP_ENABLED` | Pages binding / Compose env | `/mcp` is on unless this is `false` or `0`. Compose defaults it to `true`. |
| `MCP_AUTH_TOKEN` | Pages secret / Compose env | Unlocks the personal MCP tools plus `/api/tracker` and `/api/pins` sync. Unset, all are off (`/api/tracker` and `/api/pins` answer `501`). |
| `VITE_UMAMI_URL` | Build time | Umami script URL, e.g. `https://umami.example.com/script.js`. |
| `VITE_UMAMI_WEBSITE_ID` | Build time | Umami website ID. Analytics are injected only when **both** Umami variables are set; the build then adds that origin to the CSP in `dist/_headers`. |

On Cloudflare Pages, set the token as a secret:

```sh
npx wrangler pages secret put MCP_AUTH_TOKEN --project-name rfd-fyi
```

Use a long random value (for example `openssl rand -hex 32`); it is the only credential guarding your tracker and monitors.

## Architecture

```mermaid
flowchart TD
  Browser[Browser] -->|GET /| Pages[Cloudflare Pages static assets]
  Browser -->|GET /topics.json| TopicsFn[Pages Function: /topics.json]
  Browser -->|GET /enrichment.json| EnrichFn[Pages Function: /enrichment.json]
  Browser -->|GET /html| HtmlFn[Pages Function: /html]
  Browser -->|GET /health.json| HealthFn[Pages Function: /health.json]
  Browser -->|GET/PUT /api/tracker<br/>bearer token| TrackerFn[Pages Function: /api/tracker]
  Browser -->|GET/PUT /api/pins<br/>bearer token| PinsFn[Pages Function: /api/pins]
  McpClient[MCP client] -->|POST /mcp| McpFn[Pages Function: /mcp]

  TopicsFn -->|read topics.json| KV[(Cloudflare KV: TOPICS_KV)]
  EnrichFn -->|read enrichment.json| KV
  HtmlFn -->|read topics.json + enrichment.json| KV
  HealthFn -->|read refresh-status.json| KV
  TrackerFn -->|read/write tracker| KV
  PinsFn -->|read/write pins| KV
  McpFn -->|read topics + enrichment<br/>read/write monitors + tracker + pins| KV

  Enricher[Enricher<br/>tools/enricher + LiteLLM] -->|GET topics + enrichment| TopicsFn
  Enricher -->|POST /admin/enrich| EnrichAdmin[Pages Function: /admin/enrich]
  EnrichAdmin -->|write enrichment.json| KV

  Cron[Cloudflare Cron Trigger<br/>every 10 minutes] --> RefreshWorker[Scheduled Worker: rfd-fyi-refresh]
  RefreshWorker -->|fetch topic pages| RFD[RedFlagDeals API]
  RefreshWorker -->|fetch redirect rules| Redirects[Redirect rules JSON]
  RefreshWorker -->|write topics.json| KV

  AdminPages[Manual refresh<br/>POST /admin/refresh] --> TopicsRefreshFn[Pages Function: /admin/refresh]
  AdminWorker[Manual refresh<br/>GET /refresh] --> RefreshWorker
  TopicsRefreshFn -->|fetch topic pages| RFD
  TopicsRefreshFn -->|fetch redirect rules| Redirects
  TopicsRefreshFn -->|write topics.json| KV
```

## Cloudflare deployment

Install dependencies and log in to Cloudflare:

```sh
npm ci
npx wrangler login
```

Create a KV namespace and a preview namespace:

```sh
npx wrangler kv namespace create TOPICS_KV
npx wrangler kv namespace create TOPICS_KV --preview
```

Copy the returned namespace IDs into both:

- `wrangler.toml`
- `worker/wrangler.toml`

Build and deploy the Pages app:

```sh
npm run build
npm run pages:deploy
# or
npm run build && just deploy-pages
```

Deploy the scheduled refresh Worker:

```sh
npm run worker:deploy
# or
just deploy-worker
```

Deploy both:

```sh
just deploy
```

The Worker runs every 10 minutes and writes the latest topics to KV. Pages reads that cached JSON at `/topics.json` and renders a no-JavaScript view at `/html`. `/health.json` reports the status of the last refresh.

## Deal tags

Deals can be tagged with a closed vocabulary (`computing`, `grocery`, `dining`, `telecom`, …) by an LLM — `minimax-m3` through a LiteLLM proxy by default, or a local Ollama. Because Cloudflare Workers cannot reach a LAN, the tagger pushes results in rather than being called: see [`tools/enricher/`](tools/enricher/README.md).

Tags live in their own KV key and are served from `/enrichment.json`, which the frontend joins onto topics by `topic_id`. `/topics.json` is unchanged, and the app renders normally when no tags exist. Click a tag chip — or type `#gaming` into the filter box — to filter by tag.

## Self-hosted Docker Compose

Docker Compose runs the Pages app and a small refresh service locally, using a persistent local KV volume instead of Cloudflare. The first refresh runs after the app is ready, and subsequent refreshes run every 10 minutes by default.

From the repository root:

```sh
docker compose up
```

Open <http://localhost:8788>. The cache survives container restarts in the `rfd-state` volume. Use `docker compose down -v` only when you also want to remove the cached topics.

The defaults can be overridden with environment variables or a `.env` file (by default, the listener binds to `127.0.0.1`):

```text
RFD_HOST=127.0.0.1
RFD_PORT=8788
RFD_REFRESH_SECRET=local
RFD_REFRESH_INTERVAL_SECONDS=600
RFD_BASE_URL=https://forums.redflagdeals.com
REDIRECTS_URL=https://raw.githubusercontent.com/davegallant/rfd-redirect-stripper/main/redirects.json
MCP_ENABLED=true
MCP_AUTH_TOKEN=
```

`MCP_ENABLED` and `MCP_AUTH_TOKEN` are passed to the app as Wrangler bindings; the token is bound only when it is non-empty and is never logged. With `MCP_AUTH_TOKEN` set, the MCP endpoint is at <http://localhost:8788/mcp> and tracker sync works against the local KV volume. Put the token in `.env` rather than on the command line so it stays out of shell history, and keep `.env` out of git.

Optional manual refresh endpoints:

```sh
# For the Pages /admin/refresh endpoint
npx wrangler pages secret put REFRESH_SECRET --project-name rfd-fyi
curl -X POST -H "Authorization: Bearer $REFRESH_SECRET" https://<your-pages-domain>/admin/refresh

# For the Worker /refresh endpoint
npx wrangler secret put REFRESH_SECRET --config worker/wrangler.toml
curl -H "Authorization: Bearer $REFRESH_SECRET" https://rfd-fyi-refresh.<your-subdomain>.workers.dev/refresh
```

## Tests and checks

Run the unit test suite:

```sh
npm test -- --run
```

Run coverage:

```sh
npm run test:coverage -- --run
```

Run linting and a production build:

```sh
npm run lint
npm run build
```

GitHub Actions runs `npm ci`, tests, linting, and build on every push and pull request.

## Local Development

### Full Cloudflare Pages local dev

Run the Cloudflare Pages build locally, including Pages Functions:

```sh
npm run pages:dev
```

On Nix systems, `just dev` also supplies `/etc/ssl/certs/ca-certificates.crt`
to Workerd when `SSL_CERT_FILE` is unset, so local Functions can make outbound
HTTPS requests. An existing `SSL_CERT_FILE` value takes precedence.

Wrangler serves the app at:

```text
http://localhost:8788
```

Local Pages KV starts empty, so the app may initially show no deals. Seed local KV by calling the manual refresh endpoint in another shell:

```sh
curl -X POST -H "Authorization: Bearer dev" http://localhost:8788/admin/refresh
```

A successful refresh returns something like:

```json
{"refreshed":120}
```

After that, these local endpoints should return populated data:

```text
http://localhost:8788/topics.json
http://localhost:8788/html
http://localhost:8788/health.json
```

### Refresh Worker local dev

To run the scheduled refresh Worker locally:

```sh
npm run worker:dev
```

### Frontend-only Vite dev

For frontend work with hot reload, run Wrangler and Vite side by side:

```sh
npm run pages:dev   # Functions, KV, /mcp and /api/tracker on :8788
npm run serve       # Vite on :3000
```

The Vite dev server proxies `/mcp`, `/api`, `/topics.json`, `/enrichment.json`, `/health.json`, and `/html` to `http://127.0.0.1:8788`, so the app, the tracker sync and the MCP endpoint all behave as in production. Point it elsewhere with `VITE_API_PROXY_TARGET` (`VITE_API_ORIGIN` still works as an older name) — for example, to browse live deals without seeding local KV:

```sh
VITE_API_PROXY_TARGET=https://rfd-fyi.pages.dev npm run serve
```

A remote target only has the endpoints that deployment has, so `/mcp` and `/api/tracker` may not be there.

To try the personal MCP tools and tracker sync locally, give Wrangler a token binding:

```sh
npm run build
npx wrangler pages dev dist --kv TOPICS_KV --binding REFRESH_SECRET=dev --binding MCP_AUTH_TOKEN=dev-token
```
