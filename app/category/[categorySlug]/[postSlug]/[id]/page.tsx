/**
 * AI-CONTEXT:
 *
 * Purpose:
 * - Next.js App Router Server Component wrapper for the Single Post page.
 * - Handles Edge SSR metadata generation (SEO / OpenGraph / Canonical) and renders the client component.
 *
 * Scope:
 * - Responsible for: generateMetadata (server-side SEO), rendering SinglePostPage client component.
 * - Must NEVER be responsible for: data fetching for the page body (handled in SinglePostPage client component).
 *
 * Critical Dependencies:
 * - Backend: NEXT_PUBLIC_API_URL → /api/v1/posts/url/:id
 * - Frontend: src/pages/SinglePostPage.js (client component)
 * - Worker / SEO: generateMetadata runs at Edge — must be null-safe for all API response fields.
 *
 * Security Constraints:
 * - API_URL must NEVER be hardcoded — always read from NEXT_PUBLIC_API_URL env var.
 * - MUST generate native WebCrypto HMAC-SHA512 signatures to penetrate backend Zero-Trust Aegis filters.
 *
 * Non-Negotiables:
 * - generateMetadata MUST handle undefined/null API responses without throwing.
 * - export const runtime = 'edge' MUST remain — required for Cloudflare Pages Edge SSR.
 * - All post property accesses MUST use optional chaining (?.) — API may return undefined on timeout.
 * - MUST explicitly declare canonical URLs to prevent GSC duplicate indexing anomalies.
 *
 * Change Intent:
 * - Extended the Zero-Trust cryptographic boundary into the Edge SSR to resolve the 403 Forbidden
 * "Article Not Found" metadata failure and injected enterprise SEO/GEO canonical tags.
 *
 * IMMUTABLE CHANGE HISTORY (DO NOT DELETE):
 * - ADDED:
 * • export const runtime = 'edge' — opt-in to Cloudflare Edge SSR routing.
 * • generateMetadata — native Next.js server-side SEO / OpenGraph generation.
 * • Phase: Next.js migration (CRA → Next.js 14 App Router)
 *
 * - EDITED:
 * • Removed generateStaticParams — upgraded to Cloudflare Edge SSR (dynamic).
 *
 * - EDITED (Phase 2 Bug Fix):
 * • FIXED: TypeError: Cannot read properties of undefined (reading 'id') on Single Post pages.
 * • Added `if (!post || typeof post !== 'object')` guard. Added optional chaining.
 *
 * - EDITED (Phase 2 Bug Fix - Followup):
 *   • Wrapped params in `await Promise.resolve(params)` to handle Next.js 15 Promise-based params safely.
 *
 * - EDITED (2026-05-14 BUG-FINANCE-01 Fix B):
 *   • Added `headers: { 'X-Tenant-ID': 'finance' }` to the generateMetadata server-side fetch call.
 *   • Why: This server-side fetch runs at the Edge and bypasses the Cloudflare Worker entirely.
 *     Without the X-Tenant-ID header, the backend TenantInterceptor falls back to DEFAULT_TENANT="public".
 *     Posts stored with tenantId="finance" return no data → generateMetadata returns
 *     { title: 'Article Not Found | Treishvaam Finance' } → page shows "Article Not Found".
 *   • What behavior must remain unchanged: cache: 'no-store', null-safety guards, optional chaining,
 *     export const runtime = 'edge', all OpenGraph and Twitter card metadata fields.
 *
 * - EDITED (Phase 5 — Zero-Trust Edge Signature & Canonical GSC Fix):
 *   • Added `generateEdgeSignature()` WebCrypto helper to mathematically sign the metadata fetch.
 *   • Why: `generateMetadata` bypasses the Edge Worker. Lacking the `X-Aegis-Edge-Signature`, the backend 
 *     Aegis filter returned 403 Forbidden, triggering a blind fallback to "Article Not Found".
 *   • Added Next.js `alternates: { canonical }` and mirrored the explicit canonical URL in OpenGraph metadata.
 *   • Why: Resolves Google Search Console (GSC) duplicate/unindexed URL anomalies to enforce strict GEO/AIEO standards.
 * - EDITED (Phase 6 - Strict Content Negotiation Fix):
 *   • Injected `'Accept': 'application/json'` into the `generateMetadata` fetch headers.
 *   • Why: Spring Boot 3 enforces strict content negotiation. Without this header, the backend rejected the Edge SSR fetch with a `406 HttpMediaTypeNotAcceptableException`. Next.js interpreted the failure as a missing article and silently fell back to rendering "Article Not Found" in the `<title>` tag and SEO metadata.
 *
 * - EDITED (Batch 2C - P2.1, VULN-14 / OP-18):
 *   • Replaced the inline `generateEdgeSignature(path, timestamp, ip, secret)` helper with the unified
 *     `buildAegisSsrHeaders(apiPath, 'application/json')` from `src/lib/aegis-edge-signer.ts` (3-part
 *     Edge HMAC contract, VULN-14 fix).
 *   • Removed manual `X-Aegis-Client-IP`, `X-Aegis-Edge-Timestamp`, and `X-Aegis-Edge-Signature` headers
 *     (the signer emits all three). Removed the `EDGE_SECRET` local (no longer needed).
 *   • Behavior preserved: null-safety guards, `Accept: application/json`, `X-Tenant-ID: finance`,
 *     `cache: 'no-store'`, canonical URL, and all OpenGraph/Twitter metadata fields.
 *
 * - DO-NOT-DELETE RULE:
 * This IMMUTABLE CHANGE HISTORY section must never be deleted,
 * truncated, rewritten, or regenerated. Future AI must append only.
 *
 * - EDITED (Batch 4 - Dead Download Route Removal & Empty Post Guard):
 *   • Added `resolveUploadImageUrl()` helper routing bare/upload thumbnails to `/api/v1/uploads/` with `.webp` extension fallback and `/logo.webp` fallback instead of the dead file-download route.
 *   • Updated `generateMetadata()` post check to require `post.id || post.title` so empty `{}` Worker fallbacks are not treated as valid articles.
 */
