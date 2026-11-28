export declare function windowsCreationTimeArgs(pid: unknown): string[] | null;
export declare function parseFileTimeUtcMs(text: unknown): number | null;
export declare function windowsProcessCreationTimeMs(
  pid: unknown,
  options?: { platform?: NodeJS.Platform; exec?: (file: string, args: string[], options: object) => string },
): number | null;
