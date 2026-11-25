# FE-06 — SEO, Metadata & GEO Pipelines

**Project:** `treishvaam-finance-frontend`
**Classification:** Internal — Engineering Reference
**Verified against:** `app/terms|vision/page.tsx` metadata exports, `app/layout.tsx`, `app/category/.../page.tsx`, `app/market/[ticker]/page.tsx`, `worker/worker.js` SEO/GEO intelligence, `src/utils/schemaGenerator.js`, `src/lib/aegis-edge-signer.ts`, GEO route handlers, `public/sitemap*.xml`, `robots.txt` — **re-verified against live repository on 2026-11-25** (`schemaGenerator.js` `getStaticFounderAndConglomerateGraph()` actively imported in `app/layout.tsx`; `buildAegisSsrHeaders()` unified across all 5 SSR/GEO routes; Phase 13.7 Non-Destructive Entity Merge Shield live).

---

## 1. Three-Layer SEO Architecture

```mermaid
flowchart LR
    subgraph BUILD["Layer 1 — Build Time (Next.js)"]
        MD["metadata / generateMetadata exports"]
        SG["schemaGenerator.js JSON-LD"]
    end
    subgraph EDGE["Layer 2 — Edge Runtime (Worker)"]
        REW["HTMLRewriter injection + preloadedState"]
        GEO["GEO KV payloads — llms.txt · ai-feed.md · ontology.json"]
        SM["Dynamic sitemap KV + hourly cron"]
    end
    subgraph CONSUMERS["Consumers"]
        SE["Search engines — GLOBAL_CRAWLER_MATRIX"]
        AI["LLM agents — aiBotsOnly"]
        SOC["Social unfurl bots"]
    end
    MD --> SE
    SG --> SE
    REW --> SE
    REW --> SOC
    GEO --> AI
    SM --> SE
```

| Layer | Owner | Strength |
| :--- | :--- | :--- |
| Build-time metadata | Next.js App Router | Per-route canonical/OG/twitter without runtime cost |
| Edge injection | `treishfin-seo-worker` | Crawler-visible guarantees even for client-rendered content; SPA 404→200 protection |
| GEO | Worker + KV + backend | Machine-readable corpus for AI answer engines, bypassing React entirely |

## 2. Build-Time Metadata (Next.js)

**Static pages** export `metadata` (verified pattern from `/terms`):

```tsx
export const metadata = {
  title: 'Terms of Service | Treishvaam Finance',
  description: '…',
  alternates: { canonical: 'https://treishvaamfinance.com/terms' },
  openGraph: { type: 'website', url: '…', title: '…', description: '…',
               images: ['https://treishvaamfinance.com/logo.webp'] },
  twitter: { card: 'summary', title: '…', description: '…', images: ['…/logo.webp'] },
};
```

