// The TypeSafe key: the process environment wins, else ~/.atomic/.env in
// either `KEY=value` or `export KEY="value"` form; the Vercel AI Gateway
// route only when switched on and keyed.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { jevRoute, readEnvKey } from "./key.ts";

const envFile = (text: string) => {
  const file = join(mkdtempSync(join(tmpdir(), "jev-key-")), ".env");
  writeFileSync(file, text);
  return file;
};

describe("readEnvKey", () => {
  it("reads the plain KEY=value form", () => {
    expect(readEnvKey("TYPESAFE_API_KEY", {}, envFile("OTHER=1\nTYPESAFE_API_KEY=ts-plain-123\n"))).toBe("ts-plain-123");
  });

  it("reads the export KEY=\"value\" form, and single quotes", () => {
    expect(readEnvKey("TYPESAFE_API_KEY", {}, envFile('export TYPESAFE_API_KEY="ts-quoted-456"\n'))).toBe("ts-quoted-456");
    expect(readEnvKey("TYPESAFE_API_KEY", {}, envFile("  export TYPESAFE_API_KEY='ts-single-789'  \r\n"))).toBe("ts-single-789");
  });

  it("lets the process environment win over the file", () => {
    expect(readEnvKey("TYPESAFE_API_KEY", { TYPESAFE_API_KEY: " ts-env " }, envFile("TYPESAFE_API_KEY=ts-file\n"))).toBe("ts-env");
  });

  it("is undefined for a missing file, an empty value or a similar name", () => {
    expect(readEnvKey("TYPESAFE_API_KEY", {}, join(tmpdir(), "no-such-dir-jev", ".env"))).toBeUndefined();
    expect(readEnvKey("TYPESAFE_API_KEY", {}, envFile("TYPESAFE_API_KEY=\n"))).toBeUndefined();
    expect(readEnvKey("TYPESAFE_API_KEY", {}, envFile("MY_TYPESAFE_API_KEY=x\nTYPESAFE_API_KEY_OLD=y\n"))).toBeUndefined();
    expect(readEnvKey("bad name", { "bad name": "x" }, envFile(""))).toBeUndefined();
  });
});

describe("jevRoute", () => {
  it("uses TypeSafe directly by default, and nothing without a key", () => {
    const empty = envFile("");
    expect(jevRoute({}, empty)).toBeUndefined();
    expect(jevRoute({ TYPESAFE_API_KEY: "ts-1" }, empty)).toEqual({ via: "typesafe", key: "ts-1" });
  });

  it("switches to the Vercel AI Gateway only with the switch and its own key", () => {
    const empty = envFile("");
    expect(jevRoute({ JEV_VIA_VERCEL_GATEWAY: "1", TYPESAFE_API_KEY: "ts-1" }, empty)).toBeUndefined();
    expect(jevRoute({ JEV_VIA_VERCEL_GATEWAY: "1", AI_GATEWAY_API_KEY: "gw-1" }, empty)).toEqual({ via: "vercel-gateway", key: "gw-1" });
    expect(jevRoute({}, envFile('export JEV_VIA_VERCEL_GATEWAY=1\nexport AI_GATEWAY_API_KEY="gw-2"\n'))).toEqual({ via: "vercel-gateway", key: "gw-2" });
  });
});
