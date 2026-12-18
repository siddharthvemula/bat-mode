/**
 * Rule-based gesture detector: the honest baseline the learned model must beat.
 *
 * Pipeline per frame:
 *   1. EpisodeSegmenter groups consecutive "moving" frames into an episode. An
 *      episode closes after `endQuietMs` without motion (this is the debounce,
 *      and the main source of latency).
 *   2. classifyEpisode looks at the closed episode:
 *        - stereo: did the left carrier's echo happen clearly before the right's? -> swipe
 *        - did the motion go toward, away, toward again? -> double tap
 *        - mostly toward the laptop -> push; mostly away -> pull; unclear -> nothing
 *   3. GestureGate drops "nothing" and enforces a refractory period, so the
 *      hand returning after a push doesn't immediately fire "pull".
 *
 * Carrier order convention: carriers[0] = left speaker (lower tone),
 * carriers[1] = right speaker (higher tone).
 */

import type { FrameFeatures } from '../dsp/features';

export type GestureLabel = 'push' | 'pull' | 'double_tap' | 'swipe_left' | 'swipe_right' | 'nothing';
export const ALL_LABELS: GestureLabel[] = ['push', 'pull', 'double_tap', 'swipe_left', 'swipe_right', 'nothing'];
export const MONO_LABELS: GestureLabel[] = ['push', 'pull', 'double_tap', 'nothing'];
export const STEREO_LABELS: GestureLabel[] = ALL_LABELS;

export function labelsForMode(mode: 'mono' | 'stereo'): GestureLabel[] {
  return mode === 'mono' ? MONO_LABELS : STEREO_LABELS;
}

export interface RuleConfig {
  /** Frame spacing in ms (hop / sampleRate * 1000). */
  hopMs: number;
  /** Total motion score (summed over carriers) for a frame to count as active. */
  onScore: number;
  /** Debounce: episodes with fewer active frames are ignored. */
  minActiveFrames: number;
  /** An episode ends after this much quiet. */
  endQuietMs: number;
  /** Episodes longer than this are continuous movement (walking past, fidgeting), not gestures. */
  maxEpisodeMs: number;
  /** After firing, ignore episodes that start within this many ms. */
  refractoryMs: number;
  /** push/pull need toward-energy / away-energy (or the reverse) above this ratio. */
  dirRatio: number;
  /** A frame has a direction only if |right - left| > balance * (right + left). */
  balance: number;
  /** Direction runs shorter than this (frames) are ignored. */
  minSegmentFrames: number;
  /** Direction runs carrying less than this fraction of the episode's energy are ignored. */
  segmentEnergyFrac: number;
  /** Stereo: left/right energy-centroid times must differ by at least this to be a swipe. */
  swipeMinLagMs: number;
  /** Stereo: each carrier must hold at least this share of the episode energy for a swipe. */
  swipeMinShare: number;
}

export const DEFAULT_RULE_CONFIG: RuleConfig = {
  hopMs: (1024 / 48000) * 1000,
  onScore: 6,
  minActiveFrames: 3,
  endQuietMs: 100,
  maxEpisodeMs: 1500,
  refractoryMs: 400,
  dirRatio: 1.8,
  balance: 0.3,
  minSegmentFrames: 2,
  segmentEnergyFrac: 0.1,
  swipeMinLagMs: 60,
  swipeMinShare: 0.15,
};

/** What the detector sees each frame: one FrameFeatures per carrier, plus a timestamp. */
export interface DetectorFrame {
  tMs: number;
  carriers: FrameFeatures[];
}

export function frameScore(f: DetectorFrame): number {
  let s = 0;
  for (const c of f.carriers) s += c.score;
  return s;
}

export interface Episode {
  /** Frames from the first to the last active frame (quiet gaps inside included). */
  frames: DetectorFrame[];
  startMs: number;
  /** Time of the last active frame: "motion energy ended". */
  energyEndMs: number;
  /** Time of the frame at which the episode was closed. */
  closedAtMs: number;
  activeFrames: number;
  /** True if the episode ran past maxEpisodeMs (frames beyond that were not stored). */
  overlong: boolean;
}

/** Groups active frames into episodes. Shared by the rule detector and the learned model ("same debounce"). */
export class EpisodeSegmenter {
  private cfg: RuleConfig;
  private frames: DetectorFrame[] = [];
  private pendingQuiet: DetectorFrame[] = [];
  private active = 0;
  private overlong = false;
  private lastActiveMs = -Infinity;

