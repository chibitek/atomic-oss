// Types for workspace-restore-secrets.mjs as the server uses it
// (server/workspace-backup-secrets.ts). Keep in step with the implementation.
export interface WorkspaceSecretsBundle {
  credentials: Record<string, unknown>;
  vaultKey: { version: 1; ownerId: string; key: string } | null;
}
export declare const PORTABLE_CREDENTIAL_KEYS: string[];
export declare const WORKSPACE_SECRETS_REQUEST: "openmausbot:workspace-secrets";
export declare const WORKSPACE_SECRETS_RESULT: "openmausbot:workspace-secrets-result";
export declare function portableCredentials(document: unknown): Record<string, unknown>;
export declare function withStagedRestoreSecrets(document: Record<string, unknown>, id: string, bundle: unknown): Record<string, unknown>;
export declare function withAppliedRestoreSecrets(document: Record<string, unknown>, id: string, currentVaultKey: unknown): Record<string, unknown> | null;
