import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import en from "@/locales/en.json";
import { t } from "@/lib/i18n";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
/** Source with comments removed, so only code and its strings are checked. */
const code = (path: string) => read(path).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const OLD_NAME = /\bMAUS\b|\bMaus\b/;

describe("webhook copy says bot, not the old product name", () => {
  it("has no old product name in the webhooks screen", () => {
    expect(code("./WebhooksPanel.tsx")).not.toMatch(OLD_NAME);
  });

  it("has no old product name in webhook and routine messages sent to clients", () => {
    expect(code("../../server/webhooks.ts")).not.toMatch(OLD_NAME);
    const routines = read("../../server/routines.ts");
    expect(routines).toContain('"The assigned bot no longer exists"');
    expect(routines).not.toContain("assigned MAUS");
  });

  it("has no old product name anywhere in the English catalog", () => {
    const offenders = Object.entries(en).filter(([, value]) => OLD_NAME.test(value)).map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  it("reads the webhook strings from the catalog", () => {
    expect(t("webhooks.empty.body")).toBe("Choose a bot, copy one command, and every request becomes a new task in its chat.");
    expect(t("webhooks.defaultName", { name: "Ops" })).toBe("Ops webhook");
    expect(t("webhooks.deletedBot")).toBe("Deleted bot");
  });
});
