// "Atomic Engine (Auto)" (Erick, 2026-11-15): Automatic and Atomic Engine's
// own Auto are one choice. In Atomic's picker it is the top row of the class
// menu (a bot or thread on its tier's ladder, which Atomic Engine leads);
// other harnesses (Claude Code, Codex) see it as the model id `atomic/auto`.
// The short form "Atomic Engine Auto" is for tight spaces; the Atomic Engine
// name is never dropped.
export const ATOMIC_AUTO_MODEL = "atomic/auto";
/** Atomic Engine's model id before 2026-11-15; a saved one still means Auto. */
export const LEGACY_ATOMIC_ENGINE_MODEL = "agent-default";

export const isAtomicAuto = (model: string | undefined | null): boolean =>
  model === ATOMIC_AUTO_MODEL || model === LEGACY_ATOMIC_ENGINE_MODEL;
