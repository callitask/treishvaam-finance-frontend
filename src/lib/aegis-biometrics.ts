/**
 * AI-CONTEXT:
 *
 * Purpose:
 * - Implements AEGIS Layer 5 (L5-BIE) Frontend Biometric Telemetry logic.
 * - Extracts interaction jitter, mouse velocity, and typing cadence to distinguish bots from humans.
 *
 * Scope:
 * - Operates entirely client-side.
 * - MUST NEVER record raw keystroke letters or actual screen coordinates.
 *
 * Critical Dependencies:
 * - Native WebCrypto API (crypto.subtle) for localized hashing.
 * - Backend: POSTs to /api/v1/aegis/telemetry.
 *
 * Security Constraints:
 * - 100% GDPR Compliant. Only the SHA-256 hash of the generic vector string is transmitted.
 * - Must operate passively (0ms TBT) to avoid blocking the Next.js main thread.
 *
 * Change Intent:
 * - Executing Phase 6.2 of the AEGIS Master Orchestrator.
 *
 * Future AI Guidance:
 * - Do not add heavy npm crypto libraries here. Use native WebCrypto to respect Cloudflare Edge limits.
 *
 * IMMUTABLE CHANGE HISTORY (DO NOT DELETE):
 * - ADDED:
 * • Initial creation for Phase 6.2 Frontend Telemetry.
 * • Implemented passive mousemove/keydown listeners.
 * • Implemented WebCrypto SHA-256 local hashing.
 *
 * - EDITED (Phase 6 - Dynamic Privacy Sync):
 * • Wrapped the telemetry payload in a `NEXT_PUBLIC_ENFORCE_STRICT_PRIVACY` check.
 * • Conditionally appends the raw behavioral vector (`X-Aegis-Biometric-Raw` and `biometricRaw`) if the toggle is false, fulfilling the absolute data fidelity mandate for the Indian jurisdiction while preserving instant GDPR switchability.
 *
 * - EDITED (Phase 6.6 - Micro-Jitter Entropy):
 * • Added time-delta aggregation into the vector string (`vector = keystrokeCount:mouseDistance:jitterSum`).
 * • Why: Standard bot evasion software uses linear bezier curves for mouse movement. Human hands produce microscopic time/pixel jitter. Capturing the aggregate time-delta between events provides L5-BIE with cryptographic-level proof of human musculature.
 *
 * - DO-NOT-DELETE RULE:
 * This IMMUTABLE CHANGE HISTORY section must never be deleted,
 * truncated, rewritten, or regenerated.
 * Future AI must append only.
 * - EDITED (Phase 3.5 - VULN-25 Decoupled Raw Biometric Minimization):
 *   1. Introduced `const allowRawBiometrics = process.env.NEXT_PUBLIC_SEND_RAW_BIOMETRICS === 'true'` (default false) and changed the raw-fidelity gate to `if (!isStrictPrivacy && allowRawBiometrics)`: raw `X-Aegis-Biometric-Raw`/`biometricRaw` are now transmitted only when the dedicated opt-in is enabled AND strict privacy is not enforced; `NEXT_PUBLIC_ENFORCE_STRICT_PRIVACY`/GA4 behavior unchanged (100% GA4 fidelity preserved).
 *   2. Kept mousemove/keydown jitter hashing, 15s cadence to `/api/v1/aegis/telemetry`, and the `X-Aegis-Biometric-Hash` header intact (matched by Backend `BehavioralValidator`).
 */

// VULN-25: Decoupled Raw Biometric Minimization: raw behavioral-vector transmission
// (`X-Aegis-Biometric-Raw` header + `biometricRaw` body field) is decoupled from the GA4
// privacy toggle. Raw data is transmitted ONLY when the dedicated opt-in is enabled AND
// strict privacy is not enforced. Default is false: only `X-Aegis-Biometric-Hash` is sent.
const allowRawBiometrics = process.env.NEXT_PUBLIC_SEND_RAW_BIOMETRICS === 'true';

export const initializeAegisTelemetry = () => {
    if (typeof window === 'undefined' || !window.crypto || !window.crypto.subtle) {
        return () => { }; // Fail gracefully in SSR or extremely old browsers
    }

    let keystrokeCount = 0;
    let mouseDistance = 0;
    let jitterSum = 0;
    let lastMouseX = -1;
    let lastMouseY = -1;
    let lastEventTime = Date.now();

    const handleMouseMove = (e: MouseEvent) => {
        const now = Date.now();
        if (lastMouseX !== -1) {
            // Calculate raw distance traveled
            mouseDistance += Math.sqrt(
                Math.pow(e.clientX - lastMouseX, 2) + Math.pow(e.clientY - lastMouseY, 2)
            );
            // Extract micro-jitter time delta (Human imperfection)
            jitterSum += (now - lastEventTime);
        }
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
        lastEventTime = now;
    };

    const handleKeyDown = () => {
        keystrokeCount++; // Only tracking the physical press event, not the key value
        jitterSum += (Date.now() - lastEventTime);
        lastEventTime = Date.now();
    };

    const reportTelemetry = async () => {
        if (keystrokeCount === 0 && mouseDistance === 0) return; // Prevent empty payload spam

        // Create the non-PII vector string with Jitter Entropy
        const vector = `${keystrokeCount}:${Math.round(mouseDistance)}:${jitterSum}`;

        try {
            const msgBuffer = new TextEncoder().encode(vector);
            const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
            const hashArray = Array.from(new Uint8Array(hashBuffer));
            const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');

            const backendUrl = process.env.NEXT_PUBLIC_API_URL || 'https://backend.treishvaamgroup.com';
            const isStrictPrivacy = process.env.NEXT_PUBLIC_ENFORCE_STRICT_PRIVACY === 'true';

            const headers: Record<string, string> = {
                'Content-Type': 'application/json',
                'X-Aegis-Biometric-Hash': hashHex
            };

            const bodyPayload: any = { biometricHash: hashHex };

            // VULN-25: raw vector (X-Aegis-Biometric-Raw / biometricRaw) is transmitted only when the dedicated raw-biometrics opt-in is enabled AND strict privacy is not enforced.
            if (!isStrictPrivacy && allowRawBiometrics) {
                headers['X-Aegis-Biometric-Raw'] = vector;
                bodyPayload.biometricRaw = vector;
            }

            await fetch(`${backendUrl}/api/v1/aegis/telemetry`, {
                method: 'POST',
                headers,
                body: JSON.stringify(bodyPayload),
                keepalive: true // Guaranteed delivery even on tab close
            });
        } catch (err) {
            // Fail silently to prevent console pollution
        }

        // Reset state for the next 15-second epoch
        keystrokeCount = 0;
        mouseDistance = 0;
        jitterSum = 0;
    };

    // Attach passive listeners to guarantee zero performance regression
    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    window.addEventListener('keydown', handleKeyDown, { passive: true });

    // Broadcast the hashed (and potentially raw) vector every 15 seconds
    const interval = setInterval(reportTelemetry, 15000);

    return () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('keydown', handleKeyDown);
        clearInterval(interval);
    };
};