/** Evaluation page: (a) false triggers, (b) latency, (c) range, (d) typing guard. Exports JSON + Markdown. */

import { DEFAULT_VOLUME } from '../audio/engine';
import type { ToneMode } from '../audio/types';
import { safeGetJSON, safeSetJSON } from '../data/safe-storage';
import { median } from '../dsp/features';
import { latencyStats } from '../eval/metrics';
import { emptyResults, evalMarkdown, type DeviceInfo, type EvalResults } from '../eval/report';
import { loadModelFromBrowser, makeModelClassifier, modelCompatibility } from '../gestures/model';
import { GESTURE_LABELS } from '../actions';
import type { GestureLabel } from '../gestures/rules';
import { LiveSession, type LiveGesture } from '../live';
import { $, createControlBar, downloadText, escapeHtml, mountFooter, mountHeader } from '../ui/shell';
import { HelperClient } from '../desktop/client';
import { NO_INPUT_IDLE_MS, runTriggers, type TypingEvent, type TypingGuardRun } from '../eval/typing-guard';

mountHeader('eval');
mountFooter();

const STORE_KEY = 'bat-mode:eval-results';
const session = new LiveSession();
let results: EvalResults = safeGetJSON<EvalResults>(STORE_KEY) ?? emptyResults(device());
let snrs: number[] = [];
let activeTest: 'ft' | 'lat' | 'rg' | 'tg' | null = null;
let stopTest: (() => void) | null = null;

function val(id: string): string {
  return ($(id) as HTMLInputElement).value.trim();
}

function device(): DeviceInfo {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Other';
  return {
    laptop: document.querySelector<HTMLInputElement>('#e-laptop')?.value.trim() ?? '',
    personId: document.querySelector<HTMLInputElement>('#e-person')?.value.trim() ?? '',
    room: document.querySelector<HTMLInputElement>('#e-room')?.value.trim() ?? '',
    browser,
    sampleRate: session.running ? session.engine.sampleRate : 0,
    mode: (document.querySelector<HTMLSelectElement>('#e-mode')?.value as ToneMode) ?? 'mono',
    carriers: session.carriers.slice(),
    medianSnrDb: snrs.length ? median(snrs) : null,
    detector: (document.querySelector<HTMLSelectElement>('#e-detector')?.value as 'rules' | 'model') ?? 'rules',
  };
}

function save(): void {
  results.device = { ...device(), laptop: device().laptop || results.device.laptop };
  safeSetJSON(STORE_KEY, results);
  $('#report').textContent = evalMarkdown(results);
}

function setButtons(): void {
  const ready = session.running && session.tonesPlaying;
  ($('#ft-start') as HTMLButtonElement).disabled = !ready || activeTest !== null;
  ($('#lat-start') as HTMLButtonElement).disabled = !ready || activeTest !== null;
  ($('#rg-start') as HTMLButtonElement).disabled = !ready || activeTest !== null;
  ($('#tg-start') as HTMLButtonElement).disabled = !ready || activeTest !== null;
  ($('#tg-stop') as HTMLButtonElement).disabled = activeTest !== 'tg';
  ($('#ft-stop') as HTMLButtonElement).disabled = activeTest !== 'ft';
  ($('#lat-stop') as HTMLButtonElement).disabled = activeTest !== 'lat';
  ($('#rg-stop') as HTMLButtonElement).disabled = activeTest !== 'rg';
  for (const id of ['#e-mode', '#e-detector']) ($(id) as HTMLSelectElement).disabled = session.running;
}

