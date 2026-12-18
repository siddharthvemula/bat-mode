/**
 * Evaluation metrics. All pure functions, all unit tested.
 * Definitions follow EVAL_PLAN.md (macro accuracy = mean per-class recall).
 */

export interface Confusion<L extends string = string> {
  labels: L[];
  /** matrix[trueIndex][predIndex] = count */
  matrix: number[][];
}

export function confusionMatrix<L extends string>(labels: L[], truth: L[], pred: L[]): Confusion<L> {
  if (truth.length !== pred.length) throw new Error('truth and pred lengths differ');
  const idx = new Map(labels.map((l, i) => [l, i]));
  const matrix = labels.map(() => labels.map(() => 0));
  for (let i = 0; i < truth.length; i++) {
    const t = idx.get(truth[i]);
    const p = idx.get(pred[i]);
    if (t === undefined || p === undefined) throw new Error(`label not in label set: ${truth[i]} / ${pred[i]}`);
    matrix[t][p]++;
  }
  return { labels, matrix };
}

export interface ClassStats {
  label: string;
  support: number;
  recall: number | null;
  precision: number | null;
  f1: number | null;
}

export function perClassStats(c: Confusion): ClassStats[] {
  return c.labels.map((label, i) => {
    const tp = c.matrix[i][i];
    const support = c.matrix[i].reduce((a, b) => a + b, 0);
    const predicted = c.matrix.reduce((a, row) => a + row[i], 0);
    const recall = support ? tp / support : null;
    const precision = predicted ? tp / predicted : null;
    const f1 = recall !== null && precision !== null && recall + precision > 0 ? (2 * recall * precision) / (recall + precision) : recall !== null || precision !== null ? 0 : null;
    return { label, support, recall, precision, f1 };
  });
}

export function accuracy(c: Confusion): number {
  let ok = 0;
  let n = 0;
  c.matrix.forEach((row, i) => row.forEach((v, j) => { n += v; if (i === j) ok += v; }));
  return n ? ok / n : 0;
}

/** Mean per-class recall over classes that appear in the truth (EVAL_PLAN "macro accuracy"). */
export function macroAccuracy(c: Confusion): number {
  const r = perClassStats(c).filter((s) => s.support > 0).map((s) => s.recall!);
  return r.length ? r.reduce((a, b) => a + b, 0) / r.length : 0;
}

/** Mean per-class F1 over classes that appear in the truth or the predictions. */
export function macroF1(c: Confusion): number {
  const f = perClassStats(c).filter((s) => s.f1 !== null).map((s) => s.f1!);
  return f.length ? f.reduce((a, b) => a + b, 0) / f.length : 0;
}

/** Seeded PRNG for reproducible bootstraps. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * Percentile bootstrap 95% CI of a statistic computed on resampled indices.
 * `stat(indices)` receives an array of sample indices (with repetition).
 */
export function bootstrapCI(n: number, stat: (idx: number[]) => number, resamples = 1000, seed = 1): { lo: number; hi: number } {
  const r = rng(seed);
  const vals: number[] = [];
  for (let b = 0; b < resamples; b++) {
    const idx = Array.from({ length: n }, () => Math.floor(r() * n));
    vals.push(stat(idx));
  }
  vals.sort((a, b) => a - b);
  return { lo: quantile(vals, 0.025), hi: quantile(vals, 0.975) };
}

/** Macro accuracy with a bootstrap CI, plus (optionally) a paired CI of the difference vs. another predictor. */
export function compareWithBootstrap<L extends string>(labels: L[], truth: L[], predA: L[], predB: L[], resamples = 1000, seed = 1) {
  const ma = (p: L[], idx: number[]) => macroAccuracy(confusionMatrix(labels, idx.map((i) => truth[i]), idx.map((i) => p[i])));
  const all = truth.map((_, i) => i);
  return {
    a: { value: ma(predA, all), ci: bootstrapCI(truth.length, (idx) => ma(predA, idx), resamples, seed) },
    b: { value: ma(predB, all), ci: bootstrapCI(truth.length, (idx) => ma(predB, idx), resamples, seed) },
    diff: { value: ma(predA, all) - ma(predB, all), ci: bootstrapCI(truth.length, (idx) => ma(predA, idx) - ma(predB, idx), resamples, seed) },
  };
}

