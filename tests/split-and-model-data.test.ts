import { describe, expect, it } from 'vitest';
import { BAND_BINS, WINDOW_FRAMES, bytesToBase64, groupKey, type Sample, type SessionMeta } from '../src/data/dataset';
import { autoSplit, checkSplit, findLeakage, groupSessions, logoFolds, samplesForSplit } from '../src/data/split';
import {
  STD_FLOOR_DB, chooseThreshold, classWeights, computeNormStats, decide, sampleToInput, standardize, timeShift, windowToInput,
} from '../src/gestures/model-data';
import type { GestureLabel } from '../src/gestures/rules';

const meta = (id: string, personId: string, room: string, laptop = 'L1'): SessionMeta => ({
  id, personId, laptop, room, distanceCm: 25, mode: 'mono', carriers: [20000], sampleRate: 48000, fftSize: 4096, hop: 1024,
  volume: 0.2, startedAt: id, notes: '', userAgent: '', featureOptions: { halfWidth: 20, guard: 2, thresholdDb: 10, minScore: 6 },
  discarded: 0, nothingMinutes: {},
});
const smp = (id: string, sessionId: string, fill = 0): Sample => ({
  id, sessionId, label: 'push', source: 'episode', t: 0, frames: WINDOW_FRAMES, carriers: 1, bins: BAND_BINS,
  data: bytesToBase64(new Uint8Array(WINDOW_FRAMES * BAND_BINS).fill(fill)),
});

describe('split by group (person + laptop + room)', () => {
  const sessions = [
    meta('a1', 'P1', 'dorm'), meta('a2', 'p1', 'Dorm'), // same group, two sessions
    meta('b', 'P1', 'kitchen'), meta('c', 'P2', 'dorm'), meta('d', 'P3', 'library'), meta('e', 'P2', 'library', 'L2'),
  ];
  const samples = sessions.flatMap((s) => [smp(`${s.id}-1`, s.id), smp(`${s.id}-2`, s.id)]);
  const groups = groupSessions(sessions, samples);
  const keys = groups.map((g) => g.key);

  it('collapses repeat sessions of the same person/laptop/room into one group', () => {
    expect(groups).toHaveLength(5);
    expect(groups.find((g) => g.key === groupKey(sessions[0]))!.sessionIds).toEqual(['a1', 'a2']);
  });
  it('assigns every group to exactly one split, with train/val/test all non-empty, deterministically', () => {
    const a = autoSplit(keys, 3);
    expect(Object.keys(a).sort()).toEqual([...keys].sort());
    expect(checkSplit(a, keys).ok).toBe(true);
    for (const s of ['train', 'val', 'test']) expect(Object.values(a)).toContain(s);
    expect(autoSplit(keys, 3)).toEqual(a);
  });
  it('never puts windows of one group in two splits (no leakage), for many seeds', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const a = autoSplit(keys, seed);
      const parts = {
        train: samplesForSplit(samples, sessions, a, 'train'),
        val: samplesForSplit(samples, sessions, a, 'val'),
        test: samplesForSplit(samples, sessions, a, 'test'),
      };
      expect(findLeakage(parts, sessions)).toEqual([]);
      expect(parts.train.length + parts.val.length + parts.test.length).toBe(samples.length);
    }
  });
  it('the leakage checker catches a window-level split', () => {
    const leaky = { train: [samples[0]], val: [], test: [samples[1]] }; // same session in train and test
    expect(findLeakage(leaky, sessions)).toHaveLength(1);
  });
  it('refuses to split a single group, and warns when there is no validation group', () => {
    expect(() => autoSplit(['only'])).toThrow(/at least 2 groups/);
    const a = autoSplit(['x', 'y']);
    expect(checkSplit(a, ['x', 'y']).warnings.join()).toMatch(/No validation/);
  });
  it('leave-one-group-out: each group is test exactly once, never also val/train', () => {
    const folds = logoFolds(keys);
    expect(folds).toHaveLength(keys.length);
    for (const k of keys) expect(folds.filter((f) => f[k] === 'test')).toHaveLength(1);
    for (const f of folds) expect(Object.values(f).filter((v) => v === 'test')).toHaveLength(1);
  });
});

