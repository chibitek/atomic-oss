import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import en from "@/locales/en.json";
import { AboutMeSettings } from "./AboutMeSettings";

const fixture = vi.hoisted(() => ({ aboutMe: "", pawExists: false }));
vi.mock("@/state/store", () => ({
  api: vi.fn(),
  useStore: () => ({
    state: { config: { profile: { name: "", email: "", aboutMe: fixture.aboutMe }, paw: { enabled: true, exists: fixture.pawExists, root: "", interviewed: true } } },
    dispatch: vi.fn(),
  }),
}));

describe("AboutMeSettings", () => {
  it("says About me is kept in step with PAW, and stays editable", () => {
    fixture.aboutMe = "- Fixture Person";
    fixture.pawExists = true;
    const markup = renderToStaticMarkup(createElement(AboutMeSettings));
    expect(markup).toContain(en["settings.profile.aboutMeFromPaw"]);
    expect(markup).toContain("<textarea");
    expect(markup).not.toContain("readonly");
  });
});
