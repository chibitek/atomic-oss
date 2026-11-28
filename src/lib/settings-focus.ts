// "Take me to that key": a Settings row registers its focus target, and when
// something opens Settings with that target (toggleAppSettings `focus`), the
// row scrolls into view, its first field takes focus and it flashes once.
import { useEffect, useRef } from "react";
import { useStore } from "@/state/store";

export function useSettingsFocus<T extends HTMLElement>(target: string) {
  const { state } = useStore();
  const ref = useRef<T>(null);
  const request = state.appSettingsFocus;
  useEffect(() => {
    if (!request || request.target !== target || !ref.current) return;
    const row = ref.current;
    row.scrollIntoView?.({ block: "center", behavior: "smooth" });
    row.querySelector<HTMLInputElement>("input:not([type=hidden])")?.focus({ preventScroll: true });
    row.dataset.flash = "true";
    const timer = window.setTimeout(() => { delete row.dataset.flash; }, 1600);
    return () => window.clearTimeout(timer);
  }, [request, target]);
  return ref;
}
