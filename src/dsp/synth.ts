/**
 * Synthetic audio for tests (and anyone curious): carriers, Doppler-shifted
 * echoes and noise, generated deterministically from a seed.
 *
 * Nothing here is "real" data. Any result computed from these signals is a
 * synthetic result and must be labelled as such.
 */

import { Framer, SpectrumAnalyzer } from './fft';

/** Small fast seeded PRNG (mulberry32) so tests are reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal samples (Box-Muller) from a uniform PRNG. */
export function gaussian(rng: () => number): () => number {
  return () => {
    const u = Math.max(rng(), 1e-12);
    const v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
}

export interface ToneSpec {
  freq: number;
  amp: number;
  phase?: number;
}

export interface EchoSpec {
  /** Carrier the echo comes from. */
  f0: number;
  /** Peak echo amplitude (same units as the tone amplitude). */
  amp: number;
  /** Doppler shift in Hz: a constant, or a function of time in seconds. */
  shiftHz: number | ((t: number) => number);
  /** Amplitude envelope 0..1 over time (default: always 1). */
  envelope?: (t: number) => number;
}

export interface SynthOptions {
  sampleRate: number;
  length: number;
  tones?: ToneSpec[];
  echoes?: EchoSpec[];
  noiseStd?: number;
  seed?: number;
}

/** Generate a mono signal: tones + echoes (with continuous phase) + white Gaussian noise. */
export function synthesize(o: SynthOptions): Float32Array {
  const out = new Float32Array(o.length);
  const sr = o.sampleRate;
  for (const t of o.tones ?? []) {
    const w = (2 * Math.PI * t.freq) / sr;
    const ph = t.phase ?? 0;
    for (let i = 0; i < o.length; i++) out[i] += t.amp * Math.sin(w * i + ph);
  }
  for (const e of o.echoes ?? []) {
    let phase = 0.37; // arbitrary non-zero start phase
    const shift = e.shiftHz;
    for (let i = 0; i < o.length; i++) {
      const t = i / sr;
      const f = e.f0 + (typeof shift === 'number' ? shift : shift(t));
      phase += (2 * Math.PI * f) / sr;
      const env = e.envelope ? e.envelope(t) : 1;
      if (env !== 0) out[i] += e.amp * env * Math.sin(phase);
    }
  }
  if (o.noiseStd && o.noiseStd > 0) {
    const g = gaussian(mulberry32(o.seed ?? 1));
    for (let i = 0; i < o.length; i++) out[i] += o.noiseStd * g();
  }
  return out;
}

/** Run a signal through the same framing + FFT as the live engine; returns one power spectrum per frame. */
export function spectraOf(signal: Float32Array, fftSize: number, hop: number): Float32Array[] {
  const framer = new Framer(fftSize, hop);
  const an = new SpectrumAnalyzer(fftSize);
  const out: Float32Array[] = [];
  framer.push(signal, (frame) => out.push(an.powerSpectrum(frame)));
  return out;
}

/** Smooth 0 -> 1 -> 0 bump between t0 and t1 seconds (raised cosine). */
export function bump(t0: number, t1: number): (t: number) => number {
  return (t: number) => (t <= t0 || t >= t1 ? 0 : 0.5 - 0.5 * Math.cos((2 * Math.PI * (t - t0)) / (t1 - t0)));
}
