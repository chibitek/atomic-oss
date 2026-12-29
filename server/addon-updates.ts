// Tells Settings → Add-ons when an add-on's upstream has published a newer
// release than the vetted copy Atomic ships. It only reads the public GitHub
// "latest release" record: nothing is downloaded or installed. A new release
// reaches people in a later Atomic update, after review
// (local maintenance follows docs/maintenance/addons.md).
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ADDONS, isNewerVersion, type AddonId } from "../shared/addons.ts";
import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";

export const ADDON_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const RELEASES_API = process.env.OMB_ADDON_RELEASES_API || "https://api.github.com";

export interface AddonRelease { version: string; url: string; publishedAt?: string }
export interface AddonReleaseCache {
  /** Epoch ms of the last attempt, successful or not. */
  checkedAt: number;
  releases: Partial<Record<AddonId, AddonRelease>>;
}
export interface AddonStatus {
  enabled: boolean;
  /** Publication time of the latest known upstream release, even when already bundled. */
  upstreamUpdatedAt?: string;
  /** Set only when upstream's latest release is newer than the shipped copy. */
  update?: AddonRelease;
  /** False when this build lacks what the add-on needs (no RTK program in
   * the Intel app built without the x86_64 Rust target). */
  available?: boolean;
  /** Why it is unavailable when that is this OS, not this build: "platform"
   * (RTK is not yet built for Windows). */
  unavailableReason?: "platform";
}

type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** Upstream's latest release per add-on, at most once per interval. A failed
 * lookup keeps what was last known and waits for the next interval, so an
 * offline machine makes one quiet attempt a day. */
export async function refreshAddonReleases(
  cache: AddonReleaseCache,
  { now = Date.now(), fetchImpl = fetch as unknown as FetchLike, api = RELEASES_API }: { now?: number; fetchImpl?: FetchLike; api?: string } = {},
): Promise<AddonReleaseCache> {
  if (now - cache.checkedAt < ADDON_CHECK_INTERVAL_MS) return cache;
  const releases = { ...cache.releases };
  for (const addon of ADDONS) {
    // Chibitek's own add-ons have no upstream release to watch.
    if (!addon.upstream) continue;
    try {
      const response = await fetchImpl(`${api}/repos/${addon.upstream}/releases/latest`, {
        headers: { accept: "application/vnd.github+json", "user-agent": "Atomic add-on update check" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) continue;
      const body = await response.json() as { tag_name?: unknown; html_url?: unknown; published_at?: unknown };
      if (typeof body.tag_name !== "string" || typeof body.html_url !== "string") continue;
      // Only a link into the add-on's own repository is ever shown.
      if (!body.html_url.startsWith(`https://github.com/${addon.upstream}/releases/`)) continue;
      const publishedAt = typeof body.published_at === "string" && Number.isFinite(Date.parse(body.published_at))
        ? new Date(body.published_at).toISOString() : undefined;
      releases[addon.id] = { ...(publishedAt ? { publishedAt } : {}), version: body.tag_name.replace(/^v/, ""), url: body.html_url };
    } catch {
      /* offline or rate-limited: try again next interval */
    }
  }
  return { checkedAt: now, releases };
}

/** Each add-on's workspace switch, plus a newer upstream release when known
 * and what this machine says about it (`local`). */
export function addonStatusesFrom(
  cache: AddonReleaseCache,
  enabled: (id: AddonId) => boolean,
  local: (id: AddonId) => Pick<AddonStatus, "available" | "unavailableReason"> = () => ({}),
): Record<AddonId, AddonStatus> {
  return Object.fromEntries(ADDONS.map((addon) => {
    const release = cache.releases[addon.id];
    const update = release && isNewerVersion(release.version, addon.version) ? { update: release } : {};
    return [addon.id, { enabled: enabled(addon.id), ...update, ...(release?.publishedAt ? { upstreamUpdatedAt: release.publishedAt } : {}), ...local(addon.id) }];
  })) as Record<AddonId, AddonStatus>;
}

const cachePath = () => join(DATA_DIR, "addon-updates.json");

function readCache(): AddonReleaseCache {
  try {
    const value = JSON.parse(readFileSync(cachePath(), "utf8")) as Partial<AddonReleaseCache>;
    if (typeof value.checkedAt === "number" && value.releases && typeof value.releases === "object") {
      return { checkedAt: value.checkedAt, releases: value.releases };
    }
  } catch {
    /* first run */
  }
  return { checkedAt: 0, releases: {} };
}

let current: AddonReleaseCache | null = null;

export function addonStatuses(
  enabled: (id: AddonId) => boolean,
  local?: (id: AddonId) => Pick<AddonStatus, "available" | "unavailableReason">,
): Record<AddonId, AddonStatus> {
  current ??= readCache();
  return addonStatusesFrom(current, enabled, local);
}

/** Check shortly after start, then look again every few hours; each look
 * reaches GitHub only when a day has passed since the last attempt. Off in
 * tests and verification fixtures (OMB_ADDON_UPDATE_CHECKS=off). */
export function startAddonUpdateChecks(): void {
  if (process.env.VITEST || process.env.OMB_ADDON_UPDATE_CHECKS === "off") return;
  const look = async () => {
    current ??= readCache();
    const next = await refreshAddonReleases(current);
    if (next === current) return;
    current = next;
    try {
      writeFileAtomic(cachePath(), JSON.stringify(next), { mode: 0o600 });
    } catch {
      /* the in-memory result still serves this run */
    }
  };
  setTimeout(() => void look(), 30_000).unref();
  setInterval(() => void look(), 6 * 60 * 60 * 1000).unref();
}
