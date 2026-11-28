// Engines switched off on one operating system for now. This is the single
// gate: an engine listed here is not registered on that OS (no driver, no
// fleet instance, no vendor installer, no Windows release check), and
// everything else keeps working as before on the other systems.
//
// To turn an engine back on, delete its entry. Nothing else needs to change.
//
//   qwenAgent on win32: off since 0.1.157 (Erick, 2026-10-27, "Remove qwen
//   then from windows for now"). Qwen's Windows installer downloads a ~70 MB
//   zip from Aliyun Hangzhou with GitHub and npmmirror fallbacks, and from the
//   Legion build PC that chain ran past the release check's 25-minute ceiling.
//   macOS and Linux are unaffected.
export const ENGINES_OFF_BY_PLATFORM: Readonly<Partial<Record<string, readonly string[]>>> = Object.freeze({
  win32: Object.freeze(["qwenAgent"]),
});

/** Whether `driverKind` is available on `platform` (a NodeJS.Platform value). */
export function engineOnPlatform(driverKind: string, platform: string): boolean {
  return !(ENGINES_OFF_BY_PLATFORM[platform] ?? []).includes(driverKind);
}
