/**
 * The audio engine: plays the near-ultrasonic tone(s) and captures the mic.
 *
 * Graph:
 *   mono:    osc ──┬─> chGain L ─┐
 *                  └─> chGain R ─┴─> ChannelMerger -> master gain -> speakers
 *   stereo:  oscL ───> chGain L ─┐
 *            oscR ───> chGain R ─┴─> ChannelMerger -> master gain -> speakers
 *
 *   mic -> AudioWorklet (copies samples to the main thread) -> silent gain -> destination
 *
 * The worklet only buffers samples; the FFT runs on the main thread when each
 * chunk arrives (about 47 small FFTs per second, far below 1 ms each). See
 * DECISIONS.md for why.
 *
 * CRITICAL: echoCancellation / noiseSuppression / autoGainControl are switched
 * off, otherwise the browser treats our tone as "echo" and erases it.
 */

import { Framer, SpectrumAnalyzer } from '../dsp/fft';
import type { FrameInfo, FrameSource, ToneMode } from './types';

/** Gain ramps avoid audible clicks when tones start/stop (a click is broadband and very audible). */
const RAMP_S = 0.04;
/** Master-gain value at slider 100%. Kept well below full scale for hearing safety. */
export const MAX_GAIN = 0.5;
export const DEFAULT_VOLUME = 0.2; // 20% of the slider = gain 0.1

const WORKLET_SOURCE = `
class BatCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.size = (options.processorOptions && options.processorOptions.chunkSize) || 1024;
    this.buf = new Float32Array(this.size);
    this.n = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (input && input[0]) {
      const ch = input[0];
      let i = 0;
      while (i < ch.length) {
        const take = Math.min(this.size - this.n, ch.length - i);
        this.buf.set(ch.subarray(i, i + take), this.n);
        this.n += take; i += take;
        if (this.n === this.size) {
          this.port.postMessage(this.buf, [this.buf.buffer]);
          this.buf = new Float32Array(this.size);
          this.n = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('bat-capture', BatCaptureProcessor);
`;

export interface EngineDiagnostics {
  contextSampleRate: number;
  trackSettings: MediaTrackSettings;
  requestedConstraints: MediaTrackConstraints;
  captureMethod: 'audioworklet' | 'scriptprocessor';
  baseLatencyMs: number | null;
  outputLatencyMs: number | null;
  fftSize: number;
  hop: number;
  userAgent: string;
  warnings: string[];
}

export class MicError extends Error {
  readonly userMessage: string;
  constructor(userMessage: string, cause?: unknown) {
    super(userMessage);
    this.userMessage = userMessage;
    this.cause = cause;
  }
}

/** Translate getUserMedia failures into instructions a non-technical user can follow. */
function explainMicError(err: unknown): MicError {
  const name = (err as { name?: string })?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return new MicError(
      'Microphone access was blocked. Click the microphone/lock icon in the address bar and allow the microphone, then try again. ' +
        'On a Mac also check System Settings > Privacy & Security > Microphone and turn on your browser.',
      err,
    );
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return new MicError('No microphone was found on this computer.', err);
  if (name === 'NotReadableError') return new MicError('The microphone is busy (another app may be using it). Close other apps that use the mic and try again.', err);
  return new MicError(`Could not start the microphone (${name || String(err)}).`, err);
}

export interface EngineStartOptions {
  fftSize?: number;
  hop?: number;
  volume?: number; // 0..1 slider position
}

export class AudioEngine implements FrameSource {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private captureNode: AudioNode | null = null;
  private sinkGain: GainNode | null = null;
  private master: GainNode | null = null;
  private merger: ChannelMergerNode | null = null;
  private chGains: [GainNode, GainNode] | null = null;
  private oscs: OscillatorNode[] = [];
  private framer: Framer | null = null;
  private analyzer: SpectrumAnalyzer | null = null;
  private listeners = new Set<(f: FrameInfo) => void>();
  private power: Float32Array = new Float32Array(0);
  private volume = DEFAULT_VOLUME;
  private toneState: { mode: ToneMode; freqs: number[] } | null = null;
  diagnostics: EngineDiagnostics | null = null;
  fftSize = 4096;
  hop = 1024;

  get running(): boolean {
    return this.ctx !== null;
  }

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  get currentTones(): { mode: ToneMode; freqs: number[] } | null {
    return this.toneState ? { mode: this.toneState.mode, freqs: this.toneState.freqs.slice() } : null;
  }

