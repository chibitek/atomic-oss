// "What's new", shown once on the first launch after an update: every
// release newer than the version this computer last opened, grouped into
// what was added, improved and fixed.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "@/state/store";
import { Sparkles, Wrench, Bug, X } from "lucide-react";
import { appVersion } from "@/lib/app-links";
import { t } from "@/lib/i18n";
import { notesSince, type ReleaseNotes } from "@/lib/release-notes";
import { brand } from "../lib/brand";

export const WHATS_NEW_KEY = "atomic.whatsNew.lastSeen";

function readLastSeen(): string | null {
  try {
    return localStorage.getItem(WHATS_NEW_KEY);
  } catch {
    return null;
  }
}

function markSeen(version: string): void {
  try {
    localStorage.setItem(WHATS_NEW_KEY, version);
  } catch {
    // Private storage off: the window may show again next launch.
  }
}

/** The notes to show on this launch. A brand-new install sees none: its
 * first window is the setup wizard, and "What's new" has nothing new to say
 * to someone who has never used Atomic. A computer that never recorded a
 * version but has used Atomic (the release that introduced this window)
 * sees only the current release. */
export function notesForLaunch(current: string, lastSeen: string | null, options: { firstRun?: boolean } = {}): ReleaseNotes[] {
  if (current === "dev") return [];
  if (lastSeen === null) return options.firstRun ? [] : notesSince("0", current).filter((entry) => entry.version === current);
  return notesSince(lastSeen, current);
}

/** Nobody has finished or started setting up this workspace yet. */
export function firstRunConfig(config: { onboarding?: { completedAt?: string; setup?: { steps?: Record<string, unknown>; deferredAt?: string } } } | null | undefined): boolean {
  const record = config?.onboarding;
  return !record?.completedAt && !record?.setup?.deferredAt && !Object.keys(record?.setup?.steps ?? {}).length;
}

function Group({ icon, title, items }: { icon: React.ReactNode; title: string; items?: string[] }) {
  if (!items?.length) return null;
  return (
    <div className="mt-3">
      <div className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wide text-ink-secondary">
        {icon}
        {title}
      </div>
      <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-5 text-[13px] leading-relaxed text-ink">
        {items.map((item) => <li key={item}>{item}</li>)}
      </ul>
    </div>
  );
}

export function WhatsNewDialog({ initialNotes }: { initialNotes?: ReleaseNotes[] }) {
  const current = appVersion();
  const [notes, setNotes] = useState<ReleaseNotes[]>(() => initialNotes ?? []);
  const { state } = useStore();
  const config = state.config;
  const decided = useRef(false);
  useEffect(() => {
    // Wait for the workspace config: it says whether this is a first run.
    if (initialNotes || !window.ogb || !config || decided.current) return;
    decided.current = true;
    const shown = notesForLaunch(current, readLastSeen(), { firstRun: firstRunConfig(config) });
    if (shown.length) setNotes(shown);
    else if (current !== "dev") markSeen(current);
  }, [current, initialNotes, config]);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const shown = notes.length > 0;
  // A native modal dialog: the browser handles Escape, keeps Tab inside, and
  // hands focus back to where it was when the dialog closes.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!shown || !dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [shown]);

  if (!shown) return null;
  const close = () => {
    markSeen(current);
    setNotes([]);
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="whats-new-title"
      onCancel={(event) => { event.preventDefault(); close(); }}
      onKeyDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.target === event.currentTarget && close()}
      className="animate-panel-in m-auto w-[min(520px,calc(100%-32px))] max-h-[80vh] overflow-hidden rounded-2xl border border-hairline/50 bg-panel p-0 text-ink shadow-2xl shadow-black/50 backdrop:bg-black/40"
    >
      <div className="flex max-h-[80vh] flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-hairline/30 px-5 py-4">
          <div>
            <h2 id="whats-new-title" className="text-[16px] font-semibold text-ink">{t("whatsNew.title", { app: brand().name })}</h2>
            <p className="mt-0.5 text-[12.5px] text-ink-secondary">{t("whatsNew.subtitle", { version: current })}</p>
          </div>
          <button type="button" onClick={close} className="rounded-md p-1 text-ink-secondary hover:bg-control hover:text-ink" aria-label={t("whatsNew.close")}>
            <X size={15} />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto px-5 pb-4">
          {notes.map((entry) => (
            <section key={entry.version} className="border-b border-hairline/20 py-3 last:border-b-0">
              <h3 className="text-[13.5px] font-semibold text-ink">{t("whatsNew.version", { version: entry.version })}</h3>
              <Group icon={<Sparkles size={13} />} title={t("whatsNew.added")} items={entry.added} />
              <Group icon={<Wrench size={13} />} title={t("whatsNew.improved")} items={entry.improved} />
              <Group icon={<Bug size={13} />} title={t("whatsNew.fixed")} items={entry.fixed} />
            </section>
          ))}
        </div>
        <div className="flex justify-end border-t border-hairline/30 px-5 py-3">
          <button type="button" onClick={close} className="rounded-lg bg-accent px-4 py-1.5 text-[13px] font-medium text-white">
            {t("whatsNew.gotIt")}
          </button>
        </div>
      </div>
    </dialog>
  );
}
