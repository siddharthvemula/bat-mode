import { describe, expect, it } from 'vitest';
import { safeGetJSON, safeRemove, safeSetJSON, type KeyValueStorage } from '../src/data/safe-storage';

class MemoryStorage implements KeyValueStorage {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

const throwing: KeyValueStorage = {
  getItem() { throw new Error('SecurityError'); },
  setItem() { throw new Error('QuotaExceededError'); },
  removeItem() { throw new Error('nope'); },
};

describe('safe storage wrapper', () => {
  it('round-trips JSON', () => {
    const s = new MemoryStorage();
    expect(safeSetJSON('k', { a: 1 }, s)).toBe(true);
    expect(safeGetJSON<{ a: number }>('k', s)).toEqual({ a: 1 });
    expect(safeRemove('k', s)).toBe(true);
    expect(safeGetJSON('k', s)).toBeNull();
  });

  it('never throws when storage throws (private mode / quota exceeded)', () => {
    expect(safeSetJSON('k', 1, throwing)).toBe(false);
    expect(safeGetJSON('k', throwing)).toBeNull();
    expect(safeRemove('k', throwing)).toBe(false);
  });

  it('returns null for corrupted JSON and when storage is missing', () => {
    const s = new MemoryStorage();
    s.setItem('k', '{not json');
    expect(safeGetJSON('k', s)).toBeNull();
    expect(safeGetJSON('k', null)).toBeNull();
    expect(safeSetJSON('k', 1, null)).toBe(false);
  });
});
