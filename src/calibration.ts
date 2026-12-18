/**
 * Calibration: find which near-ultrasonic frequencies this particular laptop's
 * speakers can play AND its microphone can hear.
 *
 * Laptops differ a lot above 17 kHz: some speakers roll off, some microphones
 * have low-pass filters, and some audio paths resample at 44.1 kHz. So we
 * sweep candidate carriers, measure how far each one sticks out above the noise
 * floor (SNR), and pick the best.
 *
 * "Echo SNR" note: with one speaker and one mic we cannot separate the static
 * echo from the direct speaker->mic path (they are at the same frequency), so
 * the received-tone SNR is used as the proxy for "will echoes be visible". The
 * wave test then checks real hand echoes directly.
 */

import type { FrameSource, ToneMode } from './audio/types';
import { median, locateCarrierBin, noiseFloor, FeatureExtractor, type FeatureOptions } from './dsp/features';
import { powerToDb } from './dsp/fft';
import { safeGetJSON, safeRemove, safeSetJSON, type KeyValueStorage } from './data/safe-storage';

/** Tone at least this far above the noise floor = PASS. */
export const PASS_SNR_DB = 30;
/** Between WEAK and PASS = usable but marginal; below WEAK = FAIL. */
export const WEAK_SNR_DB = 15;
/** Stereo carriers must be this far apart so their analysis bands never overlap. */
export const MIN_PAIR_GAP_HZ = 1000;

export interface ToneMeasurement {
  freq: number;
  expectedBin: number;
  peakBin: number;
  offsetBins: number;
  peakDb: number;
  noiseDb: number;
  snrDb: number;
}

/** Measure one tone in one power spectrum. Searches +-5 bins so a missing tone shows up as a big offset. */
export function measureTone(
  power: ArrayLike<number>, freq: number, sampleRate: number, fftSize: number,
  opts: { searchRadius?: number; noiseInner?: number; noiseOuter?: number } = {},
): ToneMeasurement {
  const expectedBin = freq / (sampleRate / fftSize);
  const peakBin = locateCarrierBin(power, expectedBin, opts.searchRadius ?? 5);
  const peakDb = powerToDb(power[peakBin]);
  const noiseDb = powerToDb(noiseFloor(power, peakBin, opts.noiseInner ?? 30, opts.noiseOuter ?? 60));
  return { freq, expectedBin, peakBin, offsetBins: peakBin - expectedBin, peakDb, noiseDb, snrDb: peakDb - noiseDb };
}

/** Highest carrier we trust at a sample rate: 95% of Nyquist (anti-alias filters roll off near the top). */
export function maxUsableFrequency(sampleRate: number): number {
  return 0.95 * (sampleRate / 2);
}

export type StepStatus = 'pass' | 'weak' | 'fail' | 'skipped';

export interface StepResult {
  freq: number;
  status: StepStatus;
  snrDb: number | null;
  offsetBins: number | null;
  note: string;
}

export function sweepFrequencies(start = 17000, end = 21000, step = 500): number[] {
  const out: number[] = [];
  for (let f = start; f <= end + 1e-9; f += step) out.push(f);
  return out;
}

/** Plain-language hint about who might hear a frequency. */
export function audibilityNote(freq: number): string {
  if (freq >= 19000) return 'inaudible to most adults';
  if (freq >= 18000) return 'some adults may faintly hear it';
  return 'many people can hear this';
}

/** Turn the measurements collected while one frequency played into a verdict for that frequency. */
export function summarizeStep(freq: number, measurements: ToneMeasurement[], sampleRate: number): StepResult {
  if (freq > maxUsableFrequency(sampleRate)) {
    return { freq, status: 'skipped', snrDb: null, offsetBins: null, note: `above what a ${sampleRate} Hz sample rate can reliably capture` };
  }
  if (measurements.length === 0) {
    return { freq, status: 'fail', snrDb: null, offsetBins: null, note: 'no audio frames arrived from the microphone' };
  }
  const snrDb = median(measurements.map((m) => m.snrDb));
  const offsetBins = median(measurements.map((m) => m.offsetBins));
  if (Math.abs(offsetBins) > 2) {
    return { freq, status: 'fail', snrDb, offsetBins, note: 'the tone did not show up where expected (speaker or mic may not reach this frequency)' };
  }
  if (snrDb >= PASS_SNR_DB) return { freq, status: 'pass', snrDb, offsetBins, note: audibilityNote(freq) };
  if (snrDb >= WEAK_SNR_DB) return { freq, status: 'weak', snrDb, offsetBins, note: 'tone is faint; turning the volume up may help' };
  return { freq, status: 'fail', snrDb, offsetBins, note: 'tone barely reaches the microphone' };
}

