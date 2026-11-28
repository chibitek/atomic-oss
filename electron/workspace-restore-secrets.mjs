// Secrets that travel inside an encrypted workspace backup (server/
// workspace-backup-secrets.ts). They are read from and written to the same
// credentials.bin document every other secret uses, through its serialized
// writer; nothing here changes how that store works.
//
//   export  the server asks for the portable secrets while building a backup
//   stage   at "Restore", the server hands the backup's secrets over; they
//           wait in credentials.bin until the restored files are in place
//   apply   the server restored the files at its next boot; the waiting
//           secrets replace the portable ones, the previous ones are kept
//           as restoreSafetySecrets, and the app relaunches to load them
//
// Device-bound entries (phone pairing, companion identity, the Chibitek
// sign-in) are never exported or replaced: they belong to this computer.
import { WORKSPACE_CREDENTIALS } from "./workspace-credentials.mjs";

export const PORTABLE_CREDENTIAL_KEYS = [...WORKSPACE_CREDENTIALS.map((row) => row.name), "instanceKeys", "mcpSecrets", "oauthAccounts"];
export const WORKSPACE_SECRETS_REQUEST = "openmausbot:workspace-secrets";
export const WORKSPACE_SECRETS_RESULT = "openmausbot:workspace-secrets-result";
const REQUEST_ID = /^[A-Za-z0-9_-]{1,80}$/;
const RESTORE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function portableCredentials(document) {
  const result = {};
  for (const key of PORTABLE_CREDENTIAL_KEYS) if (isRecord(document) && document[key] !== undefined) result[key] = structuredClone(document[key]);
  return result;
}

function vaultKeyRecord(value) {
  return isRecord(value) && value.version === 1 && typeof value.ownerId === "string" && /^[0-9a-f-]{36}$/.test(value.ownerId) &&
    typeof value.key === "string" && /^[0-9a-f]{64}$/.test(value.key) ? { version: 1, ownerId: value.ownerId, key: value.key } : null;
}

/** credentials.bin with a backup's secrets waiting for restore `id`. */
export function withStagedRestoreSecrets(document, id, bundle) {
  return { ...document, pendingRestoreSecrets: { id, credentials: portableCredentials(bundle?.credentials), vaultKey: vaultKeyRecord(bundle?.vaultKey) } };
}

/** credentials.bin after restore `id` committed, or null when nothing waits
 * for that restore. The replaced portable secrets stay recoverable. */
export function withAppliedRestoreSecrets(document, id, currentVaultKey) {
  const pending = document?.pendingRestoreSecrets;
  if (!isRecord(pending) || pending.id !== id) return null;
  const next = { ...document };
  delete next.pendingRestoreSecrets;
  for (const key of PORTABLE_CREDENTIAL_KEYS) delete next[key];
  Object.assign(next, portableCredentials(pending.credentials));
  next.restoreSafetySecrets = { id, credentials: portableCredentials(document), vaultKey: vaultKeyRecord(currentVaultKey) };
  return next;
}

/** Handle one private-port message from the server; true when it was ours.
 * `vaultKey` reads and writes the OS-encrypted native vault key record. */
export function receiveWorkspaceSecrets(proc, rawMessage, { available, read, update, vaultKey, relaunch, log }) {
  const message = rawMessage?.data ?? rawMessage;
  if (!isRecord(message) || message.type !== WORKSPACE_SECRETS_REQUEST) return false;
  if (typeof message.requestId !== "string" || !REQUEST_ID.test(message.requestId)) return true;
  const reply = (body) => { try { proc.postMessage({ type: WORKSPACE_SECRETS_RESULT, requestId: message.requestId, ...body }); } catch (error) { log(`workspace secrets reply failed: ${error?.message ?? error}`); } };
  const fail = (error) => { log(`workspace secrets ${message.action} failed: ${error?.message ?? error}`); reply({ ok: false, error: "This computer's secure credential store could not be used." }); };
  if (!available()) { reply({ ok: false, error: "This computer's secure credential store is not available." }); return true; }
  if (message.action === "export") {
    vaultKey.read().then((key) => reply({ ok: true, secrets: { credentials: portableCredentials(read()), vaultKey: vaultKeyRecord(key) } }), fail);
  } else if (message.action === "stage" && typeof message.id === "string" && RESTORE_ID.test(message.id)) {
    update((document) => withStagedRestoreSecrets(document, message.id, message.secrets)).then(() => reply({ ok: true }), fail);
  } else if (message.action === "apply" && typeof message.id === "string" && RESTORE_ID.test(message.id)) {
    const pending = read().pendingRestoreSecrets;
    if (!isRecord(pending) || pending.id !== message.id) { reply({ ok: true, applied: false }); return true; }
    (async () => {
      const current = await vaultKey.read().catch(() => null);
      await update((document) => withAppliedRestoreSecrets(document, message.id, current) ?? document);
      if (pending.vaultKey) await vaultKey.write(pending.vaultKey);
    })().then(() => { reply({ ok: true, applied: true }); relaunch(); }, fail);
  } else reply({ ok: false, error: "Unknown workspace secrets request." });
  return true;
}
