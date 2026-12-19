/** Training page: load datasets, split by group, train the CNN, compare with the rules on the same test set, save. */

import { BAND_BINS, WINDOW_FRAMES, mergeDatasets, validateDataset, type Dataset, type Sample, type SessionMeta } from '../data/dataset';
import { autoSplit, checkSplit, findLeakage, groupSessions, logoFolds, samplesForSplit, type Assignment, type SplitName } from '../data/split';
import { DataStore } from '../data/store';
import { compareDetectors, comparisonMarkdown, pipelinePredict, rulePredictions, tuneRuleConfig, type ComparisonReport } from '../eval/compare';
import { pct } from '../eval/metrics';
import {
  TFJS_VERSION, downloadModelFiles, predictProbs, saveModelToBrowser, trainModel, type EpochLog, type ModelMeta,
} from '../gestures/model';
import { chooseThreshold, computeNormStats, decide, sampleToInput, standardize } from '../gestures/model-data';
import { DEFAULT_RULE_CONFIG, labelsForMode, type GestureLabel, type RuleConfig } from '../gestures/rules';
import { loadTf, type Tf } from '../gestures/tf-loader';
import type { WindowFeatureContext } from '../gestures/windows';
import { $, downloadText, escapeHtml, mountFooter, mountHeader } from '../ui/shell';
import { fitCanvas } from '../viz/canvas';

mountHeader('train');
mountFooter();

let dataset: Dataset | null = null;
let assign: Assignment = {};
let stopRequested = false;
let last: { model: unknown; meta: ModelMeta; report: ComparisonReport; markdown: string } | null = null;

const mode = () => ($('#mode') as HTMLSelectElement).value as 'mono' | 'stereo';

/** Sessions of the current mode that share the most common audio configuration (others can't be mixed). */
function usableSessions(): { sessions: SessionMeta[]; excluded: SessionMeta[] } {
  if (!dataset) return { sessions: [], excluded: [] };
  const ofMode = dataset.sessions.filter((s) => s.mode === mode());
  const cfg = (s: SessionMeta) => `${s.sampleRate}/${s.fftSize}/${s.hop}/${s.carriers.length}`;
  const counts = new Map<string, number>();
  for (const s of ofMode) counts.set(cfg(s), (counts.get(cfg(s)) ?? 0) + 1);
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  return { sessions: ofMode.filter((s) => cfg(s) === best), excluded: ofMode.filter((s) => cfg(s) !== best) };
}

function usableSamples(sessions: SessionMeta[]): Sample[] {
  const ids = new Set(sessions.map((s) => s.id));
  const labels = new Set(labelsForMode(mode()));
  return (dataset?.samples ?? []).filter((x) => ids.has(x.sessionId) && labels.has(x.label));
}

function setDataset(d: Dataset, note: string): void {
  dataset = d;
  assign = {};
  $('#load-status').textContent = note;
  renderGroups();
}

