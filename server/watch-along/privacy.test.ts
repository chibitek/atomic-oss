import { describe, expect, it } from "vitest";

import { checkQuestion, watchModelGate, watchSendRefusal } from "./privacy.ts";

const OPEN = watchModelGate({ workspaceHipaa: false, botHipaa: false });

describe("checkQuestion", () => {
  it("A9: refuses a question with a date of birth and a phone number", () => {
    expect(checkQuestion("patient DOB 01/02/1980, call 555-123-4567")).toEqual({
      ok: false, reasons: ["contains a date of birth", "contains a phone number"],
    });
  });

  it("refuses email, SSN, record numbers, card numbers and sensitivity tags", () => {
    for (const text of ["mail me at pat@example.com", "SSN 123-45-6789", "MRN 4471", "card 4111 1111 1111 1111", "[PHI] what is this", "#client notes"]) {
      expect(checkQuestion(text).ok, text).toBe(false);
    }
  });

  it("lets an ordinary question through", () => {
    expect(checkQuestion("What is the command on screen at 3:42?")).toEqual({ ok: true });
  });
});

describe("watchModelGate", () => {
  it("stops model calls and frames in HIPAA mode, the workspace's or the bot's", () => {
    expect(OPEN).toEqual({ models: true, frames: true, hipaa: false });
    expect(watchModelGate({ workspaceHipaa: true, botHipaa: false })).toEqual({ models: false, frames: false, hipaa: true });
    expect(watchModelGate({ workspaceHipaa: false, botHipaa: true })).toEqual({ models: false, frames: false, hipaa: true });
  });
});

describe("watchSendRefusal", () => {
  it("only applies to watch threads", () => {
    expect(watchSendRefusal({}, "DOB 01/02/1980", OPEN)).toBeNull();
    expect(watchSendRefusal(null, "DOB 01/02/1980", OPEN)).toBeNull();
  });

  it("refuses personal data in one plain sentence", () => {
    expect(watchSendRefusal({ kind: "watch" }, "patient DOB 01/02/1980, call 555-123-4567", OPEN)).toEqual({
      status: 400,
      code: "watch_private_data",
      error: "Your question was not sent because it contains a date of birth and contains a phone number. Take that out and ask again.",
    });
  });

  it("refuses everything in HIPAA mode", () => {
    const refusal = watchSendRefusal({ kind: "watch" }, "what is that tool?", watchModelGate({ workspaceHipaa: true, botHipaa: false }));
    expect(refusal).toMatchObject({ status: 409, code: "watch_hipaa" });
  });

  it("lets an ordinary question through", () => {
    expect(watchSendRefusal({ kind: "watch" }, "what is that tool?", OPEN)).toBeNull();
  });
});
