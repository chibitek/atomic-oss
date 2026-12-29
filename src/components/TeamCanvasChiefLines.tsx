import { Crown, X } from "lucide-react";
import { t } from "@/lib/i18n";
import { CHIEF_LABEL, type ChiefLead, type ChiefLine } from "@/lib/team-canvas-chiefs";

/** A solid line from each Chief of Staff to every other team it is in charge of. */
export function TeamCanvasChiefLines({ lines }: { lines: readonly ChiefLine[] }) {
  if (lines.length === 0) return null;
  return <svg aria-hidden data-chief-lines className="pointer-events-none absolute left-0 top-0 overflow-visible" width={1} height={1}>
    {lines.map((line) => <g key={line.key} data-chief-line={line.key}>
      <path d={line.path} fill="none" strokeLinejoin="round" strokeLinecap="round" strokeWidth={2} className={line.locked ? "stroke-ink-secondary/40" : "stroke-ink-secondary/80"} />
      <path d={line.arrow} className={line.locked ? "fill-ink-secondary/60" : "fill-ink-secondary"} />
    </g>)}
  </svg>;
}

/** The Chief's name on its line, with the way to take it off that team. Chibi's lines go to every team and can't be
 * taken off, so they are named for screen readers only. */
export function TeamCanvasChiefLabels({ lines, teamName, onRemove }: {
  lines: readonly ChiefLine[];
  teamName: (key: string) => string;
  onRemove?: (lead: ChiefLead) => void;
}) {
  if (lines.length === 0) return null;
  return <ul aria-label={t("canvas.lead.list")} className="pointer-events-none absolute left-0 top-0">
    {lines.map((line) => {
      const names = { name: line.name, team: teamName(line.to) };
      if (line.locked) return <li key={line.key} data-chief-label={line.key} className="sr-only">{t("canvas.lead.line", names)}</li>;
      return <li key={line.key} data-chief-label={line.key} title={t("canvas.lead.line", names)}
        style={{ left: line.label.x, top: line.label.y, maxWidth: CHIEF_LABEL.width }}
        className="pointer-events-auto absolute flex h-[22px] -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-full border border-hairline/60 bg-panel px-2 text-[11px] font-medium text-ink-secondary shadow-sm">
        <Crown size={11} aria-hidden="true" className="shrink-0 text-warning" />
        <span className="truncate" aria-hidden="true">{line.name}</span>
        <span className="sr-only">{t("canvas.lead.line", names)}</span>
        {onRemove && <button type="button" onClick={() => onRemove(line)} aria-label={t("canvas.lead.remove", names)} title={t("canvas.lead.remove", names)}
          className="-mr-1 flex size-4 shrink-0 items-center justify-center rounded-full hover:bg-control hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"><X size={11} aria-hidden="true" /></button>}
      </li>;
    })}
  </ul>;
}
