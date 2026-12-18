import { describe, expect, it } from 'vitest';
import { HelperClient, cleanToken, looksLikeToken, offlineMessage, type FetchFn } from '../src/desktop/client';
import { LOG_MAX, backgroundReport, gestureLogEntry, pushLog, testLogEntry, type LogEntry } from '../src/desktop/event-log';
import { HELPER_URL } from '../src/desktop/protocol';

const TOKEN = 'c0ffee'.repeat(10) + 'abcd';

function fakeFetch(status: number, body: unknown, calls: { url: string; init: Parameters<FetchFn>[1] }[] = []): FetchFn {
  return async (url, init) => {
    calls.push({ url, init });
    return { status, json: async () => body };
  };
}

describe('HelperClient', () => {
  it('sends the token in a header for GET and in header + body for POST, never in the URL', async () => {
    const calls: { url: string; init: Parameters<FetchFn>[1] }[] = [];
    const c = new HelperClient(fakeFetch(200, { result: 'fired' }, calls), () => TOKEN);
    await c.status();
    await c.sendGesture('push');
    expect(calls[0].url).toBe(`${HELPER_URL}/status`);
    expect(calls[0].init.headers['x-bat-mode-token']).toBe(TOKEN);
    expect(calls[1].init.method).toBe('POST');
    expect(JSON.parse(calls[1].init.body!)).toEqual({ gesture: 'push', token: TOKEN });
    for (const call of calls) expect(call.url).not.toContain(TOKEN);
  });

  it('uses 127.0.0.1 (the helper is IPv4-loopback only)', () => {
    expect(HELPER_URL).toBe('http://127.0.0.1:47651');
  });

  it('marks dry runs and test actions', async () => {
    const calls: { url: string; init: Parameters<FetchFn>[1] }[] = [];
    const c = new HelperClient(fakeFetch(200, {}, calls), () => TOKEN);
    await c.sendGesture('pull', { dryRun: true });
    await c.testAction('mute_toggle');
    await c.updateConfig({ cooldownMs: 500 });
    expect(JSON.parse(calls[0].init.body!)).toMatchObject({ dryRun: true });
    expect(calls[1].url).toBe(`${HELPER_URL}/test-action`);
    expect(JSON.parse(calls[2].init.body!)).toMatchObject({ cooldownMs: 500 });
  });

  it('maps failures to readable kinds', async () => {
    expect(await new HelperClient(fakeFetch(200, {}), () => '').status()).toMatchObject({ ok: false, kind: 'no_token' });
    expect(await new HelperClient(fakeFetch(401, { error: 'x' }), () => TOKEN).status()).toMatchObject({ ok: false, kind: 'unauthorized' });
    expect(await new HelperClient(fakeFetch(400, { error: 'unknown action' }), () => TOKEN).status()).toMatchObject({ ok: false, kind: 'bad_request', message: 'unknown action' });
    const offline = new HelperClient(async () => { throw new TypeError('Failed to fetch'); }, () => TOKEN, undefined, 'http://127.0.0.1:5173');
    const r = await offline.status();
    expect(r).toMatchObject({ ok: false, kind: 'offline' });
    if (!r.ok) expect(r.message).toContain('http://localhost:5173');
  });

  it('cleans pasted tokens', () => {
    expect(cleanToken(`  "${TOKEN.toUpperCase()}"\n`)).toBe(TOKEN);
    expect(looksLikeToken(TOKEN)).toBe(true);
    expect(looksLikeToken('abc')).toBe(false);
  });

  it('offline hints depend on where the page is served from', () => {
    expect(offlineMessage('http://localhost:5173')).not.toContain('open this page');
    expect(offlineMessage('https://bat-mode.vercel.app')).toContain('allowedOrigins');
  });
});

describe('desktop event log', () => {
  it('keeps the newest 10', () => {
    let log: LogEntry[] = [];
    for (let i = 0; i < 15; i++) log = pushLog(log, { atMs: i, kind: 'info', text: String(i) });
    expect(log).toHaveLength(LOG_MAX);
    expect(log[0].text).toBe('14');
    expect(log[9].text).toBe('5');
  });

  it('labels each helper result as specified', () => {
    const ok = (result: string, extra: object = {}) => ({ ok: true as const, data: { result, gesture: 'push', action: 'volume_up' as const, idleMs: 300, ...extra } as never });
    expect(gestureLogEntry('push', ok('fired'), 0)).toMatchObject({ kind: 'fired', text: 'push → Volume up (10%)' });
    expect(gestureLogEntry('push', ok('suppressed_typing'), 0)).toMatchObject({ kind: 'suppressed: typing', text: expect.stringContaining('idle 300 ms') });
    expect(gestureLogEntry('push', ok('suppressed_cooldown'), 0).kind).toBe('suppressed: cooldown');
    expect(gestureLogEntry('push', ok('suppressed_idle_unknown'), 0).kind).toBe('suppressed: idle unknown');
    expect(gestureLogEntry('double_tap', ok('unmapped', { action: null }), 0)).toMatchObject({ kind: 'ignored', text: expect.stringContaining('double tap') });
    expect(gestureLogEntry('push', ok('failed', { detail: 'needs Accessibility' }), 0)).toMatchObject({ kind: 'failed', text: expect.stringContaining('Accessibility') });
    expect(gestureLogEntry('push', { ok: false, kind: 'unauthorized', message: 'Token rejected' }, 0).kind).toBe('rejected');
    expect(gestureLogEntry('push', { ok: false, kind: 'offline', message: 'not reachable' }, 0).kind).toBe('failed');
    expect(testLogEntry({ ok: true, data: { result: 'fired', action: 'mute_toggle', detail: 'mute_toggle' } }, 0, 'mute_toggle').kind).toBe('fired');
  });

  it('background report compares processed frames with elapsed audio time', () => {
    const hop = (1024 / 48000) * 1000; // 21.3 ms
    const good = backgroundReport(60000, 2800, hop);
    expect(good.ok).toBe(true);
    expect(good.text).toContain('kept running');
    const bad = backgroundReport(60000, 900, hop);
    expect(bad.ok).toBe(false);
    expect(bad.text).toContain('throttled');
  });
});
