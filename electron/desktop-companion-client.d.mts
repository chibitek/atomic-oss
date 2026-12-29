// Types for desktop-companion-client.mjs as the headless server uses it
// (server/index.ts, Linked Chibis). Keep in step with the implementation.
export interface DesktopCompanionAccess {
  endpoint: string;
  token: string;
  deviceId: string;
  serverName: string;
}

export declare function pairDesktopCompanion(input: {
  endpoint: string;
  code?: string;
  deviceName?: string;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  requestId?: string;
  interfaces?: unknown;
}): Promise<DesktopCompanionAccess>;
