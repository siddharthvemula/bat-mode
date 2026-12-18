/**
 * Minimal type declarations for the few Node built-ins the helper and scripts use.
 * The project's devDependencies are only vite, typescript and vitest (storage rule),
 * so @types/node isn't installed; these cover exactly what helper/ and scripts/ call.
 */

declare module 'node:http' {
  export interface IncomingMessage {
    method?: string;
    url?: string;
    headers: Record<string, string | string[] | undefined>;
    setEncoding(enc: 'utf8'): void;
    on(ev: 'data', fn: (chunk: string) => void): this;
    on(ev: 'end' | 'close', fn: () => void): this;
    on(ev: 'error', fn: (err: Error) => void): this;
    destroy(): void;
  }
  export interface ServerResponse {
    writeHead(status: number, headers?: Record<string, string>): this;
    end(body?: string): void;
    headersSent: boolean;
  }
  export interface Server {
    listen(port: number, host: string, cb?: () => void): this;
    close(cb?: (err?: Error) => void): this;
    address(): { address: string; port: number; family: string } | string | null;
    on(ev: 'error', fn: (err: Error & { code?: string }) => void): this;
  }
  export function createServer(fn: (req: IncomingMessage, res: ServerResponse) => void): Server;
}

declare module 'node:crypto' {
  export function randomBytes(n: number): { toString(enc: 'hex'): string };
}

declare module 'node:child_process' {
  export interface ExecFileError extends Error {
    code?: number | string;
    killed?: boolean;
  }
  export function execFile(
    file: string,
    args: string[],
    opts: { timeout?: number; maxBuffer?: number; encoding?: 'utf8'; cwd?: string },
    cb: (err: ExecFileError | null, stdout: string, stderr: string) => void,
  ): unknown;
  export interface ChildProcess {
    pid?: number;
    exitCode: number | null;
    stdout: { on(ev: 'data', fn: (chunk: { toString(): string }) => void): void } | null;
    on(ev: 'exit', fn: (code: number | null, signal: string | null) => void): this;
    kill(signal?: string): boolean;
  }
  export function spawn(
    cmd: string,
    args: string[],
    opts?: { stdio?: string | (string | number)[]; env?: Record<string, string | undefined>; cwd?: string },
  ): ChildProcess;
}

declare module 'node:fs' {
  export function readFileSync(path: string, enc: 'utf8'): string;
  export function writeFileSync(path: string, data: string, opts?: { mode?: number; encoding?: 'utf8' }): void;
  export function existsSync(path: string): boolean;
  export function renameSync(from: string, to: string): void;
  export function chmodSync(path: string, mode: number): void;
}

declare module 'node:path' {
  export function join(...parts: string[]): string;
  export function dirname(p: string): string;
  export function resolve(...parts: string[]): string;
}

declare module 'node:url' {
  export function fileURLToPath(url: string): string;
  export function pathToFileURL(path: string): { href: string };
}

declare const process: {
  argv: string[];
  env: Record<string, string | undefined>;
  platform: string;
  execPath: string;
  exitCode: number | undefined;
  cwd(): string;
  exit(code?: number): never;
  on(ev: 'SIGINT' | 'SIGTERM', fn: () => void): void;
  stdout: { write(s: string): boolean };
};
