import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import en from "@/locales/en.json";
import { StikiSignInView, stikiSignedInLine } from "./StikiSignInSettings";

const view = (state: Parameters<typeof StikiSignInView>[0]["state"]) =>
  renderToStaticMarkup(createElement(StikiSignInView, { state, busy: false, onSignIn: () => {}, onCancel: () => {}, onSignOut: () => {} }));

describe("Sign in with chieOS", () => {
  it("offers Google and Microsoft when signed out", () => {
    const markup = view({ status: "signedOut", provider: null, error: null });
    expect(markup).toContain(en["settings.stiki.title"]);
    expect(markup).toContain(en["settings.stiki.google"]);
    expect(markup).toContain(en["settings.stiki.microsoft"]);
  });

  it("names the person and the company, or No company", () => {
    expect(stikiSignedInLine({ name: "Mike Smith", orgName: "Moveen Business Solutions" })).toBe("Signed in as Mike Smith, Moveen Business Solutions");
    expect(stikiSignedInLine({ name: "Mike Smith", orgName: null })).toBe("Signed in as Mike Smith, No company");
    const markup = view({ status: "signedIn", provider: "google", error: null, name: "Mike Smith", orgName: "Chibitek" });
    expect(markup).toContain("Signed in as Mike Smith, Chibitek");
    expect(markup).toContain(en["settings.stiki.signOut"]);
    expect(markup).toContain("chieOS apps, including Nexus and Mochii");
    expect(markup).not.toContain("Subscribe to chieOS?");
  });

  it("explains an unverified company in plain words", () => {
    const markup = view({ status: "signedOut", provider: null, error: "unverifiedIdentity" });
    expect(markup).toContain("verify this account");
    expect(en["settings.stiki.error.unverifiedIdentity"]).toBe("chieOS couldn't verify this account's company. Use your work account.");
  });
});
