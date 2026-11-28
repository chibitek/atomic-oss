// Every program Atomic ships on Windows must carry an Authenticode signature
// before it runs on someone's PC, where Smart App Control blocks unsigned ones.
// electron-builder signs Atomic.exe, app.asar.unpacked and the top-level
// extraResources, but not the copies win.extraResources makes. Most of those
// arrive signed by their publisher (cloudflared by Cloudflare, cua-driver by
// Cua AI) and are left as they are: cloudflared is checked against its pinned
// hash. Atomic's own cua-driver-background.exe (scripts/cua-windows-background.mjs)
// is derived from cua-driver.exe with the vendor signature removed, and shipped
// unsigned until 0.1.166's check caught it. This signs every unsigned .exe under
// resources with the build's Trusted Signing setup and fails if one stays unsigned.
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

/** Whether a PE image carries a certificate table (an Authenticode signature). */
export function hasAuthenticodeSignature(image) {
  if (!Buffer.isBuffer(image) || image.length < 64 || image.toString("latin1", 0, 2) !== "MZ") return false;
  const pe = image.readUInt32LE(0x3c);
  if (pe + 24 > image.length || image.toString("latin1", pe, pe + 4) !== "PE\0\0") return false;
  const optional = pe + 24;
  const magic = image.readUInt16LE(optional);
  if (magic !== 0x10b && magic !== 0x20b) return false;
  const directories = image.readUInt32LE(optional + (magic === 0x20b ? 108 : 92));
  const security = optional + (magic === 0x20b ? 112 : 96) + 4 * 8;
  if (directories <= 4 || security + 8 > image.length) return false;
  const start = image.readUInt32LE(security);
  const size = image.readUInt32LE(security + 4);
  return size > 8 && start > 0 && start + size <= image.length;
}

async function* executables(directory, skip) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!skip.has(file)) yield* executables(file, skip);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".exe")) {
      yield file;
    }
  }
}

/**
 * Sign each unsigned .exe under `resources` with `sign(file)` (the Windows
 * packager's signIf). app.asar.unpacked is left to electron-builder, which
 * signs it after this hook. Returns the files it signed.
 */
export async function signUnsignedWindowsResources(resources, sign) {
  const signed = [];
  for await (const file of executables(resources, new Set([path.join(resources, "app.asar.unpacked")]))) {
    if (hasAuthenticodeSignature(await readFile(file))) continue;
    await sign(file);
    if (!hasAuthenticodeSignature(await readFile(file))) {
      throw new Error(`Windows package would ship an unsigned program: ${file}`);
    }
    signed.push(file);
  }
  return signed;
}
