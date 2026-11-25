# FE-01 — Application Architecture (Next.js 14 App Router on Cloudflare Pages)

**Project:** `treishvaam-finance-frontend`
**Classification:** Internal — Engineering Reference
**Verified against:** `next.config.mjs`, `middleware.ts`, `package.json` / `package-lock.json`, `app/layout.tsx` structure, `src/sw.ts`, FIN-01 (verified 2026-05-29) — re-verified on 2026-08-23, **and synchronized on 2026-11-25** against live `treishvaam-finance-frontend` (`dc700092` `main`).

---

## 1. Executive Summary

The frontend is a **thin-server / thick-client hybrid** built on Next.js 14 App Router. A minimal React Server Component layer (`app/layout.tsx`, `generateMetadata()` routes, GEO route handlers) executes on the **Cloudflare Edge Runtime**; the substantive application — **~90 component files** in `src/` (+16 pages, 5 contexts, 2 layouts, 2 hooks; *count corrected 2026-08-23 — earlier editions said "150+", which inflated the tally*) — is client-rendered React inherited from the CRA migration. The `treishfin-seo-worker` (FE-02) sits in front of everything, so the Next.js layer never receives raw public traffic.

> [!IMPORTANT]
> ### Hosting Model — Static Export → Edge SSR
> The Master Blueprint describes the frontend as "deployed statically on Cloudflare Pages." This was **Phase 1 of the migration** and is **no longer current**. Per `next.config.mjs` (immutable history: *"Removed `output: 'export'` to upgrade to Cloudflare Next.js Edge SSR"*) and FIN-01 (verified 2026-05-29), production runs **Cloudflare Pages Edge SSR** driven by `export const runtime = 'edge'` in `app/layout.tsx`. The Edge SSR mode is mandatory because `headers()` (CSP nonce consumption) forces dynamic rendering. **Never re-add `output: 'export'`** — it breaks nonce-based CSP and dynamic `generateMetadata()`.

## 2. Runtime & Dependency Stack (Verified)

