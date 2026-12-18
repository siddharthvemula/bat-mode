import { describe, expect, it } from 'vitest';
import { ALL_LABELS } from '../src/gestures/rules';
import {
  CONTROL_GESTURES, DEFAULT_MAPPING, MAC_ACTIONS, MAC_ACTION_LABELS, isControlGesture, isMacAction, isRealMacAction, validateSettingsPatch,
} from '../src/desktop/protocol';
import { cooldownActive, decideGesture, recentHumanInput, type GuardInput } from '../src/desktop/guard';

describe('desktop protocol', () => {
  it('control gestures are every gesture except "nothing"', () => {
    expect([...CONTROL_GESTURES].sort()).toEqual(ALL_LABELS.filter((l) => l !== 'nothing').sort());
  });

  it('default mapping matches the spec', () => {
    expect(DEFAULT_MAPPING).toEqual({ push: 'volume_up', pull: 'volume_down', double_tap: 'play_pause', swipe_right: 'next_track', swipe_left: 'previous_track' });
  });

  it('every action has a label; type guards accept only known names', () => {
    for (const a of MAC_ACTIONS) expect(MAC_ACTION_LABELS[a]).toBeTruthy();
    expect(isMacAction('none')).toBe(true);
    expect(isRealMacAction('none')).toBe(false);
    expect(isMacAction('rm -rf /')).toBe(false);
    expect(isControlGesture('nothing')).toBe(false);
    expect(isControlGesture('push')).toBe(true);
  });

  it('validates settings patches from the page', () => {
    expect(validateSettingsPatch({ mapping: { push: 'mute_toggle' }, typingGuardMs: 1500, token: 'x' })).toEqual({
      ok: true, patch: { mapping: { push: 'mute_toggle' }, typingGuardMs: 1500 },
    });
    expect(validateSettingsPatch({ cooldownMs: 0, notifications: false }).ok).toBe(true);
    expect(validateSettingsPatch({ mapping: { nothing: 'volume_up' } }).ok).toBe(false);
    expect(validateSettingsPatch({ mapping: { push: 'shutdown' } }).ok).toBe(false);
    expect(validateSettingsPatch({ typingGuardMs: -1 }).ok).toBe(false);
    expect(validateSettingsPatch({ typingGuardMs: 12.5 }).ok).toBe(false);
    expect(validateSettingsPatch({ cooldownMs: 99999 }).ok).toBe(false);
    expect(validateSettingsPatch({ notifications: 'yes' }).ok).toBe(false);
    // The page must never be able to widen its own access.
    expect(validateSettingsPatch({ allowedOrigins: ['https://evil.example'] }).ok).toBe(false);
    expect(validateSettingsPatch({ port: 80 }).ok).toBe(false);
    expect(validateSettingsPatch(null).ok).toBe(false);
    expect(validateSettingsPatch([1]).ok).toBe(false);
  });
});

describe('typing guard', () => {
  const base: GuardInput = { nowMs: 100000, idleMs: 5000, typingGuardMs: 1200, cooldownMs: 800, lastFiredAtMs: null, lastSyntheticInputAtMs: null };

  it('fires when the keyboard/mouse has been idle longer than the guard', () => {
    expect(decideGesture(base)).toEqual({ fire: true });
    expect(decideGesture({ ...base, idleMs: 1200 })).toEqual({ fire: true });
  });

  it('suppresses when input happened within the guard window', () => {
    expect(decideGesture({ ...base, idleMs: 1199 })).toEqual({ fire: false, reason: 'typing' });
    expect(decideGesture({ ...base, idleMs: 0 })).toEqual({ fire: false, reason: 'typing' });
  });

  it('fails closed when the idle time is unknown, but only while the guard is on', () => {
    expect(decideGesture({ ...base, idleMs: null })).toEqual({ fire: false, reason: 'idle_unknown' });
    expect(decideGesture({ ...base, idleMs: Number.NaN })).toEqual({ fire: false, reason: 'idle_unknown' });
    expect(decideGesture({ ...base, idleMs: null, typingGuardMs: 0 })).toEqual({ fire: true });
  });

  it('guard 0 disables it entirely', () => {
    expect(decideGesture({ ...base, idleMs: 0, typingGuardMs: 0 })).toEqual({ fire: true });
  });

  it('cooldown blocks a second action within cooldownMs', () => {
    expect(cooldownActive(1000, null, 800)).toBe(false);
    expect(cooldownActive(1500, 1000, 800)).toBe(true);
    expect(cooldownActive(1800, 1000, 800)).toBe(false);
    expect(cooldownActive(1001, 1000, 0)).toBe(false);
    expect(decideGesture({ ...base, lastFiredAtMs: base.nowMs - 500 })).toEqual({ fire: false, reason: 'cooldown' });
    expect(decideGesture({ ...base, lastFiredAtMs: base.nowMs - 800 })).toEqual({ fire: true });
  });

  it('typing is reported before cooldown', () => {
    expect(decideGesture({ ...base, idleMs: 100, lastFiredAtMs: base.nowMs - 100 })).toEqual({ fire: false, reason: 'typing' });
  });

  it("ignores the helper's own key presses (they may reset the idle timer)", () => {
    const now = 100000;
    // We pressed Page Down 600 ms ago and nobody touched anything since: idle ≈ 600.
    expect(recentHumanInput(600, 1200, now, now - 600)).toBe(false);
    expect(recentHumanInput(450, 1200, now, now - 600)).toBe(false); // within the 250 ms tolerance
    // A real key press 300 ms ago, after our synthetic one 600 ms ago.
    expect(recentHumanInput(300, 1200, now, now - 600)).toBe(true);
    // No synthetic press recorded: plain rule.
    expect(recentHumanInput(600, 1200, now, null)).toBe(true);
    expect(decideGesture({ ...base, nowMs: now, idleMs: 900, lastSyntheticInputAtMs: now - 900, cooldownMs: 0 })).toEqual({ fire: true });
  });
});
