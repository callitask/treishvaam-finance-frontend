# FE-02 — Cloudflare Edge Worker Ecosystem (AEGIS Edge Layer)

**Project:** `treishvaam-finance-frontend` — Worker: `treishfin-seo-worker`
**Route:** `treishvaamfinance.com/*` (sole HTTP entry point)
**Classification:** Internal — Sanitized (no KV IDs, no signing keys)
**Verified against:** `worker/worker.js` (**1,893 lines** — updated through Phase 13.1/13.5/13.7, P0/P0.5/P3.5 & Batch A), `worker/wrangler.toml`, FIN-03 (verified 2026-05-29), Enterprise Architecture Strategy §1–2 — **re-verified line-by-line against live `worker/worker.js` on 2026-11-25**.

> [!NOTE]
> **2026-11-25 verification summary (Phase 13.1/13.5/13.7 + P0/P0.5/P3.5 + Batch A):** ① `/sys/force-update` & `/sys/purge-cache` are locked with constant-time HMAC-SHA-256 `X-Aegis-Ops-Token` (`AEGIS_OPS_SECRET`); ② Phase 13.1/13.5 adds L0 isolate caches (`mtdMemoryCache`, `ipThreatMemoryCache`), static-asset KV bypass, L1 `caches.default` schedule-aligned TTLs (`getEdgeCachePolicy`), L2 6h KV throttle (`KV_WRITE_COOLDOWN_MS`, `__kvUpdatedAt`), `isNeverCacheRequest()` (tightened to `/api/v1/posts/draft` in Batch A), `isAdminMutation()` instant purge, `AbortSignal.timeout(3500)` offline vault, `AbortSignal.timeout(2500)` analytics `202 queued_offline`, and **Crawler Jail**; ③ P0.1 restricts IP-ban bypass strictly to `request.cf?.botManagement?.verifiedBot === true` (no spoofed-UA bypass); ④ Phase 13.7 adds Non-Destructive Entity Merge Shield (`mergeOntologyJson`, `ensureCanonicalText`) + static 200 fallbacks; ⑤ P3.5 sets **`X-XSS-Protection: 0`** and injects CSP nonces onto `window.__PRELOADED_STATE__`; ⑥ OP-05, OP-14, and OP-18 are **RESOLVED**; `public/_headers` remains on disk (§11, §14).

---

## 1. Overview & Roles

The Worker is a single-file V8-isolate Cloudflare Worker performing six concurrent roles:

| Role | Responsibility |
| :--- | :--- |
| **Zero-Trust API Proxy** | HMAC-SHA-512 signs every backend request; injects tenant/geo headers |
| **AEGIS L4-ADA Checkpoint** | Reads KV threat manifests; blocks or tarpits malicious IPs/JA3 hashes |
| **GEO Router** | Intercepts LLM crawlers; serves KV-cached semantic payloads; bypasses React entirely |
| **SEO Intelligence Layer** | Injects JSON-LD/meta via `HTMLRewriter`; SPA-fallback prevents 404 SEO penalties |
| **Cron Cache Warmer** | Hourly proactive KV sitemap refresh via `scheduled()` |
| **Asset & Static Proxy** | Passes static assets with `Cache-Control` and security headers |

## 2. Configuration & Bindings

```toml
# worker/wrangler.toml (verified)
name = "treishfin-seo-worker"
main = "worker.js"
compatibility_date = "2024-01-01"

[[kv_namespaces]]
binding = "TREISHFIN_SEO_CACHE"   # GEO + sitemap payloads

[[kv_namespaces]]
binding = "AEGIS_THREAT_KV"       # Block/tarpit manifests + MTD route map

[triggers]
crons = ["0 * * * *"]             # Hourly sitemap warmer

[vars]
NEXT_PUBLIC_ENFORCE_STRICT_PRIVACY = "false"
```

