// Permission asks hold instead of auto-denying, so an unattended chat cannot
// "push to finish" after the timeout. Run:
//   pnpm exec vitest run server/drivers/permission-broker-hold.test.ts
import { connect } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { createPermissionBroker } from "./claude.ts";

async function connected(path: string) {
  const socket = connect(path);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  return socket;
}

describe("permission broker hold", () => {
  it("holds a permission ask after the timeout, and a late allow still runs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "atomic-hold-"));
    const held: string[] = [];
    const resolved: string[] = [];
    const broker = await createPermissionBroker({
      socketPaths: [join(dir, "broker.sock")],
      timeoutMs: 40,
      onAsk: () => {},
      onHold: (ask) => held.push(ask.id),
      onResolve: (ask) => resolved.push(`${ask.id}:${ask.behavior}:${ask.source}`),
    });
    const socket = await connected(join(dir, "broker.sock"));
    try {
      const replies: string[] = [];
      socket.on("data", (data) => replies.push(data.toString()));
      socket.write(JSON.stringify({ t: "ask", id: "read-1", kind: "permission", tool: "Read", input: { file_path: "a.ts" } }) + "\n");
      await new Promise((r) => setTimeout(r, 80));
      expect(held).toEqual(["read-1"]);
      expect(resolved).toEqual([]);
      expect(replies).toEqual([]);
      expect(broker.isHolding()).toBe(true);
      expect(broker.answer("read-1", "allow")).toBe(true);
      await new Promise((r) => setTimeout(r, 20));
      expect(JSON.parse(replies.join("").trim()).behavior).toBe("allow");
      expect(resolved).toEqual(["read-1:allow:user"]);
    } finally {
      socket.destroy();
      broker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("hold() stops the timeout, and a later ask arrives already held", async () => {
    const dir = mkdtempSync(join(tmpdir(), "atomic-hold-next-"));
    const held: string[] = [];
    const broker = await createPermissionBroker({
      socketPaths: [join(dir, "broker.sock")],
      timeoutMs: 40,
      onAsk: () => {},
      onHold: (ask) => held.push(ask.id),
      onResolve: () => {},
    });
    const socket = await connected(join(dir, "broker.sock"));
    try {
      let reply: string | undefined;
      socket.on("data", (data) => { reply = data.toString(); });
      socket.write(JSON.stringify({ t: "ask", id: "bash-1", kind: "permission", tool: "Bash", input: { command: "ls" } }) + "\n");
      await new Promise((r) => setTimeout(r, 15));
      broker.hold();
      expect(held).toContain("bash-1");
      await new Promise((r) => setTimeout(r, 80));
      expect(reply).toBeUndefined();
      expect(broker.answer("bash-1", "deny")).toBe(true);
      await new Promise((r) => setTimeout(r, 20));
      expect(JSON.parse(reply!).behavior).toBe("deny");
      socket.write(JSON.stringify({ t: "ask", id: "bash-2", kind: "permission", tool: "Bash", input: { command: "pwd" } }) + "\n");
      await new Promise((r) => setTimeout(r, 20));
      expect(held).toContain("bash-2");
      broker.resumeHold();
      expect(broker.isHolding()).toBe(false);
      expect(broker.answer("bash-2", "allow")).toBe(true);
    } finally {
      socket.destroy();
      broker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("still answers an unanswered question after the timeout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "atomic-hold-q-"));
    const resolved: string[] = [];
    const broker = await createPermissionBroker({
      socketPaths: [join(dir, "broker.sock")],
      timeoutMs: 40,
      onAsk: () => {},
      onResolve: (ask) => resolved.push(`${ask.behavior}:${ask.source}`),
    });
    const socket = await connected(join(dir, "broker.sock"));
    try {
      const reply = new Promise<string>((resolve) => socket.once("data", (data) => resolve(data.toString())));
      socket.write(JSON.stringify({ t: "ask", id: "q-1", kind: "question", tool: "AskUserQuestion", input: { questions: [] } }) + "\n");
      const body = JSON.parse(await reply);
      expect(body.behavior).toBe("answer");
      expect(resolved).toEqual(["answer:timeout"]);
    } finally {
      socket.destroy();
      broker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
