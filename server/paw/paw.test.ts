import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseManagedPreferences } from "../../electron/managed-prefs.mjs";
import { preCheck, PrimaryBotStore, PrimaryBotSweeper, type PreCheckInput } from "../primary-bot.ts";
import { ChangeRequestStore, fileQueued, parseFiledTaskId, parseProposal, scanDrift, scanProposals, taskDraft, PAW_MOCHII_PROJECT_ID, PAW_MOCHII_SECTION_ID, type MochiiTaskDraft } from "./change-requests.ts";
import { estimateTokens, mergeView, pawSystemPrompt, planLoad, rulesFor } from "./loader.ts";
import { globToRegExp, normalizeManifest, ownerOf, parseManifest, serializeManifest, staleFiles } from "./manifest.ts";
import { PawService } from "./service.ts";
import { scanPersonalFiles } from "./personal-scan.ts";
import { chooseSource, LocalFolderSource, NexusSource, pullLayers } from "./sync.ts";
import { chibitekTemplate, emptyTemplate, parseTemplateJson, chooseTemplateName } from "./templates.ts";
import { applyInterview, defaultPawRoot, ensureWorkspace, isWritable, listFiles, readManifest, readText, writeRaw } from "./workspace.ts";
import { CLI_TOOLS, pointerPath, renderPointer, writeCliPointer } from "./wiring.ts";

const ERICK = "support@example.invalid";
const STAFF = "dana@example.invalid";
let home: string;
let root: string;
let dataDir: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "paw-home-"));
  root = defaultPawRoot(home);
  dataDir = join(home, ".atomic-app");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const manifestWith = (extra: Record<string, unknown> = {}) => normalizeManifest({
  organization: { name: "Chibitek", template: "chibitek" },
  owners: { org: ERICK, departments: { "sales-and-marketing": ERICK } },
  departments: [{ id: "sales-and-marketing", name: "Sales and Marketing" }, { id: "development", name: "Development" }],
  policies: ["org/policies/**"],
  overridable: ["voice.md"],
  budget: { tokens: 6000 },
  load: [
    { job: "default", files: ["org/company.md", "org/policies/**", "departments/{department}/CONTEXT.md", "me/about-me.md"] },
    { job: "sales-email", match: ["sales email", "prospect"], files: ["org/brand/**", "departments/sales-and-marketing/voice.md", "departments/sales-and-marketing/templates/**"] },
  ],
  ...extra,
});

describe("layout", () => {
  it("is ~/workspace/PAW under the home folder on every OS", () => {
    expect(defaultPawRoot("/Users/dana")).toBe(join("/Users/dana", "workspace", "PAW"));
    expect(defaultPawRoot("C:\\Users\\dana")).toBe(join("C:\\Users\\dana", "workspace", "PAW"));
  });

  it("creates org, departments, me (projects, personal), paw.yaml and ~/repos from the empty template", () => {
    const result = ensureWorkspace(root, emptyTemplate(), { home });
    expect(result.created).toBe(true);
    for (const folder of ["org", "departments", "me", "me/projects", "me/personal"]) expect(existsSync(join(root, folder))).toBe(true);
    expect(existsSync(join(home, "repos"))).toBe(true);
    expect(readManifest(root).organization.template).toBe("empty");
    // nobody owns the empty template's layers, so nothing is locked
    expect(isWritable(root, "org/company.md")).toBe(true);
  });

  it("never overwrites a file that is already there", () => {
    ensureWorkspace(root, emptyTemplate(), { home });
    writeRaw(root, "org/company.md", "Mine");
    ensureWorkspace(root, chibitekTemplate(), { home });
    expect(readText(root, "org/company.md")).toBe("Mine");
  });

  it("locks org and department files for staff and leaves them writable for the owner", () => {
    ensureWorkspace(root, chibitekTemplate(), { home, personEmail: STAFF });
    expect(isWritable(root, "org/brand/brand-rules.md")).toBe(false);
    expect(isWritable(root, "departments/development/CONTEXT.md")).toBe(false);
    ensureWorkspace(root, chibitekTemplate(), { home, personEmail: ERICK });
    expect(isWritable(root, "org/brand/brand-rules.md")).toBe(true);
  });

  it("the Chibitek template carries the brand rules and Erick as owner of org and every department", () => {
    const template = chibitekTemplate();
    expect(template.manifest.owners.org).toBe(ERICK);
    expect(Object.keys(template.manifest.owners.departments).sort()).toEqual(["back-office", "creative", "development", "sales-and-marketing", "service-desk"]);
    const rules = template.files["org/brand/brand-rules.md"]!;
    for (const rule of ["Chibitek", "Administrator", "emojis", "em dashes", "Mochii", "Chibi", "We make IT effortless"]) expect(rules).toContain(rule);
    expect(Object.values(template.files).join("")).not.toContain("\u2014");
  });

  it("round-trips paw.yaml and survives a broken one", () => {
    const manifest = chibitekTemplate().manifest;
    expect(parseManifest(serializeManifest(manifest))).toEqual(manifest);
    expect(parseManifest("::: not yaml [").version).toBe(1);
    expect(normalizeManifest({ budget: { tokens: 10 } }).budget.tokens).toBe(500);
  });
});

