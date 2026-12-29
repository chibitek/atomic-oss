import { expect, it } from "vitest";

import { imeComposing } from "./ime";

it.each([
  ["a composing key", { isComposing: true, keyCode: 13 }, true],
  ["WebKit's confirming Enter", { isComposing: false, keyCode: 229 }, true],
  ["a plain Enter", { isComposing: false, keyCode: 13 }, false],
])("treats %s as composing: %s", (_name, event, expected) => {
  expect(imeComposing(event)).toBe(expected);
});