import SinglePostPage from '../../../../../src/pages/SinglePostPage';
import { buildAegisSsrHeaders } from '../../../../../src/lib/aegis-edge-signer';

export const runtime = 'edge';

function resolveUploadImageUrl(rawUrl: unknown, apiBase = 'https://treishvaamfinance.com'): string {
    const fallback = 'https://treishvaamfinance.com/logo.webp';
    if (!rawUrl || typeof rawUrl !== 'string' || rawUrl.includes('[object Object]')) {
        return fallback;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed) return fallback;
    const siteOrigin = apiBase || 'https://treishvaamfinance.com';
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        return trimmed;
    }
    if (trimmed.startsWith('/api/v1/uploads/')) {
        return `${siteOrigin}${trimmed}`;
    }
    if (trimmed.startsWith('/uploads/')) {
        return `${siteOrigin}/api/v1${trimmed}`;
    }
    if (trimmed.startsWith('uploads/')) {
        return `${siteOrigin}/api/v1/${trimmed}`;
    }
    if (trimmed.startsWith('/')) {
        return `${siteOrigin}${trimmed}`;
    }
    const withExt = /\.[a-z0-9]{2,5}(\?.*)?$/i.test(trimmed) ? trimmed : `${trimmed}.webp`;
    return `${siteOrigin}/api/v1/uploads/${withExt}`;
}

// Native Next.js Server-Side SEO Generation at the Edge
export async function generateMetadata({ params }: { params: any }) {
    const API_URL = process.env.NEXT_PUBLIC_API_URL || 'https://backend.treishvaamgroup.com';

    try {
        // Next.js 15 compat: resolve params as a promise to prevent undefined errors
        const resolvedParams = await Promise.resolve(params);

        if (!resolvedParams || !resolvedParams.id) {
            return { title: 'Article Not Found | Treishvaam Finance' };
        }

        const canonicalUrl = `https://treishvaamfinance.com/category/${resolvedParams.categorySlug}/${resolvedParams.postSlug}/${resolvedParams.id}`;

        const apiPath = `/api/v1/posts/url/${resolvedParams.id}`;
        const headers = await buildAegisSsrHeaders(apiPath, 'application/json');

        const res = await fetch(`${API_URL}${apiPath}`, {
            cache: 'no-store',
            headers,
        });

        if (!res.ok) {
            return { title: 'Article Not Found | Treishvaam Finance' };
        }

        const post = await res.json();

        if (!post || typeof post !== 'object' || (!post.id && !post.title)) {
            return { title: 'Article Not Found | Treishvaam Finance' };
        }

        const candidateImage = [post?.thumbnailUrl, post?.thumbnails?.[0]?.imageUrl, post?.coverImageUrl]
            .find((val) => typeof val === 'string' && val.trim() !== '' && !val.includes('[object Object]') && !/\.(mp4|m3u8|webm)(\?.*)?$/i.test(val.trim()) && !val.includes('/raw/') && !val.includes('/hls/'));
        const coverImage = resolveUploadImageUrl(candidateImage, 'https://treishvaamfinance.com');

        const title = post?.title ? `${post.title} | Treishvaam Finance` : 'Article | Treishvaam Finance';
        const description = post?.metaDescription || post?.excerpt || '';
        const keywords = post?.keywords || '';

        return {
            title,
            description,
            keywords,
            alternates: {
                canonical: canonicalUrl,
            },
            openGraph: {
                title: post?.title || 'Treishvaam Finance',
                description,
                url: canonicalUrl,
                images: [coverImage],
                type: 'article'
            },
            twitter: {
                card: 'summary_large_image',
                title: post?.title || 'Treishvaam Finance',
                description,
                images: [coverImage],
            }
        };
    } catch (e) {
        console.error('[generateMetadata] Failed to fetch post metadata:', e);
        return { title: 'Article | Treishvaam Finance' };
    }
}

export default function Page() {
    return <SinglePostPage />;
}