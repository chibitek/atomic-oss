import { EmojiButton } from "./EmojiButton";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { emojiCatalog, findEmoji } from "../../shared/emoji";

/** Browser-native modal semantics also cover touch browsers and the companion. */
export function EmojiPicker({ onPick, onClose }: { onPick: (emoji: string) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [limit, setLimit] = useState(120);
  const matches = findEmoji(query, category);
  useEffect(() => {
    const opener = document.activeElement;
    dialog.current?.showModal();
    return () => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, []);
  return createPortal(<dialog ref={dialog} aria-labelledby={title} onCancel={event => { event.preventDefault(); onClose(); }}
    className="m-auto w-[min(28rem,calc(100%_-_2rem))] rounded-2xl border border-hairline bg-panel p-4 text-ink shadow-xl backdrop:bg-black/40">
    <div className="mb-3 flex items-center justify-between"><h2 id={title}>Choose an emoji</h2>
      <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 hover:bg-raised">Close</button></div>
    <label className="block text-sm">Search emojis
      <input autoFocus value={query} onChange={event => { setQuery(event.target.value); setLimit(120); }}
        className="mt-1 w-full rounded-lg border border-hairline bg-inset p-2" /></label>
    <label className="mt-2 block text-sm">Category
      <select value={category} onChange={event => { setCategory(event.target.value); setLimit(120); }}
        className="ml-2 max-w-full rounded-lg border border-hairline bg-inset p-2">
        <option value="">All emojis</option>{[...new Set(emojiCatalog.map(item => item[2]))].map(group => <option key={group}>{group}</option>)}
      </select></label>
    <p role="status" className="my-2 text-xs text-ink-secondary">{matches.length} emojis</p>
    <div className="max-h-[45dvh] overflow-y-auto">
      <div className="grid grid-cols-6 gap-1 sm:grid-cols-8">{matches.slice(0, limit).map(([emoji, name]) =>
        <EmojiButton key={emoji} emoji={emoji} label={name} onPick={onPick}
          className="min-h-11 rounded-lg p-2 hover:bg-raised focus-visible:outline-2 focus-visible:outline-accent" />)}</div>
      {matches.length > limit && <button type="button" className="mt-2 w-full rounded-lg bg-raised p-2" onClick={() => setLimit(count => count + 120)}>Show more emojis</button>}
    </div>
    <p className="mt-3 text-xs text-ink-secondary">Emoji appearance depends on your device. Newer emojis may need an operating system or emoji font update.</p>
  </dialog>, document.body);
}
