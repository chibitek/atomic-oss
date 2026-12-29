import { afterEach, describe, expect, it, vi } from "vitest";
import { CONTROL_EXPIRED_TEXT, controlUnconfirmedText, createControlClient } from "./control-client.ts";

const options = { url: "http://control.test/state", token: "fixture-token" };
const unavailable = { held: true, helpOpen: false };
/** Held, but never blamed on a person. */
const unconfirmed = (cause: string) => ({ ...unavailable, unconfirmed: true, blockedReason: controlUnconfirmedText(cause) });

afterEach(() => vi.restoreAllMocks());

describe("computer control client", () => {
  it("preserves a held state's custom blocked reason", async () => {
    const state = { held: true, helpOpen: true, blockedReason: "Another task owns this computer." };
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json(state));
    const client = createControlClient({ ...options, fetchImpl });

    expect(client.configured).toBe(true);
    await expect(client.state()).resolves.toEqual(state);
    expect(fetchImpl).toHaveBeenCalledWith(options.url, expect.objectContaining({
      headers: { authorization: "Bearer fixture-token", "content-type": "application/json" },
    }));
  });

  it.each([null, {}, [], { helpOpen: true }, { held: "false" }, { held: 0 }])(
    "fails closed for malformed state %j",
    async (body) => {
      const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(body));
      await expect(createControlClient({ ...options, fetchImpl }).state()).resolves.toEqual(unconfirmed("unreadable answer"));
    },
  );

  it("fails closed when the response is not JSON", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => new Response("invalid JSON"));
    await expect(createControlClient({ ...options, fetchImpl }).state()).resolves.toEqual(unconfirmed("unreadable answer"));
  });

  it.each([401, 403, 500])("fails closed for HTTP %i", async (status) => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ held: false }, { status }));
    await expect(createControlClient({ ...options, fetchImpl }).state()).resolves.toEqual(
      status === 500 ? unconfirmed("HTTP 500") : { ...unavailable, unconfirmed: true, blockedReason: CONTROL_EXPIRED_TEXT });
    expect(fetchImpl).toHaveBeenCalledTimes(status === 500 ? 2 : 1);
  });

  it("fails closed when the request rejects", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"));
    await expect(createControlClient({ ...options, fetchImpl }).state()).resolves.toEqual(unconfirmed("no connection"));
  });

  it("asks again after a check the busy server did not answer in time", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"))
      .mockResolvedValueOnce(Response.json({ held: false, helpOpen: false }));
    await expect(createControlClient({ ...options, fetchImpl }).state()).resolves.toEqual({ held: false, helpOpen: false });
  });

  it("asks again with the new token when it rotated under the request", async () => {
    let token = "old";
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
      const sent = (init!.headers as Record<string, string>).authorization;
      token = "new";
      return sent === "Bearer new" ? Response.json({ held: false, helpOpen: false }) : Response.json({}, { status: 401 });
    });
    await expect(createControlClient({ url: options.url, token: () => token, fetchImpl }).state()).resolves.toEqual({ held: false, helpOpen: false });
  });

  it("never says a person took control when no person did", () => {
    for (const text of [CONTROL_EXPIRED_TEXT, controlUnconfirmedText("no answer in time")]) {
      expect(text).toContain("NOT performed");
      expect(text).toContain("does not mean a person has taken control");
    }
  });

  it("ignores non-string blocked reasons without changing a valid state", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      held: false, helpOpen: false, blockedReason: { message: "untrusted" },
    }));
    await expect(createControlClient({ ...options, fetchImpl }).state()).resolves.toEqual({
      held: false, helpOpen: false,
    });
  });

  it.each([{ url: "", token: options.token }, { url: options.url, token: "" }])(
    "stays disengaged without complete configuration %j",
    async (configuration) => {
      const fetchImpl = vi.fn<typeof fetch>();
      const client = createControlClient({ ...configuration, fetchImpl });
      expect(client.configured).toBe(false);
      await expect(client.state(true)).resolves.toEqual({ held: false, helpOpen: false });
      await expect(client.requestHelp("fixture request")).resolves.toBeNull();
      await client.expireHelp("fixture-request");
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it("caches for 750 ms and refreshes immediately when requested", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
    const released = { held: false, helpOpen: false };
    const held = { ...unavailable, blockedReason: "Computer reserved." };
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(released))
      .mockResolvedValueOnce(Response.json(held))
      .mockResolvedValueOnce(Response.json(released));
    const client = createControlClient({ ...options, fetchImpl });

    await expect(client.state()).resolves.toEqual(released);
    now.mockReturnValue(10_749);
    await expect(client.state()).resolves.toEqual(released);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now.mockReturnValue(10_750);
    await expect(client.state()).resolves.toEqual(held);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await expect(client.state(true)).resolves.toEqual(released);
    await expect(client.state()).resolves.toEqual(released);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
});
