/**
 * "Desktop control" panel on the Live demo page: connect to the local helper,
 * choose what each gesture does on the Mac, test actions, and see what happened.
 * The in-page demos keep working; this only adds a second consumer of gestures.
 */

import { safeGetJSON, safeRemove, safeSetJSON } from '../data/safe-storage';
import { HelperClient, cleanToken, looksLikeToken, type FetchFn } from '../desktop/client';
import { backgroundReport, gestureLogEntry, pushLog, testLogEntry, type LogEntry } from '../desktop/event-log';
import {
  CONTROL_GESTURES, MAC_ACTIONS, MAC_ACTION_LABELS, MAX_SETTING_MS,
  type HelperStatus, type MacAction, type SettingsPatch,
} from '../desktop/protocol';
import { GESTURE_LABELS } from '../actions';
import type { GestureLabel } from '../gestures/rules';
import type { LiveSession } from '../live';
import { $, escapeHtml } from './shell';

const TOKEN_KEY = 'bat-mode:helper-token';
const POLL_MS = 3000;

export interface DesktopPanel {
  /** Call for every detected (sonar) gesture. Sent to the helper only when the switch is ON. */
  handleGesture(label: GestureLabel): void;
}

export function mountDesktopPanel(root: HTMLElement, session: LiveSession): DesktopPanel {
  root.innerHTML = `
    <div class="row" style="justify-content:space-between">
      <h2 style="margin:0">Desktop control <span class="muted" style="font-size:0.9rem;font-weight:400">(macOS)</span></h2>
      <label class="row" style="gap:0.4rem;cursor:pointer"><input type="checkbox" id="dc-enabled" disabled /> <strong>Send gestures to my Mac</strong></label>
    </div>
    <p class="muted" style="margin-top:0.4rem">Gestures can also control your Mac (volume, music, scrolling, slides) through a small helper program that runs on this laptop only.
      Start it with <code>npm run start</code> (or <code>npm run helper</code> in a second terminal), paste the token it prints, then turn the switch on.
      A <strong>typing guard</strong> ignores gestures for a moment after you use the keyboard or trackpad, so typing can't trigger actions.
      Only gesture names (like "push") are sent to the helper; audio never leaves this tab.</p>
    <div class="notice warn"><strong>Keep this tab open; you can switch to other apps.</strong> Chrome keeps a tab running while it plays sound, so keep the tone volume above 0. Swipes need Stereo two-tone mode.</div>
    <div class="grid two">
      <div style="display:flex;flex-direction:column;gap:0.7rem">
        <div class="status" id="dc-status"><span class="dot"></span><span id="dc-status-text">Helper: not connected</span></div>
        <div class="row" style="align-items:flex-end">
          <label class="field" style="flex:1;min-width:14rem">Helper token
            <input type="text" id="dc-token" autocomplete="off" spellcheck="false" placeholder="paste the 64-character token from the terminal" style="font-family:var(--mono);-webkit-text-security:disc" />
          </label>
          <button id="dc-connect">Connect</button>
          <button id="dc-forget" class="small" title="Remove the saved token from this browser">Forget</button>
        </div>
        <div class="row">
          <label class="field">Typing guard (ms)<input type="number" id="dc-guard" min="0" max="${MAX_SETTING_MS}" step="100" style="width:7rem" disabled /></label>
          <label class="field">Cooldown (ms)<input type="number" id="dc-cooldown" min="0" max="${MAX_SETTING_MS}" step="100" style="width:7rem" disabled /></label>
          <label class="row" style="gap:0.4rem;margin-top:1.2rem"><input type="checkbox" id="dc-notify" disabled /> macOS notification per action</label>
        </div>
        <p class="muted" style="font-size:0.85rem;margin:0">Typing guard: gestures within this many ms of your last key press or trackpad movement are ignored (0 = off). Cooldown: minimum time between two actions.</p>
      </div>
      <div>
        <table class="dc-map" style="width:100%;border-collapse:collapse">
          <thead><tr><th style="text-align:left">Gesture</th><th style="text-align:left">Mac action</th></tr></thead>
          <tbody id="dc-mapping"></tbody>
        </table>
      </div>
    </div>
    <div style="margin-top:0.8rem">
      <div class="muted" style="font-size:0.85rem;margin-bottom:0.3rem">Test an action (skips the typing guard; the first key-press or music test may trigger a macOS permission prompt)</div>
      <div class="row" id="dc-tests" style="gap:0.4rem"></div>
    </div>
    <div style="margin-top:0.8rem">
      <div class="muted" style="font-size:0.85rem">Last 10 events</div>
      <ol id="dc-log" class="log" style="list-style:none;margin:0.3rem 0 0;max-height:none"></ol>
    </div>`;

  const enabledBox = $('#dc-enabled', root) as HTMLInputElement;
  const statusEl = $('#dc-status', root);
  const statusText = $('#dc-status-text', root);
  const tokenInput = $('#dc-token', root) as HTMLInputElement;
  const guardInput = $('#dc-guard', root) as HTMLInputElement;
  const cooldownInput = $('#dc-cooldown', root) as HTMLInputElement;
  const notifyBox = $('#dc-notify', root) as HTMLInputElement;
  const mappingBody = $('#dc-mapping', root);
  const logEl = $('#dc-log', root);

  let token = safeGetJSON<string>(TOKEN_KEY) ?? '';
  tokenInput.value = token;
  const fetchFn: FetchFn = (url, init) => fetch(url, init);
  const client = new HelperClient(fetchFn, () => token, undefined, location.origin);
  let connected = false;
  let log: LogEntry[] = [];

  function addLog(e: LogEntry): void {
    log = pushLog(log, e);
    logEl.innerHTML = log.map((x) => {
      const color = x.kind === 'fired' ? 'var(--good)' : x.kind.startsWith('suppressed') ? 'var(--warn)' : x.kind === 'rejected' || x.kind === 'failed' ? 'var(--bad)' : 'var(--muted)';
      const time = new Date(Date.now() - (performance.now() - x.atMs)).toLocaleTimeString();
      return `<li><span class="muted">${time}</span> <strong style="color:${color}">${escapeHtml(x.kind)}</strong> ${escapeHtml(x.text)}</li>`;
    }).join('');
  }

  // --- mapping table + test buttons ------------------------------------------------
  const actionOptions = (['none', ...MAC_ACTIONS] as MacAction[]).map((a) => `<option value="${a}">${escapeHtml(MAC_ACTION_LABELS[a])}</option>`).join('');
  mappingBody.innerHTML = CONTROL_GESTURES.map((g) => `
    <tr><td style="padding:0.25rem 0.5rem 0.25rem 0">${escapeHtml(GESTURE_LABELS[g])}${g.startsWith('swipe') ? ' <span class="muted" style="font-size:0.8rem">(stereo)</span>' : ''}</td>
    <td><select data-gesture="${g}" disabled style="width:100%">${actionOptions}</select></td></tr>`).join('');
  const selects = Array.from(mappingBody.querySelectorAll<HTMLSelectElement>('select'));

  const testsEl = $('#dc-tests', root);
  testsEl.innerHTML = MAC_ACTIONS.map((a) => `<button class="small" data-test="${a}" disabled>${escapeHtml(MAC_ACTION_LABELS[a].replace(/ \(.*\)$/, ''))}</button>`).join('');
  const testButtons = Array.from(testsEl.querySelectorAll<HTMLButtonElement>('button'));
  testButtons.forEach((b) => b.addEventListener('click', async () => {
    const action = b.dataset.test as (typeof MAC_ACTIONS)[number];
    b.disabled = true;
    const res = await client.testAction(action);
    addLog(testLogEntry(res, performance.now(), action));
    b.disabled = !connected;
  }));

  // --- connection state ----------------------------------------------------------------
  function setControlsEnabled(on: boolean): void {
    [enabledBox, guardInput, cooldownInput, notifyBox, ...selects, ...testButtons].forEach((el) => { el.disabled = !on; });
  }

  function showStatus(text: string, kind: 'idle' | 'live' | 'warn' | 'error'): void {
    statusText.textContent = text;
    statusEl.className = `status ${kind}`;
  }

  /** Refresh inputs from the helper, without overwriting a field the user is editing. */
  function applyStatus(s: HelperStatus): void {
    const active = document.activeElement;
    for (const sel of selects) if (sel !== active) sel.value = s.mapping[sel.dataset.gesture as keyof HelperStatus['mapping']];
    if (guardInput !== active) guardInput.value = String(s.settings.typingGuardMs);
    if (cooldownInput !== active) cooldownInput.value = String(s.settings.cooldownMs);
    notifyBox.checked = s.settings.notifications;
    const idle = s.guard.lastIdleMs !== null ? ` · last idle reading ${Math.round(s.guard.lastIdleMs)} ms` : '';
    showStatus(`Helper: connected${enabledBox.checked ? ' · sending gestures' : ' · switch is OFF'}${idle}`, enabledBox.checked ? 'live' : 'idle');
  }

  let lastError = '';
  async function poll(): Promise<void> {
    if (!token) {
      connected = false;
      setControlsEnabled(false);
      showStatus('Helper: not connected (paste the token)', 'idle');
      return;
    }
    const res = await client.status();
    if (res.ok) {
      if (!connected) addLog({ atMs: performance.now(), kind: 'info', text: 'connected to the helper' });
      connected = true;
      lastError = '';
      setControlsEnabled(true);
      applyStatus(res.data);
    } else {
      if (connected || lastError !== res.message) addLog({ atMs: performance.now(), kind: res.kind === 'unauthorized' ? 'rejected' : 'info', text: res.message });
      connected = false;
      lastError = res.message;
      setControlsEnabled(false);
      enabledBox.disabled = true;
      showStatus(`Helper: ${res.kind === 'unauthorized' ? 'token rejected' : 'not reachable'}${enabledBox.checked ? ' (switch is ON, but gestures can’t be sent)' : ''}`, 'error');
    }
  }

  function saveToken(): void {
    const t = cleanToken(tokenInput.value);
    if (t && !looksLikeToken(t)) {
      showStatus('That doesn’t look like a helper token (64 letters/digits). Copy it from the terminal again.', 'warn');
      return;
    }
    token = t;
    tokenInput.value = t;
    if (t) safeSetJSON(TOKEN_KEY, t); else safeRemove(TOKEN_KEY);
    void poll();
  }
  $('#dc-connect', root).addEventListener('click', saveToken);
  tokenInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveToken(); });
  $('#dc-forget', root).addEventListener('click', () => { tokenInput.value = ''; saveToken(); enabledBox.checked = false; });

  enabledBox.addEventListener('change', () => {
    addLog({ atMs: performance.now(), kind: 'info', text: enabledBox.checked ? 'switch ON: gestures will be sent to the Mac' : 'switch OFF' });
    void poll();
  });

  // --- settings -> helper ----------------------------------------------------------------
  async function pushSettings(patch: SettingsPatch): Promise<void> {
    const res = await client.updateConfig(patch);
    if (res.ok) applyStatus(res.data);
    else addLog({ atMs: performance.now(), kind: 'failed', text: `couldn't save setting: ${res.message}` });
  }
  selects.forEach((sel) => sel.addEventListener('change', () => void pushSettings({ mapping: { [sel.dataset.gesture!]: sel.value as MacAction } })));
  const msValue = (el: HTMLInputElement) => Math.max(0, Math.min(MAX_SETTING_MS, Math.round(Number(el.value) || 0)));
  guardInput.addEventListener('change', () => void pushSettings({ typingGuardMs: msValue(guardInput) }));
  cooldownInput.addEventListener('change', () => void pushSettings({ cooldownMs: msValue(cooldownInput) }));
  notifyBox.addEventListener('change', () => void pushSettings({ notifications: notifyBox.checked }));

  // --- background-tab check: did audio frames keep flowing while hidden? --------------------
  let frames = 0;
  session.onFrame(() => { frames++; });
  let hiddenAt: { t: number; frames: number } | null = null;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hiddenAt = session.running && session.tonesPlaying ? { t: performance.now(), frames } : null;
    } else if (hiddenAt) {
      const hiddenMs = performance.now() - hiddenAt.t;
      if (hiddenMs > 3000 && session.running) {
        const hopMs = (session.engine.hop / session.engine.sampleRate) * 1000;
        const r = backgroundReport(hiddenMs, frames - hiddenAt.frames, hopMs);
        addLog({ atMs: performance.now(), kind: r.ok ? 'info' : 'failed', text: r.text });
      }
      hiddenAt = null;
    }
  });

  void poll();
  setInterval(() => void poll(), POLL_MS);

  return {
    handleGesture(label: GestureLabel): void {
      if (!enabledBox.checked || label === 'nothing') return;
      const at = performance.now();
      void client.sendGesture(label).then((res) => addLog(gestureLogEntry(label, res, at)));
    },
  };
}
