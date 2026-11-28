import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasAuthenticodeSignature, signUnsignedWindowsResources } from "./sign-windows-resources.mjs";

const OPTIONAL = 0x40 + 24;
const SECURITY = OPTIONAL + 112 + 4 * 8;

/** A minimal PE32+ image, with a trailing certificate table when `signed`. */
function image(signed) {
  const body = Buffer.alloc(0x200);
  body.write("MZ", 0, "latin1");
  body.writeUInt32LE(0x40, 0x3c);
  body.write("PE\0\0", 0x40, "latin1");
  body.writeUInt16LE(0x20b, OPTIONAL);
  body.writeUInt32LE(16, OPTIONAL + 108);
  if (!signed) return body;
  const signedImage = Buffer.concat([body, Buffer.alloc(0x40, 1)]);
  signedImage.writeUInt32LE(body.length, SECURITY);
  signedImage.writeUInt32LE(0x40, SECURITY + 4);
  return signedImage;
}

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "atomic-win-resources-"));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return root;
}

const fakeSign = (calls) => async (file) => {
  calls.push(path.basename(file));
  fs.writeFileSync(file, image(true));
};

describe("Windows resources are all signed", () => {
  it("reads whether a PE carries a certificate table", () => {
    expect(hasAuthenticodeSignature(image(true))).toBe(true);
    expect(hasAuthenticodeSignature(image(false))).toBe(false);
    expect(hasAuthenticodeSignature(Buffer.from("not a program"))).toBe(false);
  });

  it("signs only the unsigned programs and leaves vendor-signed ones as they are", async () => {
    const root = tree({
      "cua-driver.exe": image(true),
      "cua-driver-background.exe": image(false),
      "cloudflared/cloudflared.exe": image(true),
      "licenses/readme.txt": "text",
      "app.asar.unpacked/node_modules/x/helper.exe": image(false),
    });
    const calls = [];
    const signed = await signUnsignedWindowsResources(root, fakeSign(calls));
    expect(calls).toEqual(["cua-driver-background.exe"]);
    expect(signed).toEqual([path.join(root, "cua-driver-background.exe")]);
  });

  it("fails the package when a program is still unsigned", async () => {
    const root = tree({ "cua-driver-background.exe": image(false) });
    await expect(signUnsignedWindowsResources(root, async () => false)).rejects.toThrow(/unsigned program/);
  });
});
