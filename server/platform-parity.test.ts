// The terminal version is a release platform: every feature the iPhone app
// reaches must be in shared/platform-parity.ts, mapped to a chibi command.
// KNOWN_GAPS is a ratchet: it may only shrink as the commands land
// (docs/specs/terminal-platform/plan.md, Tasks 3 to 6), and a new app feature
// without a command fails here instead of drifting.
import { describe, expect, it } from "vitest";

import { iosRequests, SAMPLE_ID } from "../companion/test/ios-requests.ts";
import { PLATFORM_PARITY } from "../shared/platform-parity.ts";
import { COMMANDS } from "./cli.ts";

const KNOWN_GAPS = [
  "Bots: list, create, profile, organize",
  "Chat with a bot",
  "Rooms",
  "Tasks",
  "Ready for you review",
  "Models and engines",
  "Routines",
  "Search",
  "Personal AI Workspace",
  "Repositories",
  "Connected tools",
];

const tableRoutes = PLATFORM_PARITY.flatMap((row) => row.routes.map((route) => route.replaceAll(":id", SAMPLE_ID)));

describe("terminal parity", () => {
  it("covers every request the iPhone app makes, once", () => {
    const missing = iosRequests().filter((request) => !tableRoutes.includes(request));
    expect(missing, "add these to a feature in shared/platform-parity.ts").toEqual([]);
    expect(tableRoutes.length).toBe(new Set(tableRoutes).size);
  });

  it("lists no route the app no longer calls", () => {
    const requests = iosRequests();
    expect(tableRoutes.filter((route) => !requests.includes(route))).toEqual([]);
  });

  it("names only commands chibi has", () => {
    for (const row of PLATFORM_PARITY) {
      if (row.terminal) expect(COMMANDS, row.feature).toContain(row.terminal.split(" ")[1]);
    }
  });

  it("adds no new gap", () => {
    const gaps = PLATFORM_PARITY.filter((row) => !row.terminal && !row.notInTerminal).map((row) => row.feature);
    expect(gaps.filter((feature) => !KNOWN_GAPS.includes(feature)), "give the new feature a chibi command").toEqual([]);
    expect(KNOWN_GAPS.filter((feature) => !gaps.includes(feature)), "a gap closed: remove it from KNOWN_GAPS").toEqual([]);
  });
});
