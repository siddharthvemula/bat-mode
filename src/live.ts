/**
 * LiveSession: the glue between the audio engine, the feature extractor and a
 * gesture detector, shared by the demo, collection and evaluation pages so they
 * all behave identically.
 *
 *   engine frame -> FeatureExtractor -> DetectorFrame -> EpisodeSegmenter
 *        -> (rules | learned model) -> GestureGate -> gesture event
 */

import { AudioEngine, DEFAULT_VOLUME, type EngineDiagnostics } from './audio/engine';
import type { FrameInfo, ToneMode } from './audio/types';
import { loadCalibration, quickCalibrate, saveCalibration, type CalibrationVerdict, type StepResult } from './calibration';
import { FeatureExtractor, type CarrierFrame, type FeatureOptions, type FrameFeatures } from './dsp/features';
import {
  DEFAULT_RULE_CONFIG, EpisodeSegmenter, GestureGate, classifyEpisode,
  type Classification, type DetectorFrame, type Episode, type GestureEvent, type RuleConfig,
} from './gestures/rules';

/** Fallback carriers if no calibration exists yet. */
export const DEFAULT_CARRIERS: Record<ToneMode, number[]> = { mono: [20000], stereo: [18500, 20000] };

/** One frame of recent history (kept so a learned model or the collector can cut windows). */
export interface HistoryFrame {
  tMs: number;
  wallMs: number;
  /** Excess-dB band per carrier (copied, safe to keep). */
  excess: Float32Array[];
  features: FrameFeatures[];
  snrDb: number[];
}

/** A learned model (or anything else) can replace the rules here; segmentation and gating stay the same. */
export type EpisodeClassifier = (ep: Episode, history: HistoryFrame[]) => Classification;

export interface LiveGesture extends GestureEvent {
  /** Estimated performance.now() when the last motion frame was captured. */
  energyEndWallMs: number;
  /** performance.now() when the gesture was emitted (before any action ran). */
  emittedWallMs: number;
  detector: 'rules' | 'model';
}

export interface LiveFrameEvent {
  info: FrameInfo;
  carriers: CarrierFrame[];
  detector: DetectorFrame;
  ready: boolean;
}

export class LiveSession {
  readonly engine = new AudioEngine();
  mode: ToneMode = 'mono';
  carriers: number[] = DEFAULT_CARRIERS.mono.slice();
  calibration: CalibrationVerdict | null = null;
  ruleConfig: RuleConfig;
  featureOptions: Partial<FeatureOptions>;
  classifier: EpisodeClassifier | null = null;
  readonly history: HistoryFrame[] = [];
  historyMax = 200;

  private fx: FeatureExtractor | null = null;
  private seg: EpisodeSegmenter;
  private gate: GestureGate;
  private frameFns = new Set<(e: LiveFrameEvent) => void>();
  private gestureFns = new Set<(g: LiveGesture) => void>();
  private episodeFns = new Set<(ep: Episode, c: Classification) => void>();
  private unsub: (() => void) | null = null;
  private tonesOn = false;

  constructor(opts: { rules?: Partial<RuleConfig>; features?: Partial<FeatureOptions> } = {}) {
    this.ruleConfig = { ...DEFAULT_RULE_CONFIG, ...opts.rules };
    this.featureOptions = opts.features ?? {};
    this.seg = new EpisodeSegmenter(this.ruleConfig);
    this.gate = new GestureGate(this.ruleConfig.refractoryMs);
  }

  get running(): boolean {
    return this.engine.running;
  }

  get ready(): boolean {
    return !!this.fx?.ready;
  }

  onFrame(fn: (e: LiveFrameEvent) => void): () => void {
    this.frameFns.add(fn);
    return () => this.frameFns.delete(fn);
  }
  onGesture(fn: (g: LiveGesture) => void): () => void {
    this.gestureFns.add(fn);
    return () => this.gestureFns.delete(fn);
  }
  onEpisode(fn: (ep: Episode, c: Classification) => void): () => void {
    this.episodeFns.add(fn);
    return () => this.episodeFns.delete(fn);
  }

  /** Start the mic (must be called from a click). Does not start tones; call useCalibration/setMode next. */
  async startAudio(opts: { volume?: number; fftSize?: number; hop?: number } = {}): Promise<EngineDiagnostics> {
    const diag = await this.engine.start({ volume: opts.volume ?? DEFAULT_VOLUME, fftSize: opts.fftSize, hop: opts.hop });
    this.ruleConfig = { ...this.ruleConfig, hopMs: (this.engine.hop / this.engine.sampleRate) * 1000 };
    this.seg = new EpisodeSegmenter(this.ruleConfig);
    this.unsub?.();
    this.unsub = this.engine.addFrameListener((info) => this.handleFrame(info));
    return diag;
  }

  /** Use a stored calibration if one exists for this sample rate. Returns it (or null). */
  loadStoredCalibration(): CalibrationVerdict | null {
    const cal = loadCalibration(this.engine.sampleRate);
    this.calibration = cal?.verdict.supported ? cal.verdict : null;
    return this.calibration;
  }

