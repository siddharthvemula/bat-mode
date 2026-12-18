/**
 * Live visualisations for the demo:
 *  - Spectrogram: a scrolling picture of the band around each carrier. Time runs
 *    left to right, frequency bottom to top; the bright horizontal line in the
 *    middle is the carrier, and a hand shows up as a plume above (approaching)
 *    or below (receding) it.
 *  - VelocityTrace: the estimated hand velocity over time, with gesture markers.
 *
 * Frames are pushed in as they arrive (cheap array writes); drawing happens on
 * requestAnimationFrame so the UI never blocks audio processing.
 */

import type { CarrierFrame } from '../dsp/features';
import { velocityFromShift } from '../dsp/physics';
import { buildColormap, fitCanvas } from './canvas';

const LUT = buildColormap();

export type SpectrogramDisplay = 'raw' | 'motion';

interface Panel {
  off: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  f0: number;
  bins: number;
  column: ImageData;
}

export class Spectrogram {
  private readonly canvas: HTMLCanvasElement;
  private readonly history: number;
  private readonly height: number;
  private panels: Panel[] = [];
  private binHz = 48000 / 4096;
  private raf = 0;
  display: SpectrogramDisplay = 'raw';

  constructor(canvas: HTMLCanvasElement, opts: { history?: number; height?: number } = {}) {
    this.canvas = canvas;
    this.history = opts.history ?? 320;
    this.height = opts.height ?? 240;
    this.schedule();
  }

  /** (Re)configure for a set of carriers; clears the picture. */
  configure(carriers: number[], bins: number, binHz: number): void {
    this.binHz = binHz;
    this.panels = carriers.map((f0) => {
      const off = document.createElement('canvas');
      off.width = this.history;
      off.height = bins;
      const ctx = off.getContext('2d')!;
      ctx.fillStyle = '#05070c';
      ctx.fillRect(0, 0, this.history, bins);
      return { off, ctx, f0, bins, column: ctx.createImageData(1, bins) };
    });
    this.schedule();
  }

  push(frames: CarrierFrame[]): void {
    if (frames.length !== this.panels.length) return;
    frames.forEach((cf, i) => {
      const p = this.panels[i];
      if (cf.band.length !== p.bins) return;
      // Scroll left by one pixel, then paint the newest column at the right edge.
      p.ctx.drawImage(p.off, -1, 0);
      const center = (p.bins - 1) >> 1;
      const peak = cf.band[center] + 1e-20;
      const d = p.column.data;
      for (let k = 0; k < p.bins; k++) {
        let t: number;
        if (this.display === 'raw') {
          const db = 10 * Math.log10((cf.band[k] + 1e-20) / peak); // 0 at the carrier, negative elsewhere
          t = (db + 90) / 90;
        } else {
          t = cf.excess[k] / 35;
        }
        const v = Math.max(0, Math.min(255, Math.round(t * 255)));
        const row = p.bins - 1 - k; // higher frequency at the top
        d[row * 4] = LUT[v * 3];
        d[row * 4 + 1] = LUT[v * 3 + 1];
        d[row * 4 + 2] = LUT[v * 3 + 2];
        d[row * 4 + 3] = 255;
      }
      p.ctx.putImageData(p.column, this.history - 1, 0);
    });
    this.schedule();
  }

  private schedule(): void {
    if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
  }

  private draw(): void {
    const ctx = fitCanvas(this.canvas, this.height);
    const W = this.canvas.width;
    const H = this.canvas.height;
    const dpr = W / Math.max(1, this.canvas.clientWidth);
    ctx.fillStyle = '#05070c';
    ctx.fillRect(0, 0, W, H);
    if (!this.panels.length) {
      ctx.fillStyle = '#6b7690';
      ctx.font = `${14 * dpr}px system-ui`;
      ctx.fillText('Press Start to see the live sonar picture', 16 * dpr, H / 2);
      return;
    }
    const gap = 8 * dpr;
    const ph = (H - gap * (this.panels.length - 1)) / this.panels.length;
    this.panels.forEach((p, i) => {
      const y0 = i * (ph + gap);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(p.off, 0, 0, this.history, p.bins, 0, y0, W, ph);
      // Centre line (the carrier) and +-velocity ticks.
      const center = (p.bins - 1) >> 1;
      const yOf = (offsetBins: number) => y0 + ph * ((center - offsetBins + 0.5) / p.bins);
      ctx.strokeStyle = 'rgba(255,255,255,0.25)';
      ctx.setLineDash([4 * dpr, 6 * dpr]);
      ctx.beginPath();
      ctx.moveTo(0, yOf(0));
      ctx.lineTo(W, yOf(0));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `${11 * dpr}px system-ui`;
      ctx.fillStyle = 'rgba(232,236,245,0.85)';
      for (const ob of [-Math.floor(center * 0.75), Math.floor(center * 0.75)]) {
        const hz = ob * this.binHz;
        const v = velocityFromShift(hz, p.f0);
        ctx.fillText(`${hz > 0 ? '+' : ''}${hz.toFixed(0)} Hz (${v > 0 ? '+' : ''}${v.toFixed(1)} m/s)`, W - 150 * dpr, yOf(ob) + 4 * dpr);
      }
      ctx.fillStyle = 'rgba(94,234,212,0.95)';
      const name = this.panels.length > 1 ? `${i === 0 ? 'Left' : 'Right'} speaker · ` : '';
      ctx.fillText(`${name}${(p.f0 / 1000).toFixed(1)} kHz`, 8 * dpr, y0 + 14 * dpr);
      ctx.fillStyle = 'rgba(232,236,245,0.6)';
      ctx.fillText('▲ approaching', 8 * dpr, y0 + 30 * dpr);
      ctx.fillText('▼ moving away', 8 * dpr, y0 + ph - 8 * dpr);
    });
  }
}

