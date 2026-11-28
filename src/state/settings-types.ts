// Settings navigation IDs, shared by the store and settings map.
export type AppSettingsSection =
  | "general"
  | "setup"
  | "accounts"
  | "vault"
  | "desktopWorkspaces"
  | "organization"
  | "appearance"
  | "experimental"
  | "connections"
  | "freeModels"
  | "engines"
  | "addons"
  | "assistants"
  | "companion"
  | "remote"
  | "computer"
  | "usage"
  | "people"
  | "activity"
  | "backups"
  | "workspaces"
  | "engineTiers"
  | "repos"
  | "personalBot"
  | "memory"
  // Tabs added with the grouped Settings map (src/lib/settings-map.ts).
  | "botDefaults"
  | "marketplace"
  | "mcpServers"
  // System-wide dictation and the workspace HIPAA switch (docs/chibitek/dictation.md).
  | "clipboard"
  | "dictation"
  // Spoken-reply voices, restored to app Settings (src/components/AppVoiceSettings.tsx).
  | "voice"
  // Watch-Along's transcript sources (apps/docs/content/docs/features/watch-along.mdx).
  | "watchAlong";

export type BotSettingsSection =
  | "overview"
  | "identity"
  | "slack"
  | "soul"
  | "skills"
  | "memory"
  | "routines"
  | "access"
  | "model"
  | "permissions"
  | "voice"
  | "visibility"
  | "history"
  | "usage";
