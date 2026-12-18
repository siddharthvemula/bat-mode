/**
 * The learned gesture classifier: a small 1D CNN in TensorFlow.js.
 *
 * Input: one window of WINDOW_FRAMES frames x (carriers * BAND_BINS) channels,
 * the excess-dB spectrogram around each carrier, standardised with train-set
 * statistics. Convolutions run along time; the frequency bins are channels, so
 * the network can learn which Doppler offsets (speeds) matter and how they
 * evolve (toward then away = tap, left tone then right tone = swipe).
 *
 *   Conv1D(16, k5) -> MaxPool(2) -> Conv1D(32, k3) -> MaxPool(2) -> Conv1D(32, k3)
 *   -> Flatten -> Dropout(0.3) -> Dense(32) -> Dense(classes, softmax)
 *
 * 18,372 parameters in mono (measured with countParams) and about 21.7k in stereo, far under the 100k budget, so it
 * trains in seconds to minutes in a browser and runs in well under a millisecond.
 */

import { safeGetJSON, safeSetJSON } from '../data/safe-storage';
import { BAND_BINS, WINDOW_FRAMES } from '../data/dataset';
import type { EpisodeClassifier } from '../live';
import { classWeights, decide, standardize, timeShift, windowToInput, type NormStats } from './model-data';
import type { GestureLabel } from './rules';
import { TFJS_VERSION, loadTf, type Tf } from './tf-loader';
import { windowFromHistory } from './windows';

export interface ModelMeta {
  version: 1;
  mode: 'mono' | 'stereo';
  labels: GestureLabel[];
  frames: number;
  bins: number;
  carriers: number;
  channels: number;
  norm: NormStats;
  threshold: number;
  fftSize: number;
  hop: number;
  sampleRate: number;
  params: number;
  trainedAt: string;
  tfjsVersion: string;
  splits: { train: string[]; val: string[]; test: string[] };
  testSummary?: Record<string, unknown>;
}

type LayersModel = any;

export function buildModel(tf: Tf, frames: number, channels: number, nClasses: number, seed = 42): LayersModel {
  const init = (s: number) => tf.initializers.glorotUniform({ seed: seed + s });
  const m = tf.sequential();
  m.add(tf.layers.conv1d({ inputShape: [frames, channels], filters: 16, kernelSize: 5, padding: 'same', activation: 'relu', kernelInitializer: init(1) }));
  m.add(tf.layers.maxPooling1d({ poolSize: 2 }));
  m.add(tf.layers.conv1d({ filters: 32, kernelSize: 3, padding: 'same', activation: 'relu', kernelInitializer: init(2) }));
  m.add(tf.layers.maxPooling1d({ poolSize: 2 }));
  m.add(tf.layers.conv1d({ filters: 32, kernelSize: 3, padding: 'same', activation: 'relu', kernelInitializer: init(3) }));
  m.add(tf.layers.flatten());
  m.add(tf.layers.dropout({ rate: 0.3, seed: seed + 4 }));
  m.add(tf.layers.dense({ units: 32, activation: 'relu', kernelInitializer: init(5) }));
  m.add(tf.layers.dense({ units: nClasses, activation: 'softmax', kernelInitializer: init(6) }));
  return m;
}

export interface TrainSet {
  x: Float32Array[]; // already standardised
  y: number[]; // class indices
}

export interface EpochLog {
  epoch: number;
  loss: number;
  acc: number;
  valLoss: number | null;
  valAcc: number | null;
}

export interface TrainOptions {
  maxEpochs?: number;
  patience?: number;
  batchSize?: number;
  learningRate?: number;
  /** Max random time shift (frames) applied to training windows each epoch. 0 = off. */
  augmentShift?: number;
  seed?: number;
  onEpoch?: (log: EpochLog) => void;
  shouldStop?: () => boolean;
}

function toTensors(tf: Tf, set: TrainSet, frames: number, channels: number, nClasses: number) {
  const flat = new Float32Array(set.x.length * frames * channels);
  set.x.forEach((x, i) => flat.set(x, i * frames * channels));
  return { xs: tf.tensor3d(flat, [set.x.length, frames, channels]), ys: tf.oneHot(tf.tensor1d(set.y, 'int32'), nClasses) };
}

