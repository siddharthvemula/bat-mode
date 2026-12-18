import { describe, expect, it } from 'vitest';
import type { GestureResponse, HelperStatus } from '../src/desktop/protocol';
import { defaultConfig, type HelperConfig } from '../helper/lib/config';
import { createHandler, type HandlerRequest } from '../helper/lib/handler';
import type { SystemCalls } from '../helper/lib/run-action';

const TOKEN = '0123456789abcdef'.repeat(4);

function setup(opts: { idle?: number | null; running?: Record<string, boolean>; failScripts?: boolean; config?: Partial<HelperConfig> } = {}) {
  let t = 1_000_000;
  let config: HelperConfig = { ...defaultConfig(), ...opts.config };
  const scripts: string[] = [];
  const saved: HelperConfig[] = [];
  const logs: string[] = [];
  const sys: SystemCalls & { idle: number | null } = {
    idle: opts.idle === undefined ? 5000 : opts.idle,
    async osascript(s) { scripts.push(s); if (opts.failScripts && !s.startsWith('display')) throw new Error('boom (-1743)'); },
    async isRunning(name) { return !!opts.running?.[name]; },
    async readIdleMs() { return sys.idle; },
  };
  const h = createHandler({
    token: TOKEN,
    getConfig: () => config,
    setConfig: (c) => { config = c; },
    saveConfig: (c) => { saved.push(c); },
    allowedOrigins: () => config.allowedOrigins,
    sys,
    now: () => t,
    log: (l) => logs.push(l),
    platform: 'darwin',
  });
  const req = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): HandlerRequest => ({
    method, path, body,
    headers: { host: '127.0.0.1:47651', origin: 'http://localhost:5173', 'x-bat-mode-token': TOKEN, ...headers },
  });
  return {
    h, sys, scripts, saved, logs, req,
    advance: (ms: number) => { t += ms; },
    get config() { return config; },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('helper request handling: security', () => {
  it('rejects a foreign Host header (DNS rebinding) before anything else', async () => {
    const s = setup();
    const r = await s.h.handle(s.req('GET', '/status', undefined, { host: 'attacker.example:47651' }));
    expect(r.status).toBe(403);
    expect(r.headers).toEqual({});
  });

  it('rejects origins not on the allowlist, without CORS headers', async () => {
    const s = setup();
    for (const origin of ['https://evil.example', 'http://localhost:5174', 'null']) {
      const r = await s.h.handle(s.req('POST', '/gesture', { gesture: 'push', token: TOKEN }, { origin }));
      expect(r.status).toBe(403);
      expect(r.headers['Access-Control-Allow-Origin']).toBeUndefined();
    }
    const noOrigin = s.req('GET', '/status');
    delete noOrigin.headers.origin;
    expect((await s.h.handle(noOrigin)).status).toBe(403);
    expect(s.scripts).toEqual([]);
    expect(s.logs.some((l) => l.startsWith('rejected: origin not allowed'))).toBe(true);
  });

  it('answers CORS preflight for allowed origins (no token needed for the preflight itself)', async () => {
    const s = setup();
    const r = await s.h.handle(s.req('OPTIONS', '/gesture', undefined, { 'x-bat-mode-token': '', 'access-control-request-private-network': 'true' }));
    expect(r.status).toBe(204);
    expect(r.headers['Access-Control-Allow-Origin']).toBe('http://localhost:5173');
    expect(r.headers['Access-Control-Allow-Private-Network']).toBe('true');
  });

  it('rejects a wrong or missing token with 401 (readable by the page)', async () => {
    const s = setup();
    const bad = await s.h.handle(s.req('GET', '/status', undefined, { 'x-bat-mode-token': 'f'.repeat(64) }));
    expect(bad.status).toBe(401);
    expect(bad.headers['Access-Control-Allow-Origin']).toBe('http://localhost:5173');
    const missing = await s.h.handle(s.req('POST', '/gesture', { gesture: 'push' }, { 'x-bat-mode-token': '' }));
    expect(missing.status).toBe(401);
    expect(s.scripts).toEqual([]);
  });

  it('accepts the token in the JSON body', async () => {
    const s = setup();
    const r = await s.h.handle(s.req('POST', '/gesture', { gesture: 'push', token: TOKEN }, { 'x-bat-mode-token': '' }));
    expect(r.status).toBe(200);
  });

  it('reports bad JSON and unknown routes', async () => {
    const s = setup();
    expect((await s.h.handle({ ...s.req('POST', '/gesture'), bodyError: 'invalid JSON' })).status).toBe(400);
    expect((await s.h.handle(s.req('GET', '/nope'))).status).toBe(404);
    expect((await s.h.handle(s.req('POST', '/gesture', { gesture: 3 }))).status).toBe(400);
  });
});

describe('helper request handling: gestures', () => {
  it('fires the mapped action and shows a notification', async () => {
    const s = setup();
    const r = await s.h.handle(s.req('POST', '/gesture', { gesture: 'push' }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ result: 'fired', gesture: 'push', action: 'volume_up', idleMs: 5000 });
    await flush();
    expect(s.scripts[0]).toContain('output volume');
    expect(s.scripts[1]).toMatch(/^display notification "Volume up/);
  });

  it('respects notifications: false', async () => {
    const s = setup({ config: { notifications: false } });
    await s.h.handle(s.req('POST', '/gesture', { gesture: 'pull' }));
    await flush();
    expect(s.scripts).toHaveLength(1);
  });

  it('suppresses while typing and logs "suppressed: typing"', async () => {
    const s = setup({ idle: 300 });
    const r = await s.h.handle(s.req('POST', '/gesture', { gesture: 'push' }));
    expect((r.body as GestureResponse).result).toBe('suppressed_typing');
    expect(s.scripts).toEqual([]);
    expect(s.logs.some((l) => l.startsWith('suppressed: typing'))).toBe(true);
  });

  it('fails closed when the idle time cannot be read', async () => {
    const s = setup({ idle: null });
    const r = await s.h.handle(s.req('POST', '/gesture', { gesture: 'push' }));
    expect((r.body as GestureResponse).result).toBe('suppressed_idle_unknown');
    expect(s.scripts).toEqual([]);
  });

  it('applies the 800 ms cooldown between fired actions', async () => {
    const s = setup({ config: { notifications: false } });
    await s.h.handle(s.req('POST', '/gesture', { gesture: 'push' }));
    s.advance(500);
    const second = await s.h.handle(s.req('POST', '/gesture', { gesture: 'pull' }));
    expect((second.body as GestureResponse).result).toBe('suppressed_cooldown');
    s.advance(300);
    const third = await s.h.handle(s.req('POST', '/gesture', { gesture: 'pull' }));
    expect((third.body as GestureResponse).result).toBe('fired');
    expect(s.scripts).toHaveLength(2);
  });

  it('two simultaneous gestures cannot both pass the cooldown', async () => {
    const s = setup({ config: { notifications: false } });
    const [a, b] = await Promise.all([
      s.h.handle(s.req('POST', '/gesture', { gesture: 'push' })),
      s.h.handle(s.req('POST', '/gesture', { gesture: 'pull' })),
    ]);
    const results = [a, b].map((r) => (r.body as GestureResponse).result).sort();
    expect(results).toEqual(['fired', 'suppressed_cooldown']);
  });

  it('does not treat its own Page Down as typing', async () => {
    const s = setup({ config: { mapping: { ...defaultConfig().mapping, push: 'scroll_down' }, notifications: false } });
    await s.h.handle(s.req('POST', '/gesture', { gesture: 'push' }));
    s.advance(900);
    s.sys.idle = 900; // macOS saw "input" 900 ms ago: our own key press
    const r = await s.h.handle(s.req('POST', '/gesture', { gesture: 'push' }));
    expect((r.body as GestureResponse).result).toBe('fired');
  });

  it('ignores unmapped gestures and "nothing"', async () => {
    const s = setup({ config: { mapping: { ...defaultConfig().mapping, swipe_left: 'none' } } });
    expect(((await s.h.handle(s.req('POST', '/gesture', { gesture: 'swipe_left' }))).body as GestureResponse).result).toBe('unmapped');
    expect(((await s.h.handle(s.req('POST', '/gesture', { gesture: 'nothing' }))).body as GestureResponse).result).toBe('unmapped');
    expect(s.scripts).toEqual([]);
  });

  it('dry runs report the idle time without firing or starting a cooldown', async () => {
    const s = setup({ idle: 250 });
    const r = await s.h.handle(s.req('POST', '/gesture', { gesture: 'push', dryRun: true }));
    expect(r.body).toMatchObject({ result: 'dry_run', idleMs: 250, action: 'volume_up' });
    expect(s.scripts).toEqual([]);
    expect(s.h.state.lastFiredAtMs).toBeNull();
    const unmapped = setup({ idle: 40, config: { mapping: { ...defaultConfig().mapping, pull: 'none' } } });
    const r2 = await unmapped.h.handle(unmapped.req('POST', '/gesture', { gesture: 'pull', dryRun: true }));
    expect(r2.body).toMatchObject({ result: 'dry_run', idleMs: 40, action: 'none' });
  });

  it('reports failures with the permission hint', async () => {
    const s = setup({ failScripts: true, running: { Spotify: true } });
    const r = await s.h.handle(s.req('POST', '/gesture', { gesture: 'double_tap' }));
    expect(r.body).toMatchObject({ result: 'failed', detail: expect.stringMatching(/Automation/) });
  });
});

describe('helper request handling: test actions, status, config', () => {
  it('test actions bypass the typing guard (they are clicked with the mouse) but validate the name', async () => {
    const s = setup({ idle: 10 });
    const r = await s.h.handle(s.req('POST', '/test-action', { action: 'mute_toggle' }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ result: 'fired', action: 'mute_toggle' });
    const bad = await s.h.handle(s.req('POST', '/test-action', { action: 'do shell script "rm -rf ~"' }));
    expect(bad.status).toBe(400);
    expect(s.scripts.filter((x) => !x.startsWith('display'))).toEqual(['set volume output muted (not (output muted of (get volume settings)))']);
  });

  it('status reports mapping and guard state', async () => {
    const s = setup();
    await s.h.handle(s.req('POST', '/gesture', { gesture: 'push' }));
    s.advance(200);
    const st = (await s.h.handle(s.req('GET', '/status'))).body as HelperStatus;
    expect(st.connected).toBe(true);
    expect(st.mapping.push).toBe('volume_up');
    expect(st.guard).toMatchObject({ typingGuardMs: 1200, cooldownMs: 800, lastIdleMs: 5000, msSinceLastFired: 200, cooldownActive: true });
    expect(st.recentEvents[0].kind).toBe('fired');
  });

  it('config updates apply, persist, and cannot change origins', async () => {
    const s = setup();
    const r = await s.h.handle(s.req('POST', '/config', { mapping: { push: 'next_slide' }, typingGuardMs: 2000, token: TOKEN }));
    expect(r.status).toBe(200);
    expect(s.config.mapping.push).toBe('next_slide');
    expect(s.config.typingGuardMs).toBe(2000);
    expect(s.saved).toHaveLength(1);
    const evil = await s.h.handle(s.req('POST', '/config', { allowedOrigins: ['https://evil.example'] }));
    expect(evil.status).toBe(400);
    expect(s.config.allowedOrigins).toEqual(['http://localhost:5173']);
  });
});
