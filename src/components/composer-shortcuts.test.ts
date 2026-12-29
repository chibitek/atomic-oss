import { describe, expect, it } from "vitest";

import {
  composerFollowUpShortcutLabels,
  composerSendButtonTitle,
  composerSubmitIntent,
  type ComposerKeyLike,
} from "./composer-shortcuts";
import { SHORTCUT_GROUPS } from "@/lib/keyboard-shortcuts";

type Mods = Partial<Pick<ComposerKeyLike, "shiftKey" | "altKey" | "metaKey" | "ctrlKey">> & {
  key?: string;
  isComposing?: boolean;
};

const press = ({ key = "Enter", isComposing = false, ...mods }: Mods = {}): ComposerKeyLike => ({
  key,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ctrlKey: false,
  ...mods,
  nativeEvent: { isComposing },
});

const running = { busy: true, pickerOpen: false };
const idle = { busy: false, pickerOpen: false };

describe("composer Queue and Steer shortcuts while a turn runs", () => {
  it("steers with Cmd+Enter on macOS", () => {
    expect(composerSubmitIntent(press({ metaKey: true }), running)).toBe("steer");
  });

  it("steers with Ctrl+Enter on Windows and Linux", () => {
    expect(composerSubmitIntent(press({ ctrlKey: true }), running)).toBe("steer");
  });

  it("queues with Option+Enter on macOS and Alt+Enter on Windows and Linux", () => {
    // Option and Alt are the same altKey modifier on every platform.
    expect(composerSubmitIntent(press({ altKey: true }), running)).toBe("queue");
  });

  it("keeps plain Enter as the default action", () => {
    expect(composerSubmitIntent(press(), running)).toBe("send");
  });

  it("leaves Cmd/Ctrl+Alt+Enter alone instead of guessing", () => {
    expect(composerSubmitIntent(press({ metaKey: true, altKey: true }), running)).toBe("send");
    expect(composerSubmitIntent(press({ ctrlKey: true, altKey: true }), running)).toBe("send");
  });
});

describe("composer Enter when idle", () => {
  it("sends on plain Enter", () => {
    expect(composerSubmitIntent(press(), idle)).toBe("send");
  });

  it("still sends on the modified Enter chords, as before", () => {
    expect(composerSubmitIntent(press({ metaKey: true }), idle)).toBe("send");
    expect(composerSubmitIntent(press({ ctrlKey: true }), idle)).toBe("send");
    expect(composerSubmitIntent(press({ altKey: true }), idle)).toBe("send");
  });
});

describe("composer Enter guards", () => {
  it("keeps Shift+Enter as a newline, with or without other modifiers", () => {
    expect(composerSubmitIntent(press({ shiftKey: true }), running)).toBeNull();
    expect(composerSubmitIntent(press({ shiftKey: true }), idle)).toBeNull();
    expect(composerSubmitIntent(press({ shiftKey: true, metaKey: true }), running)).toBeNull();
    expect(composerSubmitIntent(press({ shiftKey: true, altKey: true }), running)).toBeNull();
  });

  it("never submits while an IME composition is being confirmed", () => {
    expect(composerSubmitIntent(press({ isComposing: true }), running)).toBeNull();
    expect(composerSubmitIntent(press({ isComposing: true, metaKey: true }), running)).toBeNull();
    expect(composerSubmitIntent(press({ isComposing: true, altKey: true }), running)).toBeNull();
  });

  it("leaves Enter to the slash-command or mention picker", () => {
    const picker = { busy: true, pickerOpen: true };
    expect(composerSubmitIntent(press(), picker)).toBeNull();
    expect(composerSubmitIntent(press({ metaKey: true }), picker)).toBeNull();
    expect(composerSubmitIntent(press({ ctrlKey: true }), picker)).toBeNull();
    expect(composerSubmitIntent(press({ altKey: true }), picker)).toBeNull();
  });

  it("ignores keys other than Enter", () => {
    expect(composerSubmitIntent(press({ key: "Tab", metaKey: true }), running)).toBeNull();
    expect(composerSubmitIntent(press({ key: "a" }), running)).toBeNull();
  });
});

describe("composer shortcut hints", () => {
  const labels = { steer: "Send into the running turn", queue: "Queue message", queueHint: "Sends when the current turn finishes", send: "Send" };

  it("names the platform keys", () => {
    expect(composerFollowUpShortcutLabels(true)).toEqual({ steer: "⌘↩", queue: "⌥↩" });
    expect(composerFollowUpShortcutLabels(false)).toEqual({ steer: "Ctrl+Enter", queue: "Alt+Enter" });
  });

  it("shows both shortcuts on the send button while a steer-capable turn runs", () => {
    expect(composerSendButtonTitle({ busy: true, canSteer: true, isMac: true, labels }))
      .toBe("Send into the running turn (⌘↩) · Queue message (⌥↩)");
    expect(composerSendButtonTitle({ busy: true, canSteer: true, isMac: false, labels }))
      .toBe("Send into the running turn (Ctrl+Enter) · Queue message (Alt+Enter)");
  });

  it("shows only the queue shortcut when the running engine cannot steer", () => {
    expect(composerSendButtonTitle({ busy: true, canSteer: false, isMac: false, labels }))
      .toBe("Sends when the current turn finishes (Alt+Enter)");
  });

  it("keeps the plain send tooltip when idle", () => {
    expect(composerSendButtonTitle({ busy: false, canSteer: true, isMac: true, labels })).toBe("Send");
  });

  it("lists both shortcuts in the keyboard shortcuts sheet", () => {
    const chat = SHORTCUT_GROUPS.find((group) => group.category === "Chat & Composer");
    expect(chat?.items.find((item) => item.id === "steer-running-turn")).toMatchObject({ macKeys: ["⌘", "Return"], winKeys: ["Ctrl", "Enter"] });
    expect(chat?.items.find((item) => item.id === "queue-after-turn")).toMatchObject({ macKeys: ["⌥", "Return"], winKeys: ["Alt", "Enter"] });
  });
});
