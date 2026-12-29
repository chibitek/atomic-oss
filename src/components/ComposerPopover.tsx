import { useCallback, useEffect, useRef, useState } from "react";

/** A leading composer control that carries text: as wide as that text, and in
 * a composer narrower than 42rem (`@container/composer`, set on the composer
 * pill) the text folds away and the control is the 32px icon button again,
 * the same way the chat header folds its chips (`@max-4xl/chathead`). The
 * state stays in the tooltip and the accessible name. Outside a composer
 * container nothing folds, so the text always has its own width. */
export const COMPOSER_FOLD_TRIGGER = "px-2.5 @max-2xl/composer:w-8 @max-2xl/composer:px-0";
export const COMPOSER_FOLD_LABEL = "whitespace-nowrap text-[12px] @max-2xl/composer:hidden";

/** Where a composer popover hangs. Beside its trigger in a wide composer; in
 * a narrow one the anchor stops being the positioning parent, so the popover
 * lines up with the composer pill and can never reach past it. */
export const COMPOSER_POPOVER_ANCHOR = "relative flex shrink-0 items-center @max-2xl/composer:static";
/** Translucent raised surface above the composer, never wider than it. */
export const COMPOSER_POPOVER_PANEL = "absolute bottom-full left-0 z-40 mb-2 max-w-[100cqw] overflow-hidden rounded-2xl border border-hairline/40 bg-raised/90 shadow-2xl backdrop-blur-xl";

/** Open state for a popover that is not a modal: a click outside, Escape or
 * keyboard focus leaving it closes it, and Escape hands focus back to the
 * trigger so the keyboard stays where the person was. */
export function useComposerPopover(initiallyOpen = false) {
  const [open, setOpen] = useState(initiallyOpen);
  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = useCallback((refocus = false) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  }, []);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") close(true); };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", escape); };
  }, [open, close]);
  /** For the anchor's onBlur: focus that moves to another control closes the
   * popover. Focus that merely drops (a button that was replaced) does not. */
  const onBlur = useCallback((event: { relatedTarget: EventTarget | null }) => {
    const next = event.relatedTarget;
    if (next instanceof Node && anchorRef.current && !anchorRef.current.contains(next)) setOpen(false);
  }, []);
  return { open, setOpen, close, anchorRef, triggerRef, onBlur };
}
