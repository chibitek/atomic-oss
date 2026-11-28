// Real isolated server, persisted bot replies and a paired mobile credential.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

it("downloads the same original in two conversations, keeps message provenance and paired access", async () => {
  const session = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true });
  const shared = mkdtempSync(join(tmpdir(), "atomic-deliverables-e2e-"));
  const call = (path: string, method = "GET", body?: unknown, token?: string) => fetch(session.info.url + path, {
    method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  type Bot = { id: string; threadId: string };
  const cli = (args: string[]) => runControlOmb(args, { env: { OPENMAUSBOT_URL: session.info.url } });
  try {
    const original = join(shared, "report.html");
    writeFileSync(original, "<p>Shared original</p>");
    const defaults = await call("/api/shared-deliverables");
    expect(defaults.status).toBe(200);
    expect(((await defaults.json()) as { roots: string[] }).roots).toEqual([
      join(session.info.dataDir, "workspace", "Reports"), join(session.info.dataDir, "workspace", "Atomic"),
    ]);
    expect((await call("/api/shared-deliverables", "PUT", { roots: [shared] })).status).toBe(200);
    const privateRoot = join(shared, "private");
    mkdirSync(privateRoot);
    const privateFile = join(privateRoot, "personal.html");
    writeFileSync(privateFile, "private");
    const privateResponse = await call("/api/personal-bot", "POST", { name: "Sunny" });
    expect(privateResponse.status).toBe(201);
    const privateBot = ((await privateResponse.json()) as { bot: Bot }).bot as Bot;
    expect((await call(`/api/bots/${privateBot.id}`, "PATCH", { cwd: privateRoot })).status).toBe(200);
    const bots: Bot[] = [];
    for (const name of ["Avery", "Morgan"]) {
      const created = await cli(["new-bot", "--name", name]) as { bot: { id: string } };
      const fleet = await (await call("/api/bots")).json() as { bots: Bot[] };
      bots.push(fleet.bots.find(bot => bot.id === created.bot.id)!);
    }
    const restrictedRoot = join(shared, "restricted-room");
    mkdirSync(restrictedRoot);
    const restrictedFile = join(restrictedRoot, "room.html");
    writeFileSync(restrictedFile, "restricted room");
    expect((await call(`/api/bots/${bots[0]!.id}`, "PATCH", { visibility: "admins" })).status).toBe(200);
    const roomResponse = await call("/api/groups", "POST", { name: "Restricted room", memberIds: [bots[0]!.id] });
    expect(roomResponse.status).toBe(201);
    const { group: room } = await roomResponse.json() as { group: { id: string; threadId: string } };
    expect((await call(`/api/groups/${room.id}`, "PATCH", { cwd: restrictedRoot })).status).toBe(200);
    expect((await call(`/api/bots/${bots[0]!.id}`, "PATCH", { visibility: "everyone" })).status).toBe(200);
    writeFileSync(join(session.info.dataDir, "room-plan.json"), JSON.stringify(Object.fromEntries(bots.map(bot => [bot.id, {
      reply: `[Open original](${original}) [Private file](${privateFile}) [Restricted room](${restrictedFile})`,
    }]))));
    const pairingResponse = await call("/api/auth/pairing", "POST", { label: "Avery phone", scopes: ["client"] });
    expect(pairingResponse.status).toBe(200);
    const pairing = await pairingResponse.json() as { code: string };
    const exchange = await call("/api/auth/pair", "POST", { code: pairing.code });
    expect(exchange.status).toBe(200);
    const { token } = await exchange.json() as { token: string };
    expect(typeof token).toBe("string");
    expect((await call("/api/shared-deliverables", "PUT", { roots: [] }, token)).status).toBe(403);
    expect((await call(`/api/threads/${room.threadId}/messages`, "GET", undefined, token)).status).toBe(404);
    for (const bot of bots) {
      await cli(["send", "--bot", bot.id, "--text", "Share the finished report"]);
      expect(await cli(["wait", "--bot", bot.id, "--timeout", "30"])).toMatchObject({ status: "settled" });
      const messages = await (await call(`/api/threads/${bot.threadId}/messages`)).json() as { messages: { id: string; role: string; text?: string }[] };
      const message = messages.messages.find(message => message.role === "bot" && message.text?.includes(original));
      expect(message).toBeTruthy();
      const route = `/api/threads/${bot.threadId}/messages/${message!.id}/file`;
      const file = await call(route, "POST", { path: original }, token);
      expect(file.status, await file.clone().text()).toBe(200);
      expect(await file.text()).toBe("<p>Shared original</p>");
      expect(file.headers.get("content-disposition")).toContain("report.html");
      expect((await call(route, "POST", { path: join(shared, "unlinked.html") }, token)).status).toBe(403);
      expect((await call(route, "POST", { path: privateFile }, token)).status).toBe(403);
      expect((await call(route, "POST", { path: restrictedFile }, token)).status).toBe(403);
      expect((await call(route, "POST", { path: original }, "omb_sess_invalid-session-token")).status).toBe(401);
      expect((await call("/api/shared-deliverables", "PUT", { roots: [] })).status).toBe(200);
      expect((await call(route, "POST", { path: original }, token)).status).toBe(403);
      expect((await call("/api/shared-deliverables", "PUT", { roots: [shared] })).status).toBe(200);
      expect((await call(`/api/bots/${bot.id}`, "PATCH", { visibility: "admins" })).status).toBe(200);
      expect((await call(route, "POST", { path: original }, token)).status).toBe(404);
    }
  } finally { await session.close(); rmSync(shared, { recursive: true, force: true }); }
}, 90_000);
