import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-omb.ts";

it("a page on another origin cannot drive a mutating route of the running server", async () => {
  const fixture = await launchVerificationServer();
  const url = `${fixture.info.url}/api/bots`;
  const body = JSON.stringify({ name: "Boundary bot" });
  const count = async () => ((await (await fetch(`${url}?messages=0`)).json()) as { bots: unknown[] }).bots.length;
  try {
    const before = await count();

    // A cross-origin "simple" POST: no preflight, JSON smuggled as text.
    const simple = await fetch(url, { method: "POST", headers: { "content-type": "text/plain", origin: "http://localhost:3000" }, body });
    expect(simple.status).toBe(415);
    expect(simple.headers.get("x-content-type-options")).toBe("nosniff");

    const crossSite = await fetch(url, {
      method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "cross-site", origin: "https://example.com" }, body,
    });
    expect(crossSite.status).toBe(403);

    const otherPort = await fetch(url, {
      method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-site", origin: "http://127.0.0.1:1" }, body,
    });
    expect(otherPort.status).toBe(403);
    expect(await count()).toBe(before);

    const cli = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body });
    expect(cli.ok).toBe(true);
    const app = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", origin: fixture.info.url },
      body: JSON.stringify({ name: "Boundary bot two" }),
    });
    expect(app.ok).toBe(true);
    expect(await count()).toBe(before + 2);
  } finally {
    await fixture.close();
  }
}, 120_000);
