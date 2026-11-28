import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { decodeGrokModelText, fetchGrokModels, GrokAgentDriver, readGrokModelCatalog, STATIC_GROK_MODELS } from "./grok.ts";

const scratchDirs: string[] = [];

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratchConfig(toml: string): string {
  const dir = mkdtempSync(join(tmpdir(), "omb-grok-catalog-"));
  scratchDirs.push(dir);
  mkdirSync(join(dir, ".grok"), { recursive: true });
  writeFileSync(join(dir, ".grok", "config.toml"), toml);
  return dir;
}

describe("readGrokModelCatalog", () => {
  it("returns the static cloud models when there is no config", () => {
    expect(readGrokModelCatalog({ HOME: join(tmpdir(), "omb-grok-missing-home") })).toEqual(STATIC_GROK_MODELS);
  });

  it("appends local slugs from config.toml and prefers their display names", () => {
    const home = scratchConfig(`
[models]
default = "ollama-ornith-35b-bf16"

[model."grok-4.7"]
name = "should not replace the cloud label"

[model."ollama-ornith-35b-bf16"]
model = "ornith:35b-bf16"
name = "ornith:35b-bf16 (Ollama)"
api_key = "must-not-leak"

[model.omlx-minimax-m3]
name = "MiniMax M3 4bit (oMLX)"
`);

    expect(readGrokModelCatalog({ HOME: home })).toEqual({
      default: "ollama-ornith-35b-bf16",
      options: [
        { id: "grok-4.7", label: "Grok 4.7", contextWindow: 500_000 },
        { id: "ollama-ornith-35b-bf16", label: "ornith:35b-bf16 (Ollama)", custom: true },
        { id: "omlx-minimax-m3", label: "MiniMax M3 4bit (oMLX)", custom: true },
      ],
    });
  });

  it("ignores invalid slugs and a default that is not in the catalog", () => {
    const home = scratchConfig(`
[models]
default = "not-installed"

[model."bad slug"]
name = "nope"

[model.ok-model]
name = "OK"
`);
    const catalog = readGrokModelCatalog({ HOME: home });
    expect(catalog.default).toBe("grok-4.7");
    expect(catalog.options.map((o) => o.id)).toEqual(["grok-4.7", "ok-model"]);
  });

  it("honors GROK_HOME over HOME", () => {
    const ignored = scratchConfig(`[model.ignored]\nname = "Ignored"\n`);
    const grokHomeParent = mkdtempSync(join(tmpdir(), "omb-grok-home-"));
    const grokHome = join(grokHomeParent, "grok");
    scratchDirs.push(grokHomeParent);
    mkdirSync(grokHome, { recursive: true });
    writeFileSync(join(grokHome, "config.toml"), `[model.from-grok-home]\nname = "From GROK_HOME"\n`);
    const catalog = readGrokModelCatalog({ HOME: ignored, GROK_HOME: grokHome });
    expect(catalog.options.map((o) => o.id)).toContain("from-grok-home");
    expect(catalog.options.map((o) => o.id)).not.toContain("ignored");
  });

  it("ignores default keys outside the [models] table", () => {
    const home = scratchConfig(`
[cli]
default = "grok-4.5"

[model.ok-model]
name = "OK"
`);
    expect(readGrokModelCatalog({ HOME: home }).default).toBe("grok-4.7");
  });
});

// `grok models` on 1.0.62, verbatim (the first line appears when XAI_API_KEY is set)
const GROK_MODELS_1_0_62 = `You are using XAI_API_KEY.

Default model: grok-4.7

Available models:
  * grok-4.7 (default)
`;

describe("fetchGrokModels", () => {
  it("reads the installed CLI's list, so a retired slug never reaches the picker", () => {
    expect(decodeGrokModelText(GROK_MODELS_1_0_62)).toEqual({
      default: "grok-4.7",
      options: [{ id: "grok-4.7", label: "Grok 4.7", contextWindow: 500_000 }],
    });
    expect(decodeGrokModelText("Default model: grok-5\n\nAvailable models:\n  * grok-5\n  * grok-4.7 (default)\n")).toEqual({
      default: "grok-4.7",
      options: [{ id: "grok-5", label: "grok-5" }, { id: "grok-4.7", label: "Grok 4.7", contextWindow: 500_000 }],
    });
    // signed out, the CLI prints its built-in list, which still names the retired slugs
    expect(decodeGrokModelText("You are not authenticated.\n\nDefault model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n")).toBeNull();
    // another CLI's wording, a banner, an error page: not a catalog
    expect(decodeGrokModelText("Available models\n\nauto - Auto (default)\n")).toBeNull();
    expect(decodeGrokModelText("Not signed in. Run `grok login`.")).toBeNull();
  });

  it("keeps the static list when the CLI cannot answer, and layers config.toml slugs on the live list", async () => {
    const failing: typeof import("../../procs.ts").execCli = (_cli, _args, _opts, cb) => cb(new Error("ENOENT"), "", "");
    expect(await fetchGrokModels("grok", {}, failing)).toBe(STATIC_GROK_MODELS);
    const live: typeof import("../../procs.ts").execCli = (cli, args, _opts, cb) => {
      expect([cli, args]).toEqual(["/opt/grok", ["models"]]);
      cb(null, GROK_MODELS_1_0_62, "");
    };
    const base = await fetchGrokModels("/opt/grok", {}, live);
    const home = scratchConfig(`[model.local-glm]\nname = "GLM local"\n`);
    expect(readGrokModelCatalog({ HOME: home }, base)).toEqual({
      default: "grok-4.7",
      options: [
        { id: "grok-4.7", label: "Grok 4.7", contextWindow: 500_000 },
        { id: "local-glm", label: "GLM local", custom: true },
      ],
    });
  });
});

describe("GrokAgentDriver catalog", () => {
  it("loads the config catalog when the instance is created", async () => {
    const home = scratchConfig(`[model.local-glm]\nname = "GLM local"\n`);
    const instance = await GrokAgentDriver.create({
      instanceId: "grok-catalog",
      displayName: "Grok",
      environment: { HOME: home },
      enabled: true,
      config: GrokAgentDriver.defaultConfig(),
    });
    try {
      expect(instance.models.options.some((o) => o.id === "local-glm" && o.label === "GLM local")).toBe(true);
      expect(instance.refreshModels).toEqual(expect.any(Function));
    } finally {
      await instance.dispose();
    }
  });
});
