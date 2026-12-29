// Real server and fake Claude CLI: the RTK add-on.
//
// RTK: a Claude bot at the default approval level asks about every shell
// command. The card a person answers, and the decision log, carry the command
// the model wrote; only after an Allow does the command run through Atomic's
// RTK launcher (the approval answer's updatedInput). A denied command never
// runs, rewritten or not. Needs the pinned RTK build (`pnpm build:rtk`).
//
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { SERVER_ROOT } from "./proxy-paths.ts";

const BUILT_RTK = join(SERVER_ROOT, "..", "dist-native", "rtk", `darwin-${process.arch}`, "rtk");

async function waitFor<T>(read: () => Promise<T | null | undefined>, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function client(url: string) {
  return async (method: string, path: string, body?: unknown, status = 200) => {
    const response = await fetch(`${url}${path}`, {
      method, headers: { "content-type": "application/json", origin: url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json() as any;
    expect(response.status, `${method} ${path}: ${JSON.stringify(value)}`).toBe(status);
    return value;
  };
}

it.skipIf(process.platform !== "darwin" || !existsSync(BUILT_RTK))("RTK runs an approved shell command after the approval saw the original, and never a denied one", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "omb-rtk-e2e-"));
  const toolLog = join(scratch, "tools.jsonl");
  const fixture = await launchVerificationServer({
    ...process.env,
    FAKE_CLAUDE_HOOKS: "1",
    FAKE_CLAUDE_ASK: "1",
    FAKE_CLAUDE_EXEC: "1",
    FAKE_CLAUDE_TOOL_LOG: toolLog,
    FAKE_CLAUDE_TOOL_CALLS: JSON.stringify([
      { name: "Bash", input: { command: "git push origin main" } },
      { name: "Bash", input: { command: "ls -la" } },
    ]),
  });
  const api = client(fixture.info.url);
  const cardWith = (threadId: string, text: string) => waitFor(async () => {
    const { messages } = await api("GET", `/api/threads/${threadId}/messages`);
    return (messages ?? []).find((m: any) => m.kind === "options" && m.card?.requestId && !m.card.answered && String(m.card.subtitle).includes(text));
  });
  try {
    expect((await api("GET", "/api/config")).addons.rtk).toMatchObject({ enabled: true, available: true });
    const bot = (await api("POST", "/api/bots", { name: "Builder", title: "Engineer", tier: "engineering" }, 201)).bot;
    await runControlOmb(["send", "--bot", bot.id, "--text", "push, then list the folder", "--url", fixture.info.url]);

    const push = await cardWith(bot.threadId, "git push origin main");
    expect(push.card.tool).toBe("Bash");
    expect(push.card.subtitle).not.toMatch(/rtk/);
    await api("POST", `/api/bots/${bot.id}/respond`, { requestId: push.card.requestId, behavior: "deny", threadId: bot.threadId });

    const list = await cardWith(bot.threadId, "ls -la");
    expect(list.card.subtitle).not.toMatch(/rtk/);
    await api("POST", `/api/bots/${bot.id}/respond`, { requestId: list.card.requestId, behavior: "allow", threadId: bot.threadId });
    const settled = await runControlOmb(["wait", "--bot", bot.id, "--timeout", "30", "--url", fixture.info.url]) as any;
    expect(settled.status, JSON.stringify(settled)).toBe("settled");

    const launcher = join(fixture.info.dataDir, "rtk", "bin", "rtk");
    const calls = readFileSync(toolLog, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(calls).toHaveLength(2);
    // the approval saw exactly what the model wrote, both times
    expect(calls[0]).toMatchObject({ requested: { command: "git push origin main" }, asked: { command: "git push origin main" }, answer: { behavior: "deny" }, ran: null });
    expect(calls[1]).toMatchObject({ requested: { command: "ls -la" }, asked: { command: "ls -la" }, answer: { behavior: "allow" } });
    // only the allowed one ran, through Atomic's launcher
    expect(calls[1].ran.command).toBe(`'${launcher}' ls -la`);
    expect(String(calls[1].output)).not.toMatch(/Failed|No hook installed/);
    expect(String(calls[1].output).length).toBeGreaterThan(0);
    expect(existsSync(join(fixture.info.dataDir, "rtk", "history.db"))).toBe(true);
    // the decision log names the original command, never the launcher
    const { decisions } = await api("GET", "/api/decisions");
    const shown = decisions.filter((row: any) => row.decision === "card-shown" && row.tool === "Bash").map((row: any) => row.summary);
    expect(shown.some((summary: string) => summary.includes("git push origin main"))).toBe(true);
    expect(shown.every((summary: string) => !summary.includes("rtk"))).toBe(true);
    // at the default level no hook rewrites anything before approval
    const dump = JSON.parse(readFileSync(join(fixture.info.dataDir, "fake-claude-dump.json"), "utf8"));
    expect(dump.settings?.hooks?.PreToolUse).toBeUndefined();
  } finally {
    await fixture.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
