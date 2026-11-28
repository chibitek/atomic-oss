// "Move into Chibi": content moves, Chibi's name and look never do.
import { describe, expect, it } from "vitest";

import { moveIntoChibi, movedInstructions, movedMemoryPath, MOVE_INTO_CHIBI_REFUSALS, type MoveIntoChibiDeps } from "./move-into-chibi.ts";

const chibi = { id: "chibi", name: "Chibi", builtin: "chibi", soul: "You are Chibi." };
const scout = { id: "scout", name: "Scout", title: "Researcher", soul: "You find sources." };

function deps(overrides: Partial<MoveIntoChibiDeps> = {}) {
  const calls: string[] = [];
  const value: MoveIntoChibiDeps = {
    bot: (id) => [chibi, scout].find((bot) => bot.id === id) ?? null,
    chibi: () => chibi,
    busy: () => false,
    setSoul: (id, soul) => calls.push(`soul:${id}:${soul.length}`),
    archive: (id) => calls.push(`archive:${id}`),
    memory: {
      files: () => [{ kind: "index", name: "MEMORY.md", path: "MEMORY.md" }, { kind: "topic", name: "clients.md", path: "memory/clients.md" }, { kind: "log", name: "2026-10-01.md", path: "memory/log/2026-10-01.md" }],
      read: (_id, path) => path === "memory/log/2026-10-01.md" ? "  " : `text of ${path}`,
      write: (id, path) => calls.push(`memory:${id}:${path}`),
    },
    skills: {
      list: () => [{ name: "cite", enabled: true }, { name: "shared", enabled: false }],
      has: (_id, name) => name === "shared",
      read: () => "---\nname: cite\n---\n",
      install: (id, name, _content, enabled) => (calls.push(`skill:${id}:${name}:${enabled}`), true),
    },
    routines: { ofBot: () => ["r1"], reassign: (id, to) => (calls.push(`routine:${id}:${to}`), true) },
    moveThreads: (from, to, project) => (calls.push(`threads:${from}:${to}:${project}`), 4),
    ...overrides,
  };
  return { value, calls };
}

describe("moveIntoChibi", () => {
  it("moves instructions, memory, skills, routines and conversations, then archives the bot", () => {
    const { value, calls } = deps();
    const outcome = moveIntoChibi("scout", value);
    expect(outcome).toEqual({ ok: true, result: { chibiId: "chibi", from: "Scout", instructions: true, memoryFiles: 2, skills: 1, routines: 1, threads: 4 } });
    expect(calls).toEqual([
      expect.stringMatching(/^soul:chibi:/),
      "memory:chibi:memory/from-scout.md",
      "memory:chibi:memory/from-scout-clients.md",
      "skill:chibi:cite:true",
      "routine:r1:chibi",
      "threads:scout:chibi:From Scout",
      "archive:scout",
    ]);
  });

  it("refuses Chibi itself, a missing bot, and a busy one, touching nothing", () => {
    const { value, calls } = deps({ busy: () => true });
    expect(moveIntoChibi("chibi", value)).toEqual({ ok: false, status: 400, error: MOVE_INTO_CHIBI_REFUSALS.self });
    expect(moveIntoChibi("nobody", value)).toEqual({ ok: false, status: 404, error: MOVE_INTO_CHIBI_REFUSALS.missing });
    expect(moveIntoChibi("scout", value)).toEqual({ ok: false, status: 409, error: MOVE_INTO_CHIBI_REFUSALS.busy });
    expect(calls).toEqual([]);
  });

  it("puts the old instructions under its name, once, and nothing of its look", () => {
    const once = movedInstructions("You are Chibi.", scout);
    expect(once).toBe("You are Chibi.\n\n## From Scout\n\nMoved into Chibi from bot scout.\n\nIts job: Researcher.\n\nYou find sources.");
    expect(movedInstructions(once, scout)).toBe(once);
    expect(movedMemoryPath("Scout & Co", "log", "2026-10-01.md")).toBe("memory/from-scout-co-log-2026-10-01.md");
  });
});