interface Marker {
  index: number;
  label: string;
}

/** Signed velocity per carrier over time (+ = toward the laptop), with labelled gesture markers. */
export class VelocityTrace {
  private readonly canvas: HTMLCanvasElement;
  private readonly history: number;
  private readonly height: number;
  private readonly vMax: number;
  private series: Float32Array[] = [];
  private score: Float32Array;
  private count = 0;
  private markers: Marker[] = [];
  private raf = 0;
  private static COLORS = ['#5eead4', '#a78bfa'];

  constructor(canvas: HTMLCanvasElement, opts: { history?: number; height?: number; vMax?: number } = {}) {
    this.canvas = canvas;
    this.history = opts.history ?? 320;
    this.height = opts.height ?? 130;
    this.vMax = opts.vMax ?? 2;
    this.score = new Float32Array(this.history);
    this.schedule();
  }

  configure(nCarriers: number): void {
    this.series = Array.from({ length: nCarriers }, () => new Float32Array(this.history));
    this.score.fill(0);
    this.count = 0;
    this.markers = [];
    this.schedule();
  }

  push(velocities: number[], score: number): void {
    const i = this.count % this.history;
    velocities.forEach((v, c) => { if (this.series[c]) this.series[c][i] = v; });
    this.score[i] = score;
    this.count++;
    this.markers = this.markers.filter((m) => this.count - m.index < this.history);
    this.schedule();
  }

  mark(label: string): void {
    this.markers.push({ index: this.count - 1, label });
    this.schedule();
  }

  private schedule(): void {
    if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
  }

  private draw(): void {
    const ctx = fitCanvas(this.canvas, this.height);
    const W = this.canvas.width;
    const H = this.canvas.height;
    const dpr = W / Math.max(1, this.canvas.clientWidth);
    ctx.fillStyle = '#05070c';
    ctx.fillRect(0, 0, W, H);
    const x = (age: number) => W - (age / (this.history - 1)) * W;
    const y = (v: number) => H / 2 - (Math.max(-this.vMax, Math.min(this.vMax, v)) / this.vMax) * (H / 2 - 6 * dpr);
    ctx.strokeStyle = '#1d2438';
    ctx.beginPath();
    for (const v of [-1, 0, 1]) { ctx.moveTo(0, y(v)); ctx.lineTo(W, y(v)); }
    ctx.stroke();
    ctx.fillStyle = '#6b7690';
    ctx.font = `${10 * dpr}px system-ui`;
    ctx.fillText('+1 m/s (toward)', 6 * dpr, y(1) - 3 * dpr);
    ctx.fillText('-1 m/s (away)', 6 * dpr, y(-1) + 12 * dpr);
    const n = Math.min(this.count, this.history);
    // Motion score as a faint filled area.
    ctx.fillStyle = 'rgba(167,139,250,0.12)';
    for (let age = 0; age < n; age++) {
      const i = (this.count - 1 - age) % this.history;
      const h = Math.min(1, this.score[i] / 80) * H;
      ctx.fillRect(x(age), H - h, Math.ceil(W / this.history) + 1, h);
    }
    this.series.forEach((s, c) => {
      ctx.strokeStyle = VelocityTrace.COLORS[c % 2];
      ctx.lineWidth = 1.6 * dpr;
      ctx.beginPath();
      for (let age = 0; age < n; age++) {
        const i = (this.count - 1 - age) % this.history;
        if (age === 0) ctx.moveTo(x(age), y(s[i]));
        else ctx.lineTo(x(age), y(s[i]));
      }
      ctx.stroke();
    });
    ctx.font = `600 ${11 * dpr}px system-ui`;
    for (const m of this.markers) {
      const px = x(this.count - 1 - m.index);
      ctx.strokeStyle = 'rgba(251,191,36,0.8)';
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, H);
      ctx.stroke();
      ctx.fillStyle = '#fbbf24';
      ctx.fillText(m.label, Math.max(2, px - 60 * dpr), 12 * dpr);
    }
  }
}
