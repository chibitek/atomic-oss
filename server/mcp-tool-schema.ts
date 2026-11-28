// Provider-safe MCP tool input schemas.
//
// Every engine hands an MCP tool's inputSchema to its model provider as the
// function's parameters. The strict providers (OpenAI, xAI, Bedrock, Kimi…)
// require that root to be a plain `type: "object"` and refuse a root
// anyOf/oneOf/allOf/not outright — and a refused schema fails the whole turn,
// not just the one tool. The bundled cua-driver 0.22.1 ships exactly that
// shape on browser_prepare, which is what broke "This computer" for OpenCode
// once Windows started mounting the desktop in v0.1.83.
//
// The rewrite only relaxes what the model is TOLD. The MCP server still
// validates every call against its own schema — upstream cua-driver made the
// same move (#3311): a plain object root, with the conditional rules enforced
// in the tool itself.
//
// Nested schemas are also made Gemini-safe. Gemini (through OpenCode)
// answers a bare 400 Bad Request to the whole turn, not just the one tool,
// when any schema in it names "null" or gives a non-string enum. All of
// these ship today: `"type": ["object", "null"]` (cua-driver's
// verify_state), a `{ "type": "null" }` choice in anyOf/oneOf (cua-driver's
// drag, Vercel's search_repo) and a numeric const (Vercel's
// get_vercel_ci_job_run_logs). The null is dropped, since a property that
// may be null may simply be left out; a type array left with several types
// becomes an anyOf of them, and a choice list left with one branch becomes
// that branch. A non-string enum or const moves into the description, so
// the model still knows the allowed values.
type JsonObject = Record<string, unknown>;

const ROOT_COMBINATORS = ["anyOf", "oneOf", "allOf", "not"] as const;

function isObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function branches(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}

/** The object shape a schema implies, gathered through its combinators.
 * Its own declarations win over a branch's narrower copy; a property that
 * only a branch declares is kept so the model still knows it exists. A name
 * is required when the schema or an allOf branch requires it, or when every
 * anyOf/oneOf choice does — a requirement of only one choice is not. */
function objectShape(schema: JsonObject): { properties: JsonObject; required: string[] } {
  const properties: JsonObject = isObject(schema.properties) ? { ...schema.properties } : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required.filter((key) => typeof key === "string") : []);

  const adopt = (shape: { properties: JsonObject }) => {
    for (const [key, value] of Object.entries(shape.properties)) if (!(key in properties)) properties[key] = value;
  };

  for (const branch of branches(schema.allOf)) {
    const shape = objectShape(branch);
    adopt(shape);
    for (const key of shape.required) required.add(key);
  }
  for (const keyword of ["anyOf", "oneOf"] as const) {
    const choices = branches(schema[keyword]).map(objectShape);
    if (choices.length === 0) continue;
    for (const choice of choices) adopt(choice);
    for (const key of choices[0].required) {
      if (choices.every((choice) => choice.required.includes(key))) required.add(key);
    }
  }
  return { properties, required: [...required] };
}

function describesObject(type: unknown): boolean {
  return type === undefined || type === "object" || (Array.isArray(type) && type.includes("object"));
}

// Where a schema keeps its sub-schemas. Any other keyword's value (default,
// examples, required, enum...) is data and is never walked.
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]);
const SCHEMA_LISTS = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);
const SCHEMA_VALUES = new Set(["items", "additionalProperties", "not", "contains", "propertyNames", "if", "then", "else",
  "unevaluatedItems", "unevaluatedProperties"]);

const nonEmptyStrings = (values: unknown) =>
  Array.isArray(values) && values.length > 0 && values.every((entry) => typeof entry === "string");

const isNullType = (branch: unknown) => isObject(branch) && branch.type === "null" && Object.keys(branch).length === 1;

/** Applies `rewrite` to each entry, returning the same container when no
 * entry changed. */
function mapEntries<T extends unknown[] | JsonObject>(container: T, rewrite: (value: unknown) => unknown): T {
  if (Array.isArray(container)) {
    const items = container.map(rewrite);
    return (items.some((item, index) => item !== container[index]) ? items : container) as T;
  }
  let out: JsonObject | undefined;
  for (const [key, value] of Object.entries(container)) {
    const next = rewrite(value);
    if (next !== value) (out ??= { ...container })[key] = next;
  }
  return (out ?? container) as T;
}

/** `schema` in the shape Gemini accepts (see the header). Returns the same
 * value when nothing changed; never mutates. */
