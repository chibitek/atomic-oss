import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { SwarmCardData } from "../../shared/swarm";

vi.mock("@/state/store", () => ({ api: vi.fn(), openThread: vi.fn(), useStore: () => ({ state: {}, dispatch: vi.fn() }) }));

const { SwarmCard, SwarmRows } = await import("./SwarmCard");

const render = (over: Partial<SwarmCardData> = {}) => renderToStaticMarkup(createElement(SwarmCard, { card: {
  version: 1, swarmId: "s1", botId: "bot", task: "Research these companies", phase: "preview", total: 20, requested: 20, parallel: 10,
  counts: { queued: 20, running: 0, done: 0, failed: 0, cancelled: 0 }, sample: ["Acme", "Globex"], ...over,
} }));

describe("SwarmCard", () => {
  it("offers Run, Edit and Cancel with the plan and a sample of the parts", () => {
    const markup = render();
    for (const text of ["Swarm: Research these companies", "20 parts", "engine picked by Atomic", "up to 10 at once", "Acme · Globex", "+18 more", ">Run</button>", ">Edit</button>", ">Cancel</button>"]) expect(markup).toContain(text);
    expect(markup).not.toContain("Retry failed");
    expect(render({ engine: "Claude Opus", requested: 30 })).toMatch(/Claude Opus.*20 of the 30 parts will run/s);
  });

  it("shows progress with Retry failed and Cancel all while it runs", () => {
    const markup = render({ phase: "running", counts: { queued: 7, running: 10, done: 2, failed: 1, cancelled: 0 } });
    for (const text of ["2 of 20 done", "10 running", "7 waiting", "1 failed", "Retry failed", "Cancel all", "Show parts"]) expect(markup).toContain(text);
    expect(markup).not.toContain(">Run</button>");
  });

  it("names what failed when it is done, and offers no Cancel", () => {
    const markup = render({ phase: "done", counts: { queued: 0, running: 0, done: 18, failed: 2, cancelled: 0 }, failed: [{ title: "Acme", reason: "x" }], failedMore: 1 });
    expect(markup).toContain("Not finished: Acme, and 1 more");
    expect(markup).not.toContain("Cancel all");
  });

  it("opens only the parts that started", () => {
    const markup = renderToStaticMarkup(createElement(SwarmRows, { botId: "bot", rows: [{ seq: 0, title: "Acme", status: "done", threadId: "t1" }, { seq: 1, title: "Globex", status: "queued" }] }));
    expect(markup.match(/<button/g)).toHaveLength(1);
  });
});
