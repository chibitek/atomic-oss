import { useEffect, useRef } from "react";

export type ComputerPanelView = "computer" | "android" | "browser" | "routines" | "terminal";

const STORAGE_PREFIX = "omb-computer-panel-view";

function storageKey(botId: string): string {
  return `${STORAGE_PREFIX}:${botId}`;
}

export function readComputerPanelView(
  botId: string,
  storage: Pick<Storage, "getItem"> = localStorage,
): ComputerPanelView {
  try {
    const value = storage.getItem(storageKey(botId));
    if (value === "android" || value === "browser" || value === "routines" || value === "terminal") return value;
  } catch {
    // Storage can be unavailable in hardened or private renderer sessions.
  }
  return "computer";
}

export function writeComputerPanelView(
  botId: string,
  view: ComputerPanelView,
  storage: Pick<Storage, "setItem"> = localStorage,
): void {
  try {
    storage.setItem(storageKey(botId), view);
  } catch {
    // The in-memory React state still preserves the choice for this mount.
  }
}

/** Lets the composer's place picker open the Bot's computer panel on a
 * chosen tab (Computer, Routines, Browser, Terminal) without threading new
 * state through the store. A request is remembered until the panel reads it,
 * so it works whether the panel is closed (it mounts and takes the request)
 * or already open (it hears the live notification). */

type Listener = (botId: string, view: ComputerPanelView) => void;

const pending = new Map<string, ComputerPanelView>();
const listeners = new Set<Listener>();

export function requestComputerPanelView(botId: string, view: ComputerPanelView): void {
  // Persist too, so a panel that mounts later restores the same tab.
  if (typeof localStorage !== "undefined") writeComputerPanelView(botId, view);
  pending.set(botId, view);
  for (const listener of listeners) listener(botId, view);
}

/** The tab explicitly requested for this bot since the panel last looked, if any. */
export function takeRequestedComputerPanelView(botId: string): ComputerPanelView | null {
  const view = pending.get(botId) ?? null;
  pending.delete(botId);
  return view;
}

/** Applies tab requests for this bot while its panel is mounted. */
export function useComputerPanelViewRequest(botId: string, apply: (view: ComputerPanelView) => void): void {
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect(() => {
    const listener: Listener = (id, view) => {
      if (id !== botId) return;
      pending.delete(id);
      applyRef.current(view);
    };
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [botId]);
}
