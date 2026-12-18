/** Data collection page: guided gesture trials + long "nothing" recordings, stored in IndexedDB, exported as JSON. */

import { DEFAULT_VOLUME } from '../audio/engine';
import type { ToneMode } from '../audio/types';
import {
  BAND_BINS, WINDOW_FRAMES, bytesToBase64, countByLabel, groupKey, makeSchedule, newId, quantizeWindow, validateDataset,
  type Sample, type SessionMeta,
} from '../data/dataset';
import { DataStore } from '../data/store';
import { DEFAULT_FEATURE_OPTIONS } from '../dsp/features';
import { labelsForMode, type GestureLabel } from '../gestures/rules';
import { cutTrialWindow, windowFromHistory } from '../gestures/windows';
import { GESTURE_LABELS } from '../actions';
import { LiveSession } from '../live';
import { $, createControlBar, downloadText, escapeHtml, mountFooter, mountHeader } from '../ui/shell';

mountHeader('collect');
mountFooter();

const INSTRUCTIONS: Record<GestureLabel, string> = {
  push: 'Start with your hand about 40 cm from the screen. On "Go", move it quickly toward the screen (to about 10 cm) and stop. Bring it back slowly afterwards.',
  pull: 'During the countdown, slowly bring your hand close to the screen (about 10 cm). On "Go", move it quickly away (to about 40 cm) and stop.',
  double_tap: 'On "Go", do two quick taps in the air toward the screen, like double-clicking a mouse, about 25 cm away.',
  swipe_left: 'On "Go", sweep your hand from RIGHT to LEFT across the front of the laptop, about 15-25 cm away.',
  swipe_right: 'On "Go", sweep your hand from LEFT to RIGHT across the front of the laptop, about 15-25 cm away.',
  nothing: 'Do something normal that is NOT a gesture: rest, scratch your head, reach for a drink, shift in your seat, or type a few keys.',
};

const COUNTDOWN_S = 3;
const RECORD_MS = 1600;
const GAP_MS = 700;

const session = new LiveSession();
let store: DataStore;
let current: SessionMeta | null = null;
let schedule: GestureLabel[] = [];
let trialIndex = 0;
let running = false;
let paused = false;
let lastSampleId: string | null = null;
let nothingTimer: ReturnType<typeof setInterval> | null = null;
let nothingUnsub: (() => void) | null = null;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// --- Start / Stop -------------------------------------------------------------
const bar = createControlBar({
  initialVolume: DEFAULT_VOLUME,
  onVolume: (v) => session.setVolume(v),
  async onStart() {
    bar.setStatus('Starting microphone...', 'warn');
    await session.startAudio({ volume: Number(bar.volumeInput.value) / 100 });
    bar.setRunning(true);
    const { verdict, fromCache } = await session.ensureCalibration({
      onStart: (f, i, n) => bar.setStatus(`Calibrating ${f} Hz (${i + 1}/${n}): keep still`, 'warn'),
    });
    if (!verdict.supported) {
      $('#cal-status').innerHTML = `<div class="notice bad">No working tone found: ${verdict.reasons.map(escapeHtml).join(' ')}</div>`;
      bar.setStatus('Unsupported hardware', 'error');
      return;
    }
    $('#cal-status').innerHTML = `<div class="notice good">${fromCache ? 'Saved calibration' : 'Calibrated'}: mono ${verdict.mono!.freq} Hz${verdict.stereo ? `, stereo ${verdict.stereo.left} + ${verdict.stereo.right} Hz` : ' (no stereo pair)'}.</div>`;
    ($('#f-mode') as HTMLSelectElement).querySelector<HTMLOptionElement>('option[value=stereo]')!.disabled = !verdict.stereo;
    ($('#new-session') as HTMLButtonElement).disabled = false;
    if (current) startTones(current.mode);
    bar.setStatus('Ready: create a session below', 'live');
  },
  async onStop() {
    running = false;
    stopNothing();
    await session.stop();
    setButtons();
  },
});

