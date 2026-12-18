import { describe, expect, it } from 'vitest';
import {
  BAND_BINS, QUANT_STEP_DB, WINDOW_FRAMES, base64ToBytes, bytesToBase64, countByLabel, decodeSample, emptyDataset,
  groupKey, makeSchedule, mergeDatasets, quantizeWindow, sliceWindow, validateDataset,
  type Dataset, type Sample, type SessionMeta,
} from '../src/data/dataset';
import { bump, synthesize } from '../src/dsp/synth';
import { analyzeSignal } from '../src/gestures/offline';
import { classifySampleWithRules, cutTrialWindow, type StreamFrame } from '../src/gestures/windows';

const session = (id: string, over: Partial<SessionMeta> = {}): SessionMeta => ({
  id, personId: 'P01', laptop: 'MacBook Air M2', room: 'Dorm', distanceCm: 25, mode: 'mono', carriers: [20000],
  sampleRate: 48000, fftSize: 4096, hop: 1024, volume: 0.2, startedAt: '2026-01-01T00:00:00Z', notes: '', userAgent: 'test',
  featureOptions: { halfWidth: 20, guard: 2, thresholdDb: 10, minScore: 6 }, discarded: 0, nothingMinutes: {}, ...over,
});

function sampleFrom(window: Float32Array[][], over: Partial<Sample> = {}): Sample {
  return {
    id: Math.random().toString(36).slice(2), sessionId: 's1', label: 'push', source: 'episode', t: 0,
    frames: window.length, carriers: window[0].length, bins: BAND_BINS, data: bytesToBase64(quantizeWindow(window)), ...over,
  };
}

describe('quantisation and encoding', () => {
  it('round-trips a window within half a quantisation step, clipping to 0..51 dB', () => {
    const win = Array.from({ length: WINDOW_FRAMES }, (_, f) => [Float32Array.from({ length: BAND_BINS }, (_, b) => ((f * 7 + b * 3) % 60) * 0.9)]);
    const s = sampleFrom(win);
    const back = decodeSample(s);
    for (let f = 0; f < WINDOW_FRAMES; f++) {
      for (let b = 0; b < BAND_BINS; b++) {
        const want = Math.min(255 * QUANT_STEP_DB, win[f][0][b]);
        expect(Math.abs(back[f][0][b] - want)).toBeLessThanOrEqual(QUANT_STEP_DB / 2 + 1e-6);
      }
    }
  });
  it('base64 handles every byte value and large arrays', () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => i % 256);
    expect(Array.from(base64ToBytes(bytesToBase64(bytes)))).toEqual(Array.from(bytes));
  });
  it('a mono sample stays small (~2.2 KB as base64)', () => {
    const win = sliceWindow([], -1);
    expect(sampleFrom(win).data.length).toBeLessThan(2300);
  });
  it('sliceWindow zero-pads before the start of the stream', () => {
    const ex = Array.from({ length: 5 }, (_, i) => [new Float32Array(BAND_BINS).fill(i + 1)]);
    const w = sliceWindow(ex, 4, 8);
    expect(w).toHaveLength(8);
    expect(w.map((f) => f[0][0])).toEqual([0, 0, 0, 1, 2, 3, 4, 5]);
  });
});

describe('collection schedule', () => {
  const classes = ['push', 'pull', 'double_tap', 'nothing'];
  it('has exactly perClass of each class, interleaved in blocks', () => {
    const s = makeSchedule(classes, 10, 42);
    expect(s).toHaveLength(40);
    for (const c of classes) expect(s.filter((x) => x === c)).toHaveLength(10);
    // Each consecutive block of 4 contains every class once.
    for (let b = 0; b < 10; b++) expect(new Set(s.slice(b * 4, b * 4 + 4)).size).toBe(4);
  });
  it('never repeats the same class back to back and is reproducible from the seed', () => {
    const s = makeSchedule(classes, 30, 7);
    for (let i = 1; i < s.length; i++) expect(s[i]).not.toBe(s[i - 1]);
    expect(makeSchedule(classes, 30, 7)).toEqual(s);
    expect(makeSchedule(classes, 30, 8)).not.toEqual(s);
  });
});

