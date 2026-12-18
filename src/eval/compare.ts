/**
 * Comparing detectors on the same test set, pipeline-level (EVAL_PLAN §2):
 * samples where the shared segmenter never triggered are "nothing" for every
 * detector. Also: optional tuning of the rule thresholds on TRAINING groups only,
 * so the baseline gets the same data access as the model (a fair fight).
 */

import type { Sample } from '../data/dataset';
import { DEFAULT_RULE_CONFIG, type GestureLabel, type RuleConfig } from '../gestures/rules';
import { classifySampleWithRules, type WindowFeatureContext } from '../gestures/windows';
import {
  accuracy, compareWithBootstrap, confusionMatrix, confusionMarkdown, macroAccuracy, macroF1, markdownTable, pct, perClassStats,
  type ClassStats, type Confusion,
} from './metrics';

export interface DetectorEval {
  name: string;
  pred: GestureLabel[];
  confusion: Confusion<GestureLabel>;
  accuracy: number;
  macroAccuracy: number;
  macroF1: number;
  perClass: ClassStats[];
}

export function evaluatePredictions(name: string, labels: GestureLabel[], truth: GestureLabel[], pred: GestureLabel[]): DetectorEval {
  const confusion = confusionMatrix(labels, truth, pred);
  return { name, pred, confusion, accuracy: accuracy(confusion), macroAccuracy: macroAccuracy(confusion), macroF1: macroF1(confusion), perClass: perClassStats(confusion) };
}

/** Pipeline-level predictions: no_episode samples are "nothing" without asking the detector. */
export function pipelinePredict(samples: Sample[], predictEpisode: (s: Sample, index: number) => GestureLabel): GestureLabel[] {
  return samples.map((s, i) => (s.source === 'no_episode' ? 'nothing' : predictEpisode(s, i)));
}

export function rulePredictions(samples: Sample[], ctx: (s: Sample) => WindowFeatureContext, rules: Partial<RuleConfig>): GestureLabel[] {
  return pipelinePredict(samples, (s) => classifySampleWithRules(s, ctx(s), rules).label);
}

export const RULE_GRID = {
  onScore: [4, 6, 9, 12],
  dirRatio: [1.3, 1.5, 1.8, 2.2, 3],
  swipeMinLagMs: [40, 60, 90],
};

/** Grid search of rule thresholds maximising macro accuracy on the given (training) samples. */
export function tuneRuleConfig(
  samples: Sample[], labels: GestureLabel[], ctx: (s: Sample) => WindowFeatureContext, base: Partial<RuleConfig> = {}, stereo = false,
): { config: Partial<RuleConfig>; macroAccuracy: number; tried: number } {
  const truth = samples.map((s) => s.label);
  let best: { config: Partial<RuleConfig>; macroAccuracy: number } = { config: { ...base }, macroAccuracy: -1 };
  let tried = 0;
  for (const onScore of RULE_GRID.onScore) {
    for (const dirRatio of RULE_GRID.dirRatio) {
      for (const swipeMinLagMs of stereo ? RULE_GRID.swipeMinLagMs : [DEFAULT_RULE_CONFIG.swipeMinLagMs]) {
        const config = { ...base, onScore, dirRatio, swipeMinLagMs };
        const m = macroAccuracy(confusionMatrix(labels, truth, rulePredictions(samples, ctx, config)));
        tried++;
        if (m > best.macroAccuracy) best = { config, macroAccuracy: m };
      }
    }
  }
  return { ...best, tried };
}

export interface ComparisonReport {
  labels: GestureLabel[];
  n: number;
  counts: Record<string, number>;
  model: DetectorEval;
  rules: DetectorEval;
  bootstrap: ReturnType<typeof compareWithBootstrap<GestureLabel>>;
}

export function compareDetectors(labels: GestureLabel[], truth: GestureLabel[], modelPred: GestureLabel[], rulesPred: GestureLabel[]): ComparisonReport {
  const counts: Record<string, number> = {};
  for (const t of truth) counts[t] = (counts[t] ?? 0) + 1;
  return {
    labels, n: truth.length, counts,
    model: evaluatePredictions('Learned model', labels, truth, modelPred),
    rules: evaluatePredictions('Rule baseline', labels, truth, rulesPred),
    bootstrap: compareWithBootstrap(labels, truth, modelPred, rulesPred, 1000, 7),
  };
}

export function comparisonMarkdown(r: ComparisonReport, context: string): string {
  const b = r.bootstrap;
  const ci = (c: { lo: number; hi: number }) => `${pct(c.lo)} to ${pct(c.hi)}`;
  const lines = [
    `### Held-out test results (${context})`,
    '',
    `Test samples: ${r.n} (${r.labels.map((l) => `${l} ${r.counts[l] ?? 0}`).join(', ')}). Pipeline-level: missed episodes count as "nothing".`,
    '',
    markdownTable(
      ['Detector', 'Macro accuracy (95% CI)', 'Macro-F1', 'Accuracy'],
      [
        [r.model.name, `${pct(r.model.macroAccuracy)} (${ci(b.a.ci)})`, pct(r.model.macroF1), pct(r.model.accuracy)],
        [r.rules.name, `${pct(r.rules.macroAccuracy)} (${ci(b.b.ci)})`, pct(r.rules.macroF1), pct(r.rules.accuracy)],
      ],
    ),
    '',
    `Model minus rules, macro accuracy: ${pct(b.diff.value)} (95% paired bootstrap CI ${ci(b.diff.ci)}). ` +
      (b.diff.ci.lo > 0 ? 'The model beats the baseline (CI excludes zero).' : b.diff.ci.hi < 0 ? 'The baseline beats the model (CI excludes zero).' : 'No significant difference (CI includes zero).'),
    '',
    markdownTable(
      ['Class', 'Support', 'Model recall', 'Model precision', 'Rules recall', 'Rules precision'],
      r.labels.map((l, i) => [l, r.model.perClass[i].support, pct(r.model.perClass[i].recall), pct(r.model.perClass[i].precision), pct(r.rules.perClass[i].recall), pct(r.rules.perClass[i].precision)]),
    ),
    '',
    '**Model confusion matrix**',
    '',
    confusionMarkdown(r.model.confusion),
    '',
    '**Rule baseline confusion matrix**',
    '',
    confusionMarkdown(r.rules.confusion),
  ];
  return lines.join('\n');
}
