/**
 * Cutting spectrogram windows out of a stream of frames, the same way at
 * collection time and at inference time, and running the rule baseline on a
 * stored window.
 *
 * The canonical window is the WINDOW_FRAMES frames that END at the frame where
 * the shared EpisodeSegmenter closed the episode. That is exactly the moment the
 * live detector makes its decision, so training windows match what the model
 * will see live.
 */

import { BAND_BINS, WINDOW_FRAMES, decodeSample, sliceWindow, type Sample, type SampleSource } from '../data/dataset';
import { DEFAULT_FEATURE_OPTIONS, featuresFromExcess, type FrameFeatures } from '../dsp/features';
import {
  DEFAULT_RULE_CONFIG, EpisodeSegmenter, classifyEpisode, frameScore,
  type Classification, type DetectorFrame, type Episode, type GestureLabel, type RuleConfig,
} from './rules';

export interface StreamFrame {
  tMs: number;
  excess: Float32Array[];
  features: FrameFeatures[];
}

export interface CutWindow {
  window: Float32Array[][];
  source: SampleSource;
  /** Index (in the input frames) of the frame the window ends at. */
  endIndex: number;
  episode: Episode | null;
}

function episodeEnergy(ep: Episode): number {
  return ep.frames.reduce((s, f) => s + frameScore(f), 0);
}

/**
 * Run the segmenter over a trial's frames (pre-roll + recording). Take the most
 * energetic episode; the window ends where it closed. If no episode happened, the
 * window is the last WINDOW_FRAMES frames and the source is 'no_episode'.
 * `firstIndex` lets you ignore episodes that closed during the pre-roll.
 */
export function cutTrialWindow(frames: StreamFrame[], rules: Partial<RuleConfig> = {}, firstIndex = 0): CutWindow {
  const seg = new EpisodeSegmenter({ ...DEFAULT_RULE_CONFIG, ...rules });
  let best: { ep: Episode; end: number; energy: number } | null = null;
  const consider = (ep: Episode | null, end: number) => {
    if (!ep || end < firstIndex) return;
    const energy = episodeEnergy(ep);
    if (!best || energy > best.energy) best = { ep, end, energy };
  };
  frames.forEach((f, i) => consider(seg.push({ tMs: f.tMs, carriers: f.features }), i));
  consider(seg.flush(frames[frames.length - 1]?.tMs), frames.length - 1);
  const excess = frames.map((f) => f.excess);
  if (!best) return { window: sliceWindow(excess, frames.length - 1), source: 'no_episode', endIndex: frames.length - 1, episode: null };
  const b = best as { ep: Episode; end: number };
  return { window: sliceWindow(excess, b.end), source: 'episode', endIndex: b.end, episode: b.ep };
}

/** The live-inference version: window ending at the newest history frame (the episode just closed). */
export function windowFromHistory(history: { excess: Float32Array[] }[]): Float32Array[][] {
  return sliceWindow(history.map((h) => h.excess), history.length - 1);
}

export interface WindowFeatureContext {
  binHz: number;
  carriers: number[];
  thresholdDb?: number;
  guard?: number;
  minScore?: number;
}

/** Recompute per-frame features from a stored window (same function as live). */
export function windowToDetectorFrames(window: Float32Array[][], ctx: WindowFeatureContext, hopMs: number): DetectorFrame[] {
  const o = { ...DEFAULT_FEATURE_OPTIONS, ...ctx };
  return window.map((fr, i) => ({
    tMs: i * hopMs,
    carriers: fr.map((band, c) => featuresFromExcess(band, { binHz: ctx.binHz, f0: ctx.carriers[c], thresholdDb: o.thresholdDb, guard: o.guard, minScore: o.minScore })),
  }));
}

/**
 * The rule baseline on one stored sample. 'no_episode' samples are 'nothing' by
 * definition (the shared segmenter never triggered, so no detector would fire).
 * Otherwise: segment the window, take the most energetic episode, classify it.
 */
export function classifySampleWithRules(sample: Sample, ctx: WindowFeatureContext, rules: Partial<RuleConfig> = {}): Classification {
  if (sample.source === 'no_episode') return { label: 'nothing', confidence: 1, reason: 'no motion episode' };
  const cfg = { ...DEFAULT_RULE_CONFIG, ...rules };
  const frames = windowToDetectorFrames(decodeSample(sample), ctx, cfg.hopMs);
  const seg = new EpisodeSegmenter(cfg);
  let best: Episode | null = null;
  let bestE = -1;
  const consider = (ep: Episode | null) => {
    if (!ep) return;
    const e = episodeEnergy(ep);
    if (e > bestE) { best = ep; bestE = e; }
  };
  for (const f of frames) consider(seg.push(f));
  consider(seg.flush(frames[frames.length - 1]?.tMs));
  if (!best) return { label: 'nothing', confidence: 0, reason: 'no episode in window' };
  return classifyEpisode(best, cfg);
}

/** Shape helper used by the model and tests. */
export function windowShape(carriers: number): { frames: number; channels: number } {
  return { frames: WINDOW_FRAMES, channels: carriers * BAND_BINS };
}

export type { GestureLabel };
