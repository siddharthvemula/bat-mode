/**
 * `npm run start`: run the Vite dev server and the desktop helper together.
 * Node built-ins only (child_process). Ctrl+C stops both; if either one exits,
 * the other is stopped too.
 *
 * Vite starts first; the helper starts once Vite is ready, so the helper's token
 * banner is the last thing printed and easy to find. Extra arguments go to Vite
 * (e.g. `npm run start -- --open`).
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const VITE_ARGS = ['node_modules/vite/bin/vite.js', '--clearScreen', 'false'];
export const HELPER_ARGS = ['helper/server.ts'];

/** Vite prints "➜  Local:   http://localhost:5173/" when ready (with colour codes inside it). */
export function isViteReadyLine(text: string): boolean {
  return /Local:\s+http/.test(text.replace(/\u001b\[[0-9;]*m/g, ''));
}

function main(): void {
  const children: ChildProcess[] = [];
  let exiting = false;

  const stopAll = (code: number) => {
    if (exiting) return;
    exiting = true;
    for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
    setTimeout(() => process.exit(code), 500);
  };

  const vite = spawn(process.execPath, [...VITE_ARGS, ...process.argv.slice(2)], { stdio: ['inherit', 'pipe', 'inherit'], env: { ...process.env, FORCE_COLOR: '1' } });
  children.push(vite);
  let helperStarted = false;
  let viteReady = false;
  const startHelper = () => {
    if (helperStarted || exiting) return;
    helperStarted = true;
    const helper = spawn(process.execPath, HELPER_ARGS, { stdio: 'inherit' });
    children.push(helper);
    helper.on('exit', (code) => {
      if (!exiting) console.log(`\nThe helper stopped (exit code ${code ?? 'none'}); stopping Vite too.`);
      stopAll(code ?? 0);
    });
  };
  vite.stdout?.on('data', (chunk) => {
    const text = chunk.toString();
    process.stdout.write(text);
    if (isViteReadyLine(text)) { viteReady = true; startHelper(); }
  });
  vite.on('exit', (code) => {
    if (!exiting) {
      console.log(`\nVite stopped (exit code ${code ?? 'none'}); stopping the helper too.`);
      if (!viteReady) console.log('If it says another Vite dev server is running: `npm run dev` is probably open in another terminal. Either stop it (Ctrl+C there) and run `npm run start` again, or leave it and run `npm run helper` instead.');
    }
    stopAll(code ?? 0);
  });
  setTimeout(startHelper, 5000); // in case Vite's output format changes

  process.on('SIGINT', () => stopAll(0));
  process.on('SIGTERM', () => stopAll(0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
