/**
 * Talks to the local helper. `fetch` is injected (tests pass a fake), so this
 * module has no direct browser dependencies.
 *
 * Note: a request from an origin the helper doesn't allow gets a 403 *without*
 * CORS headers, which the browser reports as a network error. So "offline" here
 * means "helper not running, or this page's address isn't on its allowlist".
 */

import {
  HELPER_URL, TOKEN_HEADER,
  type GestureResponse, type HelperStatus, type RealMacAction, type SettingsPatch, type TestActionResponse,
} from './protocol';

export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number;
  json(): Promise<unknown>;
}>;

export type HelperErrorKind = 'no_token' | 'offline' | 'unauthorized' | 'bad_request' | 'error';
export type HelperResult<T> = { ok: true; data: T } | { ok: false; kind: HelperErrorKind; message: string };

export const ALLOWED_PAGE_ORIGIN_DEFAULT = 'http://localhost:5173';

export function offlineMessage(pageOrigin: string | null): string {
  const base = 'Helper not reachable. Is it running? Start it with `npm run start` (or `npm run helper`).';
  if (pageOrigin && pageOrigin !== ALLOWED_PAGE_ORIGIN_DEFAULT && !pageOrigin.startsWith('https://')) {
    return `${base} Also, open this page at ${ALLOWED_PAGE_ORIGIN_DEFAULT} (the helper only accepts that address by default, not ${pageOrigin}).`;
  }
  if (pageOrigin?.startsWith('https://')) {
    return `${base} If it is running, add ${pageOrigin} to "allowedOrigins" in helper/config.json and restart it.`;
  }
  return base;
}

/** Tokens are 64 hex characters; tolerate pasted whitespace or quotes. */
export function cleanToken(raw: string): string {
  return raw.trim().replace(/^["']|["']$/g, '').trim().toLowerCase();
}

export function looksLikeToken(t: string): boolean {
  return /^[0-9a-f]{64}$/.test(t);
}

export class HelperClient {
  constructor(
    private fetchFn: FetchFn,
    public getToken: () => string,
    private baseUrl = HELPER_URL,
    private pageOrigin: string | null = null,
    private timeoutMs = 3000,
  ) {}

  private async call<T>(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>): Promise<HelperResult<T>> {
    const token = this.getToken();
    if (!token) return { ok: false, kind: 'no_token', message: 'Paste the token the helper printed in its terminal.' };
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), this.timeoutMs) : null;
    try {
      const headers: Record<string, string> = { [TOKEN_HEADER]: token };
      if (body) headers['Content-Type'] = 'application/json';
      const res = await this.fetchFn(`${this.baseUrl}${path}`, {
        method, headers, body: body ? JSON.stringify({ ...body, token }) : undefined, signal: ctrl?.signal,
      });
      const data = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (res.status === 200) return { ok: true, data };
      if (res.status === 401) return { ok: false, kind: 'unauthorized', message: 'Token rejected. The helper makes a new token every time it starts: copy the latest one from its terminal.' };
      if (res.status === 400) return { ok: false, kind: 'bad_request', message: data.error ?? 'bad request' };
      return { ok: false, kind: 'error', message: data.error ?? `helper answered ${res.status}` };
    } catch {
      return { ok: false, kind: 'offline', message: offlineMessage(this.pageOrigin) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  status(): Promise<HelperResult<HelperStatus>> {
    return this.call('GET', '/status');
  }

  sendGesture(gesture: string, opts: { dryRun?: boolean } = {}): Promise<HelperResult<GestureResponse>> {
    return this.call('POST', '/gesture', { gesture, ...(opts.dryRun ? { dryRun: true } : {}) });
  }

  testAction(action: RealMacAction): Promise<HelperResult<TestActionResponse>> {
    return this.call('POST', '/test-action', { action });
  }

  updateConfig(patch: SettingsPatch): Promise<HelperResult<HelperStatus>> {
    return this.call('POST', '/config', { ...patch });
  }
}
