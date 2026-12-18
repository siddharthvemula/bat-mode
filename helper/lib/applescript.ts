/**
 * Build the osascript (AppleScript) for each Mac action. Pure.
 *
 * The web page only ever sends an action *name* from a fixed list; every script
 * below is a constant (or built from constants). Nothing from a request is ever
 * pasted into a script, and the scripts run via execFile (no shell).
 */

import type { RealMacAction } from '../../src/desktop/protocol.ts';

/** macOS virtual key codes (Carbon kVK_*). */
export const KEY_CODES = {
  pageDown: 121,
  pageUp: 116,
  rightArrow: 124,
  leftArrow: 123,
} as const;

export type MediaApp = 'Spotify' | 'Music';
export const MEDIA_APPS: MediaApp[] = ['Spotify', 'Music'];

export const MEDIA_ACTIONS: RealMacAction[] = ['play_pause', 'next_track', 'previous_track'];
/** Actions that press a key via System Events (need Accessibility permission). */
export const KEY_ACTIONS: RealMacAction[] = ['scroll_down', 'scroll_up', 'next_slide', 'previous_slide'];

export function isMediaAction(a: RealMacAction): boolean {
  return MEDIA_ACTIONS.includes(a);
}

/** Spotify if it's running, otherwise Apple Music if it's running, otherwise nothing. */
export function chooseMediaApp(running: { Spotify: boolean; Music: boolean }): MediaApp | null {
  if (running.Spotify) return 'Spotify';
  if (running.Music) return 'Music';
  return null;
}

/** Quote a string as an AppleScript string literal. */
export function appleScriptString(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ')}"`;
}

export function keyCodeScript(code: number): string {
  if (!Number.isInteger(code) || code < 0 || code > 127) throw new Error(`bad key code ${code}`);
  return `tell application "System Events" to key code ${code}`;
}

export type ActionPlan =
  | { kind: 'script'; script: string; synthetic: boolean; app?: MediaApp }
  | { kind: 'skip'; reason: string };

/** The script for an action. Media actions need to know which player (if any) is running. */
export function buildActionScript(action: RealMacAction, mediaApp: MediaApp | null): ActionPlan {
  switch (action) {
    case 'volume_up':
      return { kind: 'script', synthetic: false, script: 'set volume output volume (((output volume of (get volume settings)) + 10))' };
    case 'volume_down':
      return { kind: 'script', synthetic: false, script: 'set volume output volume (((output volume of (get volume settings)) - 10))' };
    case 'mute_toggle':
      return { kind: 'script', synthetic: false, script: 'set volume output muted (not (output muted of (get volume settings)))' };
    case 'play_pause':
    case 'next_track':
    case 'previous_track': {
      if (!mediaApp) return { kind: 'skip', reason: 'neither Spotify nor Music is running' };
      const verb = action === 'play_pause' ? 'playpause' : action === 'next_track' ? 'next track' : 'previous track';
      return { kind: 'script', synthetic: false, app: mediaApp, script: `tell application ${appleScriptString(mediaApp)} to ${verb}` };
    }
    case 'scroll_down':
      return { kind: 'script', synthetic: true, script: keyCodeScript(KEY_CODES.pageDown) };
    case 'scroll_up':
      return { kind: 'script', synthetic: true, script: keyCodeScript(KEY_CODES.pageUp) };
    case 'next_slide':
      return { kind: 'script', synthetic: true, script: keyCodeScript(KEY_CODES.rightArrow) };
    case 'previous_slide':
      return { kind: 'script', synthetic: true, script: keyCodeScript(KEY_CODES.leftArrow) };
  }
}

export function notificationScript(title: string, message: string, subtitle?: string): string {
  return `display notification ${appleScriptString(message)} with title ${appleScriptString(title)}` +
    (subtitle ? ` subtitle ${appleScriptString(subtitle)}` : '');
}

/** Turn osascript's error text into a hint about the missing macOS permission. */
export function explainOsascriptError(stderr: string): string {
  const s = stderr.toLowerCase();
  if (s.includes('not allowed to send keystrokes') || s.includes('(1002)') || s.includes('assistive access')) {
    return 'macOS blocked the key press: give your terminal app Accessibility permission (System Settings > Privacy & Security > Accessibility), then restart the helper.';
  }
  if (s.includes('-1743') || s.includes('not authorized to send apple events')) {
    return 'macOS blocked controlling another app: allow it in System Settings > Privacy & Security > Automation (your terminal app > Spotify / Music / System Events).';
  }
  if (s.includes('-600') || s.includes("isn't running") || s.includes('not running')) {
    return 'The app stopped running before the command arrived.';
  }
  return stderr.trim().slice(0, 300) || 'osascript failed';
}
