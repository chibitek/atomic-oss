// The legacy browser-side welcome gate: a localStorage marker older builds set
// when their first-run card was finished. The welcome flow still honours it so
// an upgraded install does not re-run onboarding, and writes it once on
// completion so a downgrade stays quiet. Nothing here leaves the machine.
const GATE_KEY = "omb-email-gate";

export function emailGateDone(): boolean {
  try {
    return Boolean(localStorage.getItem(GATE_KEY));
  } catch {
    return false;
  }
}

export function setEmailGateDone(status: "submitted" | "skipped") {
  try {
    localStorage.setItem(GATE_KEY, status);
  } catch {
    /* storage unavailable: the server-side completion record still holds */
  }
}