describe("setup interview", () => {
  it("writes me/about-me.md and joins a listed department", () => {
    ensureWorkspace(root, chibitekTemplate(), { home, personEmail: STAFF });
    const result = applyInterview(root, {
      name: "Dana Lee", role: "Technician", department: "service-desk", company: "Chibitek",
      goals: "Close tickets faster", workingStyle: "Short answers \u2014 please",
    }, { personEmail: STAFF, now: new Date("2026-10-02T12:00:00Z") });
    expect(result.departments).toEqual(["service-desk"]);
    const about = readText(root, "me/about-me.md")!;
    expect(about).toContain("**Name:** Dana Lee");
    expect(about).toContain("**Department:** Service Desk");
    expect(about).toContain("Close tickets faster");
    expect(about).not.toContain("\u2014");
  });

  it("adds a new department only when the organization has no owner (empty template)", () => {
    ensureWorkspace(root, emptyTemplate(), { home });
    expect(applyInterview(root, { department: "Accounting" }).departments).toEqual(["accounting"]);
    expect(readManifest(root).departments).toEqual([{ id: "accounting", name: "Accounting" }]);
    expect(existsSync(join(root, "departments", "accounting", "CONTEXT.md"))).toBe(true);

    const other = join(home, "other");
    ensureWorkspace(other, chibitekTemplate(), { home });
    expect(applyInterview(other, { department: "Astronauts" }).departments).toEqual([]);
    expect(readManifest(other).departments.map((department) => department.id)).not.toContain("astronauts");
  });
});

describe("merge and policy lock", () => {
  const files = [
    "org/company.md", "org/policies/ai-use.md", "org/brand/voice.md",
    "departments/sales-and-marketing/voice.md", "departments/sales-and-marketing/CONTEXT.md", "departments/development/CONTEXT.md",
    "me/about-me.md", "me/voice.md", "me/ai-use.md", "me/personal/diary.md",
  ];

  it("orders org, department, me and lets the closest overridable file win", () => {
    const view = mergeView(files, manifestWith(), { departments: ["sales-and-marketing"] });
    const paths = view.map((entry) => entry.path);
    expect(paths.indexOf("org/company.md")).toBeLessThan(paths.indexOf("departments/sales-and-marketing/CONTEXT.md"));
    expect(paths.indexOf("departments/sales-and-marketing/CONTEXT.md")).toBeLessThan(paths.indexOf("me/about-me.md"));
    // voice.md: the person's copy wins over the department's and the org's
    expect(paths.filter((path) => path.endsWith("voice.md"))).toEqual(["me/voice.md"]);
    // a department the person did not join is not in the view
    expect(paths).not.toContain("departments/development/CONTEXT.md");
  });

  it("never lets a closer layer override a policy", () => {
    const view = mergeView(files, manifestWith({ overridable: ["voice.md", "ai-use.md"] }), { departments: ["sales-and-marketing"] });
    const paths = view.map((entry) => entry.path);
    expect(paths).toContain("org/policies/ai-use.md");
    expect(paths).not.toContain("me/ai-use.md");
  });

  it("keeps me/personal/ out of every company bot and gives the Private Bot only the person's own layer", () => {
    const company = mergeView(files, manifestWith(), { departments: ["sales-and-marketing"] }).map((entry) => entry.path);
    expect(company.some((path) => path.startsWith("me/personal/"))).toBe(false);
    const personal = mergeView(files, manifestWith(), { departments: ["sales-and-marketing"], personalBot: true }).map((entry) => entry.path);
    expect(personal).toEqual(["me/about-me.md", "me/personal/diary.md"]);
  });
});