describe('dataset validation and merging', () => {
  const win = sliceWindow([], -1);
  const ds = (): Dataset => ({ ...emptyDataset(), sessions: [session('s1')], samples: [sampleFrom(win, { id: 'a' }), sampleFrom(win, { id: 'b', label: 'pull' })] });

  it('accepts a well-formed dataset and rejects broken ones', () => {
    expect(validateDataset(ds()).ok).toBe(true);
    expect(validateDataset({ format: 'other' }).ok).toBe(false);
    const orphan = ds();
    orphan.samples[0].sessionId = 'missing';
    expect(validateDataset(orphan).ok).toBe(false);
    const truncated = ds();
    truncated.samples[0].data = truncated.samples[0].data.slice(0, 100);
    expect(validateDataset(truncated).ok).toBe(false);
  });
  it('merges files without duplicating samples', () => {
    const { dataset, duplicates } = mergeDatasets(ds(), ds());
    expect(dataset.samples).toHaveLength(2);
    expect(dataset.sessions).toHaveLength(1);
    expect(duplicates).toBe(2);
    expect(countByLabel(dataset.samples)).toEqual({ push: 1, pull: 1 });
  });
  it('groupKey ignores case and extra spaces (same person+laptop+room = same group)', () => {
    expect(groupKey(session('a', { personId: ' p01 ', laptop: 'MacBook  Air M2', room: 'DORM' }))).toBe(groupKey(session('b')));
    expect(groupKey(session('a', { room: 'Library' }))).not.toBe(groupKey(session('b')));
  });
});

describe('window cutting + rule baseline on stored samples (synthetic audio)', () => {
  const SR = 48000;
  const F0 = 20000;
  function trial(shiftPeak: number | null): StreamFrame[] {
    const echoes = shiftPeak === null ? [] : [{
      f0: F0, amp: 0.025,
      shiftHz: (t: number) => (t <= 1.2 || t >= 1.55 ? 0 : shiftPeak * Math.sin((Math.PI * (t - 1.2)) / 0.35)),
      envelope: (t: number) => Math.sqrt(bump(1.2, 1.55)(t)),
    }];
    const sig = synthesize({ sampleRate: SR, length: Math.round(2.4 * SR), noiseStd: 0.002, seed: 4, tones: [{ freq: F0, amp: 0.5 }], echoes });
    const r = analyzeSignal(sig, { sampleRate: SR, fftSize: 4096, hop: 1024, carriers: [F0] });
    return r.frames.map((cf, i) => ({ tMs: r.detectorFrames[i].tMs, excess: cf.map((c) => c.excess), features: cf.map((c) => c.features) }));
  }
  const ctx = { binHz: SR / 4096, carriers: [F0] };

  it('a push becomes an "episode" window that ends just after the motion, and the rules still say push after encoding', () => {
    const frames = trial(100);
    const cut = cutTrialWindow(frames);
    expect(cut.source).toBe('episode');
    expect(cut.window).toHaveLength(WINDOW_FRAMES);
    // Window ends about 100 ms (5 frames) after the last motion frame.
    const lastMoving = frames.map((f) => f.features[0].moving).lastIndexOf(true);
    expect(cut.endIndex - lastMoving).toBeGreaterThanOrEqual(4);
    expect(cut.endIndex - lastMoving).toBeLessThanOrEqual(6);
    expect(classifySampleWithRules(sampleFrom(cut.window, { label: 'push' }), ctx).label).toBe('push');
  });
  it('a pull round-trips as pull', () => {
    const cut = cutTrialWindow(trial(-100));
    expect(classifySampleWithRules(sampleFrom(cut.window, { label: 'pull' }), ctx).label).toBe('pull');
  });
  it('no motion -> a "no_episode" window, which the baseline (and any detector) reports as nothing', () => {
    const cut = cutTrialWindow(trial(null));
    expect(cut.source).toBe('no_episode');
    const s = sampleFrom(cut.window, { label: 'nothing', source: 'no_episode' });
    expect(classifySampleWithRules(s, ctx).label).toBe('nothing');
  });
});