  addFrameListener(fn: (f: FrameInfo) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Must be called from a click handler (browsers block audio until the user interacts). */
  async start(opts: EngineStartOptions = {}): Promise<EngineDiagnostics> {
    if (this.ctx) return this.diagnostics!;
    this.fftSize = opts.fftSize ?? 4096;
    this.hop = opts.hop ?? 1024;
    this.volume = opts.volume ?? this.volume;
    const warnings: string[] = [];

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new MicError('This browser cannot access the microphone here. Use a recent Chrome, Edge, Firefox or Safari, opened via http://localhost or https://.');
    }

    // Ask for the raw, unprocessed signal at the highest sample rate available.
    const requested = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      voiceIsolation: false, // newer Chrome constraint; ignored where unsupported
      channelCount: { ideal: 1 },
      sampleRate: { ideal: 96000 }, // browser picks the closest it supports (usually 48000)
    } as MediaTrackConstraints;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: requested, video: false });
    } catch (err) {
      throw explainMicError(err);
    }
    const track = this.stream.getAudioTracks()[0];
    const settings = track.getSettings();

    // Run the AudioContext at the mic's own rate: resampling would only add latency and filtering
    // near the top of the band, and Firefox cannot connect a mic to a context at a different rate
    // (Mozilla bug 1674892). Firefox may not report the mic rate, so try a few rates until one connects.
    const candidates = [settings.sampleRate, undefined, 48000, 44100].filter((v, i, a) => a.indexOf(v) === i);
    let source: MediaStreamAudioSourceNode | null = null;
    let lastErr: unknown = null;
    for (const rate of candidates) {
      let c: AudioContext;
      try {
        c = new AudioContext({ latencyHint: 'interactive', ...(rate ? { sampleRate: rate } : {}) });
      } catch (err) {
        lastErr = err;
        continue;
      }
      try {
        source = c.createMediaStreamSource(this.stream);
        this.ctx = c;
        break;
      } catch (err) {
        lastErr = err;
        await c.close().catch(() => undefined);
      }
    }
    if (!this.ctx || !source) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
      throw new MicError(`Could not connect the microphone to the audio engine (${(lastErr as Error)?.message ?? 'unknown error'}). Try Chrome.`, lastErr);
    }
    const ctx = this.ctx;
    await ctx.resume();
    console.info(`[bat-mode] AudioContext sample rate: ${ctx.sampleRate} Hz (mic track reports ${settings.sampleRate ?? 'unknown'} Hz)`);

    if (settings.echoCancellation) warnings.push('The browser kept echo cancellation ON; it may erase the tone.');
    if (settings.noiseSuppression) warnings.push('The browser kept noise suppression ON; it may erase the tone.');
    if (settings.autoGainControl) warnings.push('The browser kept automatic gain control ON; levels may drift.');
    if (ctx.sampleRate < 44100) warnings.push(`Sample rate is only ${ctx.sampleRate} Hz; near-ultrasonic tones cannot be captured.`);

    this.analyzer = new SpectrumAnalyzer(this.fftSize);
    this.framer = new Framer(this.fftSize, this.hop);
    this.power = new Float32Array(this.analyzer.binCount);

    // Output graph.
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.merger = ctx.createChannelMerger(2);
    this.chGains = [ctx.createGain(), ctx.createGain()];
    this.chGains[0].connect(this.merger, 0, 0);
    this.chGains[1].connect(this.merger, 0, 1);
    this.merger.connect(this.master);
    this.master.connect(ctx.destination);

    // Input graph.
    this.sinkGain = ctx.createGain();
    this.sinkGain.gain.value = 0; // keeps the capture node "pulled" by the graph without making sound
    this.sinkGain.connect(ctx.destination);
    let captureMethod: EngineDiagnostics['captureMethod'] = 'audioworklet';
    try {
      const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const node = new AudioWorkletNode(ctx, 'bat-capture', {
        // 'max' keeps the mic's own channels; the worklet reads channel 0 only. Forcing 1 channel would
        // average a stereo mic's two capsules, which can partly cancel a 1.7 cm-wavelength 20 kHz tone.
        numberOfInputs: 1, numberOfOutputs: 1, channelCountMode: 'max',
        processorOptions: { chunkSize: 1024 },
      });
      node.port.onmessage = (e: MessageEvent<Float32Array>) => this.onChunk(e.data);
      this.captureNode = node;
    } catch (err) {
      // Older browsers: ScriptProcessorNode is deprecated but universally available.
      console.warn('[bat-mode] AudioWorklet unavailable, falling back to ScriptProcessorNode', err);
      captureMethod = 'scriptprocessor';
      const sp = ctx.createScriptProcessor(1024, 1, 1);
      sp.onaudioprocess = (e) => this.onChunk(new Float32Array(e.inputBuffer.getChannelData(0)));
      this.captureNode = sp;
    }
    source.connect(this.captureNode);
    this.captureNode.connect(this.sinkGain);

    this.diagnostics = {
      contextSampleRate: ctx.sampleRate,
      trackSettings: settings,
      requestedConstraints: requested,
      captureMethod,
      baseLatencyMs: typeof ctx.baseLatency === 'number' ? ctx.baseLatency * 1000 : null,
      outputLatencyMs: typeof ctx.outputLatency === 'number' ? ctx.outputLatency * 1000 : null,
      fftSize: this.fftSize,
      hop: this.hop,
      userAgent: navigator.userAgent,
      warnings,
    };
    this.setVolume(this.volume);
    return this.diagnostics;
  }

  private onChunk(chunk: Float32Array): void {
    if (!this.framer || !this.analyzer) return;
    const arrival = performance.now();
    const sr = this.sampleRate;
    const chunkEnd = (this.lastEnd += chunk.length);
    this.framer.push(chunk, (frame, endSample) => {
      this.analyzer!.powerSpectrum(frame, this.power);
      const info: FrameInfo = {
        power: this.power,
        endSample,
        audioTimeMs: (endSample / sr) * 1000,
        wallTimeMs: arrival - ((chunkEnd - endSample) / sr) * 1000,
        processedAtMs: performance.now(),
        sampleRate: sr,
        fftSize: this.fftSize,
        hop: this.hop,
      };
      for (const fn of this.listeners) {
        try {
          fn(info);
        } catch (err) {
          console.error('[bat-mode] frame listener failed', err);
        }
      }
    });
  }
  private lastEnd = 0;

  /** Slider position 0..1 -> master gain (with a ramp so it never clicks). */
  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (!this.ctx || !this.master) return;
    const target = this.toneState ? this.volume * MAX_GAIN : 0;
    this.master.gain.setTargetAtTime(target, this.ctx.currentTime, RAMP_S / 3);
  }

  getVolume(): number {
    return this.volume;
  }

  setTones(mode: ToneMode, freqs: number[], channelGains: [number, number] = [1, 1]): void {
    const ctx = this.ctx;
    if (!ctx || !this.chGains) return;
    const nyq = ctx.sampleRate / 2;
    for (const f of freqs) if (!(f > 0 && f < nyq)) throw new Error(`Tone ${f} Hz is outside 0..${nyq} Hz`);
    const now = ctx.currentTime;
    const sameShape = this.toneState && this.toneState.mode === mode && this.oscs.length === (mode === 'mono' ? 1 : 2);
    if (sameShape) {
      // Glide existing oscillators to the new frequencies (no restart, no click).
      this.oscs.forEach((o, i) => o.frequency.setTargetAtTime(freqs[i], now, 0.01));
    } else {
      this.stopOscillators();
      const mk = (f: number) => {
        const o = ctx.createOscillator();
        o.type = 'sine';
        o.frequency.value = f;
        o.start();
        return o;
      };
      if (mode === 'mono') {
        const o = mk(freqs[0]);
        o.connect(this.chGains[0]);
        o.connect(this.chGains[1]);
        this.oscs = [o];
      } else {
        const l = mk(freqs[0]);
        const r = mk(freqs[1]);
        l.connect(this.chGains[0]);
        r.connect(this.chGains[1]);
        this.oscs = [l, r];
      }
    }
    this.chGains[0].gain.setTargetAtTime(channelGains[0], now, RAMP_S / 3);
    this.chGains[1].gain.setTargetAtTime(channelGains[1], now, RAMP_S / 3);
    this.toneState = { mode, freqs: freqs.slice() };
    this.setVolume(this.volume);
  }

  /** Fade out and stop the tones but keep listening. */
  stopTones(): void {
    this.toneState = null;
    this.setVolume(this.volume);
    this.stopOscillators();
  }

  private stopOscillators(): void {
    if (!this.ctx) return;
    const when = this.ctx.currentTime + RAMP_S * 2;
    for (const o of this.oscs) {
      try {
        o.stop(when);
      } catch {
        /* already stopped */
      }
    }
    this.oscs = [];
  }

  /** Stop everything: tones, microphone, audio context. Safe to call repeatedly. */
  async stop(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    this.toneState = null;
    try {
      this.master?.gain.setTargetAtTime(0, ctx.currentTime, RAMP_S / 3);
    } catch {
      /* ignore */
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    await new Promise((r) => setTimeout(r, RAMP_S * 1000 * 2));
    this.stopOscillators();
    if (this.captureNode instanceof AudioWorkletNode) this.captureNode.port.onmessage = null;
    try {
      await ctx.close();
    } catch {
      /* ignore */
    }
    this.ctx = null;
    this.stream = null;
    this.captureNode = null;
    this.framer = null;
    this.analyzer = null;
    this.lastEnd = 0;
  }
}
