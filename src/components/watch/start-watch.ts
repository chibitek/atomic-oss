// Starting Watch-Along from anywhere: a pasted link in a composer, the
// sidebar's compose menu or the command palette. Opens the video as a watch
// thread on Chibi and switches to it.
import { api, useStore } from "@/state/store";
import { parseYouTubeUrl } from "@/lib/youtube-url";

/** Whether Watch-Along is offered here (spec decision 6, as decided on Oct
 * 13, 2026: this computer is enrolled in Chibitek's organization, or a
 * verified Stiki session is a Chibitek account). The server decides; the
 * renderer only reads its answer from the config frame. */
export function useWatchAlongAccess(): boolean {
  const { state } = useStore();
  return state.config?.watchAlong?.access === true;
}

/** The video in `text` when it is nothing but one YouTube video link. */
export function watchLinkIn(text: string): { videoId: string; startS: number } | null {
  const trimmed = text.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  const link = parseYouTubeUrl(trimmed);
  return link.ok ? { videoId: link.videoId, startS: link.startS } : null;
}

type Dispatch = ReturnType<typeof useStore>["dispatch"];

/** Create the watch thread and open it. Rejects with the server's sentence. */
export async function startWatchAlong(dispatch: Dispatch, video: { videoId: string; startS: number }): Promise<void> {
  const created = await api<{ botId: string; threadId: string }>("/api/watch-along/threads", { method: "POST", body: JSON.stringify(video) });
  dispatch({ type: "switchTask", botId: created.botId, threadId: created.threadId });
}
