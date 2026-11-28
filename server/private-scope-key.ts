// The Private Bot's key for Nexus (chibitek/nexus docs/NEXUS_TENANCY.md,
// "Private scope (Private Bot)").
//
// Nexus returns the person's personal-scope memories only to calls that carry
// a `private_proof`: an Ed25519 signature made with this key, which Nexus
// knows by its public half. Atomic's harness signs calls it makes for the
// Private Bot; the key never enters a prompt, a tool list or a bot's folder,
// so a work bot cannot ask Nexus for personal memories by choosing a tool
// argument. The first key a person registers is trusted (trust on first use);
// a second computer is added with a proof from the first, or after the person
// resets their keys in Nexus.
//
// Wire contract (must match Nexus):
//   public_key  base64url (no padding) of the raw 32-byte public key (JWK x)
//   key_id      first 32 hex characters of sha256(raw public key)
//   message     "nexus-private-scope/v1\n<key_id>\n<tool>\n<ts>\n<nonce>"
//   proof       { v: 1, key_id, ts (epoch ms), nonce (base64url, 16 to 64 chars), sig (base64url) }

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";

export const PRIVATE_SCOPE_MESSAGE_PREFIX = "nexus-private-scope/v1";
/** The folder in the data directory that holds the key. Company backups
 * leave it out (server/workspace-backup.ts); the person's own keep it, so a
 * restored computer can still read its Private Bot's memories. */
export const PRIVATE_SCOPE_KEY_DIR = "private-bot";
const KEY_FILE = "scope-key.json";

export interface PrivateScopeProof {
  v: 1;
  key_id: string;
  ts: number;
  nonce: string;
  sig: string;
}

export interface PrivateScopeKey {
  keyId: string;
  /** base64url raw 32-byte public key. */
  publicKey: string;
  privateKey: KeyObject;
}

function rawPublicKey(key: KeyObject): Buffer {
  const jwk = key.export({ format: "jwk" }) as { x?: string };
  if (!jwk.x) throw new Error("not an Ed25519 key");
  return Buffer.from(jwk.x, "base64url");
}

export function keyIdFor(rawPublic: Buffer): string {
  return createHash("sha256").update(rawPublic).digest("hex").slice(0, 32);
}

function fromPrivate(privateKey: KeyObject): PrivateScopeKey {
  const raw = rawPublicKey(createPublicKey(privateKey));
  return { keyId: keyIdFor(raw), publicKey: raw.toString("base64url"), privateKey };
}

/** This computer's key, made the first time it is needed. Kept readable by
 * the person only (0600). */
export function loadOrCreatePrivateScopeKey(dataDir: string): PrivateScopeKey {
  const path = join(dataDir, PRIVATE_SCOPE_KEY_DIR, KEY_FILE);
  if (existsSync(path)) {
    const stored = JSON.parse(readFileSync(path, "utf8")) as { jwk?: Record<string, unknown> };
    if (stored.jwk) return fromPrivate(createPrivateKey({ key: stored.jwk as never, format: "jwk" }));
  }
  const { privateKey } = generateKeyPairSync("ed25519");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify({ v: 1, jwk: privateKey.export({ format: "jwk" }) })}\n`, { mode: 0o600 });
  return fromPrivate(privateKey);
}

export function privateScopeMessage(keyId: string, tool: string, ts: number, nonce: string): Buffer {
  return Buffer.from(`${PRIVATE_SCOPE_MESSAGE_PREFIX}\n${keyId}\n${tool}\n${ts}\n${nonce}`, "utf8");
}

/** The proof for one Nexus tool call made for the Private Bot. */
export function privateScopeProof(key: PrivateScopeKey, tool: string, now: number = Date.now(), nonce: string = randomBytes(18).toString("base64url")): PrivateScopeProof {
  const sig = sign(null, privateScopeMessage(key.keyId, tool, now, nonce), key.privateKey).toString("base64url");
  return { v: 1, key_id: key.keyId, ts: now, nonce, sig };
}

/** The arguments for `private_scope_register`. A key added beside an
 * existing one carries a proof from that one. */
export function privateScopeRegisterArgs(key: PrivateScopeKey, label: string, proofFrom?: PrivateScopeKey): Record<string, unknown> {
  return {
    public_key: key.publicKey,
    label: label.slice(0, 120),
    ...(proofFrom ? { private_proof: privateScopeProof(proofFrom, "private_scope_register") } : {}),
  };
}

/** Add the proof to a tool call's arguments: only ever for the Private Bot's
 * own calls, made by the harness. */
export function withPrivateProof(key: PrivateScopeKey, tool: string, args: Record<string, unknown>): Record<string, unknown> {
  return { ...args, private_proof: privateScopeProof(key, tool) };
}

/** Verify a proof against a raw public key: what Nexus does, kept here so
 * Atomic's tests prove both sides agree on the message. */
export function verifyPrivateScopeProof(publicKey: string, tool: string, proof: PrivateScopeProof): boolean {
  const raw = Buffer.from(publicKey, "base64url");
  if (raw.length !== 32 || proof.v !== 1 || proof.key_id !== keyIdFor(raw)) return false;
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(proof.nonce)) return false;
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
  return verify(null, privateScopeMessage(proof.key_id, tool, proof.ts, proof.nonce), key, Buffer.from(proof.sig, "base64url"));
}
