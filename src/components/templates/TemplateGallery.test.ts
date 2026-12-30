import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { GalleryTemplate } from "@/lib/template-gallery";
import { TemplateGallery } from "./TemplateGallery";
import { TemplatePreviewDetails } from "./TemplatePreviewDetails";

const email: GalleryTemplate = {
  slug: "email-inbox-manager",
  name: "Email Inbox Manager",
  tagline: "Sort mail into Needs You, Waiting and Archive.",
  category: "Productivity",
  setupMinutes: 5,
  featured: true,
  publisher: "chibitek",
  kind: "starter",
  tags: ["email"],
  connectors: [
    { id: "biggie", label: "Biggie", reason: "Mail through Biggie.", required: true, status: "connected" },
    { id: "google-direct", label: "Google account", reason: "Fallback.", required: false, status: "unknown" },
  ],
  capabilities: { can: ["Reads mail", "Creates drafts"], never: ["Never sends without your approval", "Never deletes mail"] },
  source: "bundled",
  installed: true,
};

const others: GalleryTemplate[] = Array.from({ length: 12 }, (_, index) => ({
  ...email,
  slug: `other-${index}`,
  name: `Other ${index}`,
  featured: false,
  installed: false,
  publisher: "community",
}));

const noop = () => {};

function gallery(templates: GalleryTemplate[], category = "All", search = "") {
  return renderToStaticMarkup(createElement(TemplateGallery, {
    templates,
    communityTeams: [],
    category,
    onCategory: noop,
    search,
    loading: false,
    error: "",
    onRetry: noop,
    busySlug: null,
    onOpenTemplate: noop,
    onOpenTeam: noop,
  }));
}

describe("TemplateGallery", () => {
  it("shows the featured card, publisher, setup time, connectors and a quiet Installed label", () => {
    const html = gallery([others[0]!, email]);
    expect(html.indexOf("Email Inbox Manager")).toBeLessThan(html.indexOf("Other 0"));
    expect(html).toContain("Featured");
    expect(html).toContain("Chibitek");
    expect(html).toContain("~5 min setup");
    expect(html).toContain("Biggie");
    expect(html).toContain("Google");
    expect(html).toContain("Installed");
  });

  it("caps category chip counts at 10+", () => {
    const html = gallery([email, ...others]);
    expect(html).toContain("10+");
    expect(html).not.toMatch(/>\s*1[1-9]\s*</);
  });

  it("filters by search", () => {
    const html = gallery([email, ...others], "All", "inbox manager");
    expect(html).toContain("Email Inbox Manager");
    expect(html).not.toContain("Other 3");
  });
});

describe("TemplatePreviewDetails", () => {
  const manifest = {
    format: "openmaus.package",
    package: {
      id: "email-inbox-manager",
      release: "1.0.0",
      requirements: { apps: [{ slug: "biggie", label: "Biggie", reason: "Mail and calendar through Biggie." }] },
    },
    template: {
      capabilities: { can: ["Reads mail", "Creates drafts"], never: ["Never sends without your approval", "Never deletes mail"] },
      connectors: [{ id: "biggie", required: true }],
    },
  };

  it("renders what gets added, can / never does, and connector status", () => {
    const html = renderToStaticMarkup(createElement(TemplatePreviewDetails, {
      manifest,
      catalog: [email],
      added: { bots: 1, skills: 3, playbooks: 0, routines: 3 },
    }));
    expect(html).toContain("What gets added");
    expect(html).toContain("disabled on import");
    expect(html).toContain("paused");
    expect(html).toContain("Can / never does");
    expect(html).toContain("Never sends without your approval");
    expect(html).toContain("Never deletes mail");
    expect(html).toContain("What it needs");
    expect(html).toContain("Mail and calendar through Biggie.");
    expect(html).toContain("Connected");
  });

  it("renders nothing for a plain team", () => {
    const html = renderToStaticMarkup(createElement(TemplatePreviewDetails, {
      manifest: { format: "openmaus.team" },
      catalog: [],
      added: { bots: 1, skills: 0, playbooks: 0, routines: 0 },
    }));
    expect(html).toBe("");
  });
});
