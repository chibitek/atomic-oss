// A timer or alarm on this computer, as the server keeps it and the app shows it.
export interface AtomicTimer {
  id: string;
  kind: "timer" | "alarm";
  label: string;
  /** What a timer was set for; null for an alarm. */
  durationMs: number | null;
  endsAt: number;
  /** When it started ringing, or null while it waits. */
  ringingSince: number | null;
}

/** "3:07", "1:02:45": what is left, never below zero. */
export function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1_000));
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}
