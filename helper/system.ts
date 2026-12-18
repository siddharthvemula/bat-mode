/**
 * The ONLY place the helper runs other programs. Everything else is pure and
 * receives these calls as a dependency (tests pass fakes).
 *
 * - execFile, never a shell: arguments are passed as a list, so nothing is interpreted.
 * - Absolute paths, so a modified PATH can't substitute another program.
 */

import { execFile } from 'node:child_process';
import { IOREG_ARGS, parseHidIdleMs } from './lib/idle.ts';
import type { SystemCalls } from './lib/run-action.ts';

export const OSASCRIPT = '/usr/bin/osascript';
export const PGREP = '/usr/bin/pgrep';
export const IOREG = '/usr/sbin/ioreg';

export interface RunError extends Error {
  exitCode?: number | string;
}

export function run(file: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 1 << 20, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) {
        const e: RunError = new Error(`${stderr || ''} ${err.message}`.trim());
        e.exitCode = err.code;
        reject(e);
      } else resolve({ stdout, stderr });
    });
  });
}

export const realSystem: SystemCalls = {
  async osascript(script: string): Promise<void> {
    await run(OSASCRIPT, ['-e', script], 5000);
  },
  async isRunning(processName: string): Promise<boolean> {
    try {
      await run(PGREP, ['-x', processName], 2000);
      return true;
    } catch (err) {
      if ((err as RunError).exitCode === 1) return false; // pgrep: no match
      throw err;
    }
  },
  async readIdleMs(): Promise<number | null> {
    const { stdout } = await run(IOREG, IOREG_ARGS, 2000);
    return parseHidIdleMs(stdout);
  },
};
