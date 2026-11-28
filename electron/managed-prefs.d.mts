// Types for electron/managed-prefs.mjs, for the server (server/personal-bot.ts).
export interface ManagedPreferences {
  updateMode: "self" | "managed";
  updateChannel: "stable" | "beta" | null;
  googleSignIn: "required" | "suggested" | null;
  googleDomain: string | null;
  personalBot: "allowed" | "disabled";
  /** MDM PrivateBotChibiLink: "disabled" keeps the Private Bot and Chibi apart. */
  privateBotChibiLink: "allowed" | "disabled";
  /** MDM SubscriptionBots: "auto" (default) makes a bot per AI subscription; "off" makes none. */
  subscriptionBots: "auto" | "off";
  nexusMemory: "always" | "optional";
  /** MDM PawTemplate: "empty", "chibitek" or an https URL. */
  pawTemplate: string | null;
  /** MDM HipaaMode (server/hipaa.ts); null when the profile does not set it. */
  hipaaMode: "on" | "off" | null;
  /** MDM WatchAlongPublicTranscript, WatchAlongAppClient and WatchAlongOnDeviceSpeech
   * (server/watch-along/kill-switches.ts); null when the profile does not set them. */
  watchAlongPublicTranscript: "on" | "off" | null;
  watchAlongAppClient: "on" | "off" | null;
  watchAlongOnDeviceSpeech: "on" | "off" | null;
  locked: {
    updateMode: boolean;
    updateChannel: boolean;
    googleSignIn: boolean;
    googleDomain: boolean;
    personalBot: boolean;
    privateBotChibiLink: boolean;
    subscriptionBots: boolean;
    nexusMemory: boolean;
    pawTemplate: boolean;
    hipaaMode: boolean;
    watchAlongPublicTranscript: boolean;
    watchAlongAppClient: boolean;
    watchAlongOnDeviceSpeech: boolean;
  };
  ignored: readonly string[];
}

export declare const MANAGED_PREFS_DOMAIN: string;
export declare const MANAGED_PREFS_ROOT: string;
export declare const UNMANAGED: ManagedPreferences;
export declare const PERSONAL_BOT: readonly string[];
export declare const PRIVATE_BOT_CHIBI_LINK: readonly string[];
export declare const SUBSCRIPTION_BOTS: readonly string[];
export declare function managedPreferenceFiles(options?: { user?: string; root?: string }): string[];
export declare function normalizePawTemplate(value: unknown): string | null;
export declare function parseManagedPreferences(raw: unknown): ManagedPreferences;
export declare function readManagedPreferences(options?: {
  platform?: string;
  files?: string[];
  exists?: (file: string) => boolean;
  readPlist?: (file: string) => Promise<unknown>;
}): Promise<ManagedPreferences>;
