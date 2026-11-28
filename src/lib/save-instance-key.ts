// Where an added account's key goes from the browser side: the packaged
// desktop app seals it in the OS-backed store itself; every other client
// sends it to the server, which keeps it outside config.json.
import { api } from "@/state/store";

/** Packaged Electron seals the key first; everywhere else the server keeps it. */
export function saveKey(instanceId: string, key: string): Promise<unknown> {
  return window.ogb?.setInstanceKey
    ? window.ogb.setInstanceKey(instanceId, key)
    : api(`/api/provider-accounts/${encodeURIComponent(instanceId)}/key`, { method: "PUT", body: JSON.stringify({ key }) });
}
