/** Skill commands remain ordinary user turns: they grant no extra permissions. */
export function expandSkillCommand(text: string): string {
  const match = /^\/(skills|skill)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return text;
  const request = match[2]?.trim() ?? "";
  if (match[1].toLowerCase() === "skills" || !request) {
    return "List the skills actually available to you in this conversation, with their exact names and a short description. " +
      "Use the available skill catalog or discovery tools; do not invent skills or execute one. " +
      (request ? `Filter the list for this request: ${request}\n` : "") +
      "Explain that /skill <name> <task> invokes a skill and /learn saves a reusable procedure.";
  }
  return "Use the named available skill for the following request. Read its instructions before acting. " +
    "If the skill is missing or the name is ambiguous, explain that and offer available matches; do not invent it. " +
    "Existing permissions and approval requirements still apply. If no task is supplied, use the current task when clear, otherwise ask what to apply it to.\n\n" + request;
}
