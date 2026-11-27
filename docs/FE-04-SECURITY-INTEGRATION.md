# FE-04 — Client-Side Security Integration (AEGIS Adherence, Authentication, CSP)

**Project:** `treishvaam-finance-frontend`
**Classification:** Internal — Engineering Reference — **Security-Critical**
**Verified against:** `middleware.ts`, `next.config.mjs`, `src/context/AuthContext.js` (full immutable history), `src/components/PrivateRoute.js`, `AegisTelemetry.tsx`, `src/lib/aegis-biometrics.ts`, `src/lib/aegis-edge-signer.ts`, `SinglePostPage.js` + `AnnotatableProse.js`, `worker/worker.js`, `public/_headers` — **re-verified against the full repository on 2026-11-25**.

> [!WARNING]
> **2026-11-25 verification summary (code-evidenced, security-relevant):** ① biometric hashing uses WebCrypto **SHA-256** (`aegis-biometrics.ts:96`), and raw vector transmission (`X-Aegis-Biometric-Raw` + `biometricRaw`) is now **OFF by default** (VULN-25 opt-in via `NEXT_PUBLIC_SEND_RAW_BIOMETRICS === 'true'`, decoupled from `NEXT_PUBLIC_ENFORCE_STRICT_PRIVACY`); ② article HTML **is** sanitized in `SinglePostPage.js` via SSR `sanitizeSsrHtml()` + client `DOMPurify.sanitize()` with a YouTube-only `uponSanitizeElement` iframe hook before passing `sanitizedContent` to `AnnotatableProse.js` (§7); ③ Worker `addSecurityHeaders()` sets `X-XSS-Protection: 0` (VULN-26), `COOP: same-origin-allow-popups`, and deletes CORP, while `next.config.mjs` removed CORP (VULN-27) — `public/_headers` remains on disk (§8); ④ telemetry listeners are **mousemove + keydown only** (no scroll); ⑤ **OP-18 CLOSED:** all 5 SSR/GEO Next.js routes use unified 3-part `src/lib/aegis-edge-signer.ts`.

---

## 1. Security Posture Summary

Client-side code is the **weakest link by definition** — it runs on hostile machines. The architecture therefore assigns trust progressively: the browser holds short-lived OIDC tokens and performs UX-level gating; the Edge Worker performs transport-trust (HMAC signing, threat gating); the backend performs all authoritative validation (AEGIS 9 layers). The frontend's contract is to **never weaken** what the Edge and backend enforce.

### 1.1 AEGIS Layer → Frontend/Edge Touchpoint Map

| AEGIS Layer | Touchpoint in this Tier |
| :--- | :--- |
| L1 — PQC (ML-DSA-87) | Backend-enforced via BouncyCastle `1.87` FIPS 204 `ML-DSA-87` (`liboqs-java` banned). No client-side PQC code exists or is required. |
| L2/L3 — ZKP Admin Gating | Enforced server-side on `/api/v1/admin/**` and `/api/v1/admin/actions/analytics/heal` (`X-AEGIS-ZKP` header in `apiConfig.js`) via the Go BN254 Groth16 ZKP microservice (`aegis-zkp-service`). |
| L4-ADA Deception | Worker KV block/tarpit gating (FE-02 §6; `AegisTarpitController` live at `/api/v1/aegis/tarpit/trap` — OP-05 resolved); IP-ban bypass restricted to `verifiedBot === true`. |
| L4 — Edge Signatures | Worker `generateEdgeSignature()` + unified 3-part `src/lib/aegis-edge-signer.ts` (`buildAegisSsrHeaders()`) across all 5 SSR/GEO Next.js routes (**OP-18 CLOSED**). |
| L5 — Entropy/Behavioral | **`AegisTelemetry.tsx`** client-side SHA-256 hashing (§9; raw vector OFF by default via `NEXT_PUBLIC_SEND_RAW_BIOMETRICS`); backend `ShannonEntropyCalculator` (explicit VThread-safe `queryString` entropy) + `AegisEntropyManager`. |
| L6 — PQC-JWT + RBAC | Keycloak realm roles (`realm_access.roles`) checked in `PrivateRoute`/dashboard gating; authoritative RBAC at backend. |
| L7 — Rate Limiting | Redis/Bucket4j at backend; no client-side limiter by design. |
| L8 — Sanitization | Client `DOMPurify` + YouTube-only iframe hook + SSR `sanitizeSsrHtml()` in `SinglePostPage.js` (§7) + backend `HtmlSanitizationService` (Jsoup + YouTube-only iframes + `preserveRelativeLinks(true)`), `HtmlMaterializerService` escaping, `ContentIntegrityService` HMAC, and OWASP LLM01 `GeoPromptSanitizer`. |
| L9 — MTD | Worker temporal path translation via `aegis:mtd:manifest` + `AegisTemporalPathManager`. |

