import { describe, expect, it } from "vitest";

import { ADDON_CHECK_INTERVAL_MS, addonStatusesFrom, refreshAddonReleases, type AddonReleaseCache } from "./addon-updates.ts";

const RELEASE_URL = "https://github.com/DietrichGebert/ponytail/releases/tag/v4.9.0";
/** A GitHub API stand-in: `body` for Ponytail, no release for any other repository. */
const release = (body: unknown, ok = true) => {
  const calls: string[] = [];
  const fetchImpl = async (url: string) => {
    calls.push(url);
    return url.includes("/DietrichGebert/ponytail/") ? { ok, json: async () => body } : { ok: false, json: async () => ({}) };
  };
  return { calls, fetchImpl };
};
const empty: AddonReleaseCache = { checkedAt: 0, releases: {} };
const NOW = 1_800_000_000_000;

describe("refreshAddonReleases", () => {
  it("records upstream's latest release from the public API", async () => {
    const { calls, fetchImpl } = release({ tag_name: "v4.9.0", html_url: RELEASE_URL });
    const next = await refreshAddonReleases(empty, { now: NOW, fetchImpl, api: "https://api.example" });
    // every add-on with an upstream, and none for Chibitek's own
    expect(calls).toEqual([
      "https://api.example/repos/DietrichGebert/ponytail/releases/latest",
      "https://api.example/repos/rtk-ai/rtk/releases/latest",
      "https://api.example/repos/ibelick/ui-skills/releases/latest",
      "https://api.example/repos/reticlehq/reticle/releases/latest",
      "https://api.example/repos/NVIDIA/SkillSpector/releases/latest",
      "https://api.example/repos/pbakaus/impeccable/releases/latest",
    ]);
    expect(next).toEqual({ checkedAt: NOW, releases: { ponytail: { version: "4.9.0", url: RELEASE_URL } } });
  });

  it("asks at most once a day", async () => {
    const { calls, fetchImpl } = release({ tag_name: "v4.9.0", html_url: RELEASE_URL });
    const cache = { checkedAt: NOW, releases: {} };
    expect(await refreshAddonReleases(cache, { now: NOW + ADDON_CHECK_INTERVAL_MS - 1, fetchImpl })).toBe(cache);
    expect(calls).toEqual([]);
    await refreshAddonReleases(cache, { now: NOW + ADDON_CHECK_INTERVAL_MS, fetchImpl });
    expect(calls).toHaveLength(6);
  });

  it("stays quiet offline or on an error, keeping what it knew", async () => {
    const known: AddonReleaseCache = { checkedAt: 0, releases: { ponytail: { version: "4.9.0", url: RELEASE_URL } } };
    const offline = await refreshAddonReleases(known, { now: NOW, fetchImpl: async () => { throw new Error("offline"); } });
    expect(offline).toEqual({ checkedAt: NOW, releases: known.releases });
    const limited = await refreshAddonReleases(known, { now: NOW, fetchImpl: release({ message: "rate limited" }, false).fetchImpl });
    expect(limited.releases).toEqual(known.releases);
  });

  it("ignores a release whose link leaves the add-on's own repository", async () => {
    const { fetchImpl } = release({ tag_name: "v9.0.0", html_url: "https://example.com/ponytail" });
    expect((await refreshAddonReleases(empty, { now: NOW, fetchImpl })).releases).toEqual({});
  });
});

describe("addonStatusesFrom", () => {
  it("reports each switch and only a newer release", () => {
    const all = (status: object) => ({ ponytail: status, rtk: status, "github-threat-recon": status, "ui-skills": status, reticle: status, skillspector: status, impeccable: status });
    expect(addonStatusesFrom(empty, () => true)).toEqual(all({ enabled: true }));
    const newer = { checkedAt: NOW, releases: { ponytail: { version: "4.9.0", url: RELEASE_URL } } };
    expect(addonStatusesFrom(newer, () => false)).toEqual({ ...all({ enabled: false }), ponytail: { enabled: false, update: { version: "4.9.0", url: RELEASE_URL } } });
    const same = { checkedAt: NOW, releases: { ponytail: { version: "4.8.4", url: RELEASE_URL } } };
    expect(addonStatusesFrom(same, () => true)).toEqual(all({ enabled: true }));
  });

  it("adds what this machine says about an add-on", () => {
    const statuses = addonStatusesFrom(empty, () => false, (id) => id === "rtk" ? { available: false } : id === "reticle" ? { install: { state: "installing" } } : {});
    expect(statuses.rtk).toEqual({ enabled: false, available: false });
    expect(statuses.reticle).toEqual({ enabled: false, install: { state: "installing" } });
    expect(statuses.ponytail).toEqual({ enabled: false });
  });
});