> [!WARNING]
> **Worker Secrets — never in `wrangler.toml` or git.** Injected via `npx wrangler secret put`:
> - `AEGIS_EDGE_SECRET` — HMAC-SHA-512 seed. **Must match the backend's `AEGIS_EDGE_SECRET` byte-for-byte.** Mismatch = every proxied request rejected by `AegisEdgeValidationFilter`.
> - `AEGIS_OPS_SECRET` — Constant-time HMAC-SHA-256 secret checked by `isValidOpsToken(request, env)` against the `X-Aegis-Ops-Token` header on `/sys/force-update` and `/sys/purge-cache` (missing/invalid → `403` + `Cache-Control: private, no-store`).
> - `BACKEND_API_URL` — Cloudflare Tunnel URL to Spring Boot backend.
> - `BACKEND_URL` — fallback alias when `BACKEND_API_URL` is absent.

> [!NOTE]
> **KV namespace IDs:** the committed `worker/wrangler.toml` legitimately contains `id` and `preview_id` for both namespaces. Cloudflare KV namespace IDs are non-secret account identifiers (standard IaC practice — required for `wrangler deploy`); this document redacts them as an extra hygiene layer only. The `[vars]` block is IaC-enforced (Phase 6.2 history): the Cloudflare dashboard locks plaintext variables when a wrangler.toml is present.

### 2.1 Cloudflare Tunnel Ingress (`worker/config.yml` — verified)

`cloudflared` tunnel config (tunnel `849d7408-…`, protocol http2):
`backend.treishvaamgroup.com` → `http://treishvaam-nginx:80`, catch-all → 404.
Authentication via the `TUNNEL_TOKEN` environment variable — no credentials file in git.
This file configures the **host-side cloudflared daemon**: ingress changes require a
cloudflared service restart on the production host, **not** `wrangler deploy`. Never delete.

## 3. Request Processing Pipeline

```mermaid
flowchart TD
    REQ["Incoming request — treishvaamfinance.com/*"] --> SYS{"/sys/force-update<br/>or /sys/purge-cache?"}
    SYS -->|yes| OPS{"isValidOpsToken()<br/>X-Aegis-Ops-Token?"}
    OPS -->|No| F403OPS["403 Forbidden (private, no-store)"]
    OPS -->|Yes| CRON["Execute scheduled() or full KV+L1 purge → 200 OK"]
    SYS -->|no| UA["Normalize User-Agent (Google-InspectionTool → Googlebot)<br/>isVerifiedCrawler · isAiBot · clientIp = CF-Connecting-IP"]
    UA --> JAIL{"Crawler Jail<br/>isVerifiedCrawler?"}
    JAIL -->|"Private / mutating / non-SEO"| F403JAIL["403 Forbidden (private, no-store)"]
    JAIL -->|"Static asset"| MTD
    JAIL -->|"Public SEO or Human"| KVLOOK{"isStaticAssetPath?"}
    KVLOOK -->|Yes| MTD["L0 static bypass (0 KV ops) → MTD path translation"]
    KVLOOK -->|No| L0KV["L0 isolate cache (5m) + AEGIS_THREAT_KV<br/>aegis:mtd:manifest · aegis:block:{ip} (bypassed ONLY if verifiedBot===true)"]
    L0KV --> VERDICT{Threat verdict}
    VERDICT -->|BLOCK| F403["403 JSON — Cache-Control: no-store"]
    VERDICT -->|TARPIT| TRAP["Rewrite path → /api/v1/aegis/tarpit/trap (AegisTarpitController)"]
    VERDICT -->|Clean| MTD
    MTD --> SIGN["Inject X-Tenant-ID: finance · X-Visitor-City/Country<br/>X-Aegis-Edge-Signature · X-Aegis-Edge-Timestamp · X-Aegis-Client-IP"]
    SIGN --> ROUTE{Route class}
    ROUTE -->|"AI bot + GET + non-asset"| GEO["handleGeoFeedFromKV → /ai-feed.md (Phase 13.7 merge + static 200 fallback)"]
    ROUTE -->|"/llms.txt · /ai-feed.md · /ontology.json"| GEO
    ROUTE -->|"/sitemap-dynamic/*"| SM["handleDynamicSitemapFromKV"]
    ROUTE -->|"/video-key/{id}"| VKEY["Strict Referer allowlist + .slice() ^[0-9]{1,18}$ → signed key proxy"]
    ROUTE -->|"/robots.txt · static assets"| STATIC["fetch static + addSecurityHeaders"]
    ROUTE -->|"/api/* or /uploads/*"| PROXY["Analytics 2.5s→202 · NeverCache (L1+L2 bypass) · Binary 7d cache · L1 caches.default → L2 6h-throttled KV → 3.5s origin/vault"]
    ROUTE -->|"HTML page"| PAGES["Fetch Cloudflare Pages (Next.js)"]
    PAGES --> RSC{"RSC request?<br/>RSC: 1 · Next-Router-Prefetch · Accept: text/x-component"}
    RSC -->|Yes| PASS["Pass through unmodified — NO SEO injection"]
    RSC -->|No| SEO["HTMLRewriter injection (CSP-nonced __PRELOADED_STATE__) + SPA fallback 404→200<br/>+ cache public, max-age=600"]
```

