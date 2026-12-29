// The data label beside a provider (Settings → Engines) and the line in the
// model picker's tooltip. The labels and their sources are in
// shared/model-privacy.ts; docs/model-privacy-labels.md explains each one.
import { t } from "@/lib/i18n";
import type { InstanceInfo } from "@/state/store";
import { modelPrivacy, providerPrivacy, type DataPrivacy } from "../../shared/model-privacy";

/** " · No training (contract)", with the plain explanation on hover. */
export function PrivacyLabel({ providerId }: { providerId: string }) {
  const privacy = providerPrivacy(providerId);
  return (
    <>
      {" · "}
      <span data-provider-privacy={privacy} title={t(`modelPrivacy.${privacy}.hint`)} className="underline decoration-dotted underline-offset-2">
        {t(`modelPrivacy.${privacy}`)}
      </span>
    </>
  );
}

/** The chosen model's label: a local model server row is Local whatever the engine. */
export function activeModelPrivacy(instance: InstanceInfo, model: string): DataPrivacy {
  return modelPrivacy(instance, instance.models.options.find((option) => option.id === model) ?? { id: model });
}

/** The tooltip line, e.g. "Data: May train on data". */
export function privacyTooltipLine(instance: InstanceInfo, model: string): string {
  return t("modelPrivacy.tooltip", { label: t(`modelPrivacy.${activeModelPrivacy(instance, model)}`) });
}
