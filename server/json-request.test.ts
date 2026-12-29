import { expect, it } from "vitest";

import { isJsonRequest } from "./json-request.ts";

it.each([
  ["application/json", true],
  ["Application/JSON; charset=utf-8", true],
  ["application/jsonp", false],
  ["application/x-www-form-urlencoded", false],
  ["text/plain", false],
  [undefined, false],
])("reads %s as JSON: %s", (contentType, expected) => {
  expect(isJsonRequest({ headers: { "content-type": contentType } })).toBe(expected);
});