  constructor(cfg: Partial<RuleConfig> = {}) {
    this.cfg = { ...DEFAULT_RULE_CONFIG, ...cfg };
  }

  get inEpisode(): boolean {
    return this.frames.length > 0;
  }

  push(frame: DetectorFrame): Episode | null {
    const isActive = frameScore(frame) >= this.cfg.onScore;
    if (isActive) {
      if (this.frames.length > 0) {
        // Quiet frames between two active frames belong to the episode.
        for (const q of this.pendingQuiet) this.store(q);
      }
      this.pendingQuiet = [];
      this.store(frame);
      this.active++;
      this.lastActiveMs = frame.tMs;
      return null;
    }
    if (this.frames.length === 0) return null;
    this.pendingQuiet.push(frame);
    if (frame.tMs - this.lastActiveMs >= this.cfg.endQuietMs) return this.close(frame.tMs);
    return null;
  }

  /** Close the current episode now (end of a recording window). */
  flush(nowMs?: number): Episode | null {
    if (this.frames.length === 0) return null;
    return this.close(nowMs ?? this.lastActiveMs);
  }

  reset(): void {
    this.frames = [];
    this.pendingQuiet = [];
    this.active = 0;
    this.overlong = false;
    this.lastActiveMs = -Infinity;
  }

  private store(f: DetectorFrame): void {
    if (this.frames.length && f.tMs - this.frames[0].tMs > this.cfg.maxEpisodeMs) {
      this.overlong = true;
      return;
    }
    this.frames.push(f);
  }

  private close(closedAtMs: number): Episode {
    const ep: Episode = {
      frames: this.frames,
      startMs: this.frames[0].tMs,
      energyEndMs: this.lastActiveMs,
      closedAtMs,
      activeFrames: this.active,
      overlong: this.overlong,
    };
    this.reset();
    return ep;
  }
}

export interface Classification {
  label: GestureLabel;
  /** 0..1 "rule strength" (how clear-cut the rule decision was); not a calibrated probability. */
  confidence: number;
  reason: string;
}

/** Direction runs: [{sign, frames, energy}] after dropping short/weak runs and merging neighbours. */
export function directionSegments(frames: DetectorFrame[], cfg: RuleConfig): { sign: 1 | -1; frames: number; energy: number }[] {
  let total = 0;
  const raw: { sign: 1 | -1; frames: number; energy: number }[] = [];
  for (const f of frames) {
    let L = 0;
    let R = 0;
    for (const c of f.carriers) {
      L += c.leftScore;
      R += c.rightScore;
    }
    total += L + R;
    let sign: 0 | 1 | -1 = 0;
    if (R - L > cfg.balance * (R + L) && R + L > 0) sign = 1;
    else if (L - R > cfg.balance * (R + L) && R + L > 0) sign = -1;
    if (sign === 0) continue; // undecided frames neither start nor break a run
    const last = raw[raw.length - 1];
    if (last && last.sign === sign) {
      last.frames++;
      last.energy += sign === 1 ? R : L;
    } else {
      raw.push({ sign, frames: 1, energy: sign === 1 ? R : L });
    }
  }
  const kept = raw.filter((s) => s.frames >= cfg.minSegmentFrames && s.energy >= cfg.segmentEnergyFrac * total);
  const merged: typeof kept = [];
  for (const s of kept) {
    const last = merged[merged.length - 1];
    if (last && last.sign === s.sign) {
      last.frames += s.frames;
      last.energy += s.energy;
    } else merged.push({ ...s });
  }
  return merged;
}

