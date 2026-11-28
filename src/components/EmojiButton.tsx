import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { emojiSkinTones, nativeEmojiFont } from "../../shared/emoji";

/** Long press, context menu and Arrow Down all open the same tone choices. */
export function EmojiButton({ emoji, label, onPick, disabled, pressed, children, className }: {
  emoji: string; label: string; onPick: (emoji: string) => void; disabled?: boolean;
  pressed?: boolean; children?: ReactNode; className?: string;
}) {
  const [tonesOpen, setTonesOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const held = useRef(false);
  const variants = emojiSkinTones(emoji);
  const hasTones = variants.length > 1;
  const clearTimer = () => { clearTimeout(timer.current); timer.current = undefined; };
  useEffect(() => clearTimer, []);
  const openTones = () => { if (hasTones && !disabled) { clearTimer(); held.current = true; setTonesOpen(true); } };
  return <>
    <button type="button" disabled={disabled} aria-label={label} aria-pressed={pressed}
      aria-description={hasTones ? "Hold or press Arrow Down for skin tones" : undefined}
      title={hasTones ? `${label}. Hold for skin tones` : label} className={className}
      style={{ touchAction: "manipulation", userSelect: "none", WebkitTouchCallout: "none" }}
      onPointerDown={event => {
        if (event.button !== 0) return;
        held.current = false; clearTimer();
        if (hasTones && !disabled) timer.current = setTimeout(openTones, 450);
      }}
      onPointerUp={clearTimer} onPointerLeave={clearTimer} onPointerCancel={() => { clearTimer(); held.current = true; }}
      onContextMenu={event => { if (hasTones) { event.preventDefault(); openTones(); } }}
      onKeyDown={event => { if (event.key === "ArrowDown" && hasTones) { event.preventDefault(); openTones(); } }}
      onClick={() => { if (held.current) { held.current = false; return; } onPick(emoji); }}>
      <span style={{ fontFamily: nativeEmojiFont }} className="text-xl">{emoji}</span>{children}
    </button>
    {tonesOpen && <SkinToneChoices variants={variants} onClose={() => { held.current = false; setTonesOpen(false); }}
      onPick={value => { setTonesOpen(false); held.current = false; onPick(value); }} />}
  </>;
}

function SkinToneChoices({ variants, onPick, onClose }: {
  variants: [string, string, string][]; onPick: (emoji: string) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    dialog.current?.showModal();
    return () => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, []);
  return createPortal(<dialog ref={dialog} aria-label="Choose skin tone"
    onCancel={event => { event.preventDefault(); onClose(); }}
    className="m-auto max-h-[70dvh] max-w-[calc(100%_-_2rem)] overflow-y-auto rounded-2xl border border-hairline bg-panel p-3 text-ink shadow-xl backdrop:bg-black/30">
    <div className="mb-2 flex items-center justify-between gap-4"><span>Skin tone</span><button type="button" onClick={onClose} className="rounded-lg p-2 hover:bg-raised">Close</button></div>
    <div className="grid grid-cols-6 gap-1">{variants.map(([value, name]) => <button key={value} type="button" aria-label={name}
      style={{ fontFamily: nativeEmojiFont }} className="min-h-11 min-w-11 rounded-lg p-2 text-2xl hover:bg-raised focus-visible:outline-2 focus-visible:outline-accent"
      onClick={() => onPick(value)}>{value}</button>)}</div>
  </dialog>, document.body);
}