## 2. Authentication Architecture (Keycloak OIDC)

**Configuration (verified):** Keycloak **`26.8.2-3`** server, realm `treishvaam`, client `finance-app`, `url` from `NEXT_PUBLIC_AUTH_URL` (trailing-slash-stripped, HTTPS-forced except localhost), `pkceMethod: 'S256'`, `responseMode: 'query'`, `checkLoginIframe: false`, `useNonce: false`, `timeSkew: 86400`, **`enableLogging: process.env.NODE_ENV !== 'production'`** (dev-only). Production `getStorageDump()` (VULN-24) is redacted to `'Session diagnostic details are hidden in production.'` — no raw `kc-*` `sessionStorage` keys (PKCE verifiers/state tokens) are dumped into the production Red Screen DOM. Silent SSO via `/silent-check-sso.html`. Login redirect: `origin + '/dashboard'`.

```mermaid
sequenceDiagram
    autonumber
    actor U as User Browser
    participant R as React App — AuthContext
    participant KC as Keycloak realm treishvaam
    participant AX as apiConfig.js Axios
    participant BE as finance-api via Worker

    U->>R: Visit protected route
    R->>R: Bot check + URL snapshot (pre-init)
    R->>KC: init PKCE S256 · responseMode query
    R->>KC: login → redirect /dashboard
    KC-->>R: ?code=...&state=... (query string)
    R->>KC: Authorization code + PKCE exchange
    KC-->>R: access / refresh / id token
    R->>AX: setAuthToken(access_token)
    R->>R: syncProfileData → roles → Faro setUser
    loop Every 60 s
        R->>KC: updateToken(70)
        KC-->>R: refreshed token when validity < 70 s
    end
    U->>AX: API action
    AX->>BE: Bearer token — Worker adds HMAC signature + X-Tenant-ID
    BE-->>AX: 200 / 401
    alt 401
        AX->>KC: Refresh + single retry
    end
```

### 2.1 Design Rationale (from immutable change history — condensed)

- **`useNonce: false`:** Keycloak 25 server changed nonce handling for authorization-code flows; older `keycloak-js` local nonce validation rejected otherwise-valid tokens. Client upgraded to `keycloak-js@^25.0.0` and disabled client-side nonce verification; the nonce integrity burden shifts to PKCE + TLS + server validation.
- **`responseMode: 'query'`:** Next.js App Router normalizes/strips URL hash fragments before component mount; fragment-mode codes were destroyed pre-exchange, causing infinite login loops.
- **`timeSkew: 86400`:** tolerates VM clock drift against browser-side temporal validation.
- **Global Singleton Shield:** `globalKeycloak`/`globalInitPromise` module-scope refs let a React 18 remount attach to the in-flight OAuth promise instead of consuming a burnt code twice.
- **Session Salvage:** on `CSP_BLOCK_OR_UNDEFINED` rejection, if `initKeycloak.token` was provisioned, the session is mounted anyway — breaking silent-SSO failure loops without accepting invalid tokens.

### 2.2 Token Lifecycle

| Phase | Behavior |
| :--- | :--- |
| Storage | keycloak-js adapter storage (session-scoped) + React state; **no custom `localStorage` token persistence** |
| Refresh | 60 s interval, `updateToken(70)`; refresh failure → logout |
| Transmission | `Authorization: Bearer` via Axios interceptor only |
| Logout | Keycloak logout + breaker-key cleanup + Faro `resetUser()` |

## 3. Cookie Strategy & CSRF Analysis

