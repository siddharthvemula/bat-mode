import { describe, expect, it } from 'vitest';
import { BAND_BINS, bytesToBase64, quantizeWindow, type Sample } from '../src/data/dataset';
import { bump, synthesize } from '../src/dsp/synth';
import { compareDetectors, comparisonMarkdown, pipelinePredict, rulePredictions, tuneRuleConfig } from '../src/eval/compare';
import { analyzeSignal } from '../src/gestures/offline';
import type { GestureLabel } from '../src/gestures/rules';
import { cutTrialWindow } from '../src/gestures/windows';

const SR = 48000;
const F0 = 20000;
const ctx = () => ({ binHz: SR / 4096, carriers: [F0] });

/** SYNTHETIC trial -> stored sample, through the real collection path. */
function synthSample(label: GestureLabel, peakHz: number | null, seed: number): Sample {
  const echoes = peakHz === null ? [] : [{
    f0: F0, amp: 0.025,
    shiftHz: (t: number) => (t <= 1.2 || t >= 1.55 ? 0 : peakHz * Math.sin((Math.PI * (t - 1.2)) / 0.35)),
    envelope: (t: number) => Math.sqrt(bump(1.2, 1.55)(t)),
  }];
  const sig = synthesize({ sampleRate: SR, length: Math.round(2.2 * SR), noiseStd: 0.002, seed, tones: [{ freq: F0, amp: 0.5 }], echoes });
  const r = analyzeSignal(sig, { sampleRate: SR, fftSize: 4096, hop: 1024, carriers: [F0] });
  const cut = cutTrialWindow(r.frames.map((cf, i) => ({ tMs: r.detectorFrames[i].tMs, excess: cf.map((c) => c.excess), features: cf.map((c) => c.features) })));
  return { id: `${label}${seed}`, sessionId: 's', label, source: cut.source, t: 0, frames: cut.window.length, carriers: 1, bins: BAND_BINS, data: bytesToBase64(quantizeWindow(cut.window)) };
}

describe('pipeline-level comparison', () => {
  it('no_episode samples are "nothing" for every detector, even one that always says push', () => {
    const s = [{ source: 'no_episode' }, { source: 'episode' }] as Sample[];
    expect(pipelinePredict(s, () => 'push')).toEqual(['nothing', 'push']);
  });

  it('rule baseline on synthetic stored samples: pushes, pulls and quiet windows', () => {
    const samples = [synthSample('push', 100, 1), synthSample('push', 120, 2), synthSample('pull', -100, 3), synthSample('nothing', null, 4)];
    expect(rulePredictions(samples, ctx, {})).toEqual(['push', 'push', 'pull', 'nothing']);
  });

  it('rule tuning searches the grid and never does worse than the defaults on the data it was tuned on', () => {
    const samples = [synthSample('push', 100, 5), synthSample('pull', -90, 6), synthSample('nothing', null, 7)];
    const labels: GestureLabel[] = ['push', 'pull', 'double_tap', 'nothing'];
    const t = tuneRuleConfig(samples, labels, ctx);
    expect(t.tried).toBe(20);
    expect(t.macroAccuracy).toBe(1);
  });

  it('report includes both detectors, CIs and confusion matrices', () => {
    const labels: GestureLabel[] = ['push', 'pull', 'nothing'];
    const truth: GestureLabel[] = ['push', 'push', 'pull', 'pull', 'nothing', 'nothing'];
    const r = compareDetectors(labels, truth, ['push', 'push', 'pull', 'pull', 'nothing', 'push'], ['push', 'nothing', 'pull', 'push', 'nothing', 'nothing']);
    expect(r.model.macroAccuracy).toBeCloseTo((1 + 1 + 0.5) / 3);
    const md = comparisonMarkdown(r, 'synthetic example');
    expect(md).toContain('Learned model');
    expect(md).toContain('Rule baseline');
    expect(md).toContain('95% paired bootstrap CI');
  });
});
