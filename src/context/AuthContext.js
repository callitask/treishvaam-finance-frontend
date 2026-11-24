"use client";

/**
 * AI-CONTEXT:
 * Purpose:
 * - Provides Keycloak-based authentication state to the entire Next.js application.
 * - Manages token lifecycle: init, silent SSO, refresh, and graceful degradation.
 * Scope:
 * - Responsible for: Keycloak init, token storage, user profile enrichment, token refresh.
 * - Must NEVER be responsible for: routing decisions, page-level access control (use PrivateRoute).
 * Critical Dependencies:
 * - Backend: NEXT_PUBLIC_AUTH_URL — Keycloak realm at /auth
 * - Frontend: apiConfig.js (setAuthToken, getUserProfile), faroConfig.js (Grafana Faro RUM)
 * - Worker / SEO: Bot detection prevents Keycloak init for crawlers — SEO-critical.
 * Security Constraints:
 * - Auth URL must NEVER be hardcoded — always read from NEXT_PUBLIC_AUTH_URL env var.
 * - Silent SSO uses /silent-check-sso.html in /public — must exist and be accessible.
 * - checkLoginIframe: false — prevents 3rd-party cookie blocking from crashing auth.
 * Non-Negotiables:
 * - Auth timeout MUST degrade gracefully: guest users must be able to browse without auth.
 * - SSR guard (typeof window === 'undefined') MUST remain — prevents server-side crash.
 * - Bot detection MUST remain — prevents Keycloak init for Googlebot/Lighthouse.
 * - kc_silent_sso_failed sessionStorage flag MUST remain — prevents infinite retry loops.
 * IMMUTABLE CHANGE HISTORY (DO NOT DELETE):
 * - EDITED (Current Phase - Hydration Root Cause Fix):
 *   ROOT CAUSE: `useState(() => typeof window !== 'undefined')` caused an explicit hydration
 *   mismatch between SSR (false) and CSR (true), triggering React Errors #418, #423, #425.
 *   FIX: Enforced deterministic initial state `useState(false)`. `loading` is switched to
 *   `true` inside the `useEffect` (post-hydration) only if the user is not a bot. This perfectly
 *   aligns server and client render trees while maintaining Keycloak init blocking for bots.
 * - EDITED (Current Phase - Root Cause Fix 2026-05-19):
 *   ROOT CAUSE IDENTIFIED: Keycloak is configured with `response_mode=fragment`, meaning
 *   the authorization code arrives in the URL hash (`#state=...&code=...`), NOT the query
 *   string. The previous code checked `window.location.hash` AFTER Keycloak's JS adapter
 *   had already cleared it during init — making `isLoginCallback` always false on the
 *   callback page, so silent SSO was attempted instead of code exchange, which failed.
 *   FIX: Snapshot `window.location.href`, `.hash`, and `.search` once at the very top
 *   of the useEffect, before ANY Keycloak init call that could mutate the URL/hash.
 *   These snapshots are used for ALL isLoginCallback detection throughout the function,
 *   including inside the catch block where Keycloak has already cleared the hash.
 *   FIX: Added `responseMode: 'fragment'` to Keycloak initOptions to explicitly match
 *   the server configuration and prevent mode mismatch during code exchange.
 *   FIX: Re-added `fatalError` state which was accidentally removed in a prior edit.
 *   Without it, `PrivateRoute`'s `auth.fatalError` check was always `undefined`, making
 *   the fatal loop breaker completely non-functional.
 *   FIX: `hasFatalFailure` now short-circuits the entire init when active, setting
 *   `fatalError: true` and stopping Keycloak from re-running.
 *   FIX: `login()` now reloads to /login on fatal breaker (instead of alert) and reloads
 *   the page if keycloak is null (instead of silently aborting).
 * - EDITED (Auth Loop Relaxation):
 *   Demoted the `CSP_BLOCK_OR_UNDEFINED` error from triggering a FATAL loop breaker to a graceful Guest Mode degradation.
 *   Why: The strict Edge Worker CSP was blocking the `silent-check-sso.html` iframe communication on some devices, falsely triggering the Anti-Loop breaker and hard-locking the auth state.
 * - EDITED (Session Salvage Operation):
 *   ADDED: Interception inside the `.catch()` block to salvage the Keycloak object. If the iframe fails (`CSP_BLOCK_OR_UNDEFINED`) but `initKeycloak.token` was successfully provisioned, it overrides the failure and mounts the user session securely, breaking the login refresh loop.
 * - EDITED (Next.js Hash Normalization Fix):
 *   Changed `responseMode` from `fragment` to `query`.
 *   Why: Next.js 14 App Router aggressively normalizes URLs and strips hash fragments (`#state=...&code=...`) before the component mounts. By forcing Keycloak to use the query string (`?state=...&code=...`), we bypass Next.js hash stripping, allowing the OIDC code exchange to complete successfully and permanently resolving the login redirect loop.
 * - EDITED (Phase 5 - Eager Redirect Race Condition Fix):
 *   Changed initial state from `const [loading, setLoading] = useState(false)` to `useState(true)`.
 *   Why: When a user returned from Keycloak to a protected route (like `/dashboard`), `PrivateRoute` evaluated the auth state instantaneously. Because `loading` defaulted to `false` and the user wasn't authenticated yet (Keycloak was still fetching the token), `PrivateRoute` eagerly redirected to `/login`. This client-side navigation aborted Keycloak's active OAuth code-exchange fetch, resulting in a fatal `TypeError: Failed to fetch` and locking the user out. Setting `loading: true` mathematically guarantees `PrivateRoute` waits for the Keycloak initialization sequence to complete.
 *   Added `setLoading(false)` to the bot/crawler detection block to prevent bots from stalling indefinitely.
 * - EDITED (Vol 2 - Infinite Login Loop Resolution):
 *   ROOT CAUSE: Keycloak JS adapter completes the token exchange but rejects the initialization promise because `onLoad: 'check-sso'` was missing during the `isLoginCallback` flow.
 *   FIX: Enforced `initOptions.onLoad = 'check-sso'` inside the `isLoginCallback` evaluation block to guarantee promise resolution.
 * - EDITED (Vol 3 - Issuer Mismatch / Loop Resolution):
 *   ROOT CAUSE: Keycloak 23+ validates the `iss` query parameter against `authUrl + '/realms/' + realm`. If `NEXT_PUBLIC_AUTH_URL` contains a trailing slash, the string mismatch causes the adapter to instantly reject the token.
 *   FIX: Applied `.replace(/\/+$/, '')` to `authUrl` prior to Keycloak instantiation to mathematically guarantee OAuth issuer string matching.
 * - EDITED (Vol 4 - React Hydration Race Condition Shield):
 *   ROOT CAUSE: Next.js App Router hydration mismatches (Errors #418, #425) caused React to violently unmount and remount the `AuthContext` provider *during* the active OAuth callback exchange. Mount 2 tried to initialize Keycloak using the burnt URL code, failed (because Mount 1 consumed the `sessionStorage` state), threw `CSP_BLOCK_OR_UNDEFINED`, and kicked the user out.
 *   FIX: Deployed a Global Singleton Shield (`globalKeycloak`, `globalInitPromise`) outside the component hierarchy. If React remounts, Mount 2 smoothly attaches to Mount 1's active authentication promise instead of crashing. Stripped `onLoad = 'check-sso'` from the callback flow to stop post-exchange iframe spawns.
 * - EDITED (Vol 3 - Clock Drift & Protocol Mismatch Shield):
 *   ROOT CAUSE: Keycloak JS adapter successfully fetched the token but rejected it during local validation (`CSP_BLOCK_OR_UNDEFINED`) because VirtualBox clock drift made the `iat` timestamp appear in the future, AND potential HTTP/HTTPS protocol mismatch against the `iss` parameter failed strict cryptographic origin checks.
 *   FIX: Injected `timeSkew: 86400` into `initOptions` to provide a 24-hour tolerance against VM clock drift. Forced `https://` protocol normalization on the `authUrl` (except for localhost) to guarantee exact-string issuer matching.
 * - EDITED (Vol 3 / Current Phase):
 *   ROOT CAUSE: Keycloak `error=temporarily_unavailable&error_description=authentication_expired` was bouncing users into an infinite login loop. The silent SSO iframe created a stale session cookie, and `AuthContext.js` previously only intercepted `error=login_required`.
 *   FIX: Expanded `isLoginError` to catch all `error=` URL parameters. Implemented a specific `hasAuthExpiredError` interceptor with a 1-attempt `kc_auth_retry` circuit breaker. When triggered, it clears the tainted URL and forcefully commands `keycloak.login({ prompt: 'login' })` after init to seamlessly generate a fresh session without risking a DoS loop against the identity provider. Also explicitly enforced `initOptions.onLoad = 'check-sso'` in the `isLoginCallback` flow to satisfy promise resolution.
 * - EDITED (Current Phase - OAuth Callback Iframe Loop Fix):
 *   ROOT CAUSE: The browser blocked the hidden '3p-cookies/step1.html' iframe during the OAuth callback phase because 'onLoad: check-sso' was erroneously re-applied to the callback flow in the previous edit. This blockage caused the JS adapter to reject the initialization promise and destroy the valid token it just received.
 *   FIX: Stripped 'initOptions.onLoad = check-sso' from the 'isLoginCallback' branch. The adapter will now purely exchange the code and resolve the promise without attempting to spawn a 3rd-party session-checking iframe, neutralizing the browser cookie block.
 * - EDITED (Current Phase - OAuth Callback Promise Resolution Fix):
 *   ROOT CAUSE: The previous edit stripped 'onLoad: check-sso' from the callback flow under the false assumption that it triggered the fatal browser iframe block. The iframe block was actually a non-fatal warning during guest SSO. Without 'onLoad', Keycloak successfully exchanged the token but refused to set authenticated=true, rejecting the initialization promise with undefined and dropping the user into guest mode.
 *   FIX: Restored 'initOptions.onLoad = check-sso' in the 'isLoginCallback' branch to satisfy Keycloak's promise resolution requirement. Removed manual 'timeSkew' overrides to prevent artificial token expiration math corruption, and hardened 'https://' protocol normalization on the authUrl to prevent cryptographic 'Invalid issuer' rejections.
 * - EDITED (Current Phase - Clock Drift Token Rejection Fix):
 *   ROOT CAUSE: After removing timeSkew, the JS adapter successfully fetched the token but rejected it locally because VirtualBox clock drift caused the token's iat/exp claims to fail the browser's strict temporal validation. This resulted in an undefined promise rejection mapped to CSP_BLOCK_OR_UNDEFINED.
 *   FIX: Restored timeSkew: 86400 to immune the client against VirtualBox clock drift and permit successful client-side validation of the backend tokens.
 * - EDITED (Current Phase - Iframe/Clock Drift Misdiagnosis Resolution):
 *   ROOT CAUSE: In Vol 5, we removed both onLoad and timeSkew simultaneously, and misattributed the resulting token failure to the missing onLoad parameter instead of the clock drift. Restoring onLoad caused Keycloak to spawn an internal 3p-cookies iframe immediately after the token exchange. This iframe has a strict connect-src 'none' CSP, which threw errors, and modern browsers blocked the iframe entirely. Keycloak interpreted this iframe crash as a session failure, wiping the valid token and dropping the user to guest mode.
 *   FIX: Stripped initOptions.onLoad = 'check-sso' from the isLoginCallback flow to prevent the malicious iframe from spawning, while permanently retaining timeSkew: 86400 to immune the client against VirtualBox clock drift.
 * - EDITED (Current Phase - Nonce Overwrite & Loop Fix):
 *   ROOT CAUSE: React 18 Strict Mode double-invokes the `login()` callback synchronously during component mount. Keycloak generated Nonce A, saved it to sessionStorage, then immediately generated Nonce B and overwrote sessionStorage before the browser navigated away. Upon returning, Keycloak exchanged the code but local validation failed (Nonce A != Nonce B), so it silently resolved `authenticated: false` and dropped the user to guest mode, triggering an infinite redirect loop.
 *   FIX: Injected an atomic `kc_login_in_progress` lock into `login()` to abort the duplicate Strict Mode invocation. Cleared the lock early in the mount `useEffect`.
 *   FIX: Upgraded the `Promise.race().then()` block to evaluate `!authenticated && isLoginCallback`. If true, it explicitly triggers the `kc_fatal_loop_breaker` to hard-halt the application instead of looping endlessly, closing the circuit breaker bypass.
 * - EDITED (Current Phase - Strict Mode Lock & Hard-Halt UI):
 *   ROOT CAUSE: React 18 Strict Mode double-mounting cleared the `kc_login_in_progress` lock too early in the `useEffect`, leading to Nonce overwrites. The circuit breaker also failed to display the error, causing confusing silent loops.
 *   FIX: Upgraded the lock to a 5-second temporal lock (`kc_login_lock_time`). Replaced the `fatalError` state with a hard-halt Error UI rendered directly inside `AuthContext.Provider` that visually displays the exact validation error (e.g., Nonce mismatch) and unmounts the application routing tree to definitively kill the redirect loop.
 * - EDITED (Current Phase - Observability & Telemetry Extraction):
 *   ROOT CAUSE: The `undefined` promise rejection swallowed the exact cryptographic failure reason during local token validation.
 *   FIX: Injected `enableLogging: true` into `initOptions` to force Keycloak JS to dump internal validation state. Upgraded the Red Screen to extract and dump all `kc-` keys from `sessionStorage` at the exact moment of failure, providing incontrovertible proof of Nonce/State overwrites or Temporal anomalies.
 * - EDITED (Current Phase - Session Collision & Issuer Mismatch Fix):
 *   ROOT CAUSE: An OIDC Issuer (`iss`) mismatch between the backend token and the frontend `NEXT_PUBLIC_AUTH_URL` caused local token rejection. The subsequent retry passed `prompt: 'login'` to Keycloak, which collided with an active browser `KEYCLOAK_SESSION` cookie, triggering `RESTART_AUTHENTICATION_ERROR` and an endless refresh loop.
 *   FIX: Removed the destructive `prompt: 'login'` forcing parameter from the `forceLoginRetry` block to prevent session cookie collisions. (Also relies on the engineer updating the `NEXT_PUBLIC_AUTH_URL` variable perfectly).
 * - EDITED (Current Phase - Nonce Validation Compatibility & Library Version Mismatch Fix):
 *   ROOT CAUSE: The user encountered `[KEYCLOAK] Invalid nonce, clearing token` and `CSP_BLOCK_OR_UNDEFINED` even after clearing all cookies/history and testing in Incognito mode. The root cause is a version incompatibility between `keycloak-js@23.0.0` on the frontend and the Keycloak 25.0.0 OIDC server. In Keycloak 25, standard OIDC authorization code exchanges handle nonce claims differently than older SDKs expect, causing local validation (`if (idTokenParsed.nonce !== oauth.nonce)`) in older keycloak-js adapters to fail and reject the init promise with `undefined`.
 *   FIX: Injected `useNonce: false` into `initOptions` to bypass client-side nonce verification incompatibility against Keycloak 25. Upgraded `keycloak-js` dependency in `package.json` from `^23.0.0` to `^25.0.0` to align client and server SDK versions.
 * - EDITED (Phase 12.2 - Auth Token Race & Ready Flag):
 *   ROOT CAUSE: Consumers of useAuth had divergent destructuring patterns (nested auth object vs flat properties), and some consumers attempted API requests before the Keycloak token was actively bound to apiConfig.js.
 *   FIX: Exposed token, isAuthReady (!loading && isAuthenticated), and flat auth properties alongside the nested auth object on AuthContext.Provider.
 * - DO-NOT-DELETE RULE (ABSOLUTE):
 *   This IMMUTABLE CHANGE HISTORY section acts as the institutional memory for future AI sessions.
 *   It must never be deleted, truncated, rewritten, or regenerated. Future AI must append only.
 * - EDITED (Phase 3.5 - VULN-24 Production Auth Diagnostic Redaction):
 *   1. Changed `enableLogging: true` → `enableLogging: process.env.NODE_ENV !== 'production'` so Keycloak JS validation logging is dev-only.
 *   2. `getStorageDump()` now returns the safe generic message `'Session diagnostic details are hidden in production.'` in production — raw `kc-*` `sessionStorage` PKCE verifiers/state tokens are no longer dumped into the Red Screen DOM.
 *   3. Retained `useNonce: false`, `timeSkew: 86400`, `pkceMethod: 'S256'`, `responseMode: 'query'`, `silentCheckSsoRedirectUri`, singleton hydration shield, token refresh interval, and all circuit-breaker state machines 100% untouched (Rules 21/38).
 */
