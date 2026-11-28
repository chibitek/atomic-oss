import type { ReactElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState: () => [hooks.value, (next: string | null | ((value: string | null) => string | null)) => {
    hooks.value = typeof next === "function" ? next(hooks.value) : next;
  }],
  useEffect: (effect: () => void) => effect(),
}));
import { AutoCorrectCard } from "./DictationSettings";

function field(vocabulary: string[], change: (patch: unknown) => Promise<boolean>) {
  const state = { settings: { vocabulary, autoCorrect: true, useSubscriptions: false } } as DesktopDictationState;
  const tree = AutoCorrectCard({ state, change });
  function find(node: unknown): ReactElement | undefined {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.map(find).find(Boolean);
    const element = node as ReactElement<{ children?: unknown }>;
    return element.type === "textarea" ? element : find(element.props?.children);
  }
  return find(tree)!.props as {
    value: string;
    onChange: (event: { target: { value: string } }) => void;
    onBlur: () => Promise<void>;
  };
}
beforeEach(() => { hooks.value = null; });

it("retains typed words across fresh polling arrays and failed saves", async () => {
  const save = vi.fn().mockResolvedValue(false);
  field([], save).onChange({ target: { value: "Chibitek\nMochii" } });
  expect(field([], save).value).toBe("Chibitek\nMochii");
  await field([], save).onBlur();
  expect(field([], save).value).toBe("Chibitek\nMochii");
  expect(save).toHaveBeenCalledWith({ vocabulary: ["Chibitek", "Mochii"] });
});

it("releases a saved draft but preserves typing that happens during saving", async () => {
  let finish!: (saved: boolean) => void;
  const save = () => new Promise<boolean>((resolve) => { finish = resolve; });
  field([], save).onChange({ target: { value: "Chibitek" } });
  const pending = field([], save).onBlur();
  field([], save).onChange({ target: { value: "Chibitek\nMochii" } });
  finish(true);
  await pending;
  expect(field(["Chibitek"], save).value).toBe("Chibitek\nMochii");
  await field(["Chibitek"], async () => true).onBlur();
  expect(hooks.value).toBeNull();
  expect(field(["Chibitek", "Mochii"], save).value).toBe("Chibitek\nMochii");
});
