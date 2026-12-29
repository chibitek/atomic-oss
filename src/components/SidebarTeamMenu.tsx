import type { MouseEvent } from "react";
import { createPortal } from "react-dom";
import { Pencil, Trash2, Users } from "lucide-react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { PauseMenuItem } from "./PauseMenuItem";
import { navigateThreadMenu } from "./BotProjects";

const ITEM = "flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] hover:bg-raised";

/** The right-click menu of a team's heading. */
export function SidebarTeamMenu({ menu, onClose, onAddBots, onRename, onDelete }: {
  menu: { name: string; x: number; y: number };
  onClose: (event?: MouseEvent) => void;
  onAddBots: (name: string) => void;
  onRename: (name: string) => void;
  onDelete: (name: string) => void;
}) {
  const choose = (action: (name: string) => void) => () => { onClose(); action(menu.name); };
  return createPortal(
    <div className="fixed inset-0 z-40" onMouseDown={onClose}>
      <div role="menu" aria-label={menu.name} style={{ left: menu.x, top: menu.y }}
        className="absolute w-[220px] rounded-xl border border-hairline/50 bg-menu p-1.5 text-ink shadow-xl"
        onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => {
          if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); event.stopPropagation(); onClose(); return; }
          navigateThreadMenu(event);
        }}>
        <button type="button" role="menuitem" autoFocus className={ITEM} onClick={choose(onAddBots)}><Users size={14} />{t("team.addBots")}</button>
        <button type="button" role="menuitem" className={ITEM} onClick={choose(onRename)}><Pencil size={14} />{t("team.rename")}</button>
        <PauseMenuItem kind="team" id={menu.name} iconSize={14} className={ITEM} onDone={onClose} />
        <button type="button" role="menuitem" className={cn(ITEM, "text-danger")} onClick={choose(onDelete)}><Trash2 size={14} />{t("team.delete")}</button>
      </div>
    </div>,
    document.body,
  );
}