> [!NOTE]
> **Contract vs. implementation.** The bridge contract specification lists "HttpOnly Strict Cookies" among authentication contracts. In the implemented frontend: **Keycloak's own session cookies are HttpOnly** (IdP-managed, never touched by app JS), while **API authentication uses Bearer tokens**, not cookies. Because browsers do not auto-attach `Authorization` headers, the classic cookie-replay CSRF class is structurally mitigated for all `/api/**` calls. The CSP `form-action 'self'` further constrains cross-site form posts.
>
> ⚠ **Requires clarification:** whether the backend additionally issues/validates explicit CSRF tokens (e.g., double-submit cookie) for any cookie-bearing endpoint set not visible in the provided frontend code. No CSRF token acquisition/attachment logic exists in the provided frontend sources.

## 4. Route Protection & RBAC (UX-Level Gating Only)

`PrivateRoute.js` (client HOC) and `app/dashboard/layout.tsx` enforce **presentation-level** gating:

- Redirect to `/login?from=...` when `!loading && !isAuthenticated && !fatalError`, with a `hasRedirected` ref guard and `/login` prefix check preventing redirect loops.
- Distinct render states: loading verifier, fatal-error panel, `null` during redirect handoff.
- Role surface: `realm_access.roles`; `isAdmin = roles.includes('admin') || roles.includes('publisher')`. Page-level tiers (PUBLISHER+/EDITOR+/ADMIN) per FE-00 §4.
- **Invariant:** client gating is UX, not security — the backend re-validates every request through AEGIS L6.

## 5. Content Security Policy (Nonce-Based) & Middleware CVE Gates

`middleware.ts` (Edge) enforces header-level CVE blocks and generates `nonce = btoa(crypto.randomUUID())` per request:

- **CVE-2025-29927 & CVE-2025-55182 gate:** rejects any request carrying `x-middleware-subrequest` or `next-action` with `403 Forbidden`; strips external `x-middleware-prefetch` headers (when `next-router-prefetch` is absent) to prevent cache-poisoning DoS.
- `script-src 'self' 'nonce-{n}' 'strict-dynamic' https://www.googletagmanager.com https://cloudflareinsights.com https://static.cloudflareinsights.com https://pagead2.googlesyndication.com` (the Worker injects this same per-request `nonce` onto `<script nonce="...">window.__PRELOADED_STATE__ = ...</script>` in `/category/` and `/market/` HTMLRewriter blocks)
- `style-src 'self' 'nonce-{n}' 'sha256-3pRED1tOXas1FXFoPb9TGCjmYe9XQsmO9OV23khV2nY=' https://fonts.googleapis.com` · `font-src 'self' data: https://fonts.gstatic.com`
- `connect-src` locked to `*.treishvaamgroup.com`, `backend.treishvaamgroup.com`, GA endpoints, Cloudflare Insights, AdSense, Google Fonts
- `frame-src 'self' *.treishvaamgroup.com backend.treishvaamgroup.com` · `media-src 'self' blob: data: https:` · `worker-src 'self' blob:` · `frame-ancestors 'self'` · `object-src 'none'` · `base-uri 'self'` · `form-action 'self'` · `upgrade-insecure-requests`

> [!WARNING]
> **Non-negotiables:** `'unsafe-inline'` and `'unsafe-eval'` must never appear in `script-src`/`style-src`. `Buffer.from()` must never be used in middleware (Edge Runtime crash — use `btoa()`). The nonce must never be logged, stored, or reused. `silent-check-sso.html` is the sole, deliberate inline-script exemption (static Keycloak iframe cannot receive the dynamic nonce; blocking it traps users in `CSP_BLOCK_OR_UNDEFINED` auth loops).

## 6. Anti-Loop Circuit Breakers (SessionStorage)

| Key | Trigger | Effect |
| :--- | :--- | :--- |
| `kc_fatal_loop_breaker` (+ `kc_fatal_error_msg`) | Token exchange succeeded but local validation failed (nonce/issuer); or repeated `authentication_expired` | Hard-halt diagnostic screen; routing tree unmounted; init skipped next load |
| `kc_silent_sso_failed` | Silent SSO/iframe failure | Silent SSO disabled for session; guest mode |
| `kc_auth_retry` | `error=temporarily_unavailable&authentication_expired` | Exactly 1 forced fresh login retry, then breaker |
| `kc_login_lock_time` | React 18 Strict Mode double-invoked `login()` | 5 s temporal lock preventing nonce overwrite |

Breaker states clear on successful authentication or explicit user reset (`sessionStorage.clear()` → `/login`).

## 7. Input Sanitization & XSS Defense

