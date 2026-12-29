import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { createBotHolds } from "./bot-holds.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "atomic-bot-holds-"));
  dirs.push(dataDir);
  const bots = [
    { id: "ada", name: "Ada", section: "Sales" },
    { id: "bo", name: "Bo", section: "Sales" },
    { id: "cy", name: "Cy", section: "Support" },
    { id: "di", name: "Di" },
  ];
  const changed = vi.fn();
  return { dataDir, bots, changed, make: () => createBotHolds({ dataDir, bots: () => bots, changed }) };
}

it("pauses one bot, or every bot in a team, and says which way it was paused", () => {
  const { make, changed } = setup();
  const holds = make();
  expect(holds.set("bot", "cy", true)).toEqual(["cy"]);
  expect(holds.set("team", " Sales ", true)).toEqual(["ada", "bo"]);
  expect(holds.heldBots()).toEqual(["ada", "bo", "cy"]);
  expect(holds.held("di")).toBe(false);
  expect(holds.text("cy")).toContain("Cy is paused, so");
  expect(holds.text("ada")).toContain("paused with the Sales team");
  expect(holds.text("di")).toBeUndefined();
  expect(holds.handoff("ada")).toContain("@Ada is paused by the person (its Sales team is paused)");
  expect(holds.handoff("di")).toBeUndefined();
  expect(changed).toHaveBeenCalledTimes(2);
});

it("keeps the pause across restarts, in a file only this user reads", () => {
  const { make, dataDir } = setup();
  make().set("team", "Support", true);
  expect(make().heldBots()).toEqual(["cy"]);
  if (process.platform !== "win32") expect(statSync(join(dataDir, "paused-bots.json")).mode & 0o777).toBe(0o600);
});

it("refuses to start as if nothing were paused when the file cannot be read", () => {
  const { make, dataDir } = setup();
  writeFileSync(join(dataDir, "paused-bots.json"), "{ broken");
  expect(make).toThrow();
});

it("resumes, follows a team's new name, and forgets what is gone", () => {
  const { make, bots } = setup();
  const holds = make();
  holds.set("bot", "di", true);
  holds.set("team", "Sales", true);
  expect(holds.set("team", "Sales", false)).toEqual([]);
  expect(holds.held("ada")).toBe(false);
  holds.set("team", "Sales", true);
  holds.rename("Sales", "Revenue");
  for (const bot of bots) if (bot.section === "Sales") bot.section = "Revenue";
  expect(holds.state().teams).toEqual(["Revenue"]);
  expect(holds.held("ada")).toBe(true);
  holds.forget("bot", "di");
  holds.forget("team", "Revenue");
  expect(holds.state()).toEqual({ bots: [], teams: [] });
});
