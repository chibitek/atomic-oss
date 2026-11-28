export interface ProcessEntry {
  pid: number;
  ppid: number;
  pgid: number;
  command: string;
}

export interface SweepRoot {
  path: string;
  kind: "directory" | "file";
}

export interface TerminateResult {
  signalled: number[];
  survivors: number[];
}

type Kill = (pid: number, signal?: NodeJS.Signals | 0) => unknown;

export declare function parseProcessTable(text: string): ProcessEntry[];
export declare function parseWindowsProcessTable(text: string): ProcessEntry[];
export declare function sweepRoot(target: string, kind?: "directory" | "file"): SweepRoot;
export declare function selectBundleProcesses(
  processes: readonly ProcessEntry[],
  options?: { roots?: readonly SweepRoot[]; orphansOnly?: boolean; selfPid?: number },
): ProcessEntry[];
export declare function signalTargets(
  targets: readonly ProcessEntry[],
  options?: { selfPgid?: number | null },
): { groups: number[]; pids: number[] };
export declare function terminateProcesses(
  targets: readonly ProcessEntry[],
  options?: { kill?: Kill; isAlive?: (pid: number) => boolean; sleep?: (ms: number) => Promise<void>; graceMs?: number; killWaitMs?: number; selfPgid?: number | null },
): Promise<TerminateResult>;
export declare function terminateProcessesSync(
  targets: readonly ProcessEntry[],
  options?: { kill?: Kill; isAlive?: (pid: number) => boolean; graceMs?: number; selfPgid?: number | null },
): TerminateResult;
export declare function listProcesses(options?: { platform?: NodeJS.Platform; exec?: unknown }): Promise<ProcessEntry[]>;
export declare function listProcessesSync(options?: { platform?: NodeJS.Platform; exec?: unknown }): ProcessEntry[];
export declare function sweepBundleProcesses(options?: {
  roots?: readonly SweepRoot[];
  orphansOnly?: boolean;
  selfPid?: number;
  list?: () => Promise<ProcessEntry[]>;
  terminate?: (targets: ProcessEntry[], options: { selfPgid: number | null; graceMs?: number }) => Promise<TerminateResult>;
  log?: (line: string) => void;
  reason?: string;
  graceMs?: number;
}): Promise<TerminateResult>;
export declare function sweepBundleProcessesSync(options?: {
  roots?: readonly SweepRoot[];
  orphansOnly?: boolean;
  selfPid?: number;
  list?: () => ProcessEntry[];
  terminate?: (targets: ProcessEntry[], options: { selfPgid: number | null }) => TerminateResult;
  log?: (line: string) => void;
  reason?: string;
}): TerminateResult;
export declare function desktopBundleSweepRoots(
  resourcesPath: string | undefined | null,
  platform?: NodeJS.Platform,
): { browser: SweepRoot[]; cua: SweepRoot[]; orphans: SweepRoot[] };
