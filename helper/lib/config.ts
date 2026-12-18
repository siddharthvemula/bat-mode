/**
 * Helper configuration (helper/config.json): port, allowed origins, gesture -> action
 * mapping, typing guard, cooldown, notifications. Pure: reading/writing the file
 * happens in helper/server.ts.
 */

import {
  CONTROL_GESTURES, DEFAULT_COOLDOWN_MS, DEFAULT_MAPPING, DEFAULT_TYPING_GUARD_MS, HELPER_PORT,
  isMacAction, validateSettingsPatch,
  type DesktopSettings, type Mapping, type SettingsPatch,
} from '../../src/desktop/protocol.ts';
import { normalizeOrigin } from './security.ts';

export interface HelperConfig extends DesktopSettings {
  port: number;
  /** Exact origins allowed to call the helper. Edit the file (or BAT_MODE_ORIGINS) to add your Vercel URL. */
  allowedOrigins: string[];
  mapping: Mapping;
}

export const DEFAULT_ORIGINS = ['http://localhost:5173'];

export function defaultConfig(): HelperConfig {
  return {
    port: HELPER_PORT,
    allowedOrigins: DEFAULT_ORIGINS.slice(),
    mapping: { ...DEFAULT_MAPPING },
    typingGuardMs: DEFAULT_TYPING_GUARD_MS,
    cooldownMs: DEFAULT_COOLDOWN_MS,
    notifications: true,
  };
}

/** Comma-separated origins from an environment variable; invalid entries are dropped. */
export function originsFromEnv(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(',').map((s) => normalizeOrigin(s)).filter((s): s is string => !!s);
}

/**
 * Merge a parsed config.json with the defaults. Bad fields fall back to the default
 * and produce a warning (printed at startup) instead of crashing the helper.
 */
export function normalizeConfig(raw: unknown): { config: HelperConfig; warnings: string[] } {
  const config = defaultConfig();
  const warnings: string[] = [];
  if (raw === null || raw === undefined) return { config, warnings };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.push('config.json is not a JSON object; using defaults');
    return { config, warnings };
  }
  const r = raw as Record<string, unknown>;

  if (r.port !== undefined) {
    if (typeof r.port === 'number' && Number.isInteger(r.port) && r.port >= 1024 && r.port <= 65535) config.port = r.port;
    else warnings.push(`ignoring invalid port ${JSON.stringify(r.port)}`);
  }
  if (r.allowedOrigins !== undefined) {
    if (Array.isArray(r.allowedOrigins)) {
      const good: string[] = [];
      for (const o of r.allowedOrigins) {
        const n = typeof o === 'string' ? normalizeOrigin(o) : null;
        if (n) good.push(n);
        else warnings.push(`ignoring invalid origin ${JSON.stringify(o)} (use e.g. "https://bat-mode.vercel.app", no path)`);
      }
      config.allowedOrigins = dedupe(good);
    } else warnings.push('allowedOrigins must be a list of URLs');
  }

  if (r.mapping !== undefined) {
    if (r.mapping && typeof r.mapping === 'object' && !Array.isArray(r.mapping)) {
      const m = r.mapping as Record<string, unknown>;
      for (const g of CONTROL_GESTURES) {
        if (m[g] === undefined) continue;
        if (isMacAction(m[g])) config.mapping[g] = m[g];
        else warnings.push(`ignoring unknown action ${JSON.stringify(m[g])} for ${g}`);
      }
    } else warnings.push('mapping must be an object');
  }
  const settings = validateSettingsPatch(pick(r, ['typingGuardMs', 'cooldownMs', 'notifications']));
  if (settings.ok) Object.assign(config, settings.patch);
  else warnings.push(`${settings.error}; using defaults for guard/cooldown/notifications`);
  return { config, warnings };
}

/** Apply a validated settings change from the web page (never touches port or origins). */
export function applySettingsPatch(config: HelperConfig, patch: SettingsPatch): HelperConfig {
  return {
    ...config,
    mapping: { ...config.mapping, ...patch.mapping },
    typingGuardMs: patch.typingGuardMs ?? config.typingGuardMs,
    cooldownMs: patch.cooldownMs ?? config.cooldownMs,
    notifications: patch.notifications ?? config.notifications,
  };
}

/** The full allowlist: origins from config.json plus any from the BAT_MODE_ORIGINS environment variable (never saved). */
export function effectiveOrigins(config: HelperConfig, envOrigins: string[]): string[] {
  return dedupe([...config.allowedOrigins, ...envOrigins]);
}

export function serializeConfig(config: HelperConfig): string {
  return JSON.stringify(config, null, 2) + '\n';
}

function dedupe(xs: string[]): string[] {
  return [...new Set(xs)];
}

function pick(r: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (r[k] !== undefined) out[k] = r[k];
  return out;
}
