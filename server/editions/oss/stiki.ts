// Open-source edition stub: chieOS / Stiki sign-in is removed from OSS.
export interface StikiIdentity {
  userId: string;
  orgId: string | null;
  orgName: string | null;
  email?: string;
  name?: string;
}

export interface StikiSessionSource {
  identity(): StikiIdentity | null;
  accessToken(): Promise<string | null>;
  refresh(): Promise<string | null>;
}

const SIGNED_OUT: StikiSessionSource = {
  identity: () => null,
  accessToken: async () => null,
  refresh: async () => null,
};

export function stikiSession(): StikiSessionSource { return SIGNED_OUT; }
export function stikiSignedIn(): boolean { return false; }
export function setStikiSessionSource(_next: StikiSessionSource | null): void {}
export function onStikiSessionChange(_listener: () => void): () => void { return () => {}; }

export class DesktopStikiSession implements StikiSessionSource {
  constructor(_post?: (message: never) => unknown) {}
  identity(): StikiIdentity | null { return null; }
  async accessToken(): Promise<string | null> { return null; }
  async refresh(): Promise<string | null> { return null; }
  receive(_raw: unknown): boolean { return false; }
}
