/**
 * Perform one Mac action, given injectable system calls (real ones live in
 * helper/system.ts; tests pass fakes). Decides which media app to control,
 * runs the script, and translates failures into readable messages.
 */

import type { RealMacAction } from '../../src/desktop/protocol.ts';
import { MEDIA_APPS, buildActionScript, chooseMediaApp, explainOsascriptError, isMediaAction, notificationScript, type MediaApp } from './applescript.ts';

export interface SystemCalls {
  /** Run one AppleScript via osascript; reject with an Error whose message contains stderr. */
  osascript(script: string): Promise<void>;
  /** Is a process with exactly this name running? (pgrep -x) */
  isRunning(processName: string): Promise<boolean>;
  /** ms since last keyboard/mouse input, or null if unavailable. */
  readIdleMs(): Promise<number | null>;
}

export interface ActionOutcome {
  ok: boolean;
  /** Human-readable summary for logs. */
  detail: string;
  /** True if the action pressed a key (may reset the macOS idle timer). */
  synthetic: boolean;
  skipped?: boolean;
}

export async function runMacAction(action: RealMacAction, sys: SystemCalls): Promise<ActionOutcome> {
  let mediaApp: MediaApp | null = null;
  if (isMediaAction(action)) {
    const running = { Spotify: false, Music: false };
    for (const app of MEDIA_APPS) {
      try {
        running[app] = await sys.isRunning(app);
      } catch {
        running[app] = false;
      }
      if (app === 'Spotify' && running.Spotify) break; // Spotify wins; no need to check Music
    }
    mediaApp = chooseMediaApp(running);
  }
  const plan = buildActionScript(action, mediaApp);
  if (plan.kind === 'skip') return { ok: false, skipped: true, synthetic: false, detail: `${action}: did nothing (${plan.reason})` };
  try {
    await sys.osascript(plan.script);
    return { ok: true, synthetic: plan.synthetic, detail: plan.app ? `${action} → ${plan.app}` : action };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, synthetic: false, detail: `${action} failed: ${explainOsascriptError(msg)}` };
  }
}

/** Fire-and-forget notification; failures are logged by the caller, never thrown. */
export async function notify(sys: SystemCalls, message: string, subtitle?: string): Promise<boolean> {
  try {
    await sys.osascript(notificationScript('Bat Mode', message, subtitle));
    return true;
  } catch {
    return false;
  }
}
