/**
 * localStorage, wrapped so it can never crash the app.
 *
 * localStorage can throw (private browsing, storage full, disabled cookies, or
 * simply not existing in tests). Every access goes through these helpers, and
 * callers get `null` / `false` instead of an exception. JSON export/import is
 * the durable backup; this is only a convenience cache.
 */

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function safeGetJSON<T>(key: string, storage: KeyValueStorage | null = defaultStorage()): T | null {
  try {
    const raw = storage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function safeSetJSON(key: string, value: unknown, storage: KeyValueStorage | null = defaultStorage()): boolean {
  try {
    if (!storage) return false;
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function safeRemove(key: string, storage: KeyValueStorage | null = defaultStorage()): boolean {
  try {
    storage?.removeItem(key);
    return !!storage;
  } catch {
    return false;
  }
}
