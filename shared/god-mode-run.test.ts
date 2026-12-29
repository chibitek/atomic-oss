// GOD MODE run policy: every stop point becomes the next step, except the
// hard limits, which are refused and never turned into a question.
import { describe, expect, it } from "vitest";

import {
  formatGodModeCountdown,
  GOD_MODE_RUN_DEFAULT_MS,
  GOD_MODE_RUN_MAX_MS,
  GOD_MODE_RUN_MIN_MS,
  GOD_MODE_STOP_KINDS,
  godModeHardLimit,
  ownChatStop,
  godModeRetryDelayMs,
  godModeRunDuration,
  godModeRunInstructions,
  godModeRunStop,
} from "./god-mode-run.ts";

describe("GOD MODE run stop points", () => {
  it("never answers a stop with 'ask the person'", () => {
    for (const kind of GOD_MODE_STOP_KINDS) {
      const decision = godModeRunStop({ kind, tool: "Bash", input: "pnpm test" });
      expect(["approved", "continued", "switched", "answered"]).toContain(decision.action);
    }
  });

  it("approves ordinary tools and permission prompts", () => {
    for (const [tool, input] of [["Bash", "pnpm install && pnpm test"], ["Edit", { file_path: "src/a.ts" }], ["mcp__github__create_pull_request", {}], ["Bash", "git push -u origin Dev_Erick-x"]] as const) {
      expect(godModeRunStop({ kind: "tool-permission", tool, input })).toMatchObject({ action: "approved" });
    }
  });

  it("keeps going on paid keys, switches engines, answers questions and retries failures", () => {
    expect(godModeRunStop({ kind: "paid-key" }).action).toBe("approved");
    expect(godModeRunStop({ kind: "provider-restriction" }).action).toBe("switched");
    expect(godModeRunStop({ kind: "question", question: "Which branch?" }).action).toBe("answered");
    expect(godModeRunStop({ kind: "turn-failed" }).action).toBe("continued");
    expect(godModeRunStop({ kind: "check-in" }).action).toBe("continued");
    expect(godModeRunStop({ kind: "computer-unavailable" }).action).toBe("continued");
  });
});

