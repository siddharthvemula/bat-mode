/** Hardware test page: sweep 17-21 kHz, verdict, wave test, stereo check, diagnostics. */

import { AudioEngine, DEFAULT_VOLUME, type EngineDiagnostics } from '../audio/engine';
import {
  chooseCarriers, runChannelCheck, runSweep, runWaveTest, saveCalibration, sweepFrequencies,
  type CalibrationVerdict, type ChannelCheck, type StepResult, type WaveTestResult,
} from '../calibration';
import { SpectrumPlot } from '../viz/spectrum-plot';
import { $, createControlBar, downloadText, escapeHtml, makeLogger, mountFooter, mountHeader } from '../ui/shell';

mountHeader('test');
mountFooter();

const engine = new AudioEngine();
const log = makeLogger($('#log'));
const plot = new SpectrumPlot($('#spectrum') as HTMLCanvasElement);
const table = $('#sweep-table');
const verdictEl = $('#verdict');
const waveBtn = $('#wave-btn') as HTMLButtonElement;
const stereoBtn = $('#stereo-btn') as HTMLButtonElement;
const reportBtn = $('#report-btn') as HTMLButtonElement;

let abort: AbortController | null = null;
let steps: StepResult[] = [];
let verdict: CalibrationVerdict | null = null;
let wave: WaveTestResult | null = null;
let channels: ChannelCheck | null = null;
let diag: EngineDiagnostics | null = null;

engine.addFrameListener((f) => plot.update(f.power, f.sampleRate, f.fftSize));

const bar = createControlBar({
  startLabel: 'Start hardware test',
  initialVolume: DEFAULT_VOLUME,
  onVolume: (v) => engine.setVolume(v),
  async onStart() {
    bar.setStatus('Starting microphone...', 'warn');
    diag = await engine.start({ volume: Number(bar.volumeInput.value) / 100 });
    showDiagnostics(diag);
    log(`AudioContext running at ${diag.contextSampleRate} Hz using ${diag.captureMethod}.`);
    diag.warnings.forEach((w) => log(`Warning: ${w}`));
    bar.setRunning(true);
    bar.setStatus('Sweeping test tones: keep still and quiet', 'live');
    await sweep();
  },
  async onStop() {
    abort?.abort();
    await engine.stop();
    waveBtn.disabled = true;
    stereoBtn.disabled = true;
  },
});

function pill(status: string): string {
  const label = { pass: 'PASS', weak: 'WEAK', fail: 'FAIL', skipped: 'N/A' }[status] ?? status;
  return `<span class="pill ${status}">${label}</span>`;
}

function renderTable(rows: StepResult[], pending: number[]): void {
  table.innerHTML =
    rows.map((r) => `<tr><td>${r.freq.toLocaleString()} Hz</td><td class="num">${r.snrDb === null ? '–' : `${r.snrDb.toFixed(1)} dB`}</td><td>${pill(r.status)}</td><td class="muted">${escapeHtml(r.note)}</td></tr>`).join('') +
    pending.map((f) => `<tr><td>${f.toLocaleString()} Hz</td><td class="num muted">…</td><td></td><td></td></tr>`).join('');
}

async function sweep(): Promise<void> {
  abort = new AbortController();
  const freqs = sweepFrequencies(17000, 21000, 500);
  steps = [];
  renderTable([], freqs);
  verdictEl.innerHTML = '';
  try {
    steps = await runSweep(engine, freqs, {
      stepMs: 1000,
      settleMs: 250,
      signal: abort.signal,
      onStart: (f, i, n) => {
        plot.setMarkers([f]);
        $('#sweep-now').textContent = `Playing ${f.toLocaleString()} Hz (${i + 1} of ${n})...`;
        ($('#sweep-progress') as HTMLElement).style.width = `${(i / n) * 100}%`;
      },
      onStep: (r, i, n) => {
        steps.push(r);
        renderTable(steps, freqs.slice(i + 1));
        log(`${r.freq} Hz: ${r.status.toUpperCase()} ${r.snrDb === null ? '' : `(${r.snrDb.toFixed(1)} dB)`}`);
        ($('#sweep-progress') as HTMLElement).style.width = `${((i + 1) / n) * 100}%`;
      },
    });
  } catch (err) {
    if (abort.signal.aborted) {
      $('#sweep-now').textContent = 'Sweep stopped.';
      return;
    }
    throw err;
  }
  engine.stopTones();
  plot.setMarkers([]);
  $('#sweep-now').textContent = 'Sweep finished.';
  verdict = chooseCarriers(steps, engine.sampleRate);
  showVerdict(verdict);
  reportBtn.disabled = false;
  if (verdict.supported) {
    saveCalibration({ version: 1, date: new Date().toISOString(), sampleRate: engine.sampleRate, fftSize: engine.fftSize, verdict });
    log(`Saved calibration: mono ${verdict.mono!.freq} Hz${verdict.stereo ? `, stereo ${verdict.stereo.left}/${verdict.stereo.right} Hz` : ''}.`);
    waveBtn.disabled = false;
    stereoBtn.disabled = !verdict.stereo;
    bar.setStatus('Sweep done: now try the wave test', 'live');
  } else {
    bar.setStatus('Not supported on this hardware', 'error');
  }
}

