/**
 * Desktop control: the contract between the web app and the local helper
 * (helper/server.ts). Pure data + validation, shared by both sides.
 *
 * The helper runs under plain Node (type stripping), so this file must only use
 * erasable TypeScript syntax and must not import other src/ modules at runtime
 * (type-only imports are fine: Node strips them).
 */

import type { GestureLabel } from '../gestures/rules';

export const HELPER_PORT = 47651;
/** 127.0.0.1, not "localhost": the helper binds IPv4 loopback only, and "localhost" may resolve to ::1 first. */
export const HELPER_URL = `http://127.0.0.1:${HELPER_PORT}`;
export const TOKEN_HEADER = 'x-bat-mode-token';
export const PROTOCOL_VERSION = 1;

export const MAC_ACTIONS = [
  'volume_up', 'volume_down', 'mute_toggle',
  'play_pause', 'next_track', 'previous_track',
  'scroll_down', 'scroll_up',
  'next_slide', 'previous_slide',
] as const;
export type RealMacAction = (typeof MAC_ACTIONS)[number];
/** 'none' means "this gesture does nothing on the Mac". */
export type MacAction = RealMacAction | 'none';

export const MAC_ACTION_LABELS: Record<MacAction, string> = {
  volume_up: 'Volume up (10%)',
  volume_down: 'Volume down (10%)',
  mute_toggle: 'Mute / unmute',
  play_pause: 'Play / pause (Spotify or Music)',
  next_track: 'Next track',
  previous_track: 'Previous track',
  scroll_down: 'Scroll down (Page Down)',
  scroll_up: 'Scroll up (Page Up)',
  next_slide: 'Next slide (→ key)',
  previous_slide: 'Previous slide (← key)',
  none: 'Do nothing',
};

/** Gestures that can be mapped to Mac actions ("nothing" never triggers anything). */
export type ControlGesture = Exclude<GestureLabel, 'nothing'>;
export const CONTROL_GESTURES: ControlGesture[] = ['push', 'pull', 'double_tap', 'swipe_left', 'swipe_right'];

export type Mapping = Record<ControlGesture, MacAction>;

export const DEFAULT_MAPPING: Mapping = {
  push: 'volume_up',
  pull: 'volume_down',
  double_tap: 'play_pause',
  swipe_right: 'next_track',
  swipe_left: 'previous_track',
};

export const DEFAULT_TYPING_GUARD_MS = 1200;
export const DEFAULT_COOLDOWN_MS = 800;
export const MAX_SETTING_MS = 10000;

export interface DesktopSettings {
  /** Suppress gestures if the keyboard/mouse was used within this many ms (0 = guard off). */
  typingGuardMs: number;
  /** Minimum time between two fired actions. */
  cooldownMs: number;
  /** Show a macOS notification for every fired action. */
  notifications: boolean;
}

export type GestureResult =
  | 'fired'
  | 'suppressed_typing'
  | 'suppressed_cooldown'
  | 'suppressed_idle_unknown'
  | 'unmapped'
  | 'failed'
  | 'dry_run';

export interface GestureResponse {
  result: GestureResult;
  gesture: string;
  action: MacAction | null;
  /** ms since the last keyboard/mouse input, as macOS reported it (null if it couldn't be read). */
  idleMs: number | null;
  detail?: string;
}

export interface TestActionResponse {
  result: 'fired' | 'failed';
  action: RealMacAction;
  detail?: string;
}

export interface HelperEvent {
  atIso: string;
  kind: 'fired' | 'suppressed' | 'rejected' | 'failed' | 'info';
  text: string;
}

export interface HelperStatus {
  connected: true;
  protocol: number;
  platform: string;
  mapping: Mapping;
  settings: DesktopSettings;
  guard: {
    typingGuardMs: number;
    cooldownMs: number;
    /** Idle time read for the most recent gesture (ms), if any. */
    lastIdleMs: number | null;
    msSinceLastFired: number | null;
    cooldownActive: boolean;
  };
  recentEvents: HelperEvent[];
}

export interface SettingsPatch {
  mapping?: Partial<Mapping>;
  typingGuardMs?: number;
  cooldownMs?: number;
  notifications?: boolean;
}

export function isRealMacAction(x: unknown): x is RealMacAction {
  return typeof x === 'string' && (MAC_ACTIONS as readonly string[]).includes(x);
}

export function isMacAction(x: unknown): x is MacAction {
  return x === 'none' || isRealMacAction(x);
}

export function isControlGesture(x: unknown): x is ControlGesture {
  return typeof x === 'string' && (CONTROL_GESTURES as string[]).includes(x);
}

function validMs(x: unknown): x is number {
  return typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= MAX_SETTING_MS;
}

/**
 * Validate a settings change coming from the web page. Only mapping, guard,
 * cooldown and notifications can be changed this way: never the port or the
 * allowed origins (a page must not be able to widen its own access).
 */
export function validateSettingsPatch(input: unknown): { ok: true; patch: SettingsPatch } | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'expected a JSON object' };
  const src = input as Record<string, unknown>;
  const patch: SettingsPatch = {};
  for (const key of Object.keys(src)) {
    if (key === 'token') continue;
    if (key === 'mapping') {
      const m = src.mapping;
      if (!m || typeof m !== 'object' || Array.isArray(m)) return { ok: false, error: 'mapping must be an object' };
      const out: Partial<Mapping> = {};
      for (const [g, a] of Object.entries(m as Record<string, unknown>)) {
        if (!isControlGesture(g)) return { ok: false, error: `unknown gesture "${g}"` };
        if (!isMacAction(a)) return { ok: false, error: `unknown action for ${g}` };
        out[g] = a;
      }
      patch.mapping = out;
    } else if (key === 'typingGuardMs' || key === 'cooldownMs') {
      if (!validMs(src[key])) return { ok: false, error: `${key} must be a whole number of ms between 0 and ${MAX_SETTING_MS}` };
      patch[key] = src[key] as number;
    } else if (key === 'notifications') {
      if (typeof src.notifications !== 'boolean') return { ok: false, error: 'notifications must be true or false' };
      patch.notifications = src.notifications;
    } else {
      return { ok: false, error: `"${key}" can't be changed from the web page` };
    }
  }
  return { ok: true, patch };
}
