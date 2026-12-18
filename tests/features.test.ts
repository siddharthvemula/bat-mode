/**
 * Phase 2 core correctness tests, all on SYNTHETIC 48 kHz signals:
 * carrier + weaker Doppler-shifted echo + white noise.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FEATURE_OPTIONS, FeatureExtractor, excessDb, featuresFromExcess, locateCarrierBin, updateReference,
  type CarrierFrame,
} from '../src/dsp/features';
import { SpectrumAnalyzer } from '../src/dsp/fft';
import { SPEED_OF_SOUND, dopplerShiftHz } from '../src/dsp/physics';
import { spectraOf, synthesize } from '../src/dsp/synth';

const SR = 48000;
const N = 4096;
const HOP = 1024;
const BIN_HZ = SR / N; // 11.72 Hz
const F0 = 20000;
const CARRIER_AMP = 0.5;

/**
 * 1 s of carrier+noise (so the reference is learned), then `echoSec` of
 * carrier + echo at a constant shift. Returns per-frame features for frames
 * that lie entirely inside the echo part.
 */
function runConstantEcho(shiftHz: number, opts: { echoDb?: number; noiseStd?: number; echoSec?: number; seed?: number } = {}) {
  const quietSec = 1;
  const echoSec = opts.echoSec ?? 0.5;
  const echoAmp = CARRIER_AMP * Math.pow(10, (opts.echoDb ?? -26) / 20);
  const length = Math.round((quietSec + echoSec) * SR);
  const sig = synthesize({
    sampleRate: SR, length, seed: opts.seed ?? 7, noiseStd: opts.noiseStd ?? 0.001,
    tones: [{ freq: F0, amp: CARRIER_AMP }],
    echoes: [{ f0: F0, amp: echoAmp, shiftHz, envelope: (t) => (t >= quietSec ? 1 : 0) }],
  });
  const fx = new FeatureExtractor(SR, N, [F0]);
  const out: CarrierFrame[] = [];
  spectraOf(sig, N, HOP).forEach((p, i) => {
    const frame = fx.process(p)[0];
    const startSample = i * HOP;
    if (startSample >= quietSec * SR) out.push(frame); // frame fully inside the echo
  });
  return out;
}

