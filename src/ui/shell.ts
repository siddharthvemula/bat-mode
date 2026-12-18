/**
 * Shared page chrome: header/nav, the sticky Start/Stop/volume bar, footer and
 * a tiny log. Every page uses it so safety controls look and behave the same.
 */

import '../styles.css';

export type PageId = 'demo' | 'test' | 'collect' | 'train' | 'eval';

const PAGES: { id: PageId; href: string; label: string }[] = [
  { id: 'demo', href: './index.html', label: 'Live demo' },
  { id: 'test', href: './test.html', label: '1. Hardware test' },
  { id: 'collect', href: './collect.html', label: '2. Collect data' },
  { id: 'train', href: './train.html', label: '3. Train' },
  { id: 'eval', href: './eval.html', label: '4. Evaluate' },
];

const BAT_ICON = `<svg viewBox="0 0 64 64" aria-hidden="true"><path fill="#5eead4" d="M32 22c2 0 3.5-3 4.5-6l1.5 5c4-3 10-5 16-4-3 3-4 7-3 11 3 0 6 1 9 4-6 0-11 2-15 6-3-3-8-4-13 1-5-5-10-4-13-1-4-4-9-6-15-6 3-3 6-4 9-4 1-4 0-8-3-11 6-1 12 1 16 4l1.5-5c1 3 2.5 6 4.5 6z"/><path fill="none" stroke="#a78bfa" stroke-width="2.5" stroke-linecap="round" d="M20 46c7 6 17 6 24 0M14 52c10 9 26 9 36 0"/></svg>`;

export function mountHeader(active: PageId): void {
  const header = document.createElement('header');
  header.className = 'site-header';
  header.innerHTML = `
    <a class="brand" href="./index.html">${BAT_ICON}<span>Bat Mode</span></a>
    <nav class="site-nav" aria-label="Pages">
      ${PAGES.map((p) => `<a href="${p.href}" class="${p.id === active ? 'active' : ''}">${p.label}</a>`).join('')}
    </nav>`;
  document.body.prepend(header);
}

export function mountFooter(): void {
  const f = document.createElement('footer');
  f.className = 'site-footer';
  f.innerHTML = `
    <p><strong>Privacy:</strong> all audio is processed inside this browser tab. Nothing is recorded or uploaded, and there is no server.</p>
    <p><strong>Hearing note:</strong> the tone is near-ultrasonic (about 17-21 kHz). Most adults can't hear it, but some children,
    teenagers and pets (dogs, cats) can faintly hear these frequencies. Keep the volume low, and press <span class="kbd">Esc</span> or Stop at any time.</p>
    <p>Open source: <a href="https://github.com/siddharthvemula/bat-mode">github.com/siddharthvemula/bat-mode</a>.
    Inspired by Microsoft Research's SoundWave (Gupta et al., CHI 2012).</p>`;
  document.body.append(f);
}

export type StatusKind = 'idle' | 'live' | 'warn' | 'error';

export interface ControlBar {
  root: HTMLElement;
  startBtn: HTMLButtonElement;
  stopBtn: HTMLButtonElement;
  volumeInput: HTMLInputElement;
  /** Extra controls can be appended here. */
  extras: HTMLElement;
  setStatus(text: string, kind?: StatusKind): void;
  setRunning(running: boolean): void;
}

export interface ControlBarOptions {
  startLabel?: string;
  initialVolume: number; // 0..1
  onStart(): Promise<void>;
  onStop(): Promise<void>;
  onVolume?(v: number): void;
}

/** The sticky bar with Start, Stop (always visible) and the volume slider. */
export function createControlBar(opts: ControlBarOptions): ControlBar {
  const root = document.createElement('div');
  root.className = 'control-bar';
  root.innerHTML = `
    <button class="primary" data-start>${opts.startLabel ?? 'Start'}</button>
    <button class="stop" data-stop title="Stop the tone and microphone (Esc)">Stop</button>
    <label class="volume">Tone volume <input type="range" min="0" max="100" step="1" data-vol aria-label="Tone volume" /><span data-volv></span></label>
    <div data-extras class="row"></div>
    <div class="spacer"></div>
    <div class="status" data-status><span class="dot"></span><span data-status-text>Stopped</span></div>`;
  const header = document.querySelector('.site-header');
  if (header) header.after(root);
  else document.body.prepend(root);

  const startBtn = root.querySelector<HTMLButtonElement>('[data-start]')!;
  const stopBtn = root.querySelector<HTMLButtonElement>('[data-stop]')!;
  const volumeInput = root.querySelector<HTMLInputElement>('[data-vol]')!;
  const volv = root.querySelector<HTMLElement>('[data-volv]')!;
  const status = root.querySelector<HTMLElement>('[data-status]')!;
  const statusText = root.querySelector<HTMLElement>('[data-status-text]')!;
  const extras = root.querySelector<HTMLElement>('[data-extras]')!;

  volumeInput.value = String(Math.round(opts.initialVolume * 100));
  volv.textContent = `${volumeInput.value}%`;
  volumeInput.addEventListener('input', () => {
    volv.textContent = `${volumeInput.value}%`;
    opts.onVolume?.(Number(volumeInput.value) / 100);
  });

  const bar: ControlBar = {
    root, startBtn, stopBtn, volumeInput, extras,
    setStatus(text, kind = 'idle') {
      statusText.textContent = text;
      status.className = `status ${kind}`;
    },
    setRunning(running) {
      startBtn.disabled = running;
    },
  };

  let busy = false;
  startBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    startBtn.disabled = true;
    try {
      await opts.onStart();
    } catch (err) {
      const msg = (err as { userMessage?: string })?.userMessage ?? (err instanceof Error ? err.message : String(err));
      bar.setStatus(msg, 'error');
      startBtn.disabled = false;
      console.error(err);
    } finally {
      busy = false;
    }
  });
  const stop = async () => {
    try {
      await opts.onStop();
    } finally {
      bar.setRunning(false);
      bar.setStatus('Stopped', 'idle');
    }
  };
  stopBtn.addEventListener('click', stop);
  // Safety: Escape always stops; leaving the page always stops.
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') void stop();
  });
  window.addEventListener('pagehide', () => void opts.onStop());
  return bar;
}

/** Minimal logger that writes to a <pre class="log"> (if present) and the console. */
export function makeLogger(el: HTMLElement | null): (msg: string) => void {
  return (msg: string) => {
    const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
    console.info('[bat-mode]', msg);
    if (el) {
      el.textContent = `${line}\n${el.textContent ?? ''}`.slice(0, 8000);
    }
  };
}

/** Trigger a file download of some text (JSON / Markdown). */
export function downloadText(filename: string, text: string, mime = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Read a user-picked file as text. */
export function readFileText(file: File): Promise<string> {
  return file.text();
}

export function $(sel: string, root: ParentNode = document): HTMLElement {
  const el = root.querySelector<HTMLElement>(sel);
  if (!el) throw new Error(`Missing element ${sel}`);
  return el;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