describe("load rules and token budget", () => {
  const files = [
    "org/company.md", "org/policies/ai-use.md", "org/brand/brand-rules.md", "org/brand/logo-usage.md",
    "departments/sales-and-marketing/voice.md", "departments/sales-and-marketing/templates/outreach.md",
    "departments/sales-and-marketing/CONTEXT.md", "me/about-me.md",
  ];
  const text = (path: string) => `# ${path}\n${"x".repeat(400)}`;

  it("adds a rule's files only when its words are in the request", () => {
    expect(rulesFor(manifestWith(), "Write a sales email to Acme")).toEqual(["default", "sales-email"]);
    expect(rulesFor(manifestWith(), "Fix the login bug")).toEqual(["default"]);
    // whole words only: "prospectus" is not "prospect"
    expect(rulesFor(manifestWith(), "Read the prospectus")).toEqual(["default"]);
  });

  it("a sales email loads brand, voice and sales templates; a plain request does not", () => {
    const view = mergeView(files, manifestWith(), { departments: ["sales-and-marketing"] });
    const sales = planLoad(view, manifestWith(), { departments: ["sales-and-marketing"], request: "draft a sales email", read: text });
    const loaded = sales.included.map((file) => file.path);
    expect(loaded).toEqual(expect.arrayContaining(["org/brand/brand-rules.md", "departments/sales-and-marketing/voice.md", "departments/sales-and-marketing/templates/outreach.md"]));
    // policies always load first
    expect(loaded[0]).toBe("org/policies/ai-use.md");
    const plain = planLoad(view, manifestWith(), { departments: ["sales-and-marketing"], request: "hello", read: text }).included.map((file) => file.path);
    expect(plain).not.toContain("departments/sales-and-marketing/templates/outreach.md");
    expect(plain).toContain("me/about-me.md");
  });

  it("stops at the budget and lists what did not fit by path", () => {
    const view = mergeView(files, manifestWith(), { departments: ["sales-and-marketing"] });
    const one = estimateTokens(text("org/company.md"));
    const plan = planLoad(view, manifestWith(), { departments: ["sales-and-marketing"], request: "sales email", read: text, budgetTokens: one * 3 + 5 });
    expect(plan.included).toHaveLength(3);
    expect(plan.usedTokens).toBeLessThanOrEqual(plan.budgetTokens);
    expect(plan.deferred.length).toBeGreaterThan(0);
  });

  it("builds a prompt that names the folder, inlines files and never mentions personal notes to company bots", () => {
    ensureWorkspace(root, chibitekTemplate(), { home });
    writeRaw(root, "me/about-me.md", "# About me\nDana");
    writeRaw(root, "me/personal/secret-plans.md", "Surprise party");
    const company = pawSystemPrompt(root, readManifest(root), { departments: ["service-desk"], request: "hi" }).text;
    expect(company).toContain("Shared context (PAW)");
    expect(company).toContain("org/brand/brand-rules.md");
    expect(company).toContain("Dana");
    expect(company).not.toContain("Surprise party");
    const personal = pawSystemPrompt(root, readManifest(root), { departments: ["service-desk"], personalBot: true, request: "hi" }).text;
    expect(personal).toContain("Surprise party");
    expect(personal).not.toContain("brand-rules");
  });

  it("globs: ** spans folders, * stays in one", () => {
    expect(globToRegExp("org/**").test("org/a/b.md")).toBe(true);
    expect(globToRegExp("org/*.md").test("org/a/b.md")).toBe(false);
    expect(globToRegExp("departments/**/templates/**").test("departments/x/templates/y.md")).toBe(true);
  });
});

