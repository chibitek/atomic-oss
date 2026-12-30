// Single-line, calm, contextual note shown in OSS where a chieOS-only feature
// was removed. No banners, modals, badges, or first-run prompts.
import type { ChieosNote as ChieosNoteData } from "../../../shared/editions/types";

export function ChieosNote({ note, className = "" }: { note: ChieosNoteData; className?: string }) {
  const host = note.href.replace(/^https:\/\//, "");
  return (
    <p
      data-testid={`chieos-note-${note.id}`}
      className={`text-[12.5px] leading-relaxed text-ink-secondary ${className}`.trim()}
    >
      {note.text}{" "}
      <a
        href={note.href}
        target="_blank"
        rel="noreferrer"
        className="font-medium text-accent underline-offset-2 hover:underline"
      >
        {note.ctaLabel} at {host}
      </a>
      .
    </p>
  );
}