/**
 * Train with early stopping on validation loss; restores the best epoch's weights.
 * Without a validation set, trains a fixed 30 epochs (and says so in the UI).
 */
export async function trainModel(
  tf: Tf, train: TrainSet, val: TrainSet | null, labels: GestureLabel[], frames: number, channels: number, opts: TrainOptions = {},
): Promise<{ model: LayersModel; history: EpochLog[]; bestEpoch: number }> {
  const maxEpochs = val ? opts.maxEpochs ?? 80 : Math.min(opts.maxEpochs ?? 30, 30);
  const patience = opts.patience ?? 10;
  const model = buildModel(tf, frames, channels, labels.length, opts.seed ?? 42);
  model.compile({ optimizer: tf.train.adam(opts.learningRate ?? 1e-3), loss: 'categoricalCrossentropy', metrics: ['accuracy'] });
  const weights = classWeights(train.y.map((i) => labels[i]), labels);
  const valT = val ? toTensors(tf, val, frames, channels, labels.length) : null;
  const history: EpochLog[] = [];
  let best = Infinity;
  let bestEpoch = 0;
  let bestWeights: Tf[] | null = null;
  let since = 0;
  const shift = opts.augmentShift ?? 2;
  try {
    for (let epoch = 1; epoch <= maxEpochs; epoch++) {
      if (opts.shouldStop?.()) break;
      // Fresh augmentation every epoch (training data only; validation is never augmented).
      const xs = shift > 0 ? train.x.map((x) => timeShift(x, frames, channels, Math.round((Math.random() * 2 - 1) * shift))) : train.x;
      const t = toTensors(tf, { x: xs, y: train.y }, frames, channels, labels.length);
      const h = await model.fit(t.xs, t.ys, {
        epochs: 1, batchSize: opts.batchSize ?? 32, shuffle: true, classWeight: weights,
        validationData: valT ? [valT.xs, valT.ys] : undefined, verbose: 0,
      });
      t.xs.dispose();
      t.ys.dispose();
      const get = (k: string) => (h.history[k] ? Number(h.history[k][0]) : null);
      const log: EpochLog = { epoch, loss: get('loss') ?? NaN, acc: get('acc') ?? get('accuracy') ?? NaN, valLoss: get('val_loss'), valAcc: get('val_acc') ?? get('val_accuracy') };
      history.push(log);
      opts.onEpoch?.(log);
      const monitor = log.valLoss ?? log.loss;
      if (monitor < best - 1e-4) {
        best = monitor;
        bestEpoch = epoch;
        bestWeights?.forEach((w) => w.dispose());
        bestWeights = model.getWeights().map((w: Tf) => w.clone());
        since = 0;
      } else if (val && ++since >= patience) {
        break;
      }
      await new Promise((r) => setTimeout(r, 0)); // keep the page responsive
    }
    if (bestWeights) model.setWeights(bestWeights);
  } finally {
    bestWeights?.forEach((w) => w.dispose());
    valT?.xs.dispose();
    valT?.ys.dispose();
  }
  return { model, history, bestEpoch };
}

/** Class probabilities for already-standardised inputs. */
export function predictProbs(tf: Tf, model: LayersModel, inputs: Float32Array[], frames: number, channels: number): Float32Array[] {
  if (!inputs.length) return [];
  return tf.tidy(() => {
    const flat = new Float32Array(inputs.length * frames * channels);
    inputs.forEach((x, i) => flat.set(x, i * frames * channels));
    const out = model.predict(tf.tensor3d(flat, [inputs.length, frames, channels])).dataSync() as Float32Array;
    const n = out.length / inputs.length;
    return inputs.map((_, i) => out.slice(i * n, (i + 1) * n));
  });
}

// --- persistence ------------------------------------------------------------------

const modelUrl = (mode: string) => `indexeddb://bat-mode-${mode}`;
const metaKey = (mode: string) => `bat-mode:model-meta:${mode}`;