function geminiSafe(schema: unknown): unknown {
  if (!isObject(schema)) return schema;
  let out: JsonObject | undefined;
  const edit = () => (out ??= { ...schema });
  const describe = (note: string) => {
    const current = (out ?? schema).description;
    edit().description = typeof current === "string" && current ? `${current} ${note}` : note;
  };
  for (const [key, value] of Object.entries(schema)) {
    if (key === "type" && Array.isArray(value)) {
      const types = [...new Set(value.filter((type): type is string => typeof type === "string" && type !== "null"))];
      delete edit().type;
      if (types.length === 1) edit().type = types[0];
      else if (types.length > 1 && !("anyOf" in schema)) edit().anyOf = types.map((type) => ({ type }));
    } else if ((key === "enum" || key === "const") && !nonEmptyStrings(key === "enum" ? value : [value])) {
      // OpenCode sends a const as a one-value enum, so both must be strings.
      delete edit()[key];
      const values = key === "enum" && Array.isArray(value) ? value : [value];
      if (values.length > 0) describe(`Allowed: ${values.map((entry) => JSON.stringify(entry)).join(", ")}.`);
    } else if (SCHEMA_LISTS.has(key) && Array.isArray(value)) {
      const branches = mapEntries(value, geminiSafe);
      const kept = key !== "allOf" && branches.some(isNullType) ? branches.filter((branch) => !isNullType(branch)) : branches;
      if (kept.length === 1 && kept.length !== branches.length && isObject(kept[0])) {
        // A lone surviving choice is inlined; the schema's own keywords (a
        // description, a default) win over the branch's.
        delete edit()[key];
        out = { ...kept[0], ...out };
      } else if (kept !== value) {
        if (kept.length > 0) edit()[key] = kept;
        else delete edit()[key];
      }
    } else if (SCHEMA_MAPS.has(key) && isObject(value)) {
      const next = mapEntries(value, geminiSafe);
      if (next !== value) edit()[key] = next;
    } else if (SCHEMA_VALUES.has(key)) {
      const next = Array.isArray(value) ? mapEntries(value, geminiSafe) : geminiSafe(value);
      if (next !== value) edit()[key] = next;
    }
  }
  return out ?? schema;
}

/** A strict-provider-safe version of an MCP tool's inputSchema. A schema
 * that is already safe is returned as the same object, so callers can tell
 * whether anything changed. The input is never mutated. */
export function providerSafeInputSchema(schema: unknown): JsonObject {
  if (!isObject(schema) || !describesObject(schema.type)) return { type: "object", properties: {} };
  const flat = geminiSafe(schema) as JsonObject;
  if (flat !== schema) return providerSafeInputSchema({ ...flat, type: "object" });
  if (schema.type === "object" && ROOT_COMBINATORS.every((keyword) => !(keyword in schema))) return schema;

  const { properties, required } = objectShape(schema);
  const safe: JsonObject = { ...schema, type: "object", properties };
  for (const keyword of ROOT_COMBINATORS) delete safe[keyword];
  if (required.length > 0) safe.required = required;
  else delete safe.required;
  return safe;
}

/** Rewrites tools/list responses on an MCP stdio stream. Only a response to
 * a tools/list the agent actually sent is touched; every other line — tool
 * results, notifications, errors, non-JSON — passes through byte-for-byte. */
export function createToolListNormalizer(): {
  /** Record an agent → server line. */
  observeRequest: (line: string) => void;
  /** Map a server → agent line to what the agent should receive. */
  rewriteResponse: (line: string) => string;
} {
  // JSON-RPC ids may be numbers or strings, and 7 is not "7".
  const pending = new Set<string>();
  const idKey = (id: unknown) => `${typeof id}:${String(id)}`;

  return {
    observeRequest(line) {
      let frame: unknown;
      try {
        frame = JSON.parse(line);
      } catch {
        return;
      }
      if (isObject(frame) && frame.method === "tools/list" && (typeof frame.id === "number" || typeof frame.id === "string")) {
        pending.add(idKey(frame.id));
      }
    },
    rewriteResponse(line) {
      if (pending.size === 0) return line;
      let frame: unknown;
      try {
        frame = JSON.parse(line);
      } catch {
        return line;
      }
      if (!isObject(frame) || "method" in frame || !pending.delete(idKey(frame.id))) return line;
      if (!isObject(frame.result) || !Array.isArray(frame.result.tools)) return line;

      let changed = false;
      const tools = frame.result.tools.map((tool: unknown) => {
        if (!isObject(tool)) return tool;
        const inputSchema = providerSafeInputSchema(tool.inputSchema);
        if (inputSchema === tool.inputSchema) return tool;
        changed = true;
        return { ...tool, inputSchema };
      });
      return changed ? JSON.stringify({ ...frame, result: { ...frame.result, tools } }) : line;
    },
  };
}
