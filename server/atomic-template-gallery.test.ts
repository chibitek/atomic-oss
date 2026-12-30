import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  bundledTemplates,
  connectorStatus,
  loadGalleryTemplateManifest,
  loadTemplateGallery,
  templateGalleryConnections,
} from "./atomic-template-gallery.ts";

const originalLibrary = process.env.OMB_TEAM_LIBRARY_REPOSITORY;
beforeEach(() => { delete process.env.OMB_TEAM_LIBRARY_REPOSITORY; });
afterEach(() => {
  if (originalLibrary === undefined) delete process.env.OMB_TEAM_LIBRARY_REPOSITORY;
  else process.env.OMB_TEAM_LIBRARY_REPOSITORY = originalLibrary;
});

function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

const remoteTemplates = {
  format: "openmaus.catalog",
  version: 1,
  templates: [
    {
      slug: "email-inbox-manager",
      name: "Remote copy",
      tagline: "Should not replace the bundled template.",
      category: "Productivity",
      publisher: "community",
      kind: "starter",
      manifest: "email-inbox-manager.json",
    },
    {
      slug: "msp-weekly-report",
      name: "MSP weekly report",
      tagline: "Draft a weekly client report.",
      category: "MSP",
      publisher: "msp",
      kind: "team",
      manifest: "msp-weekly-report.json",
      tags: ["report"],
      connectors: [{ id: "microsoft-direct", required: false }],
    },
  ],
};

const remoteTeams = {
  format: "openmaus.catalog",
  version: 1,
  teams: [
    {
      slug: "engineering",
      name: "Engineering Team",
      summary: "Plan and ship software.",
      category: "Engineering",
      manifest: "teams/engineering/team.mausteam.json",
      readme: "teams/engineering/README.md",
      members: 1,
      skills: [],
      requires: { apps: [] },
    },
  ],
};

describe("templates gallery catalog (open-source edition)", () => {
  it("serves an empty bundled gallery without a configured library and fetches nothing", async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;
    const catalog = await loadTemplateGallery({ fetcher });
    expect(fetcher).not.toHaveBeenCalled();
    expect(catalog.teams).toEqual([]);
    expect(catalog.templates).toEqual([]);
  });

  it("reports connector status", () => {
    const connections = templateGalleryConnections(
      { biggie: { enabled: true }, other: { enabled: false } },
      [{ provider: "google", status: "ok" }, { provider: "microsoft", status: "reauth" }],
    );
    expect(connectorStatus("biggie", connections)).toBe("connected");
    expect(connectorStatus("google-direct", connections)).toBe("connected");
    expect(connectorStatus("microsoft-direct", connections)).toBe("not-connected");
    expect(connectorStatus("something-else", {})).toBe("unknown");
  });

  it("serves a configured remote templates catalog", async () => {
    process.env.OMB_TEAM_LIBRARY_REPOSITORY = "https://github.com/acme/templates";
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target === "https://raw.githubusercontent.com/acme/templates/main/catalog.json") return response(remoteTemplates);
      return response({}, 404);
    }) as unknown as typeof fetch;
    const catalog = await loadTemplateGallery({ fetcher });
    expect(catalog.repositoryUrl).toBe("https://github.com/acme/templates");
    expect(catalog.templates.map((template) => [template.slug, template.source, template.publisher]).sort()).toEqual([
      ["email-inbox-manager", "remote", "community"],
      ["msp-weekly-report", "remote", "msp"],
    ]);
  });

  it("serves a configured community team library", async () => {
    process.env.OMB_TEAM_LIBRARY_REPOSITORY = "https://github.com/acme/teams";
    const fetcher = vi.fn(async (url: string | URL | Request) =>
      String(url).endsWith("/catalog.json") ? response(remoteTeams) : response({}, 404),
    ) as unknown as typeof fetch;
    const catalog = await loadTemplateGallery({ fetcher });
    expect(catalog.teams.map((team) => team.slug)).toEqual(["engineering"]);
    expect(catalog.templates).toEqual([]);
  });

  it("reports when the remote catalog fails", async () => {
    process.env.OMB_TEAM_LIBRARY_REPOSITORY = "https://github.com/acme/templates";
    const fetcher = vi.fn(async () => response({}, 500)) as unknown as typeof fetch;
    const catalog = await loadTemplateGallery({ fetcher });
    expect(catalog.templates).toEqual([]);
    expect(catalog.remoteError).toMatch(/500/);
  });

  it("has no bundled manifest to preview", async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;
    expect(await loadGalleryTemplateManifest("email-inbox-manager", fetcher)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
    expect(bundledTemplates().manifests.size).toBe(0);
  });
});
