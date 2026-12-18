import { describe, expect, it } from 'vitest';
import {
  accuracy, bootstrapCI, compareWithBootstrap, confusionMarkdown, confusionMatrix, falseTriggerSummary, latencyStats,
  macroAccuracy, macroF1, normalQuantile, perClassStats, poissonCI, rangeSummary,
} from '../src/eval/metrics';

const L = ['push', 'pull', 'nothing'];

describe('classification metrics (hand-computed example)', () => {
  // push: 4 true, 3 right, 1 -> nothing. pull: 2 true, 1 right, 1 -> push. nothing: 4 true, all right.
  const truth = ['push', 'push', 'push', 'push', 'pull', 'pull', 'nothing', 'nothing', 'nothing', 'nothing'];
  const pred = ['push', 'push', 'push', 'nothing', 'pull', 'push', 'nothing', 'nothing', 'nothing', 'nothing'];
  const c = confusionMatrix(L, truth, pred);

  it('builds the confusion matrix (rows = truth, cols = prediction)', () => {
    expect(c.matrix).toEqual([[3, 0, 1], [1, 1, 0], [0, 0, 4]]);
  });
  it('accuracy = 8/10, macro accuracy = mean(3/4, 1/2, 1) = 0.75', () => {
    expect(accuracy(c)).toBeCloseTo(0.8);
    expect(macroAccuracy(c)).toBeCloseTo(0.75);
  });
  it('per-class precision/recall/F1 and macro-F1', () => {
    const s = perClassStats(c);
    expect(s[0]).toMatchObject({ support: 4, recall: 0.75, precision: 0.75 });
    expect(s[1].precision).toBe(1);
    expect(s[2].precision).toBeCloseTo(0.8);
    // F1: push 0.75, pull 2*1*0.5/1.5=0.6667, nothing 2*0.8*1/1.8=0.8889
    expect(macroF1(c)).toBeCloseTo((0.75 + 2 / 3 + 0.8 / 0.9) / 3, 6);
  });
  it('macro accuracy ignores classes absent from the truth (e.g. no swipes in a mono test set)', () => {
    const c2 = confusionMatrix(['push', 'pull', 'swipe_left'], ['push', 'pull'], ['push', 'push']);
    expect(macroAccuracy(c2)).toBeCloseTo(0.5);
  });
  it('rejects unknown labels', () => {
    expect(() => confusionMatrix(L, ['push'], ['swipe_left'])).toThrow();
  });
  it('renders a markdown confusion table', () => {
    expect(confusionMarkdown(c)).toContain('| push | 3 | 0 | 1 |');
  });
});

describe('bootstrap', () => {
  it('CI brackets the point estimate and is reproducible', () => {
    const data = Array.from({ length: 200 }, (_, i) => (i % 4 === 0 ? 0 : 1)); // mean 0.75
    const mean = (idx: number[]) => idx.reduce((a, i) => a + data[i], 0) / idx.length;
    const ci = bootstrapCI(data.length, mean, 500, 3);
    expect(ci.lo).toBeLessThan(0.75);
    expect(ci.hi).toBeGreaterThan(0.75);
    expect(ci.hi - ci.lo).toBeLessThan(0.15);
    expect(bootstrapCI(data.length, mean, 500, 3)).toEqual(ci);
  });
  it('paired comparison: a clearly better predictor has a difference CI above zero', () => {
    const truth = Array.from({ length: 120 }, (_, i) => L[i % 3]);
    const good = truth.map((t, i) => (i % 10 === 0 ? 'nothing' : t));
    const bad = truth.map((t, i) => (i % 2 === 0 ? 'nothing' : t));
    const r = compareWithBootstrap(L, truth, good, bad, 300);
    expect(r.diff.value).toBeGreaterThan(0);
    expect(r.diff.ci.lo).toBeGreaterThan(0);
  });
});

describe('false triggers', () => {
  it('normal quantile is accurate', () => {
    expect(normalQuantile(0.975)).toBeCloseTo(1.96, 3);
    expect(normalQuantile(0.5)).toBeCloseTo(0, 6);
  });
  it('Poisson CI matches known values (0 -> [0, 3.69], 5 -> [1.62, 11.67])', () => {
    expect(poissonCI(0).hi).toBeCloseTo(3.689, 1);
    const c5 = poissonCI(5);
    expect(c5.lo).toBeCloseTo(1.623, 1);
    expect(c5.hi).toBeCloseTo(11.668, 1);
  });
  it('rate per 10 minutes and pass/fail against < 1 per 10 min', () => {
    const s = falseTriggerSummary(2, 40);
    expect(s.per10Min).toBeCloseTo(0.5);
    expect(s.pass).toBe(true);
    expect(falseTriggerSummary(3, 20).pass).toBe(false);
    expect(falseTriggerSummary(0, 0).pass).toBe(false);
  });
});

describe('latency and range', () => {
  it('latency median / p90 / pass', () => {
    const s = latencyStats([100, 110, 120, 130, 140, 150, 160, 170, 180, 400]);
    expect(s.median).toBeCloseTo(145);
    expect(s.p90).toBeCloseTo(202, 0);
    expect(s.max).toBe(400);
    expect(s.pass).toBe(true);
    expect(latencyStats([]).pass).toBe(false);
  });
  it('range summary per distance', () => {
    const trials = [
      ...Array.from({ length: 10 }, (_, i) => ({ distanceCm: 10, expected: 'push', detected: i < 9 ? 'push' : null })),
      ...Array.from({ length: 10 }, (_, i) => ({ distanceCm: 50, expected: 'push', detected: i < 5 ? 'push' : i < 7 ? 'pull' : null })),
    ];
    const r = rangeSummary(trials);
    expect(r[0]).toMatchObject({ distanceCm: 10, correct: 9, missed: 1, wrong: 0, pass: true });
    expect(r[1]).toMatchObject({ distanceCm: 50, correct: 5, wrong: 2, missed: 3, pass: false });
  });
});
