import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { createManagedDesktopStore } from "./managed-desktop.mjs";
import { secureStoreAvailable } from "./secure-store-kind.mjs";

/** A separate OS-encrypted key record. The existing provider-token store is
 * not read or changed. Only the private utility-process port gets the key. */
export function createNativeVaultKey({ directory, encryption }) {
  const store = createManagedDesktopStore({ file: path.join(directory, "key.bin"), encryption });
  let pending;
  const load = async () => {
    let value = await store.read();
    if (value === null) {
      if (existsSync(path.join(directory, "vault.enc"))) throw new Error("Vault key is missing.");
      value = { version: 1, ownerId: randomUUID(), key: randomBytes(32).toString("hex") };
      await store.write(value);
    }
    if (value?.version !== 1 || typeof value.ownerId !== "string" || !/^[0-9a-f-]{36}$/.test(value.ownerId)
      || typeof value.key !== "string" || !/^[0-9a-f]{64}$/.test(value.key)) throw new Error("Vault key is unreadable.");
    return { type: "atomic:native-vault-key", ownerId: value.ownerId, key: value.key };
  };
  return {
    async sync(proc) {
      try {
        pending ??= load();
        const message = await pending;
        proc.postMessage(message);
        return true;
      } catch {
        pending = undefined;
        // No raw keychain or process error enters the log or renderer.
        return false;
      }
    },
  };
}

const nativeVaultEncryption = safeStorage => ({
  available: secureStoreAvailable(safeStorage),
  encrypt: value => safeStorage.encryptStringAsync(value),
  decrypt: value => safeStorage.decryptStringAsync(value),
});

/** The raw key record, for a workspace backup that carries secrets
 * (electron/workspace-restore-secrets.mjs). */
export function nativeVaultKeyStore(dataDir, safeStorage) {
  return createManagedDesktopStore({ file: path.join(dataDir, "providers", "native-vault", "key.bin"), encryption: nativeVaultEncryption(safeStorage) });
}

let desktopKey;
export function syncNativeVaultKey(proc, dataDir, safeStorage, log) {
  desktopKey ??= createNativeVaultKey({
    directory: path.join(dataDir, "providers", "native-vault"),
    encryption: nativeVaultEncryption(safeStorage),
  });
  void desktopKey.sync(proc).then(ok => { if (!ok) log("Vault secure storage is unavailable."); });
}