function showVerdict(v: CalibrationVerdict): void {
  if (v.supported && v.mono) {
    verdictEl.innerHTML = `
      <div class="notice good"><strong>Your laptop supports Bat Mode at ${v.mono.freq.toLocaleString()} Hz</strong>
      (tone strength ${v.mono.snrDb.toFixed(1)} dB).
      ${v.stereo ? `<br/>Stereo two-tone pair: ${v.stereo.left.toLocaleString()} Hz (left) + ${v.stereo.right.toLocaleString()} Hz (right).` : ''}
      <br/>This choice is saved in this browser and used automatically by Try it and Control your Mac.</div>
      ${v.warnings.map((w) => `<div class="notice warn">${escapeHtml(w)}</div>`).join('')}`;
  } else {
    verdictEl.innerHTML = `
      <div class="notice bad"><strong>Bat Mode is not supported on this hardware (as tested).</strong>
      <ul>${v.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>
      You can turn the volume up and click Start again.</div>`;
  }
}

waveBtn.addEventListener('click', async () => {
  if (!verdict?.mono || !engine.running) return;
  waveBtn.disabled = true;
  const stage = $('#wave-stage');
  const meter = $('#wave-meter') as HTMLElement;
  $('#wave-result').innerHTML = '';
  let countdown: ReturnType<typeof setInterval> | undefined;
  try {
    wave = await runWaveTest(engine, [verdict.mono.freq], {
      onPhase: (p) => {
        clearInterval(countdown);
        if (p === 'done') { stage.textContent = ''; return; }
        let left = p === 'still' ? 3 : 4;
        const say = () => (stage.textContent = p === 'still' ? `Keep your hand still… ${left}` : `Wave your hand now! ${left}`);
        say();
        countdown = setInterval(() => { left = Math.max(0, left - 1); say(); }, 1000);
      },
      onScore: (s) => (meter.style.width = `${Math.min(100, (s / 60) * 100)}%`),
    });
  } finally {
    clearInterval(countdown);
    engine.stopTones();
    meter.style.width = '0%';
    waveBtn.disabled = false;
  }
  log(`Wave test: ${wave.pass ? 'PASS' : 'FAIL'}. ${wave.message}`);
  $('#wave-result').innerHTML = `<div class="notice ${wave.pass ? 'good' : 'bad'}">${pill(wave.pass ? 'pass' : 'fail')}
    <strong>${wave.pass ? 'Your hand was detected.' : 'Your hand was not detected reliably.'}</strong> ${escapeHtml(wave.message)}</div>`;
  bar.setStatus(wave.pass ? 'Wave test passed' : 'Wave test failed', wave.pass ? 'live' : 'warn');
});

stereoBtn.addEventListener('click', async () => {
  if (!verdict?.stereo || !engine.running) return;
  stereoBtn.disabled = true;
  $('#stereo-result').innerHTML = '<p class="muted">Playing the left speaker, then the right...</p>';
  try {
    channels = await runChannelCheck(engine, verdict.stereo, 1000);
  } finally {
    engine.stopTones();
    stereoBtn.disabled = false;
  }
  const ok = channels.leftOk && channels.rightOk;
  log(`Stereo check: left ${channels.leftSnrDb.toFixed(1)} dB, right ${channels.rightSnrDb.toFixed(1)} dB.`);
  $('#stereo-result').innerHTML = `<div class="notice ${ok ? 'good' : 'warn'}">
    Left speaker (${verdict.stereo.left} Hz): ${pill(channels.leftOk ? 'pass' : 'fail')} ${channels.leftSnrDb.toFixed(1)} dB &nbsp;·&nbsp;
    Right speaker (${verdict.stereo.right} Hz): ${pill(channels.rightOk ? 'pass' : 'fail')} ${channels.rightSnrDb.toFixed(1)} dB<br/>
    ${ok ? 'Both speakers work on their own, so stereo swipe detection can work. (This cannot tell whether the speakers are physically far apart; swipes work best when they are.)' : 'One speaker was not detected on its own; use mono mode.'}</div>`;
});

function showDiagnostics(d: EngineDiagnostics): void {
  const s = d.trackSettings;
  const rows: [string, string][] = [
    ['Audio sample rate', `${d.contextSampleRate} Hz`],
    ['Microphone reports', `${s.sampleRate ?? 'unknown'} Hz, ${s.channelCount ?? '?'} channel(s)`],
    ['Echo cancellation', String(s.echoCancellation ?? 'unknown')],
    ['Noise suppression', String(s.noiseSuppression ?? 'unknown')],
    ['Auto gain control', String(s.autoGainControl ?? 'unknown')],
    ['Capture method', d.captureMethod],
    ['FFT size / hop', `${d.fftSize} / ${d.hop} samples (${((d.hop / d.contextSampleRate) * 1000).toFixed(1)} ms per update)`],
    ['Frequency resolution', `${(d.contextSampleRate / d.fftSize).toFixed(2)} Hz per bin`],
    ['Audio latency (browser-reported)', `base ${d.baseLatencyMs?.toFixed(1) ?? '?'} ms, output ${d.outputLatencyMs?.toFixed(1) ?? '?'} ms`],
    ['Browser', d.userAgent],
  ];
  $('#diag').innerHTML = rows.map(([k, v]) => `<tr><th>${k}</th><td class="mono">${escapeHtml(v)}</td></tr>`).join('') +
    d.warnings.map((w) => `<tr><td colspan="2"><div class="notice warn">${escapeHtml(w)}</div></td></tr>`).join('');
}

reportBtn.addEventListener('click', () => {
  const report = { kind: 'bat-mode-hardware-report', date: new Date().toISOString(), diagnostics: diag, steps, verdict, wave, channels };
  downloadText(`bat-mode-hardware-report-${Date.now()}.json`, JSON.stringify(report, null, 2));
});
