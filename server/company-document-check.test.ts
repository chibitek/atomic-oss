import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { companyCheck, companyContext, parseCompanyCheck, readAttachmentStart } from "./company-document-check.ts";

const dirs: string[] = [];
const dir = () => {
  const path = mkdtempSync(join(tmpdir(), "omb-company-check-"));
  dirs.push(path);
  return path;
};
afterEach(() => { for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true }); });

const context = companyContext({
  orgNames: ["Chibitek", null, ""],
  emails: ["erick@example.invalid"],
  domains: [null],
  hipaa: false,
});

describe("the Private Bot's company-document check", () => {
  it("builds the organization's names and domains from what the computer knows", () => {
    expect(context).toMatchObject({ orgNames: ["Chibitek"], orgDomains: ["example.invalid"], hipaa: false });
  });

  it("reads the start of a stored attachment, and never a file outside the attachment folder", () => {
    const root = dir();
    const attachments = join(root, "attachments");
    mkdirSync(attachments);
    writeFileSync(join(attachments, "memo.txt"), "CHIBITEK INTERNAL USE ONLY");
    writeFileSync(join(root, "secret.txt"), "outside");
    expect(readAttachmentStart(attachments, join(attachments, "memo.txt"))).toContain("INTERNAL USE ONLY");
    expect(readAttachmentStart(attachments, join(root, "secret.txt"))).toBe("");
    expect(readAttachmentStart(attachments, join(attachments, "..", "secret.txt"))).toBe("");
  });

  it("asks about a stored company memo and names it; stays quiet for a personal note", () => {
    const root = dir();
    const attachments = join(root, "attachments");
    mkdirSync(attachments);
    writeFileSync(join(attachments, "memo.txt"), "From the desk of Chibitek. Internal use only.");
    writeFileSync(join(attachments, "list.txt"), "milk, eggs, coffee");
    expect(companyCheck([{ name: "memo.txt", path: join(attachments, "memo.txt") }], context, attachments))
      .toMatchObject({ company: true, items: ["memo.txt"], reasons: expect.arrayContaining(["confidential", "company_name"]) });
    expect(companyCheck([{ name: "list.txt", path: join(attachments, "list.txt") }], context, attachments)).toMatchObject({ company: false });
  });

  it("uses where the file was before it was attached", () => {
    const attachments = dir();
    const verdict = companyCheck([{ name: "Q4.xlsx", path: join(attachments, "x.xlsx"), sourcePath: "/Users/e/Library/CloudStorage/GoogleDrive-erick@example.invalid/Shared drives/Sales/Q4.xlsx" }], context, attachments);
    expect(verdict).toMatchObject({ company: true, reasons: ["company_drive"] });
  });

  it("accepts only a bounded list of string fields", () => {
    expect(parseCompanyCheck(null)).toBeNull();
    expect(parseCompanyCheck({ items: "nope" })).toBeNull();
    expect(parseCompanyCheck({ items: [{ name: "a", path: 3, text: "t" }, "x", {}] })).toEqual([{ name: "a", text: "t" }]);
    expect(parseCompanyCheck({ items: Array.from({ length: 50 }, () => ({ name: "n" })) })).toHaveLength(20);
  });
});
