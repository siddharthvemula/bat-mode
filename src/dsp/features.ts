/**
 * Turning a power spectrum into "is something moving, which way, how fast?".
 *
 * The picture to keep in mind (one carrier):
 *
 *        power
 *          |            ▲  <- huge peak at f0: direct speaker->mic path + static echoes
 *          |           ███
 *          |   left   █████   right
 *          |  shoulder██████ shoulder
 *          +--------------------------- frequency
 *              (receding)  f0  (approaching)
 *
 * A moving hand adds energy in a "shoulder" beside the peak. Instead of
 * comparing against a fixed threshold, we compare every bin with a slowly
 * updated "reference" spectrum of the room when nothing moves. That cancels
 * out window leakage and static reflections automatically; what remains
 * ("excess") is motion.
 *
 * Everything here is pure (no browser APIs) so it can be tested with synthetic
 * signals.
 */

import { velocityFromShift } from './physics';

export interface FeatureOptions {
  /** Bins kept on each side of the carrier (band length = 2 * halfWidth + 1). */
  halfWidth: number;
  /** Bins on each side of the carrier ignored when looking for motion (the carrier's own main lobe). */
  guard: number;
  /** How far (bins) to search around the expected carrier bin for the actual peak. */
  searchRadius: number;
  /** A bin counts as "moving" when it is this many dB above the reference. */
  thresholdDb: number;
  /** Motion score (dB x bins above threshold) needed to call a frame "moving". */
  minScore: number;
  /** Noise floor is the median power in a ring this many bins away from the carrier. */
  noiseInner: number;
  noiseOuter: number;
  /**
   * Reference update rates. Bins that look normal track the room quickly (linear EMA, refAlphaStill).
   * Bins currently above threshold (likely a hand) update very slowly in the log domain (refAlphaMotion),
   * so a gesture is not absorbed into the reference, but a permanent change (laptop moved) still
   * fades in after a couple of seconds.
   */
  refAlphaStill: number;
  refAlphaMotion: number;
  /** Frames used to build the first reference before motion detection is allowed. */
  warmupFrames: number;
}

export const DEFAULT_FEATURE_OPTIONS: FeatureOptions = {
  halfWidth: 20,
  guard: 2,
  searchRadius: 2,
  thresholdDb: 10,
  minScore: 6,
  noiseInner: 30,
  noiseOuter: 60,
  refAlphaStill: 0.05,
  refAlphaMotion: 0.002,
  warmupFrames: 12,
};

/** Per-frame motion description derived from the excess spectrum of one carrier. */
export interface FrameFeatures {
  /** Sum over left-shoulder bins of (excess dB - threshold), for bins above threshold. Receding motion. */
  leftScore: number;
  /** Same for the right shoulder. Approaching motion. */
  rightScore: number;
  /** leftScore + rightScore. */
  score: number;
  /** Signed offset (bins, fractional) of the strongest motion bin; + = approaching. 0 when nothing moves. */
  shiftBins: number;
  shiftHz: number;
  /** Signed hand velocity estimate in m/s (+ = toward the laptop). */
  velocity: number;
  /** Farthest bin offset above threshold on each side ("bandwidth", as in SoundWave). */
  leftExtent: number;
  rightExtent: number;
  /** Whether this frame counts as motion (score >= minScore). */
  moving: boolean;
}

export const ZERO_FEATURES: FrameFeatures = Object.freeze({
  leftScore: 0, rightScore: 0, score: 0, shiftBins: 0, shiftHz: 0, velocity: 0,
  leftExtent: 0, rightExtent: 0, moving: false,
});

/** Index of the strongest bin within +-radius of the expected (fractional) carrier bin. */
export function locateCarrierBin(power: ArrayLike<number>, expectedBin: number, radius: number): number {
  const c = Math.round(expectedBin);
  let best = c;
  for (let k = Math.max(0, c - radius); k <= Math.min(power.length - 1, c + radius); k++) {
    if (power[k] > power[best]) best = k;
  }
  return best;
}

