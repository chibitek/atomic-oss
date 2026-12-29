import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
vi.mock("node:fs/promises", { spy: true });
import { formatQuestionAnswers } from "../../shared/ask-question.ts";
import type { ProviderInstance, RuntimeEvent, SendTurnInput } from "../contracts.ts";
import {
  MUSE_CODE_INSTALL, MuseCodeDriver, museAnswers, museApprovalMode, museCatalog, museChoice, museCredential, museCredentialPath,
  museLaunch, museListedFromAccount, museModelLabel, museQuestions, museServeArgs, museToolOutput, museToolStart, STATIC_MUSE_MODELS,
} from "./muse-code.ts";
import { vendorInstallerFor } from "../vendor-install.ts";

const dir = mkdtempSync(join(tmpdir(), "atomic-muse-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("Muse Code sign-in detection", () => {
  it("finds the credential store where Meta's launchers put it, on every OS", () => {
    expect(museCredentialPath({ HOME: "/home/ana" }, "linux")).toBe("/home/ana/.config/muse/auth.json");
    expect(museCredentialPath({ HOME: "/Users/ana" }, "darwin")).toBe("/Users/ana/.config/muse/auth.json");
    expect(museCredentialPath({ HOME: "/Users/ana", XDG_CONFIG_HOME: "/cfg" }, "darwin")).toBe(join("/cfg", "muse", "auth.json"));
    expect(museCredentialPath({ HOME: "/Users/ana", MUSE_AUTH_PATH: "/secure/muse.json" }, "darwin")).toBe("/secure/muse.json");
    expect(museCredentialPath({ USERPROFILE: "C:\\Users\\Ana", HOME: "/c/msys" }, "win32")).toBe(join("C:\\Users\\Ana", ".config", "muse", "auth.json"));
  });

  it("reads only whether a Meta sign-in is stored, never the token", () => {
    const file = join(dir, "auth.json");
    expect(museCredential(join(dir, "missing.json"))).toEqual({ signedIn: false });
    writeFileSync(file, JSON.stringify({ providers: { meta: { mechanism: "oauth", access_token: "secret-token-value", expires_at: 1 } } }));
    const read = museCredential(file);
    expect(read).toEqual({ signedIn: true, mechanism: "oauth" });
    expect(JSON.stringify(read)).not.toContain("secret-token-value");
    writeFileSync(file, JSON.stringify({ providers: {} }));
    expect(museCredential(file)).toEqual({ signedIn: false });
    writeFileSync(file, "{not json");
    expect(museCredential(file)).toEqual({ signedIn: false });
  });

  it("counts a model list only when it came from the account", () => {
    expect(museListedFromAccount({ providerId: "meta", source: "bundledCatalog", models: [] })).toBe(false);
    expect(museListedFromAccount({ source: "bundledCatalog", models: [{ modelId: "muse-spark-1.3" }] })).toBe(false);
    expect(museListedFromAccount({ source: "account", models: [{ modelId: "muse-wonder-1.0" }] })).toBe(true);
    expect(museListedFromAccount(null)).toBe(false);
  });
});

describe("Muse Code install", () => {
  it("installs only from Meta's own installer, on macOS, Linux and Windows", () => {
    expect(vendorInstallerFor(MUSE_CODE_INSTALL, "darwin")).toMatchObject({ url: "https://dev.meta.ai/install.sh", vendor: "Meta", verifiesDownload: true });
    expect(vendorInstallerFor(MUSE_CODE_INSTALL, "linux")).toMatchObject({ url: "https://dev.meta.ai/install.sh", vendor: "Meta" });
    expect(vendorInstallerFor(MUSE_CODE_INSTALL, "win32")).toMatchObject({ url: "https://dev.meta.ai/install.ps1", vendor: "Meta", shell: "powershell" });
    expect(MUSE_CODE_INSTALL.command?.win32).toBe("irm https://dev.meta.ai/install.ps1 | iex");
  });

  it("starts Windows' muse.cmd through cmd.exe and everything else directly", () => {
    expect(museLaunch("muse", ["serve"], "darwin")).toEqual({ command: "muse", args: ["serve"] });
    expect(museLaunch("muse", ["serve"], "linux")).toEqual({ command: "muse", args: ["serve"] });
    expect(museLaunch("muse", ["serve"], "win32", "C:\\Windows\\system32\\cmd.exe")).toEqual({
      command: "C:\\Windows\\system32\\cmd.exe", args: ["/d", "/c", "muse", "serve"],
    });
  });
});

