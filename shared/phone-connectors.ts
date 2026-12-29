// Which Marketplace services the iPhone can connect to by itself. The list of
// services is shared/mcp-featured.ts; this only says what is different on the
// phone, which registers itself with the service and signs in through a page on
// the phone itself (ios/Sources/CompanionCore/PhoneSignInReturn.swift). Checked
// on 2026-12-24 up to each service's sign-in page, with no account, by
// ios/Tests/CompanionCoreTests/PhoneConnectorLiveTests.swift.

/** Services that refuse the iPhone, with the reason. They stay available on the Mac. */
export const PHONE_CONNECTORS_REFUSED: Readonly<Record<string, string>> = Object.freeze({
  asana: "Does not let apps register themselves.",
  expensify: "Does not let apps register themselves.",
  github: "Does not let apps register themselves.",
  gong: "Refuses a sign-in that returns to the device.",
  hubspot: "Does not let apps register themselves.",
  semgrep: "Its sign-in answers invalid_target for its own address.",
  square: "Only serves the older SSE transport.",
  zoominfo: "Only accepts apps from vendors it approved.",
});

/** Services that need no sign-in. */
export const PHONE_CONNECTORS_OPEN: readonly string[] = Object.freeze(["cloudflare", "squarespace", "exa", "microsoft-learn"]);