export async function saveModelToBrowser(model: LayersModel, meta: ModelMeta): Promise<void> {
  await model.save(modelUrl(meta.mode));
  if (!safeSetJSON(metaKey(meta.mode), meta)) throw new Error('Saved the network, but could not save its settings (browser storage blocked). Use "Download model files" instead.');
}

export function savedModelMeta(mode: 'mono' | 'stereo'): ModelMeta | null {
  const m = safeGetJSON<ModelMeta>(metaKey(mode));
  return m && m.version === 1 ? m : null;
}

export async function loadModelFromBrowser(mode: 'mono' | 'stereo'): Promise<{ tf: Tf; model: LayersModel; meta: ModelMeta } | null> {
  const meta = savedModelMeta(mode);
  if (!meta) return null;
  const tf = await loadTf();
  try {
    const model = await tf.loadLayersModel(modelUrl(mode));
    return { tf, model, meta };
  } catch {
    return null;
  }
}

export async function downloadModelFiles(model: LayersModel, meta: ModelMeta, download: (name: string, text: string) => void): Promise<void> {
  await model.save(`downloads://bat-mode-${meta.mode}`); // model.json + weights.bin
  download(`bat-mode-${meta.mode}.meta.json`, JSON.stringify(meta, null, 2));
}

/** Load from the three downloaded files (model.json, weights.bin, meta.json) picked by the user. */
export async function loadModelFromFiles(files: File[]): Promise<{ tf: Tf; model: LayersModel; meta: ModelMeta }> {
  const json = files.find((f) => f.name.endsWith('.json') && !f.name.endsWith('.meta.json'));
  const metaFile = files.find((f) => f.name.endsWith('.meta.json'));
  const weights = files.filter((f) => f.name.endsWith('.bin'));
  if (!json || !metaFile || !weights.length) throw new Error('Pick all three files: bat-mode-<mode>.json, bat-mode-<mode>.weights.bin and bat-mode-<mode>.meta.json.');
  const meta = JSON.parse(await metaFile.text()) as ModelMeta;
  const tf = await loadTf();
  const model = await tf.loadLayersModel(tf.io.browserFiles([json, ...weights]));
  return { tf, model, meta };
}

/** Problems that make a model unusable with the current live settings (empty = OK). */
export function modelCompatibility(meta: ModelMeta, live: { mode: string; carriers: number; fftSize: number; hop: number; sampleRate: number }): string[] {
  const p: string[] = [];
  if (meta.mode !== live.mode) p.push(`model is for ${meta.mode} mode, but ${live.mode} mode is active`);
  if (meta.carriers !== live.carriers) p.push(`model expects ${meta.carriers} tone(s)`);
  if (meta.fftSize !== live.fftSize || meta.hop !== live.hop) p.push(`model was trained with FFT ${meta.fftSize}/hop ${meta.hop}, live is ${live.fftSize}/${live.hop}`);
  if (meta.sampleRate !== live.sampleRate) p.push(`model was trained at ${meta.sampleRate} Hz, live is ${live.sampleRate} Hz`);
  if (meta.frames !== WINDOW_FRAMES || meta.bins !== BAND_BINS) p.push('model window shape differs from this version of Bat Mode');
  return p;
}

/** Plug the model into LiveSession: same segmenter and refractory gate as the rules, different decision. */
export function makeModelClassifier(tf: Tf, model: LayersModel, meta: ModelMeta): EpisodeClassifier {
  return (_ep, history) => {
    const x = standardize(windowToInput(windowFromHistory(history)), meta.norm);
    const [probs] = predictProbs(tf, model, [x], meta.frames, meta.channels);
    const d = decide(probs, meta.labels, meta.threshold);
    const top = meta.labels.map((l, i) => [l, probs[i]] as const).sort((a, b) => b[1] - a[1]).slice(0, 2);
    return { label: d.label, confidence: d.confidence, reason: `model: ${top.map(([l, p]) => `${l} ${(p * 100).toFixed(0)}%`).join(', ')}` };
  };
}

export { TFJS_VERSION };
