import { describe, expect, it } from 'vitest';
import { FFT, Framer, SpectrumAnalyzer, hannWindow, isPowerOfTwo, powerToDb } from '../src/dsp/fft';

/** Slow O(n^2) DFT used as ground truth. */
function naiveDft(x: number[]): { re: number[]; im: number[] } {
  const n = x.length;
  const re: number[] = [];
  const im: number[] = [];
  for (let k = 0; k < n; k++) {
    let sr = 0;
    let si = 0;
    for (let t = 0; t < n; t++) {
      const a = (-2 * Math.PI * k * t) / n;
      sr += x[t] * Math.cos(a);
      si += x[t] * Math.sin(a);
    }
    re.push(sr);
    im.push(si);
  }
  return { re, im };
}

describe('FFT', () => {
  it('rejects sizes that are not powers of two', () => {
    expect(isPowerOfTwo(4096)).toBe(true);
    expect(isPowerOfTwo(3000)).toBe(false);
    expect(() => new FFT(1000)).toThrow();
  });

  it('matches a naive DFT on random data', () => {
    const n = 64;
    const x = Array.from({ length: n }, (_, i) => Math.sin(i * 1.7) + 0.3 * Math.cos(i * 0.2) + (i % 5) * 0.1);
    const re = Float64Array.from(x);
    const im = new Float64Array(n);
    new FFT(n).transform(re, im);
    const ref = naiveDft(x);
    for (let k = 0; k < n; k++) {
      expect(re[k]).toBeCloseTo(ref.re[k], 8);
      expect(im[k]).toBeCloseTo(ref.im[k], 8);
    }
  });

  it("satisfies Parseval's theorem (energy is preserved)", () => {
    const n = 256;
    const x = Array.from({ length: n }, (_, i) => Math.sin(i * 0.37) * Math.exp(-i / 200));
    const re = Float64Array.from(x);
    const im = new Float64Array(n);
    new FFT(n).transform(re, im);
    const timeEnergy = x.reduce((s, v) => s + v * v, 0);
    let freqEnergy = 0;
    for (let k = 0; k < n; k++) freqEnergy += re[k] * re[k] + im[k] * im[k];
    expect(freqEnergy / n).toBeCloseTo(timeEnergy, 8);
  });
});

describe('SpectrumAnalyzer', () => {
  it('puts a bin-centred sine at the right bin with power A^2', () => {
    const n = 4096;
    const sr = 48000;
    const bin = 1600; // exactly on a bin
    const f = (bin * sr) / n;
    const A = 0.5;
    const frame = Float32Array.from({ length: n }, (_, t) => A * Math.sin((2 * Math.PI * f * t) / sr));
    const p = new SpectrumAnalyzer(n).powerSpectrum(frame);
    let maxK = 0;
    for (let k = 0; k < p.length; k++) if (p[k] > p[maxK]) maxK = k;
    expect(maxK).toBe(bin);
    expect(p[bin]).toBeCloseTo(A * A, 4);
  });

  it('keeps leakage from a strong tone far below it a few bins away (Hann window)', () => {
    const n = 4096;
    const sr = 48000;
    const f = 20000; // deliberately NOT on a bin centre (bin 1706.67)
    const frame = Float32Array.from({ length: n }, (_, t) => Math.sin((2 * Math.PI * f * t) / sr));
    const p = new SpectrumAnalyzer(n).powerSpectrum(frame);
    const peak = Math.max(p[1706], p[1707]);
    // 10 bins away the window should have suppressed leakage by more than 60 dB.
    expect(powerToDb(p[1717]) - powerToDb(peak)).toBeLessThan(-60);
  });

  it('Hann window is zero at the start and 1 in the middle', () => {
    const w = hannWindow(8);
    expect(w[0]).toBeCloseTo(0, 10);
    expect(w[4]).toBeCloseTo(1, 10);
  });
});

describe('Framer', () => {
  it('emits the first frame after frameSize samples, then one every hop', () => {
    const framer = new Framer(8, 2);
    const ends: number[] = [];
    const firsts: number[] = [];
    // Feed 1..20 in awkward chunk sizes to exercise the buffering.
    const all = Float32Array.from({ length: 20 }, (_, i) => i + 1);
    for (const [a, b] of [[0, 3], [3, 11], [11, 12], [12, 20]]) {
      framer.push(all.subarray(a, b), (frame, end) => {
        ends.push(end);
        firsts.push(frame[0]);
      });
    }
    expect(ends).toEqual([8, 10, 12, 14, 16, 18, 20]);
    // Frame ending at sample 10 starts at sample 3 (values are 1-based here).
    expect(firsts).toEqual([1, 3, 5, 7, 9, 11, 13]);
  });
});