// --- false triggers ----------------------------------------------------------------

/** Exact Poisson 95% CI for a count (Garwood), via chi-square quantiles approximated by Wilson-Hilferty. */
export function poissonCI(count: number): { lo: number; hi: number } {
  const chi2q = (p: number, df: number) => {
    // Wilson-Hilferty approximation of the chi-square quantile; z from a rational approximation.
    const z = normalQuantile(p);
    const a = 2 / (9 * df);
    return df * Math.pow(1 - a + z * Math.sqrt(a), 3);
  };
  const lo = count === 0 ? 0 : chi2q(0.025, 2 * count) / 2;
  const hi = chi2q(0.975, 2 * (count + 1)) / 2;
  return { lo, hi };
}

/** Acklam's rational approximation of the standard normal quantile. */
export function normalQuantile(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - pl) return -normalQuantile(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

export interface FalseTriggerSummary {
  minutes: number;
  triggers: number;
  per10Min: number;
  per10MinCI: { lo: number; hi: number };
  pass: boolean;
}

/** Rate per 10 minutes with a 95% Poisson CI; "pass" uses the EVAL_PLAN target (< 1 per 10 min). */
export function falseTriggerSummary(triggers: number, minutes: number, target = 1): FalseTriggerSummary {
  const ci = poissonCI(triggers);
  const scale = minutes > 0 ? 10 / minutes : NaN;
  return { minutes, triggers, per10Min: triggers * scale, per10MinCI: { lo: ci.lo * scale, hi: ci.hi * scale }, pass: minutes > 0 && triggers * scale < target };
}

// --- latency ------------------------------------------------------------------------

export interface LatencyStats {
  n: number;
  median: number;
  p90: number;
  mean: number;
  max: number;
  pass: boolean;
}

export function latencyStats(ms: number[], targetMedian = 150): LatencyStats {
  const s = ms.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return { n: 0, median: NaN, p90: NaN, mean: NaN, max: NaN, pass: false };
  const median = quantile(s, 0.5);
  return { n: s.length, median, p90: quantile(s, 0.9), mean: s.reduce((a, b) => a + b, 0) / s.length, max: s[s.length - 1], pass: median < targetMedian };
}

// --- range --------------------------------------------------------------------------

export interface RangeTrial {
  distanceCm: number;
  expected: string;
  detected: string | null;
}

export interface RangeRow {
  distanceCm: number;
  trials: number;
  correct: number;
  wrong: number;
  missed: number;
  rate: number;
  pass: boolean;
}

export function rangeSummary(trials: RangeTrial[], targetRate = 0.8): RangeRow[] {
  const ds = [...new Set(trials.map((t) => t.distanceCm))].sort((a, b) => a - b);
  return ds.map((d) => {
    const ts = trials.filter((t) => t.distanceCm === d);
    const correct = ts.filter((t) => t.detected === t.expected).length;
    const missed = ts.filter((t) => t.detected === null).length;
    const rate = ts.length ? correct / ts.length : 0;
    return { distanceCm: d, trials: ts.length, correct, wrong: ts.length - correct - missed, missed, rate, pass: rate >= targetRate };
  });
}

// --- markdown -----------------------------------------------------------------------

export function markdownTable(header: string[], rows: (string | number)[][]): string {
  const esc = (v: string | number) => String(v).replace(/\|/g, '\\|');
  return [`| ${header.map(esc).join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`)].join('\n');
}

export function confusionMarkdown(c: Confusion): string {
  return markdownTable(['true \\ predicted', ...c.labels], c.matrix.map((row, i) => [c.labels[i], ...row]));
}

export const pct = (x: number | null | undefined, digits = 1): string =>
  x === null || x === undefined || !Number.isFinite(x) ? '–' : `${(x * 100).toFixed(digits)}%`;