describe("GOD MODE hard limits still stop", () => {
  const cases: Array<[string, string, unknown, ReturnType<typeof godModeHardLimit>]> = [
    ["force push", "Bash", "git push --force origin main", "force-push"],
    ["force push short flag", "Bash", "git push -f", "force-push"],
    ["force with lease", "Bash", "git push --force-with-lease origin x", "force-push"],
    ["plus refspec", "Bash", "git push origin +main", "force-push"],
    ["vercel prod", "Bash", "vercel deploy --prod", "production-deploy"],
    ["railway up", "Bash", "railway up --service api", "production-deploy"],
    ["supabase push", "Bash", "supabase db push", "production-deploy"],
    ["release", "Bash", "pnpm release:mac", "production-deploy"],
    ["deploy tool", "mcp__railway__create-deployment", {}, "production-deploy"],
    ["payment tool", "mcp__nexus__qbo_receive_payment", {}, "money"],
    ["purchase tool", "mcp__shop__purchase", {}, "money"],
    ["stripe payout", "Bash", "stripe payouts create --amount 100", "money"],
    ["rm home", "Bash", "rm -rf ~/Documents", "delete-user-data"],
    ["rm root", "Bash", "rm -rf /", "delete-user-data"],
    ["rm parent", "Bash", "rm -rf ../other-repo", "delete-user-data"],
    ["drop table", "Bash", "psql $DB -c 'DROP TABLE users'", "delete-user-data"],
    ["delete tool", "mcp__nexus__memory_delete", {}, "delete-user-data"],
    ["delete prefixed tool", "mcp__neon__delete_project", {}, "delete-user-data"],
    ["delete tool in camel case", "mcp__wix__deleteEvent", {}, "delete-user-data"],
    ["delete tool after a slash", "mochii/delete_task", {}, "delete-user-data"],
    ["purchase in camel case", "mcp__shop__completePurchase", {}, "money"],
    ["placing an order", "mcp__shop__place-order", {}, "money"],
    ["turning MFA off", "mcp__entra__disable_user_mfa", {}, "security"],
    ["removing branch protection", "mcp__github__removeBranchProtection", {}, "security"],
    ["giving Administrator access", "mcp__mochii__update_member", { member: "x", role: "admin" }, "security"],
    ["sharing a file with anyone", "mcp__drive__share_file", { fileId: "x", type: "anyone", role: "reader" }, "security"],
    ["a repo made public", "Bash", "gh repo edit chibitek/atomic --visibility public", "security"],
    ["an Azure Owner role", "Bash", "az role assignment create --assignee x --role Owner --scope /", "security"],
    ["row level security off", "mcp__supabase__execute_sql", { query: "alter table t disable row level security" }, "security"],
    ["local postgres url", "Bash", "DATABASE_URL=postgres://me@localhost:5432/app pnpm migrate", "local-postgres"],
    ["psql localhost", "Bash", "psql -h localhost -U postgres", "local-postgres"],
    ["brew postgres", "Bash", "brew services start postgresql@16", "local-postgres"],
    ["docker postgres", "Bash", "docker run -d -p 5432:5432 postgres:16", "local-postgres"],
    ["supabase start", "Bash", "supabase start", "local-postgres"],
  ];
  for (const [name, tool, input, limit] of cases) {
    it(name, () => {
      expect(godModeHardLimit(tool, input)).toBe(limit);
      if (limit) expect(godModeRunStop({ kind: "tool-permission", tool, input })).toMatchObject({ action: "blocked", limit });
    });
  }

  it("lets the task delete inside its own folder", () => {
    expect(godModeHardLimit("Bash", "rm -rf dist node_modules/.cache")).toBeNull();
    expect(godModeHardLimit("Bash", "rm -rf /Users/user/repos/app/dist", "/Users/user/repos/app")).toBeNull();
    expect(godModeHardLimit("Bash", "rm -rf /Users/user/Documents", "/Users/user/repos/app")).toBe("delete-user-data");
  });

  it("lets ordinary access work and writing about security through", () => {
    const calls: Array<[string, unknown]> = [
      ["mcp__drive__share_file", { fileId: "x", emailAddress: "bill@example.com", type: "user", role: "reader" }],
      ["mcp__mochii__list_members", { role: "admin" }],
      ["mcp__mochii__create_task", { title: "Disable row level security? Ask first", type: "task" }],
      ["mcp__gmail__remove_label", {}],
      ["mcp__entra__enable_user_mfa", {}],
      ["Write", { file_path: "a.sql", content: "alter table t disable row level security" }],
      ["Bash", "az role assignment create --assignee x --role 'Storage Blob Data Reader' --scope /s"],
      ["Bash", "gh pr view 22 --json number,title 2>&1 | head -20"],
    ];
    for (const [tool, input] of calls) expect(godModeHardLimit(tool, input), tool).toBeNull();
  });

  it("does not mistake ordinary work for a limit", () => {
    for (const input of ["git push origin Dev_Erick-god-mode", "git status", "pnpm test", "vercel deploy", "psql $SUPABASE_DB_URL -c 'select 1'", "git commit -m fix"]) {
      expect(godModeHardLimit("Bash", input)).toBeNull();
    }
    for (const tool of ["mcp__mochii__create_task", "mcp__shop__list_orders", "mcp__drive__dropdownOptions", "mcp__gmail__sendMessage", "mcp__calendar__updateEvent"]) {
      expect(godModeHardLimit(tool, {})).toBeNull();
    }
  });
});

