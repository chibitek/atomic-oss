import { existsSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
export function findRecordedPrompt(file: string, text: string): string | undefined {
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((line) => (JSON.parse(line) as { prompt: string }).prompt).find((prompt) => prompt.includes(text)) : undefined;
}
export function recordOneShot(file: string | undefined, argv: string[], prompt: string) {
  if (!file) return;
  writeFileSync(file, JSON.stringify({ pid: process.pid, argv, env: process.env, prompt, mcpConfig: null }, null, 2));
  appendFileSync(`${file}.prompts.jsonl`, `${JSON.stringify({ prompt })}\n`);
}
