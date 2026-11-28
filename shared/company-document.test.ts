import { describe, expect, it } from "vitest";

import { companyDocumentVerdict, companyMessageVerdict, type CompanyContext } from "./company-document.ts";

const chibitek: CompanyContext = { orgNames: ["Chibitek"], orgDomains: ["example.invalid"], hipaa: false, workspaceDirs: ["/Users/erick/workspace/PAW"] };

describe("companyDocumentVerdict", () => {
  it("leaves an ordinary personal document alone", () => {
    expect(companyDocumentVerdict({ name: "grocery list.txt", path: "/Users/erick/Documents/grocery list.txt", text: "eggs, milk, rice" }, chibitek))
      .toEqual({ company: false, reasons: [] });
    expect(companyDocumentVerdict({ name: "vacation.jpg", path: "/Users/erick/Pictures/vacation.jpg" }, chibitek).company).toBe(false);
  });

  it("asks about files from company drives and shared folders", () => {
    expect(companyDocumentVerdict({ path: "/Users/erick/Library/CloudStorage/GoogleDrive-erick@example.invalid/Shared drives/Sales/Q4.xlsx" }, chibitek).reasons)
      .toEqual(expect.arrayContaining(["company_drive"]));
    expect(companyDocumentVerdict({ path: "/Users/erick/Library/CloudStorage/GoogleDrive-erick@example.invalid/My Drive/plan.docx" }, chibitek).reasons)
      .toContain("company_drive");
    expect(companyDocumentVerdict({ path: "C:\\Users\\erick\\OneDrive - Chibitek\\Board\\deck.pptx" }, chibitek).reasons).toContain("company_drive");
    expect(companyDocumentVerdict({ path: "\\\\fileserver\\finance\\budget.xlsx" }, chibitek).reasons).toContain("shared_folder");
    expect(companyDocumentVerdict({ path: "/Volumes/Company Share/policy.pdf" }, chibitek).reasons).toContain("shared_folder");
  });

  it("does not treat a personal Google Drive or OneDrive as a company drive", () => {
    expect(companyDocumentVerdict({ path: "/Users/erick/Library/CloudStorage/GoogleDrive-erick@gmail.com/My Drive/recipes.txt" }, chibitek).company).toBe(false);
    expect(companyDocumentVerdict({ path: "/Users/erick/Library/CloudStorage/OneDrive-Personal/photos/cat.png" }, chibitek).company).toBe(false);
  });

  it("asks about Mochii, Nexus and PAW items", () => {
    expect(companyDocumentVerdict({ origin: "mochii://task/123" }, chibitek).reasons).toContain("company_origin");
    expect(companyDocumentVerdict({ origin: "https://mochii.example.invalid/tasks?task=1" }, chibitek).reasons).toContain("company_origin");
    expect(companyDocumentVerdict({ path: "/Users/erick/workspace/PAW/clients/acme.md" }, chibitek).reasons).toEqual(expect.arrayContaining(["company_workspace", "client_file"]));
  });

  it("leaves the person's own PAW folder (me/personal) alone", () => {
    const own = { ...chibitek, privateDirs: ["/Users/erick/workspace/PAW/me/personal"] };
    expect(companyDocumentVerdict({ path: "/Users/erick/workspace/PAW/me/personal/journal.md", text: "my week" }, own).company).toBe(false);
  });

  it("reads the letterhead: company name, domain and confidentiality markings", () => {
    expect(companyDocumentVerdict({ text: "CHIBITEK, INC.\n123 Main St\nProposal for Acme" }, chibitek).reasons).toContain("company_name");
    expect(companyDocumentVerdict({ text: "Questions? Write to support@example.invalid" }, chibitek).reasons).toContain("company_domain");
    expect(companyDocumentVerdict({ text: "INTERNAL USE ONLY. Do not distribute." }, chibitek).reasons).toContain("confidential");
    expect(companyDocumentVerdict({ text: "Statement of Work between the parties" }, chibitek).reasons).toContain("client_file");
  });

  it("matches the company name as a whole word only", () => {
    const acme: CompanyContext = { orgNames: ["Acme"], orgDomains: [], hipaa: false };
    expect(companyDocumentVerdict({ text: "acmes and acmeology" }, acme).company).toBe(false);
    expect(companyDocumentVerdict({ text: "Prepared by Acme for the board" }, acme).company).toBe(true);
  });

  it("never treats free mail domains or generic names as the company", () => {
    const loose: CompanyContext = { orgNames: ["Company", "ab"], orgDomains: ["gmail.com"], hipaa: false };
    expect(companyDocumentVerdict({ text: "Email me at me@gmail.com about the company picnic" }, loose).company).toBe(false);
  });

  it("treats patient data as company data only in HIPAA mode", () => {
    const text = "Patient: J. Doe\nDOB: 1/2/1980\nMRN 12345";
    expect(companyDocumentVerdict({ text }, { ...chibitek, hipaa: false }).company).toBe(false);
    expect(companyDocumentVerdict({ text }, { ...chibitek, hipaa: true }).reasons).toEqual(["patient_data"]);
  });
});

describe("companyMessageVerdict", () => {
  it("flags the message when any attachment looks like a company document, and names it", () => {
    const verdict = companyMessageVerdict([
      { name: "cat.png", path: "/Users/erick/Pictures/cat.png" },
      { name: "Q4.xlsx", path: "/Users/erick/Library/CloudStorage/GoogleDrive-erick@example.invalid/Shared drives/Sales/Q4.xlsx" },
    ], chibitek);
    expect(verdict.company).toBe(true);
    expect(verdict.items).toEqual(["Q4.xlsx"]);
  });

  it("stays quiet for a message with nothing company-like", () => {
    expect(companyMessageVerdict([{ name: "notes.txt", text: "dinner ideas" }], chibitek)).toMatchObject({ company: false, items: [] });
  });
});