  /**
   * Phase 5 auto-calibration: reuse a saved calibration if it is still valid for this
   * sample rate, otherwise run the ~6 s quick sweep, save the result and return it.
   * The verdict says supported: false (with reasons) if nothing worked.
   */
  async ensureCalibration(opts: {
    force?: boolean;
    onStep?: (r: StepResult, i: number, n: number) => void;
    onStart?: (freq: number, i: number, n: number) => void;
    signal?: AbortSignal;
  } = {}): Promise<{ verdict: CalibrationVerdict; fromCache: boolean }> {
    if (!opts.force) {
      const cached = this.loadStoredCalibration();
      if (cached) return { verdict: cached, fromCache: true };
    }
    this.tonesOn = false; // do not run detection on the sweep tones
    const verdict = await quickCalibrate(this.engine, { onStep: opts.onStep, onStart: opts.onStart, signal: opts.signal });
    this.engine.stopTones();
    if (verdict.supported) {
      saveCalibration({ version: 1, date: new Date().toISOString(), sampleRate: this.engine.sampleRate, fftSize: this.engine.fftSize, verdict });
    }
    this.calibration = verdict.supported ? verdict : null;
    return { verdict, fromCache: false };
  }

  setCalibration(v: CalibrationVerdict | null): void {
    this.calibration = v && v.supported ? v : null;
  }

  /** Carriers for a mode: from calibration if available, else defaults. */
  carriersFor(mode: ToneMode): number[] | null {
    if (this.calibration) {
      if (mode === 'mono' && this.calibration.mono) return [this.calibration.mono.freq];
      if (mode === 'stereo' && this.calibration.stereo) return [this.calibration.stereo.left, this.calibration.stereo.right];
      if (mode === 'stereo') return null; // calibrated, but no working pair
    }
    const nyq = this.engine.sampleRate / 2;
    const d = DEFAULT_CARRIERS[mode];
    return d.every((f) => f < 0.95 * nyq) ? d.slice() : null;
  }

  /** Switch mono/stereo (and start the tones). Throws a readable error if the mode isn't available. */
  setMode(mode: ToneMode): void {
    const carriers = this.carriersFor(mode);
    if (!carriers) throw new Error(mode === 'stereo' ? 'Stereo two-tone mode is not available on this hardware (calibration found no working pair).' : 'No usable carrier frequency.');
    this.mode = mode;
    this.carriers = carriers;
    if (this.engine.running) {
      this.engine.setTones(mode, carriers);
      this.tonesOn = true;
    }
    this.resetDetection();
  }

  setVolume(v: number): void {
    this.engine.setVolume(v);
    this.resetDetection(); // the reference spectrum must re-learn at the new level
  }

  /** Forget the reference spectrum and any half-finished episode. */
  resetDetection(): void {
    this.fx = this.engine.running ? new FeatureExtractor(this.engine.sampleRate, this.engine.fftSize, this.carriers, this.featureOptions) : null;
    this.seg.reset();
    this.gate = new GestureGate(this.ruleConfig.refractoryMs);
    this.history.length = 0;
  }

  async stop(): Promise<void> {
    this.unsub?.();
    this.unsub = null;
    this.tonesOn = false;
    await this.engine.stop();
    this.fx = null;
    this.history.length = 0;
  }

  get tonesPlaying(): boolean {
    return this.tonesOn;
  }

  private handleFrame(info: FrameInfo): void {
    if (!this.fx || !this.tonesOn) return;
    const carriers = this.fx.process(info.power);
    const ready = this.fx.ready;
    const detector: DetectorFrame = { tMs: info.audioTimeMs, carriers: carriers.map((c) => c.features) };
    this.history.push({
      tMs: info.audioTimeMs,
      wallMs: info.wallTimeMs,
      excess: carriers.map((c) => c.excess),
      features: detector.carriers,
      snrDb: carriers.map((c) => c.snrDb),
    });
    if (this.history.length > this.historyMax) this.history.splice(0, this.history.length - this.historyMax);
    for (const fn of this.frameFns) fn({ info, carriers, detector, ready });
    if (!ready) return;

    const ep = this.seg.push(detector);
    if (!ep) return;
    const usingModel = !!this.classifier;
    let c: Classification;
    try {
      c = this.classifier ? this.classifier(ep, this.history) : classifyEpisode(ep, this.ruleConfig);
    } catch (err) {
      console.error('[bat-mode] classifier failed; falling back to rules', err);
      c = classifyEpisode(ep, this.ruleConfig);
    }
    for (const fn of this.episodeFns) fn(ep, c);
    const ev = this.gate.accept(c, ep);
    if (!ev) return;
    const endFrame = this.history.find((h) => h.tMs === ep.energyEndMs);
    const g: LiveGesture = {
      ...ev,
      energyEndWallMs: endFrame?.wallMs ?? info.wallTimeMs,
      emittedWallMs: performance.now(),
      detector: usingModel ? 'model' : 'rules',
    };
    for (const fn of this.gestureFns) fn(g);
  }
}
