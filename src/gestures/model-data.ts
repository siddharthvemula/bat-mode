/**
 * The pure (TensorFlow-free) half of the learned model: turning samples into
 * input arrays, standardising with TRAIN-ONLY statistics, augmentation, and
 * the "nothing" confidence threshold. Unit tested without TF.js.
 *
 * Input layout: [frame][channel], channel = carrier * BAND_BINS + bin, which is
 * exactly the stored sample layout, so a sample decodes straight into it.
 */

import { BAND_BINS, base64ToBytes, dequantize, type Sample } from '../data/dataset';
import { confusionMatrix, macroAccuracy } from '../eval/metrics';
import type { GestureLabel } from './rules';

export interface NormStats {
  mean: number[];
  std: number[];
}

/** Minimum standard deviation (dB). Bins that never light up in training would otherwise get std ~ 0 and explode at test time. */
export const STD_FLOOR_DB = 1;

export function sampleToInput(s: Sample): Float32Array {
  return dequantize(base64ToBytes(s.data));
}

/** Window (frames[f][c] = band) -> flat input in the same layout. */
export function windowToInput(window: Float32Array[][]): Float32Array {
  const nC = window[0]?.length ?? 0;
  const out = new Float32Array(window.length * nC * BAND_BINS);
  window.forEach((fr, f) => fr.forEach((band, c) => out.set(band.subarray(0, BAND_BINS), (f * nC + c) * BAND_BINS)));
  return out;
}

/** Per-channel mean and std over all frames of the given (training!) inputs. */
export function computeNormStats(inputs: Float32Array[], channels: number): NormStats {
  const sum = new Float64Array(channels);
  const sq = new Float64Array(channels);
  let n = 0;
  for (const x of inputs) {
    for (let i = 0; i < x.length; i++) {
      const c = i % channels;
      sum[c] += x[i];
      sq[c] += x[i] * x[i];
    }
    n += x.length / channels;
  }
  const mean = Array.from(sum, (s) => (n ? s / n : 0));
  const std = Array.from(sq, (s, c) => Math.max(STD_FLOOR_DB, Math.sqrt(Math.max(0, (n ? s / n : 0) - mean[c] * mean[c]))));
  return { mean, std };
}

export function standardize(x: Float32Array, stats: NormStats): Float32Array {
  const ch = stats.mean.length;
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const c = i % ch;
    out[i] = (x[i] - stats.mean[c]) / stats.std[c];
  }
  return out;
}

/** Shift a window in time by `shift` frames (positive = later), zero-filling. Training-only augmentation. */
export function timeShift(x: Float32Array, frames: number, channels: number, shift: number): Float32Array {
  const out = new Float32Array(x.length);
  for (let f = 0; f < frames; f++) {
    const src = f - shift;
    if (src < 0 || src >= frames) continue;
    out.set(x.subarray(src * channels, (src + 1) * channels), f * channels);
  }
  return out;
}

export function argmax(p: ArrayLike<number>): number {
  let best = 0;
  for (let i = 1; i < p.length; i++) if (p[i] > p[best]) best = i;
  return best;
}

/**
 * Turn class probabilities into a decision. If the top class is a gesture but
 * its probability is below `threshold`, say "nothing": when unsure, do nothing
 * (a missed gesture is less annoying than a phantom one).
 */
export function decide(probs: ArrayLike<number>, labels: GestureLabel[], threshold: number): { label: GestureLabel; confidence: number } {
  const i = argmax(probs);
  const label = labels[i];
  if (label !== 'nothing' && probs[i] < threshold) {
    const ni = labels.indexOf('nothing');
    return { label: 'nothing', confidence: ni >= 0 ? probs[ni] : 1 - probs[i] };
  }
  return { label, confidence: probs[i] };
}

/**
 * Pick the "nothing" threshold on the VALIDATION set: the one with the best macro accuracy.
 * Ties go to the higher threshold (fewer false triggers).
 */
export function chooseThreshold(
  probs: ArrayLike<number>[], truth: GestureLabel[], labels: GestureLabel[],
  candidates = Array.from({ length: 19 }, (_, i) => 0.05 * (i + 1)),
): { threshold: number; macroAccuracy: number } {
  let best = { threshold: 0.5, macroAccuracy: -1 };
  for (const t of candidates) {
    const pred = probs.map((p) => decide(p, labels, t).label);
    const m = macroAccuracy(confusionMatrix(labels, truth, pred));
    if (m >= best.macroAccuracy) best = { threshold: t, macroAccuracy: m };
  }
  return best;
}

/** Inverse-frequency class weights (so a big "nothing" class doesn't dominate training). */
export function classWeights(truth: GestureLabel[], labels: GestureLabel[]): Record<number, number> {
  const counts = labels.map((l) => truth.filter((t) => t === l).length);
  const n = truth.length;
  const out: Record<number, number> = {};
  counts.forEach((c, i) => (out[i] = c ? n / (labels.length * c) : 0));
  return out;
}
