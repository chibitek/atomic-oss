import { createPublicKey, verify } from "node:crypto";
import { mkdtempSync, rmSync, statSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { ChannelInstallation } from "./installation.ts";
import type { StikiSessionSource } from "../stiki-session.ts";

test("enrollment and every proof bind the owner, install and primary Chibi; revocation fails closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "channel-install-"));
  let signedIn = true;
  const source: StikiSessionSource = { accessToken: async () => signedIn ? "test-token" : null, identity: () => signedIn ? { userId: "owner", name: "", orgId: null, orgName: null } : null, onChange: () => () => {} };
  let binding: Record<string, unknown> | null = null;
  let key: ReturnType<typeof createPublicKey> | undefined;
  let enrollments = 0;
  const request: typeof fetch = async (url, init) => {
    expect(init?.redirect).toBe("error");
    expect((init?.headers as Record<string, string> | undefined)?.Authorization).toBe("Bearer test-token");
    if (String(url).includes("?")) return new Response(JSON.stringify({ installation: binding }), { status: binding ? 200 : 404 });
    const body = JSON.parse(String(init?.body));
    if (String(url).endsWith("/challenge")) return Response.json({ ...body, user_id: "owner", role: "primary_chibi", challenge_id: "challenge-id", challenge: "random-challenge" });
    key = createPublicKey({ key: Buffer.from(body.public_key, "base64"), format: "der", type: "spki" });
    // The key identifier is obtained from the subsequent proof; enrollment
    // message is checked below against that same identity.
    binding = { user_id: "owner", install_id: "install", primary_bot_id: "chibi", role: "primary_chibi", revoked: false, signature: body.signature };
    enrollments++;
    return Response.json({ installation: binding }, { status: 201 });
  };
  try {
    const installation = new ChannelInstallation(dir, "install", () => source, request);
    const first = await installation.proof("chibi");
    const proof = first.installation_proof as Record<string, string>;
    binding!.key_id = proof.key_id;
    const ids = ["owner", "install", proof.key_id, "chibi", "primary_chibi"];
    expect(verify("sha256", Buffer.from(["stiki.atomic-install-enroll.v1", ...ids, "random-challenge"].join("\n")), key!, Buffer.from(String(binding!.signature), "base64"))).toBe(true);
    const second = await installation.proof("chibi");
    const next = second.installation_proof as Record<string, string>;
    expect(next.nonce).not.toBe(proof.nonce);
    expect(verify("sha256", Buffer.from(["stiki.atomic-install-attest.v1", ...ids, "atomic-rooms", next.nonce, next.issued_at].join("\n")), key!, Buffer.from(next.signature, "base64"))).toBe(true);
    expect(enrollments).toBe(1);
    const file = join(dir, "channel-identity", readdirSync(join(dir, "channel-identity"))[0]);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    await expect(installation.proof("specialist")).rejects.toThrow("different primary");
    binding!.revoked = true;
    await expect(installation.proof("chibi")).rejects.toThrow("revoked");
    signedIn = false;
    await expect(installation.proof("chibi")).rejects.toThrow("Sign in");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
