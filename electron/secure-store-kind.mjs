// One answer to "may Atomic put a secret in this computer's credential
// store?", shared by every desktop save path.
//
//   os           a real OS store: macOS Keychain, Windows DPAPI, or a Linux
//                keyring (GNOME Keyring / KWallet through libsecret)
//   unavailable  the store exists but could not be READ this launch; we do
//                not know what is in it, so nothing may be written over it
//   insecure     there is no real store. Electron reports encryption as
//                available on Linux's "basic_text" backend, but that backend
//                uses a fixed key that ships with Chromium, so a file sealed
//                with it only looks encrypted. No encryption at all is the
//                same answer.
//
// New secrets go only to "os". Existing plaintext is never deleted or moved
// by this check; it only decides where NEW secrets may go.

/** @typedef {"os" | "unavailable" | "insecure"} SecureStoreKind */

/**
 * @param {{ isAsyncEncryptionAvailable: () => Promise<boolean> | boolean, getSelectedStorageBackend?: () => string }} safeStorage
 * @param {{ platform?: string, unreadable?: boolean }} [options]
 * @returns {Promise<SecureStoreKind>}
 */
export async function secureStoreKind(safeStorage, { platform = process.platform, unreadable = false } = {}) {
  if (unreadable) return "unavailable";
  try {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return "insecure";
    if (platform === "linux" && safeStorage.getSelectedStorageBackend?.() === "basic_text") return "insecure";
    return "os";
  } catch {
    return "insecure";
  }
}

/** The sentence a refused save shows the person. Plain words, a next step,
 * and never the secret or the raw keychain error. */
export function secureStoreRefusal(kind, platform = process.platform) {
  if (kind === "unavailable") {
    return "Atomic could not open this computer's secure credential store this launch, so the key was not saved. Quit and reopen Atomic, then try again.";
  }
  if (platform === "linux") {
    return "This computer has no unlocked keyring (such as GNOME Keyring or KWallet), so Atomic did not save the key. Atomic does not keep keys in a plain file. Install or unlock a keyring, then quit and reopen Atomic and try again.";
  }
  return "This computer's secure credential store is not available, so Atomic did not save the key. Atomic does not keep keys in a plain file.";
}

/** Throws the refusal unless new secrets may be stored. */
export function assertSecureStore(kind, platform = process.platform) {
  if (kind === "os") return;
  throw Object.assign(new Error(secureStoreRefusal(kind, platform)), { code: "SECURE_STORE_UNAVAILABLE", secureStore: kind });
}

/** The `available` hook createManagedDesktopStore expects. */
export function secureStoreAvailable(safeStorage, platform = process.platform) {
  return async () => (await secureStoreKind(safeStorage, { platform })) === "os";
}
