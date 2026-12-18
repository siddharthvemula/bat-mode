/**
 * The dataset format, and pure helpers to build, encode, validate and merge it.
 *
 * One sample = one spectrogram window: WINDOW_FRAMES frames x carriers x BAND_BINS bins of
 * "excess over the room reference" in dB (exactly what the detector sees), quantised to
 * 0.2 dB steps in a Uint8Array (0-51 dB) and stored as base64. A mono sample is ~2.2 KB
 * of JSON, a stereo one ~4.4 KB.
 */

import type { GestureLabel } from '../gestures/rules';

export const DATASET_FORMAT = 'bat-mode-dataset';
export const DATASET_VERSION = 1;
/** Frames per window: 40 x ~21.3 ms = ~853 ms, long enough for a double tap plus the 100 ms end wait. */
export const WINDOW_FRAMES = 40;
/** Bins per carrier: +-20 around the carrier (+-234 Hz at FFT 4096, ~ +-2 m/s at 20 kHz). */
export const BAND_BINS = 41;
export const QUANT_STEP_DB = 0.2;

export type SampleSource = 'episode' | 'no_episode';

export interface Sample {
  id: string;
  sessionId: string;
  label: GestureLabel;
  /**
   * 'episode': the shared segmenter found motion and the window ends where that episode closed
   * (exactly what the live detector would classify). 'no_episode': the segmenter never triggered
   * (a missed gesture, or a truly quiet "nothing"); the window is the last frames of the recording.
   */
  source: SampleSource;
  /** Optional activity tag for "nothing" recordings (typing, talking, ...). */
  activity?: string;
  t: number;
  frames: number;
  carriers: number;
  bins: number;
  /** base64 of Uint8Array, layout [frame][carrier][bin], value = round(dB / QUANT_STEP_DB). */
  data: string;
}

export interface SessionMeta {
  id: string;
  personId: string;
  laptop: string;
  room: string;
  distanceCm: number;
  mode: 'mono' | 'stereo';
  carriers: number[];
  sampleRate: number;
  fftSize: number;
  hop: number;
  volume: number;
  startedAt: string;
  notes: string;
  userAgent: string;
  featureOptions: { halfWidth: number; guard: number; thresholdDb: number; minScore: number };
  /** Samples the user discarded as mistakes (kept as a count for transparency). */
  discarded: number;
  /** Minutes of long "nothing" recording per activity. */
  nothingMinutes: Record<string, number>;
}

export interface Dataset {
  format: typeof DATASET_FORMAT;
  version: typeof DATASET_VERSION;
  exportedAt: string;
  sessions: SessionMeta[];
  samples: Sample[];
}

/** The unit we split on: the same person + laptop + room is one group, even across days. */
export function groupKey(s: Pick<SessionMeta, 'personId' | 'laptop' | 'room'>): string {
  const n = (x: string) => x.trim().toLowerCase().replace(/\s+/g, ' ');
  return `${n(s.personId)} | ${n(s.laptop)} | ${n(s.room)}`;
}

