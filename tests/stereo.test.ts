/**
 * Phase 4: stereo two-tone mode on SYNTHETIC signals.
 * Left speaker = lower tone (carrier index 0), right speaker = higher tone (index 1).
 */
import { describe, expect, it } from 'vitest';
import { synthesize, type EchoSpec } from '../src/dsp/synth';
import { analyzeSignal } from '../src/gestures/offline';

const SR = 48000;

/** A hand sweeping past one speaker between t0 and t1: approaches it, then moves away. */
function pass(f0: number, t0: number, t1: number, peakHz = 90, amp = 0.025): EchoSpec {
  return {
    f0, amp,
    shiftHz: (t) => (t <= t0 || t >= t1 ? 0 : peakHz * Math.cos((Math.PI * (t - t0)) / (t1 - t0))),
    envelope: (t) => (t <= t0 || t >= t1 ? 0 : Math.sin((Math.PI * (t - t0)) / (t1 - t0)) ** 0.5),
  };
}

function run(pair: [number, number], echoes: EchoSpec[], o: { fftSize?: number; hop?: number; seed?: number; noiseStd?: number } = {}) {
  const sig = synthesize({
    sampleRate: SR, length: Math.round(2.5 * SR), noiseStd: o.noiseStd ?? 0.002, seed: o.seed ?? 21,
    tones: [{ freq: pair[0], amp: 0.35 }, { freq: pair[1], amp: 0.35 }], echoes,
  });
  return analyzeSignal(sig, { sampleRate: SR, fftSize: o.fftSize ?? 4096, hop: o.hop ?? 1024, carriers: pair });
}

describe('stereo swipes across speeds, pairs and seeds (synthetic)', () => {
  const pairs: [number, number][] = [[18500, 20000], [19000, 20500], [17500, 19500]];
  for (const pair of pairs) {
    for (const lag of [0.1, 0.2, 0.3]) {
      it(`${pair[0]}/${pair[1]} Hz, ${lag * 1000} ms between speakers: left-to-right = swipe right, right-to-left = swipe left`, () => {
        const right = run(pair, [pass(pair[0], 1.0, 1.3), pass(pair[1], 1.0 + lag, 1.3 + lag)]);
        expect(right.events.map((e) => e.label)).toEqual(['swipe_right']);
        const left = run(pair, [pass(pair[1], 1.0, 1.3), pass(pair[0], 1.0 + lag, 1.3 + lag)]);
        expect(left.events.map((e) => e.label)).toEqual(['swipe_left']);
      });
    }
  }

  // FFT 2048 has 23.4 Hz bins, so the +-2-bin guard hides shifts below ~60 Hz (~0.55 m/s). A slow swipe
  // spends >100 ms in that dead zone while passing each speaker and gets split into two episodes, so
  // 2048 only suits fast swipes. That trade-off is why 4096 is the default (see DECISIONS.md).
  it('works with FFT 2048 / hop 512 for fast swipes (peak shift 220 Hz, ~2 m/s)', () => {
    const r = run([18500, 20000], [pass(18500, 1.0, 1.25, 220), pass(20000, 1.2, 1.45, 220)], { fftSize: 2048, hop: 512 });
    expect(r.events.map((e) => e.label)).toEqual(['swipe_right']);
  });

  it('one speaker heard much more weakly (off-centre hand) still gives the right direction', () => {
    const r = run([18500, 20000], [pass(18500, 1.0, 1.3, 90, 0.03), pass(20000, 1.2, 1.5, 90, 0.008)]);
    expect(r.events.map((e) => e.label)).toEqual(['swipe_right']);
  });

  it('motion on only one speaker (no crossing) is not a swipe', () => {
    const r = run([18500, 20000], [pass(18500, 1.0, 1.3)]);
    expect(r.events.every((e) => !e.label.startsWith('swipe'))).toBe(true);
  });

  it('two tones + noise only: no gestures at all', () => {
    expect(run([18500, 20000], [], { seed: 99 }).events).toHaveLength(0);
  });

  it('a double tap toward both speakers at once is still a double tap in stereo mode', () => {
    const t0 = 1.0;
    const D = 0.6;
    const tap = (f0: number): EchoSpec => ({
      f0, amp: 0.025,
      shiftHz: (t) => (t <= t0 || t >= t0 + D ? 0 : 110 * Math.sin((2 * Math.PI * 2 * (t - t0)) / D)),
      envelope: (t) => (t <= t0 || t >= t0 + D ? 0 : 1),
    });
    expect(run([18500, 20000], [tap(18500), tap(20000)]).events.map((e) => e.label)).toEqual(['double_tap']);
  });
});
