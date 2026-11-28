import { describe, expect, it } from "vitest";

import { createToolListNormalizer, providerSafeInputSchema } from "./mcp-tool-schema.ts";

// Verbatim from `cua-driver describe browser_prepare`, cua-driver 0.22.1 —
// the driver OpenMausBot bundles. Strict providers (OpenAI, xAI, Bedrock,
// Kimi) reject the root anyOf whose branches carry no `type: "object"`.
const BROWSER_PREPARE_0_22_1 = {
  additionalProperties: true,
  anyOf: [
    { required: ["pid"] },
    {
      properties: {
        allow_launch: { const: true },
        profile: { properties: { mode: { enum: ["isolated_new", "isolated_named"] } }, required: ["mode"] },
      },
      required: ["allow_launch", "profile"],
    },
  ],
  properties: {
    allow_launch: { description: "Allow a separate driver-owned isolated Chromium process to be launched (default false).", type: "boolean" },
    pid: { description: "Browser process id to prepare.", type: "integer" },
    profile: {
      additionalProperties: false,
      properties: {
        mode: { enum: ["isolated_new", "isolated_named"], type: "string" },
        name: { description: "Required only for isolated_named.", type: "string" },
      },
      required: ["mode"],
      type: "object",
    },
    session: { description: "Public session label.", type: "string" },
    strategy: {
      additionalProperties: false,
      properties: { kind: { enum: ["existing_profile"], type: "string" } },
      required: ["kind"],
      type: "object",
    },
    window_id: { description: "Exact native window approval anchor.", type: "integer" },
  },
  required: [],
  type: "object",
};

const ROOT_COMBINATORS = ["anyOf", "oneOf", "allOf", "not"];

