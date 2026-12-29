import { EmojiButton } from "./EmojiButton";
import { useRef, useState } from "react";
import { SmilePlus } from "lucide-react";
import { api, useStore, type Message } from "@/state/store";
import { EmojiPicker } from "./EmojiPicker";
import { emojiCatalog, quickEmoji } from "../../shared/emoji";
import { peerLine } from "@/lib/peer-message";

export function MessageReactions({ threadId, message }: { threadId: string; message: Message }) {
  const { dispatch } = useStore();
  const [picker, setPicker] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const reactions = message.reactions ?? [];
  const selected = [...new Set(reactions.map(item => item.emoji))];
  // Only the person reacts, and only to what others said — a peer delivery
  // reads as that bot speaking, so the bar stays under it. Their own lines
  // keep any reactions already on them but offer no way to add more.
  const own = message.role === "user" && !peerLine(message);
  if (own && selected.length === 0) return null;
  const toggle = async (emoji: string) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(""); setPicker(false);
    try {
      const result = await api<{ message: Message }>(`/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(message.id)}/reactions`,
        { method: "POST", body: JSON.stringify({ emoji }) });
      dispatch({ type: "messagePatched", threadId, message: result.message });
    } catch { setError("Could not save the reaction. Try again."); }
    finally { pending.current = false; setBusy(false); }
  };
  const button = (emoji: string, showCount: boolean) => {
    const active = reactions.some(item => item.emoji === emoji && item.by === "user");
    const name = emojiCatalog.find(item => item[0] === emoji)?.[1] ?? emoji;
    return <EmojiButton key={emoji} emoji={emoji} disabled={busy} label={`${active ? "Remove" : "Add"} ${name} reaction`}
      pressed={active} onPick={value => void toggle(value)}
      className="min-h-9 min-w-9 rounded-lg px-2 hover:bg-raised aria-pressed:bg-accent/15 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50">
      {showCount && <span className="ml-1 text-xs">{reactions.filter(item => item.emoji === emoji).length}</span>}
    </EmojiButton>;
  };
  return <div className="mt-1 max-w-full">
    {selected.length > 0 && <div aria-label="Message reactions" className="flex flex-wrap gap-1">{selected.map(emoji => button(emoji, true))}</div>}
    {!own && (
      <div aria-label="React to message" className="flex flex-wrap items-center gap-0.5 rounded-xl border border-hairline bg-panel p-0.5 opacity-70 hover:opacity-100 focus-within:opacity-100">
        {quickEmoji.map(emoji => button(emoji, false))}
        <button type="button" aria-label="All emojis" aria-haspopup="dialog" aria-expanded={picker} disabled={busy}
          className="min-h-9 min-w-9 rounded-lg p-2 hover:bg-raised" onClick={() => setPicker(true)}><SmilePlus size={18} aria-hidden="true" /></button>
      </div>
    )}
    {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    {picker && <EmojiPicker onPick={emoji => void toggle(emoji)} onClose={() => setPicker(false)} />}
  </div>;
}
