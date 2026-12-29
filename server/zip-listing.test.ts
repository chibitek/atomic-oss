import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatZipListing, readZipListing, withZipListings } from "./zip-listing.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true }); });
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), "omb-zip-listing-")); dirs.push(dir); return dir; };

/** A stored (uncompressed) zip, optionally with ZIP64 end records. The
 * listing reads only the central directory, so CRCs are left at zero. */
function zip(files: Array<{ name: string; data?: Buffer }>, { zip64 = false } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const data = file.data ?? Buffer.alloc(0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const tail: Buffer[] = [];
  if (zip64) {
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeBigUInt64LE(BigInt(files.length), 24);
    record.writeBigUInt64LE(BigInt(files.length), 32);
    record.writeBigUInt64LE(BigInt(directory.length), 40);
    record.writeBigUInt64LE(BigInt(offset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(offset + directory.length), 8);
    locator.writeUInt32LE(1, 16);
    tail.push(record, locator);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(zip64 ? 0xffff : files.length, 8);
  end.writeUInt16LE(zip64 ? 0xffff : files.length, 10);
  end.writeUInt32LE(zip64 ? 0xffffffff : directory.length, 12);
  end.writeUInt32LE(zip64 ? 0xffffffff : offset, 16);
  return Buffer.concat([...locals, directory, ...tail, end]);
}

describe("readZipListing", () => {
  it("lists names, sizes and directories from the central directory", async () => {
    const path = join(scratch(), "report.zip");
    writeFileSync(path, zip([{ name: "docs/" }, { name: "docs/a.txt", data: Buffer.alloc(2048) }, { name: "b.csv", data: Buffer.from("x,y\n") }]));
    expect(await readZipListing(path)).toEqual({
      count: 3,
      totalBytes: 2052,
      entries: [
        { name: "docs/", size: 0, directory: true },
        { name: "docs/a.txt", size: 2048, directory: false },
        { name: "b.csv", size: 4, directory: false },
      ],
    });
  });

  it("counts every entry but names at most the cap", async () => {
    const path = join(scratch(), "many.zip");
    writeFileSync(path, zip(Array.from({ length: 250 }, (_, i) => ({ name: `f${i}.txt`, data: Buffer.alloc(10) }))));
    const listing = (await readZipListing(path))!;
    expect(listing.count).toBe(250);
    expect(listing.totalBytes).toBe(2500);
    expect(listing.entries).toHaveLength(100);
    expect(formatZipListing(listing)).toContain('<zip-contents entries="250" uncompressed="2.4 KB" shown="100">');
    expect(formatZipListing(listing)).toContain("… 150 more entries not listed");
  });

  it("reads ZIP64 end records", async () => {
    const path = join(scratch(), "big.zip");
    writeFileSync(path, zip([{ name: "one.bin", data: Buffer.alloc(5) }], { zip64: true }));
    expect(await readZipListing(path)).toMatchObject({ count: 1, totalBytes: 5 });
  });

  it("answers null for a file that is not a zip, or is missing", async () => {
    const dir = scratch();
    writeFileSync(join(dir, "fake.zip"), "not a zip at all, just text that is long enough");
    expect(await readZipListing(join(dir, "fake.zip"))).toBeNull();
    expect(await readZipListing(join(dir, "missing.zip"))).toBeNull();
  });
});

describe("withZipListings", () => {
  it("adds the listing after a standalone attached .zip tag and leaves other text alone", async () => {
    const dir = scratch();
    // Windows forbids < and > in file names; & still exercises the unescaping there.
    const path = join(dir, process.platform === "win32" ? "Q3 & draft.zip" : "Q3 <draft> & co.zip");
    writeFileSync(path, zip([{ name: "notes/<b>&.md", data: Buffer.alloc(3) }]));
    const tagPath = path.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    const text = `open this\n\n<attached-file path="${tagPath}" name="Q3.zip" />`;
    expect(await withZipListings(text)).toBe(`${text}\n<zip-contents entries="1" uncompressed="3 B">\nnotes/&lt;b&gt;&amp;.md (3 B)\n</zip-contents>`);
  });

  it("ignores tags quoted in code, relative paths, other file types and unreadable archives", async () => {
    const dir = scratch();
    const path = join(dir, "a.zip");
    writeFileSync(path, zip([{ name: "x" }]));
    const inCode = `\`\`\`\n<attached-file path="${path}" name="a.zip" />\n\`\`\``;
    const relative = '<attached-file path="a.zip" name="a.zip" />';
    const pdf = `<attached-file path="${join(dir, "a.pdf")}" name="a.pdf" />`;
    const missing = `<attached-file path="${join(dir, "gone.zip")}" name="gone.zip" />`;
    for (const text of [inCode, relative, pdf, missing, "plain text"]) expect(await withZipListings(text)).toBe(text);
  });
});
