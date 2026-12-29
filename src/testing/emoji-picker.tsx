import { api, StoreProvider, type Message } from "../state/store";
import { MessageReactions } from "../components/MessageReactions";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { EmojiPicker } from "../components/EmojiPicker";
import { EmojiButton } from "../components/EmojiButton";
import "../styles.css";
function Preview() {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  return <main className="bg-panel p-6 text-ink"><h1>Emoji verification</h1>
    <EmojiButton emoji="👍" label="Thumbs up" onPick={setSelected} className="p-3" />
    <button type="button" onClick={() => setOpen(true)}>All emojis</button>
    <output aria-label="Selected emoji">{selected}</output>
    {open && <EmojiPicker onClose={() => setOpen(false)} onPick={value => { setSelected(value); setOpen(false); }} />}
  </main>;
}
function ReactionsPreview({ threadId }: { threadId: string }) {
  const [message, setMessage] = useState<Message>();
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const result = await api<{ messages: Message[] }>(`/api/threads/${threadId}/messages`);
      // ?role=user|bot pins the preview to one side of the chat so the
      // no-add-bar-on-your-own-lines rule is verifiable on its own.
      const lines = result.messages.filter(item => item.kind === "text");
      const role = new URLSearchParams(location.search).get("role");
      if (active) setMessage(role ? lines.find(item => item.role === role) : lines[0]);
    };
    void refresh(); const timer = setInterval(() => { void refresh(); }, 300);
    return () => { active = false; clearInterval(timer); };
  }, [threadId]);
  return <main>{message && <MessageReactions threadId={threadId} message={message} />}</main>;
}
const threadId = new URLSearchParams(location.search).get("threadId");
createRoot(document.getElementById("root")!).render(threadId
  ? <StoreProvider><ReactionsPreview threadId={threadId} /></StoreProvider> : <Preview />);
