// Which PAW paths are the person's own and sync both ways with Nexus.
// Mirrors the path rules in chibitek/nexus src/paw/types.ts (PR #287):
// me/ is layer "me"; any other safe top-level folder (developer/,
// handoffs/, chief-of-staff/, ...) is layer "bot", owned by one person.
// Kept apart from sync.ts so nexus-sync.ts can use it without an import cycle.

/** Top-level folders that are not bot folders: the shared roots and me/. */
const NON_BOT_ROOTS: ReadonlySet<string> = new Set(["org", "departments", "me"]);

/** One path segment Nexus accepts. */
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]*$/;

/** Case-insensitive view with trailing dots/spaces, "." parts and repeated
 * slashes folded, used only to keep me/personal out in any spelling. */
function personalKey(path: string): string {
  return path
    .toLowerCase()
    .split("/")
    .map((segment) => segment.replace(/[. ]+$/, ""))
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/");
}

/** True for a path in the person's own part of PAW, synced both ways with
 * Nexus under their identity: me/ (never me/personal/, in any letter case)
 * and every other user-scoped top-level folder, such as developer/ (bot
 * session logs), handoffs/ and chief-of-staff/. The shared layers (paw.yaml,
 * the root pointer files, org/, departments/), look-alike roots such as
 * Org/ or ME/ and hidden files are not. */
export function isPersonalSyncPath(path: string): boolean {
  if (!path || path.includes("\\") || path.startsWith("/")) return false;
  if ([...path].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return false;
  const key = personalKey(path);
  if (key === "me/personal" || key.startsWith("me/personal/")) return false;
  const parts = path.split("/");
  if (parts.length < 2) return false;
  if (parts.some((part) => part === "" || part === "." || part === ".." || part.startsWith(".") || !SEGMENT_RE.test(part) || part.endsWith(".") || part.endsWith(" "))) return false;
  const [top, second] = parts;
  if (top === "me") return second!.toLowerCase() !== "personal";
  return !NON_BOT_ROOTS.has(top!.toLowerCase());
}

/** True for the Nexus layers that belong to one person: "me" and "bot". */
export function isPersonalNexusLayer(layer: string): boolean {
  return layer === "me" || layer === "bot";
}
