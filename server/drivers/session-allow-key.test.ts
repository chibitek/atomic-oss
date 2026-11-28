import { mkdtempSync, writeFileSync, symlinkSync, unlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { sessionAllowKey } from "./session-allow-key.ts";


describe("sessionAllowKey", () => {
  it("keys a shell command by program and subcommand, a file tool by exact input, an MCP tool by name", () => {
    expect(sessionAllowKey({ tool: "Bash", input: { command: "git status", description: "x" } }))
      .toBe(sessionAllowKey({ tool: "Bash", input: { description: "y", command: "git status --short" } }));
    expect(sessionAllowKey({ tool: "Bash", input: { command: "ls" } }))
      .toBe(sessionAllowKey({ tool: "Bash", input: { command: "ls -a" } }));
    expect(sessionAllowKey({ tool: "Bash", input: { command: "git status" } }))
      .not.toBe(sessionAllowKey({ tool: "Bash", input: { command: "git push" } }));
    // chained or redirected commands stay one exact allow each
    expect(sessionAllowKey({ tool: "Bash", input: { command: "ls && rm -rf x" } }))
      .not.toBe(sessionAllowKey({ tool: "Bash", input: { command: "ls && rm -rf y" } }));
    expect(sessionAllowKey({ tool: "Edit", input: { file_path: "a.ts", old_string: "1", new_string: "2" } }))
      .not.toBe(sessionAllowKey({ tool: "Edit", input: { file_path: "b.ts", old_string: "1", new_string: "2" } }));
    expect(sessionAllowKey({ tool: "mcp__mochii__list_tasks", input: { a: 1 } }))
      .toBe(sessionAllowKey({ tool: "mcp__mochii__list_tasks", input: { a: 2 } }));
    expect(sessionAllowKey({ tool: "", input: {} })).toBeNull();
  });
});

it("reuses same-file Read/Edit grants separately and refuses a retargeted symlink", () => {
  const dir = mkdtempSync(join(tmpdir(), "atomic-file-grants-"));
  try {
    const file = join(dir, "source.py"), other = join(dir, "other.py"), link = join(dir, "link.py");
    writeFileSync(file, "first"); writeFileSync(other, "second"); symlinkSync(file, link);
    const key = (tool: string, file_path: string, rest = {}) => sessionAllowKey({ tool, input: { file_path, ...rest } });
    expect(key("Read", file, { offset: 336, limit: 80 })).toBe(key("Read", file, { offset: 490, limit: 25 }));
    expect(key("Edit", file, { old_string: "first", new_string: "next" })).toBe(key("Edit", file, { old_string: "next", new_string: "last" }));
    expect(key("Read", file)).not.toBe(key("Edit", file));
    expect(key("Edit", file)).not.toBe(key("Edit", other));
    const before = key("Read", link);
    unlinkSync(link); symlinkSync(other, link);
    expect(key("Read", link)).not.toBe(before);
    expect(key("Read", "relative.py", { offset: 1 })).not.toBe(key("Read", "relative.py", { offset: 2 }));
    expect(key("Read", join(dir, "missing"), { offset: 1 })).not.toBe(key("Read", join(dir, "missing"), { offset: 2 }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("scopes a single literal cd wrapper to its directory and command, never extra shell operations", () => {
  const key = (command: string) => sessionAllowKey({ tool: "Bash", input: { command } });
  expect(key("cd /repo && git status")).toBe(key("cd /repo && git status --short"));
  expect(key('cd -- "/sample repo" && git status')).toBe(key("cd '/sample repo' && git status --short"));
  expect(key("cd /repo && git status")).not.toBe(key("cd /other && git status"));
  expect(key("cd /repo && git status")).not.toBe(key("cd /repo && git push"));
  expect(key("cd /repo && git status")).not.toBe(key("git status"));
  for (const command of [
    "cd /repo && git status && touch x", "cd /repo && git status; touch x",
    "cd /repo && git status > x", "cd /repo && git status | cat",
    "cd /repo && git status\ntouch x", "cd /repo && git status $(touch x)",
    "cd /repo && git status `touch x`", "cd $HOME && git status",
    "cd ../repo && git status", "git status\ntouch x",
  ]) expect(key(command)).not.toBe(key(command + " --short"));
});
