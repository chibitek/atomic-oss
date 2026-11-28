// The .ombbackup container. Two layouts share one extension:
//   encrypted  "OMB-WORKSPACE-1\n" + salt(16) + iv(12), AES-256-GCM tar, tag(16).
//              The key comes from the passphrase through scrypt; the header is
//              authenticated too. Only this layout may carry secrets.
//   plain      "OMB-WORKSPACE-PLAIN-1\n", tar, SHA-256 of everything before it.
//              The checksum catches damage, not deliberate edits, which is why
//              a plain backup never holds credentials.
// Nothing is parsed until the whole file has been authenticated or checked.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from "node:crypto";
import { closeSync, constants, createReadStream, createWriteStream, fstatSync, fsyncSync, openSync, readSync, writeFileSync, writeSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import * as tar from "tar";

export const MAX_WORKSPACE_BACKUP_BYTES = 64 * 1024 ** 3;
export const MAX_WORKSPACE_BACKUP_UPLOAD_BYTES = MAX_WORKSPACE_BACKUP_BYTES + 256 * 1024 ** 2;
const MAGIC = Buffer.from("OMB-WORKSPACE-1\n");
const PLAIN = Buffer.from("OMB-WORKSPACE-PLAIN-1\n");
const HEADER_BYTES = MAGIC.length + 16 + 12;
const TAG_BYTES = 16;
const DIGEST_BYTES = 32;
const DAMAGED = "The backup password is incorrect, or the backup file is damaged. Nothing was restored.";

export function passwordKey(password: string, salt: Buffer): Promise<Buffer> {
  if (typeof password !== "string" || password.length < 12 || Buffer.byteLength(password) > 1024) {
    throw new Error("Use a backup password of at least 12 characters (at most 1024 bytes).");
  }
  return new Promise((resolveKey, reject) => {
    scrypt(password, salt, 32, { N: 131_072, r: 8, p: 1, maxmem: 256 * 1024 ** 2 }, (error, key) => {
      if (error) reject(error); else resolveKey(key);
    });
  });
}

/** Tar `names` from `cwd` into `path`; encrypted when a key is given. */
export async function writeArchive(path: string, cwd: string, names: string[], encryption: { key: Buffer; salt: Buffer } | null): Promise<void> {
  const source = () => tar.c({ cwd, portable: true, strict: true }, names);
  if (!encryption) {
    writeFileSync(path, PLAIN, { mode: 0o600, flag: "wx" });
    await pipeline(source(), createWriteStream(path, { flags: "a", mode: 0o600 }));
    const digest = await digestRange(path, 0);
    const fd = openSync(path, "a");
    try { writeSync(fd, digest); fsyncSync(fd); } finally { closeSync(fd); }
    return;
  }
  const iv = randomBytes(12);
  const header = Buffer.concat([MAGIC, encryption.salt, iv]);
  const cipher = createCipheriv("aes-256-gcm", encryption.key, iv);
  cipher.setAAD(header);
  writeFileSync(path, header, { mode: 0o600, flag: "wx" });
  await pipeline(source(), cipher, createWriteStream(path, { flags: "a", mode: 0o600 }));
  const fd = openSync(path, "a");
  try { writeSync(fd, cipher.getAuthTag()); fsyncSync(fd); } finally { closeSync(fd); }
}

async function digestRange(path: string, trailer: number): Promise<Buffer> {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const size = fstatSync(fd).size - trailer;
    const hash = createHash("sha256");
    if (size > 0) await pipeline(createReadStream(path, { fd, autoClose: false, start: 0, end: size - 1 }), hash);
    return hash.digest();
  } finally { closeSync(fd); }
}

/** Whether a backup file needs a password, without reading past its header. */
export function archiveEncrypted(path: string): boolean {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const head = Buffer.alloc(PLAIN.length);
    const count = readSync(fd, head, 0, head.length, 0);
    if (count >= PLAIN.length && head.equals(PLAIN)) return false;
    if (count >= MAGIC.length && head.subarray(0, MAGIC.length).equals(MAGIC)) return true;
    throw new Error("This is not a supported workspace backup.");
  } finally { closeSync(fd); }
}

/** Authenticate (or checksum) the whole file, then write its tar payload. */
export async function readArchive(inputPath: string, plaintext: string, password: string | undefined): Promise<{ encrypted: boolean }> {
  const encrypted = archiveEncrypted(inputPath);
  const fd = openSync(inputPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  let key: Buffer | undefined;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_WORKSPACE_BACKUP_UPLOAD_BYTES) throw new Error("Invalid or oversized workspace backup file.");
    if (!encrypted) {
      if (stat.size < PLAIN.length + DIGEST_BYTES) throw new Error("The backup file is damaged. Nothing was restored.");
      const expected = Buffer.alloc(DIGEST_BYTES);
      readSync(fd, expected, 0, DIGEST_BYTES, stat.size - DIGEST_BYTES);
      if (!(await digestRange(inputPath, DIGEST_BYTES)).equals(expected)) throw new Error("The backup file is damaged. Nothing was restored.");
      await pipeline(createReadStream(inputPath, { fd, autoClose: false, start: PLAIN.length, end: stat.size - DIGEST_BYTES - 1 }),
        createWriteStream(plaintext, { flags: "wx", mode: 0o600 }));
      return { encrypted };
    }
    if (!password) throw new Error("This backup is encrypted. Enter its password.");
    if (stat.size < HEADER_BYTES + TAG_BYTES) throw new Error("This is not a supported encrypted workspace backup.");
    const header = Buffer.alloc(HEADER_BYTES);
    const tag = Buffer.alloc(TAG_BYTES);
    readSync(fd, header, 0, header.length, 0);
    readSync(fd, tag, 0, tag.length, stat.size - TAG_BYTES);
    key = await passwordKey(password, header.subarray(MAGIC.length, MAGIC.length + 16));
    const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(MAGIC.length + 16));
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    try {
      await pipeline(createReadStream(inputPath, { fd, autoClose: false, start: HEADER_BYTES, end: stat.size - TAG_BYTES - 1 }), decipher,
        createWriteStream(plaintext, { flags: "wx", mode: 0o600 }));
    } catch { throw new Error(DAMAGED); }
    return { encrypted };
  } finally { key?.fill(0); closeSync(fd); }
}
