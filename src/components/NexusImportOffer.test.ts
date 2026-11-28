import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { boldRuns, consentBlocks } from "@/lib/nexus-import-offer";
import { CONSENT_COPY } from "../../server/nexus-memory/import-offer-copy";
import { NexusImportOfferView } from "./NexusImportOffer";

const noop = () => {};
const view = (state: Parameters<typeof NexusImportOfferView>[0]["state"], stiki: Parameters<typeof NexusImportOfferView>[0]["stiki"] = null) =>
  renderToStaticMarkup(createElement(NexusImportOfferView, { state, busy: false, stiki, onYes: noop, onNotNow: noop, onDismissSignIn: noop, onSignIn: noop, onCancelSignIn: noop }));
const decode = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

describe("the offer card", () => {
  it("shows Nexus's copy as written, with real Yes and Not now buttons", () => {
    const markup = view({ status: "offer", harness: "atomic", consentCopy: CONSENT_COPY, message: "m", botId: null });
    const { paragraphs } = consentBlocks(CONSENT_COPY);
    const text = decode(markup);
    for (const paragraph of paragraphs) expect(text).toContain(boldRuns(paragraph).map((run) => run.text).join(""));
    expect(markup).toContain("<strong>Nexus is now connected.</strong>");
    expect(markup).toContain(">Yes, copy my memories to Nexus</button>");
    expect(markup).toContain(">Not now</button>");
    expect(markup).not.toContain("[Yes");
  });

  it("asks to sign in first when signed out, and says Sign in again when expired", () => {
    const out = view({ status: "signIn", reason: "signed_out" }, { status: "signedOut", provider: null, error: null });
    expect(out).toContain("Sign in to finish connecting Nexus.");
    expect(out).toContain("Sign in with Google");
    expect(view({ status: "signIn", reason: "expired" }, { status: "signedOut", provider: null, error: null })).toContain("Sign in again to finish connecting Nexus.");
  });

  it("sends a window that cannot sign in to the computer", () => {
    expect(view({ status: "signIn", reason: "signed_out" })).toContain("sign in with Chibitek there");
  });

  it("renders nothing when hidden", () => {
    expect(view({ status: "hidden", reason: "answered" })).toBe("");
  });
});
