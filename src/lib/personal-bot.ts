// The Private Bot on the desktop (shared/personal-bot.ts): what Settings and
// the sidebar read from the server, kept in one place so both show the same
// thing. Creation and account owners are desktop-only for now; a paired
// phone only shows the bot and its "Personal" badge.
import { useCallback, useEffect, useState } from "react";

import { api } from "@/state/store";
import type { EngineOwner, PersonalBotView, PersonalConnections } from "../../shared/personal-bot";

export const PERSONAL_BOT_VIEW_EVENT = "atomic:personal-bot-view";

/** Tell every open copy of the view to read it again (after a create or a toggle). */
export function announcePersonalBotChange(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PERSONAL_BOT_VIEW_EVENT));
}

/** The server's view, or null while loading or where it is not offered (a
 * paired phone, an older server): callers then show nothing. */
export function usePersonalBotView(): { view: PersonalBotView | null; reload: () => Promise<void> } {
  const [view, setView] = useState<PersonalBotView | null>(null);
  const reload = useCallback(async () => {
    try {
      setView(await api<PersonalBotView>("/api/personal-bot"));
    } catch {
      setView(null);
    }
  }, []);
  useEffect(() => {
    void reload();
    const onChange = () => void reload();
    window.addEventListener(PERSONAL_BOT_VIEW_EVENT, onChange);
    return () => window.removeEventListener(PERSONAL_BOT_VIEW_EVENT, onChange);
  }, [reload]);
  return { view, reload };
}

/** Whether the sidebar offers "Create your Private Bot". */
export function offersPersonalBot(view: PersonalBotView | null, remoteClient: boolean): boolean {
  return Boolean(view && view.allowed && !view.botId && !view.ownedByAnother && !remoteClient);
}

export async function setEngineOwner(instanceId: string, owner: EngineOwner): Promise<void> {
  await api(`/api/engine-owners/${encodeURIComponent(instanceId)}`, { method: "PUT", body: JSON.stringify({ owner }) });
  announcePersonalBotChange();
}

export async function setPersonalConnection(kind: keyof PersonalConnections, id: string, personal: boolean): Promise<PersonalConnections> {
  return api<PersonalConnections>("/api/personal-connections", { method: "PUT", body: JSON.stringify({ kind, id, personal }) });
}

/** Which connections are marked Personal; empty where the server does not say. */
export function usePersonalConnections(): { connections: PersonalConnections; reload: () => Promise<void>; set: (kind: keyof PersonalConnections, id: string, personal: boolean) => Promise<void> } {
  const [connections, setConnections] = useState<PersonalConnections>({ mcpServers: [], accounts: [] });
  const reload = useCallback(async () => {
    try {
      setConnections(await api<PersonalConnections>("/api/personal-connections"));
    } catch {
      /* an older server, or a paired client: nothing is marked */
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  const set = useCallback(async (kind: keyof PersonalConnections, id: string, personal: boolean) => {
    setConnections(await setPersonalConnection(kind, id, personal));
  }, []);
  return { connections, reload, set };
}
