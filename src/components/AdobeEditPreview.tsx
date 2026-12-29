// The before and after pictures on an "Adobe edit" card, side by side.
//
// Images are attachment paths the server saved (shared/adobe-edit.ts), so
// they load through the same same-origin route every chat image uses and a
// card never carries pixels of its own.
import { ImageOff } from "lucide-react";
import type { AdobeEditCardData } from "../../shared/adobe-edit";
import { attachmentImageUrl } from "@/lib/composer-attachments";
import { t } from "@/lib/i18n";

function Shot({ label, path }: { label: string; path?: string }) {
  const src = path ? attachmentImageUrl(path) : null;
  return (
    <figure className="min-w-0 flex-1">
      <figcaption className="mb-1 text-[11px] uppercase tracking-[0.14em] text-ink-secondary">{label}</figcaption>
      {src ? (
        <img src={src} alt={label} className="max-h-56 w-full rounded-lg border border-hairline/40 bg-inset object-contain" />
      ) : (
        <div className="flex h-28 items-center justify-center gap-1.5 rounded-lg border border-dashed border-hairline/50 bg-inset text-[12px] text-ink-secondary">
          <ImageOff size={14} /> {t("approval.adobe.noPreview")}
        </div>
      )}
    </figure>
  );
}

export function AdobeEditPreview({ edit }: { edit: AdobeEditCardData }) {
  return (
    <div role="group" aria-label={t("approval.adobe.aria")} className="mt-2">
      <div className="flex gap-3">
        <Shot label={t("approval.adobe.before")} path={edit.beforeImage} />
        {edit.stage === "result" && <Shot label={t("approval.adobe.after")} path={edit.afterImage} />}
      </div>
      <p className="mt-2 text-[12px] text-ink-secondary">
        {edit.workingCopy ? t("approval.adobe.workingCopy") : t("approval.adobe.activeDocument", { app: edit.app })}{" "}
        {t("approval.adobe.alwaysAsks")}
      </p>
    </div>
  );
}
