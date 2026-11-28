import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Bot } from "@/state/store";
import { watchTask } from "./WatchAlongView";
import { WatchPlayer } from "./WatchPlayer";

const bot = (tasks: NonNullable<Bot["tasks"]>, threadId = "t1"): Bot => ({
  id: "chibi", threadId, name: "Chibi", title: "", description: "", notifications: true,
  color: "green", unread: false, messages: [], modelSelection: { instanceId: "fake", model: "test" }, tasks,
});

describe("watchTask", () => {
  it("returns the current task only when it is a watch thread with a video", () => {
    const watch = { threadId: "t1", title: "Watch", createdAt: 1, kind: "watch" as const, watch: { videoId: "dQw4w9WgXcQ", startS: 5 } };
    expect(watchTask(bot([watch]))).toBe(watch);
    expect(watchTask(bot([watch], "t2"))).toBeNull();
    expect(watchTask(bot([{ threadId: "t1", title: "Chat", createdAt: 1 }]))).toBeNull();
    expect(watchTask(bot([{ threadId: "t1", title: "Odd", createdAt: 1, kind: "watch" }]))).toBeNull();
  });
});

describe("WatchPlayer", () => {
  it("renders an empty host for the IFrame API and loads nothing during render", () => {
    const markup = renderToStaticMarkup(createElement(WatchPlayer, { video: { videoId: "dQw4w9WgXcQ", startS: 0 } }));
    expect(markup).toBe('<div class="size-full [&amp;&gt;iframe]:size-full"></div>');
  });
});
