import { describe, expect, it } from "vitest";

import { openBotAction } from "./open-bot";

const chibi = { botId: "chibi", name: "Chibi", at: 3 };
const bot = {
  id: "eng",
  threadId: "first",
  tasks: [
    { threadId: "routine", createdAt: 6, updatedAt: 900, usedAt: 900, routineRunId: "run-1" },
    { threadId: "archived", createdAt: 5, updatedAt: 800, usedAt: 850, archivedAt: 850 },
    { threadId: "sweeps", createdAt: 4, updatedAt: 990, openedBy: chibi },
    { threadId: "from-chibi", createdAt: 3, updatedAt: 500, usedAt: 400, openedBy: chibi },
    { threadId: "side", createdAt: 2, updatedAt: 700, usedAt: 200 },
    { threadId: "first", createdAt: 1, updatedAt: 100, usedAt: 100 },
  ],
};

describe("opening a bot", () => {
  it("lands on the conversation used most recently, including one Chibi opened", () => {
    expect(openBotAction(bot)).toEqual({ type: "switchTask", botId: "eng", threadId: "from-chibi" });
  });

  it("ignores newer activity the person never opened, archived threads and routine runs", () => {
    const tasks = bot.tasks.filter((task) => task.threadId !== "from-chibi");
    expect(openBotAction({ ...bot, tasks })).toEqual({ type: "switchTask", botId: "eng", threadId: "side" });
  });

  it("just selects the bot when it is already on that conversation", () => {
    expect(openBotAction({ ...bot, threadId: "from-chibi" })).toEqual({ type: "select", id: "eng" });
  });

  it("on an older computer, lands on the newest conversation the person started", () => {
    const tasks = bot.tasks.map(({ usedAt: _usedAt, ...task }) => task);
    expect(openBotAction({ ...bot, tasks })).toEqual({ type: "switchTask", botId: "eng", threadId: "side" });
  });

  it("selects the bot as it stands when nothing qualifies", () => {
    const tasks = bot.tasks.filter((task) => task.routineRunId || task.archivedAt !== undefined || task.threadId === "sweeps");
    expect(openBotAction({ ...bot, threadId: "sweeps", tasks })).toEqual({ type: "select", id: "eng" });
    expect(openBotAction({ id: "new", threadId: "only", tasks: [] })).toEqual({ type: "select", id: "new" });
  });
});