function startTones(mode: ToneMode): void {
  session.setMode(mode);
}

// --- Session creation -----------------------------------------------------------
$('#new-session').addEventListener('click', async () => {
  const val = (id: string) => ($(id) as HTMLInputElement).value.trim();
  const personId = val('#f-person');
  const laptop = val('#f-laptop');
  const room = val('#f-room');
  if (!personId || !laptop || !room) {
    $('#session-label').textContent = 'Please fill in person ID, laptop and room.';
    return;
  }
  const mode = val('#f-mode') as ToneMode;
  try {
    startTones(mode);
  } catch (err) {
    $('#session-label').textContent = err instanceof Error ? err.message : String(err);
    return;
  }
  current = {
    id: newId('s'), personId, laptop, room, distanceCm: Number(val('#f-distance')) || 25, mode,
    carriers: session.carriers.slice(), sampleRate: session.engine.sampleRate, fftSize: session.engine.fftSize, hop: session.engine.hop,
    volume: Number(bar.volumeInput.value) / 100, startedAt: new Date().toISOString(), notes: val('#f-notes'), userAgent: navigator.userAgent,
    featureOptions: {
      halfWidth: DEFAULT_FEATURE_OPTIONS.halfWidth, guard: DEFAULT_FEATURE_OPTIONS.guard,
      thresholdDb: DEFAULT_FEATURE_OPTIONS.thresholdDb, minScore: DEFAULT_FEATURE_OPTIONS.minScore,
    },
    discarded: 0, nothingMinutes: {},
  };
  await store.saveSession(current);
  const target = Math.max(1, Number(val('#f-target')) || 60);
  schedule = makeSchedule(labelsForMode(mode), target, Date.now() % 100000);
  trialIndex = 0;
  $('#session-label').textContent = `Session ${current.id} (${groupKey(current)})`;
  setButtons();
  await refresh();
});

function setButtons(): void {
  const live = session.running && !!current;
  ($('#guided-start') as HTMLButtonElement).disabled = !live || running;
  ($('#guided-pause') as HTMLButtonElement).disabled = !running;
  ($('#discard') as HTMLButtonElement).disabled = !lastSampleId;
  ($('#n-start') as HTMLButtonElement).disabled = !live || running || nothingTimer !== null;
  ($('#n-stop') as HTMLButtonElement).disabled = nothingTimer === null;
  ($('#guided-pause') as HTMLButtonElement).textContent = paused ? 'Resume' : 'Pause';
}

// --- Guided trials ------------------------------------------------------------------
function makeSample(label: GestureLabel, window: Float32Array[][], source: Sample['source'], activity?: string): Sample {
  return {
    id: newId('x'), sessionId: current!.id, label, source, activity, t: Date.now(),
    frames: WINDOW_FRAMES, carriers: window[0].length, bins: BAND_BINS, data: bytesToBase64(quantizeWindow(window)),
  };
}

async function waitUntilReady(): Promise<void> {
  while (session.running && !session.ready) await sleep(100);
}

