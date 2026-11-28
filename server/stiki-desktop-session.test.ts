import { afterEach, describe, expect, it } from "vitest";

import { DesktopStikiSession } from "./stiki-desktop-session.ts";
import { onStikiSessionChange, setStikiSessionSource, stikiSession, stikiSignedIn } from "./stiki-session.ts";

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60_000;
const token = (tag: string) => `aGVhZGVy.${Buffer.from(tag).toString("base64url")}.c2ln`;
const session = (tag: string, expiresAt: number, extra: Record<string, unknown> = {}) => ({
  accessToken: token(tag),
  expiresAt,
  userId: "user-1",
  name: "Mike Smith",
  orgId: "org-1",
  orgName: "Moveen Business Solutions",
  ...extra,
});
const push = (value: unknown, requestId?: string) => ({ data: { type: "openmausbot:stiki-session", ...(requestId ? { requestId } : {}), session: value } });

afterEach(() => setStikiSessionSource(null));

describe("DesktopStikiSession", () => {
  it("is signed out until main pushes a session, and Team Rooms see it through the seam", async () => {
    const source = new DesktopStikiSession(() => true, () => NOW);
    setStikiSessionSource(source);
    let changes = 0;
    const off = onStikiSessionChange(() => changes++);
    expect(stikiSignedIn()).toBe(false);
    expect(await stikiSession().accessToken()).toBeNull();

    expect(source.receive(push(session("a", NOW + 24 * HOUR)))).toBe(true);
    expect(stikiSession().identity()).toEqual({ userId: "user-1", name: "Mike Smith", orgId: "org-1", orgName: "Moveen Business Solutions" });
    expect(await stikiSession().accessToken()).toBe(token("a"));
    expect(changes).toBe(1);

    // A refreshed token for the same person is not a sign-in change.
    source.receive(push(session("b", NOW + 24 * HOUR)));
    expect(changes).toBe(1);
    expect(await stikiSession().accessToken()).toBe(token("b"));

    source.receive(push(null));
    expect(stikiSignedIn()).toBe(false);
    expect(changes).toBe(2);
    off();
  });

  it("asks main for a current token when the one it holds is close to expiry", async () => {
    const sent: { type: string; requestId: string }[] = [];
    let source!: DesktopStikiSession;
    source = new DesktopStikiSession((message) => {
      sent.push(message);
      queueMicrotask(() => source.receive(push(session("fresh", NOW + 24 * HOUR), message.requestId)));
      return true;
    }, () => NOW);
    source.receive(push(session("old", NOW + 2 * 60_000)));
    const [first, second] = await Promise.all([source.accessToken(), source.accessToken()]);
    expect(first).toBe(token("fresh"));
    expect(second).toBe(token("fresh"));
    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe("openmausbot:stiki-token-request");
  });

  it("gives no token when main cannot supply a valid one in time", async () => {
    const source = new DesktopStikiSession(() => true, () => NOW, 10);
    source.receive(push(session("old", NOW + 10_000)));
    expect(await source.accessToken()).toBeNull();
    expect(source.identity()?.userId).toBe("user-1");
  });

  it("rejects malformed sessions and ignores other messages", () => {
    const source = new DesktopStikiSession(() => true, () => NOW);
    expect(source.receive({ data: { type: "openmausbot:phone-secret-key" } })).toBe(false);
    expect(() => source.receive(push({ ...session("a", NOW + HOUR), accessToken: "not a jwt" }))).toThrow("invalid Chibitek session message");
    expect(() => source.receive(push({ ...session("a", NOW + HOUR), userId: "" }))).toThrow();
    expect(() => source.receive(push("token"))).toThrow();
    expect(source.identity()).toBeNull();
  });

  it("keeps the token out of the identity it exposes", () => {
    const source = new DesktopStikiSession(() => true, () => NOW);
    source.receive(push(session("secret-value", NOW + HOUR)));
    expect(JSON.stringify(source.identity())).not.toContain(token("secret-value"));
  });
});

describe("DesktopStikiSession.refresh", () => {
  it("asks main for a refresh now and hands out what main answered", async () => {
    const sent: Array<Record<string, unknown>> = [];
    let source!: DesktopStikiSession;
    source = new DesktopStikiSession((message) => {
      sent.push(message);
      queueMicrotask(() => source.receive(push(session("fresh", NOW + 24 * HOUR), message.requestId)));
      return true;
    }, () => NOW);
    expect(await source.refresh()).toBeNull();
    expect(sent).toHaveLength(0);
    source.receive(push(session("stale", NOW + 24 * HOUR)));
    expect(await source.refresh()).toBe(token("fresh"));
    expect(sent).toEqual([{ type: "openmausbot:stiki-token-request", requestId: expect.any(String), refresh: true }]);
    // A plain token read hours before expiry does not ask main at all.
    expect(await source.accessToken()).toBe(token("fresh"));
    expect(sent).toHaveLength(1);
  });
});
