import assert from "node:assert/strict";
import { test } from "node:test";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNativeVaultKey } from "./native-vault.mjs";

test("Vault key is encrypted, privately delivered and stable across launches", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "atomic-vault-key-"));
  const osKey = randomBytes(32);
  const encryption = {
    available: async () => true,
    encrypt: async value => {
      const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", osKey, iv);
      const data = Buffer.concat([cipher.update(value), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]);
    },
    decrypt: async value => {
      const cipher = createDecipheriv("aes-256-gcm", osKey, value.subarray(0, 12));
      cipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString("utf8");
    },
  };
  try {
    const messages = [];
    const proc = { postMessage: message => messages.push(message) };
    const first = createNativeVaultKey({ directory, encryption });
    assert.equal(await first.sync(proc), true);
    assert.equal(await createNativeVaultKey({ directory, encryption }).sync(proc), true);
    assert.deepEqual(messages[0], messages[1]);
    assert.equal(readFileSync(path.join(directory, "key.bin")).includes(Buffer.from(messages[0].key)), false);
    writeFileSync(path.join(directory, "key.bin"), "broken");
    assert.equal(await createNativeVaultKey({ directory, encryption }).sync(proc), false);
    assert.equal(messages.length, 2);
    assert.equal(readFileSync(path.join(directory, "key.bin"), "utf8"), "broken");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("missing key beside an existing vault never creates a replacement", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "atomic-vault-key-"));
  try {
    writeFileSync(path.join(directory, "vault.enc"), "existing encrypted record");
    let encrypted = false;
    const key = createNativeVaultKey({ directory, encryption: {
      available: async () => true, encrypt: async () => { encrypted = true; throw new Error(); }, decrypt: async () => { throw new Error(); },
    } });
    assert.equal(await key.sync({ postMessage: () => assert.fail("must not deliver a replacement key") }), false);
    assert.equal(encrypted, false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("a saved Vault key reopens with Electron's decrypt result object", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "atomic-vault-key-"));
  const encryption = {
    available: async () => true,
    encrypt: async value => Buffer.from(value, "utf8"),
    // Same shape as safeStorage.decryptStringAsync.
    decrypt: async value => ({ result: value.toString("utf8"), shouldReEncrypt: false }),
  };
  try {
    const messages = [];
    const proc = { postMessage: message => messages.push(message) };
    assert.equal(await createNativeVaultKey({ directory, encryption }).sync(proc), true);
    writeFileSync(path.join(directory, "vault.enc"), "existing encrypted record");
    // A new launch must read the saved key, not fail or mint a replacement.
    assert.equal(await createNativeVaultKey({ directory, encryption }).sync(proc), true);
    assert.equal(messages.length, 2);
    assert.deepEqual(messages[1], messages[0]);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
