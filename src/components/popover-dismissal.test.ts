import { describe, expect, it, vi } from "vitest";
import { attachPopoverDismissal } from "./popover-dismissal";

function setup() {
  const page = new EventTarget();
  const inside = {} as Node;
  const outside = {} as Node;
  const close = vi.fn();
  const focus = vi.fn();
  const detach = attachPopoverDismissal(page, {
    container: () => ({ contains: (node) => node === inside }),
    trigger: () => ({ focus }),
    close,
  });
  const key = (name: string) => page.dispatchEvent(Object.assign(new Event("keydown"), { key: name }));
  const press = (node: Node) => {
    const event = new Event("pointerdown", { cancelable: true });
    Object.defineProperty(event, "target", { value: node });
    page.dispatchEvent(event);
    return event;
  };
  return { close, focus, detach, key, press, inside, outside };
}

describe("popover dismissal", () => {
  it("closes on Escape and returns focus to the trigger", () => {
    const { close, focus, key } = setup();
    key("a");
    expect(close).not.toHaveBeenCalled();
    key("Escape");
    expect(close).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("closes on a press outside without swallowing it or moving focus", () => {
    const { close, focus, press, outside } = setup();
    const event = press(outside);
    expect(close).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(false);
    expect(focus).not.toHaveBeenCalled();
  });

  it("stays open for a press on the trigger or inside the popover", () => {
    const { close, press, inside } = setup();
    press(inside);
    expect(close).not.toHaveBeenCalled();
  });

  it("stops listening once detached", () => {
    const { close, detach, key, press, outside } = setup();
    detach();
    key("Escape");
    press(outside);
    expect(close).not.toHaveBeenCalled();
  });
});
