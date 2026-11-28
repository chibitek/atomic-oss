// Secrets the removed connected-apps integration left in the desktop's
// encrypted credential store (credentials.bin). Atomic removed that
// integration on 2026-10-09 (apps now connect through the vendor's own MCP
// server), so nothing reads these fields any more. The boot sweep in main.mjs
// deletes them rather than keep a third-party key at rest with no way to
// remove it. Kept as data, never called. The server drops the matching
// config.json section itself (shared/removed-integration.ts).
const REMOVED_INTEGRATION_KEY = "composio";

export const REMOVED_CREDENTIAL_FIELDS = Object.freeze([
  `${REMOVED_INTEGRATION_KEY}ApiKey`,
  `${REMOVED_INTEGRATION_KEY}BrokerToken`,
  // The AssemblyAI key only fed the removed Teach a skill recorder.
  "assemblyAiApiKey",
]);

/** The credential document without fields no feature reads any more, and
 * whether anything was dropped. */
export function withoutRemovedCredentials(credentials) {
  if (!credentials || typeof credentials !== "object") return { credentials, changed: false };
  const present = REMOVED_CREDENTIAL_FIELDS.filter((field) => Object.hasOwn(credentials, field));
  if (!present.length) return { credentials, changed: false };
  const next = { ...credentials };
  for (const field of present) delete next[field];
  return { credentials: next, changed: true };
}
