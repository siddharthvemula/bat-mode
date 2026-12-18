/**
 * The helper's request handling, independent of Node's http module so it can be
 * tested with plain objects. System calls, the clock, config persistence and
 * logging are injected.
 *
 * Every request: Host check -> Origin allowlist -> (preflight answered here) -> token -> route.
 */

import {
  MAC_ACTION_LABELS, PROTOCOL_VERSION, isControlGesture, isRealMacAction, validateSettingsPatch,
  type GestureResponse, type HelperEvent, type HelperStatus, type TestActionResponse,
} from '../../src/desktop/protocol.ts';
import { cooldownActive, decideGesture } from '../../src/desktop/guard.ts';
import { applySettingsPatch, type HelperConfig } from './config.ts';
import { notify, runMacAction, type SystemCalls } from './run-action.ts';
import { checkToken, corsHeaders, extractToken, header, isHostAllowed, isOriginAllowed, type Headers } from './security.ts';

export interface HandlerRequest {
  method: string;
  /** Path without query string, e.g. "/status". */
  path: string;
  headers: Headers;
  /** Parsed JSON body (undefined for GET or empty body). */
  body?: unknown;
  /** Set by the server if the body was too large or not valid JSON. */
  bodyError?: string;
}

export interface HandlerResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

export interface HandlerDeps {
  token: string;
  getConfig(): HelperConfig;
  setConfig(c: HelperConfig): void;
  /** Persist the config (may throw; the change still applies for this run). */
  saveConfig(c: HelperConfig): void;
  allowedOrigins(): string[];
  sys: SystemCalls;
  now(): number;
  log(line: string): void;
  platform: string;
}

export interface HelperState {
  lastFiredAtMs: number | null;
  lastSyntheticAtMs: number | null;
  lastIdleMs: number | null;
  events: HelperEvent[];
}

const MAX_EVENTS = 50;

