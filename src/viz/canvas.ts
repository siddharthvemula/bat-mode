/** Canvas helpers shared by the visualisations. */

/** Size a canvas's backing store to its CSS size times devicePixelRatio, so lines stay crisp. */
export function fitCanvas(canvas: HTMLCanvasElement, cssHeight: number): CanvasRenderingContext2D {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(cssHeight * dpr));
  canvas.style.height = `${cssHeight}px`;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas not supported');
  return ctx;
}

/**
 * A perceptually ordered dark-to-bright colour map (black -> indigo -> magenta ->
 * orange -> pale yellow), built from a few anchors and interpolated into a
 * 256-entry lookup table.
 */
export function buildColormap(): Uint8ClampedArray {
  const anchors: [number, number, number, number][] = [
    [0.0, 5, 7, 12],
    [0.2, 40, 18, 90],
    [0.45, 140, 30, 130],
    [0.7, 240, 100, 60],
    [0.88, 252, 190, 70],
    [1.0, 252, 253, 191],
  ];
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let j = 0;
    while (j < anchors.length - 2 && t > anchors[j + 1][0]) j++;
    const [t0, r0, g0, b0] = anchors[j];
    const [t1, r1, g1, b1] = anchors[j + 1];
    const u = (t - t0) / (t1 - t0);
    lut[i * 3] = r0 + (r1 - r0) * u;
    lut[i * 3 + 1] = g0 + (g1 - g0) * u;
    lut[i * 3 + 2] = b0 + (b1 - b0) * u;
  }
  return lut;
}
