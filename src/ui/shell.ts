/**
 * Shared page chrome, built once and used by every page: header with the main
 * navigation and the Lab menu, the Lab step indicator, the phone note, the footer,
 * the Start/Stop control (sticky bar or large "hero" layout) and the floating
 * "tone playing" indicator. Esc stops audio on every page that can play it.
 */

import '../styles.css';
import { isLikelyPhone } from '../site/checks';
import { GITHUB_URL, LAB_PAGES, MAIN_NAV, isLabPage, pageById, type PageId } from '../site/pages';

export type { PageId } from '../site/pages';

const BAT_ICON = `<svg viewBox="0 0 64 64" aria-hidden="true"><path fill="#5eead4" d="M32 22c2 0 3.5-3 4.5-6l1.5 5c4-3 10-5 16-4-3 3-4 7-3 11 3 0 6 1 9 4-6 0-11 2-15 6-3-3-8-4-13 1-5-5-10-4-13-1-4-4-9-6-15-6 3-3 6-4 9-4 1-4 0-8-3-11 6-1 12 1 16 4l1.5-5c1 3 2.5 6 4.5 6z"/><path fill="none" stroke="#a78bfa" stroke-width="2.5" stroke-linecap="round" d="M20 46c7 6 17 6 24 0M14 52c10 9 26 9 36 0"/></svg>`;

export function mountHeader(active: PageId): void {
  const lab = isLabPage(active);
  const header = document.createElement('header');
  header.className = 'site-header';
  header.innerHTML = `
    <a class="brand" href="./index.html">${BAT_ICON}<span>Bat Mode</span></a>
    <nav class="site-nav" aria-label="Main">
      ${MAIN_NAV.map((p) => `<a href="${p.href}"${p.id === active ? ' class="active" aria-current="page"' : ''}>${p.label}</a>`).join('')}
    </nav>
    <details class="lab-menu${lab ? ' active' : ''}">
      <summary>Lab <span aria-hidden="true">▾</span></summary>
      <div class="lab-list" role="menu">
        <div class="lab-caption">For data collection and research</div>
        ${LAB_PAGES.map((p) => `<a role="menuitem" href="${p.href}"${p.id === active ? ' class="active" aria-current="page"' : ''}><span class="lab-num">${p.labStep}</span>${p.label}</a>`).join('')}
      </div>
    </details>`;
  document.body.prepend(header);
  const menu = header.querySelector<HTMLDetailsElement>('.lab-menu')!;
  document.addEventListener('click', (e) => { if (menu.open && !menu.contains(e.target as Node)) menu.open = false; });

  if (phoneLike()) {
    const note = document.createElement('div');
    note.className = 'phone-note';
    note.innerHTML = '<strong>Bat Mode is designed for laptops.</strong> It uses a laptop’s own speaker and microphone as sonar, so it won’t work well on a phone. You can still read how it works.';
    header.after(note);
  }
  if (lab) mountLabIntro(active);
}

function phoneLike(): boolean {
  try {
    return isLikelyPhone({
      widthPx: window.innerWidth,
      coarsePointer: matchMedia('(pointer: coarse)').matches,
      canHover: matchMedia('(hover: hover)').matches,
      userAgent: navigator.userAgent,
    });
  } catch {
    return false;
  }
}

/**
 * Lab pages: "Lab · Step X of 4" with the Setup -> Collect -> Train -> Evaluate order at the top,
 * and the one-sentence "what this page is for" right under the page title.
 */
function mountLabIntro(active: PageId): void {
  const page = pageById(active);
  const main = document.querySelector('main');
  if (!main) return;
  const intro = document.createElement('div');
  intro.className = 'lab-intro';
  intro.innerHTML = `
    <div class="lab-tag">Lab · Step ${page.labStep} of ${LAB_PAGES.length} · for data collection and research</div>
    <ol class="stepper" aria-label="Lab steps">
      ${LAB_PAGES.map((p) => `<li class="${p.id === active ? 'current' : p.labStep! < page.labStep! ? 'done' : ''}"><a href="${p.href}"${p.id === active ? ' aria-current="step"' : ''}><span class="lab-num">${p.labStep}</span>${p.stepLabel}</a></li>`).join('')}
    </ol>`;
  main.prepend(intro);
  const purpose = document.createElement('p');
  purpose.className = 'lede lab-purpose';
  purpose.textContent = page.purpose ?? '';
  const h1 = main.querySelector('h1');
  if (h1) h1.after(purpose);
  else intro.append(purpose);
}

export function mountFooter(): void {
  const f = document.createElement('footer');
  f.className = 'site-footer';
  f.innerHTML = `
    <div class="footer-grid">
      <p><strong>Privacy.</strong> Audio is processed inside this browser tab and never recorded or uploaded. The optional Mac helper runs on your laptop and only receives gesture names.</p>
      <p><strong>Hearing.</strong> The tone is near-ultrasonic (about 17-21 kHz). Most adults can’t hear it, but some children, teenagers and pets can. Keep the volume low; <span class="kbd">Esc</span> or Stop silences it at once.</p>
      <p><strong>Open source.</strong> <a href="${GITHUB_URL}">github.com/siddharthvemula/bat-mode</a>. Inspired by Microsoft Research’s SoundWave (Gupta et al., CHI 2012).</p>
    </div>`;
  document.body.append(f);
}

