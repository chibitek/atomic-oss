// Where "is Claude signed in?" is answered. These tests inject the CLI
// runner, so they never read or mutate the developer's real credentials.
import { chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "../config.ts";
import type { ProviderInstance } from "../contracts.ts";
import { choseAnthropicProfile, claudeOwnLogin, isolateAnthropicProfile } from "./claude-auth-status.ts";
import { claudeAuthFailure, claudeEnvironment, claudeSignedIn, ClaudeDriver } from "./claude.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "testing", "fake-claude-cli.ts");

describe("claudeSignedIn", () => {
  it("uses the CLI's machine-readable auth status", async () => {
    const run = ((cli, args, options, callback) => {
      expect(cli).toBe("claude-custom");
      expect(args).toEqual(["auth", "status", "--json"]);
      expect(options).toMatchObject({ timeout: 8000, env: { PATH: "/custom/bin" } });
      callback(null, '{"loggedIn":true}');
    }) satisfies typeof import("../procs.ts").execCli;

    expect(await claudeSignedIn("claude-custom", { PATH: "/custom/bin" }, run)).toBe(true);
  });

  it("uses loggedIn:false even though the real CLI exits with code 1", async () => {
    const run = ((_cli, _args, _options, callback) => {
      callback(new Error("exit code 1"), '{"loggedIn":false,"authMethod":"none"}');
    }) satisfies typeof import("../procs.ts").execCli;

    expect(await claudeSignedIn("claude", {}, run)).toBe(false);
  });

  it("fails closed when the command has no valid status", async () => {
    const failed = ((_cli, _args, _options, callback) => {
      callback(new Error("auth status unavailable"), "");
    }) satisfies typeof import("../procs.ts").execCli;
    const malformed = ((_cli, _args, _options, callback) => {
      callback(null, "not json");
    }) satisfies typeof import("../procs.ts").execCli;

    expect(await claudeSignedIn("claude", {}, failed)).toBe(false);
    expect(await claudeSignedIn("claude", {}, malformed)).toBe(false);
  });
});

// Live 2026-10-24: Settings showed "Personal" and "GMAIL" signed in while
// their own folders had no login; Claude Code answered for them with the
// machine's expired Anthropic profile token and every turn said "Login
// expired · ... re-authenticate your Anthropic profile".
// Live 2026-11-10: the default account did the same. The `ant` CLI's profile
// held a token that expired in August; Claude Code used it, auth status said
// signed in, and Chibi stopped with "Claude needs sign-in" for three days.
describe("the machine's Anthropic profile", () => {
  it("is kept away from every Claude launch, so the CLI answers for its own login", () => {
    const env: NodeJS.ProcessEnv = { PATH: "/bin", ANTHROPIC_PROFILE: "default" };
    isolateAnthropicProfile(env, {}, "/data");
    expect(env.ANTHROPIC_PROFILE).toBeUndefined();
    expect(env.ANTHROPIC_CONFIG_DIR).toBe(join("/data", "claude-no-anthropic-profile"));
  });

  it("is applied by the launch environment itself, for the default and a named account", () => {
    const source: NodeJS.ProcessEnv = { PATH: "/bin", HOME: "/home/a", ANTHROPIC_PROFILE: "default" };
    for (const configDir of [undefined, "/home/a/.claude-personal"]) {
      const env = claudeEnvironment(undefined, source, configDir);
      expect(env.ANTHROPIC_PROFILE, String(configDir)).toBeUndefined();
      expect(env.ANTHROPIC_CONFIG_DIR, String(configDir)).toBe(join(DATA_DIR, "claude-no-anthropic-profile"));
    }
    // Chosen in the account's own settings: kept, and it is that account's sign-in.
    const chosen: NodeJS.ProcessEnv = { ANTHROPIC_PROFILE: "work" };
    expect(claudeEnvironment(undefined, { ...source, ...chosen }, "/home/a/.claude-personal", chosen)).toMatchObject({ ANTHROPIC_PROFILE: "work" });
    expect(choseAnthropicProfile(chosen)).toBe(true);
    expect(choseAnthropicProfile({})).toBe(false);
  });

  it("stays when this account's own settings name one", () => {
    const chosen: NodeJS.ProcessEnv = { ANTHROPIC_PROFILE: "work" };
    const env: NodeJS.ProcessEnv = { ...chosen };
    isolateAnthropicProfile(env, chosen, "/data");
    expect(env).toEqual({ ANTHROPIC_PROFILE: "work" });
    const folder: NodeJS.ProcessEnv = { ANTHROPIC_CONFIG_DIR: "/profiles" };
    const withFolder: NodeJS.ProcessEnv = { ...folder };
    isolateAnthropicProfile(withFolder, folder, "/data");
    expect(withFolder.ANTHROPIC_CONFIG_DIR).toBe("/profiles");
  });
});

describe("a named account's borrowed login", () => {
  const borrowed = { loggedIn: true, authMethod: "oauth_token", apiProvider: "firstParty" };
  let instance: ProviderInstance | undefined;
  afterEach(async () => {
    delete process.env.FAKE_CLAUDE_AUTH;
    await instance?.dispose();
    instance = undefined;
  });

  it("is not the account's own sign-in; the default account keeps its token login", () => {
    expect(claudeOwnLogin(borrowed, true)).toBe(false);
    expect(claudeOwnLogin(borrowed, false)).toBe(true);
    expect(claudeOwnLogin({ loggedIn: true, authMethod: "claude.ai", email: "a@b.co" }, true)).toBe(true);
    expect(claudeOwnLogin({ loggedIn: false, authMethod: "none" }, false)).toBe(false);
  });

  it("makes the driver report the account signed out, with no connectors", async () => {
    chmodSync(FAKE_CLI, 0o755);
    process.env.FAKE_CLAUDE_AUTH = "anthropic-profile";
    const create = (configDir?: string) => ClaudeDriver.create({ instanceId: configDir ? "claude-named" : "claude", displayName: "Personal",
      environment: {}, enabled: true, config: { cli: FAKE_CLI, permissionMode: "acceptEdits", ...(configDir ? { configDir } : {}) } });
    instance = await create(join(DATA_DIR, "providers", "claude-named"));
    expect(await instance.snapshot()).toMatchObject({ state: "available", authenticated: false });
    expect(await instance.accountConnectors?.()).toEqual({ state: "signed-out", connectors: [] });
    await instance.dispose();
    instance = await create();
    expect(await instance.snapshot()).toMatchObject({ state: "available", authenticated: true });
  });
});

describe("claudeAuthFailure", () => {
  const LOGIN_TEXT = "Not logged in \u00b7 Please run /login";

  it("reads the signed-out turn the CLI actually sends", () => {
    // captured from claude 2.1.263 run with an empty CLAUDE_CONFIG_DIR
    expect(claudeAuthFailure({ error: "authentication_failed", is_api_error_message: true }, LOGIN_TEXT)).toBe(true);
  });

  it("reads an expired login flagged under another error code (2026-10-24)", () => {
    // Chibi relayed this as its reply, so the class ladder never failed over
    const expired = "Login expired \u00b7 Run /login to sign in again, or re-authenticate your Anthropic profile";
    expect(claudeAuthFailure({ error: "unknown", is_api_error_message: true }, expired)).toBe(true);
    expect(claudeAuthFailure({}, expired)).toBe(false);
  });

  it("still catches a flagged frame that does not name the reason", () => {
    expect(claudeAuthFailure({ is_api_error_message: true }, LOGIN_TEXT)).toBe(true);
    expect(claudeAuthFailure({ error: "api_error" }, "401 unauthorized")).toBe(true);
  });

  it("leaves a model's own words alone", () => {
    // the flag is the gate: a reply that merely discusses logging in is a
    // reply, and must keep rendering as one
    expect(claudeAuthFailure({}, LOGIN_TEXT)).toBe(false);
    expect(claudeAuthFailure({}, "You are not logged in to npm; run npm login.")).toBe(false);
  });

  it("never calls a model the plan does not open a sign-in failure, whatever the CLI tags it (2026-11-10)", () => {
    const refused = "API Error: 403 {\"type\":\"error\",\"error\":{\"type\":\"permission_error\",\"message\":\"Your plan does not include access to claude-fable-5-2.\"}}";
    expect(claudeAuthFailure({ error: "authentication_failed", is_api_error_message: true }, refused)).toBe(false);
    expect(claudeAuthFailure({ error: "api_error", is_api_error_message: true }, refused)).toBe(false);
    // An expired login is still one.
    expect(claudeAuthFailure({ error: "authentication_failed", is_api_error_message: true },
      "API Error: 401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\",\"message\":\"OAuth token has expired.\"}}")).toBe(true);
  });

  it("leaves other api errors to the retry classifier", () => {
    expect(claudeAuthFailure({ error: "api_error", is_api_error_message: true }, "API Error (529): overloaded")).toBe(false);
  });
});
