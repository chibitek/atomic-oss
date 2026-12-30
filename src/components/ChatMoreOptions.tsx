import { Monitor, Search } from "lucide-react";
import { useStore, type Bot, type Message } from "@/state/store";
import { t } from "@/lib/i18n";
import { ThreadHistoryButton } from "./ThreadHistory";
import { ExportTranscriptMenu } from "./ExportTranscriptMenu";
import { ShareToTeamRoomButton } from "@/editions/current";
import { ThreadReposChip } from "./Repos";
import { useEffect, useState } from "react";
import { Ellipsis } from "lucide-react";
import { usePopoverDismissal } from "./popover-dismissal";
import { Tooltip } from "./Tooltip";

/** Keep child dialogs mounted when this popover closes. */
export function ChatMoreOptions({ bot, messages, remoteClient, historyOpen, onHistoryChange, findOpen, onFind }: {
  bot: Bot; messages: Message[]; remoteClient: boolean; historyOpen: boolean;
  onHistoryChange: (open: boolean) => void; findOpen: boolean; onFind: () => void;
}) {
  const { state, dispatch } = useStore();
  const [open, setOpen] = useState(false);
  useEffect(() => { if (historyOpen) setOpen(true); }, [historyOpen]);
  const { container, trigger } = usePopoverDismissal(open, () => setOpen(false));
  useEffect(() => {
    if (open && !historyOpen) container.current?.querySelector<HTMLElement>('[role="dialog"] button')?.focus();
  }, [open, historyOpen, container]);
  return <div ref={container} className="relative">
    {/* Same fast Tooltip as the other header buttons, instead of Chromium's slow native title. */}
    <Tooltip label="More options" align="end">
      <button ref={trigger} type="button" aria-label="More options" aria-expanded={open} aria-haspopup="dialog"
        onClick={() => setOpen(value => !value)} className="rounded-md p-1.5 text-ink-secondary hover:bg-raised hover:text-ink">
        <Ellipsis size={18} />
      </button>
    </Tooltip>
    <div hidden={!open} role="dialog" aria-label="More options"
      className="absolute right-0 top-full z-40 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-hairline/50 bg-card p-2 shadow-xl">
      <div className="flex flex-col items-start gap-1">
        <ThreadHistoryButton showLabel bot={bot} open={historyOpen} onOpenChange={onHistoryChange} />
        <button type="button" aria-pressed={findOpen} onClick={() => { onFind(); setOpen(false); }}
          className="flex items-center gap-2 rounded-md p-1.5 text-ink-secondary hover:bg-raised hover:text-ink">
          <Search size={18} /><span>{t("chat.find")}</span>
        </button>
        {/* The header's monitor button moved here so the Bot's computer panel
            (screen preview, browser, terminal, routines) stays reachable. */}
        <button type="button" aria-pressed={state.computerOpen} onClick={() => { dispatch({ type: "toggleComputer" }); setOpen(false); }}
          className="flex items-center gap-2 rounded-md p-1.5 text-ink-secondary hover:bg-raised hover:text-ink">
          <Monitor size={18} /><span>{t("chat.computer")}</span>
        </button>
        <ExportTranscriptMenu showLabel title={bot.name} messages={messages} botName={bot.name} />
        <ShareToTeamRoomButton showLabel bot={bot} />
        {!remoteClient && <ThreadReposChip showLabel kind="bot" parent={bot} thread={bot.tasks?.find(task => task.threadId === bot.threadId)} />}
      </div>
    </div>
  </div>;
}
