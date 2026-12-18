import { describe, expect, it } from 'vitest';
import { binWidthHz, dopplerShiftHz, freqToBin, velocityFromShift } from '../src/dsp/physics';

describe('Doppler physics', () => {
  it('matches the worked example: 0.5 m/s at 20 kHz shifts the echo by about 58 Hz', () => {
    expect(dopplerShiftHz(0.5, 20000)).toBeCloseTo(58.3, 1);
  });

  it('covers 35-175 Hz for normal gesture speeds (0.3-1.5 m/s) at 20 kHz', () => {
    expect(dopplerShiftHz(0.3, 20000)).toBeCloseTo(35, 0);
    expect(dopplerShiftHz(1.5, 20000)).toBeCloseTo(175, 0);
  });

  it('is signed: moving away gives a negative shift', () => {
    expect(dopplerShiftHz(-0.5, 20000)).toBeLessThan(0);
  });

  it('velocityFromShift inverts dopplerShiftHz', () => {
    for (const v of [-1.2, -0.3, 0, 0.4, 1.5]) {
      expect(velocityFromShift(dopplerShiftHz(v, 19000), 19000)).toBeCloseTo(v, 10);
    }
  });

  it('a 58 Hz shift is about 5 bins at 48 kHz with a 4096-point FFT', () => {
    expect(binWidthHz(48000, 4096)).toBeCloseTo(11.72, 2);
    expect(58.3 / binWidthHz(48000, 4096)).toBeCloseTo(5, 0);
    expect(freqToBin(20000, 48000, 4096)).toBeCloseTo(1706.67, 1);
  });
});
