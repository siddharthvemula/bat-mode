import { describe, expect, it } from 'vitest';
import { MAC_ACTIONS } from '../src/desktop/protocol';
import {
  KEY_CODES, appleScriptString, buildActionScript, chooseMediaApp, explainOsascriptError, keyCodeScript, notificationScript,
} from '../helper/lib/applescript';
import { applySettingsPatch, defaultConfig, effectiveOrigins, normalizeConfig, originsFromEnv, serializeConfig } from '../helper/lib/config';
import { parseHidIdleMs } from '../helper/lib/idle';
import { runMacAction, type SystemCalls } from '../helper/lib/run-action';
import {
  checkToken, constantTimeEqual, corsHeaders, extractToken, isHostAllowed, isOriginAllowed, isWellFormedToken, normalizeOrigin,
} from '../helper/lib/security';

const TOKEN = 'ab'.repeat(32);

describe('helper security checks', () => {
  it('constant-time comparison is still a correct comparison', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
    expect(constantTimeEqual('', '')).toBe(true);
  });

  it('accepts only the exact 64-hex token', () => {
    expect(isWellFormedToken(TOKEN)).toBe(true);
    expect(isWellFormedToken(TOKEN.toUpperCase())).toBe(false);
    expect(checkToken(TOKEN, TOKEN)).toBe(true);
    expect(checkToken(TOKEN, TOKEN.slice(0, 63) + 'c')).toBe(false);
    expect(checkToken(TOKEN, null)).toBe(false);
    expect(checkToken(TOKEN, '')).toBe(false);
    expect(checkToken('short', 'short')).toBe(false); // a malformed expected token never matches
  });

  it('reads the token from the header or the JSON body', () => {
    expect(extractToken({ 'x-bat-mode-token': ` ${TOKEN} ` }, undefined)).toBe(TOKEN);
    expect(extractToken({}, { token: TOKEN, gesture: 'push' })).toBe(TOKEN);
    expect(extractToken({}, { token: 5 })).toBeNull();
    expect(extractToken({}, undefined)).toBeNull();
  });

  it('origin allowlist is exact', () => {
    const allow = ['http://localhost:5173', 'https://bat-mode.vercel.app'];
    expect(isOriginAllowed('http://localhost:5173', allow)).toBe(true);
    expect(isOriginAllowed('https://BAT-MODE.vercel.app', allow)).toBe(true);
    expect(isOriginAllowed('http://localhost:5174', allow)).toBe(false);
    expect(isOriginAllowed('http://127.0.0.1:5173', allow)).toBe(false);
    expect(isOriginAllowed('https://bat-mode.vercel.app.evil.com', allow)).toBe(false);
    expect(isOriginAllowed('https://evil-bat-mode.vercel.app', allow)).toBe(false);
    expect(isOriginAllowed('null', allow)).toBe(false);
    expect(isOriginAllowed(undefined, allow)).toBe(false);
    expect(normalizeOrigin('https://x.dev/')).toBe('https://x.dev');
    expect(normalizeOrigin('https://x.dev/path')).toBeNull();
    expect(normalizeOrigin('file:///etc')).toBeNull();
  });

  it('Host header must be loopback on our port (DNS rebinding defence)', () => {
    expect(isHostAllowed('127.0.0.1:47651', 47651)).toBe(true);
    expect(isHostAllowed('localhost:47651', 47651)).toBe(true);
    expect(isHostAllowed('evil.example:47651', 47651)).toBe(false);
    expect(isHostAllowed('127.0.0.1:80', 47651)).toBe(false);
    expect(isHostAllowed(undefined, 47651)).toBe(false);
  });

  it('CORS headers echo only the given origin and add Private Network consent when asked', () => {
    const h = corsHeaders('http://localhost:5173', false);
    expect(h['Access-Control-Allow-Origin']).toBe('http://localhost:5173');
    expect(h['Access-Control-Allow-Headers']).toContain('x-bat-mode-token');
    expect(h['Access-Control-Allow-Private-Network']).toBeUndefined();
    expect(corsHeaders('https://a.b', true)['Access-Control-Allow-Private-Network']).toBe('true');
  });
});

describe('AppleScript builders', () => {
  it('has a plan for every action', () => {
    for (const a of MAC_ACTIONS) {
      const p = buildActionScript(a, 'Spotify');
      expect(p.kind).toBe('script');
    }
  });

  it('volume and mute use StandardAdditions with a 10% step', () => {
    expect(buildActionScript('volume_up', null)).toMatchObject({ kind: 'script', synthetic: false, script: expect.stringContaining('+ 10') });
    expect(buildActionScript('volume_down', null)).toMatchObject({ script: expect.stringContaining('- 10') });
    expect(buildActionScript('mute_toggle', null)).toMatchObject({ script: expect.stringContaining('output muted') });
  });

  it('media actions target the chosen player, or skip if none is running', () => {
    expect(buildActionScript('play_pause', 'Spotify')).toMatchObject({ script: 'tell application "Spotify" to playpause', app: 'Spotify' });
    expect(buildActionScript('next_track', 'Music')).toMatchObject({ script: 'tell application "Music" to next track' });
    expect(buildActionScript('previous_track', 'Music')).toMatchObject({ script: 'tell application "Music" to previous track' });
    expect(buildActionScript('play_pause', null)).toEqual({ kind: 'skip', reason: 'neither Spotify nor Music is running' });
    expect(chooseMediaApp({ Spotify: true, Music: true })).toBe('Spotify');
    expect(chooseMediaApp({ Spotify: false, Music: true })).toBe('Music');
    expect(chooseMediaApp({ Spotify: false, Music: false })).toBeNull();
  });

  it('scroll and slide actions press Page Down/Up and arrow keys via System Events', () => {
    expect(buildActionScript('scroll_down', null)).toEqual({ kind: 'script', synthetic: true, script: `tell application "System Events" to key code ${KEY_CODES.pageDown}` });
    expect(buildActionScript('scroll_up', null)).toMatchObject({ script: expect.stringContaining('key code 116') });
    expect(buildActionScript('next_slide', null)).toMatchObject({ script: expect.stringContaining('key code 124') });
    expect(buildActionScript('previous_slide', null)).toMatchObject({ script: expect.stringContaining('key code 123') });
    expect(() => keyCodeScript(999)).toThrow();
  });

  it('escapes strings so text can never break out of the literal', () => {
    expect(appleScriptString('say "hi"')).toBe('"say \\"hi\\""');
    expect(appleScriptString('a\\b')).toBe('"a\\\\b"');
    expect(appleScriptString('x\n" & do shell script "ls')).toBe('"x \\" & do shell script \\"ls"');
    expect(notificationScript('Bat Mode', 'Volume up', 'push')).toBe('display notification "Volume up" with title "Bat Mode" subtitle "push"');
  });

  it('explains permission errors', () => {
    expect(explainOsascriptError('execution error: System Events got an error: osascript is not allowed to send keystrokes. (1002)')).toMatch(/Accessibility/);
    expect(explainOsascriptError('Not authorized to send Apple events to Spotify. (-1743)')).toMatch(/Automation/);
    expect(explainOsascriptError('')).toBe('osascript failed');
  });
});

