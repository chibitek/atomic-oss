import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

import {
  categoryChips,
  filterGallery,
  publisherLabel,
  templatePreviewDetails,
  updateNote,
  type GalleryTemplate,
} from "./template-gallery";

const base: GalleryTemplate = {
  slug: "x",
  name: "X",
  tagline: "Does x.",
  category: "Productivity",
  featured: false,
  publisher: "community",
  kind: "starter",
  tags: [],
  connectors: [],
  source: "bundled",
  installed: false,
};

const email: GalleryTemplate = {
  ...base,
  slug: "email-inbox-manager",
  name: "Email Inbox Manager",
  tagline: "Sort mail into Needs You, Waiting and Archive.",
  featured: true,
  publisher: "chibitek",
  tags: ["email", "follow-ups"],
  release: "1.0.0",
  connectors: [{ id: "biggie", label: "Biggie", reason: "Mail through Biggie.", required: true, status: "not-connected" }],
};

const report: GalleryTemplate = { ...base, slug: "weekly-report", name: "Weekly report", tagline: "Draft the report.", category: "MSP", tags: ["clients"], featured: true };
const blog: GalleryTemplate = { ...base, slug: "blog", name: "Blog helper", tagline: "Outline posts.", category: "Content", tags: ["writing"] };

describe("templates gallery helpers", () => {
  it("puts the featured Email Inbox Manager first", () => {
    expect(filterGallery([blog, report, email], {}).map((template) => template.slug)).toEqual([
      "email-inbox-manager",
      "weekly-report",
      "blog",
    ]);
  });

  it("filters by category chip", () => {
    expect(filterGallery([email, report, blog], { category: "MSP" }).map((template) => template.slug)).toEqual(["weekly-report"]);
    expect(categoryChips([email, report, blog]).map((chip) => chip.category)).toEqual(["All", "Productivity", "MSP", "Content"]);
  });

  it("searches name, tagline and tags", () => {
    expect(filterGallery([email, report, blog], { search: "inbox" }).map((t) => t.slug)).toEqual(["email-inbox-manager"]);
    expect(filterGallery([email, report, blog], { search: "waiting" }).map((t) => t.slug)).toEqual(["email-inbox-manager"]);
    expect(filterGallery([email, report, blog], { search: "follow-ups" }).map((t) => t.slug)).toEqual(["email-inbox-manager"]);
    expect(filterGallery([email, report, blog], { search: "writing" }).map((t) => t.slug)).toEqual(["blog"]);
    expect(filterGallery([email, report, blog], { search: "nothing here" })).toEqual([]);
  });

  it("never shows a chip count above 10+", () => {
    const many = Array.from({ length: 14 }, (_, index) => ({ ...base, slug: `t-${index}` }));
    const chips = categoryChips([...many, report]);
    expect(chips[0]).toMatchObject({ category: "All", label: "10+" });
    expect(chips.find((chip) => chip.category === "Productivity")?.label).toBe("10+");
    expect(chips.find((chip) => chip.category === "MSP")?.label).toBe("1");
  });

  it("labels publishers", () => {
    expect(["chibitek", "msp", "community"].map(publisherLabel)).toEqual(["Chibitek", "MSP", "Community"]);
  });

  it("reads can / never does and connector reasons from a template manifest", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../server/testing/oss-template-fixture.json", import.meta.url), "utf8"));
    const details = templatePreviewDetails(manifest, [email]);
    expect(details?.capabilities?.can).toContain("Creates drafts");
    expect(details?.capabilities?.never).toEqual(["Never sends without your approval", "Never deletes mail"]);
    expect(details?.connectors.map((connector) => [connector.id, connector.required, connector.status])).toEqual([
            ["google-direct", true, "unknown"],
      ["microsoft-direct", false, "unknown"],
    ]);
    expect(details?.connectors[0]?.reason).toMatch(/Read mail/);
    expect(templatePreviewDetails({ format: "openmaus.team", team: {} }, [])).toBeNull();
  });

  it("notes a newer release only when the installed one differs", () => {
    expect(updateNote({ ...email, installed: true, installedRelease: "0.9.0" }, "1.0.0")).toBe("Installed 0.9.0 · this release 1.0.0");
    expect(updateNote({ ...email, installed: true, installedRelease: "1.0.0" }, "1.0.0")).toBe("");
    expect(updateNote(email, "1.0.0")).toBe("");
  });
});