**RSC bypass guard (immutable):** The SEO Intelligence block is wrapped in `if (!isRscRequest)`. Applying `HTMLRewriter` to RSC binary streams caused 500 errors. Never remove this guard.

## 4. Crawler Matrix & Crawler Jail (Compiled Once Per Isolate)

Two RegExp objects compile at module load — zero per-request regex cost.

- **`GLOBAL_CRAWLER_MATRIX`** — 50+ verified bots across: search engines (Googlebot, Bingbot, DuckDuckBot, Baiduspider, YandexBot…), Google ecosystem (Googlebot-News/Image/Video, Google-Extended, AdsBot…), AI/LLMs (GPTBot, ChatGPT-User, OAI-SearchBot, ClaudeBot, anthropic-ai, PerplexityBot, DeepSeek, Bytespider, Qwen, Mistral, YouBot, Cohere-training, Diffbot…), social unfurl (Twitterbot, facebookexternalhit, LinkedInBot, Slackbot, Discordbot, TelegramBot, WhatsApp, Pinterestbot, Redditbot), news/feed readers, archivers, and the internal `Treishvaam-Worker-Crawler`.
- **`aiBotsOnly`** — the AI/LLM subset, used exclusively for GEO interception.

> [!NOTE]
> **Crawler Jail & Verified-Bot Invariant (Phase 13.5 + P0.1):**
> - **IP-ban bypass (`P0.1`):** Threat-KV IP-ban checks (`aegis:block:{clientIp}`) are bypassed **only** when `request.cf?.botManagement?.verifiedBot === true` (Cloudflare cryptographically verified bots). Spoofed User-Agent strings no longer bypass IP blocking.
> - **Crawler Jail (`Phase 13.5`):** Requests matching `GLOBAL_CRAWLER_MATRIX` are strictly restricted to `GET`/`HEAD` on `isPublicSeoRoute()` or `isStaticAssetPath()`. Any crawler request to `/dashboard`, `/login`, `/api/v1/{admin,node,analytics,auth}`, any mutating method (`POST`/`PUT`/`DELETE`), or any non-SEO/non-static path is rejected at the Edge with `403 Forbidden` (`private, no-store`). AI bots additionally route to GEO payloads instead of React HTML.

## 5. HMAC-SHA-512 Edge Signing — `generateEdgeSignature()`

**The most critical security function in the Worker.** Every request forwarded to the backend must carry a valid AEGIS Edge Signature, enforced by the backend's `AegisEdgeValidationFilter` (AEGIS Layer 4). Unsigned direct-to-origin traffic is discarded with zero response body.

```
signature = HMAC-SHA-512(
    key  = AEGIS_EDGE_SECRET,
    data = `${pathname}:${timestamp}:${clientIp}`
)
→ hex(signature)         in X-Aegis-Edge-Signature header
→ unix epoch (ms)        in X-Aegis-Edge-Timestamp header   // Date.now().toString() — MILLISECONDS
```

