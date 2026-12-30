// The Automations page "New" menu, moved out of RoutineCalendarPage.tsx
// (which is at its file-size baseline) and extended with the
// human-in-the-loop review templates (shared/hitl-routine-templates.ts).
import { Clock3, Plus, Video, Webhook } from "lucide-react";
import { useRef, type CSSProperties } from "react";

import { hitlTemplateSeed, type HitlRoutineTemplate } from "../../../shared/hitl-routine-templates";
import { atLocalTime } from "@/lib/routine-calendar";
import { HitlTemplateChoices } from "./HitlTemplateChoices";

export function NewAutomationMenu<Seed extends { kind: "routine" | "call"; at: number }>({
  routinesOnly,
  canCreateWebhook,
  style,
  openCreate,
  openTemplate,
  openWebhooks,
}: {
  routinesOnly: boolean;
  canCreateWebhook: boolean;
  style?: CSSProperties;
  openCreate: (seed: { kind: "routine" | "call" }) => void;
  /** Opens the full editor with the template filled in, paused on save. */
  openTemplate: (seed: Seed) => void;
  openWebhooks: () => void;
}) {
  const newMenuRef = useRef<HTMLDetailsElement>(null);
  const close = () => newMenuRef.current?.removeAttribute("open");
  const pickTemplate = (template: HitlRoutineTemplate) => {
    close();
    openTemplate(hitlTemplateSeed(template, Date.now(), atLocalTime) as unknown as Seed);
  };
  return <details ref={newMenuRef} className="group relative ml-auto" style={style} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) close(); }}>
    <summary role="button" aria-label="Create an automation" className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-[12px] font-semibold text-white hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60">
      <Plus size={15} aria-hidden="true" />New
    </summary>
    <div role="group" aria-label="New automation" className="absolute right-0 top-full z-40 mt-1.5 max-h-[75vh] w-[300px] overflow-y-auto rounded-xl border border-hairline/60 bg-card p-1.5 shadow-2xl">
      <button type="button" aria-label="Create a scheduled task" onClick={() => { close(); openCreate({ kind: "routine" }); }} className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-raised">
        <Clock3 size={16} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
        <span><span className="block text-[12.5px] font-medium text-ink">Scheduled task</span><span className="mt-0.5 block text-[10.5px] leading-relaxed text-ink-secondary">Ask a bot to do something later.</span></span>
      </button>
      {!routinesOnly && <button type="button" aria-label="Create a scheduled call" onClick={() => { close(); openCreate({ kind: "call" }); }} className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-raised">
        <Video size={16} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
        <span><span className="block text-[12.5px] font-medium text-ink">Scheduled call</span><span className="mt-0.5 block text-[10.5px] leading-relaxed text-ink-secondary">Bring bots together at a set time.</span></span>
      </button>}
      {!routinesOnly && <button type="button" aria-label="Create a webhook" disabled={!canCreateWebhook} onClick={() => { close(); openWebhooks(); }} className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-raised disabled:cursor-not-allowed disabled:opacity-40">
        <Webhook size={16} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
        <span><span className="block text-[12.5px] font-medium text-ink">Webhook</span><span className="mt-0.5 block text-[10.5px] leading-relaxed text-ink-secondary">Start a task when another app sends an event.</span></span>
      </button>}
      <HitlTemplateChoices onPick={pickTemplate} />
    </div>
  </details>;
}
