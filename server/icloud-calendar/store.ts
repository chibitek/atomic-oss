// The person's iCloud sign-in (Apple ID and app-specific password), encrypted under providers/, which workspace backups
// never export, with a key of its own beside it. No route, bot or log ever gets the password back.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { writeFileAtomic } from "../atomic.ts";

const TAG_BYTES = 16;
const accountSchema = z.object({ appleId: z.string().min(3).max(320), password: z.string().min(1).max(256), problem: z.boolean().optional() });
const envelopeSchema = z.object({ v: z.literal(1), iv: z.string(), tag: z.string().refine((tag) => Buffer.from(tag, "base64").length === TAG_BYTES), data: z.string() });

export type ICloudSignIn = z.infer<typeof accountSchema>;

export class ICloudSignInStore {
  private readonly directory: string;
  private readonly file: string;
  private cache: ICloudSignIn | null | undefined;

  constructor(dataDir: string) {
    this.directory = join(dataDir, "providers", "icloud-calendar");
    this.file = join(this.directory, "account.enc");
  }

  private key(create: boolean): Buffer {
    const file = join(this.directory, "key");
    if (existsSync(file)) {
      const existing = readFileSync(file, "utf8").trim();
      if (/^[0-9a-f]{64}$/u.test(existing)) return Buffer.from(existing, "hex");
    }
    if (!create) throw new Error("no key");
    const key = randomBytes(32);
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    writeFileAtomic(file, `${key.toString("hex")}\n`, { mode: 0o600 });
    return key;
  }

  get(): ICloudSignIn | null {
    if (this.cache !== undefined) return this.cache;
    this.cache = null;
    if (!existsSync(this.file)) return null;
    try {
      const envelope = envelopeSchema.parse(JSON.parse(readFileSync(this.file, "utf8")));
      const decipher = createDecipheriv("aes-256-gcm", this.key(false), Buffer.from(envelope.iv, "base64"), { authTagLength: TAG_BYTES });
      decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
      this.cache = accountSchema.parse(JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]).toString("utf8")));
    } catch {
      console.warn("[accounts] the saved iCloud sign-in could not be opened; sign in again");
    }
    return this.cache;
  }

  put(account: ICloudSignIn): void {
    const parsed = accountSchema.parse(account);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key(true), iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(parsed), "utf8"), cipher.final()]);
    writeFileAtomic(this.file, JSON.stringify({ v: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") }), { mode: 0o600 });
    this.cache = parsed;
  }

  remove(): void {
    rmSync(this.file, { force: true });
    this.cache = null;
  }

  /** Notes whether iCloud refuses the password, only while it is still the one that was used. */
  markProblem(used: ICloudSignIn, problem: boolean): void {
    if (this.get() !== used || Boolean(used.problem) === problem) return;
    this.put({ appleId: used.appleId, password: used.password, ...(problem ? { problem } : {}) });
  }
}