describe("providerSafeInputSchema", () => {
  it("gives the bundled driver's browser_prepare a plain object root", () => {
    const safe = providerSafeInputSchema(BROWSER_PREPARE_0_22_1);

    expect(safe.type).toBe("object");
    for (const keyword of ROOT_COMBINATORS) expect(safe).not.toHaveProperty(keyword);
    // The root declarations are authoritative, not the narrower branch copies.
    expect(safe.properties).toEqual(BROWSER_PREPARE_0_22_1.properties);
    // pid OR (allow_launch AND profile): nothing is required by every choice.
    expect(safe.required).toBeUndefined();
    expect(safe.additionalProperties).toBe(true);
  });

  it("returns an already provider-safe schema unchanged", () => {
    const schema = {
      type: "object",
      properties: { value: { anyOf: [{ type: "string" }, { type: "integer" }] } },
      required: ["value"],
      additionalProperties: false,
    };
    expect(providerSafeInputSchema(schema)).toBe(schema);
  });

  it("keeps properties declared only inside root choice branches, required by none of them", () => {
    const safe = providerSafeInputSchema({
      oneOf: [
        { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
        { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
      ],
    });
    expect(safe).toEqual({ type: "object", properties: { query: { type: "string" }, id: { type: "integer" } } });
  });

  it("keeps a requirement every choice branch shares", () => {
    const safe = providerSafeInputSchema({
      type: "object",
      properties: { target: { type: "string" }, x: { type: "number" }, ref: { type: "string" } },
      anyOf: [{ required: ["target", "x"] }, { required: ["ref", "target"] }],
    });
    expect(safe.required).toEqual(["target"]);
  });

  it("hoists allOf branches, whose requirements all hold", () => {
    const safe = providerSafeInputSchema({
      type: "object",
      properties: { a: { type: "string" } },
      required: ["a"],
      allOf: [{ properties: { b: { type: "number" } }, required: ["b"] }],
    });
    expect(safe).toEqual({ type: "object", properties: { a: { type: "string" }, b: { type: "number" } }, required: ["a", "b"] });
  });

  it("drops a root not, which no strict provider accepts and cannot be restated", () => {
    const safe = providerSafeInputSchema({ type: "object", properties: { a: { type: "string" } }, not: { required: ["a"] } });
    expect(safe).toEqual({ type: "object", properties: { a: { type: "string" } } });
  });

  it("types an untyped or multi-typed object root", () => {
    expect(providerSafeInputSchema({ properties: { a: { type: "string" } } })).toEqual({
      type: "object",
      properties: { a: { type: "string" } },
    });
    expect(providerSafeInputSchema({ type: ["object", "null"], properties: {} })).toEqual({ type: "object", properties: {} });
  });

  it("collapses nested nullable type arrays, which Gemini refuses with a 400", () => {
    // Trimmed from cua-driver's verify_state, the tool that failed every
    // OpenCode + Gemini turn with "Bad Request".
    const verifyState = {
      type: "object",
      required: ["expect"],
      properties: {
        include_screenshot: { type: ["boolean", "null"] },
        expect: {
          type: "array",
          items: {
            type: "object",
            properties: {
              element: {
                type: ["object", "null"],
                required: ["selector"],
                properties: { selector: { type: "object", properties: {} }, value_equals: { type: ["string", "null"] } },
              },
            },
          },
        },
      },
    };
    expect(providerSafeInputSchema(verifyState)).toEqual({
      type: "object",
      required: ["expect"],
      properties: {
        include_screenshot: { type: "boolean" },
        expect: {
          type: "array",
          items: {
            type: "object",
            properties: {
              element: {
                type: "object",
                required: ["selector"],
                properties: { selector: { type: "object", properties: {} }, value_equals: { type: "string" } },
              },
            },
          },
        },
      },
    });
  });

  it("drops a null choice from anyOf/oneOf, inlining a lone survivor", () => {
    // Vercel's search_repo and cua-driver's drag, trimmed.
    expect(providerSafeInputSchema({
      type: "object",
      properties: {
        namespaceId: { description: "Namespace.", anyOf: [{ oneOf: [{ type: "string" }, { type: "number" }] }, { type: "null" }] },
        target: { anyOf: [{ type: "object", properties: { kind: { const: "window", type: "string" } } }, { type: "null" }] },
        mode: { oneOf: [{ type: "string" }, { type: "integer" }, { type: "null" }] },
      },
    })).toEqual({
      type: "object",
      properties: {
        namespaceId: { description: "Namespace.", oneOf: [{ type: "string" }, { type: "number" }] },
        target: { type: "object", properties: { kind: { const: "window", type: "string" } } },
        mode: { oneOf: [{ type: "string" }, { type: "integer" }] },
      },
    });
  });

  it("moves a non-string const or enum into the description, and never reads property names or data as keywords", () => {
    // Vercel's get_vercel_ci_job_run_logs `follow`, plus keyword-named properties and a default.
    expect(providerSafeInputSchema({
      type: "object",
      properties: {
        follow: { anyOf: [{ type: "number", const: 0 }, { type: "number", const: 1 }] },
        level: { type: "integer", enum: [1, 2], description: "Depth." },
        const: { type: "string", default: { type: ["a", "null"] } },
        mode: { type: "string", enum: ["a", "b"] },
      },
    })).toEqual({
      type: "object",
      properties: {
        follow: { anyOf: [{ type: "number", description: "Allowed: 0." }, { type: "number", description: "Allowed: 1." }] },
        level: { type: "integer", description: "Depth. Allowed: 1, 2." },
        const: { type: "string", default: { type: ["a", "null"] } },
        mode: { type: "string", enum: ["a", "b"] },
      },
    });
  });

  it("turns a nested multi-type array into anyOf, and leaves a property named type alone", () => {
    expect(providerSafeInputSchema({
      type: "object",
      properties: { id: { type: ["string", "integer", "null"] }, type: { type: "string", enum: ["a", "b"] } },
    })).toEqual({
      type: "object",
      properties: { id: { anyOf: [{ type: "string" }, { type: "integer" }] }, type: { type: "string", enum: ["a", "b"] } },
    });
  });

  it("gives a missing or non-object root an open object schema", () => {
    expect(providerSafeInputSchema(undefined)).toEqual({ type: "object", properties: {} });
    expect(providerSafeInputSchema([])).toEqual({ type: "object", properties: {} });
    expect(providerSafeInputSchema({ type: "string" })).toEqual({ type: "object", properties: {} });
  });

  it("does not mutate the schema it was given", () => {
    const before = JSON.stringify(BROWSER_PREPARE_0_22_1);
    providerSafeInputSchema(BROWSER_PREPARE_0_22_1);
    expect(JSON.stringify(BROWSER_PREPARE_0_22_1)).toBe(before);
  });
});

describe("createToolListNormalizer", () => {
  const list = (id: unknown, tools: unknown[]) => JSON.stringify({ jsonrpc: "2.0", id, result: { tools } });

  it("rewrites the schemas in the response to a tools/list the agent sent", () => {
    const normalizer = createToolListNormalizer();
    normalizer.observeRequest(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }));

    const rewritten = JSON.parse(normalizer.rewriteResponse(list(7, [{ name: "browser_prepare", inputSchema: BROWSER_PREPARE_0_22_1 }])));

    expect(rewritten.id).toBe(7);
    expect(rewritten.result.tools[0].name).toBe("browser_prepare");
    expect(rewritten.result.tools[0].inputSchema).not.toHaveProperty("anyOf");
  });

  it("matches string ids exactly and forgets an id once answered", () => {
    const normalizer = createToolListNormalizer();
    normalizer.observeRequest(JSON.stringify({ jsonrpc: "2.0", id: "7", method: "tools/list" }));
    const numeric = list(7, [{ name: "t", inputSchema: BROWSER_PREPARE_0_22_1 }]);
    expect(normalizer.rewriteResponse(numeric)).toBe(numeric);

    const first = list("7", [{ name: "t", inputSchema: BROWSER_PREPARE_0_22_1 }]);
    expect(normalizer.rewriteResponse(first)).not.toBe(first);
    expect(normalizer.rewriteResponse(first)).toBe(first);
  });

  it("passes every other line through byte-for-byte", () => {
    const normalizer = createToolListNormalizer();
    normalizer.observeRequest(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "x" } }));
    const callResult = list(1, [{ name: "looks-like-a-list", inputSchema: BROWSER_PREPARE_0_22_1 }]);
    for (const line of [callResult, "not json", '{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}']) {
      expect(normalizer.rewriteResponse(line)).toBe(line);
    }
  });

  it("leaves an error response and an already-safe list untouched", () => {
    const normalizer = createToolListNormalizer();
    normalizer.observeRequest(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
    const error = JSON.stringify({ jsonrpc: "2.0", id: 2, error: { code: -32603, message: "boom" } });
    expect(normalizer.rewriteResponse(error)).toBe(error);

    normalizer.observeRequest(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }));
    const safe = list(3, [{ name: "click", inputSchema: { type: "object", properties: {} } }]);
    expect(normalizer.rewriteResponse(safe)).toBe(safe);
  });
});