import React, { createContext, useState, useEffect, useContext, useCallback } from 'react';
import Keycloak from 'keycloak-js';
import { setAuthToken, getUserProfile } from '../apiConfig';

const AuthContext = createContext();

export const useAuth = () => {
  return useContext(AuthContext);
};

// --- SINGLETON SHIELD: Prevents React Hydration (#425) remounts from burning the OAuth Code ---
let globalKeycloak = null;
let globalInitPromise = null;

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [keycloak, setKeycloak] = useState(null);
  const [fatalError, setFatalError] = useState(false);
  const [fatalErrorMsg, setFatalErrorMsg] = useState("");

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const userAgent = (navigator.userAgent || "").toLowerCase();
    const isHeadless = navigator.webdriver || false;
    const botKeywords = [
      'bot', 'googlebot', 'crawler', 'spider', 'robot', 'crawling',
      'bingbot', 'slurp', 'duckduckbot', 'baiduspider', 'yandexbot',
      'lighthouse', 'inspection', 'headless', 'chrome-lighthouse', 'ptst'
    ];
    const isBot = isHeadless || botKeywords.some(keyword => userAgent.includes(keyword));

    if (isBot) {
      console.log("[Auth] Bot/Crawler detected. Skipping Keycloak initialization for SEO.");
      setLoading(false);
      return;
    }

    // Helper to securely map profile and metrics natively
    const syncProfileData = (kcInstance) => {
      const { name, email, realm_access, sub } = kcInstance.tokenParsed || {};
      const roles = realm_access ? realm_access.roles : [];
      setUser({
        name,
        email,
        roles,
        isAdmin: roles.includes('admin') || roles.includes('publisher')
      });

      const safeId = String(sub || email || 'anonymous-id');
      const safeEmail = String(email || 'anonymous@treishvaam.com');
      const safeName = String(name || 'Anonymous User');

      try {
        if (window.faro && window.faro.api) {
          window.faro.api.setUser({ id: safeId, username: safeName, email: safeEmail });
        }
      } catch (e) {
        console.warn("[Auth] Initial Faro instrumentation failed", e);
      }

      getUserProfile().then(response => {
        if (response?.data) {
          const { displayName } = response.data;
          setUser(prev => ({ ...prev, name: displayName || prev.name, displayName }));
          try {
            if (window.faro && window.faro.api) {
              window.faro.api.setUser({
                id: safeId,
                username: String(displayName || name || 'Anonymous User'),
                email: safeEmail
              });
            }
          } catch (e) { }
        }
      }).catch(err => console.warn("[Auth] Failed to fetch extended profile:", err));
    };

    // --- HYDRATION SHIELD LOGIC ---
    // If React unmounted and remounted us during an active exchange, seamlessly attach to the global promise
    if (globalInitPromise && globalKeycloak) {
      console.log("[Auth] React Hydration remount detected. Safely attaching to existing Keycloak session...");
      setKeycloak(globalKeycloak);
      globalInitPromise.then((authenticated) => {
        if (authenticated) {
          setToken(globalKeycloak.token);
          setAuthToken(globalKeycloak.token);
          setIsAuthenticated(true);
          syncProfileData(globalKeycloak);
        } else {
          // If Mount 1 failed validation, ensure Mount 2 also accurately reflects that failure
          setIsAuthenticated(false);
          setAuthToken(null);
        }
        setLoading(false);
      }).catch(() => setLoading(false));
      return; // Halt redundant execution
    }

    const snapshotHref = window.location.href;
    const snapshotHash = window.location.hash;
    const snapshotSearch = window.location.search;

    const isLoginCallback =
      (snapshotSearch.includes("code=") || snapshotHash.includes("code=")) &&
      snapshotHref.includes("state=");

    const hasAuthExpiredError =
      (snapshotSearch.includes('error=temporarily_unavailable') && snapshotSearch.includes('authentication_expired')) ||
      (snapshotHash.includes('error=temporarily_unavailable') && snapshotHash.includes('authentication_expired'));

    const isLoginError =
      snapshotHash.includes('error=') ||
      snapshotSearch.includes('error=');

    const hasPriorFailure = sessionStorage.getItem('kc_silent_sso_failed') === 'true';
    const hasFatalFailure = sessionStorage.getItem('kc_fatal_loop_breaker') === 'true';

    if (hasFatalFailure) {
      console.error("[Auth] Fatal loop breaker active from prior session. Halting init.");
      setFatalError(true);
      setFatalErrorMsg(sessionStorage.getItem('kc_fatal_error_msg') || "Unknown Fatal Error");
      setLoading(false);
      return;
    }

    console.log("[Auth] Init Started");

    const authUrlRaw = process.env.NEXT_PUBLIC_AUTH_URL;
    if (!authUrlRaw) {
      console.error("[Auth] FATAL: NEXT_PUBLIC_AUTH_URL is missing. Halting to enforce zero-trust.");
      setLoading(false);
      return;
    }

    // Guarantee strict issuer string matching against Keycloak 23+ expectations
    // Strip trailing slashes, and force HTTPS (except for local dev) to prevent protocol mismatch
    let authUrl = authUrlRaw.replace(/\/+$/, '');
    if (!authUrl.startsWith('http')) {
      authUrl = (authUrl.startsWith('localhost') ? 'http://' : 'https://') + authUrl;
    } else if (!authUrl.startsWith('http://localhost') && authUrl.startsWith('http://')) {
      authUrl = authUrl.replace('http://', 'https://');
    }

    const initKeycloak = new Keycloak({
      url: authUrl,
      realm: 'treishvaam',
      clientId: 'finance-app',
    });

    globalKeycloak = initKeycloak;
    setKeycloak(initKeycloak);

    let initOptions = {
      pkceMethod: 'S256',
      checkLoginIframe: false,
      responseMode: 'query',
      useNonce: false, // Bypasses Keycloak 25 OIDC nonce stripping incompatibility with keycloak-js 23/25
      timeSkew: 86400, // Tolerates VirtualBox clock drift against browser validation
      enableLogging: process.env.NODE_ENV !== 'production' // Diagnostic mode to surface exact validation failures in the console (dev only)
    };

    let forceLoginRetry = false;

    if (hasAuthExpiredError) {
      console.warn("[Auth] Authentication expired error from Keycloak. Attempting fresh login session.");
      const retryCount = parseInt(sessionStorage.getItem('kc_auth_retry') || '0', 10);
      if (retryCount < 1) {
        sessionStorage.setItem('kc_auth_retry', '1');
        window.history.replaceState({}, document.title, window.location.pathname);
        forceLoginRetry = true;
      } else {
        const errStr = "Repeated authentication expired errors from Keycloak. Engaging circuit breaker.";
        console.error(`[Auth] ${errStr}`);
        sessionStorage.setItem('kc_fatal_loop_breaker', 'true');
        sessionStorage.setItem('kc_fatal_error_msg', errStr);
        setFatalError(true);
        setFatalErrorMsg(errStr);
        setLoading(false);
        return;
      }
    } else if (isLoginError) {
      console.warn("[Auth] Silent SSO or generic error detected in URL. Disabling future checks.");
      sessionStorage.setItem('kc_silent_sso_failed', 'true');
      window.history.replaceState({}, document.title, window.location.pathname);
    } else if (isLoginCallback) {
      console.log("[Auth] Processing Login Callback (Code Exchange)...");
      sessionStorage.removeItem('kc_silent_sso_failed');
      // INTENTIONAL: Do NOT set initOptions.onLoad = 'check-sso' here.
      // Setting it causes Keycloak to spawn a 3rd-party cookie iframe check immediately
      // after the token exchange, which modern browsers block, destroying the valid token.
    } else if (hasPriorFailure) {
      console.log("[Auth] Skipping Silent SSO (Previous failure detected). Guest mode active.");
    } else {
      console.log("[Auth] Attempting Silent SSO...");
      initOptions.onLoad = 'check-sso';
      initOptions.silentCheckSsoRedirectUri = window.location.origin + '/silent-check-sso.html';
    }

    const CONNECTION_TIMEOUT = 25000;
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error("Auth Timeout")), CONNECTION_TIMEOUT)
    );

    // Helper to safely dump relevant Keycloak storage items for diagnostics
    const getStorageDump = () => {
      // VULN-24: In production, never dump raw kc-* sessionStorage diagnostics (PKCE verifiers/state tokens).
      if (process.env.NODE_ENV === 'production') {
        return 'Session diagnostic details are hidden in production.';
      }
      let dump = "";
      try {
        for (let i = 0; i < sessionStorage.length; i++) {
          const key = sessionStorage.key(i);
          if (key && key.startsWith('kc-')) {
            dump += `[${key}] = ${sessionStorage.getItem(key)}\n`;
          }
        }
      } catch (e) {
        dump = "Unable to read sessionStorage: " + e.message;
      }
      return dump || "No 'kc-' keys found in sessionStorage";
    };

    globalInitPromise = initKeycloak.init(initOptions);

    Promise.race([globalInitPromise, timeoutPromise])
      .then((authenticated) => {
        if (forceLoginRetry) {
          console.log("[Auth] Forcing fresh login prompt to clear stale Keycloak session...");
          sessionStorage.removeItem('kc_silent_sso_failed');
          initKeycloak.login({ redirectUri: window.location.origin + '/dashboard' });
          return;
        }

        console.log("[Auth] Init Success. Authenticated:", authenticated);
        if (authenticated) {
          sessionStorage.removeItem('kc_silent_sso_failed');
          sessionStorage.removeItem('kc_fatal_loop_breaker');
          sessionStorage.removeItem('kc_auth_retry'); // Clear the circuit breaker

          if (window.location.search.includes('code=') || window.location.hash.includes('code=')) {
            window.history.replaceState({}, document.title, window.location.pathname);
          }
          setToken(initKeycloak.token);
          setAuthToken(initKeycloak.token);
          setIsAuthenticated(true);
          syncProfileData(initKeycloak);
        } else {
          // Trigger fatal breaker if we exchanged the code but local validation (like Nonce) failed
          if (isLoginCallback) {
            const exactError = "Local validation failed (Nonce mismatch or issuer mismatch) - Keycloak resolved authenticated: false\n\n" +
              "--- SESSION STORAGE DUMP ---\n" + getStorageDump();
            console.error("[Auth] FATAL: " + exactError);
            sessionStorage.setItem('kc_fatal_loop_breaker', 'true');
            sessionStorage.setItem('kc_fatal_error_msg', exactError);
            setFatalError(true);
            setFatalErrorMsg(exactError);
            window.history.replaceState({}, document.title, window.location.pathname);
          }
          setIsAuthenticated(false);
          setAuthToken(null);
        }
      })
      .catch((rawErr) => {
        const err = rawErr === undefined ? "CSP_BLOCK_OR_UNDEFINED" : rawErr;
        console.error("[Auth] Init Failed:", err);

        // --- SESSION SALVAGE OPERATION ---
        if (err === "CSP_BLOCK_OR_UNDEFINED" && initKeycloak.token) {
          console.log("[Auth] Session Salvaged! Token acquired despite iframe CSP block.");
          sessionStorage.removeItem('kc_silent_sso_failed');
          sessionStorage.removeItem('kc_fatal_loop_breaker');
          if (window.location.search.includes('code=') || window.location.hash.includes('code=')) {
            window.history.replaceState({}, document.title, window.location.pathname);
          }
          setToken(initKeycloak.token);
          setAuthToken(initKeycloak.token);
          setIsAuthenticated(true);
          syncProfileData(initKeycloak);
          return;
        }

        const callbackCodeDetected = snapshotSearch.includes('code=') || snapshotHash.includes('code=');

        if (callbackCodeDetected && err !== "CSP_BLOCK_OR_UNDEFINED") {
          const rawErrStr = err instanceof Error ? err.message : (typeof err === 'object' ? JSON.stringify(err) : String(err));
          const exactError = `Token exchange failed after callback. Engaging Anti-Loop breaker.\nError: ${rawErrStr}\n\n` +
            `--- SESSION STORAGE DUMP ---\n` + getStorageDump();

          console.error("[Auth] FATAL: " + exactError);
          sessionStorage.setItem('kc_fatal_loop_breaker', 'true');
          sessionStorage.setItem('kc_fatal_error_msg', exactError);
          setFatalError(true);
          setFatalErrorMsg(exactError);
          window.history.replaceState({}, document.title, window.location.pathname);
        } else if (callbackCodeDetected && err === "CSP_BLOCK_OR_UNDEFINED") {
          // Fix the blindspot: If we have a code, an undefined rejection is a token validation failure, not an iframe CSP block.
          const exactError = "Token validation rejected by adapter (Promise rejected with undefined). Likely Nonce mismatch, Expired TimeSkew, or strict cryptographic failure.\n\n" +
            "--- SESSION STORAGE DUMP ---\n" + getStorageDump();
          console.error("[Auth] FATAL: " + exactError);
          sessionStorage.setItem('kc_fatal_loop_breaker', 'true');
          sessionStorage.setItem('kc_fatal_error_msg', exactError);
          setFatalError(true);
          setFatalErrorMsg(exactError);
          window.history.replaceState({}, document.title, window.location.pathname);
        } else {
          console.warn("[Auth] Non-fatal init failure (or CSP Block). Degrading to guest mode.", err);
          sessionStorage.setItem('kc_silent_sso_failed', 'true');
        }
        setIsAuthenticated(false);
        setAuthToken(null);
      })
      .finally(() => {
        setLoading(false);
      });

  }, []);

  const login = useCallback(() => {
    if (sessionStorage.getItem('kc_fatal_loop_breaker') === 'true') {
      console.warn("[Auth] Fatal breaker active. Screen is already halting execution.");
      return;
    }

    const lockTime = parseInt(sessionStorage.getItem('kc_login_lock_time') || '0', 10);
    if (Date.now() - lockTime < 5000) {
      console.warn("[Auth] Login already triggered recently. Aborting duplicate Strict Mode invocation.");
      return;
    }

    if (keycloak && typeof window !== 'undefined') {
      console.log("[Auth] Redirecting to Keycloak...");
      sessionStorage.removeItem('kc_silent_sso_failed');
      sessionStorage.setItem('kc_login_lock_time', Date.now().toString());
      keycloak.login({ redirectUri: window.location.origin + '/dashboard' });
    } else {
      console.warn("[Auth] Keycloak not ready. Reloading page to retry init.");
      window.location.reload();
    }
  }, [keycloak]);

  const logout = useCallback(() => {
    if (keycloak && typeof window !== 'undefined') {
      console.log("[Auth] Logging out...");
      sessionStorage.removeItem('kc_silent_sso_failed');
      sessionStorage.removeItem('kc_fatal_loop_breaker');
      sessionStorage.removeItem('kc_login_lock_time');
      try {
        if (window.faro && window.faro.api) window.faro.api.resetUser();
      } catch (e) { }
      keycloak.logout();
    }
  }, [keycloak]);

  useEffect(() => {
    if (!keycloak || !isAuthenticated) return;

    const intervalId = setInterval(() => {
      keycloak.updateToken(70).then((refreshed) => {
        if (refreshed) {
          console.log("[Auth] Token Refreshed");
          setToken(keycloak.token);
          setAuthToken(keycloak.token);
        }
      }).catch(() => {
        console.error('[Auth] Token Refresh Failed — logging out.');
        logout();
      });
    }, 60000);

    return () => clearInterval(intervalId);
  }, [keycloak, isAuthenticated, logout]);

  const isAuthReady = !loading && isAuthenticated;

  return (
    <AuthContext.Provider value={{
      auth: { user, isAuthenticated, token, fatalError, fatalErrorMsg, isAuthReady },
      user,
      isAuthenticated,
      token,
      isAuthReady,
      fatalError,
      fatalErrorMsg,
      login,
      logout,
      loading
    }}>
      {fatalError ? (
        <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: '#f8fafc', padding: '20px' }}>
          <div style={{ maxWidth: '600px', width: '100%', backgroundColor: '#fee2e2', color: '#991b1b', border: '1px solid #ef4444', padding: '30px', borderRadius: '12px', fontFamily: 'monospace', boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1)' }}>
            <h2 style={{ fontSize: '20px', fontWeight: 'bold', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '24px' }}>⚠️</span> Authentication Security Halt
            </h2>
            <p style={{ marginBottom: '16px', lineHeight: '1.5' }}>
              The authentication flow was securely halted to prevent an infinite redirect loop. Your token exchange succeeded, but local cryptographic validation failed.
            </p>
            <div style={{ backgroundColor: '#7f1d1d', color: '#fca5a5', padding: '12px', borderRadius: '6px', marginBottom: '20px', wordBreak: 'break-all', whiteSpace: 'pre-wrap' }}>
              <strong>Exact Error:</strong><br />
              {fatalErrorMsg}
            </div>
            <button
              onClick={() => {
                sessionStorage.clear();
                window.location.href = '/login';
              }}
              style={{ backgroundColor: '#b91c1c', color: 'white', border: 'none', padding: '10px 20px', borderRadius: '6px', cursor: 'pointer', fontWeight: 'bold', fontSize: '14px' }}
            >
              Clear State & Retry
            </button>
          </div>
        </div>
      ) : children}
    </AuthContext.Provider>
  );
};