import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

const SECRET = "icm-e2e-secret-fixture";

function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const stat = statSync(path);
    out[path] = entry.isFile() ? `${stat.mtimeMs}:${readFileSync(path, "base64")}` : `dir:${stat.mtimeMs}`;
  }
  return out;
}

it("tells a dispatched turn to read ICM only while the folder exists and ICM is on", async () => {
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
    // the fixture's HOME is its data dir, so this is the default ~/workspace/ICM
    const folder = join(fixture.info.dataDir, "workspace", "ICM");
    const { bot } = await runControlOmb(["new-bot", "--name", "ICM fixture"], { env }) as any;
    const turn = async (text: string) => {
      await runControlOmb(["send", "--bot", bot.id, "--text", text], { env });
      await runControlOmb(["wait", "--bot", bot.id, "--timeout", "30"], { env });
      return JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")) as { systemPrompt: string };
    };

    const initial = await api("GET", "/api/config");
    expect(initial.icm).toEqual({ enabled: true, path: folder, defaultPath: folder, found: false, exists: false });
    expect(initial.profile.aboutMe).toBe("");
    expect((await turn("Hello before setup")).systemPrompt).not.toContain("Shared context (ICM)");

    mkdirSync(join(folder, "secrets"), { recursive: true });
    writeFileSync(join(folder, "CLAUDE.md"), "# Layer 0\n\n## Who I am\n- Fixture Person, test pilot.\n\n## Hard constraints\n1. none\n");
    writeFileSync(join(folder, "CONTEXT.md"), "# Layer 1\n");
    writeFileSync(join(folder, "secrets", "keys.md"), SECRET);
    // pointer files a person already has for their own tools
    for (const [dir, file] of [[".claude", "CLAUDE.md"], [".codex", "AGENTS.md"], [".gemini", "GEMINI.md"]]) {
      mkdirSync(join(fixture.info.dataDir, dir), { recursive: true });
      writeFileSync(join(fixture.info.dataDir, dir, file), `existing ${file} pointer\n`);
    }
    const pointerFiles = () => Object.fromEntries([[".claude", "CLAUDE.md"], [".codex", "AGENTS.md"], [".gemini", "GEMINI.md"]]
      .map(([dir, file]) => {
        const path = join(fixture.info.dataDir, dir!, file!);
        return [path, `${statSync(path).mtimeMs}:${readFileSync(path, "utf8")}`];
      }));
    const folderBefore = snapshot(folder);
    const pointersBefore = pointerFiles();
    const filled = await api("GET", "/api/config");
    expect(filled.icm).toMatchObject({ found: true, exists: true });
    expect(filled.profile.aboutMe).toBe("- Fixture Person, test pilot.");
    // the ICM "Who I am" came in through PAW; the person's own words are kept from then on
    await api("PUT", "/api/config", { profile: { aboutMe: "My own words." } });
    expect((await api("GET", "/api/config")).profile.aboutMe).toBe("My own words.");
    // and reach PAW, which other AI tools read
    expect(readFileSync(join(fixture.info.dataDir, "workspace", "PAW", "me", "about-me.md"), "utf8")).toBe("My own words.");
    await api("PATCH", "/api/config", { icm: { path: "" } });
    expect((await api("GET", "/api/config")).profile.aboutMe).toBe("My own words.");
    const withIcm = (await turn("Hello with a context folder")).systemPrompt;
    expect(withIcm.split("Shared context (ICM)")).toHaveLength(2);
    // a second turn in the same conversation still carries exactly one section
    expect((await turn("And again")).systemPrompt.split("Shared context (ICM)")).toHaveLength(2);
    expect(withIcm).toContain("Shared context (ICM)");
    expect(withIcm).toContain(JSON.stringify(join(folder, "CONTEXT.md")));
    expect(withIcm).not.toContain(SECRET);
    expect(withIcm).not.toContain("keys.md");
    const preview = await api("GET", `/api/bots/${bot.id}/system-prompt`);
    expect(preview.sections.map((section: { id: string }) => section.id)).toContain("icm");

    const off = await api("PATCH", "/api/config", { icm: { enabled: false } });
    expect(off.icm.enabled).toBe(false);
    expect((await turn("Hello with ICM off")).systemPrompt).not.toContain("Shared context (ICM)");
    await api("PATCH", "/api/config", { icm: { enabled: true } });

    const setup = (await turn("Set up my AI context with the icm-workspace-builder skill.")).systemPrompt;
    expect(setup).toContain('<openmaus-skill id="build-paw"');
    expect(setup).toContain("# Build PAW");
    // the builder runs next to the rule that an existing folder is not built over
    expect(setup).toContain("do not run a setup over it");

    // nothing Atomic did touched the workspace or the person's pointer files
    expect(snapshot(folder)).toEqual(folderBefore);
    expect(pointerFiles()).toEqual(pointersBefore);
  } finally {
    await fixture.close();
  }
}, 120_000);
