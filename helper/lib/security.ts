/**
 * Request checks for the helper. Pure (no Node APIs), so they are unit tested directly.
 *
 * Layers, in the order the handler applies them:
 *  1. Host header must be 127.0.0.1:<port> or localhost:<port> (blocks DNS-rebinding pages).
 *  2. Origin must be on the allowlist, compared exactly (no wildcards, no prefix matching).
 *  3. The per-run token must match (constant-time comparison).
 */

import { TOKEN_HEADER } from '../../src/desktop/protocol.ts';

export type Headers = Record<string, string | string[] | undefined>;

export function header(headers: Headers, name: string): string | undefined {
  const v = headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

/** Compare two strings without returning early on the first difference. */
export function constantTimeEqual(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/** A valid token is 64 lowercase hex characters (32 random bytes). */
export function isWellFormedToken(t: unknown): t is string {
  return typeof t === 'string' && /^[0-9a-f]{64}$/.test(t);
}

/** Token from the X-Bat-Mode-Token header, or from a JSON body's "token" field. */
export function extractToken(headers: Headers, body: unknown): string | null {
  const h = header(headers, TOKEN_HEADER);
  if (h) return h.trim();
  if (body && typeof body === 'object' && typeof (body as { token?: unknown }).token === 'string') {
    return ((body as { token: string }).token).trim();
  }
  return null;
}

export function checkToken(expected: string, provided: string | null): boolean {
  if (!isWellFormedToken(expected) || provided === null) return false;
  return constantTimeEqual(expected, provided);
}

/** "https://Example.com/" -> "https://example.com". Returns null for anything that isn't an http(s) origin. */
export function normalizeOrigin(origin: string): string | null {
  const m = /^(https?):\/\/([a-z0-9.-]+|\[[0-9a-f:]+\])(:\d{1,5})?\/?$/i.exec(origin.trim());
  if (!m) return null;
  return `${m[1].toLowerCase()}://${m[2].toLowerCase()}${m[3] ?? ''}`;
}

export function isOriginAllowed(origin: string | undefined, allowlist: readonly string[]): boolean {
  if (!origin) return false; // no Origin = not a browser page we know; reject
  const o = normalizeOrigin(origin);
  if (!o) return false;
  return allowlist.some((a) => normalizeOrigin(a) === o);
}

export function isHostAllowed(host: string | undefined, port: number): boolean {
  if (!host) return false;
  const h = host.trim().toLowerCase();
  return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
}

/** CORS response headers for an allowed origin. */
export function corsHeaders(origin: string, privateNetworkRequested: boolean): Record<string, string> {
  const h: Record<string, string> = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': `Content-Type, ${TOKEN_HEADER}`,
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
  // Chrome's Private/Local Network Access: a public https page (the Vercel site) asking a
  // loopback server must get explicit consent from the server in the preflight.
  if (privateNetworkRequested) h['Access-Control-Allow-Private-Network'] = 'true';
  return h;
}
