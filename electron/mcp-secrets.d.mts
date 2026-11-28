// Types for mcp-secrets.mjs as the server uses it (server/mcp-secrets.ts,
// server/mcp-registry.ts). Keep in step with the implementation.
export interface McpSecretSlot {
  env?: Record<string, string>;
  headers?: Record<string, string>;
  /** Parked command-line tokens, keyed by placeholder id. */
  args?: Record<string, string>;
}
export type McpSecrets = Record<string, McpSecretSlot>;
export type McpSecretStoreKind = "os" | "unavailable" | "insecure" | "plaintext";

export declare const MCP_SECRETS_CREDENTIAL_KEY: "mcpSecrets";
export declare const MCP_SECRETS_ENV: "OMB_MCP_SECRETS";
export declare const MCP_SECRET_STORE_ENV: "OMB_MCP_SECRET_STORE";
export declare const MCP_SECRET_PLACEHOLDER: string;
export declare const MCP_SECRETS_SAVE: "openmausbot:mcp-secrets-save";
export declare const MCP_SECRETS_SAVE_RESULT: "openmausbot:mcp-secrets-save-result";

export declare function mcpArgPlaceholder(id: string | number): string;
export declare function mcpArgPlaceholderId(value: unknown): string | null;
export declare function isSecretName(name: string): boolean;
export declare function looksLikeSecretValue(value: unknown): boolean;
export declare function isSecretEntry(name: string, value: unknown): boolean;

export declare function secureStdioLaunch(
  server: { command?: unknown; args?: unknown; env?: unknown },
  options?: { park?: boolean; previousParked?: Record<string, string> },
): {
  args: string[];
  env: Record<string, string>;
  parked: Record<string, string>;
  /** Indexes (0-based) of arguments that carry a token Atomic cannot move. */
  refused: number[];
  changed: boolean;
};

export declare function sanitizeMcpSecrets(value: unknown): McpSecrets;
export declare function hydrateMcpServerSecrets<T>(servers: T, secrets: McpSecrets): T;
export declare function splitMcpServerSecrets<T>(servers: T, previous?: McpSecrets): { servers: T; secrets: McpSecrets };
export declare function migrateMcpServerSecrets<C extends Record<string, unknown>>(
  config: C,
  credentials: Record<string, unknown>,
): {
  config: C;
  credentials: Record<string, unknown>;
  configChanged: boolean;
  credentialsChanged: boolean;
  moved: number;
  parked: number;
};
export declare function withMcpSecrets(credentials: Record<string, unknown>, secrets: McpSecrets): Record<string, unknown>;
export declare function mcpSecretsEnvironment(credentials: Record<string, unknown>, store: McpSecretStoreKind): Record<string, string>;
export declare function decodeMcpSecretsSaveRequest(raw: unknown): { requestId: string; secrets: McpSecrets } | null;
export declare function mcpSecretsSaveResult(requestId: string, ok: boolean, error?: string): {
  type: "openmausbot:mcp-secrets-save-result";
  requestId: string;
  ok: boolean;
  error?: string;
};
