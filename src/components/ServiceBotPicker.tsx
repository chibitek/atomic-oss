// "Which bots can use it?", shown right after a service is turned on. A bot
// that uses every service gets a new one by itself; a bot with its own list
// (Access > MCP servers) does not, so the person chooses here. Chibi starts
// ticked. Only this click changes a bot's list: bots cannot.
import { useState } from "react";

import { t } from "@/lib/i18n";
import { botsMissingServer } from "@/lib/mcp-servers";
import { useStore } from "@/state/store";

export function ServiceBotPicker({ name, label = name, personal = false }: {
  name: string;
  label?: string;
  /** Marked Personal: only personal bots may use it. */
  personal?: boolean;
}) {
  const { state, dispatch } = useStore();
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [closed, setClosed] = useState(false);
  const bots = botsMissingServer(state.bots, name, personal);
  if (closed || !bots.length) return null;
  const chosen = bots.filter((bot) => !bot.busy && (ticks[bot.id] ?? bot.chiefOfStaff === true));
  const allow = () => {
    for (const bot of chosen) dispatch({ type: "updateBot", botId: bot.id, patch: { mcpServers: [...(bot.mcpServers ?? []), name] } });
    setClosed(true);
  };
  return (
    <fieldset className="mt-3 rounded-xl border border-accent/40 bg-accent/5 px-3.5 py-3" data-testid="service-bot-picker">
      <legend className="sr-only">{t("mcp.bots.title", { name: label })}</legend>
      <div aria-hidden="true" className="text-[13px] font-medium text-ink">{t("mcp.bots.title", { name: label })}</div>
      <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-secondary">{t("mcp.bots.hint")}</p>
      <div className="mt-2 max-h-52 space-y-1 overflow-y-auto">
        {bots.map((bot) => (
          <label key={bot.id} className="flex items-center gap-2 text-[12.5px] text-ink">
            <input
              type="checkbox"
              checked={chosen.includes(bot)}
              disabled={!!bot.busy}
              onChange={(event) => { const { checked } = event.target; setTicks((current) => ({ ...current, [bot.id]: checked })); }}
            />
            <span className="wrap-anywhere">{bot.name}</span>
            {bot.busy && <span className="text-[11.5px] text-ink-secondary">{t("botAccess.reason.busy")}</span>}
          </label>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={!chosen.length} onClick={allow} className="rounded-lg bg-accent px-3 py-1.5 text-[12.5px] font-medium text-white hover:opacity-90 disabled:opacity-40">
          {t("mcp.bots.allow")}
        </button>
        <button type="button" onClick={() => setClosed(true)} className="ui-button">{t("mcp.bots.later")}</button>
      </div>
    </fieldset>
  );
}
