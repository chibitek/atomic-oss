// Check-in cards the person dismissed, kept on this device so a dismissed
// card does not return when its chat is reopened or the app restarts.
const KEY = "atomic.checkin.dismissed";
const LIMIT = 500;

type Store = Pick<Storage, "getItem" | "setItem">;

const defaultStore = (): Store | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

export function readDismissedCheckIns(store: Store | undefined = defaultStore()): string[] {
  try {
    const parsed: unknown = JSON.parse(store?.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function rememberDismissedCheckIn(id: string, store: Store | undefined = defaultStore()): string[] {
  const next = [...readDismissedCheckIns(store).filter((existing) => existing !== id), id].slice(-LIMIT);
  try {
    store?.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the card still hides for this session.
  }
  return next;
}
