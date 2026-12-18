import { describe, expect, it } from 'vitest';
import type { FrameInfo, FrameSource, ToneMode } from '../src/audio/types';
import {
  chooseCarriers, evaluateWaveTest, maxUsableFrequency, measureTone, quickCalibrate, runSweep,
  summarizeStep, sweepFrequencies, type StepResult, type ToneMeasurement,
} from '../src/calibration';
import { SpectrumAnalyzer } from '../src/dsp/fft';
import { synthesize } from '../src/dsp/synth';

const SR = 48000;
const N = 4096;

function toneSpectrum(freq: number, amp: number, noiseStd: number, seed = 1): Float32Array {
  const sig = synthesize({ sampleRate: SR, length: N, tones: amp > 0 ? [{ freq, amp }] : [], noiseStd, seed });
  return new SpectrumAnalyzer(N).powerSpectrum(sig);
}

const step = (freq: number, status: StepResult['status'], snrDb: number | null): StepResult => ({
  freq, status, snrDb, offsetBins: 0, note: '',
});

describe('measureTone (synthetic signals)', () => {
  it('finds a strong tone at the expected bin with high SNR', () => {
    const m = measureTone(toneSpectrum(19500, 0.2, 0.001), 19500, SR, N);
    expect(Math.abs(m.offsetBins)).toBeLessThanOrEqual(0.5);
    expect(m.snrDb).toBeGreaterThan(50);
  });

  it('reports low SNR when the tone is absent (noise only)', () => {
    const m = measureTone(toneSpectrum(19500, 0, 0.001), 19500, SR, N);
    expect(m.snrDb).toBeLessThan(15);
  });
});

describe('summarizeStep', () => {
  const mk = (snrDb: number, offsetBins = 0): ToneMeasurement => ({
    freq: 19000, expectedBin: 1621, peakBin: 1621, offsetBins, peakDb: 0, noiseDb: -snrDb, snrDb,
  });
  it('grades PASS / WEAK / FAIL by median SNR', () => {
    expect(summarizeStep(19000, [mk(40), mk(42), mk(5)], SR).status).toBe('pass');
    expect(summarizeStep(19000, [mk(20), mk(22), mk(21)], SR).status).toBe('weak');
    expect(summarizeStep(19000, [mk(5), mk(8), mk(6)], SR).status).toBe('fail');
  });
  it('fails a tone found far from where it should be', () => {
    expect(summarizeStep(19000, [mk(40, 4), mk(40, 5), mk(40, 4)], SR).status).toBe('fail');
  });
  it('skips frequencies too close to Nyquist (e.g. 21 kHz at 44.1 kHz)', () => {
    expect(maxUsableFrequency(44100)).toBeCloseTo(20947.5);
    expect(summarizeStep(21000, [mk(40)], 44100).status).toBe('skipped');
    expect(summarizeStep(21000, [mk(40)], 48000).status).toBe('pass');
  });
  it('fails when no frames arrived', () => {
    expect(summarizeStep(19000, [], SR).status).toBe('fail');
  });
});

describe('chooseCarriers', () => {
  it('sweeps 17-21 kHz in 500 Hz steps (9 tones)', () => {
    expect(sweepFrequencies()).toEqual([17000, 17500, 18000, 18500, 19000, 19500, 20000, 20500, 21000]);
  });

  it('prefers a passing tone >= 19 kHz even if a lower one is louder', () => {
    const v = chooseCarriers([step(17000, 'pass', 60), step(19000, 'pass', 40), step(20000, 'pass', 45)], SR);
    expect(v.supported).toBe(true);
    expect(v.mono?.freq).toBe(20000);
    expect(v.warnings).toHaveLength(0);
  });

  it('falls back to 18-19 kHz with an audibility warning', () => {
    const v = chooseCarriers([step(18000, 'pass', 35), step(18500, 'pass', 38), step(19000, 'fail', 5)], SR);
    expect(v.mono?.freq).toBe(18500);
    expect(v.warnings.join(' ')).toMatch(/below 19 kHz/);
  });

  it('picks a stereo pair at least 1 kHz apart, lower tone on the left', () => {
    const v = chooseCarriers(
      [step(18000, 'pass', 50), step(18500, 'pass', 45), step(19000, 'pass', 44), step(19500, 'pass', 46), step(20000, 'weak', 20)],
      SR,
    );
    expect(v.stereo).not.toBeNull();
    expect(v.stereo!.right - v.stereo!.left).toBeGreaterThanOrEqual(1000);
    expect(v.stereo!.left).toBeLessThan(v.stereo!.right);
    // The pair maximises the weaker tone's SNR: 18000 (50) + 19500 (46) -> min 46.
    expect(v.stereo).toMatchObject({ left: 18000, right: 19500 });
  });

  it('reports unsupported hardware with reasons when nothing passes', () => {
    const v = chooseCarriers([step(17000, 'fail', 3), step(18000, 'fail', 2), step(21000, 'skipped', null)], SR);
    expect(v.supported).toBe(false);
    expect(v.mono).toBeNull();
    expect(v.reasons.join(' ')).toMatch(/headphones/);
  });

  it('mentions weak frequencies and volume when only WEAK results exist', () => {
    const v = chooseCarriers([step(19000, 'weak', 20)], SR);
    expect(v.supported).toBe(false);
    expect(v.reasons.join(' ')).toMatch(/volume up/);
  });
});

