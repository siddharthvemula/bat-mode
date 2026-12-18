/**
 * The "last 10 events" log on the Desktop control panel, and the background-tab
 * report. Pure.
 */

import type { HelperResult } from './client';
import { MAC_ACTION_LABELS, type GestureResponse, type TestActionResponse } from './protocol';

export type LogKind = 'fired' | 'suppressed: typing' | 'suppressed: cooldown' | 'suppressed: idle unknown' | 'rejected' | 'ignored' | 'failed' | 'info';

export interface LogEntry {
  atMs: number;
  kind: LogKind;
  text: string;
}

export const LOG_MAX = 10;

/** Newest first, at most `max` entries. Returns a new array. */
export function pushLog(list: LogEntry[], entry: LogEntry, max = LOG_MAX): LogEntry[] {
  return [entry, ...list].slice(0, max);
}

const pretty = (g: string) => g.replace('_', ' ');

export function gestureLogEntry(gesture: string, res: HelperResult<GestureResponse>, atMs: number): LogEntry {
  if (!res.ok) {
    const kind: LogKind = res.kind === 'unauthorized' ? 'rejected' : 'failed';
    return { atMs, kind, text: `${pretty(gesture)}: ${res.message}` };
  }
  const r = res.data;
  const action = r.action ? MAC_ACTION_LABELS[r.action] : 'no action';
  const idle = r.idleMs !== null ? ` (keyboard/mouse idle ${Math.round(r.idleMs)} ms)` : '';
  switch (r.result) {
    case 'fired': return { atMs, kind: 'fired', text: `${pretty(gesture)} → ${action}` };
    case 'suppressed_typing': return { atMs, kind: 'suppressed: typing', text: `${pretty(gesture)} → ${action}${idle}` };
    case 'suppressed_cooldown': return { atMs, kind: 'suppressed: cooldown', text: `${pretty(gesture)} → ${action}` };
    case 'suppressed_idle_unknown': return { atMs, kind: 'suppressed: idle unknown', text: `${pretty(gesture)}: the helper couldn't read the keyboard idle time` };
    case 'unmapped': return { atMs, kind: 'ignored', text: `${pretty(gesture)} isn't mapped to an action` };
    case 'failed': return { atMs, kind: 'failed', text: `${pretty(gesture)} → ${r.detail ?? action}` };
    case 'dry_run': return { atMs, kind: 'info', text: `${pretty(gesture)} (dry run)${idle}` };
  }
}

export function testLogEntry(res: HelperResult<TestActionResponse>, atMs: number, action: string): LogEntry {
  if (!res.ok) return { atMs, kind: res.kind === 'unauthorized' ? 'rejected' : 'failed', text: `test ${action}: ${res.message}` };
  return res.data.result === 'fired'
    ? { atMs, kind: 'fired', text: `test: ${res.data.detail ?? action}` }
    : { atMs, kind: 'failed', text: `test: ${res.data.detail ?? action}` };
}

/**
 * After the tab comes back to the foreground: did audio processing keep up while it was hidden?
 * `frames` = frames processed while hidden; each frame covers `hopMs` of audio.
 */
export function backgroundReport(hiddenMs: number, frames: number, hopMs: number): { ok: boolean; text: string } {
  const expected = hopMs > 0 ? Math.round(hiddenMs / hopMs) : 0;
  const ratio = expected > 0 ? frames / expected : 0;
  const ok = expected === 0 || ratio >= 0.9;
  const secs = (hiddenMs / 1000).toFixed(0);
  return {
    ok,
    text: ok
      ? `Tab was in the background for ${secs} s: sonar kept running (${frames.toLocaleString('en-US')} of ~${expected.toLocaleString('en-US')} audio frames processed).`
      : `Tab was in the background for ${secs} s, but only ${frames.toLocaleString('en-US')} of ~${expected.toLocaleString('en-US')} audio frames were processed: Chrome may have throttled the tab. Keep the tone volume above 0 and the tab open.`,
  };
}
