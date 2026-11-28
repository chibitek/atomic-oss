import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

it("a fresh install creates PAW by itself, fills it from the interview, and reads PAW before a legacy ICM", async () => {
  const fixture = await launchVerificationServer();
  const env = { OPENMAUSBOT_URL: fixture.info.url };
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${fixture.info.url}${path}`, {
      method, headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const result = await response.json() as any;
    expect(response.ok, JSON.stringify(result)).toBe(true);
    return result;
  };
  try {
    // the fixture's HOME is its data dir: no ~/workspace/ICM, no PAW before start
    const home = fixture.info.dataDir;
    const root = join(home, "workspace", "PAW");
    const icm = join(home, "workspace", "ICM");

    const config = await api("GET", "/api/config");
    expect(config.paw).toEqual({ enabled: true, exists: true, root, interviewed: false });
    expect(config.icm).toMatchObject({ found: false, exists: false });
    expect(existsSync(join(root, "paw.yaml"))).toBe(true);
    expect(existsSync(join(root, "me", "personal"))).toBe(true);
    expect(existsSync(join(home, "repos"))).toBe(true);
    expect(existsSync(icm)).toBe(false);

    const status = await api("PUT", "/api/paw/interview", {
      name: "Fixture Person", role: "Technician", department: "service-desk", goals: "Close tickets faster", workingStyle: "Short answers", chibitek: true,
    });
    expect(status).toMatchObject({ exists: true, interviewed: true, organization: "Chibitek" });
    expect(readFileSync(join(root, "me", "about-me.md"), "utf8")).toContain("Close tickets faster");
    expect((await api("GET", "/api/config")).paw.interviewed).toBe(true);
    writeFileSync(join(root, "me", "personal", "private.md"), "personal-only-fixture");

    const { bot } = await runControlOmb(["new-bot", "--name", "PAW fixture"], { env }) as any;
    const turn = async (text: string) => {
      await runControlOmb(["send", "--bot", bot.id, "--text", text], { env });
      await runControlOmb(["wait", "--bot", bot.id, "--timeout", "30"], { env });
      return (JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")) as { systemPrompt: string }).systemPrompt;
    };
    const withPaw = await turn("Hello with PAW");
    expect(withPaw).toContain("Shared context (PAW)");
    expect(withPaw).toContain("Close tickets faster");
    expect(withPaw).toContain("Administrator");
    expect(withPaw).not.toContain("personal-only-fixture");
    expect(withPaw).not.toContain("Shared context (ICM)");

    // a legacy ICM folder is still read, after PAW
    mkdirSync(icm, { recursive: true });
    writeFileSync(join(icm, "CLAUDE.md"), "# Layer 0\n");
    writeFileSync(join(icm, "CONTEXT.md"), "# Layer 1\n");
    const both = await turn("Hello with both");
    expect(both.indexOf("Shared context (PAW)")).toBeGreaterThan(-1);
    expect(both.indexOf("Shared context (PAW)")).toBeLessThan(both.indexOf("Shared context (ICM)"));

    const about = await api("PUT", "/api/paw/about-me", { text: "# About me\nEdited in Settings" });
    expect(about.aboutMe).toContain("Edited in Settings");
    const preview = await api("GET", `/api/bots/${bot.id}/system-prompt`);
    expect(preview.sections.map((section: { id: string }) => section.id)).toEqual(expect.arrayContaining(["paw", "icm"]));
  } finally {
    await fixture.close();
  }
}, 120_000);
