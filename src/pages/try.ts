/** Try it: the live demo (simplified view; technical controls live in the Advanced panel). */

import { ActionDispatcher, GESTURE_LABELS, describeMapping, type DemoTarget } from '../actions';
import { DEFAULT_VOLUME } from '../audio/engine';
import type { ToneMode } from '../audio/types';
import type { GestureLabel } from '../gestures/rules';
import { LiveSession, type LiveGesture } from '../live';
import { loadModelFromBrowser, loadModelFromFiles, makeModelClassifier, modelCompatibility, type ModelMeta } from '../gestures/model';
import type { Tf } from '../gestures/tf-loader';
import { RecipeDemo, SlidesDemo, TimerDemo } from '../ui/demos';
import { $, createControlBar, escapeHtml, mountFooter, mountHeader } from '../ui/shell';
import { Spectrogram, VelocityTrace } from '../viz/spectrogram';
import { loadCalibration } from '../calibration';
import { setupState } from '../site/checks';
import { SETUP_HREF } from '../site/pages';

mountHeader('try');
mountFooter();

const session = new LiveSession();
const spectrogram = new Spectrogram($('#spectrogram') as HTMLCanvasElement, { height: 260 });
const trace = new VelocityTrace($('#velocity') as HTMLCanvasElement, { height: 120 });

// --- Demo widgets and the gesture -> action dispatcher ----------------------
const recipe = new RecipeDemo($('#recipe'));
const slides = new SlidesDemo($('#slides'));
const timer = new TimerDemo($('#timer'));
const dispatcher = new ActionDispatcher();
dispatcher.on('nextStep', () => recipe.next());
dispatcher.on('prevStep', () => recipe.prev());
dispatcher.on('nextSlide', () => slides.next());
dispatcher.on('prevSlide', () => slides.prev());
dispatcher.on('playPause', () => timer.toggle());
dispatcher.on('resetTimer', () => timer.reset());

