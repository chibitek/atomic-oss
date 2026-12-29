// What one Channel or Team Room message says and the files it carries.
import { useState } from "react";
import { Download, FileText } from "lucide-react";

import { formatSize } from "@/lib/composer-attachments";
import { t } from "@/lib/i18n";
import { AttachmentPreviewDialog, type PreviewImage } from "./AttachmentPreview";
import type { MentionChoice } from "./ComposerPickers";
import { MentionText } from "./MentionText";

export interface RoomFile { id: string; name: string; mime: string; size: number }

const isPicture = (file: RoomFile) => /^image\/(png|jpeg|gif|webp)$/.test(file.mime);

export function RoomMessage({ roomId, body, files = [], peers }: { roomId: string; body: string; files?: RoomFile[]; peers: MentionChoice[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const url = (file: RoomFile) => `/api/team-rooms/${roomId}/files/${file.id}`;
  const pictures = files.filter(isPicture);
  const images: PreviewImage[] = pictures.map((file) => ({ src: url(file), name: file.name, downloadUrl: url(file), downloadName: file.name }));
  // A message sent as files alone has their names as its text.
  const named = files.length > 0 && body === files.map((file) => file.name).join(", ");
  return (
    <>
      {!named && <p className="mt-0.5 whitespace-pre-wrap break-words text-[13px]"><MentionText text={body} peers={peers} /></p>}
      {files.length > 0 && (
        <div className="mt-1.5 flex flex-wrap items-end gap-2">
          {/* A fixed height, so a picture that loads late never moves the conversation. */}
          {pictures.map((file, index) => (
            <button key={file.id} type="button" onClick={() => setOpen(index)} title={file.name} className="overflow-hidden rounded-lg border border-hairline/50">
              <img src={url(file)} alt={file.name} loading="lazy" className="h-44 min-w-16 max-w-72 object-cover" />
            </button>
          ))}
          {files.filter((file) => !isPicture(file)).map((file) => (
            <a key={file.id} href={url(file)} download={file.name} aria-label={t("attach.downloadAria", { name: file.name })}
              className="inline-flex max-w-72 items-center gap-2 rounded-lg border border-hairline/50 bg-raised px-2.5 py-1.5 text-[12px] hover:bg-control">
              <FileText size={14} className="shrink-0 text-ink-secondary" />
              <span className="truncate">{file.name}</span>
              <span className="shrink-0 text-ink-secondary">{formatSize(file.size)}</span>
              <Download size={13} className="shrink-0 text-ink-secondary" />
            </a>
          ))}
        </div>
      )}
      {open !== null && <AttachmentPreviewDialog image={images[open]!} images={images} initialIndex={open} onClose={() => setOpen(null)} />}
    </>
  );
}