**Dynamic routes** `/category/[categorySlug]/[postSlug]/[id]` (`app/category/.../page.tsx`) and `/market/[ticker]` (`app/market/[ticker]/page.tsx`) both use `generateMetadata({ params })` with **`buildAegisSsrHeaders()`** from `src/lib/aegis-edge-signer.ts`, sending **`X-Tenant-ID: finance` + 3-part HMAC-SHA-512** (`OP-18 CLOSED`). The `/category/` page emits title, description, keywords, alternates canonical, OpenGraph, and Twitter card metadata (`generateMetadata` emits no Article JSON-LD; Article structured data reaches crawlers via the Worker's `__PRELOADED_STATE__` injection in §3). The `/market/[ticker]` route safely awaits `params`, wraps `decodeURIComponent()` in `try/catch`, and fetches `/api/v1/market/quote/{ticker}` with `cache: 'no-store'`.

**Migration rule:** `react-helmet-async` metadata in legacy `src/pages/*` caused Edge SSR crashes (`TypeError: Cannot read properties of undefined (reading 'add')`); all pages migrate to App Router metadata exports — wrappers that had `"use client"` cannot export metadata and must be restructured (see `/privacy` vs `/terms`).

## 3. Edge SEO Pipeline (Worker `HTMLRewriter`)

| Route | Injection |
| :--- | :--- |
| `/`, `/home` | WebSite JSON-LD + GEO discovery links (`<link rel="alternate" type="text/markdown" href="/llms.txt">`, `<link rel="alternate" type="application/json+ld" href="/ontology.json">`) |
| `/about`, `/vision` | Static title/description meta + GEO links |
| `/category/…/:id` | Validates `articleId` (`/^[A-Za-z0-9_-]{1,80}$/`), backend post fetch → `<title>`, `meta[description]`, **CSP-nonced** `<script nonce="...">window.__PRELOADED_STATE__ = ...</script>` (sanitized via `safeStringify()`), GEO links |
| `/market/:ticker` | `.slice()` + `decodeURIComponent` (`400` on malformed) + `/^[A-Za-z0-9^.=_-]{1,24}$/` (`400`), backend market fetch → ticker title + **CSP-nonced** `__PRELOADED_STATE__`, GEO links |

Guards: entire block wrapped in `if (!isRscRequest)` (RSC stream corruption fix — immutable); SPA fallback overrides 404→200 for known routes (prevents SPA 404 SEO penalties); HTML cached `public, max-age=600`; 5xx serves stale CDN cache. The app's root layout additionally emits GEO discovery tags and a `<semantic-chunk data-aegis-geo="active">` wrapper.

## 4. JSON-LD Structured Data

| Schema | Emitter | Where |
| :--- | :--- | :--- |
| `WebSite` | Worker injection (`worker.js:1385`) | `/`, `/home` |
| Site-wide Founder (`#treishvaam`) + Conglomerate (`#organization`) JSON-LD `@graph` | **`getStaticFounderAndConglomerateGraph()` in `src/utils/schemaGenerator.js:198-370`**, actively imported and rendered with `nonce={nonce}` by **`app/layout.tsx:92,153-159`** *(actively wired in root layout — verified 2026-11-25)* | Every page |
| Article structured data (title/description/OG) | Worker Edge injection from the post payload (`__PRELOADED_STATE__`) | Post pages |
| `BreadcrumbList` / `NewsArticle` / `BlogPosting` / `Dataset` / `ClaimReview` helpers | Exported by `src/utils/schemaGenerator.js` (`generatePostSchema`, `generateDatasetSchema`, `generateClaimReviewSchema`) — available helpers, not called in `generateMetadata()` | Optional / utility |
| Ontology graph (JSON-LD `@graph`) | `GET /ontology.json` (Worker KV + Phase 13.7 `mergeOntologyJson` / `app/ontology.json/route.ts` `buildAegisSsrHeaders()` + backend `/api/public/geo/ontology.json`) | LLM consumption |

Validation guidance: run structured-data validators against the **Worker-served HTML** (not raw React output), since injection happens at the Edge.

## 5. GEO — Generative Engine Optimization (LLM Discovery)

| Asset | Route / Source | Content-Type | Cache & Merge |
| :--- | :--- | :--- | :--- |
| `llms.txt` | Worker KV → Next `buildAegisSsrHeaders()` → backend `/api/public/geo/llms.txt` → static 200 fallback | `text/plain` | CDN → KV `geo:finance:*` (TTL 86400) + `ensureCanonicalText()` |
| `ai-feed.md` | Same chain | `text/markdown` | Same (`ensureCanonicalText()`) |
| `ontology.json` | Same chain (backend `/api/public/geo/ontology.json`) | `application/ld+json` | Same (`mergeOntologyJson()`) |

**Live GEO Architecture (verified 2026-11-25):**
- **DB-driven Entity Graph:** `corporate_entity_graph` table (Liquibase V51) managed via `CorporateEntityAdminController` (`/api/v1/admin/geo/**`), sanitized by backend **`GeoPromptSanitizer`** (OWASP LLM01:2026 prompt-injection defense).
- **Automated Cache Eviction:** `GeoOptimizationService.evictGeoCache()` calls Worker `/sys/purge-cache` / `/sys/force-update` authenticated with **`X-Aegis-Ops-Token`** (`AEGIS_OPS_SECRET`).
- **Phase 13.7 Non-Destructive Entity Merge Shield:** `mergeOntologyJson()` and `ensureCanonicalText()` in `worker/worker.js` (and `app/ontology.json`, `app/llms.txt`, `app/ai-feed.md`) preserve dynamic DB nodes while guaranteeing canonical `#treishvaam` + `#organization` + `#finance` entities are never dropped, with embedded `200 OK` static fallbacks (`STATIC_FOUNDER_AND_CONGLOMERATE_GRAPH`, `STATIC_LLMS_TXT`, `STATIC_AI_FEED_MD`) when backend origin is unreachable.
- **Crawler Routing:** AI bots in `aiBotsOnly` requesting any HTML GET are served `/ai-feed.md` directly from KV (with `X-GEO-Bot-Detected: true`), skipping React entirely. Cache headers: `public, s-maxage=86400, max-age=3600`.

## 6. Sitemaps & robots.txt

- **Static index:** `public/sitemap.xml` (+ `sitemap-static.xml`) points to backend dynamic sitemaps.
- **Dynamic pipeline:** `/sitemap-dynamic/{blog,market}/N.xml` → Worker three-tier cache → KV keys `sitemap:finance:*` (TTL 90000) → backend `/api/public/sitemap/*`. Hourly cron pre-warms the meta + **all sitemap files in batches of 10** with per-path fresh signatures (*corrected 2026-08-23 — not "the first 5"*; FE-02 §9).
- **robots.txt:** served as a static asset through the Worker with security headers; directives as maintained in `public/robots.txt` — verified 2026-08-23 to include detailed per-UA rules (e.g. Googlebot allowed on `/api/v1/posts|categories|market`, `Disallow: /api/v1/analytics`, AI-crawler blocks).
- **Search verification:** `public/googleba974015553e7035.html` (Google Search Console ownership).
- **OpenSearch:** `/opensearch.xml` (self-generated) enables browser search-engine registration; site search itself runs through **`/api/v1/search?q=`** (Elasticsearch-backed) with 300 ms debounced autocomplete (*endpoint corrected 2026-08-23*).

## 7. Open Graph & Social Cards — Current Implementation

| Page class | OG image source |
| :--- | :--- |
| Static pages (`/terms`, `/vision`, …) | `https://treishvaamfinance.com/logo.webp` |
| Articles | Post cover/thumbnail (from post payload, MinIO-hosted) via `generateMetadata` |
| Twitter | `summary` card (verified); article routes enrich per-post |

> [!NOTE]
> **Dynamic OG image generation (⚠ Requires clarification):** No runtime OG-image renderer (e.g., `@vercel/og`-style) exists in the provided codebase. "Dynamic OG" is achieved **per-article via post media**, not by generating images on the fly. If server-rendered branded OG cards are a product requirement, it is a **new capability**, not a regression — open an architecture change before implementing (it would require an Edge image runtime compatible with the Worker/Pages constraints).

## 8. SEO-Critical Operational Rules

1. **Auth is bot-blind:** `AuthContext` skips Keycloak init entirely for Googlebot/Lighthouse/headless clients — Keycloak must never gate crawler HTML (verified bot keyword list in FE-04).
2. **Verified crawlers bypass AEGIS threat evaluation** at the Worker — indexability is never collateral damage of threat gating.
3. **RSC requests never receive SEO injection** — the `isRscRequest` guard is immutable.
4. **Emergency refresh:** `GET /sys/force-update` with `-H "X-Aegis-Ops-Token: <AEGIS_OPS_SECRET>"` re-runs the sitemap cron immediately (`403` without valid ops token).
5. **Canonical apex:** `/home` 301 → `/` (middleware) — never create duplicate-content entry points.