const bar = createControlBar({
  initialVolume: DEFAULT_VOLUME,
  onVolume: (v) => session.setVolume(v),
  async onStart() {
    bar.setStatus('Starting microphone...', 'warn');
    await session.startAudio({ volume: Number(bar.volumeInput.value) / 100 });
    bar.setRunning(true);
    const { verdict } = await session.ensureCalibration({ onStart: (f, i, n) => bar.setStatus(`Calibrating ${f} Hz (${i + 1}/${n}): keep still`, 'warn') });
    if (!verdict.supported) {
      $('#e-status').innerHTML = `<div class="notice bad">Unsupported hardware: ${verdict.reasons.map(escapeHtml).join(' ')} (Record this laptop as a failure in the README.)</div>`;
      bar.setStatus('Unsupported hardware', 'error');
      return;
    }
    const mode = val('#e-mode') as ToneMode;
    session.setMode(mode);
    session.classifier = null;
    if (val('#e-detector') === 'model') {
      const loaded = await loadModelFromBrowser(mode);
      const problems = loaded
        ? modelCompatibility(loaded.meta, { mode, carriers: session.carriers.length, fftSize: session.engine.fftSize, hop: session.engine.hop, sampleRate: session.engine.sampleRate })
        : [`no saved ${mode} model (train one on the Train page and click "Save model")`];
      if (problems.length || !loaded) {
        $('#e-status').innerHTML = `<div class="notice bad">Learned model unavailable: ${escapeHtml(problems.join('; '))}. Stop, switch the detector to "Rule baseline", or train a model.</div>`;
        await session.stop();
        bar.setRunning(false);
        bar.setStatus('Stopped', 'idle');
        setButtons();
        return;
      }
      session.classifier = makeModelClassifier(loaded.tf, loaded.model, loaded.meta);
    }
    $('#e-status').innerHTML = `<div class="notice good">Running ${mode} at ${session.carriers.join(' + ')} Hz with the ${val('#e-detector') === 'model' ? 'learned model' : 'rule baseline'}.</div>`;
    bar.setStatus('Ready: choose a test', 'live');
    setButtons();
  },
  async onStop() {
    stopTest?.();
    await session.stop();
    setButtons();
  },
});

