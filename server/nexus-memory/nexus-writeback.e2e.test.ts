// The cardinal rule through the real server: an isolated fixture with the fake
// engine and a loopback fake Nexus mounted as `nexus`. Proves the harness, not
// the model, writes each settled turn's outcome with its source, uploads the
// handoff a bot wrote and the file the person attached, and reads Nexus back
// into the next session's prompt.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../../scripts/control-omb.ts";
import { startFakeNexus } from "../testing/fake-nexus-mcp-server.ts";

async function until<T>(read: () => T | undefined, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("timed out waiting for Nexus");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

it("writes every settled turn to Nexus with its source, uploads handoffs and attachments, and reads Nexus back", async () => {
  const nexus = await startFakeNexus();
  const work = mkdtempSync(join(tmpdir(), "nexus-e2e-work-"));
  mkdirSync(join(work, "handoffs"), { recursive: true });
  const handoff = join(work, "handoffs", "e2e-handoff.md");
  writeFileSync(handoff, "# Handoff\nThe writeback is wired. Next: apply 017.");
  const fixture = await launchVerificationServer(
    {
      ...process.env,
      FAKE_CLAUDE_REPLIES: JSON.stringify([
        "Opened https://github.com/example/app/pull/140.\n\nNext steps:\n- Apply migration 017",
        "Picked up where we left off.",
      ]),
      FAKE_CLAUDE_TOOL_CALLS: JSON.stringify([{ name: "Write", input: { file_path: handoff, content: "# Handoff" }, ok: true, output: "https://mochii.example.invalid/projects/sample?taskId=task-1 https://mochii.example.invalid/projects/sample https://example.test/report.pdf https://example.test/signed?X-Amz-Signature=fictional-signature&X-Amz-Credential=fictional-credential" }]),
    },
    undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, undefined,
    nexus.url,
  );
  const control = async (args: string[]) => (await runControlOmb([...args, "--url", fixture.info.url])) as any;
  try {
    const bot = (await control(["new-bot", "--name", "Sample Bot"])).bot;
    const patched = await fetch(`${fixture.info.url}/api/bots/${bot.id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd: work }),
    });
    expect(patched.ok).toBe(true);

    const upload = await fetch(`${fixture.info.url}/api/files?name=brief-notes.md`, {
      method: "POST", headers: { "content-type": "text/markdown" }, body: "# Brief\nClient wants weekly reports.",
    });
    expect(upload.status).toBe(201);
    const saved = await upload.json() as { path: string; name: string };

    await control(["send", "--bot", bot.id, "--text", `Ship the Nexus writeback\n\n<attached-file path="${saved.path}" name="${saved.name}" />`]);
    expect((await control(["wait", "--bot", bot.id, "--timeout", "30"])).status).toBe("settled");

    const outcome = await until(() => nexus.memories.find((m) => m.title.startsWith("Sample Bot: Ship the Nexus writeback")));
    expect(outcome.write_source).toMatchObject({ bot: "Sample Bot", surface: expect.stringMatching(/^atomic-(mac|windows|linux)$/), scope: "work" });
    expect(outcome.write_source.thread_id).toBe(bot.activeTaskId);
    expect(outcome.write_source.origin_url).toBe(`atomic://thread/${bot.activeTaskId}?bot=${bot.id}`);
    expect(outcome.content).toContain("https://github.com/example/app/pull/140");
    expect(outcome.content).toContain("[mochii_task; tool result] https://mochii.example.invalid/projects/sample?taskId=task-1");
    expect(outcome.content).toContain("[mochii_project; tool result] https://mochii.example.invalid/projects/sample");
    expect(outcome.content).toContain("[link; tool result] https://example.test/report.pdf");
    expect(outcome.tags).not.toContain("done");
    expect(JSON.stringify(nexus.calls)).not.toMatch(/fictional-(?:signature|credential)/);
    expect(outcome.content).not.toContain("https://example.test/signed");
    expect(outcome.next_steps).toBe("Apply migration 017");
    expect(outcome.source_message_id).toMatch(new RegExp(`^atomic:${bot.activeTaskId}:`));

    const files = await until(() => (nexus.files.length >= 2 ? nexus.files : undefined));
    const byName = new Map(files.map((f) => [f.filename, f]));
    expect(byName.get("e2e-handoff.md")).toMatchObject({ kind: "handoff", content_type: "text/markdown" });
    expect(byName.get("e2e-handoff.md")!.bytes.toString("utf8")).toContain("The writeback is wired");
    expect(byName.get("brief-notes.md")).toMatchObject({ kind: "attachment", content_type: "text/markdown" });
    expect(outcome.result).toContain("Opened https://github.com/example/app/pull/140.");
    for (const file of files) expect(file.write_source.thread_id).toBe(bot.activeTaskId);
    expect(JSON.stringify(nexus.calls)).not.toContain(fixture.info.dataDir);

    // A new session reads Nexus back into its prompt.
    const newTask = await fetch(`${fixture.info.url}/api/bots/${bot.id}/tasks`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(newTask.ok).toBe(true);
    await control(["send", "--bot", bot.id, "--text", "Where did we leave the Nexus writeback?"]);
    expect((await control(["wait", "--bot", bot.id, "--timeout", "30"])).status).toBe("settled");
    expect(nexus.calls.some((c) => c.tool === "memory_search" && c.args.scope === "work")).toBe(true);
    const dump = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")) as { systemPrompt?: string; prompt?: unknown };
    const seen = JSON.stringify(dump);
    expect(seen).toContain("What Nexus remembers for this person");
    expect(seen).toContain("Sample Bot: Ship the Nexus writeback");
    expect(seen).toContain("https://example.test/report.pdf");

    // Settings > Memory sees the same Nexus and reports nothing waiting.
    const status = await (await fetch(`${fixture.info.url}/api/nexus-memory`)).json() as Record<string, unknown>;
    expect(status).toMatchObject({ alwaysSave: true, connected: true, failed: 0 });
    const items = await (await fetch(`${fixture.info.url}/api/nexus-memory/items?scope=all`)).json() as { memories: unknown[]; files: unknown[] };
    expect(items.memories.length).toBeGreaterThanOrEqual(2);
    expect(items.files.length).toBeGreaterThanOrEqual(2);

    // Bot settings > Memory: where Sample Bot's memory lives, its Nexus memories,
    // edit and forget, and its PAW layers.
    const botMemory = `${fixture.info.url}/api/nexus-memory/bots/${bot.id}`;
    // PAW's organization layer is never shown as the person's organization.
    await fetch(`${fixture.info.url}/api/paw/interview`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ department: "creative", chibitek: true }),
    });
    const overview = await (await fetch(botMemory)).json() as { nexus: { state: string; scope: string }; account: { email: string; organization: string }; paw: { organization: string; layers: unknown[] } };
    expect(overview.nexus).toMatchObject({ state: "connected", scope: "work" });
    expect(overview.paw.organization).not.toBe("");
    expect(overview.account).toMatchObject({ email: expect.any(String), organization: "" });
    expect(Array.isArray(overview.paw.layers)).toBe(true);
    const listed = await (await fetch(`${botMemory}/memories`)).json() as { memories: Array<{ id: string; title: string; bot: string | null }> };
    const mine = listed.memories.find((m) => m.title.startsWith("Sample Bot: Ship the Nexus writeback"));
    expect(mine).toMatchObject({ bot: "Sample Bot" });
    const searched = await (await fetch(`${botMemory}/memories?q=writeback`)).json() as { memories: Array<{ id: string }> };
    expect(searched.memories.some((m) => m.id === mine!.id)).toBe(true);
    const edited = await fetch(`${botMemory}/memories/${mine!.id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: "Writeback shipped; 017 applied." }),
    });
    expect(edited.status).toBe(200);
    expect(nexus.memories.find((m) => m.id === mine!.id)!.content).toBe("Writeback shipped; 017 applied.");
    expect((await fetch(`${botMemory}/memories/${mine!.id}`, { method: "DELETE" })).status).toBe(200);
    expect(nexus.memories.find((m) => m.id === mine!.id)!.deleted).toBe(true);
    expect((await fetch(`${fixture.info.url}/api/nexus-memory/bots/no-such-bot`)).status).toBe(404);

    // The local MEMORY.md is an offline copy kept in one Nexus memory,
    // updated in place when it changes.
    const writeIndex = (text: string) => fetch(`${fixture.info.url}/api/bots/${bot.id}/memory/file`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "MEMORY.md", text }),
    });
    expect((await writeIndex("# Sample Bot\n- Alex prefers short answers.\n")).ok).toBe(true);
    const copy = await until(() => nexus.memories.find((m) => m.title === "Sample Bot: what it keeps in mind" && m.content.includes("short answers")));
    expect(copy.write_source).toMatchObject({ bot: "Sample Bot", scope: "work" });
    expect((await writeIndex("# Sample Bot\n- Alex prefers short answers.\n- Weekly client reports.\n")).ok).toBe(true);
    await until(() => (copy.content.includes("Weekly client reports") ? true : undefined));
    expect(nexus.memories.filter((m) => m.title === "Sample Bot: what it keeps in mind")).toHaveLength(1);
  } finally {
    await fixture.close();
    await nexus.close();
    rmSync(work, { recursive: true, force: true });
  }
}, 120_000);