| Vector | Defense |
| :--- | :--- |
| Tiptap-rendered article HTML | **Verified live (2026-11-25):** **`SinglePostPage.js`** sanitizes article HTML in `sanitizedContent` `useMemo` before passing `content={sanitizedContent}` to **`AnnotatableProse.js:209`** (`React.memo` wrapper rendering `dangerouslySetInnerHTML={{ __html: content }}`): (1) **SSR** (`typeof window === 'undefined'`, `SinglePostPage.js:68-78,213`) runs `sanitizeSsrHtml()`, stripping `<script>`, `<iframe>`, `<object>`, `<embed>`, inline `on*=` event handlers, and neutralizing `javascript:`/`vbscript:`/`data:text/html` `href`/`src` values; (2) **Client** (`SinglePostPage.js:80-92,215-219`) registers a one-time DOMPurify `uponSanitizeElement` hook (`addDompurifyIframeHook()`, guarded by `dompurifyIframeHookAdded`) removing any `<iframe>` whose `src` does not match `^https://(www\.)?(youtube\.com/embed/\|youtube-nocookie\.com/embed/)[A-Za-z0-9_-]+([?&#].*)?$`, then calls `DOMPurify.sanitize(processed, { ADD_TAGS: ['video', 'source', 'iframe'], ADD_ATTR: [...] })`; (3) **Plain-text snippets** (`src/utils/blogUtils.js:13`) strip all tags (`ALLOWED_TAGS: []`). Paired server-side with `HtmlSanitizationService` (Jsoup safelist + YouTube-only iframes + `preserveRelativeLinks(true)`), `HtmlMaterializerService` escaping, and `ContentIntegrityService` HMAC verification (`app.security.block-tampered-posts`). |
| Worker JSON injection | `safeStringify()` escaping `<`, `>`, `&` inside CSP-nonced `<script nonce="...">window.__PRELOADED_STATE__ = ...</script>` (verified) |
| Annotation/reader tools | Fully client-side; zero third-party script evaluation; snipping tool excludes `.treish-no-capture` elements |
| SSR SSG artifact | `#server-content` div removed on mount (stale-HTML purge) |

## 8. Consolidated Security Header Matrix

| Header | middleware.ts | next.config.mjs | Worker `addSecurityHeaders()` |
| :--- | :--- | :--- | :--- |
| Content-Security-Policy | ✅ nonce-based (`btoa`) | — | Report-Only variant deleted; nonce extracted for `__PRELOADED_STATE__` |
| Cross-Origin-Opener-Policy | `same-origin-allow-popups` | `same-origin-allow-popups` | `same-origin-allow-popups` |
| Cross-Origin-Resource-Policy | deleted | **— (removed in VULN-27)** | deleted (not set) |
| X-Permitted-Cross-Domain-Policies | `none` | `none` | `none` |
| HSTS / nosniff / XSS-Protection / Referrer-Policy / Permissions-Policy | — | — | HSTS `max-age=63072000; includeSubDomains; preload`, `nosniff`, **`X-XSS-Protection: 0`** (VULN-26), `strict-origin-when-cross-origin`, `Permissions-Policy` |

