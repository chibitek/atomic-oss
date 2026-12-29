import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ThreadConcurrencySettings } from "./ThreadConcurrencySettings";

const fixture = vi.hoisted(() => ({ limit: undefined as number | undefined, parts: undefined as number | undefined }));
const select = (id: string) => renderToStaticMarkup(createElement(ThreadConcurrencySettings)).match(new RegExp(`<select id="${id}".*?</select>`, "s"))![0];
vi.mock("@/state/store", () => ({
  api: vi.fn(),
  useStore: () => ({ state: { config: { threads: fixture.limit === undefined ? undefined : { maxConcurrentPerBot: fixture.limit, swarmParallel: fixture.parts } } }, dispatch: vi.fn() }),
}));

describe("ThreadConcurrencySettings", () => {
  it("keeps three as the legacy default and offers one through ten", () => {
    fixture.limit = undefined;
    const markup = renderToStaticMarkup(createElement(ThreadConcurrencySettings));
    const threads = select("thread-concurrency");
    expect(threads).toContain('value="3" selected=""');
    expect(threads.match(/<option /g)).toHaveLength(10);
    expect(threads).toContain('value="10"');
    expect(markup).toContain("Extra messages queue until a slot opens.");
    expect(markup).toContain("Maximum running threads per bot");
  });
  it("shows the confirmed server value", () => {
    fixture.limit = 10;
    expect(select("thread-concurrency")).toContain('value="10" selected=""');
  });
  it("leaves swarm parts automatic until the person picks a number", () => {
    fixture.limit = 3;
    expect(select("swarm-parallel")).toContain('value="auto" selected=""');
    fixture.parts = 6;
    expect(select("swarm-parallel")).toContain('value="6" selected=""');
  });
});