describe('idle time parsing', () => {
  it('reads HIDIdleTime (ns) as ms', () => {
    const out = '+-o IOHIDSystem  <class IOHIDSystem>\n  {\n    "HIDIdleTime" = 472112958\n    "IOClass" = "IOHIDSystem"\n  }';
    expect(parseHidIdleMs(out)).toBeCloseTo(472.112958, 6);
    expect(parseHidIdleMs('nothing here')).toBeNull();
  });
});

describe('helper config', () => {
  it('defaults', () => {
    const c = defaultConfig();
    expect(c.port).toBe(47651);
    expect(c.allowedOrigins).toEqual(['http://localhost:5173']);
    expect(c.typingGuardMs).toBe(1200);
    expect(c.cooldownMs).toBe(800);
    expect(c.notifications).toBe(true);
  });

  it('merges a partial file and warns about bad fields instead of crashing', () => {
    const { config, warnings } = normalizeConfig({
      allowedOrigins: ['http://localhost:5173', 'https://bat-mode.vercel.app/', 'not a url'],
      mapping: { push: 'scroll_down', pull: 'format_disk' },
      typingGuardMs: 2000,
      port: 22,
    });
    expect(config.allowedOrigins).toEqual(['http://localhost:5173', 'https://bat-mode.vercel.app']);
    expect(config.mapping.push).toBe('scroll_down');
    expect(config.mapping.pull).toBe('volume_down');
    expect(config.typingGuardMs).toBe(2000);
    expect(config.port).toBe(47651);
    expect(warnings).toHaveLength(3);
    expect(normalizeConfig('garbage').warnings).toHaveLength(1);
    expect(normalizeConfig(null).config).toEqual(defaultConfig());
  });

  it('environment origins are added to the allowlist but never saved', () => {
    const env = originsFromEnv('https://my-app.vercel.app, junk ,http://localhost:5173');
    expect(env).toEqual(['https://my-app.vercel.app', 'http://localhost:5173']);
    const c = defaultConfig();
    expect(effectiveOrigins(c, env)).toEqual(['http://localhost:5173', 'https://my-app.vercel.app']);
    expect(JSON.parse(serializeConfig(c)).allowedOrigins).toEqual(['http://localhost:5173']);
  });

  it('settings patches never touch port or origins', () => {
    const c = applySettingsPatch(defaultConfig(), { mapping: { double_tap: 'mute_toggle' }, cooldownMs: 0 });
    expect(c.mapping.double_tap).toBe('mute_toggle');
    expect(c.mapping.push).toBe('volume_up');
    expect(c.cooldownMs).toBe(0);
    expect(c.port).toBe(47651);
  });
});

function fakeSys(running: Record<string, boolean>, fail?: string): SystemCalls & { scripts: string[]; checked: string[] } {
  const scripts: string[] = [];
  const checked: string[] = [];
  return {
    scripts, checked,
    async osascript(s) { scripts.push(s); if (fail) throw new Error(fail); },
    async isRunning(name) { checked.push(name); return !!running[name]; },
    async readIdleMs() { return 5000; },
  };
}

describe('runMacAction', () => {
  it('controls Spotify when it is running (without checking Music)', async () => {
    const sys = fakeSys({ Spotify: true, Music: true });
    const out = await runMacAction('play_pause', sys);
    expect(out).toMatchObject({ ok: true, synthetic: false });
    expect(sys.scripts).toEqual(['tell application "Spotify" to playpause']);
    expect(sys.checked).toEqual(['Spotify']);
  });

  it('falls back to Music, and does nothing when neither runs', async () => {
    const sys = fakeSys({ Music: true });
    await runMacAction('next_track', sys);
    expect(sys.scripts).toEqual(['tell application "Music" to next track']);
    const none = fakeSys({});
    const out = await runMacAction('previous_track', none);
    expect(out).toMatchObject({ ok: false, skipped: true });
    expect(none.scripts).toEqual([]);
  });

  it('marks key presses as synthetic and turns permission errors into advice', async () => {
    expect(await runMacAction('scroll_down', fakeSys({}))).toMatchObject({ ok: true, synthetic: true });
    const out = await runMacAction('next_slide', fakeSys({}, 'osascript is not allowed to send keystrokes. (1002)'));
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/Accessibility/);
  });
});
