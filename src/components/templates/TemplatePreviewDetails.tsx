import { cn } from "@/lib/cn";
import {
  connectorPillLabel,
  connectorStatusLabel,
  templatePreviewDetails,
  updateNote,
  type GalleryTemplate,
} from "@/lib/template-gallery";
import { Check, Pause, X } from "lucide-react";

/** Extra preview sections for a template: what gets added, what it can and
 * never does, and what it needs. Renders nothing for a plain team or backup. */
export function TemplatePreviewDetails({
  manifest,
  catalog,
  added,
}: {
  manifest: unknown;
  catalog: readonly GalleryTemplate[];
  added: { bots: number; skills: number; playbooks: number; routines: number };
}) {
  const details = templatePreviewDetails(manifest, catalog);
  if (!details) return null;
  const card = catalog.find((template) => template.slug === details.slug);
  const note = updateNote(card, details.release);
  const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  return (
    <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2">
      <section className="rounded-xl border border-hairline px-4 py-3 text-[12.5px] text-ink-secondary">
        <h3 className="font-medium text-ink">What gets added</h3>
        <ul className="mt-2 space-y-1">
          <li>{plural(added.bots, "bot", "bots")}</li>
          <li>{plural(added.skills, "skill", "skills")} · disabled on import</li>
          <li>{plural(added.playbooks, "playbook", "playbooks")}</li>
          <li className="flex items-center gap-1.5"><Pause size={12} />{plural(added.routines, "routine", "routines")} · paused</li>
        </ul>
        {note && <p className="mt-2 text-ink">{note}</p>}
      </section>
      {details.capabilities && (
        <section className="rounded-xl border border-hairline px-4 py-3 text-[12.5px] text-ink-secondary">
          <h3 className="font-medium text-ink">Can / never does</h3>
          <ul className="mt-2 space-y-1">
            {details.capabilities.can.map((item) => (
              <li key={item} className="flex items-start gap-1.5"><Check size={13} className="mt-0.5 shrink-0 text-success" />{item}</li>
            ))}
            {details.capabilities.never.map((item) => (
              <li key={item} className="flex items-start gap-1.5"><X size={13} className="mt-0.5 shrink-0 text-danger" />{item}</li>
            ))}
          </ul>
        </section>
      )}
      {details.connectors.length > 0 && (
        <section className="rounded-xl border border-hairline px-4 py-3 text-[12.5px] text-ink-secondary md:col-span-2">
          <h3 className="font-medium text-ink">What it needs</h3>
          <ul className="mt-2 space-y-2">
            {details.connectors.map((connector) => (
              <li key={connector.id} className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium text-ink">{connectorPillLabel(connector)}</span>
                {!connector.required && <span>optional</span>}
                {connector.reason && <span>· {connector.reason}</span>}
                {connectorStatusLabel(connector.status) && (
                  <span className={cn("ml-auto", connector.status === "connected" ? "text-success" : "text-ink-secondary")}>
                    {connectorStatusLabel(connector.status)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
