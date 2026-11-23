/**
 * AI-CONTEXT:
 * Purpose: Central API base URL config for the Finance frontend (P2.8, VULN-27 — no more REACT_APP_ drift).
 * Scope: Exports `API_BASE_URL` used across legacy CRA-era config consumers (page-level imports).
 * Security Constraints:
 * - Environment-driven: reads `process.env.NEXT_PUBLIC_API_URL` (Next.js-compatible).
 * - Never read `REACT_APP_API_URL` (dead env var; only set in old CRA builds).
 * Non-Negotiables:
 * - Default local dev base: `http://localhost:8080` (backend dev server port).
 * - Never hardcode production URLs here (envs are set in Cloudflare Pages dashboard / .env files).
 * IMMUTABLE CHANGE HISTORY:
 * - ADDED (Batch 2C - P2.8, VULN-27): • Created config.js with env-driven `NEXT_PUBLIC_API_URL`
 *   (removed dead `REACT_APP_API_URL` fallback).
 * - DO-NOT-DELETE RULE: This IMMUTABLE CHANGE HISTORY section must never be deleted, truncated, rewritten,
 *   or regenerated. Future AI must append only.
 */
const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080';
export default API_BASE_URL;
