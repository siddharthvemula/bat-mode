/**
 * Run a whole recorded/synthetic signal through exactly the same pipeline as the
 * live app (framing -> FFT -> features -> rule detector). Used by the unit
 * tests; pure TypeScript, no browser APIs.
 */

import { Framer, SpectrumAnalyzer } from '../dsp/fft';
import { FeatureExtractor, type CarrierFrame, type FeatureOptions } from '../dsp/features';
import { RuleDetector, type DetectorFrame, type GestureEvent, type RuleConfig } from './rules';

export interface OfflineOptions {
  sampleRate: number;
  fftSize: number;
  hop: number;
  carriers: number[];
  features?: Partial<FeatureOptions>;
  rules?: Partial<RuleConfig>;
}

export interface OfflineResult {
  frames: CarrierFrame[][];
  detectorFrames: DetectorFrame[];
  events: GestureEvent[];
}

export function analyzeSignal(signal: Float32Array, o: OfflineOptions): OfflineResult {
  const framer = new Framer(o.fftSize, o.hop);
  const an = new SpectrumAnalyzer(o.fftSize);
  const fx = new FeatureExtractor(o.sampleRate, o.fftSize, o.carriers, o.features);
  const det = new RuleDetector({ hopMs: (o.hop / o.sampleRate) * 1000, ...o.rules });
  const frames: CarrierFrame[][] = [];
  const detectorFrames: DetectorFrame[] = [];
  const events: GestureEvent[] = [];
  let lastT = 0;
  framer.push(signal, (frame, endSample) => {
    const cf = fx.process(an.powerSpectrum(frame));
    frames.push(cf);
    lastT = (endSample / o.sampleRate) * 1000;
    const df: DetectorFrame = { tMs: lastT, carriers: cf.map((c) => c.features) };
    detectorFrames.push(df);
    const ev = det.push(df);
    if (ev) events.push(ev);
  });
  const ev = det.flush(lastT);
  if (ev) events.push(ev);
  return { frames, detectorFrames, events };
}
