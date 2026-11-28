// The file vault only reads back a record sealed with the full 16-byte GCM tag.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FileAccountVault, type StoredOAuthAccounts } from "./oauth-account-vault.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const ACCOUNTS: StoredOAuthAccounts = {
  "google:sub-1": {
    provider: "google",
    email: "person@example.com",
    subject: "sub-1",
    refreshToken: "refresh-token-value",
    scopes: ["openid"],
    addedAt: 1,
  },
};

describe("FileAccountVault auth tag", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const dir of dirs.splice(0)) await removeTempDir(dir);
  });

  async function saved() {
    const dir = mkdtempSync(join(tmpdir(), "omb-oauth-vault-tag-"));
    dirs.push(dir);
    const vault = new FileAccountVault(dir);
    await vault.save(ACCOUNTS);
    return { vault, file: join(dir, "providers", "oauth-accounts", "accounts.enc") };
  }

  it("decrypts a record with its full tag", async () => {
    const { vault, file } = await saved();
    expect(Buffer.from(JSON.parse(readFileSync(file, "utf8")).tag, "base64")).toHaveLength(16);
    expect(vault.load()).toEqual(ACCOUNTS);
  });

  it.each([4, 8, 12, 15])("rejects a record whose tag was cut to %i bytes", async (bytes) => {
    const { vault, file } = await saved();
    const envelope = JSON.parse(readFileSync(file, "utf8"));
    envelope.tag = Buffer.from(envelope.tag, "base64").subarray(0, bytes).toString("base64");
    writeFileSync(file, JSON.stringify(envelope));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(vault.load()).toEqual({});
    expect(logged).toHaveBeenCalledOnce();
  });
});
