import { describe, expect, it } from "vitest";

import { atomicEngineAsset } from "./atomic-engine-release.ts";

describe("pinned Atomic Engine packages", () => {
  it.each([["darwin", "arm64"], ["win32", "x64"], ["linux", "x64"], ["linux", "arm64"]] as const)("has a checksummed package for %s-%s in the update feed", (platform, arch) => {
    const asset = atomicEngineAsset(platform, arch);
    expect(asset?.url).toMatch(/^https:\/\/updates\.example\.invalid\/atomic-updates\//);
    expect(asset?.url).toContain(`-${platform}-${arch}.tar.gz`);
    expect(asset?.sha512).toMatch(/^[0-9a-f]{128}$/);
    expect(asset?.bytes).toBeGreaterThan(10_000_000);
  });

  it("has none for a computer no package is built for", () => {
    expect(atomicEngineAsset("freebsd", "x64")).toBeNull();
  });
});
