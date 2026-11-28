// The composer's slash commands, like Claude Code's: typing "/" at the start
// of the message, or the "/" button, opens them. Pure, for the webview and tests.

export type SlashId = "new" | "bot" | "clear" | "atomic";

export interface SlashCommand {
  id: SlashId;
  name: string;
  detail: string;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { id: "new", name: "/new", detail: "Start a new chat" },
  { id: "bot", name: "/bot", detail: "Switch bot" },
  { id: "clear", name: "/clear", detail: "Start fresh with the same bot" },
  { id: "atomic", name: "/atomic", detail: "Open Atomic" },
];

/** The word being typed when the composer holds only "/word" (no space yet); otherwise undefined. */
export function slashQuery(text: string): string | undefined {
  const match = /^\/([a-z]*)$/i.exec(text);
  return match ? match[1]!.toLowerCase() : undefined;
}

/** Commands whose name starts with the query, then (from two letters on) those with a description word that does. */
export function filterSlash(query: string, commands: readonly SlashCommand[] = SLASH_COMMANDS): SlashCommand[] {
  const q = query.trim().replace(/^\//, "").toLowerCase();
  if (!q) return [...commands];
  const byName = commands.filter((command) => command.name.slice(1).startsWith(q));
  const byDetail = q.length < 2 ? [] : commands.filter((command) =>
    !byName.includes(command) && command.detail.toLowerCase().split(/\s+/).some((word) => word.startsWith(q)));
  return [...byName, ...byDetail];
}
