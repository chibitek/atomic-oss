// The timers and alarms waiting or ringing on this computer (server/timers.ts).
import { useEffect, useState, useSyncExternalStore } from "react";

import type { AtomicTimer } from "../../shared/timers";

let timers: readonly AtomicTimer[] = [];
const listeners = new Set<() => void>();

export function publishTimers(next: readonly AtomicTimer[]): void {
  timers = next;
  for (const listener of listeners) listener();
}

export async function refreshTimers(): Promise<void> {
  const response = await fetch("/api/timers").catch(() => null);
  if (!response?.ok) return;
  const body = (await response.json().catch(() => null)) as { timers?: AtomicTimer[] } | null;
  if (Array.isArray(body?.timers)) publishTimers(body.timers);
}

export async function removeTimer(id: string): Promise<boolean> {
  const response = await fetch(`/api/timers/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => null);
  if (!response?.ok) return false;
  await refreshTimers();
  return true;
}

export function useTimers(): { timers: readonly AtomicTimer[]; now: number } {
  const current = useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => timers,
  );
  const [now, setNow] = useState(() => Date.now());
  const running = current.length > 0;
  useEffect(() => { void refreshTimers(); }, []);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(tick);
  }, [running, current]);
  return { timers: current, now };
}