// --- floating "tone playing" indicator --------------------------------------------------
let tonePill: HTMLElement | null = null;

/** Show (with a Stop button) or hide the floating indicator. Pages call this through the control bar. */
export function setToneIndicator(playing: boolean, stop?: () => void): void {
  if (!tonePill) {
    tonePill = document.createElement('div');
    tonePill.className = 'tone-pill hidden';
    tonePill.setAttribute('role', 'status');
    tonePill.innerHTML = '<span class="pulse" aria-hidden="true"></span><span>Tone playing</span><button class="stop small" type="button">Stop</button>';
    document.body.append(tonePill);
  }
  tonePill.classList.toggle('hidden', !playing);
  const btn = tonePill.querySelector('button')!;
  btn.onclick = stop ? () => stop() : null;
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
  /** 'bar' (default): sticky bar under the header. 'hero': one large Start/Stop button with a status line, inside `mount`. */
  layout?: 'bar' | 'hero';
  mount?: HTMLElement;
  /** Where the volume slider goes (e.g. an Advanced panel). Defaults to inside the bar. */
  volumeMount?: HTMLElement;
  /** Where `extras` goes. Defaults to inside the bar. */
  extrasMount?: HTMLElement;
}

/**
 * Start/Stop + volume + status. Only one of Start/Stop is shown at a time (one primary action).
 * While running, the floating "tone playing" indicator offers Stop too; Esc and leaving the page always stop.
 */
export function createControlBar(opts: ControlBarOptions): ControlBar {
  const hero = opts.layout === 'hero';
  const root = document.createElement('div');
  root.className = hero ? 'start-block' : 'control-bar';
  root.innerHTML = `
    <button class="primary${hero ? ' huge' : ''}" data-start>${opts.startLabel ?? 'Start'}</button>
    <button class="stop${hero ? ' huge' : ''} hidden" data-stop title="Stop the tone and microphone (Esc)">Stop</button>
    <div data-extras class="row"></div>
    ${hero ? '' : '<div class="spacer"></div>'}
    <div class="status" data-status role="status" aria-live="polite"><span class="dot"></span><span data-status-text>Stopped</span></div>`;
  const volume = document.createElement('label');
  volume.className = 'volume';
  volume.innerHTML = 'Tone volume <input type="range" min="0" max="100" step="1" data-vol aria-label="Tone volume" /><span data-volv></span>';

  if (hero && opts.mount) opts.mount.append(root);
  else {
    const header = document.querySelector('.phone-note') ?? document.querySelector('.site-header');
    if (header) header.after(root);
    else document.body.prepend(root);
  }
  const startBtn = root.querySelector<HTMLButtonElement>('[data-start]')!;
  const stopBtn = root.querySelector<HTMLButtonElement>('[data-stop]')!;
  const status = root.querySelector<HTMLElement>('[data-status]')!;
  const statusText = root.querySelector<HTMLElement>('[data-status-text]')!;
  const extras = root.querySelector<HTMLElement>('[data-extras]')!;
  if (opts.volumeMount) opts.volumeMount.append(volume);
  else extras.before(volume);
  if (opts.extrasMount) opts.extrasMount.append(extras);
  const volumeInput = volume.querySelector<HTMLInputElement>('[data-vol]')!;
  const volv = volume.querySelector<HTMLElement>('[data-volv]')!;

  volumeInput.value = String(Math.round(opts.initialVolume * 100));
  volv.textContent = `${volumeInput.value}%`;
  volumeInput.addEventListener('input', () => {
    volv.textContent = `${volumeInput.value}%`;
    opts.onVolume?.(Number(volumeInput.value) / 100);
  });

  let running = false;
  const bar: ControlBar = {
    root, startBtn, stopBtn, volumeInput, extras,
    setStatus(text, kind = 'idle') {
      statusText.textContent = text;
      status.className = `status ${kind}`;
    },
    setRunning(r) {
      running = r;
      startBtn.disabled = r;
      startBtn.classList.toggle('hidden', r);
      stopBtn.classList.toggle('hidden', !r);
      setToneIndicator(r, () => void stop());
    },
  };

  let busy = false;
  startBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    startBtn.disabled = true;
    startBtn.textContent = 'Starting…';
    try {
      await opts.onStart();
    } catch (err) {
      const msg = (err as { userMessage?: string })?.userMessage ?? (err instanceof Error ? err.message : String(err));
      bar.setStatus(msg, 'error');
      if (!running) startBtn.disabled = false;
      console.error(err);
    } finally {
      busy = false;
      startBtn.textContent = opts.startLabel ?? 'Start';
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
