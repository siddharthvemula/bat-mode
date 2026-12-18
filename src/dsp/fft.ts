/**
 * A small, dependency-free FFT and the helpers around it.
 *
 * Why write our own instead of using the browser's AnalyserNode?
 *  - It is a pure function of its input, so we can unit test it with synthetic
 *    signals in Node (no browser needed).
 *  - We control the window, the overlap and the normalisation exactly.
 * At 48 kHz with a 4096-point FFT every ~21 ms this costs well under a
 * millisecond per frame in modern JavaScript engines.
 */

export function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

/**
 * Periodic Hann window. "Periodic" (dividing by n, not n-1) is the standard
 * choice for spectral analysis with overlapping frames. Windowing tapers the
 * frame edges so a strong tone does not smear across the whole spectrum
 * ("spectral leakage"), which matters because the direct speaker-to-mic tone
 * is far louder than the hand's echo next to it.
 */
export function hannWindow(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/** Iterative in-place radix-2 Cooley-Tukey FFT with precomputed tables. */
export class FFT {
  readonly size: number;
  private readonly rev: Uint32Array;
  private readonly cosT: Float64Array;
  private readonly sinT: Float64Array;

  constructor(size: number) {
    if (!isPowerOfTwo(size) || size < 2) throw new Error(`FFT size must be a power of two >= 2, got ${size}`);
    this.size = size;
    const bits = Math.log2(size);
    this.rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cosT = new Float64Array(size / 2);
    this.sinT = new Float64Array(size / 2);
    for (let k = 0; k < size / 2; k++) {
      this.cosT[k] = Math.cos((2 * Math.PI * k) / size);
      this.sinT[k] = Math.sin((2 * Math.PI * k) / size);
    }
  }

  /** Forward transform, in place. `re` and `im` must both have length `size`. */
  transform(re: Float64Array, im: Float64Array): void {
    const n = this.size;
    if (re.length !== n || im.length !== n) throw new Error('FFT input length mismatch');
    // 1) Reorder into bit-reversed order so the butterflies can work in place.
    for (let i = 0; i < n; i++) {
      const j = this.rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    // 2) Combine pairs, then pairs of pairs, ... (log2(n) stages).
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let start = 0; start < n; start += len) {
        for (let j = 0; j < half; j++) {
          const k = j * step;
          const wr = this.cosT[k];
          const wi = -this.sinT[k]; // e^{-i 2 pi k / n}
          const a = start + j;
          const b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
      }
    }
  }
}

/**
 * Turns frames of real-valued audio into power spectra (bins 0..N/2).
 *
 * Normalisation: a sine of amplitude A centred on a bin comes out with power A^2
 * at that bin. Absolute scale only matters for display; all the detection logic
 * works with ratios (dB differences), so it does not depend on volume.
 */
export class SpectrumAnalyzer {
  readonly fftSize: number;
  private readonly fft: FFT;
  private readonly window: Float32Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly norm: number;

  constructor(fftSize: number) {
    this.fftSize = fftSize;
    this.fft = new FFT(fftSize);
    this.window = hannWindow(fftSize);
    this.re = new Float64Array(fftSize);
    this.im = new Float64Array(fftSize);
    let sum = 0;
    for (let i = 0; i < fftSize; i++) sum += this.window[i];
    this.norm = 2 / sum; // magnitude scale so a bin-centred sine of amplitude A reads A
  }

  /** Number of output bins (DC through Nyquist inclusive). */
  get binCount(): number {
    return this.fftSize / 2 + 1;
  }

  powerSpectrum(frame: ArrayLike<number>, out?: Float32Array): Float32Array {
    const n = this.fftSize;
    if (frame.length !== n) throw new Error(`frame length ${frame.length} != fftSize ${n}`);
    for (let i = 0; i < n; i++) {
      this.re[i] = frame[i] * this.window[i];
      this.im[i] = 0;
    }
    this.fft.transform(this.re, this.im);
    const result = out ?? new Float32Array(this.binCount);
    const s = this.norm * this.norm;
    for (let k = 0; k < this.binCount; k++) {
      result[k] = (this.re[k] * this.re[k] + this.im[k] * this.im[k]) * s;
    }
    return result;
  }
}

/** Power -> decibels, with a floor so silence does not become -Infinity. */
export function powerToDb(p: number): number {
  return 10 * Math.log10(p + 1e-20);
}

/**
 * Cuts a continuous stream of samples into overlapping frames.
 * With frameSize 4096 and hop 1024, a new frame is emitted every 1024 samples
 * (~21 ms at 48 kHz) and consecutive frames overlap by 75%. Overlap gives fast
 * updates without shrinking the FFT (which would blur frequency resolution).
 */
export class Framer {
  readonly frameSize: number;
  readonly hop: number;
  private readonly buf: Float32Array;
  private filled = 0;
  private total = 0;

  constructor(frameSize: number, hop: number) {
    if (hop <= 0 || hop > frameSize) throw new Error('hop must be in (0, frameSize]');
    this.frameSize = frameSize;
    this.hop = hop;
    this.buf = new Float32Array(frameSize);
  }

  /**
   * Feed samples; `onFrame` is called for every completed frame with the frame
   * and the absolute index (1-based count) of its last sample. The frame array
   * is reused, so copy it if you need to keep it.
   */
  push(input: Float32Array, onFrame: (frame: Float32Array, endSample: number) => void): void {
    let offset = 0;
    while (offset < input.length) {
      const take = Math.min(this.frameSize - this.filled, input.length - offset);
      this.buf.set(input.subarray(offset, offset + take), this.filled);
      this.filled += take;
      this.total += take;
      offset += take;
      if (this.filled === this.frameSize) {
        onFrame(this.buf, this.total);
        this.buf.copyWithin(0, this.hop);
        this.filled = this.frameSize - this.hop;
      }
    }
  }

  reset(): void {
    this.filled = 0;
    this.total = 0;
    this.buf.fill(0);
  }
}
