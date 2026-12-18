import { describe, expect, it } from 'vitest';
import {
  CALIBRATION_MAX_AGE_DAYS, chooseCarriers, clearCalibration, isCalibrationUsable, loadCalibration, saveCalibration,
  type StoredCalibration,
} from '../src/calibration';
import type { KeyValueStorage } from '../src/data/safe-storage';

class Mem implements KeyValueStorage {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

const verdict = chooseCarriers([{ freq: 19500, status: 'pass', snrDb: 40, offsetBins: 0, note: '' }], 48000);
const cal = (over: Partial<StoredCalibration> = {}): StoredCalibration => ({
  version: 1, date: new Date().toISOString(), sampleRate: 48000, fftSize: 4096, verdict, ...over,
});

describe('saved calibration (auto-calibration reuse rules)', () => {
  it('is reused at the same sample rate', () => {
    expect(isCalibrationUsable(cal(), 48000)).toBe(true);
  });
  it('is redone when the sample rate changed (different mic or interface)', () => {
    expect(isCalibrationUsable(cal(), 44100)).toBe(false);
  });
  it(`is redone after ${CALIBRATION_MAX_AGE_DAYS} days`, () => {
    const old = new Date(Date.now() - (CALIBRATION_MAX_AGE_DAYS + 1) * 86400_000).toISOString();
    expect(isCalibrationUsable(cal({ date: old }), 48000)).toBe(false);
  });
  it('an "unsupported" result is never reused (always retry on next Start)', () => {
    const bad = chooseCarriers([{ freq: 19500, status: 'fail', snrDb: 3, offsetBins: 0, note: '' }], 48000);
    expect(isCalibrationUsable(cal({ verdict: bad }), 48000)).toBe(false);
  });
  it('round-trips through storage and survives corrupt data', () => {
    const s = new Mem();
    expect(loadCalibration(48000, s)).toBeNull();
    expect(saveCalibration(cal(), s)).toBe(true);
    expect(loadCalibration(48000, s)?.verdict.mono?.freq).toBe(19500);
    expect(loadCalibration(44100, s)).toBeNull();
    s.setItem('bat-mode:calibration', '{{{');
    expect(loadCalibration(48000, s)).toBeNull();
    expect(clearCalibration(s)).toBe(true);
  });
});
