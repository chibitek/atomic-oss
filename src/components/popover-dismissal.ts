import { useEffect, useRef } from "react";

interface Contains { contains(node: Node | null): boolean }
interface Focusable { focus(): void }

/** Closes an open popover on Escape or on a press outside it, without a
 * backdrop over the page: clicks elsewhere still reach what was clicked.
 * Escape hands focus back to the trigger; an outside press leaves focus with
 * whatever the person pressed. Returns the cleanup. */
export function attachPopoverDismissal(
  target: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  options: { container: () => Contains | null; trigger: () => Focusable | null; close: () => void },
): () => void {
  const onKey = (event: Event) => {
    if ((event as KeyboardEvent).key !== "Escape") return;
    options.close();
    options.trigger()?.focus();
  };
  const onPointer = (event: Event) => {
    if (options.container()?.contains(event.target as Node | null)) return;
    options.close();
  };
  target.addEventListener("keydown", onKey);
  target.addEventListener("pointerdown", onPointer);
  return () => {
    target.removeEventListener("keydown", onKey);
    target.removeEventListener("pointerdown", onPointer);
  };
}

/** `container` wraps the trigger and the popover; `trigger` is the button. */
export function usePopoverDismissal<C extends HTMLElement = HTMLDivElement>(open: boolean, close: () => void) {
  const container = useRef<C>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    return attachPopoverDismissal(document, { container: () => container.current, trigger: () => trigger.current, close: () => closeRef.current() });
  }, [open]);
  return { container, trigger };
}
