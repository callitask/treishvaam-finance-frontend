/**
 * AI-CONTEXT:
 * Purpose: Next.js SSR Component wrapper for Market Detail page.
 * IMMUTABLE CHANGE HISTORY:
 * - EDITED: Removed generateStaticParams. Upgraded to Cloudflare Edge SSR.
 * - EDITED: Added `export const runtime = 'edge';` to explicitly opt-in to Cloudflare Edge SSR routing.
 * - EDITED: Implemented native generateMetadata for SEO rendering at the Edge.
 * - EDITED (Batch 2C - P2.1, VULN-14 / OP-18): • Replaced inline unsigned SSR fetch with
 *   `buildAegisSsrHeaders(apiPath, 'application/json')` (3-part Edge HMAC contract, VULN-14 fix).
 *   • Safely resolved `params` via `await Promise.resolve(params)` + `decodeURIComponent` wrapped in
 *   `try/catch` (graceful fallback on malformed URIs without crashing SSR).
 *   • Passed `cache: 'no-store'` to the metadata fetch.
 *   • Behavior preserved: null-safety guards, optional chaining, `export const runtime = 'edge'`,
 *   all OpenGraph/Twitter metadata fields, and the "Article Not Found"-free flow.
 */
import MarketDetailPage from '../../../src/pages/MarketDetailPage';
import { buildAegisSsrHeaders } from '../../../src/lib/aegis-edge-signer';

export const runtime = 'edge';

export async function generateMetadata({ params }: { params: { ticker: string } }) {
    const API_URL = process.env.NEXT_PUBLIC_API_URL || 'https://backend.treishvaamgroup.com';
    try {
        // Next.js 15 compat: params are promises — resolve safely.
        const resolvedParams = await Promise.resolve(params);
        let ticker = '';
        try {
            ticker = decodeURIComponent(resolvedParams.ticker);
        } catch (e) {
            // Malformed URI — fall back gracefully without crashing SSR.
            ticker = '';
        }

        const apiPath = `/api/v1/market/quote/${encodeURIComponent(ticker)}`;
        const res = await fetch(`${API_URL}${apiPath}`, {
            cache: 'no-store',
            headers: await buildAegisSsrHeaders(apiPath, 'application/json'),
        });

        let titleName = ticker;
        if (res.ok) {
            const quote = await res.json();
            if (quote && quote.name) titleName = quote.name;
        }

        return {
            title: `${titleName} (${ticker}) | Treishvaam Finance`,
            description: `Live quote, historical chart, and data for ${titleName} (${ticker}).`,
            openGraph: {
                title: `${titleName} (${ticker}) | Treishvaam Finance`,
                description: `Live quote, historical chart, and data for ${titleName} (${ticker}).`,
                type: 'website'
            },
            twitter: {
                card: 'summary',
                title: `${titleName} (${ticker}) | Treishvaam Finance`,
                description: `Live quote, historical chart, and data for ${titleName} (${ticker}).`,
            }
        };
    } catch (e) {
        return { title: `${decodeURIComponent(params.ticker)} | Treishvaam Finance` };
    }
}

export default function Page() {
    return <MarketDetailPage />;
}