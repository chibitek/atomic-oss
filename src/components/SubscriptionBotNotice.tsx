// The one line above a subscription bot's composer when its account can't
// take a turn (shared/subscription-bots.ts): resting until a time, signed out
// (with Reconnect), moved to the other side of the personal line, or removed.
// The bot never moves to another provider, so a company bot's stuck
// conversation offers a handoff: download it, or hand it to another company
// bot. Nothing when it is ready.
import { useState } from "react";
import { ArrowRightLeft, Download, LogIn } from "lucide-react";

import { api, useStore, type Bot } from "@/state/store";
import { t } from "@/lib/i18n";
import { subscriptionRow, useSubscriptionBots } from "@/lib/subscription-bots";
import { downloadMarkdownTranscript, formatTranscriptMarkdown, slugifyTranscriptFilename } from "@/lib/export-transcript";
import { subscriptionProvider } from "../../shared/subscription-bots";
import { CHIEF_OF_STAFF_NAME } from "../../shared/chief-of-staff";

const time = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** The handoff another bot (or a person) picks the conversation up from:
 * its recent turns, without tool activity. */
function handoffMarkdown(bot: Bot): string {
  const title = bot.tasks?.find((task) => task.threadId === bot.threadId)?.title ?? bot.name;
  return formatTranscriptMarkdown({ title: `Handoff from ${bot.name}: ${title}`, messages: bot.messages.slice(-40), botName: bot.name, includeTools: false });
}

export function SubscriptionBotNotice({ bot }: { bot: Bot }) {
  const { state, dispatch } = useStore();
  const { view } = useSubscriptionBots();
  const [handing, setHanding] = useState(false);
  const [target, setTarget] = useState<string>();
  const row = bot.subscription ? subscriptionRow(view, bot.id) : undefined;
  if (!row || row.state === "ready") return null;
  const provider = subscriptionProvider(row.provider)?.name ?? bot.name;
  // The Private Bot's rules: a personal account's conversations never go to company bots.
  const takers = row.owner === "company" ? state.bots.filter((candidate) => candidate.id !== bot.id && !candidate.personal) : [];
  const taker = takers.find((candidate) => candidate.id === target) ?? takers.find((candidate) => candidate.builtin === "chibi") ?? takers[0];
  const stuck = row.state === "resting" || row.state === "signed-out";
  const canHand = stuck && taker && bot.messages.some((message) => message.role === "user" && message.text?.trim());

  const reconnect = () => dispatch({ type: "toggleAppSettings", open: true, section: "engines" });
  const download = () => downloadMarkdownTranscript(slugifyTranscriptFilename(`${bot.name} handoff`), handoffMarkdown(bot));
  const handOff = async () => {
    if (!taker || handing) return;
    setHanding(true);
    try {
      await api(`/api/bots/${taker.id}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: `${t("subscriptionBot.handoffIntro", { bot: bot.name })}\n\n${handoffMarkdown(bot)}` }),
      });
      dispatch({ type: "select", id: taker.id });
    } catch (cause) {
      dispatch({ type: "error", message: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setHanding(false);
    }
  };

  const line = row.state === "resting"
    ? row.until !== undefined
      ? t("subscriptionBot.resting", { bot: bot.name, time: time(row.until), provider })
      : t("subscriptionBot.restingNow", { bot: bot.name, provider })
    : row.state === "signed-out"
      ? t("subscriptionBot.signedOut", { bot: bot.name, provider })
      : row.state === "moved"
        ? t(row.owner === "personal" ? "subscriptionBot.movedToCompany" : "subscriptionBot.movedToPersonal", { account: row.accountLabel })
        : t("subscriptionBot.removed", { account: row.accountLabel });

  return (
    <div role="status" data-subscription-notice={row.state} className="mx-5 mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-inset px-3 py-2 text-[12.5px] text-ink-secondary">
      <span className="min-w-0 flex-1">
        {line}{canHand && ` ${t("subscriptionBot.fallback")}`}
      </span>
      {(row.state === "signed-out" || row.state === "removed") && (
        <button type="button" onClick={reconnect} className="flex shrink-0 items-center gap-1.5 rounded-lg bg-control px-2.5 py-1.5 text-[12.5px] text-ink hover:bg-raised-hover">
          <LogIn size={13} /> {t("subscriptionBot.reconnect")}
        </button>
      )}
      {canHand && (
        <>
          <button type="button" onClick={download} className="flex shrink-0 items-center gap-1.5 rounded-lg bg-control px-2.5 py-1.5 text-[12.5px] text-ink hover:bg-raised-hover">
            <Download size={13} /> {t("subscriptionBot.downloadHandoff")}
          </button>
          <span className="flex shrink-0 items-center gap-1 rounded-lg bg-control pl-1 text-[12.5px] text-ink">
            <button type="button" disabled={handing} onClick={() => void handOff()} className="flex items-center gap-1.5 rounded-lg px-1.5 py-1.5 hover:bg-raised-hover disabled:opacity-50">
              <ArrowRightLeft size={13} /> {t("subscriptionBot.handTo")}
            </button>
            <select aria-label={t("subscriptionBot.handTo")} value={taker.id} onChange={(event) => setTarget(event.target.value)}
              className="max-w-40 rounded-lg bg-transparent py-1.5 pr-1 text-[12.5px] text-ink">
              {takers.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>{candidate.builtin === "chibi" ? CHIEF_OF_STAFF_NAME : candidate.name}</option>
              ))}
            </select>
          </span>
        </>
      )}
    </div>
  );
}