describe("change requests", () => {
  const context = (store: ChangeRequestStore, email = STAFF) => ({
    root, manifest: readManifest(root), store, person: `Dana <${email}>`, personEmail: email, now: 1,
  });

  it("an edit to a locked file becomes a Mochii task with path, diff, who and why, and the file goes back", async () => {
    ensureWorkspace(root, chibitekTemplate(), { home, personEmail: STAFF });
    const store = new ChangeRequestStore(dataDir);
    expect(scanDrift(context(store))).toEqual([]); // first look records the synced copy
    const path = "org/brand/brand-rules.md";
    const original = readText(root, path)!;
    // the person clears the read-only flag and edits it anyway
    expect(() => writeFileSync(join(root, "org", "brand", "brand-rules.md"), "x")).toThrow();
    chmodSync(join(root, "org", "brand", "brand-rules.md"), 0o644);
    writeRaw(root, path, `${original}\n- New rule from Dana\n`);
    const made = scanDrift(context(store));
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ path, owner: ERICK, source: "edit", status: "queued" });
    expect(readText(root, path)).toBe(original);
    expect(isWritable(root, path)).toBe(false);

    const filed: MochiiTaskDraft[] = [];
    const fakeMochii = async (draft: MochiiTaskDraft) => {
      filed.push(draft);
      return "11111111-2222-4333-8444-555555555555";
    };
    expect(await fileQueued(store, fakeMochii)).toEqual({ filed: 1, failed: 0 });
    expect(filed[0]).toMatchObject({ projectId: PAW_MOCHII_PROJECT_ID, sectionId: PAW_MOCHII_SECTION_ID, sectionName: "PAW changes", title: `PAW change: ${path}`, owner: ERICK });
    expect(filed[0]!.description).toContain("+- New rule from Dana");
    expect(filed[0]!.description).toContain("Asked by: Dana <dana@example.invalid>");
    expect(filed[0]!.description).toContain("Why: Edited the locked file directly");
    expect(store.list()[0]).toMatchObject({ status: "filed", taskId: "11111111-2222-4333-8444-555555555555" });
  });

  it("keeps a request queued when Mochii could not be reached", async () => {
    ensureWorkspace(root, chibitekTemplate(), { home, personEmail: STAFF });
    const store = new ChangeRequestStore(dataDir);
    writeRaw(root, "me/proposals/voice.md", "paw-change: org/brand/voice.md\nwhy: warmer tone\n\n# Voice\nWarm and plain.\n");
    expect(scanProposals(context(store))).toHaveLength(1);
    expect(await fileQueued(store, async () => { throw new Error("offline"); })).toEqual({ filed: 0, failed: 1 });
    expect(store.pending()[0]).toMatchObject({ path: "org/brand/voice.md", why: "warmer tone", lastError: "offline", attempts: 1 });
    expect(existsSync(join(root, "me", "proposals", "sent", "voice.md"))).toBe(true);
  });

  it("the owner's own edit is accepted, not turned into a request", () => {
    ensureWorkspace(root, chibitekTemplate(), { home, personEmail: ERICK });
    const store = new ChangeRequestStore(dataDir);
    scanDrift(context(store, ERICK));
    writeRaw(root, "org/brand/brand-rules.md", "owner edit");
    expect(scanDrift(context(store, ERICK))).toEqual([]);
    expect(readText(root, "org/brand/brand-rules.md")).toBe("owner edit");
  });

  it("refuses a proposal that holds a secret", () => {
    ensureWorkspace(root, chibitekTemplate(), { home, personEmail: STAFF });
    const store = new ChangeRequestStore(dataDir);
    writeRaw(root, "me/proposals/key.md", "paw-change: org/tools.md\nwhy: add key\n\nOPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789\n");
    expect(scanProposals(context(store))).toEqual([]);
    expect(existsSync(join(root, "me", "proposals", "refused", "key.md"))).toBe(true);
  });

  it("parses proposals and Chibi's reply", () => {
    expect(parseProposal("paw-change: me/about-me.md\n\ntext")).toBeNull(); // not a locked layer
    expect(parseProposal("paw-change: ../etc/passwd\n\ntext")).toBeNull();
    expect(parseProposal("paw-change: org/a.md\nwhy: x\n\nbody\n\nmore")).toEqual({ path: "org/a.md", why: "x", text: "body\n\nmore" });
    expect(parseFiledTaskId("Done.\nFiled: 0f17599f-ea00-46f1-9799-5e46b7f766b9")).toBe("0f17599f-ea00-46f1-9799-5e46b7f766b9");
    expect(parseFiledTaskId("Filed: none")).toBeNull();
    const draft = taskDraft({ id: "r", path: "org/a.md", owner: "", requestedBy: "x", why: "", before: "a", after: "b", source: "proposal", createdAt: 0, status: "queued", attempts: 0 });
    expect(draft.description).toContain("-a\n+b");
  });
});

describe("freshness", () => {
  it("flags company files not reviewed in 90 days, or never", () => {
    const manifest = manifestWith({ files: { "org/company.md": { reviewed: "2026-09-01" }, "org/policies/ai-use.md": { reviewed: "2026-01-01" } } });
    const now = Date.parse("2026-10-02T00:00:00Z");
    const stale = staleFiles(manifest, ["org/company.md", "org/policies/ai-use.md", "departments/sales-and-marketing/voice.md", "me/about-me.md", "org/README.md"], now);
    expect(stale.map((file) => file.path)).toEqual(["departments/sales-and-marketing/voice.md", "org/policies/ai-use.md"]);
    expect(stale[1]).toMatchObject({ owner: ERICK, reviewed: "2026-01-01", days: 274 });
    expect(ownerOf(manifest, "departments/development/CONTEXT.md")).toBe(ERICK);
  });

  const input = (pawStale: PreCheckInput["pawStale"]): PreCheckInput => ({
    now: Date.parse("2026-10-02T00:00:00Z"), chibiId: "chibi", bots: [{ id: "chibi", name: "Chibi" }], threads: [], failures: [], delegations: [],
    routineRuns: [], routineSkips: [], waitingMinutes: 30, reachable: () => true, pawStale,
  });

  it("the sweep pre-check reports stale files without giving Chibi a turn", async () => {
    const findings = preCheck(input([{ path: "org/company.md", reviewed: "2026-01-01", days: 274 }]));
    expect(findings).toEqual([expect.objectContaining({ kind: "paw-stale", actionable: false, title: "org/company.md" })]);
    let turns = 0;
    const posted: string[] = [];
    const sweeper = new PrimaryBotSweeper({
      store: new PrimaryBotStore(dataDir),
      now: () => Date.parse("2026-10-02T15:00:00Z"),
      snapshot: () => {
        const { now: _now, waitingMinutes: _wait, ...rest } = input([{ path: "org/company.md", days: null }]);
        return rest;
      },
      runTurn: async () => { turns++; return { ran: true, reply: "Handled: none" }; },
      postCheckIn: (text) => { posted.push(text); return true; },
    });
    const record = await sweeper.sweep("manual");
    expect(turns).toBe(0);
    expect(record?.costUsd).toBe(0);
    expect(posted.join("\n")).toContain("org/company.md is due for review");
    expect(posted.join("\n")).toContain("1 thing needs you");
  });
});