describe("Muse Code mappings", () => {
  it("lists the account's models, labels them, and keeps a pinned one", () => {
    expect(museModelLabel("muse-spark-1.3-contributor")).toBe("Muse Spark 1.3 Contributor");
    expect(museModelLabel("muse-wonder-1.0", "Muse Wonder")).toBe("Muse Wonder");
    const listed = museCatalog({ models: [
      { modelId: "muse-spark-1.3", contextLimit: 500_000 },
      { modelId: "muse-wonder-1.0", isDefault: true },
      { modelId: "muse-spark-1.1", isActive: false },
      { modelId: "bad id with spaces" },
    ] });
    expect(listed?.options.map((option) => option.id)).toEqual(["muse-spark-1.3", "muse-wonder-1.0"]);
    expect(listed?.default).toBe("muse-wonder-1.0");
    expect(listed?.options[0]?.contextWindow).toBe(500_000);
    expect(museCatalog({ models: [] })).toBeNull();
    expect(museCatalog({ models: [{ modelId: "muse-spark-1.3" }] }, "muse-future-2")?.options[0]).toMatchObject({ id: "muse-future-2", custom: true });
    expect(STATIC_MUSE_MODELS.default).toBe("muse-wonder-1.0");
  });

  it("maps each approval level to Muse's own mode, and keeps contributor mode off", () => {
    expect(museApprovalMode("ask")).toBe("promptUnmatched");
    expect(museApprovalMode(undefined)).toBe("promptUnmatched");
    expect(museApprovalMode("auto")).toBe("onRequest");
    expect(museApprovalMode("full")).toBe("promptUnmatched");
    expect(museServeArgs("ask")).toEqual(["serve", "--trust-workspace", "--contributor-mode", "off"]);
    expect(museServeArgs("full")).toContain("--disable-sandbox");
    expect(museServeArgs("ask", "echo")).toEqual(["serve", "--trust-workspace", "--contributor-mode", "off", "--provider", "echo"]);
  });

  it("answers approvals with Muse's own choices", () => {
    const choices = [
      { choiceId: "a", decision: "approved" },
      { choiceId: "s", decision: "approvedForSession" },
      { choiceId: "d", decision: "denied" },
    ];
    expect(museChoice(choices, "allow")?.choiceId).toBe("a");
    expect(museChoice(choices, "allow", true)?.choiceId).toBe("s");
    expect(museChoice(choices, "deny")?.choiceId).toBe("d");
    expect(museChoice([{ choiceId: "x", decision: "abort" }], "deny")?.choiceId).toBe("x");
  });

  it("shows tool steps with a bounded, redacted preview", () => {
    expect(museToolStart({ itemId: "1", kind: "toolCall", status: "inProgress", tool: "shell", args: JSON.stringify({ command: "ls -la" }) }))
      .toMatchObject({ title: "shell", summary: "ls -la" });
    expect(museToolOutput({ itemId: "1", kind: "toolCall", status: "completed", exitCode: 0, visibleOutput: "ok" })).toEqual({ ok: true, output: "ok" });
    expect(museToolOutput({ itemId: "1", kind: "toolCall", status: "completed", exitCode: 2, visibleOutput: "no" }).ok).toBe(false);
    expect(museToolOutput({ itemId: "1", kind: "toolCall", status: "failed", failureReason: "denied" })).toEqual({ ok: false, output: "denied" });
  });

  it("turns Muse's questions into a card and the card's answer back into Muse's", () => {
    const questions = museQuestions([
      { id: "q1", question: "Which branch?", options: [{ label: "main" }, { label: "dev" }], selection: { mode: "single" } },
      { id: "q2", question: "Which checks?", options: [{ label: "lint" }, { label: "test" }], selection: { mode: "multiple" } },
      { id: "q3" },
    ])!;
    expect(questions.map((entry) => entry.id)).toEqual(["q1", "q2"]);
    expect(questions[1]!.question.multiSelect).toBe(true);
    const message = formatQuestionAnswers(questions.map((entry) => entry.question), [["dev"], ["lint", "test"]]);
    expect(museAnswers(message, questions)).toEqual([
      { questionId: "q1", selectedLabel: "dev" },
      { questionId: "q2", selectedLabels: ["lint", "test"] },
    ]);
    expect(museAnswers("something else", questions.slice(0, 1))).toEqual([{ questionId: "q1", freeText: "something else" }]);
  });
});

