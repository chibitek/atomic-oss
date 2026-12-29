import { useEffect } from "react";

import type { AppState } from "@/state/store";

/** Long user messages collapse behind a fade so pasted walls of text don't
 * bury the conversation; bots get full markdown. */
const USER_COLLAPSE_CHARS = 600;
const USER_COLLAPSE_LINES = 8;

export function isLongUserMessage(text: string): boolean {
  return text.length > USER_COLLAPSE_CHARS || text.split("\n").length > USER_COLLAPSE_LINES;
}

/** Opens a collapsed message when a search hit lands inside it, so the match is on screen. */
export function useExpandForSearchHit(
  focus: AppState["focusMessage"],
  threadId: string,
  messageId: string,
  collapsed: boolean,
  setExpanded: (expanded: boolean) => void,
): void {
  const hit = Boolean(focus?.matchText) && focus?.threadId === threadId && focus.messageId === messageId;
  useEffect(() => {
    if (hit && collapsed) setExpanded(true);
  }, [hit, collapsed, focus?.nonce, setExpanded]);
}
