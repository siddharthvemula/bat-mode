/**
 * Train / validation / test splits BY GROUP (person + laptop + room), never by
 * window. Windows from one session are highly correlated (same hand, same
 * room echo, same speaker quirks); splitting them randomly would leak and make
 * accuracy look far better than it will be for a new user.
 */

import { groupKey, type Sample, type SessionMeta } from './dataset';

export type SplitName = 'train' | 'val' | 'test';
export type Assignment = Record<string, SplitName>;

export interface GroupInfo {
  key: string;
  sessionIds: string[];
  samples: number;
}

export function groupSessions(sessions: SessionMeta[], samples: Sample[]): GroupInfo[] {
  const counts = new Map<string, number>();
  for (const s of samples) counts.set(s.sessionId, (counts.get(s.sessionId) ?? 0) + 1);
  const groups = new Map<string, GroupInfo>();
  for (const s of sessions) {
    const k = groupKey(s);
    const g = groups.get(k) ?? { key: k, sessionIds: [], samples: 0 };
    g.sessionIds.push(s.id);
    g.samples += counts.get(s.id) ?? 0;
    groups.set(k, g);
  }
  return [...groups.values()].sort((a, b) => a.key.localeCompare(b.key));
}

function shuffled<T>(xs: T[], seed: number): T[] {
  let a = seed >>> 0;
  const r = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = xs.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Seeded automatic split of group keys. Needs >= 2 groups (train + test); with >= 3
 * there is also a validation group. Roughly 60/20/20 by group count.
 */
export function autoSplit(keys: string[], seed = 1, valFrac = 0.2, testFrac = 0.2): Assignment {
  const uniq = [...new Set(keys)].sort();
  if (uniq.length < 2) throw new Error(`An honest split needs at least 2 groups (person + laptop + room); found ${uniq.length}. Record another session in a different room, on a different laptop, or with another person.`);
  const order = shuffled(uniq, seed);
  const nTest = Math.max(1, Math.round(uniq.length * testFrac));
  const nVal = uniq.length >= 3 ? Math.max(1, Math.round(uniq.length * valFrac)) : 0;
  const out: Assignment = {};
  order.forEach((k, i) => (out[k] = i < nTest ? 'test' : i < nTest + nVal ? 'val' : 'train'));
  return out;
}

export interface SplitCheck {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export function checkSplit(assign: Assignment, keys: string[]): SplitCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const by = (s: SplitName) => keys.filter((k) => assign[k] === s);
  if (by('train').length === 0) errors.push('No group is assigned to training.');
  if (by('test').length === 0) errors.push('No group is assigned to test.');
  if (by('val').length === 0) warnings.push('No validation group: training will run a fixed number of epochs and use a default "nothing" threshold of 0.5.');
  for (const k of keys) if (!assign[k]) errors.push(`Group "${k}" has no split.`);
  return { ok: errors.length === 0, errors, warnings };
}

export function samplesForSplit(samples: Sample[], sessions: SessionMeta[], assign: Assignment, split: SplitName): Sample[] {
  const keyOf = new Map(sessions.map((s) => [s.id, groupKey(s)]));
  return samples.filter((x) => assign[keyOf.get(x.sessionId) ?? ''] === split);
}

/** Independent leakage check: no group may have samples in two different splits. */
export function findLeakage(splits: Record<SplitName, Sample[]>, sessions: SessionMeta[]): string[] {
  const keyOf = new Map(sessions.map((s) => [s.id, groupKey(s)]));
  const seen = new Map<string, SplitName>();
  const leaks = new Set<string>();
  for (const name of ['train', 'val', 'test'] as SplitName[]) {
    for (const x of splits[name]) {
      const k = keyOf.get(x.sessionId) ?? `?${x.sessionId}`;
      const prev = seen.get(k);
      if (prev && prev !== name) leaks.add(k);
      seen.set(k, prev ?? name);
    }
  }
  return [...leaks];
}

/** Leave-one-group-out folds: each group is the test set once; the next group (cyclically) is validation. */
export function logoFolds(keys: string[]): Assignment[] {
  const uniq = [...new Set(keys)].sort();
  if (uniq.length < 3) return [];
  return uniq.map((testKey, i) => {
    const valKey = uniq[(i + 1) % uniq.length];
    const a: Assignment = {};
    for (const k of uniq) a[k] = k === testKey ? 'test' : k === valKey ? 'val' : 'train';
    return a;
  });
}
