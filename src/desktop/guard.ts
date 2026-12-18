/**
 * Typing guard + cooldown: decide whether a detected gesture may fire a Mac action.
 * Pure. Used by the helper (live) and by the eval page (to replay a recording
 * with the guard off and on).
 *
 * Runs under plain Node too (see protocol.ts): erasable syntax only, no runtime imports.
 */

export type GuardReason = 'typing' | 'cooldown' | 'idle_unknown';
export type GuardDecision = { fire: true } | { fire: false; reason: GuardReason };

export interface GuardInput {
  nowMs: number;
  /** ms since the last keyboard/mouse input (macOS HIDIdleTime), or null if it couldn't be read. */
  idleMs: number | null;
  /** 0 disables the typing guard. */
  typingGuardMs: number;
  cooldownMs: number;
  /** When the last action fired (same clock as nowMs), or null. */
  lastFiredAtMs: number | null;
  /**
   * When the helper itself last pressed a key (Page Down, arrows), or null.
   * Synthetic key presses may reset HIDIdleTime; without this, a scroll gesture
   * would make the guard block the next gesture as if the user had typed.
   */
  lastSyntheticInputAtMs: number | null;
  /** Timing slack when attributing the last input to our own key press. */
  syntheticToleranceMs?: number;
}

export const DEFAULT_SYNTHETIC_TOLERANCE_MS = 250;

/** True if a person (not the helper's own key press) used the keyboard/mouse within the guard window. */
export function recentHumanInput(
  idleMs: number, typingGuardMs: number, nowMs: number,
  lastSyntheticInputAtMs: number | null, toleranceMs = DEFAULT_SYNTHETIC_TOLERANCE_MS,
): boolean {
  if (typingGuardMs <= 0 || idleMs >= typingGuardMs) return false;
  if (lastSyntheticInputAtMs !== null) {
    const sinceSynthetic = nowMs - lastSyntheticInputAtMs;
    // The last input happened at (about) the moment we pressed a key: it was us.
    if (sinceSynthetic >= 0 && idleMs >= sinceSynthetic - toleranceMs) return false;
  }
  return true;
}

export function cooldownActive(nowMs: number, lastFiredAtMs: number | null, cooldownMs: number): boolean {
  return lastFiredAtMs !== null && cooldownMs > 0 && nowMs - lastFiredAtMs < cooldownMs;
}

/**
 * Order: unknown idle time (fail closed while the guard is on), then typing, then cooldown.
 * Failing closed means a broken idle reading can only stop actions, never cause them during typing.
 */
export function decideGesture(i: GuardInput): GuardDecision {
  if (i.typingGuardMs > 0) {
    if (i.idleMs === null || !Number.isFinite(i.idleMs)) return { fire: false, reason: 'idle_unknown' };
    if (recentHumanInput(i.idleMs, i.typingGuardMs, i.nowMs, i.lastSyntheticInputAtMs, i.syntheticToleranceMs)) {
      return { fire: false, reason: 'typing' };
    }
  }
  if (cooldownActive(i.nowMs, i.lastFiredAtMs, i.cooldownMs)) return { fire: false, reason: 'cooldown' };
  return { fire: true };
}
