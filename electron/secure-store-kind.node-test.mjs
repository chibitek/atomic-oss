import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSecureStore, secureStoreAvailable, secureStoreKind, secureStoreRefusal } from "./secure-store-kind.mjs";

const storage = ({ available = true, backend = "gnome_libsecret", throws = false } = {}) => ({
  isAsyncEncryptionAvailable: async () => {
    if (throws) throw new Error("keychain exploded");
    return available;
  },
  getSelectedStorageBackend: () => backend,
});

test("a real OS store is the only place new secrets may go", async () => {
  assert.equal(await secureStoreKind(storage(), { platform: "darwin" }), "os");
  assert.equal(await secureStoreKind(storage(), { platform: "win32" }), "os");
  assert.equal(await secureStoreKind(storage({ backend: "gnome_libsecret" }), { platform: "linux" }), "os");
  assert.equal(await secureStoreKind(storage({ backend: "kwallet6" }), { platform: "linux" }), "os");
});

test("Linux basic_text is insecure even though Electron reports encryption as available", async () => {
  assert.equal(await secureStoreKind(storage({ available: true, backend: "basic_text" }), { platform: "linux" }), "insecure");
});

test("no encryption, or a store that throws, is insecure", async () => {
  assert.equal(await secureStoreKind(storage({ available: false }), { platform: "linux" }), "insecure");
  assert.equal(await secureStoreKind(storage({ available: false }), { platform: "darwin" }), "insecure");
  assert.equal(await secureStoreKind(storage({ throws: true }), { platform: "linux" }), "insecure");
});

test("an unreadable store is reported as unavailable, never as empty or os", async () => {
  assert.equal(await secureStoreKind(storage(), { platform: "darwin", unreadable: true }), "unavailable");
});

test("a refused save fails closed with a plain message and no secret", () => {
  assert.doesNotThrow(() => assertSecureStore("os", "linux"));
  for (const kind of ["insecure", "unavailable"]) {
    assert.throws(() => assertSecureStore(kind, "linux"), (error) => {
      assert.equal(error.code, "SECURE_STORE_UNAVAILABLE");
      assert.equal(error.secureStore, kind);
      assert.equal(error.message, secureStoreRefusal(kind, "linux"));
      return true;
    });
  }
  assert.match(secureStoreRefusal("insecure", "linux"), /GNOME Keyring or KWallet/);
  assert.match(secureStoreRefusal("insecure", "linux"), /does not keep keys in a plain file/);
  assert.match(secureStoreRefusal("unavailable", "linux"), /Quit and reopen Atomic/);
  assert.doesNotMatch(secureStoreRefusal("insecure", "darwin"), /GNOME/);
});

test("the managed-desktop and vault stores share the same rule", async () => {
  assert.equal(await secureStoreAvailable(storage({ backend: "basic_text" }), "linux")(), false);
  assert.equal(await secureStoreAvailable(storage({ backend: "basic_text" }), "darwin")(), true);
  assert.equal(await secureStoreAvailable(storage({ available: false }), "win32")(), false);
  assert.equal(await secureStoreAvailable(storage(), "linux")(), true);
});

test("every desktop save path uses this rule, not its own encryption check", async () => {
  const { readFileSync } = await import("node:fs");
  const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  const vault = readFileSync(new URL("./native-vault.mjs", import.meta.url), "utf8");
  // No hand-rolled basic_text check left to drift out of step.
  assert.doesNotMatch(main, /basic_text"\)/);
  assert.doesNotMatch(vault, /basic_text/);
  const body = (name) => {
    const start = main.indexOf(`async function ${name}(`);
    assert.ok(start >= 0, `${name} exists`);
    return main.slice(start, main.indexOf("\n}\n", start));
  };
  for (const name of ["saveWorkspaceCredential", "saveInstanceKey"]) {
    assert.match(body(name), /assertSecureStore\(await resolveMcpSecretStore\(\)\)/, `${name} fails closed`);
  }
  assert.match(body("resolveMcpSecretStore"), /secureStoreKind\(safeStorage/);
  assert.match(main, /if \(app\.isPackaged && mcpSecretStore !== "os"\) \{\n\s+proc\.postMessage\(oauthAccountsSaveResult/);
  assert.match(main, /if \(mcpSecretStore !== "os"\) \{\n\s+proc\.postMessage\(mcpSecretsSaveResult/);
});
