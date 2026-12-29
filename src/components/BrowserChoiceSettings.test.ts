import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";

import { setLocale } from "@/lib/i18n";
import { BrowserChoiceView, choiceFromValue, choiceValue } from "./BrowserChoiceSettings";

const browsers: BrowserWithProfiles[] = [
  { id: "chrome", name: "Google Chrome", profiles: [{ directory: "Default", name: "Otter Lucent", email: "kevin@otterlucent.com" }, { directory: "Profile 2", name: "Moveen", email: "kevin@moveen.com" }] },
];

beforeEach(() => setLocale("en"));

describe("Open links in", () => {
  it("lists the default browser and every Chrome profile with its account", () => {
    const markup = renderToStaticMarkup(createElement(BrowserChoiceView, { browsers, value: "chrome:Profile 2", onChange: () => {} }));
    expect(markup).toContain("Open links in");
    expect(markup).toContain("My default browser");
    expect(markup).toContain('label="Google Chrome"');
    expect(markup).toContain("Moveen (kevin@moveen.com)");
    expect(markup).toContain("Otter Lucent (kevin@otterlucent.com)");
  });

  it("announces a failed save without displaying success", () => {
    const markup = renderToStaticMarkup(createElement(BrowserChoiceView, { browsers, value: "default", error: true, onChange: () => {} }));
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("Could not save browser profiles.");
    expect(markup).not.toContain('role="status"');
  });

  it("round-trips a choice through the select value", () => {
    const choice = choiceFromValue("chrome:Profile 2", browsers);
    expect(choice).toEqual({ browser: "chrome", profileDirectory: "Profile 2", profileName: "Moveen (kevin@moveen.com)" });
    expect(choiceValue(choice)).toBe("chrome:Profile 2");
    expect(choiceFromValue("chrome:Profile 9", browsers)).toEqual({ browser: "default" });
    expect(choiceValue(null)).toBe("default");
  });
});