session.onFrame(({ carriers, ready }) => {
  if (ready && snrs.length < 2000) snrs.push(median(carriers.map((c) => c.snrDb)));
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// --- (a) false triggers -----------------------------------------------------------------
$('#ft-start').addEventListener('click', () => {
  const minutes = Math.max(1, Number(val('#ft-minutes')) || 10);
  const started = performance.now();
  let activity = val('#ft-activity');
  let segStart = started;
  let events: { atSec: number; label: string }[] = [];
  const closeSegment = () => {
    const mins = (performance.now() - segStart) / 60000;
    if (mins > 0.05) results.falseTriggers.push({ activity, minutes: mins, events });
    events = [];
    segStart = performance.now();
  };
  const onAct = () => { closeSegment(); activity = val('#ft-activity'); };
  $('#ft-activity').addEventListener('change', onAct);
  let total = 0;
  const unsub = session.onGesture((g) => {
    total++;
    events.push({ atSec: (performance.now() - segStart) / 1000, label: g.label });
    $('#ft-count').textContent = `${total} trigger${total === 1 ? '' : 's'}`;
  });
  const timer = setInterval(() => {
    const el = (performance.now() - started) / 1000;
    $('#ft-status').textContent = `${Math.floor(el / 60)}:${String(Math.floor(el % 60)).padStart(2, '0')} of ${minutes}:00 · activity: ${activity}. Remember: no gestures!`;
    if (el >= minutes * 60) finish();
  }, 500);
  const finish = () => {
    clearInterval(timer);
    unsub();
    $('#ft-activity').removeEventListener('change', onAct);
    closeSegment();
    activeTest = null;
    stopTest = null;
    $('#ft-status').textContent = `Done. ${total} false trigger(s) recorded.`;
    save();
    setButtons();
  };
  $('#ft-count').textContent = '0 triggers';
  activeTest = 'ft';
  stopTest = finish;
  ($('#ft-stop') as HTMLButtonElement).onclick = finish;
  setButtons();
});

// --- (b) latency ------------------------------------------------------------------------
$('#lat-start').addEventListener('click', () => {
  const flash = $('#lat-flash');
  const before = results.latency.length;
  const unsub = session.onGesture((g: LiveGesture) => {
    // The "action": update the screen. Latency is measured when the action handler runs.
    flash.textContent = GESTURE_LABELS[g.label];
    const actionAt = performance.now();
    results.latency.push({ label: g.label, totalMs: actionAt - g.energyEndWallMs, algorithmicMs: g.firedAtMs - g.episode.energyEndMs });
    const s = latencyStats(results.latency.slice(before).map((x) => x.totalMs));
    $('#lat-status').textContent = `${s.n} gesture(s) this run · last ${(actionAt - g.energyEndWallMs).toFixed(0)} ms · median ${s.median.toFixed(0)} ms · p90 ${s.p90.toFixed(0)} ms`;
  });
  const finish = () => {
    unsub();
    activeTest = null;
    stopTest = null;
    save();
    setButtons();
  };
  activeTest = 'lat';
  stopTest = finish;
  ($('#lat-stop') as HTMLButtonElement).onclick = finish;
  $('#lat-status').textContent = 'Do a gesture…';
  setButtons();
});

// --- (c) range ----------------------------------------------------------------------------
$('#rg-start').addEventListener('click', async () => {
  const expected = val('#rg-gesture') as GestureLabel;
  const trials = Math.max(1, Number(val('#rg-trials')) || 20);
  let stopped = false;
  activeTest = 'rg';
  stopTest = () => { stopped = true; };
  ($('#rg-stop') as HTMLButtonElement).onclick = () => { stopped = true; };
  setButtons();
  const prompt = $('#rg-prompt');
  const sub = $('#rg-sub');
  const cont = $('#rg-continue');
  let detected: string | null = null;
  let listening = false;
  const unsub = session.onGesture((g) => { if (listening && detected === null) detected = g.label; });
  try {
    for (const cm of [10, 25, 50]) {
      if (stopped) break;
      prompt.textContent = `Move to ${cm} cm`;
      sub.textContent = `Place your hand ${cm} cm from the screen (use the ruler), then click continue.`;
      cont.classList.remove('hidden');
      await new Promise<void>((r) => { cont.onclick = () => r(); ($('#rg-stop') as HTMLButtonElement).addEventListener('click', () => r(), { once: true }); });
      cont.classList.add('hidden');
      for (let t = 0; t < trials && !stopped; t++) {
        for (let c = 3; c > 0 && !stopped; c--) {
          prompt.textContent = `${cm} cm · trial ${t + 1}/${trials} · ${c}`;
          sub.textContent = `Get ready to ${GESTURE_LABELS[expected].toLowerCase()}…`;
          await sleep(700);
        }
        if (stopped) break;
        detected = null;
        listening = true;
        prompt.textContent = `Go! ${GESTURE_LABELS[expected]}`;
        await sleep(2200);
        listening = false;
        results.range.push({ distanceCm: cm, expected, detected });
        sub.innerHTML = detected === expected ? '<span style="color:var(--good)">✓ detected</span>' : detected ? `<span style="color:var(--warn)">got ${escapeHtml(detected)}</span>` : '<span style="color:var(--bad)">missed</span>';
        save();
        await sleep(900);
      }
    }
    prompt.textContent = stopped ? 'Range test stopped.' : 'Range test complete.';
  } finally {
    unsub();
    cont.classList.add('hidden');
    activeTest = null;
    stopTest = null;
    setButtons();
  }
});

// --- (d) typing false-trigger test (desktop control) -------------------------------------------
$('#tg-start').addEventListener('click', async () => {
  const minutes = Math.max(1, Number(val('#tg-minutes')) || 10);
  const typingGuardMs = Math.max(100, Math.round(Number(val('#tg-guard')) || 1200));
  const cooldownMs = Math.max(0, Math.round(Number(val('#tg-cooldown')) || 800));
  activeTest = 'tg';
  setButtons();
  const token = safeGetJSON<string>('bat-mode:helper-token') ?? '';
  const client = new HelperClient((u, i) => fetch(u, i), () => token, undefined, location.origin);
  const st = token ? await client.status() : null;
  const source: TypingGuardRun['source'] = st?.ok ? 'helper' : 'page';
  $('#tg-source').innerHTML = source === 'helper'
    ? '<span style="color:var(--good)">Idle time from macOS via the helper:</span> type anywhere, in any app. No Mac actions are fired during this test.'
    : `<span style="color:var(--warn)">Helper not connected${st && !st.ok ? ` (${escapeHtml(st.message)})` : ''}:</span> only typing and mouse use inside this page are seen. Type in the box below.`;
  if (source === 'page') ($('#tg-text') as HTMLTextAreaElement).focus();

  let lastPageInput = -Infinity;
  const onInput = () => { lastPageInput = performance.now(); };
  const inputEvents = ['keydown', 'pointerdown', 'pointermove', 'wheel'] as const;
  inputEvents.forEach((ev) => window.addEventListener(ev, onInput, { capture: true, passive: true }));

  const started = performance.now();
  const events: TypingEvent[] = [];
  const showCount = () => {
    const t = runTriggers({ startedAt: '', minutes, source, typingGuardMs, cooldownMs, events });
    $('#tg-count').textContent = `${t.detected} detected · would fire: ${t.guardOff} with guard OFF, ${t.guardOn} with guard ON`;
  };
  const unsub = session.onGesture(async (g) => {
    const atMs = performance.now() - started;
    let idleMs: number | null;
    if (source === 'helper') {
      const res = await client.sendGesture(g.label, { dryRun: true });
      idleMs = res.ok ? res.data.idleMs : null;
    } else {
      idleMs = Number.isFinite(lastPageInput) ? performance.now() - lastPageInput : NO_INPUT_IDLE_MS;
    }
    events.push({ atMs, label: g.label, idleMs });
    showCount();
  });
  showCount();
  const timer = setInterval(() => {
    const el = (performance.now() - started) / 1000;
    $('#tg-status').textContent = `${Math.floor(el / 60)}:${String(Math.floor(el % 60)).padStart(2, '0')} of ${minutes}:00. Keep typing normally, no gestures!`;
    if (el >= minutes * 60) finish();
  }, 500);
  const finish = () => {
    clearInterval(timer);
    unsub();
    inputEvents.forEach((ev) => window.removeEventListener(ev, onInput, { capture: true }));
    const mins = (performance.now() - started) / 60000;
    if (mins > 0.05) {
      const run: TypingGuardRun = { startedAt: new Date(Date.now() - mins * 60000).toISOString(), minutes: mins, source, typingGuardMs, cooldownMs, events };
      results.typingGuard = [...(results.typingGuard ?? []), run];
      const t = runTriggers(run);
      $('#tg-status').textContent = `Done (${mins.toFixed(1)} min). Would-be triggers: ${t.guardOff} with the guard OFF, ${t.guardOn} with it ON.`;
    } else $('#tg-status').textContent = 'Stopped too early to record.';
    activeTest = null;
    stopTest = null;
    save();
    setButtons();
  };
  stopTest = finish;
  ($('#tg-stop') as HTMLButtonElement).onclick = finish;
  setButtons();
});

// --- export ---------------------------------------------------------------------------------
$('#dl-json').addEventListener('click', () => { save(); downloadText(`bat-mode-eval-${Date.now()}.json`, JSON.stringify(results, null, 2)); });
$('#dl-md').addEventListener('click', () => { save(); downloadText(`bat-mode-eval-${Date.now()}.md`, evalMarkdown(results), 'text/markdown'); });
$('#copy-md').addEventListener('click', async () => {
  save();
  try {
    await navigator.clipboard.writeText(evalMarkdown(results));
    ($('#copy-md') as HTMLButtonElement).textContent = 'Copied!';
  } catch {
    ($('#copy-md') as HTMLButtonElement).textContent = 'Copy failed: select the text above';
  }
});
$('#reset').addEventListener('click', () => {
  if (!window.confirm('Clear all evaluation results on this page? Download them first if you want to keep them.')) return;
  results = emptyResults(device());
  save();
});

for (const id of ['#e-laptop', '#e-person', '#e-room']) $(id).addEventListener('change', save);
if (results.device.laptop) ($('#e-laptop') as HTMLInputElement).value = results.device.laptop;
if (results.device.personId) ($('#e-person') as HTMLInputElement).value = results.device.personId;
if (results.device.room) ($('#e-room') as HTMLInputElement).value = results.device.room;
$('#report').textContent = evalMarkdown(results);
setButtons();