/** Decide what gesture (if any) an episode was. Pure function of the frames. */
export function classifyEpisode(ep: Episode, cfg: RuleConfig = DEFAULT_RULE_CONFIG): Classification {
  if (ep.activeFrames < cfg.minActiveFrames) return { label: 'nothing', confidence: 0, reason: 'too short (debounce)' };
  if (ep.overlong || ep.energyEndMs - ep.startMs > cfg.maxEpisodeMs) {
    return { label: 'nothing', confidence: 0, reason: 'too long to be a gesture (continuous movement)' };
  }
  const frames = ep.frames;
  const nCarriers = frames[0]?.carriers.length ?? 0;

  // 1) Stereo swipe: compare when each carrier's motion energy happened.
  if (nCarriers >= 2) {
    const e = [0, 0];
    const te = [0, 0];
    for (const f of frames) {
      for (let i = 0; i < 2; i++) {
        e[i] += f.carriers[i].score;
        te[i] += f.carriers[i].score * f.tMs;
      }
    }
    const total = e[0] + e[1];
    if (total > 0 && e[0] / total >= cfg.swipeMinShare && e[1] / total >= cfg.swipeMinShare) {
      const lag = te[1] / e[1] - te[0] / e[0]; // > 0: left carrier first -> hand moved left-to-right
      if (Math.abs(lag) >= cfg.swipeMinLagMs) {
        const confidence = Math.min(1, Math.abs(lag) / (3 * cfg.swipeMinLagMs));
        return {
          label: lag > 0 ? 'swipe_right' : 'swipe_left',
          confidence,
          reason: `${lag > 0 ? 'left' : 'right'} tone disturbed ${Math.abs(lag).toFixed(0)} ms before the ${lag > 0 ? 'right' : 'left'} tone`,
        };
      }
    }
  }

  // 2) Toward/away structure.
  const segs = directionSegments(frames, cfg);
  const towardSegs = segs.filter((s) => s.sign === 1).length;
  if (towardSegs >= 2 && segs.length >= 3) {
    const energy = segs.reduce((a, s) => a + s.energy, 0);
    return { label: 'double_tap', confidence: Math.min(1, 0.5 + 0.1 * segs.length), reason: `${segs.length} alternating toward/away segments (${energy.toFixed(0)} energy)` };
  }
  let A = 0;
  let R = 0;
  for (const f of frames) for (const c of f.carriers) { A += c.rightScore; R += c.leftScore; }
  if (A === 0 && R === 0) return { label: 'nothing', confidence: 0, reason: 'no directional energy' };
  if (A >= cfg.dirRatio * R) return { label: 'push', confidence: A / (A + R), reason: `toward/away energy ratio ${(A / Math.max(R, 1e-9)).toFixed(1)}` };
  if (R >= cfg.dirRatio * A) return { label: 'pull', confidence: R / (A + R), reason: `away/toward energy ratio ${(R / Math.max(A, 1e-9)).toFixed(1)}` };
  return { label: 'nothing', confidence: 0, reason: 'balanced toward/away motion (ambiguous)' };
}

export interface GestureEvent {
  label: Exclude<GestureLabel, 'nothing'>;
  confidence: number;
  reason: string;
  episode: Episode;
  /** Frame time at which the decision was made (episode close). */
  firedAtMs: number;
}

/** Drops "nothing" and enforces the refractory period. Shared by rules and the learned model. */
export class GestureGate {
  private lastFiredMs = -Infinity;
  constructor(private refractoryMs: number) {}

  accept(c: Classification, ep: Episode): GestureEvent | null {
    if (c.label === 'nothing') return null;
    if (ep.startMs - this.lastFiredMs < this.refractoryMs) return null;
    this.lastFiredMs = ep.closedAtMs;
    return { label: c.label, confidence: c.confidence, reason: c.reason, episode: ep, firedAtMs: ep.closedAtMs };
  }

  reset(): void {
    this.lastFiredMs = -Infinity;
  }
}

/** The complete rule-based detector: segmenter + rules + gate. */
export class RuleDetector {
  readonly cfg: RuleConfig;
  private seg: EpisodeSegmenter;
  private gate: GestureGate;
  /** Every closed episode with its classification (including "nothing"), for debugging/visualisation. */
  onEpisode?: (ep: Episode, c: Classification) => void;

  constructor(cfg: Partial<RuleConfig> = {}) {
    this.cfg = { ...DEFAULT_RULE_CONFIG, ...cfg };
    this.seg = new EpisodeSegmenter(this.cfg);
    this.gate = new GestureGate(this.cfg.refractoryMs);
  }

  push(frame: DetectorFrame): GestureEvent | null {
    const ep = this.seg.push(frame);
    return ep ? this.decide(ep) : null;
  }

  flush(nowMs?: number): GestureEvent | null {
    const ep = this.seg.flush(nowMs);
    return ep ? this.decide(ep) : null;
  }

  reset(): void {
    this.seg.reset();
    this.gate.reset();
  }

  private decide(ep: Episode): GestureEvent | null {
    const c = classifyEpisode(ep, this.cfg);
    this.onEpisode?.(ep, c);
    return this.gate.accept(c, ep);
  }
}