async function runGuided(): Promise<void> {
  running = true;
  setButtons();
  const meter = $('#trial-meter') as HTMLElement;
  const unsub = session.onFrame(({ carriers }) => {
    meter.style.width = `${Math.min(100, (carriers.reduce((s, c) => s + c.features.score, 0) / 60) * 100)}%`;
  });
  try {
    await waitUntilReady();
    while (running && session.running && current && trialIndex < schedule.length) {
      while (paused && running) await sleep(150);
      if (!running) break;
      const label = schedule[trialIndex];
      $('#trial-count').textContent = `Trial ${trialIndex + 1} of ${schedule.length}`;
      $('#trial-gesture').textContent = GESTURE_LABELS[label];
      $('#trial-instructions').textContent = INSTRUCTIONS[label];
      $('#trial-result').textContent = '';
      for (let c = COUNTDOWN_S; c > 0; c--) {
        $('#trial-countdown').textContent = String(c);
        await sleep(1000);
        if (!running) return;
      }
      $('#trial-countdown').textContent = 'Go!';
      const goT = session.history[session.history.length - 1]?.tMs ?? 0;
      await sleep(RECORD_MS);
      $('#trial-countdown').textContent = '';
      if (!running || paused) continue; // paused mid-trial: redo this trial
      const hist = session.history.slice();
      const firstIdx = hist.findIndex((h) => h.tMs > goT);
      if (firstIdx < 0) continue;
      const start = Math.max(0, firstIdx - WINDOW_FRAMES);
      const frames = hist.slice(start);
      const cut = cutTrialWindow(frames, session.ruleConfig, firstIdx - start);
      const sample = makeSample(label, cut.window, cut.source);
      await store.addSample(sample);
      lastSampleId = sample.id;
      $('#trial-result').innerHTML = cut.source === 'episode'
        ? '<span style="color:var(--good)">✓ Saved.</span>'
        : label === 'nothing'
          ? '<span style="color:var(--good)">✓ Saved (no motion, as expected).</span>'
          : '<span style="color:var(--warn)">Saved, but no motion was detected. Try a bigger or faster movement next time.</span>';
      trialIndex++;
      await refreshProgress();
      setButtons();
      await sleep(GAP_MS);
    }
    if (trialIndex >= schedule.length) {
      $('#trial-gesture').textContent = 'Session complete!';
      $('#trial-instructions').textContent = 'Great work. Record some "nothing" activity below, then export your data.';
    }
  } finally {
    unsub();
    running = false;
    setButtons();
  }
}

$('#guided-start').addEventListener('click', () => { paused = false; void runGuided(); });
$('#guided-pause').addEventListener('click', () => { paused = !paused; setButtons(); });
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && running && !(e.target instanceof HTMLInputElement)) {
    e.preventDefault();
    paused = !paused;
    setButtons();
  }
});
$('#discard').addEventListener('click', async () => {
  if (!lastSampleId || !current) return;
  await store.deleteSample(lastSampleId);
  lastSampleId = null;
  current.discarded++;
  await store.saveSession(current);
  // Put that gesture back into the schedule so the counts stay balanced.
  if (trialIndex > 0) trialIndex--;
  $('#trial-result').textContent = 'Last sample discarded; that gesture will be asked again.';
  await refreshProgress();
  setButtons();
});

// --- Long "nothing" recording ---------------------------------------------------------
$('#n-start').addEventListener('click', async () => {
  if (!current) return;
  const activity = ($('#n-activity') as HTMLSelectElement).value;
  const minutes = Math.max(1, Number(($('#n-minutes') as HTMLInputElement).value) || 3);
  await waitUntilReady();
  let captured = 0;
  const started = Date.now();
  nothingUnsub = session.onEpisode(async () => {
    // The episode just closed on the newest history frame: same window the live model would see.
    const sample = makeSample('nothing', windowFromHistory(session.history), 'episode', activity);
    await store.addSample(sample);
    captured++;
  });
  const finish = async () => {
    const mins = (Date.now() - started) / 60000;
    stopNothing();
    if (current) {
      current.nothingMinutes[activity] = (current.nothingMinutes[activity] ?? 0) + mins;
      await store.saveSession(current);
    }
    $('#n-status').textContent = `Done: ${mins.toFixed(1)} min of "${activity}", ${captured} motion moments saved as "nothing".`;
    await refresh();
  };
  nothingTimer = setInterval(() => {
    const el = (Date.now() - started) / 1000;
    $('#n-status').textContent = `Recording "${activity}": ${Math.floor(el / 60)}:${String(Math.floor(el % 60)).padStart(2, '0')} / ${minutes}:00 · ${captured} motion moments saved. Don't do any gestures!`;
    if (el >= minutes * 60) void finish();
  }, 500);
  ($('#n-stop') as HTMLButtonElement).onclick = () => void finish();
  setButtons();
});

