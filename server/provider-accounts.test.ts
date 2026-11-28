import { describe, expect, it } from "vitest";

import { ACCOUNT_PROVIDERS, accountProvider, type SignInAccountProvider } from "../shared/provider-accounts.ts";
import { BUILT_IN_DRIVERS } from "./drivers/builtIn.ts";
import { homeSignInCommand } from "./provider-accounts.ts";

describe("provider account registry against the drivers", () => {
  it("names only built-in drivers that run several instances, and each preset decodes", () => {
    for (const provider of ACCOUNT_PROVIDERS) {
      const driver = BUILT_IN_DRIVERS.find((candidate) => candidate.driverKind === provider.driver);
      expect(driver, provider.id).toBeDefined();
      expect(driver!.metadata.supportsMultipleInstances, provider.id).toBe(true);
      if (provider.kind === "apiKey") expect(() => driver!.decodeConfig(provider.config), provider.id).not.toThrow();
    }
  });
});

describe("home sign-in command", () => {
  const codex = accountProvider("codex") as SignInAccountProvider;

  it("quotes the folder and keeps the person's shell untouched", () => {
    expect(homeSignInCommand("/usr/local/bin/codex", codex, "/data/it's here", "darwin"))
      .toBe(`(export CODEX_HOME='/data/it'"'"'s here'; '/usr/local/bin/codex' 'login')`);
    expect(homeSignInCommand("/usr/local/bin/codex", codex, null, "darwin")).toBe(`'/usr/local/bin/codex' 'login'`);
  });

  it("restores the variable in PowerShell", () => {
    const command = homeSignInCommand("C:\\bin\\codex.exe", codex, "C:\\data\\o'neil", "win32");
    expect(command).toContain("$env:CODEX_HOME = 'C:\\data\\o''neil'");
    expect(command).toContain("finally { $env:CODEX_HOME = $ombSaved }");
  });
});
