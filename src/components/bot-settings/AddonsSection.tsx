// This bot's own choice for each add-on: Default follows Settings → Add-ons
// (and the add-on's tiers), On and Off win over it.
import { ADDONS, addonAppliesToBot, type AddonDefinition, type AddonOverride, type BotAddonOverrides } from "../../../shared/addons";
import { useStore, type Bot } from "@/state/store";
import { addonEnabled } from "@/lib/feature-flags";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { addonDescription, addonTitle } from "../AddonsSettings";

type Choice = AddonOverride | "default";
const CHOICES: Choice[] = ["default", "on", "off"];

function AddonRow({ bot, addon }: { bot: Bot; addon: AddonDefinition }) {
  const { state, dispatch } = useStore();
  const overrides = (bot.addons ?? {}) as Record<string, AddonOverride | undefined>;
  const current: Choice = overrides[addon.id] ?? "default";
  const byDefault = addonAppliesToBot(addon, addonEnabled(state.config, addon), { tier: bot.tier ?? "writing" });
  const choose = (choice: Choice) => {
    const next = { ...overrides };
    if (choice === "default") delete next[addon.id];
    else next[addon.id] = choice;
    dispatch({ type: "updateBot", botId: bot.id, patch: { addons: next as BotAddonOverrides } });
  };
  const label = (choice: Choice) => choice === "default" ? t("botAddons.default") : choice === "on" ? t("botAddons.on") : t("botAddons.off");
  return (
    <div>
      <div className="text-[14px] font-medium text-ink">{addonTitle(addon)}</div>
      <p className="mt-0.5 text-[13px] text-ink-secondary">{addonDescription(addon)}</p>
      <div className="mt-2 flex flex-wrap gap-1" role="radiogroup" aria-label={addon.name}>
        {CHOICES.map((choice) => (
          <button
            key={choice}
            type="button"
            role="radio"
            aria-checked={current === choice}
            onClick={() => choose(choice)}
            className={cn(
              "rounded-full border px-2.5 py-1 text-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70",
              current === choice ? "border-accent/60 bg-control text-ink" : "border-hairline/40 text-ink-secondary hover:bg-control/60 hover:text-ink",
            )}
          >
            {label(choice)}
          </button>
        ))}
      </div>
      <p className="mt-2 text-[13px] text-ink-secondary">
        {current === "default" ? (byDefault ? t("botAddons.defaultOnHint") : t("botAddons.defaultOffHint")) : current === "on" ? t("botAddons.onHint") : t("botAddons.offHint")}
      </p>
    </div>
  );
}

export function AddonsSection({ bot }: { bot: Bot }) {
  return (
    <div className="rounded-xl bg-card p-4">
      <div className="text-[15px] font-medium text-ink">{t("botAddons.title")}</div>
      <p className="mt-0.5 text-[13px] text-ink-secondary">{t("botAddons.hint")}</p>
      <div className="mt-3 flex flex-col gap-4">
        {ADDONS.map((addon) => <AddonRow key={addon.id} bot={bot} addon={addon} />)}
      </div>
    </div>
  );
}