/** Copy of power[center - halfWidth .. center + halfWidth]; out-of-range bins read as 0. */
export function extractBand(power: ArrayLike<number>, centerBin: number, halfWidth: number): Float32Array {
  const band = new Float32Array(2 * halfWidth + 1);
  for (let i = 0; i < band.length; i++) {
    const k = centerBin - halfWidth + i;
    band[i] = k >= 0 && k < power.length ? power[k] : 0;
  }
  return band;
}

export function median(values: ArrayLike<number>): number {
  const a = Array.from(values).sort((x, y) => x - y);
  if (a.length === 0) return 0;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : 0.5 * (a[m - 1] + a[m]);
}

/** Median power in the two rings [inner, outer] bins away from the carrier: a robust noise-floor estimate. */
export function noiseFloor(power: ArrayLike<number>, centerBin: number, inner: number, outer: number): number {
  const vals: number[] = [];
  for (let d = inner; d <= outer; d++) {
    if (centerBin - d >= 0) vals.push(power[centerBin - d]);
    if (centerBin + d < power.length) vals.push(power[centerBin + d]);
  }
  return median(vals);
}

/**
 * Update the "still room" reference spectrum. Returns a new array (pure).
 *
 * Per bin: if the bin is within `thresholdDb` of the reference it is treated as
 * background and averaged in linearly with weight `alphaStill`. If it is above
 * threshold (probably motion) it moves toward the new value only very slowly,
 * and in the log domain so a 30 dB echo can't drag the reference up in a few
 * frames. Pass alphaStill = alphaMotion = alpha and thresholdDb = Infinity for a plain EMA.
 */
export function updateReference(
  ref: Float32Array | null, band: Float32Array, alphaStill: number,
  alphaMotion = alphaStill, thresholdDb = Infinity,
): Float32Array {
  if (!ref) return Float32Array.from(band);
  const out = new Float32Array(band.length);
  const thrLin = Math.pow(10, thresholdDb / 10);
  for (let i = 0; i < band.length; i++) {
    const r = ref[i] > 0 ? ref[i] : 1e-20;
    const p = band[i] > 0 ? band[i] : 1e-20;
    out[i] = p > r * thrLin ? r * Math.pow(p / r, alphaMotion) : (1 - alphaStill) * r + alphaStill * p;
  }
  return out;
}

/** How far (dB) each bin is above the reference, clipped at 0 (we only care about added energy). */
export function excessDb(band: Float32Array, ref: Float32Array): Float32Array {
  const out = new Float32Array(band.length);
  for (let i = 0; i < band.length; i++) {
    const r = ref[i] > 0 ? ref[i] : 1e-20;
    const v = 10 * Math.log10((band[i] + 1e-20) / r);
    out[i] = v > 0 ? v : 0;
  }
  return out;
}

export interface ExcessContext {
  /** Hz per FFT bin. */
  binHz: number;
  /** Carrier frequency (Hz), used to turn a shift into a velocity. */
  f0: number;
  thresholdDb: number;
  guard: number;
  minScore: number;
}

/**
 * The core feature extractor. Works on the excess-dB band only, so the exact
 * same code runs on live audio and on stored training windows (fair comparison
 * between the rule baseline and the learned model).
 */
export function featuresFromExcess(excess: ArrayLike<number>, ctx: ExcessContext): FrameFeatures {
  const center = (excess.length - 1) >> 1;
  const thr = ctx.thresholdDb;
  let leftScore = 0;
  let rightScore = 0;
  let leftExtent = 0;
  let rightExtent = 0;
  let peakOffset = 0;
  let peakVal = -Infinity;
  for (let d = ctx.guard + 1; d <= center; d++) {
    const l = excess[center - d];
    const r = excess[center + d];
    if (l > thr) { leftScore += l - thr; leftExtent = d; }
    if (r > thr) { rightScore += r - thr; rightExtent = d; }
    if (l > peakVal) { peakVal = l; peakOffset = -d; }
    if (r > peakVal) { peakVal = r; peakOffset = d; }
  }
  const score = leftScore + rightScore;
  let shiftBins = 0;
  if (peakVal > thr) {
    // Parabolic interpolation around the peak for sub-bin precision.
    const i = center + peakOffset;
    const a = excess[i - 1] ?? peakVal;
    const b = peakVal;
    const c = excess[i + 1] ?? peakVal;
    const denom = a - 2 * b + c;
    let frac = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
    if (!Number.isFinite(frac)) frac = 0;
    frac = Math.max(-0.5, Math.min(0.5, frac));
    shiftBins = peakOffset + frac;
  }
  const shiftHz = shiftBins * ctx.binHz;
  return {
    leftScore,
    rightScore,
    score,
    shiftBins,
    shiftHz,
    velocity: velocityFromShift(shiftHz, ctx.f0),
    leftExtent,
    rightExtent,
    moving: score >= ctx.minScore,
  };
}

