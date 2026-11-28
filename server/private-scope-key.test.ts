import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  PRIVATE_SCOPE_KEY_DIR, keyIdFor, loadOrCreatePrivateScopeKey, privateScopeMessage, privateScopeProof,
  privateScopeRegisterArgs, verifyPrivateScopeProof, withPrivateProof,
} from "./private-scope-key.ts";

const dirs: string[] = [];
const dir = () => {
  const path = mkdtempSync(join(tmpdir(), "omb-private-scope-"));
  dirs.push(path);
  return path;
};
afterEach(() => { for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe("the Private Bot's Nexus key", () => {
  it("is made once, kept private to the person, and read back the same", () => {
    const data = dir();
    const first = loadOrCreatePrivateScopeKey(data);
    const again = loadOrCreatePrivateScopeKey(data);
    expect(again.keyId).toBe(first.keyId);
    expect(again.publicKey).toBe(first.publicKey);
    const file = join(data, PRIVATE_SCOPE_KEY_DIR, "scope-key.json");
    // POSIX file modes; Windows keeps it in the person's own profile folder.
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("names the key the way Nexus does: 32 hex characters of sha256 over the raw public key", () => {
    const key = loadOrCreatePrivateScopeKey(dir());
    const raw = Buffer.from(key.publicKey, "base64url");
    expect(raw).toHaveLength(32);
    expect(key.keyId).toBe(createHash("sha256").update(raw).digest("hex").slice(0, 32));
    expect(keyIdFor(raw)).toBe(key.keyId);
  });

  it("signs the exact v1 message, bound to the tool", () => {
    const key = loadOrCreatePrivateScopeKey(dir());
    expect(privateScopeMessage("abc", "memory_search", 123, "nonce").toString()).toBe("nexus-private-scope/v1\nabc\nmemory_search\n123\nnonce");
    const proof = privateScopeProof(key, "memory_search", 1_700_000_000_000);
    expect(proof).toMatchObject({ v: 1, key_id: key.keyId, ts: 1_700_000_000_000 });
    expect(proof.nonce).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(verifyPrivateScopeProof(key.publicKey, "memory_search", proof)).toBe(true);
    // a proof for one tool never works for another
    expect(verifyPrivateScopeProof(key.publicKey, "memory_list", proof)).toBe(false);
    // nor under another computer's key
    const other = loadOrCreatePrivateScopeKey(dir());
    expect(verifyPrivateScopeProof(other.publicKey, "memory_search", proof)).toBe(false);
    // and a changed timestamp breaks it
    expect(verifyPrivateScopeProof(key.publicKey, "memory_search", { ...proof, ts: proof.ts + 1 })).toBe(false);
  });

  it("adds the proof to a call's arguments and builds the registration", () => {
    const key = loadOrCreatePrivateScopeKey(dir());
    const args = withPrivateProof(key, "memory_write", { title: "t" });
    expect(args).toMatchObject({ title: "t", private_proof: { v: 1, key_id: key.keyId } });
    expect(privateScopeRegisterArgs(key, "Erick's Mac")).toEqual({ public_key: key.publicKey, label: "Erick's Mac" });
    const second = loadOrCreatePrivateScopeKey(dir());
    const added = privateScopeRegisterArgs(second, "Laptop", key);
    expect(verifyPrivateScopeProof(key.publicKey, "private_scope_register", added.private_proof as never)).toBe(true);
  });
});
