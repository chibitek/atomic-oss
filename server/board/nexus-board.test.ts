import { describe, expect, it } from "vitest";

import { BOARD_FOLDER_ID, boardEntriesFromFiles, boardEntriesFromMemories, boardPathOf, dedupeBoardEntries, readBoardFromNexus, type BoardNexusReader } from "./nexus-board.ts";

const FOLDER = `board:folder:${BOARD_FOLDER_ID}`;
const row = (id: string, path: string, created = "2026-10-13T05:00:00Z", tags: string[] = ["board", `board:path:${path}`]) =>
  ({ id, title: `Board of Advisors/${path}`, tags, created_at: created });

describe("board Nexus adapter", () => {
  it("joins the folder by tag, not folder id, and reads the path from tag or title", () => {
    expect(boardPathOf(row("a", "seats/steve-jobs/persona.md"))).toBe("seats/steve-jobs/persona.md");
    // folder tag only, path only in the title
    expect(boardPathOf({ title: "Board of Advisors/seats/dan-martell/persona.md", tags: [FOLDER] })).toBe("seats/dan-martell/persona.md");
    // roster title without a path tag
    expect(boardPathOf({ title: "Board of Advisors: roster", tags: ["board", FOLDER] })).toBe("_board/roster.md");
    // not a board entry, even with a board-looking title or a folder_id field
    expect(boardPathOf({ title: "Board of Advisors/seats/x/persona.md", tags: ["other"], folder_id: BOARD_FOLDER_ID })).toBeNull();
    expect(boardPathOf(row("c", "../etc/passwd"))).toBeNull();
  });

  it("dedupes by path across files and memories, newest wins (duplicate rosters collapse)", () => {
    const entries = dedupeBoardEntries([
      ...boardEntriesFromFiles({ files: [
        row("old", "seats/steve-jobs/persona.md"),
        { id: "r1", title: "Board of Advisors: roster", tags: ["board", FOLDER], created_at: "2026-10-13T05:06:59Z" },
        { id: "r2", title: "Board of Advisors: roster", tags: ["board", FOLDER, "board:lock"], created_at: "2026-10-14T15:40:42Z" },
      ] }),
      ...boardEntriesFromMemories({ results: [
        { memory: { id: "m1", title: "Board of Advisors/seats/steve-jobs/persona.md", tags: ["board", FOLDER, "board:path:seats/steve-jobs/persona.md"], content: "new", created_at: "2026-10-14T23:29:42.971151+00:00" }, similarity: 0.4 },
        { memory: { id: "m2", title: "Board verdict: something", tags: ["board"], content: "x", created_at: "2026-10-14T00:00:00Z" } },
      ] }),
    ]);
    expect(entries.map((e) => [e.path, e.id]).sort()).toEqual([["_board/roster.md", "r2"], ["seats/steve-jobs/persona.md", "m1"]]);
    expect(entries.find((e) => e.id === "m1")!.text).toBe("new");
  });

  it("reads seats with skills and decisions from memories, opens files only when needed", async () => {
    const opened: string[] = [];
    const decision = "## Question\nShip it?\n\n## Score\nWeighted = 6 / 1 = **6.27**. Spread 3.\n\n## Verdict: GO WITH CONDITIONS\n";
    const client: BoardNexusReader = {
      call: async (tool, args) => {
        if (tool !== "files_get") expect(args).toMatchObject({ scope: "work" });
        if (tool === "files_list") {
          return args.query === "board:path"
            ? { files: [row("p-old", "seats/steve-jobs/persona.md"), row("h", "seats/steve-jobs/_hot.md"), row("v", "seats/steve-jobs/voice.md"), row("s", "seats/steve-jobs/sources.md")] }
            : { files: [] };
        }
        if (tool === "memory_search") {
          expect(args.tags).toEqual(["board"]);
          return { results: [
            { memory: { id: "p-new", title: "Board of Advisors/seats/steve-jobs/persona.md", tags: ["board", "board:path:seats/steve-jobs/persona.md"], content: "# Seat: Steve Jobs (advisor persona)\nPillar: Product\nSkills: board-seat, quote-check\n", created_at: "2026-10-14T23:00:00Z" } },
            { memory: { id: "d1", title: "Board of Advisors/decisions/2026-10-13-client-board.md", tags: ["board", "board:path:decisions/2026-10-13-client-board.md"], content: decision, created_at: "2026-10-14T23:00:00Z" } },
            { memory: { id: "d0", title: "Board of Advisors/decisions/DECISION-LOG.md", tags: ["board", "board:path:decisions/DECISION-LOG.md"], content: "# log", created_at: "2026-10-14T23:00:00Z" } },
          ] };
        }
        opened.push(String(args.id));
        if (args.id === "s") throw new Error("offline");
        return { file: { id: String(args.id) }, text: "Built from 3 talks.\n" };
      },
    };
    const snap = await readBoardFromNexus(client, () => new Date("2026-10-14T23:30:00Z"));
    expect(opened.sort()).toEqual(["h", "s"]);
    expect(snap.seats[0]).toMatchObject({ name: "Steve Jobs", skills: ["board-seat", "quote-check"], corpus: "Built from 3 talks." });
    expect(snap.decisions.map((d) => [d.slug, d.score, d.verdict])).toEqual([["client-board", 6.27, "GO WITH CONDITIONS"]]);
    expect(snap.missing).toContain("seats/steve-jobs/sources.md");
  });

  it("still answers when one source fails, and throws when all do", async () => {
    const half: BoardNexusReader = { call: async (tool) => { if (tool === "memory_search") throw new Error("down"); return { files: [] }; } };
    await expect(readBoardFromNexus(half)).resolves.toMatchObject({ seats: [] });
    const none: BoardNexusReader = { call: async () => { throw new Error("offline"); } };
    await expect(readBoardFromNexus(none)).rejects.toThrow("offline");
  });
});