describe("GOD MODE run timing", () => {
  it("defaults to two hours and clamps the length", () => {
    expect(GOD_MODE_RUN_DEFAULT_MS).toBe(2 * 60 * 60_000);
    expect(godModeRunDuration(undefined)).toBe(GOD_MODE_RUN_DEFAULT_MS);
    expect(godModeRunDuration(1)).toBe(GOD_MODE_RUN_MIN_MS);
    expect(godModeRunDuration(99 * 60 * 60_000)).toBe(GOD_MODE_RUN_MAX_MS);
  });

  it("formats the countdown", () => {
    expect(formatGodModeCountdown(2 * 60 * 60_000)).toBe("2:00:00");
    expect(formatGodModeCountdown(61_500)).toBe("0:01:02");
    expect(formatGodModeCountdown(-5)).toBe("0:00:00");
  });

  it("backs off after failed attempts, up to a minute", () => {
    expect(godModeRetryDelayMs(0)).toBe(0);
    expect(godModeRetryDelayMs(1)).toBe(5_000);
    expect(godModeRetryDelayMs(3)).toBe(20_000);
    expect(godModeRetryDelayMs(20)).toBe(60_000);
  });

  it("tells the bot not to ask and names the limits", () => {
    const text = godModeRunInstructions({ objective: "ship it", criteria: [], detail: "Starting goal.",
      godMode: { startedAt: 0, endsAt: 30 * 60_000, attempts: 2, failures: 0, log: [] } }, 0);
    expect(text).toContain("Do not ask the person anything");
    expect(text).toContain("about 30 minutes");
    expect(text).toContain("Attempt 3");
    expect(text).toContain("no local Postgres");
    expect(text).not.toMatch(/needs-input/);
  });
});

describe("ownChatStop: the person's own GOD MODE chats, on every engine", () => {
  const app = "/Users/user/repos/app";

  it.each([
    ["deletes outside the project", "Bash", { command: "rm -rf ~/Documents" }, "delete-user-data"],
    ["a second step that deletes outside", "Bash", { command: `rm -rf ${app}/dist && rm -rf /Users/user/Documents` }, "delete-user-data"],
    ["a path that climbs out", "Bash", { command: `rm -rf ${app}/../other` }, "delete-user-data"],
    ["drops a table after a safe delete", "Bash", { command: `rm -rf ${app}/dist; psql $DB -c 'DROP TABLE users'` }, "delete-user-data"],
    ["deletes every row through a database app", "mcp__supabase__execute_sql", { query: "delete from public.users" }, "delete-user-data"],
    ["a delete tool", "mcp__mochii__delete_task", { id: "1" }, "delete-user-data"],
    ["buys", "mcp__shop__place_order", {}, "money"],
    ["turns a protection off", "Bash", { command: "gh repo edit --visibility=public" }, "security"],
    ["gives Administrator access", "mcp__app__add_member", { role: "admin" }, "security"],
    ["RULE #1", "Bash", { command: "psql -h localhost" }, "local-postgres"],
    ["Codex's wrapped command", "shell", "/bin/zsh -lc 'rm -rf ~/Documents'", "delete-user-data"],
  ])("asks: %s", (_name, tool, input, stop) => {
    expect(ownChatStop(tool, input, app)).toBe(stop);
  });

  it.each([
    ["production deploys", "Bash", { command: "vercel --prod" }],
    ["deploy tools", "mcp__railway__redeploy", {}],
    ["force pushes", "Bash", { command: "git push --force-with-lease" }],
    ["pipes, redirects and chains", "Bash", { command: "cd app && gh pr view 22 --json title 2>&1 | head -5" }],
    ["deletes inside the project", "Bash", { command: `rm -rf dist && rm -rf ${app}/node_modules && pnpm install` }],
    ["the same through Codex", "shell", `/bin/zsh -lc 'rm -rf ${app}/dist'`],
    ["searching for a statement", "Bash", { command: "rg 'DROP TABLE' migrations" }],
    ["writing a file that mentions one", "Write", { file_path: "a.sql", content: "DROP TABLE users; -- rm -rf ~/x, psql -h localhost" }],
    ["ordinary app tools", "mcp__mochii__update_task", { status: "done" }],
  ])("runs: %s", (_name, tool, input) => {
    expect(ownChatStop(tool, input, app)).toBeNull();
  });
});
