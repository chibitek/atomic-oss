// Picker for the human-in-the-loop routine templates. Kept out of
// RoutineCalendarPage.tsx, which is at its file-size baseline.
import { HITL_ROUTINE_TEMPLATES, type HitlRoutineTemplate } from "../../../shared/hitl-routine-templates";

export function HitlTemplateChoices({ onPick }: { onPick: (template: HitlRoutineTemplate) => void }) {
  return <div role="group" aria-label="Review templates" className="mt-1 border-t border-hairline/50 pt-1">
    <p className="px-3 pb-1 pt-1.5 text-[10.5px] font-medium uppercase tracking-wide text-ink-secondary">Review templates</p>
    {HITL_ROUTINE_TEMPLATES.map((template) => <button key={template.id} type="button" aria-label={`Use template: ${template.name}`} onClick={() => onPick(template)} className="flex w-full flex-col rounded-lg px-3 py-2 text-left hover:bg-raised">
      <span className="text-[12.5px] font-medium text-ink">{template.name}</span>
      <span className="mt-0.5 text-[10.5px] leading-relaxed text-ink-secondary">{template.summary}</span>
    </button>)}
    <p className="px-3 pb-1 pt-1 text-[10.5px] leading-relaxed text-ink-secondary">Added paused. Nothing is sent or published without your approval.</p>
  </div>;
}
