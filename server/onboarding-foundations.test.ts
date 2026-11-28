import { expect, it } from "vitest";
import { parseConfigPatch, parseStoredConfig } from "./config.ts";

  it("persists only bounded generic foundation role identifiers", () => {
    const onboarding = { setup: { foundationRoles: ["coder", "research"] } };
    expect(parseConfigPatch({ onboarding })).toEqual({ onboarding });
    expect(parseStoredConfig({ onboarding })).toEqual({ onboarding });
    expect(() => parseConfigPatch({ onboarding: { setup: { foundationRoles: ["private-company-bot"] } } })).toThrow();
    expect(() => parseConfigPatch({ onboarding: { setup: { foundationRoles: ["coder", "research", "ops", "inbox"] } } })).toThrow();
  });
