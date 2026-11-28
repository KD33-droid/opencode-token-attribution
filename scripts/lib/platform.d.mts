export const NODE_FLOOR: string;
export function isWindows(): boolean;
export function quoteShellToken(arg: string): string;
export function cliCommand(name: string): { command: string; shell: boolean };
export function runCli(name: string, args: string[], options?: Record<string, unknown>): {
  status: number | null;
  stdout?: string | Buffer;
  stderr?: string | Buffer;
  error?: Error;
};
export function execCli(name: string, args: string[], options?: Record<string, unknown>): string;
export function cliAvailable(name: string, options?: Record<string, unknown>): boolean;
export function nodeFloorOk(version?: string): boolean;
export function configDirFromPaths(text: string): string | undefined;
export function fallbackConfigDir(): string;
export function defaultInstallDir(): string;
export function isolatedEnv(homeDir: string, extra?: Record<string, string>): Record<string, string>;
export function atomicWrite(path: string, text: string): void;
export function validInstallMarker(target: string): { ok: boolean; reason: string };
