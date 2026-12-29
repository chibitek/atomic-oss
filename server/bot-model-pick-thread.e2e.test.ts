// A person's model pick on a bot also changes its selected thread, and that
// pick must survive the thread's next turn. Chibi's threads follow the tier
// ladder by default (engineClass "tier"); choosing a model in the bot picker
// used to update the thread's model only until the next turn re-ran the
// ladder and put it back. [AR-fcc036ad]
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

type Task = { taskId: string; modelSelection?: { instanceId: string; model: string } };
type Bot = { id: string; chiefOfStaff?: boolean; activeTaskId: string; modelSelection: { model: string }; tasks: Task[] };

it("keeps a bot-level model pick on the selected thread after its next turn", async () => {
  const session = await launchVerificationServer(process.env);
  const env = { env: { OPENMAUSBOT_URL: session.info.url } };
  try {
    const { bots } = await runControlOmb(["bots"], env) as { bots: Bot[] };
    const chibi = bots.find((bot) => bot.chiefOfStaff)!;
    expect(chibi).toBeDefined();
    const { models } = (await runControlOmb(["models"], env) as { instances: Array<{ instanceId: string; models: { options: Array<{ id: string }> } }> })
      .instances.find((instance) => instance.instanceId === "claude")!;
    const current = chibi.tasks.find((task) => task.taskId === chibi.activeTaskId)?.modelSelection?.model ?? chibi.modelSelection.model;
    const picked = models.options.map((option) => option.id).find((id) => id !== current && id !== chibi.modelSelection.model)!;
    expect(picked).toBeDefined();

    const set = await runControlOmb(["set-model", "--bot", chibi.id, "--instance", "claude", "--model", picked], env) as { bot: Bot };
    expect(set.bot.tasks.find((task) => task.taskId === set.bot.activeTaskId)?.modelSelection?.model).toBe(picked);

    await runControlOmb(["send", "--bot", chibi.id, "--text", "which model are you on?"], env);
    const settled = await runControlOmb(["wait", "--bot", chibi.id, "--timeout", "60"], env) as { status: string; target: Bot };
    expect(settled.status).toBe("settled");
    const thread = settled.target.tasks.find((task) => task.taskId === set.bot.activeTaskId);
    expect(thread?.modelSelection?.model).toBe(picked);
    expect(settled.target.modelSelection.model).toBe(picked);
  } finally { await session.close(); }
}, 120000);