export interface CarrierChoice { freq: number; snrDb: number }
export interface StereoChoice { left: number; right: number; leftSnrDb: number; rightSnrDb: number }

export interface CalibrationVerdict {
  supported: boolean;
  mono: CarrierChoice | null;
  stereo: StereoChoice | null;
  warnings: string[];
  /** Why it is unsupported (empty when supported). */
  reasons: string[];
  steps: StepResult[];
}

/**
 * Pick carriers from sweep results.
 * Preference: PASS frequencies >= 19 kHz (inaudible to most adults), then >= 18 kHz,
 * then anything that passes. Within a tier, highest SNR wins (ties -> higher frequency).
 * Stereo: the lower tone goes on the left speaker, the higher on the right.
 */
export function chooseCarriers(steps: StepResult[], sampleRate: number): CalibrationVerdict {
  const warnings: string[] = [];
  const reasons: string[] = [];
  const passing = steps.filter((s) => s.status === 'pass' && s.snrDb !== null) as (StepResult & { snrDb: number })[];
  const byQuality = (a: { snrDb: number; freq: number }, b: { snrDb: number; freq: number }) =>
    b.snrDb - a.snrDb || b.freq - a.freq;

  let mono: CarrierChoice | null = null;
  for (const minF of [19000, 18000, 0]) {
    const tier = passing.filter((s) => s.freq >= minF).sort(byQuality);
    if (tier.length) {
      mono = { freq: tier[0].freq, snrDb: tier[0].snrDb };
      break;
    }
  }

  if (!mono) {
    if (sampleRate < 40000) reasons.push(`Your microphone runs at ${sampleRate} Hz, which cannot capture tones above ${Math.floor(sampleRate / 2)} Hz.`);
    const weak = steps.filter((s) => s.status === 'weak');
    if (weak.length) reasons.push(`Some frequencies were only faintly detected (${weak.map((s) => s.freq).join(', ')} Hz). Try turning the volume up and running the test again.`);
    if (steps.every((s) => s.status === 'fail' || s.status === 'skipped')) {
      reasons.push('No test tone reached the microphone. Common causes: headphones or AirPods connected, volume muted, or speakers/mic that filter out high frequencies.');
    }
    reasons.push('Make sure your browser is not applying "voice isolation" or noise suppression to the microphone (on a Mac: Control Center > Mic Mode > Standard).');
    return { supported: false, mono: null, stereo: null, warnings, reasons, steps };
  }

  if (mono.freq < 19000) warnings.push(`The chosen tone (${mono.freq} Hz) is below 19 kHz: ${audibilityNote(mono.freq)}.`);

  // Best stereo pair: maximise the weaker tone's SNR, prefer both >= 18 kHz.
  let stereo: StereoChoice | null = null;
  let bestScore = -Infinity;
  for (const a of passing) {
    for (const b of passing) {
      if (b.freq - a.freq < MIN_PAIR_GAP_HZ) continue;
      const score = Math.min(a.snrDb, b.snrDb) + (a.freq >= 18000 ? 20 : 0);
      if (score > bestScore || (score === bestScore && stereo && a.freq > stereo.left)) {
        bestScore = score;
        stereo = { left: a.freq, right: b.freq, leftSnrDb: a.snrDb, rightSnrDb: b.snrDb };
      }
    }
  }
  if (!stereo) warnings.push(`Stereo two-tone mode needs two working frequencies at least ${MIN_PAIR_GAP_HZ} Hz apart; only mono mode is available.`);
  return { supported: true, mono, stereo, warnings, reasons, steps };
}

export interface WaveTestResult {
  pass: boolean;
  stillMovingFraction: number;
  waveMovingFraction: number;
  stillMeanScore: number;
  waveMeanScore: number;
  message: string;
}

/**
 * Did the shoulders light up when the user waved, compared with keeping still?
 * Uses the fraction of frames flagged as "moving" in each phase.
 */
