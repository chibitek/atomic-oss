export declare const PINNED: Readonly<{ name: "impeccable"; version: string; integrity: string; engineVersion: string }>;
export declare const RUNNER_TEMPLATE: string;
export declare class RunnerError extends Error {
  exitCode: number;
  constructor(message: string, code?: number);
}
export declare function checkLock(lockText: string): void;
export declare function checkArgs(argv: readonly string[]): string[];
export declare function installDir(env?: Record<string, string | undefined>): string;
export declare function scrubbedEnv(source: Record<string, string | undefined>, dir: string): Record<string, string>;
export declare function enginePath(dir: string, platform?: string, arch?: string): string | null;
export declare function spawnFailure(result: { error?: (Error & { code?: string }) | undefined; signal?: string | null }, platform?: string): string | null;
export declare function main(argv?: readonly string[], source?: Record<string, string | undefined>): number;
