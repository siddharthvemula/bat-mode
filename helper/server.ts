/**
 * Bat Mode desktop helper: a tiny HTTP server on 127.0.0.1 that turns gestures
 * from the web page into Mac actions (volume, media, scroll, slides).
 *
 *   npm run helper        (or: node helper/server.ts)
 *
 * Node built-ins only. Runs TypeScript directly via Node's type stripping (Node >= 22.18).
 * Environment variables:
 *   BAT_MODE_ORIGINS=https://your-app.vercel.app   extra allowed page origins (comma-separated)
 *   BAT_MODE_KEEP_TOKEN=1                          reuse helper/.token instead of making a new one
 */

import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { effectiveOrigins, normalizeConfig, originsFromEnv, serializeConfig, type HelperConfig } from './lib/config.ts';
import { createHandler } from './lib/handler.ts';
import type { SystemCalls } from './lib/run-action.ts';
import { isWellFormedToken } from './lib/security.ts';

export const BIND_HOST = '127.0.0.1';
export const MAX_BODY_BYTES = 4096;

export function newToken(): string {
  return randomBytes(32).toString('hex');
}

/** Read a JSON body of at most `limit` bytes. */
export function readJsonBody(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<{ body?: unknown; error?: string }> {
  return new Promise((resolve) => {
    let data = '';
    let tooBig = false;
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      if (tooBig) return;
      data += chunk;
      if (data.length > limit) {
        tooBig = true;
        resolve({ error: `request body larger than ${limit} bytes` });
      }
    });
    req.on('end', () => {
      if (tooBig) return;
      if (!data) return resolve({});
      try {
        resolve({ body: JSON.parse(data) });
      } catch {
        resolve({ error: 'request body is not valid JSON' });
      }
    });
    req.on('error', () => resolve({ error: 'could not read request body' }));
  });
}

export interface HelperServerOptions {
  token: string;
  config: HelperConfig;
  envOrigins?: string[];
  sys: SystemCalls;
  saveConfig(c: HelperConfig): void;
  log(line: string): void;
  /** Override the port (0 = pick a free one; tests). Defaults to config.port. */
  port?: number;
}

export interface RunningHelper {
  server: Server;
  port: number;
  handler: ReturnType<typeof createHandler>;
  close(): Promise<void>;
}

export function startHelperServer(opts: HelperServerOptions): Promise<RunningHelper> {
  let config = opts.config;
  const envOrigins = opts.envOrigins ?? [];
  const handler = createHandler({
    token: opts.token,
    getConfig: () => config,
    setConfig: (c) => { config = c; },
    saveConfig: opts.saveConfig,
    allowedOrigins: () => effectiveOrigins(config, envOrigins),
    sys: opts.sys,
    now: () => performance.now(),
    log: opts.log,
    platform: process.platform,
  });

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const path = (req.url ?? '/').split('?')[0];
      const method = req.method ?? 'GET';
      const { body, error } = method === 'POST' ? await readJsonBody(req) : {};
      const out = await handler.handle({ method, path, headers: req.headers, body, bodyError: error });
      const headers = { ...out.headers, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      if (out.body === null) {
        res.writeHead(out.status, headers);
        res.end();
      } else {
        res.writeHead(out.status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(out.body));
      }
      if (error) req.destroy();
    })().catch((err) => {
      opts.log(`internal error: ${err instanceof Error ? err.message : String(err)}`);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end('{"error":"internal error"}');
    });
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    // Bound to IPv4 loopback ONLY: other devices on the network can't reach it.
    server.listen(opts.port ?? config.port, BIND_HOST, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : config.port;
      if (port !== config.port) config = { ...config, port }; // Host-header check uses the real port
      resolve({
        server, port, handler,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function timestamp(): string {
  return new Date().toTimeString().slice(0, 8);
}

/** Write a file atomically (temp file + rename), so a crash can't leave half a config. */
function writeAtomic(path: string, text: string, mode?: number): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text, mode !== undefined ? { mode } : undefined);
  if (mode !== undefined) chmodSync(tmp, mode);
  renameSync(tmp, path);
}

async function main(): Promise<void> {
  const dir = dirname(fileURLToPath(import.meta.url));
  const configPath = join(dir, 'config.json');
  const tokenPath = join(dir, '.token');
  const log = (line: string) => console.log(`[${timestamp()}] ${line}`);

  if (process.platform !== 'darwin') {
    console.warn('Warning: the helper only knows macOS actions (osascript/ioreg). It will start, but actions will fail here.');
  }

  let raw: unknown = null;
  if (existsSync(configPath)) {
    try {
      raw = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch (err) {
      console.warn(`Could not parse helper/config.json (${err instanceof Error ? err.message : err}); using defaults for this run.`);
    }
  }
  const { config, warnings } = normalizeConfig(raw);
  warnings.forEach((w) => console.warn(`config.json: ${w}`));
  const saveConfig = (c: HelperConfig) => writeAtomic(configPath, serializeConfig(c));
  if (!existsSync(configPath)) {
    saveConfig(config);
    console.log('Created helper/config.json with the default mapping (edit it, or use the web page).');
  }
  const envOrigins = originsFromEnv(process.env.BAT_MODE_ORIGINS);

  let token = '';
  if (process.env.BAT_MODE_KEEP_TOKEN === '1' && existsSync(tokenPath)) {
    const old = readFileSync(tokenPath, 'utf8').trim();
    if (isWellFormedToken(old)) token = old;
  }
  if (!token) token = newToken();
  writeAtomic(tokenPath, `${token}\n`, 0o600);

  const { realSystem } = await import('./system.ts');
  let helper: RunningHelper;
  try {
    helper = await startHelperServer({ token, config, envOrigins, sys: realSystem, saveConfig, log });
  } catch (err) {
    const code = (err as { code?: string }).code;
    console.error(code === 'EADDRINUSE'
      ? `Port ${config.port} is already in use: is another Bat Mode helper already running in another terminal? Stop it (Ctrl+C there) and try again.`
      : `Could not start the helper: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const origins = effectiveOrigins(config, envOrigins);
  console.log([
    '',
    '──────────────────────────────────────────────────────────────────────',
    ` Bat Mode helper is running at http://${BIND_HOST}:${helper.port} (this Mac only)`,
    ` Web pages allowed to use it: ${origins.join(', ') || '(none! add one to helper/config.json)'}`,
    '',
    ' Your token: paste it in step 2 of the "Control your Mac" page (http://localhost:5173/mac.html):',
    '',
    `   ${token}`,
    '',
    ' (Also saved in helper/.token. A new token is made every time the helper starts.)',
    ' Press Ctrl+C to stop the helper.',
    '──────────────────────────────────────────────────────────────────────',
    '',
  ].join('\n'));

  try {
    const idle = await realSystem.readIdleMs();
    log(idle === null ? 'WARNING: could not read keyboard/mouse idle time; the typing guard will block all gestures.' : `Typing guard ready (keyboard/mouse idle for ${Math.round(idle)} ms).`);
  } catch (err) {
    log(`WARNING: ioreg failed (${err instanceof Error ? err.message : err}); the typing guard will block all gestures.`);
  }

  const shutdown = () => {
    log('stopping helper');
    void helper.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// Only start when run directly (`node helper/server.ts`), not when imported by tests.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
