import { describe, expect, it, vi } from "vitest";
import { verifyChannelIdentity } from "../../supabase/atomic-rooms/functions/rooms-api/channel-identity.ts";

const expected = { userId: "owner", installId: "install", botId: "primary", keyId: "key" };
const proof = { install_id: "install", key_id: "key", audience: "atomic-rooms", nonce: "abcdefghijklmnop", issued_at: "2026-11-18T00:00:00.000Z", signature: "signature" };
const body = { stiki_token: "test-owner-token", installation_proof: proof };
const verified = { valid: true, user_id: "owner", install_id: "install", key_id: "key", primary_bot_id: "primary", role: "primary_chibi", audience: "atomic-rooms" };

describe("Channel live identity boundary", () => {
  it("forwards only the attestation, never caches a success, and refuses redirects", async () => {
    const request = vi.fn(async () => Response.json(verified));
    await expect(verifyChannelIdentity("https://identity.example", body, expected, request)).resolves.toBe("key");
    await verifyChannelIdentity("https://identity.example", body, expected, request);
    expect(request).toHaveBeenCalledTimes(2);
    const [url, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://identity.example/api/atomic-installations/verify");
    expect(init.redirect).toBe("error");
    expect(JSON.parse(String(init.body))).toEqual(proof);
  });
  it("rejects every mismatched identity field and revoked or malformed results", async () => {
    for (const field of ["user_id", "install_id", "key_id", "primary_bot_id", "role", "audience"]) {
      await expect(verifyChannelIdentity("https://identity.example", body, expected,
        async () => Response.json({ ...verified, [field]: "other" }))).rejects.toThrow();
    }
    for (const result of [null, {}, { valid: false, reason: "revoked" }, { ...verified, valid: "true" }]) {
      await expect(verifyChannelIdentity("https://identity.example", body, expected,
        async () => Response.json(result))).rejects.toThrow();
    }
  });
  it("fails before contacting Stiki for missing or mismatched proofs", async () => {
    const request = vi.fn();
    for (const invalid of [{}, { ...body, stiki_token: "" }, { ...body, installation_proof: [] },
      ...["install_id", "key_id", "audience", "nonce"].map(field => ({ ...body, installation_proof: { ...proof, [field]: "wrong" } }))]) {
      await expect(verifyChannelIdentity("https://identity.example", invalid, expected, request)).rejects.toThrow();
    }
    expect(request).not.toHaveBeenCalled();
  });
  it("refuses service errors and network failures", async () => {
    await expect(verifyChannelIdentity("https://identity.example", body, expected,
      async () => new Response("unavailable", { status: 503 }))).rejects.toThrow();
    await expect(verifyChannelIdentity("https://identity.example", body, expected,
      async () => { throw new Error("network"); })).rejects.toThrow();
  });
});
