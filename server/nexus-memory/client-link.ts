// Which client a turn worked for, read only from what the turn's own Nexus
// calls named. Nexus links a memory to a client by kyc_customer_id; a session
// outcome carries that link only when the turn's successful Nexus tool calls
// named exactly one client. Never guessed from the prompt or reply: zero or
// several clients means no link, and the outcome stays unlinked.

/** Same shape rules Nexus applies to kyc_customer_id (parseClientLink): a
 * non-empty id of at most 200 characters, no list, no wildcard. */
export function validClientId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim();
  if (!id || id.length > 200 || id.includes(",") || id === "*" || /^\[.*\]$/.test(id)) return undefined;
  return id;
}

function idFromInput(input: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(input);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return validClientId((parsed as Record<string, unknown>).kyc_customer_id);
    }
    return undefined;
  } catch {
    // A long preview is shortened and no longer parses; the top-level field
    // is still readable when it survived the cut.
    const match = /"kyc_customer_id"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(input);
    return match ? validClientId(match[1]) : undefined;
  }
}

/** The one client the turn's successful Nexus calls named, if exactly one. */
export function nexusClientFromTools(tools: Array<{ name: string; input?: string }>): string | undefined {
  const ids = new Set<string>();
  for (const tool of tools) {
    if (!/nexus/i.test(tool.name) || !tool.input) continue;
    const id = idFromInput(tool.input);
    if (id) ids.add(id);
  }
  return ids.size === 1 ? [...ids][0] : undefined;
}
