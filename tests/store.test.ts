import { describe, expect, it } from 'vitest';
import { BAND_BINS, WINDOW_FRAMES, bytesToBase64, emptyDataset, type Sample, type SessionMeta } from '../src/data/dataset';
import { DataStore } from '../src/data/store';

const meta = (id: string): SessionMeta => ({
  id, personId: 'P01', laptop: 'L', room: 'R', distanceCm: 25, mode: 'mono', carriers: [20000], sampleRate: 48000,
  fftSize: 4096, hop: 1024, volume: 0.2, startedAt: new Date().toISOString(), notes: '', userAgent: '',
  featureOptions: { halfWidth: 20, guard: 2, thresholdDb: 10, minScore: 6 }, discarded: 0, nothingMinutes: {},
});
const sample = (id: string, sessionId: string): Sample => ({
  id, sessionId, label: 'push', source: 'episode', t: Date.now(), frames: WINDOW_FRAMES, carriers: 1, bins: BAND_BINS,
  data: bytesToBase64(new Uint8Array(WINDOW_FRAMES * BAND_BINS)),
});

describe('DataStore without IndexedDB (memory fallback, as in Node or a locked-down browser)', () => {
  it('falls back to memory, flags it as not persistent, and still works', async () => {
    const s = await DataStore.open();
    expect(s.persistent).toBe(false);
    await s.saveSession(meta('s1'));
    await s.addSample(sample('a', 's1'));
    await s.addSample(sample('b', 's1'));
    expect(await s.getSamples('s1')).toHaveLength(2);
    await s.deleteSample('a');
    expect((await s.exportDataset()).samples.map((x) => x.id)).toEqual(['b']);
  });

  it('import adds only new items; delete removes a session and its samples', async () => {
    const s = await DataStore.open();
    const ds = { ...emptyDataset(), sessions: [meta('s1'), meta('s2')], samples: [sample('a', 's1'), sample('c', 's2')] };
    expect(await s.importDataset(ds)).toMatchObject({ sessions: 2, samples: 2 });
    expect(await s.importDataset(ds)).toMatchObject({ sessions: 0, samples: 0, duplicates: 2 });
    await s.deleteSession('s1');
    const out = await s.exportDataset();
    expect(out.sessions.map((x) => x.id)).toEqual(['s2']);
    expect(out.samples.map((x) => x.id)).toEqual(['c']);
  });
});
