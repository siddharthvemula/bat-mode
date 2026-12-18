/** A live line plot of the power spectrum over a frequency range (used by the hardware test). */

import { powerToDb } from '../dsp/fft';
import { fitCanvas } from './canvas';

export interface SpectrumPlotOptions {
  fMin: number;
  fMax: number;
  dbMin: number;
  dbMax: number;
  height: number;
}

export class SpectrumPlot {
  private readonly canvas: HTMLCanvasElement;
  private readonly opts: SpectrumPlotOptions;
  private latest: Float32Array | null = null;
  private sampleRate = 48000;
  private fftSize = 4096;
  private markers: number[] = [];
  private raf = 0;

  constructor(canvas: HTMLCanvasElement, opts: Partial<SpectrumPlotOptions> = {}) {
    this.canvas = canvas;
    this.opts = { fMin: 16000, fMax: 22000, dbMin: -130, dbMax: -10, height: 220, ...opts };
    this.draw();
  }

  /** Store the newest spectrum; drawing happens on the next animation frame. */
  update(power: Float32Array, sampleRate: number, fftSize: number): void {
    if (!this.latest || this.latest.length !== power.length) this.latest = new Float32Array(power.length);
    this.latest.set(power);
    this.sampleRate = sampleRate;
    this.fftSize = fftSize;
    if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
  }

  setMarkers(freqs: number[]): void {
    this.markers = freqs.slice();
  }

  private draw(): void {
    const { fMin, fMax, dbMin, dbMax, height } = this.opts;
    const ctx = fitCanvas(this.canvas, height);
    const W = this.canvas.width;
    const H = this.canvas.height;
    const dpr = W / Math.max(1, this.canvas.clientWidth);
    ctx.clearRect(0, 0, W, H);
    const x = (f: number) => ((f - fMin) / (fMax - fMin)) * W;
    const y = (db: number) => H - ((db - dbMin) / (dbMax - dbMin)) * H;

    // Grid every 1 kHz.
    ctx.strokeStyle = '#1d2438';
    ctx.fillStyle = '#6b7690';
    ctx.lineWidth = 1;
    ctx.font = `${11 * dpr}px system-ui`;
    for (let f = Math.ceil(fMin / 1000) * 1000; f <= fMax; f += 1000) {
      ctx.beginPath();
      ctx.moveTo(x(f), 0);
      ctx.lineTo(x(f), H);
      ctx.stroke();
      ctx.fillText(`${f / 1000} kHz`, x(f) + 3 * dpr, H - 4 * dpr);
    }
    for (const m of this.markers) {
      ctx.strokeStyle = 'rgba(167,139,250,0.7)';
      ctx.setLineDash([4 * dpr, 4 * dpr]);
      ctx.beginPath();
      ctx.moveTo(x(m), 0);
      ctx.lineTo(x(m), H);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const p = this.latest;
    if (!p) return;
    const binHz = this.sampleRate / this.fftSize;
    const k0 = Math.max(0, Math.floor(fMin / binHz));
    const k1 = Math.min(p.length - 1, Math.ceil(fMax / binHz));
    ctx.strokeStyle = '#5eead4';
    ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    for (let k = k0; k <= k1; k++) {
      const db = Math.max(dbMin, Math.min(dbMax, powerToDb(p[k])));
      const px = x(k * binHz);
      if (k === k0) ctx.moveTo(px, y(db));
      else ctx.lineTo(px, y(db));
    }
    ctx.stroke();
  }
}