export function newId(prefix: string): string {
  const rnd = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rnd}`;
}

// --- quantisation + base64 ----------------------------------------------------

/** frames[f][c] = Float32Array(bins) of excess dB  ->  Uint8Array [f][c][b]. */
export function quantizeWindow(frames: Float32Array[][], bins = BAND_BINS): Uint8Array {
  const nC = frames[0]?.length ?? 0;
  const out = new Uint8Array(frames.length * nC * bins);
  let i = 0;
  for (const fr of frames) {
    for (let c = 0; c < nC; c++) {
      const band = fr[c];
      for (let b = 0; b < bins; b++) {
        const q = Math.round((band ? band[b] : 0) / QUANT_STEP_DB);
        out[i++] = q < 0 ? 0 : q > 255 ? 255 : q;
      }
    }
  }
  return out;
}

/** Inverse of quantizeWindow, flat Float32Array in the same [f][c][b] layout. */
export function dequantize(data: Uint8Array): Float32Array {
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] * QUANT_STEP_DB;
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Decoded window as frames[f][c] = Float32Array(bins) of dB (for features / the rule baseline). */
export function decodeSample(s: Sample): Float32Array[][] {
  const flat = dequantize(base64ToBytes(s.data));
  const frames: Float32Array[][] = [];
  for (let f = 0; f < s.frames; f++) {
    const row: Float32Array[] = [];
    for (let c = 0; c < s.carriers; c++) {
      const off = (f * s.carriers + c) * s.bins;
      row.push(flat.subarray(off, off + s.bins));
    }
    frames.push(row);
  }
  return frames;
}

/** Window of `len` frames ending at index `end` (inclusive), zero-padded at the start if needed. */
export function sliceWindow(excess: Float32Array[][], end: number, len = WINDOW_FRAMES, bins = BAND_BINS): Float32Array[][] {
  const nC = excess[0]?.length ?? 1;
  const out: Float32Array[][] = [];
  for (let i = end - len + 1; i <= end; i++) {
    out.push(i >= 0 && i < excess.length ? excess[i] : Array.from({ length: nC }, () => new Float32Array(bins)));
  }
  return out;
}

// --- schedule -------------------------------------------------------------------

/** Seeded shuffle (mulberry32) so a schedule can be reproduced. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Interleaved schedule: `perClass` blocks, each block has every class once in a random order.
 * Interleaving matters: recording all pushes first and all pulls last would let a model learn
 * "time in session" (fatigue, drift, room changes) instead of the gesture.
 */
export function makeSchedule<T>(classes: T[], perClass: number, seed = 1): T[] {
  const r = rng(seed);
  const out: T[] = [];
  for (let b = 0; b < perClass; b++) {
    const block = classes.slice();
    for (let i = block.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [block[i], block[j]] = [block[j], block[i]];
    }
    // Avoid the same class twice in a row across block boundaries.
    if (out.length && block.length > 1 && block[0] === out[out.length - 1]) [block[0], block[1]] = [block[1], block[0]];
    out.push(...block);
  }
  return out;
}

// --- validation + merge -----------------------------------------------------------

export function emptyDataset(): Dataset {
  return { format: DATASET_FORMAT, version: DATASET_VERSION, exportedAt: new Date().toISOString(), sessions: [], samples: [] };
}

export function validateDataset(obj: unknown): { ok: true; dataset: Dataset } | { ok: false; error: string } {
  const d = obj as Partial<Dataset>;
  if (!d || typeof d !== 'object') return { ok: false, error: 'Not a JSON object.' };
  if (d.format !== DATASET_FORMAT) return { ok: false, error: `This is not a Bat Mode dataset file (format "${String(d.format)}").` };
  if (d.version !== DATASET_VERSION) return { ok: false, error: `Unsupported dataset version ${String(d.version)}.` };
  if (!Array.isArray(d.sessions) || !Array.isArray(d.samples)) return { ok: false, error: 'Missing sessions or samples.' };
  const ids = new Set(d.sessions.map((s) => s.id));
  for (const s of d.samples) {
    if (!ids.has(s.sessionId)) return { ok: false, error: `Sample ${s.id} refers to unknown session ${s.sessionId}.` };
    if (s.frames * s.carriers * s.bins !== Math.floor((s.data.length * 3) / 4) - (s.data.endsWith('==') ? 2 : s.data.endsWith('=') ? 1 : 0)) {
      return { ok: false, error: `Sample ${s.id} has the wrong amount of data.` };
    }
  }
  return { ok: true, dataset: d as Dataset };
}

/** Merge datasets, de-duplicating sessions and samples by id (later files never overwrite earlier ones). */
export function mergeDatasets(...sets: Dataset[]): { dataset: Dataset; duplicates: number } {
  const out = emptyDataset();
  const sIds = new Set<string>();
  const xIds = new Set<string>();
  let duplicates = 0;
  for (const d of sets) {
    for (const s of d.sessions) if (!sIds.has(s.id)) { sIds.add(s.id); out.sessions.push(s); }
    for (const x of d.samples) {
      if (xIds.has(x.id)) { duplicates++; continue; }
      xIds.add(x.id);
      out.samples.push(x);
    }
  }
  return { dataset: out, duplicates };
}

/** Count samples per label (optionally only those from the segmenter's episodes). */
export function countByLabel(samples: Sample[], source?: SampleSource): Record<string, number> {
  const c: Record<string, number> = {};
  for (const s of samples) if (!source || s.source === source) c[s.label] = (c[s.label] ?? 0) + 1;
  return c;
}
