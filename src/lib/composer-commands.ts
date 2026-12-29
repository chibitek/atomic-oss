export type ComposerSlashCommandId = "goal" | "learn" | "setup" | "skill" | "skills" | "swarm";

export interface ComposerSlashCommand {
  id: ComposerSlashCommandId;
  label: `/${ComposerSlashCommandId}`;
  description: string;
}

export interface ComposerSlashTrigger {
  query: string;
  start: number;
  end: number;
}

/** Slash commands configure the whole send, so they are offered only at the
 * beginning of a draft and only while the first token is being typed. */
export function composerSlashTrigger(text: string, caretInput: number): ComposerSlashTrigger | null {
  const caret = Math.max(0, Math.min(text.length, Math.floor(caretInput)));
  const prefix = text.slice(0, caret);
  const match = /^\/([a-z-]*)$/i.exec(prefix);
  if (!match) return null;
  return { query: match[1] ?? "", start: 0, end: caret };
}

/** A typed `/goal …` is equivalent to selecting Goal mode from the menu.
 * null means this is an ordinary chat message; an empty string means the
 * command is present but still needs a goal description or attachment. */
export function goalTextFromComposer(text: string): string | null {
  const match = /^\/goal(?:\s+([\s\S]*))?$/i.exec(text);
  return match ? (match[1] ?? "").trimStart() : null;
}

/** Replace the active slash token and return the caret position immediately
 * after the inserted text. */
export function replaceComposerSlashTrigger(
  text: string,
  trigger: ComposerSlashTrigger,
  replacement: string,
): { text: string; caret: number } {
  const next = `${text.slice(0, trigger.start)}${replacement}${text.slice(trigger.end)}`;
  return { text: next, caret: trigger.start + replacement.length };
}

/** Skill selection is available independently of skill-authoring permission. */
export function skillComposerCommands(describe: (key: "composer.command.skillsDesc" | "composer.command.skillDesc") => string): ComposerSlashCommand[] {
  return [
    { id: "skills", label: "/skills", description: describe("composer.command.skillsDesc") },
    { id: "skill", label: "/skill", description: describe("composer.command.skillDesc") },
  ];
}

export function filterComposerCommands(commands: ComposerSlashCommand[], query: string): ComposerSlashCommand[] {
  const normalized = query.toLowerCase();
  return commands.filter(command => !normalized || command.id.startsWith(normalized) || command.description.toLowerCase().includes(normalized));
}