describe("Muse Code engine without the CLI", () => {
  it("keeps model discovery usable when Windows locks its scratch directory", async () => {
    const instance = await MuseCodeDriver.create({
      instanceId: "museCode", displayName: "Muse Code", enabled: true,
      environment: { HOME: dir }, config: MuseCodeDriver.decodeConfig({ cli: join(dir, "no-such-muse") }),
    });
    const cleanup = vi.mocked(fsPromises.rm).mockRejectedValueOnce(Object.assign(new Error("locked"), { code: "EPERM" }));
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(instance.refreshModels!()).resolves.toBeUndefined();
      expect(cleanup).toHaveBeenCalledWith(expect.stringContaining("atomic-muse-models-"),
        { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      expect(warning).toHaveBeenCalledWith("Muse model-list scratch cleanup failed:", "EPERM");
      expect(instance.models.default).toBe("muse-wonder-1.0");
    } finally {
      for (const [path] of cleanup.mock.calls) rmSync(path, { recursive: true, force: true });
      cleanup.mockRestore(); warning.mockRestore();
      await instance.dispose();
    }
  });
  it("says it is not installed, and offers Meta's sign-in and sign-out", async () => {
    const instance = await MuseCodeDriver.create({
      instanceId: "museCode", displayName: "Muse Code", enabled: true,
      environment: { HOME: dir }, config: MuseCodeDriver.decodeConfig({ cli: join(dir, "no-such-muse") }),
    });
    try {
      expect(await instance.snapshot()).toMatchObject({ state: "unavailable", authenticated: false });
      expect(instance.startAuthentication).toBeTypeOf("function");
      expect(instance.signOut).toBeTypeOf("function");
      expect(instance.models.default).toBe("muse-wonder-1.0");
    } finally {
      await instance.dispose();
    }
  });
});

// Against the real Muse Code CLI on its built-in offline `echo` provider: no
// account, no network, no usage. Runs when MUSE_CODE_CLI names a `muse`
// binary, for example one installed with MUSE_INSTALL_DIR=<dir>:
//   MUSE_CODE_CLI=<dir>/muse pnpm exec vitest run server/drivers/muse-code.test.ts
const cli = process.env.MUSE_CODE_CLI;
describe.skipIf(!cli)("Muse Code over MSP (real CLI, echo provider)", () => {
  const instances: ProviderInstance[] = [];
  afterAll(async () => { await Promise.all(instances.map((instance) => instance.dispose())); });

  const run = async (instance: ProviderInstance, turn: SendTurnInput) => {
    const events: RuntimeEvent[] = [];
    const done = new Promise<RuntimeEvent>((resolve) => {
      const stop = instance.adapter.onEvent((event) => {
        if (event.threadId !== turn.threadId) return;
        events.push(event);
        if (event.type === "turn.completed") { stop(); resolve(event); }
      });
    });
    await instance.adapter.sendTurn(turn);
    return { completed: await done, events };
  };
  const reply = (events: RuntimeEvent[]) => events.flatMap((event) => event.type === "item.completed" && event.itemType === "assistant_text" ? [event.text] : []).join("\n");

  it("reads an installed CLI with no Meta sign-in as installed and signed out", async () => {
    const instance = await MuseCodeDriver.create({
      instanceId: "museCode", displayName: "Muse Code", enabled: true,
      environment: { XDG_CONFIG_HOME: join(dir, "signed-out"), XDG_DATA_HOME: join(dir, "data"), XDG_STATE_HOME: join(dir, "state") },
      config: MuseCodeDriver.decodeConfig({ cli }),
    });
    instances.push(instance);
    await instance.refreshModels!();
    const snapshot = await instance.snapshot();
    expect(snapshot).toMatchObject({ state: "unavailable", authenticated: false, reason: "Sign in to Muse Code with your Meta account." });
    expect(snapshot.version).toMatch(/^\d+\.\d+\.\d+/);
    // the signed-out CLI lists nothing of its own: the known models stay
    expect(instance.models.default).toBe("muse-wonder-1.0");
  }, 60_000);

  it("runs a turn, carries the bot's instructions once, and resumes the session after a restart", async () => {
    const cwd = mkdtempSync(join(dir, "ws-"));
    const create = async () => {
      const instance = await MuseCodeDriver.create({
        instanceId: "museCode", displayName: "Muse Code", enabled: true,
        environment: { XDG_CONFIG_HOME: join(dir, "cfg"), XDG_DATA_HOME: join(dir, "data"), XDG_STATE_HOME: join(dir, "state") }, config: MuseCodeDriver.decodeConfig({ cli, provider: "echo" }),
      });
      instances.push(instance);
      return instance;
    };
    const first = await create();
    const one = await run(first, { threadId: "t1", text: "hello muse", cwd, approvalMode: "ask", systemStable: "You are Echo Bot.", systemVolatile: "" });
    expect(one.completed).toMatchObject({ ok: true });
    expect(reply(one.events)).toContain("You are Echo Bot.");
    expect(reply(one.events)).toContain("hello muse");
    const started = one.events.find((event) => event.type === "session.started") as { sessionId: string } | undefined;
    expect(started?.sessionId).toBeTruthy();
    expect(one.events.some((event) => event.type === "content.delta")).toBe(true);

    const two = await run(first, { threadId: "t1", text: "second", cwd, approvalMode: "ask", systemStable: "You are Echo Bot.", systemVolatile: "" });
    expect(two.completed).toMatchObject({ ok: true });
    expect(reply(two.events)).toContain("second");
    expect(reply(two.events)).not.toContain("You are Echo Bot.");
    expect(two.events.some((event) => event.type === "session.started")).toBe(false);

    await first.dispose(); // an app restart: the old host is gone
    const restarted = await create();
    const three = await run(restarted, { threadId: "t1", text: "third", cwd, approvalMode: "ask", resumeCursor: started!.sessionId });
    expect(three.completed).toMatchObject({ ok: true });
    expect(three.events.find((event) => event.type === "session.started")).toMatchObject({ sessionId: started!.sessionId });
    expect(reply(three.events)).toContain("third");
  }, 120_000);
});
