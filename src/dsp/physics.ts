/**
 * The Doppler physics behind Bat Mode, as tiny pure functions.
 *
 * A tone at f0 bounces off a hand moving at velocity v (positive = toward the
 * laptop). The echo travels speaker -> hand -> mic, so the path length changes
 * twice as fast as the hand moves, which is where the factor of 2 comes from:
 *
 *     delta_f ≈ 2 * v * f0 / c
 */

/** Speed of sound in room-temperature air, metres per second. */
export const SPEED_OF_SOUND = 343;

/** Frequency shift (Hz) of an echo off something moving at v m/s toward the device. */
export function dopplerShiftHz(velocity: number, f0: number, c = SPEED_OF_SOUND): number {
  return (2 * velocity * f0) / c;
}

/** Inverse of dopplerShiftHz: the velocity (m/s) that would cause a given shift. */
export function velocityFromShift(shiftHz: number, f0: number, c = SPEED_OF_SOUND): number {
  return (shiftHz * c) / (2 * f0);
}

/** Width of one FFT bin in Hz. */
export function binWidthHz(sampleRate: number, fftSize: number): number {
  return sampleRate / fftSize;
}

/** Fractional FFT bin index for a frequency. */
export function freqToBin(freq: number, sampleRate: number, fftSize: number): number {
  return freq / binWidthHz(sampleRate, fftSize);
}

/** Frequency (Hz) at the centre of a (possibly fractional) FFT bin. */
export function binToFreq(bin: number, sampleRate: number, fftSize: number): number {
  return bin * binWidthHz(sampleRate, fftSize);
}