describe('evaluateWaveTest', () => {
  it('passes when motion appears only during the wave phase', () => {
    const r = evaluateWaveTest(Array(100).fill(0), [...Array(50).fill(30), ...Array(50).fill(0)], 6);
    expect(r.pass).toBe(true);
    expect(r.waveMovingFraction).toBeCloseTo(0.5);
  });
  it('fails when waving is not detected', () => {
    expect(evaluateWaveTest(Array(100).fill(0), [...Array(5).fill(30), ...Array(95).fill(0)], 6).pass).toBe(false);
  });
  it('fails (with a "too much motion" message) when the still phase is busy too', () => {
    const r = evaluateWaveTest(Array(100).fill(30), Array(100).fill(30), 6);
    expect(r.pass).toBe(false);
    expect(r.message).toMatch(/still/);
  });
});

/** A fake laptop whose speaker+mic chain passes tones up to `cutoff` Hz and loses everything above it. */
class FakeLaptop implements FrameSource {
  readonly sampleRate = SR;
  readonly fftSize = N;
  readonly hop = 1024;
  private listeners = new Set<(f: FrameInfo) => void>();
  private spectra: Float32Array[] = [];
  private timer: ReturnType<typeof setInterval>;
  private n = 0;
  constructor(private cutoff: number) {
    this.timer = setInterval(() => this.emit(), 4);
  }
  addFrameListener(fn: (f: FrameInfo) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  setTones(_mode: ToneMode, freqs: number[], gains: [number, number] = [1, 1]) {
    // For the stereo check: a channel with gain 0 produces nothing.
    const tones = freqs
      .map((f, i) => ({ freq: f, amp: (f <= this.cutoff ? 0.2 : 0) * (freqs.length > 1 ? gains[i] : 1) }))
      .filter((t) => t.amp > 0);
    const an = new SpectrumAnalyzer(N);
    this.spectra = [1, 2, 3].map((seed) => an.powerSpectrum(synthesize({ sampleRate: SR, length: N, tones, noiseStd: 0.001, seed })));
  }
  private emit() {
    if (!this.spectra.length) return;
    const power = this.spectra[this.n++ % this.spectra.length];
    const info: FrameInfo = { power, endSample: 0, audioTimeMs: 0, wallTimeMs: 0, processedAtMs: 0, sampleRate: SR, fftSize: N, hop: 1024 };
    this.listeners.forEach((fn) => fn(info));
  }
  close() {
    clearInterval(this.timer);
  }
}

describe('runSweep + quickCalibrate on a fake laptop (synthetic)', () => {
  it('passes tones below the hardware cutoff and fails those above, then picks the best', async () => {
    const laptop = new FakeLaptop(19600);
    try {
      const steps = await runSweep(laptop, [18500, 19000, 19500, 20000, 20500], { stepMs: 60, settleMs: 10 });
      expect(steps.map((s) => s.status)).toEqual(['pass', 'pass', 'pass', 'fail', 'fail']);
      const v = chooseCarriers(steps, SR);
      expect(v.supported).toBe(true);
      expect([19000, 19500]).toContain(v.mono!.freq);
    } finally {
      laptop.close();
    }
  });

  it('quickCalibrate reports a working stereo pair with both channels OK', async () => {
    const laptop = new FakeLaptop(21000);
    try {
      const v = await quickCalibrate(laptop, { freqs: [18500, 19500, 20500], stepMs: 50, settleMs: 10 });
      expect(v.supported).toBe(true);
      expect(v.stereo).not.toBeNull();
      expect(v.channels?.leftOk && v.channels?.rightOk).toBe(true);
    } finally {
      laptop.close();
    }
  });

  it('declares unsupported hardware when no tone gets through', async () => {
    const laptop = new FakeLaptop(10000);
    try {
      const v = await quickCalibrate(laptop, { freqs: [18000, 19000, 20000], stepMs: 50, settleMs: 10 });
      expect(v.supported).toBe(false);
      expect(v.reasons.length).toBeGreaterThan(0);
    } finally {
      laptop.close();
    }
  });
});