describe('Doppler shift estimation (synthetic)', () => {
  const shifts = [47, 58.3, 100, 175];
  for (const s of shifts) {
    for (const sign of [1, -1]) {
      const shift = s * sign;
      it(`estimates a ${shift > 0 ? '+' : ''}${shift} Hz echo within +-1 bin, with the right sign`, () => {
        const frames = runConstantEcho(shift);
        expect(frames.length).toBeGreaterThan(3);
        const truthBins = shift / BIN_HZ;
        for (const f of frames) {
          expect(f.features.moving).toBe(true);
          expect(Math.abs(f.features.shiftBins - truthBins)).toBeLessThanOrEqual(1);
          expect(Math.sign(f.features.shiftBins)).toBe(sign);
          // Approaching echo -> right shoulder dominates, receding -> left shoulder.
          if (sign > 0) expect(f.features.rightScore).toBeGreaterThan(f.features.leftScore);
          else expect(f.features.leftScore).toBeGreaterThan(f.features.rightScore);
        }
      });
    }
  }

  it('velocity estimate matches v = delta_f * c / (2 * f0) within one bin (~0.1 m/s at 20 kHz)', () => {
    const tolerance = (BIN_HZ * SPEED_OF_SOUND) / (2 * F0); // 0.1005 m/s
    for (const v of [0.4, 0.5, 1.0, -0.5, -1.2]) {
      const frames = runConstantEcho(dopplerShiftHz(v, F0));
      for (const f of frames) expect(Math.abs(f.features.velocity - v)).toBeLessThanOrEqual(tolerance);
    }
  });

  it('reports no motion on carrier + noise only (3 s, no echo)', () => {
    const sig = synthesize({ sampleRate: SR, length: 3 * SR, seed: 11, noiseStd: 0.001, tones: [{ freq: F0, amp: CARRIER_AMP }] });
    const fx = new FeatureExtractor(SR, N, [F0]);
    let checked = 0;
    for (const p of spectraOf(sig, N, HOP)) {
      const f = fx.process(p)[0];
      if (!fx.ready) continue;
      checked++;
      expect(f.features.moving).toBe(false);
      expect(f.features.shiftBins).toBe(0);
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('also stays quiet with 10x more noise', () => {
    const sig = synthesize({ sampleRate: SR, length: 3 * SR, seed: 12, noiseStd: 0.01, tones: [{ freq: F0, amp: CARRIER_AMP }] });
    const fx = new FeatureExtractor(SR, N, [F0]);
    const moving = spectraOf(sig, N, HOP).map((p) => fx.process(p)[0]).filter((f) => f.features.moving);
    expect(moving).toHaveLength(0);
  });

  it('detects a weak echo (-40 dB below the carrier) thanks to the reference spectrum', () => {
    const frames = runConstantEcho(100, { echoDb: -40 });
    const detected = frames.filter((f) => f.features.moving && Math.abs(f.features.shiftBins - 100 / BIN_HZ) <= 1);
    expect(detected.length).toBe(frames.length);
  });

  it('detects a -30 dB echo in a noisier signal', () => {
    const frames = runConstantEcho(-80, { echoDb: -30, noiseStd: 0.01 });
    const detected = frames.filter((f) => f.features.moving && f.features.shiftBins < 0);
    expect(detected.length).toBe(frames.length);
  });

  it('does not absorb a long gesture into the reference (still detected after 1.5 s)', () => {
    const frames = runConstantEcho(90, { echoSec: 1.5 });
    const first = frames[0].features.score;
    const last = frames[frames.length - 1].features.score;
    expect(frames[frames.length - 1].features.moving).toBe(true);
    expect(last).toBeGreaterThan(0.5 * first);
  });

  it('works with FFT size 2048 too (bin width 23.4 Hz)', () => {
    const shift = 117; // ~5 bins at 2048
    const sig = synthesize({
      sampleRate: SR, length: Math.round(1.5 * SR), seed: 3, noiseStd: 0.001,
      tones: [{ freq: F0, amp: CARRIER_AMP }],
      echoes: [{ f0: F0, amp: CARRIER_AMP * 0.05, shiftHz: shift, envelope: (t) => (t >= 1 ? 1 : 0) }],
    });
    const fx = new FeatureExtractor(SR, 2048, [F0]);
    const frames = spectraOf(sig, 2048, 512).map((p) => fx.process(p)[0]);
    const tail = frames.slice(-10);
    for (const f of tail) expect(Math.abs(f.features.shiftBins - shift / (SR / 2048))).toBeLessThanOrEqual(1);
  });
});

describe('feature building blocks', () => {
  it('locateCarrierBin finds a carrier that is a bin away from where it was expected', () => {
    const p = new Float32Array(100);
    p[51] = 10;
    p[49] = 3;
    expect(locateCarrierBin(p, 50, 2)).toBe(51);
    expect(locateCarrierBin(p, 50, 0)).toBe(50);
  });

  it('featuresFromExcess: scores, extents and sign from a hand-made excess band', () => {
    // 2*20+1 bins, centre index 20. Put 20 dB at +5 bins and 14 dB at +6 bins (approaching).
    const ex = new Float32Array(41);
    ex[25] = 20;
    ex[26] = 14;
    ex[21] = 30; // inside the guard: must be ignored
    const f = featuresFromExcess(ex, { binHz: BIN_HZ, f0: F0, thresholdDb: 10, guard: 2, minScore: 6 });
    expect(f.rightScore).toBeCloseTo(10 + 4);
    expect(f.leftScore).toBe(0);
    expect(f.rightExtent).toBe(6);
    expect(f.moving).toBe(true);
    expect(f.shiftBins).toBeGreaterThan(5);
    expect(f.shiftBins).toBeLessThan(5.5);
    expect(f.velocity).toBeGreaterThan(0);
  });

  it('featuresFromExcess: nothing above threshold -> zero shift, not moving', () => {
    const ex = new Float32Array(41).fill(9);
    const f = featuresFromExcess(ex, { binHz: BIN_HZ, f0: F0, thresholdDb: 10, guard: 2, minScore: 6 });
    expect(f.moving).toBe(false);
    expect(f.shiftBins).toBe(0);
    expect(f.score).toBe(0);
  });

  it('updateReference: background bins track quickly, outlier bins barely move', () => {
    const ref = new Float32Array([1, 1]);
    const band = new Float32Array([2, 1000]); // bin 0: +3 dB (background), bin 1: +30 dB (motion)
    const next = updateReference(ref, band, 0.5, 0.01, 10);
    expect(next[0]).toBeCloseTo(1.5);
    expect(10 * Math.log10(next[1])).toBeLessThan(0.5); // moved by less than 0.5 dB
  });

  it('excessDb clips negative values to zero', () => {
    const ex = excessDb(new Float32Array([1, 10, 0.1]), new Float32Array([1, 1, 1]));
    expect(Array.from(ex)).toEqual([0, 10, 0]);
  });

  it('FeatureExtractor reports the carrier SNR', () => {
    const sig = synthesize({ sampleRate: SR, length: N, seed: 1, noiseStd: 0.001, tones: [{ freq: F0, amp: CARRIER_AMP }] });
    const fx = new FeatureExtractor(SR, N, [F0]);
    const [c] = fx.process(new SpectrumAnalyzer(N).powerSpectrum(sig));
    expect(c.snrDb).toBeGreaterThan(60);
    expect(c.band).toHaveLength(2 * DEFAULT_FEATURE_OPTIONS.halfWidth + 1);
  });
});