> [!WARNING]
> **Timestamp unit & OP-18 resolution (verified 2026-11-25):** the worker sends `Date.now().toString()` — **epoch milliseconds** — at every signing site, and the backend `AegisEdgeValidationFilter` parses with `Long.parseLong()` and compares against `Instant.now().toEpochMilli()` with a `300 × 1000 ms` drift window. All 5 Next.js SSR/GEO routes (`app/llms.txt/route.ts`, `app/ai-feed.md/route.ts`, `app/ontology.json/route.ts`, `app/market/[ticker]/page.tsx`, `app/category/.../page.tsx`) are now synchronized via `src/lib/aegis-edge-signer.ts` (`buildAegisSsrHeaders()`) — **OP-18 is CLOSED**. Senders emitting seconds or wrong header names are rejected with `403 Malformed Timestamp` / `Payload Expired`.

**Centralized helper — do not inline (immutable rule):** `generateEdgeSignature(path, timestamp, ip, secret)` is a shared function invoked by:

1. Main `fetch()` handler (every forwarded request)
2. `scheduled()` cron handler
3. `handleGeoFeedFromKV()` on KV cache miss
4. `handleDynamicSitemapFromKV()` on KV cache miss
5. SEO intelligence hydration fetches (`/category/`, `/market/` SSR data)

Historical incident: before centralization, the cron and cache-miss paths signed stale/incorrect paths, causing 403 rejections at `AegisEdgeValidationFilter`. Re-inlining or duplicating this logic reintroduces that failure mode.

**WebCrypto note:** the Edge uses WebCrypto HMAC-SHA-512 (SHA-512 is natively supported; SHA3-512 is not). The backend filter (BouncyCastle) accepts HMAC-SHA-512 — a documented, accepted asymmetry.

> [!NOTE]
> **Contract reconciliation — RESOLVED 2026-08-23:** the Strategy document's `RequestTimestamp + Method + Path + BodyHash` / `X-AEGIS-Signature` / ±30 s description was **planning-stage fiction**. The deployed pair (verified in both codebases) is: worker signs `${pathname}:${timestamp}:${clientIp}` → headers `X-Aegis-Edge-Signature`/`X-Aegis-Edge-Timestamp` (ms) → backend validates HMAC-SHA-512 with a ±300 000 ms window, 403 on failure. Worker and filter are a matched pair; **any change to signing inputs must be synchronized across `worker.js`, `BE-02`, and `CROSS-SYSTEM-CONTEXT.md` in the same release.**

## 6. AEGIS Threat Evaluation, L0 Isolate Caches & API Caching Pipeline

The Worker is the client-side enforcement point of AEGIS **L4-ADA** (Layer 3 of the 9-layer framework) and **MTD** (Layer 9):

1. **L0 In-Isolate Memory & Static-Asset KV Bypass (`Phase 13.1`):** Static asset paths (`isStaticAssetPath()`) bypass `AEGIS_THREAT_KV` entirely (0 KV reads). Dynamic paths check in-isolate `mtdMemoryCache` (5-min TTL) and `ipThreatMemoryCache` (max 2,000 IPs, 5-min TTL) before reading KV.
2. **MTD manifest** — reads `aegis:mtd:manifest` from `AEGIS_THREAT_KV` (the time-sliced route translation map synchronized from backend Redis via `CloudflareEdgeSyncService`). Public exempt prefixes (`/api/v1/analytics/event`, `/api/v1/aegis/telemetry`, `/posts/`, `/market/`, `/categories`) skip translation; matching protected paths are prefix-translated before signing/forwarding.
3. **IP blocklist (`P0.1` Verified-Bot Bypass)** — unless `request.cf?.botManagement?.verifiedBot === true`, reads `aegis:block:{clientIp}`:
   - `BLOCK` marker → instant `403` JSON (`_aegis_integrity: "blocked-by-edge-consensus"`), `Cache-Control: no-store`.
   - `TARPIT` marker → path rewritten to `/api/v1/aegis/tarpit/trap` (**OP-05 RESOLVED** — served by backend `AegisTarpitController`).