| Component | Version (resolved) | Role |
| :--- | :--- | :--- |
| Next.js | 14.2.35 (`^14.2.35`) | App Router, Edge SSR, middleware |
| React / React DOM | 18.3.1 (`^18.3.1`) | UI runtime |
| keycloak-js | 25.0.6 (`^25.0.0`) | OIDC client (upgraded from ^23.0.0 for Keycloak 25/26 nonce compatibility — see FE-04) |
| @tiptap/* | 3.23.1 (`^3.23.1`) | Rich-text editor (replaced SunEditor) |
| @grafana/faro-web-sdk / -tracing | 2.6.1 (`^2.0.2`) | RUM + distributed tracing |
| @serwist/next + serwist | 9.5.11 (`^9.0.2`) | PWA service worker |
| @fontsource-variable/inter | 5.2.8 (`^5.1.0`) | Self-hosted variable font |
| lightweight-charts / recharts | 4.2.3 / 3.8.1 (`^4.1.3` / `^3.8.1`) | Financial charting |
| axios / dompurify / lodash / hls.js | 1.16.0 / 3.4.2 / 4.18.1 / 1.7.0 | HTTP, sanitization, utilities, HLS video |
| tailwindcss (+ @tailwindcss/typography) | ^3.4.1 / ^0.5.19 | Styling |
| react-dnd, react-image-crop, react-slick, html2canvas | — | Editor & media UX |
| typescript (dev) | 6.0.3 | Type checking (build errors intentionally deferred — see §9) |
| react-helmet-async (legacy) | ^2.0.4 | Residual CRA-era SEO — being replaced by `metadata` exports |

**Package discipline:** Production builds use **`npm ci`** exclusively. `package-lock.json` must always be committed in lockstep with `package.json` — desync crashes Cloudflare Pages builds.

## 3. End-to-End Request Lifecycle

```mermaid
flowchart TD
    subgraph CLIENT["Client Tier"]
        BROWSER["Browser / PWA"]
        BOT["Search & LLM Crawlers"]
    end

    subgraph EDGE["Cloudflare Global Edge"]
        DNS["Cloudflare DNS + DDoS Shield"]
        WORKER["treishfin-seo-worker<br/>HMAC signing · Threat gate · GEO router · SEO injection"]
        PAGES["Cloudflare Pages — Next.js 14 Edge SSR"]
        MW["middleware.ts — CSP nonce + COOP + CVE gates"]
        KV["KV: TREISHFIN_SEO_CACHE<br/>KV: AEGIS_THREAT_KV"]
    end

    subgraph ORIGIN["Origin Tier — Cloudflare Tunnel"]
        NGINX["OpenResty Nginx (JA3 Lua)"]
        AEGIS["AEGIS 9-Layer Filter Chain<br/>AegisEdgeValidationFilter first"]
        API["Spring Boot finance-api"]
        KC["Keycloak — realm treishvaam"]
    end

    BROWSER --> DNS
    BOT --> DNS
    DNS --> WORKER
    WORKER -->|"HTML pages: fetch Pages + HTMLRewriter"| PAGES
    WORKER -->|"Static assets / robots.txt"| PAGES
    PAGES --> MW
    MW -->|"RSC payload + per-request CSP nonce"| BROWSER
    WORKER -->|"/api/** — signed proxy"| NGINX
    NGINX --> AEGIS --> API
    BROWSER -->|"OIDC redirects — direct to IdP"| KC
    WORKER -.->|"cron warmer + GEO/sitemap KV reads/writes"| KV
    API -.->|"/api/public/geo/* · /api/public/sitemap/*"| WORKER
```

Key property: the **browser never talks to the backend directly**. Every `/api/**` call from client code resolves to the same origin, is intercepted by the Worker, signed, and forwarded. This is AEGIS Layer 4 enforcement (see FE-02 §5).

## 4. Dual-Layer Component Model (Migration Architecture)

| Layer | Technology | Routing | Purpose |
| :--- | :--- | :--- | :--- |
| `app/` | TypeScript, App Router | **Is** the URL surface | Thin server wrappers: `metadata` exports, `generateMetadata()`, route handlers, layout chrome |
| `src/` | JavaScript (CRA legacy) | **Not** routes — imported components | Full application logic, contexts, widgets |

Supporting mechanisms:

- **`pageExtensions: ['tsx', 'ts']`** — hard guarantee that `src/pages/*.js` can never become routes.
- **`src/utils/react-router-shim.js`** — maps `useNavigate` / `useParams` / `Link` from react-router-dom semantics onto Next.js `next/navigation`. **Do not remove** until all `src/pages/*.js` are natively migrated.
- **Dead code:** `src/App.js` and `src/index.js` are unused CRA entry points (harmless; scheduled for removal).

## 5. Rendering Strategy & RSC Boundaries

| Boundary | Execution | Examples |
| :--- | :--- | :--- |
| **Server (Edge)** | RSC on Cloudflare Pages | `app/layout.tsx` (reads `x-nonce` via `headers()`), `terms/vision/about` wrappers (`export const metadata`), `app/category/...` & `app/market/[ticker]` (`generateMetadata()` using `buildAegisSsrHeaders()` with `X-Tenant-ID: finance` + 3-part HMAC), GEO route handlers |
| **Middleware (Edge)** | Pre-render | `middleware.ts`: CVE-2025-29927/55182 403 gates, `x-middleware-prefetch` strip, nonce generation, CSP header, `/home`→`/` 301 |
| **Client** | Hydrated React | Everything under `src/` (`"use client"`), providers, dashboard, editor, market widgets |

**Hydration safety invariants (non-negotiable):**

1. `suppressHydrationWarning` on `<html>` and `<body>` — prevents crashes from `ThemeProvider` localStorage reads and async Keycloak DOM mutation.
2. Deterministic initial state in all contexts (`useState(false)` / `'light'` / `[]`), with `mounted` flags flipping only inside `useEffect` — the standard SSR/CSR parity pattern used by `SmartMediaRenderer`, `ThemeContext`, `WatchlistContext`, `FloatingDockContext`. (*Nuance 2026-08-23: `AuthContext` deliberately initializes `loading: true` — see its own immutable history — so "always `false`" is a pattern, not a law.*)
3. `AuthContext` uses a **global singleton shield** (`globalKeycloak` / `globalInitPromise`) so React 18 remounts attach to the live OAuth promise instead of burning the authorization code (full detail in FE-04).

## 6. Middleware & Header Layer

`middleware.ts` (Edge-safe — uses `btoa(crypto.randomUUID())`, **never `Buffer`**):

- **CVE-2025-29927 & CVE-2025-55182 zero-trust gate:** immediately rejects any request carrying `x-middleware-subrequest` (middleware bypass) or `next-action` (React2Shell Server Action RCE probe) with HTTP `403 Forbidden`.
- **Prefetch cache-poisoning defense:** strips external `x-middleware-prefetch` headers when `next-router-prefetch` is absent.
- Generates a per-request CSP nonce; forwards it to `layout.tsx` via the `x-nonce` request header; embeds it in `Content-Security-Policy`.
- `'unsafe-inline'` and `'unsafe-eval'` are **prohibited** in `script-src`/`style-src` — nonce + `'strict-dynamic'` only.
- `silent-check-sso.html` is matcher-exempt (static Keycloak iframe cannot receive the dynamic nonce).
- Cross-origin policy: `Cross-Origin-Opener-Policy: same-origin-allow-popups` (Keycloak silent-SSO `postMessage` requirement) and `X-Permitted-Cross-Domain-Policies: none`. **`Cross-Origin-Resource-Policy` was removed** from `next.config.mjs` `headers()` (VULN-27) and is explicitly deleted in both `middleware.ts` and `worker/worker.js` so all three layers align. *(Note: `public/_headers` on disk still contains legacy `COOP: same-origin` / `CORP: same-site`; see FE-02 §11 and FE-04 §8.)*

## 7. Asset Pipelines

### 7.1 Images — Custom Cloudflare Loader

`next.config.mjs` sets `loader: 'custom'` → `src/utils/cloudflareImageLoader.ts`, delegating resize to the Cloudflare CDN. Native Next.js image optimization crashes on Cloudflare Pages Edge. **Never revert to native optimization.** `remotePatterns` whitelists any HTTPS host (`https://**`), with authenticated media gated at the component layer via `AuthImage` / `ResponsiveAuthImage` (MinIO presigned URLs).

### 7.2 Fonts

Self-hosted `@fontsource-variable/inter`, imported in `layout.tsx` with a mandatory `// @ts-ignore` (Cloudflare strict TS checker rejects side-effect imports without `.d.ts`).

### 7.3 PWA — Serwist

`src/sw.ts` → compiled to `public/sw.js` by `@serwist/next` (disabled in development).

| Resource | Strategy |
| :--- | :--- |
| Media streams & uploads (`/api/v1/uploads`, `/api/v1/video`, `/uploads`, `.(m3u8\|ts\|mp4\|webm\|mov)`) | `NetworkOnly` (bypasses Cache API so HTTP 206 Partial Content and HLS streaming work cleanly) |
| Auth, dashboard & session-scoped APIs (`/login`, `/auth`, `/dashboard`, `silent-check-sso.html`, `/api/v1/auth`, `/api/v1/admin`, `/api/v1/posts/admin`, `/api/v1/posts/draft`, `/api/v1/analytics`, `/api/v1/status`, `/api/v1/user-preferences`, `/api/v1/files`) | `NetworkOnly` (`sameOrigin` guard; never cached) |
| Public blog posts & market APIs (`/api/v1/posts/` GET excluding `/posts/admin` and `/posts/draft`; `/api/v1/market/`) | `NetworkFirst` (`sameOrigin` guard — `blog-posts-cache` 24 h / `market-data-cache` 5 m) |
| GEO payloads (`/llms.txt`, `/ai-feed.md`, `/ontology.json`) | `NetworkFirst` (`sameOrigin` guard, 24 h) |
| Static image assets (`png\|jpg\|jpeg\|webp\|gif\|svg\|ico`) | `CacheFirst` (`sameOrigin` guard, 30 d) |
| Remaining same-origin routes (`...defaultCache.map(...)`) | Serwist `defaultCache` wrapped in a strict `sameOrigin` (`url.origin === self.location.origin`) guard — cross-origin requests (e.g., external news images) load natively without SW interception or CSP `connect-src` errors |

Build constraints: line 1 must be `/// <reference lib="webworker" />`; handlers must be **instantiated classes** (`new NetworkFirst()`), never string handlers — strings cause fatal `RouteHandler` type errors.

### 7.4 Third-Party Scripts

**Correction 2026-08-23:** in the live app, GA4/Ads are injected directly by `app/layout.tsx:296-319` via `next/script` `strategy="afterInteractive"` — immediate post-hydration, **not** interaction-deferred. `ThirdPartyScripts.js` (whose internals do implement the scroll/mousemove/touchstart/7 s deferral described below) is mounted **only by the dead CRA entry `src/App.js`** — its logic is currently unreachable. If the interaction-deferral behavior is a requirement, it must be re-wired into the Next.js layout; as shipped, third-party scripts load after hydration.

All IDs come from `NEXT_PUBLIC_*` env vars; hardcoding publisher IDs is prohibited.

## 8. Observability Hooks (Frontend)

- **Grafana Faro** (`src/faroConfig.js`): LCP/FID/CLS/FCP/TTFB, unhandled exceptions, network errors → internal Loki/Tempo stack. Error boundaries must not bypass Faro.
- **`WebVitalsTracker.tsx`**: web-vitals reporting (`'use client'`).
- **`AegisTelemetry.tsx`**: L5-BIE behavioral hashing → `/api/v1/aegis/telemetry` (FE-04 §7).

## 9. Build-Time Leniency Flags (Intentional)

`eslint.ignoreDuringBuilds: true` and `typescript.ignoreBuildErrors: true` — deliberate resilience measure so the Cloudflare Pages compiler never aborts on type-inference warnings. Type safety is enforced at local dev/IDE time. This is a documented trade-off, not negligence.

## 10. Known Technical Debt Register

| Item | Location | Severity |
| :--- | :--- | :--- |
| Dead CRA entry points `App.js`, `index.js` | `src/` | Low |
| `react-helmet-async` legacy usage in unmigrated `src/pages/*` | `package.json` | Low |
| Stale `homepage` field referencing legacy domain | `package.json` | Low |
| `PostCard.js` imports `react-router-dom` directly while the dependency is absent from `package.json` | `src/components/BlogPage/PostCard.js` | Medium — verify whether component is reachable; sibling cards migrated to `next/link` |
| Root `wrangler.toml` coexists with canonical `worker/wrangler.toml` | repo root | **Resolved 2026-08-23** (FE-07 §2): root file is the *Cloudflare Pages* project config (`pages_build_output_dir`, `compatibility_date 2024-11-20`, `nodejs_compat`) — not a duplicate worker config |

## 11. Cross-References

- Worker request pipeline, HMAC signing, threat gating → **FE-02**
- State, API consumption, bridge contract mapping → **FE-03**
- Auth, CSP, sanitization → **FE-04**
- Build/deploy specifics → **FE-07**
