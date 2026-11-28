import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";
import type { StikiSessionSource } from "../stiki-session.ts";

/** Device identity is never backed up or returned to the renderer. Like the
 * private-scope key, it is stored owner-readable only. This proves possession,
 * not executable integrity; revocation must be checked on every room write. */
export class ChannelInstallation {
  private pending = new Map<string, Promise<void>>();
  private readonly dataDir: string;
  private readonly installId: string;
  private readonly session: () => StikiSessionSource;
  private readonly request: typeof fetch;
  constructor(dataDir: string, installId: string, session: () => StikiSessionSource, request: typeof fetch = fetch) {
    this.dataDir = dataDir; this.installId = installId; this.session = session; this.request = request;
  }

  async proof(primaryBotId: string): Promise<Record<string, unknown>> {
    const source = this.session();
    const token = await source.accessToken();
    const owner = source.identity()?.userId;
    if (!token || !owner) throw new Error("Sign in to Chibitek to use your Chibi in Channels.");
    const dir = join(this.dataDir, "channel-identity");
    const path = join(dir, `${createHash("sha256").update(owner).digest("hex")}.json`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!existsSync(path)) {
      const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      writeFileAtomic(path, JSON.stringify({ primaryBotId, keyId: randomBytes(16).toString("hex"), pem: privateKey.export({ type: "pkcs8", format: "pem" }) }), { mode: 0o600 });
    }
    const stored = JSON.parse(readFileSync(path, "utf8")) as { primaryBotId: string; keyId: string; pem: string };
    if (stored.primaryBotId !== primaryBotId) throw new Error("This installation is bound to a different primary Chibi. Revoke its binding before replacing it.");
    const key = createPrivateKey(stored.pem);
    const identifiers = [owner, this.installId, stored.keyId, primaryBotId, "primary_chibi"];
    const signature = (lines: string[]) => sign("sha256", Buffer.from(lines.join("\n")), key).toString("base64");
    const api = async (suffix: string, body?: Record<string, unknown>) => {
      const response = await this.request(`https://auth.example.invalid/api/atomic-installations${suffix}`, {
        method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}), redirect: "error", signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 404 && !body) return null;
      if (!response.ok) throw new Error(`Chibi installation verification failed (${response.status}). Sign in again or check the Channels service.`);
      return await response.json() as Record<string, unknown>;
    };
    // Serialize enrollment for simultaneous channel admissions. Every call still
    // performs a live lookup; a revoked key is never silently replaced.
    const previous = this.pending.get(owner) ?? Promise.resolve();
    const enrollment = previous.catch(() => {}).then(async () => {
      const current = await api(`?install_id=${encodeURIComponent(this.installId)}&key_id=${stored.keyId}`);
      if (current) {
        const binding = current.installation as Record<string, unknown> | undefined;
        if (!binding || binding.revoked !== false || binding.user_id !== owner || binding.install_id !== this.installId || binding.key_id !== stored.keyId || binding.primary_bot_id !== primaryBotId || binding.role !== "primary_chibi") {
          throw new Error("This Chibi installation binding is revoked or does not match this computer.");
        }
        return;
      }
      const challenge = await api("/challenge", { install_id: this.installId, key_id: stored.keyId, primary_bot_id: primaryBotId });
      if (!challenge || challenge.user_id !== owner || challenge.install_id !== this.installId || challenge.key_id !== stored.keyId || challenge.primary_bot_id !== primaryBotId || challenge.role !== "primary_chibi" || typeof challenge.challenge !== "string" || typeof challenge.challenge_id !== "string") {
        throw new Error("Chibi enrollment challenge did not match this installation.");
      }
      await api("", { challenge_id: challenge.challenge_id, public_key: createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64"), signature: signature(["stiki.atomic-install-enroll.v1", ...identifiers, challenge.challenge]) });
    });
    this.pending.set(owner, enrollment);
    try { await enrollment; } finally { if (this.pending.get(owner) === enrollment) this.pending.delete(owner); }
    if (source !== this.session() || source.identity()?.userId !== owner) throw new Error("Chibitek sign-in changed during verification.");
    const nonce = randomBytes(24).toString("base64url");
    const issuedAt = new Date().toISOString();
    return { stiki_token: token, installation_proof: { install_id: this.installId, key_id: stored.keyId, audience: "atomic-rooms", nonce, issued_at: issuedAt,
      signature: signature(["stiki.atomic-install-attest.v1", ...identifiers, "atomic-rooms", nonce, issuedAt]) } };
  }
}
