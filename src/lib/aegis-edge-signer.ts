/**
 * AI-CONTEXT:
 * Purpose: Shared 3-part Edge HMAC signer for all Next.js SSR & GEO routes (VULN-14 / OP-18).
 * Scope: Builds `X-Aegis-Edge-Signature` (HMAC-SHA-512 hex of `signPath:timestamp:clientIp`),
 *   `X-Aegis-Edge-Timestamp`, and `X-Aegis-Client-IP` headers consumed by the backend
 *   `AegisEdgeValidationFilter`. `X-Tenant-ID: finance` is always injected.
 * Critical Dependencies: Backend: `AegisEdgeValidationFilter` (rejects unsigned fetches).
 *   Worker: `worker/worker.js` mirrors the same contract.
 * Security Constraints:
 *   - Edge Runtime only — NEVER use Node `crypto`, `Buffer`, or `fs` here.
 *   - Do NOT sign arbitrary paths: callers pass backend API paths only.
 *   - If `AEGIS_EDGE_SECRET` is unset, headers are returned WITHOUT signature (graceful
 *     degradation — the Edge/Worker serves the 200 fallback, preserving Phase 13.7 behavior).
 * Non-Negotiables:
 *   - Signature format: lowercase hex of HMAC-SHA-512 over UTF-8 `path:timestamp:ip`.
 *   - `signPath` MUST exclude query strings.
 * IMMUTABLE CHANGE HISTORY:
 * - ADDED (Batch 2C - P2.1, VULN-14 / OP-18): • Unified 3-part Edge HMAC signer across all
 *   Next.js SSR & GEO routes (replaces broken 2-part `generateEdgeSignature` + missing
 *   `X-Aegis-Edge-Timestamp` in llms.txt / ai-feed.md / ontology.json / market / category pages).
 */

export async function buildAegisSsrHeaders(
    backendPath: string,
    acceptHeader = 'application/json'
): Promise<Record<string, string>> {
    const secret = process.env.AEGIS_EDGE_SECRET || '';
    const timestamp = Date.now().toString();
    const clientIp = '127.0.0.1';
    const signPath = backendPath.split('?')[0];

    const headers: Record<string, string> = {
        'Accept': acceptHeader,
        'X-Tenant-ID': 'finance',
        'X-Aegis-Client-IP': clientIp,
    };

    if (secret) {
        const enc = new TextEncoder();
        const key = await crypto.subtle.importKey(
            'raw',
            enc.encode(secret),
            { name: 'HMAC', hash: 'SHA-512' },
            false,
            ['sign']
        );
        const sigBuf = await crypto.subtle.sign(
            'HMAC',
            key,
            enc.encode(`${signPath}:${timestamp}:${clientIp}`)
        );
        const sigHex = Array.from(new Uint8Array(sigBuf))
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('');
        headers['X-Aegis-Edge-Timestamp'] = timestamp;
        headers['X-Aegis-Edge-Signature'] = sigHex;
    }
    return headers;
}
