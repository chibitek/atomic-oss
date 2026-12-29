import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { TOOLTIP_SHOW_DELAY_MS } from "@/lib/tooltip";

/** Fast replacement for the native `title` tooltip: Chromium holds a `title`
 * for ~1.5 s before painting it, so header button descriptions felt like they
 * "took too long to load". This shows the same text after a short delay on
 * hover or focus, hides on leave, click or Escape, and never swallows clicks:
 * the popover is pointer-events-none and supplementary only, so the trigger
 * keeps its own accessible name (aria-label or visible text). */
export function Tooltip({ label, children, className, align = "center" }: {
  label: string;
  children: ReactNode;
  className?: string;
  /** "end" pins the bubble's right edge to the trigger's, for the buttons
   * flush with the window's right edge where a centered bubble would paint
   * past the frame and clip. */
  align?: "center" | "end";
}) {
  const [show, setShow] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  };
  const schedule = () => {
    cancel();
    timer.current = setTimeout(() => {
      timer.current = null;
      setShow(true);
    }, TOOLTIP_SHOW_DELAY_MS);
  };
  const hide = () => {
    cancel();
    setShow(false);
  };
  useEffect(() => cancel, []);
  return (
    <span
      className={cn("relative inline-flex", className)}
      onMouseEnter={schedule}
      onMouseLeave={hide}
      onFocus={schedule}
      onBlur={hide}
      onPointerDown={hide}
      onKeyDown={(event) => {
        if (event.key === "Escape" && show) {
          event.stopPropagation();
          hide();
        }
      }}
    >
      {children}
      {show && (
        <span
          role="tooltip"
          className={cn(
            "pointer-events-none absolute top-full z-50 mt-1 max-w-[min(22rem,72vw)] whitespace-pre-line break-words rounded-md border border-hairline/40 bg-raised/95 px-2 py-1 text-left text-[11.5px] font-normal text-ink shadow-lg backdrop-blur-xl",
            align === "end" ? "right-0" : "left-1/2 -translate-x-1/2",
          )}
        >
          {label}
        </span>
      )}
    </span>
  );
}