function stopNothing(): void {
  if (nothingTimer) clearInterval(nothingTimer);
  nothingTimer = null;
  nothingUnsub?.();
  nothingUnsub = null;
  setButtons();
}

// --- Progress + saved data ----------------------------------------------------------
async function refreshProgress(): Promise<void> {
  if (!current) return;
  const samples = await store.getSamples(current.id);
  const counts = countByLabel(samples.filter((s) => s.source === 'episode' || s.label === 'nothing'));
  const target = Math.max(1, Number(($('#f-target') as HTMLInputElement).value) || 60);
  $('#progress').innerHTML = labelsForMode(current.mode).map((l) => {
    const n = counts[l] ?? 0;
    return `<tr><td>${GESTURE_LABELS[l]}</td><td class="num">${n} / ${target}</td><td><div class="meter"><div style="width:${Math.min(100, (n / target) * 100)}%"></div></div></td></tr>`;
  }).join('');
  const missed = samples.filter((s) => s.source === 'no_episode' && s.label !== 'nothing').length;
  $('#missed').textContent = missed ? `${missed} gesture trial(s) where no motion was detected (kept: they count as misses in evaluation, which keeps it honest).` : '';
}

async function refresh(): Promise<void> {
  const sessions = await store.getSessions();
  const samples = await store.getSamples();
  $('#storage-status').innerHTML = store.persistent
    ? '<p class="muted">Saved in this browser (IndexedDB).</p>'
    : `<div class="notice warn">Browser storage is unavailable (${escapeHtml(store.lastError ?? 'unknown reason')}). Data is only kept until you close this tab, so <strong>export before leaving</strong>.</div>`;
  $('#sessions').innerHTML = sessions.length
    ? sessions.map((s) => {
        const n = samples.filter((x) => x.sessionId === s.id).length;
        return `<tr><td class="mono">${escapeHtml(s.id.slice(0, 14))}</td><td>${escapeHtml(s.personId)}</td><td>${escapeHtml(s.laptop)}</td><td>${escapeHtml(s.room)}</td><td>${s.mode}</td><td class="num">${n}</td>
          <td><button class="small" data-export="${s.id}">Export</button> <button class="small" data-delete="${s.id}">Delete</button></td></tr>`;
      }).join('')
    : '<tr><td colspan="7" class="muted">No sessions yet.</td></tr>';
  document.querySelectorAll<HTMLButtonElement>('[data-export]').forEach((b) =>
    b.addEventListener('click', async () => {
      const ds = await store.exportDataset([b.dataset.export!]);
      downloadText(`bat-mode-data-${b.dataset.export}.json`, JSON.stringify(ds));
    }),
  );
  document.querySelectorAll<HTMLButtonElement>('[data-delete]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!window.confirm('Delete this session and all its samples from this browser? Export it first if you want to keep it.')) return;
      await store.deleteSession(b.dataset.delete!);
      if (current?.id === b.dataset.delete) current = null;
      await refresh();
      setButtons();
    }),
  );
  await refreshProgress();
}

$('#export-all').addEventListener('click', async () => {
  const ds = await store.exportDataset();
  downloadText(`bat-mode-data-all-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(ds));
  $('#io-status').textContent = `Exported ${ds.sessions.length} session(s), ${ds.samples.length} samples.`;
});

$('#import').addEventListener('change', async (e) => {
  const files = Array.from((e.target as HTMLInputElement).files ?? []);
  const msgs: string[] = [];
  for (const f of files) {
    try {
      const v = validateDataset(JSON.parse(await f.text()));
      if (!v.ok) { msgs.push(`${f.name}: ${v.error}`); continue; }
      const r = await store.importDataset(v.dataset);
      msgs.push(`${f.name}: +${r.sessions} sessions, +${r.samples} samples${r.duplicates ? ` (${r.duplicates} already present)` : ''}`);
    } catch (err) {
      msgs.push(`${f.name}: could not read (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  $('#io-status').textContent = msgs.join(' · ');
  await refresh();
});

void (async () => {
  store = await DataStore.open();
  await refresh();
})();
