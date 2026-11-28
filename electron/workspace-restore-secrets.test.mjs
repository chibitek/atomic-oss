import { describe, expect, it } from "vitest";
import {
  PORTABLE_CREDENTIAL_KEYS, WORKSPACE_SECRETS_REQUEST, WORKSPACE_SECRETS_RESULT,
  portableCredentials, receiveWorkspaceSecrets, withAppliedRestoreSecrets, withStagedRestoreSecrets,
} from "./workspace-restore-secrets.mjs";

const ID = "6f1c2a3b-4d5e-4f60-8a71-9b2c3d4e5f60";
const VAULT = { version: 1, ownerId: "11111111-2222-4333-8444-555555555555", key: "a".repeat(64) };

describe("workspace restore secrets", () => {
  it("exports only portable entries, never this computer's sign-in or pairing", () => {
    const document = { mcpSecrets: { fixture: "value" }, chibitekSession: "device", phonePairing: "device" };
    expect(portableCredentials(document)).toEqual({ mcpSecrets: { fixture: "value" } });
    expect(PORTABLE_CREDENTIAL_KEYS).not.toContain("chibitekSession");
  });

  it("swaps staged secrets in for the matching restore only and keeps the old ones recoverable", () => {
    const current = { mcpSecrets: { old: "1" }, phonePairing: "device" };
    const staged = withStagedRestoreSecrets(current, ID, { credentials: { mcpSecrets: { restored: "2" }, phonePairing: "smuggled" }, vaultKey: VAULT });
    expect(staged.pendingRestoreSecrets).toEqual({ id: ID, credentials: { mcpSecrets: { restored: "2" } }, vaultKey: VAULT });
    expect(withAppliedRestoreSecrets(staged, "another-id", null)).toBeNull();
    const applied = withAppliedRestoreSecrets(staged, ID, null);
    expect(applied).toMatchObject({ mcpSecrets: { restored: "2" }, phonePairing: "device", restoreSafetySecrets: { id: ID, credentials: { mcpSecrets: { old: "1" } } } });
    expect(applied).not.toHaveProperty("pendingRestoreSecrets");
  });

  it("applies over the private port, writes the vault key, replies, then relaunches", async () => {
    let document = withStagedRestoreSecrets({}, ID, { credentials: { mcpSecrets: { restored: "2" } }, vaultKey: VAULT });
    const events = [];
    const replied = new Promise((resolve) => {
      const proc = { postMessage: (message) => { events.push("reply"); resolve(message); } };
      receiveWorkspaceSecrets(proc, { type: WORKSPACE_SECRETS_REQUEST, requestId: "r1", action: "apply", id: ID }, {
        available: () => true, read: () => document,
        update: async (change) => { document = change(document); },
        vaultKey: { read: async () => null, write: async (record) => { events.push(["vault", record]); } },
        relaunch: () => events.push("relaunch"), log: () => {},
      });
    });
    expect(await replied).toEqual({ type: WORKSPACE_SECRETS_RESULT, requestId: "r1", ok: true, applied: true });
    expect(events).toEqual([["vault", VAULT], "reply", "relaunch"]);
    expect(document.mcpSecrets).toEqual({ restored: "2" });
  });
});
