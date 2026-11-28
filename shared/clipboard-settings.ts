/** Local desktop clipboard preferences. History content is not exposed here. */
export interface ClipboardSettings {
  paused: boolean;
  retentionDays: number;
  maxBytes: number;
  excludedApps: string[];
  syncEnabled: boolean;
  botAccess: boolean;
}