function setTarget(t: DemoTarget): void {
  dispatcher.target = t;
  document.querySelectorAll<HTMLButtonElement>('#target-seg button').forEach((b) => b.classList.toggle('on', b.dataset.target === t));
  document.querySelectorAll<HTMLElement>('[data-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== t));
  $('#mapping').innerHTML = describeMapping(t)
    .filter((r) => session.mode === 'stereo' || !r.gesture.startsWith('swipe'))
    .map((r) => escapeHtml(r.text))
    .join(' · ');
}
document.querySelectorAll<HTMLButtonElement>('#target-seg button').forEach((b) =>
  b.addEventListener('click', () => setTarget(b.dataset.target as DemoTarget)),
);
setTarget('recipe');

document.querySelectorAll<HTMLButtonElement>('#display-seg button').forEach((b) =>
  b.addEventListener('click', () => {
    spectrogram.display = b.dataset.display as 'raw' | 'motion';
    document.querySelectorAll('#display-seg button').forEach((x) => x.classList.toggle('on', x === b));
  }),
);

// --- First-run check: point new visitors to the 30-second setup instead of failing silently ---
const firstRun = $('#first-run');
function showFirstRun(): void {
  const state = setupState(loadCalibration());
  if (state === 'ok') { firstRun.innerHTML = ''; return; }
  const why = state === 'unsupported'
    ? 'The last setup found no working tone on this laptop. Check your volume and headphones, then run it again.'
    : state === 'stale'
      ? 'Your saved setup is more than 60 days old.'
      : 'It checks that your speaker and microphone can do sonar, and picks the best tone for this laptop.';
  firstRun.innerHTML = `<div class="notice warn row" style="justify-content:space-between">
    <div><strong>First, run the 30-second setup.</strong> ${escapeHtml(why)}
    <span class="muted">(Or just press Start: Bat Mode will do a quick 6-second check.)</span></div>
    <a class="btn small" href="${SETUP_HREF}">Run setup</a></div>`;
}
showFirstRun();

// --- Control: big Start / Stop; volume, mode, recalibrate and detector go in Advanced --------
const bar = createControlBar({
  layout: 'hero',
  mount: $('#try-start'),
  volumeMount: $('#adv-controls'),
  extrasMount: $('#adv-controls'),
  initialVolume: DEFAULT_VOLUME,
  onVolume: (v) => session.setVolume(v),
  async onStart() {
    bar.setStatus('Starting microphone...', 'warn');
    const diag = await session.startAudio({ volume: Number(bar.volumeInput.value) / 100 });
    diag.warnings.forEach((w) => console.warn('[bat-mode]', w));
    bar.setRunning(true);
    await calibrateAndRun(false);
  },
  async onStop() {
    await session.stop();
    $('#carrier-info').textContent = 'not running';
  },
});

let currentMode: ToneMode = 'mono';
const banner = $('#cal-banner');

/** Phase 5: reuse the saved calibration or run the quick sweep, then start sensing. */
async function calibrateAndRun(force: boolean): Promise<void> {
  if (!session.running) return;
  recalBtn.disabled = true;
  try {
    const { verdict, fromCache } = await session.ensureCalibration({
      force,
      onStart: (f, i, n) => {
        bar.setStatus(`Finding the best tone for this laptop (${i + 1}/${n}): keep still and quiet`, 'warn');
        banner.innerHTML = `<div class="notice">Calibrating: testing ${f.toLocaleString()} Hz… <div class="meter" style="margin-top:0.4rem"><div style="width:${(i / n) * 100}%"></div></div></div>`;
      },
    });
    if (!session.running) return;
    showFirstRun();
    if (!verdict.supported) {
      banner.innerHTML = `<div class="notice bad"><strong>Bat Mode could not find a working tone on this hardware.</strong>
        <ul>${verdict.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>
        <button class="small" id="try-anyway">Try anyway with default tones</button></div>`;
      $('#try-anyway').addEventListener('click', () => { session.setCalibration(null); applyMode(currentMode); });
      bar.setStatus('Unsupported hardware (see the message above)', 'error');
      return;
    }
    const warn = verdict.warnings.length ? `<br/><span class="muted">${verdict.warnings.map(escapeHtml).join(' ')}</span>` : '';
    banner.innerHTML = `<div class="notice good">${fromCache ? 'Using your saved calibration' : 'Calibrated'}: ${verdict.mono!.freq.toLocaleString()} Hz${
      verdict.stereo ? ` (stereo pair ${verdict.stereo.left.toLocaleString()} + ${verdict.stereo.right.toLocaleString()} Hz)` : ' (no stereo pair found: mono only)'
    }.${warn}</div>`;
    if (currentMode === 'stereo' && !verdict.stereo) currentMode = 'mono';
    applyMode(currentMode);
  } finally {
    recalBtn.disabled = false;
  }
}

const recalBtn = document.createElement('button');
recalBtn.className = 'small';
recalBtn.textContent = 'Recalibrate';
recalBtn.title = 'Run the quick tone sweep again (about 6 seconds)';
recalBtn.addEventListener('click', () => void calibrateAndRun(true));
const modeSeg = document.createElement('div');
modeSeg.className = 'seg';
modeSeg.setAttribute('role', 'group');
modeSeg.setAttribute('aria-label', 'Sensing mode');
modeSeg.innerHTML = `<button data-mode="mono" class="on" title="One tone: push, pull, double tap">Mono</button><button data-mode="stereo" title="Two tones (left/right speakers): adds swipes">Stereo two-tone</button>`;
bar.extras.append(modeSeg, recalBtn);

// --- Detector: rules (default) or the learned model trained on train.html -----------------
type Detector = 'rules' | 'model';
let detector: Detector = 'rules';
let loadedModel: { tf: Tf; model: unknown; meta: ModelMeta } | null = null;
const detSeg = document.createElement('div');
detSeg.className = 'seg';
detSeg.setAttribute('role', 'group');
detSeg.setAttribute('aria-label', 'Gesture detector');
detSeg.innerHTML = `<button data-det="rules" class="on" title="Hand-written rules (baseline)">Rules</button><button data-det="model" title="Neural network trained on train.html">Learned model</button>`;
const modelFiles = document.createElement('label');
modelFiles.className = 'btn small';
modelFiles.title = 'Load a model downloaded from the Train page (pick all 3 files)';
modelFiles.innerHTML = 'Load model files<input type="file" multiple accept=".json,.bin" hidden />';
bar.extras.append(detSeg, modelFiles);

function showDetector(): void {
  detSeg.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.classList.toggle('on', b.dataset.det === detector));
}

/** Plug the model into the live session if it fits the current mode / audio settings, else explain why not. */
function applyDetector(): void {
  session.classifier = null;
  if (detector === 'rules') { showDetector(); return; }
  if (!loadedModel) { bar.setStatus('No learned model loaded: train one on the Train page first.', 'warn'); detector = 'rules'; showDetector(); return; }
  if (session.running) {
    const problems = modelCompatibility(loadedModel.meta, {
      mode: session.mode, carriers: session.carriers.length, fftSize: session.engine.fftSize, hop: session.engine.hop, sampleRate: session.engine.sampleRate,
    });
    if (problems.length) {
      bar.setStatus(`Model can't be used: ${problems.join('; ')}. Using rules.`, 'warn');
      detector = 'rules';
      showDetector();
      return;
    }
    session.classifier = makeModelClassifier(loadedModel.tf, loadedModel.model, loadedModel.meta);
    bar.setStatus(`Learned model active (${loadedModel.meta.mode}, "nothing" threshold ${loadedModel.meta.threshold.toFixed(2)})`, 'live');
  }
  showDetector();
}