describe("sync", () => {
  it("pulls org and joined departments from a local folder, locks them and skips secrets", async () => {
    ensureWorkspace(root, chibitekTemplate(), { home, personEmail: STAFF });
    const source = join(home, "PAW-seed");
    writeRaw(source, "paw.yaml", serializeManifest(chibitekTemplate().manifest));
    writeRaw(source, "org/company.md", "# Chibitek\nWe make IT effortless.");
    writeRaw(source, "org/tools.md", "token: ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    writeRaw(source, "departments/creative/CONTEXT.md", "Creative");
    writeRaw(source, "departments/development/CONTEXT.md", "Dev pack");
    writeRaw(root, "me/about-me.md", "mine");
    const store = new ChangeRequestStore(dataDir);
    const result = await pullLayers({ root, source: new LocalFolderSource(source), departments: ["development"], personEmail: STAFF, store });
    expect(result.ok).toBe(true);
    expect(result.skippedSecrets).toEqual(["org/tools.md"]);
    expect(readText(root, "org/company.md")).toContain("We make IT effortless");
    expect(readText(root, "departments/development/CONTEXT.md")).toBe("Dev pack");
    expect(existsSync(join(root, "departments", "creative", "CONTEXT.md"))).toBe(true); // template copy, not the pulled one
    expect(readText(root, "departments/creative/CONTEXT.md")).not.toBe("Creative");
    expect(readText(root, "me/about-me.md")).toBe("mine");
    expect(isWritable(root, "org/company.md")).toBe(false);
    // the synced text is the baseline, so it is not seen as an edit
    expect(scanDrift({ root, manifest: readManifest(root), store, person: "Dana", personEmail: STAFF })).toEqual([]);
  });

  it("Nexus is the default source, with no flag, and reports not available when Nexus is not connected", async () => {
    const manifest = normalizeManifest({ sync: { source: "nexus", localSource: "~/seed" } });
    expect(chooseSource(manifest, { home, env: {} })).toBeInstanceOf(NexusSource);
    const nexus = chooseSource(manifest, { home, env: { ATOMIC_PAW_NEXUS: "1" } });
    expect(chooseSource(normalizeManifest({ sync: { source: "local", localSource: "~/seed" } }), { home })).toBeInstanceOf(LocalFolderSource);
    expect(nexus).toBeInstanceOf(NexusSource);
    expect(await nexus!.pull([])).toBeNull();
  });

  it("the personal backup never includes me/personal/", async () => {
    ensureWorkspace(root, emptyTemplate(), { home });
    writeRaw(root, "me/about-me.md", "me");
    writeRaw(root, "me/personal/diary.md", "private");
    expect(Object.keys((await scanPersonalFiles(root)).have).sort()).toEqual(["me/CHANGELOG.md", "me/about-me.md"]);
  });
});

describe("PawService: a fresh install", () => {
  const service = (options: Partial<{ email: string; mdm: string | null }> = {}) => new PawService({
    dataDir, home, enabled: () => true, person: () => ({ name: "Dana", email: options.email ?? STAFF }), mdmTemplate: () => options.mdm ?? null,
  });

  it("creates PAW by itself with no ICM folder and no questions, and never touches ~/workspace/ICM", async () => {
    const icm = join(home, "workspace", "ICM");
    const paw = service();
    expect(paw.exists()).toBe(false);
    expect(await paw.ensure()).toBe(true);
    expect(paw.exists()).toBe(true);
    expect(existsSync(icm)).toBe(false);
    expect(await paw.ensure()).toBe(false);
  });

  it("a Chibitek interview moves a new workspace to Chibitek's template and joins the department", async () => {
    const paw = service();
    await paw.ensure();
    const status = await paw.interview({ role: "Designer", department: "creative", goals: "Ship reels" }, { chibitek: true });
    expect(status).toMatchObject({ organization: "Chibitek", interviewed: true });
    expect(status.departments.find((department) => department.id === "creative")?.joined).toBe(true);
    expect(readText(root, "org/brand/brand-rules.md")).toContain("Chibitek");
    expect(readText(root, "org/company.md")).toContain("syncs in");
    expect(paw.systemPrompt({ personalBot: false, request: "hi" })).toContain("Ship reels");
  });

  it("an MDM PawTemplate wins, and an unreachable URL falls back to the empty template", async () => {
    expect(chooseTemplateName({ mdmTemplate: "chibitek", chibitek: false })).toBe("chibitek");
    expect(chooseTemplateName({ chibitek: false })).toBe("empty");
    const paw = new PawService({ dataDir, home, enabled: () => true, person: () => ({ name: "", email: "" }), mdmTemplate: () => "https://example.com/t.json", fetchTemplate: async () => null });
    await paw.ensure();
    expect(paw.manifest().organization.template).toBe("empty");
  });

  it("the setup interview keeps an About me that is already there", async () => {
    const paw = service();
    await paw.interview({ role: "Designer" });
    expect(paw.aboutMe()).toContain("Designer");
    paw.setAboutMe("Filled from Nexus.");
    await paw.interview({});
    expect(paw.aboutMe()).toBe("Filled from Nexus.");
  });

  it("a Channel turn reads the loaded files only: no folder path, interview or saving", async () => {
    const paw = service();
    expect(paw.systemPrompt({ personalBot: false, request: "hi", readOnly: true })).toBe("");
    await paw.ensure();
    await paw.interview({ role: "Designer", goals: "Ship reels" }, { chibitek: true });
    const text = paw.systemPrompt({ personalBot: false, request: "hi", readOnly: true });
    expect(text).toContain("read only");
    expect(text).toContain("Ship reels");
    expect(text).not.toContain(root);
    expect(text).not.toMatch(/me\/personal\//);
  });

  it("does nothing when PAW is turned off", async () => {
    const paw = new PawService({ dataDir, home, enabled: () => false, person: () => ({ name: "", email: "" }) });
    expect(await paw.ensure()).toBe(false);
    expect(paw.systemPrompt({ personalBot: false, request: "" })).toBe("");
  });
});

describe("PawService: bot settings > Memory", () => {
  const service = () => new PawService({ dataDir, home, enabled: () => true, person: () => ({ name: "Dana", email: STAFF }) });

  it("shows the organization, department and person layers a company bot loads, and only the person's for the Private Bot", async () => {
    const paw = service();
    await paw.interview({ role: "Designer", department: "creative", goals: "Ship reels" }, { chibitek: true });
    writeRaw(root, "me/personal/trips.md", "Tokyo in May");
    const company = paw.botView({ personalBot: false });
    expect(company).toMatchObject({ exists: true, organization: "Chibitek" });
    expect(company.layers.map((layer) => layer.id)).toEqual(["org", "department", "me"]);
    const [org, department, me] = company.layers;
    expect(org).toMatchObject({ names: ["Chibitek"], locked: true });
    expect(org!.files).toBeGreaterThan(0);
    expect(org!.updatedAt).toEqual(expect.any(Number));
    expect(department).toMatchObject({ names: ["Creative"], locked: true });
    expect(me).toMatchObject({ locked: false });
    // company bots never count personal notes
    const personal = paw.botView({ personalBot: true });
    expect(personal.layers.map((layer) => layer.id)).toEqual(["me"]);
    expect(personal.layers[0]!.files).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(company)).not.toContain(root);
  });

  it("Suggest a change writes a proposal for the owner and never changes the locked file", async () => {
    const paw = service();
    await paw.interview({ department: "creative" }, { chibitek: true });
    const target = paw.suggestable().find((file) => file.path === "org/company.md");
    expect(target).toMatchObject({ layer: "org", name: "company" });
    const before = readText(root, "org/company.md");
    expect(paw.suggestChange({ path: "org/company.md", why: "New office", text: "We moved to Miami." })).toMatchObject({ ok: true });
    expect(readText(root, "org/company.md")).toBe(before);
    const made = paw.scan();
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ path: "org/company.md", why: "New office", source: "proposal" });
    expect(paw.suggestChange({ path: "me/about-me.md", why: "", text: "x" })).toMatchObject({ ok: false });
    expect(paw.suggestChange({ path: "../etc/passwd", why: "", text: "x" })).toMatchObject({ ok: false });
    expect(paw.suggestChange({ path: "org/company.md", why: "", text: "   " })).toMatchObject({ ok: false });
  });
});