4. **JA3 TLS fingerprint hashes:** the worker performs **no JA3 evaluation** (zero `ja3` references in `worker.js`). JA3 enters at the **origin**: OpenResty Nginx (`aegis_ja3.lua`) computes/forwards `X-JA3-Fingerprint` (from `cf-client-ja3` or `md5(ua|tls|cipher)`), the backend behavioral engine scores it, and `CloudflareEdgeSyncService` writes `aegis:block:ja3:{ja3}` keys into KV.

**Three-Tier API Caching, Never-Cache & Offline Resilience (`Phase 13.1 / 13.5 / Batch A`):**

- **Analytics offline queue:** `POST` to `/api/v1/analytics/event`, `/api/v1/aegis/telemetry`, or `/faro/collect` uses `AbortSignal.timeout(2500)` and returns `202 {"status":"queued_offline","offline":true}` on origin timeout or `502/503/504/521/522/524` (paired with client `treishvaam_offline_analytics_v1` FIFO queue).
- **Strict Never-Cache (`isNeverCacheRequest()` + `isPrivateOrAdminApi`):** any request with `Authorization`, `X-Aegis-Zkp-Proof`, `X-AEGIS-ZKP-Proof`, `X-Internal-Secret`, `X-AEGIS-ZKP`, or `X-Aegis-Zkp`; non-GET/HEAD (except `POST /api/v1/market/quotes/batch`); `/dashboard`, `/login`, `/api/v1/{admin,node,analytics,status,api-status,monitoring,aegis,auth,users,profile,preferences,video/key}`, `/api/v1/posts/\d+`, `/api/v1/posts/manage`, `/api/v1/posts/all`, `/api/v1/posts/admin`, and **`/api/v1/posts/draft`** (tightened from `/drafts` in Batch A so both `/draft` and `/drafts` bypass L1+L2 and are stamped `private, no-store, no-cache, must-revalidate`).
- **Instant Admin Mutation Purge (`isAdminMutation()`):** `POST`/`PUT`/`DELETE` against `/api/v1/posts`, `/api/v1/categories`, `/api/v1/market/admin/`, `/api/v1/market/news/fetch`, or `/api/v1/node/` triggers `ctx.waitUntil(purgeFeedCaches(...))` on `2xx`, immediately purging L1 `caches.default` and L2 `TREISHFIN_SEO_CACHE` (bypassing the 6-hour KV cooldown).
- **L1 `caches.default` + L2 6h-Throttled KV + 3.5s Origin Timeout:** Public cacheable GETs (plus `POST /api/v1/market/quotes/batch` mapped to a synthetic sorted GET cache key) check L1 `caches.default` first (`getEdgeCachePolicy()`: Movers `3600/86400`, Quotes/Widgets/Data/Historical `1800/14400`, News `900/3600`, Posts/Categories `900/86400`, GEO/Sitemap `3600/86400`), then L2 `TREISHFIN_SEO_CACHE` (`kvGetUnwrap`), and finally fetch origin with `AbortSignal.timeout(3500)`. On origin timeout/error, serves `HIT-OFFLINE-VAULT` (L1) or `STALE-FALLBACK-KV`/`DISASTER-FALLBACK-KV` (L2). KV writes are restricted to `isKvEligibleApi()` and throttled via `KV_WRITE_COOLDOWN_MS = 21600000` (6 hours) using `__kvUpdatedAt` envelopes.

**Backend sync path:** AEGIS filters publish attack telemetry via `RabbitMQAttackPublisher` to RabbitMQ exchange **`aegis.threat.exchange`** (routing key `threat.detected`) → `AegisThreatConsumer` → `CloudflareEdgeSyncService` (24 h in-memory dedup) writes KV `aegis:block:{ip}` / `aegis:block:ja3:{ja3}` TTL 86 400 s.