detSeg.querySelectorAll<HTMLButtonElement>('button').forEach((b) =>
  b.addEventListener('click', async () => {
    detector = b.dataset.det as Detector;
    if (detector === 'model' && (!loadedModel || loadedModel.meta.mode !== currentMode)) {
      bar.setStatus('Loading the learned model (and TensorFlow.js)…', 'warn');
      try {
        loadedModel = (await loadModelFromBrowser(currentMode)) ?? loadedModel;
      } catch (err) {
        bar.setStatus(err instanceof Error ? err.message : String(err), 'error');
      }
    }
    applyDetector();
  }),
);
modelFiles.querySelector('input')!.addEventListener('change', async (e) => {
  try {
    loadedModel = await loadModelFromFiles(Array.from((e.target as HTMLInputElement).files ?? []));
    detector = 'model';
    applyDetector();
  } catch (err) {
    bar.setStatus(err instanceof Error ? err.message : String(err), 'error');
  }
});
modeSeg.querySelectorAll<HTMLButtonElement>('button').forEach((b) =>
  b.addEventListener('click', () => applyMode(b.dataset.mode as ToneMode)),
);

function applyMode(mode: ToneMode): void {
  try {
    if (session.running) session.setMode(mode);
    else session.mode = mode; // keeps the gesture-mapping text right while stopped
    currentMode = mode;
  } catch (err) {
    bar.setStatus(err instanceof Error ? err.message : String(err), 'warn');
    return;
  }
  modeSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.mode === mode));
  setTarget(dispatcher.target);
  if (!session.running) return;
  const binHz = session.engine.sampleRate / session.engine.fftSize;
  spectrogram.configure(session.carriers, 2 * 20 + 1, binHz);
  trace.configure(session.carriers.length);
  $('#carrier-info').textContent = session.carriers.map((f) => `${f.toLocaleString()} Hz`).join(' + ');
  bar.setStatus('Learning the room: keep still for a moment…', 'warn');
  if (detector === 'model') applyDetector();
}

// --- Live frames -> visuals ----------------------------------------------------
let wasReady = false;
let lastInfoUpdate = 0;
session.onFrame(({ carriers, ready }) => {
  spectrogram.push(carriers);
  trace.push(carriers.map((c) => c.features.velocity), carriers.reduce((s, c) => s + c.features.score, 0));
  if (ready && !wasReady) bar.setStatus(`Listening (${currentMode === 'mono' ? 'mono' : 'stereo two-tone'}): try a gesture`, 'live');
  wasReady = ready;
  const now = performance.now();
  if (now - lastInfoUpdate > 500) {
    lastInfoUpdate = now;
    $('#carrier-info').textContent = carriers.map((c) => `${c.f0.toLocaleString()} Hz · ${c.snrDb.toFixed(0)} dB above noise`).join('\n');
  }
});

// --- Gestures -> label, history, actions -----------------------------------------
const historyEl = $('#gesture-history');
function showGesture(label: GestureLabel, confidence: number | null, reason: string, latencyMs: number | null, source: string): void {
  const el = $('#gesture-label');
  el.textContent = GESTURE_LABELS[label];
  el.animate([{ color: '#5eead4', transform: 'scale(1.08)' }, { color: 'inherit', transform: 'scale(1)' }], { duration: 500 });
  $('#gesture-reason').textContent = reason;
  $('#conf-name').textContent = source === 'model' ? 'Model confidence' : source === 'rules' ? 'Rule strength' : 'Confidence';
  $('#conf-val').textContent = confidence === null ? '–' : `${Math.round(confidence * 100)}%`;
  ($('#conf-bar') as HTMLElement).style.width = `${(confidence ?? 0) * 100}%`;
  const li = document.createElement('li');
  li.textContent = `${GESTURE_LABELS[label]}${latencyMs !== null ? ` · ${latencyMs.toFixed(0)} ms` : ''}${source === 'keyboard' ? ' (keyboard)' : ''}`;
  historyEl.prepend(li);
  while (historyEl.children.length > 6) historyEl.lastElementChild?.remove();
}

session.onGesture((g: LiveGesture) => {
  dispatcher.dispatch(g.label);
  const latency = performance.now() - g.energyEndWallMs;
  trace.mark(GESTURE_LABELS[g.label]);
  showGesture(g.label, g.confidence, g.reason, latency, g.detector);
});

// Keyboard simulation, so the demo can be explored without sonar.
const KEYS: Record<string, GestureLabel> = { '1': 'push', '2': 'pull', '3': 'double_tap', '4': 'swipe_left', '5': 'swipe_right' };
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.metaKey || e.ctrlKey) return;
  const g = KEYS[e.key];
  if (!g) return;
  dispatcher.dispatch(g);
  showGesture(g, null, 'Simulated from the keyboard', null, 'keyboard');
});
