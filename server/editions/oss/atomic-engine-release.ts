// Open-source edition Atomic Engine release lookup.
// Reads a public release asset URL from ATOMIC_ENGINE_RELEASE_URL (+ optional
// ATOMIC_ENGINE_RELEASE_SHA512 / ATOMIC_ENGINE_RELEASE_VERSION / ATOMIC_ENGINE_RELEASE_BYTES)
// or from the pinned public GitHub Releases list on chibitek/atomic-oss once
// built via scripts/build-atomic-engine-public.mjs. Returns null when no public
// asset is configured so Atomic falls back to the first connected engine or local model.

export interface AtomicEngineAsset {
  version: string;
  platform: string;
  url: string;
  bytes: number;
  sha512: string;
}

const PUBLIC_ASSETS: readonly AtomicEngineAsset[] = [];

export function atomicEngineAsset(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  env: NodeJS.ProcessEnv = process.env,
): AtomicEngineAsset | null {
  const target = `${platform}-${arch}`;
  const overrideUrl = env.ATOMIC_ENGINE_RELEASE_URL?.trim();
  const overrideSha = env.ATOMIC_ENGINE_RELEASE_SHA512?.trim();
  if (overrideUrl && overrideSha) {
    return {
      version: env.ATOMIC_ENGINE_RELEASE_VERSION?.trim() || "public",
      platform: target,
      url: overrideUrl,
      bytes: Number(env.ATOMIC_ENGINE_RELEASE_BYTES) || 0,
      sha512: overrideSha,
    };
  }
  return PUBLIC_ASSETS.find((asset) => asset.platform === target) ?? null;
}
