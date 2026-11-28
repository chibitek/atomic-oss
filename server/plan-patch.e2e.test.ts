// Plan exits use private desktop confirmation or the paired nonce route.
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

it("plain bot and thread PATCH cannot approve a plan with a caller-supplied flag", async () => {
  const session = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true });
  try {
    const result = await runControlOmb(["new-bot", "--name", "Avery"], { env: { OPENMAUSBOT_URL: session.info.url } }) as { bot: { id: string; activeTaskId: string } };
    const paths = [`/api/bots/${result.bot.id}`, `/api/bots/${result.bot.id}/tasks/${result.bot.activeTaskId}`];
    for (const path of paths) {
      const patch = (body: object) => fetch(session.info.url + path, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect((await patch({ approvalMode: "plan" })).status).toBe(200);
      const refused = await patch({ approvalMode: "ask", approvePlan: true });
      const detail = await refused.text();
      expect(refused.status, path + ": " + detail).toBe(path.includes("/tasks/") ? 400 : 403);
      expect(detail).toMatch(/Approve the plan in the app|unsupported thread setting/);
      const plain = await patch({ approvalMode: "ask" });
      expect(plain.status).toBe(403);
      expect(await plain.text()).toContain("Approve the plan in the app");
    }
  } finally { await session.close(); }
}, 60000);
