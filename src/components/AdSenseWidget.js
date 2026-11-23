/**
 * AI-CONTEXT:
 * Purpose: Enterprise AdSense banner slot component (P2.8, VULN-27).
 * Scope: Renders the `<ins class="adsbygoogle">` slot + triggers `adsbygoogle.push({})` load once.
 * Security Constraints:
 * - Never hardcodes the AdSense publisher/client ID (P2.8, VULN-27). Reads `process.env.NEXT_PUBLIC_ADSENSE_CLIENT_ID`.
 * - Renders `null` when `NEXT_PUBLIC_ADSENSE_CLIENT_ID` is unset (strict env-driven config per RULES_1 §7.4).
 * Non-Negotiables:
 * - React hooks rules: `useRef` + `useEffect` must run before any early return (eslint rules-of-hooks).
 * IMMUTABLE CHANGE HISTORY:
 * - ADDED (Batch 2C - P2.8, VULN-27): • Created AdSenseWidget with env-driven `NEXT_PUBLIC_ADSENSE_CLIENT_ID`
 *   (removed hardcoded `ca-pub-6767594004709750`); early-return-null when the client ID is not configured.
 *   • Behavior preserved: same slot markup, `data-ad-slot`/`data-ad-format`/`data-full-width-responsive`, script push
 *   dedupe in Strict Mode, console.warn suppression on errors.
 */
import React, { useEffect, useRef } from 'react';

const AdSenseWidget = ({ slotId, style = {}, format = "auto", responsive = "true" }) => {
    const adRef = useRef(null);
    const adClient = process.env.NEXT_PUBLIC_ADSENSE_CLIENT_ID;

    useEffect(() => {
        if (!adClient) return;
        let isMounted = true;

        try {
            // Check if the ad has already been loaded in this container to prevent duplicates in Strict Mode
            if (adRef.current && adRef.current.innerHTML === "") {
                (window.adsbygoogle = window.adsbygoogle || []).push({});
            }
        } catch (e) {
            // AdSense throws errors if push() is called on a populated slot.
            // We log this for debugging but suppress it from breaking the UI.
            console.warn("AdSense Warning:", e);
        }

        return () => {
            isMounted = false;
        };
    }, [slotId]);

    // Env-driven publisher ID: render nothing unless configured (P2.8, VULN-27)
    if (!adClient) return null;

    return (
        <div className="adsense-container my-8 text-center bg-gray-50 border border-gray-100 p-2 overflow-hidden min-h-[100px] flex flex-col justify-center items-center">
            <span className="text-[10px] text-gray-400 uppercase tracking-widest block mb-1 self-start w-full text-left ml-2">Advertisement</span>
            <ins className="adsbygoogle"
                ref={adRef}
                style={{ display: 'block', minWidth: '250px', ...style }}
                data-ad-client={adClient}
                data-ad-slot={slotId}
                data-ad-format={format}
                data-full-width-responsive={responsive}>
            </ins>
        </div>
    );
};

export default AdSenseWidget;