> [!WARNING]
> **Live `public/_headers` status on disk (verified 2026-11-25):** `public/_headers` **still exists** (9 lines) setting `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload`, `Permissions-Policy: geolocation=(), microphone=(), camera=(), payment=()`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-site`, and `X-Permitted-Cross-Domain-Policies: none`. For Worker-proxied responses, `addSecurityHeaders()` overrides COOP/CORP/HSTS cleanly; for any static asset served directly by Cloudflare Pages without Worker header normalization, those stale `public/_headers` values remain active until the file is deleted or updated in a code pass (see FE-02 §11, §14).

## 9. AEGIS Client Telemetry (L5-BIE)

`AegisTelemetry.tsx` (`'use client'`, never SSR): passive **mousemove + keydown** listeners (no scroll listener, `aegis-biometrics.ts:133-134`); behavioral vectors (`keystrokeCount:mouseDistance:jitterSum`) hashed **client-side** via WebCrypto **SHA-256** (`aegis-biometrics.ts:96` — `crypto.subtle.digest('SHA-256', …)`). **Transmission posture (VULN-25 — verified 2026-11-25):** only `X-Aegis-Biometric-Hash` / `biometricHash` is transmitted by default. The raw behavioral vector (`X-Aegis-Biometric-Raw` header + `biometricRaw` body field) is **OFF by default** and sent **only** when `NEXT_PUBLIC_SEND_RAW_BIOMETRICS === 'true'` AND `NEXT_PUBLIC_ENFORCE_STRICT_PRIVACY !== 'true'` (`aegis-biometrics.ts:53,111`), decoupled from the GA4 privacy toggle. Endpoint: `POST /api/v1/aegis/telemetry` every 15 s. Feeds backend behavioral/entropy engines (L5).

## 10. Secrets & Environment Hygiene

- Only `NEXT_PUBLIC_*` variables are legal (Next.js). `REACT_APP_*` is prohibited and non-functional.
- No API URL, backend origin, secret, or publisher ID may be hardcoded (LICENSE §2.4; enforced by convention and review). **⚠ Deviation exists (noted 2026-08-23):** `apiConfig.js:20`, `faroConfig.js:38`, `aegis-biometrics.ts:91`, the three GEO route handlers, and both `generateMetadata` pages all carry a hardcoded fallback `https://backend.treishvaamgroup.com` — reconcile the rule with reality (remove the fallbacks or amend the rule).
- `.env` is git-ignored; only `.env.example` (value-free template) is committed. All production values live in Cloudflare Pages/Worker environment stores (FE-07 §4).
- Attempting to derive HMAC keys or Edge Signature seeds from the repository or traffic is an explicit license violation and an AEGIS-monitored attack pattern.

## 11. Compliance Notes

- GA4 defaults to **full IP retention** (Indian jurisdiction, DPDP Act 2023 posture) — never hardcode `anonymize_ip: true`. The `NEXT_PUBLIC_ENFORCE_STRICT_PRIVACY=true` env var activates anonymization without rebuild.
- **Cloudflare Email Routing & Domain Authentication:** Role-based `@treishvaamfinance.com` aliases (`contact@`, `editorial@`, `privacy@`, `security@treishvaamfinance.com`, plus `_dmarc` `rua=mailto:dmarc@treishvaamfinance.com`, catch-all Drop) operate with SPF/DKIM/DMARC (`p=quarantine`) authentication.
- **RFC 9116 `.well-known/security.txt` & Edge Access:** `public/.well-known/security.txt` discloses `Contact: mailto:security@treishvaamfinance.com` (dead `/security-acknowledgments` link removed), and `worker/worker.js` `isPublicSeoRoute()` whitelists `/.well-known/security.txt` so security crawlers receive HTTP `200` instead of Crawler Jail `403`.
- **Env-Driven Frontend Contact Config:** Public contact surfaces (`Footer.js`, `PrivacyPage.js`, `TermsPage.js`, `ContactPage.js`) consume `NEXT_PUBLIC_CONTACT_EMAIL`, `NEXT_PUBLIC_PRIVACY_EMAIL`, `NEXT_PUBLIC_EDITORIAL_EMAIL`, and `NEXT_PUBLIC_SECURITY_EMAIL` with `@treishvaamfinance.com` defaults.

## 12. Open Items — Requires Clarification

| # | Item |
| :--- | :--- |
| 1 | Explicit CSRF token mechanism (if any) for cookie-bearing endpoints (§3) — *backend confirmed CSRF-disabled + stateless Bearer (BE-02 §2), so this is closed: no CSRF tokens exist by design* |
| 2 | Client-side participation in ZKP admin gating (§1.1) — still open; no client proof generation exists in the repo |
| 3 | ~~`X-Request-ID` generation point~~ — **closed 2026-08-23:** backend `RequestIdFilter` generates it server-side; the frontend/Worker never set it |
| 4 | ~~article HTML rendered via `dangerouslySetInnerHTML` without DOMPurify on the insertion path (§7)~~ | **Closed (2026-11-25):** `SinglePostPage.js` runs SSR `sanitizeSsrHtml()` + client `DOMPurify.sanitize()` with YouTube-only iframe hook before passing `sanitizedContent` to `AnnotatableProse.js` |
| 5 | ~~raw biometric vector transmitted by default unless strict-privacy mode (§9)~~ | **Closed (2026-11-25):** raw vector (`X-Aegis-Biometric-Raw` / `biometricRaw`) is OFF by default and gated behind `NEXT_PUBLIC_SEND_RAW_BIOMETRICS === 'true'` (`aegis-biometrics.ts`, VULN-25) |