/** Everything we know about one carrier in one frame. */
export interface CarrierFrame {
  f0: number;
  centerBin: number;
  /** Raw band power (linear), length 2 * halfWidth + 1. */
  band: Float32Array;
  /** Excess over reference (dB, >= 0), same length. All zeros during warm-up. */
  excess: Float32Array;
  features: FrameFeatures;
  carrierDb: number;
  noiseDb: number;
  /** Carrier peak over the noise floor, in dB. */
  snrDb: number;
}

/**
 * Stateful wrapper: keeps one reference spectrum per carrier and produces a
 * CarrierFrame per carrier for every power spectrum you feed it.
 */
export class FeatureExtractor {
  readonly sampleRate: number;
  readonly fftSize: number;
  readonly opts: FeatureOptions;
  private carriers: number[];
  private refs: (Float32Array | null)[];
  private framesSeen = 0;

  constructor(sampleRate: number, fftSize: number, carriers: number[], opts: Partial<FeatureOptions> = {}) {
    this.sampleRate = sampleRate;
    this.fftSize = fftSize;
    this.opts = { ...DEFAULT_FEATURE_OPTIONS, ...opts };
    this.carriers = carriers.slice();
    this.refs = carriers.map(() => null);
  }

  get binHz(): number {
    return this.sampleRate / this.fftSize;
  }

  /** True once the reference spectrum has been learned and motion can be reported. */
  get ready(): boolean {
    return this.framesSeen >= this.opts.warmupFrames;
  }

  getCarriers(): number[] {
    return this.carriers.slice();
  }

  /** Forget the reference (call after changing volume, carriers or moving the laptop). */
  reset(carriers?: number[]): void {
    if (carriers) this.carriers = carriers.slice();
    this.refs = this.carriers.map(() => null);
    this.framesSeen = 0;
  }

  process(power: Float32Array): CarrierFrame[] {
    const o = this.opts;
    const warm = this.ready;
    const frames = this.carriers.map((f0, ci) => {
      const expected = f0 / this.binHz;
      const centerBin = locateCarrierBin(power, expected, o.searchRadius);
      const band = extractBand(power, centerBin, o.halfWidth);
      const noise = noiseFloor(power, centerBin, o.noiseInner, o.noiseOuter);
      const carrierDb = 10 * Math.log10(power[centerBin] + 1e-20);
      const noiseDb = 10 * Math.log10(noise + 1e-20);
      const ref = this.refs[ci];
      let excess: Float32Array;
      let features: FrameFeatures;
      if (warm && ref) {
        excess = excessDb(band, ref);
        features = featuresFromExcess(excess, {
          binHz: this.binHz, f0, thresholdDb: o.thresholdDb, guard: o.guard, minScore: o.minScore,
        });
      } else {
        excess = new Float32Array(band.length);
        features = { ...ZERO_FEATURES };
      }
      // During warm-up use a plain running mean (alpha = 1/n) so the reference converges fast.
      this.refs[ci] = !warm
        ? updateReference(ref, band, 1 / (this.framesSeen + 1))
        : updateReference(ref, band, o.refAlphaStill, o.refAlphaMotion, o.thresholdDb);
      return { f0, centerBin, band, excess, features, carrierDb, noiseDb, snrDb: carrierDb - noiseDb };
    });
    this.framesSeen++;
    return frames;
  }
}