## 7. Signed Request Lifecycle (End-to-End)

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant W as treishfin-seo-worker
    participant KV as AEGIS_THREAT_KV
    participant T as Cloudflare Tunnel
    participant F as AegisEdgeValidationFilter
    participant S as Spring Core Services

    C->>W: HTTPS request (UA, path, CF-Connecting-IP)
    W->>W: Classify UA (Crawler Jail) & check L0 isolate cache
    W->>KV: Read aegis:mtd:manifest + aegis:block:{ip} (skip if static or verifiedBot===true)
    alt BLOCK marker
        W-->>C: 403 JSON (no-store)
    else TARPIT marker
        W->>T: Rewrite → /api/v1/aegis/tarpit/trap (signed → AegisTarpitController)
    else Clean request
        W->>W: MTD path translation (if mapped & not public-exempt)
        W->>W: sig = HMAC-SHA-512(SECRET, path:timestamp:ip)
        W->>T: Forward + X-Aegis-Edge-Signature + X-Aegis-Edge-Timestamp + X-Tenant-ID: finance
        T->>F: OpenResty Nginx (JA3 Lua) → AEGIS chain
        F->>F: Verify signature + timestamp drift window (±300 s)
        F->>S: Sanitized request → controllers
        S-->>C: Encrypted/sanitized response (via W)
    end
```

## 8. GEO Handler & Phase 13.7 Merge Shield — `handleGeoFeedFromKV()`

Three-tier delivery cache for LLM-facing payloads:

| Tier | Store / Key | TTL / Cache-Control |
| :--- | :--- | :--- |
| 1. CDN Edge Cache | `caches.default` | fastest — 0 ms KV read on hit |
| 2. KV | `geo:finance:/llms.txt` · `geo:finance:/ai-feed.md` · `geo:finance:/ontology.json` | written on backend hit, `expirationTtl: 86400`; served with `public, s-maxage=86400, max-age=3600` |
| 3. Backend + Static Fallback | `BACKEND_API_URL` + `/api/public/geo{path}` → static 200 constants | On KV miss and backend failure, serves embedded static `200 OK` (`STATIC_FOUNDER_AND_CONGLOMERATE_GRAPH`, `STATIC_LLMS_TXT`, `STATIC_AI_FEED_MD`) — zero downtime |

**Phase 13.7 Non-Destructive Entity Merge Shield:** `mergeOntologyJson()` and `ensureCanonicalText()` run on both KV hits and live backend GEO responses to ensure canonical `#treishvaam` (Founder), `#organization` (Treishvaam Group), and `#organization` (Treishvaam Finance) nodes/chunks are never dropped or overwritten by partial payloads while preserving dynamic DB nodes.

AI-bot responses carry **`X-GEO-Bot-Detected: true`**. Aggressive interception: AI bots requesting any HTML GET are served `/ai-feed.md` directly (skipping React entirely).

### 8.1 `api:finance:*` SSR Cache Family (added 2026-08-23 — previously undocumented)

| KV key | TTL | Content |
| :--- | :--- | :--- |
| `api:finance:post:{id}` | 86 400 s | `/api/v1/posts/url/{id}` response → injected as `window.__PRELOADED_STATE__` on article SSR (`worker.js:523,547`) |
| `api:finance:market:{ticker}` | 3 600 s | `/market/widget` data → preloaded widget state on market pages (`worker.js:575,600`) |

Together with the GEO/sitemap keys these form the "Phase 7 High Availability" cache layer: CDN → KV → backend, with async (non-blocking) KV writes.

## 9. Dynamic Sitemap Pipeline

- KV meta key: `sitemap:finance:meta` → `{"markets":["/sitemap-dynamic/market/0.xml"],"blogs":["/sitemap-dynamic/blog/0.xml"]}` (TTL 90000).
- Per-sitemap keys: `sitemap:finance:/sitemap-dynamic/{blog|market}/N.xml` (TTL 90000).
- Path translation on backend fetch: `/sitemap-dynamic/X` → `/api/public/sitemap/X`.

**Cron (`scheduled()`, hourly — corrected 2026-08-23):** fetch `/api/public/sitemap/meta` (signed, UA `Treishvaam-Worker-Crawler/1.0`) → write meta to KV → iterate **all** sitemap files listed in the meta, **in batches of 10** (`BATCH_SIZE = 10`, `worker.js:126-128`): translate path, **generate a fresh signature for the translated path**, fetch XML, write to KV. Client IP for cron signatures is `127.0.0.1` (loopback). *(The "first 5 sitemaps" claim in earlier editions was wrong — the loop covers every chunk.)*

