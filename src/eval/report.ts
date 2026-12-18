/**
 * Evaluation results (false triggers, latency, range) as data, and as a
 * Markdown report with pass/fail against the EVAL_PLAN.md targets. Pure.
 */

import { falseTriggerSummary, latencyStats, markdownTable, pct, rangeSummary, type RangeTrial } from './metrics';
import { runTriggers, typingGuardSummary, type TypingGuardRun } from './typing-guard';

export interface DeviceInfo {
  laptop: string;
  personId: string;
  room: string;
  browser: string;
  sampleRate: number;
  mode: 'mono' | 'stereo';
  carriers: number[];
  medianSnrDb: number | null;
  detector: 'rules' | 'model';
}

export interface FalseTriggerRun {
  activity: string;
  minutes: number;
  events: { atSec: number; label: string }[];
}

export interface LatencySample {
  label: string;
  totalMs: number;
  /** Part of the latency that is the deliberate end-of-gesture wait plus frame timing (audio clock). */
  algorithmicMs: number;
}

export interface EvalResults {
  kind: 'bat-mode-eval';
  version: 1;
  createdAt: string;
  device: DeviceInfo;
  falseTriggers: FalseTriggerRun[];
  latency: LatencySample[];
  range: RangeTrial[];
  /** Desktop-control typing test (added later; missing in results saved before it existed). */
  typingGuard?: TypingGuardRun[];
}

export function emptyResults(device: DeviceInfo): EvalResults {
  return { kind: 'bat-mode-eval', version: 1, createdAt: new Date().toISOString(), device, falseTriggers: [], latency: [], range: [], typingGuard: [] };
}

const yesNo = (pass: boolean) => (pass ? 'PASS' : 'FAIL');

export function evalMarkdown(r: EvalResults): string {
  const d = r.device;
  const out: string[] = [
    `### Live evaluation: ${d.laptop || 'unknown laptop'} (${d.mode}, ${d.detector === 'model' ? 'learned model' : 'rule baseline'})`,
    '',
    `Person ${d.personId || '?'} · room ${d.room || '?'} · ${d.sampleRate} Hz · tone(s) ${d.carriers.join(' + ')} Hz` +
      `${d.medianSnrDb !== null ? ` (${d.medianSnrDb.toFixed(0)} dB above noise)` : ''} · ${d.browser} · ${r.createdAt.slice(0, 10)}. Real data.`,
    '',
  ];

  const rows: (string | number)[][] = [];
  if (r.falseTriggers.length) {
    const minutes = r.falseTriggers.reduce((a, x) => a + x.minutes, 0);
    const triggers = r.falseTriggers.reduce((a, x) => a + x.events.length, 0);
    const s = falseTriggerSummary(triggers, minutes);
    const enough = minutes >= 30 ? '' : ' (needs >= 30 min to support the claim)';
    rows.push(['False triggers / 10 min', '< 1', `${s.per10Min.toFixed(2)} (95% CI ${s.per10MinCI.lo.toFixed(2)}-${s.per10MinCI.hi.toFixed(2)}; ${triggers} in ${minutes.toFixed(1)} min)`, yesNo(s.pass) + enough]);
  } else rows.push(['False triggers / 10 min', '< 1', 'pending real data', '–']);
  if (r.latency.length) {
    const s = latencyStats(r.latency.map((x) => x.totalMs));
    rows.push(['Latency, median (energy end -> action)', '< 150 ms', `${s.median.toFixed(0)} ms (p90 ${s.p90.toFixed(0)}, max ${s.max.toFixed(0)}, n=${s.n})`, yesNo(s.pass)]);
  } else rows.push(['Latency, median (energy end -> action)', '< 150 ms', 'pending real data', '–']);
  const range = rangeSummary(r.range);
  for (const cm of [10, 25, 50]) {
    const row = range.find((x) => x.distanceCm === cm);
    rows.push([`Detection rate at ${cm} cm`, '>= 80%', row ? `${pct(row.rate, 0)} (${row.correct}/${row.trials}; ${row.wrong} wrong, ${row.missed} missed)` : 'pending real data', row ? yesNo(row.pass) : '–']);
  }
  const tg = typingGuardSummary(r.typingGuard ?? []);
  const rate = (s: { per10Min: number; per10MinCI: { lo: number; hi: number }; triggers: number }) =>
    `${s.per10Min.toFixed(2)} (95% CI ${s.per10MinCI.lo.toFixed(2)}-${s.per10MinCI.hi.toFixed(2)}; ${s.triggers} in ${tg!.minutes.toFixed(1)} min)`;
  if (tg) {
    const enough = tg.minutes >= 30 ? '' : ' (needs >= 30 min to support the claim)';
    rows.push(['Typing: would-be triggers / 10 min, guard OFF', '(baseline)', rate(tg.guardOff), '–']);
    rows.push(['Typing: would-be triggers / 10 min, guard ON', '< 1', rate(tg.guardOn), yesNo(tg.guardOn.pass) + enough]);
  } else {
    rows.push(['Typing: would-be triggers / 10 min, guard OFF', '(baseline)', 'pending real data', '–']);
    rows.push(['Typing: would-be triggers / 10 min, guard ON', '< 1', 'pending real data', '–']);
  }
  out.push(markdownTable(['Metric', 'Target', 'Result', 'Verdict'], rows));

  if (r.falseTriggers.length) {
    out.push('', '**False triggers by activity**', '');
    out.push(markdownTable(['Activity', 'Minutes', 'Triggers', 'Per 10 min'], r.falseTriggers.map((x) => [x.activity, x.minutes.toFixed(1), x.events.length, (x.minutes ? (x.events.length * 10) / x.minutes : 0).toFixed(2)])));
  }
  if (tg && r.typingGuard) {
    out.push('', '**Typing false-trigger test (desktop control)**: one recording per run, replayed with the typing guard OFF and ON (cooldown on in both).', '');
    out.push(markdownTable(['Run', 'Idle source', 'Minutes', 'Guard / cooldown (ms)', 'Gestures detected', 'Would fire, guard OFF', 'Would fire, guard ON'],
      r.typingGuard.map((run, i) => {
        const t = runTriggers(run);
        return [i + 1, run.source === 'helper' ? 'macOS (helper)' : 'this page only', run.minutes.toFixed(1), `${run.typingGuardMs} / ${run.cooldownMs}`, t.detected, t.guardOff, t.guardOn];
      })));
    if (tg.sources.includes('page')) out.push('', '"this page only" runs saw key presses only inside the eval page (helper not connected), so they only cover typing in that box.');
  }
  if (r.latency.length) {
    const alg = latencyStats(r.latency.map((x) => x.algorithmicMs));
    out.push('', `Of the latency, the median deliberate end-of-gesture wait plus frame timing (audio clock) was ${alg.median.toFixed(0)} ms. OS audio input latency is not included (not observable from the browser).`);
  }
  return out.join('\n');
}
