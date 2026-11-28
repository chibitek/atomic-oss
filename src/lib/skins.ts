// Skins are pure CSS. Every one of them is a block of custom properties in
// styles.css, selected by a `data-skin` attribute; this module only decides
// which one is active and remembers the choice. Nothing here knows a colour —
// that keeps the two halves from drifting apart, and it means adding a skin is
// one CSS block plus one line in SKINS.

export const SKIN_IDS = [
  "chibitek",
  "midnight",
  "atelier",
  "foundry",
  "lagoon",
  "graphite",
  "linen",
  "dusk",
  "daylight",
] as const;
export type SkinId = (typeof SKIN_IDS)[number];

export type Skin = {
  id: SkinId;
  name: string;
  /** One line, shown under the name in the picker. */
  tagline: string;
};

export const SKINS: readonly Skin[] = [
  { id: "chibitek", name: "Chibitek", tagline: "Warm cream and deep teal. The house colors." },
  { id: "midnight", name: "Midnight", tagline: "The original. Cool and dark." },
  { id: "atelier", name: "Atelier", tagline: "Daylight on paper, warm and quiet." },
  { id: "foundry", name: "Foundry", tagline: "Night shift. Dark, warm, lit in brass." },
  { id: "lagoon", name: "Lagoon", tagline: "Cool daylight. Porcelain and deep teal." },
  { id: "graphite", name: "Graphite", tagline: "Quiet charcoal and softened steel blue." },
  { id: "linen", name: "Linen", tagline: "Clean daylight with a restrained navy accent." },
  { id: "dusk", name: "Dusk", tagline: "Muted plum after dark, calm and low-key." },
  { id: "daylight", name: "Daylight", tagline: "Midnight in reverse. Near-white, ink-black bubbles." },
];

export const DEFAULT_SKIN: SkinId = "daylight";

const KEY = "omb-skin";

// The input is whatever localStorage handed back — a string this app wrote
// on an earlier run, a value edited by hand, or a leftover from a renamed
// skin. The list is the schema.
function isSkinId(value: unknown): value is SkinId {
  // SAFETY: the assertion only satisfies includes()' parameter type; the
  // check itself is what decides, and a non-member returns false.
  return SKIN_IDS.includes(value as SkinId);
}

// Reaching for localStorage is itself a failure point: on an origin with
// storage blocked the getter throws, and `typeof` alone doesn't shield it.
function getStore(): Storage | undefined {
  try {
    // A bare feature test, not a narrowing of parsed input: in a renderer
    // without storage the identifier is simply not defined.
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export function readSkin(): SkinId {
  try {
    const store = getStore();
    const stored = store?.getItem(KEY);
    return isSkinId(stored) ? stored : DEFAULT_SKIN;
  } catch {
    return DEFAULT_SKIN;
  }
}

/**
 * Point the document at a skin and remember it. Called once before the first
 * paint (main.tsx) and again on every change from the picker — a stamped
 * attribute rather than a class so it can never collide with Tailwind.
 */
export function applySkin(id: SkinId, preserveAppearance = false): void {
  document.documentElement.dataset.skin = id;
  if (!preserveAppearance) sessionAppearance = skinAppearance(id);
  try {
    getStore()?.setItem(KEY, id);
    if (!preserveAppearance) getStore()?.setItem(APPEARANCE_KEY, skinAppearance(id));
  } catch {
    /* quota / private mode — the skin still applies for this session */
  }
  window.dispatchEvent(new Event("atomic-appearance-change"));
  // The one surface CSS cannot reach: on Windows the caption buttons sit in a
  // native overlay the main process paints. Left at the default it stays
  // Midnight-black on a light skin — the "black block in the top-right
  // corner" of issue #454. Best-effort: a browser tab or an older desktop
  // build has no bridge, and the skin still applies without it.
  try {
    void window.ogb?.applySkin?.(id)?.catch(() => undefined);
  } catch {
    /* no bridge */
  }
}


export type Appearance = "light" | "dark" | "system";
const APPEARANCE_KEY = "atomic-appearance";
let sessionAppearance: Appearance | undefined;

function skinAppearance(id: SkinId): "light" | "dark" {
  return ["midnight", "foundry", "graphite", "dusk"].includes(id) ? "dark" : "light";
}

export function readAppearance(): Appearance {
  if (sessionAppearance) return sessionAppearance;
  try {
    const saved = getStore()?.getItem(APPEARANCE_KEY);
    if (saved === "light" || saved === "dark" || saved === "system") return saved;
  } catch { /* blocked storage: use the saved skin or the light default */ }
  return skinAppearance(readSkin());
}

export function applyAppearance(mode: Appearance): void {
  sessionAppearance = mode;
  const dark = mode === "dark" || (mode === "system" &&
    typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const current = readSkin();
  const target = dark ? "dark" : "light";
  applySkin(skinAppearance(current) === target ? current : dark ? "midnight" : "daylight", true);
  try { getStore()?.setItem(APPEARANCE_KEY, mode); } catch { /* session still works */ }
}

/** Run before React mounts so the first app paint uses the selected appearance. */
export function initializeAppearance(): () => void {
  let mode = readAppearance();
  applyAppearance(mode);
  if (typeof window.matchMedia !== "function") return () => {};
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const update = () => {
    mode = readAppearance();
    if (mode === "system") applyAppearance(mode);
  };
  media.addEventListener("change", update);
  return () => media.removeEventListener("change", update);
}
