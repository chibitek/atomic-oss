// Which memory systems Atomic may use. Owner rule (Erick Grau, 2026-10-24):
// "Only Nexus and PAW locally are allowed, or OMI."
//
//   chibitek-nexus  the hosted Chibitek Nexus MCP server (server/nexus-memory)
//   paw             the local PAW markdown workspace
//   omi             Omi, through its own MCP server (omi-memory)
//
// Everything else is out: an engine's own built-in memory, a memory-provider
// plugin (the community "Nexus Memory" plugin on a local Qdrant, Honcho, mem0
// and friends), and any vector store Atomic would have to install. Atomic never
// installs, configures, recommends or health-checks them, and turns them off in
// the sessions it runs (server/drivers/acp/hermes-memory-lock.ts).
// memory-policy.test.ts keeps them from coming back.

export const ALLOWED_MEMORY_BACKENDS = ["chibitek-nexus", "paw", "omi"] as const;
export type AllowedMemoryBackend = (typeof ALLOWED_MEMORY_BACKENDS)[number];

/** Hermes plugin names Atomic disables in every Hermes-family session, on top
 * of any memory-provider plugin it detects under `<home>/plugins`. "nexus" is
 * the community Nexus Memory plugin (not Chibitek Nexus, which is an MCP
 * server); the rest are Hermes' bundled memory providers. */
export const BLOCKED_HERMES_MEMORY_PLUGINS: readonly string[] = [
  "byterover",
  "honcho",
  "mem0",
  "nexus",
  "nexus-memory",
  "retaindb",
  "supermemory",
];
