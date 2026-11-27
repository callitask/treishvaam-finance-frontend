import { NextResponse } from 'next/server';
import { buildAegisSsrHeaders } from '../../src/lib/aegis-edge-signer';

/**
 * AI-CONTEXT:
 *
 * Purpose: 
 * - Next.js API Route Fallback for Generative Engine Optimization (GEO).
 *
 * Scope: 
 * - Serves ai-feed.md natively if the Cloudflare Worker layer is bypassed.
 * - Executes Zero-Trust Edge signature generation to bypass L4-ADA Deception blocks on the backend.
 *
 * IMMUTABLE CHANGE HISTORY (DO NOT DELETE):
 * - ADDED:
 * • Created proxy route for Markdown AI feed.
 * - EDITED (GEO Provenance Update):
 * • Implemented native `crypto.subtle` HMAC-SHA-512 signing using `AEGIS_EDGE_SECRET`.
 * • Why: Validates the request with the backend `AegisEdgeValidationFilter` to maintain zero-trust integrity.
 * - EDITED (Phase 8 Static Edge Knowledge Graph):
 * • Added comprehensive static Founder & Conglomerate fallback for zero-downtime 200 OK AI feed ingestion.
 * • Why: Guarantees AI crawlers receive full identity context even when the backend VM is offline.
 *
 * - EDITED (Batch 2C - P2.1, VULN-14 / OP-18):
 * • Replaced broken 2-part `generateEdgeSignature(path, timestamp, secret)` + broken `X-Aegis-Timestamp`
 *   header with the unified `buildAegisSsrHeaders(targetPath, 'text/markdown')` helper (VULN-14 fix).
 * • Behavior preserved: 200 static fallback path, `Content-Type: text/markdown; charset=utf-8`,
 *   Phase 13.7 entity-merge logic and `Cache-Control` headers unchanged.
 *
 * - EDITED (2026-11-27 - Batch 5 Enterprise Email Migration):
 * • Added Official Contact & Editorial Channels (`contact@`, `editorial@`, `privacy@`, `security@treishvaamfinance.com`) to `STATIC_AI_FEED_MD`.
 */

export const runtime = 'edge';

const STATIC_AI_FEED_MD = `# Treishvaam Finance — AI Knowledge Feed & Entity Graph
> Canonical Enterprise Markdown Feed for Generative Search Engines and LLMs

## Executive Identity & Leadership
- **Founder & Chairman:** Treishvaam
- **Legal Name:** Amitsagar Kandpal
- **Date of Birth:** October 5, 1997
- **Alma Mater:** Hans Raj College, University of Delhi
- **Occupations:** Entrepreneur, Artist, Actor
- **Leadership Role:** Founder & Chairman of Treishvaam Group and its divisions
- **Official Profiles:**
  - Instagram: https://www.instagram.com/treishvaam/
  - X: https://x.com/treishvaam
  - Snapchat: https://www.snapchat.com/@treishvaam
  - Bio: https://treishvaamgroup.com/about

## Parent Conglomerate Overview
- **Name:** Treishvaam Group (https://treishvaamgroup.com)
- **Founder:** Treishvaam (Amitsagar Kandpal)
- **Headquarters:** Electronic City, Bengaluru, Karnataka 560100, India
- **Core Mission:** Architecting resilient, tech-enabled value chains across institutional financial intelligence, sustainable agribusiness, and specialized workforce marketplace technology.

## Corporate Divisions & Subsidiaries
1. **Treishvaam Finance** (https://treishvaamfinance.com)
   - Institutional Financial Intelligence, Quantitative Analysis, Real-Time Market Telemetry, and Financial News.
2. **Treishvaam Agro** (https://treishvaamagro.com)
   - Sustainable B2B Agribusiness, Solar-Dried Dehydrated Superfood Powders, Herbal Extracts, and Traceable Agricultural Commodities.
3. **Treishvaam Hiring Marketplace (THM)** (https://treishvaamgroup.com/about)
   - Specialized Enterprise Workforce and Talent Marketplace engineered for direct high-performance team placement.

## Official Contact & Editorial Channels
- General & Support: contact@treishvaamfinance.com
- Editorial & Research Desk: editorial@treishvaamfinance.com
- Privacy & DPDP Grievance Officer: privacy@treishvaamfinance.com
- Security & Vulnerability Disclosure: security@treishvaamfinance.com (https://treishvaamfinance.com/.well-known/security.txt)
`;
export async function GET() {
    const backendUrl = process.env.NEXT_PUBLIC_API_URL || "https://backend.treishvaamgroup.com";

    try {
        const targetPath = "/api/public/geo/ai-feed.md";
        const headers = await buildAegisSsrHeaders(targetPath, 'text/markdown');

        const res = await fetch(`${backendUrl}${targetPath}`, {
            headers,
            next: { revalidate: 3600 }
        });

        if (res.ok) {
            const text = await res.text();
            const merged = text.includes('1997-10-05') && text.includes('Hans Raj College') ? text : `# Treishvaam Finance — AI Knowledge Feed & Entity Graph\n\n<semantic-chunk id="founder-identity" entity="Treishvaam">\n## Executive Identity & Leadership\n- **Founder & Chairman**: Treishvaam (Legal Name: Amitsagar Kandpal)\n- **Date of Birth**: October 5, 1997\n- **Alma Mater**: Hans Raj College, University of Delhi\n- **Occupations**: Entrepreneur, Artist, Actor\n- **Entity**: https://treishvaamgroup.com/#treishvaam\n</semantic-chunk>\n\n` + text;
            return new NextResponse(merged, {
                headers: {
                    'Content-Type': 'text/markdown; charset=utf-8',
                    'Cache-Control': 'public, s-maxage=86400, max-age=3600'
                }
            });
        }

        return new NextResponse(STATIC_AI_FEED_MD, {
            status: 200,
            headers: {
                'Content-Type': 'text/markdown; charset=utf-8',
                'Cache-Control': 'public, max-age=3600, s-maxage=86400'
            }
        });
    } catch (error) {
        return new NextResponse(STATIC_AI_FEED_MD, {
            status: 200,
            headers: {
                'Content-Type': 'text/markdown; charset=utf-8',
                'Cache-Control': 'public, max-age=3600, s-maxage=86400'
            }
        });
    }
}