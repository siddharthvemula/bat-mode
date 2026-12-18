import { execFile } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultConfig } from '../helper/lib/config';
import type { SystemCalls } from '../helper/lib/run-action';
import { BIND_HOST, MAX_BODY_BYTES, newToken, startHelperServer, type RunningHelper } from '../helper/server';
import { isViteReadyLine } from '../scripts/start';

const ORIGIN = 'http://localhost:5173';
let running: RunningHelper | null = null;

afterEach(async () => {
  await running?.close();
  running = null;
});

async function start(sysOverrides: Partial<SystemCalls> = {}) {
  const token = newToken();
  const scripts: string[] = [];
  const sys: SystemCalls = {
    async osascript(s) { scripts.push(s); },
    async isRunning() { return false; },
    async readIdleMs() { return 9999; },
    ...sysOverrides,
  };
  running = await startHelperServer({
    token, config: { ...defaultConfig(), notifications: false }, envOrigins: ['https://bat-mode-test.vercel.app'],
    sys, saveConfig: () => {}, log: () => {}, port: 0,
  });
  const base = `http://127.0.0.1:${running.port}`;
  return { token, scripts, base };
}

describe('helper HTTP server (real sockets, fake macOS)', () => {
  it('makes 64-hex-character tokens', () => {
    const t = newToken();
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(newToken()).not.toBe(t);
  });

  it('listens on 127.0.0.1 only', async () => {
    await start();
    const addr = running!.server.address();
    expect(BIND_HOST).toBe('127.0.0.1');
    expect(typeof addr === 'object' && addr?.address).toBe('127.0.0.1');
  });

  it('serves /status with CORS headers for an allowed origin', async () => {
    const { token, base } = await start();
    const r = await fetch(`${base}/status`, { headers: { Origin: ORIGIN, 'X-Bat-Mode-Token': token } });
    expect(r.status).toBe(200);
    expect(r.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const body = await r.json();
    expect(body).toMatchObject({ connected: true, mapping: { push: 'volume_up' } });
  });

  it('accepts origins from BAT_MODE_ORIGINS, rejects others', async () => {
    const { token, base } = await start();
    const ok = await fetch(`${base}/status`, { headers: { Origin: 'https://bat-mode-test.vercel.app', 'X-Bat-Mode-Token': token } });
    expect(ok.status).toBe(200);
    const bad = await fetch(`${base}/status`, { headers: { Origin: 'https://evil.example', 'X-Bat-Mode-Token': token } });
    expect(bad.status).toBe(403);
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('fires a gesture end to end', async () => {
    const { token, base, scripts } = await start();
    const r = await fetch(`${base}/gesture`, {
      method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ gesture: 'push', token }),
    });
    expect(await r.json()).toMatchObject({ result: 'fired', action: 'volume_up' });
    expect(scripts).toHaveLength(1);
  });

  it('rejects oversized and malformed bodies', async () => {
    const { token, base, scripts } = await start();
    const big = await fetch(`${base}/gesture`, {
      method: 'POST', headers: { Origin: ORIGIN, 'X-Bat-Mode-Token': token }, body: JSON.stringify({ gesture: 'push', pad: 'x'.repeat(MAX_BODY_BYTES) }),
    }).catch(() => null);
    if (big) expect(big.status).toBe(400); // or the socket is closed early: either way, nothing fires
    const bad = await fetch(`${base}/gesture`, { method: 'POST', headers: { Origin: ORIGIN, 'X-Bat-Mode-Token': token }, body: '{not json' });
    expect(bad.status).toBe(400);
    expect(scripts).toEqual([]);
  });
});

describe('helper runs under plain Node', () => {
  it('Node can load the helper and the start script directly (type stripping, explicit .ts imports)', async () => {
    const out = await new Promise<string>((resolve, reject) => {
      execFile(process.execPath, ['--input-type=module', '-e', "await import('./helper/server.ts'); await import('./helper/system.ts'); await import('./scripts/start.ts'); console.log('loaded')"],
        { timeout: 20000, encoding: 'utf8', cwd: process.cwd() },
        (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(stdout)));
    });
    expect(out.trim()).toBe('loaded');
  });
});

describe('start script', () => {
  it("detects Vite's ready line even with colour codes inside it", () => {
    expect(isViteReadyLine('  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m')).toBe(true);
    expect(isViteReadyLine('  ➜  Local:   http://localhost:5173/')).toBe(true);
    expect(isViteReadyLine('  VITE v8 ready in 93 ms')).toBe(false);
  });
});

describe('system calls (child_process mocked)', () => {
  it('runs osascript/pgrep/ioreg via execFile with absolute paths and no shell', async () => {
    vi.resetModules();
    const calls: { file: string; args: string[] }[] = [];
    vi.doMock('node:child_process', () => ({
      execFile: (file: string, args: string[], _opts: unknown, cb: (e: unknown, out: string, err: string) => void) => {
        calls.push({ file, args });
        if (file.endsWith('pgrep')) {
          const e = Object.assign(new Error('no match'), { code: 1 });
          cb(args[1] === 'Music' ? null : e, '', '');
        } else if (file.endsWith('ioreg')) cb(null, '"HIDIdleTime" = 2500000000', '');
        else cb(null, '', '');
      },
    }));
    const { realSystem, OSASCRIPT } = await import('../helper/system');
    await realSystem.osascript('beep');
    expect(calls[0]).toEqual({ file: OSASCRIPT, args: ['-e', 'beep'] });
    expect(OSASCRIPT).toBe('/usr/bin/osascript');
    expect(await realSystem.isRunning('Spotify')).toBe(false);
    expect(await realSystem.isRunning('Music')).toBe(true);
    expect(calls[1]).toEqual({ file: '/usr/bin/pgrep', args: ['-x', 'Spotify'] });
    expect(await realSystem.readIdleMs()).toBe(2500);
    expect(calls[3].file).toBe('/usr/sbin/ioreg');
    vi.doUnmock('node:child_process');
  });
});
