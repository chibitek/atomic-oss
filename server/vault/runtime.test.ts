import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NativeVaultRuntime } from "./runtime.ts";

it("requires a private bootstrap and desktop capability even for reads", () => {
  const directory = mkdtempSync(join(tmpdir(), "atomic-vault-runtime-"));
  try {
    const runtime = new NativeVaultRuntime(directory);
    const req = new IncomingMessage(new Socket());
    const auth = { kind: "loopback" as const, scopes: ["admin" as const] };
    const token = randomBytes(32).toString("base64url");
    expect(runtime.store()).toBeNull();
    expect(runtime.receive({ type: "atomic:native-vault-key", key: "invalid" })).toBe(true);
    expect(runtime.store()).toBeNull();
    const ownerId = "00000000-0000-4000-8000-000000000001";
    expect(runtime.receive({ type: "atomic:native-vault-key", key: randomBytes(32).toString("hex"), ownerId })).toBe(true);
    expect(runtime.owner(req, auth, token)).toBeNull();
    req.headers["x-chibi-desktop-owner"] = token;
    expect(runtime.owner(req, auth, token)).toBe(ownerId);
    expect(runtime.owner(req, { ...auth, trust: "service" }, token)).toBeNull();
    expect(runtime.owner(req, auth, undefined)).toBeNull();
    req.headers["x-chibi-desktop-owner"] = "é".repeat(43);
    expect(runtime.owner(req, auth, token)).toBeNull();
    req.headers["x-chibi-desktop-owner"] = token;
    runtime.receive({ type: "atomic:native-vault-key", key: randomBytes(32).toString("hex"), ownerId: "00000000-0000-4000-8000-000000000003" });
    expect(runtime.owner(req, auth, token)).toBe(ownerId);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
