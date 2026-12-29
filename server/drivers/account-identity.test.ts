// Who an engine is signed in as (server/drivers/account-identity.ts): read
// from the file the vendor's own CLI wrote at sign-in, display fields only.
// Every file here is a fixture in a temporary folder; no real login is read.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DriverCreateInput, ProviderDriver, ProviderInstance, ProviderSnapshot } from "../contracts.ts";
import { cursorAccount, geminiAccount, grokAccount, withAccountIdentity } from "./account-identity.ts";

let home = "";
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "omb-account-identity-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

function write(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
}

describe("grokAccount", () => {
  const login = (email: unknown) => ({ key: "fixture-not-a-key", auth_mode: "oidc", email, team_id: "team-fixture", refresh_token: "fixture-not-a-token" });

  it("reads the email of the login in this account's own GROK_HOME", () => {
    write(join(home, "auth.json"), { "https://auth.fixture.test::client": login("work@example.test") });
    expect(grokAccount({ GROK_HOME: home })).toEqual({ email: "work@example.test" });
  });

  it("falls back to ~/.grok and never returns a token or key field", () => {
    write(join(home, ".grok", "auth.json"), { issuer: login("home@example.test") });
    const account = grokAccount({ HOME: home });
    expect(account).toEqual({ email: "home@example.test" });
    expect(JSON.stringify(account)).not.toContain("fixture-not-a");
  });

  it("names nobody when the file is missing, unreadable, or names two people", () => {
    expect(grokAccount({ GROK_HOME: home })).toBeUndefined();
    write(join(home, "auth.json"), "{ not json");
    expect(grokAccount({ GROK_HOME: home })).toBeUndefined();
    write(join(home, "auth.json"), { a: login("one@example.test"), b: login("two@example.test") });
    expect(grokAccount({ GROK_HOME: home })).toBeUndefined();
  });

  it("refuses a value that is not a plain email", () => {
    for (const email of ["not-an-email", "a@b.test\nsigned out", `${"x".repeat(250)}@example.test`, 42, null]) {
      write(join(home, "auth.json"), { issuer: login(email) });
      expect(grokAccount({ GROK_HOME: home })).toBeUndefined();
    }
  });
});

describe("cursorAccount", () => {
  it("reads the email and team the Cursor CLI recorded at sign-in", () => {
    write(join(home, ".cursor", "cli-config.json"), { version: 1, authInfo: { email: "dev@example.test", teamName: "Example Team", userId: 7, authId: "fixture" } });
    expect(cursorAccount({ HOME: home })).toEqual({ email: "dev@example.test", organization: "Example Team" });
  });

  it("says API key, not a stale login's email, when the engine runs on a key", () => {
    write(join(home, ".cursor", "cli-config.json"), { authInfo: { email: "old@example.test" } });
    expect(cursorAccount({ HOME: home, CURSOR_API_KEY: "fixture-not-a-key" })).toEqual({ method: "api-key" });
    expect(cursorAccount({ HOME: home, CURSOR_AUTH_TOKEN: "fixture-not-a-token" })).toBeUndefined();
  });

  it("names nobody without a recorded sign-in", () => {
    expect(cursorAccount({ HOME: home })).toBeUndefined();
    write(join(home, ".cursor", "cli-config.json"), { version: 1 });
    expect(cursorAccount({ HOME: home })).toBeUndefined();
  });
});

describe("geminiAccount", () => {
  it("reads the active Google account, and nothing when none is active", () => {
    write(join(home, ".gemini", "google_accounts.json"), { active: "person@example.test", old: ["before@example.test"] });
    expect(geminiAccount({ HOME: home })).toEqual({ email: "person@example.test" });
    write(join(home, ".gemini", "google_accounts.json"), { active: null, old: ["before@example.test"] });
    expect(geminiAccount({ HOME: home })).toBeUndefined();
  });

  it("says API key when Gemini runs on one", () => {
    write(join(home, ".gemini", "google_accounts.json"), { active: "person@example.test" });
    expect(geminiAccount({ HOME: home, GEMINI_API_KEY: "fixture-not-a-key" })).toEqual({ method: "api-key" });
  });
});

describe("withAccountIdentity", () => {
  function driver(snapshot: ProviderSnapshot): { driver: ProviderDriver<object>; input: DriverCreateInput<object> } {
    const models = { default: "m", options: [{ id: "m", label: "M" }] };
    const instance = {
      instanceId: "fixture", driverKind: "grokAgent", displayName: "Fixture", enabled: true,
      get models() { return models; },
      snapshot: async () => snapshot,
    } as unknown as ProviderInstance;
    return {
      driver: { driverKind: "grokAgent", metadata: { displayName: "Fixture" }, decodeConfig: () => ({}), defaultConfig: () => ({}), models, create: async () => instance },
      input: { instanceId: "fixture", displayName: "Fixture", environment: { GROK_HOME: home }, enabled: true, config: {} },
    };
  }

  it("adds the account to a signed-in snapshot, from this instance's environment", async () => {
    write(join(home, "auth.json"), { issuer: { email: "work@example.test" } });
    const { driver: base, input } = driver({ state: "available", authenticated: true, version: "1" });
    const instance = await withAccountIdentity(base, grokAccount).create(input);
    expect(await instance.snapshot()).toEqual({ state: "available", authenticated: true, version: "1", account: { email: "work@example.test" } });
    expect(instance.models.default).toBe("m");
  });

  it("leaves a signed-out snapshot, and a driver's own account, as they are", async () => {
    write(join(home, "auth.json"), { issuer: { email: "work@example.test" } });
    const signedOut = driver({ state: "available", authenticated: false });
    expect(await (await withAccountIdentity(signedOut.driver, grokAccount).create(signedOut.input)).snapshot()).toEqual({ state: "available", authenticated: false });
    const own = driver({ state: "available", authenticated: true, account: { organization: "Reported by the CLI" } });
    expect((await (await withAccountIdentity(own.driver, grokAccount).create(own.input)).snapshot()).account).toEqual({ organization: "Reported by the CLI" });
  });

  it("never fails a snapshot because the identity could not be read", async () => {
    const { driver: base, input } = driver({ state: "available", authenticated: true });
    const instance = await withAccountIdentity(base, () => { throw new Error("unreadable"); }).create(input);
    expect(await instance.snapshot()).toEqual({ state: "available", authenticated: true });
  });
});