describe("templates from an organization URL", () => {
  it("keeps only org/ and departments/ files", () => {
    const template = parseTemplateJson("https://acme.example/paw.json", JSON.stringify({
      "paw.yaml": "organization: { name: Acme }\n",
      files: { "org/company.md": "Acme", "me/about-me.md": "no", "../x.md": "no", "departments/ops/CONTEXT.md": "ops" },
    }))!;
    expect(Object.keys(template.files).sort()).toEqual(["departments/ops/CONTEXT.md", "org/company.md"]);
    expect(template.manifest.organization).toEqual({ name: "Acme", template: "https://acme.example/paw.json" });
  });

  it("MDM PawTemplate accepts a built-in name or an https URL only", () => {
    expect(parseManagedPreferences({ PawTemplate: " Chibitek " })).toMatchObject({ pawTemplate: "chibitek", locked: { pawTemplate: true } });
    expect(parseManagedPreferences({ PawTemplate: "https://acme.example/paw.json" }).pawTemplate).toBe("https://acme.example/paw.json");
    expect(parseManagedPreferences({ PawTemplate: "http://insecure.example" })).toMatchObject({ pawTemplate: null, ignored: ["PawTemplate"] });
  });
});

describe("CLI wiring (thin pointer files)", () => {
  it("renders a pointer that points back at the PAW workspace, not inline rules", () => {
    const manifest = manifestWith();
    ensureWorkspace(root, chibitekTemplate(), { home, personEmail: ERICK });
    applyInterview(root, { name: "Erick Grau", role: "Founder & CEO", department: "development" }, { personEmail: ERICK });
    const content = renderPointer(CLI_TOOLS[0]!, root, manifest);
    expect(content).toContain("CLAUDE.md — Erick Grau (pointer)");
    expect(content).toContain("I'm Erick Grau, Founder & CEO.");
    expect(content).toContain("~/workspace/PAW/org/company.md");
    expect(content).toContain("~/workspace/PAW/departments/<department>/CONTEXT.md");
    expect(content).toContain("Spell it **Chibitek**");
    expect(content).toContain("Be direct and concise; verify before done; ask when ambiguous.");
  });

  it("falls back to the organization name when there is no about-me yet", () => {
    const content = renderPointer(CLI_TOOLS[1]!, root, manifestWith());
    expect(content).toContain("AGENTS.md — Chibitek (pointer)");
    expect(content).toContain("This is Chibitek's PAW setup.");
  });

  it("writes the tool's real config path and backs up anything already there to a flat .bak", () => {
    const tool = CLI_TOOLS[0]!;
    const path = pointerPath(tool, home);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "old hand-written CLAUDE.md");

    const first = writeCliPointer(home, tool, "pointer v1");
    expect(first).toEqual({ path, backedUp: true });
    expect(readFileSync(`${path}.bak`, "utf8")).toBe("old hand-written CLAUDE.md");
    expect(readFileSync(path, "utf8")).toBe("pointer v1");

    // a second overwrite replaces the same .bak, never chains versions
    const second = writeCliPointer(home, tool, "pointer v2");
    expect(second.backedUp).toBe(true);
    expect(readFileSync(`${path}.bak`, "utf8")).toBe("pointer v1");
    expect(readFileSync(path, "utf8")).toBe("pointer v2");
  });

  it("writes with no backup when nothing was there before", () => {
    const tool = CLI_TOOLS[1]!;
    const result = writeCliPointer(home, tool, "pointer");
    expect(result.backedUp).toBe(false);
    expect(existsSync(`${result.path}.bak`)).toBe(false);
    expect(readFileSync(result.path, "utf8")).toBe("pointer");
  });

  it("PawService.wireCliTool generates and writes from the real workspace", async () => {
    const paw = new PawService({ dataDir, home, enabled: () => true, person: () => ({ name: "Erick Grau", email: ERICK }) });
    await paw.ensure({ chibitek: true });
    await paw.interview({ name: "Erick Grau", role: "Founder & CEO", department: "development" }, { chibitek: true });
    const result = paw.wireCliTool("claude-code");
    expect(result.path).toBe(pointerPath(CLI_TOOLS[0]!, home));
    expect(readFileSync(result.path, "utf8")).toContain("I'm Erick Grau, Founder & CEO.");
  });
});