## 10. SEO Intelligence Injection (HTMLRewriter)

All injections guarded by `!isRscRequest`:

| Route | Injection & Input Guards |
| :--- | :--- |
| `/`, `/home` | WebSite JSON-LD schema + GEO discovery links (`/llms.txt`, `/ontology.json`) |
| `/about`, `/vision` | Static title/description meta + GEO links |
| `/category/{cat}/{slug}/{id}` | Validates `articleId` against `/^[A-Za-z0-9_-]{1,80}$/` → backend post fetch → `<title>`, `meta[description]`, **CSP-nonced** `<script nonce="...">window.__PRELOADED_STATE__ = ...</script>`, GEO links |
| `/market/{ticker}` | Extracts via `.slice("/market/".length).replace(/\/$/, "")`, `decodeURIComponent` inside `try/catch` (`400` on malformed), validates `/^[A-Za-z0-9^.=_-]{1,24}$/` (`400`) → backend market fetch → ticker title + **CSP-nonced** `window.__PRELOADED_STATE__`, GEO links |

`window.__PRELOADED_STATE__` is serialized via `safeStringify()` (escapes `<`, `>`, `&`) and carries the per-request CSP nonce extracted from the Next.js response's `Content-Security-Policy` header (`'nonce-...'`) — satisfying strict CSP without `'unsafe-inline'`. Full SEO strategy: FE-06.

## 11. Security Headers — `addSecurityHeaders()`

Applied to all proxied HTML/API responses:

```
Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
X-Content-Type-Options: nosniff
X-XSS-Protection: 0
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: geolocation=(), microphone=(), camera=(), payment=()
Cross-Origin-Opener-Policy: same-origin-allow-popups
Cross-Origin-Resource-Policy:  ← DELETED (not set)
X-Permitted-Cross-Domain-Policies: none
```

*(P3.5/VULN-26 explicitly disabled the legacy XSS-Auditor header via `X-XSS-Protection: 0`, eliminating XS-Leak vectors. COOP stays `same-origin-allow-popups` and CORP is deleted to match `middleware.ts` and `next.config.mjs`.)*

Also: `Content-Security-Policy-Report-Only` is deleted; `X-Robots-Tag: noindex, noarchive` on all `/api` responses; SPA fallback overrides 404→200 with `X-SPA-Fallback: Active`; HTML cached `public, max-age=600`; on origin 5xx the CDN cache is served if available; static images under `/api/v1/uploads/` or `/uploads/` get immutable 1-year `caches.default` caching, and streaming media/public uploads (without `Range`) use `cf: { cacheEverything: true, cacheTtl: 604800 }` with 7-day CDN `Cache-Control` (`max-age=604800, stale-while-revalidate=2592000, stale-if-error=2592000`).

> [!WARNING]
> **Live `public/_headers` status on disk (verified 2026-11-25):** `public/_headers` **still exists** in the repository (9 lines) with `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload`, `Permissions-Policy: geolocation=(), microphone=(), camera=(), payment=()`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-site`, and `X-Permitted-Cross-Domain-Policies: none`. While `addSecurityHeaders()` overwrites COOP/CORP/HSTS on all Worker-proxied responses, any static Pages response bypassing Worker header normalization inherits those stale `public/_headers` values until the file is updated or removed in a dedicated code pass.

## 12. Operations

- **Manual cache refresh (production emergency):** `GET https://treishvaamfinance.com/sys/force-update` with `-H "X-Aegis-Ops-Token: <AEGIS_OPS_SECRET>"` — purges malformed `api_cache:/api/v1/posts/url/` entries and invokes `scheduled()` immediately (`403` + `private, no-store` if token missing/invalid).
- **Full SEO-cache purge:** `GET https://treishvaamfinance.com/sys/purge-cache` with `-H "X-Aegis-Ops-Token: <AEGIS_OPS_SECRET>"` — clears core `caches.default` entries and deletes **every** `TREISHFIN_SEO_CACHE` key (`403` + `private, no-store` without valid token). The MTD manifest is **not** affected (it lives in `AEGIS_THREAT_KV`). After a purge, re-warm with `/sys/force-update` + one hit on `/llms.txt`, `/ai-feed.md`, `/ontology.json`.
- **Deployment rule (immutable):** run `npx wrangler deploy` from `worker/` **only** when `worker.js` or `worker/wrangler.toml` changed — and **before** pushing frontend changes that depend on it. Never deploy the Worker for pure frontend changes.

