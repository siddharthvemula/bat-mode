/**
 * Small pure checks used by the page chrome: "is this a phone?" and "has this
 * laptop been set up yet?". Inputs are plain values so they can be unit tested.
 */

import { CALIBRATION_MAX_AGE_DAYS, type StoredCalibration } from '../calibration';

export interface DeviceHints {
  /** Viewport width in CSS pixels. */
  widthPx: number;
  /** matchMedia('(pointer: coarse)') */
  coarsePointer: boolean;
  /** matchMedia('(hover: hover)') */
  canHover: boolean;
  userAgent: string;
}

/** Phones and small tablets: touch-first and narrow, or a mobile user agent. Laptops with touchscreens still hover. */
export function isLikelyPhone(d: DeviceHints): boolean {
  if (/iPhone|iPod|Android.+Mobile|Windows Phone/i.test(d.userAgent)) return true;
  return d.coarsePointer && !d.canHover && d.widthPx < 900;
}

export type SetupState = 'none' | 'unsupported' | 'stale' | 'ok';

/** Has a usable calibration been saved (by the Setup page or an earlier Start)? */
export function setupState(cal: StoredCalibration | null, now = Date.now()): SetupState {
  if (!cal || cal.version !== 1 || !cal.verdict) return 'none';
  if (!cal.verdict.supported || !cal.verdict.mono) return 'unsupported';
  const age = now - Date.parse(cal.date);
  if (!Number.isFinite(age) || age > CALIBRATION_MAX_AGE_DAYS * 86400_000) return 'stale';
  return 'ok';
}