it("lists files with forward slashes and skips dot files", () => {
  mkdirSync(join(root, "org", ".git"), { recursive: true });
  writeFileSync(join(root, "org", ".git", "HEAD"), "x");
  writeRaw(root, "org/a/b.md", "x");
  expect(listFiles(root)).toEqual(["org/a/b.md"]);
  expect(statSync(join(root, "org", "a", "b.md")).isFile()).toBe(true);
  expect(readFileSync(join(root, "org", "a", "b.md"), "utf8")).toBe("x");
});

describe("build-paw fill: missing, empty, sparse, confirm, policies, changelog, staleness, personal", () => {
  it("detects missing, empty and sparse PAW on every OS path shape", async () => {
    const { assessPawFill, needsBuildPawInterview } = await import("./fill.ts");
    expect(assessPawFill(join(home, "no-such-paw"))).toBe("missing");
    expect(needsBuildPawInterview(join(home, "no-such-paw"))).toBe(true);

    ensureWorkspace(root, emptyTemplate(), { home });
    expect(assessPawFill(root)).toBe("empty");

    writeRaw(root, "me/about-me.md", "# About me\n\n- **Name:** Dana\n- **Role:** Technician\n\n## Goals\n\nShip faster\n");
    writeRaw(root, "org/company.md", "# Northwind\n\n- Name: Northwind\n- What we do: widgets\n");
    expect(assessPawFill(root)).toBe("sparse");

    writeRaw(root, "org/tools.md", "# Tools\n\n- Slack\n- GitHub\n");
    writeRaw(root, "org/policies/ai-use.md", "# AI use\n\n- Ask before sending email\n");
    writeRaw(root, "org/policies/secrets.md", "# Secrets\n\n- Password manager only\n");
    expect(assessPawFill(root)).toBe("ready");
  });

  it("plans writes, refuses without confirm, and requires an explicit yes per policy file", async () => {
    const { planBuildPawWrites, commitBuildPawWrites } = await import("./fill.ts");
    ensureWorkspace(root, emptyTemplate(), { home });
    const plan = planBuildPawWrites(root, {
      name: "Dana Lee",
      role: "Technician",
      company: "Northwind",
      goals: "Close tickets faster",
      workingStyle: "Short answers",
      neverDo: "Send email without asking",
      department: "Service Desk",
      tools: "Slack; GitHub",
      aiUse: "Ask before sending email",
      secretsOk: true,
      privateProjects: "Journal",
    });
    expect(plan.entries.some((entry) => entry.path === "me/about-me.md")).toBe(true);
    expect(plan.entries.some((entry) => entry.path === "org/policies/ai-use.md" && entry.policy)).toBe(true);
    expect(plan.entries.some((entry) => entry.path === "me/personal/projects.md")).toBe(true);

    const blocked = commitBuildPawWrites(root, plan, { confirm: false });
    expect(blocked.written).toEqual([]);
    expect(blocked.rejected.length).toBe(plan.entries.length);

    const policiesOnly = commitBuildPawWrites(root, plan, { confirm: true, confirmPolicies: [], allowPersonal: true });
    expect(policiesOnly.written.every((path) => !path.startsWith("org/policies/"))).toBe(true);
    expect(policiesOnly.rejected.some((item) => item.path.startsWith("org/policies/") && item.reason.includes("explicit yes"))).toBe(true);

    const personalBlocked = commitBuildPawWrites(root, plan, {
      confirm: true,
      confirmPolicies: plan.entries.filter((entry) => entry.policy).map((entry) => entry.path),
      allowPersonal: false,
    });
    expect(personalBlocked.rejected.some((item) => item.path.startsWith("me/personal/"))).toBe(true);
  });

  it("writes after confirm, appends CHANGELOG, refreshes reviewed dates, and keeps secrets out", async () => {
    const { planBuildPawWrites, commitBuildPawWrites, looksLikeSecret, staleOrPlaceholderFiles } = await import("./fill.ts");
    ensureWorkspace(root, emptyTemplate(), { home });
    const now = new Date("2026-11-05T19:00:00Z");
    const plan = planBuildPawWrites(root, {
      name: "Dana Lee",
      role: "Technician",
      company: "Northwind",
      goals: "Close tickets faster",
      department: "Ops",
      tools: "Slack",
      aiUse: "Ask first",
      secretsOk: true,
    }, { now });
    const policies = plan.entries.filter((entry) => entry.policy).map((entry) => entry.path);
    const result = commitBuildPawWrites(root, plan, {
      confirm: true,
      confirmPolicies: policies,
      personEmail: "dana@example.com",
      now,
      zoneLabel: "America/New_York",
    });
    expect(result.written).toEqual(expect.arrayContaining(["me/about-me.md", "org/company.md", "org/tools.md"]));
    expect(result.changelog).toBe(true);
    const changelog = readText(root, "me/CHANGELOG.md")!;
    expect(changelog).toContain("## 2026-11-05 (America/New_York)");
    expect(changelog).toContain("Initial PAW filled from interview");
    expect(readManifest(root).files["me/about-me.md"]?.reviewed).toBe("2026-11-05");

    expect(looksLikeSecret("api_key: sk-abcdefghijklmnopqrst")).toBe(true);
    const secretPlan = planBuildPawWrites(root, { goals: "api_key: sk-abcdefghijklmnopqrst" });
    // goals land in about-me; commit must refuse that body
    const secretResult = commitBuildPawWrites(root, secretPlan, { confirm: true, confirmPolicies: [] });
    expect(secretResult.rejected.some((item) => item.reason.includes("secret"))).toBe(true);

    // 90-day staleness: an old reviewed date is flagged
    const manifest = readManifest(root);
    writeRaw(root, "paw.yaml", serializeManifest({
      ...manifest,
      files: { ...manifest.files, "org/company.md": { owner: "dana@example.com", reviewed: "2026-01-01" } },
    }));
    const stale = staleOrPlaceholderFiles(root, Date.parse("2026-11-05T00:00:00Z"));
    expect(stale).toContain("org/company.md");
  });

  it("the PAW prompt nudges the build-paw interview when sparse and keeps me/personal private", () => {
    ensureWorkspace(root, emptyTemplate(), { home });
    writeRaw(root, "me/about-me.md", "# About me\n\n- **Name:** Dana\n- **Role:** Tech\n\n## Goals\n\nShip\n");
    writeRaw(root, "org/company.md", "# Northwind\n\n- Name: Northwind\n");
    const prompt = pawSystemPrompt(root, readManifest(root), {
      departments: [],
      request: "hello",
      fillState: "sparse",
    }).text;
    expect(prompt).toMatch(/build-paw interview/i);
    expect(prompt).toMatch(/org\/policies/);
    expect(prompt).toContain(join(root, "me", "personal"));

    const personal = pawSystemPrompt(root, readManifest(root), {
      departments: [],
      personalBot: true,
      request: "hello",
      fillState: "sparse",
    }).text;
    expect(personal).toMatch(/Private Bot/);
    expect(personal).not.toMatch(/build-paw interview/i);
  });
});