### 12.1 Video-Key Proxy

`GET /video-key/{videoId}` (`worker.js:810-847`) fronts the backend's `GET /api/v1/video/internal/key/{videoId}` for HLS AES-128 DRM key delivery: strict `new URL(referer).hostname` allowlist (`treishvaamfinance.com`, `www.treishvaamfinance.com`, `treishvaamagro.com`, `www.treishvaamagro.com`, `localhost`), `.slice("/video-key/".length)` extraction + `/^[0-9]{1,18}$/` check (`400` on invalid), edge-signed upstream fetch, `Content-Type: application/octet-stream`, `Cache-Control: public, max-age=300`. **OP-14 is RESOLVED:** backend `VideoKeyController` now derives deterministic HMAC-SHA-256 16-byte AES-128 keys (`VIDEO_KEY_MASTER_SECRET` / `CONTENT_SIGNING_KEY`, fail-closed `503`).

Also note: the worker resolves the site origin from **`env.FRONTEND_URL`** (default `https://treishvaamfinance.com`) — alongside `AEGIS_EDGE_SECRET`, `AEGIS_OPS_SECRET`, `BACKEND_API_URL`, and `BACKEND_URL`.

## 13. Known Gaps

- **Agro Worker parity:** `treishvaamagro-seo-worker` has **not** received the AEGIS Phase 6+ / Phase 13 / P0 / P3.5 upgrades (centralized signing helper, crawler matrix & jail, GEO interception + merge shield, MTD translation, `AEGIS_OPS_SECRET`, `AEGIS_THREAT_KV` integration). The Finance `worker.js` logic must be mirrored into the Agro worker (substituting `BACKEND_ORIGIN`/`CF_PAGES_ORIGIN` secrets) when that frontend finalizes.

## 14. Open Items — Status after 2026-11-25 verification

| # | Item | Status |
| :--- | :--- | :--- |
| 1 | ~~Exact JA3 KV key format and hash acquisition in the Worker~~ | **Resolved:** the worker does no JA3 work at all (§6.4) — JA3 originates at OpenResty nginx; `aegis:block:ja3:{ja3}` keys are backend-written and not read by the current worker |
| 2 | ~~Reconciliation of HMAC input composition Worker ↔ backend~~ | **Resolved:** 3-part `path:ts:ip`, epoch ms, ±300 s — verified both codebases (§5) |
| 3 | ~~Whether `X-Request-ID` is emitted by the Worker~~ | **Resolved:** the worker does not emit it; the backend's `RequestIdFilter` generates the ID server-side (backend BE-01 §5), and the frontend never sets it |
| 4 | ~~App-route proxies (`app/llms.txt` etc.) 2-part signing bug (OP-18)~~ | **Resolved (2026-11-25):** all 5 SSR/GEO routes now use `buildAegisSsrHeaders()` in `src/lib/aegis-edge-signer.ts` (3-part HMAC + `X-Tenant-ID: finance`) |
| 5 | `public/_headers` still exists on disk with stale `COOP: same-origin`, `CORP: same-site`, `HSTS: 31536000` (§11) | **Open (verified 2026-11-25):** Worker `addSecurityHeaders()` overrides proxied responses; remove/align `public/_headers` in a dedicated code pass |
| 6 | ~~Tarpit route `/api/v1/aegis/tarpit/trap` missing backend handler (OP-05) & random video keys (OP-14)~~ | **Resolved (2026-11-25):** backend `AegisTarpitController` & deterministic `VideoKeyController` are live |