export function createHandler(deps: HandlerDeps) {
  const state: HelperState = { lastFiredAtMs: null, lastSyntheticAtMs: null, lastIdleMs: null, events: [] };
  let queue: Promise<unknown> = Promise.resolve();

  /** Gestures and test actions run one at a time, so two requests can't both pass the cooldown. */
  function serialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  }

  function record(kind: HelperEvent['kind'], text: string): void {
    state.events.unshift({ atIso: new Date().toISOString(), kind, text });
    if (state.events.length > MAX_EVENTS) state.events.length = MAX_EVENTS;
    deps.log(`${kind === 'info' ? '' : `${kind}: `}${text}`);
  }

  function status(): HelperStatus {
    const c = deps.getConfig();
    const now = deps.now();
    return {
      connected: true,
      protocol: PROTOCOL_VERSION,
      platform: deps.platform,
      mapping: { ...c.mapping },
      settings: { typingGuardMs: c.typingGuardMs, cooldownMs: c.cooldownMs, notifications: c.notifications },
      guard: {
        typingGuardMs: c.typingGuardMs,
        cooldownMs: c.cooldownMs,
        lastIdleMs: state.lastIdleMs,
        msSinceLastFired: state.lastFiredAtMs === null ? null : Math.round(now - state.lastFiredAtMs),
        cooldownActive: cooldownActive(now, state.lastFiredAtMs, c.cooldownMs),
      },
      recentEvents: state.events.slice(0, 10),
    };
  }

  async function readIdle(): Promise<number | null> {
    try {
      const v = await deps.sys.readIdleMs();
      return v !== null && Number.isFinite(v) ? v : null;
    } catch {
      return null;
    }
  }

  async function handleGesture(body: Record<string, unknown>): Promise<GestureResponse> {
    const gesture = String(body.gesture);
    const c = deps.getConfig();
    const action = isControlGesture(gesture) ? c.mapping[gesture] : null;
    if (body.dryRun === true) {
      // Eval page: report the idle time for every gesture, whatever it's mapped to; never fire anything.
      const idleMs = await readIdle();
      state.lastIdleMs = idleMs;
      return { result: 'dry_run', gesture, action, idleMs };
    }
    if (!action || action === 'none') {
      record('info', `ignored: ${gesture} (not mapped to an action)`);
      return { result: 'unmapped', gesture, action, idleMs: null };
    }
    const idleMs = await readIdle();
    state.lastIdleMs = idleMs;

    const now = deps.now();
    const d = decideGesture({
      nowMs: now, idleMs, typingGuardMs: c.typingGuardMs, cooldownMs: c.cooldownMs,
      lastFiredAtMs: state.lastFiredAtMs, lastSyntheticInputAtMs: state.lastSyntheticAtMs,
    });
    if (!d.fire) {
      const why = d.reason === 'typing'
        ? `typing (keyboard/mouse used ${Math.round(idleMs ?? 0)} ms ago, guard ${c.typingGuardMs} ms)`
        : d.reason === 'cooldown' ? `cooldown (${c.cooldownMs} ms)` : 'idle time unavailable (guard fails closed)';
      record('suppressed', `${why}: ${gesture} → ${action}`);
      const result = d.reason === 'typing' ? 'suppressed_typing' : d.reason === 'cooldown' ? 'suppressed_cooldown' : 'suppressed_idle_unknown';
      return { result, gesture, action, idleMs };
    }
    state.lastFiredAtMs = now; // set before running, so a slow osascript can't let a second gesture through
    const out = await runMacAction(action, deps.sys);
    if (out.synthetic) state.lastSyntheticAtMs = deps.now();
    if (!out.ok) {
      record('failed', `${gesture} → ${out.detail}`);
      return { result: 'failed', gesture, action, idleMs, detail: out.detail };
    }
    record('fired', `${gesture} → ${out.detail}`);
    if (c.notifications) void notify(deps.sys, MAC_ACTION_LABELS[action], `Gesture: ${gesture.replace('_', ' ')}`);
    return { result: 'fired', gesture, action, idleMs, detail: out.detail };
  }

  async function handleTestAction(action: string): Promise<TestActionResponse | { error: string }> {
    if (!isRealMacAction(action)) return { error: `unknown action "${action}"` };
    // Test buttons are clicked with the mouse, so they deliberately skip the typing guard and cooldown.
    const out = await runMacAction(action, deps.sys);
    if (out.synthetic) state.lastSyntheticAtMs = deps.now();
    record(out.ok ? 'fired' : 'failed', `test: ${out.detail}`);
    if (out.ok && deps.getConfig().notifications) void notify(deps.sys, MAC_ACTION_LABELS[action], 'Test button');
    return out.ok ? { result: 'fired', action, detail: out.detail } : { result: 'failed', action, detail: out.detail };
  }

  async function handle(req: HandlerRequest): Promise<HandlerResponse> {
    const config = deps.getConfig();
    const origin = header(req.headers, 'origin');
    if (!isHostAllowed(header(req.headers, 'host'), config.port)) {
      record('rejected', `bad Host header ${JSON.stringify(header(req.headers, 'host') ?? '')}`);
      return { status: 403, headers: {}, body: { error: 'forbidden host' } };
    }
    if (!isOriginAllowed(origin, deps.allowedOrigins())) {
      record('rejected', `origin not allowed: ${origin ?? '(none)'} ${req.method} ${req.path}`);
      return { status: 403, headers: {}, body: { error: 'origin not allowed' } };
    }
    const cors = corsHeaders(origin!, header(req.headers, 'access-control-request-private-network') === 'true');
    const reply = (status: number, body: unknown): HandlerResponse => ({ status, headers: cors, body });

    if (req.method === 'OPTIONS') return { status: 204, headers: cors, body: null };
    if (req.bodyError) return reply(400, { error: req.bodyError });
    if (!checkToken(deps.token, extractToken(req.headers, req.body))) {
      record('rejected', `wrong or missing token: ${req.method} ${req.path}`);
      return reply(401, { error: 'wrong or missing token: paste the token the helper printed in the terminal' });
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const route = `${req.method} ${req.path}`;
    switch (route) {
      case 'GET /status':
        return reply(200, status());
      case 'POST /gesture':
        if (typeof body.gesture !== 'string') return reply(400, { error: 'expected {"gesture": "..."}' });
        return reply(200, await serialized(() => handleGesture(body)));
      case 'POST /test-action': {
        if (typeof body.action !== 'string') return reply(400, { error: 'expected {"action": "..."}' });
        const res = await serialized(() => handleTestAction(String(body.action)));
        return reply('error' in res ? 400 : 200, res);
      }
      case 'POST /config': {
        const v = validateSettingsPatch(body);
        if (!v.ok) return reply(400, { error: v.error });
        const next = applySettingsPatch(config, v.patch);
        deps.setConfig(next);
        try {
          deps.saveConfig(next);
        } catch (err) {
          record('failed', `could not save config.json: ${err instanceof Error ? err.message : String(err)}`);
        }
        record('info', `settings updated: ${JSON.stringify(v.patch)}`);
        return reply(200, status());
      }
      default:
        return reply(404, { error: `no route ${route}` });
    }
  }

  return { handle, state, status };
}
