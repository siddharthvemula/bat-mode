/**
 * Parse macOS's "time since last keyboard/mouse input" from `ioreg -r -c IOHIDSystem -d 1`.
 * The value (HIDIdleTime) is in nanoseconds. Pure.
 */

export const IOREG_ARGS = ['-r', '-c', 'IOHIDSystem', '-d', '1'];

export function parseHidIdleMs(ioregOutput: string): number | null {
  const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(ioregOutput);
  if (!m) return null;
  const ns = Number(m[1]);
  return Number.isFinite(ns) ? ns / 1e6 : null;
}
