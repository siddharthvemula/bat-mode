/**
 * Typing false-trigger test (eval page): while the user types normally, record every
 * detected gesture with the keyboard/mouse idle time at that moment. The same recording
 * is then replayed through the real guard logic twice, with the typing guard OFF and ON
 * (cooldown applied in both), giving a paired comparison on identical typing. Pure.
 */

import { decideGesture } from '../desktop/guard';
import { falseTriggerSummary, type FalseTriggerSummary } from './metrics';

export interface TypingEvent {
  /** ms since the run started. */
  atMs: number;
  label: string;
  /** Keyboard/mouse idle time when the gesture was detected (null = couldn't be read). */
  idleMs: number | null;
}

export interface TypingGuardRun {
  startedAt: string;
  minutes: number;
  /** 'helper' = macOS HIDIdleTime (typing anywhere); 'page' = key/mouse events inside the eval page only. */
  source: 'helper' | 'page';
  typingGuardMs: number;
  cooldownMs: number;
  events: TypingEvent[];
}

/** Idle value stored when the page saw no input at all (JSON can't hold Infinity). */
export const NO_INPUT_IDLE_MS = 1e9;

/** How many of these gestures would have fired an action. */
export function simulateTriggers(events: TypingEvent[], opts: { guardOn: boolean; typingGuardMs: number; cooldownMs: number }): number {
  let lastFired: number | null = null;
  let count = 0;
  for (const e of [...events].sort((a, b) => a.atMs - b.atMs)) {
    const d = decideGesture({
      nowMs: e.atMs, idleMs: e.idleMs,
      typingGuardMs: opts.guardOn ? opts.typingGuardMs : 0,
      cooldownMs: opts.cooldownMs,
      lastFiredAtMs: lastFired, lastSyntheticInputAtMs: null,
    });
    if (d.fire) {
      count++;
      lastFired = e.atMs;
    }
  }
  return count;
}

export function runTriggers(run: TypingGuardRun): { detected: number; guardOff: number; guardOn: number } {
  const o = { typingGuardMs: run.typingGuardMs, cooldownMs: run.cooldownMs };
  return {
    detected: run.events.length,
    guardOff: simulateTriggers(run.events, { ...o, guardOn: false }),
    guardOn: simulateTriggers(run.events, { ...o, guardOn: true }),
  };
}

export interface TypingGuardSummary {
  minutes: number;
  detected: number;
  guardOff: FalseTriggerSummary;
  guardOn: FalseTriggerSummary;
  sources: string[];
}

/** Pooled over runs; each run is replayed with its own guard/cooldown settings. */
export function typingGuardSummary(runs: TypingGuardRun[]): TypingGuardSummary | null {
  if (!runs.length) return null;
  let minutes = 0, detected = 0, off = 0, on = 0;
  for (const r of runs) {
    const t = runTriggers(r);
    minutes += r.minutes;
    detected += t.detected;
    off += t.guardOff;
    on += t.guardOn;
  }
  return {
    minutes, detected,
    guardOff: falseTriggerSummary(off, minutes),
    guardOn: falseTriggerSummary(on, minutes),
    sources: [...new Set(runs.map((r) => r.source))],
  };
}
