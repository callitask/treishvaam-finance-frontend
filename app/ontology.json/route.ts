import { NextResponse } from 'next/server';
import { getStaticFounderAndConglomerateGraph } from '../../src/utils/schemaGenerator';
import { buildAegisSsrHeaders } from '../../src/lib/aegis-edge-signer';

/**
 * AI-CONTEXT:
 *
 * Purpose: 
 * - Next.js API Route Fallback for Generative Engine Optimization (GEO).
 *
 * Scope: 
 * - Serves ontology.json natively if the Cloudflare Worker layer is bypassed.
 * - Executes Zero-Trust Edge signature generation to bypass L4-ADA Deception blocks on the backend.
 *
 * IMMUTABLE CHANGE HISTORY (DO NOT DELETE):
 * - ADDED:
 * • Created proxy route for absolute JSON-LD data footprint.
 * - EDITED (GEO Provenance Update):
 * • Implemented native `crypto.subtle` HMAC-SHA-512 signing using `AEGIS_EDGE_SECRET`.
 * • Why: Validates the request with the backend `AegisEdgeValidationFilter` to maintain zero-trust integrity.
 * - EDITED (Phase 8 Static Edge Knowledge Graph):
 * • Added static Founder & Conglomerate fallback via `getStaticFounderAndConglomerateGraph()` when backend origin is offline/unreachable.
 * • Why: Guarantees zero-downtime 200 OK JSON-LD for Google Knowledge Graph and AI crawlers.
 *
 * - EDITED (Batch 2C - P2.1, VULN-14 / OP-18):
 * • Replaced broken 2-part `generateEdgeSignature(path, timestamp, secret)` + broken `X-Aegis-Timestamp`
 *   header with the unified `buildAegisSsrHeaders(targetPath, 'application/json')` helper (VULN-14 fix).
 * • Behavior preserved: Phase 13.7 entity-merge logic (non-destructive fill + push), static graph fallback
 *   and `Cache-Control` headers unchanged.
 */

export const runtime = 'edge';

export async function GET() {
    const backendUrl = process.env.NEXT_PUBLIC_API_URL || "https://backend.treishvaamgroup.com";

    try {
        const targetPath = "/api/public/geo/ontology.json";
        const headers = await buildAegisSsrHeaders(targetPath, 'application/json');

        const res = await fetch(`${backendUrl}${targetPath}`, {
            headers,
            next: { revalidate: 3600 }
        });

        if (res.ok) {
            const data = await res.json();
            const staticGraph = getStaticFounderAndConglomerateGraph();
            let merged = data;
            if (data && Array.isArray(data['@graph'])) {
                const existingIds = new Set(data['@graph'].map((n: any) => n['@id']));
                const staticNodes = getStaticFounderAndConglomerateGraph()['@graph'];
                for (const node of staticNodes) {
                    const existing = data['@graph'].find((n: any) => n && n['@id'] === node['@id']);
                    if (existing) {
                        // Non-destructive merge: fill missing keys from canonical
                        for (const k of Object.keys(node)) {
                            if (existing[k] === undefined || existing[k] === null) existing[k] = (node as any)[k];
                        }
                    } else {
                        data['@graph'].push(node);
                    }
                }
                merged = data;
            } else {
                merged = staticGraph;
            }

            return NextResponse.json(merged, {
                status: 200,
                headers: {
                    'Content-Type': 'application/ld+json; charset=utf-8',
                    'Cache-Control': 'public, max-age=3600, s-maxage=86400'
                }
            });
        }

        return NextResponse.json(getStaticFounderAndConglomerateGraph(), {
            status: 200,
            headers: {
                'Content-Type': 'application/ld+json; charset=utf-8',
                'Cache-Control': 'public, max-age=3600, s-maxage=86400'
            }
        });
    } catch (error) {
        return NextResponse.json(getStaticFounderAndConglomerateGraph(), {
            status: 200,
            headers: {
                'Content-Type': 'application/ld+json; charset=utf-8',
                'Cache-Control': 'public, max-age=3600, s-maxage=86400'
            }
        });
    }
}