$('#files').addEventListener('change', async (e) => {
  const files = Array.from((e.target as HTMLInputElement).files ?? []);
  const ok: Dataset[] = [];
  const errs: string[] = [];
  for (const f of files) {
    try {
      const v = validateDataset(JSON.parse(await f.text()));
      if (v.ok) ok.push(v.dataset);
      else errs.push(`${f.name}: ${v.error}`);
    } catch (err) {
      errs.push(`${f.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const { dataset: merged, duplicates } = mergeDatasets(...(dataset ? [dataset] : []), ...ok);
  setDataset(merged, `Loaded ${merged.sessions.length} session(s), ${merged.samples.length} samples${duplicates ? ` (${duplicates} duplicates skipped)` : ''}.${errs.length ? ` Problems: ${errs.join('; ')}` : ''}`);
});

$('#from-browser').addEventListener('click', async () => {
  const store = await DataStore.open();
  const d = await store.exportDataset();
  setDataset(d, `Loaded ${d.sessions.length} session(s), ${d.samples.length} samples from this browser.`);
});

$('#mode').addEventListener('change', () => { assign = {}; renderGroups(); });

function renderGroups(): void {
  const { sessions, excluded } = usableSessions();
  const samples = usableSamples(sessions);
  const groups = groupSessions(sessions, samples);
  if (!groups.length) {
    $('#groups').innerHTML = `<tr><td colspan="4" class="muted">No ${mode()} sessions in the loaded data.</td></tr>`;
    updateCheck([]);
    return;
  }
  if (Object.keys(assign).length === 0 && groups.length >= 2) assign = autoSplit(groups.map((g) => g.key), Number(($('#seed') as HTMLInputElement).value) || 1);
  $('#groups').innerHTML = groups.map((g) => `<tr><td>${escapeHtml(g.key)}</td><td class="num">${g.sessionIds.length}</td><td class="num">${g.samples}</td>
    <td><select data-group="${escapeHtml(g.key)}">${(['train', 'val', 'test'] as SplitName[]).map((s) => `<option value="${s}" ${assign[g.key] === s ? 'selected' : ''}>${s}</option>`).join('')}</select></td></tr>`).join('');
  document.querySelectorAll<HTMLSelectElement>('[data-group]').forEach((sel) =>
    sel.addEventListener('change', () => { assign[sel.dataset.group!] = sel.value as SplitName; updateCheck(groups.map((g) => g.key)); }),
  );
  updateCheck(groups.map((g) => g.key));
  if (excluded.length) $('#split-check').insertAdjacentHTML('beforeend', `<div class="notice warn">${excluded.length} session(s) recorded with a different sample rate / FFT setting were left out (they can't be mixed in one model).</div>`);
}

function updateCheck(keys: string[]): void {
  const c = keys.length ? checkSplit(assign, keys) : { ok: false, errors: [keys.length === 0 ? 'No groups.' : ''], warnings: [] };
  if (keys.length === 1) c.errors = ['Only one group: an honest test needs at least 2 groups (a different room, laptop or person). Record another session first.'];
  $('#split-check').innerHTML = [...c.errors.map((e) => `<div class="notice bad">${escapeHtml(e)}</div>`), ...c.warnings.map((w) => `<div class="notice warn">${escapeHtml(w)}</div>`)].join('');
  ($('#train') as HTMLButtonElement).disabled = !c.ok || keys.length < 2;
  ($('#logo') as HTMLButtonElement).disabled = keys.length < 3;
}

$('#auto-split').addEventListener('click', () => {
  const { sessions } = usableSessions();
  const keys = groupSessions(sessions, []).map((g) => g.key);
  try {
    assign = autoSplit(keys, Number(($('#seed') as HTMLInputElement).value) || 1);
  } catch (err) {
    $('#split-check').innerHTML = `<div class="notice bad">${escapeHtml(err instanceof Error ? err.message : String(err))}</div>`;
    return;
  }
  renderGroups();
});

// --- the core: train on one split, evaluate on its test groups ---------------------------

interface RunResult {
  model: unknown;
  meta: ModelMeta;
  truth: GestureLabel[];
  modelPred: GestureLabel[];
  rulesPred: GestureLabel[];
  rulesConfig: Partial<RuleConfig>;
  history: EpochLog[];
  bestEpoch: number;
  splitKeys: Record<SplitName, string[]>;
}

async function runSplit(tf: Tf, a: Assignment, onEpoch: (l: EpochLog) => void): Promise<RunResult> {
  const { sessions } = usableSessions();
  const samples = usableSamples(sessions);
  const labels = labelsForMode(mode());
  const sp = (n: SplitName) => samplesForSplit(samples, sessions, a, n);
  const parts = { train: sp('train'), val: sp('val'), test: sp('test') };
  const leaks = findLeakage(parts, sessions);
  if (leaks.length) throw new Error(`Leakage check failed for: ${leaks.join(', ')}`);
  if (!parts.train.length || !parts.test.length) throw new Error('Train and test splits must both contain samples.');

  const sessionOf = new Map(sessions.map((s) => [s.id, s]));
  const ref = sessions[0];
  const nCarriers = ref.carriers.length;
  const channels = nCarriers * BAND_BINS;
  const ctx = (s: Sample): WindowFeatureContext => {
    const m = sessionOf.get(s.sessionId)!;
    return { binHz: m.sampleRate / m.fftSize, carriers: m.carriers, ...m.featureOptions };
  };
  const hopMs = (ref.hop / ref.sampleRate) * 1000;
  const labelIdx = (l: GestureLabel) => labels.indexOf(l);

  // Training only sees episode windows: the model is only ever asked about episodes live.
  const trainEp = parts.train.filter((s) => s.source === 'episode');
  const valEp = parts.val.filter((s) => s.source === 'episode');
  const rawTrain = trainEp.map(sampleToInput);
  const norm = computeNormStats(rawTrain, channels); // TRAIN ONLY
  const prep = (s: Sample) => standardize(sampleToInput(s), norm);
  const trainSet = { x: rawTrain.map((x) => standardize(x, norm)), y: trainEp.map((s) => labelIdx(s.label)) };
  const valSet = valEp.length ? { x: valEp.map(prep), y: valEp.map((s) => labelIdx(s.label)) } : null;

  const { model, history, bestEpoch } = await trainModel(tf, trainSet, valSet, labels, WINDOW_FRAMES, channels, {
    maxEpochs: Number(($('#epochs') as HTMLInputElement).value) || 80,
    patience: Number(($('#patience') as HTMLInputElement).value) || 10,
    augmentShift: ($('#augment') as HTMLInputElement).checked ? 2 : 0,
    onEpoch, shouldStop: () => stopRequested,
  });

  // "Nothing" threshold on VALIDATION (pipeline-level: no_episode samples are fixed to nothing).
  let threshold = 0.5;
  if (parts.val.length) {
    const nothingOneHot = labels.map((l) => (l === 'nothing' ? 1 : 0));
    const valProbs = predictProbs(tf, model, parts.val.map((s) => (s.source === 'episode' ? prep(s) : new Float32Array(WINDOW_FRAMES * channels))), WINDOW_FRAMES, channels)
      .map((p, i) => (parts.val[i].source === 'episode' ? p : nothingOneHot));
    threshold = chooseThreshold(valProbs, parts.val.map((s) => s.label), labels).threshold;
  }

  // Test: model and rules on exactly the same samples.
  const testEp = parts.test.map((s) => (s.source === 'episode' ? prep(s) : null));
  const probs = predictProbs(tf, model, testEp.filter((x): x is Float32Array => x !== null), WINDOW_FRAMES, channels);
  let k = 0;
  const probByIndex = testEp.map((x) => (x ? probs[k++] : null));
  const modelPred = pipelinePredict(parts.test, (_s, i) => decide(probByIndex[i]!, labels, threshold).label);

  let rulesConfig: Partial<RuleConfig> = { hopMs };
  if (($('#tune-rules') as HTMLInputElement).checked) {
    rulesConfig = tuneRuleConfig(parts.train, labels, ctx, { hopMs }, mode() === 'stereo').config; // TRAIN ONLY
  }
  const rulesPred = rulePredictions(parts.test, ctx, rulesConfig);

  const splitKeys = { train: [] as string[], val: [] as string[], test: [] as string[] };
  for (const [kk, v] of Object.entries(a)) splitKeys[v].push(kk);
  const meta: ModelMeta = {
    version: 1, mode: mode(), labels, frames: WINDOW_FRAMES, bins: BAND_BINS, carriers: nCarriers, channels, norm, threshold,
    fftSize: ref.fftSize, hop: ref.hop, sampleRate: ref.sampleRate, params: model.countParams(), trainedAt: new Date().toISOString(),
    tfjsVersion: TFJS_VERSION, splits: splitKeys,
  };
  return { model, meta, truth: parts.test.map((s) => s.label), modelPred, rulesPred, rulesConfig, history, bestEpoch, splitKeys };
}

// --- UI: train button ----------------------------------------------------------------------

function drawLoss(history: EpochLog[]): void {
  const canvas = $('#loss') as HTMLCanvasElement;
  const ctx = fitCanvas(canvas, 160);
  const W = canvas.width;
  const H = canvas.height;
  ctx.fillStyle = '#05070c';
  ctx.fillRect(0, 0, W, H);
  if (!history.length) return;
  const vals = history.flatMap((h) => [h.loss, h.valLoss ?? h.loss]).filter(Number.isFinite);
  const max = Math.max(...vals, 0.01);
  const x = (i: number) => (i / Math.max(1, history.length - 1)) * (W - 20) + 10;
  const y = (v: number) => H - 10 - (v / max) * (H - 20);
  const line = (key: 'loss' | 'valLoss', color: string) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    history.forEach((h, i) => { const v = h[key]; if (v === null) return; if (i === 0) ctx.moveTo(x(i), y(v)); else ctx.lineTo(x(i), y(v)); });
    ctx.stroke();
  };
  line('loss', '#5eead4');
  line('valLoss', '#a78bfa');
  ctx.fillStyle = '#9aa5c0';
  ctx.font = `${12 * (W / canvas.clientWidth)}px system-ui`;
  ctx.fillText('training loss (teal) · validation loss (violet)', 14, 18);
}

function heatTable(title: string, r: ComparisonReport['model']): string {
  const max = Math.max(1, ...r.confusion.matrix.flat());
  return `<div><h3>${escapeHtml(title)}</h3><table style="font-size:0.85rem"><thead><tr><th>true ↓ / predicted →</th>${r.confusion.labels.map((l) => `<th class="num">${l}</th>`).join('')}</tr></thead><tbody>
    ${r.confusion.matrix.map((row, i) => `<tr><th>${r.confusion.labels[i]}</th>${row.map((v, j) => `<td class="num" style="background:rgba(${i === j ? '94,234,212' : '248,113,113'},${(v / max) * 0.55})">${v}</td>`).join('')}</tr>`).join('')}
    </tbody></table><p class="muted" style="font-size:0.85rem">Macro accuracy ${pct(r.macroAccuracy)} · macro-F1 ${pct(r.macroF1)} · accuracy ${pct(r.accuracy)}</p></div>`;
}

function renderReport(el: HTMLElement, report: ComparisonReport, extra: string): void {
  const b = report.bootstrap;
  const verdict = b.diff.ci.lo > 0 ? '<span class="pill pass">model beats baseline</span>' : b.diff.ci.hi < 0 ? '<span class="pill fail">baseline beats model</span>' : '<span class="pill weak">no significant difference</span>';
  const target = report.model.macroAccuracy >= 0.9 ? '<span class="pill pass">meets ≥ 90% target</span>' : '<span class="pill fail">below 90% target</span>';
  el.innerHTML = `
    ${extra}
    <p>Test samples: <strong>${report.n}</strong> (${report.labels.map((l) => `${l}: ${report.counts[l] ?? 0}`).join(', ')}). Missed episodes count as "nothing" for both detectors.</p>
    <p>Learned model macro accuracy <strong>${pct(report.model.macroAccuracy)}</strong> (95% CI ${pct(b.a.ci.lo)} to ${pct(b.a.ci.hi)}) ${target}<br/>
    Rule baseline macro accuracy <strong>${pct(report.rules.macroAccuracy)}</strong> (95% CI ${pct(b.b.ci.lo)} to ${pct(b.b.ci.hi)})<br/>
    Difference ${pct(b.diff.value)} (95% paired CI ${pct(b.diff.ci.lo)} to ${pct(b.diff.ci.hi)}) ${verdict}</p>
    <div class="grid two">${heatTable('Learned model', report.model)}${heatTable('Rule baseline', report.rules)}</div>
    <h3 style="margin-top:1rem">Per class</h3>
    <table><thead><tr><th>Class</th><th class="num">Support</th><th class="num">Model recall</th><th class="num">Model precision</th><th class="num">Model F1</th><th class="num">Rules recall</th><th class="num">Rules precision</th><th class="num">Rules F1</th></tr></thead><tbody>
    ${report.labels.map((l, i) => { const m = report.model.perClass[i]; const r = report.rules.perClass[i]; return `<tr><td>${l}</td><td class="num">${m.support}</td><td class="num">${pct(m.recall)}</td><td class="num">${pct(m.precision)}</td><td class="num">${pct(m.f1)}</td><td class="num">${pct(r.recall)}</td><td class="num">${pct(r.precision)}</td><td class="num">${pct(r.f1)}</td></tr>`; }).join('')}
    </tbody></table>`;
}

function setBusy(busy: boolean): void {
  ($('#train') as HTMLButtonElement).disabled = busy;
  ($('#logo') as HTMLButtonElement).disabled = busy;
  ($('#stop-train') as HTMLButtonElement).disabled = !busy;
}

$('#stop-train').addEventListener('click', () => { stopRequested = true; });

$('#train').addEventListener('click', async () => {
  stopRequested = false;
  setBusy(true);
  const status = $('#train-status');
  try {
    status.textContent = `Loading TensorFlow.js ${TFJS_VERSION}…`;
    const tf = await loadTf();
    const history: EpochLog[] = [];
    const r = await runSplit(tf, assign, (l) => {
      history.push(l);
      drawLoss(history);
      status.textContent = `Epoch ${l.epoch}: loss ${l.loss.toFixed(3)}${l.valLoss !== null ? `, validation loss ${l.valLoss.toFixed(3)}, validation accuracy ${pct(l.valAcc)}` : ''}`;
    });
    status.textContent = `Done. Best epoch ${r.bestEpoch} of ${r.history.length}. ${r.meta.params.toLocaleString()} parameters. "Nothing" threshold ${r.meta.threshold.toFixed(2)} (chosen on validation).`;
    const report = compareDetectors(r.meta.labels, r.truth, r.modelPred, r.rulesPred);
    r.meta.testSummary = { macroAccuracy: report.model.macroAccuracy, rulesMacroAccuracy: report.rules.macroAccuracy, n: report.n };
    const splitHtml = `<p class="muted">Train groups: ${r.splitKeys.train.map(escapeHtml).join('; ') || '–'}<br/>Validation groups: ${r.splitKeys.val.map(escapeHtml).join('; ') || '– (none)'}<br/>Test groups: ${r.splitKeys.test.map(escapeHtml).join('; ')}<br/>
      Rule thresholds: ${escapeHtml(JSON.stringify({ onScore: r.rulesConfig.onScore ?? DEFAULT_RULE_CONFIG.onScore, dirRatio: r.rulesConfig.dirRatio ?? DEFAULT_RULE_CONFIG.dirRatio, swipeMinLagMs: r.rulesConfig.swipeMinLagMs ?? DEFAULT_RULE_CONFIG.swipeMinLagMs }))} ${($('#tune-rules') as HTMLInputElement).checked ? '(tuned on training groups)' : '(defaults)'}</p>`;
    renderReport($('#results'), report, splitHtml);
    $('#results-card').classList.remove('hidden');
    const context = `${r.meta.mode}, real data, test groups: ${r.splitKeys.test.join('; ')}`;
    last = { model: r.model, meta: r.meta, report, markdown: comparisonMarkdown(report, context) };
  } catch (err) {
    status.innerHTML = `<span style="color:var(--bad)">${escapeHtml(err instanceof Error ? err.message : String(err))}</span>`;
    console.error(err);
  } finally {
    setBusy(false);
  }
});

$('#logo').addEventListener('click', async () => {
  stopRequested = false;
  setBusy(true);
  const status = $('#train-status');
  try {
    const tf = await loadTf();
    const { sessions } = usableSessions();
    const keys = groupSessions(sessions, []).map((g) => g.key);
    const folds = logoFolds(keys);
    const truth: GestureLabel[] = [];
    const mp: GestureLabel[] = [];
    const rp: GestureLabel[] = [];
    for (let i = 0; i < folds.length && !stopRequested; i++) {
      const testKey = Object.entries(folds[i]).find(([, v]) => v === 'test')![0];
      status.textContent = `Fold ${i + 1}/${folds.length}: testing on "${testKey}"…`;
      const r = await runSplit(tf, folds[i], () => {});
      truth.push(...r.truth);
      mp.push(...r.modelPred);
      rp.push(...r.rulesPred);
      (r.model as { dispose(): void }).dispose();
    }
    const report = compareDetectors(labelsForMode(mode()), truth, mp, rp);
    renderReport($('#logo-results'), report, `<p class="muted">${folds.length} folds; each group was the test set once (the next group was validation). Predictions pooled across folds.</p>`);
    $('#logo-card').classList.remove('hidden');
    status.textContent = 'Cross-validation done.';
  } catch (err) {
    status.innerHTML = `<span style="color:var(--bad)">${escapeHtml(err instanceof Error ? err.message : String(err))}</span>`;
  } finally {
    setBusy(false);
  }
});

$('#save-browser').addEventListener('click', async () => {
  if (!last) return;
  try {
    await saveModelToBrowser(last.model, last.meta);
    $('#save-status').textContent = `Saved. On the Try it page, open Advanced and choose "Learned model" (${last.meta.mode} mode).`;
  } catch (err) {
    $('#save-status').textContent = err instanceof Error ? err.message : String(err);
  }
});

$('#download-model').addEventListener('click', async () => {
  if (last) await downloadModelFiles(last.model, last.meta, (n, t) => downloadText(n, t));
});

$('#download-results').addEventListener('click', () => {
  if (!last) return;
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  downloadText(`bat-mode-train-results-${stamp}.json`, JSON.stringify({ meta: { ...last.meta, norm: undefined }, report: last.report }, null, 2));
  downloadText(`bat-mode-train-results-${stamp}.md`, last.markdown, 'text/markdown');
});

