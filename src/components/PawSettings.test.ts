import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import en from "@/locales/en.json";
import { screensFor, screenKey } from "@/lib/setup-wizard";
import { interviewHasAnswers } from "../../shared/paw";
import { PawSettings, pawStatusLines, type PawStatusView } from "./PawSettings";
import { AboutYouStep } from "./setup/steps/AboutYouStep";

vi.mock("@/state/store", () => ({
  api: vi.fn(() => new Promise(() => {})),
  useStore: () => ({
    state: { config: { paw: { enabled: true, exists: true, root: "/Users/dana/workspace/PAW", interviewed: false }, icm: { enabled: true, found: false, exists: false, path: "", defaultPath: "" } }, bots: [] },
    dispatch: vi.fn(),
  }),
}));

const status: PawStatusView = {
  enabled: true, root: "/Users/dana/workspace/PAW", exists: true, organization: "Chibitek", interviewed: true,
  departments: [{ id: "service-desk", name: "Service Desk", joined: true }, { id: "creative", name: "Creative", joined: false }],
  layers: { org: 12, departments: 4, me: 2 },
  lastSync: { at: 1_000_000, ok: true, message: "Synced.", source: "/seed" },
  syncSource: "/seed", stale: 2, pendingChanges: 1, filedChanges: 3, aboutMe: "# About me",
};

describe("a fresh install never shows the old ICM setup", () => {
  it("Settings shows PAW status with Edit about me, and no folder picker or ICM setup", () => {
    const markup = renderToStaticMarkup(createElement(PawSettings));
    expect(markup).toContain(en["settings.paw.title"]);
    expect(markup).toContain(en["settings.paw.editAboutMe"]);
    expect(markup).not.toContain("icm-folder");
    expect(markup).not.toContain("Set up your AI context");
    expect(markup).not.toContain("<input");
  });

  it("the old ICM setup strings and components are gone from the app", () => {
    expect(Object.keys(en).filter((key) => key.startsWith("settings.icm.") || key.startsWith("icmSetup."))).toEqual([]);
    const components = readdirSync(join(__dirname)).filter((file) => file.endsWith(".tsx"));
    expect(components).not.toContain("IcmSettings.tsx");
    for (const file of ["ChatView.tsx", "SettingsModal.tsx"]) {
      const source = readFileSync(join(__dirname, file), "utf8");
      expect(source).not.toMatch(/IcmSetupCard|IcmSettings|icm-setup/);
    }
  });

  it("the setup wizard asks the PAW interview right after first-run access on desktop", () => {
    const keys = screensFor({ picks: [], desktop: true }).map(screenKey);
    expect(keys.slice(0, 3)).toEqual(["welcome", "access", "about"]);
  });

  it("the interview asks role, department, company, goals and working style, with Chibitek's departments for staff", () => {
    const outside = renderToStaticMarkup(createElement(AboutYouStep, { answers: {}, chibitek: false, onChange: () => {} }));
    for (const key of ["setup.about.role", "setup.about.department", "setup.about.company", "setup.about.goals", "setup.about.style"] as const) {
      expect(outside).toContain(en[key]);
    }
    expect(outside).not.toContain("<select");
    const staff = renderToStaticMarkup(createElement(AboutYouStep, { answers: { department: "creative" }, chibitek: true, onChange: () => {} }));
    for (const name of ["Service Desk", "Development", "Back Office", "Creative", "Sales and Marketing"]) expect(staff).toContain(name);
    expect(staff).not.toContain(`id="paw-company"`);
    expect(interviewHasAnswers({})).toBe(false);
    expect(interviewHasAnswers({ goals: "x" })).toBe(true);
  });
});

describe("PAW status lines", () => {
  it("shows location, organization, department, layers, last sync, files to review and change requests", () => {
    const lines = pawStatusLines(status, 1_000_000 + 5 * 60_000);
    const text = Object.fromEntries(lines.map((line) => [line.label, line.value]));
    expect(text[en["settings.paw.location"]]).toBe("/Users/dana/workspace/PAW");
    expect(text[en["settings.paw.organization"]]).toBe("Chibitek");
    expect(text[en["settings.paw.departments"]]).toBe("Service Desk");
    expect(text[en["settings.paw.layers"]]).toBe("12 company, 4 department, 2 yours");
    expect(text[en["settings.paw.lastSynced"]]).toBe("5 min ago");
    expect(text[en["settings.paw.toReview"]]).toBe("2 file(s) not reviewed in 90 days");
    expect(text[en["settings.paw.changes"]]).toBe("1 waiting to send, 3 sent to Mochii");
  });

  it("credits ICM by Van Clief and McDermott and uses no emojis or em dashes in PAW copy", () => {
    expect(en["paw.about"]).toContain("Van Clief and McDermott");
    expect(en["settings.paw.title"]).toBe("PAW (Personal AI Workspace)");
    const copy = Object.entries(en).filter(([key]) => key.startsWith("settings.paw.") || key.startsWith("setup.about.") || key === "paw.about").map(([, value]) => value).join("\n");
    expect(copy).not.toMatch(/—|\p{Extended_Pictographic}/u);
  });
});
