/**
 * Control your Mac: the Desktop control panel as a numbered setup, with its own
 * sonar session (Start listening) whose gestures go to the local helper when the
 * switch is ON. Detection uses the same LiveSession as every other page.
 */

import { GESTURE_LABELS } from '../actions';
import { DEFAULT_VOLUME } from '../audio/engine';
import type { ToneMode } from '../audio/types';
import { LiveSession } from '../live';
import { mountDesktopPanel } from '../ui/desktop-panel';
import { $, createControlBar, escapeHtml, mountFooter, mountHeader } from '../ui/shell';

mountHeader('mac');
mountFooter();

const session = new LiveSession();
const desktop = mountDesktopPanel(session);
const banner = $('#cal-banner');
let mode: ToneMode = 'mono';

$('#mac-copy').addEventListener('click', async () => {
  const btn = $('#mac-copy') as HTMLButtonElement;
  try {
    await navigator.clipboard.writeText('npm run start');
    btn.textContent = 'Copied';
  } catch {
    btn.textContent = 'Select and copy it';
  }
  setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
});

const bar = createControlBar({
  layout: 'hero',
  mount: $('#mac-start'),
  volumeMount: $('#mac-adv-controls'),
  extrasMount: $('#mac-adv-controls'),
  startLabel: 'Start listening',
  initialVolume: DEFAULT_VOLUME,
  onVolume: (v) => session.setVolume(v),
  async onStart() {
    bar.setStatus('Starting microphone...', 'warn');
    await session.startAudio({ volume: Number(bar.volumeInput.value) / 100 });
    bar.setRunning(true);
    await calibrate(false);
  },
  async onStop() {
    await session.stop();
    $('#carrier-info').textContent = 'Sonar not running';
  },
});

async function calibrate(force: boolean): Promise<void> {
  if (!session.running) return;
  const { verdict } = await session.ensureCalibration({
    force,
    onStart: (f, i, n) => bar.setStatus(`Finding the best tone (${i + 1}/${n}, ${f.toLocaleString()} Hz): keep still and quiet`, 'warn'),
  });
  if (!session.running) return;
  if (!verdict.supported) {
    banner.innerHTML = `<div class="notice bad"><strong>No working tone found on this laptop.</strong> ${verdict.reasons.map(escapeHtml).join(' ')} <a href="./test.html">Run the hardware test</a> for details.</div>`;
    bar.setStatus('Unsupported hardware', 'error');
    return;
  }
  banner.innerHTML = '';
  if (mode === 'stereo' && !verdict.stereo) mode = 'mono';
  applyMode(mode);
}

function applyMode(m: ToneMode): void {
  try {
    if (session.running) session.setMode(m);
    mode = m;
  } catch (err) {
    bar.setStatus(err instanceof Error ? err.message : String(err), 'warn');
    return;
  }
  modeSeg.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  if (session.running) {
    $('#carrier-info').textContent = `Tone: ${session.carriers.map((f) => `${f.toLocaleString()} Hz`).join(' + ')} (${mode})`;
    bar.setStatus('Learning the room: keep still for a moment…', 'warn');
  }
}

const modeSeg = document.createElement('div');
modeSeg.className = 'seg';
modeSeg.setAttribute('role', 'group');
modeSeg.setAttribute('aria-label', 'Sensing mode');
modeSeg.innerHTML = '<button data-mode="mono" class="on" title="One tone: push, pull, double tap">Mono</button><button data-mode="stereo" title="Two tones (left/right speakers): adds swipes">Stereo two-tone</button>';
modeSeg.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.addEventListener('click', () => applyMode(b.dataset.mode as ToneMode)));
const recal = document.createElement('button');
recal.className = 'small';
recal.textContent = 'Recalibrate';
recal.title = 'Run the quick tone sweep again (about 6 seconds)';
recal.addEventListener('click', () => void calibrate(true));
bar.extras.append(modeSeg, recal);

let wasReady = false;
session.onFrame(({ ready }) => {
  if (ready && !wasReady) bar.setStatus(`Listening (${mode === 'mono' ? 'mono' : 'stereo two-tone'})`, 'live');
  wasReady = ready;
});

session.onGesture((g) => {
  const el = $('#gesture-label');
  el.textContent = GESTURE_LABELS[g.label];
  el.animate([{ color: '#5eead4', transform: 'scale(1.06)' }, { color: 'inherit', transform: 'scale(1)' }], { duration: 500 });
  desktop.handleGesture(g.label);
});
