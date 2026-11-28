// "Move into Chibi": a bot the person used as their go-to (their old Primary
// Bot) moves into Chibi, Atomic's only Primary Bot (shared/primary-bot.ts).
// Its instructions, memory, skills, routines and conversations move; its
// name, avatar and colour do not. Chibi's name and look are fixed in code
// (shared/chief-of-staff.ts) and nothing here touches them: the old name
// survives only as the heading its instructions sit under. The source bot is
// archived, never deleted, so nothing is lost if the person wants it back.
//
// The Grok Bot importer does the same for Grok Bot's Primary Bot
// (server/harness-import/apply.ts, mergedPrimaryOf).
export const MOVE_INTO_CHIBI_REFUSALS = {
  missing: "No such bot.",
  noChibi: "This workspace has no Chibi to move into.",
  self: "Chibi cannot move into itself.",
  busy: "That bot is working right now. Wait for it to finish, then move it.",
} as const;

/** Marks the instructions a bot brought into Chibi, so a repeat move adds nothing twice. */
export const movedMarker = (botId: string) => `Moved into Chibi from bot ${botId}.`;

export interface MovableBot {
  id: string;
  name: string;
  title?: string;
  description?: string;
  soul?: string;
}

/** Chibi's instructions with the moved bot's appended under "From <name>".
 * Unchanged when that bot's instructions are already there. */
export function movedInstructions(chibiSoul: string, from: MovableBot): string {
  const marker = movedMarker(from.id);
  if (chibiSoul.includes(marker)) return chibiSoul;
  const name = from.name.replace(/\s+/g, " ").trim() || "another bot";
  const lines = [
    `## From ${name}`,
    marker,
    from.title?.trim() ? `Its job: ${from.title.trim()}.` : "",
    from.description?.trim() ?? "",
    from.soul?.trim() ?? "",
  ].filter(Boolean);
  return `${chibiSoul.trimEnd()}${chibiSoul.trim() ? "\n\n" : ""}${lines.join("\n\n")}`;
}

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "bot";

/** Where one of the moved bot's memory files lands in Chibi's memory: a
 * topic file named after where it came from, so it never overwrites
 * Chibi's own notes. `kind` is the index (MEMORY.md), a topic or a log. */
export function movedMemoryPath(fromName: string, kind: "index" | "topic" | "log", name: string): string {
  const base = `from-${slug(fromName)}`;
  const stem = name.replace(/\.md$/i, "");
  const file = kind === "index" ? `${base}.md` : kind === "log" ? `${base}-log-${stem}.md` : `${base}-${stem}.md`;
  return `memory/${file.slice(0, 200 - 3).replace(/\.md$/, "")}.md`;
}

export interface MoveResult {
  chibiId: string;
  from: string;
  instructions: boolean;
  memoryFiles: number;
  skills: number;
  routines: number;
  threads: number;
}

export interface MoveIntoChibiDeps {
  bot(id: string): (MovableBot & { builtin?: string; hidden?: boolean }) | null;
  chibi(): MovableBot | undefined;
  busy(botId: string): boolean;
  /** Only `soul` on Chibi, only `hidden` on the source: no identity field. */
  setSoul(botId: string, soul: string): void;
  archive(botId: string): void;
  memory: {
    files(botId: string): Array<{ kind: "index" | "topic" | "log"; name: string; path: string }>;
    read(botId: string, path: string): string;
    write(botId: string, path: string, text: string): void;
  };
  skills: {
    list(botId: string): Array<{ name: string; enabled: boolean }>;
    has(botId: string, name: string): boolean;
    read(botId: string, name: string): string | null;
    /** Install on Chibi, switched on only when it was on before; false when refused. */
    install(botId: string, name: string, content: string, enabled: boolean, source: string): boolean;
  };
  routines: {
    ofBot(botId: string): string[];
    reassign(routineId: string, toBotId: string): boolean;
  };
  /** Move the source's conversations into a project on Chibi named for it. */
  moveThreads(fromId: string, toId: string, projectName: string): number;
}

export type MoveOutcome = { ok: true; result: MoveResult } | { ok: false; status: number; error: string };

export function moveIntoChibi(botId: string, deps: MoveIntoChibiDeps): MoveOutcome {
  const from = deps.bot(botId);
  if (!from) return { ok: false, status: 404, error: MOVE_INTO_CHIBI_REFUSALS.missing };
  const chibi = deps.chibi();
  if (!chibi) return { ok: false, status: 409, error: MOVE_INTO_CHIBI_REFUSALS.noChibi };
  if (from.id === chibi.id || from.builtin === "chibi") return { ok: false, status: 400, error: MOVE_INTO_CHIBI_REFUSALS.self };
  if (deps.busy(from.id)) return { ok: false, status: 409, error: MOVE_INTO_CHIBI_REFUSALS.busy };

  const result: MoveResult = { chibiId: chibi.id, from: from.name, instructions: false, memoryFiles: 0, skills: 0, routines: 0, threads: 0 };
  const before = chibi.soul ?? "";
  const soul = movedInstructions(before, from);
  if (soul !== before) {
    deps.setSoul(chibi.id, soul);
    result.instructions = true;
  }
  for (const file of deps.memory.files(from.id)) {
    const text = deps.memory.read(from.id, file.path);
    if (!text.trim()) continue;
    deps.memory.write(chibi.id, movedMemoryPath(from.name, file.kind, file.name), text);
    result.memoryFiles += 1;
  }
  for (const skill of deps.skills.list(from.id)) {
    if (deps.skills.has(chibi.id, skill.name)) continue;
    const content = deps.skills.read(from.id, skill.name);
    if (content && deps.skills.install(chibi.id, skill.name, content, skill.enabled, `moved from ${from.name}`)) result.skills += 1;
  }
  for (const routineId of deps.routines.ofBot(from.id)) {
    if (deps.routines.reassign(routineId, chibi.id)) result.routines += 1;
  }
  result.threads = deps.moveThreads(from.id, chibi.id, `From ${from.name}`.slice(0, 80));
  deps.archive(from.id);
  return { ok: true, result };
}
