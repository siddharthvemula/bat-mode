/** Shared types between the audio engine and the code that consumes frames (no browser APIs here). */

export type ToneMode = 'mono' | 'stereo';

/** One analysed frame from the microphone. */
export interface FrameInfo {
  /** Power spectrum, bins 0..fftSize/2. Reused between frames: copy what you keep. */
  power: Float32Array;
  /** 1-based index of the last sample of this frame since capture started. */
  endSample: number;
  /** Capture time of the frame's last sample, in ms since capture started (audio clock). */
  audioTimeMs: number;
  /** Estimated performance.now() at which the frame's last sample was captured (arrival time minus buffering inside the chunk). */
  wallTimeMs: number;
  /** performance.now() when this frame was handed to listeners (for processing-latency measurement). */
  processedAtMs: number;
  sampleRate: number;
  fftSize: number;
  hop: number;
}

/** What calibration and the pages need from an audio engine; lets tests use a fake. */
export interface FrameSource {
  readonly sampleRate: number;
  readonly fftSize: number;
  readonly hop: number;
  addFrameListener(fn: (f: FrameInfo) => void): () => void;
  /** Play tones. mono: freqs[0] on both speakers. stereo: freqs[0] left, freqs[1] right. gains: per-channel multipliers. */
  setTones(mode: ToneMode, freqs: number[], channelGains?: [number, number]): void;
}