export function evaluateWaveTest(stillScores: number[], waveScores: number[], minScore: number): WaveTestResult {
  const frac = (xs: number[]) => (xs.length ? xs.filter((s) => s >= minScore).length / xs.length : 0);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const stillMovingFraction = frac(stillScores);
  const waveMovingFraction = frac(waveScores);
  const stillMeanScore = mean(stillScores);
  const waveMeanScore = mean(waveScores);
  let pass = waveMovingFraction >= 0.2 && waveMovingFraction - stillMovingFraction >= 0.15;
  let message: string;
  if (waveScores.length === 0) {
    pass = false;
    message = 'No audio frames arrived during the wave step.';
  } else if (pass) {
    message = `Hand motion detected in ${(waveMovingFraction * 100).toFixed(0)}% of frames while waving vs ${(stillMovingFraction * 100).toFixed(0)}% while still.`;
  } else if (stillMovingFraction > 0.3) {
    message = 'Too much motion was detected while you were supposed to be still (something nearby moving, or a noisy room). Try again somewhere quieter.';
  } else {
    message = `Waving was detected in only ${(waveMovingFraction * 100).toFixed(0)}% of frames. Try waving closer (15-30 cm) and a bit faster, or turn the volume up.`;
  }
  return { pass, stillMovingFraction, waveMovingFraction, stillMeanScore, waveMeanScore, message };
}

// ---------------------------------------------------------------------------
// Saved calibration (localStorage, try/catch-wrapped)
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'bat-mode:calibration';

export interface StoredCalibration {
  version: 1;
  date: string;
  sampleRate: number;
  fftSize: number;
  verdict: CalibrationVerdict;
}

/** Calibrations older than this are redone (speakers, drivers and rooms change). */
export const CALIBRATION_MAX_AGE_DAYS = 60;

export function saveCalibration(cal: StoredCalibration, storage?: KeyValueStorage | null): boolean {
  return storage === undefined ? safeSetJSON(STORAGE_KEY, cal) : safeSetJSON(STORAGE_KEY, cal, storage);
}

/**
 * Is a stored calibration still trustworthy for the current audio setup?
 * It must be well-formed, made at the same sample rate (bins and Nyquist differ otherwise),
 * supported, and not too old.
 */
export function isCalibrationUsable(cal: StoredCalibration | null, sampleRate: number, now = Date.now()): cal is StoredCalibration {
  if (!cal || cal.version !== 1 || !cal.verdict || !cal.verdict.supported || !cal.verdict.mono) return false;
  if (cal.sampleRate !== sampleRate) return false;
  const age = now - Date.parse(cal.date);
  return Number.isFinite(age) && age >= 0 && age <= CALIBRATION_MAX_AGE_DAYS * 86400_000;
}

export function loadCalibration(sampleRate?: number, storage?: KeyValueStorage | null): StoredCalibration | null {
  const cal = storage === undefined ? safeGetJSON<StoredCalibration>(STORAGE_KEY) : safeGetJSON<StoredCalibration>(STORAGE_KEY, storage);
  if (!cal || cal.version !== 1 || !cal.verdict) return null;
  if (sampleRate !== undefined && !isCalibrationUsable(cal, sampleRate)) return null;
  return cal;
}

export function clearCalibration(storage?: KeyValueStorage | null): boolean {
  return storage === undefined ? safeRemove(STORAGE_KEY) : safeRemove(STORAGE_KEY, storage);
}

// ---------------------------------------------------------------------------
// Runners (drive a FrameSource; no direct browser APIs, so a fake source works in tests)
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface SweepOptions {
  stepMs?: number;
  settleMs?: number;
  signal?: AbortSignal;
  onStep?: (result: StepResult, index: number, total: number) => void;
  onStart?: (freq: number, index: number, total: number) => void;
}

/** Play each frequency in turn and measure how well it comes back. */
export async function runSweep(src: FrameSource, freqs: number[], opts: SweepOptions = {}): Promise<StepResult[]> {
  const stepMs = opts.stepMs ?? 1000;
  const settleMs = opts.settleMs ?? 250;
  const results: StepResult[] = [];
  for (let i = 0; i < freqs.length; i++) {
    if (opts.signal?.aborted) throw new DOMExceptionLike('Sweep cancelled');
    const f = freqs[i];
    opts.onStart?.(f, i, freqs.length);
    if (f > maxUsableFrequency(src.sampleRate)) {
      const r = summarizeStep(f, [], src.sampleRate);
      results.push(r);
      opts.onStep?.(r, i, freqs.length);
      continue;
    }
    src.setTones('mono', [f]);
    await sleep(settleMs); // let the speaker/mic and the oscillator settle
    const ms: ToneMeasurement[] = [];
    const off = src.addFrameListener((fr) => ms.push(measureTone(fr.power, f, fr.sampleRate, fr.fftSize)));
    await sleep(stepMs - settleMs);
    off();
    const r = summarizeStep(f, ms, src.sampleRate);
    results.push(r);
    opts.onStep?.(r, i, freqs.length);
  }
  return results;
}

