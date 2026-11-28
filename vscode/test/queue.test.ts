import { describe, expect, it } from "vitest";

import { enqueue, holdsSends, nextQueued, queuedPreview, removeQueued, restoredDraft, type Queued } from "../src/queue";

const item = (id: string, text = id, attachments: string[] = []): Queued<string> => ({ id, text, attachments });

describe("queued messages", () => {
  it("hold only while the bot is on a turn in an existing chat", () => {
    expect(holdsSends("working", true)).toBe(true);
    expect(holdsSends("needs-person", true)).toBe(true);
    expect(holdsSends("working", false)).toBe(false);
    for (const status of ["idle", "failed", "stalled"] as const) expect(holdsSends(status, true)).toBe(false);
  });

  it("keep their order, skip empty messages and can be removed", () => {
    let queue = enqueue(enqueue(enqueue([], item("a")), item("blank", "  ")), item("b"));
    queue = enqueue(queue, item("files", "", ["x.ts"]));
    expect(queue.map((entry) => entry.id)).toEqual(["a", "b", "files"]);
    expect(removeQueued(queue, "b").map((entry) => entry.id)).toEqual(["a", "files"]);
  });

  it("go one at a time, oldest first, after a turn ends but not after a stop", () => {
    const queue = [item("a"), item("b")];
    expect(nextQueued(queue, "idle")).toEqual({ next: item("a"), rest: [item("b")] });
    expect(nextQueued(queue, "failed").next?.id).toBe("a");
    expect(nextQueued(queue, "interrupted")).toEqual({ rest: queue });
    expect(nextQueued(queue, "working")).toEqual({ rest: queue });
    expect(nextQueued([], "idle")).toEqual({ rest: [] });
  });

  it("go back to the composer after a stop, before what is already typed", () => {
    expect(restoredDraft(["first", " second "], "typed now")).toBe("first\n\nsecond\n\ntyped now");
    expect(restoredDraft([], "")).toBe("");
  });

  it("preview the first line, or the attached files", () => {
    expect(queuedPreview("Fix the build\nthen run tests", [])).toBe("Fix the build");
    expect(queuedPreview("", ["app.ts", "lib.ts"])).toBe("app.ts, lib.ts");
    expect(queuedPreview("x".repeat(80), [], 10)).toBe(`${"x".repeat(9)}…`);
  });
});