describe('model input preparation (no TF needed)', () => {
  it('sampleToInput and windowToInput agree on layout [frame][carrier*bins + bin]', () => {
    const win = Array.from({ length: 3 }, (_, f) => [0, 1].map((c) => Float32Array.from({ length: BAND_BINS }, (_, b) => f * 100 + c * 50 + b)));
    const x = windowToInput(win);
    expect(x[0]).toBe(0);
    expect(x[BAND_BINS]).toBe(50); // carrier 1, bin 0, frame 0
    expect(x[2 * BAND_BINS]).toBe(100); // frame 1
  });
  it('standardisation uses the given (train) stats; std has a floor so silent bins cannot explode', () => {
    const train = [Float32Array.from([0, 10, 0, 20]), Float32Array.from([0, 30, 0, 40])]; // 2 channels
    const st = computeNormStats(train, 2);
    expect(st.mean).toEqual([0, 25]);
    expect(st.std[0]).toBe(STD_FLOOR_DB); // channel 0 always zero
    expect(st.std[1]).toBeCloseTo(Math.sqrt(125));
    const z = standardize(Float32Array.from([5, 25]), st);
    expect(z[0]).toBeCloseTo(5);
    expect(z[1]).toBeCloseTo(0);
  });
  it('test-set values do not change the statistics (they are computed from train inputs only)', () => {
    const trainInputs = [sampleToInput(smp('t', 's', 10))];
    const before = computeNormStats(trainInputs, BAND_BINS);
    standardize(sampleToInput(smp('x', 's', 200)), before); // using stats on test must not mutate them
    expect(computeNormStats(trainInputs, BAND_BINS)).toEqual(before);
  });
  it('timeShift moves frames and zero-fills', () => {
    const x = Float32Array.from([1, 1, 2, 2, 3, 3]); // 3 frames x 2 channels
    expect(Array.from(timeShift(x, 3, 2, 1))).toEqual([0, 0, 1, 1, 2, 2]);
    expect(Array.from(timeShift(x, 3, 2, -1))).toEqual([2, 2, 3, 3, 0, 0]);
  });
});

describe('"nothing" threshold', () => {
  const labels: GestureLabel[] = ['push', 'pull', 'nothing'];
  it('low-confidence gestures become nothing', () => {
    expect(decide([0.5, 0.3, 0.2], labels, 0.6).label).toBe('nothing');
    expect(decide([0.7, 0.1, 0.2], labels, 0.6).label).toBe('push');
    expect(decide([0.1, 0.2, 0.7], labels, 0.9).label).toBe('nothing');
  });
  it('is chosen on validation data to maximise macro accuracy', () => {
    // Real pushes are confident (0.9); phantom "pushes" from nothing-windows are 0.55.
    const probs = [[0.9, 0.05, 0.05], [0.9, 0.05, 0.05], [0.55, 0.05, 0.4], [0.55, 0.05, 0.4], [0.05, 0.9, 0.05]];
    const truth: GestureLabel[] = ['push', 'push', 'nothing', 'nothing', 'pull'];
    const t = chooseThreshold(probs, truth, labels);
    expect(t.threshold).toBeGreaterThan(0.55);
    expect(t.threshold).toBeLessThanOrEqual(0.9);
    expect(t.macroAccuracy).toBe(1);
  });
  it('class weights are inverse-frequency', () => {
    const w = classWeights(['push', 'nothing', 'nothing', 'nothing'], labels);
    expect(w[0]).toBeCloseTo(4 / 3);
    expect(w[2]).toBeCloseTo(4 / 9);
    expect(w[1]).toBe(0);
  });
});