/** Error type that works in Node and browsers alike. */
export class DOMExceptionLike extends Error {}

export interface ChannelCheck {
  leftSnrDb: number;
  rightSnrDb: number;
  leftOk: boolean;
  rightOk: boolean;
}

/** Play the stereo pair one speaker at a time to confirm each channel actually produces its tone. */
export async function runChannelCheck(src: FrameSource, pair: StereoChoice, stepMs = 800): Promise<ChannelCheck> {
  const measure = async (gains: [number, number], freq: number) => {
    src.setTones('stereo', [pair.left, pair.right], gains);
    await sleep(250);
    const snrs: number[] = [];
    const off = src.addFrameListener((fr) => snrs.push(measureTone(fr.power, freq, fr.sampleRate, fr.fftSize).snrDb));
    await sleep(stepMs - 250);
    off();
    return median(snrs);
  };
  const leftSnrDb = await measure([1, 0], pair.left);
  const rightSnrDb = await measure([0, 1], pair.right);
  return { leftSnrDb, rightSnrDb, leftOk: leftSnrDb >= WEAK_SNR_DB, rightOk: rightSnrDb >= WEAK_SNR_DB };
}

export interface WaveTestOptions {
  stillMs?: number;
  waveMs?: number;
  mode?: ToneMode;
  features?: Partial<FeatureOptions>;
  onPhase?: (phase: 'still' | 'wave' | 'done') => void;
  onScore?: (score: number) => void;
}

/** Keep still for a few seconds, then wave: compare motion in the two phases. */
export async function runWaveTest(src: FrameSource, carriers: number[], opts: WaveTestOptions = {}): Promise<WaveTestResult> {
  const mode = opts.mode ?? (carriers.length > 1 ? 'stereo' : 'mono');
  src.setTones(mode, carriers);
  const fx = new FeatureExtractor(src.sampleRate, src.fftSize, carriers, opts.features);
  let phase: 'still' | 'wave' = 'still';
  const still: number[] = [];
  const wave: number[] = [];
  const off = src.addFrameListener((fr) => {
    const frames = fx.process(fr.power);
    if (!fx.ready) return;
    const score = frames.reduce((s, c) => s + c.features.score, 0);
    opts.onScore?.(score);
    (phase === 'still' ? still : wave).push(score);
  });
  opts.onPhase?.('still');
  await sleep(opts.stillMs ?? 3000);
  phase = 'wave';
  opts.onPhase?.('wave');
  await sleep(opts.waveMs ?? 4000);
  off();
  opts.onPhase?.('done');
  return evaluateWaveTest(still, wave, fx.opts.minScore * carriers.length);
}

export interface QuickCalibrationOptions extends SweepOptions {
  freqs?: number[];
  checkStereo?: boolean;
}

/**
 * The fast version used automatically on first Start (about 5 seconds):
 * a coarser sweep, then a per-speaker check of the stereo pair.
 */
export async function quickCalibrate(src: FrameSource, opts: QuickCalibrationOptions = {}): Promise<CalibrationVerdict & { channels?: ChannelCheck }> {
  const freqs = opts.freqs ?? sweepFrequencies(17500, 20500, 500);
  const steps = await runSweep(src, freqs, { stepMs: 600, settleMs: 200, ...opts });
  const verdict = chooseCarriers(steps, src.sampleRate);
  if (verdict.stereo && opts.checkStereo !== false) {
    const channels = await runChannelCheck(src, verdict.stereo, 600);
    if (!channels.leftOk || !channels.rightOk) {
      verdict.warnings.push(
        `Stereo check: the ${!channels.leftOk ? 'left' : 'right'} speaker's tone was not detected on its own, so stereo swipe detection may not work.`,
      );
    }
    return { ...verdict, channels };
  }
  return verdict;
}
