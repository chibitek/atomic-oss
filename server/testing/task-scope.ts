/** Keep delivery assertions separate from the explicitly labelled approval history. */

export type TaskScopeEntry = { id: string; text: string };

const taskScopeLine = () => /(Task scope from conversation user messages[^\n]*\n)([^\n]+)/g;

function parseTaskScopeRecord(record: string): TaskScopeEntry[] {
  const entries: unknown = JSON.parse(record);
  if (!Array.isArray(entries) || entries.some(entry => typeof entry?.id !== "string" || typeof entry?.text !== "string")) {
    throw new Error("Malformed task-scope history in provider input");
  }
  return entries as TaskScopeEntry[];
}

export function withoutTaskScopeHistory(prompt: string): string {
  return prompt.replace(taskScopeLine(), (_match, heading: string, record: string) => {
    parseTaskScopeRecord(record);
    return heading + "[]";
  });
}

/** Walk decoded provider input. Blank each scope record in place and return the records. Call this before JSON.stringify: a serialized prompt escapes the newlines the record line needs. */
export function separateTaskScope(value: unknown): { delivery: unknown; records: TaskScopeEntry[][] } {
  const records: TaskScopeEntry[][] = [];
  const visit = (node: unknown): unknown => {
    if (typeof node === "string") {
      for (const match of node.matchAll(taskScopeLine())) records.push(parseTaskScopeRecord(match[2] ?? ""));
      return withoutTaskScopeHistory(node);
    }
    if (Array.isArray(node)) return node.map(visit);
    if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, visit(child)]));
    return node;
  };
  return { delivery: visit(value), records };
}
